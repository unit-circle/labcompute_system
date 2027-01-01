"""Operator-only systemd and Portainer controls. Only provisioned resources are addressable."""
from contextlib import closing, contextmanager

import ctypes
import hashlib
import heapq
import json
import math
import os
import platform
import re
import shutil
import socket
import stat
import subprocess
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request as URLRequest, build_opener

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel, ConfigDict, SecretStr, StrictBool

from .core_api import actor,core
from .network import NetworkSampler
from .power import snapshot as power_snapshot
from .performance import Performance

router=APIRouter()

performance_sampler = Performance()
network_sampler=NetworkSampler()
MANAGED_LABEL='org.labcompute.managed'
PLATFORM_LABEL='org.labcompute.role'


def manager(request):
    user=actor(request)
    if user['role'] not in ('owner','admin'):
        raise HTTPException(403,'Server management requires an administrator.')
    return user


def audit(request,user,operation,target):
    store=core(request)
    with store.transaction() as db:
        role=db.execute('SELECT role FROM users WHERE id=? AND enabled=1',(user['id'],)).fetchone()
        if not role or role[0] not in ('owner','admin'):
            raise HTTPException(403,'Your administrator privileges are no longer active.')
        if operation.startswith('power.') and operation.endswith('.requested') and role[0] != 'owner':
            raise HTTPException(403,'Only the workspace owner can shut down or reboot the host.')
        db.execute("INSERT INTO audit_core(created,actor,action,target) VALUES(strftime('%s','now'),?,?,?)",
                   (user['id'],operation,target))


@contextmanager
def operation(request,user,name,target):
    audit(request,user,name+'.requested',target)
    try:
        yield
    except Exception:
        audit(request,user,name+'.failed',target)
        raise
    else:
        audit(request,user,name+'.accepted',target)


from .storage import snapshot as storage_snapshot


def node_info(root):
    disk=shutil.disk_usage(root)
    memory=available=None
    path=Path('/proc/meminfo')
    if path.is_file():
        info={k:int(v.strip().split()[0])*1024 for k,v in (l.split(':',1) for l in path.read_text().splitlines())}
        memory,available=info.get('MemTotal'),info.get('MemAvailable')
    elif os.name=='nt':
        class Memory(ctypes.Structure):
            _fields_=[('length',ctypes.c_ulong),('load',ctypes.c_ulong)]+[(k,ctypes.c_ulonglong) for k in
                ('physical','available','page','page_free','virtual','virtual_free','extended')]
        info=Memory()
        info.length=ctypes.sizeof(info)
        if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(info)):
            memory,available=info.physical,info.available
    network=network_sampler.sample()
    try:
        distribution = platform.freedesktop_os_release().get('PRETTY_NAME') or platform.system()
    except (OSError, AttributeError):
        distribution = platform.system()
    return {'hostname':socket.gethostname(),'platform':distribution,'kernel':platform.release(),'cpu_count':os.cpu_count(),
            'memory_bytes':memory,'memory_available_bytes':available,
            'load_averages':list(os.getloadavg()) if hasattr(os,'getloadavg') else None,
            'storage':storage_snapshot(root), 'disk':{'total':disk.total,'used':disk.used,'free':disk.free},'network':network['network'],
            'network_sampled_at':network['sampled_at'],'network_sample_interval_seconds':network['sample_interval_seconds']}


def units():
    return sorted({s for s in os.getenv('LABCOMPUTE_SERVICE_UNITS','').split(',') if re.fullmatch(r'[A-Za-z0-9_.@-]+\.service',s)})


def systemd():
    return platform.system()=='Linux' and Path('/run/systemd/system').is_dir() and bool(shutil.which('systemctl'))


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs):
        return None


