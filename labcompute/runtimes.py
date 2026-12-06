"""Site-owned interpreter profiles, shared by the portal and the standalone Slurm broker."""
import hashlib
import json
import os
import re
import stat
import sys
from pathlib import Path


SITE_CONFIG = Path("/etc/labcompute/compute-runtime.json")
PROFILE_ID = re.compile(r"[a-z0-9][a-z0-9._-]{0,63}")
PYTHON_VERSION = re.compile(r"3\.(?:0|[1-9][0-9]?)(?:\.(?:0|[1-9][0-9]{0,2}))?")
BUILD_IMAGE = re.compile(r"[A-Za-z0-9][A-Za-z0-9./:_-]{0,239}@sha256:[0-9a-f]{64}")


class RuntimeConfigError(ValueError):
    """The site's trusted runtime configuration is unavailable or invalid."""


class UnknownRuntime(ValueError):
    """The supplied profile ID is not in the current catalog."""


def _trusted_file(path):
    # Checked parents cannot be renamed or modified by a project/service account.
    for directory in reversed(path.parents):
        item = directory.lstat()
        if not stat.S_ISDIR(item.st_mode) or item.st_uid != 0 or item.st_mode & 0o022:
            raise RuntimeConfigError("Interpreter configuration needs a protected site directory")
    item = path.lstat()
    if not stat.S_ISREG(item.st_mode) or item.st_uid != 0 or item.st_mode & 0o022:
        raise RuntimeConfigError("Interpreter configuration needs a protected regular file")


def _unique_keys(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise RuntimeConfigError("Duplicate key in interpreter configuration")
        result[key] = value
    return result


def _configuration(production):
    override = os.getenv("LABCOMPUTE_COMPUTE_CONFIG")
    injected = not production and override is not None
    path = Path(override) if injected else SITE_CONFIG
    if production and (os.name != "posix" or not path.is_absolute()):
        raise RuntimeConfigError("Production interpreter configuration requires a Unix site")
    if injected and not path.is_absolute():
        raise RuntimeConfigError("The development configuration needs an absolute path")
    try:
        if production:
            _trusted_file(path)
        with path.open("rb") as file:
            raw = file.read(1024 * 1024 + 1)
        if len(raw) > 1024 * 1024:
            raise RuntimeConfigError("Interpreter configuration is too large")
        cfg = json.loads(raw, object_pairs_hook=_unique_keys)
    except FileNotFoundError:
        if injected:
            raise RuntimeConfigError("The configured development runtime file is missing") from None
        return {}
    except (OSError, UnicodeError, json.JSONDecodeError, RecursionError):
        raise RuntimeConfigError("Cannot read interpreter configuration") from None
    if not isinstance(cfg, dict):
        raise RuntimeConfigError("Interpreter configuration must be an object")
    return cfg


def _sif(image, production):
    if not isinstance(image, str) or not image or len(image) > 4096 or any(ord(c) < 32 for c in image):
        raise RuntimeConfigError("Invalid interpreter image")
    path = Path(image)
    if not path.is_absolute() or path.suffix.lower() != ".sif" or ".." in path.parts:
        raise RuntimeConfigError("Interpreter images must be absolute SIF paths")
    try:
        if production:
            _trusted_file(path)
        elif not stat.S_ISREG(path.lstat().st_mode):
            raise RuntimeConfigError("Interpreter image must be a regular file")
    except OSError:
        raise RuntimeConfigError("The configured interpreter image is unavailable") from None
    return str(path)


def _profile(ident, version, image, builder, production):
    if not isinstance(version, str) or (version or ident != "default") and not PYTHON_VERSION.fullmatch(version):
        raise RuntimeConfigError("Interpreter profiles need a Python 3 version")
    if not isinstance(builder, str) or (builder or ident != "default") and not BUILD_IMAGE.fullmatch(builder):
        raise RuntimeConfigError("Interpreter build images need a sha256 digest")
    if image or ident != "default":
        image = _sif(image, production)
    elif not isinstance(image, str):
        raise RuntimeConfigError("Invalid default interpreter image")
    spec = [ident, version, image, builder]
    encoded = json.dumps(spec, separators=(",", ":"), ensure_ascii=True).encode("ascii")
    label = "Python " + version if version else "Python"
    if ident != "default":
        label += " · " + ident
    return {"id": ident, "python": version, "label": label, "image": image, "build_image": builder,
            "fingerprint": hashlib.sha256(encoded).hexdigest()}


def _catalog(production):
    if production is None:
        production = os.getenv("LABCOMPUTE_MODE") == "production"
    cfg = _configuration(production)
    definitions = cfg.get("runtimes", {})
    if not isinstance(definitions, dict) or len(definitions) > 128:
        raise RuntimeConfigError("Invalid runtime profile catalog")
    image = cfg.get("image", "")
    # The portal interpreter describes the local default only. A remote SIF can have another ABI.
    fallback = ".".join(map(str, sys.version_info[:3])) if not production and not image else ""
    catalog = {"default": _profile("default", cfg.get("python", fallback), image, cfg.get("build_image", ""), production)}
    for ident, spec in definitions.items():
        if not PROFILE_ID.fullmatch(ident) or ident == "default" or not isinstance(spec, dict) or set(spec) != {"python", "image", "build_image"}:
            raise RuntimeConfigError("Invalid named interpreter profile")
        catalog[ident] = _profile(ident, spec["python"], spec["image"], spec["build_image"], production)
    if not production and not cfg and not os.getenv("LABCOMPUTE_COMPUTE_CONFIG"):
        from .local_interpreters import local_profiles
        catalog.update(local_profiles())
        if sys.prefix != sys.base_prefix:
            catalog["default"]["label"] += " · " + str(Path(sys.executable).absolute())
    return catalog


def resolve_runtime(runtime_id, *, production=None):
    if not isinstance(runtime_id, str) or not PROFILE_ID.fullmatch(runtime_id):
        raise UnknownRuntime("Unknown interpreter profile")
    try:
        return _catalog(production)[runtime_id]
    except KeyError:
        raise UnknownRuntime("Unknown interpreter profile") from None


def public_runtimes(*, production=None):
    values = _catalog(production).values()
    return {"runtimes": [{k: item[k] for k in ("id", "python", "label")} for item in values], "default": "default"}


def apptainer_executable(production):
    value = _configuration(production).get('apptainer', '/usr/bin/apptainer')
    if not isinstance(value, str) or not Path(value).is_absolute():
        raise RuntimeConfigError('Invalid Apptainer executable')
    path = Path(value).resolve(strict=True)
    if production:
        _trusted_file(path)
    return str(path)
