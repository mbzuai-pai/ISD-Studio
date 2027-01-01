"""Applying a command (ADR 0003, section 3; ADR 0006, section 4).

The operation here is a test's own: it changes the details of ``experiment/<n>``, whose
version is the revision that changed them last.
"""

import os
import shutil
import subprocess
import sys
import threading
from collections.abc import Iterator, Mapping
from pathlib import Path
from typing import Any

import pytest

from isd_studio.workspace.commands import (
    Affected,
    Allowed,
    Asked,
    Commands,
    Denied,
    Found,
    Operation,
    Plan,
    Question,
    Refused,
    Reply,
)
from isd_studio.workspace.hazard import Hazard
from isd_studio.workspace.ids import new_ulid
from isd_studio.workspace.projects import Project, Projects
from isd_studio.workspace.store import StoreReadOnly, Transaction
from isd_studio.workspace.words import say
from isd_workspace_protocol.base import RequestModel
from isd_workspace_protocol.commands import Command, Target
from isd_workspace_protocol.refs import ParsedRef, ResourceRef, format_revision
from isd_workspace_protocol.state import Actor

PERSON = Actor(kind="person")
AGENT = Actor(kind="agent", session="s1")


def no_hazard(folder: Path) -> list[Hazard]:
    return []


class Args(RequestModel):
    note: str


def experiment(tx: Transaction, ref: ParsedRef) -> str:
    return f"experiment/{ref.path[0].id}"


def find(tx: Transaction, ref: ParsedRef) -> Found | None:
    row = tx.db.execute(
        "SELECT rev FROM made WHERE resource = ? AND aspect = 'details'",
        (experiment(tx, ref),),
    ).fetchone()
    if row is None:
        return None
    lineage = tx.pending_version().rpartition(".")[2]
    version = format_revision(row[0], lineage)
    uri = f"isd://{ref.project}/{experiment(tx, ref)}"
    (maker,) = tx.makers([(uri, "details", version)])
    return Found(version, maker)


def touch(
    tx: Transaction, project: Project, args: Args, targets: tuple[ParsedRef, ...]
) -> list[ResourceRef]:
    if args.note == "taken":
        raise Refused("conflict", "That is taken.")
    made = []
    for ref in targets:
        uri = f"isd://{project.uuid}/{experiment(tx, ref)}?v={tx.pending_version()}"
        tx.changed(uri, made=("details",))
        made.append(ResourceRef(uri=uri))
    return made


def check(
    tx: Transaction,
    args: Args,
    targets: tuple[ParsedRef, ...],
    affected: tuple[Affected, ...],
) -> Plan | None:
    if args.note == "nothing":
        return None
    return Plan("change an experiment", {"note": "as it was"})


TOUCH = Operation(Args, find, check, touch)


class Gate:
    def __init__(self) -> None:
        self.asked: list[Question] = []
        self.answer: Allowed | Denied | Asked = Allowed()

    def __call__(self, question: Question) -> Allowed | Denied | Asked:
        self.asked.append(question)
        if question.operation == "approvals.decide":
            return Allowed() if question.actor == PERSON else Denied("person_only")
        return self.answer


@pytest.fixture
def projects(tmp_path: Path) -> Iterator[Projects]:
    service = Projects(tmp_path / "data", port=4100, detector=no_hazard)
    yield service
    service.close()


@pytest.fixture
def project(projects: Projects, tmp_path: Path) -> Project:
    work = tmp_path / "work"
    work.mkdir()
    made = projects.create("Lab", work)
    with made.store.transaction({"kind": "person"}, "experiments.create") as tx:
        uri = f"isd://{made.uuid}/experiment/1?v={tx.pending_version()}"
        tx.changed(uri, made=("details",))
    return made


@pytest.fixture
def gate() -> Gate:
    return Gate()


@pytest.fixture
def commands(gate: Gate) -> Commands:
    return Commands(gate, {"test.touch": TOUCH})


def version(project: Project) -> str:
    """The version of the experiment as it is now."""
    last = [
        revision
        for revision in project.store.revisions()
        if any("experiment/1" in ref["uri"] for ref in revision.refs)
    ][-1]
    return format_revision(last.rev, last.lineage)


def command(
    project: Project,
    *,
    pin: str | None = None,
    note: str = "hello",
    op: str = "test.touch",
    identifier: str | None = None,
    uri: str | None = None,
) -> Command:
    if uri is None:
        uri = f"isd://{project.uuid}/experiment/1?v={pin or version(project)}"
    return Command(
        protocol=1,
        id=identifier or new_ulid(),
        op=op,
        targets=[Target(uri=uri)],
        args={"note": note},
    )


def run(
    commands: Commands,
    project: Project,
    sent: Command,
    actor: Actor = PERSON,
    *,
    can_wait: bool = True,
) -> Reply:
    return commands.execute(project, sent, actor, can_wait=can_wait)


def error(reply: Reply) -> tuple[str, int]:
    assert reply.result.status == "rejected" and reply.result.error is not None
    return reply.result.error.code, reply.status


def count(project: Project) -> int:
    return len(project.store.revisions())


# Applying, and sending again -----------------------------------------------------------


