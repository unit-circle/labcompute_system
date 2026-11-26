"""Offline backup integrity, restore privacy and input-boundary tests."""
import hashlib
import io
import json
import os
import secrets
import tarfile
import tempfile
import unittest
import shutil
import subprocess
import sys
from pathlib import Path

from labcompute.backup import BackupError, MANIFEST, create_backup, restore_backup, workspace_lock, writer_lock
from labcompute.core import Core, CoreError


class BackupTests(unittest.TestCase):
    def setUp(self):
        d = tempfile.TemporaryDirectory(prefix="labcompute-backup-")
        self.addCleanup(d.cleanup)
        self.base = Path(d.name)
        self.source = self.base/"source"
        self.dest = self.base/"restored"
        self.dest.mkdir()
        self.archive = self.base/"copy.tar"
        self.service = Core(self.source)
        self.password = secrets.token_urlsafe(18)
        self.service.bootstrap_owner("owner",self.password)
        self.token = self.service.login("owner",self.password)[0]
        self.project = self.service.create_project("owner",name="备份验证")
        self.path = Path(self.project["path"])/"README.md"
        self.service.write_file("owner",self.project["id"],"README.md","上下文\n")
        (self.service.libraries/"shared"/"bundle.whl").write_bytes(bytes(range(256)))

    def create(self):
        return create_backup(self.source,self.archive,writers_stopped=True)

    def restore(self, archive=None, digest=None):
        restore_backup(self.dest,archive or self.archive,writers_stopped=True,sha256=digest)

    def test_verified_roundtrip_with_revoked_sessions_and_metadata(self):
        if os.name == "posix":
            self.path.chmod(0o640)
        digest = self.create()
        self.assertEqual(digest,hashlib.sha256(self.archive.read_bytes()).hexdigest())
        self.restore(digest=digest)
        restored = Core(self.dest)
        self.assertEqual(restored.read_file("owner",self.project["id"],"README.md")["content"],"上下文\n")
        self.assertEqual((restored.libraries/"shared"/"bundle.whl").read_bytes(),bytes(range(256)))
        if os.name == "posix":
            recovered=(restored.project_dir("owner",self.project["id"])/"README.md").stat()
            original=self.path.stat()
            self.assertEqual((recovered.st_uid,recovered.st_gid,recovered.st_mode),
                             (original.st_uid,original.st_gid,original.st_mode))
        with self.assertRaises(CoreError):
            restored.session(self.token)
        self.assertEqual(restored.login("owner",self.password)[1]["id"],"owner")
        self.assertEqual(self.service.session(self.token)["id"],"owner")

    def test_offline_lock_and_empty_target_required(self):
        with self.assertRaises(BackupError):
            create_backup(self.source,self.archive)
        with workspace_lock(self.source):
            with self.assertRaises(BackupError):
                self.create()
        self.assertFalse(self.archive.exists())
        self.create()
        with self.assertRaises(BackupError):
            self.create()
        with self.assertRaises(BackupError):
            self.restore(digest="0"*64)
        self.assertEqual(list(self.dest.iterdir()),[])
        (self.dest/"keep.txt").write_text("keep")
        with self.assertRaises(BackupError):
            self.restore()
        self.assertEqual((self.dest/"keep.txt").read_text(),"keep")

    @unittest.skipUnless(os.name == "posix", "Open OnDemand uses a Unix socket")
    def test_bridge_locks_across_processes_and_empty_restore_target(self):
        code = """
import sys
from pathlib import Path
from labcompute.backup import BackupError, writer_lock
try:
    with writer_lock(Path(sys.argv[1])):
        pass
except BackupError:
    sys.exit(31)
"""
        def bridge_start(root):
            return subprocess.run([sys.executable, "-c", code, str(root)], check=False).returncode

        with workspace_lock(self.source):
            self.assertEqual(bridge_start(self.source), 0)
        with workspace_lock(self.source, maintenance=True):
            self.assertEqual(bridge_start(self.source), 31)
        with writer_lock(self.source):
            with self.assertRaises(BackupError):
                self.create()
        self.create()
        with writer_lock(self.dest):
            with self.assertRaises(BackupError):
                self.restore()
        self.assertEqual(list(self.dest.iterdir()), [])
        with writer_lock(self.dest, exclusive=True):
            self.assertEqual(bridge_start(self.dest), 31)
        self.restore()
        self.assertEqual(bridge_start(self.dest), 0)

    def test_hard_links_contained_in_one_project(self):
        sibling = self.path.parent/"linked.txt"
        os.link(self.path,sibling)
        self.create()
        self.restore()
        new = self.dest/self.path.relative_to(self.source)
        self.assertTrue(os.path.samefile(new,new.parent/"linked.txt"))
        outside = self.base/"outside.txt"
        os.link(self.path,outside)
        with self.assertRaises(BackupError):
            create_backup(self.source,self.base/"unsafe.tar",writers_stopped=True)
        self.assertFalse((self.base/"unsafe.tar").exists())

    @unittest.skipUnless(os.name == "posix", "POSIX project link containment")
    def test_relative_links_and_indirect_escape(self):
        inside = self.path.parent/"reference"
        os.symlink("README.md",inside)
        self.create()
        self.restore()
        self.assertEqual(os.readlink(self.dest/inside.relative_to(self.source)),"README.md")
        os.symlink(".",self.path.parent/"here")
        os.symlink("here/../another-project",self.path.parent/"outside")
        with self.assertRaises(BackupError):
            create_backup(self.source,self.base/"escape-link.tar",writers_stopped=True)

    @unittest.skipUnless(os.name == "posix" and shutil.which("setfacl"), "Linux setfacl required")
    def test_posix_access_and_default_acl_roundtrip(self):
        import pwd
        try:
            reader = pwd.getpwnam("nobody").pw_uid
        except KeyError:
            self.skipTest("Missing standard nobody identity")
        subprocess.run(["setfacl","-m","u:"+str(reader)+":r--",str(self.path)],check=True)
        subprocess.run(["setfacl","-m","d:u:"+str(reader)+":r-x",str(self.path.parent)],check=True)
        self.create()
        self.restore()
        for source,key in [(self.path,"system.posix_acl_access"),(self.path.parent,"system.posix_acl_default")]:
            self.assertEqual(os.getxattr(source,key),os.getxattr(self.dest/source.relative_to(self.source),key))

    def test_corrupt_file_rejected_with_empty_target(self):
        self.create()
        corrupted = self.base/"corrupt.tar"
        with tarfile.open(self.archive,"r:") as src,tarfile.open(corrupted,"w") as dst:
            for member in src:
                if member.name.endswith("/README.md"):
                    dst.addfile(member,io.BytesIO(b"X"*member.size))
                else:
                    dst.addfile(member,src.extractfile(member) if member.isfile() else None)
        with self.assertRaises(BackupError):
            self.restore(corrupted)
        self.assertEqual(list(self.dest.iterdir()),[])

    def test_member_paths_checked_before_extraction(self):
        self.create()
        corrupted=self.base/"escape.tar"
        with tarfile.open(self.archive,"r:") as src,tarfile.open(corrupted,"w") as dst:
            for member in src:
                if member.name == MANIFEST:
                    meta=json.loads(src.extractfile(member).read())
                    key=next(key for key in meta["entries"] if key.endswith("/README.md"))
                    meta["entries"]["../escape.txt"]=meta["entries"].pop(key)
                    raw=json.dumps(meta).encode()
                    member.size=len(raw)
                    dst.addfile(member,io.BytesIO(raw))
                elif member.name.endswith("/README.md"):
                    data=src.extractfile(member).read()
                    member.name="data/../escape.txt"
                    dst.addfile(member,io.BytesIO(data))
                else:
                    dst.addfile(member,src.extractfile(member) if member.isfile() else None)
        with self.assertRaises(BackupError):
            self.restore(corrupted)
        self.assertEqual(list(self.dest.iterdir()),[])
        self.assertFalse((self.base/"escape.txt").exists())
