"""Local project and import endpoints."""

from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field

from isd_studio import workspace
from isd_studio.policy.v1 import caller
from isd_studio.workspace.lock import NotOwner
from isd_studio.workspace.migrate import MigrationError, MigrationInProgress
from isd_studio.workspace.projects import ProjectError
from isd_studio.workspace.registry import RegistryBusy
from isd_studio.workspace.store import StoreReadOnly
from isd_workspace_protocol import Actor

router = APIRouter(prefix="/workspace/projects")

# What a project's folder can do that version 1.0's database could not (ADR 0003, section 2).
_CONFLICTS = (NotOwner, StoreReadOnly, MigrationError, ProjectError, RegistryBusy)

RETRY_AFTER_SECONDS = 5
"""What a request is told to wait when another process is still migrating its project."""


def writer(actor: Annotated[Actor | None, Depends(caller)]) -> Actor:
    """Who a write is recorded as: whoever the request's credential names."""
    assert actor is not None  # the policy's gate refuses a request that has none
    return actor


Writer = Annotated[Actor, Depends(writer)]


class ProjectInput(BaseModel):
    name: str = Field(min_length=1)


class DatasetInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    path: Path | None = None
    filename: str | None = None
    text: str | None = None
    id_column: str = "id"
    sequence_column: str = "sequence"
    target_column: str | None = None
    group_column: str | None = None
    split_column: str | None = None


class FileInput(BaseModel):
    name: str = Field(min_length=1)
    path: Path


class ExperimentInput(BaseModel):
    name: str = Field(min_length=1)
    dataset_id: int
    artifacts: list[FileInput] = Field(default_factory=list)


@contextmanager
def request_errors() -> Iterator[None]:
    try:
        yield
    except workspace.NotFound as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except MigrationInProgress as exc:
        # Not a refusal that stays: another process is copying the project, and the same
        # request will do once it has finished. Before ``_CONFLICTS``, which holds its base.
        raise HTTPException(
            status_code=503,
            detail=str(exc),
            headers={"Retry-After": str(RETRY_AFTER_SECONDS)},
        ) from exc
    except _CONFLICTS as exc:
        # Version 1.0 had no owner: this service may not write a project another one
        # owns, or one that is read-only here, or migrate while a service of 1.0 runs.
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@router.get("")
def projects() -> list[dict[str, object]]:
    with request_errors():
        return workspace.list_projects()


@router.post("", status_code=201)
def create(body: ProjectInput, actor: Writer) -> dict[str, object]:
    with request_errors():
        return workspace.create_project(body.name, actor=actor)


@router.get("/{project_id}")
def detail(project_id: int) -> dict[str, object]:
    with request_errors():
        return workspace.project(project_id)


@router.post("/{project_id}/datasets", status_code=201)
def import_data(
    project_id: int, body: DatasetInput, actor: Writer
) -> dict[str, object]:
    with request_errors():
        return workspace.import_dataset(project_id, actor=actor, **body.model_dump())


@router.get("/{project_id}/datasets/{dataset_id}/records", response_model=None)
def get_records(
    project_id: int,
    dataset_id: int,
    limit: int = Query(100, ge=1, le=1000),
    offset: int = Query(0, ge=0),
) -> list[workspace.Record]:
    with request_errors():
        return workspace.records(project_id, dataset_id, limit=limit, offset=offset)


@router.post("/{project_id}/experiments", status_code=201)
def register_experiment(
    project_id: int, body: ExperimentInput, actor: Writer
) -> dict[str, object]:
    with request_errors():
        key, ids = workspace.save_experiment(
            project_id,
            body.dataset_id,
            body.name,
            [(a.name, "file", a.path) for a in body.artifacts],
            actor=actor,
        )
        return {"id": key, "artifact_ids": ids}
