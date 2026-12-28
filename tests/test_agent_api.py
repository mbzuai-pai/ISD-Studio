"""The ``/agent/*`` routes and the stream of a session's events (ADR 0002, section 1),
served with the service's own credential check and policy gate, on the fake runtime."""

import asyncio
import http.client
import importlib
import json
import pkgutil
import time
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, cast, get_args

import pytest
from agent_bridge_contract import secrets, spec
from fastapi import FastAPI
from fastapi.exceptions import RequestValidationError
from fastapi.testclient import TestClient
from test_session_access import DESKTOP, SERVICE, bearer
from test_workspace_changes_api import Listening, Served, blocks, served, until
from test_workspace_runs import no_hazard

import isd_agent_bridge
from isd_agent_bridge import core as core_module
from isd_agent_bridge.core import Core
from isd_agent_bridge.errors import (
    AdapterError,
    DeliveryUnknownError,
    ModelNotListedError,
)
from isd_agent_bridge.fake import Ask, FakeAdapter, Hang, Say
from isd_agent_bridge.index import ListedSession
from isd_agent_bridge.interface import SessionInfo, UserTurn
from isd_agent_bridge.names import MAX_NAME
from isd_agent_bridge.wire import (
    MAX_ATTACHMENTS,
    MAX_BODY,
    MAX_REASON,
    MAX_TEXT,
    AgentErrorCode,
    RunSettings,
    SessionSettings,
    Withdrawn,
)
from isd_studio import agent_api, caller, changes_api, runtime, safeguards
from isd_studio.policy import v1 as policy_v1
from isd_studio.policy.model import SessionRecord, Snapshot
from isd_studio.workspace.feed import ChangeFeed
from isd_studio.workspace.projects import Projects
from isd_workspace_protocol import ResourceRef

SCHEMA = Path(isd_agent_bridge.__file__).parent / "schema" / "bridge.schema.json"


class Service:
    """The service's side, as far as the routes see it: what was asked of it, and a
    core over the fake runtime."""

    def __init__(self, folder: Path) -> None:
        self.folder = folder
        self.fake = FakeAdapter()
        self.core = Core({"fake": self.fake})
        self.asked: list[tuple[Any, ...]] = []

    async def listed(self, project: ResourceRef) -> list[Any]:
        self.asked.append(("listed", project.uri))
        return []

    async def rename(
        self, project: ResourceRef, session_id: str, name: str
    ) -> ListedSession:
        self.asked.append(("rename", project.uri, session_id, name))
        return ListedSession(
            session_id=session_id,
            native_id="n",
            run_id="run",
            provider="fake",
            title=name,
            named=True,
            created_at=datetime(2026, 1, 2, tzinfo=UTC),
            updated_at=datetime(2026, 1, 2, tzinfo=UTC),
            state="closed",
            policy={},
        )

    async def start(self, project: ResourceRef, ask: Any) -> SessionInfo:
        self.asked.append(("start", project.uri, ask.request_id, ask.preset))
        given = spec(self.folder).model_copy(update={"project": project})
        return await self.core.start(ask.provider, given, secrets(), run_id="run")

    async def withdraw_start(self, project: ResourceRef, request_id: str) -> Withdrawn:
        self.asked.append(("withdraw", project.uri, request_id))
        return Withdrawn(session_id="s", kept=True)

    async def resume(
        self, project: ResourceRef, session_id: str, ask: Any
    ) -> SessionInfo:
        self.asked.append(("resume", project.uri, session_id, ask.request_id))
        return self.core.info(session_id)

    async def open(self, project: ResourceRef, session_id: str) -> SessionInfo:
        self.asked.append(("open", project.uri, session_id))
        return self.core.info(session_id)

    async def fork(self, session_id: str, ask: Any) -> SessionInfo:
        self.asked.append(("fork", session_id, ask.request_id))
        return self.core.info(session_id)

    async def settings(self, session_id: str) -> SessionSettings:
        return self.core.settings(session_id)

    async def configure(self, session_id: str, ask: Any) -> None:
        self.asked.append(("configure", session_id, ask.preset, ask.model))

    async def close(self, session_id: str) -> None:
        self.asked.append(("close", session_id))
        await self.core.close(session_id)


