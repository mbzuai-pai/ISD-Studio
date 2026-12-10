"""Independent upstream calculations for the scientific validation gate.

Run only with the separately installed RiboLoop interpreter, with the request on stdin:

    python -I check_scientific_reference.py < request.json > response.json

This file never imports ``isd_studio``. It calls the upstream RiboLoop backbone, the released
head networks and the published SAE helper directly, one record per forward pass, and
compares the result with a Studio export named in the request. Each operation returns
summary statistics so that large tensors stay in this process.

The one Studio file it loads, by its path, is the MKL first-call guard (validation finding
D13): one small calculation before any model code, whose result is discarded.
"""

import hashlib
import importlib.util
import json
import math
import sys
import time
from functools import cache
from importlib import import_module
from pathlib import Path
from runpy import run_path
from typing import Any

BASES = "ACGU"
# Studio's MKL first-call guard (validation finding D13). This runs in the provider's
# interpreter, which cannot import Studio, so it loads the one definition by its path.
GUARD = (
    Path(__file__).resolve().parents[1] / "src/isd_studio/providers/mkl_first_call.py"
)


@cache
def _torch() -> Any:
    """PyTorch, after the MKL first-call guard (D13), once per loaded copy of this file.

    Everything here that uses PyTorch, RiboLoop, a released head or the SAE helper calls
    this first, so the guard runs before any model code however this file was loaded.
    """
    return run_path(str(GUARD))["mkl_first_call"](import_module("torch"))


def load_backbone(
    handle: str, checkpoint: str, dtype: str = "float32", device: str = "cpu"
) -> tuple[Any, Any]:
    torch, rb = _torch(), import_module("riboloop")
    cls = (
        rb.RiboLoopForMaskedLM
        if handle.endswith("Alpha")
        else rb.FixedSandwichForMaskedLM
    )
    model = cls.from_pretrained(
        checkpoint, local_files_only=True, dtype=getattr(torch, dtype)
    )
    return model.to(device).eval(), rb.RiboLoopTokenizer.from_pretrained(
        checkpoint, local_files_only=True
    )


def tokens(tokenizer: Any, sequence: str, device: str = "cpu") -> Any:
    """Tokenize one RNA and check CLS + one token per nucleotide + EOS independently."""
    encoded = tokenizer(sequence, return_tensors="pt")
    ids = encoded["input_ids"][0].tolist()
    expected = (
        [tokenizer.cls_token_id]
        + [tokenizer.convert_tokens_to_ids(base) for base in sequence]
        + [tokenizer.eos_token_id]
    )
    if ids != expected:
        raise ValueError("Upstream tokenization is not CLS, one token per base, EOS")
    return {k: encoded[k].to(device) for k in ("input_ids", "attention_mask")}


def states(model: Any, handle: str, encoded: Any, depth: int | None) -> Any:
    kwargs = {"k": depth} if handle.endswith("Alpha") else {}
    out = model.riboloop(
        input_ids=encoded["input_ids"],
        attention_mask=encoded["attention_mask"],
        **kwargs,
    )
    return out.last_hidden_state[0, 1:-1]


def diff(actual: Any, expected: Any) -> dict[str, float]:
    torch = _torch()
    a = torch.as_tensor(actual, dtype=torch.float64)
    e = torch.as_tensor(expected, dtype=torch.float64).to(a.device)
    if a.shape != e.shape:
        raise ValueError(f"Shape mismatch: {tuple(a.shape)} vs {tuple(e.shape)}")
    if a.numel() == 0:
        return {"max_abs": 0.0, "max_rel": 0.0, "max_value": 0.0}
    delta = (a - e).abs()
    scale = e.abs().clamp_min(1e-6)
    return {
        "max_abs": float(delta.max()),
        "max_rel": float((delta / scale).max()),
        "max_value": float(e.abs().max()),
    }


