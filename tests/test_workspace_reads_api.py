"""``workspace.resolve``, ``.get`` and ``.list`` over HTTP (ADR 0003, sections 1 and 3),
and the completing of a mention."""

import csv
import hashlib
import io
import json
import os
import random
import sqlite3
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from time import monotonic
from typing import Any
from urllib.parse import quote, unquote

import pytest
from fastapi import FastAPI
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient

from isd_studio import reads_api, runtime
from isd_studio.changes_api import Reader
from isd_studio.commands_api import Caller, command_router
from isd_studio.reads_api import LONGEST_PAGE, LONGEST_QUERY, PAGE, reads_router
from isd_studio.workspace import near, reads
from isd_studio.workspace.commands import Allowed, Commands
from isd_studio.workspace.content import Content
from isd_studio.workspace.hazard import Hazard
from isd_studio.workspace.ids import new_ulid
from isd_studio.workspace.operations import OPERATIONS
from isd_studio.workspace.projects import Project, Projects
from isd_studio.workspace.store import ProjectStore, head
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
    assert info.dataset.label == lab.value("SELECT name FROM datasets WHERE id = 1")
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
    assert info.experiment.label == "screen"
    assert info.made_by is not None and info.made_by.actor.kind == "local"
    # registering a file that was there does not make its content anyone's
    assert info.content_made_by is None


def test_what_a_resource_leads_to_goes_by_its_label(lab: Lab) -> None:
    lab.label(lab.ref("experiment/1", lab.after()), "Screen-A")
    lab.label(lab.ref("dataset/1", lab.dataset()), "Set-A")
    info = got(lab, "artifact/1").info
    assert info.kind == "artifact" and info.experiment.label == "Screen-A"
    info = got(lab, "experiment/1").info
    assert info.kind == "experiment" and info.dataset.label == "Set-A"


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


def test_a_listed_artifact_says_where_its_file_lies(lab: Lab) -> None:
    def paths(actor: Actor) -> list[str | None]:
        items = listed_page(lab, "kind=artifact", actor).items
        return [each.path for each in items if each.kind == "artifact"]

    inside, outside = "results/scores.csv", str(lab.outside)
    for actor in (PERSON, LOCAL):
        assert paths(actor) == [inside, outside, inside]
    for actor in (AGENT, Actor(kind="studio"), Actor(kind="something newer")):
        assert paths(actor) == [inside, None, inside]
        assert outside not in asked_for(lab, "kind=artifact", actor).text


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
        "/workspace/projects/{project}/versions",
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


# Completing a mention --------------------------------------------------------------


def asked_to_complete(lab: Lab, q: str, complete: object, actor: Actor = PERSON) -> Any:
    query = f"q={quote(q, safe='')}&complete={complete}"
    with TestClient(application(lab.projects, actor)) as asked:
        return asked.get(f"/workspace/projects/{lab.number}/resolve?{query}")


def completion(
    lab: Lab, typed: str, limit: int = 50, actor: Actor = PERSON
) -> tuple[list[str], bool]:
    """What ``@typed`` is completed to, each match by its path in the project, and whether
    there is more."""
    reply = asked_to_complete(lab, f"@{typed}", limit, actor)
    assert reply.status_code == 200, reply.text
    body = Resolution.model_validate(reply.json())
    assert (body.lineage, body.rev) == (
        lab.project.store.lineage,
        lab.project.store.rev,
    )
    project = f"isd://{lab.uuid}/"
    paths = [
        unquote(match.ref.uri.removeprefix(project).split("?v=")[0])
        for match in body.matches
    ]
    return paths, body.more


def completed_to(lab: Lab, typed: str) -> list[str]:
    paths, more = completion(lab, typed)
    assert not more, typed
    return paths


def add_records(lab: Lab, *ids: str) -> int:
    """A further dataset with these records, in this order."""
    text = io.StringIO()
    rows = csv.writer(text, lineterminator="\n")
    rows.writerow(["id", "sequence"])
    rows.writerows([each, "ACGU"] for each in ids)
    made = lab.content.import_dataset(
        lab.number, filename="+added.csv", text=text.getvalue(), actor=LOCAL
    )
    number = made["id"]
    assert isinstance(number, int)
    return number


def add_experiment(lab: Lab, name: str, *artifacts: str) -> None:
    lab.content.save_experiment(
        lab.number,
        1,
        name,
        [(each, "report", lab.scores) for each in artifacts],
        actor=LOCAL,
    )


def made_on(lab: Lab, table: str, number: int, day: int | None) -> None:
    created = None if day is None else f"2026-01-{day:02}T00:00:00.000+00:00"
    lab.change(f"UPDATE {table} SET created = ? WHERE id = ?", created, number)


def name_it(lab: Lab, path: str, label: str) -> None:
    pin = lab.dataset(int(path[-1])) if path.startswith("dataset") else lab.after()
    lab.label(lab.ref(path, pin), label)


def records_of(paths: list[str]) -> list[str]:
    return [path.split("/record/")[1] for path in paths if "/record/" in path]


def test_nothing_typed_lists_labelled_things_and_then_things_newest_first(
    lab: Lab,
) -> None:
    name_it(lab, "dataset/1", "Zeta")
    lab.label(lab.ref("artifact/2", lab.after()), "Alpha")
    for table, number, day in (
        ("datasets", 1, 1),
        ("datasets", 2, 3),
        ("experiments", 1, 2),
        ("artifacts", 1, 4),
        ("artifacts", 2, None),  # made by version 1.0, which kept no time
        ("artifacts", 3, 2),
    ):
        made_on(lab, table, number, day)
    # no record is listed, and every ID begins with nothing
    assert completion(lab, "")[0] == [
        "dataset/1",
        "artifact/2",
        "artifact/1",
        "dataset/2",
        "experiment/1",
        "artifact/3",
    ]


def test_a_bare_at_says_more_where_there_is_a_record_to_type(lab: Lab) -> None:
    # no record is listed with nothing typed, which must not read as there being none
    for actor in (PERSON, AGENT):
        assert completion(lab, "", actor=actor)[1] is True
    assert completion(lab, " ")[1] is True
    lab.change("DELETE FROM records")
    assert completion(lab, "")[0] and completion(lab, "")[1] is False
    # one that no reference holds is none, as something else than Studio may write it
    insert = (
        "INSERT INTO records(dataset_id, position, id, sequence) VALUES (1, ?, ?, 'A')"
    )
    lab.change(insert, 1, "")
    lab.change(insert, 2, "a\0b")
    assert completion(lab, "")[1] is False
    lab.change(insert, 3, "r")
    assert completion(lab, "")[1] is True


def test_things_made_at_one_time_come_in_one_order(lab: Lab) -> None:
    for table, number in (
        ("datasets", 1),
        ("datasets", 2),
        ("experiments", 1),
        ("artifacts", 1),
        ("artifacts", 2),
        ("artifacts", 3),
    ):
        made_on(lab, table, number, 1)
    assert completion(lab, "")[0] == [
        "dataset/2",
        "dataset/1",
        "experiment/1",
        "artifact/3",
        "artifact/2",
        "artifact/1",
    ]


def test_the_best_match_comes_first(lab: Lab) -> None:
    add_experiment(lab, "raw.sc run", "Sc-label and name", "a sc")
    add_records(lab, "x_sc", "scan", "sc")
    lab.label(lab.ref("artifact/2", lab.after()), "my sc")
    name_it(lab, "dataset/2", "Scatter")
    for number, day in ((1, 1), (2, 1), (3, 1), (4, 2), (5, 2)):
        made_on(lab, "artifacts", number, day)
    made_on(lab, "experiments", 1, 1)
    made_on(lab, "experiments", 2, 2)
    made_on(lab, "datasets", 2, 1)
    assert completed_to(lab, "sc") == [
        "dataset/3/record/sc",  # named, so first
        "dataset/2",  # its label begins with it
        "artifact/4",  # names that begin with it, newest first
        "experiment/1",
        "artifact/3",
        "artifact/1",
        "dataset/3/record/scan",  # a record ID that begins with it
        "artifact/2",  # a word of its label does
        "experiment/2",  # a word of its name does
        "artifact/5",
        "dataset/3/record/x_sc",  # a word of a record ID does
    ]


def test_a_thing_comes_once_at_its_best_place(lab: Lab) -> None:
    # the label and the name of one artifact both begin with it, and it is named exactly
    lab.label(lab.ref("artifact/1", lab.after()), "scores")
    assert completed_to(lab, "scores") == ["artifact/1", "artifact/3"]
    assert completion(lab, "scores", 2) == (["artifact/1", "artifact/3"], False)


def test_the_numbered_names(lab: Lab) -> None:
    add_experiment(lab, "other", "dataset notes")
    made_on(lab, "datasets", 1, 1)
    made_on(lab, "datasets", 2, 2)
    both = ["dataset/2", "dataset/1"]
    # a name comes before a numbered name
    for typed in ("data", "DATASET"):
        assert completed_to(lab, typed)[:3] == ["artifact/4", *both], typed
    assert completed_to(lab, "dataset-") == [
        *both,
        "dataset/1/record/Dataset-9",  # and a numbered name before a record ID
    ]
    assert completed_to(lab, "Dataset-2") == ["dataset/2"]
    assert completed_to(lab, "dataset-1") == ["dataset/1"]
    for typed in ("experiment-0", "experiment-00", "Experiment-002"):
        assert completed_to(lab, typed)[0].startswith("experiment/"), typed
    assert completed_to(lab, "experiment-002") == ["experiment/2"]
    assert completed_to(lab, "artifact-3") == ["artifact/3"]
    # there is no kind spelled so, though the letter folds to an s in a record ID
    assert completed_to(lab, "data\u017fet-") == ["dataset/1/record/Dataset-9"]


@pytest.mark.parametrize("separator", ["-", "_", ".", "/", ":", " "])
def test_a_word_begins_after_a_separator(lab: Lab, separator: str) -> None:
    add_records(lab, f"a{separator}kw1", f"é{separator}kw2", "bkw3", "ékw4")
    add_experiment(lab, "none", f"c{separator}kw5", "dkw6")
    assert completed_to(lab, "KW") == [
        "artifact/4",
        f"dataset/3/record/a{separator}kw1",
        f"dataset/3/record/é{separator}kw2",
    ]


@pytest.mark.parametrize(
    ("written", "typed"),
    [
        ("RNA-7", "rna"),
        ("rna-7", "RNA"),
        ("Éclair-7", "éCL"),
        ("éclair-7", "ÉCL"),
        ("e\u0301clair-7", "Écl"),  # however the characters are composed
        ("éclair-7", "E\u0301cl"),
        ("Straße-7", "strass"),
        ("Σ-ΔΕΙΓΜΑ", "σ-δ"),
        ("x Σ-7", "σ"),
        ("Σ-RNA", "rna"),
        ("样本-7", "样本"),
        ("עברית-7", "עבר"),
        ("x-سلسلة", "سلس"),
    ],
)
def test_letters_match_in_either_case(lab: Lab, written: str, typed: str) -> None:
    add_records(lab, written)
    assert completed_to(lab, typed) == [f"dataset/3/record/{written}"]