def test_a_command_is_applied_once_and_a_retry_gets_its_result(
    project: Project, commands: Commands, gate: Gate
) -> None:
    sent = command(project)
    before = count(project)
    first = run(commands, project, sent, AGENT)
    assert (first.status, first.result.status, first.result.replayed) == (
        200,
        "applied",
        False,
    )
    assert first.result.rev == before + 1 and count(project) == before + 1
    revision = project.store.revisions()[-1]
    assert (revision.actor, revision.op, revision.command) == (
        {"kind": "agent", "session": "s1"},
        "test.touch",
        sent.id,
    )
    assert [ref.uri for ref in first.result.refs] == [revision.refs[0]["uri"]]

    again = run(commands, project, sent, AGENT)
    assert again.result == first.result.model_copy(update={"replayed": True})
    assert again.status == 200 and count(project) == before + 1
    assert len(gate.asked) == 1
    stored = commands.status(project, sent.id, AGENT)
    assert stored is not None and stored.result == again.result


def test_the_same_id_with_another_body_is_refused_and_the_first_stays(
    project: Project, commands: Commands
) -> None:
    sent = command(project)
    first = run(commands, project, sent)
    other = command(project, identifier=sent.id, note="other")
    assert error(run(commands, project, other)) == ("invalid", 422)
    assert run(commands, project, sent).result.rev == first.result.rev


def test_a_command_sent_twice_at_once_is_applied_once(
    project: Project, gate: Gate
) -> None:
    applying, go = threading.Event(), threading.Event()

    def slow(
        tx: Transaction, inner: Project, args: Args, targets: tuple[ParsedRef, ...]
    ) -> list[ResourceRef]:
        applying.set()
        assert go.wait(10)
        return touch(tx, inner, args, targets)

    commands = Commands(gate, {"test.touch": Operation(Args, find, check, slow)})
    sent, before = command(project), count(project)
    replies: list[Reply] = []

    def send() -> None:
        replies.append(run(commands, project, sent))

    threads = [threading.Thread(target=send) for _ in range(2)]
    threads[0].start()
    assert applying.wait(10)
    threads[1].start()
    threads[1].join(0.2)
    go.set()
    for thread in threads:
        thread.join(10)
    assert count(project) == before + 1
    assert [reply.result.status for reply in replies] == ["applied", "applied"]
    assert sorted(reply.result.replayed for reply in replies) == [False, True]


@pytest.mark.parametrize("moves", [True, False])
def test_a_command_that_another_applied_meanwhile_is_replayed(
    project: Project, gate: Gate, monkeypatch: pytest.MonkeyPatch, moves: bool
) -> None:
    """The other one committed after this one looked. The answer is the first one's and
    nothing more is written, whether the target has moved on or not."""

    def still(tx: Transaction, ref: ParsedRef) -> Found:
        return Found(ref.version or "", None)

    operation = TOUCH if moves else Operation(Args, still, check, touch)
    commands = Commands(gate, {"test.touch": operation})
    sent = command(project)
    first = run(commands, project, sent)
    real = commands._replay
    missed: list[None] = []

    def miss_once(*args: Any) -> Reply | None:
        if not missed:
            missed.append(None)
            return None
        return real(*args)

    monkeypatch.setattr(commands, "_replay", miss_once)
    before = count(project)
    again = run(commands, project, sent)
    assert again.result == first.result.model_copy(update={"replayed": True})
    assert count(project) == before


_CHILD = """
import os, sys
from pathlib import Path

import test_workspace_commands as t

data, folder, body, when = sys.argv[1:]


def dies(*args):
    t.touch(*args)
    os._exit(17)


apply = dies if when == "before the commit" else t.touch
projects = t.Projects(Path(data), port=4200, detector=t.no_hazard)
commands = t.Commands(t.Gate(), {"test.touch": t.Operation(t.Args, t.find, t.check, apply)})
sent = t.Command.model_validate_json(body)
commands.execute(projects.open(Path(folder)), sent, t.PERSON, can_wait=True)
os._exit(17)  # before the answer reaches anyone
"""


@pytest.mark.parametrize("when", ["before the commit", "after the commit"])
def test_a_command_whose_process_died_is_applied_once_when_it_is_sent_again(
    tmp_path: Path, projects: Projects, project: Project, when: str
) -> None:
    sent, before, folder = command(project), count(project), project.folder
    projects.close()
    arguments = [str(tmp_path / "data"), str(folder), sent.model_dump_json(), when]
    # the tests' folder first, and then what this process was given to import from
    paths = [str(Path(__file__).parent), os.environ.get("PYTHONPATH", "")]
    child = subprocess.run(
        [sys.executable, "-c", _CHILD, *arguments],
        check=False,
        env={**os.environ, "PYTHONPATH": os.pathsep.join(filter(None, paths))},
        timeout=60,
    )
    assert child.returncode == 17
    again = Projects(tmp_path / "data", port=4100, detector=no_hazard)
    try:
        reopened = again.open(folder)
        reply = run(Commands(Gate(), {"test.touch": TOUCH}), reopened, sent)
        assert reply.result.status == "applied"
        assert reply.result.replayed == (when == "after the commit")
        assert count(reopened) == before + 1
    finally:
        again.close()


