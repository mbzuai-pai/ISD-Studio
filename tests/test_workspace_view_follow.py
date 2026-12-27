"""The one tab that Follow reuses (ADR 0003, section 5; ADR 0012).

A followed request replaces the entry that Follow gave the person last, unless the person
has done something with that tab since, a pause while it is focused included, or changed
whom they follow: then it is theirs.
"""

import random
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import pytest
from test_workspace_commands import no_hazard
from test_workspace_view_pointing import dismiss, made, select, state
from test_workspace_view_tabs import LOCAL, ONE, PERSON, TWO, Lab, done, refused

from isd_studio.workspace.projects import Projects
from isd_studio.workspace.visibility import visible
from isd_workspace_protocol.state import Actor


@pytest.fixture
def projects(tmp_path: Path) -> Iterator[Projects]:
    service = Projects(tmp_path / "data", port=4100, detector=no_hazard)
    yield service
    service.close()


@pytest.fixture
def lab(projects: Projects) -> Lab:
    return Lab(projects)


def follow(lab: Lab, **args: Any) -> None:
    done(lab.send(PERSON, "workspace.follow", args=args))


def focus(lab: Lab, actor: Actor, name: str) -> str | None:
    return done(lab.send(actor, "workspace.focus", lab.uri(name)))


def named(uri: str) -> str:
    """A record's name with the part of it, as :meth:`Lab.uri` takes it."""
    path = uri.split("?")[0]
    return "d" if path.endswith("dataset/1") else path.split("/record/")[1]


def persons(lab: Lab) -> list[str]:
    """The person's tabs, in order."""
    return [named(tab.ref.uri) for tab in state(lab).open if tab.opened_by is None]


def follows(lab: Lab) -> str | None:
    """Follow's tab, which is one of the person's and named as that tab is."""
    now = state(lab)
    if now.follow_tab is None:
        return None
    assert now.follow_agent is not None
    mine = [tab.ref.uri for tab in now.open if tab.opened_by is None]
    assert now.follow_tab.uri in mine
    return named(now.follow_tab.uri)


def followed(lab: Lab, *names: str) -> None:
    """The person follows ``ONE``, which asks for each in turn."""
    follow(lab, session="s1")
    for name in names:
        assert focus(lab, ONE, name) in ("shown", None)


# One tab ----------------------------------------------------------------------------


def test_follow_reuses_one_tab_in_its_place(lab: Lab) -> None:
    done(lab.open(PERSON, "d"))
    followed(lab, "r1")
    assert persons(lab) == ["d", "r1"] and follows(lab) == "r1"
    done(lab.open(PERSON, "r9"))
    followed(lab, "r2", "r3")
    assert persons(lab) == ["d", "r3", "r9"] and follows(lab) == "r3"
    now = state(lab).focus
    assert now is not None and named(now.uri) == "r3"


def test_a_tab_the_person_has_is_used_and_follows_own_stays(lab: Lab) -> None:
    done(lab.open(PERSON, "r1"))
    followed(lab, "r2", "r1")
    assert persons(lab) == ["r1", "r2"] and follows(lab) == "r2"
    followed(lab, "r3")
    assert persons(lab) == ["r1", "r3"] and follows(lab) == "r3"


def test_another_part_of_follows_resource_keeps_it_follows(lab: Lab) -> None:
    followed(lab, "r1", "r1/region/1-3")
    assert persons(lab) == ["r1/region/1-3"] and follows(lab) == "r1/region/1-3"
    followed(lab, "r2")
    assert persons(lab) == ["r2"]


def test_a_request_that_only_asks_leaves_follows_tab(lab: Lab) -> None:
    done(lab.open(PERSON, "d"))
    followed(lab, "r1")
    assert focus(lab, TWO, "r2") is None  # not followed
    assert focus(lab, LOCAL, "r2") == "asked"
    focus(lab, PERSON, "d")
    follow(lab, paused=True)
    assert focus(lab, ONE, "r2") is None
    assert persons(lab) == ["d", "r1"] and follows(lab) == "r1"
    follow(lab, paused=False)
    followed(lab, "r2")
    assert persons(lab) == ["d", "r2"] and follows(lab) == "r2"


# What makes the tab the person's ----------------------------------------------------


def _mark(lab: Lab) -> str:
    return made(select(lab, TWO, "r1/region/1-3", source="r1"))


def _types(lab: Lab) -> None:
    """The keyboard goes into the canvas, on the focused tab, and leaves it again."""
    follow(lab, paused=True)
    follow(lab, paused=False)


def _types_in_another(lab: Lab) -> None:
    focus(lab, PERSON, "d")
    _types(lab)