class Portainer:
    def __init__(self):
        self.base=os.getenv('LABCOMPUTE_PORTAINER_URL','').rstrip('/')
        self.endpoint=os.getenv('LABCOMPUTE_PORTAINER_ENDPOINT','')
        self.key_file=os.getenv('LABCOMPUTE_PORTAINER_KEY_FILE','')

    @property
    def enabled(self):
        p=urlsplit(self.base)
        secure=p.scheme=='https' or (p.scheme=='http' and p.hostname in ('localhost','127.0.0.1','::1'))
        return bool(secure and p.hostname and not p.username and not p.password and not p.query and not p.fragment
                    and self.endpoint.isdecimal() and self.key_file)

    def call(self,method,path,body=None):
        if not self.enabled:
            raise HTTPException(503,'Portainer is not configured.')
        try:
            key=Path(self.key_file).read_text().strip()
            req=URLRequest(self.base+'/api/endpoints/'+self.endpoint+'/docker'+path, method=method,
                           data=json.dumps(body).encode() if body is not None else None,
                           headers={'X-API-Key':key,'Accept':'application/json','Content-Type':'application/json'})
            with build_opener(ProxyHandler({}),NoRedirect()).open(req,timeout=8) as response:
                result=response.read(8*1024**2+1)
                if len(result)>8*1024**2:
                    raise ValueError
                return json.loads(result) if result else None
        except HTTPError as e:
            if e.code==404:
                raise HTTPException(404,'Container or endpoint not found.') from None
            if e.code in (304,409):
                raise HTTPException(409,'The container is already in that state or its name is in use.') from None
            raise HTTPException(502,f'Portainer returned HTTP {e.code}.') from None
        except (URLError,OSError,ValueError):
            raise HTTPException(503,'Portainer is unreachable or its credential is unavailable.') from None

    def containers(self):
        labels=[MANAGED_LABEL+'=1',PLATFORM_LABEL+'=platform']
        data=self.call('GET','/containers/json?'+urlencode({'all':'1','filters':json.dumps({'label':labels})}))
        if not isinstance(data,list):
            raise HTTPException(502,'Portainer returned an invalid container inventory.')
        return [{'id':i['Id'],'name':(i.get('Names') or [''])[0].lstrip('/'),'image':image_ref(i.get('Image')) or image_digest(i.get('ImageID')),
                 'image_id':image_digest(i.get('ImageID')),'state':i.get('State')}
                for i in data if isinstance(i,dict) and isinstance(i.get('Id'),str)
                and re.fullmatch('[a-f0-9]{64}',i['Id']) and managed(i.get('Labels'))]

    def managed_info(self,ident):
        if not re.fullmatch('[a-f0-9]{64}',ident):
            raise HTTPException(404,'Managed container not found.')
        info=self.call('GET','/containers/'+ident+'/json')
        if (not isinstance(info,dict) or info.get('Id')!=ident or not isinstance(info.get('Config'),dict)
                or not managed(info['Config'].get('Labels'))):
            raise HTTPException(404,'Managed container not found.')
        return info

    def operate(self,ident,action):
        if action not in ('start','stop'):
            raise HTTPException(404,'Unknown action.')
        self.managed_info(ident)
        self.call('POST','/containers/'+ident+'/'+action)

    def image_info(self,key):
        if not re.fullmatch('[a-f0-9]{64}',key):
            raise HTTPException(404,'Managed image not found.')
        entry=next((i for i in managed_images(self.containers(),templates()) if i['key']==key),None)
        if entry is None:
            raise HTTPException(404,'Managed image not found.')
        if not entry['id'] and not entry['templates']:
            raise HTTPException(503,'Portainer did not supply an immutable image ID for this container.')
        ref=entry['id'] or entry['reference']
        try:
            info=self.call('GET','/images/'+quote(ref,safe='')+'/json')
        except HTTPException as e:
            if e.status_code==404:
                raise HTTPException(404,'The referenced image is unavailable on the managed endpoint.') from None
            raise
        if not isinstance(info,dict) or not image_digest(info.get('Id')) or entry['id'] and entry['id']!=info['Id']:
            raise HTTPException(502,'Portainer returned incomplete image metadata.')
        return {**entry,'id':info['Id'],'os':short_platform(info.get('Os')),'architecture':short_platform(info.get('Architecture')),
                'created':info.get('Created') if isinstance(info.get('Created'),str) and re.fullmatch(r'[0-9TtZz:.+ -]{4,48}',info['Created']) else None,
                'size':info.get('Size') if type(info.get('Size')) is int and info['Size']>=0 else None}


