"""Install this root-owned module on JupyterHub's Python path. Requires JupyterHub and batchspawner."""
import asyncio
import hmac
import json
import os
import pwd
import re
import secrets
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import quote, urlencode, urlsplit

import batchspawner.api
from batchspawner.batchspawner import JobStatus, SlurmSpawner
from jupyterhub.apihandlers import APIHandler, default_handlers
from jupyterhub.auth import Authenticator
from jupyterhub.handlers.base import BaseHandler
from jupyterhub.spawner import Spawner
from jupyterhub.utils import url_path_join
from labcompute_ports import owns_listener
from tornado import web
from tornado.httpclient import AsyncHTTPClient, HTTPRequest
from traitlets import Unicode


TERMINAL_JOBS={"COMPLETED","FAILED","CANCELLED","TIMEOUT","OUT_OF_MEMORY","NODE_FAIL","PREEMPTED","BOOT_FAIL",
               "DEADLINE","REVOKED","SPECIAL_EXIT","REJECTED"}


def setting(name):
    value=os.environ[name].rstrip("/")
    parsed=urlsplit(value)
    if (not parsed.hostname or parsed.username or parsed.password or parsed.query or parsed.fragment or
        parsed.scheme!="https" and not (parsed.scheme=="http" and parsed.hostname in {"127.0.0.1","localhost","::1"})):
        raise RuntimeError("Invalid configured service URL")
    return value


async def portal_service(path,payload=None):
    token=Path(os.environ["LABCOMPUTE_HUB_BRIDGE_KEY_FILE"]).read_text().strip()
    request=HTTPRequest(setting("LABCOMPUTE_PORTAL_API_URL")+"/api/internal/compute/"+path,
                        headers={"Authorization":"Bearer "+token,"X-LabCompute":"1","Content-Type":"application/json"},
                        method="POST" if payload is not None else "GET",
                        body=json.dumps(payload) if payload is not None else None,
                        follow_redirects=False,request_timeout=8)
    response=await AsyncHTTPClient().fetch(request)
    return json.loads(response.body)


class StartLogin(BaseHandler):
    async def get(self):
        state=secrets.token_urlsafe(32)
        next_url=self.get_next_url(default=self.hub.base_url)
        self.set_secure_cookie("lc-hub-login",json.dumps([state,next_url]),
                               path=self.hub.base_url,expires_days=.01,httponly=True,secure=True,samesite="Lax")
        self.set_header("Referrer-Policy","no-referrer")
        self.redirect(setting("LABCOMPUTE_PORTAL_URL")+"/api/compute/hub-login?"+urlencode({"state":state}))


class FinishLogin(BaseHandler):
    async def get(self):
        self.set_header("Cache-Control","no-store")
        self.set_header("Referrer-Policy","no-referrer")
        raw=self.get_secure_cookie("lc-hub-login",max_age_days=.01)
        self.clear_cookie("lc-hub-login",path=self.hub.base_url)
        if not raw: raise web.HTTPError(403)
        saved,next_url=json.loads(raw)
        state=self.get_argument("state","")
        if not hmac.compare_digest(saved,state): raise web.HTTPError(403)
        user=await self.login_user({"state":state,"code":self.get_argument("code","")})
        if not user: raise web.HTTPError(403)
        self.redirect(next_url)


class PortalAuthenticator(Authenticator):
    def login_url(self,base_url):
        return url_path_join(base_url,"labcompute-login")

    def get_handlers(self,app):
        return [(r"/labcompute-login",StartLogin),(r"/labcompute-callback",FinishLogin)]

    async def authenticate(self,handler,data):
        reply=await portal_service("hub-exchange",{"state":data["state"],"code":data["code"]})
        return reply["name"]

    async def refresh_user(self,user,handler=None):
        try:
            result=await portal_service("identity/"+quote(user.name,safe=""))
            return result["name"]==user.name
        except Exception:
            return False


IDE_TTL = 3600


def ide_note(project):
    return "LabCompute IDE for " + project


