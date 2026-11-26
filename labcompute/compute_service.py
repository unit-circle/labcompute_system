"""Durable workload ownership and lifecycle; the scheduler is authoritative for job state."""
import contextlib
import hashlib
import json
import os
import secrets
import socket
import sqlite3
import time
import uuid
from datetime import datetime
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from pathlib import PurePosixPath

from fastapi import HTTPException

from .compute_backends import ComputeUnavailable, Dcgm, Hub, IDENTITY, ServiceReply, Slurm, SubmissionRejected, TERMINAL, instant
from .compute_metrics import NodeMetrics


def deny(status, message):
    raise HTTPException(status_code=status, detail=message)


def settings_spec():
    return {key:int(os.environ.get(env, default)) for key,env,default in (
        ("cpus","LABCOMPUTE_MAX_CPUS",64), ("memory_mb","LABCOMPUTE_MAX_MEMORY_MB",262144),
        ("gpus","LABCOMPUTE_MAX_GPUS",1), ("time_minutes","LABCOMPUTE_MAX_MINUTES",1440))}


def integrate_paths(core, owner, project_id):
    from .assets import runtime_paths
    return [str(path) for path in runtime_paths(core, owner, project_id)]


class Compute:
    def __init__(self, core, *, slurm=None, hub=None, dcgm=None, metrics=None, paths=None):
        self.core = core
        self.path = core.private / "compute.sqlite3"
        self.slurm = slurm if slurm is not None else Slurm()
        self.hub = hub if hub is not None else Hub()
        self.dcgm = dcgm if dcgm is not None else Dcgm()
        self.metrics = metrics or NodeMetrics(os.environ.get("LABCOMPUTE_CGROUP_ROOT"))
        self.paths = paths or integrate_paths
        with self.db() as con:
            con.executescript("""
            CREATE TABLE IF NOT EXISTS workloads (
              id TEXT PRIMARY KEY, kind TEXT NOT NULL, owner TEXT NOT NULL, project_id TEXT NOT NULL,
              project_name TEXT NOT NULL, runtime_user TEXT NOT NULL, state TEXT NOT NULL, scheduler_id TEXT,
              cpus INTEGER NOT NULL, memory_mb INTEGER NOT NULL, gpus INTEGER NOT NULL, time_minutes INTEGER NOT NULL,
              script TEXT, args TEXT NOT NULL, env TEXT NOT NULL, directory TEXT NOT NULL,
              created_at TEXT NOT NULL, updated_at TEXT NOT NULL, reason TEXT, request_key TEXT,
              UNIQUE(project_id,kind,request_key));
            CREATE INDEX IF NOT EXISTS jobs_by_project ON workloads(project_id,created_at);
            CREATE TABLE IF NOT EXISTS hub_tickets (
              digest TEXT PRIMARY KEY, username TEXT NOT NULL, state TEXT NOT NULL, expires REAL NOT NULL);
            """)
            columns={r[1] for r in con.execute("PRAGMA table_info(workloads)")}
            if "requested_gpu_uuid" not in columns:
                con.execute("ALTER TABLE workloads ADD COLUMN requested_gpu_uuid TEXT")

    @contextlib.contextmanager
    def db(self):
        con=sqlite3.connect(self.path,timeout=15)
        con.row_factory=sqlite3.Row
        try:
            with con:
                yield con
        finally:
            con.close()

    @contextlib.contextmanager
    def guard(self):
        # Separate lock DB: Hub must read committed launch intent while its REST request is pending.
        con=sqlite3.connect(self.core.private/"compute-operations.sqlite3",timeout=25)
        try:
            con.execute("BEGIN IMMEDIATE")
            yield
        except sqlite3.OperationalError as exc:
            raise ComputeUnavailable("scheduler operation is busy") from exc
        finally:
            con.close()

    def rows(self, where="", params=()):
        with self.db() as con:
            return [dict(row) for row in con.execute("SELECT * FROM workloads "+where+" ORDER BY created_at DESC,rowid DESC",params)]

    def get(self, id):
        rows=self.rows("WHERE id=?",(id,))
        if not rows:
            deny(404,"Workload unavailable")
        return rows[0]

    def owned(self, owner, project_id, job_id):
        self.core.project(owner,project_id)
        row=self.get(job_id)
        if row["owner"]!=owner or row["project_id"]!=project_id:
            deny(404,"Workload unavailable")
        return row

    def update(self, id, state, scheduler_id=None, reason=None):
        # Late poll results cannot resurrect a transactionally confirmed terminal job.
        with self.db() as con:
            con.execute("BEGIN IMMEDIATE")
            current=con.execute("SELECT state,scheduler_id,reason FROM workloads WHERE id=?",(id,)).fetchone()
            if current and current["state"] not in TERMINAL:
                if current["state"]=="STOPPING" and state in {"PENDING","RUNNING","CONFIGURING","SUBMITTING"}:
                    state="STOPPING"
                if state==current["state"] and (scheduler_id or current["scheduler_id"])==current["scheduler_id"] and reason==current["reason"]:
                    return
                con.execute("UPDATE workloads SET state=?,scheduler_id=COALESCE(?,scheduler_id),reason=?,updated_at=? WHERE id=?",
                            (state,scheduler_id,reason,instant(),id))

    def public(self, row):
        return {key:row.get(key) for key in ("id","kind","owner","project_id","project_name","state","scheduler_id","script",
                                            "created_at","updated_at","cpus","memory_mb","gpus","time_minutes","reason","requested_gpu_uuid")}

    def spec(self,row):
        return {"id":row["id"], "kind":row["kind"], "directory":row["directory"], "project_id":row["project_id"],
                "runtime_user":row["runtime_user"], "owner":row["owner"], "cpus":row["cpus"], "gpus":row["gpus"],
                "memory_mb":row["memory_mb"], "time_minutes":row["time_minutes"], "script":row["script"],
                "args":json.loads(row["args"]), "env_paths":json.loads(row["env"]), "gpu_uuid":row.get("requested_gpu_uuid")}

    def create(self, actor, project_id, kind, values, key=None):
        owner=actor["id"]
        with self.guard():
            project=self.core.project(owner,project_id)
            uid=project.get("runtime_user")
            if not IDENTITY.fullmatch(uid or "") or not self.slurm.available:
                deny(503,"This project needs its provisioned Linux identity and a configured Slurm worker")
            if kind=="jupyter" and not self.hub.available:
                deny(503,"JupyterHub is not configured")
            if key:
                found=self.rows("WHERE project_id=? AND kind=? AND request_key=?",(project_id,kind,key))
                if found:
                    row=found[0]
                    if any(row[k]!=values[k] for k in settings_spec()) or row.get("requested_gpu_uuid")!=values.get("gpu_uuid") or row["script"]!=values.get("script") or json.loads(row["args"])!=values.get("args",[]):
                        deny(409,"Idempotency key already used for another launch")
                    return row
            if kind=="jupyter":
                records=self.rows("WHERE project_id=? AND kind='jupyter'",(project_id,))
                if records and records[0]["state"] not in TERMINAL:
                    live=self.jupyter_status(records[0])
                    if live["state"] not in TERMINAL:
                        return self.get(records[0]["id"])
            for name,limit in settings_spec().items():
                if not (0 if name=="gpus" else 1) <= values[name] <= limit:
                    deny(422,"Requested "+name+" exceeds configured limits")
            if values.get("gpu_uuid") and (values["gpus"]!=1 or values["gpu_uuid"] not in self.slurm.bindings):
                deny(422,"Requested GPU has no configured Slurm device binding")
            limits=int(os.environ.get("LABCOMPUTE_MAX_ACTIVE_PER_USER",16))
            active=sum(r["state"] not in TERMINAL for r in self.rows("WHERE owner=?",(owner,)))
            if active>=limits:
                deny(429,"Active workload limit reached")
            if kind=="jupyter":
                self.slurm.call(uid,"preflight",{})
            directory=self.core.project_dir(owner,project_id)
            script=values.get("script")
            if kind=="job":
                path=PurePosixPath(script)
                if (path.is_absolute() or not path.parts or path.suffix!=".py" or "\\" in script or ".." in path.parts
                        or any(ord(c)<32 for c in script)):
                    deny(422,"Choose a project-relative Python script")
                try:
                    actual=(directory/path).resolve(strict=True)
                except (OSError,RuntimeError):
                    deny(404,"Project script unavailable")
                if not actual.is_relative_to(directory.resolve()) or not actual.is_file():
                    deny(404,"Project script unavailable")
            options=self.paths(self.core,owner,project_id)
            now=instant(); id=uuid.uuid4().hex
            record={"id":id,"kind":kind,"owner":owner,"project_id":project_id,"project_name":project["name"],
                    "runtime_user":uid,"state":"SUBMITTING","directory":str(directory),"env":json.dumps(options),
                    "args":json.dumps(values.get("args",[])),"script":script, "request_key":key, "requested_gpu_uuid":values.get("gpu_uuid"),
                    "created_at":now,"updated_at":now,**{k:values[k] for k in settings_spec()}}
            with self.db() as con:
                columns=','.join(record)
                con.execute("INSERT INTO workloads("+columns+") VALUES("+','.join('?' for _ in record)+")",tuple(record.values()))
            try:
                if kind=="job":
                    reply=self.slurm.call(uid,"submit",self.spec(record))
                    scheduler_id=str(reply["scheduler_id"])
                    if not scheduler_id.isdecimal():
                        raise ComputeUnavailable("Invalid Slurm submission response")
                    self.update(id,"PENDING",scheduler_id)
                else:
                    self.hub.start(owner,project_id,id)
                    self.update(id,"PENDING")
            except ServiceReply as exc:
                if 400<=exc.status<500 and exc.status!=409:
                    self.update(id,"REJECTED",reason=str(exc))
                else:
                    self.update(id,"UNKNOWN",reason="Submission acknowledgement unavailable")
                raise ComputeUnavailable(str(exc)) from exc
            except SubmissionRejected as exc:
                self.update(id,"REJECTED",reason=str(exc))
                raise
            except ComputeUnavailable:
                self.update(id,"UNKNOWN",reason="Submission acknowledgement unavailable")
                raise
            return self.get(id)

    def sync_slurm(self, rows):
        grouped=defaultdict(list)
        for row in rows:
            if row["state"] not in TERMINAL:
                grouped[row["runtime_user"]].append(row)
        errors=[]
        def sync(pair):
            uid, records=pair
            try:
                reply=self.slurm.call(uid,"query",{"jobs":[{"id":r["id"],"scheduler_id":r["scheduler_id"],"created_at":r["created_at"]} for r in records]})
                for row in records:
                    item=reply.get(row["id"])
                    if item:
                        if row["kind"]=="job":
                            self.update(row["id"],item["state"],item["scheduler_id"],item.get("reason"))
                        elif item.get("scheduler_id")!=row.get("scheduler_id"):
                            self.update(row["id"],row["state"],item.get("scheduler_id"))
                    elif row["kind"]=="job":
                        self.update(row["id"],"UNKNOWN",reason="No matching scheduler/accounting record")
                return None
            except (ComputeUnavailable,KeyError,ValueError):
                for row in records:
                    if row["kind"]=="job":
                        self.update(row["id"],"UNKNOWN",reason="Slurm status unavailable")
                return "slurm_status_unavailable"
        if grouped:
            with ThreadPoolExecutor(max_workers=4) as pool:
                errors=[x for x in pool.map(sync,grouped.items()) if x]
        return list(dict.fromkeys(errors))

    def jobs(self, owner, project_id):
        self.core.project(owner,project_id)
        where="WHERE project_id=? AND kind='job'"
        rows=self.rows(where,(project_id,))
        errors=self.sync_slurm(rows)
        return {"jobs":[self.public(r) for r in self.rows(where,(project_id,))],"errors":errors}

    def jupyter_status(self,row):
        if row["state"] in TERMINAL:
            return {"state":row["state"],"reason":row.get("reason")}
        try:
            status=self.hub.query(row["owner"],row["project_id"])
            if status=="STOPPED":
                request={k:row[k] for k in ("id","scheduler_id","created_at")}
                job=self.slurm.call(row["runtime_user"],"query",{"jobs":[request]}).get(row["id"])
                if job and job["state"] not in TERMINAL:
                    self.slurm.call(row["runtime_user"],"cancel",request)
                    status="STOPPING"
                elif not job and row["state"] in {"PENDING","UNKNOWN","SUBMITTING"} and (
                        time.time()-datetime.fromisoformat(row["created_at"]).timestamp()<120):
                    return {"state":"PENDING","reason":"Waiting for Hub and Slurm to agree on the launch"}
                elif not job:
                    fenced=self.slurm.call(row["runtime_user"],"cancel",request)
                    if fenced["state"] not in TERMINAL:
                        status="STOPPING"
            self.update(row["id"],status)
            updated=self.get(row["id"])
            return {"state":updated["state"],"reason":updated["reason"]}
        except (ComputeUnavailable,ServiceReply) as exc:
            self.update(row["id"],"UNKNOWN",reason=str(exc))
            return {"state":"UNKNOWN","reason":str(exc)}

    def jupyter(self, owner, project_id):
        project=self.core.project(owner,project_id)
        rows=self.rows("WHERE project_id=? AND kind='jupyter'",(project_id,))
        result={"state":"STOPPED","reason":None, "url":None,"command":None,
                "available":bool(project.get("runtime_user") and self.hub.available and self.slurm.available)}
        if rows:
            result.update(self.public(rows[0]))
            result.update(self.jupyter_status(rows[0]))
        if result["state"]=="RUNNING" and self.hub.available:
            result["url"]=self.hub.link(owner, project_id)
            result["command"]="Start-Process '"+result["url"].replace("'","''")+"'"
        return result

    def _cancel(self,row,verify=False):
        # Called while holding guard. Never cancel by unverified/recycled numeric id.
        if row["state"] in TERMINAL:
            return True
        if row["kind"]=="jupyter":
            self.hub.stop(row["owner"],row["project_id"])
        reply=self.slurm.call(row["runtime_user"],"cancel",
              {"id":row["id"],"scheduler_id":row["scheduler_id"],"created_at":row["created_at"]})
        state=reply.get("state","UNKNOWN")
        if row["kind"]=="jupyter":
            hub_state=self.hub.query(row["owner"],row["project_id"])
            if hub_state!="STOPPED":
                state="STOPPING"
            elif state in TERMINAL:
                state="STOPPED"
        self.update(row["id"],state,reply.get("scheduler_id"))
        if verify and state not in TERMINAL:
            raise ComputeUnavailable("Workload shutdown awaits confirmation from scheduler; retry account cleanup")
        return state in TERMINAL

    def cancel(self,owner,project_id,id):
        with self.guard():
            row=self.owned(owner,project_id,id)
            self._cancel(row)
            return self.public(self.get(id))

    def stop_jupyter(self,owner,project_id):
        with self.guard():
            self.core.project(owner,project_id)
            rows=self.rows("WHERE project_id=? AND kind='jupyter'",(project_id,))
            if rows:
                self._cancel(rows[0])
        return self.jupyter(owner,project_id)

    def stop_account(self,owner):
        with self.guard():
            incomplete=[]
            for row in self.rows("WHERE owner=?",(owner,)):
                if row["state"] not in TERMINAL:
                    try:
                        self._cancel(row,verify=True)
                    except (ComputeUnavailable,ServiceReply):
                        incomplete.append(row["id"])
            if incomplete:
                # scancel acknowledges before the task exits. Recheck before reporting a pending cleanup.
                time.sleep(0.6)
                for id in incomplete:
                    self._cancel(self.get(id),verify=True)
            with self.db() as con:
                con.execute("DELETE FROM hub_tickets WHERE username=?",(owner,))

    def logs(self,owner,project_id,id):
        row=self.owned(owner,project_id,id)
        if row["kind"]!="job":
            deny(404,"Job unavailable")
        return self.slurm.call(row["runtime_user"],"logs",{"id":row["id"]})

    def clean_projects(self,project_ids):
        with self.guard(), self.db() as db:
            for project in project_ids:
                states=db.execute("SELECT state FROM workloads WHERE project_id=?",(project,)).fetchall()
                if any(s[0] not in TERMINAL for s in states):
                    raise ComputeUnavailable("Project workloads require shutdown confirmation before purge")
                db.execute("DELETE FROM workloads WHERE project_id=?",(project,))

    def dashboard(self,actor):
        criterion="WHERE state NOT IN ("+",".join("?" for _ in TERMINAL)+")"
        rows=self.rows(criterion,tuple(TERMINAL))
        errors=self.sync_slurm(rows)
        for r in rows:
            if r["kind"]=="jupyter":
                check=self.jupyter_status(r)
                if check["state"]=="UNKNOWN":errors.append("jupyter_status_unavailable")
        rows=self.rows(criterion,tuple(TERMINAL))
        workloads={str(r["scheduler_id"]):r for r in rows if r["scheduler_id"]}
        usage=self.metrics.cgroups(workloads)
        devices,gpu_errors=self.metrics.gpus(workloads)
        errors.extend(gpu_errors)
        dcgm_fresh=False
        if self.dcgm.available:
            try:
                dcgm_fresh=self.dcgm.enrich(devices)
                if not dcgm_fresh:errors.append("dcgm_sample_unavailable")
            except (ComputeUnavailable,ServiceReply):
                errors.append("dcgm_sample_unavailable")
        result=[]
        for row in rows:
            # Shared resource view includes assignment and usage, never private paths, shell args or logs.
            item={key:row[key] for key in ("id","kind","project_id","project_name","owner","state","cpus","memory_mb","gpus","scheduler_id","requested_gpu_uuid")}
            item.update(usage.get(str(row["scheduler_id"]),{"cpu_cores":None,"memory_bytes":None,"metrics_reason":"awaiting_allocation"}))
            item["gpu_uuids"]=[gpu["uuid"] for gpu in devices if any(p.get("workload_id")==row["id"] for p in gpu["processes"])]
            item["allocated_gpu_uuids"]=self.metrics.allocation(row)
            result.append(item)
        groups=defaultdict(list)
        for item in result:groups[item["project_id"]].append(item)
        projects=[]
        for project,items in groups.items():
            active=[w for w in items if w["state"] not in {"PENDING","SUBMITTING"}]
            totals={"project_id":project,"project_name":items[0]["project_name"],"owner":items[0]["owner"],"workload_count":len(items)}
            for field in ("cpu_cores","memory_bytes"):
                complete=bool(active) and all(w[field] is not None for w in active)
                totals[field]=sum(w[field] for w in active) if complete else None
                totals[field+"_sampled_workloads"]=sum(w[field] is not None for w in active)
            totals["allocated_gpu_uuids"]=sorted({gpu for w in active for gpu in w["allocated_gpu_uuids"] or []})
            totals["allocation_complete"]=all(w["allocated_gpu_uuids"] is not None for w in active)
            projects.append(totals)
        return {"node":socket.gethostname(),"sampled_at":instant(),"capabilities":{"slurm":self.slurm.available,
                "jupyter":self.hub.available,"gpu":bool(devices),"dcgm":dcgm_fresh},
                "errors":list(dict.fromkeys(errors)),"workloads":result,"projects":projects,"gpus":devices,
                "gpu_choices":[{"uuid":u,"gres":g} for u,g in self.slurm.bindings.items()]}

    def issue_ticket(self,owner,state):
        self.core.user(owner)
        if not self.hub.available:
            deny(503,"JupyterHub unavailable")
        ticket=secrets.token_urlsafe(32)
        with self.db() as con:
            con.execute("DELETE FROM hub_tickets WHERE expires<=?",(time.time(),))
            con.execute("INSERT INTO hub_tickets VALUES(?,?,?,?)",(hashlib.sha256(ticket.encode()).hexdigest(),owner,state,time.time()+60))
        return ticket

    def exchange_ticket(self,ticket,state):
        with self.db() as con:
            con.execute("BEGIN IMMEDIATE")
            digest=hashlib.sha256(ticket.encode()).hexdigest()
            row=con.execute("SELECT * FROM hub_tickets WHERE digest=? AND state=? AND expires>?",(digest,state,time.time())).fetchone()
            if not row:deny(401,"Login ticket invalid or expired")
            con.execute("DELETE FROM hub_tickets WHERE digest=?",(digest,))
        self.core.user(row["username"])
        return row["username"]
