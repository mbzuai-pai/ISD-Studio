"""What the bridge records about its runtimes, and ending what a service left behind (ADR 0002, section 3).

The records and the cleanup are for macOS and Linux. On Windows each runtime's job object
ends everything with the service, so the cleanup there only clears the records.
"""

import asyncio
import json
import os
import stat
import subprocess
import sys
import threading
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

from isd_agent_bridge.process import (
    COMMAND,
    HELPER,
    CommandGroup,
    ProcessError,
    ProcessRegistry,
)
from isd_agent_bridge.process import records as records_module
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
    return registry.record_path(session)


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
        "boot": None if ON_WINDOWS else _posix.boot_id(),
        "runtime": runtime,
        "commands": commands,
        "written_at": time.time(),
    }
    record_file(registry, session).write_text(json.dumps(record))


def entry(pgid: int, leader: str | None = None, recorded: float | None = None) -> Any:
    """A command's group as a record stores it."""
    return {
        "pgid": pgid,
        "leader": leader,
        "recorded": time.time() if recorded is None else recorded,
    }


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
    assert [entry["pgid"] for entry in record["commands"]] == [4343]
    assert [group.pgid for group in registry.commands("session-1")] == [4343]
    assert record["service"]["pid"] == os.getpid()
    await fake.process.stop()