def merge(*items: dict[str, float]) -> dict[str, float]:
    keys = {k for item in items for k in item}
    return {k: max(item.get(k, 0.0) for item in items) for k in sorted(keys)}


def checkpoint_info(request: dict[str, Any]) -> dict[str, Any]:
    rows = {}
    for handle, folder in request["checkpoints"].items():
        directory = Path(folder)
        config = json.loads((directory / "config.json").read_text())
        model, tokenizer = load_backbone(handle, folder)
        parameters = sum(p.numel() for p in model.riboloop.parameters())
        sequence = "ACGU" * 255 + "AC"  # 1,022 nucleotides
        encoded = tokens(tokenizer, sequence)
        row: dict[str, Any] = {
            "config": {
                k: config.get(k)
                for k in (
                    "model_type",
                    "hidden_size",
                    "num_attention_heads",
                    "max_position_embeddings",
                    "k_min",
                    "k_max",
                    "inference_k",
                    "num_prelude_layers",
                    "num_recurrent_layers",
                    "num_coda_layers",
                )
                if k in config
            },
            "backbone_parameters": parameters,
            "tokens_for_1022_nt": int(encoded["input_ids"].shape[1]),
            "weights_sha256": hashlib.sha256(
                (directory / "model.safetensors").read_bytes()
            ).hexdigest(),
        }
        torch = _torch()
        with torch.inference_mode():
            width = states(
                model, handle, encoded, 12 if handle.endswith("Alpha") else None
            ).shape
            row["state_shape_1022"] = list(width)
            too_long = tokens(tokenizer, sequence + "G")
            try:
                states(
                    model,
                    handle,
                    too_long,
                    12 if handle.endswith("Alpha") else None,
                )
                row["upstream_1023_nt"] = "accepted"
            except Exception as error:  # noqa: BLE001 - any upstream refusal counts
                row["upstream_1023_nt"] = f"refused: {type(error).__name__}"
        rows[handle] = row
    return rows


def embed(request: dict[str, Any]) -> dict[str, Any]:
    torch = _torch()
    handle = request["model"]
    model, tokenizer = load_backbone(handle, request["checkpoint"])
    studio = json.loads(Path(request["studio_path"]).read_text())
    if [r["id"] for r in studio["records"]] != [r["id"] for r in request["records"]]:
        raise ValueError("Studio changed record order or IDs")
    nucleotide: list[dict[str, float]] = []
    sequence_level: list[dict[str, float]] = []
    pooling: list[dict[str, float]] = []
    lengths = []
    with torch.inference_mode():
        for got, source in zip(studio["records"], request["records"], strict=True):
            seq = "".join(source["sequence"].split()).upper()
            if got["sequence"] != seq:
                raise ValueError("Studio normalised a sequence differently")
            ref = states(model, handle, tokens(tokenizer, seq), request["depth"])
            lengths.append(len(got.get("nucleotide_embeddings", [])))
            if "nucleotide_embeddings" in got:
                nucleotide.append(diff(got["nucleotide_embeddings"], ref))
                pooling.append(
                    diff(
                        got["sequence_embedding"],
                        torch.tensor(got["nucleotide_embeddings"]).mean(0),
                    )
                )
            if "sequence_embedding" in got:
                sequence_level.append(diff(got["sequence_embedding"], ref.mean(0)))
    return {
        "nucleotide": merge(*nucleotide) if nucleotide else None,
        "sequence": merge(*sequence_level) if sequence_level else None,
        "pooling_consistency": merge(*pooling) if pooling else None,
        "rows_per_record": lengths,
        "width": int(ref.shape[-1]),
    }


def _head(heads_dir: str, path: str) -> tuple[Any, dict[str, Any]]:
    """Build the released network from its own config and weights, not via load_head."""
    _torch()
    folder = Path(heads_dir) / path
    config = json.loads((folder / "config.json").read_text())
    net = import_module("riboloop.heads").build_network(config["architecture"])
    weights = import_module("safetensors.torch").load_file(
        str(folder / "model.safetensors")
    )
    net.load_state_dict(weights, strict=True)
    return net.eval(), config


