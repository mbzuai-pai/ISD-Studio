"""D13: does torch.cos on CPU give different bits on a process's first call?

python -I d13_cos.py --out OUT.json [--save-dir DIR] [--order cos|sin] [--calls N]

Computes the 160M-Beta rotary angles (602 positions x 32 frequencies, FP32) and then cos and
sin of them N times, in the order given. Records each result's digest; when a call differs
from the last call of the same function, saves both arrays and records how many elements
differ, where, and by how many units in the last place. Also records the CPU capability
PyTorch dispatches to.

It measures PyTorch and MKL without Studio's MKL first-call guard on purpose (D13);
do not add the guard here.
"""

import argparse
import hashlib
import json
import os

import numpy as np
import torch


def sha(t: torch.Tensor) -> str:
    return hashlib.sha256(
        t.contiguous().view(torch.uint8).numpy().tobytes()
    ).hexdigest()[:16]


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", required=True)
    parser.add_argument("--save-dir")
    parser.add_argument("--order", choices=("cos", "sin"), default="cos")
    parser.add_argument("--calls", type=int, default=4)
    parser.add_argument(
        "--warmup",
        choices=("add", "sin", "fma"),
        nargs="?",
        const="add",
        help="control: one parallel operation first: an exact add over 4M elements, a sin over 4M elements, or a float32 matrix product (heavy AVX-512 FMA)",
    )
    args = parser.parse_args()
    if args.warmup == "add":
        torch.ones(1 << 22).add_(1.0)
    elif args.warmup == "sin":
        torch.linspace(0, 100, 1 << 22).sin()
    elif args.warmup == "fma":
        m = torch.rand(2048, 2048)
        m @ m
    inv = 10000.0 ** (-torch.arange(0, 64, 2).float() / 64)
    ang = torch.arange(602)[None].float().unsqueeze(-1) * inv
    names = ("cos", "sin") if args.order == "cos" else ("sin", "cos")
    results: dict[str, list[torch.Tensor]] = {n: [] for n in names}
    calls: list[dict] = []
    for _ in range(args.calls):
        for n in names:
            threads = torch.get_num_threads()
            out = getattr(ang, n)()
            results[n].append(out)
            calls.append(
                {
                    "fn": n,
                    "threads": threads,
                    "out_addr_mod_64": out.data_ptr() % 64,
                    "out_addr_mod_4096": out.data_ptr() % 4096,
                }
            )
    report = {
        "pid": os.getpid(),
        "capability": torch.backends.cpu.get_cpu_capability(),
        "env_capability": os.environ.get("ATEN_CPU_CAPABILITY"),
        "warmup": args.warmup,
        "threads": torch.get_num_threads(),
        "angles": sha(ang),
        "angles_addr_mod_64": ang.data_ptr() % 64,
        "angles_addr_mod_4096": ang.data_ptr() % 4096,
        "calls": calls,
        "digests": {n: [sha(t) for t in ts] for n, ts in results.items()},
        "differences": {},
    }
    for n, ts in results.items():
        last = ts[-1]
        for i, t in enumerate(ts[:-1]):
            if not torch.equal(t, last):
                a = t.numpy().ravel()
                b = last.numpy().ravel()
                idx = np.nonzero(a != b)[0]
                ulps = np.abs(
                    a.view(np.int32)[idx].astype(np.int64)
                    - b.view(np.int32)[idx].astype(np.int64)
                )
                exact = np.cos if n == "cos" else np.sin
                truth = exact(ang.numpy().ravel().astype(np.float64))[idx]
                report["differences"][f"{n} call {i}"] = {
                    "elements": int(idx.size),
                    "first": idx[:20].tolist(),
                    "index_mod_16": sorted({int(j % 16) for j in idx}),
                    "max_ulps": int(ulps.max()),
                    "closer_to_float64": {
                        "this call": int(
                            (np.abs(a[idx] - truth) < np.abs(b[idx] - truth)).sum()
                        ),
                        "last call": int(
                            (np.abs(b[idx] - truth) < np.abs(a[idx] - truth)).sum()
                        ),
                    },
                }
                if args.save_dir:
                    np.save(f"{args.save_dir}/{os.getpid()}-{n}-{i}.npy", a)
                    np.save(f"{args.save_dir}/{os.getpid()}-{n}-last.npy", b)
    with open(args.out, "w") as f:
        json.dump(report, f)


if __name__ == "__main__":
    main()