@scenario
async def test_changes_made_at_once_by_several_threads_are_all_kept(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    # The review of pull request 174 saw two groups recorded from two threads at once leave
    # one of them out: each read the record, added its group and wrote the record back, and
    # the later write lost the earlier. The registry takes one change at a time.
    registry = ProcessRegistry(tmp_path)
    fake = await start_fake(tmp_path, cleanup)
    registry.runtime_started("s", fake.process)
    groups = list(range(900_001, 900_025))
    gate = threading.Barrier(len(groups))

    def record(pgid: int) -> None:
        gate.wait()
        registry.command_started("s", pgid)

    threads = [threading.Thread(target=record, args=(g,)) for g in groups]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert sorted(g.pgid for g in registry.commands("s")) == groups

    # and ending them from as many threads leaves none
    gate = threading.Barrier(len(groups))

    def forget(pgid: int) -> None:
        gate.wait()
        registry.command_ended("s", pgid)

    threads = [threading.Thread(target=forget, args=(g,)) for g in groups]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert registry.commands("s") == ()
    await fake.process.stop()


@scenario
async def test_a_group_is_a_command_or_a_helper_and_an_older_record_reads_as_a_command(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    registry = ProcessRegistry(tmp_path)
    fake = await start_fake(tmp_path, cleanup)
    registry.runtime_started("s", fake.process)
    assert registry.command_started("s", 4242).kind == COMMAND
    assert registry.command_started("s", 4343, kind=HELPER).kind == HELPER
    kinds = {g.pgid: g.kind for g in registry.commands("s")}
    assert kinds == {4242: COMMAND, 4343: HELPER}
    # a command's entry is what it always was; only a helper's says so
    entries = json.loads(record_file(registry, "s").read_text())["commands"]
    assert {e["pgid"]: e.get("kind") for e in entries} == {4242: None, 4343: HELPER}
    assert "kind" not in next(e for e in entries if e["pgid"] == 4242)
    # a record written before the field existed, and one with a kind nobody knows
    assert CommandGroup.from_json({"pgid": 5, "leader": None, "recorded": 1.0}) == (
        CommandGroup(5, None, 1.0, COMMAND)
    )
    assert (
        CommandGroup.from_json(
            {"pgid": 5, "leader": None, "recorded": 1.0, "kind": "daemon"}
        )
        is None
    )
    await fake.process.stop()


@scenario
@posix_only
async def test_the_commands_of_a_session_with_no_runtime_are_ended_when_they_pass_the_check(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    registry = ProcessRegistry(tmp_path)
    runtime = await start_fake(tmp_path, cleanup, "--command", "--leave-command")
    registry.runtime_started("s", runtime.process)
    registry.command_started("s", runtime.command)  # alive: ended
    registry.command_started("s", 900_123)  # nothing has the number: gone
    registry.command_started("s", os.getpid(), kind=HELPER)  # not ours to end
    await runtime.process.stop()  # the runtime exits; its command may outlive it
    registry.runtime_ended("s", commands_left=[g.pgid for g in registry.commands("s")])

    done = await registry.end_commands("s", grace=0.3)

    assert [g.pgid for g in done.ended] == [runtime.command]
    assert not process_is_alive(runtime.command)
    assert [g.pgid for g, _ in done.skipped] == [os.getpid()]
    assert not any(g.pgid == 900_123 for g in done.ended + done.left)
    # what was ended and what is gone left the record; a refusal for a reason that says
    # the number is another process's now left it too: it is not the group recorded
    assert registry.commands("s") == ()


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
    assert record["runtime"] is None
    assert [entry["pgid"] for entry in record["commands"]] == [4343]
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


@pytest.mark.parametrize("path", ["empty", "false tools first"])
@posix_only
def test_the_path_has_no_say_in_what_is_read_and_ended(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, path: str
) -> None:
    ran = tmp_path / "ran"
    if path == "empty":
        monkeypatch.setenv("PATH", "")
    else:
        (tmp_path / "bin").mkdir()
        for name in ("ps", "sysctl"):
            false = tmp_path / "bin" / name
            false.write_text(f"#!/bin/sh\necho {name} >> '{ran}'\necho 0\n")
            false.chmod(0o755)
        monkeypatch.setenv(
            "PATH", f"{tmp_path / 'bin'}{os.pathsep}{os.environ['PATH']}"
        )

    def no_proc() -> list[Any]:
        raise OSError("no /proc")

    # Linux reads /proc, and starts ps only where there is none
    monkeypatch.setattr(_posix, "_proc_table", no_proc)
    assert os.getpid() in [row.pid for row in _posix.process_table()]
    assert _posix._ps_start_text(os.getpid())
    assert _posix.boot_id()
    asyncio.run(a_left_runtime_is_ended(tmp_path))
    assert not ran.exists()


async def a_left_runtime_is_ended(tmp_path: Path) -> None:
    cleanup = Cleanup()
    try:
        registry = ProcessRegistry(tmp_path)
        fake = await start_fake(tmp_path, cleanup, "--command", "--ignore-eof")
        registry.runtime_started("s", fake.process)
        make_it_a_previous_service(registry, "s")
        report = await ProcessRegistry(tmp_path).end_left_by_previous_service(grace=0.5)
        assert report.runtimes_ended == [fake.process.pid]
        await wait_until(
            lambda: not process_is_alive(fake.process.pid), what="the runtime's end"
        )
    finally:
        cleanup.end_all()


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
    fake.process.kill()  # the service and runtime are gone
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
async def test_a_group_whose_leader_is_the_recorded_one_is_ended_whatever_the_clock_says(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    # The leader's start token is the group's identity while the leader lives.
    registry = ProcessRegistry(tmp_path, clock=lambda: 1_000.0)
    fake = await start_fake(tmp_path, cleanup, "--command", "--ignore-term")
    registry.runtime_started("s", fake.process)
    registry.command_started("s", fake.command)
    (group,) = registry.commands("s")
    assert group.leader == _posix.start_token(fake.command)
    make_it_a_previous_service(registry, "s")
    fake.process.kill()
    await fake.process.wait()
    report = await registry.end_left_by_previous_service(grace=0.3)
    assert report.groups_ended == [fake.command]
    await wait_until(
        lambda: not process_is_alive(fake.command), what="the command's end"
    )


@scenario
@posix_only
async def test_a_group_whose_leader_has_another_start_token_is_left_alone(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    # The recorded group is gone and its ID is another process's now: the ID of a leader
    # with a different start token.
    registry = ProcessRegistry(tmp_path)
    fake = await start_fake(tmp_path, cleanup, "--command", "--ignore-term")
    other = await asyncio.to_thread(
        subprocess.Popen, [sys.executable, "-c", "import time; time.sleep(60)"]
    )
    cleanup.popen(other)
    write_record(
        registry,
        "s",
        runtime=None,
        commands=[entry(fake.command, leader="a token that is not this process's")],
    )
    report = await registry.end_left_by_previous_service(grace=0.3)
    assert report.groups_ended == []
    assert any("belongs to another process" in line for line in report.skipped)
    assert process_is_alive(fake.command) and other.poll() is None
    assert not record_file(registry, "s").exists()  # the record is stale, so it goes


@scenario
@posix_only
async def test_a_group_whose_leader_is_gone_is_ended_if_a_member_started_before_the_record(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    # The command exited and left a member in its group: only the ADR's rule is left.
    registry = ProcessRegistry(tmp_path)
    fake = await start_fake(tmp_path, cleanup, "--command-tree")
    member = fake.started("member")
    assert not process_is_alive(fake.command) and process_is_alive(member)
    registry.runtime_started("s", fake.process)
    registry.command_started("s", fake.command)
    (group,) = registry.commands("s")
    assert group.leader is None  # the leader was gone when it was recorded
    make_it_a_previous_service(registry, "s")
    fake.process.kill()
    await fake.process.wait()
    report = await registry.end_left_by_previous_service(grace=0.3)
    assert report.groups_ended == [fake.command]
    await wait_until(lambda: not process_is_alive(member), what="the member's end")


@scenario
@posix_only
async def test_a_group_whose_members_started_after_the_record_was_written_is_left_alone(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    # No leader to tell by, and every member started later than the record: the group is
    # not the one that was recorded, even though the number is the same.
    registry = ProcessRegistry(tmp_path, clock=lambda: time.time() - 30)
    fake = await start_fake(tmp_path, cleanup, "--command-tree")
    member = fake.started("member")
    registry.runtime_started("s", fake.process)
    registry.command_started("s", fake.command)
    make_it_a_previous_service(registry, "s")
    fake.process.kill()
    await fake.process.wait()
    report = await registry.end_left_by_previous_service(grace=0.3)
    assert report.groups_ended == []
    assert any("no member started before" in line for line in report.skipped), (
        report.skipped
    )
    assert process_is_alive(member)
    # it may still be what was recorded, so the record stays (ADR 0005, point 4)
    assert report.records_removed == 0
    assert [g.pgid for g in registry.commands("s")] == [fake.command]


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
    # group or a runtime, and none is signalled.
    registry = ProcessRegistry(tmp_path)
    decoy = await start_fake(tmp_path, cleanup, "--ignore-eof", "--ignore-term")
    refused = forbid_signals(
        monkeypatch,
        [0, 1, -decoy.process.pid, os.getpid(), os.getpgrp(), -1],
    )
    own = {"pid": os.getpid(), "start": _posix.start_token(os.getpid())}
    one = {"pid": 1, "start": _posix.start_token(1)}
    write_record(
        registry,
        "groups",
        runtime=None,
        commands=[entry(0), entry(1), entry(-decoy.process.pid)],
    )
    write_record(registry, "numbers", runtime=None, commands=[4242])  # not a group
    write_record(registry, "init", runtime=one, commands=[])
    write_record(registry, "service", runtime=own, commands=[])
    write_record(registry, "text", runtime={"pid": "1", "start": None}, commands=[])
    write_record(
        registry,
        "own",
        runtime=None,
        commands=[entry(os.getpgrp()), entry(os.getpid())],
    )
    report = await registry.end_left_by_previous_service(grace=0.3)
    assert refused == []
    assert report.runtimes_ended == [] and report.groups_ended == []
    assert process_is_alive(decoy.process.pid)
    reasons = {line.split(":")[0]: line for line in report.skipped}
    for name in ("groups", "numbers", "init", "text"):
        assert "unreadable" in reasons[registry.record_path(name).name]
    assert any("not a process to signal" in line for line in report.skipped)
    assert any("not a group this service may signal" in line for line in report.skipped)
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


@scenario
@posix_only
async def test_a_start_token_does_not_change_with_the_time_zone(
    tmp_path: Path, cleanup: Cleanup, monkeypatch: pytest.MonkeyPatch
) -> None:
    # ps prints a start in the zone it is given. A token that followed the zone would make
    # a runtime unrecognisable after the zone changed, and the cleanup would leave it
    # running while its session resumed in a new one.
    fake = await start_fake(tmp_path, cleanup, "--ignore-eof")
    tokens: set[str | None] = set()
    for zone in ("UTC0", "Asia/Tokyo", "America/Los_Angeles"):
        monkeypatch.setenv("TZ", zone)
        tokens.add(_posix.start_token(fake.process.pid))
        started = _posix.start_time(fake.process.pid)
        assert started is not None and abs(time.time() - started) < 120, zone
    assert len(tokens) == 1 and None not in tokens


# ---- S1-S4: records that fail, keep and refuse -----------------------------------


def rewrite(registry: ProcessRegistry, session: str, **changes: Any) -> None:
    path = record_file(registry, session)
    record = json.loads(path.read_text())
    record.update(changes)
    path.write_text(json.dumps(record))


@scenario
@posix_only
async def test_a_record_that_makes_the_cleanup_fail_does_not_stop_the_others(
    tmp_path: Path, cleanup: Cleanup, monkeypatch: pytest.MonkeyPatch
) -> None:
    registry = ProcessRegistry(tmp_path)
    first = await start_fake(tmp_path, cleanup, "--ignore-eof")
    second = await start_fake(tmp_path, cleanup, "--ignore-eof")
    for name, fake in (("a", first), ("b", second)):
        registry.runtime_started(name, fake.process)
        make_it_a_previous_service(registry, name)
    real = _posix.end_group
    calls: list[int] = []

    async def flaky(pgid: int, *, grace: float, poll: float = 0.05) -> bool:
        calls.append(pgid)
        if len(calls) == 1:
            raise PermissionError("not ours")
        return await real(pgid, grace=grace, poll=poll)

    monkeypatch.setattr(_posix, "end_group", flaky)
    report = await registry.end_left_by_previous_service(grace=0.5)
    assert report.runtimes_ended == [second.process.pid]
    assert report.skipped == [f"{record_file(registry, 'a').name}: PermissionError"]
    assert record_file(registry, "a").exists()  # not done with, so still there
    assert not record_file(registry, "b").exists()
    assert process_is_alive(first.process.pid)


@scenario
async def test_a_new_runtime_of_a_session_keeps_the_groups_the_last_one_left(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    registry = ProcessRegistry(tmp_path)
    first = await start_fake(tmp_path, cleanup, "--command")
    registry.runtime_started("s", first.process)
    registry.command_started("s", first.command)
    (recorded,) = registry.commands("s")
    registry.runtime_ended("s", commands_left=[first.command])
    second = await start_fake(tmp_path, cleanup)
    registry.runtime_started("s", second.process)
    assert registry.commands("s") == (recorded,)  # the same entry, with its token
    record = json.loads(record_file(registry, "s").read_text())
    assert record["runtime"]["pid"] == second.process.pid
    await first.process.stop()
    await second.process.stop()


@scenario
@posix_only
async def test_the_boot_of_this_machine_is_known_and_written_in_each_record(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    boot = _posix.boot_id()
    assert boot and boot == _posix.boot_id()
    registry = ProcessRegistry(tmp_path)
    fake = await start_fake(tmp_path, cleanup)
    registry.runtime_started("s", fake.process)
    assert json.loads(record_file(registry, "s").read_text())["boot"] == boot
    await fake.process.stop()


@scenario
@posix_only
async def test_a_record_from_another_boot_ends_nothing_and_goes(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    registry = ProcessRegistry(tmp_path)
    fake = await start_fake(tmp_path, cleanup, "--command", "--ignore-eof")
    registry.runtime_started("s", fake.process)
    registry.command_started("s", fake.command)
    make_it_a_previous_service(registry, "s")
    rewrite(registry, "s", boot="the boot before the last one")
    report = await registry.end_left_by_previous_service(grace=0.3)
    assert report.runtimes_ended == [] and report.groups_ended == []
    assert any("earlier boot" in line for line in report.skipped)
    assert not record_file(registry, "s").exists()  # nothing of it can be alive
    assert process_is_alive(fake.process.pid) and process_is_alive(fake.command)


@scenario
@posix_only
async def test_when_the_boot_is_not_known_nothing_is_ended_and_the_record_stays(
    tmp_path: Path, cleanup: Cleanup, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(_posix, "boot_id", lambda: None)
    registry = ProcessRegistry(tmp_path)
    fake = await start_fake(tmp_path, cleanup, "--ignore-eof")
    registry.runtime_started("s", fake.process)
    make_it_a_previous_service(registry, "s")
    report = await registry.end_left_by_previous_service(grace=0.3)
    assert report.runtimes_ended == []
    assert any("boot is not known" in line for line in report.skipped)
    assert record_file(registry, "s").exists()
    assert process_is_alive(fake.process.pid)


@scenario
@posix_only
async def test_a_record_of_the_version_before_the_checks_is_not_read(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    # Its groups have no leader's token and no time: nothing can tell them from another's.
    registry = ProcessRegistry(tmp_path)
    fake = await start_fake(tmp_path, cleanup, "--command", "--ignore-eof")
    registry.runtime_started("s", fake.process)
    registry.command_started("s", fake.command)
    make_it_a_previous_service(registry, "s")
    rewrite(registry, "s", version=VERSION - 1, commands=[fake.command])
    report = await registry.end_left_by_previous_service(grace=0.3)
    assert report.runtimes_ended == [] and report.groups_ended == []
    assert any("unreadable" in line for line in report.skipped)
    assert process_is_alive(fake.process.pid) and process_is_alive(fake.command)


@scenario
@posix_only
async def test_the_cleanup_signals_the_runtimes_whole_group_and_what_it_holds(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    # SIGTERM to the group reaches a child of the runtime that the runtime itself ignores
    # it for: the child notes it. A signal to the runtime alone would not reach it.
    note = tmp_path / "note"
    registry = ProcessRegistry(tmp_path)
    fake = await start_fake(
        tmp_path, cleanup, "--child", str(note), "--ignore-eof", "--ignore-term"
    )
    child = fake.started("child")
    registry.runtime_started("s", fake.process)
    make_it_a_previous_service(registry, "s")
    report = await registry.end_left_by_previous_service(grace=0.5)
    assert report.runtimes_ended == [fake.process.pid]
    await wait_until(lambda: not process_is_alive(child), what="the child's end")
    assert note.read_text() == "term"


@scenario
@posix_only
async def test_a_record_whose_service_is_another_running_process_is_left_alone(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    registry = ProcessRegistry(tmp_path)
    other = await asyncio.to_thread(
        subprocess.Popen, [sys.executable, "-c", "import time; time.sleep(60)"]
    )
    cleanup.popen(other)
    fake = await start_fake(tmp_path, cleanup, "--ignore-eof")
    registry.runtime_started("s", fake.process)
    token = _posix.start_token(other.pid)
    for service in (
        {"pid": other.pid, "start": token},
        {"pid": other.pid, "start": None},
    ):
        rewrite(registry, "s", service=service)
        report = await registry.end_left_by_previous_service(grace=0.3)
        assert report.runtimes_ended == []
        assert any("its service is running" in line for line in report.skipped)
        assert record_file(registry, "s").exists() and process_is_alive(
            fake.process.pid
        )
    # the same ID with another start token is another process: the service is gone
    rewrite(registry, "s", service={"pid": other.pid, "start": "the one before"})
    report = await registry.end_left_by_previous_service(grace=0.3)
    assert report.runtimes_ended == [fake.process.pid]


@scenario
@posix_only
async def test_a_runtime_recorded_without_a_start_token_is_left_alone_and_said(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    registry = ProcessRegistry(tmp_path)
    fake = await start_fake(tmp_path, cleanup, "--ignore-eof")
    write_record(
        registry, "s", runtime={"pid": fake.process.pid, "start": None}, commands=[]
    )
    report = await registry.end_left_by_previous_service(grace=0.3)
    assert report.runtimes_ended == []
    assert any("no start token" in line for line in report.skipped)
    assert process_is_alive(fake.process.pid)


# ---- when the cleanup cannot tell --------------------------------------------------


@scenario
@posix_only
async def test_a_group_with_no_recorded_leader_whose_id_is_in_use_stays_recorded(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    registry = ProcessRegistry(tmp_path)
    fake = await start_fake(tmp_path, cleanup, "--command", "--ignore-term")
    write_record(registry, "s", runtime=None, commands=[entry(fake.command)])
    report = await registry.end_left_by_previous_service(grace=0.3)
    assert report.groups_ended == [] and report.records_removed == 0
    assert any("no leader was recorded" in line for line in report.skipped)
    assert process_is_alive(fake.command)
    assert [g.pgid for g in registry.commands("s")] == [fake.command]


@scenario
@posix_only
async def test_a_group_recorded_with_no_leader_is_not_ended_when_a_process_has_its_id_now(
    tmp_path: Path, cleanup: Cleanup, monkeypatch: pytest.MonkeyPatch
) -> None:
    from isd_agent_bridge.process.commands import CommandGroup, is_alive, why_not

    # No leader was recorded: no process had the ID then (so one that has it now started
    # later and its group is its own), or on macOS ``ps`` could not read the leader's start
    # (so it may be the leader). Either way it is not ended, whatever the clock's slack
    # says, and the reason does not say the ID is another process's.
    recorded = time.time()
    await asyncio.sleep(0.5)
    fake = await start_fake(tmp_path, cleanup, "--ignore-eof", "--ignore-term")
    refused = forbid_signals(monkeypatch, [fake.process.pid])
    group = CommandGroup(fake.process.pid, None, recorded)
    assert why_not(group) == "a process has its ID, and no leader was recorded"
    assert is_alive(group) is None  # not False, which would drop its record
    assert refused == []
    monkeypatch.undo()
    await fake.process.stop(grace=0.3)


@scenario
@posix_only
async def test_a_service_that_exists_but_whose_start_token_cannot_be_read_is_taken_for_running(
    tmp_path: Path, cleanup: Cleanup, monkeypatch: pytest.MonkeyPatch
) -> None:
    # ps failed or timed out: the ID is there, so the service may be, and what it recorded
    # is left alone (it says "when unsure, True").
    registry = ProcessRegistry(tmp_path)
    service = await start_fake(tmp_path, cleanup, "--ignore-eof")
    runtime = await start_fake(tmp_path, cleanup, "--ignore-eof")
    write_record(
        registry,
        "s",
        runtime={
            "pid": runtime.process.pid,
            "start": _posix.start_token(runtime.process.pid),
        },
        commands=[],
    )
    rewrite(
        registry,
        "s",
        service={
            "pid": service.process.pid,
            "start": _posix.start_token(service.process.pid),
        },
    )
    monkeypatch.setattr(records_module, "_start_token", lambda pid: None)
    report = await registry.end_left_by_previous_service(grace=0.3)
    assert report.runtimes_ended == []
    assert any("its service is running" in line for line in report.skipped)
    assert process_is_alive(runtime.process.pid) and record_file(registry, "s").exists()


@scenario
@posix_only
async def test_a_group_that_could_not_be_checked_keeps_its_record_until_it_can(
    tmp_path: Path, cleanup: Cleanup, monkeypatch: pytest.MonkeyPatch
) -> None:
    registry = ProcessRegistry(tmp_path)
    fake = await start_fake(tmp_path, cleanup, "--command-tree")
    member = fake.started("member")  # the command left; a member holds its group
    write_record(registry, "s", runtime=None, commands=[entry(fake.command)])

    def broken(*args: Any, **kwargs: Any) -> Any:
        raise subprocess.TimeoutExpired("ps", 10)

    monkeypatch.setattr(_posix, "process_table", broken)
    report = await registry.end_left_by_previous_service(grace=0.3)
    assert report.groups_ended == []
    assert any("could not be read" in line for line in report.skipped)
    assert record_file(registry, "s").exists() and process_is_alive(member)
    monkeypatch.undo()
    again = await registry.end_left_by_previous_service(grace=0.3)
    assert again.groups_ended == [fake.command]  # the next start can check it
    assert not record_file(registry, "s").exists()
    await wait_until(lambda: not process_is_alive(member), what="the member's end")


@scenario
@posix_only
async def test_the_cleanup_says_when_a_runtime_is_gone_or_its_id_is_another_process(
    tmp_path: Path,
) -> None:
    registry = ProcessRegistry(tmp_path)
    gone = a_dead_service()["pid"]
    write_record(
        registry, "s", runtime={"pid": gone, "start": "an-earlier-token"}, commands=[]
    )
    report = await registry.end_left_by_previous_service(grace=0.3)
    assert any(
        f"runtime {gone}: gone, or its ID is another process's" in line
        for line in report.skipped
    )
    assert not record_file(registry, "s").exists()  # nothing of it is left to end


@scenario
@posix_only
async def test_a_runtime_whose_start_token_cannot_be_read_keeps_its_record(
    tmp_path: Path, cleanup: Cleanup, monkeypatch: pytest.MonkeyPatch
) -> None:
    registry = ProcessRegistry(tmp_path)
    fake = await start_fake(tmp_path, cleanup, "--ignore-eof")
    write_record(
        registry,
        "s",
        runtime={
            "pid": fake.process.pid,
            "start": _posix.start_token(fake.process.pid),
        },
        commands=[],
    )
    monkeypatch.setattr(records_module, "_start_token", lambda pid: None)  # ps failed
    report = await registry.end_left_by_previous_service(grace=0.3)
    assert report.runtimes_ended == []
    assert any("its start token could not be read" in line for line in report.skipped)
    assert process_is_alive(fake.process.pid) and record_file(registry, "s").exists()
    monkeypatch.undo()
    again = await registry.end_left_by_previous_service(grace=0.3)
    assert again.runtimes_ended == [fake.process.pid]  # the next start can tell


# ---- the files ---------------------------------------------------------------------


@scenario
async def test_session_ids_that_differ_only_in_case_or_look_like_devices_get_files_of_their_own(
    tmp_path: Path,
) -> None:
    registry = ProcessRegistry(tmp_path)
    names = [
        registry.record_path(name).name for name in ("a", "A", "con", "CON", "é", "a b")
    ]
    assert len(set(names)) == len(names)
    assert all(
        name == name.lower() for name in names
    )  # nothing for a case-blind system to merge
    assert registry.record_path("con").name == "s-con.json"  # not a device's name
    assert registry.record_path("a b").name == "s-a%20b.json"
    assert registry.record_path("é").name == "s-%c3%a9.json"
    with pytest.raises(ProcessError, match="too long"):
        registry.record_path("x" * 1000)


@scenario
@posix_only
async def test_the_folders_of_the_records_are_for_their_owner_only_whatever_the_umask(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    old = os.umask(0o000)
    try:
        registry = ProcessRegistry(tmp_path)
        fake = await start_fake(tmp_path, cleanup)
        registry.runtime_started("s", fake.process)
        # an old folder with a wider mode is closed too
        os.chmod(registry.directory, 0o755)
        registry.runtime_started("s", fake.process)
    finally:
        os.umask(old)
    assert stat.S_IMODE(registry.directory.stat().st_mode) == 0o700
    assert stat.S_IMODE(registry.directory.parent.stat().st_mode) == 0o700
    assert stat.S_IMODE(record_file(registry, "s").stat().st_mode) == 0o600
    await fake.process.stop()


@scenario
async def test_a_record_is_flushed_to_the_disk_before_it_replaces_the_old_one(
    tmp_path: Path, cleanup: Cleanup, monkeypatch: pytest.MonkeyPatch
) -> None:
    synced: list[int] = []
    real = os.fsync

    def recording(descriptor: int) -> None:
        synced.append(descriptor)
        real(descriptor)

    monkeypatch.setattr(os, "fsync", recording)
    registry = ProcessRegistry(tmp_path)
    fake = await start_fake(tmp_path, cleanup)
    registry.runtime_started("s", fake.process)
    assert synced
    await fake.process.stop()


@scenario
async def test_a_temporary_file_of_a_service_that_died_is_removed_and_a_live_ones_is_not(
    tmp_path: Path,
) -> None:
    registry = ProcessRegistry(tmp_path)
    registry.directory.mkdir(parents=True)
    dead = await asyncio.to_thread(subprocess.Popen, [sys.executable, "-c", "pass"])
    dead.wait()
    stale = registry.directory / f".s-a.json.{dead.pid}.tmp"
    mine = registry.directory / f".s-b.json.{os.getpid()}.tmp"
    stale.write_text("{")
    mine.write_text("{")
    await registry.end_left_by_previous_service(grace=0.3)
    assert not stale.exists() and mine.exists()


@scenario
@posix_only
async def test_the_process_table_is_read_the_same_whatever_the_way(
    tmp_path: Path,
) -> None:
    row = next(r for r in _posix.process_table() if r.pid == os.getpid())
    assert (row.ppid, row.pgid, row.zombie) == (os.getppid(), os.getpgrp(), False)


@scenario
@posix_only
async def test_a_proc_stat_line_is_read_whatever_the_process_is_called(
    tmp_path: Path,
) -> None:
    line = "4321 (a b) c) d) S 77 4300 4300 0 -1 4194560 0 0 0 0"
    assert _posix.parse_proc_stat(4321, line) == _posix.ProcessRow(
        4321, 77, 4300, False
    )
    zombie = line.replace(" S ", " Z ")
    assert _posix.parse_proc_stat(4321, zombie) == _posix.ProcessRow(
        4321, 77, 4300, True
    )
    assert _posix.parse_proc_stat(1, "garbage") is None


@scenario
@posix_only
async def test_an_unreadable_process_table_makes_the_check_a_refusal_not_an_error(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from isd_agent_bridge.process.commands import CommandGroup, why_not

    def broken(*args: Any, **kwargs: Any) -> Any:
        raise subprocess.TimeoutExpired("ps", 10)

    monkeypatch.setattr(_posix, "process_table", broken)
    # a group with no leader's token, in a number that is the service's parent's group:
    # the check reads the table, cannot, and refuses
    group = CommandGroup(999_999, None, 1.0)
    monkeypatch.setattr(_posix, "may_signal", lambda number: True)
    assert why_not(group) == "the process table could not be read"


# -- the records of groups, and what an unreadable table does to them (review round 2, S19)


@scenario
async def test_a_group_recorded_again_replaces_its_record_whatever_its_kind(
    tmp_path: Path, cleanup: Cleanup
) -> None:
    # N2: a record of a number that is already recorded replaces it. The tests of the
    # record read it into a dictionary by number, which hides a second entry, so this reads
    # the file and the list.
    registry = ProcessRegistry(tmp_path)
    fake = await start_fake(tmp_path, cleanup)
    registry.runtime_started("s", fake.process)
    registry.command_started("s", 4242, kind=HELPER)
    registry.command_started("s", 4343, kind=COMMAND)
    registry.command_started("s", 4242, kind=COMMAND)  # promoted
    kinds = [(g.pgid, g.kind) for g in registry.commands("s")]
    assert sorted(kinds) == [(4242, COMMAND), (4343, COMMAND)]
    stored = json.loads(record_file(registry, "s").read_text())["commands"]
    assert sorted(entry["pgid"] for entry in stored) == [4242, 4343]
    await fake.process.stop()


@scenario
@posix_only
async def test_an_unreadable_process_table_is_not_taken_as_a_group_being_gone(
    tmp_path: Path, cleanup: Cleanup, monkeypatch: pytest.MonkeyPatch
) -> None:
    # N3 (is_alive) and N4 (end_commands): the record promises that a group stays recorded
    # until no member is alive, and a table that cannot be read says nothing of that.
    from isd_agent_bridge.process.commands import UNREADABLE, is_alive

    registry = ProcessRegistry(tmp_path)
    runtime = await start_fake(tmp_path, cleanup)
    registry.runtime_started("s", runtime.process)
    group = registry.command_started("s", 900_123)  # nothing has the number now
    await runtime.process.stop()
    registry.runtime_ended("s", commands_left=[900_123])

    def broken(*args: Any, **kwargs: Any) -> Any:
        raise subprocess.TimeoutExpired("ps", 10)

    monkeypatch.setattr(_posix, "process_table", broken)
    monkeypatch.setattr(_posix, "group_members", broken)
    monkeypatch.setattr(_posix, "may_signal", lambda number: True)

    assert is_alive(group) is None  # not False, which says "gone"
    done = await registry.end_commands("s", grace=0.3)
    assert done.ended == [] and done.left == []
    assert [(g.pgid, why) for g, why in done.skipped] == [(900_123, UNREADABLE)]
    assert [g.pgid for g in registry.commands("s")] == [900_123]  # still recorded