def _activation(config: dict[str, Any], raw: Any) -> Any:
    torch = _torch()
    name = config["output"].get("activation", "identity")
    if name == "softmax":
        return torch.softmax(raw, dim=-1)
    if name == "sigmoid":
        return torch.sigmoid(raw)
    if name == "identity":
        return raw
    raise ValueError(f"Unchecked activation {name}")


def predict(request: dict[str, Any]) -> dict[str, Any]:
    torch = _torch()
    handle, workflow = request["model"], request["workflow"]
    device = request.get("device", "cpu")
    model, tokenizer = load_backbone(
        handle, request["checkpoint"], request.get("dtype", "float32"), device
    )
    studio = json.loads(Path(request["studio_path"]).read_text())
    head = config = None
    head_info: dict[str, Any] = {}
    if request["head_path"]:
        head, config = _head(request["heads_dir"], request["head_path"])
        head = head.to(device)
        head_info = {
            "training_seed": config["training"]["seed"],
            "input_model": config["input"]["model"],
            "input_depth": config["input"].get("depth"),
            "input_state": config["input"]["state"],
            "max_nt": config["input"].get("max_nt"),
            "activation": config["output"].get("activation"),
            "threshold": config["output"].get("threshold"),
            "labels": config["output"].get("labels"),
            "precision": config["input"].get("precision"),
        }
    deltas: list[dict[str, float]] = []
    exact_mismatches: list[str] = []
    borderline = 0
    top_label_changes = pair_changes = 0
    first: dict[str, Any] = {}
    with torch.inference_mode():
        for got, source in zip(studio["records"], request["records"], strict=True):
            if (got["id"], got["sequence"]) != (source["id"], source["sequence"]):
                exact_mismatches.append(f"{source['id']}: ID or sequence")
            out = got["output"]
            encoded = tokens(tokenizer, source["sequence"], device)
            if workflow == "mutation_effect":
                expected = []
                for variant in source["variants"]:
                    masked = encoded["input_ids"].clone()
                    masked[0, variant["position"]] = tokenizer.mask_token_id
                    kwargs = {"k": request["depth"]} if handle.endswith("Alpha") else {}
                    logits = model(
                        input_ids=masked,
                        attention_mask=encoded["attention_mask"],
                        **kwargs,
                    ).logits[0, variant["position"]]
                    logp = logits.float().log_softmax(-1)
                    expected.append(
                        float(
                            logp[tokenizer.convert_tokens_to_ids(variant["alt"])]
                            - logp[tokenizer.convert_tokens_to_ids(variant["ref"])]
                        )
                    )
                actual = [v["log_odds"] for v in out["variants"]]
                if [(v["position"], v["ref"], v["alt"]) for v in out["variants"]] != [
                    (v["position"], v["ref"], v["alt"]) for v in source["variants"]
                ]:
                    exact_mismatches.append(f"{source['id']}: variant mapping")
                deltas.append(diff(actual, expected))
                first = first or {"log_odds": expected[0]}
                continue
            assert head is not None and config is not None
            native = states(model, handle, encoded, request["depth"])
            nt = native.float()
            pooled = config["input"]["state"] == "mean of nucleotide states"
            # Pool in the backbone's precision, as riboloop.extract_embeddings does.
            mean = (native.sum(0, keepdim=True) / native.shape[0]).float()
            raw = head(mean) if pooled else head(nt)
            probs = _activation(config, raw).cpu()
            if workflow in ("rna_classification", "rna_protein_binding"):
                labels = config["output"]["labels"]
                by_label = dict(zip(labels, probs[0].tolist(), strict=True))
                got_labels = [s["label"] for s in out["scores"]]
                if sorted(got_labels) != sorted(labels):
                    exact_mismatches.append(f"{source['id']}: label set")
                values = [s["probability"] for s in out["scores"]]
                if values != sorted(values, reverse=True):
                    exact_mismatches.append(f"{source['id']}: ranking")
                deltas.append(diff(values, [by_label[label] for label in got_labels]))
                top = max(by_label, key=by_label.__getitem__)
                top_label_changes += got_labels[0] != top
                first = first or {"top": top, "probability": by_label[top]}
            elif workflow == "secondary_structure":
                # A nucleotide cannot pair with itself: self-pairs are 0 by definition
                # (D5 ruling). The released head zeroes the diagonal logit, so the raw
                # sigmoid would be 0.5 there; the strict upper triangle is unaffected.
                probs = probs.clone().fill_diagonal_(0.0)
                cutoff = float(config["output"]["threshold"])
                if out["threshold"] != cutoff:
                    exact_mismatches.append(f"{source['id']}: threshold")
                length = probs.shape[0]
                expected_pairs = [
                    [i + 1, j + 1]
                    for i in range(length)
                    for j in range(i + 1, length)
                    if float(probs[i, j]) > cutoff
                ]
                near = (probs - cutoff).abs() < 5e-5
                borderline += int(torch.triu(near, diagonal=1).sum())
                changed = {tuple(p) for p in out["candidate_pairs"]} ^ {
                    tuple(p) for p in expected_pairs
                }
                pair_changes += len(changed)
                if any(not bool(near[i - 1, j - 1]) for i, j in changed):
                    exact_mismatches.append(f"{source['id']}: candidate pairs")
                studio_map = torch.tensor(out["pair_probabilities"])
                if float((studio_map - studio_map.T).abs().max()) > 1e-6:
                    exact_mismatches.append(f"{source['id']}: pair map not symmetric")
                if float(studio_map.diagonal().abs().max()) != 0.0:
                    exact_mismatches.append(
                        f"{source['id']}: self-pair probability not 0"
                    )
                deltas.append(diff(out["pair_probabilities"], probs))
                first = first or {
                    "shape": list(probs.shape),
                    "pairs_above_threshold": len(expected_pairs),
                    "studio_diagonal_values": sorted(
                        {round(float(v), 6) for v in studio_map.diagonal()}
                    ),
                }
            elif workflow == "molecular_interface":
                if out["labels"] != config["output"]["labels"]:
                    exact_mismatches.append(f"{source['id']}: labels")
                deltas.append(diff(out["probabilities"], probs))
                first = first or {
                    "shape": list(probs.shape),
                    "row_1": [round(v, 5) for v in probs[0].tolist()],
                }
            else:
                raise ValueError(f"Unknown workflow {workflow}")
    return {
        "max": merge(*deltas),
        "mismatches": exact_mismatches,
        "borderline_pairs": borderline,
        "top_label_changes": top_label_changes,
        "pair_changes": pair_changes,
        "head": head_info,
        "first_record": first,
    }


