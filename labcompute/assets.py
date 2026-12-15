"""Private distribution storage, public gallery and immutable project environment selections."""
import hashlib
import json
import os
import re
import shutil
import sqlite3
import struct
import threading
import time
import uuid
from contextlib import closing, contextmanager
from pathlib import Path

from fastapi import HTTPException

from .environments import build_environment, distribution
from .web_assets import is_builtin_cover
from .runtimes import RuntimeConfigError, UnknownRuntime, resolve_runtime

SCHEMA = """
CREATE TABLE IF NOT EXISTS assets(
 id TEXT PRIMARY KEY, kind TEXT NOT NULL, scope TEXT NOT NULL, project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
 name TEXT NOT NULL, version TEXT NOT NULL, filename TEXT NOT NULL, source TEXT NOT NULL,
 media TEXT NOT NULL, size INTEGER NOT NULL, digest TEXT NOT NULL, created_at REAL NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS package_filenames ON assets(COALESCE(project_id,''),filename COLLATE NOCASE) WHERE kind='package';
CREATE TABLE IF NOT EXISTS deleted_archives(id TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS selected_packages(
 project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
 name TEXT NOT NULL, PRIMARY KEY(project_id,name)
);
CREATE TABLE IF NOT EXISTS package_selection_revisions(
 revision INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
 name TEXT NOT NULL, UNIQUE(project_id,name)
);
CREATE TABLE IF NOT EXISTS resolved_environments(
 project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE, directory TEXT NOT NULL, public INTEGER NOT NULL,
 runtime_fingerprint TEXT NOT NULL DEFAULT ''
);
"""


def image_type(path):
    result = raster_info(path.read_bytes())
    if result is None:
        raise HTTPException(422,'Choose a valid JPEG, PNG or WebP cover of up to 32 megapixels.')
    return result[0]


def raster_info(raw):
    # File previews and covers share the same format and decoded pixel limits.
    width = height = 0
    if raw.startswith(b'\x89PNG\r\n\x1a\n') and len(raw) >= 45 and raw[12:16] == b'IHDR' and raw[-8:-4] == b'IEND':
        width, height = struct.unpack('>II', raw[16:24])
        mime = 'image/png'
    elif raw[:3] == b'\xff\xd8\xff' and raw[-2:] == b'\xff\xd9':
        off = 2
        while off+4 < len(raw) and raw[off] == 255:
            marker = raw[off+1]
            if marker == 255:
                off += 1
                continue
            size = int.from_bytes(raw[off+2:off+4], 'big')
            if size < 2 or off+2+size > len(raw):
                break
            if marker in (192,193,194,195) and size >= 8:
                height, width = struct.unpack('>HH',raw[off+5:off+9])
                break
            off += 2+size
        mime = 'image/jpeg'
    elif raw[:4] == b'RIFF' and raw[8:12] == b'WEBP' and len(raw) >= 30 and int.from_bytes(raw[4:8],'little')+8 == len(raw):
        kind = raw[12:16]
        if kind == b'VP8X':
            width = int.from_bytes(raw[24:27],'little')+1
            height = int.from_bytes(raw[27:30],'little')+1
        elif kind == b'VP8L' and raw[20]==47:
            bits = int.from_bytes(raw[21:25], 'little')
            width,height=(bits&16383)+1,((bits>>14)&16383)+1
        elif kind == b'VP8 ' and raw[23:26]==b'\x9d\x01\x2a':
            width,height=struct.unpack('<HH',raw[26:30])
            width &= 16383
            height &= 16383
        mime = 'image/webp'
    else:
        mime = ''
    if not (width and height and width*height <= 32_000_000):
        return None
    return mime, width, height


def clean_label(value):
    value = value.strip()
    if not value or len(value) > 120 or any(ord(c)<32 for c in value):
        raise HTTPException(422,'Invalid image name.')
    return value


def storage(core):
    return core.private/'assets'


