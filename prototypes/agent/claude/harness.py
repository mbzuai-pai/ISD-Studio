"""Shared set-up for the A03 scripts: where things are, the child environment, fixtures.

No path is written in this file. The scripts read three variables:

- ISD_A03_TEST_HOME: the isolated Claude configuration folder (`CLAUDE_CONFIG_DIR`).
- ISD_A03_SCRATCH: a folder for fake projects, logs and raw recordings.
- ISD_A03_CLAUDE: the `claude` executable (optional; discovery is tried if it is unset).
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import os
import shutil
import subprocess
import sys
import time
from collections.abc import Awaitable, Callable, Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from . import runtime
from .scrub import MachineNames, Scrubber, content_problems, machine_checks
from .stream_client import ClaudeProcess, SessionSpec, StreamMessage, build_argv

Json = dict[str, Any]

HERE = Path(__file__).parent
REPO = HERE.parents[2]
FIXTURES = REPO / "tests" / "fixtures" / "agent" / "claude"
STANDIN = HERE / "isd_standin_server.py"
FAKE_CLAUDE = HERE / "fake_claude.py"


def need(name: str) -> Path:
    value = os.environ.get(name)
    if not value:
        sys.exit(f"Set {name}; see prototypes/agent/claude/README.md.")
    return Path(value)


def guarded_environment(
    test_home: Path,
    scratch: Path,
    *,
    path: str,
    extra: dict[str, str] | None = None,
    home: Path | None = None,
) -> dict[str, str]:
    """The environment of every `claude` this harness starts, whatever it starts it for.

    The marked test home as `CLAUDE_CONFIG_DIR`, a home of its own under the scratch
    folder, a fixed locale and UTC, and nothing inherited (`runtime.child_environment`).
    """
    tmp = scratch / "tmp"
    tmp.mkdir(parents=True, exist_ok=True)
    return runtime.child_environment(
        test_home,
        path=path,
        tmpdir=tmp,
        home=home or scratch / "home",
        extra=extra,
    )


@dataclass
class Harness:
    test_home: Path
    scratch: Path
    claude: list[str]  # the executable and its fixed leading arguments
    project: Path

    @classmethod
    def from_environment(cls, *, replay: bool = False) -> Harness:
        test_home = runtime.check_test_home(need(runtime.TEST_HOME_VAR))
        scratch = runtime.check_scratch(need("ISD_A03_SCRATCH"))
        project = scratch / "projects" / "demo"
        if replay:
            return cls(test_home, scratch, [sys.executable, str(FAKE_CLAUDE)], project)
        named = os.environ.get("ISD_A03_CLAUDE")
        # Even `claude --version` runs in the guarded environment (marked test home,
        # scratch HOME); the Finder's PATH is what a Studio started from the Finder has.
        status = runtime.discover(
            Path(named) if named else None,
            env=guarded_environment(test_home, scratch, path=runtime.FINDER_PATH),
        )
        if status.executable is None:
            sys.exit("claude was not found: set ISD_A03_CLAUDE to its path.")
        return cls(test_home, scratch, [str(status.executable)], project)

    # -- environment and spec --------------------------------------------------

    def path(self) -> str:
        """A bare PATH like a Finder-started app's, plus the folder `claude` lives in."""
        return runtime.FINDER_PATH + os.pathsep + str(Path(self.claude[0]).parent)

    def env(
        self, extra: dict[str, str] | None = None, *, home: Path | None = None
    ) -> dict[str, str]:
        return guarded_environment(
            self.test_home, self.scratch, path=self.path(), extra=extra, home=home
        )

    def spec(self, **changes: Any) -> SessionSpec:
        """A session on the test model. Pass `model=None` to see the CLI's own default."""
        settings: dict[str, Any] = {"model": runtime.TEST_MODEL, **changes}
        return SessionSpec(cwd=self.project, executable=self.claude, **settings)

    def scrubber(self, *folders: tuple[str, Path]) -> Scrubber:
        roots = {
            "project": self.project,
            "claude-config": self.test_home,
            "scratch": self.scratch,
        }
        roots.update(dict(folders))
        # Sort so the longest folder is replaced first (project before scratch).
        return Scrubber(roots)

    def raw(self, name: str) -> Path:
        folder = self.scratch / "raw"
        folder.mkdir(parents=True, exist_ok=True)
        return folder / name

    # -- running -----------------------------------------------------------------

    def run_text(
        self,
        args: list[str],
        *,
        stdin: str = "",
        timeout: float = 30.0,
        extra: dict[str, str] | None = None,
    ) -> tuple[int, str, str, float]:
        """One synchronous run: exit code, stdout, stderr and seconds."""
        started = time.monotonic()
        with runtime.counted_start():
            result = subprocess.run(
                [*self.claude, *args],
                check=False,
                input=stdin,
                capture_output=True,
                text=True,
                timeout=timeout,
                cwd=self.project,
                env=self.env(extra),
                start_new_session=True,
            )
        return (
            result.returncode,
            result.stdout,
            result.stderr,
            time.monotonic() - started,
        )


