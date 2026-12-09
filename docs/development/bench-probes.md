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

The job extracts sequence embeddings in inference mode. A separate Torch process receives vectors and labels and optimizes only the probe. A linear head has one affine layer; the MLP adds a hidden ReLU layer. Input standardization and regression target scaling use training records. During fitting, only training records enter the optimizer. The validation objective selects the checkpoint, using accuracy for classification and Spearman for regression, with lower validation loss breaking ties. If validation regression targets are constant, use lower validation MSE. The selected head is scored once on test records. This follows the predefined-split and validation-selection conventions of the [RiboLoop-Bench RNA-Scope protocol](https://github.com/mbzuai-pai/RiboLoop-Bench/blob/753077fff793d4a62ec5cb96f78da0ff43aaf31a/docs/user/benchmarks/rnascope.md) for its ncRNA classification and Spearman regression tasks.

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

### What is reported

For each candidate, the comparison reports the score (accuracy or RMSE), and for each candidate except the reference its difference from the reference, an exact paired test of that difference, and intervals for the score and the difference where the evidence below supports them.

**The test.** Each difference is tested with a two-sided paired sign-flip test of the sum over units of the candidate's minus the reference's squared errors (regression) or correct records (classification). Under the null hypothesis that the two heads are exchangeable within each unit, each unit's difference is equally likely to be positive or negative, and the p-value is the share of sign patterns whose total is at least as extreme as the observed one. With one record per unit and classification, this is McNemar's exact test. The p-value counts every sign pattern of the units that differ (exact) for integer differences, and for real differences up to 30 differing units; beyond that it uses 10,000 random sign patterns from the request's seed, as (1 + b) / 10,001. Limits:

- With *k* units that differ, the smallest possible p-value is 2 / 2<sup>*k*</sup>: with 5 or fewer, the test cannot give p < 0.05, and the result says so in `warnings`. For classification, only units where the heads disagree count, so two accurate heads often leave too few (see the power table below).
- The test is exact for exchangeable heads. Two heads with the same mean squared error but differently shaped errors are not exchangeable; in the simulation such a null was rejected at 4.4–5.2% at the 5% level, but this is not guaranteed in general.
- p-values are not adjusted for testing several candidates against one reference; the result says so when there are more than two candidates.

**The intervals.** All are computed at a nominal 95%; whether that level is claimed is decided below.

| Task | Each head's score | Difference from the reference |
| --- | --- | --- |
| Classification, one record per unit | Clopper–Pearson exact interval | Newcombe's (1998) hybrid score interval for paired proportions (method 10) |
| Classification, groups | Clopper–Pearson on the Korn–Graubard (1998) effective sample size (cluster-robust variance, degrees of freedom adjusted by (z / t<sub>G−1</sub>)²) | Newcombe's interval on counts divided by the estimated design effect (at least 1), with the same degrees-of-freedom adjustment |
| Regression (RMSE) | Bonett-type log interval: log(c × MSE) ± t<sub>G−1</sub> × c × SE(MSE) / MSE, with c = G / (G − z) and a cluster-robust SE (Bonett 2006 proposed this form for a standard deviation) | Leave-one-unit-out jackknife standard error of the RMSE difference ("CR3"), t interval with G − 1 degrees of freedom |

G is the number of units. These choices come from [`comparison_methods.py`](validation/analysis/comparison_methods.py), which runs Studio's own implementation (`isd_studio.comparison_stats`) on simulated test sets ([results](validation/results/comparison_methods.json)). The same results record the alternatives that were not shipped: the percentile bootstrap of Studio 0.5 (in the tables below); for the RMSE difference, the delta-method t interval with a linearised standard error, which the validation proposed (coverage 0.910–0.949, against 0.926–0.952 for the jackknife); for one RMSE, the log-scale t interval without Bonett's adjustment (0.831–0.907 with heavy-tailed errors, 0.897–0.943 with Gaussian ones); and for one accuracy, the Wilson interval, which ignores groups (0.811–0.909 with grouped records).

**Decision rule.** For each task, quantity and number of units, Studio takes the lowest coverage of the shipped interval over every simulated condition in which the analysis unit matches how the records are related (Gaussian and heavy-tailed errors, independent records and records in groups, two accuracy levels, and for regression a null with differently shaped errors), at the largest simulated size at or below the number of units and at every larger size. The interval keeps its 95% label only if that coverage is at least 0.925 beyond Monte Carlo error: its lower 95% bound over 4,000 test sets must reach Bradley's (1978) liberal criterion, a miss rate of at most 1.5 times the nominal 5%. Otherwise, if the coverage is at least 0.90, the interval is reported as approximate: `level` is null, the report heads it "Approximate interval", and a warning states the measured coverage under the simulated conditions. Below 0.90, or with fewer than 5 units (the smallest size simulated), the interval is not reported: its fields are null and a warning says why. The exact test is reported at every size. Outcome:

| Units | Accuracy of each head | Accuracy difference | RMSE of each head | RMSE difference |
| --- | --- | --- | --- | --- |
| 1–4 | not reported | not reported | not reported | not reported |
| 5–29 | 95% (lowest coverage 0.953) | 95% (lowest 0.958) | approximate (lowest 0.903) | approximate (lowest 0.927) |
| 30 or more | 95% (lowest 0.953) | 95% (lowest 0.958) | approximate (lowest 0.903) | 95% (lowest 0.938) |

The accuracy intervals are conservative at small sizes. The RMSE intervals are not: no method reached 95% coverage with heavy-tailed errors in the simulation. For the RMSE difference, the jackknife t interval came within the 0.925 criterion at every size (0.9265 at its lowest), but only from 30 units with enough margin to claim the label. For one RMSE, coverage with heavy-tailed errors stayed at 0.90–0.92 from 30 to 100 units. There is no interval for a mean squared error whose coverage can be guaranteed without assumptions about the tails of the errors (Bahadur and Savage 1956), which is why these sentences name the conditions they were measured under.

**Measured coverage** (4,000 simulated test sets per cell; "grouped" conditions have units of 1–7 records with intra-class correlation 0.5, analysed by group):

RMSE difference:

| Units | Studio 0.5 percentile, Gaussian | Jackknife t: Gaussian | heavy-tailed | grouped Gaussian | grouped heavy-tailed | unequal shapes (true difference 0) | Lowest | Studio reports |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 5 | 0.822 | 0.938 | 0.927 | 0.938 | 0.930 | 0.936 | 0.927 | approximate |
| 10 | 0.878 | 0.930 | 0.933 | 0.940 | 0.929 | 0.936 | 0.929 | approximate |
| 20 | 0.917 | 0.942 | 0.927 | 0.942 | 0.937 | 0.945 | 0.927 | approximate |
| 30 | 0.917 | 0.939 | 0.938 | 0.942 | 0.944 | 0.952 | 0.938 | 95% |
| 50 | 0.933 | 0.945 | 0.938 | 0.942 | 0.941 | 0.947 | 0.938 | 95% |
| 100 | 0.943 | 0.949 | 0.939 | 0.949 | 0.946 | 0.949 | 0.939 | 95% |

Accuracy difference (the heads disagree on about 7% of records):

| Units | Studio 0.5 percentile, accuracy near 0.8 | Newcombe: near 0.8 | near 0.95 | grouped, near 0.8 | grouped, near 0.95 | Lowest | Studio reports |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 5 | 0.315 | 1.000 | 1.000 | 1.000 | 1.000 | 1.000 | 95% |
| 10 | 0.529 | 0.999 | 1.000 | 0.997 | 1.000 | 0.997 | 95% |
| 20 | 0.769 | 0.996 | 1.000 | 0.982 | 1.000 | 0.982 | 95% |
| 30 | 0.865 | 0.990 | 1.000 | 0.970 | 0.997 | 0.970 | 95% |
| 50 | 0.916 | 0.974 | 0.999 | 0.958 | 0.982 | 0.958 | 95% |
| 100 | 0.946 | 0.959 | 0.997 | 0.960 | 0.972 | 0.959 | 95% |

Each head's score:

| Units | RMSE, Studio 0.5 percentile, Gaussian | RMSE, Bonett-type: Gaussian | heavy-tailed | grouped Gaussian | grouped heavy-tailed | Studio reports | Accuracy, Studio 0.5 percentile, near 0.8 | Accuracy, Clopper–Pearson: near 0.8 | near 0.95 | grouped, near 0.8 | grouped, near 0.95 | Studio reports |
| ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: | ---: | ---: | ---: | --- |
| 5 | 0.747 | 0.982 | 0.980 | 0.964 | 0.974 | approximate | 0.660 | 0.992 | 0.976 | 0.996 | 0.999 | 95% |
| 10 | 0.833 | 0.956 | 0.934 | 0.952 | 0.942 | approximate | 0.883 | 0.993 | 0.989 | 0.965 | 0.997 | 95% |
| 20 | 0.875 | 0.948 | 0.920 | 0.944 | 0.914 | approximate | 0.925 | 0.978 | 0.983 | 0.961 | 0.976 | 95% |
| 30 | 0.900 | 0.941 | 0.909 | 0.944 | 0.909 | approximate | 0.949 | 0.980 | 0.983 | 0.960 | 0.961 | 95% |
| 50 | 0.916 | 0.946 | 0.903 | 0.944 | 0.910 | approximate | 0.954 | 0.970 | 0.990 | 0.960 | 0.955 | 95% |
| 100 | 0.933 | 0.948 | 0.922 | 0.952 | 0.912 | approximate | 0.956 | 0.967 | 0.984 | 0.958 | 0.953 | 95% |

**False positives.** How often a true null difference is rejected by the sign-flip test at the 5% level, and how often the difference interval excludes 0 (highest over the conditions):

| Units | RMSE test: Gaussian | heavy-tailed | grouped Gaussian | grouped heavy-tailed | unequal shapes | RMSE interval excludes 0, highest | Studio 0.5 percentile excludes 0, Gaussian | Accuracy test: near 0.8 | near 0.95 | grouped, near 0.8 | grouped, near 0.95 | Accuracy interval excludes 0, highest |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 5 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.070 | 0.185 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| 10 | 0.043 | 0.051 | 0.047 | 0.049 | 0.052 | 0.072 | 0.118 | 0.000 | 0.000 | 0.000 | 0.000 | 0.001 |
| 20 | 0.048 | 0.052 | 0.045 | 0.058 | 0.049 | 0.062 | 0.084 | 0.000 | 0.000 | 0.005 | 0.000 | 0.007 |
| 30 | 0.051 | 0.050 | 0.054 | 0.052 | 0.044 | 0.061 | 0.076 | 0.000 | 0.000 | 0.011 | 0.001 | 0.015 |
| 50 | 0.044 | 0.051 | 0.043 | 0.054 | 0.050 | 0.058 | 0.062 | 0.001 | 0.000 | 0.024 | 0.003 | 0.031 |
| 100 | 0.049 | 0.051 | 0.048 | 0.052 | 0.049 | 0.056 | 0.061 | 0.016 | 0.001 | 0.034 | 0.018 | 0.043 |

**Power.** How often the test finds the simulated difference at the 5% level, and the share of test sets in which it cannot reach p < 0.05 at all:

| Units | RMSE, Gaussian: power | cannot reach 0.05 | Accuracy near 0.8: power | cannot reach 0.05 | Accuracy near 0.95: power | cannot reach 0.05 |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 5 | 0.000 | 1.000 | 0.000 | 1.000 | 0.000 | 1.000 |
| 10 | 0.088 | 0.000 | 0.000 | 1.000 | 0.000 | 1.000 |
| 20 | 0.177 | 0.000 | 0.002 | 0.995 | 0.000 | 1.000 |
| 30 | 0.258 | 0.000 | 0.009 | 0.962 | 0.000 | 1.000 |
| 50 | 0.396 | 0.000 | 0.070 | 0.771 | 0.001 | 0.998 |
| 100 | 0.701 | 0.000 | 0.242 | 0.215 | 0.027 | 0.947 |

**Grouped records analysed as independent records.** This is what the record-unit warnings are about: with groups of related records, analysing records misses the grouping whatever the number of units.

| Units (groups) | RMSE difference coverage | RMSE test rejects a true null | Accuracy difference coverage, near 0.8 | Accuracy test rejects a true null, near 0.8 |
| ---: | ---: | ---: | ---: | ---: |
| 5 | 0.814 | 0.163 | 0.988 | 0.000 |
| 10 | 0.815 | 0.180 | 0.976 | 0.002 |
| 20 | 0.816 | 0.185 | 0.951 | 0.013 |
| 30 | 0.821 | 0.182 | 0.943 | 0.024 |
| 50 | 0.814 | 0.186 | 0.935 | 0.039 |
| 100 | 0.812 | 0.197 | 0.929 | 0.049 |

These numbers hold for the simulated conditions; a real held-out set can differ, which is why the report quotes the measured range and the conditions rather than promising a level.

### Result schema

The job result and `metrics.json` carry the same fields; report.md and figure.svg state them in words. Top-level `uncertainty` replaces the `bootstrap` block of earlier results:

```json
{
  "unit": "group",
  "unit_rule": "aligned identity over the shorter sequence ≥ 0.8",
  "unit_source": "split",
  "units": 12,
  "records": 40,
  "seed": 42,
  "nominal_level": 0.95,
  "estimate": {
    "method": "Bonett-type log interval for the mean squared error, cluster-robust",
    "status": "approximate",
    "level": null,
    "simulated_units": 10,
    "simulated_coverage": [0.903, 0.957]
  },
  "difference": {
    "definition": "candidate minus reference",
    "method": "leave-one-unit-out jackknife t interval",
    "status": "approximate",
    "level": null,
    "simulated_units": 10,
    "simulated_coverage": [0.9265, 0.9515],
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
| `nominal_level` | The level every interval is computed at |
| `estimate`, `difference` | For each head's score and for the differences: `method`; `status` (`labelled`, `approximate` or `withheld`); `level`, 0.95 only when labelled; `simulated_units`, the simulated size whose evidence applies (null below 5); `simulated_coverage`, the lowest and highest coverage at that size and above |
| `difference.test` | The test's method, statistic, alternative and null hypothesis, the number of differing units up to which p-values are exact for real differences, and the random sign patterns used beyond that |

Each candidate's `primary` keeps `estimate`, `interval`, `difference` and `difference_interval`, and adds `p_value`, `p_value_exact`, `smallest_p` (the smallest p-value the test could give for these units) and `differing_units`. An interval that is not reported is null, never a range; the reference's difference is 0 and its difference interval and test fields are null. `warnings` lists the sentences of report.md that qualify the result, one each, in the same words: the unit fallback or a record request on a grouped split, intervals that are approximate or not reported with the measured coverage, a test that cannot reach p < 0.05, and unadjusted p-values. It is now also in `metrics.json`, and is empty when there is nothing to say.

Results recorded before this change keep their `bootstrap` block (`method: "paired percentile bootstrap"`, `confidence: 0.95`, `unit`, `units`, `seed`, `replicates`) and their stored intervals: they still load and say which method produced them, and are not recomputed. Their fields map to the new ones as `bootstrap.unit` → `uncertainty.unit`, `bootstrap.units` → `uncertainty.units`, `bootstrap.seed` → `uncertainty.seed`, `bootstrap.difference` → `uncertainty.difference.definition`, `bootstrap.method` → `uncertainty.estimate.method` and `uncertainty.difference.method`, and `bootstrap.confidence` → `uncertainty.estimate.level` and `uncertainty.difference.level` (now per quantity, and null where not claimed). `predictions.csv` names its unit column `unit` instead of `bootstrap_unit`.

### Reproduce a comparison

After running the [yeast probe example](../../examples/bench/yeast_probes.py), substitute the project ID and two regression training job IDs into:

```sh
uv run --no-project --with scikit-learn --with scipy python examples/bench/compare_probes.py http://127.0.0.1:PORT PROJECT comparison-dir JOB_A JOB_B
```

The script submits the report twice, downloads all four files, runs both exported heads again on the held-out sequences and recomputes the metrics with scikit-learn and SciPy. Tolerances are exact for class labels, 1e-5 for reapplying regression heads and 1e-12 for recomputing metrics from the exported predictions. A [sample report](../../examples/bench/reports/yeast-gc/report.md) compares two real heads on five yeast RNAs. Its heads were trained with Studio 0.5, whose similarity split (the k-mer rule) recorded no units, so the report shows the fallback to records with its warning; its `metrics.json` names that rule. Its statistics were recomputed from its own `predictions.csv` and `metrics.json`, without the models, by [`examples/bench/reports/regenerate.py`](../../examples/bench/reports/regenerate.py), which maintainers run after any change to the comparison statistics or wording:

```sh
uv run --no-sync python examples/bench/reports/regenerate.py examples/bench/reports/yeast-gc
```
