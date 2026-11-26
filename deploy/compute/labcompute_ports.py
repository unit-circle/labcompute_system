"""Linux socket ownership check for the single-node JupyterHub deployment."""
from pathlib import Path


def owns_listener(port, uid, proc=Path("/proc/net")):
    owners = set()
    for name in ("tcp", "tcp6"):
        try:
            lines = (proc / name).read_text("ascii").splitlines()[1:]
        except FileNotFoundError:
            continue
        except OSError:
            return False
        for line in lines:
            fields = line.split()
            if len(fields) <= 7 or fields[3] != "0A":
                continue
            try:
                local_port = int(fields[1].rsplit(":", 1)[-1], 16)
                if local_port == port:
                    owners.add(int(fields[7]))
            except ValueError:
                return False
    return owners == {uid}
