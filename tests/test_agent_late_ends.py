"""A session that was closed, or opened again, writes nothing more of its own. What
became of a message that it had handed over is said by the session that is open then,
and where none is, by the next opening, as it came."""

import asyncio
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, cast

import pytest
from agent_bridge_process_support import scenario
from test_agent_approval_broker import Workspace, answer, asked, held
from test_agent_bridge_core import PERSON, Listening, message, of
from test_agent_event_log import Lab
from test_agent_held_messages import queueless
from test_agent_session_index import Service, given_to, recorded

from isd_agent_bridge import (
    AdapterError,
    ApprovalReply,
    DeliveryUnknownError,
    PreparedTurn,
    SessionClosedError,
    SessionInfo,
    UserTurn,
)
from isd_agent_bridge import core as core_module
from isd_agent_bridge.core import Rendered
from isd_agent_bridge.fake import Ask, FakeAdapter, Say

WORDS = "my words"


class Late:
    """A message of the person's that is with the runtime, which has not answered."""

    def __init__(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, path: str
    ) -> None:
        self.monkeypatch, self.path = monkeypatch, path
        self.lab = Lab(tmp_path)
        self.fake = FakeAdapter(capabilities=queueless() if path == "held" else None)
        self.service = Service(self.lab, self.fake)
        self.given: list[str] = []  # what the runtime was given of the person's words
        self.reached, self.answer = asyncio.Event(), asyncio.Event()
        self.ends = "success"
        self.turn = "turn-late"  # the turn that the runtime says it went to

    async def hand_over(self) -> None:
        """Until the runtime has the message, held until a turn ended or sent at once."""
        self.run_id = await self.service.start()
        self.native_id = (await self.service.row()).native_id
        core, real = self.service.core, self.fake.send

        async def send(session_id: str, turn: PreparedTurn) -> str:
            if turn.text != WORDS:
                return await real(session_id, turn)
            self.given.append(turn.text)
            self.reached.set()
            await self.answer.wait()
            if self.ends == "failure":
                raise AdapterError("refused")
            if self.ends == "cancel" and self.path == "held":
                raise asyncio.CancelledError  # the adapter gave its own call up
            return self.turn

        self.monkeypatch.setattr(self.fake, "send", send)
        stream = Listening(core.events("agent-1"))
        if self.path == "held":
            self.fake.script(Ask("command", "Run it?"), Say("done"))
            await core.send("agent-1", message("go"))
            await stream.until("approval.requested")
            assert await core.send("agent-1", message(WORDS, "m2")) is None
            request = of(stream.seen, "approval.requested")[-1].data
            reply = ApprovalReply(
                approval_id=request["approval_id"], option="allow-once"
            )
            await core.reply("agent-1", reply, actor=PERSON)
        else:
            self.sending = asyncio.ensure_future(
                core.send("agent-1", message(WORDS, "m2"))
            )
        await asyncio.wait_for(self.reached.wait(), 10)
        self.old = core._sessions["agent-1"]
        self.monkeypatch.setattr(core_module, "RECORD_LIMIT", 0.05)

    async def close(self) -> None:
        await self.service.core.close("agent-1")  # it does not wait that long

    async def open_again(self) -> None:
        await self.service.resume(self.native_id, self.run_id)
        await self.written()

    async def written(self) -> None:
        """Until the disk has what the open session has said."""
        await self.service.core._sessions["agent-1"].settle()

    async def end(self, ends: str) -> None:
        """The hand-over of the old opening comes to its end, one way or another."""
        self.ends = ends
        task: asyncio.Task[Any]
        if self.path == "held":
            assert self.old.delivering is not None
            task = self.old.delivering
        else:
            task = self.sending
            if ends == "cancel":
                task.cancel()  # whoever sent it gives it up
        self.answer.set()
        await asyncio.wait({task}, timeout=10)
        assert task.done()
        if not task.cancelled():
            task.exception()  # whoever asked has it
        await self.written()

    async def ask_again(self) -> str | None:
        # bounded: where it is sent after all, the runtime does not answer
        again = self.service.core.send("agent-1", message(WORDS, "m2"))
        return await asyncio.wait_for(again, 5)

    def told(self) -> list[dict[str, Any]]:
        """What the log says of the message, as it is on the disk."""
        return [
            e
            for e in recorded(self.lab, self.run_id)
            if e["kind"].startswith("input.") and e["data"]["message_id"] == "m2"
        ]

    def ended(self) -> list[tuple[str, str | None, bool]]:
        return [
            (
                e["kind"],
                e["data"].get("reason"),
                bool(e["data"].get("may_have_arrived")),
            )
            for e in self.told()
            if e["kind"] not in ("input.held", "input.sending")
        ]

    def numbers_stand_once(self) -> None:
        numbers = [e["seq"] for e in recorded(self.lab, self.run_id)]
        assert numbers == sorted(set(numbers))

    def restarted(self) -> None:
        """The service stops, and another run of it takes its place."""
        self.service = Service(self.lab, self.fake)

    async def the_id_is_as_told(self, ends: str) -> None:
        """Asked again under the same ID, after the end has been told."""
        if ends == "success":  # it went out: its turn answers it
            assert await self.ask_again() == "turn-late"
        elif ends == "cancel":  # it may have
            with pytest.raises(DeliveryUnknownError):
                await self.ask_again()
        else:  # it did not: the ID is free, and it is sent
            self.answer.clear()
            self.reached.clear()
            again = asyncio.ensure_future(self.ask_again())
            await asyncio.wait_for(self.reached.wait(), 10)
            self.ends = "success"
            self.answer.set()
            assert await again == "turn-late"
            await self.written()
            assert self.given == [WORDS, WORDS]
            return
        assert self.given == [WORDS]

    async def done(self) -> None:
        await self.service.core.close("agent-1")
        self.numbers_stand_once()
        self.lab.projects.close()


