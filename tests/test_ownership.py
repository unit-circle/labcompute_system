"""Ownership changes on isolated accounts, including role-specific private storage."""
import os
import secrets
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from labcompute.backup import workspace_lock
from labcompute.core import Core, CoreError
if __package__:
    from .test_server import Client, PortalCase
else:
    from test_server import Client, PortalCase


class OwnershipTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name).resolve()
        self.store = Core(self.root / "lab")
        self.password = secrets.token_urlsafe(24)
        self.store.bootstrap_owner("lead", self.password)
        self.token = self.store.login("lead", self.password)[0]
        self.enroll("alice")

    def enroll(self, name):
        temp = secrets.token_urlsafe(24)
        self.store.create_account("lead", name, name, temp)
        self.store.change_password(name, temp, secrets.token_urlsafe(24))

    def revision(self, name):
        return next(row["transfer_revision"] for row in self.store.list_accounts("lead") if row["id"] == name)

    def expect_error(self, code, method, *args):
        with self.assertRaises(CoreError) as error:
            method(*args)
        self.assertEqual(error.exception.status_code, code)

    def test_pending_disabled_cleanup_deleted_and_replaced_recipient(self):
        c = self.store
        c.create_account("lead", "pending", "Pending", secrets.token_urlsafe(24))
        rev = self.revision("alice")
        for name in ("lead", "pending", "missing"):
            self.expect_error(409, c.transfer_ownership, self.token, name, rev, name, self.password)
        c.update_account("lead", "alice", enabled=False)
        self.assertIsNone(self.revision("alice"))
        self.expect_error(409, c.transfer_ownership, self.token, "alice", rev, "alice", self.password)
        c.update_account("lead", "alice", enabled=True)
        for field in ("deleting", "cleanup_pending"):
            with c.transaction() as db:
                db.execute(f"UPDATE users SET {field}=1 WHERE id='alice'")
            self.expect_error(409, c.transfer_ownership, self.token, "alice", rev, "alice", self.password)
            with c.transaction() as db:
                db.execute(f"UPDATE users SET {field}=0 WHERE id='alice'")
        c.delete_account("lead", "alice", "alice")
        self.enroll("alice")
        self.assertNotEqual(rev, self.revision("alice"))
        self.expect_error(409, c.transfer_ownership, self.token, "alice", rev, "alice", self.password)
        self.assertEqual(c.session(self.token)["role"], "owner")

    def test_failed_reverification_is_rate_limited_and_audited(self):
        c = self.store
        args = (self.token, "alice", self.revision("alice"), "alice")
        for _ in range(5):
            self.expect_error(403, c.transfer_ownership, *args, secrets.token_urlsafe(18))
        self.expect_error(429, c.transfer_ownership, *args, self.password)
        self.assertEqual(c.session(self.token)["role"], "owner")
        with closing(c.connect()) as db:
            self.assertEqual(db.execute("SELECT count(*) FROM audit_core WHERE actor='lead' "
                                        "AND action='account.transfer.failed' AND target='alice'").fetchone()[0], 5)

    def test_rollback_retains_current_owner_and_sessions(self):
        c = self.store
        with c.transaction() as db:
            db.execute("CREATE TRIGGER fail_transfer BEFORE INSERT ON audit_core "
                       "WHEN NEW.action='account.transfer' BEGIN SELECT RAISE(ABORT,'test failure'); END")
        with self.assertRaises(sqlite3.IntegrityError):
            c.transfer_ownership(self.token, "alice", self.revision("alice"), "alice", self.password)
        self.assertEqual(c.session(self.token)["role"], "owner")
        self.assertEqual(c.user("alice")["role"], "member")
        self.assertTrue(c.personal_access("lead"))

    def test_competing_transfers_commit_once_across_connections(self):
        c = self.store
        self.enroll("bob")
        revisions = {n: self.revision(n) for n in ("alice", "bob")}
        def attempt(name):
            try:
                c.transfer_ownership(self.token, name, revisions[name], name, self.password)
                return 204
            except CoreError as error:
                return error.status_code
        with ThreadPoolExecutor(max_workers=2) as pool:
            self.assertCountEqual(pool.map(attempt, revisions), [204, 401])
        with closing(c.connect()) as db:
            self.assertEqual(db.execute("SELECT count(*) FROM users WHERE role='owner' AND enabled=1").fetchone()[0], 1)
            self.assertEqual(db.execute("SELECT count(*) FROM audit_core WHERE action='account.transfer'").fetchone()[0], 1)

    def test_returning_role_to_recreated_name_does_not_restore_personal_access(self):
        c = self.store
        temp, new = secrets.token_urlsafe(20), secrets.token_urlsafe(20)
        c.create_account("lead", "next", "Next", temp)
        c.change_password("next", temp, new)
        c.transfer_ownership(self.token, "next", self.revision("next"), "next", self.password)
        c.delete_account("next", "lead", "lead")
        c.create_account("next", "lead", "lead", temp)
        c.change_password("lead", temp, secrets.token_urlsafe(20))
        rev = next(r["transfer_revision"] for r in c.list_accounts("next") if r["id"] == "lead")
        c.transfer_ownership(c.login("next", new)[0], "lead", rev, "lead", new)
        self.assertEqual(c.user("lead")["role"], "owner")
        self.assertFalse(c.personal_access("lead"))

    def test_personal_files_stay_bound_until_offline_operator_rebinds(self):
        c = self.store
        personal = self.root/"old"
        (personal/"datasets").mkdir(parents=True)
        (personal/"datasets"/"note").write_text("private")
        with patch.dict(os.environ, LABCOMPUTE_PERSONAL_ROOT=str(personal), LABCOMPUTE_PERSONAL_FILES="1"):
            self.assertEqual(c.read_file("lead","personal:datasets","note")["content"], "private")
            c.transfer_ownership(self.token, "alice", self.revision("alice"), "alice", self.password)
            reopened = Core(c.root)
            for uid in ("lead", "alice"):
                self.expect_error(403, reopened.read_file, uid, "personal:datasets", "note")
            new = self.root/"new"
            (new/"datasets").mkdir(parents=True)
            os.environ["LABCOMPUTE_PERSONAL_ROOT"] = str(new)
            def bind(uid):
                return subprocess.run([sys.executable, "-B", "-m", "labcompute", "--data", str(c.root),
                                       "bind-personal-owner", uid], capture_output=True, timeout=15)
            with workspace_lock(c.root):
                self.assertNotEqual(bind("alice").returncode, 0)
            self.assertNotEqual(bind("lead").returncode, 0)
            self.assertFalse(c.personal_access("alice"))
            result = bind("alice")
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertTrue(Core(c.root).personal_access("alice"))
            os.environ["LABCOMPUTE_PERSONAL_ROOT"] = str(personal)
            self.assertFalse(c.personal_access("alice"))