def init_assets(core):
    root=storage(core)
    (root/'files').mkdir(mode=0o700, parents=True, exist_ok=True)
    (root/'tmp').mkdir(mode=0o700, exist_ok=True)
    with closing(core.connect()) as db:
        db.executescript(SCHEMA)
    # The separate Open OnDemand service can start while the portal is upgrading.
    with core.transaction() as db:
        if 'runtime_fingerprint' not in {r[1] for r in db.execute('PRAGMA table_info(resolved_environments)')}:
            db.execute("ALTER TABLE resolved_environments ADD COLUMN runtime_fingerprint TEXT NOT NULL DEFAULT ''")


def authorize(db, uid, scope, project_id, *, account_created=None):
    actor=db.execute('SELECT role,created FROM users WHERE id=? AND enabled=1 AND deleting=0',(uid,)).fetchone()
    if not actor or (account_created is not None and actor['created'] != account_created):
        raise HTTPException(401,'Sign in to continue.')
    if scope == 'shared' and project_id is None:
        if actor['role'] not in ('owner','admin'):
            raise HTTPException(403,'Only an administrator can publish to the shared library.')
    elif scope != 'project' or not db.execute('SELECT 1 FROM projects WHERE id=? AND owner=? AND ready=1',(project_id,uid)).fetchone():
        raise HTTPException(404,'Project not found.')
    return actor['created']


def describe(row):
    result={k:row[k] for k in ('id','name','version','filename','source','scope','project_id','size','created_at')}
    if row['kind']=='image':
        result.update(label=row['name'],url='/api/gallery/'+row['id']+'/content')
    return result


def visible(db, uid, kind, project=None, *, shared_only=False):
    sql='SELECT a.* FROM assets a LEFT JOIN projects p ON a.project_id=p.id WHERE a.kind=? AND (a.scope=? OR p.owner=?)'
    params=[kind,'shared',uid]
    if project:
        authorize(db,uid,'project',project)
        sql+=' AND (a.project_id IS NULL OR a.project_id=?)'
        params.append(project)
    if shared_only:
        sql+=" AND a.scope='shared'"
    return db.execute(sql+' ORDER BY a.created_at DESC,a.id',params).fetchall()


def accessible_asset(core, uid, kind, ident):
    with closing(core.connect()) as db:
        row=db.execute("""SELECT a.* FROM assets a LEFT JOIN projects p ON a.project_id=p.id
                          JOIN users u ON u.id=? AND u.enabled=1 WHERE a.id=? AND a.kind=? AND (a.scope='shared' OR p.owner=u.id)""",
                       (uid,ident,kind)).fetchone()
        if not row:
            raise HTTPException(404,'Asset not found.')
        return row


def put(core,uid,scope,project,kind,path,filename,source,label='',*,account_created=None):
    with closing(core.connect()) as db:
        authorize(db,uid,scope,project,account_created=account_created)
    if not filename or len(filename)>240 or '/' in filename or '\\' in filename or any(ord(c)<32 for c in filename):
        raise HTTPException(422,'Invalid filename.')
    if kind=='package':
        name,version=distribution(path,filename)
        media='application/octet-stream'
    else:
        name,version,media=clean_label(label or filename),'',image_type(path)
    digest=hashlib.sha256()
    with path.open('rb') as handle:
        for chunk in iter(lambda:handle.read(1024*1024),b''):
            digest.update(chunk)
    ident=uuid.uuid4().hex
    output=storage(core)/'files'/ident
    moved=False
    try:
        with core.transaction() as db:
            authorize(db,uid,scope,project,account_created=account_created)
            if kind == 'package' and source == 'command':
                previous = db.execute('SELECT * FROM assets WHERE kind=? AND project_id IS ? AND filename=? COLLATE NOCASE',
                                      (kind, project, filename)).fetchone()
                if previous and previous['digest'] == digest.hexdigest():
                    return describe(previous)
            size=path.stat().st_size
            cap=int(os.getenv('LABCOMPUTE_PACKAGE_QUOTA_BYTES',str(50*1024**3)))
            used=db.execute('SELECT COALESCE(sum(size),0) FROM assets WHERE project_id IS ?', (project,)).fetchone()[0]
            if used+size>cap:
                raise HTTPException(413,'The destination storage quota is full.')
            db.execute('INSERT INTO assets VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
                       (ident,kind,scope,project,name,version,filename,source,media,size,digest.hexdigest(),time.time()))
            os.replace(path,output)
            moved=True
            row=db.execute('SELECT * FROM assets WHERE id=?',(ident,)).fetchone()
        return describe(row)
    except sqlite3.IntegrityError:
        if moved:
            output.unlink(missing_ok=True)
        raise HTTPException(409,'An archive with this filename already exists in this location.') from None
    except BaseException:
        if moved:
            output.unlink(missing_ok=True)
        raise


