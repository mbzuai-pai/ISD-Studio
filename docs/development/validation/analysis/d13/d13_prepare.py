"""D13: record the exact worker and reference requests behind the rows that moved.

Run with Studio's interpreter from the validated checkout, ISD_STUDIO_DATA_DIR set:

    .venv/bin/python d13_prepare.py --repo CHECKOUT --output requests.json

Studio's requests are captured from Studio's own code (embed_batch and atlas inspect_job)
through a stand-in context whose run_process records the worker's argv and stdin instead of
running it. The reference requests are built as the gate builds them. Nothing is computed.

It measures PyTorch and MKL without Studio's MKL first-call guard on purpose (D13);
do not add the guard here.
"""

import argparse
import importlib.util
import json
from pathlib import Path
from typing import Any


class Captured(Exception):
    pass


class Recorder:
    """A stand-in ExecutionContext/JobContext: records the worker call, runs nothing."""

    def __init__(self, device: str) -> None:
        self.device = device
        self.cancel_requested = False
        self.calls: list[dict[str, Any]] = []

    def progress(self, *_args: Any, **_kwargs: Any) -> None:
        pass

    def run_process(self, argv: list[str], input_text: str = "", **kwargs: Any) -> str:
        self.calls.append({"argv": argv, "stdin": json.loads(input_text)})
        raise Captured


