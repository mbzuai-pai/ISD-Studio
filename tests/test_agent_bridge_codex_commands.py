"""When Studio ends a command: ``command.ended``, marked as Studio's, and only once.

The contract tests ask this of every adapter (``agent_bridge_contract``). These hold the Codex
adapter to what only its fake runtime can show: the runtime's own report during a stop, one
that comes after it, a command the stop could not end, and one that never ran.
"""

import asyncio
import contextlib
import os
import signal
from pathlib import Path
from typing import Any

import pytest
from agent_bridge_codex_support import (
    FakeCodex,
    cleanup,
    command_recorded,
    end_app_server_with_its_command_recorded,
    only,
    opened,
    recorded_groups,
    server_pids,
)
from agent_bridge_contract import Stream, turn
from agent_bridge_process_support import (
    ON_WINDOWS,
    process_is_alive,
    scenario,
    wait_until,
)

from isd_agent_bridge import (
    AdapterError,
    ApprovalReply,
    BridgeEvent,
    ExecutionPolicy,
)
from isd_agent_bridge.process import COMMAND, _posix

POSIX_ONLY = pytest.mark.skipif(ON_WINDOWS, reason="process groups are POSIX")


def ends(stream: Stream) -> list[BridgeEvent]:
    return only(stream.seen, "command.ended")


async def closed(fake: FakeCodex, session_id: str, stream: Stream) -> None:
    """Close the session and read its stream to the end."""
    await fake.adapter.close(session_id)
    await wait_until(lambda: stream.ended, what="the end of the stream")


async def running_command(
    fake: FakeCodex, stream: Stream, session_id: str, **step: object
) -> BridgeEvent:
    fake.play({"command": True, "seconds": 60, **step})
    await fake.adapter.send(session_id, turn("run it"))
    started = await stream.kind("command.started")
    await wait_until(lambda: bool(fake.events("command")), what="the command")
    if (
        not ON_WINDOWS
    ):  # where it has a group: a stop says "ended" only of one on record
        await command_recorded(fake, fake.adapter, session_id)
    return started


