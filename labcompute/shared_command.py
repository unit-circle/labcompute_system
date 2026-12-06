"""Resolve a public-library installation command to a verified wheel for this server."""
import hashlib
import json
import re
import shlex
import tempfile
from pathlib import Path
from urllib.parse import quote, urlsplit

from fastapi import HTTPException
try:
    from packaging.tags import sys_tags
except ImportError:
    from pip._vendor.packaging.tags import sys_tags
from .environments import parse_wheel_filename, Version

from .downloads import fetch_archive


def requirement(command):
    try:
        args = shlex.split(command)
    except ValueError:
        args = []
    for prefix in (['python', '-m', 'pip'], ['python3', '-m', 'pip'], ['pip'], ['pip3']):
        if args[:len(prefix)] == prefix:
            args = args[len(prefix):]
            break
    else:
        args = []
    if len(args) == 2 and args[0] in ('install', 'download'):
        match = re.fullmatch(r'([A-Za-z0-9][A-Za-z0-9._-]{0,159})(?:==([A-Za-z0-9][A-Za-z0-9.!+_-]{0,79}))?', args[1])
        if match:
            return match.groups()
    raise HTTPException(422, 'Use pip install NAME, pip install NAME==VERSION or pip download NAME==VERSION.')


def resolve(command, directory):
    name, version = requirement(command)
    url = 'https://pypi.org/pypi/' + quote(name) + ('/' + quote(version) if version else '') + '/json'
    with tempfile.TemporaryDirectory(dir=directory) as tmp:
        info = Path(tmp) / 'metadata'
        fetch_archive(url, info, 16 * 1024**2)
        try:
            files = json.loads(info.read_bytes())['urls']
        except (KeyError, ValueError, TypeError):
            raise HTTPException(502, 'Invalid registry response.') from None
    order = {tag: index for index, tag in enumerate(sys_tags())}
    choices = []
    for item in files:
        if item.get('yanked') or item.get('packagetype') != 'bdist_wheel':
            continue
        try:
            _, wheel_version, _, tags = parse_wheel_filename(item['filename'])
            if version and Version(version) != wheel_version:
                continue
        except (KeyError, ValueError):
            continue
        ranks = [order[tag] for tag in tags if tag in order]
        link = urlsplit(item['url'])
        digest = item.get('digests', {}).get('sha256', '')
        if ranks and link.scheme == 'https' and link.netloc == 'files.pythonhosted.org' and re.fullmatch('[0-9a-f]{64}', digest):
            choices.append((min(ranks), item['url'], digest))
    if not choices:
        raise HTTPException(422, 'No compatible wheel for the server Python. Supply a wheel URL or upload an archive.')
    _, url, digest = min(choices)
    return url, digest


def verify(path, expected):
    digest = hashlib.sha256()
    with path.open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(chunk)
    if digest.hexdigest() != expected:
        raise HTTPException(502, 'Package checksum differs from the registry.')
