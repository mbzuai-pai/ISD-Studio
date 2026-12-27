"""The Codex adapter against A02's recordings (``tests/fixtures/agent/codex``).

Each test starts the adapter on ``agent_bridge_replay_codex.py``, which plays one recording
back: the server's messages as A02 saw them, in order, waiting at each point where the
client did something. A driver does those things through the adapter's interface (start a
thread, send a turn, answer a request, interrupt) and the test then holds the adapter to
what the ADR says of every message: it becomes an event, it is kept in ``raw``, and the
answers it sends are the ones the recording holds.

Nothing here starts a real ``codex``.
"""

import asyncio
import contextlib
import json
from collections import Counter
from pathlib import Path
from typing import Any

import pytest
from agent_bridge_codex_support import FakeCodex
from agent_bridge_contract import Stream, secrets, spec, turn
from agent_bridge_process_support import scenario, wait_until

from isd_agent_bridge import ApprovalReply, BridgeEvent
from isd_agent_bridge.codex import events as mapping
from isd_agent_bridge.codex import session as codex_session

RECORDINGS = Path(__file__).parent / "fixtures" / "agent" / "codex"
REPLAY = Path(__file__).with_name("agent_bridge_replay_codex.py")

# Each recorded answer, as the option Studio offers for it.
OPTIONS = {
    "accept": "allow-once",
    "acceptForSession": "allow-once",  # a session approval is the core's, not Codex's
    "decline": "deny",
    "cancel": "deny-and-stop",
}
ELICITATION = {"accept": "allow-once", "decline": "deny", "cancel": "deny-and-stop"}

# Recordings whose conversation the adapter can drive through its interface, and what it
# does differently from A02's client where the ADR says so.
PLAYED = [
    "session-text",
    "turn-live",
    "events-command",
    "events-error",
    "events-plan",
    "approval-command",
    "approval-command-cancel",
    "approval-file",
    "approval-file-cancel",
    "approval-elicitation",
    "approval-elicitation-cancel",
    "approval-interrupt-pending",
    "session-resume-fork",
    "policy-network",
    "policy-never",
    "policy-search",
    "mcp-approve-ask",
    "mcp-approve-project",
    "mcp-approve-read-only",
    "mcp-no-approval-mode",
    "mcp-sleepy-120",
    "mcp-dotted-tool",
]


def recording(name: str) -> list[dict[str, Any]]:
    return [
        json.loads(line)
        for line in (RECORDINGS / f"{name}.jsonl").read_text().splitlines()
        if line
    ][1:]


def actions(name: str) -> list[dict[str, Any]]:
    """What A02's client did that the adapter takes part in, in order."""
    out: list[dict[str, Any]] = []
    for row in recording(name):
        msg = row["msg"]
        if row["dir"] != "out":
            continue
        method = msg.get("method")
        if method in {
            "thread/start",
            "thread/resume",
            "thread/fork",
            "turn/start",
            "turn/steer",
            "turn/interrupt",
        }:
            out.append(msg)
        elif method is None and "id" in msg and ("result" in msg or "error" in msg):
            out.append(msg)  # the answer to a request the server sent
    return out


def recorded_server_messages(name: str) -> list[dict[str, Any]]:
    """The server's notifications and requests, which the adapter must turn into events."""
    return [
        row["msg"]
        for row in recording(name)
        if row["dir"] == "in" and row["msg"].get("method")
    ]


def raw_messages(events: list[BridgeEvent]) -> list[dict[str, Any]]:
    """The provider messages the events keep (the adapter's own markers are not one)."""
    return [
        e.raw[0]
        for e in events
        if "adapter" not in e.raw[0] and e.raw[0].get("method") != "config/read"
    ]