@scenario
async def test_the_runtimes_own_report_during_a_stop_is_the_one_end(
    tmp_path: Path,
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        await running_command(fake, stream, info.session_id, reports_on_stop=True)
        await adapter.interrupt(info.session_id)
        assert (await stream.kind("turn.ended")).data["status"] == "interrupted"
        await closed(fake, info.session_id, stream)
        (end,) = ends(stream)
        assert end.data["status"] == "failed"  # what the runtime said
        assert "ended_by" not in end.data
    finally:
        cleanup(fake)


@scenario
async def test_a_report_that_comes_after_the_stop_adds_no_second_end(
    tmp_path: Path,
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        started = await running_command(fake, stream, info.session_id)
        await adapter.interrupt(info.session_id)
        await stream.kind("turn.ended")
        (told,) = ends(stream)
        assert told.data == {"status": "stopped", "ended_by": "studio"}
        # output that a command still held can bring the runtime's report this late
        session = adapter._sessions[info.session_id]
        link = session._link
        assert link is not None
        late = {
            "method": "item/completed",
            "params": {
                "turnId": started.turn_id,
                "item": {
                    "type": "commandExecution",
                    "id": started.item_id,
                    "status": "completed",
                    "exitCode": 0,
                },
            },
        }
        session._on_notification(link, late)
        kept = await stream.kind("provider")
        assert kept.raw == [late]  # nothing the runtime says is dropped
        assert ends(stream) == [told]
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_a_restart_ends_the_command_before_the_next_turn_begins(
    tmp_path: Path,
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        started = await running_command(
            fake, stream, info.session_id, outlives_turn=True
        )
        await stream.kind("turn.ended")
        (child,) = [int(entry["pid"]) for entry in fake.events("command")]
        await adapter.configure(
            info.session_id, policy=ExecutionPolicy(preset="ask", network="on")
        )
        fake.next_turn_says("with the network")
        await adapter.send(info.session_id, turn("again", "m2"))
        next_turn = await stream.kind("turn.started")
        (told,) = ends(stream)
        assert (told.item_id, told.turn_id) == (started.item_id, started.turn_id)
        assert told.data["ended_by"] == "studio"
        assert told.seq < next_turn.seq
        await wait_until(lambda: not process_is_alive(child), what="the command's end")
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@POSIX_ONLY
@scenario
async def test_a_command_the_stop_left_alive_is_not_reported_ended(
    tmp_path: Path,
) -> None:
    # "It does not report it ended" (ADR 0005, point 6)
    fake, adapter, info, stream = await opened(
        tmp_path, environment={"FAKE_CODEX_LEAVE_COMMANDS": "1"}
    )
    try:
        await running_command(fake, stream, info.session_id)
        child = await command_recorded(fake, adapter, info.session_id)
        await adapter.interrupt(info.session_id)
        await stream.until(
            lambda e: e.kind == "notice" and e.data.get("code") == "commands-left"
        )
        assert process_is_alive(child)
        assert ends(stream) == []
        # the close ends it, and then it is told
        await closed(fake, info.session_id, stream)
        assert not process_is_alive(child)
        (told,) = ends(stream)
        assert told.data == {"status": "stopped", "ended_by": "studio"}
    finally:
        cleanup(fake)


@POSIX_ONLY
@scenario
async def test_a_command_of_a_process_that_died_is_told_ended_by_the_close(
    tmp_path: Path,
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        await running_command(fake, stream, info.session_id)
        child = await end_app_server_with_its_command_recorded(
            fake, adapter, info.session_id
        )
        assert (await stream.kind("turn.ended")).data["status"] == "failed"
        assert process_is_alive(child)
        assert ends(stream) == []  # nobody ended it
        await closed(fake, info.session_id, stream)
        assert not process_is_alive(child)
        (told,) = ends(stream)
        assert told.data["ended_by"] == "studio"
    finally:
        cleanup(fake)


@POSIX_ONLY
@scenario
async def test_a_later_stop_tells_of_its_own_command_and_no_other(
    tmp_path: Path,
) -> None:
    # one process dies with a command running; the next one is stopped with another
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        first = await running_command(fake, stream, info.session_id)
        orphan = await end_app_server_with_its_command_recorded(
            fake, adapter, info.session_id
        )
        assert (await stream.kind("turn.ended")).data["status"] == "failed"
        fake.play({"command": True, "seconds": 60})
        await adapter.send(info.session_id, turn("run another", "m2"))
        second = await stream.kind("command.started")
        await command_recorded(fake, adapter, info.session_id)
        await adapter.interrupt(info.session_id)
        assert (await stream.kind("turn.ended")).data["status"] == "interrupted"
        assert process_is_alive(orphan)  # the new process's stop did not end it
        assert [e.item_id for e in ends(stream)] == [second.item_id]
        await closed(fake, info.session_id, stream)
        assert not process_is_alive(orphan)
        assert [e.item_id for e in ends(stream)] == [second.item_id, first.item_id]
    finally:
        cleanup(fake)


@scenario
async def test_a_stop_that_failed_is_not_taken_for_an_ended_process(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # a restart waits for a stop that is under way: if that stop fails, the process may
    # be alive, and the restart fails with it instead of starting a second one
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        await running_command(fake, stream, info.session_id)
        session = adapter._sessions[info.session_id]
        link = session._link
        assert link is not None and link.server is not None

        async def failing_stop(**kwargs: object) -> None:
            await asyncio.sleep(0.1)
            raise OSError("the stop failed")

        with monkeypatch.context() as patched:
            patched.setattr(link.server.process, "stop", failing_stop)
            stopping = asyncio.ensure_future(session._stop_process(link))
            await asyncio.sleep(0)
            with pytest.raises(OSError):
                await session._end_process(link)
            with pytest.raises(OSError):
                await stopping
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_a_command_that_never_ran_is_declined_not_stopped(
    tmp_path: Path,
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        fake.play({"abandon_request": True})
        await adapter.send(info.session_id, turn("run it"))
        await stream.kind("turn.ended")
        assert ends(stream) == []  # the runtime reported no end of it
        await closed(fake, info.session_id, stream)
        (told,) = ends(stream)
        assert told.data == {"status": "declined", "ended_by": "studio"}
    finally:
        cleanup(fake)


@scenario
async def test_a_turn_that_has_ended_is_not_announced_or_ended_again(
    tmp_path: Path,
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        await running_command(fake, stream, info.session_id)
        await adapter.interrupt(info.session_id)
        ended = await stream.kind("turn.ended")
        session = adapter._sessions[info.session_id]
        link = session._link
        assert link is not None
        # output that a command still held can bring the runtime's reports this late
        params = {"turn": {"id": ended.turn_id, "status": "completed"}}
        for method in ("turn/started", "turn/completed"):
            session._on_notification(link, {"method": method, "params": params})
        await closed(fake, info.session_id, stream)
        assert len(only(stream.seen, "turn.started")) == 1
        assert len(only(stream.seen, "turn.ended")) == 1
        late = [e for e in only(stream.seen, "provider") if e.turn_id == ended.turn_id]
        assert [e.data["method"] for e in late] == ["turn/completed"]
    finally:
        cleanup(fake)


@scenario
async def test_an_answer_taken_up_after_its_turn_ended_does_not_reopen_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        session = adapter._sessions[info.session_id]
        link = session._link
        assert link is not None and link.server is not None
        request = link.server.request

        async def answered_late(method: str, params: Any = None) -> Any:
            # the reader takes lines that are already there without pausing, so a quick
            # turn can be over before the one who asked for it runs again
            answer = await request(method, params)
            if method == "turn/start":
                done = {"turn": {"id": answer["turn"]["id"], "status": "completed"}}
                for name in ("turn/started", "turn/completed"):
                    session._on_notification(link, {"method": name, "params": done})
            return answer

        monkeypatch.setattr(link.server, "request", answered_late)
        await adapter.send(info.session_id, turn("quick"))
        assert session.turn_id is None
        await closed(fake, info.session_id, stream)
        assert len(only(stream.seen, "turn.started")) == 1
        assert len(only(stream.seen, "turn.ended")) == 1
    finally:
        cleanup(fake)


@scenario
async def test_a_failed_stop_is_tried_again_by_the_next_caller(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        await running_command(fake, stream, info.session_id)
        link = adapter._sessions[info.session_id]._link
        assert link is not None and link.server is not None

        async def failing_stop(**kwargs: object) -> None:
            raise OSError("the stop failed")

        with monkeypatch.context() as patched:
            patched.setattr(link.server.process, "stop", failing_stop)
            with pytest.raises(OSError):
                await adapter.interrupt(info.session_id)
        await closed(fake, info.session_id, stream)
        assert not process_is_alive(server_pids(fake)[-1])
        (told,) = ends(stream)
        assert told.data == {"status": "stopped", "ended_by": "studio"}
    finally:
        with contextlib.suppress(AdapterError):  # it is closed, unless the test failed
            await adapter.close(info.session_id)
        cleanup(fake)


def slowed_stop(adapter: Any, session_id: str, monkeypatch: pytest.MonkeyPatch) -> Any:
    """The process is stopped and its output ends, a second before the stop is done."""
    link = adapter._sessions[session_id]._link
    real = link.server.process.stop

    async def stop(**kwargs: Any) -> Any:
        report = await real(**kwargs)
        await asyncio.sleep(1.0)
        return report

    monkeypatch.setattr(link.server.process, "stop", stop)
    return link


@scenario
async def test_a_restart_while_a_stop_is_still_working_waits_for_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        await running_command(fake, stream, info.session_id)
        link = slowed_stop(adapter, info.session_id, monkeypatch)
        stopping = asyncio.create_task(adapter.interrupt(info.session_id))
        await wait_until(lambda: link.ended, what="the end of the output")
        assert not stopping.done()
        network = ExecutionPolicy(preset="ask", network="on")
        await adapter.configure(info.session_id, policy=network)
        fake.next_turn_says("with the network")
        await adapter.send(info.session_id, turn("again", "m2"))
        await stopping
        await stream.kind("turn.ended")
        await stream.kind("turn.ended")
        (told,) = ends(stream)
        assert told.data == {"status": "stopped", "ended_by": "studio"}
        assert told.seq < only(stream.seen, "turn.started")[1].seq
        assert [e.data["status"] for e in only(stream.seen, "turn.ended")] == [
            "interrupted",
            "completed",
        ]
        assert sum(process_is_alive(pid) for pid in server_pids(fake)) == 1
    finally:
        with contextlib.suppress(AdapterError):  # it is closed, unless the test failed
            await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_a_close_while_a_stop_is_still_working_waits_for_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        await running_command(fake, stream, info.session_id)
        link = slowed_stop(adapter, info.session_id, monkeypatch)
        stopping = asyncio.create_task(adapter.interrupt(info.session_id))
        await wait_until(lambda: link.ended, what="the end of the output")
        assert not stopping.done()
        await closed(fake, info.session_id, stream)
        await stopping
        (told,) = ends(stream)
        assert told.data == {"status": "stopped", "ended_by": "studio"}
        (turn_end,) = only(stream.seen, "turn.ended")
        last = stream.seen[-1]
        assert (last.kind, last.data) == ("session.state", {"state": "closed"})
        assert told.seq < turn_end.seq < last.seq
    finally:
        with contextlib.suppress(AdapterError):  # it is closed, unless the test failed
            await adapter.close(info.session_id)
        cleanup(fake)


# -- a command whose end nobody saw


@scenario
@POSIX_ONLY
async def test_a_command_that_waited_when_the_process_died_is_declined(
    tmp_path: Path,
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        fake.play({"ask": "command"})
        await adapter.send(info.session_id, turn("run it"))
        await stream.kind("approval.requested")
        os.kill(server_pids(fake)[-1], signal.SIGKILL)
        await stream.kind("turn.ended")
        await closed(fake, info.session_id, stream)
        (told,) = ends(stream)
        assert told.data == {"status": "declined"}  # there was nothing to end
    finally:
        cleanup(fake)


@scenario
@POSIX_ONLY
async def test_a_close_that_ended_no_group_claims_no_part_in_the_end(
    tmp_path: Path,
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        # the process dies, and the command ends after that: not by Studio
        await running_command(fake, stream, info.session_id)
        child = await end_app_server_with_its_command_recorded(
            fake, adapter, info.session_id
        )
        await stream.kind("turn.ended")
        os.killpg(child, signal.SIGKILL)  # type: ignore[attr-defined,unused-ignore]
        await wait_until(lambda: not process_is_alive(child), what="the command's end")
        assert ends(stream) == []
        await closed(fake, info.session_id, stream)
        (told,) = ends(stream)
        assert told.data == {"status": "stopped"}
        assert told.raw == [{"adapter": "codex", "event": "command-over"}]
    finally:
        cleanup(fake)


# -- a group that nothing can vouch for (ADR 0005, point 6)


def left_notices(stream: Stream) -> list[dict[str, Any]]:
    """A stop says what it left; so does a close, after its stop and after its sweep."""
    return [
        e.data
        for e in stream.seen
        if e.kind == "notice" and e.data.get("code") == "commands-left"
    ]


@scenario
@POSIX_ONLY
@pytest.mark.parametrize("where", ["stop", "close"])
async def test_a_group_that_fails_the_check_is_named_and_not_reported_ended(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, where: str
) -> None:
    # the leader's start cannot be read when the group is recorded (a ``ps`` that timed
    # out), so the group is recorded with none, and nothing can tell it from a later one
    fake, adapter, info, stream = await opened(
        tmp_path, environment={"FAKE_CODEX_LEAVE_COMMANDS": "1"}
    )
    real = _posix.start_token
    unread: set[int] = set()
    child = 0
    try:
        with monkeypatch.context() as patched:
            patched.setattr(
                _posix,
                "start_token",
                lambda pid: None if pid in unread else real(pid),
            )
            step = {"item_delay": 0.5, "outlives_turn": where == "close"}
            fake.play({"command": True, "seconds": 60, **step})
            sending = asyncio.create_task(adapter.send(info.session_id, turn("run it")))
            await wait_until(lambda: bool(fake.events("command")), what="the command")
            child = int(fake.events("command")[0]["pid"])
            unread.add(child)
            await sending
            started = await stream.kind("command.started")
            await wait_until(
                lambda: any(
                    g.pgid == child and g.kind == "command"
                    for g in adapter.registry.commands(info.session_id)
                ),
                what="the record",
            )
            unread.discard(child)  # ``ps`` answers again
        if where == "stop":
            await adapter.interrupt(info.session_id)
            await stream.kind("turn.ended")
        else:
            await stream.kind("turn.ended")
            await closed(fake, info.session_id, stream)
        assert process_is_alive(child)
        assert ends(stream) == []
        notices = left_notices(stream)
        assert len(notices) == (1 if where == "stop" else 2)
        for notice in notices:
            assert (notice["commands"], notice["not_ended"]) == ([child], [])
            assert notice["unconfirmed"] == [started.item_id]
            assert "no leader was recorded" in notice["message"]
            assert "another process" not in notice["message"]
        # still recorded: something can end it later
        assert child in [g.pgid for g in adapter.registry.commands(info.session_id)]
    finally:
        with contextlib.suppress(Exception):
            await adapter.close(info.session_id)
        if child:
            with contextlib.suppress(OSError):
                os.killpg(child, signal.SIGKILL)
        cleanup(fake)


@scenario
@POSIX_ONLY
async def test_a_command_that_never_ran_is_told_although_a_group_survives_the_stop(
    tmp_path: Path,
) -> None:
    fake, adapter, info, stream = await opened(
        tmp_path, environment={"FAKE_CODEX_LEAVE_COMMANDS": "1"}
    )
    child = 0
    try:
        fake.play({"abandon_request": True})
        await adapter.send(info.session_id, turn("never runs", "m0"))
        await stream.kind("turn.ended")
        (waited,) = only(stream.seen, "command.started")
        running = await running_command(fake, stream, info.session_id)
        child = await command_recorded(fake, adapter, info.session_id)
        await adapter.interrupt(info.session_id)
        await stream.kind("turn.ended")
        (told,) = ends(stream)
        assert (told.item_id, told.data["status"]) == (waited.item_id, "declined")
        (notice,) = left_notices(stream)
        assert notice["unconfirmed"] == [running.item_id]
    finally:
        with contextlib.suppress(Exception):
            await adapter.close(info.session_id)
        if child:
            with contextlib.suppress(OSError):
                os.killpg(child, signal.SIGKILL)
        cleanup(fake)


@scenario
@POSIX_ONLY
async def test_a_command_that_never_ran_is_told_although_the_close_cannot_end_a_group(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    child = 0
    try:
        fake.play({"abandon_request": True})
        await adapter.send(info.session_id, turn("never runs", "m0"))
        await stream.kind("turn.ended")
        (waited,) = only(stream.seen, "command.started")
        fake.play({"command": True, "seconds": 60})
        await adapter.send(info.session_id, turn("run it", "m1"))
        running = await stream.kind("command.started")
        await wait_until(lambda: bool(fake.events("command")), what="the command")
        child = await end_app_server_with_its_command_recorded(
            fake, adapter, info.session_id
        )
        await stream.kind("turn.ended")

        async def cannot_end(pgid: int, **kwargs: Any) -> bool:
            return False

        with monkeypatch.context() as patched:
            patched.setattr(_posix, "end_group", cannot_end)
            await closed(fake, info.session_id, stream)
        (told,) = ends(stream)
        assert (told.item_id, told.data) == (waited.item_id, {"status": "declined"})
        assert left_notices(stream)[-1]["unconfirmed"] == [running.item_id]
    finally:
        if child:
            with contextlib.suppress(OSError):
                os.killpg(child, signal.SIGKILL)
        cleanup(fake)


# -- a network request for a command that has started


@scenario
@pytest.mark.parametrize("how", ["denied", "stopped", "turn over", "process died"])
async def test_a_network_request_never_makes_a_started_command_declined(
    tmp_path: Path, how: str
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        step: dict[str, object] = {"asks_network": True}
        step["outlives_turn"] = how == "turn over"
        if how == "process died" and ON_WINDOWS:
            step["die_after"] = 1.0  # the app-server ends by itself
        await running_command(fake, stream, info.session_id, **step)
        request = await stream.kind("approval.requested")
        if how == "denied":
            answer = ApprovalReply(
                approval_id=request.data["approval_id"], option="deny"
            )
            await adapter.reply(answer)
            await adapter.interrupt(info.session_id)
        elif how == "stopped":
            await adapter.interrupt(info.session_id)
        elif how == "process died" and not ON_WINDOWS:
            await end_app_server_with_its_command_recorded(
                fake, adapter, info.session_id
            )
        await stream.kind("turn.ended")
        await closed(fake, info.session_id, stream)
        (told,) = ends(stream)
        assert told.data["status"] == "stopped"
    finally:
        with contextlib.suppress(AdapterError):
            await adapter.close(info.session_id)
        cleanup(fake)


@scenario
@POSIX_ONLY
async def test_a_command_that_asks_for_a_connection_is_still_a_running_one(
    tmp_path: Path,
) -> None:
    # what it starts while the request waits is a command's, which holds its end back
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        step = {"asks_network": True, "later_group_after": 1.5}
        await running_command(fake, stream, info.session_id, **step)
        await stream.kind("approval.requested")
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
@POSIX_ONLY
@pytest.mark.parametrize("asks", ["asks_network", "asks_proxy"])
async def test_a_network_request_says_its_host_and_whether_the_command_runs_again(
    tmp_path: Path, asks: str
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        started = await running_command(fake, stream, info.session_id, **{asks: True})
        request = await stream.kind("approval.requested")
        again = asks == "asks_network"
        assert (request.item_id == started.item_id) is again
        detail = request.data["detail"]
        assert detail["network"] == {"host": "example.invalid", "protocol": "https"}
        assert detail["about"] == ("rerun" if again else "connection")
        asked = "Run again with access to " if again else "Allow access to "
        assert request.data["title"] == asked + "example.invalid"
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


# -- a request about input for a command that runs


@scenario
@POSIX_ONLY
@pytest.mark.parametrize("how", ["denied", "unanswered", "denied, then closed"])
async def test_a_request_to_type_into_a_command_leaves_it_a_running_one(
    tmp_path: Path, how: str
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        step: dict[str, object] = {"asks_stdin": True, "ends_on_interrupt": True}
        await running_command(fake, stream, info.session_id, **step)
        await command_recorded(fake, adapter, info.session_id)
        request = await stream.kind("approval.requested")
        if how != "unanswered":
            answer = ApprovalReply(
                approval_id=request.data["approval_id"], option="deny"
            )
            await adapter.reply(answer)
            await wait_until(lambda: bool(fake.events("answered")), what="the answer")
        if how != "denied, then closed":
            await adapter.interrupt(info.session_id)
            await stream.kind("turn.ended")
        await closed(fake, info.session_id, stream)
        (told,) = ends(stream)
        assert (told.data["status"], told.data["ended_by"]) == ("stopped", "studio")
        child = int(fake.events("command")[0]["pid"])
        await wait_until(lambda: not process_is_alive(child), what="the command's end")
    finally:
        with contextlib.suppress(AdapterError):
            await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_a_request_to_start_a_command_says_so(tmp_path: Path) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        fake.next_turn_asks("command")
        await adapter.send(info.session_id, turn("run it"))
        request = await stream.kind("approval.requested")
        assert request.data["detail"]["about"] == "start"
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
@POSIX_ONLY
@pytest.mark.parametrize(
    ("asks", "about"), [("asks_stdin", "input"), ("asks_sub_command", "sub-command")]
)
async def test_a_request_within_a_command_says_what_it_is_about(
    tmp_path: Path, asks: str, about: str
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        started = await running_command(fake, stream, info.session_id, **{asks: True})
        request = await stream.kind("approval.requested")
        assert request.item_id == started.item_id
        assert request.data["detail"]["about"] == about
        typed = about == "input"
        assert (request.data["title"] == "Send input to a running command") is typed
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


# -- a stop that failed, and a process that then ends by itself


@scenario
@POSIX_ONLY
async def test_a_process_that_dies_after_a_failed_stop_is_told_as_ended_unasked(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        await running_command(fake, stream, info.session_id)
        child = await command_recorded(fake, adapter, info.session_id)
        link = adapter._sessions[info.session_id]._link
        assert link is not None and link.server is not None

        async def failing_stop(**kwargs: object) -> None:
            raise OSError("the stop failed")

        with monkeypatch.context() as patched:
            patched.setattr(link.server.process, "stop", failing_stop)
            with pytest.raises(OSError):
                await adapter.interrupt(info.session_id)
        os.kill(server_pids(fake)[-1], signal.SIGKILL)
        assert (await stream.kind("turn.ended")).data["status"] == "failed"
        assert (await stream.kind("error")).data["code"] == "process-ended"
        notice = await stream.until(
            lambda e: e.kind == "notice" and e.data.get("code") == "commands-left"
        )
        assert child in notice.data["commands"]
        assert ends(stream) == []  # it is running: nothing has ended it
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_a_stop_that_ends_the_process_and_then_fails_is_still_studios(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        await running_command(fake, stream, info.session_id)
        link = adapter._sessions[info.session_id]._link
        assert link is not None and link.server is not None
        real = link.server.process.stop

        async def stop_then_fail(**kwargs: Any) -> None:
            await real(**kwargs)
            await wait_until(lambda: link.ended, what="the end of the output")
            raise OSError("the stop failed after it ended the process")

        with monkeypatch.context() as patched:
            patched.setattr(link.server.process, "stop", stop_then_fail)
            with pytest.raises(OSError):
                await adapter.interrupt(info.session_id)
        assert (await stream.kind("turn.ended")).data["status"] == "interrupted"
        assert only(stream.seen, "error") == []
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)