def selected(db,project):
    return db.execute('SELECT a.* FROM selected_packages s JOIN assets a ON s.asset_id=a.id WHERE s.project_id=? ORDER BY s.name',(project,)).fetchall()


def current_selection_revision(db):
    # A URL can redirect to a new filename; the distribution name is known only after validation.
    return db.execute('SELECT COALESCE(MAX(revision),0) FROM package_selection_revisions').fetchone()[0]


class SelectionChanged(HTTPException):
    def __init__(self):
        super().__init__(409, 'The project selection changed during transfer. The archive is saved. Use this version to apply it.')


def check_transfer_revision(db, project, name, started_at_revision):
    if started_at_revision is not None and db.execute(
        'SELECT 1 FROM package_selection_revisions WHERE project_id=? AND name=? AND revision>?',
        (project, name, started_at_revision)
    ).fetchone():
        raise SelectionChanged()


_guard_lock=threading.Lock()
_building=set()


@contextmanager
def environment_operation(core,project):
    # The serving process holds an exclusive workspace lock. Fence long builds
    # against deletion so private directories cannot reappear after reclamation.
    key=(core.root,project)
    with _guard_lock:
        if key in _building:
            raise HTTPException(409,'A project environment operation is in progress. Retry shortly.')
        _building.add(key)
    try:
        yield
    finally:
        with _guard_lock:
            _building.discard(key)


def apply_package(core,uid,project,ident,remove=False,*,started_at_revision=None,started_runtime=None):
    with environment_operation(core,project):
        return _apply_package(core,uid,project,ident,remove,started_at_revision,started_runtime)


def project_runtime(core, runtime_id, expected):
    try:
        runtime = resolve_runtime(runtime_id, production=True if core.fs_helper else None)
    except (RuntimeConfigError, UnknownRuntime):
        raise HTTPException(503, 'The configured project runtime is unavailable.') from None
    if expected and runtime['fingerprint'] != expected:
        raise HTTPException(409, 'The configured runtime no longer matches this project. Restore its original runtime profile.')
    return runtime


def prepare_selection(core, project, records, available, runtime):
    public = all(item['scope'] == 'shared' for item in records)
    if not records:
        return None, public
    # A public environment must never include private distribution dependencies.
    wheelhouse = [item for item in available if not public or item['scope'] == 'shared']
    envroot = core.libraries / ('shared' if public else project)
    key = build_environment(storage(core), envroot, records, wheelhouse, live=bool(core.fs_helper),
                            build_image=runtime['build_image'] or None, runtime_key=runtime['fingerprint'],
                            expected_python=runtime['python'], **({'local_python':runtime['executable']} if 'executable' in runtime else {}))
    return key, public


def record_selection(db, project, key, public, runtime):
    if key:
        db.execute('INSERT OR REPLACE INTO resolved_environments(project_id,directory,public,runtime_fingerprint) VALUES(?,?,?,?)',
                   (project, key, int(public), runtime['fingerprint']))
    else:
        db.execute('DELETE FROM resolved_environments WHERE project_id=?', (project,))


