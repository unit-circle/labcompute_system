"""Offline backup of the workspace with verified file data and POSIX metadata."""
import argparse
import base64
import hashlib
import io
import json
import os
import shutil
import sqlite3
import stat
import struct
import sys
import tarfile
import tempfile
from contextlib import closing, contextmanager
from pathlib import Path, PurePosixPath
from typing import BinaryIO

from .core import split_path

LOCK = "private/service.lock"
MANIFEST = "LABCOMPUTE-MANIFEST.json"
ACL_KEYS = {"system.posix_acl_access", "system.posix_acl_default"}
FORMAT = "labcompute-offline-v1"


class BackupError(ValueError):
    pass


@contextmanager
def writer_lock(root: Path, *, exclusive=False):
    """Linux writers share the directory inode. Maintenance takes it exclusively."""
    if os.name != "posix":
        # The Open OnDemand socket bridge is POSIX-only. Windows uses the portal lock.
        yield
        return
    import fcntl
    fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        try:
            mode = fcntl.LOCK_EX if exclusive else fcntl.LOCK_SH
            fcntl.flock(fd, mode | fcntl.LOCK_NB)
        except OSError as error:
            raise BackupError("Workspace in use by a writer or offline maintenance") from error
        if not os.path.samestat(os.fstat(fd), root.stat()):
            raise BackupError("Workspace changed while acquiring the maintenance lock")
        yield
    finally:
        os.close(fd)


@contextmanager
def workspace_lock(root: Path, *, maintenance=False):
    """HTTP single-instance lock, compatible with the separately running OOD bridge."""
    with writer_lock(root, exclusive=maintenance), _portal_lock(root):
        yield


@contextmanager
def _portal_lock(root: Path):
    path = Path(root) / LOCK
    fd = os.open(path, os.O_CREAT | os.O_RDWR | getattr(os, "O_NOFOLLOW", 0), 0o600)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            raise BackupError("Invalid workspace lock file")
        if os.name == "posix":
            import fcntl
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except OSError as error:
                raise BackupError("Workspace in use; stop its API and writers first") from error
            if os.geteuid() == 0:
                owner = path.parent.stat()
                os.fchown(fd, owner.st_uid, owner.st_gid)
        else:
            import msvcrt
            try:
                msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)
            except OSError as error:
                raise BackupError("Workspace in use; stop its API and writers first") from error
        yield
    finally:
        os.close(fd)


def _root(path: Path) -> Path:
    path = Path(path)
    if not path.is_absolute() or path.resolve(strict=True) != path or not path.is_dir() or path == Path(path.anchor):
        raise BackupError("Specify a real absolute workspace directory")
    return path


def _scope(rel: str):
    parts = rel.split("/")
    if parts[0] == "users" and len(parts) >= 3:
        return tuple(parts[:3])
    if parts[0] == "runtime-libs" and len(parts) >= 2:
        return tuple(parts[:2])
    return (parts[0],)


def _relative(rel: str):
    if not isinstance(rel, str) or not rel:
        raise BackupError("Invalid archive member name")
    try:
        split_path(rel)
    except Exception as error:
        raise BackupError("Invalid archive member path: " + repr(rel)) from error


def _link_destination(rel: str, target: str) -> str:
    if not target or PurePosixPath(target).is_absolute() or "\\" in target or "\x00" in target or ":" in target:
        raise BackupError("Only links inside the same project or library can be archived: " + rel)
    parts = rel.split("/")[:-1]
    for part in target.split("/"):
        if part in ("", "."):
            continue
        if part == "..":
            if len(parts) <= len(_scope(rel)):
                raise BackupError("Link crosses a workspace boundary: " + rel)
            parts.pop()
        else:
            _relative(part)
            parts.append(part)
    if tuple(parts[:len(_scope(rel))]) != _scope(rel):
        raise BackupError("Link crosses a workspace boundary: " + rel)
    return "/".join(parts)


