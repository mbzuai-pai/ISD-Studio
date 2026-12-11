# What Studio checks, and what it cannot promise

Studio runs RiboLoop's published models and shows the Atlas's published evidence; it does not change either. This page summarises how Studio's numbers were checked against the original calculations, on which computers, and the limits you should keep in mind when you report a result. It states only what Studio's [validation record](https://github.com/mbzuai-pai/ISD-Studio/blob/main/docs/development/validation/README.md) reports, and each section links to the details. The record was made in December 2026, at development versions of Studio that it names, before the first release.

## What was compared, and how closely

A release check ran Studio and a separate reference program, which calls the upstream RiboLoop code without going through Studio, on the same inputs with the real models, and compared every number with a stated tolerance. The largest differences on an Apple M4 Max, on its CPU and its GPU:

| What | Compared with | Tolerance | Largest difference |
| --- | --- | --- | --- |
| Embeddings of all four checkpoints | The upstream model, one record at a time | 0.0002 | 0.000068 |
| The five prediction workflows on all four checkpoints | The upstream model and the released head, built from the head's own configuration | 0.00005; labels, base pairs and record IDs exact | 0.000019 |
| Atlas attention and stage values, 11 SAEs | An independent recomputation from the model's internals | 0.00001 | 0.00000012 |
| SAE activations, 11 SAEs | The published helper code, which Studio also uses, so this checks how Studio calls it rather than the calculation itself | Rounding of 32-bit arithmetic | Within it |
| Published concept evidence, 11 SAEs | The Atlas v2.1 reports: every concept and all five candidate features | Exact | No mismatch |
| 44 published example peaks | Their positions and values in the Atlas reports | Position exact, value within 3% | All 44 positions; values within 1.2% |
| Probe metrics | scikit-learn and SciPy | 10<sup>−12</sup> | 10<sup>−16</sup> |

The Python library, command line, MCP server and REST API returned the same results. The 160M-Beta ncRNA classification head classified all 26 of its published test examples correctly.

The same check ran on two computers:

- **Apple M4 Max, macOS 15**, CPU and Apple GPU. In the final run, at Studio 1.0.0-rc.1, none of the 643 checks failed: 610 passed and 33 characterise behaviour without a pass criterion.
- **Linux GPU nodes of a university cluster, with an Intel Xeon w7-2495X CPU and an NVIDIA RTX 5000 Ada GPU** (CUDA 12.8), with the PyTorch build that Studio's own setup installs. In the final run, at 1.0.0-rc.1, none of the 643 checks failed: 610 passed and 33 characterise behaviour. Earlier runs here found problems in Studio, since fixed, and a fault in a math library that PyTorch uses, described [below](#a-math-library-fault-seen-on-linux-and-studios-guard).

Version 1.0.0 differs from the checked 1.0.0-rc.1 only in its version, its documentation, one test assertion and a version string in the desktop app's demonstration data. Studio was not run with the real models on Windows.

## Precision and device

Most heads run in 32-bit floating point (float32, FP32). Three 160M-Beta heads (ncRNA classification, secondary structure and PUM2 binding) declare 16-bit bfloat16 (BF16); by default, Studio runs them at BF16 on a GPU and at FP32 on a CPU. Atlas runs each dictionary's backbone at BF16, as published. Prediction and Atlas results record their device and precision. The Predict tutorial's [Backbone precision](tutorials/predict.md#backbone-precision) section explains the choice.

- **At FP32, devices agree closely.** Between CPU and Apple GPU, prediction probabilities differed by at most 0.00002 and embeddings by 0.00007. Between CPU and the NVIDIA GPU, the structure and interface heads agreed to 0.000012, once Studio switched off a faster, less precise number format (TF32) that the GPU otherwise uses.
- **At BF16, results depend on the device.** For the three BF16 heads, CPU and GPU differed by up to about 0.02 in a probability, and 18 to 23 of 162,618 base-pair probabilities crossed the 0.5 threshold; no top class changed. In Atlas, in a sample of six dictionaries and four RNAs, 0.6% to 2.8% of the published-threshold calls of the selected concept features changed between CPU and a GPU, and an activation changed by up to 0.21: for example, feature 6608 at G37 of yeast tRNA-Phe is 0 on the CPU and 0.21 on the Apple GPU.
- **BF16 against FP32 on the same device** differs by about as much again. BF16 on a CPU does not reproduce a GPU's BF16 numbers.

In a sample of four operations, two runs with the same inputs, device and precision gave bitwise identical results on every device tested, with one exception on Linux, [below](#a-math-library-fault-seen-on-linux-and-studios-guard). Compare results computed with the same device and precision, and treat an Atlas call close to its threshold as uncertain across devices. The tutorials' reference results were computed on a CPU.

Details: [Atlas on the Apple GPU](https://github.com/mbzuai-pai/ISD-Studio/blob/main/docs/development/validation/README.md#lead-1-atlas-on-apple-gpu), [the CUDA run](https://github.com/mbzuai-pai/ISD-Studio/blob/main/docs/development/validation/README.md#cuda-run-nvidia-rtx-5000-ada-linux) and [D1](https://github.com/mbzuai-pai/ISD-Studio/blob/main/docs/development/validation/discrepancies.md#d1-atlas-results-at-bf16-depend-on-the-device).

## Comparison intervals

A comparison of trained heads reports each head's score, each difference from the reference head, and a paired **sign-flip test** of that difference. The test assumes only that, if the two heads were interchangeable, each held-out unit's difference would be equally likely to favour either; it does not depend on how heavy-tailed the errors are. It has limits: a unit with more records or larger errors weighs more, so one large unit can decide the result, and with five or fewer units that differ the test cannot reach p < 0.05, which the result then says. The p-value counts every sign pattern, and so is exact, when at most 30 units differ. With more, it is estimated from 10,000 random sign patterns, except in classification, where each unit's difference is a whole number of records: there Studio counts every pattern by a faster method, which stays exact unless a large test set of grouped units would take more than a fixed amount of work. Each result says whether its p-value is exact (`p_value_exact`).

Studio computes each interval at a nominal 95%, but labels it by how often it contained the true value in a simulation of Studio's own methods on test sets of many sizes and shapes:

| Label | Meaning | When, in the simulation |
| --- | --- | --- |
| **95%** | Coverage close enough to 95% to claim it | Accuracy and accuracy differences, from 5 effective units. RMSE differences between records, from 100. |
| **Approximate** | Coverage at least 90%, not enough for the label; no level is claimed | RMSE differences between records, from 5 up to 100 effective units; between groups, from 50. |
| **Not reported** | Withheld, with a warning that says why | One head's RMSE, at any size. RMSE differences between groups, below 50 effective units. Any interval with fewer than 5 effective units, or when one unit holds more than half of the records. |

What the labels cannot promise:

- **They hold within the simulated conditions.** For RMSE, these assume that no small set of records dominates the squared error. With heavier-tailed errors, the RMSE difference intervals that Studio reports covered as little as 84% in the simulation, and every report states the assumption.
- **They do not cover retraining.** Each trained head is treated as fixed: an interval reflects which records happened to be held out, not what training on another split or seed would give. The [Train tutorial](tutorials/train.md#what-the-numbers-mean) shows how far that can move a probe's score.
- **The unit follows the split.** Records that a group or similarity split kept together count as one unit. In the simulation, treating them as independent records made a test at the 5% level reject a true null hypothesis in up to 45% of test sets.

Details: [what a comparison reports](https://github.com/mbzuai-pai/ISD-Studio/blob/main/docs/development/bench-probes.md#what-is-reported) and [D2](https://github.com/mbzuai-pai/ISD-Studio/blob/main/docs/development/validation/discrepancies.md#d2-comparison-intervals-labelled-95-under-cover-at-small-held-out-sizes).

## Held-out splits

The **similarity split** keeps close relatives by sequence out of each other's partitions. It links two records when their aligned identity over the shorter sequence reaches a threshold (0.8 by default), keeps every linked set of records in one partition, refuses a split whose largest set holds more than half of the records, and warns when the threshold is at or below the identity that unrelated RNAs of your lengths reach by chance. In the validation, at six lengths from 40 to 1,022 nucleotides with 200 pairs each, it linked no pair of unrelated random RNAs and every pair of relatives at 90% or 95% identity.

What it does not control:

- **Sequence identity is not family membership.** Members of one RNA family often share well under 80% identity, so relatives below the threshold can land in different partitions. Of relatives made by random substitution at a nominal 80% identity, 35% to 43% were not linked, because their identity fell just under 0.8.
- **It compares sequences only.** RNAs that share a structure or a function but little sequence are not linked.

With family labels, such as Rfam families, the **group split** is the stronger control: it keeps records with the same label together whatever their sequences. The similarity split aligns every pair of sequences, so its work grows with the square of the number of records, and it refuses a dataset above a default work limit: 1,000 RNAs of 20 to 1,022 nucleotides used about half of that limit and took 24 seconds on one core.

Details: [similarity split](https://github.com/mbzuai-pai/ISD-Studio/blob/main/docs/development/bench-probes.md#similarity-split) and [D3](https://github.com/mbzuai-pai/ISD-Studio/blob/main/docs/development/validation/discrepancies.md#d3-the-similarity-split-is-not-a-homology-control).

## A math-library fault seen on Linux, and Studio's guard

On x86-64 processors, PyTorch's Linux and Windows builds compute sine, cosine, exponentials, logarithms and similar functions with Intel's MKL library, splitting the work between CPU threads. In the validation, on Linux nodes with an Intel Xeon w7-2495X:

- **What happened.** The first such calculation in a program sometimes came back much less precise for one thread's part of the input, up to 0.00015 where the normal error is below 0.00000025. Later calculations in the same program were correct.
- **How it reached Studio.** RiboLoop's Beta models make this calculation first, for their position tables, and the error then grew enough to change results:
    - in one Atlas check, Studio and the reference calculation differed by 0.19 on activations that reach about 7.2, where they normally agree exactly;
    - in another, Studio and RiboLoop's released helper differed by 0.29 on a feature whose peak is 4.23, where they normally agree to within 0.000001;
    - an embedding changed by up to 0.001.
- **How often.** About 1 in 100 Beta-model jobs on CPU (6 of 600) at 16 threads; at 4 threads, 1 of 1,200 programs.

**Studio guards against it.** Studio now makes one small calculation of this kind first, before any model, in every process that runs a model. With the guard, 0 of 1,200 Beta-model jobs went wrong on the same machine, against 6 of 600 without it. The final validation passed on that machine with the guard.

**If you run RiboLoop's Beta models in your own program** with a PyTorch build that uses MKL (Linux or Windows on an x86-64 processor), make the same small calculation right after importing PyTorch:

```python
import torch

torch.sin(torch.arange(1000, dtype=torch.float32))  # before loading any model
```

On a Mac with Apple silicon, PyTorch does not use MKL, and this does not apply.

**What is not known.** The fault was seen only on Linux, on this machine type, and far more often with more CPU threads. PyTorch's Windows builds also use MKL, but Windows was tested only on GitHub's hosted machines, with 2 or 4 threads. On those machines, Linux and Windows together, it did not appear in 7,200 programs, which does not show they are free of it. The report to PyTorch and Intel is a draft for the maintainers to send.

Details: [D13](https://github.com/mbzuai-pai/ISD-Studio/blob/main/docs/development/validation/discrepancies.md#d13-mkls-first-parallel-vector-math-call-in-a-process-can-lose-accuracy).

## What was not verified

- **NVIDIA GPUs beyond one model.** The validation's CUDA runs used one GPU model with a provider environment built by hand, because Studio's setup then installed PyTorch for the CPU only ([D12](https://github.com/mbzuai-pai/ISD-Studio/blob/main/docs/development/validation/discrepancies.md#d12-provider-setup-installs-cpu-only-pytorch)). Setup now installs the CUDA build when it finds a supported NVIDIA GPU. On the same GPU model, on Linux with a driver of branch 570, a clean setup chose that build by itself, a prediction ran on the GPU, and the release check on CPU and CUDA ended without a failure, with 643 checks ([record](https://github.com/mbzuai-pai/ISD-Studio/blob/main/docs/development/pytorch-builds.md#verifying-a-real-cuda-install)). Not tried: other GPU generations, drivers older than branch 570, and Windows with the CUDA build.
- **Windows** with the real models.
- **Released heads other than each workflow's default training seed.**
- **Biological accuracy.** These checks show that Studio computes what the upstream code computes. They do not re-estimate the published benchmark scores, and they cannot tell you whether a model is right about your RNAs.
- **The desktop app.** It runs the same service, but its pages were not driven during the validation.

## The full record

- [Validation report](https://github.com/mbzuai-pai/ISD-Studio/blob/main/docs/development/validation/README.md): references and revisions, tolerances, results by area, hardware measurements and how to rerun it.
- [Discrepancies](https://github.com/mbzuai-pai/ISD-Studio/blob/main/docs/development/validation/discrepancies.md): every problem found, its size, why it matters, and the maintainers' decision.
- [Results](https://github.com/mbzuai-pai/ISD-Studio/tree/main/docs/development/validation/results): the row-by-row ledgers of each run.
