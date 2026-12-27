"""The fake adapter holds the contract every adapter holds, and keeps its own promises."""

import asyncio
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pytest
from agent_bridge_contract import (
    PROJECT,
    AdapterContract,
    Harness,
    Stream,
    contract,
    secrets,
    spec,
    turn,
)

from isd_agent_bridge import (
    AdapterError,
    AgentAdapter,
    ApprovalKind,
    ApprovalReply,
    ApprovalRequest,
    Capabilities,
    ExecutionPolicy,
    UnknownApprovalError,
    UnknownSessionError,
)
from isd_agent_bridge.fake import (
    Ask,
    Fail,
    FakeAdapter,
    Hang,
    RunCommand,
    Say,
    StartCommand,
    default_capabilities,
)
from isd_workspace_protocol import ResourceRef


class FakeHarness:
    def __init__(self, adapter: FakeAdapter) -> None:
        self.adapter = adapter

    def next_turn_says(self, text: str) -> None:
        self.adapter.script(Say(text))

    def next_turn_asks(self, kind: ApprovalKind) -> None:
        self.adapter.script(Ask(kind, "Allow it?"), Say("done"))

    def next_turn_does_not_end(self) -> None:
        self.adapter.script(Hang())

    def next_turn_runs_a_command(self) -> None:
        self.adapter.script(StartCommand("sleep 60"), Hang())

    def next_turn_leaves_a_command_running(self) -> None:
        self.adapter.script(StartCommand("sleep 60"), Say("it goes on"))

    async def command_is_under_way(self, session_id: str) -> None:
        pass  # it has no process to find


class TestFakeAdapterThatSteers(AdapterContract):
    def make_harness(self, tmp_path: Path) -> Harness:
        return FakeHarness(FakeAdapter())


class TestFakeAdapterThatTakesNoInputDuringATurn(AdapterContract):
    def make_harness(self, tmp_path: Path) -> Harness:
        caps = default_capabilities().model_copy(update={"mid_turn_input": "none"})
        return FakeHarness(FakeAdapter(capabilities=caps))


class TestFakeAdapterThatCannotFork(AdapterContract):
    def make_harness(self, tmp_path: Path) -> Harness:
        caps = default_capabilities().model_copy(update={"fork": False})
        return FakeHarness(FakeAdapter(capabilities=caps))


class TestFakeAdapterOnASystemWithoutProjectFullOrAllowlist(AdapterContract):
    def make_harness(self, tmp_path: Path) -> Harness:
        caps = default_capabilities().model_copy(
            update={
                "project_preset": False,
                "full_preset": False,
                "network_allowlist": False,
            }
        )
        return FakeHarness(FakeAdapter(capabilities=caps))


def test_the_fake_is_an_agent_adapter() -> None:
    adapter: AgentAdapter = FakeAdapter("fake-b")  # checked by mypy as well
    assert adapter.provider == "fake-b"


def capabilities_without(**changes: Any) -> Capabilities:
    return default_capabilities().model_copy(update=changes)


