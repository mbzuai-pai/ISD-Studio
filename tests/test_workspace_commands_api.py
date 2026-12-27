"""The command routes (ADR 0003, section 3), on an application of their own: the released
one does not include them yet."""

import shutil
from collections.abc import Iterator
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient

from isd_studio import runtime
from isd_studio.commands_api import Caller, command_router
from isd_studio.workspace import v1
from isd_studio.workspace.commands import Allowed, Asked, Commands, Question
from isd_studio.workspace.content import Content
from isd_studio.workspace.hazard import Hazard
from isd_studio.workspace.ids import new_ulid
from isd_studio.workspace.operations import OPERATIONS
from isd_studio.workspace.projects import Projects
from isd_workspace_protocol.state import Actor

ELSEWHERE = f"isd://00000000-0000-4000-8000-000000000000/dataset/1?v=sha256:{'0' * 64}"
"""A dataset of a project that is not the one asked."""

LOCAL = Actor(kind="local")


def no_hazard(folder: Path) -> list[Hazard]:
    return []


@pytest.fixture
def projects(private_data_directory: Path) -> Iterator[Projects]:
    made = Projects(private_data_directory, port=4100, detector=no_hazard)
    yield made
    made.close()


@dataclass
class Service:
    """One run of the service: its own :class:`Commands`, so that a new one is a restart."""

    projects: Projects
    can_wait: bool = True
    answer: Allowed | Asked = field(default_factory=Allowed)
    asked: list[Question] = field(default_factory=list)

    def __post_init__(self) -> None:
        app = FastAPI()
        app.include_router(
            command_router(
                Commands(self._gate, OPERATIONS),
                self.projects,
                lambda: Caller(Actor(kind="person"), self.can_wait),
            )
        )
        self.client = TestClient(app)

    def _gate(self, question: Question) -> Allowed | Asked:
        self.asked.append(question)
        if question.operation == "approvals.decide":
            return Allowed()  # the caller is the person
        return self.answer


@pytest.fixture
def service(projects: Projects) -> Service:
    return Service(projects)


def make(projects: Projects) -> tuple[int, str, str]:
    """A project with one dataset: its integer, its UUID and the dataset's pinned URI."""
    content = Content(projects)
    number = content.create_project("Lab", actor=LOCAL)["id"]
    assert isinstance(number, int)
    content.import_dataset(
        number, filename="a.csv", text="id,sequence\nr1,ACGU\n", actor=LOCAL
    )
    project = projects.get(number)
    with project.store.read() as db:
        version = db.execute("SELECT version FROM datasets").fetchone()[0]
    return number, project.uuid, f"isd://{project.uuid}/dataset/1?v={version}"


def body(uri: str, label: str = "Main", id_: str | None = None) -> dict[str, Any]:
    return {
        "protocol": 1,
        "id": id_ or new_ulid(),
        "op": "workspace.label",
        "targets": [{"uri": uri}],
        "args": {"label": label},
    }


def route(project: object, command_id: str | None = None) -> str:
    path = f"/workspace/projects/{project}/commands"
    return path if command_id is None else f"{path}/{command_id}"


def test_the_persons_answer_applies_what_waited(
    projects: Projects, service: Service
) -> None:
    number, _, dataset = make(projects)
    service.answer = Asked("changes_person_label")
    sent = body(dataset)
    assert service.client.post(route(number), json=sent).status_code == 202
    decision = f"{route(number, sent['id'])}/decision"
    for wrong in ({}, {"allow": "yes"}, {"allow": True, "extra": 1}):
        assert service.client.post(decision, json=wrong).status_code == 422, wrong
    reply = service.client.post(decision, json={"allow": True})
    assert (reply.status_code, reply.json()["status"]) == (200, "applied")
    assert reply.json()["replayed"] is False
    read = service.client.get(route(number, sent["id"])).json()
    assert read["status"] == "applied" and read["rev"] == reply.json()["rev"]
    unknown = f"{route(number, new_ulid())}/decision"
    assert service.client.post(unknown, json={"allow": True}).status_code == 404


