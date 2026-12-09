import csv
import json
import platform
import time
import xml.etree.ElementTree as ET
from collections.abc import Iterator
from pathlib import Path
from typing import Any, cast

import pytest
from fastapi import HTTPException

from isd_studio import bench_api, reports, workspace
from isd_studio.bench import split_records
from isd_studio.core.provider import JsonValue
from isd_studio.jobs import JobContext, Jobs


@pytest.fixture
def stored(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Iterator[tuple[Jobs, int, int]]:
    monkeypatch.setenv("ISD_STUDIO_DATA_DIR", str(tmp_path))
    project = workspace.create_project("Probe study")["id"]
    assert isinstance(project, int)
    data = "id,sequence,target,group,split\nr0,AA,A,g0,train\nr1,CC,B,g1,validation\nr2,GG,A,g2,test\nr3,UU,B,g3,test\nr4,GA,B,g3,test\n"
    dataset = workspace.import_dataset(project, filename="rna.csv", text=data)["id"]
    assert isinstance(dataset, int)

    def train(params: dict[str, JsonValue], ctx: JobContext) -> JsonValue:
        del ctx
        split = split_records(
            workspace.records(project, dataset), strategy="predefined"
        )
        pred = [
            {"id": "r2", "target": "A", "prediction": "A"},
            {"id": "r3", "target": "B", "prediction": "B"},
            {"id": "r4", "target": "B", "prediction": "B"},
        ]
        if params.get("name") == "B":
            pred[0]["prediction"] = "B"
            pred.reverse()
        if params.get("corrupt") == "duplicate":
            pred[1] = pred[0]
        if params.get("corrupt") == "target":
            pred[0]["target"] = "B"
        if params.get("corrupt") == "fingerprint":
            split["dataset_fingerprint"] = "wrong"
        if params.get("corrupt") == "different-test":
            split["assignments"]["r1"] = "test"
            split["assignments"]["r2"] = "validation"
            pred[0] = {"id": "r1", "target": "B", "prediction": "B"}
        return cast(
            JsonValue,
            {
                "dataset": workspace.dataset_source(project, dataset),
                "task": "classification",
                "model": "toy",
                "model_id": "example/test",
                "model_revision": "r1",
                "runtime_revision": "v1",
                "architecture": "linear",
                "depth": 2,
                "fixed_depth": None,
                "device": "cpu",
                "artifact_id": 1,
                "best_epoch": 1,
                "selection_metric": "accuracy",
                "predictions": pred,
                "split": split,
            },
        )

    queue = Jobs(
        tmp_path / "jobs.sqlite3",
        {"models.train_probe": train, "bench.compare": reports.compare_job},
    )
    try:
        yield queue, project, dataset
    finally:
        queue.close()


def run(queue: Jobs, project: int, op: str, **args: Any) -> dict[str, Any]:
    job = queue.submit(op, args, "cpu", project)
    key = job["id"]
    assert isinstance(key, int)
    for _ in range(200):
        job = queue.get(key)
        if job["status"] not in {"queued", "running"}:
            return job
        time.sleep(0.02)
    raise AssertionError("Job did not finish")


def test_export_joins_ids_in_reversed_order(stored: tuple[Jobs, int, int]) -> None:
    queue, project, _ = stored
    a = run(queue, project, "models.train_probe", name="A")
    b = run(queue, project, "models.train_probe", name="B")
    cfg = {"job_ids": [a["id"], b["id"]], "bootstrap_unit": "group"}
    result = run(queue, project, "bench.compare", **cfg)
    assert result["status"] == "succeeded", result["error"]
    report = result["result"]
    assert report["test_count"] == report["eligible_count"] == 3
    assert report["bootstrap"]["units"] == 2
    assert [c["metrics"]["accuracy"] for c in report["candidates"]] == pytest.approx(
        [1, 2 / 3]
    )
    assert report["candidates"][1]["primary"]["difference"] == pytest.approx(-1 / 3)
    with open(report["paths"]["predictions"], newline="") as f:
        rows = list(csv.DictReader(f))
    assert [(r["id"], r["target"], r[f"job_{b['id']}"]) for r in rows] == [
        ("r2", "A", "B"),
        ("r3", "B", "B"),
        ("r4", "B", "B"),
    ]
    ET.parse(report["paths"]["figure"])
    text = Path(report["paths"]["report"]).read_text()
    assert "Excluded: 0" in text
    # The paired difference and its interval are part of the human-readable report.
    primary = report["candidates"][1]["primary"]
    low, high = primary["difference_interval"]
    assert f"| -0.333333 | [{low:.6g}, {high:.6g}] | 3 |" in text
    assert "treat each trained head as fixed" in text
    assert "indicative only" in text and "2 held-out group units" in text
    assert "intervals indicative only" in Path(report["paths"]["figure"]).read_text()
    metrics = json.loads(Path(report["paths"]["metrics"]).read_text())
    assert metrics["candidates"][0]["split"]["assignments"]["r1"] == "validation"
    # The JSON defines its own intervals and records the software that produced them.
    assert metrics["reference_job_id"] == a["id"]
    assert metrics["bootstrap"] == {
        "method": "paired percentile bootstrap",
        "confidence": 0.95,
        "difference": "candidate minus reference",
        "unit": "group",
        "units": 2,
        "seed": 42,
        "replicates": 1000,
    }
    assert metrics["software"]["python"] == platform.python_version()
    assert metrics["software"]["isd_studio"]
    reopened = workspace.project(project)
    experiments = reopened["experiments"]
    assert isinstance(experiments, list)
    assert len(experiments[-1]["artifacts"]) == 4
    second = run(queue, project, "bench.compare", **cfg)["result"]
    assert second["candidates"] == report["candidates"]
    response = bench_api.download_report(project, report["artifact_ids"]["metrics"])
    assert response.media_type == "application/json"
    with pytest.raises(HTTPException) as wrong:
        bench_api.download_report(project + 1, report["artifact_ids"]["metrics"])
    assert wrong.value.status_code == 404


@pytest.mark.parametrize(
    "bad", ["duplicate", "target", "fingerprint", "different-test"]
)
def test_incomparable_jobs_do_not_create_report(
    stored: tuple[Jobs, int, int], bad: str
) -> None:
    queue, project, _ = stored
    a = run(queue, project, "models.train_probe")
    b = run(queue, project, "models.train_probe", corrupt=bad)
    failure = run(queue, project, "bench.compare", job_ids=[a["id"], b["id"]])
    assert failure["status"] == "failed" and failure["error"]
    assert workspace.project(project)["experiments"] == []


def test_bootstrap_preserves_pairing_and_handles_a_single_cluster() -> None:
    ctx = JobContext("cpu", None, lambda *_: None)
    truth: list[str | float] = [0.0, 1.0, 2.0]
    predictions: list[list[str | float]] = [[1.0, 2.0, 3.0], [-1.0, 0.0, 1.0]]
    outputs = reports._bootstrap(
        "regression", truth, predictions, ["x", "y", "z"], 42, ctx
    )
    assert outputs[1]["difference_interval"] == [0, 0]
    single = reports._bootstrap(
        "regression", truth, predictions, ["x", "x", "x"], 42, ctx
    )
    assert single[1]["estimate"] == 1 and single[1]["interval"] is None


def test_report_does_not_claim_an_interval_from_one_unit(tmp_path: Path) -> None:
    ctx = JobContext("cpu", None, lambda *_: None)
    truth: list[str | float] = [0.0, 1.0, 2.0]
    predictions: list[list[str | float]] = [[1.0, 2.0, 3.0], [0.0, 1.0, 1.0]]
    primaries = reports._bootstrap(
        "regression", truth, predictions, ["x", "x", "x"], 42, ctx
    )
    candidate = {
        "model": "toy",
        "model_revision": "r1",
        "architecture": "linear",
        "split": {"strategy": "group", "seed": 1},
        "metrics": {"rmse": 1.0},
    }
    summary = {
        "name": "One cluster",
        "date": "2026-01-01",
        "task": "regression",
        "test_count": 3,
        "dataset_fingerprint": "sha256:" + "0" * 64,
        "primary_metric": "RMSE",
        "bootstrap": {"unit": "group", "units": 1, "seed": 42, "replicates": 0},
        "candidates": [
            {**candidate, "job_id": k, "name": f"head {k}", "primary": p}
            for k, p in enumerate(primaries, start=1)
        ],
    }
    text = reports._markdown(summary)
    assert "No interval can be estimated from 1 held-out group unit." in text
    assert "1,000" not in text and "percentiles" not in text
    assert (
        "| 2 | head 2 | 0.57735 | not estimable | -0.42265 | not estimable | 3 |"
        in text
    )
    reports._figure(tmp_path / "figure.svg", summary)
    figure = (tmp_path / "figure.svg").read_text()
    assert "one group unit: no interval" in figure and "95%" not in figure


@pytest.mark.parametrize(
    ("held_out", "unit", "expected"),
    [
        (3, "record", {"record", "few"}),
        (3, "group", {"few"}),
        (reports.FEW_UNITS, "record", {"record"}),
        (reports.FEW_UNITS, "group", set()),
        (1, "group", {"none"}),
    ],
)
def test_result_warnings_are_the_caveats_the_report_states(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    held_out: int,
    unit: str,
    expected: set[str],
) -> None:
    monkeypatch.setenv("ISD_STUDIO_DATA_DIR", str(tmp_path))
    project = workspace.create_project("Caveats")["id"]
    assert isinstance(project, int)
    ids = [f"r{i:02d}" for i in range(held_out)]
    lines = [
        "id,sequence,target,group,split",
        "t0,AA,A,g,train",
        "v0,CC,B,g,validation",
    ]
    lines += [f"{r},GG,{'AB'[i % 2]},g{i},test" for i, r in enumerate(ids)]
    text = "\n".join(lines) + "\n"
    dataset = workspace.import_dataset(project, filename="rna.csv", text=text)["id"]
    assert isinstance(dataset, int)

    def train(params: dict[str, JsonValue], ctx: JobContext) -> JsonValue:
        del params, ctx
        split = split_records(
            workspace.records(project, dataset), strategy="predefined"
        )
        pred = [
            {"id": r, "target": "AB"[i % 2], "prediction": "A"}
            for i, r in enumerate(ids)
        ]
        return cast(
            JsonValue,
            {
                "dataset": workspace.dataset_source(project, dataset),
                "task": "classification",
                "model": "toy",
                "model_id": "example/test",
                "model_revision": "r1",
                "runtime_revision": "v1",
                "architecture": "linear",
                "depth": 2,
                "fixed_depth": None,
                "device": "cpu",
                "artifact_id": 1,
                "best_epoch": 1,
                "selection_metric": "accuracy",
                "predictions": pred,
                "split": split,
            },
        )

    queue = Jobs(
        tmp_path / "jobs.sqlite3",
        {"models.train_probe": train, "bench.compare": reports.compare_job},
    )
    try:
        a = run(queue, project, "models.train_probe")
        b = run(queue, project, "models.train_probe")
        job = run(
            queue,
            project,
            "bench.compare",
            job_ids=[a["id"], b["id"]],
            bootstrap_unit=unit,
        )
    finally:
        queue.close()
    assert job["status"] == "succeeded", job["error"]
    result = job["result"]
    warnings = result["warnings"]
    # An empty list, not a missing key, when the report states no caveat.
    assert isinstance(warnings, list) and len(warnings) == len(expected)
    joined = " ".join(warnings)
    assert ("Records are resampled independently" in joined) == ("record" in expected)
    assert ("indicative only" in joined) == ("few" in expected)
    assert ("No interval can be estimated" in joined) == ("none" in expected)
    # The report's uncertainty paragraph ends with exactly these sentences, in this order.
    report = Path(result["paths"]["report"]).read_text(encoding="utf-8")
    paragraph = next(
        line for line in report.splitlines() if line.startswith("accuracy: ")
    )
    assert paragraph.endswith(joined if warnings else "or training data.")
    for caveat in ("independently", "indicative only", "No interval"):
        assert (caveat in paragraph) == (caveat in joined)
    # The figure shows the short form of the same caveats, and metrics.json is unchanged.
    figure = Path(result["paths"]["figure"]).read_text(encoding="utf-8")
    assert ("intervals indicative only" in figure) == ("few" in expected)
    metrics = json.loads(Path(result["paths"]["metrics"]).read_text())
    assert "warnings" not in metrics


def test_desktop_fixture_states_the_runtime_caveats() -> None:
    # The desktop app's development fixture copies these sentences; fail when they drift apart.
    root = Path(__file__).resolve().parents[1]
    fixture = (root / "apps/desktop/src/fixture/runtime.ts").read_text(encoding="utf-8")
    assert f"const FEW_UNITS = {reports.FEW_UNITS};" in fixture
    for unit in ("record", "group"):
        for units, replicates in ((1, 0), (2, 1000)):
            boot = {"unit": unit, "units": units, "replicates": replicates}
            for caveat in reports._caveats(boot):
                assert json.dumps(caveat.text) in fixture, caveat.text


# What report.md and figure.svg say about the intervals, written out here rather than taken from
# reports._caveats, so that any change to that text fails a test.
RECORD = "Records are resampled independently, ignoring any shared group or sequence similarity among them."
FEW = (
    "With fewer than 30 units, percentile intervals are too narrow and can collapse to a single value. "
    "Treat them as indicative only, not as evidence that the candidates differ or agree."
)


def _method(units: int, unit: str) -> str:
    return (
        "Intervals are the 2.5th and 97.5th percentiles of 1,000 paired bootstrap replicates. "
        f"Each replicate resamples the {units} held-out {unit} units with replacement and draws the same "
        "units for every candidate (seed 42). The intervals treat each trained head as fixed: they reflect "
        "which records happened to be held out, not variation from retraining with other seeds or training data."
    )


def _summary(task: str, unit: str, units: int) -> dict[str, Any]:
    replicates = 1000 if units > 1 else 0
    key = "accuracy" if task == "classification" else "rmse"
    return {
        "name": "Caveats",
        "date": "2026-01-01",
        "task": task,
        "test_count": 40,
        "dataset_fingerprint": "sha256:" + "0" * 64,
        "primary_metric": "accuracy" if task == "classification" else "RMSE",
        "bootstrap": {
            "unit": unit,
            "units": units,
            "seed": 42,
            "replicates": replicates,
        },
        "candidates": [
            {
                "job_id": k,
                "name": f"head {k}",
                "model": "toy",
                "model_revision": "r1",
                "architecture": "linear",
                "split": {"strategy": "group", "seed": 1},
                "metrics": {key: 0.5},
                "primary": {
                    "estimate": 0.5,
                    "interval": [0.4, 0.6] if replicates else None,
                    "difference": 0.1 * (k - 1),
                    "difference_interval": [-0.1, 0.1] if replicates else None,
                },
            }
            for k in (1, 2)
        ],
    }


@pytest.mark.parametrize(
    ("task", "unit", "units", "caveats", "label"),
    [
        ("classification", "record", 1, [], "one record unit: no interval"),
        ("regression", "group", 1, [], "one group unit: no interval"),
        (
            "classification",
            "record",
            5,
            [RECORD, FEW],
            "95% paired record bootstrap · 5 units: intervals indicative only",
        ),
        (
            "regression",
            "group",
            5,
            [FEW],
            "95% paired group bootstrap · 5 units: intervals indicative only",
        ),
        (
            "regression",
            "record",
            29,
            [RECORD, FEW],
            "95% paired record bootstrap · 29 units: intervals indicative only",
        ),
        (
            "classification",
            "group",
            29,
            [FEW],
            "95% paired group bootstrap · 29 units: intervals indicative only",
        ),
        ("classification", "record", 30, [RECORD], "95% paired record bootstrap"),
        ("regression", "group", 30, [], "95% paired group bootstrap"),
        ("regression", "record", 31, [RECORD], "95% paired record bootstrap"),
        ("classification", "group", 31, [], "95% paired group bootstrap"),
    ],
)
def test_report_and_figure_text_about_intervals_is_pinned(
    tmp_path: Path,
    task: str,
    unit: str,
    units: int,
    caveats: list[str],
    label: str,
) -> None:
    summary = _summary(task, unit, units)
    if units > 1:
        sentences = [_method(units, unit), *caveats]
    else:
        sentences = [f"No interval can be estimated from 1 held-out {unit} unit."]
    metric = "accuracy: higher" if task == "classification" else "RMSE: lower"
    paragraph = (
        f"{metric} is better. Differences are candidate minus reference. "
        + " ".join(sentences)
    )
    assert paragraph in reports._markdown(summary).splitlines()
    reports._figure(tmp_path / "figure.svg", summary)
    figure = (tmp_path / "figure.svg").read_text(encoding="utf-8")
    assert f">n = 40 / 40 · 0 excluded · {label}</text>" in figure


def test_committed_sample_report_is_reproduced_exactly(tmp_path: Path) -> None:
    sample = Path(__file__).resolve().parents[1] / "examples/bench/reports/yeast-gc"
    summary = json.loads((sample / "metrics.json").read_text(encoding="utf-8"))
    report = (sample / "report.md").read_text(encoding="utf-8")
    assert reports._markdown(summary) == report
    reports._figure(tmp_path / "figure.svg", summary)
    assert (tmp_path / "figure.svg").read_bytes() == (
        sample / "figure.svg"
    ).read_bytes()
