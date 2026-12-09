"""Compare completed probe jobs on an identical set of held-out records."""

import csv
import html
import json
import math
import platform
import random
import shutil
import tempfile
import xml.etree.ElementTree as ET
from datetime import UTC, datetime
from importlib import metadata
from pathlib import Path
from typing import Any, Literal, NamedTuple, cast

from pydantic import BaseModel, ConfigDict, Field

from isd_studio import workspace
from isd_studio.bench import dataset_fingerprint
from isd_studio.core.provider import JsonValue
from isd_studio.jobs import JobContext, Jobs
from isd_studio.paths import data_directory
from isd_studio.probe_worker import metrics

FILES = {
    "predictions": ("predictions.csv", "text/csv", "report-predictions"),
    "metrics": ("metrics.json", "application/json", "report-metrics"),
    "figure": ("figure.svg", "image/svg+xml", "report-figure"),
    "report": ("report.md", "text/markdown", "report-markdown"),
}
# Below this many resampling units, percentile intervals cover the true paired difference
# well under 95% of the time (about 81% for RMSE and 32% for accuracy at 5 units in
# simulation), so the report labels them as indicative only.
FEW_UNITS = 30


class CompareRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    job_ids: list[int] = Field(min_length=2)
    name: str = Field(default="Held-out comparison", min_length=1)
    bootstrap_seed: int = 42
    bootstrap_unit: Literal["record", "group"] = "record"


class Caveat(NamedTuple):
    """A caveat about the intervals: one sentence, and its short form in the figure, if any."""

    text: str
    label: str | None = None


def _units(boot: dict[str, Any]) -> str:
    count = boot["units"]
    return f"{count} held-out {boot['unit']} unit{'s' if count != 1 else ''}"


def _caveats(boot: dict[str, Any]) -> list[Caveat]:
    # The single source of these sentences: report.md states them, figure.svg shows their labels,
    # and the job result returns them as `warnings`, so the three cannot disagree.
    if not boot["replicates"]:
        return [
            Caveat(
                f"No interval can be estimated from {_units(boot)}.",
                f"one {boot['unit']} unit: no interval",
            )
        ]
    caveats = []
    if boot["unit"] == "record":
        caveats.append(
            Caveat(
                "Records are resampled independently, ignoring any shared group or sequence similarity among them."
            )
        )
    if boot["units"] < FEW_UNITS:
        caveats.append(
            Caveat(
                f"With fewer than {FEW_UNITS} units, percentile intervals are too narrow and can collapse to a single value. "
                "Treat them as indicative only, not as evidence that the candidates differ or agree.",
                f"{boot['units']} units: intervals indicative only",
            )
        )
    return caveats


def _software() -> dict[str, str | None]:
    # Bootstrap sums can differ in the last bit between Python 3.11 and 3.12+.
    try:
        version: str | None = metadata.version("isd-studio")
    except metadata.PackageNotFoundError:
        version = None
    return {"isd_studio": version, "python": platform.python_version()}


def _interval(values: list[float]) -> list[float]:
    ordered = sorted(values)

    def quantile(p: float) -> float:
        index = p * (len(ordered) - 1)
        left = math.floor(index)
        return ordered[left] + (index - left) * (
            ordered[math.ceil(index)] - ordered[left]
        )

    return [quantile(0.025), quantile(0.975)]