def revoke_ide_tokens(user, project):
    from jupyterhub import orm
    db = user.db
    tokens = db.query(orm.APIToken).filter_by(user_id=user.orm_user.id, note=ide_note(project)).all()
    for token in tokens:
        db.delete(token)
    db.commit()


class IDEConnection(APIHandler):
    @web.authenticated
    def post(self):
        service_key = Path(os.environ["LABCOMPUTE_HUB_TOKEN_FILE"]).read_text().strip()
        if not service_key or not hmac.compare_digest(self.get_auth_token() or "", service_key):
            raise web.HTTPError(403)
        data = self.get_json_body()
        if not isinstance(data, dict) or set(data) != {"owner", "project", "launch"}:
            raise web.HTTPError(400)
        owner = self.find_user(data["owner"])
        project = data["project"]
        spawner = owner.spawners.get(project) if owner else None
        if not (isinstance(spawner, PortalSlurmSpawner) and spawner.ready and spawner.lc_launch
                and spawner.lc_launch["id"] == data["launch"]):
            raise web.HTTPError(409)
        url = owner.public_url(project)
        if not url or urlsplit(url).scheme != "https":
            raise web.HTTPError(503, "Configure a public HTTPS notebook origin")
        token = owner.orm_user.new_api_token(scopes=["access:servers!server=" + owner.name + "/" + project],
                                            expires_in=IDE_TTL, note=ide_note(project))
        self.set_header("Cache-Control", "no-store")
        self.finish({"url": url, "token": token, "expires_in": IDE_TTL})


class PortNotification(APIHandler):
    @web.authenticated
    def post(self):
        data=self.get_json_body()
        if not isinstance(data,dict) or set(data)!={"port"} or type(data["port"]) is not int or not 1024<=data["port"]<=65535:
            raise web.HTTPError(400)
        token=self.get_auth_token()
        for spawner in getattr(self.current_user,"spawners",{}).values():
            if (isinstance(spawner,PortalSlurmSpawner) and spawner.lc_launch and not spawner.port and token
                    and hmac.compare_digest(spawner.api_token or "",token)):
                spawner.lc_reported_port=data["port"]
                self.set_status(201)
                self.finish({})
                return
        raise web.HTTPError(403)


# The stock port endpoint accepts arbitrary spawner fields. Replace its registration before Hub builds its routes.
def register_port_notification():
    found=[i for i,r in enumerate(default_handlers) if r[0]==r"/api/batchspawner"]
    if len(found)!=1 or default_handlers[found[0]][1] is not batchspawner.api.BatchSpawnerAPIHandler:
        raise RuntimeError("Unsupported batchspawner callback registration")
    default_handlers[found[0]]=(r"/api/batchspawner",PortNotification)


register_port_notification()
default_handlers.append((r"/api/labcompute/ide", IDEConnection))