@pytest.mark.parametrize(
    ("written", "typed"), [("éclair", "ec"), ("eclair", "éc"), ("Éclair", "clair")]
)
def test_an_accent_and_the_middle_of_a_word_are_not_passed_over(
    lab: Lab, written: str, typed: str
) -> None:
    add_records(lab, written)
    assert completed_to(lab, typed) == []


def test_names_and_labels_match_in_either_case(lab: Lab) -> None:
    add_experiment(lab, "Étude", "x-Ωmega")
    lab.label(lab.ref("artifact/1", lab.after()), "Figure-É")
    assert completed_to(lab, "étu") == ["experiment/2"]
    assert completed_to(lab, "ωM") == ["artifact/4"]
    assert completed_to(lab, "fIGURE-é") == ["artifact/1"]


def test_a_label_that_was_removed_completes_nothing(lab: Lab) -> None:
    lab.label(lab.ref("artifact/1", lab.after()), "Gone")
    lab.label(lab.ref("artifact/1", lab.after(1)), None)
    assert completed_to(lab, "gon") == []
    assert completion(lab, "")[0][0] != "artifact/1"


@pytest.mark.parametrize("wildcard", ["%", "_", "\\", "*", "?", "[", "]"])
def test_a_wildcard_is_a_plain_character(lab: Lab, wildcard: str) -> None:
    # the last needs folding, which Python does
    add_records(lab, f"a{wildcard}b", "axb", f"c-{wildcard}d", f"é{wildcard}b")
    assert completed_to(lab, f"a{wildcard}") == [f"dataset/3/record/a{wildcard}b"]
    assert completed_to(lab, f"É{wildcard}") == [f"dataset/3/record/é{wildcard}b"]
    assert f"dataset/3/record/c-{wildcard}d" in completed_to(lab, f"{wildcard}d")
    assert completed_to(lab, f"{wildcard}{wildcard}") == []


def test_an_id_with_a_space_is_found(lab: Lab) -> None:
    for typed in ("seq ", "seq with space", "with sp", "SPACE"):
        assert completed_to(lab, typed) == ["dataset/2/record/seq with space"], typed


@pytest.mark.parametrize("typed", ["r1:", "r1:3-", "r1:35-5", "r1:99-"])
def test_a_region_half_typed_is_its_record(lab: Lab, typed: str) -> None:
    assert completed_to(lab, typed) == ["dataset/1/record/r1"]


def test_a_region_typed_in_full_is_the_region(lab: Lab) -> None:
    assert completed_to(lab, "r1:3-6") == ["dataset/1/record/r1/region/3-6"]
    assert completed_to(lab, "r1:3-3") == ["dataset/1/record/r1/region/3-3"]
    for typed in ("r1:3-99", "r1:99", "r1:0", "r1:x", "r1:3-6-", "r1::"):
        assert completed_to(lab, typed) == [], typed


def test_a_half_typed_region_and_an_id_with_a_colon(lab: Lab) -> None:
    # what is named comes before those whose IDs go on so
    assert completed_to(lab, "chr1:") == [
        "dataset/1/record/chr1",
        "dataset/1/record/chr1:2-3",
    ]
    assert completed_to(lab, "chr1:2") == [
        "dataset/1/record/chr1/region/2-2",
        "dataset/1/record/chr1:2-3",
    ]
    assert completed_to(lab, "chr1:2-3:") == ["dataset/1/record/chr1:2-3"]
    assert completed_to(lab, "shared:") == [
        "dataset/2/record/shared",
        "dataset/1/record/shared",
    ]


@pytest.mark.parametrize("many", [1, 3, 500])
def test_records_come_newest_dataset_first_and_in_its_order(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, many: int
) -> None:
    # IDs in the reverse of the records' order, fetched or walked to: whatever is cut off
    # in the wrong order shows
    monkeypatch.setattr(reads, "_MANY", many)
    add_records(lab, "q9", "q5", "zz", "q2")
    add_records(lab, "q7", "q1")
    assert records_of(completed_to(lab, "q")) == ["q7", "q1", "q9", "q5", "q2"]
    # few enough that the newest dataset, or only the older one, is walked
    for limit in (1, 2, 3, 4):
        paths, more = completion(lab, "q", limit)
        wanted = ["q7", "q1", "q9", "q5"][:limit]
        assert (records_of(paths), more) == (wanted, True), limit
    assert completion(lab, "q", 5)[1] is False


@pytest.mark.parametrize("many", [1, 500])
def test_each_older_dataset_is_looked_in_until_there_is_enough(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, many: int
) -> None:
    # fetched or walked to; the newest dataset, which is looked at by itself, has none
    monkeypatch.setattr(reads, "_MANY", many)
    add_records(lab, "q1")
    add_records(lab, "q2", "q3")
    add_records(lab, "zz")
    assert records_of(completed_to(lab, "q")) == ["q2", "q3", "q1"]
    paths, more = completion(lab, "q", 2)
    assert (records_of(paths), more) == (["q2", "q3"], True)


@pytest.mark.parametrize("many", [1, 500])
def test_a_datasets_order_is_its_positions(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, many: int
) -> None:
    monkeypatch.setattr(reads, "_MANY", many)
    add_records(lab, "q1", "q2", "q3")
    # not the order in which the rows were written
    lab.change("UPDATE records SET position = -position WHERE dataset_id = 3")
    assert records_of(completed_to(lab, "q")) == ["q3", "q2", "q1"]


def test_the_limit_and_whether_there_is_more(lab: Lab) -> None:
    ids = [f"p{n:02}" for n in range(60)]
    add_records(lab, *ids)
    for limit in (1, 3, 50):
        paths, more = completion(lab, "p", limit)
        assert (records_of(paths), more) == (ids[:limit], True), limit
    assert completion(lab, "p5", 10)[1] is False  # ten fit
    assert completion(lab, "p5", 9)[1] is True
    # what is named exactly is cut off like anything else
    assert completion(lab, "shared", 1) == (["dataset/1/record/shared"], True)
    assert completion(lab, "shared", 2)[1] is False


def test_a_project_with_many_matches_in_each_dataset(lab: Lab) -> None:
    first = [f"m{n:03}" for n in reversed(range(600))]
    add_records(lab, *first)
    add_records(lab, "n", "m1000")
    paths, more = completion(lab, "m", 4)
    assert (records_of(paths), more) == (["m1000", *first[:3]], True)


