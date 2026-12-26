"""Whether this run may touch a system's store of credentials: only in the store's own
jobs on a hosted runner of GitHub, and there only the store that the job set up. The tests
of the real stores (tests_os_keychain/) and the check of the frozen service ask here
first. Nothing here reads a store."""

import subprocess
from collections.abc import Callable, Mapping
from pathlib import Path

SWITCH = "ISD_OS_KEYCHAIN_RUN"
"""Set by the job to its GITHUB_RUN_ID. Without it the real-store tests are skipped."""

MARKER = "isd-os-keychain"
"""A file the job writes in RUNNER_TEMP: the run's id, and on Linux, on a second line,
the address of the session bus that dbus-run-session started."""


def _security(question: str) -> str:
    """The paths of the person's default keychain, or of all they search."""
    command = ["/usr/bin/security", question, "-d", "user"]
    done = subprocess.run(
        command, check=True, capture_output=True, text=True, timeout=30
    )
    return done.stdout


def refusal(
    env: Mapping[str, str],
    platform: str,
    security: Callable[[str], str] = _security,
) -> str | None:
    """Why this run may not touch a store, or None. The system is asked nothing unless
    the run is the job's."""
    run = env.get("GITHUB_RUN_ID", "")
    if not run or env.get(SWITCH) != run:
        return f"{SWITCH} is not this run's GITHUB_RUN_ID."
    hosted = env.get("RUNNER_ENVIRONMENT") == "github-hosted"
    if env.get("GITHUB_ACTIONS") != "true" or not hosted:
        return "This is not a GitHub-hosted runner."
    temporary = env.get("RUNNER_TEMP", "")
    if not temporary:
        return "RUNNER_TEMP is not set."
    try:
        lines = (Path(temporary) / MARKER).read_text(encoding="utf-8").splitlines()
    except OSError:
        return f"The job's file {MARKER} is not in RUNNER_TEMP."
    if lines[:1] != [run]:
        return f"The job's file {MARKER} is another run's."
    if platform == "darwin":
        inside = Path(temporary).resolve()
        for question in ("default-keychain", "list-keychains"):
            paths = [
                line.strip().strip('"')
                for line in security(question).splitlines()
                if line.strip()
            ]
            if not paths or not all(
                Path(path).resolve().is_relative_to(inside) for path in paths
            ):
                return "The keychains in use are not all under RUNNER_TEMP."
    if platform == "linux":
        bus = env.get("DBUS_SESSION_BUS_ADDRESS")
        if bus and lines[1:2] != [bus]:
            return "The session bus is not the one that the job started."
    return None


def proven(passed: int, skipped: int) -> bool:
    """Whether a run of the real-store tests shows anything: a job that skips is green
    and proves nothing."""
    return passed > 0 and skipped == 0
