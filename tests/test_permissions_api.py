"""The routes of a project's permission settings (ADR 0006, sections 5 and 8)."""

import asyncio
import json
import os
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from isd_studio import caller, permissions_api, runtime
from isd_studio.policy import v1
from isd_studio.policy.decide import decide
from isd_studio.policy.model import Allow, Ask, Call, Decision, Deny
from isd_studio.policy.state import SettingsStore
from isd_studio.workspace.registry import Registry
from isd_workspace_protocol import Actor, ResourceRef

SERVICE, DESKTOP = "1" * 64, "2" * 64
PROJECT = "6f1e2a40-3c5b-4d7e-8a19-0b2c4d6e8f10"
ADDRESS = "http://127.0.0.1:4100"
PROJECT_PATH = f"/permissions/projects/{PROJECT}"
SESSION_PATH = f"{PROJECT_PATH}/sessions/s1"


@dataclass
class Service:
    """One service on the data folder: its settings, its tokens and its application."""

    store: SettingsStore
    sessions: caller.Sessions
    client: TestClient

    def person(self, method: str, path: str, **sent: Any) -> tuple[int, Any]:
        reply = self.client.request(
            method, path, headers={"Authorization": f"Bearer {DESKTOP}"}, **sent
        )
        return reply.status_code, reply.json()

    def view(self, session: str = "s1") -> dict[str, Any]:
        status, said = self.person("GET", PROJECT_PATH)
        assert status == 200, said
        (found,) = [one for one in said["sessions"] if one["session"] == session]
        return dict(found)

    def token(self, session: str = "s1") -> str:
        ref = ResourceRef(uri=f"isd://{PROJECT}/")
        made = asyncio.run(self.sessions.tokens.mint(session, ref))
        return made.token.get_secret_value()

    def admits(self, token: str) -> int:
        reply = self.client.get(
            "/session", headers={"Authorization": f"Bearer {token}"}
        )
        return reply.status_code

    def decides(self, operation: str, session: str = "s1") -> Decision:
        call = Call(
            Actor(kind="agent", session=session),
            operation,
            project=PROJECT,
            project_known=True,
            scope="models.predict",
        )
        return decide(call, self.store.snapshot())


def service(data: Path) -> Service:
    registry = Registry(data)
    store = SettingsStore(registry)
    sessions = caller.Sessions.of(ADDRESS, registry, store.snapshot)
    app = FastAPI(dependencies=[v1.GATE])
    app.state.service_secret, app.state.desktop_secret = SERVICE, DESKTOP
    app.state.sessions, app.state.permissions = sessions, store
    app.include_router(permissions_api.router)
    app.include_router(caller.session_router())
    app.add_middleware(runtime.RequireSecret)
    return Service(store, sessions, TestClient(app))


@pytest.fixture
def folder(tmp_path: Path) -> Path:
    (tmp_path / "Thesis").mkdir()
    return tmp_path / "Thesis"


@pytest.fixture
def number(private_data_directory: Path, folder: Path) -> int:
    entry = Registry(private_data_directory).new_project(
        "Thesis", PROJECT, folder, "k7m2q9xd"
    )
    return entry.project_id


@pytest.fixture
def studio(private_data_directory: Path, number: int) -> Iterator[Service]:
    made = service(private_data_directory)
    yield made
    made.sessions.tokens.close()


def test_a_project_nobody_has_changed_is_told_in_words(
    studio: Service, number: int
) -> None:
    status, said = studio.person("GET", PROJECT_PATH)
    assert (status, said) == (
        200,
        {
            "project": PROJECT,
            "name": "Thesis",
            "new_sessions": {
                "preset": "project",
                "words": "It edits files and runs commands inside the project. Before "
                "it writes elsewhere or uses the network, it asks you.",
            },
            "full": {
                "allowed": False,
                "warning": "With full access an agent's commands run without a sandbox "
                "and without asking you. They can read and change any file that your "
                "account can, Studio's own settings among them, and use the network.",
            },
            "sessions": [],
            "notes": [],
        },
    )
    assert studio.person("GET", f"/permissions/projects/{number}") == (status, said)


