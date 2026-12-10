"""Compare an exported Alpha Atlas job with the released SAE and independent Q/K projection hooks.

Run in the optional provider environment: python check_atlas.py JOB_RESULT.json SAE_DIR BACKBONE_DIR
"""

import importlib.util
import json
import math
import sys
from importlib import import_module
from pathlib import Path
from runpy import run_path
from typing import Any

# Studio's MKL first-call guard (validation finding D13). This runs in the provider's
# interpreter, which cannot import Studio, so it loads the one definition by its path.
GUARD = (
    Path(__file__).resolve().parents[1] / "src/isd_studio/providers/mkl_first_call.py"
)


def check(result: dict[str, Any], sae: Path, backbone: Path) -> None:
    torch = import_module("torch")
    rl = import_module("riboloop")
    spec = importlib.util.spec_from_file_location("upstream_sae", sae / "infer_sae.py")
    if spec is None or spec.loader is None:
        raise ValueError("Expected the published dictionary helper")
    upstream = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(upstream)
    config, weights = upstream.load_sae(str(sae))
    if config.get("architecture") != "alpha":
        raise ValueError("This reference checks an Alpha dictionary")
    model = rl.RiboLoopForMaskedLM.from_pretrained(
        backbone, local_files_only=True, dtype=torch.bfloat16
    ).riboloop.eval()
    if (
        config["backbone"]["dtype"] != "bfloat16"
        or result.get("backbone_dtype") != "bfloat16"
    ):
        raise ValueError(
            "This release reference requires a BF16 backbone and a BF16 export"
        )
    tokenizer = rl.RiboLoopTokenizer.from_pretrained(backbone, local_files_only=True)
    states: list[Any] = []
    queries: list[Any] = []
    keys: list[Any] = []

    def collect(storage: list[Any]) -> Any:
        def hook(_module: Any, _inputs: Any, output: Any) -> None:
            storage.append(output.detach())

        return hook

    handles = [
        model.block.register_forward_hook(collect(states)),
        model.block.attn.q_proj.register_forward_hook(collect(queries)),
        model.block.attn.k_proj.register_forward_hook(collect(keys)),
    ]
    try:
        with torch.inference_mode():
            forward = upstream.site_activations(
                model,
                tokenizer,
                {"final": config},
                [result["sequence"]],
                device="cpu",
                loop_depth=12,
            )
            mask = forward.valid[0]
            encoded = upstream.encode(
                forward.states["final"][0, mask].float(), weights, config["sae"]["k"]
            )
            width = model.block.attn.head_dim
            head = result["attention_head"]
            call = result["attention_layer"]
            section = slice(head * width, (head + 1) * width)
            q, k = queries[call][0, :, section], keys[call][0, :, section]
            scores = (q.float() @ k.float().T / math.sqrt(width)).softmax(-1)[mask][
                :, mask
            ]
            expected = [
                ("activations", encoded[:, result["feature"]], result["activations"]),
                ("attention", scores, result["attention"]),
            ]
            for trace in result["stages"]:
                raw = states[trace["stage"] - 1][0, mask].float()
                expected.append(
                    (
                        f"stage {trace['stage']} RMS",
                        (raw.square().sum(-1) / raw.shape[-1]).sqrt(),
                        trace["values"],
                    )
                )
            if result["positions"] != list(range(1, len(result["sequence"]) + 1)):
                raise ValueError("Invalid nucleotide indices")
            for name, tensor, observed in expected:
                actual = torch.tensor(observed)
                torch.testing.assert_close(actual, tensor, atol=1e-5, rtol=1e-5)
                print(
                    f"{name}: shape {tuple(tensor.shape)}, max absolute delta {float((actual - tensor).abs().max()):.3g}"
                )
    finally:
        for handle in handles:
            handle.remove()


if __name__ == "__main__":
    export, sae_dir, backbone_dir = map(Path, sys.argv[1:])
    # One single-threaded MKL call before any model code or the SAE helper (D13).
    run_path(str(GUARD))["mkl_first_call"](import_module("torch"))
    check(json.loads(export.read_text()), sae_dir, backbone_dir)
