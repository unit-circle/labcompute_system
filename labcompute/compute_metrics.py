"""Node-local measurements. A missing reading is represented by None, never by zero."""
import csv
import io
import json
import math
import os
import re
import shutil
import subprocess
import threading
import time
from pathlib import Path
from datetime import datetime
from typing import NamedTuple

JOB_GROUP = re.compile(r"job[_-]([1-9]\d*)(?:\.scope)?$")
MIB = 1024 * 1024
DCGM_FIELDS = {
    "DCGM_FI_DEV_GPU_TEMP": ("temperature_c", 1),
    "DCGM_FI_DEV_POWER_USAGE": ("power_w", 1),
    "DCGM_FI_DEV_GPU_UTIL": ("utilization_pct", 1),
    "DCGM_FI_DEV_FB_USED": ("memory_used_bytes", MIB),
    "DCGM_FI_DEV_FB_TOTAL": ("memory_total_bytes", MIB),
    "DCGM_FI_DEV_GPU_TEMP_CELSIUS": ("temperature_c", 1),
    "DCGM_FI_DEV_BOARD_POWER_WATTS": ("power_w", 1),
    "DCGM_FI_DEV_GPU_UTIL_RATIO": ("utilization_pct", 100),
    "DCGM_FI_DEV_FB_USED_BYTES": ("memory_used_bytes", 1),
    "DCGM_FI_DEV_FB_TOTAL_BYTES": ("memory_total_bytes", 1),
}


def number(value, factor=1.0):
    try:
        parsed = float(value) * factor
    except (ValueError, TypeError):
        return None
    # DCGM unsupported and missing-field sentinels are huge positive integers.
    return parsed if math.isfinite(parsed) and 0 <= parsed < 9e18 else None


def cgroup_job(cgroups):
    for line in cgroups.splitlines():
        if not line.startswith("0::"):
            continue
        for segment in line[3:].split("/"):
            match = JOB_GROUP.fullmatch(segment)
            if match:
                return match[1]
    return None


class CpuSample(NamedTuple):
    inode: int
    monotonic: float
    sampled_at: float
    usage_usec: int
    cores: float | None
    interval: dict | None


def empty_usage(reason=None):
    return {"cpu_cores": None, "memory_bytes": None, "metrics_reason": reason, "cgroup_sampled_at": None,
            "sample_timestamps": {}, "cpu_interval": None}


