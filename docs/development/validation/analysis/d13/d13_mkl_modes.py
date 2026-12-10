"""D13 test 1: does a deviating share equal MKL VML's sin/cos in a lower accuracy mode?

python d13_mkl_modes.py ANGLES.npy MKL_INCLUDE_DIR SAVED_DIR [SAVED_DIR ...]
ANGLES.npy: the exact float32 angles PyTorch computed (written by the provider interpreter).
Calls vmsSin/vmsCos from a standalone MKL (libmkl_rt) through ctypes in HA, LA and EP modes,
on each deviating share's input slice, with PyTorch's share boundaries (shares of 1,927).

It measures PyTorch and MKL without Studio's MKL first-call guard on purpose (D13);
do not add the guard here.
"""

import ctypes
import glob
import json
import os
import re
import sys

import numpy as np

ang = np.load(sys.argv[1]).astype(np.float32).ravel()
with open(os.path.join(sys.argv[2], "mkl_vml_defines.h")) as f:
    header = f.read()


def define(name: str) -> int:
    m = re.search(rf"#define\s+{name}\s+(0x[0-9A-Fa-f]+|\d+)", header)
    if not m:
        raise SystemExit(f"{name} not found in mkl_vml_defines.h")
    return int(m.group(1), 0)


consts = {
    n: define(n)
    for n in ("VML_LA", "VML_HA", "VML_EP", "VML_FTZDAZ_OFF", "VML_ERRMODE_IGNORE")
}
print("constants from mkl_vml_defines.h:", {k: hex(v) for k, v in consts.items()})
libdir = os.path.join(sys.prefix, "lib")
lib = ctypes.CDLL(os.path.join(libdir, "libmkl_rt.so.2"))
buf = ctypes.create_string_buffer(256)
lib.mkl_get_version_string(buf, 256)
print("standalone MKL:", buf.value.decode())
fp = ctypes.POINTER(ctypes.c_float)
for fn in ("vmsSin", "vmsCos"):
    getattr(lib, fn).argtypes = [ctypes.c_int, fp, fp, ctypes.c_uint64]
    getattr(lib, fn).restype = None
modes = {
    m: consts[f"VML_{m}"] | consts["VML_FTZDAZ_OFF"] | consts["VML_ERRMODE_IGNORE"]
    for m in ("HA", "LA", "EP")
}
SHARE = 1927
results = {}
for saved in sys.argv[3:]:
    for dev in sorted(glob.glob(f"{saved}/*-0.npy")):
        pid, fn = os.path.basename(dev).split("-")[:2]
        a = np.load(dev).astype(np.float32)
        normal = np.load(dev.replace("-0.npy", "-last.npy")).astype(np.float32)
        idx = np.nonzero(a != normal)[0]
        share = int(idx.min() // SHARE)
        s, e = share * SHARE, min(ang.size, (share + 1) * SHARE)
        row = {"share": share, "slice": [s, e], "differing": int(idx.size)}
        for m, mode in modes.items():
            out = np.empty(ang.size, dtype=np.float32)
            f = getattr(lib, "vmsSin" if fn == "sin" else "vmsCos")
            f(e - s, ang[s:].ctypes.data_as(fp), out[s:].ctypes.data_as(fp), mode)
            got = out[s:e]
            row[m] = {
                "equal to deviating": int((got == a[s:e]).sum()),
                "equal to normal": int((got == normal[s:e]).sum()),
                "of": e - s,
                "max abs diff to deviating": float(np.abs(got - a[s:e]).max()),
            }
        results[f"{os.path.basename(saved.rstrip('/'))}/{os.path.basename(dev)}"] = row
        print(os.path.basename(dev), json.dumps(row))
with open("mkl-modes.json", "w") as f:
    json.dump(results, f, indent=1)
