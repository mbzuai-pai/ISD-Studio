"""The person's selection, marks, dismissing them and frozen selections (ADR 0003,
section 5; ADR 0012, points 6 and 7)."""

import json
import shutil
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from test_workspace_commands import count, no_hazard
from test_workspace_gate import Settings
from test_workspace_view_tabs import (
    LOCAL,
    ONE,
    PERSON,
    TWO,
    Lab,
    done,
    refused,
)

from isd_studio.changes_api import Reader
from isd_studio.reads_api import reads_router
from isd_studio.workspace.commands import Commands, Reply
from isd_studio.workspace.gate import policy_gate
from isd_studio.workspace.ids import new_ulid
from isd_studio.workspace.pointing import (
    CHAIN_CAP,
    ITEMS_CAP,
    RANGES_CAP,
    SUMMARY_CAP,
)
from isd_studio.workspace.projects import Projects
from isd_studio.workspace.view import view_operations
from isd_studio.workspace.visibility import visible, workspace_state
from isd_workspace_protocol.commands import Command, Target
from isd_workspace_protocol.reads import (
    ListedSelection,
    Listing,
    MarkInfo,
    Resolution,
    Resource,
    SelectionInfo,
)
from isd_workspace_protocol.state import Actor, WorkspaceState


@pytest.fixture
def projects(tmp_path: Path) -> Iterator[Projects]:
    service = Projects(tmp_path / "data", port=4100, detector=no_hazard)
    yield service
    service.close()


@pytest.fixture
def lab(projects: Projects) -> Lab:
    return Lab(projects)


def point(lab: Lab, actor: Actor, op: str, source: str = "d", **args: Any) -> Reply:
    """``workspace.<op>`` on the source, with ``items`` given by record name."""
    if "items" in args:
        args["items"] = [{"uri": lab.uri(name)} for name in args["items"]]
    return lab.send(actor, f"workspace.{op}", lab.uri(source), args=args)


def select(lab: Lab, actor: Actor, *names: str, **more: Any) -> Reply:
    more.setdefault("summary", "some records")
    return point(lab, actor, "select", items=list(names), **more)


def dismiss(lab: Lab, actor: Actor, mark: str, **args: Any) -> Reply:
    return lab.send(actor, "workspace.dismiss", mark, args=args)


def made(reply: Reply) -> str:
    done(reply)
    (ref,) = reply.result.refs
    return ref.uri


def state(lab: Lab) -> WorkspaceState:
    now = lab.project.store.snapshot()
    return workspace_state(now.lineage, now.rev, now.state_rev, now.state)


def names(uris: list[Any]) -> list[str]:
    return [ref.uri.split("/record/")[1] for ref in uris]


def marked(lab: Lab) -> list[tuple[str, list[str]]]:
    """The standing marks: whose, and the records."""
    return [
        (mark.actor.session or mark.actor.kind, names(mark.items))
        for mark in state(lab).marks
    ]


def rows(lab: Lab, sql: str) -> list[tuple[Any, ...]]:
    with lab.project.store.read() as db:
        return [tuple(row) for row in db.execute(sql)]


def kept(lab: Lab) -> int:
    return int(rows(lab, "SELECT COUNT(*) FROM commands")[0][0])


# The person's selection -------------------------------------------------------------


def test_the_persons_select_is_their_selection_and_no_row_keeps_it(lab: Lab) -> None:
    before, counter, commands = count(lab.project), lab.counter, kept(lab)
    reply = select(lab, PERSON, "r1", "r2/region/1-3", summary="2 records")
    assert made(reply) == f"isd://{lab.project.uuid}/selection/current"
    assert reply.result.effect == "selected"
    selection = state(lab).selection
    assert selection is not None and selection.id == "current"
    assert selection.source.uri.startswith(lab.uri("d") + "?v=sha256:")
    assert names(selection.items) == ["r1", "r2/region/1-3"]
    assert (selection.shape, selection.summary) == (None, "2 records")
    assert (lab.counter, kept(lab), count(lab.project)) == (
        counter + 1,
        commands,
        before,
    )
    done(select(lab, PERSON, "r1", "r2/region/1-3", summary="2 records"))
    assert lab.counter == counter + 1  # nothing changed


