"""The requests of a session and the answers to them (ADR 0002, section 8).

Over the fake adapter and a stand-in for the workspace service.
"""

import asyncio
import uuid
from collections.abc import Awaitable
from pathlib import Path
from typing import Any

import pytest
from agent_bridge_contract import secrets, spec
from agent_bridge_process_support import scenario as parametrized
from test_agent_bridge_core import (
    PERSON,
    Listening,
    emit,
    message,
    native,
    noticed,
    of,
    opened,
    scenario,
    settle,
)

from isd_agent_bridge import (
    AdapterError,
    ApprovalReply,
    ApprovalRequest,
    UnknownSessionError,
)
from isd_agent_bridge import core as core_module
from isd_agent_bridge.core import Core, MemoryLog
from isd_agent_bridge.errors import ApprovalRefusedError, UnknownApprovalError
from isd_agent_bridge.fake import Ask, FakeAdapter, Hang, Say
from isd_agent_bridge.interface import ApprovalOption
from isd_studio.policy.model import SessionRecord, Snapshot
from isd_studio.session_tokens import TokenService
from isd_workspace_protocol import Actor, ResourceRef


class Workspace:
    """The workspace service's handling of its own requests."""

    def __init__(self) -> None:
        self.answered: list[ApprovalReply] = []
        self.expired: list[str] = []
        self.refuses = False

    async def answer(self, reply: ApprovalReply) -> None:
        if self.refuses:
            raise AdapterError("the project cannot be written")
        self.answered.append(reply)

    async def expire(self, approval_id: str) -> None:
        self.expired.append(approval_id)

    def mark(self) -> int:
        return 1

    def stopped(self, session_id: str, since: int) -> None:
        pass


def asked(approval_id: str = "command-1") -> ApprovalRequest:
    return ApprovalRequest(
        approval_id=approval_id,
        session_id="",
        turn_id=None,
        item_id=None,
        kind="workspace",
        title="Replace Figure-2",
        detail={"reason": "it was made by someone else"},
        options=[
            ApprovalOption(id="allow-once", label="Allow once"),
            ApprovalOption(id="deny", label="Deny"),
        ],
        raw={},
    )


def answer(approval_id: str, option: str = "allow-once") -> ApprovalReply:
    return ApprovalReply(approval_id=approval_id, option=option)


async def waiting(
    tmp_path: Path, **options: Any
) -> tuple[Core, FakeAdapter, str, Listening, str, Workspace]:
    """A session whose turn waits for the person to allow a command."""
    workspace = Workspace()
    core, fake, info, stream = await opened(tmp_path, workspace=workspace, **options)
    fake.script(Ask("command", "Run it?", {"command": "ls"}), Say("done"))
    await core.send(info.session_id, message("go"))
    request = (await stream.until("approval.requested")).data
    return core, fake, info.session_id, stream, request["approval_id"], workspace


def held(monkeypatch: pytest.MonkeyPatch, fake: FakeAdapter, name: str) -> Any:
    """``fake``'s method ``name``, which waits to be let go before it does anything."""
    real = getattr(fake, name)
    reached, release = asyncio.Event(), asyncio.Event()

    async def slow(*args: Any) -> Any:
        reached.set()
        await release.wait()
        return await real(*args)

    monkeypatch.setattr(fake, name, slow)
    return reached, release


# -- one stream, one way to answer


