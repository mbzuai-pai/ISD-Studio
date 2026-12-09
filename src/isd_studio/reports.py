"""Compare completed probe jobs on an identical set of held-out records."""

import csv
import html
import json
import math
import platform
import shutil
import tempfile
import xml.etree.ElementTree as ET
from datetime import UTC, datetime
from decimal import ROUND_FLOOR, ROUND_HALF_UP, Decimal
from importlib import metadata
from pathlib import Path
from typing import Any, Literal, NamedTuple, Self, cast

from pydantic import BaseModel, ConfigDict, Field, model_validator

from isd_studio import comparison_stats as stats
from isd_studio import workspace
from isd_studio.bench import GROUP_RULE, dataset_fingerprint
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
UnitChoice = Literal["split", "record", "group"]
# What the simulation was run on, named in the sentences about measured coverage.
# What the simulation behind the interval statuses covered (comparison_methods.py).
SIMULATED_SHAPES = (
    "5 to 1,501 units of 1 to 418 records, with intra-class correlation 0.05 to 0.9: units "
    "of equal size, of 1 to 7 records, of log-normal sizes, one unit of 100 records among "
    "small ones, or a few units of 10 to 100 records among single records"
)
ENVELOPE = {
    "regression": f"Gaussian and t5 errors, per record and per unit; {SIMULATED_SHAPES}",
    "classification": (
        "accuracies from 0.5 to 0.99, with the intra-class correlation on the latent "
        f"scale; {SIMULATED_SHAPES}"
    ),
}


class CompareRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    job_ids: list[int] = Field(min_length=2)
    name: str = Field(default="Held-out comparison", min_length=1)
    # The analysis unit. "split" (the default) follows the units the heads' split kept
    # together, or records when it kept none; "record" treats every held-out record as
    # independent; "group" uses the imported group labels.
    unit: UnitChoice | None = None
    # Seeds the random sign patterns of the test when it is not exact.
    seed: int | None = None
    # Names used before the analysis unit followed the split, still accepted:
    # bootstrap_unit is an explicit unit choice, bootstrap_seed the seed.
    bootstrap_unit: Literal["record", "group"] | None = None
    bootstrap_seed: int | None = None

    @model_validator(mode="after")
    def _one_value_each(self) -> Self:
        if (
            None not in (self.unit, self.bootstrap_unit)
            and self.unit != self.bootstrap_unit
        ):
            raise ValueError("unit and bootstrap_unit disagree; send unit only")
        if (
            None not in (self.seed, self.bootstrap_seed)
            and self.seed != self.bootstrap_seed
        ):
            raise ValueError("seed and bootstrap_seed disagree; send seed only")
        return self

    @property
    def analysis_unit(self) -> UnitChoice:
        return self.unit or self.bootstrap_unit or "split"

    @property
    def random_seed(self) -> int:
        for seed in (self.seed, self.bootstrap_seed):
            if seed is not None:
                return seed
        return 42


class AnalysisUnit(NamedTuple):
    kind: Literal["record", "group"]
    labels: list[str]  # the unit of every held-out record, in ID order
    rule: str | None
    source: Literal["split", "requested", "fallback"]
    warnings: list[str]


def _software() -> dict[str, str | None]:
    try:
        version: str | None = metadata.version("isd-studio")
    except metadata.PackageNotFoundError:
        version = None
    return {"isd_studio": version, "python": platform.python_version()}


def _rule(units: dict[str, Any]) -> str:
    """A split's grouping rule with its threshold, for example "... >= 0.8"."""
    threshold = units.get("threshold")
    rule = str(units["rule"])
    return rule if threshold is None else f"{rule} ≥ {float(threshold)!r}"


def _jobs(candidates: list[dict[str, Any]]) -> str:
    keys = [str(c["job_id"]) for c in candidates]
    if len(keys) == 1:
        return f"job {keys[0]}"
    return "jobs " + ", ".join(keys[:-1]) + f" and {keys[-1]}"