class LeakInRecording(Exception):
    """A recording that was about to be written still names this machine or its owner."""


@contextlib.contextmanager
def test_home_is(config: Path) -> Iterator[None]:
    """Name another throwaway folder as the test home, for the block only.

    A notice that `claude` prints once per configuration folder can only be seen again in
    a fresh folder. The folder still has to be marked and to pass every refusal of
    `check_test_home`; this only changes which folder `ISD_A03_TEST_HOME` names.
    """
    previous = os.environ.get(runtime.TEST_HOME_VAR)
    os.environ[runtime.TEST_HOME_VAR] = str(config)
    try:
        yield
    finally:
        if previous is None:
            os.environ.pop(runtime.TEST_HOME_VAR, None)
        else:
            os.environ[runtime.TEST_HOME_VAR] = previous


def fresh_harness(base: Harness, name: str) -> Harness:
    """A harness with a configuration folder, scratch folder and home of its own.

    Everything is under `base.scratch/fresh/<name>` (made new each time), and the
    configuration folder is marked like the real test home. Run it inside
    `with test_home_is(fresh.test_home):`.
    """
    root = base.scratch / "fresh" / name
    runtime.check_scratch(root)  # before anything under it is deleted
    if root.exists():
        shutil.rmtree(root)  # a folder this function made, under the scratch folder
    config = root / "config"
    config.mkdir(parents=True)
    project = root / "projects" / "demo"
    project.mkdir(parents=True)
    with test_home_is(config):
        runtime.mark_test_home(config)
    return Harness(config, root, base.claude, project)


def save_fixture(name: str, content: str) -> Path:
    """Write a recording, after the same check the tests make, on this machine.

    Nothing is written when the check finds anything, so a leak never reaches the
    working tree, let alone a commit. Writing a recording means this is the recording
    machine, so the machine's own checks are switched on for the call (`machine_checks`,
    which puts the setting back): the programs that run here, the apps installed here, the
    shell, time zone, locale and the names a person gave the computer are read now, and
    none of it is stored.
    """
    with machine_checks():
        text = content if content.endswith("\n") or not content else content + "\n"
        problems = content_problems(name, text, MachineNames.now())
        if problems:
            raise LeakInRecording(f"{name}: " + "; ".join(problems))
        FIXTURES.mkdir(parents=True, exist_ok=True)
        path = FIXTURES / name
        path.write_text(text, encoding="utf-8")
        return path


def save_json(name: str, document: Any, scrubber: Scrubber | None = None) -> Path:
    """Scrub a document, then save it: no JSON recording is written as it came."""
    with machine_checks():  # the default scrubber asks the machine for its names
        cleaner = scrubber if scrubber is not None else Scrubber()
        return save_fixture(name, json.dumps(cleaner.data(document), indent=2))


