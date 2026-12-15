"""HTTP integration checks use a fresh database, actual loopback transport and independent sessions."""
import base64
import hashlib
import http.client
import io
import json
import os
import secrets
import socket
import tempfile
import threading
import time
import unittest
import zipfile
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from http.cookiejar import CookieJar
from pathlib import Path
from unittest.mock import Mock, call, patch
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import HTTPCookieProcessor, ProxyHandler, Request, build_opener

import uvicorn

from labcompute.assets import runtime_paths, storage
from labcompute.server import create_app


def make_wheel(name='lc_demo',version='1.0',requires=''):
    folder=f'{name}-{version}.dist-info/'
    output=io.BytesIO()
    with zipfile.ZipFile(output,'w') as arc:
        arc.writestr(name+'/__init__.py','FLAG = 42\n')
        arc.writestr(folder+'WHEEL','Wheel-Version: 1.0\nGenerator: test\nRoot-Is-Purelib: true\nTag: py3-none-any\n')
        arc.writestr(folder+'METADATA',f'Metadata-Version: 2.1\nName: {name}\nVersion: {version}\n'+(f'Requires-Dist: {requires}\n' if requires else ''))
        arc.writestr(folder+'RECORD',''.join(n+',,\n' for n in arc.namelist()+[folder+'RECORD']))
    return f'{name}-{version}-py3-none-any.whl',output.getvalue()


class Client:
    def __init__(self,base):
        self.base=base
        self.jar=CookieJar()
        self.http=build_opener(ProxyHandler({}),HTTPCookieProcessor(self.jar))

    def call(self,method,route,body=None,expect=200,headers=None):
        req=Request(self.base+route,method=method,headers={'X-LabCompute':'1',**(headers or {})})
        if body is not None:
            req.data=body if isinstance(body,bytes) else json.dumps(body).encode()
            req.add_header('Content-Type','application/octet-stream' if isinstance(body,bytes) else 'application/json')
        try:
            reply=self.http.open(req,timeout=45)
        except HTTPError as error:
            reply=error
        with reply:
            raw=reply.read()
            if reply.status!=expect:
                raise AssertionError((method,route,reply.status,expect,raw[:500]))
            return json.loads(raw) if raw and 'json' in reply.headers.get('Content-Type','') else raw


class PortalCase(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp=tempfile.TemporaryDirectory()
        cls.app=create_app(cls.temp.name,production=False,local_setup=True)
        cls.sock=socket.socket()
        cls.sock.bind(('127.0.0.1',0))
        port=cls.sock.getsockname()[1]
        cls.base=f'http://127.0.0.1:{port}'
        cls.host=uvicorn.Server(uvicorn.Config(cls.app,log_level='critical',access_log=False,ws='none'))
        cls.thread=threading.Thread(target=lambda:cls.host.run(sockets=[cls.sock]),daemon=True)
        cls.thread.start()
        for _ in range(200):
            if cls.host.started:
                break
            time.sleep(.025)
        cls.admin,cls.member,cls.stranger=(Client(cls.base) for _ in range(3))
        cls.password=secrets.token_urlsafe(22)
        user={'username':'chief','password':cls.password}
        assert cls.admin.call('GET','/api/setup')['available']
        cls.admin.call('POST','/api/setup',user,201)
        cls.admin.call('POST','/api/auth/login',user)
        for uid,client in [('member_one',cls.member),('member_two',cls.stranger)]:
            cls.admin.call('POST','/api/accounts',{'id':uid,'label':uid,'password':cls.password},201)
            client.call('POST','/api/auth/login',{'username':uid,'password':cls.password})
            personal=secrets.token_urlsafe(24)
            client.call('POST','/api/auth/password',{'current_password':cls.password,'new_password':personal},204)
            client.call('POST','/api/auth/login',{'username':uid,'password':personal})
        cls.project=cls.member.call('POST','/api/projects',{'name':'My research'},201)['id']
        cls.other=cls.stranger.call('POST','/api/projects',{'name':'My research'},201)['id']

    @classmethod
    def tearDownClass(cls):
        cls.host.should_exit=True
        cls.thread.join(8)
        cls.sock.close()
        cls.temp.cleanup()


class TestWorkspaceOverview(PortalCase):
    def test_separate_workspace_scopes(self):
        route = '/api/ops/workspace'
        self.member.call('GET',route,expect=403)
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root/'runs').mkdir()
            (root/'unlisted').mkdir()
            with patch.dict(os.environ, LABCOMPUTE_PERSONAL_ROOT=folder, LABCOMPUTE_PERSONAL_LOCAL_PORT='18888'), \
                    patch('labcompute.ops.subprocess.run', side_effect=OSError):
                report = self.admin.call('GET',route)
            self.assertEqual(report['personal']['folders'],['runs'])
            self.assertEqual(report['personal']['local_port'],18888)
            self.assertEqual(report['personal']['state'],'unknown')
            self.assertIn('total', report['project_volume'])
        with patch.dict(os.environ, LABCOMPUTE_PERSONAL_ROOT=''):
            self.assertIsNone(self.admin.call('GET',route)['personal'])
        manager = Client(self.base)
        pending = secrets.token_urlsafe(22)
        self.admin.call('POST','/api/accounts',{'id':'new_admin','label':'New admin','password':pending},201)
        self.admin.call('PATCH','/api/accounts/new_admin',{'role':'admin'})
        manager.call('POST','/api/auth/login',{'username':'new_admin','password':pending})
        password = secrets.token_urlsafe(22)
        manager.call('POST','/api/auth/password',{'current_password':pending,'new_password':password},204)
        manager.call('POST','/api/auth/login',{'username':'new_admin','password':password})
        with patch('labcompute.ops._personal_workspace') as private:
            self.assertNotIn('personal', manager.call('GET',route))
            private.assert_not_called()


