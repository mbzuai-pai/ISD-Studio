"""D13: MKL alone, without PyTorch. Do concurrent first vmsSin calls in a fresh process ever
return VML_EP results although VML_HA is requested?

python d13_mkl_race.py THREADS ANGLES.npy MKL_INCLUDE_DIR
One fresh process: THREADS Python threads (ctypes releases the GIL) start together at a barrier
and each makes the process's first VML call, vmsSin in VML_HA|VML_FTZDAZ_OFF|VML_ERRMODE_IGNORE
mode, on its own contiguous share of the angles (shares of ceil(n / THREADS)). Then, serially, the
same shares are recomputed in HA and EP. Prints one JSON line: for each share, whether its first
result equals HA, equals EP, or neither.

It measures PyTorch and MKL without Studio's MKL first-call guard on purpose (D13);
do not add the guard here.
"""

import ctypes
import json
import os
import re
import sys
import threading

import numpy as np

threads = int(sys.argv[1])
ang = np.load(sys.argv[2]).astype(np.float32).ravel()
with open(os.path.join(sys.argv[3], "mkl_vml_defines.h")) as f:
    header = f.read()
c = {
    n: int(re.search(rf"#define\s+{n}\s+(0x[0-9A-Fa-f]+|\d+)", header).group(1), 0)
    for n in ("VML_HA", "VML_EP", "VML_FTZDAZ_OFF", "VML_ERRMODE_IGNORE")
}
HA = c["VML_HA"] | c["VML_FTZDAZ_OFF"] | c["VML_ERRMODE_IGNORE"]
EP = c["VML_EP"] | c["VML_FTZDAZ_OFF"] | c["VML_ERRMODE_IGNORE"]
lib = ctypes.CDLL(os.path.join(sys.prefix, "lib", "libmkl_rt.so.2"))
fp = ctypes.POINTER(ctypes.c_float)
lib.vmsSin.argtypes = [ctypes.c_int, fp, fp, ctypes.c_uint64]
lib.vmsSin.restype = None
n = ang.size
share = -(-n // threads)
bounds = [(s, min(n, s + share)) for s in range(0, n, share)]
first = np.empty(n, dtype=np.float32)
barrier = threading.Barrier(len(bounds))


def work(s: int, e: int) -> None:
    barrier.wait()
    lib.vmsSin(e - s, ang[s:].ctypes.data_as(fp), first[s:].ctypes.data_as(fp), HA)


ts = [threading.Thread(target=work, args=b) for b in bounds]
for t in ts:
    t.start()
for t in ts:
    t.join()
ha = np.empty(n, dtype=np.float32)
ep = np.empty(n, dtype=np.float32)
for s, e in bounds:
    lib.vmsSin(e - s, ang[s:].ctypes.data_as(fp), ha[s:].ctypes.data_as(fp), HA)
    lib.vmsSin(e - s, ang[s:].ctypes.data_as(fp), ep[s:].ctypes.data_as(fp), EP)
out = []
for i, (s, e) in enumerate(bounds):
    if np.array_equal(first[s:e], ha[s:e]):
        continue
    out.append(
        {
            "share": i,
            "equals EP": bool(np.array_equal(first[s:e], ep[s:e])),
            "differing": int((first[s:e] != ha[s:e]).sum()),
        }
    )
print(json.dumps({"threads": len(bounds), "deviating shares": out}))
