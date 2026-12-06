"""Bounded, static Pyright analysis of an authenticated project snapshot."""
import asyncio
import json
import os
import re
import shutil
import stat
import subprocess
import tempfile
import threading
from collections import deque
from pathlib import Path
from typing import Literal
from urllib.parse import quote, urlsplit
from urllib.request import url2pathname

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

from . import assets
from .core import CoreError, _folder, _special, split_path
from .core_api import actor, core
from .project_environment import _base_packages
from .type_index import published_index


router = APIRouter()
PYRIGHT_ROOT = Path(__file__).resolve().parents[1] / "desktop" / "ide" / "node_modules" / "pyright"
SLOTS = threading.BoundedSemaphore(3)
FILE_BYTES = 512 * 1024
TREE_BYTES = 6 * 1024 * 1024
MAX_MESSAGE = 8 * 1024 * 1024
METHODS = {"completion":"textDocument/completion", "signature":"textDocument/signatureHelp",
           "definition":"textDocument/definition", "diagnostics":"textDocument/diagnostic"}


class AnalysisRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    method: Literal["completion","signature","definition","diagnostics"]
    path: str = Field(min_length=1, max_length=2048)
    text: str = Field(max_length=FILE_BYTES)
    line: int = Field(ge=0, le=FILE_BYTES)
    character: int = Field(ge=0, le=FILE_BYTES)


def copy_sources(store, owner, project_id, target, opened):
    """Use the portal's no-link file access, even if project files change during analysis."""
    pending = deque([()])
    total = files = entries = 0
    limited = False
    ancestors = tuple(opened.split("/")[:-1])
    while pending:
        parts = pending.popleft()
        try:
            with _folder(store.homes, [owner, project_id, *parts]) as folder, os.scandir(
                    folder.fd if folder.fd is not None else folder.path) as scan:
                for entry in scan:
                    entries += 1
                    if entries > 8192 or files >= 160 or total >= TREE_BYTES:
                        return True
                    name = entry.name
                    if name.startswith(".") or name in {"__pycache__", "node_modules", "venv"}:
                        continue
                    try:
                        split_path(name)
                        info = entry.stat(follow_symlinks=False)
                        if _special(info):
                            continue
                        child = (*parts, name)
                        if stat.S_ISDIR(info.st_mode):
                            if len(child) > 24 or len(pending) >= 256:
                                limited = True
                            elif ancestors[:len(child)] == child:
                                pending.appendleft(child)
                            else:
                                pending.append(child)
                        elif (stat.S_ISREG(info.st_mode) and name.endswith((".py",".pyi")) and
                              "/".join(child) != opened):
                            if info.st_size > FILE_BYTES or total + info.st_size > TREE_BYTES:
                                limited = True
                                continue
                            with folder.open_read(name) as stream:
                                data = stream.read(min(FILE_BYTES, TREE_BYTES-total) + 1)
                            if len(data) > min(FILE_BYTES, TREE_BYTES-total):
                                limited = True
                                continue
                            dest = target.joinpath(*child)
                            dest.parent.mkdir(parents=True, exist_ok=True)
                            dest.write_bytes(data)
                            total += len(data)
                            files += 1
                    except (FileNotFoundError, PermissionError, CoreError):
                        continue
        except (FileNotFoundError, PermissionError, CoreError):
            continue
    return limited


def safe_definition(uri, root):
    url = urlsplit(uri)
    if url.scheme != "file" or url.netloc or url.query or url.fragment:
        return None
    encoded = re.sub(r"^/([a-z])%3a/", r"/\1:/", url.path, flags=re.I) if os.name=="nt" else url.path
    candidate = Path(url2pathname(encoded))
    if not candidate.is_relative_to(root) or ".." in candidate.parts or candidate.suffix not in (".py", ".pyi"):
        return None
    if not candidate.resolve().is_relative_to(root) or not candidate.is_file():
        return None
    return "project:///" + quote(candidate.relative_to(root).as_posix(), safe="/")


