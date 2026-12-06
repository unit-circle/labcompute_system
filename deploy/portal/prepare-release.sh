#!/usr/bin/env bash
# Build in the final release directory so venv launcher paths remain valid.
set -euo pipefail
source_root=$1
release=$2
stage=$3
# Other identities must be able to read this root-owned code and execute its Python.
# This mask belongs only to the release subprocess, never to portal data or secrets.
umask 0022
git -C "$source_root" archive "$release" | tar --extract --directory="$stage" --no-same-owner --no-same-permissions
python3 -m venv "$stage/venv"
"$stage/venv/bin/python" -m pip install --only-binary=:all: -r "$stage/requirements.txt"
if [[ -f "$stage/desktop/ide/package-lock.json" ]]; then
    node -e 'if (Number(process.versions.node.split(".")[0]) < 24) process.exit(1)' || { echo 'Desktop editing needs Node.js 24 or newer on the portal.' >&2; exit 1; }
    (cd "$stage/desktop/ide" && npm ci --include=dev --no-audit --no-fund && npm run build && npm prune --omit=dev --ignore-scripts --no-audit --no-fund)
fi
chmod 0755 "$stage"
