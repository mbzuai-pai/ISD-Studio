"""``workspace.resolve``, ``.get`` and ``.list`` over HTTP (ADR 0003, sections 1 and 3)."""

import hashlib
import os
import sqlite3
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from urllib.parse import quote

import pytest
from fastapi import FastAPI
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient

from isd_studio import runtime
from isd_studio.changes_api import Reader
from isd_studio.commands_api import Caller, command_router
from isd_studio.reads_api import LONGEST_PAGE, LONGEST_QUERY, PAGE, reads_router
from isd_studio.workspace import reads
from isd_studio.workspace.commands import Allowed, Commands
from isd_studio.workspace.content import Content
from isd_studio.workspace.hazard import Hazard
from isd_studio.workspace.ids import new_ulid
from isd_studio.workspace.operations import OPERATIONS
from isd_studio.workspace.projects import Project, Projects
from isd_studio.workspace.store import ProjectStore
from isd_studio.workspace.words import say
from isd_workspace_protocol.reads import Listing, Resolution, Resource
from isd_workspace_protocol.state import Actor

PERSON = Actor(kind="person")
LOCAL = Actor(kind="local")
AGENT = Actor(kind="agent", session="01JF0000000000000000000000")
NOWHERE = "00000000-0000-4000-8000-000000000000"
ZERO = "sha256:" + "0" * 64
SCORES = b"id,score\nr1,0.5\n"
CONTENT = "sha256:" + hashlib.sha256(SCORES).hexdigest()


def no_hazard(folder: Path) -> list[Hazard]:
    return []


@pytest.fixture
def projects(private_data_directory: Path) -> Iterator[Projects]:
    made = Projects(private_data_directory, port=4100, detector=no_hazard)
    yield made
    made.close()


@dataclass
class Lab:
    """A project with two datasets, an experiment, and three artifacts of it: one in the
    folder, one outside it and one whose name is its own."""

    projects: Projects
    content: Content
    number: int
    project: Project
    scores: Path
    outside: Path
    made: int = 0
    """The revision that made the experiment and its artifacts."""

    @property
    def uuid(self) -> str:
        return self.project.uuid

    def ref(self, path: str, pin: str | None = None) -> str:
        uri = f"isd://{self.uuid}/{path}"
        return uri if pin is None else f"{uri}?v={pin}"

    def change(self, sql: str, *args: object) -> None:
        """Write what no operation writes yet."""
        with self.project.store.transaction(PERSON.model_dump(), "test") as tx:
            tx.db.execute(sql, args)

    def value(self, sql: str, *args: object) -> Any:
        with self.project.store.read() as db:
            return db.execute(sql, args).fetchone()[0]

    def dataset(self, number: int = 1) -> str:
        return str(self.value("SELECT version FROM datasets WHERE id = ?", number))

    def rev(self, number: int | None = None) -> str:
        """``r<N>.<lineage>`` of revision ``number``, or of the latest."""
        rev = self.project.store.rev if number is None else number
        return f"r{rev}.{self.project.store.lineage}"

    def after(self, steps: int = 0) -> str:
        """``r<N>.<lineage>``, ``steps`` revisions after the experiment was made."""
        return self.rev(self.made + steps)

    def label(self, uri: str, label: str | None, actor: Actor = PERSON) -> None:
        """Send ``workspace.label`` for ``uri``, as a client does with what it read."""
        app = FastAPI()
        app.include_router(
            command_router(
                Commands(lambda question: Allowed(), OPERATIONS),
                self.projects,
                lambda: Caller(actor, True),
            )
        )
        sent = TestClient(app).post(
            f"/workspace/projects/{self.number}/commands",
            json={
                "protocol": 1,
                "id": new_ulid(),
                "op": "workspace.label",
                "targets": [{"uri": uri}],
                "args": {"label": label},
            },
        )
        assert sent.json()["status"] == "applied", sent.text


@pytest.fixture
def lab(projects: Projects, tmp_path: Path) -> Lab:
    content = Content(projects)
    number = content.create_project("Lab", actor=LOCAL)["id"]
    assert isinstance(number, int)
    content.import_dataset(
        number,
        filename="a.csv",
        text="id,sequence,target\nr1,ACGUACGUAC,1.5\nr2,GGGG,\nchr1,ACGUACGUAC,\n"
        "chr1:2-3,UU,\nshared,AC,\nDataset-9,A,\n",
        actor=LOCAL,
    )
    given = tmp_path / "b.csv"
    given.write_text("id,sequence\nshared,ACGUAC\nseq with space,AC\n")
    content.import_dataset(number, path=given, actor=LOCAL)
    project = projects.get(number)
    scores = project.folder / "results" / "scores.csv"
    scores.parent.mkdir()
    scores.write_bytes(SCORES)
    outside = tmp_path / "outside.csv"
    outside.write_bytes(SCORES)
    content.save_experiment(
        number,
        1,
        "screen",
        [
            ("scores", "predictions", scores),
            ("elsewhere", "predictions", outside),
            ("scores again", "report", scores),
        ],
        actor=LOCAL,
    )
    return Lab(projects, content, number, project, scores, outside, project.store.rev)


