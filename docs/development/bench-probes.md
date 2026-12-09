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
  "parameters": {"job_ids":[5,7], "name":"Held-out GC comparison", "seed":42}
}
```

Optional parameters: `unit` (`"split"`, the default, `"record"` or `"group"`; see [Analysis unit](#analysis-unit)) and `seed`, which seeds the random sign patterns of the test when it is not exact (default 42). Requests written before this change used `bootstrap_unit` (`"record"` or `"group"`) and `bootstrap_seed`; both are still accepted with their old meaning, so `bootstrap_unit: "record"` is an explicit record request. Sending both the old and the new name with different values is refused.

Jobs can use different backbones or probe configurations. Comparison requires the same task, content fingerprint, complete held-out IDs and targets. Studio rechecks the source snapshot and pairs records by ID. An incomplete pair or modified target fails the comparison before any report is registered. The job result gives the denominator, all candidate metrics, the uncertainty of each score and difference (see [Result schema](#result-schema)), the file IDs and paths, and `warnings`. The project experiment links four files:

| File | Contents |
| --- | --- |
| `predictions.csv` | One row per test ID with target, analysis unit (`unit`) and a column per candidate |
| `metrics.json` | Recomputed metrics, model and head settings, data source, fingerprint, full split assignments and units, training seed, protocols, the `uncertainty` block, every candidate's estimate, intervals and test, the `warnings`, the reference job, and the Studio and Python versions |
| `figure.svg` | Point estimates with the intervals that are reported; candidate minus reference differences with their p-values on a separate axis |
| `report.md` | Human-readable comparison: how the uncertainty was computed, the warnings, a table of scores, differences, intervals and p-values, and every metric with each candidate's split rule |

Download a file using `GET /bench/projects/{project_id}/reports/{artifact_id}`. Keep all four files in the same folder when sharing the Markdown report. Resubmitting a comparison with the same Studio version gives byte-identical files, apart from the UTC date: every sum is computed with `math.fsum`, so the numbers no longer depend on the Python version. The primary figure and the first report table show accuracy for classification and RMSE in target units for regression, with each candidate's paired difference from the reference. Every statement treats each trained head as fixed: it describes how the held-out score varies with the records that happen to be held out, not how it varies with retraining on other seeds or training data.

### Analysis unit

Uncertainty is computed over *units*. A unit is a group of held-out records that the split kept together, or a single record. The unit follows the split by default (`unit: "split"`):

- If the heads were trained on a group or similarity split that recorded `units.record_unit`, each unit is one group the split kept together: an imported group label, or a connected component of aligned identity. When the compared heads come from different splits, two held-out records share a unit when any of the splits kept them together.
- If the heads were trained on random or predefined splits, which keep no groups together, each record is a unit. When held-out records share an imported group label, a warning says how many and suggests `unit: "group"`.
- If a head was trained on a group or similarity split saved before splits recorded the unit of each record, the records are analysed as independent units and a warning says so (`unit_source: "fallback"`). Its grouping cannot be recovered from the stored result.

`unit: "record"` treats every held-out record as independent. It is honoured on any split, but on a group or similarity split it adds a warning: with related records, the intervals are too narrow and the test finds differences too often. `unit: "group"` uses the imported group labels and requires one for every held-out record; when they differ from the units the split kept together, a warning says so.

**Effective number of units.** Units of very different sizes carry less information than their count suggests. Studio summarises the sizes by Kish's effective number of units, (Σ *m*<sub>*g*</sub>)² / Σ *m*<sub>*g*</sub>², where *m*<sub>*g*</sub> is the number of held-out records in unit *g*. It equals the number of units when they are the same size, and falls towards 1 as one unit holds more of the records: one unit of 100 records among nine of 4 is worth 1.8 equal units. Whether an interval is reported, and with which status, depends on this effective number, not on the count of units. When one unit holds more than half of the held-out records, no interval is reported and a warning names the unit's share. Records as units (independent records) and groups as units use different interval methods, so their evidence is kept apart.

### What is reported

For each candidate, the comparison reports the score (accuracy or RMSE), and for each candidate except the reference its difference from the reference and an exact paired test of that difference. Intervals for the score and the difference are added where the evidence below supports them.

**The test.** Each difference is tested with a two-sided paired sign-flip test of the sum over units of the candidate's minus the reference's squared errors (regression) or correct records (classification). Under the null hypothesis that the two heads are exchangeable within each unit, each unit's difference is equally likely to be positive or negative, and the p-value is the share of sign patterns whose total is at least as extreme as the observed one. It relies only on that exchangeability, not on how heavy the tails of the errors are. With one record per unit and classification, it is McNemar's exact test. The p-value counts every sign pattern of the units that differ (exact) for integer differences, and for real differences up to 30 differing units; beyond that it uses 10,000 random sign patterns from the request's seed, as (1 + b) / 10,001. Limits:

- The statistic sums each unit's difference, so a unit with more records, or with larger errors, weighs more. One large unit can decide the sign of the total, and the test then has the power of a test on few units: with *k* units that differ, the smallest possible p-value is 2 / 2<sup>*k*</sup>, whatever their sizes. With 5 or fewer differing units, the test cannot give p < 0.05, and the result says so in `warnings`. For classification, only units where the heads disagree count, so two accurate heads often leave too few (see the power table below).
- The test is exact for exchangeable heads. Two heads with the same mean squared error but differently shaped errors are not exchangeable; in the simulation such a null was rejected at 4.2–6.0% (10 records or more) at the 5% level, but this is not guaranteed in general.
- p-values are not adjusted for testing several candidates against one reference; the result says so when there are more than two candidates.

**The intervals.** All are computed at a nominal 95%; whether that level is claimed is decided below. *G*<sub>eff</sub> is Kish's effective number of units, and t quantiles use *G*<sub>eff</sub> − 1 degrees of freedom (at least 1).

| Task | Each head's score | Difference from the reference |
| --- | --- | --- |
| Classification, one record per unit | Clopper–Pearson exact interval | Newcombe's (1998) hybrid score interval for paired proportions (method 10) |
| Classification, groups | Clopper–Pearson with the records counted as *G*<sub>eff</sub> Bernoulli trials | Newcombe's interval on the counts scaled to *G*<sub>eff</sub> pairs |
| Regression (RMSE), records or groups | exp(log MSE ± t × SE)<sup>1/2</sup>, with SE the leave-one-unit-out jackknife standard error of log MSE | Leave-one-unit-out jackknife standard error of the RMSE difference ("CR3"), t interval |

The grouped accuracy intervals rest on a bound that holds for any correlation between records in a unit.

The mean of a unit's records cannot vary more than one record does: the variance of an average of equally distributed values is at most their common variance, whatever their correlation. One record's correctness has variance *p*(1 − *p*) at accuracy *p*, and one record's paired difference (candidate minus reference correct, −1, 0 or 1) has the variance of that difference. Unit means of independent units, weighted by unit size, therefore have at most these variances divided by Kish's *G*<sub>eff</sub>, which is exactly the variance of a mean of *G*<sub>eff</sub> independent records. For a single accuracy this is also the Bhatia–Davis bound for a quantity between 0 and 1.

Counting the records as *G*<sub>eff</sub> trials, or the counts as *G*<sub>eff</sub> pairs, uses that worst case. These are bounds on a variance, not guarantees of coverage. The coverage of the resulting Clopper–Pearson and Newcombe intervals is what the simulation below measures, and they are conservative when the correlation is low. An earlier version estimated the design effect from the units (Korn and Graubard 1998). With intra-class correlation 0.9 and accuracy near 0.99, units without errors hide the clustering, and its coverage fell to 0.34.

These choices come from [`comparison_methods.py`](validation/analysis/comparison_methods.py), which runs Studio's own implementation (`isd_studio.comparison_stats`) on simulated test sets ([results](validation/results/comparison_methods.json)):

- 2,000 sets per cell, at 5, 10, 20, 30, 50 and 100 units, and in the shapes below up to 1,501 units (5 to 223 effective units).
- Unit sizes:
  - one record per unit;
  - 1–7 records;
  - 20 or 100 records;
  - log-normal sizes with a few large units (also with 300 and 1,000 units, 49 and 141 effective units);
  - one unit of 100 records among small ones;
  - a few medium or large units among many single records: 3 × 60 + 120, 5 × 20 + 50, 5 × 40 + 200, 1 × 100 + 400, 10 × 10 + 100, 20 × 15 + 400, 10 × 10 + 300, 20 × 20 + 800 and 1 × 100 + 1,500 records (8 to 223 effective units).

  The largest unit holds up to 418 records.
- In cells with more than 100 units, the exact test (whose Monte Carlo cost grows with the units) runs on the first 200 test sets of each kind; the intervals run on all of them.
- Intra-class correlation 0.05, 0.5 or 0.9.
- Regression errors: Gaussian; t5 per record or per unit; t3 per record or per unit; and a null with equal mean squared error but differently shaped errors.
- Accuracies near 0.5, 0.8, 0.95 and 0.99.

The percentile bootstrap of Studio 0.5 is measured alongside.

**The envelope.** Labels rest on the conditions in which intervals for these quantities can be expected to hold:

- **Classification:** every simulated condition.
- **Regression:** errors whose squared values have finite variance. This covers Gaussian errors, and t5 errors with a scale per record or per unit.

No interval for a mean can guarantee its coverage without such a moment condition (Bahadur and Savage 1956). The regression intervals therefore assume that no small set of records or units dominates the squared error, and report.md says so. With t3 errors (an infinite fourth moment), they cover less. Those conditions are simulated and shown below, outside the envelope, with their measured coverage.

**The data check (regression).** To check that assumption on the user's own records, Studio computes, for each head, the share of its total squared error contributed by the largest unit. For each difference, it computes the share of the total absolute unit-level difference contributed by the largest unit. The threshold for each unit kind and effective-units band is the 99th percentile of that share inside the envelope, so inside the envelope it fires in at most about 1% of test sets. Above it, a warning names the job, the number of units and the share.

The rule for whether the check also withholds the interval was fixed before the simulation ran. It withholds only if, under t3 errors, it raises the lowest coverage among the intervals still reported by at least 0.02 in every band, for both quantities and both unit kinds. Under t3 errors the check lowered the lowest coverage among the intervals it left, by 0.005 to 0.017, instead of raising it: the intervals that miss under heavy tails are mostly those whose sample happens to contain no extreme unit, which no check on the sample can see. The check therefore only warns, and report.md says that the interval may cover less than stated.

**Decision rule.** For each task, quantity, unit kind (records or groups) and effective-units band (5, 10, 20, 30, 50 or 100 and more), Studio takes the lowest coverage of the shipped interval over every in-envelope condition with at least that many effective units.

- **95% label:** that coverage reaches 0.925 beyond Monte Carlo error, meaning its lower 95% bound over 2,000 test sets reaches the lower limit of Bradley's (1978) liberal criterion. Studio applies only that lower limit. Conservative intervals, which cover more than 95%, keep the label, and the report states their measured coverage.
- **Approximate:** the coverage reaches 0.90, again beyond Monte Carlo error (its lower 95% bound). `level` is null, the report heads the interval "Approximate interval", and a warning states the measured coverage.
- **Not reported:** the coverage is below 0.90, there are fewer than 5 effective units, or one unit holds more than half of the held-out records. The fields are null and a warning says why, pointing to the test.

The exact test is reported in every case. Outcome, with the lowest in-envelope coverage of each band:

| Effective units | Accuracy, records | Accuracy, groups | Accuracy difference, records | Accuracy difference, groups | RMSE, records | RMSE, groups | RMSE difference, records | RMSE difference, groups |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 5–9.9 | 95% (0.952) | 95% (0.965) | 95% (0.948) | 95% (0.997) | not reported (0.868) | not reported (0.830) | approximate (0.922) | not reported (0.882) |
| 10–19.9 | 95% (0.952) | 95% (0.965) | 95% (0.948) | 95% (0.997) | not reported (0.868) | not reported (0.830) | approximate (0.922) | not reported (0.882) |
| 20–29.9 | 95% (0.952) | 95% (0.965) | 95% (0.948) | 95% (0.997) | not reported (0.884) | not reported (0.858) | approximate (0.922) | not reported (0.885) |
| 30–49.9 | 95% (0.952) | 95% (0.965) | 95% (0.948) | 95% (0.997) | not reported (0.889) | not reported (0.865) | approximate (0.929) | not reported (0.900) |
| 50–99.9 | 95% (0.967) | 95% (0.965) | 95% (0.948) | 95% (0.997) | not reported (0.889) | not reported (0.872) | approximate (0.936) | approximate (0.928) |
| 100 or more | 95% (0.967) | 95% (0.965) | 95% (0.948) | 95% (0.997) | not reported (0.911) | not reported (0.872) | 95% (0.948) | approximate (0.928) |
| below 5, or largest unit > 50% of records | not reported | not reported | not reported | not reported | not reported | not reported | not reported | not reported |

The grouped accuracy difference is conservative everywhere (lowest coverage 0.997, flagged `conservative` and described as wider than a 95% interval needs to be); a grouped accuracy covers at least 0.965, and for records the accuracy covers at least 0.952 and its difference 0.948. One head's RMSE is not reported at any size: inside the envelope its interval covered as little as 0.830 with one t5 scale per unit, and still 0.872 with very unequal units at 100 to 223 effective units (for records, 0.911 at 100, within Monte Carlo error of the 0.90 floor). The RMSE difference is approximate for records from 5 effective units (lowest 0.922) and labelled 95% from 100 (lowest 0.948); for groups it is not reported below 50 effective units (as low as 0.882, with one t5 scale per unit, and 0.900 at 30 to 49, within Monte Carlo error of the floor) and approximate from 50 (lowest 0.928).

**Outside the envelope** (t3 errors, per record and per unit), lowest and highest coverage of the shipped intervals:

| Effective units | RMSE, records | RMSE, groups | RMSE difference, records | RMSE difference, groups |
| --- | --- | --- | --- | --- |
| 5 | 0.767–0.807 | 0.710–0.923 | 0.909–0.929 | 0.727–0.960 |
| 10 | 0.767–0.788 | 0.710–0.923 | 0.909–0.929 | 0.727–0.957 |
| 20 | 0.771–0.788 | 0.732–0.923 | 0.918–0.929 | 0.747–0.957 |
| 30 | 0.771–0.782 | 0.732–0.923 | 0.918–0.929 | 0.761–0.957 |
| 50 | 0.771–0.773 | 0.747–0.900 | 0.918–0.927 | 0.836–0.957 |
| 100 | 0.773–0.773 | 0.747–0.900 | 0.927–0.927 | 0.844–0.953 |

**The data check** (99th percentile thresholds inside the envelope):

| Effective units | Squared error, records | Squared error, groups | Difference, records | Difference, groups |
| --- | --- | --- | --- | --- |
| 5 | 96.7% | 93.4% | 93.7% | 93.2% |
| 10 | 85.8% | 83.7% | 83.2% | 83.5% |
| 20 | 75.4% | 74.8% | 72.0% | 72.2% |
| 30 | 66.9% | 67.2% | 66.2% | 63.4% |
| 50 | 58.1% | 55.4% | 56.9% | 55.3% |
| 100 | 45.7% | 45.1% | 43.7% | 42.2% |

How often the check fires, and the lowest coverage of all intervals and of the intervals it would leave (regression, 5 or more effective units, largest unit at most half of the records):

| Condition | Envelope | Fires (head): median, max | Fires (difference): median, max | Head coverage: all, kept (lowest) | Difference coverage: all, kept (lowest) |
| --- | --- | --- | --- | --- | --- |
| gaussian | inside | 0.000, 0.003 | 0.000, 0.002 | 0.874, 0.874 | 0.926, 0.925 |
| t5 | inside | 0.000, 0.010 | 0.000, 0.010 | 0.868, 0.866 | 0.922, 0.920 |
| t5_group | inside | 0.002, 0.010 | 0.003, 0.010 | 0.830, 0.829 | 0.882, 0.881 |
| unequal_shape | inside | 0.000, 0.003 | 0.000, 0.001 | 0.929, 0.929 | 0.928, 0.928 |
| t3 | outside | 0.006, 0.079 | 0.010, 0.080 | 0.767, 0.755 | 0.909, 0.904 |
| t3_group | outside | 0.023, 0.073 | 0.028, 0.092 | 0.710, 0.705 | 0.727, 0.721 |

**Measured coverage by accuracy level.** Lowest coverage of the accuracy intervals, 5 or more effective units: for records, 0.952 (head) and 0.948 (difference) near 0.5, 0.968 and 0.962 near 0.8, 0.979 and 0.995 near 0.95, 0.984 and 1.000 near 0.99; for groups, 0.965 or more (head) and 0.997 or more (difference). The per-cell numbers, with interval widths, are in the results file.

**False positives of the test:**

| Effective units | Regression, inside envelope | Regression, t3 | Classification | Grouped records analysed as records (contrast), regression |
| --- | --- | --- | --- | --- |
| 5 | 0.060 | 0.062 | 0.056 | 0.454 |
| 10 | 0.060 | 0.062 | 0.056 | 0.454 |
| 20 | 0.060 | 0.062 | 0.056 | 0.454 |
| 30 | 0.060 | 0.062 | 0.055 | 0.454 |
| 50 | 0.060 | 0.060 | 0.050 | 0.454 |
| 100 | 0.055 | 0.058 | 0.050 | 0.443 |

The highest rates are what Monte Carlo noise gives over several hundred cells of 2,000 test sets (standard error 0.005 at 5%). Cells with more than 100 units ran the test on 200 null sets each (standard error 0.015); pooled, they rejected a true null in 4.7% for regression inside the envelope (90 cells, 18,000 tests); 4.8% for regression with t3 errors (60 cells, 12,000 tests); 2.6% for classification (120 cells, 24,000 tests). Analysing grouped records as independent records (the last column; groups of 20 records with intra-class correlation 0.5) rejects a true null in 44–45% of test sets: this is what the record-unit warnings are about.

**The review's cases** (each cell 2,000 test sets; the last three are the second review's very unequal shapes):

| Case | Effective units | Largest unit | Head coverage (shipped) | Difference coverage (shipped) | Studio 0.5 percentile: head, difference | What Studio reports |
| --- | ---: | ---: | ---: | ---: | --- | --- |
| 5 units × 100 records, ICC 0.05, Gaussian (RMSE) | 5.0 | 20.0% | 0.944 | 0.946 | 0.835, 0.833 | head not reported; difference not reported |
| 10 units × 20 records, ICC 0.05, Gaussian (RMSE) | 10.0 | 10.0% | 0.951 | 0.959 | 0.895, 0.910 | head not reported; difference not reported |
| 30 units × 20 records, ICC 0.05, Gaussian (RMSE) | 30.0 | 3.3% | 0.946 | 0.946 | 0.934, 0.932 | head not reported; difference not reported |
| one unit of 100 among 10, ICC 0.5 (RMSE) | 1.7 | 76.3% | 0.997 | 0.998 | 0.824, 0.862 | head not reported; difference not reported |
| one unit of 100 among 30, ICC 0.5 (RMSE) | 4.3 | 46.9% | 0.958 | 0.977 | 0.884, 0.916 | head not reported; difference not reported |
| one unit of 100 among 10, ICC 0.5, accuracy 0.8 | 1.7 | 76.3% | 1.000 | 1.000 | 0.849, 0.860 | head not reported; difference not reported |
| one unit of 100 among 30, ICC 0.5, accuracy 0.8 | 4.3 | 46.9% | 1.000 | 1.000 | 0.911, 0.913 | head not reported; difference not reported |
| 10 units × 100 records, ICC 0.9, accuracy 0.8 | 10.0 | 10.0% | 0.994 | 1.000 | 0.843, 0.876 | head 95%; difference 95% |
| 10 units × 100 records, ICC 0.9, accuracy 0.99 | 10.0 | 10.0% | 0.998 | 1.000 | 0.303, 0.348 | head 95%; difference 95% |
| 30 records, t3 errors (RMSE) | 30.0 | 3.3% | 0.782 | 0.929 | 0.669, 0.883 | head not reported; difference approximate |
| 30 units × 20 records, ICC 0.05, t3 per unit (RMSE) | 30.0 | 3.3% | 0.745 | 0.844 | 0.673, 0.806 | head not reported; difference not reported |
| 10 × 10 + 300 singletons, ICC 0.9, t5 per unit (RMSE) | 123.1 | 2.5% | 0.887 | 0.948 | 0.870, 0.929 | head not reported; difference approximate |
| 20 × 20 + 800 singletons, ICC 0.9, t5 per unit (RMSE) | 163.6 | 1.7% | 0.872 | 0.955 | 0.859, 0.930 | head not reported; difference approximate |
| 20 × 15 + 400 singletons, ICC 0.9, t5 per unit (RMSE) | 100.0 | 2.1% | 0.872 | 0.943 | 0.855, 0.924 | head not reported; difference approximate |

These numbers hold for the simulated conditions; a real held-out set can differ, which is why the report quotes the envelope and the measured range rather than promising a level beyond it.

### Result schema

The job result and `metrics.json` carry the same fields; report.md and figure.svg state them in words. Top-level `uncertainty` replaces the `bootstrap` block of earlier results. Example: a regression comparison on a similarity split with 60 held-out components of 3 records each.

```json
{
  "unit": "group",
  "unit_rule": "aligned identity over the shorter sequence ≥ 0.8",
  "unit_source": "split",
  "units": 60,
  "records": 180,
  "effective_units": 60.0,
  "largest_share": 0.016666666666666666,
  "degrees_of_freedom": 59.0,
  "seed": 42,
  "nominal_level": 0.95,
  "tail_check": {
    "statistic": "largest unit's share of the squared error, and of the absolute unit-level difference",
    "estimate_threshold": 0.554,
    "difference_threshold": 0.553,
    "withholds": false
  },
  "estimate": {
    "method": "leave-one-unit-out jackknife t interval for the log mean squared error",
    "status": "withheld",
    "level": null,
    "conservative": false,
    "withheld_because": "low simulated coverage",
    "simulated_effective_units": 50,
    "simulated_coverage": [
      0.872,
      0.973
    ]
  },
  "difference": {
    "definition": "candidate minus reference",
    "method": "leave-one-unit-out jackknife t interval",
    "status": "approximate",
    "level": null,
    "conservative": false,
    "withheld_because": null,
    "simulated_effective_units": 50,
    "simulated_coverage": [
      0.928,
      0.9595
    ],
    "test": {
      "method": "paired sign-flip test",
      "statistic": "sum over units of candidate minus reference squared errors",
      "alternative": "two-sided",
      "null_hypothesis": "the two heads are exchangeable within each unit",
      "exact_up_to_units": 30,
      "replicates": 10000
    }
  }
}
```

| Field | Meaning |
| --- | --- |
| `unit` | `record` or `group` |
| `unit_rule` | The grouping rule with its threshold (`imported group label`, `aligned identity over the shorter sequence ≥ 0.8`), or null for records |
| `unit_source` | `split` (the default followed the split), `requested` (the request named the unit) or `fallback` (the split recorded no units; records used) |
| `units`, `records` | Number of distinct units and of held-out records |
| `effective_units` | Kish's effective number of units, (Σ *m*)² / Σ *m*² over the units' sizes; equal to `units` for equal sizes and to `records` for records |
| `largest_share` | The share of the held-out records in the largest unit; above 0.5 no interval is reported |
| `degrees_of_freedom` | Of the t quantiles: `effective_units` − 1, at least 1 |
| `nominal_level` | The level every interval is computed at |
| `tail_check` | Regression only (null for classification): the data check's thresholds for this comparison's band (null below 5 effective units) and whether it withholds intervals (`false`: it only warns) |
| `estimate`, `difference` | For each head's score and for the differences: `method`; `status` (`labelled`, `approximate` or `withheld`); `level`, 0.95 only when labelled; `conservative`, true when labelled and even the lowest coverage is at least 0.975 (Bradley's upper limit: the interval is wider than a 95% interval needs to be, and report.md says so); `withheld_because` (`dominant unit`, `few effective units`, `low simulated coverage`, or null); `simulated_effective_units`, the band whose evidence applies (null when there is none); `simulated_coverage`, the lowest and highest in-envelope coverage in that band |
| `difference.test` | The test's method, statistic, alternative and null hypothesis, the number of differing units up to which p-values are exact for real differences, and the random sign patterns used beyond that |

Each candidate's `primary` keeps `estimate`, `interval`, `difference` and `difference_interval`, and adds the test's `p_value`, `p_value_exact`, `smallest_p` (the smallest p-value the test could give for these units) and `differing_units`, and for regression the data check's `squared_error_share` (the largest unit's share of this head's squared error) and `difference_share` (its share of the absolute unit-level difference from the reference). `interval_withheld_because` explains a regression `interval` that is null although intervals are reported: `no squared error` (every prediction exact) or `squared error in one unit` (leaving that unit out leaves no error, so the jackknife on log MSE cannot be computed); each has its own warning. The second head of the example:

```json
{
  "estimate": 0.7399332023980976,
  "interval": null,
  "difference": 0.2522271204218641,
  "difference_interval": [
    0.1638997598497952,
    0.34055448099393304
  ],
  "p_value": 9.999000099990002e-05,
  "p_value_exact": false,
  "smallest_p": 9.999000099990002e-05,
  "differing_units": 60,
  "squared_error_share": 0.06779121222012809,
  "difference_share": 0.09684517025075333,
  "interval_withheld_because": null
}
```

An interval that is not reported is null, never a range; the reference's difference is 0 and its difference interval, test fields and `difference_share` are null; classification has null shares. `warnings` lists the sentences of report.md that qualify the result, one each, in the same words, and is also in `metrics.json` (empty when there is nothing to say). For the example:

```json
[
  "RMSE intervals for each head are not reported: in that simulation, the leave-one-unit-out jackknife t interval for the log mean squared error contained the true value in as few as 87.2% of test sets with 50 or more effective units; the paired sign-flip test still applies to the differences.",
  "Intervals for the differences are approximate: in that simulation, the leave-one-unit-out jackknife t interval contained the true value in 92.8–96.0% of test sets with 50 or more effective units, so no confidence level is claimed."
]
```

The warnings cover the unit fallback, a record request on a grouped split, held-out records sharing imported labels after an ungrouped split, a dominant unit or too few effective units, intervals that are approximate or not reported with their measured coverage, the data check, a test that cannot reach p < 0.05, and unadjusted p-values.

Results recorded before this change keep their `bootstrap` block (`method: "paired percentile bootstrap"`, `confidence: 0.95`, `unit`, `units`, `seed`, `replicates`) and their stored intervals: they still load and say which method produced them, and are not recomputed. Their fields map to the new ones as `bootstrap.unit` → `uncertainty.unit`, `bootstrap.units` → `uncertainty.units`, `bootstrap.seed` → `uncertainty.seed`, `bootstrap.difference` → `uncertainty.difference.definition`, `bootstrap.method` → `uncertainty.estimate.method` and `uncertainty.difference.method`, and `bootstrap.confidence` → `uncertainty.estimate.level` and `uncertainty.difference.level` (now per quantity, and null where not claimed). `predictions.csv` names its unit column `unit` instead of `bootstrap_unit`.

### Reproduce a comparison

After running the [yeast probe example](../../examples/bench/yeast_probes.py), substitute the project ID and two regression training job IDs into:

```sh
uv run --no-project --with scikit-learn --with scipy python examples/bench/compare_probes.py http://127.0.0.1:PORT PROJECT comparison-dir JOB_A JOB_B
```

The script submits the report twice, downloads all four files, runs both exported heads again on the held-out sequences and recomputes the metrics with scikit-learn and SciPy. Tolerances are exact for class labels, 1e-5 for reapplying regression heads and 1e-12 for recomputing metrics from the exported predictions. A [sample report](../../examples/bench/reports/yeast-gc/report.md) compares two real heads on five yeast RNAs. Its heads were trained with Studio 0.5, whose similarity split (the k-mer rule) recorded no units, so the report shows the fallback to records with its warning; its `metrics.json` names that rule. It was also produced before regression probes were selected by validation loss: both heads were selected by validation Spearman correlation (`selection_metric: "spearman"` in its `metrics.json`), so a rerun today selects other epochs and gives other numbers. Its statistics were recomputed from its own `predictions.csv` and `metrics.json`, without the models, by [`examples/bench/reports/regenerate.py`](../../examples/bench/reports/regenerate.py), which maintainers run after any change to the comparison statistics or wording:

```sh
uv run --no-sync python examples/bench/reports/regenerate.py examples/bench/reports/yeast-gc
```
