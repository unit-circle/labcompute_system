"""Socket-activated bridge for Open OnDemand per-user workers on the submission node."""
import argparse
import json
import os
import re
import socket
import struct
from pathlib import Path

from fastapi import HTTPException
from pydantic import ValidationError

from .assets import init_assets
from .backup import writer_lock
from .compute_api import Job, launch_key
from .compute_backends import ComputeUnavailable, ServiceReply
from .compute_service import Compute
from .core import Core, CoreError


def dispatch(compute, username, request):
    person=compute.core.user(username)  # also enforces enabled account and first-login rotation
    action=request.get("action")
    pid=request.get("project")
    if action=="projects":
        return [{"id":p["id"],"name":p["name"]} for p in compute.core.projects(username)]
    if not isinstance(pid,str):
        raise HTTPException(422,"Missing project")
    if action=="devices":
        project=compute.core.project(username,pid)
        try:
            choices=[c["uuid"] for c in compute.dashboard(person)["gpu_choices"]]
        except (ComputeUnavailable,ServiceReply):
            choices=[]
        return {"preferred_device":project["preferred_device"],"gpu":project["gpu"],
                "choices":choices}
    if action=="jobs":return compute.jobs(username,pid)
    if action=="start":
        data=Job.model_validate(request.get("job"))
        if any(len(a)>1024 or "\0" in a for a in data.args):
            raise HTTPException(422,"Invalid script argument")
        return compute.public(compute.create(person,pid,"job",data.launch_values(),launch_key(request.get("key"))))
    if action=="cancel":
        return compute.cancel(username,pid,request.get("workload"))
    raise HTTPException(400,"Unknown queue operation")


def authorized_uid(conn, mapping_path):
    import pwd
    _,uid,_=struct.unpack("3i",conn.getsockopt(socket.SOL_SOCKET,socket.SO_PEERCRED,struct.calcsize("3i")))
    if uid in (0,os.getuid()):raise HTTPException(403,"A mapped OnDemand worker uid is required")
    info=mapping_path.lstat()
    if mapping_path.resolve()!=mapping_path or info.st_uid!=0 or info.st_mode&0o022:
        raise HTTPException(503,"OnDemand mapping permissions are invalid")
    mapped=json.loads(mapping_path.read_text()).get(pwd.getpwuid(uid).pw_name)
    if not isinstance(mapped,str) or not re.fullmatch(r"[a-z][a-z0-9_-]{1,31}",mapped):
        raise HTTPException(403,"OnDemand account has no LabCompute mapping")
    return mapped


def serve(compute, listener,mapping):
    while True:
        conn,_=listener.accept()
        with conn:
            conn.settimeout(10)
            try:
                username=authorized_uid(conn,mapping)
                with conn.makefile("rb") as inp:raw=inp.readline(32769)
                if len(raw)>32768:raise HTTPException(413,"Request too large")
                request=json.loads(raw)
                if not isinstance(request,dict):raise HTTPException(422,"Expected an object")
                data=dispatch(compute,username,request);status=200
            except (CoreError,HTTPException) as exc:
                status=exc.status_code;data=str(exc.detail)
            except (ComputeUnavailable,ServiceReply):
                status=503;data="The scheduler is unavailable"
            except (ValueError,TypeError,ValidationError):
                status=422;data="Invalid request"
            except Exception:
                status=500;data="The queue operation failed"
            try:conn.sendall(json.dumps({"status":status,"result":data}).encode()+b"\n")
            except OSError:pass


def main():
    p=argparse.ArgumentParser();p.add_argument("--root",required=True,type=Path)
    p.add_argument("--mapping",default=Path("/etc/labcompute/ood-users.json"),type=Path)
    args=p.parse_args()
    if os.name!="posix" or not hasattr(socket,"SO_PEERCRED") or os.getuid()==0:
        raise SystemExit("A non-root Linux service uid is required")
    if os.environ.get("LISTEN_PID")!=str(os.getpid()) or os.environ.get("LISTEN_FDS")!="1":
        raise SystemExit("Start through the supplied systemd socket")
    with writer_lock(args.root), socket.socket(fileno=3) as listener:
        if listener.family!=socket.AF_UNIX:raise SystemExit("A Unix socket is required")
        core=Core(args.root)
        init_assets(core)
        compute=Compute(core)
        serve(compute,listener,args.mapping)


if __name__=="__main__":main()
