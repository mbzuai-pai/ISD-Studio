# Changelog

All notable changes to ISD Studio are recorded here. Versions follow [Semantic Versioning](https://semver.org/); the Python package spells pre-releases the PEP 440 way (`1.0.0rc1` for `1.0.0-rc.1`).

## 1.0.0 (2026-12-10)

ISD Studio is a local workspace for scientific AI that you can inspect. It runs the RiboLoop RNA foundation models on your own computer to **predict** properties of RNA sequences, to **interpret** what a model has learned through its sparse autoencoder (SAE) features and concepts, and to **train** small predictors on your own labelled data with a held-out evaluation. Every result records the model revision, settings and data it came from. You can use Studio from the desktop app, the command line, Python, its local REST API, or an AI agent through MCP.

RiboLoop is not part of Studio. It is an optional provider that Studio downloads only after you agree to its terms: the runtime code is PolyForm Noncommercial 1.0.0 and the checkpoints, heads and SAEs are CC BY-NC 4.0, so their use is limited to noncommercial purposes. Studio's own code is Apache-2.0 and its documentation CC BY 4.0.

### What 1.0 includes

- **Models.** The four RiboLoop checkpoints and all 1,300 released prediction heads in the registry, each downloaded on request. Five prediction workflows: RNA classification, secondary structure, mutation effect, RNA–protein binding and binding interface, for one sequence or a batch. Sequence-level and nucleotide-level embeddings.
- **Atlas.** All 11 released SAEs and the 72 binary concepts of the published evaluation: search features, view nucleotide activations, attention maps and the readouts across computational stages, and the concept evidence for a feature.
- **Train and compare.** Frozen-backbone linear and MLP probes for classification and regression, with random, group, similarity-aware and predefined splits; reuse of saved heads; held-out comparison of several heads with a report (Markdown, figure, predictions and metrics).
- **Desktop app** with seven pages (Projects, Jobs, Predict, Single sequence, Atlas, Train, Compare), the licences and third-party notices one menu or link away, and installers for macOS, Windows and Ubuntu.
- **Interfaces.** A Python library, a command line (`isd-studio`), a local REST API and an MCP server whose tools are limited by permission scopes. The desktop installers include the command line and the MCP server as `isd-runtime cli` and `isd-runtime mcp`.
- **Setup.** One command per resource, which shows the licences and asks before it downloads. Provider setup chooses a PyTorch build for your computer, installs it from a hash-checked lock, and can install from a prepared folder on a computer without network access. After setup, Studio works offline.
- **Documentation**: a user guide with three tutorials and three self-checking example projects.

### Breaking changes for people who used 0.5

0.5 was the development checkpoint of December 2026; it was never published as a release. If you used it from source, these changes can break your scripts or clients:

- **The local service requires authentication.** Each launch creates a secret, and every request except `GET /health` must send it as `Authorization: Bearer …`. Requests without it get HTTP 401, so clients from 0.5 must be updated. The desktop app, the Python library, the command line and the MCP server find the secret for you. For curl, `isd-studio auth-header | curl --noproxy '*' -H @- …` sends the header. `GET /health` now answers only that the service is alive: the process ID and Python version moved to `GET /status`, which needs the secret. ([#72](https://github.com/mbzuai-pai/ISD-Studio/pull/72))
- **`/docs` and `/redoc` are removed.** The interactive API pages are no longer served, because a browser cannot send the secret to them. `GET /openapi.json`, with the secret, still describes the API. ([#72](https://github.com/mbzuai-pai/ISD-Studio/pull/72))
- **Comparison output: `uncertainty` replaces `bootstrap`.**
  - In comparison results and `metrics.json`, the top-level `uncertainty` block replaces the `bootstrap` block; [bench-probes.md](docs/development/bench-probes.md#result-schema) maps the old fields to the new.
  - `predictions.csv` names its unit column `unit` instead of `bootstrap_unit`.
  - Requests take `unit` and `seed`. The 0.5 names `bootstrap_unit` and `bootstrap_seed` are still accepted with their old meaning; sending an old and a new name with different values is refused.
  - Results saved by 0.5 keep their `bootstrap` block and are not recomputed.

  ([#71](https://github.com/mbzuai-pai/ISD-Studio/pull/71))
- **Bad requests are refused when you submit them.** A request with a wrong parameter, a duplicate record ID, an invalid sequence or a sequence outside a workflow's length limits now gets HTTP 422, with a one-line explanation that names the record, and no job is created. In 0.5 it was accepted (HTTP 202) and the job failed later. A missing model file still fails the job; its message now ends with the exact command that downloads it. ([#73](https://github.com/mbzuai-pai/ISD-Studio/pull/73))

### Changes in results: the same input can give different numbers

- **Similarity split.** The similarity split now links two records when their aligned identity over the shorter sequence reaches the threshold (default 0.8), counting substitutions, insertions and deletions. 0.5 compared shared 3-mers, which linked unrelated RNAs of 150 nt or more and missed close tRNA-length relatives. For the same seed, partitions can differ from 0.5's. The exact alignment has a size limit; for larger datasets, cluster externally and use the group split. ([#64](https://github.com/mbzuai-pai/ISD-Studio/pull/64))
- **Precision.** The three 160M-Beta heads whose cards declare BF16 inputs (ncRNA classification, secondary structure, PUM2 binding) now run at BF16 on a GPU (CUDA or Apple) and at FP32 on CPU. 0.5 ran them at FP32 everywhere.
  - You can request `float32` or `bfloat16`; the Predict pages show and set it.
  - Every result records the precision used and why.
  - At BF16 each record runs in its own forward pass, so its result does not depend on the other records in the batch.
  - Every other head runs at FP32, as before.

  ([#63](https://github.com/mbzuai-pai/ISD-Studio/pull/63), [#66](https://github.com/mbzuai-pai/ISD-Studio/pull/66))
- **Regression probe selection.** The saved epoch is the one with the lowest validation mean squared error. 0.5 used validation Spearman correlation, which could keep a probe worse than predicting the training mean. Every training result now carries `warnings`. Results saved by 0.5 still say `selection_metric: "spearman"`. ([#63](https://github.com/mbzuai-pai/ISD-Studio/pull/63))
- **Comparison uncertainty.**
  - A comparison of heads trained on a group or similarity split analyses the groups that the split kept together, not single records. Heads trained by 0.5 on such a split are analysed record by record, with a warning, because 0.5 did not store the grouping.
  - An interval is labelled 95% only where simulated coverage supports that label. Otherwise it is marked approximate or withheld, with a warning; 0.5 labelled every percentile-bootstrap interval 95%.
  - Every difference also gets a paired sign-flip test. The test is exact up to 30 differing units; beyond that it is estimated from 10,000 random sign patterns.
  - The Compare page shows the same statuses.

  ([#71](https://github.com/mbzuai-pai/ISD-Studio/pull/71), [#76](https://github.com/mbzuai-pai/ISD-Studio/pull/76))
- **Self-pairs in secondary structure are 0.** The diagonal of the pair-probability map is now 0; in 0.5 it was 0.5. Other values are unchanged. ([#63](https://github.com/mbzuai-pai/ISD-Studio/pull/63))
- **No TF32 on CUDA.** On CUDA, FP32 structure and interface heads used reduced-precision TF32 arithmetic in some layers; they now compute in full FP32. ([#63](https://github.com/mbzuai-pai/ISD-Studio/pull/63))
- **One small MKL call first.** On Linux x86-64, a process's first parallel call to functions such as `sin` and `cos`, which PyTorch hands to Intel MKL, occasionally came back at reduced accuracy for one thread's share, which changed a result between identical runs (D13). It was observed only on Linux x86-64; whether other builds of PyTorch that use MKL are affected is not known. Studio's prediction, embedding, probe and Atlas workers, and its validation and benchmark scripts, now make one small MKL call before any model code. ([#83](https://github.com/mbzuai-pai/ISD-Studio/pull/83))

### Other changes

- **Setup chooses the PyTorch build.** On Linux and Windows with a supported NVIDIA GPU and driver, provider setup now installs the CUDA 12.8 build of PyTorch 2.9.1; otherwise it installs the CPU build. 0.5 always installed the CPU build. Setup shows its choice, the reason and the download size, and asks before installing. `--torch cpu` or `--torch cuda` overrides the choice. Installs come from per-platform locks with hashes, and `--riboloop-wheelhouse` prepares a folder for a computer without network access. Apple GPUs work as before. ([#75](https://github.com/mbzuai-pai/ISD-Studio/pull/75))
- **Atlas marks the selected fit.** Concept evidence says which candidate fit the published protocol selected, and lists it first by rank. ([#65](https://github.com/mbzuai-pai/ISD-Studio/pull/65))
- **Datasets from the command line.** `isd-studio project` lists a project's datasets and `isd-studio records` prints a dataset's records. ([#73](https://github.com/mbzuai-pai/ISD-Studio/pull/73))

### New since 0.5

- Python library, command line and REST API for Predict, Interpret and Train ([#44](https://github.com/mbzuai-pai/ISD-Studio/pull/44)); held-out comparisons with reproducible reports ([#45](https://github.com/mbzuai-pai/ISD-Studio/pull/45)); the MCP server with permission-scoped tools ([#46](https://github.com/mbzuai-pai/ISD-Studio/pull/46)).
- The redesigned desktop app: [#49](https://github.com/mbzuai-pai/ISD-Studio/pull/49), [#52](https://github.com/mbzuai-pai/ISD-Studio/pull/52), [#53](https://github.com/mbzuai-pai/ISD-Studio/pull/53), [#56](https://github.com/mbzuai-pai/ISD-Studio/pull/56), [#58](https://github.com/mbzuai-pai/ISD-Studio/pull/58), [#67](https://github.com/mbzuai-pai/ISD-Studio/pull/67), [#70](https://github.com/mbzuai-pai/ISD-Studio/pull/70).
- Installers with third-party notices, tested installed and offline ([#50](https://github.com/mbzuai-pai/ISD-Studio/pull/50)). The release workflow's third-party actions are pinned to commits ([#74](https://github.com/mbzuai-pai/ISD-Studio/pull/74)).
- The user guide, three example projects and the beta testing materials ([#51](https://github.com/mbzuai-pai/ISD-Studio/pull/51)); desktop walkthroughs and a summary of the validation for users ([#79](https://github.com/mbzuai-pai/ISD-Studio/pull/79)).
- The scientific validation against upstream RiboLoop calculations and the hardware measurements ([#57](https://github.com/mbzuai-pai/ISD-Studio/pull/57), [#68](https://github.com/mbzuai-pai/ISD-Studio/pull/68)).

### Supported platforms, as tested

| What | Tested on | How |
| --- | --- | --- |
| Desktop installers | Ubuntu 24.04 x86-64 (DEB), macOS 15 on Apple silicon (DMG), Windows Server 2025 x86-64 (per-user NSIS installer) | On every packaging run, a fresh GitHub-hosted machine installs the package, checks the installed files and notices, starts the app with networking isolated and closes it. A manual offline run also sets up RiboLoop and then predicts and runs Atlas with networking isolated, on all three. |
| Real models, CPU and Apple GPU | macOS 15, Apple M4 Max | The release gate against upstream RiboLoop calculations |
| Real models, NVIDIA GPU | Ubuntu 24.04, NVIDIA RTX 5000 Ada (CUDA 12.8 build) | The release gate; Studio's own CUDA setup is recorded in [#78](https://github.com/mbzuai-pai/ISD-Studio/pull/78) |
| Real models on Windows | Windows Server 2025, CPU | Only the offline packaging check: one 10M-Alpha prediction and one Atlas feature, compared with independent calculations |

Not tested: Intel Macs (no installer is built for them), Windows 11 and other client editions, Windows on Arm, Linux distributions other than Ubuntu 24.04, CUDA on Windows, and GPUs other than NVIDIA and Apple (they get the CPU build). Setting up the RiboLoop provider needs [uv](https://docs.astral.sh/uv/) and an internet connection, including from the desktop app.

### Installers

The release page carries three installers and a checksum file:

| File | For |
| --- | --- |
| `ISD.Studio_1.0.0_aarch64.dmg` | macOS on Apple silicon |
| `ISD.Studio_1.0.0_x64-setup.exe` | Windows x86-64; installs for the current user, without administrator rights |
| `ISD.Studio_1.0.0_amd64.deb` | Linux x86-64 (Ubuntu) |
| `SHA256SUMS.txt` | The SHA-256 checksum of each installer |

The installers are not code-signed. Signing needs paid certificates, a Developer ID from Apple and a code-signing certificate from a certificate authority that Windows trusts, and this release does not have them; signed installers may come later. The macOS app carries only an ad hoc signature and is not notarised, so macOS stops it the first time it is opened, until the user allows it. Windows SmartScreen warns before the setup program runs. The Linux package was never signed. [Desktop app](docs/user/install.md#desktop-app) in the user guide shows how to check a download against `SHA256SUMS.txt` and how to open the app the first time on each system.

### Known limits

[What Studio checks, and what it cannot promise](docs/user/checks.md) summarises the validation for users. The [validation report](docs/development/validation/README.md) and its [list of discrepancies](docs/development/validation/discrepancies.md) give the evidence and the maintainer's decision for each finding. The final validation ran at 1.0.0-rc.1 (`9e1ba56`), on a Mac (CPU and Apple GPU) and on Linux (CPU and an NVIDIA GPU): none of its 643 checks failed on either. 1.0.0 differs from that commit only in its version, its documentation, one test assertion and a version string in the desktop app's demonstration data.

- No external beta took place before this release, and no tester report was received.
- Nobody has yet opened an installer downloaded with a browser on a Mac or a Windows computer by hand. In CI, each installer is installed on a fresh machine and the app is started, but those copies were not downloaded with a browser. The first-launch steps in the [install guide](docs/user/install.md#desktop-app) follow Apple's and Microsoft's documentation; reports of what your system shows are welcome ([testing guide](docs/user/beta.md)).

Findings still open at the release:

- Atlas results at the released BF16 precision depend on the device (CPU and GPU differ); reproduce on CPU for exact agreement (D1).
- Atlas setup downloads each SAE's backbone again, although its weights are identical to the foundation checkpoint's: about 1.2 GB extra for all four (D7).
- D13 is identified and fixed inside Studio by [#83](https://github.com/mbzuai-pai/ISD-Studio/pull/83), and the fix is verified:
  - Studio's Atlas worker on a Beta model: 0 of 1,200 guarded jobs deviated, against 6 of 600 unguarded on the same machine;
  - in the final validation at 1.0.0-rc.1, no check failed on Linux or macOS: 610 passed and 33 record a measurement without a pass mark.

  What remains is outside Studio. The MKL first-call fault was seen on x86-64 Linux; PyTorch's Windows builds also use MKL, but were tested only at 2 and 4 threads, where nothing deviated. A program that runs RiboLoop's Beta models in its own PyTorch process with a build that uses MKL can still meet it. One small `torch.sin` call right after importing PyTorch avoids it ([user guide](docs/user/checks.md#a-math-library-fault-seen-on-linux-and-studios-guard)). Reports to PyTorch and Intel are drafted in the validation folder and have not been sent.
- The checks compare Studio with upstream calculations. Apart from one head's published test examples, they do not re-estimate published benchmark scores.
