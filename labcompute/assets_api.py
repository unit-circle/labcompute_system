"""Authenticated HTTP entry points for packages and project/gallery images."""
import os
import shutil
import tempfile
import time
from contextlib import closing
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel
from starlette.concurrency import run_in_threadpool

from . import assets, shared_command
from .core_api import actor, core
from .downloads import fetch_archive
from .project_environment import installed_runtime, inventory, switch_runtime

router=APIRouter()


@router.get('/runtimes/{runtime_id}/packages')
def runtime_packages(runtime_id: str, request: Request):
    actor(request)
    return installed_runtime(core(request), runtime_id)


class Import(BaseModel):
    url: str
    scope: str
    project_id: str | None = None


class Selection(BaseModel):
    package_id: str


class RuntimeChange(BaseModel):
    runtime_id: str
    previous_id: str
    previous_fingerprint: str


class Label(BaseModel):
    label: str


def listing(request,kind,project,scope):
    owner,store=actor(request)['id'],core(request)
    with closing(store.connect()) as db:
        rows=assets.visible(db,owner,kind,project,shared_only=scope=='shared')
        if kind=='image':
            return {'images':[assets.describe(r) for r in rows]}
        usage={}
        if scope=='shared':
            usage={'bytes':sum(r['size'] for r in rows),'quota':int(os.getenv('LABCOMPUTE_PACKAGE_QUOTA_BYTES',str(50*1024**3))),
                   'free':shutil.disk_usage(assets.storage(store)).free}
        return {'storage':usage,'packages':[assets.describe(r) for r in rows],
                'selected':[a['id'] for a in assets.selected(db,project) if scope!='shared' or a['scope']=='shared'] if project else []}


@router.get('/packages')
def packages(request:Request,project_id:str|None=None,scope:Literal['shared']|None=None):
    return listing(request,'package',project_id,scope)


@router.get('/projects/{project_id}/environment')
def environment(request: Request, project_id: str):
    return inventory(core(request), actor(request)['id'], project_id)


@router.put('/projects/{project_id}/environment/runtime')
def change_runtime(request: Request, project_id: str, body: RuntimeChange):
    return switch_runtime(core(request), actor(request)['id'], project_id, body.runtime_id,
                          body.previous_id, body.previous_fingerprint)


@router.get('/gallery')
def gallery(request:Request,project_id:str|None=None,scope:Literal['shared']|None=None):
    return listing(request,'image',project_id,scope)


async def receive(request,scope,project,kind,filename,source,label='',url=None):
    slots=request.app.state.asset_transfers
    if slots.locked():
        raise HTTPException(429,'Other transfers are in progress. Retry shortly.')
    async with slots:
        return await _receive(request.app, actor(request)['id'], scope, project, kind, filename, source,
                              label, url, stream=request.stream())


