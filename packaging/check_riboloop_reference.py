"""Compare the Studio example export with a direct, CPU-only upstream calculation.

Run with the separately installed provider's Python. The two arguments are the
exported JSON and the directory containing the provider's pinned resources.
"""

import json
import sys
from importlib import import_module
from pathlib import Path
from runpy import run_path

# Studio's MKL first-call guard (validation finding D13). This runs in the provider's
# interpreter, which cannot import Studio, so it loads the one definition by its path.
GUARD = (
    Path(__file__).resolve().parents[1] / "src/isd_studio/providers/mkl_first_call.py"
)
EXAMPLE = "GCGGAUUUAGCUCAGUUGGGAGAGCGCCAGACUGAAGAUCUGGAGGUCCUGUGUUCGAUCCACAGAAUUCGCACCA"
MODEL_REVISION = "f45fbee7d60a139f7f0a608054e63feb89fb1727"
HEAD_REVISION = "f3be8025793b921be24a522f036cdd4b0e88faf9"
RUNTIME_REVISION = "bd1ad93d4de5a097b64aa46cebdc2d6a2283153c"


def check(export: Path, resources: Path) -> None:
    result = json.loads(export.read_text(encoding="utf-8"))
    expected_metadata = {
        "sequence": EXAMPLE,
        "model": "mbzuai-pai-lab/RiboLoop-FM-10M-Alpha-Base",
        "model_revision": MODEL_REVISION,
        "head": "10M-Alpha/function/ncrna_class/seed-44",
        "head_repository": "mbzuai-pai-lab/RiboLoop-Heads",
        "head_revision": HEAD_REVISION,
        "runtime_revision": RUNTIME_REVISION,
        "depth": 12,
        "seed": 44,
        "device": "cpu",
    }
    for field, expected in expected_metadata.items():
        if result[field] != expected:
            raise ValueError(f"Unexpected {field} in export")

    # Tokenize, run the backbone, pool only nucleotide positions, then apply the
    # upstream head's raw logits and softmax independently of Studio's worker.
    torch = import_module("torch")
    riboloop = import_module("riboloop")
    base = resources / MODEL_REVISION
    model = riboloop.RiboLoopForMaskedLM.from_pretrained(
        base, local_files_only=True
    ).eval()
    tokenizer = riboloop.RiboLoopTokenizer.from_pretrained(base, local_files_only=True)
    head = import_module("riboloop.heads").load_head(
        "10M-Alpha",
        "function",
        "ncrna_class",
        seed=44,
        local_dir=resources / HEAD_REVISION,
    )
    tokens = tokenizer(EXAMPLE, return_tensors="pt")
    with torch.inference_mode():
        states = model.riboloop(
            **{k: tokens[k] for k in ("input_ids", "attention_mask")}, k=12
        )
        pooled = states.last_hidden_state[:, 1:-1, :].mean(dim=1)
        if tokens["input_ids"].shape[1] - 2 != len(EXAMPLE):
            raise ValueError("Unexpected token-to-nucleotide mapping")
        expected_scores = torch.softmax(head.net(pooled), dim=-1)[0].tolist()

    rows = result["scores"]
    if len(rows) != 13 or {r["label"] for r in rows} != set(head.labels):
        raise ValueError("Unexpected label set")
    expected_by_label = dict(zip(head.labels, expected_scores, strict=True))
    differences = [abs(r["probability"] - expected_by_label[r["label"]]) for r in rows]
    torch.testing.assert_close(
        torch.tensor([r["probability"] for r in rows]),
        torch.tensor([expected_by_label[r["label"]] for r in rows]),
        rtol=0,
        atol=1e-6,
    )
    if [r["probability"] for r in rows] != sorted(
        (r["probability"] for r in rows), reverse=True
    ):
        raise ValueError("Exported scores are not ranked")
    print(
        f"PASS: {len(EXAMPLE)} nucleotides, {len(rows)} labels, top={rows[0]['label']}, "
        f"probability={rows[0]['probability']:.9g}, max absolute delta={max(differences):.3g}"
    )


if __name__ == "__main__":
    # One single-threaded MKL call before any model code (D13).
    run_path(str(GUARD))["mkl_first_call"](import_module("torch"))
    check(Path(sys.argv[1]), Path(sys.argv[2]))
