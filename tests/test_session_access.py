"""What a session's token opens and what it does not (ADR 0006, sections 4 and 7; F02,
criterion 3).

The routes of version 2's projects are not in the released application yet, so these tests
put them on one of their own behind the service's authentication and policy gate. Version
1's routes and ``/health`` are tried on the released application itself.
"""

import asyncio
import hashlib
import http.client
import json
import logging
import os
import re
import secrets
import subprocess
import sys
import threading
import time
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

import pytest
import uvicorn
from fastapi import APIRouter, FastAPI, Request
from fastapi.testclient import TestClient
from leaks import Canary, assert_absent
from starlette.routing import compile_path
from test_service_secret import routes
from test_workspace_changes_api import (
    Listening,
    answer,
    changes,
    commit,
    events,
    served,
    until,
)
from test_workspace_commands_api import body, make, no_hazard

from isd_studio import agent_api, caller, runtime, service_secret, workspace
from isd_studio.arrays_api import arrays_router
from isd_studio.changes_api import changes_router
from isd_studio.commands_api import Caller, command_router
from isd_studio.figures_api import figures_router
from isd_studio.files_api import files_router
from isd_studio.policy import v1
from isd_studio.policy.model import Grant, SessionRecord, Snapshot
from isd_studio.policy.operations import OPERATIONS as POLICY_OPERATIONS
from isd_studio.policy.state import VIEW
from isd_studio.reads_api import reads_router
from isd_studio.sequences_api import sequences_router
from isd_studio.session_tokens import LIFETIME, holder_proof
from isd_studio.structures_api import structures_router
from isd_studio.tables_api import tables_router
from isd_studio.text_api import text_router
from isd_studio.workspace.commands import Commands
from isd_studio.workspace.feed import ChangeFeed
from isd_studio.workspace.gate import policy_gate
from isd_studio.workspace.operations import OPERATIONS
from isd_studio.workspace.projects import Projects
from isd_studio.workspace.registry import RegistryBusy
from isd_studio.workspace.words import say
from isd_workspace_protocol import ResourceRef

SERVICE, DESKTOP = secrets.token_hex(32), secrets.token_hex(32)
ADDRESS = "http://127.0.0.1:4100"
REFUSAL = (401, {"detail": runtime.REFUSED}, "Bearer")
from isd_workspace_protocol import Actor

LOCAL = Actor(kind="local")


class Studio:
    """Two projects, a session in each and a composition of the service around them."""

    def __init__(self, projects: Projects) -> None:
        self.projects = projects
        self.number, self.uuid, self.dataset = make(projects)
        self.other_number, self.other_uuid, _ = make(projects)
        self.now = 1000.0
        self.records: dict[str, SessionRecord] = {}
        self.unreadable: frozenset[str] = frozenset()
        self.record("s1", self.uuid)
        self.record("s2", self.other_uuid)
        self.sessions = caller.Sessions.of(
            ADDRESS,
            projects.registry,
            lambda: Snapshot(self.records, unreadable=self.unreadable),
        )
        self.sessions.tokens._clock = lambda: self.now
        self.app = self._composed()

    def record(
        self,
        session: str,
        project: str,
        preset: str = "project",
        closed: bool = False,
        grants: frozenset[Grant] = frozenset(),
    ) -> None:
        self.records[session] = SessionRecord(
            session, project, preset, grants, closed=closed
        )

    def token(self, session: str = "s1") -> str:
        project = ResourceRef(uri=f"isd://{self.records[session].project}/")
        made = asyncio.run(self.sessions.tokens.mint(session, project))
        return made.token.get_secret_value()

    def _composed(self) -> FastAPI:
        app = FastAPI(dependencies=[v1.GATE])
        app.state.service_secret, app.state.desktop_secret = SERVICE, DESKTOP
        app.state.sessions = self.sessions
        app.state.changes = ChangeFeed()

        def sender(request: Request) -> Caller:
            return Caller(request.state.actor, True)

        commands = Commands(policy_gate(self.sessions.snapshot), OPERATIONS)
        app.include_router(command_router(commands, self.projects, sender))
        app.include_router(changes_router(self.projects, caller.reader))
        app.include_router(reads_router(self.projects, caller.reader))
        app.include_router(structures_router(self.projects, caller.reader))
        app.include_router(arrays_router(self.projects, caller.reader))
        app.include_router(sequences_router(self.projects, caller.reader))
        app.include_router(figures_router(self.projects, caller.reader))
        app.include_router(tables_router(self.projects, caller.reader))
        app.include_router(text_router(self.projects, caller.reader))
        app.include_router(files_router(self.projects, caller.reader))
        app.include_router(caller.session_router())
        app.add_middleware(runtime.RequireSecret)
        return app


