"""The routes of a project's permission settings (ADR 0006, sections 5 and 8)."""

import asyncio
import hashlib
import json
import os
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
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
from isd_studio.workspace.words import say
from isd_workspace_protocol import Actor, ResourceRef

SERVICE, DESKTOP = "1" * 64, "2" * 64
PROJECT = "6f1e2a40-3c5b-4d7e-8a19-0b2c4d6e8f10"
ADDRESS = "http://127.0.0.1:4100"
MADE = datetime(2026, 6, 1, 12, tzinfo=UTC)
PROJECT_PATH = f"/permissions/projects/{PROJECT}"
TRUST_PATH = f"{PROJECT_PATH}/trust"
EXTERNAL_PATH = f"{PROJECT_PATH}/external-sessions"
FILES = (".claude/settings.json", ".claude/settings.local.json", ".mcp.json")
SESSION_PATH = f"{PROJECT_PATH}/sessions/s1"


def utcnow() -> datetime:
    return datetime.now(UTC)


@dataclass
class Service:
    """One service on the data folder: its settings, its tokens and its application."""

    store: SettingsStore
    sessions: caller.Sessions
    app: FastAPI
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


def service(
    data: Path, *, owner: bool = True, clock: Callable[[], datetime] = utcnow
) -> Service:
    registry = Registry(data)
    store = SettingsStore(registry, now=clock)
    sessions = caller.Sessions.of(
        ADDRESS,
        registry,
        store.snapshot,
        owns=lambda project: owner,
        used=store.used,
    )
    app = FastAPI(dependencies=[v1.GATE])
    app.state.service_secret, app.state.desktop_secret = SERVICE, DESKTOP
    app.state.sessions, app.state.permissions = sessions, store
    app.include_router(permissions_api.router)
    app.include_router(caller.session_router())
    app.add_middleware(runtime.RequireSecret)
    return Service(store, sessions, app, TestClient(app))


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
            "new_sessions": {"preset": "project"},
            "full": {
                "lapsed": None,
                "allowed": False,
                "warning": "Under No limits an agent's commands run unconfined and "
                "without asking you. They can read and change any file that your "
                "account can, Studio's own settings among them, and use the network.",
            },
            "trust": {
                "trusted": False,
                "words": "You have not said that you trust this folder.",
                "files": [
                    {"name": name, "sha256": None, "changed": False} for name in FILES
                ],
                "note": "Studio does not yet load a project's Claude settings or "
                "servers, trusted or not.",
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
    ("PUT", f"{PROJECT_PATH}/trust"),
    ("DELETE", f"{PROJECT_PATH}/trust"),
    ("POST", f"{PROJECT_PATH}/external-sessions"),
    ("POST", f"{PROJECT_PATH}/start-again"),
]


@pytest.mark.parametrize(("method", "path"), ROUTES)
def test_only_the_desktop_secret_opens_the_settings(
    studio: Service, method: str, path: str
) -> None:
    studio.store.start_session(PROJECT, "s1")
    before = studio.store.read(PROJECT).held
    bodies: dict[str, dict[str, Any]] = {
        "PATCH": {"full_allowed": True},
        "PUT": {"files": {}},
        "POST": {},
    }
    body = bodies.get(method)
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
    assert studio.store.read(PROJECT).held == before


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
            "See what you are looking at in Studio: the tab in front, your other tabs "
            "and your selection."
        ),
    ]
    assert all(g["in_force"] for g in studio.view()["grants"])  # ``ask`` keeps them
    studio.person("PATCH", SESSION_PATH, json={"preset": "read-only"})
    held = {g["operation"]: g for g in studio.view()["grants"]}
    assert held["workspace.view"]["in_force"]  # it only reads
    for operation in ("jobs.submit", "artifacts.export"):
        assert not held[operation]["in_force"]
        assert held[operation]["why_not"].startswith("Not in force under Read only.")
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


