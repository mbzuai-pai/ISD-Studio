"""The CI CPU probe step supplies Torch without distributing it in Studio."""

import importlib.util
from typing import Any

import pytest

from isd_studio.probe_worker import apply, fit

pytestmark = pytest.mark.skipif(
    importlib.util.find_spec("torch") is None, reason="optional Torch interpreter"
)


@pytest.mark.parametrize("task", ["classification", "regression"])
@pytest.mark.parametrize("architecture", ["linear", "mlp"])
def test_head_fits_only_train_statistics_and_reloads(
    task: str, architecture: str
) -> None:
    values = [-1.0, 1.0, -2.0, 2.0, -3.0, 3.0, -100.0, 100.0]
    data: dict[str, Any] = {
        "task": task,
        "architecture": architecture,
        "device": "cpu",
        "epochs": 5,
        "learning_rate": 0.01,
        "hidden_size": 4,
        "seed": 3,
        "vectors": [[v] for v in values],
        "ids": list("abcdefgh"),
        "targets": [
            str(int(v > 0)) if task == "classification" else str(v) for v in values
        ],
        "partitions": ["train"] * 4 + ["validation"] * 2 + ["test"] * 2,
    }
    result = fit(data)
    head = result["head"]
    assert head["x_mean"] == [0.0]
    assert head["x_scale"] == pytest.approx([2.5**0.5], abs=1e-6)
    assert [r["id"] for r in result["predictions"]] == ["g", "h"]
    restored = apply(head, [[-100.0], [100.0]])
    expected = [r["prediction"] for r in result["predictions"]]
    if task == "regression":
        assert restored == pytest.approx(expected, abs=1e-6)
    else:
        assert restored == expected
    assert result["baseline"]["value"] == ("0" if task == "classification" else 0.0)
    assert 1 <= result["best_epoch"] <= 5
    # Changing only held-out targets cannot affect the optimizer or epoch selection.
    data["targets"][-2:] = list(reversed(data["targets"][-2:]))
    repeated = fit(data)
    assert repeated["head"] == head and repeated["best_epoch"] == result["best_epoch"]


def _fit(
    task: str,
    vectors: list[list[float]],
    targets: list[str],
    partitions: list[str],
    *,
    seed: int,
    epochs: int,
    learning_rate: float,
) -> dict[str, Any]:
    return fit(
        {
            "task": task,
            "architecture": "linear",
            "device": "cpu",
            "epochs": epochs,
            "learning_rate": learning_rate,
            "hidden_size": 4,
            "seed": seed,
            "vectors": vectors,
            "ids": [f"r{i}" for i in range(len(vectors))],
            "targets": targets,
            "partitions": partitions,
        }
    )


def test_regression_keeps_the_epoch_with_the_lowest_validation_loss() -> None:
    """D6: 16 features that all track the target, as GC content dominates an embedding.

    After one optimiser step every weight has moved towards the target, so epoch 1 already
    ranks the six validation records best and validation Spearman keeps it; its errors are
    far from the lowest. Selection by validation loss keeps a later epoch.
    """
    import random

    rng = random.Random(54)
    targets = [rng.uniform(0, 1) for _ in range(24)]
    vectors = [[y + 0.15 * rng.gauss(0, 1) for _ in range(16)] for y in targets]
    result = _fit(
        "regression",
        vectors,
        [f"{y:.4f}" for y in targets],
        ["train"] * 12 + ["validation"] * 6 + ["test"] * 6,
        seed=54,
        epochs=40,
        learning_rate=0.05,
    )
    losses = [row["validation_loss"] for row in result["history"]]
    assert result["best_epoch"] == losses.index(min(losses)) + 1 > 1
    assert result["selection_metric"] == "negative_validation_mse"
    assert result["warnings"] == []
    # The saved head is the selected epoch: its validation MSE, in target units, is the minimum.
    scale = result["head"]["y_scale"]
    assert result["validation_metrics"]["rmse"] == pytest.approx(
        (min(losses) ** 0.5) * scale, rel=1e-5
    )


