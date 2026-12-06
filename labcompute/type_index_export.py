"""Copy static Python type sources inside a site-owned compute image without importing packages."""
import json
import os
import stat
import sys
import sysconfig
from pathlib import Path


def export(destination):
    files = total_bytes = 0
    roots = dict.fromkeys(sysconfig.get_path(key) for key in ("purelib","platlib"))
    for raw in roots:
        root = Path(raw)
        if not root.is_dir():
            continue
        for current, dirs, names in os.walk(root, followlinks=False):
            base = Path(current)
            dirs[:] = [name for name in dirs if not name.startswith(".") and
                       name not in {"__pycache__","node_modules"} and not (base/name).is_symlink()]
            for name in sorted(names):
                if not (name.endswith((".py",".pyi")) or name == "py.typed"):
                    continue
                source = base / name
                info = source.lstat()
                if not stat.S_ISREG(info.st_mode):
                    continue
                target = destination / source.relative_to(root)
                if target.exists():
                    continue
                if info.st_size > 16*1024**2 or files >= 160000 or total_bytes+info.st_size > 2*1024**3:
                    raise ValueError("Image's static type sources exceed the export limit")
                target.parent.mkdir(parents=True, exist_ok=True)
                with source.open("rb") as src, target.open("xb") as out:
                    while chunk := src.read(256*1024):
                        out.write(chunk)
                target.chmod(0o444)
                files += 1
                total_bytes += info.st_size
    return {"python":".".join(map(str,sys.version_info[:3])), "files":files}


if __name__ == "__main__":
    print(json.dumps(export(Path("/labcompute-ide-output"))))
