"""A message is noted in the session's log before it is handed to the runtime (ADR 0020)."""

import asyncio
import contextlib
import errno
import threading
from pathlib import Path
from typing import Any

import pytest
from agent_bridge_process_support import scenario
from test_agent_bridge_core import (
    PERSON,
    Listening,
    message,
    of,
    opened,
    settle,
)
from test_agent_event_log import Lab
from test_agent_held_messages import crashed
from test_agent_session_index import Service, recorded

from isd_agent_bridge import (
    AdapterError,
    ApprovalReply,
    DeliveryUnknownError,
    ExecutionPolicy,
    MessageIdReusedError,
    PreparedTurn,
    SessionClosedError,
    SettingsChangedError,
)
from isd_agent_bridge import core as core_module
from isd_agent_bridge.fake import Ask, FakeAdapter, Say
from isd_agent_bridge.wire import RunSettings
from isd_studio.workspace.runs import SessionLog


def inputs(lab: Lab, run_id: str) -> list[dict[str, Any]]:
    """What the log says of the messages, as it is on the disk now."""
    return [e for e in recorded(lab, run_id) if e["kind"].startswith("input.")]


def kinds(events: list[dict[str, Any]]) -> list[str]:
    return [e["kind"] for e in events]


async def started(tmp_path: Path) -> tuple[Lab, FakeAdapter, Service, str, Listening]:
    """A session with a log on the disk."""
    lab = Lab(tmp_path)
    fake = FakeAdapter()
    service = Service(lab, fake)
    run_id = await service.start()
    return lab, fake, service, run_id, Listening(service.core.events("agent-1"))


async def next_service(
    lab: Lab, fake: FakeAdapter, before: Service, run_id: str
) -> Service:
    """The service dies where it is, and another opens the session again."""
    native_id = (await before.row()).native_id
    await crashed(before)
    after = Service(lab, fake)
    await after.resume(native_id, run_id)
    return after