# --- Atlas -----------------------------------------------------------------------------


def _published(sae_dir: str) -> Any:
    _torch()
    spec = importlib.util.spec_from_file_location(
        "published_sae_reference", Path(sae_dir) / "infer_sae.py"
    )
    if spec is None or spec.loader is None:
        raise ValueError("Published SAE helper missing")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _rope(t: Any, positions: Any, theta: float) -> Any:
    """Split-half rotary embedding, written from the published Beta description."""
    torch = _torch()
    head_dim = t.shape[-1]
    inv = theta ** (
        -torch.arange(0, head_dim, 2, device=t.device, dtype=torch.float32) / head_dim
    )
    angles = positions.float().unsqueeze(-1) * inv  # (S, hd/2)
    cos, sin = angles.cos()[:, None, :], angles.sin()[:, None, :]
    first, second = t.float().chunk(2, -1)
    return torch.cat((first * cos - second * sin, second * cos + first * sin), -1).to(
        t.dtype
    )


FP32_UNIT_ROUNDOFF = 2.0**-24


def _gamma(n: int) -> float:
    """gamma_n = n u / (1 - n u): relative error bound of an n-term FP32 sum (Higham 2002, §3.1)."""
    return n * FP32_UNIT_ROUNDOFF / (1 - n * FP32_UNIT_ROUNDOFF)


