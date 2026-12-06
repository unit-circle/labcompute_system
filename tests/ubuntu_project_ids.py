"""Opt-in privileged isolation smoke for an empty disposable Ubuntu worker, never a lab host."""
import argparse
import json
import os
import secrets
import shutil
import sqlite3
import stat
import subprocess
import sys
import tempfile
from contextlib import closing
from pathlib import Path

CONSENT = "LABCOMPUTE_DISPOSABLE_UID_SMOKE"
FLAG = "create-and-remove-test-system-users"
NAME = "labcompute"
PREFIX = "labcompute-uid-smoke-"
SUDOERS = Path("/etc/sudoers.d/labcompute-fs-smoke")
CONFIG = Path("/etc/labcompute")
HELPER = Path("/usr/local/libexec/labcompute-fs")


def require(test, detail):
    if not test:
        raise RuntimeError(detail)


def call(argv, *, capture=False):
    return subprocess.run(list(map(str,argv)),check=True,text=True,stdout=subprocess.PIPE if capture else None)


def safe_sandbox(path):
    p = Path(path)
    require(p.parent == Path("/var/tmp") and p.name.startswith(PREFIX) and p.resolve(strict=True) == p
            and p.stat().st_uid == 0, "Unexpected sandbox path")
    return p


def publish_native_probe(envroot):
    import ctypes
    from labcompute.environments import finalize_permissions

    ctypes.CDLL("libm.so.6")
    libm = next(Path(line.split()[-1]) for line in Path("/proc/self/maps").read_text().splitlines()
                if line.endswith("/libm.so.6"))
    project_gid = envroot.stat().st_gid
    require(project_gid not in {os.getgid(), *os.getgroups()}, "Test service unexpectedly belongs to project GID")
    stage = Path(tempfile.mkdtemp(dir=envroot, prefix=".publish-"))
    relative = Path("labprobe/native/libprobe.so")
    (stage / relative.parent).mkdir(parents=True)
    shutil.copyfile(libm, stage / relative)
    finalize_permissions(stage, public=False, expected_gid=project_gid)
    installed = envroot / "smoke-environment"
    stage.rename(installed)
    return str(installed / relative)


def service_phase(phase, sandbox):
    import pwd
    require(os.geteuid() == pwd.getpwnam(NAME).pw_uid, "Service phase must run without root")
    from labcompute.core import Core
    service = Core(sandbox/"data",fs_helper=str(HELPER))
    if phase == "provision":
        service.bootstrap_owner("smoke-owner",secrets.token_urlsafe(20))
        (service.libraries/"shared"/"shared.txt").write_text("shared",encoding="utf8")
        (service.libraries/"shared"/"shared.txt").chmod(0o644)
        records=[]
        for username in ("smokea","smokeb"):
            initial=secrets.token_urlsafe(20)
            service.create_account("smoke-owner",username,username,initial)
            service.change_password(username,initial,secrets.token_urlsafe(20))
            project=service.create_project(username,name="Private workspace")
            service.write_file(username,project["id"],"service.txt",username)
            service.mkdir(username, project["id"], "code")
            service.mkdir(username, project["id"], "code/nested")
            service.write_file(username, project["id"], "code/nested/input.py", username)
            project["native_probe"] = publish_native_probe(service.libraries / project["id"])
            records.append(project)
        print(json.dumps(records))
    else:
        for username in ("smokea","smokeb"):
            rows = service.projects(username)
            first = rows[0]
            require(service.read_file(username,first["id"],"code/nested/native.txt")["content"] == "worker-output",
                    "API could not read the job-created file")
            service.delete_account("smoke-owner",username,username)
            require(not (service.homes/username).exists() and not (service.libraries/first["id"]).exists(),
                    "Private project directory was not reclaimed")
        require((service.libraries/"shared"/"shared.txt").read_text(encoding="utf8") == "shared",
                "Account purge removed shared data")


