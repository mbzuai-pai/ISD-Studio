# Train: fit and reuse a probe on held-out data

**Question.** Do RiboLoop's sequence embeddings contain enough information to read off a simple property of an RNA, its GC content, with a small trained probe?

**What you will do.** Import a labelled dataset, train a linear **probe** on the frozen backbone's embeddings, score it once on **held-out** test records, compare it with a **baseline** and reuse the saved probe on the same records. GC content is a deliberately easy target that you could compute directly. Because the right answer is known exactly, the example is a positive control: it shows how to read every number before you train on a property you cannot compute.

**Time.** About 10 seconds of computing on a laptop CPU, after [installation](../install.md).

## Terms used here

- A **probe** is a small model you train yourself on top of the backbone's embeddings. A *linear* probe computes one weighted sum of the 640 embedding values. The backbone itself is frozen: training changes only the probe.
- Before training, each record belongs to one **partition**. **Training** records fit the probe's weights. **Validation** records choose the best of the 50 training epochs. **Test** records are held out: the probe never sees them until training is over, and they are scored once. Only the test metrics estimate how the probe does on new data.
- The **baseline** predicts the same value, the mean GC fraction of the training records, for every test record. A useful probe must beat it.

More terms are in the [glossary](../glossary.md).

## The example data

[`examples/train/gc-content.csv`](https://github.com/mbzuai-pai/ISD-Studio/blob/main/examples/train/gc-content.csv) contains 60 synthetic RNA sequences of 20 to 40 nucleotides. Their GC fractions range from 0.10 to 0.97. The columns are:

| Column | Meaning |
| --- | --- |
| `id` | Record ID, `syn-01` to `syn-60` |
| `sequence` | The RNA sequence |
| `gc_fraction` | Number of G and C nucleotides divided by the length: the **target** to predict |
| `split` | `train` (40 records), `validation` (10) or `test` (10) |

The script [`make_dataset.py`](https://github.com/mbzuai-pai/ISD-Studio/blob/main/examples/train/make_dataset.py) regenerates the identical file. The sequences are random, so they have no relatives in any database, and the partitions were assigned at random. Studio uses the `split` column as given (the *predefined* split strategy).

## Run the example

```sh
uv run --no-sync python examples/run_project.py train
```

The script starts the local service and creates a project named "Example: Train a GC-content probe". It then:

1. imports the CSV, using `gc_fraction` as the target and `split` as the partition;
2. previews the split: 40 training, 10 validation and 10 test records;
3. trains a linear regression probe on 10M-Alpha embeddings (depth K = 12) for 50 epochs with learning rate 0.01 and seed 42;
4. downloads the saved probe;
5. applies the saved probe to the 10 test sequences in a new job, as a later analysis would;
6. compares everything with the stored reference.

The summary looks like this:

```text
  Held-out test records: 10. Selected epoch: 16.
  Metric     Probe     Training-mean baseline
  mae        0.1271    0.2824
  rmse       0.1407    0.3112
  r2         0.7954    -0.0007
  spearman   0.9394    n/a
  ...
Result: the train example matches the expected output.
```

The results folder `runs/train-<date>-<time>` contains:

| File | Contents |
| --- | --- |
| `result.json` | The test predictions with their true targets, the test metrics, the baseline and its metrics, the selected epoch, the loss and validation score of every epoch, the full split with its seed, and the dataset fingerprint (a checksum of the imported records). |
| `probe.json` | The saved probe: its weights, the scaling learned from the training records, the training settings and the identity of the backbone it needs. This file is all you need to reuse the probe. |
| `reloaded.json` | The saved probe's predictions for the 10 test records, from the separate reuse job. |

The project in Studio also lists the probe as a saved artifact, so the desktop app and the programmatic interfaces can find and reuse it.

## What the numbers mean

The four metrics describe the 10 test records only:

- **MAE** (mean absolute error) 0.127: on average a prediction is 0.127 away from the true GC fraction, against 0.282 for the baseline.
- **RMSE** (root mean squared error) 0.141, against 0.311. RMSE weighs large errors more heavily than MAE.
- **R²** 0.80: the predictions explain about 80% of the variation in GC fraction among the test records. The baseline scores close to 0 because it predicts the training mean for every record.
- **Spearman** 0.94: the probe ranks the test records almost in the correct order of GC content. The baseline gives every record the same value, so it has no ranking.

Validation records chose epoch 16 of 50. For regression, Studio keeps the epoch with the best validation **Spearman** correlation, following the RiboLoop-Bench protocol. This rule rewards putting records in the right order; it does not look at the size of the errors.

The reuse job reproduces the stored test predictions to within 0.000001. The tiny difference arises because the embeddings are recomputed in a different batch.

**How stable are these numbers?** While preparing this guide we trained the same probe on five other random 40/10/10 partitions of the same 60 records (Studio's *random* split strategy, seeds 1 to 5):

| Split | Test RMSE | Baseline RMSE | Test R² | Test Spearman |
| --- | ---: | ---: | ---: | ---: |
| Predefined (this example) | 0.141 | 0.311 | 0.80 | 0.94 |
| Random, seed 1 | 0.329 | 0.250 | −0.88 | 0.98 |
| Random, seed 2 | 0.156 | 0.258 | 0.60 | 0.98 |
| Random, seed 3 | 0.520 | 0.265 | −2.84 | 0.95 |
| Random, seed 4 | 0.069 | 0.214 | 0.89 | 0.98 |
| Random, seed 5 | 0.072 | 0.176 | 0.81 | 0.88 |

The ranking is consistently good, but the size of the errors is not: with two of the five random splits the probe was worse than the baseline.

**What you can conclude.** The frozen 10M-Alpha sequence embedding orders short synthetic RNAs by GC content: test Spearman correlation was 0.88 or higher in all six partitions. Studio's training, held-out scoring and reuse give consistent, reproducible numbers for a given split.

**What you should not conclude.**

- That the probe predicts GC fraction accurately. Its predicted values depend strongly on which 40 records it was trained on. In this example its errors reach 0.25, and two predictions (1.12 and 1.17) exceed the possible maximum of 1, because a linear probe is not limited to the range of the target. Forty training records are few for 640 weights, and the epoch was chosen for ranking, not for error size. This example does not show which of these matters more.
- That one split tells you how good a probe is. Ten test records give a rough estimate, and the table above shows how far it can move. Repeat with several splits, or use more data, before reporting a number.
- Anything about properties that are not simple functions of the sequence. GC content is close to a count of letters, and an average of nucleotide embeddings can retain such composition information.
- Anything about natural RNA families. Random synthetic sequences have no secondary structure or relatives. Natural RNAs that are related to each other need a split that keeps relatives apart (Studio's *group* or *similarity* split strategies); otherwise test metrics overestimate performance on new families.

## Expected output and tolerance

The reference is [`examples/train/expected.json`](https://github.com/mbzuai-pai/ISD-Studio/blob/main/examples/train/expected.json). It records the backbone (10M-Alpha, revision `f45fbee7d60a139f7f0a608054e63feb89fb1727`), the RiboLoop runtime revision, depth 12, the probe settings, the selection rule, CPU, PyTorch 2.9.1, the dataset fingerprint, the split and seed, the selected epoch, all 10 test predictions, the test metrics and the baseline.

A run matches when:

- the settings, split, dataset fingerprint, test IDs and targets are identical;
- the baseline value and baseline metrics agree to within 1e-9, because they depend only on the data;
- the selected epoch is the same, and every test prediction and metric is within 0.001 of the reference;
- the reused probe reproduces this run's own test predictions to within 0.00001.

The reference was produced on an Apple Silicon Mac. Training repeats many small calculations, so a different processor could change the last digits. Please report differences during the [beta](../beta.md).

## Train on your own data

Prepare a CSV or TSV file with one row per RNA and at least `id`, `sequence` and a target column. The target can be a number (regression) or a text label (classification). Add a `split` column with `train`, `validation` or `test` to fix the partitions yourself, or a `group` column so that related sequences stay in the same partition. The [held-out evaluation guide](https://github.com/mbzuai-pai/ISD-Studio/blob/main/docs/development/bench-probes.md) describes every split strategy and option, and a larger example with real yeast RNA annotations.

The example script always uses its own dataset. To train on your own file, use the desktop app or the [Python library, command line or REST API](../interfaces.md).