@pytest.mark.parametrize("args", [{}, {"items": []}, {"items": [], "summary": "x"}])
def test_selecting_nothing_clears_the_selection(lab: Lab, args: dict[str, Any]) -> None:
    done(select(lab, PERSON, "r1"))
    reply = point(lab, PERSON, "select", **args)
    assert (done(reply), reply.result.refs) == ("selected", [])
    assert state(lab).selection is None


def test_a_selection_may_be_a_shape(lab: Lab) -> None:
    shape = {"type": "range", "axes": ["row"], "coords": [[1, 40_000], [50_000, 7]]}
    done(point(lab, PERSON, "select", shape=shape, summary="rows 1 to 40,000"))
    selection = state(lab).selection
    assert selection is not None and selection.items == []
    assert selection.shape is not None
    assert selection.shape.model_dump(mode="json") == shape


def test_what_a_selection_takes_at_most(lab: Lab) -> None:
    ranges = {"type": "range", "axes": ["row"], "coords": [[1, 2]] * RANGES_CAP}
    done(
        point(
            lab,
            PERSON,
            "select",
            items=["r1"] * ITEMS_CAP,
            shape=ranges,
            summary="s" * SUMMARY_CAP,
        )
    )
    for reply in (
        select(lab, PERSON, *["r1"] * (ITEMS_CAP + 1)),
        point(
            lab,
            PERSON,
            "select",
            shape={**ranges, "coords": [[1, 2]] * (RANGES_CAP + 1)},
            summary="too many",
        ),
    ):
        code, message = refused(reply)
        assert code == "invalid"
        assert str(ITEMS_CAP) in message and str(RANGES_CAP) in message


@pytest.mark.parametrize(
    "summary",
    [
        "",
        "s" * (SUMMARY_CAP + 1),
        "two\nlines",
        " led",
        "trailed ",
        "zero\u200bwidth",
        "right\u202eto left",
        "a\x00b",
        "lone \ud800",
    ],
)
def test_a_summary_is_one_line_that_can_be_seen(lab: Lab, summary: str) -> None:
    for actor in (PERSON, ONE):
        code, _ = refused(select(lab, actor, "r1", summary=summary))
        assert code == "invalid", actor
    assert (state(lab).selection, state(lab).marks) == (None, [])


@pytest.mark.parametrize(
    "shape",
    [
        {"type": "circle", "axes": ["row"], "coords": [1]},
        {"type": "range", "axes": [], "coords": [1]},
        {"type": "range", "axes": ["row"] * 5, "coords": [1]},
        {"type": "range", "axes": ["row"], "coords": []},
        {"type": "range", "axes": ["row"], "coords": [[]]},
        {"type": "range", "axes": ["row"], "coords": [[1, 2, 3, 4, 5]]},
        {"type": "range", "axes": ["row"], "coords": [True]},
        {"type": "range", "axes": ["row"], "coords": ["1"]},
        {"type": "range", "axes": ["row"], "coords": [2**53 + 1]},
        {"type": "range", "axes": ["row"], "coords": [float("nan")]},
        {"type": "range", "axes": ["row"], "coords": [[0, float("inf")]]},
        {"type": "range", "axes": ["row"], "coords": [[1, 2]], "more": 1},
    ],
)
def test_what_is_no_shape(lab: Lab, shape: dict[str, Any]) -> None:
    reply = point(lab, PERSON, "select", shape=shape, summary="s")
    assert refused(reply)[0] == "invalid"
    assert state(lab).selection is None