def _bootstrap(
    task: str,
    truth: list[str | float],
    predictions: list[list[str | float]],
    units: list[str],
    seed: int,
    context: JobContext,
) -> list[dict[str, Any]]:
    # Resample the same units for every head; the first head is the reference.
    groups: dict[str, list[int]] = {}
    for i, unit in enumerate(units):
        groups.setdefault(unit, []).append(i)
    indices = list(groups.values())
    sizes = [len(group) for group in indices]
    contributions = []
    for values in predictions:
        per_item = [
            float(y == p) if task == "classification" else (float(y) - float(p)) ** 2
            for y, p in zip(truth, values, strict=True)
        ]
        contributions.append([sum(per_item[i] for i in group) for group in indices])

    def score(total: float, count: int) -> float:
        return total / count if task == "classification" else math.sqrt(total / count)

    points = [score(sum(row), len(truth)) for row in contributions]
    samples: list[list[float]] = [[] for _ in points]
    if len(indices) > 1:
        rng = random.Random(seed)
        for iteration in range(1000):
            if iteration % 50 == 0:
                context.checkpoint()
            selected = rng.choices(range(len(indices)), k=len(indices))
            count = sum(sizes[i] for i in selected)
            for sample, row in zip(samples, contributions, strict=True):
                sample.append(score(sum(row[i] for i in selected), count))
    return [
        {
            "estimate": point,
            "interval": _interval(sample) if sample else None,
            "difference": point - points[0],
            "difference_interval": _interval(
                [v - ref for v, ref in zip(sample, samples[0], strict=True)]
            )
            if sample
            else None,
        }
        for point, sample in zip(points, samples, strict=True)
    ]


def _figure(path: Path, summary: dict[str, Any]) -> None:
    candidates = summary["candidates"]
    height = 172 + 48 * len(candidates)
    svg = ET.Element(
        "svg",
        {
            "xmlns": "http://www.w3.org/2000/svg",
            "viewBox": f"0 0 900 {height}",
            "width": "900",
            "height": str(height),
            "role": "img",
            "aria-labelledby": "title desc",
        },
    )
    ET.SubElement(
        svg, "title", id="title"
    ).text = f"Paired held-out comparison of {summary['primary_metric']}"
    ET.SubElement(
        svg, "desc", id="desc"
    ).text = f"Point estimates and paired differences for {summary['test_count']} held-out records. Exact scores and intervals are in metrics.json."
    ET.SubElement(svg, "rect", width="100%", height="100%", fill="white")

    def label(x: float, y: float, value: str, size: int = 13) -> None:
        ET.SubElement(
            svg,
            "text",
            {
                "x": str(x),
                "y": str(y),
                "fill": "#26232a",
                "font-family": "sans-serif",
                "font-size": str(size),
            },
        ).text = value

    def line(
        x1: float, y1: float, x2: float, y2: float, color: str, width: int = 1
    ) -> None:
        ET.SubElement(
            svg,
            "line",
            {
                "x1": str(x1),
                "y1": str(y1),
                "x2": str(x2),
                "y2": str(y2),
                "stroke": color,
                "stroke-width": str(width),
            },
        )

    boot = summary["bootstrap"]
    method = [f"95% paired {boot['unit']} bootstrap"] if boot["replicates"] else []
    uncertainty = " · ".join(method + [c.label for c in _caveats(boot) if c.label])
    label(18, 25, f"Paired held-out {summary['primary_metric']}", 19)
    label(
        18,
        48,
        f"n = {summary['test_count']} / {summary['test_count']} · 0 excluded · {uncertainty}",
        12,
    )
    label(
        18,
        67,
        f"{summary['date']} UTC · dataset fingerprint {summary['dataset_fingerprint'][7:19]} · bootstrap seed {boot['seed']}",
        12,
    )
    label(200, 97, "Point estimate", 14)
    label(560, 97, "Difference from reference", 14)
    entries = [c["primary"] for c in candidates]
    xmax = (
        1.0
        if summary["task"] == "classification"
        else max(
            (v for e in entries for v in (e["interval"] or [e["estimate"]])),
            default=1.0,
        )
        or 1.0
    )
    spread = max(
        (
            abs(v)
            for e in entries
            for v in (e["difference_interval"] or [e["difference"]])
        ),
        default=0.0,
    )
    if not spread:
        spread = 1.0 if summary["task"] == "classification" else xmax
    bottom = height - 39
    for start, end, minv, maxv in ((200, 435, 0, xmax), (560, 795, -spread, spread)):
        line(start, bottom, end, bottom, "#454149")
        for j in range(3):
            x = start + (end - start) * j / 2
            line(x, 107, x, bottom, "#dad4d7")
            label(x - 10, bottom + 19, f"{minv + (maxv - minv) * j / 2:.3g}", 12)
    for i, c in enumerate(candidates):
        y = 126 + 48 * i
        label(18, y + 5, f"Job {c['job_id']}" + (" · reference" if i == 0 else ""), 14)
        label(18, y + 23, f"{c['model']} / {c['architecture']}", 12)
        est = c["primary"]
        for start, end, minv, maxv, key, ci in (
            (200, 435, 0, xmax, "estimate", "interval"),
            (560, 795, -spread, spread, "difference", "difference_interval"),
        ):
            if est[ci] is not None:
                lo, hi = [
                    start + (end - start) * (v - minv) / (maxv - minv) for v in est[ci]
                ]
                line(lo, y, hi, y, "#76303d", 2)
                line(lo, y - 4, lo, y + 4, "#76303d")
                line(hi, y - 4, hi, y + 4, "#76303d")
            x = start + (end - start) * (est[key] - minv) / (maxv - minv)
            if i == 0:
                ET.SubElement(
                    svg, "circle", cx=str(x), cy=str(y), r="4", fill="#702936"
                )
            else:
                ET.SubElement(
                    svg,
                    "rect",
                    x=str(x - 4),
                    y=str(y - 4),
                    width="8",
                    height="8",
                    fill="#322d35",
                )
            label(end + 8, y + 4, f"{est[key]:.4g}", 12)
    ET.ElementTree(svg).write(path, encoding="utf-8", xml_declaration=True)


