"""Compute in the external provider interpreter; emit the result once on stdout."""

import json
import sys
from importlib import import_module
from pathlib import Path
from typing import Any

PRECISIONS = ("float32", "bfloat16", "float16")


def device_problem(torch: Any, device: str, precision: str) -> str | None:
    """Why this device cannot compute at this precision, or None if it can."""
    if precision == "float32":
        return None
    if (
        device == "cuda"
        and precision == "bfloat16"
        and not torch.cuda.is_bf16_supported()
    ):
        return "this GPU has no bfloat16 support"
    try:
        probe = torch.ones((2, 2), dtype=getattr(torch, precision), device=device)
        float((probe @ probe).sum())
    except (RuntimeError, TypeError) as exc:
        return str(exc).splitlines()[0] if str(exc) else type(exc).__name__
    return None


def check_device(torch: Any, device: str, precision: str) -> None:
    """Refuse, before loading weights, a device that cannot compute at this precision."""
    reason = device_problem(torch, device, precision)
    if reason is not None:
        raise ValueError(
            f"The {device} device cannot run the backbone at {precision} ({reason}). "
            "Request float32 or choose another device."
        )


def choose_precision(
    torch: Any, device: str, precision: str, fallback: str | None
) -> tuple[str, str | None]:
    """The precision to run, and why the fallback replaced it (None if it did not).

    Studio offers a fallback only for a default it chose, never for a precision the
    request named: a requested precision the device cannot run is refused.
    """
    if fallback is None or precision == fallback:
        return precision, None
    reason = device_problem(torch, device, precision)
    return (precision, None) if reason is None else (fallback, reason)


def load_backbone(
    handle: str, checkpoint: Path, device: str, precision: str = "float32"
) -> tuple[Any, Any]:
    """Load the backbone at the requested precision (FP32 unless the request says)."""
    torch, rb = import_module("torch"), import_module("riboloop")
    if precision not in PRECISIONS:
        raise ValueError(f"Unrecognized backbone precision: {precision}")
    check_device(torch, device, precision)
    dtype = getattr(torch, precision)
    cls = (
        rb.RiboLoopForMaskedLM
        if handle.endswith("Alpha")
        else rb.FixedSandwichForMaskedLM
    )
    model = (
        cls.from_pretrained(checkpoint, local_files_only=True, dtype=dtype)
        .to(device)
        .eval()
    )
    if next(model.parameters()).dtype != dtype:
        raise RuntimeError(f"The backbone did not load at {precision} precision")
    return (
        model,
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


def batches(lengths: list[int], unpadded: bool, size: int = 4) -> list[list[int]]:
    """Record indices for each forward pass, at most ``size`` records each.

    FP32 batches records in input order; padding changes outputs only in the last bits.
    At reduced precision (BF16), padding a record to its neighbours' length changes its
    outputs by up to a few hundredths, so only records of equal length share a pass and
    each output is what the record gives on its own.
    """
    if not unpadded:
        return [
            list(range(start, min(start + size, len(lengths))))
            for start in range(0, len(lengths), size)
        ]
    by_length: dict[int, list[int]] = {}
    for index, length in enumerate(lengths):
        by_length.setdefault(length, []).append(index)
    return [
        group[start : start + size]
        for group in by_length.values()
        for start in range(0, len(group), size)
    ]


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
    records = request["records"]
    outputs: dict[int, dict[str, Any]] = {}
    for indices in batches(
        [len(r["sequence"]) for r in records],
        request.get("precision", "float32") != "float32",
    ):
        batch = [records[index] for index in indices]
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
                    # A nucleotide cannot pair with itself: self-pairs are 0 by
                    # definition. The head zeroes the diagonal logit, so sigmoid
                    # would otherwise report 0.5 there.
                    probs.fill_diagonal_(0.0)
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
            outputs[indices[i]] = {
                "id": r["id"],
                "sequence": r["sequence"],
                "output": output,
            }
    return [outputs[index] for index in range(len(records))]


def main() -> None:
    operation, handle, checkpoint, heads_path = sys.argv[1:]
    request = json.load(sys.stdin)
    torch = import_module("torch")
    precision, problem = choose_precision(
        torch,
        request["device"],
        request.get("precision", "float32"),
        request.get("fallback_precision"),
    )
    model, tokenizer = load_backbone(
        handle, Path(checkpoint), request["device"], precision
    )
    request = {**request, "precision": precision}
    with torch.inference_mode():
        if operation == "embed":
            result: Any = embeddings(model, tokenizer, request)
        elif operation == "predict":
            result = predict(model, tokenizer, handle, Path(heads_path), request)
        else:
            raise ValueError("Unknown model operation")
    if "fallback_precision" in request:
        # Report the precision that ran, so Studio can record a fallback.
        result = {"records": result, "precision": precision, "fallback_reason": problem}
    print(json.dumps(result, allow_nan=False))


if __name__ == "__main__":
    main()