# What is refused -----------------------------------------------------------------------


def test_a_stale_pin_is_refused_with_the_version_there_is_now(
    project: Project, commands: Commands, gate: Gate
) -> None:
    old = version(project)
    assert run(commands, project, command(project)).status == 200
    before = count(project)
    late = command(project, pin=old)
    reply = run(commands, project, late)
    assert error(reply) == ("stale", 409)
    assert reply.result.error is not None
    assert reply.result.error.current == {late.targets[0].uri: version(project)}
    assert count(project) == before and len(gate.asked) == 1
    again = run(commands, project, late)
    assert again.result == reply.result.model_copy(update={"replayed": True})
    assert again.status == 409


@pytest.mark.parametrize(
    ("change", "expected"),
    [
        ({"op": "test.nothing"}, ("invalid", 422)),
        ({"note": "taken"}, ("conflict", 409)),
        ({"uri": "isd://{uuid}/experiment/1"}, ("invalid", 422)),
        ({"uri": "isd://{uuid}/experiment/9?v=r1.aaaaaaaa"}, ("not_found", 404)),
        (
            {
                "uri": "isd://6f1e2a3b-0000-4000-8000-000000000000/experiment/1?v=r1.aaaaaaaa"
            },
            ("not_found", 404),
        ),
    ],
)
def test_a_command_that_cannot_be_applied_changes_nothing_and_stays_refused(
    project: Project,
    commands: Commands,
    change: dict[str, str],
    expected: tuple[str, int],
) -> None:
    if "uri" in change:
        change = {"uri": change["uri"].format(uuid=project.uuid)}
    sent, before = command(project, **change), count(project)
    reply = run(commands, project, sent)
    assert error(reply) == expected and count(project) == before
    again = run(commands, project, sent)
    assert again.result.replayed and error(again) == expected


def test_arguments_that_the_operation_does_not_take_are_refused(
    project: Project, commands: Commands, gate: Gate
) -> None:
    sent = command(project)
    sent = sent.model_copy(update={"args": {"note": "x", "more": 1}})
    assert error(run(commands, project, sent)) == ("invalid", 422)
    assert gate.asked == []


# The gate --------------------------------------------------------------------------------


def test_the_gate_is_told_who_and_who_made_what_it_changes(
    project: Project, commands: Commands, gate: Gate
) -> None:
    sent = command(project)
    run(commands, project, sent, AGENT, can_wait=False)
    (question,) = gate.asked
    assert (
        question.actor,
        question.operation,
        question.project,
        question.can_wait,
    ) == (
        AGENT,
        "test.touch",
        project.uuid,
        False,
    )
    (target,) = question.targets
    assert target.uri == sent.targets[0].uri and target.label_set_by is None
    assert target.made_by is not None and target.made_by.actor == {"kind": "person"}


def test_a_denial_is_kept_and_a_retry_asks_nobody(
    project: Project, commands: Commands, gate: Gate
) -> None:
    gate.answer = Denied("session_read_only")
    sent, before = command(project), count(project)
    assert error(run(commands, project, sent, AGENT)) == ("denied", 403)
    gate.answer = Allowed()
    again = run(commands, project, sent, AGENT)
    assert again.result.replayed and error(again) == ("denied", 403)
    assert len(gate.asked) == 1 and count(project) == before
    assert run(commands, project, command(project), AGENT).status == 200


@pytest.mark.parametrize("without_project_json", [False, True])
def test_a_copy_has_no_question_waiting_and_follows_nobody(
    projects: Projects,
    project: Project,
    commands: Commands,
    gate: Gate,
    tmp_path: Path,
    without_project_json: bool,
) -> None:
    """The questions and the person's Follow were about sessions of the original."""
    gate.answer = Asked("changes_person_label")
    asked = command(project)
    assert run(commands, project, asked, AGENT).status == 202
    follow = {
        "follow_agent": "s1",
        "follow_paused": True,
        "focus_by": {"kind": "agent", "session": "s1"},
        "follow_tab": {"uri": f"isd://{project.uuid}/dataset/1"},
    }
    with project.store.change_state() as change:
        for key, value in follow.items():
            change.put(key, value)
    projects.close()
    shutil.copytree(project.folder, tmp_path / "a copy")
    if without_project_json:
        (tmp_path / "a copy" / ".isd" / "project.json").unlink()

    copy = projects.open(tmp_path / "a copy")
    decided = copy.store.command(asked.id)
    assert decided is not None and decided.status == "rejected"
    reply = run(commands, copy, asked, AGENT)
    assert error(reply) == ("expired", 202) and reply.result.replayed
    assert reply.result.error is not None
    assert reply.result.error.message == say("question_copied")
    assert not follow.keys() & copy.store.snapshot().state.keys()

    original = projects.open(project.folder)
    waiting = original.store.command(asked.id)
    assert waiting is not None and waiting.status == "pending_approval"
    assert original.store.snapshot().state == follow


