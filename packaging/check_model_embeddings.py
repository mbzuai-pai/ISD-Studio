"""Offline comparison of both embedding levels against direct upstream forward passes."""

import argparse
import json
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

RECORDS = [
    {"id": "short", "sequence": "ac guacgu"},
    {
        "id": "trna",
        "sequence": "GCGGAUUUAGCUCAGUUGGGAGAGCGCCAGACUGAAGAUCUGGAGGUCCUGUGUUCGAUCCACAGAAUUCGCACCA",
    },
]


def reference(model: str, directory: Path) -> None:
    rb = import_module("riboloop")
    torch = import_module("torch")
    cls = (
        rb.RiboLoopForMaskedLM
        if model.endswith("Alpha")
        else rb.FixedSandwichForMaskedLM
    )
    backbone = cls.from_pretrained(directory, local_files_only=True).eval().riboloop
    tokenizer = rb.RiboLoopTokenizer.from_pretrained(directory, local_files_only=True)
    result = []
    # Independent one-record forwards avoid batch-padding and extract_embeddings.
    with torch.inference_mode():
        for r in RECORDS:
            seq = "".join(r["sequence"].split()).upper()
            tokens = tokenizer(seq, return_tensors="pt")
            kwargs = {"k": 12} if model.endswith("Alpha") else {}
            states = backbone(
                input_ids=tokens.input_ids,
                attention_mask=tokens.attention_mask,
                **kwargs,
            ).last_hidden_state[0, 1:-1, :]
            if states.shape[0] != len(seq):
                raise ValueError("Upstream tokenizer alignment mismatch")
            result.append(
                {
                    "id": r["id"],
                    "sequence": seq,
                    "sequence_embedding": states.mean(0).tolist(),
                    "nucleotide_embeddings": states.tolist(),
                }
            )
    print(json.dumps(result, allow_nan=False))


def max_diff(a: list[float], b: list[float]) -> float:
    return max(abs(x - y) for x, y in zip(a, b, strict=True))


def check(handles: list[str]) -> None:
    from isd_studio.providers import models, resources, riboloop

    root = riboloop.data_root()
    for model in handles or list(resources.MODELS):
        data = models.embed_batch(model, list(RECORDS), level="both")
        revision = data["model_revision"]
        path = resources.checkpoint_path(root, model, revision)
        expected: list[dict[str, Any]] = json.loads(
            subprocess.check_output(
                [
                    str(riboloop.python_path(root)),
                    "-I",
                    __file__,
                    "--reference",
                    model,
                    str(path),
                ],
                env={**os.environ, "HF_HUB_OFFLINE": "1"},
                text=True,
            )
        )
        seq_delta = nt_delta = 0.0
        for got, ref in zip(data["records"], expected, strict=True):
            if (
                got["id"] != ref["id"]
                or got["sequence"] != ref["sequence"]
                or len(got["sequence_embedding"]) != resources.MODELS[model][1]
            ):
                raise ValueError("Sequence ID, normalization, or width mismatch")
            seq_delta = max(
                seq_delta,
                max_diff(got["sequence_embedding"], ref["sequence_embedding"]),
            )
            for nt, want in zip(
                got["nucleotide_embeddings"], ref["nucleotide_embeddings"], strict=True
            ):
                nt_delta = max(nt_delta, max_diff(nt, want))
        print(
            model,
            revision,
            "width",
            data["width"],
            "lengths",
            [len(r["nucleotide_embeddings"]) for r in data["records"]],
            "max_abs_sequence",
            seq_delta,
            "max_abs_nucleotide",
            nt_delta,
            flush=True,
        )
        if max(seq_delta, nt_delta) > 2e-4:
            raise ValueError(
                "Difference from upstream exceeds float32 absolute tolerance 2e-4"
            )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("models", nargs="*")
    parser.add_argument("--reference", nargs=2, metavar=("MODEL", "CHECKPOINT_DIR"))
    args = parser.parse_args()
    if args.reference:
        # One single-threaded MKL call before any model code (D13).
        run_path(str(GUARD))["mkl_first_call"](import_module("torch"))
        reference(args.reference[0], Path(args.reference[1]))
    else:
        check(args.models)
