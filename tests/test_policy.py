"""The permission policy: who may do what, and what the person is asked (ADR 0006).

The matrix is written out by hand, a row for each case, so that it says what the record
says and does not repeat how ``decide`` works it out.
"""

import asyncio
import json
import secrets
from collections.abc import Sequence
from pathlib import Path
from typing import Any

import pytest
from fastapi import APIRouter, Depends, FastAPI
from fastapi.testclient import TestClient
from test_service_secret import bearer, sidecar
from test_service_secret import call as request

from isd_agent_bridge.interface import Json
from isd_studio import runtime
from isd_studio.policy import v1
from isd_studio.policy.decide import decide, names_another_project
from isd_studio.policy.hook import authorize_hook
from isd_studio.policy.model import (
    PRESETS,
    Allow,
    Ask,
    Call,
    Decision,
    Deny,
    Grant,
    Maker,
    SessionRecord,
    Snapshot,
    TargetInfo,
)
from isd_studio.policy.operations import OPERATIONS
from isd_workspace_protocol import Actor, Command

PROJECT = "6f1e2a40-3c5b-4d7e-8a19-0b2c4d6e8f10"
ANOTHER = "0b2c4d6e-8f10-4a19-9d7e-3c5b6f1e2a40"

PERSON = Actor(kind="person")
LOCAL = Actor(kind="local")
STUDIO = Actor(kind="studio")
AGENT = Actor(kind="agent", session="s1")


def session(preset: str = "project", *grants: Grant, closed: bool = False) -> Snapshot:
    record = SessionRecord("s1", PROJECT, preset, frozenset(grants), closed=closed)
    return Snapshot({"s1": record})


def call(operation: str, actor: Actor = AGENT, **facts: Any) -> Call:
    facts.setdefault("project", PROJECT)
    facts.setdefault("project_known", True)
    return Call(actor=actor, operation=operation, **facts)


def made(maker: str, label: str | None = None) -> dict[str, Any]:
    """One target, as a call's facts: who wrote it and who set its label."""

    def who(name: str) -> Maker:
        if name == "own":
            return Maker("agent", "s1")
        if name == "other-agent":
            return Maker("agent", "s2")
        return Maker(name)  # type: ignore[arg-type]

    ref = f"isd://{PROJECT}/artifact/31"
    target = TargetInfo(ref, who(maker), who(label) if label else None)
    return {"targets": (target,)}


def said(decision: Decision) -> str:
    if isinstance(decision, Allow):
        return "yes"
    if isinstance(decision, Deny):
        return decision.reason
    return "ask " + decision.reason


# -- the matrix

YES = ("yes",) * 5
NOT_AGENTS = ("yes", *("not_for_agents",) * 4)
PERSONS = ("person_only",) * 5
WRITE = ("yes", "session_read_only", "ask preset_asks", "yes", "yes")


def asks(local: str, reason: str) -> tuple[str, ...]:
    """A consequential call by an agent with no grant, after ``local``'s answer."""
    return (local, "session_read_only", *(f"ask {reason}",) * 3)


OVERWRITES = "overwrites_other_actors_version"
REPLACES = asks(f"ask {OVERWRITES}", OVERWRITES)
# the agent's own version, which to ``local`` is someone else's
ITS_OWN = (f"ask {OVERWRITES}", "session_read_only", "ask preset_asks", "yes", "yes")