def runtime_phase(sandbox, own, peer):
    import ctypes
    import pwd
    own = json.loads(own)
    peer = json.loads(peer)
    identity = pwd.getpwnam(own["runtime_user"])
    require(os.geteuid() == identity.pw_uid and os.getegid() == identity.pw_gid, "Wrong project UID/GID")
    actual,other = Path(own["path"]),Path(peer["path"])
    require(actual == sandbox/"data"/"users"/own["owner"]/own["id"], "Unexpected project root")
    require((actual/"service.txt").read_text(encoding="utf8") == own["owner"], "Project cannot read its inputs")
    nested = actual / "code" / "nested"
    for directory in (nested.parent, nested):
        info = directory.stat()
        require(info.st_gid == identity.pw_gid and info.st_mode & stat.S_ISGID, "Wrong project directory GID or setgid bit")
    input_path = nested / "input.py"
    require(input_path.stat().st_gid == identity.pw_gid and input_path.read_text() == own["owner"],
            "Project cannot use nested input from the editor")
    (nested / "native.txt").write_text("worker-output", encoding="utf8")
    library = Path(own["native_probe"])
    require(library.stat().st_gid == identity.pw_gid, "Published library was assigned the wrong GID")
    cosine = ctypes.CDLL(str(library)).cos
    cosine.argtypes = [ctypes.c_double]
    cosine.restype = ctypes.c_double
    require(cosine(0.0) == 1.0, "Project could not call its published native dependency")
    for remote,mode in ((other/"service.txt","rb"),(sandbox/"data"/"private"/"state.sqlite3","rb"),
            (Path(peer["native_probe"]),"rb"), (library,"ab"),
            (sandbox/"data"/"runtime-libs"/"shared"/"shared.txt","ab"),
            (sandbox/"data"/"runtime-libs"/own["id"]/"override","wb")):
        try:
            with remote.open(mode):
                pass
        except PermissionError:
            continue
        raise RuntimeError("Project UID unexpectedly accessed " + str(remote))
    # A real job can create filenames the web editor ignores and tighten permissions on its output.
    locked=actual/"locked"
    locked.mkdir()
    (locked/".lc-write-worker").write_text("temporary")
    locked.chmod(0)
    os.symlink(sandbox/"sentinel",actual/"user-link")