def _snapshot(root):
    found = {}
    def walk(parent):
        for entry in sorted(parent.iterdir()):
            rel = entry.relative_to(root).as_posix()
            if rel == LOCK:
                continue
            _relative(rel)
            info = entry.lstat()
            native_link = stat.S_ISLNK(info.st_mode)
            if getattr(info,"st_file_attributes",0) & 0x400 and not native_link:
                raise BackupError("Unmanaged reparse point: " + rel)
            if stat.S_ISDIR(info.st_mode):
                kind = "dir"
            elif stat.S_ISREG(info.st_mode):
                kind = "file"
            elif native_link:
                kind = "link"
            else:
                raise BackupError("Cannot archive a device, socket or pipe: " + rel)
            if kind == "file" and info.st_mode & (stat.S_ISUID | stat.S_ISGID):
                raise BackupError("Unexpected privileged executable: " + rel)
            found[rel] = (kind, info)
            if kind == "dir":
                walk(entry)
    walk(root)
    return found


def _signature(snapshot):
    return {key:(kind,s.st_dev,s.st_ino,s.st_mode,s.st_uid,s.st_gid,s.st_size,s.st_nlink,s.st_mtime_ns,s.st_ctime_ns)
            for key,(kind,s) in snapshot.items()}


def _xattrs(path):
    if not hasattr(os, "listxattr"):
        return {}
    values = {}
    for key in os.listxattr(path, follow_symlinks=False):
        if key == "security.capability":
            raise BackupError("Unexpected file capabilities: " + str(path))
        if key in ACL_KEYS or key.startswith("user."):
            value = os.getxattr(path, key, follow_symlinks=False)
            values[key] = base64.b64encode(value).decode("ascii")
    return values


def _metadata(path, info):
    return {"mode":stat.S_IMODE(info.st_mode), "uid":info.st_uid, "gid":info.st_gid,
            "mtime_ns":info.st_mtime_ns, "xattrs":_xattrs(path)}


def _numeric_names(entries, field):
    if os.name != "posix":
        return {}
    import grp
    import pwd
    values = {}
    ids = {e[field] for e in entries}
    # Linux ACL v2 stores named user/group IDs even when they own no archived inode.
    for record in entries:
        for key,value in record["xattrs"].items():
            if key not in ACL_KEYS:
                continue
            packed = base64.b64decode(value,validate=True)
            if len(packed) < 4 or (len(packed)-4)%8 or struct.unpack_from("<I",packed)[0] != 2:
                raise BackupError("Unsupported POSIX ACL version")
            for tag,_,numeric_id in struct.iter_unpack("<HHI",packed[4:]):
                if tag == (0x02 if field=="uid" else 0x08):
                    ids.add(numeric_id)
    for num in ids:
        try:
            name = pwd.getpwuid(num).pw_name if field == "uid" else grp.getgrgid(num).gr_name
        except KeyError:
            name = None
        values[str(num)] = name
    return values


class _Reader:
    def __init__(self, stream: BinaryIO):
        self.stream, self.digest = stream, hashlib.sha256()
    def read(self, size=-1):
        data = self.stream.read(size)
        self.digest.update(data)
        return data


def _sha(path):
    with path.open("rb") as file:
        return _stream_sha(file)


def _stream_sha(file):
    digest = hashlib.sha256()
    while chunk := file.read(1024 * 1024):
        digest.update(chunk)
    return digest.hexdigest()


@contextmanager
def _verified_tar(path, expected):
    fd = os.open(path,os.O_RDONLY | getattr(os,"O_NOFOLLOW",0) | getattr(os,"O_BINARY",0))
    with os.fdopen(fd,"rb") as file:
        if not stat.S_ISREG(os.fstat(file.fileno()).st_mode):
            raise BackupError("A regular archive file is required")
        if expected:
            if _stream_sha(file).lower() != expected.lower():
                raise BackupError("Archive SHA-256 does not match")
            file.seek(0)
        with tarfile.open(fileobj=file,mode="r:") as tar:
            yield tar


