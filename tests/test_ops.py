import json
import os
import secrets
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

from fastapi import HTTPException
from labcompute.ops import Portainer,managed,node_info,templates


class FakePortainer(BaseHTTPRequestHandler):
    def log_message(self,*args):
        pass

    def dispatch(self):
        server=self.server
        if self.headers.get('X-API-Key')!=server.test_key:
            self.send_error(403)
            return
        server.paths.append((self.command,self.path))
        allowed={'org.labcompute.managed':'1','org.labcompute.role':'platform'}
        if self.path.startswith('/api/endpoints/7/docker/containers/json?'):
            obj=[{'Id':'a'*64,'Image':'managed','Names':['/analysis'],'State':'running','Labels':allowed},
                 {'Id':'b'*64,'Image':'other','Labels':{}}]
        elif self.path.endswith('/json'):
            obj={'Config':{'Labels':allowed if 'a'*64 in self.path else {}}}
        else:
            obj={}
        body=json.dumps(obj).encode()
        self.send_response(200)
        self.send_header('Content-Type','application/json')
        self.send_header('Content-Length',str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    do_GET=do_POST=dispatch


class TestOps(unittest.TestCase):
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
