"""On-demand, read-only host telemetry. Rate samples share one baseline across clients."""
import csv
import json
import re
import shlex
import sys
import threading
import time
from pathlib import Path

from . import gpu_software, power, storage
from .network import NetworkSampler


def read(path):
    try:
        return Path(path).read_text(errors='replace').strip()
    except OSError:
        return ''


def number(raw):
    try:
        return float(raw)
    except (ValueError, TypeError):
        return None


def fields(block):
    return {k.strip(): v.strip() for line in block.splitlines()
            for k, sep, v in [line.partition(':')] if sep}


def installed_memory(slots):
    total = 0
    for row in slots:
        match = re.fullmatch(r'(\d+)\s*([KMGT])i?B', row.get('capacity') or '', re.I)
        if not match:
            return None
        total += int(match[1]) * 1024 ** ('KMGT'.index(match[2].upper())+1)
    return total or None


def device(key, kind, name, specs, metrics, **extra):
    return dict(id=key, kind=kind, name=name, specs=specs, metrics=metrics, **extra)


FIRMWARE = Path.home()/'.local/share/labcompute/hardware.json'


def firmware_inventory():
    try:
        data = json.loads(FIRMWARE.read_text())
        if isinstance(data.get('modules'),list) and isinstance(data.get('supplies'),list):
            data['captured_at'] = FIRMWARE.stat().st_mtime
            data['previous_boot'] = data.get('boot') != read('/proc/sys/kernel/random/boot_id')
            return data
    except (OSError, ValueError, AttributeError):
        pass
    return {}


def capture_firmware():
    """Run as the portal user after sudo -v. Only system inventory tools use sudo."""
    import subprocess
    import tempfile
    import os
    def command(*args):
        result = subprocess.run(['/usr/bin/sudo','-n',*args],capture_output=True,
                                timeout=60,text=True,errors='replace')
        return result.stdout if result.returncode == 0 else ''
    memory = [fields(b) for b in command('/usr/sbin/dmidecode','-t','17').split('\n\n')
              if 'Memory Device' in b.splitlines()]
    modules = [dict(slot=r.get('Locator'),model=r.get('Part Number'),capacity=r['Size'],type=r.get('Type'),
                    speed=r.get('Configured Memory Speed') or r.get('Speed')) for r in memory
               if r.get('Size') and r['Size'] not in ('No Module Installed','Unknown')]
    units = [fields(b) for b in command('/usr/sbin/dmidecode','-t','39').split('\n\n')
             if 'System Power Supply' in b.splitlines()]
    supplies = [dict(slot=r.get('Location'),model=r.get('Model Part Number'),rated=r.get('Max Power Capacity'),
                     state=r.get('Status')) for r in units]
    fru = command('/usr/bin/ipmitool','-I','open','fru','print')
    for block in re.split(r'(?m)^FRU Device Description\s*:\s*',fru)[1:]:
        name = block.splitlines()[0].split(' (ID')[0]
        if not re.search(r'power supply|PSU|PWR',name,re.I):
            continue
        r = fields(block)
        model = r.get('Product Part Number') or r.get('Board Part Number') or r.get('Product Name')
        rating = re.search(r'\b(\d{2,5})\s*(?:W|watts)\b',r.get('Product Name',''),re.I)
        supplies.append(dict(slot=name,model=model,rated=rating[1]+' W' if rating else None))
    if not modules and not supplies:
        raise RuntimeError('Firmware returned no memory or power inventory')
    FIRMWARE.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.NamedTemporaryFile(mode='w',dir=FIRMWARE.parent,delete=False) as out:
        json.dump(dict(boot=read('/proc/sys/kernel/random/boot_id'),modules=modules,supplies=supplies),out)
    os.replace(out.name,FIRMWARE)
    print('Captured memory slots:',len(modules),'power inventory records:',len(supplies))