def application(projects: Projects, actor: Actor = PERSON) -> FastAPI:
    app = FastAPI()
    app.add_middleware(runtime.RefuseCrossOrigin)
    app.include_router(reads_router(projects, lambda: Reader(actor)))
    return app


def ask(
    projects: Projects, lab: Lab, route: str, text: str, actor: Actor = PERSON
) -> Any:
    name = "q" if route == "resolve" else "ref"
    with TestClient(application(projects, actor)) as asked:
        return asked.get(
            f"/workspace/projects/{lab.number}/{route}?{name}={quote(text, safe='')}"
        )


def matches(lab: Lab, text: str, actor: Actor = PERSON) -> list[tuple[str, str]]:
    """What ``resolve`` answers for ``text``: each reference and its state."""
    reply = ask(lab.projects, lab, "resolve", text, actor)
    assert reply.status_code == 200, reply.text
    body = Resolution.model_validate(reply.json())
    assert (body.lineage, body.rev) == (
        lab.project.store.lineage,
        lab.project.store.rev,
    )
    return [(match.ref.uri, match.state) for match in body.matches]


def state_of(lab: Lab, path: str, pin: str | None = None, actor: Actor = PERSON) -> str:
    ((_, state),) = matches(lab, lab.ref(path, pin), actor)
    return state


def got(lab: Lab, path: str, pin: str | None = None, actor: Actor = PERSON) -> Resource:
    reply = ask(lab.projects, lab, "resource", lab.ref(path, pin), actor)
    assert reply.status_code == 200, reply.text
    return Resource.model_validate(reply.json())


# References ------------------------------------------------------------------------


def test_a_reference_with_no_pin_is_pinned_at_the_latest_version(lab: Lab) -> None:
    for path, latest in (
        ("dataset/1", lab.dataset()),
        ("dataset/1/record/r1", lab.dataset()),
        ("dataset/1/record/r1/region/3-6", lab.dataset()),
        ("dataset/1/record/r1/pair/1-10", lab.dataset()),
        ("experiment/1", lab.after()),
        ("artifact/1", lab.after()),
    ):
        assert matches(lab, lab.ref(path)) == [(lab.ref(path, latest), "current")], path


def test_a_match_is_shown_by_its_label_or_its_name(lab: Lab) -> None:
    def shown(path: str) -> str | None:
        reply = ask(lab.projects, lab, "resolve", lab.ref(path))
        name = reply.json()["matches"][0]["ref"]["label"]
        return None if name is None else str(name)

    assert shown("dataset/1") == "a.csv"
    assert shown("dataset/1/record/r1") == "r1"
    assert shown("dataset/1/record/r1/region/3-6") == "r1:3-6"
    assert shown("dataset/1/record/r1/pair/1-10") == "r1:1-10 pair"
    assert shown("artifact/1") == "scores"
    lab.label(lab.ref("artifact/1", lab.after()), "Figure-2")
    assert shown("artifact/1") == "Figure-2"


def test_a_pin_of_another_version_is_gone_and_is_left_as_it_was_asked(
    lab: Lab,
) -> None:
    for path, pin in (
        ("dataset/1", ZERO),
        ("dataset/1/record/r1", ZERO),
        ("experiment/1", lab.after(-1)),
        ("artifact/1", lab.rev(1)),
        ("artifact/1", ZERO),
        ("artifact/1", "r3.00000000"),  # the same number of another log
    ):
        asked = lab.ref(path, pin)
        assert matches(lab, asked) == [(asked, "gone")], asked


@pytest.mark.parametrize("path", ["experiment/1", "artifact/1"])
def test_a_pin_from_before_a_rename_is_stale(lab: Lab, path: str) -> None:
    """Nothing of what it named is lost: only the label has changed since."""
    before = lab.ref(path, lab.after())
    lab.label(before, "One")
    assert matches(lab, before) == [(before, "stale")]
    answer = ask(lab.projects, lab, "resource", before).json()
    assert (answer["state"], answer["label"]["text"], answer["ref"]["uri"]) == (
        "stale",
        "One",
        lab.ref(path, lab.after(1)),
    )
    named = lab.ref(path, lab.after(1))
    assert matches(lab, named) == [(named, "current")]
    lab.label(named, None)  # the label taken off again
    for old in (before, named):
        assert matches(lab, old) == [(old, "stale")]
    assert ask(lab.projects, lab, "resource", before).json()["label"] is None
    # before the thing was made, past what it has, and of another log
    for pin in (lab.after(-1), lab.after(9), f"r{lab.made}.00000000"):
        never = lab.ref(path, pin)
        assert matches(lab, never) == [(never, "gone")], pin


@pytest.mark.parametrize("path", ["experiment/1", "artifact/1"])
def test_a_pin_from_before_the_thing_itself_changed_is_gone(
    lab: Lab, path: str
) -> None:
    before = lab.ref(path, lab.after())
    lab.label(before, "One")
    named = lab.ref(path, lab.after(1))
    with lab.project.store.transaction(PERSON.model_dump(), "test") as tx:
        tx.changed(named, made=("details",))  # as an update of its details will
    for old in (before, named):
        assert matches(lab, old) == [(old, "gone")]
    changed = lab.ref(path, lab.after(2))
    assert matches(lab, changed) == [(changed, "current")]
    lab.label(changed, "Two")
    assert matches(lab, changed) == [(changed, "stale")]
    assert matches(lab, named) == [(named, "gone")]


