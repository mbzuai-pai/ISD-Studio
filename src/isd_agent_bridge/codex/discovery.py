"""Finding the user's ``codex`` and judging its version (ADR 0002, section 3).

The bridge never bundles Codex: it runs the one the person installed. The search order is
the ADR's: a path set in Studio, the ``PATH``, the login shell's ``PATH`` (an app started
from the macOS Finder does not get it), then the folders the installers use. On Windows
Studio starts ``codex.exe`` and never npm's ``codex.cmd`` shim, which runs under
``cmd.exe``; where only the shim is found, the ``codex.exe`` that npm installed beside it
is used.

Nothing here starts ``codex app-server``: reading the version runs ``codex --version``
and nothing else.

What is found by searching is never a relative path (a ``PATH`` entry such as ``.`` would
mean the folder the service happens to run in), is returned as an absolute, resolved path,
and is never a program inside the project's own folder, which a repository could plant. A
path the person set in Studio is theirs: it is used as it is, if it can be started.
"""

import os
import platform
import re
import shutil
import subprocess
import sys
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path

# The versions this adapter was tested against (A02 and A04). The range is the tested
# release line, not "everything newer": ADR 0002, section 8, says the range guards against
# a Codex that accepts fewer answers than 0.160.1 does, and a newer one is not known to
# answer the way the recordings do. Widening it means running the tests against the new
# release first.
TESTED_FROM = (0, 160, 1)
TESTED_BEFORE = (0, 161, 0)
TESTED_RANGE = ">=0.160.1,<0.161.0"
# the newest of the range that was run, which is the one to tell a person to install
TESTED_VERSION = "0.160.1"

Version = tuple[int, int, int]

# Where the installers put the program, relative to the home folder or absolute.
WELL_KNOWN_POSIX = (
    "~/.local/bin/codex",
    "~/.codex/packages/standalone/current/bin/codex",
    "~/.npm-global/bin/codex",
    "~/.bun/bin/codex",
    "/opt/homebrew/bin/codex",
    "/usr/local/bin/codex",
)
WELL_KNOWN_WINDOWS = ("~/.codex/packages/standalone/current/bin/codex.exe",)

SHELL_TIMEOUT = 20.0
VERSION_TIMEOUT = 20.0


@dataclass(frozen=True)
class Found:
    """Where ``codex`` was found, and the problems met on the way."""

    path: Path
    how: str  # "configured", "PATH", "login shell", "well-known folder"


def parse_version(text: str) -> Version | None:
    """The first ``major.minor.patch`` in ``text`` (``codex-cli 0.160.1``)."""
    match = re.search(r"(\d+)\.(\d+)\.(\d+)", text)
    return (int(match[1]), int(match[2]), int(match[3])) if match else None


def is_supported(version: Version | None) -> bool:
    return version is not None and TESTED_FROM <= version < TESTED_BEFORE


def version_text(version: Version | None) -> str:
    return ".".join(str(part) for part in version) if version else "unknown"


def _is_shim(path: Path) -> bool:
    return path.suffix.lower() in {".cmd", ".bat", ".ps1"}


# What a machine's name looks like in the folder of a native build, by the names
# ``platform.machine()`` gives on Windows (``AMD64``, ``ARM64``) and elsewhere.
_ARCHITECTURES = {
    "amd64": "x86_64",
    "x86_64": "x86_64",
    "x64": "x86_64",
    "arm64": "aarch64",
    "aarch64": "aarch64",
}
_BUILD_NAMES = ("x86_64", "aarch64")


def native_beside_shim(shim: Path, *, machine: str | None = None) -> Path | None:
    """The ``codex.exe`` that npm installed next to its ``codex.cmd`` shim, if there is one.

    npm keeps the native program inside the package's own ``node_modules``; the layout
    differs between releases, so the search is by name, a few levels down, not by a fixed
    path. A package that holds builds for more than one architecture names each in its
    folder (``x86_64-pc-windows-msvc``): the one for this machine is taken, and none if there
    is no build for it. Not run on Windows when it was written.
    """
    base = shim.parent / "node_modules" / "@openai"
    if not base.is_dir():
        return None
    ours = _ARCHITECTURES.get((machine or platform.machine()).lower())
    candidates = [
        candidate
        for candidate in sorted(base.glob("**/codex.exe"))
        if len(candidate.relative_to(base).parts) <= 8 and candidate.is_file()
    ]
    named = [c for c in candidates if any(n in str(c) for n in _BUILD_NAMES)]
    if not named:
        return (
            candidates[0] if candidates else None
        )  # builds that say nothing of their kind
    for candidate in named:
        if ours is not None and ours in str(candidate):
            return candidate
    return None


