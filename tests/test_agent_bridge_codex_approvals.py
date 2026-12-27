"""Approvals through the Codex adapter (ADR 0002, section 8): what each answer sends back."""

import asyncio
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from agent_bridge_codex_support import ask, cleanup, only, opened, server_pids
from agent_bridge_contract import resolutions, turn
from agent_bridge_process_support import process_is_alive, scenario, wait_until

from isd_agent_bridge import (
    AdapterError,
    ApprovalReply,
    ApprovalRequest,
    UnknownApprovalError,
)
from isd_agent_bridge.codex.rpc import AppServer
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


def not_yet_written(
    monkeypatch: pytest.MonkeyPatch,
) -> tuple[asyncio.Event, asyncio.Event]:
    """The next answer sets out, and reaches the runtime only when the second is set."""
    set_out, take = asyncio.Event(), asyncio.Event()
    send = RuntimeProcess.send

    async def held(process: RuntimeProcess, line: bytes) -> None:
        if b'"result"' in line:
            set_out.set()
            await take.wait()
        await send(process, line)

    monkeypatch.setattr(RuntimeProcess, "send", held)
    return set_out, take


@pytest.mark.parametrize("given_up", ["answer", "stop"])
def test_what_was_written_is_told_where_who_asked_goes_away(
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
            await stream.kind("approval.resolved")
            state = (await stream.kind("session.state")).data["state"]
            assert state == "running"  # nothing waits for the person any more
            take.set()  # the write was not given up with who asked for it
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