PATHS = ["held", "at once"]
ENDS = ["success", "failure", "cancel"]


def told_as(path: str, ends: str) -> tuple[str, str | None, bool]:
    """The event that an end is, with a failure's reason and what is known."""
    if ends == "success":
        return ("input.sent", None, False)
    if ends == "cancel":
        return ("input.withdrawn", "send-failed", True)
    if path == "held":
        return ("input.withdrawn", "send-failed", False)
    return ("input.refused", None, False)


@pytest.mark.parametrize("ends", ENDS)
@pytest.mark.parametrize("openings", [1, 2], ids=["opened again", "opened twice"])
@pytest.mark.parametrize("path", PATHS)
@scenario
async def test_the_open_session_says_what_became_of_it(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    path: str,
    openings: int,
    ends: str,
) -> None:
    late = Late(tmp_path, monkeypatch, path)
    await late.hand_over()
    for _ in range(openings):
        await late.close()
        await late.open_again()
    with pytest.raises(DeliveryUnknownError):  # how it ended is not known yet
        await late.ask_again()
    stream = Listening(late.service.core.events("agent-1"))
    await late.end(ends)
    late.numbers_stand_once()
    refused = path == "at once" and ends == "failure"
    # opened again before the adapter answered, a refusal is not written (ADR 0020,
    # point 2): the note stays without an end, and the ID taken
    expected = [] if refused else [told_as(path, ends)]
    assert late.ended() == expected
    if ends == "success":
        (sent,) = [e for e in late.told() if e["kind"] == "input.sent"]
        assert (sent["turn_id"], sent["data"]["text"]) == ("turn-late", WORDS)
    if expected:  # whoever listens to the open session hears it
        await stream.until(expected[0][0])
    assert late.given == [WORDS]
    if refused:
        with pytest.raises(DeliveryUnknownError):
            await late.ask_again()
    else:
        await late.the_id_is_as_told(ends)
    # opened once more, it is not told a second time
    before = late.ended()
    await late.close()
    await late.open_again()
    assert late.ended() == before
    await late.done()


@pytest.mark.parametrize("then", ["opened", "opened twice", "read first"])
@pytest.mark.parametrize("ends", ENDS)
@pytest.mark.parametrize("path", PATHS)
@scenario
async def test_with_no_session_open_the_next_opening_tells_it_as_it_came(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    path: str,
    ends: str,
    then: str,
) -> None:
    late = Late(tmp_path, monkeypatch, path)
    await late.hand_over()
    await late.close()
    written = recorded(late.lab, late.run_id)
    await late.end(ends)
    assert recorded(late.lab, late.run_id) == written  # nothing after its closing
    if then == "read first":
        row = await late.service.row()
        await late.service.core.open_record(row, given_to(late.lab))
        assert late.ended() == [told_as(path, ends)]
        late.numbers_stand_once()
    await late.open_again()
    if then == "opened twice":
        await late.close()
        await late.open_again()
    assert late.ended() == [told_as(path, ends)]  # once
    (event,) = [e for e in late.told() if e["kind"] == told_as(path, ends)[0]]
    if ends == "success":
        data = event["data"]
        assert (event["turn_id"], data["how"]) == ("turn-late", "new-turn")
        assert data["text"] == WORDS and list(data["digests"]) == ["m2"]
    await late.the_id_is_as_told(ends)
    await late.done()


