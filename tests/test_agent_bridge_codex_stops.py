"""A close, a stop and a message that meet: what waits for what, and what never waits for a reply.

Each case is one the review of pull request 174 ran against the adapter and found it wrong
(the review's X5, X9 and X10), or one of the breaks it made that no test caught (W22, W27,
W30). The fake does what a stuck app-server does: it ignores its signals, answers late, or
never answers.
"""

import asyncio
import logging
import os
import signal
import time
from pathlib import Path
from typing import Any

import pytest
from agent_bridge_codex_support import (
    FakeCodex,
    answer_within,
    ask,
    cleanup,
    command_recorded,
    only,
    opened,
    server_pids,
)
from agent_bridge_contract import secrets, spec, turn
from agent_bridge_process_support import (
    ON_WINDOWS,
    process_is_alive,
    scenario,
    wait_until,
)
from pydantic import SecretStr

from isd_agent_bridge import AdapterError, ApprovalReply, ExecutionPolicy
from isd_agent_bridge.codex import session as session_module
from isd_agent_bridge.codex.rpc import AppServer

IGNORES = {"FAKE_CODEX_IGNORE_TERM": "1", "FAKE_CODEX_IGNORE_EOF": "1"}


# -- a close that comes while a message restarts the process (X5)


@scenario
async def test_a_close_during_a_restart_ends_it_and_no_turn_starts_after_the_close(
    tmp_path: Path,
) -> None:
    fake, adapter, info, stream = await opened(
        tmp_path, environment=IGNORES, exit_grace=1.0
    )
    try:
        await adapter.configure(
            info.session_id,
            model=None,
            reasoning_effort=None,
            policy=ExecutionPolicy(preset="ask", network="on"),
        )
        fake.next_turn_says("never said")
        sending = asyncio.ensure_future(adapter.send(info.session_id, turn("go")))
        await asyncio.sleep(
            0.3
        )  # the old process is being ended, and it takes its time
        await adapter.close(info.session_id)
        # when close() returns no app-server is alive, whatever the message is doing (N20-N22)
        assert [p for p in server_pids(fake) if process_is_alive(p)] == []

        with pytest.raises(AdapterError):
            await sending
        assert (
            fake.received("turn/start") == []
        )  # the turn did not start after the close
        assert len(server_pids(fake)) == 1  # nor did a process
        assert not process_is_alive(server_pids(fake)[0])
        await stream.quiet_for(0.2)
        assert [e.data["state"] for e in only(stream.seen, "session.state")][
            -1
        ] == "closed"
    finally:
        cleanup(fake)


