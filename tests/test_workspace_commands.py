"""Applying a command (ADR 0003, section 3; ADR 0006, section 4).

The operation here is a test's own: it changes the details of ``experiment/<n>``, whose
version is the revision that changed them last.
"""

import os
import subprocess
import sys
import threading
from collections.abc import Iterator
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
from isd_studio.workspace.store import Transaction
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
