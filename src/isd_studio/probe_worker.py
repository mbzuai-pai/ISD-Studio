"""Frozen-feature probe fitting and inference in the optional Torch interpreter."""

import json
import math
import statistics
import sys
from collections import Counter
from importlib import import_module
from itertools import groupby
from typing import Any


def _ranks(values: list[float]) -> list[float]:
    ranks = [0.0] * len(values)
    start = 0
    for _, it in groupby(
        sorted(range(len(values)), key=values.__getitem__), key=values.__getitem__
    ):
        group = list(it)
        rank = start + (len(group) - 1) / 2
        for i in group:
            ranks[i] = rank
        start += len(group)
    return ranks


def metrics(
    task: str, truth: list[str | float], predictions: list[str | float]
) -> dict[str, float | None]:
    if not truth or len(truth) != len(predictions):
        raise ValueError(
            "Metrics need equally sized, nonempty target and prediction lists"
        )
    if task == "classification":
        actual, predicted = Counter(truth), Counter(predictions)
        correct = Counter(t for t, p in zip(truth, predictions, strict=True) if t == p)
        labels = actual.keys() | predicted.keys()
        return {
            "accuracy": sum(correct.values()) / len(truth),
            "macro_f1": statistics.mean(
                2 * correct[k] / (actual[k] + predicted[k]) for k in labels
            ),
        }
    if task != "regression":
        raise ValueError(f"Unknown prediction task: {task}")
    y = [float(t) for t in truth]
    yhat = [float(p) for p in predictions]
    if any(not math.isfinite(x) for x in y + yhat):
        raise ValueError("Regression targets and predictions must be finite")
    errors = [a - b for a, b in zip(y, yhat, strict=True)]
    mse = statistics.mean(e * e for e in errors)
    variance = statistics.pvariance(y)
    spearman = None
    if len(set(y)) > 1 and len(set(yhat)) > 1:
        spearman = statistics.correlation(_ranks(y), _ranks(yhat))
    return {
        "mae": statistics.mean(map(abs, errors)),
        "rmse": math.sqrt(mse),
        "r2": 1 - mse / variance if variance else None,
        "spearman": spearman,
    }


def _network(
    torch: Any, width: int, outputs: int, architecture: str, hidden_size: int
) -> Any:
    if architecture == "linear":
        return torch.nn.Linear(width, outputs)
    if architecture == "mlp":
        return torch.nn.Sequential(
            torch.nn.Linear(width, hidden_size),
            torch.nn.ReLU(),
            torch.nn.Linear(hidden_size, outputs),
        )
    raise ValueError(f"Unknown probe architecture: {architecture}")