def managed(labels):
    return isinstance(labels,dict) and labels.get(MANAGED_LABEL)=='1' and labels.get(PLATFORM_LABEL)=='platform'


def short_platform(value):
    return value if isinstance(value,str) and re.fullmatch(r'[A-Za-z0-9_.-]{1,40}',value) else None


def image_digest(value):
    return value if isinstance(value,str) and re.fullmatch(r'sha256:[a-f0-9]{64}',value) else None


def image_ref(value):
    if (not isinstance(value,str) or len(value)>512 or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9./:@_-]*',value)
            or any(p in ('','.','..') for p in value.split('/'))):
        return None
    return value


def managed_images(containers,catalog):
    """The inventory is built from scoped references, never a global Docker image listing."""
    result={}
    def add(reference,digest,kind,name):
        if not reference:
            return
        key=hashlib.sha256((reference+'\0'+(digest or '')).encode()).hexdigest()
        item=result.setdefault(key,{'key':key,'reference':reference,'id':digest,'containers':[],'templates':[]})
        if name not in item[kind]:
            item[kind].append(name)
    for container in containers:
        add(container['image'],container['image_id'],'containers',container['name'])
    for template,spec in catalog.items():
        reference=image_ref(spec['image'])
        matching=[item for item in result.values() if item['reference']==reference]
        if matching:
            for item in matching:
                item['templates'].append(template)
        else:
            add(reference,None,'templates',template)
    return sorted(result.values(),key=lambda i:(i['reference'],i['id'] or ''))


_GPU_UUID=r'[A-Fa-f0-9]{8}(?:-[A-Fa-f0-9]{4}){3}-[A-Fa-f0-9]{12}'
_DEVICE_ID=re.compile(r'(?:[0-9]{1,5}(?::[0-9]{1,5})?|GPU-(?:'+_GPU_UUID+r'|[0-9A-Fa-f]{8})|MIG-'+_GPU_UUID+r'|MIG-GPU-'+_GPU_UUID+r'/[0-9]{1,5}/[0-9]{1,5})')
_CDI_PREFIX='nvidia.com/gpu='


def device_selection(source,ids,conditional=False):
    if not isinstance(ids,list) or len(ids)>256 or any(not isinstance(v,str) for v in ids):
        return {'source':source,'mode':'unknown'}
    values=[v.strip().removeprefix(_CDI_PREFIX) for v in ids]
    if len(values)==1 and values[0]=='all':
        mode='all'
    elif len(values)==1 and values[0] in ('','none','void'):
        mode='none'
    elif values and all(_DEVICE_ID.fullmatch(v) for v in values):
        return {'source':source,'mode':'devices','devices':list(dict.fromkeys(values)),'conditional':conditional}
    else:
        mode='unknown'
    return {'source':source,'mode':mode,'conditional':conditional}


