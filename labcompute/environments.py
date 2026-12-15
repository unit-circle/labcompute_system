"""Offline, bounded publication of immutable Python environments.

LABCOMPUTE_ENV_CACHE_BYTES caps retained runtime libraries (default 40 GiB).
LABCOMPUTE_ENV_BUILD_BYTES optionally caps one build (unset or 0 disables it).
LABCOMPUTE_ENV_MAX_ENTRIES caps its entries (150000). Staging and published
trees count toward the same budget. A cross-process SQLite writer lock permits
one cache writer at a time. Existing environments remain available during builds.
Source distributions run only inside a pinned, rootless, offline Podman image.
Development resolves binary wheels locally without importing installed packages.
"""
import errno
import hashlib
import json
import os
import re
import shutil
import sqlite3
import stat
import struct
import subprocess
import sys
import tempfile
import threading
import uuid
import zipfile
from contextlib import closing, contextmanager
from email.parser import BytesHeaderParser
from importlib.metadata import PackageNotFoundError, distribution as installed_distribution
from pathlib import Path
from urllib.parse import urlsplit
from urllib.request import url2pathname

from fastapi import HTTPException

try:
    from packaging.specifiers import SpecifierSet
    from packaging.utils import canonicalize_name, parse_sdist_filename, parse_wheel_filename
    from packaging.version import Version
except ImportError:
    from pip._vendor.packaging.specifiers import SpecifierSet
    from pip._vendor.packaging.utils import canonicalize_name, parse_sdist_filename, parse_wheel_filename
    from pip._vendor.packaging.version import Version

GIB = 1024**3
MANIFEST = '.labcompute-environment.json'
MAGIC = b'LCENV1\n'
HEADER = struct.Struct('>cHQ')
CHUNK = 128 * 1024
TIMEOUT = 900
MAX_METADATA = 2 * 1024**2
MAX_LOG = 2 * 1024**2
MAX_WHEELHOUSE = 8192
BLOCK = 4096
SPACE_ERROR = ('Insufficient space for this environment. Check free disk space, LABCOMPUTE_ENV_CACHE_BYTES '
               'and any configured LABCOMPUTE_ENV_BUILD_BYTES.')
INVALID_OUTPUT = 'Invalid build output: only bounded, distinct regular files and directories are supported.'


def _invalid():
    return HTTPException(422, INVALID_OUTPUT)


def _limit(name, default, minimum=1):
    try:
        value = int(os.environ.get(name, default))
        if minimum <= value <= 2**48:
            return value
    except ValueError:
        pass
    raise HTTPException(503, f'Configure {name} as an integer between {minimum} and {2**48}.')


def _worker_scratch_bytes(storage_bytes):
    # Podman backs /tmp with RAM and allows up to one extra GiB for pip itself.
    try:
        memory_kib = next(line.split()[1] for line in Path('/proc/meminfo').read_text().splitlines()
                          if line.startswith('MemAvailable:'))
        scratch = min(storage_bytes, int(memory_kib) * 1024 - GIB)
    except (OSError, StopIteration, ValueError, IndexError):
        raise HTTPException(503, 'Could not determine memory available for the isolated build worker.') from None
    if scratch < BLOCK:
        raise HTTPException(503, 'Insufficient memory for the isolated build worker.')
    return scratch


def _relative(value):
    parts = value.split('/')
    if (not value or len(value.encode('utf-8')) > 2048 or len(parts) > 64 or
            any(not part or part in ('.', '..') or part.endswith(('.', ' ')) or
                len(part.encode('utf-8')) > 255 or
                re.search(r'[\\:<>"|?*\x00-\x1f\x7f]', part) or
                re.fullmatch(r'(CON|CONIN\$|CONOUT\$|PRN|AUX|NUL|(?:COM|LPT)[1-9¹²³])(?:\..*)?', part, re.I)
                for part in parts) or parts[0].casefold() in (MANIFEST,'.labcompute-cache-inputs.json')):
        raise _invalid()
    return parts