class TestProjectDeletion(PortalCase):
    def test_deletion_is_private_and_only_removes_the_target(self):
        name = '托盘分拣'
        pid = self.member.call('POST', '/api/projects', {'name': name}, 201)['id']
        route = '/api/projects/' + pid
        core = self.app.state.core
        directory = core.project_dir('member_one', pid)
        (directory / 'train.py').write_text('pass')
        library = core.libraries / pid
        (library / 'run.txt').write_text('disposable')
        filename, raw = make_wheel('deletion_fixture')
        ids = []
        for client, destination in ((self.member, {'scope':'project', 'project_id':pid}),
                                    (self.admin, {'scope':'shared'})):
            query = urlencode(dict(destination, filename=filename))
            item = client.call('POST', '/api/packages/upload?' + query, raw, 201)['package']
            ids.append(storage(core) / 'files' / item['id'])

        for wrong_owner in (self.admin, self.stranger):
            wrong_owner.call('DELETE', route, {'confirm':name}, 404)
        self.member.call('DELETE', route, {'confirm':name+'x'}, 422)
        self.assertTrue((directory / 'train.py').is_file())
        self.member.call('DELETE', route, {'confirm':name}, 204)
        self.assertFalse(directory.exists())
        self.assertFalse(library.exists())
        self.assertFalse(ids[0].exists())
        self.assertTrue(ids[1].is_file())
        self.assertTrue(core.project_dir('member_one', self.project).is_dir())
        self.assertTrue(core.project_dir('member_two', self.other).is_dir())
        self.member.call('GET', route, expect=404)
        self.member.call('DELETE', route, {'confirm':name}, 404)
        new = self.member.call('POST', '/api/projects', {'name':name}, 201)
        self.assertNotEqual(new['id'], pid)

    def test_failed_filesystem_cleanup_can_be_retried(self):
        name = 'Interrupted deletion'
        pid = self.member.call('POST', '/api/projects', {'name':name}, 201)['id']
        route = '/api/projects/' + pid
        core = self.app.state.core
        with patch('labcompute.core._purge_staged', side_effect=PermissionError('busy')):
            response = self.member.call('DELETE', route, {'confirm':name}, 503)
            self.assertIn('Retry deletion', response['detail'])
        # Reopen the persisted database as a new process would.
        self.assertTrue(type(core)(core.root).project_view('member_one', pid)['deleting'])
        self.assertTrue(next(p for p in self.member.call('GET', '/api/projects')['projects']
                             if p['id'] == pid)['deleting'])
        self.member.call('PATCH', route, {'name':'reopened'}, 404)
        self.member.call('POST', '/api/projects', {'name':name}, 409)
        self.member.call('DELETE', route, {'confirm':name}, 204)
        self.assertFalse((core.trash / ('project-'+pid)).exists())
        self.assertFalse((core.libraries / pid).exists())