class TransferAPI(PortalCase):
    def test_owner_to_admin_and_both_sessions_revoked(self):
        former = Client(self.base)
        former.call("POST", "/api/auth/login", {"username":"chief", "password":self.password})
        self.admin.call("PATCH", "/api/accounts/member_one", {"role":"owner"}, 403)
        recipient = Client(self.base)
        pw = secrets.token_urlsafe(24)
        self.app.state.core.create_account("chief", "successor", "Successor", pw)
        new = secrets.token_urlsafe(24)
        self.app.state.core.change_password("successor", pw, new)
        self.admin.call("PATCH", "/api/accounts/successor", {"role":"admin"})
        creds = {"username":"successor","password":new}
        recipient.call("POST", "/api/auth/login", creds)
        private_id = recipient.call("POST","/api/projects",{"name":"Separate project"},201)["id"]
        self.assertFalse(any("transfer_revision" in r for r in recipient.call("GET", "/api/accounts")["accounts"]))
        route = "/api/accounts/successor/transfer-ownership"
        rev = next(r["transfer_revision"] for r in self.admin.call("GET", "/api/accounts")["accounts"]
                   if r["id"]=="successor")
        body = {"confirm":"successor", "current_password":self.password, "revision":rev}
        for user in (recipient, self.member):
            user.call("POST", route, body, 403)
        self.admin.call("POST", route, body | {"confirm":"mistyped"}, 422)
        self.admin.call("POST", route, body | {"role":"owner"}, 422)
        self.admin.call("POST", route, body | {"current_password":new}, 403)
        self.admin.call("POST", route, body, 403, headers={"Origin":"https://invalid.example"})
        self.admin.call("POST", route, body, 204)
        for user in (self.admin, former, recipient):
            user.call("GET", "/api/auth/me", expect=401)
        self.assertEqual(self.member.call("GET", "/api/auth/me")["user"]["role"],"member")
        former.call("POST", "/api/auth/login", {"username":"chief", "password":self.password})
        self.assertEqual(former.call("GET", "/api/auth/me")["user"]["role"],"admin")
        former.call("GET","/api/ops/invitation",expect=403)
        former.call("GET","/api/projects/"+private_id,expect=404)
        former.call("POST", route, body, 403)
        recipient.call("POST", "/api/auth/login", creds)
        self.assertEqual(recipient.call("GET", "/api/auth/me")["user"]["role"],"owner")
        self.assertEqual(recipient.call("GET","/api/projects/"+private_id)["owner"],"successor")
        with patch("labcompute.ops._personal_workspace") as personal:
            self.assertNotIn("personal", recipient.call("GET", "/api/ops/workspace"))
            personal.assert_not_called()
        with patch("labcompute.ops.systemd", return_value=False), patch("labcompute.ops.power_ready",return_value=True), \
                patch("labcompute.ops.node_info", return_value={}), patch("labcompute.ops.power_snapshot",return_value={}), \
                patch("labcompute.ops.Portainer") as portainer:
            portainer.return_value.enabled = False
            self.assertFalse(former.call("GET", "/api/ops")["capabilities"]["power"])
            info = recipient.call("GET", "/api/ops")
            self.assertTrue(info["capabilities"]["power"])
            entries = [(r["actor"],r["action"],r["target"]) for r in info["audit"] if r["action"].startswith("account.transfer")]
            self.assertEqual(entries,[("chief","account.transfer","successor"),("chief","account.transfer.failed","successor")])
        recipient.call("PATCH","/api/accounts/chief",{"role":"member"})
