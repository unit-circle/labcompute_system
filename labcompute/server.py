"""ASGI service. Only the enumerated browser assets may be served as static content."""
import asyncio
import os
import re
from contextlib import asynccontextmanager, closing
from pathlib import Path
from urllib.parse import urlsplit

from fastapi import FastAPI, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from starlette.middleware.trustedhost import TrustedHostMiddleware

from . import assets, assets_api, compute_api, core_api, intelligence, ops
from .core import Core
from .backup import workspace_lock, writer_lock
from .web_assets import COMMON, DEMO, PROJECT_COVERS

WEB=Path(__file__).resolve().parents[1]
CSP=("default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; "
     "connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'")


class OwnerSetup(BaseModel):
    username:str=Field(min_length=2,max_length=32)
    password:str=Field(min_length=10,max_length=512)
    label:str|None=Field(default=None,max_length=64)


def file_body(method, path):
    if method == 'PUT':
        return re.fullmatch(r'/api/projects/[^/]+/file', path) is not None
    return method == 'POST' and (path in ('/api/packages/upload', '/api/gallery/upload') or
                                 re.fullmatch(r'/api/projects/[^/]+/upload', path) is not None)


class BodyLimit:
    """Bound ordinary API requests, including clients sending chunked bodies."""
    def __init__(self,app):
        self.app=app

    async def __call__(self,scope,receive,send):
        path=scope.get('path','')
        if (scope['type']!='http' or scope['method'] not in ('POST','PUT','PATCH','DELETE') or
                file_body(scope['method'], path)):
            return await self.app(scope,receive,send)
        remaining=16*1024**2
        async def bounded():
            nonlocal remaining
            message=await receive()
            remaining-=len(message.get('body',b''))
            if remaining<0:
                raise HTTPException(413,'Request body too large.')
            return message
        return await self.app(scope,bounded,send)


