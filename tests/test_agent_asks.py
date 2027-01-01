"""A session's command that waits: put to the person in the session, answered there,
and ended with its command (ADR 0003, section 3; ADR 0002, section 8). The agent is the
stand-in ``codex``; the commands, the gate and the queue are the service's own, and what
a session's routes would send is given to the engine as they would give it."""

import asyncio
import json
import sys
import threading
from collections.abc import AsyncIterator, Iterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import pytest
from agent_bridge_codex_support import FAKE_CODEX, FakeCodex, cleanup
from agent_bridge_contract import Stream
from agent_bridge_process_support import scenario, wait_until
from test_agent_bridge_core import PERSON
from test_agent_event_log import Lab
from test_job_commands import PREDICT, Worker, submit

from isd_agent_bridge import (
    AdapterError,
    ApprovalReply,
    BridgeEvent,
    SessionInfo,
    UserTurn,
    core,
)
from isd_agent_bridge.codex import CodexAdapter
from isd_agent_bridge.wire import StartSession
from isd_studio import job_commands, job_inputs
from isd_studio.agent_asks import _card, _plain, _shortened, _shown
from isd_studio.agent_host import agent_parts
from isd_studio.job_commands import ProjectJobs
from isd_studio.job_reads import Hide
from isd_studio.jobs import Jobs
from isd_studio.policy.state import SettingsStore
from isd_studio.session_tokens import TokenService
from isd_studio.workspace.commands import Commands, Refused, Reply
from isd_studio.workspace.gate import policy_gate
from isd_studio.workspace.runs import Runs
from isd_studio.workspace.words import say
from isd_workspace_protocol import Actor
from isd_workspace_protocol.commands import Command

URL = "http://127.0.0.1:4100"
ALLOW, DENY, STOP = "allow-once", "deny", "deny-and-stop"


class Asking:
    """One run of the service over a lab's project, with sessions that send commands.
    Made on the event loop, as the service makes it."""

    def __init__(self, lab: Lab, folder: Path, **wiring: Any) -> None:
        """``wiring`` is passed to ``agent_parts`` over what is here."""
        self.lab = lab
        self.fake = FakeCodex(folder / "codex", environment={})
        registry = lab.projects.registry
        settings = SettingsStore(registry)

        def forgets(uuid: str) -> int | None:
            entry = registry.by_uuid(uuid)
            return None if entry is None or entry.forgotten else entry.forgets

        self.worker = Worker()
        self.queue = Jobs(
            lab.data / "jobs.sqlite3",
            {"models.predict": self.worker},
            job_inputs.CHECKS,
        )
        jobs = ProjectJobs(self.queue, lab.projects)
        self.commands = Commands(
            policy_gate(settings.snapshot), jobs.operations, carried=jobs.carried
        )
        jobs.commands = self.commands
        self.tokens = TokenService(URL, settings.snapshot, forgets)
        wired: dict[str, Any] = {
            "secrets": ["5e" * 32],
            "commands": self.commands,
            "environment": lambda: dict(self.fake.environment),
            "codex": lambda host: CodexAdapter(
                host,
                executable=Path(sys.executable),
                launch_prefix=(str(FAKE_CODEX),),
                temp_root=folder / "tmp",
            ),
        }
        parts = agent_parts(lab.projects, settings, self.tokens, **(wired | wiring))
        self.launcher = parts.launcher
        self.core = parts.launcher.core
        self.started = 0

    async def session(self) -> tuple[SessionInfo, Stream]:
        self.started += 1
        ask = StartSession.model_validate(
            {
                "request_id": f"r{self.started}",
                "provider": "codex",
                "preset": "ask",
            }
        )
        info = await self.launcher.start(self.lab.ref, ask)
        return info, Stream(self.core, info.session_id)  # type: ignore[arg-type]

    async def send(self, info: SessionInfo, sent: dict[str, Any]) -> Reply:
        """As the session's command route does it: in a thread."""
        actor = Actor(kind="agent", session=info.session_id)
        return await asyncio.to_thread(
            self.commands.execute,
            self.lab.project,
            Command.model_validate(sent),
            actor,
            can_wait=True,
        )

    async def ask(
        self, info: SessionInfo, stream: Stream, sent: dict[str, Any]
    ) -> BridgeEvent:
        """Send a command that is to wait, and take the card that asks about it."""
        reply = await self.send(info, sent)
        assert reply.result.status == "pending_approval", reply.result
        return await stream.until(
            lambda e: (
                e.kind == "approval.requested" and e.data.get("kind") == "workspace"
            )
        )

    async def answer(
        self,
        info: SessionInfo,
        card: BridgeEvent,
        option: str,
        words: str | None = None,
    ) -> None:
        approval_id = card.data["approval_id"]
        reply = ApprovalReply(approval_id=approval_id, option=option, message=words)
        await self.core.reply(info.session_id, reply, actor=PERSON)

    def state(self, sent: dict[str, Any]) -> tuple[str, str | None]:
        """What the command's own route would say of it: its state and its message."""
        reply = self.commands.status(self.lab.project, sent["id"], PERSON)
        assert reply is not None
        error = reply.result.error
        return reply.result.status, None if error is None else error.message

    def jobs(self) -> int:
        return len(self.queue.list())

    async def busy(self, info: SessionInfo, stream: Stream) -> None:
        """A turn of the session that goes on until something ends it."""
        self.fake.next_turn_does_not_end()
        message = UserTurn(message_id=f"m{info.session_id}", text="go on")
        await self.core.send(info.session_id, message)
        await stream.kind("turn.started")

    async def close(self) -> None:
        await self.launcher.shutdown()
        self.queue.close()


@pytest.fixture
def lab(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Lab]:
    monkeypatch.setenv("ISD_STUDIO_DATA_DIR", str(tmp_path / "data"))
    made = Lab(tmp_path)
    yield made
    made.projects.close()


@asynccontextmanager
async def asking(lab: Lab, folder: Path, **wiring: Any) -> AsyncIterator[Asking]:
    service = Asking(lab, folder, **wiring)
    try:
        yield service
    finally:
        try:
            await service.close()
        finally:
            cleanup(service.fake)


def ended(card: BridgeEvent) -> Any:
    """What ends a card, as a predicate for its event."""
    return lambda e: (
        e.kind == "approval.resolved"
        and e.data["approval_id"] == card.data["approval_id"]
    )


def how(event: BridgeEvent) -> tuple[str, str, str | None]:
    return event.data["source"], event.data["reason"], event.data["option"]


# What the person is shown -------------------------------------------------------------


@scenario
async def test_the_card_says_what_runs_on_how_much_and_on_which_device(
    lab: Lab, tmp_path: Path
) -> None:
    async with asking(lab, tmp_path) as service:
        info, stream = await service.session()
        card = await service.ask(info, stream, submit())
        title = card.data["title"]
        assert title.startswith("Predict 1 sequence with 10M-Alpha (revision ")
        assert title.endswith("), on this computer's CPU.")
        assert card.data["kind"] == "workspace" and card.data["item_id"] is None
        assert [one["id"] for one in card.data["options"]] == [ALLOW, DENY, STOP]
        assert card.data.get("session_scope") is None
        detail = card.data["detail"]
        assert detail["command"] == {
            "op": "jobs.submit",
            "operation": "models.predict",
            "parameters": PREDICT,
            "device": "cpu",
        }
        assert detail["targets"] == [] and service.jobs() == 0


