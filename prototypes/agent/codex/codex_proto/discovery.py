"""Find the user's ``codex``, read its version and prepare the child environment."""

from __future__ import annotations

import os
import re
import shutil
import subprocess
from dataclasses import dataclass
from pathlib import Path

# The tested range. A02 tests 0.160.1 only; the upper bound is the next minor release.
SUPPORTED_MIN = (0, 160, 0)
SUPPORTED_MAX_EXCLUSIVE = (0, 161, 0)

# Where the common installers put the binary, relative to the home folder or absolute.
WELL_KNOWN = (
    "~/.local/bin/codex",
    "~/.codex/packages/standalone/current/bin/codex",
    "~/.npm-global/bin/codex",
    "~/.bun/bin/codex",
    "/opt/homebrew/bin/codex",
    "/usr/local/bin/codex",
)

# Variables Studio uses itself; the runtime must not inherit them.
STUDIO_INTERNAL_PREFIXES = ("ISD_STUDIO_", "ISD_SERVICE_")


@dataclass
class Found:
    path: str
    how: str


def parse_version(text: str) -> tuple[int, int, int] | None:
    match = re.search(r"(\d+)\.(\d+)\.(\d+)", text)
    return (int(match[1]), int(match[2]), int(match[3])) if match else None


def supported(version: tuple[int, int, int] | None) -> bool:
    return version is not None and SUPPORTED_MIN <= version < SUPPORTED_MAX_EXCLUSIVE


def read_version(path: str) -> str:
    out = subprocess.run(
        [path, "--version"], check=False, capture_output=True, text=True, timeout=20
    )
    return out.stdout.strip()


def find_in_path(path_value: str) -> str | None:
    return shutil.which("codex", path=path_value)


def find_with_login_shell(
    shell: str, interactive: bool, env: dict[str, str] | None = None
) -> str | None:
    """Ask the user's login shell, as a Finder-launched app must (it gets no shell PATH)."""
    flags = "-lic" if interactive else "-lc"
    try:
        out = subprocess.run(
            [shell, flags, "command -v codex"],
            check=False,
            capture_output=True,
            text=True,
            timeout=20,
            env=env,
            stdin=subprocess.DEVNULL,
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    lines = [ln for ln in out.stdout.splitlines() if ln.startswith("/")]
    return lines[-1] if lines else None


def find_well_known() -> str | None:
    for candidate in WELL_KNOWN:
        path = Path(candidate).expanduser()
        if path.is_file() and os.access(path, os.X_OK):
            return str(path)
    return None


def discover(
    path_value: str | None = None,
    shell: str | None = None,
    env: dict[str, str] | None = None,
) -> Found | None:
    """The order Studio would use: PATH, the login shell, then well-known folders."""
    if path_value is not None:
        hit = find_in_path(path_value)
        if hit:
            return Found(hit, "PATH")
    if shell:
        hit = find_with_login_shell(shell, interactive=False, env=env)
        if hit:
            return Found(hit, "login shell")
        hit = find_with_login_shell(shell, interactive=True, env=env)
        if hit:
            return Found(hit, "interactive login shell")
    hit = find_well_known()
    return Found(hit, "well-known folder") if hit else None


def child_env(parent: dict[str, str]) -> dict[str, str]:
    """The runtime's environment: the service's own, minus Studio's internal variables.

    A frozen Linux service changes ``LD_LIBRARY_PATH`` and keeps the original in
    ``LD_LIBRARY_PATH_ORIG``; the child gets the original back.
    """
    env = {
        k: v for k, v in parent.items() if not k.startswith(STUDIO_INTERNAL_PREFIXES)
    }
    if "LD_LIBRARY_PATH_ORIG" in env:
        env["LD_LIBRARY_PATH"] = env.pop("LD_LIBRARY_PATH_ORIG")
    elif "LD_LIBRARY_PATH" in env and env.get("PYINSTALLER_RESET_ENVIRONMENT") is None:
        pass
    return env