def test_what_cannot_be_read_is_missing_and_not_stale(lab: Lab) -> None:
    before = lab.ref("artifact/2", lab.after())  # outside the project's folder
    lab.label(before, "Away")
    assert matches(lab, before) == [(before, "stale")]
    session = Actor(kind="agent", session="s-1")
    assert matches(lab, before, session) == [(before, "missing")]


def test_both_versions_of_an_artifact_are_current(lab: Lab) -> None:
    for pin in (lab.after(), CONTENT):
        asked = lab.ref("artifact/1", pin)
        assert matches(lab, asked) == [(asked, "current")]


def test_a_label_moves_the_version_of_an_experiment_and_not_of_a_dataset(
    lab: Lab,
) -> None:
    before = lab.after()
    lab.label(lab.ref("experiment/1", before), "Screen-A")
    lab.label(lab.ref("dataset/1", lab.dataset()), "Set-A")
    assert state_of(lab, "experiment/1", before) == "stale"
    assert matches(lab, lab.ref("experiment/1")) == [
        (lab.ref("experiment/1", lab.after(1)), "current")
    ]
    assert state_of(lab, "dataset/1", lab.dataset()) == "current"


@pytest.mark.parametrize(
    "path",
    [
        "dataset/3",
        "dataset/1/record/nothing",
        "dataset/2/record/r1",  # the record of another dataset
        "dataset/3/record/r1",
        "dataset/1/record/r1/region/10-11",  # ten long
        "dataset/1/record/r1/pair/1-11",
        "experiment/2",
        "artifact/4",
        # not read yet
        "file/results%2Fscores.csv",
        "artifact/1/row/1",
        "job/1",
        "run/01JF0000000000000000000000",
        "selection/current",
    ],
)
def test_what_is_not_there_is_unresolved(lab: Lab, path: str) -> None:
    asked = lab.ref(path)
    assert matches(lab, asked) == [(asked, "unresolved")]
    refused = ask(lab.projects, lab, "resource", asked)
    assert refused.status_code == 404
    assert refused.json() == {"detail": say("target_not_there")}


def test_a_reference_this_studio_does_not_know_keeps_its_own_text(lab: Lab) -> None:
    for asked in (
        lab.ref("cell/3"),  # a kind a newer Studio may add
        lab.ref("dataset/007"),
        lab.ref("dataset/1", "newer:form"),
        "isd:model/160M-Beta",
    ):
        assert matches(lab, asked) == [(asked, "unresolved")]