def _zip(path):
    # ZipFile reads the complete central directory into RAM on open. Bound it
    # before allocating it; the stdlib footer reader also handles ZIP64.
    with path.open('rb') as file:
        end = zipfile._EndRecData(file)
        if not end or end[zipfile._ECD_ENTRIES_TOTAL] > 150000 or end[zipfile._ECD_SIZE] > 32 * 1024**2:
            raise ValueError('invalid central directory')
    return zipfile.ZipFile(path)


def _metadata(raw):
    md = BytesHeaderParser().parsebytes(raw)
    name, version = md.get('Name', ''), md.get('Version', '')
    if (len(md.get_all('Name', [])) != 1 or len(md.get_all('Version', [])) != 1 or
            not re.fullmatch(r'[A-Za-z0-9](?:[A-Za-z0-9_.-]{0,198}[A-Za-z0-9])?', name)
            or len(version) > 200):
        raise ValueError('invalid distribution metadata')
    return str(canonicalize_name(name)), str(Version(version)), md


def distribution(path, filename):
    if not filename or len(filename) > 240 or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.+!-]*', filename):
        raise HTTPException(422, 'Invalid Python distribution filename.')
    try:
        if filename.endswith('.whl'):
            name, version, _, _ = parse_wheel_filename(filename)
            with _zip(path) as archive:
                info = archive.infolist()
                if len(info) > 150000 or sum(i.file_size for i in info) > 20 * GIB:
                    raise ValueError
                for item in info:
                    _relative(item.orig_filename.rstrip('/'))
                    if stat.S_IFMT(item.external_attr >> 16) not in (0, stat.S_IFDIR, stat.S_IFREG):
                        raise ValueError
                metas = [i for i in info if re.fullmatch(r'[^/]+\.dist-info/METADATA', i.filename)]
                if len(metas) != 1 or metas[0].file_size > MAX_METADATA:
                    raise ValueError
                actual_name, actual_version, md = _metadata(archive.read(metas[0]))
                if (actual_name != name or Version(actual_version) != version
                        or metas[0].filename[:-8] + 'WHEEL' not in archive.namelist()):
                    raise ValueError
                if any('@' in req for req in md.get_all('Requires-Dist', [])):
                    raise HTTPException(422, 'Direct-URL dependencies must be repackaged as named versions.')
        else:
            name, version = parse_sdist_filename(filename)
            with path.open('rb') as f:
                header = f.read(4)
            if filename.endswith('.tar.gz') and header[:3] != b'\x1f\x8b\x08':
                raise ValueError
            if filename.endswith('.zip'):
                with _zip(path):
                    pass
        return str(name), str(version)
    except (ValueError, TypeError, KeyError, OSError, zipfile.BadZipFile, NotImplementedError):
        raise HTTPException(422, 'Invalid distribution archive, package name or version.') from None


def _charge(size):
    # Conservative inode/metadata allowance plus rounded allocation. Empty
    # files and directories consume budget even when filesystem st_blocks is 0.
    return BLOCK + (size + BLOCK - 1) // BLOCK * BLOCK


def _usage(root):
    used = 0
    for directory, dirs, files in os.walk(root, onerror=_raise):
        for name in dirs + files:
            info = (Path(directory) / name).lstat()
            used += max(_charge(info.st_size if stat.S_ISREG(info.st_mode) else 0),
                        getattr(info, 'st_blocks', 0) * 512)
    return used


def _raise(e):
    raise e


@contextmanager
def cache_writer(root):
    with closing(sqlite3.connect(root / 'env-cache-lock.sqlite3', timeout=0)) as db:
        try:
            db.execute('BEGIN IMMEDIATE')
        except sqlite3.OperationalError as exc:
            if getattr(exc, 'sqlite_errorname', None) in ('SQLITE_BUSY', 'SQLITE_LOCKED') or 'locked' in str(exc).lower():
                raise HTTPException(429, 'An environment build is in progress. Retry version selection shortly.') from None
            raise
        try:
            yield
        finally:
            db.rollback()


