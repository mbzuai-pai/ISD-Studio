"""Atlas coordinate and evidence conventions, checked with a stub provider worker."""

import json
from pathlib import Path
from typing import Any, cast

import pytest

from isd_studio.atlas import api, library
from isd_studio.jobs import JobContext

SAE = "RiboLoop-SAE-33M16X-T5"


class StubWorker(JobContext):
    """Returns the arrays a released worker would, so only Studio's mapping is exercised."""

    def __init__(self) -> None:
        super().__init__("cpu", None, lambda *_: None)
        self.request: dict[str, Any] = {}

    def run_process(
        self,
        argv: list[str],
        *,
        input_text: str = "",
        env: dict[str, str] | None = None,
        timeout: float | None = None,
    ) -> str:
        self.request = json.loads(input_text)
        n = len(self.request["sequence"])
        return json.dumps(
            {
                "activations": [float(i) for i in range(n)],
                "attention": [[1.0 / (n + 2)] * n for _ in range(n)],
                "stages": [
                    {"stage": s, "values": [1.0] * n} for s in self.request["stages"]
                ],
                "attention_calls_observed": 12,
                "backbone_dtype": "bfloat16",
            }
        )


@pytest.fixture
def evidence(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    monkeypatch.setenv("ISD_STUDIO_DATA_DIR", str(tmp_path))
    root = library.root()
    (root / "concepts" / SAE).mkdir(parents=True)
    index = {
        "version": "v2.1",
        "fit_columns": ["feature", "test_auprc"],
        "concepts": [
            {
                "concept_id": "anticodon",
                "kind": "binary",
                "name": "Anticodon",
                "definition": "tRNA anticodon nucleotides",
                "unit": "nucleotide",
            }
        ],
        "fits": {SAE: {"anticodon": [7, 0.9429]}},
    }
    (root / "index.json").write_text(json.dumps(index))
    report = {
        "features": [
            {
                "feature": 7,
                "rank": 1,
                "test_auprc": 0.94289,
                "test_auroc": 0.9999,
                "examples": [
                    {"key": "g1", "split": "test", "argmax": 0, "peak": 1.5},
                    {"key": "g2", "split": "train", "argmax": 75, "peak": 1.2},
                ],
            },
            {
                "feature": 11,
                "rank": 2,
                "test_auprc": 1.0,
                "test_auroc": 1.0,
                "examples": [],
            },
        ]
    }
    (root / "concepts" / SAE / "anticodon.json").write_text(json.dumps(report))
    monkeypatch.setattr(library, "ready", lambda sae: True)
    return root


def test_positions_are_one_based_and_indices_pass_through(evidence: Path) -> None:
    worker = StubWorker()
    sequence = "gcgg auuu"
    result = cast(
        dict[str, Any],
        api.inspect_job(
            {
                "sae": SAE,
                "feature": 7,
                "sequence": sequence,
                "attention_layer": 11,
                "attention_head": 0,
                "structure": "((....))",
            },
            worker,
        ),
    )
    assert result["positions"] == list(range(1, 9))
    assert result["sequence"] == "GCGGAUUU"
    assert (result["attention_layer"], result["attention_head"]) == (11, 0)
    assert worker.request["stages"] == [0, 6]  # Beta: end of Prelude and final norm
    assert result["base_pairs"] == [[1, 8], [2, 7]]
    shown = result["evidence"]
    assert isinstance(shown, list)
    examples = shown[0]["examples"]
    assert [(e["id"], e["position"]) for e in examples] == [("g1", 1), ("g2", 76)]


@pytest.mark.parametrize(
    "change",
    [
        {"feature": 12288},
        {"attention_layer": 12},
        {"attention_head": 12},
        {"stages": [7]},
    ],
)
def test_out_of_range_indices_are_refused_before_the_worker(
    evidence: Path, change: dict[str, Any]
) -> None:
    worker = StubWorker()
    with pytest.raises(ValueError):
        api.inspect_job(
            {"sae": SAE, "feature": 7, "sequence": "ACGU", **change}, worker
        )
    assert worker.request == {}


@pytest.mark.xfail(
    strict=True,
    raises=AssertionError,
    reason="D4: evidence rows do not say which candidate is the protocol-selected fit",
)
def test_evidence_distinguishes_the_selected_fit_from_other_candidates(
    evidence: Path,
) -> None:
    rows = {r["concept_id"]: r for r in library.associations(SAE)[11]}
    # Feature 11 is a rank-2 candidate whose test AUPRC (1.0) exceeds the selected fit's.
    assert (
        rows["anticodon"].get("selected") is False or rows["anticodon"].get("rank") == 2
    )
