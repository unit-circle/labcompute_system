"""Release regressions for untrusted worker output, quotas and immutable resolution."""
import hashlib
import io
import json
import os
import stat
import subprocess
import sys
import tarfile
import tempfile
import unittest
import uuid
import venv
import zipfile
from pathlib import Path
from unittest.mock import patch

from fastapi import HTTPException
from labcompute import environments as env


def frame(kind, name='', data=b'', declared=None):
    path = name.encode('utf8')
    size = len(data) if declared is None else declared
    return env.HEADER.pack(kind, len(path), size) + path + data


def stream(*records):
    return io.BytesIO(env.MAGIC + b''.join(records) + frame(b'e'))


def wheel(root, name, version, requirement='', extra=None):
    filename = f'{name}-{version}-py3-none-any.whl'
    ident = uuid.uuid4().hex
    output = root / 'files' / ident
    prefix = f'{name}-{version}.dist-info/'
    with zipfile.ZipFile(output, 'w') as archive:
        archive.writestr(name+'/__init__.py', 'raise RuntimeError("Do not import on API host")\n')
        archive.writestr(prefix+'METADATA', f'Metadata-Version: 2.1\nName: {name}\nVersion: {version}\n'
                         + ('Requires-Dist: '+requirement+'\n' if requirement else '')
                         + 'Summary: additional metadata must never enter the resolver manifest\n')
        archive.writestr(prefix+'WHEEL', 'Wheel-Version: 1.0\nRoot-Is-Purelib: true\nTag: py3-none-any\n')
        if extra:
            archive.writestr(*extra)
        archive.writestr(prefix+'RECORD', '')
    dist, actual = env.distribution(output, filename)
    return {'filename': filename, 'version': actual, 'name': dist, 'scope': 'shared',
            'id': ident, 'digest': hashlib.sha256(output.read_bytes()).hexdigest()}