def gpu_bindings(info):
    host,config=info.get('HostConfig'),info.get('Config') or {}
    if not isinstance(host,dict):
        return {'status':'unknown','bindings':[]}
    bindings=[]
    incomplete=('DeviceRequests' not in host or 'Devices' not in host or 'Env' not in config or
                bool(host.get('Privileged')) or bool(host.get('DeviceCgroupRules')))
    requests=host.get('DeviceRequests') or []
    if not isinstance(requests,list):
        requests=[]
        incomplete=True
    for req in requests:
        if not isinstance(req,dict):
            incomplete=True
            continue
        driver=req.get('Driver','')
        ids=req.get('DeviceIDs') or []
        groups=req.get('Capabilities') or []
        gpu_cap=isinstance(groups,list) and any(isinstance(options,list) and 'gpu' in options for options in groups)
        if driver=='cdi':
            if not isinstance(ids,list):
                incomplete=True
                continue
            gpu_ids=[i for i in ids if isinstance(i,str) and i.startswith(_CDI_PREFIX)]
            if gpu_ids:
                bindings.append(device_selection('cdi',gpu_ids))
            continue
        if driver!='nvidia' and not gpu_cap:
            continue
        if ids:
            bindings.append(device_selection('docker',ids))
        else:
            count=req.get('Count')
            if type(count) is int and count>0:
                bindings.append({'source':'docker','mode':'count','count':count})
            else:
                mode='all' if type(count) is int and count==-1 else 'none' if type(count) is int and count==0 else 'unknown'
                bindings.append({'source':'docker','mode':mode})
    devices=host.get('Devices') or []
    if not isinstance(devices,list):
        devices=[]
        incomplete=True
    for item in devices:
        name=item.get('PathOnHost') if isinstance(item,dict) else None
        if not isinstance(name,str):
            incomplete=True
        elif name.startswith(_CDI_PREFIX):
            bindings.append(device_selection('cdi',[name]))
        else:
            mapped=re.fullmatch(r'/dev/nvidia([0-9]{1,5})',name)
            if mapped:
                bindings.append(device_selection('device-node',[mapped[1]]))
            elif name.startswith(('/dev/dri','/dev/kfd','/dev/nvidia-caps')):
                incomplete=True
    # A broad /dev bind can provide devices that are not in DeviceRequests.
    # No source/destination path is returned to the caller.
    for mount in info.get('Mounts') or []:
        if isinstance(mount,dict):
            source=mount.get('Source')
            if source in ('/','/dev') or mount.get('Destination')=='/dev':
                incomplete=True
            elif isinstance(source,str):
                mapped=re.fullmatch(r'/dev/nvidia([0-9]{1,5})',source)
                if mapped:
                    bindings.append(device_selection('device-node',[mapped[1]]))
                elif source.startswith(('/dev/dri','/dev/kfd','/dev/nvidia-caps')):
                    incomplete=True
    environ=config.get('Env') or []
    if not isinstance(environ,list):
        incomplete=True
    else:
        selectors=[s.split('=',1)[1] for s in environ if isinstance(s,str) and s.startswith('NVIDIA_VISIBLE_DEVICES=')]
        if len(selectors)==1:
            # The image can carry this setting even when the Toolkit is inactive.
            bindings.append(device_selection('toolkit',selectors[0].split(','),conditional=host.get('Runtime')!='nvidia'))
        elif len(selectors)>1:
            incomplete=True
    incomplete=incomplete or any(b['mode']=='unknown' for b in bindings)
    positive=any(b['mode'] in ('all','count','devices') and not b.get('conditional') for b in bindings)
    conditional=any(b.get('conditional') and b['mode']!='none' for b in bindings)
    status=('partial' if incomplete else 'configured') if positive else 'unknown' if incomplete else 'conditional' if conditional else 'none'
    return {'status':status,'bindings':bindings}


def templates():
    location=os.getenv('LABCOMPUTE_CONTAINER_TEMPLATES','')
    if not location:
        return {}
    try:
        data=json.loads(Path(location).read_text(encoding='utf-8'))
        if not isinstance(data,dict):
            raise ValueError
        for name,v in data.items():
            if (not re.fullmatch(r'[a-z0-9_-]{1,48}',name) or not isinstance(v,dict)
                    or not re.fullmatch(r'[A-Za-z0-9./:_-]+@sha256:[0-9a-f]{64}',v['image'])
                    or not isinstance(v.get('command',[]),list) or not all(isinstance(w,str) for w in v.get('command',[]))):
                raise ValueError
            cpus = v.get('cpu_limit', 1)
            memory = v.get('memory_bytes', 512 * 1024**2)
            if (type(cpus) not in (int, float) or not math.isfinite(cpus) or
                    not 1 <= cpus * 1_000_000_000 < 2**63 or
                    type(memory) is not int or not 6 * 1024**2 <= memory < 2**63):
                raise ValueError
            v['nano_cpus'] = round(cpus * 1_000_000_000)
            v['memory_bytes'] = memory
        return data
    except (ValueError,KeyError,OSError,TypeError,OverflowError):
        raise HTTPException(503,'The container template configuration is invalid.') from None


