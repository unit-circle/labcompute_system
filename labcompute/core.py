"""Server-owned accounts, projects, sessions, and project filesystem access."""
from __future__ import annotations

import codecs
import hashlib
import hmac
import itertools
import json
import os
import re
import secrets
import shutil
import sqlite3
import stat
import subprocess
import sys
import time
import uuid
from contextlib import ExitStack, closing, contextmanager, nullcontext
from dataclasses import dataclass
from functools import wraps
from pathlib import Path
from typing import Callable, Iterator

from starlette.exceptions import HTTPException

from .account_names import DEVICE_NAME, valid_account_name
from .web_assets import is_builtin_cover
from .runtimes import RuntimeConfigError, UnknownRuntime, public_runtimes, resolve_runtime


class CoreError(HTTPException):
    pass


SESSION_TTL = 12 * 3600
CONTROL_BYTES = re.compile(rb'[\x00-\x08\x0b\x0e-\x1f\x7f]')
INVALID_PART = re.compile(r'[<>:"\\|?*\x00-\x1f\x7f]')
PROJECT_KIND = {"robot", "turbine", "chips", "general"}
POSIX_FD = os.name == "posix" and os.open in os.supports_dir_fd
NOFOLLOW = getattr(os, "O_NOFOLLOW", 0)
NONBLOCK = getattr(os, "O_NONBLOCK", 0)
DIRECTORY = getattr(os, "O_DIRECTORY", 0)
READ_FILE = os.O_RDONLY | NOFOLLOW | NONBLOCK | getattr(os, "O_BINARY", 0)

def _utf8(value: str) -> bytes:
    try:
        return value.encode("utf-8")
    except UnicodeEncodeError:
        raise CoreError(422, "Use valid Unicode text") from None


def split_path(value: str, *, allow_root: bool = False) -> list[str]:
    if value == "" and allow_root:
        return []
    if not isinstance(value, str) or len(value) > 2048:
        raise CoreError(422, "Invalid relative path")
    parts = value.split("/")
    for part in parts:
        if (not part or part in (".", "..") or INVALID_PART.search(part)
                or part.endswith((".", " ")) or len(_utf8(part)) > 240
                or DEVICE_NAME.fullmatch(part) or part.startswith(".lc-write-")):
            raise CoreError(422, "Invalid relative path")
    return parts


def validate_label(value: str, limit: int = 64) -> str:
    if not isinstance(value, str) or not 1 <= len(value.strip()) <= limit or any(ord(c) < 32 for c in value):
        raise CoreError(422, "Invalid name")
    _utf8(value)
    return value.strip()


def _special(info: os.stat_result) -> bool:
    return stat.S_ISLNK(info.st_mode) or bool(getattr(info, "st_file_attributes", 0) & 0x400)


def _password(password: str, salt: bytes) -> bytes:
    return hashlib.scrypt(_utf8(password), salt=salt, n=32768, r=8, p=1, maxmem=96*1024*1024, dklen=32)


def _new_password(password: str) -> tuple[bytes, bytes]:
    if not isinstance(password, str) or not 10 <= len(password) <= 512:
        raise CoreError(422, "Password must contain 10 to 512 characters")
    salt = secrets.token_bytes(16)
    return salt, _password(password, salt)


def _json(value) -> str:
    try:
        text = json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
    except (TypeError, ValueError):
        raise CoreError(422, "Invalid metadata") from None
    if len(_utf8(text)) > 8192:
        raise CoreError(422, "Metadata too large")
    return text


def file_revision(info: os.stat_result) -> str:
    identity = (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)
    return 'stat-' + hashlib.sha256(repr(identity).encode('ascii')).hexdigest()


