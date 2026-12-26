"""Build and verify the portable Ubuntu portal test archive from a prepared checkout."""
import argparse
import gzip
import hashlib
import io
import os
import tarfile
import tempfile
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
PREFIX = 'labcompute-server/'
MANIFEST = 'SERVER-FILES.sha256'
IDE = 'desktop/ide/'
PYRIGHT = IDE + 'node_modules/pyright/'

# Parts are explicitly distributed so adding a private configuration or a test workspace
# anywhere in the checkout never silently makes it into a release.
SECTIONS = {
    '': '''README.md requirements.txt index.html live.html style.css themes.css editor.css jupyter.css ops.css live.css
           app.js appearance.js art.js covers.js jupyter-preview.js jupyter-state.js language.js live-admin.js
           live-instruments.css live-energy.js live-monitor.js live-monitor.css live-devices.css
           live-explorer.css live-catalog.css live-hardware.css live-studio.css live-studio.js
           live-navigation.js live-console.css live-storage.css live-workbench.css live-workbench.js live-updates.js live-explorer.js live-ai-settings.js live-assets.js live-transfers.js live-base.js live-compute.js live-editor.js live-history.js live-ide-ai.js
           live-ide-intelligence.js live-ide.js live-performance.js live-project.js live-project-covers.js live.js model.js ops-preview.js ops-state.js
           package-import.js package-marks.js project-editor.js''',
    'labcompute/': '''__init__.py __main__.py account_names.py assets.py assets_api.py backup.py compute_api.py
           compute_backends.py compute_metrics.py compute_ood.py compute_service.py core.py core_api.py downloads.py
           environments.py file_preview.py gpu_software.py intelligence.py interpreter_probe.py local_interpreters.py
           shared_command.py transfer_jobs.py memory_policy.py performance.py storage.py project_link.py package_index.py network.py notebook_cpu.py notebook_kernel.py ssh_notebooks.py ops.py power.py preview.py project_environment.py runtimes.py server.py torch_version.py type_index.py
           type_index_export.py web_assets.py''',
    'docs/': 'design.md verification.md',
    'docs/screenshots/': 'dashboard.png project.png environment.png files-dark.png roster.png transfer.png updates.png',
    'deploy/compute/': '''README.md prepare-ssh-notebooks.sh allocation-hook compute-runtime.example.json container.def epilog jupyterhub_config.py
           labcompute-project-slurm labcompute-slurm labcompute_hub.py labcompute_ports.py prolog slurm-cgroup.conf.example''',
    'deploy/compute/ondemand/': '''cluster.yml labcompute-ood.service labcompute-ood.socket ood-users.example.json
           labcompute_queue/manifest.yml labcompute_queue/passenger_wsgi.py labcompute_queue/public/.keep''',
    'deploy/core/': 'README.md backup.md labcompute-fs',
    'deploy/monitoring/': 'README.md dcgm-counters.csv labcompute-storage.service labcompute-storage.timer labcompute-power.service labcompute-power.timer grafana-datasource.yml grafana-provider.yml labcompute-gpus.json prometheus.yml',
    'deploy/portal/': 'enable-owner-power.sh labcompute-power-control.py labcompute-connect.py README.md 50-labcompute-services.rules Caddyfile.example install.sh labcompute.service portal.env.example prepare-release.sh',
    'desktop/': 'README.md',
    'desktop/covers/': 'chip-tray.webp wafer.webp vision.webp robot.webp dual-arm.webp turbine.webp optics.webp compute.webp',
    'desktop/terminal/': 'index.html app.js xterm.css xterm.js LICENSE',
    'desktop/brands/': 'SOURCES.md franka-login.jpg jupyter.svg matplotlib.ico numpy.svg opencv.png pandas.svg python.png pytorch.webp scipy.svg',
    IDE: 'package.json package-lock.json build.mjs engine.mjs',
    IDE + 'dist/': 'editor.js editor.worker.js editor.css licenses/Monaco-LICENSE.txt licenses/Monaco-ThirdPartyNotices.txt.txt',
    PYRIGHT: '''LICENSE.txt package.json index.js langserver.index.js dist/pyright.js dist/pyright-langserver.js
           dist/pyright-internal.js dist/vendor.js dist/typeshed-fallback/LICENSE dist/typeshed-fallback/README.md
           dist/typeshed-fallback/commit.txt dist/typeshed-fallback/stdlib/VERSIONS''',
}


