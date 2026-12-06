"""Read PyTorch's generated build metadata without importing project packages."""
import ast
import re
from pathlib import Path


def torch_build(site_packages):
    """Return only literal package declarations; unknown builds remain unknown."""
    result = {"status": "unknown", "version": None, "cuda": None}
    root = Path(site_packages)
    module = root / "torch" / "version.py"
    if module.parent.is_symlink() or module.is_symlink():
        return result
    try:
        if not module.is_file():
            return result
        with module.open("rb") as stream:
            raw = stream.read(32769)
        if len(raw) > 32768:
            return result
        tree = ast.parse(raw)
    except (OSError, ValueError, SyntaxError, RecursionError):
        return result
    values = {}
    for statement in tree.body:
        if isinstance(statement, ast.Assign):
            targets = statement.targets
        elif isinstance(statement, ast.AnnAssign):
            targets = [statement.target]
        else:
            continue
        for target in targets:
            if isinstance(target, ast.Name) and target.id in {"__version__", "cuda", "hip", "xpu"}:
                literal = statement.value
                if isinstance(literal, ast.Constant) and (literal.value is None or isinstance(literal.value, str)):
                    values[target.id] = literal.value
                else:
                    values.pop(target.id, None)
    version = values.get("__version__")
    if isinstance(version, str) and re.fullmatch(r"[0-9][A-Za-z0-9.+_-]{0,95}", version):
        result["version"] = version
    cuda = values.get("cuda")
    if isinstance(cuda, str) and re.fullmatch(r"[0-9]{1,3}(?:\.[0-9]{1,3}){1,2}", cuda):
        result.update(status="cuda", cuda=cuda)
    elif values.get("hip"):
        result["status"] = "rocm"
    elif "cuda" in values and cuda is None:
        result["status"] = "cpu" if (result["version"] or "").lower().endswith("+cpu") else "no_cuda"
    return result