def record_checks(name: str, stand_in: str, checks: list[Json], extra: Json) -> Path:
    """Save a check script's results, scrubbed, as a fixture so the evidence is checkable."""
    return save_json(name, {"what_ran": stand_in, "checks": checks, **extra})


def jsonl(scrubber: Scrubber, lines: list[str]) -> str:
    """Scrub one stream, joining each streamed text first (`Scrubber.lines`)."""
    return "\n".join(scrubber.lines(lines)) + "\n"


# -- measuring ---------------------------------------------------------------------


def process_table() -> list[dict[str, Any]]:
    """`ps` rows: pid, ppid, pgid, resident memory in KB, and the command's first word."""
    out = subprocess.run(
        ["ps", "-A", "-o", "pid=,ppid=,pgid=,rss=,comm="],
        capture_output=True,
        text=True,
        check=True,
    ).stdout
    rows = []
    for line in out.splitlines():
        parts = line.split(None, 4)
        if len(parts) == 5 and parts[0].isdigit():
            rows.append(
                {
                    "pid": int(parts[0]),
                    "ppid": int(parts[1]),
                    "pgid": int(parts[2]),
                    "rss_kb": int(parts[3]),
                    "comm": Path(parts[4]).name,
                }
            )
    return rows


def group_members(pgid: int) -> list[dict[str, Any]]:
    return [row for row in process_table() if row["pgid"] == pgid]


def _arguments_by_pid() -> dict[int, str]:
    out = subprocess.run(
        ["ps", "-A", "-o", "pid=,command="], capture_output=True, text=True, check=True
    ).stdout
    found: dict[int, str] = {}
    for line in out.splitlines():
        pid, _, command = line.strip().partition(" ")
        if pid.isdigit():
            found[int(pid)] = command
    return found


def process_labels(pgid: int, leader_pid: int) -> list[str]:
    """What the members of a process group are, named so that no name is the machine's.

    `claude` is the leader, `isd` the stand-in for Studio's own server, `child-N` any
    other process, numbered in the order `ps` lists them. The real name of a process says
    which program the owner has (a helper of an app, a plugin's server), so it is never
    recorded: not here, and not by the scrubber, which fails on a name it is not given.
    """
    arguments = _arguments_by_pid()
    labels: list[str] = []
    others = 0
    for row in group_members(pgid):
        if row["pid"] == leader_pid:
            labels.append("claude")
        elif STANDIN.name in arguments.get(row["pid"], ""):
            labels.append("isd")
        else:
            others += 1
            labels.append(f"child-{others}")
    return labels


def group_rss_sum_mb(pgid: int) -> float:
    """Resident set sizes of a process group, added up, in MB.

    A resident size counts every page the process has mapped, including pages that
    other processes share (the system libraries, the runtime's own binary). Adding the
    sizes of several processes counts those pages once in each, so this is an upper
    bound on what the group costs, not the group's footprint.
    """
    return round(float(sum(row["rss_kb"] for row in group_members(pgid))) / 1024, 1)


async def settle(seconds: float) -> None:
    await asyncio.sleep(seconds)


async def collect_for(client: ClaudeProcess, seconds: float) -> list[StreamMessage]:
    """Whatever arrives within `seconds`, without failing if nothing does."""
    end = time.monotonic() + seconds
    got: list[StreamMessage] = []
    while (left := end - time.monotonic()) > 0:
        try:
            message = await client.next_message(left)
        except TimeoutError:
            break
        if message is None:
            break
        got.append(message)
    return got


async def start_client(
    harness: Harness,
    spec: SessionSpec,
    *,
    log: str | None = None,
    extra_env: dict[str, str] | None = None,
    home: Path | None = None,
) -> ClaudeProcess:
    client = ClaudeProcess(
        build_argv(spec),
        env=harness.env(extra_env, home=home),
        cwd=spec.cwd,
        log_path=harness.raw(log) if log else None,
    )
    await client.start()
    runtime.count_start()  # after the spawn: a start that failed was not a start
    return client


Step = Callable[[], Awaitable[None]]