def inputs():
    files = {prefix+name:ROOT / (prefix+name) for prefix, names in SECTIONS.items() for name in names.split()}
    app_sources = list((ROOT/'labcompute').glob('*.py')) + [
        path for path in ROOT.glob('live*') if path.suffix in {'.js','.css','.html'}]
    missing = [path.relative_to(ROOT).as_posix() for path in app_sources if path.relative_to(ROOT).as_posix() not in files]
    if missing:
        raise ValueError('Review new application files for the release allowlist: ' + ', '.join(sorted(missing)))
    fallback = ROOT / PYRIGHT / 'dist/typeshed-fallback'
    fonts = sorted((ROOT / IDE / 'dist/assets').glob('codicon-*.ttf'))
    stubs = sorted(fallback.glob('stdlib/**/*.pyi')) + sorted(fallback.glob('stubs/**/*.pyi'))
    if not fonts or not stubs:
        raise ValueError('Missing Monaco font or bundled Pyright type stubs. Build desktop/ide first.')
    for path in fonts + stubs + sorted(fallback.glob('stubs/*/METADATA.toml')):
        files[path.relative_to(ROOT).as_posix()] = path
    notices = {'DOMPurify-Apache.txt':'dompurify/LICENSE', 'DOMPurify-MPL.txt':'dompurify/LICENSE-MPL',
               'Marked.txt':'marked/LICENSE.md', 'VSCode-diff.txt':'@vscode/diff/LICENSE'}
    for name, original in notices.items():
        files[IDE + 'dist/licenses/' + name] = ROOT / IDE / 'node_modules' / original
    for name, path in files.items():
        if not path.is_file() or path.resolve() != path:
            raise ValueError(f'Missing or linked release input: {name}')
    return files


def add_file(archive, name, body, executable=False):
    item = tarfile.TarInfo(PREFIX + name)
    item.mode = 0o755 if executable else 0o644
    item.size = len(body)
    archive.addfile(item, io.BytesIO(body))


def verify(path, expected):
    found = set()
    with tarfile.open(path, 'r|gz') as archive:
        for item in archive:
            name = item.name.removeprefix(PREFIX)
            if not item.isfile() or item.name != PREFIX + name or name not in expected or name in found:
                raise ValueError(f'Unexpected archive member: {item.name}')
            digest = hashlib.sha256(archive.extractfile(item).read()).hexdigest()
            if expected[name] != digest:
                raise ValueError(f'Archive verification failed: {item.name}')
            found.add(name)
    if found != set(expected):
        raise ValueError('Release archive is incomplete')


def build(output):
    files = inputs()
    output.parent.mkdir(parents=True, exist_ok=True)
    expected = {}
    with tempfile.NamedTemporaryFile(dir=output.parent, suffix='.building', delete=False) as handle:
        temporary = Path(handle.name)
    try:
        with temporary.open('wb') as stream, gzip.GzipFile(filename='', fileobj=stream, mode='wb', compresslevel=6, mtime=0) as gz:
            with tarfile.open(fileobj=gz, mode='w|', format=tarfile.PAX_FORMAT) as archive:
                for name, source in sorted(files.items()):
                    body = source.read_bytes()
                    executable = body.startswith(b'#!')
                    if executable or name.endswith(('.sh','.service','.socket','.rules','.example','.yml','.def')):
                        body = body.replace(b'\r\n', b'\n')
                    add_file(archive, name, body, executable)
                    expected[name] = hashlib.sha256(body).hexdigest()
                manifest = ''.join(f'{checksum}  {name}\n' for name, checksum in sorted(expected.items())).encode()
                add_file(archive, MANIFEST, manifest)
                expected[MANIFEST] = hashlib.sha256(manifest).hexdigest()
        verify(temporary, expected)
        os.replace(temporary, output)
    finally:
        temporary.unlink(missing_ok=True)
    digest = hashlib.sha256(output.read_bytes()).hexdigest()
    print(f'{output}\n{len(expected)} verified files, {output.stat().st_size} bytes\nSHA-256 {digest}')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=ROOT / '.build/release/LabCompute-Server-Test.tar.gz')
    build(parser.parse_args().output.resolve())
