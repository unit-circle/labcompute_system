import json
import os
import socket
import subprocess
import tempfile
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import Mock, patch
from urllib.request import ProxyHandler, Request, build_opener
from urllib.error import HTTPError

import uvicorn
from fastapi import FastAPI, HTTPException, Response
from starlette.requests import Request as WebRequest

from labcompute.compute_api import Job, Limits, NotebookLimits, router, spawn_spec, start_job, start_jupyter, stop_jupyter
from labcompute.compute_backends import ComputeUnavailable, Hub, SubmissionRejected, base_url
from labcompute.compute_metrics import NodeMetrics, cgroup_job, merge_dcgm
from labcompute.compute_service import Compute, SAMPLE_WINDOW
from labcompute.compute_ood import dispatch
from labcompute.core import Core, CoreError
from labcompute.core_api import COOKIE, Login, NewProject, ProjectEdit, change_project, create_project, login, me


class SlurmContract:
    """Adapter double, with independent acknowledged, pending and running states."""
    available=True
    bindings={}
    def __init__(self):self.records={};self.actions=[];self.lose_ack=False
    def call(self,uid,action,body):
        self.actions.append((uid,action,dict(body)))
        if action=="preflight":return {"ok":True}
        if action=="query":
            return {j["id"]:self.records[j["id"]] for j in body["jobs"] if j["id"] in self.records}
        if action=="submit":
            self.records[body["id"]]={"state":"PENDING","scheduler_id":str(30+len(self.records))}
            if self.lose_ack:raise ComputeUnavailable("connection lost")
            return self.records[body["id"]]
        if action=="cancel":
            if body["id"] not in self.records:return {"state":"CANCELLED"}
            self.records[body["id"]]["state"]="CANCELLED"
            return self.records[body["id"]]
        if action=="logs":return {"text":"test run","truncated":False}
        raise AssertionError(action)


class HubContract:
    available=True
    def __init__(self):self.running={}
    def start(self,owner,pid,id):self.running[(owner,pid)]="PENDING"
    def stop(self,owner,pid):self.running[(owner,pid)]="STOPPED"
    def query(self,owner,pid):return self.running.get((owner,pid),"STOPPED")
    def link(self,owner,pid):return "https://hub.example.invalid/hub/spawn-pending/"+owner+"/"+pid


