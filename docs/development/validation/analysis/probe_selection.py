"""Lead 3: why regression probes on the Train example vary so much between random splits.

When this analysis was run, Studio selected the regression epoch by validation Spearman
correlation; since the fix for D6 it selects by validation MSE. This script trains Studio's
own probe (``isd_studio/probe_worker.py``, loaded by path in the provider interpreter) on
frozen 10M-Alpha K=12 embeddings of the Train example's synthetic GC panel, on its
predefined split and on random splits, and compares it with a line-for-line
re-implementation of the same loop whose only change is the selection rule. The
re-implementation of the rule Studio reports (``selection_metric``) must reproduce Studio's
selected epoch and predictions exactly before any alternative is reported. Panels of 60,
240 and 960 records come from the same generator.

Its provider-side child computes on one thread only (Studio's ``fit`` and the re-implementation
both call ``torch.set_num_threads(1)`` first), so the multi-threaded first MKL call behind D13
cannot happen there; the embeddings come from Studio's own worker, which is guarded.

    ISD_STUDIO_DATA_DIR=/path/to/data uv run --no-sync python \
        docs/development/validation/analysis/probe_selection.py --output probe_selection.json
"""

import argparse
import json
import math
import os
import random
import statistics
import subprocess
import sys
from importlib import import_module
from pathlib import Path
from typing import Any

PROBE_WORKER = Path(__file__).parents[4] / "src" / "isd_studio" / "probe_worker.py"
CRITERIA = ["spearman", "val_mse", "last_epoch"]
# Studio's ``selection_metric`` for each criterion re-implemented here.
STUDIO_RULE = {"spearman": "spearman", "negative_validation_mse": "val_mse"}


