# Train: fit and reuse a probe on held-out data

**Question.** Do RiboLoop's sequence embeddings contain enough information to read off a simple property of an RNA, its GC content, with a small trained probe?

**What you will do.** Import a labelled dataset, train a linear **probe** on the frozen backbone's embeddings, score it once on **held-out** test records, compare it with a **baseline** and reuse the saved probe on the same records. An optional last step compares it with a second probe on the same test records. GC content is a deliberately easy target that you could compute directly. Because the right answer is known exactly, the example is a positive control: it shows how to read every number before you train on a property you cannot compute.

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
  Held-out test records: 10. Selected epoch: 29 (lowest validation loss).
  Metric     Probe     Training-mean baseline
  mae        0.1091    0.2824
  rmse       0.1487    0.3112
  r2         0.7715    -0.0007
  spearman   0.9515    n/a
  Calibration slope: 0.7368
  Warnings: none
  ...
Result: the train example matches the expected output.
```

The results folder `runs/train-<date>-<time>` contains:

| File | Contents |
| --- | --- |
| `result.json` | The test predictions with their true targets, the test metrics and calibration slope, the baseline and its metrics, the selected epoch and the rule that chose it (`selection_metric`), the validation metrics of the saved probe and of the baseline, any `warnings`, the training and validation loss of every epoch, the full split with its seed, and the dataset fingerprint (a checksum of the imported records). |
| `probe.json` | The saved probe: its weights, the scaling learned from the training records, the training settings and the identity of the backbone it needs. This file is all you need to reuse the probe. |
| `reloaded.json` | The saved probe's predictions for the 10 test records, from the separate reuse job. |

The project in Studio also lists the probe as a saved artifact, so the [command line, Python library and REST API](../interfaces.md) can find and reuse it.

## What the numbers mean

The four metrics describe the 10 test records only:

- **MAE** (mean absolute error) 0.109: on average a prediction is 0.109 away from the true GC fraction, against 0.282 for the baseline.
- **RMSE** (root mean squared error) 0.149, against 0.311. RMSE weighs large errors more heavily than MAE.
- **R²** 0.77: the predictions explain about 77% of the variation in GC fraction among the test records. The baseline scores close to 0 because it predicts the training mean for every record.
- **Spearman** 0.95: the probe ranks the test records almost in the correct order of GC content. The baseline gives every record the same value, so it has no ranking.
- **Calibration slope** 0.74: the slope of the straight line that best predicts the true GC fraction from the probe's prediction. At 1, the predictions spread out exactly as much as the true values. Below 1, as here, they are too spread out: high predictions are too high and low ones too low. Above 1 they are too compressed.

Validation records chose epoch 29 of 50. For regression, Studio keeps the epoch with the lowest validation **loss** (the mean squared error on the validation records), so the chosen probe is the one whose errors were smallest on data it was not fitted to. For classification it keeps the epoch with the highest validation accuracy.

**Warnings: none** means the saved probe did better than the baseline on both the validation and the test records. When it does worse on either, the result's `warnings` list says so in a sentence that gives both errors, and the saved probe keeps the same sentences. Treat such a probe as not useful: its predictions are further from the truth than the training mean.

Results saved by earlier versions of Studio record `selection_metric: "spearman"`: regression probes were then chosen by validation Spearman correlation, which looks only at the order of the predictions. With only 10 validation records, that rule sometimes kept a probe that was worse than the baseline. The [validation findings](https://github.com/mbzuai-pai/ISD-Studio/blob/main/docs/development/validation/discrepancies.md#d6-regression-probe-selection-can-keep-a-head-worse-than-the-training-mean) give examples on this dataset.

The reuse job reproduces the stored test predictions to within 0.000001. The tiny difference arises because the embeddings are recomputed in a different batch.

**How stable are these numbers?** While preparing this guide we trained the same probe on five other random 40/10/10 partitions of the same 60 records (Studio's *random* split strategy, seeds 1 to 5):

| Split | Selected epoch | Test RMSE | Baseline RMSE | Test R² | Test Spearman | Calibration slope |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Predefined (this example) | 29 | 0.149 | 0.311 | 0.77 | 0.95 | 0.74 |
| Random, seed 1 | 30 | 0.054 | 0.250 | 0.95 | 0.98 | 1.08 |
| Random, seed 2 | 11 | 0.082 | 0.258 | 0.89 | 0.95 | 1.09 |
| Random, seed 3 | 37 | 0.072 | 0.265 | 0.93 | 0.92 | 0.99 |
| Random, seed 4 | 44 | 0.069 | 0.214 | 0.89 | 0.98 | 0.80 |
| Random, seed 5 | 50 | 0.074 | 0.176 | 0.80 | 0.90 | 0.77 |

The probe beat the baseline on every split, with no warnings, but its test RMSE still varied almost threefold, and this example's predefined split gave the largest error.

**What you can conclude.** The frozen 10M-Alpha sequence embedding orders short synthetic RNAs by GC content: test Spearman correlation was 0.90 or higher in all six partitions, and every probe's errors were well below the baseline's. Studio's training, held-out scoring and reuse give consistent, reproducible numbers for a given split.

**What you should not conclude.**

- That the probe predicts GC fraction accurately. Its predicted values depend strongly on which 40 records it was trained on. In this example its errors reach 0.33, and two predictions (1.20 and 1.21) exceed the possible maximum of 1, because a linear probe is not limited to the range of the target; the calibration slope of 0.74 shows the same overshoot. Forty training records are few for 640 weights.
- That one split tells you how good a probe is. Ten test records give a rough estimate, and the table above shows how far it can move. Repeat with several splits, or use more data, before reporting a number.
- Anything about properties that are not simple functions of the sequence. GC content is close to a count of letters, and an average of nucleotide embeddings can retain such composition information.
- Anything about natural RNA families. Random synthetic sequences have no secondary structure or relatives. Natural RNAs that are related to each other need a split that keeps relatives apart; otherwise test metrics overestimate performance on new families. Studio's *group* split keeps records with the same imported label together: with family or Rfam labels it is the stronger control. Its *similarity* split keeps together records whose sequences are at least 80% identical when aligned. An identity threshold is not a family definition, because members of one family often share much less sequence.

## Expected output and tolerance

The reference is [`examples/train/expected.json`](https://github.com/mbzuai-pai/ISD-Studio/blob/main/examples/train/expected.json). It records the backbone (10M-Alpha, revision `f45fbee7d60a139f7f0a608054e63feb89fb1727`), the RiboLoop runtime revision, depth 12, the probe settings, the selection rule, CPU, PyTorch 2.9.1, the dataset fingerprint, the split and seed, the selected epoch, all 10 test predictions, the test metrics, the calibration slope, the baseline and the warnings.

A run matches when:

- the settings, split, dataset fingerprint, test IDs and targets are identical;
- the baseline value and baseline metrics agree to within 1e-9, because they depend only on the data;
- the selected epoch and the warnings are the same, and every test prediction, metric and the calibration slope are within 0.001 of the reference;
- the reused probe reproduces this run's own test predictions to within 0.00001.

The reference was produced on an Apple Silicon Mac. Training repeats many small calculations, so a different processor could change the last digits. Please report differences in a [test report](../beta.md#how-to-report).

## Compare two probes

One probe's test score does not tell you whether a different probe would do better. Studio's comparison report puts two or more trained probes side by side on exactly the same test records, with a paired test of each difference and, where they can be trusted, uncertainty intervals. Here it compares the linear probe with an **MLP** probe, which adds one hidden layer of 32 units (Studio's default) and so can fit curved relationships. Both are trained on the same split with the same settings.

This step uses the Python library. Install the interfaces and start the service as described in [Scripts and AI agents](../interfaces.md). Then save this script as `compare.py` in the `ISD-Studio` folder and run `uv run --no-sync python compare.py` in a second terminal:

```python
from isd_studio.client import StudioClient