# operation, facts, then: local, and an agent under read-only, ask, project, full
MATRIX: list[tuple[str, dict[str, Any], tuple[str, ...]]] = [
    *(
        (name, {}, YES)
        for name in (
            "workspace.resolve",
            "workspace.get",
            "workspace.list",
            "workspace.state",
            "workspace.changes",
            "workspace.open",
            "workspace.close",
            "workspace.focus",
            "workspace.select",
            "workspace.highlight",
            "datasets.records",
            "jobs.list",
            "jobs.status",
            "jobs.result",
            "jobs.logs",
            "jobs.operations",
            "models.list",
            "models.heads",
            "models.workflows",
            "atlas.list",
            "atlas.features",
            "bench.split",
            "bench.metrics",
            "bench.probe",
            "bench.report",
            "artifacts.record_evidence",
        )
    ),
    ("providers.riboloop", {}, NOT_AGENTS),
    ("service.status", {}, NOT_AGENTS),
    ("agent.read", {}, NOT_AGENTS),
    ("agent.control", {}, PERSONS),
    ("service.devices", {}, NOT_AGENTS),
    ("predictions.compute", {}, NOT_AGENTS),
    ("projects.list", {}, NOT_AGENTS),
    ("projects.get", {}, NOT_AGENTS),
    ("projects.create", {}, NOT_AGENTS),
    ("projects.open", {}, NOT_AGENTS),
    ("projects.locate", {}, NOT_AGENTS),
    ("projects.rename", {}, NOT_AGENTS),
    ("projects.forget", {}, NOT_AGENTS),
    ("workspace.dismiss", {}, PERSONS),
    ("workspace.follow", {}, PERSONS),
    ("workspace.freeze", {}, PERSONS),
    ("approvals.decide", {}, PERSONS),
    ("credentials.status", {}, PERSONS),
    ("credentials.save", {}, PERSONS),
    ("credentials.remove", {}, PERSONS),
    ("permissions.read", {}, PERSONS),
    ("permissions.change", {}, PERSONS),
    # a change that does not say what it changes is taken to reach someone else's
    (
        "workspace.label",
        {},
        asks("ask changes_person_label", "changes_person_label"),
    ),
    ("artifacts.update", {}, REPLACES),
    ("artifacts.restore", {}, REPLACES),
    ("jobs.cancel", {}, asks("yes", "cancels_other_actors_job")),
    ("workspace.label", made("person", label="own"), WRITE),
    (
        "workspace.label",
        made("own", label="person"),
        asks("ask changes_person_label", "changes_person_label"),
    ),
    # the service secret's label: a script changes its own, and an agent asks
    (
        "workspace.label",
        made("own", label="local"),
        asks("yes", "changes_person_label"),
    ),
    ("artifacts.register", {}, WRITE),
    ("artifacts.create", {}, WRITE),
    ("experiments.create", {}, WRITE),
    ("artifacts.update", made("own"), ITS_OWN),
    ("artifacts.update", made("local"), asks("yes", OVERWRITES)),
    ("artifacts.update", made("person"), REPLACES),
    ("artifacts.restore", made("own"), ITS_OWN),
    ("artifacts.restore", made("local"), asks("yes", OVERWRITES)),
    ("artifacts.restore", made("person"), REPLACES),
    ("artifacts.remove", made("own"), asks("ask removes", "removes")),
    ("artifacts.export", {}, asks("ask exports", "exports")),
    ("datasets.import", {}, asks("yes", "outside_folder")),
    ("datasets.import", {"outside_folder": False}, WRITE),
    ("datasets.import", {"outside_folder": True}, asks("yes", "outside_folder")),
    ("jobs.submit", {}, asks("yes", "submits_job")),
    ("jobs.cancel", made("own"), WRITE),
    ("jobs.cancel", made("person"), asks("yes", "cancels_other_actors_job")),
]


@pytest.mark.parametrize(("operation", "facts", "expected"), MATRIX)
def test_local_and_an_agent_get_what_the_record_says(
    operation: str, facts: dict[str, Any], expected: tuple[str, ...]
) -> None:
    answers = [said(decide(call(operation, LOCAL, **facts), Snapshot()))]
    answers += [
        said(decide(call(operation, **facts), session(preset))) for preset in PRESETS
    ]
    assert tuple(answers) == expected


def test_the_matrix_has_every_operation() -> None:
    assert {operation for operation, _, _ in MATRIX} == set(OPERATIONS)


@pytest.mark.parametrize(("operation", "facts", "expected"), MATRIX)
def test_the_person_may_do_everything_and_studio_all_but_the_persons_own(
    operation: str, facts: dict[str, Any], expected: tuple[str, ...]
) -> None:
    assert said(decide(call(operation, PERSON, **facts), Snapshot())) == "yes"
    by_studio = said(decide(call(operation, STUDIO, **facts), Snapshot()))
    assert by_studio == ("person_only" if expected == PERSONS else "yes")


