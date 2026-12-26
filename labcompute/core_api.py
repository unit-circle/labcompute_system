"""Same-origin HTTP boundary for account and project operations."""
from __future__ import annotations

import asyncio
from typing import Any
from urllib.parse import quote

from fastapi import APIRouter, Request, Response
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, Field, SecretStr
from starlette.background import BackgroundTask

from .core import Core, CoreError, SESSION_TTL
from .file_preview import describe_file

router = APIRouter()
COOKIE = "labcompute_session"


def core(request: Request) -> Core:
    return request.app.state.core


def actor(request: Request) -> dict:
    user = core(request).session(request.cookies.get(COOKIE))
    if user["must_change_password"]:
        raise CoreError(403, "Change your temporary password before using the workspace")
    return user


class Payload(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Login(Payload):
    username: str = Field(max_length=64)
    password: str = Field(min_length=1, max_length=512)


class Password(Payload):
    current_password: str = Field(min_length=1, max_length=512)
    new_password: str = Field(min_length=10, max_length=512)


class Account(Payload):
    id: str = Field(min_length=2, max_length=32)
    label: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=10, max_length=512)


class ChangeAccount(Payload):
    role: str | None = None
    enabled: bool | None = None


class OwnershipTransfer(Payload):
    confirm: str = Field(min_length=2, max_length=32)
    revision: str = Field(pattern=r"^[a-f0-9]{64}$")
    current_password: SecretStr = Field(min_length=1, max_length=512)


class NewProject(Payload):
    cuda_toolkit: str = Field(default='', max_length=8)
    name: str = Field(min_length=1, max_length=64)
    runtime_id: str = Field(default="default", min_length=1, max_length=64)
    kind: str = "general"
    gpu: int | None = Field(default=None, ge=0, lt=4096)
    preferred_device: str | None = Field(default=None, max_length=68)
    env: dict[str, str] = Field(default_factory=dict)
    cover: dict[str, Any] | None = None


class ProjectDeletion(Payload):
    confirm: str = Field(min_length=1, max_length=64)


class ProjectEdit(Payload):
    cuda_toolkit: str | None = Field(default=None, max_length=8)
    name: str | None = Field(default=None, min_length=1, max_length=64)
    kind: str | None = None
    gpu: int | None = Field(default=None, ge=0, lt=4096)
    preferred_device: str | None = Field(default=None, max_length=68)
    env: dict[str, str] | None = None
    cover: dict[str, Any] | None = None


class Folder(Payload):
    path: str = Field(min_length=1, max_length=2048)


class TextFile(Folder):
    content: str
    etag: str | None = Field(default=None, max_length=100)
    new_path: str | None = Field(default=None, min_length=1, max_length=2048)


def session_info(user):
    return {"user": user, "capabilities": {"detected_gpu_preferences": True}}


@router.post("/auth/login")
def login(request: Request, body: Login, response: Response):
    token, user = core(request).login(body.username, body.password, request.client.host if request.client else "")
    response.set_cookie(COOKIE, token, max_age=SESSION_TTL, path="/api", httponly=True, samesite="lax",
                        secure=getattr(request.app.state, "cookie_secure", request.url.scheme == "https"))
    response.headers["Cache-Control"] = "no-store"
    return session_info(user)


@router.get("/auth/me")
def me(request: Request):
    return session_info(core(request).session(request.cookies.get(COOKIE)))


@router.post("/auth/logout", status_code=204)
def logout(request: Request):
    core(request).logout(request.cookies.get(COOKIE))
    response = Response(status_code=204)
    response.delete_cookie(COOKIE, path="/api", httponly=True, samesite="lax",
                           secure=getattr(request.app.state, "cookie_secure", request.url.scheme == "https"))
    return response


@router.post("/auth/password", status_code=204)
def change_password(request: Request, body: Password):
    user = core(request).session(request.cookies.get(COOKIE))
    core(request).change_password(user["id"], body.current_password, body.new_password)
    return logout(request)


@router.get("/accounts")
def accounts(request: Request):
    return {"accounts": core(request).list_accounts(actor(request)["id"])}


@router.post("/accounts", status_code=201)
def create_account(request: Request, body: Account):
    return core(request).create_account(actor(request)["id"], body.id, body.label, body.password)


@router.patch("/accounts/{account_id}")
def edit_account(request: Request, account_id: str, body: ChangeAccount):
    return core(request).update_account(actor(request)["id"], account_id, **body.model_dump())


@router.post("/accounts/{account_id}/transfer-ownership", status_code=204)
def transfer_ownership(request: Request, account_id: str, body: OwnershipTransfer):
    core(request).transfer_ownership(request.cookies.get(COOKIE), account_id, body.revision, body.confirm,
                                     body.current_password.get_secret_value())
    return logout(request)


@router.delete("/accounts/{account_id}", status_code=204)
def delete_account(request: Request, account_id: str, confirm: str):
    core(request).delete_account(actor(request)["id"], account_id, confirm)
    return Response(status_code=204)


@router.get("/runtimes")
def runtimes(request: Request):
    return core(request).runtimes(actor(request)["id"])


@router.get("/projects")
def list_projects(request: Request):
    return {"projects": core(request).projects(actor(request)["id"])}