def _executable(path: Path, windows: bool) -> Path | None:
    """``path`` if it can be started: a native program, never a shim on Windows."""
    try:
        if windows and _is_shim(path):
            return native_beside_shim(path)
        if path.is_file() and (windows or os.access(path, os.X_OK)):
            return path
    except OSError:
        return None
    return None


def _in_path(
    path_value: str, windows: bool, refuse_under: Path | None = None
) -> Path | None:
    """The first ``codex`` on the ``PATH``, looking only in absolute folders outside the project.

    A folder that is relative is skipped, not read against the folder the service runs in; one
    that lies inside ``refuse_under`` is skipped too, and the search goes on to the next.
    """
    names = ("codex.exe", "codex.cmd") if windows else ("codex",)
    separator = ";" if windows else os.pathsep
    for folder in path_value.split(separator):
        if not folder or not Path(folder).is_absolute():
            continue
        for name in names:
            hit = shutil.which(name, path=folder)
            if not hit:
                continue
            found = _outside(_executable(Path(hit), windows), refuse_under)
            if found:
                return found
    return None


def _outside(path: Path | None, refuse_under: Path | None) -> Path | None:
    """``path``, resolved, unless it lies inside ``refuse_under`` (the project's folder)."""
    if path is None:
        return None
    try:
        resolved = path.resolve()
        if refuse_under is not None:
            root = refuse_under.resolve()
            if resolved == root or root in resolved.parents:
                return None
    except OSError:
        return None
    return resolved


def _in_login_shell(
    shell: str, env: Mapping[str, str], interactive: bool
) -> Path | None:
    flags = "-lic" if interactive else "-lc"
    try:
        out = subprocess.run(
            [shell, flags, "command -v codex"],
            check=False,
            capture_output=True,
            text=True,
            timeout=SHELL_TIMEOUT,
            env=dict(env),
            stdin=subprocess.DEVNULL,
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    lines = [line for line in out.stdout.splitlines() if line.startswith("/")]
    return _executable(Path(lines[-1]), False) if lines else None


def find_codex(
    configured: Path | None,
    env: Mapping[str, str],
    *,
    windows: bool | None = None,
    home: Path | None = None,
    refuse_under: Path | None = None,
) -> Found | None:
    """The first ``codex`` the ADR's order finds, or None.

    A path set in Studio is the only candidate when there is one: if it cannot be started
    the answer is None rather than another ``codex`` the person did not choose. A program
    that the search finds inside ``refuse_under`` (the project's folder) is not used.
    """
    windows = sys.platform == "win32" if windows is None else windows
    base = home or Path.home()
    if configured is not None:
        found = _executable(configured, windows)
        return Found(found, "configured") if found else None
    hit = _in_path(env.get("PATH", env.get("Path", "")), windows, refuse_under)
    if hit:
        return Found(hit, "PATH")
    shell = env.get("SHELL")
    if shell and not windows:
        for interactive in (False, True):
            hit = _outside(_in_login_shell(shell, env, interactive), refuse_under)
            if hit:
                return Found(hit, "login shell")
    for text in WELL_KNOWN_WINDOWS if windows else WELL_KNOWN_POSIX:
        candidate = Path(text)
        if text.startswith("~/"):
            candidate = base / text[2:]
        hit = _outside(_executable(candidate, windows), refuse_under)
        if hit:
            return Found(hit, "well-known folder")
    return None


def read_version(
    path: Path,
    env: Mapping[str, str],
    prefix: Sequence[str] = (),
    timeout: float = VERSION_TIMEOUT,
) -> str | None:
    """What ``codex --version`` prints, or None when it does not run."""
    try:
        out = subprocess.run(
            [str(path), *prefix, "--version"],
            check=False,
            capture_output=True,
            text=True,
            timeout=timeout,
            env=dict(env),
            stdin=subprocess.DEVNULL,
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    return (out.stdout.strip() or None) if out.returncode == 0 else None
