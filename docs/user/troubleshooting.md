# Troubleshooting

Find the message you see in the left column. Messages from the example script start with `The example did not finish:`. The full technical details of a failed job are in `service.log` in the results folder.

## Setup and running the examples

| Message or symptom | What it means and what to do |
| --- | --- |
| `the local Studio service did not start` | Studio's Python environment is missing or incomplete. Run `uv sync --locked --extra runtime` from the `ISD-Studio` folder, then run the example again with `uv run --no-sync`. |
| `... resources unavailable offline. Run the setup command shown for this workflow.` or `10M-Alpha (f45fbee7) is unavailable offline` | The RiboLoop provider is not set up in the data folder that Studio is using. Run step 4 of [Install](install.md). If you set `ISD_STUDIO_DATA_DIR` during setup, set the same value in this terminal too. |
| `Install the selected dictionary and its pinned backbone using Atlas setup.` | The SAE for the Interpret tutorial is not set up. Run step 5 of [Install](install.md). |
| `Evidence reports cached:` shows fewer than 72 | The Atlas setup was interrupted. Run the step 5 command again; it resumes. |
| `... already exists. Choose a new --out folder.` | The example never overwrites earlier results. Choose another folder or leave out `--out` to get a new time-stamped one. |
| A setup command stops before its final `ready` line | Usually a network interruption. Run the same command again; completed downloads are kept. |
| The setup prompt `[y/N]` does nothing | Type `y` and press Enter. Pressing Enter alone means no, and the command exits without downloading. |
| Studio uses the CPU although the computer has an NVIDIA GPU | Setup chose the CPU build. Run step 4 of [Install](install.md) again: it prints why, for example a driver that is too old. To install the CUDA build once the reason is fixed, run setup with `--torch cuda`; see [PyTorch builds](install.md#pytorch-builds). AMD and Intel GPUs are not used in this version. |
| `... NVIDIA supports CUDA 12, which Studio's CUDA build uses, from driver branch 525` | The NVIDIA driver is older than branch 525, NVIDIA's minimum for CUDA 12, so setup installed the CPU build. Update the driver from NVIDIA or your system's packages, check that `nvidia-smi` shows the new version, then run `uv run --no-sync python -m isd_studio.runtime --install-riboloop --torch cuda`. With the old driver, `--torch cuda` tries anyway and keeps the CUDA build only if PyTorch can compute on the GPU. |
| `nvidia-smi could not read the NVIDIA driver` | An NVIDIA driver is installed but not working, often after a system update until the computer restarts. Restart, check that `nvidia-smi` lists the GPU, then run setup with `--torch cuda`. |
| `... is older than Studio's CUDA build supports (7.0 and newer)` | The GPU predates the Volta generation (for example a GeForce GTX 1080, compute capability 6.1). Studio's CUDA build has no code for it, so Studio uses the CPU. |
| `Setup of the CUDA build failed: ...` | The CUDA build was installed but could not compute on the GPU. Setup removed it and kept the build that was there before, if any. The message ends with the command that installs the CPU build instead. Check that `nvidia-smi` works; if it does, report the message during the [beta](beta.md). |
| `The wheelhouse was prepared for ...` or `... this Studio needs ...` | The wheelhouse is for another system or another Studio version. Prepare it again with this Studio and `--target` for the offline computer; see [Installing without network access](install.md#installing-without-network-access). |
| `Setup needs uv 0.11.2 or newer` | Update uv with `uv self update`, or reinstall it from [docs.astral.sh/uv](https://docs.astral.sh/uv/getting-started/installation/), then run setup again. |
| `Setup cannot replace the RiboLoop environment ... It is probably in use` | Switching builds replaces the RiboLoop environment, and Windows does not allow that while a job uses it. Close Studio and wait for running jobs to finish, then run setup again. Nothing was changed. |
| `... is not an empty folder; name a new one.` | `--riboloop-wheelhouse` writes only into a new or empty folder, so files of two builds cannot mix. Name a new folder. |
| `... differs from the file its lock records` or `The wheelhouse is incomplete` | A file in the wheelhouse was changed or lost while copying. Copy the wheelhouse again, or prepare a new one. |
| `No interpreter found for Python 3.11` during an offline setup | Without network access, uv cannot download Python. Install Python 3.11 on that computer first, for example from python.org or the system's packages. |

## Connecting to the service

The command line, the Python library and the MCP server find the running service's secret by themselves. These messages mean that they could not.

| Message | What it means and what to do |
| --- | --- |
| `No ISD Studio service of yours is recorded for 127.0.0.1:8765 in the data folder ...` | No service is running on that port under your user account, or it was started with another data folder. The message names the folder this program looked in. Start a service with `uv run --no-sync isd-studio serve --port 8765`, or run this program with the same `ISD_STUDIO_DATA_DIR` as the service (for the MCP server, in the `env` of its entry). The desktop app and `isd-studio serve` use the same folder unless `ISD_STUDIO_DATA_DIR` is set. |
| `The ISD Studio service recorded for 127.0.0.1:8765 is no longer running, so nothing was sent to that port.` | The service stopped without removing its record, for example after a crash. Start it again; the new service removes the old record. |
| `The program at 127.0.0.1:8765 is not the ISD Studio service recorded for that port, so nothing was sent to it.` | The service stopped without cleaning up, and another program now uses its port, or the program did not prove that it is your service. Start the service again. |
| `The record of the ISD Studio service at 127.0.0.1:8765 is not private to you, so it was not used.` | The service's record in your data folder can be read or changed by other accounts. Stop the service, delete the file the message names, keep the data folder private to your account, and start the service again. |
| `ISD Studio cannot keep its service secret private in the data folder ...` | The service did not start, because its data folder belongs to another account, every account can change it, or it is on a file system that cannot keep files private to you (some network, removable and synchronised folders). The desktop app shows this message too. Leave `ISD_STUDIO_DATA_DIR` unset, or point it to a folder on a local disk that only you can change. If the message says the `run` folder is not private and you copied it from elsewhere, delete that `run` folder. |
| `The Studio data folder ... can be changed by members of the group ...` (a warning in the service log and in `GET /status`) | Your data folder is group-writable, as folders created under umask `002` are. The service works, and group members cannot read its secret, but they can interfere with its files. Unless you are the only member of the group, run `chmod g-w` on the folder the warning names. |
| `HTTP 401: This ISD Studio service needs its per-launch secret, which Studio clients from this version on send for you ...` | A request without the service's current secret: from a client older than the service, from curl without `isd-studio auth-header \| curl --noproxy '*' -H @-`, or with a header saved before the service restarted. Update the client, or see [Scripts and AI agents](interfaces.md#rest). In the desktop app, the same cause shows `The local runtime refused this window. Restart ISD Studio.` |
| `The Studio service expects the program that starts it to send a service secret on standard input.` | The desktop app's service program was started on its own. Start the service with `isd-studio serve` instead. |

## Results that differ from the expected output

The comparison table at the end of each run lists every check as `pass`, `FAIL`, `note` or `skipped`.

- **`note device`**: you ran on a different device than the reference (for example `--device mps`). This is allowed, but numbers can differ. Use the default CPU to reproduce the reference.
- **`FAIL` on provenance, labels, IDs or split**: the run used a different model revision, input or setting from the reference. Check that you have not edited the example files and that `git status` shows no changes in `examples/`.
- **`FAIL` on numbers, with a small difference**: your hardware or software computed slightly different values. The Interpret example is the most sensitive because its backbone runs in bfloat16. Please report the comparison during the [beta](beta.md), with the `comparison.json` and `run.json` files from the results folder.
- **`skipped`**: you used `--test-double`, which does not run the real model, so model-dependent numbers are not compared.

## Input errors

| Message | What to do |
| --- | --- |
| `Enter one RNA sequence using A, C, G and U.` | The sequence contains another letter, such as T, N or a gap symbol. Convert DNA to RNA (T to U) and remove ambiguous bases. Lower-case letters, spaces and line breaks are accepted. |
| `Enter a sequence between 1 and 1,022 nucleotides.` | RiboLoop's context length is 1,022 nucleotides. Split longer RNAs into windows. Some heads accept less: secondary structure up to 499 nucleotides, PUM2 binding exactly 100. |

## Reporting a problem

Open an issue at [github.com/mbzuai-pai/ISD-Studio/issues](https://github.com/mbzuai-pai/ISD-Studio/issues). Include the Studio commit (`git rev-parse HEAD`), your operating system and processor, the exact command, the full message, and the smallest example that reproduces the problem. Leave out unpublished sequences, credentials and personal file paths. Report security vulnerabilities privately as described in [SECURITY.md](https://github.com/mbzuai-pai/ISD-Studio/blob/main/SECURITY.md).