def gc_panel(count: int, seed: int = 2026) -> list[dict[str, str]]:
    """examples/train/make_dataset.py, generalised to other panel sizes."""
    rng = random.Random(seed)
    rows = []
    for i in range(count):
        length = rng.randint(20, 40)
        p = rng.uniform(0.1, 0.9)
        seq = "".join(
            rng.choice("GC") if rng.random() < p else rng.choice("AU")
            for _ in range(length)
        )
        gc = sum(b in "GC" for b in seq) / length
        rows.append({"id": f"syn-{i + 1:02d}", "sequence": seq, "target": f"{gc:.6f}"})
    splits = ["train"] * (count * 2 // 3) + ["validation"] * (count // 6)
    splits += ["test"] * (count - len(splits))
    rng.shuffle(splits)
    for row, split in zip(rows, splits, strict=True):
        row["split"] = split
    return rows


# --- provider side ----------------------------------------------------------------------


def _studio_probe() -> Any:
    import importlib.util

    spec = importlib.util.spec_from_file_location("studio_probe_worker", PROBE_WORKER)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def refit(data: dict[str, Any], criterion: str, studio: Any) -> dict[str, Any]:
    """Studio's fit loop (probe_worker.fit, regression) with a selectable epoch criterion."""
    torch = import_module("torch")
    torch.manual_seed(data["seed"])
    torch.set_num_threads(1)
    values = torch.tensor(data["vectors"], dtype=torch.float32)
    parts = data["partitions"]
    train = [i for i, s in enumerate(parts) if s == "train"]
    val = [i for i, s in enumerate(parts) if s == "validation"]
    test = [i for i, s in enumerate(parts) if s == "test"]
    xmean = values[train].mean(0)
    xscale = values[train].std(0, unbiased=False)
    xscale = torch.where(xscale > 1e-6, xscale, 1)
    x = (values - xmean) / xscale
    targets = [float(t) for t in data["targets"]]
    y = torch.tensor(targets, dtype=torch.float32)
    ymean = float(y[train].mean())
    yscale = float(y[train].std(unbiased=False)) or 1.0
    y = ((y - ymean) / yscale).unsqueeze(1)
    criterion_fn = torch.nn.MSELoss()
    net = studio._network(
        torch, x.shape[1], 1, data["architecture"], data["hidden_size"]
    )
    optimizer = torch.optim.Adam(net.parameters(), lr=data["learning_rate"])
    winner = (float("-inf"), float("-inf"))
    best: dict[str, Any] = {}
    best_epoch = 0
    trace = []
    for epoch in range(1, data["epochs"] + 1):
        net.train()
        optimizer.zero_grad()
        loss = criterion_fn(net(x[train]), y[train])
        loss.backward()
        optimizer.step()
        with torch.no_grad():
            net.eval()
            out = net(x[val])
            val_loss = float(criterion_fn(out, y[val]))
            rho = studio.metrics(
                "regression", [targets[i] for i in val], out.flatten().tolist()
            )["spearman"]
            test_pred = (net(x[test]).flatten() * yscale + ymean).tolist()
            trace.append(
                {
                    "epoch": epoch,
                    "train_loss": float(loss),
                    "val_mse_std": val_loss,
                    "val_spearman": rho,
                    "test_rmse": studio.metrics(
                        "regression", [targets[i] for i in test], test_pred
                    )["rmse"],
                }
            )
            primary = {
                "spearman": rho if rho is not None else -2.0,
                "val_mse": -val_loss,
                "last_epoch": float(epoch),
            }[criterion]
            if (primary, -val_loss) > winner:
                winner = (primary, -val_loss)
                best = {k: v.detach().clone() for k, v in net.state_dict().items()}
                best_epoch = epoch
    net.load_state_dict(best)
    net.eval()
    with torch.no_grad():
        predictions = (net(x[test]).flatten() * yscale + ymean).tolist()
    truth = [targets[i] for i in test]
    return {
        "best_epoch": best_epoch,
        "predictions": predictions,
        "metrics": studio.metrics("regression", truth, predictions),
        "trace": trace,
        "truth": truth,
    }


def calibration(truth: list[float], predictions: list[float]) -> dict[str, float]:
    """Slope of the predictions on the targets (above 1: predictions too spread out).

    Studio's ``calibration_slope`` regresses the other way, targets on predictions.
    """
    mx, my = statistics.mean(truth), statistics.mean(predictions)
    sxx = sum((t - mx) ** 2 for t in truth)
    slope = (
        sum((t - mx) * (p - my) for t, p in zip(truth, predictions, strict=True)) / sxx
    )
    return {"slope": slope, "intercept": my - slope * mx}


def ridge_rmse(data: dict[str, Any], alpha: float = 10.0) -> float:
    """Closed-form ridge on the same standardised features: is the signal there at all?"""
    torch = import_module("torch")
    values = torch.tensor(data["vectors"], dtype=torch.float64)
    parts = data["partitions"]
    train = [i for i, s in enumerate(parts) if s != "test"]
    test = [i for i, s in enumerate(parts) if s == "test"]
    xm, xs = values[train].mean(0), values[train].std(0, unbiased=False).clamp_min(1e-6)
    x = (values - xm) / xs
    y = torch.tensor([float(t) for t in data["targets"]], dtype=torch.float64)
    ym = y[train].mean()
    a = x[train]
    w = torch.linalg.solve(
        a.T @ a + alpha * torch.eye(a.shape[1], dtype=a.dtype), a.T @ (y[train] - ym)
    )
    pred = x[test] @ w + ym
    return float(((pred - y[test]) ** 2).mean().sqrt())


def worker(request: dict[str, Any]) -> list[dict[str, Any]]:
    studio = _studio_probe()
    out = []
    for job in request["jobs"]:
        data = {**request["common"], **job["data"]}
        official = studio.fit(dict(data))
        rows = {}
        for criterion in CRITERIA:
            rows[criterion] = refit(data, criterion, studio)
        rule = rows[STUDIO_RULE[official["selection_metric"]]]
        same = rule["best_epoch"] == official["best_epoch"] and all(
            math.isclose(a, b["prediction"], abs_tol=0)
            for a, b in zip(rule["predictions"], official["predictions"], strict=True)
        )
        truth = rows["spearman"]["truth"]
        out.append(
            {
                "panel": job["panel"],
                "split": job["split"],
                "architecture": data["architecture"],
                "reimplementation_matches_studio": same,
                "studio_best_epoch": official["best_epoch"],
                "baseline_rmse": official["baseline"]["metrics"]["rmse"],
                "ridge_rmse": ridge_rmse(data),
                "criteria": {
                    c: {
                        "best_epoch": r["best_epoch"],
                        **r["metrics"],
                        **calibration(truth, r["predictions"]),
                        "val_spearman_at_best": r["trace"][r["best_epoch"] - 1][
                            "val_spearman"
                        ],
                        "epochs_tied_at_best_spearman": sum(
                            t["val_spearman"]
                            == r["trace"][r["best_epoch"] - 1]["val_spearman"]
                            for t in r["trace"]
                        ),
                    }
                    for c, r in rows.items()
                },
                "best_possible_test_rmse": min(
                    t["test_rmse"] for t in rows["spearman"]["trace"]
                ),
                "trace": rows["spearman"]["trace"] if job.get("keep_trace") else None,
            }
        )
    return out


# --- Studio side ------------------------------------------------------------------------


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--worker", action="store_true")
    parser.add_argument("--panels", nargs="+", type=int, default=[60, 240, 960])
    parser.add_argument("--seeds", nargs="+", type=int, default=[1, 2, 3, 4, 5])
    args = parser.parse_args()
    if args.worker:
        print(json.dumps(worker(json.load(sys.stdin))))
        return
    from isd_studio.bench import split_records
    from isd_studio.providers import models, riboloop
    from isd_studio.workspace import Record

    jobs = []
    for count in args.panels:
        rows = gc_panel(count)
        embedded = models.embed_batch(
            "10M-Alpha",
            [{"id": r["id"], "sequence": r["sequence"]} for r in rows],
            level="sequence",
        )
        vectors = [r["sequence_embedding"] for r in embedded["records"]]
        records = [
            Record(
                id=r["id"],
                sequence=r["sequence"],
                target=r["target"],
                group=None,
                split=r["split"],
            )
            for r in rows
        ]
        splits = [("predefined", split_records(records, strategy="predefined"))]
        for seed in args.seeds:
            splits.append(
                (
                    f"random seed {seed}",
                    split_records(
                        records,
                        strategy="random",
                        seed=seed,
                        train_fraction=2 / 3,
                        validation_fraction=1 / 6,
                    ),
                )
            )
        for name, split in splits:
            for architecture in ("linear", "mlp"):
                jobs.append(
                    {
                        "panel": count,
                        "split": name,
                        "keep_trace": count == 60 and architecture == "linear",
                        "data": {
                            "vectors": vectors,
                            "ids": [r["id"] for r in rows],
                            "targets": [r["target"] for r in rows],
                            "partitions": [split["assignments"][r["id"]] for r in rows],
                            "seed": split["seed"],
                            "architecture": architecture,
                        },
                    }
                )
    env = {**os.environ}
    env.pop("PYTHONPATH", None)
    result = subprocess.run(
        [str(riboloop.python_path(riboloop.data_root())), "-I", __file__, "--worker"],
        input=json.dumps(
            {
                "common": {
                    "task": "regression",
                    "device": "cpu",
                    "epochs": 50,
                    "learning_rate": 0.01,
                    "hidden_size": 32,
                },
                "jobs": jobs,
            }
        ),
        capture_output=True,
        text=True,
        env=env,
        check=True,
    )
    rows_out = json.loads(result.stdout)
    for row in rows_out:
        c = row["criteria"]
        print(
            f"{row['panel']:4d} {row['split']:>14} {row['architecture']:>6} match={row['reimplementation_matches_studio']} "
            f"base={row['baseline_rmse']:.3f} ridge={row['ridge_rmse']:.3f} best={row['best_possible_test_rmse']:.3f} | "
            + " | ".join(
                f"{k}: ep {v['best_epoch']:2d} rmse {v['rmse']:.3f} rho {v['spearman']:.2f} slope {v['slope']:.2f} ties {v['epochs_tied_at_best_spearman']}"
                for k, v in c.items()
            )
        )
    if args.output:
        args.output.write_text(json.dumps(rows_out, indent=1) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
