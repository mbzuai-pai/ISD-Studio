"""The person's focus, Follow, highlights and the signals that go with them (ADR 0003,
sections 4 and 5; ADR 0012)."""

import asyncio
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from test_workspace_changes_api import Listening, application, events, served
from test_workspace_commands import no_hazard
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
from isd_studio.workspace.commands import Commands, Reply
from isd_studio.workspace.feed import SIGNALS_KEPT, ChangeFeed
from isd_studio.workspace.gate import policy_gate
from isd_studio.workspace.ids import new_ulid
from isd_studio.workspace.projects import Projects
from isd_studio.workspace.view import HIGHLIGHT_CAP, view_operations
from isd_studio.workspace.visibility import workspace_state
from isd_workspace_protocol.commands import Command, Target
from isd_workspace_protocol.refs import ResourceRef
from isd_workspace_protocol.state import Actor, Signal, WorkspaceState


@pytest.fixture
def projects(tmp_path: Path) -> Iterator[Projects]:
    service = Projects(tmp_path / "data", port=4100, detector=no_hazard)
    yield service
    service.close()


@pytest.fixture
def lab(projects: Projects) -> Lab:
    return Lab(projects)


@pytest.fixture
def heard(lab: Lab) -> list[Signal]:
    signals: list[Signal] = []
    lab.project.store.hear(signals.append)
    return signals


def focus(lab: Lab, actor: Actor, name: str) -> Reply:
    return lab.send(actor, "workspace.focus", lab.uri(name))


def follow(lab: Lab, actor: Actor, **args: Any) -> Reply:
    return lab.send(actor, "workspace.follow", args=args)


def highlight(lab: Lab, actor: Actor, *names: str) -> Reply:
    return lab.send(actor, "workspace.highlight", *[lab.uri(name) for name in names])


def state(lab: Lab) -> WorkspaceState:
    now = lab.project.store.snapshot()
    return workspace_state(now.lineage, now.rev, now.state_rev, now.state)


def focused(lab: Lab) -> tuple[str | None, str | None]:
    """What is focused, and whose request that follows."""
    at, by = state(lab).focus, state(lab).focus_by
    name = None if at is None else at.uri.split("?")[0].split("/record/")[-1]
    return name, None if by is None else by.session or by.kind


# Focus ------------------------------------------------------------------------------


def test_the_persons_focus_is_shown_and_brings_the_tab_to_front(
    lab: Lab, heard: list[Signal]
) -> None:
    done(lab.open(ONE, "r1", "table"))
    counter = lab.counter
    assert done(focus(lab, PERSON, "r1")) == "shown"
    assert focused(lab) == ("r1", None)
    assert lab.sent(PERSON) == [
        ("r1", "table", "s1", True),
        ("r1", "table", "person", None),
    ]
    assert (lab.counter, heard) == (counter + 1, [])
    done(focus(lab, PERSON, "r1"))
    assert lab.counter == counter + 1  # for the person it counts changes


@pytest.mark.parametrize("sighted", [False, True])
def test_a_focus_that_is_not_followed_only_asks(
    lab: Lab, heard: list[Signal], sighted: bool
) -> None:
    if sighted:
        lab.sighted.add("s1")
    done(focus(lab, PERSON, "r2"))
    before, counter = state(lab), lab.counter
    reply = focus(lab, ONE, "r1")
    assert done(reply) == ("asked" if sighted else None)
    assert state(lab) == before.model_copy(update={"state_rev": counter + 1})
    (signal,) = heard
    assert (signal.kind, signal.actor, signal.refs) == (
        "focus_request",
        ONE,
        reply.result.refs,
    )
    assert signal.refs[0].uri.startswith(lab.uri("r1") + "?v=")


@pytest.mark.parametrize("sighted", [False, True])
def test_a_focus_of_the_followed_session_is_shown(
    lab: Lab, heard: list[Signal], sighted: bool
) -> None:
    if sighted:
        lab.sighted.add("s1")
    assert done(follow(lab, PERSON, session="s1")) == "set"
    done(lab.open(ONE, "r1", "figure"))
    assert done(focus(lab, ONE, "r1")) == ("shown" if sighted else None)
    assert focused(lab) == ("r1", "s1")
    assert lab.sent(PERSON) == [
        ("r1", "figure", "s1", True),
        ("r1", "figure", "person", None),
    ]
    assert done(focus(lab, ONE, "r2")) == ("shown" if sighted else None)
    assert lab.sent(PERSON) == [  # Follow's one tab has moved on
        ("r1", "figure", "s1", True),
        ("r2", "default", "person", None),
    ]
    assert heard == []  # the state says it
    done(focus(lab, PERSON, "r1"))
    assert focused(lab) == ("r1", None)


