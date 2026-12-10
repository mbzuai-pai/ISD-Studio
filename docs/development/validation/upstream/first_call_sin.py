"""Does the first multi-threaded torch.sin call in a fresh process differ from later calls?

Run it in many fresh processes and count the lines that say "differs", for example:

    for i in $(seq 1000); do python first_call_sin.py; done | sort | uniq -c

On an x86-64 Linux build of PyTorch that uses Intel MKL, with several threads, the first
call's result sometimes has one thread's share computed at much lower accuracy: errors up to
about 1.5e-4 where the normal error is under 2.5e-7. It was seen far more often with 16
threads than with 4. Later calls are correct. One small single-threaded call first (see
GUARD) prevented it in our measurements.
"""

import os

import torch

if os.environ.get("GUARD") == "1":
    torch.sin(
        torch.arange(1000, dtype=torch.float32)
    )  # under 2,048 elements: one thread

inv = 10000.0 ** (-torch.arange(0, 64, 2, dtype=torch.float32) / 64)
x = (
    torch.arange(602, dtype=torch.float32)[:, None] * inv
).contiguous()  # 19,264 values
first = x.sin()
later = x.sin()
if torch.equal(first, later):
    print("same")
else:
    d = (first - later).abs()
    print(
        f"differs: {int((d > 0).sum())} elements, flat range "
        f"{int((d.flatten() > 0).nonzero().min())}..{int((d.flatten() > 0).nonzero().max())}, "
        f"max abs {float(d.max()):.3g}, threads {torch.get_num_threads()}"
    )
