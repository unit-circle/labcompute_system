"""HTTP integration checks use a fresh database, actual loopback transport and independent sessions."""
import base64
import io
import json
import secrets
import socket
import tempfile
import threading
import time
import unittest
import zipfile
from contextlib import closing
from http.cookiejar import CookieJar
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import HTTPCookieProcessor, ProxyHandler, Request, build_opener

import uvicorn

from labcompute.assets import runtime_paths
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


class TestPortal(unittest.TestCase):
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

    def test_gallery_privacy(self):
        png=base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j2X8AAAAASUVORK5CYII=')
        query=urlencode({'scope':'project','project_id':self.project,'filename':'cover.png','label':'My image'})
        image=self.member.call('POST','/api/gallery/upload?'+query,png,201)
        self.assertEqual(self.member.call('GET',image['url']),png)
        self.admin.call('GET',image['url'],expect=404)
        self.stranger.call('GET',image['url'],expect=404)
        self.member.call('PATCH','/api/projects/'+self.project,{'cover':{'image_id':image['id']}})
        self.member.call('DELETE','/api/gallery/'+image['id'],expect=409)

    def test_storage_full_and_unavailable_compute(self):
        filename,raw=make_wheel('space_probe')
        from collections import namedtuple
        Usage=namedtuple('Usage','total used free')
        with patch('labcompute.assets_api.shutil.disk_usage',return_value=Usage(100,100,0)):
            self.admin.call('POST','/api/packages/upload?'+urlencode({'scope':'shared','filename':filename}),raw,507)
        self.assertFalse(any(x['filename']==filename for x in self.admin.call('GET','/api/packages')['packages']))
        # The local API must never run member scripts as its authenticated service identity.
        self.member.call('POST','/api/projects/'+self.project+'/jobs',{'script':'train.py'},503)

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


if __name__=='__main__':
    unittest.main()
