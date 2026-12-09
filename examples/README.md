# Example projects

Three small projects, one per Studio workflow. Each runs with one command, saves its results and compares them with a stored expected output at a stated tolerance. The [user guide](../docs/user/index.md) explains how to install Studio and what each result means.

| Example | Question | Input | Tutorial |
| --- | --- | --- | --- |
| [`predict`](predict) | Which ncRNA class does RiboLoop's released classifier give seven RNAs of known class? | [`input.fasta`](predict/input.fasta): seven PDB chains (CC0) | [Predict](../docs/user/tutorials/predict.md) |
| [`interpret`](interpret) | Where in yeast tRNA-Phe does SAE feature 6608, linked to the anticodon, switch on? | [`input.json`](interpret/input.json): sequence, cloverleaf annotation, feature | [Interpret](../docs/user/tutorials/interpret.md) |
| [`train`](train) | Can a linear probe on frozen embeddings predict GC content on held-out RNAs? | [`gc-content.csv`](train/gc-content.csv): 60 synthetic RNAs, 40/10/10 split | [Train](../docs/user/tutorials/train.md) |

## Run an example

From the repository root, after `uv sync --locked --extra runtime` and the RiboLoop setup in the [installation guide](../docs/user/install.md):

```sh
uv run --no-sync python examples/run_project.py predict
uv run --no-sync python examples/run_project.py interpret
uv run --no-sync python examples/run_project.py train
```

Each command starts a private Studio service on a free local port, creates a new project in your Studio data folder, runs the jobs on the CPU and writes a results folder `runs/<example>-<date>-<time>` containing:

- `result.json`: the job result exactly as Studio stored it (Train adds `probe.json` and `reloaded.json`);
- `comparison.json`: every check against `expected.json`, with its status and largest difference;
- `run.json`: project and job numbers, device, date and operating system.
- `service.log`: messages from the private Studio service, including the full error of a failed job.

The command exits with status 0 if every check passes, 1 if any check fails and 2 if the run or the comparison could not finish, for example because the model files are not set up or the reference is unreadable or has a missing key. A number that is not finite (NaN or infinity), in the results or in the reference, fails its check.

Options:

| Option | Effect |
| --- | --- |
| `--out DIR` | Write results to a new folder `DIR`. |
| `--url URL` | Use a Studio service that is already running instead of starting one, for example one started with `isd-studio serve`: `http://127.0.0.1:8765`. |
| `--device {cpu,mps,cuda}` | Run on another device. The references were produced on the CPU; other devices are reported as a `note` and can differ beyond the tolerances. |
| `--check-only --out DIR` | Compare an existing results folder again without running anything. |
| `--expected FILE` | Compare with `FILE` instead of the example's `expected.json`. |
| `--test-double` | Replace RiboLoop with a deterministic stand-in (see below). |
| `--update-expected` | For maintainers: run for real and store the result as the new `expected.json`. |

## Expected outputs

Each `expected.json` has the same layout:

| Key | Contents |
| --- | --- |
| `description`, `inputs`, `request` | What the example does, its input file and the job parameters. Written by hand. |
| `tolerance` | The largest absolute difference accepted for each kind of number. Written by hand. |
| `provenance` | Model, head, SAE and runtime revisions and settings. A run must match these exactly. |
| `records` or `result` | The reference numbers. |
| `reference_run` | Date, Studio commit, operating system, device and PyTorch version of the reference run. |

To regenerate a reference after a deliberate change, such as a new model revision, run the example with `--update-expected` on the CPU, review the difference with `git diff`, and explain the scientific change in the pull request. `--update-expected` keeps the hand-written keys and the `known_class` annotations.

## Running without the model: the test double

`--test-double` starts Studio with a temporary data folder in which [`provider_double.py`](provider_double.py) stands in for RiboLoop's Python environment, so no model is downloaded.

What runs for real: Studio's service, job queue, projects, dataset import, split assignment, provenance records (model, head, SAE and runtime revisions), probe fitting and reuse with PyTorch, and saved artifacts.

What is replaced or skipped:

- RiboLoop's prediction, embedding and Atlas workers are replaced. The stand-in answers with made-up numbers of the correct shape, computed from each sequence's composition.
- Atlas evidence comes back empty, because the stand-in installs no concept reports.
- Every check of a value that depends on the model is reported as `skipped`: probabilities and top classes, feature activations, attention weights, stage readouts, backbone precision, published evidence, and the probe's test predictions, metrics and selected epoch. The other checks apply: provenance, record IDs and order, class labels, the number of activations and attention rows, stages, split counts and seed, dataset fingerprint, held-out targets, the training-mean baseline and the reuse of the saved probe.

CI runs all three examples this way in the `Documentation` workflow. It then runs [`check_comparisons.py`](check_comparisons.py), which compares the Train run with deliberately altered references and confirms that a changed number or a NaN fails the comparison and a missing key gives exit status 2.

The test double needs macOS or Linux. The Train example additionally needs PyTorch in Studio's environment. `uv sync` removes it again, so repeat the first command after each sync:

```sh
uv pip install --python .venv/bin/python --torch-backend cpu torch==2.9.1
uv run --no-sync python examples/run_project.py train --test-double
```

## Data sources

- **Predict and Interpret** sequences are canonical polymer sequences from the [Protein Data Bank](https://www.rcsb.org/), available under [CC0 1.0](https://www.rcsb.org/pages/usage-policy): entries [1EHZ](https://www.rcsb.org/structure/1EHZ), [2ZZN](https://www.rcsb.org/structure/2ZZN), [1Y26](https://www.rcsb.org/structure/1Y26), [4YBB](https://www.rcsb.org/structure/4YBB), [4OJI](https://www.rcsb.org/structure/4OJI), [1DRZ](https://www.rcsb.org/structure/1DRZ) and [1U6B](https://www.rcsb.org/structure/1U6B).
- **Interpret** evidence values in `expected.json` are quoted from the [RiboLoop SAE Concept Atlas v2.1](https://riboloop-sae-atlas.hf.space/) ([concept dataset](https://huggingface.co/datasets/mbzuai-pai-lab/RiboLoop-SAE-Concepts), CC BY-NC 4.0).
- **Train** sequences are synthetic and generated by [`train/make_dataset.py`](train/make_dataset.py).
- [`bench/`](bench) holds a larger probe experiment on yeast RefSeq annotations, described in the [held-out evaluation guide](../docs/development/bench-probes.md).

## Licences

The example code and the synthetic Train dataset are Apache-2.0, and the PDB sequences are CC0. The stored reference outputs are licensed differently. Each `expected.json`, and the sample comparison report in [`bench/reports/`](bench/reports), contains outputs computed with the RiboLoop checkpoints: class probabilities, SAE activations, attention weights, stage readouts or probe predictions. The Interpret reference also quotes Atlas evidence values, with attribution, from the [RiboLoop SAE concept dataset](https://huggingface.co/datasets/mbzuai-pai-lab/RiboLoop-SAE-Concepts). These files are provided for checking results. They follow the checkpoints' CC BY-NC 4.0 terms, with credit to the checkpoint authors named in each model card, and are not covered by the Apache-2.0 grant for the example code. They contain no model weights. RiboLoop's code and model files are licensed separately; see [Licences](../docs/user/licensing.md).
