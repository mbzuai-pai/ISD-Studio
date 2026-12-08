"""Local project and import endpoints."""

from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field

from isd_studio import workspace

router = APIRouter(prefix="/workspace/projects")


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


@router.get("")
def projects() -> list[dict[str, object]]:
    return workspace.list_projects()


@router.post("", status_code=201)
def create(body: ProjectInput) -> dict[str, object]:
    with request_errors():
        return workspace.create_project(body.name)


@router.get("/{project_id}")
def detail(project_id: int) -> dict[str, object]:
    with request_errors():
        return workspace.project(project_id)


@router.post("/{project_id}/datasets", status_code=201)
def import_data(project_id: int, body: DatasetInput) -> dict[str, object]:
    with request_errors():
        return workspace.import_dataset(project_id, **body.model_dump())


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
def register_experiment(project_id: int, body: ExperimentInput) -> dict[str, object]:
    with request_errors():
        key, ids = workspace.save_experiment(
            project_id,
            body.dataset_id,
            body.name,
            [(a.name, "file", a.path) for a in body.artifacts],
        )
        return {"id": key, "artifact_ids": ids}