def create_backup(root, archive, *, writers_stopped=False):
    if not writers_stopped:
        raise BackupError("Drain and stop all workspace writers, then confirm --writers-stopped")
    root = _root(root)
    archive = Path(archive)
    if not archive.is_absolute() or archive.is_symlink() or root in archive.resolve().parents or archive.exists():
        raise BackupError("Choose a new archive outside the workspace")
    if not (root/"private"/"state.sqlite3").is_file():
        raise BackupError("Workspace database is missing")
    with workspace_lock(root, maintenance=True):
        before = _snapshot(root)
        links = {}
        for rel,(kind,info) in before.items():
            if kind == "file" and info.st_nlink > 1:
                links.setdefault((info.st_dev,info.st_ino),[]).append(rel)
        for group in links.values():
            if len(group) != before[group[0]][1].st_nlink or len({_scope(p) for p in group}) != 1:
                raise BackupError("Hard link crosses the archived project or storage root: " + group[0])
        fd, temp = tempfile.mkstemp(dir=archive.parent, prefix=".labcompute-backup-")
        tmp = Path(temp)
        records = {}
        try:
            with os.fdopen(fd, "wb") as output, tarfile.open(fileobj=output,mode="w",format=tarfile.PAX_FORMAT) as tar:
                for rel,(kind,info) in before.items():
                    source = root/rel
                    record = _metadata(source,info)
                    record["type"] = kind
                    member = tarfile.TarInfo("data/"+rel)
                    member.mode = record["mode"]
                    member.mtime = int(info.st_mtime)
                    member.uid,member.gid = info.st_uid,info.st_gid
                    if kind == "file" and info.st_nlink > 1 and rel != links[(info.st_dev,info.st_ino)][0]:
                        first = links[(info.st_dev,info.st_ino)][0]
                        member.type, member.linkname = tarfile.LNKTYPE, "data/"+first
                        record["type"],record["target"] = "hard",first
                        tar.addfile(member)
                    elif kind == "file":
                        descriptor = os.open(source,os.O_RDONLY | getattr(os,"O_BINARY",0) | getattr(os,"O_NOFOLLOW",0))
                        with os.fdopen(descriptor,"rb") as file:
                            if not os.path.samestat(os.fstat(file.fileno()),info):
                                raise BackupError("Source changed during backup: " + rel)
                            reader = _Reader(file)
                            member.size = info.st_size
                            tar.addfile(member,reader)
                            record["sha256"],record["size"] = reader.digest.hexdigest(), info.st_size
                    elif kind == "dir":
                        member.type = tarfile.DIRTYPE
                        tar.addfile(member)
                    else:
                        record["target"] = os.readlink(source)
                        _link_destination(rel, record["target"])
                        try:
                            safe = source.resolve().is_relative_to(root.joinpath(*_scope(rel)))
                        except (OSError,RuntimeError):
                            safe = False
                        if not safe:
                            raise BackupError("Link chain crosses a workspace boundary: " + rel)
                        member.type, member.linkname = tarfile.SYMTYPE,record["target"]
                        tar.addfile(member)
                    records[rel] = record
                root_meta = _metadata(root,root.lstat())
                metadata = list(records.values()) + [root_meta]
                index = {"format":FORMAT, "host_type":os.name, "root":root_meta, "entries":records,
                         "users":_numeric_names(metadata,"uid"), "groups":_numeric_names(metadata,"gid")}
                body = json.dumps(index,ensure_ascii=True,separators=(",",":")).encode()
                member = tarfile.TarInfo(MANIFEST)
                member.size, member.mode = len(body),0o600
                tar.addfile(member,io.BytesIO(body))
            if _signature(before) != _signature(_snapshot(root)):
                raise BackupError("Workspace changed during backup; stop all writers and retry")
            with tmp.open("r+b") as out:
                out.flush()
                os.fsync(out.fileno())
            # Publish only after verification. An independently created archive is never overwritten.
            digest = _sha(tmp)
            os.link(tmp, archive)
            return digest
        finally:
            tmp.unlink(missing_ok=True)


