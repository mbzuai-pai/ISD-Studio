"""The core over the fake adapter: numbers, fan-out, what it adds, and coming back.

``conftest.py`` checks every event the core publishes against its kind's model.
"""

import asyncio
from collections.abc import AsyncIterator, Sequence
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pytest
from agent_bridge_codex_support import FakeCodex, cleanup
from agent_bridge_contract import secrets, spec

from isd_agent_bridge import (
    AdapterError,
    ApprovalReply,
    BridgeEvent,
    ExecutionPolicy,
    PreparedTurn,
    ReferenceAttachment,
    SessionInfo,
    UnknownSessionError,
    UserTurn,
)
from isd_agent_bridge import core as core_module
from isd_agent_bridge.core import Core, plain_turn
from isd_agent_bridge.fake import (
    Ask,
    Fail,
    FakeAdapter,
    Hang,
    RunCommand,
    Say,
    StartCommand,
    Think,
    UseTool,
)
from isd_agent_bridge.index import ListedSession
from isd_agent_bridge.payloads import DELTA_KINDS, check_event
from isd_workspace_protocol import Actor, ResourceRef

PERSON = Actor(kind="person")


def scenario(test: Any) -> Any:
    def run(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
        asyncio.run(test(tmp_path, monkeypatch))

    run.__name__ = test.__name__
    run.__doc__ = test.__doc__
    return run


class Listening:
    """Reads a stream in the background."""

    def __init__(self, stream: AsyncIterator[BridgeEvent]) -> None:
        self.seen: list[BridgeEvent] = []
        self.ended = False
        self.task = asyncio.create_task(self._drain(stream))

    async def _drain(self, stream: AsyncIterator[BridgeEvent]) -> None:
        async for event in stream:
            self.seen.append(event)
        self.ended = True

    async def until(self, kind: str, count: int = 1) -> BridgeEvent:
        async with asyncio.timeout(5):
            while True:
                found = [e for e in self.seen if e.kind == kind]
                if len(found) >= count:
                    return found[count - 1]
                assert not self.ended, f"the stream ended before a {kind}"
                await asyncio.sleep(0.001)


def message(text: str, message_id: str = "m1") -> UserTurn:
    return UserTurn(message_id=message_id, text=text)


async def opened(
    tmp_path: Path, **options: Any
) -> tuple[Core, FakeAdapter, SessionInfo, Listening]:
    capabilities = options.pop("capabilities", None)
    fake = FakeAdapter(capabilities=capabilities)
    core = Core({"fake": fake}, **options)
    info = await core.start("fake", spec(tmp_path), secrets(), run_id="run-1")
    return core, fake, info, Listening(core.events(info.session_id))


def kinds(events: Sequence[BridgeEvent]) -> list[str]:
    return [e.kind for e in events]


def of(events: Sequence[BridgeEvent], kind: str) -> list[BridgeEvent]:
    return [e for e in events if e.kind == kind]


def noticed(events: Sequence[BridgeEvent], code: str) -> list[BridgeEvent]:
    return [e for e in of(events, "notice") if e.data["code"] == code]


def native(core: Core, info: SessionInfo) -> str:
    return core._sessions[info.session_id].native_session


def emit(
    core: Core, fake: FakeAdapter, info: SessionInfo, kind: Any, **event: Any
) -> None:
    """Make the adapter report something that no script of it does."""
    fake._emit(fake._sessions[native(core, info)], kind, **event)


def holding(message_id: str) -> tuple[Any, asyncio.Event, asyncio.Event]:
    """A rendering that holds the message ``message_id`` until it is let go."""
    reached, release = asyncio.Event(), asyncio.Event()

    async def render(session: SessionInfo, turn: UserTurn) -> PreparedTurn:
        if turn.message_id == message_id:
            reached.set()
            await release.wait()
        return await plain_turn(session, turn)

    return render, reached, release


async def settle() -> None:
    for _ in range(50):
        await asyncio.sleep(0)


# -- numbers and names


@scenario
async def test_the_core_numbers_every_event_without_a_gap_under_its_own_id(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, fake, info, stream = await opened(tmp_path)
    assert (info.run_id, info.provider) == ("run-1", "fake")
    assert info.session_id.startswith("agent-") and info.session_id != native(
        core, info
    )
    fake.script(Say("one two"), Ask("command", "Run it?"), Say("done"))
    await core.send(info.session_id, message("go"))
    request = (await stream.until("approval.requested")).data
    assert request["session_id"] == info.session_id  # not the adapter's
    await core.reply(
        info.session_id,
        ApprovalReply(approval_id=request["approval_id"], option="allow-once"),
        actor=PERSON,
    )
    await stream.until("turn.ended")
    await core.close(info.session_id)
    await stream.task  # the stream ends with the session

    seen = stream.seen
    assert [e.seq for e in seen] == list(range(1, len(seen) + 1))
    assert {e.session_id for e in seen} == {info.session_id}
    assert seen[-1].data == {"state": "closed"}
    assert core.info(info.session_id).state == "closed"
    # the core's own events have no provider message
    assert all(e.raw == [] for e in of(seen, "input.sent"))
    # and the store holds them all but the deltas
    again = Listening(core.events(info.session_id))
    await again.task
    assert again.seen == [e for e in seen if e.kind not in DELTA_KINDS]


@scenario
async def test_a_session_opened_again_numbers_on_under_the_same_id(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, _, info, stream = await opened(tmp_path)
    await core.send(info.session_id, message("go"))
    await stream.until("turn.ended")
    with pytest.raises(ValueError, match="open already"):
        await core.resume(
            "fake",
            info.native_id,
            spec(tmp_path),
            secrets(),
            session_id=info.session_id,
            after_seq=99,
        )
    await core.close(info.session_id)

    resumed = await core.resume(
        "fake",
        info.native_id,
        spec(tmp_path),
        secrets(),
        session_id=info.session_id,
        after_seq=1000,
    )
    assert resumed.session_id == info.session_id
    again = Listening(core.events(info.session_id, after=stream.seen[-1].seq))
    await core.send(info.session_id, message("and", "m2"))
    await again.until("turn.ended")
    assert again.seen[0].seq == 1001
    await core.close(info.session_id)
    # what the session held before it was closed is still there
    whole = Listening(core.events(info.session_id))
    await whole.task
    assert [e.data["message_id"] for e in of(whole.seen, "input.sent")] == ["m1", "m2"]


@scenario
async def test_it_numbers_from_above_what_it_has_given(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, _, info, stream = await opened(tmp_path)
    await core.send(info.session_id, message("go"))
    await stream.until("turn.ended")
    await core.close(info.session_id)
    await stream.task
    given = stream.seen[-1].seq
    await core.resume(
        "fake",
        info.native_id,
        spec(tmp_path),
        secrets(),
        session_id=info.session_id,
        after_seq=2,  # an old count
    )
    again = Listening(core.events(info.session_id, after=given))
    await core.send(info.session_id, message("and", "m2"))
    await again.until("turn.ended")
    assert again.seen[0].seq == given + 1
    await core.close(info.session_id)


@scenario
async def test_a_conversation_that_is_another_s_is_resumed_as_a_fork_of_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, _, info, stream = await opened(tmp_path)
    await core.send(info.session_id, message("go"))
    await stream.until("turn.ended")
    await core.close(info.session_id)
    copy = await core.resume(
        "fake",
        info.native_id,
        spec(tmp_path),
        secrets(),
        session_id="of-the-copy",
        after_seq=0,
        fork=True,
    )
    assert copy.session_id == "of-the-copy" and copy.native_id != info.native_id
    other = Listening(core.events("of-the-copy"))
    await core.send("of-the-copy", message("here", "m2"))
    await other.until("turn.ended")
    assert other.seen[0].seq == 1
    await core.close("of-the-copy")


@scenario
async def test_a_fork_is_another_session_with_its_own_numbers(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, _, info, stream = await opened(tmp_path)
    await core.send(info.session_id, message("go"))
    await stream.until("turn.ended")
    forked = await core.fork(info.session_id, spec(tmp_path), secrets(), run_id="run-2")
    assert forked.session_id != info.session_id and forked.run_id == "run-2"
    assert forked.native_id != info.native_id
    other = Listening(core.events(forked.session_id))
    await core.send(forked.session_id, message("here"))
    await other.until("turn.ended")
    assert other.seen[0].seq == 1
    assert [s.session_id for s in core.sessions()] == [
        info.session_id,
        forked.session_id,
    ]


@scenario
async def test_a_thread_started_again_changes_the_native_id(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, fake, info, stream = await opened(tmp_path)
    emit(
        core,
        fake,
        info,
        "notice",
        data={"code": "thread-started-again", "native_id": "native-new"},
    )
    await settle()
    assert noticed(stream.seen, "thread-started-again")
    assert core.info(info.session_id).native_id == "native-new"


# -- what the core adds: input.sent and session.configured


@scenario
async def test_a_message_is_recorded_as_sent_and_says_how_it_went(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, fake, info, stream = await opened(tmp_path)
    fake.script(Say("working"), Hang())
    first = await core.send(info.session_id, message("go"))
    second = await core.send(info.session_id, message("also this", "m2"))
    assert first == second
    await stream.until("input.sent", 2)
    sent = [
        (e.turn_id, {k: v for k, v in e.data.items() if k != "digests"})
        for e in of(stream.seen, "input.sent")
    ]
    assert [list(e.data["digests"]) for e in of(stream.seen, "input.sent")] == [
        ["m1"],
        ["m2"],
    ]
    assert sent == [
        (
            first,
            {"message_id": "m1", "how": "new-turn", "text": "go", "attachments": []},
        ),
        (
            first,
            {
                "message_id": "m2",
                "how": "steer",
                "text": "also this",
                "attachments": [],
            },
        ),
    ]
    await core.interrupt(info.session_id)
    await stream.until("turn.ended")
    third = await core.send(info.session_id, message("next", "m3"))
    assert third != first
    assert (await stream.until("input.sent", 3)).data["how"] == "new-turn"


@scenario
async def test_two_messages_at_once_start_one_turn(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, fake, info, stream = await opened(tmp_path)
    fake.script(Hang())
    await asyncio.gather(
        core.send(info.session_id, message("a", "m1")),
        core.send(info.session_id, message("b", "m2")),
    )
    await stream.until("input.sent", 2)
    assert [e.data["how"] for e in of(stream.seen, "input.sent")] == [
        "new-turn",
        "steer",
    ]
    await core.close(info.session_id)


@scenario
async def test_messages_at_once_to_a_runtime_that_takes_its_time(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, fake, info, stream = await opened(tmp_path)
    fake.script(Hang())
    send = fake.send

    async def slow(*args: Any) -> str:
        await asyncio.sleep(0.01)
        return await send(*args)

    monkeypatch.setattr(fake, "send", slow)
    await asyncio.gather(
        core.send(info.session_id, message("a", "m1")),
        core.send(info.session_id, message("b", "m2")),
    )
    await stream.until("input.sent", 2)
    assert [e.data["how"] for e in of(stream.seen, "input.sent")] == [
        "new-turn",
        "steer",
    ]
    await core.close(info.session_id)


@scenario
async def test_a_turn_the_person_stopped_says_so(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, fake, info, stream = await opened(tmp_path)
    fake.script(Hang())
    await core.send(info.session_id, message("go"))
    await stream.until("turn.started")
    await core.interrupt(info.session_id)
    ended = await stream.until("turn.ended")
    assert ended.data["stopped_by"] == "person"
    fake.script(Say("next"))
    await core.send(info.session_id, message("on", "m2"))
    ended = await stream.until("turn.ended", 2)
    assert "stopped_by" not in ended.data  # a turn that nobody stopped

    # a stop that the runtime refused claims nothing
    async def refuse(session_id: str) -> None:
        raise AdapterError("not now")

    monkeypatch.setattr(fake, "interrupt", refuse)
    fake.script(Hang())
    await core.send(info.session_id, message("more", "m3"))
    await stream.until("turn.started", 3)
    with pytest.raises(AdapterError):
        await core.interrupt(info.session_id)
    await core.close(info.session_id)
    ended = await stream.until("turn.ended", 3)
    assert "stopped_by" not in ended.data


@scenario
async def test_deny_and_stop_is_a_stop_by_the_person(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, fake, info, stream = await opened(tmp_path)
    fake.script(Ask("command", "Run it?"))
    await core.send(info.session_id, message("go"))
    request = (await stream.until("approval.requested")).data
    await core.reply(
        info.session_id,
        ApprovalReply(approval_id=request["approval_id"], option="deny-and-stop"),
        actor=PERSON,
    )
    ended = await stream.until("turn.ended")
    assert (ended.data["status"], ended.data["stopped_by"]) == ("interrupted", "person")
    await core.close(info.session_id)


@scenario
async def test_a_stop_while_a_message_is_on_its_way_stops_its_turn(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    reached, release = asyncio.Event(), asyncio.Event()

    async def held() -> None:
        reached.set()
        await release.wait()

    for slow in ("the rendering", "the runtime"):

        async def render(
            session: SessionInfo, turn: UserTurn, slow: str = slow
        ) -> PreparedTurn:
            if slow == "the rendering":
                await held()
            return await plain_turn(session, turn)

        core, fake, info, stream = await opened(tmp_path, render=render)
        if slow == "the runtime":
            real = fake.send

            async def send(session_id: str, turn: PreparedTurn) -> str:
                await held()
                return await real(session_id, turn)  # noqa: B023 - this pass's own

            monkeypatch.setattr(fake, "send", send)
        fake.script(Hang())
        sending = asyncio.create_task(core.send(info.session_id, message("go")))
        await reached.wait()
        stopping = asyncio.create_task(core.interrupt(info.session_id))
        await settle()
        release.set()
        await sending
        await stopping
        ended = await stream.until("turn.ended")
        assert ended.data["stopped_by"] == "person", slow
        await core.close(info.session_id)
        reached.clear()
        release.clear()


@scenario
async def test_a_stop_does_not_wait_for_a_message_to_be_rendered(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    render, reached, release = holding("m2")
    core, fake, info, stream = await opened(tmp_path, render=render)
    fake.script(Hang())
    fake.script(Hang())
    await core.send(info.session_id, message("go"))
    sending = asyncio.create_task(core.send(info.session_id, message("and", "m2")))
    await reached.wait()
    async with asyncio.timeout(5):  # it does not wait for the rendering
        await core.interrupt(info.session_id)
    ended = await stream.until("turn.ended")  # the message is still being rendered
    assert ended.data["stopped_by"] == "person"
    release.set()
    await sending
    ended = await stream.until("turn.ended", 2)
    assert ended.data["stopped_by"] == "person"  # and so is the turn that it started
    await core.close(info.session_id)


@scenario
async def test_a_stop_takes_a_message_that_waits_behind_another(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    render, reached, release = holding("m1")
    core, fake, info, stream = await opened(tmp_path, render=render)
    fake.script(Hang())
    fake.script(Hang())
    first = asyncio.create_task(core.send(info.session_id, message("go")))
    await reached.wait()
    second = asyncio.create_task(core.send(info.session_id, message("and", "m2")))
    await settle()  # it is sent, and waits for the first
    await core.interrupt(info.session_id)
    release.set()
    await asyncio.gather(first, second)
    for turn in (1, 2):
        assert (await stream.until("turn.ended", turn)).data["stopped_by"] == "person"
    await core.close(info.session_id)


@scenario
async def test_deny_and_stop_takes_a_message_that_is_on_its_way(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    render, reached, release = holding("m2")
    core, fake, info, stream = await opened(tmp_path, render=render)
    fake.script(Ask("command", "Run it?"))
    fake.script(Hang())
    await core.send(info.session_id, message("go"))
    request = (await stream.until("approval.requested")).data
    sending = asyncio.create_task(core.send(info.session_id, message("and", "m2")))
    await reached.wait()
    await core.reply(
        info.session_id,
        ApprovalReply(approval_id=request["approval_id"], option="deny-and-stop"),
        actor=PERSON,
    )
    await stream.until("turn.ended")
    release.set()
    await sending
    assert (await stream.until("turn.ended", 2)).data["stopped_by"] == "person"
    await core.close(info.session_id)


@scenario
async def test_a_deny_and_stop_that_is_refused_stops_no_message_on_its_way(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    render, reached, release = holding("m2")
    core, fake, info, stream = await opened(tmp_path, render=render)
    fake.script(Ask("command", "Run it?"))
    fake.script(Hang())
    await core.send(info.session_id, message("go"))
    request = (await stream.until("approval.requested")).data
    sending = asyncio.create_task(core.send(info.session_id, message("and", "m2")))
    await reached.wait()
    reply = fake.reply

    async def refuse(answer: ApprovalReply) -> None:
        raise AdapterError("not now")

    monkeypatch.setattr(fake, "reply", refuse)
    answer = ApprovalReply(approval_id=request["approval_id"], option="deny-and-stop")
    with pytest.raises(AdapterError):
        await core.reply(info.session_id, answer, actor=PERSON)
    await reply(answer.model_copy(update={"option": "allow-once"}))
    await stream.until("turn.ended")
    release.set()
    await sending
    await settle()
    assert len(of(stream.seen, "turn.ended")) == 1  # the second turn runs on
    await core.close(info.session_id)


@scenario
async def test_a_refused_deny_and_stop_does_not_take_back_a_stop_pressed_since(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    render, reached, release = holding("m2")
    core, fake, info, stream = await opened(tmp_path, render=render)
    fake.script(Ask("command", "Run it?"))
    fake.script(Hang())
    await core.send(info.session_id, message("go"))
    request = (await stream.until("approval.requested")).data
    asked, refused = asyncio.Event(), asyncio.Event()

    async def refuse(answer: ApprovalReply) -> None:
        asked.set()
        await refused.wait()
        raise AdapterError("not now")

    monkeypatch.setattr(fake, "reply", refuse)
    answer = ApprovalReply(approval_id=request["approval_id"], option="deny-and-stop")
    replying = asyncio.create_task(core.reply(info.session_id, answer, actor=PERSON))
    await asked.wait()
    sending = asyncio.create_task(core.send(info.session_id, message("and", "m2")))
    await reached.wait()
    await core.interrupt(info.session_id)  # while the answer is still on its way
    refused.set()
    with pytest.raises(AdapterError):
        await replying
    release.set()
    await sending
    assert (await stream.until("turn.ended", 2)).data["stopped_by"] == "person"
    await core.close(info.session_id)


@scenario
async def test_a_stop_that_cannot_reach_a_new_turn_is_told_and_the_message_stands(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    render, reached, release = holding("m1")
    core, fake, info, stream = await opened(tmp_path, render=render)
    fake.script(Hang())
    sending = asyncio.create_task(core.send(info.session_id, message("go")))
    await reached.wait()
    await core.interrupt(info.session_id)

    async def refuse(session_id: str) -> None:
        raise AdapterError("the stop failed")

    interrupt = fake.interrupt
    monkeypatch.setattr(fake, "interrupt", refuse)
    release.set()
    turn_id = await sending  # no error: the message went
    await settle()
    (notice,) = noticed(stream.seen, "stop-failed")
    assert notice.turn_id == turn_id
    assert [e.kind for e in stream.seen].index("input.sent") < stream.seen.index(notice)
    assert of(stream.seen, "turn.ended") == []  # it runs on
    monkeypatch.setattr(fake, "interrupt", interrupt)
    await core.interrupt(info.session_id)
    assert (await stream.until("turn.ended")).data["stopped_by"] == "person"
    await core.close(info.session_id)


@scenario
async def test_one_id_is_opened_once(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, fake, info, _ = await opened(tmp_path)
    await core.close(info.session_id)
    real = fake.resume
    fails = [AdapterError("not now")]

    async def resume(*args: Any) -> SessionInfo:
        await asyncio.sleep(0)  # opening takes a while
        if fails:
            raise fails.pop()
        return await real(*args)

    monkeypatch.setattr(fake, "resume", resume)

    async def again() -> SessionInfo:
        return await core.resume(
            "fake",
            info.native_id,
            spec(tmp_path),
            secrets(),
            session_id=info.session_id,
            after_seq=0,
        )

    with pytest.raises(AdapterError):
        await again()  # and the ID is free afterwards
    results = await asyncio.gather(again(), again(), return_exceptions=True)
    assert sorted(type(result).__name__ for result in results) == [
        "SessionInfo",
        "ValueError",
    ]
    with pytest.raises(ValueError, match="open already"):
        await core.start("fake", spec(tmp_path), secrets(), session_id=info.session_id)
    await core.close(info.session_id)


@scenario
async def test_a_message_that_the_runtime_refuses_is_not_recorded_as_sent(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, fake, info, stream = await opened(tmp_path)
    fake.script(Hang())
    await core.send(info.session_id, message("go"))

    async def refuses(session_id: str, turn: PreparedTurn) -> str:
        raise AdapterError("not now")

    monkeypatch.setattr(fake, "send", refuses)
    with pytest.raises(AdapterError):
        await core.send(info.session_id, message("more", "m2"))
    await settle()
    assert [e.data["message_id"] for e in of(stream.seen, "input.sent")] == ["m1"]
    await core.close(info.session_id)


@scenario
async def test_an_attachment_needs_the_services_rendering(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, fake, info, _ = await opened(tmp_path)
    attached = UserTurn(
        message_id="m1",
        text="look",
        attachments=[
            ReferenceAttachment(
                ref=ResourceRef(uri="isd://6f1e2a40-3c5b-4d7e-8a19-0b2c4d6e8f10/")
            )
        ],
    )
    with pytest.raises(ValueError, match="renderer"):
        await core.send(info.session_id, attached)
    assert fake.sent == []


@scenario
async def test_a_change_between_turns_applies_to_the_next_and_says_so(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, _, info, stream = await opened(tmp_path)
    await core.configure(
        info.session_id,
        model="fake-large",
        policy=ExecutionPolicy(preset="read-only", network="off"),
    )
    await settle()
    assert of(stream.seen, "session.configured") == []  # no turn runs: nothing pends
    turn_id = await core.send(info.session_id, message("go"))
    applied = await stream.until("session.configured")
    assert (applied.turn_id, applied.data["status"]) == (turn_id, "applied")
    assert (applied.data["model"], applied.data["preset"]) == (
        "fake-large",
        "read-only",
    )
    assert kinds(stream.seen).index("turn.started") < kinds(stream.seen).index(
        "session.configured"
    )


@scenario
async def test_a_change_during_a_turn_pends_until_the_next_one(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, fake, info, stream = await opened(tmp_path)
    fake.script(Say("working"), Hang())
    first = await core.send(info.session_id, message("go"))
    await stream.until("message.completed")
    await core.configure(info.session_id, model="fake-large")
    await core.configure(info.session_id, reasoning_effort="high")
    await settle()
    pending = of(stream.seen, "session.configured")
    assert [e.data["status"] for e in pending] == ["pending", "pending"]
    assert pending[-1].data["model"] == "fake-large"
    assert pending[-1].data["reasoning_effort"] == "high"
    await core.interrupt(info.session_id)
    second = await core.send(info.session_id, message("next", "m2"))
    applied = await stream.until("session.configured", 3)
    assert (applied.turn_id, applied.data["status"]) == (second, "applied")
    assert second != first
    assert (applied.data["model"], applied.data["reasoning_effort"]) == (
        "fake-large",
        "high",
    )


@scenario
async def test_a_change_after_a_send_waits_for_the_turn_after_the_one_sent(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # the message is on its way and its turn not announced yet: it has its settings
    core, _, info, stream = await opened(tmp_path)
    first = await core.send(info.session_id, message("go"))
    await core.configure(info.session_id, model="fake-large")
    await stream.until("turn.ended")
    statuses = [e.data["status"] for e in of(stream.seen, "session.configured")]
    assert statuses == ["pending"]
    second = await core.send(info.session_id, message("next", "m2"))
    applied = await stream.until("session.configured", 2)
    assert (applied.turn_id, applied.data["status"]) == (second, "applied")
    assert first != second


# -- what a session runs with, now and from its next turn


def settings_of(core: Core, session_id: str) -> tuple[Any, Any]:
    held = core.settings(session_id)
    return (
        held.now.model_dump(exclude_none=True),
        None if held.next is None else held.next.model_dump(exclude_none=True),
    )


STARTED = {"preset": "ask", "network": "off"}  # what ``spec`` asks for


@scenario
async def test_a_change_between_turns_is_the_next_turns_until_that_starts(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, _, info, stream = await opened(tmp_path)
    assert settings_of(core, info.session_id) == (STARTED, None)
    await core.configure(
        info.session_id,
        model="fake-large",
        policy=ExecutionPolicy(preset="read-only", network="off"),
    )
    # only what changes: the network stays as it is
    then = {"preset": "read-only", "model": "fake-large"}
    assert settings_of(core, info.session_id) == (STARTED, then)
    await core.send(info.session_id, message("go"))
    await stream.until("turn.ended")
    now = {"preset": "read-only", "network": "off", "model": "fake-large"}
    assert settings_of(core, info.session_id) == (now, None)
    # what is chosen back before a turn starts is no change
    await core.configure(info.session_id, model="fake-small")
    await core.configure(info.session_id, model="fake-large")
    assert settings_of(core, info.session_id) == (now, None)
    # a session that has ended has no next turn: what was chosen is what it goes on with
    await core.configure(info.session_id, model="fake-small")
    await core.close(info.session_id)
    assert settings_of(core, info.session_id) == (now | {"model": "fake-small"}, None)


@scenario
async def test_a_change_during_a_turn_is_not_what_that_turn_runs_with(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, fake, info, stream = await opened(tmp_path)
    fake.script(Say("working"), Hang())
    await core.send(info.session_id, message("go"))
    await stream.until("message.completed")
    token = secrets().session_token.get_secret_value()
    # a client's word, with no secret in what is shown of it
    await core.configure(info.session_id, reasoning_effort=f"high {token}")
    now, then = settings_of(core, info.session_id)
    assert now == STARTED
    assert then["reasoning_effort"].startswith("high ")
    assert token not in then["reasoning_effort"]
    await core.interrupt(info.session_id)
    await stream.until("turn.ended")
    assert settings_of(core, info.session_id) == (now, then)  # no turn started yet
    await core.close(info.session_id)


@scenario
async def test_a_turn_that_missed_a_change_runs_without_it_when_it_says_so_late(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Its turn.started comes after the change, as Codex's may after turn/start."""
    core, fake, info, stream = await opened(tmp_path)
    gate = asyncio.Event()
    play = fake._play_turn

    async def late(*args: Any) -> None:
        await gate.wait()
        await play(*args)

    monkeypatch.setattr(fake, "_play_turn", late)
    fake.script(Say("working"), Hang())
    await core.send(info.session_id, message("go"))
    policy = ExecutionPolicy(preset="read-only", network="off")
    await core.configure(info.session_id, model="fake-large", policy=policy)
    gate.set()
    await stream.until("message.completed")
    then = {"preset": "read-only", "model": "fake-large"}
    assert settings_of(core, info.session_id) == (STARTED, then)
    await core.interrupt(info.session_id)
    await stream.until("turn.ended")
    await core.close(info.session_id)


def a_row(**given: Any) -> ListedSession:
    at = datetime(2026, 1, 1, tzinfo=UTC)
    made: dict[str, Any] = {"session_id": "session-1", "native_id": "native-1"}
    made |= {"run_id": "run-1", "provider": "fake", "state": "closed", "policy": {}}
    return ListedSession(created_at=at, updated_at=at, **{**made, **given})


@scenario
async def test_what_a_turn_runs_with_is_the_change_and_then_the_adapters_word(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # an adapter that says nothing of the turn, and one that names another model
    for said in ({}, {"model": "fake-large-1"}):
        core, fake, info, stream = await opened(tmp_path)

        def emit(
            s: Any, kind: Any, real: Any = fake._emit, said: Any = said, **given: Any
        ) -> None:
            if kind == "turn.started":
                given["data"] = said
            real(s, kind, **given)

        monkeypatch.setattr(fake, "_emit", emit)
        await core.configure(info.session_id, model="fake-large")
        await core.send(info.session_id, message("go"))
        await stream.until("turn.ended")
        ran = {**STARTED, "model": said.get("model", "fake-large")}
        assert settings_of(core, info.session_id) == (ran, None)
        await core.close(info.session_id)


@scenario
async def test_a_session_that_was_open_here_still_says_what_it_ran_with(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core = Core({"fake": FakeAdapter()})
    asked = spec(tmp_path).model_copy(update={"reasoning_effort": "high"})
    info = await core.start("fake", asked, secrets(), run_id="run-1")
    await core.close(info.session_id)
    # the list has no effort, and says less than the core knows
    row = a_row(session_id=info.session_id, native_id=info.native_id)
    await core.open_record(row, spec(tmp_path), gone=False)
    ran = {**STARTED, "reasoning_effort": "high"}
    assert settings_of(core, info.session_id) == (ran, None)


@scenario
async def test_a_value_in_the_list_that_is_none_of_studios_is_left_out(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core = Core({"fake": FakeAdapter()})
    policy = {"preset": "everything", "network": "on"}
    row = a_row(model="fake-large", policy=policy)
    await core.open_record(row, spec(tmp_path), gone=False)
    ran = {"network": "on", "model": "fake-large"}
    assert settings_of(core, "session-1") == (ran, None)


# -- where the past ends


async def past(core: Core, info: SessionInfo, upto: int) -> list[BridgeEvent]:
    """What a new stream gives until it has reached ``upto``."""
    given = core.events(info.session_id)
    events: list[BridgeEvent] = []
    async with asyncio.timeout(5):
        while not events or events[-1].seq < upto:
            events.append(await anext(given))
    await given.aclose()
    return events


@scenario
async def test_the_past_of_a_turn_that_is_writing_ends_with_its_last_piece(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, fake, info, stream = await opened(tmp_path)
    fake.script(Say("one two three", finish=False), Hang())
    await core.send(info.session_id, message("go"))
    piece = await stream.until("message.delta", 3)
    told = core.told_seq(info.session_id)
    assert told == piece.seq
    assert (await past(core, info, told))[-1].seq == told
    # the message ends, and its pieces are not told again: its end is, numbered higher
    ended = {"turn_id": piece.turn_id, "item_id": piece.item_id}
    emit(core, fake, info, "message.completed", data={"text": "all"}, **ended)
    await stream.until("message.completed")
    later = await past(core, info, told)
    assert later[-1].seq > told and "message.delta" not in kinds(later)
    await core.close(info.session_id)


@scenario
async def test_an_event_that_waits_for_the_disk_is_not_counted_as_past(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, _, info, stream = await opened(tmp_path)
    log = core._sessions[info.session_id].log
    written: asyncio.Future[None] = asyncio.get_running_loop().create_future()
    keep = log.append

    def append(event: BridgeEvent) -> Any:
        keep(event)
        return written if event.kind == "turn.ended" else None

    monkeypatch.setattr(log, "append", append)
    await core.send(info.session_id, message("go"))
    await stream.until("message.completed")
    await settle()
    told = core.told_seq(info.session_id)
    assert core._sessions[info.session_id].seq > told  # numbered, and not yet told
    assert (await past(core, info, told))[-1].seq == told
    written.set_result(None)
    assert (await stream.until("turn.ended")).seq > told
    await core.close(info.session_id)


@scenario
async def test_pieces_behind_an_event_that_waits_for_the_disk_are_not_past(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, fake, info, stream = await opened(tmp_path)
    s = core._sessions[info.session_id]
    written: asyncio.Future[None] = asyncio.get_running_loop().create_future()
    waits: list[int] = []
    keep = s.log.append

    def append(event: BridgeEvent) -> Any:
        keep(event)
        if event.kind == "message.completed" and not waits:
            waits.append(event.seq)  # the first message's end waits
            return written
        return None

    def behind() -> bool:
        pieces = [p.seq for item in s.items.values() for p in item.pieces]
        return bool(waits) and any(seq > waits[0] for seq in pieces)

    monkeypatch.setattr(s.log, "append", append)
    fake.script(Say("first"), Say("two three", finish=False), Hang())
    await core.send(info.session_id, message("go"))
    async with asyncio.timeout(5):
        while not behind():  # the next message's pieces wait behind it
            await asyncio.sleep(0.001)
    told = core.told_seq(info.session_id)
    assert told < waits[0]
    assert (await past(core, info, told))[-1].seq == told
    written.set_result(None)
    await core.interrupt(info.session_id)
    await stream.until("turn.ended")
    await core.close(info.session_id)


@scenario
async def test_a_record_with_no_event_has_no_past(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core = Core({"fake": FakeAdapter()})
    await core.open_record(a_row(), spec(tmp_path), gone=False)
    assert core.told_seq("session-1") == 0


# -- an item that never completed (ADR 0007, point 2)

UNFINISHED = (
    Say("half a message", finish=False),
    Think("because of this", finish=False),
    UseTool("search", ("one ", "two"), finish=False),
)
# only the end of the runtime's process ends this one
GOES_ON = StartCommand("tail -f log", "a line\nanother\n")


def a_command(
    core: Core,
    fake: FakeAdapter,
    info: SessionInfo,
    turn_id: str,
    *output: str,
    typed: str | None = None,
) -> str:
    """A command that the runtime reports and that no stop of the fake's ends."""
    where: dict[str, Any] = {"turn_id": turn_id, "item_id": "command-1"}
    emit(core, fake, info, "command.started", data={"command": "make"}, **where)
    for piece in output:
        emit(core, fake, info, "command.output", data={"text": piece}, **where)
    if typed is not None:
        data = {"text": typed, "terminal": True}
        emit(core, fake, info, "command.output", data=data, **where)
    return str(where["item_id"])


@pytest.mark.parametrize("how", ["stopped", "failed"])
def test_what_did_not_complete_is_recorded_before_the_turn_ends(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, how: str
) -> None:
    async def run() -> None:
        core, fake, info, stream = await opened(tmp_path)
        last = Hang() if how == "stopped" else Fail("it broke")
        fake.script(*UNFINISHED, last)
        turn_id = await core.send(info.session_id, message("go"))
        assert turn_id is not None
        a_command(core, fake, info, turn_id, "a line\n", "another\n")
        await stream.until("tool.updated", 2)
        if how == "stopped":
            await core.interrupt(info.session_id)
        await stream.until("turn.ended")
        stored = Listening(core.events(info.session_id))
        await settle()
        await core.close(info.session_id)
        await stored.task

        seen = stream.seen
        end = kinds(seen).index("turn.ended")
        partial = {
            e.kind: e for e in seen[:end] if e.data.get("partial") and e.raw == []
        }
        assert {e.turn_id for e in partial.values()} == {turn_id}
        assert partial["message.completed"].data["text"] == "half a message"
        assert partial["reasoning.completed"].data["summary"] == ["because of this"]
        assert partial["tool.ended"].data == {
            "tool": "search",
            "output": "one two",
            "partial": True,
        }
        notice = partial["notice"]
        assert (notice.data["code"], notice.data["output"]) == (
            "command-output",
            "a line\nanother\n",
        )
        assert of(seen, "command.ended") == []  # the command has not ended
        # they are stored: a window that opens later has them
        assert set(partial) <= set(kinds(stored.seen))
        # and the close does not record the same again
        assert len(noticed(seen, "command-output")) == 1
        assert len(of(seen, "message.completed")) == 1

    asyncio.run(run())


@scenario
async def test_a_command_that_goes_on_is_recorded_again_at_the_close_if_it_said_more(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, fake, info, stream = await opened(tmp_path)
    fake.script(Hang())
    turn_id = await core.send(info.session_id, message("go"))
    assert turn_id is not None
    await stream.until("turn.started")
    item_id = a_command(core, fake, info, turn_id, "start\n")
    await core.interrupt(info.session_id)
    await stream.until("turn.ended")
    fake.script(Say("next turn"))
    await core.send(info.session_id, message("on", "m2"))  # the command stays
    await stream.until("turn.ended", 2)
    emit(
        core,
        fake,
        info,
        "command.output",
        turn_id=turn_id,
        item_id=item_id,
        data={"text": "more\n"},
    )
    await settle()
    await core.close(info.session_id)
    await stream.task
    notices = noticed(stream.seen, "command-output")
    assert [n.data["output"] for n in notices] == ["start\n", "start\nmore\n"]
    assert {n.item_id for n in notices} == {item_id}
    assert stream.seen[-1].data == {"state": "closed"}  # recorded before the end


@scenario
async def test_a_command_that_ends_without_output_gets_what_arrived(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, fake, info, stream = await opened(tmp_path)
    fake.script(RunCommand("ls", "a\nb\n"), RunCommand("true"))
    await core.send(info.session_id, message("go"))
    await stream.until("turn.ended")
    first, second = of(stream.seen, "command.ended")
    assert first.data == {"status": "completed", "exit_code": 0, "output": "a\nb\n"}
    assert second.data == {"status": "completed", "exit_code": 0}
    # ended by Studio: what it printed is all it got to print
    fake.script(StartCommand("make", "partly\n"), Hang())
    await core.send(info.session_id, message("go", "m2"))
    await stream.until("command.output", 3)
    item_id = of(stream.seen, "command.started")[-1].item_id
    emit(
        core,
        fake,
        info,
        "command.ended",
        item_id=item_id,
        data={"status": "stopped", "ended_by": "studio"},
    )
    stopped = await stream.until("command.ended", 3)
    assert stopped.data["output"] == "partly\n" and stopped.data["partial"] is True
    await core.close(info.session_id)


@scenario
async def test_a_call_that_said_nothing_is_recorded_once(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, fake, info, stream = await opened(tmp_path)
    fake.script(UseTool("wait", finish=False), Hang())
    turn_id = await core.send(info.session_id, message("go"))
    assert turn_id is not None
    await stream.until("tool.started")
    a_command(core, fake, info, turn_id)
    await core.interrupt(info.session_id)
    await stream.until("turn.ended")
    await core.close(info.session_id)
    await stream.task
    assert [e.data for e in of(stream.seen, "tool.ended")] == [
        {"tool": "wait", "partial": True}
    ]
    # a command that printed nothing is not recorded
    assert noticed(stream.seen, "command-output") == []


@scenario
async def test_a_piece_that_comes_late_is_recorded_before_it_is_let_go(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, fake, info, stream = await opened(tmp_path)
    fake.script(Say("half", finish=False))
    turn_id = await core.send(info.session_id, message("go"))
    await stream.until("turn.ended")
    item_id = of(stream.seen, "message.delta")[0].item_id
    emit(
        core,
        fake,
        info,
        "message.delta",
        turn_id=turn_id,
        item_id=item_id,
        data={"text": " late"},
    )
    await settle()
    await core.send(info.session_id, message("on", "m2"))
    await stream.until("turn.ended", 2)
    assert [e.data["text"] for e in of(stream.seen, "message.completed")][:2] == [
        "half",
        "half late",
    ]
    await core.close(info.session_id)


@scenario
async def test_a_reader_that_is_cancelled_reports_no_failure(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, _, info, stream = await opened(tmp_path)
    await settle()
    reader = core._sessions[info.session_id].reader
    assert reader is not None
    reader.cancel()
    await stream.task
    assert of(stream.seen, "error") == []


@scenario
async def test_what_was_typed_into_a_command_is_not_its_output(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, fake, info, stream = await opened(tmp_path)
    fake.script(Hang())
    turn_id = await core.send(info.session_id, message("go"))
    assert turn_id is not None
    await stream.until("turn.started")
    a_command(core, fake, info, turn_id, ">>> ", typed="secret plan\n")
    await core.interrupt(info.session_id)
    await stream.until("turn.ended")
    assert noticed(stream.seen, "command-output")[0].data["output"] == ">>> "
    await core.close(info.session_id)


@scenario
async def test_a_completion_that_comes_later_follows_what_was_recorded(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, fake, info, stream = await opened(tmp_path)
    fake.script(Say("half of it", finish=False))
    turn_id = await core.send(info.session_id, message("go"))
    await stream.until("turn.ended")
    item_id = of(stream.seen, "message.delta")[0].item_id
    emit(
        core,
        fake,
        info,
        "message.completed",
        turn_id=turn_id,
        item_id=item_id,
        data={"text": "half of it, and the rest"},
    )
    await settle()
    await core.close(info.session_id)
    await stream.task
    done = of(stream.seen, "message.completed")
    assert [e.data.get("partial", False) for e in done] == [True, False]


@scenario
async def test_a_piece_that_comes_after_the_turn_is_recorded_with_the_rest(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, fake, info, stream = await opened(tmp_path)
    fake.script(Say("half", finish=False))
    turn_id = await core.send(info.session_id, message("go"))
    await stream.until("turn.ended")
    item_id = of(stream.seen, "message.delta")[0].item_id
    emit(
        core,
        fake,
        info,
        "message.delta",
        turn_id=turn_id,
        item_id=item_id,
        data={"text": " and more"},
    )
    await settle()
    await core.close(info.session_id)
    await stream.task
    # not "and more" alone, which would replace the fuller record with less
    assert [e.data["text"] for e in of(stream.seen, "message.completed")] == [
        "half",
        "half and more",
    ]


@scenario
async def test_what_was_recorded_is_let_go_at_the_next_turn(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, fake, info, stream = await opened(tmp_path)
    fake.script(Say("half", finish=False), Hang())
    await core.send(info.session_id, message("go"))
    await stream.until("message.delta")
    await core.interrupt(info.session_id)
    await stream.until("turn.ended")
    assert core._sessions[info.session_id].items
    await core.send(info.session_id, message("again", "m2"))
    await stream.until("turn.ended", 2)
    assert core._sessions[info.session_id].items == {}
    back = Listening(core.events(info.session_id))
    await settle()
    assert "message.delta" not in kinds(back.seen)


@scenario
async def test_the_cap_keeps_the_start_and_the_end_and_counts_the_rest(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, fake, info, stream = await opened(tmp_path, item_cap=40)
    text = "".join(f"<{n:02d}>" for n in range(50))  # 200 characters
    lines = "".join(f"<{n:02d}>\n" for n in range(40))
    fake.script(RunCommand("yes", lines))
    await core.send(info.session_id, message("go"))
    await stream.until("turn.ended")
    data = of(stream.seen, "command.ended")[0].data
    assert len(data["output"]) == 40
    assert data["left_out"] == len(lines) - 40
    assert data["left_out_at"] == 10
    assert data["output"] == lines[:10] + lines[-30:]
    assert data["partial"] is True

    # one piece larger than the cap
    fake.script(Say(text, finish=False))
    await core.send(info.session_id, message("go", "m2"))
    await stream.until("turn.ended", 2)
    data = of(stream.seen, "message.completed")[-1].data
    assert data["text"] == text[:10] + text[-30:]
    assert (data["left_out"], data["left_out_at"]) == (160, 10)

    # a text within the cap says nothing of it
    fake.script(Say("short", finish=False))
    await core.send(info.session_id, message("go", "m3"))
    await stream.until("turn.ended", 3)
    assert of(stream.seen, "message.completed")[-1].data == {
        "text": "short",
        "partial": True,
    }

    # reasoning has two texts, half the cap each, and says for each where it lost some
    for turn, summary, content in ((4, 30, 50), (5, 8, 50)):
        fake.script(Hang())
        await core.send(info.session_id, message("think", f"m{turn}"))
        turn_id = (await stream.until("turn.started", turn)).turn_id
        for part, size in (("summary", summary), ("content", content)):
            data = {"text": "a" * size, "part": part, "index": 0}
            emit(
                core,
                fake,
                info,
                "reasoning.delta",
                turn_id=turn_id,
                item_id=f"r{turn}",
                data=data,
            )
        await core.interrupt(info.session_id)
        await stream.until("turn.ended", turn)
    both, one = (e.data for e in of(stream.seen, "reasoning.completed"))
    assert (both["left_out"], both.get("left_out_at")) == (40, None)
    assert (both["summary_left_out_at"], both["content_left_out_at"]) == (5, 5)
    assert (one["left_out"], one["content_left_out_at"]) == (30, 5)
    assert "summary_left_out_at" not in one and one["summary"] == ["a" * 8]


# -- coming back (Last-Event-ID)


def reduce(events: Sequence[BridgeEvent], state: dict[str, Any]) -> dict[str, Any]:
    """What a panel would show: each item's text, each request, each turn."""
    for e in events:
        data = e.data
        item = state.setdefault("items", {}).setdefault(e.item_id, {"text": ""})
        if e.kind in DELTA_KINDS:
            item["text"] += data["text"]
        elif e.kind == "message.completed":
            item.update(text=data["text"], done=data.get("partial", False))
        elif e.kind == "reasoning.completed":
            item.update(text="".join(data["summary"]), done=data.get("partial", False))
        elif e.kind == "tool.ended":
            # what a tool said while it ran is progress: its end takes its place
            item["text"] = data.get("output") or ""
            item["done"] = data.get("partial", False)
        elif e.kind == "command.ended":
            if data.get("output") is not None:
                item["text"] = data["output"]
            item["done"] = data["status"]
        elif e.kind == "approval.requested":
            state.setdefault("requests", {})[data["approval_id"]] = "waiting"
        elif e.kind == "approval.resolved":
            state.setdefault("requests", {})[data["approval_id"]] = data["reason"]
        elif e.kind in ("turn.started", "turn.ended"):
            state.setdefault("turns", {})[e.turn_id] = e.kind
        elif not (e.kind == "notice" and data["code"] == "command-output"):
            state.setdefault("other", []).append(e.seq)
    return state


def shown(state: dict[str, Any]) -> dict[str, Any]:
    return {
        **state,
        "items": {k: v for k, v in state.get("items", {}).items() if v != {"text": ""}},
    }


@scenario
async def test_a_window_that_comes_back_at_any_event_ends_where_the_others_do(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # what a window that subscribed at that moment would get, for every Last-Event-ID:
    # after each event of the adapter's has been taken, and so in the middle of items
    taken: list[tuple[int, dict[int, list[BridgeEvent]]]] = []
    take = core_module._Session.take

    def taking(self: Any, event: BridgeEvent) -> None:
        take(self, event)
        taken.append((self.seq, {n: self.replay(n) for n in range(self.seq + 1)}))

    monkeypatch.setattr(core_module._Session, "take", taking)
    core, fake, info, stream = await opened(tmp_path)
    fake.script(
        Say("first of all"),
        Think("hm yes"),
        RunCommand("ls", "a\nb\n"),
        Ask("command", "Run it?"),
        UseTool("search", ("x ", "y"), result="found"),
        Say("done now"),
    )
    await core.send(info.session_id, message("go"))
    request = (await stream.until("approval.requested")).data
    await core.reply(
        info.session_id,
        ApprovalReply(approval_id=request["approval_id"], option="allow-once"),
        actor=PERSON,
    )
    await stream.until("turn.ended")
    fake.script(*UNFINISHED, GOES_ON, Hang())
    await core.send(info.session_id, message("more", "m2"))
    await stream.until("command.output", 4)
    await core.interrupt(info.session_id)
    await stream.until("turn.ended", 2)
    await settle()

    full = list(stream.seen)
    want = shown(reduce(full, {}))
    assert [e.seq for e in full] == list(range(1, len(full) + 1))
    assert len(taken) > 40 and len(full) > 40
    for published, at_that_moment in taken:
        for n, replay in at_that_moment.items():
            seqs = [e.seq for e in replay]
            assert seqs == sorted(set(seqs)) and all(s > n for s in seqs), (n, seqs)
            for e in replay:
                check_event(e)
            state = reduce(full[:n], {})
            reduce(replay, state)
            reduce(full[published:], state)  # the live stream after it
            assert shown(state) == want, f"came back after {n} at {published}"
    await core.close(info.session_id)


@scenario
async def test_the_replay_in_the_middle_of_a_message_brings_its_pieces(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, fake, info, stream = await opened(tmp_path)
    fake.script(Say("one two three", finish=False), Hang())
    await core.send(info.session_id, message("go"))
    await stream.until("message.delta", 3)
    first = of(stream.seen, "message.delta")[0].seq

    back = Listening(core.events(info.session_id, after=first))
    await settle()
    assert [e.data["text"] for e in of(back.seen, "message.delta")] == [
        "two ",
        "three",
    ]
    assert back.seen == [e for e in stream.seen if e.seq > first]
    await core.close(info.session_id)


@scenario
async def test_past_the_cap_the_replay_says_that_something_is_missing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, fake, info, stream = await opened(tmp_path, item_cap=10)
    fake.script(Say("aaaa bbbb cccc dddd", finish=False), Hang())
    await core.send(info.session_id, message("go"))
    await stream.until("message.delta", 4)

    back = Listening(core.events(info.session_id))
    await settle()
    (notice,) = noticed(back.seen, "events-left-out")
    assert [e.data["text"] for e in of(back.seen, "message.delta")] == [
        "cccc ",
        "dddd",
    ]
    seqs = [e.seq for e in back.seen]
    assert seqs == sorted(set(seqs))  # its number is a dropped piece's: nobody else's
    # a window that had everything up to there is told nothing
    later = Listening(core.events(info.session_id, after=notice.seq))
    await settle()
    assert noticed(later.seen, "events-left-out") == []
    await core.close(info.session_id)


@scenario
async def test_only_so_many_pieces_are_held_as_events(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(core_module, "MAX_PIECES", 3)
    core, fake, info, stream = await opened(tmp_path)
    fake.script(Say("a b c d e", finish=False), Hang())
    await core.send(info.session_id, message("go"))
    await stream.until("message.delta", 5)
    back = Listening(core.events(info.session_id))
    await settle()
    assert [e.data["text"] for e in of(back.seen, "message.delta")] == [
        "c ",
        "d ",
        "e",
    ]
    assert len(noticed(back.seen, "events-left-out")) == 1
    await core.interrupt(info.session_id)
    done = await stream.until("message.completed")
    assert done.data["text"] == "a b c d e"  # the record holds characters, not pieces
    await core.close(info.session_id)


@scenario
async def test_a_listener_that_falls_behind_is_let_go_and_comes_back(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(core_module, "MAX_BEHIND", 5)
    core, fake, info, stream = await opened(tmp_path)
    slow = core.events(info.session_id)  # and reads nothing
    fake.script(Say(" ".join(f"w{n}" for n in range(30))))
    await core.send(info.session_id, message("go"))
    await stream.until("turn.ended")

    got = [e async for e in slow]  # what waited, and then the end
    assert 0 < len(got) < len(stream.seen)
    assert got == stream.seen[: len(got)]
    back = Listening(core.events(info.session_id, after=got[-1].seq))
    await settle()
    assert reduce(got + back.seen, {})["items"] == reduce(stream.seen, {})["items"]
    assert len(core._sessions[info.session_id].listeners) == 2  # not the slow one


# -- endings


@scenario
async def test_a_closed_session_takes_nothing_more(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, _, info, _ = await opened(tmp_path)
    await core.close(info.session_id)
    await core.close(info.session_id)  # again is nothing
    for doing in (
        core.send(info.session_id, message("go")),
        core.interrupt(info.session_id),
        core.configure(info.session_id, model="fake-large"),
    ):
        with pytest.raises(UnknownSessionError):
            await doing
    with pytest.raises(UnknownSessionError):
        core.events("agent-nobody")
    with pytest.raises(UnknownSessionError):
        await core.start("other", spec(tmp_path), secrets())


@scenario
async def test_a_close_that_fails_can_be_tried_again(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, fake, info, stream = await opened(tmp_path)
    close = fake.close

    async def refusing(session_id: str) -> None:
        raise AdapterError("the process would not end")

    monkeypatch.setattr(fake, "close", refusing)
    with pytest.raises(AdapterError):
        await core.close(info.session_id)
    await core.send(info.session_id, message("still here"))
    await stream.until("turn.ended")
    monkeypatch.setattr(fake, "close", close)
    await core.close(info.session_id)
    await stream.task
    assert stream.seen[-1].data == {"state": "closed"}


@scenario
async def test_a_stream_that_ends_by_itself_is_a_failed_session(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, fake, info, stream = await opened(tmp_path)
    fake.script(Say("half", finish=False), Hang())
    await core.send(info.session_id, message("go"))
    await stream.until("message.delta")
    for queue in fake._sessions[native(core, info)].subscribers:
        queue.put_nowait(None)
    await stream.task

    assert kinds(stream.seen)[-4:] == [
        "error",
        "session.state",
        "message.completed",
        "turn.ended",
    ]
    partial, ended = stream.seen[-2:]
    assert partial.data["partial"] is True
    assert ended.turn_id == partial.turn_id
    assert ended.data == {"status": "interrupted"}
    assert core.info(info.session_id).state == "failed"
    with pytest.raises(UnknownSessionError):
        await core.send(info.session_id, message("on", "m2"))
    await core.close(info.session_id)  # the adapter still has it: closed there too
    assert native(core, info) not in fake._sessions


# -- over the Codex adapter


@scenario
async def test_a_message_held_over_codex_is_sent_after_the_turn(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake = FakeCodex(tmp_path)
    core = Core({"codex": fake.adapter})
    info = await core.start("codex", spec(tmp_path), secrets())
    try:
        stream = Listening(core.events(info.session_id))
        fake.play({"ask": "command"}, {"say": "done"})
        fake.play({"say": "and again"})
        await core.send(info.session_id, message("go"))
        request = (await stream.until("approval.requested")).data
        later = message("then this", "m2")
        assert await core.send(info.session_id, later, after_turn=True) is None
        reply = ApprovalReply(approval_id=request["approval_id"], option="allow-once")
        await core.reply(info.session_id, reply, actor=PERSON)
        await stream.until("turn.ended", 2)
        sent = [
            (e.data["message_id"], e.data["how"]) for e in of(stream.seen, "input.sent")
        ]
        assert sent == [("m1", "new-turn"), ("m2", "new-turn")]
        assert not of(stream.seen, "input.withdrawn")
        await core.close(info.session_id)
    finally:
        cleanup(fake)


@scenario
async def test_a_stop_over_codex_gives_the_held_message_back(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake = FakeCodex(tmp_path)
    core = Core({"codex": fake.adapter})
    info = await core.start("codex", spec(tmp_path), secrets())
    try:
        stream = Listening(core.events(info.session_id))
        fake.play({"ask": "command"}, {"say": "done"})
        await core.send(info.session_id, message("go"))
        asked = (await stream.until("approval.requested")).data["approval_id"]
        later = message("then this", "m2")
        assert await core.send(info.session_id, later, after_turn=True) is None
        await core.interrupt(info.session_id)
        back = await stream.until("input.withdrawn")
        assert back.data["reason"] == "turn-interrupted"
        await stream.until("turn.ended")
        await settle()
        assert len(of(stream.seen, "input.sent")) == 1
        assert core.request(info.session_id, asked).state == "ended"
        assert core.requests(info.session_id) == []
        await core.close(info.session_id)
    finally:
        cleanup(fake)


@scenario
async def test_a_codex_turn_comes_through_the_core(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake = FakeCodex(tmp_path)
    core = Core({"codex": fake.adapter})
    info = await core.start("codex", spec(tmp_path), secrets())
    try:
        stream = Listening(core.events(info.session_id))
        fake.play({"say": "hello"}, {"ask": "command"}, {"say": "done"})
        turn_id = await core.send(info.session_id, message("go"))
        request = (await stream.until("approval.requested")).data
        assert request["session_id"] == info.session_id
        await core.reply(
            info.session_id,
            ApprovalReply(approval_id=request["approval_id"], option="allow-once"),
            actor=PERSON,
        )
        ended = await stream.until("turn.ended")
        assert (ended.turn_id, ended.data["status"]) == (turn_id, "completed")
        assert (await stream.until("input.sent")).data["how"] == "new-turn"
        resolved = await stream.until("approval.resolved")
        assert (resolved.data["source"], resolved.data["reason"]) == (
            "person",
            "answered",
        )
        await core.close(info.session_id)
        await stream.task
        seen = stream.seen
        assert [e.seq for e in seen] == list(range(1, len(seen) + 1))
        assert {e.session_id for e in seen} == {info.session_id}
        assert [e.data["text"] for e in of(seen, "message.completed")] == [
            "hello",
            "done",
        ]
    finally:
        await core.close(info.session_id)
        cleanup(fake)