def test_what_a_selection_names_is_looked_for(lab: Lab) -> None:
    counter = lab.counter
    other = f"isd://{'0' * 8}-0000-4000-8000-{'0' * 12}/dataset/1/record/r1"
    for reply, code in [
        (select(lab, PERSON, "r1", "r99"), "not_found"),
        (select(lab, PERSON, "r99/region/1-3"), "not_found"),
        (select(lab, PERSON, "r1", source="r99"), "not_found"),
        (
            lab.send(
                PERSON,
                "workspace.select",
                lab.uri("d"),
                args={"items": [{"uri": other}], "summary": "s"},
            ),
            "not_found",
        ),
        (lab.send(PERSON, "workspace.select", args={}), "invalid"),
        (
            lab.send(PERSON, "workspace.select", lab.uri("d"), lab.uri("r1")),
            "invalid",
        ),
    ]:
        assert refused(reply)[0] == code
    assert (lab.counter, state(lab).selection) == (counter, None)
    done(select(lab, PERSON, "r1/region/900-999"))  # parts are not looked into


# Marks ------------------------------------------------------------------------------


@pytest.mark.parametrize("actor", [ONE, LOCAL])
def test_a_select_by_anyone_else_is_a_mark(lab: Lab, actor: Actor) -> None:
    done(select(lab, PERSON, "r5"))
    selection, counter, commands = state(lab).selection, lab.counter, kept(lab)
    reply = select(lab, actor, "r1", "r2", summary="outliers")
    uri = made(reply)
    assert reply.result.effect == "marked"
    (mark,) = state(lab).marks
    assert uri == f"isd://{lab.project.uuid}/mark/{mark.id}"
    assert mark.source.uri.startswith(lab.uri("d") + "?v=sha256:")
    assert (names(mark.items), mark.summary, mark.actor) == (
        ["r1", "r2"],
        "outliers",
        actor,
    )
    assert state(lab).selection == selection  # the person's stands
    assert (lab.counter, kept(lab)) == (counter + 1, commands + 1)
    for sees in (True, False):  # marks are not the view
        assert visible(state(lab), TWO, sees).marks == [mark]


def test_a_mark_is_kept_like_any_command(lab: Lab) -> None:
    sent = Command(
        protocol=1,
        id=new_ulid(),
        op="workspace.select",
        targets=[Target(uri=lab.uri("d"))],
        args={"items": [{"uri": lab.uri("r1")}], "summary": "one"},
    )
    first = lab.commands.execute(lab.project, sent, ONE, can_wait=False)
    done(first)
    # another run of the service: nothing is in memory
    operations = view_operations(lab.sighted.__contains__, lab.has_ended)
    lab.commands = Commands(policy_gate(Settings(lab.project.uuid)), {}, operations)
    again = lab.commands.execute(lab.project, sent, ONE, can_wait=False)
    assert again.result == first.result.model_copy(update={"replayed": True})
    assert len(state(lab).marks) == 1
    assert lab.commands.status(lab.project, sent.id, TWO) is None


def test_a_refused_mark_is_kept_too(lab: Lab) -> None:
    before = kept(lab)
    reply = select(lab, ONE)
    assert refused(reply)[0] == "invalid"
    assert kept(lab) == before + 1
    status = lab.commands.status(lab.project, reply.result.command, ONE)
    assert status is not None and status.result.status == "rejected"


def test_a_mark_lists_items_and_has_no_shape(lab: Lab) -> None:
    shape = {"type": "range", "axes": ["row"], "coords": [[1, 2]]}
    for reply in (
        point(lab, ONE, "select", summary="s"),
        point(lab, ONE, "select", shape=shape, summary="s"),
        point(lab, ONE, "select", items=["r1"], shape=shape, summary="s"),
    ):
        assert refused(reply)[0] == "invalid"
    assert state(lab).marks == []