@scenario
async def test_text_from_outside_is_made_plain_short_and_free_of_paths(
    lab: Lab, tmp_path: Path
) -> None:
    long = "A" * 120 + "C" * 200 + "G" * 120
    records = [{"id": f"r{n}", "sequence": "GGGAAACCC"} for n in range(40)]
    records[0] = {"id": "a\u202eb\x07c\u200bd\ne", "sequence": long}
    records[1] = {"id": "/Users/someone/secret/run.fa", "sequence": "GGGAAACCC"}
    records[2] = {"id": "sk-abcdefghijklmnopqrstuvwx", "sequence": "GGGAAACCC"}
    async with asking(lab, tmp_path) as service:
        info, stream = await service.session()
        sent = submit({**PREDICT, "records": records})
        card = await service.ask(info, stream, sent)
        shown = card.data["detail"]["command"]["parameters"]["records"]
        assert shown[0]["id"] == "abcd e"
        cut = shown[0]["sequence"]
        assert len(cut) == 200 and "…" in cut
        assert cut.startswith("A" * 120) and cut.endswith("G" * 66)
        assert shown[1]["id"] == "run.fa"
        assert shown[2]["id"] == "<secret>"
        assert len(shown) == 20 and shown[17] == "… 21 more …"
        assert [shown[-2]["id"], shown[-1]["id"]] == ["r38", "r39"]
        assert card.data["title"].startswith("Predict 40 sequences with 10M-Alpha")


@pytest.mark.parametrize(("count", "shown"), [(19, 19), (20, 20), (21, 20), (500, 20)])
def test_only_a_list_that_would_be_shortened_is(count: int, shown: int) -> None:
    said = _shortened(list(range(count)))
    assert len(said) == shown and said[:17] == list(range(17))
    assert count != shown or said == list(range(count))
    assert said[-2:] == [count - 2, count - 1]
    named = _shortened({str(n): n for n in range(count)})
    assert len(named) == shown and list(named)[-1] == str(count - 1)


def test_the_card_of_any_command_is_made_plain_and_cut(tmp_path: Path) -> None:
    """Words, targets and argument names can be text from outside, whatever the
    operation: they are cleaned as the values are."""
    request = {
        "operation": "labels.set",
        "words": "Label dataset 7 '\u202eevil\x00'. " + "x" * 600,
        "args": {
            "la\u200bbel": "<secret> and \ud800 one\u2028two\rthree\tfour",
            "exact": "y" * 200,
            "over": "y" * 201,
        },
        "targets": ["isd://p/dataset/7?v=\u2066a" + "z" * 300],
    }
    card = _card("a1", "s1", request, tmp_path)
    assert card.title.startswith("Label dataset 7 'evil'. ")
    assert len(card.title) == 500 and "…" in card.title
    command = card.detail["command"]
    assert command["label"] == "<secret> and  one two three four"
    assert command["exact"] == "y" * 200
    assert len(command["over"]) == 200 and command["over"].count("…") == 1
    (target,) = card.detail["targets"]
    assert target.startswith("isd://p/dataset/7?v=a") and len(target) == 200
    # placed by the name as it is shown
    assert card.detail["agent_signs"] == [{"at": ["command", "label"], "count": 1}]


def test_a_sign_of_a_removed_secret_that_the_agent_wrote_is_told_as_its_own(
    tmp_path: Path,
) -> None:
    request = {
        "operation": "labels.set",
        "words": "Label it.",
        "args": {"label": "<secret>", "token": "sk-abcdefghijklmnopqrstuvwx"},
        "targets": [],
    }
    card = _card("a1", "s1", request, tmp_path)
    assert card.detail["command"]["token"] == "<secret>"
    assert card.detail["agent_signs"] == [{"at": ["command", "label"], "count": 1}]


def test_the_agents_signs_are_counted_in_what_a_card_shows(tmp_path: Path) -> None:
    token = "sk-abcdefghijklmnopqrstuvwx"
    args = {
        # the second sign stands in the middle, which is cut away
        "cut": "<secret>" + "a" * 150 + "<secret>" + "b" * 150,
        "both": f"<secret> {token}",
        "broken": "<sec\u200bret>",  # reads as a sign once it is shown
        "<secret>": "a name",
        "many": ["<secret>"] * 30,
        # Studio's sign is cut away here, and must be cut from what is counted too
        "moved": "<secret>" * 10 + "a" * 60 + f" {token} " + "b" * 100,
    }
    request = {"operation": "labels.set", "words": "x.", "args": args, "targets": []}
    card = _card("a1", "s1", request, tmp_path)
    assert card.detail["command"]["cut"].count("<secret>") == 1
    assert card.detail["command"]["both"] == "<secret> <secret>"
    said = {
        "/".join(map(str, sign["at"][1:])): sign["count"]
        for sign in card.detail["agent_signs"]
    }
    listed = {f"many/{n}": 1 for n in (*range(17), 18, 19)}
    assert said == {
        "cut": 1,
        "both": 1,
        "broken": 1,
        "<secret>": 1,
        "moved": 10,
        **listed,
    }


@pytest.mark.parametrize(
    "wrote",
    [
        # a word as long as the sign would be taken for a token after "Bearer"
        "Bearer <secret>",
        # a "/" after the sign's ">" begins no path; after a stand-in without its
        # brackets it would, and Studio's sign would be cut away with the path
        "<secret>/sub/sk-abcdefghijklmnopqrstuvwx/name",
    ],
)
def test_what_stands_for_a_sign_is_hidden_around_as_the_sign_is(
    wrote: str, tmp_path: Path
) -> None:
    request = {
        "operation": "labels.set",
        "words": "x.",
        "args": {"label": wrote},
        "targets": [],
    }
    card = _card("a1", "s1", request, tmp_path)
    assert card.detail["agent_signs"] == [{"at": ["command", "label"], "count": 1}]


# What becomes of the question ----------------------------------------------------------


@scenario
async def test_a_yes_applies_the_command_and_ends_the_card(
    lab: Lab, tmp_path: Path
) -> None:
    async with asking(lab, tmp_path) as service:
        info, stream = await service.session()
        sent = submit()
        card = await service.ask(info, stream, sent)
        await service.answer(info, card, ALLOW)
        assert how(await stream.until(ended(card))) == ("person", "answered", ALLOW)
        assert service.state(sent) == ("applied", None) and service.jobs() == 1
        assert service.core.requests(info.session_id) == []


@scenario
async def test_a_no_starts_nothing(lab: Lab, tmp_path: Path) -> None:
    async with asking(lab, tmp_path) as service:
        info, stream = await service.session()
        sent = submit()
        card = await service.ask(info, stream, sent)
        await service.answer(info, card, DENY)
        assert how(await stream.until(ended(card))) == ("person", "answered", DENY)
        status, message = service.state(sent)
        assert status == "rejected" and "did not approve" in str(message)
        assert service.jobs() == 0
        assert not [
            e for e in stream.seen if e.data.get("code") == "command-not-applied"
        ]


@scenario
async def test_deny_and_stop_ends_the_turns_other_questions_too(
    lab: Lab, tmp_path: Path
) -> None:
    async with asking(lab, tmp_path) as service:
        info, stream = await service.session()
        await service.busy(info, stream)
        first, second = submit(), submit({**PREDICT, "seed": 43})
        one = await service.ask(info, stream, first)
        two = await service.ask(info, stream, second)
        await service.answer(info, one, STOP)
        assert how(await stream.until(ended(two)))[:2] == ("void", "stopped")
        await stream.kind("turn.ended")
        await wait_until(lambda: service.state(second)[0] == "rejected", what="void")
        assert "did not approve" in str(service.state(first)[1])
        assert service.state(second)[1] == say("question_stopped")
        assert service.jobs() == 0