# -- what is not known


def test_what_is_not_known_is_refused() -> None:
    robot = Actor(kind="robot")
    for actor, operation, reason in (
        (robot, "workspace.get", "unknown_actor"),
        (PERSON, "workspace.erase", "unknown_operation"),
        (LOCAL, "", "unknown_operation"),
    ):
        assert decide(call(operation, actor), Snapshot()) == Deny(reason)
    for actor in (PERSON, LOCAL, STUDIO, AGENT):
        missing = call("workspace.get", actor, project_known=False)
        assert decide(missing, session()) == Deny("unknown_project")
    # a forgotten project is opened again, by the person or their scripts alone
    for name in ("projects.open", "projects.locate"):
        for actor, expected in ((PERSON, "yes"), (LOCAL, "yes"), (AGENT, None)):
            reopened = call(name, actor, project_known=False)
            assert said(decide(reopened, session())) == (expected or "unknown_project")


def test_what_the_service_leaves_out_does_not_allow() -> None:
    # a project that nothing vouched for is not known
    for actor in (LOCAL, AGENT):
        asked = Call(actor, "workspace.get", PROJECT)
        assert decide(asked, session()) == Deny("unknown_project")
    # and these two have no answer to fall back on
    with pytest.raises(TypeError):
        SessionRecord("s1", PROJECT, "full")  # type: ignore[call-arg]
    with pytest.raises(TypeError):
        TargetInfo("isd://p/artifact/1", Maker("person"))  # type: ignore[call-arg]


def test_an_agent_needs_an_open_session_and_its_project() -> None:
    read = call("workspace.get")
    assert decide(read, Snapshot()) == Deny("session_closed")
    assert decide(read, session(closed=True)) == Deny("session_closed")
    nowhere = call("workspace.get", project=None)
    assert decide(nowhere, session()) == Deny("no_project")
    # its own project, whatever its preset: authentication keeps it there, and so this does
    elsewhere = call("workspace.get", project=ANOTHER)
    assert decide(elsewhere, session("full")) == Deny("another_project")
    # and what no agent does is refused before the project is looked at
    for project in (None, PROJECT, ANOTHER):
        computed = call("predictions.compute", project=project)
        assert decide(computed, session("full")) == Deny("not_for_agents")
    # a preset that is not one of the four allows nothing
    assert decide(read, session("everything")) == Deny("unknown_preset")


# -- grants


def test_a_grant_covers_its_operation_and_its_scope_and_nothing_else() -> None:
    predict = Grant("jobs.submit", "models.predict")
    export = Grant("artifacts.export", "/figures")
    held = session("ask", predict, export, Grant("workspace.view"))
    for operation, scope, expected in (
        ("jobs.submit", "models.predict", "yes"),
        ("jobs.submit", "models.train_probe", "ask submits_job"),
        ("jobs.submit", None, "ask submits_job"),
        ("artifacts.export", "/figures", "yes"),
        ("artifacts.export", "/figures-2", "ask exports"),
        ("artifacts.export", "models.predict", "ask exports"),
    ):
        assert said(decide(call(operation, scope=scope), held)) == expected
    train = decide(call("jobs.submit", scope="models.train_probe"), held)
    assert isinstance(train, Ask)
    assert train.grant == Grant("jobs.submit", "models.train_probe")
    # no grant is in force under read-only
    read_only = session("read-only", predict)
    assert decide(call("jobs.submit", scope="models.predict"), read_only) == Deny(
        "session_read_only"
    )
    # and an operation that takes no grant is not pre-approved by one
    removal = session("project", Grant("artifacts.remove", "31"))
    refused = decide(call("artifacts.remove", scope="31"), removal)
    assert refused == Ask("artifacts.remove", (), "removes")


# -- whose work it is