studio = StudioClient("http://127.0.0.1:8765")
project = studio.create_project("Compare GC probes")["id"]
dataset = studio.import_dataset(
    project,
    "examples/train/gc-content.csv",
    target_column="gc_fraction",
    split_column="split",
)["id"]
settings = {
    "dataset_id": dataset,
    "model": "10M-Alpha",
    "depth": 12,
    "task": "regression",
    "split": {"strategy": "predefined", "seed": 42},
    "epochs": 50,
    "learning_rate": 0.01,
}
jobs = []
for architecture in ("linear", "mlp"):
    job = studio.train(
        {**settings, "architecture": architecture, "name": f"{architecture} probe"},
        project_id=project,
        device="cpu",
    )
    studio.wait(job["id"])
    jobs.append(job["id"])
comparison = studio.submit(
    "bench.compare",
    {"job_ids": jobs, "name": "Linear and MLP probes for GC fraction"},
    project_id=project,
    device="cpu",
)
studio.wait(comparison["id"])
result = studio.result(comparison["id"])
uncertainty = result["uncertainty"]


def span(values, quantity):
    if values is None:
        return "no interval reported"
    level = uncertainty[quantity]["level"]
    kind = f"{level:.0%} interval" if level else "approximate interval"
    return f"{kind} {values[0]:.3f} to {values[1]:.3f}"


for candidate in result["candidates"]:
    rmse = candidate["primary"]
    print(
        f"{candidate['name']}: RMSE {rmse['estimate']:.3f}, {span(rmse['interval'], 'estimate')}"
    )