@pytest.mark.parametrize("name", ["number", "uuid"])
def test_a_command_is_sent_and_its_result_read(
    projects: Projects, service: Service, name: str
) -> None:
    number, uuid, uri = make(projects)
    project = number if name == "number" else uuid
    command = body(uri)
    sent = service.client.post(route(project), json=command)
    assert sent.status_code == 200, sent.text
    assert sent.json()["status"] == "applied" and sent.json()["rev"] is not None
    read = service.client.get(route(project, command["id"]))
    assert read.status_code == 200
    assert read.json() == {**sent.json(), "replayed": True}
    assert service.client.post(route(project), json=command).json() == read.json()
    assert len(service.asked) == 1

    other = service.client.post(route(project), json=body(uri, "Two", command["id"]))
    assert (other.status_code, other.json()["error"]["code"]) == (422, "invalid")


def test_a_rejection_has_its_status_and_is_read_with_200(
    projects: Projects, service: Service
) -> None:
    number, uuid, _ = make(projects)
    command = body(f"isd://{uuid}/dataset/1?v=sha256:{'0' * 64}")
    sent = service.client.post(route(number), json=command)
    assert (sent.status_code, sent.json()["error"]["code"]) == (409, "stale")
    read = service.client.get(route(number, command["id"]))
    assert read.status_code == 200 and read.json()["error"]["code"] == "stale"


def test_a_question_to_the_person_is_read_with_what_they_need(
    projects: Projects, service: Service
) -> None:
    number, _, uri = make(projects)
    service.answer = Asked("it is another's", "allow it in Settings")
    command = body(uri)
    sent = service.client.post(route(number), json=command)
    assert (sent.status_code, sent.json()["status"]) == (202, "pending_approval")
    assert "request" not in sent.json()
    read = service.client.get(route(number, command["id"])).json()
    assert read["approval_id"] == sent.json()["approval_id"]
    request = read["request"]
    assert (request["words"], request["targets"]) == (
        "Label dataset 1 'Main'.",
        [uri],
    )
    assert (request["args"], request["replaces"]) == (
        {"label": "Main"},
        {"label": None},
    )
    assert request["actor"] == {"kind": "person"}

    after = Service(projects)  # the service was restarted
    read = after.client.get(route(number, command["id"]))
    assert read.status_code == 200
    assert (read.json()["status"], read.json()["error"]["code"]) == (
        "rejected",
        "expired",
    )
    assert read.json()["request"] == request


def test_who_cannot_wait_is_refused_instead_of_asked(
    projects: Projects, service: Service
) -> None:
    number, _, uri = make(projects)
    service.answer, service.can_wait = Asked("why", "allow it in Settings"), False
    sent = service.client.post(route(number), json=body(uri))
    assert (sent.status_code, sent.json()["error"]["code"]) == (403, "denied")
    assert "allow it in Settings" in sent.json()["error"]["message"]


@pytest.mark.parametrize(
    "name",
    [
        "99",
        "00000000-0000-4000-8000-000000000000",
        "nothing",
        "١",  # int("١") is 1
        "9" * 30,  # more than SQLite holds
        "9" * 5000,  # more than int() reads
    ],
    ids=["number", "uuid", "text", "another script's digit", "30", "5000"],
)
def test_a_project_studio_does_not_have_is_not_found(
    projects: Projects, service: Service, name: str
) -> None:
    make(projects)
    command = body(ELSEWHERE)
    sent = service.client.post(route(name), json=command)
    assert (sent.status_code, sent.json()["error"]["code"]) == (404, "not_found")
    assert sent.json()["command"] == command["id"]
    assert "Studio has no" in sent.json()["error"]["message"]  # the project, that is
    assert service.client.get(route(name, command["id"])).status_code == 404


