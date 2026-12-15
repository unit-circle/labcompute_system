"""Exercise the public core API and authorization invariants using disposable workspaces."""
import concurrent.futures
import http.client
import json
import os
import secrets
import socket
import stat
import sys
import tempfile
import threading
import time
import unittest
from contextlib import closing
from pathlib import Path
from unittest import mock

import uvicorn
from fastapi import FastAPI

from labcompute.core import Core, CoreError
from labcompute.core_api import router


class CoreTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory(prefix="labcompute-core-")
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.core = Core(self.root)
        self.password = secrets.token_urlsafe(18)
        self.core.bootstrap_owner("lead", self.password)
        for user in ("alice", "bob", "admin-one", "admin-two"):
            initial = secrets.token_urlsafe(18)
            self.core.create_account("lead", user, user, initial)
            self.core.change_password(user, initial, self.password)
        for user in ("admin-one", "admin-two"):
            self.core.update_account("lead", user, role="admin")
        self.project = self.core.create_project("alice", name="齿轮模型")
        self.pid = self.project["id"]

    def denied(self, code, func, *args, **kwargs):
        with self.assertRaises(CoreError) as caught:
            func(*args, **kwargs)
        self.assertEqual(caught.exception.status_code, code)

    def test_explorer_scope_and_revisions(self):
        area = "personal:notebooks"
        private = self.root / "personal"
        folder = private / "notebooks"
        folder.mkdir(parents=True)
        with mock.patch.dict(os.environ, LABCOMPUTE_PERSONAL_ROOT=str(private), LABCOMPUTE_PERSONAL_FILES='0'):
            self.denied(404, self.core.list_files, "lead", area)
            os.environ['LABCOMPUTE_PERSONAL_FILES'] = '1'
            for user in ('alice', 'admin-one'):
                self.denied(403, self.core.list_files, user, area)
                self.denied(403, self.core.write_file, user, area, "bad.py", "test")
            for bad in ['personal:cache', 'personal:..', 'personal:models/..']:
                self.denied(404, self.core.list_files, "lead", bad)
            self.denied(422, self.core.list_files, "lead", area, "../other")
            for user, root in [('lead',area),('alice',self.pid)]:
                def items():
                    return {i['name']:i['revision'] for i in self.core.list_files(user,root)['entries']}
                self.core.mkdir(user,root,"demo")
                self.core.write_file(user,root,"demo/main.py","abc")
                self.denied(409,self.core.change_entry,user,root,'demo',items()['demo'])
                self.core.write_file(user,root,"one.txt","a")
                rev = items()['one.txt']
                self.denied(409,self.core.change_entry,user,root,"one.txt",rev,'demo')
                self.core.change_entry(user,root,"one.txt",rev,"two.txt")
                self.assertEqual(self.core.read_file(user,root,"two.txt")["content"],"a")
                self.denied(409,self.core.delete_file,user,root,"two.txt","stat-old")
                self.core.delete_file(user,root,"two.txt",items()['two.txt'])
                self.core.mkdir(user,root,"empty")
                self.core.change_entry(user,root,"empty",items()['empty'])
                self.assertNotIn('empty',items())
                with self.core.upload_target(user,root,'input.csv') as out:
                    out.write(b'1,2')
            self.assertEqual((folder / 'input.csv').read_bytes(),b'1,2')
            self.denied(404,self.core.list_files,'bob',self.pid)
            self.denied(404,self.core.change_entry,'bob',self.pid,'input.csv','stat-old','x')
            try:
                (folder/'outside').symlink_to(self.root,target_is_directory=True)
            except OSError:
                return
            self.denied(403,self.core.list_files,'lead',area,'outside')
            self.assertNotIn('outside',[e['name'] for e in self.core.list_files('lead',area)['entries']])

    def test_roles_session_revocation_and_owner_uniqueness(self):
        c = self.core
        self.denied(409, c.bootstrap_owner, "second", self.password)
        self.denied(403, c.create_account, "alice", "new-user", "New", self.password)
        self.denied(403, c.update_account, "admin-one", "admin-two", enabled=False)
        self.denied(403, c.delete_account, "admin-one", "admin-two", "admin-two")
        self.denied(403, c.update_account, "admin-one", "bob", role="admin")
        self.denied(403, c.update_account, "lead", "lead", enabled=False)
        cookie, _ = c.login("alice", self.password)
        with closing(c.connect()) as db:
            self.assertNotEqual(db.execute("SELECT key_hash FROM sessions").fetchone()[0], cookie)
        self.assertEqual(c.session(cookie)["id"], "alice")
        c.update_account("lead", "alice", role="admin")
        self.denied(401, c.session, cookie)
        self.denied(403, c.delete_account, "admin-one", "alice", "alice")
        c.update_account("lead", "alice", role="member")
        c.update_account("admin-one", "alice", enabled=False)
        self.denied(401, c.login, "alice", self.password)
        c.update_account("admin-one", "alice", enabled=True)
        self.assertEqual(c.login("alice", self.password)[1]["role"], "member")

    def test_display_path_resolves_to_the_canonical_account_directory(self):
        with mock.patch.dict(os.environ, {"LABCOMPUTE_ACCOUNT_PATH": str(self.core.homes)}):
            same = Core(self.root).project("alice", self.pid)
        self.assertEqual(same["display_path"], same["path"])
        with mock.patch.dict(os.environ, {"LABCOMPUTE_ACCOUNT_PATH": str(self.core.private)}):
            with self.assertRaisesRegex(RuntimeError, "LABCOMPUTE_ACCOUNT_PATH"):
                Core(self.root)

    def test_private_files_paths_unchanged_across_rename(self):
        c = self.core
        c.mkdir("alice", self.pid, "结果")
        c.write_file("alice", self.pid, "结果/量.txt", "输出")
        for account in ("lead", "admin-one", "bob"):
            self.assertEqual(c.projects(account), [])
            self.denied(404, c.list_files, account, self.pid)
            self.denied(404, c.read_file, account, self.pid, "结果/量.txt")
            self.denied(404, c.open_download, account, self.pid, "结果/量.txt")
            self.denied(404, c.write_file, account, self.pid, "侵入.txt", "denied")
        changed = c.update_project("alice", self.pid, {"name": "新项目名"})
        self.assertEqual(changed["path"], self.project["path"])
        self.assertIn(self.pid, changed["path"])
        self.assertEqual(c.list_files("alice", self.pid, "结果")["entries"][0]["name"], "量.txt")
        for path in ("../other", "/abs", "folder//file", "C:\\x", "a/b/../../x", "f:stream", "NUL.txt", "x/.lc-write-temp"):
            self.denied(422, c.write_file, "alice", self.pid, path, "invalid")
        self.assertEqual(len(c.list_files("alice", self.pid)["entries"]), 1)

    def test_atomic_conflicts_create_edit_and_rename(self):
        c = self.core
        first = c.write_file("alice", self.pid, "train.py", "content\\n")
        def save(value):
            try:
                return c.write_file("alice", self.pid, "train.py", value, first["etag"])["etag"]
            except CoreError as error:
                return error.status_code
        with concurrent.futures.ThreadPoolExecutor(2) as pool:
            results = list(pool.map(save, ["left", "right"]))
        self.assertEqual(results.count(409), 1)
        current = c.read_file("alice", self.pid, "train.py")
        self.denied(409, c.write_file, "alice", self.pid, "train.py", "no replacement")
        c.write_file("alice", self.pid, "readme", "already exists")
        self.denied(409, c.write_file, "alice", self.pid, "train.py", "renamed", current["etag"], "readme")
        renamed = c.write_file("alice", self.pid, "train.py", "renamed", current["etag"], "train-v2.py")
        self.denied(404, c.read_file, "alice", self.pid, "train.py")
        self.denied(409, c.delete_file, "alice", self.pid, "train-v2.py", first["etag"])
        c.delete_file("alice", self.pid, "train-v2.py", renamed["etag"])

    def test_uploaded_bytes_and_interruption(self):
        c = self.core
        with c.upload_target("alice", self.pid, "模型.bin") as writer:
            writer.write(bytes(range(256)))
        with c.open_download("alice", self.pid, "模型.bin") as stream:
            self.assertEqual(stream.read(), bytes(range(256)))
        self.denied(415, c.read_file, "alice", self.pid, "模型.bin")
        with self.assertRaises(RuntimeError):
            with c.upload_target("alice", self.pid, "partial.bin") as writer:
                writer.write(b"partial")
                raise RuntimeError("interrupted")
        self.assertEqual([e["name"] for e in c.list_files("alice", self.pid)["entries"]], ["模型.bin"])
        with self.assertRaises(CoreError):
            with c.upload_target("alice", self.pid, "模型.bin"):
                self.fail("Duplicate uploads require a new name")

    def test_links_cannot_disclose_files(self):
        c = self.core
        root = c.project_dir("alice", self.pid)
        outside = self.root / "outside"
        outside.write_bytes(b"secret project data")
        os.link(outside, root / "hard.txt")
        self.denied(403, c.read_file, "alice", self.pid, "hard.txt")
        self.assertEqual(c.list_files("alice", self.pid)["entries"], [])
        try:
            os.symlink(self.root, root / "directory-link", target_is_directory=True)
        except OSError as error:
            if os.name == "nt" and getattr(error, "winerror", None) == 1314:
                return  # Windows symlink creation requires Developer Mode or a special privilege.
            raise
        self.denied(403, c.read_file, "alice", self.pid, "directory-link/outside")
        self.denied(403, c.write_file, "alice", self.pid, "directory-link/outside2", "x")
        self.assertFalse((self.root / "outside2").exists())

    @unittest.skipUnless(sys.platform.startswith("linux") and os.geteuid() != 0, "requires unprivileged Linux")
    def test_delete_project_with_read_only_directories(self):
        core = self.core
        project = core.project_dir("alice", self.pid)
        keep = self.root / "keep"
        keep.mkdir()
        sentinel = keep / "dataset.bin"
        sentinel.write_bytes(b"unchanged")
        dataset = project / "dataset"
        cache = dataset / "cache"
        cache.mkdir(parents=True)
        (cache / "run.log").write_text("fixture")
        (dataset / "linked-dir").symlink_to(keep, target_is_directory=True)
        os.link(sentinel, dataset / "linked-file")
        self.addCleanup(keep.chmod, 0o700)
        keep.chmod(0o500)
        sentinel.chmod(0o400)
        cache.chmod(0)
        dataset.chmod(0o555)

        core.delete_project("alice", self.pid, self.project["name"])
        self.assertFalse(project.exists())
        self.assertFalse((core.trash / ("project-" + self.pid)).exists())
        self.assertEqual(sentinel.read_bytes(), b"unchanged")
        self.assertEqual(stat.S_IMODE(keep.stat().st_mode), 0o500)
        self.assertEqual(stat.S_IMODE(sentinel.stat().st_mode), 0o400)

    def test_deletion_fence_with_retry_and_cleanup(self):
        c = self.core
        cookie, _ = c.login("alice", self.password)
        bob = c.create_project("bob", name="Keep")
        c.write_file("bob", bob["id"], "keep.txt", "preserved")
        hidden = c.project_dir("alice", self.pid) / ".lc-write-from-worker"
        hidden.write_bytes(b"unfinished")
        if os.name == "nt":
            hidden.chmod(0o400)
        c.before_disable = mock.Mock(side_effect=RuntimeError("backend unavailable"))
        self.denied(503, c.delete_account, "admin-one", "alice", "alice")
        self.denied(401, c.session, cookie)

        self.denied(409, c.update_account, "lead", "alice", enabled=True)
        self.assertTrue(Path(self.project["path"]).exists())
        c.before_disable = mock.Mock()
        c.after_delete_projects = mock.Mock()
        c.delete_account("admin-one", "alice", "alice")
        c.before_disable.assert_called_once_with("alice")
        c.after_delete_projects.assert_called_once_with([self.pid])
        self.assertFalse((c.homes / "alice").exists())
        self.assertFalse((c.libraries / self.pid).exists())
        self.assertEqual(c.read_file("bob", bob["id"], "keep.txt")["content"], "preserved")
        recreated = c.create_account("admin-one", "alice", "New account", secrets.token_urlsafe(18))
        self.assertEqual(recreated["role"], "member")
        self.denied(403, c.projects, "alice")
        self.denied(401, c.session, cookie)

    def test_name_cannot_be_reused_during_account_reclamation(self):
        c = self.core
        entered, proceed = threading.Event(),threading.Event()
        def stopping(_owner):
            entered.set()
            if not proceed.wait(3):
                raise RuntimeError("test gate timed out")
        c.before_disable = stopping
        with concurrent.futures.ThreadPoolExecutor(2) as pool:
            removal = pool.submit(c.delete_account,"lead","alice","alice")
            self.assertTrue(entered.wait(2))
            self.denied(401,c.user,"alice")
            addition = pool.submit(c.create_account,"lead","alice","Recreated",secrets.token_urlsafe(18))
            proceed.set()
            removal.result()
            self.assertTrue(addition.result()["must_change_password"])
        self.assertTrue((c.homes/"alice").is_dir())
        self.assertFalse(Path(self.project["path"]).exists())

    def test_interrupted_project_creation_can_resume(self):
        c = self.core
        with mock.patch.object(c, "_provision", side_effect=CoreError(503, "missing")):
            self.denied(503, c.create_project, "alice", name="待重试")
        self.assertEqual([p["id"] for p in c.projects("alice")], [self.pid])
        with closing(c.connect()) as db:
            pending = db.execute("SELECT id FROM projects WHERE ready=0").fetchone()[0]
        self.assertEqual(c.create_project("alice", name="待重试")["id"], pending)
        self.denied(409, c.create_project, "alice", name="待重试")

    def test_rate_limit_and_password_change(self):
        c = self.core
        for _ in range(12):
            self.denied(401, c.login, "unauthorized", self.password)
        self.denied(429, c.login, "unauthorized", self.password)
        cookie, _ = c.login("alice", self.password)
        new = secrets.token_urlsafe(18)
        c.change_password("alice", self.password, new)
        self.denied(401, c.session, cookie)
        self.denied(401, c.login, "alice", self.password)
        self.assertEqual(c.login("alice", new)[1]["id"], "alice")

    def test_temporary_password_only_allows_rotation(self):
        c = self.core
        initial, new = secrets.token_urlsafe(18), secrets.token_urlsafe(18)
        c.create_account("lead", "newbie", "新成员", initial)
        token, user = c.login("newbie", initial)
        self.assertTrue(user["must_change_password"])
        self.denied(403, c.create_project, "newbie", name="private")
        self.denied(422, c.change_password, "newbie", initial, initial)
        c.change_password("newbie", initial, new)
        self.denied(401, c.session, token)
        self.denied(401, c.login, "newbie", initial)
        self.assertFalse(c.login("newbie", new)[1]["must_change_password"])
        self.assertEqual(c.create_project("newbie", name="private")["owner"], "newbie")


