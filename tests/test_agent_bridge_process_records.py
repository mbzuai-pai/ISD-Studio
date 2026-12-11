"""What the bridge records about its runtimes, and ending what a service left behind (ADR 0002, section 3).

The records and the cleanup are for macOS and Linux. On Windows each runtime's job object
ends everything with the service, so the cleanup there only clears the records.
"""

import asyncio
import json
import os
import signal
import stat
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

import pytest
from agent_bridge_process_support import (
    ON_WINDOWS,
    Cleanup,
    forbid_signals,
    process_is_alive,
    scenario,
    start_fake,
    wait_until,
)

from isd_agent_bridge.process import ProcessError, ProcessRegistry
from isd_agent_bridge.process.records import VERSION

if not ON_WINDOWS:
    from isd_agent_bridge.process import _posix

posix_only = pytest.mark.skipif(
    ON_WINDOWS, reason="process groups and signals are not on Windows"
)


@pytest.fixture
def cleanup() -> Any:
    """What a test started, held as objects; whatever is left of it is ended afterwards."""
    held = Cleanup()
    yield held
    held.end_all()


def a_dead_service() -> dict[str, Any]:
    """The ID of a process that has exited, as a previous service's record names it."""
    done = subprocess.Popen([sys.executable, "-c", "pass"])
    done.wait()
    return {"pid": done.pid, "start": None}


def record_file(registry: ProcessRegistry, session: str) -> Path:
    return registry.directory / (session + ".json")


def write_record(
    registry: ProcessRegistry,
    session: str,
    *,
    runtime: dict[str, Any] | None,
    commands: list[Any],
) -> None:
    """Write a record by hand, as an earlier service that has exited would have left it."""
    registry.directory.mkdir(parents=True, exist_ok=True)
    record = {
        "version": VERSION,
        "session_id": session,
        "service": a_dead_service(),
        "runtime": runtime,
        "commands": commands,
        "written_at": time.time(),
    }
    record_file(registry, session).write_text(json.dumps(record))


def make_it_a_previous_service(registry: ProcessRegistry, session: str) -> None:
    """Rewrite a record as an earlier service wrote it: its service has exited."""
    path = record_file(registry, session)
    record = json.loads(path.read_text())
    record["service"] = a_dead_service()
    path.write_text(json.dumps(record))


# ---- the records ------------------------------------------------------------------


