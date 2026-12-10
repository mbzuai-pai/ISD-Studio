# Draft report to Intel oneMKL: concurrent first `vmsSin`/`vmsCos` calls in a process can run in VML_EP mode although VML_HA is requested

*Draft only. Whether and where to post it is the maintainers' decision. It contains no machine or cluster identifiers.*

## Summary

When several threads make a process's first MKL vector-math calls at the same time (`vmsSin` or `vmsCos` with `VML_HA | VML_FTZDAZ_OFF | VML_ERRMODE_IGNORE`, each thread on its own contiguous slice), one thread's result sometimes equals the same call in `VML_EP` mode bit for bit. Later calls are correct. If any MKL call has completed earlier in the process, on one thread, it does not happen.

## Where it was seen

Through PyTorch 2.9.1 on Linux x86-64, which bundles oneMKL 2024.2 (build 20240605) and calls `vmsSin`/`vmsCos` once per OpenMP thread with `VML_HA | VML_FTZDAZ_OFF | VML_ERRMODE_IGNORE` (PyTorch's `aten/src/ATen/cpu/vml.h`). Intel Xeon w7-2495X, 16 threads, GNU OpenMP. About 0.2–1% of fresh processes were affected; one thread first: never.

## Evidence that it is the EP mode

We installed the standalone `mkl==2024.2.0` wheel (same build, 20240605) and called `vmsSin`/`vmsCos` through `libmkl_rt` on exactly the input slice of each deviating share, at the same offset, with the mode constants from `mkl_vml_defines.h` (`VML_LA` 0x1, `VML_HA` 0x2, `VML_EP` 0x3, `VML_FTZDAZ_OFF` 0x140000, `VML_ERRMODE_IGNORE` 0x100):

| Mode | The 11 deviating shares | Normal shares |
| --- | --- | --- |
| HA | 0 elements equal | equal bit for bit |
| LA | 0 equal | partly equal |
| EP | equal bit for bit | 0 equal |

Errors in the deviating shares reach about 1.5e-4 in float32 (normal: under 2.5e-7).

## What prevents it

In fresh processes with 16 threads (PyTorch front end): one single-threaded `vmsSin` call first, 0 of 1,200; one parallel call first, 0 of 1,200; a float32 `sgemm` first, 0 of 600; an operation that does not enter MKL first, 5 of 600 (no protection).

## Not yet reproduced without PyTorch

With the standalone `mkl==2024.2.0` wheel, its sequential threading layer and Python threads calling `vmsSin` through ctypes, released together by a barrier, each thread making the process's first VML call on its own share, it did not reproduce: 0 of 2,400 fresh processes at 10 and 16 threads. A closer reproducer, in which OpenMP threads make the first calls with MKL's GNU threading layer as PyTorch does (`../analysis/d13/d13_vml_omp.c`), was written but not yet run. A report should wait for it, or say that it is seen only through PyTorch.

## Request

Please make the first use of VML thread-safe with respect to the accuracy mode passed to `vms*` functions, or document that a process must initialise VML on one thread before calling it concurrently.
