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
