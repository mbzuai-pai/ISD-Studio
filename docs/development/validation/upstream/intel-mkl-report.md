# Draft report to Intel oneMKL: through PyTorch, concurrent first `vmsSin`/`vmsCos` calls in a process can return `VML_EP` results although `VML_HA` is requested

*Draft only. Whether and where to post it is the maintainers' decision. It contains no machine or cluster identifiers.*

## Summary

Seen through PyTorch, and not yet reproduced with MKL alone (see below). When PyTorch's threads make a process's first MKL vector-math calls at the same time (`vmsSin` or `vmsCos` with `VML_HA | VML_FTZDAZ_OFF | VML_ERRMODE_IGNORE`, each thread on its own contiguous slice), one thread's result sometimes comes back with much lower accuracy. In 11 of the 13 cases we compared, it equals the same call in `VML_EP` mode bit for bit. Later calls are correct. Each kind of earlier MKL call we tested prevented it.

## Where it was seen

Through PyTorch 2.9.1 on Linux x86-64, which bundles oneMKL 2024.2 (build 20240605) and calls `vmsSin`/`vmsCos` once per OpenMP thread with `VML_HA | VML_FTZDAZ_OFF | VML_ERRMODE_IGNORE` (PyTorch's `aten/src/ATen/cpu/vml.h`). Intel Xeon w7-2495X, 16 threads, GNU OpenMP. Affected: between 1 in 600 and 7 in 200 fresh processes (0.2% to 3.5%), depending on what the process computes first. With one thread, 0 of 600; with 4 threads, 1 of 1,200; with 2 threads, 0 of 1,200.

## Evidence that the results are EP's

We installed the standalone `mkl==2024.2.0` wheel (same build, 20240605) and called `vmsSin`/`vmsCos` through `libmkl_rt` on exactly the input slice of each deviating share, at the same offset, with the mode constants from `mkl_vml_defines.h` (`VML_LA` 0x1, `VML_HA` 0x2, `VML_EP` 0x3, `VML_FTZDAZ_OFF` 0x140000, `VML_ERRMODE_IGNORE` 0x100):

For each mode, how many values of the share equal standalone MKL's output:

| Mode | 11 shares: deviating values | 11 shares: normal values | 2 shares, PyTorch's scalar kernels forced: deviating values | Same 2: normal values |
| --- | --- | --- | --- | --- |
| EP | all, bit for bit | none in 9; 32 and 1 in two\* | 1,829 and 1,817 of 1,927 | none |
| HA | none in 9; 32 and 1 in two\* | all, bit for bit | none | 1,826 and 1,822 of 1,927 |
| LA | none in 9; 32 and 1 in two\* | 1,292 to 1,732 per share | none | 1,436 and 1,441 |

\* In those two shares (32 of 1,927 values and 1 of 1,921), the deviating and normal results are the same value.

The two shares that do not match exactly come from a run with `ATEN_CPU_CAPABILITY=default`. There even the normal values differ from standalone `VML_HA` in about 5% of elements, so that run's MKL results do not match the standalone library exactly, for a reason we have not established.

Errors in the deviating shares reach about 1.5e-4 in float32 (normal: under 2.5e-7).

## What prevents it

In fresh processes with 16 threads (PyTorch front end): one single-threaded `vmsSin` call first, 0 of 1,200; one parallel call first, 0 of 1,200; a float32 `sgemm` first, 0 of 600; an operation that does not enter MKL first, 5 of 600 (no protection). Each kind of earlier MKL call we tested protected; we have not tested others.

## Not yet reproduced without PyTorch

With the standalone `mkl==2024.2.0` wheel, its sequential threading layer and Python threads calling `vmsSin` through ctypes, released together by a barrier, each thread making the process's first VML call on its own share, it did not reproduce: 0 of 2,400 fresh processes at 10 and 16 threads. A closer reproducer, in which OpenMP threads make the first calls with MKL's GNU threading layer as PyTorch does (`../analysis/d13/d13_vml_omp.c`), was written but not yet run. A report should wait for it, or say that it is seen only through PyTorch.

## Request

Please make the first use of VML thread-safe with respect to the accuracy mode passed to `vms*` functions, or document that a process must initialise VML on one thread before calling it concurrently.
