"""When Studio ends a command: ``command.ended``, marked as Studio's, and only once.

The contract tests ask this of every adapter (``agent_bridge_contract``). These hold the Codex
adapter to what only its fake runtime can show: the runtime's own report during a stop, one
that comes after it, a command the stop could not end, and one that never ran.
"""

import asyncio
from pathlib import Path
from typing import Any

import pytest
from agent_bridge_codex_support import FakeCodex, cleanup, only, opened
from agent_bridge_contract import Stream, turn
from agent_bridge_process_support import (
    ON_WINDOWS,
    process_is_alive,
    scenario,
    wait_until,
)

from isd_agent_bridge import BridgeEvent, ExecutionPolicy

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
        (child,) = [int(entry["pid"]) for entry in fake.events("command")]
        await wait_until(
            lambda: (
                child in [g.pgid for g in adapter.registry.commands(info.session_id)]
            ),
            what="the record of the command's group",
        )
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
    fake, _adapter, info, stream = await opened(tmp_path)
    try:
        await running_command(fake, stream, info.session_id, die_after=1.0)
        assert (await stream.kind("turn.ended")).data["status"] == "failed"
        (child,) = [int(entry["pid"]) for entry in fake.events("command")]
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
        first = await running_command(fake, stream, info.session_id, die_after=1.0)
        assert (await stream.kind("turn.ended")).data["status"] == "failed"
        (orphan,) = [int(entry["pid"]) for entry in fake.events("command")]
        fake.play({"command": True, "seconds": 60})
        await adapter.send(info.session_id, turn("run another", "m2"))
        second = await stream.kind("command.started")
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
        link.stopping = None  # so that the close can stop it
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