def test_a_question_that_nobody_can_answer_is_a_denial_that_says_what_would_allow_it(
    project: Project, commands: Commands, gate: Gate
) -> None:
    gate.answer = Asked("changes_person_label", "give this session that permission")
    reply = run(commands, project, command(project), AGENT, can_wait=False)
    assert error(reply) == ("denied", 403)
    assert reply.result.error is not None
    assert "give this session that permission" in reply.result.error.message


def test_a_question_waits_for_the_person_and_says_what_is_to_be_decided(
    project: Project, commands: Commands, gate: Gate
) -> None:
    gate.answer = Asked("changes_person_label", "give this session that permission")
    sent, before = command(project), count(project)
    reply = run(commands, project, sent, AGENT)
    assert (reply.status, reply.result.status) == (202, "pending_approval")
    assert reply.result.approval_id is not None and reply.result.error is None
    again = run(commands, project, sent, AGENT)
    assert again.result == reply.result.model_copy(update={"replayed": True})
    assert again.status == 202 and len(gate.asked) == 1
    assert count(project) == before
    stored = project.store.command(sent.id)
    assert stored is not None and stored.result["request"] == {
        "operation": "test.touch",
        "words": "change an experiment",
        "replaces": {"note": "as it was"},
        "args": {"note": sent.args["note"]},
        "targets": [sent.targets[0].uri],
        "actor": {"kind": "agent", "session": "s1"},
        "reason": "changes_person_label",
        "grant": "give this session that permission",
    }


def test_a_question_is_void_after_a_restart(
    project: Project, commands: Commands, gate: Gate
) -> None:
    gate.answer = Asked("changes_person_label", "x")
    sent = command(project)
    run(commands, project, sent, AGENT)
    restarted = Commands(gate, {"test.touch": TOUCH})
    reply = restarted.status(project, sent.id, AGENT)
    assert reply is not None and error(reply) == ("expired", 202)
    assert reply.request is not None and reply.request["grant"] == "x"
    assert run(restarted, project, sent, AGENT).result == reply.result
    assert len(gate.asked) == 1
    stored = project.store.command(sent.id)
    assert stored is not None and stored.status == "rejected"
    assert stored.result["request"]["words"] == "change an experiment"


def test_two_requests_that_expire_one_question_both_answer(
    project: Project, commands: Commands, gate: Gate, monkeypatch: pytest.MonkeyPatch
) -> None:
    gate.answer = Asked("changes_person_label", "x")
    sent = command(project)
    run(commands, project, sent, AGENT)
    restarted = Commands(gate, {"test.touch": TOUCH})
    decide = project.store.decide_command

    def late(command_id: str, status: str, result: dict[str, Any]) -> None:
        decide(command_id, status, result)  # the other request was first
        decide(command_id, status, result)

    monkeypatch.setattr(project.store, "decide_command", late)
    reply = restarted.status(project, sent.id, AGENT)
    assert reply is not None and error(reply) == ("expired", 202)


# Whose command it is -------------------------------------------------------------------


@pytest.mark.parametrize("outcome", ["applied", "rejected", "pending_approval"])
def test_a_session_is_shown_its_own_commands_alone(
    project: Project, commands: Commands, gate: Gate, outcome: str
) -> None:
    other = Actor(kind="agent", session="s2")
    if outcome == "pending_approval":
        gate.answer = Asked("changes_person_label", "x")
    op = "test.nothing" if outcome == "rejected" else "test.touch"
    for sender in (AGENT, PERSON):
        sent = command(project, op=op)
        # a person is not asked to approve a command of their own here; the gate is a stand-in
        first = run(commands, project, sent, sender)
        assert first.result.status == outcome
        before = count(project), len(gate.asked)
        strangers = [other] if sender == AGENT else [other, AGENT]
        for stranger in strangers:
            assert commands.status(project, sent.id, stranger) is None
            again = run(commands, project, sent, stranger)  # the very same command
            assert error(again) == ("invalid", 422)
            assert again.request is None and again.result.refs == []
        assert (count(project), len(gate.asked)) == before
        for reader in (sender, PERSON, Actor(kind="local")):
            shown = commands.status(project, sent.id, reader)
            assert shown is not None and shown.result.status == outcome
        assert run(commands, project, sent, sender).result.replayed


def test_a_command_that_says_no_sender_is_no_sessions(
    project: Project, commands: Commands
) -> None:
    sent = command(project)
    record = {
        "result": {
            "command": sent.id,
            "status": "rejected",
            "refs": [],
            "error": {"code": "invalid", "message": "no"},
        },
        "http": 422,
    }
    project.store.record_command(sent.id, "digest", "rejected", record)
    assert commands.status(project, sent.id, AGENT) is None
    assert commands.status(project, sent.id, PERSON) is not None


# The person's answer -------------------------------------------------------------------


def waiting(
    commands: Commands,
    project: Project,
    gate: Gate,
    actor: Actor = AGENT,
    *,
    note: str = "hello",
) -> Command:
    """A command that was sent and now waits for the person. A session's next one has
    to ask something else: the same is not asked twice."""
    gate.answer = Asked("changes_person_label", "x")
    sent = command(project, note=note)
    assert run(commands, project, sent, actor).status == 202
    return sent


def status(project: Project, sent: Command) -> str:
    stored = project.store.command(sent.id)
    assert stored is not None
    return stored.status


