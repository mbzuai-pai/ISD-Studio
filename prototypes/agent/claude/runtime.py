"""Find `claude`, read its version and sign-in status, and build the child environment.

Everything here is what an adapter's `discover`, `auth_status` and process start need.
Nothing reads a credential file or the Keychain: sign-in is asked of `claude auth status`.
"""

from __future__ import annotations

import contextlib
import json
import os
import re
import shutil
import subprocess
import sys
from collections.abc import Iterator, Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

# The environment variable that names the one configuration folder the harness may use.
TEST_HOME_VAR = "ISD_A03_TEST_HOME"

# The marker file the harness writes into the test folder (`mark_test_home`). Without it
# the harness refuses the folder, so a mistyped variable cannot point it at a real one.
MARKER_NAME = ".isd-a03-test-home"

# What every child gets as its locale and time zone, whatever this machine has: a
# recording must not tell where its owner lives or what language they use.
CHILD_LANG = "en_US.UTF-8"
CHILD_TZ = "UTC"

# The one model any real turn may use: the cheapest Haiku. Every spec built by the
# harness starts from this, so a forgotten `model` cannot fall back to the default Opus.
# `initialize.models` showed that the alias `haiku` resolves to this ID.
TEST_MODEL = "claude-haiku-5-5"
# Names the flag matrix feeds to `--model`, to see what the CLI accepts. They are inputs
# of an acceptance check, not models any turn runs on. A turn never uses one.
MODEL_ALIASES = ("haiku", "fable", "no-such-model")

# What an app started from the macOS Finder gets: no login shell, no Homebrew, no npm.
FINDER_PATH = "/usr/bin:/bin:/usr/sbin:/sbin"

# The version this prototype was written against, and the range it proposes: refuse
# anything that is not `2.x` and anything below the floor; call 2.1.341 and later in
# `2.1` "tested"; show a "not tested" notice, and do not refuse, for every other 2.x.
TESTED_VERSION = (2, 1, 341)
# One tested version cannot set a floor. The lowest release this prototype can argue for
# is the one that added MCP tools marked `requiresUserInteraction`, which the approvals
# row relies on (Claude Code permissions documentation: "v2.1.292 or later").
MINIMUM_VERSION = (2, 1, 292)
SUPPORTED_MAJOR = 2
TESTED_BELOW = (2, 2, 0)  # the tested range is TESTED_VERSION <= version < TESTED_BELOW


class UnsafeConfigDir(RuntimeError):
    """The harness would have started `claude` on a configuration folder it may not use."""


@dataclass
class Candidate:
    """One place `claude` was looked for, and what was there."""

    method: str  # "configured", "PATH", "login-shell", "known-location"
    path: str  # shown with the home folder as "~"
    found: bool
    note: str = ""


@dataclass
class RuntimeStatus:
    """ADR 0002's `RuntimeStatus`, plus the evidence of how it was found."""

    provider: str = "claude-code"
    installed: bool = False
    executable: Path | None = None
    version: str | None = None
    supported: bool = False
    problems: list[str] = field(default_factory=list)
    native_binary: bool | None = None  # False: a script that needs Node on PATH
    candidates: list[Candidate] = field(default_factory=list)


@dataclass
class AuthStatus:
    """ADR 0002's `AuthStatus`, filled from `claude auth status` only."""

    state: str  # "signed-in", "signed-out", "unknown"
    method: str | None
    subscription: bool | None
    api_provider: str | None
    exit_code: int
    raw: dict[str, Any]  # the runtime's answer without paths or identifiers


# Values of `authMethod` that stand for a subscription (ADR 0001, condition 2).
SUBSCRIPTION_METHODS = {"claude.ai", "oauth_token"}

# Keys of `claude auth status` that name a place or a person and stay out of `raw`.
_IDENTIFYING_KEYS = {
    "email",
    "emailAddress",
    "orgId",
    "orgName",
    "organizationId",
    "organizationName",
    "accountUuid",
    "accountId",
    "displayName",
    "configDirectory",
    "projectsDirectory",
}


