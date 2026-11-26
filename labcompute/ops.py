"""Operator-only systemd and Portainer controls. Only provisioned resources are addressable."""
from contextlib import closing, contextmanager

import ctypes
import json
import math
import os
import platform
import re
import shutil
import socket
import subprocess
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request as URLRequest, build_opener

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel

from .core_api import actor,core

router=APIRouter()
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
    network=[]
    net=Path('/proc/net/dev')
    if net.is_file():
        for line in net.read_text().splitlines()[2:]:
            name,stats=line.split(':',1)
            fields=stats.split()
            network.append({'name':name.strip(),'received_bytes':int(fields[0]),'sent_bytes':int(fields[8])})
    else:
        try:
            network=[{'name':n,'received_bytes':None,'sent_bytes':None} for _,n in socket.if_nameindex()]
        except OSError:
            pass
    return {'hostname':socket.gethostname(),'platform':platform.platform(),'cpu_count':os.cpu_count(),
            'memory_bytes':memory,'memory_available_bytes':available,
            'load_averages':list(os.getloadavg()) if hasattr(os,'getloadavg') else None,
            'disk':{'total':disk.total,'used':disk.used,'free':disk.free},'network':network}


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
        return [{'id':i['Id'],'name':(i.get('Names') or [''])[0].lstrip('/'),'image':i.get('Image'),'state':i.get('State')}
                for i in data if managed(i.get('Labels') or {})]

    def operate(self,ident,action):
        if not re.fullmatch('[a-f0-9]{64}',ident) or action not in ('start','stop'):
            raise HTTPException(404,'Managed container not found.')
        info=self.call('GET','/containers/'+ident+'/json')
        if not managed(info.get('Config',{}).get('Labels') or {}):
            raise HTTPException(404,'Managed container not found.')
        self.call('POST','/containers/'+ident+'/'+action)


def managed(labels):
    return labels.get(MANAGED_LABEL)=='1' and labels.get(PLATFORM_LABEL)=='platform'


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


@router.get('/ops')
def summary(request:Request):
    manager(request)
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
                 OR action IN ('account.create','account.role','account.enable','account.disable','account.delete')
                 ORDER BY seq DESC LIMIT 50""")]
    return {'audit':history,'node':node_info(core(request).root),'services':services,'containers':containers,
            'capabilities':{'systemd':ready,'portainer':adapter.enabled and 'portainer' not in errors,
                            'power':ready and os.getenv('LABCOMPUTE_ALLOW_POWER')=='1'},
            'templates':[{'id':k,'image':v['image']} for k,v in available.items()],
            'errors':errors,'links':links(['cockpit','grafana','ondemand'])}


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


@router.post('/ops/power/{action}')
def power(request:Request,action:str,body:Confirmation):
    user=manager(request)
    if action not in ('reboot','poweroff') or os.getenv('LABCOMPUTE_ALLOW_POWER')!='1':
        raise HTTPException(403,'Power controls are disabled.')
    if body.confirm != socket.gethostname():
        raise HTTPException(422,'Enter the exact hostname to confirm.')
    with operation(request,user,'power.'+action,socket.gethostname()):
        systemctl('--no-block',action)
    return {'accepted':True,'action':action}
