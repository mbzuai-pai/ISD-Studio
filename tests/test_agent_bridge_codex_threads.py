"""A Codex thread is resumable only after its first turn (review of pull request 174, N1).

Codex 0.160.1 writes a thread's record at the thread's first turn. Before that, ``thread/resume``
answers "no rollout found", so a restart before the first message, which choosing a preset or a
network is the ordinary way to cause, lost the session: every later message said "the runtime no
longer holds that session". Until a thread has had a turn, a restart starts a new thread and
says so; after one, a thread that is gone is still reported as gone. Codex answers the same for
a thread that was deleted, so after a service restart the adapter tells the two apart by a mark
it writes when it starts a thread and removes before it asks for the thread's first turn
(ADR 0002, section 11: a session the runtime no longer has opens read-only). The fake has the behaviour
(``threads.json`` marks a thread with a turn).
"""

import asyncio
import os
import signal
import sys
import threading
from pathlib import Path
from typing import Any

import pytest
from agent_bridge_codex_support import (
    FakeCodex,
    answer_within,
    cleanup,
    every_preset,
    opened,
    server_pids,
)
from agent_bridge_contract import Stream, secrets, spec, turn
from agent_bridge_process_support import ON_WINDOWS, scenario, wait_until

from isd_agent_bridge import AdapterError, BridgeEvent, ExecutionPolicy
from isd_agent_bridge.codex.rpc import AppServer
from isd_agent_bridge.codex.unused import UnusedThreads


def again_notices(stream: Any) -> list[BridgeEvent]:
    return [
        e
        for e in stream.seen
        if e.kind == "notice" and e.data.get("code") == "thread-started-again"
    ]


def marks(fake: Any) -> list[str]:
    """The native IDs the adapter has a mark for, in its data folder."""
    directory = fake.adapter.threads.directory
    if not directory.exists():
        return []
    return sorted(p.name for p in directory.iterdir() if not p.name.startswith("."))


async def restarted(native_id: str, tmp_path: Path) -> tuple[Any, Any]:
    """A new service, with the same data folder and the same Codex state, resumes a thread."""
    later = FakeCodex(tmp_path)
    try:
        info = await later.adapter.resume(native_id, spec(tmp_path), secrets())
    except BaseException:
        cleanup(later)
        raise
    return later, info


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
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, policy: ExecutionPolicy
) -> None:
    every_preset(monkeypatch)  # "project" is reported only where it was tried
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
        tmp_path, environment={"FAKE_CODEX_NEVER_ONCE": "turn/start"}
    )
    try:
        answer_within(adapter, info.session_id, 0.5)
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
async def test_a_thread_with_no_turn_is_started_again_after_a_service_restart(
    tmp_path: Path,
) -> None:
    fake = FakeCodex(tmp_path)
    first = await fake.adapter.start(spec(tmp_path), secrets())
    assert marks(fake) == [first.native_id]  # written at thread/start
    await fake.adapter.close(first.session_id)
    assert marks(fake) == [first.native_id]  # a close does not end the thread
    # the next service has only the native ID: the thread has no record to resume
    later, info = await restarted(first.native_id, tmp_path)
    try:
        assert info.native_id != first.native_id  # reported: the core keeps the new one
        # resume is always tried first
        assert [r["threadId"] for r in later.received("thread/resume")] == [
            first.native_id
        ]
        assert len(later.received("thread/start")) == 2  # the first service's and this
        assert marks(later) == [info.native_id]  # the new thread has had no turn either
        stream = Stream(later.adapter, info.session_id)
        await say(later.adapter, stream, info, later, "now it has a turn")
        (notice,) = again_notices(stream)
        assert notice.data["previous_native_id"] == first.native_id
        assert notice.data["native_id"] == info.native_id
        assert (
            notice.data["nothing_lost"] is True
        )  # the mark says no turn was ever asked
        assert marks(later) == []
    finally:
        await later.adapter.close(info.session_id)
        cleanup(later)
        cleanup(fake)


