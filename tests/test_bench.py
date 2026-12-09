import math

import pytest

from isd_studio.bench import dataset_fingerprint, split_records
from isd_studio.probe_worker import metrics
from isd_studio.workspace import Record


def row(identifier: str, sequence: str, group: str, split: str | None = None) -> Record:
    return Record(
        id=identifier, sequence=sequence, target="one", group=group, split=split
    )


def test_splits_preserve_assignment_under_reordered_input_and_targets_affect_fingerprint() -> (
    None
):
    data = [row(str(i), "ACGU", str(i // 2)) for i in range(18)]
    result = split_records(data, seed=4)
    assert result == split_records(data[::-1], seed=4)
    assert result["assignments"] != split_records(data, seed=17)["assignments"]
    assert result["counts"] == {"train": 13, "validation": 3, "test": 2}
    before = dataset_fingerprint(data)
    data[0]["target"] = "changed"
    assert before != dataset_fingerprint(data)
    grouped = split_records(data, strategy="group")
    assert grouped == split_records(data[::-1], strategy="group")
    assert all(
        len({grouped["assignments"][r["id"]] for r in data if r["group"] == str(g)})
        == 1
        for g in range(9)
    )


def test_similarity_transitive_components_and_predefined_assignments() -> None:
    # "ab" contains both "a" and "b" (identity 1 over the shorter sequence), so the
    # chain a--ab--b is one component although a and b share no aligned identity.
    a, b = "ACGUUGCAAC", "GGAUCCGAUU"
    data = [
        row("a", a, "x", "train"),
        row("ab", a + b, "x", "train"),
        row("b", b, "x", "train"),
        row("c", "CCCCCCCCCC", "y", "val"),
        row("d", "AAAAAAAAAA", "z", "test"),
        row("e", "UUUUUUUUUU", "z", "test"),
        row("f", "GGGGGGGGGG", "z", "test"),
    ]
    ds = split_records(data, strategy="similarity")
    assert ds["assignments"]["a"] == ds["assignments"]["ab"] == ds["assignments"]["b"]
    assert ds == split_records(data[::-1], strategy="similarity")
    assert len(set(ds["assignments"].values())) == 3
    assert ds["units"] == {
        "rule": "aligned identity over the shorter sequence",
        "rule_version": 1,
        "threshold": 0.8,
        "count": 5,
        "largest": 3,
        "sizes": {"3": 1, "1": 4},
        "record_unit": {"a": 0, "ab": 0, "b": 0, "c": 1, "d": 2, "e": 3, "f": 4},
    }
    predefined = split_records(data, strategy="predefined")
    assert predefined["assignments"] == {
        "a": "train",
        "ab": "train",
        "b": "train",
        "c": "validation",
        "d": "test",
        "e": "test",
        "f": "test",
    }
    data[4]["split"] = "unknown"
    with pytest.raises(ValueError, match="Record 'd'"):
        split_records(data, strategy="predefined")
    with pytest.raises(ValueError, match="independent"):
        split_records(data[3:5], strategy="similarity")


def test_metrics_known_values_and_undefined_correlations() -> None:
    stat = metrics("classification", ["A", "A", "B"], ["A", "B", "B"])
    assert stat["accuracy"] == pytest.approx(2 / 3)
    assert stat["macro_f1"] == pytest.approx(2 / 3)
    reg = metrics("regression", [1.0, 2.0, 3.0], [1.0, 3.0, 2.0])
    assert reg == pytest.approx(
        {"mae": 2 / 3, "rmse": math.sqrt(2 / 3), "r2": 0, "spearman": 0.5}
    )
    assert metrics("regression", [1.0, 1.0, 2.0, 4.0], [4.0, 4.0, 2.0, 1.0])[
        "spearman"
    ] == pytest.approx(-1)
    flat = metrics("regression", [2.0, 2.0], [1.0, 1.0])
    assert flat["spearman"] is None and flat["r2"] is None
    with pytest.raises(ValueError, match="finite"):
        metrics("regression", [0.0, 1.0], [float("nan"), 1.0])
