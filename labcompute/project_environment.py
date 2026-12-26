"""Describe the project's actual Python environment and switch its immutable runtime binding."""
import json
import os
import re
import site
import subprocess
import sys
import threading
import time
from contextlib import closing
from pathlib import Path

from fastapi import HTTPException

from . import assets
from .environments import MANIFEST
from .runtimes import RuntimeConfigError, UnknownRuntime, apptainer_executable, resolve_runtime
from .torch_version import torch_build


_cache = {}
_probe_lock = threading.Lock()


def package_key(name):
    return re.sub(r'[-_.]+', '-', name).lower()


def _base_packages(runtime, production):
    image = runtime['image']
    if not image and production:
        raise ValueError('No compute image configured')
    if image:
        # resolve_runtime has already checked the image belongs to the trusted site catalog.
        stat = Path(image).stat()
        stamp = (stat.st_size, stat.st_mtime_ns)
        command = [apptainer_executable(production), 'exec', '--containall', '--cleanenv', '--no-home',
                   '--no-mount', 'hostfs,bind-paths,cwd', '--pwd', '/', image, 'python3', '-I', '-S', '-']
    else:
        stamp = runtime.get('executable', sys.executable)
        command = [stamp, '-I', '-S', '-']
        if stamp == sys.executable:
            command.append(json.dumps(site.getsitepackages()))
    key = runtime['fingerprint'], stamp
    with _probe_lock:
        now = time.monotonic()
        if image and key in _cache and _cache[key][0] > now:
            return _cache[key][1]
        here = Path(__file__).parent
        source = (here / 'torch_version.py').read_text(encoding='utf-8') + '\n' + (here / 'interpreter_probe.py').read_text(encoding='utf-8')
        source += '\nprint(json.dumps(probe(torch_build), ensure_ascii=True))\n'
        env = {k: os.environ[k] for k in ('SYSTEMROOT','WINDIR','TEMP','TMP','HOME','PATH') if k in os.environ}
        result = subprocess.run(command, cwd=Path(sys.executable).anchor, env=env, input=source.encode('utf-8'),
                                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, check=True, timeout=12,
                                creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
        if len(result.stdout) > 4 * 1024**2:
            raise ValueError('Inventory too large')
        data = json.loads(result.stdout)
        if runtime['python'] and data['python'].split('.')[:len(runtime['python'].split('.'))] != runtime['python'].split('.'):
            raise ValueError('Runtime Python version changed')
        if len(_cache) >= 128:
            _cache.clear()
        _cache[key] = time.monotonic() + 30, data
        return data


def installed_runtime(core, ident):
    live = bool(core.fs_helper) or os.getenv('LABCOMPUTE_MODE') == 'production'
    try:
        runtime = resolve_runtime(ident, production=live)
        data = _base_packages(runtime, live)
    except UnknownRuntime:
        raise HTTPException(404, 'Unknown Python interpreter') from None
    except (OSError, ValueError, KeyError, subprocess.SubprocessError):
        raise HTTPException(503, 'Interpreter package inventory unavailable') from None
    return {'python': data['python'], 'base_status': 'ready', 'project_status': 'ready',
            'torch_build': data.get('torch_build'),
            'packages': [dict(p, source='base') for p in sorted(data['packages'], key=lambda p: p['name'].casefold())]}


def inventory(core, owner, project_id):
    with closing(core.connect()) as db:
        db.execute('BEGIN')
        project = core._project(db, owner, project_id)
        overlay = db.execute('SELECT * FROM resolved_environments WHERE project_id=?', (project_id,)).fetchone()
        chosen = {package_key(row['name']) for row in assets.selected(db, project_id)}
    rows = {}
    torch = {'status': 'unknown', 'version': None, 'cuda': None}
    base_status, overlay_status, observed = 'unavailable', 'ready', None
    try:
        runtime = assets.project_runtime(core, project['runtime_id'], project['runtime_fingerprint'])
    except HTTPException:
        runtime = None
    if runtime:
        try:
            base = _base_packages(runtime, bool(core.fs_helper) or os.getenv('LABCOMPUTE_MODE') == 'production')
            observed, torch, base_status = base['python'], base['torch_build'], 'ready'
            rows = {package_key(pkg['name']): dict(pkg, source='base') for pkg in base['packages']}
        except (OSError, ValueError, KeyError, subprocess.SubprocessError):
            pass
    if overlay:
        folder = core.libraries / ('shared' if overlay['public'] else project_id) / overlay['directory']
        try:
            if not runtime or overlay['runtime_fingerprint'] and runtime['fingerprint'] != overlay['runtime_fingerprint']:
                raise ValueError('Incompatible interpreter')
            with (folder / MANIFEST).open('rb') as file:
                raw = file.read(4 * 1024**2 + 1)
            if len(raw) > 4 * 1024**2:
                raise ValueError('Inventory too large')
            manifest = json.loads(raw)
            if manifest['format'] != 1 or not isinstance(manifest['packages'], list):
                raise ValueError('Invalid environment manifest')
            installed = {package_key(pkg['name']): {'name':pkg['name'], 'version':pkg['version'],
                         'source':'selected' if package_key(pkg['name']) in chosen else 'dependency'}
                         for pkg in manifest['packages']}
            if 'torch' in installed or (folder / 'torch').is_dir():
                torch = torch_build(folder)
            rows.update(installed)
        except (OSError, ValueError, KeyError, TypeError):
            overlay_status = 'unavailable'
            # An unverified overlay can shadow any base distribution.
            rows.clear()
            torch = {'status':'unknown', 'version':None, 'cuda':None}
    return {'runtime_id':project['runtime_id'], 'python':observed, 'base_status':base_status,
            'project_status':overlay_status, 'packages':[rows[name] for name in sorted(rows)], 'torch_build':torch}


def switch_runtime(core, owner, project, target, previous_id, previous_fingerprint):
    with assets.environment_operation(core, project):
        with closing(core.connect()) as db:
            db.execute('BEGIN')
            current = core._project(db, owner, project)
            if (current['runtime_id'], current['runtime_fingerprint']) != (previous_id, previous_fingerprint):
                raise HTTPException(409, 'Another session changed the Python interpreter. Reload and retry.')
            records = assets.selected(db, project)
            available = assets.visible(db, owner, 'package', project)
        try:
            runtime = resolve_runtime(target, production=True if core.fs_helper else None)
        except UnknownRuntime:
            raise HTTPException(422, 'Choose an interpreter from the server catalog.') from None
        except RuntimeConfigError:
            raise HTTPException(503, 'The server interpreter configuration is unavailable.') from None
        key, public = assets.prepare_selection(core, project, records, available, runtime)
        with core.transaction() as db:
            current = core._project(db, owner, project)
            if ((current['runtime_id'], current['runtime_fingerprint']) != (previous_id, previous_fingerprint) or
                    [r['id'] for r in records] != [r['id'] for r in assets.selected(db, project)]):
                raise HTTPException(409, 'The project environment changed. Reload and retry.')
            assets.project_runtime(core, target, runtime['fingerprint'])
            assets.record_selection(db, project, key, public, runtime)
            pin = runtime['fingerprint'] if runtime['image'] or target != 'default' else ''
            db.execute('UPDATE projects SET runtime_id=?,runtime_fingerprint=?,runtime_python=?,updated=? WHERE id=?',
                       (target, pin, runtime['python'] if pin else '', time.time(), project))
            core._audit(db, owner, 'project.runtime', project)
        return core.project_view(owner, project)
