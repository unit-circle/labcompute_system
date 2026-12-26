"""Single-node SSH notebooks with isolated project and member mounts."""
import json
import os
import re
import secrets
import select
import shutil
import socket
import socketserver
import stat
import subprocess
import sys
import tempfile
import threading
import time
import uuid
from pathlib import Path

from fastapi import HTTPException

from .memory_policy import automatic_memory
from .notebook_cpu import notebook_topology, select_session_cpus, session_cpu_limits
from . import assets
from .runtimes import resolve_runtime


def _member_mounts(core, owner):
    # Core selects private, online directories by account instance. Bind each
    # leaf independently, outside /workspace where project code controls links.
    mounts = []
    for drive, leaf in core.member_drive_paths(owner).items():
        # The arguments pass through systemd-run before bubblewrap sees them.
        if (not re.fullmatch(r'[a-z][a-z0-9_-]{0,31}', drive)
                or not leaf.is_absolute() or leaf.parent == leaf
                or re.search(r'[$%\x00-\x1f]', str(leaf))
                or not leaf.is_dir() or leaf.resolve() != leaf):
            raise HTTPException(503, 'Invalid private notebook drive')
        mounts.extend(['--bind', str(leaf), '/drives/' + drive])
    return mounts


if sys.platform == "linux":
    class Relay(socketserver.ThreadingUnixStreamServer):
        daemon_threads = True
        request_queue_size = 32


class Bridge(socketserver.BaseRequestHandler):
    def handle(self):
        # Pin a socket inode in the session directory. Never resolve a notebook-created symlink.
        try:
            fd = os.open(self.server.backend, os.O_PATH | os.O_NOFOLLOW)
            try:
                if not stat.S_ISSOCK(os.fstat(fd).st_mode):
                    return
                with socket.socket(socket.AF_UNIX) as upstream:
                    upstream.connect('/proc/self/fd/' + str(fd))
                    peers = {upstream: self.request, self.request: upstream}
                    while True:
                        for source in select.select(list(peers), [], [], 60)[0]:
                            data = source.recv(65536)
                            if not data:
                                return
                            peers[source].sendall(data)
            finally:
                os.close(fd)
        except OSError:
            return


