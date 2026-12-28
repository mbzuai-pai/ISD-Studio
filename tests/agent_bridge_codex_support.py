"""What the tests of the Codex adapter share: a host, and the fake ``codex`` they start.

Nothing here starts a real ``codex``. The adapter is pointed at ``agent_bridge_fake_codex.py``
through ``launch_prefix`` (a script is not a program on Windows) and told what each turn
does through files in the state folder that the fake reads.

Three things keep it that way, because a program found on the runner's ``PATH`` or in the
account's home is the one thing these tests must never reach (the review of pull request
174 saw one of them run the real ``codex`` under a deliberate break):

* the environment the fake gets has a ``PATH`` with nothing in it, and a ``HOME`` and a
  ``CODEX_HOME`` inside the test's folder (``isolated_environment``);
* a run that includes a test of the Codex adapter has the test process's own ``HOME`` (and
  ``USERPROFILE`` and ``CODEX_HOME``) in a folder of the tests from its first test to its
  last, so that a fixture of a wider scope or a thread a test left behind has it too;
* for the whole of such a run, every route by which this interpreter starts a program
  refuses any program but the test interpreter, one under the tests' temporary folder, and
  the process layer's ``ps`` and ``sysctl``, when the code that asks belongs to a test of the
  adapter (``codex_tests_start_only_the_fake`` and the hook in ``conftest.py``, which use
  ``refuse_other_starts`` and ``running_a_codex_test``). That is such a test's setup, body and
  teardown, with the fixtures of every scope built or torn down there, every thread that such
  code started, for as long as the thread lives, and every piece of work that it handed to a
  thread pool, whoever made the pool. A run also holds other tests, which start programs of
  their own, so the refusal is not for every line of the run;
* ``test_agent_bridge_codex_isolation.py`` tests both, including that a ``codex`` found by
  every route of the adapter's search is refused.

**What is refused:** ``subprocess.Popen`` (so ``subprocess.run`` and asyncio's subprocesses
too), whether the program is the first argument or ``executable=``; ``os.posix_spawn`` and
``os.posix_spawnp``; ``os.system``; the ``os.spawn*`` family; and the ``os.exec*`` family
(from a forked child, which then ends). **What is not:** a child of the test interpreter
(``multiprocessing``, an interpreter the test starts and its own code) is not guarded;
nor is a thread started below ``threading`` (by ``_thread`` or a C library), work handed to a
long-lived thread by other means than a ``ThreadPoolExecutor`` (a queue of one's own, say),
or what runs while pytest imports the test modules. Two corners of the covered routes are
open too: a done-callback on work in a pool whose thread other code made (it runs after the
submitter's mark is lifted), and the teardown of a session-scoped or package-scoped fixture
of a Codex module when the last test of the run is another module's. Anything registered
with ``atexit`` runs unguarded, after the run. A program found through the user database
(``pwd.getpwuid(...).pw_dir``, ``~user``) is not guarded against either: that gives the
account's home whatever ``HOME`` says. A child inherits the stand-in home, and that is all
that stops it.
"""

import asyncio
import concurrent.futures
import contextlib
import json
import os
import signal
import subprocess
import sys
import threading
from collections.abc import Callable, Iterator, Mapping
from pathlib import Path
from typing import Any

import pytest
from agent_bridge_contract import Stream, secrets, spec, turn
from agent_bridge_process_support import (
    ON_WINDOWS,
    Cleanup,
    runtime_environment,
    wait_until,
)
from test_agent_bridge_host import make_host

from isd_agent_bridge import (
    ApprovalKind,
    ApprovalRequest,
    BridgeEvent,
    BridgeHost,
    Capabilities,
    SessionInfo,
)
from isd_agent_bridge.codex import CodexAdapter
from isd_agent_bridge.process import COMMAND, RuntimeProcess

if not ON_WINDOWS:
    from isd_agent_bridge.process import _posix

FAKE_CODEX = Path(__file__).with_name("agent_bridge_fake_codex.py")


HOME_VARIABLES = ("HOME", "USERPROFILE", "CODEX_HOME")

# Who is asking: a test of the Codex adapter, or not. The main thread is a Codex test's while
# the hook in conftest says so. A thread made directly keeps what the thread that started it
# was, for as long as it lives. A thread of a pool works for whoever hands it the work, which
# may be another test than the one that made it, so each piece of work carries the answer of
# the thread that submitted it. ``refuse_other_starts`` does both.
_THREAD_MARK = "_of_a_codex_test"
_main_thread_runs_a_codex_test = False


def of_a_codex_test() -> bool:
    thread = threading.current_thread()
    if thread is threading.main_thread():
        return _main_thread_runs_a_codex_test
    return thread_answers(thread)


def thread_answers(thread: threading.Thread) -> bool:
    """What a thread other than the main one is taken to be when it asks now."""
    return bool(getattr(thread, _THREAD_MARK, False))


