"""Checks made when a job is submitted, before it is queued.

Each check repeats the part of a job's own validation that needs no model: parameter
types, record IDs, sequences, lengths and settings. A request that fails is refused at
once with the message the job would have ended with, and no job is created. Checks
read only the request, the static model registry and the project's datasets.
"""

from collections.abc import Callable, Iterable, Mapping
from typing import Any, TypeVar

from pydantic import BaseModel, ValidationError

from isd_studio import workspace
from isd_studio.core.provider import JsonValue
from isd_studio.messages import SHOWN, bounded

Parameters = dict[str, JsonValue]
Check = Callable[[Parameters, int | None], None]
Model = TypeVar("Model", bound=BaseModel)


def parsed(model: type[Model], operation: str, parameters: Parameters) -> Model:
    """The request model, or one line naming each invalid field."""
    try:
        return model.model_validate(parameters)
    except ValidationError as exc:
        errors = exc.errors()
        shown = "; ".join(
            f"{_location(error['loc'])}: {error['msg']}" for error in errors[:SHOWN]
        )
        text = f"Invalid parameters for {operation}: {shown}"
        if len(errors) > SHOWN:
            text += f"; and {len(errors) - SHOWN:,} more."
        raise ValueError(bounded(text)) from None


def _location(path: tuple[int | str, ...]) -> str:
    """A field's path such as records.0.sequence, shortened if a name is long."""
    text = ".".join(str(part) for part in path) or "parameters"
    return text if len(text) <= 80 else text[:80] + "…"


def _project(project_id: int | None) -> int:
    if project_id is None:
        raise ValueError("Select a project for a saved probe")
    return project_id


def _sequences(records: Iterable[Mapping[str, Any]]) -> None:
    from isd_studio.providers import models

    models.mapped_records([{"id": r["id"], "sequence": r["sequence"]} for r in records])


def check_predict(parameters: Parameters, project_id: int | None) -> None:
    from isd_studio.providers import predictions
    from isd_studio.providers.models_api import PredictionRequest

    request = parsed(PredictionRequest, "models.predict", parameters)
    predictions.checked_request(
        request.workflow,
        request.model,
        [r.model_dump() for r in request.records],
        seed=request.seed,
        depth=request.depth,
        precision=request.precision,
    )


def check_embed(parameters: Parameters, project_id: int | None) -> None:
    from isd_studio.providers import models
    from isd_studio.providers.models_api import EmbeddingRequest

    request = parsed(EmbeddingRequest, "models.embed", parameters)
    models.mapped_records([r.model_dump() for r in request.records])
    models.model_depth(request.model, request.depth)


def check_inspect(parameters: Parameters, project_id: int | None) -> None:
    from isd_studio.atlas import api

    api.checked_inspection(parsed(api.InspectInput, "atlas.inspect", parameters))


def check_train(parameters: Parameters, project_id: int | None) -> None:
    from isd_studio.bench_api import TrainRequest
    from isd_studio.providers import models

    request = parsed(TrainRequest, "models.train_probe", parameters)
    try:
        rows = workspace.records(_project(project_id), request.dataset_id)
    except workspace.NotFound as exc:
        raise ValueError(str(exc)) from exc
    _sequences(rows)
    models.model_depth(request.model, request.depth)


def check_apply(parameters: Parameters, project_id: int | None) -> None:
    from isd_studio.bench_api import ApplyRequest

    request = parsed(ApplyRequest, "models.apply_probe", parameters)
    _project(project_id)
    _sequences([r.model_dump() for r in request.records])


CHECKS: Mapping[str, Check] = {
    "models.predict": check_predict,
    "models.embed": check_embed,
    "atlas.inspect": check_inspect,
    "models.train_probe": check_train,
    "models.apply_probe": check_apply,
}
