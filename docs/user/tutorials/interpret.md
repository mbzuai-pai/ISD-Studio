# Interpret: where does a learned feature fire?

**Question.** RiboLoop's published Concept Atlas links one internal feature of the model to the tRNA anticodon. When you give the model a tRNA it has not been told anything about, does that feature switch on at the anticodon?

**What you will do.** Measure one feature of a released sparse autoencoder at every nucleotide of yeast tRNA-Phe. Compare where it is active with the tRNA's known structure and with the published evidence for that feature. You will also look at one attention pattern and see why attention is not evidence of base pairing.

**Time.** A few seconds of computing on a laptop CPU, after [installation](../install.md), including the Atlas setup step.

## Background in three sentences

A **sparse autoencoder (SAE)** is a separate network trained to rewrite the backbone's internal state at each nucleotide as a combination of a few active **features** out of many. The dictionary used here, **10M16X-Final**, reads the last layer of the RiboLoop 10M-Alpha backbone and has 10,240 features, of which at most 64 are active at any nucleotide. Both numbers are in the dictionary's published [configuration file](https://huggingface.co/mbzuai-pai-lab/RiboLoop-SAE-10M16X-Final/blob/a5e8ac85416e2a18168418c4c8e9246c138b73de/config.json) (`sae.d_sae` and the top-k setting `sae.k`). Studio reads the top-k setting from that file each time it runs the dictionary. The RiboLoop SAE Concept Atlas measured, on held-out test RNAs, how well each feature's **activation** identifies each of 72 biological **concepts**; Studio shows that published evidence next to your measurement. See the [glossary](../glossary.md) for these terms.

This example uses **feature 6608**. The Atlas selected it as the fit for "tRNA anticodon (positions 34–36)", with a test **AUPRC** (area under the precision-recall curve) of 0.943 and a test AUROC of 0.9999. Feature numbers have no meaning outside their own dictionary.

## The example data

[`examples/interpret/input.json`](https://github.com/mbzuai-pai/ISD-Studio/blob/main/examples/interpret/input.json) holds the request:

- **sequence**: yeast tRNA-Phe, 76 nucleotides, from [PDB 1EHZ](https://www.rcsb.org/structure/1EHZ) (CC0). Its anticodon, GAA, is at positions 34–36.
- **structure**: the standard tRNA cloverleaf in dot-bracket notation: acceptor stem 1–7 with 66–72, D stem 10–13 with 22–25, anticodon stem 27–31 with 39–43 and T stem 49–53 with 61–65. All 21 pairs are Watson–Crick or G·U pairs. Studio only draws these pairs; it does not use them to compute anything.
- **feature** 6608 of `RiboLoop-SAE-10M16X-Final`.
- **stages** 1, 6 and 12: the recurrent steps of the backbone at which Studio summarises the internal state (see below).
- **attention call** 11 and **head** 0: which attention pattern to return.

Positions of nucleotides count from 1. Feature, attention-call and head numbers count from 0, as in the published files.

## Run the example

```sh
uv run --no-sync python examples/run_project.py interpret
```

The script starts the local service, creates a project named "Example: Interpret an SAE feature", runs one inspection job on the CPU and compares the result with the stored reference. The summary looks like this:

```text
  Feature 6608 of RiboLoop-SAE-10M16X-Final is active (> 0) at 2 of 76 nucleotides. Highest activations:
    position  36 (A)  1.3284
    position  35 (A)  0.3960
    position   1 (G)  0.0000
    ...
  Evidence reports cached: 72 of 72. Linked concepts, selected fits first:
    tRNA anticodon (positions 34-36): selected fit (rank 1 of 5); AUPRC training 0.91833, validation 1.0, test 0.94289
    tRNA anticodon loop: candidate, rank 4 of 5; AUPRC training 0.01848, validation 0.02977, test 0.00676
  ...
Result: the interpret example matches the expected output.
```

If the evidence line reports fewer than 72 reports, the Atlas setup was interrupted. Run the Atlas setup command from the [installation guide](../install.md) again; it resumes where it stopped.

`runs/interpret-<date>-<time>/result.json` contains:

| Field | Meaning |
| --- | --- |
| `activations` | 76 numbers: feature 6608's activation at each nucleotide. 0 means inactive. |
| `evidence` | The Atlas's published associations for this feature, selected fits first. Each gives the feature's `rank` among the concept's `candidates` (rank 1, `selected`, is the fit the Atlas chose; `selected_feature` names it), training, validation and test AUPRC (`train_auprc`, `validation_auprc`, `value`), test AUROC and example RNAs from the Atlas. The Atlas reports choosing rank 1 as the best on validation AUPRC among the 20 features with the highest training AUPRC, with the test set read once, so do not pick a candidate over the selected fit for its test AUPRC. A field the source does not give is `null`; results saved by earlier versions lack these fields. |
| `attention` | A 76 × 76 table: how much each nucleotide (row) draws on each other nucleotide (column) in the chosen attention head. |
| `base_pairs` | The 21 pairs from the dot-bracket annotation you supplied. |
| `stages` | For stages 1, 6 and 12, the size of each nucleotide's internal state (root mean square of its 640 numbers). |
| `sae_revision`, `model_revision`, `backbone_dtype` | Exactly which dictionary and backbone weights were used, and their numeric precision (bfloat16, as published for this dictionary). |

## What the numbers mean

**The feature.** Feature 6608 is zero at 74 of the 76 nucleotides. It is active only at A35 (0.40) and A36 (1.33), two of the three anticodon nucleotides. Nothing in the input marked the anticodon, so this agrees with the published association, measured on a new sequence.

The activation is a magnitude on the SAE's internal scale. It is not a probability, and 1.33 is not "more certain" than 0.40 in any calibrated sense.

To see whether the pattern holds beyond one tRNA, we ran the same feature on two other RNAs from the [Predict](predict.md) example while preparing this guide:

| RNA | Active positions (activation) |
| --- | --- |
| tRNA-Cys, *M. jannaschii* (2ZZN, 75 nt; anticodon GCA at positions 33–35) | 1 (0.38), 13 (0.50), 34 (0.24), **35 (1.00)**, 36 (0.20) |
| 5S rRNA, *E. coli* (4YBB, 120 nt) | none |

In the second tRNA the strongest activation again falls on the third anticodon nucleotide, but the feature also fires weakly at positions 1, 13 and 36. It stays silent on the 5S rRNA. (This tRNA is one nucleotide shorter before its anticodon, so the anticodon sits at sequence positions 33–35 rather than the conventional tRNA numbering 34–36. Studio always reports positions in the sequence you supply.)

**What you can conclude.** In yeast tRNA-Phe, feature 6608 is active only within the anticodon, as its published evidence predicts. Measurements like this let you check whether a published feature–concept association holds for your own sequences.

**What you should not conclude.**

- Two tRNAs and one negative control are anecdotes, not an evaluation. The published AUPRC comes from the Atlas's held-out test set; your own claim would need your own labelled set.
- A feature that tracks a concept does not show that the model uses the concept to make predictions. Establishing that would need an intervention experiment, which Studio does not offer in this release.
- The feature is not a detector you can rely on. In the second tRNA it is active outside the anticodon, and it fires on only two of the three anticodon nucleotides in the first.
- Well-studied tRNAs may be similar to sequences the backbone and the SAE saw during training.

**The published evidence.** The second association, "tRNA anticodon loop" (test AUPRC 0.0068, AUROC 0.52), is not the selected fit for that concept, only its rank-4 candidate, and it is close to chance: the feature marks the anticodon itself, not the whole seven-nucleotide loop. Read every AUPRC together with how common the concept is; the Atlas reports this as the concept's prevalence. The evidence values are quoted from the [RiboLoop SAE Concept Atlas v2.1](https://riboloop-sae-atlas.hf.space/) and the [concept dataset](https://huggingface.co/datasets/mbzuai-pai-lab/RiboLoop-SAE-Concepts) (CC BY-NC 4.0).

**Attention is not base pairing.** In attention call 11, head 0, every nucleotide from position 2 onwards puts most of its attention (0.84 to 1.00) on the nucleotide immediately before it: for position 36, 0.9998 of its attention goes to position 35. The 21 cloverleaf partners receive on average 0.000007 of their partner's attention, far below the 0.013 of an average cell. This head tracks sequence neighbours and ignores pairing. The example looks at this one head only; whatever another head shows, high attention between two nucleotides is not on its own evidence that they pair. A row can add up to less than 1 because Studio removes the start and end tokens the model also attends to; here only position 1 does so noticeably (0.08).

**Stages.** The 10M-Alpha backbone applies the same block 12 times. The stage values show the size of each nucleotide's internal state after steps 1, 6 and 12; here the average grows from 1.98 to 2.49 to 3.03. They show how the representation changes as computation proceeds, not where any concept is encoded.

## Expected output and tolerance

The reference is [`examples/interpret/expected.json`](https://github.com/mbzuai-pai/ISD-Studio/blob/main/examples/interpret/expected.json). It records the dictionary (`RiboLoop-SAE-10M16X-Final`, revision `a5e8ac85416e2a18168418c4c8e9246c138b73de`), its pinned backbone (10M-Alpha, revision `34277cf309f7427a928a642f816e6e9367040cb6`, run in bfloat16 as published), the sequence, the annotation, the CPU device, PyTorch 2.9.1, all 76 activations, the full attention table, the stage values and the published evidence.

A run matches when the inputs, revisions and evidence are identical and the numbers are within these absolute tolerances: 0.01 for activations, 0.001 for attention weights and 0.01 for stage values. The bfloat16 backbone keeps only about three significant digits, so different hardware can give visibly different numbers. The reference was produced on the CPU of an Apple Silicon Mac. On the same Mac's GPU (`--device mps`), the activations at positions 35 and 36 agreed to within 0.005, but G37 became weakly active (0.21), so that run fails the comparison. Use the CPU (the default) to reproduce the reference. Other CPUs have not yet been compared; if your run differs, the comparison table shows by how much. Please report it in a [test report](../beta.md#how-to-report).