def _collect(
    job_ids: list[int], project: int
) -> tuple[
    list[dict[str, Any]],
    list[str],
    list[str | float],
    list[list[str | float]],
    dict[str, workspace.Record],
]:
    candidates: list[dict[str, Any]] = []
    snapshots: dict[int, tuple[str, dict[str, workspace.Record]]] = {}
    ids: list[str] = []
    truth: list[str | float] = []
    predictions: list[list[str | float]] = []
    for key in job_ids:
        try:
            job = Jobs.read(data_directory() / "jobs.sqlite3", key)
        except KeyError as exc:
            raise ValueError(f"Job {key} is unavailable for this project") from exc
        if (
            job["project_id"] != project
            or job["operation"] != "models.train_probe"
            or job["status"] != "succeeded"
        ):
            raise ValueError(
                f"Job {key} must be a successful probe training job in this project"
            )
        result = cast(dict[str, Any], job["result"])
        params = cast(dict[str, Any], job["parameters"])
        dataset_id = int(result["dataset"]["id"])
        if dataset_id not in snapshots:
            records = workspace.records(project, dataset_id)
            snapshots[dataset_id] = (
                dataset_fingerprint(records),
                {r["id"]: r for r in records},
            )
        fingerprint, by_id = snapshots[dataset_id]
        split = result["split"]
        task = result["task"]
        if fingerprint != split["dataset_fingerprint"]:
            raise ValueError(
                f"Job {key}: dataset fingerprint differs from the stored snapshot"
            )
        expected = {i for i, part in split["assignments"].items() if part == "test"}
        rows = result["predictions"]
        mapped = {r["id"]: r for r in rows}
        if (
            not expected
            or len(expected) != split["counts"]["test"]
            or set(by_id) != set(split["assignments"])
            or set(mapped) != expected
            or len(mapped) != len(rows)
        ):
            raise ValueError(f"Job {key} has missing, duplicate or extra held-out IDs")
        ordered = sorted(expected)
        targets: list[str | float] = [mapped[i]["target"] for i in ordered]
        values: list[str | float] = [mapped[i]["prediction"] for i in ordered]
        if any(
            t
            != (
                float(str(by_id[i]["target"]))
                if task == "regression"
                else by_id[i]["target"]
            )
            for i, t in zip(ordered, targets, strict=True)
        ):
            raise ValueError(
                f"Job {key}: held-out targets differ from the imported dataset"
            )
        if candidates and (
            fingerprint != candidates[0]["split"]["dataset_fingerprint"]
            or task != candidates[0]["task"]
            or ordered != ids
            or targets != truth
        ):
            raise ValueError(
                "Select jobs for the same task, dataset and complete held-out IDs and targets"
            )
        if not candidates:
            ids, truth = ordered, targets
        predictions.append(values)
        candidates.append(
            {
                "job_id": key,
                "name": params.get("name")
                or f"{result['model']} {result['architecture']}",
                "task": task,
                "dataset": result["dataset"],
                "model": result["model"],
                "model_id": result["model_id"],
                "model_revision": result["model_revision"],
                "runtime_revision": result["runtime_revision"],
                "depth": result["depth"],
                "fixed_depth": result["fixed_depth"],
                "architecture": result["architecture"],
                "device": result["device"],
                "artifact_id": result["artifact_id"],
                "parameters": params,
                "split": split,
                "best_epoch": result["best_epoch"],
                "selection_metric": result["selection_metric"],
                "metrics": metrics(task, targets, values),
                "baseline": result.get("baseline"),
            }
        )
    return (
        candidates,
        ids,
        truth,
        predictions,
        snapshots[int(candidates[0]["dataset"]["id"])][1],
    )