def _validate_meta(meta, kind):
    for key in ("uid","gid","mode","mtime_ns"):
        if type(meta.get(key)) is not int:
            raise BackupError("Invalid archive metadata: " + key)
    if not 0 <= meta["mode"] <= 0o7777 or min(meta["uid"],meta["gid"]) < 0:
        raise BackupError("Invalid mode or ownership")
    if kind != "dir" and meta["mode"] & (stat.S_ISUID|stat.S_ISGID):
        raise BackupError("Archive contains privileged files")
    for key,value in meta["xattrs"].items():
        if not (key in ACL_KEYS or key.startswith("user.")):
            raise BackupError("Unsupported extended attribute")
        if not isinstance(value,str) or len(value) > 100000:
            raise BackupError("Invalid extended attribute")
        base64.b64decode(value,validate=True)


def _restore_metadata(path, meta, kind):
    if os.name == "posix":
        observed = path.lstat()
        if (observed.st_uid,observed.st_gid) != (meta["uid"],meta["gid"]):
            os.chown(path,meta["uid"],meta["gid"],follow_symlinks=False)
        if kind != "link":
            path.chmod(meta["mode"])
        for key,value in meta["xattrs"].items():
            os.setxattr(path,key,base64.b64decode(value,validate=True),follow_symlinks=False)
    times = (meta["mtime_ns"],meta["mtime_ns"])
    if kind != "link":
        os.utime(path,ns=times)
    elif os.utime in os.supports_follow_symlinks:
        os.utime(path,ns=times,follow_symlinks=False)


def _index(tar):
    members = {}
    for member in tar:
        if member.name in members:
            raise BackupError("Duplicate archive path")
        members[member.name] = member
    manifest = members.pop(MANIFEST,None)
    if not manifest or not manifest.isfile() or manifest.size > 256 * 1024**2:
        raise BackupError("Missing or oversized backup manifest")
    meta = json.loads(tar.extractfile(manifest).read())
    if meta.get("format") != FORMAT or meta.get("host_type") != os.name:
        raise BackupError("Wrong backup format or operating-system family")
    entries = meta["entries"]
    if {"data/"+key for key in entries} != set(members) or "private/state.sqlite3" not in entries:
        raise BackupError("Manifest differs from the archive or its database is absent")
    for rel,rec in entries.items():
        _relative(rel)
        if rel == LOCK:
            raise BackupError("Unexpected service lock in archive")
        member = members["data/"+rel]
        kind = rec.get("type")
        _validate_meta(rec,kind)
        parent = str(PurePosixPath(rel).parent)
        if parent != "." and entries.get(parent,{}).get("type") != "dir":
            raise BackupError("File has a missing or linked parent: " + rel)
        if kind == "file":
            if (member.type not in (tarfile.REGTYPE,tarfile.AREGTYPE) or member.size != rec["size"] or member.size < 0
                    or member.sparse is not None or len(rec["sha256"]) != 64):
                raise BackupError("Invalid archived file: " + rel)
        elif kind == "dir" and member.isdir():
            continue
        elif kind == "link" and member.issym() and member.linkname == rec["target"]:
            _link_destination(rel,rec["target"])
        elif kind == "hard" and member.islnk() and member.linkname == "data/"+rec["target"]:
            first = rec["target"]
            if (_scope(rel) != _scope(first) or entries.get(first,{}).get("type") != "file" or
                    any(rec[field] != entries[first][field] for field in ("mode","uid","gid","xattrs","mtime_ns"))):
                raise BackupError("Invalid hard-link target")
        else:
            raise BackupError("Unexpected tar member type")
    _validate_meta(meta["root"],"dir")
    if os.name == "posix":
        records = list(entries.values()) + [meta["root"]]
        if _numeric_names(records,"uid") != meta["users"] or _numeric_names(records,"gid") != meta["groups"]:
            raise BackupError("Restore the original Unix user/group mappings before restoring this archive")
    return entries,meta["root"],members


def _verify_databases(stage):
    for path in (stage/"private").glob("*.sqlite3"):
        if path.is_symlink() or not path.is_file():
            raise BackupError("Unexpected database file type")
        with closing(sqlite3.connect(path)) as db:
            db.execute("PRAGMA trusted_schema=OFF")
            if db.execute("PRAGMA quick_check").fetchall() != [("ok",)]:
                raise BackupError("SQLite integrity check failed: "+path.name)
            if path.name == "state.sqlite3":
                if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='sessions'").fetchone():
                    raise BackupError("Missing LabCompute session table")
                db.execute("DELETE FROM sessions")
                db.commit()