class TestEnvironments(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name)
        self.root = self.base / 'assets'
        (self.root / 'files').mkdir(parents=True)
        self.library = self.base / 'runtime-libs' / 'shared'
        settings = {'LABCOMPUTE_BUILD_IMAGE': '', 'LABCOMPUTE_ENV_CACHE_BYTES': str(40 * env.GIB),
                    'LABCOMPUTE_ENV_BUILD_BYTES': str(env.GIB), 'LABCOMPUTE_ENV_MAX_ENTRIES': '150000'}
        overrides = patch.dict(os.environ, settings)
        overrides.start()
        self.addCleanup(overrides.stop)

    def build(self, chosen, available):
        key = env.build_environment(self.root, self.library, chosen, available, live=False)
        return self.library / key

    def test_transitive_wheelhouse_inputs_and_installed_manifest(self):
        root = wheel(self.root, 'lc_root', '1.0', requirement='lc-dep>=1')
        dep = wheel(self.root, 'lc_dep', '1.0')
        before = self.build([root], [dep, root])
        newer = wheel(self.root, 'lc_dep', '2.0')
        after = self.build([root], [root, newer, dep])
        self.assertNotEqual(before, after)
        self.assertEqual(after, self.build([root], [dep, newer, root]))
        def manifest(path):
            return json.loads((path / env.MANIFEST).read_text())
        self.assertEqual(manifest(before)['packages'][0], {'name': 'lc-dep', 'version': '1.0'})
        self.assertEqual(manifest(after), {'format': 1, 'packages': [{'name': 'lc-dep', 'version': '2.0'},
                                                                    {'name': 'lc-root', 'version': '1.0'}]})
        # Same future resolver result but changed bytes under the same filename
        # must never silently reuse the immutable tree.
        changed = dict(newer, digest='a'*64)
        a = env.environment_key('', [root], env._candidates([root], [newer, root]))
        b = env.environment_key('', [root], env._candidates([root], [changed, root]))
        self.assertNotEqual(a, b)
        self.assertEqual(after, self.build([root], [dep, newer, root, dict(dep, scope='project', digest='b'*64)]))

    def test_interpreter_is_part_of_environment_identity_and_checked_by_builder(self):
        record = wheel(self.root, 'runtime_probe', '1.0')
        selected = [record]
        candidates = env._candidates(selected, selected)
        self.assertNotEqual(env.environment_key('', selected, candidates, 'first-profile'),
                            env.environment_key('', selected, candidates, 'second-profile'))

        wrong = '3.99' if sys.version_info.minor != 99 else '3.98'
        with self.assertRaises(HTTPException) as mismatch:
            env.build_environment(self.root, self.library, selected, selected, live=False,
                                  runtime_key='other-abi', expected_python=wrong)
        self.assertEqual(mismatch.exception.status_code, 503)
        self.assertFalse(self.library.exists())
        probe = subprocess.run([sys.executable, '-I', '-c', env._WORKER],
                               env={**os.environ, 'LAB_ENV_EXPECT_PYTHON': wrong}, capture_output=True)
        self.assertEqual(probe.returncode, 79)
        self.assertEqual(probe.stdout, b'')
        with patch.object(os, 'getuid', return_value=1234, create=True), patch.object(os, 'getgid', return_value=1234, create=True):
            command = env._container_command('local/image@sha256:'+'a'*64, self.root,
                                             [record['filename']], 65536, 'test-worker', wrong)
        self.assertIn('LAB_ENV_EXPECT_PYTHON='+wrong, command)

    def test_cached_prerelease_dependency_only_when_no_final_exists(self):
        root = wheel(self.root, 'lc_root', '1', requirement='lc-dep>=1.13.3')
        rc = wheel(self.root, 'lc_dep', '1.15.0rc3')
        unrelated = wheel(self.root, 'lc_unused', '1.0rc1')
        prefix = self.build([root], [root, rc, unrelated])
        self.assertTrue((prefix / 'lc_dep-1.15.0rc3.dist-info').is_dir())
        self.assertFalse((prefix / 'lc_unused').exists())
        stable = wheel(self.root, 'lc_dep', '1.14.0')
        prefix = self.build([root], [root, rc, stable])
        self.assertTrue((prefix / 'lc_dep-1.14.0.dist-info').is_dir())
        self.assertFalse((prefix / 'lc_dep-1.15.0rc3.dist-info').exists())
        incompatible = wheel(self.root, 'lc_new_root', '1', requirement='lc-dep>=2')
        with self.assertRaises(HTTPException):
            self.build([incompatible], [incompatible, rc])

    def test_shared_wheel_resolves_for_interpreter_without_pip(self):
        project_venv = self.base / 'interpreter'
        venv.EnvBuilder(with_pip=False).create(project_venv)
        python = project_venv / ('Scripts/python.exe' if os.name == 'nt' else 'bin/python')
        record = wheel(self.root, 'lc_no_pip', '1.0', requirement='lc-dep==1.0')
        dep = wheel(self.root, 'lc_dep', '1.0')
        key = env.build_environment(self.root, self.library, [record], [record, dep], live=False,
                                    local_python=str(python), expected_python=sys.version.split()[0])
        runtime = self.library / key
        self.assertEqual(sorted(p.name for p in runtime.glob('*.dist-info')),
                         ['lc_dep-1.0.dist-info', 'lc_no_pip-1.0.dist-info'])
        subprocess.run([str(python), '-I', '-c',
                        'from importlib.util import find_spec; assert find_spec("pip") is None; '
                        'assert find_spec("lc_no_pip") is None'], check=True)

    def test_private_inheritance_and_file_sealing(self):
        self.library.mkdir(parents=True)
        if os.name == 'posix':
            self.library.chmod(0o2750)
        stage = Path(tempfile.mkdtemp(dir=self.library))
        env.extract_environment(stream(frame(b'd', 'a'), frame(b'f', 'a/b/mod.py', b'pass\n'),
                                       frame(b'x', 'a/b/run', b'#!/bin/sh\n')), stage, 256*1024, 12)
        gid = self.library.stat().st_gid if os.name == 'posix' else None
        env.finalize_permissions(stage, public=False, expected_gid=gid)
        self.assertEqual((stage / 'a/b/mod.py').read_bytes(), b'pass\n')
        if os.name == 'posix':
            for entry in [stage, stage / 'a', stage / 'a/b', stage / 'a/b/run', stage / 'a/b/mod.py']:
                self.assertEqual(entry.stat().st_gid, gid)
                self.assertEqual(stat.S_IMODE(entry.stat().st_mode), 0o640 if entry.suffix == '.py' else 0o750)
            with self.assertRaises(HTTPException) as denied:
                env.finalize_permissions(stage, public=False, expected_gid=gid+1)
            self.assertEqual(denied.exception.status_code, 503)

    def test_wire_rejects_invalid_paths_types_duplicates_and_truncation(self):
        cases = [
            stream(frame(b'f', '../escaped', b'x')), stream(frame(b'f', '/absolute', b'x')),
            stream(frame(b'f', 'a\\outside', b'x')), stream(frame(b'f', 'C:/outside', b'x')),
            stream(frame(b'f', 'a/../outside', b'x')), stream(frame(b'f', 'NUL.txt', b'x')),
            stream(frame(b'l', 'link', b'outside')), stream(frame(b'c', 'device')),
            stream(frame(b'f', env.MANIFEST, b'bad')),
            stream(frame(b'f', 'dup', b'1'), frame(b'f', 'dup', b'2')),
            io.BytesIO(env.MAGIC + frame(b'f', 'partial', b'x', declared=50)),
            io.BytesIO(env.MAGIC + frame(b'e') + b'trailing'),
        ]
        for index, wire in enumerate(cases):
            stage = self.base / str(index)
            stage.mkdir()
            with self.subTest(index=index), self.assertRaises(HTTPException) as bad:
                env.extract_environment(wire, stage, 1 << 20, 64)
            self.assertEqual(bad.exception.status_code, 422)
        self.assertFalse((self.base / 'escaped').exists())

    def test_size_count_and_existing_cache_budget(self):
        stage = self.base / 'small'
        stage.mkdir()
        with self.assertRaises(HTTPException) as cap:
            env.extract_environment(stream(frame(b'f', 'large', declared=2**40)), stage, 16384, 4)
        self.assertEqual(cap.exception.status_code, 507)
        self.assertFalse((stage / 'large').exists())
        with self.assertRaises(HTTPException) as count:
            env.extract_environment(stream(frame(b'f', 'a/b/c')), stage, 32768, 2)
        self.assertEqual(count.exception.status_code, 413)
        first = wheel(self.root, 'existing_dep', '1')
        cached = self.build([first], [first])
        second = wheel(self.root, 'new_dep', '1')
        with patch.dict(os.environ, {'LABCOMPUTE_ENV_CACHE_BYTES': str(env._usage(self.library.parent))}):
            with self.assertRaises(HTTPException) as full:
                self.build([second], [second])
            self.assertEqual(full.exception.status_code, 507)
            self.assertIn('LABCOMPUTE_ENV_CACHE_BYTES', full.exception.detail)
            self.assertEqual(self.build([first], [first]), cached)
        self.assertFalse(list(self.library.glob('.build-*')))

    def test_writer_lock_is_cross_process(self):
        check = ('import sys; from pathlib import Path; from fastapi import HTTPException; '
                 'from labcompute.environments import cache_writer\n'
                 'try:\n with cache_writer(Path(sys.argv[1])): sys.exit(4)\n'
                 'except HTTPException as error: sys.exit(0 if error.status_code==429 else 5)')
        with env.cache_writer(self.root):
            reply = subprocess.run([sys.executable, '-c', check, str(self.root)],
                                   cwd=Path(__file__).resolve().parents[1], timeout=15)
            self.assertEqual(reply.returncode, 0)
        with env.cache_writer(self.root):
            pass

    def test_unlimited_single_build_and_explicit_quota(self):
        record = wheel(self.root, 'budget_probe', '1')
        unpack = env._wheel_tree
        def account_large_output(files, writer):
            writer.reserve(11 * env.GIB)
            unpack(files, writer)

        key = 'LABCOMPUTE_ENV_BUILD_BYTES'
        for value in (None, '0', str(10 * env.GIB), '-1'):
            with self.subTest(value=value), patch.dict(os.environ), \
                    patch.object(env.shutil, 'disk_usage', return_value=env.shutil.disk_usage(self.base)._replace(free=32*env.GIB)), \
                    patch.object(env, '_wheel_tree', side_effect=account_large_output):
                if value is None:
                    del os.environ[key]
                else:
                    os.environ[key] = value
                if value in (None, '0'):
                    built = env.build_environment(self.root, self.library, [record], [record], live=False, runtime_key=str(value))
                    self.assertTrue((self.library / built / env.MANIFEST).is_file())
                else:
                    with self.assertRaises(HTTPException) as blocked:
                        self.build([record], [record])
                    self.assertEqual(blocked.exception.status_code, 503 if value == '-1' else 507)

    def test_automatic_worker_scratch_follows_available_resources(self):
        with patch.object(Path, 'read_text', return_value='MemAvailable:    25165824 kB\n'):
            self.assertEqual(env._worker_scratch_bytes(32*env.GIB), 23*env.GIB)
            self.assertEqual(env._worker_scratch_bytes(12*env.GIB), 12*env.GIB)
        with patch.object(Path, 'read_text', return_value='MemAvailable:    1024 kB\n'):
            with self.assertRaises(HTTPException) as exhausted:
                env._worker_scratch_bytes(32*env.GIB)
            self.assertEqual(exhausted.exception.status_code, 503)

    def test_no_source_build_or_package_code_on_dev_host(self):
        source = {'name': 'demo', 'version': '1', 'scope': 'project', 'digest': '0'*64,
                  'filename': 'demo-1.tar.gz', 'id': 'unused'}
        with patch('labcompute.environments.subprocess.Popen') as popen:
            with self.assertRaises(HTTPException) as unavailable:
                self.build([source], [source])
            self.assertEqual(unavailable.exception.status_code, 503)
            popen.assert_not_called()
        marker = self.base / 'executed'
        payload = 'import pathlib; pathlib.Path('+repr(str(marker))+').touch()\n'
        rec = wheel(self.root, 'passive_pkg', '1', extra=('launch.pth', payload))
        tree = self.build([rec], [rec])
        self.assertEqual((tree/'launch.pth').read_text(), payload)
        self.assertFalse(marker.exists())

    def test_worker_mounts_wheelhouse_read_only_and_bounds_logs_and_time(self):
        with patch.object(os, 'getuid', return_value=1234, create=True), patch.object(os, 'getgid', return_value=1234, create=True):
            cmd = env._container_command('test@sha256:'+'f'*64, self.root, ['example-1.tar.gz'], 65536, 'example')
        self.assertEqual([cmd[i+1] for i,v in enumerate(cmd) if v=='-v'], [str(self.root)+':/wheels:ro'])
        self.assertIn('--network=none', cmd)
        self.assertIn('--log-driver=none', cmd)
        self.assertIn('--image-volume=ignore', cmd)
        self.assertIn('--timeout='+str(env.TIMEOUT), cmd)
        self.assertIn('type=bind,src=/dev/null,dst=/etc/resolv.conf,ro', cmd)
        compile(env._WORKER, '<isolated worker>', 'exec')
        self.assertIn('size=65536', cmd[cmd.index('--tmpfs')+1])
        with patch.object(env, 'MAX_LOG', 1024), self.assertRaises(HTTPException) as noisy:
            env._run([sys.executable, '-I', '-c', 'import sys;sys.stderr.write("x"*100000)'], self.base, lambda pipe: pipe.read(4))
        self.assertEqual(noisy.exception.status_code, 413)
        with self.assertRaises(HTTPException) as slow:
            env._run([sys.executable, '-I', '-c', 'import time;time.sleep(10)'], self.base, lambda pipe: pipe.read(4), timeout=0.2)
        self.assertEqual(slow.exception.status_code, 503)

    @unittest.skipUnless(sys.platform.startswith('linux') and os.environ.get('LABCOMPUTE_TEST_BUILD_IMAGE'),
                         'Set LABCOMPUTE_TEST_BUILD_IMAGE to a preloaded digest under rootless Linux Podman.')
    def test_opt_in_rootless_podman_source_build(self):
        # This self-contained PEP 517 fixture has no external build dependencies.
        # Building the source archive exercises the worker, protocol and manifest.
        package = wheel(self.root, 'source_fixture', '1')
        wheel_bytes = (self.root/'files'/package['id']).read_bytes()
        identity = uuid.uuid4().hex
        archive = self.root/'files'/identity
        backend = ('import shutil\nfrom pathlib import Path\n'
                   'def build_wheel(wheel_directory,config_settings=None,metadata_directory=None):\n'
                   f' name={package["filename"]!r}\n'
                   ' shutil.copyfile(Path(__file__).with_name("payload"),Path(wheel_directory)/name)\n'
                   ' return name\n')
        config = b'[build-system]\nrequires=[]\nbuild-backend="fixture_builder"\nbackend-path=["."]\n'
        with tarfile.open(archive, 'w:gz') as source:
            for name, data in [('pyproject.toml', config), ('fixture_builder.py', backend.encode()), ('payload', wheel_bytes)]:
                info = tarfile.TarInfo('source_fixture-1/'+name)
                info.size = len(data)
                source.addfile(info, io.BytesIO(data))
        source = dict(package, id=identity, filename='source_fixture-1.tar.gz',
                      digest=hashlib.sha256(archive.read_bytes()).hexdigest())
        self.library.mkdir(parents=True)
        with patch.dict(os.environ, {'LABCOMPUTE_BUILD_IMAGE': os.environ['LABCOMPUTE_TEST_BUILD_IMAGE']}):
            key = env.build_environment(self.root, self.library, [source], [source], live=True)
        installed = json.loads((self.library/key/env.MANIFEST).read_text())['packages']
        self.assertEqual(installed, [{'name':'source-fixture','version':'1'}])


if __name__ == '__main__':
    unittest.main()