def _tree(path):
    for directory, dirs, files in os.walk(path, topdown=False, followlinks=False, onerror=_raise):
        for name in files + dirs:
            entry = Path(directory) / name
            mode = entry.lstat().st_mode
            if not (stat.S_ISREG(mode) or stat.S_ISDIR(mode)):
                raise _invalid()
            yield entry
    yield path


def finalize_permissions(path, public, expected_gid=None):
    """Verify inherited ownership; seal directories only after all children exist."""
    for entry in _tree(path):
        info = entry.lstat()
        if not (stat.S_ISDIR(info.st_mode) or stat.S_ISREG(info.st_mode)):
            raise _invalid()
        if os.name == 'posix':
            if expected_gid is not None and info.st_gid != expected_gid:
                raise HTTPException(503, 'Private environment GID mismatch. Reprovision the setgid runtime library.')
            mode = (0o755 if public else 0o750) if (stat.S_ISDIR(info.st_mode) or info.st_mode & 0o111) else (0o644 if public else 0o640)
            entry.chmod(mode)


class _TreeWriter:
    def __init__(self, stage, budget_bytes, max_entries):
        if stage.is_symlink() or not stage.is_dir() or any(stage.iterdir()):
            raise _invalid()
        self.stage = stage
        self.remaining = budget_bytes
        self.max_entries = max_entries
        self.count = 0

    def reserve(self, size):
        if self.count >= self.max_entries:
            raise HTTPException(413, 'Environment contains too many entries. Check LABCOMPUTE_ENV_MAX_ENTRIES.')
        if _charge(size) > self.remaining:
            raise HTTPException(507, SPACE_ERROR)
        self.remaining -= _charge(size)
        self.count += 1

    def add(self, parts, kind, size, source):
        path = self.stage.joinpath(*parts)
        for parent in reversed(path.parents):
            if parent != self.stage and self.stage in parent.parents and not parent.is_dir():
                self.reserve(0)
                parent.mkdir(mode=0o750)
        if kind == b'd' and path.is_dir():
            return
        self.reserve(size)
        if kind == b'd':
            path.mkdir(mode=0o750)
            return
        # Exclusive create is also a guard against case-folded path collisions.
        try:
            with path.open('xb') as out:
                remaining = size
                while remaining:
                    block = source.read(min(CHUNK, remaining))
                    if not block:
                        raise _invalid()
                    out.write(block)
                    remaining -= len(block)
        except (FileExistsError, NotADirectoryError, IsADirectoryError):
            raise _invalid() from None
        if kind == b'x' and os.name == 'posix':
            path.chmod(0o750)

def _exact(source, length):
    data = bytearray()
    while len(data) < length:
        chunk = source.read(length - len(data))
        if not chunk:
            raise _invalid()
        data.extend(chunk)
    return bytes(data)


def _extract(source, writer):
    if _exact(source, len(MAGIC)) != MAGIC:
        raise _invalid()
    frames = 0
    while True:
        kind, path_size, size = HEADER.unpack(_exact(source, HEADER.size))
        if kind == b'e' and path_size == size == 0:
            if source.read(1):
                raise _invalid()
            return
        frames += 1
        if frames > writer.max_entries or kind not in (b'f', b'x', b'd') or not 0 < path_size <= 2048 or (kind == b'd' and size):
            raise _invalid()
        try:
            parts = _relative(_exact(source, path_size).decode('utf8', errors='strict'))
            writer.add(parts, kind, size, source)
        except (UnicodeError, FileExistsError, NotADirectoryError, IsADirectoryError):
            raise _invalid() from None


def extract_environment(stream, stage, budget_bytes, max_entries):
    """Import flat length-framed records into a new, service-owned staging directory."""
    writer = _TreeWriter(stage, budget_bytes, max_entries)
    _extract(stream, writer)
    return writer


