from __future__ import annotations

import importlib.util
import os
import stat
import shlex
from pathlib import Path


SKILL_ROOT = Path(__file__).resolve().parents[1]
SCRIPTS = SKILL_ROOT / "scripts"


def load_script(name: str):
    path = SCRIPTS / f"{name}.py"
    spec = importlib.util.spec_from_file_location(f"book_{name}", path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"cannot load {path}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def make_executable(path: Path, body: str) -> Path:
    path.write_text("#!/bin/sh\n" + body + "\n", encoding="utf-8")
    path.chmod(path.stat().st_mode | stat.S_IXUSR)
    return path


def make_version_tool(path: Path, stdout: str = "", *, stderr: str = "", exit_code: int = 0) -> Path:
    """An explicitly synthetic version probe, executable on both host families.

    This tests discovery and process diagnostics; it does not install or emulate
    a converter or establish that real Pandoc/EPUBCheck are available.
    """
    if os.name == "nt":
        path = path.with_suffix(".cmd")
        lines = ["@echo off"]
        if stdout:
            lines.append(f"echo {stdout}")
        if stderr:
            lines.append(f"echo {stderr} 1>&2")
        lines.append(f"exit /b {exit_code}")
        path.write_bytes(("\r\n".join(lines) + "\r\n").encode("utf-8"))
    else:
        lines = []
        if stdout:
            lines.append(f"printf '%s\\n' {shlex.quote(stdout)}")
        if stderr:
            lines.append(f"printf '%s\\n' {shlex.quote(stderr)} >&2")
        lines.append(f"exit {exit_code}")
        make_executable(path, "\n".join(lines))
    return path


def clean_path(bin_dir: Path) -> str:
    return os.pathsep.join([str(bin_dir), "/usr/bin", "/bin"])
