# Troubleshooting

Find the message you see in the left column. Messages from the example script start with `The example did not finish:`. The full technical details of a failed job are in `service.log` in the results folder.

## Setup and running the examples

| Message or symptom | What it means and what to do |
| --- | --- |
| `the local Studio service did not start` | Studio's Python environment is missing or incomplete. Run `uv sync --locked --extra runtime` from the `ISD-Studio` folder, then run the example again with `uv run --no-sync`. |
| `rna_classification needs files that are not set up: the 10M-Alpha checkpoint and its prediction head 10M-Alpha/function/ncrna_class/seed-44. Copy the commands under Download 10M-Alpha and Set up this head on the Predict page in the desktop app, or in a terminal run` followed by two commands | The checkpoint, the RiboLoop environment or the workflow's prediction head is not set up in the data folder that Studio is using. The message lists only what is missing. In the desktop app, copy the commands from the Predict page; otherwise run the commands in the message, one after the other, in a terminal (in PowerShell on Windows, where the message says so). They are made for the Studio installation that is serving, which is where the files must go. Step 4 of [Install](install.md) explains them. If you set `ISD_STUDIO_DATA_DIR` during setup, set the same value in that terminal too. |
| `10M-Alpha (f45fbee7) is not set up. Copy the command under Download 10M-Alpha on the Predict page in the desktop app, or in a terminal run` followed by a command | The same, for an embedding, a probe or another job that needs only the checkpoint. |
| `RiboLoop-SAE-10M16X-Final and its pinned backbone are not set up. Copy the setup command for RiboLoop-SAE-10M16X-Final on the Atlas page in the desktop app, or in a terminal run` followed by a command | The SAE for the Interpret tutorial is not set up. Copy the command from the Atlas page, or run the one in the message; step 5 of [Install](install.md) explains it. |
| `The head catalog is not downloaded. Copy the command under Download the head catalog on the Predict page in the desktop app, or in a terminal run` followed by a command | The list of released prediction heads is not downloaded yet. Copy or run the command. |
| `The PyTorch device check needs the optional RiboLoop environment, which is not set up. Copy the setup command on the Single sequence page in the desktop app, or in a terminal run` followed by a command | The RiboLoop environment is not installed, so Studio cannot test a GPU yet. Copy the command from the Single sequence page, or run the one in the message. |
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

## Installing the desktop app

