"""Exercise the Hub adapter with the batchspawner 1.3 startup and shutdown contract."""
import asyncio
import importlib.util
import logging
import secrets
import sys
import unittest
from enum import Enum
from pathlib import Path
from types import ModuleType, SimpleNamespace
from unittest.mock import Mock, patch


DEPLOY=Path(__file__).resolve().parents[1]/"deploy"/"compute"
PORT=50121
UID=7001


class Status(Enum):
    PENDING=1
    RUNNING=2
    NOTFOUND=3
    UNKNOWN=4


class BatchContract:
    """Model v1.3.0's two distinct waits. In the port wait it never calls query_job_status."""
    async def start(self):
        self.port=0
        await self.submit_batch_script()
        while True:
            status=await self.query_job_status()
            if status==Status.RUNNING:break
            if status==Status.NOTFOUND:raise RuntimeError("Job ended during startup")
            await asyncio.sleep(self.startup_poll_interval)
        while self.port==0:
            await asyncio.sleep(self.startup_poll_interval)
        return self.state_gethost(),self.port

    def load_state(self,state):
        self.job_id=state["job_id"]


def module(name,**attrs):
    obj=ModuleType(name);obj.__dict__.update(attrs)
    return obj


def load_adapter():
    # Isolate the Hub's handler registry. These tests also run on Windows without a
    # Hub installation; the optional test below executes the installed upstream start.
    stock=type("StockHandler",(),{})
    api=module("batchspawner.api",BatchSpawnerAPIHandler=stock)
    web=SimpleNamespace(authenticated=lambda method:method,HTTPError=RuntimeError)
    modules={
        "pwd":module("pwd",getpwnam=lambda _:SimpleNamespace(pw_uid=UID)),
        "batchspawner":module("batchspawner",api=api),"batchspawner.api":api,
        "batchspawner.batchspawner":module("batchspawner.batchspawner",JobStatus=Status,SlurmSpawner=BatchContract),
        "jupyterhub":module("jupyterhub"),"jupyterhub.apihandlers":module("jupyterhub.apihandlers",APIHandler=object,default_handlers=[("/api/batchspawner",stock)]),
        "jupyterhub.auth":module("jupyterhub.auth",Authenticator=object),
        "jupyterhub.handlers":module("jupyterhub.handlers"),"jupyterhub.handlers.base":module("jupyterhub.handlers.base",BaseHandler=object),
        "jupyterhub.spawner":module("jupyterhub.spawner",Spawner=object),"jupyterhub.utils":module("jupyterhub.utils",url_path_join=None),
        "labcompute_ports":module("labcompute_ports",owns_listener=None),"tornado":module("tornado",web=web),
        "tornado.httpclient":module("tornado.httpclient",AsyncHTTPClient=object,HTTPRequest=object),
        "traitlets":module("traitlets",Unicode=lambda value:SimpleNamespace(tag=lambda **_:value)),
    }
    with patch.dict(sys.modules,modules):
        spec=importlib.util.spec_from_file_location("test_hub_adapter",DEPLOY/"labcompute_hub.py")
        adapter=importlib.util.module_from_spec(spec)
        spec.loader.exec_module(adapter)
    return adapter


class HubReadinessTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.module=load_adapter()
        self.spawner=self.module.PortalSlurmSpawner()
        s=self.spawner
        self.scheduler="RUNNING";self.listener=None;self.queries=0
        self.cancelled=asyncio.Event();self.submitted=asyncio.Event()
        self.module.owns_listener=Mock(side_effect=lambda port,uid:port==PORT and self.listener==uid)
        s.user=Mock();s.name="project"
        self.module.revoke_ide_tokens=Mock()
        s.api_token=secrets.token_urlsafe(24)
        s.lc_launch={"id":"work","uid":"project","created_at":"now"}
        s.port=0;s.job_id="123";s.startup_poll_interval=.002
        async def submit():
            self.submitted.set()
        async def helper(action,payload,**_):
            if action=="cancel":
                self.cancelled.set()
                return {"state":"STOPPING"}
            self.assertEqual(action,"query")
            self.queries+=1
            return {"work":{"state":self.scheduler}}
        s.submit_batch_script=submit;s.helper=helper

    def report_port(self):
        handler=self.module.PortNotification()
        handler.current_user=SimpleNamespace(spawners={"project":self.spawner})
        handler.get_json_body=lambda:{"port":PORT}
        handler.get_auth_token=lambda:self.spawner.api_token
        handler.set_status=Mock();handler.finish=Mock()
        handler.post()
        handler.set_status.assert_called_once_with(201)

    async def until(self,condition):
        async def poll():
            while not condition():await asyncio.sleep(.002)
        await asyncio.wait_for(poll(),1.0)

    async def check_late_listener(self):
        start=asyncio.create_task(self.spawner.start())
        try:
            await self.until(lambda:self.queries>=2)
            self.report_port()
            await self.until(lambda:self.module.owns_listener.call_count>=2)
            self.assertEqual(self.spawner.port,0)
            self.listener=UID+1
            reads=self.module.owns_listener.call_count
            await self.until(lambda:self.module.owns_listener.call_count>reads)
            self.assertEqual(self.spawner.port,0);self.assertFalse(start.done())
            self.listener=UID
            self.assertEqual(await asyncio.wait_for(start,1),("127.0.0.1",PORT))
            self.assertIsNone(self.spawner.lc_start_task)
        finally:
            if not start.done():
                start.cancel()
                await asyncio.gather(start,return_exceptions=True)

    async def test_running_scheduler_then_callback_then_verified_listener(self):
        await self.check_late_listener()

    async def test_ide_connection_checks_service_and_live_launch_and_limits_scope(self):
        key = secrets.token_urlsafe()
        handler = self.module.IDEConnection()
        handler.get_auth_token = lambda: key
        s = self.spawner
        s.ready = True
        user = Mock()
        user.name = 'member'
        user.spawners = {'project': s}
        user.public_url.return_value = 'https://member.hub.example.org/user/member/project/'
        handler.find_user = lambda owner: user if owner == 'member' else None
        data = {'owner': 'member', 'project': 'project', 'launch': 'wrong'}
        handler.get_json_body = lambda: data
        handler.set_header = Mock()
        handler.finish = Mock()
        with patch.dict(self.module.os.environ, LABCOMPUTE_HUB_TOKEN_FILE='fixture'), patch.object(self.module, 'Path') as path:
            path.return_value.read_text.return_value = key
            with self.assertRaises(RuntimeError):
                handler.post()
            data['launch'] = s.lc_launch['id']
            handler.get_auth_token = lambda: 'wrong'
            with self.assertRaises(RuntimeError):
                handler.post()
            user.orm_user.new_api_token.assert_not_called()
            handler.get_auth_token = lambda: key
            handler.post()
            user.orm_user.new_api_token.assert_called_once_with(scopes=['access:servers!server=member/project'],
                                                               expires_in=3600, note='LabCompute IDE for project')
            handler.set_header.assert_called_once_with('Cache-Control', 'no-store')
        await self.spawner.stop(now=True)
        self.module.revoke_ide_tokens.assert_called_with(self.spawner.user, 'project')

    async def test_restored_and_concurrent_stop_see_scheduler_before_listener(self):
        s=self.spawner
        s.load_state({"job_id":"123","labcompute":s.lc_launch})
        self.assertEqual(await s.query_job_status(),Status.RUNNING)
        self.assertEqual(s.port,0)
        start=asyncio.create_task(s.start())
        await self.submitted.wait()
        self.report_port()
        stop=asyncio.create_task(s.stop())
        try:
            await self.cancelled.wait()
            await self.until(lambda:self.module.owns_listener.call_count>=2)
            self.assertFalse(stop.done(),"An allocated job still needs scheduler cancellation")
            self.assertFalse(start.done());self.assertEqual(s.port,0)
            self.scheduler="CANCELLED"
            await asyncio.wait_for(stop,1)
            with self.assertRaises(RuntimeError):await asyncio.wait_for(start,1)
            self.assertIsNone(s.lc_start_task)
        finally:
            for task in (start,stop):
                if not task.done():task.cancel()
            await asyncio.gather(start,stop,return_exceptions=True)

    async def test_pending_cancel_and_nonterminal_scheduler_transitions_stay_live(self):
        self.scheduler="PENDING"
        stop=asyncio.create_task(self.spawner.stop())
        try:
            await self.until(lambda:self.queries>=2)
            self.assertFalse(stop.done(),"PENDING after scancel is still an active job")
            self.scheduler="RESIZING"
            self.assertEqual(await self.spawner.query_job_status(),Status.UNKNOWN)
            self.assertFalse(stop.done())
            self.scheduler="CANCELLED"
            await asyncio.wait_for(stop,1)
        finally:
            if not stop.done():stop.cancel()
            await asyncio.gather(stop,return_exceptions=True)

    async def test_missing_scheduler_record_reconciles_original_submission_and_immediate_stop_only_sends_cancel(self):
        actions=[]
        async def helper(action,payload,*,uid):
            self.assertEqual(uid,"project")
            actions.append(action)
            if action=="query":
                self.spawner.lc_launch=None
                return {}
            return {"state":"CANCELLED" if len(actions)>1 else "STOPPING"}
        self.spawner.helper=helper
        await self.spawner.stop(now=True)
        self.assertEqual(actions,["cancel"])
        actions.clear()
        await self.spawner.stop()
        self.assertEqual(actions,["cancel","query","cancel"])

    @unittest.skipUnless(sys.platform.startswith("linux") and importlib.util.find_spec("batchspawner"),
                         "requires the site's Linux batchspawner installation")
    async def test_against_installed_batchspawner_start(self):
        from batchspawner.batchspawner import BatchSpawnerBase,JobStatus
        s=self.spawner
        self.module.JobStatus=JobStatus
        s.traits=lambda:{"ip":SimpleNamespace(default_value="127.0.0.1"),"port":SimpleNamespace(default_value=0)}
        s.server=None;s.db=Mock();s.log=logging.getLogger(__name__)
        with patch.object(BatchContract,"start",BatchSpawnerBase.start):
            await self.check_late_listener()