def _apply_package(core,uid,project,ident,remove,started_at_revision,started_runtime):
    with closing(core.connect()) as db:
        available=visible(db,uid,'package',project)
        previous=selected(db,project)
        runtime_id, fingerprint = db.execute('SELECT runtime_id,runtime_fingerprint FROM projects WHERE id=?',(project,)).fetchone()
        if started_runtime is not None and started_runtime != (runtime_id, fingerprint):
            raise SelectionChanged()
        archive=next((a for a in available if a['id']==ident),None)
        if not archive:
            raise HTTPException(404,'Archive not found in this project or the shared library.')
        check_transfer_revision(db, project, archive['name'], started_at_revision)
    wanted={a['name']:a for a in previous}
    if remove:
        if archive['name'] not in wanted or wanted[archive['name']]['id']!=ident:
            raise HTTPException(409,'This version is no longer selected.')
        del wanted[archive['name']]
    else:
        wanted[archive['name']]=archive
    records=list(wanted.values())
    runtime = project_runtime(core, runtime_id, fingerprint)
    key, public = prepare_selection(core, project, records, available, runtime)
    with core.transaction() as db:
        authorize(db,uid,'project',project)
        check_transfer_revision(db, project, archive['name'], started_at_revision)
        current=[a['id'] for a in selected(db,project)]
        if current != [a['id'] for a in previous]:
            raise HTTPException(409,'Package selections changed in another session. Reload and retry.')
        if remove:
            db.execute('DELETE FROM selected_packages WHERE project_id=? AND asset_id=?',(project,ident))
        else:
            db.execute('INSERT OR REPLACE INTO selected_packages VALUES(?,?,?)',(project,ident,archive['name']))
        # Retain the revision on deselection as well, so a select-then-remove cannot look unchanged.
        db.execute('INSERT OR REPLACE INTO package_selection_revisions(project_id,name) VALUES(?,?)',(project,archive['name']))
        if key:
            project_runtime(core, runtime_id, runtime['fingerprint'])
        record_selection(db, project, key, public, runtime)
        env={a['name']:a['version'] for a in records}
        db.execute('UPDATE projects SET env=?,updated=? WHERE id=?',(json.dumps(env),time.time(),project))
    return {'selected':[a['id'] for a in records],'env':env}


def runtime_paths(core,uid,project,expected_runtime=None):
    with closing(core.connect()) as db:
        authorize(db,uid,'project',project)
        row=db.execute('SELECT e.*, p.runtime_id,p.runtime_fingerprint AS pin FROM projects p '
                       'LEFT JOIN resolved_environments e ON p.id=e.project_id WHERE p.id=? AND p.owner=? AND p.ready=1',
                       (project,uid)).fetchone()
    if not row:
        raise HTTPException(404,'Project not found.')
    if expected_runtime and (expected_runtime['runtime_id'] != row['runtime_id'] or
                             row['pin'] and expected_runtime['runtime_fingerprint'] != row['pin']):
        raise HTTPException(409,'The project interpreter changed during launch. Retry.')
    if not row['directory']:
        return []
    if row['runtime_fingerprint']:
        project_runtime(core, row['runtime_id'], row['runtime_fingerprint'])
    path=core.libraries/('shared' if row['public'] else project)/row['directory']
    if not path.is_dir():
        raise HTTPException(503,'The selected project environment is unavailable.')
    return [str(path)]


def validate_env(core,uid,project,env):
    with closing(core.connect()) as db:
        expected={a['name']:a['version'] for a in selected(db,project)}
    if env!=expected:
        raise HTTPException(422,'Choose an imported distribution in the package library.')


def validate_cover(core,uid,project,cover):
    if cover is None or is_builtin_cover(cover):
        return
    if not isinstance(cover,dict) or set(cover)!={'image_id'}:
        raise HTTPException(422,'Select a gallery image or upload a project cover.')
    row=accessible_asset(core,uid,'image',cover['image_id'])
    if row['scope']=='project' and row['project_id']!=project:
        raise HTTPException(404,'Cover not found.')


def purge_projects(core,projects):
    for project in projects:
        with environment_operation(core,project):
            with closing(core.connect()) as db:
                ids=[a[0] for a in db.execute('SELECT id FROM assets WHERE project_id=?',(project,))]
            for ident in ids:
                (storage(core)/'files'/ident).unlink(missing_ok=True)