def links(keys):
    out={}
    for k in keys:
        value=os.getenv('LABCOMPUTE_'+k.upper()+'_LINK','')
        p=urlsplit(value)
        if p.scheme=='https' and p.hostname and not p.username and not p.password:
            out[k]=value
    return out


@router.get('/integrations')
def member_links(request:Request):
    actor(request)
    return links(['ondemand'])


def _capacity(path):
    try:
        usage = shutil.disk_usage(path)._asdict()
        if os.name == 'posix':
            directory = Path(path).resolve(strict=True)
            for parent in (directory, *directory.parents):
                if parent.is_mount():
                    usage['mount'] = str(parent)
                    break
        return usage
    except OSError:
        return None


def _personal_workspace():
    """Opt-in inventory only. No credentials, client paths or arbitrary service names."""
    configured = os.getenv('LABCOMPUTE_PERSONAL_ROOT', '')
    if not configured or not Path(configured).is_absolute():
        return None
    root = Path(configured)
    port = os.getenv('LABCOMPUTE_PERSONAL_LOCAL_PORT', '')
    result = {'root': str(root), 'capacity': _capacity(root), 'state': 'unknown',
              'local_port': int(port) if re.fullmatch('[0-9]{1,5}', port) and 0 < int(port) <= 65535 else None,
              'folders': [key for key in ('projects','notebooks','datasets','models','runs','environments','packages','cache')
                          if (root/key).is_dir() and not (root/key).is_symlink()]}
    try:
        status = subprocess.run(['systemctl','--user','show','labserver-jupyter.service',
                                 '--property=ActiveState,UnitFileState'], timeout=2, capture_output=True, text=True)
        if not status.returncode:
            props = dict(line.split('=',1) for line in status.stdout.splitlines() if '=' in line)
            result['state'] = props.get('ActiveState') or 'unknown'
            result['startup'] = props.get('UnitFileState') or 'unknown'
    except (OSError, subprocess.TimeoutExpired):
        pass
    return result


@router.get('/ops/workspace')
def workspace_status(request: Request):
    user = manager(request)
    store = core(request)
    compute = request.app.state.compute
    result = {'project_volume': _capacity(store.homes),
              'isolated': bool(store.fs_helper),
              'ssh_notebooks': bool(compute.notebooks.available),
              'slurm': bool(compute.slurm.available),
              'hub': bool(compute.hub.available)}
    if user['role'] == 'owner' and store.personal_access(user['id']):
        result['system_files'] = _system_browser_available()
        result['personal'] = _personal_workspace()
        if result['personal'] and os.getenv('LABCOMPUTE_PERSONAL_FILES') == '1':
            from .core import PERSONAL_AREAS
            result['personal']['file_areas'] = [key for key in PERSONAL_AREAS if key in result['personal']['folders']]
    return result


def _system_browser_available():
    return (os.getenv('LABCOMPUTE_SYSTEM_FILES') == '1' and platform.system() == 'Linux'
            and hasattr(os, 'O_NOFOLLOW') and os.scandir in os.supports_fd)


@contextmanager
def _system_directory(path):
    """Walk one directory at a time. Never follow user-controlled links or open files."""
    flags = os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC
    fd = os.open('/', flags | (os.O_PATH if path.parts[1:] else os.O_RDONLY))
    try:
        for index, part in enumerate(path.parts[1:], 1):
            access = os.O_RDONLY if index == len(path.parts) - 1 else os.O_PATH
            child = os.open(part, flags | access, dir_fd=fd)
            os.close(fd)
            fd = child
        yield fd
    finally:
        os.close(fd)