@contextlib.contextmanager
def _asking_as(codex: bool) -> Iterator[None]:
    """This thread answers ``codex`` for one piece of work, and then as before."""
    thread = threading.current_thread()
    before = thread_answers(thread)
    setattr(thread, _THREAD_MARK, codex)
    try:
        yield
    finally:
        setattr(thread, _THREAD_MARK, before)


@contextlib.contextmanager
def running_a_codex_test(running: bool = True) -> Iterator[None]:
    """What the main thread runs inside this is (or is not) a test of the Codex adapter."""
    global _main_thread_runs_a_codex_test
    before, _main_thread_runs_a_codex_test = _main_thread_runs_a_codex_test, running
    try:
        yield
    finally:
        _main_thread_runs_a_codex_test = before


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


# The tools the process layer reads the process table and the boot session with, by the
# paths it starts them at.
PROCESS_LAYER_TOOLS = frozenset({"/bin/ps", "/usr/bin/ps", "/usr/sbin/sysctl"})


def start_is_allowed(program: str | Path, tests_folder: Path) -> bool:
    """Whether a test of the Codex adapter may start ``program``.

    Only the interpreter that runs the tests (the fake is a script it runs), a file under the
    tests' temporary folder, and the system's ``ps`` and ``sysctl``, which the process
    layer starts to read the process table. A ``codex`` on the runner's ``PATH``, in the
    account's home or in an installer's folder is none of these.
    """
    text = str(program)
    if text in PROCESS_LAYER_TOOLS:
        return True
    if os.sep not in text and (os.altsep is None or os.altsep not in text):
        return False  # a bare name is left to the PATH, which may hold the runner's program
    interpreter = Path(sys.executable)
    try:
        resolved = Path(text).resolve()
        return resolved == interpreter.resolve() or (
            tests_folder.resolve() in resolved.parents
        )
    except OSError:
        return False


def refuse_other_starts(monkeypatch: pytest.MonkeyPatch, tests_folder: Path) -> None:
    """Make every route by which this interpreter starts a program check ``start_is_allowed``.

    It checks what a test of the Codex adapter asks for (``of_a_codex_test``) and lets the
    rest through untouched, so it can stay in place for a whole run. The module's docstring says which routes: ``subprocess.Popen`` (the first argument and
    ``executable=``), ``os.posix_spawn``, ``os.posix_spawnp``, ``os.system``, the
    ``os.spawn*`` family and the ``os.exec*`` family. In a forked child the exec family ends
    the child (code 126) instead of raising, since an exception there would go on running
    the test in the child.
    """
    refused = (
        "a test of the Codex adapter tried to start {program} by {route}, which is "
        "neither the test interpreter, a file under the tests' folder, nor a system "
        "tool the process layer uses"
    )
    main_process = os.getpid()

    real_start: Any = threading.Thread.start

    def start(thread: threading.Thread) -> None:
        setattr(thread, _THREAD_MARK, of_a_codex_test())
        real_start(thread)

    monkeypatch.setattr(threading.Thread, "start", start)

    # ``loop.run_in_executor`` and ``asyncio.to_thread`` hand their work to ``submit``
    real_submit: Any = concurrent.futures.ThreadPoolExecutor.submit

    def submit(
        pool: concurrent.futures.ThreadPoolExecutor,
        work: Callable[..., Any],
        /,
        *args: Any,
        **options: Any,
    ) -> Any:
        asked = of_a_codex_test()

        def as_asked(*its_args: Any, **its_options: Any) -> Any:
            with _asking_as(asked):
                return work(*its_args, **its_options)

        return real_submit(pool, as_asked, *args, **options)

    monkeypatch.setattr(concurrent.futures.ThreadPoolExecutor, "submit", submit)

    def check(program: Any, route: str, *, exec_family: bool = False) -> None:
        if not of_a_codex_test():
            return
        text = os.fsdecode(program)
        if start_is_allowed(text, tests_folder):
            return
        message = refused.format(program=text, route=route)
        if exec_family and os.getpid() != main_process:
            os.write(2, (message + "\n").encode())
            os._exit(126)
        raise AssertionError(message)

    real_init: Any = subprocess.Popen.__init__

    def popen(self: Any, args: Any, *rest: Any, **options: Any) -> None:
        if not of_a_codex_test():  # before ``args`` is looked at: it may be read once
            real_init(self, args, *rest, **options)
            return
        first = (
            args if isinstance(args, str | bytes | os.PathLike) else next(iter(args))
        )
        check(first, "subprocess.Popen")
        executable = options.get("executable")
        if executable is None and len(rest) >= 2:
            executable = rest[1]  # Popen(args, bufsize, executable, ...)
        if executable is not None:
            check(executable, "subprocess.Popen(executable=)")
        real_init(self, args, *rest, **options)

    monkeypatch.setattr(subprocess.Popen, "__init__", popen)

    real_system: Any = os.system

    def refuse_system(command: Any) -> int:
        if not of_a_codex_test():
            return int(real_system(command))
        raise AssertionError(
            refused.format(program=os.fsdecode(command), route="os.system")
        )

    monkeypatch.setattr(os, "system", refuse_system)

    def wrap(name: str, route: str, *, exec_family: bool = False) -> None:
        real = getattr(os, name, None)
        if real is None:  # not on this system
            return

        def guarded(program: Any, *args: Any, **options: Any) -> Any:
            check(program, route, exec_family=exec_family)
            return real(program, *args, **options)

        monkeypatch.setattr(os, name, guarded)

    for name in ("posix_spawn", "posix_spawnp"):
        wrap(name, f"os.{name}")
    for name in ("spawnv", "spawnve", "spawnvp", "spawnvpe"):
        # spawn*(mode, file, ...): the program is the second argument
        real_spawn = getattr(os, name, None)
        if real_spawn is None:
            continue

        def guarded_spawn(
            mode: int,
            program: Any,
            *args: Any,
            _real: Any = real_spawn,
            _name: str = name,
            **options: Any,
        ) -> Any:
            check(program, f"os.{_name}")
            return _real(mode, program, *args, **options)

        monkeypatch.setattr(os, name, guarded_spawn)
    for name in ("execv", "execve", "execvp", "execvpe"):
        wrap(name, f"os.{name}", exec_family=True)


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

    def next_turn_runs_a_command(self) -> None:
        # the fake stops it with its own process, and reports neither end
        self.play({"command": True, "seconds": 60})

    def next_turn_leaves_a_command_running(self) -> None:
        self.play({"command": True, "seconds": 60, "outlives_turn": True})

    async def command_is_under_way(self, session_id: str) -> None:
        if not ON_WINDOWS:  # its group is found and on record as a command's
            await wait_until(lambda: bool(self.events("command")), what="the command")
            await command_recorded(self, self.adapter, session_id)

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