class HTTPTests(unittest.TestCase):
    def test_api_login_read_write_upload_logout(self):
        with tempfile.TemporaryDirectory(prefix="labcompute-http-") as directory:
            app = FastAPI()
            app.state.core = Core(Path(directory))
            app.include_router(router, prefix="/api")
            password = secrets.token_urlsafe(18)
            app.state.core.bootstrap_owner("owner", password)
            server = uvicorn.Server(uvicorn.Config(app, log_level="error"))
            with socket.socket() as sock:
                sock.bind(("127.0.0.1", 0))
                port = sock.getsockname()[1]
                thread = threading.Thread(target=server.run, kwargs={"sockets":[sock]}, daemon=True)
                thread.start()
                deadline = time.monotonic() + 5
                while not server.started and thread.is_alive() and time.monotonic() < deadline:
                    time.sleep(.01)
                self.assertTrue(server.started)
                try:
                    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
                    cookie = ""
                    def call(method, route, body=None, raw=False):
                        headers = {"Content-Type": "application/octet-stream" if raw else "application/json", "X-LabCompute":"1"}
                        if cookie:
                            headers["Cookie"] = cookie
                        content = body if raw else (json.dumps(body).encode() if body is not None else None)
                        conn.request(method, "/api" + route, body=content, headers=headers)
                        response = conn.getresponse()
                        return response.status, response.read(), response
                    self.assertEqual(call("GET", "/auth/me")[0], 401)
                    self.assertEqual(call("GET", "/runtimes")[0], 401)
                    status, login, response = call("POST", "/auth/login", {"username":"owner","password":password})
                    self.assertEqual(status, 200)
                    directory = str(app.state.core.display_homes / "owner")
                    self.assertEqual(json.loads(login)["user"]["directory"], directory)
                    header = response.getheader("Set-Cookie")
                    self.assertIn("HttpOnly", header)
                    cookie = header.split(";", 1)[0]
                    self.assertEqual(json.loads(call("GET", "/auth/me")[1])["user"]["directory"], directory)
                    status, payload, _ = call("GET", "/runtimes")
                    self.assertEqual(status, 200)
                    catalog = json.loads(payload)
                    self.assertEqual(catalog["default"], "default")
                    self.assertTrue(all(set(item) == {"id", "python", "label"} for item in catalog["runtimes"]))
                    self.assertEqual(call("POST", "/projects", {"name":"invalid","runtime_id":"missing"})[0], 422)
                    status, payload, _ = call("POST", "/projects", {"name":"HTTP"})
                    self.assertEqual(status, 201)
                    prefix = "/projects/" + json.loads(payload)["id"]
                    self.assertEqual(json.loads(payload)["runtime_id"], "default")
                    self.assertEqual(json.loads(call("GET", prefix)[1])["runtime_status"], "ok")
                    self.assertEqual(call("PATCH", prefix, {"runtime_id":"another"})[0], 422)
                    self.assertEqual(call("PUT", prefix+"/file", {"path":"x.txt","content":"one"})[0], 200)
                    self.assertEqual(json.loads(call("GET", prefix+"/file?path=x.txt")[1])["content"], "one")
                    raw = bytes(range(256)) * 64
                    self.assertEqual(call("POST", prefix+"/upload?path=data.bin", raw, True)[0], 201)
                    self.assertEqual(call("GET", prefix+"/download?path=data.bin")[1], raw)
                    self.assertEqual(call("POST", "/auth/logout")[0], 204)
                    self.assertEqual(call("GET", "/auth/me")[0], 401)
                    conn.close()
                finally:
                    server.should_exit = True
                    thread.join(5)