def made(studio: Service, **asked: Any) -> tuple[str, Path, str]:
    """A new external session: its ID, its file and the token that is in the file."""
    status, said = studio.person("POST", EXTERNAL_PATH, json=asked)
    assert status == 200, said
    session_id = said["made"]
    (view,) = [one for one in said["sessions"] if one["session"] == session_id]
    file = Path(view["token_file"])
    token = json.loads(file.read_bytes().split(b"\n")[1])["token"]
    assert token not in json.dumps(said)  # the page is given the path alone
    assert said["notes"][0].startswith("Give the program the path")
    return session_id, file, token


def test_what_ends_or_withdraws_has_every_waiting_read_look_again(
    studio: Service, private_data_directory: Path
) -> None:
    woken: list[None] = []
    studio.app.state.changes = SimpleNamespace(wake_all=lambda: woken.append(None))
    studio.store.start_session(PROJECT, "s1")
    assert studio.person("PATCH", SESSION_PATH, json={"grants": []})[0] == 200
    assert len(woken) == 1
    assert studio.person("DELETE", SESSION_PATH)[0] == 200
    assert len(woken) == 2
    assert studio.person("PATCH", SESSION_PATH, json={"grants": []})[0] == 409
    assert len(woken) == 2  # nothing changed, so nobody is woken
    break_settings(private_data_directory)
    assert studio.person("POST", f"{PROJECT_PATH}/start-again")[0] == 200
    assert len(woken) == 3


def test_revoking_an_external_session_takes_its_record_and_its_token(
    studio: Service,
) -> None:
    session_id, file, token = made(studio)
    assert studio.admits(token) == 200
    status, said = studio.person("DELETE", f"{PROJECT_PATH}/sessions/{session_id}")
    assert status == 200 and said["sessions"] == [], said
    assert not file.exists()
    assert studio.admits(token) == 401


def test_a_revoke_holds_where_the_token_file_cannot_be_removed(
    studio: Service, monkeypatch: pytest.MonkeyPatch
) -> None:
    session_id, _, token = made(studio)

    def refuse(session_id: str) -> None:
        raise OSError("read-only folder")

    monkeypatch.setattr(studio.sessions.tokens, "discard_external", refuse)
    status, said = studio.person("DELETE", f"{PROJECT_PATH}/sessions/{session_id}")
    assert status == 200 and said["sessions"] == [], said
    assert studio.admits(token) == 401


def test_a_change_made_in_another_service_holds_in_the_owner(
    studio: Service, private_data_directory: Path
) -> None:
    session_id, file, token = made(studio)
    path = f"{PROJECT_PATH}/sessions/{session_id}"
    other = service(private_data_directory, owner=False)
    assert studio.admits(token) == 200
    other.person("PATCH", path, json={"preset": "read-only"})
    assert studio.decides("jobs.submit", session_id) == Deny("session_read_only")
    assert other.person("DELETE", path)[0] == 200
    assert file.exists()  # the other service serves no token of it
    assert studio.admits(token) == 401
    assert not file.exists()
    other.sessions.tokens.close()


def test_full_that_is_not_in_force_says_which_limits_are(
    studio: Service, number: int, folder: Path, tmp_path: Path
) -> None:
    studio.person("PATCH", PROJECT_PATH, json={"default_preset": "read-only"})
    studio.person("PATCH", PROJECT_PATH, json={"full_allowed": True})
    studio.store.start_session(PROJECT, "s1")
    studio.person("PATCH", SESSION_PATH, json={"preset": "full"})
    # allowed anew while the project is elsewhere, and then moved back: the session's
    # choice was for this folder, and the project's yes is now for the other one
    (tmp_path / "moved").mkdir()
    studio.store.registry.relocate(number, tmp_path / "moved")
    studio.person("PATCH", PROJECT_PATH, json={"full_allowed": True})
    studio.store.registry.relocate(number, folder)
    held = studio.view()
    assert (held["preset"], held["preset_in_force"]) == ("full", "read-only")
    said = (
        "No limits is not turned on for this project, so this session has the limits "
        "that new sessions start with: Read only."
    )
    assert held["notes"] == [said]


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
    assert held["grants"] == []
    assert [(g["operation"], g["why"]) for g in held["lapsed"]] == [
        ("workspace.view", why)
    ]
    # a later change erases nothing of it
    status, said = studio.person("PATCH", PROJECT_PATH, json={"default_preset": "ask"})
    assert status == 200 and said["full"]["allowed"] is False, said
    assert said["full"]["lapsed"] == why
    assert [g["why"] for g in studio.view()["lapsed"]] == [why]
    # sending back the grants that stand allows nothing again
    studio.person("PATCH", SESSION_PATH, json={"grants": held["grants"]})
    assert studio.view()["grants"] == [] and studio.view()["lapsed"] == []