def test_one_mark_stands_for_a_resource_and_sender(lab: Lab) -> None:
    first = made(select(lab, ONE, "r1"))
    done(select(lab, TWO, "r2"))
    done(select(lab, LOCAL, "r3"))
    done(point(lab, ONE, "select", "r4", items=["r4"], summary="on a record"))
    assert [whose for whose, _ in marked(lab)] == ["s1", "s2", "local", "s1"]
    second = made(select(lab, ONE, "r5"))  # on the dataset again
    assert marked(lab) == [
        ("s2", ["r2"]),
        ("local", ["r3"]),
        ("s1", ["r4"]),
        ("s1", ["r5"]),
    ]
    done(point(lab, ONE, "select", "r4/region/1-2", items=["r6"], summary="a part"))
    assert marked(lab)[-2:] == [("s1", ["r5"]), ("s1", ["r6"])]
    replaced = rows(lab, "SELECT id FROM marks WHERE replaced = 1 ORDER BY id")
    assert (first.rsplit("/", 1)[1],) in replaced
    assert (second.rsplit("/", 1)[1],) not in replaced
    assert len(replaced) == 2


def test_the_standing_marks_of_one_sender_are_bounded(lab: Lab) -> None:
    done(select(lab, ONE, *["r1"] * (ITEMS_CAP - 1)))
    done(point(lab, ONE, "select", "r2", items=["r2"], summary="the last"))
    code, message = refused(
        point(lab, ONE, "select", "r3", items=["r3"], summary="one more")
    )
    assert code == "conflict" and str(ITEMS_CAP) in message
    assert "Replace" in message and "hide" in message  # what makes room
    done(select(lab, TWO, "r3"))  # another's own limit
    # what a new mark replaces is free again
    done(select(lab, ONE, *["r1"] * (ITEMS_CAP - 1)))
    done(select(lab, ONE, "r1"))
    done(point(lab, ONE, "select", "r3", items=["r3"], summary="fits now"))


def test_a_copy_of_the_folder_takes_its_marks_and_selections_along(
    projects: Projects, lab: Lab, tmp_path: Path
) -> None:
    done(select(lab, PERSON, "r1"))
    mark = made(select(lab, ONE, "r2"))
    done(point(lab, PERSON, "freeze", items=["r3"], summary="kept"))
    original = lab.project
    projects.close()
    shutil.copytree(original.folder, tmp_path / "a copy")
    lab.project = projects.open(tmp_path / "a copy")
    ((frozen,),) = rows(lab, "SELECT selection FROM selections")
    ((stored,),) = rows(lab, "SELECT mark FROM marks")
    for text in (frozen, stored, json.dumps(lab.project.store.snapshot().state)):
        assert lab.project.uuid in text and original.uuid not in text
    done(select(lab, ONE, "r4"))  # on the same resource, so in place of the mark
    assert marked(lab) == [("s1", ["r4"])]
    assert rows(lab, "SELECT replaced FROM marks ORDER BY number") == [(1,), (0,)]
    done(dismiss(lab, PERSON, mark.replace(original.uuid, lab.project.uuid)))


# Dismissing -------------------------------------------------------------------------


def test_the_person_hides_a_mark_and_shows_it_again(lab: Lab) -> None:
    mark = made(select(lab, ONE, "r1"))
    done(select(lab, TWO, "r2"))
    commands, counter = kept(lab), lab.counter
    reply = dismiss(lab, PERSON, mark)
    assert (done(reply), reply.result.refs[0].uri) == ("set", mark)
    assert marked(lab) == [("s2", ["r2"])]
    assert (kept(lab), lab.counter) == (commands, counter + 1)
    done(dismiss(lab, PERSON, mark))
    assert lab.counter == counter + 1  # nothing changed
    done(dismiss(lab, PERSON, mark, dismissed=False))
    assert marked(lab) == [("s2", ["r2"]), ("s1", ["r1"])]


def test_a_mark_shown_again_takes_the_place_of_what_came_after(lab: Lab) -> None:
    first = made(select(lab, ONE, "r1"))
    done(dismiss(lab, PERSON, first))
    second = made(select(lab, ONE, "r2"))
    done(dismiss(lab, PERSON, first, dismissed=False))
    assert marked(lab) == [("s1", ["r1"])]
    ids = {uri.rsplit("/", 1)[1]: name for name, uri in [("a", first), ("b", second)]}
    flags = rows(lab, "SELECT id, dismissed, replaced FROM marks")
    assert {ids[mark]: (gone, over) for mark, gone, over in flags} == {
        "a": (0, 0),
        "b": (0, 1),
    }


