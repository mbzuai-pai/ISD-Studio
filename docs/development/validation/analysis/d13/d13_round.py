"""D13: does a non-default rounding mode reproduce a deviating first-call cos chunk exactly?

python -I d13_round.py DEVIATING.npy NORMAL.npy  (one thread; prints a JSON line per mode)

It measures PyTorch and MKL without Studio's MKL first-call guard on purpose (D13);
do not add the guard here.
"""

import ctypes
import json
import sys

import numpy as np
import torch

torch.set_num_threads(1)
libm = ctypes.CDLL("libm.so.6")
MODES = {"to nearest": 0x000, "downward": 0x400, "upward": 0x800, "toward zero": 0xC00}
dev, normal = np.load(sys.argv[1]), np.load(sys.argv[2])
idx = np.nonzero(dev != normal)[0]
inv = 10000.0 ** (-torch.arange(0, 64, 2).float() / 64)
ang = torch.arange(602)[None].float().unsqueeze(-1) * inv
for name, mode in MODES.items():
    assert libm.fesetround(mode) == 0
    got = ang.cos().numpy().ravel()
    libm.fesetround(0)
    print(
        json.dumps(
            {
                "mode": name,
                "chunk elements equal to the deviating call": int(
                    (got[idx] == dev[idx]).sum()
                ),
                "chunk elements equal to the normal call": int(
                    (got[idx] == normal[idx]).sum()
                ),
                "chunk size": int(idx.size),
                "max abs difference to the deviating call": float(
                    np.abs(got[idx] - dev[idx]).max()
                ),
            }
        )
    )
