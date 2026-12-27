"""A message that waits for a turn's end (ADR 0007, points 4 and 5)."""

import asyncio
import uuid
from pathlib import Path
from typing import Any

import pytest
from test_agent_bridge_core import (
    PERSON,
    Listening,
    emit,
    holding,
    message,
    native,
    of,
    opened,
    scenario,
    settle,
)

from isd_agent_bridge import (
    AdapterError,
    ApprovalReply,
    PreparedTurn,
    ReferenceAttachment,
    SessionInfo,
    UnknownSessionError,
    UserTurn,
)
from isd_agent_bridge.core import Core, plain_turn
from isd_agent_bridge.errors import ApprovalRefusedError, MessageNotHeldError
from isd_agent_bridge.fake import (
    Ask,
    Fail,
    FakeAdapter,
    Hang,
    Say,
    default_capabilities,
)
from isd_workspace_protocol import Actor, ResourceRef

PROJECT = str(uuid.uuid4())


def queueless() -> Any:
    """A runtime that takes no input during a turn."""
    return default_capabilities().model_copy(update={"mid_turn_input": "none"})


async def busy(
    tmp_path: Path, *then: Any, **options: Any
) -> tuple[Core, FakeAdapter, SessionInfo, Listening, str]:
    """A session whose turn runs until ``finish``, over a runtime that takes no input
    meanwhile."""
    options.setdefault("capabilities", queueless())
    core, fake, info, stream = await opened(tmp_path, **options)
    fake.script(Ask("command", "Run it?"), *(then or (Say("done"),)))
    turn_id = await core.send(info.session_id, message("go"))
    assert turn_id is not None
    await stream.until("approval.requested")
    return core, fake, info, stream, turn_id


async def finish(core: Core, info: SessionInfo, stream: Listening) -> None:
    """The person allows what the turn waits for, and it goes on to its end."""
    request = of(stream.seen, "approval.requested")[-1].data
    reply = ApprovalReply(approval_id=request["approval_id"], option="allow-once")
    await core.reply(info.session_id, reply, actor=PERSON)


async def bare(turn: UserTurn) -> PreparedTurn:
    """A rendering that takes attachments, and places none."""
    return await plain_turn(turn.model_copy(update={"attachments": []}))


def texts(fake: FakeAdapter) -> list[str]:
    return [turn.text for turn in fake.sent]


@scenario
async def test_a_held_message_is_sent_when_the_turn_completes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, fake, info, stream, _ = await busy(tmp_path)
    assert await core.send(info.session_id, message("then this", "m2")) is None
    held = (await stream.until("input.held")).data
    assert (held["message_id"], held["text"]) == ("m2", "then this")
    assert texts(fake) == ["go"]

    await finish(core, info, stream)
    sent = await stream.until("input.sent", 2)
    assert (sent.data["message_id"], sent.data["how"]) == ("m2", "new-turn")
    assert texts(fake) == ["go", "then this"]
    await stream.until("turn.ended", 2)
    order = [e.kind for e in stream.seen]
    assert order.index("turn.ended") < order.index(
        "input.sent", order.index("input.held")
    )
    assert not of(stream.seen, "input.withdrawn")
    await core.close(info.session_id)