def test_a_dismissed_mark_frees_its_items(lab: Lab) -> None:
    mark = made(select(lab, ONE, *["r1"] * ITEMS_CAP))
    on_record = {"items": ["r2"], "summary": "s"}
    assert refused(point(lab, ONE, "select", "r2", **dict(on_record)))[0] == "conflict"
    done(dismiss(lab, PERSON, mark))
    done(point(lab, ONE, "select", "r2", **dict(on_record)))


def test_what_can_not_be_dismissed(lab: Lab) -> None:
    done(select(lab, ONE, "r1"))
    nothing = f"isd://{lab.project.uuid}/mark/{new_ulid()}"
    for reply, code in [
        (dismiss(lab, PERSON, nothing), "not_found"),
        (dismiss(lab, PERSON, lab.uri("r1")), "invalid"),
        (dismiss(lab, PERSON, nothing, dismissed="no"), "invalid"),
        (lab.send(PERSON, "workspace.dismiss"), "invalid"),
    ]:
        assert refused(reply)[0] == code


# Freezing ---------------------------------------------------------------------------


def test_freeze_keeps_what_the_person_selected(lab: Lab) -> None:
    done(select(lab, PERSON, "r1"))
    before, counter, commands = state(lab), lab.counter, kept(lab)
    reply = point(lab, PERSON, "freeze", items=["r2", "r3"], summary="two")
    uri = made(reply)
    assert reply.result.effect == "frozen"
    ((name, text),) = rows(lab, "SELECT id, selection FROM selections")
    assert uri == f"isd://{lab.project.uuid}/selection/{name}"
    selection = json.loads(text)
    assert selection["id"] == name and selection["summary"] == "two"
    assert selection["source"]["uri"].startswith(lab.uri("d") + "?v=sha256:")
    assert [item["uri"] for item in selection["items"]] == [
        lab.uri("r2"),
        lab.uri("r3"),
    ]
    assert (state(lab), lab.counter, kept(lab)) == (before, counter, commands + 1)


def test_what_freeze_does_not_take(lab: Lab) -> None:
    for reply in (
        point(lab, PERSON, "freeze", summary="s"),
        point(lab, PERSON, "freeze", items=["r1"]),
    ):
        assert refused(reply)[0] == "invalid"
    assert rows(lab, "SELECT * FROM selections") == []


def test_dismiss_and_freeze_are_the_persons(lab: Lab) -> None:
    """ADR 0006, section 4: no preset holds a view operation back, and these two are the
    person's alone."""
    settings = Settings(lab.project.uuid, preset="full")
    operations = view_operations(lab.sighted.__contains__, lab.has_ended)
    lab.commands = Commands(policy_gate(settings), {}, operations)
    mark = made(select(lab, ONE, "r1"))
    for actor in (ONE, LOCAL):
        assert refused(dismiss(lab, actor, mark))[0] == "denied"
        reply = point(lab, actor, "freeze", items=["r1"], summary="s")
        assert refused(reply)[0] == "denied"
    assert rows(lab, "SELECT * FROM selections") == []
    settings.preset = "read-only"
    for actor in (PERSON, LOCAL, ONE):
        done(select(lab, actor, "r2"))
    done(dismiss(lab, PERSON, mark, dismissed=False))
    done(point(lab, PERSON, "freeze", items=["r1"], summary="s"))


# Reading ----------------------------------------------------------------------------


