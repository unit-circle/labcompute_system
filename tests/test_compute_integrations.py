import importlib.util
from importlib.machinery import SourceFileLoader
import io
import json
import os
import secrets
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs,urlsplit
from unittest.mock import patch

from labcompute.compute_backends import Dcgm, Hub, request_json, unique_bindings
from labcompute.compute_metrics import NodeMetrics
from labcompute.compute_ood import dispatch

ROOT=Path(__file__).resolve().parents[1]


class ContractServer(BaseHTTPRequestHandler):
    def log_message(self,*args):pass

    def do_GET(self):
        url=urlsplit(self.path);qs=parse_qs(url.query);now=time.time()
        if url.path=="/api/v1/query":
            field={"__name__":"DCGM_FI_DEV_GPU_TEMP","UUID":"GPU-abc","gpu":"0","modelName":"A100"}
            response={"status":"success","data":{"resultType":"matrix","result":[
                {"metric":field,"values":[[now-20,"44"],[now-8,"47"]]}]}}
        else:
            self.send_error(404);return
        self.send_response(200);self.end_headers();self.wfile.write(json.dumps(response).encode())


class MetricsAdapterTest(unittest.TestCase):
    def test_jupyterhub_named_server_lifecycle_over_http(self):
        class HubServer(BaseHTTPRequestHandler):
            state="absent"
            def log_message(self,*args):pass
            def response(self,status,data=None):
                self.send_response(status);self.end_headers()
                if data is not None:self.wfile.write(json.dumps(data).encode())
            def do_GET(self):
                self.assert_auth()
                if self.path!="/hub/api/users/alice":return self.response(404)
                state = type(self).state
                servers = {} if state == "absent" else {"project": {
                    "ready": state == "ready", "pending": state if state in {"spawn", "stop"} else None}}
                return self.response(200,{"servers":servers})
            def assert_auth(self):
                if self.headers["Authorization"]!="Bearer "+secret:raise AssertionError("missing auth")
            def do_POST(self):
                self.assert_auth()
                payload=json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                if self.path=="/hub/api/users/alice":return self.response(409)
                if self.path=="/hub/api/users/alice/servers/project" and payload=={"workload":"approved-launch"}:
                    type(self).state="spawn";return self.response(202)
                return self.response(404)
            def do_DELETE(self):
                self.assert_auth()
                if self.path!="/hub/api/users/alice/servers/project":return self.response(404)
                type(self).state="stop";return self.response(202)
        secret=secrets.token_urlsafe()
        with ThreadingHTTPServer(("127.0.0.1",0),HubServer) as server:
            thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
            try:
                hub=Hub();hub.api="http://127.0.0.1:"+str(server.server_port)+"/hub/api"
                hub.portal="https://portal.example.invalid";hub.public="https://hub.example.invalid"
                hub.token=secret;hub.bridge=secrets.token_urlsafe()
                self.assertEqual(hub.query("alice","project"),"STOPPED")
                with patch("labcompute.compute_backends.request_json", wraps=request_json) as http:
                    hub.start("alice","project","approved-launch")
                    self.assertEqual(hub.query("alice","project"),"PENDING")
                    HubServer.state = "ready"
                    self.assertEqual(hub.query("alice","project"),"RUNNING")
                    self.assertEqual(hub.query("alice","another-project"),"STOPPED")
                    hub.stop("alice","project")
                    self.assertEqual(hub.query("alice","project"),"STOPPING")
                    HubServer.state = "absent"
                    self.assertEqual(hub.query("alice","project"),"STOPPED")
                lifecycle = [call for call in http.call_args_list if "/servers/" in call.args[2]]
                self.assertEqual([call.args[1] for call in lifecycle], ["POST", "DELETE"])
                for call in lifecycle:
                    self.assertGreater(call.kwargs["timeout"], 10)
            finally:
                server.shutdown();thread.join()

    def test_callback_requires_one_owner_for_all_listeners_on_port(self):
        spec=importlib.util.spec_from_file_location("lc_test_ports",ROOT/"deploy/compute/labcompute_ports.py")
        mod=importlib.util.module_from_spec(spec);spec.loader.exec_module(mod)
        def row(port,state,uid):
            return f"0: 00000000:{port:04X} 00000000:0000 {state} 00000000:00000000 00:00000000 00000000 {uid} 0 123"
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            (root/"tcp").write_text("header\n"+row(55000,"0A",1001)+"\n"+row(55000,"01",1002))
            self.assertTrue(mod.owns_listener(55000,1001,root))
            self.assertFalse(mod.owns_listener(55000,1002,root))
            (root/"tcp6").write_text("header\n"+row(55000,"0A",1002))
            self.assertFalse(mod.owns_listener(55000,1001,root))

    def test_real_http_prometheus_contract_preserves_timestamps(self):
        server=ThreadingHTTPServer(("127.0.0.1",0),ContractServer)
        thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
        try:
            adapter=Dcgm();adapter.base="http://127.0.0.1:"+str(server.server_port);adapter.target="node:9400"
            devices=[]
            self.assertTrue(adapter.enrich(devices));self.assertEqual(devices[0]["temperature_c"],47)
            history=adapter.history("GPU-abc",5)
            self.assertEqual([p["temperature_c"] for p in history["points"]],[44,47])
            self.assertTrue(all(p["utilization_pct"] is None for p in history["points"]))
            self.assertTrue(history["points"][-1]["timestamp"]<time.time()-5)
        finally:
            server.shutdown();server.server_close();thread.join()

    @unittest.skipUnless(sys.platform.startswith("linux"),"requires a Linux cgroup v2 mount")
    def test_live_linux_cpu_time_and_memory(self):
        actual=Path("/sys/fs/cgroup")
        entries=Path("/proc/self/cgroup").read_text().splitlines()
        part=next((line[3:] for line in entries if line.startswith("0::")),None)
        if part is None:self.skipTest("no cgroup v2")
        candidate=actual/part.lstrip("/")
        if (candidate/"memory.current").is_file() and ".." not in candidate.parts:actual=candidate
        if not (actual/"memory.current").is_file():self.skipTest("memory controller unavailable")
        metrics=NodeMetrics()
        # Exercise the kernel counter reader with this test's actual containing cgroup;
        # scheduler-to-directory discovery is separately covered by nested-job fixtures.
        with patch.object(metrics,"_job_dirs",return_value={"1":[actual]}):
            first=metrics.cgroups({"1"})["1"]
            until=time.monotonic()+0.38
            while time.monotonic()<until:sum(range(4096))
            second=metrics.cgroups({"1"})["1"]
        self.assertIsNone(first["cpu_cores"]);self.assertGreater(second["cpu_cores"],0)
        self.assertGreater(second["memory_bytes"],0)


class OodWebTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        location=ROOT/"deploy"/"compute"/"ondemand"/"labcompute_queue"/"passenger_wsgi.py"
        spec=importlib.util.spec_from_file_location("lc_test_ood",location)
        cls.app=importlib.util.module_from_spec(spec);spec.loader.exec_module(cls.app)

    def test_browser_form_origin_and_minimal_delegate(self):
        responses=[]
        def start(status,headers):responses.append(status)
        body=b"action=start&project=abc&key=t&script=train.py&cpus=2&memory_mb=128&gpus=0&time_minutes=1"
        def request(origin):
            return {"REQUEST_METHOD":"POST","HTTP_ORIGIN":origin,"SCRIPT_NAME":"/pun/sys/labcompute_queue",
                    "CONTENT_TYPE":"application/x-www-form-urlencoded","CONTENT_LENGTH":str(len(body)),
                    "wsgi.input":io.BytesIO(body)}
        with patch.dict(os.environ,{"LABCOMPUTE_OOD_ORIGIN":"https://ood.example.invalid"}),patch.object(self.app,"call",return_value={}) as call:
            self.app.application(request("https://elsewhere.invalid"),start)
            self.assertTrue(responses[-1].startswith("403"));self.assertFalse(call.called)
            self.app.application(request("https://ood.example.invalid"),start)
            self.assertTrue(responses[-1].startswith("303"))
            payload=call.call_args.args[0]
            self.assertEqual(payload["job"]["cpus"],2);self.assertNotIn("owner",payload)

    def test_ood_worker_does_not_trust_posted_username(self):
        class Core:
            def user(self,uid):return {"id":uid}
            def projects(self,uid):return [{"id":"1","name":uid}]
        class Service:
            core=Core()
        result=dispatch(Service(),"alice",{"action":"projects","owner":"admin"})
        self.assertEqual(result,[{"id":"1","name":"alice"}])

    def test_ood_preferred_device_form_inherits_or_requires_explicit_override(self):
        details={"preferred_device":"GPU-A","gpu":None,"choices":["GPU-A","GPU-B"]}
        def data(req):
            return {"projects":[{"id":"p","name":"Project"}],"jobs":{"jobs":[],"errors":[]},"devices":details}[req["action"]]
        with patch.object(self.app,"call",side_effect=data):
            self.assertIn('value="project">项目首选 · GPU-A',self.app.page("/","p"))
            details.update(preferred_device="legacy",gpu=0)
            page=self.app.page("/","p")
            self.assertIn('value="" selected disabled',page);self.assertNotIn('value="project"',page)
        for device,expected in (("project",{}),("cpu",{"gpus":0}),("auto",{"gpus":2}),("GPU-B",{"gpus":1,"gpu_uuid":"GPU-B"})):
            body=("action=start&project=p&key=request&script=train.py&cpus=1&memory_mb=256&time_minutes=4&gpu_count=2&device="+device).encode()
            env={"REQUEST_METHOD":"POST","CONTENT_LENGTH":str(len(body)),"wsgi.input":io.BytesIO(body),
                 "HTTP_ORIGIN":"https://ood.invalid","CONTENT_TYPE":"application/x-www-form-urlencoded"}
            with patch.dict(os.environ,{"LABCOMPUTE_OOD_ORIGIN":"https://ood.invalid"}),patch.object(self.app,"call") as submit:
                self.app.application(env,lambda *_:None)
                job=submit.call_args.args[0]["job"]
                self.assertEqual({k:job[k] for k in ("gpus","gpu_uuid") if k in job},expected)


class SlurmPrivacyTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        loader=SourceFileLoader("lc_test_slurm",str(ROOT/"deploy/compute/labcompute-slurm"))
        spec=importlib.util.spec_from_loader(loader.name,loader)
        cls.helper=importlib.util.module_from_spec(spec)
        loader.exec_module(cls.helper)

    def test_safe_store_flags_and_private_accounting_on_both_daemons(self):
        for flags in ("", "(null)", "none", "job_comment,NO_STDIO,resv_kv","job_extra,job_kv"):
            self.helper.accounting_privacy("AccountingStoreFlags  = "+flags+"\nPrivateData = jobs,usage",
                    "Client settings\nSlurmDBD configuration:\nPrivateData  = jobs")

    def test_reject_private_payload_storage_missing_fields_and_ambiguous_config(self):
        db="SlurmDBD configuration:\nPrivateData = jobs"
        for value in ("job_env","Job_Script","no_stdio,job_extra,job_script","all","job_kv,job_env","future_flag","(null),job_env"):
            with self.subTest(value=value),self.assertRaises(self.helper.PrivacySettingsError):
                self.helper.accounting_privacy("AccountingStoreFlags = "+value+"\nPrivateData = jobs",db)
        good="AccountingStoreFlags = no_stdio\nPrivateData = jobs"
        for ctl,dbd in ((good,db.replace("jobs","usage")),(good.replace("jobs","users"),db),
                        (good,db.split("\n")[1]),(good+"\nPrivateData = users",db),("PrivateData = jobs",db)):
            with self.assertRaises(self.helper.PrivacySettingsError):self.helper.accounting_privacy(ctl,dbd)

    def test_unavailable_or_unsafe_probe_prevents_submission(self):
        for answers in ([OSError("permission denied")],["AccountingStoreFlags = job_env\nPrivateData = jobs",
                                                         "SlurmDBD configuration:\nPrivateData = jobs"]):
            with patch.object(self.helper,"run",side_effect=answers) as runner,self.assertRaises(self.helper.PrivacySettingsError):
                self.helper.launch({},"test",{},None)
            self.assertTrue(all(call.args[0][0] in {"/usr/bin/scontrol","/usr/bin/sacctmgr"} for call in runner.call_args_list))

    def test_each_named_gpu_needs_a_unique_gres_and_confirmed_root_receipt(self):
        self.assertEqual(unique_bindings({"GPU-A":"a100","GPU-B":"A100","GPU-C":"c","invalid":"bad"}),{"GPU-C":"c"})
        with tempfile.TemporaryDirectory() as tmp,patch.object(self.helper,"trusted",side_effect=Path):
            registry=Path(tmp)
            expected={"uuids":["GPU-A"],"scheduler_id":"21","runtime_user":"test","allocated_at":201}
            for change in ({"uuids":["GPU-B"]},{"uuids":[]},{"runtime_user":"other"},{"allocated_at":190},{"scheduler_id":"42"},{}):
                (registry/"21.json").write_text(json.dumps(expected|change))
                if change:
                    with self.assertRaises(ValueError):self.helper.verify_allocation("21","test","GPU-A",200,registry)
                else:self.helper.verify_allocation("21","test","GPU-A",200,registry)
            with self.assertRaises((OSError,ValueError)):self.helper.verify_allocation("22","test","GPU-A",200,registry)

    def test_jupyter_submission_uses_private_process_environment_and_read_only_snapshot(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            executable=root/"apptainer";executable.touch();executable.chmod(0o700)
            image=root/"research-v1.sif";image.touch()
            default=root/"different-default.sif";default.touch()
            pid=str(uuid.uuid4());uid="lc"+uuid.UUID(pid).hex[:24];ident=uuid.uuid4().hex
            directory=root/"users"/"alice"/pid;directory.mkdir(parents=True)
            libs=root/"runtime-libs"/pid/"initial";libs.mkdir(parents=True)
            cfg={"data_root":str(root),"apptainer":str(executable),"image":str(default),"node":"local"}
            profile={"id":"py39","fingerprint":"f"*64,"python":"3.9","image":str(image)}
            spec={"id":ident,"project_id":pid,"runtime_user":uid,"owner":"alice","directory":str(directory),
                  "runtime_id":profile["id"],"runtime_fingerprint":profile["fingerprint"],
                  "kind":"jupyter","env_paths":[str(libs)],"cpus":2,"memory_mb":256,"gpus":0,"time_minutes":10}
            ephemeral=secrets.token_urlsafe()
            with patch.object(self.helper,"verify_privacy"),patch.object(self.helper,"trusted",side_effect=Path),patch.object(
                    self.helper,"checked_mount",side_effect=Path),patch.object(self.helper,"site_runtime",return_value=profile),patch.object(
                    self.helper,"run",return_value="91") as command:
                job=spec|{"kind":"job","script":"train.py","image":str(default)}
                self.assertEqual(self.helper.launch(cfg,uid,job,root),{"scheduler_id":"91"})
                self.assertIn("--time=10",command.call_args.args[0])
                with self.assertRaises(ValueError):
                    self.helper.launch(cfg,uid,job|{"time_minutes":0},root)
                train_body=command.call_args.kwargs["data"].decode()
                self.assertIn(str(image),train_body);self.assertNotIn(str(default),train_body)
                self.assertIn("3.9 python3 -s /workspace/train.py",train_body)
                self.assertNotIn("verify-allocation",train_body)
                self.helper.launch(cfg,uid,job|{"gpus":1},root)
                self.assertNotIn("verify-allocation",command.call_args.kwargs["data"].decode())
                bound=job|{"gpus":1,"gpu_uuid":"GPU-A"}
                with self.assertRaises(ValueError):
                    self.helper.launch(cfg|{"gpu_bindings":{"GPU-A":"a","GPU-B":"a"}},uid,bound,root)
                self.helper.launch(cfg|{"gpu_bindings":{"GPU-A":"a"}},uid,bound,root)
                allocation_body=command.call_args.kwargs["data"].decode()
                self.assertIn("--gres=gpu:a:1",command.call_args.args[0])
                self.assertLess(allocation_body.index("verify-allocation GPU-A"),allocation_body.index("exec /usr/bin/srun"))
                with self.assertRaises(ValueError):
                    self.helper.launch(cfg,uid,spec|{"cpus":113},root,{})
                self.helper.launch(cfg,uid,job|{"cpus":113},root)
                self.assertIn("--cpus-per-task=113",command.call_args.args[0])
                self.assertEqual(self.helper.launch(cfg,uid,spec,root,{"JUPYTERHUB_API_TOKEN":ephemeral}),{"scheduler_id":"91"})
            args,kwargs=command.call_args
            self.assertIn("--time=0",args[0])
            self.assertEqual(set(kwargs["env"]),{"PATH","LC_ALL","APPTAINERENV_JUPYTERHUB_API_TOKEN"})
            self.assertEqual(kwargs["env"]["APPTAINERENV_JUPYTERHUB_API_TOKEN"],ephemeral)
            self.assertIn("--export=ALL",args[0]);self.assertNotIn(ephemeral,str(args))
            body=kwargs["data"].decode()
            self.assertIn("--ServerApp.shutdown_no_activity_timeout=0",body)
            self.assertIn("--MappingKernelManager.cull_idle_timeout=0",body)
            self.assertIn(str(image),body);self.assertNotIn(str(default),body)
            self.assertIn("3.9 batchspawner-singleuser jupyterhub-singleuser",body)
            self.assertNotIn(ephemeral,body);self.assertIn(str(libs)+":/lcenv/0:ro",body);self.assertIn("PYTHONPATH=/lcenv/0",body)

    def test_broker_rejects_unknown_unpinned_changed_or_untrusted_execution_images(self):
        with tempfile.TemporaryDirectory() as tmp:
            image=Path(tmp)/"site.sif";image.touch()
            site={"id":"py39","python":"3.9","fingerprint":"1"*64,"image":str(image)}
            payload={"runtime_id":"py39","runtime_fingerprint":"1"*64,"image":"/client/override.sif"}
            with patch.object(self.helper,"site_runtime",return_value=site),patch.object(self.helper,"trusted",side_effect=Path):
                self.assertEqual(self.helper.runtime_image(payload),(image,"3.9"))
                for invalid in ({},{"runtime_id":"py39"},payload|{"runtime_fingerprint":"f"*64},payload|{"runtime_id":"another"}):
                    with self.assertRaises(self.helper.RuntimeBindingError):self.helper.runtime_image(invalid)
            with patch.object(self.helper,"site_runtime",side_effect=ValueError),self.assertRaises(self.helper.RuntimeBindingError):
                self.helper.runtime_image(payload)
            with patch.object(self.helper,"site_runtime",return_value=site),patch.object(self.helper,"trusted",side_effect=ValueError),self.assertRaises(self.helper.RuntimeBindingError):
                self.helper.runtime_image(payload)

    def test_image_python_preflight_runs_before_workload_and_rejects_mismatched_version(self):
        command=[sys.executable,"-I","-S","-c",self.helper.CHECK_PYTHON]
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            (root/"worker.py").write_text("import sys\nfrom pathlib import Path\nPath(sys.argv[1]).touch()")
            after=[sys.executable,"worker.py"]
            expected=".".join(map(str,sys.version_info[:2]))
            wrong=subprocess.run([*command,"3.0.0",*after,"rejected"],cwd=root,capture_output=True,text=True,timeout=10)
            self.assertNotEqual(wrong.returncode,0);self.assertIn("image provides",wrong.stderr)
            ok=subprocess.run([*command,expected,*after,"started"],cwd=root,capture_output=True,text=True,timeout=10)
            self.assertEqual(ok.returncode,0,ok.stderr)
            # Windows emulates exec by spawning, so the original interpreter may exit first.
            for _ in range(100):
                if (root/"started").exists():break
                time.sleep(.02)
            self.assertTrue((root/"started").exists())
            self.assertFalse((root/"rejected").exists())