class TestSharedArchiveCommands(PortalCase):
    def test_private_link_transfer_progress_and_visibility(self):
        route='/api/packages/transfers'
        filename,raw=make_wheel('lc_link')
        reading,release=threading.Event(),threading.Event()
        def fetch(url,path,limit,*,progress,on_filename):
            on_filename(filename)
            progress(0,len(raw))
            progress(32,len(raw))
            reading.set()
            if not release.wait(8):
                raise AssertionError('Download check timed out')
            path.write_bytes(raw)
            progress(len(raw),len(raw))
            return filename
        payload=dict(url='https://example.org/archive?signature=private-test-value',
                     scope='project', project_id=self.project)
        self.stranger.call('POST',route+'/import',payload,404)
        with patch('labcompute.assets_api.fetch_archive',side_effect=fetch):
            job=self.member.call('POST',route+'/import',payload,202)
            try:
                self.assertTrue(reading.wait(5))
                status=next(j for j in self.member.call('GET',route)['jobs'] if j['id']==job['id'])
                self.assertEqual((status['received'],status['total'],status['file']),(32,len(raw),filename))
                self.assertNotIn('private-test-value',json.dumps(status))
                self.assertNotIn(job['id'],[j['id'] for j in self.admin.call('GET',route)['jobs']])
            finally:
                release.set()
            for _ in range(300):
                latest=next(j for j in self.member.call('GET',route)['jobs'] if j['id']==job['id'])
                if latest['state']!='running':
                    break
                time.sleep(.05)
            self.assertEqual(latest['state'],'done')

    def test_background_transfer_reports_bytes_and_partial_failure(self):
        from fastapi import HTTPException
        from labcompute.shared_command import Wheel, Version
        route='/api/packages/transfers'
        command={'command':'pip install example-one example-two'}
        self.member.call('POST',route+'/command',command,403)
        first,raw=make_wheel('lc_progress')
        wheels=[Wheel(name,Version('1.0'),name,'https://example.org/'+name,hashlib.sha256(raw).hexdigest(),'')
                for name in (first,'second.whl')]
        reading,release=threading.Event(),threading.Event()
        def fetch(url,path,limit,*,progress,retry):
            self.assertTrue(retry)
            if url.endswith('second.whl'):
                raise HTTPException(502,'Archive host returned HTTP 503')
            progress(0,None)
            progress(24,None)
            reading.set()
            if not release.wait(8):
                raise AssertionError('Download check timed out')
            path.write_bytes(raw)
            progress(len(raw),None)
            return first
        with patch('labcompute.shared_command.plan',return_value=wheels),patch('labcompute.assets_api.fetch_archive',side_effect=fetch):
            job=self.admin.call('POST',route+'/command',command,202)
            self.assertTrue(reading.wait(5))
            try:
                status=next(j for j in self.admin.call('GET',route)['jobs'] if j['id']==job['id'])
                self.assertEqual((status['phase'],status['received'],status['total'],status['count']),('downloading',24,None,2))
                self.assertEqual(self.member.call('GET',route)['jobs'],[])
            finally:
                release.set()
            for _ in range(100):
                status=next(j for j in self.admin.call('GET',route)['jobs'] if j['id']==job['id'])
                if status['state']!='running':
                    break
                time.sleep(.03)
            self.assertEqual(status['state'],'failed')
            self.assertIn('saved',[event[1] for event in status['events']])
            self.assertIn('HTTP 503',status['events'][-1][2])

    def test_shared_install_command_permissions(self):
        self.member.call('POST','/api/packages/command',{'command':'pip install lab-example'},403)
        self.admin.call('POST','/api/packages/command',{'command':'pip install --target=/tmp/elsewhere x'},422)

    def test_shared_multi_package_install_and_delete(self):
        from labcompute.shared_command import Wheel, Version, requirements
        self.assertEqual(requirements('pip3 install torch torchvision'), [('torch',None),('torchvision',None)])
        wheels = {}
        plan = []
        for name in ('lc_first','lc_second'):
            filename, raw = make_wheel(name)
            url = 'https://files.pythonhosted.org/' + filename
            wheels[url] = (filename,raw)
            plan.append(Wheel(name,Version('1.0'),filename,url,hashlib.sha256(raw).hexdigest(),''))
        def transfer(url,path,limit,*,retry):
            self.assertTrue(retry)
            filename, raw = wheels[url]
            path.write_bytes(raw)
            return filename
        command={'command':'pip3 install lc_first lc_second'}
        with patch('labcompute.shared_command.plan',return_value=plan),patch('labcompute.assets_api.fetch_archive',side_effect=transfer) as fetch:
            imported=self.admin.call('POST','/api/packages/command',command,201)['packages']
            again=self.admin.call('POST','/api/packages/command',command,201)['packages']
            self.assertEqual(imported,again)
            self.assertEqual(fetch.call_count,2)
        for row in imported:
            path='/api/packages/'+row['id']
            self.member.call('DELETE',path,expect=403)
            self.admin.call('DELETE',path)
            self.admin.call('GET',path+'/download',expect=404)