def test_follow_shows_the_version_that_was_asked_for(lab: Lab) -> None:
    """Another session's pin of the tab does not decide what the followed one shows."""
    old = lab.uri("d") + "?v=sha256:" + "0" * 64
    done(lab.send(TWO, "workspace.open", old))
    done(follow(lab, PERSON, session="s1"))
    done(focus(lab, ONE, "d"))
    stored = lab.project.store.snapshot().state["open"]
    assert [e["ref"]["uri"] for e in stored if "opened_by" not in e] == [lab.uri("d")]


@pytest.mark.parametrize(
    "who, switch",
    [
        (ONE, {"session": "s2"}),
        (ONE, {"session": "s1", "paused": True}),
        (ONE, {"session": None}),
        (LOCAL, {"session": "s1"}),
        (LOCAL, {"session": None}),  # it has no session ID, which is not "none"
    ],
)
def test_what_else_only_asks(
    lab: Lab, heard: list[Signal], who: Actor, switch: dict[str, Any]
) -> None:
    lab.sighted.add("s1")
    done(follow(lab, PERSON, **switch))
    assert done(focus(lab, who, "r1")) == "asked"
    assert focused(lab) == (None, None)
    assert [signal.kind for signal in heard] == ["focus_request"]


def test_the_persons_close_takes_the_focus_with_the_tab(lab: Lab) -> None:
    done(lab.open(PERSON, "r1"))
    done(lab.open(PERSON, "r2"))
    done(focus(lab, PERSON, "r1/region/1-3"))
    done(lab.close(PERSON, "r2"))
    assert focused(lab) == ("r1/region/1-3", None)
    done(follow(lab, PERSON, session="s1"))
    done(focus(lab, ONE, "r1"))
    done(lab.close(PERSON, "r1"))
    assert focused(lab) == (None, None)


def test_a_session_closing_its_own_tab_leaves_the_focus(lab: Lab) -> None:
    done(follow(lab, PERSON, session="s1"))
    done(lab.open(ONE, "r1"))
    done(focus(lab, ONE, "r1"))
    done(lab.close(ONE, "r1"))
    assert focused(lab) == ("r1", "s1")


def test_a_focus_of_what_is_not_there_is_refused(lab: Lab, heard: list[Signal]) -> None:
    counter = lab.counter
    for reply, code in [
        (focus(lab, ONE, "r99"), "not_found"),
        (lab.send(ONE, "workspace.focus"), "invalid"),
        (lab.send(ONE, "workspace.focus", lab.uri("r1"), lab.uri("r2")), "invalid"),
    ]:
        assert refused(reply)[0] == code
    assert (lab.counter, heard) == (counter, [])


def test_a_replay_says_whether_it_was_shown_only_to_one_who_may_see(
    lab: Lab, heard: list[Signal]
) -> None:
    """ADR 0012, point 5: the caller held the grant when the command was applied and
    holds it now."""

    def command() -> Command:
        target = Target(uri=lab.uri("r1"))
        return Command(
            protocol=1,
            id=new_ulid(),
            op="workspace.focus",
            targets=[target],
            args={},
        )

    def send(sent: Command, actor: Actor = ONE) -> tuple[str | None, bool]:
        result = lab.commands.execute(lab.project, sent, actor, can_wait=False).result
        assert result.status == "applied", result.error
        return result.effect, result.replayed

    lab.sighted.add("s1")
    seeing = command()
    assert send(seeing) == ("asked", False)
    lab.sighted.clear()
    assert send(seeing) == (None, True)
    blind = command()
    assert send(blind) == (None, False)
    lab.sighted.add("s1")
    assert send(seeing) == ("asked", True)
    assert send(blind) == (None, True)

    def asked_after(actor: Actor) -> str | None:
        found = lab.commands.status(lab.project, seeing.id, actor)
        assert found is not None
        return found.result.effect

    assert (asked_after(PERSON), asked_after(ONE)) == ("asked", "asked")
    lab.sighted.clear()
    assert (asked_after(PERSON), asked_after(ONE)) == ("asked", None)
    assert len(heard) == 2  # a replay asks nobody again


# Follow -----------------------------------------------------------------------------


def test_the_person_follows_a_session_or_none_and_pauses(lab: Lab) -> None:
    def switches() -> tuple[str | None, bool]:
        return state(lab).follow_agent, state(lab).follow_paused

    counter = lab.counter
    assert done(follow(lab, PERSON, session="s1")) == "set"
    done(follow(lab, PERSON, paused=True))
    assert switches() == ("s1", True)
    done(follow(lab, PERSON, session="s2"))
    assert switches() == ("s2", True)  # what is left out stays
    done(follow(lab, PERSON, paused=False))
    assert switches() == ("s2", False)
    done(follow(lab, PERSON, session=None))
    assert (switches(), lab.counter) == ((None, False), counter + 5)
    done(follow(lab, PERSON, session=None))
    assert lab.counter == counter + 5  # nothing changed


