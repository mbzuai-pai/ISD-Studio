"""Opening and closing tabs (ADR 0003, section 5; ADR 0012)."""

import errno
import logging
import random
import shutil
import sqlite3
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from test_workspace_commands import Gate, count, no_hazard
from test_workspace_gate import Settings

from isd_studio import changes_api
from isd_studio.workspace.commands import Commands, Reply
from isd_studio.workspace.content import Content
from isd_studio.workspace.gate import policy_gate
from isd_studio.workspace.ids import new_ulid
from isd_studio.workspace.projects import Project, ProjectError, Projects
from isd_studio.workspace.view import VIEWERS, view_operations
from isd_studio.workspace.visibility import visible, workspace_state
from isd_workspace_protocol.commands import Command, Target
from isd_workspace_protocol.state import Actor

PERSON = Actor(kind="person")
LOCAL = Actor(kind="local")
ONE = Actor(kind="agent", session="s1")
TWO = Actor(kind="agent", session="s2")
GONE = Actor(kind="agent", session="s3")


class Lab:
    """A project with a dataset of 20 records, and the commands that set its view."""

    def __init__(self, projects: Projects, name: str = "Lab") -> None:
        content = Content(projects)
        number = content.create_project(name, actor=LOCAL)["id"]
        assert isinstance(number, int)
        rows = "".join(f"r{n},ACGU\n" for n in range(1, 21))
        content.import_dataset(
            number, filename="a.csv", text="id,sequence\n" + rows, actor=LOCAL
        )
        self.project: Project = projects.get(number)
        self.projects = projects
        self.sighted: set[str] = set()
        self.ended: set[str] = set()
        operations = view_operations(self.sighted.__contains__, self.has_ended)
        self.commands = Commands(Gate(), {}, operations)

    def has_ended(self, project: str, session: str) -> bool:
        """A session has ended in the project it is asked about, not in every one."""
        return project == self.project.uuid and session in self.ended

    def uri(self, name: str) -> str:
        """``d`` is the dataset, ``r7`` its seventh record."""
        path = "dataset/1" if name == "d" else f"dataset/1/record/{name}"
        return f"isd://{self.project.uuid}/{path}"

    def send(
        self, actor: Actor, op: str, *targets: str, args: dict[str, Any] | None = None
    ) -> Reply:
        sent = Command(
            protocol=1,
            id=new_ulid(),
            op=op,
            targets=[Target(uri=uri) for uri in targets],
            args=args or {},
        )
        return self.commands.execute(self.project, sent, actor, can_wait=False)

    def open(self, actor: Actor, name: str, viewer: str | None = None) -> Reply:
        args = {} if viewer is None else {"viewer": viewer}
        return self.send(actor, "workspace.open", self.uri(name), args=args)

    def close(self, actor: Actor, name: str) -> Reply:
        return self.send(actor, "workspace.close", self.uri(name))

    def sent(self, actor: Actor) -> list[tuple[str, str, str, bool | None]]:
        """The tabs that ``actor`` is sent: what of, the viewer, whose and whether
        looked at."""
        now = self.project.store.snapshot()
        whole = workspace_state(now.lineage, now.rev, now.state_rev, now.state)
        sees = actor.kind != "agent" or actor.session in self.sighted
        return [
            (
                "d" if tab.ref.uri.split("?")[0].endswith("dataset/1") else
                tab.ref.uri.split("?")[0].split("/record/")[1],
                tab.viewer,
                "person" if tab.opened_by is None
                else tab.opened_by.session or tab.opened_by.kind,
                tab.visited,
            )
            for tab in visible(whole, actor, sees).open
        ]  # fmt: skip

    def stored(self) -> list[Any]:
        stored: list[Any] = self.project.store.snapshot().state.get("open", [])
        return stored

    @property
    def counter(self) -> int:
        return self.project.store.state_rev


@pytest.fixture
def projects(tmp_path: Path) -> Iterator[Projects]:
    service = Projects(tmp_path / "data", port=4100, detector=no_hazard)
    yield service
    service.close()


