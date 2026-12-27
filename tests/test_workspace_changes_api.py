"""A project's changes and state (ADR 0003, sections 4 and 5): ``…/state``, the long-poll
``…/changes`` and the stream of server-sent events ``…/events``."""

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

from isd_studio import changes_api, client, runtime
from isd_studio.changes_api import Reader, changes_router
from isd_studio.workspace import store as project_store
from isd_studio.workspace.feed import ChangeFeed
from isd_studio.workspace.hazard import Hazard
from isd_studio.workspace.projects import Project, Projects
from isd_studio.workspace.store import ProjectStore
from isd_studio.workspace.visibility import visible, workspace_state
from isd_studio.workspace.words import say
from isd_workspace_protocol.revisions import Changes
from isd_workspace_protocol.state import Actor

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


def the_person() -> Reader:
    return Reader(Actor(kind="person"))


def application(
    projects: Projects, reading: Callable[[], Reader] = the_person
) -> FastAPI:
    app = FastAPI()
    app.state.changes = ChangeFeed()
    # As the released application has it, between the server and the route.
    app.add_middleware(runtime.RefuseCrossOrigin)
    app.include_router(changes_router(projects, reading))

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
        "state": None,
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
    def broken(self: ProjectStore, *args: object, **more: object) -> None:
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
    calls: list[object] = []

    def happens() -> None:
        commit(lab) if what == "a commit" else lab.store.set_lineage(new)

    def page(*args: Any) -> Any:
        calls.append(args)
        if len(calls) == 1 and when == "before the read":
            happens()
        found = read(*args)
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
        reopen = Projects._open

        def slowly(self: Projects, *args: Any, **kwargs: Any) -> Project:
            time.sleep(0.5)  # the old store is closed, and the new one not yet held
            return reopen(self, *args, **kwargs)

        monkeypatch.setattr(Projects, "_open", slowly)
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
    look, read = changes_api.open_to_read, changes_api._page
    calls: list[object] = []

    def opened_anew() -> None:
        projects.close()
        projects.get(lab.project_id)

    def opened(registry: Projects, name: str) -> Project:
        found = look(registry, name)
        if closed == "before the wait began":
            opened_anew()
        return found

    def page(*args: Any) -> Any:
        calls.append(args)
        if len(calls) == 1 and closed == "during the read":
            opened_anew()
        return read(*args)

    monkeypatch.setattr(changes_api, "open_to_read", opened)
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


# The stream of events --------------------------------------------------------------


def events(project: object, after: object, lineage: str, **more: object) -> str:
    query = urlencode({"after": after, "lineage": lineage, **more})
    return f"/workspace/projects/{project}/events?{query}"


def another(lineage: str) -> str:
    return "00000000" if lineage != "00000000" else "11111111"


def fields(block: str) -> dict[str, str]:
    """The fields of one block of a stream; a heartbeat's comment is under ``""``."""
    lines = (line.partition(":") for line in block.split("\n") if line)
    return {name: value.removeprefix(" ") for name, _, value in lines}


def blocks(text: str) -> list[dict[str, str]]:
    return [fields(block) for block in text.split("\n\n") if block]


class Listening:
    """A stream that is open on a served application."""

    def __init__(self, at: Served, path: str, last: int | None = None) -> None:
        self.connection = http.client.HTTPConnection("127.0.0.1", at.port, timeout=30)
        headers = {} if last is None else {"Last-Event-ID": str(last)}
        self.connection.request("GET", path, headers=headers)
        self.reply = self.connection.getresponse()

    def next(self) -> dict[str, str] | None:
        """The next event or heartbeat, or None once the stream has ended."""
        block = ""
        while line := self.reply.readline().decode():
            if line == "\n":
                return fields(block)
            block += line
        return None

    def event(self, *, states: bool = False) -> dict[str, str]:
        """The next event, heartbeats passed over, and ``state`` events unless ``states``.
        It may not wait for a heartbeat: an event that only one brought came too late."""
        started = time.monotonic()
        while True:
            block = self.next()
            assert block is not None, "the stream ended"
            assert time.monotonic() - started < SOON, "the event was slow to come"
            if "event" in block and (states or block["event"] != "state"):
                return block

    def ids(self, count: int) -> list[str]:
        return [self.event()["id"] for _ in range(count)]

    def ended(self) -> None:
        """Wait for the end of a stream that has no more events but a ``state``."""
        deadline = time.monotonic() + SOON
        while (block := self.next()) is not None:
            assert block.get("event") in (None, "state"), block
            assert time.monotonic() < deadline, "it did not end"

    def close(self) -> None:
        self.reply.close()
        self.connection.close()


def test_a_stream_sends_what_came_after_then_each_commit(
    projects: Projects, lab: Project, monkeypatch: pytest.MonkeyPatch
) -> None:
    commit(lab, 3)
    mine = lab.store.lineage
    with served(application(projects), monkeypatch) as at:
        stream = Listening(at, events(lab.project_id, 1, mine))
        assert stream.reply.status == 200
        assert stream.reply.headers["content-type"].startswith("text/event-stream")
        assert stream.reply.headers["cache-control"] == "no-store"
        seen = [stream.event(), stream.event()]
        until(lambda: at.waiting == 1)
        commit(lab)
        seen.append(stream.event())
        polled = answer(at.send(changes(lab.project_id, 1, lineage=mine)))[1]
        stream.close()
    assert [(each["event"], each["id"]) for each in seen] == [
        ("revision", "2"),
        ("revision", "3"),
        ("revision", "4"),
    ]
    assert [json.loads(each["data"]) for each in seen] == polled["revisions"]


