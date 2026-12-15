"""Sandbox entrypoint. All paths below refer to the private notebook mount namespace."""
import ctypes
import errno
import hashlib
import select
import socket
import socketserver
import subprocess
import json
import os
import sys
from pathlib import Path


def pin_cpus(cpus):
    os.sched_setaffinity(0, cpus)
    if os.sched_getaffinity(0) != set(cpus):
        raise RuntimeError('Allocated notebook CPUs are unavailable')
    # Keep every child on the allocated cores, including processes started by notebook code.
    from ctypes import c_int, c_uint32, c_void_p
    lib = ctypes.CDLL('libseccomp.so.2')
    lib.seccomp_init.argtypes = [c_uint32]
    lib.seccomp_init.restype = c_void_p
    lib.seccomp_rule_add.argtypes = [c_void_p, c_uint32, c_int, ctypes.c_uint]
    lib.seccomp_load.argtypes = [c_void_p]
    lib.seccomp_syscall_resolve_name.argtypes = [ctypes.c_char_p]
    ctx = lib.seccomp_init(0x7fff0000)  # SCMP_ACT_ALLOW
    for name in ('sched_setaffinity', 'io_uring_setup'):
        nr = lib.seccomp_syscall_resolve_name(name.encode())
        if not ctx or nr < 0 or lib.seccomp_rule_add(ctx, 0x50000 | errno.EPERM, nr, 0):
            raise RuntimeError('Cannot enforce CPU policy')
    if lib.seccomp_load(ctx):
        raise RuntimeError('Cannot enforce CPU policy')


class IndexConnection(socketserver.BaseRequestHandler):
    def handle(self):
        with socket.socket(socket.AF_UNIX) as registry:
            registry.connect('/pypi.sock')
            peers = {registry: self.request, self.request: registry}
            while sources := select.select(list(peers), [], [], 60)[0]:
                for source in sources:
                    data = source.recv(65536)
                    if not data:
                        return
                    peers[source].sendall(data)


def environment_path(fingerprint):
    key = hashlib.sha256(str(fingerprint).encode()).hexdigest()[:20]
    return Path('/workspace/.labcompute-envs') / key


def project_environment(config):
    env = environment_path(config['fingerprint'])
    python = env / 'bin/python'
    if not python.is_file():
        subprocess.run([config['python'], '-I', '-m', 'venv', '--without-pip', str(env)], check=True)
    def probe(executable, expression):
        return json.loads(subprocess.check_output([executable, '-I', '-c',
                          'import json,site,sysconfig;print(json.dumps(' + expression + '))']))
    site = Path(probe(python, "sysconfig.get_path('purelib')"))
    paths = config['overlay'] + probe(config['python'], 'site.getsitepackages()') + ['/lc-pip']
    (site / 'labcompute.pth').write_text('\n'.join(paths) + '\n')
    for name in ('pip', 'pip3'):
        script = env / 'bin' / name
        script.write_text('#!' + str(python) + '\nfrom pip._internal.cli.main import main\nraise SystemExit(main())\n')
        script.chmod(0o755)
    registry = socketserver.ThreadingTCPServer(('127.0.0.1', 0), IndexConnection)
    port = registry.server_address[1]
    if os.fork() == 0:
        registry.serve_forever()
        os._exit(0)
    registry.server_close()
    os.environ.update(VIRTUAL_ENV=str(env), PATH=str(env / 'bin') + (':/opt/cuda/bin' if os.getenv('CUDA_HOME')=='/opt/cuda' else '') + ':/usr/bin:/bin',
                      SHELL='/bin/bash', PIP_INDEX_URL=f'http://127.0.0.1:{port}/simple/',
                      PIP_DISABLE_PIP_VERSION_CHECK='1', PIP_CACHE_DIR='/workspace/.cache/pip')
    return str(python)


def main():
    config = json.load(sys.stdin)
    pin_cpus(config['cores'])
    python = project_environment(config)
    kernels = Path('/tmp/kernelspec/kernels/project')
    kernels.mkdir(parents=True)
    # The server and the kernel may use different interpreters. Use the selected
    # interpreter's packages first; kernel dependencies are a final fallback.
    kernel = """import os,site,sys
for folder in os.environ.get('LC_KERNEL_FALLBACK','').split(os.pathsep):
    if folder and folder not in sys.path: sys.path.append(folder)
from ipykernel.kernelapp import IPKernelApp
IPKernelApp.launch_instance()
"""
    (kernels / 'kernel.json').write_text(json.dumps({
        'argv': [python, '-s', '-c', kernel, '-f', '{connection_file}'],
        'display_name': config['label'], 'language': 'python',
        'env': {'PYTHONPATH': '', 'LC_KERNEL_FALLBACK': config['fallback']}
    }))
    os.environ.update(HOME='/workspace', JUPYTER_RUNTIME_DIR='/tmp/runtime', JUPYTER_CONFIG_DIR='/tmp/config',
                      JUPYTER_PATH='/tmp/kernelspec', IPYTHONDIR='/workspace/.ipython',
                      JUPYTER_TOKEN=config['token'], PYTHONNOUSERSITE='1')
    config_dir = Path('/tmp/config/jupyter_server_config.d')
    config_dir.mkdir(parents=True, exist_ok=True)
    (config_dir / 'project-link.json').write_text(json.dumps({'ServerApp': {'jpserver_extensions': {'project_link': True}}}))
    launcher = "import sys;sys.path.insert(0,'/lc-extensions');from jupyterlab.labapp import main;main()"
    args = [sys.executable, '-I', '-c', launcher, '--no-browser', '--ServerApp.sock=/transport/server.sock',
            '--ServerApp.sock_mode=0600', '--ServerApp.root_dir=/workspace', '--ServerApp.allow_remote_access=False',
            '--KernelSpecManager.allowed_kernelspecs=project', '--MappingKernelManager.default_kernel_name=project',
            '--ServerApp.shutdown_no_activity_timeout=0', '--MappingKernelManager.cull_idle_timeout=0',
            '--ServerApp.extra_static_paths=/lc-static', '--ServerApp.log_level=ERROR']
    os.execv(sys.executable, args)


if __name__ == '__main__':
    if sys.argv[1:2] == ['--check-unit']:
        _, _, memory, record, *command = sys.argv
        relative = next(line[3:] for line in Path('/proc/self/cgroup').read_text().splitlines() if line.startswith('0::'))
        group = Path('/sys/fs/cgroup') / relative.lstrip('/')
        if int((group / 'memory.max').read_text()) > int(memory) or int((group / 'pids.max').read_text()) > 512:
            raise RuntimeError('Resource limits unavailable')
        Path(record).write_text(str(group))
        os.execv(command[0], command)
    main()
