"""Shared wheel files may agree on one namespace file without overwriting it."""
import os
import stat
import tempfile
import unittest
import zipfile
from pathlib import Path

from fastapi import HTTPException
from labcompute import environments as env


class TestWheelOverlay(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.stage = self.root / 'stage'
        self.stage.mkdir()
        self.writer = env._TreeWriter(self.stage, 2 * env.GIB, 1000)

    def wheel(self, name, entries):
        path = self.root / (name + '-1-py3-none-any.whl')
        with zipfile.ZipFile(path, 'w') as wheel:
            for member, data, mode in entries:
                info = zipfile.ZipInfo(member)
                info.create_system = 3
                info.external_attr = mode << 16
                wheel.writestr(info, data)
        return path

    def test_separate_wheels_share_exact_regular_files_and_directories(self):
        initializer = b'# namespace\n' * 15000
        entries = [('nvidia/', b'', stat.S_IFDIR | 0o755),
                   ('nvidia/__init__.py', initializer, 0o644)]
        first = self.wheel('cublas', entries + [('nvidia/cublas.py', b'a', 0o644)])
        second = self.wheel('cudnn', [entries[0], ('cudnn-1.data/purelib/nvidia/__init__.py', initializer, 0o644),
                                      ('nvidia/cudnn.py', b'b', 0o644)])
        third = self.wheel('cusolver', entries)
        env._wheel_tree([first, second, third], self.writer)
        self.assertEqual((self.stage/'nvidia/__init__.py').read_bytes(), initializer)
        self.assertEqual((self.stage/'nvidia/cublas.py').read_bytes(), b'a')
        self.assertEqual((self.stage/'nvidia/cudnn.py').read_bytes(), b'b')
        self.assertEqual(self.writer.count, 4)

    def test_same_wheel_cannot_publish_one_file_twice(self):
        for name, raw in [('same', 'same-1.data/platlib'), ('inherited', 'inherited-1.data/platlib')]:
            stage = self.root/name
            stage.mkdir()
            writer = env._TreeWriter(stage, 1 << 20, 20)
            entry = ('nvidia/__init__.py', b'', 0o644)
            first = self.wheel('legacy', [entry])
            duplicate = self.wheel(name, [entry, (raw + '/nvidia/__init__.py', b'', 0o644)])
            with self.subTest(name=name), self.assertRaises(HTTPException) as error:
                env._wheel_tree(([first] if name == 'inherited' else []) + [duplicate], writer)
            self.assertEqual(error.exception.detail, env.INVALID_OUTPUT)

    def test_cross_wheel_conflicts_preserve_first_file(self):
        data = b'a' * (env.CHUNK + 1)
        original = self.wheel('first', [('pkg/member', data, 0o644)])
        for case, entry in [('different_bytes', ('pkg/member', data[:-1] + b'z', 0o644)),
                            ('different_size', ('pkg/member', b'', 0o644)),
                            ('different_mode', ('pkg/member', data, 0o755)),
                            ('dir_to_file', ('pkg', b'x', 0o644)),
                            ('file_to_dir', ('pkg/member/child', b'x', 0o644))]:
            stage = self.root/case
            stage.mkdir()
            writer = env._TreeWriter(stage, 1 << 20, 20)
            other = self.wheel(case, [entry])
            with self.subTest(case=case), self.assertRaises(HTTPException) as error:
                env._wheel_tree([original, other], writer)
            self.assertEqual(error.exception.detail, env.INVALID_OUTPUT)
            self.assertEqual((stage/'pkg/member').read_bytes(), data)

    def test_case_variants_are_never_coalesced(self):
        first = self.wheel('first', [('pkg/Code', b'a', 0o644)])
        other = self.wheel('other', [('pkg/code', b'a', 0o644)])
        probe = self.root / 'case-probe'
        probe.touch()
        if os.path.normcase('CODE') == os.path.normcase('code') or (self.root / 'CASE-PROBE').exists():
            with self.assertRaises(HTTPException):
                env._wheel_tree([first, other], self.writer)
        else:
            env._wheel_tree([first, other], self.writer)
            self.assertEqual(sorted(p.name for p in (self.stage/'pkg').iterdir()), ['Code', 'code'])
