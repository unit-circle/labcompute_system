"""Package the files the Windows workspace serves locally, using their portal URL paths."""

import argparse
from pathlib import Path
import re
import runpy
from tempfile import NamedTemporaryFile
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


ROOT = Path(__file__).resolve().parents[2]
IDE = ROOT / 'desktop' / 'ide'
SHARED = {'appearance.js', 'art.js', 'project-editor.js', 'package-marks.js',
          'editor.css', 'style.css', 'themes.css'}
NOTICES = {'DOMPurify-Apache.txt': 'dompurify/LICENSE',
           'DOMPurify-MPL.txt': 'dompurify/LICENSE-MPL',
           'Marked.txt': 'marked/LICENSE.md',
           'VSCode-diff.txt': '@vscode/diff/LICENSE'}


def inputs():
    sections = runpy.run_path(str(ROOT / 'desktop' / 'package-server.py'))['SECTIONS']
    common = runpy.run_path(str(ROOT / 'labcompute' / 'web_assets.py'))['COMMON']
    root_files = set(sections[''].split())
    if not SHARED <= common & root_files:
        raise ValueError('A shared desktop asset is missing from the portal release allowlist.')
    live = {name for name in root_files if name.startswith('live') and
            Path(name).suffix in {'.js', '.css', '.html'}}
    files = {name: ROOT / name for name in live | SHARED}

    for name in sections['desktop/brands/'].split():
        if Path(name).suffix in {'.ico', '.jpg', '.png', '.webp', '.svg'}:
            files['package-icons/' + name] = ROOT / 'desktop' / 'brands' / name
    files['package-icons/SOURCES.md'] = ROOT / 'desktop' / 'brands' / 'SOURCES.md'
    dist = IDE / 'dist'
    for name in sections['desktop/ide/dist/'].split():
        files['ide-assets/' + name] = dist / name
    fonts = set(re.findall(r'assets/(codicon-[A-Za-z0-9_-]+\.ttf)', (dist / 'editor.css').read_text('utf-8')))
    if not fonts:
        raise ValueError('Build the Monaco assets in desktop/ide before packaging the frontend.')
    for font in fonts:
        files['ide-assets/assets/' + font] = dist / 'assets' / font
    for name, source in NOTICES.items():
        files['ide-assets/licenses/' + name] = IDE / 'node_modules' / source

    for name, path in files.items():
        if not path.is_file() or path.resolve() != path:
            raise ValueError(f'Missing or linked desktop release input: {name}')
    # A newly referenced UI module must be explicitly distributed, including lazy imports.
    for name in live | SHARED:
        references = re.findall(r"""["'](\./[\w.-]+\.(?:css|js)|/ide-assets/[\w.-]+\.(?:css|js))["']""",
                                files[name].read_text('utf-8'))
        for reference in references:
            asset = reference.removeprefix('./').lstrip('/')
            if asset not in files:
                raise ValueError(f'{name} references an unpackaged asset: {asset}')
    return files


def build(output):
    files = inputs()
    output.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=output.parent, suffix='.building', delete=False) as temp:
        temporary = Path(temp.name)
    try:
        with ZipFile(temporary, 'w') as archive:
            for name, path in sorted(files.items()):
                archive.writestr(ZipInfo(name), path.read_bytes(), compress_type=ZIP_DEFLATED)
        with ZipFile(temporary) as archive:
            if set(archive.namelist()) != set(files) or archive.testzip() is not None:
                raise ValueError('Desktop frontend archive verification failed.')
        temporary.replace(output)
    finally:
        temporary.unlink(missing_ok=True)
    print(f'{output}: {len(files)} frontend assets verified')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True)
    build(parser.parse_args().output.resolve())