def test_another_projects_reference_is_unresolved_and_that_project_is_not_opened(
    projects: Projects, lab: Lab, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    other = projects.create("other", tmp_path)
    asked = f"isd://{other.uuid}/dataset/1"
    opened: list[int] = []
    get = Projects.get

    def noting(self: Projects, project_id: int) -> Project:
        opened.append(project_id)
        return get(self, project_id)

    monkeypatch.setattr(Projects, "get", noting)
    assert matches(lab, asked) == [(asked, "unresolved")]
    assert matches(lab, f"isd://{NOWHERE}/dataset/1")[0][1] == "unresolved"
    assert ask(projects, lab, "resource", asked).status_code == 404
    assert set(opened) == {lab.number}


def test_the_project_itself_resolves_and_is_not_something_to_get(lab: Lab) -> None:
    uri = f"isd://{lab.uuid}"
    ((pinned, state),) = matches(lab, uri)
    assert state == "current" and pinned.endswith(f"?v={lab.rev()}")
    assert matches(lab, f"{uri}?v={lab.rev(1)}")[0][1] == "gone"
    assert ask(lab.projects, lab, "resource", uri).status_code == 404


@pytest.mark.parametrize(
    "asked",
    [
        "scores",
        "https://example.org/dataset/1",
        "isd://lab/dataset/1",
        "isd://00000000-0000-4000-8000-000000000000/file/..%2Fsecret",
        "isd://00000000-0000-4000-8000-000000000000/dataset",
    ],
)
def test_what_cannot_be_read_as_a_reference_is_refused(lab: Lab, asked: str) -> None:
    for route in ("resolve", "resource"):
        refused = ask(lab.projects, lab, route, asked)
        assert refused.status_code == 422, route
        assert refused.json() == {"detail": say("reference_unreadable")}


def test_a_query_has_a_longest_length(lab: Lab) -> None:
    longest = "@" + "a" * (LONGEST_QUERY - 1)
    assert matches(lab, longest) == []
    for route in ("resolve", "resource"):
        assert ask(lab.projects, lab, route, longest + "a").status_code == 422
        assert ask(lab.projects, lab, route, "").status_code == 422


# Files -----------------------------------------------------------------------------


@pytest.mark.parametrize("pin", [None, "rev", "content", "other"])
def test_an_artifact_whose_file_is_gone_is_missing(lab: Lab, pin: str | None) -> None:
    lab.scores.unlink()
    pins = {"rev": lab.after(), "content": CONTENT, "other": ZERO}
    asked = None if pin is None else pins[pin]
    assert state_of(lab, "artifact/1", asked) == "missing"
    resource = got(lab, "artifact/1", asked)
    assert resource.state == "missing"
    assert resource.info.kind == "artifact" and resource.info.content == CONTENT


def test_a_file_outside_the_folder_is_read_for_the_person_and_local_only(
    lab: Lab,
) -> None:
    for actor in (PERSON, LOCAL):
        assert state_of(lab, "artifact/2", actor=actor) == "current"
        info = got(lab, "artifact/2", actor=actor).info
        assert info.kind == "artifact" and info.storage == "external"
        assert info.path == str(lab.outside)
    for actor in (AGENT, Actor(kind="studio"), Actor(kind="something newer")):
        assert state_of(lab, "artifact/2", actor=actor) == "missing"
        info = got(lab, "artifact/2", actor=actor).info
        assert info.kind == "artifact" and info.path is None
    assert state_of(lab, "artifact/1", actor=AGENT) == "current"


@pytest.mark.skipif(
    not hasattr(os, "geteuid") or os.geteuid() == 0,
    reason="needs a user whom a file's mode binds",
)
def test_a_file_that_may_not_be_read_is_missing(lab: Lab) -> None:
    lab.scores.chmod(0)
    try:
        assert state_of(lab, "artifact/1") == "missing"
    finally:
        lab.scores.chmod(0o644)


@pytest.mark.skipif(os.name == "nt", reason="needs a symbolic link")
def test_a_link_that_leaves_the_folder_is_not_followed(lab: Lab) -> None:
    lab.scores.unlink()
    lab.scores.symlink_to(lab.outside)
    assert state_of(lab, "artifact/1") == "missing"
    lab.scores.unlink()
    lab.scores.symlink_to(lab.project.folder / ".isd" / "project.json")
    assert state_of(lab, "artifact/1") == "missing"
    lab.scores.unlink()
    inside = lab.scores.with_name("kept.csv")
    inside.write_bytes(SCORES)
    lab.scores.symlink_to(inside)
    assert state_of(lab, "artifact/1") == "current"


@pytest.mark.parametrize(
    "stored",
    [
        "../outside.csv",
        ".isd/project.json",
        ".ISD/project.json",
        ".",
        "results",
        "a\0b",
    ],
)
def test_a_stored_path_that_is_no_file_of_the_project_is_missing(
    lab: Lab, stored: str
) -> None:
    lab.change("UPDATE artifacts SET path = ? WHERE id = 1", stored)
    assert state_of(lab, "artifact/1") == "missing"


# Mentions --------------------------------------------------------------------------


def test_a_name_studio_gave_matches_that_thing(lab: Lab) -> None:
    for typed, path, latest in (
        ("@Dataset-1", "dataset/1", lab.dataset()),
        ("@experiment-001", "experiment/1", lab.after()),
        ("@ARTIFACT-3", "artifact/3", lab.after()),
    ):
        assert matches(lab, typed) == [(lab.ref(path, latest), "current")], typed
    # there is no ninth dataset, so the name is only a record's
    record = lab.ref("dataset/1/record/Dataset-9", lab.dataset())
    assert matches(lab, "@Dataset-9") == [(record, "current")]
    assert matches(lab, "@Dataset-0") == []


def test_a_record_spelled_like_a_name_studio_gave_is_listed_after_it(lab: Lab) -> None:
    lab.content.import_dataset(
        lab.number, filename="c.csv", text="id,sequence\nArtifact-1,A\n", actor=LOCAL
    )
    assert [uri for uri, _ in matches(lab, "@Artifact-1")] == [
        lab.ref("artifact/1", lab.after()),
        lab.ref("dataset/3/record/Artifact-1", lab.dataset(3)),
    ]


def test_candidates_of_one_record_id_say_which_dataset_each_is_in(lab: Lab) -> None:
    lab.label(lab.ref("dataset/2", lab.dataset(2)), "Second")
    reply = ask(lab.projects, lab, "resolve", "@shared").json()
    assert [(match["ref"]["label"], match["within"]) for match in reply["matches"]] == [
        ("shared", {"uri": lab.ref("dataset/1", lab.dataset()), "label": "a.csv"}),
        ("shared", {"uri": lab.ref("dataset/2", lab.dataset(2)), "label": "Second"}),
    ]
    (artifact,) = ask(lab.projects, lab, "resolve", "@Artifact-1").json()["matches"]
    assert artifact["within"] is None


def test_a_version_the_watcher_recorded_is_by_nobody_known(lab: Lab) -> None:
    uri = lab.ref("artifact/1", CONTENT)
    with lab.project.store.transaction({"kind": "studio"}, "files.changed") as tx:
        tx.changed(uri, made=("content",))
    info = got(lab, "artifact/1").info
    assert info.kind == "artifact" and info.content_made_by is not None
    seen = info.content_made_by
    assert (seen.actor, seen.rev, seen.op) == (
        Actor(kind="unknown"),
        lab.made + 1,
        "files.changed",
    )
    # where nothing is recorded there is no maker at all
    assert got(lab, "artifact/3").info.content_made_by is None  # type: ignore[union-attr]


@pytest.mark.parametrize("op", ["jobs.finish", "projects.migrate"])
def test_studio_is_the_maker_of_what_it_made(lab: Lab, op: str) -> None:
    with lab.project.store.transaction({"kind": "studio"}, op) as tx:
        tx.changed(lab.ref("artifact/1", CONTENT), made=("content",))
    info = got(lab, "artifact/1").info
    assert info.kind == "artifact" and info.content_made_by is not None
    assert (info.content_made_by.actor.kind, info.content_made_by.op) == ("studio", op)


@pytest.mark.parametrize(
    "typed", ["@Data\u017fet-1", "@art\u0131fact-1", "@EXPER\u0130MENT-1"]
)
def test_a_letter_that_only_folds_to_an_ascii_one_names_nothing(
    lab: Lab, typed: str
) -> None:
    assert matches(lab, typed) == []


def test_a_record_that_no_reference_can_name_is_no_candidate(lab: Lab) -> None:
    text = 'id,sequence\n"r\x00",ACGU\n'
    lab.content.import_dataset(lab.number, filename="n.csv", text=text, actor=LOCAL)
    assert matches(lab, "@r\x00") == []


def test_a_label_matches_however_its_letters_are_cased(lab: Lab) -> None:
    lab.label(lab.ref("artifact/1", lab.after()), "Figure-É")
    found = [(lab.ref("artifact/1", lab.after(1)), "current")]
    assert matches(lab, "@figure-é") == found
    assert matches(lab, "@FIGURE-E\u0301") == found
    assert matches(lab, "@Figure-E") == []
    lab.label(lab.ref("artifact/1", lab.after(1)), None)
    assert matches(lab, "@figure-é") == []


def test_every_match_of_a_name_is_returned(lab: Lab) -> None:
    lab.label(lab.ref("experiment/1", lab.after()), "shared")
    assert matches(lab, "@shared") == [
        (lab.ref("experiment/1", lab.after(1)), "current"),
        (lab.ref("dataset/1/record/shared", lab.dataset()), "current"),
        (lab.ref("dataset/2/record/shared", lab.dataset(2)), "current"),
    ]


def test_a_record_and_a_region_of_it(lab: Lab) -> None:
    record = lab.ref("dataset/1/record/r1", lab.dataset())
    assert matches(lab, "@r1") == [(record, "current")]
    assert matches(lab, "@r1:3-6") == [
        (
            lab.ref("dataset/1/record/r1/region/3-6", lab.dataset()),
            "current",
        )
    ]
    for typed in ("@r1:6-3", "@r1:3-11", "@r1:0-3", "@R1", "@r", "@", "@ r1"):
        assert matches(lab, typed) == [], typed
    # the second dataset's record is long enough and the first's is not
    assert [uri for uri, _ in matches(lab, "@shared:1-4")] == [
        lab.ref("dataset/2/record/shared/region/1-4", lab.dataset(2))
    ]


def test_an_id_with_a_colon_is_both_itself_and_a_region(lab: Lab) -> None:
    assert [uri for uri, _ in matches(lab, "@chr1:2-3")] == [
        lab.ref("dataset/1/record/chr1%3A2-3", lab.dataset()),
        lab.ref("dataset/1/record/chr1/region/2-3", lab.dataset()),
    ]


def test_an_id_with_a_space_is_picked_and_not_typed(lab: Lab) -> None:
    assert matches(lab, "@seq with space") == []
    assert state_of(lab, "dataset/2/record/seq%20with%20space") == "current"


# The resource itself ---------------------------------------------------------------


def test_a_dataset(lab: Lab) -> None:
    resource = got(lab, "dataset/2")
    assert resource.ref.uri == lab.ref("dataset/2", lab.dataset(2))
    assert (resource.state, resource.label) == ("current", None)
    info = resource.info
    assert info.kind == "dataset" and info.name == "b.csv" and info.record_count == 2
    assert info.source.endswith(os.sep + "b.csv") and info.created
    assert info.made_by is not None
    assert (info.made_by.actor.kind, info.made_by.rev, info.made_by.op) == (
        "local",
        lab.made - 1,
        "datasets.import",
    )
    seen = got(lab, "dataset/2", actor=AGENT).info
    assert seen.kind == "dataset" and seen.source == "b.csv"


@pytest.mark.parametrize(
    "stored", ["C:\\Users\\someone\\b.csv", "/home/someone/b.csv", "b.csv"]
)
def test_an_agent_is_given_the_file_name_of_a_source(lab: Lab, stored: str) -> None:
    lab.change("UPDATE datasets SET source = ? WHERE id = 2", stored)
    info = got(lab, "dataset/2", actor=AGENT).info
    assert info.kind == "dataset" and info.source == "b.csv"


def test_a_record_and_the_part_of_it_that_was_named(lab: Lab) -> None:
    info = got(lab, "dataset/1/record/r1").info
    assert info.kind == "record" and info.position == 1 and info.part is None
    assert info.dataset.uri == lab.ref("dataset/1", lab.dataset())
    assert info.record.model_dump() == {
        "id": "r1",
        "sequence": "ACGUACGUAC",
        "target": "1.5",
        "group": None,
        "split": None,
    }
    for path, part in (
        ("dataset/1/record/r1/region/3-6", "GUAC"),
        ("dataset/1/record/r1/region/10-10", "C"),
        ("dataset/1/record/r1/pair/2-3", "CG"),
    ):
        resource = got(lab, path)
        assert resource.ref.uri == lab.ref(path, lab.dataset())
        assert resource.info.kind == "record" and resource.info.part == part
    second = got(lab, "dataset/1/record/r2").info
    assert second.kind == "record" and second.position == 2


def test_an_experiment(lab: Lab) -> None:
    lab.label(lab.ref("artifact/1", lab.after()), "Figure-2")
    info = got(lab, "experiment/1").info
    assert info.kind == "experiment" and info.name == "screen" and info.created
    assert info.dataset.uri == lab.ref("dataset/1", lab.dataset())
    assert [(each.uri, each.label) for each in info.artifacts] == [
        (lab.ref("artifact/1", lab.after(1)), "Figure-2"),
        (lab.ref("artifact/2", lab.after()), "elsewhere"),
        (lab.ref("artifact/3", lab.after()), "scores again"),
    ]
    assert info.made_by is not None
    assert (info.made_by.rev, info.made_by.op) == (lab.made, "experiments.create")


def test_an_artifact_and_who_made_it(lab: Lab) -> None:
    resource = got(lab, "artifact/1")
    info = resource.info
    assert resource.ref.uri == lab.ref("artifact/1", lab.after())
    assert info.kind == "artifact"
    assert (info.name, info.artifact_kind, info.storage, info.content) == (
        "scores",
        "predictions",
        "project",
        CONTENT,
    )
    assert info.path == "results/scores.csv"
    assert info.experiment.uri == lab.ref("experiment/1", lab.after())
    assert info.made_by is not None and info.made_by.actor.kind == "local"
    # registering a file that was there does not make its content anyone's
    assert info.content_made_by is None


def test_a_label_says_who_set_it(lab: Lab) -> None:
    lab.label(lab.ref("artifact/1", lab.after()), "Figure-2", AGENT)
    resource = got(lab, "artifact/1")
    assert resource.label is not None and resource.ref.label == "Figure-2"
    assert resource.label.text == "Figure-2" and resource.label.set_by is not None
    setter = resource.label.set_by
    assert (setter.actor, setter.rev, setter.op) == (
        AGENT,
        lab.made + 1,
        "workspace.label",
    )
    # where nothing is recorded, nothing is made up
    lab.change("UPDATE labels SET rev = 0 WHERE resource = 'artifact/1'")
    assert got(lab, "artifact/1").label.set_by is None  # type: ignore[union-attr]


def test_the_state_is_of_the_reference_and_the_rest_is_the_latest(lab: Lab) -> None:
    before = lab.after()
    lab.label(lab.ref("experiment/1", before), "Screen-A")
    resource = got(lab, "experiment/1", before)
    assert resource.state == "stale"
    assert resource.ref.uri == lab.ref("experiment/1", lab.after(1))
    assert resource.label is not None and resource.label.text == "Screen-A"


@pytest.mark.parametrize("path", ["dataset/1", "experiment/1", "artifact/1"])
def test_what_is_read_is_accepted_as_a_commands_target(lab: Lab, path: str) -> None:
    lab.label(got(lab, path).ref.uri, "First")
    lab.label(got(lab, path).ref.uri, "Second")
    ((pinned, _),) = matches(lab, lab.ref(path))
    lab.label(pinned, "Third")
    assert matches(lab, "@Third")[0][0] == got(lab, path).ref.uri


# Lists -----------------------------------------------------------------------------


def asked_for(lab: Lab, query: str, actor: Actor = PERSON) -> Any:
    with TestClient(application(lab.projects, actor)) as asked:
        return asked.get(f"/workspace/projects/{lab.number}/resources?{query}")


def listed_page(lab: Lab, query: str, actor: Actor = PERSON) -> Listing:
    reply = asked_for(lab, query, actor)
    assert reply.status_code == 200, reply.text
    page = Listing.model_validate(reply.json())
    assert (page.lineage, page.rev) == (
        lab.project.store.lineage,
        lab.project.store.rev,
    )
    return page


def test_the_datasets_of_a_project(lab: Lab) -> None:
    lab.label(lab.ref("dataset/2", lab.dataset(2)), "Second")
    page = listed_page(lab, "kind=dataset")
    assert (page.total, page.next) == (2, None)
    assert [
        (each.ref.uri, each.ref.label, each.name, each.record_count)
        for each in page.items
        if each.kind == "dataset"
    ] == [
        (lab.ref("dataset/1", lab.dataset()), "a.csv", "a.csv", 6),
        (lab.ref("dataset/2", lab.dataset(2)), "Second", "b.csv", 2),
    ]


def test_records_come_in_their_order_without_their_sequences(lab: Lab) -> None:
    page = listed_page(lab, "kind=record&dataset=1&limit=2")
    assert (page.total, page.next) == (6, 2)
    reply = asked_for(lab, "kind=record&dataset=1&limit=2").json()
    assert reply["items"][0] == {
        "kind": "record",
        "ref": {"uri": lab.ref("dataset/1/record/r1", lab.dataset()), "label": "r1"},
        "position": 1,
        "id": "r1",
        "length": 10,
        "target": "1.5",
        "group": None,
        "split": None,
    }
    assert "sequence" not in reply["items"][0]


@pytest.mark.parametrize("limit", [1, 2, 3, 5, 6, 7])
def test_pages_follow_each_other_to_the_end(lab: Lab, limit: int) -> None:
    seen: list[str] = []
    after: int | None = 0
    pages = 0
    while after is not None:
        page = listed_page(lab, f"kind=record&dataset=1&limit={limit}&after={after}")
        assert page.total == 6 and len(page.items) <= limit
        seen += [each.ref.label or "" for each in page.items]
        after, pages = page.next, pages + 1
    assert seen == ["r1", "r2", "chr1", "chr1:2-3", "shared", "Dataset-9"]
    assert pages == -(-6 // limit)  # no empty page at the end


def test_a_page_can_start_at_any_record(lab: Lab) -> None:
    page = listed_page(lab, "kind=record&dataset=1&after=4")
    assert [each.ref.label for each in page.items] == ["shared", "Dataset-9"]
    past = listed_page(lab, f"kind=record&dataset=1&after={2**63 - 1}")
    assert (past.items, past.next, past.total) == ([], None, 6)


def test_what_is_written_between_two_pages_is_on_a_later_one(lab: Lab) -> None:
    first = listed_page(lab, "kind=dataset&limit=1")
    assert first.next == 1
    lab.content.import_dataset(
        lab.number, filename="c.csv", text="id,sequence\nz,A\n", actor=LOCAL
    )
    lab.label(lab.ref("dataset/1", lab.dataset()), "First")
    second = listed_page(lab, f"kind=dataset&limit=1&after={first.next}")
    third = listed_page(lab, f"kind=dataset&limit=1&after={second.next}")
    assert [page.items[0].ref.uri for page in (first, second, third)] == [
        lab.ref(f"dataset/{number}", lab.dataset(number)) for number in (1, 2, 3)
    ]
    assert (third.total, third.next) == (3, None)


def test_the_experiments_and_artifacts(lab: Lab) -> None:
    (experiment,) = listed_page(lab, "kind=experiment").items
    assert experiment.kind == "experiment"
    assert experiment.ref.uri == lab.ref("experiment/1", lab.after())
    assert experiment.dataset.uri == lab.ref("dataset/1", lab.dataset())
    lab.scores.unlink()
    page = listed_page(lab, "kind=artifact")
    assert [
        (each.ref.label, each.state, each.storage)
        for each in page.items
        if each.kind == "artifact"
    ] == [
        ("scores", "missing", "project"),
        ("elsewhere", "current", "external"),
        ("scores again", "missing", "project"),
    ]
    agent = listed_page(lab, "kind=artifact", AGENT)
    states = [each.state for each in agent.items if each.kind == "artifact"]
    assert states == ["missing"] * 3
    assert str(lab.outside) not in asked_for(lab, "kind=artifact", AGENT).text


def test_the_artifacts_of_one_experiment(lab: Lab) -> None:
    lab.content.save_experiment(
        lab.number, 2, "second", [("more", "report", lab.scores)], actor=LOCAL
    )
    first = listed_page(lab, "kind=artifact&experiment=1")
    second = listed_page(lab, "kind=artifact&experiment=2")
    assert (first.total, second.total) == (3, 1)
    assert [each.ref.label for each in second.items] == ["more"]
    assert listed_page(lab, "kind=artifact").total == 4
    paged = listed_page(lab, "kind=artifact&experiment=1&limit=2")
    assert paged.next == 2
    rest = listed_page(lab, f"kind=artifact&experiment=1&after={paged.next}")
    assert [each.ref.label for each in rest.items] == ["scores again"]


@pytest.mark.parametrize(
    "query",
    ["kind=dataset", "kind=record&dataset=1", "kind=experiment", "kind=artifact"],
)
def test_every_listed_reference_can_be_got(lab: Lab, query: str) -> None:
    for item in listed_page(lab, query).items:
        reply = ask(lab.projects, lab, "resource", item.ref.uri)
        assert reply.status_code == 200, reply.text
        resource = Resource.model_validate(reply.json())
        assert resource.state == "current" and resource.ref == item.ref


def test_an_empty_list(lab: Lab) -> None:
    lab.content.create_project("Empty", actor=LOCAL)
    with TestClient(application(lab.projects)) as asked:
        for kind in ("dataset", "experiment", "artifact"):
            body = asked.get(f"/workspace/projects/2/resources?kind={kind}").json()
            assert (body["items"], body["next"], body["total"]) == ([], None, 0), kind


@pytest.mark.parametrize(
    "query",
    [
        "",
        "kind=file",
        "kind=record",
        "kind=dataset&dataset=1",
        "kind=experiment&experiment=1",
        "kind=record&dataset=1&experiment=1",
        "kind=record&dataset=0",
        "kind=record&dataset=x",
        "kind=dataset&after=-1",
        f"kind=dataset&after={2**63}",
        "kind=dataset&limit=0",
        f"kind=dataset&limit={LONGEST_PAGE + 1}",
    ],
)
def test_a_list_that_cannot_be_asked_for_is_refused(lab: Lab, query: str) -> None:
    assert asked_for(lab, query).status_code == 422


@pytest.mark.parametrize(
    "query", ["kind=record&dataset=9", "kind=artifact&experiment=9"]
)
def test_a_list_in_what_is_not_there_is_not_found(lab: Lab, query: str) -> None:
    refused = asked_for(lab, query)
    assert refused.status_code == 404
    assert refused.json() == {"detail": say("target_not_there")}


def test_a_page_is_a_hundred_unless_asked(lab: Lab) -> None:
    text = "id,sequence\n" + "".join(f"n{i},A\n" for i in range(LONGEST_PAGE + 1))
    lab.content.import_dataset(lab.number, filename="big.csv", text=text, actor=LOCAL)
    page = listed_page(lab, "kind=record&dataset=3")
    assert (len(page.items), page.next, page.total) == (PAGE, PAGE, LONGEST_PAGE + 1)
    most = listed_page(lab, f"kind=record&dataset=3&limit={LONGEST_PAGE}")
    assert (len(most.items), most.next) == (LONGEST_PAGE, LONGEST_PAGE)


# Which service, and when it cannot -------------------------------------------------


def test_a_row_that_names_nothing_is_a_project_that_cannot_be_read(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    """``.isd/`` is writable by some agents, and another writer need not hold to the
    foreign keys."""
    monkeypatch.setattr(reads, "resource_version", lambda *args: None)
    reply = ask(lab.projects, lab, "resource", lab.ref("experiment/1"))
    assert reply.status_code == 503
    assert reply.json() == {"detail": say("unreadable_now", name="Lab")}


def test_a_service_that_only_reads_the_project_answers(lab: Lab) -> None:
    other = Projects(lab.projects.data_dir, port=4200, detector=no_hazard)
    try:
        assert not other.open(lab.project.folder).owner
        reply = ask(other, lab, "resolve", "@r2")
        assert reply.json()["matches"][0]["state"] == "current"
    finally:
        other.close()


@pytest.mark.parametrize("service", ["owner", "reader"])
def test_a_project_that_the_other_service_forgot_is_not_read(
    lab: Lab, service: str
) -> None:
    other = Projects(lab.projects.data_dir, port=4200, detector=no_hazard)
    try:
        assert not other.open(lab.project.folder).owner
        asked, forgets = (
            (lab.projects, other) if service == "owner" else (other, lab.projects)
        )
        forgets.forget(lab.number)
        for route in ("resolve", "resource"):
            gone = ask(asked, lab, route, lab.ref("dataset/1"))
            assert gone.status_code == 404
        with TestClient(application(asked)) as client:
            gone = client.get(
                f"/workspace/projects/{lab.number}/resources?kind=dataset"
            )
        assert gone.status_code == 404
    finally:
        other.close()


def test_a_label_that_was_removed_is_no_label(lab: Lab) -> None:
    lab.label(lab.ref("artifact/1", lab.after()), "Figure-2")
    lab.label(lab.ref("artifact/1", lab.after(1)), None)
    resource = got(lab, "artifact/1")
    assert resource.label is None and resource.ref.label == "scores"


def test_a_read_writes_nothing(lab: Lab) -> None:
    before = (lab.project.store.rev, lab.project.store.state_rev)
    matches(lab, "@shared")
    got(lab, "experiment/1")
    assert (lab.project.store.rev, lab.project.store.state_rev) == before


@pytest.mark.parametrize("route", ["resolve", "resource", "resources"])
def test_a_store_that_cannot_be_read_is_said_without_the_error(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, route: str
) -> None:
    def broken(self: ProjectStore) -> None:
        raise sqlite3.DatabaseError("database disk image is malformed")

    monkeypatch.setattr(ProjectStore, "read", broken)
    if route == "resources":
        reply = asked_for(lab, "kind=dataset")
    else:
        reply = ask(lab.projects, lab, route, lab.ref("dataset/1"))
    assert reply.status_code == 503
    assert reply.json() == {"detail": say("unreadable_now", name="Lab")}


def test_the_released_application_does_not_serve_them(projects: Projects) -> None:
    """A route without a row in ``policy/v1.py`` is refused (ADR 0006, section 4), so the
    application includes these only once they have one, with a reader for them (#117)."""
    router = reads_router(projects, lambda: Reader(PERSON))
    mine = [route.path for route in router.routes if isinstance(route, APIRoute)]
    assert mine == [
        "/workspace/projects/{project}/resolve",
        "/workspace/projects/{project}/resource",
        "/workspace/projects/{project}/resources",
    ]
    paths = runtime.app.openapi()["paths"]
    assert "/workspace/projects" in paths  # the document is the application's own
    assert not set(mine) & set(paths)


def test_a_record_whose_id_no_reference_can_hold_does_not_stop_the_list(
    lab: Lab,
) -> None:
    lab.content.import_dataset(
        lab.number,
        filename="n.csv",
        text="id,sequence\nok1,AC\nbad\0id,AC\nok2,AC\n",
        actor=LOCAL,
    )
    page = listed_page(lab, "kind=record&dataset=3")
    assert [(item.position, item.id) for item in page.items] == [(1, "ok1"), (3, "ok2")]  # type: ignore[union-attr]
    assert (page.total, page.next) == (3, None)
    alone = listed_page(lab, "kind=record&dataset=3&after=1&limit=1")
    assert (alone.items, alone.next) == ([], 2)
