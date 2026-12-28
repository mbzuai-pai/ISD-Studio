"""The process layer: pipes under any event loop, and stopping a runtime (ADR 0002, section 3).

A stand-in runtime plays Codex's app-server (``agent_bridge_fake_runtime.py``); no test
starts a real ``codex`` or ``claude``. The tests that need one system are skipped on the
others and run in the bridge's job on each (``.github/workflows/``).
"""

import asyncio
import contextlib
import ctypes
import json
import os
import queue
import signal
import subprocess
import sys
import textwrap
import threading
import time
import weakref
from collections.abc import Callable
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest
from agent_bridge_process_support import (
    FAKE_RUNTIME,
    ON_WINDOWS,
    TIMEOUT,
    Cleanup,
    describe,
    forbid_signals,
    process_is_alive,
    runtime_environment,
    scenario,
    signal_state,
    start_fake,
    wait_until,
)

from isd_agent_bridge.process import (
    EXIT_GRACE,
    INTERRUPT_GRACE,
    CommandGroup,
    InputClosed,
    LineTooLong,
    Outgoing,
    ProcessError,
    RuntimeProcess,
    UnsupportedExecutable,
    _windows,
    check_executable,
)
from isd_agent_bridge.process import runtime as runtime_module

if not ON_WINDOWS:
    from isd_agent_bridge.process import _posix


@pytest.fixture
def cleanup() -> Any:
    """What a test started, held as objects; whatever is left of it is ended afterwards."""
    held = Cleanup()
    yield held
    held.end_all()


# ---- pipes under every event loop ------------------------------------------------


class NoSubprocessLoop(asyncio.SelectorEventLoop):
    """A loop that cannot start a subprocess, as the selector loop cannot on Windows."""

    async def subprocess_exec(self, *args: Any, **kwargs: Any) -> Any:
        raise NotImplementedError("this loop has no subprocesses")


LOOPS: list[Callable[[], asyncio.AbstractEventLoop]] = [
    asyncio.new_event_loop,
    NoSubprocessLoop,
]
if ON_WINDOWS:
    LOOPS.append(asyncio.ProactorEventLoop)  # type: ignore[attr-defined,unused-ignore]


@pytest.mark.parametrize(
    "make_loop", LOOPS, ids=["default", "no-subprocess", "proactor"][: len(LOOPS)]
)
def test_a_runtime_talks_over_its_pipes_under_any_loop(
    make_loop: Callable[[], asyncio.AbstractEventLoop],
    tmp_path: Path,
    cleanup: Cleanup,
) -> None:
    async def body() -> None:
        fake = await start_fake(tmp_path, cleanup)
        await fake.say("hello")
        assert await fake.next() == {"event": "echo", "line": "hello"}
        stopped = await fake.process.stop()
        assert stopped.outcome == "exited"

    with asyncio.Runner(loop_factory=make_loop) as runner:
        runner.run(asyncio.wait_for(body(), TIMEOUT))