@scenario
async def test_the_person_may_ask_for_a_message_to_wait(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    steering = default_capabilities()  # it would take it at once
    core, fake, info, stream, _ = await busy(tmp_path, capabilities=steering)
    later = message("after", "m2")
    assert await core.send(info.session_id, later, after_turn=True) is None
    assert texts(fake) == ["go"]
    await finish(core, info, stream)
    await stream.until("input.sent", 2)
    await stream.until("turn.ended", 2)
    assert texts(fake) == ["go", "after"]
    now = message("no turn runs", "m3")
    assert await core.send(info.session_id, now, after_turn=True)
    assert len(of(stream.seen, "input.held")) == 1
    await core.close(info.session_id)


@pytest.mark.parametrize(
    ("ending", "reason"),
    [
        ("stop", "turn-interrupted"),
        ("interrupted", "turn-interrupted"),
        ("failed", "turn-failed"),
        ("stop-that-completes", "turn-interrupted"),
        ("close", "session-closed"),
        ("runtime-gone", "session-closed"),
    ],
)
def test_after_any_other_ending_it_comes_back_whole(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, ending: str, reason: str
) -> None:
    async def run() -> None:
        async def pin(ref: ResourceRef) -> ResourceRef:
            return ref.model_copy(update={"uri": f"{ref.uri}?v=2"})

        steps = {"failed": Fail("it broke"), "stop-that-completes": Say("done")}
        then = steps.get(ending, Hang())
        core, fake, info, stream, turn_id = await busy(
            tmp_path, then, pin=pin, render=bare
        )
        ref = ReferenceAttachment(ref=ResourceRef(uri=f"isd://{PROJECT}/sequence/s1"))
        held = UserTurn(message_id="m2", text="then this", attachments=[ref])
        assert await core.send(info.session_id, held) is None
        if ending == "stop":
            await core.interrupt(info.session_id)
        elif ending == "interrupted":
            emit(
                core,
                fake,
                info,
                "turn.ended",
                turn_id=turn_id,
                data={"status": "interrupted", "error": None},
            )
        elif ending == "failed":
            await finish(core, info, stream)
        elif ending == "stop-that-completes":

            async def too_late(session_id: str) -> None:
                request = of(stream.seen, "approval.requested")[-1].data["approval_id"]
                await fake.reply(
                    ApprovalReply(approval_id=request, option="allow-once")
                )
                await stream.until("turn.ended")

            monkeypatch.setattr(fake, "interrupt", too_late)
            await core.interrupt(info.session_id)
        elif ending == "close":
            await core.close(info.session_id)
        else:
            for queue in fake._sessions[native(core, info)].subscribers:
                queue.put_nowait(None)
        back = await stream.until("input.withdrawn")
        assert (back.data["message_id"], back.data["reason"]) == ("m2", reason)
        assert back.data["text"] == "then this"
        assert back.data["attachments"][0]["ref"]["uri"].endswith("?v=2")
        await settle()
        assert texts(fake)[1:] == [] and len(of(stream.seen, "input.withdrawn")) == 1
        if ending not in ("close", "runtime-gone"):
            await core.close(info.session_id)

    asyncio.run(run())


@scenario
async def test_the_person_takes_it_back_and_nobody_else(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, fake, info, stream, _ = await busy(tmp_path)
    session = info.session_id
    await core.send(session, message("then this", "m2"))
    for actor in (Actor(kind="agent", session=session), Actor(kind="local")):
        with pytest.raises(ApprovalRefusedError, match="Only you"):
            await core.withdraw(session, "m2", actor=actor)
    with pytest.raises(MessageNotHeldError):
        await core.withdraw(session, "another", actor=PERSON)
    assert not of(stream.seen, "input.withdrawn")
    assert (await core.withdraw(session, "m2", actor=PERSON)).text == "then this"
    assert (await stream.until("input.withdrawn")).data["reason"] == "person"
    with pytest.raises(MessageNotHeldError):
        await core.withdraw(session, "m2", actor=PERSON)
    await finish(core, info, stream)
    await stream.until("turn.ended")
    await settle()
    assert texts(fake) == ["go"]
    await core.close(session)


@scenario
async def test_what_is_on_its_way_to_the_runtime_is_not_taken_back(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, fake, info, stream, _ = await busy(tmp_path)
    await core.send(info.session_id, message("then this", "m2"))
    real = fake.send
    reached, release = asyncio.Event(), asyncio.Event()

    async def slow(session_id: str, turn: PreparedTurn) -> str:
        reached.set()
        await release.wait()
        return await real(session_id, turn)

    monkeypatch.setattr(fake, "send", slow)
    await finish(core, info, stream)
    await reached.wait()
    with pytest.raises(MessageNotHeldError):
        await core.withdraw(info.session_id, "m2", actor=PERSON)
    release.set()
    await stream.until("input.sent", 2)
    assert not of(stream.seen, "input.withdrawn")
    await core.close(info.session_id)


@pytest.mark.parametrize("by", ["stop", "withdraw", "close"])
def test_what_comes_between_the_turn_s_end_and_the_sending_keeps_it_unsent(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, by: str
) -> None:
    async def run() -> None:
        render, reached, release = holding("m2")
        core, fake, info, stream, _ = await busy(tmp_path, render=render)
        await core.send(info.session_id, message("then this", "m2"))
        await finish(core, info, stream)
        await reached.wait()  # being rendered
        if by == "stop":
            await core.interrupt(info.session_id)
        elif by == "withdraw":
            await core.withdraw(info.session_id, "m2", actor=PERSON)
        else:
            await core.close(info.session_id)
        release.set()
        back = await stream.until("input.withdrawn")
        reasons = {
            "stop": "turn-interrupted",
            "withdraw": "person",
            "close": "session-closed",
        }
        assert back.data["reason"] == reasons[by]
        await settle()
        assert texts(fake) == ["go"]
        assert len(of(stream.seen, "input.sent")) == 1
        if by != "close":
            await core.close(info.session_id)

    asyncio.run(run())


@scenario
async def test_a_held_message_that_cannot_be_sent_comes_back(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, fake, info, stream, _ = await busy(tmp_path)
    await core.send(info.session_id, message("then this", "m2"))

    async def fails(session_id: str, turn: PreparedTurn) -> str:
        raise AdapterError("not now")

    monkeypatch.setattr(fake, "send", fails)
    await finish(core, info, stream)
    back = await stream.until("input.withdrawn")
    assert (back.data["message_id"], back.data["text"]) == ("m2", "then this")
    assert len(of(stream.seen, "input.sent")) == 1
    await core.close(info.session_id)


@pytest.mark.parametrize("by", ["stop", "close"])
def test_what_comes_while_a_message_is_written_decides_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, by: str
) -> None:
    async def run() -> None:
        reached, release = asyncio.Event(), asyncio.Event()

        async def pin(ref: ResourceRef) -> ResourceRef:
            reached.set()
            await release.wait()
            return ref

        core, fake, info, stream, turn_id = await busy(tmp_path, pin=pin, render=bare)
        ref = ReferenceAttachment(ref=ResourceRef(uri=f"isd://{PROJECT}/sequence/s1"))
        held = UserTurn(message_id="m2", text="then this", attachments=[ref])
        sending = asyncio.create_task(core.send(info.session_id, held))
        await reached.wait()
        if by == "stop":

            async def not_yet(session_id: str) -> None:
                pass

            monkeypatch.setattr(fake, "interrupt", not_yet)
            await core.interrupt(info.session_id)
            release.set()
            assert await sending is None
            emit(
                core,
                fake,
                info,
                "turn.ended",
                turn_id=turn_id,
                data={"status": "completed", "error": None},
            )
            back = await stream.until("input.withdrawn")
            assert back.data["reason"] == "turn-interrupted"
            await core.close(info.session_id)
        else:
            await core.close(info.session_id)
            release.set()
            with pytest.raises(UnknownSessionError):
                await sending
            assert not of(stream.seen, "input.held")
        assert texts(fake) == ["go"]

    asyncio.run(run())