def _markdown(summary: dict[str, Any]) -> str:
    n = summary["test_count"]
    task = summary["task"]
    metric = summary["primary_metric"]

    def clean(value: object) -> str:
        return html.escape(str(value)).replace("|", "\\|").replace("\n", " ")

    def number(v: float | None) -> str:
        return "undefined" if v is None else f"{v:.6g}"

    def interval(v: list[float] | None) -> str:
        return "not estimable" if v is None else f"[{number(v[0])}, {number(v[1])}]"

    boot = summary["bootstrap"]
    method = (
        f"Intervals are the 2.5th and 97.5th percentiles of {boot['replicates']:,} paired bootstrap replicates. "
        f"Each replicate resamples the {_units(boot)} with replacement and draws the same units for every candidate (seed {boot['seed']}). "
        "The intervals treat each trained head as fixed: they reflect which records happened to be held out, "
        "not variation from retraining with other seeds or training data."
    )
    sentences = [method] if boot["replicates"] else []
    uncertainty = " ".join(sentences + [c.text for c in _caveats(boot)])
    rows = [
        f"# {clean(summary['name'])}",
        "",
        f"Evaluated {n} / {n} eligible held-out records, paired by ID and target. Excluded: 0. Generated {summary['date']} UTC.",
        "",
        f"Dataset fingerprint: `{summary['dataset_fingerprint']}`. Reference: job {summary['candidates'][0]['job_id']}.",
        "",
        "![Point estimates and paired differences](figure.svg)",
        "",
        f"{metric}: {'higher' if task == 'classification' else 'lower'} is better. Differences are candidate minus reference. {uncertainty}",
        "",
        f"| Job | Candidate | {metric} | 95% interval | Difference | 95% interval | n |",
        "| ---: | --- | ---: | --- | ---: | --- | ---: |",
    ]
    for i, c in enumerate(summary["candidates"]):
        p = c["primary"]
        delta, delta_interval = (
            ("reference", "")
            if i == 0
            else (number(p["difference"]), interval(p["difference_interval"]))
        )
        rows.append(
            f"| {c['job_id']} | {clean(c['name'])} | {number(p['estimate'])} | {interval(p['interval'])} | {delta} | {delta_interval} | {n} |"
        )
    rows += [
        "",
        "| Job | Candidate | Backbone revision | Split / seed | Metric | Value | n |",
        "| ---: | --- | --- | --- | --- | ---: | ---: |",
    ]
    for c in summary["candidates"]:
        for key, value in c["metrics"].items():
            rows.append(
                f"| {c['job_id']} | {clean(c['name'])} | {clean(c['model'])} `{c['model_revision']}` | {clean(c['split']['strategy'])} / {c['split']['seed']} | {clean(key)} | {number(value)} | {n} |"
            )
    rows += [
        "",
        "[Paired predictions](predictions.csv) · [Full metrics, split assignments and run parameters](metrics.json)",
        "",
    ]
    return "\n".join(rows)


