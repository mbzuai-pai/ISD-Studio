"""The Codex adapter against a fake ``codex``: the contract, the stop ladder, the approvals.

The fake (``agent_bridge_fake_codex.py``) answers as A02 recorded Codex 0.160.1 to answer
(``tests/fixtures/agent/codex``) and is scripted per turn; no real ``codex`` starts here.
"""

import asyncio
import contextlib
from pathlib import Path

import pytest
from agent_bridge_codex_support import (
    FakeCodex,
    ask,
    cleanup,
    kinds,
    only,
    opened,
    recorded_groups,
    server_pids,
)
from agent_bridge_contract import (
    AdapterContract,
    Harness,
    turn,
)
from agent_bridge_process_support import (
    ON_WINDOWS,
    process_is_alive,
    scenario,
    wait_until,
)

from isd_agent_bridge import (
    ApprovalReply,
)


class TestCodexAdapterContract(AdapterContract):
    def make_harness(self, tmp_path: Path) -> Harness:
        return FakeCodex(tmp_path)


# -- the stop ladder (ADR 0002, section 3)


@scenario
async def test_a_running_command_is_stopped_by_closing_the_app_server(
    tmp_path: Path,
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        fake.play({"command": True, "seconds": 60})
        await adapter.send(info.session_id, turn("run it"))
        await stream.kind("command.started")
        await wait_until(lambda: bool(fake.events("command")), what="the command")
        child = int(fake.events("command")[0]["pid"])
        (first_server,) = server_pids(fake)
        if not ON_WINDOWS:
            await wait_until(
                lambda: child in recorded_groups(adapter, info.session_id),
                what="the record of the command's group",
            )

        await adapter.interrupt(info.session_id)

        ended = await stream.kind("turn.ended")
        assert ended.data["status"] == "interrupted"
        await wait_until(lambda: not process_is_alive(first_server), what="the exit")
        assert not process_is_alive(child)
        assert (
            fake.received("turn/interrupt") == []
        )  # the command's step: close, not interrupt
        assert adapter.registry.commands(info.session_id) == ()
        await asyncio.sleep(0.1)
        assert kinds(only(stream.seen, "turn.ended")) == ["turn.ended"]  # only once
        states = [e.data["state"] for e in only(stream.seen, "session.state")]
        assert states[-1] == "idle"  # not failed, not closed

        # the next message starts a new process and resumes the thread
        fake.next_turn_says("back again")
        await adapter.send(info.session_id, turn("again"))
        await stream.whole_turn()
        assert len(set(server_pids(fake))) == 2
        resumed = fake.received("thread/resume")
        assert [r["threadId"] for r in resumed] == [info.native_id]
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_a_turn_with_no_command_is_interrupted_not_killed(
    tmp_path: Path,
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        fake.next_turn_does_not_end()
        await adapter.send(info.session_id, turn("think"))
        await stream.kind("turn.started")
        await adapter.interrupt(info.session_id)
        ended = await stream.kind("turn.ended")
        assert ended.data["status"] == "interrupted"
        assert len(fake.received("turn/interrupt")) == 1
        assert len(set(server_pids(fake))) == 1
        assert process_is_alive(server_pids(fake)[0])  # the app-server stays
        # the turn ended by Codex's own turn/completed, not by the adapter
        assert ended.raw[0].get("method") == "turn/completed"
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_a_turn_that_does_not_end_after_the_interrupt_closes_the_app_server(
    tmp_path: Path,
) -> None:
    fake, adapter, info, stream = await opened(
        tmp_path,
        environment={"FAKE_CODEX_IGNORE_INTERRUPT": "1"},
        interrupt_grace=0.3,
    )
    try:
        fake.next_turn_does_not_end()
        await adapter.send(info.session_id, turn("think"))
        await stream.kind("turn.started")
        await adapter.interrupt(info.session_id)
        ended = await stream.kind("turn.ended")
        assert ended.data["status"] == "interrupted"
        assert ended.raw[0]["adapter"] == "codex"  # the adapter's own report
        assert len(fake.received("turn/interrupt")) == 1
        await wait_until(
            lambda: not process_is_alive(server_pids(fake)[0]), what="the exit"
        )
        assert [e.data["state"] for e in only(stream.seen, "session.state")][
            -1
        ] == "idle"
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@pytest.mark.skipif(ON_WINDOWS, reason="process groups and SIGTERM are POSIX")
@scenario
async def test_an_app_server_that_will_not_exit_is_killed_with_its_commands(
    tmp_path: Path,
) -> None:
    fake, adapter, info, stream = await opened(
        tmp_path,
        environment={"FAKE_CODEX_IGNORE_TERM": "1", "FAKE_CODEX_IGNORE_EOF": "1"},
        exit_grace=0.3,
    )
    try:
        fake.play({"command": True, "seconds": 60})
        await adapter.send(info.session_id, turn("run it"))
        await stream.kind("command.started")
        await wait_until(lambda: bool(fake.events("command")), what="the command")
        child = int(fake.events("command")[0]["pid"])
        await wait_until(
            lambda: child in recorded_groups(adapter, info.session_id),
            what="the record of the command's group",
        )
        await adapter.interrupt(info.session_id)
        assert (await stream.kind("turn.ended")).data["status"] == "interrupted"
        assert not process_is_alive(server_pids(fake)[0])
        assert not process_is_alive(child)  # its group was ended from the record
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@pytest.mark.skipif(ON_WINDOWS, reason="process groups are POSIX")
@pytest.mark.skipif(ON_WINDOWS, reason="process groups are POSIX")
@scenario
async def test_a_group_that_a_dead_app_server_left_is_kept_as_it_was_recorded(
    tmp_path: Path,
) -> None:
    # The first app-server dies with a command running. The next one in the same session
    # must not re-record that group: a new entry would carry the token and the time of
    # whatever has the group's ID by then, which is the check the entry exists for.
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        fake.play({"command": True, "seconds": 60, "die_after": 1.0})
        await adapter.send(info.session_id, turn("run it"))
        await wait_until(lambda: bool(fake.events("command")), what="the command")
        child = int(fake.events("command")[0]["pid"])
        await wait_until(
            lambda: child in recorded_groups(adapter, info.session_id),
            what="the record of the command's group",
        )
        (before,) = adapter.registry.commands(info.session_id)
        assert before.leader is not None  # its leader was alive when it was recorded
        assert (await stream.kind("turn.ended")).data["status"] == "failed"
        assert process_is_alive(child)  # the command outlived its app-server
        assert adapter.registry.commands(info.session_id) == (before,)

        fake.next_turn_says("recovered")
        await adapter.send(info.session_id, turn("again"))
        await stream.whole_turn()
        assert adapter.registry.commands(info.session_id) == (before,)  # the same entry
        # a stop reports a group that outlived a clean exit and does not end it (ADR 0002,
        # section 3 leaves that to the adapter); the close of the session ends it, because
        # it still passes the check that it is the group that was recorded
        await adapter.close(info.session_id)
        assert not process_is_alive(child)
        assert adapter.registry.commands(info.session_id) == ()
    finally:
        with contextlib.suppress(
            Exception
        ):  # closed above, unless the test failed first
            await adapter.close(info.session_id)
        cleanup(fake)


@pytest.mark.skipif(ON_WINDOWS, reason="process groups are POSIX")
@scenario
async def test_the_group_of_an_approved_command_is_found_before_its_process_id_is_known(
    tmp_path: Path,
) -> None:
    # Codex 0.160.1 reports processId first on item/completed, so the group of a command
    # that was approved and is running is found by looking at the app-server's children.
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        request = await ask(
            fake, adapter, info, stream, {"ask": "command", "then_run": 60}
        )
        await adapter.reply(
            ApprovalReply(approval_id=request.approval_id, option="allow-once")
        )
        await wait_until(lambda: bool(fake.events("command")), what="the command")
        child = int(fake.events("command")[0]["pid"])
        await wait_until(
            lambda: child in recorded_groups(adapter, info.session_id),
            what="the record of the command's group",
        )
        await adapter.interrupt(info.session_id)
        assert (await stream.kind("turn.ended")).data["status"] == "interrupted"
        assert not process_is_alive(child)
        assert fake.received("turn/interrupt") == []
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_a_command_that_waits_for_approval_is_not_a_running_command(
    tmp_path: Path,
) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        await ask(fake, adapter, info, stream, {"ask": "command"}, {"hang": True})
        await adapter.interrupt(info.session_id)
        ended = await stream.kind("turn.ended")
        assert ended.data["status"] == "interrupted"
        # the request was refused, then the turn interrupted: no process was closed
        assert fake.events("answered")[0]["decision"] == "cancel"
        assert len(set(server_pids(fake))) == 1
        assert process_is_alive(server_pids(fake)[0])
    finally:
        await adapter.close(info.session_id)
        cleanup(fake)


@scenario
async def test_closing_with_a_command_running_ends_the_command(tmp_path: Path) -> None:
    fake, adapter, info, stream = await opened(tmp_path)
    try:
        fake.play({"command": True, "seconds": 60})
        await adapter.send(info.session_id, turn("run it"))
        await stream.kind("command.started")
        await wait_until(lambda: bool(fake.events("command")), what="the command")
        child = int(fake.events("command")[0]["pid"])
        await adapter.close(info.session_id)
        assert not process_is_alive(child)
        assert not process_is_alive(server_pids(fake)[0])
        assert adapter.registry.commands(info.session_id) == ()
    finally:
        cleanup(fake)
