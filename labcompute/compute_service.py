"""Durable workload ownership and lifecycle; the scheduler is authoritative for job state."""
import contextlib
import copy
import hashlib
import json
import os
import secrets
import socket
import sqlite3
import threading
import time
import uuid
from datetime import datetime
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from pathlib import PurePosixPath

from fastapi import HTTPException

from .memory_policy import automatic_memory
from .notebook_cpu import MAX_LOGICAL_CPUS
from .compute_backends import ComputeUnavailable, Dcgm, Hub, IDENTITY, ServiceReply, Slurm, SubmissionRejected, TERMINAL, instant
from .compute_metrics import NodeMetrics, empty_usage
from .runtimes import RuntimeConfigError, UnknownRuntime, resolve_runtime

SAMPLE_WINDOW = 1.0
ACTIVE_WHERE = "WHERE state NOT IN (" + ",".join("?" for _ in TERMINAL) + ")"
ACTIVE_PARAMS = tuple(TERMINAL)
MEASURABLE_STATES = {"RUNNING", "COMPLETING", "SUSPENDED", "STOPPING", "SIGNALING", "STAGE_OUT", "RESIZING"}


def deny(status, message):
    raise HTTPException(status_code=status, detail=message)


def settings_spec():
    return {key:int(os.environ.get(env, default)) for key,env,default in (
        ("cpus","LABCOMPUTE_MAX_CPUS",64), ("memory_mb","LABCOMPUTE_MAX_MEMORY_MB",262144),
        ("gpus","LABCOMPUTE_MAX_GPUS",1), ("time_minutes","LABCOMPUTE_MAX_MINUTES",1440))}


def integrate_paths(core, owner, project_id, binding=None):
    from .assets import runtime_paths
    return [str(path) for path in runtime_paths(core, owner, project_id, expected_runtime=binding)]