def test_heads_worse_than_their_baseline_are_flagged() -> None:
    """Held-out records follow the opposite relationship to the training records."""
    values = [[v] for v in (-3.0, -2.0, -1.0, 1.0, 2.0, 3.0, -2.0, 2.0, -1.0, 1.0)]
    partitions = ["train"] * 6 + ["validation"] * 2 + ["test"] * 2
    regression = _fit(
        "regression",
        values,
        ["-3", "-2", "-1", "1", "2", "3", "2", "-2", "1", "-1"],
        partitions,
        seed=0,
        epochs=30,
        learning_rate=0.1,
    )
    assert regression["validation_metrics"]["rmse"] > 2.0
    assert regression["baseline"]["validation_metrics"]["rmse"] == pytest.approx(2.0)
    assert regression["warnings"] == [
        (
            "On the 2 validation records, the saved head is worse than the baseline, which "
            "predicts the training mean 0 for every record: RMSE "
            f"{regression['validation_metrics']['rmse']:.4g} against 2."
        ),
        (
            "On the 2 test records, the saved head is worse than the baseline, which "
            f"predicts the training mean 0 for every record: RMSE {regression['metrics']['rmse']:.4g} against 1."
        ),
    ]
    assert regression["calibration_slope"] < 0
    labels = [[v] for v in (-3.0, -2.0, -1.0, -2.5, -1.5, 2.0, 3.0, 2.5, 2.2, 2.8)]
    classification = _fit(
        "classification",
        labels,
        ["A", "A", "A", "A", "A", "B", "B", "A", "A", "A"],
        ["train"] * 7 + ["validation"] + ["test"] * 2,
        seed=0,
        epochs=30,
        learning_rate=0.1,
    )
    assert classification["baseline"]["value"] == "A"
    assert classification["calibration_slope"] is None
    assert classification["warnings"] == [
        (
            "On the 1 validation record, the saved head is less accurate than the baseline, "
            "which predicts the training majority label “A” for every record: "
            "accuracy 0 against 1."
        ),
        (
            "On the 2 test records, the saved head is less accurate than the baseline, which "
            "predicts the training majority label “A” for every record: accuracy 0 against 1."
        ),
    ]


@pytest.mark.parametrize("task", ["classification", "regression"])
def test_warnings_are_present_and_empty_for_a_head_that_beats_its_baseline(
    task: str,
) -> None:
    values = [[v] for v in (-3.0, -2.0, -1.0, -2.5, -1.5, 2.0, 3.0, 2.5, 2.2, 2.8)]
    targets = (
        ["A", "A", "A", "A", "A", "B", "B", "B", "B", "B"]
        if task == "classification"
        else [str(v[0]) for v in values]
    )
    result = _fit(
        task,
        values,
        targets,
        ["train"] * 7 + ["validation"] + ["test"] * 2,
        seed=1,
        epochs=30,
        learning_rate=0.1,
    )
    assert result["warnings"] == []
    assert result["selection_metric"] == (
        "accuracy" if task == "classification" else "negative_validation_mse"
    )
    if task == "regression":
        assert result["calibration_slope"] == pytest.approx(1, abs=0.2)


def test_a_constant_regression_target_is_not_flagged_as_worse() -> None:
    values = [[float(v)] for v in range(10)]
    result = _fit(
        "regression",
        values,
        ["0.5"] * 10,
        ["train"] * 6 + ["validation"] * 2 + ["test"] * 2,
        seed=0,
        epochs=5,
        learning_rate=0.1,
    )
    assert result["warnings"] == [
        (
            "On the 2 validation and 2 test records the target has no variance and equals "
            "the training mean, which the baseline predicts, so comparing the saved head "
            "with the baseline is not meaningful there."
        )
    ]