def _partition(labels: list[str]) -> set[frozenset[int]]:
    blocks: dict[str, set[int]] = {}
    for i, label in enumerate(labels):
        blocks.setdefault(label, set()).add(i)
    return {frozenset(b) for b in blocks.values()}


def _analysis_unit(
    choice: UnitChoice,
    candidates: list[dict[str, Any]],
    ids: list[str],
    data: dict[str, workspace.Record],
) -> AnalysisUnit:
    """The unit uncertainty is computed over; see bench-probes.md, "Compare completed heads"."""
    known = [
        c
        for c in candidates
        if set(ids) <= set(c["split"].get("units", {}).get("record_unit", {}))
    ]
    missing = [
        c
        for c in candidates
        if c["split"]["strategy"] in {"group", "similarity"} and c not in known
    ]
    # Two held-out records share a unit when any split that recorded units kept them together.
    parent = list(range(len(ids)))

    def root(i: int) -> int:
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    for c in known:
        first: dict[int, int] = {}
        for i, record in enumerate(ids):
            unit = c["split"]["units"]["record_unit"][record]
            if unit in first:
                parent[root(i)] = root(first[unit])
            else:
                first[unit] = i
    split_labels: list[str] = []
    if known:
        numbers = known[0]["split"]["units"]["record_unit"]
        smallest: dict[int, int] = {}
        for i, record in enumerate(ids):
            r = root(i)
            smallest[r] = min(smallest.get(r, numbers[record]), numbers[record])
        split_labels = [str(smallest[root(i)]) for i in range(len(ids))]
    split_count = len(set(split_labels))
    split_rule = " and ".join(sorted({_rule(c["split"]["units"]) for c in known}))
    strategies = " or ".join(sorted({c["split"]["strategy"] for c in missing}))
    unknown = (
        f"{_jobs(missing).capitalize()} used a {strategies} split saved without the unit of "
        "each record"
        if missing
        else ""
    )
    consequence = (
        "when held-out records are related, the intervals are too narrow and the test finds "
        "differences too often"
    )
    records = list(ids)
    if choice == "split":
        if known:
            notes = (
                [
                    f"{unknown}; only the units recorded by the other jobs' splits are used."
                ]
                if missing
                else []
            )
            return AnalysisUnit("group", split_labels, split_rule, "split", notes)
        if missing:
            return AnalysisUnit(
                "record",
                records,
                None,
                "fallback",
                [
                    (
                        f"{unknown}, so the held-out records are analysed as independent "
                        f"units: {consequence}."
                    )
                ],
            )
        imported = [data[i]["group"] for i in ids]
        counts = {g: imported.count(g) for g in set(imported) if g}
        shared = sum(1 for g in imported if g and counts[g] > 1)
        notes = (
            [
                (
                    f"{shared} of the {len(ids)} held-out records share an imported group "
                    "label with another held-out record, but the split kept no groups "
                    'together, so records are analysed as independent units. Request unit "group" '
                    "to treat each imported group as one unit."
                )
            ]
            if shared
            else []
        )
        return AnalysisUnit("record", records, None, "split", notes)
    if choice == "record":
        notes = []
        if known and split_count < len(ids):
            notes.append(
                "The held-out records are analysed as independent units, as requested, "
                f"although the split kept them in {split_count} groups ({split_rule}): "
                f"{consequence}."
            )
        elif missing:
            notes.append(
                "The held-out records are analysed as independent units, as requested, "
                f"although {_jobs(missing)} used a {strategies} split, which keeps related "
                f"records together: {consequence}."
            )
        return AnalysisUnit("record", records, None, "requested", notes)
    if any(not data[i]["group"] for i in ids):
        raise ValueError(
            "Group analysis requires a group label for every held-out record"
        )
    labels = [str(data[i]["group"]) for i in ids]
    notes = []
    if known and _partition(labels) != _partition(split_labels):
        notes.append(
            "Units follow the imported group labels, as requested, not the "
            f"{split_count} units the split kept together ({split_rule})."
        )
    return AnalysisUnit("group", labels, GROUP_RULE, "requested", notes)