class NodeMetrics:
    def __init__(self, cgroup_root=None, proc_root=Path("/proc"), clock=time.monotonic, wall_clock=time.time):
        self.cgroup_root = Path(cgroup_root or "/sys/fs/cgroup")
        self.proc_root = Path(proc_root)
        self.clock = clock
        self.wall_clock = wall_clock
        self.previous = {}
        self.lock = threading.Lock()

    def _job_dirs(self, jobs):
        result = {}
        if not jobs or not self.cgroup_root.is_dir():
            return result
        for root, dirs, _ in os.walk(self.cgroup_root, followlinks=False):
            match = JOB_GROUP.fullmatch(Path(root).name)
            if match:
                if match[1] in jobs:
                    result.setdefault(match[1], []).append(Path(root))
                dirs.clear()  # job_* is the accounting boundary, steps are descendants
        return result

    def cgroups(self, jobs):
        """Return actual CPU cores over the last interval and current cgroup memory."""
        with self.lock:
            dirs = self._job_dirs(set(jobs))
            result, next_previous = {}, {}
            for job in jobs:
                metrics = empty_usage()
                result[job] = metrics
                paths = dirs.get(job, [])
                if len(paths) != 1:
                    metrics["metrics_reason"] = "local_cgroup_unavailable" if not paths else "ambiguous_cgroup"
                    continue
                path = paths[0]
                try:
                    value = int((path / "memory.current").read_text("ascii").strip())
                    if value < 0:
                        raise ValueError("Negative cgroup memory counter")
                    measured = self.wall_clock()
                    metrics["memory_bytes"] = value
                    metrics["sample_timestamps"]["memory_bytes"] = measured
                    metrics["cgroup_sampled_at"] = measured
                except (OSError, ValueError):
                    metrics["metrics_reason"] = "memory_sample_unavailable"
                try:
                    cpu = dict(line.split() for line in (path / "cpu.stat").read_text("ascii").splitlines())
                    value = int(cpu["usage_usec"])
                    if value < 0:
                        raise ValueError("Negative cgroup CPU counter")
                    now = self.clock()
                    measured = self.wall_clock()
                    inode = path.stat().st_ino
                    metrics["cgroup_sampled_at"] = measured
                    # Slurm can recycle job numbers. A new portal workload always starts a new CPU interval.
                    identity = (job, jobs[job].get("id")) if isinstance(jobs,dict) else (job,None)
                    previous = self.previous.get(identity)
                    if (previous and previous.inode == inode and value >= previous.usage_usec and
                            now > previous.monotonic and measured >= previous.sampled_at):
                        # Do not replace a useful interval with concurrent requests a few ms apart.
                        duration = now - previous.monotonic
                        if duration < 0.3:
                            metrics["cpu_cores"] = previous.cores
                            metrics["cpu_interval"] = previous.interval
                            next_previous[identity] = previous
                            if previous.interval:
                                metrics["sample_timestamps"]["cpu_cores"] = previous.interval["end"]
                            else:
                                metrics["metrics_reason"] = "awaiting_second_sample"
                            continue
                        metrics["cpu_cores"] = round((value - previous.usage_usec) / (1e6 * duration), 3)
                        metrics["cpu_interval"] = {"start": previous.sampled_at, "end": measured, "duration_seconds": duration}
                        metrics["sample_timestamps"]["cpu_cores"] = measured
                    else:
                        metrics["metrics_reason"] = "awaiting_second_sample"
                    next_previous[identity] = CpuSample(inode, now, measured, value, metrics["cpu_cores"], metrics["cpu_interval"])
                except (OSError, KeyError, ValueError):
                    metrics["metrics_reason"] = "cpu_sample_unavailable"
            self.previous = next_previous
            return result

    @staticmethod
    def allocation(row, directory=Path("/run/labcompute-allocations")):
        if not row["gpus"] or row["state"] in {"PENDING","SUBMITTING"}:
            return []
        job=row.get("scheduler_id") or ""
        if not str(job).isdigit():
            return None
        try:
            path=directory/(str(job)+".json")
            info=path.lstat()
            if directory.is_symlink() or path.is_symlink() or directory.stat().st_uid or info.st_uid or (directory.stat().st_mode|info.st_mode)&0o022:
                return None
            item=json.loads(path.read_text("utf-8"))
            if (item["runtime_user"]!=row["runtime_user"] or item["scheduler_id"]!=job or
                item["allocated_at"]+1<datetime.fromisoformat(row["created_at"]).timestamp() or
                len(item["uuids"])!=row["gpus"] or len(set(item["uuids"]))!=row["gpus"]):
                return None
            return item["uuids"]
        except (KeyError,TypeError,ValueError,OSError):
            return None

    @staticmethod
    def _query(binary, topic, fields):
        env = {**os.environ, "LC_ALL": "C"}
        result = subprocess.run([binary, "--query-" + topic + "=" + fields, "--format=csv,noheader,nounits"],
                                capture_output=True, timeout=4, check=True, env=env)
        return list(csv.reader(io.StringIO(result.stdout.decode("utf-8", "replace")), skipinitialspace=True))

    def gpus(self, workloads):
        binary = shutil.which("nvidia-smi")
        if not binary:
            return [], ["nvidia_smi_unavailable"]
        try:
            readings = self._query(binary, "gpu", "uuid,index,name,memory.used,memory.total,utilization.gpu,temperature.gpu,power.draw")
            observed_at = self.wall_clock()
        except (OSError, subprocess.SubprocessError):
            return [], ["nvidia_smi_unavailable"]
        devices = {}
        for row in readings:
            if len(row) != 8:
                continue
            uuid, idx, name, used, total, util, temp, power = (part.strip() for part in row)
            if not idx.isdecimal() or not uuid.startswith("GPU-"):
                continue
            values = {
                "memory_used_bytes": number(used, MIB), "memory_total_bytes": number(total, MIB),
                "utilization_pct": number(util), "temperature_c": number(temp), "power_w": number(power),
            }
            devices[uuid] = {
                "uuid": uuid, "index": int(idx), "name": name, **values,
                "sample_timestamps": {field: observed_at for field, value in values.items() if value is not None},
                "sample_sources": {field: "nvidia-smi" for field, value in values.items() if value is not None},
                "processes": [], "process_sample_available": False, "processes_sampled_at": None, "source": "nvidia-smi",
            }
        errors = []
        try:
            processes = self._query(binary, "compute-apps", "gpu_uuid,pid,used_gpu_memory")
            processes_at = self.wall_clock()
        except (OSError, subprocess.SubprocessError):
            return list(devices.values()), ["gpu_process_sample_unavailable"]
        incomplete = set()
        for row in processes:
            if not row or len(row)==1 and row[0].strip().lower() in {"","no running processes found"}:
                continue
            if len(row) != 3:
                incomplete.update(devices)
                continue
            uuid, pid, memory = (part.strip() for part in row)
            if uuid not in devices:
                incomplete.update(devices)
                continue
            if not pid.isdecimal():
                incomplete.add(uuid)
                continue
            try:
                job = cgroup_job((self.proc_root / pid / "cgroup").read_text("utf-8"))
            except OSError:
                job = None
            workload = workloads.get(job, {})
            devices[uuid]["processes"].append({
                "pid": int(pid), "memory_bytes": number(memory, MIB), "sampled_at": processes_at,
                "workload_id": workload.get("id"), "project_id": workload.get("project_id"),
                "project_name": workload.get("project_name"), "owner": workload.get("owner"),
            })
        for uuid, device in devices.items():
            if uuid not in incomplete:
                device["process_sample_available"] = True
                device["processes_sampled_at"] = processes_at
        if incomplete:
            errors.append("gpu_process_sample_unavailable")
        return list(devices.values()), errors