@scenario
async def test_both_kinds_are_in_one_stream_and_answered_one_way(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, fake, session, stream, runtime, workspace = await waiting(tmp_path)
    core.ask_workspace(session, asked())
    await settle()
    both = [e.data["kind"] for e in of(stream.seen, "approval.requested")]
    assert both == ["command", "workspace"]
    turn_id = of(stream.seen, "approval.requested")[1].turn_id
    assert turn_id == of(stream.seen, "approval.requested")[0].turn_id
    assert [r.state for r in core.requests(session)] == ["waiting", "waiting"]

    record = await core.reply(session, answer("command-1", "deny"), actor=PERSON)
    assert (record.state, record.option) == ("ended", "deny")
    assert workspace.answered == [answer("command-1", "deny")]
    assert not fake.replies  # never an adapter's

    await core.reply(session, answer(runtime), actor=PERSON)
    await stream.until("turn.ended")
    assert fake.replies == [answer(runtime)]
    resolved = [e.data for e in of(stream.seen, "approval.resolved")]
    assert [(d["approval_id"], d["source"], d["option"]) for d in resolved] == [
        ("command-1", "person", "deny"),
        (runtime, "person", "allow-once"),
    ]
    assert core.requests(session) == []
    await core.close(session)
    assert not workspace.expired


# -- an answer counts once


@scenario
async def test_a_second_answer_is_refused_and_changes_nothing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, fake, session, stream, runtime, workspace = await waiting(tmp_path)
    core.ask_workspace(session, asked())
    await core.reply(session, answer("command-1"), actor=PERSON)
    await core.reply(session, answer(runtime), actor=PERSON)
    await stream.until("turn.ended")
    await settle()
    before = len(stream.seen)
    for approval_id in (runtime, "command-1"):
        for option in ("allow-once", "deny"):
            with pytest.raises(ApprovalRefusedError, match="answered already") as no:
                await core.reply(session, answer(approval_id, option), actor=PERSON)
            assert no.value.record is not None
            assert (no.value.record.state, no.value.record.option) == (
                "ended",
                "allow-once",
            )
    await settle()
    assert len(stream.seen) == before
    assert (len(fake.replies), len(workspace.answered)) == (1, 1)
    await core.close(session)


@scenario
async def test_an_answer_while_one_is_on_its_way_is_refused(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, fake, session, stream, runtime, _ = await waiting(tmp_path)
    reached, release = held(monkeypatch, fake, "reply")
    first = asyncio.create_task(core.reply(session, answer(runtime), actor=PERSON))
    await reached.wait()
    assert core.request(session, runtime).state == "sending"
    with pytest.raises(ApprovalRefusedError, match="on its way"):
        await core.reply(session, answer(runtime, "deny"), actor=PERSON)
    release.set()
    await first
    await stream.until("turn.ended")
    assert core.request(session, runtime).state == "ended"
    assert fake.replies == [answer(runtime)]
    await core.close(session)


@scenario
async def test_an_answer_that_fits_no_request_changes_nothing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, fake, session, _stream, runtime, _ = await waiting(tmp_path)
    with pytest.raises(UnknownApprovalError):
        await core.reply(session, answer("no-such"), actor=PERSON)
    with pytest.raises(AdapterError, match="does not offer"):
        await core.reply(session, answer(runtime, "codex.always"), actor=PERSON)
    assert core.request(session, runtime).state == "waiting"
    assert not fake.replies
    await core.close(session)


@scenario
async def test_an_answer_that_could_not_be_given_leaves_the_request_waiting(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, _fake, session, _stream, _runtime, workspace = await waiting(tmp_path)
    core.ask_workspace(session, asked())
    workspace.refuses = True
    with pytest.raises(AdapterError, match="cannot be written"):
        await core.reply(session, answer("command-1"), actor=PERSON)
    assert core.request(session, "command-1").state == "waiting"
    await settle()
    (told,) = noticed(_stream.seen, "approval-not-given")
    assert told.data["approval_id"] == "command-1"
    workspace.refuses = False
    await core.reply(session, answer("command-1"), actor=PERSON)
    assert len(workspace.answered) == 1
    await core.close(session)


def a_call_that_fails(
    monkeypatch: pytest.MonkeyPatch, fake: FakeAdapter, name: str = "reply"
) -> tuple[asyncio.Event, asyncio.Event]:
    """``fake``'s method ``name`` fails the next time, and says so only once it is let
    go."""
    real = getattr(fake, name)
    reached, release = asyncio.Event(), asyncio.Event()

    async def fails(*args: Any) -> None:
        monkeypatch.setattr(fake, name, real)
        reached.set()
        await release.wait()
        raise AdapterError("the pipe is closed")

    monkeypatch.setattr(fake, name, fails)
    return reached, release


@scenario
async def test_an_answer_that_did_not_arrive_is_told_to_everyone(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Only whoever answered gets the error: every other window has heard of the
    answer and nothing after it."""
    core, fake, session, stream, runtime, _workspace = await waiting(tmp_path)
    _reached, release = a_call_that_fails(monkeypatch, fake)
    release.set()
    with pytest.raises(AdapterError, match="pipe"):
        await core.reply(session, answer(runtime), actor=PERSON)
    await settle()
    (sent,) = of(stream.seen, "approval.answered")
    (told,) = noticed(stream.seen, "approval-not-given")
    assert told.data["approval_id"] == runtime
    assert told.data["message"].startswith("Your answer did not reach")
    assert told.turn_id == of(stream.seen, "approval.requested")[0].turn_id
    assert sent.seq < told.seq
    assert core.request(session, runtime).state == "waiting"

    await core.reply(session, answer(runtime), actor=PERSON)
    await stream.until("turn.ended")
    assert len(noticed(stream.seen, "approval-not-given")) == 1
    await core.close(session)


@pytest.mark.parametrize("meanwhile", ["the-runtime-takes-it-back", "a-close"])
@parametrized
async def test_an_answer_that_fails_for_a_request_that_is_over_says_no_more(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, meanwhile: str
) -> None:
    core, fake, session, stream, runtime, _workspace = await waiting(tmp_path)
    reached, release = a_call_that_fails(monkeypatch, fake)
    answering = asyncio.ensure_future(
        core.reply(session, answer(runtime), actor=PERSON)
    )
    await reached.wait()
    closing = None
    if meanwhile == "a-close":  # which has not voided anything yet
        _there, closed = held(monkeypatch, fake, "close")
        closing = asyncio.ensure_future(core.close(session))
        await settle()
    else:
        taken_back = {"approval_id": runtime, "source": "runtime"}
        emit(
            core,
            fake,
            core.info(session),
            "approval.resolved",
            data={**taken_back, "reason": "withdrawn", "option": None},
        )
        await stream.until("approval.resolved")
    release.set()
    with pytest.raises(AdapterError, match="pipe"):
        await answering
    await settle()
    assert noticed(stream.seen, "approval-not-given") == []
    if closing is None:
        await core.close(session)
    else:
        closed.set()
        await closing


@pytest.mark.parametrize("meanwhile", ["it-is-written", "it-is-handed"])
@parametrized
async def test_an_answer_that_a_stop_overtakes_is_not_asked_for_again(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, meanwhile: str
) -> None:
    """The Stop ends the request, which says so itself: answered again, it is
    refused."""
    writes = on_disk(monkeypatch) if meanwhile == "it-is-written" else []
    core, fake, session, stream, runtime, _workspace = await waiting(tmp_path)
    reached, release = a_call_that_fails(monkeypatch, fake)
    answering = asyncio.ensure_future(
        core.reply(session, answer(runtime), actor=PERSON)
    )
    if writes:
        await settle()
    else:
        await reached.wait()
    there, stop = held(monkeypatch, fake, "interrupt")
    stopping = asyncio.ensure_future(core.interrupt(session))
    await there.wait()  # under way, and nothing has ended yet
    if writes:
        writes[0].set_result(None)
    release.set()
    with pytest.raises(AdapterError):
        await answering
    await settle()
    assert noticed(stream.seen, "approval-not-given") == []
    stop.set()
    await stopping
    await stream.until("turn.ended")
    (resolved,) = of(stream.seen, "approval.resolved")
    assert resolved.data["reason"] == "stopped"
    await core.close(session)


@pytest.mark.parametrize("meanwhile", ["it-is-written", "it-is-handed"])
@parametrized
async def test_a_stop_that_fails_leaves_the_lost_answer_to_be_told(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, meanwhile: str
) -> None:
    """The request waits after all, and the other windows have only the answer."""
    writes = on_disk(monkeypatch) if meanwhile == "it-is-written" else []
    core, fake, session, stream, runtime, _workspace = await waiting(tmp_path)
    reached, release = a_call_that_fails(monkeypatch, fake)
    answering = asyncio.ensure_future(
        core.reply(session, answer(runtime), actor=PERSON)
    )
    if writes:
        await settle()
    else:
        await reached.wait()
    there, stop = a_call_that_fails(monkeypatch, fake, "interrupt")
    stopping = asyncio.ensure_future(core.interrupt(session))
    await there.wait()
    if writes:
        writes[0].set_result(None)
    release.set()
    with pytest.raises(AdapterError):
        await answering
    await settle()
    assert noticed(stream.seen, "approval-not-given") == []
    stop.set()
    with pytest.raises(AdapterError):
        await stopping
    await settle()
    (told,) = noticed(stream.seen, "approval-not-given")
    assert told.data["approval_id"] == runtime
    assert core.request(session, runtime).state == "waiting"
    there, stop = a_call_that_fails(monkeypatch, fake, "interrupt")
    stopping = asyncio.ensure_future(core.interrupt(session))
    await there.wait()
    stop.set()
    with pytest.raises(AdapterError):
        await stopping
    await settle()
    assert len(noticed(stream.seen, "approval-not-given")) == 1  # it was told
    await core.close(session)


@scenario
async def test_a_stop_that_fails_under_a_close_leaves_nothing_to_tell(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The close ends the request, which says so itself."""
    core, fake, session, stream, runtime, _workspace = await waiting(tmp_path)
    reached, release = a_call_that_fails(monkeypatch, fake)
    answering = asyncio.ensure_future(
        core.reply(session, answer(runtime), actor=PERSON)
    )
    await reached.wait()
    there, stop = a_call_that_fails(monkeypatch, fake, "interrupt")
    stopping = asyncio.ensure_future(core.interrupt(session))
    await there.wait()
    release.set()
    with pytest.raises(AdapterError):
        await answering
    _there, closed = held(monkeypatch, fake, "close")
    closing = asyncio.ensure_future(core.close(session))
    await settle()
    stop.set()  # as where the runtime goes
    with pytest.raises(AdapterError):
        await stopping
    closed.set()
    await closing
    assert noticed(stream.seen, "approval-not-given") == []
    (resolved,) = of(stream.seen, "approval.resolved")
    assert resolved.data["reason"] == "session-closed"


@scenario
async def test_an_answer_whose_call_is_cancelled_is_not_said_to_be_lost(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The answer has set out, so it is not given up with who asked for it: whether it
    arrives is not known until the call ends, and then it is told."""
    core, fake, session, stream, runtime, _workspace = await waiting(tmp_path)
    reached, release = a_call_that_fails(monkeypatch, fake)
    answering = asyncio.ensure_future(
        core.reply(session, answer(runtime), actor=PERSON)
    )
    await reached.wait()
    answering.cancel()
    with pytest.raises(asyncio.CancelledError):
        await answering
    await settle()
    assert noticed(stream.seen, "approval-not-given") == []
    assert core.request(session, runtime).state == "sending"
    release.set()  # and here the call fails
    await settle()
    (lost,) = noticed(stream.seen, "approval-not-given")
    assert lost.data["approval_id"] == runtime
    assert core.request(session, runtime).state == "waiting"
    await core.close(session)


@pytest.mark.parametrize("stopped", [False, True], ids=["by-itself", "after-a-stop"])
@parametrized
async def test_the_turns_of_a_broken_stream_end_after_their_requests(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, stopped: bool
) -> None:
    core, fake, session, stream, _runtime, _workspace = await waiting(tmp_path)

    async def breaks(native_session: str) -> None:
        for queue in fake._sessions[native_session].subscribers:
            queue.put_nowait(None)

    if stopped:
        monkeypatch.setattr(fake, "interrupt", breaks)
        await core.interrupt(session)
    else:
        await breaks(native(core, core.info(session)))
    await stream.task
    (resolved,) = of(stream.seen, "approval.resolved")
    (ended,) = of(stream.seen, "turn.ended")
    assert resolved.seq < ended.seq
    assert ended.turn_id == resolved.turn_id
    by_whom = {"stopped_by": "person"} if stopped else {}
    assert ended.data == {"status": "interrupted", **by_whom}
    await core.close(session)


@scenario
async def test_a_request_the_runtime_takes_back_takes_no_answer(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, fake, info, stream = await opened(tmp_path)
    fake.script(Hang())
    await core.send(info.session_id, message("go"))
    request = asked("approval-9").model_copy(update={"kind": "command"})
    emit(core, fake, info, "approval.requested", data=request.model_dump(mode="json"))
    withdrawn = {"approval_id": "approval-9", "source": "runtime"}
    emit(
        core,
        fake,
        info,
        "approval.resolved",
        data={**withdrawn, "reason": "withdrawn", "option": None},
    )
    await stream.until("approval.resolved")
    with pytest.raises(ApprovalRefusedError, match="took this request back"):
        await core.reply(info.session_id, answer("approval-9"), actor=PERSON)
    assert not fake.replies
    await core.close(info.session_id)


# -- only the person


def test_no_session_token_answers_a_request_not_its_own_session_s(
    tmp_path: Path, private_data_directory: Path
) -> None:
    async def run() -> None:
        core, fake, session, stream, runtime, workspace = await waiting(tmp_path)
        core.ask_workspace(session, asked())
        project = str(uuid.uuid4())
        records = {session: SessionRecord(session, project, "ask", closed=False)}
        tokens = TokenService(
            "http://127.0.0.1:4100", lambda: Snapshot(records), lambda uuid: 0
        )
        made = await tokens.mint(session, ResourceRef(uri=f"isd://{project}/"))
        holder = tokens.check(made.token.get_secret_value())
        assert holder is not None and holder.session == session
        await settle()
        before = len(stream.seen)
        others = [holder.actor, Actor(kind="local"), Actor(kind="studio")]
        for actor in others:
            for approval_id in (runtime, "command-1", "no-such"):
                for option in ("allow-once", "deny", "deny-and-stop"):
                    with pytest.raises(ApprovalRefusedError, match="Only you") as no:
                        await core.reply(
                            session, answer(approval_id, option), actor=actor
                        )
                    assert no.value.record is None
        await settle()
        assert len(stream.seen) == before
        assert not fake.replies and not workspace.answered
        assert [r.state for r in core.requests(session)] == ["waiting", "waiting"]
        await core.close(session)

    asyncio.run(run())


# -- the wait before an allow


def on_disk(monkeypatch: pytest.MonkeyPatch) -> list["asyncio.Future[None]"]:
    """The writes of the record of an answer, each done when the test says."""
    writes: list[asyncio.Future[None]] = []

    def answering(*args: Any) -> Awaitable[None]:
        writes.append(asyncio.get_running_loop().create_future())
        return writes[-1]

    monkeypatch.setattr(core_module._Session, "answering", answering)
    return writes


@scenario
async def test_an_allow_waits_for_the_record_and_a_refusal_does_not(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    writes = on_disk(monkeypatch)
    core, fake, session, stream, runtime, workspace = await waiting(tmp_path)
    core.ask_workspace(session, asked())
    core.ask_workspace(session, asked("command-2"))
    await core.reply(session, answer("command-2", "deny"), actor=PERSON)  # at once
    for approval_id, got in (
        (runtime, fake.replies),
        ("command-1", workspace.answered),
    ):
        count = len(got)
        task = asyncio.create_task(
            core.reply(session, answer(approval_id), actor=PERSON)
        )
        await settle()
        assert len(got) == count  # not before the record is on the disk
        assert core.request(session, approval_id).state == "sending"
        writes[-1].set_result(None)
        await task
        assert len(got) == count + 1
        await settle()
        assert core.request(session, approval_id).state == "ended"
    assert not noticed(stream.seen, "approval-unrecorded")
    await core.close(session)


@scenario
async def test_the_wait_for_the_record_has_a_limit_and_the_person_is_told(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    writes = on_disk(monkeypatch)
    monkeypatch.setattr(core_module, "RECORD_LIMIT", 0.05)
    core, fake, session, stream, runtime, _ = await waiting(tmp_path)
    await core.reply(session, answer(runtime), actor=PERSON)
    assert fake.replies == [answer(runtime)]
    await stream.until("turn.ended")
    assert len(noticed(stream.seen, "approval-unrecorded")) == 1
    assert not writes[0].cancelled()  # the write goes on
    await core.close(session)


@pytest.mark.parametrize("by", ["interrupt", "close", "runtime"])
def test_what_comes_while_an_allow_waits_leaves_it_ungiven(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, by: str
) -> None:
    async def run() -> None:
        writes = on_disk(monkeypatch)
        core, fake, session, stream, runtime, _ = await waiting(tmp_path)
        task = asyncio.create_task(core.reply(session, answer(runtime), actor=PERSON))
        await settle()
        if by == "interrupt":
            await core.interrupt(session)  # does not wait for the record
            await stream.until("turn.ended")
        elif by == "close":
            await core.close(session)
        else:
            resolved = {"approval_id": runtime, "source": "runtime", "option": None}
            emit(
                core,
                fake,
                core.info(session),
                "approval.resolved",
                data={**resolved, "reason": "withdrawn"},
            )
            await stream.until("approval.resolved")
        writes[0].set_result(None)
        with pytest.raises(ApprovalRefusedError):
            await task
        assert not fake.replies
        if by != "close":
            await core.close(session)

    asyncio.run(run())


# -- a stop


@scenario
async def test_an_answer_that_crosses_a_stop_is_refused(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, fake, session, stream, runtime, workspace = await waiting(tmp_path)
    core.ask_workspace(session, asked())
    reached, release = held(monkeypatch, fake, "interrupt")
    stopping = asyncio.create_task(core.interrupt(session))
    await reached.wait()  # the runtime has not refused its request yet
    for approval_id in (runtime, "command-1"):
        for option in ("allow-once", "deny"):
            with pytest.raises(ApprovalRefusedError):
                await core.reply(session, answer(approval_id, option), actor=PERSON)
    release.set()
    await stopping
    await stream.until("turn.ended")
    await settle()
    resolved = [e.data for e in of(stream.seen, "approval.resolved")]
    assert [(d["approval_id"], d["source"], d["reason"]) for d in resolved] == [
        ("command-1", "void", "stopped"),
        (runtime, "void", "stopped"),
    ]
    assert not fake.replies and not workspace.answered
    assert workspace.expired == ["command-1"]
    with pytest.raises(ApprovalRefusedError, match="You stopped the turn"):
        await core.reply(session, answer(runtime), actor=PERSON)
    await core.close(session)
    assert workspace.expired == ["command-1"]


@scenario
async def test_a_stop_that_fails_leaves_the_runtime_s_request_to_be_answered(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, fake, session, _stream, runtime, _ = await waiting(tmp_path)

    async def fails(session_id: str) -> None:
        raise AdapterError("not now")

    monkeypatch.setattr(fake, "interrupt", fails)
    with pytest.raises(AdapterError):
        await core.interrupt(session)
    await core.reply(session, answer(runtime), actor=PERSON)
    assert fake.replies == [answer(runtime)]
    await core.close(session)


@scenario
async def test_a_stop_voids_the_workspace_requests_of_its_turn_and_no_other(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, fake, session, stream, runtime, workspace = await waiting(tmp_path)
    core.ask_workspace(session, asked("of-the-first"))
    await core.reply(session, answer(runtime), actor=PERSON)
    await stream.until("turn.ended")  # a turn that ends normally leaves it waiting
    assert core.request(session, "of-the-first").state == "waiting"
    fake.script(Hang())
    await core.send(session, message("more", "m2"))
    await stream.until("turn.started", 2)
    core.ask_workspace(session, asked("of-the-second"))
    await core.interrupt(session)
    await settle()
    assert core.request(session, "of-the-second").reason == "stopped"
    assert core.request(session, "of-the-first").state == "waiting"
    assert workspace.expired == ["of-the-second"]
    await core.reply(session, answer("of-the-first"), actor=PERSON)
    await core.close(session)


@scenario
async def test_a_workspace_request_that_comes_after_the_stop_is_void_at_once(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, fake, session, _stream, _runtime, workspace = await waiting(tmp_path)
    reached, release = held(monkeypatch, fake, "interrupt")
    stopping = asyncio.create_task(core.interrupt(session))
    await reached.wait()
    core.ask_workspace(session, asked())
    assert core.request(session, "command-1").reason == "stopped"
    release.set()
    await stopping
    await settle()
    assert workspace.expired == ["command-1"]
    await core.close(session)


@scenario
async def test_deny_and_stop_voids_the_other_requests_of_its_turn(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, _fake, session, stream, runtime, workspace = await waiting(tmp_path)
    core.ask_workspace(session, asked())
    await core.reply(session, answer(runtime, "deny-and-stop"), actor=PERSON)
    await stream.until("turn.ended")
    record = core.request(session, runtime)
    assert (record.reason, record.option) == ("answered", "deny-and-stop")
    assert core.request(session, "command-1").reason == "stopped"
    assert workspace.expired == ["command-1"]
    await core.close(session)


# -- the end of a session


@scenario
async def test_a_close_voids_what_waits(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, _fake, session, stream, runtime, workspace = await waiting(tmp_path)
    core.ask_workspace(session, asked())
    await core.close(session)
    await stream.task
    resolved = [e.data for e in of(stream.seen, "approval.resolved")]
    assert {(d["approval_id"], d["source"], d["reason"]) for d in resolved} == {
        (runtime, "void", "session-closed"),
        ("command-1", "void", "session-closed"),
    }
    assert workspace.expired == ["command-1"]
    with pytest.raises(UnknownSessionError):
        await core.reply(session, answer(runtime), actor=PERSON)
    with pytest.raises(UnknownSessionError):
        core.ask_workspace(session, asked("command-2"))
    assert core.requests(session) == []


@scenario
async def test_a_runtime_that_is_gone_leaves_no_request_waiting(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, fake, session, stream, _runtime, workspace = await waiting(tmp_path)
    core.ask_workspace(session, asked())
    for queue in fake._sessions[native(core, core.info(session))].subscribers:
        queue.put_nowait(None)
    await stream.task
    await settle()
    assert core.requests(session) == []
    assert workspace.expired == ["command-1"]


@scenario
async def test_after_a_restart_an_answer_is_told_why_it_does_not_count(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    log = MemoryLog()  # what outlives the first service

    async def logs(*args: Any) -> MemoryLog:
        return log

    core, _fake, session, _stream, runtime, _ = await waiting(tmp_path, logs=logs)
    again = Core({"fake": FakeAdapter()}, logs=logs, workspace=Workspace())
    await again.start("fake", spec(tmp_path), secrets(), session_id=session)
    assert again.requests(session) == []
    with pytest.raises(ApprovalRefusedError, match="Studio restarted"):
        await again.reply(session, answer(runtime), actor=PERSON)
    await again.close(session)
    await core.close(session)


@scenario
async def test_only_the_workspace_s_requests_are_asked_and_each_once(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, _fake, session, _stream, runtime, _ = await waiting(tmp_path)
    core.ask_workspace(session, asked())
    for wrong in (
        asked(),
        asked(runtime),
        asked("new").model_copy(update={"kind": "command"}),
    ):
        with pytest.raises(ValueError):
            core.ask_workspace(session, wrong)
    assert len(core.requests(session)) == 2
    await core.close(session)
    none, _, info, _ = await opened(tmp_path)
    with pytest.raises(ValueError):
        none.ask_workspace(info.session_id, asked())
    await none.close(info.session_id)


# -- what the runtime's own checks would hide, and what is on its way


@scenario
async def test_the_workspace_is_given_no_option_that_was_not_offered(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, _fake, session, _stream, _, workspace = await waiting(tmp_path)
    core.ask_workspace(session, asked("w1"))
    with pytest.raises(AdapterError, match="does not offer"):
        await core.reply(session, answer("w1", "allow-session"), actor=PERSON)
    assert workspace.answered == []
    assert core.request(session, "w1").state == "waiting"
    await core.close(session)


@scenario
async def test_a_stop_leaves_an_answer_that_the_workspace_is_being_given(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, _fake, session, stream, _, workspace = await waiting(tmp_path)
    reached, release = asyncio.Event(), asyncio.Event()

    async def slow(reply: ApprovalReply) -> None:
        reached.set()
        await release.wait()
        workspace.answered.append(reply)

    monkeypatch.setattr(workspace, "answer", slow)
    core.ask_workspace(session, asked("w1"))
    answering = asyncio.create_task(core.reply(session, answer("w1"), actor=PERSON))
    await reached.wait()
    await core.interrupt(session)
    release.set()
    await answering
    record = core.request(session, "w1")
    assert (record.state, record.reason) == ("ended", "answered")
    assert workspace.expired == []
    await core.close(session)
    ends = [
        e.data
        for e in of(stream.seen, "approval.resolved")
        if e.data["approval_id"] == "w1"
    ]
    assert len(ends) == 1


@scenario
async def test_a_session_that_closes_takes_no_answer_for_the_workspace(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, fake, session, _stream, _, workspace = await waiting(tmp_path)
    core.ask_workspace(session, asked("w1"))
    reached, release = held(monkeypatch, fake, "close")
    closing = asyncio.create_task(core.close(session))
    await reached.wait()
    with pytest.raises((ApprovalRefusedError, UnknownSessionError)):
        await core.reply(session, answer("w1"), actor=PERSON)
    await settle()
    assert workspace.expired == ["w1"]  # at once, however long the close takes
    assert core.request(session, "w1").state == "ended"
    release.set()
    await closing
    assert workspace.answered == []


@scenario
async def test_an_answer_that_is_given_when_the_runtime_goes_keeps_who_gave_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    core, fake, session, stream, runtime, _ = await waiting(tmp_path)
    reached, release = asyncio.Event(), asyncio.Event()

    async def never(reply: ApprovalReply) -> None:
        reached.set()
        await release.wait()

    monkeypatch.setattr(fake, "reply", never)
    answering = asyncio.create_task(core.reply(session, answer(runtime), actor=PERSON))
    await reached.wait()
    native_session = core._sessions[session].native_session
    for queue in fake._sessions[native_session].subscribers:
        queue.put_nowait(None)
    resolved = (await stream.until("approval.resolved")).data
    assert (resolved["source"], resolved["reason"], resolved["option"]) == (
        "person",
        "session-closed",
        "allow-once",
    )
    release.set()
    await answering
