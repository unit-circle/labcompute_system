#!/bin/sh
# One-time installation for a portal already running as a systemd user service.
set -eu
[ "$(id -u)" = 0 ] || { echo 'Run using sudo' >&2; exit 1; }
account=${1:?Specify the portal Unix account}
unit=${2:?Specify the portal systemd user unit}
case "$account" in ''|*[!A-Za-z0-9_-]*) exit 2;; esac
case "$unit" in ''|*[!A-Za-z0-9_.@-]*|*.service.service) exit 2;; *.service) ;; *) exit 2;; esac
uid=$(id -u "$account")
[ "$uid" -gt 0 ]
state=${3:?Specify the full portal state.sqlite3 path}
install -d -o root -g root -m 0700 /etc/labcompute-owner-power
# This is a one-time independent verifier; editing the portal DB cannot confer host power.
if ! test -s /etc/labcompute-owner-power/owner.json; then
    umask 077
    temp=$(mktemp /etc/labcompute-owner-power/.owner.XXXXXX)
    trap 'rm -f "$temp"' EXIT
    runuser -u "$account" -- /usr/bin/python3 -I - "$state" > "$temp" <<'PY'
import json,sqlite3,sys
from pathlib import Path
db=sqlite3.connect(Path(sys.argv[1]).resolve(strict=True).as_uri()+'?mode=ro',uri=True)
rows=db.execute("SELECT salt,verifier FROM users WHERE role='owner' AND enabled=1 AND deleting=0").fetchall()
if len(rows)!=1 or len(rows[0][0])!=16 or len(rows[0][1])!=32:
    raise SystemExit('Expected one active owner')
print(json.dumps(dict(salt=rows[0][0].hex(),verifier=rows[0][1].hex())))
PY
    mv "$temp" /etc/labcompute-owner-power/owner.json
    umask 022
fi
src=$(dirname "$(readlink -f "$0")")
install -d -m 0755 /usr/local/libexec
install -o root -g root -m 0755 "$src/labcompute-power-control.py" /usr/local/libexec/labcompute-power-control
cat > /etc/systemd/system/labcompute-owner-power.socket <<EOF
[Unit]
Description=LabCompute owner power control
[Socket]
ListenStream=/run/labcompute-owner-power.sock
SocketUser=$account
SocketMode=0600
Accept=yes
RemoveOnStop=yes
[Install]
WantedBy=sockets.target
EOF
cat > /etc/systemd/system/labcompute-owner-power@.service <<EOF
[Unit]
Description=LabCompute authorized host power request
[Service]
ExecStart=/usr/bin/python3 -I /usr/local/libexec/labcompute-power-control
Environment=PORTAL_UID=$uid PORTAL_UNIT=$unit
StandardInput=socket
StandardOutput=socket
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=read-only
PrivateTmp=yes
TimeoutStartSec=15
EOF
systemctl daemon-reload
systemctl enable --now labcompute-owner-power.socket
systemctl is-active --quiet labcompute-owner-power.socket
echo 'Owner power broker installed and listening.'
