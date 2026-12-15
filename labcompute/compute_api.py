"""HTTP endpoints for project computation. Authentication belongs to the portal core."""
import hmac
import re
from urllib.parse import urlencode

from typing import Literal

from fastapi import APIRouter, Header, HTTPException, Query, Request
from fastapi.responses import JSONResponse, RedirectResponse
from pydantic import BaseModel, ConfigDict, Field

from .core_api import actor
from .compute_backends import ComputeUnavailable, ServiceReply
from .compute_service import Compute
from .gpu_software import NodeSoftware

router=APIRouter()


class Limits(BaseModel):
    model_config=ConfigDict(extra="forbid")
    cpus:int=Field(default=1,ge=1,le=8192)
    memory_mb:int=Field(default=2048,ge=64,le=67108864)
    gpus:int=Field(default=0,ge=0,le=256)
    gpu_uuid:str|None=Field(default=None,pattern=r"^GPU-[A-Za-z0-9-]{1,64}$")
    time_minutes:int=Field(default=60,ge=1,le=525600)

    def launch_values(self):
        values=self.model_dump()
        for key in ("gpus","gpu_uuid"):
            if key not in self.model_fields_set:
                values.pop(key)
        return values


class NotebookLimits(Limits):
    # Older desktop versions still send their former default duration.
    time_minutes:int=Field(default=0,ge=0,deprecated=True)
    memory_mode: Literal["manual", "auto"] = "manual"


class Job(Limits):
    script:str=Field(min_length=1,max_length=512)
    args:list[str]=Field(default_factory=list,max_length=64)


class Ticket(BaseModel):
    code:str=Field(min_length=20,max_length=128)
    state:str=Field(min_length=20,max_length=128)


def install_compute(app):
    service=Compute(app.state.core)
    app.state.compute=service
    app.state.gpu_software=NodeSoftware()
    app.state.core.before_disable=service.stop_account
    app.state.core.project_deletion_guard=service.project_deletion_guard

    async def unavailable(request,exc):
        return JSONResponse({"detail": str(exc)},status_code=503,headers={"Cache-Control":"no-store"})
    app.add_exception_handler(ComputeUnavailable,unavailable)
    app.add_exception_handler(ServiceReply,unavailable)


def svc(request):
    return request.app.state.compute


def launch_key(value):
    if value and not re.fullmatch(r"[A-Za-z0-9._-]{1,80}",value):
        raise HTTPException(422,"Invalid idempotency key")
    return value


@router.get("/compute")
def dashboard(request: Request):
    return svc(request).dashboard(actor(request))


@router.get("/compute/software")
def gpu_software(request:Request):
    actor(request)
    return request.app.state.gpu_software.snapshot()


@router.get("/compute/history")
def gpu_history(request:Request,uuid:str=Query(pattern=r"^GPU-[A-Za-z0-9-]{1,64}$"),minutes:int=Query(60,ge=5,le=1440)):
    actor(request)
    return svc(request).dcgm.history(uuid,minutes)


@router.get("/projects/{project_id}/jobs")
def jobs(project_id:str,request:Request):
    return svc(request).jobs(actor(request)["id"],project_id)


@router.post("/projects/{project_id}/jobs", status_code=201)
def start_job(project_id:str,body:Job,request:Request,idempotency_key:str|None=Header(None)):
    if any(len(arg)>1024 or "\0" in arg for arg in body.args):
        raise HTTPException(422,"Invalid script argument")
    s=svc(request)
    return s.public(s.create(actor(request),project_id,"job",body.launch_values(),launch_key(idempotency_key)))


@router.post("/projects/{project_id}/jobs/{job_id}/cancel")
def cancel_job(project_id:str,job_id:str,request:Request):
    return svc(request).cancel(actor(request)["id"],project_id,job_id)


@router.get("/projects/{project_id}/jobs/{job_id}/logs")
def job_logs(project_id:str,job_id:str,request:Request):
    return svc(request).logs(actor(request)["id"],project_id,job_id)


class ScriptFile(BaseModel):
    path: str = Field(min_length=1, max_length=512)


def script_request(request, project_id, ident, body=None):
    service = svc(request)
    owner = actor(request)["id"]
    if not re.fullmatch(r'[a-f0-9-]{36}', ident):
        raise HTTPException(422, 'Invalid run identifier')
    connection = service.notebooks.connection(owner, project_id)
    # Connect only to the server-owned relay selected for this account and project.
    import http.client
    import json
    import socket
    client = http.client.HTTPConnection('localhost', timeout=6)
    try:
        client.sock = socket.socket(socket.AF_UNIX)
        client.sock.settimeout(6)
        client.sock.connect(connection['socket'])
        client.request('POST' if body else 'GET', '/labcompute/run/' + ident,
                       body=json.dumps({'path':body.path}) if body else None,
                       headers={'Authorization':'token '+connection['token'], 'Content-Type':'application/json'})
        response = client.getresponse()
        if response.status != 200:
            raise HTTPException(409 if response.status == 409 else 422 if response.status == 422 else 503,
                                {409:'Another script is running in this project',422:'Select a project Python file',
                                 404:'Run unavailable. Restart the project session after updating the server'}.get(
                                     response.status, 'Project runner unavailable'))
        result = json.loads(response.read(512*1024))
        return JSONResponse(result, headers={'Cache-Control':'no-store'})
    except (OSError, ValueError, http.client.HTTPException):
        raise HTTPException(503, 'Project session disconnected') from None
    finally:
        client.close()