async def _receive(app,uid,scope,project,kind,filename,source,label,url,command=None,stream=None,job=None):
    store=app.state.core
    root=assets.storage(store)
    if time.monotonic() >= getattr(app.state,'next_library_cleanup',0):
        app.state.next_library_cleanup=time.monotonic()+3600
        await run_in_threadpool(assets.collect_idle_libraries,store,app.state.compute)
    with closing(store.connect()) as db:
        db.execute('BEGIN')
        account_created=assets.authorize(db,uid,scope,project,account_created=job.owner[1] if job else None)
        revision, runtime = None, None
        if kind=='package' and scope=='project':
            revision=assets.current_selection_revision(db)
            runtime=tuple(db.execute('SELECT runtime_id,runtime_fingerprint FROM projects WHERE id=?',(project,)).fetchone())
    limit=int(os.getenv('LABCOMPUTE_MAX_PACKAGE_BYTES',str(8*1024**3))) if kind=='package' else 16*1024**2
    reserve=int(os.getenv('LABCOMPUTE_DISK_RESERVE_BYTES',str(256*1024**2)))
    headroom=shutil.disk_usage(root).free-reserve
    if headroom<=0:
        raise HTTPException(507,'Insufficient free storage for a transfer.')
    limit=min(limit,headroom)
    fd,raw=tempfile.mkstemp(dir=root/'tmp')
    path=Path(raw)
    try:
        with os.fdopen(fd,'wb') as f:
            if url is None and command is None:
                size=0
                async for chunk in stream:
                    size+=len(chunk)
                    if size>limit:
                        raise HTTPException(413,'File is too large.')
                    if chunk:
                        await run_in_threadpool(f.write,chunk)
                if not size:
                    raise HTTPException(422,'Empty file.')
        expected = None
        if command is not None:
            url, expected = command.url, command.digest
            with closing(store.connect()) as db:
                existing = db.execute("SELECT * FROM assets WHERE scope='shared' AND kind='package' AND filename=? AND digest=?",
                                      (command.filename, expected)).fetchone()
            if existing and (root/'files'/existing['id']).is_file():
                if job:
                    job.phase('reused', command.filename)
                return {'package':assets.describe(existing),'applied':False,'preparation_error':None}
        if url is not None:
            callbacks={}
            if command is not None:
                callbacks['retry'] = True
            if job:
                job.phase('downloading', filename)
                callbacks['progress']=job.progress
                if command is None:
                    callbacks['on_filename']=lambda name: job.phase('downloading',name,file=name)
            filename=await run_in_threadpool(fetch_archive,url,path,limit,**callbacks)
        if expected:
            if job:
                job.phase('verifying',filename)
            await run_in_threadpool(shared_command.verify, path, expected)
        if job:
            job.phase('storing', filename, file=filename)
        record=await run_in_threadpool(assets.put,store,uid,scope,project,kind,path,filename,source,label,
                                       account_created=account_created)
        if job:
            job.phase('saved', filename)
    except OSError as error:
        if error.errno==28:
            raise HTTPException(507,'Insufficient storage.') from None
        raise
    finally:
        path.unlink(missing_ok=True)
    if kind=='image':
        return record
    answer={'package':record,'applied':False,'preparation_error':None}
    if scope=='project':
        if job:
            job.phase('preparing', filename)
        try:
            await run_in_threadpool(assets.apply_package,store,uid,project,record['id'],started_at_revision=revision,started_runtime=runtime)
            answer['applied']=True
        except assets.SelectionChanged as error:
            answer['preparation_error']=error.detail
            answer['selection_changed']=True
        except HTTPException as error:
            if error.status_code not in (409,413,422,429,503,507):
                raise
            answer['preparation_error']=error.detail
    return answer


class SharedCommand(BaseModel):
    command: str


@router.post('/packages/command', status_code=201)
async def install_shared(request: Request, body: SharedCommand):
    store, uid = core(request), actor(request)['id']
    with closing(store.connect()) as db:
        assets.authorize(db, uid, 'shared', None)
    if len(body.command) > 512:
        raise HTTPException(422, 'Command is too long.')
    slots = request.app.state.asset_transfers
    if slots.locked():
        raise HTTPException(429, 'Other transfers are in progress. Retry shortly.')
    async with slots:
        return await run_command(request.app, uid, body.command)


async def run_command(app, uid, command, job=None):
    options = {}
    if job:
        job.phase('resolving')
        options['on_resolve'] = lambda name: job.phase('resolving', name)
    names = await run_in_threadpool(shared_command.plan, command, assets.storage(app.state.core)/'tmp', **options)
    records = []
    for index, spec in enumerate(names, 1):
        if job:
            job.phase('file', spec.filename, file=spec.filename, index=index, count=len(names),
                      received=0, total=None, speed=0)
        try:
            result = await _receive(app, uid, 'shared', None, 'package', spec.filename, 'command', '', None, spec, job=job)
        except HTTPException as error:
            if records and not job:
                saved = ', '.join(record['filename'] for record in records)
                raise HTTPException(error.status_code, f"Saved: {saved}. {spec.name}: {error.detail}") from None
            raise
        records.append(result['package'])
    return {**result, 'packages': records}


def transfer_owner(db, uid):
    row = db.execute('SELECT created FROM users WHERE id=? AND enabled=1 AND deleting=0', (uid,)).fetchone()
    if not row:
        raise HTTPException(401, 'Sign in to continue.')
    return uid, row['created']


@router.get('/packages/transfers')
async def package_transfers(request: Request):
    user = actor(request)
    with closing(core(request).connect()) as db:
        owner = transfer_owner(db, user['id'])
        projects = {row[0] for row in db.execute('SELECT id FROM projects WHERE owner=? AND ready=1', (user['id'],))}
    return {'jobs':request.app.state.transfer_jobs.visible(owner, user['role'] in ('owner','admin'), projects)}