@pytest.mark.parametrize("ends", ENDS)
@pytest.mark.parametrize("path", PATHS)
@scenario
async def test_a_service_that_stops_first_leaves_it_as_after_any_stop(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, path: str, ends: str
) -> None:
    late = Late(tmp_path, monkeypatch, path)
    await late.hand_over()
    await late.close()
    await late.end(ends)
    late.restarted()
    await late.open_again()
    assert late.ended() == [("input.withdrawn", "service-restarted", True)]
    with pytest.raises(DeliveryUnknownError):
        await late.ask_again()
    await late.done()


@pytest.mark.parametrize("ends", ["success", "failure"])
@scenario
async def test_opened_again_before_the_answer_a_refusal_alone_is_left_out(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, ends: str
) -> None:
    """Opened again and closed once more, so that none is open when the answer comes."""
    late = Late(tmp_path, monkeypatch, "at once")
    await late.hand_over()
    await late.close()
    await late.open_again()
    await late.close()
    await late.end(ends)
    await late.open_again()
    expected = [] if ends == "failure" else [told_as("at once", ends)]
    assert late.ended() == expected
    await late.done()


@scenario
async def test_an_end_told_later_has_the_time_at_which_it_came(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The record is read in the order of its numbers, so a time may go back."""
    late = Late(tmp_path, monkeypatch, "at once")
    now = [datetime(2030, 1, 1, 9, 0, tzinfo=UTC)]
    late.service.core._clock = lambda: now[0]
    await late.hand_over()
    await late.close()
    closed = recorded(late.lab, late.run_id)[-1]["seq"]
    came = now[0] = now[0] + timedelta(minutes=1)
    await late.end("success")
    opened = now[0] = now[0] + timedelta(hours=3)
    await late.open_again()
    await late.service.core.send("agent-1", message("next", "m3"))
    await late.written()
    (sent, after) = [
        (e["seq"], datetime.fromisoformat(e["at"]))
        for e in recorded(late.lab, late.run_id)
        if e["kind"] == "input.sent"
    ]
    assert sent == (closed + 1, came)
    assert after[0] > sent[0] and after[1] == opened
    await late.done()


@pytest.mark.parametrize("then", ["opened before the answer", "opened after it"])
@pytest.mark.parametrize("path", PATHS)
@scenario
async def test_what_the_person_is_to_be_told_of_a_message_goes_with_its_input_sent(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, path: str, then: str
) -> None:
    late = Late(tmp_path, monkeypatch, path)
    core = late.service.core
    real = core._render

    async def render(session: SessionInfo, turn: UserTurn) -> PreparedTurn:
        prepared = await real(session, turn)
        if turn.text != WORDS:
            return prepared
        return Rendered(**prepared.model_dump(), left_out="Not all of it.")

    monkeypatch.setattr(core, "_render", render)
    await late.hand_over()
    await late.close()
    if then == "opened before the answer":
        await late.open_again()
    await late.end("success")
    if then == "opened after it":
        await late.open_again()

    def said() -> list[dict[str, Any]]:
        """Each ``input.sent`` of the message and each notice of it, with what follows."""
        return [
            e
            for e in recorded(late.lab, late.run_id)
            if e["data"].get("code") == "references-left-out"
            or (e["kind"] == "input.sent" and e["data"]["message_id"] == "m2")
        ]

    (sent, notice) = said()
    assert (sent["kind"], notice["kind"]) == ("input.sent", "notice")
    assert notice["data"]["message"] == "Not all of it."
    assert (notice["seq"], notice["turn_id"]) == (sent["seq"] + 1, "turn-late")
    if then == "opened after it":  # with the time at which it came, as the other has
        assert notice["at"] == sent["at"]
    await late.close()
    await late.open_again()
    assert said() == [sent, notice]  # once
    await late.done()


@scenario
async def test_ends_are_told_in_the_order_in_which_they_came(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    late = Late(tmp_path, monkeypatch, "at once")
    await late.hand_over()
    await late.close()
    await late.open_again()
    reached, answered = asyncio.Event(), asyncio.Event()

    async def send(session_id: str, turn: PreparedTurn) -> str:
        reached.set()
        await answered.wait()
        return "turn-other"

    monkeypatch.setattr(late.fake, "send", send)
    core = late.service.core
    other = asyncio.ensure_future(core.send("agent-1", message("more", "m3")))
    await asyncio.wait_for(reached.wait(), 10)
    await late.close()
    answered.set()
    assert await other == "turn-other"  # the later message ends first
    await late.end("success")
    await late.open_again()
    order = [
        e["data"]["message_id"]
        for e in recorded(late.lab, late.run_id)
        if e["kind"] == "input.sent"
    ]
    assert order == ["m3", "m2"]
    await late.done()


@scenario
async def test_what_was_given_up_while_its_note_was_written_is_refused_later(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Closed meanwhile, and nothing opened again: the runtime never had it."""
    late = Late(tmp_path, monkeypatch, "at once")
    late.run_id = await late.service.start()
    late.native_id = (await late.service.row()).native_id
    old = late.service.core._sessions["agent-1"]
    note, reached, ready = old.note_sending, asyncio.Event(), asyncio.Event()

    async def noted(turn: Any) -> None:
        await note(turn)
        reached.set()
        await ready.wait()

    monkeypatch.setattr(old, "note_sending", noted)
    monkeypatch.setattr(core_module, "RECORD_LIMIT", 0.05)
    sending = asyncio.ensure_future(
        late.service.core.send("agent-1", message(WORDS, "m2"))
    )
    await asyncio.wait_for(reached.wait(), 10)
    await late.close()
    ready.set()
    with pytest.raises(SessionClosedError):
        await asyncio.wait_for(sending, 10)
    assert late.ended() == []  # nothing after its closing
    await late.open_again()
    assert late.ended() == [("input.refused", None, False)]
    assert await late.ask_again() is not None  # the ID is free
    await late.done()


@pytest.mark.parametrize("then", ["a session is open", "none is open"])
@scenario
async def test_a_late_sent_into_a_turn_that_has_ended_starts_no_turn(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, then: str
) -> None:
    """A message steered into a running turn, which the closing records as ended."""
    late = Late(tmp_path, monkeypatch, "at once")
    late.run_id = await late.service.start()
    late.native_id = (await late.service.row()).native_id
    core = late.service.core
    stream = Listening(core.events("agent-1"))
    late.fake.script(Ask("command", "Run it?"), Say("done"))
    running = await core.send("agent-1", message("go"))
    assert running is not None
    await stream.until("approval.requested")
    real = late.fake.send

    async def send(session_id: str, turn: PreparedTurn) -> str:
        late.reached.set()
        await late.answer.wait()
        return running

    monkeypatch.setattr(late.fake, "send", send)
    late.sending = asyncio.ensure_future(core.send("agent-1", message(WORDS, "m2")))
    await asyncio.wait_for(late.reached.wait(), 10)
    late.old = core._sessions["agent-1"]
    monkeypatch.setattr(core_module, "RECORD_LIMIT", 0.05)

    def of_the_turn() -> list[str]:
        return [
            e["kind"]
            for e in recorded(late.lab, late.run_id)
            if e["turn_id"] == running and e["kind"].startswith("turn.")
        ]

    await late.close()
    assert of_the_turn() == ["turn.started", "turn.ended"]
    if then == "a session is open":
        await late.open_again()
        await late.end("success")
    else:
        await late.end("success")
        await late.open_again()
    (sent,) = [e for e in late.told() if e["kind"] == "input.sent"]
    assert sent["turn_id"] == running
    s = late.service.core._sessions["agent-1"]
    assert (s.turns, s.info.state) == (set(), "idle")
    assert of_the_turn() == ["turn.started", "turn.ended"]
    monkeypatch.setattr(late.fake, "send", real)
    assert await late.service.core.send("agent-1", message("next", "m3"))  # not held
    await late.close()
    before = of_the_turn()  # the fake numbers its turns anew: the next has that ID
    late.restarted()  # nor does a service that reads the record end it once more
    await late.open_again()
    assert of_the_turn() == before
    await late.done()


@pytest.mark.parametrize("path", PATHS)
@scenario
async def test_what_ends_while_the_open_session_closes_waits_for_the_next(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, path: str
) -> None:
    late = Late(tmp_path, monkeypatch, path)
    await late.hand_over()
    await late.close()
    await late.open_again()
    closing, on = asyncio.Event(), asyncio.Event()
    real = late.fake.close

    async def close(session_id: str) -> None:
        closing.set()
        await on.wait()
        await real(session_id)

    monkeypatch.setattr(late.fake, "close", close)
    shutting = asyncio.ensure_future(late.close())
    await asyncio.wait_for(closing.wait(), 10)
    await late.end("success")
    assert late.ended() == []
    on.set()
    await shutting
    monkeypatch.setattr(late.fake, "close", real)
    await late.open_again()
    assert late.ended() == [("input.sent", None, False)]
    await late.done()


@scenario
async def test_nothing_else_of_the_old_opening_is_written(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    late = Late(tmp_path, monkeypatch, "at once")
    await late.hand_over()
    await late.service.core.interrupt("agent-1")  # a Stop, while it is on its way
    await late.close()
    await late.open_again()

    async def fails(session_id: str) -> None:
        raise AdapterError("closed")

    monkeypatch.setattr(late.fake, "interrupt", fails)
    written = recorded(late.lab, late.run_id)
    row = await late.service.row()
    await late.end("success")  # its turn is to be stopped, which fails, and is told
    (event,) = recorded(late.lab, late.run_id)[len(written) :]
    assert event["kind"] == "input.sent"
    # nor by any other way: its state, its notices and its line in the list
    late.old.publish("session.state", {"state": "idle"})
    late.old.publish("notice", {"code": "test", "message": "late"})
    late.old.note()
    await late.old.noted()  # were its line written, it would be by now
    await late.written()
    assert len(recorded(late.lab, late.run_id)) == len(written) + 1
    assert (await late.service.row()).state == row.state
    await late.done()


@pytest.mark.parametrize("path", PATHS)
@scenario
async def test_a_session_that_failed_is_finished_once_it_is_opened_again(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, path: str
) -> None:
    """Its runtime ended by itself: nobody closed it."""
    late = Late(tmp_path, monkeypatch, path)
    await late.hand_over()
    await late.fake.close(late.old.native_session)
    async with asyncio.timeout(10):
        while not late.old.over:
            await asyncio.sleep(0.01)
    await late.open_again()
    await late.end("success")
    assert late.ended() == [("input.sent", None, False)]
    await late.done()


@scenario
async def test_a_delivery_that_the_service_gives_up_tells_nothing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """It shuts down: the log tells what is open when it is next opened."""
    late = Late(tmp_path, monkeypatch, "held")
    await late.hand_over()
    assert late.old.delivering is not None
    late.old.delivering.cancel()
    with pytest.raises(asyncio.CancelledError):
        await late.old.delivering
    await late.old.settle()
    assert late.ended() == []
    await late.done()


@pytest.mark.parametrize(
    "waits", ["to be made ready", "behind another", "for its note"]
)
@scenario
async def test_a_message_that_was_waiting_is_not_taken_by_the_old_opening(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, waits: str
) -> None:
    """The session is closed and opened again while the message waits."""
    late = Late(tmp_path, monkeypatch, "held")
    late.run_id = await late.service.start()
    late.native_id = (await late.service.row()).native_id
    core = late.service.core
    stream = Listening(core.events("agent-1"))
    old = core._sessions["agent-1"]
    reached, ready = asyncio.Event(), asyncio.Event()
    if waits == "to be made ready":  # and held after that: a turn runs
        late.fake.script(Ask("command", "Run it?"), Say("done"))
        await core.send("agent-1", message("go"))
        await stream.until("approval.requested")
        real = core._pinned

        async def pinned(session: Any, turn: Any) -> Any:
            if turn.text == WORDS:
                reached.set()
                await ready.wait()
            return await real(session, turn)

        monkeypatch.setattr(core, "_pinned", pinned)
    elif waits == "behind another":
        await old.sending.acquire()  # a message on its way has it
        reached.set()
    else:
        note = old.note_sending

        async def noted(turn: Any) -> None:
            await note(turn)
            reached.set()
            await ready.wait()

        monkeypatch.setattr(old, "note_sending", noted)
    monkeypatch.setattr(core_module, "RECORD_LIMIT", 0.05)
    sending = asyncio.ensure_future(core.send("agent-1", message(WORDS, "m2")))
    await asyncio.wait_for(reached.wait(), 10)
    await asyncio.sleep(0)  # it has come to where it waits
    await late.close()
    await late.open_again()
    if waits == "to be made ready":
        late.fake.script(Ask("command", "Run it?"), Say("done"))
        await core.send("agent-1", message("go on", "m3"))  # a turn runs in the new one
    before = [turn.text for turn in late.fake.sent]
    ready.set()
    if waits == "behind another":
        old.sending.release()
    with pytest.raises(SessionClosedError):
        await asyncio.wait_for(sending, 10)
    assert [turn.text for turn in late.fake.sent] == before  # not given to it
    ends = [e["kind"] for e in late.told()]
    assert ends == (["input.sending"] if waits == "for its note" else [])
    await late.done()


@scenario
async def test_what_is_left_unwritten_takes_no_number(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A closed session says something late, and nothing has been opened yet: the
    numbers go on from the last one written, with none left out (ADR 0007)."""
    late = Late(tmp_path, monkeypatch, "at once")
    await late.hand_over()
    await late.close()
    before = recorded(late.lab, late.run_id)
    late.old.publish("notice", {"code": "test", "message": "late"})
    await late.open_again()
    after = recorded(late.lab, late.run_id)[len(before) :]
    assert after and after[0]["seq"] == before[-1]["seq"] + 1
    await late.end("success")
    await late.done()


@scenario
async def test_an_answer_that_arrives_late_is_already_in_the_record(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A workspace request's answer is on its way while the session is closed and
    opened again. The closing records the request's end, and nothing is added."""
    late = Late(tmp_path, monkeypatch, "at once")
    workspace = Workspace()
    late.service.core._workspace = workspace
    late.run_id = await late.service.start()
    late.native_id = (await late.service.row()).native_id
    core = late.service.core
    core.ask_workspace("agent-1", asked())
    reached, release = held(monkeypatch, cast(Any, workspace), "answer")
    answering = asyncio.ensure_future(
        core.reply("agent-1", answer("command-1"), actor=PERSON)
    )
    await asyncio.wait_for(reached.wait(), 10)

    def ends() -> list[tuple[str, str, str | None]]:
        return [
            (e["data"]["source"], e["data"]["reason"], e["data"]["option"])
            for e in recorded(late.lab, late.run_id)
            if e["kind"] == "approval.resolved"
        ]

    await late.close()
    assert ends() == [("person", "session-closed", "allow-once")]
    await late.open_again()
    release.set()
    await asyncio.wait_for(answering, 10)
    await late.written()
    assert ends() == [("person", "session-closed", "allow-once")]
    assert core.request("agent-1", "command-1").state == "ended"
    await late.done()


@pytest.mark.parametrize("then", ["opened again", "left closed", "ended by itself"])
@scenario
async def test_a_missed_stop_is_not_tried_again_by_a_finished_session(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, then: str
) -> None:
    """Stop was pressed while a message was on its way, and before the runtime had it
    the session was closed, or its runtime ended and it was opened again. The fake
    numbers its turns anew in each opening, so that a turn of the new one can have the
    ID of the old one's late turn."""
    late = Late(tmp_path, monkeypatch, "at once")
    workspace = Workspace()
    late.service.core._workspace = workspace
    stops: list[str] = []
    interrupt = late.fake.interrupt

    async def stopped(session_id: str) -> None:
        stops.append(session_id)
        await interrupt(session_id)

    monkeypatch.setattr(late.fake, "interrupt", stopped)
    await late.hand_over()
    await late.service.core.interrupt("agent-1")
    assert len(stops) == 1
    if then == "ended by itself":  # replaced without ever being closed
        await late.fake.close(late.old.native_session)
        async with asyncio.timeout(10):
            while not late.old.over:
                await asyncio.sleep(0.01)
    else:
        await late.close()
    late.turn = "turn-1"
    if then != "left closed":
        await late.open_again()
        core = late.service.core
        late.fake.script(Ask("command", "Run it?"), Say("done"))
        assert await core.send("agent-1", message("go")) == late.turn
        core.ask_workspace("agent-1", asked())
    await late.end("success")
    assert len(stops) == 1  # the runtime of the old opening is gone
    if then != "left closed":
        assert core.request("agent-1", "command-1").state == "waiting"
        assert workspace.expired == []
    else:
        await late.open_again()
    await late.done()