def parse_version(text: str) -> tuple[int, int, int] | None:
    """Read `2.1.341 (Claude Code)` as (2, 1, 341)."""
    found = re.match(r"\s*(\d+)\.(\d+)\.(\d+)", text)
    if not found:
        return None
    major, minor, patch = (int(part) for part in found.groups())
    return (major, minor, patch)


def version_problems(version: tuple[int, int, int] | None) -> list[str]:
    """Why a version is refused (empty list: accepted, maybe with the notice below)."""
    if version is None:
        return ["The version output was not recognised."]
    if version[0] != SUPPORTED_MAJOR:
        return [
            "Claude Code "
            + ".".join(map(str, version))
            + f" is not a {SUPPORTED_MAJOR}.x release, which is all Studio is written for."
        ]
    if version < MINIMUM_VERSION:
        return [
            "Claude Code "
            + ".".join(map(str, version))
            + " is older than "
            + ".".join(map(str, MINIMUM_VERSION))
            + ", which Studio needs."
        ]
    return []


def version_notice(version: tuple[int, int, int] | None) -> str | None:
    """A "not tested" notice for an accepted version outside the tested range."""
    if version is None or version[0] != SUPPORTED_MAJOR or version < MINIMUM_VERSION:
        return None  # refused, not merely untested
    if version < TESTED_VERSION:
        return "This Claude Code is older than the versions Studio was tested with."
    if version >= TESTED_BELOW:
        return "This Claude Code is newer than the versions Studio was tested with."
    return None


def _same_place(first: Path, second: Path) -> bool:
    """True if both name one existing folder, whatever links or letter case lead there."""
    try:
        return os.path.samefile(first, second)
    except OSError:
        return first.resolve() == second.resolve()


def _real_places() -> list[Path]:
    """Folders of the Claude Code session that runs this harness: never the test home."""
    places = [Path.home() / ".claude", Path.home() / ".config" / "claude"]
    inherited = os.environ.get("CLAUDE_CONFIG_DIR")
    if inherited:
        places.append(Path(inherited))
    return places


def _refuse_real_places(resolved: Path) -> None:
    for place in _real_places():
        place = place.resolve()
        if (
            _same_place(resolved, place)
            or place in resolved.parents
            or resolved in place.parents
        ):
            raise UnsafeConfigDir("The test home overlaps a real configuration folder.")
    # The HOME this process started with, and the real home: a configuration folder that
    # is the home itself would put every file of the person's account in reach.
    for home in {os.environ.get("HOME", ""), str(Path.home())} - {""}:
        if _same_place(resolved, Path(home)):
            raise UnsafeConfigDir("The test home is the home folder.")


def marker_text(folder: Path) -> str:
    return json.dumps(
        {
            "purpose": "isolated Claude Code configuration for the ISD Studio A03 prototype",
            "folder": str(folder.resolve()),
        }
    )


def mark_test_home(config_dir: Path) -> Path:
    """Write the marker that lets the harness use this folder. Run once, on purpose.

    It applies every refusal of `check_test_home` except the marker itself, and writes
    nothing else.
    """
    wanted = os.environ.get(TEST_HOME_VAR)
    if not wanted:
        raise UnsafeConfigDir(f"Set {TEST_HOME_VAR} to the isolated test folder.")
    resolved = config_dir.resolve()
    if resolved != Path(wanted).resolve():
        raise UnsafeConfigDir("The configuration folder is not the test home.")
    if not resolved.is_dir():
        raise UnsafeConfigDir("The test home does not exist.")
    _refuse_real_places(resolved)
    marker = resolved / MARKER_NAME
    marker.write_text(marker_text(resolved) + "\n", encoding="utf-8")
    marker.chmod(0o600)
    return marker


