"""D13 micro-test: the first attention block's operations on fixed inputs, digested per step.

Run with the provider interpreter: python -I d13_micro.py --calls 6 --out OUT.json [--warm-amx]
[--no-mkldnn]. No RiboLoop, Studio or gate code: seeded random inputs of the 160M-Beta
shapes (602 positions, width 1280, 20 heads of 64), then the operations RiboLoop's
FixedSandwichAttention applies: a BF16 linear projection (oneDNN, AMX where present), the
split-half rotary embedding in FP32 cast back to BF16, and scaled dot-product attention.
Each call's steps are digested, so a fresh process's first call can be compared with its
later calls and with other processes.

It measures PyTorch and MKL without Studio's MKL first-call guard on purpose (D13);
do not add the guard here.
"""

import argparse
import hashlib
import json
import os

import torch
import torch.nn.functional as F


def sha(t: torch.Tensor) -> str:
    return hashlib.sha256(
        t.contiguous().view(torch.uint8).numpy().tobytes()
    ).hexdigest()[:16]


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--calls", type=int, default=6)
    parser.add_argument("--out", required=True)
    parser.add_argument(
        "--warm-amx",
        action="store_true",
        help="run a BF16 matmul across all threads before the first call",
    )
    parser.add_argument("--no-mkldnn", action="store_true")
    args = parser.parse_args()
    if args.no_mkldnn:
        torch.backends.mkldnn.enabled = False
    g = torch.Generator().manual_seed(0)
    x = torch.randn(1, 602, 1280, generator=g).bfloat16()
    w = (torch.randn(3840, 1280, generator=g) * 0.03).bfloat16()
    b = (torch.randn(3840, generator=g) * 0.01).bfloat16()
    pos = torch.arange(602)[None]
    with torch.inference_mode():
        if args.warm_amx:
            a = torch.randn(4096, 1024, generator=g).bfloat16()
            _ = a @ a.T
        calls = []
        for _ in range(args.calls):
            inv = 10000.0 ** (-torch.arange(0, 64, 2).float() / 64)
            ang = pos.float().unsqueeze(-1) * inv
            cos, sin = ang.cos().unsqueeze(2), ang.sin().unsqueeze(2)
            y = F.linear(x, w, b)
            q, k, v = (t.view(1, 602, 20, 64) for t in y.chunk(3, -1))

            def rot(
                t: torch.Tensor, cos: torch.Tensor = cos, sin: torch.Tensor = sin
            ) -> torch.Tensor:
                first, second = t.float().chunk(2, -1)
                return torch.cat(
                    (first * cos - second * sin, second * cos + first * sin), -1
                ).to(t.dtype)

            q2, k2 = rot(q), rot(k)
            o = F.scaled_dot_product_attention(
                q2.transpose(1, 2), k2.transpose(1, 2), v.transpose(1, 2)
            )
            calls.append(
                {
                    "cos": sha(cos),
                    "sin": sha(sin),
                    "linear": sha(y),
                    "q_rot": sha(q2),
                    "k_rot": sha(k2),
                    "attention": sha(o),
                }
            )
    with open(args.out, "w") as f:
        json.dump(
            {"pid": os.getpid(), "threads": torch.get_num_threads(), "calls": calls},
            f,
        )


if __name__ == "__main__":
    main()
