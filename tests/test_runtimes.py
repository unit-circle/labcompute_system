"""Site catalog, immutable project selection and legacy metadata migration."""
import json
import os
import secrets
import stat
import sys
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

from labcompute.core import Core, CoreError
from labcompute.runtimes import RuntimeConfigError, UnknownRuntime, _trusted_file, public_runtimes, resolve_runtime


class RuntimeTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="labcompute-runtime-")
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name).resolve()
        self.config = self.base / "site.json"
        self.sif = self.base / "research-311-v1.sif"
        self.sif.write_bytes(b"An operator-owned fixture, never executed")
        self.profile = {"python":"3.11.9", "image":str(self.sif), "build_image":"registry.example/python@sha256:" + "1"*64}
        self.write({"runtimes":{"py311-v1":self.profile}})
        environment = patch.dict(os.environ, {"LABCOMPUTE_COMPUTE_CONFIG":str(self.config), "LABCOMPUTE_MODE":"development"})
        environment.start()
        self.addCleanup(environment.stop)

    def write(self, obj):
        self.config.write_text(json.dumps(obj), encoding="utf-8")

    def test_local_default_labels_and_public_fields(self):
        published = public_runtimes()
        self.assertEqual(published["default"], "default")
        items = {item["id"]:item for item in published["runtimes"]}
        self.assertEqual(items["default"]["python"], ".".join(map(str, sys.version_info[:3])))
        self.assertEqual(items["py311-v1"]["python"], "3.11.9")
        self.assertEqual(set(items["py311-v1"]), {"id", "python", "label"})
        before = resolve_runtime("py311-v1")
        self.assertEqual(before["image"], str(self.sif))
        self.assertEqual(before["build_image"], self.profile["build_image"])
        self.assertRegex(before["fingerprint"], r"^[0-9a-f]{64}$")
        self.write({"runtimes":{"py311-v1":dict(reversed(list(self.profile.items())))}, "cluster":"changed"})
        self.assertEqual(before, resolve_runtime("py311-v1"))
        self.write({"runtimes":{"py311-v1":self.profile | {"build_image":"registry.example/python@sha256:" + "2"*64}}})
        self.assertNotEqual(before["fingerprint"], resolve_runtime("py311-v1")["fingerprint"])
        self.write({"image":str(self.sif)})
        legacy = resolve_runtime("default")
        self.assertEqual((legacy["python"], legacy["build_image"], legacy["image"]), ("", "", str(self.sif)))

    def test_invalid_catalog_rejected_as_a_whole(self):
        bad = [{"python":"3.x"}, {"python":["3.11"]}, {"image":"relative.sif"}, {"image":str(self.base/'missing.sif')},
               {"build_image":"registry.example/python:latest"}, {"build_image":None}, {"extra":"value"}]
        for changes in bad:
            with self.subTest(changes=changes):
                self.write({"runtimes":{"py311-v1":self.profile, "broken":self.profile | changes}})
                with self.assertRaises(RuntimeConfigError):
                    resolve_runtime("py311-v1")
        self.config.write_text('{"runtimes": {}, "runtimes": {}}', encoding="utf-8")
        with self.assertRaises(RuntimeConfigError):
            public_runtimes()
        self.write({"runtimes":{"default":self.profile}})
        with self.assertRaises(RuntimeConfigError):
            public_runtimes()
        self.write({})
        for ident in ("absent", "../bad", ""):
            with self.assertRaises(UnknownRuntime):
                resolve_runtime(ident)

    def test_new_project_pins_definition_and_retry_uses_original_profile(self):
        core = Core(self.base/"workspace")
        password = secrets.token_urlsafe(20)
        core.bootstrap_owner("owner", password)
        member = "member"
        core.create_account("owner", member, member, password)
        with self.assertRaises(CoreError) as denied:
            core.runtimes(member)
        self.assertEqual(denied.exception.status_code, 403)
        core.change_password(member, password, secrets.token_urlsafe(20))
        self.assertEqual(core.runtimes(member), public_runtimes())
        with patch.object(core, "_provision", side_effect=CoreError(503,"fixture")):
            with self.assertRaises(CoreError):
                core.create_project(member, name="Resumable", runtime_id="py311-v1")
        with self.assertRaises(CoreError) as clash:
            core.create_project(member, name="Resumable", runtime_id="default")
        self.assertEqual(clash.exception.status_code, 409)
        project = core.create_project(member, name="Resumable", runtime_id="py311-v1")
        self.assertEqual(project["runtime_fingerprint"], resolve_runtime("py311-v1")["fingerprint"])
        self.assertEqual(core.project_view(member, project["id"])["runtime_status"], "ok")
        with self.assertRaises(CoreError):
            core.update_project(member, project["id"], {"runtime_id":"default"})
        replacement = self.base / "research-312-v2.sif"
        replacement.write_bytes(b"second SIF fixture")
        self.write({"runtimes":{"py311-v1":self.profile | {"image":str(replacement), "python":"3.12"}}})
        changed = core.project_view(member, project["id"])
        self.assertEqual((changed["runtime_python"],changed["runtime_status"]), ("3.11.9","changed"))
        # A path-only change must still be visible when the Python version happens to match.
        self.write({"runtimes":{"py311-v1":self.profile | {"image":str(replacement)}}})
        self.assertEqual(core.project_view(member, project["id"])["runtime_status"], "changed")
        replacement.unlink()
        self.assertEqual(core.project_view(member, project["id"])["runtime_status"], "unavailable")
        self.write({})
        missing = core.project_view(member, project["id"])
        self.assertEqual((missing["runtime_python"],missing["runtime_status"]), ("3.11.9","missing"))
        with patch('labcompute.core.resolve_runtime', side_effect=AssertionError("Unexpected configuration lookup")):
            self.assertEqual(core.projects(member)[0]["id"], project["id"])
            with self.assertRaises(CoreError):
                core.project_view("owner", project["id"])
        saved = core.project(member, project["id"])
        self.assertEqual((saved["runtime_id"],saved["runtime_fingerprint"]), ("py311-v1",project["runtime_fingerprint"]))
        with self.assertRaises(CoreError):
            core.project("owner", project["id"])

    def test_legacy_project_and_files_survive_migration(self):
        root = self.base / "workspace"
        core = Core(root)
        core.bootstrap_owner("owner", secrets.token_urlsafe(20))
        project = core.create_project("owner", name="Original")
        core.write_file("owner", project["id"], "train.py", "print(5)")
        with closing(core.connect()) as db:
            db.execute("ALTER TABLE projects DROP COLUMN runtime_id")
            db.execute("ALTER TABLE projects DROP COLUMN runtime_fingerprint")
            db.execute("ALTER TABLE projects DROP COLUMN runtime_python")
        reopened = Core(root)
        original = reopened.project("owner", project["id"])
        self.assertEqual((original["runtime_id"], original["runtime_fingerprint"]), ("default", ""))
        self.assertEqual(reopened.project_view("owner", project["id"])["runtime_python"],
                         ".".join(map(str,sys.version_info[:3])))
        self.assertEqual(original["path"], project["path"])
        self.assertEqual(reopened.read_file("owner", project["id"], "train.py")["content"], "print(5)")

    def test_production_cannot_read_development_override(self):
        with patch("labcompute.runtimes.SITE_CONFIG", self.base/"site-does-not-exist.json"):
            if os.name == "posix":
                # The installed system path is mandatory. Temp directories may also fail the ownership check.
                with self.assertRaises((RuntimeConfigError, UnknownRuntime)):
                    resolve_runtime("py311-v1", production=True)
            else:
                with self.assertRaises(RuntimeConfigError):
                    resolve_runtime("py311-v1", production=True)
        parent, config = Mock(), Mock()
        config.parents = [parent]
        for mode, uid in ((stat.S_IFDIR | 0o775, 0), (stat.S_IFDIR | 0o755, 123), (stat.S_IFLNK | 0o777, 0)):
            parent.lstat.return_value = SimpleNamespace(st_mode=mode, st_uid=uid)
            with self.assertRaises(RuntimeConfigError):
                _trusted_file(config)
        parent.lstat.return_value = SimpleNamespace(st_mode=stat.S_IFDIR | 0o755, st_uid=0)
        for mode in (stat.S_IFREG | 0o666, stat.S_IFLNK | 0o777):
            config.lstat.return_value = SimpleNamespace(st_mode=mode, st_uid=0)
            with self.assertRaises(RuntimeConfigError):
                _trusted_file(config)