The installers are not code-signed, so macOS and Windows stop them the first time; [Why the installers are not signed](install.md#why-the-installers-are-not-signed) explains why.

| Symptom | What it means and what to do |
| --- | --- |
| On a Mac, ISD Studio does not open the first time and macOS shows a warning, or says that the app is damaged | Apple has not notarised the app. Allow it once under **Privacy & Security**, or, if there is no **Open Anyway** for it, remove the quarantine attribute with the command in [macOS](install.md#macos), which also says what to do if that command reports `Permission denied` or `Operation not permitted`. Check the download against `SHA256SUMS.txt` first. |
| Your browser holds back the downloaded setup program, or **Windows protected your PC** when you run it | Few people have downloaded the setup program yet, and it is not signed. Keep the download (in Microsoft Edge: **Keep**, **Show more**, **Keep anyway**), then, in SmartScreen, choose **More info** and **Run anyway** ([Windows](install.md#windows)). If Windows offers no way to continue, a policy of the organisation that manages the computer, or Smart App Control, blocks programs that are not signed. |
| The checksum command prints `FAILED`, `False` or `no file was verified` | The installer does not match `SHA256SUMS.txt`, or its file name differs from the one on the release page (for example after a second download). Delete it and download it again ([Check the download](install.md#check-the-download)). |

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

## A project folder

| Message | What it means and what to do |
| --- | --- |
| `When Studio closed this project earlier, its database had been replaced or could not be read, so Studio set the latest changes aside in .isd/studio.sqlite3-wal.replaced-...` | Something replaced or blocked the project's database while Studio had it open, for example a restored backup, a sync client or a disk that dropped. The changes that were not yet in the database are in that file. If nothing is missing, delete it. If something is, follow [Getting back what a close set aside](#getting-back-what-a-close-set-aside) before you change anything in the project. |

### Getting back what a close set aside

Work on copies. The time in the file's name (UTC) is when the changes were set aside, and **anything done in the project after that time is not in the recovered copy**.

1. Close the project in Studio.
2. Copy the project's folder. In the copy, open the hidden `.isd` folder and rename `studio.sqlite3-wal.replaced-<time>` to `studio.sqlite3-wal`.
3. Open the copy in Studio. If Studio refuses it, the file that was set aside does not fit the database (the database was replaced, or the project was changed since), and these steps cannot bring the changes back. If it opens, it is a new project: check that what was missing is there.
4. To keep the project's number and links, **only if nothing was done in the project after the time in the file's name**: remove the copy of step 3 from the project list, rename the project's folder (for example add ` before recovery`), copy that folder back under its old name, rename the file in the new folder as in step 2, and open it. Keep the renamed folder until you have checked your work.

A copy of a project that was changed since can also open, and show the lost changes without what was done since. Check it before you rely on it.

## Results that differ from the expected output

The comparison table at the end of each run lists every check as `pass`, `FAIL`, `note` or `skipped`.

- **`note device`**: you ran on a different device than the reference (for example `--device mps`). This is allowed, but numbers can differ. Use the default CPU to reproduce the reference.
- **`FAIL` on provenance, labels, IDs or split**: the run used a different model revision, input or setting from the reference. Check that you have not edited the example files and that `git status` shows no changes in `examples/`.
- **`FAIL` on numbers, with a small difference**: your hardware or software computed slightly different values. The Interpret example is the most sensitive because its backbone runs in bfloat16. Please report the comparison during the [beta](beta.md), with the `comparison.json` and `run.json` files from the results folder.
- **`skipped`**: you used `--test-double`, which does not run the real model, so model-dependent numbers are not compared.

## Input errors

Studio checks a job's parameters and sequences when you submit it. A request that cannot run is refused at once, with `HTTP 422` and one of these messages, and no job is created. The REST API, the Python library, the command line and the MCP server give the same message.

| Message | What to do |
| --- | --- |
| `Record 1 ('r1'): Enter one RNA sequence using A, C, G and U.` | The record at that position (counted from 1), with that ID, contains another letter, such as T, N or a gap symbol. Convert DNA to RNA (T to U) and remove ambiguous bases. Lower-case letters, spaces and line breaks are accepted. For a training job, the record is in the imported dataset: correct the file and import it again. Long IDs are shortened in messages, and sequences are never repeated. |
| `Enter one RNA sequence using A, C, G and U.` | The same, for the single sequence of an Interpret job. |
| `Record 1 ('r1'): Enter a sequence between 1 and 1,022 nucleotides.` | RiboLoop's context length is 1,022 nucleotides. Split longer RNAs into windows. |
| `Record 1 ('r1'): It has 99 nucleotides; rna_protein_binding accepts exactly 100 nucleotides per record.` | The workflow's head accepts a narrower range than the backbone: secondary structure 1–499 nucleotides, PUM2 binding exactly 100. Choose another workflow for this record, or trim or extend it. |
| `Record 2 ('r1'): Its ID is also used by record 1. Each record needs a unique, nonempty ID.` | Give every record in the request a different ID. |
| `Record 3: Each record needs a unique, nonempty ID.` | The record at that position has no ID, an empty one, or one that is not text. |
| `4 of 120 records cannot be used.` followed by up to five records and their problems, and, when there are more, `2 more records have problems.` | Studio checks every record of a batch and names the first five problems. Correct them all, then submit again. |
| `Invalid parameters for models.predict: records: Field required` | A parameter is missing, misspelled or of the wrong type. The message names up to five, then counts the rest, as in `; and 49,995 more.` A field such as `records.0.sequence` is the sequence of the first record (counted from 0). Compare your parameters file with the examples in [Scripts and AI agents](interfaces.md). |
| `Select a project for a saved probe` | Training a probe and applying a saved one work inside a project. Pass `--project` on the command line, `project_id` to the Python library or REST API, or choose a project in the desktop app. |
| `Studio could not check this request because it could not read FILE (REASON). Check that the Studio data folder is readable, then submit the request again.` (HTTP 503) | Studio itself could not read one of its files while checking the request, for example because of file permissions or a disk error. The request may be fine. Check the data folder named in the message, then submit it again. |
| `--dataset does not apply to runtime.check_device, which takes no list of records. It applies to models.predict, models.embed, models.apply_probe.` | A command-line message: `--dataset` fills the parameters' list of records, so it works only with those operations. |

## Reporting a problem

Open an issue at [github.com/mbzuai-pai/ISD-Studio/issues](https://github.com/mbzuai-pai/ISD-Studio/issues). Include the Studio commit (`git rev-parse HEAD`), your operating system and processor, the exact command, the full message, and the smallest example that reproduces the problem. Leave out unpublished sequences, credentials and personal file paths. Report security vulnerabilities privately as described in [SECURITY.md](https://github.com/mbzuai-pai/ISD-Studio/blob/main/SECURITY.md).
