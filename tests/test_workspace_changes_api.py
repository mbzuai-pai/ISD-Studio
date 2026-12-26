"""The long-poll for a project's changes (ADR 0003, section 4): ``…/changes``."""

import asyncio
import http.client
import inspect
import json
import logging
import os
import shutil
import socket
import sqlite3
import threading
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from urllib.parse import urlencode

import pytest
from fastapi import FastAPI
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient
from starlette.middleware.base import BaseHTTPMiddleware

from isd_studio import changes_api, client, runtime
from isd_studio.changes_api import changes_router
from isd_studio.workspace.feed import ChangeFeed
from isd_studio.workspace.hazard import Hazard
from isd_studio.workspace.projects import Project, Projects
from isd_studio.workspace.store import ProjectStore
from isd_studio.workspace.words import say
from isd_workspace_protocol.revisions import Changes

PERSON = {"kind": "person"}
# Well under the waits these tests ask for, so that an answer that came only because a wait
# ran out is told apart from one that came because something happened.
SOON = 10.0


def no_hazard(folder: Path) -> list[Hazard]:
    return []


@pytest.fixture
def projects(private_data_directory: Path) -> Iterator[Projects]:
    made = Projects(private_data_directory, port=4100, detector=no_hazard)
    yield made
    made.close()


@pytest.fixture
def lab(projects: Projects, tmp_path: Path) -> Project:
    return projects.create("lab", tmp_path)


@pytest.fixture
def reader(projects: Projects, lab: Project) -> Iterator[Projects]:
    """A second service on the same list, which only reads ``lab``: another one owns it."""
    other = Projects(projects.data_dir, port=4200, detector=no_hazard)
    opened = other.open(lab.folder)
    assert not opened.owner and opened.project_id == lab.project_id
    yield other
    other.close()


def commit(project: Project, count: int = 1) -> None:
    for _ in range(count):
        with project.store.transaction(PERSON, "files.changed"):
            pass


def application(projects: Projects) -> FastAPI:
    app = FastAPI()
    app.state.changes = ChangeFeed()
    # As the released application has it, between the server and the route.
    app.add_middleware(BaseHTTPMiddleware, dispatch=runtime.refuse_cross_origin)
    app.include_router(changes_router(projects))

    @app.get("/ping")
    def ping() -> str:  # a route that needs a thread of the pool
        return "pong"

    return app


def changes(project: object, after: object, **more: object) -> str:
    query = urlencode({"after": after, **more})
    return f"/workspace/projects/{project}/changes?{query}"


def revisions(body: dict[str, Any]) -> list[int]:
    return [each["rev"] for each in body["revisions"]]


def until(done: Callable[[], bool]) -> None:
    deadline = time.monotonic() + SOON
    while not done():
        assert time.monotonic() < deadline, "it did not happen"
        time.sleep(0.01)


@dataclass
class Served:
    """The application as ``runtime.server()`` serves it, on a loopback port."""

    service: Any
    port: int
    thread: threading.Thread
    app: FastAPI

    @property
    def waiting(self) -> int:
        feed: ChangeFeed = self.app.state.changes
        return feed.waiting

    def send(self, path: str) -> http.client.HTTPConnection:
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=30)
        connection.request("GET", path)
        return connection


def answer(connection: http.client.HTTPConnection) -> tuple[int, Any]:
    reply = connection.getresponse()
    body = json.loads(reply.read())
    connection.close()
    return reply.status, body


@contextmanager
def served(
    app: FastAPI, monkeypatch: pytest.MonkeyPatch, **options: Any
) -> Iterator[Served]:
    monkeypatch.setattr(runtime, "app", app)
    service = runtime.server(log_config=None, **options)
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen(128)
        thread = threading.Thread(
            target=service.run, kwargs={"sockets": [listener]}, daemon=True
        )
        thread.start()
        try:
            until(lambda: service.started)
            yield Served(service, listener.getsockname()[1], thread, app)
        finally:
            service.should_exit = True
            thread.join(SOON)
            assert not thread.is_alive()


# What is answered ------------------------------------------------------------------