def _system_page(directory, after, query, hidden, folders, allowed_names=None, protected=()):
    # Keep at most one page of names in memory, even on large dataset volumes.
    needle = query.casefold()

    def candidates(items):
        for entry in items:
            name = entry.name
            if name in protected or (allowed_names is not None and name not in allowed_names):
                continue
            if name <= after or (not hidden and name.startswith('.')) or needle not in name.casefold():
                continue
            try:
                name.encode('utf-8')
            except UnicodeEncodeError:
                continue
            if folders:
                try:
                    if not entry.is_dir(follow_symlinks=False):
                        continue
                except OSError:
                    continue
            yield name, entry

    with os.scandir(directory) as items:
        page = heapq.nsmallest(501, candidates(items))
        rows = []
        for name, entry in page[:500]:
            try:
                info = entry.stat(follow_symlinks=False)
            except FileNotFoundError:
                continue
            except OSError:
                rows.append(dict(name=name, kind='unknown', mode=None, size=None, mtime=None))
                continue
            mode = info.st_mode
            kind = ('folder' if stat.S_ISDIR(mode) else 'file' if stat.S_ISREG(mode) else
                    'link' if stat.S_ISLNK(mode) else 'special')
            rows.append(dict(name=name, kind=kind, mode=stat.filemode(mode),
                             size=info.st_size if kind == 'file' else None, mtime=info.st_mtime))
    return {'entries': rows, 'next': page[499][0] if len(page) > 500 else None}


def _workspace_directory(store, requested, uid):
    # The configured display alias was verified against homes when Core started.
    # Translate it to the canonical store path without following filesystem links.
    target = requested
    if requested.is_relative_to(store.display_homes):
        target = store.homes / requested.relative_to(store.display_homes)
    if '.labcompute-drives' in target.parts or any(target.is_relative_to(d.root) for d in store.drive_config().values()):
        raise HTTPException(403, 'Protected data drive directory.')
    if not target.is_relative_to(store.root):
        return target, None
    allowed = {store.root: {store.homes.name, store.libraries.name},
               store.homes: {uid}, store.libraries: {'shared'}}
    if target in allowed:
        return target, allowed[target]
    if target.is_relative_to(store.homes / uid) or target.is_relative_to(store.libraries / 'shared'):
        return target, None
    raise HTTPException(403, 'Protected workspace directory.')


@router.get('/ops/directories')
def system_directories(request: Request, path: str = '/', after: str = '', q: str = '',
                       hidden: bool = True, folders: bool = False):
    """Read-only host metadata. Existing project and personal file APIs remain scoped."""
    user = manager(request)
    store = core(request)
    if user['role'] != 'owner' or not store.personal_access(user['id']):
        raise HTTPException(403, 'Host directories require the bound workspace owner.')
    if not _system_browser_available():
        raise HTTPException(404, 'Host directory browser unavailable.')
    if (not path.startswith('/') or '\0' in path or '..' in path.split('/') or
            len(path.encode()) > 4096 or len(q) > 255 or len(after) > 255):
        raise HTTPException(422, 'Invalid absolute directory path.')
    requested = Path('/' + path.lstrip('/'))
    target, allowed = _workspace_directory(store, requested, user['id'])
    protected = {'.labcompute-drives'} | {d.root.name for d in store.drive_config().values() if d.root.parent == target}
    try:
        with _system_directory(target) as directory:
            page = _system_page(directory, after, q, hidden, folders, allowed, protected)
    except (FileNotFoundError, NotADirectoryError):
        raise HTTPException(404, 'Directory unavailable or symbolic link.') from None
    except PermissionError:
        raise HTTPException(403, 'Directory access denied.') from None
    except OSError:
        raise HTTPException(400, 'Unable to list this directory.') from None
    if store.display_homes.parent == requested and store.display_homes != store.homes:
        for entry in page['entries']:
            if entry['name'] == store.display_homes.name and entry['kind'] == 'link':
                entry['kind'] = 'folder'
    return {'path': str(requested), **page}


@router.get('/ops/performance')
def performance(request:Request):
    manager(request)
    return performance_sampler.snapshot(request.app.state.gpu_software, core(request).homes)


@router.get('/ops/network')
def network(request:Request):
    manager(request)
    return network_sampler.sample()