async def send(stream, message):
    body = json.dumps({"jsonrpc":"2.0", **message},ensure_ascii=True,separators=(",",":")).encode("ascii")
    stream.write(f"Content-Length: {len(body)}\r\n\r\n".encode("ascii") + body)
    await stream.drain()


async def receive(stream):
    size = None
    while True:
        header = await stream.readline()
        if not header:
            raise ValueError("Language worker exited")
        if header in (b"\r\n", b"\n"):
            break
        name, _, value = header.partition(b":")
        if name.lower() == b"content-length":
            size = int(value.strip())
    if size is None or not 0 < size <= MAX_MESSAGE:
        raise ValueError("Invalid language worker response")
    return json.loads(await stream.readexactly(size))


async def run_lsp(node, root, paths, body):
    # No child processes or filesystem writes are granted to Node. No project
    # configuration/plugins are copied. Type information is read only within the approved roots.
    roots = [str(p) for p in [root, PYRIGHT_ROOT, *paths]]
    if os.name == "nt":
        # Pyright uses lower-case drive letters in file URIs. Node's permission prefix
        # comparisons are case-sensitive even on Windows.
        roots += [p[:1].lower()+p[1:] for p in roots if len(p)>2 and p[1]==":"]
    permissions = ["--allow-fs-read="+p for p in dict.fromkeys(roots)]
    env = {key:os.environ[key] for key in ("SYSTEMROOT","WINDIR","LANG") if key in os.environ}
    process = await asyncio.create_subprocess_exec(node, "--permission", "--max-old-space-size=384",
        *permissions, str(PYRIGHT_ROOT/"langserver.index.js"), "--stdio", cwd=root, env=env,
        stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
        creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
    uri = root.joinpath(*body.path.split("/")).as_uri()
    async def response(number):
        while True:
            msg = await receive(process.stdout)
            if "method" in msg and "id" in msg:
                # No client extensions or workspace services are exposed to the worker.
                result = [None]*len(msg.get("params",{}).get("items",[])) if msg["method"]=="workspace/configuration" else None
                await send(process.stdin, {"id":msg["id"],"result":result})
            elif msg.get("id") == number:
                if "error" in msg:
                    raise ValueError("Language worker rejected the request")
                return msg.get("result")
            elif (body.method=="diagnostics" and number==2 and msg.get("method")=="textDocument/publishDiagnostics"
                  and msg.get("params",{}).get("uri")==uri):
                return {"items":msg["params"]["diagnostics"]}
    try:
        await send(process.stdin,{"id":1,"method":"initialize","params":{
            "processId":None, "rootUri":root.as_uri(), "workspaceFolders":[{"uri":root.as_uri(),"name":"project"}],
            "capabilities":{"textDocument":{"diagnostic":{}}}}})
        await response(1)
        await send(process.stdin,{"method":"initialized","params":{}})
        await send(process.stdin,{"method":"textDocument/didOpen","params":{"textDocument":{
            "uri":uri,"languageId":"python","version":1,"text":body.text}}})
        params = {"textDocument":{"uri":uri}}
        if body.method != "diagnostics":
            params["position"] = {"line":body.line,"character":body.character}
        await send(process.stdin,{"id":2,"method":METHODS[body.method],"params":params})
        return await response(2)
    finally:
        if process.returncode is None:
            try:
                process.kill()
            except ProcessLookupError:
                pass
        await process.communicate()


def public_result(method, result, root):
    if method == "definition":
        output = []
        for item in result if isinstance(result,list) else [result] if result else []:
            uri = safe_definition(item.get("uri") or item.get("targetUri",""),root)
            if uri:
                output.append({"uri":uri,"range":item.get("range") or item["targetSelectionRange"]})
        return output
    if method == "completion":
        entries = result.get("items",[]) if isinstance(result,dict) else result or []
        keys = ("label","kind","insertText","insertTextFormat","sortText","filterText","textEdit")
        return {"isIncomplete":bool(isinstance(result,dict) and result.get("isIncomplete") or len(entries)>250),
                "items":[{key:item[key] for key in keys if key in item} for item in entries[:250]]}
    if method == "signature":
        if not result:
            return None
        signatures = [{"label":s["label"],"parameters":[{"label":p["label"]} for p in s.get("parameters",[])]}
                      for s in result.get("signatures",[])[:32]]
        return {"signatures":signatures, "activeSignature":result.get("activeSignature",0),
                "activeParameter":result.get("activeParameter",0)}
    return {"items":[{k:x[k] for k in ("range","message","severity","source") if k in x}
                     for x in (result or {}).get("items",[])[:120]]}


def unavailable(message):
    return {"available":False,"detail":message,"result":None}


def analyse(store, owner, project_id, body):
    project = store.project(owner, project_id)
    parts = split_path(body.path)
    if not parts[-1].endswith((".py",".pyi")):
        raise HTTPException(422,"Choose a Python file")
    try:
        data = body.text.encode("utf-8")
    except UnicodeEncodeError:
        raise HTTPException(422,"Use valid Unicode text") from None
    if len(data)>FILE_BYTES:
        raise HTTPException(413,"This Python file exceeds the analysis limit")
    node = shutil.which("node")
    if not node or not (PYRIGHT_ROOT/"langserver.index.js").is_file():
        return unavailable("Install the pinned server IDE dependencies and Node.js 24 to enable Pyright.")
    if not SLOTS.acquire(blocking=False):
        return unavailable("Code analysis is busy. Retry shortly.")
    try:
        runtime = assets.project_runtime(store, project["runtime_id"], project["runtime_fingerprint"])
        paths = [Path(p).resolve() for p in assets.runtime_paths(store,owner,project_id)]
        notes = []
        if not runtime["image"] and not store.fs_helper and os.getenv("LABCOMPUTE_MODE") != "production":
            try:
                site_roots = _base_packages(runtime,False)["analysis_roots"]
            except (OSError, ValueError, KeyError, subprocess.SubprocessError):
                site_roots = []
                notes.append("The selected Python could not report its package paths. Project sources and selected package overlays are available.")
            for raw_path in site_roots:
                site_packages = Path(raw_path).resolve()
                # site.getsitepackages() on Windows also returns the entire interpreter
                # prefix. Grant only package roots to the isolated worker.
                if (site_packages.name.lower() in {"site-packages","dist-packages"} and
                        site_packages not in paths and site_packages.is_dir()):
                    paths.append(site_packages)
        elif (index := published_index(runtime)) is not None:
            paths.append(index)
        else:
            notes.append("Base image packages are not indexed. Project sources and selected package overlays are available.")
        with tempfile.TemporaryDirectory(prefix="lsp-",dir=store.private) as tmp:
            root = Path(tmp).resolve()
            if copy_sources(store,owner,project_id,root,body.path):
                notes.append("Large project: only a bounded set of Python sources was indexed.")
            main = root.joinpath(*parts)
            main.parent.mkdir(parents=True,exist_ok=True)
            main.write_bytes(data)
            config = {"include":[body.path],"extraPaths":[str(p) for p in paths],
                      "typeCheckingMode":"basic","reportMissingModuleSource":False}
            if runtime["python"]:
                config["pythonVersion"]=".".join(runtime["python"].split(".")[:2])
            (root/"pyrightconfig.json").write_text(json.dumps(config),encoding="utf-8")
            result = asyncio.run(asyncio.wait_for(run_lsp(node,root,paths,body), timeout=12))
            values = public_result(body.method,result,root)
        store.project(owner,project_id)
        return {"available":True,"detail":" ".join(notes) or None,"result":values}
    except HTTPException as exc:
        if exc.status_code not in (409,503):
            raise
        return unavailable("Project interpreter or package environment unavailable.")
    except (OSError, ValueError, EOFError, asyncio.TimeoutError, asyncio.IncompleteReadError):
        return unavailable("Pyright could not finish this analysis. Check the server IDE runtime and retry.")
    finally:
        SLOTS.release()


@router.post("/projects/{project_id}/intelligence")
def intelligence(request:Request, project_id:str, body:AnalysisRequest):
    return analyse(core(request), actor(request)["id"], project_id, body)