def inventory():
    cpus = [fields(b) for b in read('/proc/cpuinfo').split('\n\n') if b.strip()]
    packages = {c['physical id'] for c in cpus if 'physical id' in c}
    cores = {(c.get('physical id'), c['core id']) for c in cpus if 'core id' in c}
    cpu = dict(model=next((c['model name'] for c in cpus if 'model name' in c), None),
               sockets=len(packages) or None, cores=len(cores) or None, threads=len(cpus) or None)
    cpu['socket_map'] = {f"cpu{c['processor']}": c['physical id'] for c in cpus
                         if 'processor' in c and 'physical id' in c}
    slots = []
    for dimm in sorted(Path('/sys/devices/system/edac/mc').glob('mc*/dimm*')):
        size = read(dimm/'size')
        if size and size != '0':
            slots.append(dict(slot=read(dimm/'dimm_label') or read(dimm/'dimm_location'),
                              capacity=size+' MiB', type=read(dimm/'dimm_mem_type')))
    dmi = gpu_software.find_tool('dmidecode')
    def records(kind, heading):
        return [fields(b) for b in gpu_software.command(dmi,'-t',kind).split('\n\n')
                if heading in b.splitlines()] if dmi else []
    detailed = [dict(slot=d.get('Locator'), capacity=d['Size'], model=d.get('Part Number'),
                     type=d.get('Type'), speed=d.get('Configured Memory Speed') or d.get('Speed'))
                for d in records('17','Memory Device') if d.get('Size') and d['Size']!='No Module Installed']
    supplies = [dict(slot=d.get('Location'), model=d.get('Model Part Number'),
                     rated=d.get('Max Power Capacity'), state=d.get('Status'))
                for d in records('39','System Power Supply')]
    pci = {}
    tool = gpu_software.find_tool('lspci')
    if tool:
        for line in gpu_software.command(tool,'-Dmm').splitlines():
            row = shlex.split(line)
            if len(row) >= 4:
                pci[row[0]] = row[2]+' '+row[3]
    firmware = firmware_inventory()
    return (cpu, firmware.get('modules') or detailed or slots, firmware.get('supplies') or supplies, pci,
            firmware.get('captured_at'), firmware.get('previous_boot',False))


def supply_rows(inventory_rows, sample):
    grouped = {}
    def module(name):
        match = re.search(r'(?:PSU|power\s*supply)[\s_#-]*0*(\d+)',name or '',re.I)
        if match:
            return 'PSU'+str(int(match[1]))
        return name
    for idx,row in enumerate(inventory_rows):
        key = module(row.get('slot')) or 'DMI '+str(idx+1)
        specs = grouped.setdefault(key,dict(model=None,rated=None))
        for name in ('model','rated','state'):
            if row.get(name) and row[name] not in ('Unknown','Not Specified'):
                if not specs.get(name):
                    specs[name] = row[name]
    observed = set()
    for row in sample.get('supplies',[]):
        key = module(row['name'])
        if not key or not key.startswith('PSU') or not key[3:].isdigit():
            continue
        specs = grouped.setdefault(key,dict(model=None,rated=None))
        observed.add(key)
        specs['state'] = row.get('status')
        if row.get('reading'):
            specs['reading'] = row['reading']
    return [device('psu:'+key,'psu',key,specs,{},sampled_at=sample.get('sampled_at') if key in observed else None)
            for key,specs in grouped.items()]


