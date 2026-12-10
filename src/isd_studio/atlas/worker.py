"""Run one interpretation inside the separately installed PyTorch/RiboLoop environment."""

import importlib.util
import json
import sys
from contextlib import ExitStack
from importlib import import_module
from pathlib import Path
from runpy import run_path
from typing import Any


def inspect(sae: Path, backbone: Path, params: dict[str, Any]) -> dict[str, Any]:
    torch = import_module("torch")
    rl = import_module("riboloop")
    module_spec = importlib.util.spec_from_file_location(
        "published_sae", sae / "infer_sae.py"
    )
    if module_spec is None or module_spec.loader is None:
        raise ValueError("The published SAE helper is missing; rerun Atlas setup")
    published = importlib.util.module_from_spec(module_spec)
    module_spec.loader.exec_module(published)
    device = params["device"]
    config, weights = published.load_sae(str(sae), device=device)
    alpha = config.get("architecture", "beta") == "alpha"
    cls = rl.RiboLoopForMaskedLM if alpha else rl.FixedSandwichForMaskedLM
    dtype_name = config["backbone"]["dtype"]
    if dtype_name not in {"bfloat16", "float16", "float32"}:
        raise ValueError(f"Unrecognized released backbone precision: {dtype_name}")
    dtype = getattr(torch, dtype_name)
    model = (
        cls.from_pretrained(backbone, local_files_only=True, dtype=dtype)
        .riboloop.to(device)
        .eval()
    )
    if next(model.parameters()).dtype != dtype:
        raise RuntimeError(
            f"The backbone did not load at its released {dtype_name} precision"
        )
    tokenizer = rl.RiboLoopTokenizer.from_pretrained(backbone, local_files_only=True)
    wanted_stages = set(params["stages"])
    states = {}
    calls = 0
    recurrent_step = 0
    attention = None
    sdpa = torch.nn.functional.scaled_dot_product_attention

    def capture_attention(q: Any, k: Any, v: Any, *args: Any, **kwargs: Any) -> Any:
        nonlocal calls, attention
        if calls == params["attention_layer"]:
            head = params["attention_head"]
            # Use the tensors fed to the real attention kernel, including Beta rotary positions.
            scale = kwargs.get("scale") or q.shape[-1] ** -0.5
            logits = (q[0, head].float() @ k[0, head].float().T) * scale
            mask = kwargs.get("attn_mask", args[0] if args else None)
            if mask is not None:
                mask = mask.expand(q.shape[0], q.shape[1], q.shape[-2], k.shape[-2])[
                    0, head
                ]
                logits = (
                    logits.masked_fill(~mask, float("-inf"))
                    if mask.dtype == torch.bool
                    else logits + mask
                )
            attention = logits.softmax(dim=-1)
        calls += 1
        return sdpa(q, k, v, *args, **kwargs)

    def save(number: int, output: Any) -> None:
        if number in wanted_stages:
            states[number] = output[0].float().square().mean(dim=-1).sqrt()

    def recurrent(_module: Any, _inputs: Any, output: Any) -> None:
        nonlocal recurrent_step
        recurrent_step += 1
        save(recurrent_step, output)

    site = config["site"]
    with torch.inference_mode(), ExitStack() as stack:
        torch.nn.functional.scaled_dot_product_attention = capture_attention
        stack.callback(
            setattr, torch.nn.functional, "scaled_dot_product_attention", sdpa
        )
        module = model.block if alpha else model.core[-1]
        stack.callback(module.register_forward_hook(recurrent).remove)
        if not alpha:
            stack.callback(
                model.prelude[-1]
                .register_forward_hook(lambda m, i, o: save(0, o))
                .remove
            )
            stack.callback(
                model.final_norm.register_forward_hook(
                    lambda m, i, o: save(6, o)
                ).remove
            )
        forward = published.site_activations(
            model,
            tokenizer,
            {site: config},
            [params["sequence"]],
            device=device,
            loop_depth=12 if alpha else None,
        )
        valid = forward.valid[0]
        hidden = forward.states[site][0, valid].float()
        # Bound dense SAE intermediates on the 32k-feature dictionaries.
        track = torch.cat(
            [
                published.encode(chunk, weights, config["sae"]["k"])[
                    :, params["feature"]
                ]
                for chunk in hidden.split(128)
            ]
        )
        if attention is None or set(states) != wanted_stages:
            raise ValueError(
                "Requested attention call or computational stage was not reached"
            )
        return {
            "activations": track.cpu().tolist(),
            "attention": attention[valid][:, valid].cpu().tolist(),
            "stages": [
                {"stage": i, "values": states[i][valid].cpu().tolist()}
                for i in sorted(states)
            ],
            "attention_calls_observed": calls,
            "backbone_dtype": dtype_name,
        }


if __name__ == "__main__":
    data = json.load(sys.stdin)
    # One single-threaded MKL call before any model code or the released SAE helper
    # (D13); the one definition is shared by the workers.
    guard = Path(__file__).parents[1] / "providers" / "mkl_first_call.py"
    run_path(str(guard))["mkl_first_call"](import_module("torch"))
    print(
        json.dumps(inspect(Path(sys.argv[1]), Path(sys.argv[2]), data), allow_nan=False)
    )