@router.get('/ops')
def summary(request:Request):
    user=manager(request)
    adapter=Portainer()
    services,containers,available,errors=[],[],{},{}
    ready=systemd()
    if ready:
        for unit in units():
            try:
                r=subprocess.run(['systemctl','show','-p','ActiveState','--value','--',unit],
                                 capture_output=True,text=True,timeout=3,check=False)
                services.append({'unit':unit,'state':r.stdout.strip() if not r.returncode else 'unknown'})
            except (OSError,subprocess.TimeoutExpired):
                services.append({'unit':unit,'state':'unknown'})
    if adapter.enabled:
        try:
            containers=adapter.containers()
            available=templates()
        except HTTPException as error:
            errors['portainer']=error.detail
    with closing(core(request).connect()) as db:
        history=[dict(r) for r in db.execute("""SELECT seq,created,actor,action,target FROM audit_core
                 WHERE action LIKE 'service.%' OR action LIKE 'container.%' OR action LIKE 'power.%'
                 OR action IN ('account.create','account.role','account.enable','account.disable','account.delete',
                               'account.transfer','account.transfer.failed','personal.bind')
                 ORDER BY seq DESC LIMIT 50""")]
    uses_broker=user['role']=='owner' and POWER_SOCKET.is_socket()
    power_enabled=user['role']=='owner' and power_ready(ready,uses_broker)
    return {'power_telemetry':power_snapshot(),'audit':history,'node':node_info(core(request).homes),'services':services,'containers':containers,
            'images':managed_images(containers,available),
            'capabilities':{'invitation':user['role']=='owner' and invitation_file().is_file(),'systemd':ready,'portainer':adapter.enabled and 'portainer' not in errors,
                            'power_password':uses_broker,
                            'poweroff_confirm_only':power_enabled and (not uses_broker or broker_power('probe-confirmed-poweroff')),
                            'power':power_enabled},
            'templates':[{'id':k,'image':v['image']} for k,v in available.items()],
            'errors':errors,'links':links(['cockpit','grafana','ondemand'])}


@router.get('/ops/containers/{ident}')
def container_detail(request:Request,ident:str):
    manager(request)
    info=Portainer().managed_info(ident)
    return {'id':ident,'name':str(info.get('Name','')).lstrip('/'),'image':image_ref(info['Config'].get('Image')),
            'image_id':image_digest(info.get('Image')),'gpu':gpu_bindings(info)}


@router.get('/ops/images/{key}')
def image_detail(request:Request,key:str):
    manager(request)
    return Portainer().image_info(key)


POWER_SOCKET = Path('/run/labcompute-owner-power.sock')


def broker_power(action,password=''):
    try:
        with socket.socket(socket.AF_UNIX,socket.SOCK_STREAM) as peer:
            peer.settimeout(5)
            peer.connect(str(POWER_SOCKET))
            peer.sendall(json.dumps({'action':action,'password':password}).encode()+b'\n')
            with peer.makefile('rb') as reply:
                return reply.readline(16)==b'OK\n'
    except OSError:
        return False


def power_ready(ready,uses_broker):
    if not ready:
        return False
    if uses_broker:
        return broker_power('probe')
    return os.getenv('LABCOMPUTE_ALLOW_POWER')=='1'


def systemctl(*args):
    if not systemd():
        raise HTTPException(503,'Systemd is not available on this host.')
    try:
        subprocess.run(['systemctl','--no-ask-password',*args],check=True,timeout=25,capture_output=True)
    except (OSError,subprocess.SubprocessError):
        raise HTTPException(503,'The system manager did not complete the operation. Check journal and polkit permissions.') from None


@router.post('/ops/services/{unit}/{action}')
def service(request:Request,unit:str,action:str):
    user=manager(request)
    if unit not in units() or action not in ('start','stop','restart'):
        raise HTTPException(404,'Managed service not found.')
    with operation(request,user,'service.'+action,unit):
        systemctl(action,'--',unit)
    return {'unit':unit,'action':action}


class Container(BaseModel):
    model_config=ConfigDict(extra='forbid')
    template:str
    name:str