class Performance:
    def __init__(self):
        self.lock = threading.Lock()
        self.network = NetworkSampler()
        self.previous = {}
        self.last = 0
        self.gpu_time = None
        self.gpus = []
        self.spec_time = 0
        self.cached = None

    def snapshot(self, software, root):
        with self.lock:
            now = time.monotonic()
            if self.cached and now-self.last < 1:
                return self.cached
            if sys.platform != 'linux':
                return dict(sampled_at=time.time(), devices=[], status='unsupported')
            if not self.spec_time or now-self.spec_time >= 60:
                self.cpu, self.slots, self.supplies, self.pci, self.firmware_time, self.previous_boot = inventory()
                self.storage = storage.snapshot(root)
                self.spec_time = now
            counters = {}
            elapsed = now-self.last
            def delta(key, values):
                counters[key] = values
                old = self.previous.get(key)
                if old is not None and 0 < elapsed < 20 and len(old)==len(values) and all(a>=b for a,b in zip(values,old)):
                    return [a-b for a,b in zip(values,old)]
            usage = {}
            for line in read('/proc/stat').splitlines():
                words = line.split()
                if not words or not re.fullmatch(r'cpu\d*', words[0]):
                    continue
                values = list(map(int,words[1:9]))
                change = delta(words[0], [sum(values),sum(values[3:5])])
                usage[words[0]] = round(100*(1-change[1]/change[0]),1) if change and change[0] else None
            mhz = [float(v) for v in re.findall(r'^cpu MHz\s*:\s*([\d.]+)',read('/proc/cpuinfo'),re.M)]
            devices = [device('cpu','cpu',self.cpu['model'],{k:v for k,v in self.cpu.items() if k!='socket_map'},
                              dict(utilization=usage.pop('cpu',None), mhz=sum(mhz)/len(mhz) if mhz else None), cores=usage, sockets=self.cpu.get('socket_map',{}))]
            mem = {k:int(v.split()[0])*1024 for k,v in fields(read('/proc/meminfo')).items() if v.endswith('kB')}
            total, avail = mem.get('MemTotal'),mem.get('MemAvailable')
            devices.append(device('memory','memory','',dict(capacity=installed_memory(self.slots),os_memory=total),
                                  dict(used=total-avail if total and avail is not None else None,available=avail,
                                       cached=mem.get('Cached'),swap=mem.get('SwapTotal',0)-mem.get('SwapFree',0)),
                                  modules=self.slots,firmware_time=self.firmware_time,previous_boot=self.previous_boot))
            raid = self.storage['raid'].get('drives',[])
            for row in self.storage['devices']:
                if row['type'] not in ('disk','raid0','raid1','raid5','raid6','raid10','lvm','mpath'):
                    continue
                block = Path('/sys/class/block')/Path(row['name']).name
                raw = read(block/'stat').split()
                rates = [None]*5
                if len(raw)>=10:
                    diff = delta('block:'+block.name,[int(raw[i]) for i in (2,6,0,4,9)])
                    if diff:
                        rates = [diff[0]*512/elapsed,diff[1]*512/elapsed,diff[2]/elapsed,diff[3]/elapsed,min(100,diff[4]/(elapsed*10))]
                bus = (block/'device/subsystem').resolve()
                devices.append(device('disk:'+block.name,'disk',row['name'],dict(model=row['model'],capacity=row['size'],
                    interface=bus.name if bus.exists() else None, type=row['type'],scope='os_block'),
                    dict(zip(('read','write','read_iops','write_iops','busy'),rates))))
            for i,row in enumerate(raid):
                devices.append(device('physical:'+str(row.get('controller'))+':'+str(row.get('slot') or i),'physical',
                    row.get('slot') or row.get('model'),dict(model=row.get('model'),capacity=row.get('size'),slot=row.get('slot'),
                    controller=row.get('controller'),interface=row.get('interface'),state=row.get('state')),{}))
            for row in self.network.sample()['network']:
                name = row['name']
                nic = Path('/sys/class/net')/name
                speed = number(read(nic/'speed'))
                devices.append(device('net:'+name,'network',name,dict(model=self.pci.get((nic/'device').resolve().name),
                    speed=speed if speed and speed>0 else None,state=row['state'],
                    interface=row.get('kind')),
                    dict(rx=row['receive_bytes_per_second'],tx=row['send_bytes_per_second'])))
            if self.gpu_time is None or now - self.gpu_time >= 2:
                self.gpus = []
                stamp = time.time()
                smi = gpu_software.find_tool('nvidia-smi')
                if smi:
                    query = 'index,uuid,name,pci.bus_id,memory.total,memory.used,utilization.gpu,temperature.gpu,power.draw'
                    for row in csv.reader(gpu_software.command(smi,'--query-gpu='+query,'--format=csv,noheader,nounits').splitlines(),skipinitialspace=True):
                        if len(row)!=9:
                            continue
                        index,uid,name,bus,cap,used,util,temp,watts = row
                        versions = software.snapshot()
                        self.gpus.append(device(uid,'gpu',index+' · '+name,dict(model=name,pci=bus,capacity=(number(cap)*1048576 if number(cap) is not None else None),
                            driver=versions['driver_version'],cuda=versions['cuda_driver_max']),
                            dict(utilization=number(util),used=number(used)*1048576 if number(used) is not None else None,
                                 temp=number(temp),watts=number(watts)), sampled_at=stamp))
                self.gpu_time = now
            devices.extend(self.gpus)
            ps = power.snapshot()
            devices.append(device('power','power','',dict(state=ps['status']),dict(watts=ps['watts']),sampled_at=ps['sampled_at']))
            for unit in supply_rows(self.supplies, ps):
                unit.update(firmware_time=self.firmware_time,previous_boot=self.previous_boot)
                devices.append(unit)
            self.last, self.previous = now, counters
            self.cached = dict(sampled_at=time.time(),devices=devices,status='ready')
            return self.cached


if __name__ == '__main__' and sys.argv[1:] == ['--capture-firmware']:
    capture_firmware()