@pytest.mark.parametrize(
    "name", ["00000000-0000-4000-8000-000000000000", "999", "nothing"]
)
def test_a_project_that_is_not_listed_has_no_settings(
    studio: Service, name: str
) -> None:
    for method, path, body in (
        ("GET", "", None),
        ("PATCH", "", {"full_allowed": True}),
        ("PATCH", "/sessions/s1", {"preset": "ask"}),
        ("DELETE", "/sessions/s1", None),
    ):
        status, said = studio.person(
            method, f"/permissions/projects/{name}{path}", json=body
        )
        assert (status, said["code"]) == (404, "project_unknown"), said


ROUTES = [
    ("GET", PROJECT_PATH),
    ("PATCH", PROJECT_PATH),
    ("PATCH", SESSION_PATH),
    ("DELETE", SESSION_PATH),
]


@pytest.mark.parametrize(("method", "path"), ROUTES)
def test_only_the_desktop_secret_opens_the_settings(
    studio: Service, method: str, path: str
) -> None:
    studio.store.start_session(PROJECT, "s1")
    before = studio.store.read(PROJECT).kept
    body = {"full_allowed": True} if method == "PATCH" else None
    local = studio.client.request(
        method, path, headers={"Authorization": f"Bearer {SERVICE}"}, json=body
    )
    assert (local.status_code, local.json()) == (
        403,
        {"detail": v1.PERMISSIONS_IN_THE_WINDOW},
    )
    token = studio.token()
    for headers in ({"Authorization": f"Bearer {token}"}, {}):
        reply = studio.client.request(method, path, headers=headers, json=body)
        assert reply.status_code == 401
    assert studio.store.read(PROJECT).kept == before


def test_new_sessions_start_with_what_was_chosen(studio: Service) -> None:
    status, said = studio.person(
        "PATCH", PROJECT_PATH, json={"default_preset": "read-only"}
    )
    assert status == 200 and said["new_sessions"]["preset"] == "read-only", said
    assert said["notes"] and "next request" in said["notes"][0]
    studio.store.start_session(PROJECT, "s1")
    assert studio.view()["preset"] == "read-only"
    status, said = studio.person(
        "PATCH", PROJECT_PATH, json={"default_preset": "project"}
    )
    assert said["new_sessions"]["preset"] == "project"
    assert studio.store.read(PROJECT).held.default_preset is None  # unset
    assert studio.view()["preset"] == "read-only"  # one that runs keeps its own


@pytest.mark.parametrize("preset", ["full", "anything"])
def test_a_looser_default_is_refused_in_words(studio: Service, preset: str) -> None:
    status, said = studio.person(
        "PATCH", PROJECT_PATH, json={"default_preset": preset, "full_allowed": True}
    )
    assert (status, said["code"]) == (409, "default_preset_not_tighter")
    assert "tighter" in said["detail"] and "Nothing was changed." in said["detail"]
    assert studio.store.read(PROJECT).held.full_allowed is False  # nor the other half


@pytest.mark.parametrize(
    "body",
    [{"full_allowed": "yes"}, {"full_allowed": 1}, {"full": True}, {"grants": []}],
)
def test_a_body_of_another_shape_is_not_accepted(
    studio: Service, body: dict[str, object]
) -> None:
    status, _ = studio.person("PATCH", PROJECT_PATH, json=body)
    assert status == 422
    assert studio.store.read(PROJECT).held.full_allowed is False


def test_full_is_given_to_a_session_only_where_the_project_allows_it(
    studio: Service,
) -> None:
    studio.store.start_session(PROJECT, "s1")
    status, said = studio.person("PATCH", SESSION_PATH, json={"preset": "full"})
    assert (status, said["code"]) == (409, "full_not_allowed"), said
    assert "'Thesis'" in said["detail"]
    assert studio.view()["preset"] == "project"
    assert studio.person("PATCH", PROJECT_PATH, json={"full_allowed": True})[0] == 200
    assert studio.person("PATCH", SESSION_PATH, json={"preset": "full"})[0] == 200
    assert studio.view()["preset_in_force"] == "full"
    assert studio.view()["preset_words"] == "No sandbox and no questions."
    studio.person("PATCH", PROJECT_PATH, json={"full_allowed": False})
    assert studio.view()["preset_in_force"] == "project"


@pytest.mark.parametrize("preset", ["locked", "FULL", ""])
def test_a_preset_that_does_not_exist_is_refused(studio: Service, preset: str) -> None:
    studio.store.start_session(PROJECT, "s1")
    status, said = studio.person("PATCH", SESSION_PATH, json={"preset": preset})
    assert (status, said["code"]) == (409, "preset_unknown")
    assert studio.view()["preset"] == "project"


