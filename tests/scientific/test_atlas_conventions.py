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
                "train_auprc": 0.9,
                "validation_auprc": 1.0,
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
                "train_auprc": 0.95,
                "validation_auprc": 0.97,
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


def test_evidence_distinguishes_the_selected_fit_from_other_candidates(
    evidence: Path,
) -> None:
    rows = {r["concept_id"]: r for r in library.associations(SAE)[11]}
    # Feature 11 is a rank-2 candidate whose test AUPRC (1.0) exceeds the selected fit's.
    assert (
        rows["anticodon"].get("selected") is False or rows["anticodon"].get("rank") == 2
    )


def test_candidate_rows_carry_rank_selection_and_all_three_auprc_values(
    evidence: Path,
) -> None:
    shown = library.associations(SAE)
    selected, candidate = shown[7][0], shown[11][0]
    assert [
        (r["rank"], r["selected"], r["candidates"], r["selected_feature"])
        for r in (selected, candidate)
    ] == [(1, True, 2, 7), (2, False, 2, 7)]
    assert [
        (r["train_auprc"], r["validation_auprc"], r["value"])
        for r in (selected, candidate)
    ] == [(0.9, 1.0, 0.94289), (0.95, 0.97, 1.0)]
    # The existing keys keep their meaning and values.
    assert (candidate["metric"], candidate["test_auroc"]) == ("test_auprc", 1.0)


def _add_concept(root: Path, concept: str, report: dict[str, Any] | None) -> None:
    index = json.loads((root / "index.json").read_text())
    index["concepts"].append(
        {
            "concept_id": concept,
            "kind": "binary",
            "name": concept.title(),
            "definition": f"{concept} nucleotides",
            "unit": "nucleotide",
        }
    )
    if report is None:
        index["fits"][SAE][concept] = [11, 0.5]
    (root / "index.json").write_text(json.dumps(index))
    if report is not None:
        (root / "concepts" / SAE / f"{concept}.json").write_text(json.dumps(report))


def test_rows_are_ordered_by_rank_and_an_unknown_rank_is_never_selected(
    evidence: Path,
) -> None:
    # Feature 11: a rank-2 candidate for "anticodon" (listed first in the index), the selected fit for
    # "stem", and in a report without ranks for "loop".
    _add_concept(evidence, "loop", {"features": [{"feature": 11, "test_auprc": 0.3}]})
    _add_concept(
        evidence,
        "stem",
        {"features": [{"feature": 11, "rank": 1, "test_auprc": 0.4}]},
    )
    rows = library.associations(SAE)[11]
    assert [(r["concept_id"], r["rank"], r["selected"]) for r in rows] == [
        ("stem", 1, True),
        ("anticodon", 2, False),
        ("loop", None, None),
    ]
    assert rows[2]["selected_feature"] is None
    assert rows[2]["train_auprc"] is None and rows[2]["validation_auprc"] is None


def test_an_index_fit_without_its_report_is_the_selected_fit(evidence: Path) -> None:
    _add_concept(evidence, "loop", None)
    row = next(r for r in library.associations(SAE)[11] if r["concept_id"] == "loop")
    assert (row["rank"], row["selected"], row["candidates"]) == (1, True, None)
    assert row["selected_feature"] == 11 and row["source"].endswith("/index.json")


def test_two_rank_one_entries_leave_the_selection_unknown(evidence: Path) -> None:
    _add_concept(
        evidence,
        "loop",
        {
            "features": [
                {"feature": 11, "rank": 1, "test_auprc": 0.4},
                {"feature": 13, "rank": 1, "test_auprc": 0.5},
                {"feature": 7, "rank": 2, "test_auprc": 0.6},
            ]
        },
    )
    shown = library.associations(SAE)
    rows = [next(r for r in shown[f] if r["concept_id"] == "loop") for f in (11, 13, 7)]
    assert [(r["rank"], r["selected"]) for r in rows] == [
        (1, None),
        (1, None),
        (2, False),
    ]
    assert all(r["selected_feature"] is None for r in rows)