def rounding_terms(
    torch: Any, hidden: Any, weights: dict[str, Any], k: int, features: list[int]
) -> dict[int, dict[str, list[Any]]]:
    """Per position, how far two FP32 evaluations of the helper's encode may differ.

    The helper computes pre = (x - b_dec) @ W_enc + b_enc in FP32, keeps the k largest per
    token and applies ReLU. x - b_dec is elementwise, so every evaluation gets the same
    values. Each pre-activation is then a sum of n + 1 terms (n = SAE input width), and in
    any summation order its computed value lies within
    gamma_{n+1} * (|x - b_dec| @ |W_enc| + |b_enc|) of the exact value. Two evaluations
    (for example Studio's 128-row chunks and the helper's single product) therefore differ by
    at most twice that: ``bound``. ReLU does not increase a difference. TopK can keep a
    feature in one evaluation and drop it in the other only where the feature's
    pre-activation is within rounding of the selection boundary: ``flip`` marks those
    positions. The bound comes from the arithmetic, not from observed differences.
    """
    x = hidden.to(weights["W_enc"]) - weights["b_dec"]
    pre = x @ weights["W_enc"] + weights["b_enc"]
    scale = x.abs() @ weights["W_enc"].abs() + weights["b_enc"].abs()
    width = 2 * _gamma(x.shape[-1] + 1)
    # Largest difference any feature's pre-activation can have between two evaluations.
    worst = width * scale.max(dim=-1).values
    top = pre.topk(k + 1, dim=-1).values
    out = {}
    for f in features:
        p = pre[:, f]
        kept = p >= top[:, k - 1]
        # Distance to the nearest competitor across the boundary: the largest dropped
        # value if the feature is kept, the smallest kept value if it is not. A swap needs
        # the two exact values within `worst`; this computed margin adds up to `worst`.
        margin = torch.where(kept, p - top[:, k], top[:, k - 1] - p)
        out[f] = {
            "bound": (width * scale[:, f]).cpu().tolist(),
            "flip": (margin <= 2 * worst).cpu().tolist(),
        }
    return out