def test_grants_are_told_with_what_is_in_use(studio: Service, tmp_path: Path) -> None:
    studio.store.start_session(PROJECT, "s1")
    (tmp_path / "out").mkdir()
    grants = [
        {"operation": "workspace.view"},
        {"operation": "jobs.submit", "scope": "models.predict"},
        {"operation": "artifacts.export", "scope": str(tmp_path / "out" / ".")},
    ]
    status, said = studio.person(
        "PATCH", SESSION_PATH, json={"preset": "ask", "grants": grants}
    )
    assert status == 200, said
    export = os.path.realpath(tmp_path / "out")
    assert [(g["operation"], g["scope"]) for g in studio.view()["grants"]] == [
        ("artifacts.export", export),
        ("jobs.submit", "models.predict"),
        ("workspace.view", None),
    ]
    assert [g["words"] for g in studio.view()["grants"]] == [
        f"Write new files directly in {export} without asking you.",
        "Submit models.predict jobs without asking you.",
        (
            "See what you are looking at in Studio: your focus, your tabs and your "
            "selection."
        ),
    ]
    assert all(g["in_force"] for g in studio.view()["grants"])  # ``ask`` keeps them
    studio.person("PATCH", SESSION_PATH, json={"preset": "read-only"})
    held = {g["operation"]: g for g in studio.view()["grants"]}
    assert held["workspace.view"]["in_force"]  # it only reads
    for operation in ("jobs.submit", "artifacts.export"):
        assert not held[operation]["in_force"]
        assert held[operation]["why_not"].startswith("This session may only read")
    studio.person("PATCH", SESSION_PATH, json={"preset": "project"})
    assert all(g["in_force"] for g in studio.view()["grants"])  # they were kept


@pytest.mark.parametrize(
    ("grant", "code"),
    [
        ({"operation": "artifacts.remove"}, "grant_unknown"),
        ({"operation": "workspace.view", "scope": "all"}, "grant_unknown"),
        ({"operation": "jobs.submit"}, "grant_unknown"),
        ({"operation": "jobs.submit", "scope": ""}, "grant_unknown"),
        ({"operation": "jobs.submit", "scope": "a\nb"}, "grant_unknown"),
        ({"operation": "jobs.submit", "scope": "x" * 4097}, "grant_unknown"),
        (
            {"operation": "artifacts.export", "scope": "out"},
            "grant_folder_not_absolute",
        ),
    ],
)
def test_only_the_three_grants_are_given(
    studio: Service, grant: dict[str, str], code: str
) -> None:
    studio.store.start_session(PROJECT, "s1")
    status, said = studio.person(
        "PATCH", SESSION_PATH, json={"preset": "read-only", "grants": [grant]}
    )
    assert (status, said["code"]) == (409, code), said
    assert "Nothing was changed." in said["detail"]
    held = studio.view()
    assert held["preset"] == "project"
    assert [g["operation"] for g in held["grants"]] == ["workspace.view"]


@pytest.mark.parametrize("method", ["PATCH", "DELETE"])
def test_a_session_that_is_not_listed_is_not_made(studio: Service, method: str) -> None:
    status, said = studio.person(method, SESSION_PATH, json={"preset": "ask"})
    assert (status, said["code"]) == (404, "session_unknown")
    assert studio.store.read(PROJECT).held.sessions == {}


def test_a_change_holds_from_the_next_request(studio: Service) -> None:
    studio.store.start_session(PROJECT, "s1")
    assert isinstance(studio.decides("jobs.submit"), Ask)
    job = {"operation": "jobs.submit", "scope": "models.predict"}
    studio.person("PATCH", SESSION_PATH, json={"grants": [job]})
    assert studio.decides("jobs.submit") == Allow()
    studio.person("PATCH", SESSION_PATH, json={"preset": "read-only"})
    assert studio.decides("jobs.submit") == Deny("session_read_only")
    studio.person("PATCH", SESSION_PATH, json={"preset": "project", "grants": []})
    assert isinstance(studio.decides("jobs.submit"), Ask)


