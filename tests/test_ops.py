import json
import os
import secrets
import tempfile
import threading
import socket
import time
from contextlib import closing, contextmanager
from urllib.error import HTTPError
from urllib.parse import parse_qs, unquote, urlsplit
from urllib.request import ProxyHandler, Request, build_opener

import uvicorn
import unittest
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

from fastapi import HTTPException
from labcompute.ops import Portainer,gpu_bindings,managed,node_info,templates
from labcompute.core_api import COOKIE
from labcompute.server import create_app

IMAGE_ID="sha256:"+"c"*64
TEMPLATE="registry.invalid/lab/service@sha256:"+"9"*64
GPU="GPU-aaaaaaaa-0000-1111-2222-1234567890ab"
SENSITIVE="must-not-leave-docker-inspect"


class FakePortainer(BaseHTTPRequestHandler):
    def log_message(self,*args):
        pass

    def dispatch(self):
        server=self.server
        if self.headers.get('X-API-Key')!=server.test_key:
            self.send_error(403)
            return
        server.paths.append((self.command,self.path))
        target=urlsplit(self.path)
        prefix='/api/endpoints/7/docker'
        if not target.path.startswith(prefix+'/'):
            self.send_error(404)
            return
        path=unquote(target.path[len(prefix):])
        allowed={'org.labcompute.managed':'1','org.labcompute.role':'platform'}
        if path=='/containers/json':
            query=parse_qs(target.query)
            required={key+'='+v for key,v in allowed.items()}
            if set(json.loads(query['filters'][0])['label'])!=required or query.get('all')!=['1']:
                self.send_error(403)
                return
            # Deliberately return an unmanaged row to check local label filtering.
            obj=[{'Id':'a'*64,'Image':'managed:v1','ImageID':IMAGE_ID,'Names':['/analysis'],'State':'running','Labels':allowed},
                 {'Id':'b'*64,'Image':SENSITIVE,'Labels':{}}]
        elif path in ['/containers/'+c*64+'/json' for c in ('a','b')]:
            ident=path.split('/')[2]
            obj={'Id':ident,'Name':'/analysis','Image':IMAGE_ID,'Config':{'Image':'managed:v1',
                 'Env':['PRIVATE_SETTING='+SENSITIVE], 'Labels':allowed if ident=='a'*64 else {}},
                 'Mounts':[{'Type':'bind','Source':'/private/'+SENSITIVE,'Destination':'/hidden'}],
                 'HostConfig':{'DeviceRequests':[{'Driver':'nvidia','Count':0,'DeviceIDs':[GPU],'Options':{'option':SENSITIVE}}],
                               'Devices':[], 'Runtime':'runc'}}
            if hasattr(server,'host_config'):
                obj['HostConfig']=server.host_config
        elif path in ['/images/'+IMAGE_ID+'/json','/images/'+TEMPLATE+'/json']:
            obj={'Id':IMAGE_ID,'Architecture':'amd64','Os':'linux','Size':123456,'Created':'2026-06-26T09:12:00Z',
                 'Config':{'Env':['PRIVATE_SETTING='+SENSITIVE]},'RepoTags':[SENSITIVE],'RepoDigests':[SENSITIVE],
                 'GraphDriver':{'Data':{'UpperDir':SENSITIVE}},'History':[SENSITIVE]}
        elif self.command=='POST' and path=='/containers/'+('a'*64)+'/stop':
            obj={}
        elif self.command=='POST' and path=='/containers/create':
            server.created=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
            obj={'Id':'c'*64}
        else:
            self.send_error(404)
            return
        body=json.dumps(obj).encode()
        self.send_response(200)
        self.send_header('Content-Type','application/json')
        self.send_header('Content-Length',str(len(body)))
        self.end_headers()
        self.wfile.write(body)
    do_GET=do_POST=dispatch


@contextmanager
def local_portal(root):
    app=create_app(root,production=False,local_setup=True)
    with socket.socket() as sock:
        sock.bind(('127.0.0.1',0))
        base='http://127.0.0.1:'+str(sock.getsockname()[1])
        server=uvicorn.Server(uvicorn.Config(app,log_level='critical',access_log=False,ws='none'))
        worker=threading.Thread(target=server.run,kwargs={'sockets':[sock]},daemon=True)
        worker.start()
        try:
            for _ in range(200):
                if server.started:
                    break
                time.sleep(0.01)
            if not server.started:
                raise RuntimeError('Disposable portal did not start')
            yield app.state.core,base
        finally:
            server.should_exit=True
            worker.join(8)


