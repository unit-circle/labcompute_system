#!/bin/sh
# Prepare an operator-owned runtime for a single-node systemd user portal.
set -eu
umask 077
root=${1:?Usage: prepare-ssh-notebooks.sh ABSOLUTE_RUNTIME_DIRECTORY}
case "$root" in /*) ;; *) echo "Supply an absolute runtime directory" >&2; exit 2;; esac
[ "$(id -u)" != 0 ] || { echo "Run as the portal service user" >&2; exit 1; }
mkdir -p "$root/tools"
if [ ! -x "$root/tools/usr/bin/bwrap" ]; then
    scratch=$(mktemp -d "$root/tools/package.XXXXXXXX")
    (cd "$scratch" && apt-get download bubblewrap && dpkg-deb -x ./*.deb "$root/tools")
fi
"$root/tools/usr/bin/bwrap" --unshare-all --ro-bind / / -- /usr/bin/true
python3 -m venv "$root/python"
"$root/python/bin/python" -m pip install 'jupyterlab>=4,<5' 'ipykernel>=6,<8'
"$root/python/bin/python" -I -c 'import jupyterlab, ipykernel, websocket'
printf 'Notebook runtime ready: %s\n' "$root"
