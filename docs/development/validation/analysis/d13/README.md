# D13 scripts

These scripts produced the measurements in [D13](../../discrepancies.md#d13-mkls-first-parallel-vector-math-call-in-a-process-can-lose-accuracy). They measure PyTorch and Intel MKL without Studio's MKL first-call guard on purpose, so they must not load it. They ran on Linux GPU nodes of a cluster, as CPU-only batch jobs, one fresh process per measurement. In the job script, `<PARTITION>` stands for the partition and `PROJECT` for the project folder; job, node and user names are left out.

| Script | What it measured |
| --- | --- |
| `d13_cos.py` | `sin` and `cos` of the 160M-Beta rotary angles, four calls each, in one fresh process. When a call differs from the last, it saves both and records where, how many elements and how many units in the last place. Options select the order, a warm-up (exact add, parallel `sin`, float32 matrix product) and the thread count; `ATEN_CPU_CAPABILITY` selects PyTorch's kernels. |
| `d13_guard.py` | The guards: a single-threaded `sin` of 1,000 values first, a parallel `sin` first, none, and a 10-share call followed by a 16-share call. |
| `d13_micro.py` | The first attention block's operations on seeded inputs, digested step by step, with no RiboLoop or Studio code. |
| `d13_prepare.py`, `d13_probe.py`, `d13_compare.py` | The gate's rows that moved. `d13_prepare.py` records Studio's own worker requests and the reference requests. `d13_probe.py` reruns one path in a fresh process with SHA-256 digests of every stage, or runs Studio's worker or the gate's reference exactly as Studio and the gate start them. `d13_compare.py` computes each row's value as the gate does and finds the first stage that differs. |
| `d13_first_summary.py` | Counts deviating first and second forwards in a series. |
| `d13_kernels.py` | Compares a deviating share bit for bit with PyTorch forced to each of its kernels, NumPy, and float64 rounded to float32. |
| `d13_round.py` | Recomputes a share under each IEEE rounding mode (none reproduced the deviation). |
| `d13_mkl_modes.py` | Calls standalone MKL's `vmsSin`/`vmsCos` in `VML_HA`, `VML_LA` and `VML_EP` on each deviating share's input slice ([results](../../results/d13/mkl-modes.json)). |
| `d13_mkl_race.py`, `d13_vml_omp.c` | MKL alone, without PyTorch: concurrent first `vmsSin` calls from Python threads and from OpenMP threads. |
| `d13-verify.sbatch` | The verification of #83: Studio's Atlas worker and the gate's reference process, guarded and unguarded alternating in one job. |
| `runner_first_call.py`, `runner-probe.yml.txt` | The first-call test on GitHub-hosted runners, run from a temporary branch since deleted. The workflow is kept as text so that it does not run here. |
