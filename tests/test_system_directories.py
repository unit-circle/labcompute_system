"""Directory metadata on an isolated filesystem. No real host inventory in tests."""
import os
import tempfile
from contextlib import nullcontext
from pathlib import Path
from unittest.mock import patch
from urllib.parse import urlencode

from labcompute import ops
if __package__:
    from .test_server import Client, PortalCase
else:
    from test_server import Client, PortalCase


class TestDirectoryBrowser(PortalCase):
    def test_permissions_and_listing(self):
        url = '/api/ops/directories'
        self.member.call('GET', url, expect=403)
        Client(self.base).call('GET', url, expect=401)
        with patch('labcompute.ops.manager', return_value={'role': 'admin', 'id': 'chief'}):
            self.admin.call('GET', url, expect=403)
        with patch('labcompute.core.Core.personal_access', return_value=False):
            self.admin.call('GET', url, expect=403)
        with patch.object(ops, '_system_browser_available', return_value=False):
            self.admin.call('GET', url, expect=404)
        with tempfile.TemporaryDirectory() as tmp, \
                patch.object(ops, '_system_browser_available', return_value=True), \
                patch.object(ops, '_system_directory', return_value=nullcontext(tmp)) as directory:
            for path in ('relative', '/data/../file', '/a\0b'):
                self.admin.call('GET', url + '?' + urlencode({'path': path}), expect=422)
            directory.assert_not_called()
            root = Path(tmp)
            (root/'folder').mkdir()
            (root/'.dot').touch()
            (root/'file').write_text('private sample', encoding='utf8')
            report = self.admin.call('GET', url)
            self.assertEqual([e['name'] for e in report['entries']], ['.dot', 'file', 'folder'])
            self.assertNotIn('private sample', str(report))
            self.assertEqual(report['entries'][1]['size'], 14)
            self.assertEqual(self.admin.call('GET', url+'?folders=true')['entries'][0]['name'], 'folder')
            self.assertEqual(len(self.admin.call('GET', url+'?hidden=false')['entries']), 2)
            self.assertEqual(len(self.admin.call('GET', url+'?q=FILE')['entries']), 1)
            directory.side_effect = PermissionError
            self.admin.call('GET', url, expect=403)

    def test_large_folder(self):
        with tempfile.TemporaryDirectory() as tmp:
            for i in range(504):
                (Path(tmp)/f'data-{i:03}').touch()
            page = ops._system_page(tmp, '', '', True, False)
            self.assertEqual(len(page['entries']), 500)
            page = ops._system_page(tmp, page['next'], '', True, False)
            self.assertEqual(len(page['entries']), 4)
            self.assertIsNone(page['next'])

    def test_workspace_boundaries(self):
        store = self.app.state.core
        for branch in ('private', 'private/trash', 'users/member_one', 'runtime-libs/member_two'):
            with self.assertRaises(ops.HTTPException) as denied:
                ops._workspace_directory(store, store.root / branch, 'chief')
            self.assertEqual(denied.exception.status_code, 403)
        with patch.object(store, 'display_homes', store.root.parent/'display-alias'):
            self.assertEqual(ops._workspace_directory(store, store.display_homes, 'chief'), (store.homes, {'chief'}))
            self.assertEqual(ops._workspace_directory(store, store.display_homes/'chief', 'chief'),
                             (store.homes/'chief', None))
        with patch.dict(os.environ, LABCOMPUTE_SYSTEM_FILES='0'):
            self.assertFalse(ops._system_browser_available())

    @patch.dict(os.environ, LABCOMPUTE_SYSTEM_FILES='1')
    def test_linux_directory_fd(self):
        if not ops._system_browser_available():
            self.skipTest('Linux directory descriptors required')
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            (root/'dir').mkdir()
            (root/'link').symlink_to(root/'dir')
            with ops._system_directory(root) as fd:
                page = ops._system_page(fd, '', '', True, False)
                self.assertEqual([e['kind'] for e in page['entries']], ['folder', 'link'])
            with self.assertRaises(OSError), ops._system_directory(root/'link'):
                self.fail('followed a symbolic link')
            url = '/api/ops/directories?'
            for suffix in ('private', 'users/member_one'):
                self.admin.call('GET', url+urlencode({'path': str(Path(self.temp.name).resolve()/suffix)}), expect=403)
