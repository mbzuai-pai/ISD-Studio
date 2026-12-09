# Held-out evaluation and frozen probes

Import a labeled CSV or TSV into a [local project](workspace.md). IDs map embeddings and predictions back to the imported records. Use classification for discrete target strings or regression for finite numeric targets. The Models view must have the selected RiboLoop checkpoint and its separately installed runtime before training.

## Splits and metrics

`POST /bench/splits` previews the exact assignments used by a training job:

```json
{"project_id":1,"dataset_id":1,"strategy":"group","seed":42,"train_fraction":0.7,"validation_fraction":0.15}
```

| Strategy | Assignment rule |
| --- | --- |
| `random` | Shuffle records from a stable ID order using the seed. |
| `group` | Put all records sharing an imported group label in the same partition. |
| `similarity` | Connect sequences whose sets of upper-case k-mers meet the Jaccard threshold. Keep each entire connected component together, including transitive matches. Defaults are k = 3 and threshold = 0.8; pass `kmer_size` and `similarity_threshold` to change them. This metric measures shared k-mers rather than aligned nucleotide identity. |
| `predefined` | Honor each record's imported `train`, `validation` or `test` assignment. `val` and `valid` are accepted aliases for validation. For official datasets, select the intended named task and split before import. |

Generated splits assign larger groups first and use the seed to break size ties, filling towards the target counts. Actual group-based counts can differ from the requested fractions. At least three independent units are needed for three nonempty partitions. The response gives the assignments keyed by record ID, actual counts, seed, protocol and dataset fingerprint. The fingerprint is SHA-256 over one UTF-8 JSON array per line, sorted by ID, with fields `[id,sequence,target,group,split]`, no extra spaces and a trailing newline per row.

`POST /bench/metrics` accepts `{"task":"classification","targets":["A","B"],"predictions":["A","A"]}`. Classification reports accuracy and unweighted macro-F1 over labels observed in either list. Regression reports MAE, RMSE, R² and Spearman rank correlation with averaged ties. Undefined R² or correlation is returned as JSON null.

## Training, export and reuse

Submit `POST /jobs` with the chosen project and device:

```json
{
  "project_id": 1,
  "device": "cpu",
  "operation": "models.train_probe",
  "parameters": {
    "dataset_id": 1, "model": "10M-Alpha", "depth": 12,
    "architecture": "mlp", "task": "classification",
    "split": {"strategy": "predefined", "seed": 42},
    "epochs": 30, "learning_rate": 0.005, "hidden_size": 16
  }
}
```