class TestFakeOnItsOwn:
    @contract
    async def test_a_turn_plays_the_script_queued_for_it(self, tmp_path: Path) -> None:
        fake = FakeAdapter()
        info = await fake.start(spec(tmp_path), secrets())
        stream = Stream(fake, info.session_id)
        fake.script(
            RunCommand("ls", output="a b", exit_code=0),
            Say("listed"),
        )
        await fake.send(info.session_id, turn("list"))
        kinds = [e.kind for e in await stream.whole_turn()]
        assert kinds == [
            "turn.started",
            "session.state",
            "command.started",
            "command.output",
            "command.ended",
            "message.delta",
            "message.completed",
            "turn.ended",
        ]

    @contract
    async def test_a_turn_with_no_script_echoes_the_persons_words(
        self, tmp_path: Path
    ) -> None:
        fake = FakeAdapter()
        info = await fake.start(spec(tmp_path), secrets())
        stream = Stream(fake, info.session_id)
        await fake.send(info.session_id, turn("good morning"))
        done = next(
            e for e in await stream.whole_turn() if e.kind == "message.completed"
        )
        assert done.data["text"] == "echo: good morning"

    @contract
    async def test_a_failing_turn_ends_failed_with_an_error_event(
        self, tmp_path: Path
    ) -> None:
        fake = FakeAdapter()
        info = await fake.start(spec(tmp_path), secrets())
        stream = Stream(fake, info.session_id)
        fake.script(Fail("the runtime said no"))
        await fake.send(info.session_id, turn("go"))
        events = await stream.whole_turn()
        assert events[-1].data["status"] == "failed"
        assert any(
            e.kind == "error" and e.data["message"] == "the runtime said no"
            for e in events
        )

    @contract
    async def test_a_change_applies_from_the_next_turn_not_the_running_one(
        self, tmp_path: Path
    ) -> None:
        fake = FakeAdapter()
        info = await fake.start(spec(tmp_path), secrets())
        stream = Stream(fake, info.session_id)
        fake.script(Hang())
        await fake.send(info.session_id, turn("one", "m1"))
        running = await stream.kind("turn.started")
        await fake.configure(
            info.session_id,
            model="fake-large",
            reasoning_effort="high",
            policy=ExecutionPolicy(preset="read-only", network="off"),
        )
        await fake.interrupt(info.session_id)
        await stream.kind("turn.ended")
        await fake.send(info.session_id, turn("two", "m2"))
        next_turn = await stream.kind("turn.started")
        assert (running.data["model"], running.data["preset"]) == (None, "ask")
        assert next_turn.data == {
            "model": "fake-large",
            "reasoning_effort": "high",
            "preset": "read-only",
            "network": "off",
        }

    @contract
    async def test_the_session_state_follows_the_turn(self, tmp_path: Path) -> None:
        fake = FakeAdapter()
        info = await fake.start(spec(tmp_path), secrets())
        stream = Stream(fake, info.session_id)
        fake.script(Ask("command", "Run it?"))
        await fake.send(info.session_id, turn("go"))
        asked = ApprovalRequest.model_validate(
            (await stream.kind("approval.requested")).data
        )
        await fake.reply(
            ApprovalReply(approval_id=asked.approval_id, option="allow-once")
        )
        await stream.kind("turn.ended")
        await stream.quiet_for(0.01)
        states = [e.data["state"] for e in stream.seen if e.kind == "session.state"]
        assert states == ["running", "awaiting-approval", "running", "idle"]

    @contract
    async def test_a_request_refused_by_a_stop_is_recorded_not_answered(
        self, tmp_path: Path
    ) -> None:
        fake = FakeAdapter()
        info = await fake.start(spec(tmp_path), secrets())
        stream = Stream(fake, info.session_id)
        fake.script(Ask("command", "Run it?"))
        await fake.send(info.session_id, turn("go"))
        asked = ApprovalRequest.model_validate(
            (await stream.kind("approval.requested")).data
        )
        await fake.interrupt(info.session_id)
        assert fake.refused == [asked.approval_id]
        assert fake.replies == []

    @contract
    async def test_a_request_offers_only_options_it_names(self, tmp_path: Path) -> None:
        fake = FakeAdapter()
        info = await fake.start(spec(tmp_path), secrets())
        stream = Stream(fake, info.session_id)
        fake.script(Ask("command", "Run it?"))
        await fake.send(info.session_id, turn("go"))
        asked = ApprovalRequest.model_validate(
            (await stream.kind("approval.requested")).data
        )
        with pytest.raises(AdapterError, match="does not offer"):
            await fake.reply(
                ApprovalReply(approval_id=asked.approval_id, option="always")
            )
        await fake.interrupt(info.session_id)

    @contract
    async def test_two_streams_of_one_session_both_see_every_event(
        self, tmp_path: Path
    ) -> None:
        fake = FakeAdapter()
        info = await fake.start(spec(tmp_path), secrets())
        first, second = Stream(fake, info.session_id), Stream(fake, info.session_id)
        await fake.send(info.session_id, turn("hi"))
        a, b = await first.whole_turn(), await second.whole_turn()
        assert [e.seq for e in a] == [e.seq for e in b]

    @contract
    async def test_events_before_the_stream_was_opened_are_not_replayed(
        self, tmp_path: Path
    ) -> None:
        fake = FakeAdapter()
        info = await fake.start(spec(tmp_path), secrets())
        await fake.send(info.session_id, turn("hi"))
        await asyncio.sleep(0.05)  # the turn is over
        late = Stream(fake, info.session_id)
        await late.quiet_for(0.05)
        # but for the notice of the start, which waits for the first who listens
        assert [e.data.get("code") for e in late.seen] == ["runtime-config"]
        second = Stream(fake, info.session_id)
        assert await second.quiet_for(0.05) == []

    @contract
    async def test_a_policy_the_system_cannot_give_is_refused(
        self, tmp_path: Path
    ) -> None:
        # Capabilities say what is on offer; the adapter does not widen it.
        for flag, policy in (
            ("network_allowlist", ExecutionPolicy(preset="ask", network="allowlist")),
            ("project_preset", ExecutionPolicy(preset="project", network="off")),
            ("full_preset", ExecutionPolicy(preset="full", network="on")),
        ):
            fake = FakeAdapter(capabilities=capabilities_without(**{flag: False}))
            wanted = spec(tmp_path).model_copy(update={"policy": policy})
            with pytest.raises(AdapterError):
                await fake.start(wanted, secrets())
            # nor later, by configure
            info = await fake.start(spec(tmp_path), secrets())
            with pytest.raises(AdapterError):
                await fake.configure(info.session_id, policy=policy)
            # what reached the adapter is recorded, refused or not, for the core's tests
            assert fake.started == [wanted, spec(tmp_path)]
            assert fake.configured == [policy]

    @contract
    async def test_a_model_it_does_not_list_is_refused(self, tmp_path: Path) -> None:
        fake = FakeAdapter()
        with pytest.raises(AdapterError):
            await fake.start(
                spec(tmp_path).model_copy(update={"model": "gpt-9"}), secrets()
            )

    @contract
    async def test_the_working_directory_is_the_absolute_project_root(
        self, tmp_path: Path
    ) -> None:
        with pytest.raises(AdapterError, match="absolute"):
            await FakeAdapter().start(
                spec(tmp_path).model_copy(
                    update={"working_directory": Path("project")}
                ),
                secrets(),
            )

    @contract
    async def test_what_the_runtime_holds_is_listed_by_folder(
        self, tmp_path: Path
    ) -> None:
        fake = FakeAdapter()
        mine = await fake.start(spec(tmp_path), secrets())
        elsewhere = tmp_path / "other"
        other = spec(tmp_path).model_copy(update={"working_directory": elsewhere})
        await fake.start(other, secrets())
        found = await fake.native_sessions(tmp_path)
        assert [item["native_id"] for item in found] == [mine.native_id]
        with pytest.raises(AdapterError, match="no longer holds"):
            await fake.resume("never-held", spec(tmp_path), secrets())

    @contract
    async def test_a_feature_it_lists_is_called(self, tmp_path: Path) -> None:
        fake = FakeAdapter()
        info = await fake.start(spec(tmp_path), secrets())
        assert await fake.call(info.session_id, "fake.echo", {"a": 1}) == {
            "feature": "fake.echo",
            "params": {"a": 1},
        }
        with pytest.raises(UnknownSessionError):
            await fake.call("nobody", "fake.echo", {})

    @contract
    async def test_sign_in_is_pending_until_the_person_finishes_it(
        self, tmp_path: Path
    ) -> None:
        fake = FakeAdapter()
        with pytest.raises(AdapterError):
            await fake.sign_in("chatgpt")
        started = await fake.sign_in("fake-key")
        assert (await fake.auth_status()).sign_in_pending == started["login_id"]
        await fake.sign_out()  # cancels the pending sign-in; the account stays
        status = await fake.auth_status()
        assert (status.state, status.sign_in_pending) == ("signed-in", None)
        await fake.sign_out()  # now it signs out
        assert (await fake.auth_status()).state == "signed-out"
        await fake.sign_in("fake-key")
        fake.complete_sign_in(error="the browser was closed")
        status = await fake.auth_status()
        assert (status.state, status.error) == ("signed-out", "the browser was closed")

    @contract
    async def test_the_clock_is_the_one_it_was_given(self, tmp_path: Path) -> None:
        moment = datetime(2026, 1, 2, 3, 4, tzinfo=UTC)
        fake = FakeAdapter(clock=lambda: moment)
        info = await fake.start(spec(tmp_path), secrets())
        stream = Stream(fake, info.session_id)
        await fake.send(info.session_id, turn("hi"))
        assert {e.at for e in await stream.whole_turn()} == {moment}
        assert info.created_at == moment

    @contract
    async def test_it_refuses_to_queue_what_it_cannot_play(
        self, tmp_path: Path
    ) -> None:
        with pytest.raises(ValueError, match="steers or takes no input"):
            FakeAdapter(capabilities=capabilities_without(mid_turn_input="queue"))

    @contract
    async def test_it_keeps_the_spec_a_session_was_started_with(
        self, tmp_path: Path
    ) -> None:
        fake = FakeAdapter()
        wanted = spec(tmp_path)
        info = await fake.start(wanted, secrets())
        assert fake.session_spec(info.session_id) == wanted
        assert info.project == ResourceRef(uri=PROJECT)

    @contract
    async def test_the_errors_it_raises_are_adapter_errors(
        self, tmp_path: Path
    ) -> None:
        fake = FakeAdapter()
        with pytest.raises(UnknownApprovalError):
            await fake.reply(ApprovalReply(approval_id="x", option="deny"))
        with pytest.raises(UnknownSessionError):
            await fake.interrupt("nobody")
        assert issubclass(UnknownApprovalError, AdapterError)
        assert issubclass(UnknownSessionError, AdapterError)
