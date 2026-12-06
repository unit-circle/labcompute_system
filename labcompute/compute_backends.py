"""External services. All target addresses and executables are deployment settings."""
import http.client
import json
import os
import re
import shutil
import subprocess
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

from .compute_metrics import DCGM_FIELDS, merge_dcgm, number

IDENTITY = re.compile(r"lc[a-f0-9]{24}\Z")
TERMINAL = frozenset({"COMPLETED","FAILED","CANCELLED","TIMEOUT","OUT_OF_MEMORY","NODE_FAIL","PREEMPTED","BOOT_FAIL","DEADLINE","REVOKED","SPECIAL_EXIT","STOPPED","REJECTED"})


class ComputeUnavailable(Exception):
    pass


class SubmissionRejected(ComputeUnavailable):
    """The helper confirmed that no scheduler job was created."""


class ServiceReply(Exception):
    def __init__(self, status, service):
        self.status = status
        super().__init__(f"{service} returned HTTP {status}")


def instant():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def base_url(value):
    if not value:
        return None
    url = urllib.parse.urlsplit(value)
    local = url.hostname in {"localhost", "127.0.0.1", "::1"}
    if not url.hostname or url.username or url.password or url.query or url.fragment or url.scheme not in ({"http","https"} if local else {"https"}):
        raise ValueError("Service URLs require HTTPS (or loopback HTTP), without credentials, query or fragment.")
    return value.rstrip("/")


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def request_json(service, method, url, token="", payload=None, timeout=5):
    headers = {"Accept":"application/json", "User-Agent":"LabCompute/1"}
    if token:
        headers["Authorization"] = "Bearer " + token
    if payload is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=json.dumps(payload).encode() if payload is not None else None,
                                 headers=headers, method=method)
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    try:
        with opener.open(req, timeout=timeout) as resp:
            body = resp.read(2 * 1024 * 1024 + 1)
        if len(body) > 2 * 1024 * 1024:
            raise ComputeUnavailable(service + " reply exceeds size limit")
        return json.loads(body) if body else {}
    except urllib.error.HTTPError as exc:
        raise ServiceReply(exc.code, service) from None
    except (OSError, ValueError, http.client.HTTPException) as exc:
        raise ComputeUnavailable(service + " unavailable") from exc


def secret_file(env_name):
    value = os.environ.get(env_name)
    if not value:
        return ""
    return Path(value).read_text("utf-8").strip()


def unique_bindings(config):
    if not isinstance(config,dict):return {}
    counts={}
    for gres in config.values():
        if isinstance(gres,str):counts[gres.lower()]=counts.get(gres.lower(),0)+1
    return {uuid:gres for uuid,gres in config.items() if isinstance(uuid,str) and re.fullmatch(r"GPU-[A-Za-z0-9-]{1,64}",uuid)
            and isinstance(gres,str) and re.fullmatch(r"[A-Za-z0-9_.-]+",gres) and counts[gres.lower()]==1}


class Slurm:
    def __init__(self):
        self.helper = os.environ.get("LABCOMPUTE_SLURM_HELPER", "/usr/local/libexec/labcompute-slurm")
        self.enabled = os.environ.get("LABCOMPUTE_SLURM_ENABLED") == "1"

    @property
    def bindings(self):
        if not self.enabled:return {}
        try:
            path=Path("/etc/labcompute/compute-runtime.json")
            return unique_bindings(json.loads(path.read_text("utf-8")).get("gpu_bindings"))
        except (OSError,ValueError,AttributeError):
            return {}

    @property
    def available(self):
        return self.enabled and os.name == "posix" and bool(shutil.which("sudo")) and os.path.isfile(self.helper) and os.access(self.helper, os.X_OK)

    def call(self, uid, action, payload):
        if not self.available or not IDENTITY.fullmatch(uid or ""):
            raise ComputeUnavailable("Slurm or project OS identity is not configured")
        try:
            result = subprocess.run(["/usr/bin/sudo", "-n", "-u", uid, "--", self.helper, action],
                                    input=json.dumps(payload).encode(), capture_output=True, check=False, timeout=18,
                                    env={"PATH":"/usr/bin:/bin", "LC_ALL":"C"}, cwd="/")
            if result.returncode or len(result.stdout) > 2 * 1024 * 1024:
                raise ComputeUnavailable("Slurm helper could not complete the request")
            reply=json.loads(result.stdout)
            if reply.get("error")=="privacy_configuration":
                raise SubmissionRejected("Cannot confirm private Slurm accounting. Check controller and database PrivateData and AccountingStoreFlags before launching.")
            if reply.get("error")=="runtime_configuration":
                raise SubmissionRejected("The registered Python runtime or its execution image has changed or is unavailable")
            if reply.get("error")=="submission_rejected":
                raise SubmissionRejected("The Slurm submission was rejected; check limits, account association and runtime configuration")
            return reply
        except (OSError, subprocess.SubprocessError, ValueError) as exc:
            raise ComputeUnavailable("Slurm helper unavailable; submission state may need reconciliation") from exc


