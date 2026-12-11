"""The process layer: pipes under any event loop, and stopping a runtime (ADR 0002, section 3).

A stand-in runtime plays Codex's app-server (``agent_bridge_fake_runtime.py``); no test
starts a real ``codex`` or ``claude``. The tests that need one system are skipped on the
others and run in the bridge's job on each (``.github/workflows/``).
"""

import asyncio
import json
import os
import signal
import subprocess
import sys
import textwrap
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from agent_bridge_process_support import (
    FAKE_RUNTIME,
    ON_WINDOWS,
    TIMEOUT,
    force_end,
    process_is_alive,
    runtime_environment,
    scenario,
    start_fake,
    wait_until,
)

from isd_agent_bridge.process import (
    EXIT_GRACE,
    INTERRUPT_GRACE,
    InputClosed,
    LineTooLong,
    ProcessError,
    RuntimeProcess,
    UnsupportedExecutable,
    check_executable,
)


@pytest.fixture
def cleanup() -> Any:
    """Process IDs that a test started; whatever is left of them is ended afterwards."""
    pids: list[int] = []
    yield pids
    for pid in pids:
        force_end(pid)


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
    cleanup: list[int],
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
    tmp_path: Path, cleanup: list[int]
) -> None:
    fake = await start_fake(tmp_path, cleanup)
    await fake.process.send(b"one\ntw")  # a line and the start of the next
    await fake.process.send(b"o\r\nthree\n")
    assert [(await fake.next())["line"] for _ in range(3)] == ["one", "two", "three"]
    await fake.process.stop()


@scenario
async def test_a_line_over_the_limit_is_dropped_and_reported_and_the_next_one_comes(
    tmp_path: Path, cleanup: list[int]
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
    tmp_path: Path, cleanup: list[int]
) -> None:
    fake = await start_fake(tmp_path, cleanup, max_line=1000)
    await fake.say("big 900")
    assert await fake.raw() == b"x" * 900
    await fake.process.stop()


@scenario
async def test_standard_error_is_kept_apart_and_only_its_end(
    tmp_path: Path, cleanup: list[int]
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
    tmp_path: Path, cleanup: list[int], monkeypatch: pytest.MonkeyPatch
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
    tmp_path: Path, cleanup: list[int]
) -> None:
    fake = await start_fake(tmp_path, cleanup)
    await fake.say("exit 3")
    assert await fake.process.wait() == 3
    assert await fake.process.output_ended()
    assert fake.process.exited
    assert [line async for line in fake.process.lines()] == []


@scenario
async def test_nothing_can_be_sent_after_the_input_closes_or_the_runtime_exits(
    tmp_path: Path, cleanup: list[int]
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
    tmp_path: Path, cleanup: list[int]
) -> None:
    fake = await start_fake(tmp_path, cleanup, "--command")
    assert fake.command is not None and process_is_alive(fake.command)
    report = await fake.process.stop(grace=EXIT_GRACE)
    assert report.outcome == "exited"
    assert report.returncode is not None
    assert report.output_ended
    assert report.waited < EXIT_GRACE
    assert report.commands_ended == () and report.commands_left == ()
    await wait_until(
        lambda: not process_is_alive(fake.command or 0), what="the command's end"
    )


@scenario
async def test_a_runtime_that_ignores_its_closed_input_is_asked_again_by_signal(
    tmp_path: Path, cleanup: list[int]
) -> None:
    # On macOS and Linux the input is closed and the group gets SIGTERM, one right after
    # the other (the sequence A02 tested); Windows has no signal, so only the force is left.
    fake = await start_fake(tmp_path, cleanup, "--command", "--ignore-eof")
    report = await fake.process.stop(grace=1.0)
    assert report.outcome == ("killed" if ON_WINDOWS else "exited")
    assert not process_is_alive(fake.process.pid)
    await wait_until(
        lambda: not process_is_alive(fake.command or 0), what="the command's end"
    )


@scenario
async def test_a_runtime_that_ignores_both_requests_is_killed_after_the_grace_period(
    tmp_path: Path, cleanup: list[int]
) -> None:
    fake = await start_fake(tmp_path, cleanup, "--ignore-eof", "--ignore-term")
    report = await fake.process.stop(grace=0.5)
    assert report.outcome == "killed"
    assert 0.5 <= report.waited < 0.5 + 5
    assert not process_is_alive(fake.process.pid)
    assert report.output_ended


@scenario
async def test_recorded_command_groups_are_ended_after_a_kill_and_the_others_are_not_found(
    tmp_path: Path, cleanup: list[int]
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
    assert recorded.command is not None and unrecorded.command is not None
    report = await recorded.process.stop(grace=0.3, command_groups=[recorded.command])
    assert report.outcome == "killed"
    if not ON_WINDOWS:
        assert report.commands_ended == (recorded.command,)
    await wait_until(
        lambda: not process_is_alive(recorded.command or 0), what="the recorded command"
    )
    other = await unrecorded.process.stop(grace=0.3)
    assert other.outcome == "killed"
    if ON_WINDOWS:
        await wait_until(
            lambda: not process_is_alive(unrecorded.command or 0), what="the command"
        )
    else:
        assert process_is_alive(
            unrecorded.command
        )  # the known gap: not recorded, not found


@scenario
@pytest.mark.skipif(
    ON_WINDOWS, reason="a job holds the command, so none outlives its runtime"
)
async def test_a_command_that_outlives_a_clean_exit_is_reported_not_ended(
    tmp_path: Path, cleanup: list[int]
) -> None:
    fake = await start_fake(tmp_path, cleanup, "--command", "--leave-command")
    assert fake.command is not None
    report = await fake.process.stop(command_groups=[fake.command])
    assert report.outcome == "exited"
    assert report.commands_left == (fake.command,)
    assert report.commands_ended == ()


@scenario
async def test_stopping_a_runtime_that_has_exited_says_so(
    tmp_path: Path, cleanup: list[int]
) -> None:
    fake = await start_fake(tmp_path, cleanup)
    await fake.say("exit 0")
    await fake.process.wait()
    report = await fake.process.stop()
    assert report.outcome == "already-exited"
    assert report.returncode == 0


@scenario
async def test_stopping_twice_at_once_is_safe(
    tmp_path: Path, cleanup: list[int]
) -> None:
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
    tmp_path: Path, cleanup: list[int]
) -> None:
    fake = await start_fake(tmp_path, cleanup)
    ended = asyncio.Event()
    asyncio.get_running_loop().call_later(0.1, ended.set)
    assert await fake.process.stop_unless(ended, wait=5.0) is None
    assert not fake.process.exited
    await fake.process.stop()