class Compute:
    def __init__(self, core, *, slurm=None, hub=None, dcgm=None, metrics=None, paths=None):
        self.core = core
        from .ssh_notebooks import SSHNotebooks
        self.notebooks = SSHNotebooks(core)
        self.path = core.private / "compute.sqlite3"
        self.slurm = slurm if slurm is not None else Slurm()
        self.hub = hub if hub is not None else Hub()
        self.dcgm = dcgm if dcgm is not None else Dcgm()
        self.metrics = metrics or NodeMetrics(os.environ.get("LABCOMPUTE_CGROUP_ROOT"))
        self.paths = paths or integrate_paths
        self.sample_lock = threading.Lock()
        self.sample = None
        self.sample_version = ()
        self.sample_expires = 0.0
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
            con.execute("BEGIN IMMEDIATE")
            columns={r[1] for r in con.execute("PRAGMA table_info(workloads)")}
            for name, definition in (("cuda_toolkit","TEXT NOT NULL DEFAULT ''"),("requested_gpu_uuid","TEXT"),("runtime_id","TEXT NOT NULL DEFAULT 'default'"),
                                     ("runtime_fingerprint","TEXT NOT NULL DEFAULT ''")):
                if name not in columns:
                    con.execute(f"ALTER TABLE workloads ADD COLUMN {name} {definition}")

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
                                            "created_at","updated_at","cpus","memory_mb","gpus","time_minutes","reason","requested_gpu_uuid","runtime_id")}

    def runtime_binding(self, record):
        ident=record["runtime_id"]
        try:
            profile=resolve_runtime(ident,production=True if self.core.fs_helper else None)
        except UnknownRuntime:
            deny(409,"The selected Python runtime is no longer available")
        except RuntimeConfigError:
            deny(503,"The site's Python runtime configuration is unavailable")
        fingerprint=record["runtime_fingerprint"]
        if fingerprint!=profile["fingerprint"] and (fingerprint or ident!="default"):
            deny(409,"The selected Python runtime has changed since it was registered")
        return {"runtime_id":ident,"runtime_fingerprint":profile["fingerprint"]}

    def spec(self,row):
        # Only a legacy default workload may lack a binding. Atomically pin its first launch
        # without assigning today's interpreter to pre-upgrade jobs just viewed in history.
        binding=self.runtime_binding(row)
        if not row["runtime_fingerprint"]:
            with self.db() as con:
                con.execute("BEGIN IMMEDIATE")
                con.execute("UPDATE workloads SET runtime_fingerprint=? WHERE id=? AND runtime_id='default' AND runtime_fingerprint=''",
                            (binding["runtime_fingerprint"],row["id"]))
                saved=con.execute("SELECT runtime_id,runtime_fingerprint FROM workloads WHERE id=?",(row["id"],)).fetchone()
                if not saved or dict(saved)!=binding:
                    deny(409,"The workload's Python runtime binding changed")
        return {"id":row["id"], "kind":row["kind"], "directory":row["directory"], "project_id":row["project_id"],
                "runtime_user":row["runtime_user"], "owner":row["owner"], "cpus":row["cpus"], "gpus":row["gpus"],
                "memory_mb":row["memory_mb"], "time_minutes":row["time_minutes"], "script":row["script"],
                "args":json.loads(row["args"]), "env_paths":json.loads(row["env"]), "gpu_uuid":row.get("requested_gpu_uuid"),"cuda_toolkit":row.get("cuda_toolkit",""),**binding}

    @staticmethod
    def device_request(values,project,replay=None):
        if "gpus" in values or "gpu_uuid" in values:
            return {"gpus":values.get("gpus",1 if values.get("gpu_uuid") else 0),"gpu_uuid":values.get("gpu_uuid")}
        if replay:
            return {"gpus":replay["gpus"],"gpu_uuid":replay["requested_gpu_uuid"]}
        device=project["preferred_device"]
        if device=="legacy":
            deny(409,"Confirm the project's old GPU index by selecting a GPU UUID, CPU or automatic allocation")
        return {"gpus":0 if device=="cpu" else 1,"gpu_uuid":None if device in {"cpu","auto"} else device}

    def create(self, actor, project_id, kind, values, key=None):
        owner=actor["id"]
        limits=settings_spec()
        if kind=="jupyter":
            limits.pop("time_minutes")
            limits["cpus"]=min(MAX_LOGICAL_CPUS, limits["cpus"])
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
                    values=values|self.device_request(values,project,row)
                    if kind == 'jupyter' and values.get('memory_mode') == 'auto':
                        values['memory_mb'] = row['memory_mb']
                    if any(row[k]!=values[k] for k in limits) or row.get("requested_gpu_uuid")!=values.get("gpu_uuid") or row["script"]!=values.get("script") or json.loads(row["args"])!=values.get("args",[]):
                        deny(409,"Idempotency key already used for another launch")
                    return row
            if kind=="jupyter":
                records=self.rows("WHERE project_id=? AND kind='jupyter'",(project_id,))
                if records and records[0]["state"] not in TERMINAL:
                    live=self.jupyter_status(records[0])
                    if live["state"] not in TERMINAL:
                        if "gpus" in values or "gpu_uuid" in values:
                            requested=self.device_request(values,project)
                            if (requested["gpus"],requested["gpu_uuid"])!=(records[0]["gpus"],records[0]["requested_gpu_uuid"]):
                                deny(409,"Stop the existing Jupyter session before changing its compute device")
                        return self.get(records[0]["id"])
            values=values|self.device_request(values,project)
            if kind == 'jupyter' and values.get('memory_mode') == 'auto':
                reserved = sum(row['memory_mb'] for row in self.rows(ACTIVE_WHERE, ACTIVE_PARAMS))
                values['memory_mb'] = automatic_memory(values['cpus'], values['gpus'], reserved, limits['memory_mb'])
            for name,limit in limits.items():
                if not (0 if name=="gpus" else 1) <= values[name] <= limit:
                    deny(422,"Requested "+name+" exceeds configured limits")
            target=values.get("gpu_uuid")
            if target:
                if values["gpus"]!=1 or target not in self.slurm.bindings:
                    deny(422,"Requested GPU has no unique Slurm device binding")
                if not any(choice["uuid"]==target for choice in self.dashboard(actor)["gpu_choices"]):
                    deny(409,"Selected GPU is unavailable. Choose another device or retry after the next hardware sample")
            active_limit=int(os.environ.get("LABCOMPUTE_MAX_ACTIVE_PER_USER",16))
            active=sum(r["state"] not in TERMINAL for r in self.rows("WHERE owner=?",(owner,)))
            if active>=active_limit:
                deny(429,"Active workload limit reached")
            from .gpu_software import checked_toolkit
            checked_toolkit(project.get("cuda_toolkit"))
            binding=self.runtime_binding(project)
            if kind=="jupyter":
                self.slurm.call(uid,"preflight",binding)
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
            options=(self.paths(self.core,owner,project_id,binding) if self.paths is integrate_paths
                     else self.paths(self.core,owner,project_id))
            now=instant(); id=uuid.uuid4().hex
            record={"id":id,"kind":kind,"owner":owner,"project_id":project_id,"project_name":project["name"],
                    "runtime_user":uid,"state":"SUBMITTING","directory":str(directory),"env":json.dumps(options),
                    "args":json.dumps(values.get("args",[])),"script":script, "request_key":key, "requested_gpu_uuid":values.get("gpu_uuid"),
                    "created_at":now,"updated_at":now,"cuda_toolkit":project.get("cuda_toolkit",""),**binding,
                    "time_minutes":0,**{k:values[k] for k in limits}}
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
            except HTTPException as exc:
                # Revalidation of the site profile failed before calling the scheduler.
                self.update(id,"REJECTED",reason=str(exc.detail))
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

    def jupyter_status(self,row, *, reconcile=True):
        if row["state"] in TERMINAL:
            return {"state":row["state"],"reason":row.get("reason")}
        try:
            status=self.hub.query(row["owner"],row["project_id"])
            if status=="STOPPED":
                request={k:row[k] for k in ("id","scheduler_id","created_at")}
                job=self.slurm.call(row["runtime_user"],"query",{"jobs":[request]}).get(row["id"])
                if not reconcile and (not job or job["state"] not in TERMINAL):
                    return {"state":job["state"] if job else "UNKNOWN", "reason":"Scheduler shutdown is unconfirmed"}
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
        # Slurm schedules the compute node. The portal host's topology is unrelated.
        result["cpu_limits"]={"physical":None,"logical":min(MAX_LOGICAL_CPUS, settings_spec()["cpus"]) if result["available"] else None}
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
        self.notebooks.stop_account(owner)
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

    @contextlib.contextmanager
    def project_deletion_guard(self, owner, project_id):
        from .assets import environment_operation
        where = ACTIVE_WHERE + " AND owner=? AND project_id=?"
        params = (*ACTIVE_PARAMS, owner, project_id)
        # Hold launch admission until the caller commits the deletion marker.
        with self.guard():
            self.sync_slurm([row for row in self.rows(where, params) if row["kind"] == "job"])
            active = self.rows(where, params)
            if any(row["kind"] == "job" for row in active):
                deny(409, "Stop or cancel the project's active training jobs before deleting it.")
            if any(self.jupyter_status(row, reconcile=False)["state"] not in TERMINAL for row in active):
                deny(409, "Stop the project's Jupyter or terminal session before deleting it.")
            with self.notebooks.lock, environment_operation(self.core, project_id):
                if self.notebooks.status(owner, project_id)["state"] != "STOPPED":
                    deny(409, "Stop the project's Jupyter or terminal session before deleting it.")
                yield

    def clean_projects(self,project_ids):
        with self.guard(), self.db() as db:
            for project in project_ids:
                states=db.execute("SELECT state FROM workloads WHERE project_id=?",(project,)).fetchall()
                if any(s[0] not in TERMINAL for s in states):
                    raise ComputeUnavailable("Project workloads require shutdown confirmation before purge")
                db.execute("DELETE FROM workloads WHERE project_id=?",(project,))

    def _live_resource_rows(self, *, details=False):
        # Join only display metadata for active workloads, respecting both project ID and its owner.
        # The stored submission-time name continues to identify entries in private job history.
        columns = "w.id, w.state, w.scheduler_id, p.name AS project_name"
        if details:
            columns += (", w.kind, w.project_id, w.owner, w.runtime_user, w.cpus, w.memory_mb, "
                        "w.gpus, w.requested_gpu_uuid, w.created_at")
        with self.db() as db:
            db.execute("ATTACH DATABASE ? AS portal", (str(self.core.db_path),))
            query = "SELECT " + columns + """
                FROM workloads AS w
                LEFT JOIN portal.projects AS p
                  ON p.id = w.project_id AND p.owner = w.owner AND p.ready = 1
            """ + ACTIVE_WHERE + " ORDER BY w.created_at DESC, w.rowid DESC"
            return [dict(row) for row in db.execute(query, ACTIVE_PARAMS)]

    @staticmethod
    def _resource_version(rows):
        return tuple((r["id"], r["state"], r["scheduler_id"], r["project_name"]) for r in rows)

    def dashboard(self, actor):
        # A single collector owns the CPU counter baseline and samples all accounts together.
        with self.sample_lock:
            if (self.sample is None or time.monotonic() >= self.sample_expires or
                    self._resource_version(self._live_resource_rows()) != self.sample_version):
                for _ in range(2):
                    version, snapshot = self._sample_resources()
                    if self._resource_version(self._live_resource_rows()) == version:
                        self.sample_version, self.sample = version, snapshot
                        self.sample_expires = time.monotonic()+SAMPLE_WINDOW
                        break
                else:
                    raise ComputeUnavailable("Active workloads changed during measurement. Refresh to sample again.")
            snapshot=self.sample
        # Directory access and job logs stay project-private. This shared snapshot only has public resource fields.
        self.core.user(actor["id"])
        return copy.deepcopy(snapshot)

    def _sample_resources(self):
        rows=self.rows(ACTIVE_WHERE,ACTIVE_PARAMS)
        errors=self.sync_slurm(rows)
        for r in rows:
            if r["kind"]=="jupyter":
                try:
                    check=self.jupyter_status(r)
                except HTTPException as exc:
                    if exc.status_code!=404:raise
                    continue  # Project cleanup removed this row during the Hub request.
                if check["state"]=="UNKNOWN":errors.append("jupyter_status_unavailable")
        rows=self._live_resource_rows(details=True)
        version=self._resource_version(rows)
        candidates=defaultdict(list)
        for row in rows:
            if row["scheduler_id"] and row["state"] in MEASURABLE_STATES:
                candidates[str(row["scheduler_id"])].append(row)
        workloads={job:records[0] for job,records in candidates.items() if len(records)==1}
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
            reason="workload_state_unavailable" if row["state"]=="UNKNOWN" else "awaiting_allocation"
            sched=str(row["scheduler_id"])
            associated=workloads.get(sched,{}).get("id")==row["id"]
            reading=usage.get(sched) if associated else None
            if len(candidates.get(sched,[]))>1:reason="ambiguous_workload"
            item.update(reading or empty_usage(reason))
            item["gpu_uuids"]=[gpu["uuid"] for gpu in devices if any(p.get("workload_id")==row["id"] for p in gpu["processes"])]
            item["allocated_gpu_uuids"]=self.metrics.allocation(row)
            result.append(item)
        if self.notebooks.available:
            with self.notebooks.lock:
                for session in self.notebooks.sessions.values():
                    if session['process'].poll() is None:
                        item = dict(session['public'], state='RUNNING' if session['relay'].backend.is_socket() else 'PENDING',
                                    scheduler_id=None, gpu_uuids=[], allocated_gpu_uuids=session['devices'])
                        item.update(self.notebooks.usage(session))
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
        bindings=self.slurm.bindings if self.slurm.available else {}
        return version, {"node":socket.gethostname(),"sampled_at":instant(),"capabilities":{"project_device_preferences":True,"slurm":self.slurm.available,
                "jupyter":self.hub.available or self.notebooks.available,"gpu":bool(devices),"dcgm":dcgm_fresh},
                "errors":list(dict.fromkeys(errors)),"workloads":result,"projects":projects,"gpus":devices,
                "gpu_choices":[{"uuid":g["uuid"],"gres":bindings.get(g["uuid"])} for g in devices if g["uuid"] in bindings or self.notebooks.available]}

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