class PortalSlurmSpawner(SlurmSpawner):
    """Use the platform broker for all scheduler actions; never format browser options into batch scripts."""
    ip=Unicode("127.0.0.1").tag(config=True)
    lc_launch=None
    lc_reported_port=None
    lc_start_task=None

    async def start(self):
        revoke_ide_tokens(self.user, self.name)
        self.lc_reported_port=None
        self.lc_start_task=asyncio.current_task()
        try:
            return await super().start()
        finally:
            self.lc_start_task=None

    def state_gethost(self):
        # Hub, proxy and all project kernels use the same compute host's loopback interface.
        return "127.0.0.1"

    def get_state(self):
        state=super().get_state()
        if self.lc_launch:state["labcompute"]=self.lc_launch
        return state

    def load_state(self,state):
        super().load_state(state)
        self.lc_launch=state.get("labcompute")

    def clear_state(self):
        self.lc_launch=None
        self.lc_reported_port=None
        super().clear_state()

    async def helper(self,action,payload,*,uid=None):
        uid=uid or self.lc_launch["uid"]
        if not re.fullmatch(r"lc[0-9a-f]{24}",uid):raise RuntimeError("Invalid project identity")
        proc=await asyncio.create_subprocess_exec("/usr/bin/sudo","-n","-u",uid,"--","/usr/local/libexec/labcompute-slurm",action,
                  env={"PATH":"/usr/bin:/bin","LC_ALL":"C"},cwd="/",stdin=asyncio.subprocess.PIPE,
                  stdout=asyncio.subprocess.PIPE,stderr=asyncio.subprocess.DEVNULL)
        try:
            output,_=await asyncio.wait_for(proc.communicate(json.dumps(payload).encode()),20)
        except (asyncio.TimeoutError,asyncio.CancelledError):
            if proc.returncode is None:
                proc.kill()
            await proc.wait()
            raise
        if proc.returncode:raise RuntimeError("Scheduler broker unavailable")
        return json.loads(output)

    async def submit_batch_script(self):
        ident=(self.user_options or {}).get("workload","")
        if not isinstance(ident,str) or not re.fullmatch(r"[0-9a-f]{32}",ident):raise web.HTTPError(403)
        spec=await portal_service("spawn/"+ident)
        if spec["id"]!=ident or spec["owner"]!=self.user.name or spec["project_id"]!=self.name:raise web.HTTPError(403)
        self.lc_launch={"id":ident,"uid":spec["runtime_user"],"created_at":datetime.now(timezone.utc).isoformat()}
        spec["singleuser_env"]={k:v for k,v in Spawner.get_env(self).items() if k.startswith("JUPYTERHUB_")}
        reply=await self.helper("hub-submit",spec)
        if reply.get("error")=="runtime_configuration":raise RuntimeError("The registered Python runtime or its execution image is unavailable")
        if reply.get("error"):raise RuntimeError("Slurm refused this notebook launch; check the project and private accounting configuration")
        self.job_id=str(reply["scheduler_id"])
        return self.job_id

    def lookup(self):
        return {"id":self.lc_launch["id"],"created_at":self.lc_launch["created_at"],"scheduler_id":self.job_id or None}

    async def query_job_status(self):
        if not self.lc_launch:return JobStatus.NOTFOUND
        launch=self.lc_launch
        request=self.lookup()
        try:
            record=(await self.helper("query",{"jobs":[request]},uid=launch["uid"])).get(request["id"])
        except (RuntimeError,OSError,asyncio.TimeoutError):
            return JobStatus.UNKNOWN
        if self.lc_launch is not launch:return JobStatus.NOTFOUND
        if not record:return JobStatus.UNKNOWN
        state=record["state"]
        self.job_status=state+" "+str(record.get("host") or "")
        if state in {"RUNNING","COMPLETING"}:
            # BatchSpawner.start stops calling query_job_status after its first RUNNING.
            # Its singleuser wrapper reports the port before Jupyter binds it. Keep only
            # the startup poll pending until the project UID owns that listener. Recovery,
            # health polling and stop must continue to see the scheduler's actual state.
            if asyncio.current_task() is self.lc_start_task:
                port=self.lc_reported_port
                if not port or not owns_listener(port,pwd.getpwnam(self.lc_launch["uid"]).pw_uid):
                    return JobStatus.PENDING
                self.port=port
            return JobStatus.RUNNING
        if state in {"PENDING","CONFIGURING","SUSPENDED","REQUEUED","REQUEUE_FED"}:return JobStatus.PENDING
        return JobStatus.NOTFOUND if state in TERMINAL_JOBS else JobStatus.UNKNOWN

    async def cancel_batch_job(self):
        if self.lc_launch:await self.helper("cancel",self.lookup())

    async def stop(self,now=False):
        revoke_ide_tokens(self.user, self.name)
        if not self.lc_launch:return
        uid=self.lc_launch["uid"]
        request=self.lookup()
        reply=await self.helper("cancel",request,uid=uid)
        # A queued job may stay PENDING after scancel acknowledges. Hub discards
        # spawner state on return, so wait for the broker's terminal receipt.
        while not now and reply["state"] not in TERMINAL_JOBS:
            await asyncio.sleep(self.startup_poll_interval)
            jobs=await self.helper("query",{"jobs":[request]},uid=uid)
            reply=jobs.get(request["id"])
            if not reply:
                # No scheduler record yet: reconcile the submission journal and
                # fence any delayed Hub retry under the original project identity.
                reply=await self.helper("cancel",request,uid=uid)