class TestCompute(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name);self.core=Core(self.root)
        self.core.bootstrap_owner("owner","x"*14);self.core.create_account("owner","alice","Alice","y"*14)
        self.core.create_account("owner","other","Other","z"*14)
        self.core.change_password("alice","y"*14,"new-"+"y"*14)
        self.core.change_password("other","z"*14,"new-"+"z"*14)
        self.project=self.core.create_project("alice",name="My Project")
        id=self.project["id"]
        self.core.write_file("alice",id,"train.py","print(12)")
        project=self.core.project
        def provisioned(user,pid):
            result=project(user,pid)
            result["runtime_user"]=Core.runtime_user(pid)
            return result
        self.core.project=provisioned
        self.slurm=SlurmContract();self.hub=HubContract()
        self.compute=Compute(self.core,slurm=self.slurm,hub=self.hub,paths=lambda *_:[])
        self.core.before_disable=self.compute.stop_account
        self.values={"script":"train.py","args":["hello world"],"cpus":2,"memory_mb":512,"time_minutes":5,"gpus":0}
        self.owner={"id":"alice"};self.id=id

    def submit(self,key=None):
        return self.compute.create(self.owner,self.id,"job",self.values,key)

    def test_delete_blocks_active_training_and_both_notebook_transports(self):
        self.core.project_deletion_guard = self.compute.project_deletion_guard
        self.core.after_delete_projects = self.compute.clean_projects
        def remove():
            self.core.delete_project("alice", self.id, self.project["name"])
        def blocked(message):
            with self.assertRaises(HTTPException) as error:
                remove()
            self.assertEqual(error.exception.status_code, 409)
            self.assertIn(message, error.exception.detail)
            self.assertFalse(self.core.project("alice", self.id)["deleting"])

        job = self.submit()
        blocked("active training jobs")
        self.slurm.records[job["id"]]["state"] = "COMPLETED"
        notebook = self.compute.create(self.owner, self.id, "jupyter", Limits().launch_values())
        blocked("Jupyter or terminal")
        self.hub.running[("alice", self.id)] = "STOPPED"
        self.slurm.records[notebook["id"]] = {"state":"RUNNING", "scheduler_id":"72"}
        blocked("Jupyter or terminal")
        self.assertFalse(any(action == "cancel" for _,action,_ in self.slurm.actions))
        self.compute.stop_jupyter("alice", self.id)
        process = Mock()
        process.poll.return_value = None
        with patch.dict(self.compute.notebooks.sessions, {self.id:{
                "process":process, "relay":Mock(), "public":{}, "folder":self.root}}):
            blocked("Jupyter or terminal")
        remove()
        self.assertEqual(self.compute.rows("WHERE project_id=?", (self.id,)), [])

    def test_deletion_fences_concurrent_submission_and_environment_build(self):
        from labcompute.assets import environment_operation
        self.core.project_deletion_guard = self.compute.project_deletion_guard
        self.core.after_delete_projects = self.compute.clean_projects
        with environment_operation(self.core, self.id), self.assertRaises(HTTPException) as failure:
            self.core.delete_project("alice", self.id, self.project["name"])
        self.assertEqual(failure.exception.status_code, 409)
        self.assertFalse(self.core.project("alice", self.id)["deleting"])
        started, finish = threading.Event(), threading.Event()
        def release(operation, owner, pid):
            self.assertEqual((operation, owner, pid), ("release", "alice", self.id))
            started.set()
            self.assertTrue(finish.wait(6))
        with patch.object(self.core, "_provision", release), ThreadPoolExecutor(1) as pool:
            result = pool.submit(self.core.delete_project, "alice", self.id, self.project["name"])
            try:
                self.assertTrue(started.wait(6))
                with self.assertRaises(CoreError) as failure:
                    self.submit()
                self.assertEqual(failure.exception.status_code, 404)
            finally:
                finish.set()
            result.result(timeout=6)
        self.assertFalse(self.slurm.actions)

    def test_job_identity_idempotency_and_recovery(self):
        self.slurm.lose_ack=True
        with self.assertRaises(ComputeUnavailable):self.submit("attempt-a")
        self.slurm.lose_ack=False
        row=self.submit("attempt-a")
        self.assertEqual(sum(a[1]=="submit" for a in self.slurm.actions),1)
        self.assertEqual(row["state"],"UNKNOWN")
        jobs=self.compute.jobs("alice",self.id)["jobs"]
        self.assertEqual(jobs[0]["scheduler_id"],"30")
        self.assertEqual(self.slurm.actions[0][0],Core.runtime_user(self.id))
        self.values["cpus"]=1
        with self.assertRaises(HTTPException) as exc:self.submit("attempt-a")
        self.assertEqual(exc.exception.status_code,409)
        self.assertEqual(self.compute.logs("alice",self.id,row["id"])["text"],"test run")
        for uid in ("owner","other"):
            with self.assertRaises(CoreError):self.compute.logs(uid,self.id,row["id"])
            with self.assertRaises(CoreError):self.compute.cancel(uid,self.id,row["id"])

    def test_submission_checks_script_path_limits_and_binding(self):
        for change in ({"script":"../x.py"},{"script":"load.sh"},{"script":"absent.py"},{"gpus":3},{"gpu_uuid":"GPU-none"}):
            original=self.values.copy();self.values.update(change)
            with self.assertRaises(HTTPException):self.submit()
            self.values=original
        self.assertFalse(self.slurm.actions)
        self.slurm.available=False
        with self.assertRaises(HTTPException) as exc:self.submit()
        self.assertEqual(exc.exception.status_code,503)

    def test_jobs_notebooks_and_ondemand_inherit_stable_uuids_after_reindex(self):
        self.slurm.bindings={"GPU-A":"card_a","GPU-B":"card_b"}
        cards=[{"uuid":"GPU-A","index":0},{"uuid":"GPU-B","index":1}]
        self.core.update_project("alice",self.id,{"preferred_device":"GPU-A"})
        limits=Limits().launch_values()
        job=Job(script="train.py").launch_values()
        with patch.object(self.compute.metrics,"gpus",side_effect=lambda _:([item|{"processes":[]} for item in cards],[])):
            self.assertEqual(self.compute.create(self.owner,self.id,"job",job,"once")["requested_gpu_uuid"],"GPU-A")
            cards[0]["index"],cards[1]["index"]=1,0
            result=dispatch(self.compute,"alice",{"action":"start","project":self.id,"job":{"script":"train.py"},"key":"ood"})
            self.assertEqual(result["requested_gpu_uuid"],"GPU-A")
            session=self.compute.create(self.owner,self.id,"jupyter",limits)
            self.assertEqual(self.compute.spec(session)["gpu_uuid"],"GPU-A")
            self.compute.cancel("alice",self.id,session["id"])
            cards.pop(0)
            self.compute.sample=None
            for kind,values in (("job",job),("jupyter",limits)):
                with self.assertRaises(HTTPException) as exc:self.compute.create(self.owner,self.id,kind,values)
                self.assertEqual(exc.exception.status_code,409)
            self.assertEqual(self.core.read_file("alice",self.id,"train.py")["content"],"print(12)")
            self.assertEqual(self.compute.create(self.owner,self.id,"job",job|{"gpus":0})["gpus"],0)
            automatic=self.compute.create(self.owner,self.id,"job",job|{"gpus":1})
            self.assertEqual((automatic["gpus"],automatic["requested_gpu_uuid"]),(1,None))
            chosen=self.compute.create(self.owner,self.id,"job",job|{"gpu_uuid":"GPU-B"})
            self.assertEqual((chosen["gpus"],chosen["requested_gpu_uuid"]),(1,"GPU-B"))
            self.core.update_project("alice",self.id,{"preferred_device":"cpu"})
            self.assertEqual(self.compute.create(self.owner,self.id,"job",job,"once")["requested_gpu_uuid"],"GPU-A")
            cards[0]["index"]=None
            cpu=self.compute.create(self.owner,self.id,"jupyter",limits)
            self.assertEqual((cpu["gpus"],cpu["requested_gpu_uuid"]),(0,None))

    def test_legacy_integer_preference_remains_readable_until_explicitly_chosen(self):
        with self.core.transaction() as db:
            db.execute("UPDATE projects SET gpu=0,preferred_device=NULL WHERE id=?",(self.id,))
            db.execute("ALTER TABLE projects DROP COLUMN preferred_device")
        migrated=Core(self.root)
        old=migrated.update_project("alice",self.id,{"name":"Legacy project"})
        self.assertEqual((old["gpu"],old["preferred_device"]),(0,"legacy"))
        job=Job(script="train.py").launch_values()
        with self.assertRaises(HTTPException) as exc:self.compute.create(self.owner,self.id,"job",job)
        self.assertEqual(exc.exception.status_code,409)
        self.assertEqual(self.compute.create(self.owner,self.id,"job",job|{"gpus":0})["gpus"],0)
        new=migrated.update_project("alice",self.id,{"preferred_device":"auto"})
        self.assertEqual((new["gpu"],new["preferred_device"]),(None,"auto"))
        inherited=self.compute.create(self.owner,self.id,"job",job)
        self.assertEqual((inherited["gpus"],inherited["requested_gpu_uuid"]),(1,None))

    def signed_in_request(self):
        app=FastAPI()
        app.state.core=self.core;app.state.compute=self.compute
        token=self.core.login("alice","new-"+"y"*14,"loopback")[0]
        return WebRequest({"type":"http","app":app,"path":"/","headers":[(b"cookie",(COOKIE+"="+token).encode())]})

    def test_gpu_preference_capability_survives_inventory_outage(self):
        request = self.signed_in_request()
        with patch.object(self.compute, "dashboard", side_effect=AssertionError("unexpected inventory request")):
            fresh_login = login(request, Login(username="alice", password="new-"+"y"*14), Response())
            session = me(request)
            self.assertEqual(fresh_login["user"], session["user"])
            for result in (fresh_login, session):
                self.assertTrue(result["capabilities"]["detected_gpu_preferences"])
                self.assertNotIn("capabilities", result["user"])
            project = create_project(request, NewProject(name="Automatic GPU", preferred_device="auto"))
            self.assertEqual(self.core.project("alice", project["id"])["preferred_device"], "auto")

    def test_detected_gpu_preference_survives_without_scheduler_or_binding(self):
        request = self.signed_in_request()
        self.slurm.available = False
        cards = [{"uuid": "GPU-A", "index": 1, "processes": []},
                 {"uuid": "GPU-B", "index": 0, "processes": []}]
        with patch.object(self.compute.metrics, "gpus", return_value=(cards, [])):
            project = create_project(request, NewProject(name="GPU preference", preferred_device="GPU-A"))
            pid = project["id"]
            self.assertEqual(self.core.project("alice", pid)["preferred_device"], "GPU-A")
            change_project(request, pid, ProjectEdit(preferred_device="GPU-B"))
            self.assertEqual(self.core.project("alice", pid)["preferred_device"], "GPU-B")
            for available, status in ((False, 503), (True, 422)):
                self.slurm.available = available
                for kind, payload in (("job", Job(script="train.py")), ("jupyter", Limits())):
                    with self.subTest(slurm=available, kind=kind), self.assertRaises(HTTPException) as failure:
                        self.compute.create(self.owner, pid, kind, payload.launch_values())
                    self.assertEqual(failure.exception.status_code, status)
            self.assertFalse(self.hub.running)
            self.assertFalse(self.slurm.actions)
            self.assertEqual(self.compute.rows("WHERE project_id=?", (pid,)), [])
        self.compute.sample = None
        with patch.object(self.compute.metrics, "gpus", return_value=([], ["nvidia_smi_unavailable"])):
            with self.assertRaises(CoreError) as failure:
                change_project(request, pid, ProjectEdit(preferred_device="GPU-A"))
            self.assertEqual(failure.exception.status_code, 503)
            self.assertEqual(self.core.project("alice", pid)["preferred_device"], "GPU-B")

    def test_authenticated_project_and_launch_routes_apply_preference_and_explicit_overrides(self):
        request=self.signed_in_request()
        self.slurm.bindings={"GPU-A":"a100a"}
        reading={"uuid":"GPU-A","index":None,"processes":[]}
        with patch.object(self.compute.metrics,"gpus",return_value=([reading],[])):
            with self.assertRaises(CoreError):create_project(request,NewProject(name="Missing",preferred_device="GPU-absent"))
            project=create_project(request,NewProject(name="API project",preferred_device="GPU-A"))
            pid=project["id"];self.core.write_file("alice",pid,"train.py","print(4)")
            self.assertEqual(start_job(pid,Job(script="train.py"),request,None)["requested_gpu_uuid"],"GPU-A")
            self.assertEqual(start_jupyter(pid,Limits(),request,None)["requested_gpu_uuid"],"GPU-A")
            with self.assertRaises(HTTPException) as exc:start_jupyter(pid,Limits(gpus=0),request,None)
            self.assertEqual(exc.exception.status_code,409)
            result=change_project(request,pid,ProjectEdit(preferred_device="auto"))
            self.assertEqual(result["preferred_device"],"auto")
            auto=start_job(pid,Job(script="train.py"),request,None)
            self.assertEqual((auto["gpus"],auto["requested_gpu_uuid"]),(1,None))
            cpu=start_job(pid,Job(script="train.py",gpus=0,gpu_uuid=None),request,None)
            self.assertEqual((cpu["gpus"],cpu["requested_gpu_uuid"]),(0,None))

    def test_explicit_rejection_is_terminal_and_keys_do_not_resubmit(self):
        with patch.object(self.slurm,"call",side_effect=SubmissionRejected("invalid account")):
            with self.assertRaises(SubmissionRejected):self.submit("rejected-a")
            existing=self.submit("rejected-a")
        self.assertEqual(existing["state"],"REJECTED")
        self.assertEqual(self.compute.jobs("alice",self.id)["jobs"][0]["state"],"REJECTED")

    def test_bound_environment_is_frozen_for_jobs_and_pending_notebooks(self):
        active=["/srv/runtime-libs/shared/a"]
        self.compute.paths=lambda *_: list(active)
        job=self.submit()
        fields={k:v for k,v in self.values.items() if k not in {"script","args"}}
        session=self.compute.create(self.owner,self.id,"jupyter",fields)
        active[0]="/srv/runtime-libs/shared/b"
        self.assertEqual(self.slurm.actions[0][2]["env_paths"],["/srv/runtime-libs/shared/a"])
        for item in (job,session):
            restored=Compute(self.core,slurm=self.slurm,hub=self.hub,paths=self.compute.paths)
            self.assertEqual(restored.spec(restored.get(item["id"]))["env_paths"],["/srv/runtime-libs/shared/a"])
        self.assertEqual(self.compute.spec(self.submit())["env_paths"],active)

    def test_site_runtime_bound_across_job_and_hub_restart_and_config_changes(self):
        config=self.root/"compute-runtime.json"
        image=self.root/"python310-v1.sif";image.touch()
        entry={"image":str(image),"python":"3.10","build_image":"site/build@sha256:"+"1"*64}
        def catalog(entries):config.write_text(json.dumps({"runtimes":entries}),encoding="utf-8")
        catalog({"py310":entry})
        with patch.dict(os.environ,{"LABCOMPUTE_COMPUTE_CONFIG":str(config)}):
            project=self.core.create_project("alice",name="Old Python",runtime_id="py310")
            pid=project["id"]
            self.core.write_file("alice",pid,"train.py","print(2)")
            fields={k:v for k,v in self.values.items() if k not in {"script","args"}}
            job=self.compute.create(self.owner,pid,"job",self.values,"retry-old-python")
            session=self.compute.create(self.owner,pid,"jupyter",fields)
            spec=self.slurm.actions[0][2]
            self.assertEqual((spec["runtime_id"],spec["runtime_fingerprint"]),("py310",project["runtime_fingerprint"]))
            self.assertNotIn(str(image),json.dumps(spec))
            preflight=next(body for _,action,body in self.slurm.actions if action=="preflight")
            self.assertEqual(preflight,{"runtime_id":"py310","runtime_fingerprint":project["runtime_fingerprint"]})
            restored=Compute(self.core,slurm=self.slurm,hub=self.hub,paths=self.compute.paths)
            with patch("labcompute.compute_api.bridge",return_value=restored):
                self.assertEqual(spawn_spec(session["id"],None)["runtime_fingerprint"],spec["runtime_fingerprint"])
                self.assertEqual(restored.spec(restored.get(job["id"]))["runtime_id"],"py310")
                count=len(self.slurm.actions)
                for entries in ({"py310":entry|{"python":"3.11"}},{}):
                    catalog(entries)
                    with self.assertRaises(HTTPException) as err:spawn_spec(session["id"],None)
                    self.assertEqual(err.exception.status_code,409)
                    with self.assertRaises(HTTPException):restored.spec(restored.get(job["id"]))
                    with self.assertRaises(HTTPException):restored.create(self.owner,pid,"job",self.values)
                    self.assertEqual(restored.create(self.owner,pid,"job",self.values,"retry-old-python")["id"],job["id"])
                self.assertEqual(len(self.slurm.actions),count)
            self.assertEqual(restored.cancel("alice",pid,job["id"])["state"],"CANCELLED")

    def test_pre_profile_workloads_migrate_to_default_and_only_pin_for_launch(self):
        job=self.submit()
        fields={k:v for k,v in self.values.items() if k not in {"script","args"}}
        session=self.compute.create(self.owner,self.id,"jupyter",fields)
        self.compute.update(job["id"],"COMPLETED")
        with self.compute.db() as con:
            con.execute("ALTER TABLE workloads DROP COLUMN runtime_fingerprint")
            con.execute("ALTER TABLE workloads DROP COLUMN runtime_id")
        restored=Compute(self.core,slurm=self.slurm,hub=self.hub,paths=self.compute.paths)
        self.assertEqual(restored.jobs("alice",self.id)["jobs"][0]["runtime_id"],"default")
        self.assertEqual(restored.get(job["id"])["runtime_fingerprint"],"")
        with patch("labcompute.compute_api.bridge",return_value=restored):
            first=spawn_spec(session["id"],None)
            self.assertEqual(first["runtime_id"],"default")
            self.assertRegex(first["runtime_fingerprint"],r"^[0-9a-f]{64}$")
            self.assertEqual(first,spawn_spec(session["id"],None))
            self.assertEqual(restored.get(session["id"])["runtime_fingerprint"],first["runtime_fingerprint"])
            cfg=self.root/"changed.json";cfg.write_text('{"python":"3.0"}')
            with patch.dict(os.environ,{"LABCOMPUTE_COMPUTE_CONFIG":str(cfg)}),self.assertRaises(HTTPException):
                spawn_spec(session["id"],None)

    def test_outage_suspends_account_and_retains_data_until_cleanup_retry(self):
        job=self.submit()
        project_file=self.core.project_dir("alice",self.id)/"train.py"
        with patch.object(self.slurm,"call",side_effect=ComputeUnavailable("scheduler offline")):
            with self.assertRaises(CoreError) as error:self.core.delete_account("owner","alice","alice")
            self.assertIn("cleanup",str(error.exception))
            self.assertTrue(project_file.is_file())
            with self.assertRaises(CoreError):self.core.user("alice")
            with self.assertRaises(ComputeUnavailable):self.compute.clean_projects([self.id])
        self.core.after_delete_projects=self.compute.clean_projects
        self.core.delete_account("owner","alice","alice")
        self.assertFalse(project_file.exists())
        self.assertEqual(self.slurm.records[job["id"]]["state"],"CANCELLED")
        with self.assertRaises(HTTPException):self.compute.get(job["id"])

    def test_jupyter_lifecycle_disabled_account_and_no_second_owner(self):
        fields={k:v for k,v in self.values.items() if k not in {"script","args"}}
        row=self.compute.create(self.owner,self.id,"jupyter",fields)
        self.hub.running[("alice",self.id)]="RUNNING"
        self.assertIn("alice",self.compute.jupyter("alice",self.id)["command"])
        self.assertEqual(self.compute.create(self.owner,self.id,"jupyter",fields)["id"],row["id"])
        self.assertIsNone(self.compute.jupyter("alice",self.id)["requested_gpu_uuid"])
        self.core.update_account("owner","alice",enabled=False)
        self.assertEqual(self.compute.get(row["id"])["state"],"STOPPED")
        with self.assertRaises(CoreError):self.submit()
        with self.assertRaises(CoreError):self.compute.jupyter("alice",self.id)

    def test_notebook_duration_is_unlimited_for_new_and_legacy_launches(self):
        request=self.signed_in_request()
        with patch.dict(os.environ, {"LABCOMPUTE_MAX_MINUTES":"5"}):
            for fields in ({}, {"time_minutes":0}, {"time_minutes":60}):
                with self.subTest(fields=fields):
                    state=start_jupyter(self.id,NotebookLimits(**fields),request,None)
                    row=self.compute.get(state["id"])
                    self.assertEqual(row["time_minutes"],0)
                    self.assertEqual(self.compute.spec(row)["time_minutes"],0)
                    self.hub.running[("alice",self.id)]="RUNNING"
                    self.assertEqual(self.compute.jupyter("alice",self.id)["state"],"RUNNING")
                    stop_jupyter(self.id,request)
                    self.assertEqual(self.compute.jupyter("alice",self.id)["state"],"STOPPED")
            self.assertEqual(self.submit()["time_minutes"],5)
            for minutes in (0,6):
                with self.assertRaises(HTTPException):
                    self.compute.create(self.owner,self.id,"job",self.values|{"time_minutes":minutes})

    def test_hub_cpu_ceiling_uses_site_policy_without_portal_topology(self):
        fields=NotebookLimits().launch_values()
        for site,expected in [(48,48),(256,112)]:
            with self.subTest(site=site), patch.dict(os.environ, {"LABCOMPUTE_MAX_CPUS":str(site)}):
                self.assertEqual(self.compute.jupyter("alice",self.id)["cpu_limits"],{"logical":expected,"physical":None})
                with self.assertRaises(HTTPException) as err:
                    self.compute.create(self.owner,self.id,"jupyter",fields|{"cpus":expected+1})
                self.assertEqual(err.exception.status_code,422)
        with patch.dict(os.environ, {"LABCOMPUTE_MAX_CPUS":"128"}):
            self.assertEqual(self.compute.create(self.owner,self.id,"job",self.values|{"cpus":128})["cpus"],128)
            self.assertEqual(self.compute.create(self.owner,self.id,"jupyter",fields|{"cpus":112})["cpus"],112)

    def test_legacy_notebook_record_can_replay_with_duration_omitted(self):
        fields=NotebookLimits().launch_values()
        row=self.compute.create(self.owner,self.id,"jupyter",fields,"old-client")
        with self.compute.db() as db:
            db.execute("UPDATE workloads SET time_minutes=30 WHERE id=?",(row["id"],))
        replay=self.compute.create(self.owner,self.id,"jupyter",fields,"old-client")
        self.assertEqual((replay["id"],replay["time_minutes"]),(row["id"],30))

    def test_hub_stop_waits_for_slurm_and_prevents_orphan(self):
        fields={k:v for k,v in self.values.items() if k not in {"script","args"}}
        row=self.compute.create(self.owner,self.id,"jupyter",fields)
        self.slurm.records[row["id"]]={"state":"RUNNING","scheduler_id":"88"}
        self.hub.running[("alice",self.id)]="STOPPED"
        self.assertEqual(self.compute.jupyter("alice",self.id)["state"],"STOPPING")
        self.assertEqual(self.compute.jupyter("alice",self.id)["state"],"STOPPED")

    def test_handoff_requires_one_time_and_enabled_account(self):
        code=self.compute.issue_ticket("alice","x"*32)
        with self.assertRaises(HTTPException):self.compute.exchange_ticket(code,"different")
        self.assertEqual(self.compute.exchange_ticket(code,"x"*32),"alice")
        with self.assertRaises(HTTPException):self.compute.exchange_ticket(code,"x"*32)
        second=self.compute.issue_ticket("alice","x"*32)
        self.core.update_account("owner","alice",enabled=False)
        with self.assertRaises(HTTPException):self.compute.exchange_ticket(second,"x"*32)

    def test_cpu_only_project_not_lost_when_no_gpu(self):
        a=self.submit();self.slurm.records[a["id"]]["state"]="RUNNING"
        other=self.core.create_project("alice",name="Second")
        self.core.write_file("alice",other["id"],"train.py","print(13)")
        b=self.compute.create(self.owner,other["id"],"job",self.values)
        self.slurm.records[b["id"]]["state"]="RUNNING"
        self.compute.metrics=NodeMetrics(self.root/"cgroups")
        for job,usage in (("30",200),("31",500)):
            group=self.root/"cgroups"/("job_"+job);group.mkdir(parents=True)
            (group/"memory.current").write_text(str(usage));(group/"cpu.stat").write_text("usage_usec 5000")
        with patch.object(self.compute.metrics,"gpus",return_value=([],["nvidia_smi_unavailable"])):
            dashboard=self.compute.dashboard(self.owner)
        self.assertEqual({p["project_id"]:p["memory_bytes"] for p in dashboard["projects"]},{self.id:200,other["id"]:500})
        self.assertTrue(all(p["allocated_gpu_uuids"]==[] for p in dashboard["projects"]))
        self.assertNotIn("train.py",json.dumps(dashboard))
        self.assertTrue(all(w["cpu_cores"] is None for w in dashboard["workloads"]))

    def test_concurrent_resource_requests_share_scheduler_and_hardware_reads(self):
        job=self.submit()
        self.slurm.records[job["id"]]["state"]="RUNNING"
        app=FastAPI()
        app.state.core=self.core
        app.state.compute=self.compute
        app.include_router(router,prefix="/api")
        actors=[("alice","new-"+"y"*14),("other","new-"+"z"*14)]
        tokens=[self.core.login(user,password,"loopback")[0] for user,password in actors]
        burst=threading.Barrier(6)
        with socket.socket() as listener:
            listener.bind(("127.0.0.1",0))
            url="http://127.0.0.1:"+str(listener.getsockname()[1])+"/api/compute"
            server=uvicorn.Server(uvicorn.Config(app,log_level="critical",access_log=False,ws="none"))
            thread=threading.Thread(target=server.run,kwargs={"sockets":[listener]},daemon=True)
            thread.start()
            try:
                for _ in range(100):
                    if server.started:break
                    time.sleep(.01)
                self.assertTrue(server.started)
                def fetch(i):
                    opener=build_opener(ProxyHandler({}))
                    request=Request(url,headers={"Cookie":COOKIE+"="+tokens[i%len(tokens)]})
                    burst.wait(timeout=5)
                    with opener.open(request,timeout=8) as response:return json.load(response)
                def gpu(readings):
                    time.sleep(.1)
                    return [],[]
                with patch.object(self.compute.metrics,"gpus",side_effect=gpu) as gpus,patch.object(
                        self.compute.metrics,"cgroups",wraps=self.compute.metrics.cgroups) as groups,ThreadPoolExecutor(6) as pool:
                    snapshots=list(pool.map(fetch,range(6)))
                self.assertEqual((sum(a[1]=="query" for a in self.slurm.actions),groups.call_count,gpus.call_count),(1,1,1))
                self.assertTrue(all(snapshot==snapshots[0] for snapshot in snapshots))
                self.assertEqual([w["id"] for w in snapshots[0]["workloads"]],[job["id"]])
                self.assertNotIn("train.py",json.dumps(snapshots));self.assertNotIn("hello world",json.dumps(snapshots))
                self.core.update_account("owner","other",enabled=False)
                revoked=Request(url,headers={"Cookie":COOKIE+"="+tokens[1]})
                with self.assertRaises(HTTPError) as exc:
                    build_opener(ProxyHandler({})).open(revoked,timeout=3)
                self.assertEqual(exc.exception.code,401);exc.exception.close()
            finally:
                server.should_exit=True
                thread.join(5)

    def test_two_projects_measure_independent_cpu_intervals_on_the_real_clock(self):
        left=self.submit()
        project=self.core.create_project("other",name="Other research")
        self.core.write_file("other",project["id"],"train.py","print(18)")
        right=self.compute.create({"id":"other"},project["id"],"job",self.values)
        groups=self.root/"cgroup"
        deltas={left["id"]:650_000,right["id"]:2_100_000}
        for job in (left,right):
            self.slurm.records[job["id"]]["state"]="RUNNING"
            path=groups/("job_"+job["scheduler_id"]);path.mkdir(parents=True)
            (path/"cpu.stat").write_text("usage_usec 1000")
            (path/"memory.current").write_text(str(deltas[job["id"]]))
        self.compute.metrics=NodeMetrics(groups)
        with patch.object(self.compute.metrics,"gpus",return_value=([],[])) as gpus:
            begin_first=time.monotonic()
            first=self.compute.dashboard(self.owner)
            end_first=time.monotonic()
            self.assertTrue(all(w["cpu_cores"] is None for w in first["workloads"]))
            for job in (left,right):
                (groups/("job_"+job["scheduler_id"])/"cpu.stat").write_text("usage_usec "+str(1000+deltas[job["id"]]))
            same=self.compute.dashboard({"id":"other"})
            self.assertEqual(same,first)
            same["workloads"].clear()
            self.assertEqual(len(self.compute.dashboard(self.owner)["workloads"]),2)
            time.sleep(SAMPLE_WINDOW+.05)
            begin_second=time.monotonic()
            second=self.compute.dashboard({"id":"other"})
            end_second=time.monotonic()
            for item in second["workloads"]:
                delta=deltas[item["id"]]/1e6
                self.assertGreaterEqual(item["cpu_cores"],delta/(end_second-begin_first)-.001)
                self.assertLessEqual(item["cpu_cores"],delta/(begin_second-end_first)+.001)
                total=next(p for p in second["projects"] if p["project_id"]==item["project_id"])
                self.assertEqual((total["owner"],total["cpu_cores"],total["memory_bytes"]),
                                 (item["owner"],item["cpu_cores"],deltas[item["id"]]))
            self.assertEqual(gpus.call_count,2)
            self.slurm.records[left["id"]]["state"]="COMPLETED"
            time.sleep(SAMPLE_WINDOW+.05)
            observed=self.compute.dashboard(self.owner)
            self.assertEqual([w["id"] for w in observed["workloads"]],[right["id"]])

    def test_lifecycle_race_discards_inflight_sample_and_detects_other_process_writes(self):
        old=self.submit()
        self.slurm.records[old["id"]]["state"]="RUNNING"
        sampling=threading.Event();release=threading.Event()
        def collect(workloads):
            if not sampling.is_set():
                sampling.set()
                self.assertTrue(release.wait(5))
            return [],[]
        peer=Compute(self.core,slurm=self.slurm,hub=self.hub,paths=lambda *_:[])
        with patch.object(self.compute.metrics,"gpus",side_effect=collect) as gpus,ThreadPoolExecutor(1) as pool:
            future=pool.submit(self.compute.dashboard,self.owner)
            try:
                self.assertTrue(sampling.wait(5))
                peer.cancel("alice",self.id,old["id"])
                project=self.core.create_project("other",name="New project")
                self.core.write_file("other",project["id"],"train.py","print(7)")
                new=peer.create({"id":"other"},project["id"],"job",self.values)
            finally:
                release.set()
            snapshot=future.result(timeout=8)
            self.assertEqual([(w["id"],w["state"],w["cpu_cores"]) for w in snapshot["workloads"]],[(new["id"],"PENDING",None)])
            self.assertEqual(len(snapshot["projects"]),1);self.assertEqual(gpus.call_count,2)
            peer.cancel("other",project["id"],new["id"])
            after=self.compute.dashboard(self.owner)
            self.assertEqual(after["workloads"],[]);self.assertEqual(after["projects"],[]);self.assertEqual(gpus.call_count,3)

    def test_rename_refreshes_resource_labels_and_gpu_ownership_but_preserves_job_history(self):
        job=self.submit()
        self.slurm.records[job["id"]]["state"]="RUNNING"
        proc=self.root/"proc"
        (proc/"44").mkdir(parents=True)
        (proc/"44"/"cgroup").write_text("0::/slurm/job_"+job["scheduler_id"]+"/step_batch")
        self.compute.metrics=NodeMetrics(self.root/"groups",proc)
        def nvidia_query(_,topic,fields):
            if topic=="compute-apps":return [["GPU-owned","44","16"]]
            return [["GPU-owned","0","fixture","16","1024","13","35","48"]]
        def project_names(sample):
            return [sample["workloads"][0]["project_name"],sample["projects"][0]["project_name"],
                    sample["gpus"][0]["processes"][0]["project_name"]]
        with patch("labcompute.compute_metrics.shutil.which",return_value="nvidia-smi"),patch.object(
                self.compute.metrics,"_query",side_effect=nvidia_query):
            before=self.compute.dashboard({"id":"other"})
            self.assertEqual(project_names(before),["My Project"]*3)
            self.core.update_project("alice",self.id,{"name":"Revised research"})
            after=self.compute.dashboard({"id":"other"})
            self.assertEqual(project_names(after),["Revised research"]*3)
            self.assertEqual(after["gpus"][0]["processes"][0]["owner"],"alice")
            self.assertNotIn("train.py",json.dumps(after))
            self.assertEqual(self.compute.jobs("alice",self.id)["jobs"][0]["project_name"],"My Project")