class Lab:
    """One project, the service's side and the application around the routes."""

    def __init__(self, projects: Projects, folder: Path) -> None:
        folder.mkdir()
        self.project = projects.create("My Lab", folder)
        self.uri = f"isd://{self.project.uuid}/"
        self.service = Service(self.project.folder)
        self.fake = self.service.fake
        record = SessionRecord(
            "s1", self.project.uuid, "project", frozenset(), closed=False
        )
        self.tokens = caller.Sessions.of(
            "http://127.0.0.1:4100",
            projects.registry,
            lambda: Snapshot({"s1": record}),
        )
        app = FastAPI(dependencies=[policy_v1.GATE])
        app.state.service_secret, app.state.desktop_secret = SERVICE, DESKTOP
        app.state.sessions = self.tokens
        app.state.changes = ChangeFeed()
        app.include_router(agent_api.agent_router(self.service, projects))
        app.add_middleware(runtime.RequireSecret)
        app.exception_handler(RequestValidationError)(runtime.refuse_invalid_request)
        self.app = app

    @property
    def sessions_of_project(self) -> str:
        return f"/agent/projects/{self.project.project_id}/sessions"


@pytest.fixture
def lab(private_data_directory: Path, tmp_path: Path) -> Iterator[Lab]:
    projects = Projects(private_data_directory, port=4100, detector=no_hazard)
    yield Lab(projects, tmp_path / "work")
    projects.close()


class Window:
    """The desktop's side of one session, through the routes."""

    def __init__(self, client: TestClient, lab: Lab) -> None:
        self.client, self.lab = client, lab
        status, info = self.ask(
            "POST",
            lab.sessions_of_project,
            json={"request_id": "r1", "provider": "fake"},
        )
        assert status == 200, info
        self.id: str = info["session_id"]
        self.at = f"/agent/sessions/{self.id}"

    def ask(
        self, method: str, path: str, secret: str = DESKTOP, **sent: Any
    ) -> tuple[int, Any]:
        reply = self.client.request(method, path, headers=bearer(secret), **sent)
        return reply.status_code, reply.json() if reply.content else None

    def send(self, text: str, message_id: str = "m1", **more: Any) -> tuple[int, Any]:
        body = {"message_id": message_id, "text": text, **more}
        return self.ask("POST", f"{self.at}/messages", json=body)

    def events(self) -> list[Any]:
        return list(self.lab.service.core._sessions[self.id].log.after(0))

    def until(self, kind: str) -> Any:
        found: list[Any] = []

        def seen() -> bool:
            found[:] = [e for e in self.events() if e.kind == kind]
            return bool(found)

        until(seen)
        return found[0]


@contextmanager
def window(lab: Lab) -> Iterator[Window]:
    with TestClient(lab.app) as client:  # one event loop for the session's life
        yield Window(client, lab)


def refused(answer: tuple[int, Any]) -> tuple[int, str]:
    status, said = answer
    assert set(said) == {"detail", "code", "record"} and said["detail"], said
    return status, said["code"]


def concrete(path: str) -> str:
    """A route's path with every parameter filled by something that is not there."""
    for name in ("session_id", "message_id", "approval_id", "session_approval_id"):
        path = path.replace("{" + name + "}", "nothing")
    return path.replace("{project}", "999")


ROUTES = sorted(
    (method, path)
    for method, path in policy_v1.PROJECT_ROUTES
    if path.startswith("/agent/")
)
READS = {(method, path) for method, path in ROUTES if method == "GET"}


# Who may ----------------------------------------------------------------------------


def test_every_route_of_the_router_has_a_row(lab: Lab) -> None:
    routes = {
        (method, route.path)  # type: ignore[attr-defined]
        for route in agent_api.agent_router(lab.service, cast(Projects, None)).routes
        for method in route.methods  # type: ignore[attr-defined]
    }
    assert routes == set(ROUTES) and len(ROUTES) == 18
    for route in ROUTES:
        expected = "agent.read" if route in READS else "agent.control"
        assert policy_v1.PROJECT_ROUTES[route] == expected, route


@pytest.mark.parametrize(("method", "path"), ROUTES)
def test_the_service_secret_reads_and_changes_nothing(
    lab: Lab, method: str, path: str
) -> None:
    client = TestClient(lab.app)
    reply = client.request(method, concrete(path), headers=bearer(SERVICE), json={})
    if (method, path) in READS:
        assert reply.status_code in (200, 404), reply.text
        return
    # refused before anything is looked up, so nothing says whether it is there
    assert reply.status_code == 403, reply.text
    assert reply.json()["code"] == "denied"
    assert lab.service.asked == []


