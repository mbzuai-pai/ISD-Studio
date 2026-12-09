"""Run the four frozen-probe workflows against a running local Studio instance.

Supply its loopback base URL and GenBank records NC_001135.5 / NC_001138.5.
"""

import csv
import io
import json
import sys
import time
import urllib.request
from collections import Counter
from itertools import combinations
from pathlib import Path
from typing import Any


def examples(files: list[Path]) -> list[dict[str, str]]:
    from Bio import SeqIO

    rows = []
    seen = set()
    genomes = [SeqIO.read(file, "genbank") for file in files]
    for genome in sorted(genomes, key=lambda record: record.id):
        for feature in genome.features:
            if feature.type not in {"tRNA", "ncRNA"}:
                continue
            sequence = str(feature.extract(genome.seq)).upper().replace("T", "U")
            if (
                not 1 <= len(sequence) <= 1022
                or set(sequence) - set("ACGU")
                or sequence in seen
            ):
                continue
            seen.add(sequence)
            locus = feature.qualifiers["locus_tag"][0]
            rows.append(
                {
                    "id": f"{genome.id}/{locus}",
                    "sequence": sequence,
                    "group": feature.qualifiers["product"][0]
                    if feature.type == "tRNA"
                    else feature.qualifiers["ncRNA_class"][0],
                    "class": "tRNA" if feature.type == "tRNA" else "other_ncRNA",
                    "gc": str(
                        (sequence.count("C") + sequence.count("G")) / len(sequence)
                    ),
                }
            )
    # Balance the partitions within each annotation class. Identical sequences occur only once.
    counts: Counter[str] = Counter()
    for row in sorted(rows, key=lambda r: r["id"]):
        k = counts[row["class"]] % 5
        row["split"] = "test" if k == 0 else "validation" if k == 1 else "train"
        counts[row["class"]] += 1
    return rows


def request(base: str, endpoint: str, body: dict[str, Any] | None = None) -> Any:
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(
        base + endpoint, data=data, headers={"Content-Type": "application/json"}
    )
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with opener.open(req, timeout=90) as response:
        return json.load(response)


def job(
    base: str, project: int, operation: str, parameters: dict[str, Any]
) -> dict[str, Any]:
    record = request(
        base,
        "/jobs",
        {
            "project_id": project,
            "device": "cpu",
            "operation": operation,
            "parameters": parameters,
        },
    )
    while record["status"] in {"queued", "running"}:
        time.sleep(0.4)
        record = request(base, f"/jobs/{record['id']}")
    if record["status"] != "succeeded":
        raise RuntimeError(record.get("error") or record["status"])
    return record["result"]


def aligned_identity(a: str, b: str) -> float:
    """1 - (fewest edits turning the shorter RNA into a stretch of the longer) / its length."""
    if a == b:
        return 1.0

    def edits(pattern: str, text: str) -> int:
        column = list(range(len(pattern) + 1))
        best = column[-1]
        for c in text:
            diagonal, column[0] = column[0], 0
            for i, x in enumerate(pattern, 1):
                cell = min(column[i] + 1, column[i - 1] + 1, diagonal + (x != c))
                diagonal, column[i] = column[i], cell
            best = min(best, column[-1])
        return best

    if len(a) > len(b):
        a, b = b, a
    distance = edits(a, b) if len(a) < len(b) else min(edits(a, b), edits(b, a))
    return 1 - distance / len(a)


