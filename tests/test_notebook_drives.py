"""Exercise SSH notebook launch arguments without starting a unit or a kernel."""
from contextlib import ExitStack
import json
from pathlib import Path
import secrets
import tempfile
import unittest
from unittest.mock import Mock, patch

from fastapi import HTTPException

from labcompute.core import Core, CoreError
from labcompute.ssh_notebooks import SSHNotebooks, _member_mounts


class NotebookDriveTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.core = Mock(fs_helper=None)
        self.leaves = {name: self.root / 'private' / name for name in ('alice', 'bob')}
        for leaf in self.leaves.values():
            leaf.mkdir(parents=True)

    def test_no_config_or_offline_drive_adds_no_mount(self):
        self.core.member_drive_paths.return_value = {}
        self.assertEqual(_member_mounts(self.core, 'alice'), [])

    def test_project_mount_matches_file_api_for_two_accounts(self):
        volume = self.root / 'volume'
        storage = volume / '.members'
        storage.mkdir(parents=True, mode=0o700)
        config = json.dumps([dict(id='data', name='Data', mount=str(volume), root=str(storage))])
        with patch.dict('os.environ', {'LABCOMPUTE_DRIVES_JSON': config}), patch(
                'labcompute.core._mounted_device', return_value=volume.stat().st_dev):
            core = Core(self.root / 'portal')
            core.bootstrap_owner('alice', secrets.token_urlsafe(24))
            initial = secrets.token_urlsafe(24)
            core.create_account('alice', 'bob', 'Bob', initial)
            core.change_password('bob', initial, secrets.token_urlsafe(24))
            for actor in ('alice', 'bob'):
                item, = core.file_drives(actor, notebooks=True)
                flags = _member_mounts(core, actor)
                self.assertEqual(flags, ['--bind', item['display_path'], '/drives/data'])
                self.assertEqual(item['runtime_path'], flags[2])
                path = Path(flags[1])
                self.assertEqual(path.parent, storage)
                self.assertFalse((path / 'marker').exists())
                (path / 'marker').write_text(actor)
                self.assertEqual(core.read_file(actor, 'drive:data', 'marker')['content'], actor)

    def test_invalid_mounts_fail_closed(self):
        leaf = self.leaves['alice']
        for key, where in [('data/../bob', leaf), ('/workspace', leaf), ('DATA', leaf),
                           ('data', Path('relative')), ('data', Path(leaf.anchor)),
                           ('data', leaf / 'missing'), ('data', leaf / '..' / 'bob')]:
            with self.subTest(key=key, where=where):
                self.core.member_drive_paths.return_value = {key: where}
                with self.assertRaises(HTTPException) as exc:
                    _member_mounts(self.core, 'alice')
                self.assertEqual(exc.exception.status_code, 503)
        for name in ('%h', '${HOME}'):
            (leaf / name).mkdir()
            self.core.member_drive_paths.return_value = {'data': leaf / name}
            with self.assertRaises(HTTPException):
                _member_mounts(self.core, 'alice')

    def test_another_members_project_rejected_before_lookup(self):
        self.core.project.side_effect = CoreError(404, 'Project not found')
        with self.assertRaises(CoreError):
            SSHNotebooks(self.core).start('alice', 'bob-project', {})
        self.core.member_drive_paths.assert_not_called()

    def test_launch_passes_only_the_current_members_leaf_to_bwrap(self):
        self.core.member_drive_paths.side_effect = lambda actor: {'data': self.leaves[actor]}
        engine = self.root / 'python/lib/python3.11/site-packages'
        engine.mkdir(parents=True)
        runtime = dict(id='default', image=None, fingerprint='fixture', python='3.11',
                       label='Test', executable=str(self.root / 'runtime/bin/python3'))
        with ExitStack() as stack:
            def stub(name, **kwargs):
                return stack.enter_context(patch('labcompute.ssh_notebooks.' + name, **kwargs))
            stub('os.getuid', create=True, return_value=1234)
            stub('os.getgid', create=True, return_value=1234)
            stub('os.chmod')
            stub('notebook_topology', return_value=(((0,),), True))
            stub('resolve_runtime', return_value=runtime)
            stub('assets.runtime_paths', return_value=[])
            stub('Relay', create=True)
            stub('threading.Thread')
            launch = stub('subprocess.Popen')
            launch.return_value.poll.return_value = None
            working_dir = stub('tempfile.mkdtemp')
            stack.enter_context(patch('labcompute.package_index.Registry', create=True))
            stack.enter_context(patch.dict('os.environ', {'LABCOMPUTE_NOTEBOOK_GROUP_SOCKET': '0'}))
            for owner, leaf in self.leaves.items():
                service = SSHNotebooks(self.core)
                service.root = self.root
                working_dir.return_value = str(self.root / owner)
                Path(working_dir.return_value).mkdir()
                self.core.project.return_value = dict(owner=owner, name='Project', path='/project',
                                                      runtime_id='default', runtime_fingerprint='fixture')
                service.start(owner, 'sample', dict(cpus=1, memory_mb=1024))
                self.core.member_drive_paths.assert_called_with(owner)
                command = launch.call_args.args[0]
                sandbox = command[command.index('--unshare-all'):command.index('--')]
                self.assertIn('--clearenv', sandbox)
                self.assertIn('--cap-drop', sandbox)
                mounts = [(sandbox[i+1], sandbox[i+2]) for i, flag in enumerate(sandbox) if flag == '--bind']
                self.assertEqual([m for m in mounts if m[1].startswith('/drives')], [(str(leaf), '/drives/data')])
                self.assertIn(('/project', '/workspace'), mounts)
                self.assertNotIn(str(leaf.parent), command)
                self.assertNotIn(str(self.leaves['bob' if owner == 'alice' else 'alice']), command)