@pytest.mark.parametrize(("method", "path"), ROUTES)
def test_no_session_s_token_opens_any_of_them(lab: Lab, method: str, path: str) -> None:
    client = TestClient(lab.app)
    project = ResourceRef(uri=lab.uri)
    token = asyncio.run(lab.tokens.tokens.mint("s1", project)).token
    for name in (lab.project.project_id, lab.project.uuid):
        reply = client.request(
            method,
            concrete(path).replace("999", str(name)),
            headers=bearer(token.get_secret_value()),
            json={},
        )
        assert reply.status_code == 401, reply.text
    assert lab.service.asked == []


# What the service is asked ----------------------------------------------------------


def test_what_starts_or_changes_a_runtime_is_the_service_s(lab: Lab) -> None:
    with window(lab) as w:
        stored = f"{lab.sessions_of_project}/{w.id}"
        assert w.ask("GET", lab.sessions_of_project) == (200, [])
        assert w.ask("POST", f"{stored}/open")[0] == 200
        assert w.ask("POST", f"{stored}/resume", json={"request_id": "r2"})[0] == 200
        taken = w.ask(
            "POST", f"{lab.sessions_of_project}/withdraw", json={"request_id": "r4"}
        )
        assert taken == (200, {"session_id": "s", "kept": True})
        status, line = w.ask("POST", f"{stored}/name", json={"name": "Probe run"})
        assert (status, line["title"], line["named"]) == (200, "Probe run", True)
        assert w.ask("POST", f"{w.at}/fork", json={"request_id": "r3"})[0] == 200
        chosen = {"preset": "read-only", "model": "m"}
        assert w.ask("POST", f"{w.at}/configure", json=chosen) == (204, None)
        assert w.ask("POST", f"{w.at}/close") == (204, None)
        assert lab.service.asked == [
            ("start", lab.uri, "r1", None),
            ("listed", lab.uri),
            ("open", lab.uri, w.id),
            ("resume", lab.uri, w.id, "r2"),
            ("withdraw", lab.uri, "r4"),
            ("rename", lab.uri, w.id, "Probe run"),
            ("fork", w.id, "r3"),
            ("configure", w.id, "read-only", "m"),
            ("close", w.id),
        ]
        # a name is not longer than a name is, and is not left out
        for wrong in ({"name": "x" * (MAX_NAME + 1)}, {}, {"name": None}):
            assert w.ask("POST", f"{stored}/name", json=wrong)[0] == 422
        # a start, a resume and a fork say which one they are
        for path in (lab.sessions_of_project, f"{stored}/resume", f"{w.at}/fork"):
            assert w.ask("POST", path, json={"provider": "fake"})[0] == 422
        nowhere = w.ask("GET", "/agent/projects/999/sessions")
        assert nowhere[0] == 404 and set(nowhere[1]) == {"detail"}


