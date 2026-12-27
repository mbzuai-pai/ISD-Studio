"""A command that only sets the view (ADR 0012, point 7): no revision, and no row keeps
what came of it.

The operation here is a test's own: it writes its note to a key of the state.
"""

import sqlite3
import threading
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from test_workspace_commands import (
    PERSON,
    TOUCH,
    Args,
    Gate,
    command,
    count,
    error,
    gate,
    no_hazard,
    project,
    projects,
    run,
)

from isd_studio.workspace.commands import (
    Applied,
    Asked,
    Commands,
    Denied,
    Refused,
    Reply,
    ViewOperation,
)
from isd_studio.workspace.ids import new_ulid
from isd_studio.workspace.projects import Project, Projects
from isd_studio.workspace.store import StateChange
from isd_workspace_protocol.commands import Command, Target
from isd_workspace_protocol.refs import ParsedRef, ResourceRef
from isd_workspace_protocol.state import Actor

__all__ = ["gate", "project", "projects"]  # pytest finds the fixtures here

ONE = Actor(kind="agent", session="s1")
TWO = Actor(kind="agent", session="s2")


def aim(
    change: StateChange,
    project: Project,
    args: Args,
    targets: tuple[ParsedRef, ...],
    actor: Actor,
) -> Applied:
    change.put("test", args.note)
    if args.note == "taken":  # after the write: a refusal keeps nothing of it
        raise Refused("conflict", "That is taken.")
    return Applied([ResourceRef(uri=f"isd://{project.uuid}/experiment/1")], "opened")


AIM = ViewOperation(Args, aim)


class Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


@pytest.fixture
def clock() -> Clock:
    return Clock()


@pytest.fixture
def commands(gate: Gate, clock: Clock) -> Commands:
    return Commands(gate, {"test.touch": TOUCH}, {"test.aim": AIM}, clock=clock)


def aimed(
    project: Project,
    note: str = "here",
    *,
    identifier: str | None = None,
    uri: str | None = None,
    args: dict[str, Any] | None = None,
) -> Command:
    return Command(
        protocol=1,
        id=identifier or new_ulid(),
        op="test.aim",
        targets=[Target(uri=uri or f"isd://{project.uuid}/experiment/1")],
        args={"note": note} if args is None else args,
    )


def state(project: Project) -> Any:
    return project.store.snapshot().state.get("test")


def place(project: Project) -> tuple[int, int, Any]:
    """What a command could have moved: the log, the counter and the state."""
    return count(project), project.store.state_rev, state(project)


def rows(project: Project) -> int:
    db = sqlite3.connect(project.folder / ".isd" / "studio.sqlite3")
    try:
        return int(db.execute("SELECT COUNT(*) FROM commands").fetchone()[0])
    finally:
        db.close()


def told(reply: Reply) -> tuple[str, int, bool]:
    return reply.result.status, reply.status, reply.result.replayed


@pytest.mark.parametrize("actor", [PERSON, ONE, Actor(kind="local")])
def test_it_sets_the_state_and_leaves_no_revision_and_no_row(
    project: Project, commands: Commands, gate: Gate, actor: Actor
) -> None:
    revisions, counter, _ = place(project)
    sent = aimed(project)
    reply = run(commands, project, sent, actor)
    assert told(reply) == ("applied", 200, False)
    assert reply.result.rev is None and reply.result.effect == "opened"
    assert [ref.uri for ref in reply.result.refs] == [
        f"isd://{project.uuid}/experiment/1"
    ]
    assert place(project) == (revisions, counter + 1, "here")
    assert rows(project) == 0
    # the gate is asked, as the sender, with nothing to wait for
    (question,) = gate.asked
    assert (question.actor, question.operation, question.can_wait) == (
        actor,
        "test.aim",
        False,
    )


