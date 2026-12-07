"""Read the GPU software versions visible to the node service, independent of project packages."""
import os
import re
import subprocess
import threading
import time
from pathlib import Path
from xml.etree import ElementTree


VERSION = r"[0-9]{1,5}(?:\.[0-9]{1,5}){1,3}"


def find_tool(name):
    # Resolve only from absolute service search paths, never the current project directory.
    dirs = os.get_exec_path()
    if name == "nvcc":
        roots = [os.getenv(key) for key in ("CUDA_HOME", "CUDA_PATH")]
        if os.name == "posix":
            roots.append("/usr/local/cuda")
        dirs.extend(str(Path(root) / "bin") for root in roots if root and Path(root).is_absolute())
    if os.name == "nt":
        name += ".exe"
    for directory in dirs:
        if not Path(directory).is_absolute():
            continue
        candidate = Path(directory) / name
        if candidate.is_file() and os.access(candidate, os.X_OK):
            return str(candidate)
    return None


def command(binary, *args, timeout=3, required=False):
    try:
        result = subprocess.run([binary, *args], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                stderr=subprocess.DEVNULL, check=True, timeout=timeout,
                                env={**os.environ, "LC_ALL": "C"},
                                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        return result.stdout.decode("utf-8", "replace")
    except (OSError, subprocess.SubprocessError):
        if required:
            raise
        return ""


def driver_versions(binary):
    output = command(binary, "--version")
    def reading(label):
        match = re.search(r"^\s*(?:" + label + r")\s*:\s*(" + VERSION + r")\s*$", output, re.M | re.I)
        return match.group(1) if match else None
    driver = reading("KMD version") or reading("DRIVER version")
    cuda = reading("CUDA UMD version") or reading("CUDA version")
    if not driver or not cuda:
        # Older drivers can omit the version table, but expose the same fields in the query XML.
        try:
            xml = ElementTree.fromstring(command(binary, "-q", "-x"))
        except ElementTree.ParseError:
            return driver, cuda
        for name in ("driver_version", "kmd_version"):
            raw = (xml.findtext(name) or "").strip()
            if not driver and re.fullmatch(VERSION, raw):
                driver = raw
        for name in ("cuda_version", "cuda_umd_version"):
            raw = (xml.findtext(name) or "").strip()
            if not cuda and re.fullmatch(VERSION, raw):
                cuda = raw
    return driver, cuda


def read_node_software():
    smi, nvcc = find_tool("nvidia-smi"), find_tool("nvcc")
    driver, cuda = driver_versions(smi) if smi else (None, None)
    compiler = command(nvcc, "--version") if nvcc else ""
    match = re.search(r"\brelease\s+(" + VERSION + r")\b", compiler)
    return {"driver_version": driver, "cuda_driver_max": cuda,
            "toolkits": toolkit_versions(), "cuda_toolkit": match.group(1) if match else None, "sampled_at": time.time()}


class NodeSoftware:
    def __init__(self):
        self.lock = threading.Lock()
        self.expires = 0
        self.versions = None

    def snapshot(self):
        with self.lock:
            if self.versions is None or time.monotonic() >= self.expires:
                self.versions = read_node_software()
                self.expires = time.monotonic() + 60
            return self.versions.copy()



def toolkit_root(version):
    if not isinstance(version, str) or not re.fullmatch(r'[0-9]{1,3}\.[0-9]{1,3}', version) or os.name != 'posix':
        return None
    root = Path('/usr/local') / ('cuda-' + version)
    try:
        if root.resolve(strict=True) != root or not (root/'bin/nvcc').is_file():
            return None
        for path in (root, *root.parents, root/'bin', (root/'bin/nvcc').resolve(strict=True)):
            info = path.stat()
            if info.st_uid or info.st_mode & 0o022:
                return None
        if not (root/'bin/nvcc').resolve().is_relative_to(root):
            return None
    except OSError:
        return None
    return root


def toolkit_versions():
    return sorted((p.name[5:] for p in Path('/usr/local').glob('cuda-*') if toolkit_root(p.name[5:])),
                  key=lambda value: tuple(map(int, value.split('.'))), reverse=True)


def checked_toolkit(version):
    if not version:
        return ''
    root = toolkit_root(version)
    if not root:
        from fastapi import HTTPException
        raise HTTPException(409, 'The selected CUDA Toolkit is unavailable. Choose an installed version or the default environment.')
    return str(root)


def driver_catalog():
    tool = find_tool('ubuntu-drivers')
    if not tool:
        return {'candidates': [], 'recommended': [], 'available': False}
    found, recommended = set(), set()
    for line in command(tool, 'devices', timeout=20, required=True).splitlines():
        match = re.match(r'^\s*driver\s*:\s*(nvidia-driver-[0-9]{3,4}(?:-server)?(?:-open)?)\s+-', line)
        if match:
            found.add(match[1])
            if 'recommended' in line[match.end():].split():
                recommended.add(match[1])
    return {'candidates': sorted(found), 'recommended': sorted(recommended), 'available': True}