class Hub:
    # Hub may wait ten seconds for a named server before replying with HTTP 202.
    lifecycle_timeout = 20

    def __init__(self):
        self.api = base_url(os.environ.get("LABCOMPUTE_HUB_API_URL"))
        self.public = base_url(os.environ.get("LABCOMPUTE_HUB_URL"))
        self.portal = base_url(os.environ.get("LABCOMPUTE_PORTAL_URL"))
        self.token = secret_file("LABCOMPUTE_HUB_TOKEN_FILE")
        self.bridge = secret_file("LABCOMPUTE_HUB_BRIDGE_KEY_FILE")

    @property
    def available(self):
        return bool(self.api and self.public and self.portal and self.token and len(self.bridge)>=32)

    def path(self, owner, project_id=""):
        return "/users/" + urllib.parse.quote(owner,safe="") + ("/servers/" + urllib.parse.quote(project_id,safe="") if project_id else "")

    def query(self, owner, project_id):
        if not self.available:
            raise ComputeUnavailable("JupyterHub is not configured")
        try:
            user = request_json("JupyterHub","GET",self.api+self.path(owner),self.token)
        except ServiceReply as exc:
            if exc.status == 404:
                return "STOPPED"
            raise
        server = user.get("servers",{}).get(project_id,{})
        if server.get("pending"):
            return "STOPPING" if server["pending"] == "stop" else "PENDING"
        return "RUNNING" if server.get("ready") else "STOPPED"

    def start(self, owner, project_id, workload):
        # Registering an existing Hub user is idempotent (409).
        try:
            request_json("JupyterHub","POST",self.api+self.path(owner),self.token,{})
        except ServiceReply as exc:
            if exc.status != 409:
                raise
        request_json("JupyterHub", "POST", self.api + self.path(owner, project_id), self.token,
                     {"workload": workload}, timeout=self.lifecycle_timeout)

    def stop(self, owner, project_id):
        if self.query(owner,project_id) not in {"STOPPED","STOPPING"}:
            request_json("JupyterHub", "DELETE", self.api + self.path(owner, project_id), self.token,
                         timeout=self.lifecycle_timeout)

    def ide_connection(self, owner, project_id, launch):
        return request_json("JupyterHub", "POST", self.api + "/labcompute/ide", self.token,
                            {"owner": owner, "project": project_id, "launch": launch})

    def link(self, owner, project_id):
        # The authenticated Hub redirects ready named servers to the correct user origin.
        return self.public + "/hub/spawn-pending/" + urllib.parse.quote(owner,safe="") + "/" + urllib.parse.quote(project_id,safe="")


class Dcgm:
    def __init__(self):
        self.base = base_url(os.environ.get("LABCOMPUTE_PROMETHEUS_URL"))
        self.target = os.environ.get("LABCOMPUTE_DCGM_INSTANCE")
        self.token = secret_file("LABCOMPUTE_PROMETHEUS_TOKEN_FILE")

    @property
    def available(self):
        return bool(self.base and self.target)

    def enrich(self, devices):
        if not self.available:
            return False
        # Range vectors preserve exporter sample timestamps; instant vector selectors may
        # return the evaluation time even for a stale value within Prometheus lookback.
        expression = '{__name__=~"'+"|".join(DCGM_FIELDS)+'",instance='+json.dumps(self.target)+'}[45s]'
        url=self.base+"/api/v1/query?"+urllib.parse.urlencode({"query":expression})
        result=request_json("Prometheus","GET",url,self.token,timeout=3)
        if result.get("status")!="success" or result.get("data",{}).get("resultType")!="matrix":
            raise ComputeUnavailable("invalid DCGM query response")
        samples=[{"metric":s["metric"],"value":s["values"][-1]} for s in result["data"]["result"] if s.get("values")]
        return merge_dcgm(devices,samples,time.time())

    def history(self,uuid,minutes):
        if not self.available:
            raise ComputeUnavailable("DCGM history requires a configured Prometheus target")
        end=int(time.time()); start=end-minutes*60
        transform={name:spec for name,spec in DCGM_FIELDS.items() if spec[0]!="memory_total_bytes"}
        fields="|".join(transform)
        selector='{instance='+json.dumps(self.target)+',UUID='+json.dumps(uuid)+',__name__=~"'+fields+'"}'
        bins={}; width=max(1,(end-start+239)//240)
        # Raw range vectors retain actual scrape times. Bounded chunks avoid an unbounded matrix.
        chunk_end=end
        while chunk_end>start:
            seconds=min(3600,chunk_end-start)
            url=self.base+"/api/v1/query?"+urllib.parse.urlencode({"query":selector+"["+str(seconds)+"s]","time":chunk_end})
            response=request_json("Prometheus","GET",url,self.token,timeout=4)
            if response.get("status")!="success" or response.get("data",{}).get("resultType")!="matrix":
                raise ComputeUnavailable("Invalid DCGM history response")
            matched={}
            for series in response["data"].get("result",[]):
                labels=series.get("metric",{}); name=labels.get("__name__"); field=transform.get(name)
                if not field or labels.get("UUID")!=uuid or any(labels.get(k) for k in ("hpc_job","GPU_I_ID","GPU_I_PROFILE")):
                    continue
                matched[name]=None if name in matched else series.get("values",[])
            for name,values in matched.items():
                field,scale=transform[name]
                for raw_time,raw_value in values or []:
                    stamp=number(raw_time); val=number(raw_value,scale)
                    if stamp is None or val is None or not start<=stamp<=end:continue
                    bucket=min(239,int((stamp-start)//width))
                    point=bins.setdefault(bucket,{"sample_timestamps":{},**{v[0]:None for v in transform.values()}})
                    if stamp>=point["sample_timestamps"].get(field,0):
                        point["sample_timestamps"][field]=stamp;point[field]=val
            chunk_end-=seconds
        points=[{**p,"timestamp":max(p["sample_timestamps"].values())} for _,p in sorted(bins.items())]
        return {"uuid":uuid,"sampled_at":instant(),"source":"prometheus-dcgm","points":points}
