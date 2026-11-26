import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import HTTPException

from labcompute.compute_backends import ComputeUnavailable, Hub, SubmissionRejected, base_url
from labcompute.compute_metrics import NodeMetrics, cgroup_job, merge_dcgm
from labcompute.compute_service import Compute
from labcompute.core import Core, CoreError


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


class TestMetrics(unittest.TestCase):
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