def _fingerprint(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()


def _text_payload(stream, prefix=b"", *, reject_controls=False):
    decoder = codecs.getincrementaldecoder("utf-8")()
    digest = hashlib.sha256()
    chunks = []
    size = 0
    try:
        for block in itertools.chain((prefix,), iter(lambda: stream.read(256 * 1024), b"")):
            if reject_controls and CONTROL_BYTES.search(block):
                raise CoreError(415, "Use Download for binary files")
            chunks.append(decoder.decode(block))
            digest.update(block)
            size += len(block)
        chunks.append(decoder.decode(b"", final=True))
    except UnicodeDecodeError:
        raise CoreError(415, "Use Download for binary files") from None
    return {"content": "".join(chunks), "etag": digest.hexdigest(), "size": size}


def _account_operation(method):
    """Separate lock DB lets stop/purge hooks read and write the workspace DB."""
    @wraps(method)
    def locked(service, *args, **kwargs):
        with closing(sqlite3.connect(service.private / "account-operations.sqlite3", timeout=12)) as gate:
            try:
                gate.execute("BEGIN IMMEDIATE")
            except sqlite3.OperationalError as err:
                if "locked" in str(err).lower():
                    raise CoreError(409, "Another account operation is still running; retry shortly") from err
                raise
            return method(service, *args, **kwargs)
    return locked


def _check_project_mounts(*paths: Path):
    if sys.platform.startswith("linux"):
        # ismount() alone misses bind mounts containing another project's data.
        for line in Path("/proc/self/mountinfo").read_bytes().splitlines():
            raw = os.fsdecode(line.split()[4])
            mount = Path(re.sub(r"\\([0-7]{3})", lambda match: chr(int(match[1], 8)), raw))
            if any(mount.is_relative_to(path) for path in paths):
                raise CoreError(409, "Unmount the filesystem inside the project directory before retrying deletion.")


def _unlock_staged_directories(path: Path):
    # O_PATH pins an unreadable Linux directory without following a link. Only
    # change our own directories; a file may have a hard link in another project.
    path_only = getattr(os, "O_PATH", 0) if sys.platform.startswith("linux") else 0

    def unlock(name, parent=None):
        try:
            fd = os.open(name, path_only | DIRECTORY | NOFOLLOW, dir_fd=parent)
        except NotADirectoryError:
            return  # fwalk can list a symlink pointing at a directory.
        try:
            info = os.fstat(fd)
            if info.st_uid == os.geteuid() and info.st_mode & 0o700 != 0o700:
                mode = stat.S_IMODE(info.st_mode) | 0o700
                if path_only:
                    os.chmod(f"/proc/self/fd/{fd}", mode)
                else:
                    os.fchmod(fd, mode)
        finally:
            os.close(fd)

    unlock(path)
    for _, directories, _, parent in os.fwalk(path, follow_symlinks=False):
        for name in directories:
            unlock(name, parent)


def _purge_staged(path: Path):
    _check_project_mounts(path)
    # The API alone owns trash; Windows may still mark a project artifact read-only.
    def handle_error(operation, raw, exc):
        item = Path(raw)
        if (os.name != "nt" or not isinstance(exc[1], PermissionError) or
                operation not in (os.unlink,os.remove,os.rmdir) or _special(item.lstat()) or
                not item.resolve().is_relative_to(path.resolve())):
            raise exc[1]
        item.chmod(stat.S_IREAD | stat.S_IWRITE)
        operation(raw)
    try:
        shutil.rmtree(path,onerror=handle_error)
    except PermissionError:
        if not POSIX_FD:
            raise
        _check_project_mounts(path)
        _unlock_staged_directories(path)
        shutil.rmtree(path)


@contextmanager
def _folder(root: Path | _At | _Drive, parts: list[str]):
    """On Linux hold each parent fd while opening its child with O_NOFOLLOW."""
    if isinstance(root, _Drive):
        with root.open(parts[0]) as home, _folder(home, parts[1:]) as folder:
            yield folder
        return
    path = root.path if isinstance(root, _At) else root
    fd = None
    try:
        if POSIX_FD:
            fd = os.dup(root.fd) if isinstance(root, _At) else os.open(root, os.O_RDONLY | DIRECTORY | NOFOLLOW)
        elif _special(path.lstat()) or not path.is_dir():
            raise CoreError(403, "Folder unavailable")
        for part in parts:
            path = path / part
            if POSIX_FD:
                child = os.open(part, os.O_RDONLY | DIRECTORY | NOFOLLOW, dir_fd=fd)
                os.close(fd)
                fd = child
            elif _special(path.lstat()) or not path.is_dir():
                raise CoreError(403, "Folder unavailable")
        yield _At(path, fd)
    except FileNotFoundError:
        raise CoreError(404, "File or folder not found") from None
    except FileExistsError:
        raise CoreError(409, "Name already exists") from None
    except (NotADirectoryError, IsADirectoryError, PermissionError):
        raise CoreError(403, "File or folder unavailable") from None
    except OSError as error:
        import errno
        if error.errno in (errno.ELOOP, errno.ENOTDIR):
            raise CoreError(403, "Links are not accessible") from None
        if error.errno in (errno.ENOSPC, getattr(errno, "EDQUOT", errno.ENOSPC)):
            raise CoreError(507, "Insufficient storage") from None
        raise
    finally:
        if fd is not None:
            os.close(fd)


class _At:
    def __init__(self, path: Path, fd: int | None):
        self.path, self.fd = path, fd

    def arg(self, name: str):
        return name if self.fd is not None else self.path / name

    def stat(self, name: str):
        return os.stat(self.arg(name), dir_fd=self.fd, follow_symlinks=False)

    def exists(self, name: str) -> bool:
        try:
            self.stat(name)
            return True
        except FileNotFoundError:
            return False

    def open_read(self, name: str):
        if self.fd is None and _special(self.stat(name)):
            raise CoreError(403, "Links are not accessible")
        fd = os.open(self.arg(name), READ_FILE, dir_fd=self.fd)
        try:
            info = os.fstat(fd)
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or _special(info):
                raise CoreError(403, "Only regular project files are accessible")
            return os.fdopen(fd, "rb")
        except BaseException:
            os.close(fd)
            raise

    def fingerprint(self, name: str) -> str:
        with self.open_read(name) as stream:
            digest = hashlib.sha256()
            for block in iter(lambda: stream.read(256 * 1024), b""):
                digest.update(block)
            return digest.hexdigest()

    def names(self) -> list[str]:
        return os.listdir(self.fd if self.fd is not None else self.path)

    def write(self, name: str, raw: bytes, *, create: bool, shared_gid: bool):
        temporary = ".lc-write-" + secrets.token_hex(16)
        temp_arg, dest_arg = self.arg(temporary), self.arg(name)
        descriptor = os.open(temp_arg, os.O_CREAT | os.O_EXCL | os.O_WRONLY |
                             getattr(os, "O_BINARY", 0), 0o600, dir_fd=self.fd)
        try:
            with os.fdopen(descriptor, "wb") as out:
                if os.name == "posix":
                    os.fchmod(out.fileno(), 0o660 if shared_gid else 0o600)
                out.write(raw)
                out.flush()
                os.fsync(out.fileno())
            if create:
                # An atomic link avoids clobbering a file created by another writer.
                os.link(temp_arg, dest_arg, src_dir_fd=self.fd, dst_dir_fd=self.fd)
            else:
                os.replace(temp_arg, dest_arg, src_dir_fd=self.fd, dst_dir_fd=self.fd)
        finally:
            try:
                os.unlink(temp_arg, dir_fd=self.fd)
            except FileNotFoundError:
                pass
        if self.fd is not None:
            os.fsync(self.fd)


_SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
 id TEXT PRIMARY KEY, label TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('owner','admin','member')),
 enabled INTEGER NOT NULL DEFAULT 1, salt BLOB NOT NULL, verifier BLOB NOT NULL,
 cleanup_pending INTEGER NOT NULL DEFAULT 0, deleting INTEGER NOT NULL DEFAULT 0, must_change_password INTEGER NOT NULL DEFAULT 0,
 created REAL NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS one_owner ON users(role) WHERE role='owner';
