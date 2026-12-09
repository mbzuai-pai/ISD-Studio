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
| `similarity` | Link two records when their [aligned identity over the shorter sequence](#similarity-split) is at least `similarity_threshold` (default 0.8), and keep each connected component of links together, including transitive links. |
| `predefined` | Honor each record's imported `train`, `validation` or `test` assignment. `val` and `valid` are accepted aliases for validation. For official datasets, select the intended named task and split before import. |

Generated splits assign larger groups first and use the seed to break size ties, filling towards the target counts. Actual group-based counts can differ from the requested fractions. At least three independent units are needed for three nonempty partitions. The response gives the assignments keyed by record ID, actual counts, seed, protocol and dataset fingerprint. The fingerprint is SHA-256 over one UTF-8 JSON array per line, sorted by ID, with fields `[id,sequence,target,group,split]`, no extra spaces and a trailing newline per row.

Group and similarity splits also return `units`, what the split kept together:

- the `rule` (`imported group label`, or `aligned identity over the shorter sequence` with its `rule_version` and `threshold`);
- the number of units (`count`), the size of the `largest`, and `sizes`, the number of units of each size, largest first;
- `record_unit`, the unit number of every record, keyed by record ID like `assignments`. Units are numbered 0, 1, ... in the order of their first record by ID: one per imported group label in a group split, one per connected component in a similarity split.

The protocol text repeats the rule, its threshold and the component counts. Any `warnings` are listed as sentences. All of this is stored with the split in the training job's result (`result.split`), the saved probe (`training.split`) and each candidate in the comparison report's `metrics.json` (`candidates[i].split`). Held-out predictions carry record IDs, so the unit of a held-out record is `split.units.record_unit[prediction.id]`. Splits saved before Studio recorded membership have no `record_unit`; random and predefined splits have no `units`.

If one imported group holds more than half of the records, the group split still runs and warns: the validation and test records then come almost entirely from the other groups. The group labels are the user's own scientific statement, so Studio does not override them.

### Similarity split

The similarity split keeps close relatives by sequence out of each other's partitions. Its rule (`aligned identity over the shorter sequence`, version 1; `isd_studio/similarity.py`):

1. ASCII letters are upper-cased and T is read as U. Two records whose sequences are then the same string have identity 1. Otherwise only A, C, G and U can be identical: N, other IUPAC codes and any other character never match, not even themselves, but they count towards the length.
2. For two sequences, the shorter one (m nucleotides) is aligned from end to end against any stretch of the longer one: end gaps in the longer sequence are free (a semi-global alignment). *d* is the smallest number of single-nucleotide substitutions, insertions and deletions that turn the shorter sequence into that stretch. Sequences of equal length are aligned in both directions and the smaller *d* is used.
3. Identity = (m − *d*) / m. Records are linked when identity ≥ `similarity_threshold`, read as the decimal number written (0.8 allows exactly 1 edit in 5 nt, 15 in 76 nt).
4. Each connected component of links is one unit: no linked pair is ever split across partitions.

Examples at the default threshold: `ACGU`/`ACCU` 0.75; `ACGACGU`/`ACGUACGU` 6/7 (one insertion over the shorter length); `ACGU` inside `GGACGUGG` 1; `GGGGACGU`/`ACGUCCCCCCCC` 0.5 (the shorter sequence's own overhang counts); `ANGU`/`ACGU` 0.75.

The denominator is the shorter length, as in CD-HIT-EST's default global identity (`-G 1`, identical bases over the full length of the shorter sequence). A fragment contained in a longer record therefore has identity 1 and joins it, because a fragment of a training RNA in the test set is leakage. CD-HIT-EST counts only identical aligned bases; here an insertion into the shorter sequence also counts against identity, as every edit does.

**What the threshold does.** Share of pairs linked at the default threshold, 200 pairs per cell ([analysis](validation/analysis/similarity_split.py), [results](validation/results/similarity_split.json)). Two kinds of relatives at identity *p*:

- with an *exact* edit budget, exactly round((1 − *p*) × length) edits, each a substitution or an insertion paired with a deletion. Their identity is at least *p* by construction, so this row checks the implementation rather than the rule's sensitivity;
- with *random substitution* at rate 1 − *p* (the validation report's model), whose identity varies around *p*.

Studio 0.5's rule (3-mer set Jaccard ≥ 0.8) is shown for comparison:

| Length (nt) | Unrelated | 95% or 90% relatives, either kind | 80%, exact edits | 80%, random substitution | Studio 0.5: unrelated | Studio 0.5: 90%, random substitution |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 40 | 0.00 | 1.00 | 1.00 | 0.61 | 0.00 | 0.29 |
| 76 | 0.00 | 1.00 | 1.00 | 0.57 | 0.00 | 0.42 |
| 150 | 0.00 | 1.00 | 1.00 | 0.60 | 0.61 | 1.00 |
| 300 | 0.00 | 1.00 | 1.00 | 0.65 | 1.00 | 1.00 |
| 600 | 0.00 | 1.00 | 1.00 | 0.60 | 1.00 | 1.00 |
| 1,022 | 0.00 | 1.00 | 1.00 | 0.62 | 1.00 | 1.00 |

A threshold is a hard cut on each pair's actual identity. Relatives that are 80% identical "on average" straddle 0.8, so only 57–65% of them are linked at 0.8. To keep relatives of about 80% identity together, choose a lower threshold, keeping it above the chance level below. Every Studio decision in these tables is checked against a second implementation of the same definition, by plain dynamic programming. That is an independent implementation, not an independent specification of the rule.

**Chance links.** Unrelated RNAs reach some identity by chance, and more so when one of them is short and the other long, because the short one can match any stretch of the long one. [`similarity_chance.py`](validation/analysis/similarity_chance.py) aligns 20,000 pairs of unrelated random RNAs for each combination of lengths on a grid from 10 to 1,022 nt. It records the identity that at least 1 pair in 1,000 reaches ([results](validation/results/similarity_chance.json)), and makes the table monotone (never lower for a shorter record or a longer partner). Examples:

| Shorter record | Partner of the same length | Partner of 300 nt | Partner of 1,022 nt |
| ---: | ---: | ---: | ---: |
| 12 nt | 0.75 | 0.92 | 0.92 |
| 20 nt | 0.70 | 0.76 | 0.80 |
| 40 nt | 0.65 | 0.68 | 0.70 |
| 76 nt (read as 60, partner as 80) | 0.62 | 0.63 | 0.65 |
| 150 nt | 0.57 | 0.57 | 0.59 |
| 1,022 nt | | | 0.53 |

The split warns when, for some records, the threshold is at or below this chance level for the record's length against the dataset's longest record (lengths between grid points are read conservatively: the record's length rounded down, the partner's rounded up). The warning names how many records and which lengths. This covers both short records beside long ones and thresholds set too low for the dataset (at 0.6, every record of 76 nt is flagged). It is a warning: the hard stop is the largest-component refusal below. At the default 0.8, the chance of linking one short random RNA to one unrelated 1,022-nt RNA was 11.9% at 12 nt, 2.2% at 16 nt, 0.25% at 20 nt, 0.05% at 25 nt and 0 of 2,000 at 30 nt.

**An identity threshold is not a family definition.** Members of one RNA family often share well under 80% sequence identity, because structure is conserved more than sequence, so a family can fall into several components and its members can sit in different partitions. When family or Rfam labels are available, import them as the group column and use the group split: that is the stronger control. The similarity split guards against near-duplicates and close relatives when such labels are missing.

**One dominant component is refused.** When the largest component holds more than half of the records, the split fails with a message instead of running. The held-out partitions could then only come from the remaining minority, and a component that large usually means many records really are close relatives, or the threshold is too low, or short records joined unrelated ones. The message suggests the group split with family or Rfam labels, or a higher threshold. Exactly half is allowed.

**Requests and results from Studio 0.5.** Studio 0.5 linked records whose sets of 3-mers had a Jaccard index of at least 0.8. That rule was not a homology control (validation finding [D3](validation/discrepancies.md#d3-the-similarity-split-is-not-a-homology-control)) and has been removed. A request that still sends `kmer_size` is accepted: the value is ignored, the split uses aligned identity, and its warnings say so. Results recorded by Studio 0.5 are not recomputed: their stored protocol, for example `Connected components of upper-case 3-mer set Jaccard >= 0.8`, still names the old rule, and their saved probes and comparison reports open as before.

### Size limit of the similarity split

Every pair of distinct sequences is aligned exactly: at 80% identity no lossless shortcut exists (the q-gram lemma only holds for words of up to 4 nt, which every long RNA contains, and free end gaps rule out a length filter). The work is counted in dynamic-programming cells, exactly as the aligner lays them out: each sequence of length *m* is aligned against all sequences at least as long, packed side by side, so it fills *m* × (each partner's length plus one guard bit, rounded up to whole bytes) cells; reading each pair's result counts 1,000 more. Studio computes this count before aligning anything and refuses a split above the work limit, by default 3 × 10<sup>11</sup> cells, about a minute on one core of an Apple M4 Max. A split that runs therefore never fills more cells than the limit; its time is proportional to the work only approximately. The message gives the work as a multiple of the limit and the alternatives below.

Measured on one core of an Apple M4 Max, Python 3.13, threshold 0.8, with unrelated random RNAs (the worst case: every pair is aligned in full). [Timing script](validation/analysis/similarity_split_cost.py), [results](validation/results/similarity_split_cost.json):

| Records | Lengths | Work (cells) | Against the default limit | Wall time | Peak memory |
| ---: | --- | ---: | --- | ---: | ---: |
| 1,000 | 20–1,022 nt | 1.4 × 10<sup>11</sup> | 0.48 × | 24 s | 54 MB |
| 2,000 | 20–500 nt | 1.4 × 10<sup>11</sup> | 0.47 × | 25 s | 55 MB |
| 5,000 | 20–150 nt | 1.1 × 10<sup>11</sup> | 0.36 × | 21 s | 50 MB |
| 20,000 | 20–40 nt | 4.2 × 10<sup>11</sup> | 1.4 ×, refused in 9 ms | 56 s with the limit raised | 67 MB |
| 5,000 | 20–1,022 nt | 3.5 × 10<sup>12</sup> | 11.6 ×, refused in 5 ms | 9.9 min with the limit raised (9.7 min projected) | 130 MB |
| 20,000 | 20–1,022 nt | 5.5 × 10<sup>13</sup> | 184 ×, refused in 22 ms | about 2.6 h, extrapolated from the throughput at 1,000 records (not run) | |

Time grows with the work, so with the square of the number of records. Expect two to three times longer on an older laptop. Memory stays small.

To run a larger split anyway, set `similarity_work_limit` (a positive JSON integer, at least the work in the message) in the `split` of a `models.train_probe` job, from the SDK, CLI, REST API or MCP; the desktop app keeps the default. Raising it accepts a proportionally longer run: the 5,000-RNA split above, at 11.6 times the default limit, took 9.9 minutes. A training job reports progress while it groups the records and stops within a fraction of a second when cancelled. `POST /bench/splits` always keeps the default limit, whatever the request says: a preview runs on a server thread that cannot be cancelled, so a large split belongs in a job. The preview's refusal says so, and a preview sent with the option lists it as ignored in its warnings. A preview at the default limit takes up to about a minute, so a client must allow for that (the SDK's default timeout is 30 s). While a 23-s preview or training split ran, other requests to the runtime, including job polling, kept working with a median latency of about 0.2 s (0.3 s at most) instead of 2 ms ([responsiveness script](validation/analysis/similarity_split_responsiveness.py), [results](validation/results/similarity_split_responsiveness.json)). A cancelled training job stopped 0.15 s after the request.

Preview and training each compute the grouping; Studio does not store it between requests.

### Large datasets: cluster externally, then use the group split

Above the limit, cluster the sequences with CD-HIT-EST at the same threshold and import each record's cluster as its group. [`examples/bench/cluster_groups.py`](../../examples/bench/cluster_groups.py) writes the FASTA input (records named by row, T for U) and adds the cluster column:

```sh
python examples/bench/cluster_groups.py fasta records.csv records.fasta
cd-hit-est -i records.fasta -o clusters -c 0.8 -n 5 -G 1 -r 0 -d 0 -M 0 -T 0
python examples/bench/cluster_groups.py groups records.csv clusters.clstr grouped.csv
isd-studio import-dataset PROJECT grouped.csv --target-column target --group-column cluster
```

Then train with `"split": {"strategy": "group"}`. The helper refuses names it did not write, records listed twice or missing, and representatives that are not their own members, so a wrong cluster file fails instead of giving wrong groups. CD-HIT-EST options: `-c 0.8` identity threshold, `-n 5` the word length its guide gives for 0.80–0.85, `-G 1` identity over the full length of the shorter sequence, `-r 0` the given strand only (RNA), `-d 0` full record names, `-M 0 -T 0` no memory limit and all cores. `groups` also reads the two-column `clusters_cluster.tsv` (representative, member) of `mmseqs easy-cluster`; MMseqs2 computes identity on local alignments, so its threshold does not mean the same thing. The helper and the import are tested in CI (`tests/test_similarity_split.py`) with files in both formats; CD-HIT-EST and MMseqs2 themselves are not run there.

These tools assign each sequence to one cluster representative, so two sequences in different clusters can still be as similar as the threshold. Studio's own similarity split never separates such a pair. Family or Rfam labels remain the stronger control when available.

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

The example imports tRNA product or ncRNA-class group labels. It previews all four split strategies twice, checks group separation, checks every cross-partition pair against an independent aligned-identity calculation, and confirms the supplied assignments. It fits linear and MLP heads, reuses the saved heads and compares their predictions to the recorded test predictions (exact class agreement, absolute regression tolerance 1e-5). The reference run, made with Studio 0.5, used 24 unique records, partitioned into 14 train, 5 validation and 5 test records using that version's similarity split (3-mer Jaccard ≥ 0.8, since replaced; see [Similarity split](#similarity-split)). Seed 47 was the first from 42 upward with both annotation labels present in all three partitions; only label coverage was used to select the seed. All 21 qualifying pairs remained in one partition per pair. Run with the current rule, the example's partitions can differ. The small held-out results exercise the pipeline and do not estimate performance on the full RNA populations.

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

Jobs can use different backbones or probe configurations. Comparison requires the same task, content fingerprint, complete held-out IDs and targets. Studio rechecks the source snapshot and pairs records by ID. An incomplete pair or modified target fails the comparison before any report is registered. The job result gives the denominator, all candidate metrics, the file IDs and paths, and `warnings`: the caveats about the intervals that the report states, one sentence each, in the same words. The list is empty when the report states none; results from earlier Studio versions lack the key. The project experiment links four files:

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

With fewer than 30 units, the report and figure label the intervals as indicative only, and the job result lists that caveat in `warnings`. An accuracy difference interval of [0, 0] then means both heads scored the same on every resample of those few records, not that they perform equally.

After running the [yeast probe example](../../examples/bench/yeast_probes.py), substitute the project ID and two regression training job IDs into:

```sh
uv run --no-project --with scikit-learn --with scipy python examples/bench/compare_probes.py http://127.0.0.1:PORT PROJECT comparison-dir JOB_A JOB_B
```

The script submits the report twice, downloads all four files, runs both exported heads again on the held-out sequences and recomputes the metrics with scikit-learn and SciPy. Tolerances are exact for class labels, 1e-5 for reapplying regression heads and 1e-12 for recomputing metrics from the exported predictions. A [sample report](../../examples/bench/reports/yeast-gc/report.md) compares two real heads on five similarity-separated yeast RNAs. It was recorded with Studio 0.5, and its `metrics.json` names that version's k-mer rule. It was also produced before regression probes were selected by validation loss: both heads were selected by validation Spearman correlation (`selection_metric: "spearman"` in its `metrics.json`), so a rerun today selects other epochs and gives other numbers.