@router.post('/ops/containers',status_code=201)
def create_container(request:Request,body:Container):
    user=manager(request)
    spec=templates().get(body.template)
    if not spec or not re.fullmatch(r'[a-z][a-z0-9-]{1,59}',body.name):
        raise HTTPException(422,'Choose an installed template and a valid container name.')
    with operation(request,user,'container.create',body.name):
        result=Portainer().call('POST','/containers/create?name='+quote(body.name,safe=''),{
        'Image':spec['image'],'Cmd':spec.get('command') or None,'User':str(spec.get('user','65534:65534')),
        'Labels':{MANAGED_LABEL:'1',PLATFORM_LABEL:'platform'},'NetworkDisabled':True,
        'HostConfig':{'ReadonlyRootfs':True,'CapDrop':['ALL'],'SecurityOpt':['no-new-privileges:true'],
                      'PidsLimit':256,'Memory':spec['memory_bytes'],
                      'NanoCpus':spec['nano_cpus'],'Tmpfs':{'/tmp':'rw,nosuid,nodev,size=64m'}}})
    return {'id':result['Id'],'name':body.name}


@router.post('/ops/containers/{ident}/{action}')
def lifecycle(request:Request,ident:str,action:str):
    user=manager(request)
    if action not in ('start','stop'):
        raise HTTPException(404,'Unknown action.')
    with operation(request,user,'container.'+action,ident[:64]):
        Portainer().operate(ident,action)
    return {'id':ident,'action':action}


class Confirmation(BaseModel):
    confirm:str
    confirmed:StrictBool = False
    password:SecretStr | None = None


@router.post('/ops/power/{action}')
def power(request:Request,action:str,body:Confirmation):
    user=manager(request)
    if user['role'] != 'owner':
        raise HTTPException(403,'Only the workspace owner can shut down or reboot the host.')
    # Use the same route for readiness and execution even if the socket disappears.
    uses_broker=POWER_SOCKET.is_socket()
    if action not in ('reboot','poweroff') or not power_ready(systemd(),uses_broker):
        raise HTTPException(403,'Power controls are disabled.')
    if body.confirm != socket.gethostname():
        raise HTTPException(422,'Enter the exact hostname to confirm.')
    if body.confirmed and (action!='poweroff' or body.password is not None):
        raise HTTPException(422,'Invalid shutdown confirmation.')
    with operation(request,user,'power.'+action,socket.gethostname()):
        if uses_broker:
            if body.confirmed:
                # The root-owned broker checks the policy again at dispatch.
                # A refusal must never fall through to a different power path.
                if not broker_power('confirmed-poweroff'):
                    raise HTTPException(403,'Shutdown confirmation was declined. Refresh the power page.')
            elif not body.password or not broker_power(action,body.password.get_secret_value()):
                raise HTTPException(403,'Power confirmation failed. Verify the owner confirmation password or contact the host operator.')
        else:
            systemctl('--no-block',action)
    return {'accepted':True,'action':action}



class DriverSelection(BaseModel):
    package: str


def _driver_catalog():
    from subprocess import SubprocessError
    from .gpu_software import driver_catalog
    try:
        return driver_catalog()
    except (OSError, SubprocessError) as exc:
        raise HTTPException(503, 'Ubuntu driver discovery failed.') from exc


@router.get('/ops/drivers')
def drivers(request: Request):
    manager(request)
    with closing(core(request).connect()) as db:
        row = db.execute("SELECT target FROM audit_core WHERE action='driver.select' ORDER BY seq DESC LIMIT 1").fetchone()
    return {**_driver_catalog(), 'pending':row['target'] if row else None}


@router.post('/ops/drivers')
def select_driver(request: Request, body: DriverSelection):
    user = manager(request)
    if body.package not in _driver_catalog()['candidates']:
        raise HTTPException(422, 'Select a driver reported by Ubuntu for this hardware.')
    audit(request, user, 'driver.select', body.package)
    return {'pending':body.package}




def invitation_file():
    return Path.home()/'.ssh'/'labcompute-connect'/'workspace.labconnect'


@router.get('/ops/invitation')
def download_invitation(request: Request):
    user = manager(request)
    if user['role']!='owner':
        raise HTTPException(403,'Only the workspace owner can export the invitation.')
    path = invitation_file()
    if not path.is_file() or path.is_symlink():
        raise HTTPException(404,'No workspace invitation has been issued.')
    return FileResponse(path,media_type='application/octet-stream',filename='LabCompute.labconnect',
                        headers={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'})
