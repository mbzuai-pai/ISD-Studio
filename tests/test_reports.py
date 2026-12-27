import csv
import importlib.util
import json
import platform
import random
import time
import xml.etree.ElementTree as ET
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any, Literal, cast

import pytest
from fastapi import HTTPException

from isd_studio import bench_api, reports, workspace
from isd_studio import comparison_stats as cs
from isd_studio.bench import split_records
from isd_studio.core.provider import JsonValue
from isd_studio.jobs import JobContext, Jobs

CONTEXT = JobContext("cpu", None, lambda *_: None)
# A fixed coverage table for tests that pin wording, so that they do not change with the
# committed simulation: labelled from 30 units, approximate from 10, withheld below.
PINNED = {5: (0.85, 0.99), 10: (0.92, 0.97), 30: (0.95, 0.97)}
from isd_workspace_protocol import Actor

LOCAL = Actor(kind="local")


@pytest.fixture
def stored(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Iterator[tuple[Jobs, int, int]]:
    monkeypatch.setenv("ISD_STUDIO_DATA_DIR", str(tmp_path))
    project = workspace.create_project("Probe study", actor=LOCAL)["id"]
    assert isinstance(project, int)
    data = "id,sequence,target,group,split\nr0,AA,A,g0,train\nr1,CC,B,g1,validation\nr2,GG,A,g2,test\nr3,UU,B,g3,test\nr4,GA,B,g3,test\n"
    dataset = workspace.import_dataset(
        project, filename="rna.csv", text=data, actor=LOCAL
    )["id"]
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
        return cast(JsonValue, _result(project, dataset, "classification", pred, split))

    queue = Jobs(
        tmp_path / "jobs.sqlite3",
        {"models.train_probe": train, "bench.compare": reports.compare_job},
    )
    try:
        yield queue, project, dataset
    finally:
        queue.close()


def _result(
    project: int, dataset: int, task: str, pred: list[Any], split: Any
) -> dict[str, Any]:
    return {
        "dataset": workspace.dataset_source(project, dataset),
        "task": task,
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
        "selection_metric": "accuracy" if task == "classification" else "spearman",
        "predictions": pred,
        "split": split,
    }


def run(queue: Jobs, project: int, op: str, **args: Any) -> dict[str, Any]:
    job = queue.submit(op, args, "cpu", project)
    key = job["id"]
    assert isinstance(key, int)
    for _ in range(500):
        job = queue.get(key)
        if job["status"] not in {"queued", "running"}:
            return job
        time.sleep(0.02)
    raise AssertionError("Job did not finish")


def test_export_joins_ids_in_reversed_order(stored: tuple[Jobs, int, int]) -> None:
    queue, project, _ = stored
    a = run(queue, project, "models.train_probe", name="A")
    b = run(queue, project, "models.train_probe", name="B")
    # Studio 0.5's request names are still accepted.
    cfg = {"job_ids": [a["id"], b["id"]], "bootstrap_unit": "group"}
    result = run(queue, project, "bench.compare", **cfg)
    assert result["status"] == "succeeded", result["error"]
    report = result["result"]
    assert report["test_count"] == report["eligible_count"] == 3
    assert [c["metrics"]["accuracy"] for c in report["candidates"]] == pytest.approx(
        [1, 2 / 3]
    )
    primary = report["candidates"][1]["primary"]
    assert primary["difference"] == pytest.approx(-1 / 3)
    # Two units are fewer than were simulated: no interval, but the exact test.
    assert primary["interval"] is primary["difference_interval"] is None
    assert primary["p_value"] == 1.0 and primary["p_value_exact"]
    assert primary["differing_units"] == 1 and primary["smallest_p"] == 1.0
    with open(report["paths"]["predictions"], newline="") as f:
        rows = list(csv.DictReader(f))
    assert [(r["id"], r["target"], r["unit"], r[f"job_{b['id']}"]) for r in rows] == [
        ("r2", "A", "g2", "B"),
        ("r3", "B", "g3", "B"),
        ("r4", "B", "g3", "B"),
    ]
    ET.parse(report["paths"]["figure"])
    text = Path(report["paths"]["report"]).read_text()
    assert "Excluded: 0" in text
    assert "| -0.333333 | not reported | 1 | 3 |" in text
    assert "Each trained head is treated as fixed" in text
    assert (
        "imported group label, as requested: 2 units, 3 held-out records, worth 1.8 equal "
        "units (Kish's effective number)" in text
    )
    assert (
        "One unit holds 2 of the 3 held-out records (66.7%), so the comparison rests mostly "
        "on that unit and no interval is reported; the paired sign-flip test still applies "
        "to the differences." in report["warnings"]
    )
    assert "95%" not in text
    metrics = json.loads(Path(report["paths"]["metrics"]).read_text())
    assert metrics["candidates"][0]["split"]["assignments"]["r1"] == "validation"
    assert metrics["reference_job_id"] == a["id"]
    test = {
        "method": "paired sign-flip test",
        "statistic": "sum over units of candidate minus reference correct records",
        "alternative": "two-sided",
        "null_hypothesis": "the two heads are exchangeable within each unit",
        "exact_up_to_units": cs.EXACT_LIMIT,
        "replicates": cs.REPLICATES,
    }
    withheld = {
        "status": "withheld",
        "level": None,
        "conservative": False,
        "withheld_because": "dominant unit",
        "simulated_effective_units": None,
    }
    assert metrics["uncertainty"] == {
        "unit": "group",
        "unit_rule": "imported group label",
        "unit_source": "requested",
        "units": 2,
        "records": 3,
        "effective_units": pytest.approx(9 / 5),
        "largest_share": pytest.approx(2 / 3),
        "degrees_of_freedom": 1.0,
        "tail_check": None,
        "seed": 42,
        "nominal_level": 0.95,
        "estimate": {
            "method": cs.METHODS[("classification", "estimate")][1],
            **withheld,
            "simulated_coverage": None,
        },
        "difference": {
            "definition": "candidate minus reference",
            "method": cs.METHODS[("classification", "difference")][1],
            **withheld,
            "simulated_coverage": None,
            "test": test,
        },
    }
    assert "bootstrap" not in metrics
    # metrics.json, the job result and report.md state the same warnings.
    assert metrics["warnings"] == report["warnings"] and len(report["warnings"]) == 2
    assert all(w in text for w in report["warnings"])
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


@pytest.mark.parametrize(
    "params",
    [
        {"unit": "record", "bootstrap_unit": "group"},
        {"seed": 1, "bootstrap_seed": 2},
        {"unit": "families"},
    ],
)
def test_conflicting_or_unknown_request_fields_are_refused(
    stored: tuple[Jobs, int, int], params: dict[str, Any]
) -> None:
    queue, project, _ = stored
    a = run(queue, project, "models.train_probe")
    b = run(queue, project, "models.train_probe", name="B")
    failure = run(queue, project, "bench.compare", job_ids=[a["id"], b["id"]], **params)
    assert failure["status"] == "failed"


# --- Units that follow the split --------------------------------------------------------


def _families(families: int, members: int, seed: int) -> list[tuple[str, str, str]]:
    """Families of related RNAs (2% substitutions from a random root): id, sequence, family."""
    rng = random.Random(seed)
    rows = []
    for f in range(families):
        root = [rng.choice("ACGU") for _ in range(60)]
        for m in range(members):
            seq = "".join(
                rng.choice([b for b in "ACGU" if b != base])
                if rng.random() < 0.02
                else base
                for base in root
            )
            rows.append((f"f{f:02d}m{m}", seq, f"family-{f:02d}"))
    return rows


@pytest.fixture
def grouped(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Iterator[Callable[..., dict[str, Any]]]:
    """Train toy regression heads on 24 families of 3 related RNAs; return a comparison runner."""
    monkeypatch.setenv("ISD_STUDIO_DATA_DIR", str(tmp_path))
    project = workspace.create_project("Families", actor=LOCAL)["id"]
    assert isinstance(project, int)
    rows = _families(24, 3, 1)
    text = "id,sequence,target,group\n" + "".join(
        f"{i},{s},{n / 10},{g}\n" for n, (i, s, g) in enumerate(rows)
    )
    dataset = workspace.import_dataset(
        project, filename="rna.csv", text=text, actor=LOCAL
    )["id"]
    assert isinstance(dataset, int)
    target = {i: n / 10 for n, (i, _s, _g) in enumerate(rows)}

    def train(params: dict[str, JsonValue], ctx: JobContext) -> JsonValue:
        del ctx
        split: dict[str, Any] = dict(
            split_records(
                workspace.records(project, dataset),
                strategy=cast(Any, params["strategy"]),
                seed=5,
                train_fraction=0.5,
                validation_fraction=0.1,
            )
        )
        if params.get("old"):
            # As saved before splits recorded the unit of each record.
            split.pop("units", None)
        rng = random.Random(str(params["name"]))
        test = sorted(i for i, p in split["assignments"].items() if p == "test")
        spread = 0.1 if params["name"] == "A" else 0.2
        pred = [
            {
                "id": i,
                "target": target[i],
                "prediction": target[i] + rng.gauss(0, spread),
            }
            for i in test
        ]
        return cast(JsonValue, _result(project, dataset, "regression", pred, split))

    queue = Jobs(
        tmp_path / "jobs.sqlite3",
        {"models.train_probe": train, "bench.compare": reports.compare_job},
    )

    def compare(
        strategy: str, old: bool = False, heads: Any = None, **request: Any
    ) -> dict[str, Any]:
        heads = heads or [
            run(
                queue, project, "models.train_probe", name=n, strategy=strategy, old=old
            )
            for n in ("A", "B")
        ]
        assert all(h["status"] == "succeeded" for h in heads), heads
        job = run(
            queue, project, "bench.compare", job_ids=[h["id"] for h in heads], **request
        )
        assert job["status"] == "succeeded", job["error"]
        result = cast(dict[str, Any], job["result"])
        result["heads"] = [h["result"] for h in heads]
        result["head_jobs"] = heads
        return result

    try:
        yield compare
    finally:
        queue.close()


@pytest.mark.parametrize("strategy", ["group", "similarity"])
def test_unit_follows_the_split_by_default(
    grouped: Callable[..., dict[str, Any]], strategy: str
) -> None:
    result = grouped(strategy)
    u = result["uncertainty"]
    split = result["heads"][0]["split"]
    held_out = [i for i, p in split["assignments"].items() if p == "test"]
    expected = {split["units"]["record_unit"][i] for i in held_out}
    assert (u["unit"], u["unit_source"]) == ("group", "split")
    assert u["units"] == len(expected) < u["records"] == len(held_out)
    rule = (
        "imported group label"
        if strategy == "group"
        else "aligned identity over the shorter sequence ≥ 0.8"
    )
    assert u["unit_rule"] == rule
    assert result["warnings"] == [
        w for w in result["warnings"] if "independent units" not in w
    ]
    with open(result["paths"]["predictions"], newline="") as f:
        units = {r["id"]: r["unit"] for r in csv.DictReader(f)}
    assert {units[i] for i in held_out} == {str(n) for n in expected}
    report = Path(result["paths"]["report"]).read_text(encoding="utf-8")
    assert (
        f"the group the split kept together ({rule}): {len(expected)} units" in report
    )
    # The candidate table names the split's rule and threshold, not just strategy and seed.
    assert f"| {strategy}: {rule}, seed 5 | rmse |" in report


def test_record_request_on_a_grouped_split_is_honoured_with_a_warning(
    grouped: Callable[..., dict[str, Any]],
) -> None:
    result = grouped("group", unit="record")
    u = result["uncertainty"]
    assert (u["unit"], u["unit_source"], u["units"]) == (
        "record",
        "requested",
        u["records"],
    )
    groups = len({p["id"].split("m")[0] for p in result["heads"][0]["predictions"]})
    warning = (
        "The held-out records are analysed as independent units, as requested, although the "
        f"split kept them in {groups} groups (imported group label): when held-out records are "
        "related, the intervals are too narrow and the test finds differences too often."
    )
    assert warning in result["warnings"]
    report = Path(result["paths"]["report"]).read_text(encoding="utf-8")
    assert warning in report


@pytest.mark.parametrize("strategy", ["group", "similarity"])
def test_split_without_stored_membership_falls_back_to_records(
    grouped: Callable[..., dict[str, Any]], strategy: str
) -> None:
    result = grouped(strategy, old=True)
    u = result["uncertainty"]
    assert (u["unit"], u["unit_source"], u["unit_rule"]) == ("record", "fallback", None)
    assert result["warnings"][0].startswith(
        f"Jobs {result['candidates'][0]['job_id']} and {result['candidates'][1]['job_id']} "
        f"used a {strategy} split saved without the unit of each record, so the held-out "
        "records are analysed as independent units"
    )


def test_random_split_with_shared_group_labels_says_so(
    grouped: Callable[..., dict[str, Any]],
) -> None:
    result = grouped("random")
    u = result["uncertainty"]
    assert (u["unit"], u["unit_source"]) == ("record", "split")
    assert any("share an imported group label" in w for w in result["warnings"])


def test_group_request_that_differs_from_the_split_units_says_so(
    grouped: Callable[..., dict[str, Any]],
) -> None:
    # The imported labels are the families, which the similarity split also kept together.
    result = grouped("similarity", unit="group")
    u = result["uncertainty"]
    assert (u["unit"], u["unit_source"], u["unit_rule"]) == (
        "group",
        "requested",
        "imported group label",
    )
    assert not any("as requested, not the" in w for w in result["warnings"])


def test_comparison_files_are_deterministic(
    grouped: Callable[..., dict[str, Any]],
) -> None:
    first = grouped("group", seed=7)
    second = grouped("group", heads=first["head_jobs"], seed=7)
    for key in reports.FILES:
        a = Path(first["paths"][key]).read_bytes()
        assert a == Path(second["paths"][key]).read_bytes(), key


def test_monte_carlo_p_values_are_deterministic() -> None:
    first, second = _build("regression", 45), _build("regression", 45)
    assert not first["candidates"][1]["primary"]["p_value_exact"]
    assert first == second


# --- Statistics and wording ------------------------------------------------------------


def _candidates(task: str, k: int = 2) -> list[dict[str, Any]]:
    key = "accuracy" if task == "classification" else "rmse"
    return [
        {
            "job_id": j,
            "name": f"head {j}",
            "task": task,
            "model": "toy",
            "model_revision": "r1",
            "architecture": "linear",
            "split": {
                "strategy": "random",
                "seed": 1,
                "protocol": "Seeded record split; target fractions train=0.7, validation=0.15, remainder test.",
                "dataset_fingerprint": "sha256:" + "0" * 64,
            },
            "metrics": {key: 0.5},
        }
        for j in range(1, k + 1)
    ]


def _build(
    task: str,
    units: int,
    records_per_unit: int = 1,
    heads: int = 2,
    seed: int = 3,
    sizes: list[int] | None = None,
) -> dict[str, Any]:
    """A summary from simulated heads, as compare_job builds it (without jobs or files).

    ``sizes`` gives each unit's number of records instead of ``records_per_unit``.
    """
    rng = random.Random(seed)
    sizes = sizes or [records_per_unit] * units
    labels = [str(g) for g, m in enumerate(sizes) for _ in range(m)]
    n = len(labels)
    if task == "classification":
        truth: list[str | float] = [rng.choice("AB") for _ in range(n)]
        preds: list[list[str | float]] = [
            [t if rng.random() < 0.8 else "AB"[t == "A"] for t in truth]
            for _ in range(heads)
        ]
    else:
        truth = [rng.gauss(0, 1) for _ in range(n)]
        preds = [
            [float(t) + rng.gauss(0, 0.5 + h / 4) for t in truth] for h in range(heads)
        ]
    kind: Literal["record", "group"] = "record" if max(sizes) == 1 else "group"
    unit = reports.AnalysisUnit(
        kind,
        labels if kind == "group" else [f"r{i}" for i in range(n)],
        "imported group label" if kind == "group" else None,
        "requested" if kind == "group" else "split",
        [],
    )
    request = reports.CompareRequest(job_ids=list(range(1, heads + 1)), name="Wording")
    summary = reports._summary(
        request,
        1,
        _candidates(task, heads),
        [str(i) for i in range(n)],
        truth,
        preds,
        unit,
        CONTEXT,
    )
    summary["date"] = "2026-01-01"
    return summary


def test_analysis_handles_a_single_unit() -> None:
    truth: list[str | float] = [0.0, 1.0, 2.0]
    predictions: list[list[str | float]] = [[1.0, 2.0, 3.0], [0.0, 1.0, 1.0]]
    unit = reports.AnalysisUnit(
        "group", ["x", "x", "x"], "imported group label", "requested", []
    )
    primaries, u = reports._analyse("regression", truth, predictions, unit, 42, CONTEXT)
    assert u["units"] == 1
    assert primaries[1]["estimate"] == pytest.approx(1 / 3**0.5)
    assert primaries[1]["interval"] is primaries[1]["difference_interval"] is None
    assert primaries[1]["p_value"] == 1.0 and primaries[1]["differing_units"] == 1
    assert primaries[0]["p_value"] is None and primaries[0]["difference"] == 0


SHAPES: list[tuple[int, int, list[int] | None]] = [
    (1, 1, None),
    (4, 1, None),
    (5, 1, None),
    (9, 1, None),
    (10, 1, None),
    (29, 1, None),
    (30, 1, None),
    (100, 1, None),
    (5, 100, None),  # few large units
    (30, 20, None),
    (10, 0, [100] + [4] * 9),  # one unit holds most of the records
    (30, 0, [60] + [3] * 29),  # one large unit, 11 effective units
    (40, 0, [1, 2, 3, 4, 5, 6, 7, 30] * 5),
]


def _evidence(summary: dict[str, Any], quantity: cs.Quantity) -> cs.Evidence:
    u = summary["uncertainty"]
    kind: cs.Kind = "records" if u["units"] == u["records"] else "groups"
    table = cs.COVERAGE[(cast(cs.Task, summary["task"]), quantity, kind)]
    return cs.decide(table, u["effective_units"], u["largest_share"])


@pytest.mark.parametrize("task", ["classification", "regression"])
@pytest.mark.parametrize(("units", "per", "sizes"), SHAPES)
def test_intervals_are_null_exactly_where_not_reported(
    task: str, units: int, per: int, sizes: list[int] | None
) -> None:
    summary = _build(task, units, per, sizes=sizes)
    u = summary["uncertainty"]
    for quantity, key in (
        ("estimate", "interval"),
        ("difference", "difference_interval"),
    ):
        e = _evidence(summary, cast(cs.Quantity, quantity))
        assert u[quantity]["status"] == e.status and u[quantity]["level"] == e.level
        for i, c in enumerate(summary["candidates"]):
            value = c["primary"][key]
            if e.status == "withheld" or (quantity == "difference" and i == 0):
                assert value is None
            elif not (
                task == "regression" and quantity == "estimate" and value is None
            ):
                assert (
                    isinstance(value, list) and len(value) == 2 and value[0] <= value[1]
                )


@pytest.mark.parametrize("task", ["classification", "regression"])
@pytest.mark.parametrize(("units", "per", "sizes"), SHAPES)
def test_no_output_states_95_percent_unless_the_simulation_earns_it(
    tmp_path: Path, task: str, units: int, per: int, sizes: list[int] | None
) -> None:
    summary = _build(task, units, per, sizes=sizes)
    report = reports._markdown(summary)
    reports._figure(tmp_path / "figure.svg", summary)
    figure = (tmp_path / "figure.svg").read_text(encoding="utf-8")
    labelled = [
        q
        for q in ("estimate", "difference")
        if _evidence(summary, q).status == "labelled"
    ]
    for quantity in ("estimate", "difference"):
        b = summary["uncertainty"][quantity]
        assert (b["level"] == 0.95) == (quantity in labelled)
        if quantity in labelled:
            assert b["simulated_coverage"][0] >= cs.LABEL_COVERAGE
    assert ("95%" in report) == bool(labelled)
    assert ("95%" in figure) == bool(labelled)
    assert ("95%" in " ".join(summary["warnings"])) is False


def test_report_does_not_claim_an_interval_from_one_unit(tmp_path: Path) -> None:
    summary = _build("regression", 1)
    text = reports._markdown(summary)
    assert "Interval" in text and "not reported" in text and "95%" not in text
    assert (
        "No interval is reported: 1 record is fewer than the 5 that were simulated; the "
        "paired sign-flip test still applies to the differences." in text
    )
    reports._figure(tmp_path / "figure.svg", summary)
    figure = (tmp_path / "figure.svg").read_text()
    assert "no head intervals" in figure and "95%" not in figure


def test_a_dominant_unit_rules_out_every_interval_and_says_why(tmp_path: Path) -> None:
    summary = _build("classification", 10, sizes=[100] + [4] * 9)
    u = summary["uncertainty"]
    assert u["largest_share"] == pytest.approx(100 / 136)
    assert u["effective_units"] == pytest.approx(136**2 / (10_000 + 9 * 16))
    for quantity in ("estimate", "difference"):
        assert u[quantity]["status"] == "withheld"
        assert u[quantity]["withheld_because"] == "dominant unit"
    assert summary["warnings"][0] == (
        "One unit holds 100 of the 136 held-out records (73.5%), so the comparison rests "
        "mostly on that unit and no interval is reported; the paired sign-flip test still "
        "applies to the differences."
    )
    assert all(
        c["primary"]["interval"] is None and c["primary"]["difference_interval"] is None
        for c in summary["candidates"]
    )
    assert "95%" not in reports._markdown(summary)


def test_unequal_units_are_judged_by_their_effective_number() -> None:
    # 30 units, one holding 80 of 167 records: under half, but worth 4.19 equal units.
    summary = _build("regression", 30, sizes=[80] + [3] * 29)
    u = summary["uncertainty"]
    assert u["effective_units"] == pytest.approx(167**2 / (6400 + 29 * 9))
    assert u["largest_share"] < cs.DOMINANT_SHARE
    for quantity in ("estimate", "difference"):
        assert u[quantity]["withheld_because"] == "few effective units"
    assert summary["warnings"][0] == (
        "No interval is reported: the 30 units are worth 4.1 equal units (Kish's effective "
        "number), fewer than the 5 that were simulated; the paired sign-flip test still "
        "applies to the differences."
    )


def test_p_values_are_adjusted_for_nothing_and_say_so() -> None:
    summary = _build("regression", 12, heads=3)
    assert (
        "The 2 p-values and difference intervals are not adjusted for comparing 2 "
        "candidates with one reference." in summary["warnings"]
    )
    assert all(c["primary"]["p_value"] is not None for c in summary["candidates"][1:])


def test_result_warnings_are_the_caveats_report_and_figure_state(
    tmp_path: Path,
) -> None:
    for task, units, per in (
        ("classification", 3, 1),
        ("regression", 8, 3),
        ("regression", 40, 1),
    ):
        summary = _build(task, units, per)
        report = reports._markdown(summary)
        metric = summary["primary_metric"]
        paragraph = next(
            line for line in report.splitlines() if line.startswith(f"{metric}: ")
        )
        # The uncertainty paragraph is the descriptions followed by exactly the warnings.
        assert paragraph.endswith(
            " ".join(reports._descriptions(summary) + summary["warnings"])
        )
        reports._figure(tmp_path / "figure.svg", summary)
        figure = (tmp_path / "figure.svg").read_text(encoding="utf-8")
        first, *rest = reports._labels(summary)
        assert f"0 excluded · {first}</text>" in figure
        assert f">{' · '.join(rest)}</text>" in figure


def test_desktop_fixture_states_the_runtime_warnings() -> None:
    # The desktop development fixture answers comparisons from apps/desktop/src/fixture/comparisons.json, which
    # apps/desktop/scripts/record_comparisons.py records from this module on the fixture's own synthetic heads. Fail
    # when the two drift apart (sentences, statuses, numbers or field names), when a demo comparison is not
    # recorded, or when the demo stops showing a state the Compare page shows.
    root = Path(__file__).resolve().parents[1]
    spec = importlib.util.spec_from_file_location(
        "record_comparisons", root / "apps/desktop/scripts/record_comparisons.py"
    )
    assert spec is not None and spec.loader is not None
    recorder = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(recorder)
    assert recorder.problems() == []


# What report.md and figure.svg say about uncertainty, written out here rather than taken from
# reports, so that any change to the text fails a test. The coverage table is PINNED.
FIXED = (
    "Each trained head is treated as fixed: the intervals and tests reflect which records "
    "happened to be held out, not variation from retraining with other seeds or training data."
)
SHAPES_TEXT = (
    "5 to 1,501 units of 1 to 418 records, with intra-class correlation 0.05 to 0.9: units "
    "of equal size, of 1 to 7 records, of log-normal sizes, one unit of 100 records among "
    "small ones, or a few units of 10 to 100 records among single records"
)
ENVELOPE = {
    "regression": (
        "Intervals are reported, and labelled with a confidence level, only as far as a "
        "simulation of Studio's own methods supports, by the effective number of units: "
        f"Gaussian and t5 errors, per record and per unit; {SHAPES_TEXT}. Outside these "
        "conditions their coverage is unknown."
    ),
    "classification": (
        "Intervals are reported, and labelled with a confidence level, only as far as a "
        "simulation of Studio's own methods supports, by the effective number of units: "
        "accuracies from 0.5 to 0.99, with the intra-class correlation on the latent "
        f"scale; {SHAPES_TEXT}. Outside these conditions their coverage is unknown."
    ),
}
RMSE_HEAD = "leave-one-unit-out jackknife t interval for the log mean squared error"
ASSUMPTION = (
    "The RMSE intervals assume that no small set of records or units dominates the squared "
    "error, as when squared errors have finite variance; with heavier tails they cover less, "
    "and no interval for a mean can guarantee its coverage without such an assumption "
    "(Bahadur and Savage, 1956)."
)
STILL = "the paired sign-flip test still applies to the differences"


def _test_sentence(task: str, exact: bool, groups: bool = False) -> str:
    measure = "correct records" if task == "classification" else "squared error"
    weight = " (a unit with more records weighs more)" if groups else ""
    how = (
        "Its p-values count every sign pattern of the units that differ (exact)."
        if exact
        else "Its p-values are exact up to 30 units that differ, and otherwise estimated from "
        "10,000 random sign patterns (seed 42) as (1 + b) / 10,001, where b patterns are at "
        "least as extreme as observed."
    )
    return (
        "Each difference is tested with a two-sided paired sign-flip test of the summed "
        f"per-unit difference in {measure}{weight}: under the null hypothesis that the two "
        "heads are exchangeable within each unit, each unit's difference is equally likely "
        f"to be positive or negative. {how} The test relies only on that exchangeability, "
        "not on how heavy the tails of the errors are."
    )


def _records(n: int) -> str:
    return (
        f"The analysis unit is the record: the split kept no groups together, so the {n} "
        "held-out records are treated as independent."
    )


PINNED_CASES: list[tuple[str, int, int, list[str], str]] = [
    (
        "regression",
        4,
        1,
        [
            _records(4),
            FIXED,
            _test_sentence("regression", True),
            ENVELOPE["regression"],
            ASSUMPTION,
            f"No interval is reported: 4 records are fewer than the 5 that were simulated; {STILL}.",
            (
                "The sign-flip test cannot give a p-value below 0.05 for job 2 (4 units differ, "
                "smallest possible p 0.125)."
            ),
        ],
        (
            "4 record units · no head intervals · no difference intervals · p: paired sign-flip "
            "test · see warnings in report.md"
        ),
    ),
    (
        "regression",
        7,
        1,
        [
            _records(7),
            FIXED,
            _test_sentence("regression", True),
            ENVELOPE["regression"],
            ASSUMPTION,
            (
                f"RMSE intervals for each head are not reported: in that simulation, the {RMSE_HEAD} "
                "contained the true value in as few as 85.0% of test sets with 5 or more "
                f"effective units; {STILL}."
            ),
            (
                "Intervals for the differences are not reported: in that simulation, the "
                "leave-one-unit-out jackknife t interval contained the true value in as few as "
                f"85.0% of test sets with 5 or more effective units; {STILL}."
            ),
        ],
        (
            "7 record units · no head intervals · no difference intervals · p: paired sign-flip "
            "test · see warnings in report.md"
        ),
    ),
    (
        "classification",
        12,
        1,
        [
            _records(12),
            FIXED,
            _test_sentence("classification", True),
            ENVELOPE["classification"],
            (
                "Accuracy intervals for each head are approximate: in that simulation, the "
                "Clopper-Pearson exact interval contained the true value in 92.0–97.0% of test "
                "sets with 10 or more effective units, so no confidence level is claimed."
            ),
            (
                "Intervals for the differences are approximate: in that simulation, the Newcombe "
                "hybrid score interval for paired proportions contained the true value in "
                "92.0–97.0% of test sets with 10 or more effective units, so no confidence level "
                "is claimed."
            ),
            (
                "The sign-flip test cannot give a p-value below 0.05 for job 2 (4 units differ, "
                "smallest possible p 0.125)."
            ),
        ],
        (
            "12 record units · approximate head intervals · approximate difference intervals · "
            "p: paired sign-flip test · see warnings in report.md"
        ),
    ),
    (
        "regression",
        12,
        3,
        [
            (
                "The analysis unit is the imported group label, as requested: 12 units, 36 "
                "held-out records, worth 12 equal units (Kish's effective number)."
            ),
            FIXED,
            _test_sentence("regression", True, groups=True),
            ENVELOPE["regression"],
            ASSUMPTION,
            (
                f"RMSE intervals for each head are approximate: in that simulation, the {RMSE_HEAD} "
                "contained the true value in 92.0–97.0% of test sets with 10 or more effective "
                "units, so no confidence level is claimed."
            ),
            (
                "Intervals for the differences are approximate: in that simulation, the "
                "leave-one-unit-out jackknife t interval contained the true value in 92.0–97.0% "
                "of test sets with 10 or more effective units, so no confidence level is claimed."
            ),
        ],
        (
            "12 group units (12 effective) (requested) · approximate head intervals · approximate "
            "difference intervals · p: paired sign-flip test · see warnings in report.md"
        ),
    ),
    (
        "regression",
        40,
        1,
        [
            _records(40),
            FIXED,
            _test_sentence("regression", False),
            ENVELOPE["regression"],
            ASSUMPTION,
            (
                f"RMSE intervals for each head are computed at 95% with the {RMSE_HEAD}; in that "
                "simulation they contained the true value in 95.0–97.0% of test sets with 30 or "
                "more effective units."
            ),
            (
                "Intervals for the differences are computed at 95% with the leave-one-unit-out "
                "jackknife t interval; in that simulation they contained the true value in "
                "95.0–97.0% of test sets with 30 or more effective units."
            ),
        ],
        (
            "40 record units · 95% head intervals · 95% difference intervals · p: paired "
            "sign-flip test"
        ),
    ),
]


@pytest.mark.parametrize(("task", "units", "per", "sentences", "label"), PINNED_CASES)
def test_report_and_figure_text_about_uncertainty_is_pinned(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    task: str,
    units: int,
    per: int,
    sentences: list[str],
    label: str,
) -> None:
    for quantity in ("estimate", "difference"):
        for kind in ("records", "groups"):
            monkeypatch.setitem(
                cs.COVERAGE, (cast(cs.Task, task), quantity, kind), PINNED
            )
    summary = _build(task, units, per)
    metric = "accuracy: higher" if task == "classification" else "RMSE: lower"
    paragraph = (
        f"{metric} is better. Differences are candidate minus reference. "
        + " ".join(sentences)
    )
    assert paragraph in reports._markdown(summary).splitlines()
    reports._figure(tmp_path / "figure.svg", summary)
    figure = (tmp_path / "figure.svg").read_text(encoding="utf-8")
    first, rest = label.split(" · ", 1)
    assert f">n = {units * per} / {units * per} · 0 excluded · {first}</text>" in figure
    assert f">{rest}</text>" in figure


def test_old_comparison_results_still_load(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # A result stored before this change keeps its bootstrap block and is returned as stored.
    monkeypatch.setenv("ISD_STUDIO_DATA_DIR", str(tmp_path))
    old = {
        "task": "regression",
        "bootstrap": {
            "method": "paired percentile bootstrap",
            "confidence": 0.95,
            "difference": "candidate minus reference",
            "unit": "record",
            "units": 5,
            "seed": 42,
            "replicates": 1000,
        },
        "candidates": [
            {
                "job_id": 5,
                "primary": {
                    "estimate": 0.06,
                    "interval": [0.01, 0.09],
                    "difference": 0.0,
                    "difference_interval": [0.0, 0.0],
                },
            }
        ],
        "warnings": [],
    }
    queue = Jobs(
        tmp_path / "jobs.sqlite3", {"bench.compare": lambda *_: cast(JsonValue, old)}
    )
    try:
        job = run(queue, 1, "bench.compare", job_ids=[1, 2])
    finally:
        queue.close()
    assert job["result"] == old
    assert Jobs.read(tmp_path / "jobs.sqlite3", job["id"])["result"] == old


def test_committed_sample_report_is_reproduced_exactly(tmp_path: Path) -> None:
    sample = Path(__file__).resolve().parents[1] / "examples/bench/reports/yeast-gc"
    summary = json.loads((sample / "metrics.json").read_text(encoding="utf-8"))
    report = (sample / "report.md").read_text(encoding="utf-8")
    assert reports._markdown(summary) == report
    reports._figure(tmp_path / "figure.svg", summary)
    assert (tmp_path / "figure.svg").read_bytes() == (
        sample / "figure.svg"
    ).read_bytes()


def test_committed_sample_is_regenerated_from_its_own_inputs(tmp_path: Path) -> None:
    root = Path(__file__).resolve().parents[1]
    sample = root / "examples/bench/reports/yeast-gc"
    spec = importlib.util.spec_from_file_location(
        "regenerate", root / "examples/bench/reports/regenerate.py"
    )
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    module.regenerate(sample, tmp_path)
    saved = json.loads((sample / "metrics.json").read_text(encoding="utf-8"))
    fresh = json.loads((tmp_path / "metrics.json").read_text(encoding="utf-8"))
    for summary in (saved, fresh):
        del summary["date"], summary["software"]
    assert fresh == saved
    assert (tmp_path / "predictions.csv").read_bytes() == (
        sample / "predictions.csv"
    ).read_bytes()
    # The sample was recorded before splits stored their units: records, with a warning.
    assert saved["uncertainty"]["unit_source"] == "fallback"


def test_conservative_intervals_say_so(monkeypatch: pytest.MonkeyPatch) -> None:
    table = {5: (0.98, 1.0)}
    for quantity in ("estimate", "difference"):
        monkeypatch.setitem(cs.COVERAGE, ("classification", quantity, "records"), table)
    summary = _build("classification", 12)
    assert summary["uncertainty"]["difference"]["conservative"] is True
    assert (
        "Intervals for the differences are computed at 95% with the Newcombe hybrid score "
        "interval for paired proportions and are conservative, wider than a 95% interval "
        "needs to be: in that simulation they contained the true value in 98.0–100.0% of "
        "test sets with 5 or more effective units." in reports._markdown(summary)
    )


def test_rmse_intervals_that_cannot_be_computed_say_why(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setitem(cs.COVERAGE, ("regression", "estimate", "groups"), PINNED)
    labels = [str(i // 3) for i in range(30)]
    truth: list[str | float] = [float(i) for i in range(30)]
    exact: list[str | float] = list(truth)
    one_unit: list[str | float] = [
        float(i) + (1.0 if i < 3 else 0.0) for i in range(30)
    ]
    unit = reports.AnalysisUnit(
        "group", labels, "imported group label", "requested", []
    )
    request = reports.CompareRequest(job_ids=[1, 2], name="Exact")
    summary = reports._summary(
        request,
        1,
        _candidates("regression"),
        [str(i) for i in range(30)],
        truth,
        [exact, one_unit],
        unit,
        CONTEXT,
    )
    reasons = [c["primary"]["interval_withheld_because"] for c in summary["candidates"]]
    assert reasons == ["no squared error", "squared error in one unit"]
    assert (
        "Job 1 predicts every held-out record exactly, so its RMSE interval cannot be "
        "computed." in summary["warnings"]
    )
    assert (
        "For job 2, one unit holds all of the squared error, so its RMSE interval cannot "
        "be computed: without that unit no error is left." in summary["warnings"]
    )


def test_the_data_check_warns_when_one_unit_dominates_the_squared_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    for quantity in ("estimate", "difference"):
        monkeypatch.setitem(cs.COVERAGE, ("regression", quantity, "records"), PINNED)
    truth: list[str | float] = [0.0] * 40
    reference: list[str | float] = [0.1] * 40
    candidate: list[str | float] = [*([0.1] * 39), 10.0]
    unit = reports.AnalysisUnit(
        "record", [str(i) for i in range(40)], None, "split", []
    )
    request = reports.CompareRequest(job_ids=[1, 2], name="Tail")
    summary = reports._summary(
        request,
        1,
        _candidates("regression"),
        [str(i) for i in range(40)],
        truth,
        [reference, candidate],
        unit,
        CONTEXT,
    )
    share = summary["candidates"][1]["primary"]["squared_error_share"]
    threshold = summary["uncertainty"]["tail_check"]["estimate_threshold"]
    assert share > threshold
    expected = (
        f"For job 2, the largest of the 40 records contributes {reports._percent(share)} "
        "of its squared error, more than the largest unit contributed in 99% of the test "
        "sets of each simulated condition whose squared errors have finite variance "
        f"({reports._percent(threshold)}): so its RMSE interval may cover less than "
        "stated; the paired sign-flip test still applies to the differences."
    )
    assert expected in summary["warnings"]
    # The check only warns: the interval is still there.
    assert summary["candidates"][1]["primary"]["interval"] is not None


def test_the_lower_end_of_a_coverage_range_is_rounded_down() -> None:
    assert reports._percent(0.8675, floor=True) == "86.7%"
    assert reports._percent(0.9215, floor=True) == "92.1%"
    assert reports._percent(0.9215) == "92.2%"
