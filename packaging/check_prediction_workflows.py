"""Offline parity with direct upstream CPU inference, for each scientific output."""

import argparse
import json
import math
import os
import subprocess
from importlib import import_module
from pathlib import Path
from runpy import run_path
from typing import Any

# Studio's MKL first-call guard (validation finding D13). This runs in the provider's
# interpreter, which cannot import Studio, so it loads the one definition by its path.
GUARD = (
    Path(__file__).resolve().parents[1] / "src/isd_studio/providers/mkl_first_call.py"
)

TRNA = "GCGGAUUUAGCUCAGUUGGGAGAGCGCCAGACUGAAGAUCUGGAGGUCCUGUGUUCGAUCCACAGAAUUCGCACCA"
# NCBI RefSeq NR_027451.2, 1-based windows 2601–2700 and 2701–2800.
NORAD = [
    "AUUGUGUAUAUGUUACAUGCAUUUCAUUUAACUUUGCUAUACUGUAUAUAUUGUAUAUAUAACGGACAAAUUAGUCCCGAUUUUAUAAUAUCUAGUCUCU",
    "AGAUAUUAAAGAGGUUGCCAAUGUAUGACAGAAGUAGAGUUAGUAAACUAACACAUUUUGUACACUUUGUUAAAAUUUGUAGAAAGGCUGUCUUCUGAAA",
]
TASKS = {
    "rna_classification": ("function", "ncrna_class", 44),
    "secondary_structure": ("structure", "bprna", 44),
    "mutation_effect": ("", "", None),
    "rna_protein_binding": ("interaction", "rbp/PUM2_K562", 44),
    "molecular_interface": ("interaction", "interface", 0),
}


def examples(workflow: str) -> list[dict[str, Any]]:
    if workflow == "rna_protein_binding":
        return [
            {"id": f"NORAD-{2601 + i * 100}", "sequence": seq}
            for i, seq in enumerate(NORAD)
        ]
    records = [
        {"id": "yeast-trna-phe", "sequence": TRNA},
        {"id": "yeast-trna-fragment", "sequence": TRNA[:42]},
    ]
    if workflow == "mutation_effect":
        return [
            {**r, "variants": [{"position": 1, "ref": "G", "alt": "A"}]}
            for r in records
        ]
    return [dict(r) for r in records]


def reference(checkpoint: Path, heads: Path) -> None:
    torch = import_module("torch")
    rb = import_module("riboloop")
    model = rb.RiboLoopForMaskedLM.from_pretrained(
        checkpoint, local_files_only=True
    ).eval()
    tok = rb.RiboLoopTokenizer.from_pretrained(checkpoint, local_files_only=True)
    expected = {}
    with torch.inference_mode():
        for workflow, (group, task, seed) in TASKS.items():
            head = (
                import_module("riboloop.heads").load_head(
                    "10M-Alpha", group, task, seed=seed, local_dir=heads
                )
                if task
                else None
            )
            outputs: list[dict[str, Any]] = []
            for r in examples(workflow):
                tokens = tok(r["sequence"], return_tensors="pt")
                if workflow == "mutation_effect":
                    variant = r["variants"][0]
                    tokens.input_ids[0, variant["position"]] = tok.mask_token_id
                    logits = (
                        model(**tokens, k=12).logits[0, variant["position"]].float()
                    )
                    delta = (
                        logits[tok.convert_tokens_to_ids(variant["alt"])]
                        - logits[tok.convert_tokens_to_ids(variant["ref"])]
                    )
                    outputs.append(
                        {"variants": [{**variant, "log_odds": float(delta)}]}
                    )
                    continue
                assert head is not None
                states = model.riboloop(
                    input_ids=tokens.input_ids,
                    attention_mask=tokens.attention_mask,
                    k=12,
                ).last_hidden_state[0, 1:-1]
                if workflow in ("rna_classification", "rna_protein_binding"):
                    probs = torch.softmax(
                        head.net(states.mean(0, keepdim=True)), dim=-1
                    )[0].tolist()
                    by_prob = sorted(
                        zip(head.labels, probs, strict=True),
                        key=lambda pair: pair[1],
                        reverse=True,
                    )
                    outputs.append(
                        {"scores": [{"label": k, "probability": v} for k, v in by_prob]}
                    )
                elif workflow == "secondary_structure":
                    # Self-pairs are 0 by definition; the head zeroes their logit, so
                    # sigmoid alone would report 0.5 on the diagonal.
                    probs = head.net(states).sigmoid().fill_diagonal_(0.0)
                    cutoff = head.config["output"]["threshold"]
                    pairs = [
                        [a + 1, b + 1]
                        for a in range(len(states))
                        for b in range(a + 1, len(states))
                        if float(probs[a, b]) > cutoff
                    ]
                    outputs.append(
                        {
                            "pair_probabilities": probs.tolist(),
                            "threshold": cutoff,
                            "candidate_pairs": pairs,
                        }
                    )
                else:
                    outputs.append(
                        {
                            "probabilities": head.net(states).sigmoid().tolist(),
                            "labels": head.labels,
                        }
                    )
            expected[workflow] = outputs
    print(json.dumps(expected, allow_nan=False))