class TestMetrics(unittest.TestCase):
    def test_gpu_fields_keep_driver_and_raw_dcgm_times_with_separate_process_scan(self):
        times=iter([1000.25,1001.5])
        m=NodeMetrics(wall_clock=lambda:next(times))
        rows=[[["GPU-a","0","A100","0","80000","0","[N/A]","32.5"]],[]]
        with patch("labcompute.compute_metrics.shutil.which",return_value="driver"),patch.object(m,"_query",side_effect=rows):
            devices,errors=m.gpus({})
        gpu=devices[0]
        self.assertFalse(errors);self.assertEqual(gpu["processes_sampled_at"],1001.5)
        self.assertEqual(gpu["sample_timestamps"],dict.fromkeys(("power_w","memory_used_bytes","memory_total_bytes","utilization_pct"),1000.25))
        samples=[{"metric":{"UUID":"GPU-a","__name__":"DCGM_FI_DEV_"+key},"value":[stamp,v]}
                 for key,stamp,v in (("BOARD_POWER_WATTS",985,40),("GPU_TEMP_CELSIUS",997,51),("GPU_UTIL",900,75))]
        samples.append({"metric":{"UUID":"GPU-b","__name__":"DCGM_FI_DEV_GPU_TEMP"},"value":[995,31]})
        merge_dcgm(devices,samples,1002)
        self.assertEqual((gpu["power_w"],gpu["sample_timestamps"]["power_w"],gpu["sample_sources"]["power_w"]),(40,985,"dcgm"))
        self.assertEqual((gpu["temperature_c"],gpu["sample_timestamps"]["temperature_c"]),(51,997))
        self.assertEqual((gpu["utilization_pct"],gpu["sample_timestamps"]["utilization_pct"],gpu["sample_sources"]["utilization_pct"]),(0,1000.25,"nvidia-smi"))
        self.assertEqual(gpu["processes_sampled_at"],1001.5)
        self.assertEqual(devices[1]["sample_timestamps"],{"temperature_c":995})
        self.assertIsNone(devices[1]["processes_sampled_at"])

    def test_process_failure_cannot_create_a_new_empty_sample(self):
        m=NodeMetrics(wall_clock=lambda:1000)
        for processes in (subprocess.CalledProcessError(1,"driver"),[["[Not Supported]"]]):
            with self.subTest(processes=processes),patch("labcompute.compute_metrics.shutil.which",return_value="driver"),patch.object(
                    m,"_query",side_effect=[[["GPU-a","0","A100","0","1024","0","20","30"]],processes]):
                devices,errors=m.gpus({})
            self.assertIn("gpu_process_sample_unavailable",errors)
            self.assertFalse(devices[0]["process_sample_available"])
            self.assertIsNone(devices[0]["processes_sampled_at"])

    def test_cgroup_times_distinguish_raw_reads_and_reused_cpu_intervals(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);group=root/"job_7";group.mkdir()
            memory=group/"memory.current";cpu=group/"cpu.stat"
            memory.write_text("0");cpu.write_text("usage_usec 1000")
            monotonic,wall=10,100.125
            metrics=NodeMetrics(root,clock=lambda:monotonic,wall_clock=lambda:wall)
            first=metrics.cgroups({"7"})["7"]
            self.assertEqual(first["sample_timestamps"],{"memory_bytes":100.125})
            self.assertEqual(first["cgroup_sampled_at"],100.125);self.assertIsNone(first["cpu_interval"])
            monotonic,wall=11.5,101.75
            cpu.write_text("usage_usec 3001000")
            second=metrics.cgroups({"7"})["7"]
            interval={"start":100.125,"end":101.75,"duration_seconds":1.5}
            self.assertEqual(second["cpu_cores"],2.0);self.assertEqual(second["cpu_interval"],interval)
            monotonic,wall=11.6,101.9
            cached=metrics.cgroups({"7"})["7"]
            self.assertEqual(cached["sample_timestamps"],{"memory_bytes":101.9,"cpu_cores":101.75})
            self.assertEqual(cached["cpu_interval"],interval)
            self.assertEqual(cached["cgroup_sampled_at"],101.9)
            memory.unlink();cpu.unlink()
            missing=metrics.cgroups({"7"})["7"]
            self.assertEqual(missing["sample_timestamps"],{})
            self.assertIsNone(missing["cgroup_sampled_at"]);self.assertIsNone(missing["cpu_interval"])

    def test_recycled_scheduler_id_needs_two_samples_for_new_workload(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);group=root/"job_10";group.mkdir()
            (group/"memory.current").write_text("2048")
            cpu=group/"cpu.stat"
            times=iter([1,2,3]);collector=NodeMetrics(root,clock=lambda:next(times))
            cpu.write_text("usage_usec 500")
            self.assertIsNone(collector.cgroups({"10":{"id":"old"}})["10"]["cpu_cores"])
            cpu.write_text("usage_usec 2000500")
            self.assertEqual(collector.cgroups({"10":{"id":"old"}})["10"]["cpu_cores"],2.0)
            cpu.write_text("usage_usec 3000500")
            self.assertIsNone(collector.cgroups({"10":{"id":"new"}})["10"]["cpu_cores"])
    def test_dcgm_unit_versions_choose_freshest_raw_source(self):
        samples=[{"metric":{"UUID":"GPU-x","__name__":"DCGM_FI_DEV_"+name},"value":[t,val]}
                 for name,t,val in (("GPU_UTIL_RATIO",1000,.28),("GPU_UTIL",995,80),("FB_USED",991,15),
                                    ("FB_USED_BYTES",998,917),("BOARD_POWER_WATTS",999,402),
                                    ("GPU_TEMP_CELSIUS",1002,70),("FB_TOTAL_BYTES",880,4096))]
        devices=[]
        self.assertTrue(merge_dcgm(devices,samples,1001))
        self.assertAlmostEqual(devices[0]["utilization_pct"],28)
        self.assertEqual(devices[0]["memory_used_bytes"],917)
        self.assertEqual(devices[0]["power_w"],402)
        self.assertIsNone(devices[0]["memory_total_bytes"]);self.assertIsNone(devices[0]["temperature_c"])

    def test_cpu_delta_means_cores_and_no_nested_double_count(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);group=root/"slurmstepd.scope"/"job_44";(group/"step_batch").mkdir(parents=True)
            (group/"memory.current").write_text("64000");(group/"cpu.stat").write_text("usage_usec 200000")
            samples=iter([10,11,12,13]);m=NodeMetrics(root,clock=lambda:next(samples))
            self.assertIsNone(m.cgroups({"44"})["44"]["cpu_cores"])
            (group/"cpu.stat").write_text("usage_usec 2600000")
            self.assertEqual(m.cgroups({"44"})["44"]["cpu_cores"],2.4)
            (group/"cpu.stat").write_text("usage_usec 2")
            self.assertIsNone(m.cgroups({"44"})["44"]["cpu_cores"])
            self.assertEqual(m.cgroups({"99"})["99"]["metrics_reason"],"local_cgroup_unavailable")

    def test_actual_gpu_pid_ownership_handles_external_process_and_na(self):
        with tempfile.TemporaryDirectory() as tmp:
            proc=Path(tmp);(proc/"60").mkdir()
            (proc/"60"/"cgroup").write_text("0::/system.slice/slurmstepd.scope/job_44/step_batch/task_0")
            metrics=NodeMetrics(proc,proc)
            readings=[[["GPU-a","0","A100","128","80000","2","42","[N/A]"]],
                      [["GPU-a","60","64"],["GPU-a","61","[N/A]"]]]
            with patch("labcompute.compute_metrics.shutil.which",return_value="present"),patch.object(metrics,"_query",side_effect=readings):
                gpu=metrics.gpus({"44":{"id":"w1","project_id":"p1","owner":"alice","project_name":"myproject"}})[0][0]
            self.assertIsNone(gpu["power_w"]);self.assertEqual(gpu["processes"][0]["project_id"],"p1")
            self.assertIsNone(gpu["processes"][1]["owner"]);self.assertIsNone(gpu["processes"][1]["memory_bytes"])
            self.assertIsNone(cgroup_job("1::/job_44"))

    def test_dcgm_stale_sentinel_duplicate_and_job_labels(self):
        def reading(metric,val,stamp=1000,**extra):
            return {"metric":{"UUID":"GPU-x","__name__":"DCGM_FI_DEV_"+metric,"gpu":"0",**extra},"value":[stamp,str(val)]}
        rows=[reading("GPU_TEMP",50),reading("POWER_USAGE",400,900),reading("GPU_UTIL",20,hpc_job="44"),
              reading("FB_USED","9223372036854775794"),reading("FB_TOTAL",4),reading("FB_TOTAL",4)]
        devices=[]
        self.assertTrue(merge_dcgm(devices,rows,1001))
        gpu=devices[0];self.assertEqual(gpu["temperature_c"],50)
        for key in ("power_w","utilization_pct","memory_used_bytes","memory_total_bytes"):self.assertIsNone(gpu[key])

    def test_service_addresses_and_named_hub_path(self):
        for url in ("http://example.org", "https://u:p@example.org","https://example.org?k=secret"):
            with self.assertRaises(ValueError):base_url(url)
        hub=Hub();hub.public="https://hub.example.org/prefix"
        self.assertEqual(hub.link("alice","uuid"),"https://hub.example.org/prefix/hub/spawn-pending/alice/uuid")


if __name__=="__main__":unittest.main()