def test_a_retry_is_answered_from_memory_and_changes_nothing(
    project: Project, commands: Commands, gate: Gate
) -> None:
    sent = aimed(project)
    first = run(commands, project, sent, ONE)
    run(commands, project, aimed(project, "elsewhere"), PERSON)
    before = place(project)
    again = run(commands, project, sent, ONE)
    assert told(again) == ("applied", 200, True)
    assert again.result == first.result.model_copy(update={"replayed": True})
    assert place(project) == before and len(gate.asked) == 2
    for found in (
        commands.status(project, sent.id, ONE),
        commands.status(project, sent.id, PERSON),
        commands.answer(project, sent.id, PERSON, allow=True),
    ):
        assert found is not None and told(found) == ("applied", 200, True)


def test_the_result_is_the_senders_and_the_persons_alone(
    project: Project, commands: Commands
) -> None:
    sent = aimed(project)
    run(commands, project, sent, ONE)
    before = place(project)
    assert commands.status(project, sent.id, TWO) is None
    assert error(run(commands, project, sent, TWO)) == ("invalid", 422)
    other = aimed(project, "another", identifier=sent.id)
    assert error(run(commands, project, other, ONE)) == ("invalid", 422)
    # and neither took the place of what is remembered
    assert told(run(commands, project, sent, ONE)) == ("applied", 200, True)
    assert place(project) == before


def test_a_write_cannot_take_the_id_while_it_is_remembered(
    project: Project, commands: Commands
) -> None:
    sent = aimed(project)
    run(commands, project, sent, PERSON)
    before = place(project)
    write = command(project, identifier=sent.id)
    assert error(run(commands, project, write)) == ("invalid", 422)
    assert place(project) == before and rows(project) == 0


@pytest.mark.parametrize(
    ("note", "answer", "code", "status"),
    [
        ("taken", None, "conflict", 409),
        ("here", Denied("session_closed"), "denied", 403),
        # nothing that only sets the view waits for the person
        ("here", Asked("preset_asks", "give it more"), "denied", 403),
    ],
)
def test_a_refusal_is_remembered_and_not_stored(
    project: Project,
    commands: Commands,
    gate: Gate,
    note: str,
    answer: Denied | Asked | None,
    code: str,
    status: int,
) -> None:
    if answer is not None:
        gate.answer = answer
    before = place(project)
    sent = aimed(project, note)
    assert error(run(commands, project, sent, ONE)) == (code, status)
    assert place(project) == before and rows(project) == 0
    asked = len(gate.asked)
    again = run(commands, project, sent, ONE)
    assert error(again) == (code, status) and again.result.replayed
    assert len(gate.asked) == asked


@pytest.mark.parametrize(
    ("changes", "code", "status"),
    [
        ({"args": {"note": 3}}, "invalid", 422),
        ({"args": {}}, "invalid", 422),
        (
            {"uri": "isd://00000000-0000-4000-8000-000000000000/experiment/1"},
            "not_found",
            404,
        ),
    ],
)
def test_what_is_not_a_command_of_this_project_is_refused(
    project: Project,
    commands: Commands,
    gate: Gate,
    changes: dict[str, Any],
    code: str,
    status: int,
) -> None:
    before = place(project)
    sent = aimed(project, **changes)
    assert error(run(commands, project, sent)) == (code, status)
    assert gate.asked == [] and place(project) == before and rows(project) == 0
    assert run(commands, project, sent).result.replayed


def test_after_ten_minutes_the_same_id_is_a_new_command(
    project: Project, commands: Commands, clock: Clock
) -> None:
    sent = aimed(project)
    run(commands, project, sent, ONE)
    clock.now += 599.0
    assert run(commands, project, sent, ONE).result.replayed
    clock.now += 1.0
    assert commands.status(project, sent.id, ONE) is None
    counter = project.store.state_rev
    run(commands, project, aimed(project, "elsewhere"), PERSON)
    again = run(commands, project, sent, ONE)
    assert told(again) == ("applied", 200, False)
    assert state(project) == "here" and project.store.state_rev == counter + 2


def test_after_a_restart_it_is_a_new_command(
    project: Project, commands: Commands, gate: Gate
) -> None:
    sent = aimed(project)
    run(commands, project, sent, ONE)
    restarted = Commands(gate, {}, {"test.aim": AIM})
    assert not run(restarted, project, sent, ONE).result.replayed


