"""The release gate's comparison checks, run on synthetic heads without the real models."""

import random
from typing import Any

import pytest

from isd_studio import comparison_stats as cs
from isd_studio import reports
from isd_studio.jobs import JobContext

from .gate import load

GATE = load()


@pytest.mark.parametrize("task", ["classification", "regression"])
@pytest.mark.parametrize("quantity", ["estimate", "difference"])
@pytest.mark.parametrize("kind", ["records", "groups"])
def test_gate_policy_is_studio_policy(
    task: cs.Task, quantity: cs.Quantity, kind: cs.Kind
) -> None:
    table = cs.COVERAGE[(task, quantity, kind)]
    for tenths in range(10, 1300, 3):
        for share in (0.01, 0.3, 0.5, 0.51, 0.9):
            e = cs.decide(table, tenths / 10, share)
            got = GATE.comparison_policy(task, quantity, kind, tenths / 10, share)
            assert got == (e.status, e.level)


SHAPES: list[list[int]] = [
    [1] * 4,
    [1] * 12,
    [1] * 40,
    [3] * 8,
    [2] * 35,
    [100] * 5,
    [1, 2, 3, 4, 5, 6, 7] * 4,
    [40] + [2] * 30,
]


@pytest.mark.parametrize("task", ["classification", "regression"])
@pytest.mark.parametrize("sizes", SHAPES)
def test_gate_recomputes_what_studio_reports(task: str, sizes: list[int]) -> None:
    # The gate's independent recomputation uses NumPy and SciPy, which CI does not install.
    pytest.importorskip("numpy")
    pytest.importorskip("scipy")
    rng = random.Random(len(sizes) * 7 + sizes[0])
    labels = [str(g) for g, m in enumerate(sizes) for _ in range(m)]
    n = len(labels)
    size = max(sizes)
    truth: list[Any]
    if task == "classification":
        truth = [rng.choice("AB") for _ in range(n)]
        predictions = [
            [t if rng.random() < 0.8 else "AB"[t == "A"] for t in truth]
            for _ in range(3)
        ]
    else:
        truth = [rng.gauss(0, 1) for _ in range(n)]
        predictions = [[t + rng.gauss(0, 0.4 + h / 5) for t in truth] for h in range(3)]
    unit = reports.AnalysisUnit(
        "record" if size == 1 else "group", labels, None, "requested", []
    )
    ctx = JobContext("cpu", None, lambda *_: None)
    primaries, u = reports._analyse(task, truth, predictions, unit, 42, ctx)
    status = {q: u[q]["status"] for q in ("estimate", "difference")}
    recomputed = GATE.reference_comparison(task, truth, predictions, labels, status)
    for got, want in zip(primaries, recomputed, strict=True):
        assert got["estimate"] == pytest.approx(want["estimate"], abs=1e-12)
        for key in ("interval", "difference_interval"):
            if want[key] is None:
                assert got[key] is None
            else:
                assert got[key] == pytest.approx(want[key], abs=1e-9)
        if want["p_value"] is not None:
            assert got["p_value"] == pytest.approx(want["p_value"], abs=1e-12)