@router.post('/packages/transfers/command', status_code=202)
async def start_command(request: Request, body: SharedCommand):
    app, uid = request.app, actor(request)['id']
    with closing(core(request).connect()) as db:
        owner = uid, assets.authorize(db, uid, 'shared', None)
    if len(body.command)>512:
        raise HTTPException(422, 'Command is too long.')
    shared_command.requirements(body.command)
    return await app.state.transfer_jobs.start(app.state.asset_transfers, owner, body.command, None,
                                              lambda job: run_command(app, uid, body.command, job))


@router.post('/packages/transfers/import', status_code=202)
async def start_import(request: Request, body: Import):
    app, uid = request.app, actor(request)['id']
    with closing(core(request).connect()) as db:
        owner = uid, assets.authorize(db, uid, body.scope, body.project_id)
    async def run(job):
        job.phase('file', index=1, count=1)
        result = await _receive(app, uid, body.scope, body.project_id, 'package', '', 'url', '', body.url, job=job)
        if result['preparation_error']:
            job.phase('warning', result['preparation_error'])
    return await app.state.transfer_jobs.start(app.state.asset_transfers, owner, '', body.project_id, run)


@router.post('/packages/upload',status_code=201)
async def upload_package(request:Request,scope:str,filename:str,project_id:str|None=None):
    return await receive(request,scope,project_id,'package',filename,'upload')


@router.post('/packages/import',status_code=201)
async def import_package(request:Request,body:Import):
    # Query strings in signed download URLs must stay out of persisted metadata and logs.
    return await receive(request,body.scope,body.project_id,'package','','url',url=body.url)


@router.post('/gallery/upload',status_code=201)
async def upload_image(request:Request,scope:str,filename:str,project_id:str|None=None,label:str=''):
    return await receive(request,scope,project_id,'image',filename,'upload',label)


@router.post('/projects/{project_id}/packages')
def apply(request:Request,project_id:str,body:Selection):
    return assets.apply_package(core(request),actor(request)['id'],project_id,body.package_id)


@router.delete('/projects/{project_id}/packages/{ident}')
def deselect(request:Request,project_id:str,ident:str):
    return assets.apply_package(core(request),actor(request)['id'],project_id,ident,remove=True)


def content(request,kind,ident):
    store,uid=core(request),actor(request)['id']
    record=assets.accessible_asset(store,uid,kind,ident)
    path=assets.storage(store)/'files'/record['id']
    if not path.is_file():
        raise HTTPException(410,'The stored file is unavailable.')
    return FileResponse(path,media_type=record['media'],filename=record['filename'],
                        content_disposition_type='inline' if kind=='image' else 'attachment',
                        headers={'Content-Security-Policy':"default-src 'none'; sandbox",'Cache-Control':'private, no-store',
                                 'X-Content-Type-Options':'nosniff'})


@router.delete('/packages/{ident}')
def delete_archive(request:Request,ident:str):
    return assets.delete_archive(core(request),actor(request)['id'],ident,request.app.state.compute)


@router.get('/packages/{ident}/download')
def download_package(request:Request,ident:str):
    return content(request,'package',ident)


@router.get('/gallery/{ident}/content')
def gallery_content(request:Request,ident:str):
    return content(request,'image',ident)


@router.patch('/gallery/{ident}')
def rename(request:Request,ident:str,body:Label):
    store,uid=core(request),actor(request)['id']
    row=assets.accessible_asset(store,uid,'image',ident)
    with store.transaction() as db:
        assets.authorize(db,uid,row['scope'],row['project_id'])
        db.execute('UPDATE assets SET name=? WHERE id=?',(assets.clean_label(body.label),ident))
    return assets.describe(assets.accessible_asset(store,uid,'image',ident))


@router.delete('/gallery/{ident}',status_code=200)
def remove_image(request:Request,ident:str):
    store,uid=core(request),actor(request)['id']
    row=assets.accessible_asset(store,uid,'image',ident)
    with store.transaction() as db:
        assets.authorize(db,uid,row['scope'],row['project_id'])
        if db.execute("SELECT 1 FROM projects WHERE json_extract(cover,'$.image_id')=?",(ident,)).fetchone():
            raise HTTPException(409,'This image is in use as a project cover.')
        db.execute('DELETE FROM assets WHERE id=?',(ident,))
    (assets.storage(store)/'files'/ident).unlink(missing_ok=True)
    return {'deleted':True}
