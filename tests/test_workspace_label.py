"""``workspace.label``, the first operation of the command core (ADR 0003, section 1)."""

import sqlite3
import unicodedata
from collections.abc import Iterator
from contextlib import closing
from pathlib import Path

import pytest

from isd_studio.workspace.commands import (
    Allowed,
    Asked,
    Commands,
    Denied,
    Question,
    Reply,
)
from isd_studio.workspace.content import Content
from isd_studio.workspace.hazard import Hazard
from isd_studio.workspace.ids import new_ulid
from isd_studio.workspace.operations import OPERATIONS
from isd_studio.workspace.projects import Project, Projects
from isd_workspace_protocol.commands import Command, Target
from isd_workspace_protocol.refs import format_revision
from isd_workspace_protocol.state import Actor

PERSON = Actor(kind="person")
AGENT = Actor(kind="agent", session="s1")
from isd_workspace_protocol import Actor

LOCAL = Actor(kind="local")


def no_hazard(folder: Path) -> list[Hazard]:
    return []


@pytest.fixture
def content(private_data_directory: Path) -> Iterator[Content]:
    made = Content(Projects(private_data_directory, port=4100, detector=no_hazard))
    yield made
    made.close()


@pytest.fixture
def project(content: Content, tmp_path: Path) -> Project:
    """One dataset, one experiment and one artifact, as version 1.0's routes make them."""
    number = content.create_project("Lab", actor=LOCAL)["id"]
    assert isinstance(number, int)
    content.import_dataset(
        number, filename="a.csv", text="id,sequence\nr1,ACGU\n", actor=LOCAL
    )
    output = tmp_path / "out.txt"
    output.write_text("x", encoding="utf-8")
    content.save_experiment(
        number, 1, "First", [("out", "report", output)], actor=LOCAL
    )
    return content.projects.get(number)


class Gate:
    def __init__(self) -> None:
        self.asked: list[Question] = []

    def __call__(self, question: Question) -> Allowed:
        self.asked.append(question)
        return Allowed()


@pytest.fixture
def gate() -> Gate:
    return Gate()


@pytest.fixture
def commands(gate: Gate) -> Commands:
    return Commands(gate, OPERATIONS)


def pin(project: Project, resource: str) -> str:
    """What a reader of ``resource`` was last given: a dataset's fingerprint, and for an
    experiment or an artifact the revision that changed it."""
    for revision in reversed(project.store.revisions()):
        for ref in revision.refs:
            uri, _, version = ref["uri"].partition("?v=")
            if uri.endswith("/" + resource):
                if resource.startswith("dataset/"):
                    return str(version)
                return format_revision(revision.rev, revision.lineage)
    raise AssertionError(resource)


def label(
    commands: Commands,
    project: Project,
    resource: str,
    text: str | None,
    *,
    version: str | None = None,
    actor: Actor = PERSON,
) -> Reply:
    uri = f"isd://{project.uuid}/{resource}?v={version or pin(project, resource)}"
    command = Command(
        protocol=1,
        id=new_ulid(),
        op="workspace.label",
        targets=[Target(uri=uri)],
        args={"label": text},
    )
    return commands.execute(project, command, actor, can_wait=True)


def labels(project: Project) -> dict[str, str]:
    database = project.folder / ".isd" / "studio.sqlite3"
    with closing(sqlite3.connect(database.as_uri() + "?mode=ro", uri=True)) as db:
        query = "SELECT resource, label FROM labels WHERE label IS NOT NULL"
        return dict(db.execute(query).fetchall())


def error(reply: Reply) -> str:
    assert reply.result.status == "rejected" and reply.result.error is not None
    return reply.result.error.code


@pytest.mark.parametrize("resource", ["dataset/1", "experiment/1", "artifact/1"])
def test_a_resource_is_labelled_and_its_setter_is_kept(
    project: Project, commands: Commands, gate: Gate, resource: str
) -> None:
    reply = label(commands, project, resource, "Figure-2b", actor=AGENT)
    assert (reply.status, reply.result.status) == (200, "applied")
    (ref,) = reply.result.refs
    assert ref.label == "Figure-2b"
    assert ref.uri.startswith(f"isd://{project.uuid}/{resource}?v=")
    assert labels(project) == {resource: "Figure-2b"}
    revision = project.store.revisions()[reply.result.rev - 1]  # type: ignore[operator]
    assert (revision.op, revision.refs) == (
        "workspace.label",
        [{"uri": ref.uri, "label": "Figure-2b"}],
    )
    # A name that version 1.0 gave is not a label.
    (first,) = gate.asked[0].targets
    assert (first.label, first.label_set_by) == (None, None)

    label(commands, project, resource, "Other")
    (second,) = gate.asked[1].targets
    assert second.label == "Figure-2b" and second.label_set_by is not None
    assert second.label_set_by.actor == {"kind": "agent", "session": "s1"}
    assert labels(project) == {resource: "Other"}