@pytest.mark.parametrize(
    "args",
    [
        {},
        {"paused": None},
        {"session": ""},
        {"session": "s" * 201},
        {"session": 1},
        {"paused": "no"},
        {"agent": "s1"},
    ],
)
def test_what_follow_does_not_take(lab: Lab, args: dict[str, Any]) -> None:
    counter = lab.counter
    assert refused(follow(lab, PERSON, **args))[0] == "invalid"
    assert (
        refused(
            lab.send(PERSON, "workspace.follow", lab.uri("r1"), args={"session": "s1"})
        )[0]
        == "invalid"
    )
    assert lab.counter == counter


def test_follow_is_the_persons_and_highlight_is_anyones(lab: Lab) -> None:
    """ADR 0006, section 4: no preset holds a view operation back, and ``follow`` is the
    person's alone."""
    settings = Settings(lab.project.uuid, preset="full")
    operations = view_operations(lab.sighted.__contains__, lab.has_ended)
    lab.commands = Commands(policy_gate(settings), {}, operations)
    for actor in (ONE, LOCAL):
        assert refused(follow(lab, actor, session="s1"))[0] == "denied"
    done(follow(lab, PERSON, session="s1"))
    settings.preset = "read-only"
    for actor in (PERSON, LOCAL, ONE):
        done(highlight(lab, actor, "r1"))
        done(focus(lab, actor, "r1"))


# Highlights -------------------------------------------------------------------------


def test_a_highlight_is_a_signal_and_changes_nothing(
    lab: Lab, heard: list[Signal]
) -> None:
    done(lab.open(PERSON, "r2"))
    before = state(lab)
    for actor in (PERSON, ONE):
        reply = highlight(lab, actor, "r1/region/1-3", "r2")
        assert done(reply) == "highlighted"
        signal = heard[-1]
        assert (signal.kind, signal.actor, signal.refs) == (
            "highlight",
            actor,
            reply.result.refs,
        )
        assert [ref.uri.split("?")[0] for ref in signal.refs] == [
            lab.uri("r1/region/1-3"),
            lab.uri("r2"),
        ]
    assert state(lab) == before


def test_what_a_highlight_takes(lab: Lab, heard: list[Signal]) -> None:
    done(highlight(lab, ONE, *["r1"] * HIGHLIGHT_CAP))
    heard.clear()
    for reply, code in [
        (highlight(lab, ONE), "invalid"),
        (highlight(lab, ONE, *["r1"] * (HIGHLIGHT_CAP + 1)), "invalid"),
        (highlight(lab, ONE, "r1", "r99"), "not_found"),
    ]:
        assert refused(reply)[0] == code
    assert heard == []


# The stream -------------------------------------------------------------------------


@pytest.mark.parametrize(
    "who, told",
    [(PERSON, True), (LOCAL, True), (ONE, False), (TWO, False)],
)
def test_signals_go_to_the_person_and_local_only(
    projects: Projects,
    lab: Lab,
    monkeypatch: pytest.MonkeyPatch,
    who: Actor,
    told: bool,
) -> None:
    """ADR 0012, point 5. A session that holds ``workspace.view`` is sent none either."""
    app = application(projects, lambda: Reader(who, lambda: True))
    with served(app, monkeypatch) as at:
        path = events(lab.project.project_id, 0, lab.project.store.lineage)
        stream = Listening(at, path)
        assert stream.event(states=True)["event"] == "revision"
        while stream.event(states=True)["event"] != "state":
            pass
        reply = highlight(lab, ONE, "r1")
        if told:  # at once, though no state changed
            sent = stream.event(states=True)
            assert sent["event"] == "signal"
            assert Signal.model_validate_json(sent["data"]) == Signal(
                kind="highlight", actor=ONE, refs=reply.result.refs
            )
        done(lab.open(PERSON, "r2"))  # a state, which every reader is sent
        assert stream.event(states=True)["event"] == "state"
        stream.close()


def test_a_client_that_does_not_take_its_signals_loses_the_oldest(lab: Lab) -> None:
    def signal(number: int) -> Signal:
        ref = ResourceRef(uri=lab.uri(f"r{number}"))
        return Signal(kind="highlight", actor=ONE, refs=[ref])

    async def waited() -> tuple[list[str], list[Signal]]:
        with ChangeFeed().waiter(hears=True) as waiter:
            waiter.listen(lab.project.store)
            for number in range(SIGNALS_KEPT + 5):
                lab.project.store.signal(signal(number + 1))
            taken = [each.refs[0].uri.rsplit("/", 1)[1] for each in waiter.take()]
        lab.project.store.signal(signal(1))  # nobody listens any more
        return taken, waiter.take()

    taken, after = asyncio.run(waited())
    assert taken == [f"r{n}" for n in range(6, SIGNALS_KEPT + 6)]
    assert after == []
