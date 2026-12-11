"""Where the prototype works. Every path comes from the environment, none is built in."""

from __future__ import annotations

import os
import shutil
from pathlib import Path

SCRATCH_VARIABLE = "A02_SCRATCH"
TEST_HOME_VARIABLE = "A02_TEST_CODEX_HOME"
MODEL_VARIABLE = "A02_MODEL"

# The one model every real turn uses: the cheapest that ``model/list`` offered on 2026-12-11.
MODEL = "gpt-6-luna"

MARKER = ".a02-test-home"
MARKER_TEXT = "Test home of the A02 prototype: empty when first used, never signed in with a real account.\n"

# The CODEX_HOME the shell started with, kept before anything of ours changes the environment.
_STARTED_WITH = os.environ.get("CODEX_HOME")


def scratch() -> Path:
    """The folder for fake projects, logs and raw recordings (never inside the repository)."""
    value = os.environ.get(SCRATCH_VARIABLE)
    if not value:
        raise SystemExit(
            f"Set {SCRATCH_VARIABLE} to an empty folder outside the repository."
        )
    path = Path(value)
    path.mkdir(parents=True, exist_ok=True)
    return path


def _real_homes() -> list[Path]:
    """The Codex homes the test home must never be: the default one and the shell's own."""
    homes = [Path.home() / ".codex"]
    if _STARTED_WITH:
        homes.append(Path(_STARTED_WITH))
    resolved: list[Path] = []
    for home in homes:
        try:
            resolved.append(home.expanduser().resolve())
        except OSError:
            resolved.append(home)
    return resolved


def refusal(path: Path) -> str | None:
    """Why ``path`` may not be used as the test home, or None when it may (nothing is written)."""
    try:
        resolved = path.expanduser().resolve()
    except OSError as exc:
        return f"the path cannot be resolved: {exc}"
    for real in _real_homes():
        if resolved == real or real in resolved.parents or resolved in real.parents:
            return "it is, contains or lies inside a Codex home that is not a test home"
    if resolved.exists():
        if not resolved.is_dir():
            return "it is not a folder"
        names = [entry.name for entry in resolved.iterdir()]
        if names and MARKER not in names:
            return (
                f"it is not empty and holds no {MARKER} marker written by this harness"
            )
        marker = resolved / MARKER
        if marker.exists() and marker.read_text() != MARKER_TEXT:
            return f"its {MARKER} marker is not the one this harness writes"
    return None


def test_home_path() -> Path:
    """The configured path, resolved, without any check (the scrubber only needs the string)."""
    value = os.environ.get(TEST_HOME_VARIABLE)
    if not value:
        raise SystemExit(
            f"Set {TEST_HOME_VARIABLE} to an empty folder for the sign-in rows."
        )
    return Path(value).expanduser().resolve()


def test_home() -> Path:
    """The test home, after the checks: the folder was empty or already marked as a test home.

    The harness writes the marker itself, on first use of an empty folder. It refuses a
    folder that is the default Codex home, the home the shell started with, or inside or
    around one, and a folder that is not empty and carries no marker.
    """
    path = test_home_path()
    reason = refusal(path)
    if reason:
        raise SystemExit(f"{TEST_HOME_VARIABLE} is refused: {reason}.")
    path.mkdir(parents=True, exist_ok=True)
    marker = path / MARKER
    if not marker.exists():
        marker.write_text(MARKER_TEXT)
    return path


def is_test_home(path: Path | None) -> bool:
    """True when ``path`` is the configured test home and it carries this harness's marker."""
    if path is None or not os.environ.get(TEST_HOME_VARIABLE):
        return False
    try:
        if path.expanduser().resolve() != test_home_path():
            return False
        marker = path / MARKER
        return (
            refusal(path) is None
            and marker.is_file()
            and marker.read_text() == MARKER_TEXT
        )
    except OSError:
        return False


def test_home_set() -> bool:
    return bool(os.environ.get(TEST_HOME_VARIABLE))


def codex_binary() -> str:
    found = shutil.which("codex")
    if found is None:
        raise SystemExit("codex is not on PATH")
    return found


def model() -> str:
    """The model of every real turn. ``A02_MODEL``, when set, must name the same model."""
    value = os.environ.get(MODEL_VARIABLE)
    if value and value != MODEL:
        raise SystemExit(
            f"{MODEL_VARIABLE} names {value!r}, but the prototype runs only {MODEL!r}, "
            "the cheapest model. Change MODEL in env.py after reading model/list."
        )
    return MODEL


def logs() -> Path:
    path = scratch() / "logs"
    path.mkdir(parents=True, exist_ok=True)
    return path


def recordings() -> Path:
    path = scratch() / "rec"
    path.mkdir(parents=True, exist_ok=True)
    return path