def test_a_session_says_what_its_runtime_can_do(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    with window(lab) as w:
        status, said = w.ask("GET", w.at, SERVICE)
        assert status == 200
        assert (said["info"]["session_id"], said["info"]["provider"]) == (w.id, "fake")
        assert said["capabilities"]["mid_turn_input"] == "steer"
        unknown = {"model": None, "reasoning_effort": None}
        now = {"preset": "ask", "network": "off", **unknown}
        assert said["settings"] == {"now": now, "next": None}
        core = w.lab.service.core
        assert said["last_seq"] == core.told_seq(w.id) > 0
        monkeypatch.setattr(core, "told_seq", lambda _: 7)  # and no other number
        assert w.ask("GET", w.at, SERVICE)[1]["last_seq"] == 7
        # the settings are the service's to say, which knows what opening it again gives
        again = SessionSettings(now=RunSettings(preset="read-only", network="off"))

        async def settings(session_id: str) -> SessionSettings:
            return again

        monkeypatch.setattr(w.lab.service, "settings", settings)
        said = w.ask("GET", w.at, SERVICE)[1]
        assert said["settings"] == again.model_dump(mode="json")
        assert refused(w.ask("GET", "/agent/sessions/nothing")) == (
            404,
            "unknown_session",
        )


# Messages ---------------------------------------------------------------------------


def test_a_message_is_sent_once_and_another_under_its_id_is_a_conflict(
    lab: Lab,
) -> None:
    with window(lab) as w:
        lab.fake.script(Say("done"))
        status, said = w.send("go")
        assert status == 200 and said["turn_id"]
        assert w.send("go") == (200, said)  # asked again: the same, and nothing sent
        assert refused(w.send("stop")) == (409, "message_id_reused")
        assert len(lab.fake.sent) == 1


@pytest.mark.parametrize("asked", ["start", "configure"])
def test_a_model_that_the_runtime_does_not_list_is_a_conflict(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, asked: str
) -> None:
    async def refuses(*given: Any) -> None:
        raise ModelNotListedError("The runtime does not list the model gone.")

    with window(lab) as w:
        monkeypatch.setattr(lab.service, asked, refuses)
        if asked == "start":
            body = {"request_id": "r2", "provider": "fake", "model": "gone"}
            answer = w.ask("POST", lab.sessions_of_project, json=body)
        else:
            answer = w.ask("POST", f"{w.at}/configure", json={"model": "gone"})
        assert refused(answer) == (409, "model_not_listed")
        assert "gone" in answer[1]["detail"]


def test_a_message_that_would_run_with_other_limits_is_a_conflict(lab: Lab) -> None:
    with window(lab) as w:
        looser = {"preset": "project", "network": "off"}
        status, said = w.send("go", runs_with=looser)
        assert (status, said["code"]) == (409, "settings_changed")
        assert "not sent" in said["detail"]
        assert lab.fake.sent == []
        lab.fake.script(Say("done"))
        shown = w.ask("GET", w.at, SERVICE)[1]["settings"]["now"]
        status, said = w.send("go", runs_with=shown)  # under the same ID
        assert status == 200 and said["turn_id"]
        # an ID that has gone out answers as it did, whatever is said with it
        assert w.send("go", runs_with=looser) == (200, said)


def test_a_held_message_is_withdrawn_once(lab: Lab) -> None:
    with window(lab) as w:
        lab.fake.script(Hang())
        assert w.send("go")[0] == 200
        assert w.send("later", "m2", after_turn=True) == (200, {"turn_id": None})
        status, turn = w.ask("DELETE", f"{w.at}/held/m2")
        assert status == 200 and (turn["message_id"], turn["text"]) == ("m2", "later")
        again = w.ask("DELETE", f"{w.at}/held/m2")
        assert refused(again) == (409, "not_held")
        assert w.ask("POST", f"{w.at}/interrupt") == (204, None)
        assert w.until("turn.ended").data["status"] == "interrupted"


@pytest.mark.parametrize(
    "failure",
    [DeliveryUnknownError("no answer in time"), RuntimeError("the pipe broke")],
    ids=["said", "not said"],
)
def test_an_unknown_arrival_is_its_own_answer_and_is_not_sent_again(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, failure: Exception
) -> None:
    tried: list[str] = []

    async def send(*_: Any) -> str:
        tried.append("sent")
        raise failure

    monkeypatch.setattr(lab.fake, "send", send)
    with window(lab) as w:
        assert refused(w.send("go")) == (504, "delivery_unknown")
        assert refused(w.send("go")) == (504, "delivery_unknown")
        assert tried == ["sent"]
        assert w.until("input.withdrawn").data["may_have_arrived"] is True


def test_a_refusal_of_the_runtime_s_says_its_words_without_secrets(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    secret = "only-for-this-test-5f0c1a9d7b"
    safeguards.SECRETS.add(secret)

    async def send(*_: Any) -> str:
        raise AdapterError(f"the model is not available to {secret}")

    monkeypatch.setattr(lab.fake, "send", send)
    with window(lab) as w:
        status, said = w.send("go")
        assert (status, said["code"]) == (409, "refused")
        assert "the model is not available" in said["detail"]
        assert secret not in said["detail"]


def test_a_closed_session_takes_nothing(lab: Lab) -> None:
    with window(lab) as w:
        assert w.ask("POST", f"{w.at}/close") == (204, None)
        assert refused(w.send("go")) == (409, "session_closed")
        assert refused(w.ask("POST", f"{w.at}/interrupt")) == (409, "session_closed")
        assert w.ask("GET", w.at)[0] == 200  # and is still there to read


def test_what_a_message_and_a_denial_may_hold_is_bounded(lab: Lab) -> None:
    ref = {"type": "reference", "ref": {"uri": lab.uri + "artifact/1"}}
    view = {"type": "workspace-view", "view": {"revision": 1, "state_rev": 1}}
    with window(lab) as w:
        for body in (
            {"text": "x" * (MAX_TEXT + 1)},
            {"text": "x", "attachments": [ref] * (MAX_ATTACHMENTS + 1)},
            {"text": "x", "attachments": [view, view]},
            {"text": "x", "message_id": ""},
            {"text": "x", "message_id": "m" * 201},
            {"text": "x", "approve": True},
        ):
            status, said = w.ask(
                "POST", f"{w.at}/messages", json={"message_id": "m1", **body}
            )
            assert status == 422, (list(body), said)
            assert "xxxx" not in json.dumps(said)  # what was refused is not repeated
        denial = {"option": "deny", "message": "x" * (MAX_REASON + 1)}
        assert w.ask("POST", f"{w.at}/approvals/a", json=denial)[0] == 422
        huge = {"message_id": "m1", "text": "x", "padding": "x" * MAX_BODY}
        too_long = w.client.post(f"{w.at}/messages", headers=bearer(DESKTOP), json=huge)
        assert too_long.status_code == 413  # said as any body too long is
        assert lab.fake.sent == []
        lab.fake.script(Say("done"))
        assert w.send("x" * MAX_TEXT)[0] == 200


# Requests ---------------------------------------------------------------------------


def command(folder: Path) -> Ask:
    detail = {"command": "pip install x", "cwd": str(folder)}
    return Ask("command", "Run it?", detail)


def test_a_request_is_answered_once_and_a_refused_answer_says_where_it_stands(
    lab: Lab,
) -> None:
    with window(lab) as w:
        lab.fake.script(command(lab.project.folder), Say("done"))
        assert w.send("go")[0] == 200
        request = w.until("approval.requested").data
        answers = f"{w.at}/approvals/{request['approval_id']}"
        assert refused(w.ask("POST", answers, json={"option": "perhaps"})) == (
            409,
            "refused",
        )
        status, record = w.ask("POST", answers, json={"option": "allow-once"})
        assert (status, record["option"]) == (200, "allow-once")
        status, said = w.ask("POST", answers, json={"option": "allow-once"})
        assert (status, said["code"]) == (409, "approval_refused")
        assert said["record"]["option"] == "allow-once"
        assert said["record"]["state"] != "waiting"
        other = w.ask("POST", f"{w.at}/approvals/nothing", json={"option": "deny"})
        assert refused(other) == (404, "unknown_approval")
        assert len(lab.fake.replies) == 1


def test_an_approval_for_the_session_is_listed_and_taken_back(lab: Lab) -> None:
    with window(lab) as w:
        lab.fake.script(command(lab.project.folder), Say("done"))
        assert w.send("go")[0] == 200
        request = w.until("approval.requested").data
        answers = f"{w.at}/approvals/{request['approval_id']}"
        assert w.ask("POST", answers, json={"option": "allow-session"})[0] == 200
        status, (approval,) = w.ask("GET", f"{w.at}/session-approvals", SERVICE)
        assert status == 200
        one = f"{w.at}/session-approvals/{approval['session_approval_id']}"
        status, gone = w.ask("DELETE", one)
        assert status == 200
        assert gone["session_approval_id"] == approval["session_approval_id"]
        assert w.ask("GET", f"{w.at}/session-approvals") == (200, [])
        assert refused(w.ask("DELETE", one)) == (404, "unknown_approval")


# The codes --------------------------------------------------------------------------


def test_every_error_of_the_bridge_s_has_its_answer_and_the_panel_the_codes() -> None:
    for module in pkgutil.walk_packages(isd_agent_bridge.__path__, "isd_agent_bridge."):
        importlib.import_module(module.name)

    def every(kind: type[AdapterError]) -> Iterator[type[AdapterError]]:
        yield kind
        for under in kind.__subclasses__():
            yield from every(under)

    ours = {
        kind
        for kind in every(AdapterError)
        if kind.__module__.startswith("isd_agent_bridge")
    }
    assert ours == set(agent_api._ANSWERS)
    codes = set(get_args(AgentErrorCode))
    # ``denied`` is the policy's refusal; every other code is an error's
    assert codes == {code for _, code in agent_api._ANSWERS.values()} | {"denied"}
    listed = json.loads(SCHEMA.read_text(encoding="utf-8"))["$defs"]["AgentError"]
    assert set(listed["properties"]["code"]["enum"]) == codes


# Text that is broken ----------------------------------------------------------------


def test_half_a_character_is_refused_in_words_wherever_it_is(lab: Lab) -> None:
    """A field with a limit refuses it before the core is asked, the others reach the
    core: the answer is the same."""
    half = "\\ud83d"  # as the request's bytes escape it
    with window(lab) as w:

        def post(path: str, body: str) -> tuple[int, str]:
            headers = {**bearer(DESKTOP), "Content-Type": "application/json"}
            reply = w.client.post(path, headers=headers, content=body.encode())
            return refused((reply.status_code, reply.json()))

        broken = (422, "broken_text")
        messages = f"{w.at}/messages"
        assert post(messages, f'{{"message_id": "m1", "text": "a {half}"}}') == broken
        lab.fake.script(Ask("command", "Run it?", {"command": "ls", "cwd": "/w"}))
        assert w.send("go")[0] == 200
        asked = w.until("approval.requested").data["approval_id"]
        reply = f"{w.at}/approvals/{asked}"
        assert post(reply, f'{{"option": "deny", "message": "{half}"}}') == broken
        for field in ("answers", "updated_input", "granted"):
            body = f'{{"option": "allow-once", "{field}": {{"q": "{half}"}}}}'
            assert post(reply, body) == broken
        # what is wrong otherwise is answered as before
        status, said = w.ask("POST", messages, json={"message_id": "m2"})
        assert status == 422 and said["detail"][0]["type"] == "missing"


# The stream -------------------------------------------------------------------------


@contextmanager
def streaming(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> Iterator[tuple[Served, Window]]:
    """The application served, and a window on a session of it."""
    with served(lab.app, monkeypatch) as at, Over(at) as client:
        yield at, Window(client, lab)


class Over:
    """``TestClient``'s ``request``, over the served application's own connection, so
    that a session lives on the server's loop."""

    def __init__(self, at: Served) -> None:
        self.at = at

    def __enter__(self) -> Any:
        return self

    def __exit__(self, *exc: object) -> None:
        pass

    def request(
        self,
        method: str,
        path: str,
        headers: dict[str, str],
        json: Any = None,
    ) -> Any:
        return Reply(self.at.port, method, path, headers, json)


class Reply:
    def __init__(
        self,
        port: int,
        method: str,
        path: str,
        headers: dict[str, str],
        body: Any,
    ) -> None:
        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=30)
        sent = None if body is None else json.dumps(body).encode()
        if sent is not None:
            headers = {**headers, "Content-Type": "application/json"}
        connection.request(method, path, body=sent, headers=headers)
        reply = connection.getresponse()
        self.status_code, self.content = reply.status, reply.read()
        connection.close()

    def json(self) -> Any:
        return json.loads(self.content)


class Stream(Listening):
    """A stream of a session's, read with the desktop's secret."""

    def __init__(
        self, at: Served, path: str, last: int | None = None, secret: str = DESKTOP
    ) -> None:
        self.connection = http.client.HTTPConnection("127.0.0.1", at.port, timeout=30)
        headers = bearer(secret)
        if last is not None:
            headers["Last-Event-ID"] = str(last)
        self.connection.request("GET", path, headers=headers)
        self.reply = self.connection.getresponse()

    def through(self, kind: str) -> list[dict[str, str]]:
        """The events up to the first of ``kind``, which is the last of them."""
        seen = [self.event()]
        while json.loads(seen[-1]["data"]).get("kind") != kind:
            seen.append(self.event())
        return seen


def test_a_stream_has_what_is_stored_and_then_each_event_as_it_comes(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    with streaming(lab, monkeypatch) as (at, w):
        events = f"{w.at}/events"
        stream = Stream(at, events, secret=SERVICE)
        assert stream.reply.status == 200
        assert stream.reply.headers["content-type"].startswith("text/event-stream")
        assert stream.reply.headers["cache-control"] == "no-store"
        lab.fake.script(Say("done"))
        assert w.send("go")[0] == 200
        live = stream.through("turn.ended")
        assert {block["event"] for block in live} == {"agent"}
        assert [int(block["id"]) for block in live] == [
            json.loads(block["data"])["seq"] for block in live
        ]
        stream.close()
        # a client that comes back names what it has; the header is the newer word
        third = int(live[2]["id"])
        for again in (
            Stream(at, f"{events}?after={third}"),
            Stream(at, f"{events}?after=0", last=third),
        ):
            assert again.event()["id"] == live[3]["id"]
            again.close()


def test_a_number_that_the_session_never_gave_is_answered_with_a_reset(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    with streaming(lab, monkeypatch) as (at, w):
        w.until("notice")  # what a start publishes, which may come after its answer
        last = lab.service.core.last_seq(w.id)
        stream = Stream(at, f"{w.at}/events?after={last + 1}")
        reset = stream.next()
        assert reset == {
            "retry": "5000",
            "event": "reset",
            "data": json.dumps(
                {"after": last + 1, "last": last}, separators=(",", ":")
            ),
        }
        assert stream.next() is None
        # the last number itself is not beyond: there is just nothing more yet
        waiting = Stream(at, f"{w.at}/events?after={last}")
        lab.fake.script(Say("done"))
        assert w.send("go")[0] == 200
        assert int(waiting.event()["id"]) == last + 1
        waiting.close()


def test_a_session_that_is_over_says_end_and_a_stop_of_the_service_does_not(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    with streaming(lab, monkeypatch) as (at, w):
        events = f"{w.at}/events"
        stream = Stream(at, events)
        assert w.ask("POST", f"{w.at}/close")[0] == 204
        seen = []
        while (block := stream.next()) is not None:
            seen.append(block)
        assert seen[-1] == {"event": "end", "data": '{"state":"closed"}'}
        # and one that connects afterwards gets what is stored, then the same
        again = Stream(at, events)
        replayed = []
        while (block := again.next()) is not None:
            replayed.append(block)
        assert replayed == seen
        other = Window(Over(at), lab)  # type: ignore[arg-type]
        waiting = Stream(at, f"{other.at}/events")
        lab.app.state.changes.close()  # as the service's stop does
        started = time.monotonic()
        while (block := waiting.next()) is not None:
            assert block.get("event") in (None, "agent"), block
            assert time.monotonic() - started < 5
        waiting.close()


def test_a_quiet_stream_says_that_it_is_alive_and_a_client_that_left_is_let_go(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(changes_api, "HEARTBEAT", 0.05)
    with streaming(lab, monkeypatch) as (at, w):
        session = lab.service.core._sessions[w.id]
        stream = Stream(at, f"{w.at}/events")
        beats: list[dict[str, str]] = []
        while len(beats) < 2:
            block = stream.next()
            assert block is not None
            beats += [block] if "" in block else []
        assert beats == [{"": "heartbeat"}] * 2
        assert len(session.listeners) == 1
        stream.close()
        until(lambda: not session.listeners)


def test_no_stream_of_a_session_that_is_not_there(lab: Lab) -> None:
    with window(lab) as w:
        answer = w.ask("GET", "/agent/sessions/nothing/events")
        assert refused(answer) == (404, "unknown_session")
        assert w.ask("GET", f"{w.at}/events?after=-1")[0] == 422


def test_a_reader_that_falls_behind_is_ended_without_end(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """It comes back with its last number; ``end`` would tell it not to."""
    monkeypatch.setattr(core_module, "MAX_BEHIND", 1)

    async def run() -> str:
        service = Service(tmp_path)
        given = spec(tmp_path)
        info = await service.core.start("fake", given, secrets())
        stream = agent_api._events(service.core, info.session_id, 0, ChangeFeed())
        first = await anext(stream)  # listening now
        service.fake.script(Say("one two three four"))
        await service.core.send(info.session_id, UserTurn(message_id="m1", text="go"))
        async with asyncio.timeout(5):
            rest = [block async for block in stream]
        assert not service.core.ended(info.session_id)
        return first + "".join(rest)

    text = asyncio.run(run())
    assert [block["event"] for block in blocks(text) if "event" in block]
    assert "event: end" not in text


def test_what_can_be_started_is_told_before_there_is_a_session(lab: Lab) -> None:
    client = TestClient(lab.app)
    reply = client.get("/agent/providers", headers=bearer(SERVICE))
    assert reply.status_code == 200
    (offer,) = reply.json()
    assert (offer["provider"], offer["problems"]) == ("fake", {})
    assert "raw" not in offer["auth"] and offer["models"][0]["default"]
    again = client.get("/agent/providers?fresh=true", headers=bearer(DESKTOP))
    assert again.status_code == 200
    assert lab.service.asked == [] and lab.fake.sent == []
