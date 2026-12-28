"""A start is taken back by its ``request_id``, for a Stop while the runtime starts.
A session in which anything was said is never removed."""

import asyncio
from pathlib import Path
from typing import Any

import pytest
from agent_bridge_process_support import scenario
from test_agent_bridge_core import message
from test_agent_event_log import Lab
from test_agent_launcher import Runtime, Service, settled
from test_workspace_runs import no_hazard  # noqa: F401 - the lab's hazards

from isd_agent_bridge import (
    AdapterError,
    DeliveryUnknownError,
    SessionClosedError,
    SessionInfo,
    UnknownSessionError,
)
from isd_agent_bridge.errors import RequestIdReusedError
from isd_agent_bridge.wire import Withdrawn
from isd_workspace_protocol import ResourceRef


class Slow(Runtime):
    """A runtime that can keep a message on its way, and may lose it."""

    def __init__(self) -> None:
        super().__init__()
        self.message_gate: asyncio.Event | None = None
        self.on_its_way = asyncio.Event()
        self.lose: Exception | None = None

    async def send(self, session_id: str, turn: Any) -> str:
        self.on_its_way.set()
        if self.message_gate is not None:
            await self.message_gate.wait()
        if self.lose is not None:
            raise self.lose
        return await super().send(session_id, turn)


async def say(service: Service, session_id: str, text: str, message_id: str) -> None:
    await service.core.send(session_id, message(text, message_id))
    held = service.core._sessions[session_id]
    await settled(lambda: not held.turns)
    await held.noted()


async def withdraw(service: Service, request_id: str = "r1") -> Withdrawn:
    return await service.launcher.withdraw_start(service.lab.ref, request_id)


async def listed(service: Service) -> list[str]:
    return [r.session_id for r in await service.launcher.listed(service.lab.ref)]


async def taken_away(service: Service, session_id: str) -> None:
    """No line, no record, no runtime, no token; its run is ended."""
    assert await listed(service) == []
    service.nothing_is_left()
    with pytest.raises(UnknownSessionError):
        service.core.info(session_id)
    await settled(lambda: session_id not in service.launcher._live)


# Under way -----------------------------------------------------------------------


@scenario
async def test_a_start_under_way_is_cancelled_and_leaves_nothing(
    tmp_path: Path,
) -> None:
    service = Service(Lab(tmp_path))
    service.runtime.gate = asyncio.Event()  # the runtime starts, and takes its time
    starting = asyncio.ensure_future(service.start())
    await settled(lambda: service.runtime.opens == ["start"])

    taken = await withdraw(service)
    assert taken.kept is False and taken.session_id is not None
    with pytest.raises(AdapterError, match="withdrawn"):
        await starting  # who asked for the start is told, and is not cancelled
    assert await listed(service) == []
    service.nothing_is_left()
    # asked again, as a client that lost the answer would: nothing starts
    with pytest.raises(AdapterError, match="withdrawn"):
        await service.start()
    assert service.runtime.opens == ["start"]
    assert await withdraw(service) == Withdrawn()  # and again is no harm
    await service.launcher.shutdown()


@scenario
async def test_a_start_cancelled_while_its_line_is_written_leaves_no_line(
    tmp_path: Path,
) -> None:
    service = Service(Lab(tmp_path))
    listing = service.core._listing
    assert listing is not None
    put, gate, asked = listing.put, asyncio.Event(), asyncio.Event()

    async def slowly(
        project: ResourceRef, row: Any, opening: str | None = None
    ) -> None:
        if not asked.is_set():
            asked.set()
            await gate.wait()
        await put(project, row, opening)

    listing.put = slowly  # type: ignore[method-assign]
    starting = asyncio.ensure_future(service.start())
    await asked.wait()  # the runtime runs, and the session is being listed
    asyncio.get_running_loop().call_later(0.3, gate.set)
    taken = await withdraw(service)
    with pytest.raises(AdapterError, match="withdrawn"):
        await starting
    assert taken.session_id is not None
    await taken_away(service, taken.session_id)
    await service.launcher.shutdown()


async def starting_and_listed(
    service: Service,
) -> "tuple[asyncio.Task[SessionInfo], asyncio.Event, str]":
    """A start whose session is held and takes messages, while its line is written."""
    listing = service.core._listing
    assert listing is not None
    put, gate, asked = listing.put, asyncio.Event(), asyncio.Event()

    async def slowly(
        project: ResourceRef, row: Any, opening: str | None = None
    ) -> None:
        if not asked.is_set():
            asked.set()
            await gate.wait()
        await put(project, row, opening)

    listing.put = slowly  # type: ignore[method-assign]
    starting = asyncio.ensure_future(service.start())
    await asked.wait()
    (session_id,) = service.core._sessions
    return starting, gate, session_id


