"""Read-only comparison of two running, steady test jobs on the single Ubuntu compute node."""
import argparse
import csv
import getpass
import io
import json
import math
import os
import re
import socket
import subprocess
import sys
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from typing import NamedTuple
from http.cookiejar import CookieJar
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPCookieProcessor, HTTPRedirectHandler, Request, build_opener


class VerificationError(Exception):
    pass


def require(value, message):
    if not value:
        raise VerificationError(message)


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


class Portal:
    def __init__(self, origin):
        parsed = urlsplit(origin)
        require(parsed.scheme == 'https' and parsed.hostname and not parsed.username and
                not parsed.password and parsed.path in ('', '/') and not parsed.query and not parsed.fragment,
                'Supply the canonical HTTPS portal origin.')
        self.origin = origin.rstrip('/')
        self.client = build_opener(NoRedirect(), HTTPCookieProcessor(CookieJar()))

    def call(self, route, body=None):
        request = Request(self.origin + '/api/' + route,
                          data=json.dumps(body).encode() if body is not None else None,
                          headers={'Content-Type': 'application/json', 'X-LabCompute': '1', 'Origin': self.origin})
        try:
            with self.client.open(request, timeout=30) as response:
                data = response.read(8 * 1024**2 + 1)
                require(len(data) <= 8 * 1024**2, 'Portal response exceeds the verification limit.')
                return json.loads(data) if data else None
        except HTTPError as error:
            raise VerificationError(f'{route} returned HTTP {error.code}.') from None


def workload_ref(values):
    project, job = values
    project = str(uuid.UUID(project))
    require(re.fullmatch(r'[1-9][0-9]{0,15}', job), 'Supply numeric, non-array Slurm job IDs.')
    return project, job


def command(args):
    result = subprocess.run(args, capture_output=True, text=True, timeout=15,
                            env={**os.environ, 'LC_ALL': 'C'})
    require(result.returncode == 0, f'{Path(args[0]).name} could not return the requested measurements.')
    return result.stdout


def job_groups(root, jobs):
    matches = {job: [] for job in jobs}
    for directory, children, _ in os.walk(root, followlinks=False):
        path = Path(directory)
        match = re.fullmatch(r'job[_-]([1-9][0-9]*)(?:\.scope)?', path.name)
        if match:
            if match[1] in matches:
                matches[match[1]].append(path)
            children.clear()
    for job, paths in matches.items():
        require(len(paths) == 1, f'Expected one readable cgroup v2 for Slurm job {job}.')
    return {job: paths[0] for job, paths in matches.items()}


class Reading(NamedTuple):
    wall: float
    steady: float
    inode: int
    cpu: int
    memory: int


def counters(groups):
    result = {}
    for job, group in groups.items():
        raw = dict(line.split() for line in (group/'cpu.stat').read_text().splitlines())
        result[job] = Reading(time.time(), time.monotonic(), group.stat().st_ino, int(raw['usage_usec']),
                              int((group/'memory.current').read_text()))
    return result


def capture(portal, groups):
    # Other dashboards share the server's CPU counter baseline. Sample locally
    # throughout HTTP requests so we can match the interval the API really used.
    trace = [counters(groups)]
    def snapshots():
        baseline = portal.call('compute')
        stamps = {str(w['scheduler_id']): w.get('cgroup_sampled_at') for w in baseline['workloads']}
        if any((stamps.get(job) or 0) < r.wall for job, r in trace[0].items()):
            time.sleep(1.2)  # The service shares snapshots for one second.
            baseline = portal.call('compute')
        time.sleep(6)
        fresh = portal.call('compute')
        require(fresh['sampled_at'] != baseline['sampled_at'], 'The sampler did not produce a second snapshot.')
        return fresh
    with ThreadPoolExecutor(max_workers=1) as pool:
        future = pool.submit(snapshots)
        while not future.done():
            time.sleep(.10)
            trace.append(counters(groups))
        snapshot = future.result()
        trace.append(counters(groups))
        return snapshot, trace


def native_gpus(jobs, proc_root=Path('/proc')):
    def query(topic, fields):
        raw = command(['nvidia-smi', '--query-'+topic+'='+fields, '--format=csv,noheader,nounits'])
        return [[v.strip() for v in row] for row in csv.reader(io.StringIO(raw), skipinitialspace=True)]
    rows = query('gpu', 'uuid,name')
    cards = dict(rows)
    require(len(cards) == len(rows), 'Duplicate GPU UUID in the native device inventory.')
    processes = {job: {} for job in jobs}
    rows = query('compute-apps', 'gpu_uuid,pid,used_gpu_memory')
    observed_at = time.time()
    for row in rows:
        if not row or row == [''] or (len(row) == 1 and row[0].lower() == 'no running processes found'):
            continue
        require(len(row) == 3 and row[0] in cards and row[1].isdecimal(), 'Native GPU process sample is incomplete.')
        uid, pid, memory = row
        try:
            paths = (proc_root/pid/'cgroup').read_text().splitlines()
        except (FileNotFoundError, PermissionError):
            raise VerificationError(f'Cannot attribute NVIDIA PID {pid}; check /proc visibility or retry with steady jobs.') from None
        unified = [line[3:] for line in paths if line.startswith('0::')]
        require(len(unified) == 1, f'Cannot establish the cgroup v2 membership of NVIDIA PID {pid}.')
        match = re.search(r'(?:^|/)job[_-]([1-9][0-9]*)(?:\.scope)?(?:/|$)', unified[0])
        if match and match[1] in processes:
            require(memory.isdecimal(), f'NVIDIA driver does not report process memory for PID {pid}.')
            key = (uid, int(pid))
            require(key not in processes[match[1]], f'Duplicate NVIDIA device/PID pair for {pid}.')
            processes[match[1]][key] = int(memory) * 1024**2
    return cards, processes, observed_at