def root_phase():
    import grp
    import pwd
    require(os.geteuid() == 0, "A disposable worker's root user is required")
    hosted=(os.environ.get("GITHUB_ACTIONS")=="true" and os.environ.get("RUNNER_ENVIRONMENT")=="github-hosted")
    container=Path("/.dockerenv").exists() or Path("/run/.containerenv").exists()
    require(hosted or container, "Use a disposable Ubuntu container or GitHub-hosted runner")
    release=Path("/etc/os-release").read_text()
    require('\nID=ubuntu\n' in '\n'+release or '\nID="ubuntu"\n' in '\n'+release, "Ubuntu only")
    for cmd in ("/usr/bin/sudo","/usr/bin/setfacl","/usr/sbin/visudo","/usr/sbin/useradd","/usr/sbin/userdel"):
        require(os.access(cmd,os.X_OK),"Missing dependency: "+cmd)
    for reserved in (SUDOERS,CONFIG,HELPER):
        require(not reserved.exists() and not reserved.is_symlink(),"Existing deployment detected at "+str(reserved))
    for database in (pwd.getpwnam,grp.getgrnam):
        try:
            database(NAME)
        except KeyError:
            continue
        raise RuntimeError("An existing labcompute identity is present; refusing smoke setup")
    src=Path(__file__).resolve().parents[1]
    sandbox=safe_sandbox(Path(tempfile.mkdtemp(prefix=PREFIX,dir="/var/tmp")))
    files=[]
    dirs=[]
    created=False
    try:
        sandbox.chmod(0o711)
        for directory in (HELPER.parent,CONFIG):
            if not directory.exists():
                directory.mkdir(mode=0o755)
                dirs.append(directory)
        with HELPER.open("xb") as out,(src/"deploy/core/labcompute-fs").open("rb") as incoming:
            files.append(HELPER)
            shutil.copyfileobj(incoming,out)
        HELPER.chmod(0o755)
        call(["/usr/sbin/useradd","--system","--user-group","--no-create-home","--home-dir","/nonexistent",
              "--shell","/usr/sbin/nologin",NAME])
        created=True
        account=pwd.getpwnam(NAME)
        data=sandbox/"data"
        data.mkdir(mode=0o700)
        os.chown(data,account.pw_uid,account.pw_gid)
        config=CONFIG/"filesystem-root"
        with config.open("x") as out:
            files.append(config)
            out.write(str(data)+"\n")
        config.chmod(0o644)
        with SUDOERS.open("x") as out:
            files.append(SUDOERS)
            out.write("labcompute ALL=(root) NOPASSWD: /usr/local/libexec/labcompute-fs\n")
        SUDOERS.chmod(0o440)
        call(["/usr/sbin/visudo","-cf",SUDOERS])
        code=sandbox/"code"
        code.mkdir(mode=0o755)
        (code/"labcompute").mkdir(mode=0o755)
        for module in ("core.py", "runtimes.py", "environments.py", "account_names.py"):
            shutil.copy(src / "labcompute" / module, code / "labcompute" / module)
        (code/"labcompute/__init__.py").touch()
        script=code/"smoke.py"
        shutil.copy(__file__,script)
        sentinel=sandbox/"sentinel"
        sentinel.write_text("untouched")
        def run(user,*args,capture=False):
            return call(["/usr/bin/sudo","-n","-u",user,"--","/usr/bin/env",
                         CONSENT+"="+FLAG,"PYTHONDONTWRITEBYTECODE=1",sys.executable,script,*args],capture=capture)
        records=json.loads(run(NAME,"provision",str(sandbox),capture=True).stdout)
        for i,p in enumerate(records):
            run(p["runtime_user"],"runtime",str(sandbox),json.dumps(p),json.dumps(records[1-i]))
        run(NAME,"reclaim",str(sandbox))
        for p in records:
            for lookup in (pwd.getpwnam,grp.getgrnam):
                try:
                    lookup(p["runtime_user"])
                except KeyError:
                    continue
                raise RuntimeError("Project OS identity survived account deletion")
        require(sentinel.read_text()=="untouched","Purge followed a project symlink")
        print("Verified Ubuntu project identities, nested editor files, native libraries, cross-project denial and cleanup.")
    finally:
        if created:
            database=sandbox/"data"/"private"/"state.sqlite3"
            if database.is_file():
                with closing(sqlite3.connect(database)) as db:
                    rows=db.execute("SELECT id,owner FROM projects").fetchall()
                for pid,owner in rows:
                    # An incomplete smoke still uses the installed helper's validated project-release protocol.
                    call(["/usr/bin/env","SUDO_USER="+NAME,HELPER,"release",owner,pid])
            call(["/usr/sbin/userdel",NAME])
        for path in reversed(files):
            path.unlink(missing_ok=True)
        for directory in reversed(dirs):
            directory.rmdir()
        safe_sandbox(sandbox)
        shutil.rmtree(sandbox)


if __name__ == "__main__":
    if not sys.platform.startswith("linux") or os.environ.get(CONSENT)!=FLAG:
        sys.exit("Disabled. Follow deploy/core/README.md on a disposable Ubuntu worker.")
    parser=argparse.ArgumentParser()
    parser.add_argument("phase",choices=["suite","provision","runtime","reclaim"],nargs="?",default="suite")
    parser.add_argument("sandbox",nargs="?")
    parser.add_argument("records",nargs="*")
    args=parser.parse_args()
    if args.phase=="suite":
        root_phase()
    elif args.phase=="runtime":
        runtime_phase(safe_sandbox(args.sandbox),*args.records)
    else:
        service_phase(args.phase,safe_sandbox(args.sandbox))