@router.post("/projects/{project_id}/run/{ident}")
def run_file(project_id:str, ident:str, body:ScriptFile, request:Request):
    if not body.path.lower().endswith('.py') or any(p in ('', '.', '..') for p in body.path.split('/')):
        raise HTTPException(422, 'Select a project Python file')
    return script_request(request, project_id, ident, body)


@router.get("/projects/{project_id}/run/{ident}")
def run_result(project_id:str, ident:str, request:Request):
    return script_request(request, project_id, ident)


@router.get("/projects/{project_id}/jupyter")
def project_jupyter(project_id:str,request:Request):
    service = svc(request)
    owner = actor(request)["id"]
    return service.notebooks.status(owner, project_id) if service.notebooks.available else service.jupyter(owner, project_id)


@router.post("/projects/{project_id}/jupyter",status_code=202)
def start_jupyter(project_id:str,body:NotebookLimits,request:Request,idempotency_key:str|None=Header(None)):
    s=svc(request); user=actor(request)
    if s.notebooks.available:
        values = body.launch_values()
        values.update(s.device_request(values, s.core.project(user["id"], project_id)))
        return s.notebooks.start(user["id"], project_id, values)
    s.create(user,project_id,"jupyter",body.launch_values(),launch_key(idempotency_key))
    return s.jupyter(user["id"],project_id)


@router.post("/projects/{project_id}/jupyter/ide")
def ide_connection(project_id: str, request: Request):
    service = svc(request)
    owner = actor(request)["id"]
    with service.guard():
        if service.notebooks.available:
            return JSONResponse(service.notebooks.connection(owner, project_id), headers={"Cache-Control":"no-store"})
        state = service.jupyter(owner, project_id)
        if not state["available"] or state["state"] != "RUNNING":
            raise HTTPException(409, "Start the managed project notebook first")
        value = service.hub.ide_connection(owner, project_id, state["id"])
    return JSONResponse(value, headers={"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"})


@router.delete("/projects/{project_id}/jupyter")
def stop_jupyter(project_id:str,request:Request):
    service = svc(request)
    owner = actor(request)["id"]
    return service.notebooks.stop(owner, project_id) if service.notebooks.available else service.stop_jupyter(owner, project_id)


def bridge(request):
    s=svc(request)
    expected=s.hub.bridge
    if not expected or not hmac.compare_digest(request.headers.get("Authorization",""),"Bearer "+expected):
        raise HTTPException(403,"Hub service authentication required")
    return s


@router.get("/compute/hub-login")
def hub_login(request:Request,state:str):
    if not re.fullmatch(r"[A-Za-z0-9_-]{20,128}",state):
        raise HTTPException(400,"Invalid login state")
    s=svc(request)
    if not s.hub.available:
        raise HTTPException(503,"JupyterHub is not configured")
    try:
        ticket=s.issue_ticket(actor(request)["id"],state)
    except HTTPException as exc:
        if exc.status_code not in {401,403}:raise
        return RedirectResponse(s.hub.portal+"/?"+urlencode({"hub_login":state}),303,
                                headers={"Cache-Control":"no-store","Referrer-Policy":"no-referrer"})
    destination=s.hub.public+"/hub/labcompute-callback?"+urlencode({"code":ticket,"state":state})
    return RedirectResponse(destination,303,headers={"Cache-Control":"no-store","Referrer-Policy":"no-referrer"})


@router.post("/internal/compute/hub-exchange")
def hub_exchange(body:Ticket,request:Request):
    return {"name":bridge(request).exchange_ticket(body.code,body.state)}


@router.get("/internal/compute/spawn/{workload}")
def spawn_spec(workload:str,request:Request):
    s=bridge(request)
    row=s.get(workload)
    if row["kind"]!="jupyter" or row["state"] not in {"SUBMITTING","PENDING"}:
        raise HTTPException(409,"No active portal launch intent")
    s.core.user(row["owner"])
    return s.spec(row)


@router.get("/internal/compute/identity/{username}")
def hub_identity(username:str,request:Request):
    service=bridge(request)
    user=service.core.user(username)
    return {"name":user["id"]}
