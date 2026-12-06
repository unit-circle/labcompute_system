"""Read-only local IPMI telemetry. Also runs as a narrowly scoped systemd sampler."""
import json
import os
import re
import subprocess
import threading
import time
from pathlib import Path


SNAPSHOT = Path('/run/labcompute-power/sample.json')
DEVICE = Path('/dev/ipmi0')
IPMITOOL = '/usr/bin/ipmitool'
_lock = threading.Lock()
_cached = (0, None)


def read_sensor(*args, timeout=5):
    result = subprocess.run([IPMITOOL, '-I', 'open', *args], capture_output=True,
                            text=True, timeout=timeout, env={'PATH': '/usr/bin:/bin', 'LC_ALL': 'C'})
    return result.stdout if result.returncode == 0 else ''


def sample():
    result = {'status': 'unsupported', 'watts': None, 'supplies': [], 'sampled_at': time.time()}
    if not DEVICE.exists() or not Path(IPMITOOL).is_file():
        return result
    if not os.access(DEVICE, os.R_OK | os.W_OK):
        result['status'] = 'permission'
        return result
    try:
        text = read_sensor('dcmi', 'power', 'reading')
        match = re.search(r'Instantaneous power reading:\s*(\d+)\s*Watts', text, re.I)
        if match and not re.search(r'Measurement State\s*:\s*Not active', text, re.I):
            result['watts'] = int(match[1])
    except (OSError, subprocess.SubprocessError):
        result['status'] = 'error'
    try:
        for line in read_sensor('sdr', 'type', 'Power Supply', timeout=45).splitlines()[:64]:
            fields = [value.strip()[:100] for value in line.split('|')]
            if len(fields) >= 5:
                result['supplies'].append({'name': fields[0], 'status': fields[2], 'reading': fields[4]})
    except subprocess.TimeoutExpired:
        result['status'] = 'timeout'
    except (OSError, subprocess.SubprocessError):
        result['status'] = 'error'
    if result['status'] not in ('error','timeout') and (result['watts'] is not None or result['supplies']):
        result['status'] = 'ready'
    result['sampled_at'] = time.time()
    return result


def snapshot():
    global _cached
    with _lock:
        if _cached[0] > time.monotonic():
            return _cached[1]
        try:
            with SNAPSHOT.open(encoding='utf-8') as stream:
                value = json.loads(stream.read(32769))
            if not 0 <= time.time() - value['sampled_at'] <= 120:
                value = {'watts': None, 'supplies': [], 'status': 'stale', 'sampled_at': None}
        except (OSError, ValueError, KeyError, TypeError):
            value = sample()
        _cached = time.monotonic() + (2 if SNAPSHOT.is_file() else 30), value
        return value


if __name__ == '__main__':
    # The service owns this directory. Atomic publication prevents torn samples.
    temp = SNAPSHOT.with_suffix('.tmp')
    temp.write_text(json.dumps(sample()), encoding='utf-8')
    temp.replace(SNAPSHOT)