def difference(actual: Any, expected: Any) -> float:
    if isinstance(expected, dict) and actual.keys() == expected.keys():
        return max((difference(actual[k], v) for k, v in expected.items()), default=0.0)
    if (
        isinstance(expected, list)
        and isinstance(actual, list)
        and len(actual) == len(expected)
    ):
        return max(
            (difference(a, b) for a, b in zip(actual, expected, strict=True)),
            default=0.0,
        )
    if isinstance(expected, float) and math.isfinite(actual):
        return float(abs(actual - expected))
    if actual != expected:
        raise ValueError(
            "Output shape, labels, pair indices or variant mapping differs from upstream."
        )
    return 0.0


def check(output_directory: Path | None) -> None:
    from isd_studio.providers import predictions, resources
    from isd_studio.providers import riboloop as rl

    root = rl.data_root()
    checkpoint = resources.checkpoint_path(root, "10M-Alpha", rl.MODEL_REVISION)
    expected = json.loads(
        subprocess.check_output(
            [
                str(rl.python_path(root)),
                "-I",
                __file__,
                "--reference",
                str(checkpoint),
                str(root / rl.HEAD_REVISION),
            ],
            text=True,
            env={**os.environ, "HF_HUB_OFFLINE": "1"},
        )
    )
    for workflow in TASKS:
        records = examples(workflow)
        single = predictions.predict_batch(workflow, "10M-Alpha", records[:1])
        batch = predictions.predict_batch(workflow, "10M-Alpha", records)
        if output_directory is not None:
            output_directory.mkdir(parents=True, exist_ok=True)
            export = output_directory / f"{workflow}.json"
            export.write_text(
                json.dumps(batch, indent=2, allow_nan=False) + "\n", encoding="utf-8"
            )
            batch = json.loads(export.read_text(encoding="utf-8"))
        errors = []
        for result, inputs in ((single, records[:1]), (batch, records)):
            if (
                result["model_revision"] != rl.MODEL_REVISION
                or result["depth"] != 12
                or result["seed"] != TASKS[workflow][2]
            ):
                raise ValueError("Prediction settings changed")
            if result["head_revision"] != (
                rl.HEAD_REVISION if workflow != "mutation_effect" else None
            ):
                raise ValueError("Unexpected head revision")
            for index, (r, source) in enumerate(
                zip(result["records"], inputs, strict=True)
            ):
                if (r["id"], r["sequence"]) != (source["id"], source["sequence"]):
                    raise ValueError("Record mapping changed")
                errors.append(difference(r["output"], expected[workflow][index]))
        out = batch["records"][0]["output"]
        if "scores" in out:
            summary = out["scores"][0]
        elif "variants" in out:
            summary = out["variants"][0]
        elif "pair_probabilities" in out:
            summary = {
                "shape": [76, 76],
                "above_threshold_pairs": len(out["candidate_pairs"]),
            }
        else:
            summary = {
                "shape": [len(out["probabilities"]), len(out["labels"])],
                "row_1": out["probabilities"][0],
            }
        print(
            workflow,
            "single+batch",
            len(records),
            "max_abs",
            max(errors),
            "first_record",
            summary,
            flush=True,
        )
        if max(errors) > 2e-4:
            raise ValueError("Maximum absolute difference exceeds 2e-4")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--reference", nargs=2)
    parser.add_argument("--output-directory", type=Path)
    args = parser.parse_args()
    if args.reference:
        # One single-threaded MKL call before any model code (D13).
        run_path(str(GUARD))["mkl_first_call"](import_module("torch"))
        reference(Path(args.reference[0]), Path(args.reference[1]))
    else:
        check(args.output_directory)