def test_what_the_person_allows_is_applied_once_as_its_senders(
    project: Project, commands: Commands, gate: Gate
) -> None:
    sent, before = waiting(commands, project, gate), count(project)
    # the gate would still ask: the person's answer is the answer
    reply = commands.answer(project, sent.id, PERSON, allow=True)
    assert reply is not None and (reply.status, reply.result.status) == (200, "applied")
    assert not reply.result.replayed  # the answer that settled it is no retry
    assert count(project) == before + 1 and reply.result.rev == before + 1
    revision = project.store.revisions()[-1]
    assert (revision.actor, revision.command) == (
        {"kind": "agent", "session": "s1"},
        sent.id,
    )
    # it asked whether the person may answer, then about the command as it is now
    assert [(q.actor, q.operation) for q in gate.asked[-2:]] == [
        (PERSON, "approvals.decide"),
        (AGENT, "test.touch"),
    ]
    again = reply.result.model_copy(update={"replayed": True})
    assert run(commands, project, sent, AGENT).result == again
    second = commands.answer(project, sent.id, PERSON, allow=False)
    assert second is not None and second.result == again
    assert count(project) == before + 1


def test_what_the_person_denies_is_rejected(
    project: Project, commands: Commands, gate: Gate
) -> None:
    sent, before = waiting(commands, project, gate), count(project)
    reply = commands.answer(project, sent.id, PERSON, allow=False)
    assert reply is not None and error(reply) == ("denied", 403)
    assert reply.result.error is not None
    assert reply.result.error.message == say("person_denied")
    assert reply.request is not None  # what was asked is kept
    assert count(project) == before and status(project, sent) == "rejected"
    assert not reply.result.replayed
    again = reply.result.model_copy(update={"replayed": True})
    assert run(commands, project, sent, AGENT).result == again


def test_the_command_is_decided_again_at_the_answer(
    project: Project, commands: Commands, gate: Gate
) -> None:
    sent, before = waiting(commands, project, gate), count(project)
    gate.answer = Denied("session_read_only")  # tightened since it was sent
    reply = commands.answer(project, sent.id, PERSON, allow=True)
    assert reply is not None and error(reply) == ("denied", 403)
    assert reply.result.error is not None
    assert reply.result.error.message == say("denied_session_read_only")
    assert count(project) == before


def test_a_target_that_changed_since_the_question_is_not_written_over(
    project: Project, commands: Commands, gate: Gate
) -> None:
    sent = waiting(commands, project, gate)
    gate.answer = Allowed()
    assert run(commands, project, command(project), PERSON).status == 200
    before = count(project)
    reply = commands.answer(project, sent.id, PERSON, allow=True)
    assert reply is not None and error(reply) == ("stale", 409)
    assert count(project) == before


def test_what_the_person_was_told_must_still_be_so(
    project: Project, gate: Gate
) -> None:
    """A label moves without its target's version, so the pins do not tell."""
    now = {"note": "as it was"}

    def told(*_: object) -> Plan:
        return Plan("change an experiment", dict(now))

    commands = Commands(gate, {"test.touch": Operation(Args, find, told, touch)})
    sent, before = waiting(commands, project, gate), count(project)
    now["note"] = "something the person has not seen"
    reply = commands.answer(project, sent.id, PERSON, allow=True)
    assert reply is not None and error(reply) == ("stale", 409)
    assert reply.result.error is not None
    assert reply.result.error.message == say("question_outdated")
    assert count(project) == before


def test_a_sentence_that_would_read_otherwise_now_is_not_applied(
    project: Project, gate: Gate
) -> None:
    words = ["change an experiment"]

    def told(*_: object) -> Plan:
        return Plan(words[0], {"note": "as it was"})

    commands = Commands(gate, {"test.touch": Operation(Args, find, told, touch)})
    sent, before = waiting(commands, project, gate), count(project)
    words[0] = "change two experiments"
    reply = commands.answer(project, sent.id, PERSON, allow=True)
    assert reply is not None and error(reply) == ("stale", 409)
    assert count(project) == before


def test_only_the_person_answers(
    project: Project, commands: Commands, gate: Gate
) -> None:
    sent = waiting(commands, project, gate)
    for other in (AGENT, Actor(kind="local")):
        for command_id in (sent.id, new_ulid()):  # nor learns which IDs there are
            with pytest.raises(Refused) as refused:
                commands.answer(project, command_id, other, allow=True)
            assert refused.value.code == "denied"
    assert status(project, sent) == "pending_approval"
    assert commands.answer(project, new_ulid(), PERSON, allow=True) is None


def void(reply: Reply | None) -> None:
    assert reply is not None and error(reply) == ("expired", 202)
    assert reply.result.error is not None
    assert reply.result.error.message == say("question_void")


def test_a_question_of_a_session_that_has_ended_cannot_be_approved(
    project: Project, commands: Commands, gate: Gate
) -> None:
    sent, before = waiting(commands, project, gate), count(project)
    gate.answer = Denied("session_closed")
    void(commands.answer(project, sent.id, PERSON, allow=True))
    assert count(project) == before and status(project, sent) == "rejected"


