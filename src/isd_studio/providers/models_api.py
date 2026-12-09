"""Local model metadata and job definitions."""

from typing import Any, Literal

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field

from isd_studio.providers import models, predictions, resources, riboloop

router = APIRouter(prefix="/models")


class SequenceRecord(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = Field(min_length=1)
    sequence: str = Field(max_length=16384)


class EmbeddingRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    model: str
    records: list[SequenceRecord] = Field(min_length=1)
    level: Literal["sequence", "nucleotide", "both"] = "both"
    depth: int | None = None


@router.get("", response_model=None)
def list_models() -> dict[str, Any]:
    return resources.model_list(riboloop.data_root())


@router.get("/heads", response_model=None)
def catalog(
    model: str | None = None,
    task: str | None = None,
    seed: int | None = None,
    offset: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=1300),
) -> dict[str, Any]:
    try:
        return resources.list_heads(
            riboloop.data_root(), model, task, seed, offset, limit
        )
    except FileNotFoundError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


class Substitution(BaseModel):
    model_config = ConfigDict(extra="forbid")
    position: int = Field(ge=1, strict=True)
    ref: str = Field(min_length=1, max_length=1)
    alt: str = Field(min_length=1, max_length=1)


class PredictionRecord(SequenceRecord):
    variants: list[Substitution] | None = None


class PredictionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    model: str
    workflow: str
    records: list[PredictionRecord] = Field(min_length=1)
    seed: int | None = None
    depth: int | None = None
    # Backbone precision; omitted means the default (see predictions.FOLLOW_HEAD_CARD).
    precision: Literal["float32", "bfloat16"] | None = None


@router.get("/workflows", response_model=None)
def workflows(model: str = "10M-Alpha", seed: int | None = None) -> dict[str, Any]:
    try:
        return {
            "workflows": [
                predictions.workflow_info(riboloop.data_root(), model, name, seed)
                for name in predictions.WORKFLOWS
            ]
        }
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


JOB_HANDLERS = {
    "models.embed": models.embed_job,
    "models.predict": predictions.predict_job,
}
