"""``workspace.label``, the first operation of the command core (ADR 0003, section 1)."""

import sqlite3
from collections.abc import Iterator
from contextlib import closing
from pathlib import Path

import pytest

from isd_studio.workspace.commands import Allowed, Commands, Question, Reply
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
    number = content.create_project("Lab")["id"]
    assert isinstance(number, int)
    content.import_dataset(number, filename="a.csv", text="id,sequence\nr1,ACGU\n")
    output = tmp_path / "out.txt"
    output.write_text("x", encoding="utf-8")
    content.save_experiment(number, 1, "First", [("out", "report", output)])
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