def test_what_a_forget_took_is_told(studio: Service, number: int, folder: Path) -> None:
    studio.store.start_session(PROJECT, "s1")
    studio.store.registry.forget(number)
    assert studio.person("GET", PROJECT_PATH)[0] == 404
    studio.store.registry.relocate(number, folder)  # opened again
    assert studio.view()["grants"] == []
    (grant,) = studio.view()["lapsed"]
    assert grant["operation"] == "workspace.view"
    assert grant["why"].startswith("Studio forgot this project")
    view = {"operation": "workspace.view"}
    studio.person("PATCH", SESSION_PATH, json={"grants": [view]})  # allowed again
    assert [g["in_force"] for g in studio.view()["grants"]] == [True]
    assert studio.view()["lapsed"] == []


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
        assert "Use that newer version" in said["detail"]
    assert json.loads(file.read_text()) == {"schema": 2}


def test_the_released_application_serves_the_settings(
    number: int, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setitem(runtime.app.state._state, "desktop_secret", DESKTOP)
    with TestClient(runtime.app, base_url=ADDRESS) as client:
        reply = client.get(PROJECT_PATH, headers={"Authorization": f"Bearer {DESKTOP}"})
    assert reply.status_code == 200 and reply.json()["name"] == "Thesis"


# -- trust in the folder


def shown(studio: Service) -> dict[str, str | None]:
    """The files and what they say, as the page was told them."""
    status, said = studio.person("GET", PROJECT_PATH)
    assert status == 200, said
    return {one["name"]: one["sha256"] for one in said["trust"]["files"]}


def told(studio: Service) -> dict[str, Any]:
    status, said = studio.person("GET", PROJECT_PATH)
    assert status == 200, said
    return dict(said["trust"])


def test_trust_is_given_for_what_the_files_say(studio: Service, folder: Path) -> None:
    (folder / ".mcp.json").write_text("{}")
    files = shown(studio)
    assert files[".mcp.json"] == hashlib.sha256(b"{}").hexdigest()
    status, said = studio.person("PUT", TRUST_PATH, json={"files": files})
    assert status == 200 and said["trust"]["trusted"], said
    assert said["trust"]["words"] == (
        "You trust this folder, for the files as they are now."
    )
    assert studio.store.trust(PROJECT).trusted  # what a session's start asks
    (folder / ".mcp.json").write_text('{"mcpServers": {"x": {}}}')
    (folder / ".claude").mkdir()
    (folder / ".claude" / "settings.json").write_text("{}")
    held = told(studio)
    assert not held["trusted"] and not studio.store.trust(PROJECT).trusted
    assert held["words"].startswith(
        "These files changed since you trusted the folder: "
        ".claude/settings.json, .mcp.json."
    )
    changed = [one["name"] for one in held["files"] if one["changed"]]
    assert changed == [".claude/settings.json", ".mcp.json"]
    assert studio.person("PUT", TRUST_PATH, json={"files": shown(studio)})[0] == 200
    assert told(studio)["trusted"]
    status, said = studio.person("DELETE", TRUST_PATH)
    assert status == 200 and not said["trust"]["trusted"]
    assert said["trust"]["words"] == "You have not said that you trust this folder."


def test_trust_for_files_that_changed_meanwhile_is_not_given(
    studio: Service, folder: Path
) -> None:
    files = shown(studio)
    (folder / ".mcp.json").write_text("{}")  # after the page showed them
    status, said = studio.person("PUT", TRUST_PATH, json={"files": files})
    assert (status, said["code"]) == (409, "trust_files_changed"), said
    for wrong in ({}, {**shown(studio), "more": None}):
        status, said = studio.person("PUT", TRUST_PATH, json={"files": wrong})
        assert said["code"] == "trust_files_changed", wrong
    assert studio.store.trust(PROJECT).given is None


def test_a_folder_with_a_file_that_cannot_be_read_is_not_trusted(
    studio: Service, folder: Path
) -> None:
    files = shown(studio)
    assert studio.person("PUT", TRUST_PATH, json={"files": files})[0] == 200
    (folder / ".mcp.json").mkdir()
    held = told(studio)
    assert not held["trusted"] and held["files"] == []
    assert held["words"].startswith(f"Studio cannot read {folder.resolve()}")
    status, said = studio.person("PUT", TRUST_PATH, json={"files": files})
    assert (status, said["code"]) == (409, "trust_refused_unreadable")
    assert said["detail"].endswith("Nothing was changed.")


def test_trust_holds_only_in_the_folder_it_was_given_for(
    studio: Service, number: int, folder: Path, tmp_path: Path
) -> None:
    studio.person("PUT", TRUST_PATH, json={"files": shown(studio)})
    studio.store.registry.forget(number)
    studio.store.registry.relocate(number, folder)
    assert told(studio)["trusted"]  # a forget removes grants and nothing else
    (tmp_path / "moved").mkdir()
    entry = studio.store.registry.relocate(number, tmp_path / "moved")
    held = told(studio)
    assert not held["trusted"] and not studio.store.trust(PROJECT).trusted
    assert held["words"] == (
        f"You trusted this folder at {folder.resolve()}. The project is now at "
        f"{entry.folder}, so trust it again if you still do."
    )
    studio.store.carry(PROJECT, folder.resolve())  # the person located it
    assert told(studio)["trusted"]


# -- programs from outside


def test_a_program_from_outside_gets_a_file_and_no_view(studio: Service) -> None:
    session_id, file, token = made(studio)
    assert studio.admits(token) == 200
    view = studio.view(session_id)
    assert (view["origin"], view["ended"], view["grants"]) == ("external", False, [])
    assert view["preset"] == "project" and view["made"] and view["last_used"]
    assert view["notes"][-1].startswith("A program outside Studio")
    assert file.name == f"external-{session_id}.token"
    assert made(studio)[0] != session_id
    ended = made(studio, preset="read-only")[0]
    assert studio.view(ended)["preset"] == "read-only"


@pytest.mark.parametrize(
    ("preset", "code"), [("full", "full_not_allowed"), ("loose", "preset_unknown")]
)
def test_a_program_is_not_given_more_than_the_project_allows(
    studio: Service, preset: str, code: str
) -> None:
    status, said = studio.person("POST", EXTERNAL_PATH, json={"preset": preset})
    assert (status, said["code"]) == (409, code), said
    assert studio.store.read(PROJECT).held.sessions == {}


def test_only_the_owner_of_a_project_makes_one(
    private_data_directory: Path, number: int
) -> None:
    reader = service(private_data_directory, owner=False)
    status, said = reader.person("POST", EXTERNAL_PATH, json={})
    assert (status, said["code"]) == (409, "external_not_owner"), said
    assert "'Thesis' is not open in this Studio" in said["detail"]
    reader.app.state.sessions = None  # a service with no project routes
    status, said = reader.person("POST", EXTERNAL_PATH, json={})
    assert (status, said["code"]) == (409, "external_not_served")
    assert reader.store.read(PROJECT).held.sessions == {}


def test_a_service_that_has_not_said_it_owns_a_project_serves_nobody(
    private_data_directory: Path,
) -> None:
    registry = Registry(private_data_directory)
    store = SettingsStore(registry)
    sessions = caller.Sessions.of(ADDRESS, registry, store.snapshot)
    assert sessions.owns(PROJECT) is False


def test_a_file_that_cannot_be_written_leaves_no_session(
    studio: Service, private_data_directory: Path
) -> None:
    run = private_data_directory / "run"
    run.mkdir(mode=0o700, exist_ok=True)
    (run / "sessions").write_text("not a folder")
    status, said = studio.person("POST", EXTERNAL_PATH, json={})
    assert (status, said["code"]) == (409, "external_not_made"), said
    assert studio.store.read(PROJECT).held.sessions == {}


def clocked(data: Path) -> tuple[Service, list[datetime]]:
    at = [MADE]
    return service(data, clock=lambda: at[0]), at


def test_a_program_that_does_not_ask_for_a_day_has_ended(
    private_data_directory: Path, number: int
) -> None:
    studio, at = clocked(private_data_directory)
    session_id, file, token = made(studio)
    at[0] = MADE + timedelta(hours=24)
    assert studio.admits(token) == 200  # which is a use
    at[0] += timedelta(hours=24)
    assert studio.admits(token) == 200
    at[0] += timedelta(hours=24, seconds=1)
    assert studio.admits(token) == 401
    assert file.exists()
    view = studio.view(session_id)
    assert view["ended"]
    assert view["notes"][0] == (
        "It was not used for 24 hours, so it has ended. Make a new one."
    )
    assert studio.store.standing_externals(PROJECT) == []
    studio.sessions.tokens.close()


def test_a_program_has_ended_after_thirty_days_however_much_it_asks(
    private_data_directory: Path, number: int
) -> None:
    studio, at = clocked(private_data_directory)
    session_id, _, token = made(studio)
    for _ in range(30):
        at[0] += timedelta(hours=23)
        assert studio.admits(token) == 200
    at[0] = MADE + timedelta(days=30, seconds=1)
    assert studio.admits(token) == 401
    assert studio.view(session_id)["notes"][0].startswith(
        "It was made more than 30 days ago"
    )
    studio.sessions.tokens.close()


def test_a_use_is_noted_at_most_every_ten_minutes(
    private_data_directory: Path, number: int
) -> None:
    studio, at = clocked(private_data_directory)
    session_id, _, token = made(studio)
    file = private_data_directory / "permissions" / f"{PROJECT}.json"

    def noted() -> str | None:
        record = json.loads(file.read_text())["sessions"][session_id]
        said = record.get("last_used")
        assert said is None or isinstance(said, str)
        return said

    assert noted() is None
    assert studio.person("GET", PROJECT_PATH)[0] == 200  # not a use of it
    assert noted() is None
    assert studio.admits(token) == 200
    assert noted() == MADE.isoformat()
    before = file.stat().st_mtime_ns
    at[0] = MADE + timedelta(minutes=9, seconds=59)
    assert studio.admits(token) == 200
    assert (noted(), file.stat().st_mtime_ns) == (MADE.isoformat(), before)
    at[0] = MADE + timedelta(minutes=10)
    assert studio.admits(token) == 200
    assert noted() == at[0].isoformat()
    studio.sessions.tokens.close()


def test_noting_a_use_brings_nothing_back(studio: Service) -> None:
    session_id = made(studio)[0]
    studio.person("DELETE", f"{PROJECT_PATH}/sessions/{session_id}")
    studio.store.used(PROJECT, session_id)
    studio.store.used("00000000-0000-4000-8000-000000000000", session_id)
    assert studio.store.read(PROJECT).held.sessions == {}
    studio.store.start_session(PROJECT, "s1")
    before = studio.store.read(PROJECT).held
    studio.store.used(PROJECT, "s1")  # one of Studio's own has no such limit
    assert studio.store.read(PROJECT).held == before


def test_a_new_owner_writes_a_new_token_at_the_same_path(
    studio: Service, private_data_directory: Path
) -> None:
    session_id, file, old = made(studio)
    studio.store.start_session(PROJECT, "s1")
    studio.sessions.tokens.close()  # its owner stops
    assert file.read_bytes() == b'1\n{"closed": true}\n'
    successor = service(private_data_directory)
    assert successor.store.standing_externals(PROJECT) == [session_id]
    new = successor.sessions.tokens.serve_external(session_id, PROJECT)
    assert new.file == file
    assert new.token.get_secret_value() != old
    assert successor.admits(new.token.get_secret_value()) == 200
    assert successor.admits(old) == 401
    successor.sessions.tokens.close()


@pytest.mark.parametrize("owner", [True, False])
def test_the_file_of_a_stopped_owner_is_removed_by_an_owner_only(
    studio: Service, private_data_directory: Path, owner: bool
) -> None:
    session_id, file, _ = made(studio)
    studio.sessions.tokens.close()
    later = service(private_data_directory, owner=owner)
    assert later.person("DELETE", f"{PROJECT_PATH}/sessions/{session_id}")[0] == 200
    assert file.exists() is not owner  # closed, and holding no token
    if not owner:
        assert file.read_bytes() == b'1\n{"closed": true}\n'


# -- settings that cannot be read


def break_settings(data: Path, content: bytes = b"{") -> Path:
    file = data / "permissions" / f"{PROJECT}.json"
    file.write_bytes(content)
    return file


def test_damaged_settings_are_started_again_by_the_person(
    studio: Service, private_data_directory: Path
) -> None:
    studio.store.start_session(PROJECT, "s1")
    token = studio.token()
    _, outside_file, outside = made(studio)
    studio.person("PATCH", PROJECT_PATH, json={"full_allowed": True})
    file = break_settings(private_data_directory)
    status, said = studio.person("GET", PROJECT_PATH)
    assert (status, said["code"]) == (409, "settings_damaged")
    assert str(file) in said["detail"]  # the person is told which file
    status, said = studio.person("POST", f"{PROJECT_PATH}/start-again")
    assert status == 200, said
    assert said["sessions"] == [] and said["full"]["allowed"] is False
    (aside,) = file.parent.glob("*damaged*")
    assert aside.read_bytes() == b"{" and str(aside) in said["notes"][0]
    assert "start new ones" in said["notes"][0]
    assert studio.admits(token) == 401 and studio.admits(outside) == 401
    assert outside_file.read_bytes() == b'1\n{"closed": true}\n'
    # a record of the same name, made after, does not bring the old token to life
    studio.store.start_session(PROJECT, "s1")
    assert studio.admits(token) == 401


def test_a_newer_studios_settings_are_not_started_again(
    studio: Service, private_data_directory: Path
) -> None:
    studio.store.start_session(PROJECT, "s1")
    file = break_settings(private_data_directory, b'{"schema": 2}')
    status, said = studio.person("POST", f"{PROJECT_PATH}/start-again")
    assert (status, said["code"]) == (409, "settings_newer"), said
    assert "Use that newer version" in said["detail"]
    assert file.read_bytes() == b'{"schema": 2}'
    assert not list(file.parent.glob("*damaged*"))


@pytest.mark.parametrize("content", [b"{", b'{"schema": 2}'])
def test_an_agent_session_is_told_why_and_no_path(
    studio: Service, private_data_directory: Path, content: bytes
) -> None:
    studio.store.start_session(PROJECT, "s1")
    token = studio.token()
    _, _, outside = made(studio)
    token_id = token.split(".")[1]
    file = private_data_directory / "permissions" / f"{PROJECT}.json"
    before = file.read_bytes()
    break_settings(private_data_directory, content)
    for each in (token, outside):
        reply = studio.client.get(
            "/session", headers={"Authorization": f"Bearer {each}"}
        )
        assert (reply.status_code, reply.json()) == (
            403,
            {"detail": say("denied_settings_unreadable")},
        )
        assert "Ask the person" in reply.text
        for word in (str(private_data_directory), "permissions/", ".json", PROJECT):
            assert word not in reply.text
        # a wrong secret for the same token learns nothing
        wrong = studio.client.get(
            "/session", headers={"Authorization": f"Bearer {each[:-1]}x"}
        )
        assert wrong.status_code == 401 and wrong.json() == {"detail": runtime.REFUSED}
    # the holder can still check the service, and its token is kept until it can be read
    assert studio.sessions.tokens.proof(token_id, "0" * 32) is not None
    asyncio.run(studio.sessions.tokens.renew("s1"))
    file.write_bytes(before)
    assert studio.admits(token) == 200 and studio.admits(outside) == 200


def test_a_token_that_would_not_open_a_route_is_told_nothing(
    studio: Service, private_data_directory: Path
) -> None:
    studio.store.start_session(PROJECT, "s1")
    token = studio.token()
    break_settings(private_data_directory)
    for path in (
        PROJECT_PATH,
        "/workspace/projects/00000000-0000-4000-8000-000000000000/state",
    ):
        reply = studio.client.get(path, headers={"Authorization": f"Bearer {token}"})
        assert reply.status_code == 401, path