class TestPortal(PortalCase):
    def test_accounts_and_files(self):
        api='/api/projects/'+self.project
        self.member.call('POST',api+'/folders',{'path':'src'},201)
        file=self.member.call('PUT',api+'/file',{'path':'src/run.py','content':'print(23)\n'})
        self.assertEqual(self.member.call('GET',api+'/file?path=src/run.py')['content'],'print(23)\n')
        self.member.call('PUT',api+'/file',{'path':'src/run.py','content':'changed','etag':'stale'},409)
        self.assertEqual(self.member.call('GET',api+'/download?path=src/run.py'),b'print(23)\n')
        for client in (self.admin,self.stranger):
            client.call('GET',api+'/files',expect=404)
            client.call('GET',api+'/file?path=src/run.py',expect=404)
        self.assertTrue(file['etag'])

    def test_account_cleanup_retries_while_environment_is_being_prepared(self):
        from labcompute.assets import environment_operation

        username = 'building_member'
        self.admin.call('POST', '/api/accounts', {
            'id': username, 'label': username, 'password': self.password
        }, 201)
        member = Client(self.base)
        member.call('POST', '/api/auth/login', {'username': username, 'password': self.password})
        personal = secrets.token_urlsafe(24)
        member.call('POST', '/api/auth/password', {
            'current_password': self.password, 'new_password': personal
        }, 204)
        member.call('POST', '/api/auth/login', {'username': username, 'password': personal})
        project = member.call('POST', '/api/projects', {'name': 'Private dependency build'}, 201)['id']
        route = '/api/accounts/' + username + '?confirm=' + username
        with environment_operation(self.app.state.core, project):
            self.admin.call('DELETE', route, expect=503)
            self.assertTrue((self.app.state.core.homes / username).is_dir())
            member.call('GET', '/api/projects', expect=401)
        self.admin.call('DELETE', route, expect=204)
        self.assertFalse((self.app.state.core.homes / username).exists())

    def test_cookie_and_web_boundaries(self):
        self.assertFalse(self.admin.call('GET','/api/setup')['available'])
        self.admin.call('POST','/api/setup',{'username':'other','password':self.password},403)
        self.member.call('POST','/api/auth/logout',headers={'Origin':'https://other.example'},expect=403)
        self.member.call('GET','/api/ops',expect=403)
        self.admin.call('GET','/.git/config',expect=404)
        self.admin.call('GET','/labcompute/server.py',expect=404)
        self.assertTrue(self.admin.call('GET','/api/ops')['node']['cpu_count'])
        self.assertIn(b'live.js',self.admin.call('GET','/'))
        self.assertIn(b'app.js',self.admin.call('GET','/preview/'))

    def test_builtin_cover_validation_and_static_assets(self):
        route='/api/projects/'+self.project
        for art in ('chip-tray','wafer','vision','robot','dual-arm','turbine','optics','compute'):
            with self.subTest(art=art):
                image=self.member.call('GET','/project-covers/'+art+'.webp')
                self.assertEqual((image[:4],image[8:12]),(b'RIFF',b'WEBP'))
                project=self.member.call('PATCH',route,{'cover':{'art':art}})
                self.assertEqual(project['cover'],{'art':art})
        for legacy in ('chips','general'):
            self.member.call('PATCH',route,{'cover':{'art':legacy}})
        for invalid in ({'art':'missing'},{'art':[]},{'art':'compute','image_id':'x'}):
            self.member.call('PATCH',route,{'cover':invalid},422)
        self.member.call('GET','/project-covers/missing.webp',expect=404)
        self.member.call('PATCH',route,{'cover':None})

    def test_gallery_privacy(self):
        png=base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j2X8AAAAASUVORK5CYII=')
        query=urlencode({'scope':'project','project_id':self.project,'filename':'cover.png','label':'My image'})
        image=self.member.call('POST','/api/gallery/upload?'+query,png,201)
        self.assertEqual(self.member.call('GET',image['url']),png)
        self.admin.call('GET',image['url'],expect=404)
        self.stranger.call('GET',image['url'],expect=404)
        self.member.call('PATCH','/api/projects/'+self.project,{'cover':{'image_id':image['id']}})
        self.member.call('DELETE','/api/gallery/'+image['id'],expect=409)

    def test_shared_library_filters_preserve_private_project_views(self):
        project = self.member.call('POST','/api/projects',{'name':'Asset scopes'},201)['id']
        other = self.member.call('POST','/api/projects',{'name':'Other private images'},201)['id']
        png = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j2X8AAAAASUVORK5CYII=')
        for route, collection in [('packages','packages'),('gallery','images')]:
            with self.subTest(route=route), patch('labcompute.assets.build_environment',return_value='test-scope'):
                def upload(client, target, label):
                    filename, data = make_wheel('scope_probe_' + label) if route=='packages' else ('cover.png',png)
                    query = {'scope':'shared','filename':filename,'label':label}
                    if target:
                        query.update(scope='project',project_id=target)
                    record = client.call('POST','/api/'+route+'/upload?'+urlencode(query),data,201)
                    return record.get('package',record)['id']

                def ids(client, query=''):
                    return {row['id'] for row in client.call('GET','/api/'+route+query)[collection]}

                shared = upload(self.admin, None, 'shared')
                private = upload(self.member, project, 'private')
                sibling = upload(self.member, other, 'sibling')
                self.assertTrue({shared,private,sibling} <= ids(self.member))
                public = ids(self.member,'?scope=shared')
                self.assertIn(shared,public)
                self.assertFalse({private,sibling} & public)
                mine = ids(self.member,'?project_id='+project)
                self.assertTrue({shared,private} <= mine)
                self.assertNotIn(sibling,mine)
                self.assertFalse({private,sibling} & ids(self.stranger))
                self.stranger.call('GET','/api/'+route+'?scope=shared&project_id='+project,expect=404)
                if route=='gallery':
                    self.member.call('PATCH','/api/projects/'+project,{'cover':{'image_id':sibling}},404)
                    self.member.call('PATCH','/api/projects/'+project,{'cover':{'image_id':shared}})
                    self.member.call('PATCH','/api/projects/'+project,{'cover':{'image_id':private}})

    def test_slow_import_respects_intervening_package_selection(self):
        old_name, old_data = make_wheel('race_probe','1.0')
        new_name, new_data = make_wheel('race_probe','2.0')
        unrelated_name, unrelated_data = make_wheel('race_other')
        def publish(name, data):
            query = urlencode({'scope':'shared','filename':name})
            return self.admin.call('POST','/api/packages/upload?'+query,data,201)['package']['id']
        newer = publish(new_name,new_data)
        unrelated = publish(unrelated_name,unrelated_data)
        for change in ('select','select then remove','second import','different package'):
            with self.subTest(change=change):
                project = self.member.call('POST','/api/projects',{'name':'Concurrent '+change},201)['id']
                route = '/api/projects/'+project+'/packages'
                started, finish = threading.Event(), threading.Event()
                def slow_transfer(url, destination, limit):
                    started.set()
                    if not finish.wait(12):
                        raise AssertionError('Delayed import never resumed')
                    destination.write_bytes(old_data)
                    return old_name
                with patch('labcompute.assets_api.fetch_archive',side_effect=slow_transfer), \
                     patch('labcompute.assets.build_environment',return_value='test-selection'), \
                     ThreadPoolExecutor(max_workers=1) as pool:
                    transfer = pool.submit(self.member.call,'POST','/api/packages/import',{
                        'scope':'project','project_id':project,'url':'https://upstream.example/'+old_name
                    },201)
                    try:
                        self.assertTrue(started.wait(8))
                        if change=='second import':
                            query = urlencode({'scope':'project','project_id':project,'filename':new_name})
                            result = self.member.call('POST','/api/packages/upload?'+query,new_data,201)
                            self.assertTrue(result['applied'])
                            active = result['package']['id']
                        else:
                            active = unrelated if change=='different package' else newer
                            self.member.call('POST',route,{'package_id':active})
                            if change=='select then remove':
                                self.member.call('DELETE',route+'/'+active)
                    finally:
                        finish.set()
                    late = transfer.result()
                    retained = late['package']['id']
                    self.assertEqual(self.member.call('GET','/api/packages/'+retained+'/download'),old_data)
                    selected = self.member.call('GET','/api/packages?project_id='+project)['selected']
                    if change=='different package':
                        self.assertTrue(late['applied'])
                        self.assertEqual(set(selected),{retained,unrelated})
                    else:
                        self.assertFalse(late['applied'])
                        self.assertTrue(late['selection_changed'])
                        self.assertEqual(selected,[] if change=='select then remove' else [active])
                        retry = self.member.call('POST',route,{'package_id':retained})
                        self.assertEqual(retry['selected'],[retained])
                        self.assertEqual(retry['env'],{'race-probe':'1.0'})

    def test_project_viewer_opens_large_text_and_preserves_private_artifacts(self):
        from labcompute.file_preview import PROBE_BYTES

        project = self.member.call('POST','/api/projects',{'name':'File previews'},201)['id']
        route = '/api/projects/'+project
        large = b'a'*(PROBE_BYTES-1)+'测'.encode()+b'1'*(4*1024**2+1)
        png = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j2X8AAAAASUVORK5CYII=')
        cases = [('notes.txt',b'two\r\nlines\r\n','text'),('plot.png',png,'image'),
                 ('weights.pt',b'\0\x02a\r\n','binary'),('metrics.log',large,'text'),
                 ('late-binary.dat',b'a'*PROBE_BYTES+b'\x00','binary'),
                 ('ascii-data.pdf',b'%PDF-1.4\nend','binary')]
        for name, data, mode in cases:
            self.member.call('POST',route+'/upload?'+urlencode({'path':name}),data,201)
            query = urlencode({'path':name,'preview':'true'})
            record = self.member.call('GET',route+'/file?'+query)
            self.assertEqual((record['mode'],record['path'],record['size']), (mode,name,len(data)))
            self.admin.call('GET',route+'/file?'+query,expect=404)
            self.stranger.call('GET',route+'/file?'+query,expect=404)
            if mode=='text':
                old = self.member.call('GET',route+'/file?'+urlencode({'path':name}))
                self.assertEqual((record['content'],record['etag']), (old['content'],old['etag']))
                self.assertEqual(record['content'].encode(),data)
            elif mode=='image':
                self.assertEqual((record['width'],record['height'],record['mime']), (1,1,'image/png'))
                self.assertEqual(base64.b64decode(record['base64']),png)
            else:
                self.assertFalse({'content','base64'} & record.keys())
            if name=='metrics.log':
                location = self.app.state.core.project_dir('member_one',project) / name
                with location.open('ab') as f:
                    f.write(b'updated')
                self.member.call('DELETE',route+'/file?'+urlencode({'path':name,'etag':record['revision']}),expect=409)
                updated = self.member.call('GET',route+'/file?'+query)
                self.admin.call('DELETE',route+'/file?'+urlencode({'path':name,'etag':updated['revision']}),expect=404)
                self.member.call('DELETE',route+'/file?'+urlencode({'path':name,'etag':updated['revision']}),expect=204)
                self.member.call('GET',route+'/file?'+query,expect=404)

    def test_save_text_larger_than_generic_body_limit(self):
        route = '/api/projects/'+self.project+'/file'
        name = 'large-text.txt'
        content = 'a'*(16*1024**2)+'结束'
        initial = self.member.call('PUT',route,{'path':name,'content':content})
        self.assertEqual(initial['size'],len(content.encode()))
        update = json.dumps({'path':name,'content':content+'!', 'etag':initial['etag']}).encode()
        # Send the next complete edit without a Content-Length to exercise the ASGI byte counter.
        req = Request(self.base+route)
        self.member.jar.add_cookie_header(req)
        conn = http.client.HTTPConnection(req.host,timeout=45)
        try:
            conn.request('PUT',route,body=(update[i:i+262144] for i in range(0,len(update),262144)),
                         headers={'X-LabCompute':'1','Content-Type':'application/json','Cookie':req.get_header('Cookie')},
                         encode_chunked=True)
            response = conn.getresponse()
            self.assertEqual(response.status,200,response.read(500))
        finally:
            conn.close()
        saved = self.member.call('GET',route+'?'+urlencode({'path':name,'preview':'true'}))
        self.assertEqual((saved['mode'],saved['content']),('text',content+'!'))
        self.member.call('PUT',route,{'path':name,'content':'stale','etag':initial['etag']},expect=409)
        self.stranger.call('PUT',route,b'malformed',expect=404)
        Client(self.base).call('PUT',route,b'malformed',expect=401)
        self.member.call('POST','/api/projects',expect=413,headers={'Content-Length':str(len(update))})

    def test_upload_limit_is_optional(self):
        route='/api/projects/'+self.project+'/upload?path='
        core=self.app.state.core
        self.assertEqual(core.upload_limit,0)
        data=b'hello'
        with patch.object(core,'upload_limit',len(data)-1):
            self.member.call('POST',route+'limited.dat',data,413)
        self.member.call('POST',route+'limited.dat',data,201)

    def test_storage_full_and_unavailable_compute(self):
        filename,raw=make_wheel('space_probe')
        from collections import namedtuple
        Usage=namedtuple('Usage','total used free')
        with patch('labcompute.assets_api.shutil.disk_usage',return_value=Usage(100,100,0)):
            self.admin.call('POST','/api/packages/upload?'+urlencode({'scope':'shared','filename':filename}),raw,507)
        self.assertFalse(any(x['filename']==filename for x in self.admin.call('GET','/api/packages')['packages']))
        # The local API must never run member scripts as its authenticated service identity.
        self.member.call('POST','/api/projects/'+self.project+'/jobs',{'script':'train.py'},503)

    def test_project_inventory_and_interpreter_switch(self):
        import sys
        from fastapi import HTTPException
        project = self.member.call('POST','/api/projects',{'name':'Interpreter inventory'},201)
        url = '/api/projects/' + project['id'] + '/environment'
        other = self.member.call('POST','/api/projects',{'name':'Another environment'},201)
        for client in (self.admin, self.stranger):
            client.call('GET', url, expect=404)
        initial = self.member.call('GET', url)
        self.assertEqual(initial['base_status'], 'ready')
        self.assertEqual(initial['python'], '.'.join(map(str,sys.version_info[:3])))
        wheel, raw = make_wheel('inventory_dep')
        self.admin.call('POST','/api/packages/upload?'+urlencode({'scope':'shared','filename':wheel}),raw,201)
        wheel, raw = make_wheel('inventory_main',requires='inventory-dep==1.0')
        uploaded = self.member.call('POST','/api/packages/upload?'+urlencode({
            'scope':'project','project_id':project['id'],'filename':wheel}),raw,201)
        self.assertTrue(uploaded['applied'])
        rows = {item['name']:item for item in self.member.call('GET', url)['packages']}
        self.assertEqual(rows['inventory-dep']['source'], 'dependency')
        self.assertEqual(rows['inventory-main']['source'], 'selected')
        self.assertNotIn('inventory-main', [p['name'] for p in
                         self.member.call('GET','/api/projects/'+other['id']+'/environment')['packages']])
        previous = dict(previous_id='default',previous_fingerprint=project['runtime_fingerprint'])
        with tempfile.TemporaryDirectory() as root:
            config = Path(root) / 'site.json'
            image = Path(root) / 'test.sif'
            image.touch()
            cfg = {'runtimes':{'research':{'python':'3.12','image':str(image),
                              'build_image':'registry.example/test@sha256:'+'3'*64}}}
            config.write_text(json.dumps(cfg),encoding='utf8')
            with patch.dict(os.environ, LABCOMPUTE_COMPUTE_CONFIG=str(config)):
                switch = dict(runtime_id='research', **previous)
                self.stranger.call('PUT', url+'/runtime', switch, 404)
                with patch('labcompute.assets.build_environment',side_effect=HTTPException(422,'Incompatible wheel')):
                    self.member.call('PUT',url+'/runtime',switch,422)
                self.assertEqual(self.member.call('GET',url)['runtime_id'], 'default')
                self.member.call('DELETE','/api/projects/'+project['id']+'/packages/'+uploaded['package']['id'])
                changed = self.member.call('PUT',url+'/runtime',switch)
                self.assertEqual(changed['runtime_id'], 'research')
                self.member.call('PUT',url+'/runtime',switch,409)
                view = self.member.call('GET',url)
                self.assertEqual((view['base_status'],view['python']), ('unavailable',None))
                self.assertFalse(view['packages'])  # Never leak the portal interpreter as the named SIF's inventory.
                restored = self.member.call('PUT',url+'/runtime',dict(runtime_id='default',
                         previous_id='research',previous_fingerprint=changed['runtime_fingerprint']))
                self.assertEqual(restored['runtime_id'], 'default')

    def test_project_inventory_overrides_a_base_package(self):
        project = self.member.call('POST','/api/projects',{'name':'Base package override'},201)
        second = self.stranger.call('POST','/api/projects',{'name':'Isolated base package'},201)
        url = '/api/projects/' + project['id']
        base = {'python':'3.11','packages':[{'name':'Pkg_Example','version':'0.9'}],
                'torch_build':{'status':'unknown','version':None,'cuda':None}}
        with patch('labcompute.project_environment._base_packages',return_value=base):
            filename, data = make_wheel('pkg_example','2.0')
            pkg = self.member.call('POST','/api/packages/upload?'+urlencode({
                'scope':'project','project_id':project['id'],'filename':filename}),data,201)
            self.assertTrue(pkg['applied'])
            current = self.member.call('GET',url+'/environment')
            self.assertEqual(current['packages'],[{'name':'pkg-example','version':'2.0','source':'selected'}])
            other = self.stranger.call('GET','/api/projects/'+second['id']+'/environment')
            self.assertEqual(other['packages'],[{'name':'Pkg_Example','version':'0.9','source':'base'}])
            self.member.call('DELETE',url+'/packages/'+pkg['package']['id'])
            self.assertEqual(self.member.call('GET',url+'/environment')['packages'],other['packages'])

    def test_new_package_and_shared_environment(self):
        filename,data=make_wheel()
        route='/api/packages/upload?'+urlencode({'scope':'shared','filename':filename})
        self.member.call('POST',route,data,403)
        pkg=self.admin.call('POST',route,data,201)['package']
        self.assertEqual(self.member.call('GET','/api/packages/'+pkg['id']+'/download'),data)
        env=self.member.call('POST','/api/projects/'+self.project+'/packages',{'package_id':pkg['id']})
        self.assertEqual(env['env'],{'lc-demo':'1.0'})
        self.stranger.call('POST','/api/projects/'+self.other+'/packages',{'package_id':pkg['id']})
        left=runtime_paths(self.app.state.core,'member_one',self.project)
        right=runtime_paths(self.app.state.core,'member_two',self.other)
        self.assertEqual(left,right)
        self.assertEqual((Path(left[0])/'lc_demo'/'__init__.py').read_text(),'FLAG = 42\n')
        name,archive=make_wheel('lc_addon','2.0',requires='lc-demo==1.0')
        result=self.member.call('POST','/api/packages/upload?'+urlencode({'scope':'project','project_id':self.project,'filename':name}),archive,201)
        self.assertTrue(result['applied'],result.get('preparation_error'))
        new=runtime_paths(self.app.state.core,'member_one',self.project)
        self.assertNotEqual(new,right)
        self.assertTrue((Path(new[0])/'lc_addon').is_dir())
        self.admin.call('GET','/api/packages/'+result['package']['id']+'/download',expect=404)
        self.assertFalse((Path(right[0])/'lc_addon').exists())
        self.member.call('DELETE','/api/projects/'+self.project+'/packages/'+result['package']['id'])
        self.assertEqual(runtime_paths(self.app.state.core,'member_one',self.project),right)
        self.member.call('DELETE','/api/projects/'+self.project+'/packages/'+pkg['id'])
        self.assertEqual(runtime_paths(self.app.state.core,'member_one',self.project),[])

    def test_portal_and_queue_can_upgrade_a_retained_environment_together(self):
        from labcompute.assets import init_assets
        from labcompute.core import Core

        with tempfile.TemporaryDirectory() as root:
            core = Core(root)
            core.bootstrap_owner('researcher', secrets.token_urlsafe(24))
            project = core.create_project('researcher', name='Old environment')['id']
            cached = core.libraries / 'shared' / 'old-cache'
            cached.mkdir(parents=True)
            with core.transaction() as db:
                db.execute('CREATE TABLE resolved_environments(project_id TEXT PRIMARY KEY, directory TEXT, public INTEGER)')
                db.execute('INSERT INTO resolved_environments VALUES(?,?,?)', (project, cached.name, 1))
            start = threading.Barrier(2)
            def initialize():
                start.wait(timeout=10)
                init_assets(core)
            with ThreadPoolExecutor(max_workers=2) as pool:
                futures = [pool.submit(initialize) for _ in range(2)]
                for result in futures:
                    result.result(timeout=15)
            self.assertEqual(runtime_paths(core, 'researcher', project), [str(cached)])

    def test_immutable_runtime_reaches_dependency_builder_and_blocks_drift(self):
        from fastapi import HTTPException

        with tempfile.TemporaryDirectory() as directory:
            site = Path(directory)
            sif = site / 'release.sif'
            sif.write_bytes(b'site runtime registry fixture')
            builder = 'registry.example/lab/python@sha256:'+'e'*64
            profile = {'python': '3.12', 'image': str(sif), 'build_image': builder}
            config = site / 'compute-runtime.json'
            def publish(version):
                config.write_text(json.dumps({'runtimes': {'research': {**profile, 'python': version}}}),
                                  encoding='utf-8')
            publish('3.12')
            with patch.dict(os.environ, {'LABCOMPUTE_COMPUTE_CONFIG': str(config)}):
                project = self.member.call('POST', '/api/projects',
                                           {'name': 'Interpreter dependency contract', 'runtime_id': 'research'}, 201)
                filename, raw = make_wheel('lc_profile_probe')
                item = self.admin.call('POST', '/api/packages/upload?'+urlencode({'scope':'shared','filename':filename}),
                                       raw, 201)['package']
                endpoint = '/api/projects/'+project['id']+'/packages'
                with patch('labcompute.assets.build_environment', side_effect=HTTPException(503, 'Test worker offline')) as build:
                    self.member.call('POST', endpoint, {'package_id': item['id']}, 503)
                    self.assertEqual(build.call_args.kwargs['build_image'], builder)
                    self.assertEqual(build.call_args.kwargs['expected_python'], '3.12')
                    self.assertEqual(build.call_args.kwargs['runtime_key'], project['runtime_fingerprint'])
                    publish('3.13')
                    self.member.call('POST', endpoint, {'package_id': item['id']}, 409)
                    self.assertEqual(build.call_count, 1)
                self.assertEqual(runtime_paths(self.app.state.core, 'member_one', project['id']), [])

    def test_private_archive_remains_available_after_build_capacity_error(self):
        from fastapi import HTTPException

        filename, raw = make_wheel('retained_wheel')
        query = urlencode({'scope': 'project', 'filename': filename, 'project_id': self.project})
        with patch('labcompute.assets.build_environment', side_effect=HTTPException(507, 'Build cache is full.')):
            item = self.member.call('POST', '/api/packages/upload?' + query, raw, 201)
        self.assertFalse(item['applied'])
        self.assertEqual(item['preparation_error'], 'Build cache is full.')
        archive = '/api/packages/' + item['package']['id'] + '/download'
        self.assertEqual(self.member.call('GET', archive), raw)
        self.stranger.call('GET', archive, expect=404)

    def test_archive_import_response_body_and_failure(self):
        name,raw=make_wheel('new_url_pkg')
        reply=type('Reply',(io.BytesIO,),{'status':200,'getheader':lambda self,k,default=None:default})(raw)
        with patch('labcompute.downloads.public_addresses',return_value=['93.184.216.34']),patch('labcompute.downloads.VerifiedHTTPS') as HTTPS:
            HTTPS.return_value.getresponse.return_value=reply
            item=self.admin.call('POST','/api/packages/import',{'url':'https://test.example/'+name,'scope':'shared'},201)['package']
        self.assertEqual(item['source'],'url')
        self.assertEqual(self.admin.call('GET','/api/packages/'+item['id']+'/download'),raw)
        self.admin.call('POST','/api/packages/import',{'url':'https://127.0.0.1/'+name,'scope':'shared'},400)

    def test_interrupted_import_preserves_selection_and_can_retry_same_url(self):
        project = self.member.call('POST', '/api/projects', {'name': 'Download recovery'}, 201)['id']
        old_name, old_raw = make_wheel('transfer_fixture', '1.0')
        filename, raw = make_wheel('transfer_fixture', '2.0')
        origin, mirror = 'origin.example', 'mirror.example'
        route = '/api/packages/import'
        source = 'https://' + origin + '/' + filename
        query = urlencode({'scope': 'project', 'project_id': project, 'filename': old_name})
        request = {'scope': 'project', 'project_id': project, 'url': source}
        library = '/api/packages?project_id=' + project
        project_url = '/api/projects/' + project
        store = self.app.state.core
        files, temp = storage(store) / 'files', storage(store) / 'tmp'

        def reply(*pieces, status=200, headers=None):
            # Exercise the real HTTP/1.1 header and length handling without opening an upstream socket.
            head = [f'HTTP/1.1 {status} Fixture', *(f'{k}: {v}' for k,v in (headers or {}).items()), '', '']
            stream = Mock(wraps=io.BytesIO('\r\n'.join(head).encode('ascii')))
            stream.read1.side_effect = [*pieces, b'']
            transport = Mock()
            transport.makefile.return_value = stream
            response = http.client.HTTPResponse(transport)
            response.begin()
            return response, stream

        def prepare(root, envroot, chosen, accessible, *, live, build_image, runtime_key, expected_python):
            # Transfer and selection are real. This test never installs the fixture wheel.
            key = hashlib.sha256(chosen[0]['digest'].encode()).hexdigest()
            (envroot / key).mkdir()
            return key

        with patch('labcompute.assets.build_environment', side_effect=prepare) as builder:
            old = self.member.call('POST', '/api/packages/upload?' + query, old_raw, 201)
            self.assertTrue(old['applied'])
            before = self.member.call('GET', library)
            before_env = self.member.call('GET', project_url)['env']
            before_files = set(files.iterdir())
            self.assertEqual(before['selected'], [old['package']['id']])
            self.assertEqual(before_env, {'transfer-fixture': '1.0'})
            self.assertEqual(list(temp.iterdir()), [])

            first = raw[:len(raw)//2]
            limit = len(raw)
            cases = [
                ('connection lost', reply(first, ConnectionResetError()), 502, 2),
                ('short response', reply(first, headers={'Content-Length': str(limit)}), 502, 2),
                ('oversized header', reply(headers={'Content-Length': str(limit+1)}), 413, 0),
                ('oversized stream', reply(first, raw[len(first):] + b'!'), 413, 2),
                ('unapproved redirect', reply(status=302, headers={'Location':'https://another.example/'+filename}), 400, 0),
            ]
            addresses = {origin: ['93.184.216.34'], mirror: ['1.1.1.1']}
            settings = {'LABCOMPUTE_DOWNLOAD_HOSTS': origin + ',' + mirror, 'LABCOMPUTE_MAX_PACKAGE_BYTES': str(limit)}
            with patch.dict(os.environ, settings), patch('labcompute.downloads.public_addresses', side_effect=addresses.__getitem__) as resolve:
                for description, (upstream, stream), status, reads in cases:
                    with self.subTest(description=description), patch('labcompute.downloads.VerifiedHTTPS') as https:
                        resolve.reset_mock()
                        https.return_value.getresponse.return_value = upstream
                        self.member.call('POST', route, request, status)
                        self.assertEqual(stream.read1.call_count, reads)
                        resolve.assert_called_once_with(origin)
                        https.assert_called_once()
                        https.return_value.close.assert_called_once()
                        self.assertEqual(self.member.call('GET', library), before)
                        self.assertEqual(self.member.call('GET', project_url)['env'], before_env)
                        self.assertEqual(set(files.iterdir()), before_files)
                        self.assertEqual(list(temp.iterdir()), [])
                        self.assertEqual(builder.call_count, 1)

                resolve.reset_mock()
                redirect, _ = reply(status=307, headers={'Location':'https://' + mirror + '/' + filename})
                complete, _ = reply(first, raw[len(first):], headers={'Content-Length':str(len(raw))})
                with patch('labcompute.downloads.VerifiedHTTPS') as https:
                    first_conn, final_conn = Mock(), Mock()
                    first_conn.getresponse.return_value = redirect
                    final_conn.getresponse.return_value = complete
                    https.side_effect = [first_conn, final_conn]
                    retried = self.member.call('POST', route, request, 201)
                    self.assertEqual(resolve.call_args_list, [call(origin), call(mirror)])
                    self.assertEqual([c.args[:2] for c in https.call_args_list], [(origin,addresses[origin][0]),(mirror,addresses[mirror][0])])
                    for connection in (first_conn, final_conn):
                        connection.connect.assert_called_once()
                        connection.close.assert_called_once()
            self.assertTrue(retried['applied'])
            item = retried['package']
            self.assertEqual(item['source'], 'url')
            self.assertEqual(self.member.call('GET', '/api/packages/' + item['id'] + '/download'), raw)
            self.assertEqual(self.member.call('GET', library)['selected'], [item['id']])
            self.assertEqual(self.member.call('GET', project_url)['env'], {'transfer-fixture':'2.0'})
            self.assertEqual(set(files.iterdir()) - before_files, {files / item['id']})
            self.assertEqual(list(temp.iterdir()), [])
            self.assertEqual(builder.call_count, 2)


if __name__=='__main__':
    unittest.main()
