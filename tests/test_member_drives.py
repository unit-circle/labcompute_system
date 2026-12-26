"""Private data volumes. Only the mount boundary is simulated, never touch host volumes."""
import json
import os
import secrets
import shutil
import tempfile
from pathlib import Path
from unittest.mock import patch
from urllib.parse import urlencode

from labcompute import ops
from labcompute.core import CoreError
if __package__:
    from .test_server import Client, PortalCase
else:
    from test_server import Client, PortalCase


class MemberDriveTests(PortalCase):
    api = "/api/projects/drive%3Adata"

    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.base_path = Path(temporary.name).resolve()
        self.mount = self.base_path / "data"
        self.home = self.mount / "server"
        self.root = self.home / ".labcompute-drives"
        self.root.mkdir(mode=0o700, parents=True)
        (self.home / "notebooks").mkdir()
        self.drive = dict(id="data", name="数据盘 1", mount=str(self.mount), root=str(self.root))
        self.core = self.app.state.core
        env = patch.dict(os.environ, LABCOMPUTE_DRIVES_JSON=json.dumps([self.drive]),
                         LABCOMPUTE_PERSONAL_ROOT=str(self.home), LABCOMPUTE_PERSONAL_FILES="1")
        env.start()
        self.addCleanup(env.stop)

    def mount_fixture(self):
        boundary = patch("labcompute.core._mounted_device", side_effect=lambda mount: mount.stat().st_dev)
        self.addCleanup(boundary.stop)
        return boundary.start()

    def drives(self, client):
        return client.call("GET", "/api/file-drives")["drives"]

    def test_unmounted_or_unconfigured_never_writes_to_system_disk(self):
        Client(self.base).call("GET", "/api/file-drives", expect=401)
        self.assertEqual(self.drives(self.member), [])
        self.member.call("PUT", self.api + "/file", {"path": "data", "content": "no"}, 503)
        self.assertEqual(list(self.root.iterdir()), [])
        with patch.dict(os.environ, LABCOMPUTE_DRIVES_JSON=""):
            self.assertEqual(self.drives(self.member), [])
            self.assertEqual(self.core.member_drive_paths("member_one"), {})
            self.member.call("GET", self.api + "/files", expect=404)
        self.member.call("GET", "/api/projects/" + self.project + "/files")

    def test_listing_is_lazy_and_each_account_uses_a_distinct_folder(self):
        self.mount_fixture()
        with patch.object(self.app.state.compute.notebooks, "available", True):
            drive, = self.drives(self.member)
        path = Path(drive["display_path"])
        self.assertEqual(path.parent, self.root)
        self.assertEqual(drive["id"], "drive:data")
        self.assertEqual(drive["runtime_path"], "/drives/data")
        self.assertEqual(drive["mount"], str(self.mount))
        self.assertEqual(drive["total"], shutil.disk_usage(self.mount).total)
        self.assertGreater(drive["free"], 0)
        with patch.object(self.app.state.compute.notebooks, "available", False):
            self.assertEqual(self.drives(self.member)[0]["runtime_path"], "")
        paths = {path, Path(self.drives(self.stranger)[0]["display_path"]),
                 Path(self.drives(self.admin)[0]["display_path"])}
        self.assertEqual(len(paths), 3)
        self.assertEqual(list(self.root.iterdir()), [])
        self.member.call("POST", self.api + "/folders", {"path": "samples"}, 201)
        self.assertEqual(self.core.member_drive_paths("member_one"), {"data": path})
        if os.name == "posix":
            self.assertEqual(path.stat().st_mode & 0o777, 0o700)
        self.member.call("POST", self.api + "/upload?path=samples/train.csv", b"x,y", 201)
        self.assertEqual(self.member.call("GET", self.api + "/download?path=samples/train.csv"), b"x,y")
        for other in (self.stranger, self.admin):
            self.assertEqual(other.call("GET", self.api + "/files")["entries"], [])
            other.call("GET", self.api + "/file?path=samples/train.csv", expect=404)
            other.call("GET", self.api + "/files?" + urlencode({"path": "../" + path.name}), expect=422)
            other.call("GET", self.api + "/files?" + urlencode({"path": str(path)}), expect=422)
        self.assertEqual(self.admin.call("GET", "/api/projects/personal%3Anotebooks/files")["entries"], [])
        self.member.call("GET", self.api, expect=404)
        self.member.call("GET", "/api/projects/drive%3Aunknown/files", expect=404)

    def test_writes_renames_deletes_and_conflicts(self):
        self.mount_fixture()
        route = self.api + "/file"
        body = {"path": "a.txt", "content": "one"}
        saved = self.member.call("PUT", route, body)
        self.member.call("PUT", route, {**body, "etag": "stale"}, 409)
        self.member.call("PUT", route, {**body, "content": "two", "etag": saved["etag"]})
        item, = self.member.call("GET", self.api + "/files")["entries"]
        change = urlencode({"path": "a.txt", "name": "b.txt", "revision": item["revision"]})
        self.member.call("PATCH", self.api + "/entry?" + change, expect=204)
        result = self.member.call("GET", route + "?path=b.txt")
        self.assertEqual(result["content"], "two")
        self.member.call("DELETE", route + "?path=b.txt&etag=" + result["etag"], expect=204)
        self.assertEqual(self.member.call("GET", self.api + "/files")["entries"], [])

    def test_multiple_volumes_and_one_goes_offline(self):
        mounted = self.mount_fixture()
        other = self.base_path / "archive" / "storage"
        other.mkdir(mode=0o700, parents=True)
        archive = dict(id="archive", name="数据盘 2", mount=str(other.parent), root=str(other))
        os.environ["LABCOMPUTE_DRIVES_JSON"] = json.dumps([self.drive, archive])
        self.assertEqual([d["id"] for d in self.drives(self.member)], ["drive:data", "drive:archive"])
        mounted.side_effect = lambda mount: mount.stat().st_dev if mount == other.parent else -1
        self.assertEqual(list(self.core.member_drive_paths("member_one")), ["archive"])
        self.assertEqual([d["id"] for d in self.drives(self.member)], ["drive:archive"])
        self.member.call("POST", self.api + "/folders", {"path": "offline"}, 503)
        self.assertEqual(list(self.root.iterdir()), [])
        self.member.call("POST", "/api/projects/drive%3Aarchive/folders", {"path": "online"}, 201)

    def test_recreated_username_does_not_inherit_files(self):
        self.mount_fixture()
        def create():
            first, new = secrets.token_urlsafe(20), secrets.token_urlsafe(20)
            self.core.create_account("chief", "reused", "Student", first)
            self.core.change_password("reused", first, new)
            return self.core.member_drive_paths("reused")["data"]
        old = create()
        self.core.write_file("reused", "drive:data", "note", "old")
        self.core.delete_account("chief", "reused", "reused")
        self.assertNotEqual(create(), old)
        self.assertEqual(self.core.list_files("reused", "drive:data")["entries"], [])
        self.assertEqual((old / "note").read_bytes(), b"old")

    def test_protected_host_metadata_and_invalid_roots(self):
        self.mount_fixture()
        for path in (self.root, self.root / "another-account"):
            with self.assertRaises(ops.HTTPException) as result:
                ops._workspace_directory(self.core, path, "chief")
            self.assertEqual(result.exception.status_code, 403)
        for config in ([self.drive, self.drive], [{**self.drive, "id": "a/b"}],
                       [{**self.drive, "root": str(self.home / "notebooks" / "data")}],
                       [{**self.drive, "root": str(self.mount / ".." / "x")}],
                       [{**self.drive, "mount": str(self.core.root.parent), "root": str(self.core.homes)}]):
            with patch.dict(os.environ, LABCOMPUTE_DRIVES_JSON=json.dumps(config)):
                self.member.call("GET", "/api/file-drives", expect=503)

    def test_hard_links_never_grant_read_access(self):
        self.mount_fixture()
        member = self.core.member_drive_paths("member_one")["data"]
        other = self.core.member_drive_paths("member_two")["data"]
        (other / "private").write_bytes(b"hidden")
        os.link(other / "private", member / "linked")
        self.member.call("GET", self.api + "/download?path=linked", expect=403)
        self.assertEqual(self.member.call("GET", self.api + "/files")["entries"], [])

    def test_symlinked_leaf_and_child_are_rejected(self):
        self.mount_fixture()
        member = Path(self.drives(self.member)[0]["display_path"])
        other = self.core.member_drive_paths("member_two")["data"]
        try:
            member.symlink_to(other, target_is_directory=True)
        except OSError:
            self.skipTest("Directory symlinks not supported on this host")
        self.assertEqual(self.core.member_drive_paths("member_one"), {})
        self.member.call("GET", self.api + "/files", expect=503)
        member.unlink()
        member.mkdir(mode=0o700)
        (member / "linked").symlink_to(other, target_is_directory=True)
        self.member.call("POST", self.api + "/folders", {"path": "linked/unexpected"}, 403)
        self.assertEqual(list(other.iterdir()), [])
