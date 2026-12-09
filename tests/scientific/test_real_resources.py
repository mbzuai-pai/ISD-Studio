"""Reproductions that need the real RiboLoop provider and resources (skipped in CI).

Set ISD_STUDIO_VALIDATION_DATA_DIR to a Studio data directory prepared as in
docs/development/validation/README.md, then run ``uv run --no-sync pytest tests/scientific``.
Each expected failure names its entry in docs/development/validation/discrepancies.md.
"""

import os
import subprocess
from pathlib import Path
from typing import Any, cast

import pytest

from isd_studio.bench import split_records
from isd_studio.workspace import Record

from . import gate

DATA = os.environ.get("ISD_STUDIO_VALIDATION_DATA_DIR")
pytestmark = pytest.mark.skipif(
    not DATA, reason="needs ISD_STUDIO_VALIDATION_DATA_DIR with real RiboLoop resources"
)
GATE = gate.load()


@pytest.fixture(autouse=True)
def data_directory(monkeypatch: pytest.MonkeyPatch) -> Path:
    assert DATA is not None
    monkeypatch.setenv("ISD_STUDIO_DATA_DIR", DATA)
    return Path(DATA)


def accelerator() -> str | None:
    from isd_studio.providers import riboloop

    probe = subprocess.run(
        [
            str(riboloop.python_path(riboloop.data_root())),
            "-I",
            "-c",
            "import torch; print(torch.backends.mps.is_available(), torch.cuda.is_available())",
        ],
        capture_output=True,
        text=True,
        check=True,
    ).stdout.split()
    return "mps" if probe[0] == "True" else "cuda" if probe[1] == "True" else None


def inspect(device: str) -> dict[str, Any]:
    from isd_studio.atlas import api
    from isd_studio.jobs import JobContext

    result = api.inspect_job(
        {"sae": "RiboLoop-SAE-10M16X-Final", "feature": 6608, "sequence": GATE.TRNA},
        JobContext(device, None, lambda *_: None),
    )
    return cast(dict[str, Any], result)


def test_documented_trna_classification_is_reproduced() -> None:
    from isd_studio.providers import predictions

    result = predictions.predict_batch(
        "rna_classification", "10M-Alpha", [{"id": "trna", "sequence": GATE.TRNA}]
    )
    top = result["records"][0]["output"]["scores"][0]
    # docs/development/prediction-workflows.md: tRNA first, 0.99999535.
    assert top["label"] == "tRNA"
    assert top["probability"] == pytest.approx(0.99999535, abs=1e-8)


def test_head_catalog_lists_1300_unique_heads() -> None:
    from collections import Counter

    from isd_studio.providers import resources, riboloop

    root = riboloop.data_root()
    rows = resources.head_catalog(root)
    # v1.0 plan: 65 tasks x 5 training seeds x 4 checkpoints, all discoverable.
    assert len({r["path"] for r in rows}) == 1300
    assert resources.list_heads(root, None, None, None, 0, 2000)["total"] == 1300
    tasks = Counter(
        (r["model"], resources.head_task(r["path"], r["model"])) for r in rows
    )
    assert Counter(model for model, _ in tasks) == dict.fromkeys(resources.MODELS, 65)
    assert set(tasks.values()) == {5}


@pytest.mark.xfail(
    strict=True,
    raises=AssertionError,
    reason="D1: BF16 Atlas results differ between CPU and the accelerator (feature 6608 at G37: 0 on CPU, 0.21 on MPS)",
)
def test_atlas_feature_track_agrees_between_cpu_and_accelerator() -> None:
    device = accelerator()
    if device is None:
        pytest.skip("no accelerator")
    cpu, other = inspect("cpu"), inspect(device)
    gap = max(
        abs(a - b)
        for a, b in zip(cpu["activations"], other["activations"], strict=True)
    )
    assert gap <= 1e-3


@pytest.mark.xfail(
    strict=True,
    raises=AssertionError,
    reason="D5: the secondary-structure probability map reports 0.5 for self-pairs",
)
def test_secondary_structure_map_has_no_self_pair_probability() -> None:
    from isd_studio.providers import predictions

    result = predictions.predict_batch(
        "secondary_structure", "10M-Alpha", [{"id": "trna", "sequence": GATE.TRNA}]
    )
    matrix = result["records"][0]["output"]["pair_probabilities"]
    assert all(matrix[i][i] == 0 for i in range(len(matrix)))


@pytest.mark.xfail(
    strict=True,
    raises=AssertionError,
    reason="D6: validation-Spearman epoch selection keeps an epoch-1 probe worse than the training mean",
)
def test_regression_probe_beats_the_training_mean_on_the_train_example() -> None:
    import json

    from isd_studio.providers import models, riboloop

    rows = GATE.gc_dataset()
    records = [
        Record(id=i, sequence=s, target=t, group=None, split=p) for i, s, t, p in rows
    ]
    split = split_records(
        records,
        strategy="random",
        seed=1,
        train_fraction=2 / 3,
        validation_fraction=1 / 6,
    )
    vectors = [
        r["sequence_embedding"]
        for r in models.embed_batch(
            "10M-Alpha",
            [{"id": r["id"], "sequence": r["sequence"]} for r in records],
            level="sequence",
        )["records"]
    ]
    payload = {
        "vectors": vectors,
        "ids": [r["id"] for r in records],
        "targets": [r["target"] for r in records],
        "partitions": [split["assignments"][r["id"]] for r in records],
        "seed": split["seed"],
        "device": "cpu",
        "task": "regression",
        "architecture": "linear",
        "epochs": 50,
        "learning_rate": 0.01,
        "hidden_size": 32,
    }
    worker = Path(__file__).parents[2] / "src" / "isd_studio" / "probe_worker.py"
    output = subprocess.run(
        [str(riboloop.python_path(riboloop.data_root())), "-I", str(worker), "train"],
        input=json.dumps(payload),
        capture_output=True,
        text=True,
        check=True,
    ).stdout
    result = json.loads(output)
    assert result["metrics"]["rmse"] < result["baseline"]["metrics"]["rmse"]