def test_voiding_a_sessions_questions_is_for_good(
    project: Project, commands: Commands, gate: Gate
) -> None:
    other = Actor(kind="agent", session="s2")
    read = waiting(commands, project, gate, note="read")
    answered = waiting(commands, project, gate, note="answered")
    theirs = waiting(commands, project, gate, other)
    before = count(project)
    commands.void_waiting("s1")  # the session ended, or its turn was stopped
    later = waiting(commands, project, gate)
    gate.answer = Allowed()  # open again, if it ever was closed
    void(commands.status(project, read.id, AGENT))
    void(commands.answer(project, answered.id, PERSON, allow=True))
    assert count(project) == before
    for sent in (theirs, later):  # neither another session's nor one sent since
        reply = commands.answer(project, sent.id, PERSON, allow=False)
        assert reply is not None and error(reply) == ("denied", 403)


def test_stopping_a_turn_leaves_what_an_earlier_turn_asked(
    project: Project, commands: Commands, gate: Gate
) -> None:
    earlier = waiting(commands, project, gate, note="earlier")
    turn = commands.mark()
    stopped = waiting(commands, project, gate)
    commands.void_waiting("s1", since=turn)
    gate.answer = Allowed()
    refused = commands.answer(project, stopped.id, PERSON, allow=True)
    assert refused is not None and error(refused) == ("expired", 202)
    assert refused.result.error is not None
    assert refused.result.error.message == say("question_stopped")
    reply = commands.answer(project, earlier.id, PERSON, allow=True)
    assert reply is not None and reply.result.status == "applied"


def test_the_memory_of_a_question_ends_with_its_session(
    project: Project, commands: Commands, gate: Gate
) -> None:
    """Also of one that nothing ever settles, as where a Stop came before its card."""
    waiting(commands, project, gate)
    waiting(commands, project, gate, Actor(kind="agent", session="s2"))
    commands.void_waiting("s1", since=commands.mark())  # a Stop
    assert len(commands._open) == 2
    commands.void_waiting("s1")  # the session ended
    assert [session for _, session, _ in commands._open] == ["s2"]
    assert len(commands._kept) == 1


def test_settling_a_void_question_keeps_the_memory_of_a_newer_one(
    project: Project, commands: Commands, gate: Gate
) -> None:
    mark = commands.mark()
    first = waiting(commands, project, gate)
    commands.void_waiting("s1", since=mark)  # a Stop: void, and not written down yet
    waiting(commands, project, gate)  # so the same is asked anew
    commands.status(project, first.id, PERSON)  # which writes the first one down
    third = run(commands, project, command(project, note="hello"), AGENT)
    assert error(third) == ("conflict", 409)


def test_who_has_a_question_is_known_until_their_end_voids_it(
    project: Project, commands: Commands, gate: Gate
) -> None:
    """Whoever serves the commands asks, to void the questions of an ended session."""
    assert commands.askers() == set()
    waiting(commands, project, gate)
    waiting(commands, project, gate, Actor(kind="agent", session="s2"))
    both = {(project.uuid, "s1"), (project.uuid, "s2")}
    assert commands.askers() == both
    # a turn was stopped, and what an earlier turn asked can still be approved
    commands.void_waiting("s1", since=commands.mark())
    assert commands.askers() == both
    commands.void_waiting("s1")  # the session ended
    assert commands.askers() == {(project.uuid, "s2")}


def test_a_voiding_while_a_command_is_sent_reaches_it(project: Project) -> None:
    def stopped_meanwhile(question: Question) -> Asked:
        core.void_waiting("s1")
        return Asked("changes_person_label")

    core = Commands(stopped_meanwhile, {"test.touch": TOUCH})
    sent = command(project)
    assert run(core, project, sent, AGENT).status == 202
    void(core.status(project, sent.id, AGENT))


def test_a_stop_while_the_answer_is_at_work_still_counts(
    project: Project, gate: Gate
) -> None:
    stopping: list[str] = []

    def stopped_meanwhile(
        tx: Transaction,
        args: Args,
        targets: tuple[ParsedRef, ...],
        affected: tuple[Affected, ...],
    ) -> Plan | None:
        for session in stopping:
            core.void_waiting(session)
        return check(tx, args, targets, affected)

    core = Commands(
        gate, {"test.touch": Operation(Args, find, stopped_meanwhile, touch)}
    )
    sent, before = waiting(core, project, gate), count(project)
    stopping.append("s1")
    void(core.answer(project, sent.id, PERSON, allow=True))
    assert count(project) == before and status(project, sent) == "rejected"


def test_a_question_from_before_a_restart_cannot_be_approved(
    project: Project, commands: Commands, gate: Gate
) -> None:
    sent, before = waiting(commands, project, gate), count(project)
    restarted = Commands(gate, {"test.touch": TOUCH})
    reply = restarted.answer(project, sent.id, PERSON, allow=True)
    assert reply is not None and error(reply) == ("expired", 202)
    assert count(project) == before