def scheduler(refs):
    text = command(['squeue', '--local', '--noheader', '--jobs='+','.join(job for _, job in refs),
                    '--format=%i|%u|%T'])
    rows = [line.strip().split('|') for line in text.splitlines() if line.strip()]
    for project, job in refs:
        identity = 'lc' + uuid.UUID(project).hex[:24]
        require([r for r in rows if r[0] == job] == [[job, identity, 'RUNNING']],
                f'Slurm must uniquely show job {job} RUNNING under its project UID; verify job visibility.')


def positive(value):
    return type(value) in (float, int) and math.isfinite(value) and value > 0


def nearest(trace, job, stamp, tolerance):
    require(positive(stamp), f'Missing host measurement timestamp for job {job}.')
    reading = min((point[job] for point in trace), key=lambda r: abs(r.wall-stamp))
    require(abs(reading.wall-stamp) <= tolerance, f'Native counters do not cover the API sampling window of job {job}.')
    return reading


def evaluate(sample, refs, username, trace, cards, processes, native_gpu_time, expected_cards, model):
    require(sample.get('node') == socket.gethostname(), 'Run this check on the same node as the portal sampler.')
    stamp = datetime.fromisoformat(sample['sampled_at'].replace('Z', '+00:00'))
    age = (datetime.now(timezone.utc) - stamp).total_seconds()
    require(-2 <= age <= 30, 'The portal snapshot is stale or the node clocks disagree.')
    devices = {device['uuid']: device for device in sample['gpus']}
    require(set(cards) == set(devices) and len(sample['gpus']) == len(cards) == expected_cards
            and all(model.casefold() in name.casefold() and model.casefold() in (devices[uid].get('name') or '').casefold()
                    for uid, name in cards.items()), 'Detected GPU inventory differs from the expected or portal inventory.')
    for device in devices.values():
        process_time = device.get('processes_sampled_at')
        require(device.get('process_sample_available') is True and positive(process_time)
                and -2 <= native_gpu_time-process_time <= 30, 'GPU process sampling is unavailable or stale.')
    observed = {}
    evidence = []
    for index, (project, job) in enumerate(refs):
        jobs = [w for w in sample['workloads'] if str(w['scheduler_id']) == job]
        require(len(jobs) == 1, f'Portal has no unique active record for job {job}.')
        row = jobs[0]
        require(row['state'] == 'RUNNING' and row['owner'] == username and row['project_id'] == project,
                f'Wrong portal state, owner or project for job {job}.')
        project_rows = [p for p in sample['projects'] if p['project_id'] == project]
        require(len(project_rows) == 1 and project_rows[0]['workload_count'] == 1 and
                project_rows[0]['owner'] == username, 'Use dedicated test projects with one active job per project.')
        summary = project_rows[0]
        window = row.get('cpu_interval') or {}
        start, end, duration = (window.get(k) for k in ('start', 'end', 'duration_seconds'))
        stamps = row.get('sample_timestamps') or {}
        require(all(positive(t) for t in (start,end,duration,stamps.get('memory_bytes'))) and
                stamps.get('cpu_cores') == end and end > start and -2 <= stamp.timestamp()-end <= 30
                and -2 <= stamp.timestamp()-stamps['memory_bytes'] <= 30,
                f'Missing, stale or inconsistent CPU/memory timestamps for job {job}.')
        tolerance = min(.25, .20*duration)
        first = nearest(trace, job, start, tolerance)
        last = nearest(trace, job, end, tolerance)
        memory_reading = nearest(trace, job, stamps['memory_bytes'], .25)
        elapsed = last.steady-first.steady
        require(first.inode == last.inode == memory_reading.inode and last.cpu >= first.cpu and elapsed > 0
                and math.isclose(elapsed, duration, rel_tol=.20, abs_tol=.12) and memory_reading.memory > 0,
                f'Job {job} ended or its native counter interval differs from the API interval.')
        raw_cpu = (last.cpu-first.cpu)/1_000_000/elapsed
        mem = memory_reading.memory
        require(type(row['cpu_cores']) in (float,int) and math.isfinite(row['cpu_cores']) and row['cpu_cores'] >= 0
                and positive(row['memory_bytes']) and math.isclose(row['cpu_cores'], raw_cpu, rel_tol=.30, abs_tol=.20)
                and math.isclose(row['memory_bytes'], mem, rel_tol=.15, abs_tol=8*1024**2),
                f'CPU or memory differs from host cgroup for job {job}; use steady test loads and retry.')
        require(summary['cpu_cores'] == row['cpu_cores'] and summary['memory_bytes'] == row['memory_bytes'],
                f'Project totals do not match its only workload for job {job}.')
        item = {'project_id': project, 'slurm_job': job, 'cpu_cores': row['cpu_cores'],
                'cgroup_cores': round(raw_cpu, 3), 'memory_bytes': row['memory_bytes'],
                'cgroup_memory_bytes': mem, 'cpu_interval': window, 'memory_sampled_at': stamps['memory_bytes']}
        allocated = row['allocated_gpu_uuids']
        if index == 0:
            require(raw_cpu >= .50, 'The CPU test must sustain at least half a core during the verification interval.')
            require(not processes[job], 'The CPU-only job has a native NVIDIA compute process.')
            require(not any(p.get('workload_id') == row['id'] or p.get('project_id') == project
                            for device in devices.values() for p in device['processes']),
                    'The portal attributes a GPU process to the dedicated CPU-only project.')
            require(row.get('requested_gpu_uuid') is None and row['gpus'] == 0 and row['gpu_uuids'] == [] and allocated == [] and
                    summary['allocated_gpu_uuids'] == [], 'The CPU-only job has unexpected GPU usage or assignments.')
        else:
            require(row['gpus'] == 1 and isinstance(allocated, list) and len(allocated) == 1 and
                    allocated == summary['allocated_gpu_uuids'] and set(allocated) == set(row['gpu_uuids']),
                    'GPU job request, allocation receipt and measured card disagree.')
            require(row.get('requested_gpu_uuid') in (None,allocated[0]), 'GPU allocation differs from the specifically requested UUID.')
            for device in devices.values():
                for proc in device.get('processes', []):
                    if proc.get('workload_id') == row['id']:
                        require(proc.get('project_id') == project and proc.get('owner') == username and
                                device['uuid'] in allocated, 'GPU process attribution is inconsistent.')
                        key = (device['uuid'], proc['pid'])
                        require(key not in observed and proc.get('sampled_at') == device['processes_sampled_at'],
                                'Duplicate or stale portal GPU process measurement.')
                        observed[key] = proc['memory_bytes']
            require(set(observed) == set(processes[job]) and observed,
                    'Portal GPU PID/UUID pairs do not match live nvidia-smi and /proc cgroups.')
            for pid, memory in processes[job].items():
                require(positive(memory) and positive(observed[pid]) and
                        math.isclose(observed[pid], memory, rel_tol=.10, abs_tol=8*1024**2),
                        'Per-process VRAM differs from nvidia-smi. Use a stable allocation and retry.')
            item.update(gpu_uuid=allocated[0], pids=sorted(pid for _, pid in observed),
                        process_memory_bytes=sum(observed.values()))
        evidence.append(item)
    return {'sampled_at': sample['sampled_at'], 'gpus': cards, 'workloads': evidence}


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--origin', required=True)
    cli.add_argument('--username', required=True)
    cli.add_argument('--cpu', nargs=2, metavar=('PROJECT_UUID', 'SLURM_JOB_ID'), required=True)
    cli.add_argument('--gpu', nargs=2, metavar=('PROJECT_UUID', 'SLURM_JOB_ID'), required=True)
    cli.add_argument('--expect-count', type=int, default=3)
    cli.add_argument('--expect-model', default='A100')
    cli.add_argument('--cgroup-root', type=Path, default=Path('/sys/fs/cgroup'))
    args = cli.parse_args()
    require(sys.platform.startswith('linux'), 'Live verification requires the target Linux compute node.')
    refs = [workload_ref(args.cpu), workload_ref(args.gpu)]
    require(refs[0][0] != refs[1][0] and refs[0][1] != refs[1][1],
            'Select two different projects and Slurm jobs owned by the same test member.')
    portal = Portal(args.origin)
    scheduler(refs)
    groups = job_groups(args.cgroup_root, [job for _, job in refs])
    portal.call('auth/login', {'username': args.username, 'password': getpass.getpass('Portal test member password: ')})
    try:
        sample, trace = capture(portal, groups)
        cards, processes, native_gpu_time = native_gpus([job for _, job in refs])
        scheduler(refs)
        evidence = evaluate(sample, refs, args.username, trace, cards, processes, native_gpu_time, args.expect_count, args.expect_model)
        print(json.dumps(evidence, indent=2, ensure_ascii=False))
    finally:
        portal.call('auth/logout', {})


if __name__ == '__main__':
    try:
        main()
    except (ValueError, KeyError, TypeError, OSError, URLError, subprocess.SubprocessError, VerificationError) as error:
        sys.exit('Verification did not pass: ' + str(error))