def test_a_forgotten_project_and_one_whose_folder_is_gone(
    projects: Projects, service: Service
) -> None:
    number, uuid, uri = make(projects)
    folder = projects.get(number).folder
    projects.close()
    shutil.rmtree(folder)
    sent = service.client.post(route(number), json=body(uri))
    assert (sent.status_code, sent.json()["error"]["code"]) == (404, "not_found")
    assert "Lab" in sent.json()["error"]["message"]

    projects.forget(number)
    for name in (number, uuid):
        sent = service.client.post(route(name), json=body(uri))
        assert (sent.status_code, sent.json()["error"]["code"]) == (404, "not_found")


def test_a_project_of_version_1_is_moved_by_a_command_and_not_by_a_read(
    projects: Projects, service: Service
) -> None:
    number = v1.create_project("Old")["id"]
    assert isinstance(number, int)
    missing = service.client.get(route(number, new_ulid()))
    assert missing.status_code == 404
    assert projects.registry.entry(number) is None
    command = body(ELSEWHERE)
    sent = service.client.post(route(number), json=command)
    assert projects.registry.entry(number) is not None
    assert (
        sent.json()["error"]["code"] == "not_found"
    )  # the target is not this project's


@pytest.mark.parametrize("parent", ["not there", "inside Studio's data"])
def test_a_project_that_cannot_be_moved_is_unavailable(
    service: Service,
    tmp_path: Path,
    private_data_directory: Path,
    monkeypatch: pytest.MonkeyPatch,
    parent: str,
) -> None:
    number = v1.create_project("Old")["id"]
    chosen = (
        tmp_path / parent if parent == "not there" else private_data_directory / parent
    )
    monkeypatch.setenv("ISD_STUDIO_PROJECTS_DIR", str(chosen))
    command = body(ELSEWHERE)
    sent = service.client.post(route(number), json=command)
    assert (sent.status_code, sent.json()["error"]["code"]) == (503, "unavailable")
    assert str(chosen) in sent.json()["error"]["message"]


def test_another_owner_makes_it_not_owner(
    projects: Projects, private_data_directory: Path, service: Service
) -> None:
    number, _, uri = make(projects)
    projects.close()
    owner = Projects(private_data_directory, port=4200, detector=no_hazard)
    try:
        owner.get(number)
        sent = service.client.post(route(number), json=body(uri))
        assert (sent.status_code, sent.json()["error"]["code"]) == (409, "not_owner")
    finally:
        owner.close()


def test_a_store_closed_under_a_read_is_unavailable(
    projects: Projects, service: Service, monkeypatch: pytest.MonkeyPatch
) -> None:
    number, _, _ = make(projects)
    store = projects.get(number).store
    command = store.command

    def closed_meanwhile(command_id: str) -> object:
        store.close()
        return command(command_id)

    monkeypatch.setattr(store, "command", closed_meanwhile)
    assert service.client.get(route(number, new_ulid())).status_code == 503


def test_a_command_the_project_does_not_have(
    projects: Projects, service: Service
) -> None:
    number, _, _ = make(projects)
    for command_id in (new_ulid(), "no such thing"):
        assert service.client.get(route(number, command_id)).status_code == 404


def test_a_body_that_is_no_command_is_refused_by_the_route(
    projects: Projects, service: Service
) -> None:
    number, _, uri = make(projects)
    for wrong in ({**body(uri), "extra": 1}, {**body(uri), "protocol": 2}, {}):
        assert service.client.post(route(number), json=wrong).status_code == 422
    assert service.asked == []


def test_the_released_application_does_not_serve_these_routes(
    projects: Projects,
) -> None:
    """A route without a row in ``policy/v1.py`` is refused (ADR 0006, section 4), so the
    application includes these only once both have one (#173)."""
    router = command_router(
        Commands(lambda _: Allowed(), OPERATIONS),
        projects,
        lambda: Caller(Actor(kind="local"), True),
    )
    assert [route.path for route in router.routes if isinstance(route, APIRoute)] == [
        "/workspace/projects/{project}/commands",
        "/workspace/projects/{project}/commands/{command_id}/decision",
        "/workspace/projects/{project}/commands/{command_id}",
    ]
    served = runtime.app.openapi()["paths"]
    assert "/workspace/projects" in served  # the document is the application's own
    assert not [path for path in served if "/commands" in path]