@pytest.mark.parametrize("name", ["number", "uuid"])
def test_what_came_after_the_revision_named_is_answered_at_once(
    projects: Projects, lab: Project, name: str
) -> None:
    commit(lab, 3)
    project = lab.project_id if name == "number" else lab.uuid
    with TestClient(application(projects)) as asked:
        started = time.monotonic()
        reply = asked.get(changes(project, 1, lineage=lab.store.lineage, wait=25))
        assert time.monotonic() - started < SOON
    assert reply.status_code == 200, reply.text
    body = Changes.model_validate(reply.json())
    assert [each.rev for each in body.revisions] == [2, 3]
    assert (body.rev, body.lineage, body.reset) == (3, lab.store.lineage, False)
    first = body.revisions[0]
    assert (first.op, first.actor.kind, first.lineage) == (
        "files.changed",
        "person",
        lab.store.lineage,
    )


def test_nothing_new_is_an_empty_answer_and_no_wait_unless_asked(
    projects: Projects, lab: Project
) -> None:
    commit(lab, 2)
    with TestClient(application(projects)) as asked:
        started = time.monotonic()
        body = asked.get(changes(lab.project_id, 2, lineage=lab.store.lineage)).json()
        assert time.monotonic() - started < SOON
    assert body == {
        "protocol": 1,
        "lineage": lab.store.lineage,
        "rev": 2,
        "revisions": [],
        "reset": False,
    }