def test_a_long_replay_comes_whole(
    projects: Projects, lab: Project, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(changes_api, "PAGE", 3)
    commit(lab, 7)
    with served(application(projects), monkeypatch) as at:
        stream = Listening(at, events(lab.project_id, 0, lab.store.lineage))
        assert stream.ids(7) == ["1", "2", "3", "4", "5", "6", "7"]
        stream.close()


def test_the_last_event_id_wins_over_after(
    projects: Projects, lab: Project, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A browser that connects again by itself keeps its URL, whose ``after`` is where
    it began, and says where it is with the header."""
    commit(lab, 4)
    with served(application(projects), monkeypatch) as at:
        stream = Listening(at, events(lab.project_id, 0, lab.store.lineage), last=2)
        assert stream.ids(2) == ["3", "4"]
        stream.close()


def test_only_a_revision_moves_the_clients_place(
    projects: Projects, lab: Project, monkeypatch: pytest.MonkeyPatch
) -> None:
    """An ``id`` is what a browser sends back, so nothing but a revision carries one."""
    monkeypatch.setattr(changes_api, "HEARTBEAT", 0.05)
    commit(lab, 2)
    with served(application(projects), monkeypatch) as at:
        stream = Listening(at, events(lab.project_id, 0, lab.store.lineage))
        assert stream.ids(2) == ["1", "2"]
        state = stream.event(states=True)
        assert state["event"] == "state" and "id" not in state
        assert [stream.next(), stream.next()] == [{"": "heartbeat"}] * 2
        lab.store.set_lineage(another(lab.store.lineage))
        reset = stream.event()
        stream.ended()
    assert reset["event"] == "reset" and "id" not in reset


@pytest.mark.parametrize(
    "how",
    [
        "a new lineage",
        pytest.param(
            "a restored backup",
            marks=pytest.mark.skipif(
                os.name == "nt", reason="Windows does not replace a file that is open"
            ),
        ),
        pytest.param(
            "a restored backup, its log removed first",
            marks=pytest.mark.skipif(
                os.name == "nt", reason="Windows does not remove an open file"
            ),
        ),
    ],
)
def test_a_restore_while_a_stream_is_open_ends_it_with_reset(
    projects: Projects,
    lab: Project,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    how: str,
) -> None:
    """A backup that is copied over the database tells nobody: the owner finds it at the
    stream's next heartbeat, with no other request to find it. With its log removed, the
    owner reads the backup under the old lineage until it looks."""
    if how != "a new lineage":
        monkeypatch.setattr(changes_api, "HEARTBEAT", 0.5)
    commit(lab)
    database = lab.folder / ".isd" / "studio.sqlite3"
    projects.close()  # which leaves the database whole in its one file
    shutil.copyfile(database, tmp_path / "backup")
    opened = projects.open(lab.folder)
    commit(opened, 2)
    before = opened.store.lineage
    with served(application(projects), monkeypatch) as at:
        stream = Listening(at, events(lab.project_id, 3, before))
        until(lambda: at.waiting == 1)
        time.sleep(0.2)
        started = time.monotonic()
        if how == "a new lineage":
            opened.store.set_lineage(another(before))
        else:
            if how.endswith("removed first"):  # what people are often told to do
                for name in ("studio.sqlite3-wal", "studio.sqlite3-shm"):
                    (database.parent / name).unlink(missing_ok=True)
            os.replace(tmp_path / "backup", database)
        reset = stream.event()
        assert time.monotonic() - started < SOON
        stream.ended()
        now = projects.get(lab.project_id)
        told = json.loads(reset["data"])
        assert (reset["event"], told["reset"], told["revisions"]) == ("reset", True, [])
        assert told["lineage"] == now.store.lineage != before
        assert told["rev"] == (3 if how == "a new lineage" else 1)
        # what it says is enough to open the next stream
        following = Listening(at, events(lab.project_id, told["rev"], told["lineage"]))
        until(lambda: at.waiting == 1)
        commit(now)
        assert following.ids(1) == [str(told["rev"] + 1)]
        following.close()


@pytest.mark.parametrize(
    "after,last,other",
    [(3, None, False), (0, 3, False), (1, None, True)],
    ids=["a later revision", "a later Last-Event-ID", "another lineage"],
)
def test_a_place_the_log_does_not_have_ends_the_stream_at_once(
    projects: Projects, lab: Project, after: int, last: int | None, other: bool
) -> None:
    commit(lab, 2)
    mine = lab.store.lineage
    query = events(lab.project_id, after, another(mine) if other else mine)
    headers = {} if last is None else {"Last-Event-ID": str(last)}
    with TestClient(application(projects)) as asked:
        (reset,) = blocks(asked.get(query, headers=headers).text)
    assert reset["event"] == "reset"
    told = json.loads(reset["data"])
    assert (told["rev"], told["lineage"], told["revisions"]) == (2, mine, [])


def test_a_client_that_ignores_reset_is_told_again_every_time(
    projects: Projects, lab: Project
) -> None:
    """It comes back with its old URL, after the wait that ``retry`` names: it gets no
    revision of the new log, whatever place it says it has."""
    commit(lab, 2)
    before = lab.store.lineage
    lab.store.set_lineage(another(before))
    commit(lab)  # the new log has a revision 3
    with TestClient(application(projects)) as asked:
        replies = [
            asked.get(events(lab.project_id, after, before), headers=headers)
            for after, headers in [
                (0, {}),
                (0, {}),
                (2, {}),
                (0, {"Last-Event-ID": "2"}),
                (0, {"Last-Event-ID": "2"}),
            ]
        ]
    for reply in replies:
        assert reply.status_code == 200
        (only,) = blocks(reply.text)
        assert (only["event"], only["retry"]) == ("reset", "5000")
        assert "id" not in only


@pytest.mark.parametrize(
    "query,last",
    [
        ("after=0", None),  # no lineage, which the next connection would need
        ("lineage=00000000", None),
        ("after=-1&lineage=00000000", None),
        ("after=0&lineage=NOT-ONE", None),
        ("after=0&lineage=00000000", "x"),
        ("after=0&lineage=00000000", "-1"),
        ("after=0&lineage=00000000", "99999999999999999999"),
    ],
)
def test_a_request_for_no_stream_is_refused(
    projects: Projects, lab: Project, query: str, last: str | None
) -> None:
    headers = {} if last is None else {"Last-Event-ID": last}
    with TestClient(application(projects)) as asked:
        reply = asked.get(
            f"/workspace/projects/{lab.project_id}/events?{query}", headers=headers
        )
    assert reply.status_code == 422, reply.text


def test_there_is_no_stream_of_a_project_the_list_does_not_have(
    projects: Projects,
) -> None:
    with TestClient(application(projects)) as asked:
        reply = asked.get(events(99, 0, "00000000"))
    assert reply.status_code == 404, reply.text


def test_a_store_that_cannot_be_read_is_said_by_the_status_of_a_stream(
    projects: Projects, lab: Project, monkeypatch: pytest.MonkeyPatch
) -> None:
    def broken(*args: object) -> None:
        raise sqlite3.OperationalError("disk I/O error at /somewhere")

    monkeypatch.setattr(changes_api, "_page", broken)
    with TestClient(application(projects)) as asked:
        reply = asked.get(events(lab.project_id, 0, lab.store.lineage))
    assert reply.status_code == 503
    assert reply.json() == {"detail": say("unreadable_now", name="lab")}


def test_a_store_that_can_no_longer_be_read_ends_the_stream(
    projects: Projects, lab: Project, monkeypatch: pytest.MonkeyPatch
) -> None:
    commit(lab)
    read = changes_api._page
    asked_of_it: list[int] = []

    def once(*args: Any) -> Any:
        asked_of_it.append(1)
        if len(asked_of_it) > 2:  # the answer's look, then the stream's first page
            raise sqlite3.OperationalError("disk I/O error")
        return read(*args)

    monkeypatch.setattr(changes_api, "_page", once)
    monkeypatch.setattr(changes_api, "HEARTBEAT", 0.05)
    with TestClient(application(projects)) as asked:
        reply = asked.get(events(lab.project_id, 0, lab.store.lineage))
    assert reply.status_code == 200
    sent = [
        (each["event"], each.get("id"))
        for each in blocks(reply.text)
        if "event" in each
    ]
    assert sent == [("revision", "1"), ("state", None)]


def test_a_service_that_stops_ends_its_streams(
    projects: Projects, lab: Project, monkeypatch: pytest.MonkeyPatch
) -> None:
    commit(lab)
    with served(application(projects), monkeypatch) as at:
        path = events(lab.project_id, 1, lab.store.lineage)
        streams = [Listening(at, path) for _ in range(3)]
        until(lambda: at.waiting == 3)
        started = time.monotonic()
        at.service.should_exit = True
        for stream in streams:
            stream.ended()
        at.thread.join(SOON)
        assert not at.thread.is_alive()
        assert time.monotonic() - started < SOON


def test_a_stream_opened_while_the_service_stops_sends_what_there_is_and_ends(
    projects: Projects, lab: Project
) -> None:
    commit(lab)
    app = application(projects)
    app.state.changes.close()
    with TestClient(app) as asked:
        reply = asked.get(events(lab.project_id, 0, lab.store.lineage))
    assert [(each["event"], each.get("id")) for each in blocks(reply.text)] == [
        ("revision", "1"),
        ("state", None),
    ]


def test_a_client_that_leaves_a_stream_stops_waiting(
    projects: Projects, lab: Project, monkeypatch: pytest.MonkeyPatch
) -> None:
    with served(application(projects), monkeypatch) as at:
        stream = Listening(at, events(lab.project_id, 0, lab.store.lineage))
        until(lambda: at.waiting == 1)
        stream.close()
        until(lambda: at.waiting == 0)


def test_a_client_that_reads_nothing_and_leaves_stops_waiting(
    projects: Projects, lab: Project, monkeypatch: pytest.MonkeyPatch
) -> None:
    """What it does not read holds the send, so the stream stands there, and not in its
    wait, when the client leaves."""
    uris = [f"isd://{lab.uuid}/dataset/{n}?v=sha256:{'0' * 64}" for n in range(1000)]
    for _ in range(30):  # some 3 MB, more than the buffers on the way take
        with lab.store.transaction(PERSON, "files.changed") as tx:
            for uri in uris:
                tx.changed(uri)
    with served(application(projects), monkeypatch) as at:
        path = events(lab.project_id, 0, lab.store.lineage)
        client = socket.create_connection(("127.0.0.1", at.port))
        client.sendall(f"GET {path} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n".encode())
        until(lambda: at.waiting == 1)
        time.sleep(1)
        client.close()
        until(lambda: at.waiting == 0)


def test_a_reader_streams_what_the_owner_commits_and_restores(
    reader: Projects, lab: Project, monkeypatch: pytest.MonkeyPatch
) -> None:
    commit(lab)
    with served(application(reader), monkeypatch) as at:
        stream = Listening(at, events(lab.project_id, 0, lab.store.lineage))
        assert stream.ids(1) == ["1"]
        until(lambda: at.waiting == 1)
        commit(lab)
        assert stream.ids(1) == ["2"]
        lab.store.set_lineage(another(lab.store.lineage))
        assert stream.event()["event"] == "reset"
        stream.ended()


@pytest.mark.parametrize(
    "service,by",
    [
        ("owner", "owner"),
        ("reader", "reader"),
        ("reader", "owner"),
        ("owner", "reader"),
    ],
)
def test_a_project_forgotten_ends_the_stream(
    projects: Projects,
    reader: Projects,
    lab: Project,
    monkeypatch: pytest.MonkeyPatch,
    service: str,
    by: str,
) -> None:
    """An owner that another service's forgetting passes by learns of it at a
    heartbeat."""
    monkeypatch.setattr(changes_api, "HEARTBEAT", 0.05)
    services = {"owner": projects, "reader": reader}
    serving = services[service]
    path = events(lab.project_id, 0, lab.store.lineage)
    with served(application(serving), monkeypatch) as at:
        stream = Listening(at, path)
        until(lambda: at.waiting == 1)
        time.sleep(0.2)
        services[by].forget(lab.project_id)
        stream.ended()
        until(lambda: at.waiting == 0)
        assert answer(at.send(path))[0] == 404  # which the next connection is told
    assert serving.live(lab.project_id) is None  # the stream did not open it again


@pytest.mark.skipif(os.name == "nt", reason="Windows does not remove an open file")
def test_a_stream_listens_to_the_store_that_a_heartbeat_opened_anew(
    projects: Projects, lab: Project, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A lock file that someone deleted guards nothing, so the owner opens the project
    again: the same log, in another store, whose commits the stream has to hear."""
    monkeypatch.setattr(changes_api, "HEARTBEAT", 0.05)
    with served(application(projects), monkeypatch) as at:
        stream = Listening(at, events(lab.project_id, 0, lab.store.lineage))
        until(lambda: at.waiting == 1)
        (lab.folder / ".isd" / "lock").unlink()
        until(lambda: lab.store.closed)
        now = projects.get(lab.project_id)
        assert now is not lab
        until(lambda: len(now.store._listeners) == 1)
        commit(now)
        assert stream.ids(1) == ["1"]
        stream.close()


def test_a_project_closed_by_its_owner_ends_the_stream(
    projects: Projects, lab: Project, monkeypatch: pytest.MonkeyPatch
) -> None:
    with served(application(projects), monkeypatch) as at:
        stream = Listening(at, events(lab.project_id, 0, lab.store.lineage))
        until(lambda: at.waiting == 1)
        time.sleep(0.2)
        projects.close()
        stream.ended()
    assert projects.live(lab.project_id) is None


def test_the_released_application_does_not_serve_it(projects: Projects) -> None:
    """A route without a row in ``policy/v1.py`` is refused (ADR 0006, section 4), so the
    application includes these only once they have one, with a caller for them (#117)."""
    router = changes_router(projects, the_person)
    mine = [route.path for route in router.routes if isinstance(route, APIRoute)]
    assert mine == [
        "/workspace/projects/{project}/state",
        "/workspace/projects/{project}/changes",
        "/workspace/projects/{project}/events",
    ]
    paths = runtime.app.openapi()["paths"]
    assert "/workspace/projects" in paths  # the document is the application's own
    assert not set(mine) & set(paths)


# The workspace state ---------------------------------------------------------------


def ref(name: str) -> dict[str, str]:
    return {"uri": f"isd://{'0' * 8}-0000-4000-8000-{'0' * 12}/artifact/{name}"}


ONE = {"kind": "agent", "session": "s-1"}
TWO = {"kind": "agent", "session": "s-2"}


def tab(number: str, by: dict[str, str] | None = None, visited: bool = False) -> Any:
    opened = {} if by is None else {"opened_by": by, "visited": visited}
    return {"ref": ref(number), "viewer": "figure", **opened}


# What the view operations write: a row for each key, and in ``open`` an entry for each
# resource and opener (ADR 0012).
ROWS: dict[str, Any] = {
    "focus": ref("1"),
    "focus_by": ONE,
    "open": [
        tab("1"),  # the person's
        tab("2", ONE),
        tab("3", ONE, visited=True),
        tab("3"),  # the person's too, since they looked at it
        tab("4", TWO),
        tab("5", TWO, visited=True),
        tab("5"),
        tab("6", {"kind": "local"}),
        {**tab("7", ONE), "hidden": True},  # one that the person closed
    ],
    "follow_agent": "s-1",
    "follow_paused": True,
    "selection": {
        "id": "current",
        "source": ref("1"),
        "items": [ref("1")],
        "shape": None,
        "summary": "three rows",
    },
    "marks": [
        {
            "id": "01JF7A0000000000000000000A",
            "source": ref("5"),
            "items": [ref("5")],
            "summary": "an outlier",
            "actor": TWO,
        }
    ],
}


def put(project: Project, **rows: Any) -> None:
    with project.store.change_state() as change:
        for key, value in rows.items():
            change.put(key, value)


def tabs(state: dict[str, Any]) -> str:
    return "".join(each["ref"]["uri"].rsplit("/", 1)[1] for each in state["open"])


class Session:
    """An agent session, whose ``workspace.view`` grant a test gives and takes away."""

    def __init__(self, view: bool, name: str = "s-1") -> None:
        self.view = view
        self.actor = Actor(kind="agent", session=name)

    def __call__(self) -> Reader:
        return Reader(self.actor, lambda: self.view)


@pytest.mark.parametrize(
    "who, view, seen",
    [
        (Actor(kind="person"), False, "12334556"),
        (Actor(kind="local"), False, "12334556"),
        (Actor(kind="studio"), False, "12334556"),
        (Actor(kind="agent", session="s-1"), False, "237"),
        (Actor(kind="agent", session="s-1"), True, "123357"),
        (Actor(kind="agent", session="s-2"), False, "45"),
        (Actor(kind="agent", session="s-2"), True, "13455"),
        (Actor(kind="agent", session="s-3"), False, ""),
        (Actor(kind="agent", session="s-3"), True, "135"),
        (Actor(kind="of a newer Studio"), False, ""),
        (Actor(kind="of a newer Studio"), True, "135"),
    ],
)
def test_what_a_reader_sees_of_the_state(who: Actor, view: bool, seen: str) -> None:
    whole = workspace_state("00000000", 4, 2, ROWS)
    given = visible(whole, who, view).model_dump(mode="json")
    assert tabs(given) == seen
    assert not any("hidden" in each for each in given["open"])
    all_of_it = who.kind in ("person", "local", "studio")
    everything = whole.model_dump(mode="json")
    assert tabs(everything) == "123345567"  # nothing is taken from it
    for kept in ("marks", "rev", "state_rev"):
        assert given[kept] == everything[kept]
    if all_of_it or view:
        for kept in ("focus", "focus_by", "selection", "follow_agent", "follow_paused"):
            assert given[kept] == everything[kept] is not None, kept
    else:
        # nor which of its own tabs the person has looked at, nor anything of Follow
        assert [each["visited"] for each in given["open"]] == [None] * len(seen)
        assert (given["focus"], given["focus_by"], given["selection"]) == (None,) * 3
        assert (given["follow_agent"], given["follow_paused"]) == (None, False)


def test_a_key_that_is_not_known_is_left_out_and_one_without_a_row_is_empty() -> None:
    """A row cannot say where the state stands: that is the store's own to say."""
    rows = {
        "of a newer Studio": {"x": 1},
        "lineage": "11111111",
        "rev": 9,
        "state_rev": 9,
    }
    state = workspace_state("00000000", 0, 1, rows)
    assert state.model_dump(mode="json") == {
        "lineage": "00000000",
        "state_rev": 1,
        "rev": 0,
        "focus": None,
        "focus_by": None,
        "open": [],
        "follow_agent": None,
        "follow_paused": False,
        "follow_tab": None,
        "selection": None,
        "marks": [],
    }


def state_of(project: object) -> str:
    return f"/workspace/projects/{project}/state"


def test_the_state_is_what_the_store_holds(projects: Projects, lab: Project) -> None:
    commit(lab, 2)
    with TestClient(application(projects)) as asked:
        before = asked.get(state_of(lab.project_id)).json()
        put(lab, **ROWS)
        after = asked.get(state_of(lab.project_id)).json()
    place = {"lineage": lab.store.lineage, "rev": 2}
    assert before == {
        **workspace_state(lab.store.lineage, 2, 0, {}).model_dump(mode="json"),
        **place,
    }
    whole = workspace_state(lab.store.lineage, 2, 1, ROWS)
    assert after == visible(whole, Actor(kind="person"), False).model_dump(mode="json")


@pytest.mark.parametrize("view", [False, True])
def test_every_way_to_the_state_gives_a_session_the_same_fields(
    projects: Projects, lab: Project, monkeypatch: pytest.MonkeyPatch, view: bool
) -> None:
    """ADR 0006, section 4: one function says what a session sees."""
    put(lab, **ROWS)
    mine = lab.store.lineage
    with served(application(projects, Session(view)), monkeypatch) as at:
        read = answer(at.send(state_of(lab.project_id)))[1]
        polled = answer(at.send(f"{changes(lab.project_id, 0)}&state_after=0"))[1]
        stream = Listening(at, events(lab.project_id, 0, mine))
        sent = stream.event(states=True)
        stream.close()
    assert read == polled["state"] == json.loads(sent["data"])
    assert tabs(read) == ("123357" if view else "237")
    assert (read["selection"] is None) != view


def test_a_state_that_cannot_be_read_is_said_and_the_log_is_still_given(
    projects: Projects, lab: Project
) -> None:
    commit(lab)
    put(lab, open="not a list of tabs")
    with TestClient(application(projects)) as asked:
        refused = asked.get(state_of(lab.project_id))
        waited = asked.get(f"{changes(lab.project_id, 0)}&state_after=0")
        streamed = asked.get(events(lab.project_id, 0, lab.store.lineage))
        log = asked.get(changes(lab.project_id, 0))
    for reply in (refused, waited, streamed):
        assert reply.status_code == 503
        assert reply.json() == {"detail": say("unreadable_now", name="lab")}
    assert revisions(log.json()) == [1]


def test_there_is_no_state_of_a_project_the_list_does_not_have(
    projects: Projects,
) -> None:
    with TestClient(application(projects)) as asked:
        assert asked.get(state_of("nothing")).status_code == 404


def test_a_service_that_only_reads_the_project_follows_the_owners_state(
    projects: Projects, lab: Project, reader: Projects, monkeypatch: pytest.MonkeyPatch
) -> None:
    mine = lab.store.lineage
    with served(application(reader), monkeypatch) as at:
        waiting = at.send(
            f"{changes(lab.project_id, 0)}&state_after=0&lineage={mine}&wait=25"
        )
        stream = Listening(at, events(lab.project_id, 0, mine))
        first = stream.event(states=True)
        until(lambda: at.waiting == 2)
        started = time.monotonic()
        put(lab, follow_paused=True)
        polled = answer(waiting)[1]
        second = stream.event(states=True)
        read = answer(at.send(state_of(lab.project_id)))[1]
        assert time.monotonic() - started < SOON
        stream.close()
    assert json.loads(first["data"])["state_rev"] == 0
    assert polled["state"] == json.loads(second["data"]) == read
    assert (read["state_rev"], read["follow_paused"]) == (1, True)


# Waiting for the state --------------------------------------------------------------


@pytest.mark.parametrize("named", [{}, {"after": 0}])
def test_a_waiting_client_is_answered_by_a_change_of_state(
    projects: Projects,
    lab: Project,
    monkeypatch: pytest.MonkeyPatch,
    named: dict[str, int],
) -> None:
    query = urlencode({"state_after": 0, "wait": 25, **named})
    with served(application(projects), monkeypatch) as at:
        waiting = at.send(f"/workspace/projects/{lab.project_id}/changes?{query}")
        until(lambda: at.waiting == 1)
        started = time.monotonic()
        put(lab, follow_paused=True)
        status, body = answer(waiting)
        assert time.monotonic() - started < SOON
    assert status == 200
    assert (body["revisions"], body["reset"]) == ([], False)
    assert (body["state"]["state_rev"], body["state"]["follow_paused"]) == (1, True)


def test_a_revision_alone_is_answered_without_the_state(
    projects: Projects, lab: Project
) -> None:
    put(lab, follow_paused=True)
    commit(lab)
    query = f"&state_after=1&lineage={lab.store.lineage}"
    with TestClient(application(projects)) as asked:
        body = asked.get(changes(lab.project_id, 0) + query).json()
    assert revisions(body) == [1] and body["state"] is None


def test_without_state_after_alone_there_are_no_revisions(
    projects: Projects, lab: Project
) -> None:
    commit(lab, 2)
    path = f"/workspace/projects/{lab.project_id}/changes?state_after=0"
    with TestClient(application(projects)) as asked:
        body = asked.get(path).json()
    assert (body["rev"], body["revisions"], body["state"]) == (2, [], None)


@pytest.mark.parametrize("named", [{}, {"after": 0}])
def test_a_change_of_state_does_not_answer_who_did_not_ask_for_the_state(
    projects: Projects,
    lab: Project,
    monkeypatch: pytest.MonkeyPatch,
    named: dict[str, int],
) -> None:
    query = urlencode({"after": 0, "wait": 1.5, **named})
    with served(application(projects), monkeypatch) as at:
        started = time.monotonic()
        waiting = at.send(f"/workspace/projects/{lab.project_id}/changes?{query}")
        until(lambda: at.waiting == 1)
        put(lab, follow_paused=True)
        body = answer(waiting)[1]
        assert time.monotonic() - started >= 1.4
    assert (body["revisions"], body["state"]) == ([], None)


@pytest.mark.parametrize(
    "query, status",
    [
        ("", 422),
        ("state_after=-1", 422),
        ("state_after=1", 422),  # a number of which log?
        ("state_after=0", 200),
    ],
)
def test_what_a_request_for_the_state_must_name(
    projects: Projects, lab: Project, query: str, status: int
) -> None:
    with TestClient(application(projects)) as asked:
        reply = asked.get(f"/workspace/projects/{lab.project_id}/changes?{query}")
    assert reply.status_code == status, reply.text


@pytest.mark.parametrize("what", ["a counter past the state's", "another lineage"])
def test_a_place_the_state_does_not_have_is_answered_with_reset(
    projects: Projects, lab: Project, what: str
) -> None:
    put(lab, follow_paused=True)
    mine = lab.store.lineage
    counter, named = (2, mine) if what.startswith("a counter") else (1, another(mine))
    path = f"/workspace/projects/{lab.project_id}/changes"
    with TestClient(application(projects)) as asked:
        started = time.monotonic()
        body = asked.get(f"{path}?state_after={counter}&lineage={named}&wait=25").json()
        assert time.monotonic() - started < SOON
    assert (body["reset"], body["lineage"], body["state"]) == (True, mine, None)


# The state in the stream -----------------------------------------------------------


def places(seen: list[dict[str, str]]) -> list[tuple[str, int]]:
    """Each event, with the revision or the state's counter that it carries."""
    counter = {"revision": "rev", "state": "state_rev"}
    return [
        (each["event"], json.loads(each["data"])[counter[each["event"]]])
        for each in seen
    ]


def test_a_stream_sends_the_state_after_the_replay_and_at_each_change(
    projects: Projects, lab: Project, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(changes_api, "PAGE", 2)  # the replay takes two reads
    commit(lab, 3)
    with served(application(projects), monkeypatch) as at:
        stream = Listening(at, events(lab.project_id, 0, lab.store.lineage))
        seen = [stream.event(states=True) for _ in range(4)]
        until(lambda: at.waiting == 1)
        put(lab, follow_paused=True)
        seen.append(stream.event(states=True))
        commit(lab)  # which leaves the state as it was
        seen.append(stream.event(states=True))
        put(lab, follow_paused=False)
        seen.append(stream.event(states=True))
        stream.close()
    assert places(seen) == [
        ("revision", 1),
        ("revision", 2),
        ("revision", 3),
        ("state", 0),
        ("state", 1),
        ("revision", 4),
        ("state", 2),
    ]
    assert all(("id" in each) == (each["event"] == "revision") for each in seen)
    assert json.loads(seen[3]["data"])["rev"] == 3


def test_a_client_that_connects_again_is_sent_the_state_as_it_is(
    projects: Projects, lab: Project, monkeypatch: pytest.MonkeyPatch
) -> None:
    put(lab, follow_paused=True)
    commit(lab)
    with served(application(projects), monkeypatch) as at:
        path = events(lab.project_id, 0, lab.store.lineage)
        for _ in range(2):
            stream = Listening(at, path, last=1)
            state = stream.event(states=True)
            assert places([state]) == [("state", 1)]
            stream.close()


def test_a_reset_comes_without_the_state(projects: Projects, lab: Project) -> None:
    put(lab, **ROWS)
    with TestClient(application(projects)) as asked:
        reply = asked.get(events(lab.project_id, 0, another(lab.store.lineage)))
    (only,) = blocks(reply.text)
    assert only["event"] == "reset" and json.loads(only["data"])["state"] is None


@pytest.mark.parametrize("how", ["woken", "at a heartbeat", "with a revision"])
def test_a_withdrawn_grant_reaches_a_stream_that_is_open(
    projects: Projects, lab: Project, monkeypatch: pytest.MonkeyPatch, how: str
) -> None:
    """ADR 0006, section 8: at once in the service that made the change, and elsewhere at
    the stream's next delivery or heartbeat."""
    if how == "at a heartbeat":
        monkeypatch.setattr(changes_api, "HEARTBEAT", 0.3)
    put(lab, **ROWS)
    session = Session(view=True)
    app = application(projects, session)
    with served(app, monkeypatch) as at:
        stream = Listening(at, events(lab.project_id, 0, lab.store.lineage))
        seen = json.loads(stream.event(states=True)["data"])
        until(lambda: at.waiting == 1)
        session.view = False
        if how == "woken":
            app.state.changes.wake_all()
        elif how == "with a revision":
            commit(lab)
            assert stream.event(states=True)["event"] == "revision"
        left = json.loads(stream.event(states=True)["data"])
        session.view = True
        app.state.changes.wake_all()
        again = json.loads(stream.event(states=True)["data"])
        stream.close()
    assert (tabs(seen), seen["focus"] is None) == ("123357", False)
    assert (tabs(left), left["focus"], left["selection"]) == ("237", None, None)
    assert left["state_rev"] == seen["state_rev"]  # the state is as it was
    assert tabs(again) == "123357"


@pytest.mark.parametrize("asked_for", ["state", "changes?state_after=0"])
def test_a_selection_made_after_a_withdrawal_is_not_sent(
    projects: Projects, lab: Project, asked_for: str
) -> None:
    """The person switches the view off and selects while the answer is being made."""
    put(lab, **ROWS)
    later = {**ROWS["selection"], "summary": "after the switch"}
    looks: list[None] = []

    def sees() -> bool:
        looks.append(None)
        if len(looks) > 1:
            return False
        put(lab, selection=later)
        return True

    session = Actor(kind="agent", session="s-1")
    with TestClient(application(projects, lambda: Reader(session, sees))) as asked:
        body = asked.get(f"/workspace/projects/{lab.project_id}/{asked_for}").json()
    assert body.get("state", body)["selection"] is None


def test_a_row_that_is_not_json_is_said_to_be_unreadable(
    projects: Projects, lab: Project
) -> None:
    put(lab, follow_paused=True)
    paths = (
        state_of(lab.project_id),
        f"{changes(lab.project_id, 0)}&state_after=0",
        events(lab.project_id, 0, lab.store.lineage),
    )
    for broken in ("{", "9" * 5000, "[" * 100_000 + "]" * 100_000):
        with lab.store.change_state() as change:
            change._db.execute("UPDATE state SET value = ?", (broken,))
        with TestClient(application(projects)) as asked:
            assert [asked.get(path).status_code for path in paths] == [503] * 3


def test_another_sessions_tab_that_does_not_say_visited_is_hidden() -> None:
    """``visited`` may be left out."""
    unsaid = {"ref": ref("7"), "viewer": "figure", "opened_by": TWO}
    whole = workspace_state("00000000", 0, 1, {"open": [unsaid]})
    assert visible(whole, Actor(kind="agent", session="s-1"), True).open == []


def test_a_tab_is_a_sessions_own_only_when_an_agent_session_opened_it() -> None:
    by = {"kind": "of a newer Studio", "session": "s-1"}
    unknown = {"ref": ref("8"), "viewer": "figure", "opened_by": by}
    whole = workspace_state("00000000", 0, 1, {"open": [unknown]})
    assert visible(whole, Actor(kind="agent", session="s-1"), True).open == []


def test_the_state_and_the_log_are_read_at_one_moment(
    lab: Project, monkeypatch: pytest.MonkeyPatch
) -> None:
    read = project_store._state_rev

    def meanwhile(db: sqlite3.Connection) -> int:
        """A commit and a change of state, after the revisions have been read."""
        monkeypatch.setattr(project_store, "_state_rev", read)
        commit(lab)
        put(lab, follow_paused=True)
        return read(db)

    monkeypatch.setattr(project_store, "_state_rev", meanwhile)
    page = lab.store.log_after(0, 10, with_state=True)
    assert (page.rev, page.state_rev, page.state) == (0, 0, {})


# What a reader may not see is not told to it -------------------------------------

# A session without ``workspace.view`` sees neither the person's selection nor their tabs.
SELECTED = ROWS["selection"]
OWN = [tab("2", ONE)]


@pytest.fixture
def looked(monkeypatch: pytest.MonkeyPatch) -> list[int]:
    """The state's counter after each read for a client that follows the state, so that a
    test can tell that a change was taken up and not delivered."""
    counters: list[int] = []
    read = changes_api._page

    def spy(*args: Any) -> Any:
        page, then = read(*args)
        if then is not None and then.state_rev is not None:
            counters.append(then.state_rev)
        return page, then

    monkeypatch.setattr(changes_api, "_page", spy)
    return counters


def taken_up(looked: list[int], counter: int) -> None:
    until(lambda: looked[-1:] == [counter])


def test_a_stream_says_nothing_of_a_change_that_its_reader_does_not_see(
    projects: Projects,
    lab: Project,
    monkeypatch: pytest.MonkeyPatch,
    looked: list[int],
) -> None:
    session = Session(view=False)
    with served(application(projects, session), monkeypatch) as at:
        stream = Listening(at, events(lab.project_id, 0, lab.store.lineage))
        first = stream.event(states=True)
        put(lab, selection=SELECTED)
        taken_up(looked, 1)
        put(lab, focus=ref("1"), open=[tab("1")])
        taken_up(looked, 2)
        put(lab, open=[tab("1"), *OWN])
        then = stream.event(states=True)
        stream.close()
    assert places([first, then]) == [("state", 0), ("state", 3)]
    state = json.loads(then["data"])
    assert (tabs(state), state["focus"], state["selection"]) == ("2", None, None)


def test_a_long_poll_waits_through_a_change_that_its_reader_does_not_see(
    projects: Projects,
    lab: Project,
    monkeypatch: pytest.MonkeyPatch,
    looked: list[int],
) -> None:
    query = urlencode({"state_after": 0, "wait": 25})
    with served(application(projects, Session(view=False)), monkeypatch) as at:
        waiting = at.send(f"/workspace/projects/{lab.project_id}/changes?{query}")
        taken_up(looked, 0)  # the first read, which it waits from
        put(lab, selection=SELECTED)
        taken_up(looked, 1)
        put(lab, focus=ref("1"))
        taken_up(looked, 2)
        assert at.waiting == 1
        started = time.monotonic()
        put(lab, open=OWN)
        body = answer(waiting)[1]
        assert time.monotonic() - started < SOON
    assert (tabs(body["state"]), body["state"]["state_rev"]) == ("2", 3)


def test_a_long_poll_whose_wait_is_over_says_the_counter_as_it_is(
    projects: Projects,
    lab: Project,
    monkeypatch: pytest.MonkeyPatch,
    looked: list[int],
) -> None:
    query = urlencode({"state_after": 0, "wait": 1.5})
    with served(application(projects, Session(view=False)), monkeypatch) as at:
        started = time.monotonic()
        waiting = at.send(f"/workspace/projects/{lab.project_id}/changes?{query}")
        taken_up(looked, 0)  # the first read, which it waits from
        put(lab, selection=SELECTED)
        body = answer(waiting)[1]
        assert time.monotonic() - started >= 1.4
    assert (body["state"]["state_rev"], body["state"]["selection"]) == (1, None)


def test_a_long_poll_that_comes_with_an_older_counter_is_answered_at_once(
    projects: Projects, lab: Project
) -> None:
    put(lab, selection=SELECTED)
    path = f"/workspace/projects/{lab.project_id}/changes?state_after=0&wait=25"
    with TestClient(application(projects, Session(view=False))) as asked:
        started = time.monotonic()
        body = asked.get(path).json()
        assert time.monotonic() - started < SOON
    assert (body["state"]["state_rev"], body["state"]["selection"]) == (1, None)


@pytest.mark.parametrize("who", ["a session that may see the view", "the person"])
def test_who_sees_a_selection_hears_of_it(
    projects: Projects, lab: Project, monkeypatch: pytest.MonkeyPatch, who: str
) -> None:
    reading = the_person if who == "the person" else Session(view=True)
    with served(application(projects, reading), monkeypatch) as at:
        stream = Listening(at, events(lab.project_id, 0, lab.store.lineage))
        stream.event(states=True)
        query = urlencode({"state_after": 0, "wait": 25})
        waiting = at.send(f"/workspace/projects/{lab.project_id}/changes?{query}")
        until(lambda: at.waiting == 2)
        put(lab, selection=SELECTED)
        sent = json.loads(stream.event(states=True)["data"])
        polled = answer(waiting)[1]["state"]
        stream.close()
    assert sent == polled and sent["selection"]["summary"] == "three rows"


def test_a_grant_that_changes_nothing_in_sight_is_not_told(
    projects: Projects,
    lab: Project,
    monkeypatch: pytest.MonkeyPatch,
    looked: list[int],
) -> None:
    """Nor is the next change of state taken for one because of the grant."""
    unsaid = [{"ref": ref("2"), "viewer": "figure", "opened_by": ONE}]
    put(lab, open=unsaid)
    session = Session(view=True)
    app = application(projects, session)
    with served(app, monkeypatch) as at:
        stream = Listening(at, events(lab.project_id, 0, lab.store.lineage))
        first = stream.event(states=True)
        until(lambda: at.waiting == 1)
        read = len(looked)
        session.view = False
        app.state.changes.wake_all()
        until(lambda: len(looked) > read)
        put(lab, marks=ROWS["marks"])  # a change that every reader is sent
        then = stream.event(states=True)
        stream.close()
    assert places([first, then]) == [("state", 1), ("state", 2)]


def test_a_withdrawal_answers_a_waiting_long_poll(
    projects: Projects,
    lab: Project,
    monkeypatch: pytest.MonkeyPatch,
    looked: list[int],
) -> None:
    """As it reaches a stream: at once, under the same counter."""
    put(lab, **ROWS)
    session = Session(view=True)
    app = application(projects, session)
    query = urlencode({"state_after": 1, "lineage": lab.store.lineage, "wait": 25})
    with served(app, monkeypatch) as at:
        waiting = at.send(f"/workspace/projects/{lab.project_id}/changes?{query}")
        taken_up(looked, 1)  # the first read, which it waits from
        started = time.monotonic()
        session.view = False
        app.state.changes.wake_all()
        body = answer(waiting)[1]
        assert time.monotonic() - started < SOON
    state = body["state"]
    assert (tabs(state), state["selection"], state["state_rev"]) == ("237", None, 1)


def test_a_change_that_was_passed_over_is_not_read_again(
    projects: Projects,
    lab: Project,
    monkeypatch: pytest.MonkeyPatch,
    looked: list[int],
) -> None:
    filtered: list[None] = []

    def spy(*args: Any) -> Any:
        filtered.append(None)
        return visible(*args)

    monkeypatch.setattr(changes_api, "visible", spy)
    with served(application(projects, Session(view=False)), monkeypatch) as at:
        stream = Listening(at, events(lab.project_id, 0, lab.store.lineage))
        stream.event(states=True)
        put(lab, selection=SELECTED)
        taken_up(looked, 1)
        read = len(filtered)
        commit(lab)
        assert stream.event(states=True)["event"] == "revision"
        put(lab, open=OWN)
        assert places([stream.event(states=True)]) == [("state", 2)]
        stream.close()
    assert len(filtered) == read + 1


def test_a_new_grant_shows_what_was_passed_over(
    projects: Projects,
    lab: Project,
    monkeypatch: pytest.MonkeyPatch,
    looked: list[int],
) -> None:
    session = Session(view=False)
    app = application(projects, session)
    with served(app, monkeypatch) as at:
        stream = Listening(at, events(lab.project_id, 0, lab.store.lineage))
        stream.event(states=True)
        put(lab, selection=SELECTED)
        taken_up(looked, 1)
        session.view = True
        app.state.changes.wake_all()
        shown = json.loads(stream.event(states=True)["data"])
        stream.close()
    assert (shown["state_rev"], shown["selection"]["summary"]) == (1, "three rows")


@pytest.mark.parametrize(
    "path, read", [("state", "snapshot"), ("changes?state_after=0", "log_after")]
)
def test_what_was_read_while_the_view_was_off_is_not_sent_when_it_is_on_again(
    projects: Projects,
    lab: Project,
    monkeypatch: pytest.MonkeyPatch,
    path: str,
    read: str,
) -> None:
    put(lab, **ROWS)
    on = [False]
    real = getattr(ProjectStore, read)

    def then_cleared_and_on(store: ProjectStore, *args: Any, **kwargs: Any) -> Any:
        """Once it has read: the person clears the selection and switches the view on."""
        got = real(store, *args, **kwargs)
        put(lab, selection=None)
        on[0] = True
        return got

    monkeypatch.setattr(ProjectStore, read, then_cleared_and_on)
    session = Actor(kind="agent", session="s-1")
    reading = lambda: Reader(session, lambda: on[0])
    with TestClient(application(projects, reading)) as asked:
        body = asked.get(f"/workspace/projects/{lab.project_id}/{path}").json()
    assert body.get("state", body)["selection"] is None


def test_the_store_tells_of_a_change_of_state_and_not_of_none(lab: Project) -> None:
    told: list[int] = []
    stop = lab.store.listen(lambda: told.append(lab.store.state_rev))
    put(lab, follow_paused=True)
    put(lab, follow_paused=True)  # the same: nothing changes
    with pytest.raises(RuntimeError), lab.store.change_state() as change:
        change.put("follow_paused", False)
        raise RuntimeError("given up")
    put(lab, follow_paused=False)
    stop()
    assert told == [1, 2]
