"""A message that waits for a turn's end (ADR 0007, points 4 and 5)."""

import asyncio
import contextlib
import uuid
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Any

import pytest
from agent_bridge_codex_support import FakeCodex, answer_within, cleanup
from agent_bridge_contract import secrets, spec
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
from test_agent_event_log import Lab
from test_agent_session_index import Service, recorded

from isd_agent_bridge import (
    AdapterError,
    ApprovalReply,
    DeliveryUnknownError,
    MessageIdReusedError,
    PreparedTurn,
    ReferenceAttachment,
    SessionInfo,
    UnknownSessionError,
    UserTurn,
    WorkspaceViewAttachment,
)
from isd_agent_bridge.codex.rpc import RpcClosed, RpcNotSent
from isd_agent_bridge.core import Core, Pin, plain_turn
from isd_agent_bridge.errors import ApprovalRefusedError, MessageNotHeldError
from isd_agent_bridge.fake import (
    Ask,
    Fail,
    FakeAdapter,
    Hang,
    Say,
    default_capabilities,
)
from isd_workspace_protocol import Actor, ResourceRef, WorkspaceView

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


async def bare(session: SessionInfo, turn: UserTurn) -> PreparedTurn:
    """A rendering that takes attachments, and places none."""
    return await plain_turn(session, turn.model_copy(update={"attachments": []}))


def pinning(pin: Callable[[ResourceRef], Awaitable[ResourceRef]]) -> Pin:
    """A core's ``pin`` that pins each reference of a message with ``pin``."""

    async def pinned(session: SessionInfo, turn: UserTurn) -> UserTurn:
        attachments = [
            a.model_copy(update={"ref": await pin(a.ref)})
            if isinstance(a, ReferenceAttachment)
            else a
            for a in turn.attachments
        ]
        return turn.model_copy(update={"attachments": attachments})

    return pinned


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
            tmp_path, then, pin=pinning(pin), render=bare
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

        core, fake, info, stream, turn_id = await busy(
            tmp_path, pin=pinning(pin), render=bare
        )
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


# -- what is added to it


def reference(path: str, start: int, end: int) -> ReferenceAttachment:
    ref = ResourceRef(uri=f"isd://{PROJECT}/sequence/{path}")
    return ReferenceAttachment(ref=ref, span=(start, end))


def view(state_rev: int) -> WorkspaceViewAttachment:
    seen = WorkspaceView(
        revision=ResourceRef(uri=f"isd://{PROJECT}/?v=r1.k7m2q9xd"),
        state_rev=state_rev,
        focus=None,
        open=[],
    )
    return WorkspaceViewAttachment(view=seen)


def mentioned(turn: UserTurn) -> list[str]:
    data = turn.text.encode()
    return [
        data[a.span[0] : a.span[1]].decode()
        for a in turn.attachments
        if isinstance(a, ReferenceAttachment) and a.span
    ]