@scenario
async def test_a_turn_that_does_not_end_after_the_interrupt_closes_the_runtime(
    tmp_path: Path, cleanup: list[int]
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


def test_the_default_grace_periods_are_the_ones_the_adr_and_prototype_name() -> None:
    # 3 s is the prototype's (ADR 0002, section 3); the interrupt wait is the adapter issue's to set
    assert EXIT_GRACE == 3.0
    assert INTERRUPT_GRACE > EXIT_GRACE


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
        print(json.dumps({"runtime": process.pid, "command": ready["command"]}), flush=True)
        await asyncio.sleep(120)

    asyncio.run(main(sys.argv[1], sys.argv[2].split()))
    """
)


def run_service(
    folder: Path, cleanup: list[int], flags: str
) -> tuple["subprocess.Popen[bytes]", dict[str, Any]]:
    """Start a stand-in service that starts a runtime, and read which processes it made."""
    service = subprocess.Popen(
        [
            sys.executable,
            "-c",
            SERVICE,
            str(FAKE_RUNTIME),
            flags,
            json.dumps(runtime_environment()),
        ],
        cwd=folder,
        stdout=subprocess.PIPE,
        env={**os.environ},
    )
    cleanup.append(service.pid)
    assert service.stdout is not None
    line = service.stdout.readline()  # blocks until the service says what it started
    made = json.loads(line)
    cleanup.append(made["runtime"])
    if made["command"]:
        cleanup.append(made["command"])
    return service, made


@scenario
async def test_the_runtime_and_its_command_end_when_the_service_is_killed(
    tmp_path: Path, cleanup: list[int]
) -> None:
    # The closed input pipe on macOS and Linux, the job object on Windows (ADR 0002, section 3).
    service, made = run_service(tmp_path, cleanup, "--command")
    assert process_is_alive(made["runtime"]) and process_is_alive(made["command"])
    service.kill()
    service.wait()
    await wait_until(
        lambda: not process_is_alive(made["runtime"]), what="the runtime's end"
    )
    await wait_until(
        lambda: not process_is_alive(made["command"]), what="the command's end"
    )


@scenario
@pytest.mark.skipif(
    sys.platform != "linux", reason="PR_SET_PDEATHSIG exists on Linux only"
)
async def test_on_linux_the_runtime_gets_sigterm_when_the_service_is_killed_even_if_it_ignores_eof(
    tmp_path: Path, cleanup: list[int]
) -> None:
    service, made = run_service(tmp_path, cleanup, "--command --ignore-eof")
    service.kill()
    service.wait()
    await wait_until(
        lambda: not process_is_alive(made["runtime"]), what="the runtime's end"
    )
    await wait_until(
        lambda: not process_is_alive(made["command"]), what="the command's end"
    )


@scenario
@pytest.mark.skipif(
    sys.platform != "linux", reason="PR_SET_PDEATHSIG exists on Linux only"
)
async def test_the_parent_death_signal_is_sigterm_never_sigkill(
    tmp_path: Path, cleanup: list[int]
) -> None:
    # A runtime that ignores SIGTERM survives the death of its service on Linux: SIGKILL
    # would end it and its commands before they could end themselves (ADR 0002, section 3).
    service, made = run_service(tmp_path, cleanup, "--ignore-eof --ignore-term")
    service.kill()
    service.wait()
    await asyncio.sleep(1.0)
    assert process_is_alive(made["runtime"])
    os.kill(made["runtime"], signal.SIGKILL)


@scenario
async def test_stopping_one_session_leaves_another_sessions_runtime_and_command_alone(
    tmp_path: Path, cleanup: list[int]
) -> None:
    # One runtime for each session: a stop reaches that session's runtime and, on Windows,
    # what its job holds, and nothing of another's.
    first = await start_fake(
        tmp_path, cleanup, "--command", "--ignore-eof", "--ignore-term"
    )
    second = await start_fake(
        tmp_path, cleanup, "--command", "--ignore-eof", "--ignore-term"
    )
    report = await first.process.stop(grace=0.3, command_groups=[first.command or 0])
    assert report.outcome == "killed"
    await wait_until(
        lambda: not process_is_alive(first.command or 0), what="the first command"
    )
    assert process_is_alive(second.process.pid) and process_is_alive(
        second.command or 0
    )
    await second.process.stop(grace=0.3, command_groups=[second.command or 0])


@scenario
@pytest.mark.skipif(not ON_WINDOWS, reason="job objects are Windows only")
async def test_on_windows_each_runtime_is_in_a_job_of_its_own(
    tmp_path: Path, cleanup: list[int]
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
    tmp_path: Path, cleanup: list[int]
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
        force_end(made[0].pid)