def every_preset(monkeypatch: pytest.MonkeyPatch) -> None:
    """Report ``project`` and ``full`` whatever the system, for a test of what follows.

    The adapter reports each only where it was tried (macOS) and refuses it elsewhere, so a
    test that changes to one of them would pass or fail with the machine it runs on.
    """
    real = CodexAdapter.capabilities

    async def capabilities(self: CodexAdapter) -> Capabilities:
        reported = await real(self)
        return reported.model_copy(update={"project_preset": True, "full_preset": True})

    monkeypatch.setattr(CodexAdapter, "capabilities", capabilities)


def recorded_groups(adapter: CodexAdapter, session_id: str) -> list[int]:
    """The IDs of the command groups recorded for a session."""
    return [group.pgid for group in adapter.registry.commands(session_id)]


async def command_recorded(
    fake: "FakeCodex", adapter: CodexAdapter, session_id: str
) -> int:
    """Wait until the group of the command last started is recorded as a command's, and
    return its process ID. Neither is so at once: ``command.started`` waits for no look at
    the process table, and a group that is found before its command is announced is a
    helper's until it has been written again (ADR 0005)."""
    command = int(fake.events("command")[-1]["pid"])
    await wait_until(
        lambda: any(
            g.pgid == command and g.kind == COMMAND
            for g in adapter.registry.commands(session_id)
        ),
        what="the record of the command's group",
    )
    return command


async def end_app_server_with_its_command_recorded(
    fake: "FakeCodex", adapter: CodexAdapter, session_id: str
) -> int:
    """End the app-server as a crash does, once the command it last started is recorded,
    and return the command's process ID. Not on a clock (``die_after``): a command whose
    group no look has seen when the app-server goes is not found (ADR 0005, "The window")."""
    command = await command_recorded(fake, adapter, session_id)
    os.kill(server_pids(fake)[-1], signal.SIGKILL)  # type: ignore[attr-defined,unused-ignore]
    return command


def answer_within(adapter: CodexAdapter, session_id: str, seconds: float) -> None:
    """From here on, give the session's app-server ``seconds`` to answer a request.

    Not from the start, as ``opened(request_timeout=...)`` would: opening a session starts
    the stand-in and asks it several things, which takes a loaded machine longer than a
    test of an unanswered request wants to wait. A process that the session starts
    afterwards has the usual limit."""
    link = adapter._sessions[session_id]._link
    assert link is not None and link.server is not None
    link.server.request_timeout = seconds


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


def not_yet_written(
    monkeypatch: pytest.MonkeyPatch,
) -> tuple[asyncio.Event, asyncio.Event]:
    """The next answer sets out, and reaches the runtime only when the second is set."""
    set_out, take = asyncio.Event(), asyncio.Event()
    send = RuntimeProcess.send

    async def held(process: RuntimeProcess, line: bytes) -> None:
        if b'"result"' in line:
            set_out.set()
        if set_out.is_set():  # what comes after it waits behind it, as in the one queue
            await take.wait()
        await send(process, line)

    monkeypatch.setattr(RuntimeProcess, "send", held)
    return set_out, take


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