def test_an_id_that_no_reference_can_hold_completes_nothing(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    add_records(lab, "bad\0id", "bad", "é\0bad", "x-bad\0")
    assert completed_to(lab, "bad") == ["dataset/3/record/bad"]
    assert completed_to(lab, "é") == []
    monkeypatch.setattr(reads, "_MANY", 1)
    assert completed_to(lab, "bad") == ["dataset/3/record/bad"]


def test_folding_ids_stops_at_a_bound_and_says_so(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    add_records(lab, "É1", "É2", "É3", "é4", "é\0y")
    all_four = [f"dataset/3/record/{each}" for each in ("É1", "É2", "É3", "é4")]
    monkeypatch.setattr(reads, "_MOST_FOLDED", 4)
    assert completed_to(lab, "é") == all_four
    # one fewer than need folding: what is written as typed is still found
    monkeypatch.setattr(reads, "_MOST_FOLDED", 2)
    assert completion(lab, "é") == ([all_four[0], all_four[1], all_four[3]], True)
    # nothing is left for an older dataset, whose IDs count as they are written
    add_records(lab, "É5", "É6")
    add_records(lab, "é7", "É8", "é\0x", "a9")
    monkeypatch.setattr(reads, "_MOST_FOLDED", 1)
    paths, more = completion(lab, "é")
    assert (records_of(paths), more) == (["é7", "É8", "é4"], True)


@pytest.mark.parametrize(
    "typed",
    [
        "r1\0",
        "\0",
        "\x01\x1f\x7f",
        "r1\n",
        "\u0301" * 1999,
        "\u0345\u0316\u0301" * 666,
        "\ufb03" * 1999,  # casefolds to three letters each
        "a" * 1999,
        "[" * 1999,
        "\u202e1r",
        "\U0001f9ec",
    ],
)
def test_odd_input_is_answered_with_nothing(lab: Lab, typed: str) -> None:
    assert completed_to(lab, typed) == []


def test_a_lone_surrogate_arrives_as_a_replacement_character(lab: Lab) -> None:
    with TestClient(application(lab.projects)) as asked:
        reply = asked.get(
            f"/workspace/projects/{lab.number}/resolve?q=%40%ED%A0%80&complete=9"
        )
    assert reply.status_code == 200, reply.text
    assert reply.json()["matches"] == []


def test_a_match_has_what_a_list_shows(lab: Lab) -> None:
    lab.label(lab.ref("dataset/2", lab.dataset(2)), "Second")
    lab.label(lab.ref("artifact/1", lab.after()), "Shared figure")
    reply = asked_to_complete(lab, "@shar", 9)
    assert reply.json()["matches"] == [
        {
            "ref": {
                "uri": lab.ref("artifact/1", lab.after(2)),
                "label": "Shared figure",
            },
            "state": "current",
            "within": None,
            "shared": False,
        },
        {
            "ref": {
                "uri": lab.ref("dataset/2/record/shared", lab.dataset(2)),
                "label": "shared",
            },
            "state": "current",
            "within": {
                "uri": lab.ref("dataset/2", lab.dataset(2)),
                "label": "Second",
            },
            "shared": True,
        },
        {
            "ref": {
                "uri": lab.ref("dataset/1/record/shared", lab.dataset()),
                "label": "shared",
            },
            "state": "current",
            "within": {"uri": lab.ref("dataset/1", lab.dataset()), "label": "a.csv"},
            "shared": True,
        },
    ]
    # each as ``resolve`` answers for it, which does not look for namesakes
    for match in reply.json()["matches"]:
        unpinned = match["ref"]["uri"].split("?v=")[0]
        resolved = ask(lab.projects, lab, "resolve", unpinned).json()["matches"]
        assert resolved == [{**match, "shared": False}]


def test_an_artifact_that_an_agent_cannot_read_is_listed_as_missing(lab: Lab) -> None:
    reply = asked_to_complete(lab, "@elsew", 9, AGENT).json()
    assert [match["state"] for match in reply["matches"]] == ["missing"]


def test_a_frozen_selection_is_completed_for_the_person_alone(lab: Lab) -> None:
    name = new_ulid()
    selection: dict[str, object] = {
        "id": name,
        "source": {"uri": lab.ref("artifact/1")},
        "items": [],
        "shape": None,
        "summary": "three points",
    }
    lab.change(
        "INSERT INTO selections(id, selection, time) VALUES (?, ?, 'then')",
        name,
        json.dumps(selection),
    )
    # no operation labels a selection yet
    lab.change(
        "INSERT INTO labels(resource, label, folded, rev) "
        "VALUES (?, 'scores', 'scores', 1)",
        f"selection/{name}",
    )
    scores = ["artifact/3", "artifact/1"]
    assert completion(lab, "scores", 3) == ([f"selection/{name}", *scores], False)
    for actor in (LOCAL, AGENT):
        # it is neither listed nor counted
        assert completion(lab, "scores", 2, actor) == (scores, False), actor.kind


def test_without_complete_a_mention_is_exact_as_before(lab: Lab) -> None:
    for typed in ("@r", "@", "@r1:", "@seq with space", "@scor"):
        body = ask(lab.projects, lab, "resolve", typed).json()
        assert (body["matches"], body["more"]) == ([], False), typed
    body = ask(lab.projects, lab, "resolve", "@shared").json()
    assert (len(body["matches"]), body["more"]) == (2, False)
    assert (
        ask(lab.projects, lab, "resolve", lab.ref("dataset/1")).json()["more"] is False
    )


@pytest.mark.parametrize("limit", [0, 51, -1, "x", ""])
def test_how_many_to_complete_has_limits(lab: Lab, limit: object) -> None:
    assert asked_to_complete(lab, "@r", limit).status_code == 422


def test_only_a_mention_is_completed(lab: Lab) -> None:
    reply = asked_to_complete(lab, lab.ref("dataset/1"), 5)
    assert reply.status_code == 422
    assert reply.json() == {"detail": "Send 'complete' only with a mention."}


def test_completing_writes_nothing(lab: Lab) -> None:
    before = (lab.project.store.rev, lab.project.store.state_rev)
    completion(lab, "s")
    assert (lab.project.store.rev, lab.project.store.state_rev) == before


# A record with its dataset


def test_a_record_is_named_with_its_dataset(lab: Lab) -> None:
    name_it(lab, "dataset/2", "tRNA-controls")
    record = lab.ref("dataset/2/record/shared", lab.dataset(2))
    region = lab.ref("dataset/2/record/shared/region/2-4", lab.dataset(2))
    # by its name, its label in any case, and the name Studio gave it
    for dataset in ("b.csv", "B.CSV", "trna-CONTROLS", "Dataset-2", "dataset-002"):
        for actor in (PERSON, AGENT):
            assert matches(lab, f"@{dataset}/shared", actor) == [(record, "current")]
        assert matches(lab, f"@{dataset}/shared:2-4") == [(region, "current")]
        assert completed_to(lab, f"{dataset}/shared") == ["dataset/2/record/shared"]
        assert completed_to(lab, f"{dataset}/shared:2-4") == [
            "dataset/2/record/shared/region/2-4"
        ]
    for typed in (
        "@b.csv/shared:2-40",  # past the sequence's end
        "@b.csv/shared:4-2",
        "@b.csv/SHARED",  # an ID is matched as it is written
        "@b.csv/r1",  # of the other dataset
        "@b.cs/shared",  # the whole name, not its beginning
        "@xb.csv/shared",  # and not its end either: it stands first
        "@sv/shared",
        "@Dataset-3/shared",
        "@Experiment-2/shared",
        "@b.csv/",
    ):
        assert matches(lab, typed) == [], typed


def test_an_id_with_a_slash_stays_a_match_and_comes_first(lab: Lab) -> None:
    add_records(lab, "b.csv/shared")
    whole = "dataset/3/record/b.csv%2Fshared"
    assert matches(lab, "@b.csv/shared") == [
        (lab.ref(whole, lab.dataset(3)), "current"),
        (lab.ref("dataset/2/record/shared", lab.dataset(2)), "current"),
    ]
    assert matches(lab, "@b.csv/shared:2-3") == [
        (lab.ref(f"{whole}/region/2-3", lab.dataset(3)), "current"),
        (lab.ref("dataset/2/record/shared/region/2-3", lab.dataset(2)), "current"),
    ]
    assert completed_to(lab, "b.csv/shared") == [
        "dataset/3/record/b.csv/shared",
        "dataset/2/record/shared",
    ]


def test_any_slash_may_end_the_name_of_a_dataset(lab: Lab) -> None:
    further = add_records(lab, "one/r1", "rest")
    name_it(lab, f"dataset/{further}", "plates")
    name_it(lab, "dataset/1", "plates/one")
    both = ["dataset/1/record/r1", f"dataset/{further}/record/one/r1"]
    assert records_of(completed_to(lab, "plates/one/r1")) == ["r1", "one/r1"]
    assert completed_to(lab, "plates/one/r1") == both
    assert len(matches(lab, "@plates/one/r1")) == 2
    # a name that holds "/" itself, as something else than Studio may have written it
    lab.change("UPDATE datasets SET name = 'runs/7/a.csv' WHERE id = 1")
    assert completed_to(lab, "runs/7/a.csv/r1") == ["dataset/1/record/r1"]
    assert completed_to(lab, "runs/7/a.csv/chr1:2-3") == [
        "dataset/1/record/chr1:2-3",
        "dataset/1/record/chr1/region/2-3",
    ]
    assert matches(lab, "@runs/7/a.csv/r2") == [
        (lab.ref("dataset/1/record/r2", lab.dataset()), "current")
    ]
    for typed in ("/" * 1999, "plates/" * 285, "a.csv//r1"):
        assert matches(lab, f"@{typed}") == [], typed
        assert completion(lab, typed) == ([], False), typed


def test_every_dataset_that_goes_by_a_name_is_answered(lab: Lab) -> None:
    first, second = add_records(lab, "x1"), add_records(lab, "x1", "x2")
    oldest_first = [f"dataset/{d}/record/x1" for d in (first, second)]
    assert [uri for uri, _ in matches(lab, "@+added.csv/x1")] == [
        lab.ref(path, lab.dataset(int(path.split("/")[1]))) for path in oldest_first
    ]
    # in the list the newest dataset's come first
    assert completed_to(lab, "+added.csv/x") == [
        f"dataset/{second}/record/x1",
        f"dataset/{second}/record/x2",
        f"dataset/{first}/record/x1",
    ]


def test_a_dataset_and_a_slash_are_completed_to_its_records(lab: Lab) -> None:
    ids = ("RNA-010", "RNA-001", "other-RNA-0", "RNA-002", "rna-03", "probe 1")
    number = add_records(lab, *ids)
    name_it(lab, f"dataset/{number}", "tRNA-controls")

    def its(*records: str) -> list[str]:
        return [f"dataset/{number}/record/{each}" for each in records]

    assert completed_to(lab, "tRNA-controls/") == its(*ids)
    assert completion(lab, "+added.csv/", 2) == (its("RNA-010", "RNA-001"), True)
    # beginnings only: not the one in which a later word begins so
    assert completed_to(lab, "trna-controls/rna-0") == its(
        "RNA-010", "RNA-001", "RNA-002", "rna-03"
    )
    assert completed_to(lab, "tRNA-controls/probe 1") == its("probe 1")
    assert completed_to(lab, "tRNA-controls/zzz") == []
    for half in ("RNA-001:", "RNA-001:2-", "RNA-001:3-1", "probe 1:"):
        assert completed_to(lab, f"tRNA-controls/{half}") == its(half.split(":")[0])
    assert completed_to(lab, "tRNA-controls/probe 1:2") == its("probe 1/region/2-2")
    for past in ("RNA-001:2-40", "probe 1:9"):
        assert completed_to(lab, f"tRNA-controls/{past}") == [], past


def test_behind_a_dataset_an_id_that_is_folded_must_begin_so_too(lab: Lab) -> None:
    number = add_records(lab, "x-\u00c91", "\u00c92", "y \u00e93")
    name_it(lab, f"dataset/{number}", "named")
    begun = [f"dataset/{number}/record/\u00c92"]
    assert completed_to(lab, "named/\u00e9") == begun
    # without the dataset, a later word counts
    assert records_of(completed_to(lab, "\u00e9")) == [
        "\u00c92",
        "x-\u00c91",
        "y \u00e93",
    ]


def test_a_later_word_is_looked_for_in_the_first_200_characters(lab: Lab) -> None:
    # "zed" and "\u00c9d" end at character 200, and begin past it
    within = ["a" * 196 + "-zed", "b" * 197 + "-\u00c9d"]
    past = ["c" * 199 + "-zed", "d" * 199 + "-\u00c9d"]
    add_records(lab, *within, *past)
    assert records_of(completed_to(lab, "zed")) == within[:1]
    assert records_of(completed_to(lab, "\u00e9d")) == within[1:]
    # the whole of a long one is found by how it begins, however long
    for record in past:
        assert records_of(completed_to(lab, record.lower())) == [record], record[:1]


def test_an_accent_that_an_id_writes_apart_is_found_by_the_composed_letter(
    lab: Lab,
) -> None:
    add_records(lab, "E\u0301on", "x-e\u0301on")
    assert records_of(completed_to(lab, "\u00e9on")) == ["E\u0301on", "x-e\u0301on"]


def test_an_empty_id_is_left_out(lab: Lab) -> None:
    number = add_records(lab, "zz", "kept")
    # as something else than Studio may have written it
    lab.change("UPDATE records SET id = '' WHERE id = 'zz'")
    assert completed_to(lab, "+added.csv/") == [f"dataset/{number}/record/kept"]
    assert completion(lab, "")[0] and matches(lab, "@") == []
    assert matches(lab, "@+added.csv/") == []


def test_a_record_is_listed_as_resolve_finds_it(lab: Lab) -> None:
    # ``resolve`` is asked for one record of a dataset, and the others follow it
    first, second = add_records(lab, "q1", "q2"), add_records(lab, "q3", "q4")
    name_it(lab, f"dataset/{second}", "set")
    listed = asked_to_complete(lab, "@q", 50, PERSON).json()["matches"]
    assert len(listed) == 4
    assert {match["within"]["uri"].split("?")[0][-1] for match in listed} == {
        str(first),
        str(second),
    }
    for match in listed:
        found = ask(lab.projects, lab, "resolve", match["ref"]["uri"]).json()
        assert found["matches"] == [match | {"shared": False}]


def test_a_key_asks_sqlite_no_more_where_there_is_more(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    # beside a busy thread each statement and each row waits for Python's lock
    seen: list[str] = []
    read = ProjectStore.read

    @contextmanager
    def watched(store: ProjectStore) -> Iterator[sqlite3.Connection]:
        with read(store) as db:

            def row(cursor: sqlite3.Cursor, values: tuple[object, ...]) -> sqlite3.Row:
                seen.append("row")
                return sqlite3.Row(cursor, values)

            db.row_factory = row
            db.set_trace_callback(seen.append)
            yield db

    monkeypatch.setattr(ProjectStore, "read", watched)

    def asked(typed: str) -> int:
        seen.clear()
        completed_to(lab, typed)
        return len(seen)

    before = [asked(typed) for typed in ("zq", "\u00e9q", "a.csv/zq")]
    for n in range(6):
        add_records(lab, f"\u00e9{n}", f"x{n}", f"y-{n}")
    add_experiment(lab, "Fold", "one", "two", "three")
    assert [asked(typed) for typed in ("zq", "\u00e9q", "a.csv/zq")] == before


def test_a_datasets_records_come_before_ids_that_merely_begin_so(lab: Lab) -> None:
    number = add_records(lab, "RNA-001", "RNA-002")
    name_it(lab, f"dataset/{number}", "set")
    other = add_records(lab, "set/RNA-001x", "set/RNA-001")
    exact = f"dataset/{other}/record/set/RNA-001"
    longer = f"dataset/{other}/record/set/RNA-001x"
    first, second = (f"dataset/{number}/record/RNA-00{n}" for n in (1, 2))
    assert completed_to(lab, "set/RNA-001") == [exact, first, longer]
    assert completed_to(lab, "set/RNA-00") == [first, second, longer, exact]


@pytest.mark.parametrize("many", [1, 500])
def test_an_id_that_needs_folding_takes_its_place_among_those_written(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, many: int
) -> None:
    # "\u00c9" is found by folding, "\u00e9" as written; where the written ones are enough,
    # the others are looked for no further than the last of them
    monkeypatch.setattr(reads, "_MANY", many)
    ids = ["\u00c91", "\u00e92", "\u00e93", "\u00e94", "\u00c95"]
    older, newer = add_records(lab, *ids), add_records(lab, "\u00c96")
    listed = [(newer, "\u00c96"), *((older, each) for each in ids)]
    paths = [f"dataset/{d}/record/{each}" for d, each in listed]
    assert completed_to(lab, "\u00e9") == paths
    for limit in (1, 2, 3, 4, 5):
        assert completion(lab, "\u00e9", limit) == (paths[:limit], True), limit


def test_a_named_datasets_ids_are_folded_before_all_the_others(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    named = add_records(lab, "\u00c91")
    name_it(lab, f"dataset/{named}", "named")
    add_records(lab, "\u00e92", "\u00e93", "\u00e94")
    monkeypatch.setattr(reads, "_MOST_FOLDED", 1)
    paths, more = completion(lab, "named/\u00e9")
    assert (records_of(paths), more) == (["\u00c91"], True)


# Whether a record ID is shared


def shared_in(
    lab: Lab, typed: str, limit: int = 50, actor: Actor = PERSON
) -> dict[str, bool]:
    body = asked_to_complete(lab, f"@{typed}", limit, actor).json()
    project = f"isd://{lab.uuid}/"
    return {
        unquote(m["ref"]["uri"].removeprefix(project).split("?v=")[0]): m["shared"]
        for m in body["matches"]
    }


def test_an_id_that_another_dataset_has_is_said_to_be_shared(lab: Lab) -> None:
    further = add_records(lab, "r2", "R1", "chr1x")
    # the namesake is said also where it is not among the matches
    assert shared_in(lab, "r", 1) == {f"dataset/{further}/record/r2": True}
    assert shared_in(lab, "r") == {
        f"dataset/{further}/record/r2": True,
        f"dataset/{further}/record/R1": False,  # not as dataset 1 writes it
        "dataset/1/record/r1": False,
        "dataset/1/record/r2": True,
    }
    assert shared_in(lab, "r2:1-2") == {
        "dataset/1/record/r2/region/1-2": True,
        f"dataset/{further}/record/r2/region/1-2": True,
    }
    assert shared_in(lab, "Dataset-1/r1:1-2") == {
        "dataset/1/record/r1/region/1-2": False
    }
    # half typed, and behind its dataset
    assert shared_in(lab, "a.csv/r2:") == {"dataset/1/record/r2": True}
    # nothing here is shown by the name of another
    things = shared_in(lab, "")
    assert things and not any(things.values())
    # without ``complete`` it is not looked for
    body = ask(lab.projects, lab, "resolve", "@r2").json()
    assert [match["shared"] for match in body["matches"]] == [False, False]


def test_a_name_that_two_things_are_shown_by_is_shared(lab: Lab) -> None:
    add_experiment(lab, "Fold", "fold", "Alone")  # experiment 2, artifacts 4 and 5
    made = lab.rev()
    add_experiment(lab, "other", "FOLD")  # experiment 3, artifact 6
    assert shared_in(lab, "fold") == {
        "experiment/2": True,
        "artifact/6": True,
        "artifact/4": True,
    }
    # the other one need not be listed
    assert list(shared_in(lab, "fold", 1).values()) == [True]
    assert shared_in(lab, "alone") == {"artifact/5": False}
    # a label is what a thing is shown by, and hides its name
    name_it(lab, "dataset/1", "alone")
    assert shared_in(lab, "alone") == {"dataset/1": True, "artifact/5": True}
    lab.label(lab.ref("artifact/4", made), "Zed")
    assert shared_in(lab, "zed") == {"artifact/4": False}
    assert shared_in(lab, "fold") == {
        "experiment/2": True,
        "artifact/6": True,
        "artifact/4": False,
    }


def test_a_record_and_a_thing_by_one_name_are_told_apart(lab: Lab) -> None:
    add_experiment(lab, "r1", "R2")  # experiment 2, artifact 4
    assert shared_in(lab, "r1") == {
        "experiment/2": True,
        "dataset/1/record/r1": True,
    }
    # the record is, in whatever case the thing has the name, so one of the two is told
    # apart; a thing is compared with record IDs as they are written
    assert shared_in(lab, "r2") == {
        "artifact/4": False,
        "dataset/1/record/r2": True,
    }
    # a region goes by its own name
    assert shared_in(lab, "r1:2") == {"dataset/1/record/r1/region/2-2": False}
    name_it(lab, "dataset/2", "r1:2-2")
    assert shared_in(lab, "r1:2")["dataset/1/record/r1/region/2-2"] is True


def test_a_region_and_an_id_that_reads_so_are_both_shared(lab: Lab) -> None:
    # the records that these add have four nucleotides
    base = add_records(lab, "seq7")
    other = add_records(lab, "seq7:2-3", "seq7:9-12", "seq7:3-2", "seq7:02-03")
    record = f"dataset/{other}/record/seq7:2-3"
    region = f"dataset/{base}/record/seq7/region/2-3"
    assert shared_in(lab, "seq7:2-3") == {record: True, region: True}
    # whether or not the other is listed
    assert shared_in(lab, "seq7:2-3", 1) == {record: True}
    assert shared_in(lab, "+added.csv/seq7:2-3") == {record: True, region: True}
    # a region that no record is long enough for, or that is never written so, is none
    begun = shared_in(lab, "seq7:")
    assert begun[record] is True
    for name in ("seq7:9-12", "seq7:3-2", "seq7:02-03"):
        assert begun[f"dataset/{other}/record/{name}"] is False, name
    # one position is written with both its ends, or by itself
    single = f"dataset/{base}/record/seq7/region/3-3"
    assert shared_in(lab, "seq7:3")[single] is False
    last = add_records(lab, "seq7:3-3")
    both = {f"dataset/{last}/record/seq7:3-3": True, single: True}
    assert shared_in(lab, "seq7:3-3") == both
    fixtures = shared_in(lab, "chr1:2-3")
    assert fixtures == {
        "dataset/1/record/chr1:2-3": True,
        "dataset/1/record/chr1/region/2-3": True,
    }


@pytest.mark.parametrize(
    ("written", "region"),
    [
        ("r9:2", "2-2"),
        ("r9:2-2", "2-2"),
        ("r9:2..2", "2-2"),
        ("r9:2\u20132", "2-2"),
        ("r9:1-3", "1-3"),
        ("r9:1..3", "1-3"),
        ("r9:1\u20133", "1-3"),
    ],
)
def test_however_a_region_is_written_what_reads_so_is_shared(
    lab: Lab, written: str, region: str
) -> None:
    base = add_records(lab, "r9")
    other = add_records(lab, written)
    record = f"dataset/{other}/record/{written}"
    stretch = f"dataset/{base}/record/r9/region/{region}"
    assert shared_in(lab, written) == {record: True, stretch: True}
    # whether or not the other is listed, and however the region is typed
    assert shared_in(lab, written, 1) == {record: True}
    assert shared_in(lab, f"r9:{region}")[stretch] is True
    name_it(lab, "dataset/1", written)
    assert shared_in(lab, written)["dataset/1"] is True


@pytest.mark.parametrize("name", ["r1:3-6", "r1:3..6", "r1:3\u20136"])
def test_a_thing_named_as_a_region_is_written_is_shared(lab: Lab, name: str) -> None:
    name_it(lab, "dataset/1", name)
    name_it(lab, "dataset/2", "r1:3-40")
    region = "dataset/1/record/r1/region/3-6"
    assert shared_in(lab, name)["dataset/1"] is True
    assert shared_in(lab, "r1:3-6")[region] is True
    assert shared_in(lab, "r1:3-40") == {"dataset/2": False}


def test_a_thing_named_as_one_position_is_shared(lab: Lab) -> None:
    name_it(lab, "dataset/1", "r1:4")
    region = "dataset/1/record/r1/region/4-4"
    assert shared_in(lab, "r1:4") == {region: True, "dataset/1": True}
    assert shared_in(lab, "r1:4-4") == {region: True}


def test_a_stretch_finds_its_record_whatever_its_capitals(lab: Lab) -> None:
    older = add_records(lab, "Rna7", "RNA7", "rna70")
    newer = add_records(lab, "rNa7")
    # the ID as written first, then every other that differs in capitals alone, the
    # newest dataset's first; "rna70" is another record
    listed = [(older, "RNA7"), (newer, "rNa7"), (older, "Rna7")]
    records = [f"dataset/{n}/record/{each}" for n, each in listed]
    for typed, end in (
        ("RNA7:2", "/region/2-2"),
        ("RNA7:1-3", "/region/1-3"),
        ("RNA7:1\u20133", "/region/1-3"),
        ("RNA7:1..3", "/region/1-3"),
        ("RNA7:", ""),
        ("RNA7:2-", ""),
        ("RNA7:3-1", ""),
    ):
        assert completed_to(lab, typed) == [record + end for record in records], typed
    # none written so: all of them still
    assert records_of(completed_to(lab, "rna7:")) == ["rNa7", "Rna7", "RNA7"]
    behind = [f"dataset/{older}/record/{each}/region/2-2" for each in ("Rna7", "RNA7")]
    assert completed_to(lab, f"Dataset-{older}/rna7:2") == behind
    assert completed_to(lab, "rna7:9") == []
    # without ``complete`` an ID is compared as it is written, as before
    assert matches(lab, "@rna7:2") == []
    assert len(matches(lab, "@RNA7:2")) == 1


def test_an_accent_counts_however_it_is_written_and_so_in_a_stretch(lab: Lab) -> None:
    number = add_records(lab, "Ge\u0300n7", "Gen7")
    record = f"dataset/{number}/record/Ge\u0300n7"
    for typed in ("g\u00e8n7", "G\u00c8N7", "ge\u0300n7"):
        assert completed_to(lab, f"{typed}:2") == [f"{record}/region/2-2"], typed
        assert completed_to(lab, f"{typed}:") == [record], typed


def test_a_record_too_short_for_a_stretch_takes_no_others_place(lab: Lab) -> None:
    add_records(lab, "Q7")
    newer, newest = add_records(lab, "q7"), add_records(lab, "q7")
    lab.change("UPDATE records SET sequence = 'A' WHERE dataset_id = ?", newest)
    first = f"dataset/{newer}/record/q7/region/2-3"
    assert completion(lab, "q7:2-3", 1) == ([first], True)
    assert records_of(completed_to(lab, "q7:2-3")) == ["q7/region/2-3", "Q7/region/2-3"]


def test_a_selections_name_counts_for_the_person_alone(lab: Lab) -> None:
    name = new_ulid()
    selection: dict[str, object] = {
        "id": name,
        "source": {"uri": lab.ref("artifact/1")},
        "items": [],
        "shape": None,
        "summary": "three points",
    }
    lab.change(
        "INSERT INTO selections(id, selection, time) VALUES (?, ?, 'then')",
        name,
        json.dumps(selection),
    )
    lab.change(  # no operation labels a selection yet
        "INSERT INTO labels(resource, label, folded, rev) "
        "VALUES (?, 'Elsewhere', 'elsewhere', 1)",
        f"selection/{name}",
    )
    # a selection is listed where its whole label is typed
    both = {f"selection/{name}": True, "artifact/2": True}
    assert shared_in(lab, "elsewhere") == both
    for actor in (LOCAL, AGENT):
        assert shared_in(lab, "elsewhere", actor=actor) == {"artifact/2": False}


@pytest.mark.parametrize("to", ["-", "..", "\u2013"])
def test_the_ends_of_a_stretch_are_parted_in_three_ways(lab: Lab, to: str) -> None:
    # as typed: the reference has one spelling
    region = lab.ref("dataset/1/record/r1/region/3-6", lab.dataset())
    for typed in (f"r1:3{to}6", f"a.csv/r1:3{to}6"):
        assert matches(lab, f"@{typed}") == [(region, "current")], typed
        assert completed_to(lab, typed) == ["dataset/1/record/r1/region/3-6"], typed
    # half typed it is the record's, in a list alone
    for typed in (f"r1:3{to}", f"a.csv/r1:3{to}", f"r1:6{to}3"):
        assert completed_to(lab, typed) == ["dataset/1/record/r1"], typed
        assert matches(lab, f"@{typed}") == [], typed
    # one point may end a sentence, "is it @r1:3.", so the list does not stay on it
    nothing = (f"r1:3{to}40", "r1:3.", "a.csv/r1:3.", "r1:3...", "r1:3...6", "r1:3.6")
    for typed in nothing:
        assert completed_to(lab, typed) == [], typed
        assert matches(lab, f"@{typed}") == [], typed
    # two points and a digit are on the way
    assert completed_to(lab, "r1:3..2") == ["dataset/1/record/r1"]


@pytest.fixture
def without_json(monkeypatch: pytest.MonkeyPatch) -> Iterator[Callable[[], None]]:
    """Call it, and Studio runs beside an SQLite without its JSON functions: an
    authorizer refuses them, where Studio looks for them and in every read."""

    def refuse(action: int, first: str | None, second: str | None, *_: object) -> int:
        a_function = action == sqlite3.SQLITE_FUNCTION and str(second)[:4] == "json"
        a_table = str(first).startswith("json_")
        return sqlite3.SQLITE_DENY if a_function or a_table else sqlite3.SQLITE_OK

    def take_them_away() -> None:
        connect, read = sqlite3.connect, ProjectStore.read

        def lacking(database: str) -> sqlite3.Connection:
            db = connect(database)
            db.set_authorizer(refuse)
            return db

        @contextmanager
        def refused(store: ProjectStore) -> Iterator[sqlite3.Connection]:
            with read(store) as db:
                db.set_authorizer(refuse)
                try:
                    yield db
                finally:
                    db.set_authorizer(None)

        with monkeypatch.context() as patch:
            patch.setattr(sqlite3, "connect", lacking)
            reads.has_json.cache_clear()
            assert not reads.has_json()
        monkeypatch.setattr(ProjectStore, "read", refused)

    yield take_them_away
    reads.has_json.cache_clear()


def test_without_sqlites_json_a_mention_is_read_and_a_list_says_why_not(
    lab: Lab, without_json: Callable[[], None]
) -> None:
    typed = ["@r1", "@r1:2-3", "@a.csv/r1", "@Dataset-1", "@nothing"]
    before = [matches(lab, each) for each in typed]
    assert all(before[:4])
    assert reads.has_json()
    without_json()
    assert [matches(lab, each) for each in typed] == before
    reply = asked_to_complete(lab, "@r", 20)
    assert reply.status_code == 501
    assert "no JSON functions" in reply.json()["detail"]


def test_an_id_with_two_dots_is_found_as_it_is(lab: Lab) -> None:
    number = add_records(lab, "x..y", "r1:3..6")
    dotted = f"dataset/{number}/record/x..y"
    assert completed_to(lab, "x..y") == completed_to(lab, "x..") == [dotted]
    assert matches(lab, "@x..y") == [(lab.ref(dotted, lab.dataset(number)), "current")]
    assert completed_to(lab, "x..y:1..2") == [f"{dotted}/region/1-2"]
    # an ID that reads as a stretch so comes first, and the two are written alike
    whole = f"dataset/{number}/record/r1:3..6"
    region = "dataset/1/record/r1/region/3-6"
    assert completed_to(lab, "r1:3..6") == [whole, region]
    assert len(matches(lab, "@r1:3..6")) == 2
    assert shared_in(lab, "r1:3..6") == {whole: True, region: True}


def test_one_position_is_a_stretch_of_one(lab: Lab) -> None:
    region = lab.ref("dataset/1/record/r1/region/3-3", lab.dataset())
    assert matches(lab, "@r1:3") == [(region, "current")]
    assert matches(lab, "@a.csv/r1:3") == [(region, "current")]
    assert completed_to(lab, "r1:3") == ["dataset/1/record/r1/region/3-3"]
    assert completed_to(lab, "r1:10") == ["dataset/1/record/r1/region/10-10"]
    for typed in ("r1:11", "r1:0", "r1:03"):
        assert matches(lab, f"@{typed}") == [], typed
        assert completed_to(lab, typed) == [], typed
    # an ID that reads so matches too, and comes first
    add_records(lab, "r1:3")
    whole = lab.ref("dataset/3/record/r1%3A3", lab.dataset(3))
    assert matches(lab, "@r1:3") == [(whole, "current"), (region, "current")]


def test_an_id_with_spaces_is_named_in_a_list_alone(lab: Lab) -> None:
    ids = ("Clone 7 of plate B2", "Clone 7 of plate B", "RNA-9")
    number = add_records(lab, *ids)
    name_it(lab, f"dataset/{number}", "tRNA controls")
    named = f"dataset/{number}/record/Clone 7 of plate B"
    # no form names it without ``complete``: with a stretch or behind its dataset neither
    for typed in (
        "Clone 7 of plate B",
        "Clone 7 of plate B:2-4",
        "Clone 7 of plate B:2",
        "+added.csv/Clone 7 of plate B",
        "+added.csv/Clone 7 of plate B:2-4",
        "tRNA controls/Clone 7 of plate B",
        f"Dataset-{number}/Clone 7 of plate B:2",
    ):
        assert matches(lab, f"@{typed}") == [], typed
    # a space in the dataset's name is not one in the record's ID
    short = lab.ref(f"dataset/{number}/record/RNA-9", lab.dataset(number))
    assert matches(lab, "@tRNA controls/RNA-9") == [(short, "current")]
    # in a list every form does: the exact name, and so first
    assert completed_to(lab, "Clone 7 of plate B") == [named, f"{named}2"]
    assert completed_to(lab, "tRNA controls/Clone 7 of plate B") == [named, f"{named}2"]
    for half in ("Clone 7 of plate B:", "tRNA controls/Clone 7 of plate B:4-1"):
        assert completed_to(lab, half) == [named], half
    for whole in ("Clone 7 of plate B:2-4", "+added.csv/Clone 7 of plate B:2-4"):
        assert completed_to(lab, whole) == [f"{named}/region/2-4"], whole


def test_a_space_at_the_end_counts_for_nothing(lab: Lab) -> None:
    for typed in ("r1", "r1:3-6", "r1:", "shared", "b.csv/shared", "Dataset-1", ""):
        assert matches(lab, f"@{typed}  ") == matches(lab, f"@{typed}"), typed
        assert completion(lab, f"{typed}  ") == completion(lab, typed), typed
    # only at the end
    assert matches(lab, "@ r1") == []
    assert completion(lab, " r1") == ([], False)


# What was meant, where nothing has the name that was typed


def near_to(lab: Lab, typed: str, actor: Actor = PERSON) -> list[str]:
    """What is offered as near ``@typed``, each by its path in the project."""
    reply = asked_to_complete(lab, f"@{typed}", "20&near=1", actor)
    assert reply.status_code == 200, reply.text
    body = Resolution.model_validate(reply.json())
    project = f"isd://{lab.uuid}/"
    return [
        unquote(match.ref.uri.removeprefix(project).split("?v=")[0])
        for match in body.near
    ]


def test_zeros_that_lead_a_number_do_not_count(lab: Lab) -> None:
    number = add_records(lab, "RNA-013", "RNA-451", "run1.5")
    first, second = (f"dataset/{number}/record/{n}" for n in ("RNA-013", "RNA-451"))
    for typed in ("RNA-13", "rna-0013"):
        assert near_to(lab, typed) == [first], typed
    assert near_to(lab, "RNA-0451") == [second]
    # behind a decimal point they are another number
    assert near_to(lab, "run1.05") == []
    assert near_to(lab, "run01.5") == [f"dataset/{number}/record/run1.5"]
    reply = asked_to_complete(lab, "@RNA-13", "20&near=1").json()
    assert reply["matches"] == [] and reply["more"] is False
    (only,) = reply["near"]
    assert only["ref"]["label"] == "RNA-013" and only["state"] == "current"
    assert only["within"]["label"] == "+added.csv" and only["shared"] is False


def test_a_different_number_is_never_offered(lab: Lab) -> None:
    number = add_records(lab, "RNA-012", "sample-2")
    for typed in ("RNA-014", "RNA-120", "sample-3", "sample-22", "RNA-1"):
        assert near_to(lab, typed) == [], typed
    assert near_to(lab, "RNA-12x") == []
    assert near_to(lab, "RAN-12") == [f"dataset/{number}/record/RNA-012"]


@pytest.mark.parametrize(
    "typed", ["Figre-1", "Figuure-1", "Figore-1", "Figrue-1", "Figure1", "FIGRUE-01"]
)
def test_one_slip_of_each_kind_is_forgiven(lab: Lab, typed: str) -> None:
    name_it(lab, "dataset/1", "Figure-1")
    assert near_to(lab, typed) == ["dataset/1"]


def test_a_longer_name_is_forgiven_more_and_a_short_one_nothing(lab: Lab) -> None:
    name_it(lab, "dataset/1", "tRNA-controls")
    number = add_records(lab, "abc", "wxyz", "Figure-X")
    for typed in ("tRNA-contrlos", "tRNA-cnotrls"):
        assert near_to(lab, typed) == ["dataset/1"], typed
    assert near_to(lab, "tRNA-cnotlrs") == []
    # up to 3 characters nothing, up to 8 one slip, from 9 two
    for typed in ("abd", "acb", "xbc"):
        assert near_to(lab, typed) == [], typed
    assert near_to(lab, "wxzy") == [f"dataset/{number}/record/wxyz"]
    assert near_to(lab, "Fgiure-Y") == []
    assert near_to(lab, "Fgiure-X") == [f"dataset/{number}/record/Figure-X"]


@pytest.mark.parametrize(
    ("stored", "typed"),
    [
        ("007-abcd", "7-abdc"),
        ("abcd-00-efgh", "abcd-0-efhg"),
        ("plate3_well012", "plate3_wlel12"),
        ("v1.050-run", "v1.050-rnu"),
        ("Clone 7 of plate B", "clone 7 of palte B"),
        ("样本-007x", "样本7x"),
        ("Gène_01", "Gene_1"),
        ("Ge\u0300ne", "gene"),
        ("sample/a*[?", "sapmle/a*[?"),
        ("alphabetagamma", "alpahbetagmma"),
        ("12", "012"),
    ],
)
def test_a_record_is_found_under_the_name_that_was_meant(
    lab: Lab, stored: str, typed: str
) -> None:
    number = add_records(lab, stored, "zzzz-99")
    assert near_to(lab, typed) == [f"dataset/{number}/record/{stored}"]


def test_sqlite_leaves_out_no_record_that_python_would_take(lab: Lab) -> None:
    rng = random.Random(8)
    atoms = [
        "word", "lorem", "drive", "reporter", "library", "abc", "a", "B", "O", "l", "1", "2", "0", "-", " ", "_",
        ".", "+", "é", "样", "二", "甲", "α", "１", "١", "²", "½", "ｂ", "\u0301",
        "\u2013", "\u2019", "'",
    ]  # fmt: skip
    ids = list(
        dict.fromkeys(
            name
            for _ in range(600)
            if (name := "".join(rng.choices(atoms, k=rng.randint(1, 7))).strip())
        )
    )
    number = add_records(lab, *ids)
    taken = 0
    with lab.project.store.read() as db:
        view = reads.View(db, *head(db), lab.uuid, lab.project.folder, PERSON)
        for _ in range(2000):
            typed = list(rng.choice(ids))
            for _ in range(rng.choice((0, 1, 1, 1, 2))):
                # a letter or a sign left out, added, changed or swapped, and a digit
                # typed as the letter that looks like it
                at = rng.randrange(len(typed) + 1)
                put = rng.choice("eiorw -_.é1+Ol'")
                how = rng.randrange(5)
                if how == 0:
                    del typed[at : at + 1]
                elif how == 1:
                    typed.insert(at, put)
                elif how == 2:
                    typed[at : at + 1] = [put]
                elif how == 3:
                    typed[at : at + 2] = typed[at : at + 2][::-1]
                else:
                    typed = list("".join(typed).replace("0", "O").replace("1", "l"))
            text = "".join(typed)
            wanted = {
                (slips, each)
                for each in ids
                if near.joined(near.bare(text))
                and (slips := near.distance(text, each)) is not None
            }
            got = reads._near_records(view, text, [number], monotonic() + 600)
            assert {(slips, each) for slips, _, _, each in got} == wanted, text
            taken += sum(slips > 0 for slips, _ in wanted)
    assert taken > 150  # enough of them had slips to find


@pytest.mark.parametrize(
    ("stored", "typed"),
    [
        # separators where SQLite looks for a stretch of letters
        ("q-r-s-t-u-v-w-x", "qrstuvwx"),
        ("qr_st_uv_wxyz", "qrstuvwxzy"),
        # its bare name is longer than the ID has bytes
        ("½½½", "1/21/21/2".replace("/", "\u2044")),
        # an accent inside a number
        ("sample-1\u03012", "sample-12"),
        # the digit was typed as the letter that looks like it
        ("sample-012", "sample-O12"),
        ("sample-1012", "sample-lO12"),
        ("sample-50", "sample-5O"),
    ],
)
def test_sqlite_lets_through_what_it_cannot_read(
    lab: Lab, stored: str, typed: str
) -> None:
    number = add_records(lab, stored, "zzzz-99")
    found = near_to(lab, typed)
    assert found == [f"dataset/{number}/record/{stored}"]


@pytest.mark.parametrize("way", [1, -1], ids=["one way", "the other"])
def test_a_neighbour_in_a_series_is_never_offered(lab: Lab, way: int) -> None:
    pairs = [
        ("tRNA-Ala-AGC-1-1", "tRNA-Ala-TGC-1-1"),
        ("p.Gly12Asp", "p.Gly12Asn"),
        ("KRAS-G12C", "NRAS-G12C"),
        ("Bcl-xL", "Bcl-xS"),
        ("HEK293T-WT", "HEK293T-KO"),
        ("siRNA-1", "shRNA-1"),
        ("spliced-RNA", "unspliced-RNA"),
        ("2026-Jun-05", "2026-Jul-05"),
        ("lr1e-5", "lr1e5"),
        ("CD4 cells", "CD4- cells"),
        ("plateB", "plateC"),
        ("PolII", "PolIII"),
        ("DMS-rep1", "DMSO-rep1"),
        ("mRNA-7", "miRNA-7"),
        ("snRNA", "snoRNA"),
        ("MYC", "MYCN"),
        ("trnM", "trnfM"),
        ("ribozyme-1", "ribosome-1"),
        ("hypomethylated", "hypermethylated"),
        ("Dox", "-Dox"),
        ("HeLa RT", "HeLa -RT"),
        ("O2-low", "2-low"),
    ]
    stored, typed = zip(*(pair[::way] for pair in pairs), strict=True)
    add_records(lab, *stored)
    for name in typed:
        assert near_to(lab, name) == [], name


@pytest.mark.parametrize(
    ("typed", "stored"),
    [
        ("RNA-13", "RNA-013"),
        ("RAN-012", "RNA-012"),
        ("RNA-O12", "RNA-012"),
        ("riboswich-set", "riboswitch-set"),
        ("sampel3", "sample3"),
        ("Figure 1", "Figure-1"),
        ("tRNA-contrls/RNA-001", "tRNA-controls/RNA-001"),
    ],
)
def test_a_true_slip_is_offered_among_records(
    lab: Lab, typed: str, stored: str
) -> None:
    dataset, _, record = stored.rpartition("/")
    number = add_records(lab, record)
    if dataset:
        name_it(lab, f"dataset/{number}", dataset)
    assert near_to(lab, typed) == [f"dataset/{number}/record/{record}"]


def test_near_is_looked_for_only_where_it_is_asked_for(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    add_records(lab, "RNA-013")
    assert near_to(lab, "RNA-13") != []

    def not_asked(*args: object) -> None:
        raise AssertionError("a list that is typed looks for nothing else")

    monkeypatch.setattr(reads_api, "near_names", not_asked)
    for complete in ("20", "20&near=0", "20&near=false"):
        reply = asked_to_complete(lab, "@RNA-13", complete)
        assert reply.status_code == 200 and reply.json()["near"] == [], complete
    # it belongs to a completion
    for q in ("@RNA-13", lab.ref("dataset/1")):
        query = f"q={quote(q, safe='')}&near=1"
        with TestClient(application(lab.projects)) as asked:
            reply = asked.get(f"/workspace/projects/{lab.number}/resolve?{query}")
        assert reply.status_code == 422, q


def test_in_a_full_set_zeros_are_offered_beside_longer_names(lab: Lab) -> None:
    number = add_records(lab, *(f"RNA-{n:03}" for n in range(1, 452)))
    name_it(lab, f"dataset/{number}", "tRNA-controls")
    lab.change(
        "UPDATE records SET sequence = ? WHERE dataset_id = ?", "ACGU" * 15, number
    )
    record = f"dataset/{number}/record/RNA-013"
    longer = [f"dataset/{number}/record/RNA-{n}" for n in range(130, 140)]
    for typed in ("RNA-13", "tRNA-controls/RNA-13"):
        assert completion(lab, typed, 20)[0] == longer, typed
        assert near_to(lab, typed) == [record], typed
    for typed in ("RNA-13:35-52", "tRNA-controls/RNA-13:35-52"):
        assert completion(lab, typed)[0] == [], typed
        assert near_to(lab, typed) == [f"{record}/region/35-52"], typed
    for typed in ("RNA-013", "rna-013", "tRNA-controls/RNA-013", "RNA-013:35-52"):
        assert near_to(lab, typed) == [], typed
    # several that differ only in zeros, the newest dataset's first
    other = add_records(lab, "RNA-0013")
    second = f"dataset/{other}/record/RNA-0013"
    assert near_to(lab, "RNA-13") == [second, record]
    assert near_to(lab, "RNA-00013") == [second, record]
    assert near_to(lab, "tRNA-controls/RNA-13") == [record]
    # one of them as it is written, and nothing else is offered
    assert near_to(lab, "RNA-0013") == []


def test_a_slip_is_offered_only_where_nothing_is_listed(lab: Lab) -> None:
    number = add_records(lab, "sample-1a", "Sample-001", "sampel-1", "sample-0001a")
    zeros, slip = (f"dataset/{number}/record/{n}" for n in ("Sample-001", "sampel-1"))
    assert records_of(completion(lab, "sample-1")[0]) == ["sample-1a"]
    assert near_to(lab, "sample-1") == [zeros]
    assert completion(lab, "sampe-1")[0] == []
    assert near_to(lab, "sampe-1") == [zeros, slip]
    # nothing stands in both
    assert near_to(lab, "sample-1a") == []
    assert completion(lab, "sample-1")[0][0] not in near_to(lab, "sample-1")


def test_near_is_empty_where_something_listed_is_what_was_typed(lab: Lab) -> None:
    name_it(lab, "dataset/1", "run-1")
    # for each name below there is another that would be offered, were the one that is
    # typed not there
    number = add_records(
        lab, "run-01", "scréen", "Dataset-01", "ABC-7", "abc-07", "x-1", "x-01", "r001"
    )
    for typed in (
        "run-1",  # a label
        "RUN-1",
        "screen",  # a name
        "Dataset-1",  # the number that Studio gives
        "Dataset-001",
        "abc-7",  # an ID but for its capitals
        f"Dataset-{number}/x-1",  # behind its dataset
        "r1:2-3",  # a stretch
    ):
        assert completion(lab, typed)[0] != [], typed
        assert near_to(lab, typed) == [], typed
    # not for a reference, nor for a mention that is not completed
    for q in ("@Figrue-1", lab.ref("dataset/1")):
        assert ask(lab.projects, lab, "resolve", q).json()["near"] == [], q


def test_the_record_of_an_unfinished_stretch_is_not_what_was_typed(lab: Lab) -> None:
    number = add_records(lab, "abcdef-7", "abcdef-007", "abxdef-7")
    first, zeros, slip = (
        f"dataset/{number}/record/{n}" for n in ("abcdef-7", "abcdef-007", "abxdef-7")
    )
    # what was typed may still have been meant for another, with slips too
    for typed in ("abcdef-7:2-", f"Dataset-{number}/abcdef-7:2-"):
        assert completion(lab, typed)[0] == [first], typed
        assert near_to(lab, typed) == [zeros, slip], typed


def test_the_dataset_before_a_slash_may_hold_the_slip(lab: Lab) -> None:
    number = add_records(lab, "RNA-013", "a/b-cde")
    add_records(lab, "RNA-013")
    name_it(lab, f"dataset/{number}", "tRNA-controls")
    record = f"dataset/{number}/record/RNA-013"
    for typed in (
        "tRNA-contorls/RNA-013",
        "tRNA-contorls/RNA-13",
        "tRNA-controls/RNA13",
    ):
        assert near_to(lab, typed) == [record], typed
    assert near_to(lab, f"Datset-{number}/RNA-13") == [record]
    assert near_to(lab, "tRNA-contorls/a/b-ced") == [f"dataset/{number}/record/a/b-cde"]
    assert near_to(lab, "tRNA-contorls/RNA-14") == []
    name_it(lab, f"dataset/{number}", "lab/plate-set")
    assert near_to(lab, "lab/palte-set/RNA-13") == [record]


def test_a_stretch_goes_along_where_the_record_has_its_positions(lab: Lab) -> None:
    number = add_records(lab, "RNA-013")
    name_it(lab, f"dataset/{number}", "tRNA-controls")
    record = f"dataset/{number}/record/RNA-013"
    for typed in ("RNA-13:2-3", "RNA-13:2..3", "tRNA-contorls/RNA-13:2-3"):
        assert near_to(lab, typed) == [f"{record}/region/2-3"], typed
    assert near_to(lab, "RNA-13:3") == [f"{record}/region/3-3"]
    assert near_to(lab, "RNA-13:2-30") == []  # it has four nucleotides
    assert near_to(lab, "RNA-013:2-30") == []
    for typed in ("RNA-13:", "RNA-13:2-", "RNA-13:3-2"):
        assert near_to(lab, typed) == [record], typed


def test_things_are_offered_by_their_names_and_numbers(lab: Lab) -> None:
    assert near_to(lab, "Dataset1") == ["dataset/1"]
    assert near_to(lab, "Datset-2") == ["dataset/2"]
    assert near_to(lab, "scren") == ["experiment/1"]
    assert near_to(lab, "scroes") == ["artifact/1"]
    assert near_to(lab, "Artifact1") == ["artifact/1"]
    assert near_to(lab, "Dataset-7") == []


def test_the_fewest_slips_come_first_and_at_most_five(lab: Lab) -> None:
    name_it(lab, "artifact/1", "Sample-1")
    name_it(lab, "dataset/1", "Sampels-1")
    older = add_records(lab, "Samplex-1", "samples-001")
    newer = add_records(lab, "Sample-01")
    assert near_to(lab, "Samples-1") == [
        f"dataset/{older}/record/samples-001",  # no slip
        "artifact/1",  # one: labels before record IDs, the newer thing first
        "dataset/1",
        f"dataset/{newer}/record/Sample-01",  # the newest dataset first
        f"dataset/{older}/record/Samplex-1",
    ]
    last = add_records(lab, "Sample-001")
    assert near_to(lab, "Samples-1")[3] == f"dataset/{last}/record/Sample-001"
    assert len(near_to(lab, "Samples-1")) == 5


def test_records_alike_in_slips_keep_the_order_of_their_dataset(lab: Lab) -> None:
    number = add_records(lab, "x-001", "x-0001", "x-01")
    assert near_to(lab, "x-1") == [
        f"dataset/{number}/record/{n}" for n in ("x-001", "x-0001", "x-01")
    ]


def test_slips_in_the_dataset_count_with_those_in_the_record(lab: Lab) -> None:
    older = add_records(lab, "reporter")
    name_it(lab, f"dataset/{older}", "tRNA-controls")
    newer = add_records(lab, "reporter")
    name_it(lab, f"dataset/{newer}", "tRNA-comtorlz")
    # one slip before two, though the newer dataset's records come first where they tie
    assert near_to(lab, "tRNA-contorls/reporter") == [
        f"dataset/{n}/record/reporter" for n in (older, newer)
    ]


def test_a_dataset_named_as_it_is_is_the_only_one_looked_in(lab: Lab) -> None:
    first = add_records(lab, "S-014", "batch-A/T-07", "S-13x")
    name_it(lab, f"dataset/{first}", "batch-A")
    second = add_records(lab, "S-13", "S-14", "batch-A/T-007")
    name_it(lab, f"dataset/{second}", "batch-B")
    there = f"dataset/{second}/record/S-13"
    # the S-13 of the other batch is not what was meant
    assert near_to(lab, "batch-A/S-13") == []
    assert near_to(lab, f"Dataset-{first}/S-13") == []
    assert near_to(lab, "batch-B/S13") == [there]
    assert near_to(lab, "batch-A/S14") == [f"dataset/{first}/record/S-014"]
    # an ID that holds the "/" itself, in the dataset that is named
    assert near_to(lab, "batch-A/T-7") == [f"dataset/{first}/record/batch-A/T-07"]
    # where the name has a slip, the dataset that is meant by it
    assert near_to(lab, "bacth-B/S-13") == [there]
    assert near_to(lab, "bacth-A/S-13") == []


def test_a_dataset_is_meant_by_its_name_too_where_it_has_a_label(lab: Lab) -> None:
    number = add_records(lab, "RNA-013")
    name_it(lab, f"dataset/{number}", "tRNA-controls")
    record = f"dataset/{number}/record/RNA-013"
    assert near_to(lab, "+addded.csv/RNA-13") == [record]
    assert near_to(lab, "+addded.csv") == [f"dataset/{number}"]


def test_a_dataset_with_a_slip_is_looked_for_before_three_slashes(lab: Lab) -> None:
    names = ["alpha", "alpha/betas", "alpha/betas/gamma", "alpha/betas/gamma/delta"]
    numbers = []
    for name in names:
        numbers.append(add_records(lab, "RNA-013"))
        name_it(lab, f"dataset/{numbers[-1]}", name)
    found = near_to(lab, "aplha/betas/gamma/delta/RNA-13")
    assert found == []  # behind the fourth "/"
    found = near_to(lab, "aplha/betas/gamma/RNA-13")
    assert found == [f"dataset/{numbers[2]}/record/RNA-013"]
    # a "/" before which no dataset is found counts for none of the three
    name_it(lab, f"dataset/{numbers[0]}", "p/q/r/s-set")
    found = near_to(lab, "p/q/r/s-ste/RNA-13")
    assert found == [f"dataset/{numbers[0]}/record/RNA-013"]


@pytest.mark.parametrize(
    ("stored", "typed"),
    [
        ("Clone 7 of plate B", "Clone-7-of-plate-B"),
        ("S1", "S-1"),
        ("S-1", "S1"),
        ("样本-007", "样本7"),
        ("RNA-013", "RNA_013"),
        ("RNA-013", "RNA 13"),
        ("my.sample name", "mysamplename"),
        ("plate B", "plateB"),
        ("abc - def", "abcdef"),
        ("at-least", "atleast"),
    ],
)
def test_separators_between_parts_cost_nothing(
    lab: Lab, stored: str, typed: str
) -> None:
    number = add_records(lab, stored, "zzzz-99")
    assert near_to(lab, typed) == [f"dataset/{number}/record/{stored}"]


def test_separators_are_offered_beside_other_matches(lab: Lab) -> None:
    number = add_records(lab, "S-1", "S10")
    assert records_of(completion(lab, "S1")[0]) == ["S10"]
    assert near_to(lab, "S1") == [f"dataset/{number}/record/S-1"]


def test_digits_of_other_scripts_are_digits(lab: Lab) -> None:
    number = add_records(lab, "plate-１３", "RNA-013", "x²-ctrl")
    plate, rna, x = (
        f"dataset/{number}/record/{n}" for n in ("plate-１３", "RNA-013", "x²-ctrl")
    )
    for typed in ("plate-１５", "plate-15", "plate-١٥"):
        assert near_to(lab, typed) == [], typed
    for typed in ("plate-13", "plate-١٣"):
        assert near_to(lab, typed) == [plate], typed
    for typed in ("RNA-０１３", "RNA-١٣", "ＲＮＡ-13"):
        assert near_to(lab, typed) == [rna], typed
    assert near_to(lab, "x2-ctrl") == [x]


def test_a_library_whose_numbers_repeat_is_narrowed_by_their_order(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    designs = [f"design_{n:05}_v1" for n in range(1, 301)]
    others = [f"{letter * 6}_00001_v1" for letter in "abcfhjklmopq"]
    number = add_records(lab, *designs, *others)
    # far fewer may be compared than hold a "1", or than hold two in this order
    monkeypatch.setattr(reads, "_MOST_COMPARED", 10)
    for typed in ("design_1_v1", "desgin_1_v1"):
        found = near_to(lab, typed)
        assert found == [f"dataset/{number}/record/design_00001_v1"], typed
    # each number whole: "12" is no "2"
    number = add_records(lab, "w_001_x_002", *(f"w_1_x_{n}2" for n in range(1, 30)))
    assert near_to(lab, "w_1_x_2") == [f"dataset/{number}/record/w_001_x_002"]


def test_an_accent_alone_names_nothing(lab: Lab) -> None:
    name_it(lab, "dataset/1", "\u0302")
    add_records(lab, "\u0303")
    assert near_to(lab, "\u0301") == []
    number = lab.value("SELECT MAX(id) FROM datasets")
    assert near_to(lab, f"Dataset-{number}/\u0301") == []


def test_an_id_far_longer_than_what_was_typed_is_not_compared(lab: Lab) -> None:
    long, longer = "RNA-" + "0" * 70 + "13", "RNA-" + "0" * 100 + "13"
    number = add_records(lab, long, longer)
    assert near_to(lab, "RNA-13") == [f"dataset/{number}/record/{long}"]


def test_labels_and_names_are_compared_with_their_capitals(lab: Lab) -> None:
    """Capitals tell what the parts are: the "B" of a plate is one, as in a record's ID."""
    number = add_records(lab, "RNA-013")
    name_it(lab, f"dataset/{number}", "PlateB")
    add_experiment(lab, "CloneB", "x")
    experiment = f"experiment/{lab.value('SELECT MAX(id) FROM experiments')}"
    for typed in ("platea", "platea/RNA-13", "clonea"):
        assert near_to(lab, typed) == [], typed
    assert near_to(lab, "PlaetB") == [f"dataset/{number}"]
    assert near_to(lab, "PlaetB/RNA-13") == [f"dataset/{number}/record/RNA-013"]
    assert near_to(lab, "CloenB") == [experiment]
    name_it(lab, f"dataset/{number}", "PolIII-ChIP")
    assert near_to(lab, "PolII-ChIP") == []


def test_a_long_name_is_compared_by_its_start_alone(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A name can be as long as a request, and to compare all of one can take seconds,
    while the clock is looked at only between two of them."""
    add_experiment(lab, "long" + "\u0301" * 3000, "x")
    compared: list[str] = []
    distance = near.distance

    def seen(typed: str, name: str) -> int | None:
        compared.append(name)
        return distance(typed, name)

    monkeypatch.setattr(near, "distance", seen)
    near_to(lab, "lnog")
    assert max(map(len, compared)) == reads._LONGEST_FOLDED


def test_one_name_in_two_datasets_is_offered_as_shared(lab: Lab) -> None:
    older, newer = add_records(lab, "RNA-013"), add_records(lab, "RNA-013")
    body = asked_to_complete(lab, "@RNA-13", "1&near=1").json()
    assert [each["shared"] for each in body["near"]] == [True, True]
    assert near_to(lab, "RNA-13") == [
        f"dataset/{n}/record/RNA-013" for n in (newer, older)
    ]


def test_a_selections_name_is_offered_to_the_person_alone(lab: Lab) -> None:
    name = new_ulid()
    selection: dict[str, object] = {
        "id": name,
        "source": {"uri": lab.ref("artifact/1")},
        "items": [],
        "shape": None,
        "summary": "three points",
    }
    lab.change(
        "INSERT INTO selections(id, selection, time) VALUES (?, ?, 'then')",
        name,
        json.dumps(selection),
    )
    lab.change(  # no operation labels a selection yet
        "INSERT INTO labels(resource, label, folded, rev) "
        "VALUES (?, 'Elsewhere', 'elsewhere', 1)",
        f"selection/{name}",
    )
    # beside the artifact of that name, which everyone sees
    assert near_to(lab, "Elsewhre") == [f"selection/{name}", "artifact/2"]
    for actor in (LOCAL, AGENT):
        assert near_to(lab, "Elsewhre", actor) == ["artifact/2"]
    # compared with its capitals, as a record's ID is
    lab.change("UPDATE labels SET label = 'PlateB', folded = 'plateb' WHERE rev = 1")
    assert near_to(lab, "platea") == []
    assert near_to(lab, "PlaetB") == [f"selection/{name}"]
    # typed whole, it is there for the person, and nothing else is offered
    number = add_records(lab, "chosén")
    lab.change("UPDATE labels SET label = 'Chosen', folded = 'chosen' WHERE rev = 1")
    assert near_to(lab, "chosen") == []
    assert near_to(lab, "chosen", AGENT) == [f"dataset/{number}/record/chosén"]


def test_beyond_its_bounds_near_is_left_empty(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    name_it(lab, "dataset/1", "Figure-1")
    add_records(lab, "RNA-013")
    number = add_records(lab, "RNA-013")
    records = lab.value("SELECT COUNT(*) FROM records")
    assert len(near_to(lab, "RNA-13")) == 2
    monkeypatch.setattr(reads, "_MOST_COMPARED", 1)
    assert near_to(lab, "RNA-13") == []
    monkeypatch.setattr(reads, "_MOST_COMPARED", 2)
    monkeypatch.setattr(reads, "_MOST_SEARCHED", records)
    assert len(near_to(lab, "RNA-13")) == 2
    monkeypatch.setattr(reads, "_MOST_SEARCHED", records - 1)
    assert near_to(lab, "RNA-13") == []
    # things are few, and are still offered
    assert near_to(lab, "Figrue-1") == ["dataset/1"]
    monkeypatch.setattr(reads, "_MOST_SEARCHED", records)
    lab.change("UPDATE records SET sequence = 'A' WHERE dataset_id = ?", number)
    assert len(near_to(lab, "RNA-13:2-3")) == 1
    monkeypatch.setattr(reads, "_MOST_TRIED", 1)  # the first one tried is too short
    assert near_to(lab, "RNA-13:2-3") == []


class Clock:
    """In place of the one that the time for looking is told by."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch) -> None:
        self.now = 0.0
        self.patch = monkeypatch
        monkeypatch.setattr(reads, "monotonic", lambda: self.now)

    def runs_out_at(self, name: str, call: int = 1) -> None:
        """Let the time run out as ``reads.name`` answers for the ``call``-th time."""
        original, calls = getattr(reads, name), [0]

        def late(*args: Any) -> Any:
            answer = original(*args)
            calls[0] += 1
            if calls[0] == call:
                self.now += 60
            return answer

        self.patch.setattr(reads, name, late)


@pytest.fixture
def two_readings(lab: Lab) -> tuple[list[str], str]:
    """What is offered for "bacth-B/RNA-13", in its order: a label, a record of a
    dataset whose name has a slip, found by the second look, and a record whose ID is all
    of that, found by the first."""
    number = add_records(lab, "RNA-013", "batch-B/RNA-013")
    name_it(lab, f"dataset/{number}", "batch-B")
    name_it(lab, "dataset/1", "batch-B/RNA-0013")
    found = [f"dataset/{number}/record/{n}" for n in ("RNA-013", "batch-B/RNA-013")]
    return found, "bacth-B/RNA-13"


def test_no_record_is_asked_for_past_its_time(lab: Lab) -> None:
    number = add_records(lab, "RNA-013")
    with lab.project.store.read() as db:
        view = reads.View(db, *head(db), lab.uuid, lab.project.folder, PERSON)
        # too short a statement for SQLite to ask the time in
        with pytest.raises(reads._GivenUp):
            reads._near_records(view, "zzz-9", [number], monotonic() - 1)


@pytest.mark.parametrize("steps", [1, 10**9], ids=["in SQLite", "in Python"])
@pytest.mark.parametrize("reading", [1, 2])
def test_past_its_time_no_record_is_offered_and_things_still_are(
    lab: Lab,
    two_readings: tuple[list[str], str],
    monkeypatch: pytest.MonkeyPatch,
    steps: int,
    reading: int,
) -> None:
    records, typed = two_readings
    assert near_to(lab, typed) == ["dataset/1", *records]
    monkeypatch.setattr(reads, "_NEAR_STEPS", steps)
    Clock(monkeypatch).runs_out_at("_narrowed", reading)
    # not those that were found before it ran out either
    assert near_to(lab, typed) == ["dataset/1"]
    # a statement that was stopped for its time is no fault of the project's database
    name_it(lab, "dataset/2", "still-written")


def test_where_a_later_reading_is_too_large_no_record_is_offered(
    lab: Lab,
    two_readings: tuple[list[str], str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    add_records(lab, "RNA-0013")
    name_it(lab, f"dataset/{lab.value('SELECT MAX(id) FROM datasets')}", "batch-B.")
    monkeypatch.setattr(reads, "_MOST_COMPARED", 1)
    assert near_to(lab, two_readings[1]) == ["dataset/1"]


def test_the_mention_is_compared_as_it_was_typed_with_its_capitals(lab: Lab) -> None:
    number = add_records(lab, "proteome", "reporter")
    name_it(lab, f"dataset/{number}", "lipidome")
    record = f"dataset/{number}/record/"
    # a slip where the last letter is small, and another part where it is a capital
    assert near_to(lab, "proteomex") == [record + "proteome"]
    assert near_to(lab, "proteomeX") == []
    assert near_to(lab, "lipidomex") == [f"dataset/{number}"]
    assert near_to(lab, "lipidomeX") == []
    assert near_to(lab, "lipidomex/reporte") == [record + "reporter"]
    assert near_to(lab, "lipidomeX/reporte") == []


def test_past_its_time_no_further_slash_is_tried(
    lab: Lab, two_readings: tuple[list[str], str], monkeypatch: pytest.MonkeyPatch
) -> None:
    clock = Clock(monkeypatch)
    heads: list[str] = []
    compare = near.distance

    def late(typed: str, name: str) -> int | None:
        if typed in ("bacth-B", "bacth-B/x"):
            heads.append(typed)
            clock.now += 60
        return compare(typed, name)

    monkeypatch.setattr(near, "distance", late)
    near_to(lab, "bacth-B/x/RNA-13")
    assert set(heads) == {"bacth-B"}


def test_past_its_time_while_the_things_are_compared_nothing_is_offered(
    lab: Lab, two_readings: tuple[list[str], str], monkeypatch: pytest.MonkeyPatch
) -> None:
    Clock(monkeypatch).runs_out_at("_as_typed")
    assert near_to(lab, two_readings[1]) == []


def test_sqlite_itself_stops_a_statement_past_its_time(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    number = add_records(lab, "RNA-013")
    monkeypatch.setattr(reads, "_NEAR_STEPS", 1)
    Clock(monkeypatch).runs_out_at("_narrowed")
    with lab.project.store.read() as db:
        view = reads.View(db, *head(db), lab.uuid, lab.project.folder, PERSON)
        # no record passes, so only the statement can tell that its time is past
        with pytest.raises(reads._GivenUp):
            reads._near_records(view, "zzz-9", [number], 1.0)
        # and what follows on the connection is not stopped
        assert db.execute("SELECT COUNT(*) FROM records").fetchone()[0] > 0


def test_another_fault_of_sqlite_is_not_taken_for_its_time(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    add_records(lab, "RNA-013")
    monkeypatch.setattr(reads, "_narrowed", lambda typed: ("no_such_column", {}))
    reply = asked_to_complete(lab, "@RNA-13", "20&near=1")
    assert reply.status_code == 503, reply.text


def test_a_mention_of_more_than_100_characters_is_not_looked_for(lab: Lab) -> None:
    number = add_records(lab, "g" * 101, "h" * 100)
    assert near_to(lab, "h" * 99 + "i") == [f"dataset/{number}/record/{'h' * 100}"]
    assert near_to(lab, "g" * 100 + "i") == []


def test_a_nul_and_an_empty_id_are_never_offered(lab: Lab) -> None:
    lab.change("UPDATE records SET id = '' WHERE id = 'r1'")
    lab.change("UPDATE records SET id = 'abcd' || char(0) WHERE id = 'r2'")
    assert near_to(lab, "abcd") == []
    assert near_to(lab, "abcd\0") == []
