"""A Codex thread is resumable only after its first turn (review of pull request 174, N1).

Codex 0.160.1 writes a thread's record at the thread's first turn. Before that, ``thread/resume``
answers "no rollout found", so a restart before the first message, which choosing a preset or a
network is the ordinary way to cause, lost the session: every later message said "the runtime no
longer holds that session". Until a thread has had a turn, a restart starts a new thread and
says so; after one, a thread that is gone is still reported as gone. The fake has the
behaviour (``threads.json`` marks a thread with a turn).
"""

import os
import signal
from pathlib import Path
from typing import Any

import pytest
from agent_bridge_codex_support import FakeCodex, cleanup, opened, server_pids
from agent_bridge_contract import Stream, secrets, spec, turn
from agent_bridge_process_support import ON_WINDOWS, scenario, wait_until

from isd_agent_bridge import AdapterError, BridgeEvent, ExecutionPolicy


def again_notices(stream: Any) -> list[BridgeEvent]:
    return [
        e
        for e in stream.seen
        if e.kind == "notice" and e.data.get("code") == "thread-started-again"
    ]


async def say(adapter: Any, stream: Any, info: Any, fake: Any, text: str) -> None:
    fake.next_turn_says(text)
    await adapter.send(info.session_id, turn(text))
    await stream.whole_turn()


@scenario
@pytest.mark.parametrize(
    "policy",
    [
        ExecutionPolicy(preset="read-only", network="off"),
        ExecutionPolicy(preset="ask", network="on"),
        ExecutionPolicy(preset="project", network="off"),
    ],
    ids=["preset", "network", "other-preset"],
)
async def test_a_change_before_the_first_message_starts_a_new_thread(
    tmp_path: Path, policy: ExecutionPolicy
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        await adapter.configure(info.session_id, policy=policy)
        await say(adapter, stream, info, fake, "first")  # no failure
        assert fake.received("thread/resume") == []  # nothing to resume
        assert len(fake.received("thread/start")) == 2
        (notice,) = again_notices(stream)
        assert notice.data["previous_native_id"] == info.native_id
        assert notice.data["native_id"] != info.native_id
        assert notice.data["nothing_lost"] is True
        sent = fake.received("turn/start")
        assert [s["threadId"] for s in sent] == [notice.data["native_id"]]
        # the new thread has a record now: a later change resumes it
        await adapter.configure(
            info.session_id, policy=ExecutionPolicy(preset="ask", network="off")
        )
        await say(adapter, stream, info, fake, "second")
        (resume,) = fake.received("thread/resume")
        assert resume["threadId"] == notice.data["native_id"]
        assert len(again_notices(stream)) == 1
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
@pytest.mark.skipif(ON_WINDOWS, reason="SIGKILL is POSIX")
async def test_an_app_server_that_ended_before_the_first_turn_is_replaced_by_a_new_thread(
    tmp_path: Path,
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        os.kill(server_pids(fake)[0], signal.SIGKILL)  # type: ignore[attr-defined,unused-ignore]
        await wait_until(
            lambda: any(e.kind == "error" or e.kind == "notice" for e in stream.seen),
            what="the process's end",
        )
        await say(adapter, stream, info, fake, "after the crash")
        assert fake.received("thread/resume") == []
        (notice,) = again_notices(stream)
        assert notice.data["nothing_lost"] is True
        assert len(server_pids(fake)) == 2
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_a_first_turn_that_timed_out_is_asked_again_on_a_thread_that_works(
    tmp_path: Path,
) -> None:
    # Codex did not answer turn/start, so the process was closed; it may or may not have
    # written the thread's record, so the thread is resumed first, and replaced if it has none
    fake, adapter, info, stream = await opened(
        tmp_path,
        environment={"FAKE_CODEX_NEVER_ONCE": "turn/start"},
        request_timeout=0.5,
    )
    try:
        with pytest.raises(AdapterError, match="did not answer"):
            await adapter.send(info.session_id, turn("lost"))
        await say(adapter, stream, info, fake, "again")
        (resume,) = fake.received("thread/resume")
        assert resume["threadId"] == info.native_id  # tried: it may have had a record
        (notice,) = again_notices(stream)
        assert notice.data["previous_native_id"] == info.native_id
        assert notice.data["nothing_lost"] is False  # a turn had been asked of it
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_a_session_that_never_had_a_turn_is_started_again_after_a_service_restart(
    tmp_path: Path,
) -> None:
    fake = FakeCodex(tmp_path)
    first = await fake.adapter.start(spec(tmp_path), secrets())
    await fake.adapter.close(first.session_id)
    # the next service has only the native ID: the thread has no record to resume
    later = FakeCodex(tmp_path)
    info = await later.adapter.resume(first.native_id, spec(tmp_path), secrets())
    try:
        assert info.native_id != first.native_id  # reported: the core keeps the new one
        assert [r["threadId"] for r in later.received("thread/resume")] == [
            first.native_id
        ]
        stream = Stream(later.adapter, info.session_id)
        await say(later.adapter, stream, info, later, "now it has a turn")
        (notice,) = again_notices(stream)
        assert notice.data["previous_native_id"] == first.native_id
        assert notice.data["native_id"] == info.native_id
        assert notice.data["nothing_lost"] is False  # the new service cannot know
    finally:
        await later.adapter.close(info.session_id)
        cleanup(later)
        cleanup(fake)


@scenario
async def test_a_thread_that_had_a_turn_and_is_gone_is_still_reported_as_gone(
    tmp_path: Path,
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        await say(adapter, stream, info, fake, "one")
        (fake.state / "threads.json").write_text("{}")  # Codex's record was deleted
        await adapter.configure(
            info.session_id, policy=ExecutionPolicy(preset="read-only", network="off")
        )
        with pytest.raises(AdapterError, match="no longer holds"):
            await adapter.send(info.session_id, turn("two"))
        assert again_notices(stream) == []  # nothing was started in its place
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_a_thread_with_no_turn_cannot_be_forked(tmp_path: Path) -> None:
    fake, adapter, info, _stream = await opened(tmp_path)
    try:
        with pytest.raises(AdapterError, match="no longer holds"):
            await adapter.fork(info.native_id, spec(tmp_path), secrets())
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)