class Asks:
    """The three read routes, as one reader."""

    def __init__(self, lab: Lab, actor: Actor, sees: bool = False) -> None:
        app = FastAPI()
        reader = Reader(actor, lambda: sees)
        app.include_router(reads_router(lab.projects, lambda: reader))
        self.client = TestClient(app)
        self.root = f"/workspace/projects/{lab.project.project_id}"

    def state(self, uri: str) -> str:
        reply = self.client.get(f"{self.root}/resolve", params={"q": uri})
        (match,) = Resolution.model_validate(reply.json()).matches
        return match.state

    def get(self, uri: str) -> Resource | None:
        reply = self.client.get(f"{self.root}/resource", params={"ref": uri})
        if reply.status_code == 404:
            return None
        return Resource.model_validate(reply.json())

    def selections(self, **page: int) -> Listing:
        params: dict[str, str | int] = {"kind": "selection", **page}
        reply = self.client.get(f"{self.root}/resources", params=params)
        return Listing.model_validate(reply.json())


def test_a_mark_reads_for_everyone_whether_it_stands_or_not(lab: Lab) -> None:
    mark = made(select(lab, ONE, "r1/region/1-3", summary="a stem"))
    for actor in (PERSON, LOCAL, ONE, TWO):
        asks = Asks(lab, actor)
        assert asks.state(mark) == "current"
        found = asks.get(mark)
        assert found is not None and found.label is None and found.marks == []
        assert (found.ref.uri, found.ref.label) == (mark, "a stem")
        assert isinstance(found.info, MarkInfo)
        assert names(found.info.items) == ["r1/region/1-3"]
        assert (found.info.actor, found.info.dismissed, found.info.replaced) == (
            ONE,
            False,
            False,
        )
    done(dismiss(lab, PERSON, mark))
    found = Asks(lab, TWO).get(mark)
    assert found is not None and isinstance(found.info, MarkInfo)
    assert (found.info.dismissed, found.info.replaced) == (True, False)
    done(select(lab, ONE, "r2"))
    found = Asks(lab, TWO).get(mark)
    assert found is not None and isinstance(found.info, MarkInfo)
    assert (found.info.dismissed, found.info.replaced) == (True, True)


def test_a_resource_is_given_with_the_marks_on_it(lab: Lab) -> None:
    def on(source: str) -> list[tuple[str, str, bool]]:
        found = Asks(lab, TWO).get(lab.uri(source))
        assert found is not None
        return [
            (mark.actor.session or mark.actor.kind, mark.summary, mark.dismissed)
            for mark in found.marks
        ]

    first = made(select(lab, ONE, "r1", summary="first"))
    done(select(lab, TWO, "r2", summary="second"))
    done(point(lab, LOCAL, "select", "r3", items=["r3"], summary="on a record"))
    assert on("d") == [("s1", "first", False), ("s2", "second", False)]
    assert on("r3") == on("r3/region/1-2") == [("local", "on a record", False)]
    assert on("r4") == []
    done(dismiss(lab, PERSON, first))  # hidden, and still listed, to be shown again
    assert on("d") == [("s1", "first", True), ("s2", "second", False)]
    done(select(lab, ONE, "r4", summary="third"))  # in place of the hidden one
    assert on("d") == [("s2", "second", False), ("s1", "third", False)]
    done(dismiss(lab, PERSON, first, dismissed=False))
    assert on("d") == [("s1", "first", False), ("s2", "second", False)]


def test_showing_again_does_not_pass_the_bound(lab: Lab) -> None:
    mark = made(select(lab, ONE, *["r1"] * ITEMS_CAP))
    done(dismiss(lab, PERSON, mark))
    done(point(lab, ONE, "select", "r2", items=["r2"], summary="s"))
    code, message = refused(dismiss(lab, PERSON, mark, dismissed=False))
    assert code == "conflict" and str(ITEMS_CAP) in message
    assert [whose for whose, _ in marked(lab)] == ["s1"]


def test_show_again_leaves_a_mark_that_was_not_hidden(lab: Lab) -> None:
    first = made(select(lab, ONE, "r1"))
    done(select(lab, ONE, "r2"))
    counter = lab.counter
    done(dismiss(lab, PERSON, first, dismissed=False))  # replaced, not hidden
    assert (marked(lab), lab.counter) == ([("s1", ["r2"])], counter)