@pytest.mark.parametrize(
    ("maker", "local", "agent"),
    [
        ("person", "ask", "ask"),
        ("local", "yes", "ask"),
        ("own", "ask", "yes"),
        ("other-agent", "ask", "ask"),
        ("job", "ask", "ask"),
        ("unknown", "ask", "ask"),
        # what the migration wrote is the person's own, to their scripts too
        ("migration", "yes", "ask"),
    ],
)
def test_replacing_someone_elses_version_is_asked_about(
    maker: str, local: str, agent: str
) -> None:
    for actor, expected in ((LOCAL, local), (AGENT, agent)):
        decision = decide(call("artifacts.update", actor, **made(maker)), session())
        assert said(decision).split()[0] == expected


@pytest.mark.parametrize(
    ("setter", "local", "agent"),
    [
        ("person", "ask", "ask"),
        ("migration", "ask", "ask"),
        ("unknown", "ask", "ask"),
        # under ``isd-studio serve`` the person is ``local``
        ("local", "yes", "ask"),
        ("own", "yes", "yes"),
        ("other-agent", "yes", "yes"),
    ],
)
def test_a_label_the_person_may_have_set_is_asked_about(
    setter: str, local: str, agent: str
) -> None:
    for actor, expected in ((LOCAL, local), (AGENT, agent)):
        asked = call("workspace.label", actor, **made("own", label=setter))
        assert said(decide(asked, session("project"))).split()[0] == expected


def test_a_request_to_the_person_names_what_it_is_about() -> None:
    decision = decide(call("artifacts.update", **made("person")), session())
    assert decision == Ask(
        "artifacts.update",
        (f"isd://{PROJECT}/artifact/31",),
        "overwrites_other_actors_version",
    )


def test_the_settings_of_a_decision_cannot_be_changed() -> None:
    records: dict[str, SessionRecord] = {}
    snapshot = Snapshot(records)
    records["s1"] = SessionRecord("s1", PROJECT, "full", closed=False)
    assert decide(call("workspace.get"), snapshot) == Deny("session_closed")
    with pytest.raises(TypeError):
        snapshot.sessions["s1"] = records["s1"]  # type: ignore[index]


# -- the reference check


def test_a_reference_to_another_project_is_found() -> None:
    own = f"isd://{PROJECT}/artifact/31"
    assert not names_another_project(PROJECT, [own, "isd:model/10M-Alpha"])
    for ref in (f"isd://{ANOTHER}/artifact/31", "isd://nowhere/artifact/31", "x"):
        assert names_another_project(PROJECT, [own, ref]), ref


# -- version 1's routes


def served() -> set[tuple[str, str]]:
    return {
        (method.upper(), path)
        for path, methods in runtime.app.openapi()["paths"].items()
        for method in methods
    }


def test_every_route_has_a_row_and_every_row_a_route() -> None:
    assert served() == set(v1.ROUTES) | v1.OUTSIDE
    assert set(v1.ROUTES.values()) <= set(OPERATIONS)
    # the gate is the application's, so a route in any router passes it
    assert [d.dependency for d in runtime.app.router.dependencies] == [v1.authorize]


# version 1's: the routes of the person's key are the person's alone
_PERSONS_ROUTES = ("credentials.", "permissions.")
VERSION_1 = {r: o for r, o in v1.ROUTES.items() if not o.startswith(_PERSONS_ROUTES)}


@pytest.mark.parametrize("kind", ["local", "person"])
@pytest.mark.parametrize(("route", "operation"), sorted(VERSION_1.items()))
def test_either_secret_still_does_what_version_1_did(
    route: tuple[str, str], operation: str, kind: str
) -> None:
    project = "1" if "{project_id}" in route[1] else None
    asked = Call(Actor(kind=kind), operation, project, project_known=True)
    assert decide(asked, Snapshot()) == Allow()


