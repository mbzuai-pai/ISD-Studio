"""A command is said to be over only where Studio can tell (ADR 0005, point 6).

A look at the process table that comes late, fails or misses a command must never turn into
``command.ended``: the command may be running, and the person would walk away from it. Each
test forces one way a look falls short.
"""

import contextlib
import os
import signal
import threading
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from agent_bridge_codex_support import (
    FakeCodex,
    cleanup,
    command_recorded,
    only,
    opened,
    server_pids,
)
from agent_bridge_contract import Stream, turn
from agent_bridge_process_support import (
    ON_WINDOWS,
    process_is_alive,
    scenario,
    wait_until,
)

from isd_agent_bridge import BridgeEvent
from isd_agent_bridge.codex import session as session_module
from isd_agent_bridge.process import COMMAND, HELPER, CommandGroup
from isd_agent_bridge.process.commands import is_alive
from isd_agent_bridge.process.groups import command_groups

pytestmark = pytest.mark.skipif(ON_WINDOWS, reason="process groups are POSIX")

# the stand-in exits and leaves what it started running, as Codex 0.160.1 was seen to do
# with a command that had yielded
LEAVES = {"FAKE_CODEX_LEAVE_COMMANDS": "1"}


def ends(stream: Stream) -> list[BridgeEvent]:
    return only(stream.seen, "command.ended")


def left(stream: Stream) -> list[dict[str, Any]]:
    return [
        e.data
        for e in stream.seen
        if e.kind == "notice" and e.data.get("code") == "commands-left"
    ]


def pids(fake: FakeCodex) -> list[int]:
    return [int(entry["pid"]) for entry in fake.events("command")]


async def running(
    fake: FakeCodex, stream: Stream, session_id: str, **step: object
) -> tuple[BridgeEvent, int]:
    """A command that runs, announced; its item's event and its process."""
    fake.play({"command": True, "seconds": 60, **step})
    await fake.adapter.send(session_id, turn("run it"))
    started = await stream.kind("command.started")
    await wait_until(lambda: bool(fake.events("command")), what="the command")
    return started, pids(fake)[-1]


async def closed(fake: FakeCodex, session_id: str, stream: Stream) -> None:
    await fake.adapter.close(session_id)
    await wait_until(lambda: stream.ended, what="the end of the stream")


def only_the_stop_looks(monkeypatch: pytest.MonkeyPatch) -> None:
    async def no_watch(self: object, link: object) -> None:
        return None

    monkeypatch.setattr(session_module.CodexSession, "_watch", no_watch)


def looks(
    monkeypatch: pytest.MonkeyPatch, answer: Callable[[set[int]], set[int]]
) -> None:
    """Give each look at the process table what ``answer`` makes of the true one."""
    monkeypatch.setattr(
        session_module, "command_groups", lambda root: answer(command_groups(root))
    )


def end_all(*children: int) -> None:
    for child in children:
        with contextlib.suppress(OSError):
            os.killpg(child, signal.SIGKILL)


@scenario
@pytest.mark.parametrize("leaves", [True, False], ids=["left", "ended"])
async def test_a_stop_looks_again_until_it_has_the_group(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, leaves: bool
) -> None:
    only_the_stop_looks(monkeypatch)
    seen: list[int] = []

    def late(found: set[int]) -> set[int]:
        seen.append(len(found))
        return found if len(seen) > 3 else set()

    looks(monkeypatch, late)
    # what is asked here is that it looks again, not how long a loaded machine takes
    monkeypatch.setattr(session_module, "SCAN_BEFORE_STOP", 30.0)
    fake, adapter, info, stream = await opened(
        tmp_path, environment=LEAVES if leaves else None
    )
    child = 0
    try:
        _, child = await running(fake, stream, info.session_id)
        await adapter.interrupt(info.session_id)
        await stream.kind("turn.ended")
        assert len(seen) == 4  # and no look more once it has what it needs
        if leaves:
            assert process_is_alive(child) and ends(stream) == []
            assert left(stream)[0]["commands"] == [child]
        else:
            (told,) = ends(stream)
            assert told.data == {"status": "stopped", "ended_by": "studio"}
        await closed(fake, info.session_id, stream)
        assert not process_is_alive(child)
        (told,) = ends(stream)
        assert told.data["ended_by"] == "studio"
    finally:
        end_all(child)
        cleanup(fake)