CREATE TABLE IF NOT EXISTS personal_binding (
 slot INTEGER PRIMARY KEY CHECK(slot=1), user_id TEXT NOT NULL, created REAL NOT NULL, root TEXT
);
CREATE TABLE IF NOT EXISTS sessions (
 key_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_owner ON sessions(user_id);
CREATE TABLE IF NOT EXISTS attempts (bucket TEXT PRIMARY KEY, since REAL NOT NULL, failures INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS projects (
 id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL,
 kind TEXT NOT NULL, gpu INTEGER, env TEXT NOT NULL, cover TEXT, created REAL NOT NULL, updated REAL NOT NULL,
 ready INTEGER NOT NULL DEFAULT 1, runtime_id TEXT NOT NULL DEFAULT 'default',
 runtime_fingerprint TEXT NOT NULL DEFAULT '', runtime_python TEXT NOT NULL DEFAULT '', preferred_device TEXT, UNIQUE(owner,name)
);
CREATE TABLE IF NOT EXISTS audit_core (
 seq INTEGER PRIMARY KEY, created REAL NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, target TEXT NOT NULL
);
"""


PERSONAL_AREAS = ("projects", "notebooks", "datasets", "models", "runs")


def _mounted_device(mount: Path) -> int:
    """Never treat the empty mount point left on the system disk as a volume."""
    info = mount.lstat()
    if (_special(info) or not os.path.ismount(mount) or
            info.st_dev == Path(mount.anchor).stat().st_dev):
        raise CoreError(503, "Data drive is not mounted")
    return info.st_dev


@dataclass(frozen=True)
class _Drive:
    key: str
    name: str
    mount: Path
    root: Path

    @contextmanager
    def open(self, member=None):
        # Pin the verified volume before mkdir. A concurrent unmount must not
        # redirect writes into an ordinary directory on the system partition.
        with ExitStack() as stack:
            try:
                device = _mounted_device(self.mount)
                _check_project_mounts(self.root)
                base = stack.enter_context(_folder(Path(self.root.anchor), list(self.root.parts[1:])))

                def verify(folder):
                    info = os.fstat(folder.fd) if folder.fd is not None else folder.path.lstat()
                    if info.st_dev != device or (POSIX_FD and (
                            info.st_uid != os.geteuid() or stat.S_IMODE(info.st_mode) & 0o777 != 0o700)):
                        raise CoreError(503, "Drive storage must be private")

                verify(base)
                if POSIX_FD and os.fstatvfs(base.fd).f_flag & os.ST_RDONLY:
                    raise CoreError(503, "Data drive is read-only")
                if member is not None:
                    try:
                        os.mkdir(base.arg(member), mode=0o700, dir_fd=base.fd)
                    except FileExistsError:
                        pass
                    base = stack.enter_context(_folder(base, [member]))
                    verify(base)
            except (OSError, CoreError):
                raise CoreError(503, "Data drive unavailable") from None
            yield base


class Core:
    def __init__(self, root: Path, *, fs_helper: str | None = None):
        self.root = Path(root).resolve()
        self.upload_limit = int(os.getenv("LABCOMPUTE_UPLOAD_LIMIT", "0"))
        if self.upload_limit < 0:
            raise RuntimeError("LABCOMPUTE_UPLOAD_LIMIT must be zero or positive")
        self.fs_helper = fs_helper if fs_helper is not None else os.environ.get("LABCOMPUTE_FS_HELPER")
        if self.fs_helper and (not sys.platform.startswith("linux") or not Path(self.fs_helper).is_absolute()):
            raise RuntimeError("LABCOMPUTE_FS_HELPER requires Linux and an absolute executable path")
        if self.fs_helper:
            helper = Path(self.fs_helper)
            if os.geteuid() == 0 or not os.access(helper, os.X_OK) or not os.access("/usr/bin/sudo", os.X_OK):
                raise RuntimeError("Start as the non-root service account with the filesystem helper and sudo installed")
            for entry in (helper, *helper.parents):
                info = entry.lstat()
                if info.st_uid != 0 or info.st_mode & 0o022 or _special(info):
                    raise RuntimeError("Filesystem helper and its parents must be root-owned and protected")
        self.before_disable: Callable[[str], None] | None = None
        self.project_deletion_guard = None
        self.after_delete_projects: Callable[[list[str]], None] | None = None
        self.validate_cover: Callable[[str, str, dict], None] | None = None
        self.validate_env: Callable[[str, str, dict], None] | None = None
        self.private = self.root / "private"
        self.homes = self.root / "users"
        self.libraries = self.root / "runtime-libs"
        self.trash = self.private / "trash"
        self.db_path = self.private / "state.sqlite3"
        for directory, mode in ((self.root, 0o711), (self.homes, 0o711), (self.libraries, 0o711),
                                (self.libraries / "shared", 0o755), (self.private, 0o700), (self.trash, 0o700)):
            directory.mkdir(mode=mode if self.fs_helper else 0o700, parents=True, exist_ok=True)
            if _special(directory.lstat()):
                raise RuntimeError("Unsupported symlink in configured storage")
            if os.name == "posix":
                directory.chmod(mode if self.fs_helper else 0o700)
        account_path = os.environ.get("LABCOMPUTE_ACCOUNT_PATH")
        self.display_homes = Path(account_path) if account_path else self.homes
        if not self.display_homes.is_absolute() or self.display_homes.resolve() != self.homes.resolve():
            raise RuntimeError("LABCOMPUTE_ACCOUNT_PATH must resolve to the configured users directory")
        with closing(self.connect()) as db:
            db.execute("PRAGMA journal_mode=WAL")
            db.executescript(_SCHEMA)
            with db:
                db.execute("BEGIN IMMEDIATE")
                if "must_change_password" not in {row[1] for row in db.execute("PRAGMA table_info(users)")}:
                    db.execute("ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0")
                project_columns = {row[1] for row in db.execute("PRAGMA table_info(projects)")}
                if "runtime_id" not in project_columns:
                    db.execute("ALTER TABLE projects ADD COLUMN runtime_id TEXT NOT NULL DEFAULT 'default'")
                if "runtime_fingerprint" not in project_columns:
                    db.execute("ALTER TABLE projects ADD COLUMN runtime_fingerprint TEXT NOT NULL DEFAULT ''")
                if "cuda_toolkit" not in project_columns:
                    db.execute("ALTER TABLE projects ADD COLUMN cuda_toolkit TEXT NOT NULL DEFAULT ''")
                if "runtime_python" not in project_columns:
                    db.execute("ALTER TABLE projects ADD COLUMN runtime_python TEXT NOT NULL DEFAULT ''")
                if "preferred_device" not in project_columns:
                    db.execute("ALTER TABLE projects ADD COLUMN preferred_device TEXT")
        if os.name == "posix":
            self.db_path.chmod(0o600)

    def connect(self) -> sqlite3.Connection:
        db = sqlite3.connect(self.db_path, timeout=12, isolation_level=None)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys=ON")
        db.execute("PRAGMA busy_timeout=12000")
        return db

    @contextmanager
    def transaction(self):
        with closing(self.connect()) as db:
            db.execute("BEGIN IMMEDIATE")
            try:
                yield db
                db.commit()
            except BaseException:
                db.rollback()
                raise

    @staticmethod
    def runtime_user(project_id: str) -> str:
        return "lc" + uuid.UUID(project_id).hex[:24]

    def _provision(self, operation: str, owner: str, project: str):
        if not self.fs_helper:
            return
        try:
            result = subprocess.run(["/usr/bin/sudo", "-n", "--", self.fs_helper, operation, owner, project],
                                    stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                    timeout=40, check=False)
        except (OSError, subprocess.TimeoutExpired):
            raise CoreError(503, "Project identity helper unavailable") from None
        if result.returncode:
            raise CoreError(503, "Project identity operation incomplete; check the host setup")

    @staticmethod
    def _audit(db, actor, action, target):
        db.execute("INSERT INTO audit_core(created,actor,action,target) VALUES(?,?,?,?)",
                   (time.time(), actor, action, target))

    @staticmethod
    def _user(db, actor: str, *, initial=False):
        row = db.execute("SELECT id,label,role,enabled,must_change_password FROM users WHERE id=? AND enabled=1", (actor,)).fetchone()
        if row is None:
            raise CoreError(401, "Sign in required")
        if row["must_change_password"] and not initial:
            raise CoreError(403, "Change your temporary password before using the workspace")
        return dict(row) | {"enabled": True, "must_change_password": bool(row["must_change_password"])}

    def user(self, actor_id: str) -> dict:
        with closing(self.connect()) as db:
            return self._user(db, actor_id)

    @staticmethod
    def _target(db, actor_id: str, target_id: str):
        actor = Core._user(db, actor_id)
        if actor["role"] not in ("owner", "admin"):
            raise CoreError(403, "Account management permission required")
        row = db.execute("SELECT id,label,role,enabled,deleting,cleanup_pending FROM users WHERE id=?", (target_id,)).fetchone()
        if not row:
            raise CoreError(404, "Account not found")
        if actor_id == target_id or row["role"] == "owner" or (actor["role"] == "admin" and row["role"] != "member"):
            raise CoreError(403, "This account is outside your management scope")
        return actor, row

    def _create_account(self, db, username, label, role, salt, verifier):
        if not valid_account_name(username):
            raise CoreError(422, "Account must start with a lowercase letter and use 2–32 letters, digits, _ or -")
        label = validate_label(label)
        if db.execute("SELECT 1 FROM users WHERE id=?", (username,)).fetchone():
            raise CoreError(409, "Account already exists")
        home = self.homes / username
        try:
            home.mkdir(mode=0o711 if self.fs_helper else 0o700)
        except FileExistsError:
            # A process may have stopped after mkdir and before its SQLite commit.
            info = home.lstat()
            if (_special(info) or not stat.S_ISDIR(info.st_mode) or
                    os.name == "posix" and info.st_uid != os.geteuid() or any(home.iterdir())):
                raise CoreError(409, "Account directory already exists") from None
        if os.name == "posix":
            home.chmod(0o711 if self.fs_helper else 0o700)
        try:
            db.execute("INSERT INTO users(id,label,role,salt,verifier,created,must_change_password) VALUES(?,?,?,?,?,?,?)",
                       (username, label, role, salt, verifier, time.time(), int(role != "owner")))
        except BaseException:
            home.rmdir()
            raise
        return {"id": username, "label": label, "role": role, "enabled": True, "must_change_password": role != "owner"}

    @_account_operation
    def bootstrap_owner(self, username: str, password: str, label: str | None = None) -> dict:
        salt, verifier = _new_password(password)
        with self.transaction() as db:
            if db.execute("SELECT 1 FROM users WHERE role='owner'").fetchone():
                raise CoreError(409, "Workspace owner already exists")
            return self._create_account(db, username, label or username, "owner", salt, verifier)

    def list_accounts(self, actor_id: str) -> list[dict]:
        with closing(self.connect()) as db:
            db.execute("BEGIN")
            role = self._user(db, actor_id)["role"]
            if role not in ("owner", "admin"):
                raise CoreError(403, "Account management permission required")
            accounts = []
            for row in db.execute("SELECT id,label,role,enabled,cleanup_pending,deleting,must_change_password,created "
                                  "FROM users ORDER BY id"):
                item = {k: row[k] for k in ("id", "label", "role", "cleanup_pending", "deleting")}
                item["enabled"] = bool(row["enabled"])
                if role == "owner":
                    item["transfer_revision"] = self._transfer_revision(row)
                accounts.append(item)
            return accounts

    @staticmethod
    def _transfer_revision(row):
        # Bind confirmation to the selected account, even if a deleted username is reused.
        if (not row or row["role"] not in ("member", "admin") or not row["enabled"]
                or row["deleting"] or row["cleanup_pending"] or row["must_change_password"]):
            return None
        return _fingerprint(_utf8(_json([row["id"], row["created"], row["label"], row["role"]])))

    @_account_operation
    def transfer_ownership(self, token, target, revision, confirm, current_password):
        # Keep session, password and recipient checks inside the same write transaction
        # as both role changes. No other connection can observe an ownerless workspace.
        with self.transaction() as db:
            owner = self._session(db, token)
            if owner["role"] != "owner" or owner["must_change_password"]:
                raise CoreError(403, "Only the workspace owner can transfer ownership")
            if target != confirm:
                raise CoreError(422, "Confirm the new owner's username")
            recipient = db.execute("SELECT id,label,role,enabled,cleanup_pending,deleting,must_change_password,created "
                                   "FROM users WHERE id=?", (target,)).fetchone()
            if not revision or self._transfer_revision(recipient) != revision:
                raise CoreError(409, "Recipient unavailable or changed. Refresh accounts and try again.")
            actor_id = owner["id"]
            bucket = _fingerprint(_utf8("ownership/" + actor_id))
            now = time.time()
            db.execute("DELETE FROM attempts WHERE bucket=? AND since<=?", (bucket, now - 300))
            attempt = db.execute("SELECT failures FROM attempts WHERE bucket=?", (bucket,)).fetchone()
            if attempt and attempt[0] >= 5:
                raise CoreError(429, "Too many transfer attempts. Wait five minutes.")
            salt, verifier = db.execute("SELECT salt,verifier FROM users WHERE id=?", (actor_id,)).fetchone()
            if hmac.compare_digest(_password(current_password, salt), verifier):
                # The externally managed personal Jupyter directory belongs to an
                # account instance. It must never travel with an application role.
                db.execute("INSERT OR IGNORE INTO personal_binding(slot,user_id,created,root) "
                           "SELECT 1,id,created,? FROM users WHERE id=?",
                           (os.getenv("LABCOMPUTE_PERSONAL_ROOT", ""), actor_id))
                db.execute("UPDATE users SET role='admin' WHERE id=?", (actor_id,))
                db.execute("UPDATE users SET role='owner' WHERE id=?", (target,))
                db.execute("DELETE FROM sessions WHERE user_id IN (?,?)", (actor_id, target))
                db.execute("DELETE FROM attempts WHERE bucket=?", (bucket,))
                self._audit(db, actor_id, "account.transfer", target)
                return
            db.execute("INSERT INTO attempts VALUES(?,?,1) ON CONFLICT(bucket) DO UPDATE SET failures=failures+1",
                       (bucket, now))
            self._audit(db, actor_id, "account.transfer.failed", target)
        # Commit the failed attempt before reporting it.
        raise CoreError(403, "Current password is incorrect")

    def personal_access(self, actor_id, db=None):
        if db is None:
            with closing(self.connect()) as conn:
                return self.personal_access(actor_id, conn)
        row = db.execute("SELECT b.root FROM users u LEFT JOIN personal_binding b ON b.slot=1 "
                         "WHERE u.id=? AND u.enabled=1 AND u.role='owner' AND u.must_change_password=0 "
                         "AND (b.slot IS NULL OR (u.id=b.user_id AND u.created=b.created))", (actor_id,)).fetchone()
        return bool(row and (row["root"] is None or row["root"] == os.getenv("LABCOMPUTE_PERSONAL_ROOT", "")))

    @classmethod
    def bind_personal_owner(cls, workspace, username):
        """Offline maintenance only. Never exposed through an HTTP route."""
        configured = os.getenv("LABCOMPUTE_PERSONAL_ROOT", "")
        root = Path(configured)
        if not root.is_absolute() or root == Path(root.anchor) or not root.is_dir() or root.resolve() != root:
            raise CoreError(422, "Set LABCOMPUTE_PERSONAL_ROOT to the verified, absolute personal folder")
        # Avoid normal server initialization, which also provisions storage permissions.
        from .backup import workspace_lock
        database = workspace / "private" / "state.sqlite3"
        if not database.is_file() or database.resolve() != database:
            raise CoreError(422, "Select an existing workspace")
        with workspace_lock(workspace, maintenance=True), closing(sqlite3.connect(
                database.as_uri() + "?mode=rw", uri=True)) as db, db:
            db.row_factory = sqlite3.Row
            db.execute("BEGIN IMMEDIATE")
            if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='personal_binding'").fetchone():
                raise CoreError(409, "Upgrade the workspace before binding personal storage")
            if cls._user(db, username)["role"] != "owner":
                raise CoreError(403, "Specify the current workspace owner")
            db.execute("INSERT OR REPLACE INTO personal_binding(slot,user_id,created,root) "
                       "SELECT 1,id,created,? FROM users WHERE id=?", (configured, username))
            cls._audit(db, "host", "personal.bind", username)

    @_account_operation
    def create_account(self, actor_id, username, label, password):
        if self.user(actor_id)["role"] not in ("admin", "owner"):
            raise CoreError(403, "Account management permission required")
        salt, verifier = _new_password(password)
        with self.transaction() as db:
            if self._user(db, actor_id)["role"] not in ("admin", "owner"):
                raise CoreError(403, "Account management permission required")
            user = self._create_account(db, username, label, "member", salt, verifier)
            self._audit(db, actor_id, "account.create", username)
            return user

    def login(self, username: str, password: str, peer: str = "") -> tuple[str, dict]:
        if len(username) > 64 or len(password) > 512:
            raise CoreError(401, "Invalid credentials")
        now = time.time()
        buckets = [_fingerprint(_utf8("user/" + username)), _fingerprint(_utf8("peer/" + peer))]
        limits = [12, 60]
        with self.transaction() as db:
            db.execute("DELETE FROM attempts WHERE since<=?", (now - 300,))
            for bucket, limit in zip(buckets, limits):
                row = db.execute("SELECT failures FROM attempts WHERE bucket=?", (bucket,)).fetchone()
                if row and row[0] >= limit:
                    raise CoreError(429, "Too many login attempts. Try again later.")
                db.execute("INSERT INTO attempts VALUES(?,?,1) ON CONFLICT(bucket) DO UPDATE SET failures=failures+1",
                           (bucket, now))
            row = db.execute("SELECT salt,verifier,enabled FROM users WHERE id=?", (username,)).fetchone()
        salt = row["salt"] if row else b"labcompute-login"
        proof = _password(password, salt)
        if not row or not hmac.compare_digest(proof, row["verifier"]) or not row["enabled"]:
            raise CoreError(401, "Invalid credentials")
        token = secrets.token_urlsafe(40)
        with self.transaction() as db:
            # Recheck the verifier so deletion/re-creation during hashing cannot authenticate the replacement.
            live = db.execute("SELECT verifier FROM users WHERE id=? AND enabled=1", (username,)).fetchone()
            if not live or not hmac.compare_digest(live[0], proof):
                raise CoreError(401, "Invalid credentials")
            db.execute("DELETE FROM attempts WHERE bucket=?", (buckets[0],))
            db.execute("UPDATE attempts SET failures=MAX(failures-1,0) WHERE bucket=?", (buckets[1],))
            db.execute("DELETE FROM sessions WHERE expires<=?", (now,))
            db.execute("INSERT INTO sessions VALUES(?,?,?)", (_fingerprint(token.encode()), username, now + SESSION_TTL))
            return token, self._session_user(db, username)

    def _session_user(self, db, username):
        user = self._user(db, username, initial=True)
        return user | {"directory": str(self.display_homes / user["id"])}

    def _session(self, db, token: str | None) -> dict:
        if not token or len(token) > 200:
            raise CoreError(401, "Sign in required")
        row = db.execute("SELECT user_id FROM sessions WHERE key_hash=? AND expires>?",
                         (_fingerprint(token.encode()), time.time())).fetchone()
        if not row:
            raise CoreError(401, "Sign in required")
        return self._session_user(db, row[0])

    def session(self, token: str | None) -> dict:
        with closing(self.connect()) as db:
            db.execute("BEGIN")
            return self._session(db, token)

    def logout(self, token: str | None):
        if token and len(token) < 201:
            with closing(self.connect()) as db:
                db.execute("DELETE FROM sessions WHERE key_hash=?", (_fingerprint(token.encode()),))

    @_account_operation
    def update_account(self, actor_id, target, *, enabled=None, role=None):
        if (enabled is None) == (role is None):
            raise CoreError(422, "Change exactly one account setting at a time")
        with self.transaction() as db:
            actor, row = self._target(db, actor_id, target)
            if role is not None:
                if actor["role"] != "owner" or role not in ("admin", "member"):
                    raise CoreError(403, "Only the workspace owner can assign administrators")
                if row["deleting"] or row["cleanup_pending"]:
                    raise CoreError(409, "Account cleanup is pending")
                db.execute("UPDATE users SET role=? WHERE id=?", (role, target))
            elif enabled:
                if row["deleting"] or row["cleanup_pending"]:
                    raise CoreError(409, "Account cleanup is pending")
                db.execute("UPDATE users SET enabled=1 WHERE id=?", (target,))
            else:
                db.execute("UPDATE users SET enabled=0,cleanup_pending=1 WHERE id=?", (target,))
            db.execute("DELETE FROM sessions WHERE user_id=?", (target,))
            self._audit(db, actor_id, "account.role" if role is not None else "account.enable" if enabled else "account.disable", target)
        if enabled is False:
            self._reclaim_workloads(target)
            with self.transaction() as db:
                db.execute("UPDATE users SET cleanup_pending=0 WHERE id=? AND deleting=0", (target,))
        with closing(self.connect()) as db:
            result = db.execute("SELECT id,label,role,enabled FROM users WHERE id=?", (target,)).fetchone()
            if not result:
                raise CoreError(404, "Account not found")
            return dict(result) | {"enabled": bool(result["enabled"])}

    def _reclaim_workloads(self, owner):
        if self.before_disable:
            try:
                self.before_disable(owner)
            except Exception as error:
                raise CoreError(503, "Account suspended; workload cleanup requires retry") from error

    @_account_operation
    def delete_account(self, actor_id, target, confirm):
        if target != confirm:
            raise CoreError(422, "Enter the account name to confirm deletion")
        with self.transaction() as db:
            self._target(db, actor_id, target)
            db.execute("UPDATE users SET enabled=0,cleanup_pending=1,deleting=1 WHERE id=?", (target,))
            db.execute("DELETE FROM sessions WHERE user_id=?", (target,))
        self._reclaim_workloads(target)
        if self.after_delete_projects:
            with closing(self.connect()) as db:
                project_ids = [row[0] for row in db.execute("SELECT id FROM projects WHERE owner=?", (target,))]
            try:
                self.after_delete_projects(project_ids)
            except Exception as error:
                raise CoreError(503, "Account suspended; project cleanup requires retry") from error
        with self.transaction() as db:
            self._target(db, actor_id, target)
            projects = [r[0] for r in db.execute("SELECT id FROM projects WHERE owner=?", (target,))]
            # Every staged path is deterministic so an interrupted cleanup can resume.
            paths = [(self.homes / target, self.trash / ("account-" + target))]
            for project in projects:
                self._provision("release", target, project)
                # A prior single-project deletion may already have staged its files.
                staged_project = self.trash / ("project-" + project)
                if staged_project.exists():
                    _purge_staged(staged_project)
                paths.append((self.libraries / project, self.trash / ("env-" + project)))
            for source, staged in paths:
                if source.exists():
                    if staged.exists():
                        raise CoreError(409, "Previous directory cleanup requires attention")
                    os.replace(source, staged)
                if staged.exists():
                    _purge_staged(staged)
            db.execute("DELETE FROM users WHERE id=?", (target,))
            self._audit(db, actor_id, "account.delete", target)

    @staticmethod
    def _validate_project_props(name, kind, gpu, env, cover, preferred_device):
        name = validate_label(name, 64)
        if kind not in PROJECT_KIND or gpu is not None and (type(gpu) is not int or not 0 <= gpu < 4096):
            raise CoreError(422, "Invalid project type or preferred GPU")
        if preferred_device is not None and (gpu is not None or not isinstance(preferred_device,str)
                or not re.fullmatch(r"cpu|auto|GPU-[A-Za-z0-9-]{1,64}",preferred_device)):
            raise CoreError(422,"Choose CPU, automatic GPU allocation or a single GPU UUID")
        if not isinstance(env, dict) or len(env) > 80:
            raise CoreError(422, "Invalid environment selection")
        for package, version in env.items():
            if (not isinstance(package, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,119}", package)
                    or not isinstance(version, str) or not re.fullmatch(r"[0-9A-Za-z][0-9A-Za-z.!+_-]{0,99}", version)):
                raise CoreError(422, "Invalid package name or version")
        if cover is not None and not isinstance(cover, dict):
            raise CoreError(422, "Invalid project cover")
        return name, kind, gpu, _json(env), _json(cover) if cover is not None else None, preferred_device

    def _validate_assets(self, owner, project, env, cover):
        if cover is not None:
            if self.validate_cover:
                self.validate_cover(owner, project, cover)
            elif not is_builtin_cover(cover):
                raise CoreError(422, "Invalid project cover")
        if self.validate_env:
            self.validate_env(owner, project, env)

    def _as_project(self, row):
        return {"id": row["id"], "owner": row["owner"], "name": row["name"], "kind": row["kind"],
                "runtime_id": row["runtime_id"], "runtime_fingerprint": row["runtime_fingerprint"], "runtime_python": row["runtime_python"], "cuda_toolkit":row["cuda_toolkit"],
                "gpu": row["gpu"], "env": json.loads(row["env"]), "cover": json.loads(row["cover"]) if row["cover"] else None,
                "preferred_device": row["preferred_device"] or ("legacy" if row["gpu"] is not None else "cpu"),
                "created": row["created"], "updated": row["updated"], "deleting": row["ready"] == -1,
                "path": str(self.homes / row["owner"] / row["id"]),
                "display_path": str(self.display_homes / row["owner"] / row["id"]),
                "runtime_user": self.runtime_user(row["id"]) if self.fs_helper else None}

    def _project(self, db, actor, project_id, *, include_deleting=False):
        self._user(db, actor)
        row = db.execute("SELECT * FROM projects WHERE owner=? AND id=? AND ready IN (1,?)",
                         (actor, project_id, -1 if include_deleting else 1)).fetchone()
        if not row:
            raise CoreError(404, "Project not found")
        return self._as_project(row)

    def project(self, actor_id: str, project_id: str) -> dict:
        with closing(self.connect()) as db:
            return self._project(db, actor_id, project_id)

    def project_view(self, actor_id, project_id):
        with closing(self.connect()) as db:
            project = self._project(db, actor_id, project_id, include_deleting=True)
        try:
            runtime = resolve_runtime(project["runtime_id"], production=True if self.fs_helper else None)
        except UnknownRuntime:
            status = "missing"
        except RuntimeConfigError:
            status = "unavailable"
        else:
            pinned = project["runtime_fingerprint"]
            status = "changed" if pinned and pinned != runtime["fingerprint"] else "ok"
            if status == "ok":
                # Legacy projects lack a stored version. Only show today's version after matching the binding.
                project["runtime_python"] = runtime["python"]
                project["runtime_label"] = runtime["label"]
        return project | {"runtime_status": status}

    def project_dir(self, actor_id: str, project_id: str) -> Path:
        info = self.project(actor_id, project_id)
        with _folder(self.homes, [actor_id, info["id"]]) as folder:
            return folder.path

    def projects(self, actor_id):
        with closing(self.connect()) as db:
            self._user(db, actor_id)
            rows = db.execute("SELECT * FROM projects WHERE owner=? AND ready IN (1,-1) ORDER BY name,id", (actor_id,))
            return [self._as_project(row) for row in rows]

    @_account_operation
    def delete_project(self, actor_id, project_id, confirm):
        def confirmed(db):
            project = self._project(db, actor_id, project_id, include_deleting=True)
            if project["name"] != confirm:
                raise CoreError(422, "Enter the project name to confirm deletion.")
            return project

        with closing(self.connect()) as db:
            project = confirmed(db)
        if not project["deleting"]:
            guard = self.project_deletion_guard
            with guard(actor_id, project_id) if guard else nullcontext():
                _check_project_mounts(self.homes / actor_id / project_id, self.libraries / project_id)
                with self.transaction() as db:
                    confirmed(db)  # A rename may have completed during workload checks.
                    db.execute("UPDATE projects SET ready=-1 WHERE id=?", (project_id,))

        # Keep the durable marker until every cleanup has succeeded. All paths and
        # service calls are repeatable after an interrupted request or restart.
        try:
            if self.after_delete_projects:
                self.after_delete_projects([project_id])
            self._provision("release", actor_id, project_id)
            directories = ((self.homes, [actor_id], "project-"), (self.libraries, [], "env-"))
            for root, parents, prefix in directories:
                staged = self.trash / (prefix + project_id)
                with _folder(root, parents) as parent:
                    if parent.exists(project_id):
                        if _special(parent.stat(project_id)) or staged.exists():
                            raise OSError("Unexpected project directory")
                        os.replace(parent.arg(project_id), staged, src_dir_fd=parent.fd)
                if staged.exists():
                    _purge_staged(staged)
            with self.transaction() as db:
                db.execute("DELETE FROM projects WHERE id=? AND owner=? AND ready=-1", (project_id, actor_id))
                self._audit(db, actor_id, "project.delete", project_id)
        except Exception as error:
            raise CoreError(503, "Project cleanup is pending. Retry deletion.") from error

    def runtimes(self, actor_id):
        self.user(actor_id)
        try:
            return public_runtimes(production=True if self.fs_helper else None)
        except RuntimeConfigError as error:
            raise CoreError(503, str(error)) from error

    def create_project(self, actor_id, *, name, kind="general", gpu=None, env=None, cover=None, runtime_id="default",preferred_device=None,cuda_toolkit=""):
        from .gpu_software import checked_toolkit
        checked_toolkit(cuda_toolkit)
        env = {} if env is None else env
        values = self._validate_project_props(name, kind, gpu, env, cover, preferred_device)
        with self.transaction() as db:
            self._user(db, actor_id)
            pending = db.execute("SELECT id,ready,runtime_id,runtime_fingerprint FROM projects WHERE owner=? AND name=?",
                                 (actor_id, values[0])).fetchone()
            if pending and pending["ready"]:
                raise CoreError(409, "Project name already exists")
            try:
                interpreter = resolve_runtime(runtime_id, production=True if self.fs_helper else None)
            except UnknownRuntime as error:
                raise CoreError(422, str(error)) from error
            except RuntimeConfigError as error:
                raise CoreError(503, str(error)) from error
            # An unconfigured legacy default must still work when Slurm is enabled later.
            fingerprint = interpreter["fingerprint"] if interpreter["image"] or runtime_id != "default" else ""
            selected_python = interpreter["python"] if fingerprint else ""
            if pending and (pending["runtime_id"] != runtime_id or pending["runtime_fingerprint"] not in ("", fingerprint)):
                raise CoreError(409, "Retry provisioning with the original interpreter profile")
            project_id = pending["id"] if pending else str(uuid.uuid4())
            self._validate_assets(actor_id, project_id, env, cover)
            if not pending:
                now = time.time()
                db.execute("INSERT INTO projects(id,owner,name,kind,gpu,env,cover,preferred_device,created,updated,ready,runtime_id,runtime_fingerprint,runtime_python) "
                           "VALUES(?,?,?,?,?,?,?,?,?,?,0,?,?,?)", (project_id, actor_id, *values, now, now, runtime_id, fingerprint, selected_python))
        # Reserve a stable id first. A failed helper operation can be retried with the same project name.
        with self.transaction() as db:
            self._user(db, actor_id)
            row = db.execute("SELECT ready FROM projects WHERE id=? AND owner=?", (project_id, actor_id)).fetchone()
            if not row:
                raise CoreError(409, "Project provisioning was interrupted")
            if row["ready"]:
                return self._project(db, actor_id, project_id)
            for directory in (self.homes / actor_id / project_id, self.libraries / project_id):
                directory.mkdir(mode=0o700, exist_ok=True)
                if _special(directory.lstat()) or not directory.is_dir():
                    raise CoreError(403, "Invalid project directory")
            self._provision("create", actor_id, project_id)
            db.execute("UPDATE projects SET name=?,kind=?,gpu=?,env=?,cover=?,preferred_device=?,cuda_toolkit=?,ready=1 WHERE id=?", (*values, cuda_toolkit, project_id))
            self._audit(db, actor_id, "project.create", project_id)
            return self._project(db, actor_id, project_id)

    def update_project(self, actor_id, project_id, changes):
        if set(changes) - {"name", "kind", "gpu", "env", "cover","preferred_device","cuda_toolkit"}:
            raise CoreError(422, "Unsupported project change")
        with self.transaction() as db:
            old = self._project(db, actor_id, project_id)
            if "cuda_toolkit" in changes:
                from .gpu_software import checked_toolkit
                checked_toolkit(changes["cuda_toolkit"])
            props = old | changes
            if "preferred_device" in changes:
                if changes["preferred_device"] is None:
                    raise CoreError(422,"Choose a preferred device")
                props["gpu"]=changes.get("gpu")
            elif "gpu" in changes or old["preferred_device"]=="legacy":
                props["preferred_device"]=None
            values = self._validate_project_props(*(props[k] for k in ("name", "kind", "gpu", "env", "cover","preferred_device")))
            self._validate_assets(actor_id, project_id, props["env"], props["cover"])
            try:
                db.execute("UPDATE projects SET name=?,kind=?,gpu=?,env=?,cover=?,preferred_device=?,cuda_toolkit=?,updated=? WHERE id=?",
                           (*values, props['cuda_toolkit'] or '', time.time(), project_id))
            except sqlite3.IntegrityError:
                raise CoreError(409, "Project name already exists") from None
            return self._project(db, actor_id, project_id)

    def drive_config(self) -> dict[str, _Drive]:
        raw = os.getenv("LABCOMPUTE_DRIVES_JSON")
        if not raw:
            return {}
        try:
            items = json.loads(raw)
        except (ValueError, RecursionError):
            raise CoreError(503, "Invalid data drive configuration") from None
        if not isinstance(items, list):
            raise CoreError(503, "Expected a list of data drives")
        reserved = [self.root, self.display_homes]
        personal = Path(os.getenv("LABCOMPUTE_PERSONAL_ROOT", ""))
        if personal.is_absolute():
            reserved.extend(personal / area for area in PERSONAL_AREAS)
        drives = {}
        for item in items:
            if (not isinstance(item, dict) or
                    not all(isinstance(item.get(field), str) for field in ("id", "name", "mount", "root"))):
                raise CoreError(503, "Invalid data drive configuration")
            key, name = item["id"], item["name"].strip()
            mount, root = Path(item["mount"]), Path(item["root"])
            if (not re.fullmatch("[a-z][a-z0-9_-]{0,31}", key) or key in drives or
                    not name or len(name) > 64 or not name.isprintable() or
                    not mount.is_absolute() or mount == Path(mount.anchor) or mount not in root.parents or
                    ".." in root.parts or any(c in str(root) for c in ("\0", "\n", "\r", "$", "%")) or
                    any(root.is_relative_to(p) or p.is_relative_to(root) for p in reserved)):
                raise CoreError(503, "Invalid or overlapping data drive")
            reserved.append(root)
            drives[key] = _Drive(key, name, mount, root)
        return drives

    def _drive_member(self, db, actor_id):
        self._user(db, actor_id)
        # Match the account-instance binding used for personal Jupyter storage.
        # Renaming the display label or resetting the password preserves files.
        created, = db.execute("SELECT created FROM users WHERE id=?", (actor_id,)).fetchone()
        return actor_id + "-" + _fingerprint(_utf8(_json([actor_id, created])))[:32]

    def _online_drives(self, actor_id, *, prepare):
        with closing(self.connect()) as db:
            db.execute("BEGIN")
            member = self._drive_member(db, actor_id)
        for drive in self.drive_config().values():
            try:
                with drive.open(member if prepare else None) as folder:
                    usage = shutil.disk_usage(folder.fd if folder.fd is not None else folder.path)
            except (CoreError, OSError):
                # A disconnected volume must not block other volumes or projects.
                continue
            yield drive, drive.root / member, usage

    def file_drives(self, actor_id, *, notebooks=False):
        return [{"id": "drive:" + d.key, "name": d.name, "mount": str(d.mount),
                 "display_path": str(path), "runtime_path": "/drives/" + d.key if notebooks else "",
                 "total": usage.total, "used": usage.used, "free": usage.free}
                for d, path, usage in self._online_drives(actor_id, prepare=False)]

    def member_drive_paths(self, actor_id) -> dict[str, Path]:
        return {d.key: path for d, path, _ in self._online_drives(actor_id, prepare=True)}

    def _file_area(self, actor_id, project_id, db=None):
        """Resolve file operations separately from compute/project identities."""
        if db is None:
            with closing(self.connect()) as conn:
                conn.execute("BEGIN")
                return self._file_area(actor_id, project_id, conn)
        if project_id.startswith("drive:"):
            member = self._drive_member(db, actor_id)
            drive = self.drive_config().get(project_id[len("drive:"):])
            if drive is None:
                raise CoreError(404, "Unknown data drive")
            return drive, [member], False
        if project_id.startswith("personal:"):
            area = project_id[len("personal:"):]
            if not self.personal_access(actor_id, db):
                raise CoreError(403, "Owner access required")
            root = Path(os.getenv("LABCOMPUTE_PERSONAL_ROOT", ""))
            if (os.getenv("LABCOMPUTE_PERSONAL_FILES") != "1" or not root.is_absolute()
                    or root == Path(root.anchor) or area not in PERSONAL_AREAS):
                raise CoreError(404, "Personal folder unavailable")
            return root, [area], False
        self._project(db, actor_id, project_id)
        return self.homes, [actor_id, project_id], bool(self.fs_helper)

    def change_entry(self, actor_id, project_id, path, revision, new_name=None):
        """Same-folder rename without replacement, or removal of an empty directory."""
        parts = split_path(path)
        if new_name is not None and len(split_path(new_name)) != 1:
            raise CoreError(422, "Invalid file name")
        with self.transaction() as db:
            root, prefix, _ = self._file_area(actor_id, project_id, db)
            with _folder(root, [*prefix, *parts[:-1]]) as parent:
                name = parts[-1]
                info = parent.stat(name)
                directory = stat.S_ISDIR(info.st_mode)
                if _special(info) or not (directory or (stat.S_ISREG(info.st_mode) and info.st_nlink == 1)):
                    raise CoreError(403, "File or folder unavailable")
                if file_revision(info) != revision:
                    raise CoreError(409, "Entry changed; refresh before continuing")
                if new_name is None:
                    if not directory:
                        raise CoreError(422, "Expected a folder")
                    try:
                        os.rmdir(parent.arg(name), dir_fd=parent.fd)
                    except OSError as exc:
                        import errno
                        if exc.errno in (errno.ENOTEMPTY, errno.EEXIST):
                            raise CoreError(409, "Folder is not empty") from None
                        raise
                elif os.name == 'nt':
                    os.rename(parent.arg(name), parent.arg(new_name))
                elif parent.fd is not None and sys.platform == 'linux':
                    import ctypes
                    rename = getattr(ctypes.CDLL(None, use_errno=True), 'renameat2', None)
                    if rename is None:
                        raise CoreError(501, "Safe rename unavailable")
                    if rename(parent.fd, os.fsencode(name), parent.fd, os.fsencode(new_name), 1):
                        err = ctypes.get_errno()
                        raise OSError(err, os.strerror(err))
                else:
                    raise CoreError(501, "Safe rename unavailable")

    def list_files(self, actor_id, project_id, path=""):
        parts = split_path(path, allow_root=True)
        root, prefix, _ = self._file_area(actor_id, project_id)
        entries = []
        with _folder(root, [*prefix, *parts]) as folder:
            for name in folder.names():
                try:
                    split_path(name)
                    info = folder.stat(name)
                except (CoreError, UnicodeError, FileNotFoundError):
                    continue
                if _special(info):
                    continue
                if stat.S_ISDIR(info.st_mode):
                    kind = "folder"
                elif stat.S_ISREG(info.st_mode) and info.st_nlink == 1:
                    kind = "file"
                else:
                    continue
                entries.append({"name": name, "kind": kind, "size": info.st_size if kind == "file" else None,
                                "mtime": info.st_mtime, "revision": file_revision(info)})
        return {"path": path, "entries": sorted(entries, key=lambda e: (e["kind"] == "file", e["name"].casefold()))}

    def mkdir(self, actor_id, project_id, path):
        parts = split_path(path)
        with self.transaction() as db:
            root, prefix, shared = self._file_area(actor_id, project_id, db)
            with _folder(root, [*prefix, *parts[:-1]]) as parent:
                # Linux inherits the project GID and setgid bit during mkdir. A subsequent
                # chmod by the portal (which is outside the project group) would clear setgid.
                os.mkdir(parent.arg(parts[-1]), mode=0o2770 if shared else 0o700, dir_fd=parent.fd)
        return {"path": path, "kind": "folder"}

    def open_download(self, actor_id, project_id, path):
        parts = split_path(path)
        root, prefix, _ = self._file_area(actor_id, project_id)
        with _folder(root, [*prefix, *parts[:-1]]) as parent:
            return parent.open_read(parts[-1])

    def read_file(self, actor_id, project_id, path):
        with self.open_download(actor_id, project_id, path) as stream:
            return {"path": path, **_text_payload(stream)}

    def write_file(self, actor_id, project_id, path, content, etag=None, new_path=None):
        parts, dest = split_path(path), split_path(new_path or path)
        if parts[:-1] != dest[:-1]:
            raise CoreError(422, "Rename within the current folder")
        if not isinstance(content, str):
            raise CoreError(422, "UTF-8 text required")
        raw = _utf8(content)
        with self.transaction() as db:
            root, prefix, shared = self._file_area(actor_id, project_id, db)
            with _folder(root, [*prefix, *parts[:-1]]) as parent:
                name, final = parts[-1], dest[-1]
                exists = parent.exists(name)
                if etag is None and exists:
                    raise CoreError(409, "File already exists")
                if etag is not None and (not exists or parent.fingerprint(name) != etag):
                    raise CoreError(409, "File was changed; reopen before saving")
                if final != name and parent.exists(final):
                    raise CoreError(409, "Destination already exists")
                parent.write(final, raw, create=not exists or final != name, shared_gid=shared)
                if final != name and exists:
                    os.unlink(parent.arg(name), dir_fd=parent.fd)
        return {"path": new_path or path, "etag": _fingerprint(raw), "size": len(raw)}

    @contextmanager
    def upload_target(self, actor_id, project_id, path):
        parts = split_path(path)
        root, prefix, shared = self._file_area(actor_id, project_id)
        with _folder(root, [*prefix, *parts[:-1]]) as parent:
            name, temporary = parts[-1], ".lc-write-" + secrets.token_hex(16)
            if parent.exists(name):
                raise CoreError(409, "File already exists")
            tmp = parent.arg(temporary)
            fd = os.open(tmp, os.O_CREAT | os.O_EXCL | os.O_WRONLY | getattr(os, "O_BINARY", 0),
                         0o600, dir_fd=parent.fd)
            try:
                with os.fdopen(fd, "wb") as out:
                    yield out
                    out.flush()
                    os.fsync(out.fileno())
                    if shared:
                        os.fchmod(out.fileno(), 0o660)
                    if not os.path.samestat(os.fstat(out.fileno()), parent.stat(temporary)):
                        raise CoreError(409, "Upload destination changed")
                with self.transaction() as db:
                    if self._file_area(actor_id, project_id, db) != (root, prefix, shared):
                        raise CoreError(409, "Upload destination changed")
                    os.link(tmp, parent.arg(name), src_dir_fd=parent.fd, dst_dir_fd=parent.fd)
                    if parent.fd is not None:
                        os.fsync(parent.fd)
            finally:
                try:
                    os.unlink(tmp, dir_fd=parent.fd)
                except FileNotFoundError:
                    pass

    def delete_file(self, actor_id, project_id, path, etag):
        parts = split_path(path)
        with self.transaction() as db:
            root, prefix, _ = self._file_area(actor_id, project_id, db)
            with _folder(root, [*prefix, *parts[:-1]]) as parent:
                if etag.startswith('stat-'):
                    with parent.open_read(parts[-1]) as stream:
                        actual = file_revision(os.fstat(stream.fileno()))
                else:
                    actual = parent.fingerprint(parts[-1])
                if actual != etag:
                    raise CoreError(409, "File was changed; reopen before deleting")
                os.unlink(parent.arg(parts[-1]), dir_fd=parent.fd)

    def change_password(self, actor_id, previous, password):
        if previous == password:
            raise CoreError(422, "Choose a different new password")
        salt, verifier = _new_password(password)
        with closing(self.connect()) as db:
            self._user(db, actor_id, initial=True)
            original = db.execute("SELECT salt,verifier FROM users WHERE id=?", (actor_id,)).fetchone()
        if not hmac.compare_digest(_password(previous, original["salt"]), original["verifier"]):
            raise CoreError(403, "Current password is incorrect")
        with self.transaction() as db:
            self._user(db, actor_id, initial=True)
            changed = db.execute("UPDATE users SET salt=?,verifier=?,must_change_password=0 WHERE id=? AND verifier=?",
                                 (salt, verifier, actor_id, original["verifier"])).rowcount
            if not changed:
                raise CoreError(409, "Password changed; sign in again")
            db.execute("DELETE FROM sessions WHERE user_id=?", (actor_id,))
            self._audit(db, actor_id, "account.password", actor_id)