class SSHNotebooks:
    def __init__(self, core):
        self.core = core
        self.sessions = {}
        self.failures = {}
        self.lock = threading.RLock()
        root = os.getenv('LABCOMPUTE_NOTEBOOK_RUNTIME')
        self.root = Path(root) if root else None
        self.parent = os.getenv('LABCOMPUTE_NOTEBOOK_UNIT', '')
        self.available = bool(sys.platform == 'linux' and not core.fs_helper and self.root and self.root.is_absolute()
                              and re.fullmatch(r'[\w@.-]+\.service', self.parent)
                              and (self.root / 'python/bin/jupyter-lab').is_file()
                              and (self.root / 'tools/usr/bin/bwrap').is_file())

    def status(self, owner, project):
        self.core.project(owner, project)
        cpu_limits = session_cpu_limits(notebook_topology()) if self.available else {'physical': None, 'logical': None}
        with self.lock:
            s = self.sessions.get(project)
            if s and s['process'].poll() is not None:
                self._close(project)
                s = None
            if not s:
                return {'state': 'STOPPED', 'available': self.available, 'transport': 'ssh', 'reason': self.failures.get(project),
                        'cpu_limits': cpu_limits}
            return dict(s['public'], state='RUNNING' if s['relay'].backend.is_socket() else 'PENDING',
                        available=True, transport='ssh', memory_bytes=self.memory_usage(s), cpu_limits=cpu_limits)

    @staticmethod
    def gpu_devices():
        smi = '/usr/bin/nvidia-smi'
        if not Path(smi).is_file():
            return {}
        try:
            result = subprocess.check_output([smi, '--query-gpu=uuid,pci.bus_id', '--format=csv,noheader,nounits'],
                                             text=True, timeout=4)
            devices = {}
            for row in result.splitlines():
                uid, bus = [v.strip() for v in row.split(',')]
                if not re.fullmatch(r'GPU-[a-fA-F0-9-]+', uid):
                    continue
                bus = bus.lower()[-12:]
                if not re.fullmatch(r'[0-9a-f]{4}:[0-9a-f]{2}:[0-9a-f]{2}\.[0-7]', bus):
                    continue
                info = Path('/proc/driver/nvidia/gpus') / bus / 'information'
                minor = re.search(r'^Device Minor:\s*(\d+)$', info.read_text(), re.M)
                if minor and Path('/dev/nvidia' + minor[1]).is_char_device():
                    devices[uid] = ('/dev/nvidia' + minor[1], str(info.parent))
            return devices
        except (ValueError, OSError, subprocess.SubprocessError):
            return {}

    def start(self, owner, project, values):
        with self.lock:
            info = self.core.project(owner, project)
            current = self.status(owner, project)
            if current['state'] != 'STOPPED':
                return current
            if sum(s['owner'] == owner and s['process'].poll() is None for s in self.sessions.values()) >= 4:
                raise HTTPException(409, 'Account notebook limit reached')
            count, memory = values['cpus'], values['memory_mb']
            if values.get('memory_mode') == 'auto':
                reserved = sum(s['public']['memory_mb'] for s in self.sessions.values() if s['process'].poll() is None)
                memory = automatic_memory(count, values.get('gpus', 0), reserved,
                                          min(262144, int(os.getenv('LABCOMPUTE_MAX_MEMORY_MB', 262144))))
            if memory > 262144:
                raise HTTPException(422, 'SSH notebooks allow up to 256 GiB of memory')
            used = {core for s in self.sessions.values() if s['process'].poll() is None for core in s['cores']}
            topology = notebook_topology()
            try:
                cores = select_session_cpus(topology, count, used)
            except ValueError:
                limit = session_cpu_limits(topology)['logical']
                raise HTTPException(422, f'This node supports up to {limit} logical CPUs per notebook') from None
            gpu_count = values.get('gpus', 0)
            target = values.get('gpu_uuid')
            available = self.gpu_devices() if gpu_count else {}
            for s in self.sessions.values():
                if s['process'].poll() is None:
                    for device in s['devices']:
                        available.pop(device, None)
            if target and (gpu_count != 1 or target not in available) or gpu_count > len(available):
                raise HTTPException(409, 'Requested notebook GPU is unavailable')
            devices = [target] if target else list(available)[:gpu_count]
            runtime = resolve_runtime(info['runtime_id'])
            if runtime['image'] or info['runtime_fingerprint'] and info['runtime_fingerprint'] != runtime['fingerprint']:
                raise HTTPException(409, 'Select an installed server interpreter for this SSH notebook')
            executable = Path(runtime.get('executable') or sys.executable)
            overlays = assets.runtime_paths(self.core, owner, project, expected_runtime={
                'runtime_id': runtime['id'], 'runtime_fingerprint': runtime['fingerprint']})
            drive_mounts = _member_mounts(self.core, info['owner'])
            base = Path('/run/user') / str(os.getuid())
            ident = uuid.uuid4().hex
            socket_root = base
            if os.getenv('LABCOMPUTE_NOTEBOOK_GROUP_SOCKET') == '1':
                socket_root = Path('/run/labcompute-ide')
                try:
                    directory = socket_root.lstat()
                except OSError:
                    raise HTTPException(503, 'Notebook tunnel group directory is missing') from None
                if (not stat.S_ISDIR(directory.st_mode) or directory.st_uid != os.getuid()
                        or stat.S_IMODE(directory.st_mode) != 0o2710):
                    raise HTTPException(503, 'Notebook tunnel group directory has incorrect permissions')
            sock = socket_root / ('lc-ide-' + ident + '.sock')
            folder = Path(tempfile.mkdtemp(prefix='lc-nb-', dir=base))
            unit = 'lc-notebook-' + ident + '.service'
            process = relay = registry = None
            try:
                server_env = self.root / 'python'
                kernel_path = str(executable)
                (folder / 'passwd').write_text(f'project:x:{os.getuid()}:{os.getgid()}:Project:/workspace:/bin/sh\n')
                (folder / 'group').write_text(f'project:x:{os.getgid()}:\n')
                (folder / 'hosts').write_text('127.0.0.1 localhost\n::1 localhost\n')
                transport = folder / 'transport'
                transport.mkdir(mode=0o700)
                self.failures.pop(project, None)
                cmd = ['systemd-run', '--user', '--pipe', '--wait', '--collect', '--quiet', '--unit=' + unit,
                       '-p', 'BindsTo=' + self.parent, '-p', 'After=' + self.parent,
                       '-p', 'CPUAffinity=' + ' '.join(map(str, cores)),
                       '-p', 'MemoryMax=' + str(memory) + 'M', '-p', 'MemorySwapMax=0', '-p', 'TasksMax=512',
                       '-p', 'RuntimeMaxSec=infinity', '-p', 'NoNewPrivileges=yes',
                       sys.executable, '-I', str(Path(__file__).with_name('notebook_kernel.py')), '--check-unit',
                       str(memory * 1024**2), str(folder / 'cgroup'), str(self.root / 'tools/usr/bin/bwrap'), '--unshare-all', '--new-session', '--die-with-parent',
                       '--cap-drop', 'ALL', '--clearenv', '--setenv', 'PATH', '/engine/bin:/usr/bin:/bin',
                       '--setenv', 'LANG', 'C.UTF-8', '--setenv', 'USER', 'project', '--setenv', 'LOGNAME', 'project', '--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp',
                       '--ro-bind', '/usr/bin', '/usr/bin', '--ro-bind', '/usr/lib', '/usr/lib',
                       '--ro-bind', '/usr/share', '/usr/share', '--symlink', 'usr/bin', '/bin', '--symlink', 'usr/lib', '/lib']
                from .gpu_software import checked_toolkit
                toolkit = checked_toolkit(info.get('cuda_toolkit'))
                if toolkit:
                    cmd += ['--ro-bind', toolkit, '/opt/cuda', '--setenv', 'CUDA_HOME', '/opt/cuda',
                            '--setenv', 'LD_LIBRARY_PATH', '/opt/cuda/lib64']
                for name in ('passwd', 'group', 'hosts'):
                    cmd += ['--ro-bind', str(folder / name), '/etc/' + name]
                if Path('/usr/lib64').exists():
                    cmd += ['--ro-bind', '/usr/lib64', '/usr/lib64', '--symlink', 'usr/lib64', '/lib64']
                if Path('/etc/ld.so.cache').is_file():
                    cmd += ['--ro-bind', '/etc/ld.so.cache', '/etc/ld.so.cache']
                # Expose the chosen prefix, never its parent home or the portal's data root.
                if not str(executable).startswith('/usr/bin/'):
                    prefix = executable.parent.parent
                    if prefix in {Path('/'), Path('/usr'), Path.home()}:
                        raise HTTPException(409, 'Use a dedicated interpreter prefix')
                    if str(executable).startswith('/usr/local/bin/'):
                        cmd += ['--ro-bind', '/usr/local/bin', '/usr/local/bin', '--ro-bind', '/usr/local/lib', '/usr/local/lib']
                    else:
                        cmd += ['--ro-bind', str(prefix), '/interpreter']
                        kernel_path = '/interpreter/bin/' + executable.name
                for number, path in enumerate(overlays):
                    cmd += ['--ro-bind', str(path), '/packages/' + str(number)]
                if devices:
                    # The CUDA driver queries PCI/NUMA topology before opening the selected device nodes.
                    for tree in ('/sys/devices', '/sys/bus/pci', '/sys/dev/char', '/sys/module/nvidia',
                                 '/sys/module/nvidia_uvm', '/sys/class/drm'):
                        if Path(tree).is_dir():
                            cmd += ['--ro-bind', tree, tree]
                    for node in ('/dev/nvidiactl', '/dev/nvidia-uvm', '/dev/nvidia-uvm-tools'):
                        if Path(node).is_char_device():
                            cmd += ['--dev-bind', node, node]
                    for name in devices:
                        node, driver = available[name]
                        cmd += ['--dev-bind', node, node, '--ro-bind', driver, driver]
                    if Path('/proc/driver/nvidia/version').is_file():
                        cmd += ['--ro-bind', '/proc/driver/nvidia/version', '/proc/driver/nvidia/version']
                    cmd += ['--setenv', 'CUDA_VISIBLE_DEVICES', ','.join(devices)]
                from .package_index import Registry
                import pip
                registry = Registry(str(folder / 'pypi.sock'))
                if Path('/etc/ssl/certs/ca-certificates.crt').is_file():
                    cmd += ['--ro-bind','/etc/ssl/certs/ca-certificates.crt','/etc/ssl/certs/ca-certificates.crt']
                cmd += ['--ro-bind',str(Path(__file__).with_name('project_link.py')),'/lc-extensions/project_link.py']
                cmd += ['--ro-bind', str(folder / 'pypi.sock'), '/pypi.sock',
                        '--ro-bind', str(Path(pip.__file__).parent), '/lc-pip/pip',
                        '--ro-bind', str(Path(__file__).resolve().parents[1] / 'desktop/terminal'), '/lc-static/terminal']
                cmd += drive_mounts
                cmd += ['--ro-bind', str(server_env), '/engine', '--bind', info['path'], '/workspace',
                        '--bind', str(transport), '/transport', '--ro-bind', str(Path(__file__).with_name('notebook_kernel.py')), '/boot.py',
                        '--chdir', '/workspace', '--', '/engine/bin/python', '-I', '/boot.py']
                library = next(server_env.glob('lib/python*/site-packages'))
                fallback = '/engine/' + str(library.relative_to(server_env)) if library.parent.name == 'python' + '.'.join(runtime['python'].split('.')[:2]) else ''
                secret = secrets.token_urlsafe(32)
                relay = Relay(str(sock), Bridge)
                os.chmod(sock, 0o600 if socket_root == base else 0o660)
                relay.backend = transport / 'server.sock'
                process = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                config = dict(token=secret, fingerprint=runtime['fingerprint'], python=kernel_path, cores=cores, label=runtime['label'],
                              overlay=['/packages/' + str(i) for i in range(len(overlays))], fallback=fallback)
                process.stdin.write(json.dumps(config).encode())
                process.stdin.close()
                from .notebook_kernel import environment_path
                public = dict(project_python=str(environment_path(runtime['fingerprint']) / 'bin/python'), id=ident, kind='jupyter', owner=owner, project_id=project, project_name=info['name'],
                              cpus=count, memory_mb=memory, gpus=gpu_count, gpu_uuids=devices, time_minutes=0, runtime_id=runtime['id'])
                self.sessions[project] = dict(public=public, overlays=tuple(overlays), owner=owner, unit=unit, token=secret, sock=sock,
                                              cores=cores, devices=devices, folder=folder, process=process, relay=relay, registry=registry)
                threading.Thread(target=registry.serve_forever, daemon=True).start()
                threading.Thread(target=relay.serve_forever, daemon=True).start()
                threading.Thread(target=self._reap, args=(project, process), daemon=True).start()
            except BaseException:
                if process:
                    subprocess.run(['systemctl','--user','stop',unit], capture_output=True, timeout=12)
                if registry:
                    registry.server_close()
                if relay:
                    relay.server_close()
                sock.unlink(missing_ok=True)
                shutil.rmtree(folder)
                raise
            return self.status(owner, project)

    @staticmethod
    def memory_usage(session):
        try:
            group = Path((session['folder'] / 'cgroup').read_text())
            return int((group / 'memory.current').read_text())
        except (OSError, ValueError):
            return None

    def usage(self, session):
        from .compute_metrics import empty_usage
        reading = empty_usage('awaiting_second_sample')
        try:
            group = Path((session['folder'] / 'cgroup').read_text())
            stamp = time.time()
            reading['memory_bytes'] = int((group / 'memory.current').read_text())
            reading['cgroup_sampled_at'] = stamp
            reading['sample_timestamps']['memory_bytes'] = stamp
            fields = dict(line.split() for line in (group / 'cpu.stat').read_text().splitlines())
            total = int(fields['usage_usec'])
            last = session.get('cpu_sample')
            session['cpu_sample'] = (stamp, total)
            if last and stamp > last[0] and total >= last[1]:
                duration = stamp - last[0]
                reading.update(cpu_cores=(total - last[1]) / (1e6 * duration), metrics_reason=None,
                               cpu_interval={'start': last[0], 'end': stamp, 'duration_seconds': duration})
                reading['sample_timestamps']['cpu_cores'] = stamp
        except (OSError, ValueError, KeyError):
            reading['metrics_reason'] = 'cgroup_unavailable'
        return reading

    def _reap(self, project, process):
        code = process.wait()
        with self.lock:
            if self.sessions.get(project, {}).get('process') is process:
                if code:
                    self.failures[project] = 'Notebook exited. Check the selected Python environment and the server notebook service.'
                self._close(project)

    def connection(self, owner, project):
        with self.lock:
            if self.status(owner, project)['state'] != 'RUNNING':
                raise HTTPException(409, 'Start the managed project notebook first')
            s = self.sessions[project]
            return dict(transport='ssh', socket=str(s['sock']), token=s['token'], expires_in=None)

    def _close(self, project):
        s = self.sessions[project]
        if s['process'].poll() is None:
            subprocess.run(['systemctl', '--user', 'stop', s['unit']], check=True, timeout=25, capture_output=True)
            s['process'].wait(timeout=5)
        s['registry'].shutdown()
        s['registry'].server_close()
        s['relay'].shutdown()
        s['relay'].server_close()
        s['sock'].unlink(missing_ok=True)
        shutil.rmtree(s['folder'])
        del self.sessions[project]

    def stop(self, owner, project):
        with self.lock:
            self.core.project(owner, project)
            if project in self.sessions:
                self._close(project)
            return self.status(owner, project)

    def stop_account(self, owner):
        with self.lock:
            for project, s in list(self.sessions.items()):
                if s['owner'] == owner:
                    self._close(project)