def restore_backup(root,archive,*,writers_stopped=False,sha256=None):
    if not writers_stopped:
        raise BackupError("Stop the API and project writers, then confirm --writers-stopped")
    target = _root(root)
    with writer_lock(target, exclusive=True):
        _restore_into_empty(target, archive, sha256)


def _restore_into_empty(target, archive, sha256):
    if any(target.iterdir()):
        raise BackupError("Restore target must be empty")
    archive = Path(archive)
    if not archive.is_absolute() or archive.is_symlink() or not archive.is_file():
        raise BackupError("Choose a regular backup archive")
    stage = Path(tempfile.mkdtemp(dir=target.parent,prefix=".labcompute-restore-"))
    try:
        with _verified_tar(archive,sha256) as tar:
            records,root_meta,members = _index(tar)
            for rel in sorted(records,key=lambda value:(value.count("/"),value)):
                record = records[rel]
                dest = stage/rel
                if record["type"] == "dir":
                    dest.mkdir(mode=0o700)
                if record["type"] == "file":
                    digest = hashlib.sha256()
                    with tar.extractfile(members["data/"+rel]) as original, dest.open("xb") as out:
                        while chunk := original.read(1024 * 1024):
                            digest.update(chunk)
                            out.write(chunk)
                    if digest.hexdigest() != record["sha256"]:
                        raise BackupError("File checksum mismatch: " + rel)
            for rel, record in records.items():
                if record["type"] == "hard":
                    os.link(stage/record["target"],stage/rel)
                if record["type"] == "link":
                    # All regular files have already been written; links never act as extraction parents.
                    dest_key = _link_destination(rel,record["target"])
                    os.symlink(record["target"],stage/rel,target_is_directory=records.get(dest_key,{}).get("type")=="dir")
            for rel, record in records.items():
                if record["type"] != "link":
                    continue
                try:
                    destination = (stage/rel).resolve()
                except (OSError,RuntimeError) as error:
                    raise BackupError("Invalid link chain: " + rel) from error
                if not destination.is_relative_to(stage.joinpath(*_scope(rel))):
                    raise BackupError("Link chain crosses a workspace boundary: " + rel)
            _verify_databases(stage)
            for rel in sorted(records,key=lambda value:value.count("/"),reverse=True):
                dest, rec = stage/rel, records[rel]
                # SQLite can remove its own transient WAL files on clean close.
                if rel.startswith("private/") and rel.endswith((".sqlite3-wal",".sqlite3-shm")) and not dest.exists():
                    continue
                _restore_metadata(dest,rec,rec["type"])
            _restore_metadata(stage,root_meta,"dir")
        if os.name == "posix":
            # rename atomically replaces an empty directory. Lock both inodes until the
            # restored data is published, including when OOD is socket-activated.
            with writer_lock(stage, exclusive=True):
                os.replace(stage, target)
            return
        # Windows refuses replacement of an existing directory. rmdir checks emptiness.
        target.rmdir()
        try:
            stage.rename(target)
        except BaseException:
            target.mkdir(mode=0o700,exist_ok=True)
            raise
    finally:
        if stage.exists():
            shutil.rmtree(stage)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="action",required=True)
    for key in ("create","restore"):
        command = sub.add_parser(key)
        command.add_argument("--root",type=Path,required=True)
        command.add_argument("--archive",type=Path,required=True)
        command.add_argument("--writers-stopped",action="store_true")
        if key == "restore":
            command.add_argument("--sha256")
    args=parser.parse_args()
    try:
        if args.action == "create":
            print(create_backup(args.root,args.archive,writers_stopped=args.writers_stopped))
        else:
            restore_backup(args.root,args.archive,writers_stopped=args.writers_stopped,sha256=args.sha256)
            print("Workspace restored. Sign in again after starting the service.")
    except (OSError,ValueError,KeyError,tarfile.TarError,sqlite3.Error) as error:
        parser.exit(1,str(error)+"\n")


if __name__ == "__main__":
    main()
