# PyTorch builds for the RiboLoop provider

Provider setup chooses the PyTorch build for the machine ([issue #69](https://github.com/mbzuai-pai/ISD-Studio/issues/69), validation finding D12). Before this, setup installed the CPU-only build on every system (`uv pip install --torch-backend cpu`), so on Linux and Windows Studio could never use an NVIDIA GPU. `providers/torch_build.py` decides, describes and checks; `providers/riboloop.py` installs, verifies, records and reports.

## The choice

| System | Build | Condition |
| --- | --- | --- |
| macOS (Apple Silicon) | PyTorch's standard build (CPU and MPS) | always; `--torch cuda` is refused |
| Linux x86_64, Windows x86_64 | CUDA: PyTorch 2.9.1 `+cu128` | an NVIDIA GPU of compute capability 7.0 or newer, with a driver of branch 525 or newer |
| Linux aarch64 | CUDA: PyTorch 2.9.1 `+cu128` | as above, compute capability 8.0 or newer |
| any of these | CPU: PyTorch 2.9.1 `+cpu` | otherwise, or when the user chooses it |

- **Studio chooses.** Setup reads `nvidia-smi` and installs the lock of the build it chose; it never lets uv choose (`--torch-backend auto` can also pick ROCm or XPU builds, which Studio does not use, and cannot be shown before it installs). AMD and Intel GPUs get the CPU build, and the reason and the status `note` say that this version uses only NVIDIA GPUs (CUDA) and Apple GPUs.
- **One CUDA build.** cu128 is the build the CUDA validation run used ([#68](https://github.com/mbzuai-pai/ISD-Studio/pull/68)). Pascal GPUs (compute capability 6.x), which only PyTorch's cu126 build supports, get the CPU build.
- **Driver.** The minimum is NVIDIA's minimum for CUDA 12 minor version compatibility: driver branch 525 or newer, from [Table 1 of NVIDIA's minor version compatibility page](https://docs.nvidia.com/deploy/cuda-compatibility/minor-version-compatibility.html) (last updated 2026-11-11, read 2026-12-10). It is one branch for Linux, Windows and WSL 2.
    - The cu128 wheels need the CUDA 12.8 Update 1 runtime (`nvidia-cuda-runtime-cu12==12.8.90`). Minor version compatibility runs that on older 12.x drivers, except for code the driver must compile from PTX.
    - PyTorch's cu128 wheels carry machine code for every architecture they list and no PTX.
    - The check after installation, that PyTorch computes on the GPU, is what decides.
    - With an older driver, the reason names the branch needed and setup installs the CPU build. An explicit `--torch cuda` still proceeds, with a warning in the consent text and the record, and keeps the CUDA build only if the check passes.
- **WSL 2.** WSL uses the Windows driver; `nvidia-smi` there (`/usr/lib/wsl/lib/nvidia-smi`) reports the Windows driver number. The reason says so, and the same branch applies.
- **Compute capability.** These are the architectures PyTorch v2.9.1 builds cu128 for:
    - Linux x86_64 (`.ci/manywheel/build_cuda.sh`) and Windows (`.ci/pytorch/windows/cuda128.bat`): 7.0, 7.5, 8.0, 8.6, 9.0, 10.0 and 12.0;
    - Linux aarch64 (`.ci/aarch64_linux/aarch64_ci_build.sh`): 8.0, 9.0, 10.0 and 12.0.

    A GPU runs machine code built for its own major version and an equal or lower minor version, so 8.6 covers 8.9 (Ada) and 12.0 covers 12.1. An unsupported GPU is refused even for `--torch cuda`: the build has no code for it.
- **Detection.** Setup runs `nvidia-smi --query-gpu=index,pci.bus_id,name,driver_version,compute_cap --format=csv,noheader`.
    - **Old drivers:** drivers older than about 510 do not know `compute_cap`, so setup asks again without it, and the check after installation decides.
    - **No `nvidia-smi`:** there is no NVIDIA driver.
    - **Failure:** when `nvidia-smi` fails, setup installs the CPU build and says how to repair the driver.
    - **Lookup:** setup looks for `nvidia-smi` in the driver's own folders first: `System32` and `NVSMI` on Windows, `/usr/bin` and `/usr/lib/wsl/lib` on Linux. It falls back to absolute `PATH` entries other than the working folder, and never runs a match from the working folder (Windows searches it first).
- **Several GPUs.** The CUDA build is chosen if any listed GPU qualifies, and the reason, the record and the check name that GPU. The check runs on that GPU, with CUDA devices numbered in PCI bus order as `nvidia-smi` numbers them. Studio's jobs use CUDA device 0 in CUDA's default order, so on a machine with mixed GPUs, set `CUDA_VISIBLE_DEVICES` to the GPU you want.

## Locks

Each system and build has a committed lock, `src/isd_studio/providers/locks/<system>-<machine>-<build>.txt`, with one line per file:

```text
torch @ https://download-r2.pytorch.org/whl/cu128/torch-2.9.1%2Bcu128-cp311-cp311-manylinux_2_28_x86_64.whl --hash=sha256:2a1da940…
```

`packaging/lock_provider.py` writes them:

- **Resolution.** It resolves the pinned requirements (RiboLoop at its revision, `torch==2.9.1`, `transformers==4.57.6`) plus `hatchling`, which builds RiboLoop, with `uv pip compile` for each platform and PyTorch backend.
- **One file per package.** It keeps the most specific wheel the platform accepts.
- **Hashes.** It fails on any file without an https URL and a SHA-256. A test does the same for every committed lock, so a lock cannot lose a hash unnoticed.

Rerun it, then `packaging/measure_torch_downloads.py`, whenever a pin, the CUDA build or the RiboLoop revision changes, and commit the result.

Setup never resolves anything. It installs a lock in three steps, each with `--no-config`, which ignores `uv.toml` and `[tool.uv]` tables:

1. `uv pip install --no-index --no-deps --require-hashes -r wheels.txt` installs every wheel by its URL and hash.
2. The same command with `--no-build-isolation -r source.txt` builds RiboLoop from its hash-checked source archive with the locked hatchling already in the environment, so nothing else is fetched.
3. `uv pip check` checks the result.

uv still prints `Resolved N packages` for steps 1 and 2. There it only reads the lock's N lines: with `--no-deps` and `--no-index` it adds no package and asks no index.

Setup also removes `UV_*` variables from uv's environment, except `UV_CACHE_DIR`, `UV_PYTHON_INSTALL_DIR`, `UV_NATIVE_TLS` and `UV_HTTP_TIMEOUT`. So `UV_INDEX_URL`, `UV_NO_VERIFY_HASHES` or `UV_CONSTRAINT` cannot change what is installed. These are long-standing, stable uv options; installing from `pylock.toml` directly would need a preview feature. Setup requires uv 0.11.2 or newer, the version CI pins, and refuses an older one with the command that updates it.

## Sizes

`packaging/measure_torch_downloads.py` reads each committed lock and adds up its files:

- **Download:** each file's `Content-Length`. GitHub's generated source archive has none, so it is counted by downloading it.
- **Installed:** each wheel's uncompressed contents, from its zip index read with HTTP range requests, so nothing large is downloaded.

The results are `DOWNLOAD_BYTES` and `INSTALLED_BYTES` in `torch_build.py`. Setup shows them before it installs anything, and a test requires an entry for every supported system and build.

Download sizes (and installed sizes) of everything setup installs in the provider environment:

| System | CPU build | CUDA build |
| --- | --- | --- |
| macOS (Apple Silicon) | 123 MB (499 MB installed) | – |
| Linux x86_64 | 237 MB (869 MB installed) | 4.1 GB (7.1 GB installed) |
| Linux ARM (aarch64) | 155 MB (605 MB installed) | 3.7 GB (6.2 GB installed) |
| Windows x86_64 | 157 MB (578 MB installed) | 2.9 GB (4.7 GB installed) |

The CUDA build on Linux brings 15 `nvidia-*` wheels and Triton; the largest are cuDNN (0.71 GB), cuBLAS (0.59 GB), NCCL (0.32 GB) and cuSPARSELt (0.29 GB). The Windows CUDA wheel carries its CUDA libraries inside the PyTorch wheel.

## Setup

`--install-riboloop` takes `--torch auto|cpu|cuda` (default `auto`) and `--wheelhouse FOLDER`. `--model-resources` and `--atlas-resources` create the environment when it is missing, with the same choice and consent and the default `auto`.

1. **New environment.** After the licence question, setup prints the consent text and asks: `Install the CUDA build? [y = yes / c = the CPU build instead / N = cancel]`, or `[y/N]` for the CPU or macOS build and for an explicit `--torch`. The same full text appears for a new environment, a switch and a wheelhouse:
    - the build and the reason;
    - any warning;
    - the download and installed size, or the wheelhouse and its installed size;
    - for the CUDA build, the CPU build's size and NVIDIA's CUDA Toolkit and cuDNN licences.

    Setup then creates the environment (`uv venv --no-config --python 3.11`), installs the lock as above, and runs the installed PyTorch once. For the CUDA build, the run computes a small product with an activation on the CPU and on the selected GPU, and the two must agree within 1e-4. If the check fails or times out (300 s), setup removes the environment and fails with the reason and the command that installs the CPU build.
2. **Working environment.** Setup keeps the installed build, asks nothing and installs nothing, unless `--torch` names the other build. When the checkpoint and head are also present, `--install-riboloop` skips even its licence question: it asks only when something will be downloaded or installed. When a usable NVIDIA GPU sits next to an installed CPU build, it prints the command that switches. It never switches on its own. An environment that lacks packages is set up again, with the same consent.
3. **Switch.** `--torch cuda` or `--torch cpu` against the other installed build shows the same information and asks first.
    - It moves the old environment aside (`<revision>.previous`), builds the new one, and deletes the old one only after the new one passed its check.
    - On any failure or interrupt it puts the old one back. An interrupted switch is resolved on the next run: the new environment is kept only if its record exists.
    - If the environment is in use (Windows refuses to rename it while a job runs), setup says to close Studio and its jobs, and changes nothing.
4. **Record.** After the check, setup writes `torch-build.json` in the environment folder, as in the example below. Environments from earlier Studio versions have no record. The status then says they were installed when Studio used the CPU build everywhere, or, on macOS, that the build is the same as now.

```json
{
 "build": "cuda",
 "torch": "2.9.1+cu128",
 "cuda": "12.8",
 "reason": "Found the NVIDIA RTX 5000 Ada Generation with NVIDIA driver 570.195.03, which supports Studio's CUDA build (CUDA 12.8).",
 "warning": null,
 "gpu": {"name": "NVIDIA RTX 5000 Ada Generation", "driver": "570.195.03", "compute_capability": "8.9", "index": 0, "bus_id": "00000000:01:00.0"},
 "verified": {"torch": "2.9.1+cu128", "cuda": "12.8", "cuda_available": true, "difference": 0.0, "device": "NVIDIA RTX 5000 Ada Generation", "device_index": 0, "compute_capability": "8.9"},
 "lock": "linux-x86_64-cuda.txt",
 "lock_sha256": "…",
 "source": "package indexes"
}
```

## Status, device list and provenance

`GET /providers/riboloop` (the desktop's `riboloop_status`) gains a `torch` object. Like every route but `GET /health`, it needs the service's per-launch secret; clients go through the SDK or the CLI ([local interfaces](local-interfaces.md)). It reads the installed version from the environment's `torch-*.dist-info` folder name, so it imports nothing. It asks `nvidia-smi` at most once a minute.

| Field | Value |
| --- | --- |
| `installed` | whether the provider environment has PyTorch |
| `build` | `"cuda"`, `"cpu"` or null (not installed). On macOS the standard build is `"cpu"`; `label` says it also uses the Apple GPU. |
| `version` | the installed version with its local label, for example `"2.9.1+cu128"`, `"2.9.1+cpu"` or `"2.9.1"` (macOS) |
| `label` | for display, for example `"PyTorch 2.9.1 with CUDA 12.8"`, `"PyTorch 2.9.1, CPU only"`, `"PyTorch 2.9.1 for macOS (CPU and Apple GPU)"` |
| `reason` | why the installed build was chosen: setup's sentence, or, for an environment from an earlier Studio, that Studio then installed the CPU build everywhere (on macOS: that it is the same standard build) |
| `recommended_build`, `recommended_reason` | what setup would choose on this machine now |
| `nvidia_gpu` | null, or `{"name", "driver", "compute_capability", "index", "bus_id", "usable", "problem"}` for the GPU the CUDA build would use, or else the first one listed. `problem` says why it cannot be used, for example the driver branch needed. |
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
 "recommended_reason": "Found the NVIDIA RTX 5000 Ada Generation with NVIDIA driver 570.195.03, which supports Studio's CUDA build (CUDA 12.8).",
 "nvidia_gpu": {"name": "NVIDIA RTX 5000 Ada Generation", "driver": "570.195.03", "compute_capability": "8.9", "index": 0, "bus_id": "00000000:01:00.0", "usable": true, "problem": null},
 "gpu_unused": true, "switch_to": "cuda",
 "switch_command": "'/path/to/python' -m isd_studio.runtime --install-riboloop --torch cuda",
 "switch_download": "about 4.1 GB to download, about 7.1 GB once installed",
 "cpu_setup_command": null, "note": null
}
```

`GET /devices` adds `torch`, the installed version. The device list is cached per process, keyed on the installed version and the record's time, so a build switch gives a fresh list (a running service stops offering `cuda` after a switch to CPU). Embedding and prediction results, and probe training results (which include their embedding metadata), add `device_name` (the GPU's name for `cuda`, `Apple Metal (MPS)`, or `CPU`) and `torch` (the installed version) next to `device` and `runtime_revision`. Atlas runs its own worker and is unchanged.

## Without network access

`--riboloop-wheelhouse FOLDER --torch cpu|cuda [--target macos-arm64|linux-x86_64|linux-aarch64|windows-amd64]` prepares an installation for a computer without network access.

- **Folder.** `FOLDER` must be new or empty, so files of two builds cannot mix.
- **Consent.** It shows the same consent text as setup, NVIDIA's terms included for the CUDA build, and asks.
- **Download.** It downloads exactly the files of the committed lock for that target and build, and checks each one's SHA-256. It downloads a file a second time, whole, if the first copy does not match, and stops if the second does not either. Within one run it resumes an interrupted download when the server stated the file's size; GitHub's generated source archive, which has none, starts again. It builds nothing: the RiboLoop source archive goes into the folder as it is.
- **Lock and manifest.** It copies the lock into the folder as `riboloop-lock.txt` and writes `riboloop-wheelhouse.json`: the RiboLoop revision, the target, the build and the lock's SHA-256.

`--install-riboloop --wheelhouse FOLDER` installs strictly from the folder's lock. It refuses the wheelhouse unless all of these hold:

- the manifest names this RiboLoop revision and this kind of computer;
- the folder's lock has the SHA-256 the manifest records;
- that lock is byte for byte this Studio's committed lock for the build;
- every file in the lock is present with its SHA-256.

It then shows the full consent text and installs with the three locked steps above, from `file://` URLs of the folder's files, with `--offline` added. A CUDA wheelhouse still needs a usable GPU there. The checkpoint and head are copied into the data folder by hand. Setup skips any resource whose files are all present, and without network access it names the folder that is missing. uv 0.11.2 or newer and Python 3.11 must already be on that computer.

`packaging/verify_airgapped_setup.py` tests this inside the network isolation of `packaging/offline/`:

- `prepare` makes a wheelhouse with Studio's own command and copies the pinned checkpoint and head.
- `install`, run inside the isolation with a new data folder, runs setup from the wheelhouse and one prediction, and compares the prediction with the independent upstream calculation (`check_riboloop_reference.py`).
- For a CUDA wheelhouse, `install` also embeds the example on the GPU and on the CPU, which must agree within 2e-4.

Run on 2026-12-10 on macOS 15.7 (Apple M4 Max), with the CPU build and the locked installation:

- The wheelhouse held the 30 files of `darwin-arm64-cpu.txt` and the checkpoint and head.
- The negative control (`probe.py denied`) was refused with `EPERM`, and the denial log recorded it, so this Mac keeps the log.
- In `expect-none`, setup installed the 29 wheels by hash, built RiboLoop from its hash-checked archive with the locked hatchling, and passed `uv pip check`. The prediction matched: top label tRNA at 0.999995351, 3.4e-12 from the upstream calculation.
- The denial log recorded no attempt by Python. With the log working, that shows that no connection was attempted, not only that none was needed.

That wheelhouse was assembled from earlier downloads checked against the lock's hashes, not by one `--riboloop-wheelhouse` run: PyPI ran at about 10 KB/s here. The preparation itself is tested in CI, with downloads replaced by local files. A CUDA wheelhouse prepared by `--riboloop-wheelhouse` on Linux passed in the cluster run below. Not run: Windows.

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
2. **Studio's environment** (`uv sync` with the `runtime`, `cli` and `mcp` extras, which the gate needs; uv fetches Python 3.11 if needed).
3. **Provider status before setup.** Expect `recommended_build: "cuda"`, `nvidia_gpu.usable: true` and a `cpu_setup_command`.
4. **Clean setup**, which chooses the build itself (`--install-riboloop`, answering yes). The job prints the time it took, `torch-build.json` and the environment's apparent size (`du --apparent-size`; on some file systems `du` reports allocated space, which can be far less), and stops unless the record says `"build": "cuda"`. The record's `verified` part is the post-install check: the installed PyTorch computed on the GPU.
5. **The gate's resources**, the same commands as in the [validation report](validation/README.md#rerun-the-validation).
6. **The device list and a prediction on the GPU.** The prediction must report device `cuda`, the GPU's name as `device_name` and `torch` ending in `+cu128`.
7. **The release gate on CPU and CUDA**, using the environment setup made; nothing is built by hand. The ledger is in `WORK/gate/results.md`. A failing gate does not stop the job.
8. **Keeping and switching.** Setup again keeps the CUDA build and downloads nothing new. `--torch cpu` switches, after which the status shows `gpu_unused: true` and a `switch_command`. Setup again keeps the CPU build and prints that command, and `--torch cuda` switches back.
9. **Air-gapped setup from a CUDA wheelhouse.** `verify_airgapped_setup.py prepare` makes the wheelhouse. Then `install` runs in an unprivileged network namespace (`unshare -rn`), whose only interface is loopback, with an empty uv package cache, after a negative control (`probe.py blocked`) shows that a connection from inside fails. `install` runs setup from the wheelhouse, a prediction compared with the upstream calculation, and an embedding on the GPU within 2e-4 of the CPU's. Where `strace` is installed, the job records every `connect` call and fails on any IP connection attempt. Where the node does not allow unprivileged namespaces, the step says it was not run; it then needs `packaging/offline/linux-netns.sh` and sudo.

Report steps 1, 4 (time, size and record), 6 and 9, and the gate ledger. Delete `WORK` afterwards.

**Run on 2026-12-10**, at `ec04f1f`, whose setup code is that of this page, on Linux x86_64 with an NVIDIA RTX 5000 Ada (compute capability 8.9) and an NVIDIA driver of branch 570. The evidence is in [#78](https://github.com/mbzuai-pai/ISD-Studio/pull/78).

- **Setup:** a clean setup chose the CUDA build by itself and showed the full consent text before fetching. It took 123 s, and the environment took 7.12 GB, as stated. The post-install check computed on the GPU.
- **Prediction:** it ran on `cuda` with PyTorch `2.9.1+cu128`.
- **Release gate:** on CPU and CUDA it exited 0 with 643 checks, and every CUDA row had the same status as with the hand-built environment of the earlier CUDA run.
- **Switching:** to the CPU build and back worked. In between, the status showed `gpu_unused: true` and the switch command. A running service dropped `cuda` from its device list after the switch to CPU, and refused a `cuda` job with 422. It offered `cuda` again after switching back.
- **Air-gapped:** the install from a CUDA wheelhouse (46 files, 4.11 GB, the same lock) passed twice in a network namespace with only loopback, the second time with an empty package cache. A trace recorded no connection attempt.

Not run: an NVIDIA driver older than branch 570 (the path between NVIDIA's minimum, branch 525, and 570 included), and Windows with the CUDA build.