@scenario
async def test_a_close_that_comes_when_the_restart_is_done_stops_the_message_before_turn_start(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # The close arrives after the last check of the launch and before the message goes on:
    # the message looks again, and turn/start is not sent.
    fake, adapter, info, _stream = await opened(tmp_path)
    try:
        await adapter.configure(
            info.session_id,
            model=None,
            reasoning_effort=None,
            policy=ExecutionPolicy(preset="ask", network="on"),
        )
        session = adapter._sessions[info.session_id]
        real = session._ensure_process
        closing: list[asyncio.Future[None]] = []

        async def then_close() -> None:
            await real()
            closing.append(asyncio.ensure_future(adapter.close(info.session_id)))
            await asyncio.sleep(0)  # the close has begun: the session is closing

        monkeypatch.setattr(session, "_ensure_process", then_close)
        with pytest.raises(AdapterError):
            await adapter.send(info.session_id, turn("go"))
        await closing[0]
        assert fake.received("turn/start") == []
        # when close() has returned no app-server is alive, the message's own included (N20-N22)
        assert len(server_pids(fake)) == 2
        assert [p for p in server_pids(fake) if process_is_alive(p)] == []
    finally:
        cleanup(fake)


@scenario
async def test_a_message_after_a_close_is_refused(tmp_path: Path) -> None:
    fake, adapter, info, _stream = await opened(tmp_path)
    try:
        await adapter.close(info.session_id)
        with pytest.raises(Exception):  # noqa: B017 - the session is gone: which error is the core's
            await adapter.send(info.session_id, turn("late"))
        assert fake.received("turn/start") == []
    finally:
        cleanup(fake)


# -- an output that another process holds open (ADR 0005, point 7)


@pytest.mark.skipif(
    ON_WINDOWS, reason="the job of a runtime ends what holds its output"
)
@scenario
async def test_a_stop_ends_the_turn_when_the_output_is_held_open(
    tmp_path: Path,
) -> None:
    # The app-server exits and leaves a command that has its standard output, so the output
    # does not end: the adapter stops waiting for it and reports the turn's end.
    fake, adapter, info, stream = await opened(
        tmp_path, environment={"FAKE_CODEX_LEAVE_COMMANDS": "1"}
    )
    try:
        fake.play({"command": True, "seconds": 600, "holds_output": True})
        await adapter.send(info.session_id, turn("run it"))
        await stream.kind("command.started")
        await wait_until(lambda: bool(fake.events("command")), what="the command")
        holder = await command_recorded(fake, adapter, info.session_id)
        link = adapter._sessions[info.session_id]._link
        assert link is not None and link.server is not None

        await adapter.interrupt(info.session_id)
        ended = await stream.kind("turn.ended")
        assert ended.data["status"] == "interrupted"
        assert ended.data["forced_shutdown"] is False  # the ordinary way
        # the end came while the output was still held, not at the end of it
        assert not process_is_alive(server_pids(fake)[0])
        assert process_is_alive(holder)
        assert not link.server.output_ended.is_set()

        await adapter.close(info.session_id)
        assert not process_is_alive(holder)
    finally:
        cleanup(fake)


@pytest.mark.parametrize(
    ("environment", "forced"),
    [({}, False), (IGNORES, True)],
    ids=["it leaves", "it has to be killed"],
)
@scenario
async def test_a_stop_of_a_running_command_says_whether_the_kill_was_needed(
    tmp_path: Path, environment: dict[str, str], forced: bool
) -> None:
    fake, adapter, info, stream = await opened(
        tmp_path, environment=environment, exit_grace=1.0
    )
    try:
        fake.play({"command": True, "seconds": 600})
        await adapter.send(info.session_id, turn("run it"))
        await stream.kind("command.started")
        await wait_until(lambda: bool(fake.events("command")), what="the command")
        await adapter.interrupt(info.session_id)
        ended = await stream.kind("turn.ended")
        assert ended.data["status"] == "interrupted"
        assert ended.data["forced_shutdown"] is forced
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_a_turn_that_began_and_was_never_answered_for_is_ended_by_force(
    tmp_path: Path,
) -> None:
    fake, adapter, info, stream = await opened(
        tmp_path, environment={"FAKE_CODEX_NO_REPLY": "turn/start"}
    )
    try:
        fake.next_turn_does_not_end()
        answer_within(adapter, info.session_id, 1.0)
        with pytest.raises(AdapterError, match="did not answer"):
            await adapter.send(info.session_id, turn("think"))
        ended = await stream.kind("turn.ended")
        assert ended.data["status"] == "interrupted"
        assert ended.data["forced_shutdown"] is True
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


# -- a stop never waits for a reply (X9)


@scenario
async def test_a_stop_does_not_wait_for_the_reply_to_turn_interrupt(
    tmp_path: Path,
) -> None:
    fake, adapter, info, stream = await opened(
        tmp_path,
        environment={"FAKE_CODEX_NO_REPLY": "turn/interrupt"},
        interrupt_grace=0.3,
    )
    try:
        fake.next_turn_does_not_end()
        await adapter.send(info.session_id, turn("think"))
        await stream.kind("turn.started")
        began = time.monotonic()
        async with asyncio.timeout(10):  # the request's own timeout is 60 s
            await adapter.interrupt(info.session_id)
        assert time.monotonic() - began < 5
        ended = await stream.kind("turn.ended")
        assert ended.data["status"] == "interrupted"
        assert (
            ended.raw[0].get("method") == "turn/completed"
        )  # Codex ended it, unannounced
        assert ended.data["forced_shutdown"] is False
        assert process_is_alive(server_pids(fake)[0])  # the app-server stays
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_a_turn_interrupt_that_nothing_answers_closes_the_app_server_after_the_grace(
    tmp_path: Path,
) -> None:
    fake, adapter, info, stream = await opened(
        tmp_path,
        environment={"FAKE_CODEX_NEVER": "turn/interrupt"},
        interrupt_grace=0.3,
    )
    try:
        fake.next_turn_does_not_end()
        await adapter.send(info.session_id, turn("think"))
        await stream.kind("turn.started")
        async with asyncio.timeout(10):  # not the request's own 60 s
            await adapter.interrupt(info.session_id)
        ended = await stream.kind("turn.ended")
        assert ended.data["status"] == "interrupted"
        assert ended.raw[0]["adapter"] == "codex"  # the adapter's own report
        assert ended.data["forced_shutdown"] is True  # it did not react in time
        await wait_until(
            lambda: not process_is_alive(server_pids(fake)[0]), what="the exit"
        )
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


# -- a request that nothing answers (X10)


@scenario
async def test_a_turn_start_that_is_not_answered_fails_the_message_and_closes_the_process(
    tmp_path: Path,
) -> None:
    fake, adapter, info, stream = await opened(
        tmp_path, environment={"FAKE_CODEX_NEVER": "turn/start"}
    )
    try:
        answer_within(adapter, info.session_id, 0.5)
        began = time.monotonic()
        with pytest.raises(AdapterError, match="did not answer"):
            await adapter.send(info.session_id, turn("go"))
        assert time.monotonic() - began < 10
        await wait_until(
            lambda: not process_is_alive(server_pids(fake)[0]), what="the exit"
        )
        await stream.quiet_for(0.2)
        states = [e.data["state"] for e in only(stream.seen, "session.state")]
        # not failed: the next message resumes the thread
        assert "failed" not in states and "closed" not in states
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_a_thread_start_that_is_not_answered_fails_the_open_and_ends_the_process(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Half a second for thread/start alone: the requests before it, which a loaded
    # machine can take longer to answer, keep the usual limit.
    real = AppServer.request

    async def request(
        self: AppServer,
        method: str,
        params: Any = None,
        *,
        timeout: float | None = None,
    ) -> Any:
        if method == "thread/start":
            timeout = 0.5
        return await real(self, method, params, timeout=timeout)

    monkeypatch.setattr(AppServer, "request", request)
    fake = FakeCodex(tmp_path, environment={"FAKE_CODEX_NEVER": "thread/start"})
    try:
        with pytest.raises(AdapterError, match="did not answer"):
            await fake.adapter.start(spec(tmp_path), secrets())
        assert len(fake.received("thread/start")) == 1  # it was what went unanswered
        (pid,) = server_pids(fake)
        await wait_until(
            lambda: not process_is_alive(pid), what="the abandoned process"
        )
    finally:
        cleanup(fake)


@scenario
@pytest.mark.skipif(ON_WINDOWS, reason="SIGKILL is POSIX")
async def test_a_request_in_flight_when_the_process_dies_fails_at_once(
    tmp_path: Path,
) -> None:
    # nothing answers turn/start, and its timeout is the default minute: the end of the
    # output is what must fail the waiting call
    fake, adapter, info, _stream = await opened(
        tmp_path, environment={"FAKE_CODEX_NEVER": "turn/start"}
    )
    try:
        sending = asyncio.ensure_future(adapter.send(info.session_id, turn("go")))
        await wait_until(lambda: bool(fake.received("turn/start")), what="the request")
        os.kill(server_pids(fake)[0], signal.SIGKILL)  # type: ignore[attr-defined,unused-ignore]
        began = time.monotonic()
        with pytest.raises(AdapterError, match="ended"):
            async with asyncio.timeout(10):
                await sending
        assert time.monotonic() - began < 8
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


# -- a Stop that comes while the message is still on its way


@scenario
async def test_a_stop_pressed_while_a_message_is_being_sent_stops_the_turn_it_starts(
    tmp_path: Path,
) -> None:
    fake, adapter, info, stream = await opened(
        tmp_path, environment={"FAKE_CODEX_SLOW": "turn/start=0.6"}
    )
    try:
        fake.next_turn_does_not_end()
        sending = asyncio.ensure_future(adapter.send(info.session_id, turn("think")))
        await asyncio.sleep(
            0.15
        )  # turn/start is out and not answered: no turn has an ID yet
        await adapter.interrupt(info.session_id)
        await sending
        ended = await stream.kind("turn.ended")
        assert ended.data["status"] == "interrupted"
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


# -- a message waits for a stop that is running (W30)


@scenario
async def test_a_message_sent_during_a_stop_waits_for_it_and_starts_on_a_new_process(
    tmp_path: Path,
) -> None:
    fake, adapter, info, stream = await opened(
        tmp_path,
        environment={**IGNORES, "FAKE_CODEX_IGNORE_INTERRUPT": "1"},
        interrupt_grace=0.3,
        exit_grace=1.0,
    )
    try:
        request = await ask(
            fake, adapter, info, stream, {"ask": "permissions"}, {"hang": True}
        )
        await adapter.reply(
            ApprovalReply(approval_id=request.approval_id, option="deny-and-stop")
        )
        fake.next_turn_says("after the stop")
        await asyncio.sleep(
            0.1
        )  # the stop is running: interrupt ignored, then the grace
        await adapter.send(info.session_id, turn("again"))
        await stream.whole_turn()
        first, second = server_pids(fake)
        assert not process_is_alive(first)  # the turn did not start on the dying one
        assert len(fake.received("turn/start")) == 2
        assert [r["threadId"] for r in fake.received("thread/resume")] == [
            info.native_id
        ]
        assert process_is_alive(second)
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


# -- a request still open when its turn ends (W22)


@scenario
async def test_a_request_still_open_at_the_end_of_its_turn_is_resolved(
    tmp_path: Path,
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        fake.play({"abandon_request": True})
        await adapter.send(info.session_id, turn("ask and go"))
        asked = await stream.kind("approval.requested")
        resolved = await stream.kind("approval.resolved")  # before the turn's end
        await stream.kind("turn.ended")
        assert resolved.data["source"] == "runtime"
        assert resolved.data["approval_id"] == asked.data["approval_id"]
        assert [e.data["state"] for e in only(stream.seen, "session.state")][
            -1
        ] == "idle"
        with pytest.raises(Exception):  # noqa: B017 - the request is gone: the error's type is the core's
            await adapter.reply(
                ApprovalReply(
                    approval_id=asked.data["approval_id"], option="allow-once"
                )
            )
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


# -- an answer to a request nobody made


@scenario
async def test_an_answer_to_a_request_that_was_never_sent_leaves_a_trace(
    tmp_path: Path,
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        fake.play({"stray_response": 987654}, {"say": "done"})
        await adapter.send(info.session_id, turn("go"))
        await stream.whole_turn()
        problems = [
            e
            for e in only(stream.seen, "error")
            if e.data.get("code") == "response-to-unsent-request"
        ]
        assert len(problems) == 1
        assert problems[0].raw[0]["problem"] == "response-to-unsent-request"
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


# -- what Codex says in an error is scrubbed (note 3)


@scenario
async def test_a_key_that_the_runtime_quotes_in_an_error_is_not_repeated(
    tmp_path: Path,
) -> None:
    key = "sk-proj-AbCdEf0123456789AbCdEf0123456789"
    fake = FakeCodex(tmp_path, environment={"FAKE_CODEX_ECHO_KEY": "1"})
    try:
        with pytest.raises(AdapterError) as refused:
            await fake.adapter.sign_in("apiKey", SecretStr(key))
        assert key not in str(refused.value)
        assert "AbCdEf0123456789" not in str(refused.value)
    finally:
        cleanup(fake)


@scenario
async def test_a_write_to_an_app_server_that_reads_no_more_is_inside_the_requests_bound(
    tmp_path: Path,
) -> None:
    # The first version sent the request outside its timeout: a runtime that stopped
    # reading its input, with the pipe full, held the message for as long as it did.
    fake, adapter, info, _stream = await opened(
        tmp_path, environment={"FAKE_CODEX_DEAF_AFTER": "thread/start"}
    )
    try:
        answer_within(adapter, info.session_id, 0.5)
        began = time.monotonic()
        with pytest.raises(AdapterError, match="did not answer"):
            async with asyncio.timeout(20):
                await adapter.send(info.session_id, turn("x" * 3_000_000))
        assert time.monotonic() - began < 15
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_what_the_runtime_says_when_a_sign_in_ends_is_scrubbed_too(
    tmp_path: Path,
) -> None:
    key = "sk-proj-ZyXwVu9876543210ZyXwVu9876543210"
    fake = FakeCodex(
        tmp_path,
        environment={
            "FAKE_CODEX_ACCOUNT": "none",
            "FAKE_CODEX_LOGIN_ERROR": f"rejected {key}",
        },
    )
    adapter = fake.adapter
    await adapter.sign_in("chatgptDeviceCode")
    await adapter.sign_out()
    for _ in range(100):
        status = await adapter.auth_status()
        if status.sign_in_pending is None:
            break
        await asyncio.sleep(0.05)
    assert status.error is not None and "rejected" in status.error
    assert "ZyXwVu9876543210" not in status.error
    cleanup(fake)


@scenario
async def test_the_log_of_a_failed_callback_says_what_and_where_not_what_the_message_held(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    key = "sk-proj-QwErTy5555555555QwErTy5555555555"

    def broken(self: object, link: object, message: object) -> None:
        raise RuntimeError(f"cannot handle {key}")

    monkeypatch.setattr(session_module.CodexSession, "_on_notification", broken)
    with caplog.at_level(logging.DEBUG, logger="isd_agent_bridge"):
        fake, adapter, info, _stream = await opened(tmp_path)
        try:
            fake.next_turn_says("hello")
            await adapter.send(info.session_id, turn("go"))
            await wait_until(
                lambda: "handling a Codex message failed" in caplog.text,
                what="the log of the failed callback",
            )
        finally:
            await adapter.close(info.session_id)
            cleanup(fake)
    assert "RuntimeError" in caplog.text
    assert "QwErTy" not in caplog.text and "Traceback" not in caplog.text


# -- a message that steers a turn the runtime does not answer (S16)


@scenario
async def test_a_steer_nobody_answers_closes_the_process_and_the_next_message_starts_afresh(
    tmp_path: Path,
) -> None:
    fake, adapter, info, stream = await opened(
        tmp_path, environment={"FAKE_CODEX_NEVER": "turn/steer"}
    )
    try:
        fake.next_turn_does_not_end()
        await adapter.send(info.session_id, turn("first", "m1"))
        await stream.kind("turn.started")
        answer_within(adapter, info.session_id, 0.5)
        with pytest.raises(AdapterError, match="did not answer"):
            await adapter.send(info.session_id, turn("second", "m2"))
        (first,) = server_pids(fake)
        await wait_until(lambda: not process_is_alive(first), what="the process's end")
        # the turn it was steering is interrupted, and the next message does not try to
        # steer for another timeout: it starts a turn in a new process
        ended = await stream.kind("turn.ended")
        assert ended.data["status"] == "interrupted"
        assert ended.data["forced_shutdown"] is True
        fake.next_turn_says("fresh")
        await adapter.send(info.session_id, turn("third", "m3"))
        fresh = await stream.whole_turn()
        # said of the process that was ended, not of the one that followed
        assert fresh[-1].data["forced_shutdown"] is False
        assert len(fake.received("turn/steer")) == 1  # so no second wait for one
        assert len(server_pids(fake)) == 2
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_a_stop_that_failed_does_not_say_of_a_later_end_that_it_was_forced(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake, adapter, info, stream = await opened(
        tmp_path, environment={"FAKE_CODEX_NEVER": "turn/steer"}
    )
    try:
        fake.play({"command": True, "seconds": 4})
        await adapter.send(info.session_id, turn("first", "m1"))
        await stream.kind("command.started")
        link = adapter._sessions[info.session_id]._link
        assert link is not None and link.server is not None

        async def fails(*args: Any, **kwargs: Any) -> Any:
            raise OSError("cannot stop it")

        monkeypatch.setattr(link.server.process, "stop", fails)
        answer_within(adapter, info.session_id, 0.5)
        with pytest.raises(AdapterError, match="did not answer"):
            await adapter.send(info.session_id, turn("second", "m2"))
        # the process lives on, and Codex ends the turn itself
        ended = await stream.kind("turn.ended")
        assert ended.raw[0].get("method") == "turn/completed"
        assert ended.data["forced_shutdown"] is False
        monkeypatch.undo()
        fake.next_turn_says("next")
        await adapter.send(info.session_id, turn("third", "m3"))
        assert (await stream.whole_turn())[-1].data["forced_shutdown"] is False
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)
