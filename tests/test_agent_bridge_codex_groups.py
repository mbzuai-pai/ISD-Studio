"""The groups below the app-server: what is recorded, for how long, and what ends it.

The review of pull request 174 ran the adapter against Codex 0.160.1 and found that a
command that yielded (the turn ends, the command runs on, ``item/completed`` comes when it
exits), a turn that ends on ``turn/interrupt`` with its command running, and two commands at
once each made the record of a running command's group empty, and that nothing then ended the
command when the app-server did not. The fake now does each of the three (``outlives_turn``,
``ends_on_interrupt``, ``commands`` with ``process_id`` out of order), and the tests below
end the command with a close that the app-server leaves its commands through, with a close
that needs the force, and with a stop of the turn.
"""

import asyncio
import os
import signal
import threading
import time
from pathlib import Path
from typing import Any

import pytest
from agent_bridge_codex_support import (
    FakeCodex,
    ask,
    cleanup,
    command_recorded,
    end_app_server_with_its_command_recorded,
    kinds,
    only,
    opened,
    recorded_groups,
    server_pids,
)
from agent_bridge_contract import turn
from agent_bridge_process_support import (
    ON_WINDOWS,
    process_is_alive,
    scenario,
    wait_until,
)

from isd_agent_bridge import ApprovalReply
from isd_agent_bridge.codex import session as session_module
from isd_agent_bridge.process import COMMAND, HELPER, RuntimeProcess
from isd_agent_bridge.process import groups as groups_module
from isd_agent_bridge.process import records as records_module
from isd_agent_bridge.process import runtime as runtime_module
from isd_agent_bridge.process.commands import UNREADABLE

pytestmark = pytest.mark.skipif(ON_WINDOWS, reason="process groups are POSIX")

# an app-server that exits when asked and leaves its commands running, and one that has to be
# ended by force: the two ways a close must still end a command
LEAVES = {"FAKE_CODEX_LEAVE_COMMANDS": "1"}
IGNORES = {"FAKE_CODEX_IGNORE_TERM": "1", "FAKE_CODEX_IGNORE_EOF": "1"}


def children(fake: FakeCodex) -> list[int]:
    return [int(entry["pid"]) for entry in fake.events("command")]