@scenario
async def test_a_start_under_way_that_something_was_said_in_goes_on(
    tmp_path: Path,
) -> None:
    service = Service(Lab(tmp_path))
    starting, gate, session_id = await starting_and_listed(service)
    await service.core.send(session_id, message("Already here", "m1"))

    taken = await withdraw(service)
    assert taken == Withdrawn(session_id=session_id, kept=True)
    assert not starting.done()
    gate.set()
    assert (await starting).session_id == session_id  # who asked has the answer
    assert await listed(service) == [session_id]
    assert session_id in service.records()
    await say(service, session_id, "And it is open", "m2")
    await service.launcher.shutdown()


@scenario
async def test_nothing_is_said_in_a_start_that_is_being_cancelled(
    tmp_path: Path,
) -> None:
    service = Service(Lab(tmp_path))
    starting, gate, session_id = await starting_and_listed(service)
    taking = asyncio.ensure_future(withdraw(service))
    await settled(lambda: service.core._sessions[session_id].closing)
    with pytest.raises(SessionClosedError):
        await service.core.send(session_id, message("Too late", "m1"))
    gate.set()
    assert (await taking).kept is False
    with pytest.raises(AdapterError, match="withdrawn"):
        await starting
    await taken_away(service, session_id)
    await service.launcher.shutdown()


@scenario
async def test_a_withdrawal_goes_on_when_who_asked_for_it_goes_away(
    tmp_path: Path,
) -> None:
    service = Service(Lab(tmp_path))
    service.runtime.gate = asyncio.Event()
    starting = asyncio.ensure_future(service.start())
    await settled(lambda: service.runtime.opens == ["start"])
    taking = asyncio.ensure_future(withdraw(service))
    await asyncio.sleep(0)  # one step: it is under way, and nothing of it is done
    assert service.launcher._taking
    taking.cancel()  # the window that asked is gone
    with pytest.raises(AdapterError, match="withdrawn"):
        await starting
    await settled(lambda: not service.launcher._taking)
    assert await listed(service) == []
    service.nothing_is_left()
    await service.launcher.shutdown()


@scenario
async def test_a_request_that_has_not_arrived_is_refused_when_it_does(
    tmp_path: Path,
) -> None:
    service = Service(Lab(tmp_path))
    assert await withdraw(service, "r9") == Withdrawn()
    with pytest.raises(AdapterError, match="withdrawn"):
        await service.start("r9")
    assert service.runtime.opens == [] and await listed(service) == []
    info = await service.start("r10")  # another one is not touched
    assert await listed(service) == [info.session_id]
    await service.launcher.shutdown()


# Answered ------------------------------------------------------------------------


@scenario
async def test_an_answered_start_nobody_spoke_in_is_closed_and_removed(
    tmp_path: Path,
) -> None:
    service = Service(Lab(tmp_path))
    info = await service.start()
    assert await withdraw(service) == Withdrawn(session_id=info.session_id)
    await taken_away(service, info.session_id)
    assert service.ended == [(service.lab.project.uuid, info.session_id)]
    with pytest.raises(AdapterError, match="withdrawn"):
        await service.start()
    await service.launcher.shutdown()


@scenario
async def test_a_closed_session_nobody_spoke_in_is_removed_too(
    tmp_path: Path,
) -> None:
    service = Service(Lab(tmp_path))
    info = await service.start()
    await service.launcher.close(info.session_id)
    assert await withdraw(service) == Withdrawn(session_id=info.session_id)
    await taken_away(service, info.session_id)
    await service.launcher.shutdown()


async def kept(service: Service, info: SessionInfo) -> None:
    """The withdrawal was refused, and the start still has its answer."""
    assert await withdraw(service) == Withdrawn(session_id=info.session_id, kept=True)
    assert await listed(service) == [info.session_id]
    assert info.session_id in service.records()
    assert (await service.start()).session_id == info.session_id


@scenario
async def test_a_session_something_was_said_in_is_never_removed(
    tmp_path: Path,
) -> None:
    service = Service(Lab(tmp_path))
    info = await service.start()
    await say(service, info.session_id, "Look at the data", "m1")
    await kept(service, info)
    await say(service, info.session_id, "And again", "m2")  # it goes on
    await service.launcher.close(info.session_id)
    await kept(service, info)
    await service.launcher.shutdown()


@scenario
async def test_one_that_is_only_read_keeps_what_its_record_says_was_said(
    tmp_path: Path,
) -> None:
    service = Service(Lab(tmp_path))
    info = await service.start()
    await say(service, info.session_id, "", "m1")  # no words: nothing names it
    await service.launcher.close(info.session_id)
    await service.launcher.open(service.lab.ref, info.session_id)
    read = service.core._sessions[info.session_id]
    assert read.from_record  # it is held anew, from its record
    listing = service.core._listing
    assert listing is not None

    async def says_nothing(project: ResourceRef, session_id: str) -> bool:
        return False  # as a list that was edited would

    listing.said = says_nothing  # type: ignore[method-assign]
    assert (await withdraw(service)).kept is True
    assert await listed(service) == [info.session_id]
    await service.launcher.shutdown()