def atlas_forward(
    sae_dir: str,
    backbone: str,
    sequence: str,
    *,
    features: list[int],
    calls: list[int],
    head: int,
    stages: list[int],
    dtype: str,
    device: str,
    bounds: bool = False,
) -> dict[str, Any]:
    """Released-helper feature tracks plus independently hooked attention and stage RMS.

    With ``bounds``, also the FP32 rounding terms of each requested feature's track
    (`rounding_terms`) and the full code matrix.
    """
    torch = _torch()
    published = _published(sae_dir)
    config, weights = published.load_sae(sae_dir, device=device)
    alpha = config.get("architecture", "beta") == "alpha"
    handle = "Alpha" if alpha else "Beta"
    model, tokenizer = load_backbone(handle, backbone, dtype, device)
    encoder = model.riboloop
    attention_inputs: list[Any] = []
    stage_out: dict[int, Any] = {}
    hooks = []

    def attn_hook(_m: Any, args: Any) -> None:
        attention_inputs.append(args)

    if alpha:
        hooks.append(encoder.block.attn.register_forward_pre_hook(attn_hook))
        count = {"n": 0}

        def block_hook(_m: Any, _i: Any, out: Any) -> None:
            count["n"] += 1
            stage_out[count["n"]] = out[0]

        hooks.append(encoder.block.register_forward_hook(block_hook))
    else:
        blocks = [*encoder.prelude, *encoder.core, *encoder.coda]
        for block in blocks:
            hooks.append(block.attn.register_forward_pre_hook(attn_hook))
        passes = {"n": 0}

        def core_hook(_m: Any, _i: Any, out: Any) -> None:
            passes["n"] += 1
            stage_out[passes["n"]] = out[0]

        hooks.append(
            encoder.prelude[-1].register_forward_hook(
                lambda _m, _i, out: stage_out.__setitem__(0, out[0])
            )
        )
        hooks.append(encoder.core[-1].register_forward_hook(core_hook))
        hooks.append(
            encoder.final_norm.register_forward_hook(
                lambda _m, _i, out: stage_out.__setitem__(6, out[0])
            )
        )
    try:
        with torch.inference_mode():
            forward = published.site_activations(
                encoder,
                tokenizer,
                {config["site"]: config},
                [sequence],
                device=device,
                loop_depth=12 if alpha else None,
            )
            valid = forward.valid[0]
            hidden = forward.states[config["site"]][0, valid].float()
            codes = published.encode(hidden, weights, config["sae"]["k"])
            tracks = {f: codes[:, f].float().cpu() for f in features}
            active = (codes > 0).cpu()
            terms = (
                rounding_terms(torch, hidden, weights, config["sae"]["k"], features)
                if bounds
                else {}
            )
            attention = {}
            for call in calls:
                args = attention_inputs[call]
                x = args[0]
                if alpha:
                    module = encoder.block.attn
                    hd = module.head_dim
                    q = module.q_proj(x)[0, :, head * hd : (head + 1) * hd]
                    k = module.k_proj(x)[0, :, head * hd : (head + 1) * hd]
                else:
                    blocks = [*encoder.prelude, *encoder.core, *encoder.coda]
                    order = (
                        list(range(len(encoder.prelude)))
                        + [
                            len(encoder.prelude) + j
                            for _ in range(5)
                            for j in range(len(encoder.core))
                        ]
                        + [
                            len(encoder.prelude) + len(encoder.core) + j
                            for j in range(len(encoder.coda))
                        ]
                    )
                    module = blocks[order[call]].attn
                    hd = module.head_dim
                    n = x.shape[1]
                    q_all, k_all, _ = module.Wqkv(x).chunk(3, -1)
                    positions = args[1][0]
                    q = _rope(
                        q_all[0].view(n, module.num_heads, hd),
                        positions,
                        module.rope_theta,
                    )[:, head]
                    k = _rope(
                        k_all[0].view(n, module.num_heads, hd),
                        positions,
                        module.rope_theta,
                    )[:, head]
                logits = (q.float() @ k.float().T) / math.sqrt(hd)
                attention[call] = logits.softmax(-1)[valid][:, valid].cpu()
            rms = {
                s: stage_out[s][valid].float().square().mean(-1).sqrt().cpu()
                for s in stages
            }
            hidden_states = {s: stage_out[s][valid].float().cpu() for s in stages}
    finally:
        for h in hooks:
            h.remove()
    return {
        "tracks": tracks,
        "active": active,
        "attention": attention,
        "rms": rms,
        "hidden": hidden_states,
        "site_hidden": hidden.cpu(),
        "attention_calls": len(attention_inputs),
        "config": config,
        "rounding": terms,
        "codes": codes.cpu() if bounds else None,
    }


