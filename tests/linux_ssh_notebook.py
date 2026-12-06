"""Run inside a disposable systemd user unit with the SSH notebook runtime configured."""
import argparse
import http.client
import json
import os
import secrets
import socket
import tempfile
import time
import uuid
from pathlib import Path

from labcompute import assets
from labcompute.core import Core, CoreError
from labcompute.project_environment import installed_runtime
from labcompute.ssh_notebooks import SSHNotebooks


class UnixHTTP(http.client.HTTPConnection):
    def __init__(self, path):
        super().__init__('localhost', timeout=20)
        self.path = path

    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX)
        self.sock.settimeout(20)
        self.sock.connect(self.path)


def main():
    from websocket import create_connection
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--cpu', action='store_true')
    parser.add_argument('--default-python', action='store_true')
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as workspace:
        core = Core(Path(workspace))
        assets.init_assets(core)
        core.bootstrap_owner('tester', secrets.token_urlsafe(24))
        password = secrets.token_urlsafe(24)
        core.create_account('tester', 'other', 'Other', password)
        core.change_password('other', password, secrets.token_urlsafe(24))
        service = SSHNotebooks(core)
        assert service.available
        runtimes = core.runtimes('tester')['runtimes']
        print('Runtime inventory:', [(p['python'], len(installed_runtime(core,p['id'])['packages'])) for p in runtimes], flush=True)
        engine = Path(os.environ['LABCOMPUTE_NOTEBOOK_RUNTIME']) / 'python/bin/python'
        for profile in runtimes:
            if str(engine) in profile['label']:
                observed = installed_runtime(core, profile['id'])['packages']
                assert any(p['name'].lower() == 'ipykernel' for p in observed)
        alternate = runtimes[0] if args.default_python else next((p for p in runtimes if p['id'] != 'default'), runtimes[0])
        project = core.create_project('tester', name='Notebook QA', runtime_id=alternate['id'])
        pid = project['id']
        private = Path(workspace) / 'private' / 'qa-marker'
        private.write_text('private')
        devices = {} if args.cpu else service.gpu_devices()
        try:
            service.start('tester', pid, dict(cpus=1, memory_mb=2048, time_minutes=5, gpus=int(bool(devices)), gpu_uuid=next(iter(devices), None)))
            for _ in range(100):
                if service.status('tester', pid)['state'] == 'RUNNING':
                    break
                if service.status('tester', pid)['state'] == 'STOPPED':
                    raise RuntimeError('Notebook exited before opening its project socket')
                time.sleep(.25)
            conn = service.connection('tester', pid)
            try:
                service.connection('other', pid)
            except CoreError as exc:
                assert exc.status_code == 404
            else:
                raise AssertionError('Cross-account access')
            client = UnixHTTP(conn['socket'])
            headers = {'Authorization': 'token ' + conn['token'], 'Content-Type': 'application/json'}
            client.request('GET', '/api/kernelspecs', headers=headers)
            r = client.getresponse()
            assert r.status == 200, r.status
            assert list(json.load(r)['kernelspecs']) == ['project']
            client.request('POST', '/api/kernels', body='{"name":"project"}', headers=headers)
            r = client.getresponse()
            assert r.status == 201, r.status
            kernel = json.load(r)['id']
            session = uuid.uuid4().hex
            sock = socket.socket(socket.AF_UNIX)
            sock.connect(conn['socket'])
            ws = create_connection('ws://localhost/api/kernels/' + kernel + '/channels?session_id=' + session,
                                   socket=sock, header=['Authorization: ' + headers['Authorization']], timeout=30,
                                   suppress_origin=True)
            code = ("import json,os,sys,pathlib\n"
                    "pathlib.Path('/workspace/qa-result').write_text('42')\n"
                    "print(json.dumps({'value':6*7,'python':sys.executable,'cores':len(os.sched_getaffinity(0)),"
                    "'private':os.path.exists(" + repr(str(private)) + "), 'gpus':len(list(pathlib.Path('/dev').glob('nvidia[0-9]*')))}))")
            if devices:
                code = ("import ctypes\ncu=ctypes.CDLL('libcuda.so.1')\nassert cu.cuInit(0)==0\n"
                        "count=ctypes.c_int()\nassert cu.cuDeviceGetCount(ctypes.byref(count))==0 and count.value==1\n") + code
            msg = uuid.uuid4().hex
            ws.send(json.dumps(dict(header=dict(msg_id=msg,username='tester',session=session,msg_type='execute_request',version='5.3',date='2026-01-01T00:00:00Z'),
                                    parent_header={},metadata={},channel='shell',content=dict(code=code,silent=False,store_history=False,
                                    user_expressions={},allow_stdin=False,stop_on_error=True), buffers=[])))
            while True:
                reply = json.loads(ws.recv())
                if reply.get('parent_header', {}).get('msg_id') == msg:
                    if reply['msg_type'] == 'error':
                        raise RuntimeError(reply['content']['ename'])
                    if reply['msg_type'] == 'stream':
                        output = json.loads(reply['content']['text'])
                        break
            ws.close()
            client.close()
            assert (Path(project['path']) / 'qa-result').read_text() == '42'
            assert output['value'] == 42 and output['cores'] == 1 and not output['private']
            assert output['gpus'] == int(bool(devices))
            print('PASS live kernel, project save, isolated files, CPU affinity, selected GPU nodes:', output['gpus'], flush=True)
        finally:
            service.stop('tester', pid)
        assert not Path(conn['socket']).exists()
        print('PASS stopped session removed IDE endpoint', flush=True)


if __name__ == '__main__':
    main()
