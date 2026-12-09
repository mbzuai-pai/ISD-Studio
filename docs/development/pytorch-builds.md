# PyTorch builds for the RiboLoop provider

Provider setup chooses the PyTorch build for the machine ([issue #69](https://github.com/mbzuai-pai/ISD-Studio/issues/69), validation finding D12). Before this, setup installed the CPU-only build on every system (`uv pip install --torch-backend cpu`), so on Linux and Windows Studio could never use an NVIDIA GPU. `providers/torch_build.py` decides and describes; `providers/riboloop.py` installs, verifies, records and reports.

## The choice

| System | Build | Condition |
| --- | --- | --- |
| macOS (Apple Silicon) | PyTorch's standard build (CPU and MPS) | always; `--torch cuda` is refused |
| Linux x86_64, Windows x86_64 | CUDA: PyTorch 2.9.1 `+cu128` | an NVIDIA GPU of compute capability 7.0 or newer and a driver of 570.124.06 or newer (Linux) or 572.61 or newer (Windows) |
| Linux aarch64 | CUDA: PyTorch 2.9.1 `+cu128` | as above, compute capability 8.0 or newer |
| any of these | CPU: PyTorch 2.9.1 `+cpu` | otherwise, or when the user chooses it |

- **Explicit backend.** Setup passes `--torch-backend cu128` or `--torch-backend cpu` to uv. It never uses `--torch-backend auto`: uv's automatic choice can also pick ROCm or XPU builds, which Studio does not use, and it cannot be shown to the user before it installs. AMD and Intel GPUs get the CPU build. The reason text and the status `note` say that this version uses only NVIDIA GPUs (CUDA) and Apple GPUs.
- **One CUDA build.** cu128 is the build the CUDA validation run used ([#68](https://github.com/mbzuai-pai/ISD-Studio/pull/68)). Pascal GPUs (compute capability 6.x), which only PyTorch's cu126 build supports, get the CPU build.
- **Driver.** The cu128 wheels depend on the CUDA 12.8 Update 1 runtime (`nvidia-cuda-runtime-cu12==12.8.90`). The minimums are the drivers NVIDIA lists for that release in the [CUDA Toolkit release notes](https://docs.nvidia.com/cuda/cuda-toolkit-release-notes/index.html), table "Corresponding Driver Versions": 570.124.06 for Linux, 572.61 for Windows. NVIDIA's minor version compatibility would let CUDA 12.x run on drivers from 525. Studio does not rely on that, because no CUDA run has used such a driver. When the driver is older, the reason names the version needed and setup installs the CPU build.
- **Compute capability.** These are the architectures PyTorch v2.9.1 builds cu128 for:
    - Linux x86_64 (`.ci/manywheel/build_cuda.sh`) and Windows (`.ci/pytorch/windows/cuda128.bat`): 7.0, 7.5, 8.0, 8.6, 9.0, 10.0 and 12.0;
    - Linux aarch64 (`.ci/aarch64_linux/aarch64_ci_build.sh`): 8.0, 9.0, 10.0 and 12.0.

    A GPU runs machine code built for its own major version and an equal or lower minor version, so 8.6 covers 8.9 (Ada) and 12.0 covers 12.1.
- **Detection.** Setup runs `nvidia-smi --query-gpu=name,driver_version,compute_cap --format=csv,noheader`. Drivers older than about 510 do not know `compute_cap`, so setup asks again without it; an unknown capability is then left to the check after installation. Without `nvidia-smi` there is no NVIDIA driver. When `nvidia-smi` fails, for example because the driver is not loaded, setup installs the CPU build and says how to repair the driver.
- **Several GPUs.** The CUDA build is chosen if any listed GPU qualifies, and the reason names that GPU. Studio's `cuda` device is CUDA device 0, which is not always the first GPU in `nvidia-smi`'s list.

## Sizes

`packaging/measure_torch_downloads.py` measures every system and build. It resolves the provider's pinned requirements with uv for that platform, exactly as setup installs them, and adds up the file sizes the indexes record, or the `Content-Length` where they record none. It reads each wheel's zip index with HTTP range requests for the space the wheel takes once installed, so nothing large is downloaded. The results are `DOWNLOAD_BYTES` and `INSTALLED_BYTES` in `torch_build.py`. Setup shows them before downloading, and a test requires an entry for every supported system and build. Rerun the script whenever a pin, the CUDA build or the RiboLoop revision changes.

Download sizes (and installed sizes) of everything setup installs in the provider environment:

| System | CPU build | CUDA build |
| --- | --- | --- |
| macOS (Apple Silicon) | 122 MB (498 MB installed) | – |
| Linux x86_64 | 236 MB (868 MB installed) | 4.1 GB (7.1 GB installed) |
| Linux ARM (aarch64) | 155 MB (605 MB installed) | 3.7 GB (6.2 GB installed) |
| Windows x86_64 | 156 MB (577 MB installed) | 2.9 GB (4.7 GB installed) |

The CUDA build on Linux brings 15 `nvidia-*` wheels and Triton; the largest are cuDNN (0.71 GB), cuBLAS (0.59 GB), NCCL (0.32 GB) and cuSPARSELt (0.29 GB). The Windows CUDA wheel carries its CUDA libraries inside the PyTorch wheel.

## Setup

`--install-riboloop` takes `--torch auto|cpu|cuda` (default `auto`) and `--wheelhouse FOLDER`. `--model-resources` and `--atlas-resources` create the environment when it is missing, with the same choice and consent and the default `auto`.

1. **New environment.** After the licence question, setup prints the build, the reason, the download and installed size, and for the CUDA build the CPU build's size and NVIDIA's licence terms, then asks `Install the CUDA build? [y = yes / c = the CPU build instead / N = cancel]`, or `[y/N]` for the CPU or macOS build. It creates the environment (`uv venv --python 3.11`), installs with the explicit backend, and runs the installed PyTorch once. For the CUDA build, that run must see the GPU and compute a 2 × 2 product on it. Otherwise setup removes the environment and fails with the reason and the command that installs the CPU build.
2. **Existing environment.** Setup keeps the installed build and asks nothing, unless `--torch` names the other build. When a usable NVIDIA GPU sits next to an installed CPU build, it prints the command that switches. It never switches on its own.
3. **Switch.** `--torch cuda` or `--torch cpu` against the other installed build shows the same information and asks first. It moves the old environment aside (`<revision>.previous`), builds the new one, and deletes the old one only after the new one passed its check. On any failure or interrupt it puts the old one back.
4. **Record.** After the check, setup writes `torch-build.json` in the environment folder. Environments from earlier Studio versions have no record. The status then says they were installed when Studio used the CPU build everywhere, or, on macOS, that the build is the same as now.

```json
{
 "build": "cuda",
 "torch": "2.9.1+cu128",
 "cuda": "12.8",
 "reason": "Found the NVIDIA RTX 5000 Ada Generation with NVIDIA driver 570.195.03, which Studio's CUDA build (CUDA 12.8) supports.",
 "gpu": {"name": "NVIDIA RTX 5000 Ada Generation", "driver": "570.195.03", "compute_capability": "8.9"},
 "verified": {"torch": "2.9.1+cu128", "cuda": "12.8", "cuda_available": true, "check": 8.0, "device": "NVIDIA RTX 5000 Ada Generation", "compute_capability": "8.9"},
 "source": "package indexes"
}
```

## Status, device list and provenance

`GET /providers/riboloop` (the desktop's `riboloop_status`) gains a `torch` object. It reads the installed version from the environment's `torch-*.dist-info` folder name, so it imports nothing. It asks `nvidia-smi` at most once a minute.

| Field | Value |
| --- | --- |
| `installed` | whether the provider environment has PyTorch |
| `build` | `"cuda"`, `"cpu"` or null (not installed). On macOS the standard build is `"cpu"`; `label` says it also uses the Apple GPU. |
| `version` | the installed version with its local label, for example `"2.9.1+cu128"`, `"2.9.1+cpu"` or `"2.9.1"` (macOS) |
| `label` | for display, for example `"PyTorch 2.9.1 with CUDA 12.8"`, `"PyTorch 2.9.1, CPU only"`, `"PyTorch 2.9.1 for macOS (CPU and Apple GPU)"` |
| `reason` | why the installed build was chosen: setup's sentence, or, for an environment from an earlier Studio, that Studio then installed the CPU build everywhere (on macOS: that it is the same standard build) |
| `recommended_build`, `recommended_reason` | what setup would choose on this machine now |
| `nvidia_gpu` | null, or `{"name", "driver", "compute_capability", "usable", "problem"}` for the GPU the CUDA build would use, or else the first one listed. `problem` says why it cannot be used, for example the driver version needed. |
| `gpu_unused` | true when a usable NVIDIA GPU is present and the CPU build is installed |
| `switch_to`, `switch_command`, `switch_download` | the other build when switching is possible (CPU to CUDA only with a usable GPU; CUDA to CPU always), the exact command (`… --install-riboloop --torch cuda`), and its size |
| `cpu_setup_command` | before setup, when it would choose CUDA: the command that installs the CPU build instead |
| `note` | when no NVIDIA GPU was found: the sentence that only NVIDIA and Apple GPUs are used in this version |

Example, a Linux machine whose CPU build predates its GPU:

```json
{
 "installed": true, "build": "cpu", "version": "2.9.1+cpu", "label": "PyTorch 2.9.1, CPU only",
 "reason": "Installed by an earlier version of Studio, which installed the CPU build on every system.",
 "recommended_build": "cuda",
 "recommended_reason": "Found the NVIDIA RTX 5000 Ada Generation with NVIDIA driver 570.195.03, which Studio's CUDA build (CUDA 12.8) supports.",
 "nvidia_gpu": {"name": "NVIDIA RTX 5000 Ada Generation", "driver": "570.195.03", "compute_capability": "8.9", "usable": true, "problem": null},
 "gpu_unused": true, "switch_to": "cuda",
 "switch_command": "'/path/to/python' -m isd_studio.runtime --install-riboloop --torch cuda",
 "switch_download": "about 4.1 GB to download, about 7.1 GB once installed",
 "cpu_setup_command": null, "note": null
}
```

`GET /devices` adds `torch`, the installed version. Embedding and prediction results, and probe training results (which include their embedding metadata), add `device_name` (the GPU's name for `cuda`, `Apple Metal (MPS)`, or `CPU`) and `torch` (the installed version) next to `device` and `runtime_revision`. Atlas runs its own worker and is unchanged.

## Without network access

`--riboloop-wheelhouse FOLDER --torch cpu|cuda [--target macos-arm64|linux-x86_64|linux-aarch64|windows-amd64]` prepares an installation for a computer without network access:

- It resolves the pinned requirements for the target with uv (`pylock.toml`).
- It downloads every wheel and checks the SHA-256 that the lock records. It resumes an interrupted download when the server states the file's size, downloads GitHub's generated source archive whole each time, and keeps complete files across runs.
- It builds the RiboLoop wheel from the pinned source archive.
- It writes `riboloop-wheelhouse.json` with the RiboLoop revision, the target, the build and every file's SHA-256.

`--install-riboloop --wheelhouse FOLDER` refuses a wheelhouse made for another RiboLoop revision or another kind of computer, and any file whose hash differs. It then installs offline: `uv venv --offline`, then `uv pip install --offline --no-index --find-links FOLDER`. The CUDA build still needs a usable GPU there. The checkpoint and head are copied into the data folder by hand. Setup skips any resource whose files are all present, and without network access it names the folder that is missing. uv and Python 3.11 must already be on that computer.

`packaging/verify_airgapped_setup.py` tests this inside the network isolation of `packaging/offline/`. `prepare` makes a wheelhouse with Studio's own command and copies the pinned checkpoint and head. `install`, run inside the isolation with a new data folder, runs setup from the wheelhouse and one prediction, and compares the prediction with the independent upstream calculation (`check_riboloop_reference.py`).

Run on 2026-12-10 on macOS 15.7 (Apple M4 Max) with the CPU build:

- The wheelhouse held 28 packages (0.12 GB, as measured above), plus the checkpoint and head.
- The negative control (`probe.py denied`) was refused with `EPERM`, and the denial log recorded it, so this Mac keeps the log.
- In `expect-none`, setup from the wheelhouse and the prediction passed: top label tRNA at 0.999995351, 3.4e-12 from the upstream calculation.
- The denial log recorded no attempt by Python: with the log working, that shows that no connection was attempted, not only that none was needed.

The RiboLoop source archive in that wheelhouse was a copy fetched earlier with `curl`, identical to the lock's SHA-256. The download itself was exercised before the resume fix, against GitHub archives that broke off about 1 MB in. Not run: Linux (`linux-netns.sh` needs sudo), Windows, and a CUDA wheelhouse.

## Package checks

PyTorch and NVIDIA's libraries reach a user's computer only through provider setup. `collect_notices.py` refuses `torch`, `nvidia` and `triton` modules in the frozen service, and `inspect_package.py` refuses them in installed paths. `inspect_package.py` also refuses CUDA libraries by file name (`libcudart`, `libcudnn`, `cublas64_12.dll`, `libnccl` and the rest of `CUDA_LIBRARY`), and any native library the notices do not cover, as before.

## Verifying a real CUDA install

CI has no GPU. `packaging/verify_cuda_setup.sh` runs the whole check as one Slurm job on a Linux node with an NVIDIA GPU. It needs only SSH and Slurm: no sudo, no `python3-venv` (uv installs Python 3.11 itself), and internet access on the compute node. Answering yes to its prompts accepts the RiboLoop, CC BY-NC 4.0 and NVIDIA terms that setup shows.

Once, on the login node:

```sh
curl -LsSf https://astral.sh/uv/install.sh | sh
git clone https://github.com/mbzuai-pai/ISD-Studio.git isd-d12
cd isd-d12
git checkout COMMIT
```

Then submit from the checkout, with your cluster's partition and account options. `WORK` must be a new folder with about 40 GB free:

```sh
WORK=/scratch/path/isd-d12-work sbatch --partition=PARTITION packaging/verify_cuda_setup.sh
```

The job asks for one GPU, 8 CPUs, 48 GB and 4 hours; override any of them on the `sbatch` line. Its log is `slurm-JOBID.out`, with one `== ` heading per step:

1. **GPU and driver**, as `nvidia-smi` reports them, and the Studio commit.
2. **Studio's environment** (`uv sync`; uv fetches Python 3.11 if needed).
3. **Provider status before setup.** Expect `recommended_build: "cuda"`, `nvidia_gpu.usable: true` and a `cpu_setup_command`.
4. **Clean setup**, which chooses the build itself (`--install-riboloop`, answering yes). The job prints the time it took, `torch-build.json` and the environment's size, and stops unless the record says `"build": "cuda"`. The record's `verified` part is the post-install check: the installed PyTorch computed on the GPU.
5. **The gate's resources**, the same commands as in the [validation report](validation/README.md#rerun-the-validation).
6. **The device list and a prediction on the GPU.** The prediction must report device `cuda`, the GPU's name as `device_name` and `torch` ending in `+cu128`.
7. **The release gate on CPU and CUDA**, using the environment setup made; nothing is built by hand. The ledger is in `WORK/gate/results.md`. A failing gate does not stop the job.
8. **Keeping and switching.** Setup again keeps the CUDA build and downloads nothing new. `--torch cpu` switches, after which the status shows `gpu_unused: true` and a `switch_command`. Setup again keeps the CPU build and prints that command, and `--torch cuda` switches back.
9. **Air-gapped setup from a CUDA wheelhouse.** `verify_airgapped_setup.py prepare` makes the wheelhouse. Then `install` runs in an unprivileged network namespace (`unshare -rn`), whose only interface is loopback, after a negative control (`probe.py blocked`) shows that a connection from inside fails. `install` runs setup from the wheelhouse, a prediction compared with the upstream calculation, and an embedding on the GPU within 2e-4 of the CPU's. Where `strace` is installed, the job records every `connect` call and fails on any IP connection attempt. Where the node does not allow unprivileged namespaces, the step says it was not run; it then needs `packaging/offline/linux-netns.sh` and sudo.

Report steps 1, 4 (time, size and record), 6 and 9, and the gate ledger. Delete `WORK` afterwards. Windows with the CUDA build has not been run anywhere yet.