def check_test_home(config_dir: Path) -> Path:
    """Refuse any configuration folder except the isolated, marked test home.

    All of these must hold, and a failure of any one refuses (the harness fails closed):

    - the folder is the one named in `ISD_A03_TEST_HOME`, so no path is written here;
    - it is not, and does not contain or lie inside, `~/.claude`, `~/.config/claude` or
      the `CLAUDE_CONFIG_DIR` this process started with, and it is not the `HOME` this
      process started with, the real home, or a link to any of them;
    - it holds the marker file that `mark_test_home` wrote for this very folder.
    """
    wanted = os.environ.get(TEST_HOME_VAR)
    if not wanted:
        raise UnsafeConfigDir(f"Set {TEST_HOME_VAR} to the isolated test folder.")
    resolved = config_dir.resolve()
    if resolved != Path(wanted).resolve():
        raise UnsafeConfigDir("The configuration folder is not the test home.")
    if not resolved.is_dir():
        raise UnsafeConfigDir("The test home does not exist.")
    _refuse_real_places(resolved)
    marker = resolved / MARKER_NAME
    try:
        marked = marker.is_file() and not marker.is_symlink()
        content = marker.read_text(encoding="utf-8") if marked else ""
    except OSError:
        marked, content = False, ""
    if not marked or content.strip() != marker_text(resolved):
        raise UnsafeConfigDir(
            "The test home carries no marker for this folder. Mark it once with "
            "`python -m prototypes.agent.claude.runtime mark-test-home`."
        )
    return resolved


def check_scratch(scratch: Path) -> Path:
    """A folder the harness writes into must not be, hold or lie inside a real
    configuration folder (the same refusal as for the test home), and must not be the home
    folder the shell started with."""
    resolved = scratch.resolve()
    for place in _real_places():
        place = place.resolve()
        if (
            _same_place(resolved, place)
            or place in resolved.parents
            or resolved in place.parents
        ):
            raise UnsafeConfigDir("The scratch folder overlaps a real configuration.")
    for home in {os.environ.get("HOME", ""), str(Path.home())} - {""}:
        if _same_place(resolved, Path(home)):
            raise UnsafeConfigDir("The scratch folder is the home folder.")
    return resolved


def child_environment(
    config_dir: Path,
    *,
    path: str,
    tmpdir: Path,
    home: Path,
    extra: Mapping[str, str] | None = None,
) -> dict[str, str]:
    """The whole environment of a `claude` child, built from nothing.

    No inherited variable is copied: not even LANG, because the locale of this machine
    says who runs the harness, and a local time says the time zone. The child gets a
    fixed locale and UTC (`TZ`), so nothing it records can carry either. Every `CLAUDE*`
    and `ANTHROPIC*` variable of the calling session is dropped, because this harness
    may itself run inside Claude Code. A test that needs one (an API key, `MCP_TOOL_TIMEOUT`) passes it
    in `extra`, so each one is visible at the call.

    `home` is a folder of its own, never the real home. With `CLAUDE_CONFIG_DIR` set,
    Claude Code 2.1.341 still creates `$HOME/.claude/ssh` when a sandbox starts, and
    writes caches under `$HOME`, so a child that shares the real home writes into the
    real `~/.claude`.
    """
    check_test_home(config_dir)
    check_scratch(home)  # not the shell's home, and not inside a real configuration
    home.mkdir(parents=True, exist_ok=True)
    env = {
        "PATH": path,
        "HOME": str(home.resolve()),
        "LANG": CHILD_LANG,
        "TZ": CHILD_TZ,
        "TMPDIR": str(tmpdir),
        "CLAUDE_CONFIG_DIR": str(config_dir.resolve()),
    }
    for key, value in (extra or {}).items():
        if key == "CLAUDE_CONFIG_DIR":
            raise UnsafeConfigDir("The configuration folder is not set through extra.")
        if key == "HOME":
            raise UnsafeConfigDir("The home folder is not set through extra.")
        env[key] = value
    return env


def inherited_claude_variables() -> list[str]:
    """Names (never values) of the variables the calling session would have leaked."""
    return sorted(k for k in os.environ if k.startswith(("CLAUDE", "ANTHROPIC")))