@pytest.fixture
def lab(projects: Projects) -> Lab:
    return Lab(projects)


def done(reply: Reply) -> str | None:
    assert reply.result.status == "applied", reply.result.error
    return reply.result.effect


def refused(reply: Reply) -> tuple[str, str]:
    assert reply.result.status == "rejected" and reply.result.error is not None
    return reply.result.error.code, reply.result.error.message


# A copy of the folder ---------------------------------------------------------------


@pytest.mark.parametrize("without_project_json", [False, True])
def test_the_tabs_of_a_copied_folder_are_the_copys(
    projects: Projects, tmp_path: Path, without_project_json: bool
) -> None:
    """A copy is a project with a UUID of its own, and its tabs name it."""
    lab = Lab(projects)
    done(lab.open(PERSON, "d"))
    done(lab.open(ONE, "r2"))
    original, before = lab.project, lab.stored()
    projects.close()
    shutil.copytree(original.folder, tmp_path / "a copy")
    if without_project_json:
        (tmp_path / "a copy" / ".isd" / "project.json").unlink()
    lab.project = projects.open(tmp_path / "a copy")
    assert lab.project.uuid != original.uuid
    assert [tab["ref"]["uri"] for tab in lab.stored()] == [
        tab["ref"]["uri"].replace(original.uuid, lab.project.uuid) for tab in before
    ]
    done(lab.close(PERSON, "d"))
    done(lab.close(ONE, "r2"))
    assert lab.stored() == []
    projects.close()
    lab.project = projects.open(original.folder)
    assert lab.stored() == before  # the original is as it was