@scenario
async def test_a_restart_before_the_first_turn_can_be_repeated(tmp_path: Path) -> None:
    fake = FakeCodex(tmp_path)
    first = await fake.adapter.start(spec(tmp_path), secrets())
    await fake.adapter.close(first.session_id)
    second_service, second = await restarted(first.native_id, tmp_path)
    await second_service.adapter.close(second.session_id)
    third_service, third = await restarted(second.native_id, tmp_path)
    try:
        assert len({first.native_id, second.native_id, third.native_id}) == 3
        assert marks(third_service) == [third.native_id]  # one mark: the thread in use
    finally:
        await third_service.adapter.close(third.session_id)
        for fake_one in (third_service, second_service, fake):
            cleanup(fake_one)


@scenario
async def test_a_thread_that_had_a_turn_is_resumed_after_a_service_restart(
    tmp_path: Path,
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    assert marks(fake) == [info.native_id]
    await say(adapter, stream, info, fake, "one")
    await wait_until(lambda: marks(fake) == [], what="the mark of a thread with a turn")
    await adapter.close(info.session_id)
    later, again = await restarted(info.native_id, tmp_path)
    try:
        assert again.native_id == info.native_id  # its own record is resumed
        assert len(later.received("thread/resume")) == 1
        assert len(later.received("thread/start")) == 1  # the first service's only
        assert marks(later) == []
        stream = Stream(later.adapter, again.session_id)
        await say(later.adapter, stream, again, later, "two")
        assert again_notices(stream) == []
    finally:
        await later.adapter.close(again.session_id)
        cleanup(later)
        cleanup(fake)


@scenario
async def test_a_deleted_thread_is_not_replaced_after_a_service_restart(
    tmp_path: Path,
) -> None:
    # ADR 0002, section 11: a session that the runtime no longer holds opens read-only,
    # and an empty thread never takes the place of a conversation
    fake, adapter, info, stream = await opened(tmp_path)
    await say(adapter, stream, info, fake, "one")
    await adapter.close(info.session_id)
    (fake.state / "threads.json").write_text("{}")  # Codex's record was deleted
    later = FakeCodex(tmp_path)
    try:
        with pytest.raises(AdapterError, match="no longer holds"):
            await later.adapter.resume(info.native_id, spec(tmp_path), secrets())
        assert len(later.received("thread/resume")) == 1  # it was tried
        assert len(later.received("thread/start")) == 1  # the first service's only
        assert marks(later) == []
    finally:
        cleanup(later)
        cleanup(fake)


@scenario
async def test_a_thread_whose_mark_is_missing_is_not_replaced(tmp_path: Path) -> None:
    # a mark that is lost, or that never could be written, gives read-only: the safe side
    fake = FakeCodex(tmp_path)
    first = await fake.adapter.start(spec(tmp_path), secrets())
    await fake.adapter.close(first.session_id)
    (fake.adapter.threads.directory / first.native_id).unlink()
    later = FakeCodex(tmp_path)
    try:
        with pytest.raises(AdapterError, match="no longer holds"):
            await later.adapter.resume(first.native_id, spec(tmp_path), secrets())
        assert len(later.received("thread/start")) == 1  # the first service's only
    finally:
        cleanup(later)
        cleanup(fake)


@scenario
@pytest.mark.parametrize(
    "damage",
    ["other-id", "empty", "extra-text", "directory", "link", "not-text", "group-write"],
)
async def test_a_mark_that_cannot_be_trusted_is_the_same_as_none(
    tmp_path: Path, damage: str
) -> None:
    if damage == "group-write" and sys.platform == "win32":
        pytest.skip("POSIX file modes")
    if damage == "link" and sys.platform == "win32":
        pytest.skip("links need a privilege there")
    fake = FakeCodex(tmp_path)
    first = await fake.adapter.start(spec(tmp_path), secrets())
    await fake.adapter.close(first.session_id)
    mark = fake.adapter.threads.directory / first.native_id
    if damage == "other-id":
        mark.write_text("00000000-0000-4000-8000-000000000001")
    elif damage == "empty":
        mark.write_text("")
    elif damage == "extra-text":
        mark.write_text(first.native_id + "\n")  # the ID and nothing else
    elif damage == "directory":
        mark.unlink()
        mark.mkdir()
    elif damage == "link":
        elsewhere = tmp_path / "elsewhere"
        elsewhere.write_text(first.native_id)
        mark.unlink()
        mark.symlink_to(elsewhere)
    elif damage == "not-text":
        mark.write_bytes(b"\xff\xfe\x00")
    else:
        mark.chmod(0o660)
    later = FakeCodex(tmp_path)
    try:
        with pytest.raises(AdapterError, match="no longer holds"):
            await later.adapter.resume(first.native_id, spec(tmp_path), secrets())
        assert len(later.received("thread/start")) == 1  # the first service's only
    finally:
        cleanup(later)
        cleanup(fake)


@scenario
async def test_a_mark_that_could_not_be_written_means_read_only_after_a_restart(
    tmp_path: Path,
) -> None:
    fake = FakeCodex(tmp_path)
    # the folder of the marks is a file: nothing can be written there
    (tmp_path / "data" / "run").mkdir(parents=True, exist_ok=True)
    (tmp_path / "data" / "run" / "codex-unused-threads").write_text("in the way")
    first = await fake.adapter.start(
        spec(tmp_path), secrets()
    )  # the session still works
    await fake.adapter.close(first.session_id)
    later = FakeCodex(tmp_path)
    try:
        with pytest.raises(AdapterError, match="no longer holds"):
            await later.adapter.resume(first.native_id, spec(tmp_path), secrets())
        assert len(later.received("thread/start")) == 1  # the first service's only
    finally:
        cleanup(later)
        cleanup(fake)


def turn_marks(tmp_path: Path) -> dict[str, str]:
    """Make the fake log which marks there are at each ``turn/start``."""
    folder = tmp_path / "data" / "run" / "codex-unused-threads"
    return {"FAKE_CODEX_MARKS": str(folder)}


async def assert_read_only_after_a_restart(native_id: str, tmp_path: Path) -> None:
    started = FakeCodex(tmp_path).received("thread/start")
    with pytest.raises(AdapterError, match="no longer holds"):
        await restarted(native_id, tmp_path)
    assert FakeCodex(tmp_path).received("thread/start") == started  # no empty thread


@scenario
async def test_the_mark_is_gone_when_codex_is_asked_for_the_first_turn(
    tmp_path: Path,
) -> None:
    fake, adapter, info, stream = await opened(
        tmp_path, environment=turn_marks(tmp_path)
    )
    try:
        assert marks(fake) == [info.native_id]
        await say(adapter, stream, info, fake, "one")
        (seen,) = fake.events("marks")
        assert seen["names"] == []  # removed before the request, not after its answer
        assert marks(fake) == []
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_a_refused_first_turn_writes_the_mark_again(tmp_path: Path) -> None:
    fake, adapter, info, stream = await opened(
        tmp_path,
        environment={**turn_marks(tmp_path), "FAKE_CODEX_REFUSE_ONCE": "turn/start"},
    )
    try:
        with pytest.raises(AdapterError, match="refused"):
            await adapter.send(info.session_id, turn("no"))
        assert marks(fake) == [info.native_id]  # no turn began
        await say(adapter, stream, info, fake, "yes")
        assert [seen["names"] for seen in fake.events("marks")] == [[], []]
        assert marks(fake) == []
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_a_refused_later_turn_writes_no_mark(tmp_path: Path) -> None:
    fake, adapter, info, stream = await opened(
        tmp_path, environment={"FAKE_CODEX_REFUSE_ONCE": "turn/start"}
    )
    marker = fake.state / "refuse-once-turn-start"
    marker.write_text("not this one")
    try:
        await say(adapter, stream, info, fake, "one")
        marker.unlink()
        with pytest.raises(AdapterError, match="refused"):
            await adapter.send(info.session_id, turn("two"))
        assert marks(fake) == []  # the thread has had a turn
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_a_close_while_the_mark_is_removed_sends_no_turn(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake, adapter, info, _ = await opened(tmp_path)
    removing, go_on = threading.Event(), threading.Event()
    clear = UnusedThreads.clear

    def slow_clear(self: UnusedThreads, native_id: str) -> None:
        removing.set()
        go_on.wait(10)
        clear(self, native_id)

    monkeypatch.setattr(UnusedThreads, "clear", slow_clear)
    try:
        sending = asyncio.create_task(adapter.send(info.session_id, turn("late")))
        assert await asyncio.to_thread(removing.wait, 10)
        closing = asyncio.create_task(adapter.close(info.session_id))
        await asyncio.sleep(0.05)  # the close is under way
        go_on.set()
        with pytest.raises(AdapterError, match="closed"):
            await sending
        await closing
        assert fake.received("turn/start") == []
    finally:
        go_on.set()
        cleanup(fake)


@scenario
async def test_a_deleted_fork_is_not_replaced_by_an_empty_thread(
    tmp_path: Path,
) -> None:
    # Codex writes a fork's record at the fork, with the source's history in it, so a fork
    # that has had no turn of its own is not a thread with nothing in it (round 3, F1)
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        await say(adapter, stream, info, fake, "one")
        forked = await adapter.fork(info.native_id, spec(tmp_path), secrets())
        (fake.state / "threads.json").write_text("{}")  # Codex's record was deleted
        await adapter.configure(
            forked.session_id, policy=ExecutionPolicy(preset="ask", network="on")
        )
        started = len(fake.received("thread/start"))
        with pytest.raises(AdapterError, match="no longer holds"):
            await adapter.send(forked.session_id, turn("two"))
        assert len(fake.received("thread/start")) == started
        await adapter.close(forked.session_id)
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_a_fork_of_a_session_with_no_turn_says_there_is_nothing_to_fork(
    tmp_path: Path,
) -> None:
    fake, adapter, info, _ = await opened(tmp_path)
    later = None
    try:
        with pytest.raises(AdapterError, match="nothing to fork yet"):
            await adapter.fork(info.native_id, spec(tmp_path), secrets())
        await adapter.close(info.session_id)
        later = FakeCodex(tmp_path)  # after a service restart the mark still says so
        with pytest.raises(AdapterError, match="nothing to fork yet"):
            await later.adapter.fork(info.native_id, spec(tmp_path), secrets())
        with pytest.raises(AdapterError, match="no longer holds"):
            await later.adapter.fork("never-heard-of-it", spec(tmp_path), secrets())
    finally:
        if later is not None:
            cleanup(later)
        cleanup(fake)


@scenario
async def test_a_refused_first_turn_leaves_nothing_that_could_be_lost(
    tmp_path: Path,
) -> None:
    fake, adapter, info, stream = await opened(
        tmp_path, environment={"FAKE_CODEX_REFUSE_ONCE": "turn/start"}
    )
    try:
        with pytest.raises(AdapterError, match="refused"):
            await adapter.send(info.session_id, turn("one"))
        await adapter.configure(
            info.session_id, policy=ExecutionPolicy(preset="ask", network="on")
        )
        await say(adapter, stream, info, fake, "two")
        assert fake.received("thread/resume") == []  # known to have no record
        (notice,) = again_notices(stream)
        assert notice.data["nothing_lost"] is True
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_a_send_cancelled_while_the_mark_is_written_back_leaves_it_to_the_next(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake, adapter, info, stream = await opened(
        tmp_path, environment={"FAKE_CODEX_REFUSE_ONCE": "turn/start"}
    )
    writing, go_on = threading.Event(), threading.Event()
    mark = UnusedThreads.mark

    def slow_mark(self: UnusedThreads, native_id: str) -> bool:
        writing.set()
        go_on.wait(10)
        return mark(self, native_id)

    monkeypatch.setattr(UnusedThreads, "mark", slow_mark)  # the write back only
    try:
        first = asyncio.create_task(adapter.send(info.session_id, turn("one")))
        assert await asyncio.to_thread(writing.wait, 10)  # refused, writing it back
        first.cancel()
        with pytest.raises(asyncio.CancelledError):
            await first
        fake.next_turn_says("two")
        second = asyncio.create_task(adapter.send(info.session_id, turn("two")))
        await asyncio.sleep(0.3)
        assert len(fake.received("turn/start")) == 1  # it waits for the write to end
        go_on.set()
        await second
        await stream.whole_turn()
        assert marks(fake) == []  # the thread has a turn
    finally:
        go_on.set()
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_a_send_cancelled_while_the_mark_is_removed_is_removed_by_the_next(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    removing, go_on = threading.Event(), threading.Event()
    clear = UnusedThreads.clear

    def slow_clear(self: UnusedThreads, native_id: str) -> None:
        removing.set()
        go_on.wait(10)
        clear(self, native_id)

    monkeypatch.setattr(UnusedThreads, "clear", slow_clear)
    try:
        first = asyncio.create_task(adapter.send(info.session_id, turn("one")))
        assert await asyncio.to_thread(removing.wait, 10)
        first.cancel()
        with pytest.raises(asyncio.CancelledError):
            await first
        fake.next_turn_says("two")
        second = asyncio.create_task(adapter.send(info.session_id, turn("two")))
        await asyncio.sleep(0.3)
        assert fake.received("turn/start") == []  # not before the mark is gone
        go_on.set()
        await second
        await stream.whole_turn()
        assert marks(fake) == []
    finally:
        go_on.set()
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_a_thread_whose_first_turn_was_refused_is_started_again_after_a_restart(
    tmp_path: Path,
) -> None:
    fake, adapter, info, _ = await opened(
        tmp_path, environment={"FAKE_CODEX_REFUSE_ONCE": "turn/start"}
    )
    with pytest.raises(AdapterError, match="refused"):
        await adapter.send(info.session_id, turn("no"))
    await adapter.close(info.session_id)
    later, again = await restarted(info.native_id, tmp_path)
    try:
        assert again.native_id != info.native_id
        stream = Stream(later.adapter, again.session_id)
        await say(later.adapter, stream, again, later, "now")
        (notice,) = again_notices(stream)
        assert notice.data["nothing_lost"] is True
    finally:
        await later.adapter.close(again.session_id)
        cleanup(later)
        cleanup(fake)


@scenario
@pytest.mark.parametrize(
    ("switch", "message"),
    [("FAKE_CODEX_NEVER", "did not answer"), ("FAKE_CODEX_DIE_ON", "process ended")],
    ids=["timed-out", "process-ended"],
)
async def test_a_first_turn_that_was_not_answered_leaves_no_mark(
    tmp_path: Path, switch: str, message: str
) -> None:
    # a turn may have begun, so the thread is no longer known to have had none
    fake, adapter, info, _ = await opened(tmp_path, environment={switch: "turn/start"})
    try:
        answer_within(adapter, info.session_id, 0.5)
        with pytest.raises(AdapterError, match=message):
            await adapter.send(info.session_id, turn("lost"))
        assert marks(fake) == []
        await adapter.close(info.session_id)
        await assert_read_only_after_a_restart(info.native_id, tmp_path)
    finally:
        cleanup(fake)


class Died(BaseException):
    """The service ends here: nothing after this line of it runs."""


@scenario
async def test_a_crash_after_the_mark_is_removed_and_before_the_turn_opens_read_only(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake, adapter, info, _ = await opened(tmp_path)
    request = AppServer.request

    async def die_at_the_turn(
        self: AppServer, method: str, *args: Any, **kwargs: Any
    ) -> Any:
        if method == "turn/start":
            raise Died
        return await request(self, method, *args, **kwargs)

    monkeypatch.setattr(AppServer, "request", die_at_the_turn)
    try:
        with pytest.raises(Died):
            await adapter.send(info.session_id, turn("never sent"))
        assert fake.received("turn/start") == []
        assert marks(fake) == []
        monkeypatch.undo()
        await adapter.close(info.session_id)
        await assert_read_only_after_a_restart(info.native_id, tmp_path)
    finally:
        cleanup(fake)


@scenario
async def test_a_message_that_cannot_be_sent_leaves_the_mark(tmp_path: Path) -> None:
    fake, adapter, info, _ = await opened(tmp_path)
    try:
        bad = turn("text").model_copy(update={"mentions": [(0, 99, "outside")]})
        with pytest.raises(AdapterError, match="outside the message"):
            await adapter.send(info.session_id, bad)
        assert fake.received("turn/start") == []
        assert marks(fake) == [info.native_id]
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_a_mark_that_could_not_be_removed_is_harmless_while_the_thread_is_there(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # the turn goes on; the thread has its record, so the resume works, is not replaced,
    # and clears the mark
    fake, adapter, info, stream = await opened(tmp_path)
    monkeypatch.setattr(UnusedThreads, "clear", lambda self, native_id: None)
    await say(adapter, stream, info, fake, "one")
    assert marks(fake) == [info.native_id]  # the removal never happened
    await adapter.close(info.session_id)
    monkeypatch.undo()
    later, again = await restarted(info.native_id, tmp_path)
    try:
        assert again.native_id == info.native_id
        assert len(later.received("thread/start")) == 1  # the first service's only
        assert marks(later) == []  # a resume that worked removes what is left
        stream = Stream(later.adapter, again.session_id)
        await say(later.adapter, stream, again, later, "two")
        assert again_notices(stream) == []
    finally:
        await later.adapter.close(again.session_id)
        cleanup(later)
        cleanup(fake)


@scenario
@pytest.mark.skipif(
    sys.platform == "win32" or os.geteuid() == 0, reason="needs a folder that refuses"
)
async def test_a_removal_the_system_refuses_lets_the_turn_go_on(tmp_path: Path) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    folder = adapter.threads.directory
    folder.chmod(0o500)
    try:
        await say(adapter, stream, info, fake, "one")
        assert marks(fake) == [info.native_id]
        assert len(fake.received("turn/start")) == 1
    finally:
        folder.chmod(0o700)
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_a_mark_that_stayed_does_not_replace_a_thread_deleted_after_a_resume(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # the removal failed; a resume that worked removed the mark; the thread is then deleted
    fake, adapter, info, stream = await opened(tmp_path)
    monkeypatch.setattr(UnusedThreads, "clear", lambda self, native_id: None)
    await say(adapter, stream, info, fake, "one")
    await adapter.close(info.session_id)
    monkeypatch.undo()
    later, again = await restarted(info.native_id, tmp_path)
    await later.adapter.close(again.session_id)
    (fake.state / "threads.json").write_text("{}")
    last = FakeCodex(tmp_path)
    try:
        with pytest.raises(AdapterError, match="no longer holds"):
            await last.adapter.resume(info.native_id, spec(tmp_path), secrets())
        assert len(last.received("thread/start")) == 1  # the first service's only
    finally:
        for fake_one in (last, later, fake):
            cleanup(fake_one)


@scenario
@pytest.mark.skipif(sys.platform == "win32", reason="POSIX file modes")
async def test_a_mark_holds_the_native_id_and_nothing_else_for_its_owner_only(
    tmp_path: Path,
) -> None:
    fake = FakeCodex(tmp_path)
    first = await fake.adapter.start(spec(tmp_path), secrets())
    try:
        directory = fake.adapter.threads.directory
        mark = directory / first.native_id
        assert mark.read_text(encoding="utf-8") == first.native_id
        assert mark.stat().st_mode & 0o777 == 0o600
        assert directory.stat().st_mode & 0o777 == 0o700
        assert directory.parent.stat().st_mode & 0o777 == 0o700
        assert [p.name for p in directory.iterdir()] == [
            first.native_id
        ]  # no leftovers
    finally:
        await fake.adapter.close(first.session_id)
        cleanup(fake)


@scenario
async def test_a_thread_started_in_place_of_another_takes_its_mark(
    tmp_path: Path,
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        assert marks(fake) == [info.native_id]
        await adapter.configure(
            info.session_id, policy=ExecutionPolicy(preset="read-only", network="off")
        )
        await say(adapter, stream, info, fake, "first")
        (notice,) = again_notices(stream)
        assert notice.data["previous_native_id"] == info.native_id
        await wait_until(lambda: marks(fake) == [], what="the marks of used threads")
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_a_fork_has_no_mark(tmp_path: Path) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        await say(adapter, stream, info, fake, "one")
        await wait_until(lambda: marks(fake) == [], what="the mark of a used thread")
        forked = await adapter.fork(info.native_id, spec(tmp_path), secrets())
        try:
            assert forked.native_id != info.native_id
            assert marks(fake) == []
        finally:
            await adapter.close(forked.session_id)
    finally:
        await adapter.close(info.session_id)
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
