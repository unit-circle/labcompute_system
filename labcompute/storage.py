"""Linux block devices, mounted filesystem usage, and read-only RAID inventory."""
import json
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

RAID = Path('/run/labcompute-storage/physical.json')


def physical_drives(output):
    disks = []
    for block in re.split(r'(?im)^\s*Device\s+#\d+\s*$', output)[1:]:
        if not re.search(r'(?im)^\s*Device is (?:a |an )?(?:Hard drive|Solid State Drive|SSD)\s*$', block):
            continue
        fields = {}
        for line in block.splitlines():
            key, sep, value = line.strip().partition(' : ')
            if sep:
                fields[key.strip().lower()] = value.strip()[:160]
        disks.append({'model': fields.get('model'), 'size': fields.get('total size'),
                      'interface': fields.get('transfer speed') or fields.get('interface type'),
                      'state': fields.get('state'), 'slot': fields.get('reported location') or fields.get('reported channel,device(t:l)')})
    return disks


def collect_raid():
    tool = '/usr/local/sbin/arcconf'
    disks = []
    controllers = subprocess.run([tool, 'list', 'nologs'], capture_output=True, text=True, timeout=15, check=True).stdout
    ids = re.findall(r'(?im)^\s*Controller\s+(\d+)\s*[:(]', controllers)
    if not ids and re.search(r'(?im)^\s*Controllers found\s*:\s*1\s*$', controllers):
        ids = ['1']
    if not ids:
        raise ValueError('Controller list unavailable')
    for ident in dict.fromkeys(ids):
        result = subprocess.run([tool, 'getconfig', ident, 'pd', 'nologs'], capture_output=True, text=True, timeout=40, check=True)
        disks.extend(dict(d, controller=ident) for d in physical_drives(result.stdout))
    return disks


def snapshot(projects):
    raid = {'status': 'unavailable', 'drives': []}
    try:
        data = json.loads(RAID.read_text())
        if 0 <= time.time() - data['sampled_at'] < 600:
            raid = data
    except (ValueError, OSError, TypeError, KeyError):
        pass
    result = {'devices': [], 'volumes': [], 'raid': raid, 'status': 'unavailable', 'project_mount': None}
    if sys.platform != 'linux':
        return result
    try:
        raw = subprocess.run(['/usr/bin/lsblk','--json','--bytes','--paths','-e','7','-o',
                              'NAME,TYPE,SIZE,MODEL,FSTYPE,MOUNTPOINTS,MAJ:MIN'], check=True,
                             capture_output=True, text=True, timeout=5)
        roots = json.loads(raw.stdout)['blockdevices']
        dev = os.stat(projects).st_dev
        project_dev = f'{os.major(dev)}:{os.minor(dev)}'
        mounted = set()
        def visit(row, parent):
            paths = [p for p in row['mountpoints'] if p]
            item = {k: row.get(k) for k in ('name','type','size','model','fstype')}
            result['devices'].append(dict(item, parent=parent, mounts=paths))
            for mount in paths:
                if not mount.startswith('/') or mount in mounted:
                    continue
                mounted.add(mount)
                usage = None
                try:
                    usage = shutil.disk_usage(mount)._asdict()
                except OSError:
                    pass
                result['volumes'].append(dict(mount=mount, device=row['name'], usage=usage))
                if row['maj:min']==project_dev and Path(projects).is_relative_to(mount):
                    if len(mount) > len(result['project_mount'] or ''):
                        result['project_mount'] = mount
            for child in row.get('children', []):
                visit(child, row['name'])
        for row in roots:
            visit(row, None)
        result['status'] = 'ready'
    except (ValueError, OSError, KeyError, subprocess.SubprocessError):
        pass
    return result


if __name__ == '__main__':
    try:
        drives = collect_raid()
        value = {'status': 'ready' if drives else 'unknown', 'drives': drives}
    except (OSError, ValueError, subprocess.SubprocessError):
        value = {'status': 'unavailable', 'drives': []}
    value['sampled_at'] = time.time()
    temporary = RAID.with_suffix('.tmp')
    temporary.write_text(json.dumps(value))
    temporary.replace(RAID)
