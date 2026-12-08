"""Compute in the external provider interpreter; emit the result once on stdout."""

import json
import sys
from importlib import import_module
from pathlib import Path
from typing import Any


def load_backbone(handle: str, checkpoint: Path, device: str) -> tuple[Any, Any]:
    rb = import_module("riboloop")
    cls = (
        rb.RiboLoopForMaskedLM
        if handle.endswith("Alpha")
        else rb.FixedSandwichForMaskedLM
    )
    return (
        cls.from_pretrained(checkpoint, local_files_only=True).to(device).eval(),
        rb.RiboLoopTokenizer.from_pretrained(checkpoint, local_files_only=True),
    )


def embeddings(
    model: Any, tokenizer: Any, request: dict[str, Any]
) -> list[dict[str, Any]]:
    rb = import_module("riboloop")
    result = []
    for start in range(0, len(request["records"]), 4):
        batch = request["records"][start : start + 4]
        encoded = rb.extract_embeddings(
            model,
            tokenizer,
            [r["sequence"] for r in batch],
            device=request["device"],
            k=request["depth"],
        )
        for i, r in enumerate(batch):
            row = {"id": r["id"], "sequence": r["sequence"]}
            if request["level"] in ("sequence", "both"):
                row["sequence_embedding"] = (
                    encoded.sequence_embeddings[i].float().cpu().tolist()
                )
            if request["level"] in ("nucleotide", "both"):
                mask = encoded.nucleotide_mask[i]
                row["nucleotide_embeddings"] = (
                    encoded.token_embeddings[i][mask].float().cpu().tolist()
                )
            result.append(row)
    return result


def main() -> None:
    operation, handle, checkpoint, _heads_path = sys.argv[1:]
    request = json.load(sys.stdin)
    model, tokenizer = load_backbone(handle, Path(checkpoint), request["device"])
    if operation != "embed":
        raise ValueError("Unknown model operation")
    with import_module("torch").inference_mode():
        result = embeddings(model, tokenizer, request)
    print(json.dumps(result, allow_nan=False))


if __name__ == "__main__":
    main()
