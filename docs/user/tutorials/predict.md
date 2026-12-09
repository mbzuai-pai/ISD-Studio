# Predict: classify RNAs of known class

**Question.** Given an RNA sequence, which of 13 non-coding RNA (ncRNA) classes does RiboLoop's released classifier choose, and how sure is it?

**What you will do.** Run a released prediction head on seven structured RNAs whose class is already known, then compare the model's answers with that knowledge. Knowing the right answers in advance is the point: it shows you how to read the output before you trust it on your own sequences.

**Time.** About 15 seconds of computing on a laptop CPU, after [installation](../install.md).

## The example data

[`examples/predict/input.fasta`](https://github.com/mbzuai-pai/ISD-Studio/blob/main/examples/predict/input.fasta) holds seven RNA chains from the [Protein Data Bank](https://www.rcsb.org/) (PDB), whose data are free of copyright restrictions ([CC0](https://www.rcsb.org/pages/usage-policy)). The text after each ID in the FASTA header describes the molecule; Studio uses only the first word as the record ID.

| Record ID | Molecule | Length (nt) | Known class |
| --- | --- | ---: | --- |
| `1EHZ_1` | tRNA-Phe, baker's yeast | 76 | tRNA |
| `2ZZN_2` | tRNA-Cys, the archaeon *Methanocaldococcus jannaschii* | 75 | tRNA |
| `1Y26_1` | adenine-sensing riboswitch, aptamer domain only, *Vibrio vulnificus* | 71 | Riboswitch |
| `4YBB_23` | 5S ribosomal RNA, *Escherichia coli* | 120 | 5S rRNA |
| `4OJI_1` | twister ribozyme | 54 | Ribozyme |
| `1DRZ_1` | hepatitis delta virus ribozyme, with an engineered loop | 72 | Ribozyme |
| `1U6B_1` | group I self-splicing intron from *Azoarcus* | 197 | Group I intron |

"Known class" is what each PDB entry says the molecule is. It is not a model output.

## The model

A **backbone** (foundation model) turns each sequence into an **embedding**, a list of numbers that summarises it. Here the backbone is RiboLoop **10M-Alpha**, run at depth **K = 12**. A **prediction head** is a small network trained on top of those embeddings for one task. This example uses the released ncRNA classification head, trained with **seed 44** on Rfam families from the RNA-Scope benchmark. The head chooses among 13 classes: 5S rRNA, 5.8S rRNA, tRNA, microRNA, C/D-box snoRNA, H/ACA-box snoRNA, Riboswitch, Ribozyme, Leader, Group I intron, Group II intron, Y RNA and Y RNA-like. Neither network changes when you run it. See the [glossary](../glossary.md) for these terms.

## Run the example

From the `ISD-Studio` folder, in the terminal where you completed the installation:

```sh
uv run --no-sync python examples/run_project.py predict
```

The script starts Studio's local service, creates a project named "Example: Predict ncRNA class", imports the FASTA file, runs one prediction job on the CPU and saves the result. It then prints a summary and compares every number with the stored expected output. The end of the output looks like this:

```text
  Record    Top class (probability)        Second class (probability)
  1EHZ_1    tRNA              (1.0000)   microRNA          (0.0000)
  2ZZN_2    tRNA              (1.0000)   Y RNA-like        (0.0000)
  1Y26_1    Ribozyme          (0.6939)   H/ACA-box snoRNA  (0.2318)
  4YBB_23   5S rRNA           (0.9942)   Riboswitch        (0.0053)
  4OJI_1    Ribozyme          (0.4616)   Riboswitch        (0.3018)
  1DRZ_1    Ribozyme          (0.6861)   H/ACA-box snoRNA  (0.2622)
  1U6B_1    Group I intron    (0.9999)   Group II intron   (0.0001)
  ...
Result: the predict example matches the expected output.
```

The results are in a new folder, `runs/predict-<date>-<time>`:

| File | Contents |
| --- | --- |
| `result.json` | For every record: its ID, the sequence as Studio read it, and all 13 classes with their probabilities, highest first. Also the model, head and runtime revisions, seed, depth, device, the backbone precision (see [below](#backbone-precision)) and a `warnings` list, empty here. |
| `comparison.json` | Each check against the expected output, with the largest difference found. |
| `run.json` | The project and job numbers, device, date and operating system of this run. |

## What the numbers mean

Each probability is a **softmax probability**: the head's scores rescaled to lie between 0 and 1 and add up to 1 across the 13 classes. It tells you how strongly the head prefers one class over the others. It is not the chance that the answer is correct.

**What you can conclude.**

- The head recovers the documented class of six of the seven RNAs as its top choice.
- For the two tRNAs, the 5S rRNA and the group I intron, almost all probability falls on one class (0.994 or more).
- For the two ribozymes the head is less decided (0.46 and 0.69), and its second choices are other structured classes.
- For the adenine riboswitch the top class is wrong: Ribozyme (0.69), with Riboswitch only third (0.03). This sequence is the 71-nt ligand-binding aptamer alone, not a complete riboswitch with its downstream expression platform. That difference may explain the error, but this example cannot show it.
- Re-running gives the same numbers. The stored reference was produced on a CPU and checks pass within ±0.0001 for each probability.

**What you should not conclude.**

- Seven sequences do not measure accuracy. The head's published [configuration file](https://huggingface.co/mbzuai-pai-lab/RiboLoop-Heads/blob/f3be8025793b921be24a522f036cdd4b0e88faf9/10M-Alpha/function/ncrna_class/seed-44/config.json) reports a test accuracy of 0.970 on 13,646 held-out RNA-Scope sequences (`training.test.accuracy` and `training.test.n`). Measuring how well it works on your kind of RNA needs your own labelled evaluation set, as in the [Train](train.md) tutorial.
- These RNAs are among the most studied molecules in structural biology. Similar sequences are likely to occur in Rfam and therefore in the head's training data, so correct answers here say little about new families.
- The head can only answer with one of its 13 classes. An RNA from any other class, an mRNA fragment or a random sequence still receives 13 probabilities that add up to 1. For example, the 12-nt test string `ACGUACGUGGCC` receives H/ACA-box snoRNA with probability 0.58. A high probability does not mean the input belongs to any of the classes.
- The head was trained on whole ncRNAs of 42 to 500 nucleotides. Domains, fragments and engineered constructs, such as `1Y26_1` and `1DRZ_1`, lie outside that training range.

## Expected output and tolerance

The reference result is [`examples/predict/expected.json`](https://github.com/mbzuai-pai/ISD-Studio/blob/main/examples/predict/expected.json). It records:

- the model (`mbzuai-pai-lab/RiboLoop-FM-10M-Alpha-Base`, revision `f45fbee7d60a139f7f0a608054e63feb89fb1727`);
- the head (`10M-Alpha/function/ncrna_class/seed-44` in `mbzuai-pai-lab/RiboLoop-Heads`, revision `f3be8025793b921be24a522f036cdd4b0e88faf9`);
- the RiboLoop runtime revision (`bd1ad93d4de5a097b64aa46cebdc2d6a2283153c`), depth 12, seed 44, CPU, float32 weights and PyTorch 2.9.1;
- all 13 probabilities for each record.

A run matches when the model, head and settings are identical, every record keeps its ID and order, the top class is the same, and every probability is within 0.0001 of the reference. As an independent check, the probability of tRNA for `1EHZ_1`, 0.9999953508377075, equals the value obtained by calling the upstream RiboLoop code directly (see [prediction workflows](https://github.com/mbzuai-pai/ISD-Studio/blob/main/docs/development/prediction-workflows.md)).

## Use your own sequences

Copy `examples/predict/input.fasta`, replace the records with your own and keep the format: a header line starting with `>` and a unique ID, then the sequence. Studio accepts A, C, G and U (upper or lower case), ignores spaces and line breaks, and rejects any other letter, including T. Convert DNA to RNA first. Each sequence must have 1 to 1,022 nucleotides.

The example script always reads its own input file and compares the result with its own reference. To classify other files, use the [command line, Python library or REST API](../interfaces.md).

## Backbone precision

A head works best on hidden states computed at the precision it was trained on. Its released configuration (the *head card*) can declare that precision. Every prediction result records three fields: the precision Studio used (`precision`), where that choice came from (`precision_source`: `default`, `requested` or `fallback`, explained below), and what the card declares (`declared_precision`, or `null` if it declares none).

Three heads declare `bfloat16` (BF16, a 16-bit number format): the 160M-Beta ncRNA classification, secondary-structure and PUM2 binding heads. Every other head, including all heads of the other three models and every interface head, declares `float32` (FP32) or nothing, and runs at FP32, as does mutation scoring.

| Heads | Apple GPU (MPS) or NVIDIA GPU (CUDA) | CPU |
| --- | --- | --- |
| 160M-Beta ncRNA classification, secondary structure, PUM2 binding | BF16, as the card declares | FP32 |
| All others | FP32 | FP32 |

Studio follows the card on a GPU, where BF16 costs nothing on an Apple GPU. On NVIDIA GPUs (CUDA) it was measured on one model, an NVIDIA RTX 5000 Ada:

- At BF16, the three heads give exactly the result of upstream RiboLoop at BF16 on the same GPU.
- With one record per call, CPU and that GPU agree to within 3e-6 at FP32.
- At BF16 they differ by up to 0.009 (ncRNA class probabilities), 0.02 (base-pair probabilities, with 23 of 162,618 pairs crossing the threshold) and 0.008 (PUM2 binding).
- At BF16, Studio runs each record in its own forward pass, and at FP32 up to four together. Over 300 records, the time per record at BF16 was 1.03 times that at FP32 for PUM2 binding, and 0.30 times for ncRNA classification.

On a CPU, whether BF16 is faster or slower than FP32 depends on the processor. On an Apple M4 Max, BF16 made these three heads 1.8 to 9 times slower, depending on sequence length; on an Intel Xeon w7-2495X, the backbone ran 2.0 to 2.7 times faster at BF16. In Studio's measurements, CPU and GPU results at BF16 also differed from each other about as much as BF16 differs from FP32, so BF16 on a CPU does not reproduce a GPU's numbers anyway.

How large the differences are, measured on the validation fixtures (tRNA-Phe, random RNAs of 42 to 1,022 nucleotides, and human NORAD windows for PUM2):

- **BF16 against FP32, same device:** probabilities move by up to about 0.02. On five RNAs, 20 secondary-structure pairs crossed the 0.5 threshold; no top class changed.
- **BF16 on CPU against BF16 on GPU:** up to 0.02 as well, with 18 structure pairs crossing the threshold.
- **FP32 on CPU against FP32 on an Apple GPU:** at most 0.000004.

Two more rules keep a result from depending on how Studio computed it:

- **At BF16, each record runs in its own forward pass.** On Linux CPUs and NVIDIA GPUs, records that share a BF16 pass change each other's outputs by up to 0.009, even when they have the same length. On an Apple GPU, BF16 predictions of 16 records then took 0.9 to 1.7 times as long as FP32 ones, which still run four records to a pass.
- **Float32 means float32.** On NVIDIA GPUs, PyTorch otherwise runs some float32 operations in TF32, a format with fewer digits, which moved the outputs of the FP32 structure and interface heads by up to 0.0009. Studio turns TF32 off for every model it runs.

A head can run at float32 or at the precision its card declares. To choose between the two, add `"precision": "float32"` or, for the three BF16 heads, `"precision": "bfloat16"` to the prediction parameters. This works the same way in the Python library, the command line, the REST API and MCP. Mutation scoring has no head card and runs at float32 only. Studio refuses any other combination with a message, for example `bfloat16` for a head whose card declares `float32` or nothing. It also refuses a requested precision that the device cannot compute.

To see which heads accept `bfloat16` before you run one, list them: each workflow from `isd-studio workflows` and each head from `isd-studio heads` has a `declared_precision` field. It is `null` when the card declares no precision, and also while the head is not yet downloaded (`ready` is false), because the head catalog does not record it.

If Studio's default is BF16 but the GPU cannot compute in BF16 (for example an Apple GPU on an older macOS), Studio does not fail. It runs the head at float32 and records `precision_source: "fallback"`.

Whenever the precision used differs from the one the card declares, the result's `warnings` list says so in one sentence: on CPU by default, at your request, or after a fallback. Otherwise the list is empty.