@scenario
async def test_deny_and_stop_on_an_earlier_turns_question_stops_nothing_else(
    lab: Lab, tmp_path: Path
) -> None:
    async with asking(lab, tmp_path) as service:
        info, stream = await service.session()
        service.fake.next_turn_asks("command")
        await service.core.send(info.session_id, UserTurn(message_id="m0", text="go"))
        theirs = await stream.kind("approval.requested")
        sent = submit()
        # asked in a turn, and left when that turn ended normally
        card = await service.ask(info, stream, sent)
        await service.answer(info, theirs, ALLOW)
        await stream.kind("turn.ended")
        assert card.turn_id is not None
        service.fake.next_turn_asks(
            "command"
        )  # a turn that runs, with its own question
        await service.core.send(info.session_id, UserTurn(message_id="m1", text="on"))
        running = await stream.until(
            lambda e: (
                e.kind == "approval.requested"
                and e.seq > card.seq
                and e.data["kind"] == "command"
            )
        )
        await service.answer(info, card, STOP)
        await asyncio.sleep(0.2)
        assert service.core.info(info.session_id).state != "idle"
        assert service.state(sent)[0] == "rejected"
        await service.answer(info, running, ALLOW)  # which nothing stopped
        assert how(await stream.until(ended(running))) == ("person", "answered", ALLOW)
        await stream.kind("turn.ended")


@scenario
async def test_a_stop_ends_the_question_and_its_command(
    lab: Lab, tmp_path: Path
) -> None:
    async with asking(lab, tmp_path) as service:
        info, stream = await service.session()
        await service.busy(info, stream)
        sent = submit()
        card = await service.ask(info, stream, sent)
        await service.core.interrupt(info.session_id)
        assert how(await stream.until(ended(card))) == ("void", "stopped", None)

        def written() -> bool:  # without anyone reading the command
            stored = lab.project.store.command(sent["id"])
            return stored is not None and stored.status == "rejected"

        await wait_until(written, what="the command to be written as expired")
        # a yes that comes by the command's own route after the Stop does nothing
        reply = service.commands.answer(lab.project, sent["id"], PERSON, allow=True)
        assert reply is not None and reply.result.status == "rejected"
        assert service.jobs() == 0
        with pytest.raises(AdapterError):
            await service.answer(info, card, ALLOW)


