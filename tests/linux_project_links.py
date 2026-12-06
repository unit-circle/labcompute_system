"""Two disposable portal users and private CPU sessions for Windows forwarding QA."""
import json
import secrets
import tempfile
import time
from pathlib import Path

from labcompute import assets
from labcompute.core import Core, CoreError
from labcompute.ssh_notebooks import SSHNotebooks


def main():
    with tempfile.TemporaryDirectory() as folder:
        core=Core(Path(folder))
        assets.init_assets(core)
        core.bootstrap_owner('alice',secrets.token_urlsafe(24))
        password=secrets.token_urlsafe(24)
        core.create_account('alice','bob','Bob',password)
        core.change_password('bob',password,secrets.token_urlsafe(24))
        notebooks=SSHNotebooks(core)
        sessions={}
        try:
            for owner in ('alice','bob'):
                pid=core.create_project(owner,name='Forwarding test')['id']
                sessions[owner]=pid
                notebooks.start(owner,pid,dict(cpus=1,memory_mb=1024,time_minutes=6,gpus=0,gpu_uuid=None))
            connections={}
            for owner,pid in sessions.items():
                for _ in range(120):
                    if notebooks.status(owner,pid)['state']=='RUNNING':
                        break
                    time.sleep(.25)
                connections[owner]=notebooks.connection(owner,pid)
                other='bob' if owner=='alice' else 'alice'
                try:
                    notebooks.connection(other,pid)
                except CoreError as error:
                    assert error.status_code==404
                else:
                    raise AssertionError('Project ownership check failed')
            print('CONNECT '+json.dumps(connections),flush=True)
            input()
        finally:
            for owner,pid in sessions.items():
                notebooks.stop(owner,pid)

if __name__=='__main__':
    main()