# This producer is trusted code in the image's isolated Python interpreter.
# A hostile package can interfere with the producer inside its container. The
# host consequently validates every byte of the protocol independently.
_WORKER = r'''
import os, stat, struct, subprocess, sys, tempfile
from pathlib import Path
expected_python = os.environ.get('LAB_ENV_EXPECT_PYTHON', '')
if expected_python:
    expected = tuple(map(int, expected_python.split('.')))
    if sys.version_info[:len(expected)] != expected:
        raise SystemExit(79)
# Verify the actual namespace before invoking any package build hooks. Site
# Podman defaults, image-declared volumes or incomplete cgroup delegation
# must not silently substitute writable storage or unbounded resources.
try:
    cap = int(os.environ['LAB_ENV_TMPFS_LIMIT'])
    mounts = Path('/proc/self/mountinfo').read_text().splitlines()
    has_tmpfs = False
    for line in mounts:
        left, right = line.split(' - ', 1)
        fields = left.split()
        mount, options, fs = fields[4], fields[5].split(','), right.split()[0]
        if 'rw' not in options:
            continue
        if mount == '/tmp' and fs == 'tmpfs':
            has_tmpfs = True
        elif fs not in ('proc', 'devpts', 'mqueue') and not stat.S_ISCHR(os.stat(mount).st_mode):
            raise ValueError('unexpected writable mount')
    usage = os.statvfs('/tmp')
    if not has_tmpfs or not 0 < usage.f_blocks * usage.f_frsize < cap + usage.f_frsize:
        raise ValueError('invalid scratch limit')
    if not 0 < int(Path('/sys/fs/cgroup/memory.max').read_text()) <= cap + 1024**3:
        raise ValueError('invalid memory limit')
    if not 0 < int(Path('/sys/fs/cgroup/pids.max').read_text()) <= 256:
        raise ValueError('invalid PID limit')
except (OSError, ValueError, KeyError):
    raise SystemExit(78)
out = tempfile.mkdtemp(prefix='runtime-', dir='/tmp')
cmd = [sys.executable, '-I', '-m', 'pip', '--isolated', 'install', '--no-index',
       '--no-compile', '--no-cache-dir', '--no-warn-script-location', '--disable-pip-version-check',
       '--find-links=/wheels', '--target', out, *['/wheels/' + p for p in sys.argv[1:]]]
subprocess.run(cmd, stdin=subprocess.DEVNULL, stdout=sys.stderr, stderr=sys.stderr, check=True)
wire = sys.stdout.buffer
wire.write(b'LCENV1\n')
for directory, dirs, files in os.walk(out, followlinks=False):
    for name in dirs + files:
        path = os.path.join(directory, name)
        info = os.lstat(path)
        if stat.S_ISDIR(info.st_mode):
            kind, size = b'd', 0
        elif stat.S_ISREG(info.st_mode):
            kind, size = (b'x' if info.st_mode & 0o111 else b'f'), info.st_size
        else:
            raise SystemExit('Unsupported output file type')
        rel = os.path.relpath(path, out).encode('utf8')
        wire.write(struct.pack('>cHQ', kind, len(rel), size))
        wire.write(rel)
        if kind != b'd':
            with open(path, 'rb') as file:
                remaining = size
                while remaining:
                    block = file.read(min(131072, remaining))
                    if not block:
                        raise SystemExit('Incomplete build output')
                    wire.write(block)
                    remaining -= len(block)
wire.write(struct.pack('>cHQ', b'e', 0, 0))
wire.flush()
'''