class Driver:
    def __init__(self, tmp_path: Path, name: str) -> None:
        self.name = name
        self.tmp_path = tmp_path
        self.fake = FakeCodex(
            tmp_path,
            script=REPLAY,
            environment={"REPLAY_RECORDING": str(RECORDINGS / f"{name}.jsonl")},
            interrupt_grace=2.0,
        )
        self.adapter = self.fake.adapter
        self.streams: list[tuple[str, Stream]] = []
        self.session = ""

    def replay_log(self) -> list[dict[str, Any]]:
        return self.fake.log()

    async def blocked_at(
        self, action: dict[str, Any], after: int, timeout: float
    ) -> int | None:
        """The row at which the replay waits for ``action``, once it waits there."""
        want = action.get("method") or "answer"
        try:
            async with asyncio.timeout(timeout):
                while True:
                    for entry in self.replay_log():
                        if (
                            entry.get("event") == "waiting"
                            and entry["row"] > after
                            and entry["for"] == want
                            and entry["id"] == action.get("id")
                        ):
                            return int(entry["row"])
                    await asyncio.sleep(0.01)
        except TimeoutError:
            return None

    async def open_session(self, mode: str, native_id: str | None) -> None:
        if mode == "thread/start":
            info = await self.adapter.start(spec(self.tmp_path), secrets())
        elif mode == "thread/resume":
            assert native_id
            info = await self.adapter.resume(native_id, spec(self.tmp_path), secrets())
        else:
            assert native_id
            info = await self.adapter.fork(native_id, spec(self.tmp_path), secrets())
        self.session = info.session_id
        self.native = info.native_id
        self.streams.append((info.session_id, Stream(self.adapter, info.session_id)))

    @property
    def stream(self) -> Stream:
        return self.streams[-1][1]

    async def run(self) -> None:
        after = -1
        for action in actions(self.name):
            method = action.get("method")
            answering = method is None
            if not self.streams:
                row = 0  # the replay starts with the adapter's first process
            else:
                found = await self.blocked_at(action, after, 1.0 if answering else 15.0)
                if found is None:
                    if answering:
                        continue  # the adapter answered it already, before its turn
                    raise AssertionError(f"the replay never waited for {action}")
                row = found
            after = row
            await asyncio.sleep(0.05)  # what the replay just sent reaches the adapter
            if method in ("thread/start", "thread/resume", "thread/fork"):
                native = (action.get("params") or {}).get("threadId")
                await self.open_session(method, native or getattr(self, "native", None))
            elif method in ("turn/start", "turn/steer"):
                text = action["params"]["input"][0]["text"]
                await self.adapter.send(self.session, turn(text, f"m{row}"))
            elif method == "turn/interrupt":
                await self.adapter.interrupt(self.session)
            else:
                await self.answer(action)
        await wait_until(
            lambda: any(
                e.get("event") == "end-of-recording" for e in self.replay_log()
            ),
            timeout=20,
            what="the end of the recording",
        )
        await asyncio.sleep(0.2)

    async def answer(self, action: dict[str, Any]) -> None:
        asked = await self.stream.until(
            lambda e: (
                e.kind == "approval.requested" and e.raw[0].get("id") == action["id"]
            )
        )
        result = action.get("result") or {}
        key = str(result.get("decision") or result.get("action"))
        table = (
            ELICITATION if asked.raw[0]["method"].startswith("mcpServer") else OPTIONS
        )
        await self.adapter.reply(
            ApprovalReply(
                approval_id=asked.data["approval_id"],
                option=table[key],
                answers=result.get("content"),
            )
        )

    def events(self) -> list[BridgeEvent]:
        return [e for _, stream in self.streams for e in stream.seen]

    async def close(self) -> None:
        for sid, _ in self.streams:
            with contextlib.suppress(Exception):  # closed by the test already
                await self.adapter.close(sid)


@pytest.mark.parametrize("name", PLAYED)
@scenario
async def test_every_message_of_a_recording_becomes_an_event_that_keeps_it(
    tmp_path: Path, name: str
) -> None:
    driver = Driver(tmp_path, name)
    try:
        await driver.run()
        for _, stream in driver.streams:
            seqs = [e.seq for e in stream.seen]
            assert seqs == list(range(seqs[0], seqs[0] + len(seqs))), "no gaps"
            assert all(e.raw for e in stream.seen)
        kept = Counter(
            json.dumps(m, sort_keys=True) for m in raw_messages(driver.events())
        )
        wanted = Counter(
            json.dumps(m, sort_keys=True) for m in recorded_server_messages(name)
        )
        missing = wanted - kept
        assert not missing, f"not kept: {list(missing)[:3]}"
        # a turn that started ends (a recording that was cut off does not end it)
        started = [e.turn_id for e in driver.events() if e.kind == "turn.started"]
        ended = [e.turn_id for e in driver.events() if e.kind == "turn.ended"]
        completed = [
            m for m in recorded_server_messages(name) if m["method"] == "turn/completed"
        ]
        assert len(ended) == len(completed)
        assert set(ended) <= set(started)
    finally:
        await driver.close()


