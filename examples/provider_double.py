"""A deterministic stand-in for the RiboLoop provider, used to test the examples in CI.

Studio runs every RiboLoop computation in a separately installed Python interpreter
(``providers/riboloop/<runtime revision>/bin/python`` in the Studio data directory).
``install_double(data_dir)`` creates that layout with empty placeholder resource files
and an interpreter script that answers the same worker calls with made-up numbers:

* prediction workers return softmax scores computed from nucleotide composition;
* embedding workers return a fixed random projection of k-mer composition;
* the Atlas worker returns activation, attention and stage tracks of the right shape;
* probe training and reuse run Studio's real ``probe_worker.py`` with this Python,
  which therefore needs PyTorch.

Everything else (the HTTP service, jobs, projects, dataset import, split assignment,
saved heads and exports) is Studio's own code. None of these numbers mean anything
scientifically; the examples skip their model-dependent checks in this mode.
POSIX only: the interpreter placeholder is a shell script.
"""

import json
import math
import random
import runpy
import sys
from pathlib import Path
from typing import Any

# The 13 classes of the released RNA-Scope ncRNA head, in the head's label order.
NCRNA_LABELS = [
    "5S rRNA",
    "C/D-box snoRNA",
    "Riboswitch",
    "H/ACA-box snoRNA",
    "tRNA",
    "microRNA",
    "Leader",
    "5.8S rRNA",
    "Group II intron",
    "Group I intron",
    "Y RNA",
    "Ribozyme",
    "Y RNA-like",
]
WIDTH = {"10M-Alpha": 640, "100M-Alpha": 2048, "33M-Beta": 768, "160M-Beta": 1280}


def install_double(data_dir: Path) -> None:
    """Create a provider layout in a fresh Studio data directory."""
    import os

    os.environ["ISD_STUDIO_DATA_DIR"] = str(data_dir)
    from isd_studio.atlas import library
    from isd_studio.atlas.release import DICTIONARIES
    from isd_studio.providers import resources
    from isd_studio.providers import riboloop as rl

    root = rl.data_root()
    python = rl.python_path(root)
    site = root / rl.RUNTIME_REVISION / "lib/python3.11/site-packages"
    for module in ("riboloop", "torch", "transformers", "safetensors"):
        touch(site / module / "__init__.py")
    python.parent.mkdir(parents=True, exist_ok=True)
    python.write_text(
        f'#!/bin/sh\nexec "{sys.executable}" "{Path(__file__).resolve()}" "$@"\n'
    )
    python.chmod(0o755)
    for model in WIDTH:
        revision = resources.active_revision(root, model)
        for name in rl.MODEL_FILES:
            touch(resources.checkpoint_path(root, model, revision) / name)
    head = "10M-Alpha/function/ncrna_class/seed-44"
    for name in resources.head_files(head, "10M-Alpha"):
        touch(root / rl.HEAD_REVISION / name)
        if name.endswith("config.json"):
            # Studio reads the head card's input precision; the 10M-Alpha card declares none.
            card = {"input": {"model": "RiboLoop-FM-10M-Alpha-Base", "depth": "K = 12"}}
            (root / rl.HEAD_REVISION / name).write_text(json.dumps(card))
    for sae in DICTIONARIES:
        for name in ("config.json", "model.safetensors", "infer_sae.py"):
            touch(library.weights(sae) / name)
        for name in rl.MODEL_FILES:
            touch(library.checkpoint(sae) / name)


def touch(path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.touch()


def composition(sequence: str, k: int) -> list[float]:
    kmers = ["".join(p) for p in _products("ACGU", k)]
    counts = dict.fromkeys(kmers, 0)
    for i in range(len(sequence) - k + 1):
        counts[sequence[i : i + k]] = counts.get(sequence[i : i + k], 0) + 1
    total = max(1, len(sequence) - k + 1)
    return [counts[kmer] / total for kmer in kmers]


def _products(alphabet: str, k: int) -> list[str]:
    return (
        [""]
        if k == 0
        else [a + b for a in alphabet for b in _products(alphabet, k - 1)]
    )


def features(sequence: str) -> list[float]:
    return composition(sequence, 1) + composition(sequence, 2)


def embedding(sequence: str, width: int) -> list[float]:
    rng = random.Random(width)
    f = features(sequence)
    weights = [[rng.gauss(0, 1) for _ in f] for _ in range(width)]
    return [sum(w * x for w, x in zip(row, f)) for row in weights]


def softmax(values: list[float]) -> list[float]:
    top = max(values)
    exps = [math.exp(v - top) for v in values]
    return [e / sum(exps) for e in exps]


def models_worker(operation: str, model: str, request: dict[str, Any]) -> Any:
    rows = []
    for record in request["records"]:
        row: dict[str, Any] = {"id": record["id"], "sequence": record["sequence"]}
        if operation == "embed":
            vector = embedding(record["sequence"], WIDTH[model])
            if request["level"] in ("sequence", "both"):
                row["sequence_embedding"] = vector
            if request["level"] in ("nucleotide", "both"):
                row["nucleotide_embeddings"] = [
                    embedding(base, WIDTH[model]) for base in record["sequence"]
                ]
        elif request["workflow"] == "rna_classification":
            rng = random.Random(13)
            f = features(record["sequence"])
            logits = [sum(rng.gauss(0, 4) * x for x in f) for _ in NCRNA_LABELS]
            scores = sorted(
                zip(NCRNA_LABELS, softmax(logits)), key=lambda p: p[1], reverse=True
            )
            row["output"] = {
                "scores": [{"label": k, "probability": v} for k, v in scores]
            }
        else:
            raise ValueError("The test double only implements rna_classification.")
        rows.append(row)
    return rows


def atlas_worker(request: dict[str, Any]) -> Any:
    sequence = request["sequence"]
    n = len(sequence)
    gc = [1.0 if base in "GC" else 0.0 for base in sequence]
    attention = [softmax([-abs(i - j) / 4 for j in range(n)]) for i in range(n)]
    return {
        "activations": [max(0.0, sum(gc[max(0, i - 2) : i + 3]) - 2) for i in range(n)],
        "attention": attention,
        "stages": [
            {"stage": s, "values": [1 + s / 10 + g for g in gc]}
            for s in sorted(request["stages"])
        ],
        "attention_calls_observed": 1 + request["attention_layer"],
        "backbone_dtype": "test-double",
    }


def main() -> None:
    args = sys.argv[1:]
    if args[:1] == ["-I"]:
        args = args[1:]
    if args[:1] == ["-c"]:
        # The runtime's device check and device discovery snippets.
        script = args[1]
        if "get_device_name" in script:
            print("[]")
        else:
            print(
                json.dumps(
                    {
                        "device": "cpu",
                        "values": [[5.0, 11.0], [11.0, 25.0]],
                        "torch": "test-double",
                    }
                )
            )
        return
    worker = Path(args[0]).name
    if worker == "probe_worker.py":
        sys.argv = [args[0], *args[1:]]
        runpy.run_path(args[0], run_name="__main__")
        return
    request = json.load(sys.stdin)
    if worker == "models_worker.py":
        result = models_worker(args[1], args[2], request)
    elif worker == "worker.py":
        result = atlas_worker(request)
    else:
        raise SystemExit(f"The test double does not implement {worker}.")
    print(json.dumps(result))


if __name__ == "__main__":
    main()