@scenario
async def test_what_is_sent_while_a_message_is_held_is_added_to_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def pin(ref: ResourceRef) -> ResourceRef:
        return ref

    core, _, info, stream, _ = await busy(tmp_path, pin=pinning(pin), render=bare)
    first = UserTurn(
        message_id="m2",
        text="d\u00e9j\u00e0 @one",
        attachments=[reference("one", 7, 11), view(1)],
    )
    second = UserTurn(
        message_id="m3",
        text="and @two",
        attachments=[reference("two", 4, 8), view(2)],
    )
    third = UserTurn(message_id="m4", text="", attachments=[reference("three", 0, 0)])
    for turn in (first, second, third):
        assert await core.send(info.session_id, turn) is None
    await settle()
    held = of(stream.seen, "input.held")
    assert [e.data["message_id"] for e in held] == ["m2", "m2", "m2"]
    assert [e.data.get("added") for e in held] == [None, ["m3"], ["m3", "m4"]]
    whole = UserTurn.model_validate(
        {k: held[-1].data[k] for k in ("message_id", "text", "attachments")}
    )
    assert whole.text == "d\u00e9j\u00e0 @one\n\nand @two"
    assert mentioned(whole)[:2] == ["@one", "@two"]
    views = [a for a in whole.attachments if isinstance(a, WorkspaceViewAttachment)]
    assert [v.view.state_rev for v in views] == [2]
    assert [a.type for a in whole.attachments] == [
        "reference",
        "reference",
        "workspace-view",
        "reference",
    ]

    # asked again, nothing changes
    for turn in (first, second, third):
        assert await core.send(info.session_id, turn) is None
    await settle()
    assert len(of(stream.seen, "input.held")) == 3

    await finish(core, info, stream)
    sent = await stream.until("input.sent", 2)
    assert (sent.data["message_id"], sent.data["added"]) == ("m2", ["m3", "m4"])
    assert sent.data["text"] == whole.text
    await stream.until("turn.ended", 2)
    for turn in (first, second, third):  # and after it has gone
        assert await core.send(info.session_id, turn) == sent.turn_id
    assert len(of(stream.seen, "input.sent")) == 2
    await core.close(info.session_id)