def test_a_hundred_of_one_sender_are_remembered(
    project: Project, commands: Commands
) -> None:
    theirs = aimed(project)
    run(commands, project, theirs, TWO)
    sent = [aimed(project, str(number)) for number in range(101)]
    for one in sent:
        run(commands, project, one, ONE)
    # the oldest of the sender's own is forgotten, and no one else's
    assert commands.status(project, sent[0].id, ONE) is None
    for kept in (sent[1], sent[100]):
        assert commands.status(project, kept.id, ONE) is not None
    assert commands.status(project, theirs.id, TWO) is not None


def test_a_command_sent_twice_at_once_is_applied_once(
    project: Project, gate: Gate
) -> None:
    applying, go = threading.Event(), threading.Event()
    applied: list[str] = []

    def slow(
        change: StateChange,
        inner: Project,
        args: Args,
        targets: tuple[ParsedRef, ...],
        actor: Actor,
    ) -> Applied:
        applied.append(args.note)
        applying.set()
        assert go.wait(10)
        return aim(change, inner, args, targets, actor)

    commands = Commands(gate, {}, {"test.aim": ViewOperation(Args, slow)})
    sent = aimed(project)
    replies: list[Reply] = []

    def send() -> None:
        replies.append(run(commands, project, sent, ONE))

    threads = [threading.Thread(target=send) for _ in range(2)]
    threads[0].start()
    assert applying.wait(10)
    threads[1].start()
    threads[1].join(0.2)
    go.set()
    for thread in threads:
        thread.join(10)
    assert applied == ["here"]
    assert sorted(reply.result.replayed for reply in replies) == [False, True]


def test_a_project_does_not_wait_for_another_s(
    projects: Projects, project: Project, lab: Project, gate: Gate
) -> None:
    applying, go = threading.Event(), threading.Event()

    def held(
        change: StateChange,
        inner: Project,
        args: Args,
        targets: tuple[ParsedRef, ...],
        actor: Actor,
    ) -> Applied:
        if inner.uuid == project.uuid:
            applying.set()
            assert go.wait(10)
        return aim(change, inner, args, targets, actor)

    commands = Commands(gate, {}, {"test.aim": ViewOperation(Args, held)})
    first = threading.Thread(target=run, args=(commands, project, aimed(project), ONE))
    first.start()
    assert applying.wait(10)
    replies: list[Reply] = []
    second = threading.Thread(
        target=lambda: replies.append(run(commands, lab, aimed(lab), ONE))
    )
    second.start()
    second.join(5)
    waited = second.is_alive()
    go.set()
    first.join(10)
    second.join(10)
    assert not waited and replies[0].status == 200


def test_what_a_service_cannot_write_is_not_remembered(
    tmp_path: Path, project: Project, commands: Commands, gate: Gate
) -> None:
    other = Projects(tmp_path / "data", port=4200, detector=no_hazard)
    sent = aimed(project)
    try:
        theirs = other.open(project.folder)
        assert error(run(commands, theirs, sent, ONE)) == ("not_owner", 409)
        assert gate.asked == []
    finally:
        other.close()
    assert told(run(commands, project, sent, ONE)) == ("applied", 200, False)


def test_an_operation_either_writes_or_sets_the_view(gate: Gate) -> None:
    with pytest.raises(ValueError):
        Commands(gate, {"test.aim": TOUCH}, {"test.aim": AIM})


@pytest.fixture
def lab(projects: Projects, tmp_path: Path) -> Iterator[Project]:
    work = tmp_path / "closed"
    work.mkdir()
    yield projects.create("Closed", work)


def test_a_closed_project_keeps_no_earlier_view(
    projects: Projects, lab: Project, commands: Commands
) -> None:
    """What is replaced is overwritten: the folder is one that people copy."""
    for note in ("seen-earlier " * 2000, "seen-since"):
        sent = aimed(lab, note, uri=f"isd://{lab.uuid}/experiment/1")
        assert run(commands, lab, sent).status == 200
    database = lab.folder / ".isd" / "studio.sqlite3"
    projects.close()
    held = b"".join(
        path.read_bytes() for path in database.parent.glob("studio.sqlite3*")
    )
    assert b"seen-since" in held and b"seen-earlier" not in held
