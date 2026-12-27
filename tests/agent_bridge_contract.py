"""What every adapter must do, as tests that an adapter's harness runs (ADR 0002).

A runtime's own tests start from a subclass of ``AdapterContract`` and say how to make
a harness, an object that holds an adapter and can script what its next turn does::

    class TestFakeAdapter(AdapterContract):
        def make_harness(self, tmp_path: Path) -> Harness: ...

The fake adapter passes it in ``test_agent_bridge_fake.py``, and the Codex adapter will
pass it against a fake ``codex`` executable. Each test states the sentence of the ADR it
holds the adapter to. Nothing here depends on what an event's ``data`` holds beyond what
the ADR names (``approval.requested`` carries its request; ``turn.ended`` its status),
because the ADR leaves the rest to the adapters. Beside those it reads what an adapter
owes a panel without a runtime's help: the ``code`` of the notice of the runtime
configuration, and ``ended_by`` of a command that Studio ended.
"""

import asyncio
import functools
import json
from collections.abc import Callable, Coroutine
from datetime import timedelta
from pathlib import Path
from typing import Any, Protocol, get_args

import pytest
from pydantic import SecretStr

from isd_agent_bridge import (
    AdapterError,
    AgentAdapter,
    ApprovalKind,
    ApprovalReply,
    ApprovalRequest,
    BridgeEvent,
    EventKind,
    ExecutionPolicy,
    McpServer,
    PreparedTurn,
    SessionInfo,
    SessionSecrets,
    SessionSpec,
)
from isd_workspace_protocol import ResourceRef

PROJECT = "isd://6f1e2a40-3c5b-4d7e-8a19-0b2c4d6e8f10/"
SECRETS = ("contract-session-token", "contract-api-key", "contract-server-secret")


class Harness(Protocol):
    """An adapter, and the means to say what its next turn does."""

    @property
    def adapter(self) -> AgentAdapter: ...

    def next_turn_says(self, text: str) -> None:
        """The next turn answers with this message and ends."""

    def next_turn_asks(self, kind: ApprovalKind) -> None:
        """The next turn asks the person, waits for the answer, then ends."""

    def next_turn_does_not_end(self) -> None:
        """The next turn goes on until it is interrupted."""

    def next_turn_runs_a_command(self) -> None:
        """The next turn starts a command and waits for it.

        The command ends only when the runtime's process does: the runtime reports
        neither its end nor the turn's, so that a stop has to close the process.
        """

    def next_turn_leaves_a_command_running(self) -> None:
        """The next turn starts such a command and ends with it still running."""

    async def command_is_under_way(self, session_id: str) -> None:
        """Wait, after ``command.started``, until a stop or a close can say it ended it.

        An adapter says so only of a command it has found (ADR 0013), which may take it
        a moment longer than the announcement.
        """


def contract(
    test: Callable[..., Coroutine[Any, Any, None]],
) -> Callable[..., None]:
    """Run an async test body to its end, the way every test of the bridge does."""

    @functools.wraps(test)
    def run(self: Any, tmp_path: Path, **parameters: str) -> None:
        asyncio.run(test(self, tmp_path, **parameters))

    return run


class Stream:
    """Reads a session's event stream in the background and waits for events in it."""

    def __init__(self, adapter: AgentAdapter, session_id: str) -> None:
        self.seen: list[BridgeEvent] = []
        self.ended = False
        self._cursor = 0
        stream = adapter.events(session_id)  # at once: the stream is live
        self._task = asyncio.create_task(self._drain(stream))

    async def _drain(self, stream: Any) -> None:
        async for event in stream:
            self.seen.append(event)
        self.ended = True

    async def until(self, predicate: Callable[[BridgeEvent], bool]) -> BridgeEvent:
        """The next event that satisfies ``predicate``, after the ones already taken."""
        async with asyncio.timeout(5):
            while True:
                while self._cursor < len(self.seen):
                    event = self.seen[self._cursor]
                    self._cursor += 1
                    if predicate(event):
                        return event
                assert not self.ended, "the stream ended before that event came"
                await asyncio.sleep(0.001)

    async def kind(self, kind: EventKind) -> BridgeEvent:
        return await self.until(lambda event: event.kind == kind)

    async def whole_turn(self) -> list[BridgeEvent]:
        """Everything from the next ``turn.started`` to the turn's ``turn.ended``."""
        first = await self.kind("turn.started")
        last = await self.until(
            lambda e: e.kind == "turn.ended" and e.turn_id == first.turn_id
        )
        return [
            e for e in self.seen if first.seq <= e.seq <= last.seq
        ]  # the session's own events too

    async def quiet_for(self, seconds: float) -> list[BridgeEvent]:
        """What arrives in the next ``seconds``, without taking it from ``until``."""
        before = len(self.seen)
        await asyncio.sleep(seconds)
        return self.seen[before:]