@scenario
async def test_a_record_holds_the_runtime_and_its_command_groups(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    registry = ProcessRegistry(tmp_path)
    fake = await start_fake(tmp_path, cleanup, "--command")
    registry.runtime_started("session-1", fake.process)
    registry.command_started("session-1", 4242)
    registry.command_started("session-1", 4242)  # once
    registry.command_started("session-1", 4343)
    registry.command_ended("session-1", 4242)
    record = json.loads(record_file(registry, "session-1").read_text())
    assert record["runtime"]["pid"] == fake.process.pid
    assert record["runtime"]["start"] == fake.process.started
    assert record["commands"] == [4343]
    assert registry.commands("session-1") == (4343,)
    assert record["service"]["pid"] == os.getpid()
    await fake.process.stop()


@scenario
@posix_only
async def test_a_record_is_for_its_owner_only(tmp_path: Path, cleanup: Cleanup) -> None:
    registry = ProcessRegistry(tmp_path)
    fake = await start_fake(tmp_path, cleanup)
    registry.runtime_started("session-1", fake.process)
    assert stat.S_IMODE(record_file(registry, "session-1").stat().st_mode) == 0o600
    assert stat.S_IMODE(registry.directory.stat().st_mode) == 0o700
    await fake.process.stop()


@scenario
async def test_a_session_name_cannot_leave_the_folder(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    registry = ProcessRegistry(tmp_path)
    fake = await start_fake(tmp_path, cleanup)
    registry.runtime_started("../../escape", fake.process)
    assert [p.parent for p in tmp_path.rglob("*.json")] == [registry.directory]
    await fake.process.stop()


@scenario
async def test_commands_of_a_session_with_no_runtime_are_refused(
    tmp_path: Path,
) -> None:
    registry = ProcessRegistry(tmp_path)
    with pytest.raises(ProcessError):
        registry.command_started("nobody", 4242)
    assert registry.commands("nobody") == ()


@scenario
async def test_a_runtime_that_ended_leaves_no_record_unless_a_command_outlived_it(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    registry = ProcessRegistry(tmp_path)
    fake = await start_fake(tmp_path, cleanup)
    registry.runtime_started("a", fake.process)
    registry.runtime_ended("a")
    assert not record_file(registry, "a").exists()
    registry.runtime_started("b", fake.process)
    registry.runtime_ended("b", commands_left=(4343,))
    record = json.loads(record_file(registry, "b").read_text())
    assert record["runtime"] is None and record["commands"] == [4343]
    await fake.process.stop()


# ---- after a restart ---------------------------------------------------------------


@scenario
@posix_only
async def test_a_runtime_left_by_the_previous_service_is_ended(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    registry = ProcessRegistry(tmp_path)
    fake = await start_fake(tmp_path, cleanup, "--command", "--ignore-eof")
    registry.runtime_started("s", fake.process)
    make_it_a_previous_service(registry, "s")
    report = await ProcessRegistry(tmp_path).end_left_by_previous_service(grace=0.5)
    assert report.runtimes_ended == [fake.process.pid]
    assert report.records_removed == 1
    await wait_until(
        lambda: not process_is_alive(fake.process.pid), what="the runtime's end"
    )
    assert not record_file(registry, "s").exists()


@scenario
@posix_only
async def test_a_runtime_that_ignores_sigterm_is_killed_after_the_grace_period(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    registry = ProcessRegistry(tmp_path)
    fake = await start_fake(tmp_path, cleanup, "--ignore-eof", "--ignore-term")
    registry.runtime_started("s", fake.process)
    make_it_a_previous_service(registry, "s")
    report = await registry.end_left_by_previous_service(grace=0.3)
    assert report.runtimes_ended == [fake.process.pid]
    await wait_until(
        lambda: not process_is_alive(fake.process.pid), what="the runtime's end"
    )


@scenario
@posix_only
async def test_a_process_that_only_has_the_same_id_is_not_ended(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    registry = ProcessRegistry(tmp_path)
    fake = await start_fake(tmp_path, cleanup, "--ignore-eof", "--ignore-term")
    registry.runtime_started("s", fake.process)
    path = record_file(registry, "s")
    record = json.loads(path.read_text())
    record["runtime"]["start"] = "a start time that is not the process's"
    record["service"] = a_dead_service()
    path.write_text(json.dumps(record))
    report = await registry.end_left_by_previous_service(grace=0.3)
    assert report.runtimes_ended == []
    assert process_is_alive(fake.process.pid)
    assert report.records_removed == 1  # the record is stale either way
    await fake.process.stop(grace=0.3)


@scenario
@posix_only
async def test_a_command_group_whose_runtime_is_gone_is_ended_whole(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    registry = ProcessRegistry(tmp_path)
    fake = await start_fake(tmp_path, cleanup, "--command", "--ignore-term")
    registry.runtime_started("s", fake.process)
    registry.command_started("s", fake.command)
    os.kill(fake.process.pid, signal.SIGKILL)  # the service and runtime are gone
    await fake.process.wait()
    assert process_is_alive(fake.command)  # the command is in a group of its own
    make_it_a_previous_service(registry, "s")
    report = await registry.end_left_by_previous_service(grace=0.5)
    assert report.groups_ended == [fake.command]
    await wait_until(
        lambda: not process_is_alive(fake.command), what="the command's end"
    )


@scenario
@posix_only
async def test_a_group_that_started_after_the_record_was_last_written_is_left_alone(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    # A group's ID is reused only when no member lives; a member that started after the
    # record's last write is therefore not the command that was recorded.
    registry = ProcessRegistry(tmp_path, clock=lambda: 1_000.0)
    fake = await start_fake(tmp_path, cleanup, "--command", "--ignore-term")
    registry.runtime_started("s", fake.process)
    registry.command_started("s", fake.command)
    make_it_a_previous_service(registry, "s")
    os.kill(fake.process.pid, signal.SIGKILL)
    await fake.process.wait()
    report = await registry.end_left_by_previous_service(grace=0.3)
    assert report.groups_ended == []
    assert process_is_alive(fake.command)


@scenario
@posix_only
async def test_the_service_s_own_group_is_never_signalled_whatever_a_record_says(
    tmp_path: Path, cleanup: Cleanup, monkeypatch: pytest.MonkeyPatch
) -> None:
    registry = ProcessRegistry(tmp_path)
    fake = await start_fake(tmp_path, cleanup)
    registry.runtime_started("s", fake.process)
    registry.command_started("s", os.getpgrp())  # a number a group can have
    make_it_a_previous_service(registry, "s")
    refused = forbid_signals(monkeypatch, [os.getpgrp(), os.getpid()])
    report = await registry.end_left_by_previous_service(grace=0.3)
    assert report.groups_ended == []
    assert refused == []
    await fake.process.stop()


@scenario
@posix_only
@pytest.mark.parametrize("number", [0, 1, -1, -4242, True, 4.0, "5", None])
async def test_a_group_that_cannot_be_one_is_refused_when_it_is_recorded(
    tmp_path: Path, cleanup: Cleanup, number: Any
) -> None:
    registry = ProcessRegistry(tmp_path)
    fake = await start_fake(tmp_path, cleanup)
    registry.runtime_started("s", fake.process)
    with pytest.raises(ProcessError):
        registry.command_started("s", number)
    assert registry.commands("s") == ()
    await fake.process.stop()


@scenario
@posix_only
async def test_a_record_written_by_hand_with_numbers_that_reach_others_signals_nothing(
    tmp_path: Path, cleanup: Cleanup, monkeypatch: pytest.MonkeyPatch
) -> None:
    # 0 is the service's group, a negative number is one other process, 1 is init (or a
    # container's), and the service's own number is itself. None of them is read as a
    # record, and none is signalled.
    registry = ProcessRegistry(tmp_path)
    decoy = await start_fake(tmp_path, cleanup, "--ignore-eof", "--ignore-term")
    refused = forbid_signals(
        monkeypatch,
        [0, 1, -decoy.process.pid, os.getpid(), os.getpgrp(), -1],
    )
    own = {"pid": os.getpid(), "start": _posix.start_token(os.getpid())}
    one = {"pid": 1, "start": _posix.start_token(1)}
    write_record(registry, "groups", runtime=None, commands=[0, 1, -decoy.process.pid])
    write_record(registry, "init", runtime=one, commands=[])
    write_record(registry, "service", runtime=own, commands=[])
    write_record(registry, "text", runtime={"pid": "1", "start": None}, commands=[])
    report = await registry.end_left_by_previous_service(grace=0.3)
    assert refused == []
    assert report.runtimes_ended == [] and report.groups_ended == []
    assert process_is_alive(decoy.process.pid)
    reasons = {line.split(":")[0]: line for line in report.skipped}
    assert "unreadable" in reasons["groups.json"]
    assert "unreadable" in reasons["init.json"]
    assert "unreadable" in reasons["text.json"]
    assert any("not a process to signal" in line for line in report.skipped)
    await decoy.process.stop(grace=0.3)


@scenario
@posix_only
async def test_a_process_that_is_not_a_session_leader_is_not_ended_with_its_start_token(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    # A runtime the layer started leads a session. A record that names another kind of
    # process, even with its real start token, is not about a runtime of ours.
    registry = ProcessRegistry(tmp_path)
    other = await asyncio.to_thread(
        subprocess.Popen, [sys.executable, "-c", "import time; time.sleep(60)"]
    )
    cleanup.popen(other)
    runtime = {"pid": other.pid, "start": _posix.start_token(other.pid)}
    write_record(registry, "s", runtime=runtime, commands=[])
    report = await registry.end_left_by_previous_service(grace=0.3)
    assert report.runtimes_ended == []
    assert any("not a session leader" in line for line in report.skipped)
    assert other.poll() is None


@scenario
@posix_only
async def test_the_records_of_a_service_that_is_running_are_left_alone(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    registry = ProcessRegistry(tmp_path)
    fake = await start_fake(tmp_path, cleanup)
    registry.runtime_started("s", fake.process)
    report = await registry.end_left_by_previous_service(grace=0.3)
    assert report.runtimes_ended == [] and report.records_removed == 0
    assert report.skipped and "running" in report.skipped[0]
    assert process_is_alive(fake.process.pid)
    await fake.process.stop()


@scenario
async def test_an_unreadable_record_is_skipped_and_kept(tmp_path: Path) -> None:
    registry = ProcessRegistry(tmp_path)
    registry.directory.mkdir(parents=True)
    (registry.directory / "broken.json").write_text("{not json")
    (registry.directory / "old.json").write_text(json.dumps({"version": 99}))
    report = await registry.end_left_by_previous_service(grace=0.3)
    assert report.records_removed == 0
    assert sorted(line.split(":")[0] for line in report.skipped) == [
        "broken.json",
        "old.json",
    ]


@scenario
@pytest.mark.skipif(not ON_WINDOWS, reason="Windows only")
async def test_on_windows_a_cleanup_only_clears_the_records(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    registry = ProcessRegistry(tmp_path)
    fake = await start_fake(tmp_path, cleanup)
    registry.runtime_started("s", fake.process)
    make_it_a_previous_service(registry, "s")
    report = await registry.end_left_by_previous_service()
    assert report.records_removed == 1 and report.runtimes_ended == []
    await fake.process.stop()


# ---- the process table ------------------------------------------------------------


@scenario
@posix_only
async def test_the_scan_finds_the_group_of_a_command_below_a_runtime(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    # A command's group is not the runtime's, so signalling the runtime's group misses it;
    # the scan after an accept is how the bridge finds it (ADR 0002, section 3).
    fake = await start_fake(tmp_path, cleanup, "--command")
    other = await start_fake(tmp_path, cleanup, "--command")
    assert _posix.command_groups_below(fake.process.pid) == {fake.command}
    assert _posix.command_groups_below(other.process.pid) == {other.command}
    await fake.process.stop()
    await other.process.stop()


@scenario
@posix_only
async def test_a_start_token_is_what_the_process_had_at_its_start_and_the_start_time_is_near_now(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    import time

    first = await start_fake(tmp_path, cleanup)
    token = _posix.start_token(first.process.pid)
    assert token is not None and token == first.process.started
    assert token == _posix.start_token(first.process.pid)
    started = _posix.start_time(first.process.pid)
    assert started is not None and abs(time.time() - started) < 120
    await first.process.stop()
    assert _posix.start_token(first.process.pid) is None  # gone
    assert _posix.start_time(first.process.pid) is None