def portal_call(base,token,path,body=None):
    request=Request(base+'/api'+path, data=json.dumps(body).encode() if body is not None else None,
                    headers={'Cookie':COOKIE+'='+token,'Content-Type':'application/json','X-LabCompute':'1','Origin':base})
    try:
        reply=build_opener(ProxyHandler({})).open(request,timeout=5)
    except HTTPError as error:
        reply=error
    with reply:
        return reply.status,json.load(reply)

class TestOps(unittest.TestCase):
    def test_owner_confirmed_shutdown(self):
        # No real broker socket or systemctl, including at application startup.
        with tempfile.TemporaryDirectory() as root, patch('labcompute.ops.POWER_SOCKET') as sock, \
             patch('labcompute.ops.broker_power') as broker, patch('labcompute.ops.systemctl') as direct, \
             patch('labcompute.ops.systemd',return_value=True):
            sock.is_socket.return_value=True
            allowed={'probe','probe-confirmed-poweroff','confirmed-poweroff'}
            broker.side_effect=lambda action,*args: action in allowed
            with local_portal(Path(root)/'portal') as (core,base):
                password=secrets.token_urlsafe(22)
                core.bootstrap_owner('chief',password)
                owner=core.login('chief',password)[0]
                core.create_account('chief','operator','Operator',password)
                personal=secrets.token_urlsafe(23)
                core.change_password('operator',password,personal)
                core.update_account('chief','operator',role='admin')
                operator=core.login('operator',personal)[0]
                target=socket.gethostname()
                def post(body,token=owner,action='poweroff'):
                    return portal_call(base,token,'/ops/power/'+action,body)[0]
                body={'confirm':target,'confirmed':True}
                cap=portal_call(base,owner,'/ops')[1]['capabilities']
                self.assertTrue(cap['power_password'] and cap['poweroff_confirm_only'])
                self.assertFalse(portal_call(base,operator,'/ops')[1]['capabilities']['poweroff_confirm_only'])
                broker.reset_mock()
                self.assertEqual(post(body,operator),403)
                self.assertEqual(post(body,'invalid-session'),401)
                self.assertEqual(post(body,action='reboot'),422)
                self.assertEqual(post(body,action='confirmed-poweroff'),403)
                self.assertEqual(post(dict(body,confirm='wrong-'+target)),422)
                self.assertEqual(post(dict(body,confirmed='true')),422)
                self.assertEqual(post(dict(body,password='not-a-proof')),422)
                self.assertEqual(post({'confirm':target}),403)
                self.assertEqual(post(dict(body,confirmed=False)),403)
                self.assertEqual(post({'confirm':target},action='reboot'),403)
                self.assertTrue(all(c.args==('probe',) for c in broker.call_args_list))
                broker.reset_mock()
                self.assertEqual(post(body),200)
                self.assertEqual([c.args for c in broker.call_args_list],[('probe',),('confirmed-poweroff',)])
                allowed.remove('confirmed-poweroff')
                allowed.remove('probe-confirmed-poweroff')
                self.assertFalse(portal_call(base,owner,'/ops')[1]['capabilities']['poweroff_confirm_only'])
                # Losing the socket after a successful probe must not invoke systemctl.
                sock.is_socket.side_effect=[True,False]
                self.assertEqual(post(body),403)
                sock.is_socket.side_effect=None
                self.assertEqual(broker.call_args.args,('confirmed-poweroff',))
                direct.assert_not_called()
                allowed.add('reboot')
                self.assertEqual(post({'confirm':target,'password':'dummy'},action='reboot'),200)
                broker.assert_called_with('reboot','dummy')
                with closing(core.connect()) as db:
                    actions=[r[0] for r in db.execute("SELECT action FROM audit_core WHERE action LIKE 'power.%'")]
                self.assertEqual(actions.count('power.poweroff.accepted'),1)
                self.assertIn('power.poweroff.failed',actions)
                sock.is_socket.return_value=False
                with patch.dict(os.environ,{'LABCOMPUTE_ALLOW_POWER':'0'}):
                    self.assertFalse(portal_call(base,owner,'/ops')[1]['capabilities']['poweroff_confirm_only'])
                    self.assertEqual(post(body),403)
                    direct.assert_not_called()
                with patch.dict(os.environ,{'LABCOMPUTE_ALLOW_POWER':'1'}):
                    self.assertTrue(portal_call(base,owner,'/ops')[1]['capabilities']['poweroff_confirm_only'])
                    self.assertEqual(post(body),200)
                    direct.assert_called_once_with('--no-block','poweroff')

    def test_scoped_docker_proxy(self):
        with tempfile.TemporaryDirectory() as root, ThreadingHTTPServer(('127.0.0.1',0), FakePortainer) as fixture:
            key=secrets.token_urlsafe(32)
            keyfile=Path(root)/'ephemeral'
            keyfile.write_text(key)
            fixture.test_key=key
            fixture.paths=[]
            thread=threading.Thread(target=fixture.serve_forever,daemon=True)
            thread.start()
            try:
                with patch.dict(os.environ,{'LABCOMPUTE_PORTAINER_URL':f'http://127.0.0.1:{fixture.server_port}',
                        'LABCOMPUTE_PORTAINER_ENDPOINT':'7','LABCOMPUTE_PORTAINER_KEY_FILE':str(keyfile)}):
                    p=Portainer()
                    self.assertEqual([c['id'] for c in p.containers()],['a'*64])
                    p.operate('a'*64,'stop')
                    with self.assertRaises(HTTPException) as err:
                        p.operate('b'*64,'start')
                    self.assertEqual(err.exception.status_code,404)
                    self.assertFalse(any(verb=='POST' and 'b'*64 in path for verb,path in fixture.paths))
            finally:
                fixture.shutdown()
                thread.join(2)

    def test_gpu_binding_forms(self):
        def read(requests=None,devices=None,runtime='runc',environ=None,**extra):
            return gpu_bindings({'Config':{'Env':environ or []},'HostConfig':{'Runtime':runtime,'DeviceRequests':requests or [],
                                 'Devices':devices or [],**extra}})
        for count,mode in [(3,'count'),(-1,'all'),(0,'none')]:
            gpu=read([{'Driver':'','Capabilities':[['gpu']],'Count':count}])
            self.assertEqual(gpu['bindings'][0]['mode'],mode)
            if mode=='count':
                self.assertEqual(gpu['bindings'][0]['count'],count)
        cdi=read([{'Driver':'cdi','DeviceIDs':['nvidia.com/gpu=0:1','other.example/unrelated=hidden']}])
        self.assertEqual(cdi['bindings'][0]['devices'],['0:1'])
        legacy=read(runtime='nvidia',environ=['A='+SENSITIVE,'NVIDIA_VISIBLE_DEVICES='+GPU+',0'])
        self.assertEqual(legacy['status'],'configured')
        self.assertEqual(legacy['bindings'][0]['devices'],[GPU,'0'])
        self.assertEqual(read(environ=['NVIDIA_VISIBLE_DEVICES=all'])['status'],'conditional')
        self.assertEqual(read(runtime='nvidia',environ=['NVIDIA_VISIBLE_DEVICES=void'])['status'],'none')
        self.assertEqual(read(devices=[{'PathOnHost':'/dev/nvidia2'}])['bindings'][0]['devices'],['2'])
        malformed=read([{'Driver':'nvidia','DeviceIDs':[SENSITIVE]}],Privileged=True)
        self.assertEqual(malformed['status'],'unknown')
        self.assertNotIn(SENSITIVE,json.dumps(malformed))
        self.assertEqual(read()['status'],'none')
        self.assertEqual(gpu_bindings({'HostConfig':{}})['status'],'unknown')
        self.assertEqual(read(Privileged=True)['status'],'unknown')

    def test_portal_scopes_container_gpu_and_images(self):
        with tempfile.TemporaryDirectory() as tmp, ThreadingHTTPServer(('127.0.0.1',0), FakePortainer) as fixture:
            root=Path(tmp)
            keyfile=root/'test-key'
            fixture.test_key=secrets.token_urlsafe(32)
            keyfile.write_text(fixture.test_key)
            fixture.paths=[]
            spec=root/'templates.json'
            spec.write_text(json.dumps({'platform-tools':{'image':TEMPLATE,'command':[SENSITIVE]}}))
            thread=threading.Thread(target=fixture.serve_forever,daemon=True)
            thread.start()
            try:
                with patch.dict(os.environ,{'LABCOMPUTE_PORTAINER_URL':f'http://127.0.0.1:{fixture.server_port}',
                        'LABCOMPUTE_PORTAINER_ENDPOINT':'7','LABCOMPUTE_PORTAINER_KEY_FILE':str(keyfile),
                        'LABCOMPUTE_CONTAINER_TEMPLATES':str(spec)}),local_portal(root/'portal') as (core,base):
                    password=secrets.token_urlsafe(22)
                    core.bootstrap_owner('chief',password)
                    admin=core.login('chief',password)[0]
                    core.create_account('chief','researcher','Researcher',password)
                    personal=secrets.token_urlsafe(23)
                    core.change_password('researcher',password,personal)
                    member=core.login('researcher',personal)[0]
                    def read(path,expected=200,token=admin,body=None):
                        status,data=portal_call(base,token,path,body)
                        self.assertEqual(status,expected)
                        self.assertNotIn(SENSITIVE,json.dumps(data))
                        return data
                    summary=read('/ops')
                    self.assertIn('network_sampled_at', summary['node'])
                    sample=read('/ops/network')
                    self.assertIn('network', sample)
                    self.assertIn('sample_interval_seconds', sample)
                    for row in sample['network']:
                        self.assertIn('receive_bytes_per_second',row)
                        self.assertIn('send_bytes_per_second',row)
                    read('/ops/network',403,member)
                    read('/ops/network',401,'')
                    self.assertEqual(len(fixture.paths),1,'Summary made an eager Docker inspect request')
                    images={r['reference']:r for r in summary['images']}
                    self.assertEqual(set(images),{'managed:v1',TEMPLATE})
                    self.assertEqual(images['managed:v1']['containers'],['analysis'])
                    self.assertEqual(images[TEMPLATE]['templates'],['platform-tools'])
                    for ref,image in images.items():
                        detail=read('/ops/images/'+image['key'])
                        self.assertEqual((detail['reference'],detail['id'],detail['size'],detail['architecture']),(ref,IMAGE_ID,123456,'amd64'))
                    container='/ops/containers/'+('a'*64)
                    device=read(container)
                    self.assertEqual(device['gpu']['bindings'][0]['devices'],[GPU])
                    self.assertEqual(device['gpu']['status'],'configured')
                    core.create_account('chief','operator','Operator',password)
                    operator_password=secrets.token_urlsafe(23)
                    core.change_password('operator',password,operator_password)
                    core.update_account('chief','operator',role='admin')
                    operator=core.login('operator',operator_password)[0]
                    with patch.dict(os.environ, {'LABCOMPUTE_ALLOW_POWER':'1'}), patch('labcompute.ops.systemctl') as execute, patch('labcompute.ops.systemd', return_value=True):
                        self.assertFalse(read('/ops',token=operator)['capabilities']['power'])
                        self.assertTrue(read('/ops')['capabilities']['power'])
                        for action in ('poweroff','reboot'):
                            endpoint='/ops/power/'+action
                            confirm={'confirm':socket.gethostname()}
                            read(endpoint,403,operator,confirm)
                            read(endpoint,403,member,confirm)
                            read(endpoint,422,body={'confirm':'incorrect-hostname'})
                            execute.assert_not_called()
                            read(endpoint,200,body=confirm)
                            execute.assert_called_once_with('--no-block',action)
                            execute.reset_mock()
                    read('/ops/network',token=operator)
                    self.assertEqual(read(container,token=operator)['gpu'],device['gpu'])
                    self.assertEqual(read('/ops/images/'+images[TEMPLATE]['key'],token=operator)['id'],IMAGE_ID)
                    fixture.host_config={}
                    self.assertEqual(read(container)['gpu']['status'],'unknown')
                    read('/ops/containers/'+('b'*64),404)
                    count=len(fixture.paths)
                    read('/ops',403,member)
                    read(container,403,member)
                    read('/ops/images/'+images[TEMPLATE]['key'],403,member)
                    read('/ops/images/invalid',404)
                    self.assertEqual(len(fixture.paths),count)
                    read('/ops/images/'+('f'*64),404)
                    read('/ops/containers',422,body={'name':'test-worker','template':'platform-tools','DeviceRequests':[{}]})
                    self.assertFalse(hasattr(fixture,'created'))
                    read('/ops/containers',201,body={'name':'test-worker','template':'platform-tools'})
                    self.assertNotIn('DeviceRequests',fixture.created['HostConfig'])
                    self.assertNotIn('Devices',fixture.created['HostConfig'])
                    self.assertFalse(any('/images/json' in path for _,path in fixture.paths))
            finally:
                fixture.shutdown()
                thread.join(3)

    def test_node_and_templates(self):
        with tempfile.TemporaryDirectory() as root:
            data=node_info(root)
            self.assertGreater(data['disk']['total'],0)
            self.assertTrue(data['hostname'])
            self.assertGreater(data['cpu_count'],0)
            path=Path(root)/'spec.json'
            path.write_text(json.dumps({'metrics':{'image':'registry/image:unfixed'}}))
            with patch.dict(os.environ,{'LABCOMPUTE_CONTAINER_TEMPLATES':str(path)}),self.assertRaises(HTTPException):
                templates()
            image = 'registry/image@sha256:' + 'a' * 64
            with patch.dict(os.environ, {'LABCOMPUTE_CONTAINER_TEMPLATES': str(path)}):
                path.write_text(json.dumps({'metrics': {'image': image, 'cpu_limit': 0.5}}))
                self.assertEqual(templates()['metrics']['nano_cpus'], 500_000_000)
                for invalid in [{'cpu_limit': 0}, {'memory_bytes': 0}, {'cpu_limit': True}]:
                    path.write_text(json.dumps({'metrics': {'image': image, **invalid}}))
                    with self.assertRaises(HTTPException):
                        templates()
            self.assertFalse(managed({'org.labcompute.managed':'1'}))