def resolutions(stream: Stream) -> list[tuple[str, str, str]]:
    """How each request ended: an adapter says it, once, with why."""
    return [
        (e.data["approval_id"], e.data["source"], e.data["reason"])
        for e in stream.seen
        if e.kind == "approval.resolved"
    ]


def spec(tmp_path: Path) -> SessionSpec:
    return SessionSpec(
        project=ResourceRef(uri=PROJECT),
        working_directory=tmp_path,
        policy=ExecutionPolicy(preset="ask", network="off"),
        mcp_servers=[
            McpServer(name="isd", origin="studio", transport="stdio", command="isd")
        ],
    )


def secrets() -> SessionSecrets:
    token, key, server = SECRETS
    return SessionSecrets(
        session_token=SecretStr(token),
        credentials={"API_KEY": SecretStr(key)},
        server_secrets={"docs": SecretStr(server)},
    )


def made_by(event: BridgeEvent, provider: str) -> bool:
    """True if ``raw`` carries the marker of the adapter (ADR 0005, point 7)."""
    return any(entry.get("adapter") == provider for entry in event.raw)


def ends_of(stream: "Stream", started: BridgeEvent) -> list[BridgeEvent]:
    return [
        e
        for e in stream.seen
        if e.kind == "command.ended" and e.item_id == started.item_id
    ]


def turn(text: str, message_id: str = "m1") -> PreparedTurn:
    return PreparedTurn(
        message_id=message_id,
        text=text,
        mentions=[],
        context="",
        files=[],
        images=[],
    )