def test_a_label_is_one_resources_in_a_project(
    project: Project, commands: Commands
) -> None:
    label(commands, project, "dataset/1", "Main")
    taken = label(commands, project, "artifact/1", "Main")
    assert (error(taken), taken.status) == ("conflict", 409)
    assert labels(project) == {"dataset/1": "Main"}
    removed = label(commands, project, "dataset/1", None)
    assert removed.result.status == "applied" and removed.result.refs[0].label is None
    assert label(commands, project, "artifact/1", "Main").result.status == "applied"
    assert labels(project) == {"artifact/1": "Main"}


@pytest.mark.parametrize(
    "text",
    ["", " x", "x ", "@x", "a\nb", "x" * 101, "Dataset-7", "artifact-1", "Job-12"],
)
def test_text_that_cannot_be_a_label_is_refused(
    project: Project, commands: Commands, text: str
) -> None:
    reply = label(commands, project, "dataset/1", text)
    assert (error(reply), reply.status) == ("invalid", 422)
    assert labels(project) == {}


@pytest.mark.parametrize("resource", ["experiment/1", "artifact/1"])
def test_a_change_of_label_makes_an_older_pin_stale(
    project: Project, commands: Commands, resource: str
) -> None:
    before = pin(project, resource)
    label(commands, project, resource, "One")
    labelled = pin(project, resource)
    late = label(commands, project, resource, "Two", version=before)
    assert (error(late), late.status) == ("stale", 409)
    assert late.result.error is not None and late.result.error.current is not None
    assert list(late.result.error.current.values()) == [labelled]

    label(commands, project, resource, None)  # a removal moves the version too
    late = label(commands, project, resource, "Two", version=labelled)
    assert error(late) == "stale"


def test_a_dataset_is_pinned_by_its_records(
    project: Project, commands: Commands
) -> None:
    other = "sha256:" + "0" * 64
    assert error(label(commands, project, "dataset/1", "x", version=other)) == "stale"
    label(commands, project, "dataset/1", "One")
    # Its records are what they were, so the pin still holds.
    assert label(commands, project, "dataset/1", "Two").result.status == "applied"


@pytest.mark.parametrize("resource", ["experiment/1", "artifact/1"])
def test_setting_the_label_it_has_changes_neither_setter_nor_version(
    project: Project, commands: Commands, gate: Gate, resource: str
) -> None:
    label(commands, project, resource, "One")
    version = pin(project, resource)
    again = label(commands, project, resource, "One", actor=AGENT)
    assert again.result.status == "applied"
    assert again.result.refs[0].uri.endswith(version)
    after = label(commands, project, resource, "Two", version=version)
    assert after.result.status == "applied"
    (target,) = gate.asked[-1].targets
    assert target.label_set_by is not None
    assert target.label_set_by.actor == {"kind": "person"}


@pytest.mark.parametrize(
    ("uri", "expected"),
    [
        ("artifact/9?v=r1.aaaaaaaa", "not_found"),
        ("?v=r1.aaaaaaaa", "invalid"),
        ("file/a.txt?v=sha256:" + "0" * 64, "invalid"),
    ],
)
def test_what_cannot_be_labelled_is_refused(
    project: Project, commands: Commands, uri: str, expected: str
) -> None:
    command = Command(
        protocol=1,
        id=new_ulid(),
        op="workspace.label",
        targets=[Target(uri=f"isd://{project.uuid}/{uri}")],
        args={"label": "x"},
    )
    reply = commands.execute(project, command, PERSON, can_wait=True)
    assert error(reply) == expected