_ACTS: dict[str, Callable[[Lab], object]] = {
    "has the keyboard in it": _types,
    "brings it to the front": lambda lab: focus(lab, PERSON, "r1"),
    "focuses a part of it": lambda lab: focus(lab, PERSON, "r1/region/1-3"),
    "opens it": lambda lab: done(lab.open(PERSON, "r1")),
    "changes its viewer": lambda lab: done(lab.open(PERSON, "r1", "table")),
    "selects in it": lambda lab: done(
        select(lab, PERSON, "r1/region/1-3", source="r1")
    ),
    "selects in a part of it": lambda lab: done(
        select(lab, PERSON, "r1/region/1-3", source="r1/region/1-3")
    ),
    "hides a mark in it": lambda lab: done(dismiss(lab, PERSON, _mark(lab))),
}


@pytest.mark.parametrize("act", _ACTS)
def test_a_tab_the_person_has_done_something_with_is_theirs(lab: Lab, act: str) -> None:
    followed(lab, "r1")
    _ACTS[act](lab)
    assert follows(lab) is None
    followed(lab, "r2")
    assert [name.split("/")[0] for name in persons(lab)] == ["r1", "r2"]
    assert follows(lab) == "r2"


def test_showing_a_hidden_mark_again_makes_the_tab_the_persons(lab: Lab) -> None:
    mark = _mark(lab)
    done(dismiss(lab, PERSON, mark))
    followed(lab, "r1")
    assert follows(lab) == "r1"  # it was hidden before the tab was Follow's
    done(dismiss(lab, PERSON, mark, dismissed=False))
    assert follows(lab) is None
    followed(lab, "r2")
    assert persons(lab) == ["r1", "r2"]


_LEAVES: dict[str, Callable[[Lab], object]] = {
    "selects in another": lambda lab: done(select(lab, PERSON, "r9", source="d")),
    "selects nothing in it": lambda lab: done(
        lab.send(PERSON, "workspace.select", lab.uri("r1"))
    ),
    "brings another to the front": lambda lab: focus(lab, PERSON, "d"),
    "opens another": lambda lab: done(lab.open(PERSON, "r8")),
    "closes another": lambda lab: done(lab.close(PERSON, "d")),
    "hides a mark elsewhere": lambda lab: done(
        dismiss(lab, PERSON, made(select(lab, TWO, "r9", source="d")))
    ),
    "highlights it": lambda lab: done(
        lab.send(PERSON, "workspace.highlight", lab.uri("r1"))
    ),
    "follows the same again": lambda lab: follow(lab, session="s1"),
    "has the keyboard in another": _types_in_another,
    "ends a pause": lambda lab: follow(lab, paused=False),
}


@pytest.mark.parametrize("act", _LEAVES)
def test_what_leaves_the_tab_follows(lab: Lab, act: str) -> None:
    done(lab.open(PERSON, "d"))
    followed(lab, "r1")
    _LEAVES[act](lab)
    assert follows(lab) == "r1"
    followed(lab, "r2")
    assert "r1" not in persons(lab) and follows(lab) == "r2"


@pytest.mark.parametrize("to", [None, "s2"])
def test_turning_follow_off_or_to_another_keeps_the_tab(
    lab: Lab, to: str | None
) -> None:
    """The person was looking at it."""
    followed(lab, "r1")
    follow(lab, session=to)
    assert follows(lab) is None and persons(lab) == ["r1"]
    other = ONE if to is None else TWO
    follow(lab, session=other.session)
    focus(lab, other, "r2")
    assert persons(lab) == ["r1", "r2"] and follows(lab) == "r2"


def test_closing_follows_tab_ends_it(lab: Lab) -> None:
    followed(lab, "r1")
    done(lab.close(PERSON, "r1"))
    assert follows(lab) is None and persons(lab) == []
    followed(lab, "r2")
    assert persons(lab) == ["r2"] and follows(lab) == "r2"


def test_a_select_that_is_refused_leaves_the_tab_follows(lab: Lab) -> None:
    followed(lab, "r1")
    reply = select(lab, PERSON, "r1", source="r1", summary="")
    assert refused(reply)[0] == "invalid"
    assert follows(lab) == "r1"


# Other openers ----------------------------------------------------------------------


def test_follow_takes_away_the_persons_entry_and_no_other(lab: Lab) -> None:
    lab.sighted.add("s2")
    done(lab.open(TWO, "r1", "table"))
    followed(lab, "r1")
    assert persons(lab) == ["r1"] and follows(lab) == "r1"
    followed(lab, "r2")
    assert persons(lab) == ["r2"]
    assert lab.sent(TWO) == [
        ("r1", "table", "s2", True),
        ("r2", "default", "person", None),
    ]


def test_what_a_session_closes_is_its_own(lab: Lab) -> None:
    done(lab.open(ONE, "r1"))
    followed(lab, "r1")
    done(lab.close(ONE, "r1"))
    assert persons(lab) == ["r1"] and follows(lab) == "r1"


# Who is sent it ---------------------------------------------------------------------