@scenario
async def test_an_addition_without_a_view_leaves_the_held_one(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, _fake, info, stream, _ = await busy(tmp_path, render=bare)
    held = UserTurn(message_id="m2", text="look", attachments=[view(1)])
    await core.send(info.session_id, held)
    await core.send(info.session_id, message("again", "m3"))
    await settle()
    last = of(stream.seen, "input.held")[-1].data
    assert [a["view"]["state_rev"] for a in last["attachments"]] == [1]
    assert last["text"] == "look\n\nagain"
    await core.close(info.session_id)
    back = await stream.until("input.withdrawn")
    assert (back.data["text"], back.data["reason"]) == (
        "look\n\nagain",
        "session-closed",
    )


@pytest.mark.parametrize("while_it", ["is rendered", "is written"])
def test_what_comes_while_it_is_handed_over_is_a_message_of_its_own(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, while_it: str
) -> None:
    async def run() -> None:
        render, reached, release = holding("m2")
        if while_it == "is written":
            render = None
        core, fake, info, stream, _ = await busy(
            tmp_path, **({"render": render} if render else {})
        )
        if while_it == "is written":
            real = fake.send
            reached, release = asyncio.Event(), asyncio.Event()

            async def slow(session_id: str, turn: PreparedTurn) -> str:
                if turn.message_id == "m2":
                    reached.set()
                    await release.wait()
                return await real(session_id, turn)

            monkeypatch.setattr(fake, "send", slow)
        fake.script(Say("done"))
        fake.script(Say("done"))
        await core.send(info.session_id, message("then this", "m2"))
        await finish(core, info, stream)
        await reached.wait()
        later = asyncio.create_task(core.send(info.session_id, message("more", "m3")))
        again = asyncio.create_task(
            core.send(info.session_id, message("then this", "m2"))
        )
        await settle()
        release.set()
        await later
        await again
        await stream.until("turn.ended", 3)
        sent = [e.data["message_id"] for e in of(stream.seen, "input.sent")]
        assert sent == ["m1", "m2", "m3"]
        assert [e.data["text"] for e in of(stream.seen, "input.sent")][1] == "then this"
        await core.close(info.session_id)

    asyncio.run(run())


# -- when it cannot be given


@pytest.mark.parametrize(
    ("error", "unknown"),
    [
        (AdapterError("refused"), False),
        (DeliveryUnknownError("no answer in time"), True),
        (RuntimeError("a fault of the adapter's"), True),
        (None, False),  # it could not be rendered
    ],
)
def test_what_is_known_of_a_message_that_was_not_given_is_said(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, error: Any, unknown: bool
) -> None:
    async def run() -> None:
        async def render(session: SessionInfo, turn: UserTurn) -> PreparedTurn:
            if error is None and turn.message_id == "m2":
                raise ValueError("this cannot be rendered")
            return await plain_turn(session, turn)

        core, fake, info, stream, _ = await busy(tmp_path, render=render)
        await core.send(info.session_id, message("then this", "m2"))
        real = fake.send

        async def fails(session_id: str, turn: PreparedTurn) -> str:
            if error is not None:
                raise error
            return await real(session_id, turn)

        monkeypatch.setattr(fake, "send", fails)
        await finish(core, info, stream)
        back = await stream.until("input.withdrawn")
        assert back.data["reason"] == "send-failed"
        assert back.data.get("may_have_arrived", False) is unknown
        assert "record" not in back.data
        await settle()
        assert len(of(stream.seen, "input.sent")) == 1  # nothing sends it again
        await core.close(info.session_id)

    asyncio.run(run())


@scenario
async def test_a_close_waits_to_record_what_became_of_a_message_on_its_way(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, fake, info, stream, _ = await busy(tmp_path)
    await core.send(info.session_id, message("then this", "m2"))
    reached, ended = asyncio.Event(), asyncio.Event()

    async def cut_off(session_id: str, turn: PreparedTurn) -> str:
        reached.set()
        await ended.wait()
        for _ in range(20):
            await asyncio.sleep(0)
        raise DeliveryUnknownError("its process ended")

    real = fake.close

    async def close(session_id: str) -> None:
        ended.set()
        await real(session_id)

    monkeypatch.setattr(fake, "send", cut_off)
    monkeypatch.setattr(fake, "close", close)
    await finish(core, info, stream)
    await reached.wait()
    await core.close(info.session_id)
    (back,) = [
        e
        for e in core._sessions[info.session_id].log.after(0)
        if e.kind == "input.withdrawn"
    ]
    assert (back.data["reason"], back.data["may_have_arrived"]) == ("send-failed", True)


@pytest.mark.parametrize(
    ("environment", "unknown"),
    [
        ({"FAKE_CODEX_REFUSE_ONCE": "turn/start"}, False),
        ({"FAKE_CODEX_DIE_ON": "turn/start"}, True),
        ({"FAKE_CODEX_NEVER": "turn/start"}, True),
    ],
    ids=["refused", "ended", "not answered"],
)
def test_codex_says_whether_it_is_known_that_a_message_did_not_arrive(
    tmp_path: Path, environment: dict[str, str], unknown: bool
) -> None:
    async def run() -> None:
        fake = FakeCodex(tmp_path, environment=environment)
        core = Core({"codex": fake.adapter})
        info = await core.start("codex", spec(tmp_path), secrets())
        try:
            native_session = core._sessions[info.session_id].native_session
            if "FAKE_CODEX_NEVER" in environment:
                answer_within(fake.adapter, native_session, 0.5)
            with pytest.raises(AdapterError) as failed:
                await core.send(info.session_id, message("go"))
            assert isinstance(failed.value, DeliveryUnknownError) is unknown
            session = fake.adapter._sessions[native_session]
            assert type(session._not_sent(RpcNotSent("x"), "turn")) is AdapterError
            assert type(session._not_sent(RpcClosed("x"), "turn")) is (
                DeliveryUnknownError
            )
            await core.close(info.session_id)
        finally:
            cleanup(fake)

    asyncio.run(run())


# -- a message asked again


def other(*attachments: Any) -> list[UserTurn]:
    """Under the ID ``m1``, what is not the message "go"."""
    return [
        message("gone"),
        UserTurn(message_id="m1", text="go", attachments=list(attachments)),
    ]


@scenario
async def test_a_message_that_is_asked_again_is_not_sent_again(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, fake, info, stream = await opened(tmp_path)
    fake.script(Say("done"))
    turn_id = await core.send(info.session_id, message("go"))
    await stream.until("turn.ended")
    assert await core.send(info.session_id, message("go")) == turn_id
    for turn in other(reference("a.fasta", 0, 2)):
        with pytest.raises(MessageIdReusedError):
            await core.send(info.session_id, turn)
    await settle()
    assert texts(fake) == ["go"]
    assert len(of(stream.seen, "input.sent")) == 1
    await core.close(info.session_id)


@scenario
async def test_a_held_one_that_is_asked_again_with_other_words_is_refused(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, _fake, info, stream, _ = await busy(tmp_path)
    await core.send(info.session_id, message("then this", "m2"))
    await core.send(info.session_id, message("and this", "m3"))
    for one in ("m2", "m3"):
        with pytest.raises(MessageIdReusedError):
            await core.send(info.session_id, message("something else", one))
    await settle()
    assert len(of(stream.seen, "input.held")) == 2
    await core.close(info.session_id)


@pytest.mark.parametrize(
    "error",
    [
        AdapterError("refused"),
        DeliveryUnknownError("no answer in time"),
        RuntimeError("a fault of the adapter's"),
    ],
    ids=["refused", "not known", "a fault"],
)
def test_one_that_may_have_arrived_is_not_sent_a_second_time(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, error: Exception
) -> None:
    async def run() -> None:
        core, fake, info, stream = await opened(tmp_path)
        tried: list[str] = []

        async def fails(session_id: str, turn: PreparedTurn) -> str:
            tried.append(turn.text)
            raise error

        monkeypatch.setattr(fake, "send", fails)
        unsure = str(error) != "refused"
        # what the adapter does not say is said for it, so that whoever asked need not
        # guess whether the message went out
        with pytest.raises(DeliveryUnknownError if unsure else AdapterError) as raised:
            await core.send(info.session_id, message("go"))
        assert raised.value is error or raised.value.__cause__ is error
        with pytest.raises(DeliveryUnknownError if unsure else AdapterError):
            await core.send(info.session_id, message("go"))
        await settle()
        assert tried == (["go"] if unsure else ["go", "go"])
        back = of(stream.seen, "input.withdrawn")
        assert [e.data["message_id"] for e in back] == (["m1"] if unsure else [])
        if unsure:
            assert back[0].data["reason"] == "send-failed"
            assert back[0].data["may_have_arrived"] is True
            with pytest.raises(MessageIdReusedError):
                await core.send(info.session_id, message("other words"))
        await core.close(info.session_id)

    asyncio.run(run())


@scenario
async def test_a_send_that_was_given_up_may_have_arrived(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, fake, info, stream = await opened(tmp_path)
    reached = asyncio.Event()

    async def stuck(session_id: str, turn: PreparedTurn) -> str:
        reached.set()
        await asyncio.Event().wait()
        raise AssertionError  # not reached

    real = fake.send
    monkeypatch.setattr(fake, "send", stuck)
    sending = asyncio.create_task(core.send(info.session_id, message("go")))
    await reached.wait()
    sending.cancel()  # whoever asked went away
    with pytest.raises(asyncio.CancelledError):
        await sending
    monkeypatch.setattr(fake, "send", real)
    with pytest.raises(DeliveryUnknownError):
        await core.send(info.session_id, message("go"))
    assert (await stream.until("input.withdrawn")).data["may_have_arrived"] is True
    await core.close(info.session_id)


@scenario
async def test_a_close_records_a_message_on_its_way_and_takes_no_more(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, fake, info, _ = await opened(tmp_path)
    reached, ended = asyncio.Event(), asyncio.Event()
    tried: list[str] = []

    async def cut_off(session_id: str, turn: PreparedTurn) -> str:
        tried.append(turn.text)
        reached.set()
        await ended.wait()
        for _ in range(20):
            await asyncio.sleep(0)
        raise DeliveryUnknownError("its process ended")

    real = fake.close

    async def close(session_id: str) -> None:
        ended.set()
        await real(session_id)

    monkeypatch.setattr(fake, "send", cut_off)
    monkeypatch.setattr(fake, "close", close)
    first = asyncio.create_task(core.send(info.session_id, message("go")))
    await reached.wait()
    second = asyncio.create_task(core.send(info.session_id, message("more", "m2")))
    await settle()  # it waits behind the first
    await core.close(info.session_id)
    back = [
        e
        for e in core._sessions[info.session_id].log.after(0)
        if e.kind == "input.withdrawn"
    ]
    assert [e.data["message_id"] for e in back] == ["m1"]
    with pytest.raises(DeliveryUnknownError):
        await first
    with pytest.raises(UnknownSessionError):
        await second
    assert tried == ["go"]


def test_a_message_is_not_taken_twice_after_a_restart(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def run() -> None:
        lab = Lab(tmp_path)
        fake = FakeAdapter(capabilities=queueless())
        before = Service(lab, fake)
        run_id = await before.start()
        stream = Listening(before.core.events("agent-1"))
        fake.script(Ask("command", "Run it?"), Say("done"))
        first = await before.core.send("agent-1", message("go"))
        await stream.until("approval.requested")
        await before.core.send("agent-1", message("then this", "m2"))
        await before.core.send("agent-1", message("and this", "m3"))
        await finish(before.core, before.core.info("agent-1"), stream)
        second = (await stream.until("input.sent", 2)).turn_id
        await stream.until("turn.ended", 2)
        real = fake.send

        async def unsure(session_id: str, turn: PreparedTurn) -> str:
            raise DeliveryUnknownError("no answer in time")

        monkeypatch.setattr(fake, "send", unsure)
        with pytest.raises(DeliveryUnknownError):
            await before.core.send("agent-1", message("lost?", "m4"))
        monkeypatch.setattr(fake, "send", real)
        native_id = (await before.row()).native_id
        await crashed(before)

        after = Service(lab, fake)
        await after.resume(native_id, run_id)
        sent = len(fake.sent)
        assert await after.core.send("agent-1", message("go")) == first
        assert await after.core.send("agent-1", message("then this", "m2")) == second
        assert await after.core.send("agent-1", message("and this", "m3")) == second
        with pytest.raises(DeliveryUnknownError):
            await after.core.send("agent-1", message("lost?", "m4"))
        for one in ("m1", "m2", "m3", "m4"):
            with pytest.raises(MessageIdReusedError):
                await after.core.send("agent-1", message("other words", one))
        assert len(fake.sent) == sent
        # closed and opened again by the same service, it still knows them
        await after.core.close("agent-1")
        await after.resume(native_id, run_id)
        assert await after.core.send("agent-1", message("go")) == first
        await after.core.close("agent-1")
        lab.projects.close()

    asyncio.run(run())


@pytest.mark.parametrize("gone", [False, True], ids=["waiting", "on its way"])
def test_after_a_restart_only_what_cannot_have_arrived_is_taken_again(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, gone: bool
) -> None:
    async def run() -> None:
        lab = Lab(tmp_path)
        fake, before, run_id, stream = await held_in_a_recorded_session(
            lab, Say("done")
        )
        await before.core.send("agent-1", message("and this", "m3"))
        native_id = (await before.row()).native_id
        real = fake.send
        if gone:
            reached = asyncio.Event()

            async def stuck(session_id: str, turn: PreparedTurn) -> str:
                reached.set()
                await asyncio.Event().wait()
                raise AssertionError  # not reached

            monkeypatch.setattr(fake, "send", stuck)
            await finish(before.core, before.core.info("agent-1"), stream)
            await reached.wait()
        await crashed(before)
        monkeypatch.setattr(fake, "send", real)

        after = Service(lab, fake)
        await after.resume(native_id, run_id)
        again = after.core.send("agent-1", message("then this", "m2"))
        if gone:
            with pytest.raises(DeliveryUnknownError):
                await again
            # and so for what was added to it
            with pytest.raises(DeliveryUnknownError):
                await after.core.send("agent-1", message("and this", "m3"))
            with pytest.raises(MessageIdReusedError):
                await after.core.send("agent-1", message("other words", "m3"))
        else:
            assert await again is not None
        await after.core.close("agent-1")
        lab.projects.close()

    asyncio.run(run())


@pytest.mark.parametrize("restart", [False, True])
def test_what_the_record_leaves_out_is_left_out_of_what_tells_messages_apart(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, restart: bool
) -> None:
    async def run() -> None:
        lab = Lab(tmp_path)
        fake = FakeAdapter(capabilities=queueless())
        service = Service(lab, fake)
        run_id = await service.start()
        fake.script(Say("done"))
        # shaped like a key, and the session's own value
        pairs = [
            ("m1", "a sk-aaaaaaaaaaaaaaaaaaaaaaaa", "a sk-bbbbbbbbbbbbbbbbbbbbbbbb"),
            ("m2", "b contract-session-token", "b contract-api-key"),
        ]
        stream = Listening(service.core.events("agent-1"))
        turns = []
        for number, (one, words, _) in enumerate(pairs, 1):
            turns.append(await service.core.send("agent-1", message(words, one)))
            await stream.until("turn.ended", number)
        if restart:
            native_id = (await service.row()).native_id
            await service.core.close("agent-1")
            service = Service(lab, fake)
            await service.resume(native_id, run_id)
        for turn_id, (one, _, again) in zip(turns, pairs, strict=True):
            assert await service.core.send("agent-1", message(again, one)) == turn_id
        await service.core.close("agent-1")
        lab.projects.close()

    asyncio.run(run())


# -- after a restart


async def held_in_a_recorded_session(
    lab: Lab, *then: Any
) -> tuple[FakeAdapter, Service, str, Listening]:
    """A service whose session holds "then this" while its turn waits for the person,
    with the ID of its run."""
    fake = FakeAdapter(capabilities=queueless())
    service = Service(lab, fake)
    run_id = await service.start()
    stream = Listening(service.core.events("agent-1"))
    fake.script(Ask("command", "Run it?"), *then)
    await service.core.send("agent-1", message("go"))
    await stream.until("approval.requested")
    await service.core.send("agent-1", message("then this", "m2"))
    return fake, service, run_id, stream


async def crashed(service: Service) -> None:
    """The service dies where it is: nothing more is read, sent or written."""
    s = service.core._sessions["agent-1"]
    await service.stops_without_a_word()
    for task in (s.reader, s.delivering):
        if task is not None:
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task


async def given_back(
    lab: Lab, fake: FakeAdapter, native_id: str, run_id: str
) -> dict[str, Any]:
    """What the next service says of the message that was held."""
    after = Service(lab, fake)
    await after.resume(native_id, run_id)
    await after.core.close("agent-1")  # and all of it is on the disk
    (back,) = [e for e in recorded(lab, run_id) if e["kind"] == "input.withdrawn"]
    data: dict[str, Any] = back["data"]
    assert data["reason"] == "service-restarted"
    return data


@pytest.mark.parametrize("record", [None, "altered", "unchecked"])
def test_words_from_a_record_that_studio_cannot_answer_for_are_marked(
    tmp_path: Path, record: str | None
) -> None:
    async def run() -> None:
        lab = Lab(tmp_path)
        fake, before, run_id, _ = await held_in_a_recorded_session(lab)
        native_id = (await before.row()).native_id
        await crashed(before)
        if record == "altered":
            path = lab.path(run_id)
            content = path.read_bytes()
            path.write_bytes(content.replace(b"then this", b"then that"))
        elif record == "unchecked":  # a copied project, or a lost data folder
            lab.kept(run_id).unlink()

        data = await given_back(lab, fake, native_id, run_id)
        assert data.get("record") == record
        assert data["text"] == ("then that" if record == "altered" else "then this")
        # its turn never completed, so the runtime cannot have it
        assert "may_have_arrived" not in data
        lab.projects.close()

    asyncio.run(run())


def test_a_message_that_a_crash_cut_off_on_its_way_may_have_arrived(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def run() -> None:
        lab = Lab(tmp_path)
        fake, before, run_id, stream = await held_in_a_recorded_session(
            lab, Say("done")
        )
        native_id = (await before.row()).native_id
        reached = asyncio.Event()
        completed: list[str] = []

        async def stuck(session_id: str, turn: PreparedTurn) -> str:
            # read before anything else can run: the turn's end is on the disk already
            completed.extend(
                e["data"]["status"]
                for e in recorded(lab, run_id)
                if e["kind"] == "turn.ended"
            )
            reached.set()
            await asyncio.Event().wait()
            raise AssertionError  # not reached

        monkeypatch.setattr(fake, "send", stuck)
        await finish(before.core, before.core.info("agent-1"), stream)
        await reached.wait()
        assert completed == ["completed"]
        await crashed(before)

        data = await given_back(lab, fake, native_id, run_id)
        assert data["may_have_arrived"] is True
        lab.projects.close()

    asyncio.run(run())


def test_a_message_left_by_a_turn_that_failed_has_not_arrived(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def run() -> None:
        lab = Lab(tmp_path)
        fake, before, run_id, stream = await held_in_a_recorded_session(
            lab, Fail("it broke")
        )
        native_id = (await before.row()).native_id
        # the service dies between the turn's end and what it records of the message
        s = before.core._sessions["agent-1"]
        monkeypatch.setattr(s, "withdraw", lambda *_, **__: None)
        await finish(before.core, before.core.info("agent-1"), stream)
        assert (await stream.until("turn.ended")).data["status"] == "failed"
        await crashed(before)

        data = await given_back(lab, fake, native_id, run_id)
        assert "may_have_arrived" not in data
        lab.projects.close()

    asyncio.run(run())


def test_a_message_that_is_known_not_to_have_arrived_is_not_said_to_have(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def run() -> None:
        lab = Lab(tmp_path)
        fake, before, run_id, stream = await held_in_a_recorded_session(
            lab, Say("done")
        )
        native_id = (await before.row()).native_id

        async def refuses(session_id: str, turn: PreparedTurn) -> str:
            raise AdapterError("refused")  # it did not arrive

        monkeypatch.setattr(fake, "send", refuses)
        await finish(before.core, before.core.info("agent-1"), stream)
        assert (await stream.until("input.withdrawn")).data["reason"] == "send-failed"
        monkeypatch.undo()
        # sent again under its ID, held again, and its turn never completes
        fake.script(Ask("command", "Again?"))
        await before.core.send("agent-1", message("go again", "m3"))
        await stream.until("approval.requested", 2)
        assert await before.core.send("agent-1", message("then this", "m2")) is None
        await crashed(before)

        after = Service(lab, fake)
        await after.resume(native_id, run_id)
        await after.core.close("agent-1")
        *_, back = [e for e in recorded(lab, run_id) if e["kind"] == "input.withdrawn"]
        assert back["data"]["reason"] == "service-restarted"
        assert "may_have_arrived" not in back["data"]
        lab.projects.close()

    asyncio.run(run())


@scenario
async def test_a_turn_that_the_runtime_began_meanwhile_is_waited_for(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    render, reached, release = holding("m2")
    core, fake, info, stream, _ = await busy(tmp_path, render=render)
    await core.send(info.session_id, message("then this", "m2"))
    await finish(core, info, stream)
    await reached.wait()  # being rendered
    emit(core, fake, info, "turn.started", turn_id="turn-own")
    await stream.until("turn.started", 2)
    release.set()
    await settle()
    assert texts(fake) == ["go"]
    assert of(stream.seen, "input.withdrawn") == []

    emit(
        core, fake, info, "turn.ended", turn_id="turn-own", data={"status": "completed"}
    )
    await stream.until("input.sent", 2)
    assert texts(fake) == ["go", "then this"]
    await core.close(info.session_id)