def test_one_command_labels_one_thing(project: Project, commands: Commands) -> None:
    targets = [
        Target(uri=f"isd://{project.uuid}/{name}?v={pin(project, name)}")
        for name in ("dataset/1", "artifact/1")
    ]
    command = Command(
        protocol=1,
        id=new_ulid(),
        op="workspace.label",
        targets=targets,
        args={"label": "x"},
    )
    reply = commands.execute(project, command, PERSON, can_wait=True)
    assert error(reply) == "invalid" and labels(project) == {}


def asking(gate: Gate) -> Commands:
    """Commands whose gate asks the person about everything."""

    def ask(question: Question) -> Asked:
        gate.asked.append(question)
        return Asked("changes_person_label")

    return Commands(ask, OPERATIONS)


@pytest.mark.parametrize("can_wait", [True, False])
@pytest.mark.parametrize(
    ("resource", "text"),
    [
        ("artifact/1", "Main"),  # taken
        ("artifact/1", "Dataset-7"),
        ("artifact/1", "x" * 500),
        ("artifact/9", "x"),
    ],
)
def test_nobody_is_asked_about_what_cannot_succeed(
    project: Project,
    commands: Commands,
    gate: Gate,
    resource: str,
    text: str,
    can_wait: bool,
) -> None:
    label(commands, project, "dataset/1", "Main")
    asked = len(gate.asked)
    version = pin(project, "artifact/1")
    uri = f"isd://{project.uuid}/{resource}?v={version}"
    command = Command(
        protocol=1,
        id=new_ulid(),
        op="workspace.label",
        targets=[Target(uri=uri)],
        args={"label": text},
    )
    reply = asking(gate).execute(project, command, AGENT, can_wait=can_wait)
    assert error(reply) in ("conflict", "invalid", "not_found")
    assert len(gate.asked) == asked


@pytest.mark.parametrize("can_wait", [True, False])
@pytest.mark.parametrize("text", ["Main", None])
def test_nobody_is_asked_about_no_change(
    project: Project,
    commands: Commands,
    gate: Gate,
    text: str | None,
    can_wait: bool,
) -> None:
    if text is not None:
        label(commands, project, "artifact/1", text)
    command = again(project, "artifact/1", text)
    reply = asking(gate).execute(project, command, AGENT, can_wait=can_wait)
    assert reply.result.status == "applied"


def again(project: Project, resource: str, text: str | None) -> Command:
    uri = f"isd://{project.uuid}/{resource}?v={pin(project, resource)}"
    return Command(
        protocol=1,
        id=new_ulid(),
        op="workspace.label",
        targets=[Target(uri=uri)],
        args={"label": text},
    )


@pytest.mark.parametrize(
    ("before", "after", "words", "replaces"),
    [
        (None, "Main", "Label artifact 1 'Main'.", None),
        ("Main", "Two", "Change the label of artifact 1 from 'Main' to 'Two'.", "Main"),
        ("Main", None, "Remove the label 'Main' from artifact 1.", "Main"),
        (
            "Main",
            "main",
            "Change the label of artifact 1 from 'Main' to 'main'.",
            "Main",
        ),
    ],
)
def test_the_question_says_what_would_change(
    project: Project,
    commands: Commands,
    gate: Gate,
    before: str | None,
    after: str | None,
    words: str,
    replaces: str | None,
) -> None:
    if before is not None:
        label(commands, project, "artifact/1", before)
    command = again(project, "artifact/1", after)
    reply = asking(gate).execute(project, command, AGENT, can_wait=True)
    assert reply.result.status == "pending_approval"
    stored = project.store.command(command.id)
    assert stored is not None
    request = stored.result["request"]
    assert (request["words"], request["replaces"]) == (words, {"label": replaces})
    assert request["args"] == {"label": after}


def test_where_only_the_person_can_the_refusal_says_so(
    project: Project, gate: Gate
) -> None:
    reply = asking(gate).execute(
        project, again(project, "artifact/1", "x"), AGENT, can_wait=False
    )
    assert error(reply) == "denied" and reply.result.error is not None
    assert reply.result.error.message.startswith("Only the person can do this")