@scenario
async def test_a_void_request_takes_no_yes_even_before_it_is_written_down(
    lab: Lab, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async with asking(lab, tmp_path) as service:
        info, stream = await service.session()
        await service.busy(info, stream)
        sent = submit()
        card = await service.ask(info, stream, sent)
        status = service.commands.status
        monkeypatch.setattr(
            service.commands, "status", lambda *a: (_ for _ in ()).throw(OSError())
        )
        await service.core.interrupt(info.session_id)
        await stream.until(ended(card))
        await asyncio.sleep(0.1)
        monkeypatch.setattr(service.commands, "status", status)
        # nothing is written, and the same may be asked again all the same
        again = await service.send(info, submit())
        assert again.result.status == "pending_approval"
        reply = service.commands.answer(lab.project, sent["id"], PERSON, allow=True)
        assert reply is not None and reply.result.status == "rejected"
        assert service.jobs() == 0


@scenario
async def test_a_turn_that_ends_normally_leaves_the_question_open(
    lab: Lab, tmp_path: Path
) -> None:
    async with asking(lab, tmp_path) as service:
        info, stream = await service.session()
        service.fake.next_turn_asks("command")
        await service.core.send(info.session_id, UserTurn(message_id="m1", text="go"))
        theirs = await stream.kind("approval.requested")
        sent = submit()
        card = await service.ask(info, stream, sent)
        await service.answer(info, theirs, ALLOW)
        await stream.kind("turn.ended")
        assert service.state(sent)[0] == "pending_approval"
        (waiting,) = service.core.requests(info.session_id)
        assert waiting.request.approval_id == card.data["approval_id"]
        await service.answer(info, card, ALLOW)
        assert service.state(sent) == ("applied", None) and service.jobs() == 1


@scenario
async def test_a_session_that_closes_ends_its_questions(
    lab: Lab, tmp_path: Path
) -> None:
    async with asking(lab, tmp_path) as service:
        info, stream = await service.session()
        sent = submit()
        card = await service.ask(info, stream, sent)
        await service.launcher.close(info.session_id)
        assert how(await stream.until(ended(card))) == ("void", "session-closed", None)
        await wait_until(lambda: service.state(sent)[0] == "rejected", what="void")
        assert "session that asked has ended" in str(service.state(sent)[1])
        assert service.jobs() == 0


@scenario
async def test_a_runtime_that_dies_leaves_the_question_until_the_session_closes(
    lab: Lab, tmp_path: Path
) -> None:
    """Its turn fails, which the person did not stop, and the session goes on."""
    async with asking(lab, tmp_path) as service:
        info, stream = await service.session()
        service.fake.play({"pause": 1}, {"die": 3})
        await service.core.send(info.session_id, UserTurn(message_id="m1", text="go"))
        await stream.kind("turn.started")
        sent = submit()
        card = await service.ask(info, stream, sent)
        await stream.kind("turn.ended")
        assert service.state(sent)[0] == "pending_approval"
        assert [r.state for r in service.core.requests(info.session_id)] == ["waiting"]
        await service.launcher.close(info.session_id)
        assert how(await stream.until(ended(card))) == ("void", "session-closed", None)
        await wait_until(lambda: service.state(sent)[0] == "rejected", what="void")


def reasons_lost(stream: Stream) -> list[tuple[str, str]]:
    return [
        (e.data["approval_id"], e.data["message"])
        for e in stream.seen
        if e.data.get("code") == "reason-not-delivered"
    ]


@pytest.mark.parametrize("option", [DENY, STOP])
@scenario
async def test_what_the_person_wrote_with_a_no_is_told_to_who_asked(
    lab: Lab, tmp_path: Path, option: str
) -> None:
    async with asking(lab, tmp_path) as service:
        info, stream = await service.session()
        other, _ = await service.session()
        sent = submit()
        card = await service.ask(info, stream, sent)
        written = 'Use "Main"\u202e instead.\nSee /Volumes/Lab Disk/new.csv'
        await service.answer(info, card, option, written)
        await stream.until(ended(card))
        quoted = '"Use \\"Main\\" instead. See new.csv"'
        expected = f"{say('person_denied')} The person denied this command and wrote: {quoted}."
        assert service.state(sent) == ("rejected", expected)
        asked = Actor(kind="agent", session=info.session_id)
        # it is in the command's record, so another run of the service says it too
        jobs = ProjectJobs(service.queue, lab.projects)
        later = Commands(service.commands._gate, jobs.operations, carried=jobs.carried)
        for commands in (service.commands, later):
            reply = commands.status(lab.project, sent["id"], asked)
            assert reply is not None and reply.result.error is not None
            assert reply.result.error.message == expected
        another = Actor(kind="agent", session=other.session_id)
        assert later.status(lab.project, sent["id"], another) is None
        assert not reasons_lost(stream)


@pytest.mark.parametrize("written", [None, "", " \n "])
@scenario
async def test_a_no_without_words_says_no_more_than_that(
    lab: Lab, tmp_path: Path, written: str | None
) -> None:
    async with asking(lab, tmp_path) as service:
        info, stream = await service.session()
        sent = submit()
        card = await service.ask(info, stream, sent)
        await service.answer(info, card, DENY, written)
        await stream.until(ended(card))
        assert service.state(sent) == ("rejected", say("person_denied"))


@scenario
async def test_long_words_are_cut_and_words_with_a_yes_are_not_kept(
    lab: Lab, tmp_path: Path
) -> None:
    async with asking(lab, tmp_path) as service:
        info, stream = await service.session()
        no, yes = submit(), submit({**PREDICT, "seed": 43})
        card = await service.ask(info, stream, no)
        await service.answer(info, card, DENY, "a" * 900 + "the end")
        message = str(service.state(no)[1])
        assert "…" in message and message.endswith('the end".')
        assert len(message) < len(say("person_denied")) + 600
        card = await service.ask(info, stream, yes)
        await service.answer(info, card, ALLOW, "go on")
        assert service.state(yes) == ("applied", None)


@scenario
async def test_words_for_a_command_that_had_ended_are_said_not_to_have_arrived(
    lab: Lab, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async with asking(lab, tmp_path) as service:
        info, stream = await service.session()
        questions = service.commands.listener
        assert questions is not None
        lost = []
        for seed, option, written in (
            (43, DENY, None),
            (45, ALLOW, "go on"),
            (44, DENY, "not that one"),
        ):
            sent = submit({**PREDICT, "seed": seed})
            card = await service.ask(info, stream, sent)
            with monkeypatch.context() as patch:  # the card has not heard of it yet
                patch.setattr(questions, "settled", lambda approval_id: None)
                service.commands.answer(lab.project, sent["id"], PERSON, allow=False)
            await service.answer(info, card, option, written)
            assert how(await stream.until(ended(card))) == ("void", "withdrawn", None)
            assert service.state(sent) == ("rejected", say("person_denied"))
            lost.append(card.data["approval_id"])
        notice = await stream.until(
            lambda e: e.data.get("code") == "reason-not-delivered"
        )
        assert notice.data["approval_id"] == lost[2]  # a yes has no reason to lose
        assert [approval for approval, _ in reasons_lost(stream)] == lost[2:]


@scenario
async def test_a_no_that_cannot_be_written_keeps_its_words_for_the_next(
    lab: Lab, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async with asking(lab, tmp_path) as service:
        info, stream = await service.session()
        sent = submit()
        card = await service.ask(info, stream, sent)
        with monkeypatch.context() as patch:
            patch.setattr(
                type(lab.project), "why_read_only", lambda self: "the disk is full"
            )
            with pytest.raises(AdapterError, match="the disk is full"):
                await service.answer(info, card, DENY, "not that one")
        # nothing is lost: the request waits, and the window takes the answer back
        assert service.state(sent)[0] == "pending_approval"
        assert not reasons_lost(stream)
        await service.answer(info, card, DENY, "not that one")
        assert '"not that one"' in str(service.state(sent)[1])


@scenario
async def test_after_a_restart_the_command_has_expired(
    lab: Lab, tmp_path: Path
) -> None:
    async with asking(lab, tmp_path) as service:
        info, stream = await service.session()
        sent = submit()
        await service.ask(info, stream, sent)
        # the service stops without a word, and another one serves the project
        jobs = ProjectJobs(service.queue, lab.projects)
        later = Commands(service.commands._gate, jobs.operations, carried=jobs.carried)
        reply = later.answer(lab.project, sent["id"], PERSON, allow=True)
        assert reply is not None and reply.result.status == "rejected"
        assert reply.result.error is not None
        assert "restarted" in reply.result.error.message
        assert service.jobs() == 0


@scenario
async def test_an_answer_that_would_change_what_is_asked_is_not_taken(
    lab: Lab, tmp_path: Path
) -> None:
    async with asking(lab, tmp_path) as service:
        info, stream = await service.session()
        sent = submit()
        card = await service.ask(info, stream, sent)
        edited = ApprovalReply(
            approval_id=card.data["approval_id"],
            option=ALLOW,
            updated_input={"seed": 43},
        )
        with pytest.raises(AdapterError, match="cannot be changed"):
            await service.core.reply(info.session_id, edited, actor=PERSON)
        assert service.state(sent)[0] == "pending_approval" and service.jobs() == 0
        assert [r.state for r in service.core.requests(info.session_id)] == ["waiting"]


@scenario
async def test_a_voiding_that_the_bridge_did_not_see_ends_the_card_once_read(
    lab: Lab, tmp_path: Path
) -> None:
    """The service voids a session's questions when it learns that the session has
    ended, which the bridge may not have."""
    async with asking(lab, tmp_path) as service:
        info, stream = await service.session()
        sent = submit()
        card = await service.ask(info, stream, sent)
        service.commands.void_waiting(info.session_id)
        assert service.state(sent)[0] == "rejected"
        assert how(await stream.until(ended(card))) == ("void", "withdrawn", None)


@scenario
async def test_ending_a_request_that_is_not_there_does_nothing(
    lab: Lab, tmp_path: Path
) -> None:
    async with asking(lab, tmp_path) as service:
        info, _ = await service.session()
        service.core.end_workspace(info.session_id, "no-such-request")
        service.core.end_workspace("no-such-session", "no-such-request")


@scenario
async def test_a_yes_that_cannot_be_written_leaves_the_card_waiting(
    lab: Lab, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async with asking(lab, tmp_path) as service:
        info, stream = await service.session()
        sent = submit()
        card = await service.ask(info, stream, sent)
        with monkeypatch.context() as patch:
            patch.setattr(
                type(lab.project), "why_read_only", lambda self: "the disk is full"
            )
            with pytest.raises(AdapterError, match="the disk is full"):
                await service.answer(info, card, ALLOW)
        (waiting,) = service.core.requests(info.session_id)
        assert waiting.state == "waiting"
        assert service.state(sent)[0] == "pending_approval" and service.jobs() == 0
        await service.answer(info, card, ALLOW)
        assert service.state(sent) == ("applied", None) and service.jobs() == 1


@pytest.mark.parametrize("allow", [True, False])
@scenario
async def test_a_command_decided_on_its_own_route_ends_the_card(
    lab: Lab, tmp_path: Path, allow: bool
) -> None:
    async with asking(lab, tmp_path) as service:
        info, stream = await service.session()
        sent = submit()
        card = await service.ask(info, stream, sent)
        await asyncio.to_thread(
            service.commands.answer, lab.project, sent["id"], PERSON, allow=allow
        )
        assert how(await stream.until(ended(card))) == ("void", "withdrawn", None)
        assert service.core.requests(info.session_id) == []
        assert service.jobs() == int(allow)
        with pytest.raises(AdapterError):
            await service.answer(info, card, ALLOW)


@scenario
async def test_an_answer_on_a_card_whose_command_was_just_decided_ends_it(
    lab: Lab, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The word of the other decision has not reached the card yet."""
    async with asking(lab, tmp_path) as service:
        info, stream = await service.session()
        sent = submit()
        card = await service.ask(info, stream, sent)
        questions = service.commands.listener
        assert questions is not None
        with monkeypatch.context() as patch:
            patch.setattr(questions, "settled", lambda approval_id: None)
            service.commands.answer(lab.project, sent["id"], PERSON, allow=False)
        await service.answer(info, card, ALLOW)
        assert how(await stream.until(ended(card))) == ("void", "withdrawn", None)
        assert service.jobs() == 0


@scenario
async def test_a_command_decided_before_its_card_was_put_gets_none(
    lab: Lab, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async with asking(lab, tmp_path) as service:
        info, stream = await service.session()
        questions: Any = service.commands.listener
        waits = questions.waits

        def decided_first(project: Any, command_id: str, *rest: Any) -> None:
            service.commands.answer(project, command_id, PERSON, allow=False)
            waits(project, command_id, *rest)

        monkeypatch.setattr(questions, "waits", decided_first)
        reply = await service.send(info, submit())
        assert reply.result.status == "pending_approval"
        await asyncio.sleep(0.1)
        assert service.core.requests(info.session_id) == []
        assert not [e for e in stream.seen if e.kind == "approval.requested"]


@scenario
async def test_a_yes_for_what_has_changed_says_that_nothing_ran(
    lab: Lab, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async with asking(lab, tmp_path) as service:
        info, stream = await service.session()
        sent = submit()
        card = await service.ask(info, stream, sent)
        # what the command would run is no longer what the person was told
        monkeypatch.setattr(
            job_commands, "_words", lambda *args: "Predict with another model."
        )
        await service.answer(info, card, ALLOW)
        notice = await stream.until(
            lambda e: e.data.get("code") == "command-not-applied"
        )
        assert "no longer what the person was asked about" in notice.data["message"]
        assert notice.data["approval_id"] == card.data["approval_id"]
        assert how(await stream.until(ended(card))) == ("person", "answered", ALLOW)
        assert service.jobs() == 0


# The same command again ----------------------------------------------------------------


@scenario
async def test_the_same_command_is_not_asked_twice(lab: Lab, tmp_path: Path) -> None:
    async with asking(lab, tmp_path) as service:
        info, stream = await service.session()
        sent = submit()
        card = await service.ask(info, stream, sent)
        again = await service.send(info, sent)  # the same ID
        assert again.result.status == "pending_approval" and again.result.replayed
        other = await service.send(info, submit())  # another ID
        assert other.result.status == "rejected" and other.status == 409
        assert other.result.error is not None
        assert sent["id"] in other.result.error.message
        assert (
            service.commands.status(lab.project, other.result.command, PERSON) is None
        )
        different = await service.ask(info, stream, submit({**PREDICT, "seed": 44}))
        assert different.data["approval_id"] != card.data["approval_id"]
        assert len(service.core.requests(info.session_id)) == 2
        # once it is decided, the same may be asked again
        await service.answer(info, card, DENY)
        await service.ask(info, stream, submit())
        assert len(service.core.requests(info.session_id)) == 2


@scenario
async def test_one_command_sent_many_times_at_once_waits_and_is_asked_once(
    lab: Lab, tmp_path: Path
) -> None:
    async with asking(lab, tmp_path) as service:
        info, _ = await service.session()
        sent = submit()
        replies = await asyncio.gather(*(service.send(info, sent) for _ in range(6)))
        assert {reply.result.status for reply in replies} == {"pending_approval"}
        assert sum(not reply.result.replayed for reply in replies) == 1
        await asyncio.sleep(0.1)
        assert len(service.core.requests(info.session_id)) == 1


@scenario
async def test_the_same_command_sent_at_once_is_asked_once(
    lab: Lab, tmp_path: Path
) -> None:
    async with asking(lab, tmp_path) as service:
        info, _ = await service.session()
        replies = await asyncio.gather(
            *(service.send(info, submit()) for _ in range(6))
        )
        statuses = sorted(reply.result.status for reply in replies)
        assert statuses == ["pending_approval", *["rejected"] * 5]
        await asyncio.sleep(0.1)
        assert len(service.core.requests(info.session_id)) == 1


@scenario
async def test_each_session_is_asked_about_its_own(lab: Lab, tmp_path: Path) -> None:
    async with asking(lab, tmp_path) as service:
        first, one = await service.session()
        second, two = await service.session()
        card = await service.ask(first, one, submit())
        other = await service.ask(second, two, submit())  # the same command
        assert card.data["session_id"] == first.session_id
        assert other.data["session_id"] == second.session_id
        assert len(service.core.requests(first.session_id)) == 1
        assert len(service.core.requests(second.session_id)) == 1


@scenario
async def test_a_command_of_a_session_that_is_not_held_here_waits_without_a_card(
    lab: Lab, tmp_path: Path
) -> None:
    async with asking(lab, tmp_path) as service:
        info, _ = await service.session()
        await service.launcher.close(info.session_id)
        sent = submit()
        reply = await service.send(info, sent)
        # the gate refuses a session that has ended, or the question is not put
        assert reply.result.status in ("rejected", "pending_approval")
        assert service.jobs() == 0


# Cancelling ----------------------------------------------------------------------------


def cancel(lab: Lab, job_id: int) -> dict[str, Any]:
    uri = f"isd://{lab.project.uuid}/job/{job_id}"
    return {**submit(), "op": "jobs.cancel", "targets": [{"uri": uri}], "args": {}}


@scenario
async def test_a_cancel_says_whose_job_it_is(lab: Lab, tmp_path: Path) -> None:
    async with asking(lab, tmp_path) as service:
        first, one = await service.session()
        second, two = await service.session()
        service.worker.go.clear()
        mine = submit()
        card = await service.ask(first, one, mine)
        await service.answer(first, card, ALLOW)
        by_person = submit({**PREDICT, "seed": 45})
        reply = service.commands.execute(
            lab.project, Command.model_validate(by_person), PERSON, can_wait=True
        )
        assert reply.result.status == "applied"
        own, theirs = sorted(int(str(job["id"])) for job in service.queue.list())
        does = "predict 1 sequence with 10M-Alpha."
        card = await service.ask(first, one, cancel(lab, own))
        assert card.data["title"] == f"Cancel job {own}: {does}"
        card = await service.ask(first, one, cancel(lab, theirs))
        assert card.data["title"] == (
            f"Cancel job {theirs}, which was submitted from the ISD Studio window: {does}"
        )
        card = await service.ask(second, two, cancel(lab, own))
        assert card.data["title"] == (
            f"Cancel job {own}, which another agent session submitted: {does}"
        )
        assert card.data["detail"]["targets"] == [f"isd://{lab.project.uuid}/job/{own}"]
        await service.answer(second, card, ALLOW)
        await wait_until(
            lambda: service.queue.get(own)["status"] == "cancelled", what="cancelled"
        )
        service.worker.go.set()


@scenario
async def test_a_cancel_says_where_a_job_from_outside_the_window_came_from(
    lab: Lab, tmp_path: Path
) -> None:
    async with asking(lab, tmp_path) as service:
        info, stream = await service.session()
        service.worker.go.clear()
        for actor, seed in ((Actor(kind="local"), 43), (PERSON, 44)):
            sent = submit({**PREDICT, "seed": seed})
            reply = service.commands.execute(
                lab.project, Command.model_validate(sent), actor, can_wait=True
            )
            assert reply.result.status == "applied"
        command_line, unknown = sorted(int(str(j["id"])) for j in service.queue.list())
        with service.queue._db() as db:  # as a job that version 1.0 submitted is
            db.execute("DELETE FROM job_submitters WHERE job_id = ?", (unknown,))
        card = await service.ask(info, stream, cancel(lab, command_line))
        assert card.data["title"] == (
            f"Cancel job {command_line}, which was submitted from the command line or a "
            "script: predict 1 sequence with 10M-Alpha."
        )
        card = await service.ask(info, stream, cancel(lab, unknown))
        assert card.data["title"] == (
            f"Cancel job {unknown}: predict 1 sequence with 10M-Alpha. "
            "Who submitted it is not on record."
        )
        service.worker.go.set()


@scenario
async def test_a_cancel_says_how_far_the_job_is(lab: Lab, tmp_path: Path) -> None:
    async with asking(lab, tmp_path) as service:
        info, stream = await service.session()
        service.worker.go.clear()
        for seed in (43, 44):
            card = await service.ask(info, stream, submit({**PREDICT, "seed": seed}))
            await service.answer(info, card, ALLOW)
        running, queued = sorted(int(str(j["id"])) for j in service.queue.list())
        await wait_until(service.worker.started.is_set, what="the first to run")
        kept = service.queue.commanded(running)
        assert kept is not None
        started = Runs(lab.project).read(json.loads(kept.run)["id"]).started
        card = await service.ask(info, stream, cancel(lab, running))
        assert card.data["detail"]["command"] == {
            "op": "jobs.cancel",
            "state": "running",
            "started_at": started,
        }
        of_queued = cancel(lab, queued)
        card = await service.ask(info, stream, of_queued)
        assert card.data["detail"]["command"] == {
            "op": "jobs.cancel",
            "state": "queued",
        }
        # a yes does not depend on how far the job was when the question was put
        service.queue.cancel(running)
        await wait_until(
            lambda: service.queue.get(queued)["status"] == "running", what="the second"
        )
        await service.answer(info, card, ALLOW)
        assert service.state(of_queued) == ("applied", None)
        await asyncio.sleep(0.05)
        assert not [e for e in stream.seen if e.data.get("code") == "nothing-to-cancel"]
        await wait_until(
            lambda: service.queue.get(queued)["status"] == "cancelled", what="cancelled"
        )
        service.worker.go.set()


@scenario
async def test_a_cancel_of_parameters_that_say_nothing_names_the_operation(
    lab: Lab, tmp_path: Path
) -> None:
    async with asking(lab, tmp_path) as service:
        info, stream = await service.session()
        service.worker.go.clear()
        card = await service.ask(info, stream, submit())
        await service.answer(info, card, ALLOW)
        (job,) = (int(str(j["id"])) for j in service.queue.list())
        with service.queue._db() as db:  # as a job that version 1.0 took may be
            db.execute("UPDATE jobs SET parameters = '{}' WHERE id = ?", (job,))
        card = await service.ask(info, stream, cancel(lab, job))
        assert card.data["title"] == f"Cancel job {job}: run a models.predict job."
        service.worker.go.set()


def test_the_card_of_the_log_holds_nothing_the_record_does_not(
    lab: Lab, tmp_path: Path
) -> None:
    """The request is written to the session's log in the project's folder."""

    @scenario
    async def run() -> None:
        async with asking(lab, tmp_path) as service:
            info, stream = await service.session()
            records = [{"id": "/Users/someone/run.fa", "sequence": "GGGAAACCC"}]
            await service.ask(info, stream, submit({**PREDICT, "records": records}))
            await service.launcher.close(info.session_id)

    run()
    logs = (lab.folder / ".isd" / "runs").glob("*/events.jsonl")
    written = "".join(path.read_text(encoding="utf-8") for path in logs)
    cards = [
        json.loads(line)
        for line in written.splitlines()
        if '"approval.requested"' in line
    ]
    assert cards and "/Users/someone" not in json.dumps(cards)


# After the review -------------------------------------------------------------------


def notices(stream: Stream, code: str) -> list[str]:
    return [e.data["message"] for e in stream.seen if e.data.get("code") == code]


def test_two_names_that_read_alike_are_both_on_a_card(tmp_path: Path) -> None:
    sent = {"id": "a", "i\u200bd": "b", "/x/sequence": "c", "sequence": "d"}
    shown = _shown(sent, Hide(tmp_path))
    assert list(shown.values()) == ["a", "b", "c", "d"]
    assert list(shown) == ["id", "id (again)", "sequence", "sequence (again)"]
    long = {f"k{n}": n for n in range(40)} | {"\u2026": "its own"}
    assert list(_shortened(long).values())[-1] == "its own"


def test_the_targets_of_a_card_are_shortened(tmp_path: Path) -> None:
    targets = [f"isd://p/job/{n}?v=1" for n in range(200)]
    request = {"operation": "jobs.submit", "args": {}, "words": "x."}
    card = _card("a", "s", {**request, "targets": targets}, tmp_path)
    shown = card.detail["targets"]
    assert shown == [*targets[:17], "\u2026 181 more \u2026", *targets[-2:]]


def test_letters_that_show_as_nothing_are_left_out() -> None:
    assert _plain("a\u115f\u1160\u2800\u3164\uffa0b") == "ab"


def test_the_title_of_a_card_holds_no_path(tmp_path: Path) -> None:
    request = {
        "operation": "jobs.cancel",
        "args": {},
        "words": "Cancel job 1: run /Users/someone/secret/x.fa.",
        "targets": [],
    }
    card = _card("a", "s", request, tmp_path)
    assert "/Users/someone" not in card.title and "x.fa" in card.title


@scenario
async def test_the_device_on_a_card_is_the_one_that_was_chosen(
    lab: Lab, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    chosen = {"auto": "mps"}
    monkeypatch.setattr(job_commands, "select_device", lambda d: chosen.get(d, d))
    async with asking(lab, tmp_path) as service:
        info, stream = await service.session()
        sent = submit()
        sent["args"]["device"] = "auto"
        card = await service.ask(info, stream, sent)
        assert card.data["title"].endswith("), on this computer's GPU.")
        assert card.data["detail"]["command"]["device"] == "mps"


@scenario
async def test_the_same_job_said_another_way_is_asked_once(
    lab: Lab, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(job_commands, "select_device", lambda d: "cpu")
    async with asking(lab, tmp_path) as service:
        info, stream = await service.session()
        await service.ask(info, stream, submit())
        left_to_studio = submit()
        left_to_studio["args"]["device"] = "auto"
        spelled_out = submit({**PREDICT, "depth": None, "precision": None})
        for sent in (left_to_studio, spelled_out):
            reply = await service.send(info, sent)
            assert reply.result.error is not None
            assert reply.result.error.code == "conflict"


@scenario
async def test_what_was_asked_is_kept_small_and_only_until_it_is_settled(
    lab: Lab, tmp_path: Path
) -> None:
    async with asking(lab, tmp_path) as service:
        info, stream = await service.session()
        card = await service.ask(info, stream, submit())
        ((_, _, kept),) = service.commands._open
        assert len(kept) == 64
        await service.answer(info, card, DENY)
        assert not service.commands._open and not service.commands._kept
        await service.ask(info, stream, submit())
        await service.launcher.close(info.session_id)
        await wait_until(lambda: not service.commands._open, what="forgotten")


@scenario
async def test_deny_and_stop_stops_the_turn_where_the_no_cannot_be_kept(
    lab: Lab, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async with asking(lab, tmp_path) as service:
        info, stream = await service.session()
        await service.busy(info, stream)
        sent = submit()
        card = await service.ask(info, stream, sent)
        monkeypatch.setattr(
            type(lab.project), "why_read_only", lambda self: "the disk is full"
        )
        with pytest.raises(AdapterError, match="the disk is full"):
            await service.answer(info, card, STOP, "not that one")
        assert how(await stream.until(ended(card)))[:2] == ("void", "stopped")
        await stream.kind("turn.ended")
        assert notices(stream, "reason-not-delivered") == [
            "Your reason did not reach the agent: your no could not be saved."
        ]


@pytest.mark.parametrize("kept", [True, False])
@scenario
async def test_a_stop_that_fails_after_a_no_says_what_became_of_it(
    lab: Lab, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, kept: bool
) -> None:
    async with asking(lab, tmp_path) as service:
        info, stream = await service.session()
        await service.busy(info, stream)
        sent = submit()
        card = await service.ask(info, stream, sent)

        async def fails(session: object) -> None:
            raise AdapterError("no such turn")

        adapter = service.core._sessions[info.session_id].adapter
        monkeypatch.setattr(adapter, "interrupt", fails)
        if kept:
            await service.answer(info, card, STOP, "not that one")
        else:
            monkeypatch.setattr(
                type(lab.project), "why_read_only", lambda self: "the disk is full"
            )
            with pytest.raises(AdapterError, match="the disk is full"):
                await service.answer(info, card, STOP, "not that one")
        await stream.until(lambda e: e.data.get("code") == "stop-failed")
        (said,) = notices(stream, "stop-failed")
        assert said.startswith("Your no is kept.") is kept and "goes on" in said
        assert bool(notices(stream, "reason-not-delivered")) is not kept
        if kept:
            assert service.state(sent)[0] == "rejected"


@pytest.mark.parametrize("early", [False, True])
@scenario
async def test_what_a_stopped_turn_asked_cannot_become_a_question_later(
    lab: Lab, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, early: bool
) -> None:
    """Sent before the Stop (``early``) or after it, and the request reaches the session
    only when the turn that asked is over."""
    async with asking(lab, tmp_path) as service:
        if not early:  # the runtime goes on a little after the Stop
            service.fake.environment["FAKE_CODEX_IGNORE_INTERRUPT"] = "1"
        info, stream = await service.session()
        if early:
            await service.busy(info, stream)
        else:
            service.fake.play({"pause": 3}, {"say": "done"})
            message = UserTurn(message_id="m1", text="go")
            await service.core.send(info.session_id, message)
            await stream.kind("turn.started")
        listener = service.commands.listener
        assert listener is not None
        put, held = listener.waits, []
        monkeypatch.setattr(listener, "waits", lambda *args: held.append(args))
        sent = submit()
        if early:
            await service.send(info, sent)
        # the call returns once the turn has ended, so what comes after is sent beside it
        stopping = asyncio.create_task(service.core.interrupt(info.session_id))
        if not early:
            await asyncio.sleep(0.1)
            await service.send(info, sent)
        await stopping
        await stream.kind("turn.ended")
        put(*held[0])
        await asyncio.sleep(0.1)
        assert service.core.requests(info.session_id) == []
        assert service.state(sent) == ("rejected", say("question_stopped"))
        assert "Ask again" not in say("question_stopped")


@scenario
async def test_a_command_sent_just_after_a_stop_is_told_that_it_was_stopped(
    lab: Lab, tmp_path: Path
) -> None:
    async with asking(lab, tmp_path) as service:
        service.fake.environment["FAKE_CODEX_IGNORE_INTERRUPT"] = "1"
        info, stream = await service.session()
        service.fake.play({"pause": 3}, {"say": "done"})
        await service.core.send(info.session_id, UserTurn(message_id="m1", text="go"))
        await stream.kind("turn.started")
        stopping = asyncio.create_task(service.core.interrupt(info.session_id))
        await asyncio.sleep(0.1)
        sent = submit()
        card = await service.ask(info, stream, sent)
        assert how(await stream.until(ended(card)))[:2] == ("void", "stopped")
        await wait_until(lambda: service.state(sent)[0] == "rejected", what="void")
        assert service.state(sent)[1] == say("question_stopped")
        await stopping


@scenario
async def test_a_stop_voids_what_has_no_card_yet_while_its_turn_still_runs(
    lab: Lab, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async with asking(lab, tmp_path) as service:
        service.fake.environment["FAKE_CODEX_IGNORE_INTERRUPT"] = "1"
        info, stream = await service.session()
        service.fake.play({"pause": 3}, {"say": "done"})
        await service.core.send(info.session_id, UserTurn(message_id="m1", text="go"))
        await stream.kind("turn.started")
        monkeypatch.setattr(service.commands.listener, "waits", lambda *args: None)
        sent = submit()
        await service.send(info, sent)
        stopping = asyncio.create_task(service.core.interrupt(info.session_id))
        await asyncio.sleep(0.1)
        reply = service.commands.answer(lab.project, sent["id"], PERSON, allow=True)
        assert reply is not None and reply.result.status == "rejected"
        assert service.jobs() == 0
        await stopping


@scenario
async def test_a_stop_leaves_what_an_earlier_turn_asked(
    lab: Lab, tmp_path: Path
) -> None:
    async with asking(lab, tmp_path) as service:
        info, stream = await service.session()
        service.fake.next_turn_asks("command")
        await service.core.send(info.session_id, UserTurn(message_id="m0", text="go"))
        theirs = await stream.kind("approval.requested")
        sent = submit()
        card = await service.ask(info, stream, sent)
        await service.answer(info, theirs, ALLOW)
        await stream.kind("turn.ended")
        await service.busy(info, stream)
        await service.core.interrupt(info.session_id)
        await stream.kind("turn.ended")
        assert service.state(sent)[0] == "pending_approval"
        await service.answer(info, card, ALLOW)
        assert service.state(sent) == ("applied", None)


@scenario
async def test_a_yes_to_cancel_a_job_that_has_ended_says_nothing_was_left(
    lab: Lab, tmp_path: Path
) -> None:
    async with asking(lab, tmp_path) as service:
        info, stream = await service.session()
        service.worker.go.clear()
        card = await service.ask(info, stream, submit())
        await service.answer(info, card, ALLOW)
        (job,) = (int(str(j["id"])) for j in service.queue.list())
        sent = cancel(lab, job)
        card = await service.ask(info, stream, sent)
        service.worker.go.set()
        await wait_until(
            lambda: service.queue.get(job)["status"] == "succeeded", what="ended"
        )
        await service.answer(info, card, ALLOW)
        assert service.state(sent) == ("applied", None)
        notice = await stream.until(lambda e: e.data.get("code") == "nothing-to-cancel")
        assert notice.data["approval_id"] == card.data["approval_id"]
        reply = service.commands.status(lab.project, sent["id"], PERSON)
        assert reply is not None and reply.result.rev is not None  # ADR 0023, point 3
        assert notices(stream, "nothing-to-cancel") == [
            "The job had ended already, so there was nothing left to cancel."
        ]


@scenario
async def test_a_damaged_run_record_does_not_stop_a_cancel_being_asked(
    lab: Lab, tmp_path: Path
) -> None:
    async with asking(lab, tmp_path) as service:
        info, stream = await service.session()
        service.worker.go.clear()
        card = await service.ask(info, stream, submit())
        await service.answer(info, card, ALLOW)
        (job,) = (int(str(j["id"])) for j in service.queue.list())
        await wait_until(service.worker.started.is_set, what="the job to run")
        kept = service.queue.commanded(job)
        assert kept is not None
        run = json.loads(kept.run)["id"]
        (record,) = lab.project.folder.rglob(f"{run}/run.json")
        record.write_text("{", encoding="utf-8")
        card = await service.ask(info, stream, cancel(lab, job))
        assert card.data["detail"]["command"] == {
            "op": "jobs.cancel",
            "state": "running",
        }
        service.worker.go.set()


@scenario
async def test_a_request_that_has_ended_is_not_ended_again(
    lab: Lab, tmp_path: Path
) -> None:
    async with asking(lab, tmp_path) as service:
        info, stream = await service.session()
        card = await service.ask(info, stream, submit())
        for _ in range(2):
            service.core.end_workspace(info.session_id, card.data["approval_id"])
        await stream.until(ended(card))
        await asyncio.sleep(0.1)
        assert len([e for e in stream.seen if ended(card)(e)]) == 1


# After the second review -------------------------------------------------------------


def held_up(
    monkeypatch: pytest.MonkeyPatch, commands: Commands, name: str, fails: str = ""
) -> tuple[threading.Event, threading.Event]:
    """``Commands.<name>`` waits, as while another write holds the project: the event
    set when it is reached, and the one to set. With ``fails`` it then gives up."""
    reached, go = threading.Event(), threading.Event()
    real = getattr(commands, name)

    def held(*args: Any, **kwargs: Any) -> Any:
        reached.set()
        assert go.wait(60)
        if fails:
            raise Refused("unavailable", fails)
        return real(*args, **kwargs)

    monkeypatch.setattr(commands, name, held)
    return reached, go


@pytest.mark.parametrize("fails", ["", "the project is busy"])
@scenario
async def test_deny_and_stop_does_not_wait_long_for_a_slow_no(
    lab: Lab, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, fails: str
) -> None:
    monkeypatch.setattr(core, "_STOP_WAIT", 0.05)
    async with asking(lab, tmp_path) as service:
        info, stream = await service.session()
        await service.busy(info, stream)
        sent = submit()
        card = await service.ask(info, stream, sent)
        reached, go = held_up(monkeypatch, service.commands, "_settle", fails)
        no = service.answer(info, card, STOP, "not that one")
        answering = asyncio.create_task(no)
        try:
            await stream.kind("turn.ended")  # stopped, and the no is still being kept
            assert reached.is_set() and not answering.done()
            assert not [e for e in stream.seen if ended(card)(e)]
        finally:
            go.set()
        if fails:
            with pytest.raises(AdapterError, match=fails):
                await answering
            assert how(await stream.until(ended(card)))[:2] == ("void", "stopped")
            assert notices(stream, "reason-not-delivered") == [
                "Your reason did not reach the agent: your no could not be saved."
            ]
        else:
            await answering
            assert how(await stream.until(ended(card))) == ("person", "answered", STOP)
            status, message = service.state(sent)
            assert status == "rejected" and '"not that one"' in str(message)
            assert not reasons_lost(stream)


@pytest.mark.parametrize("fails", ["", "the project is busy"])
@scenario
async def test_a_slow_no_and_a_stop_that_fails(
    lab: Lab, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, fails: str
) -> None:
    """Nothing is said of the no before it is known. Where it is not kept the card ends:
    the Stop had voided what it asked about, though it did not reach the turn."""
    monkeypatch.setattr(core, "_STOP_WAIT", 0.05)
    async with asking(lab, tmp_path) as service:
        info, stream = await service.session()
        await service.busy(info, stream)
        card = await service.ask(info, stream, submit())
        tried = asyncio.Event()

        async def gives_up(session: object) -> None:
            tried.set()
            raise AdapterError("no such turn")

        adapter = service.core._sessions[info.session_id].adapter
        monkeypatch.setattr(adapter, "interrupt", gives_up)
        _, go = held_up(monkeypatch, service.commands, "_settle", fails)
        answering = asyncio.create_task(service.answer(info, card, STOP))
        try:
            await asyncio.wait_for(tried.wait(), 10)
            await asyncio.sleep(0.05)
            assert not notices(stream, "stop-failed")
        finally:
            go.set()
        if fails:
            with pytest.raises(AdapterError, match=fails):
                await answering
            # the notice of the failed Stop comes first
            assert how(await stream.until(ended(card)))[:2] == ("void", "stopped")
        else:
            await answering
            await stream.until(lambda e: e.data.get("code") == "stop-failed")
        (said,) = notices(stream, "stop-failed")
        assert said.startswith("Your no is kept.") is not bool(fails)


@scenario
async def test_a_stop_and_a_no_that_fails_leave_no_request_waiting(
    lab: Lab, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The person presses Stop while a plain no is being kept, and it is not."""
    async with asking(lab, tmp_path) as service:
        info, stream = await service.session()
        await service.busy(info, stream)
        card = await service.ask(info, stream, submit())
        reached, go = held_up(monkeypatch, service.commands, "_settle", "busy")
        no = service.answer(info, card, DENY, "not that one")
        answering = asyncio.create_task(no)
        try:
            assert await asyncio.to_thread(reached.wait, 10)
            await service.core.interrupt(info.session_id)
        finally:
            go.set()
        with pytest.raises(AdapterError, match="busy"):
            await answering
        assert how(await stream.until(ended(card)))[:2] == ("void", "stopped")
        assert reasons_lost(stream)


@pytest.mark.parametrize("fails", ["", "the project is busy"])
@scenario
async def test_deny_and_stop_ends_as_soon_as_the_no_is_known(
    lab: Lab, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, fails: str
) -> None:
    """The wait for a slow no is no wait for a quick one."""
    monkeypatch.setattr(core, "_STOP_WAIT", 30)
    async with asking(lab, tmp_path) as service:
        info, stream = await service.session()
        await service.busy(info, stream)
        card = await service.ask(info, stream, submit())
        _, go = held_up(monkeypatch, service.commands, "_settle", fails)
        go.set()
        answering = asyncio.create_task(service.answer(info, card, STOP))
        done, _ = await asyncio.wait({answering}, timeout=10)
        assert done
        assert (answering.exception() is not None) is bool(fails)


@scenario
async def test_a_yes_that_meets_a_stop_ends_the_card_as_stopped(
    lab: Lab, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async with asking(lab, tmp_path) as service:
        info, stream = await service.session()
        await service.busy(info, stream)
        card = await service.ask(info, stream, submit())
        reached, go = held_up(monkeypatch, service.commands, "answer")
        answering = asyncio.create_task(service.answer(info, card, ALLOW))
        try:
            assert await asyncio.to_thread(reached.wait, 10)
            await service.core.interrupt(info.session_id)
        finally:
            go.set()
        await answering
        assert how(await stream.until(ended(card)))[:2] == ("void", "stopped")
        assert service.jobs() == 0


@pytest.mark.parametrize("another", [None, "ended", "running"])
@scenario
async def test_a_call_that_arrives_after_its_stopped_turn_ended_is_void(
    lab: Lab, tmp_path: Path, another: str | None
) -> None:
    """Unless ``another`` turn has begun since, which nobody stopped."""
    async with asking(lab, tmp_path) as service:
        info, stream = await service.session()
        await service.busy(info, stream)
        await service.core.interrupt(info.session_id)
        await stream.kind("turn.ended")
        if another:
            if another == "ended":
                service.fake.next_turn_says("done")
            else:
                service.fake.next_turn_does_not_end()
            message = UserTurn(message_id="m2", text="on")
            await service.core.send(info.session_id, message)
            await stream.kind("turn.ended" if another == "ended" else "turn.started")
        sent = submit()
        card = await service.ask(info, stream, sent)
        if another:
            await service.answer(info, card, ALLOW)
            assert service.state(sent) == ("applied", None)
        else:
            assert how(await stream.until(ended(card)))[:2] == ("void", "stopped")
            await wait_until(lambda: service.state(sent)[0] == "rejected", what="void")
            assert service.state(sent)[1] == say("question_stopped")


@scenario
async def test_a_message_that_joins_a_turn_leaves_its_mark(
    lab: Lab, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async with asking(lab, tmp_path) as service:
        info, stream = await service.session()
        await service.busy(info, stream)
        monkeypatch.setattr(service.commands.listener, "waits", lambda *args: None)
        sent = submit()
        await service.send(info, sent)
        message = UserTurn(message_id="m2", text="also")
        await service.core.send(info.session_id, message)
        await service.core.interrupt(info.session_id)
        await stream.kind("turn.ended")
        assert service.state(sent) == ("rejected", say("question_stopped"))


@scenario
async def test_no_word_of_a_lost_reason_while_the_request_still_waits(
    lab: Lab, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async with asking(lab, tmp_path) as service:
        info, stream = await service.session()
        service.fake.next_turn_asks("command")
        await service.core.send(info.session_id, UserTurn(message_id="m1", text="go"))
        theirs = await stream.kind("approval.requested")
        card = await service.ask(info, stream, submit())
        await service.answer(info, theirs, ALLOW)
        await stream.kind("turn.ended")
        writes = type(lab.project).why_read_only
        monkeypatch.setattr(
            type(lab.project), "why_read_only", lambda self: "the disk is full"
        )
        with pytest.raises(AdapterError, match="the disk is full"):
            await service.answer(info, card, STOP, "not that one")
        await stream.until(lambda e: e.data.get("code") == "approval-not-given")
        assert not reasons_lost(stream)
        waiting = [
            r.request.approval_id for r in service.core.requests(info.session_id)
        ]
        assert waiting == [card.data["approval_id"]]
        # no turn was there to stop, so no word of a Stop, then or once the no is kept
        monkeypatch.setattr(type(lab.project), "why_read_only", writes)
        await service.answer(info, card, STOP)
        await stream.until(ended(card))
        assert not notices(stream, "stop-failed")