def fit(data: dict[str, Any]) -> dict[str, Any]:
    torch = import_module("torch")
    torch.manual_seed(data["seed"])
    torch.set_num_threads(1)
    task = data["task"]
    device = data["device"]
    values = torch.tensor(data["vectors"], dtype=torch.float32, device=device)
    train = [i for i, s in enumerate(data["partitions"]) if s == "train"]
    val = [i for i, s in enumerate(data["partitions"]) if s == "validation"]
    test = [i for i, s in enumerate(data["partitions"]) if s == "test"]
    if not train or not val or not test:
        raise ValueError("Training requires train, validation and test records")
    xmean = values[train].mean(0)
    xscale = values[train].std(0, unbiased=False)
    xscale = torch.where(xscale > 1e-6, xscale, 1)
    x = (values - xmean) / xscale
    targets = data["targets"]
    if task == "classification":
        classes = sorted({targets[i] for i in train})
        if len(classes) < 2 or set(targets) - set(classes):
            raise ValueError(
                "Classification requires at least two training labels and training examples for every evaluated class"
            )
        lookup = {label: i for i, label in enumerate(classes)}
        y = torch.tensor([lookup[t] for t in targets], dtype=torch.long, device=device)
        ymean, yscale = 0.0, 1.0
        criterion = torch.nn.CrossEntropyLoss()
    elif task == "regression":
        classes = []
        y = torch.tensor(
            [float(t) for t in targets], dtype=torch.float32, device=device
        )
        if not torch.isfinite(y).all():
            raise ValueError("All regression targets must be finite numbers")
        ymean = float(y[train].mean())
        yscale = float(y[train].std(unbiased=False)) or 1.0
        y = ((y - ymean) / yscale).unsqueeze(1)
        criterion = torch.nn.MSELoss()
    else:
        raise ValueError(f"Unknown prediction task: {task}")
    net = _network(
        torch,
        x.shape[1],
        len(classes) if classes else 1,
        data["architecture"],
        data["hidden_size"],
    )
    net = net.to(device)
    optimizer = torch.optim.Adam(net.parameters(), lr=data["learning_rate"])
    winner = (float("-inf"), float("-inf"))
    history = []
    best_weights = {}
    best_epoch = 0
    criterion_name = "accuracy" if classes else "spearman"
    if not classes and len({float(targets[i]) for i in val}) < 2:
        criterion_name = "negative_validation_mse"
    for epoch in range(1, data["epochs"] + 1):
        net.train()
        optimizer.zero_grad()
        loss = criterion(net(x[train]), y[train])
        loss.backward()
        optimizer.step()
        with torch.no_grad():
            net.eval()
            out = net(x[val])
            val_loss = float(criterion(out, y[val]))
            if not math.isfinite(val_loss) or not math.isfinite(float(loss.detach())):
                raise ValueError(
                    "Probe loss is nonfinite; use a lower learning rate or check the embeddings/targets"
                )
            if classes:
                primary = float((out.argmax(1) == y[val]).float().mean())
            elif criterion_name == "negative_validation_mse":
                primary = -val_loss
            else:
                rho = metrics(
                    "regression",
                    [float(targets[i]) for i in val],
                    out.flatten().tolist(),
                )["spearman"]
                primary = rho if rho is not None else -2.0
            history.append(
                {
                    "epoch": epoch,
                    "train_loss": float(loss.detach()),
                    "validation_loss": val_loss,
                }
            )
            if (primary, -val_loss) > winner:
                winner = (primary, -val_loss)
                best_weights = {
                    k: v.detach().clone() for k, v in net.state_dict().items()
                }
                best_epoch = epoch
    net.load_state_dict(best_weights)
    config = {
        "task": task,
        "architecture": data["architecture"],
        "classes": classes,
        "input_width": values.shape[1],
        "hidden_size": data["hidden_size"],
        "x_mean": xmean.tolist(),
        "x_scale": xscale.tolist(),
        "y_mean": ymean,
        "y_scale": yscale,
        "weights": {k: v.tolist() for k, v in best_weights.items()},
    }
    predictions = apply(config, [data["vectors"][i] for i in test], device)
    truth = [str(targets[i]) if classes else float(targets[i]) for i in test]
    if classes:
        frequencies = Counter(targets[i] for i in train)
        baseline_value: str | float = max(classes, key=lambda label: frequencies[label])
        baseline_name = "training majority label"
    else:
        baseline_value = ymean
        baseline_name = "training mean target"
    return {
        "head": config,
        "best_epoch": best_epoch,
        "selection_metric": criterion_name,
        "history": history,
        "metrics": metrics(task, truth, predictions),
        "baseline": {
            "predictor": baseline_name,
            "value": baseline_value,
            "metrics": metrics(task, truth, [baseline_value] * len(truth)),
        },
        "predictions": [
            {"id": data["ids"][i], "target": t, "prediction": p}
            for i, t, p in zip(test, truth, predictions, strict=True)
        ],
    }


def apply(
    head: dict[str, Any], vectors: list[list[float]], device: str = "cpu"
) -> list[str | float]:
    torch = import_module("torch")
    classes = head["classes"]
    net = _network(
        torch,
        head["input_width"],
        len(classes) if classes else 1,
        head["architecture"],
        head["hidden_size"],
    )
    net.load_state_dict(
        {k: torch.tensor(v, dtype=torch.float32) for k, v in head["weights"].items()}
    )
    net = net.to(device)
    x = torch.tensor(vectors, dtype=torch.float32, device=device)
    net.eval()
    with torch.inference_mode():
        out = net(
            (x - torch.tensor(head["x_mean"], device=device))
            / torch.tensor(head["x_scale"], device=device)
        )
        if classes:
            return [str(classes[i]) for i in out.argmax(1).tolist()]
        return [
            float(v)
            for v in (out.flatten() * head["y_scale"] + head["y_mean"]).tolist()
        ]


if __name__ == "__main__":
    request = json.load(sys.stdin)
    result = (
        fit(request)
        if sys.argv[1] == "train"
        else apply(request["head"], request["vectors"], request["device"])
    )
    print(json.dumps(result, allow_nan=False))
