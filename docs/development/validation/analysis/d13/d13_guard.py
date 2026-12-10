"""D13 D: does a guard before the first parallel MKL VML call prevent the EP-mode share?

python -I d13_guard.py --guard none|serial|parallel|tenthen16 --out OUT.json
- none:      the measured sin (19,264 angles: 10 shares of 1,927) is the first MKL VML call.
- serial:    first sin of 1,000 values (below the 2,048 grain: the main thread only, one MKL call).
- parallel:  first sin of 4M values (every thread makes an MKL call).
- tenthen16: no guard; after the measured call, a call on 16 x 2,048 x 2 values (16 shares), to
             see whether threads that sat out the first call deviate on their own first call.
Each measured call is compared with the same call repeated later in the process.

It measures PyTorch and MKL without Studio's MKL first-call guard on purpose (D13);
do not add the guard here.
"""

import argparse
import json

import numpy as np
import torch


def first_vs_later(x: torch.Tensor) -> dict | None:
    calls = [x.sin() for _ in range(3)]
    if torch.equal(calls[0], calls[-1]):
        return None
    a, b = calls[0].numpy().ravel(), calls[-1].numpy().ravel()
    idx = np.nonzero(a != b)[0]
    return {
        "elements": int(idx.size),
        "range": [int(idx.min()), int(idx.max())],
        "max_abs": float(np.abs(a[idx] - b[idx]).max()),
    }


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument(
        "--guard", choices=("none", "serial", "parallel", "tenthen16"), required=True
    )
    p.add_argument("--out", required=True)
    a = p.parse_args()
    if a.guard == "serial":
        torch.linspace(0, 100, 1000).sin()
    elif a.guard == "parallel":
        torch.linspace(0, 100, 1 << 22).sin()
    inv = 10000.0 ** (-torch.arange(0, 64, 2).float() / 64)
    ang = torch.arange(602)[None].float().unsqueeze(-1) * inv
    report = {
        "guard": a.guard,
        "threads": torch.get_num_threads(),
        "measured": first_vs_later(ang),
    }
    if a.guard == "tenthen16":
        big = torch.linspace(0, 600, 16 * 2048 * 2)
        report["second, 16 shares"] = first_vs_later(big)
    with open(a.out, "w") as f:
        json.dump(report, f)


if __name__ == "__main__":
    main()
