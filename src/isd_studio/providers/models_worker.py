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


def mutation_scores(
    model: Any, tokenizer: Any, r: dict[str, Any], depth: int | None, device: str
) -> dict[str, Any]:
    rb = import_module("riboloop")
    tokens = tokenizer(r["sequence"], return_tensors="pt").to(device)
    positions = {}
    scored = []
    for variant in r["variants"]:
        position = variant["position"]
        if position not in positions:
            masked = tokens["input_ids"].clone()
            # The leading <cls> puts the 1-based nucleotide at this token index.
            masked[0, position] = rb.MASK_IDX
            logits = model(
                input_ids=masked,
                attention_mask=tokens["attention_mask"],
                **({"k": depth} if depth is not None else {}),
            ).logits
            positions[position] = (
                logits[0, position, rb.ACGU_IDS].float().log_softmax(-1).cpu()
            )
        lp = positions[position]
        difference = lp["ACGU".index(variant["alt"])] - lp["ACGU".index(variant["ref"])]
        scored.append({**variant, "log_odds": float(difference)})
    return {"variants": scored}


def predict(
    model: Any,
    tokenizer: Any,
    handle: str,
    head_directory: Path,
    request: dict[str, Any],
) -> list[dict[str, Any]]:
    rb = import_module("riboloop")
    workflow = request["workflow"]
    device = request["device"]
    head = None
    if request["task"]:
        group, task = request["task"].split("/", 1)
        head = import_module("riboloop.heads").load_head(
            handle,
            group,
            task,
            seed=request["seed"],
            local_dir=head_directory,
            device=device,
        )
    result = []
    for start in range(0, len(request["records"]), 4):
        batch = request["records"][start : start + 4]
        if workflow != "mutation_effect":
            encoded = rb.extract_embeddings(
                model,
                tokenizer,
                [r["sequence"] for r in batch],
                device=device,
                k=request["depth"],
            )
        for i, r in enumerate(batch):
            output: dict[str, Any]
            if workflow == "mutation_effect":
                output = mutation_scores(model, tokenizer, r, request["depth"], device)
            elif head is None:
                raise ValueError("A released task head is required.")
            elif workflow in ("rna_classification", "rna_protein_binding"):
                probs = (
                    head.predict(encoded.sequence_embeddings[i : i + 1])[0]
                    .float()
                    .cpu()
                    .tolist()
                )
                scores = sorted(
                    zip(head.labels, probs, strict=True),
                    key=lambda pair: pair[1],
                    reverse=True,
                )
                output = {
                    "scores": [
                        {"label": label, "probability": value}
                        for label, value in scores
                    ]
                }
            else:
                states = encoded.token_embeddings[i][encoded.nucleotide_mask[i]]
                probs = head.predict(states).float().cpu()
                if workflow == "secondary_structure":
                    cutoff = float(head.config["output"]["threshold"])
                    pairs = (
                        import_module("torch")
                        .triu(probs > cutoff, diagonal=1)
                        .nonzero()
                        .tolist()
                    )
                    output = {
                        "pair_probabilities": probs.tolist(),
                        "threshold": cutoff,
                        "candidate_pairs": [[a + 1, b + 1] for a, b in pairs],
                    }
                elif workflow == "molecular_interface":
                    output = {"labels": head.labels, "probabilities": probs.tolist()}
                else:
                    raise ValueError("Unknown prediction workflow")
            result.append({"id": r["id"], "sequence": r["sequence"], "output": output})
    return result


def main() -> None:
    operation, handle, checkpoint, heads_path = sys.argv[1:]
    request = json.load(sys.stdin)
    model, tokenizer = load_backbone(handle, Path(checkpoint), request["device"])
    with import_module("torch").inference_mode():
        if operation == "embed":
            result = embeddings(model, tokenizer, request)
        elif operation == "predict":
            result = predict(model, tokenizer, handle, Path(heads_path), request)
        else:
            raise ValueError("Unknown model operation")
    print(json.dumps(result, allow_nan=False))


if __name__ == "__main__":
    main()