def create_app(root=None,*,production=None,local_setup=None):
    if production is None and os.getenv('LABCOMPUTE_MODE','development') not in ('development','production'):
        raise RuntimeError('LABCOMPUTE_MODE must be development or production.')
    live=production if production is not None else os.getenv('LABCOMPUTE_MODE','development')=='production'
    root=root or os.getenv('LABCOMPUTE_ROOT')
    if not root:
        raise RuntimeError('Set LABCOMPUTE_ROOT to a private data directory outside the checkout.')
    if Path(root).resolve()==WEB or WEB in Path(root).resolve().parents:
        raise RuntimeError('Choose a private data directory outside the source checkout.')
    if live and (not os.getenv('LABCOMPUTE_FS_HELPER') or not os.getenv('LABCOMPUTE_PUBLIC_ORIGIN')):
        raise RuntimeError('Production requires LABCOMPUTE_FS_HELPER and the canonical HTTPS LABCOMPUTE_PUBLIC_ORIGIN.')
    origin=os.getenv('LABCOMPUTE_PUBLIC_ORIGIN','').rstrip('/')
    if live:
        address=urlsplit(origin)
        if address.scheme!='https' or not address.hostname or address.username or address.password or address.path or address.query or address.fragment:
            raise RuntimeError('LABCOMPUTE_PUBLIC_ORIGIN must be an HTTPS origin.')
    directory=Path(root).resolve()
    directory.mkdir(mode=0o700,parents=True,exist_ok=True)
    with writer_lock(directory):
        private=directory/'private'
        private.mkdir(mode=0o700,exist_ok=True)
        if private.resolve()!=private:
            raise RuntimeError('The private state directory must not be a link.')
    @asynccontextmanager
    async def lifespan(app):
        with workspace_lock(directory):
            if ops.POWER_SOCKET.is_socket():
                import logging
                logging.getLogger('uvicorn.error').info('Owner power broker readiness: %s', ops.broker_power('probe'))
            try:
                yield
            finally:
                await app.state.transfer_jobs.finish()
    app=FastAPI(title='LabCompute',docs_url=None,redoc_url=None,openapi_url=None,lifespan=lifespan)
    app.state.asset_transfers=asyncio.Semaphore(3)
    from .transfer_jobs import TransferJobs
    app.state.transfer_jobs=TransferJobs()
    with workspace_lock(directory):
        store=Core(directory)
        app.state.core=store
        app.state.cookie_secure=live or origin.startswith('https://')
        assets.init_assets(store)
        assets.reclaim_staging(store)
        store.validate_env=lambda uid,p,env:assets.validate_env(store,uid,p,env)
        store.validate_cover=lambda uid,p,image:assets.validate_cover(store,uid,p,image)
        compute_api.install_compute(app)
        assets.collect_idle_libraries(store,app.state.compute)
        def cleanup(ids):
            app.state.compute.clean_projects(ids)
            assets.purge_projects(store,ids)
        store.after_delete_projects=cleanup
    for router in [core_api.router,assets_api.router,compute_api.router,ops.router,intelligence.router]:
        app.include_router(router,prefix='/api')
    hosts=['localhost','127.0.0.1','[::1]']
    if origin:
        hosts.append(urlsplit(origin).hostname)
    app.add_middleware(TrustedHostMiddleware,allowed_hosts=hosts,www_redirect=False)
    app.add_middleware(BodyLimit)

    @app.exception_handler(RequestValidationError)
    async def invalid(request,exc):
        return JSONResponse({'detail':[{'loc':v['loc'],'msg':v['msg'],'type':v['type']} for v in exc.errors()]},422)

    @app.middleware('http')
    async def boundary(request,call_next):
        unsafe=request.method not in ('GET','HEAD','OPTIONS')
        # Only the fixed server-to-server exchange has its own Bearer + one-time ticket protocol.
        bridge=request.url.path=='/api/internal/compute/hub-exchange' and bool(request.headers.get('authorization'))
        if unsafe and not bridge:
            expected=origin or str(request.base_url).rstrip('/')
            source=request.headers.get('origin')
            if (request.headers.get('X-LabCompute')!='1' or (source and source!=expected) or
                    request.headers.get('sec-fetch-site')=='cross-site'):
                return JSONResponse({'detail':'Use a same-origin LabCompute client.'},403)
        if unsafe:
            cl=request.headers.get('content-length')
            is_file_body=file_body(request.method,request.url.path)
            if cl is not None and (len(cl)>20 or not cl.isascii() or not cl.isdecimal() or (not is_file_body and int(cl)>16*1024**2)):
                return JSONResponse({'detail':'Request body too large.'},413)
            if is_file_body and request.method=='PUT':
                # FastAPI parses the complete JSON before calling the write endpoint.
                # Check file access first; the endpoint rechecks on publication.
                project_id=request.url.path.split('/')[3]
                try:
                    await run_in_threadpool(lambda: store._file_area(core_api.actor(request)['id'],project_id))
                except core_api.CoreError as exc:
                    return JSONResponse({'detail':exc.detail},exc.status_code)
        result=await call_next(request)
        result.headers.setdefault('X-Content-Type-Options','nosniff')
        result.headers.setdefault('Referrer-Policy','no-referrer')
        result.headers.setdefault('Content-Security-Policy',CSP)
        result.headers.setdefault('Cache-Control','no-store' if request.url.path.startswith('/api/') else 'no-cache')
        return result

    local_allowed=not live and (local_setup if local_setup is not None else os.getenv('LABCOMPUTE_LOCAL_SETUP')=='1')
    def setup_available(request):
        if (not local_allowed or not request.client or request.client.host not in ('127.0.0.1','::1') or
            request.url.hostname not in ('localhost','127.0.0.1','::1') or
            any(h in request.headers for h in ('forwarded','x-forwarded-for','x-forwarded-host'))):
            return False
        with closing(store.connect()) as connection:
            return not connection.execute('SELECT 1 FROM users LIMIT 1').fetchone()

    @app.get('/api/setup')
    def setup(request:Request):
        return {'available':setup_available(request)}

    @app.post('/api/setup',status_code=201)
    def first_owner(request:Request,body:OwnerSetup):
        if not setup_available(request):
            raise HTTPException(403,'Local setup is unavailable.')
        return {'user':store.bootstrap_owner(body.username,body.password,body.label)}

    @app.get('/api/health')
    def health():
        with closing(store.connect()) as db:
            db.execute('SELECT 1').fetchone()
        return {'status':'ok','mode':'production' if live else 'local'}

    @app.get('/')
    def frontend():
        return FileResponse(WEB/'live.html')

    if not live:
        @app.get('/preview/')
        def preview():
            return FileResponse(WEB/'index.html')

        @app.get('/preview/{asset}')
        def preview_asset(asset:str):
            if asset not in DEMO:
                raise HTTPException(404)
            return FileResponse(WEB/asset)

    @app.get('/project-covers/{art}.webp')
    def project_cover(art:str):
        if art not in PROJECT_COVERS:
            raise HTTPException(404)
        return FileResponse(WEB/'desktop'/'covers'/(art+'.webp'),media_type='image/webp')

    for url, asset_dir in [('/package-icons', WEB/'desktop'/'brands'), ('/ide-assets', WEB/'desktop'/'ide'/'dist')]:
        if asset_dir.is_dir():
            app.mount(url, StaticFiles(directory=asset_dir), name=url.strip('/'))
    frontend_assets=COMMON | {p.name for p in WEB.glob('live*') if p.suffix in ('.js','.css','.html')}
    @app.get('/{asset}')
    def static_asset(asset:str):
        if asset not in frontend_assets:
            raise HTTPException(404)
        return FileResponse(WEB/asset)
    return app