@scenario
@pytest.mark.parametrize("look", ["finds nothing", "fails"])
@pytest.mark.parametrize("leaves", [True, False], ids=["left", "ended"])
async def test_a_command_that_no_look_finds_is_not_reported_ended(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, look: str, leaves: bool
) -> None:
    only_the_stop_looks(monkeypatch)

    def nothing(found: set[int]) -> set[int]:
        if look == "fails":
            raise OSError("no process table")
        return set()

    looks(monkeypatch, nothing)
    fake, adapter, info, stream = await opened(
        tmp_path, environment=LEAVES if leaves else None
    )
    child = 0
    try:
        started, child = await running(fake, stream, info.session_id)
        await adapter.interrupt(info.session_id)
        assert (await stream.kind("turn.ended")).data["status"] == "interrupted"
        assert ends(stream) == []
        assert process_is_alive(child) is leaves
        (notice,) = left(stream)
        assert (notice["commands"], notice["helpers"]) == ([], [])
        assert notice["unconfirmed"] == [started.item_id]
        assert notice["message"] == (
            "After a stop of the Codex process: 1 command may still be running: "
            "Studio did not find its process."
        )
        # the close can find no more, and says no more
        await closed(fake, info.session_id, stream)
        assert ends(stream) == []
        assert left(stream)[-1]["unconfirmed"] == [started.item_id]
    finally:
        end_all(child)
        cleanup(fake)