def atlas(request: dict[str, Any]) -> dict[str, Any]:
    """Recompute the requested inspection; the request, not Studio's output, sets the inputs."""
    studio = json.loads(Path(request["studio_path"]).read_text())
    params = request["params"]
    sequence = "".join(params["sequence"].split()).upper()
    ref = atlas_forward(
        request["sae_dir"],
        request["backbone"],
        sequence,
        features=[params["feature"]],
        calls=[params["call"]],
        head=params["head"],
        stages=params["stages"],
        dtype=request.get("dtype", "bfloat16"),
        device=request.get("device", "cpu"),
        bounds=True,
    )
    track = ref["tracks"][params["feature"]]
    rounding = ref["rounding"][params["feature"]]
    echoed = (
        studio["sequence"] == sequence
        and studio["feature"] == params["feature"]
        and studio["attention_layer"] == params["call"]
        and studio["attention_head"] == params["head"]
        and [s["stage"] for s in studio["stages"]] == params["stages"]
        and len(studio["activations"]) == len(sequence)
    )
    return {
        "inputs_echoed": echoed,
        "activations": diff(studio["activations"], track),
        "helper_track": track.tolist(),
        "helper_bound": rounding["bound"],
        "helper_flip": rounding["flip"],
        "attention": diff(studio["attention"], ref["attention"][params["call"]]),
        "attention_row_sum_min": float(ref["attention"][params["call"]].sum(-1).min()),
        "stages": merge(
            *[
                diff(s["values"], ref["rms"][stage])
                for s, stage in zip(studio["stages"], params["stages"], strict=True)
            ]
        ),
        "attention_calls": ref["attention_calls"],
        "studio_attention_calls": studio["attention_calls_observed"],
        "positions_ok": studio["positions"] == list(range(1, len(sequence) + 1)),
        "peak": float(track.max()),
        "argmax_one_based": int(track.argmax()) + 1,
        "backbone_dtype": ref["config"]["backbone"]["dtype"],
        "config_backbone": ref["config"]["backbone"],
    }


def atlas_precision(request: dict[str, Any]) -> dict[str, Any]:
    """Lead 1: CPU and MPS at BF16 and FP32 for the same released SAE and input."""
    torch = _torch()
    configs = [tuple(c) for c in request["configs"]]
    runs = {}
    timings = {}
    for device, dtype in configs:
        start = time.perf_counter()
        runs[(device, dtype)] = atlas_forward(
            request["sae_dir"],
            request["backbone"],
            request["sequence"],
            features=request["features"],
            calls=request["calls"],
            head=request["head"],
            stages=request["stages"],
            dtype=dtype,
            device=device,
        )
        timings[f"{device}/{dtype}"] = time.perf_counter() - start
    pairs = request["pairs"]
    out: dict[str, Any] = {"timings_s": timings, "comparisons": {}}
    for a, b in pairs:
        x, y = runs[tuple(a)], runs[tuple(b)]
        name = f"{a[0]}/{a[1]} vs {b[0]}/{b[1]}"
        feature_rows = {}
        thresholds = {int(k): v for k, v in request.get("thresholds", {}).items()}
        flips = calls_total = 0
        for f, threshold in thresholds.items():
            above_a, above_b = x["tracks"][f] > threshold, y["tracks"][f] > threshold
            flips += int((above_a != above_b).sum())
            calls_total += int((above_a | above_b).sum())
        for f in request["features"][
            : request.get("report_features", len(request["features"]))
        ]:
            ta, tb = x["tracks"][f], y["tracks"][f]
            feature_rows[str(f)] = {
                **diff(ta, tb),
                "positions_on_only_one": int(((ta > 0) != (tb > 0)).sum()),
                "argmax": [int(ta.argmax()) + 1, int(tb.argmax()) + 1],
                "peak": [float(ta.max()), float(tb.max())],
            }
        topk_jaccard = (x["active"] & y["active"]).sum(-1).float() / (
            x["active"] | y["active"]
        ).sum(-1).float()
        out["comparisons"][name] = {
            "site_hidden": diff(x["site_hidden"], y["site_hidden"]),
            "site_hidden_rel_l2": float(
                (x["site_hidden"] - y["site_hidden"]).norm() / y["site_hidden"].norm()
            ),
            "stage_rms": {
                str(s): diff(x["rms"][s], y["rms"][s]) for s in request["stages"]
            },
            "stage_hidden_rel_l2": {
                str(s): float(
                    (x["hidden"][s] - y["hidden"][s]).norm() / y["hidden"][s].norm()
                )
                for s in request["stages"]
            },
            "attention": {
                str(c): diff(x["attention"][c], y["attention"][c])
                for c in request["calls"]
            },
            "threshold_flips": flips,
            "threshold_calls": calls_total,
            "threshold_positions": len(thresholds) * int(x["site_hidden"].shape[0]),
            "topk_jaccard_mean": float(topk_jaccard.mean()),
            "topk_jaccard_min": float(topk_jaccard.min()),
            "features": feature_rows,
        }
    # Elementary operator check: one BF16 and FP32 matrix product on each device.
    generator = torch.Generator().manual_seed(0)
    a = torch.randn(256, 640, generator=generator)
    b = torch.randn(640, 640, generator=generator)
    exact = a.double() @ b.double()
    matmul = {}
    for device, dtype in configs:
        value = (
            (a.to(device, getattr(torch, dtype)) @ b.to(device, getattr(torch, dtype)))
            .cpu()
            .double()
        )
        rounded = (
            a.to(getattr(torch, dtype)).double() @ b.to(getattr(torch, dtype)).double()
        )
        matmul[f"{device}/{dtype}"] = {
            "rel_error_vs_fp64": float((value - exact).norm() / exact.norm()),
            "rel_error_vs_exact_product_of_rounded_inputs": float(
                (value - rounded).norm() / rounded.norm()
            ),
        }
    out["matmul"] = matmul
    return out