def load(path: Path, name: str) -> Any:
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def capture(call: Any, device: str) -> dict[str, Any]:
    recorder = Recorder(device)
    try:
        call(recorder)
    except Captured:
        pass
    (only,) = recorder.calls
    return only


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    gate = load(args.repo / "packaging/check_scientific_validation.py", "gate")
    from isd_studio.atlas import api, library
    from isd_studio.atlas.release import DICTIONARIES
    from isd_studio.providers import models as studio_models
    from isd_studio.providers import resources, riboloop

    root = riboloop.data_root()
    cases: dict[str, Any] = {}

    # 1. 160M-Beta embeddings at the default (fixed) depth, as area_embeddings asks.
    model = "160M-Beta"
    records = [dict(r) for r in gate.EMBED_RECORDS]
    studio = capture(
        lambda ctx: studio_models.embed_batch(
            model, records, device="cpu", depth=None, level="both", context=ctx
        ),
        "cpu",
    )
    cases["embed-160M-Beta-T5"] = {
        "rows": [
            "embeddings · 160M-Beta K=T5 nucleotide rows (cpu)",
            "embeddings · 160M-Beta K=T5 sequence mean (cpu)",
            "embeddings · 160M-Beta K=T5 pooling consistency (cpu)",
        ],
        "studio": {"kind": "models_worker", **studio},
        "reference": {
            "op": "embed",
            "model": model,
            "checkpoint": str(
                resources.checkpoint_path(root, model, resources.MODELS[model][0])
            ),
            "depth": studio["stdin"]["depth"],
            "records": gate.EMBED_RECORDS,
        },
    }

    # 2. 33M16X-T5 Atlas at 1,022 nt, as area_atlas asks.
    sae = "RiboLoop-SAE-33M16X-T5"
    spec = DICTIONARIES[sae]
    dense = max(
        (
            entry
            for report in (library.root() / "concepts" / sae).glob("*.json")
            for entry in json.loads(report.read_text())["features"][:1]
        ),
        key=lambda entry: entry.get("density", 0.0),
    )["feature"]
    stages = list(range(1, 13)) if "Alpha" in spec.model else list(range(7))
    call, head = spec.calls // 2, spec.heads // 2
    params = {
        "sae": sae,
        "feature": dense,
        "sequence": gate.R1022,
        "stages": stages,
        "attention_layer": call,
        "attention_head": head,
        "structure": None,
    }
    studio = capture(
        lambda ctx: api.inspect_job(dict(params), ctx),
        "cpu",
    )
    cases["atlas-33M16X-T5-1022"] = {
        "rows": [
            f"atlas · {sae} activations · 1,022 nt (cpu)",
            f"atlas · {sae} attention · 1,022 nt (cpu)",
            f"atlas · {sae} stage RMS · 1,022 nt (cpu)",
        ],
        "studio": {"kind": "atlas_worker", **studio},
        "reference": {
            "op": "atlas",
            "sae_dir": str(library.weights(sae)),
            "backbone": str(library.checkpoint(sae)),
            "device": "cpu",
            "dtype": "bfloat16",
            "params": {
                "sequence": gate.R1022,
                "feature": dense,
                "call": call,
                "head": head,
                "stages": stages,
            },
        },
    }

    # 3. 160M16X-Coda published example g7351, as area_published_examples asks.
    items = [
        i
        for i in gate.published_items(["RiboLoop-SAE-160M16X-Coda"])
        if i["key"] == "g7351"
    ]
    (item,) = items
    studio = capture(
        lambda ctx: api.inspect_job(
            {
                "sae": item["sae"],
                "feature": item["feature"],
                "sequence": item["sequence"],
            },
            ctx,
        ),
        "cpu",
    )
    cases["published-160M16X-Coda-g7351"] = {
        "rows": ["evidence · RiboLoop-SAE-160M16X-Coda published example g7351 (cpu)"],
        "studio": {"kind": "atlas_worker", **studio},
        "reference": {
            "op": "published_examples",
            "items": [{**item, "controls": False}],
            "device": "cpu",
        },
        "published": {"peak": item["peak"], "argmax": item["argmax"]},
    }

    # 4. Lead 1, 160M16X-T3: the CPU BF16 and FP32 forwards only (reference only).
    sae = "RiboLoop-SAE-160M16X-T3"
    thresholds: dict[str, float] = {}
    for report in sorted((library.root() / "concepts" / sae).glob("*.json")):
        entry = json.loads(report.read_text())["features"][0]
        if entry.get("pred", {}).get("threshold") is not None:
            thresholds[str(entry["feature"])] = float(entry["pred"]["threshold"])
    # The same examples as area_precision: tRNA, 256 random nt, each concept's test[0].
    pyarrow = __import__("pyarrow.parquet", fromlist=["read_table"])
    fixtures = library.root().parent / "validation-fixtures"
    examples = [("yeast tRNA-Phe", gate.TRNA), ("random 256 nt", gate.R256)]
    for concept in gate.EXAMPLE_CONCEPTS:
        rel = f"{gate.CONCEPTS_DATASET}@{gate.CONCEPTS_REVISION}@data/{concept}/test.parquet"
        rows = pyarrow.read_table(str(gate.fetch_fixture(rel, fixtures))).to_pylist()
        examples.append(
            (f"{concept} test[0] ({len(rows[0]['sequence'])} nt)", rows[0]["sequence"])
        )
    cases["lead1-160M16X-T3-cpu"] = {
        "rows": [
            "lead 1 · RiboLoop-SAE-160M16X-T3: cpu/bfloat16 vs cpu/float32",
            "lead 1 · RiboLoop-SAE-160M16X-T3: cuda/bfloat16 vs cpu/bfloat16 (CPU side only)",
        ],
        "studio": None,
        "reference": [
            {
                "op": "atlas_precision",
                "example": name,
                "sae_dir": str(library.weights(sae)),
                "backbone": str(library.checkpoint(sae)),
                "sequence": sequence,
                "features": sorted({int(k) for k in thresholds}),
                "report_features": 0,
                "thresholds": thresholds,
                "calls": [0],
                "head": 0,
                "stages": [],
                "configs": [["cpu", "bfloat16"], ["cpu", "float32"]],
                "pairs": [[["cpu", "bfloat16"], ["cpu", "float32"]]],
            }
            for name, sequence in examples
        ],
    }
    args.output.write_text(json.dumps(cases, indent=1) + "\n", encoding="utf-8")
    for name, case in cases.items():
        argv = case["studio"]["argv"] if case["studio"] else None
        print(name, "studio worker:", Path(argv[2]).name if argv else "-")


if __name__ == "__main__":
    main()
