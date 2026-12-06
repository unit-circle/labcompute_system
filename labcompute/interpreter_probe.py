"""Standalone Python metadata probe for the interpreter inside a trusted runtime image."""
import json
import re
import site
import sys
import sysconfig
from importlib.metadata import distributions
from pathlib import Path


def probe(torch_build):
    if len(sys.argv) > 1:
        roots = json.loads(sys.argv[1])
    else:
        # Python <3.14 needs an explicit virtualenv prefix when started with -S.
        prefix = Path(sys.executable).parent.parent
        venv_config = prefix / 'pyvenv.cfg'
        prefixes = list(site.PREFIXES)
        if venv_config.is_file():
            allow_base = re.search(r'(?im)^include-system-site-packages\s*=\s*true\s*$', venv_config.read_text())
            prefixes = [str(prefix)] + (prefixes if allow_base else [])
        roots = site.getsitepackages(prefixes)
        if venv_config.is_file():
            # Debian's -S site.getsitepackages() returns only dist-packages for an
            # explicit prefix. Compute the venv layout without loading any .pth.
            schemes = sysconfig.get_scheme_names()
            scheme = 'venv' if 'venv' in schemes else ('nt' if sys.platform == 'win32' else 'posix_prefix')
            paths = sysconfig.get_paths(scheme=scheme, vars={'base': str(prefix), 'platbase': str(prefix)})
            roots = [paths['purelib'], paths['platlib']] + roots
        else:
            roots += [sysconfig.get_path('purelib'), sysconfig.get_path('platlib')]
    roots = list(dict.fromkeys(str(Path(root).resolve()) for root in roots if root and Path(root).is_dir()))
    package_map = {}
    torch = {'status': 'unknown', 'version': None, 'cuda': None}
    for root in roots:
        for dist in distributions(path=[root]):
            meta = dist.metadata
            name, version = meta.get('Name', ''), meta.get('Version', '')
            if not (re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9_.-]{0,199}', name) and
                    re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9!_.+\-]{0,199}', version)):
                continue
            key = re.sub(r'[-_.]+', '-', name).lower()
            if key in package_map:
                continue
            package_map[key] = {'name': name, 'version': version}
            if key == 'torch':
                # torch_build is supplied from the same source as the project overlay probe.
                torch = torch_build(root)
            if len(package_map) > 8192:
                raise ValueError('Inventory too large')
    return {'python': '.'.join(map(str, sys.version_info[:3])), 'packages': list(package_map.values()),
            'torch_build': torch, 'analysis_roots': roots}