@pytest.mark.parametrize(
    ("second", "moves"), [(True, True), (True, False), (False, True)]
)
def test_of_two_answers_at_once_one_counts(
    project: Project, gate: Gate, second: bool, moves: bool
) -> None:
    applying, go = threading.Event(), threading.Event()

    def slow(
        tx: Transaction, inner: Project, args: Args, targets: tuple[ParsedRef, ...]
    ) -> list[ResourceRef]:
        applying.set()
        assert go.wait(10)
        # one that moves no version leaves the second answer's checks passing
        return touch(tx, inner, args, targets) if moves else []

    commands = Commands(gate, {"test.touch": Operation(Args, find, check, slow)})
    sent, before = waiting(commands, project, gate), count(project)
    replies: list[Reply | None] = []

    def answer(allow: bool) -> None:
        replies.append(commands.answer(project, sent.id, PERSON, allow=allow))

    threads = [threading.Thread(target=answer, args=(a,)) for a in (True, second)]
    threads[0].start()
    assert applying.wait(10)
    threads[1].start()
    threads[1].join(0.3)  # it has read the question and waits for the write
    go.set()
    for thread in threads:
        thread.join(10)
    assert [r.result.status for r in replies if r] == ["applied", "applied"]
    assert sorted(r.result.replayed for r in replies if r) == [False, True]
    assert count(project) == before + 1


def test_an_answer_to_a_question_settled_since_it_was_read_changes_nothing(
    project: Project, commands: Commands, gate: Gate
) -> None:
    sent = waiting(commands, project, gate)
    commands.answer(project, sent.id, PERSON, allow=True)
    before = count(project)
    # as one that read it while it waited
    assert commands._settle(project, sent.id, True) is False
    assert count(project) == before and status(project, sent) == "applied"


def test_a_service_that_cannot_write_takes_no_answer(
    tmp_path: Path, project: Project, commands: Commands, gate: Gate
) -> None:
    sent = waiting(commands, project, gate)
    other = Projects(tmp_path / "data", port=4200, detector=no_hazard)
    try:
        theirs = other.open(project.folder)
        with pytest.raises(Refused) as refused:
            commands.answer(theirs, sent.id, PERSON, allow=True)
        assert refused.value.code == "not_owner"
    finally:
        other.close()
    assert status(project, sent) == "pending_approval"


def test_a_kind_that_is_not_known_is_shown_no_one_elses(
    project: Project, commands: Commands
) -> None:
    sent = command(project)
    run(commands, project, sent, PERSON)
    stranger = Actor(kind="somebody")  # as a newer Studio might add
    assert commands.status(project, sent.id, stranger) is None
    assert error(run(commands, project, sent, stranger)) == ("invalid", 422)
    assert commands.status(project, sent.id, Actor(kind="studio")) is not None


# A service that cannot write ---------------------------------------------------------------


def test_what_a_service_cannot_write_is_not_stored(
    tmp_path: Path, project: Project, commands: Commands, gate: Gate
) -> None:
    other = Projects(tmp_path / "data", port=4200, detector=no_hazard)
    try:
        theirs = other.open(project.folder)
        sent = command(project)
        reply = run(commands, theirs, sent)
        assert error(reply) == ("not_owner", 409) and gate.asked == []
        assert project.store.command(sent.id) is None
        unknown = command(project, op="test.nothing")
        assert error(run(commands, theirs, unknown)) == ("not_owner", 409)
    finally:
        other.close()
    assert run(commands, project, sent).status == 200

    project.close()
    assert error(run(commands, project, command(project, pin="r1.aaaaaaaa"))) == (
        "unavailable",
        503,
    )


def test_a_reader_shows_a_question_as_it_was_stored(
    tmp_path: Path, project: Project, commands: Commands, gate: Gate
) -> None:
    """After a restart the question is void, which only the owner may write down."""
    gate.answer = Asked("changes_person_label")
    sent = command(project)
    run(commands, project, sent, AGENT)
    other = Projects(tmp_path / "data", port=4200, detector=no_hazard)
    try:
        theirs = other.open(project.folder)
        assert theirs.why_read_only() is not None
        reply = Commands(gate, {"test.touch": TOUCH}).status(theirs, sent.id, PERSON)
        assert reply is not None and reply.result.status == "pending_approval"
    finally:
        other.close()


def test_a_database_replaced_behind_the_service_takes_no_command(
    project: Project, commands: Commands
) -> None:
    sent = command(project)
    database = project.folder / ".isd" / "studio.sqlite3"
    database.write_bytes(b"not a database" * 100)
    assert error(run(commands, project, sent)) == ("unavailable", 503)
    assert database.read_bytes() == b"not a database" * 100