@pytest.mark.parametrize(
    ("reason", "start"),
    [
        ("session_read_only", "This session may only read."),
        ("session_closed", "This session has ended."),
        ("not_for_agents", "An agent cannot do this."),
        ("person_only", "Only the person can do this"),
        ("unknown_preset", "The permission settings do not allow this."),
    ],
)
def test_a_denial_says_what_its_reason_means(
    project: Project, reason: str, start: str
) -> None:
    command = again(project, "artifact/1", "x")
    deny = Commands(lambda question: Denied(reason), OPERATIONS)
    reply = deny.execute(project, command, AGENT, can_wait=True)
    assert error(reply) == "denied" and reply.result.error is not None
    assert reply.result.error.message.startswith(start)


def test_a_denial_is_not_lifted_by_changing_nothing(project: Project) -> None:
    command = again(project, "artifact/1", None)
    deny = Commands(lambda question: Denied("session_read_only"), OPERATIONS)
    assert error(deny.execute(project, command, AGENT, can_wait=True)) == "denied"


@pytest.mark.parametrize(
    ("first", "second"),
    [
        ("Figure", "figure"),
        ("Straße", "STRASSE"),
        ("\u00e9tude", "e\u0301tude"),  # composed, then decomposed
        ("\u00c9tude", "e\u0301tude"),
        ("\u0390", "\u03aa\u0301"),  # its capital folds to another spelling of it
    ],
)
def test_labels_a_person_cannot_tell_apart_are_one_label(
    project: Project, commands: Commands, first: str, second: str
) -> None:
    label(commands, project, "dataset/1", first)
    assert error(label(commands, project, "artifact/1", second)) == "conflict"
    # The resource that has it may change its case or how it is written.
    assert label(commands, project, "dataset/1", second).result.status == "applied"


def test_a_label_is_kept_composed(project: Project, commands: Commands) -> None:
    label(commands, project, "dataset/1", "e\u0301tude")
    assert labels(project) == {"dataset/1": "\u00e9tude"}
    label(commands, project, "artifact/1", "e\u0301" * 100)  # 100 once composed
    assert labels(project)["artifact/1"] == "\u00e9" * 100
    # Four code points each, the most that one character decomposes to.
    longest = unicodedata.normalize("NFD", "\u1f82" * 100)
    label(commands, project, "experiment/1", longest)
    assert len(longest) == 400 and labels(project)["experiment/1"] == "\u1f82" * 100


def test_text_too_long_to_be_a_label_is_not_composed() -> None:
    """NFC takes quadratic time on a run of combining marks, and holds the interpreter."""
    text = "e\u0301" * 201
    args = OPERATIONS["workspace.label"].args.model_validate({"label": text})
    assert args.model_dump() == {"label": text}


@pytest.mark.parametrize("text", ["a\udcff", "x" * 1_000_000], ids=["surrogate", "1MB"])
def test_a_refused_label_is_not_kept_in_the_answer(
    project: Project, commands: Commands, text: str
) -> None:
    command = again(project, "dataset/1", text)
    reply = commands.execute(project, command, PERSON, can_wait=True)
    assert (error(reply), reply.status) == ("invalid", 422)
    assert reply.result.error is not None and len(reply.result.error.message) < 300
    assert commands.execute(project, command, PERSON, can_wait=True).result.replayed


def test_the_name_given_later_does_not_make_its_giver_the_labels_setter(
    project: Project, commands: Commands, gate: Gate
) -> None:
    label(commands, project, "artifact/1", "Main", actor=PERSON)
    version = pin(project, "artifact/1")  # a name is no part of it
    with project.store.transaction(AGENT.model_dump(), "artifacts.rename") as tx:
        uri = f"isd://{project.uuid}/artifact/1?v={tx.pending_version()}"
        tx.changed(uri, "Main", made=("label",))
    reply = label(
        commands, project, "artifact/1", "Other", version=version, actor=AGENT
    )
    assert reply.result.status == "applied"
    (target,) = gate.asked[-1].targets
    assert target.label_set_by is not None
    assert target.label_set_by.actor == {"kind": "person"}


def test_a_record_inside_a_dataset_is_not_labelled_in_its_place(
    project: Project, commands: Commands
) -> None:
    uri = f"isd://{project.uuid}/dataset/1/record/r1?v={pin(project, 'dataset/1')}"
    command = Command(
        protocol=1,
        id=new_ulid(),
        op="workspace.label",
        targets=[Target(uri=uri)],
        args={"label": "x"},
    )
    reply = commands.execute(project, command, PERSON, can_wait=True)
    assert error(reply) == "invalid" and labels(project) == {}
