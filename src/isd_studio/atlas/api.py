"""Read-only Atlas metadata and the local scientific interpretation operation."""

import json
from pathlib import Path
from typing import Any, cast

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field

from isd_studio.atlas import library
from isd_studio.atlas.release import Dictionary
from isd_studio.core.provider import JsonValue
from isd_studio.external import external_env
from isd_studio.jobs import JobContext
from isd_studio.messages import setup_message
from isd_studio.providers import riboloop

router = APIRouter(prefix="/atlas")


class InspectInput(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    sae: str
    feature: int = Field(ge=0)
    sequence: str = Field(max_length=16384)
    stages: list[int] | None = None
    attention_layer: int = Field(default=0, ge=0)
    attention_head: int = Field(default=0, ge=0)
    structure: str | None = None


def base_pairs(structure: str | None, length: int) -> list[list[int]]:
    if not structure:
        return []
    if len(structure) != length:
        raise ValueError(
            "Dot-bracket annotation must have one character per nucleotide"
        )
    closing = {")": "(", "]": "[", "}": "{", ">": "<"}
    stacks: dict[str, list[int]] = {left: [] for left in closing.values()}
    pairs = []
    for pos, ch in enumerate(structure, 1):
        if ch in stacks:
            stacks[ch].append(pos)
        elif ch in closing and stacks[closing[ch]]:
            pairs.append([stacks[closing[ch]].pop(), pos])
        elif ch != ".":
            raise ValueError(f"Invalid dot-bracket annotation at position {pos}")
    if any(stacks.values()):
        raise ValueError("Unmatched opening bracket in structure")
    return sorted(pairs)


def checked_inspection(
    request: InspectInput,
) -> tuple[Dictionary, str, list[int], list[list[int]]]:
    """Check an inspection request without running a model."""
    spec = library.dictionary(request.sae)
    seq = riboloop.normalize_sequence(request.sequence)
    available = list(range(1, 13)) if "Alpha" in spec.model else list(range(7))
    stages = (
        request.stages if request.stages is not None else [available[0], available[-1]]
    )
    if not stages or not set(stages) <= set(available):
        raise ValueError(f"Choose computational stages from {available}")
    if (
        request.feature >= spec.features
        or request.attention_layer >= spec.calls
        or request.attention_head >= spec.heads
    ):
        raise ValueError(
            "Feature index, attention call or head is outside the dictionary's range"
        )
    return spec, seq, stages, base_pairs(request.structure, len(seq))


def inspect_job(params: dict[str, JsonValue], context: JobContext) -> JsonValue:
    request = InspectInput.model_validate(params)
    spec, seq, stages, pairs = checked_inspection(request)
    if not library.ready(request.sae):
        raise FileNotFoundError(
            setup_message(
                f"{request.sae} and its pinned backbone are not set up.",
                f"the setup command for {request.sae} on the Atlas page",
                [library.setup_command("install", request.sae)],
            )
        )
    context.progress(0.1, "Loading the released SAE and its compatible backbone")
    env = external_env()
    env.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1")
    worker = Path(__file__).with_name("worker.py")
    args = [
        str(riboloop.python_path(riboloop.data_root())),
        "-I",
        str(worker),
        str(library.weights(request.sae)),
        str(library.checkpoint(request.sae)),
    ]
    raw = context.run_process(
        args,
        input_text=json.dumps(
            {
                **request.model_dump(),
                "sequence": seq,
                "stages": stages,
                "device": context.device,
            }
        ),
        env=env,
        timeout=300,
    )
    values: dict[str, Any] = json.loads(raw)
    context.progress(
        0.9, "Linking the measured feature to published evaluation examples"
    )
    return cast(
        JsonValue,
        {
            **values,
            "method": "sae",
            "sae": request.sae,
            "sae_revision": spec.revision,
            "feature": request.feature,
            "model": spec.model,
            "model_revision": spec.backbone_revision,
            "device": context.device,
            "sequence": seq,
            "positions": list(range(1, len(seq) + 1)),
            "attention_layer": request.attention_layer,
            "attention_head": request.attention_head,
            "attention_normalization": "Softmax over all unpadded tokens, then restricted to nucleotide rows and columns.",
            "stage_metric": "Root mean square of the hidden vector per nucleotide",
            "base_pairs": pairs,
            "base_pair_source": "Input dot-bracket annotation"
            if request.structure
            else None,
            **library.evidence_status(request.sae),
            "evidence": library.associations(request.sae).get(request.feature, []),
        },
    )


@router.get("", response_model=None)
def atlas() -> dict[str, object]:
    return library.inventory()


@router.get("/features", response_model=None)
def features(
    sae: str,
    q: str = "",
    offset: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=250),
) -> dict[str, object]:
    try:
        return library.search(sae, q, offset, limit)
    except ValueError as e:
        raise HTTPException(422, detail=str(e)) from e


JOB_HANDLERS = {"atlas.inspect": inspect_job}
