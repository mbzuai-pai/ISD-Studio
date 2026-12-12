"""What the tests of the Codex adapter share: a host, and the fake ``codex`` they start.

Nothing here starts a real ``codex``. The adapter is pointed at ``agent_bridge_fake_codex.py``
through ``launch_prefix`` (a script is not a program on Windows) and told what each turn
does through files in the state folder that the fake reads.

Three things keep it that way, because a program found on the runner's ``PATH`` or in the
account's home is the one thing these tests must never reach (the review of pull request
174 saw one of them run the real ``codex`` under a deliberate break):

* the environment the fake gets has a ``PATH`` with nothing in it, and a ``HOME`` and a
  ``CODEX_HOME`` inside the test's folder (``isolated_environment``);
* the tests of the Codex adapter run with the test process's own ``HOME`` in a folder of the
  tests as well, and with ``subprocess.Popen``, through which every program this process
  starts goes, refusing any program but the test interpreter, one under the tests' temporary
  folder, and the process layer's ``ps`` and ``sysctl`` (``codex_tests_start_only_the_fake``
  in ``conftest.py``, which uses ``start_is_allowed``);
* ``test_agent_bridge_codex_isolation.py`` tests both, including that a ``codex`` found by
  every route of the adapter's search is refused.
"""

import json
import sys
from collections.abc import Callable, Mapping
from pathlib import Path
from typing import Any

from agent_bridge_contract import Stream, secrets, spec, turn
from agent_bridge_process_support import ON_WINDOWS, Cleanup, runtime_environment
from test_agent_bridge_host import make_host

from isd_agent_bridge import (
    ApprovalKind,
    ApprovalRequest,
    BridgeEvent,
    BridgeHost,
    SessionInfo,
)
from isd_agent_bridge.codex import CodexAdapter

if not ON_WINDOWS:
    from isd_agent_bridge.process import _posix

FAKE_CODEX = Path(__file__).with_name("agent_bridge_fake_codex.py")


HOME_VARIABLES = ("HOME", "USERPROFILE", "CODEX_HOME")


def isolated_environment(tmp_path: Path) -> dict[str, str]:
    """What the fake ``codex`` is started with: nothing of the runner's own ``PATH`` or home.

    ``PATH`` names one empty folder, and the fake is started by its absolute interpreter, so
    nothing on the runner's ``PATH`` can be found by a search. ``HOME`` and ``CODEX_HOME`` are
    folders of the test: a program that wrote to its home writes there.
    """
    home = tmp_path / "home"
    codex_home = tmp_path / "codex-home"
    nothing = tmp_path / "empty-path"
    for folder in (home, codex_home, nothing):
        folder.mkdir(parents=True, exist_ok=True)
    env = {
        name: value
        for name, value in runtime_environment().items()
        if name not in ("PATH", "HOME")
    }
    env.update(
        PATH=str(nothing),
        HOME=str(home),
        USERPROFILE=str(home),
        CODEX_HOME=str(codex_home),
    )
    return env


# The tools the process layer reads the process table and the boot session with, by name.
PROCESS_LAYER_TOOLS = frozenset({"ps", "sysctl"})


def start_is_allowed(program: str | Path, tests_folder: Path) -> bool:
    """Whether a test of the Codex adapter may start ``program``.

    Only the interpreter that runs the tests (the fake is a script it runs), a file under the
    tests' temporary folder, and ``ps`` and ``sysctl`` by their bare names, which the process
    layer starts to read the process table. A ``codex`` on the runner's ``PATH``, in the
    account's home or in an installer's folder is none of these.
    """
    text = str(program)
    if text in PROCESS_LAYER_TOOLS:
        return True
    interpreter = Path(sys.executable)
    try:
        resolved = Path(text).resolve()
        return resolved == interpreter.resolve() or (
            tests_folder.resolve() in resolved.parents
        )
    except OSError:
        return False


def environment_is_isolated(env: Mapping[str, str], tmp_path: Path) -> bool:
    """True if ``env`` holds a home and a ``PATH`` that lie in the test's folder."""
    base = tmp_path.resolve()
    return all(
        Path(env[name]).resolve() == base or base in Path(env[name]).resolve().parents
        for name in ("HOME", "CODEX_HOME", "PATH")
    )


