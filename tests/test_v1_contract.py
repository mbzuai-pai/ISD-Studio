"""Version 1.0's API document and job parameters, as ``main`` had them (#118).

``fixtures/v1/`` was written from ``main`` at a1a7499, before the parameter models of
the job operations moved into ``isd_workspace_protocol``:

* ``openapi.json``: the document the service serves at ``/openapi.json``;
* ``job-parameters.json``: for each job operation the schema of its parameters, what an
  accepted request becomes with its defaults, and the words of a refusal.

2.0 adds routes to the document. What it adds is named below and left out of the
comparison, so that anything else that differs still fails.

``python tests/test_v1_contract.py --write`` writes both again from the source tree it
runs on. Do that only for a change to version 1 that is meant, and read the difference.
A FastAPI or Pydantic update can change ``openapi.json`` with version 1 unchanged. CI
installs from ``uv.lock``, so such a change can only come with a change to that file;
write the files again then, and read that the difference is the library's.
"""

import json
import sys
from pathlib import Path
from typing import Any

from fastapi.responses import JSONResponse
from pydantic import BaseModel, ValidationError

from isd_studio import bench_api, job_inputs, reports
from isd_studio.atlas import api as atlas_api
from isd_studio.providers import models_api
from isd_studio.runtime import app

FIXTURES = Path(__file__).parent / "fixtures" / "v1"

# Named by the modules version 1's code and scripts take them from.
MODELS: dict[str, type[BaseModel]] = {
    "models.predict": models_api.PredictionRequest,
    "models.embed": models_api.EmbeddingRequest,
    "atlas.inspect": atlas_api.InspectInput,
    "models.train_probe": bench_api.TrainRequest,
    "models.apply_probe": bench_api.ApplyRequest,
    "bench.compare": reports.CompareRequest,
}

RECORD = {"id": "r1", "sequence": "ACGU"}
LONG = "A" * 16385

# Requests to accept and to refuse. Their answers are in the fixture, not here.
CASES: dict[str, dict[str, dict[str, Any]]] = {
    "models.predict": {
        "least": {"model": "10M-Alpha", "workflow": "w", "records": [RECORD]},
        "all": {
            "model": "10M-Alpha",
            "workflow": "w",
            "records": [
                {**RECORD, "variants": [{"position": 1, "ref": "A", "alt": "G"}]}
            ],
            "seed": 1,
            "depth": 2,
            "precision": "bfloat16",
        },
        "nothing": {},
        "wrong_types": {
            "model": 1,
            "workflow": None,
            "records": "ACGU",
            "seed": "x",
            "depth": 1.5,
            "precision": "fp8",
        },
        "no_records": {"model": "m", "workflow": "w", "records": []},
        "bad_records": {
            "model": "m",
            "workflow": "w",
            "records": [
                1,
                {"id": "", "sequence": LONG, "extra": 1},
                {
                    **RECORD,
                    "variants": [
                        {"position": 0, "ref": "AC", "alt": ""},
                        {"position": "1", "ref": "A", "alt": "G", "extra": 1},
                        3,
                    ],
                },
            ],
        },
        "unknown_field": {
            "model": "m",
            "workflow": "w",
            "records": [RECORD],
            "verbose": True,
        },
    },
    "models.embed": {
        "least": {"model": "10M-Alpha", "records": [RECORD]},
        "all": {
            "model": "10M-Alpha",
            "records": [RECORD],
            "level": "nucleotide",
            "depth": 3,
        },
        "nothing": {},
        "wrong": {
            "model": 1,
            "records": [1, {"id": "", "sequence": LONG, "variants": []}],
            "level": "base",
            "depth": "x",
            "extra": 1,
        },
        "no_records": {"model": "m", "records": []},
    },
    "atlas.inspect": {
        "least": {"sae": "s", "feature": 0, "sequence": "ACGU"},
        "all": {
            "sae": "s",
            "feature": 3,
            "sequence": "ACGU",
            "stages": [1, 2],
            "attention_layer": 1,
            "attention_head": 2,
            "structure": "(..)",
        },
        "nothing": {},
        "strict": {
            "sae": 1,
            "feature": "1",
            "sequence": LONG,
            "stages": [1, "2"],
            "attention_layer": -1,
            "attention_head": 1.5,
            "structure": 3,
            "extra": 1,
        },
        "below": {"sae": "s", "feature": -1, "sequence": "ACGU", "attention_head": -1},
    },
    "models.train_probe": {
        "least": {"dataset_id": 1, "task": "regression"},
        "all": {
            "dataset_id": 1,
            "model": "1B",
            "depth": 4,
            "task": "classification",
            "architecture": "mlp",
            "split": {
                "strategy": "similarity",
                "seed": 7,
                "train_fraction": 0.6,
                "validation_fraction": 0.2,
                "similarity_threshold": 0.9,
                "kmer_size": 3,
                "similarity_work_limit": 10,
            },
            "epochs": 2,
            "learning_rate": 0.5,
            "hidden_size": 4,
            "name": "n",
        },
        "nothing": {},
        "wrong": {
            "dataset_id": "x",
            "model": 1,
            "depth": "a",
            "task": "ranking",
            "architecture": "cnn",
            "epochs": 0,
            "learning_rate": 0,
            "hidden_size": 0,
            "name": 3,
            "extra": 1,
        },
        "wrong_split": {
            "dataset_id": 1,
            "task": "regression",
            "split": {
                "strategy": "x",
                "seed": "y",
                "train_fraction": "z",
                "kmer_size": 0,
                "similarity_work_limit": 0,
                "extra": 1,
            },
        },
        "split_not_an_object": {"dataset_id": 1, "task": "regression", "split": 5},
        "endless_rate": {
            "dataset_id": 1,
            "task": "regression",
            "learning_rate": float("inf"),
        },
    },
    "models.apply_probe": {
        "least": {"artifact_id": 1, "records": [RECORD]},
        # A record of a probe request drops what it does not know.
        "record_with_more": {"artifact_id": 1, "records": [{**RECORD, "target": "1"}]},
        "nothing": {},
        "wrong": {
            "artifact_id": "x",
            "records": [{"id": "", "sequence": ""}, 3],
            "extra": 1,
        },
        "no_records": {"artifact_id": 1, "records": []},
    },
    "bench.compare": {
        "least": {"job_ids": [1, 2]},
        "all": {"job_ids": [1, 2], "name": "n", "unit": "group", "seed": 7},
        "old_names": {
            "job_ids": [1, 2],
            "bootstrap_unit": "record",
            "bootstrap_seed": 5,
        },
        "nothing": {},
        "wrong": {
            "job_ids": [1],
            "name": "",
            "unit": "x",
            "seed": "y",
            "bootstrap_unit": "split",
            "bootstrap_seed": "z",
            "extra": 1,
        },
        "two_units": {"job_ids": [1, 2], "unit": "group", "bootstrap_unit": "record"},
        "two_seeds": {"job_ids": [1, 2], "seed": 1, "bootstrap_seed": 2},
    },
}


