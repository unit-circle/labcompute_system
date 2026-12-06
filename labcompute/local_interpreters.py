"""Discover server-installed Python binaries for a local development workspace."""
import functools
import hashlib
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path


def _registered_windows():
    import winreg
    for hive in (winreg.HKEY_CURRENT_USER, winreg.HKEY_LOCAL_MACHINE):
        for view in (winreg.KEY_WOW64_64KEY, winreg.KEY_WOW64_32KEY):
            try:
                with winreg.OpenKey(hive, r'Software\Python\PythonCore', 0, winreg.KEY_READ | view) as core:
                    for index in range(min(winreg.QueryInfoKey(core)[0], 128)):
                        tag = winreg.EnumKey(core, index)
                        try:
                            with winreg.OpenKey(core, tag + r'\InstallPath') as entry:
                                try:
                                    path = winreg.QueryValueEx(entry, 'ExecutablePath')[0]
                                except FileNotFoundError:
                                    path = os.path.join(winreg.QueryValueEx(entry, '')[0], 'python.exe')
                                yield Path(path)
                        except OSError:
                            continue
            except OSError:
                continue


def _unix_sources():
    for directory in (Path('/usr/bin'), Path('/usr/local/bin')):
        for path in sorted(directory.glob('python3.*')):
            if re.fullmatch(r'python3\.\d+t?', path.name):
                yield path
    roots = [Path('/opt') / name for name in ('conda', 'miniconda3', 'anaconda3', 'miniforge3')]
    roots += [Path.home() / name for name in ('miniconda3', 'anaconda3', 'miniforge3', '.conda')]
    for root in roots:
        yield root / 'bin/python'
        for env in sorted((root / 'envs').glob('*/bin/python'))[:128]:
            yield env
    # Site operators can add exact shared interpreter paths without traversing member workspaces.
    for name in os.getenv('LABCOMPUTE_SHARED_PYTHONS', '').split(os.pathsep):
        if name:
            yield Path(name)


def _identity(source):
    prefix = source.parent.parent
    if (prefix / 'pyvenv.cfg').is_file() or (prefix / 'conda-meta').is_dir():
        return prefix.resolve() / source.parent.name / ('python.exe' if os.name == 'nt' else 'python')
    return source.resolve()


def _protected(path):
    return all(p.stat().st_uid in {0, os.geteuid()} and not p.stat().st_mode & 0o022
               for p in (path, *path.parents))


@functools.lru_cache(maxsize=1)
def _profiles(minute):
    sources = _registered_windows() if os.name == 'nt' else _unix_sources()
    seen = {_identity(Path(sys.executable))}
    profiles = {}
    for source in sources:
        try:
            if not source.is_absolute() or not source.is_file() or source.drive.startswith('\\\\'):
                continue
            path = _identity(source)
            if path in seen:
                continue
            if os.name == 'posix' and not (_protected(source) and _protected(path) and _protected(path.resolve())):
                continue
            code = "import json,sys,sysconfig;print(json.dumps([list(sys.version_info[:3]),bool(sysconfig.get_config_var('Py_GIL_DISABLED'))]))"
            output = subprocess.check_output([str(path), '-I', '-S', '-c', code], cwd=path.parent, timeout=3,
                                             stderr=subprocess.DEVNULL, creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
            version, free_threaded = json.loads(output)
            if len(version) != 3 or any(type(v) is not int for v in version) or version[:2] < [3,8] or version[0] != 3:
                continue
            seen.add(path)
            python = '.'.join(map(str, version))
            fingerprint = hashlib.sha256(json.dumps([str(path), python, free_threaded]).encode()).hexdigest()
            ident = 'local-' + python + '-' + fingerprint[:8]
            profiles[ident] = {'id':ident, 'python':python, 'label':'Python '+python+(' · free-threaded' if free_threaded else '') + ' · ' + str(path),
                               'image':'', 'build_image':'', 'fingerprint':fingerprint, 'executable':str(path)}
        except (OSError, ValueError, TypeError, subprocess.SubprocessError):
            continue
    return profiles


def local_profiles():
    return _profiles(int(time.monotonic() // 60))
