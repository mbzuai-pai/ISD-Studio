"""The project routes in the preview (``isd_studio.project_routes``): there while a preview
runs and gone after it, the person's commands and reads, session tokens, and what follows
from a session's end."""

import asyncio
import json
import logging
import secrets
import threading
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from legacy_data import CSV, build_v1
from test_service_secret import bearer, sidecar
from test_service_secret import call as send
from test_workspace_preview import own_folders, previews, projects_folder  # noqa: F401

from isd_studio import preview, project_routes, runtime
from isd_studio.client import StudioClient
from isd_studio.policy.state import SettingsStore
from isd_studio.workspace.feed import ChangeFeed
from isd_studio.workspace.ids import new_ulid
from isd_studio.workspace.registry import Registry
from isd_studio.workspace.words import say
from isd_workspace_protocol.refs import ResourceRef

SERVICE, DESKTOP = secrets.token_hex(32), secrets.token_hex(32)
ADDED = {
    "/session",
    "/workspace/projects/{project}/changes",
    "/workspace/projects/{project}/commands",
    "/workspace/projects/{project}/commands/{command_id}",
    "/workspace/projects/{project}/commands/{command_id}/decision",
    "/workspace/projects/{project}/events",
    "/workspace/projects/{project}/array",
    "/workspace/projects/{project}/arrays",
    "/workspace/projects/{project}/figure",
    "/workspace/projects/{project}/picture",
    "/workspace/projects/{project}/files",
    "/workspace/projects/{project}/resolve",
    "/workspace/projects/{project}/resource",
    "/workspace/projects/{project}/resources",
    "/workspace/projects/{project}/sequences",
    "/workspace/projects/{project}/sequences/find",
    "/workspace/projects/{project}/state",
    "/workspace/projects/{project}/structure",
    "/workspace/projects/{project}/table",
    "/workspace/projects/{project}/text",
    "/workspace/projects/{project}/versions",
}


def until(true: Callable[[], bool], seconds: float = 10.0) -> None:
    end = time.monotonic() + seconds
    while not true():
        assert time.monotonic() < end, "it did not happen"
        time.sleep(0.02)


def command(op: str, *targets: str, **args: object) -> dict[str, Any]:
    return {
        "protocol": 1,
        "id": new_ulid(),
        "op": op,
        "targets": [{"uri": uri} for uri in targets],
        "args": args,
    }


class Window:
    """The application of a preview, as the desktop and its sessions reach it."""

    def __init__(self, client: TestClient) -> None:
        self.client = client

    def ask(
        self, credential: str, method: str, path: str, body: object = None
    ) -> tuple[int, Any]:
        reply = self.client.request(method, path, json=body, headers=bearer(credential))
        return reply.status_code, reply.json()

    def person(self, method: str, path: str, body: object = None) -> Any:
        status, said = self.ask(DESKTOP, method, path, body)
        assert status in (200, 201), said
        return said

    def project(self, name: str = "Lab") -> tuple[int, str]:
        number = self.person("POST", "/workspace/projects", {"name": name})["id"]
        entry = runtime.app.state.sessions.registry.entry(number)
        return number, entry.uuid

    def dataset(self, number: int, uuid: str) -> str:
        """A dataset that the person has labelled 'Main'."""
        body = {"filename": "a.csv", "text": CSV}
        self.person("POST", f"/workspace/projects/{number}/datasets", body)
        path = f"/workspace/projects/{number}/resources?kind=dataset"
        uri = str(self.person("GET", path)["items"][0]["ref"]["uri"])
        sent = command("workspace.label", uri, label="Main")
        self.person("POST", f"/workspace/projects/{number}/commands", sent)
        return uri

    def session(self, uuid: str, name: str = "s1") -> str:
        """A session that runs inside Studio, and its token."""
        runtime.app.state.permissions.start_session(uuid, name)
        project = ResourceRef(uri=f"isd://{uuid}/")
        made = asyncio.run(runtime.app.state.sessions.tokens.mint(name, project))
        return str(made.token.get_secret_value())

    def follow(self, number: int, session: str) -> None:
        sent = command("workspace.follow", session=session)
        self.person("POST", f"/workspace/projects/{number}/commands", sent)

    def followed(self, number: int) -> object:
        state = self.person("GET", f"/workspace/projects/{number}/state")
        return state["follow_agent"]


