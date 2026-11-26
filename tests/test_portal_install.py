"""Offline installer checks. No system users, host paths or installed distributions are touched."""
import os
import secrets
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from labcompute.core import Core, CoreError


REPO = Path(__file__).resolve().parents[1]
PORTAL = REPO / "deploy" / "portal"


def git_environment():
    # A caller may use a separate index/work tree for verification. Never write to its index.
    return {**{k: v for k, v in os.environ.items() if not k.startswith("GIT_")},
            "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1"}


def archive_tree(site):
    source = site / "source"
    module = source / "labcompute"
    module.mkdir(parents=True)
    (module / "__main__.py").write_bytes(b"pass\n")
    (source / "live.html").write_bytes(b"<title>Portal fixture</title>\n")
    (source / "requirements.txt").write_bytes(b"")
    def git(*args):
        return subprocess.run(["git", *args], cwd=source, env=git_environment(),
                              check=True, capture_output=True, text=True).stdout.strip()
    git("init", "--quiet")
    git("add", "--", "labcompute/__main__.py", "live.html", "requirements.txt")
    # git archive accepts a tree object directly. No user checkout, commit or Git identity is needed.
    return source, git("write-tree")


class PortalInstallTests(unittest.TestCase):
    def test_owner_preflight_matches_server_and_requires_no_installed_dependencies(self):
        with tempfile.TemporaryDirectory() as temp:
            store = Core(Path(temp) / "data")
            password = secrets.token_urlsafe(18)
            for username in ("aux", "com9", "lpt2", "CON", "no.dot", "x", "a" * 33, "lab_admin-2"):
                with self.subTest(username=username):
                    checked = subprocess.run(
                        [sys.executable, "-I", "-B", "-S", str(REPO / "labcompute/account_names.py"), username],
                        cwd=temp, capture_output=True, text=True, check=False,
                    )
                    if username == "lab_admin-2":
                        self.assertEqual(checked.returncode, 0, checked.stderr)
                        self.assertEqual(store.bootstrap_owner(username, password)["id"], username)
                    else:
                        self.assertNotEqual(checked.returncode, 0)
                        with self.assertRaises(CoreError) as rejected:
                            store.bootstrap_owner(username, password)
                        self.assertEqual(rejected.exception.status_code, 422)
            self.assertEqual([item.name for item in store.homes.iterdir()], ["lab_admin-2"])

    def test_release_build_uses_0022_without_changing_invoking_shell(self):
        # Git Bash can verify the actual child and parent shell masks on Windows.
        # The separate Linux test checks the resulting on-disk permission bits.
        if os.name == "nt":
            git = shutil.which("git")
            bash = Path(git).resolve().parents[1] / "bin/bash.exe" if git else None
        else:
            bash = shutil.which("bash")
        if not bash or not Path(bash).is_file():
            self.skipTest("Bash is required to inspect the installer's shell mask")
        with tempfile.TemporaryDirectory() as temp:
            site = Path(temp)
            source, tree = archive_tree(site)
            stage = site / "release"
            stage.mkdir()
            fake_python = site / "python3"
            fake_python.write_bytes(
                b'#!/usr/bin/env bash\nset -eu\ntest "$1 $2" = "-m venv"\n'
                b'printf "venv %s\\n" "$(umask)"\nmkdir -p "$3/bin"\n'
                b'cp "$FIXTURE_PIP" "$3/bin/python"\nchmod +x "$3/bin/python"\n'
            )
            fake_python.chmod(0o755)
            fake_pip = site / "fake-pip"
            fake_pip.write_bytes(
                b'#!/usr/bin/env bash\nset -eu\ntest "$1 $2 $3" = "-m pip install"\n'
                b'printf "pip %s\\n" "$(umask)"\n'
            )
            result = subprocess.run(
                [str(bash), "-eu", "-c",
                 'export PATH="$PWD:$PATH" FIXTURE_PIP="$PWD/fake-pip"\numask 0077\n'
                 'bash "$1" "$2" "$3" "$PWD/release"\nprintf "caller %s\\n" "$(umask)"\n',
                 "test", (PORTAL / "prepare-release.sh").as_posix(), source.as_posix(), tree],
                cwd=site, env=git_environment(), capture_output=True, text=True, check=True,
            )
            self.assertEqual(result.stdout.splitlines(), ["venv 0022", "pip 0022", "caller 0077"])

    @unittest.skipUnless(sys.platform.startswith("linux"), "requires Linux permission bits and a POSIX venv")
    def test_release_is_traversable_while_private_files_keep_restrictive_mask(self):
        for command in ("bash", "git", "tar"):
            self.assertIsNotNone(shutil.which(command), command + " is required by the Ubuntu installer")
        with tempfile.TemporaryDirectory() as temp:
            site = Path(temp)
            source, tree = archive_tree(site)
            stage = site / "release"
            stage.mkdir(mode=0o700)
            shims = site / "fixture"
            shims.mkdir()
            # Exercise the production Git extraction and real venv creation. Bypass ensurepip
            # and stand in for the pip module, so this check needs neither PyPI nor any wheels.
            python = shims / "python3"
            python.write_text(
                '#!/bin/sh\nset -eu\ntest "$1 $2" = "-m venv"\n'
                'exec "$FIXTURE_PYTHON" -I -B -m venv --without-pip "$3"\n',
                encoding="utf-8",
            )
            python.chmod(0o755)
            (shims / "pip.py").write_text(
                "from pathlib import Path\nimport sys, sysconfig\n"
                "assert sys.prefix != sys.base_prefix and sys.argv[1:4] == ['install','--only-binary=:all:','-r']\n"
                "assert Path(sys.argv[4]).is_file()\n"
                "(Path(sysconfig.get_path('purelib')) / 'labcompute_fixture.py').write_text('OK = True\\n')\n",
                encoding="utf-8",
            )
            env = {**git_environment(), "PATH": str(shims) + os.pathsep + os.environ["PATH"],
                   "PYTHONPATH": str(shims), "FIXTURE_PYTHON": sys.executable,
                   "PYTHONDONTWRITEBYTECODE": "1", "PIP_NO_INDEX": "1"}
            # The caller writes sensitive state after returning from the real release subprocess.
            subprocess.run(
                ["bash", "-eu", "-c",
                 'umask 0077\nbash "$1" "$2" "$3" "$4"\nmkdir -p "$5/private/credentials"\n'
                 ': > "$5/private/credentials/record"\n', "test", str(PORTAL / "prepare-release.sh"),
                 str(source), tree, str(stage), str(site)], cwd=site, env=env, check=True,
            )
            probe = next(stage.glob("venv/lib/python*/site-packages/labcompute_fixture.py"))
            for file in (stage / "labcompute/__main__.py", stage / "live.html", stage / "venv/bin/python", probe):
                with self.subTest(path=file.relative_to(stage)):
                    directory = file.parent
                    while directory != stage.parent:
                        mode = stat.S_IMODE(directory.stat().st_mode)
                        self.assertTrue(mode & stat.S_IXOTH, f"No traverse permission on {directory}")
                        self.assertFalse(mode & 0o022, f"Release directory is writable: {directory}")
                        directory = directory.parent
                    self.assertTrue(file.stat().st_mode & stat.S_IROTH)
                    self.assertFalse(file.stat().st_mode & 0o022)
            self.assertTrue((stage / "venv/bin/python").stat().st_mode & stat.S_IXOTH)
            for path in (site / "private", site / "private/credentials", site / "private/credentials/record"):
                self.assertEqual(stat.S_IMODE(path.stat().st_mode) & 0o077, 0)


if __name__ == "__main__":
    unittest.main()