class FakeCodex:
    """A folder the fake ``codex`` reads and writes, an adapter on it, and the means to script it."""

    def __init__(
        self,
        tmp_path: Path,
        *,
        environment: dict[str, str] | None = None,
        script: Path = FAKE_CODEX,
        **options: Any,
    ) -> None:
        self.state = tmp_path / "fake-codex-state"
        self.state.mkdir(parents=True, exist_ok=True)
        # what the fake started, held by number and start token from when it was first seen
        self.held = Cleanup()
        self._adopted: set[int] = set()
        extra = environment or {}
        self.tmp_path = tmp_path
        env = self.environment = {
            **isolated_environment(tmp_path),
            "FAKE_CODEX_STATE": str(self.state),
            "REPLAY_STATE": str(self.state),
            **extra,
        }
        base = make_host(tmp_path / "data")
        host = BridgeHost(
            data_dir=base.data_dir,
            tokens=base.tokens,
            authorize=base.authorize,
            workspace_approvals=base.workspace_approvals,
            references=base.references,
            runs=base.runs,
            mcp_command=base.mcp_command,
            child_environment=lambda: dict(env),
        )
        host.data_dir.mkdir(parents=True, exist_ok=True)
        options.setdefault("temp_root", tmp_path / "tmp")
        self.adapter = CodexAdapter(
            host,
            executable=Path(sys.executable),
            launch_prefix=(str(script),),
            **options,
        )

    # ---- scripting: the Harness protocol of the contract suite ---------------------

    def play(self, *steps: dict[str, Any]) -> None:
        with (self.state / "script.jsonl").open("a", encoding="utf-8") as handle:
            handle.write(json.dumps({"steps": list(steps)}) + "\n")

    def next_turn_says(self, text: str) -> None:
        self.play({"say": text})

    def next_turn_asks(self, kind: ApprovalKind) -> None:
        self.play({"ask": kind}, {"say": "done"})

    def next_turn_does_not_end(self) -> None:
        self.play({"hang": True})

    # ---- what the fake did ---------------------------------------------------------

    def log(self) -> list[dict[str, Any]]:
        path = self.state / "log.jsonl"
        if not path.exists():
            return []
        entries = [json.loads(line) for line in path.read_text().splitlines() if line]
        self._adopt(entries)
        return entries

    def _adopt(self, entries: list[dict[str, Any]]) -> None:
        """Hold each process the fake says it started, if the number is still that process's.

        A process that started later than its own log line, give or take the clocks' slack,
        is not the one the line is about: its number was reused.
        """
        if ON_WINDOWS:
            return  # the job of each runtime ends what it started
        for entry in entries:
            pid = entry.get("pid")
            if entry.get("event") not in (
                "started",
                "command",
                "helper",
                "later",
            ) or not isinstance(pid, int):
                continue
            if pid in self._adopted:
                continue
            self._adopted.add(pid)
            began = _posix.start_time(pid)
            if began is not None and began <= float(entry["time"]) + 2.0:
                self.held.process(pid)

    def received(self, method: str) -> list[dict[str, Any]]:
        return [
            entry["params"]
            for entry in self.log()
            if entry.get("event") == "received" and entry.get("method") == method
        ]

    def events(self, name: str) -> list[dict[str, Any]]:
        return [entry for entry in self.log() if entry.get("event") == name]

    def where(
        self, predicate: Callable[[dict[str, Any]], bool]
    ) -> list[dict[str, Any]]:
        return [entry for entry in self.log() if predicate(entry)]


async def opened(
    tmp_path: Path,
    *,
    environment: dict[str, str] | None = None,
    session: Any = None,
    **options: Any,
) -> tuple[FakeCodex, CodexAdapter, SessionInfo, Stream]:
    fake = FakeCodex(tmp_path, environment=environment, **options)
    one = session or spec(tmp_path)
    info = await fake.adapter.start(one, secrets())
    return fake, fake.adapter, info, Stream(fake.adapter, info.session_id)


def recorded_groups(adapter: CodexAdapter, session_id: str) -> list[int]:
    """The IDs of the command groups recorded for a session."""
    return [group.pgid for group in adapter.registry.commands(session_id)]


def kinds(events: list[BridgeEvent]) -> list[str]:
    return [event.kind for event in events]


def only(events: list[BridgeEvent], kind: str) -> list[BridgeEvent]:
    return [event for event in events if event.kind == kind]


def server_pids(fake: FakeCodex) -> list[int]:
    return [int(entry["pid"]) for entry in fake.events("started")]


def cleanup(fake: FakeCodex) -> None:
    """End what the fake started and is still alive: only what it can still tell is the same process."""
    fake.log()  # holds what was not seen yet
    fake.held.end_all()


async def ask(
    fake: FakeCodex,
    adapter: CodexAdapter,
    info: SessionInfo,
    stream: Stream,
    *steps: dict[str, Any],
) -> ApprovalRequest:
    fake.play(*steps)
    await adapter.send(info.session_id, turn("go"))
    asked = await stream.kind("approval.requested")
    return ApprovalRequest.model_validate(asked.data)
