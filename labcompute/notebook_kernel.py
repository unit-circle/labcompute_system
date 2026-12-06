"""Sandbox entrypoint. All paths below refer to the private notebook mount namespace."""
import ctypes
import errno
import json
import os
import sys
from pathlib import Path


def pin_cpus(cpus):
    os.sched_setaffinity(0, cpus)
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


def main():
    config = json.load(sys.stdin)
    pin_cpus(config['cores'])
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
        'argv': [config['python'], '-s', '-c', kernel, '-f', '{connection_file}'],
        'display_name': config['label'], 'language': 'python',
        'env': {'PYTHONPATH': ':'.join(config['overlay']), 'LC_KERNEL_FALLBACK': config['fallback']}
    }))
    os.environ.update(HOME='/workspace', JUPYTER_RUNTIME_DIR='/tmp/runtime', JUPYTER_CONFIG_DIR='/tmp/config',
                      JUPYTER_PATH='/tmp/kernelspec', IPYTHONDIR='/workspace/.ipython',
                      JUPYTER_TOKEN=config['token'], PYTHONNOUSERSITE='1')
    args = [sys.executable, '-I', '-m', 'jupyterlab', '--no-browser', '--ServerApp.sock=/transport/server.sock',
            '--ServerApp.sock_mode=0600', '--ServerApp.root_dir=/workspace', '--ServerApp.allow_remote_access=False',
            '--KernelSpecManager.allowed_kernelspecs=project', '--MappingKernelManager.default_kernel_name=project',
            '--ServerApp.log_level=ERROR']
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