@scenario
async def test_a_look_that_never_answers_does_not_hold_the_stop(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    only_the_stop_looks(monkeypatch)
    answer = threading.Event()

    def hangs(found: set[int]) -> set[int]:
        answer.wait(60)
        return found

    looks(monkeypatch, hangs)
    fake, adapter, info, stream = await opened(tmp_path)
    child = 0
    try:
        _, child = await running(fake, stream, info.session_id)
        began = time.monotonic()
        await adapter.interrupt(info.session_id)
        await stream.kind("turn.ended")
        assert time.monotonic() - began < 30
        assert ends(stream) == []
    finally:
        answer.set()
        with contextlib.suppress(Exception):
            await adapter.close(info.session_id)
        end_all(child)
        cleanup(fake)


@scenario
@pytest.mark.parametrize("write", ["goes through", "keeps failing"])
async def test_a_group_still_held_as_a_helpers_counts_for_its_command(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, write: str
) -> None:
    fake, adapter, info, stream = await opened(tmp_path, environment=LEAVES)
    real = adapter.registry.command_started
    written: list[str] = []
    stopping = False

    def held(session_id: str, pgid: int, *, kind: str = COMMAND) -> CommandGroup:
        if not written:
            kind = HELPER  # as if it was seen before its command was announced
        elif not (stopping and write == "goes through"):
            raise OSError("the record could not be written")
        written.append(kind)
        return real(session_id, pgid, kind=kind)

    monkeypatch.setattr(adapter.registry, "command_started", held)
    if write == "goes through":  # and a loaded machine may take its time over it
        monkeypatch.setattr(session_module, "SCAN_BEFORE_STOP", 30.0)
    child = 0
    try:
        started, child = await running(fake, stream, info.session_id)
        await wait_until(lambda: bool(written), what="the record")
        stopping = True
        await adapter.interrupt(info.session_id)
        await stream.kind("turn.ended")
        assert process_is_alive(child) and ends(stream) == []
        (notice,) = left(stream)
        assert notice["unconfirmed"] == [started.item_id]
        # it came with the turn: a command's, whether or not the record could say so
        assert (notice["commands"], notice["helpers"]) == ([child], [])
    finally:
        with contextlib.suppress(Exception):
            await adapter.close(info.session_id)
        end_all(child)
        cleanup(fake)


@scenario
async def test_a_command_announced_long_after_its_process_started_is_not_reported_ended(
    tmp_path: Path,
) -> None:
    # its group is a helper's, from longer before the item than a group is claimed for
    fake, adapter, info, stream = await opened(tmp_path, environment=LEAVES)
    child = 0
    try:
        started, child = await running(fake, stream, info.session_id, item_delay=2.5)
        await adapter.interrupt(info.session_id)
        await stream.kind("turn.ended")
        assert process_is_alive(child) and ends(stream) == []
        (notice,) = left(stream)
        assert notice["unconfirmed"] == [started.item_id]
        assert child in [*notice["commands"], *notice["helpers"]]
    finally:
        with contextlib.suppress(Exception):
            await adapter.close(info.session_id)
        end_all(child)
        cleanup(fake)


@scenario
async def test_one_command_that_is_not_found_leaves_every_one_unreported(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # which group is whose is not known
    only_the_stop_looks(monkeypatch)
    hidden: list[int] = []
    looks(monkeypatch, lambda found: found - set(hidden))
    fake, adapter, info, stream = await opened(tmp_path, environment=LEAVES)
    children: list[int] = []
    try:
        fake.play({"commands": [{"seconds": 60}, {"seconds": 60}]})
        await adapter.send(info.session_id, turn("run them"))
        first = await stream.kind("command.started")
        second = await stream.until(
            lambda e: e.kind == "command.started" and e.item_id != first.item_id
        )
        await wait_until(lambda: len(pids(fake)) == 2, what="both commands")
        children = pids(fake)
        hidden.append(children[1])
        await adapter.interrupt(info.session_id)
        await stream.kind("turn.ended")
        assert ends(stream) == []
        (notice,) = left(stream)
        assert sorted(notice["unconfirmed"]) == sorted(
            [str(first.item_id), str(second.item_id)]
        )
        assert notice["commands"] == [children[0]]
        assert "did not find a process for every command" in notice["message"]
    finally:
        with contextlib.suppress(Exception):
            await adapter.close(info.session_id)
        end_all(*children)
        cleanup(fake)


@scenario
async def test_a_command_never_recorded_is_not_told_over_after_its_app_server_died(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    only_the_stop_looks(monkeypatch)  # so nothing has looked when the process goes
    fake, _, info, stream = await opened(tmp_path)
    child = 0
    try:
        started, child = await running(fake, stream, info.session_id)
        os.kill(server_pids(fake)[-1], signal.SIGKILL)  # type: ignore[attr-defined,unused-ignore]
        assert (await stream.kind("turn.ended")).data["status"] == "failed"
        notice = await stream.until(
            lambda e: e.kind == "notice" and e.data.get("code") == "commands-left"
        )
        assert notice.data["unconfirmed"] == [started.item_id]
        assert "may still be running" in notice.data["message"]
        await closed(fake, info.session_id, stream)
        assert process_is_alive(child)
        assert ends(stream) == []
    finally:
        end_all(child)
        cleanup(fake)


@scenario
async def test_a_record_written_after_the_next_app_server_started_is_not_that_ones(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    real = adapter.registry.command_started
    asked, answer = threading.Event(), threading.Event()

    def late(session_id: str, pgid: int, *, kind: str = COMMAND) -> CommandGroup:
        if not asked.is_set():
            asked.set()
            answer.wait(60)
        return real(session_id, pgid, kind=kind)

    monkeypatch.setattr(adapter.registry, "command_started", late)
    old = child = 0
    try:
        first, old = await running(fake, stream, info.session_id)
        await wait_until(asked.is_set, what="the first write")
        os.kill(server_pids(fake)[-1], signal.SIGKILL)  # type: ignore[attr-defined,unused-ignore]
        await stream.kind("turn.ended")
        fake.play({"command": True, "seconds": 60})
        await adapter.send(info.session_id, turn("again", "m1"))
        second = await stream.until(
            lambda e: e.kind == "command.started" and e.item_id != first.item_id
        )
        await wait_until(lambda: len(pids(fake)) == 2, what="the second command")
        answer.set()  # now the first command's record is written
        child = await command_recorded(fake, adapter, info.session_id)
        await wait_until(
            lambda: old in [g.pgid for g in adapter.registry.commands(info.session_id)],
            what="the late record",
        )
        await adapter.interrupt(info.session_id)
        await stream.until(
            lambda e: e.kind == "turn.ended" and e.data["status"] == "interrupted"
        )
        (told,) = ends(stream)
        assert (told.item_id, told.data["ended_by"]) == (second.item_id, "studio")
        assert process_is_alive(old) and not process_is_alive(child)
    finally:
        answer.set()
        with contextlib.suppress(Exception):
            await adapter.close(info.session_id)
        end_all(old, child)
        cleanup(fake)


@scenario
async def test_a_helpers_group_that_came_with_the_turn_holds_the_end_back(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # The command's group stays on record as a helper's, as that of one announced long
    # after its process started does. A second group it starts is a command's, and ends
    # between the stop's look and the app-server's exit. The command still runs.
    fake, adapter, info, stream = await opened(tmp_path, environment=LEAVES)
    real = adapter.registry.command_started
    first: list[int] = []

    def held(session_id: str, pgid: int, *, kind: str = COMMAND) -> CommandGroup:
        if pgid in pids(fake):  # the command's own group
            if first:
                raise OSError("the record could not be written")
            first.append(pgid)
            kind = HELPER
        return real(session_id, pgid, kind=kind)

    monkeypatch.setattr(adapter.registry, "command_started", held)
    child = 0
    try:
        _, child = await running(fake, stream, info.session_id, later_group_after=1.0)
        await wait_until(lambda: bool(fake.events("later")), what="the second group")
        second = int(fake.events("later")[0]["pid"])

        def by_kind() -> dict[int, str]:
            return {g.pgid: g.kind for g in adapter.registry.commands(info.session_id)}

        await wait_until(lambda: by_kind().get(second) == COMMAND, what="its record")
        await wait_until(lambda: by_kind().get(child) == HELPER, what="the first one")

        link = adapter._sessions[info.session_id]._link
        assert link is not None and link.server is not None
        server = link.server.process
        stop = server.stop

        async def stop_after_the_second_group_ended(**options: Any) -> Any:
            os.killpg(second, signal.SIGKILL)
            await wait_until(lambda: not process_is_alive(second), what="its end")
            return await stop(**options)

        monkeypatch.setattr(server, "stop", stop_after_the_second_group_ended)
        await adapter.interrupt(info.session_id)
        await stream.kind("turn.ended")

        assert process_is_alive(child)
        assert not ends(stream)
        (notice,) = left(stream)
        assert notice["commands"] == [child]

        await closed(fake, info.session_id, stream)
        assert not process_is_alive(child)
    finally:
        with contextlib.suppress(Exception):
            await adapter.close(info.session_id)
        end_all(child)
        cleanup(fake)


IGNORES = {"FAKE_CODEX_IGNORE_EOF": "1", "FAKE_CODEX_IGNORE_TERM": "1"}


async def two_at_once(
    fake: FakeCodex, stream: Stream, session_id: str, first_seconds: float
) -> tuple[BridgeEvent, BridgeEvent, list[int]]:
    fake.play({"commands": [{"seconds": first_seconds}, {"seconds": 60}]})
    await fake.adapter.send(session_id, turn("run them"))
    first = await stream.kind("command.started")
    second = await stream.until(
        lambda e: e.kind == "command.started" and e.item_id != first.item_id
    )
    await wait_until(lambda: len(pids(fake)) == 2, what="both commands")
    return first, second, pids(fake)


@scenario
async def test_a_command_that_ended_after_the_look_keeps_its_group_from_another(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # The looks miss the second command's group. The first ends by itself after them,
    # while the app-server takes its grace: its group, which they found, is not the
    # second one's.
    only_the_stop_looks(monkeypatch)
    hidden: list[int] = []
    looks(monkeypatch, lambda found: found - set(hidden))
    fake, adapter, info, stream = await opened(
        tmp_path, environment={**LEAVES, **IGNORES}
    )
    children: list[int] = []
    try:
        first, second, children = await two_at_once(fake, stream, info.session_id, 4.5)
        hidden.append(children[1])
        await adapter.interrupt(info.session_id)
        await stream.kind("turn.ended")
        assert process_is_alive(children[1])
        assert [e.item_id for e in ends(stream)] == [first.item_id]  # Codex's own
        (notice,) = left(stream)
        assert notice["unconfirmed"] == [second.item_id]
    finally:
        end_all(*children)
        cleanup(fake)


@scenario
async def test_a_command_that_ended_after_the_last_look_keeps_its_record_from_another(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # The scan records the first command's group and never sees the second's; once the
    # first has ended, no look can be made, so its record stays. The app-server dies.
    # The first is ended here, once it is on record, not on a clock: a slow look may
    # come after a command of a second.
    def answer(found: set[int]) -> set[int]:
        mine = pids(fake)
        if mine and not process_is_alive(mine[0]):
            raise OSError("no process table")
        return found & set(mine[:1])

    looks(monkeypatch, answer)
    fake, _, info, stream = await opened(tmp_path)
    children: list[int] = []
    try:
        first, second, children = await two_at_once(fake, stream, info.session_id, 60)
        await wait_until(
            lambda: any(
                g.pgid == children[0] and g.kind == COMMAND
                for g in fake.adapter.registry.commands(info.session_id)
            ),
            what="the first one's record as a command's",
        )
        os.killpg(children[0], signal.SIGKILL)  # type: ignore[attr-defined,unused-ignore]
        await stream.until(
            lambda e: e.kind == "command.ended" and e.item_id == first.item_id
        )
        os.kill(server_pids(fake)[-1], signal.SIGKILL)  # type: ignore[attr-defined,unused-ignore]
        assert (await stream.kind("turn.ended")).data["status"] == "failed"
        await closed(fake, info.session_id, stream)
        assert process_is_alive(children[1])
        assert [e.item_id for e in ends(stream)] == [first.item_id]
        assert left(stream)[-1]["unconfirmed"] == [second.item_id]
    finally:
        end_all(*children)
        cleanup(fake)


@scenario
async def test_a_group_held_as_a_helpers_until_the_stop_lets_its_command_be_told_ended(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # The group is on record as a helper's until the stop's own look writes it again as
    # the command's; the app-server then ends the command as it exits.
    fake, adapter, info, stream = await opened(tmp_path)
    real = adapter.registry.command_started
    written: list[str] = []
    stopping = False

    def held(session_id: str, pgid: int, *, kind: str = COMMAND) -> CommandGroup:
        if not written:
            kind = HELPER  # as if it was seen before its command was announced
        elif not stopping:
            raise OSError("the record could not be written")
        written.append(kind)
        return real(session_id, pgid, kind=kind)

    monkeypatch.setattr(adapter.registry, "command_started", held)
    monkeypatch.setattr(session_module, "SCAN_BEFORE_STOP", 30.0)  # a loaded machine
    child = 0
    try:
        started, child = await running(fake, stream, info.session_id)
        await wait_until(lambda: bool(written), what="the record")
        stopping = True
        await adapter.interrupt(info.session_id)
        await stream.kind("turn.ended")
        assert not process_is_alive(child)
        (told,) = ends(stream)
        assert told.item_id == started.item_id
        assert told.data == {"status": "stopped", "ended_by": "studio"}
        assert written[-1] == COMMAND  # the stop wrote it again
    finally:
        end_all(child)
        cleanup(fake)


@scenario
async def test_a_command_declined_at_the_stop_needs_no_group(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # One command runs and another waits to be allowed. The Stop refuses the second,
    # which Codex completes after the stop's look: it never ran, and has no group to
    # keep from the first.
    only_the_stop_looks(monkeypatch)
    real = session_module.CodexSession._look_before_stop

    async def then_the_refused_one_ends(self: Any, *args: Any) -> None:
        await real(self, *args)
        await wait_until(lambda: bool(ends(stream)), what="the refused command's end")

    monkeypatch.setattr(
        session_module.CodexSession, "_look_before_stop", then_the_refused_one_ends
    )
    monkeypatch.setattr(session_module, "SCAN_BEFORE_STOP", 30.0)  # a loaded machine
    fake, adapter, info, stream = await opened(tmp_path)
    child = 0
    try:
        fake.play(
            {"command": True, "seconds": 60, "outlives_turn": True},
            {"ask": "command", "declines_after": 0.5},
        )
        await adapter.send(info.session_id, turn("run it"))
        started = await stream.kind("command.started")
        await stream.kind("approval.requested")
        await wait_until(lambda: bool(pids(fake)), what="the command")
        child = pids(fake)[0]
        await adapter.interrupt(info.session_id)
        await stream.kind("turn.ended")
        assert not process_is_alive(child)
        refused, running_one = ends(stream)
        assert refused.data["status"] == "declined"
        assert running_one.item_id == started.item_id
        assert running_one.data == {"status": "stopped", "ended_by": "studio"}
    finally:
        end_all(child)
        cleanup(fake)


@scenario
async def test_a_record_that_cannot_be_dropped_stays_its_own_commands(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # The first command ends, and whether its group is gone cannot be told, so its
    # record stays; no look sees the second's. The app-server dies.
    looks(monkeypatch, lambda found: found & set(pids(fake)[:1]))
    real = is_alive
    could_not_tell: list[int] = []

    def unknown(group: CommandGroup) -> bool | None:
        mine = pids(fake)
        if mine and group.pgid == mine[0] and not process_is_alive(mine[0]):
            could_not_tell.append(group.pgid)
            return None
        return real(group)

    monkeypatch.setattr(session_module, "is_alive", unknown)
    fake, _, info, stream = await opened(tmp_path)
    children: list[int] = []
    try:
        first, second, children = await two_at_once(fake, stream, info.session_id, 60)
        await wait_until(
            lambda: any(
                g.pgid == children[0] and g.kind == COMMAND
                for g in fake.adapter.registry.commands(info.session_id)
            ),
            what="the first one's record as a command's",
        )
        os.killpg(children[0], signal.SIGKILL)  # type: ignore[attr-defined,unused-ignore]
        await stream.until(
            lambda e: e.kind == "command.ended" and e.item_id == first.item_id
        )
        await wait_until(
            lambda: len(could_not_tell) > 1, what="two looks after its end"
        )
        os.kill(server_pids(fake)[-1], signal.SIGKILL)  # type: ignore[attr-defined,unused-ignore]
        assert (await stream.kind("turn.ended")).data["status"] == "failed"
        await closed(fake, info.session_id, stream)
        assert process_is_alive(children[1])
        assert [e.item_id for e in ends(stream)] == [first.item_id]
        assert left(stream)[-1]["unconfirmed"] == [second.item_id]
    finally:
        end_all(*children)
        cleanup(fake)