def published_examples(request: dict[str, Any]) -> dict[str, Any]:
    """Recompute published example peaks directly with the released helper (BF16 backbone).

    Each row carries the FP32 rounding terms of its track (`rounding_terms`). Rows with
    ``controls`` also carry three wrong answers that the gate's rule must reject: the track
    of the other feature most active at the peak, and the track with the backbone at FP32
    instead of the released BF16.
    """
    torch = _torch()
    device = request.get("device", "cpu")
    rows = []
    for item in request["items"]:
        ref = atlas_forward(
            item["sae_dir"],
            item["backbone"],
            item["sequence"],
            features=[item["feature"]],
            calls=[0],
            head=0,
            stages=[],
            dtype="bfloat16",
            device=device,
            bounds=True,
        )
        track = ref["tracks"][item["feature"]]
        row: dict[str, Any] = {
            "key": item["key"],
            "track": track.tolist(),
            "bound": ref["rounding"][item["feature"]]["bound"],
            "flip": ref["rounding"][item["feature"]]["flip"],
            "peak": float(track.max()),
            "argmax_zero_based": int(track.argmax()),
        }
        if item.get("controls"):
            at_peak = ref["codes"][int(track.argmax())].clone()
            at_peak[item["feature"]] = -torch.inf
            other = int(at_peak.argmax())
            fp32 = atlas_forward(
                item["sae_dir"],
                item["backbone"],
                item["sequence"],
                features=[item["feature"]],
                calls=[0],
                head=0,
                stages=[],
                dtype="float32",
                device=device,
            )
            row["controls"] = {
                "other_feature": other,
                "other_feature_track": ref["codes"][:, other].tolist(),
                "fp32_backbone_track": fp32["tracks"][item["feature"]].tolist(),
            }
        rows.append(row)
    return {"rows": rows}


OPERATIONS = {
    "checkpoint_info": checkpoint_info,
    "embed": embed,
    "predict": predict,
    "atlas": atlas,
    "atlas_precision": atlas_precision,
    "published_examples": published_examples,
}


if __name__ == "__main__":
    payload = json.load(sys.stdin)
    torch = _torch()
    torch.set_grad_enabled(False)
    # FP32 means FP32 (D9): by default cuDNN runs float32 convolutions and recurrent
    # layers in TF32 on NVIDIA GPUs (10 mantissa bits), which moves the structure and
    # interface heads by up to 8.6e-4. The reference computes at the precision it names.
    torch.backends.cudnn.allow_tf32 = False
    torch.backends.cuda.matmul.allow_tf32 = False
    print(json.dumps(OPERATIONS[payload["op"]](payload), allow_nan=False))
