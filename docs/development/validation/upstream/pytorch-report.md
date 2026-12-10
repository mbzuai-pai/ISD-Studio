# Draft report to PyTorch: the first multi-threaded `sin`/`cos` call in a process can return one thread's share at low accuracy, matching MKL's EP mode

*Draft only. Whether and where to post it is the maintainers' decision. It contains no machine or cluster identifiers.*

## Summary

On an x86-64 Linux build of PyTorch 2.9.1 that uses Intel MKL, the first multi-threaded call to `torch.sin` or `torch.cos` in a fresh process sometimes returns one thread's share of the output with much lower accuracy than requested: errors up to about 1.5e-4 in float32, where the normal error is under 2.5e-7. In 11 of the 13 wrong shares we compared, it equals Intel MKL's `vmsSin`/`vmsCos` in `VML_EP` (enhanced performance) mode bit for bit, although PyTorch asks for `VML_HA`; the other two, from a run with `ATEN_CPU_CAPABILITY=default`, match `VML_EP` in about 95% of their values. Later calls in the same process are correct. One small single-threaded call to an MKL function first prevented it in our measurements (0 of 1,200 processes).

## Environment where it was seen

- PyTorch 2.9.1 (`+cu128` wheel), bundled Intel oneAPI MKL 2024.2 (build 20240605), GNU OpenMP, ATen capability AVX512.
- Linux x86-64 (Ubuntu 24.04, glibc 2.39, kernel 6.12), Intel Xeon w7-2495X (Sapphire Rapids), 16 threads, `OMP_DYNAMIC=FALSE`.
- Not seen on Apple silicon (that build has no MKL): 0 of 200 processes.
- Not seen on GitHub-hosted runners with 2 or 4 threads (AMD EPYC 9V74 and 7763, Intel Xeon 6975P-C and Platinum 8573C; MKL 2024.2 on Linux, 2025.3 on Windows): 0 of 7,200 processes. With only 2 to 4 threads that does not show the fault is absent there.

## Reproduce

`first_call_sin.py` (attached) computes 19,264 float32 angles and calls `sin` on them twice, and prints `differs` when the two results differ. Run it in many fresh processes:

```sh
for i in $(seq 1000); do python first_call_sin.py; done | sort | uniq -c
```

We have not recorded a run of this short script on an affected machine. The rates below come from a longer harness that makes the same calls on the same 19,264 angles and records each share. With 16 threads, between 1 in 600 and 7 in 200 fresh processes (0.2% to 3.5%), depending on what the process computes first; with 4 threads, 1 of 1,200; with 2 threads, 0 of 1,200. With the guard below, 0 of 1,200.

## What we measured

| Setting (fresh processes, 16 threads) | First calls deviating |
| --- | --- |
| `sin` first, no guard | 5 of 600 |
| `cos` first, no guard | 1 of 600 |
| One thread | 0 of 600 |
| After an exact parallel `add` (no MKL) | 5 of 600 |
| After one parallel `sin` | 0 of 1,200 |
| After a float32 matrix product (MKL BLAS) | 0 of 600 |
| After one single-threaded `sin` of 1,000 values | 0 of 1,200 |

- Each deviation is one thread's contiguous share of `iter.for_each(..., grain_size = 2048)` (`aten/src/ATen/native/cpu/UnaryOpsKernel.cpp`, lines 722–757 and 836–838). The grain only sets how many threads take part: 19,264 elements go to 10 threads, nine shares of 1,927 and a last of 1,921. Shares of the main thread and of worker threads were both affected.
- The deviating share equals standalone MKL 2024.2's `vmsSin`/`vmsCos` with `VML_EP | VML_FTZDAZ_OFF | VML_ERRMODE_IGNORE` on the same input slice, bit for bit, in 11 of the 13 cases we checked, and the normal values equal `VML_HA`. The other two come from a run with `ATEN_CPU_CAPABILITY=default`: there `VML_EP` matches 1,829 and 1,817 of 1,927 deviating values, and `VML_HA` matches 1,826 and 1,822 of the normal values, for a reason we have not established. `VML_LA` matches none of the deviating values.
- `ATEN_CPU_CAPABILITY=default` did not avoid it (2 of 600), as expected, since `vml.h` (lines 22–23 and 100–157) sends these functions to MKL regardless. With `avx2`, 0 of 600, which at these rates does not show that it avoids it.
- Two processes that deviated in the same share produced bit-identical wrong values.

## Impact we saw

In a model whose rotary-embedding tables are built with `cos`/`sin` at the start of each forward pass, the wrong share propagated through a deep recurrent network and changed results well beyond float32 noise (for example a sparse-autoencoder feature track by 0.29, on a feature whose peak is 4.23). Every fresh worker process is exposed once.

## Workaround

One single-threaded MKL call before any model code, for example `torch.sin(torch.arange(1000, dtype=torch.float32))`: with fewer than 2,048 elements, PyTorch does not split it between threads. Each kind of earlier MKL call we tested protected (a single-threaded `sin`, a parallel `sin` and a float32 matrix product). That points to MKL's first-use initialisation rather than to PyTorch, but it has not been reproduced without PyTorch.

## Suggested fix

Initialise MKL's vector-math library once, on one thread, before the first parallel `vml::v*` call (for example in `at::init_num_threads` or on first use of `vml.h`), or report the issue to Intel (draft attached separately).