def test_a_frozen_selection_reads_for_the_person_alone(lab: Lab) -> None:
    shape = {"type": "rect", "axes": ["x", "y"], "coords": [0, 1.5, 2, 3]}
    frozen = made(
        point(lab, PERSON, "freeze", items=["r1"], shape=shape, summary="kept")
    )
    person = Asks(lab, PERSON)
    assert person.state(frozen) == "current"
    found = person.get(frozen)
    assert found is not None and isinstance(found.info, SelectionInfo)
    assert names(found.info.items) == ["r1"] and found.marks == []
    assert found.info.shape is not None
    assert found.info.shape.model_dump(mode="json") == shape
    for actor in (LOCAL, ONE):
        asks = Asks(lab, actor, sees=True)
        assert (asks.state(frozen), asks.get(frozen)) == ("unresolved", None)
        assert asks.selections().model_dump()["items"] == []
        assert (asks.selections().total, asks.selections().next) == (0, None)


def test_the_persons_frozen_selections_are_listed(lab: Lab) -> None:
    uris = [
        made(point(lab, PERSON, "freeze", items=["r1"], summary=f"number {n}"))
        for n in range(3)
    ]
    person = Asks(lab, PERSON)
    first = person.selections(limit=2)
    rest = person.selections(limit=2, after=first.next or 0)
    assert (first.total, rest.total, rest.next) == (3, 3, None)
    listed = [*first.items, *rest.items]
    assert [item.ref.uri for item in listed] == uris
    one = listed[0]
    assert isinstance(one, ListedSelection)
    assert (one.summary, one.ref.label) == ("number 0", "number 0")
    assert one.source.uri.startswith(lab.uri("d") + "?v=sha256:")


def test_the_current_selection_reads_as_the_view_does(lab: Lab) -> None:
    current = f"isd://{lab.project.uuid}/selection/current"
    assert Asks(lab, PERSON).state(current) == "unresolved"  # nothing is selected
    done(select(lab, PERSON, "r1", summary="now"))
    for asks in (Asks(lab, PERSON), Asks(lab, LOCAL), Asks(lab, ONE, sees=True)):
        assert asks.state(current) == "current"
        found = asks.get(current)
        assert found is not None and isinstance(found.info, SelectionInfo)
        assert found.info.summary == "now"
    without = Asks(lab, ONE)
    assert (without.state(current), without.get(current)) == ("unresolved", None)


def test_no_view_operation_takes_a_mark_or_a_selection(lab: Lab) -> None:
    mark = made(select(lab, ONE, "r1"))
    frozen = made(point(lab, PERSON, "freeze", items=["r1"], summary="s"))
    for uri in (mark, frozen):
        items = {"items": [{"uri": uri}], "summary": "s"}
        for reply in (
            lab.send(PERSON, "workspace.open", uri),
            lab.send(PERSON, "workspace.highlight", uri),
            lab.send(PERSON, "workspace.select", uri, args={"summary": "s"} | items),
            lab.send(PERSON, "workspace.select", lab.uri("d"), args=items),
        ):
            assert refused(reply)[0] == "not_found"


@pytest.mark.parametrize("actor", [PERSON, ONE])
def test_the_name_of_a_chain_in_an_item_is_short(lab: Lab, actor: Actor) -> None:
    """Every reader is sent the items, and nothing looks a chain up."""

    def of_chain(length: int) -> str:
        uri = f"isd://{lab.project.uuid}/artifact/1/residue/{'A' * length}:1-2"
        args = {"items": [{"uri": uri}], "summary": "s"}
        return refused(lab.send(actor, "workspace.select", lab.uri("d"), args=args))[0]

    assert of_chain(CHAIN_CAP + 1) == "invalid"
    assert of_chain(CHAIN_CAP) == "not_found"  # there is no such artifact here
    assert state(lab).marks == [] and state(lab).selection is None