def test_an_interrupted_copy_that_became_the_project_keeps_its_tabs(
    projects: Projects, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """It stopped with the tabs rewritten and project.json not, and the original went."""
    lab = Lab(projects)
    done(lab.open(PERSON, "d"))
    original, before = lab.project, lab.stored()
    projects.close()
    shutil.copytree(original.folder, tmp_path / "a copy")

    def stop(*args: object, **kwargs: object) -> None:
        raise OSError(errno.ENOSPC, "No space left on device")

    with monkeypatch.context() as patch:
        patch.setattr("isd_studio.workspace.projects.update_info", stop)
        with pytest.raises(ProjectError):
            projects.open(tmp_path / "a copy")
    shutil.rmtree(original.folder)
    lab.project = projects.open(tmp_path / "a copy")
    assert lab.project.uuid == original.uuid
    assert lab.stored() == before


def test_a_copy_opens_although_its_state_cannot_be_read(
    projects: Projects, tmp_path: Path
) -> None:
    lab = Lab(projects)
    done(lab.open(PERSON, "r1"))
    with lab.project.store.change_state() as change:
        change._db.execute("UPDATE state SET value = '{'")
    projects.close()
    shutil.copytree(lab.project.folder, tmp_path / "a copy")
    assert projects.open(tmp_path / "a copy").events == ["copied"]


# Opening ----------------------------------------------------------------------------


def test_a_session_opens_a_tab_in_the_background(lab: Lab) -> None:
    revisions, counter = count(lab.project), lab.counter
    reply = lab.open(ONE, "r1")
    assert done(reply) == "opened"
    (ref,) = reply.result.refs
    assert ref.uri.startswith(lab.uri("r1") + "?v=")
    assert lab.sent(PERSON) == [("r1", "default", "s1", False)]
    assert lab.sent(ONE) == [("r1", "default", "s1", None)]  # not told, without view
    assert lab.sent(TWO) == []
    assert (count(lab.project), lab.counter) == (revisions, counter + 1)
    lab.sighted.add("s1")
    assert lab.sent(ONE) == [("r1", "default", "s1", False)]


def test_the_persons_open_gives_them_an_entry_and_marks_the_others(lab: Lab) -> None:
    done(lab.open(ONE, "r1", "table"))
    done(lab.open(TWO, "r2"))
    assert done(lab.open(PERSON, "r1")) == "opened"
    assert lab.sent(PERSON) == [
        ("r1", "table", "s1", True),
        ("r2", "default", "s2", False),
        ("r1", "table", "person", None),  # with the viewer that the tab showed
    ]
    lab.sighted |= {"s1", "s2"}
    assert lab.sent(TWO) == [("r2", "default", "s2", False), lab.sent(PERSON)[2]]


def test_another_open_changes_nothing_in_the_persons_entry(lab: Lab) -> None:
    done(lab.open(PERSON, "r1", "table"))
    done(lab.open(ONE, "r1", "figure"))
    assert lab.sent(PERSON) == [
        ("r1", "table", "person", None),
        ("r1", "figure", "s1", True),  # the person has had it in front
    ]
    done(lab.open(PERSON, "r1", "code"))
    done(lab.open(PERSON, "r1"))  # keeps the viewer it has
    assert lab.sent(PERSON)[0] == ("r1", "code", "person", None)


def test_the_entry_opened_last_is_the_last(lab: Lab) -> None:
    done(lab.open(ONE, "r1", "table"))
    done(lab.open(TWO, "r1", "figure"))
    done(lab.open(ONE, "r1"))  # again: it keeps its viewer and is the latest
    assert [tab[2] for tab in lab.sent(PERSON)] == ["s2", "s1"]
    done(lab.open(PERSON, "r1"))
    assert lab.sent(PERSON)[-1] == ("r1", "table", "person", None)


def test_a_tab_keeps_the_version_that_was_asked_for(lab: Lab) -> None:
    pinned = done(lab.open(ONE, "d"))
    assert pinned == "opened" and "?v=" not in lab.stored()[0]["ref"]["uri"]
    uri = lab.open(ONE, "d").result.refs[0].uri
    done(lab.send(ONE, "workspace.open", uri))
    assert lab.stored()[0]["ref"]["uri"] == uri
    done(lab.open(PERSON, "d"))  # brought to the front: what the tab showed
    assert lab.stored()[1]["ref"]["uri"] == uri
    assert len(lab.stored()) == 2  # a pin is not another resource


def test_a_part_of_a_resource_has_no_tab_of_its_own(lab: Lab) -> None:
    done(lab.open(ONE, "r1"))
    done(lab.open(ONE, "r1/region/1-3"))  # the same tab, at that part
    assert lab.sent(PERSON) == [("r1/region/1-3", "default", "s1", False)]
    done(lab.open(PERSON, "r1/region/2-4"))
    assert [(tab[0], tab[2], tab[3]) for tab in lab.sent(PERSON)] == [
        ("r1/region/1-3", "s1", True),
        ("r1/region/2-4", "person", None),
    ]
    done(lab.close(PERSON, "r1"))
    assert lab.sent(PERSON) == []
    done(lab.close(ONE, "r1/region/1-2"))
    assert lab.stored() == []


# Closing ----------------------------------------------------------------------------


def test_a_close_takes_the_callers_own_entry_and_no_other(lab: Lab) -> None:
    for actor in (PERSON, ONE, TWO, LOCAL):
        done(lab.open(actor, "r1"))
    assert done(lab.close(ONE, "r1")) == "closed"
    assert [tab[2] for tab in lab.sent(PERSON)] == ["person", "s2", "local"]
    assert refused(lab.close(ONE, "r1")) == (
        "not_found",
        "You have no tab of that to close. Nothing was changed.",
    )


def test_the_persons_close_takes_the_tab_out_of_their_window(lab: Lab) -> None:
    lab.sighted.add("s2")
    done(lab.open(ONE, "r9"))
    for actor in (PERSON, ONE, TWO, GONE, LOCAL):
        done(lab.open(actor, "r1"))
    done(lab.open(ONE, "r8"))
    lab.ended.add("s3")
    as_before = lab.sent(ONE)
    assert done(lab.close(PERSON, "r1")) == "closed"
    assert lab.sent(PERSON) == [
        ("r9", "default", "s1", False),
        ("r8", "default", "s1", False),
    ]
    assert lab.sent(LOCAL) == lab.sent(PERSON)
    # a live session is sent its own as before, order and all, with the view or without
    assert lab.sent(ONE) == as_before
    assert [(tab[0], tab[2]) for tab in lab.sent(TWO)] == [("r1", "s2")]
    assert [entry["opened_by"]["session"] for entry in lab.stored()] == [
        "s1",
        "s1",
        "s2",
        "s1",
    ]
    assert refused(lab.close(PERSON, "r1")) == (
        "not_found",
        "No tab of that is open. Nothing was changed.",
    )


def test_a_closed_tab_comes_back_when_its_opener_opens_it(lab: Lab) -> None:
    lab.sighted.add("s1")
    done(lab.open(ONE, "r1"))
    done(lab.open(PERSON, "r1"))
    done(lab.close(PERSON, "r1"))
    assert lab.sent(PERSON) == []
    done(lab.open(ONE, "r1"))
    # in the background again, and not looked at since
    assert lab.sent(PERSON) == [("r1", "default", "s1", False)]
    done(lab.open(PERSON, "r1"))
    done(lab.close(PERSON, "r1"))
    assert done(lab.close(ONE, "r1")) == "closed"  # its opener can close it for good
    assert lab.stored() == []


def test_a_hidden_entry_goes_when_its_session_has_ended(lab: Lab) -> None:
    done(lab.open(ONE, "r1"))
    done(lab.close(PERSON, "r1"))
    assert len(lab.stored()) == 1
    lab.ended.add("s1")
    done(lab.open(PERSON, "r2"))
    assert [entry.get("opened_by") for entry in lab.stored()] == [None]


# What a session learns --------------------------------------------------------------

_PERSONS: list[tuple[str, str]] = [
    ("open", "r1"),
    ("close", "r2"),
    ("open", "r3"),
    ("close", "r1"),
    ("open", "r2"),
    ("open", "r4"),
    ("close", "r3"),
    ("open", "r1"),
]


def test_what_the_person_does_changes_nothing_that_is_sent_without_view(
    lab: Lab,
) -> None:
    for name in ("r1", "r2", "r3"):
        done(lab.open(ONE, name))
    as_before = lab.sent(ONE)
    for op, name in _PERSONS:
        lab.send(PERSON, f"workspace.{op}", lab.uri(name))
        assert lab.sent(ONE) == as_before, (op, name)


def test_a_session_without_view_is_answered_alike_whatever_the_person_has(
    projects: Projects,
) -> None:
    """Two projects, the same commands of one session in both, and in one of them the
    person at work in between. The session cannot tell which is which."""
    quiet, busy = Lab(projects, "Quiet"), Lab(projects, "Busy")
    mine = [
        ("open", "r1"),
        ("open", "r2"),
        ("open", "r1"),
        ("close", "r2"),
        ("close", "r2"),
        ("open", "r3"),
        *[("open", f"r{n}") for n in range(4, 12)],  # past the cap
        ("open", "r1"),
        ("close", "r1"),
        ("open", "r99"),
    ]

    def step(lab: Lab, op: str, name: str) -> tuple[Any, ...]:
        before = lab.counter
        result = lab.send(ONE, f"workspace.{op}", lab.uri(name)).result
        error = (
            None if result.error is None else (result.error.code, result.error.message)
        )
        refs = [ref.uri.split("?")[0].split("/", 3)[3] for ref in result.refs]
        return (
            result.status,
            result.effect,
            refs,
            error,
            lab.counter - before,
            lab.sent(ONE),
        )

    for number, (op, name) in enumerate(mine):
        for at in range(3):
            theirs, name_ = _PERSONS[(number * 3 + at) % len(_PERSONS)]
            busy.send(PERSON, f"workspace.{theirs}", busy.uri(name_))
        assert step(quiet, op, name) == step(busy, op, name), (number, op, name)


def test_the_counter_rises_once_whatever_a_sessions_command_changed(
    lab: Lab,
) -> None:
    def rose(actor: Actor) -> int:
        before = lab.counter
        done(lab.open(actor, "r1"))
        return lab.counter - before

    assert rose(ONE) == 1
    assert rose(ONE) == 1  # nothing changed
    assert rose(LOCAL) == 1
    assert rose(PERSON) == 1
    assert rose(PERSON) == 0  # for the person it counts changes
    before = lab.counter
    done(lab.close(ONE, "r1"))
    assert lab.counter == before + 1
    before = lab.counter
    refused(lab.close(ONE, "r2"))
    assert lab.counter == before  # a refusal moves nothing


# The cap ----------------------------------------------------------------------------


def test_eight_tabs_that_nobody_looked_at(lab: Lab) -> None:
    lab.sighted.add("s1")
    for n in range(1, 9):
        done(lab.open(ONE, f"r{n}"))
    before = lab.sent(PERSON)
    assert refused(lab.open(ONE, "r9")) == (
        "conflict",
        (
            "8 tabs you opened have not been looked at; close one first. Nothing was "
            "changed."
        ),
    )
    assert lab.sent(PERSON) == before
    done(lab.open(ONE, "r1"))  # one it holds is no further tab
    done(lab.open(PERSON, "r1"))  # looking at one makes room
    done(lab.open(ONE, "r9"))
    refused(lab.open(ONE, "r10"))
    done(lab.close(ONE, "r2"))
    done(lab.open(ONE, "r10"))
    for n in range(11, 19):  # another opener has its own eight
        done(lab.open(LOCAL, f"r{n}"))
    refused(lab.open(LOCAL, "r19"))
    done(lab.open(PERSON, "r11"))  # local counts as a session with the view does
    done(lab.open(LOCAL, "r19"))
    for n in range(1, 21):  # and the person has no cap
        done(lab.open(PERSON, f"r{n}"))


def test_without_view_the_cap_counts_every_tab(lab: Lab) -> None:
    for n in range(1, 9):
        done(lab.open(ONE, f"r{n}"))
    done(lab.open(PERSON, "r1"))
    done(lab.close(PERSON, "r2"))
    assert refused(lab.open(ONE, "r9")) == (
        "conflict",
        (
            "8 tabs you opened are not closed, and the limit is 8; close some first. "
            "Nothing was changed."
        ),
    )
    done(lab.open(ONE, "r2"))  # one it holds is no further tab, hidden or not
    done(lab.close(ONE, "r1"))
    done(lab.open(ONE, "r9"))


def test_more_than_eight_after_the_view_was_withdrawn(lab: Lab) -> None:
    lab.sighted.add("s1")
    for n in range(1, 13):
        done(lab.open(ONE, f"r{n}"))
        done(lab.open(PERSON, f"r{n}"))
    lab.sighted.clear()
    code, message = refused(lab.open(ONE, "r13"))
    assert (code, message.split(" tabs")[0]) == ("conflict", "12")
    done(lab.open(ONE, "r12"))


# What is refused --------------------------------------------------------------------


@pytest.mark.parametrize("actor", [PERSON, ONE])
def test_what_cannot_be_opened(lab: Lab, actor: Actor) -> None:
    done(lab.open(actor, "r1"))
    stored, counter = lab.stored(), lab.counter
    other = f"isd://{'0' * 8}-0000-4000-8000-{'0' * 12}/dataset/1"
    for reply, code in [
        (lab.open(actor, "r99"), "not_found"),
        (lab.send(actor, "workspace.open", lab.uri("d")[:-1] + "9"), "not_found"),
        (lab.send(actor, "workspace.open", other), "not_found"),
        (lab.send(actor, "workspace.open"), "invalid"),
        (lab.send(actor, "workspace.open", lab.uri("r1"), lab.uri("r2")), "invalid"),
        (lab.open(actor, "r2", "a viewer"), "invalid"),
        (lab.send(actor, "workspace.open", lab.uri("r2"), args={"to": 1}), "invalid"),
        (lab.send(actor, "workspace.close"), "invalid"),
        (lab.close(actor, "r99"), "not_found"),
    ]:
        assert refused(reply)[0] == code
    assert (lab.stored(), lab.counter) == (stored, counter)


def test_every_viewer_of_the_list_is_taken(lab: Lab) -> None:
    assert "default" in VIEWERS
    for viewer in sorted(VIEWERS):
        done(lab.open(PERSON, "r1", viewer))
        assert lab.sent(PERSON) == [("r1", viewer, "person", None)]


def test_the_permission_policy_lets_every_opener_in(lab: Lab) -> None:
    """ADR 0006, section 4: a view operation is for every open session of the project,
    and no preset holds it back."""
    settings = Settings(lab.project.uuid, preset="read-only")
    operations = view_operations(lab.sighted.__contains__, lab.has_ended)
    lab.commands = Commands(policy_gate(settings), {}, operations)
    for actor in (PERSON, LOCAL, ONE):
        assert done(lab.open(actor, "r1")) == "opened"
        assert done(lab.close(actor, "r1")) == "closed"
    settings.preset = None  # a session that Studio does not know
    assert refused(lab.open(ONE, "r1"))[0] == "denied"
    assert lab.stored() == []


# Random play ------------------------------------------------------------------------

_NAMES = ["d", *(f"r{n}" for n in range(1, 12)), "r1/region/1-3", "r99"]
_Act = tuple[str, str, str | None]  # an operation, a resource and a viewer


_SWITCHES: list[dict[str, Any]] = [
    {"session": "s1"},
    {"session": "s2"},
    {"session": None},
    {"paused": True},
    {"paused": False},
]


def _any_act(rng: random.Random) -> _Act:
    op = rng.choice(["open"] * 5 + ["close"] * 3 + ["focus"] * 3 + ["highlight"])
    viewer = rng.choice([None, None, "table", "figure"]) if op == "open" else None
    return op, rng.choice(_NAMES), viewer


def _play(lab: Lab, actor: Actor, act: _Act) -> Reply:
    op, name, viewer = act
    if op == "open":
        return lab.open(actor, name, viewer)
    return lab.send(actor, f"workspace.{op}", lab.uri(name))


def _switch(lab: Lab, rng: random.Random) -> None:
    """The person turns Follow, or selects something, sometimes."""
    if rng.random() < 0.1:
        done(lab.send(PERSON, "workspace.follow", args=rng.choice(_SWITCHES)))
    if rng.random() < 0.2:
        items = [{"uri": lab.uri(f"r{rng.randrange(1, 12)}")}]
        args = rng.choice([{"items": items, "summary": "one record"}, {}])
        done(lab.send(PERSON, "workspace.select", lab.uri("d"), args=args))


def _check_focus(lab: Lab) -> None:
    """What is focused stays one of the person's tabs."""
    now = lab.project.store.snapshot()
    state = workspace_state(now.lineage, now.rev, now.state_rev, now.state)
    if state.focus is None:
        assert state.focus_by is None
        return
    tabs = [t.ref.uri.split("?")[0] for t in state.open if t.opened_by is None]
    focus = state.focus.uri.split("?")[0]
    assert focus.split("/region/")[0] in [uri.split("/region/")[0] for uri in tabs]


def _without_project(lab: Lab, text: str) -> str:
    return text.replace(lab.project.uuid, "P")


def _state_of_one(lab: Lab) -> str:
    """All that ``ONE``, without the view, is sent of the state, order and all, but for
    what names the project's log."""
    now = lab.project.store.snapshot()
    whole = workspace_state(now.lineage, now.rev, now.state_rev, now.state)
    seen = visible(whole, ONE, False)
    text = seen.model_dump_json(exclude={"lineage", "state_rev", "rev"})
    return _without_project(lab, text)


def _answered(lab: Lab, act: _Act) -> tuple[str, int, str]:
    """What ``ONE`` is answered, how far the counter rose, and what it is sent then."""
    before = lab.counter
    result = _play(lab, ONE, act).result
    said = result.model_dump_json(exclude={"command"})
    return _without_project(lab, said), lab.counter - before, _state_of_one(lab)


@pytest.mark.parametrize("seed", range(12))
def test_random_acts_of_others_tell_a_session_without_view_nothing(
    projects: Projects, seed: int
) -> None:
    """ADR 0012, points 2 and 3. One session does the same in two projects. In one of
    them the person, another session and ``local`` act in between, at random: what the
    session is answered and sent is the same in both, and its stream says nothing of what
    the others did."""
    rng = random.Random(seed)
    quiet, busy = Lab(projects, "Quiet"), Lab(projects, "Busy")
    follows = changes_api._Follows(changes_api.Reader(ONE), None)

    def stream() -> object:
        """What the stream of ``ONE`` delivers of the state now."""
        nonlocal follows
        page, then = changes_api._page(
            projects, busy.project, None, busy.project.store.lineage, follows
        )
        assert then is not None
        follows = then
        return page.state

    stream()
    others = [PERSON, PERSON, PERSON, TWO, LOCAL]
    for step in range(60):
        for _ in range(rng.randrange(4)):
            before = _state_of_one(busy)
            _switch(busy, rng)
            _play(busy, rng.choice(others), _any_act(rng))
            assert _state_of_one(busy) == before, (seed, step)
            assert stream() is None, (seed, step)
            _check_focus(busy)
        if step == 30:  # the other session ends
            busy.ended.add("s2")
            others = [PERSON, PERSON, PERSON, LOCAL]
        before = _state_of_one(busy)
        act = _any_act(rng)
        assert _answered(quiet, act) == _answered(busy, act), (seed, step, act)
        assert (stream() is None) == (_state_of_one(busy) == before), (seed, step)


def _tables(project: Project) -> dict[str, int]:
    """How many rows each table of the store holds, but the state's and the counters'."""
    db = sqlite3.connect(project.folder / ".isd" / "studio.sqlite3")
    try:
        names = db.execute("SELECT name FROM sqlite_master WHERE type = 'table'")
        return {
            name: db.execute(f'SELECT COUNT(*) FROM "{name}"').fetchone()[0]
            for (name,) in names.fetchall()
            if name not in ("state", "meta")
        }
    finally:
        db.close()


def _holding(folder: Path) -> list[str]:
    """The files under ``folder`` that hold a reference to a record."""
    return [
        file.name
        for file in folder.rglob("*")
        if file.is_file() and b"/record/r" in file.read_bytes()
    ]


@pytest.mark.parametrize("seed", range(4))
def test_nothing_keeps_a_view_operation(
    projects: Projects, caplog: pytest.LogCaptureFixture, seed: int
) -> None:
    """ADR 0012, point 7: no row, revision or log of the service holds one. After every
    tab is closed and the project with it, no file holds what was open."""
    caplog.set_level(logging.DEBUG)
    rng = random.Random(seed)
    lab = Lab(projects)
    lab.sighted.add("s1")
    rows = _tables(lab.project)
    for _ in range(150):
        _switch(lab, rng)
        _play(lab, rng.choice([PERSON, ONE, TWO, LOCAL]), _any_act(rng))
    assert _tables(lab.project) == rows  # no command, revision or anything else
    done(lab.open(PERSON, "r1"))
    assert _holding(lab.project.folder)  # the search sees what is kept
    for actor in (ONE, TWO, LOCAL, PERSON):
        for name in _NAMES:
            lab.close(actor, name)
    done(lab.send(PERSON, "workspace.select", lab.uri("d")))  # nothing selected
    assert lab.stored() == []
    assert not [
        record
        for record in caplog.records
        if "/record/" in record.getMessage() or "workspace." in record.getMessage()
    ]
    folder = lab.project.folder
    projects.close()
    assert _holding(folder) == []