def test_a_route_without_a_row_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    service = FastAPI(dependencies=[Depends(v1.authorize)])

    @service.get("/health")
    def health() -> str:
        return "ok"

    @service.get("/status")
    def status() -> str:
        return "ok"

    @service.post("/status")
    def added_later() -> str:
        return "done"

    # a router's prefix is part of the path, so what is under it does not borrow the
    # row of the same path without the prefix
    later = APIRouter()

    @later.get("/status")
    def under_a_prefix() -> str:
        return "ok"

    @later.post("/jobs")
    def also_under_one() -> str:
        return "done"

    outer = APIRouter()
    outer.include_router(later, prefix="/inner")
    service.include_router(later, prefix="/v2")
    service.include_router(later, prefix="/projects/{project_id}")
    service.include_router(outer, prefix="/outer")

    @service.get("/models")
    def added_after_the_routers() -> str:
        return "ok"

    client = TestClient(service)
    assert client.get("/health").status_code == 200
    # no middleware has read a credential here: nothing is let through on a guess
    assert client.get("/status").status_code == 401
    service.dependency_overrides[v1.caller] = lambda: Actor(kind="local")
    for path in ("/status", "/models"):
        assert client.get(path).status_code == 200, path
    for method, path in (
        ("POST", "/status"),
        ("GET", "/v2/status"),
        ("POST", "/projects/p/jobs"),
        ("GET", "/outer/inner/status"),
    ):
        refused = client.request(method, path)
        assert refused.status_code == 403, path
        assert refused.json() == {"detail": "Studio's policy does not allow this."}
    # and the row for such a route is written with its whole path
    monkeypatch.setitem(v1.ROUTES, ("GET", "/v2/status"), "service.status")
    assert client.get("/v2/status").status_code == 200


def test_a_route_that_names_a_project_answers_for_itself_where_there_is_none() -> None:
    # the gate has read no list of projects; if it did not say the project is known, every
    # route that names one would be refused
    service = FastAPI(dependencies=[Depends(v1.authorize)])

    @service.get("/workspace/projects/{project_id}")
    def detail(project_id: int) -> int:
        return project_id

    service.dependency_overrides[v1.caller] = lambda: Actor(kind="local")
    assert TestClient(service).get("/workspace/projects/7").status_code == 200


# -- the bridge's hook


def test_the_running_service_asks_the_policy(tmp_path: Path) -> None:
    secret = secrets.token_hex(32)
    changed = (
        "from isd_studio.policy import v1\n"
        "del v1.ROUTES[('GET', '/models')]\n"
        # a call that "local" is asked about and the person is not
        "v1.ROUTES[('GET', '/atlas')] = 'artifacts.remove'"
    )
    with sidecar(tmp_path, secret, code=changed) as service:

        def ask(path: str, held: bool = True) -> tuple[int, Any]:
            headers = bearer(secret) if held else None
            status, _, raw = request(service.port, "GET", path, headers)
            return status, json.loads(raw)

        refused = {"detail": "Studio's policy does not allow this."}
        assert ask("/models") == (403, refused)
        # no version 1 route asks, and the gate refuses what would have to be asked;
        # the service secret is "local", which is why this one would
        assert ask("/atlas") == (403, refused)
        assert ask("/status")[0] == 200
        assert ask("/health", held=False)[0] == 200
        # without the secret the answer is the middleware's, which comes first
        assert ask("/models", held=False)[0] == 401


def test_the_hook_answers_what_decide_says() -> None:
    command = Command(protocol=1, id="01JF5Z8K3Q9V7M2N4P6R8T0W2Y", op="jobs.submit")
    targets: list[Json] = [{"uri": f"isd://{PROJECT}/dataset/7"}]
    seen: list[tuple[Command, Actor, Sequence[Json]]] = []

    def describe(command: Command, actor: Actor, targets: Sequence[Json]) -> Call:
        seen.append((command, actor, targets))
        return call(command.op, actor, scope="models.predict")

    held = [session("read-only")]
    authorize = authorize_hook(describe, lambda: held[0])

    async def answer() -> Json:
        return await authorize(command, AGENT, targets)

    assert asyncio.run(answer()) == {
        "decision": "deny",
        "reason": "session_read_only",
    }
    held[0] = session("project")
    assert asyncio.run(answer()) == {
        "decision": "ask",
        "operation": "jobs.submit",
        "targets": [],
        "reason": "submits_job",
        "grant": {"operation": "jobs.submit", "scope": "models.predict"},
    }
    held[0] = session("ask", Grant("jobs.submit", "models.predict"))
    assert asyncio.run(answer()) == {"decision": "allow"}
    assert seen[0] == (command, AGENT, targets)