@router.get("/file-drives")
def file_drives(request: Request):
    user = actor(request)
    notebooks = request.app.state.compute.notebooks
    return {"drives": core(request).file_drives(user["id"], notebooks=notebooks.available)}


@router.post("/projects", status_code=201)
def create_project(request: Request, body: NewProject):
    user=actor(request)
    check_device(request,user,body.preferred_device)
    return core(request).create_project(user["id"], **body.model_dump())


def check_device(request,user,device):
    if isinstance(device,str) and device.startswith("GPU-"):
        compute = getattr(request.app.state, "compute", None)
        if not compute:
            raise CoreError(503, "GPU inventory is unavailable")
        inventory = compute.dashboard(user)
        if not any(card["uuid"] == device for card in inventory["gpus"]):
            if "nvidia_smi_unavailable" in inventory["errors"]:
                raise CoreError(503, "GPU inventory could not confirm this device")
            raise CoreError(422, "This GPU was not detected on the server")


@router.get("/projects/{project_id}")
def project(request: Request, project_id: str):
    return core(request).project_view(actor(request)["id"], project_id)


@router.delete("/projects/{project_id}", status_code=204)
def delete_project(request: Request, project_id: str, body: ProjectDeletion):
    core(request).delete_project(actor(request)["id"], project_id, body.confirm)
    return Response(status_code=204)


@router.patch("/projects/{project_id}")
def change_project(request: Request, project_id: str, body: ProjectEdit):
    user=actor(request)
    if body.preferred_device and core(request).project(user["id"],project_id)["preferred_device"]!=body.preferred_device:
        check_device(request,user,body.preferred_device)
    return core(request).update_project(user["id"], project_id, body.model_dump(exclude_unset=True))


@router.patch("/projects/{project_id}/entry", status_code=204)
def rename_entry(request: Request, project_id: str, path: str, revision: str, name: str):
    core(request).change_entry(actor(request)["id"], project_id, path, revision, name)
    return Response(status_code=204)


@router.delete("/projects/{project_id}/folders", status_code=204)
def delete_folder(request: Request, project_id: str, path: str, revision: str):
    core(request).change_entry(actor(request)["id"], project_id, path, revision)
    return Response(status_code=204)


@router.get("/projects/{project_id}/files")
def files(request: Request, project_id: str, path: str = ""):
    return core(request).list_files(actor(request)["id"], project_id, path)


@router.post("/projects/{project_id}/folders", status_code=201)
def mkdir(request: Request, project_id: str, body: Folder):
    return core(request).mkdir(actor(request)["id"], project_id, body.path)


@router.get("/projects/{project_id}/file")
def read_file(request: Request, project_id: str, path: str, response: Response, preview: bool = False):
    service, owner = core(request), actor(request)["id"]
    if preview:
        with service.open_download(owner, project_id, path) as stream:
            result = describe_file(stream, path)
    else:
        result = service.read_file(owner, project_id, path)
    if "etag" in result:
        response.headers["ETag"] = '"' + result["etag"] + '"'
    return result


@router.put("/projects/{project_id}/file")
def write_file(request: Request, project_id: str, body: TextFile, response: Response):
    result = core(request).write_file(actor(request)["id"], project_id, **body.model_dump())
    response.headers["ETag"] = '"' + result["etag"] + '"'
    return result


@router.delete("/projects/{project_id}/file", status_code=204)
def delete_file(request: Request, project_id: str, path: str, etag: str):
    core(request).delete_file(actor(request)["id"], project_id, path, etag)
    return Response(status_code=204)


@router.get("/projects/{project_id}/download")
def download(request: Request, project_id: str, path: str):
    stream = core(request).open_download(actor(request)["id"], project_id, path)
    def chunks():
        try:
            while block := stream.read(256 * 1024):
                yield block
        finally:
            stream.close()
    return StreamingResponse(chunks(), media_type="application/octet-stream", headers={
        "Content-Disposition": "attachment; filename*=UTF-8''" + quote(path.split("/")[-1], safe=""),
        "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store",
    }, background=BackgroundTask(stream.close))


@router.post("/projects/{project_id}/upload", status_code=201)
async def upload(request: Request, project_id: str, path: str):
    service = core(request)
    user = await run_in_threadpool(actor, request)
    limit = service.upload_limit
    length = request.headers.get("content-length")
    if length and (not length.isdigit() or (limit and int(length) > limit)):
        raise CoreError(413, "Project file upload is too large")
    count = 0
    staging = service.upload_target(user["id"], project_id, path)
    out = await run_in_threadpool(staging.__enter__)
    try:
        async for chunk in request.stream():
            count += len(chunk)
            if limit and count > limit:
                raise CoreError(413, "Project file upload is too large")
            if chunk:
                await run_in_threadpool(out.write, chunk)
        # Revocation during transfer also prevents publishing the staged file.
        await run_in_threadpool(actor, request)
    except BaseException as error:
        await asyncio.shield(run_in_threadpool(staging.__exit__, type(error), error, error.__traceback__))
        raise
    await asyncio.shield(run_in_threadpool(staging.__exit__, None, None, None))
    return {"path": path, "size": count}
