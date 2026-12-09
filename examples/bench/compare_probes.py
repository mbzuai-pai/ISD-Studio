"""Download a paired report, then independently reapply the saved heads on its test IDs."""

import argparse
import csv
import json
import math
import urllib.request
from pathlib import Path

from scipy.stats import spearmanr
from sklearn.metrics import (
    accuracy_score,
    f1_score,
    mean_absolute_error,
    r2_score,
    root_mean_squared_error,
)
from yeast_probes import job, request


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("url")
    parser.add_argument("project", type=int)
    parser.add_argument("output", type=Path)
    parser.add_argument("jobs", nargs="+", type=int)
    args = parser.parse_args()
    params = {
        "name": "Held-out probe comparison",
        "job_ids": args.jobs,
        "bootstrap_seed": 42,
    }
    report = job(args.url, args.project, "bench.compare", params)
    repeated = job(args.url, args.project, "bench.compare", params)
    assert repeated["candidates"] == report["candidates"]
    args.output.mkdir(parents=True, exist_ok=True)
    for key, artifact in report["artifact_ids"].items():
        endpoint = f"{args.url}/bench/projects/{args.project}/reports/{artifact}"
        with urllib.request.urlopen(endpoint, timeout=60) as response:
            (args.output / Path(report["paths"][key]).name).write_bytes(response.read())
    saved = json.loads((args.output / "metrics.json").read_text())
    with (args.output / "predictions.csv").open(newline="") as stream:
        paired = list(csv.DictReader(stream))
    assert len(paired) == saved["test_count"] and len({r["id"] for r in paired}) == len(
        paired
    )
    for cand in saved["candidates"]:
        dataset = cand["dataset"]["id"]
        rows = []
        while True:
            page = request(
                args.url,
                f"/workspace/projects/{args.project}/datasets/{dataset}/records?limit=1000&offset={len(rows)}",
            )
            rows.extend(page)
            if len(page) < 1000:
                break
        source = {r["id"]: r for r in rows}
        ids = [r["id"] for r in paired]
        assert set(ids) == {
            i for i, s in cand["split"]["assignments"].items() if s == "test"
        }
        result = job(
            args.url,
            args.project,
            "models.apply_probe",
            {
                "artifact_id": cand["artifact_id"],
                "records": [{"id": i, "sequence": source[i]["sequence"]} for i in ids],
            },
        )
        predicted = {r["id"]: r["prediction"] for r in result["predictions"]}
        assert len(predicted) == len(ids) and set(predicted) == set(ids)
        y = [r["target"] for r in paired]
        exported = [r[f"job_{cand['job_id']}"] for r in paired]
        if saved["task"] == "classification":
            assert exported == [predicted[i] for i in ids]
            ref = {
                "accuracy": accuracy_score(y, exported),
                "macro_f1": f1_score(y, exported, average="macro"),
            }
            delta = 0.0
        else:
            y = list(map(float, y))
            exported = list(map(float, exported))
            delta = max(
                abs(v - predicted[i]) for v, i in zip(exported, ids, strict=True)
            )
            assert delta <= 1e-5
            ref = {
                "mae": mean_absolute_error(y, exported),
                "rmse": root_mean_squared_error(y, exported),
                "r2": r2_score(y, exported) if len(set(y)) > 1 else None,
                "spearman": spearmanr(y, exported).statistic
                if len(set(y)) > 1 and len(set(exported)) > 1
                else None,
            }
        for k, metric in ref.items():
            actual = cand["metrics"][k]
            assert (metric is actual is None) or (
                metric is not None
                and actual is not None
                and math.isclose(actual, metric, abs_tol=1e-12, rel_tol=1e-12)
            )
        print(
            f"Job {cand['job_id']}: {len(ids)} paired IDs, reapplication max delta {delta:.3g}, reference metrics {ref}"
        )
    print(args.output / "report.md")


if __name__ == "__main__":
    main()
