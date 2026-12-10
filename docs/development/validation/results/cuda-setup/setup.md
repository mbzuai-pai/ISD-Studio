# CUDA install by Studio's provider setup (#75)

The first install of PyTorch's CUDA build by Studio's own setup on a real GPU. It verifies [#75](https://github.com/mbzuai-pai/ISD-Studio/pull/75), the fix for [D12](../../discrepancies.md#d12-provider-setup-installs-cpu-only-pytorch).

## What ran

- **Code.** #75 at `ec04f1f`, fetched again just before the run. The gate's two files (`packaging/check_scientific_validation.py` and `check_scientific_reference.py`) were replaced with those of #68 (`94530ba`), so the gate has the D11 rule. #75 does not change those files; they are byte-identical to `main` after #68. #75 later moved to `370ce9c`, which merges `main` (#68 and #73) and leaves #75's setup code, locks, scripts and docs unchanged. #73's request validation was not run here.
- **Machine.** NVIDIA RTX 5000 Ada Generation, driver 570.195.03, compute capability 8.9; Intel Xeon w7-2495X; Linux. Each job had 16 CPUs with `OMP_NUM_THREADS=16`, one GPU and 48 GB. uv 0.13.13.
- **Isolation from the earlier environment.** A new work folder held the data folder, uv's cache and every other cache. The provider environment built by hand for the earlier CUDA runs was not read or changed.
- **Placeholders.** In the logs and scripts, `<WORK>` stands for the work folder, `<checkout>` for the Studio checkout and `<project>` for the project folder; the scripts read the last from `PROJECT`. `<PARTITION>` stands for the cluster partition, whose name is withheld, and job, node and user names are left out.

| Job | What | Duration |
| --- | --- | --- |
| Job 1 | #75's `packaging/verify_cuda_setup.sh`, unchanged ([log](logs/verify-cuda-setup-job.txt), [submission](logs/submit-verify-cuda-setup.sh)) | 62 min |
| login node | A CUDA wheelhouse made with Studio's `--riboloop-wheelhouse` (through `verify_airgapped_setup.py prepare`) ([log](logs/wheelhouse-login-node.txt), [script](logs/wheelhouse-login-node.sh)) | 343 s |
| Job 2 | A running service across build switches, and setup from the login-node wheelhouse without network ([log](logs/service-and-offline-job.txt), [script](logs/service-and-offline-job.sbatch)) | 3 min |

## Results

| Check | Result |
| --- | --- |
| Status before setup | `recommended_build: "cuda"`, `nvidia_gpu.usable: true`, and a `cpu_setup_command` |
| Clean setup | Chose the CUDA build by itself, showed the consent text below, and installed it in **123 s**. Post-install check: `cuda_available: true`, GPU result 4.8e-7 from the CPU's |
| Installed size | **7.12 GB** (apparent size; stated "about 7.1 GB"). `du -sh` shows 4.7G, the blocks Lustre allocates |
| Prediction on the GPU (Python API, step 6) | device `cuda`, `NVIDIA RTX 5000 Ada Generation`, torch `2.9.1+cu128`, top tRNA at 0.9999953508 |
| Release gate, CPU and CUDA, setup-made environment | **exit 0**: 643 checks, 610 passed, 0 failed, 0 known, 33 characterisations, none not run; 35.1 min ([ledger](results.md)) |
| Setup again | Kept `2.9.1+cu128` and installed nothing |
| Switch to CPU (`--torch cpu`) | 54 s. Status: `gpu_unused: true`, `switch_to: "cuda"`, and the switch command. Setup again kept the CPU build and printed that command |
| Switch back (`--torch cuda`) | 25 s, from uv's cache |
| Running service, CUDA build | `GET /devices`: `cpu`, `cuda`; torch `2.9.1+cu128`. A prediction submitted through the service with `--device cuda` ran on the GPU |
| Same service after the switch to CPU | `GET /devices`: `cpu` only; torch `2.9.1+cpu`. A `cuda` submission was refused: HTTP 422 "Device cuda is unavailable. Choose from cpu." A `cpu` prediction gave the same top score |
| Same service after the switch back | `GET /devices`: `cpu`, `cuda`; torch `2.9.1+cu128`. A `cuda` prediction ran on the GPU again |
| Unauthenticated `GET /devices` | HTTP 401 |
| Wheelhouse, in the job (step 9a) and on the login node | 46 files, 4.11 GB each. Same lock SHA-256 (`b8b327ca…`) as the online install |
| Setup without network, from the in-job wheelhouse (step 9b) | Passed. Upstream prediction difference 5.1e-13; GPU embedding 1.5e-6 from the CPU's (limit 2e-4) |
| Setup without network, from the login-node wheelhouse, empty uv cache | Passed in 73 s, with the same two results. Record: `"source": "wheelhouse"`, post-install check passed |

Every prediction above gave tRNA at 0.9999953508377075.

## Consent text

The clean setup, before anything was fetched. The first line is the licence question, which `yes` answered:

```text
Optional RiboLoop provider for noncommercial use.
Code: PolyForm Noncommercial 1.0.0 — https://github.com/mbzuai-pai/RiboLoop/blob/bd1ad93d4de5a097b64aa46cebdc2d6a2283153c/LICENSE
Model and head: CC BY-NC 4.0 — https://huggingface.co/mbzuai-pai-lab/RiboLoop-FM-10M-Alpha-Base and https://huggingface.co/mbzuai-pai-lab/RiboLoop-Heads
Installation downloads the upstream runtime, PyTorch (setup shows which build and its size before fetching it), one checkpoint and one head.
Download these separately licensed resources? [y/N]
PyTorch build: PyTorch 2.9.1 with CUDA 12.8.
Why: Found the NVIDIA RTX 5000 Ada Generation with NVIDIA driver 570.195.03, which supports Studio's CUDA build (CUDA 12.8).
Size: about 4.1 GB to download, about 7.1 GB once installed (PyTorch, Transformers, the RiboLoop runtime and their dependencies, from the PyTorch and Python package indexes and GitHub).
The CPU build instead: about 237 MB to download, about 869 MB once installed.
The CUDA build includes NVIDIA's CUDA libraries (CUDA runtime, cuBLAS, cuDNN, NCCL and others), which NVIDIA licenses under its own terms: the CUDA Toolkit licence (https://docs.nvidia.com/cuda/eula/index.html) and the cuDNN licence (https://docs.nvidia.com/deeplearning/cudnn/latest/reference/eula.html). Installing them means accepting those terms. Studio does not include or redistribute them.
Install the CUDA build? [y = yes / c = the CPU build instead / N = cancel]
```

The switch to the CPU build (after the same licence lines):

```text
PyTorch build: PyTorch 2.9.1, CPU only.
Why: You chose the CPU build. The NVIDIA RTX 5000 Ada Generation is not used.
Size: about 237 MB to download, about 869 MB once installed (PyTorch, Transformers, the RiboLoop runtime and their dependencies, from the PyTorch and Python package indexes and GitHub).
The CUDA build instead: about 4.1 GB to download, about 7.1 GB once installed, for the NVIDIA RTX 5000 Ada Generation.
Installed now: PyTorch 2.9.1+cu128. Setup builds the new environment first and removes the old one only once the new one works.
Install PyTorch 2.9.1, CPU only? [y/N]
```

Setup from a wheelhouse, without network:

```text
PyTorch build: PyTorch 2.9.1 with CUDA 12.8.
Why: The wheelhouse holds the CUDA build. Found the NVIDIA RTX 5000 Ada Generation with NVIDIA driver 570.195.03, which supports Studio's CUDA build (CUDA 12.8).
Source: the wheelhouse <WORK>/wheelhouse-login; nothing is downloaded. It takes about 7.1 GB once installed.
```

The NVIDIA licence lines follow, as above, without the last sentence.

## Record after the clean setup

`torch-build.json` in the provider environment:

```json
{
 "build": "cuda",
 "torch": "2.9.1+cu128",
 "cuda": "12.8",
 "reason": "Found the NVIDIA RTX 5000 Ada Generation with NVIDIA driver 570.195.03, which supports Studio's CUDA build (CUDA 12.8).",
 "warning": null,
 "gpu": {"name": "NVIDIA RTX 5000 Ada Generation", "driver": "570.195.03", "compute_capability": "8.9", "index": 0, "bus_id": "00000000:55:00.0"},
 "verified": {"torch": "2.9.1+cu128", "cuda": "12.8", "cuda_available": true, "difference": 4.76837158203125e-07, "device": "NVIDIA RTX 5000 Ada Generation", "device_index": 0, "compute_capability": "8.9"},
 "lock": "linux-x86_64-cuda.txt",
 "lock_sha256": "b8b327ca16955b25090e604c94183a5fc907dd9c5f45e03aa724304d3c17aae6",
 "source": "package indexes"
}
```

The record of the setup without network is the same, apart from `"source": "wheelhouse"` and a reason that begins "The wheelhouse holds the CUDA build."

## Sizes

| Item | Measured | Setup's statement |
| --- | --- | --- |
| Provider environment, CUDA build | 7,119,962,858 bytes apparent (5.73 GB allocated on Lustre) | about 7.1 GB once installed |
| Of which `nvidia/` and `torch/` | 4.57 GB and 1.73 GB | – |
| CUDA wheelhouse (packages) | 46 files, 4.11 GB | about 4.1 GB to download |
| Work folder after both jobs | 34 GB apparent, 30 GB allocated. It holds two wheelhouses, two offline environments and their uv caches. | about 40 GB free needed |

After the clean setup, 18,708 of the provider environment's 19,928 files were hard links into uv's cache, which was on the same file system. The setup-made data folder, including the gate's resources, is 11.5 GB apparent.

## Without network

Both offline installs ran under `unshare -rn`, an unprivileged network namespace. The node allows it without sudo.
- **Interfaces.** Inside, the only interface was `lo`.
- **Negative control.** `probe.py blocked` failed to reach 1.1.1.1:443 with `ENETUNREACH`. From inside, curl could not resolve `pypi.org` (exit 6); outside, it got HTTP 200.
- **What strace recorded.** `strace -f -e trace=connect` covered each offline install, from setup to the predictions. It recorded three `connect()` calls, all to the local Unix socket `/tmp/nvidia-mps/control`, which CUDA probes for MPS and which did not exist. There was no IP connection attempt.
- **Fresh caches for the second install.** The login-node wheelhouse was installed with a new data folder and an empty uv cache. So nothing could come from the online install's cache. uv unpacked the wheels into that new cache and hard-linked 18,708 of the environment's 20,940 files from it. Together, the environment and the cache take 5.68 GB allocated, 137 MB more than the environment alone.

## Release gate against the hand-built environment

Compared row by row with the last gate run on the hand-built environment ([cuda-rerun](../cuda-rerun/results.md), Studio at `c60eca7`):
- **CUDA rows.** Every CUDA row of the embeddings, prediction and Atlas areas has the same status. 579 of the 588 shared rows have identical measured values.
- **Status changes.** Five rows changed status: the five CPU rows that failed in that run ([D13](../../discrepancies.md#d13-mkls-first-parallel-vector-math-call-in-a-process-can-lose-accuracy)). Here they pass, with the values of the first CUDA run.
- **Other changed values.** One passing CPU embedding row and two Lead 1 characterisation rows differ from that run. They also equal the first run's values.
- **Probe rows.** The comparison rows are #71's, so their names and count differ (6 rows instead of 4).

## Not covered

- An NVIDIA driver older than branch 525: the nodes have 570.195.03, so the older-driver path could not be tested.
- GPUs of another compute capability, several GPUs in one machine, AMD or Intel GPUs, Linux on ARM, Windows.
- #73's changes in `370ce9c`. They change request checking, not setup.