class AdapterContract:
    """Subclass as ``Test...`` and define ``make_harness``."""

    def make_harness(self, tmp_path: Path) -> Harness:
        raise NotImplementedError

    async def open(
        self, tmp_path: Path
    ) -> tuple[Harness, AgentAdapter, SessionInfo, Stream]:
        harness = self.make_harness(tmp_path)
        adapter = harness.adapter
        info = await adapter.start(spec(tmp_path), secrets())
        return harness, adapter, info, Stream(adapter, info.session_id)

    # ---- the runtime -------------------------------------------------------------

    @contract
    async def test_it_describes_the_runtime_it_drives(self, tmp_path: Path) -> None:
        adapter = self.make_harness(tmp_path).adapter
        status = await adapter.discover()
        assert status.provider == adapter.provider
        capabilities = await adapter.capabilities()
        assert set(capabilities.approval_kinds) <= set(get_args(ApprovalKind))
        models = await adapter.list_models()
        assert sum(model.default for model in models) <= 1
        assert (await adapter.auth_status()).state in {
            "signed-in",
            "signed-out",
            "unknown",
        }

    @contract
    async def test_a_feature_it_does_not_list_is_refused(self, tmp_path: Path) -> None:
        # Capabilities.features names what call() takes; nothing else is a feature.
        adapter = self.make_harness(tmp_path).adapter
        with pytest.raises(AdapterError):
            await adapter.call(None, "no.such.feature", {})

    # ---- sessions ----------------------------------------------------------------

    @contract
    async def test_a_session_starts_for_the_project_and_the_adapter(
        self, tmp_path: Path
    ) -> None:
        _, adapter, info, _ = await self.open(tmp_path)
        assert info.provider == adapter.provider
        assert info.project == ResourceRef(uri=PROJECT)
        assert info.session_id and info.native_id
        assert info.state in {"starting", "idle"}
        assert info.created_at <= info.updated_at

    @contract
    async def test_it_says_who_is_signed_in_for_a_log_to_leave_out(
        self, tmp_path: Path
    ) -> None:
        # ADR 0016: the values, and in no event
        _, adapter, info, stream = await self.open(tmp_path)
        identifiers = await adapter.account_identifiers(info.session_id)
        assert all(isinstance(value, str) and value for value in identifiers)
        await adapter.close(info.session_id)
        await stream.until(lambda event: event.data.get("state") == "closed")
        said = [event.model_dump_json() for event in stream.seen]
        assert not [v for v in identifiers for line in said if v in line]

    @contract
    async def test_a_session_resumes_and_forks_what_the_runtime_holds(
        self, tmp_path: Path
    ) -> None:
        harness, adapter, info, stream = await self.open(tmp_path)
        # a runtime keeps a session that has had a turn (Codex writes the thread's record
        # at the first one): a session that had none has nothing to resume
        harness.next_turn_says("something to keep")
        await adapter.send(info.session_id, turn("hello"))
        await stream.whole_turn()
        await adapter.close(info.session_id)
        resumed = await adapter.resume(info.native_id, spec(tmp_path), secrets())
        assert resumed.native_id == info.native_id
        # The ID an adapter returns names the live session for send, events and the
        # rest. Studio's own ID survives a resume (section 11); the core maps the two.
        if (await adapter.capabilities()).fork:
            forked = await adapter.fork(info.native_id, spec(tmp_path), secrets())
            assert forked.native_id != info.native_id
        else:
            with pytest.raises(AdapterError):
                await adapter.fork(info.native_id, spec(tmp_path), secrets())
        assert isinstance(await adapter.native_sessions(tmp_path), list)

    @contract
    async def test_a_session_it_does_not_hold_is_refused(self, tmp_path: Path) -> None:
        adapter = self.make_harness(tmp_path).adapter
        with pytest.raises(AdapterError):
            await adapter.send("no-such-session", turn("hello"))
        with pytest.raises(AdapterError):
            await adapter.interrupt("no-such-session")
        with pytest.raises(AdapterError):
            await adapter.close("no-such-session")
        with pytest.raises(AdapterError):
            adapter.events("no-such-session")

    @contract
    async def test_closing_ends_the_stream_and_the_session(
        self, tmp_path: Path
    ) -> None:
        _, adapter, info, stream = await self.open(tmp_path)
        await adapter.close(info.session_id)
        async with asyncio.timeout(5):
            while not stream.ended:
                await asyncio.sleep(0.001)
        with pytest.raises(AdapterError):
            await adapter.send(info.session_id, turn("hello"))

    # ---- turns and the stream ----------------------------------------------------

    @contract
    async def test_a_turn_streams_what_the_agent_says_in_order(
        self, tmp_path: Path
    ) -> None:
        harness, adapter, info, stream = await self.open(tmp_path)
        harness.next_turn_says("the quick brown fox")
        turn_id = await adapter.send(info.session_id, turn("hello"))
        events = await stream.whole_turn()

        # "seq: per session, gap-free on the live stream"
        assert [e.seq for e in events] == list(range(events[0].seq, events[-1].seq + 1))
        for event in events:
            assert event.session_id == info.session_id
            assert event.provider == adapter.provider
            assert event.raw, "every adapter event keeps the provider's message"
            assert event.at.utcoffset() == timedelta(0)
        # "turn_id: Codex turn.id; assigned by the bridge for Claude"
        turn_events = [e for e in events if e.kind.startswith(("turn.", "message."))]
        assert {e.turn_id for e in turn_events} == {turn_id}
        assert events[0].kind == "turn.started"
        assert events[-1].kind == "turn.ended"
        assert events[-1].data["status"] == "completed"
        # "item_id: joins started, updated and ended"
        done = next(e for e in events if e.kind == "message.completed")
        deltas = [e for e in events if e.kind == "message.delta"]
        assert deltas and {e.item_id for e in deltas} == {done.item_id}
        assert "".join(e.data["text"] for e in deltas) == done.data["text"]

    @contract
    async def test_the_stream_goes_on_across_turns(self, tmp_path: Path) -> None:
        harness, adapter, info, stream = await self.open(tmp_path)
        harness.next_turn_says("one")
        first = await adapter.send(info.session_id, turn("a", "m1"))
        await stream.whole_turn()
        harness.next_turn_says("two")
        second = await adapter.send(info.session_id, turn("b", "m2"))
        await stream.whole_turn()
        assert first != second
        seqs = [e.seq for e in stream.seen]
        assert seqs == list(range(seqs[0], seqs[0] + len(seqs)))

    @contract
    async def test_input_during_a_turn_goes_the_way_the_runtime_says(
        self, tmp_path: Path
    ) -> None:
        # Capabilities.mid_turn_input: steer and queue join the running turn or
        # the next one; with "none" the core holds the message, and the adapter
        # refuses one that reaches it anyway.
        harness, adapter, info, stream = await self.open(tmp_path)
        harness.next_turn_does_not_end()
        running = await adapter.send(info.session_id, turn("first", "m1"))
        await stream.kind("turn.started")
        if (await adapter.capabilities()).mid_turn_input == "none":
            with pytest.raises(AdapterError):
                await adapter.send(info.session_id, turn("second", "m2"))
        else:
            joined = await adapter.send(info.session_id, turn("second", "m2"))
            if (await adapter.capabilities()).mid_turn_input == "steer":
                assert joined == running  # "the turn it started or joined"
            assert joined
        await adapter.interrupt(info.session_id)

    # ---- approvals ---------------------------------------------------------------

    @contract
    async def test_a_request_waits_for_the_person_and_the_turn_goes_on(
        self, tmp_path: Path
    ) -> None:
        harness, adapter, info, stream = await self.open(tmp_path)
        harness.next_turn_asks("command")
        await adapter.send(info.session_id, turn("run it"))
        asked = await stream.kind("approval.requested")
        request = ApprovalRequest.model_validate(asked.data)
        assert request.session_id == info.session_id
        assert request.kind == "command"
        assert {"deny", "deny-and-stop"} <= {o.id for o in request.options}

        # "A request never times out while its session lives": it is still pending.
        assert all(e.kind != "turn.ended" for e in await stream.quiet_for(0.1))

        allow = next(o.id for o in request.options if o.id.startswith("allow"))
        await adapter.reply(
            ApprovalReply(approval_id=request.approval_id, option=allow)
        )
        ended = await stream.kind("turn.ended")
        assert ended.data["status"] == "completed"
        assert resolutions(stream) == [(request.approval_id, "person", "answered")]

    @contract
    async def test_deny_and_stop_answers_the_request_and_stops_the_turn(
        self, tmp_path: Path
    ) -> None:
        harness, adapter, info, stream = await self.open(tmp_path)
        harness.next_turn_asks("file-change")
        await adapter.send(info.session_id, turn("edit it"))
        asked = await stream.kind("approval.requested")
        request = ApprovalRequest.model_validate(asked.data)
        await adapter.reply(
            ApprovalReply(approval_id=request.approval_id, option="deny-and-stop")
        )
        ended = await stream.kind("turn.ended")
        assert ended.data["status"] == "interrupted"

    @contract
    async def test_an_answer_to_a_request_that_is_not_pending_is_refused(
        self, tmp_path: Path
    ) -> None:
        harness, adapter, info, stream = await self.open(tmp_path)
        with pytest.raises(AdapterError):
            await adapter.reply(ApprovalReply(approval_id="never-made", option="deny"))
        harness.next_turn_asks("command")
        await adapter.send(info.session_id, turn("use it"))
        asked = await stream.kind("approval.requested")
        request = ApprovalRequest.model_validate(asked.data)
        answer = ApprovalReply(approval_id=request.approval_id, option="deny")
        await adapter.reply(answer)
        with pytest.raises(AdapterError):
            await adapter.reply(answer)  # answered once; there is nothing to answer

    # ---- stopping ----------------------------------------------------------------

    @contract
    async def test_interrupting_ends_a_turn_that_would_not_end(
        self, tmp_path: Path
    ) -> None:
        harness, adapter, info, stream = await self.open(tmp_path)
        harness.next_turn_does_not_end()
        stopped = await adapter.send(info.session_id, turn("go on"))
        await stream.kind("turn.started")
        await adapter.interrupt(info.session_id)
        ended = await stream.kind("turn.ended")
        assert (ended.turn_id, ended.data["status"]) == (stopped, "interrupted")
        # the session takes the next message
        harness.next_turn_says("back")
        again = await adapter.send(info.session_id, turn("again", "m2"))
        assert again != stopped
        await stream.whole_turn()

    @contract
    async def test_interrupting_refuses_a_request_the_turn_was_waiting_on(
        self, tmp_path: Path
    ) -> None:
        harness, adapter, info, stream = await self.open(tmp_path)
        harness.next_turn_asks("command")
        await adapter.send(info.session_id, turn("run it"))
        asked = await stream.kind("approval.requested")
        request = ApprovalRequest.model_validate(asked.data)
        await adapter.interrupt(info.session_id)
        assert (await stream.kind("turn.ended")).data["status"] == "interrupted"
        with pytest.raises(AdapterError):
            await adapter.reply(
                ApprovalReply(approval_id=request.approval_id, option="allow-once")
            )
        assert resolutions(stream) == [(request.approval_id, "void", "stopped")]

    @contract
    async def test_a_turn_stopped_as_soon_as_it_was_sent_still_ends(
        self, tmp_path: Path
    ) -> None:
        harness, adapter, info, stream = await self.open(tmp_path)
        harness.next_turn_does_not_end()
        turn_id = await adapter.send(info.session_id, turn("go"))
        await adapter.interrupt(info.session_id)
        ended = await stream.kind("turn.ended")
        assert (ended.turn_id, ended.data["status"]) == (turn_id, "interrupted")

    @contract
    async def test_interrupting_a_session_with_no_turn_is_harmless(
        self, tmp_path: Path
    ) -> None:
        _, adapter, info, stream = await self.open(tmp_path)
        # What the start itself emitted (section 6: the runtime-config notice) is not
        # the interrupt's; let the stream take it before the interrupt.
        await stream.quiet_for(0.05)
        await adapter.interrupt(info.session_id)
        assert await stream.quiet_for(0.05) == []

    # ---- what the adapter refuses and how a turn ends ------------------------------

    @contract
    async def test_a_policy_it_does_not_report_is_refused(self, tmp_path: Path) -> None:
        # Section 7: `project` and `full` only where the adapter reports them on this
        # system, `allowlist` only where it supports it.
        _, adapter, info, _ = await self.open(tmp_path)
        caps = await adapter.capabilities()
        unreported = [
            policy
            for policy, reported in (
                (ExecutionPolicy(preset="full", network="off"), caps.full_preset),
                (ExecutionPolicy(preset="project", network="off"), caps.project_preset),
                (
                    ExecutionPolicy(
                        preset="ask",
                        network="allowlist",
                        allowed_domains=["example.org"],
                    ),
                    caps.network_allowlist,
                ),
            )
            if not reported
        ]
        for policy in unreported:
            refused = spec(tmp_path).model_copy(update={"policy": policy})
            with pytest.raises(AdapterError):
                await adapter.start(refused, secrets())
            with pytest.raises(AdapterError):
                await adapter.resume(info.native_id, refused, secrets())
            with pytest.raises(AdapterError):
                await adapter.configure(info.session_id, policy=policy)

    @contract
    async def test_each_turn_ends_once_and_its_work_comes_before_the_end(
        self, tmp_path: Path
    ) -> None:
        # One turn.ended per turn. A late provider, usage or notice event is allowed:
        # Codex sends serverRequest/resolved after turn/completed (Agent runtimes).
        harness, adapter, info, stream = await self.open(tmp_path)
        harness.next_turn_says("one")
        await adapter.send(info.session_id, turn("a", "m1"))
        await stream.whole_turn()
        harness.next_turn_asks("command")
        await adapter.send(info.session_id, turn("b", "m2"))
        asked = await stream.kind("approval.requested")
        request = ApprovalRequest.model_validate(asked.data)
        await adapter.reply(
            ApprovalReply(approval_id=request.approval_id, option="deny-and-stop")
        )
        await stream.kind("turn.ended")
        await stream.quiet_for(0.05)
        started = [e.turn_id for e in stream.seen if e.kind == "turn.started"]
        ends = [e for e in stream.seen if e.kind == "turn.ended"]
        assert len(started) == len(set(started)) == len(ends) == 2
        ended_at = {e.turn_id: e.seq for e in ends}
        assert set(ended_at) == set(started)
        work = ("message.", "reasoning.", "plan.", "tool.", "command.", "file.")
        late = [
            e
            for e in stream.seen
            if e.turn_id in ended_at
            and e.seq > ended_at[e.turn_id]
            and (e.kind.startswith(work) or e.kind == "approval.requested")
        ]
        assert late == []

    @contract
    async def test_an_answer_the_request_does_not_offer_is_refused(
        self, tmp_path: Path
    ) -> None:
        # Section 8: "Options come from what each request accepts".
        harness, adapter, info, stream = await self.open(tmp_path)
        harness.next_turn_asks("command")
        await adapter.send(info.session_id, turn("run it"))
        asked = await stream.kind("approval.requested")
        request = ApprovalRequest.model_validate(asked.data)
        with pytest.raises(AdapterError):
            await adapter.reply(
                ApprovalReply(approval_id=request.approval_id, option="not-offered")
            )
        # still pending: an offered answer is taken
        await adapter.reply(
            ApprovalReply(approval_id=request.approval_id, option="deny")
        )
        await stream.kind("turn.ended")

    @contract
    async def test_closing_refuses_a_pending_request(self, tmp_path: Path) -> None:
        # Section 8: "when its session ends, the adapter refuses it".
        harness, adapter, info, stream = await self.open(tmp_path)
        harness.next_turn_asks("command")
        await adapter.send(info.session_id, turn("run it"))
        asked = await stream.kind("approval.requested")
        request = ApprovalRequest.model_validate(asked.data)
        await adapter.close(info.session_id)
        with pytest.raises(AdapterError):
            await adapter.reply(
                ApprovalReply(approval_id=request.approval_id, option="allow-once")
            )
        await stream.until(lambda event: event.kind == "approval.resolved")
        assert resolutions(stream) == [(request.approval_id, "void", "session-closed")]

    # ---- what only the adapter can tell (ADR 0005, point 7) -----------------------

    @contract
    async def test_a_session_starts_with_the_notice_of_the_runtime_configuration(
        self, tmp_path: Path
    ) -> None:
        # "The notice with code "runtime-config", at session start", with the marker,
        # "so neither is taken for an event of the core's"
        harness, adapter, info, stream = await self.open(tmp_path)
        harness.next_turn_says("one")
        await adapter.send(info.session_id, turn("a"))
        first_turn = await stream.whole_turn()
        notices = [
            e
            for e in stream.seen
            if e.kind == "notice" and e.data.get("code") == "runtime-config"
        ]
        (notice,) = notices  # once, however many turns follow
        assert notice.seq < first_turn[0].seq
        assert made_by(notice, adapter.provider)
        # and again for a session that is taken up later
        await adapter.close(info.session_id)
        again = await adapter.resume(info.native_id, spec(tmp_path), secrets())
        resumed = Stream(adapter, again.session_id)
        told = await resumed.until(
            lambda e: e.kind == "notice" and e.data.get("code") == "runtime-config"
        )
        assert made_by(told, adapter.provider)

    @contract
    async def test_a_stop_that_closes_the_process_ends_the_command_and_the_turn(
        self, tmp_path: Path
    ) -> None:
        harness, adapter, info, stream = await self.open(tmp_path)
        harness.next_turn_runs_a_command()
        turn_id = await adapter.send(info.session_id, turn("run it"))
        started = await stream.kind("command.started")
        await harness.command_is_under_way(info.session_id)
        await adapter.interrupt(info.session_id)
        ended = await stream.kind("turn.ended")
        assert (ended.turn_id, ended.data["status"]) == (turn_id, "interrupted")
        # "The turn.ended with status interrupted after a planned exit: ... the runtime
        # did not report the turn's end", so the adapter did
        assert made_by(ended, adapter.provider)
        (command,) = ends_of(stream, started)
        assert command.data["ended_by"] == "studio"
        assert command.turn_id == turn_id
        assert command.seq < ended.seq  # a turn's work comes before its end
        assert made_by(command, adapter.provider)
        await adapter.close(info.session_id)
        async with asyncio.timeout(5):
            while not stream.ended:
                await asyncio.sleep(0.001)
        assert ends_of(stream, started) == [command]  # and the close adds no other

    @contract
    async def test_a_close_ends_a_command_of_an_earlier_turn_once(
        self, tmp_path: Path
    ) -> None:
        harness, adapter, info, stream = await self.open(tmp_path)
        harness.next_turn_leaves_a_command_running()
        turn_id = await adapter.send(info.session_id, turn("run it"))
        started = await stream.kind("command.started")
        await stream.kind("turn.ended")
        await harness.command_is_under_way(info.session_id)
        assert ends_of(stream, started) == []
        await adapter.close(info.session_id)
        async with asyncio.timeout(5):
            while not stream.ended:
                await asyncio.sleep(0.001)
        (command,) = ends_of(stream, started)
        assert command.data["ended_by"] == "studio"
        assert command.turn_id == turn_id
        assert made_by(command, adapter.provider)

    @contract
    @pytest.mark.parametrize("how", ["stop", "close"])
    async def test_a_command_that_never_ran_is_declined(
        self, tmp_path: Path, how: str
    ) -> None:
        # it still waited for the person when its turn was stopped or its session closed
        harness, adapter, info, stream = await self.open(tmp_path)
        harness.next_turn_asks("command")
        await adapter.send(info.session_id, turn("run it"))
        await stream.kind("approval.requested")
        (started,) = [e for e in stream.seen if e.kind == "command.started"]
        if how == "stop":
            await adapter.interrupt(info.session_id)
            await stream.kind("turn.ended")
        await adapter.close(info.session_id)
        async with asyncio.timeout(5):
            while not stream.ended:
                await asyncio.sleep(0.001)
        (command,) = ends_of(stream, started)
        assert command.data["status"] == "declined"

    @contract
    async def test_a_change_of_network_and_a_close_end_a_command_once(
        self, tmp_path: Path
    ) -> None:
        # Whether the adapter restarts its runtime for the change or keeps it until the
        # close, the command ends by Studio's doing, and is told so once.
        harness, adapter, info, stream = await self.open(tmp_path)
        harness.next_turn_leaves_a_command_running()
        await adapter.send(info.session_id, turn("run it", "m1"))
        started = await stream.kind("command.started")
        await stream.kind("turn.ended")
        await harness.command_is_under_way(info.session_id)
        await adapter.configure(
            info.session_id, policy=ExecutionPolicy(preset="ask", network="on")
        )
        harness.next_turn_says("with the network")
        await adapter.send(info.session_id, turn("again", "m2"))
        await stream.whole_turn()
        await adapter.close(info.session_id)
        async with asyncio.timeout(5):
            while not stream.ended:
                await asyncio.sleep(0.001)
        (command,) = ends_of(stream, started)
        assert command.data["ended_by"] == "studio"

    # ---- secrets -----------------------------------------------------------------

    @contract
    async def test_no_secret_of_the_session_reaches_an_event(
        self, tmp_path: Path
    ) -> None:
        harness, adapter, info, stream = await self.open(tmp_path)
        harness.next_turn_asks("command")
        await adapter.send(info.session_id, turn("run it"))
        asked = await stream.kind("approval.requested")
        request = ApprovalRequest.model_validate(asked.data)
        await adapter.reply(
            ApprovalReply(approval_id=request.approval_id, option="deny")
        )
        await stream.kind("turn.ended")
        text = json.dumps([e.model_dump(mode="json") for e in stream.seen])
        assert not [secret for secret in SECRETS if secret in text]
        assert not [secret for secret in SECRETS if secret in info.model_dump_json()]