@pytest.mark.parametrize(
    "name",
    [
        "approval-command",
        "approval-command-cancel",
        "approval-file",
        "approval-file-cancel",
        "approval-elicitation",
        "approval-elicitation-cancel",
    ],
)
@scenario
async def test_the_answers_the_adapter_sends_are_the_ones_the_recording_holds(
    tmp_path: Path, name: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    # After a cancel the adapter gives the turn a moment to end by itself and then sends
    # turn/interrupt as well. A slow machine plays the recorded end later than that.
    monkeypatch.setattr(codex_session, "CANCEL_SETTLE", 10.0)
    driver = Driver(tmp_path, name)
    try:
        await driver.run()
        log = driver.replay_log()
        assert [e for e in log if e.get("event") == "differs"] == [], (
            "an answer differs"
        )
        # ADR 0002, section 8: deny-and-stop on an MCP request is a cancel and then
        # turn/interrupt, because Codex goes on with the turn after a cancel (A02
        # recorded the cancel alone). That one request is the only difference.
        extra = [e["got"] for e in log if e.get("event") == "mismatch"]
        assert extra == (
            ["turn/interrupt"] if name == "approval-elicitation-cancel" else []
        )
        answered = [e for e in log if e.get("event") == "answer"]
        assert len(answered) == len(
            [a for a in actions(name) if a.get("method") is None]
        )
    finally:
        await driver.close()


@scenario
async def test_a_command_and_its_file_change_become_started_and_ended_events(
    tmp_path: Path,
) -> None:
    driver = Driver(tmp_path, "events-command")
    try:
        await driver.run()
        events = driver.events()
        started = [e for e in events if e.kind == "command.started"]
        ended = [e for e in events if e.kind == "command.ended"]
        assert started and len(started) == len(ended)
        assert {e.item_id for e in started} == {e.item_id for e in ended}
        assert any(e.kind == "command.output" for e in events)
        assert any(e.kind == "file.changed" for e in events)
    finally:
        await driver.close()


@scenario
async def test_an_error_and_a_failed_turn_are_events_of_their_own(
    tmp_path: Path,
) -> None:
    driver = Driver(tmp_path, "events-error")
    try:
        await driver.run()
        events = driver.events()
        assert any(e.kind == "error" for e in events)
        ended = [e for e in events if e.kind == "turn.ended"]
        assert [e.data["status"] for e in ended] == ["failed"]
    finally:
        await driver.close()


@scenario
async def test_the_interrupt_during_a_pending_command_request_ends_the_turn_once(
    tmp_path: Path,
) -> None:
    driver = Driver(tmp_path, "approval-interrupt-pending")
    try:
        await driver.run()
        events = driver.events()
        ended = [e for e in events if e.kind == "turn.ended"]
        assert [e.data["status"] for e in ended] == ["interrupted"]
        resolved = [e for e in events if e.kind == "approval.resolved"]
        assert [e.data["source"] for e in resolved] == ["void"]  # once, by the adapter
    finally:
        await driver.close()


@scenario
async def test_a_thread_is_resumed_in_a_new_process_and_forked(tmp_path: Path) -> None:
    driver = Driver(tmp_path, "session-resume-fork")
    try:
        await driver.run()
        sessions = {sid for sid, _ in driver.streams}
        assert len(sessions) == len(driver.streams) >= 2
        assert any(
            e.get("method") == "thread/fork"
            for e in driver.fake.log()
            if e.get("event") == "client"
        )
    finally:
        await driver.close()


@scenario
async def test_every_notification_in_the_recordings_has_a_meaning_in_the_table() -> (
    None
):
    """The mapping table covers every notification A02 saw: nothing falls to ``provider`` by accident."""
    handled_by_the_session = {
        "turn/started",
        "turn/completed",
        "item/started",
        "item/completed",
        "serverRequest/resolved",
        "thread/name/updated",
    }
    seen: set[str] = set()
    for path in RECORDINGS.glob("*.jsonl"):
        for row in recording(path.stem):
            msg = row["msg"]
            if row["dir"] == "in" and msg.get("method") and "id" not in msg:
                seen.add(msg["method"])
    unknown = {
        method
        for method in seen
        if method not in handled_by_the_session
        and method not in mapping.NOTIFICATION_KINDS
        and method not in mapping.PROVIDER_ONLY
    }
    assert not unknown, f"these fall to a provider event unplanned: {sorted(unknown)}"