def test_a_send_never_takes_a_waiting_command_over(
    project: Project, commands: Commands, gate: Gate, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The other one was stored after this one looked."""
    sent = command(project)
    gate.answer = Asked("made_by_another")
    run(commands, project, sent, AGENT)
    real = commands._replay
    missed: list[None] = []

    def miss_once(*args: Any) -> Reply | None:
        if not missed:
            missed.append(None)
            return None
        return real(*args)

    monkeypatch.setattr(commands, "_replay", miss_once)
    gate.answer = Allowed()
    before = count(project)
    other = run(commands, project, sent, Actor(kind="agent", session="s2"))
    assert error(other) == ("invalid", 422)
    assert count(project) == before
    waiting = commands.status(project, sent.id, AGENT)
    assert waiting is not None and waiting.result.status == "pending_approval"


def test_another_session_leaves_a_question_from_before_a_restart_as_it_was(
    project: Project, commands: Commands, gate: Gate
) -> None:
    gate.answer = Asked("made_by_another")
    sent = command(project)
    run(commands, project, sent, AGENT)
    stored = project.store.command(sent.id)
    restarted = Commands(gate, {"test.touch": TOUCH})
    other = Actor(kind="agent", session="s2")
    assert restarted.status(project, sent.id, other) is None
    assert error(run(restarted, project, sent, other)) == ("invalid", 422)
    assert project.store.command(sent.id) == stored


# Whoever puts a waiting command to the person -------------------------------------------


class Heard:
    """A listener that keeps what it is told, and can fail at it."""

    def __init__(self, fails: bool = False) -> None:
        self.waiting: list[tuple[str, str, dict[str, Any]]] = []
        self.over: list[str] = []
        self.fails = fails

    def waits(
        self,
        project: Project,
        command_id: str,
        approval_id: str,
        request: Mapping[str, Any],
    ) -> None:
        self.waiting.append((command_id, approval_id, dict(request)))
        if self.fails:
            raise RuntimeError("not now")

    def settled(self, approval_id: str) -> None:
        self.over.append(approval_id)
        if self.fails:
            raise RuntimeError("not now")


@pytest.mark.parametrize("fails", [False, True])
def test_a_listener_is_told_what_waits_and_what_no_longer_does(
    project: Project, commands: Commands, gate: Gate, fails: bool
) -> None:
    heard = commands.listener = Heard(fails)
    yes = waiting(commands, project, gate, note="yes")
    no = waiting(commands, project, gate, note="no")
    gone = waiting(commands, project, gate, note="gone")
    assert [one[0] for one in heard.waiting] == [yes.id, no.id, gone.id]
    assert heard.waiting[0][2]["words"] == "change an experiment"
    assert heard.over == []
    ids = [one[1] for one in heard.waiting]
    sent = command(project, note="yes").model_copy(update={"id": yes.id})
    assert run(commands, project, sent, AGENT).result.replayed
    assert len(heard.waiting) == 3  # a replay is not put again
    gate.answer = Allowed()
    reply = commands.answer(project, no.id, PERSON, allow=False)
    assert reply is not None and reply.result.status == "rejected"
    assert heard.over == [ids[1]]
    commands.answer(project, no.id, PERSON, allow=False)  # settled: not told again
    assert heard.over == [ids[1]]
    commands.drop(ids[2])
    reply = commands.status(project, gone.id, AGENT)
    assert reply is not None and reply.result.status == "rejected"
    assert heard.over == [ids[1], ids[2]]
    reply = commands.answer(project, yes.id, PERSON, allow=True)
    assert reply is not None and reply.result.status in ("applied", "rejected")
    assert heard.over == [ids[1], ids[2], ids[0]]


def test_the_same_asked_with_its_targets_in_another_order_is_the_same(
    project: Project, commands: Commands, gate: Gate
) -> None:
    with project.store.transaction({"kind": "person"}, "experiments.create") as tx:
        tx.changed(
            f"isd://{project.uuid}/experiment/2?v={tx.pending_version()}",
            made=("details",),
        )
    second = project.store.revisions()[-1]
    one = f"isd://{project.uuid}/experiment/1?v={version(project)}"
    two = (
        f"isd://{project.uuid}/experiment/2?v="
        f"{format_revision(second.rev, second.lineage)}"
    )

    def both(*uris: str) -> Command:
        sent = command(project, note="both").model_dump()
        return Command.model_validate({**sent, "targets": [{"uri": u} for u in uris]})

    gate.answer = Asked("changes_person_label", "x")
    first = both(one, two)
    assert run(commands, project, first, AGENT).status == 202
    again = run(
        commands, project, both(two, one).model_copy(update={"id": new_ulid()}), AGENT
    )
    assert error(again) == ("conflict", 409)
    assert again.result.error is not None and first.id in again.result.error.message


def test_a_command_that_was_not_stored_is_not_put_to_anyone(
    project: Project,
    commands: Commands,
    gate: Gate,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def cannot(*args: object) -> None:
        raise StoreReadOnly("closed", "closed", folder=project.folder)

    heard = commands.listener = Heard()
    monkeypatch.setattr(project.store, "record_command", cannot)
    gate.answer = Asked("changes_person_label", "x")
    reply = run(commands, project, command(project), AGENT)
    assert reply.result.status == "rejected" and heard.waiting == []


def test_the_same_asked_of_a_newer_version_is_asked_again(
    project: Project, commands: Commands, gate: Gate
) -> None:
    gate.answer = Asked("changes_person_label", "x")
    first = command(project, note="again")
    assert run(commands, project, first, AGENT).status == 202
    with project.store.transaction({"kind": "person"}, "experiments.create") as tx:
        tx.changed(
            f"isd://{project.uuid}/experiment/1?v={tx.pending_version()}",
            made=("details",),
        )
    later = command(project, note="again")
    assert later.targets != first.targets
    assert run(commands, project, later, AGENT).result.status == "pending_approval"