@pytest.fixture
def studio(private_data_directory: Path) -> Iterator[Studio]:
    projects = Projects(private_data_directory, port=4100, detector=no_hazard)
    yield Studio(projects)
    projects.close()


def bearer(credential: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {credential}"}


def asked(
    client: TestClient, method: str, path: str, credential: str, **sent: Any
) -> tuple[int, Any, str | None]:
    reply = client.request(method, path, headers=bearer(credential), **sent)
    return reply.status_code, reply.json(), reply.headers.get("www-authenticate")


def routes_of(project: object) -> list[tuple[str, str]]:
    """Every listed route that names a project, for ``project``."""
    return [
        (method, path.format(project=project, command_id="0" * 26))
        for method, path in caller.TOKEN_ROUTES
        if "{project}" in path
    ]


def test_a_token_opens_its_own_projects_routes(studio: Studio) -> None:
    client = TestClient(studio.app)
    token = studio.token()
    for name in (studio.uuid, studio.number):
        status, said, _ = asked(
            client, "GET", f"/workspace/projects/{name}/changes?after=0", token
        )
        assert status == 200 and said["revisions"], said
    who = asked(client, "GET", "/session", token)
    expected = {"session": "s1", "project": studio.uuid, "project_id": studio.number}
    assert who[:2] == (200, expected)


def test_a_token_reads_the_state_as_its_session(studio: Studio) -> None:
    thing = {"uri": f"isd://{studio.uuid}/artifact/1"}
    with studio.projects.get(studio.number).store.change_state() as change:
        change.put("focus", thing)
        change.put("open", [{"ref": thing, "viewer": "figure"}])
    client = TestClient(studio.app)
    token = studio.token()
    for name in (studio.uuid, studio.number):
        path = f"/workspace/projects/{name}/state"
        status, said, _ = asked(client, "GET", path, token)
        # the person's, which a session without ``workspace.view`` is not shown
        assert (status, said["focus"], said["open"]) == (200, None, []), said
    status, said, _ = asked(client, "GET", path, SERVICE)
    assert (status, len(said["open"])) == (200, 1), said


def test_a_session_is_asked_about_its_view_at_every_read(studio: Studio) -> None:
    thing = {"uri": f"isd://{studio.uuid}/artifact/1"}
    with studio.projects.get(studio.number).store.change_state() as change:
        change.put("focus", thing)
    client = TestClient(studio.app)
    token = studio.token()
    path = f"/workspace/projects/{studio.number}/state"

    def focus() -> Any:
        status, said, _ = asked(client, "GET", path, token)
        assert status == 200, said
        return said["focus"]

    assert focus() is None
    studio.record("s1", studio.uuid, grants=frozenset({VIEW}))
    assert focus()["uri"] == thing["uri"]
    studio.record("s1", studio.uuid)  # withdrawn
    assert focus() is None


def test_a_session_has_ended_where_its_project_has_no_record_of_it(
    studio: Studio,
) -> None:
    ended = studio.sessions.ended
    assert not ended(studio.uuid, "s1")
    assert ended(studio.other_uuid, "s1")  # as a copy sees its original's session
    assert ended(studio.uuid, "never-there")
    studio.record("s1", studio.uuid, closed=True)
    assert ended(studio.uuid, "s1")
    forget_the_view(studio)
    assert not ended(studio.uuid, "s1")  # not known, so nothing of it is removed


class Asking(Listening):
    """A stream that a token's holder has open."""

    def __init__(self, port: int, path: str, token: str) -> None:
        self.connection = http.client.HTTPConnection("127.0.0.1", port, timeout=30)
        self.connection.request("GET", path, headers=bearer(token))
        self.reply = self.connection.getresponse()


def forget_the_view(studio: Studio) -> None:
    del studio.records["s1"]
    studio.unreadable = frozenset({studio.uuid})


ENDINGS: dict[str, tuple[Any, int, str]] = {
    "revoked": (
        lambda s: s.record("s1", s.uuid, closed=True),
        401,
        "denied_session_closed",
    ),
    "its token ended": (
        lambda s: s.sessions.tokens.end("s1"),
        401,
        "denied_session_closed",
    ),
    "lapsed": (
        lambda s: setattr(s, "now", s.now + LIFETIME),
        401,
        "denied_session_closed",
    ),
    "its settings unreadable": (forget_the_view, 403, "denied_settings_unreadable"),
}


@pytest.mark.parametrize("how", sorted(ENDINGS))
def test_what_waits_sends_nothing_read_after_the_token_stops_standing(
    studio: Studio, monkeypatch: pytest.MonkeyPatch, how: str
) -> None:
    end, status, word = ENDINGS[how]
    project = studio.projects.get(studio.number)
    now = project.store.snapshot()
    token = studio.token()
    with served(studio.app, monkeypatch) as at:
        path = events(studio.number, now.rev, now.lineage)
        stream = Asking(at.port, path, token)
        assert stream.event(states=True)["event"] == "state"
        poll = http.client.HTTPConnection("127.0.0.1", at.port, timeout=30)
        query = changes(studio.number, now.rev, lineage=now.lineage, wait=25)
        poll.request("GET", query, headers=bearer(token))
        until(lambda: at.waiting == 2)
        end(studio)
        commit(project)  # wakes both, which read it and may not send it
        assert answer(poll) == (status, {"detail": say(word)})
        assert stream.next() is None  # ended, with nothing more
        stream.close()


def test_a_command_is_decided_as_the_sessions(studio: Studio) -> None:
    client = TestClient(studio.app)
    path = f"/workspace/projects/{studio.uuid}/commands"
    studio.record("s1", studio.uuid, preset="read-only")
    status, said, _ = asked(
        client, "POST", path, studio.token(), json=body(studio.dataset)
    )
    assert (status, said["error"]["code"]) == (403, "denied"), said
    assert "read" in said["error"]["message"]


def test_another_sessions_command_answers_as_if_it_were_not_there(
    studio: Studio,
) -> None:
    client = TestClient(studio.app)
    studio.record("s3", studio.uuid)  # a second session of the same project
    path = f"/workspace/projects/{studio.uuid}/commands"
    sent = body(studio.dataset)
    mine, theirs = studio.token(), studio.token("s3")
    assert asked(client, "POST", path, mine, json=sent)[0] == 200
    assert asked(client, "GET", f"{path}/{sent['id']}", mine)[0] == 200

    def answer(
        method: str, at: str, token: str, **said: Any
    ) -> tuple[int, bytes, list[tuple[str, str]]]:
        reply = client.request(method, at, headers=bearer(token), **said)
        return reply.status_code, reply.content, sorted(reply.headers.items())

    # read: as for an ID that the project does not have
    unknown = answer("GET", f"{path}/{body(studio.dataset)['id']}", theirs)
    assert unknown[0] == 404
    assert answer("GET", f"{path}/{sent['id']}", theirs) == unknown
    # sent again: as for an ID that is used, by its own sender for something else
    used = answer("POST", path, mine, json={**sent, "args": {"label": "another"}})
    assert used[0] == 422
    assert answer("POST", path, theirs, json=sent) == used


def test_only_the_desktop_answers_a_waiting_command(studio: Studio) -> None:
    client = TestClient(studio.app)
    studio.record("s1", studio.uuid, preset="ask")
    token = studio.token()
    path = f"/workspace/projects/{studio.uuid}/commands"
    sent = body(studio.dataset)
    assert asked(client, "POST", path, token, json=sent)[0] == 202
    decision = f"{path}/{sent['id']}/decision"
    yes = {"allow": True}
    assert asked(client, "POST", decision, token, json=yes) == REFUSAL
    assert asked(client, "POST", decision, SERVICE, json=yes)[0] == 403
    status, said, _ = asked(client, "POST", decision, DESKTOP, json=yes)
    assert (status, said["status"]) == (200, "applied"), said
    assert asked(client, "GET", f"{path}/{sent['id']}", token)[1]["status"] == "applied"


def test_another_projects_token_is_refused_like_an_unknown_one(studio: Studio) -> None:
    client = TestClient(studio.app)
    theirs = studio.token("s2")
    unknown = f"ist1.{'0' * 16}.{'0' * 64}"
    for name in (
        studio.uuid,
        studio.number,
        f"000{studio.number}",
        "00000000-0000-4000-8000-000000000000",
        "999999",
        "nothing",
    ):
        for method, path in routes_of(name):
            for credential in (theirs, unknown):
                assert asked(client, method, path, credential) == REFUSAL, path


def reads_of(name: object, ref: str) -> list[tuple[str, dict[str, str]]]:
    """The three reads of the project that the path names, asking about ``ref``."""
    at = f"/workspace/projects/{name}"
    return [
        (f"{at}/resolve", {"q": ref}),
        (f"{at}/resource", {"ref": ref}),
        (f"{at}/resources", {"kind": "dataset"}),
    ]


def test_a_token_reads_its_own_projects_resources(studio: Studio) -> None:
    client = TestClient(studio.app)
    studio.record("s1", studio.uuid, preset="read-only")  # no preset holds a read back
    token = studio.token()
    said = []
    for name in (studio.uuid, studio.number):
        for path, params in reads_of(name, studio.dataset):
            status, answer, _ = asked(client, "GET", path, token, params=params)
            assert status == 200, (path, answer)
            said.append(answer)
    resolved, got, listed = said[:3]
    assert [match["state"] for match in resolved["matches"]] == ["current"]
    assert got["info"]["kind"] == "dataset"
    assert [entry["ref"]["uri"] for entry in listed["items"]] == [studio.dataset]


def test_the_reads_refuse_another_projects_token_and_an_ended_one(
    studio: Studio,
) -> None:
    client = TestClient(studio.app)
    token, theirs = studio.token(), studio.token("s2")

    def refused(credential: str) -> None:
        for path, params in reads_of(studio.uuid, studio.dataset):
            answer = asked(client, "GET", path, credential, params=params)
            assert answer == REFUSAL, path

    refused(theirs)
    asyncio.run(studio.sessions.tokens.revoke("s1"))
    refused(token)


def test_a_reference_into_another_project_reads_as_nothing_there(
    studio: Studio,
) -> None:
    client = TestClient(studio.app)
    other = f"isd://{studio.other_uuid}/dataset/1"
    at = f"/workspace/projects/{studio.uuid}"
    token = studio.token()
    status, said, _ = asked(
        client, "GET", f"{at}/resource", token, params={"ref": other}
    )
    assert status == 404, said
    status, said, _ = asked(client, "GET", f"{at}/resolve", token, params={"q": other})
    assert [match["state"] for match in said["matches"]] == ["unresolved"], said


def test_a_refused_token_opens_and_migrates_nothing(
    studio: Studio, monkeypatch: pytest.MonkeyPatch
) -> None:
    old = workspace.create_project("Old", actor=LOCAL)[
        "id"
    ]  # version 1's, in no list yet
    client = TestClient(studio.app)
    token = studio.token()
    opened: list[object] = []
    for name in ("get", "use"):
        monkeypatch.setattr(studio.projects, name, opened.append)
    for project in (old, studio.other_number, studio.other_uuid):
        for method, path in routes_of(project):
            assert asked(client, method, path, token) == REFUSAL, path
    assert opened == []
    assert studio.projects.registry.entry(int(str(old))) is None


def test_a_token_that_no_longer_stands_is_refused_at_the_door(studio: Studio) -> None:
    client = TestClient(studio.app)

    def status(token: str) -> int:
        return asked(client, "GET", "/session", token)[0]

    token = studio.token()
    assert status(token) == 200
    studio.record("s1", studio.uuid, closed=True)
    assert status(token) == 401
    studio.record("s1", studio.uuid)
    studio.now += LIFETIME
    assert status(token) == 401
    token = studio.token()
    asyncio.run(studio.sessions.tokens.revoke("s1"))
    assert status(token) == 401
    for method, path in routes_of(studio.uuid):
        assert asked(client, method, path, token) == REFUSAL, path
    token = studio.token()
    studio.projects.forget(studio.number)
    assert status(token) == 401


def test_one_credential_at_a_time(studio: Studio) -> None:
    client = TestClient(studio.app)
    token = studio.token()
    for second in (SERVICE, DESKTOP, token):
        both = [
            ("Authorization", f"Bearer {token}"),
            ("Authorization", f"Bearer {second}"),
        ]
        assert client.get("/session", headers=both).status_code == 401
    # and a secret is not a token: nobody's session is its to say
    for secret in (SERVICE, DESKTOP):
        status, said, _ = asked(client, "GET", "/session", secret)
        assert status == 403, said


def version_2_routers() -> list[APIRouter]:
    """The routers that the released application does not include yet."""
    nothing: Any = None  # the routers are only read
    return [
        command_router(nothing, nothing, nothing),
        changes_router(nothing, lambda: nothing),
        reads_router(nothing, lambda: nothing),
        structures_router(nothing, lambda: nothing),
        arrays_router(nothing, lambda: nothing),
        sequences_router(nothing, lambda: nothing),
        figures_router(nothing, lambda: nothing),
        tables_router(nothing, lambda: nothing),
        text_router(nothing, lambda: nothing),
        files_router(nothing, lambda: nothing),
        caller.session_router(),
        agent_api.agent_router(nothing, nothing),
    ]


def test_every_route_of_a_project_is_listed_for_tokens_in_one_place() -> None:
    listed = set(caller.TOKEN_ROUTES)
    served = {
        route for router in version_2_routers() for route in routes(router.routes)
    }
    assert served <= listed | CLOSED
    # and the policy gate has a row for each, under the same name
    assert set(v1.PROJECT_ROUTES) | v1.BY_THE_COMMAND == listed | (served & CLOSED)
    assert not set(v1.PROJECT_ROUTES) & v1.BY_THE_COMMAND
    assert all("{project}" in path or path == "/session" for _, path in listed)


# Closed to session tokens, each by name. A new route goes here or into
# ``caller.TOKEN_ROUTES``: whoever adds it has to say which.
CLOSED = frozenset(
    {
        ("GET", "/agent/providers"),
        ("GET", "/agent/projects/{project}/sessions"),
        ("POST", "/agent/projects/{project}/sessions"),
        ("POST", "/agent/projects/{project}/sessions/withdraw"),
        ("POST", "/agent/projects/{project}/sessions/{session_id}/name"),
        ("POST", "/agent/projects/{project}/sessions/{session_id}/resume"),
        ("POST", "/agent/projects/{project}/sessions/{session_id}/open"),
        ("GET", "/agent/sessions/{session_id}"),
        ("GET", "/agent/sessions/{session_id}/events"),
        ("GET", "/agent/sessions/{session_id}/session-approvals"),
        ("POST", "/agent/sessions/{session_id}/messages"),
        ("DELETE", "/agent/sessions/{session_id}/held/{message_id}"),
        ("POST", "/agent/sessions/{session_id}/interrupt"),
        ("POST", "/agent/sessions/{session_id}/approvals/{approval_id}"),
        (
            "DELETE",
            "/agent/sessions/{session_id}/session-approvals/{session_approval_id}",
        ),
        ("POST", "/agent/sessions/{session_id}/configure"),
        ("POST", "/agent/sessions/{session_id}/fork"),
        ("POST", "/agent/sessions/{session_id}/close"),
        ("GET", "/workspace/projects/{project}/array"),
        ("GET", "/workspace/projects/{project}/arrays"),
        ("GET", "/workspace/projects/{project}/figure"),
        ("GET", "/workspace/projects/{project}/files"),
        ("GET", "/workspace/projects/{project}/picture"),
        ("GET", "/workspace/projects/{project}/sequences"),
        ("GET", "/workspace/projects/{project}/sequences/find"),
        ("GET", "/workspace/projects/{project}/structure"),
        ("GET", "/workspace/projects/{project}/table"),
        ("GET", "/workspace/projects/{project}/text"),
        ("GET", "/workspace/projects/{project}/versions"),
        ("GET", "/atlas"),
        ("GET", "/atlas/features"),
        ("POST", "/bench/metrics"),
        ("GET", "/bench/projects/{project_id}/probes/{artifact_id}"),
        ("GET", "/bench/projects/{project_id}/reports/{artifact_id}"),
        ("POST", "/bench/splits"),
        ("GET", "/credentials"),
        ("DELETE", "/credentials/anthropic-api-key"),
        ("PUT", "/credentials/anthropic-api-key"),
        ("GET", "/devices"),
        ("GET", "/jobs"),
        ("POST", "/jobs"),
        ("GET", "/jobs/{job_id}"),
        ("POST", "/jobs/{job_id}/cancel"),
        ("GET", "/models"),
        ("GET", "/models/heads"),
        ("GET", "/models/workflows"),
        ("GET", "/openapi.json"),
        ("HEAD", "/openapi.json"),
        ("GET", "/operations"),
        ("GET", "/permissions/projects/{project}"),
        ("PATCH", "/permissions/projects/{project}"),
        ("PATCH", "/permissions/projects/{project}/sessions/{session_id}"),
        ("DELETE", "/permissions/projects/{project}/sessions/{session_id}"),
        ("PUT", "/permissions/projects/{project}/trust"),
        ("DELETE", "/permissions/projects/{project}/trust"),
        ("POST", "/permissions/projects/{project}/external-sessions"),
        ("POST", "/permissions/projects/{project}/start-again"),
        ("POST", "/predictions"),
        ("GET", "/providers/riboloop"),
        ("GET", "/status"),
        ("GET", "/workspace/projects"),
        ("POST", "/workspace/projects"),
        ("GET", "/workspace/projects/{project_id}"),
        ("POST", "/workspace/projects/{project_id}/datasets"),
        ("GET", "/workspace/projects/{project_id}/datasets/{dataset_id}/records"),
        ("POST", "/workspace/projects/{project_id}/experiments"),
        # the person's answer to a command that waits
        ("POST", "/workspace/projects/{project}/commands/{command_id}/decision"),
    }
)


def test_every_route_of_the_application_is_decided_for_tokens(
    studio: Studio, released: TestClient
) -> None:
    served = set(routes(runtime.app.routes))
    for router in version_2_routers():
        served |= set(routes(router.routes))
    listed = set(caller.TOKEN_ROUTES)
    needs_nothing = {route for route in served if route[1] in runtime.OPEN_ROUTES}
    undecided = served - listed - CLOSED - needs_nothing
    assert not undecided, (
        "say whether a session's token may call each: caller.TOKEN_ROUTES, or CLOSED"
    )
    assert not CLOSED & listed
    assert not CLOSED - served, "these are no longer served"
    token = studio.token()
    for method, path in sorted(CLOSED):
        concrete = re.sub(r"\{[^}]+\}", str(studio.number), path)
        reply = released.request(method, concrete, headers=bearer(token))
        assert reply.status_code == 401, (method, path)


def test_a_listed_route_that_names_no_project_opens_to_nobody(
    studio: Studio, monkeypatch: pytest.MonkeyPatch
) -> None:
    pattern = compile_path("/workspace/projects/{project_id}/datasets")[0]
    monkeypatch.setattr(caller, "_PATTERNS", (("GET", pattern),))
    path = f"/workspace/projects/{studio.number}/datasets"
    assert studio.sessions.admit("GET", path, studio.token()) is None


def test_the_policy_knows_what_each_listed_route_does() -> None:
    assert set(v1.PROJECT_ROUTES.values()) <= set(POLICY_OPERATIONS)


def test_a_route_added_later_is_closed_to_tokens(studio: Studio) -> None:
    @studio.app.get("/workspace/projects/{project}/added-later")
    def added_later(project: str) -> str:
        return "private"

    client = TestClient(studio.app)
    token = studio.token()
    for path in (
        f"/workspace/projects/{studio.uuid}/added-later",
        f"/workspace/projects/{studio.uuid}/changes/",
        "/openapi.json",
        "/anything",
    ):
        assert asked(client, "GET", path, token) == REFUSAL, path
    assert asked(client, "DELETE", "/session", token) == REFUSAL


def test_a_list_of_projects_that_cannot_be_read_lets_no_token_in(
    studio: Studio, monkeypatch: pytest.MonkeyPatch
) -> None:
    def busy(uuid: str) -> None:
        raise RegistryBusy("registry_busy", detail="held")

    client = TestClient(studio.app)
    token = studio.token()
    monkeypatch.setattr(studio.sessions.registry, "by_uuid", busy)
    status, said, _ = asked(client, "GET", "/session", token)
    assert (status, said) == (503, {"detail": runtime.CANNOT_CHECK})


def test_health_answers_without_a_proof_where_it_cannot_look(
    studio: Studio, released: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    def busy(uuid: str) -> None:
        raise RegistryBusy("registry_busy", detail="held")

    token_id = studio.token().split(".")[1]
    monkeypatch.setattr(studio.sessions.tokens, "_forgets", busy)
    headers = {
        service_secret.CHALLENGE_HEADER: "0" * 32,
        caller.TOKEN_ID_HEADER: token_id,
    }
    reply = released.get("/health", headers=headers)
    assert (reply.status_code, set(reply.json())) == (200, {"status", "service"})


# -- the released application


def serve_with(studio: Studio, monkeypatch: pytest.MonkeyPatch) -> None:
    """Have the released application take ``studio``'s tokens, for one test."""
    # by its mapping: undoing a setattr on Starlette's State removes the attribute
    for name, value in (
        ("sessions", studio.sessions),
        ("service_secret", SERVICE),
        ("desktop_secret", DESKTOP),
    ):
        monkeypatch.setitem(runtime.app.state._state, name, value)


@pytest.fixture
def released(studio: Studio, monkeypatch: pytest.MonkeyPatch) -> Iterator[TestClient]:
    """The service's own application, with tokens to be taken, started and stopped."""
    serve_with(studio, monkeypatch)
    with TestClient(runtime.app, base_url=ADDRESS) as client:
        yield client


def held(folder: Path) -> dict[str, str]:
    """Each file of the data directory, by what is in it; the token files apart."""
    return {
        str(path.relative_to(folder)): hashlib.sha256(path.read_bytes()).hexdigest()
        for path in folder.rglob("*")
        if path.is_file() and path.parent.name != "sessions"
    }


def test_version_1s_routes_are_closed_to_a_live_token(
    studio: Studio, released: TestClient, private_data_directory: Path
) -> None:
    token = studio.token()
    assert released.get("/health").status_code == 200
    before = held(private_data_directory)
    served = [
        (method.upper(), path)
        for path, methods in runtime.app.openapi()["paths"].items()
        for method in methods
        if path != "/health"
    ]
    written = {
        "/workspace/projects": {"name": "By a token"},
        "/jobs": {"operation": "runtime.check_device", "device": "cpu"},
        "/workspace/projects/{project_id}/datasets": {
            "filename": "b.csv",
            "text": "id,sequence\nr1,ACGU\n",
        },
        "/workspace/projects/{project_id}/experiments": {
            "name": "By a token",
            "dataset_id": 1,
        },
    }
    assert set(written) <= {path for method, path in served if method == "POST"}
    for method, path in served:
        for project in (studio.number, studio.uuid):
            concrete = path.format(
                project=project,
                project_id=project,
                session_id="s1",
                job_id=1,
                dataset_id=1,
                artifact_id=1,
            )
            assert (
                asked(released, method, concrete, token, json=written.get(path))
                == REFUSAL
            ), (method, concrete)
    assert held(private_data_directory) == before


def test_health_proves_a_live_token_to_its_holder(
    studio: Studio, released: TestClient
) -> None:
    token = studio.token()
    token_id = token.split(".")[1]
    challenge = "0123456789abcdef" * 2

    def proof(token_id: str | None, challenge: str = challenge) -> object:
        headers = {service_secret.CHALLENGE_HEADER: challenge}
        if token_id is not None:
            headers[caller.TOKEN_ID_HEADER] = token_id
        return released.get("/health", headers=headers).json().get("proof")

    assert proof(token_id) == holder_proof(token, challenge)
    # the service's own proof is for who has its record, not for a token's holder
    assert proof(None) == service_secret.proof(SERVICE, challenge)
    assert proof("0" * 16) is None
    assert proof(token_id, "short") is None
    asyncio.run(studio.sessions.tokens.revoke("s1"))
    assert proof(token_id) is None


def test_the_service_sweeps_as_it_starts_and_ends_its_tokens_as_it_stops(
    studio: Studio, monkeypatch: pytest.MonkeyPatch, private_data_directory: Path
) -> None:
    token = studio.token()
    folder = private_data_directory / "run" / "sessions"
    ended = subprocess.Popen([sys.executable, "-c", "pass"])
    ended.wait()
    left = folder / f"{ended.pid}-{'a' * 16}.token"
    left.write_bytes(b"left")
    serve_with(studio, monkeypatch)
    with TestClient(runtime.app, base_url=ADDRESS):
        assert not left.exists()
        assert studio.sessions.tokens.check(token)
    assert studio.sessions.tokens.check(token) is None
    assert not list(folder.iterdir())


# -- what a token never reaches


@contextmanager
def serving(app: FastAPI) -> Iterator[int]:
    server = uvicorn.Server(
        uvicorn.Config(app, port=0, log_level="debug", ws="none", lifespan="off")
    )
    thread = threading.Thread(target=server.run)
    thread.start()
    try:
        deadline = time.monotonic() + 30
        while not server.started:
            assert thread.is_alive() and time.monotonic() < deadline
            time.sleep(0.01)
        yield server.servers[0].sockets[0].getsockname()[1]
    finally:
        server.should_exit = True
        thread.join()


def test_a_token_reaches_no_log_answer_event_or_argument(
    studio: Studio,
    private_data_directory: Path,
    caplog: pytest.LogCaptureFixture,
    capfd: pytest.CaptureFixture[str],
) -> None:
    caplog.set_level(logging.DEBUG)
    token, theirs = studio.token(), studio.token("s2")
    canaries = [Canary("token", value) for value in (token, theirs)]
    canaries += [
        Canary("secret", value.rpartition(".")[2]) for value in (token, theirs)
    ]
    own = f"/workspace/projects/{studio.uuid}"
    answers: list[object] = []
    with serving(studio.app) as port:

        def send(method: str, path: str, credential: str, sent: object = None) -> int:
            link = http.client.HTTPConnection("127.0.0.1", port, timeout=30)
            try:
                raw = None if sent is None else json.dumps(sent)
                headers = {**bearer(credential), "Content-Type": "application/json"}
                link.request(method, path, body=raw, headers=headers)
                reply = link.getresponse()
                answers.append(f"{reply.status} {reply.getheaders()} {reply.read()!r}")
                return reply.status
            finally:
                link.close()

        command = body(studio.dataset)
        assert send("POST", f"{own}/commands", token, command) in (200, 202, 403)
        assert send("GET", f"{own}/commands/{command['id']}", token) == 200
        assert send("GET", f"{own}/changes?after=0", token) == 200
        assert send("GET", "/session", token) == 200
        assert send("POST", f"{own}/commands", token, {"protocol": 1}) == 422
        assert send("GET", f"{own}/changes?after=-1", token) == 422
        assert send("GET", f"{own}/changes?after=0", theirs) == 401
        assert send("GET", f"{own}/nothing", token) == 401
        assert send("GET", "/session", token + "x") == 401
    out, err = capfd.readouterr()
    assert "GET /session" in out + err  # the access log was read
    assert_absent(
        canaries,
        answers=answers,
        records=list(caplog.records),
        stdout=out,
        stderr=err,
        arguments=[sys.argv, list(os.environ.values())],
        files=[
            path
            for path in private_data_directory.rglob("*")
            if path.is_file() and path.parent.name != "sessions"
        ],
    )