@scenario
async def test_the_note_is_on_the_disk_before_the_runtime_has_the_message(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    lab, fake, service, run_id, stream = await started(tmp_path)
    then: list[dict[str, Any]] = []
    real = fake.send

    async def looks(session_id: str, turn: PreparedTurn) -> str:
        then.extend(inputs(lab, run_id))  # read before anything else can run
        return await real(session_id, turn)

    monkeypatch.setattr(fake, "send", looks)
    fake.script(Say("done"))
    await service.core.send("agent-1", message("go"))
    (note,) = then
    assert note["kind"] == "input.sending"
    said = note["data"]
    assert (said["message_id"], said["text"]) == ("m1", "go")
    assert list(said["digests"]) == ["m1"]
    await stream.until("turn.ended")
    told = [e.kind for e in stream.seen if e.kind.startswith("input.")]
    assert told == ["input.sending", "input.sent"]
    await service.core.close("agent-1")
    lab.projects.close()


@scenario
@pytest.mark.parametrize("taken", [False, True], ids=["not handed over", "handed over"])
async def test_after_a_stop_a_noted_message_may_have_arrived(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, taken: bool
) -> None:
    lab, fake, before, run_id, _ = await started(tmp_path)
    reached = asyncio.Event()
    real = fake.send

    async def stops(*given: Any) -> str:
        if taken:  # the runtime has it, and the service hears no more
            await real(*given[-2:])
        reached.set()
        await asyncio.Event().wait()
        raise AssertionError  # not reached

    if taken:
        monkeypatch.setattr(fake, "send", stops)
    else:  # between the note and the hand to the adapter
        monkeypatch.setattr(before.core, "_hand_over", stops)
    fake.script(Ask("command", "Run it?"))
    sending = asyncio.ensure_future(before.core.send("agent-1", message("go")))
    await asyncio.wait_for(reached.wait(), 10)
    assert kinds(inputs(lab, run_id)) == ["input.sending"]
    monkeypatch.setattr(fake, "send", real)
    after = await next_service(lab, fake, before, run_id)

    for _ in range(2):
        with pytest.raises(DeliveryUnknownError):
            await after.core.send("agent-1", message("go"))
    with pytest.raises(MessageIdReusedError):
        await after.core.send("agent-1", message("other words"))
    assert len(fake.sent) == int(taken)  # nothing is sent again
    await after.core.close("agent-1")
    (_, back) = inputs(lab, run_id)
    assert back["kind"] == "input.withdrawn"
    data = back["data"]
    assert (data["message_id"], data["text"]) == ("m1", "go")
    assert (data["reason"], data["may_have_arrived"]) == ("service-restarted", True)
    assert "record" not in data
    sending.cancel()
    lab.projects.close()


@scenario
@pytest.mark.parametrize("restart", [False, True])
async def test_an_id_that_the_runtime_did_not_get_is_free(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, restart: bool
) -> None:
    lab, fake, service, run_id, _ = await started(tmp_path)

    async def refuses(session_id: str, turn: PreparedTurn) -> str:
        raise AdapterError("refused")

    with monkeypatch.context() as broken:
        broken.setattr(fake, "send", refuses)
        with pytest.raises(AdapterError, match="refused"):
            await service.core.send("agent-1", message("go"))
    await settle()
    if restart:
        service = await next_service(lab, fake, service, run_id)
    fake.script(Say("done"))
    stream = Listening(service.core.events("agent-1"))
    assert await service.core.send("agent-1", message("go"))
    await stream.until("turn.ended")
    assert [turn.text for turn in fake.sent] == ["go"]
    await service.core.close("agent-1")
    assert kinds(inputs(lab, run_id)) == [
        "input.sending",
        "input.refused",
        "input.sending",
        "input.sent",
    ]
    lab.projects.close()


@scenario
@pytest.mark.parametrize("meanwhile", ["given up", "closed", "turn over"])
async def test_what_comes_while_the_note_is_written_leaves_nothing_sent(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, meanwhile: str
) -> None:
    core, fake, info, stream = await opened(tmp_path)
    sid = info.session_id
    seen = None
    if meanwhile == "turn over":  # a turn runs, and the next one gets a change
        fake.script(Ask("command", "Run it?"), Say("done"))
        await core.send(sid, message("first", "m0"))
        await stream.until("approval.requested")
        policy = ExecutionPolicy(preset="project", network="off")
        await core.configure(sid, policy=policy)
        seen = RunSettings(preset="ask", network="off")  # of the running turn
    sent = len(fake.sent)
    s = core._sessions[sid]
    real = s.note_sending
    reached = asyncio.Event()
    closing: list[asyncio.Task[None]] = []
    closed_with: list[str] = []  # what the log said of it when ``close`` was done

    def of_it() -> list[str]:
        return [
            e.kind
            for e in s.log.after(0)
            if e.kind.startswith("input.") and e.data["message_id"] == "m1"
        ]

    async def close() -> None:
        await core.close(sid)
        closed_with.extend(of_it())

    async def note(turn: Any) -> None:
        await real(turn)
        reached.set()
        if meanwhile == "given up":
            await asyncio.Event().wait()
        elif meanwhile == "closed":
            closing.append(asyncio.ensure_future(close()))
            await asyncio.wait(closing, timeout=0.2)  # it is not done without this one
        else:
            request = of(stream.seen, "approval.requested")[-1].data
            reply = ApprovalReply(
                approval_id=request["approval_id"], option="allow-once"
            )
            await core.reply(sid, reply, actor=PERSON)
            await stream.until("turn.ended")

    monkeypatch.setattr(s, "note_sending", note)
    sending = asyncio.ensure_future(core.send(sid, message("go"), runs_with=seen))
    await asyncio.wait_for(reached.wait(), 10)
    if meanwhile == "given up":
        sending.cancel()
    expected = {
        "given up": asyncio.CancelledError,
        "closed": SessionClosedError,
        "turn over": SettingsChangedError,
    }[meanwhile]
    with pytest.raises(expected):
        await sending
    for one in closing:
        await one
    assert len(fake.sent) == sent
    assert of_it() == ["input.sending", "input.refused"]
    if closing:
        assert closed_with == of_it()  # ``close`` waited for it
    assert "m1" not in s.gone and not s.writing
    if meanwhile != "closed":
        monkeypatch.setattr(s, "note_sending", real)
        fake.script(Say("done"))
        assert await core.send(sid, message("go"))
        await core.close(sid)


@scenario
@pytest.mark.parametrize("disk", ["full", "slow"])
async def test_a_log_that_cannot_be_written_keeps_no_message_from_going(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, disk: str
) -> None:
    lab, fake, service, run_id, stream = await started(tmp_path)
    await service.core._sessions["agent-1"].log.flush()  # the start is on the disk
    release = threading.Event()
    real = SessionLog.append

    def append(self: SessionLog, data: bytes) -> Any:
        if disk == "full":
            raise OSError(errno.ENOSPC, "No space left on device")
        release.wait(10)
        return real(self, data)

    monkeypatch.setattr(SessionLog, "append", append)
    monkeypatch.setattr(core_module, "RECORD_LIMIT", 0.05)
    fake.script(Say("done"))
    try:
        async with asyncio.timeout(5):
            assert await service.core.send("agent-1", message("go"))
        assert [turn.text for turn in fake.sent] == ["go"]
        assert "input.sending" not in kinds(inputs(lab, run_id))
    finally:
        release.set()
    await stream.until("turn.ended")
    told = [e for e in stream.seen if e.data.get("code") == "log-stopped"]
    assert bool(told) is (disk == "full")
    await service.core.close("agent-1")
    lab.projects.close()


@scenario
async def test_a_note_with_no_end_counts_for_the_service_that_wrote_it_too(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A runtime that hangs on a message while the session is closed, and longer than
    the close waits: what became of it is in no record, and the session is opened
    again."""
    lab, fake, service, run_id, _ = await started(tmp_path)
    native_id = (await service.row()).native_id
    reached = asyncio.Event()

    async def hangs(session_id: str, turn: PreparedTurn) -> str:
        reached.set()
        await asyncio.Event().wait()
        raise AssertionError  # not reached

    monkeypatch.setattr(fake, "send", hangs)
    monkeypatch.setattr(core_module, "RECORD_LIMIT", 0.05)
    sending = asyncio.ensure_future(service.core.send("agent-1", message("go")))
    await asyncio.wait_for(reached.wait(), 10)
    await service.core.close("agent-1")
    await service.resume(native_id, run_id)
    with pytest.raises(DeliveryUnknownError):
        await service.core.send("agent-1", message("go"))
    with pytest.raises(MessageIdReusedError):
        await service.core.send("agent-1", message("other words"))
    sending.cancel()
    with contextlib.suppress(asyncio.CancelledError, AdapterError):
        await sending
    await service.core.close("agent-1")
    lab.projects.close()


@scenario
async def test_a_refusal_that_comes_after_the_session_is_opened_again_is_not_written(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Another numbers the log's events by then. The note stays open, so the ID is
    taken: the side that sends nothing twice."""
    lab, fake, service, run_id, _ = await started(tmp_path)
    native_id = (await service.row()).native_id
    reached, answer = asyncio.Event(), asyncio.Event()

    async def refuses_late(session_id: str, turn: PreparedTurn) -> str:
        reached.set()
        await answer.wait()
        raise AdapterError("refused")

    monkeypatch.setattr(fake, "send", refuses_late)
    monkeypatch.setattr(core_module, "RECORD_LIMIT", 0.05)
    sending = asyncio.ensure_future(service.core.send("agent-1", message("go")))
    await asyncio.wait_for(reached.wait(), 10)
    await service.core.close("agent-1")  # it does not wait that long
    await service.resume(native_id, run_id)
    answer.set()
    with pytest.raises(AdapterError, match="refused"):
        await sending
    with pytest.raises(DeliveryUnknownError):
        await service.core.send("agent-1", message("go"))
    await service.core.close("agent-1")
    numbers = [e["seq"] for e in recorded(lab, run_id)]
    assert numbers == sorted(set(numbers))
    assert kinds(inputs(lab, run_id)) == ["input.sending"]
    lab.projects.close()