def answer(operation: str, parameters: dict[str, Any]) -> dict[str, Any]:
    """What version 1 makes of a request: the accepted values, or the refusal."""
    model = MODELS[operation]
    try:
        request = model.model_validate(parameters)
    except ValidationError as exc:
        try:
            job_inputs.parsed(model, operation, parameters)
        except ValueError as refusal:
            words = str(refusal)
        return {
            "refused": words,
            "title": exc.title,
            "errors": [
                [e["type"], list(e["loc"]), e["msg"]]
                for e in exc.errors(include_url=False)
            ],
        }
    accepted: dict[str, Any] = {"accepted": request.model_dump(mode="json")}
    if isinstance(request, reports.CompareRequest):
        accepted["analysis"] = [request.analysis_unit, request.random_seed]
    return accepted


def job_parameters() -> dict[str, Any]:
    return {
        operation: {
            "schema": MODELS[operation].model_json_schema(),
            "answers": {
                name: answer(operation, parameters)
                for name, parameters in cases.items()
            },
        }
        for operation, cases in CASES.items()
    }


def recorded(name: str) -> Any:
    return json.loads((FIXTURES / name).read_text(encoding="utf-8"))


ADDED_PATHS = {
    "/credentials",
    "/credentials/anthropic-api-key",
    "/permissions/projects/{project}",
    "/permissions/projects/{project}/external-sessions",
    "/permissions/projects/{project}/sessions/{session_id}",
    "/permissions/projects/{project}/start-again",
    "/permissions/projects/{project}/trust",
}
ADDED_SCHEMAS = {
    "ExternalAsked",
    "GrantAsked",
    "Key",
    "ProjectChange",
    "SessionChange",
    "TrustGiven",
}


def version_1s_part(document: dict[str, Any]) -> dict[str, Any]:
    """``document`` without what 2.0 added to it, in the same order of keys."""
    paths, schemas = document["paths"], document["components"]["schemas"]
    assert ADDED_PATHS <= set(paths) and ADDED_SCHEMAS <= set(schemas)
    return {
        **document,
        "paths": {k: v for k, v in paths.items() if k not in ADDED_PATHS},
        "components": {
            **document["components"],
            "schemas": {k: v for k, v in schemas.items() if k not in ADDED_SCHEMAS},
        },
    }


def sent(document: Any) -> bytes:
    """The bytes a client is sent for ``document``: the order of keys is part of them."""
    return bytes(JSONResponse(document).body)


def test_the_api_document_is_the_one_main_served() -> None:
    before = recorded("openapi.json")
    now = version_1s_part(app.openapi())
    assert now == before
    assert sent(now) == sent(before)


def test_job_parameters_are_accepted_and_refused_as_on_main() -> None:
    before = recorded("job-parameters.json")
    now = job_parameters()
    assert set(now) == set(before)
    for operation in before:
        assert now[operation]["answers"] == before[operation]["answers"], operation
        assert sent(now[operation]["schema"]) == sent(before[operation]["schema"]), (
            operation
        )
    assert sent(now) == sent(before)


if __name__ == "__main__":
    if sys.argv[1:] != ["--write"]:
        sys.exit(__doc__)
    FIXTURES.mkdir(parents=True, exist_ok=True)
    for name, document in (
        ("openapi.json", version_1s_part(app.openapi())),
        ("job-parameters.json", job_parameters()),
    ):
        text = json.dumps(document, indent=1, ensure_ascii=False) + "\n"
        (FIXTURES / name).write_text(text, encoding="utf-8", newline="\n")
        print(f"wrote {name}")