# How many times this process has started the executable under test. Every start goes
# through `discover` (`--version`), `auth_status`, `Harness.run_text` or `start_client`,
# and each counts itself once the spawn has succeeded, so a start that failed (no such
# program, no such folder) is not counted; a test checks the count against what a
# stand-in saw.
claude_starts = 0


def count_start() -> None:
    global claude_starts
    claude_starts += 1


@contextlib.contextmanager
def counted_start() -> Iterator[None]:
    """Count a start made inside the block, unless the spawn itself failed.

    `subprocess.run` raises `OSError` when the program or the folder is missing, before
    anything runs; any other way out (a timeout, a cancel) comes after the spawn."""
    try:
        yield
    except OSError:
        raise
    except BaseException:
        count_start()
        raise
    count_start()


def candidate_names() -> list[str]:
    """On Windows the native `claude.exe` is preferred to the npm `claude.cmd` shim."""
    return ["claude.exe", "claude.cmd"] if sys.platform == "win32" else ["claude"]


def _known_locations() -> list[Path]:
    """Where an installer puts `claude`. They are only looked at: `_usable` asks the file
    system whether each is a file that can be run (`stat` and `access`). Nothing is opened,
    started or written, and `~/.claude/local/claude` is the only one inside `~/.claude`."""
    home = Path.home()
    return [
        home / ".local" / "bin" / "claude",
        home / ".claude" / "local" / "claude",  # looked at, never written
        Path("/opt/homebrew/bin/claude"),
        Path("/usr/local/bin/claude"),
        home / ".npm-global" / "bin" / "claude",
        home / ".bun" / "bin" / "claude",
    ]


def _tilde(path: Path | str) -> str:
    text = str(path)
    home = str(Path.home())
    return "~" + text[len(home) :] if text.startswith(home) else text