def _container_command(image, wheels, filenames, size, name, expected_python=''):
    return ['podman', 'run', '--name', name, '--rm', '--pull=never', '--network=none', '--image-volume=ignore',
            '--read-only', '--read-only-tmpfs=false', '--log-driver=none',
            '--no-hosts', '--no-hostname', '--passwd=false', '--no-healthcheck', '--timeout='+str(TIMEOUT),
            '--mount', 'type=bind,src=/dev/null,dst=/etc/resolv.conf,ro',
            '--security-opt=no-new-privileges', '--cap-drop=all', '--pids-limit=256',
            '--memory='+str(size + GIB), '--memory-swap='+str(size + GIB), '--cpus=2',
            '--userns=keep-id', '--user', f'{os.getuid()}:{os.getgid()}',
            '--tmpfs', f'/tmp:rw,exec,nosuid,nodev,size={size},mode=1777',
            '-e', f'LAB_ENV_TMPFS_LIMIT={size}', '-e', f'LAB_ENV_EXPECT_PYTHON={expected_python}',
            '-e', 'HOME=/tmp', '-e', 'TMPDIR=/tmp', '-e', 'PIP_CONFIG_FILE=/dev/null',
            '-v', str(wheels)+':/wheels:ro', '--entrypoint', 'python3', image,
            '-I', '-c', _WORKER, *filenames]