@contextmanager
def window() -> Iterator[Window]:
    with TestClient(runtime.app, base_url="http://127.0.0.1") as client:
        yield Window(client)


@pytest.fixture
def desktop(request: pytest.FixtureRequest) -> Iterator[None]:
    """The released application's state as the desktop's service sets it, and put back
    after. (``monkeypatch`` would delete what a ``State`` holds.)"""
    request.getfixturevalue("previews")
    state = runtime.app.state._state
    before = dict(state)
    state.update(service_secret=SERVICE, desktop_secret=DESKTOP, changes=ChangeFeed())
    state.pop("port", None)
    yield
    state.clear()
    state.update(before)


def only_the_routes_look(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(project_routes, "LOOK_SECONDS", 600)


def looked_at_often(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(project_routes, "LOOK_SECONDS", 0.05)


def revoked_elsewhere(data: Path, uuid: str, session: str) -> None:
    """As another service on the same data folder ends a session."""
    store = SettingsStore(Registry(data))
    store.change(uuid, lambda draft: draft.revoke(session))


@pytest.mark.parametrize("by", ["the window", "the SDK"])
def test_no_copy_is_kept_of_a_chosen_file(
    by: str, desktop: None, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Both send a file's text, which Studio cannot tell from a pasted table, and the
    columns that were not chosen must not lie where agents read (ADR 0024)."""
    chosen = tmp_path / "elsewhere" / "cohort.csv"
    chosen.parent.mkdir()
    chosen.write_text("id,sequence,patient\nr1,GGGAAACCC,somebody\n", encoding="utf-8")
    with window() as studio:
        number, _ = studio.project()
        if by == "the window":  # pages/Projects.tsx: the file's name and its text
            body = {"filename": chosen.name, "text": chosen.read_text("utf-8")}
            done = studio.person("POST", f"/workspace/projects/{number}/datasets", body)
        else:
            sdk = StudioClient()
            monkeypatch.setattr(sdk, "_object", studio.person)
            done = sdk.import_dataset(number, chosen)
        assert done["record_count"] == 1
        folder = Path(runtime.app.state.sessions.registry.entry(number).folder)
    held = [file for file in folder.rglob("*") if file.is_file()]
    assert any(file.parent.name == "data" for file in held)  # the chosen columns
    assert [file.name for file in held if b"somebody" in file.read_bytes()] == []


# There and gone ----------------------------------------------------------------------


def paths_of(app: Any) -> set[str]:
    app.openapi_schema = None
    return set(app.openapi()["paths"])


def test_the_routes_are_added_for_a_preview_and_taken_out_again(desktop: None) -> None:
    app = runtime.app
    app.openapi_schema = None
    document = json.dumps(app.openapi(), sort_keys=True)
    routes = len(app.router.routes)
    lifespan = app.router.lifespan_context
    assert not ADDED & paths_of(app)
    for _ in range(2):  # a second run adds them once, not twice
        with window():
            assert ADDED <= paths_of(app)
            assert len(app.router.routes) == routes + 11
            assert app.state.sessions is not None
            assert app.state.permissions is not None
        assert len(app.router.routes) == routes
        assert app.router.lifespan_context is lifespan
        assert json.dumps(app.openapi(), sort_keys=True) == document
        assert app.state.sessions is None and app.state.permissions is None
        assert app.state.sessions_changed is None
    assert not [t for t in threading.enumerate() if t.name == "isd-projects"]


def test_without_the_variable_there_are_no_project_routes(
    desktop: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv(preview.VARIABLE)
    with window() as studio:
        assert runtime.app.state.sessions is None
        for path in ("state", "changes?after=0", "resources"):
            status, _ = studio.ask(DESKTOP, "GET", f"/workspace/projects/1/{path}")
            assert status == 404, path
        status, said = studio.ask(DESKTOP, "GET", "/session")
        assert status == 404, said
    assert not [t for t in threading.enumerate() if t.name == "isd-projects"]


def test_a_project_of_version_1_that_nothing_has_used_is_said_to_be_that(
    request: pytest.FixtureRequest, private_data_directory: Path, tmp_path: Path
) -> None:
    """It is in the list and has no folder yet: nothing about removing and adding again."""
    number = build_v1(private_data_directory, tmp_path / "outside").ids["alpha"]
    request.getfixturevalue("desktop")
    with window() as studio:
        state = f"/workspace/projects/{number}/state"
        status, said = studio.ask(DESKTOP, "GET", state)
        assert (status, said["detail"]) == (
            404,
            say("project_not_copied", name="Alpha"),
        )
        _, said = studio.ask(DESKTOP, "GET", "/workspace/projects/999/state")
        assert said["detail"] != say("project_not_copied", name="Alpha")
        assert "999" in said["detail"]
        studio.person("GET", f"/workspace/projects/{number}")  # which copies it
        assert studio.ask(DESKTOP, "GET", state)[0] == 200


# The real service --------------------------------------------------------------------


@pytest.mark.usefixtures("previews")
def test_the_desktops_service_serves_the_person_and_an_external_session(
    tmp_path: Path,
) -> None:
    data, shell = tmp_path / "data", secrets.token_hex(32)
    with sidecar(data, secrets.token_hex(32), shell=shell) as service:

        def ask(
            who: str, method: str, path: str, body: object = None
        ) -> tuple[int, Any]:
            code, _, raw = send(service.port, method, path, bearer(who), body)
            return code, json.loads(raw)

        assert ask(shell, "POST", "/workspace/projects", {"name": "Lab"})[0] == 201
        assert ask(shell, "POST", "/workspace/projects", {"name": "Other"})[0] == 201
        status, said = ask(
            shell,
            "POST",
            "/workspace/projects/1/datasets",
            {"filename": "a.csv", "text": CSV},
        )
        assert status == 201, said
        _, listed = ask(shell, "GET", "/workspace/projects/1/resources?kind=dataset")
        uri = listed["items"][0]["ref"]["uri"]
        sent = command("workspace.label", uri, label="Main")
        status, said = ask(shell, "POST", "/workspace/projects/1/commands", sent)
        assert (status, said["status"]) == (200, "applied"), said
        status, page = ask(shell, "GET", "/workspace/projects/1/changes?after=0")
        operations = [revision["op"] for revision in page["revisions"]]
        assert operations[-1] == "workspace.label", operations

        status, said = ask(
            shell, "POST", "/permissions/projects/1/external-sessions", {}
        )
        assert status == 200, said
        (outside,) = said["sessions"]
        token_file = Path(outside["token_file"])
        assert token_file.parent == data / "run" / "sessions"
        lines = token_file.read_text().splitlines()
        held = json.loads(lines[1])
        assert lines[0] == "1" and held["url"] == service.url
        token = held["token"]
        status, said = ask(token, "GET", "/session")
        assert (status, said["project_id"]) == (200, 1)
        assert ask(token, "GET", "/workspace/projects/1/changes?after=0")[0] == 200
        for path in (
            "/workspace/projects/2/changes?after=0",
            "/workspace/projects/1",
            "/workspace/projects",
            "/permissions/projects/1",
        ):
            assert ask(token, "GET", path)[0] == 401, path

        # its use is noted, for the limit that a session without use runs into
        _, said = ask(shell, "GET", "/permissions/projects/1")
        assert said["sessions"][0]["last_used"] is not None, said

        path = f"/permissions/projects/1/sessions/{outside['session']}"
        assert ask(shell, "DELETE", path)[0] == 200
        assert ask(token, "GET", "/session")[0] == 401
        assert not token_file.exists()


@pytest.mark.usefixtures("previews")
def test_a_stop_ends_the_streams_and_closes_every_project(
    tmp_path: Path,
) -> None:
    shell = secrets.token_hex(32)
    streams: list[tuple[int, str]] = []
    with sidecar(tmp_path / "data", secrets.token_hex(32), shell=shell) as service:
        code, _, _ = send(
            service.port, "POST", "/workspace/projects", bearer(shell), {"name": "Lab"}
        )
        assert code == 201
        _, _, raw = send(
            service.port,
            "GET",
            "/workspace/projects/1/changes?after=0",
            bearer(shell),
        )
        path = (
            f"/workspace/projects/1/events?after=0&lineage={json.loads(raw)['lineage']}"
        )

        def follow() -> None:
            code, _, body = send(service.port, "GET", path, bearer(shell))
            streams.append((code, body.decode()))

        reading = threading.Thread(target=follow)
        reading.start()
        time.sleep(1.0)
        assert reading.is_alive()  # the stream is open
        service.process.stdin.close()  # type: ignore[union-attr]
        stopping = time.monotonic()
        service.process.wait(timeout=10)
        assert time.monotonic() - stopping < 6
        reading.join(10)
    ((code, body),) = streams
    assert code == 200 and "event: state" in body
    store = projects_folder() / "Lab" / ".isd"
    assert not list(store.glob("studio.sqlite3-*"))


def test_two_services_hand_an_external_session_over(
    tmp_path: Path, request: pytest.FixtureRequest
) -> None:
    """Only the owner of a project serves it. When it stops, the other that opens the
    project writes the session a new token at the same path."""
    request.getfixturevalue("previews")
    data = tmp_path / "data"
    one, two = secrets.token_hex(32), secrets.token_hex(32)

    def ask(
        port: int, who: str, method: str, path: str, body: object = None
    ) -> tuple[int, Any]:
        code, _, raw = send(port, method, path, bearer(who), body)
        return code, json.loads(raw)

    state = "/workspace/projects/1/state"
    externals = "/permissions/projects/1/external-sessions"
    with sidecar(data, secrets.token_hex(32), shell=one) as first:
        created = ask(first.port, one, "POST", "/workspace/projects", {"name": "Lab"})
        assert created[0] == 201, created
        status, said = ask(first.port, one, "POST", externals, {})
        assert status == 200, said
        file = Path(said["sessions"][0]["token_file"])
        token = read_token(file)["token"]
        with sidecar(data, secrets.token_hex(32), shell=two) as second:
            assert ask(second.port, two, "GET", state)[0] == 200  # it reads
            status, said = ask(second.port, two, "POST", externals, {})
            assert (status, said["code"]) == (409, "external_not_owner"), said
            assert ask(second.port, token, "GET", "/session")[0] == 401
            assert ask(first.port, token, "GET", "/session")[0] == 200
            assert read_token(file)["token"] == token

            first.process.stdin.close()  # type: ignore[union-attr]
            first.process.wait(timeout=10)
            assert read_token(file) == {"closed": True}
            assert ask(second.port, two, "GET", state)[0] == 200  # which takes it over
            until(lambda: "token" in read_token(file))
            held = read_token(file)
            assert held["url"] == second.url and held["token"] != token
            assert ask(second.port, held["token"], "GET", "/session")[0] == 200
    assert read_token(file) == {"closed": True}


def test_a_start_removes_the_token_files_of_launches_that_have_ended(
    desktop: None, private_data_directory: Path
) -> None:
    ended = private_data_directory / "run" / "sessions" / f"999999999-{'0' * 16}.token"
    with window() as studio:
        studio.project()
    ended.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    ended.write_text("1\n{}\n")
    with window():
        assert not ended.exists()


# The view grant ----------------------------------------------------------------------


def test_a_session_learns_of_a_focus_only_while_it_may_see_the_view(
    desktop: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    only_the_routes_look(monkeypatch)
    with window() as studio:
        number, uuid = studio.project()
        uri = studio.dataset(number, uuid)
        token = studio.session(uuid)
        studio.follow(number, "s1")
        commands = f"/workspace/projects/{number}/commands"

        def focus() -> object:
            sent = command("workspace.focus", uri)
            status, said = studio.ask(token, "POST", commands, sent)
            assert status == 200, said
            return said.get("effect")

        assert focus() == "shown"
        path = f"/permissions/projects/{number}/sessions/s1"
        studio.person("PATCH", path, {"grants": []})
        assert focus() is None


# When a session ends -----------------------------------------------------------------


@pytest.mark.parametrize("how", ["by the person", "started again"])
def test_follow_goes_off_as_the_person_ends_the_followed_session(
    how: str, desktop: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    only_the_routes_look(monkeypatch)
    with window() as studio:
        number, uuid = studio.project()
        studio.session(uuid)
        studio.follow(number, "s1")
        assert studio.followed(number) == "s1"
        if how == "by the person":
            studio.person("DELETE", f"/permissions/projects/{number}/sessions/s1")
        else:
            settings = runtime.app.state.permissions.registry.data_dir
            (settings / "permissions" / f"{uuid}.json").write_text("not settings")
            studio.person("POST", f"/permissions/projects/{number}/start-again")
        assert studio.followed(number) is None


def test_follow_goes_off_when_the_session_is_ended_with_no_call_to_this_service(
    desktop: None, monkeypatch: pytest.MonkeyPatch, private_data_directory: Path
) -> None:
    looked_at_often(monkeypatch)
    with window() as studio:
        number, uuid = studio.project()
        studio.session(uuid)
        studio.session(uuid, "s2")
        studio.follow(number, "s1")
        revoked_elsewhere(private_data_directory, uuid, "s2")
        time.sleep(0.3)
        assert studio.followed(number) == "s1"  # another session's end is not its
        revoked_elsewhere(private_data_directory, uuid, "s1")
        until(lambda: studio.followed(number) is None)


@pytest.mark.parametrize("ended", ["by the person", "elsewhere"])
def test_what_a_session_asked_is_void_once_it_has_ended(
    ended: str,
    desktop: None,
    monkeypatch: pytest.MonkeyPatch,
    private_data_directory: Path,
) -> None:
    if ended == "elsewhere":
        looked_at_often(monkeypatch)
    else:
        only_the_routes_look(monkeypatch)
    with window() as studio:
        number, uuid = studio.project()
        uri = studio.dataset(number, uuid)
        token = studio.session(uuid)
        sent = command("workspace.label", uri, label="Mine")
        commands = f"/workspace/projects/{number}/commands"
        status, said = studio.ask(token, "POST", commands, sent)
        assert (status, said["status"]) == (202, "pending_approval"), said
        read = f"{commands}/{sent['id']}"
        assert studio.person("GET", read)["status"] == "pending_approval"
        if ended == "by the person":
            studio.person("DELETE", f"/permissions/projects/{number}/sessions/s1")
        else:
            revoked_elsewhere(private_data_directory, uuid, "s1")
        until(lambda: studio.person("GET", read)["status"] != "pending_approval")
        answered = studio.person("GET", read)
        assert answered["error"]["code"] == "expired", answered


def test_settings_that_cannot_be_read_do_not_end_a_session(
    desktop: None, monkeypatch: pytest.MonkeyPatch, private_data_directory: Path
) -> None:
    looked_at_often(monkeypatch)
    with window() as studio:
        number, uuid = studio.project()
        uri = studio.dataset(number, uuid)
        token = studio.session(uuid)
        studio.follow(number, "s1")
        sent = command("workspace.label", uri, label="Mine")
        commands = f"/workspace/projects/{number}/commands"
        assert studio.ask(token, "POST", commands, sent)[0] == 202
        file = private_data_directory / "permissions" / f"{uuid}.json"
        good = file.read_bytes()
        file.write_text("not settings")
        time.sleep(0.3)
        assert studio.followed(number) == "s1"
        file.write_bytes(good)
        time.sleep(0.3)
        read = f"{commands}/{sent['id']}"
        assert studio.person("GET", read)["status"] == "pending_approval"


# Who waits, and what cannot be checked -----------------------------------------------


@pytest.mark.parametrize("who", ["no window", "an external session"])
def test_nobody_waits_where_nobody_can_answer(
    who: str, desktop: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    with window() as studio:
        number, uuid = studio.project()
        uri = studio.dataset(number, uuid)
        if who == "an external session":
            path = f"/permissions/projects/{number}/external-sessions"
            (outside,) = studio.person("POST", path, {})["sessions"]
            held = Path(outside["token_file"]).read_text().splitlines()[1]
            token = json.loads(held)["token"]
        else:
            token = studio.session(uuid)
            runtime.app.state.desktop_secret = None  # a service without a window
        sent = command("workspace.label", uri, label="Mine")
        status, said = studio.ask(
            token, "POST", f"/workspace/projects/{number}/commands", sent
        )
        assert (status, said["error"]["code"]) == (403, "denied"), said


def test_a_command_that_cannot_be_checked_is_to_be_sent_again(
    desktop: None,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    only_the_routes_look(monkeypatch)
    with window() as studio:
        number, uuid = studio.project()
        uri = studio.dataset(number, uuid)
        token = studio.session(uuid)
        commands = f"/workspace/projects/{number}/commands"
        asked = command("workspace.label", uri, label="Asked")
        assert studio.ask(token, "POST", commands, asked)[0] == 202
        sent = command("workspace.label", uri, label="Second")

        def unreadable() -> None:
            raise OSError("the folder of settings cannot be read")

        with monkeypatch.context() as broken, caplog.at_level(logging.WARNING):
            # which every snapshot begins with
            broken.setattr(runtime.app.state.permissions, "_look", unreadable)
            status, said = studio.ask(DESKTOP, "POST", commands, sent)
            assert (status, said["error"]["code"]) == (503, "unavailable"), said
            assert said["error"]["message"] == say("policy_unavailable")
            decision = f"{commands}/{asked['id']}/decision"
            status, said = studio.ask(DESKTOP, "POST", decision, {"allow": True})
            assert (status, said["detail"]) == (503, say("policy_unavailable"))
        assert "could not be checked" in caplog.text
        status, said = studio.ask(DESKTOP, "POST", commands, sent)
        assert (status, said["status"]) == (200, "applied"), said  # nothing was kept


# An external session's token file ----------------------------------------------------


def read_token(file: Path) -> dict[str, Any]:
    held = json.loads(file.read_text().splitlines()[1])
    assert isinstance(held, dict)
    return held


def test_an_external_session_has_a_token_while_its_project_is_held(
    desktop: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    looked_at_often(monkeypatch)
    with window() as studio:
        number, _ = studio.project()
        path = f"/permissions/projects/{number}/external-sessions"
        (outside,) = studio.person("POST", path, {})["sessions"]
        file = Path(outside["token_file"])
        first = read_token(file)["token"]
        time.sleep(0.3)
        assert read_token(file)["token"] == first  # not made anew at every look
    assert read_token(file) == {"closed": True}
    with window() as studio:  # the next run has not opened the project
        time.sleep(0.3)
        assert read_token(file) == {"closed": True}
        studio.person("GET", f"/workspace/projects/{number}/state")
        until(lambda: "token" in read_token(file))
        second = read_token(file)["token"]
        assert second != first
        assert studio.ask(second, "GET", "/session")[0] == 200
        assert studio.ask(first, "GET", "/session")[0] == 401
    assert read_token(file) == {"closed": True}


def test_a_session_is_made_for_a_project_that_the_run_has_not_opened(
    desktop: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    only_the_routes_look(monkeypatch)
    with window() as studio:
        number, _ = studio.project()
    with window() as studio:
        path = f"/permissions/projects/{number}/external-sessions"
        (outside,) = studio.person("POST", path, {})["sessions"]
        assert "token" in read_token(Path(outside["token_file"]))


def test_a_project_that_is_no_longer_held_closes_its_token_files(
    desktop: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    looked_at_often(monkeypatch)
    with window() as studio:
        number, _ = studio.project()
        path = f"/permissions/projects/{number}/external-sessions"
        (outside,) = studio.person("POST", path, {})["sessions"]
        file = Path(outside["token_file"])
        time.sleep(0.3)  # the look that sees it held
        runtime.app.state.sessions.registry.forget(number)
        status, _ = studio.ask(DESKTOP, "GET", f"/workspace/projects/{number}/state")
        assert status == 404  # which closes what was held
        until(lambda: read_token(file) == {"closed": True})