@scenario
async def test_a_command_that_outlives_its_turn_stays_recorded_until_it_is_gone(
    tmp_path: Path,
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        fake.play({"command": True, "seconds": 60, "outlives_turn": True})
        turn_id = await adapter.send(info.session_id, turn("run it"))
        assert (await stream.kind("turn.ended")).data["status"] == "completed"
        await wait_until(lambda: bool(fake.events("command")), what="the command")
        (child,) = children(fake)
        await wait_until(
            lambda: child in recorded_groups(adapter, info.session_id),
            what="the record of the command's group",
        )
        # the turn is over, the command is not: the record still holds its group
        assert process_is_alive(child)
        assert child in recorded_groups(adapter, info.session_id)

        os.killpg(child, signal.SIGKILL)  # type: ignore[attr-defined,unused-ignore]
        # Codex reports the command's end when it exits, filed under the turn it began in
        late = await stream.kind("command.ended")
        assert late.turn_id == turn_id
        # and the record goes when a scan finds nobody alive in the group
        await wait_until(
            lambda: recorded_groups(adapter, info.session_id) == [],
            what="the record to be dropped once the group is gone",
        )
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@pytest.mark.parametrize("how", ["leaves", "ignores"])
@scenario
async def test_a_close_ends_a_command_that_outlived_its_turn(
    tmp_path: Path, how: str
) -> None:
    environment = LEAVES if how == "leaves" else IGNORES
    fake, adapter, info, stream = await opened(
        tmp_path, environment=environment, exit_grace=0.3
    )
    try:
        fake.play({"command": True, "seconds": 60, "outlives_turn": True})
        await adapter.send(info.session_id, turn("run it"))
        await stream.kind("turn.ended")
        await wait_until(lambda: bool(fake.events("command")), what="the command")
        (child,) = children(fake)
        await wait_until(
            lambda: child in recorded_groups(adapter, info.session_id),
            what="the record of the command's group",
        )
        (server,) = server_pids(fake)

        await adapter.close(info.session_id)

        assert not process_is_alive(server)
        assert not process_is_alive(child)
        assert adapter.registry.commands(info.session_id) == ()
    finally:
        cleanup(fake)


@scenario
async def test_an_interrupt_of_a_later_turn_leaves_the_earlier_commands_group_recorded(
    tmp_path: Path,
) -> None:
    # Codex ends the turn on turn/interrupt and does not touch the command, which has no
    # item/completed to come: the group stays recorded, and the close ends it
    fake, adapter, info, stream = await opened(tmp_path, environment=LEAVES)
    try:
        fake.play({"command": True, "seconds": 60, "outlives_turn": True})
        await adapter.send(info.session_id, turn("run it"))
        await stream.kind("turn.ended")
        await wait_until(lambda: bool(fake.events("command")), what="the command")
        (child,) = children(fake)
        await wait_until(
            lambda: child in recorded_groups(adapter, info.session_id),
            what="the record of the command's group",
        )

        fake.next_turn_does_not_end()
        await adapter.send(info.session_id, turn("think"))
        await stream.kind("turn.started")
        await adapter.interrupt(info.session_id)
        assert (await stream.kind("turn.ended")).data["status"] == "interrupted"
        assert (
            len(fake.received("turn/interrupt")) == 1
        )  # the turn's own: no command of it
        assert len(set(server_pids(fake))) == 1
        assert process_is_alive(child)
        assert child in recorded_groups(adapter, info.session_id)

        await adapter.close(info.session_id)
        assert not process_is_alive(child)
        assert adapter.registry.commands(info.session_id) == ()
    finally:
        cleanup(fake)


@scenario
async def test_two_commands_at_once_are_both_recorded_whatever_their_process_ids(
    tmp_path: Path,
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        fake.play(
            {
                "commands": [
                    {"seconds": 60, "process_id": "2"},
                    {"seconds": 60, "process_id": "1"},
                ]
            }
        )
        await adapter.send(info.session_id, turn("run both"))
        await wait_until(lambda: len(fake.events("command")) == 2, what="both commands")
        first, second = children(fake)
        await wait_until(
            lambda: {first, second} <= set(recorded_groups(adapter, info.session_id)),
            what="the records of both groups",
        )
        # the groups can be on record before both commands are announced
        await wait_until(
            lambda: len(only(stream.seen, "command.started")) == 2,
            what="both announcements",
        )
        # Codex's own handle for a command is not a process ID and does not leave as one
        started = only(stream.seen, "command.started")
        assert [e.data["codex_process_id"] for e in started] == ["2", "1"]
        assert all("process_id" not in e.data for e in started)

        await adapter.close(info.session_id)
        assert not process_is_alive(first) and not process_is_alive(second)
        assert adapter.registry.commands(info.session_id) == ()
    finally:
        cleanup(fake)


@scenario
async def test_a_stop_that_leaves_a_command_and_a_helper_says_which_is_which(
    tmp_path: Path,
) -> None:
    # A group found while no command runs is a helper (an MCP server, say), and a command
    # that runs is a command; a notice names them apart, and the close ends both.
    fake, adapter, info, stream = await opened(
        tmp_path, environment={**LEAVES, "FAKE_CODEX_HELPER": "1"}
    )
    try:
        await wait_until(lambda: bool(fake.events("helper")), what="the helper")
        helper = int(fake.events("helper")[0]["pid"])
        await wait_until(
            lambda: helper in recorded_groups(adapter, info.session_id),
            what="the record of the helper's group",
        )
        # a helper recorded just before a command opens would be taken for the command's
        # group (the claim window): the command comes after it
        await asyncio.sleep(session_module.CLAIM_WINDOW + 0.3)
        fake.play({"command": True, "seconds": 60, "ends_on_interrupt": True})
        await adapter.send(info.session_id, turn("run it"))
        await stream.kind("command.started")
        await wait_until(lambda: bool(fake.events("command")), what="the command")
        (child,) = children(fake)
        await command_recorded(fake, adapter, info.session_id)
        by_kind = {g.pgid: g.kind for g in adapter.registry.commands(info.session_id)}
        assert by_kind == {helper: HELPER, child: COMMAND}

        await adapter.interrupt(
            info.session_id
        )  # a command runs: the app-server is closed
        assert (await stream.kind("turn.ended")).data["status"] == "interrupted"
        notice = await stream.until(
            lambda e: e.kind == "notice" and e.data.get("code") == "commands-left"
        )
        assert notice.data["commands"] == [child]
        assert notice.data["helpers"] == [helper]
        assert process_is_alive(child) and process_is_alive(
            helper
        )  # the app-server left them

        await adapter.close(info.session_id)
        assert not process_is_alive(child) and not process_is_alive(helper)
        assert adapter.registry.commands(info.session_id) == ()
        assert kinds(only(stream.seen, "session.state"))[-1] == "session.state"
    finally:
        cleanup(fake)


@scenario
async def test_a_failed_look_at_the_process_table_loses_one_look_not_the_scan(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # `ps` that fails or is slow once must not end the scan: the review saw one failed look
    # stop recording for the rest of the session.
    real = groups_module.command_groups
    failures = {"left": 3}

    def flaky(root: int) -> set[int]:
        if failures["left"] > 0:
            failures["left"] -= 1
            raise OSError("ps failed")
        return real(root)

    monkeypatch.setattr(session_module, "command_groups", flaky)
    fake, adapter, info, _stream = await opened(tmp_path)
    try:
        fake.play({"command": True, "seconds": 60})
        await adapter.send(info.session_id, turn("run it"))
        await wait_until(lambda: bool(fake.events("command")), what="the command")
        (child,) = children(fake)
        await wait_until(
            lambda: child in recorded_groups(adapter, info.session_id),
            what="the record of the command's group after the failed looks",
        )
        assert failures["left"] == 0
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
@pytest.mark.skipif(ON_WINDOWS, reason="the stand-in kills with a POSIX signal")
async def test_an_app_server_in_a_job_that_ends_by_itself_has_its_job_closed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # On Windows the job object holds what the app-server started, and only a stop closes it:
    # an end nobody asked for must close it, or a crashed app-server's commands run on until
    # the service exits. No Windows here: the process layer says it is in a job, and the stop
    # is counted.
    stops: list[tuple[Any, ...]] = []
    real_stop = RuntimeProcess.stop

    async def counting(self: RuntimeProcess, **options: Any) -> Any:
        stops.append(tuple(sorted(options)))
        return await real_stop(self, **options)

    monkeypatch.setattr(RuntimeProcess, "in_job", property(lambda self: True))
    fake, adapter, info, _stream = await opened(tmp_path)
    monkeypatch.setattr(RuntimeProcess, "stop", counting)
    try:
        (server,) = server_pids(fake)
        os.kill(server, signal.SIGKILL)  # type: ignore[attr-defined,unused-ignore]
        await wait_until(lambda: len(stops) >= 1, what="the stop that closes the job")
        assert stops == [("grace",)]  # asked for no group to be ended
    finally:
        monkeypatch.setattr(RuntimeProcess, "stop", real_stop)
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_a_stop_looks_once_at_the_process_table_before_it_closes_the_input(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # A group that started since the last look is in the record when the stop begins, so the
    # stop can say it was left. No scan runs here but the stop's own.
    async def no_watch(self: object, link: object) -> None:
        return None

    monkeypatch.setattr(session_module.CodexSession, "_watch", no_watch)
    # The stop waits no longer than this for its look. A loaded machine can take longer,
    # and what is asked here is that it looks before it closes the input, not how long.
    monkeypatch.setattr(session_module, "SCAN_BEFORE_STOP", 30.0)
    fake, adapter, info, stream = await opened(tmp_path, environment=LEAVES)
    try:
        fake.play({"command": True, "seconds": 60, "ends_on_interrupt": True})
        await adapter.send(info.session_id, turn("run it"))
        await stream.kind("command.started")
        await wait_until(lambda: bool(fake.events("command")), what="the command")
        (child,) = children(fake)
        assert recorded_groups(adapter, info.session_id) == []  # nobody has looked
        await adapter.interrupt(info.session_id)
        notice = await stream.until(
            lambda e: e.kind == "notice" and e.data.get("code") == "commands-left"
        )
        assert child in notice.data["commands"]
        await adapter.close(info.session_id)
        assert not process_is_alive(child)
    finally:
        cleanup(fake)


@scenario
async def test_a_group_that_a_running_command_starts_after_its_turn_ended_is_a_command(
    tmp_path: Path,
) -> None:
    # The command's item stays open across the end of its turn, so what it starts later is
    # still what a command started: a command, not a helper.
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        fake.play(
            {
                "command": True,
                "seconds": 60,
                "outlives_turn": True,
                "later_group_after": 1.5,
            }
        )
        await adapter.send(info.session_id, turn("run it"))
        await stream.kind("turn.ended")
        await wait_until(lambda: bool(fake.events("later")), what="the later group")
        later = int(fake.events("later")[0]["pid"])
        await wait_until(
            lambda: later in recorded_groups(adapter, info.session_id),
            what="the record of the later group",
        )
        kinds = {g.pgid: g.kind for g in adapter.registry.commands(info.session_id)}
        assert kinds[later] == COMMAND
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_a_stop_that_has_to_force_the_app_server_ends_the_running_command_too(
    tmp_path: Path,
) -> None:
    # An app-server that ignores SIGTERM and a closed input is ended by force after the
    # grace, and the group recorded for the command goes with it: before the close.
    fake, adapter, info, stream = await opened(
        tmp_path, environment=IGNORES, exit_grace=0.3
    )
    try:
        fake.play({"command": True, "seconds": 60})
        await adapter.send(info.session_id, turn("run it"))
        await stream.kind("command.started")
        await wait_until(lambda: bool(fake.events("command")), what="the command")
        (child,) = children(fake)
        await wait_until(
            lambda: child in recorded_groups(adapter, info.session_id),
            what="the record of the command's group",
        )
        await adapter.interrupt(info.session_id)
        assert not process_is_alive(child)
        assert adapter.registry.commands(info.session_id) == ()
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_a_command_whose_group_is_seen_before_its_item_started_is_a_command(
    tmp_path: Path,
) -> None:
    # On Codex 0.160.1 the process group is there about 85 ms before item/started, and the
    # scan looks every 50 ms: the group is first recorded as a helper, and the item that
    # starts a moment later claims it.
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        fake.play({"command": True, "seconds": 60, "item_delay": 0.4})
        await adapter.send(info.session_id, turn("run it"))
        await wait_until(lambda: bool(fake.events("command")), what="the command")
        (child,) = children(fake)
        await wait_until(
            lambda: child in recorded_groups(adapter, info.session_id),
            what="the record of the command's group",
        )
        await stream.kind("command.started")
        await wait_until(
            lambda: (
                {
                    g.pgid: g.kind for g in adapter.registry.commands(info.session_id)
                }.get(child)
                == COMMAND
            ),
            what="the command's group to be recorded as a command",
        )
        # and a group recorded long before a command opened stays what it was
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


# -- a scan that went to sleep is woken by what lets a command run (S15, S19)


def sleeping(monkeypatch: pytest.MonkeyPatch) -> None:
    """The scan stops looking quickly after a command's item starts, so that it sleeps while
    an approval waits (the real window, 3 s, is longer than these tests need to wait)."""
    monkeypatch.setattr(session_module, "SCAN_FOR", 0.2)


@scenario
async def test_an_allow_wakes_a_scan_that_went_to_sleep_while_the_approval_waited(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    sleeping(monkeypatch)
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        request = await ask(
            fake, adapter, info, stream, {"ask": "command", "then_run": 60}
        )
        await asyncio.sleep(0.6)  # the fast looks are over, and no group is recorded
        assert recorded_groups(adapter, info.session_id) == []
        await adapter.reply(
            ApprovalReply(approval_id=request.approval_id, option="allow-once")
        )
        await wait_until(
            lambda: bool(fake.events("command")), what="the allowed command"
        )
        (child,) = children(fake)
        # nothing else wakes the scan: the allow does, and the group is recorded
        await wait_until(
            lambda: child in recorded_groups(adapter, info.session_id),
            what="the allowed command's group",
        )
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_a_request_the_runtime_clears_itself_wakes_the_scan_too(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # A rule of Codex's own may allow a command whose approval was asked: the runtime clears
    # the request and the command runs, and no answer of ours wakes the scan (S15)
    sleeping(monkeypatch)
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        fake.play({"ask": "command", "clears_itself": 0.6, "then_run": 60})
        await adapter.send(info.session_id, turn("go"))
        resolved = await stream.kind("approval.resolved")
        assert resolved.data["source"] == "runtime"
        await wait_until(
            lambda: bool(fake.events("command")), what="the command it allowed"
        )
        (child,) = children(fake)
        await wait_until(
            lambda: child in recorded_groups(adapter, info.session_id),
            what="the command's group",
        )
        by_kind = {g.pgid: g.kind for g in adapter.registry.commands(info.session_id)}
        assert by_kind[child] == COMMAND
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


# -- a stop that leaves a command of an earlier turn running says so (note 14)


@scenario
async def test_a_stop_that_leaves_a_command_of_an_earlier_turn_says_how_many(
    tmp_path: Path,
) -> None:
    fake, adapter, info, stream = await opened(tmp_path, environment=LEAVES)
    try:
        fake.play({"command": True, "seconds": 60, "outlives_turn": True})
        await adapter.send(info.session_id, turn("run it"))
        await stream.kind("turn.ended")
        await wait_until(lambda: bool(fake.events("command")), what="the command")
        (child,) = children(fake)
        await command_recorded(fake, adapter, info.session_id)

        fake.next_turn_does_not_end()
        await adapter.send(info.session_id, turn("think"))
        await stream.kind("turn.started")
        await adapter.interrupt(info.session_id)
        assert (await stream.kind("turn.ended")).data["status"] == "interrupted"
        notice = await stream.until(
            lambda e: e.kind == "notice" and e.data.get("code") == "commands-left"
        )
        assert notice.data["count"] == 1
        assert notice.data["earlier_turn"] is True
        assert "1 command of an earlier turn is still running" in notice.data["message"]
        assert process_is_alive(child)
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_a_stop_with_no_command_left_says_nothing_of_commands(
    tmp_path: Path,
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        fake.next_turn_does_not_end()
        await adapter.send(info.session_id, turn("think"))
        await stream.kind("turn.started")
        await adapter.interrupt(info.session_id)
        assert (await stream.kind("turn.ended")).data["status"] == "interrupted"
        await asyncio.sleep(0.3)
        assert [
            e
            for e in stream.seen
            if e.kind == "notice" and e.data.get("code") == "commands-left"
        ] == []
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


# -- the record of a group that could not be checked, and the notices (S19)


def kill_group(pgid: int) -> None:
    try:
        os.killpg(pgid, signal.SIGKILL)
    except (ProcessLookupError, PermissionError):
        pass


@scenario
async def test_a_scan_that_could_not_check_a_group_keeps_its_record(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # N10: the scan drops the record of a group nobody is alive in, and a check that could
    # not be made (None) is not that answer. Real is_alive is the control: the first test
    # of this file ends with the record gone once the command is.
    checked: list[int] = []
    monkeypatch.setattr(
        session_module, "is_alive", lambda group: checked.append(group.pgid)
    )  # None, and counted
    fake, adapter, info, _stream = await opened(tmp_path)
    try:
        fake.play({"command": True, "seconds": 60})
        await adapter.send(info.session_id, turn("run it"))
        await wait_until(lambda: bool(fake.events("command")), what="the command")
        (child,) = children(fake)
        await command_recorded(fake, adapter, info.session_id)
        kill_group(child)  # not on a clock: a look must have found it first
        await wait_until(
            lambda: not process_is_alive(child), what="the end of the command"
        )
        # two passes of the scan that forgets have looked at the group since it went
        await wait_until(
            lambda: (
                checked.count(child) >= 2
                or child not in recorded_groups(adapter, info.session_id)
            ),
            what="two checks of the group, or the end of its record",
        )
        assert child in recorded_groups(adapter, info.session_id)
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_an_app_server_that_ends_by_itself_leaves_a_notice_naming_its_command(
    tmp_path: Path,
) -> None:
    # N43: the notice a person sees after a crash, "... may still be running"
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        fake.play({"command": True, "seconds": 60})
        await adapter.send(info.session_id, turn("run it"))
        await wait_until(lambda: bool(fake.events("command")), what="the command")
        child = await end_app_server_with_its_command_recorded(
            fake, adapter, info.session_id
        )
        notice = await stream.until(
            lambda e: e.kind == "notice" and e.data.get("code") == "commands-left"
        )
        assert notice.data["commands"] == [child]
        assert "Codex process ended by itself" in notice.data["message"]
        assert "may still be running" in notice.data["message"]
    finally:
        kill_group(child)
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_a_close_that_could_not_check_a_group_names_it_and_keeps_its_record(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # N16: the groups close() names as left include one it could not check
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        fake.play({"command": True, "seconds": 60})
        await adapter.send(info.session_id, turn("run it"))
        await wait_until(lambda: bool(fake.events("command")), what="the command")
        child = await end_app_server_with_its_command_recorded(
            fake, adapter, info.session_id
        )
        assert (await stream.kind("turn.ended")).data["status"] == "failed"
        # the table cannot be read when the session closes
        monkeypatch.setattr(records_module, "why_not", lambda group: UNREADABLE)
        await adapter.close(info.session_id)
        notice = await stream.until(
            lambda e: (
                e.kind == "notice"
                and e.data.get("code") == "commands-left"
                and "close of the session" in e.data["message"]
            )
        )
        assert notice.data["commands"] == [child]
        assert recorded_groups(adapter, info.session_id) == [child]
        assert process_is_alive(child)
    finally:
        kill_group(child)
        cleanup(fake)


@scenario
async def test_a_group_that_a_stop_could_not_read_stays_recorded_and_is_left(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake, adapter, info, stream = await opened(tmp_path, environment=LEAVES)
    try:
        fake.play({"command": True, "seconds": 60})
        await adapter.send(info.session_id, turn("run it"))
        await wait_until(lambda: bool(fake.events("command")), what="the command")
        (child,) = children(fake)
        await command_recorded(fake, adapter, info.session_id)
        # the table cannot be read when the stop looks at the group
        monkeypatch.setattr(runtime_module, "why_not", lambda group, **_: UNREADABLE)
        await adapter.interrupt(info.session_id)
        notice = await stream.until(
            lambda e: e.kind == "notice" and e.data.get("code") == "commands-left"
        )
        assert notice.data["commands"] == [child]
        assert notice.data["not_ended"] == []
        assert "another process" not in notice.data["message"]
        assert recorded_groups(adapter, info.session_id) == [child]
        assert not only(stream.seen, "command.ended")
        assert process_is_alive(child)
    finally:
        kill_group(child)
        cleanup(fake)


@scenario
async def test_a_group_written_after_its_command_began_becomes_the_commands_group(
    tmp_path: Path,
) -> None:
    # N8, seen in 7 of 12 loaded runs on a real Codex: the group is found and its record
    # is being written (a slow write) when the command's item starts. The claim at the item
    # finds no helper to take, and nothing else promotes the group once it is written.
    # N2: and the promoted group is then recorded once, not as a helper and as a command.
    fake, adapter, info, stream = await opened(tmp_path)
    slow = threading.Event()
    real = adapter.registry.command_started

    def slowly(*args: Any, **kwargs: Any) -> Any:
        if not slow.is_set():
            slow.set()
            time.sleep(0.9)  # the first write only: the group is found, and then waits
        return real(*args, **kwargs)

    adapter.registry.command_started = slowly  # type: ignore[method-assign]
    try:
        fake.play({"command": True, "seconds": 60, "item_delay": 0.3})
        await adapter.send(info.session_id, turn("run it"))
        await stream.kind("command.started")
        await wait_until(lambda: bool(fake.events("command")), what="the command")
        (child,) = children(fake)
        await wait_until(
            lambda: (
                {
                    g.pgid: g.kind for g in adapter.registry.commands(info.session_id)
                }.get(child)
                == COMMAND
            ),
            what="the group, written after the item began, recorded as a command",
        )
        listed = [g.pgid for g in adapter.registry.commands(info.session_id)]
        assert listed.count(child) == 1
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)
