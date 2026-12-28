"""Approvals through the Codex adapter (ADR 0002, section 8): what each answer sends back."""

import asyncio
import os
import signal
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from agent_bridge_codex_support import (
    ask,
    cleanup,
    not_yet_written,
    only,
    opened,
    server_pids,
)
from agent_bridge_contract import resolutions, turn
from agent_bridge_process_support import process_is_alive, scenario, wait_until

from isd_agent_bridge import (
    AdapterError,
    ApprovalReply,
    ApprovalRequest,
    SessionInfo,
    UnknownApprovalError,
)
from isd_agent_bridge.codex.adapter import CodexAdapter
from isd_agent_bridge.codex.rpc import (
    ANSWER_LIMIT,
    AppServer,
    RpcClosed,
    RpcError,
    RpcNotSent,
)
from isd_agent_bridge.process import InputClosed, RuntimeProcess


def options(request: Any) -> set[str]:
    return {option.id for option in request.options}


@scenario
async def test_a_command_request_offers_three_answers_and_none_that_codex_would_remember(
    tmp_path: Path,
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        request = await ask(fake, adapter, info, stream, {"ask": "command"})
        assert request.kind == "command"
        assert options(request) == {"allow-once", "deny", "deny-and-stop"}
        assert request.detail["command"] == "touch one.txt"
        assert request.detail["reason"]
        assert request.raw["method"] == "item/commandExecution/requestApproval"
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@pytest.mark.parametrize(
    ("kind", "option", "decision"),
    [
        ("command", "allow-once", "accept"),
        ("command", "deny", "decline"),
        ("file-change", "allow-once", "accept"),
        ("file-change", "deny", "decline"),
    ],
)
@scenario
async def test_a_command_or_file_change_is_answered_with_codexs_decision(
    tmp_path: Path, kind: str, option: str, decision: str
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        request = await ask(fake, adapter, info, stream, {"ask": kind}, {"say": "ok"})
        await adapter.reply(
            ApprovalReply(approval_id=request.approval_id, option=option)
        )
        resolved = await stream.kind("approval.resolved")
        assert resolved.data["source"] == "person"
        assert resolved.data["option"] == option
        assert resolved.data["approval_id"] == request.approval_id
        assert (await stream.kind("turn.ended")).data["status"] == "completed"
        assert fake.events("answered")[0]["decision"] == decision
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@pytest.mark.parametrize("kind", ["command", "file-change"])
@scenario
async def test_deny_and_stop_cancels_the_request_and_the_turn_ends_interrupted(
    tmp_path: Path, kind: str
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        request = await ask(fake, adapter, info, stream, {"ask": kind}, {"say": "no"})
        await adapter.reply(
            ApprovalReply(approval_id=request.approval_id, option="deny-and-stop")
        )
        assert (await stream.kind("turn.ended")).data["status"] == "interrupted"
        assert fake.events("answered")[0]["decision"] == "cancel"
        # Codex ended the turn by itself (A02): no turn/interrupt, and the process stays
        assert fake.received("turn/interrupt") == []
        assert process_is_alive(server_pids(fake)[0])
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_codex_is_always_answered_with_a_grant_for_the_turn(
    tmp_path: Path,
) -> None:
    # ADR 0002, section 8: "allow for this session" is the bridge's to keep. Whichever of
    # the two allows the person chose, and whatever scope the reply names, Codex is
    # answered with one grant for the turn, so that Codex does not remember it in its own
    # way and the bridge's record is the only one.
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        request = await ask(fake, adapter, info, stream, {"ask": "permissions"})
        assert options(request) == {
            "allow-once",
            "allow-session",
            "deny",
            "deny-and-stop",
        }
        await adapter.reply(
            ApprovalReply(
                approval_id=request.approval_id, option="allow-session", scope="session"
            )
        )
        await stream.kind("turn.ended")
        (answered,) = fake.events("answered")
        assert answered["answer"]["permissions"] == {
            "network": {"enabled": True},
            "fileSystem": {"write": ["<project>/out"]},
        }
        assert answered["answer"]["scope"] == "turn"
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_a_grant_may_be_narrower_than_the_request_and_never_wider(
    tmp_path: Path,
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        request = await ask(fake, adapter, info, stream, {"ask": "permissions"})
        wider = ApprovalReply(
            approval_id=request.approval_id,
            option="allow-once",
            granted={"network": {"enabled": True}, "fileSystem": {"write": ["/"]}},
        )
        with pytest.raises(AdapterError):
            await adapter.reply(wider)
        # it is still pending, and a narrower grant is taken
        await adapter.reply(
            ApprovalReply(
                approval_id=request.approval_id,
                option="allow-once",
                granted={"network": {"enabled": True}},
            )
        )
        await stream.kind("turn.ended")
        (answered,) = fake.events("answered")
        assert answered["answer"] == {
            "permissions": {"network": {"enabled": True}},
            "scope": "turn",
        }
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_a_denied_permission_request_grants_nothing(tmp_path: Path) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        request = await ask(fake, adapter, info, stream, {"ask": "permissions"})
        await adapter.reply(
            ApprovalReply(approval_id=request.approval_id, option="deny")
        )
        await stream.kind("turn.ended")
        assert fake.events("answered")[0]["answer"] == {
            "permissions": {},
            "scope": "turn",
        }
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@pytest.mark.parametrize(
    ("option", "answer"),
    [
        ("allow-once", {"action": "accept", "content": None}),
        ("deny", {"action": "decline", "content": None}),
    ],
)
@scenario
async def test_an_mcp_tool_request_is_accepted_or_declined_and_never_remembered(
    tmp_path: Path, option: str, answer: dict[str, Any]
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        request = await ask(
            fake, adapter, info, stream, {"ask": "mcp-elicitation"}, {"say": "ok"}
        )
        assert request.kind == "mcp-elicitation"
        assert options(request) == {"allow-once", "deny", "deny-and-stop"}
        await adapter.reply(
            ApprovalReply(approval_id=request.approval_id, option=option)
        )
        await stream.kind("turn.ended")
        assert fake.events("answered")[0]["answer"] == answer
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_deny_and_stop_on_an_mcp_request_cancels_it_and_interrupts_the_turn(
    tmp_path: Path,
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        request = await ask(
            fake, adapter, info, stream, {"ask": "mcp-elicitation"}, {"hang": True}
        )
        await adapter.reply(
            ApprovalReply(approval_id=request.approval_id, option="deny-and-stop")
        )
        assert (await stream.kind("turn.ended")).data["status"] == "interrupted"
        assert fake.events("answered")[0]["answer"] == {
            "action": "cancel",
            "content": None,
        }
        assert (
            len(fake.received("turn/interrupt")) == 1
        )  # a cancel alone does not end it
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_a_question_is_answered_with_the_persons_words(tmp_path: Path) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        request = await ask(fake, adapter, info, stream, {"ask": "user-input"})
        assert options(request) == {"allow-once", "deny-and-stop"}  # it blocks the turn
        await adapter.reply(
            ApprovalReply(
                approval_id=request.approval_id,
                option="allow-once",
                answers={"q1": ["blue"]},
            )
        )
        await stream.kind("turn.ended")
        assert fake.events("answered")[0]["answer"] == {
            "answers": {"q1": {"answers": ["blue"]}}
        }
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_a_question_that_does_not_block_may_be_skipped(tmp_path: Path) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        request = await ask(
            fake, adapter, info, stream, {"ask": "user-input", "blocking": False}
        )
        assert options(request) == {"allow-once", "deny", "deny-and-stop"}
        await adapter.reply(
            ApprovalReply(approval_id=request.approval_id, option="deny")
        )
        await stream.kind("turn.ended")
        assert fake.events("answered")[0]["answer"] == {"answers": {}}
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


HANG = {"hang": True}  # the turn goes on, so there is one to say the reason in


def is_lost(event: Any) -> bool:
    return bool(event.kind == "notice" and event.data["code"] == "reason-not-delivered")


def lost(stream: Any) -> list[Any]:
    return [e for e in stream.seen if is_lost(e)]


def given(stream: Any) -> list[Any]:
    """The notices of what Studio gave the agent in the person's name."""
    return [e for e in stream.seen if e.data.get("code") == "reason-sent"]


@pytest.mark.parametrize(
    ("kind", "what"),
    [
        ("command", "your request to run a command"),
        ("file-change", "your request to change files"),
        ("permissions", "your request for more permissions"),
        ("mcp-elicitation", "your request"),
        ("user-input", "your question"),
    ],
)
@scenario
async def test_the_reason_of_a_denial_goes_into_the_turn_as_the_persons_words(
    tmp_path: Path, kind: str, what: str
) -> None:
    """Codex's answer to a request has no place for it."""
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        step = {"ask": kind, "blocking": False}  # a question that may be skipped
        request = await ask(fake, adapter, info, stream, step, HANG)
        await adapter.reply(
            ApprovalReply(
                approval_id=request.approval_id,
                option="deny",
                message="  use the other folder \n",
            )
        )
        await wait_until(lambda: bool(fake.received("turn/steer")), what="the steer")
        (steered,) = fake.received("turn/steer")
        assert steered["expectedTurnId"] == request.turn_id
        assert [part["text"] for part in steered["input"]] == [
            f"I said no to {what}. My reason:\nuse the other folder"
        ]
        await adapter.interrupt(info.session_id)
        await stream.kind("turn.ended")
        assert lost(stream) == []
        (told,) = given(stream)
        assert told.data["approval_id"] == request.approval_id
        assert told.data["text"] == steered["input"][0]["text"]
        assert told.turn_id == request.turn_id
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@pytest.mark.parametrize(
    ("option", "message"),
    [
        ("deny", None),
        ("deny", " \n "),
        ("allow-once", "a word with a yes is not a reason"),
        ("deny-and-stop", "the window puts this back into the message box"),
    ],
    ids=["no-words", "blank", "allowed", "deny-and-stop"],
)
@scenario
async def test_an_answer_with_no_reason_to_pass_on_steers_nothing(
    tmp_path: Path, option: str, message: str | None
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        request = await ask(
            fake, adapter, info, stream, {"ask": "command"}, {"say": "ok"}
        )
        await adapter.reply(
            ApprovalReply(
                approval_id=request.approval_id, option=option, message=message
            )
        )
        await stream.kind("turn.ended")
        assert fake.received("turn/steer") == [] and lost(stream) == []
        assert given(stream) == []
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@pytest.mark.parametrize(
    ("failure", "unsure"),
    [
        (RpcError("turn/steer", {"code": -32600, "message": "another turn"}), False),
        (RpcNotSent("the process had ended"), False),
        (RpcClosed("it ended while this was asked"), True),
        (TimeoutError(), True),
    ],
    ids=["refused", "not-sent", "closed", "no-answer"],
)
@scenario
async def test_a_reason_that_did_not_arrive_is_never_said_to_have(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    failure: Exception,
    unsure: bool,
) -> None:
    real = AppServer.request

    async def request_(self: AppServer, method: str, *args: Any, **kw: Any) -> Any:
        if method == "turn/steer":
            raise failure
        return await real(self, method, *args, **kw)

    monkeypatch.setattr(AppServer, "request", request_)
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        request = await ask(fake, adapter, info, stream, {"ask": "command"}, HANG)
        await adapter.reply(
            ApprovalReply(
                approval_id=request.approval_id, option="deny", message="not this"
            )
        )
        told = (await stream.until(is_lost)).data
        assert told["approval_id"] == request.approval_id
        assert told.get("may_have_arrived", False) is unsure
        assert ("does not know" in told["message"]) is unsure
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_a_reason_is_not_said_into_a_session_that_is_closing(
    tmp_path: Path,
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        request = await ask(fake, adapter, info, stream, {"ask": "command"}, HANG)
        await adapter.reply(
            ApprovalReply(
                approval_id=request.approval_id, option="deny", message="not this"
            )
        )
    finally:
        await adapter.close(info.session_id)  # before the reason goes
        cleanup(fake)
    told = (await stream.until(is_lost)).data
    assert told["approval_id"] == request.approval_id
    assert "may_have_arrived" not in told
    assert fake.received("turn/steer") == [] and given(stream) == []


@scenario
async def test_the_words_are_recorded_before_they_are_written(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    real = AppServer.request
    held: list[int] = []
    fake, adapter, info, stream = await opened(tmp_path)
    session = adapter._sessions[info.session_id]

    async def request_(self: AppServer, method: str, *args: Any, **kw: Any) -> Any:
        if method == "turn/steer":
            held.append(session._seq)  # the last event when the write is asked for
        return await real(self, method, *args, **kw)

    monkeypatch.setattr(AppServer, "request", request_)
    try:
        request = await ask(fake, adapter, info, stream, {"ask": "command"}, HANG)
        await adapter.reply(
            ApprovalReply(
                approval_id=request.approval_id, option="deny", message="not this"
            )
        )
        await wait_until(lambda: bool(held), what="the steer")
        notice = await stream.until(lambda e: e.data.get("code") == "reason-sent")
        assert notice.seq <= held[0]
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_a_reason_on_its_way_when_the_session_closes_may_have_arrived(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A steer whose wait outlives the output of the process is ended by the close."""
    real = AppServer.request
    steered = asyncio.Event()

    async def request_(self: AppServer, method: str, *args: Any, **kw: Any) -> Any:
        if method != "turn/steer":
            return await real(self, method, *args, **kw)
        steered.set()
        await asyncio.Event().wait()  # no answer, and the end of the output is not seen

    monkeypatch.setattr(AppServer, "request", request_)
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        request = await ask(fake, adapter, info, stream, {"ask": "command"}, HANG)
        await adapter.reply(
            ApprovalReply(
                approval_id=request.approval_id, option="deny", message="not this"
            )
        )
        await asyncio.wait_for(steered.wait(), 5)
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)
    told = (await stream.until(is_lost)).data
    assert told["approval_id"] == request.approval_id
    assert told["may_have_arrived"] is True
    assert len(lost(stream)) == 1


@scenario
async def test_a_reason_for_a_turn_that_is_over_is_not_sent(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        request = await ask(
            fake, adapter, info, stream, {"ask": "command"}, {"say": "ok"}
        )
        session = adapter._sessions[info.session_id]
        spawn, later = session._spawn, []

        def keep(coro: Any) -> None:
            if coro.cr_code.co_name == "_say_reason":
                later.append(coro)
            else:
                spawn(coro)

        monkeypatch.setattr(session, "_spawn", keep)
        await adapter.reply(
            ApprovalReply(
                approval_id=request.approval_id, option="deny", message="not this"
            )
        )
        await stream.kind("turn.ended")
        await later[0]
        told = (await stream.until(is_lost)).data
        assert told["approval_id"] == request.approval_id
        assert "may_have_arrived" not in told
        assert fake.received("turn/steer") == []
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_a_request_the_runtime_made_that_studio_does_not_answer_is_refused_at_once(
    tmp_path: Path,
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        fake.play({"ask": "tool-call"}, {"say": "carried on"})
        await adapter.send(info.session_id, turn("go"))
        assert (await stream.kind("turn.ended")).data["status"] == "completed"
        (response,) = fake.events("response")
        assert response["error"]["code"] == -32601
        assert not only(stream.seen, "approval.requested")  # nobody is asked
        provider = [
            e
            for e in only(stream.seen, "provider")
            if e.data["method"] == "item/tool/call"
        ]
        assert provider
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_an_answer_that_was_not_offered_or_an_unknown_request_is_refused(
    tmp_path: Path,
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        request = await ask(fake, adapter, info, stream, {"ask": "user-input"})
        with pytest.raises(AdapterError):
            await adapter.reply(
                ApprovalReply(approval_id=request.approval_id, option="deny")
            )
        with pytest.raises(UnknownApprovalError):
            await adapter.reply(ApprovalReply(approval_id="nope", option="deny"))
        await adapter.reply(
            ApprovalReply(approval_id=request.approval_id, option="deny-and-stop")
        )
        await stream.kind("turn.ended")
        with pytest.raises(UnknownApprovalError):  # answered once
            await adapter.reply(
                ApprovalReply(approval_id=request.approval_id, option="deny-and-stop")
            )
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_an_interrupt_voids_the_request_in_the_form_the_runtime_accepts(
    tmp_path: Path,
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        request = await ask(
            fake, adapter, info, stream, {"ask": "mcp-elicitation"}, {"hang": True}
        )
        await adapter.interrupt(info.session_id)
        resolved = await stream.kind("approval.resolved")
        assert resolved.data == {
            "approval_id": request.approval_id,
            "source": "void",
            "reason": "stopped",
            "option": None,
        }
        assert (await stream.kind("turn.ended")).data["status"] == "interrupted"
        assert fake.events("answered")[0]["answer"] == {
            "action": "cancel",
            "content": None,
        }
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_closing_voids_what_is_pending_and_ends_the_process(
    tmp_path: Path,
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        request = await ask(fake, adapter, info, stream, {"ask": "command"})
        await adapter.close(info.session_id)
        resolved = only(stream.seen, "approval.resolved")
        assert [e.data["approval_id"] for e in resolved] == [request.approval_id]
        assert resolved[0].data["source"] == "void"
        await wait_until(
            lambda: not process_is_alive(server_pids(fake)[0]), what="the exit"
        )
        with pytest.raises(AdapterError):
            await adapter.reply(
                ApprovalReply(approval_id=request.approval_id, option="deny")
            )
    finally:
        cleanup(fake)


@scenario
async def test_a_state_follows_the_turn_and_its_requests(tmp_path: Path) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        request = await ask(
            fake, adapter, info, stream, {"ask": "command"}, {"say": "x"}
        )
        await adapter.reply(
            ApprovalReply(approval_id=request.approval_id, option="deny")
        )
        await stream.kind("turn.ended")
        await wait_until(
            lambda: stream.seen[-1].kind == "session.state", what="the last state"
        )
        states = [e.data["state"] for e in only(stream.seen, "session.state")]
        assert states == ["running", "awaiting-approval", "running", "idle"]
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


# The order of an answer and of what it sets off --------------------------------------


def slow_to_answer(monkeypatch: pytest.MonkeyPatch) -> None:
    """Make an answer's write be seen as done only once the event loop has the end of
    the turn that the answer set off: an order that a slow machine gives. It waits for
    that line and for no length of time."""
    arrived = asyncio.Event()
    post, send = RuntimeProcess._post, RuntimeProcess.send

    def posting(process: RuntimeProcess, call: Callable[..., Any], *args: Any) -> None:
        post(process, call, *args)
        if any(isinstance(a, bytes) and b"turn/completed" in a for a in args):
            post(process, arrived.set)

    async def sending(process: RuntimeProcess, line: bytes) -> None:
        await send(process, line)
        if b'"result"' in line:
            async with asyncio.timeout(10):
                await arrived.wait()

    monkeypatch.setattr(RuntimeProcess, "_post", posting)
    monkeypatch.setattr(RuntimeProcess, "send", sending)


def state_of(stream: Any) -> str:
    return str(only(stream.seen, "session.state")[-1].data["state"])


def told(stream: Any, *kinds: str) -> list[str]:
    return [e.kind for e in stream.seen if e.kind in kinds]


def test_an_answer_is_told_before_anything_that_it_sets_off(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    slow_to_answer(monkeypatch)

    @scenario
    async def body() -> None:
        fake, adapter, info, stream = await opened(tmp_path)
        try:
            request = await ask(
                fake, adapter, info, stream, {"ask": "command"}, {"say": "x"}
            )
            await adapter.reply(
                ApprovalReply(approval_id=request.approval_id, option="deny")
            )
            await stream.kind("turn.ended")
            kinds = ("approval.resolved", "message.completed", "turn.ended")
            assert told(stream, *kinds) == list(kinds)
            await wait_until(
                lambda: stream.seen[-1].kind == "session.state", what="the last state"
            )
            states = [e.data["state"] for e in only(stream.seen, "session.state")]
            assert states == ["running", "awaiting-approval", "running", "idle"]
        finally:
            await adapter.close(info.session_id)
            cleanup(fake)

    body()


def test_a_refused_request_is_told_before_the_turn_that_its_refusal_ends(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    slow_to_answer(monkeypatch)

    @scenario
    async def body() -> None:
        fake, adapter, info, stream = await opened(tmp_path)
        try:
            await ask(fake, adapter, info, stream, {"ask": "command"})
            await adapter.interrupt(info.session_id)
            assert (await stream.kind("turn.ended")).data["status"] == "interrupted"
            kinds = ("approval.resolved", "turn.ended")
            assert told(stream, *kinds) == list(kinds)
        finally:
            await adapter.close(info.session_id)
            cleanup(fake)

    body()


# An answer that is not written, or whose giver goes away --------------------------

HALF = "cut \ud83d"  # half an emoji, as a window that cuts text can send it


def answered(request: ApprovalRequest, text: str) -> ApprovalReply:
    return ApprovalReply(
        approval_id=request.approval_id, option="allow-once", answers={"q1": [text]}
    )


@scenario
async def test_an_answer_that_cannot_be_written_leaves_the_request_to_be_answered(
    tmp_path: Path,
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        request = await ask(fake, adapter, info, stream, {"ask": "user-input"})
        with pytest.raises(AdapterError, match="cannot be sent"):
            await adapter.reply(answered(request, HALF))
        assert resolutions(stream) == []
        await adapter.reply(answered(request, "blue"))
        await stream.kind("turn.ended")
        assert resolutions(stream) == [(request.approval_id, "person", "answered")]
        assert fake.events("answered")[0]["answer"] == {
            "answers": {"q1": {"answers": ["blue"]}}
        }
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_a_stop_refuses_a_request_whose_answer_could_not_be_written(
    tmp_path: Path,
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        request = await ask(fake, adapter, info, stream, {"ask": "user-input"})
        with pytest.raises(AdapterError):
            await adapter.reply(answered(request, HALF))
        await adapter.interrupt(info.session_id)
        await stream.kind("turn.ended")
        assert resolutions(stream) == [(request.approval_id, "void", "stopped")]
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@pytest.mark.parametrize("given_up", ["answer", "stop"])
def test_what_is_written_is_told_where_who_asked_goes_away(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, given_up: str
) -> None:
    @scenario
    async def body() -> None:
        set_out, take = not_yet_written(monkeypatch)
        fake, adapter, info, stream = await opened(tmp_path)
        try:
            request = await ask(fake, adapter, info, stream, {"ask": "command"})
            allow = ApprovalReply(approval_id=request.approval_id, option="allow-once")
            asking = asyncio.ensure_future(
                adapter.reply(allow)
                if given_up == "answer"
                else adapter.interrupt(info.session_id)
            )
            await set_out.wait()
            asking.cancel()
            with pytest.raises(asyncio.CancelledError):
                await asking
            # nothing waits for the person any more; a refusal ends its request
            # however far its write has come, an answer only once Codex has it
            await wait_until(lambda: state_of(stream) == "running", what="running")
            await asyncio.sleep(0.1)
            assert len(resolutions(stream)) == (given_up == "stop")
            take.set()  # the write was not given up with who asked for it
            await stream.kind("approval.resolved")
            await stream.kind("turn.ended")
            assert len(fake.events("answered")) == 1
            assert resolutions(stream) == [
                (request.approval_id, "person", "answered")
                if given_up == "answer"
                else (request.approval_id, "void", "stopped")
            ]
        finally:
            take.set()
            await adapter.close(info.session_id)
            cleanup(fake)

    body()


def test_the_reason_of_a_denial_is_given_where_who_denied_goes_away(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    @scenario
    async def body() -> None:
        set_out, take = not_yet_written(monkeypatch)
        fake, adapter, info, stream = await opened(tmp_path)
        try:
            request = await ask(fake, adapter, info, stream, {"ask": "command"}, HANG)
            deny = ApprovalReply(
                approval_id=request.approval_id, option="deny", message="not there"
            )
            asking = asyncio.ensure_future(adapter.reply(deny))
            await set_out.wait()
            asking.cancel()
            with pytest.raises(asyncio.CancelledError):
                await asking
            take.set()
            await wait_until(lambda: bool(fake.received("turn/steer")), what="it")
            await adapter.interrupt(info.session_id)
            await stream.kind("turn.ended")
            assert resolutions(stream) == [(request.approval_id, "person", "answered")]
            (steered,) = fake.received("turn/steer")
            assert steered["input"][0]["text"].endswith("My reason:\nnot there")
            assert lost(stream) == []
            read = [
                e["event"]
                for e in fake.log()
                if e["event"] == "response" or e.get("method") == "turn/steer"
            ]
            assert read == ["response", "received"]  # the answer, then the reason
        finally:
            take.set()
            await adapter.close(info.session_id)
            cleanup(fake)

    body()


@scenario
async def test_a_denial_whose_reason_cannot_be_written_leaves_the_request(
    tmp_path: Path,
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        request = await ask(fake, adapter, info, stream, {"ask": "command"}, HANG)
        deny = ApprovalReply(
            approval_id=request.approval_id, option="deny", message=HALF
        )
        with pytest.raises(AdapterError, match="cannot be sent"):
            await adapter.reply(deny)
        assert resolutions(stream) == [] and given(stream) == [] == lost(stream)
        await adapter.reply(deny.model_copy(update={"message": "not there"}))
        await wait_until(lambda: bool(fake.received("turn/steer")), what="it")
        assert resolutions(stream) == [(request.approval_id, "person", "answered")]
        await adapter.interrupt(info.session_id)
        await stream.kind("turn.ended")
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_a_reason_given_as_the_session_closes_is_recorded_as_not_given(
    tmp_path: Path,
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        request = await ask(fake, adapter, info, stream, {"ask": "command"}, HANG)
        session = adapter._sessions[info.session_id]
        session.closing = True  # as a close that has begun and not yet cancelled
        deny = ApprovalReply(
            approval_id=request.approval_id, option="deny", message="not there"
        )
        await adapter.reply(deny)
        for task in list(session._background):  # what the close then cancels
            task.cancel()
        await asyncio.sleep(0)
        assert [e.data.get("may_have_arrived") for e in lost(stream)] == [None]
        session.closing = False
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


def test_a_stop_and_a_close_at_once_refuse_each_request_once(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Each goes through what is pending, writing as it goes: what one has refused
    the other leaves alone."""

    @scenario
    async def body() -> None:
        fake, adapter, info, stream = await opened(tmp_path)
        try:
            two = {"asks_network": True, "asks_stdin": True}
            fake.play({"command": True, "seconds": 600, **two})
            await adapter.send(info.session_id, turn("go"))
            await stream.until(
                lambda _: sum(e.kind == "approval.requested" for e in stream.seen) == 2
            )
            set_out, take = not_yet_written(monkeypatch)
            stopping = asyncio.ensure_future(adapter.interrupt(info.session_id))
            await set_out.wait()  # the Stop is writing its first refusal
            closing = asyncio.ensure_future(adapter.close(info.session_id))
            await asyncio.sleep(0.1)  # and the close its own
            take.set()
            await asyncio.gather(stopping, closing)
            ids = [r[0] for r in resolutions(stream)]
            assert len(ids) == len(set(ids)) == 2
            answered = [e["id"] for e in fake.events("response")]
            assert len(answered) == len(set(answered))
        finally:
            take.set()
            cleanup(fake)

    body()


# Answered only where Codex has the answer -------------------------------------------


def input_of(adapter: CodexAdapter, info: SessionInfo) -> RuntimeProcess:
    link = adapter._sessions[info.session_id]._link
    assert link is not None and link.server is not None
    return link.server.process


@pytest.mark.parametrize("first", ["allow-once", "deny"])
def test_an_answer_that_could_not_be_written_leaves_its_request_waiting(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, first: str
) -> None:
    send = RuntimeProcess.send
    broken = True

    async def failing(process: RuntimeProcess, line: bytes) -> None:
        if broken and b'"result"' in line:
            raise InputClosed("the runtime's input is closed")
        await send(process, line)

    @scenario
    async def body() -> None:
        nonlocal broken
        monkeypatch.setattr(RuntimeProcess, "send", failing)
        fake, adapter, info, stream = await opened(tmp_path)
        try:
            request = await ask(fake, adapter, info, stream, {"ask": "command"})
            allow = ApprovalReply(approval_id=request.approval_id, option="allow-once")
            session = adapter._sessions[info.session_id]

            def as_it_stands() -> Any:
                item = session.items[request.item_id or ""]
                command = session._open_commands.get(request.item_id or "")
                return (
                    set(session.pending),
                    set(item.approvals),
                    item.refused,
                    None if command is None else command.since,
                    set(session._answered),
                )

            before = as_it_stands()
            answer = allow.model_copy(update={"option": first, "message": "a word"})
            with pytest.raises(AdapterError, match="not given"):
                await adapter.reply(answer)
            assert as_it_stands() == before  # nothing of the answer is left
            assert not resolutions(stream)
            # and nothing of its words: they would go after an answer that Codex has
            assert given(stream) == [] == lost(stream)
            assert fake.received("turn/steer") == []
            states = [e.data["state"] for e in only(stream.seen, "session.state")]
            assert states[-1] == "awaiting-approval"
            broken = False
            await adapter.reply(allow)  # it waited: the answer goes
            await stream.kind("turn.ended")
            assert resolutions(stream) == [(request.approval_id, "person", "answered")]
            assert len(fake.events("answered")) == 1
            assert given(stream) == [] == lost(stream)  # at no time since
        finally:
            await adapter.close(info.session_id)
            cleanup(fake)

    body()


def test_an_answer_that_could_not_be_written_is_refused_by_a_stop(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    send = RuntimeProcess.send
    failures = [True]

    async def failing_once(process: RuntimeProcess, line: bytes) -> None:
        if b'"result"' in line and failures:
            failures.pop()
            raise InputClosed("the runtime's input is closed")
        await send(process, line)

    @scenario
    async def body() -> None:
        monkeypatch.setattr(RuntimeProcess, "send", failing_once)
        fake, adapter, info, stream = await opened(tmp_path)
        try:
            request = await ask(fake, adapter, info, stream, {"ask": "command"})
            allow = ApprovalReply(approval_id=request.approval_id, option="allow-once")
            with pytest.raises(AdapterError):
                await adapter.reply(allow)
            await adapter.interrupt(info.session_id)
            await stream.kind("turn.ended")
            assert resolutions(stream) == [(request.approval_id, "void", "stopped")]
            # its command waited for the answer and never ran: the Stop ended no process
            assert process_is_alive(server_pids(fake)[0])
        finally:
            await adapter.close(info.session_id)
            cleanup(fake)

    body()


def test_an_answer_to_a_closed_input_is_not_given_and_the_process_s_end_ends_it(
    tmp_path: Path,
) -> None:
    @scenario
    async def body() -> None:
        fake, adapter, info, stream = await opened(
            tmp_path, environment={"FAKE_CODEX_IGNORE_EOF": "1"}
        )
        try:
            request = await ask(fake, adapter, info, stream, {"ask": "command"})
            process = input_of(adapter, info)
            process.close_input()
            allow = ApprovalReply(approval_id=request.approval_id, option="allow-once")
            with pytest.raises(AdapterError, match="not given"):
                await adapter.reply(allow)
            assert not resolutions(stream)
            os.kill(server_pids(fake)[0], signal.SIGKILL)
            await stream.kind("turn.ended")
            assert resolutions(stream) == [
                (request.approval_id, "runtime", "turn-ended")
            ]
        finally:
            await adapter.close(info.session_id)
            cleanup(fake)

    body()


@pytest.mark.parametrize(
    "then", ["written", "stopped", "process-ends", "closed", "deny-and-stop"]
)
def test_a_slow_write_is_told_as_answered_only_once_it_is_written(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, then: str
) -> None:
    @scenario
    async def body() -> None:
        _, take = not_yet_written(monkeypatch)
        fake, adapter, info, stream = await opened(tmp_path)
        try:
            request = await ask(fake, adapter, info, stream, {"ask": "command"})
            option = "deny-and-stop" if then == "deny-and-stop" else "allow-once"
            began = time.monotonic()
            await adapter.reply(
                ApprovalReply(approval_id=request.approval_id, option=option)
            )
            assert (
                ANSWER_LIMIT <= time.monotonic() - began
            )  # it returns after the bound
            if then != "deny-and-stop":
                assert not resolutions(stream)
                # nothing waits for the person any more
                await wait_until(lambda: state_of(stream) == "running", what="running")
            if then == "written":
                take.set()
            elif then == "stopped":
                await adapter.interrupt(info.session_id)
            elif then == "process-ends":
                os.kill(server_pids(fake)[0], signal.SIGKILL)
            elif then == "closed":
                await adapter.close(info.session_id)
            await stream.kind("turn.ended")
            why = {
                "written": "answered",
                "stopped": "stopped",
                "process-ends": "turn-ended",
                "closed": "session-closed",
                "deny-and-stop": "stopped",  # its Stop did not wait for the write
            }[then]
            assert resolutions(stream) == [(request.approval_id, "person", why)]
            # told before the turn that it was of is told as ended
            kinds = told(stream, "approval.resolved", "turn.ended")
            assert kinds == ["approval.resolved", "turn.ended"]
            take.set()  # written after all: nothing more is told
            await asyncio.sleep(0.2)
            assert len(resolutions(stream)) == 1
        finally:
            take.set()
            if then != "closed":
                await adapter.close(info.session_id)
            cleanup(fake)

    body()


@pytest.mark.parametrize("then", ["written", "stopped", "process-ends", "closed"])
def test_the_reason_of_a_slow_denial_goes_only_once_codex_has_the_answer(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, then: str
) -> None:
    """A reason that never goes is recorded so, with no word that Codex has the no."""

    @scenario
    async def body() -> None:
        _, take = not_yet_written(monkeypatch)
        fake, adapter, info, stream = await opened(tmp_path)
        try:
            request = await ask(fake, adapter, info, stream, {"ask": "command"}, HANG)
            deny = ApprovalReply(
                approval_id=request.approval_id, option="deny", message="not there"
            )
            await adapter.reply(deny)  # after the bound
            await wait_until(lambda: state_of(stream) == "running", what="running")
            assert resolutions(stream) == [] == given(stream) == lost(stream)
            assert fake.received("turn/steer") == []
            if then == "written":
                take.set()
                await wait_until(lambda: bool(fake.received("turn/steer")), what="it")
                await adapter.interrupt(info.session_id)
            elif then == "stopped":
                await adapter.interrupt(info.session_id)
            elif then == "process-ends":
                os.kill(server_pids(fake)[0], signal.SIGKILL)
            else:
                await adapter.close(info.session_id)
            await stream.kind("turn.ended")
            why = {
                "written": "answered",
                "stopped": "stopped",
                "process-ends": "turn-ended",
                "closed": "session-closed",
            }[then]
            assert resolutions(stream) == [(request.approval_id, "person", why)]
            if then == "written":
                (steered,) = fake.received("turn/steer")
                assert steered["input"][0]["text"].endswith("My reason:\nnot there")
                assert lost(stream) == [] and len(given(stream)) == 1
            else:
                (not_given,) = lost(stream)
                assert not_given.data["approval_id"] == request.approval_id
                assert not_given.data["message"] == (
                    "Your reason did not reach the agent."
                )
                assert "may_have_arrived" not in not_given.data
                assert given(stream) == [] == fake.received("turn/steer")
                told_of = [
                    e.data.get("code", e.kind)
                    for e in stream.seen
                    if e.kind in ("approval.resolved", "turn.ended") or is_lost(e)
                ]
                assert told_of == [
                    "approval.resolved",
                    "reason-not-delivered",
                    "turn.ended",
                ]
                take.set()  # written after all: nothing more is told of it
                await asyncio.sleep(0.2)
                assert len(lost(stream)) == 1 and given(stream) == []
        finally:
            take.set()
            if then != "closed":
                await adapter.close(info.session_id)
            cleanup(fake)

    body()


def noted_late(monkeypatch: pytest.MonkeyPatch) -> asyncio.Event:
    """An answer is written at once, and this side notes that only when the event is
    set: the runtime can act on an answer before its write is seen as done."""
    send = RuntimeProcess.send
    take = asyncio.Event()

    async def held(process: RuntimeProcess, line: bytes) -> None:
        await send(process, line)
        if b'"result"' in line:
            await take.wait()

    monkeypatch.setattr(RuntimeProcess, "send", held)
    return take


@pytest.mark.parametrize("then", ["turn-ends", "stopped", "process-ends", "closed"])
def test_a_written_answer_is_recorded_as_had_before_the_write_is_seen_done(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, then: str
) -> None:
    """Whatever ends the request first: Codex has the answer, so it is told as had,
    and once."""

    @scenario
    async def body() -> None:
        take = noted_late(monkeypatch)
        fake, adapter, info, stream = await opened(tmp_path)
        try:
            after = {"say": "ok"} if then == "turn-ends" else HANG
            request = await ask(fake, adapter, info, stream, {"ask": "command"}, after)
            await adapter.reply(
                ApprovalReply(approval_id=request.approval_id, option="allow-once")
            )  # after the bound
            await wait_until(lambda: bool(fake.events("answered")), what="the answer")
            if then == "stopped":
                await adapter.interrupt(info.session_id)
            elif then == "process-ends":
                os.kill(server_pids(fake)[0], signal.SIGKILL)
            elif then == "closed":
                await adapter.close(info.session_id)
            await stream.kind("turn.ended")
            why = (request.approval_id, "person", "answered")
            assert resolutions(stream) == [why]
            kinds = told(stream, "approval.resolved", "turn.ended")
            assert kinds == ["approval.resolved", "turn.ended"]
            take.set()  # only now is the write seen as done: nothing more is told
            await stream.quiet_for(0.2)
            assert resolutions(stream) == [why]
        finally:
            take.set()
            if then != "closed":
                await adapter.close(info.session_id)
            cleanup(fake)

    body()


def test_a_reason_is_not_sent_where_the_turn_ends_before_the_write_is_seen_done(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    @scenario
    async def body() -> None:
        take = noted_late(monkeypatch)
        fake, adapter, info, stream = await opened(tmp_path)
        try:
            after = {"say": "ok"}
            request = await ask(fake, adapter, info, stream, {"ask": "command"}, after)
            deny = ApprovalReply(
                approval_id=request.approval_id, option="deny", message="not there"
            )
            await adapter.reply(deny)  # after the bound
            await stream.kind("turn.ended")
            why = (request.approval_id, "person", "answered")
            assert resolutions(stream) == [why]
            take.set()  # only now is the write seen as done: nothing more comes of it
            await stream.quiet_for(0.2)
            (not_given,) = lost(stream)
            assert not_given.data["message"] == (
                "Your reason did not reach the agent: it has only your no."
            )
            assert given(stream) == [] == fake.received("turn/steer")
        finally:
            take.set()
            await adapter.close(info.session_id)
            cleanup(fake)

    body()


def test_a_slow_answer_to_a_request_of_no_turn_ends_with_the_process(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """No turn's end will end it, so the end of the process does."""

    @scenario
    async def body() -> None:
        _, take = not_yet_written(monkeypatch)
        fake, adapter, info, stream = await opened(tmp_path)
        try:
            session = adapter._sessions[info.session_id]
            assert session._link is not None
            # as Codex sends one that no turn asked, between turns
            session._on_request(
                session._link,
                {
                    "id": 900,
                    "method": "mcpServer/elicitation/request",
                    "params": {
                        "threadId": session.native_id,
                        "turnId": None,
                        "serverName": "isd",
                        "mode": "form",
                        "message": "Say yes?",
                        "requestedSchema": {"type": "object", "properties": {}},
                    },
                },
            )
            asked = await stream.kind("approval.requested")
            assert asked.turn_id is None
            request = ApprovalRequest.model_validate(asked.data)
            await adapter.reply(
                ApprovalReply(approval_id=request.approval_id, option="deny")
            )
            assert not resolutions(stream)
            os.kill(server_pids(fake)[0], signal.SIGKILL)
            await stream.kind("approval.resolved")
            assert resolutions(stream) == [
                (request.approval_id, "person", "turn-ended")
            ]
        finally:
            take.set()
            await adapter.close(info.session_id)
            cleanup(fake)

    body()
