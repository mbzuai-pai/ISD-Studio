"""The stand-in RiboLoop interpreter of ``examples/provider_double.py``, with probe
fitting stood in for too, so that the Train example runs without PyTorch.

``probe_worker.py`` is the one worker the example double runs for real. Here its two
operations are made up instead: a "head" predicts the training mean, moved a little by
each record's embedding. The metrics, the baseline and the warnings are computed with
Studio's own functions, which need no PyTorch. Nothing these numbers say is meaningful.
"""

import json
import math
import statistics
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]


def fit(data: dict[str, Any]) -> dict[str, Any]:
    from isd_studio.probe_worker import (
        SELECTION,
        baseline_warnings,
        calibration_slope,
        metrics,
    )

    if data["task"] != "regression":
        raise ValueError("The stand-in fits regression probes only.")
    targets = [float(t) for t in data["targets"]]
    part = {
        name: [i for i, p in enumerate(data["partitions"]) if p == name]
        for name in ("train", "validation", "test")
    }
    mean = statistics.fmean(targets[i] for i in part["train"])
    columns = list(zip(*(data["vectors"][i] for i in part["train"]), strict=True))
    width = len(columns)
    head = {
        "task": "regression",
        "architecture": data["architecture"],
        "classes": [],
        "input_width": width,
        "hidden_size": data["hidden_size"],
        "x_mean": [statistics.fmean(column) for column in columns],
        "x_scale": [
            spread if (spread := statistics.pstdev(column)) > 1e-6 else 1.0
            for column in columns
        ],
        "y_mean": mean,
        "y_scale": statistics.pstdev([targets[i] for i in part["train"]]) or 1.0,
        "weights": weights(data["architecture"], width, data["hidden_size"]),
    }
    scores = {}
    for name in ("validation", "test"):
        truth = [targets[i] for i in part[name]]
        predicted = apply(head, [data["vectors"][i] for i in part[name]])
        scores[name] = (
            truth,
            predicted,
            metrics("regression", list(truth), list(predicted)),
            metrics("regression", list(truth), [mean] * len(truth)),
        )
    truth, predicted, test, base = scores["test"]
    return {
        "head": head,
        "best_epoch": data["epochs"],
        "selection_metric": SELECTION["regression"],
        "history": [
            {"epoch": epoch, "train_loss": 1 / epoch, "validation_loss": 1.25 / epoch}
            for epoch in range(1, data["epochs"] + 1)
        ],
        "metrics": test,
        "validation_metrics": scores["validation"][2],
        "calibration_slope": calibration_slope(truth, predicted),
        "baseline": {
            "predictor": "training mean target",
            "value": mean,
            "metrics": base,
            "validation_metrics": scores["validation"][3],
        },
        "warnings": baseline_warnings(
            "regression",
            mean,
            [
                (name, len(part[name]), scores[name][2], scores[name][3])
                for name in ("validation", "test")
            ],
        ),
        "predictions": [
            {"id": data["ids"][i], "target": t, "prediction": p}
            for i, t, p in zip(part["test"], truth, predicted, strict=True)
        ],
    }


def weights(architecture: str, width: int, hidden: int) -> dict[str, Any]:
    """The real network's tensors by name and shape, filled with made-up numbers: only
    the first input has a say, through the last layer's first number. That number differs
    between the two, so that a comparison of them has two sets of predictions to tell
    apart."""
    last = hidden if architecture == "mlp" else width
    say = 0.02 if architecture == "mlp" else 0.01
    out = [[say if i == 0 else 0.0 for i in range(last)]]
    if architecture == "linear":
        return {"weight": out, "bias": [0.0]}
    first = [[1.0 if i == j else 0.0 for j in range(width)] for i in range(hidden)]
    return {
        "0.weight": first,
        "0.bias": [0.0] * hidden,
        "2.weight": out,
        "2.bias": [0.0],
    }


def apply(head: dict[str, Any], vectors: list[list[float]]) -> list[float]:
    linear = head["architecture"] == "linear"
    weight = head["weights"]["weight" if linear else "2.weight"][0][0]
    return [
        head["y_mean"]
        + head["y_scale"]
        * weight
        * math.tanh((vector[0] - head["x_mean"][0]) / head["x_scale"][0])
        for vector in vectors
    ]


def main() -> None:
    args = sys.argv[1:]
    if args[:1] == ["-I"]:
        args = args[1:]
    if args and Path(args[0]).name == "probe_worker.py":
        request = json.load(sys.stdin)
        if args[1] == "train":
            print(json.dumps(fit(request), allow_nan=False))
        else:
            print(json.dumps(apply(request["head"], request["vectors"])))
        return
    sys.path.insert(0, str(ROOT / "examples"))
    import provider_double  # type: ignore[import-not-found]

    provider_double.main()


if __name__ == "__main__":
    main()