The job extracts sequence embeddings in inference mode. A separate Torch process receives vectors and labels and optimizes only the probe. A linear head has one affine layer; the MLP adds a hidden ReLU layer. Input standardization and regression target scaling use training records. During fitting, only training records enter the optimizer. The validation objective selects the checkpoint: the highest validation accuracy for classification, with lower validation loss breaking ties, and the lowest validation mean squared error for regression. The result records the rule as `selection_metric` (`accuracy` or `negative_validation_mse`). The selected head is scored once on test records. This follows the predefined-split and validation-selection conventions of the [RiboLoop-Bench RNA-Scope protocol](https://github.com/mbzuai-pai/RiboLoop-Bench/blob/753077fff793d4a62ec5cb96f78da0ff43aaf31a/docs/user/benchmarks/rnascope.md), except that regression no longer selects by validation Spearman correlation. That scale-free rule could keep a head worse than predicting the training mean when the validation set is small (validation finding D6). Results stored before this change still say `selection_metric: "spearman"`.

Every training result also reports the saved head's validation metrics and the baseline's (`validation_metrics`, `baseline.validation_metrics`), the calibration slope of the test predictions for regression (`calibration_slope`: the least-squares slope of the targets on the predictions, null for classification or constant predictions), and `warnings`: a list of plain sentences, empty when there is nothing to say. A sentence is added for each partition, validation or test, where the saved head is worse than its baseline: higher RMSE than the training mean, or lower accuracy than the training majority label. Where a partition's regression target has no variance and equals the training mean, the baseline is exact and one sentence says the comparison is not meaningful there instead. The saved head stores the same sentences under `training.warnings`.

Poll `GET /jobs/{id}` for the completed result. It contains held-out predictions and metrics, a training-majority or training-mean baseline on those same records, the training history, the selected epoch and the split. The saved probe JSON contains the learned weights, scaling, label order, training configuration and backbone identity. Reopen the project to find its experiment and `kind: "probe"` artifact. Use `GET /bench/projects/{project_id}/probes/{artifact_id}` to export the same file. Applying a saved probe requires its original model and runtime revision.

```json
{
  "project_id": 1,
  "device": "cpu",
  "operation": "models.apply_probe",
  "parameters": {"artifact_id": 1, "records": [{"id": "s1", "sequence": "ACGU"}]}
}
```

## Reproduce the yeast RNA smoke experiment

The [example](../../examples/bench/yeast_probes.py) reads the GenBank records for *Saccharomyces cerevisiae* S288C [chromosome III (NC_001135.5)](https://www.ncbi.nlm.nih.gov/nuccore/NC_001135.5) and [chromosome VI (NC_001138.5)](https://www.ncbi.nlm.nih.gov/nuccore/NC_001138.5). It extracts strand-oriented tRNA and other ncRNA features, converts T to U, retains valid sequences up to 1,022 nucleotides and removes exact duplicates. It uses the annotated feature type for classification and sequence GC fraction for a regression readout.

Download the two accessions as GenBank files. With the local Studio runtime running and the 10M-Alpha provider available, use its loopback URL:

```sh
curl -fsSL 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=nuccore&id=NC_001135.5&rettype=gbwithparts&retmode=text' -o chromosome-III.gb
curl -fsSL 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=nuccore&id=NC_001138.5&rettype=gbwithparts&retmode=text' -o chromosome-VI.gb
uv run --no-project --with biopython python examples/bench/yeast_probes.py http://127.0.0.1:PORT chromosome-III.gb chromosome-VI.gb
```

The example imports tRNA product or ncRNA-class group labels. It previews all four split strategies twice, checks group separation, checks every cross-partition pair against an independent k-mer Jaccard calculation, and confirms the supplied assignments. It fits linear and MLP heads, reuses the saved heads and compares their predictions to the recorded test predictions (exact class agreement, absolute regression tolerance 1e-5). The reference run used 24 unique records, partitioned into 14 train, 5 validation and 5 test records using the similarity split (k = 3, Jaccard ≥ 0.8). Seed 47 was the first from 42 upward with both annotation labels present in all three partitions; only label coverage was used to select the seed. All 21 qualifying pairs remained in one partition per pair. The small held-out results exercise the pipeline and do not estimate performance on the full RNA populations.

## Compare completed heads

Select two or more successful `models.train_probe` jobs in the same project. The first job is the comparison reference. Submit a `bench.compare` job:

```json
{
  "project_id": 1,
  "device": "cpu",
  "operation": "bench.compare",
  "parameters": {"job_ids":[5,7], "name":"Held-out GC comparison", "bootstrap_seed":42}
}
```

Jobs can use different backbones or probe configurations. Comparison requires the same task, content fingerprint, complete held-out IDs and targets. Studio rechecks the source snapshot and pairs records by ID. An incomplete pair or modified target fails the comparison before any report is registered. The job result gives the denominator, all candidate metrics and the file IDs and paths. The project experiment links four files:

| File | Contents |
| --- | --- |
| `predictions.csv` | One row per test ID with target, bootstrap unit and a column per candidate |
| `metrics.json` | Recomputed metrics, model and head settings, data source, fingerprint, full split assignments, training seed, protocols, uncertainty estimates with their method, level and direction, the reference job, and the Studio and Python versions |
| `figure.svg` | Point estimates with paired intervals; candidate minus reference differences on a separate axis |
| `report.md` | Human-readable comparison with links to the accompanying files |

Download a file using `GET /bench/projects/{project_id}/reports/{artifact_id}`. Keep all four files in the same folder when sharing the Markdown report. Resubmitting a comparison with the same Studio and Python versions gives byte-identical files, apart from the UTC date. Between Python 3.11 and 3.12 or later, interval endpoints can differ in the last floating-point bit. The primary figure and the first report table show accuracy for classification and RMSE in target units for regression, with each candidate's paired difference from the reference. Its 95% percentile intervals use 1,000 paired resamples, with identical Record IDs drawn for every candidate in a replicate. Set `bootstrap_unit: "group"` to resample whole imported groups when records are clustered; a single distinct unit cannot produce an interval. A record-level interval does not adjust for related samples.

The intervals hold each trained head fixed. They describe how the held-out score varies with the records that happen to be held out, not how it varies with retraining on other seeds or training data. Percentile intervals are too narrow with few units. In a [simulation](../../examples/bench/bootstrap_coverage.py) with correlated Gaussian errors and correlated correct/incorrect outcomes, nominal 95% intervals for the paired difference contained the true difference in this share of 2,000 test sets:

| Units | RMSE difference | Accuracy difference |
| ---: | ---: | ---: |
| 5 | 0.806 | 0.323 |
| 10 | 0.867 | 0.516 |
| 30 | 0.918 | 0.888 |
| 100 | 0.944 | 0.945 |

With fewer than 30 units, the report and figure label the intervals as indicative only. An accuracy difference interval of [0, 0] then means both heads scored the same on every resample of those few records, not that they perform equally.

After running the [yeast probe example](../../examples/bench/yeast_probes.py), substitute the project ID and two regression training job IDs into:

```sh
uv run --no-project --with scikit-learn --with scipy python examples/bench/compare_probes.py http://127.0.0.1:PORT PROJECT comparison-dir JOB_A JOB_B
```

The script submits the report twice, downloads all four files, runs both exported heads again on the held-out sequences and recomputes the metrics with scikit-learn and SciPy. Tolerances are exact for class labels, 1e-5 for reapplying regression heads and 1e-12 for recomputing metrics from the exported predictions. A [sample report](../../examples/bench/reports/yeast-gc/report.md) compares two real heads on five similarity-separated yeast RNAs. It was produced before regression probes were selected by validation loss: both heads were selected by validation Spearman correlation (`selection_metric: "spearman"` in its `metrics.json`), so a rerun today selects other epochs and gives other numbers.
