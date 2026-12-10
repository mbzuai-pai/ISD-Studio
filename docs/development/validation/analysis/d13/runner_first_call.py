"""Temporary probe (D13): does PyTorch's first parallel sin/cos call in a fresh process ever
differ from its later calls on this machine?

Pure PyTorch: no ISD Studio code, models or data. Starts PROCESSES fresh interpreters. Each
computes split-half rotary angles (602 positions x 32 frequencies, float32), then sin and cos of
them four times, and reports whether the first call differs from the last. Prints counts and a
machine description; writes them to the GitHub job summary when available.

It measures PyTorch and MKL without Studio's MKL first-call guard on purpose (D13);
do not add the guard here.
"""

import collections
import json
import os
import platform
import subprocess
import sys

CHILD = r"""
import hashlib, json, os, sys, numpy as np, torch
if os.environ.get("D13_THREADS"):
    torch.set_num_threads(int(os.environ["D13_THREADS"]))
inv = 10000.0 ** (-torch.arange(0, 64, 2).float() / 64)
ang = torch.arange(602)[None].float().unsqueeze(-1) * inv
order = sys.argv[1]
names = ("sin", "cos") if order == "sin" else ("cos", "sin")
res = {n: [] for n in names}
for _ in range(4):
    for n in names:
        res[n].append(getattr(ang, n)())
out = {"first": names[0], "threads": torch.get_num_threads()}
for n, ts in res.items():
    if not torch.equal(ts[0], ts[-1]):
        a, b = ts[0].numpy().ravel(), ts[-1].numpy().ravel()
        idx = np.nonzero(a != b)[0]
        out[n] = {"elements": int(idx.size), "range": [int(idx.min()), int(idx.max())],
                  "max_abs": float(np.abs(a[idx] - b[idx]).max())}
    out[n + "_digest"] = hashlib.sha256(ts[0].numpy().tobytes()).hexdigest()[:16]
print(json.dumps(out))
"""


def cpu_name() -> str:
    if sys.platform.startswith("linux"):
        with open("/proc/cpuinfo") as f:
            lines = f.readlines()
        for line in lines:
            if line.startswith("model name"):
                return line.split(":", 1)[1].strip()
    if sys.platform == "win32":
        import winreg

        key = winreg.OpenKey(
            winreg.HKEY_LOCAL_MACHINE, r"HARDWARE\DESCRIPTION\System\CentralProcessor\0"
        )
        return winreg.QueryValueEx(key, "ProcessorNameString")[0].strip()
    return platform.processor()


def flags() -> str:
    if sys.platform.startswith("linux"):
        with open("/proc/cpuinfo") as f:
            lines = f.readlines()
        for line in lines:
            if line.startswith("flags"):
                want = (
                    "avx2",
                    "fma",
                    "avx512f",
                    "avx512_bf16",
                    "avx512_fp16",
                    "amx_bf16",
                    "amx_tile",
                )
                have = set(line.split(":", 1)[1].split())
                return " ".join(f for f in want if f in have)
    return "(not read on this system)"


def main() -> None:
    import torch

    processes = int(os.environ.get("PROCESSES", "1200"))
    mkl = [
        line.strip()
        for line in torch.__config__.show().splitlines()
        if "Math Kernel" in line
    ]
    desc = {
        "system": f"{platform.system()} {platform.release()}",
        "cpu": cpu_name(),
        "logical CPUs": os.cpu_count(),
        "vector flags": flags(),
        "torch": torch.__version__,
        "capability": torch.backends.cpu.get_cpu_capability(),
        "threads": torch.get_num_threads(),
        "MKL": mkl[0] if mkl else "not built with MKL",
    }
    counts = collections.Counter()
    sizes = []
    for i in range(processes):
        order = "sin" if i % 2 == 0 else "cos"
        done = subprocess.run(
            [sys.executable, "-I", "-c", CHILD, order],
            capture_output=True,
            text=True,
            check=False,
        )
        if done.returncode:
            counts["errors"] += 1
            continue
        r = json.loads(done.stdout)
        counts[f"{order} first: processes"] += 1
        counts[f"child threads {r['threads']}"] += 1
        for n in ("sin", "cos"):
            if n in r:
                counts[f"{order} first: {n} first call differs"] += 1
                sizes.append(r[n])
    lines = [
        "## D13 first-call probe",
        "",
        *(f"- {k}: {v}" for k, v in desc.items()),
        "",
        *(f"- {k}: {v}" for k, v in sorted(counts.items())),
        f"- differing calls (elements, range, max abs): {json.dumps(sizes[:20])}",
    ]
    text = "\n".join(lines)
    print(text)
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary:
        with open(summary, "a", encoding="utf-8") as f:
            f.write(text + "\n")


if __name__ == "__main__":
    main()