def merge_dcgm(devices, series, now, max_age=45):
    """Merge only recent device-level series from one explicit local Prometheus target."""
    by_uuid = {d["uuid"]: d for d in devices}
    observed = {}
    for sample in series:
        metric = sample.get("metric", {})
        uuid = metric.get("UUID")
        name = metric.get("__name__")
        field = DCGM_FIELDS.get(name)
        pair = sample.get("value", [])
        # Job-labeled metrics and MIG instances duplicate or partition whole-card series.
        if not field or not uuid or not uuid.startswith("GPU-") or len(pair) != 2 or any(
                metric.get(k) for k in ("hpc_job", "GPU_I_ID", "GPU_I_PROFILE")):
            continue
        stamp, val = number(pair[0]), number(pair[1], field[1])
        if stamp is None or not 0 <= now - stamp <= max_age or val is None:
            continue
        key = (uuid, name)
        if key in observed:
            observed[key] = None  # ambiguous target, preserve local reading
        else:
            observed[key] = (metric, val, stamp)
    # Deployments may publish both unit conventions during exporter upgrades.
    latest = {}
    for (uuid, name), reading in observed.items():
        if reading is None:
            continue
        field=DCGM_FIELDS[name][0]
        metric, val, stamp = reading
        if stamp<latest.get((uuid,field),0):
            continue
        latest[uuid,field]=stamp
        if uuid not in by_uuid:
            dev = {"uuid": uuid, "index": int(metric["gpu"]) if str(metric.get("gpu")).isdigit() else None,
                   "name": metric.get("modelName") or uuid, "processes": [], "process_sample_available": False,
                   "processes_sampled_at": None, "sample_timestamps": {}, "sample_sources": {},
                   **{x[0]: None for x in DCGM_FIELDS.values()}}
            by_uuid[uuid] = dev
            devices.append(dev)
        by_uuid[uuid][field] = val
        by_uuid[uuid].setdefault("sample_timestamps", {})[field] = stamp
        by_uuid[uuid].setdefault("sample_sources", {})[field] = "dcgm"
        by_uuid[uuid]["source"] = "dcgm"
    return any(reading is not None for reading in observed.values())