def _analyse(
    task: str,
    truth: list[str | float],
    predictions: list[list[str | float]],
    unit: AnalysisUnit,
    seed: int,
    context: JobContext,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Each head's score, its paired difference from the first head, and their uncertainty."""
    kind = cast(stats.Task, task)
    units = stats.Units.of(unit.labels)
    values = [
        [
            float(y == p) if task == "classification" else (float(y) - float(p)) ** 2
            for y, p in zip(truth, row, strict=True)
        ]
        for row in predictions
    ]

    def score(v: list[float]) -> float:
        mean = math.fsum(v) / len(v)
        return mean if task == "classification" else math.sqrt(mean)

    reported = {q: stats.evidence(kind, q, units) for q in ("estimate", "difference")}
    shown = {q: e.status != "withheld" for q, e in reported.items()}
    # Regression: the data check on the largest unit's share (see comparison_stats).
    thresholds = (
        {q: stats.tail_threshold(q, units) for q in ("estimate", "difference")}
        if task == "regression"
        else {}
    )

    def flagged(quantity: stats.Quantity, share: float) -> bool:
        threshold = thresholds.get(quantity)
        return threshold is not None and share > threshold

    reference = values[0]
    primaries = []
    for j, v in enumerate(values):
        context.checkpoint()
        sums = units.sums(v)
        primary: dict[str, Any] = {
            "estimate": score(v),
            "interval": None,
            "difference": score(v) - score(reference),
            "difference_interval": None,
            "p_value": None,
            "p_value_exact": None,
            "smallest_p": None,
            "differing_units": None,
            "squared_error_share": None,
            "difference_share": None,
            "interval_withheld_because": None,
        }
        if task == "regression":
            primary["squared_error_share"] = stats.largest_contribution(sums)
        withhold = stats.CHECK_WITHHOLDS and flagged(
            "estimate", primary["squared_error_share"] or 0.0
        )
        if shown["estimate"] and not withhold:
            estimate = (
                stats.accuracy_interval(v, units)
                if task == "classification"
                else stats.rmse_interval(v, units)
            )
            primary["interval"] = list(estimate) if estimate else None
            if estimate is None:
                # The jackknife on log MSE needs error left after removing any one unit.
                primary["interval_withheld_because"] = (
                    "no squared error"
                    if math.fsum(sums) == 0
                    else "squared error in one unit"
                )
        if j:
            differences = [
                c - r for r, c in zip(units.sums(reference), sums, strict=True)
            ]
            if task == "regression":
                primary["difference_share"] = stats.largest_contribution(differences)
            withhold = stats.CHECK_WITHHOLDS and flagged(
                "difference", primary["difference_share"] or 0.0
            )
            if shown["difference"] and not withhold:
                primary["difference_interval"] = list(
                    stats.accuracy_difference_interval(reference, v, units)
                    if task == "classification"
                    else stats.rmse_difference_interval(reference, v, units)
                )
            test = stats.sign_flip_test(
                differences, seed, checkpoint=context.checkpoint
            )
            primary |= {
                "p_value": test.p_value,
                "p_value_exact": test.exact,
                "smallest_p": test.smallest_p,
                "differing_units": test.nonzero_units,
            }
        primaries.append(primary)

    def block(quantity: stats.Quantity) -> dict[str, Any]:
        e = reported[quantity]
        reason = None
        if units.count > 1 and units.largest_share > stats.DOMINANT_SHARE:
            reason = "dominant unit"
        elif e.coverage is None:
            reason = "few effective units"
        elif e.status == "withheld":
            reason = "low simulated coverage"
        return {
            "method": stats.METHODS[(kind, quantity)][0 if units.singletons else 1],
            "status": e.status,
            "level": e.level,
            "conservative": e.conservative,
            "withheld_because": reason,
            "simulated_effective_units": e.simulated_units,
            "simulated_coverage": list(e.coverage) if e.coverage else None,
        }

    measure = "correct records" if task == "classification" else "squared errors"
    uncertainty = {
        "unit": unit.kind,
        "unit_rule": unit.rule,
        "unit_source": unit.source,
        "units": units.count,
        "records": len(truth),
        "effective_units": units.effective,
        "largest_share": units.largest_share,
        "degrees_of_freedom": stats.degrees_of_freedom(units),
        "seed": seed,
        "nominal_level": stats.LEVEL,
        "tail_check": (
            {
                "statistic": "largest unit's share of the squared error, and of the "
                "absolute unit-level difference",
                "estimate_threshold": thresholds["estimate"],
                "difference_threshold": thresholds["difference"],
                "withholds": stats.CHECK_WITHHOLDS,
            }
            if task == "regression"
            else None
        ),
        "estimate": block("estimate"),
        "difference": {
            "definition": "candidate minus reference",
            **block("difference"),
            "test": {
                "method": stats.TEST,
                "statistic": f"sum over units of candidate minus reference {measure}",
                "alternative": "two-sided",
                "null_hypothesis": "the two heads are exchangeable within each unit",
                "exact_up_to_units": stats.EXACT_LIMIT,
                "replicates": stats.REPLICATES,
            },
        },
    }
    return primaries, uncertainty


def _percent(value: float, sign: str = "%", floor: bool = False) -> str:
    """A share as a percentage with one decimal: half up, or down for the lower end of a
    coverage range, so that a measured coverage is never shown higher than it was."""
    rounding = ROUND_FLOOR if floor else ROUND_HALF_UP
    rounded = (Decimal(repr(value)) * 100).quantize(Decimal("0.1"), rounding)
    return f"{rounded}{sign}"


TEST_STILL = "the paired sign-flip test still applies to the differences"


def _tail_warnings(summary: dict[str, Any]) -> list[str]:
    """Regression data check: a unit that dominates the squared error or the difference."""
    u = summary["uncertainty"]
    check = u.get("tail_check")
    if not check:
        return []
    noun = "units" if u["unit"] == "group" else "records"
    out = []
    for quantity, share_key, what, interval in (
        ("estimate", "squared_error_share", "its squared error", "its RMSE interval"),
        (
            "difference",
            "difference_share",
            "the absolute difference from the reference",
            "its difference interval",
        ),
    ):
        threshold = check[f"{quantity}_threshold"]
        if threshold is None or u[quantity]["status"] == "withheld":
            continue
        for c in summary["candidates"]:
            share = c["primary"][share_key]
            if share is None or share <= threshold:
                continue
            outcome = (
                f"so {interval} is not reported"
                if check["withholds"]
                else f"so {interval} may cover less than stated"
            )
            out.append(
                f"For job {c['job_id']}, the largest of the {u['units']} {noun} contributes "
                f"{_percent(share)} of {what}, more than the largest unit contributed in 99% "
                "of the test sets of each simulated condition whose squared errors have "
                f"finite variance ({_percent(threshold)}): {outcome}; {TEST_STILL}."
            )
    return out


def _effective(value: float) -> str:
    """An effective number of units, truncated to one decimal (4.96 is shown as 4.9)."""
    return f"{math.floor(value * 10) / 10:g}"


def _interval_sentence(
    summary: dict[str, Any], quantity: stats.Quantity
) -> tuple[str, bool] | None:
    """The sentence about one kind of interval and whether it is a warning, or None when a
    sentence about all intervals covers it."""
    u = summary["uncertainty"]
    b = u[quantity]
    if b["withheld_because"] in {"dominant unit", "few effective units"}:
        return None
    metric = summary["primary_metric"]
    name = (
        f"{metric[0].upper()}{metric[1:]} intervals for each head"
        if quantity == "estimate"
        else "Intervals for the differences"
    )
    low, high = b["simulated_coverage"]
    band = f"test sets with {b['simulated_effective_units']} or more effective units"
    if b["status"] == "withheld":
        return (
            (
                f"{name} are not reported: in that simulation, the {b['method']} contained the "
                f"true value in as few as {_percent(low, floor=True)} of {band}; {TEST_STILL}."
            ),
            True,
        )
    span = f"{_percent(low, '', floor=True)}–{_percent(high)} of {band}"
    if b["status"] == "approximate":
        return (
            (
                f"{name} are approximate: in that simulation, the {b['method']} contained the "
                f"true value in {span}, so no confidence level is claimed."
            ),
            True,
        )
    if b["conservative"]:
        return (
            (
                f"{name} are computed at {b['level']:.0%} with the {b['method']} and are "
                "conservative, wider than a 95% interval needs to be: in that simulation "
                f"they contained the true value in {span}."
            ),
            False,
        )
    return (
        (
            f"{name} are computed at {b['level']:.0%} with the {b['method']}; in that "
            f"simulation they contained the true value in {span}."
        ),
        False,
    )


def _interval_sentences(summary: dict[str, Any], warning: bool) -> list[str]:
    out = []
    for quantity in ("estimate", "difference"):
        sentence = _interval_sentence(summary, quantity)
        if sentence is not None and sentence[1] == warning:
            out.append(sentence[0])
    return out


def _descriptions(summary: dict[str, Any]) -> list[str]:
    """How the uncertainty was computed: the sentences of report.md that are not warnings."""
    u = summary["uncertainty"]
    records = u["records"]
    worth = (
        f", worth {_effective(u['effective_units'])} equal units (Kish's effective number)"
        if u["unit"] == "group"
        else ""
    )
    if u["unit"] == "group" and u["unit_source"] == "split":
        unit = (
            f"The analysis unit is the group the split kept together ({u['unit_rule']}): "
            f"{u['units']} units, {records} held-out records{worth}."
        )
    elif u["unit"] == "group":
        unit = (
            "The analysis unit is the imported group label, as requested: "
            f"{u['units']} units, {records} held-out records{worth}."
        )
    else:
        why = {
            "split": "the split kept no groups together, so",
            "requested": "as requested,",
            "fallback": "",
        }[u["unit_source"]]
        unit = (
            f"The analysis unit is the record: {why} the {records} held-out records are "
            "treated as independent."
        ).replace(":  ", ": ")
    sentences = [
        unit,
        (
            "Each trained head is treated as fixed: the intervals and tests reflect which "
            "records happened to be held out, not variation from retraining with other "
            "seeds or training data."
        ),
    ]
    tested = [c["primary"] for c in summary["candidates"][1:]]
    if tested:
        measure = (
            "correct records"
            if summary["task"] == "classification"
            else "squared error"
        )
        weight = (
            " (a unit with more records weighs more)" if u["unit"] == "group" else ""
        )
        test = u["difference"]["test"]
        exact = all(p["p_value_exact"] for p in tested)
        how = (
            "Its p-values count every sign pattern of the units that differ (exact)."
            if exact
            else (
                f"Its p-values are exact up to {test['exact_up_to_units']} units that differ, "
                f"and otherwise estimated from {test['replicates']:,} random sign patterns "
                f"(seed {u['seed']}) as (1 + b) / {test['replicates'] + 1:,}, where b "
                "patterns are at least as extreme as observed."
            )
        )
        sentences.append(
            "Each difference is tested with a two-sided paired sign-flip test of the summed "
            f"per-unit difference in {measure}{weight}: under the null hypothesis that the "
            "two heads are exchangeable within each unit, each unit's difference is equally "
            f"likely to be positive or negative. {how} The test relies only on that "
            "exchangeability, not on how heavy the tails of the errors are."
        )
    sentences.append(
        "Intervals are reported, and labelled with a confidence level, only as far as a "
        "simulation of Studio's own methods supports, by the effective number of units: "
        f"{ENVELOPE[summary['task']]}. Outside these conditions their coverage is unknown."
    )
    if summary["task"] == "regression":
        sentences.append(
            "The RMSE intervals assume that no small set of records or units dominates the "
            "squared error, as when squared errors have finite variance; with heavier tails "
            "they cover less, and no interval for a mean can guarantee its coverage without "
            "such an assumption (Bahadur and Savage, 1956)."
        )
    return sentences + _interval_sentences(summary, warning=False)


def _warnings(summary: dict[str, Any], unit_notes: list[str]) -> list[str]:
    """The caveats report.md states, figure.svg labels and the job result lists."""
    u = summary["uncertainty"]
    notes = list(unit_notes)
    reasons = {u[q]["withheld_because"] for q in ("estimate", "difference")}
    if "dominant unit" in reasons:
        largest = round(u["largest_share"] * u["records"])
        notes.append(
            f"One unit holds {largest} of the {u['records']} held-out records "
            f"({_percent(u['largest_share'])}), so the comparison rests mostly on that unit "
            f"and no interval is reported; {TEST_STILL}."
        )
    elif "few effective units" in reasons:
        smallest = min(stats.SIMULATED_UNITS)
        if u["unit"] == "group":
            shape = (
                f"the {u['units']} units are worth {_effective(u['effective_units'])} equal "
                f"units (Kish's effective number), fewer than the {smallest} that were "
                "simulated"
            )
        else:
            n = u["records"]
            shape = (
                f"{n} record{'s are' if n != 1 else ' is'} fewer than the {smallest} that "
                "were simulated"
            )
        notes.append(f"No interval is reported: {shape}; {TEST_STILL}.")
    notes += _interval_sentences(summary, warning=True)
    for c in summary["candidates"]:
        reason = c["primary"].get("interval_withheld_because")
        if reason == "no squared error":
            notes.append(
                f"Job {c['job_id']} predicts every held-out record exactly, so its RMSE "
                "interval cannot be computed."
            )
        elif reason == "squared error in one unit":
            notes.append(
                f"For job {c['job_id']}, one unit holds all of the squared error, so its "
                "RMSE interval cannot be computed: without that unit no error is left."
            )
    notes += _tail_warnings(summary)
    tested = summary["candidates"][1:]
    unreachable = [c for c in tested if c["primary"]["smallest_p"] > 0.05]
    if unreachable:
        notes.append(
            "The sign-flip test cannot give a p-value below 0.05 for "
            + "; ".join(
                f"job {c['job_id']} ({c['primary']['differing_units']} unit"
                f"{'s' if c['primary']['differing_units'] != 1 else ''} differ, smallest "
                f"possible p {c['primary']['smallest_p']:.3g})"
                for c in unreachable
            )
            + "."
        )
    if len(tested) > 1:
        notes.append(
            f"The {len(tested)} p-values and difference intervals are not adjusted for "
            f"comparing {len(tested)} candidates with one reference."
        )
    return notes


def _labels(summary: dict[str, Any]) -> list[str]:
    """Short forms for figure.svg."""
    u = summary["uncertainty"]
    labels = [f"{u['units']} {u['unit']} unit{'s' if u['units'] != 1 else ''}"]
    if u["unit"] == "group":
        labels[0] += f" ({_effective(u['effective_units'])} effective)"
    if u["unit_source"] != "split":
        labels[0] += f" ({u['unit_source']})"
    names = {"estimate": "head", "difference": "difference"}
    for quantity in ("estimate", "difference"):
        b = u[quantity]
        if b["status"] == "labelled":
            labels.append(f"{b['level']:.0%} {names[quantity]} intervals")
        elif b["status"] == "approximate":
            labels.append(f"approximate {names[quantity]} intervals")
        else:
            labels.append(f"no {names[quantity]} intervals")
    if len(summary["candidates"]) > 1:
        labels.append("p: paired sign-flip test")
    if summary["warnings"]:
        labels.append("see warnings in report.md")
    return labels


def _figure(path: Path, summary: dict[str, Any]) -> None:
    candidates = summary["candidates"]
    height = 191 + 48 * len(candidates)
    width = 960
    svg = ET.Element(
        "svg",
        {
            "xmlns": "http://www.w3.org/2000/svg",
            "viewBox": f"0 0 {width} {height}",
            "width": str(width),
            "height": str(height),
            "role": "img",
            "aria-labelledby": "title desc",
        },
    )
    ET.SubElement(
        svg, "title", id="title"
    ).text = f"Paired held-out comparison of {summary['primary_metric']}"
    ET.SubElement(svg, "desc", id="desc").text = (
        f"Point estimates and paired differences for {summary['test_count']} held-out records. "
        "Exact scores, intervals and p-values are in metrics.json; how they were computed, and "
        "their caveats, are in report.md."
    )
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

    u = summary["uncertainty"]
    units, *uncertainty = _labels(summary)
    label(18, 25, f"Paired held-out {summary['primary_metric']}", 19)
    n = summary["test_count"]
    label(18, 48, f"n = {n} / {n} · 0 excluded · {units}", 12)
    label(18, 67, " · ".join(uncertainty), 12)
    label(
        18,
        86,
        f"{summary['date']} UTC · dataset fingerprint {summary['dataset_fingerprint'][7:19]} · seed {u['seed']}",
        12,
    )
    label(200, 116, "Point estimate", 14)
    label(560, 116, "Difference from reference", 14)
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
            line(x, 126, x, bottom, "#dad4d7")
            label(x - 10, bottom + 19, f"{minv + (maxv - minv) * j / 2:.3g}", 12)
    for i, c in enumerate(candidates):
        y = 145 + 48 * i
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
            text = f"{est[key]:.4g}"
            if key == "difference" and est.get("p_value") is not None:
                text += f" · p = {est['p_value']:.3g}"
            label(end + 8, y + 4, text, 12)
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


def _split_text(split: dict[str, Any]) -> str:
    """The split's rule and threshold where it recorded its units, else its stored protocol."""
    strategy = split["strategy"]
    units = split.get("units")
    if units:
        return f"{strategy}: {_rule(units)}, seed {split['seed']}"
    if strategy == "predefined":
        return f"predefined: {split['protocol']}"
    return f"{strategy}, seed {split['seed']}: {split['protocol']}"


def _markdown(summary: dict[str, Any]) -> str:
    n = summary["test_count"]
    task = summary["task"]
    metric = summary["primary_metric"]
    u = summary["uncertainty"]

    def clean(value: object) -> str:
        return html.escape(str(value)).replace("|", "\\|").replace("\n", " ")

    def number(v: float | None) -> str:
        return "undefined" if v is None else f"{v:.6g}"

    def header(quantity: str) -> str:
        b = u[quantity]
        if b["status"] == "labelled":
            return f"{b['level']:.0%} interval"
        return "Approximate interval" if b["status"] == "approximate" else "Interval"

    def interval(quantity: str, v: list[float] | None) -> str:
        if v is not None:
            return f"[{number(v[0])}, {number(v[1])}]"
        return (
            "not reported" if u[quantity]["status"] == "withheld" else "not estimable"
        )

    uncertainty = " ".join(_descriptions(summary) + summary["warnings"])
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
        f"| Job | Candidate | {metric} | {header('estimate')} | Difference | {header('difference')} | p (sign-flip) | n |",
        "| ---: | --- | ---: | --- | ---: | --- | ---: | ---: |",
    ]
    for i, c in enumerate(summary["candidates"]):
        p = c["primary"]
        delta, delta_interval, p_value = (
            ("reference", "", "")
            if i == 0
            else (
                number(p["difference"]),
                interval("difference", p["difference_interval"]),
                f"{p['p_value']:.3g}",
            )
        )
        rows.append(
            f"| {c['job_id']} | {clean(c['name'])} | {number(p['estimate'])} | {interval('estimate', p['interval'])} | {delta} | {delta_interval} | {p_value} | {n} |"
        )
    rows += [
        "",
        "| Job | Candidate | Backbone revision | Split | Metric | Value | n |",
        "| ---: | --- | --- | --- | --- | ---: | ---: |",
    ]
    for c in summary["candidates"]:
        for key, value in c["metrics"].items():
            rows.append(
                f"| {c['job_id']} | {clean(c['name'])} | {clean(c['model'])} `{c['model_revision']}` | {clean(_split_text(c['split']))} | {clean(key)} | {number(value)} | {n} |"
            )
    rows += [
        "",
        "[Paired predictions](predictions.csv) · [Full metrics, split assignments and run parameters](metrics.json)",
        "",
    ]
    return "\n".join(rows)