def reclaim_staging(core):
    """Called by the exclusive portal on startup; builds may also run in another service."""
    from .environments import cache_writer
    root = storage(core)
    for entry in (root/'tmp').iterdir():
        if re.fullmatch(r'tmp[a-z0-9_]{8}', entry.name) and not entry.is_symlink():
            if entry.is_dir():
                shutil.rmtree(entry)
            elif entry.is_file():
                entry.unlink()
    with core.transaction() as db:
        for (ident,) in db.execute('SELECT id FROM deleted_archives').fetchall():
            if re.fullmatch('[0-9a-f]{32}', ident):
                (root/'files'/ident).unlink(missing_ok=True)
                db.execute('DELETE FROM deleted_archives WHERE id=?', (ident,))
    try:
        with cache_writer(root):
            for pattern, parent in [('wheelhouse-*', root), ('*/.build-*', core.libraries)]:
                for entry in parent.glob(pattern):
                    if entry.is_dir() and not entry.is_symlink() and not entry.parent.is_symlink():
                        shutil.rmtree(entry)
    except HTTPException as error:
        if error.status_code != 429:
            raise


def delete_archive(core, uid, ident, compute):
    row = accessible_asset(core, uid, 'package', ident)
    with compute.guard(), compute.notebooks.lock, _guard_lock, core.transaction() as db:
        authorize(db, uid, row['scope'], row['project_id'])
        if any(root == core.root for root, _ in _building):
            raise HTTPException(409, 'An environment build is in progress. Retry after it finishes.')
        if db.execute('SELECT 1 FROM selected_packages WHERE asset_id=?', (ident,)).fetchone():
            raise HTTPException(409, 'A project uses this version.')
        folders = set(active_libraries(compute))
        for env in db.execute('SELECT * FROM resolved_environments'):
            if row['project_id'] and row['project_id'] != env['project_id']:
                continue
            folders.add(core.libraries / ('shared' if env['public'] else env['project_id']) / env['directory'])
        for folder in folders:
            try:
                packages = json.loads((folder/'.labcompute-environment.json').read_bytes())['packages']
                used = any(p['name']==row['name'] and p['version']==row['version'] for p in packages)
            except (OSError, ValueError, KeyError, TypeError):
                raise HTTPException(409, 'Cannot verify all project dependency references.') from None
            if used:
                raise HTTPException(409, 'A project uses this version as a dependency.')
        db.execute('INSERT OR IGNORE INTO deleted_archives(id) VALUES(?)', (ident,))
        db.execute('DELETE FROM assets WHERE id=?', (ident,))
    (storage(core)/'files'/ident).unlink(missing_ok=True)
    with core.transaction() as db:
        db.execute('DELETE FROM deleted_archives WHERE id=?', (ident,))
    return {'deleted':True}




def active_libraries(compute):
    from .compute_backends import TERMINAL
    paths={Path(v) for session in compute.notebooks.sessions.values() for v in session.get('overlays',())}
    for row in compute.rows():
        if row['state'] not in TERMINAL:
            paths.update(Path(v) for v in json.loads(row['env']))
    return paths


def collect_idle_libraries(core, compute):
    from .environments import cache_writer
    cutoff = time.time()-7*86400
    try:
        with compute.guard(), compute.notebooks.lock, _guard_lock, cache_writer(storage(core)), core.transaction() as db:
            if any(root==core.root for root, _ in _building):
                return
            keep=active_libraries(compute)
            for row in db.execute('SELECT * FROM resolved_environments'):
                keep.add(core.libraries/('shared' if row['public'] else row['project_id'])/row['directory'])
            for receipt in core.libraries.glob('*/*/.labcompute-cache-inputs.json'):
                directory=receipt.parent
                if (directory in keep or directory.stat().st_mtime>=cutoff or receipt.is_symlink() or
                        directory.is_symlink() or directory.parent.is_symlink() or not re.fullmatch('[0-9a-f]{64}',directory.name)):
                    continue
                try:
                    digests=json.loads(receipt.read_bytes())
                except (OSError, ValueError):
                    continue
                scope=directory.parent.name
                records=db.execute("SELECT digest FROM assets WHERE kind='package' AND (project_id IS NULL OR project_id=?)",(scope,))
                if isinstance(digests,list) and digests and all(isinstance(d,str) for d in digests) and set(digests)<={r[0] for r in records}:
                    shutil.rmtree(directory)
    except HTTPException as error:
        if error.status_code!=429:
            raise