def _run(cmd, cwd, consume, container=None, timeout=TIMEOUT):
    """Consume stdout synchronously and drain bounded diagnostics concurrently.

    A deadline kills the client while a read is blocking. The named container
    is also explicitly removed on failure, including broken pipe/invalid output.
    """
    env = os.environ.copy()
    env['PIP_CONFIG_FILE'] = os.devnull
    try:
        proc = subprocess.Popen(cmd, cwd=cwd, env=env, stdin=subprocess.DEVNULL,
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    except OSError:
        raise HTTPException(503, 'The isolated build worker is unavailable.') from None
    timed_out = threading.Event()
    log_limit = threading.Event()
    tail = bytearray()
    def terminate():
        if proc.poll() is None:
            try:
                proc.kill()
            except OSError:
                pass

    def deadline():
        timed_out.set()
        terminate()

    def drain():
        size = 0
        for chunk in iter(lambda: proc.stderr.read(16384), b''):
            size += len(chunk)
            if size > MAX_LOG:
                log_limit.set()
                terminate()
                return
            tail.extend(chunk)
            del tail[:-8192]

    stop = threading.Timer(timeout, deadline)
    stop.daemon = True
    reader = threading.Thread(target=drain, daemon=True)
    stop.start()
    reader.start()
    success = False
    try:
        failure = None
        try:
            reply = consume(proc.stdout)
        except BaseException as ex:
            failure = ex
            # Allow a failed resolver to finish and provide its exit status.
            # Never wait indefinitely for a producer of invalid output.
            try:
                proc.wait(timeout=0.1)
            except subprocess.TimeoutExpired:
                terminate()
        status = proc.wait(timeout=timeout)
        reader.join(timeout=2)
        if timed_out.is_set():
            raise HTTPException(503, 'The environment build timed out.')
        if log_limit.is_set():
            raise HTTPException(413, 'Build diagnostic output exceeded its limit.')
        if failure is not None and (not isinstance(failure, HTTPException) or failure.detail != INVALID_OUTPUT or status == 0):
            raise failure
        if container and status == 79:
            raise HTTPException(503, 'The build image Python version differs from the project interpreter profile.')
        if container and status in (78, 125, 126, 127):
            raise HTTPException(503, 'Check the pinned rootless Podman image, read-only mounts, writable /tmp limit and cgroup v2 memory/PID delegation.')
        if status:
            if (b'No module named pip' in tail or b'no such option: --dry-run' in tail
                    or b'no such option: --report' in tail or b'This version of pip does not support python' in tail):
                raise HTTPException(503, 'A compatible pip resolver for the project interpreter is unavailable.')
            dep = re.search(rb'No matching distribution found for ([A-Za-z0-9_.-]{1,160})', tail)
            reason = ('Import a compatible wheel for '+dep[1].decode('ascii') if dep else
                      'Check platform tags, versions, wheelhouse build dependencies and worker capacity.')
            raise HTTPException(422, 'Environment preparation failed. '+reason)
        if failure:
            raise failure
        success = True
        return reply
    except subprocess.TimeoutExpired:
        raise HTTPException(503, 'The environment build timed out.') from None
    finally:
        stop.cancel()
        terminate()
        if container and not success:
            try:
                subprocess.run(['podman', 'rm', '--force', '--ignore', container], timeout=15,
                               stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            except (OSError, subprocess.TimeoutExpired):
                pass
        proc.wait()
        proc.stdout.close()
        proc.stderr.close()
        reader.join(timeout=2)


def _candidates(chosen, accessible):
    # A project archive shadows a same-filename shared candidate. The exact
    # selected archive takes final precedence. Ordering is independent of SQL.
    candidates = {}
    for rec in sorted(accessible, key=lambda r: (r['scope'] == 'project', r['id'])):
        if rec['filename'].endswith('.whl'):
            candidates[rec['filename']] = rec
    candidates.update({rec['filename']: rec for rec in chosen})
    if len(candidates) > MAX_WHEELHOUSE:
        raise HTTPException(413, 'Too many candidates in the build wheelhouse.')
    return candidates


def environment_key(image, chosen, candidates, runtime_key=None):
    key_data = {
        'format': 2, 'image': image or [sys.implementation.cache_tag, sys.platform,
                                       os.uname().machine if hasattr(os, 'uname') else os.environ.get('PROCESSOR_ARCHITECTURE', '')],
        'selected': sorted((p['filename'], p['digest']) for p in chosen),
        'candidates': sorted((filename, p['digest']) for filename, p in candidates.items()),
    }
    if runtime_key:
        key_data['runtime'] = runtime_key
    return hashlib.sha256(json.dumps(key_data, sort_keys=True).encode()).hexdigest()


def _dev_wheels(wheels, filenames, executable=None, expected_python=''):
    """Delegate compatibility and dependency resolution to pip, without installation."""
    resolver = ['-m', 'pip']
    if executable:
        # Use the same runner as pip --python, but launch the target directly so
        # it retains -I and the builder's deadline covers the actual resolver.
        try:
            portal_pip = installed_distribution('pip')
        except PackageNotFoundError:
            pass  # A registered interpreter can still supply its own pip.
        else:
            runner = Path(portal_pip.locate_file('pip/__pip-runner__.py'))
            supported = SpecifierSet(portal_pip.metadata.get('Requires-Python') or '')
            if runner.is_file() and (not expected_python or supported.contains(expected_python, prereleases=True)):
                resolver = [str(runner)]
    cmd = [executable or sys.executable, '-I', *resolver, '--isolated', 'install', '--quiet',
           '--dry-run', '--ignore-installed', '--no-index', '--only-binary=:all:',
           '--no-cache-dir', '--disable-pip-version-check', '--report=-', '--find-links', str(wheels)]
    stable, prerelease = set(), set()
    for archive in wheels.glob('*.whl'):
        name, version, _, _ = parse_wheel_filename(archive.name)
        if version.is_prerelease:
            prerelease.add(name)
        else:
            stable.add(name)
    only_prerelease = sorted(prerelease - stable)
    if only_prerelease:
        # Older pip rejects pre-releases even when the offline wheelhouse has
        # no final release. Opt in for those names only; constraints add no roots.
        constraints = wheels / '.prerelease-constraints.txt'
        constraints.write_text(''.join(f'{name}>=0.dev0\n' for name in only_prerelease), encoding='ascii')
        cmd.extend(['--constraint', str(constraints)])
    cmd.extend(str(wheels / f) for f in filenames)
    def report(stream):
        data = stream.read(4 * 1024**2 + 1)
        if len(data) > 4 * 1024**2:
            raise HTTPException(413, 'The dependency resolution report is too large.')
        return data
    raw = _run(cmd, wheels, report)
    try:
        items = json.loads(raw)['install']
        selected = []
        for item in items:
            url = urlsplit(item['download_info']['url'])
            file = Path(url2pathname(url.path))
            if url.scheme != 'file' or url.netloc or file.parent != wheels or not file.name.endswith('.whl'):
                raise ValueError
            selected.append(file)
        return selected
    except (KeyError, ValueError, TypeError, OSError):
        raise HTTPException(422, 'Could not resolve compatible local wheels.') from None


def _register_wheel_path(paths, name, kind):
    """Track the original spelling and type, including implicit directories."""
    key = os.path.normcase(name)
    previous = paths.get(key)
    if previous is not None:
        if previous != (name, kind):
            raise _invalid()
        return True
    parent = name.rpartition('/')[0]
    if parent:
        _register_wheel_path(paths, parent, b'd')
    paths[key] = (name, kind)
    return False


def _same_wheel_file(path, source, size):
    if path.stat().st_size != size:
        return False
    with path.open('rb') as previous:
        while block := source.read(CHUNK):
            if previous.read(len(block)) != block:
                return False
        return previous.read(1) == b''


def _wheel_tree(wheels, writer):
    """Expand wheel purelib/platlib data without executing .pth or distribution code."""
    paths = {}
    for file in wheels:
        members = set()
        with _zip(file) as archive:
            for item in archive.infolist():
                parts = _relative(item.orig_filename.rstrip('/'))
                mode = item.external_attr >> 16
                if stat.S_IFMT(mode) not in (0, stat.S_IFREG, stat.S_IFDIR):
                    raise _invalid()
                if parts[0].endswith('.data'):
                    if len(parts) < 3 and item.is_dir():
                        continue
                    if len(parts) < 3:
                        raise _invalid()
                    scheme = parts[1]
                    if scheme in ('purelib', 'platlib', 'data'):
                        parts = parts[2:]
                    elif scheme in ('scripts', 'headers'):
                        parts = (['bin'] if scheme == 'scripts' else ['include', file.name.split('-')[0]]) + parts[2:]
                    else:
                        raise _invalid()
                    _relative('/'.join(parts))
                name = '/'.join(parts)
                if name in members:
                    raise _invalid()
                members.add(name)
                kind = b'd' if item.is_dir() else (b'x' if mode & 0o111 else b'f')
                shared = _register_wheel_path(paths, name, kind)
                if kind == b'd':
                    writer.add(parts, b'd', 0, None)
                else:
                    with archive.open(item) as source:
                        if shared:
                            # Separate distributions may ship one identical namespace initializer.
                            if not _same_wheel_file(writer.stage.joinpath(*parts), source, item.file_size):
                                raise _invalid()
                        else:
                            writer.add(parts, kind, item.file_size, source)

def write_manifest(writer, chosen):
    records = {}
    for directory in writer.stage.iterdir():
        if not directory.is_dir() or not directory.name.endswith('.dist-info'):
            continue
        metadata = directory / 'METADATA'
        try:
            with metadata.open('rb') as file:
                raw = file.read(MAX_METADATA + 1)
            if len(raw) > MAX_METADATA:
                raise ValueError
            name, version, _ = _metadata(raw)
            expected, expected_version, _, _ = parse_wheel_filename(directory.name[:-10] + '-py3-none-any.whl')
            if name != expected or Version(version) != expected_version or name in records:
                raise ValueError
            records[name] = version
        except (KeyError, OSError, ValueError, TypeError):
            raise HTTPException(422, 'The build produced missing, invalid or duplicate installed distribution metadata.') from None
    if any(rec['name'] not in records or Version(records[rec['name']]) != Version(rec['version']) for rec in chosen):
        raise HTTPException(422, 'The build did not produce every selected distribution version.')
    manifest = {'format': 1, 'packages': [{'name': name, 'version': records[name]} for name in sorted(records)]}
    raw = (json.dumps(manifest, separators=(',', ':')) + '\n').encode('ascii')
    writer.reserve(len(raw))
    with (writer.stage / MANIFEST).open('xb') as file:
        file.write(raw)


def build_environment(root, envroot, chosen, accessible, *, live, build_image=None, runtime_key=None, expected_python='', local_python=None):
    image = os.getenv('LABCOMPUTE_BUILD_IMAGE', '') if build_image is None else build_image
    if expected_python:
        version = tuple(int(part) for part in expected_python.split('.'))
        if not image and not local_python and sys.version_info[:len(version)] != version:
            raise HTTPException(503, 'The local Python version differs from the project interpreter profile.')
    if (live or image) and not re.fullmatch(r'[A-Za-z0-9._/:-]+@sha256:[a-f0-9]{64}', image):
        raise HTTPException(503, 'Configure a local, digest-pinned Python build image matching the compute image.')
    if image and os.name != 'posix':
        raise HTTPException(503, 'The isolated source build worker requires Linux.')
    if image and os.geteuid() == 0:
        raise HTTPException(503, 'Run the build worker under its unprivileged service account and rootless Podman.')
    public = all(r['scope'] == 'shared' for r in chosen)
    eligible = [r for r in accessible if not public or r['scope'] == 'shared']
    candidates = _candidates(chosen, eligible)
    key = environment_key(image, chosen, candidates, runtime_key)
    target = envroot / key
    if (target / MANIFEST).is_file():
        return key
    if live and not envroot.is_dir():
        raise HTTPException(503, 'Runtime library directory has not been provisioned.')
    if not image and any(not p['filename'].endswith('.whl') for p in chosen):
        raise HTTPException(503, 'Source distributions require the isolated Linux build worker. The archive is retained.')
    filenames = sorted(p['filename'] for p in chosen)
    try:
        with cache_writer(root):
            if (target / MANIFEST).is_file():
                return key
            if target.exists():
                raise HTTPException(503, 'Incomplete environment cache entry. Have an administrator inspect the runtime library.')
            envroot.mkdir(mode=0o755 if public else 0o750, parents=True, exist_ok=True)
            expected_gid = None
            if live and not public:
                info = envroot.stat()
                if not info.st_mode & stat.S_ISGID:
                    raise HTTPException(503, 'Reprovision the private runtime library with its project setgid directory.')
                expected_gid = info.st_gid
            cap = _limit('LABCOMPUTE_ENV_CACHE_BYTES', 40 * GIB)
            build_cap = _limit('LABCOMPUTE_ENV_BUILD_BYTES', 0, minimum=0)
            max_entries = _limit('LABCOMPUTE_ENV_MAX_ENTRIES', 150000)
            storage = min(cap - _usage(envroot.parent), shutil.disk_usage(envroot).free - 64 * 1024**2)
            budget = min(storage, build_cap) if build_cap else storage
            if budget < 2 * BLOCK:
                raise HTTPException(507, SPACE_ERROR)
            stage = Path(tempfile.mkdtemp(prefix='.build-', dir=envroot))
            try:
                writer = _TreeWriter(stage, budget - BLOCK, max_entries)
                with tempfile.TemporaryDirectory(prefix='wheelhouse-', dir=root) as work:
                    wheels = Path(work)
                    for filename, record in candidates.items():
                        os.link(root / 'files' / record['id'], wheels / filename)
                    if image:
                        container = 'labcompute-build-' + uuid.uuid4().hex
                        scratch = build_cap or _worker_scratch_bytes(storage)
                        cmd = _container_command(image, wheels, filenames, scratch, container, expected_python)
                        _run(cmd, wheels, lambda pipe: _extract(pipe, writer), container)
                    else:
                        _wheel_tree(_dev_wheels(wheels, filenames, local_python, expected_python), writer)
                write_manifest(writer, chosen)
                inputs = sorted({record['digest'] for record in candidates.values()})
                with (stage/'.labcompute-cache-inputs.json').open('x') as receipt:
                    json.dump(inputs, receipt)
                finalize_permissions(stage, public, expected_gid)
                stage.rename(target)
                return key
            finally:
                if stage.exists():
                    shutil.rmtree(stage)
    except OSError as err:
        if err.errno in (errno.ENOSPC, getattr(errno, 'EDQUOT', -1)):
            raise HTTPException(507, SPACE_ERROR) from None
        if isinstance(err, (FileExistsError, NotADirectoryError, IsADirectoryError)):
            raise _invalid() from None
        raise