mlp = result["candidates"][1]["primary"]
print(
    f"MLP minus linear: {mlp['difference']:+.3f}, {span(mlp['difference_interval'], 'difference')}"
)
print(f"Sign-flip test: p = {mlp['p_value']:.3f}")
for warning in result["warnings"]:
    print("Warning:", warning)
print("Report:", result["paths"]["report"])
```

The script reads the interval's level from the result instead of assuming one: Studio states a confidence level only where its simulations show that the interval earns it. It takes about 15 seconds and prints:

```text
linear probe: RMSE 0.149, no interval reported
mlp probe: RMSE 0.093, no interval reported
MLP minus linear: -0.056, approximate interval -0.173 to 0.061
Sign-flip test: p = 0.367
Warning: RMSE intervals for each head are not reported: in that simulation, the leave-one-unit-out jackknife t interval for the log mean squared error contained the true value in as few as 86.7% of test sets with 10 or more effective units; the paired sign-flip test still applies to the differences.
Warning: Intervals for the differences are approximate: in that simulation, the leave-one-unit-out jackknife t interval contained the true value in 92.1–95.6% of test sets with 10 or more effective units, so no confidence level is claimed.
Report: <data folder>/artifacts/<project>/comparison-<random>/report.md
```

The last line shows the report's full path on your computer. The first job in `job_ids`, here the linear probe, is the **reference**. Studio first checks that both jobs used the same dataset, task, test records and targets, and refuses to compare them otherwise. The report folder in your data folder holds four files: `report.md`, readable in any Markdown viewer, which states how the uncertainty was computed and repeats the warnings; `figure.svg`, which plots each RMSE and the difference with their intervals and the p-value; `predictions.csv`, both probes' prediction for every test record; and `metrics.json`, every metric with the settings, split, seeds, test results and software versions. The [held-out evaluation guide](https://github.com/mbzuai-pai/ISD-Studio/blob/main/docs/development/bench-probes.md#compare-completed-heads) describes them in full.

**How the uncertainty is computed.** The `split` column of this dataset keeps no groups of related records together, so Studio treats each of the 10 test records as an independent unit. (After a group or similarity split it would treat each group of related records as one unit.) To test the difference, it takes each record's squared error under the MLP minus its squared error under the linear probe. If the two probes were interchangeable, each of these 10 differences would be equally likely to favour either probe. The p-value is the share of all 1,024 ways of giving them signs that produce a total at least as large as the one observed. The test relies on nothing else, so it holds however unevenly the errors are spread.

Studio also computes 95% intervals, but reports them only as far as its simulations show that they contain the true value about that often. For 10 records, an interval for one probe's RMSE did not (as little as 87% of the time), so none is reported. The interval for the difference came close (92–96%), so it is reported as approximate, and the warnings give the measured coverage. Both rest on an assumption the report states: that no small set of records dominates the squared error. With heavier-tailed errors they cover less.

**What you can conclude.** On these 10 test records the MLP's predictions were closer to the true GC fraction: RMSE 0.093 against 0.149, and R² 0.91 against 0.77 (in the report's second table). Its ranking was slightly worse (Spearman 0.92 against 0.95). The test gives p = 0.37: if the two probes were interchangeable, a total difference at least this large would arise by chance more than one time in three. The approximate interval for the difference, −0.173 to 0.061, includes 0. These records do not show that one probe has the lower error.

**What you should not conclude.**

- That the MLP is the better architecture for this task, or that the two are equally good. Ten records give the test little power: in Studio's simulation, it detected a real RMSE difference of 0.2 between heads with errors of size 1 and 1.2 only 9% of the time with 10 records, and 69% of the time with 100.
- That the intervals cover retraining. They treat both trained probes as fixed and vary only which test records are drawn. Training on another split can move a probe's RMSE far more, as the table of random splits above shows for the linear probe.
- That the result would hold with more data or other settings. The MLP has about 20,000 weights fitted to 40 training records. To compare architectures, repeat the comparison over several splits, or use a larger dataset.

## Train on your own data

Prepare a CSV or TSV file with one row per RNA and at least `id`, `sequence` and a target column. The target can be a number (regression) or a text label (classification). Add a `split` column with `train`, `validation` or `test` to fix the partitions yourself, or a `group` column, such as an Rfam family, so that related sequences stay in the same partition. Without labels, the similarity split groups records by aligned sequence identity; it compares every pair of sequences, so it is limited to about 1,400 RNAs of mixed length up to 1,022 nt by default (more if they are shorter). The [held-out evaluation guide](https://github.com/mbzuai-pai/ISD-Studio/blob/main/docs/development/bench-probes.md) describes every split strategy and option, and a larger example with real yeast RNA annotations.

The example script always uses its own dataset. To train on your own file, use the [command line, Python library or REST API](../interfaces.md#train-a-probe): import the file with its target column, then submit a training job with the new dataset's ID.
