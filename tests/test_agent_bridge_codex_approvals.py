"""Approvals through the Codex adapter (ADR 0002, section 8): what each answer sends back."""

import asyncio
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from agent_bridge_codex_support import ask, cleanup, only, opened, server_pids
from agent_bridge_contract import turn
from agent_bridge_process_support import process_is_alive, scenario, wait_until

from isd_agent_bridge import AdapterError, ApprovalReply, UnknownApprovalError
from isd_agent_bridge.codex.rpc import AppServer, RpcClosed, RpcError, RpcNotSent
from isd_agent_bridge.process import RuntimeProcess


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
    """Make an answer's write return only once the event loop has the end of the turn
    that the answer set off: an order that a slow machine gives. It waits for that line
    and for no length of time."""
    arrived = asyncio.Event()
    post, respond = RuntimeProcess._post, AppServer.respond

    def posting(process: RuntimeProcess, call: Callable[..., Any], *args: Any) -> None:
        post(process, call, *args)
        if any(isinstance(a, bytes) and b"turn/completed" in a for a in args):
            post(process, arrived.set)

    async def responding(server: AppServer, request_id: Any, result: Any) -> None:
        await respond(server, request_id, result)
        async with asyncio.timeout(10):
            await arrived.wait()

    monkeypatch.setattr(RuntimeProcess, "_post", posting)
    monkeypatch.setattr(AppServer, "respond", responding)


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
