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
from dataclasses import dataclass
from email.parser import BytesHeaderParser
from functools import lru_cache
import sys

try:
    from packaging.requirements import InvalidRequirement, Requirement
    from packaging.specifiers import InvalidSpecifier, SpecifierSet
    from packaging.utils import canonicalize_name
except ImportError:
    from pip._vendor.packaging.requirements import InvalidRequirement, Requirement
    from pip._vendor.packaging.specifiers import InvalidSpecifier, SpecifierSet
    from pip._vendor.packaging.utils import canonicalize_name
from .environments import parse_wheel_filename, Version

from .downloads import fetch_archive


def requirements(command):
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
    if 2 <= len(args) <= 17 and args[0] in ('install', 'download'):
        specs = []
        for arg in args[1:]:
            match = re.fullmatch(r'([A-Za-z0-9][A-Za-z0-9._-]{0,159})(?:==([A-Za-z0-9][A-Za-z0-9.!+_-]{0,79}))?', arg)
            if not match:
                break
            if match.groups() not in specs:
                specs.append(match.groups())
        else:
            return specs
    raise HTTPException(422, 'Use pip install or pip download followed by package names, optionally pinned with ==VERSION.')


def verify(path, expected):
    digest = hashlib.sha256()
    with path.open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(chunk)
    if digest.hexdigest() != expected:
        raise HTTPException(502, 'Package checksum differs from the registry.')



@dataclass(frozen=True)
class Wheel:
    name: str
    version: Version
    filename: str
    url: str
    digest: str
    metadata_digest: str


def plan(command, directory, on_resolve=None):
    roots = [Requirement(name + ('==' + version if version else '')) for name, version in requirements(command)]
    order = {tag: rank for rank, tag in enumerate(sys_tags())}
    python_version = '.'.join(map(str, sys.version_info[:3]))
    attempts = 0
    conflict = ''

    @lru_cache(maxsize=128)
    def candidates(name):
        if on_resolve:
            on_resolve(name)
        with tempfile.TemporaryDirectory(dir=directory) as tmp:
            path = Path(tmp) / 'index'
            fetch_archive('https://pypi.org/simple/' + quote(name) + '/', path, 32 * 1024**2,
                          accept='application/vnd.pypi.simple.v1+json', retry=True)
            try:
                files = json.loads(path.read_bytes())['files']
            except (ValueError, KeyError, TypeError):
                raise HTTPException(502, 'Invalid PyPI file index.') from None
        ranked = {}
        for item in files:
            filename = item['filename']
            if not filename.endswith('.whl') or item.get('yanked'):
                continue
            try:
                package, version, _, tags = parse_wheel_filename(filename)
                python_ok = SpecifierSet(item.get('requires-python') or '').contains(python_version)
            except (ValueError, InvalidSpecifier):
                continue
            rank = min((order[t] for t in tags if t in order), default=None)
            if package != name or rank is None or not python_ok:
                continue
            link = urlsplit(item['url'])
            digest = item.get('hashes', {}).get('sha256', '')
            if link.scheme != 'https' or link.netloc != 'files.pythonhosted.org' or not re.fullmatch('[0-9a-f]{64}', digest):
                continue
            metadata = item.get('core-metadata') or item.get('dist-info-metadata')
            md_hash = metadata.get('sha256', '') if isinstance(metadata, dict) else ''
            candidate = Wheel(name, version, filename, item['url'], digest, md_hash)
            if version not in ranked or rank < ranked[version][0]:
                ranked[version] = rank, candidate
        return [ranked[v][1] for v in sorted(ranked, reverse=True)]

    @lru_cache(maxsize=256)
    def dependencies(wheel):
        if not re.fullmatch('[0-9a-f]{64}', wheel.metadata_digest):
            raise HTTPException(422, f'PyPI does not provide verified wheel metadata for {wheel.filename}.')
        with tempfile.TemporaryDirectory(dir=directory) as tmp:
            path = Path(tmp) / 'metadata'
            fetch_archive(wheel.url + '.metadata', path, 2 * 1024**2, retry=True)
            verify(path, wheel.metadata_digest)
            metadata = BytesHeaderParser().parsebytes(path.read_bytes())
        try:
            if canonicalize_name(metadata['Name']) != wheel.name or Version(metadata['Version']) != wheel.version:
                raise ValueError
            return [Requirement(value) for value in metadata.get_all('Requires-Dist', [])]
        except (InvalidRequirement, ValueError, TypeError):
            raise HTTPException(502, 'Invalid wheel dependency metadata for ' + wheel.filename) from None

    def search(chosen):
        nonlocal attempts, conflict
        attempts += 1
        if attempts > 512 or len(chosen) > 128:
            raise HTTPException(422, 'Dependency resolution limit reached. Pin compatible package versions.')
        pending = list(roots)
        seen = set()
        missing = {}
        while pending:
            req = pending.pop()
            if req in seen:
                continue
            seen.add(req)
            name = canonicalize_name(req.name)
            if req.url:
                raise HTTPException(422, 'Only named registry dependencies are supported: ' + name)
            wheel = chosen.get(name)
            if wheel is None:
                missing.setdefault(name, []).append(req)
                continue
            if not req.specifier.contains(wheel.version, prereleases=True):
                conflict = str(req)
                return None
            for dep in dependencies(wheel):
                if dep.marker is None or any(dep.marker.evaluate({'extra': extra}) for extra in {''} | req.extras):
                    pending.append(dep)
        if not missing:
            return list(chosen.values())
        name, constraints = max(missing.items(), key=lambda item: sum(bool(r.specifier) for r in item[1]))
        conflict = ', '.join(map(str, constraints))
        for wheel in candidates(name):
            if all(r.specifier.contains(wheel.version) for r in constraints):
                resolved = search({**chosen, name: wheel})
                if resolved is not None:
                    return resolved
        return None

    result = search({})
    if result is None:
        raise HTTPException(422, 'No compatible wheel set for Python ' + python_version + ': ' + conflict)
    return result