def compare_job(params: dict[str, JsonValue], context: JobContext) -> JsonValue:
    request = CompareRequest.model_validate(params)
    if context.project_id is None:
        raise ValueError("Select a project for the report")
    if len(set(request.job_ids)) != len(request.job_ids):
        raise ValueError("Select distinct training jobs")
    context.progress(0.1, "Pairing held-out IDs and targets")
    cs, ids, truth, preds, data = _collect(request.job_ids, context.project_id)
    units = ids
    if request.bootstrap_unit == "group":
        if any(not data[i]["group"] for i in ids):
            raise ValueError(
                "Group bootstrap requires a group label for every held-out record"
            )
        units = [str(data[i]["group"]) for i in ids]
    task = cs[0]["task"]
    count = len(set(units))
    bootstrap: dict[str, Any] = {
        "method": "paired percentile bootstrap",
        "confidence": 0.95,
        "difference": "candidate minus reference",
        "unit": request.bootstrap_unit,
        "units": count,
        "seed": request.bootstrap_seed,
        "replicates": 1000 if count > 1 else 0,
    }
    for c, primary in zip(
        cs,
        _bootstrap(task, truth, preds, units, request.bootstrap_seed, context),
        strict=True,
    ):
        c["primary"] = primary
    summary = {
        "name": request.name,
        "date": datetime.now(UTC).date().isoformat(),
        "task": task,
        "test_count": len(ids),
        "eligible_count": len(ids),
        "project_id": context.project_id,
        "dataset_fingerprint": cs[0]["split"]["dataset_fingerprint"],
        "primary_metric": "accuracy" if task == "classification" else "RMSE",
        "reference_job_id": request.job_ids[0],
        "bootstrap": bootstrap,
        "software": _software(),
        "candidates": cs,
    }
    context.progress(0.8, "Writing the paired predictions, figure and report")
    folder = data_directory() / "artifacts" / str(context.project_id)
    folder.mkdir(parents=True, exist_ok=True)
    dest = Path(tempfile.mkdtemp(prefix="comparison-", dir=folder))
    paths = {k: dest / v[0] for k, v in FILES.items()}
    try:
        with paths["predictions"].open("w", encoding="utf-8", newline="") as stream:
            writer = csv.writer(stream, lineterminator="\n")
            writer.writerow(
                [
                    "id",
                    "target",
                    "bootstrap_unit",
                    *[f"job_{i}" for i in request.job_ids],
                ]
            )
            for i, rid in enumerate(ids):
                writer.writerow([rid, truth[i], units[i], *[p[i] for p in preds]])
        paths["metrics"].write_text(
            json.dumps(summary, indent=2, allow_nan=False) + "\n", encoding="utf-8"
        )
        _figure(paths["figure"], summary)
        paths["report"].write_text(_markdown(summary), encoding="utf-8")
        context.checkpoint()
        exp, keys = workspace.save_experiment(
            context.project_id,
            cs[0]["dataset"]["id"],
            request.name,
            [(path.name, FILES[k][2], path) for k, path in paths.items()],
        )
    except BaseException:
        shutil.rmtree(dest)
        raise
    # Full per-record splits are in the downloadable JSON; keep job history compact.
    candidates = [
        {k: v for k, v in c.items() if k not in {"split", "parameters"}} for c in cs
    ]
    return cast(
        JsonValue,
        {
            **summary,
            "candidates": candidates,
            "experiment_id": exp,
            "artifact_ids": dict(zip(paths, keys, strict=True)),
            "paths": {k: str(p) for k, p in paths.items()},
            # The report's caveats about the intervals, one sentence each; empty when it states none.
            "warnings": [c.text for c in _caveats(bootstrap)],
        },
    )
