"""Run inside a disposable systemd user unit with the SSH notebook runtime configured."""
import argparse
import http.client
import json
import os
import secrets
import socket
import subprocess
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
        core.bootstrap_owner('qaowner', secrets.token_urlsafe(24))
        for member in ('tester', 'other'):
            password = secrets.token_urlsafe(24)
            core.create_account('qaowner', member, member.title(), password)
            core.change_password(member, password, secrets.token_urlsafe(24))
        other_project = core.create_project('other', name='Private project B')
        marker_b = Path(other_project['path'])/'private-marker'
        marker_b.write_text('private B')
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
            assert service.status('tester', pid)['time_minutes'] == 0 and conn['expires_in'] is None
            limit = subprocess.check_output(['systemctl', '--user', 'show', service.sessions[pid]['unit'],
                                             '--property=RuntimeMaxUSec', '--value'], text=True)
            assert limit.strip() == 'infinity', limit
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
            client.request('GET', '/static/terminal/index.html', headers=headers)
            page = client.getresponse()
            assert page.status == 200 and b'xterm.js' in page.read()
            client.request('POST', '/api/terminals', body='{}', headers=headers)
            response = client.getresponse()
            assert response.status == 200, response.status
            terminal = json.load(response)['name']
            wire = socket.socket(socket.AF_UNIX)
            wire.connect(conn['socket'])
            channel = create_connection('ws://localhost/terminals/websocket/' + terminal, socket=wire,
                                        header=['Authorization: ' + headers['Authorization']], timeout=100, suppress_origin=True)
            # The PTY is the same one opened by the desktop terminal window.
            # An editable install follows the same project venv as an index install.
            source = Path(project['path'])/'qa-source'
            source.mkdir()
            (source/'setup.py').write_text("from setuptools import setup\nsetup(name='labcompute-qa-editable', version='1', py_modules=['lc_qa_editable'])")
            (source/'lc_qa_editable.py').write_text("answer = 42")
            command = ("pwd > /workspace/terminal-cwd; "
                       "test ! -e " + str(marker_b) + " && "
                       "git init -q qa-source && git -C qa-source add . && "
                       "git -C qa-source -c user.name=QA -c user.email=qa@localhost commit -qm fixture && "
                       "git clone -q qa-source qa-clone && python -m pip install --editable ./qa-clone && ") + (
                       "test ! -e " + str(private) + " && ! touch /usr/bin/lc-write-check 2>/dev/null && "
                       "pip install --no-input --retries 1 --timeout 12 --disable-pip-version-check six==1.17.0 && "
                       "python -c \"import six;assert six.__file__.startswith('/workspace/');print('PKG'+'-OK')\"")
            channel.send(json.dumps(['stdin', command + '\n']))
            transcript = ''
            while 'PKG-OK' not in transcript:
                event = json.loads(channel.recv())
                if event[0] == 'stdout':
                    transcript += event[1]
                    if 'ERROR:' in transcript or 'Traceback (most recent' in transcript:
                        raise RuntimeError(transcript[-1800:])
            channel.close()
            assert (Path(project['path']) / 'terminal-cwd').read_text().strip() == '/workspace'
            print('PASS terminal PTY, PyPI install to project and host write denial', flush=True)
            script = Path(project['path']) / 'test run.py'
            script.write_text("import os,sys,six,lc_qa_editable\nassert lc_qa_editable.answer == 42\nprint(1, os.getcwd(), six.__file__, flush=True)\nsys.exit(7)")
            run_url = '/labcompute/run/' + str(uuid.uuid4())
            client.request('POST', run_url, body=json.dumps({'path':script.name}), headers=headers)
            response = client.getresponse()
            assert response.status == 200, response.status
            run = json.load(response)
            for _ in range(50):
                if run['exit_code'] is not None:
                    break
                time.sleep(.1)
                client.request('GET', run_url, headers=headers)
                run = json.load(client.getresponse())
            assert run['exit_code'] == 7 and '1 /workspace /workspace/' in run['output'], run
            assert run['python'].startswith('/workspace/.labcompute-envs/')
            print('PASS direct script process, selected Python, terminal package, output and exit code', flush=True)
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
            code = ("import json,os,sys,pathlib,six\nassert six.__file__.startswith('/workspace/')\n"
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
            assert marker_b.read_text() == 'private B'
            assert not (Path(other_project['path'])/'.labcompute-envs').exists()
            import importlib.util
            assert importlib.util.find_spec('lc_qa_editable') is None
            print('PASS ordinary member, editable Git source, unchanged project B and portal Python',flush=True)
            service.stop('tester', pid)
            service.start('tester', pid, dict(cpus=1,memory_mb=2048,time_minutes=5,gpus=0,gpu_uuid=None))
            for _ in range(100):
                if service.status('tester',pid)['state']=='RUNNING':
                    break
                time.sleep(.25)
            restarted=service.connection('tester',pid)
            http=UnixHTTP(restarted['socket'])
            auth={'Authorization':'token '+restarted['token'],'Content-Type':'application/json'}
            http.request('POST','/api/terminals',body='{}',headers=auth)
            res=http.getresponse()
            assert res.status==200
            term=json.load(res)['name']
            wire=socket.socket(socket.AF_UNIX)
            wire.connect(restarted['socket'])
            ws=create_connection('ws://localhost/terminals/websocket/'+term,socket=wire,
                                 header=['Authorization: '+auth['Authorization']],suppress_origin=True,timeout=20)
            ws.send(json.dumps(['stdin',"python -c \"import six; print('REOPEN'+six.__version__)\"\n"]))
            output_text=''
            while 'REOPEN1.17.0' not in output_text:
                event=json.loads(ws.recv())
                if event[0]=='stdout':
                    output_text+=event[1]
            ws.close()
            http.close()
            print('PASS persisted dependency in a new session', flush=True)
            print('PASS live kernel, project save, isolated files, CPU affinity, selected GPU nodes:', output['gpus'], flush=True)
        finally:
            service.stop('tester', pid)
        assert not Path(conn['socket']).exists()
        print('PASS stopped session removed IDE endpoint', flush=True)


if __name__ == '__main__':
    main()