def test_a_long_log_comes_in_pages(
    projects: Projects, lab: Project, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(changes_api, "PAGE", 3)
    commit(lab, 7)
    seen: list[int] = []
    with TestClient(application(projects)) as asked:
        after = 0
        for _ in range(3):
            query = changes(lab.project_id, after, lineage=lab.store.lineage)
            body = asked.get(query).json()
            assert body["rev"] == 7 and len(body["revisions"]) <= 3
            seen += revisions(body)
            after = seen[-1]
    assert seen == [1, 2, 3, 4, 5, 6, 7]


@pytest.mark.parametrize("place", ["a later revision", "another lineage"])
def test_a_place_the_log_does_not_have_is_answered_with_reset_at_once(
    projects: Projects, lab: Project, place: str
) -> None:
    commit(lab, 2)
    mine = lab.store.lineage
    other = "00000000" if mine != "00000000" else "11111111"
    asked_for = (
        changes(lab.project_id, 3, lineage=mine, wait=25)
        if place == "a later revision"
        else changes(lab.project_id, 1, lineage=other, wait=25)
    )
    with TestClient(application(projects)) as asked:
        started = time.monotonic()
        body = asked.get(asked_for).json()
        assert time.monotonic() - started < SOON
    assert body["reset"] is True and body["revisions"] == []
    assert (body["rev"], body["lineage"]) == (2, mine)


def test_a_revision_named_without_its_lineage_is_refused(
    projects: Projects, lab: Project
) -> None:
    commit(lab, 2)
    before = lab.store.lineage
    after = "00000000" if before != "00000000" else "11111111"
    lab.store.set_lineage(after)
    with TestClient(application(projects)) as asked:
        silent = asked.get(changes(lab.project_id, 1))
        first = asked.get(changes(lab.project_id, 0)).json()
        told = asked.get(changes(lab.project_id, 1, lineage=before)).json()
    assert silent.status_code == 422, silent.text
    assert (first["lineage"], first["reset"], revisions(first)) == (
        after,
        False,
        [1, 2],
    )
    assert (told["lineage"], told["reset"], revisions(told)) == (after, True, [])


@pytest.mark.parametrize(
    "query",
    [
        "",
        "after=-1",
        "after=99999999999999999999",
        "after=x",
        "after=0&wait=-1",
        "after=0&wait=nan",
        "after=0&lineage=NOT-ONE",
    ],
)
def test_a_request_that_is_not_one_is_refused(
    projects: Projects, lab: Project, query: str
) -> None:
    with TestClient(application(projects)) as asked:
        reply = asked.get(f"/workspace/projects/{lab.project_id}/changes?{query}")
    assert reply.status_code == 422, reply.text


@pytest.mark.parametrize("project", ["99", "00000000-0000-0000-0000-000000000000"])
def test_a_project_the_list_does_not_have_is_not_found(
    projects: Projects, lab: Project, project: str
) -> None:
    with TestClient(application(projects)) as asked:
        reply = asked.get(changes(project, 0, wait=25))
    assert reply.status_code == 404, reply.text


def test_a_longer_wait_is_cut_to_the_longest(
    projects: Projects, lab: Project, monkeypatch: pytest.MonkeyPatch
) -> None:
    sdk = inspect.signature(client.StudioClient.__init__).parameters["timeout"].default
    assert changes_api.LONGEST_WAIT < sdk
    monkeypatch.setattr(changes_api, "LONGEST_WAIT", 0.2)
    with TestClient(application(projects)) as asked:
        started = time.monotonic()
        body = asked.get(changes(lab.project_id, 0, wait=1000)).json()
        waited = time.monotonic() - started
    assert 0.2 <= waited < SOON and body["revisions"] == []


def test_a_store_that_cannot_be_read_is_said_without_the_error(
    projects: Projects, lab: Project, monkeypatch: pytest.MonkeyPatch
) -> None:
    def broken(self: ProjectStore, after: int, limit: int) -> None:
        raise sqlite3.DatabaseError("database disk image is malformed")

    monkeypatch.setattr(ProjectStore, "log_after", broken)
    with TestClient(application(projects)) as asked:
        reply = asked.get(changes(lab.project_id, 0))
    assert reply.status_code == 503
    assert reply.json() == {"detail": say("unreadable_now", name="lab")}


# Joining and reading ---------------------------------------------------------------


@pytest.mark.parametrize("what", ["a commit", "a new lineage"])
@pytest.mark.parametrize("when", ["before the read", "after the read"])
def test_what_happens_between_joining_and_sleeping_is_not_missed(
    projects: Projects,
    lab: Project,
    monkeypatch: pytest.MonkeyPatch,
    when: str,
    what: str,
) -> None:
    """The client joins, then reads. A change in between is in what was read, or has woken
    the client before it sleeps."""
    mine = lab.store.lineage
    new = "00000000" if mine != "00000000" else "11111111"
    read = changes_api._page
    calls: list[int] = []

    def happens() -> None:
        commit(lab) if what == "a commit" else lab.store.set_lineage(new)

    def page(
        registry: Projects, project: Project, after: int, lineage: str | None
    ) -> Changes:
        calls.append(after)
        if len(calls) == 1 and when == "before the read":
            happens()
        found = read(registry, project, after, lineage)
        if len(calls) == 1 and when == "after the read":
            happens()
        return found

    monkeypatch.setattr(changes_api, "_page", page)
    with TestClient(application(projects)) as asked:
        started = time.monotonic()
        body = asked.get(changes(lab.project_id, 0, lineage=mine, wait=25)).json()
        assert time.monotonic() - started < SOON
    if what == "a commit":
        assert revisions(body) == [1]
    else:
        assert (body["reset"], body["lineage"]) == (True, new)


# Waiting ---------------------------------------------------------------------------


def test_a_waiting_client_is_answered_by_the_next_commit(
    projects: Projects, lab: Project, monkeypatch: pytest.MonkeyPatch
) -> None:
    with served(application(projects), monkeypatch) as at:
        waiting = at.send(changes(lab.project_id, 0, wait=25))
        until(lambda: at.waiting == 1)
        time.sleep(0.2)  # long enough to be asleep
        started = time.monotonic()
        commit(lab)
        status, body = answer(waiting)
        assert time.monotonic() - started < SOON
        assert (status, revisions(body), body["rev"]) == (200, [1], 1)
        until(lambda: at.waiting == 0)


def test_waiting_clients_take_no_thread(
    projects: Projects, lab: Project, monkeypatch: pytest.MonkeyPatch
) -> None:
    """More of them than the pool has threads (40), and a route of the pool still answers."""
    with served(application(projects), monkeypatch) as at:
        waiting = [at.send(changes(lab.project_id, 0, wait=25)) for _ in range(60)]
        until(lambda: at.waiting == 60)
        started = time.monotonic()
        assert answer(at.send("/ping")) == (200, "pong")
        assert time.monotonic() - started < SOON
        assert at.waiting == 60
        commit(lab)
        for each in waiting:
            status, body = answer(each)
            assert (status, revisions(body)) == (200, [1])
        assert time.monotonic() - started < SOON


def test_a_client_that_goes_away_stops_waiting(
    projects: Projects,
    lab: Project,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    with served(application(projects), monkeypatch) as at:
        gone = at.send(changes(lab.project_id, 0, wait=25))
        stays = at.send(changes(lab.project_id, 0, wait=25))
        until(lambda: at.waiting == 2)
        time.sleep(0.2)
        gone.close()
        until(lambda: at.waiting == 1)  # well before its wait was over
        commit(lab)
        status, body = answer(stays)
        assert (status, revisions(body)) == (200, [1])
    assert not [each for each in caplog.records if each.levelno >= logging.ERROR]


def test_a_service_that_stops_answers_whoever_waits(
    projects: Projects, lab: Project, monkeypatch: pytest.MonkeyPatch
) -> None:
    app = application(projects)
    # No limit on the graceful shutdown: it ends only because the waits do.
    with served(app, monkeypatch) as at:
        waiting = [at.send(changes(lab.project_id, 0, wait=25)) for _ in range(3)]
        until(lambda: at.waiting == 3)
        time.sleep(0.2)
        started = time.monotonic()
        at.service.should_exit = True
        for each in waiting:
            status, body = answer(each)
            assert (status, body["revisions"], body["reset"]) == (200, [], False)
        at.thread.join(SOON)
        assert not at.thread.is_alive()
        assert time.monotonic() - started < SOON
    ended: ChangeFeed = app.state.changes
    assert ended.closed
    runtime.server()  # a later run of the service waits again
    assert not app.state.changes.closed


def test_a_service_that_only_reads_the_project_sees_the_owners_commit(
    reader: Projects, lab: Project, monkeypatch: pytest.MonkeyPatch
) -> None:
    """It hears nothing of the owner's commits, so it looks."""
    with served(application(reader), monkeypatch) as at:
        waiting = at.send(changes(lab.project_id, 0, wait=25))
        until(lambda: at.waiting == 1)
        time.sleep(0.2)
        started = time.monotonic()
        commit(lab)
        status, body = answer(waiting)
        assert time.monotonic() - started < SOON
        assert (status, revisions(body)) == (200, [1])


@pytest.mark.parametrize(
    "service,by",
    [("owner", "owner"), ("reader", "reader"), ("reader", "owner")],
)
def test_a_project_forgotten_ends_the_wait(
    projects: Projects,
    reader: Projects,
    lab: Project,
    monkeypatch: pytest.MonkeyPatch,
    service: str,
    by: str,
) -> None:
    services = {"owner": projects, "reader": reader}
    serving = services[service]
    with served(application(serving), monkeypatch) as at:
        waiting = at.send(changes(lab.project_id, 0, wait=25))
        until(lambda: at.waiting == 1)
        time.sleep(0.2)
        started = time.monotonic()
        services[by].forget(lab.project_id)
        status, body = answer(waiting)
        assert time.monotonic() - started < SOON
        assert (status, body["detail"]) == (404, say("project_unknown"))
    assert serving.live(lab.project_id) is None  # the wait did not open it again


def test_a_project_closed_by_its_owner_ends_the_wait(
    projects: Projects, lab: Project, monkeypatch: pytest.MonkeyPatch
) -> None:
    with served(application(projects), monkeypatch) as at:
        waiting = at.send(changes(lab.project_id, 0, wait=25))
        until(lambda: at.waiting == 1)
        time.sleep(0.2)
        started = time.monotonic()
        projects.close()
        status, body = answer(waiting)
        assert time.monotonic() - started < SOON
        assert (status, body["detail"]) == (503, say("closed", name="lab"))
    assert projects.live(lab.project_id) is None  # the wait did not open it again


def test_a_wait_goes_on_when_the_owner_opens_the_project_anew(
    projects: Projects, lab: Project, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """A database that was replaced behind the owner is closed and opened again by the
    next request. The wait that began on the old store goes on with the new one."""
    commit(lab)
    database = lab.folder / ".isd" / "studio.sqlite3"
    projects.close()  # which leaves the database whole in its one file
    shutil.copyfile(database, tmp_path / "copy")
    opened = projects.get(lab.project_id)
    with served(application(projects), monkeypatch) as at:
        query = changes(lab.project_id, 1, lineage=opened.store.lineage, wait=25)
        waiting = at.send(query)
        until(lambda: at.waiting == 1)
        time.sleep(0.2)
        os.replace(tmp_path / "copy", database)
        anew = projects.get(lab.project_id)  # finds the file replaced
        assert anew is not opened and anew.owner and opened.store.closed
        time.sleep(0.2)
        assert at.waiting == 1
        started = time.monotonic()
        commit(anew)
        status, body = answer(waiting)
        assert time.monotonic() - started < SOON
        assert (status, revisions(body)) == (200, [2])


@pytest.mark.parametrize("closed", ["before the wait began", "during the read"])
def test_a_store_closed_under_a_request_is_taken_anew(
    projects: Projects,
    lab: Project,
    monkeypatch: pytest.MonkeyPatch,
    closed: str,
) -> None:
    commit(lab)
    look, read = changes_api._open, changes_api._page
    calls: list[int] = []

    def opened_anew() -> None:
        projects.close()
        projects.get(lab.project_id)

    def opened(registry: Projects, name: str) -> Project:
        found = look(registry, name)
        if closed == "before the wait began":
            opened_anew()
        return found

    def page(
        registry: Projects, project: Project, after: int, lineage: str | None
    ) -> Changes:
        calls.append(after)
        if len(calls) == 1 and closed == "during the read":
            opened_anew()
        return read(registry, project, after, lineage)

    monkeypatch.setattr(changes_api, "_open", opened)
    monkeypatch.setattr(changes_api, "_page", page)
    with TestClient(application(projects)) as asked:
        reply = asked.get(changes(lab.project_id, 0, wait=25))
    assert reply.status_code == 200, reply.text
    assert revisions(reply.json()) == [1]


# The feed and the store ------------------------------------------------------------


def test_the_store_tells_its_listeners_of_commits_lineages_and_its_close(
    projects: Projects, lab: Project, caplog: pytest.LogCaptureFixture
) -> None:
    told: list[str] = []

    def failing() -> None:
        raise RuntimeError("a listener that fails")

    lab.store.listen(failing)
    stop = lab.store.listen(lambda: told.append("one"))
    lab.store.listen(lambda: told.append("two"))
    commit(lab)  # the commit holds, and the others are told
    assert lab.store.rev == 1 and told == ["one", "two"]
    stop()
    stop()  # twice is as good as once
    lab.store.set_lineage("00000000")
    assert told == ["one", "two", "two"]
    assert not lab.store.closed
    projects.close()
    assert lab.store.closed and told[-1] == "two" and len(told) == 4


def test_a_wake_after_the_loop_has_ended_is_no_error() -> None:
    feed = ChangeFeed()

    async def join() -> Any:
        with feed.waiter() as waiter:
            assert feed.waiting == 1
            return waiter

    waiter = asyncio.run(join())
    assert feed.waiting == 0
    waiter.wake()


def test_the_released_application_does_not_serve_it(projects: Projects) -> None:
    """A route without a row in ``policy/v1.py`` is refused (ADR 0006, section 4), so the
    application includes this one only once it has one, with a caller for it (#117)."""
    router = changes_router(projects)
    assert [route.path for route in router.routes if isinstance(route, APIRoute)] == [
        "/workspace/projects/{project}/changes"
    ]
    paths = runtime.app.openapi()["paths"]
    assert "/workspace/projects" in paths  # the document is the application's own
    assert not [path for path in paths if path.endswith("/changes")]