@pytest.mark.parametrize("sees_view", [False, True])
def test_no_session_is_sent_which_tab_is_follows(lab: Lab, sees_view: bool) -> None:
    """Whoever may see the person's view sees it as the person's tab."""
    followed(lab, "r1")
    now = state(lab)
    for actor in (PERSON, LOCAL):
        assert visible(now, actor, True).follow_tab == now.follow_tab is not None
    for actor in (ONE, TWO):
        seen = visible(now, actor, sees_view)
        assert seen.follow_tab is None
        assert [named(tab.ref.uri) for tab in seen.open] == (
            ["r1"] if sees_view else []
        )


# Random play ------------------------------------------------------------------------

_RESOURCES = [f"r{n}" for n in range(1, 9)]


class _Model:
    """What the rules say the person's tabs are, and which is Follow's."""

    def __init__(self) -> None:
        self.tabs: list[str] = []
        self.own: str | None = None  # Follow's
        self.focus: str | None = None
        self.agent: str | None = None
        self.paused = False

    def follow(self, args: dict[str, Any]) -> None:
        if "session" in args:
            if args["session"] != self.agent:
                self.own = None
            self.agent = args["session"]
        self.paused = args.get("paused", self.paused)
        if args.get("paused") and self.focus is not None:
            self.touched(self.focus)

    def persons_open(self, name: str) -> None:
        if name not in self.tabs:
            self.tabs.append(name)
        self.touched(name)

    def persons_focus(self, name: str) -> None:
        self.persons_open(name)
        self.focus = name

    def touched(self, name: str) -> None:
        if self.own == name:
            self.own = None

    def close(self, name: str) -> None:
        self.tabs.remove(name)
        self.touched(name)
        if self.focus == name:
            self.focus = None

    def asked(self, session: str, name: str) -> None:
        if session != self.agent or self.paused:
            return
        self.focus = name
        if name in self.tabs:
            return
        if self.own is None:
            self.tabs.append(name)
        else:
            self.tabs[self.tabs.index(self.own)] = name
        self.own = name


@pytest.mark.parametrize("seed", range(8))
def test_random_acts_keep_one_tab_for_follow(projects: Projects, seed: int) -> None:
    rng = random.Random(seed)
    lab, model = Lab(projects), _Model()
    lab.sighted.add("s2")
    marks: list[tuple[str, str]] = []  # a resource and the mark on it
    switches: list[dict[str, Any]] = [
        {"session": "s1"},
        {"session": "s1"},
        {"session": "s2"},
        {"session": None},
        {"paused": True},
        {"paused": False},
        {"paused": False},
        {"paused": False},
    ]
    for step in range(250):
        act = rng.choice(
            ["asks"] * 10
            + ["switch"] * 2
            + ["close"] * 3
            + ["type"] * 2
            + ["open", "focus", "select", "clear", "dismiss", "mark"]
            + ["their open", "their close"]
        )
        name = rng.choice(_RESOURCES)
        if act in ("open", "focus", "select", "clear", "close") and model.tabs:
            # Often the person acts on what is in front of them: Follow's tab first.
            name = rng.choice([model.own or name, rng.choice(model.tabs), name])
        if act == "asks":
            followed_one = TWO if model.agent == "s2" else ONE
            actor = rng.choice([followed_one] * 8 + [ONE, TWO])
            focus(lab, actor, name)
            model.asked(actor.session or "", name)
        elif act == "switch":
            args = rng.choice(switches)
            follow(lab, **args)
            model.follow(args)
        elif act in ("open", "focus"):
            done(lab.send(PERSON, f"workspace.{act}", lab.uri(name)))
            getattr(model, f"persons_{act}")(name)
        elif act == "type":
            for paused in (True, False):
                follow(lab, paused=paused)
                model.follow({"paused": paused})
        elif act == "close":
            # The person can close a tab that is in the window: theirs or another's.
            closed = lab.close(PERSON, name).result.status == "applied"
            if closed and name in model.tabs:
                model.close(name)
        elif act == "select":
            done(select(lab, PERSON, name, source=name))
            model.touched(name)
        elif act == "clear":
            done(lab.send(PERSON, "workspace.select", lab.uri(name)))
        elif act == "mark":
            marks.append((name, made(select(lab, TWO, name, source=name))))
        elif act == "dismiss" and marks:
            resource, mark = rng.choice(marks)
            done(dismiss(lab, PERSON, mark, dismissed=rng.random() < 0.5))
            model.touched(resource)
        elif act == "their open":
            done(lab.open(rng.choice([ONE, TWO, LOCAL]), name))
        elif act == "their close":
            lab.close(rng.choice([ONE, TWO, LOCAL]), name)
        where = (seed, step, act, name)
        now = state(lab).focus
        focused = None if now is None else named(now.uri)
        got = (persons(lab), follows(lab), focused)
        assert got == (model.tabs, model.own, model.focus), where
        assert visible(state(lab), ONE, False).follow_tab is None, where
        assert visible(state(lab), TWO, True).follow_tab is None, where