@scenario
async def test_the_list_alone_is_enough_to_keep_a_session(tmp_path: Path) -> None:
    service = Service(Lab(tmp_path))
    info = await service.start()
    listing = service.core._listing
    assert listing is not None

    async def says_it_was(project: ResourceRef, session_id: str) -> bool:
        return True

    listing.said = says_it_was  # type: ignore[method-assign]
    await kept(service, info)
    await service.launcher.shutdown()


@pytest.mark.parametrize("lost", [None, DeliveryUnknownError("no answer")])
def test_a_message_on_its_way_keeps_the_session(
    tmp_path: Path, lost: Exception | None
) -> None:
    @scenario
    async def body() -> None:
        runtime = Slow()
        service = Service(Lab(tmp_path), runtime)
        info = await service.start()
        runtime.message_gate, runtime.lose = asyncio.Event(), lost
        sending = asyncio.ensure_future(
            service.core.send(info.session_id, message("On its way", "m1"))
        )
        await runtime.on_its_way.wait()
        taking = asyncio.ensure_future(withdraw(service))
        await asyncio.sleep(0.2)
        assert not taking.done()  # it waits to hear what became of the message
        runtime.message_gate.set()
        assert (await taking).kept is True
        if lost is None:
            await sending
        else:
            with pytest.raises(DeliveryUnknownError):
                await sending
        assert await listed(service) == [info.session_id]
        await service.launcher.shutdown()

    body()


@scenario
async def test_a_message_that_did_not_arrive_says_nothing(tmp_path: Path) -> None:
    runtime = Slow()
    service = Service(Lab(tmp_path), runtime)
    info = await service.start()
    runtime.lose = AdapterError("refused")
    with pytest.raises(AdapterError):
        await service.core.send(info.session_id, message("Not taken", "m1"))
    assert (await withdraw(service)).kept is False
    await taken_away(service, info.session_id)
    await service.launcher.shutdown()


# What is not a start --------------------------------------------------------------


@scenario
async def test_only_a_start_of_this_project_is_taken_back(tmp_path: Path) -> None:
    service = Service(Lab(tmp_path))
    info = await service.start()
    await service.launcher.close(info.session_id)
    await service.resume(info.session_id, "r2")
    await service.fork(info.session_id, "r3")
    for request_id in ("r2", "r3"):
        with pytest.raises(RequestIdReusedError):
            await withdraw(service, request_id)
    other = service.lab.projects.create("Other", service.lab.folder.parent)
    with pytest.raises(RequestIdReusedError):
        await service.launcher.withdraw_start(
            ResourceRef(uri=f"isd://{other.uuid}/"), "r1"
        )
    assert len(await listed(service)) == 2
    assert (await service.start()).session_id == info.session_id
    await service.launcher.shutdown()


@scenario
async def test_the_core_removes_nothing_that_is_open_or_was_spoken_to(
    tmp_path: Path,
) -> None:
    service = Service(Lab(tmp_path))
    info = await service.start()
    assert await service.core.forget(info.session_id) is False  # it is open
    await say(service, info.session_id, "Look at the data", "m1")
    assert await service.core.close_unsaid(info.session_id) is False
    await say(service, info.session_id, "Still open", "m2")
    await service.launcher.close(info.session_id)
    assert await service.core.forget(info.session_id) is False
    assert await listed(service) == [info.session_id]
    await service.launcher.shutdown()


@pytest.mark.parametrize(
    ("kept_as", "value"),
    [
        ("opening", ""),
        ("gone", {"m9": None}),
        ("turns", {"t9"}),  # one the runtime began by itself, in which it may have done
        ("ended", {"t9"}),  # anything
    ],
)
def test_each_thing_held_of_a_session_is_enough_to_keep_it(
    tmp_path: Path, kept_as: str, value: Any
) -> None:
    @scenario
    async def body() -> None:
        service = Service(Lab(tmp_path))
        info = await service.start()
        setattr(service.core._sessions[info.session_id], kept_as, value)
        assert (await withdraw(service)).kept is True
        await service.launcher.shutdown()

    body()


@scenario
async def test_the_list_itself_removes_no_line_that_was_said_something(
    tmp_path: Path,
) -> None:
    service = Service(Lab(tmp_path))
    spoken, silent = await service.start("r1"), await service.start("r2")
    await say(service, spoken.session_id, "", "m1")
    await service.launcher.close(silent.session_id)
    index = service.launcher._index
    for info in (spoken, silent):
        await index.remove(service.lab.ref, info.session_id)
    assert await listed(service) == [spoken.session_id]
    await service.launcher.shutdown()
