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
chmod 0755 "$stage"