@scenario
async def test_input_and_output_are_lines_whatever_the_chunks(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    fake = await start_fake(tmp_path, cleanup)
    await fake.process.send(b"one\ntw")  # a line and the start of the next
    await fake.process.send(b"o\r\nthree\n")
    assert [(await fake.next())["line"] for _ in range(3)] == ["one", "two", "three"]
    await fake.process.stop()


@scenario
async def test_a_line_over_the_limit_is_dropped_and_reported_and_the_next_one_comes(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    fake = await start_fake(tmp_path, cleanup, max_line=1000)
    await fake.say("big 5000")
    await fake.say("after")
    with pytest.raises(LineTooLong):
        await fake.next()
    assert (await fake.next())["line"] == "after"
    await fake.process.stop()


@scenario
async def test_a_line_just_under_the_limit_comes_whole(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    fake = await start_fake(tmp_path, cleanup, max_line=1000)
    await fake.say("big 900")
    assert await fake.raw() == b"x" * 900
    await fake.process.stop()


@scenario
async def test_the_limit_is_on_the_content_of_a_line_not_its_line_ending(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    fake = await start_fake(tmp_path, cleanup, max_line=1000)
    await fake.say("big 1000")  # 1000 bytes and a line ending: exactly the limit
    await fake.say("big 1001")
    await fake.say("after")
    assert await fake.raw() == b"x" * 1000
    with pytest.raises(LineTooLong):
        await fake.next()
    assert (await fake.next())["line"] == "after"
    await fake.process.stop()


@scenario
async def test_a_write_that_fails_in_a_way_no_pipe_does_breaks_the_input_not_the_thread(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    fake = await start_fake(tmp_path, cleanup)
    not_bytes: Any = "text, which a binary pipe cannot take"
    with pytest.raises(InputClosed):
        await fake.process.send(not_bytes)
    assert not fake.process.input_open
    with pytest.raises(InputClosed):  # and nothing waits for the answer for ever
        await fake.process.send(b"more\n")
    await fake.process.stop()


@scenario
async def test_the_layer_closes_its_ends_of_the_pipes_when_they_end(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    fake = await start_fake(tmp_path, cleanup)
    await fake.process.stop()
    assert await fake.process.output_ended()
    popen = fake.process._popen
    await wait_until(
        lambda: (
            bool(popen.stdout and popen.stdout.closed)
            and bool(popen.stderr and popen.stderr.closed)
            and bool(popen.stdin and popen.stdin.closed)
        ),
        what="the pipes' close",
    )


@scenario
async def test_a_runtime_that_has_ended_keeps_none_of_its_threads(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    # From Python 3.13 a thread object that is kept keeps its stack too, and a service
    # that runs for weeks starts many runtimes. Nothing here asks a thread is_alive(),
    # which would give the stack back and hide the fault.
    before = set(threading.enumerate())
    fake = await start_fake(tmp_path, cleanup)
    threads = [
        weakref.ref(thread)
        for thread in set(threading.enumerate()) - before
        if thread.name.startswith(("isd-out-", "isd-err-", "isd-in-", "isd-wait-"))
    ]
    assert len(threads) == 4
    await fake.process.stop()
    assert await fake.process.output_ended()
    # the runtime's object is still here; its threads are not
    await wait_until(
        lambda: all(thread() is None for thread in threads), what="the threads' end"
    )


@scenario
@pytest.mark.skipif(
    ON_WINDOWS, reason="a process in a session of its own holds the pipe"
)
async def test_a_process_that_keeps_the_output_open_makes_output_ended_false(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    # A command that outlives the runtime and kept its standard output: the output does
    # not end with the runtime, and a False from output_ended says nothing of the runtime.
    fake = await start_fake(tmp_path, cleanup, "--hold-stdout")
    holder = fake.started("holder")
    report = await fake.process.stop(grace=0.5)
    assert report.outcome == "exited" and fake.process.exited
    assert report.output_ended is False
    assert process_is_alive(holder)
    cleanup.end_all()  # ends the holder, which closes the pipe
    assert await fake.process.output_ended()


@scenario
async def test_standard_error_is_kept_apart_and_only_its_end(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    fake = await start_fake(tmp_path, cleanup)
    await fake.say("err something went wrong")
    await fake.say("stderr-flood 300000")
    assert (await fake.next())["event"] == "flooded"
    await wait_until(
        lambda: fake.process.stderr_tail().endswith("END\n"), what="the flood"
    )
    tail = fake.process.stderr_tail()
    assert len(tail) <= 64 * 1024 + 4096
    assert "something went wrong" not in tail  # the end is kept, not the start
    await fake.process.stop()


@scenario
async def test_the_runtime_gets_the_environment_given_and_nothing_of_ours(
    tmp_path: Path, cleanup: Cleanup, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("ISD_PARENT_ONLY", "leaks")
    fake = await start_fake(
        tmp_path, cleanup, env={**runtime_environment(), "ISD_GIVEN": "yes"}
    )
    await fake.say("env ISD_GIVEN")
    assert (await fake.next())["value"] == "yes"
    await fake.say("env ISD_PARENT_ONLY")
    assert (await fake.next())["value"] is None
    await fake.process.stop()


@scenario
async def test_the_exit_code_and_the_end_of_the_output_are_seen(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    fake = await start_fake(tmp_path, cleanup)
    await fake.say("exit 3")
    assert await fake.process.wait() == 3
    assert await fake.process.output_ended()
    assert fake.process.exited
    assert [line async for line in fake.process.lines()] == []


@scenario
async def test_nothing_can_be_sent_after_the_input_closes_or_the_runtime_exits(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    fake = await start_fake(tmp_path, cleanup, "--ignore-eof", "--ignore-term")
    fake.process.close_input()
    assert not fake.process.input_open
    with pytest.raises(InputClosed):
        await fake.process.send(b"late\n")
    fake.process.close_input()  # closing twice is harmless
    other = await start_fake(tmp_path, cleanup)
    await other.say("exit 0")
    await other.process.wait()
    with pytest.raises(InputClosed):
        for _ in range(3):  # the break shows on a write or two
            await other.process.send(b"x" * 70000 + b"\n")
    await fake.process.stop(grace=0.2)


@scenario
async def test_a_runtime_that_cannot_start_is_a_process_error(tmp_path: Path) -> None:
    with pytest.raises(ProcessError):
        await RuntimeProcess.start(
            [str(tmp_path / "no-such-program")], cwd=tmp_path, env=runtime_environment()
        )
    with pytest.raises(ProcessError):
        await RuntimeProcess.start(
            [sys.executable], cwd=Path("relative"), env=runtime_environment()
        )
    with pytest.raises(ProcessError):
        await RuntimeProcess.start([], cwd=tmp_path, env=runtime_environment())


def test_a_windows_batch_file_is_refused_because_cmd_would_parse_its_arguments() -> (
    None
):
    for name in ("codex.cmd", "C:\\tools\\CODEX.BAT", "codex.CMD"):
        with pytest.raises(UnsupportedExecutable):
            check_executable(name, windows=True)
    check_executable("codex.exe", windows=True)
    check_executable("codex", windows=True)
    check_executable("codex.cmd", windows=False)  # a file name like any other there


# ---- stopping --------------------------------------------------------------------


@scenario
async def test_a_runtime_that_exits_when_asked_ends_its_command_and_is_not_killed(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    fake = await start_fake(tmp_path, cleanup, "--command")
    assert process_is_alive(fake.command)
    report = await fake.process.stop(grace=EXIT_GRACE)
    assert report.outcome == "exited"
    assert report.returncode is not None
    assert report.output_ended
    assert report.commands_ended == () and report.commands_left == ()
    await wait_until(
        lambda: not process_is_alive(fake.command), what="the command's end"
    )


@pytest.mark.parametrize("breaks_at", [None, 0, 1, 2, 3])
def test_a_line_says_that_the_runtime_can_have_it_before_its_newline_goes(
    breaks_at: int | None,
) -> None:
    """And no longer says so where the newline could not go, or any step before it."""
    line = Outgoing(b"answer\n")
    steps: list[tuple[bytes, bool]] = []

    def step(data: bytes = b"flush") -> None:
        steps.append((data, line.handed))
        if breaks_at == len(steps) - 1:
            raise BrokenPipeError

    ends: list[str] = []
    waiting: queue.Queue[tuple[bytes, None] | None] = queue.Queue()
    waiting.put((line, None))
    waiting.put(None)
    RuntimeProcess._write_input(
        cast(
            RuntimeProcess,
            SimpleNamespace(
                _popen=SimpleNamespace(
                    stdin=SimpleNamespace(write=step, flush=step, close=lambda: None)
                ),
                _input=waiting,
                _input_broken=False,
                _post=lambda does, *_: ends.append(does.__name__),
            ),
        )
    )
    whole = [
        (b"answer", False),
        (b"flush", False),
        (b"\n", True),
        (b"flush", True),
    ]
    assert steps == whole[: 4 if breaks_at is None else breaks_at + 1]
    assert line.handed == (breaks_at is None)
    assert ends == ["_succeed" if breaks_at is None else "_fail"]


@scenario
async def test_a_line_does_not_say_that_the_runtime_can_have_it_while_its_write_waits(
    tmp_path: Path,
) -> None:
    """Nor where the input was closed before it."""
    reads_later = "import sys, time; time.sleep(2); sys.stdin.buffer.read()"
    process = await RuntimeProcess.start(
        [sys.executable, "-c", reads_later], cwd=tmp_path, env=runtime_environment()
    )
    try:
        long, after = Outgoing(b"x" * 400_000 + b"\n"), Outgoing(b"after\n")
        writing = asyncio.gather(process.send(long), process.send(after))
        await asyncio.sleep(0.2)  # the pipe is full: neither line is whole
        assert not long.handed and not after.handed and not writing.done()
        await writing
        assert long.handed and after.handed
        process.close_input()
        late = Outgoing(b"late\n")
        with pytest.raises(InputClosed):
            await process.send(late)
        assert not late.handed
    finally:
        await process.stop()


@scenario
async def test_a_runtime_that_ignores_its_closed_input_is_asked_again_by_signal(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    # On macOS and Linux the input is closed and the group gets SIGTERM, one right after
    # the other (the sequence A02 tested); Windows has no signal, so only the force is left.
    fake = await start_fake(tmp_path, cleanup, "--command", "--ignore-eof")
    report = await fake.process.stop(grace=EXIT_GRACE)
    assert report.outcome == ("killed" if ON_WINDOWS else "exited")
    assert not process_is_alive(fake.process.pid)
    await wait_until(
        lambda: not process_is_alive(fake.command), what="the command's end"
    )


@scenario
async def test_a_runtime_that_ignores_both_requests_is_killed_after_the_grace_period(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    fake = await start_fake(tmp_path, cleanup, "--ignore-eof", "--ignore-term")
    report = await fake.process.stop(grace=0.5)
    assert report.outcome == "killed"
    assert 0.5 <= report.waited < 30.5  # not before the grace, and not at any time
    assert not process_is_alive(fake.process.pid)
    assert report.output_ended


@scenario
async def test_recorded_command_groups_are_ended_after_a_kill_and_the_others_are_not_found(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    # A command is in a session of its own, so killing the runtime's group does not reach
    # it, unless the bridge recorded its group (ADR 0002, section 3). On Windows the job
    # holds the command, so it ends either way.
    recorded = await start_fake(
        tmp_path, cleanup, "--command", "--ignore-eof", "--ignore-term"
    )
    unrecorded = await start_fake(
        tmp_path, cleanup, "--command", "--ignore-eof", "--ignore-term"
    )
    report = await recorded.process.stop(
        grace=0.3, command_groups=[CommandGroup.capture(recorded.command)]
    )
    assert report.outcome == "killed"
    if not ON_WINDOWS:
        assert report.commands_ended == (recorded.command,)
    await wait_until(
        lambda: not process_is_alive(recorded.command), what="the recorded command"
    )
    other = await unrecorded.process.stop(grace=0.3)
    assert other.outcome == "killed"
    if ON_WINDOWS:
        await wait_until(
            lambda: not process_is_alive(unrecorded.command), what="the command"
        )
    else:
        assert process_is_alive(unrecorded.command)  # the known gap: not recorded


def gone(pid: int) -> Callable[[], bool]:
    """A condition for ``wait_until``: the process has ended."""
    return lambda: not process_is_alive(pid)


# What reaches a runtime when its service dies: the input closes and, on Linux, the kernel
# sends the parent-death SIGTERM once for each thread of the service that its runtime was
# handed to as its parent exits (the counts of the experiment below show whether more than
# one comes). "settle" is a pause of 50 ms. In what order and how far apart is the kernel's.
SIGNAL_ORDERS = (
    ("close", "term"),
    ("term", "close"),
    ("term", "term"),
    ("close", "term", "term"),
    ("term", "term", "close"),
    ("term", "close", "term"),
    ("close", "settle", "term", "term"),
)
GAPS = (0.0, 0.0002, 0.0005, 0.001, 0.002)  # seconds between two signals


@scenario
@pytest.mark.skipif(ON_WINDOWS, reason="there is no SIGTERM on Windows")
@pytest.mark.parametrize(
    "ignore_eof", [False, True], ids=["eof-ends-it", "eof-ignored"]
)
@pytest.mark.parametrize("order", SIGNAL_ORDERS, ids="-".join)
async def test_signals_that_arrive_together_always_end_the_stand_in(
    tmp_path: Path, cleanup: Cleanup, order: tuple[str, ...], ignore_eof: bool
) -> None:
    # A stand-in whose SIGTERM handler waited for its command hung when a second signal, or
    # the end of its input, came while the first was in that wait: Popen.wait() holds a
    # lock that is not reentrant, so the second wait never returned. Two routes, both seen
    # on Linux CI: a closed input then a SIGTERM (no --ignore-eof: the end of the input is
    # what makes it wait), and two SIGTERMs (with --ignore-eof: the input does nothing, so
    # only the second SIGTERM can come in the first one's wait). This holds the stand-in to
    # ending every time, in each order and mode.
    flags = ["--command", *(["--ignore-eof"] if ignore_eof else [])]
    for attempt in range(8):
        fake = await start_fake(tmp_path, cleanup, *flags)
        gap = GAPS[attempt % len(GAPS)]
        sent = 0
        for kind in order:
            if kind == "settle":
                await asyncio.sleep(0.05)
            elif fake.process.exited:
                break  # it ended already: its number may be anyone's now
            elif kind == "close":
                fake.process.close_input()
            else:
                if sent:
                    time.sleep(gap)  # noqa: ASYNC251 - asyncio.sleep waits 1 ms at least
                _posix.signal_group(fake.process.pid, signal.SIGTERM)
                sent += 1
        try:
            await asyncio.wait_for(fake.process.wait(), 5)
        except TimeoutError:
            raise AssertionError(
                f"the stand-in did not end on attempt {attempt}: "
                + describe(fake.process.pid)
            ) from None


@scenario
@pytest.mark.skipif(ON_WINDOWS, reason="there is no SIGTERM on Windows")
async def test_a_sigterm_that_comes_while_the_stand_in_waits_for_its_command_ends_it(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    # The two routes in one test, without the luck of timing: the stand-in's main thread is
    # inside Popen.wait() (it holds the lock) when the signal arrives. A handler that waits
    # in turn is stuck for good; the handler of the stand-in kills its command and exits.
    fake = await start_fake(tmp_path, cleanup, "--command", "--wait-for-command")
    assert not fake.process.exited
    _posix.signal_group(fake.process.pid, signal.SIGTERM)
    try:
        await asyncio.wait_for(fake.process.wait(), 5)
    except TimeoutError:
        raise AssertionError(
            "the stand-in did not end: " + describe(fake.process.pid)
        ) from None
    await wait_until(
        lambda: not process_is_alive(fake.started("command")), what="the command's end"
    )


@scenario
@pytest.mark.skipif(ON_WINDOWS, reason="there is no SIGTERM on Windows")
async def test_the_stand_in_counts_every_sigterm_it_gets(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    note = tmp_path / "terms"
    fake = await start_fake(
        tmp_path, cleanup, "--ignore-eof", "--count-term", str(note)
    )
    for _ in range(3):
        _posix.signal_group(fake.process.pid, signal.SIGTERM)
        await asyncio.sleep(0.05)
    await wait_until(
        lambda: note.exists() and len(note.read_text().splitlines()) == 3,
        what="the three SIGTERMs to be counted",
    )
    assert not fake.process.exited


def test_the_signal_state_of_a_process_is_shown_by_the_names_of_its_signals() -> None:
    status = (
        "Name:\tpython\nState:\tS (sleeping)\nThreads:\t1\nSigPnd:\t0000000000000000\n"
        "ShdPnd:\t0000000000004000\nSigBlk:\t0000000000004000\nSigIgn:\t0000000000000000\n"
        "SigCgt:\t0000000000004002\n"
    )
    assert signal_state(status) == (
        "State=S (sleeping) Threads=1 SigPnd=none ShdPnd=SIGTERM SigBlk=SIGTERM "
        "SigIgn=none SigCgt=SIGINT,SIGTERM"
    )


@scenario
async def test_a_runtime_that_is_stuck_can_be_asked_where(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    # The stand-in writes the stacks of its threads to the file named in its environment
    # while it lives; a failing test prints them, which says where a runtime that should
    # have ended is waiting.
    stacks = tmp_path / STACKS
    fake = await start_fake(
        tmp_path,
        cleanup,
        "--ignore-eof",
        env={**runtime_environment(), "FAKE_RUNTIME_STACKS": str(stacks)},
    )
    await wait_until(
        lambda: stacks.exists() and " in main" in stacks.read_text(errors="replace"),
        what="the stand-in's stacks",
    )
    assert "most recent call first" in describe(fake.process.pid, stacks)
    await fake.process.stop()


@scenario
@pytest.mark.skipif(ON_WINDOWS, reason="process groups are not on Windows")
async def test_sigterm_reaches_the_runtimes_group_not_only_the_runtime(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    # The stop signals the group, so a child of the runtime in it is told too: it writes
    # a note when it is. Both outcomes of the stop, then, and nothing is left.
    for flags, outcome, grace in (
        ((), "exited", 3.0),  # ends as soon as the runtime does
        (("--ignore-eof", "--ignore-term"), "killed", 0.5),  # waits all of it
    ):
        note = tmp_path / f"child-{outcome}"
        fake = await start_fake(tmp_path, cleanup, "--child", str(note), *flags)
        child = fake.started("child")
        report = await fake.process.stop(grace=grace)
        assert report.outcome == outcome
        await wait_until(gone(child), what="the child's end")
        assert note.read_text() == "term"
        assert not report.group_ended  # nothing was left for the stop to end


@scenario
@pytest.mark.skipif(ON_WINDOWS, reason="process groups are not on Windows")
async def test_a_child_that_takes_a_moment_after_sigterm_is_left_to_finish(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    note = tmp_path / "note"
    fake = await start_fake(tmp_path, cleanup, "--child", str(note), "--child-slow")
    child = fake.started("child")
    report = await fake.process.stop(grace=3)
    assert report.outcome == "exited"
    await wait_until(gone(child), what="the child's end")
    assert note.read_text() == "term, done"  # told once, and not cut off
    assert not report.group_ended


# A wait made long enough to see: a stop that took it where it should not would take
# seconds, which no slow machine explains.


@scenario
@pytest.mark.skipif(ON_WINDOWS, reason="process groups are not on Windows")
async def test_a_group_that_is_empty_is_not_waited_for(
    tmp_path: Path, cleanup: Cleanup, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(runtime_module, "LEFTOVER_WAIT", 30.0)
    fake = await start_fake(tmp_path, cleanup)
    report = await fake.process.stop(grace=60)
    assert report.outcome == "exited"
    assert report.waited < 15
    assert not report.group_ended


@scenario
@pytest.mark.skipif(ON_WINDOWS, reason="process groups are not on Windows")
async def test_the_wait_for_the_group_is_taken_out_of_the_grace(
    tmp_path: Path, cleanup: Cleanup, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(runtime_module, "LEFTOVER_WAIT", 30.0)
    note = tmp_path / "note"
    fake = await start_fake(
        tmp_path, cleanup, "--child", str(note), "--child-ignore-term"
    )
    child = fake.started("child")
    report = await fake.process.stop(grace=2)
    assert report.outcome == "exited"
    assert report.waited < 15  # the grace, then the group's end: not a wait of 30 s
    assert report.group_ended
    await wait_until(gone(child), what="the child's end")


@scenario
@pytest.mark.skipif(ON_WINDOWS, reason="process groups are not on Windows")
async def test_a_child_that_ignores_sigterm_is_ended_when_the_runtime_exits_cleanly(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    fake = await start_fake(
        tmp_path, cleanup, "--child", str(tmp_path / "note"), "--child-ignore-term"
    )
    child = fake.started("child")
    report = await fake.process.stop(grace=0.5)
    assert report.outcome == "exited"
    assert report.group_ended
    await wait_until(lambda: not process_is_alive(child), what="the child's end")
    assert not (tmp_path / "note").exists()  # it ignored the SIGTERM; it was killed


@scenario
async def test_a_runtime_that_exits_at_once_is_a_runtime_that_exited_not_a_job_error(
    tmp_path: Path,
    cleanup: Cleanup,
    capsys: pytest.CaptureFixture[str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # On Windows a runtime that has gone before it is put in its job object cannot be
    # assigned to it. It is not an error of the job: the caller reads the exit code and
    # what it wrote, as for any other exit. Elsewhere this holds anyway; the Windows job is
    # where it shows which way the system goes.
    # what the wrapper saw just before it put the runtime in its job, for the line below
    saw_exit: list[bool] = []
    if ON_WINDOWS:
        real = runtime_module._put_in_job

        def after_its_exit(pid: int) -> Any:
            # the case to see: a runtime that has exited before it is put in its job. A
            # Python takes longer to reach its exit than start() takes to assign it, so
            # without this wait the runtime would nearly always still be running
            deadline = time.monotonic() + 10
            while _windows.process_is_running(pid) and time.monotonic() < deadline:
                time.sleep(0.01)
            saw_exit.append(not _windows.process_is_running(pid))
            return real(pid)

        monkeypatch.setattr(runtime_module, "_put_in_job", after_its_exit)
    process = await RuntimeProcess.start(
        [
            sys.executable,
            "-c",
            "import sys; sys.stderr.write('bad option'); sys.exit(3)",
        ],
        cwd=tmp_path,
        env=runtime_environment(),
    )
    cleanup.runtime(process)
    assert await process.wait() == 3
    await wait_until(lambda: "bad option" in process.stderr_tail(), what="its message")
    # Only Windows has jobs, so only its log gets the line (it passes either way); elsewhere
    # the answer is always False and says nothing. On Windows, if the runtime had exited
    # before it was put in its job, True means Windows put an exited process in a job and
    # False means it refused and start() returned the exit. If the wait ended at its
    # deadline instead, the line says that and shows nothing about an exited process.
    if ON_WINDOWS:
        if saw_exit == [True]:
            seen = "had exited before it was put in its job"
        elif saw_exit == [False]:
            seen = "had NOT exited when the 10 s wait ended, so this shows nothing about one that had"
        else:
            seen = "was not put in a job by the wrapper (it never ran)"
        with capsys.disabled():
            print(f"\na runtime that {seen}; in its job: {process.in_job}", flush=True)


@scenario
@pytest.mark.skipif(ON_WINDOWS, reason="process groups are not on Windows")
async def test_a_child_that_ignores_sigterm_is_ended_by_a_forced_stop(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    # The force of stop() reaches the runtime's group, not only the runtime (ADR 0002,
    # section 3: "the bridge stops it by signalling the group, so the commands it started
    # stop too"). The runtime ignores the closed input and SIGTERM, so it is the SIGKILL
    # that ends it, and the child, which ignores SIGTERM too, must go with it.
    fake = await start_fake(
        tmp_path,
        cleanup,
        "--child",
        str(tmp_path / "note"),
        "--child-ignore-term",
        "--ignore-eof",
        "--ignore-term",
    )
    child = fake.started("child")
    report = await fake.process.stop(grace=0.3)
    assert report.outcome == "killed"
    await wait_until(lambda: not process_is_alive(child), what="the child's end")


@scenario
@pytest.mark.skipif(ON_WINDOWS, reason="process groups are not on Windows")
async def test_the_group_of_a_runtime_whose_id_was_taken_after_it_exited_is_not_signalled(
    tmp_path: Path, cleanup: Cleanup, monkeypatch: pytest.MonkeyPatch
) -> None:
    # After a clean exit the layer ends what is left in the runtime's group only if
    # something that started before the exit is in it. Nothing is: the ID is free.
    fake = await start_fake(tmp_path, cleanup)
    await fake.process.stop(grace=0.5)
    refused = forbid_signals(monkeypatch, [fake.process.pid])
    assert await fake.process._end_own_group() is False
    assert refused == []


@scenario
@pytest.mark.skipif(ON_WINDOWS, reason="process groups are not on Windows")
async def test_a_group_that_lost_its_leader_is_ended_by_a_forced_stop_and_left_by_a_clean_one(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    # The command exited and left a member in the group: the group's number is the
    # command's, and nothing has its start token any more.
    forced = await start_fake(
        tmp_path, cleanup, "--command-tree", "--ignore-eof", "--ignore-term"
    )
    member = forced.started("member")
    group = CommandGroup.capture(forced.command)
    assert group.leader is None and process_is_alive(member)
    report = await forced.process.stop(grace=0.3, command_groups=[group])
    assert report.outcome == "killed"
    assert report.commands_ended == (forced.command,)
    await wait_until(lambda: not process_is_alive(member), what="the member's end")

    clean = await start_fake(tmp_path, cleanup, "--command-tree")
    left = clean.started("member")
    report = await clean.process.stop(
        command_groups=[CommandGroup.capture(clean.command)]
    )
    assert report.outcome == "exited"
    assert report.commands_left == (clean.command,) and report.commands_ended == ()
    assert process_is_alive(left)  # reported, not ended: the adapter decides


@scenario
@pytest.mark.skipif(ON_WINDOWS, reason="process groups are not on Windows")
async def test_a_group_whose_leader_is_another_process_now_is_skipped_by_the_live_stop_too(
    tmp_path: Path, cleanup: Cleanup, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake = await start_fake(
        tmp_path, cleanup, "--command", "--ignore-eof", "--ignore-term"
    )
    wrong = CommandGroup(
        fake.command, "not the start token of this process", time.time()
    )
    refused = forbid_signals(monkeypatch, [fake.command])
    report = await fake.process.stop(grace=0.3, command_groups=[wrong])
    assert report.outcome == "killed"
    assert report.commands_ended == () and report.commands_left == ()
    ((skipped, reason),) = report.commands_skipped
    assert skipped == fake.command and "another process" in reason
    assert refused == []
    assert process_is_alive(fake.command)
    monkeypatch.undo()  # the cleanup may signal what is left


@scenario
@pytest.mark.skipif(ON_WINDOWS, reason="process groups are not on Windows")
async def test_a_stop_that_cannot_kill_the_runtime_still_ends_its_groups_and_says_so(
    tmp_path: Path, cleanup: Cleanup, monkeypatch: pytest.MonkeyPatch
) -> None:
    # A process in uninterruptible sleep does not die of SIGKILL: here the kill is
    # withheld. What it started is ended all the same, and the error names it.
    fake = await start_fake(
        tmp_path, cleanup, "--command-tree", "--ignore-eof", "--ignore-term"
    )
    member = fake.started("member")
    monkeypatch.setattr(runtime_module, "KILL_WAIT", 0.3)
    with monkeypatch.context() as withheld:
        withheld.setattr(fake.process, "kill", lambda: None)
        with pytest.raises(
            ProcessError, match=rf"ended command groups \[{fake.command}\]"
        ):
            await fake.process.stop(
                grace=0.3, command_groups=[CommandGroup.capture(fake.command)]
            )
    await wait_until(lambda: not process_is_alive(member), what="the member's end")
    assert process_is_alive(fake.process.pid)  # the runtime outlived the stop, as said


@scenario
@pytest.mark.skipif(
    ON_WINDOWS, reason="a job holds the command, so none outlives its runtime"
)
async def test_a_command_that_outlives_a_clean_exit_is_reported_not_ended(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    fake = await start_fake(tmp_path, cleanup, "--command", "--leave-command")
    report = await fake.process.stop(
        command_groups=[CommandGroup.capture(fake.command)]
    )
    assert report.outcome == "exited"
    assert report.commands_left == (fake.command,)
    assert report.commands_ended == ()


@scenario
async def test_stopping_a_runtime_that_has_exited_says_so(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    fake = await start_fake(tmp_path, cleanup)
    await fake.say("exit 0")
    await fake.process.wait()
    report = await fake.process.stop()
    assert report.outcome == "already-exited"
    assert report.returncode == 0


@scenario
async def test_stopping_twice_at_once_is_safe(tmp_path: Path, cleanup: Cleanup) -> None:
    fake = await start_fake(
        tmp_path, cleanup, "--command", "--ignore-eof", "--ignore-term"
    )
    first, second = await asyncio.gather(
        fake.process.stop(grace=0.3), fake.process.stop(grace=0.3)
    )
    assert {first.outcome, second.outcome} <= {"killed", "exited", "already-exited"}
    assert not process_is_alive(fake.process.pid)


@scenario
async def test_the_turn_ending_in_time_stops_nothing(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    fake = await start_fake(tmp_path, cleanup)
    ended = asyncio.Event()
    asyncio.get_running_loop().call_later(0.1, ended.set)
    assert await fake.process.stop_unless(ended, wait=5.0) is None
    assert not fake.process.exited
    await fake.process.stop()


@scenario
async def test_a_turn_that_does_not_end_after_the_interrupt_closes_the_runtime(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    # ADR 0002, section 3, step 3: turn/interrupt, a grace period, then the runtime is closed.
    fake = await start_fake(
        tmp_path, cleanup, "--command", "--ignore-eof", "--ignore-term"
    )
    never = asyncio.Event()
    report = await fake.process.stop_unless(never, wait=0.3, grace=0.3)
    assert report is not None
    assert report.outcome == "killed"
    assert report.waited >= 0.3
    assert not process_is_alive(fake.process.pid)


def test_the_default_grace_periods_say_which_one_is_measured() -> None:
    # EXIT_GRACE is the prototype's 3 s, and A04 measured Codex inside it (ADR 0002, section
    # 3). INTERRUPT_GRACE is a guess of 5 s that belongs to no runtime: a runtime that has
    # measured its own passes it (the Codex adapter's is 1 s, in ``codex/adapter.py``). A
    # change of either is a change of what docs/development/agent-runtimes.md says.
    assert EXIT_GRACE == 3.0
    assert INTERRUPT_GRACE == 5.0


# ---- the parent-death signal that cannot be set ----------------------------------


class Prctl:
    """A stand-in for libc's ``prctl`` that answers with a set result."""

    def __init__(self, result: int) -> None:
        self.result = result
        self.calls: list[tuple[Any, ...]] = []
        self.argtypes: Any = None
        self.restype: Any = None

    def __call__(self, *args: Any) -> int:
        self.calls.append(args)
        return self.result


@pytest.mark.skipif(ON_WINDOWS, reason="PR_SET_PDEATHSIG is for Linux")
def test_on_linux_a_system_that_cannot_set_the_parent_death_signal_is_an_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(sys, "platform", "linux")

    def no_libc(*args: Any, **kwargs: Any) -> Any:
        raise OSError("no such library")

    class LibcWithoutPrctl:
        pass

    monkeypatch.setattr(ctypes, "CDLL", no_libc)
    with pytest.raises(OSError, match="prctl"):
        _posix.spawn_options()
    monkeypatch.setattr(ctypes, "CDLL", lambda *a, **k: LibcWithoutPrctl())
    with pytest.raises(OSError, match="prctl"):
        _posix.spawn_options()
    # a prctl that fails in the child: the hook raises, and subprocess reports it
    failing, working = Prctl(-1), Prctl(0)
    monkeypatch.setattr(
        ctypes, "CDLL", lambda *a, **k: type("Libc", (), {"prctl": failing})()
    )
    with pytest.raises(OSError, match="PR_SET_PDEATHSIG"):
        _posix.spawn_options()["preexec_fn"]()
    monkeypatch.setattr(
        ctypes, "CDLL", lambda *a, **k: type("Libc", (), {"prctl": working})()
    )
    # the hook runs in the child, whose parent is the process that made it; here that is
    # this one, so say so, or the hook would end the test run
    hook = _posix.spawn_options()["preexec_fn"]
    monkeypatch.setattr(os, "getppid", os.getpid)
    hook()
    assert working.calls == [(1, int(signal.SIGTERM), 0, 0, 0)]


@scenario
@pytest.mark.skipif(ON_WINDOWS, reason="the options are those of macOS and Linux")
async def test_a_runtime_whose_setup_fails_is_a_process_error_not_a_runtime_left_unprotected(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def no_prctl() -> dict[str, Any]:
        raise OSError("this system has no prctl")

    monkeypatch.setattr(_posix, "spawn_options", no_prctl)
    with pytest.raises(ProcessError, match="prctl"):
        await RuntimeProcess.start(
            [sys.executable, "-c", "pass"], cwd=tmp_path, env=runtime_environment()
        )

    def failing_hook() -> None:
        raise RuntimeError("the hook failed")

    monkeypatch.setattr(
        _posix,
        "spawn_options",
        lambda: {"start_new_session": True, "preexec_fn": failing_hook},
    )
    with pytest.raises(ProcessError, match="before it started"):
        await RuntimeProcess.start(
            [sys.executable, "-c", "pass"], cwd=tmp_path, env=runtime_environment()
        )


# ---- the service is killed -------------------------------------------------------

SERVICE = textwrap.dedent(
    """
    import asyncio, json, sys
    from pathlib import Path
    from isd_agent_bridge.process import RuntimeProcess

    async def main(fake, flags):
        process = await RuntimeProcess.start(
            [sys.executable, fake, *flags], cwd=Path.cwd(), env=json.loads(sys.argv[3])
        )
        lines = process.lines()
        ready = json.loads(await lines.__anext__())
        print(
            json.dumps(
                {
                    "runtime": process.pid,
                    "command": ready["command"],
                    "pdeathsig": ready["pdeathsig"],
                }
            ),
            flush=True,
        )
        await asyncio.sleep(120)

    asyncio.run(main(sys.argv[1], json.loads(sys.argv[2])))
    """
)


STACKS = (
    "runtime-stacks.txt"  # where the stand-in writes its threads' stacks, for a failure
)
# A fault that comes and goes shows only when the test runs often. Linux is where the
# kernel's signals come, and where CI has failed, so the tests of a killed service run 20
# times there and once elsewhere.
ATTEMPTS = range(20) if sys.platform == "linux" else range(1)


async def run_service(
    folder: Path, cleanup: Cleanup, *flags: str
) -> tuple["subprocess.Popen[bytes]", dict[str, Any]]:
    """Start a stand-in service that starts a runtime, and read which processes it made."""
    service = await asyncio.to_thread(
        subprocess.Popen,
        [
            sys.executable,
            "-c",
            SERVICE,
            str(FAKE_RUNTIME),
            json.dumps(list(flags)),
            json.dumps(
                {**runtime_environment(), "FAKE_RUNTIME_STACKS": str(folder / STACKS)}
            ),
        ],
        cwd=folder,
        stdout=subprocess.PIPE,
        env={**os.environ},
    )
    cleanup.popen(service)
    assert service.stdout is not None
    # blocks until the service says what it started; the limit frees the loop, and the
    # cleanup ends the service, which ends the read
    line = await asyncio.wait_for(asyncio.to_thread(service.stdout.readline), 60)
    made: dict[str, Any] = json.loads(line)
    cleanup.process(made["runtime"])
    cleanup.process(made["command"])
    return service, made


@scenario
@pytest.mark.parametrize("attempt", ATTEMPTS)
async def test_the_runtime_and_its_command_end_when_the_service_is_killed(
    tmp_path: Path, cleanup: Cleanup, attempt: int
) -> None:
    # The closed input pipe on macOS and Linux, the job object on Windows (ADR 0002, section 3).
    service, made = await run_service(tmp_path, cleanup, "--command")
    assert process_is_alive(made["runtime"]) and process_is_alive(made["command"])
    service.kill()
    service.wait()
    await wait_until(
        lambda: not process_is_alive(made["runtime"]),
        what="the runtime's end",
        detail=lambda: describe(made["runtime"], tmp_path / STACKS),
    )
    await wait_until(
        lambda: not process_is_alive(made["command"]),
        what="the command's end",
        detail=lambda: describe(made["command"]),
    )


linux_only = pytest.mark.skipif(
    sys.platform != "linux", reason="PR_SET_PDEATHSIG exists on Linux only"
)


@scenario
@linux_only
async def test_on_linux_a_runtime_started_by_the_layer_has_sigterm_as_its_parent_death_signal(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    # The runtime asks the kernel itself (PR_GET_PDEATHSIG), once at its start and once
    # on request: if the setting does not reach it, this fails and says so, whatever else
    # the system does with the signal.
    fake = await start_fake(tmp_path, cleanup)
    assert fake.ready["pdeathsig"] == signal.SIGTERM, describe(fake.process.pid)
    await fake.say("pdeathsig")
    assert (await fake.next())["value"] == signal.SIGTERM
    await fake.process.stop()


@scenario
@linux_only
@pytest.mark.parametrize("attempt", ATTEMPTS)
async def test_on_linux_the_runtime_gets_sigterm_when_the_service_is_killed_even_if_it_ignores_eof(
    tmp_path: Path, cleanup: Cleanup, attempt: int
) -> None:
    service, made = await run_service(tmp_path, cleanup, "--command", "--ignore-eof")
    assert made["pdeathsig"] == signal.SIGTERM, (
        f"the setting did not reach the runtime ({made['pdeathsig']}); "
        + describe(made["runtime"])
    )
    service.kill()
    service.wait()
    await wait_until(
        lambda: not process_is_alive(made["runtime"]),
        what="the runtime's end",
        detail=lambda: describe(made["runtime"], tmp_path / STACKS),
    )
    await wait_until(
        lambda: not process_is_alive(made["command"]),
        what="the command's end",
        detail=lambda: describe(made["command"]),
    )


@scenario
@linux_only
@pytest.mark.parametrize("attempt", ATTEMPTS)
async def test_the_parent_death_signal_is_sigterm_never_sigkill(
    tmp_path: Path, cleanup: Cleanup, attempt: int
) -> None:
    # A runtime that ignores the closed input survives the death of its service only if
    # the signal is SIGTERM and it does not act on it: SIGKILL would end it and its
    # commands before they could end themselves (ADR 0002, section 3). The runtime notes
    # each SIGTERM and carries on, so the test sees that the signal came and that it did
    # not end the runtime.
    note = tmp_path / "term"
    service, made = await run_service(
        tmp_path, cleanup, "--ignore-eof", "--note-term", str(note)
    )
    service.kill()
    service.wait()
    await wait_until(
        note.exists,
        what="the SIGTERM that the kernel sends when the service dies",
        detail=lambda: describe(made["runtime"], tmp_path / STACKS),
    )
    await asyncio.sleep(0.5)
    assert process_is_alive(made["runtime"]), "the runtime was ended, not told"


@scenario
@linux_only
async def test_how_many_sigterms_a_killed_service_sends_its_runtime(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    # The experiment on Linux (the kernel's reparenting sends the parent-death signal when
    # each thread that the runtime was handed to exits). The stand-in service has its main
    # thread and the threads the layer makes, the spawner and one for each pipe; a real
    # service has more. A count above 1 means a real runtime can get the signal more than
    # once; every count at 1 would leave the failures of the --ignore-eof test unexplained.
    # The counts are printed so that they show in the log of a run that passes.
    counts: list[int] = []
    for attempt in range(20):
        folder = tmp_path / str(attempt)
        folder.mkdir()
        note = folder / "terms"
        held = Cleanup()
        try:
            service, _ = await run_service(
                folder, held, "--ignore-eof", "--count-term", str(note)
            )
            service.kill()
            service.wait()
            await asyncio.sleep(1)
            counts.append(len(note.read_text().splitlines()) if note.exists() else 0)
        finally:
            held.end_all()
    with capsys.disabled():
        print(
            f"\nSIGTERMs a runtime got when its service was killed, in 20 runs: {counts}"
            f" (most {max(counts)}, fewest {min(counts)})",
            flush=True,
        )
    assert min(counts) >= 1, (
        f"the parent-death signal did not come in every run: {counts}"
    )


@scenario
@pytest.mark.skipif(ON_WINDOWS, reason="process groups are not on Windows")
async def test_a_stop_never_signals_a_group_number_that_reaches_more_than_one_group(
    tmp_path: Path, cleanup: Cleanup, monkeypatch: pytest.MonkeyPatch
) -> None:
    # 0 is the service's group, a negative number is one other process, 1 is init (or a
    # container's), and the service's own number is itself. A stop given any of them as a
    # recorded group ends the runtime and signals none of them.
    decoy = await start_fake(tmp_path, cleanup, "--ignore-eof", "--ignore-term")
    fake = await start_fake(tmp_path, cleanup, "--ignore-eof", "--ignore-term")
    numbers = [0, 1, -1, -decoy.process.pid, os.getpid(), os.getpgrp()]
    refused = forbid_signals(monkeypatch, numbers)
    # each with the token its number has now, so that the guard alone stands between the
    # stop and the signal: with no leader recorded, the rule for leaderless groups would
    # refuse a number that a process has before the guard is asked
    groups = [
        CommandGroup(
            number, _posix.start_token(number) if number > 0 else None, time.time()
        )
        for number in numbers
    ]
    report = await fake.process.stop(grace=0.3, command_groups=groups)
    assert report.outcome == "killed"
    assert report.commands_ended == () and report.commands_left == ()
    assert refused == []
    assert process_is_alive(decoy.process.pid)
    await decoy.process.stop(grace=0.3)


@scenario
async def test_stopping_one_session_leaves_another_sessions_runtime_and_command_alone(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    # One runtime for each session: a stop reaches that session's runtime and, on Windows,
    # what its job holds, and nothing of another's.
    first = await start_fake(
        tmp_path, cleanup, "--command", "--ignore-eof", "--ignore-term"
    )
    second = await start_fake(
        tmp_path, cleanup, "--command", "--ignore-eof", "--ignore-term"
    )
    report = await first.process.stop(
        grace=0.3, command_groups=[CommandGroup.capture(first.command)]
    )
    assert report.outcome == "killed"
    await wait_until(
        lambda: not process_is_alive(first.command), what="the first command"
    )
    assert process_is_alive(second.process.pid) and process_is_alive(second.command)
    await second.process.stop(
        grace=0.3, command_groups=[CommandGroup.capture(second.command)]
    )


@scenario
async def test_a_forked_child_starts_a_spawner_of_its_own(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    # The spawner thread does not exist in a forked child, and its lock may have been held
    # at the fork: after a fork the next start makes both anew.
    runtime_module._forget_the_spawner()
    assert runtime_module._spawn_pool is None
    fake = await start_fake(tmp_path, cleanup)
    assert runtime_module._spawn_pool is not None
    await fake.process.stop()


@scenario
@pytest.mark.skipif(not ON_WINDOWS, reason="job objects are Windows only")
async def test_on_windows_each_runtime_is_in_a_job_of_its_own(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    first = await start_fake(tmp_path, cleanup, "--command")
    second = await start_fake(tmp_path, cleanup, "--command")
    assert first.process.in_job and second.process.in_job
    await first.process.stop()
    assert not first.process.in_job  # closed with the stop
    assert second.process.in_job
    await second.process.stop()


@scenario
@pytest.mark.skipif(ON_WINDOWS, reason="there is no job object off Windows")
async def test_off_windows_no_runtime_is_in_a_job(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    fake = await start_fake(tmp_path, cleanup)
    assert not fake.process.in_job
    await fake.process.stop()


@scenario
async def test_a_runtime_started_for_a_caller_that_was_cancelled_is_not_left_running(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    made: list[subprocess.Popen[bytes]] = []

    class Recording(subprocess.Popen):  # type: ignore[type-arg]
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            super().__init__(*args, **kwargs)
            made.append(self)

    monkeypatch.setattr(subprocess, "Popen", Recording)
    starting = asyncio.create_task(
        RuntimeProcess.start(
            [sys.executable, str(FAKE_RUNTIME), "--ignore-eof", "--ignore-term"],
            cwd=tmp_path,
            env=runtime_environment(),
        )
    )
    await asyncio.sleep(0)  # the spawn is queued
    starting.cancel()
    with pytest.raises(asyncio.CancelledError):
        await starting
    await wait_until(lambda: bool(made), what="the spawn")
    try:
        await wait_until(
            lambda: made[0].poll() is not None, what="the abandoned runtime's end"
        )
    finally:
        with contextlib.suppress(OSError):
            made[0].kill()
