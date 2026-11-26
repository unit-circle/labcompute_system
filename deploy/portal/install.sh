#!/usr/bin/env bash
# First installation from a reviewed Git checkout. Existing installations use the upgrade instructions.
set -euo pipefail
mode=${1:---check}
case "$mode" in --apply|--check) ;; *) echo 'Usage: install.sh [--check | --apply https://portal.example.org ownername]' >&2; exit 2 ;; esac
source_root=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
release=$(git -C "$source_root" rev-parse HEAD)
app=/opt/labcompute
config=/etc/labcompute
data=/data/labcompute
user_path=/data/users
worker=/var/lib/labcompute-worker
helper=/usr/local/libexec/labcompute-fs
runtime_registry=/usr/local/libexec/labcompute-runtimes.py
unit=/etc/systemd/system/labcompute.service
rule=/etc/sudoers.d/labcompute-fs
echo "LabCompute portal $release -> $app, data -> $data, listener -> 127.0.0.1:18747"
[[ $(uname -s) == Linux ]] || { echo 'Ubuntu Linux is required.' >&2; exit 1; }
for tool in python3 git tar systemctl curl sudo visudo useradd groupadd getfacl setfacl; do
    command -v "$tool" >/dev/null || { echo "Missing system tool: $tool" >&2; exit 1; }
done
python3 -c 'import sys, venv; assert sys.version_info >= (3, 10)'
if [[ -e /data || -L /data ]]; then
    data_mode=$(stat -c %a /data)
    if [[ ! -d /data || -L /data || $(stat -c %u /data) != 0 ]] || (( (8#$data_mode & 0022) || !(8#$data_mode & 0001) )); then
        echo '/data must be a traversable, root-managed directory. For a different storage layout use the manual installation.' >&2
        exit 1
    fi
fi
for target in "$app" "$data" "$user_path" "$worker" "$config" "$helper" "$runtime_registry" "$unit" "$rule"; do
    if [[ -e $target || -L $target ]]; then
        echo "Existing path requires the documented manual install/upgrade: $target" >&2
        exit 1
    fi
done
if getent passwd labcompute >/dev/null || getent group labcompute >/dev/null; then
    echo 'An existing labcompute service identity requires manual installation.' >&2; exit 1
fi
if [[ $mode == --check ]]; then
    echo 'Preflight passed. Apply creates service identity, private data root, Python venv, helper and systemd unit.'
    exit 0
fi
[[ $EUID == 0 && $# == 3 ]] || { echo 'Run --apply as root with HTTPS origin and first owner name.' >&2; exit 2; }
origin=$2
owner=$3
[[ $origin =~ ^https://[A-Za-z0-9.-]+(:[0-9]+)?$ && $owner =~ ^[a-z][a-z0-9_-]{1,31}$ ]] || { echo 'Invalid HTTPS origin or owner name.' >&2; exit 2; }
[[ -z $(git -C "$source_root" status --porcelain --untracked-files=no) ]] || { echo 'Use a clean reviewed commit.' >&2; exit 1; }
# Build a root-owned release. Keep its path stable for Python venv entry-point shebangs.
stage=$(mktemp -d /opt/labcompute-release.XXXXXX)
git -C "$source_root" archive "$release" | tar --extract --directory="$stage" --no-same-owner --no-same-permissions
python3 -m venv "$stage/venv"
"$stage/venv/bin/python" -m pip install --only-binary=:all: -r "$stage/requirements.txt"
chmod 0755 "$stage"
ln -sT "$stage" "$app"
groupadd --system labcompute
useradd --system --gid labcompute --home-dir "$worker" --shell /usr/sbin/nologin labcompute
if [[ ! -d /data ]]; then install -d -o root -g root -m 0755 /data; fi
install -d -o labcompute -g labcompute -m 0711 "$data" "$data/users"
ln -sT -- "$data/users" "$user_path"
install -d -o labcompute -g labcompute -m 0700 "$worker"
# Project UIDs may traverse to the public runtime descriptor. Service secrets stay private.
install -d -o root -g labcompute -m 0751 "$config"
install -d -o root -g labcompute -m 0750 "$config/credentials"
install -d -o root -g root -m 0755 /usr/local/libexec
install -o root -g root -m 0755 "$app/deploy/core/labcompute-fs" "$helper"
install -o root -g root -m 0644 "$app/labcompute/runtimes.py" "$runtime_registry"
sudoers_tmp=$(mktemp)
trap 'rm -f -- "$sudoers_tmp"' EXIT
printf '%s\n' 'labcompute ALL=(root) NOPASSWD: /usr/local/libexec/labcompute-fs' > "$sudoers_tmp"
visudo -cf "$sudoers_tmp"
install -o root -g root -m 0440 "$sudoers_tmp" "$rule"
printf '%s\n' "$data" > "$config/filesystem-root"
chmod 0644 "$config/filesystem-root"
install -o root -g labcompute -m 0640 "$app/deploy/portal/portal.env.example" "$config/portal.env"
sed -i -e "s|^LABCOMPUTE_PUBLIC_ORIGIN=.*|LABCOMPUTE_PUBLIC_ORIGIN=$origin|" -e "s|^LABCOMPUTE_PORTAL_URL=.*|LABCOMPUTE_PORTAL_URL=$origin|" "$config/portal.env"
cd "$app"
sudo -u labcompute env LABCOMPUTE_ACCOUNT_PATH="$user_path" LABCOMPUTE_MODE=production LABCOMPUTE_PUBLIC_ORIGIN="$origin" LABCOMPUTE_FS_HELPER="$helper" \
    "$app/venv/bin/python" -m labcompute --data "$data" owner "$owner"
install -o root -g root -m 0644 "$app/deploy/portal/labcompute.service" "$unit"
systemctl daemon-reload
systemctl enable --now labcompute.service
curl --fail --silent --show-error --retry 6 --retry-connrefused --retry-delay 1 http://127.0.0.1:18747/api/health
echo
echo 'Portal installed. Configure your HTTPS reverse proxy and enable the compute/monitoring adapters for this host.'