def test_revoking_a_session_of_studios_keeps_it_listed_as_ended(
    studio: Service,
) -> None:
    studio.store.start_session(PROJECT, "s1")
    token = studio.token()
    assert studio.admits(token) == 200
    status, said = studio.person("DELETE", SESSION_PATH)
    assert status == 200, said
    assert studio.admits(token) == 401
    ended = studio.view()
    assert ended["ended"] and ended["notes"][0].startswith("You ended")
    assert [g["in_force"] for g in ended["grants"]] == [False]
    assert studio.decides("workspace.state") == Deny("session_closed")
    studio.store.start_session(PROJECT, "s1")  # a resume does not bring it back
    assert studio.decides("workspace.state") == Deny("session_closed")
    status, said = studio.person("PATCH", SESSION_PATH, json={"preset": "ask"})
    assert (status, said["code"]) == (409, "session_revoked")


def external(studio: Service) -> tuple[str, Path]:
    studio.store.change(
        PROJECT,
        lambda d: d.add_session(
            "s1", origin="external", preset="project", grants=frozenset()
        ),
    )
    made = studio.sessions.tokens.serve_external("s1", PROJECT)
    return made.token.get_secret_value(), made.file


def test_revoking_an_external_session_takes_its_record_and_its_token(
    studio: Service,
) -> None:
    token, file = external(studio)
    assert studio.admits(token) == 200
    assert studio.view()["notes"][-1].startswith("A program outside Studio")
    status, said = studio.person("DELETE", SESSION_PATH)
    assert status == 200 and said["sessions"] == [], said
    assert not file.exists()
    assert studio.admits(token) == 401


def test_a_change_made_in_another_service_holds_in_the_owner(
    studio: Service, private_data_directory: Path
) -> None:
    token, file = external(studio)
    other = service(private_data_directory)
    assert studio.admits(token) == 200
    other.person("PATCH", SESSION_PATH, json={"preset": "read-only"})
    assert studio.decides("jobs.submit") == Deny("session_read_only")
    assert other.person("DELETE", SESSION_PATH)[0] == 200
    assert file.exists()  # the other service serves no token of it
    assert studio.admits(token) == 401
    assert not file.exists()
    other.sessions.tokens.close()


def test_what_a_move_left_behind_is_told(
    studio: Service, number: int, folder: Path, tmp_path: Path
) -> None:
    studio.person("PATCH", PROJECT_PATH, json={"full_allowed": True})
    studio.store.start_session(PROJECT, "s1")
    studio.person("PATCH", SESSION_PATH, json={"preset": "full"})
    (tmp_path / "moved").mkdir()
    entry = studio.store.registry.relocate(number, tmp_path / "moved")
    held = studio.view()
    why = (
        f"This was allowed for the folder at {folder.resolve()}. The project is now at "
        f"{entry.folder}, so allow it again if you still want it."
    )
    assert (held["preset"], held["preset_in_force"]) == ("full", "project")
    assert why in held["notes"]
    assert [(g["in_force"], g["why_not"]) for g in held["grants"]] == [(False, why)]


def test_what_a_forget_took_is_told(studio: Service, number: int, folder: Path) -> None:
    studio.store.start_session(PROJECT, "s1")
    studio.store.registry.forget(number)
    assert studio.person("GET", PROJECT_PATH)[0] == 404
    studio.store.registry.relocate(number, folder)  # opened again
    (grant,) = studio.view()["grants"]
    assert not grant["in_force"]
    assert grant["why_not"].startswith("Studio forgot this project")


def test_a_file_that_cannot_be_read_is_told_and_left(
    studio: Service, private_data_directory: Path
) -> None:
    studio.store.start_session(PROJECT, "s1")
    file = private_data_directory / "permissions" / f"{PROJECT}.json"
    file.write_text(json.dumps({"schema": 2}))
    for method, path, body in (
        ("GET", PROJECT_PATH, None),
        ("PATCH", PROJECT_PATH, {"full_allowed": True}),
        ("PATCH", SESSION_PATH, {"preset": "ask"}),
        ("DELETE", SESSION_PATH, None),
    ):
        status, said = studio.person(method, path, json=body)
        assert (status, said["code"]) == (409, "settings_newer"), said
        assert "Update Studio." in said["detail"]
    assert json.loads(file.read_text()) == {"schema": 2}


def test_the_released_application_serves_the_settings(
    number: int, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setitem(runtime.app.state._state, "desktop_secret", DESKTOP)
    with TestClient(runtime.app, base_url=ADDRESS) as client:
        reply = client.get(PROJECT_PATH, headers={"Authorization": f"Bearer {DESKTOP}"})
    assert reply.status_code == 200 and reply.json()["name"] == "Thesis"