def _summary(
    request: CompareRequest,
    project: int,
    candidates: list[dict[str, Any]],
    ids: list[str],
    truth: list[str | float],
    predictions: list[list[str | float]],
    unit: AnalysisUnit,
    context: JobContext,
) -> dict[str, Any]:
    """Everything metrics.json records, including the warnings."""
    task = candidates[0]["task"]
    primaries, uncertainty = _analyse(
        task, truth, predictions, unit, request.random_seed, context
    )
    for c, primary in zip(candidates, primaries, strict=True):
        c["primary"] = primary
    summary = {
        "name": request.name,
        "date": datetime.now(UTC).date().isoformat(),
        "task": task,
        "test_count": len(ids),
        "eligible_count": len(ids),
        "project_id": project,
        "dataset_fingerprint": candidates[0]["split"]["dataset_fingerprint"],
        "primary_metric": "accuracy" if task == "classification" else "RMSE",
        "reference_job_id": request.job_ids[0],
        "uncertainty": uncertainty,
        "software": _software(),
        "candidates": candidates,
    }
    summary["warnings"] = _warnings(summary, unit.warnings)
    return summary


def _write(
    folder: Path,
    summary: dict[str, Any],
    ids: list[str],
    truth: list[str | float],
    predictions: list[list[str | float]],
    unit: AnalysisUnit,
) -> dict[str, Path]:
    """Write the four report files into folder."""
    paths = {k: folder / v[0] for k, v in FILES.items()}
    with paths["predictions"].open("w", encoding="utf-8", newline="") as stream:
        writer = csv.writer(stream, lineterminator="\n")
        writer.writerow(
            [
                "id",
                "target",
                "unit",
                *[f"job_{c['job_id']}" for c in summary["candidates"]],
            ]
        )
        for i, rid in enumerate(ids):
            writer.writerow(
                [rid, truth[i], unit.labels[i], *[p[i] for p in predictions]]
            )
    paths["metrics"].write_text(
        json.dumps(summary, indent=2, allow_nan=False) + "\n", encoding="utf-8"
    )
    _figure(paths["figure"], summary)
    paths["report"].write_text(_markdown(summary), encoding="utf-8")
    return paths


def compare_job(params: dict[str, JsonValue], context: JobContext) -> JsonValue:
    request = CompareRequest.model_validate(params)
    if context.project_id is None:
        raise ValueError("Select a project for the report")
    if len(set(request.job_ids)) != len(request.job_ids):
        raise ValueError("Select distinct training jobs")
    context.progress(0.1, "Pairing held-out IDs and targets")
    cs, ids, truth, preds, data = _collect(request.job_ids, context.project_id)
    unit = _analysis_unit(request.analysis_unit, cs, ids, data)
    context.progress(0.3, "Testing paired differences")
    summary = _summary(
        request, context.project_id, cs, ids, truth, preds, unit, context
    )
    context.progress(0.8, "Writing the paired predictions, figure and report")
    folder = data_directory() / "artifacts" / str(context.project_id)
    folder.mkdir(parents=True, exist_ok=True)
    dest = Path(tempfile.mkdtemp(prefix="comparison-", dir=folder))
    try:
        paths = _write(dest, summary, ids, truth, preds, unit)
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
        },
    )