def check_splits(
    base: str, project: int, dataset: int, rows: list[dict[str, str]]
) -> None:
    sequences = {r["id"]: r["sequence"] for r in rows}
    similar = [
        (a, b)
        for a, b in combinations(sequences, 2)
        if aligned_identity(sequences[a], sequences[b]) >= 0.8
    ]
    for strategy in ("random", "group", "similarity", "predefined"):
        body = {
            "project_id": project,
            "dataset_id": dataset,
            "seed": 42,
            "strategy": strategy,
        }
        first = request(base, "/bench/splits", body)
        assert first == request(base, "/bench/splits", body)
        assigned = first["assignments"]
        assert set(assigned) == set(sequences) and all(first["counts"].values())
        if strategy == "group":
            for group in {r["group"] for r in rows}:
                assert (
                    len({assigned[r["id"]] for r in rows if r["group"] == group}) == 1
                )
        elif strategy == "similarity":
            assert all(assigned[a] == assigned[b] for a, b in similar)
        elif strategy == "predefined":
            assert all(assigned[r["id"]] == r["split"] for r in rows)
        print(
            strategy,
            first["counts"],
            len(similar),
            "qualifying sequence pairs in dataset",
            file=sys.stderr,
            flush=True,
        )


def run(base: str, files: list[Path]) -> list[dict[str, Any]]:
    rows = examples(files)
    project = request(
        base, "/workspace/projects", {"name": "Yeast RNA frozen probe evaluation"}
    )["id"]
    results = []
    for task, key in [("classification", "class"), ("regression", "gc")]:
        buffer = io.StringIO()
        writer = csv.writer(buffer, lineterminator="\n")
        writer.writerow(["id", "sequence", "target", "group", "split"])
        for row in rows:
            writer.writerow(
                [row["id"], row["sequence"], row[key], row["group"], row["split"]]
            )
        dataset = request(
            base,
            f"/workspace/projects/{project}/datasets",
            {"filename": task + ".csv", "text": buffer.getvalue()},
        )["id"]
        if task == "classification":
            check_splits(base, project, dataset, rows)
        for architecture in ["linear", "mlp"]:
            result = job(
                base,
                project,
                "models.train_probe",
                {
                    "dataset_id": dataset,
                    "model": "10M-Alpha",
                    "depth": 12,
                    "architecture": architecture,
                    "task": task,
                    "epochs": 30,
                    "learning_rate": 0.005,
                    "hidden_size": 16,
                    "split": {
                        "strategy": "similarity",
                        "seed": 47,
                        "train_fraction": 0.58,
                        "validation_fraction": 0.21,
                        "similarity_threshold": 0.8,
                    },
                    "name": task + " " + architecture,
                },
            )
            heldout = [
                {"id": r["id"], "sequence": r["sequence"]}
                for r in rows
                if result["split"]["assignments"][r["id"]] == "test"
            ]
            reopened = job(
                base,
                project,
                "models.apply_probe",
                {"artifact_id": result["artifact_id"], "records": heldout},
            )
            predictions = {r["id"]: r["prediction"] for r in result["predictions"]}
            error = max(
                (
                    float(predictions[r["id"]] != r["prediction"])
                    if task == "classification"
                    else abs(predictions[r["id"]] - r["prediction"])
                )
                for r in reopened["predictions"]
            )
            if error > 1e-5:
                raise RuntimeError(f"Reload mismatch: {error}")
            results.append(
                {
                    "task": task,
                    "architecture": architecture,
                    "project_id": project,
                    "artifact_id": result["artifact_id"],
                    "counts": result["split"]["counts"],
                    "assignments": result["split"]["assignments"],
                    "metrics": result["metrics"],
                    "baseline": result["baseline"],
                    "selection_metric": result["selection_metric"],
                    "best_epoch": result["best_epoch"],
                    "dataset_fingerprint": result["split"]["dataset_fingerprint"],
                    "model_revision": result["model_revision"],
                    "reload_error": error,
                    "predictions": result["predictions"],
                }
            )
            print(json.dumps(results[-1]), file=sys.stderr, flush=True)
    return results


if __name__ == "__main__":
    if len(sys.argv) != 4:
        raise SystemExit(
            "Usage: yeast_probes.py http://127.0.0.1:PORT chromosome-III.gb chromosome-VI.gb"
        )
    print(json.dumps(run(sys.argv[1], [Path(x) for x in sys.argv[2:]]), indent=2))
