"""D13 A: compare each saved deviating chunk bit for bit with every kernel PyTorch can be forced to.

python -I d13_kernels.py SAVED_DIR OUT.json   (runs child processes with ATEN_CPU_CAPABILITY set)

It measures PyTorch and MKL without Studio's MKL first-call guard on purpose (D13);
do not add the guard here.
"""

import glob
import json
import os
import subprocess
import sys
import tempfile

import numpy as np

CHILD = r"""
import sys, numpy as np, torch
torch.set_num_threads(1)
inv = 10000.0 ** (-torch.arange(0, 64, 2).float() / 64)
ang = torch.arange(602)[None].float().unsqueeze(-1) * inv
np.save(sys.argv[1], ang.cos().numpy().ravel()); np.save(sys.argv[2], ang.sin().numpy().ravel())
print(torch.backends.cpu.get_cpu_capability())
"""


def main() -> None:
    saved, out = sys.argv[1], sys.argv[2]
    work = tempfile.mkdtemp()
    kernels = {}
    for cap in ("default", "avx2", "avx512"):
        env = {**os.environ, "ATEN_CPU_CAPABILITY": cap, "OMP_NUM_THREADS": "1"}
        c, s = f"{work}/{cap}-cos.npy", f"{work}/{cap}-sin.npy"
        got = subprocess.run(
            [sys.executable, "-I", "-c", CHILD, c, s],
            env=env,
            capture_output=True,
            text=True,
            check=True,
        )
        kernels[f"torch {cap} (reported {got.stdout.strip()})"] = {
            "cos": np.load(c),
            "sin": np.load(s),
        }
    inv = (10000.0 ** (-np.arange(0, 64, 2, dtype=np.float32) / np.float32(64))).astype(
        np.float32
    )
    ang = (np.arange(602, dtype=np.float32)[:, None] * inv).astype(np.float32).ravel()
    kernels["numpy float32"] = {"cos": np.cos(ang), "sin": np.sin(ang)}
    kernels["float64 rounded to float32"] = {
        "cos": np.cos(ang.astype(np.float64)).astype(np.float32),
        "sin": np.sin(ang.astype(np.float64)).astype(np.float32),
    }
    report = {}
    for dev in sorted(glob.glob(f"{saved}/*-0.npy")):
        pid, fn = os.path.basename(dev).split("-")[:2]
        a = np.load(dev)
        normal = np.load(f"{saved}/{pid}-{fn}-last.npy")
        idx = np.nonzero(a != normal)[0]
        chunk = int(idx.min() // 1927)
        report[os.path.basename(dev)] = {
            "function": fn,
            "chunk": f"{idx.min()}..{idx.max()} ({idx.size} elements), share {chunk} of 10"
            + (
                " = the main thread's share"
                if chunk == 0
                else " = a worker thread's share"
            ),
            "equal to": {
                k: int((v[fn][idx] == a[idx]).sum()) for k, v in kernels.items()
            },
            "normal equal to": {
                k: int((v[fn][idx] == normal[idx]).sum()) for k, v in kernels.items()
            },
            "max abs error vs float64": float(
                np.abs(
                    a[idx].astype(np.float64)
                    - (np.cos if fn == "cos" else np.sin)(ang[idx].astype(np.float64))
                ).max()
            ),
        }
    with open(out, "w") as f:
        json.dump(report, f, indent=1)
    print(json.dumps(report, indent=1))


if __name__ == "__main__":
    main()
