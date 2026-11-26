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


class NodeMetrics:
    def __init__(self, cgroup_root=None, proc_root=Path("/proc"), clock=time.monotonic):
        self.cgroup_root = Path(cgroup_root or "/sys/fs/cgroup")
        self.proc_root = Path(proc_root)
        self.clock = clock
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
            now = self.clock()
            dirs = self._job_dirs(set(jobs))
            result, next_previous = {}, {}
            for job in jobs:
                metrics = {"cpu_cores": None, "memory_bytes": None, "metrics_reason": None}
                result[job] = metrics
                paths = dirs.get(job, [])
                if len(paths) != 1:
                    metrics["metrics_reason"] = "local_cgroup_unavailable" if not paths else "ambiguous_cgroup"
                    continue
                path = paths[0]
                try:
                    value = int((path / "memory.current").read_text("ascii").strip())
                    metrics["memory_bytes"] = value if value >= 0 else None
                except (OSError, ValueError):
                    metrics["metrics_reason"] = "memory_sample_unavailable"
                try:
                    cpu = dict(line.split() for line in (path / "cpu.stat").read_text("ascii").splitlines())
                    value = int(cpu["usage_usec"])
                    inode = path.stat().st_ino
                    previous = self.previous.get(job)
                    if previous and previous[0] == inode and value >= previous[2] and now > previous[1]:
                        # Do not replace a useful interval with concurrent requests a few ms apart.
                        if now - previous[1] < 0.3:
                            metrics["cpu_cores"] = previous[3]
                            next_previous[job] = previous
                            if previous[3] is None:
                                metrics["metrics_reason"] = "awaiting_second_sample"
                            continue
                        metrics["cpu_cores"] = round((value - previous[2]) / (1e6 * (now - previous[1])), 3)
                    else:
                        metrics["metrics_reason"] = "awaiting_second_sample"
                    next_previous[job] = (inode, now, value, metrics["cpu_cores"])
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
        except (OSError, subprocess.SubprocessError):
            return [], ["nvidia_smi_unavailable"]
        devices = {}
        for row in readings:
            if len(row) != 8:
                continue
            uuid, idx, name, used, total, util, temp, power = (part.strip() for part in row)
            if not idx.isdecimal() or not uuid.startswith("GPU-"):
                continue
            devices[uuid] = {
                "uuid": uuid, "index": int(idx), "name": name,
                "memory_used_bytes": number(used, MIB), "memory_total_bytes": number(total, MIB),
                "utilization_pct": number(util), "temperature_c": number(temp), "power_w": number(power),
                "processes": [], "process_sample_available": True, "source": "nvidia-smi",
            }
        errors = []
        try:
            processes = self._query(binary, "compute-apps", "gpu_uuid,pid,used_gpu_memory")
        except (OSError, subprocess.SubprocessError):
            for device in devices.values():
                device["process_sample_available"] = False
            return list(devices.values()), ["gpu_process_sample_unavailable"]
        for row in processes:
            if len(row) != 3:
                continue
            uuid, pid, memory = (part.strip() for part in row)
            if uuid not in devices or not pid.isdecimal():
                continue
            try:
                job = cgroup_job((self.proc_root / pid / "cgroup").read_text("utf-8"))
            except OSError:
                job = None
            workload = workloads.get(job, {})
            devices[uuid]["processes"].append({
                "pid": int(pid), "memory_bytes": number(memory, MIB),
                "workload_id": workload.get("id"), "project_id": workload.get("project_id"),
                "project_name": workload.get("project_name"), "owner": workload.get("owner"),
            })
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
                   **{x[0]: None for x in DCGM_FIELDS.values()}}
            by_uuid[uuid] = dev
            devices.append(dev)
        by_uuid[uuid][field] = val
        by_uuid[uuid]["source"] = "dcgm"
    return any(reading is not None for reading in observed.values())