def login_shell_path(timeout: float = 5.0) -> str | None:
    """PATH as the user's login shell sets it (`-l`, not `-i`, so no rc file runs).

    This is the one start in this module that does not use the harness's environment, on
    purpose: the question is what the person's own login shell gives a program, so it
    runs the account's login shell with the real `HOME` and the Finder `PATH`, and the
    shell reads its login profile files (`/etc/profile`, `~/.zprofile` or `~/.profile`)
    and runs whatever they run. Nothing here starts `claude`, and this function itself
    writes nothing and reads no Claude Code file."""
    if sys.platform == "win32":
        return None
    import pwd  # not available on Windows

    shell = pwd.getpwuid(os.getuid()).pw_shell
    try:
        result = subprocess.run(
            [shell, "-l", "-c", 'printf %s "$PATH"'],
            check=False,
            capture_output=True,
            text=True,
            timeout=timeout,
            stdin=subprocess.DEVNULL,
            env={"HOME": os.environ["HOME"], "PATH": FINDER_PATH},
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    return result.stdout.strip() or None


def _usable(path: Path) -> bool:
    return path.is_file() and os.access(path, os.X_OK)


def find_executable(
    configured: Path | None, search_path: str | None
) -> tuple[Path | None, list[Candidate]]:
    """Look in the order ADR 0002 gives: a path set in Studio, PATH, the login shell's PATH."""
    seen: list[Candidate] = []
    if configured is not None:
        ok = _usable(configured)
        seen.append(Candidate("configured", _tilde(configured), ok))
        if ok:
            return configured, seen
    for name in candidate_names():
        hit = shutil.which(name, path=search_path or FINDER_PATH)
        seen.append(
            Candidate(
                "PATH", f"{name} on {search_path or FINDER_PATH}", hit is not None
            )
        )
        if hit:
            return Path(hit), seen
    shell_path = login_shell_path()
    for name in candidate_names():
        hit = shutil.which(name, path=shell_path) if shell_path else None
        seen.append(
            Candidate(
                "login-shell", f"{name} on the login shell's PATH", hit is not None
            )
        )
        if hit:
            return Path(hit), seen
    for place in _known_locations():
        ok = _usable(place)
        seen.append(Candidate("known-location", _tilde(place), ok))
        if ok:
            return place, seen
    return None, seen


def _is_native(path: Path) -> bool | None:
    try:
        head = path.resolve().open("rb").read(4)
    except OSError:
        return None
    return not head.startswith(b"#!")


def discover(
    configured: Path | None = None,
    *,
    env: Mapping[str, str],
    search_path: str | None = FINDER_PATH,
) -> RuntimeStatus:
    """ADR 0002's `discover`.

    `env` is the environment `claude --version` runs in, and it has no default: a start
    without one would give the child the caller's whole environment, which has no
    `CLAUDE_CONFIG_DIR` and the real `HOME`, so the CLI would use the real `~/.claude`.
    Build it with `child_environment` (the harness does: `Harness.env`). Looking for the
    executable starts nothing of Claude Code: see `find_executable`, `login_shell_path`
    and `_known_locations` for exactly what is run, read and looked at.
    """
    status = RuntimeStatus()
    executable, status.candidates = find_executable(configured, search_path)
    if executable is None:
        status.problems.append(
            "Claude Code was not found. Install it from Anthropic or set its path."
        )
        return status
    status.installed = True
    status.executable = executable
    status.native_binary = _is_native(executable)
    try:
        with counted_start():
            result = subprocess.run(
                [str(executable), "--version"],
                check=False,
                capture_output=True,
                text=True,
                timeout=20,
                stdin=subprocess.DEVNULL,
                env=dict(env),
            )
    except (OSError, subprocess.TimeoutExpired) as exc:
        status.problems.append(f"`claude --version` failed: {type(exc).__name__}.")
        return status
    if result.returncode != 0:
        status.problems.append(f"`claude --version` exited {result.returncode}.")
        return status
    status.version = result.stdout.strip()
    parsed = parse_version(status.version)
    status.problems.extend(version_problems(parsed))
    notice = version_notice(parsed)
    if notice:
        status.problems.append(notice)
    status.supported = parsed is not None and not version_problems(parsed)
    return status


def auth_status(
    executable: Path, env: Mapping[str, str], timeout: float = 20.0
) -> AuthStatus:
    """`claude auth status` (JSON), read-only. Exit code 1 means signed out, not failure."""
    with counted_start():
        result = subprocess.run(
            [str(executable), "auth", "status"],
            check=False,
            capture_output=True,
            text=True,
            timeout=timeout,
            stdin=subprocess.DEVNULL,
            env=dict(env),
        )
    try:
        raw = json.loads(result.stdout)
    except json.JSONDecodeError:
        return AuthStatus("unknown", None, None, None, result.returncode, {})
    clean = {k: v for k, v in raw.items() if k not in _IDENTIFYING_KEYS}
    method = raw.get("authMethod")
    logged_in = raw.get("loggedIn")
    state = (
        "unknown" if logged_in is None else ("signed-in" if logged_in else "signed-out")
    )
    return AuthStatus(
        state=state,
        method=None if method in (None, "none") else str(method),
        subscription=None if method is None else method in SUBSCRIPTION_METHODS,
        api_provider=raw.get("apiProvider"),
        exit_code=result.returncode,
        raw=clean,
    )


def main(argv: list[str] | None = None) -> int:
    """`mark-test-home`: write the marker into the folder named in `ISD_A03_TEST_HOME`."""
    args = sys.argv[1:] if argv is None else argv
    if args != ["mark-test-home"]:
        print("usage: python -m prototypes.agent.claude.runtime mark-test-home")
        return 2
    wanted = os.environ.get(TEST_HOME_VAR)
    if not wanted:
        print(f"Set {TEST_HOME_VAR} to the isolated test folder.")
        return 2
    try:
        marker = mark_test_home(Path(wanted))
    except UnsafeConfigDir as error:
        print(f"refused: {error}")
        return 1
    print(f"marked: {marker.name}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
