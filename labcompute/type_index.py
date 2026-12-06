"""Publish and resolve a read-only type index for an exact, site-managed SIF image."""
import argparse
import errno
import hashlib
import json
import os
import re
import stat
import subprocess
import tempfile
from pathlib import Path

from .runtimes import RuntimeConfigError, _trusted_file, apptainer_executable, resolve_runtime


INDEX_ROOT = Path("/var/lib/labcompute/type-index")


def index_binding(runtime):
    image = Path(runtime["image"])
    info = image.stat()
    if not stat.S_ISREG(info.st_mode):
        raise ValueError("Invalid runtime image")
    identity = {"runtime":runtime["id"], "fingerprint":runtime["fingerprint"], "image":str(image),
                "device":info.st_dev, "inode":info.st_ino, "size":info.st_size,
                "mtime_ns":info.st_mtime_ns, "ctime_ns":info.st_ctime_ns}
    key = hashlib.sha256(json.dumps(identity,sort_keys=True).encode()).hexdigest()
    return identity, INDEX_ROOT/key


def published_index(runtime):
    if os.name != "posix" or not runtime["image"]:
        return None
    try:
        identity, directory = index_binding(runtime)
        metadata = directory/"index.json"
        _trusted_file(metadata)
        with metadata.open("rb") as stream:
            data = json.loads(stream.read(4096))
        packages = directory/"site-packages"
        info = packages.lstat()
        if (not isinstance(data,dict) or not stat.S_ISDIR(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o022
                or data.get("binding") != identity or not re.fullmatch(r"[a-f0-9]{64}",data.get("sha256",""))):
            return None
        return packages
    except (OSError, TypeError, ValueError, RuntimeConfigError):
        return None


def publish(runtime_id):
    if os.name != "posix" or os.geteuid() != 0:
        raise ValueError("Publish the type index as the site's root administrator on Ubuntu")
    runtime = resolve_runtime(runtime_id,production=True)
    if not runtime["image"]:
        raise ValueError("Select a configured SIF runtime")
    if (existing := published_index(runtime)) is not None:
        return existing
    identity, directory = index_binding(runtime)
    for parent in (Path("/var/lib"), INDEX_ROOT.parent, INDEX_ROOT):
        if parent != Path("/var/lib"):
            parent.mkdir(mode=0o755,exist_ok=True)
        info = parent.lstat()
        if not stat.S_ISDIR(info.st_mode) or info.st_uid or info.st_mode & 0o022:
            raise ValueError("Type index must reside under a protected administrator-owned directory")
    with tempfile.TemporaryDirectory(dir=INDEX_ROOT,prefix=".build-") as work:
        staging = Path(work)/"index"
        packages = staging/"site-packages"
        packages.mkdir(parents=True,mode=0o755)
        command = [apptainer_executable(True),"exec","--containall","--cleanenv","--no-home",
                   "--no-mount","hostfs,bind-paths,cwd","--pwd","/","--bind",str(packages)+":/labcompute-ide-output:rw",
                   runtime["image"],"python3","-I","-S","-"]
        script = Path(__file__).with_name("type_index_export.py").read_bytes()
        probe = subprocess.run(command,input=script,check=True,cwd="/",stdout=subprocess.PIPE,timeout=600,
                               env={"HOME":"/root","PATH":"/usr/local/bin:/usr/bin:/bin","LANG":"C"})
        report = json.loads(probe.stdout)
        if runtime["python"] and report["python"].split(".")[:len(runtime["python"].split("."))] != runtime["python"].split("."):
            raise ValueError("Image Python differs from its runtime profile")
        checksum = hashlib.sha256()
        with Path(runtime["image"]).open("rb") as stream:
            while chunk := stream.read(1024*1024):
                checksum.update(chunk)
        if index_binding(runtime)[0] != identity:
            raise ValueError("Runtime image changed during export")
        metadata = staging/"index.json"
        metadata.write_text(json.dumps({"binding":identity,"sha256":checksum.hexdigest(),**report}),encoding="utf-8")
        metadata.chmod(0o444)
        for current,_,_ in os.walk(staging,topdown=False):
            Path(current).chmod(0o555)
        try:
            staging.rename(directory)
        except OSError as error:
            if error.errno not in (errno.EEXIST,errno.ENOTEMPTY):
                raise
        if not published_index(runtime):
            raise ValueError("Existing type index could not be verified")
        return directory/"site-packages"


if __name__ == "__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("runtime",help="Configured site-owned interpreter profile ID")
    print(publish(parser.parse_args().runtime))
