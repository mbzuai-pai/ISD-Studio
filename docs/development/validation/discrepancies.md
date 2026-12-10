# Discrepancies found in the v1.0 scientific validation

Each entry gives:
- its reproduction;
- the size of the effect measured on 2026-12-09 (one machine, an Apple M4 Max);
- why it matters scientifically, and whether the validator considers it a release blocker;
- a proposed fix;
- the maintainer's disposition, recorded on 2026-12-09.

Studio's scientific behaviour was not changed by this validation. Each defect has a strict expected-failure reproduction (`xfail(strict=True, raises=AssertionError)` in `tests/scientific/`, or a `known (Dn)` row of the release gate). A fix turns the reproduction into a failure until its marker is removed. Tests under `tests/scientific/` that need no real resources run in CI. The ones in `test_real_resources.py`, and the release gate, need the real models. D1 is a characterised precision effect, not a defect, so it has no expected failure.

D9–D12 come from the [CUDA run on Linux](README.md#cuda-run-nvidia-rtx-5000-ada-linux) at commit `9cb6e6c`, then the head of [#63](https://github.com/mbzuai-pai/ISD-Studio/pull/63), on an NVIDIA RTX 5000 Ada. D13 comes from the re-run at #63's later head `c60eca7`. Their reproductions are failing rows of that run's ledger ([results/cuda/](results/cuda/results.md)) and the diagnostic [analysis/diagnose_linux.py](analysis/diagnose_linux.py). No gate row, tolerance or status rule was changed for them, so the rows keep failing until Studio or the gate changes. Their maintainer dispositions were recorded on 2026-12-09.

| ID | Discrepancy | Severity | Release blocker (validator's view) | Maintainer disposition |
| --- | --- | --- | --- | --- |
| [D3](#d3-the-similarity-split-is-not-a-homology-control) | The similarity-aware split links unrelated RNAs of 150 nt or more and misses close relatives of tRNA length | High | Yes, for the similarity-aware split claim | Fix for v1.0, release blocker. The similarity split must group by sequence identity under alignment, with a guard when one component holds most records; the k-mer set method is removed or renamed for what it is. |
| [D2](#d2-comparison-intervals-labelled-95-under-cover-at-small-held-out-sizes) | Comparison intervals labelled 95% under-cover in simulation at small held-out sizes; resampling ignores the split's grouping | High | Yes, for the "95%" label | Fix for v1.0, release blocker for the label. The resampling unit follows the split's unit, and the interval is not labelled 95% where it does not cover. Resolved by [#71](https://github.com/mbzuai-pai/ISD-Studio/pull/71) (2026-12-10): the analysis unit follows the split, with exact sign-flip tests and intervals labelled only where simulated coverage allows; the gate's D2 rows are ordinary checks. |
| [D6](#d6-regression-probe-selection-can-keep-a-head-worse-than-the-training-mean) | Regression probes selected by validation Spearman can keep an epoch that is worse than the training mean on validation and test | Medium | No, if the default changes or a warning is shown before release | Fix for v1.0. Regression probes select the epoch by validation loss, and a result worse than its baseline is flagged. |
| [D4](#d4-atlas-evidence-does-not-mark-the-selected-fit) | Atlas evidence shows four non-selected candidate features per concept with their test AUPRC and no rank | Medium | No; small fix recommended before release | Fix for v1.0 as a labelling change on the Atlas evidence (candidate fits shown as candidates, ordered, with the ordering stated). |
| [D8](#d8-160m-beta-heads-declare-bf16-inputs-studio-supplies-fp32) | Three 160M-Beta head cards declare BF16 input states; Studio supplies FP32 states | Low–Medium | No | Fix for v1.0: Studio follows the precision the head card declares. Superseded on 2026-12-09: the card's precision on accelerators, FP32 on CPU ([D8](#d8-160m-beta-heads-declare-bf16-inputs-studio-supplies-fp32)). |
| [D1](#d1-atlas-results-at-bf16-depend-on-the-device) | Atlas results at the released BF16 precision differ between CPU and Apple GPU (a precision effect, not a defect) | Medium | No, with labelling | Accept for v1.0 with labelling: precision and device recorded in provenance and explained in the user guide. |
| [D5](#d5-the-secondary-structure-map-reports-05-for-self-pairs) | The secondary-structure probability map reports 0.5 for self-pairs | Low | No | Fix for v1.0 (self-pairs carry no probability). |
| [D7](#d7-sae-backbones-are-downloaded-twice) | SAE backbones are downloaded a second time, although their weights are byte-identical to the model pins | Low (storage) | No | Fix if time allows in v1.0, otherwise v1.1; not a blocker. Moved to after v1.0 ([#62](https://github.com/mbzuai-pai/ISD-Studio/issues/62)). |
| [D10](#d10-at-bf16-a-records-output-depends-on-the-records-that-share-its-forward-pass) | At BF16, a record's output depends on the records that share its forward pass, on Linux CPU and CUDA (not on Apple) | Medium | Yes, for #63's claim that each BF16 output is what the record gives on its own | Fixed in #63 (one record per forward pass at reduced precision); verified on Linux CPU and CUDA at `c60eca7`. |
| [D12](#d12-provider-setup-installs-cpu-only-pytorch) | Provider setup installs CPU-only PyTorch, so Studio cannot use an NVIDIA GPU as shipped | Medium (platform) | Only if v1.0 claims CUDA support | Fix for v1.0, as a separate change after #63. Resolved by [#75](https://github.com/mbzuai-pai/ISD-Studio/pull/75) (2026-12-10): setup installs the CUDA build for a supported NVIDIA GPU, verified on an RTX 5000 Ada. |
| [D9](#d9-on-cuda-fp32-structure-and-interface-heads-run-with-tf32) | On CUDA, FP32 structure and interface heads run their cuDNN layers at TF32 and differ from CPU beyond the FP32 tolerance | Low–Medium | No; fix or label before claiming FP32 agreement on CUDA | Fixed in #63 (TF32 off for cuDNN and CUDA matrix products in the provider workers); verified on CUDA at `c60eca7`. The gate's reference also switches TF32 off (#68). |
| [D11](#d11-the-gates-helper-tolerance-is-below-fp32-rounding-for-large-activations) | The release gate's Studio-against-helper tolerance for SAE tracks (1e-5 absolute) is below FP32 rounding for large activations; fails on Linux | Low (validation tooling) | No | Gate rule corrected in #68: the FP32 rounding bound of the helper's encode, with wrong-answer controls. |
| [D13](#d13-mkls-first-parallel-vector-math-call-in-a-process-can-lose-accuracy) | Seen on x86-64 Linux, where PyTorch uses Intel MKL: a process's first multi-threaded MKL vector-math call (here the Beta checkpoints' rotary tables) sometimes returned one thread's share at low accuracy, matching MKL's low-accuracy mode, failing CPU rows intermittently | Medium (reproducibility) | Yes, until guarded | Fixed by [#83](https://github.com/mbzuai-pai/ISD-Studio/pull/83): one small single-threaded MKL call before any model code in every process; verified (0 of 1,200 Studio workers, 0 of 400 reference processes, final run clean). PyTorch's Windows builds also use MKL; there it was tested only at 2 and 4 threads, where nothing deviated. Upstream reports drafted. |

## D3. The similarity split is not a homology control

**Reproduction.** `tests/scientific/test_split_leakage.py::test_default_similarity_rule_does_not_link_unrelated_long_rnas` and `::test_default_similarity_split_keeps_close_relatives_of_trna_length_together` (CI). Rule under test: `isd_studio/bench.py::_similarity_groups` with the defaults k = 3 and Jaccard ≥ 0.8.

**Measured.** Share of sequence pairs linked by the default rule (200 random pairs per cell; relatives made by random substitution):

| Length (nt) | Unrelated random RNAs | 95% identity | 90% identity | 80% identity |
| ---: | ---: | ---: | ---: | ---: |
| 40 | 0.00 | 0.58 | 0.15 | 0.01 |
| 76 | 0.00 | 0.85 | 0.41 | 0.04 |
| 150 | 0.69 | 1.00 | 1.00 | 0.95 |
| ≥ 300 | 1.00 | 1.00 | 1.00 | 1.00 |

There are only 64 possible 3-mers. Beyond about 150 nt nearly all of them are present in any RNA, so the Jaccard index of any two RNAs tends to 1. On the 26 natural test RNAs published with the 160M-Beta ncRNA head (13 Rfam classes, 67–477 nt), the default rule merges 17 RNAs from 10 different classes into one component, so the split follows length rather than relatedness. A longer k does not rescue a Jaccard threshold of 0.8: at k = 5 or 7, only 0–34% of 95%-identity pairs are linked.

The code does what its documentation says: it measures shared k-mers, not aligned nucleotide identity (`bench-probes.md`). The defect is offering this method as the similarity-aware leakage control.

**Why it matters.** Homology leakage is the main way held-out RNA metrics become optimistic. For short RNAs, the rule lets close relatives sit in train and test. For long RNAs it collapses the data into one component, which can make a split impossible or put most records in one partition for reasons unrelated to homology. Reports then attribute the result to a "similarity-aware" protocol.

**Proposed fix.** Link records by pairwise alignment identity: for example, a banded global alignment with identity ≥ 80% over the shorter sequence, as used by CD-HIT-EST, optionally through an external clusterer (MMseqs2 or CD-HIT-EST). Report the number and size of the components, and refuse or warn when the largest component holds more than half of the records.

Even an identity threshold is not a family definition. RNA family members often share well under 80% sequence identity, so family or Rfam labels with the group split remain the better control when they are available.

**Resolved by** [#64](https://github.com/mbzuai-pai/ISD-Studio/pull/64) (2026-12-09). The similarity split now links two records when their aligned identity over the shorter sequence is at least the threshold (semi-global alignment, every substitution, insertion and deletion counted; default 0.8), keeps connected components together, and refuses a split whose largest component holds more than half of the records. The k-mer rule is removed, and results recorded with it still name it. Both reproductions above pass without their markers. Unrelated random RNAs are now linked in 0 of 200 pairs at every length from 40 to 1,022 nt, and relatives made by random substitution at 95% and 90% in 200 of 200 ([analysis](analysis/similarity_split.py), [results](results/similarity_split.json)). Relatives with an edit budget of exactly 20% (substitutions and indels) are all linked, but that is true by construction. Relatives made by random substitution at a nominal 80% are linked in only 57–65% of pairs, because about half of them fall just under 0.8: to keep relatives of about 80% identity together, a lower threshold is needed. The split warns when its threshold is near the identity that unrelated RNAs of the dataset's lengths reach by chance. The 26 natural test RNAs above form 26 components; their closest pair, two members of one class, has identity 0.64. Definition, size limit and measurements: [bench-probes.md](../bench-probes.md#similarity-split).

## D2. Comparison intervals labelled 95% under-cover at small held-out sizes

**Reproduction.**
- `tests/scientific/test_metrics_and_bootstrap.py::test_report_interval_has_nominal_coverage_at_five_units` (CI) runs Studio's own `_bootstrap` in a reduced simulation.
- `tests/scientific/test_comparison_unit.py::test_comparison_resamples_the_unit_the_split_kept_together[group]` (CI) asserts that a comparison of heads trained on a group split resamples groups.
- The release gate's report rows, with 9 and 2 units.
- Simulation: `docs/development/validation/analysis/bootstrap_methods.py`, with 2,000 test sets per size and 1,000 resamples each. It reproduces `examples/bench/bootstrap_coverage.py` exactly (0.806/0.323, 0.867/0.516, 0.918/0.888, 0.944/0.945).

**Measured, under the simulation's assumptions.** In the main case, the per-record errors of two regression heads are correlated Gaussians, and two classification heads disagree on about 10% of records. Coverage of nominal 95% intervals for the paired difference, and how often a true null is rejected at the 5% level:

| Units | RMSE: percentile (Studio) | RMSE: delta-method t | RMSE: bootstrap-t | RMSE null rejected: percentile / delta-t / exact sign-flip | Accuracy: percentile (Studio) | Accuracy: Newcombe | Accuracy: Bonett–Price |
| ---: | ---: | ---: | ---: | --- | ---: | ---: | ---: |
| 5 | 0.818 | 0.924 | 0.918 | 0.198 / 0.082 / 0.000 | 0.311 | 1.000 | 1.000 |
| 10 | 0.880 | 0.924 | 0.926 | 0.110 / 0.066 / 0.043 | 0.541 | 1.000 | 1.000 |
| 30 | 0.924 | 0.945 | 0.940 | 0.077 / 0.058 / 0.045 | 0.877 | 0.990 | 0.991 |
| 100 | 0.937 | 0.944 | 0.945 | 0.060 / 0.059 / 0.052 | 0.958 | 0.968 | 0.968 |

Heavy-tailed case: the same design, with each record's errors multiplied by a scale shared by both heads (Student t errors with 5 degrees of freedom, as when some records are hard for every head):

| Units | RMSE: percentile (Studio) | RMSE: BCa | RMSE: bootstrap-t | RMSE: delta-method t | Null rejected: percentile / delta-t / exact sign-flip |
| ---: | ---: | ---: | ---: | ---: | --- |
| 5 | 0.808 | 0.783 | 0.906 | 0.915 | 0.180 / 0.066 / 0.000 |
| 10 | 0.867 | 0.829 | 0.896 | 0.913 | 0.119 / 0.081 / 0.045 |
| 30 | 0.912 | 0.871 | 0.915 | 0.928 | 0.089 / 0.072 / 0.054 |
| 100 | 0.909 | 0.877 | 0.899 | 0.923 | 0.067 / 0.054 / 0.045 |

With heavy tails, no interval reaches 95% even at 100 units: the delta-method t interval comes closest (0.91–0.93), and BCa is worst. Only the exact sign-flip test keeps its error rate near 5%.

The 31–82% coverage figures at 5 units are specific to this simulation; real held-out sets will differ. The pattern is general: percentile intervals are too narrow when units are few, and for accuracy the interval collapses to [0, 0] whenever both heads agree on every resampled record. BCa does no better than percentile (0.813 and 0.311 at 5 units). Bootstrap-t reaches 0.92 at 5 units, but its intervals are three times wider (3.26 against 1.02).

With families in the held-out set (4 records per family, intra-class correlation 0.5), record-level resampling covers 80–83% at 20–120 records and does not improve with more records. Group resampling alone reaches only 83% at 5 groups, 88% at 10 and 92% at 30. Following the split's unit is necessary but not sufficient with few groups.

**Why it matters.** Studio exports these intervals as 95% confidence statements in `report.md`, `figure.svg` and `metrics.json`. Below 30 units the report says "indicative only", but the label, the figure and the JSON `confidence: 0.95` still claim nominal coverage. In the simulation, with RMSE at 5 units, the percentile test declared a difference between two equally good heads one time in five. Resampling records after a group or similarity split ignores the clustering the split was designed to respect.

**Proposed fix (for the follow-up to choose from, with the evidence above).**
- Accuracy difference: the exact McNemar test on discordant pairs, with a Newcombe (method 10) or Bonett–Price interval. Both are conservative at small n and near nominal at 100 in the simulation.
- RMSE difference: a delta-method t interval on per-record influence values, plus an exact paired sign-flip test on squared-error differences. The delta-method interval reached 0.92 at 5 units on Gaussian errors, but only 0.91–0.93 at every size with t(5) errors. Label it with the coverage it can claim, and prefer the exact test for the decision. The sign-flip test cannot reach p < 0.05 two-sided with 5 or fewer non-tied records, and should say so.
- Resample the split's unit by default (`group` for group splits; similarity components once they are exposed as units), record the unit used, and report how many units there are.
- Below about 10 units, show the exact test result instead of interval endpoints.

**Resolved by** the pull request for [#60](https://github.com/mbzuai-pai/ISD-Studio/issues/60) (2026-12-10). The analysis unit now follows the split: a comparison of heads trained on a group or similarity split analyses the groups the split kept together (`split.units.record_unit`), and records otherwise. A request for records on a grouped split is honoured with a warning, and a split saved without its units falls back to records with a warning. Every difference carries an exact paired sign-flip test (McNemar's exact test for classification with one record per unit). It relies only on exchangeability in sign under the null, not on tail weight; when it cannot reach 0.05, the result says so.

The percentile bootstrap is replaced:
- **Accuracy:** Clopper–Pearson and Newcombe intervals. With groups, the records count as Kish's effective number of trials, which bounds the variance for any within-unit correlation.
- **RMSE difference:** a leave-one-unit-out jackknife t interval.
- **One RMSE:** a jackknife interval on log MSE.

A [simulation](analysis/comparison_methods.py) runs Studio's own implementation ([results](results/comparison_methods.json); 1,125 cells of 2,000 test sets). It covers:
- 5 to 1,501 units of 1 to 418 records, of equal or very unequal sizes, including a few large units among many single records (up to 223 effective units);
- intra-class correlation 0.05–0.9;
- Gaussian, t5 and t3 errors per record and per unit;
- accuracies 0.5–0.99.

Whether an interval keeps its 95% label, is approximate or is not reported depends on the task, the unit kind and Kish's effective number of units. The 95% label and the 0.90 floor for "approximate" are both judged beyond Monte Carlo error, by the minimum over an envelope: every classification condition, and for regression, errors whose squared values have finite variance. There is no interval when one unit holds more than half of the records or there are fewer than 5 effective units.

Outcome:
- Accuracy and accuracy differences: 95% from 5 effective units (lowest coverage 0.948; grouped differences conservative).
- RMSE difference: approximate for records from 5 (lowest 0.922) and 95% from 100; for groups, not reported below 50 effective units and approximate from 50 (lowest 0.928).
- One head's RMSE: not reported at any size (as low as 0.830 inside the envelope, and 0.872 with very unequal units at 100 or more effective units).

With t3 errors, outside the envelope, the RMSE intervals covered 0.71–0.96, and report.md states the assumption. A data check on the largest unit's share of the squared error or of the difference warns but does not withhold, because withholding lowered t3 coverage instead of raising it. The sign-flip test rejected a true null in 3.8–6.2% of test sets for regression (cells with 10 or more units tested on all null sets; the range Monte Carlo noise gives over several hundred cells) and at most 5.6% for classification. Analysing grouped records as independent records rejected it in up to 45%. The reproductions above pass without their markers: the five-unit test now checks whatever interval Studio reports, and the unit test also covers the similarity split. The release gate's report rows are ordinary checks that recompute the statistics independently. Decision rule, schema and full tables: [bench-probes.md](../bench-probes.md#what-is-reported).

## D6. Regression probe selection can keep a head worse than the training mean

**Reproduction.**
- `tests/scientific/test_real_resources.py::test_regression_selection_never_keeps_a_head_worse_than_the_mean` (real resources).
- Release gate row "regression epoch selection never keeps a head worse than the training mean on validation".

Both assert the rule itself, over the Train example's predefined split and random seeds 1–5: whenever some epoch beats the training-mean baseline on validation MSE, the selected epoch must too.

Analysis: `docs/development/validation/analysis/probe_selection.py` runs Studio's `probe_worker.fit` and a re-implementation that differs only in the selection rule. The re-implementation reproduced Studio's selected epoch and predictions exactly in all 36 configurations.

**Measured.** Train example panel (60 synthetic RNAs, 40/10/10), 10M-Alpha K = 12, linear probe, 50 epochs, learning rate 0.01:

| Split | Selected by validation Spearman (Studio) | Selected by validation MSE | Last epoch | Training mean | Ridge (closed form) |
| --- | --- | --- | --- | ---: | ---: |
| Predefined (Train example) | epoch 16, RMSE 0.141 | epoch 29, 0.149 | 0.112 | 0.311 | 0.027 |
| Random, seed 1 | **epoch 1, RMSE 0.329**, calibration slope 2.26 | epoch 30, 0.054 | 0.061 | 0.250 | 0.018 |
| Random, seed 2 | epoch 10, 0.156 | epoch 11, 0.082 | 0.073 | 0.258 | 0.018 |
| Random, seed 3 | **epoch 1, RMSE 0.520**, slope 2.85 | epoch 37, 0.072 | 0.087 | 0.265 | 0.021 |
| Random, seed 4 | epoch 44, 0.069 | epoch 44, 0.069 | 0.077 | 0.214 | 0.025 |
| Random, seed 5 | epoch 39, 0.072 | epoch 50, 0.074 | 0.074 | 0.176 | 0.026 |

How the failure happens:
- "Epoch 1" is the probe after a single optimiser step from its random initialisation.
- Because GC content dominates the embedding's variance, that probe already ranks the 9–10 validation records with Spearman 0.95–0.98.
- No later epoch strictly exceeds that value, and the tie-break on validation loss applies only to equal Spearman values, so the first epoch is kept.

The same happened with 240 records (random seed 3: epoch 1, RMSE 0.512) but not with 960. The MLP probe showed it once at 60 records (seed 4: epoch 1, RMSE 0.661).

This is the selection criterion interacting with a small validation set. On this one synthetic panel, later epochs are well calibrated (slope near 1) and closed-form ridge regression on the same embeddings reaches RMSE 0.009–0.027. That is evidence that Studio's scaling and reuse behave correctly and that the embeddings carry the signal; it was not tested on other targets.

**Why it matters.** Studio's comparison reports use RMSE as the primary regression metric, while the head was chosen by a scale-free criterion. A user can receive a saved, reusable head whose predictions are systematically miscalibrated and worse than predicting the training mean, with nothing flagging it.

**Proposed fix.** Select regression epochs by validation MSE. If Spearman selection is kept as an option for reproducing RiboLoop-Bench rank-based tasks, label it so. In either mode, flag a result whose selected head is worse than the training-mean baseline, and report the calibration slope.

**Resolved by [#63](https://github.com/mbzuai-pai/ISD-Studio/pull/63) (2026-12-09).** Regression probes select the epoch with the lowest validation MSE (`selection_metric: negative_validation_mse`), with no option for the old rule. Every training result carries `warnings`: one sentence for each partition (validation, test) where the saved head is worse than its baseline (training mean for regression, majority label for classification), and an empty list otherwise. It also reports `calibration_slope`: the slope of the test targets on the predictions, the reverse of the regression used in the analysis above. Results stored earlier still say `spearman`. The Train example now selects epoch 29 (test RMSE 0.149); random seeds 1 and 3 select epochs 30 and 37 (RMSE 0.054 and 0.072). The reproduction and the gate row pass.

## D4. Atlas evidence does not mark the selected fit

**Reproduction.** `tests/scientific/test_atlas_conventions.py::test_evidence_distinguishes_the_selected_fit_from_other_candidates` (CI). Release gate rows "selected fit marked" (11 SAEs).

**Measured.** Each published concept report lists 5 candidate features. Rank 1 is the aligned feature chosen by the Atlas protocol: the top 20 by training AUPRC, the best of those on validation AUPRC, and test read once. The index's fit equals rank 1 for all 792 concept–dictionary pairs, within the index's 4-decimal rounding.

`isd_studio/atlas/library.py::associations` returns all five candidates as evidence rows with `metric: test_auprc`, but without `rank`, a selected flag or the validation AUPRC. For example, the 10M16X-Final tRNA-anticodon concept selects feature 6608 (test AUPRC 0.943), while the non-selected candidate 9202 shows test AUPRC 1.0.

**Why it matters.** A user who compares features by the displayed test AUPRC is selecting on the test set, and may report a candidate that the published protocol rejected on validation. The numbers are copied correctly (0 mismatches against the reports); the problem is the missing context.

**Proposed fix.** Carry `rank` and `selected = (rank == 1)` from the report, and show the training and validation AUPRC alongside test. Label non-selected candidates as candidates, ordered by rank, with the ordering rule stated.

**Resolved by** [#65](https://github.com/mbzuai-pai/ISD-Studio/pull/65) (2026-12-09). Evidence rows carry `rank`, `selected` (rank 1), the report's number of `candidates`, the `selected_feature` and the training and validation AUPRC, and list selected fits first; rows stored earlier load with these fields unknown. The desktop cards mark the selected fit, label the others as candidates with their rank and state the ordering rule. The reproduction passes without its expected-failure marker, and the release gate's 11 "selected fit marked" rows are ordinary checks.

## D1. Atlas results at BF16 depend on the device

This is a characterised precision effect, not a defect; it has no expected-failure test.

**Evidence.**
- Release gate rows `determinism · atlas CPU vs mps` and area `lead 1`.
- `tests/scientific/test_real_resources.py::test_atlas_on_the_accelerator_matches_upstream_on_the_same_device` shows that Studio's own MPS path is correct: on MPS it equals the released helper on MPS. The gate's `atlas … (mps)` rows show the same.

**Measured.** See [lead 1 in the report](README.md#lead-1-atlas-on-apple-gpu). The sample is six dictionaries and four inputs on one machine:
- At FP32, MPS and CPU agree to a relative L2 of at most 3.4e-6 in the SAE-site activations, and no published-threshold call changes.
- At the released BF16 precision, 0.9–2.8% of published-threshold calls of the selected concept features change between CPU and MPS. The mean TopK overlap per nucleotide is 0.96–0.98.
- BF16 against FP32 on the CPU alone changes 0.6–3.6% of calls.
- Feature 6608 of 10M16X-Final at G37 of yeast tRNA-Phe is 0 on CPU and 0.21 on MPS.

**Why it matters.** Without a precision notice, two users running the same inspection on different machines can see a feature fire or not at a position, and attribute the difference to biology.

**Proposed handling.** Keep BF16 as the published default, record device and precision with every Atlas result (already done), and explain in the user guide that BF16 calls within a few percent of a threshold can change between devices. An FP32 mode would give cross-device reproducibility. Refusing MPS would not help: BF16 on CPU differs from the FP32 computation as much as BF16 on MPS does.

## D5. The secondary-structure map reports 0.5 for self-pairs

**Reproduction.** `tests/scientific/test_real_resources.py::test_secondary_structure_map_has_no_self_pair_probability` (real resources); release gate rows "secondary_structure self-pairs".

**Measured.** Every diagonal entry of `pair_probabilities` is exactly 0.5 for all four checkpoints. The released head zeroes the diagonal logit, and sigmoid(0) = 0.5. Candidate pairs are unaffected, because they come from the strict upper triangle.

**Why it matters.** The exported matrix is described as base-pair probabilities. A downstream user summing row probabilities, or plotting the map, sees a 0.5 probability that each nucleotide pairs with itself.

**Proposed fix.** Set the diagonal to 0 in the exported matrix (or document it as undefined) and say so in `prediction-workflows.md`.

**Resolved by [#63](https://github.com/mbzuai-pai/ISD-Studio/pull/63) (2026-12-09).** The diagonal of `pair_probabilities` is 0 in results and exports, a structural zero documented in `prediction-workflows.md`. Off-diagonal values and candidate pairs are unchanged. The reproduction and the gate rows pass.

## D7. SAE backbones are downloaded twice

**Reproduction.** Release gate rows "SAE backbone … vs model pin".

**Measured.** For all four checkpoints, the SAE backbone revision's `model.safetensors` is byte-identical to the model pin. Atlas setup downloads it again under a second revision: about 1.2 GB in total for the four.

**Why it matters.** This is not scientific, but it doubles the largest download in the offline installation path.

**Proposed fix.** Reuse a cached checkpoint whose SHA-256 matches the Hub's LFS object ID, for example with a hard link.

## D8. 160M-Beta heads declare BF16 inputs; Studio supplies FP32

**Reproduction.** Release gate rows "160M-Beta … follows the head card's BF16 input precision". On one unpadded record, the row asks whether Studio's output is closer to the upstream result with the backbone at BF16 or at FP32. A simulated Studio that runs these heads through upstream's BF16 path matches the BF16 reference exactly, so a fix flips the row. The rows "size of the BF16 input effect" characterise the difference on five records.

**Measured.** The head cards of the 160M-Beta ncRNA classification, secondary-structure and PUM2 heads set `input.precision: bfloat16`. The 10M, 100M and 33M heads set none, and every interface head sets `float32`. Studio, like the upstream `riboloop.heads` usage example, runs the backbone at FP32 for all heads. On the gate's fixtures, BF16 states change:
- class probabilities by up to 0.016;
- PUM2 probabilities by up to 0.019;
- base-pair probabilities by up to 0.020, enough to move 20 candidate pairs across the 0.5 threshold over five RNAs.

No top class changed.

**Why it matters.** If these heads were trained and evaluated on BF16 states, Studio's FP32 inputs are slightly out of distribution, and its outputs differ from the published evaluation by about 0.02 in probability. Near the structure threshold, that changes which pairs are reported. The effect is small for confident predictions.

**Proposed fix.** Run the backbone at the precision the head card declares, and record the precision in the result, as Atlas already does.

**Resolved by [#63](https://github.com/mbzuai-pai/ISD-Studio/pull/63) (2026-12-09).** The maintainer set this rule, confirmed by the checkpoints' author. It replaces the earlier disposition, "follow the card on every device":

- On an accelerator (CUDA or MPS), Studio runs the backbone at the precision the head card declares: BF16 for these three heads.
- On CPU, it runs them at FP32 by default.

Two measurements led to the CPU default:

- **CPU cost.** On the Apple M4 Max CPU, BF16 made these heads 1.8–9 times slower (wall time, 4 × 100 to 4 × 1,022 nt), the opposite of BF16's purpose of reducing computation. On MPS it costs nothing. This depends on the processor: on an Intel Xeon w7-2495X (16 threads), the backbone forward pass for 4 × 1,022 nt was 2.0–2.7 times faster at BF16 than at FP32 (160M-Beta: 2.21 s against 5.31 s; [benchmark](results/cuda/benchmark.md)). The CPU default stays FP32.
- **Device effect.** With one record per call, BF16 results differ between CPU and MPS by up to 0.020, and 18 of 162,618 pair calls cross 0.5. That is about as much as BF16 differs from FP32 (up to 0.02 and 20 pairs). At FP32, CPU and MPS agree to at most 4.3e-6.

Other changes:

- A head can run at float32 or at the precision its card declares, and a `precision` request field chooses between the two. A default BF16 that the device cannot compute falls back to float32, recorded as `precision_source: fallback`, with a warning. A requested precision is never replaced.
- On CUDA, measured on one GPU model (NVIDIA RTX 5000 Ada, [re-run](README.md#re-run-at-63s-head-c60eca7) at `c60eca7`):
  - the three heads' default BF16 outputs equal upstream BF16 on the same device exactly (max abs 0);
  - with one record per call, CPU and CUDA agree at FP32 to at most 2.8e-6;
  - at BF16 they differ by up to 0.0086 (ncRNA), 0.020 (structure; 23 of 162,618 pair calls cross the threshold) and 0.0083 (PUM2);
  - over 300 records, the per-record time at BF16 with one record per pass is 1.03 times that of FP32 in fours for PUM2, and 0.30 times for ncRNA.
- Every prediction result records `precision`, `precision_source` and `declared_precision`. Its `warnings` say when the precision used is not the card's, and how to request the card's.
- At BF16, each record runs in its own forward pass, so each output equals upstream BF16 for that record on the same device. Padding had moved BF16 outputs by up to 0.04. Batching only records of equal length, as first done here, was not enough: on Linux CPU and CUDA, equal-length records still moved each other's BF16 outputs by up to 0.009.
- The gate rows check this rule: BF16 on MPS, FP32 on CPU, and a requested BF16 on CPU equal to upstream BF16.

## D10. At BF16, a record's output depends on the records that share its forward pass

Found in the CUDA run on Linux at `9cb6e6c` ([#63](https://github.com/mbzuai-pai/ISD-Studio/pull/63)).

**Reproduction.** Release gate rows (ledger in [results/cuda/](results/cuda/results.md)):
- `160M-Beta rna_protein_binding requested bfloat16 on CPU equals upstream BF16 (cpu)`;
- `160M-Beta rna_protein_binding batch (cuda)`;
- `160M-Beta rna_protein_binding default precision … (cuda)`.

Part 2 of [analysis/diagnose_linux.py](analysis/diagnose_linux.py) (results in [results/cuda/diagnose_linux.json](results/cuda/diagnose_linux.json)) calls Studio's prediction worker directly. It compares one request holding the gate's five PUM2 records against one request per record.

**Measured.** #63 runs BF16 records together, up to four per forward pass, when they have equal length (`models_worker.batches`). Its stated premise is that "each output is what the record gives on its own". The PUM2 head accepts only 100-nt windows, so the gate's five records are all 100 nt: Studio runs four of them in one pass and the fifth alone. Compared with one record per request, the largest difference in probability per record is:

| Device and precision | NORAD-2601 | NORAD-2701 | r100a | r100b | r100c (alone) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Linux CPU (Xeon w7-2495X), BF16 | 0.00032 | 0.0050 | 0.0089 | 0.0056 | 0 |
| CUDA (RTX 5000 Ada), BF16 | 0.00015 | 0.0030 | 0.0086 | 0.0028 | 0 |
| Linux CPU, FP32 | 2.8e-8 | 3.9e-7 | 4.2e-7 | 3.6e-7 | 0 |
| CUDA, FP32 | 7.5e-9 | 5.4e-7 | 6.0e-8 | 7.7e-7 | 0 |

On the Apple M4 Max at the same commit, the same gate rows measured exactly 0 on CPU and MPS. With a single record, the CUDA row also matches upstream BF16 exactly (max abs 0). The effect is about the size of the BF16-against-FP32 effect for this head. On CUDA, Studio's default output is therefore closer to the FP32 reference (0.0028) than to the BF16 one (0.0086), and the D8 row fails. No top label changed.

**Why it matters.** The same sequence gets a different PUM2 probability depending on which other records are in the request. This happens on CUDA, where BF16 is Studio's default for this head, and on CPU when BF16 is requested. Every multi-record PUM2 request is affected, because all PUM2 inputs are 100 nt. Requests to the other BF16 heads are affected whenever they contain records of equal length. Results are not reproducible record by record. Batching was introduced precisely to keep each output equal to the record's own, and on Linux it does not.

**Proposed fix.** At reduced precision, run one record per forward pass, as the reference does. The cost should be small but was not measured: on CUDA, a 160M-Beta forward pass of 64–256 nt takes about 0.01 s at BF16 ([benchmark](results/cuda/benchmark.md)), against 3–4 s to start a job. The alternative is to batch only after showing that batched and single outputs agree on the platform.

**Disposition (2026-12-09).** Fix before #63 merges: at reduced precision, one record per forward pass, confirmed by a re-run of the gate on CUDA and Linux CPU, with the throughput cost of one record per pass at BF16 measured against batched FP32.

**Resolved by [#63](https://github.com/mbzuai-pai/ISD-Studio/pull/63), merged 2026-12-10; verified at its head `c60eca7` ([re-run](README.md#re-run-at-63s-head-c60eca7)).** Studio now runs one record per forward pass at BF16 and still batches four at FP32.
- **Batch dependence.** One request holding the five PUM2 records against one request per record: 0 difference at BF16, on Linux CPU and on CUDA. At FP32 the difference is at most 7.7e-7.
- **Gate rows.** The three D10 rows pass at 0. Studio's CUDA default for PUM2 now equals upstream BF16 exactly; it is 0.0105 from FP32.
- **Throughput** on CUDA, 160M-Beta, 300 records, process start and model load included ([results](results/cuda-rerun/throughput_single_pass.json)):
  - PUM2 (100 nt) takes 8.2 ms per record at BF16 with one record per pass, against 8.0 ms at FP32 in fours: 1.03 times.
  - ncRNA (64–512 nt) takes 9.6 ms against 32.1 ms (0.30 times), because FP32 batches pad each record to the longest in its batch.
  - End to end, 300 PUM2 records take 6.0 s at BF16 and 5.9 s at FP32.

## D12. Provider setup installs CPU-only PyTorch

Found while preparing the CUDA run.

**Reproduction.** `src/isd_studio/providers/riboloop.py` (provider setup) installs the runtime with `uv pip install --torch-backend cpu … torch==2.9.1`, on every operating system. This is unchanged on `main` and on #63.

**Measured.** With `--torch-backend cpu`, uv installs PyTorch from the CPU index, which on Linux and Windows has no CUDA support. The provider's PyTorch then cannot see an NVIDIA GPU, whatever device a request names. For the CUDA run, the provider environment was built by hand with the same pins (RiboLoop `bd1ad93d`, torch 2.9.1, transformers 4.57.6) and `--torch-backend cu128` (PyTorch 2.9.1+cu128). On Linux that build takes 5.4 GB.

**Why it matters.** Studio accepts `cuda` as a device, and the gate and benchmark support it. Every CUDA result in this report, however, used an environment that Studio's own setup does not create. A user with an NVIDIA GPU who follows the setup gets CPU only.

**Proposed fix.** Choose the PyTorch build at setup, for example with `--torch-backend auto`, which lets uv pick a CUDA build from the installed driver. Alternatively, offer a CUDA option in setup. Either way, record the PyTorch build (`torch.__version__`, CUDA version) in result provenance.

**Disposition (2026-12-09).** Fix for v1.0, as a separate change after #63 (its own issue and PR).

**Resolved by** [#75](https://github.com/mbzuai-pai/ISD-Studio/pull/75) (2026-12-10). Setup now chooses PyTorch's CUDA build (2.9.1+cu128) or CPU build from what `nvidia-smi` reports, and installs it from a committed lock with a hash for every file. It shows the build, the reason, the sizes and NVIDIA's licences first, and checks afterwards that PyTorch computes on the GPU.

It was verified at `ec04f1f` on an NVIDIA RTX 5000 Ada Generation (compute capability 8.9, driver 570.195.03) with an Intel Xeon w7-2495X, 16 CPUs and Linux. It used a new data folder, with nothing built by hand ([measurements, consent text and logs](results/cuda-setup/setup.md)):
- **Clean setup.** It chose the CUDA build by itself and showed 4.1 GB to download and 7.1 GB installed before fetching anything. It installed in 123 s. The installed environment measured 7.12 GB, and its check computed on the GPU (4.8e-7 from the CPU).
- **Release gate** on CPU and CUDA, with the environment setup made: exit 0, 643 checks, 610 passed, 0 failed, 33 characterisations, none not run, in 35.1 min. Every CUDA row has the status it had with the environment built by hand.
- **Switching builds** (54 s to the CPU build, 25 s back) with a service running:
    - Its `GET /devices` dropped `cuda`, and it refused a `cuda` job with HTTP 422, until the switch back.
    - While the CPU build was installed, the provider status showed `gpu_unused: true` and the switch command.
- **Without network.** Two CUDA wheelhouses were made by Studio's `--riboloop-wheelhouse`, one in the job and one on a login node; each is 46 files, 4.11 GB. Both installed and passed.
    - **How the network was withheld.** Each install ran in an unprivileged network namespace (`unshare -rn`) with only a loopback interface. An outbound probe failed with `ENETUNREACH`.
    - **What was recorded.** `strace` recorded no IP connection attempt, only three local connections to NVIDIA's MPS socket.
    - **Results.** The prediction was 5.1e-13 from the upstream calculation, and the GPU embedding 1.5e-6 from the CPU's. The install from the login-node wheelhouse took 73 s, with an empty uv cache.

Not tested: drivers older than branch 570, other GPUs, Linux on ARM and Windows.

## D9. On CUDA, FP32 structure and interface heads run with TF32

Found in the CUDA run on Linux at `9cb6e6c`.

**Reproduction.** Release gate rows (ledger in [results/cuda/](results/cuda/results.md)):
- `<model> secondary_structure single|batch (cuda)` and `<model> molecular_interface single|batch (cuda)`: 14 rows, covering every FP32 structure and interface head on the four checkpoints;
- `determinism · predict CPU vs cuda`, which uses the 10M-Alpha interface head.

Part 1 of [analysis/diagnose_linux.py](analysis/diagnose_linux.py) reruns these heads through Studio's worker on CUDA, with cuDNN's default settings and with `NVIDIA_TF32_OVERRIDE=0`.

**Measured.** In this build (PyTorch 2.9.1+cu128), `torch.backends.cudnn.allow_tf32` defaults to `True` and `torch.backends.cuda.matmul.allow_tf32` to `False`. The structure heads are pair ResNets (3×3 convolutions) and the interface heads are BiGRUs, so both run in cuDNN. At FP32 on CUDA they differ from CPU by:

| Head | Default (TF32 in cuDNN) vs CPU | `NVIDIA_TF32_OVERRIDE=0` vs CPU |
| --- | ---: | ---: |
| 10M-Alpha structure | 5.6e-4 | 4.3e-6 |
| 10M-Alpha interface | 2.3e-4 | 4.1e-6 |
| 33M-Beta structure | 7.1e-4 (1 candidate pair changes) | 4.0e-6 (none) |
| 33M-Beta interface | 3.3e-4 | 4.2e-6 |
| 160M-Beta structure (requested FP32) | 8.0e-4 (1 candidate pair changes) | 2.4e-6 (none) |
| 160M-Beta interface | 3.0e-4 | 1.2e-5 |

The gate's FP32 tolerance is 5e-5; on the Apple GPU the same rows measured at most 1.6e-5. The backbone and the MLP heads (classification, PUM2), like mutation scoring, are not affected:
- their FP32 CUDA rows are within 7.2e-6 of CPU;
- the SAE-site hidden states agree to a relative L2 of 2.2e-6.

**Why it matters.** A result Studio labels FP32 is computed on NVIDIA GPUs (Ampere and newer) with TF32 convolutions and recurrent matrix products, which keep 10 mantissa bits. The effect, about 1e-3 in probability, is a twentieth of the BF16 effect. It is still enough to move a structure call near the threshold, and to put CUDA results outside the FP32 agreement that CPU and MPS reach. The recorded precision, "float32", is not what ran in those layers.

**Proposed fix.** Disable TF32 in the provider worker when the precision is float32 (`torch.backends.cudnn.allow_tf32 = False`; the matrix-product flag is already off), so FP32 means FP32 on every device. The heads are small, so the cost should be small; it was not measured. The alternative is to keep TF32 for speed, record it in provenance, and give the gate a CUDA-specific tolerance.

**Disposition (2026-12-09).** Fix for v1.0 in #63: the provider workers switch TF32 off for cuDNN and for CUDA matrix products. The gate's FP32 tolerance is unchanged; the re-run on CUDA must pass it.

**Resolved by [#63](https://github.com/mbzuai-pai/ISD-Studio/pull/63), merged 2026-12-10; verified at its head `c60eca7` ([re-run](README.md#re-run-at-63s-head-c60eca7)).** The checks ran with no TF32 override in the environment, so the flags Studio sets were what was tested.
- **Studio's worker.** On CUDA, the FP32 structure and interface heads are within 2.4e-6 to 1.2e-5 of CPU, the same values as with `NVIDIA_TF32_OVERRIDE=0`. All 15 D9 rows pass, including `determinism · predict CPU vs cuda` (5.6e-6).
- **The gate's reference had the same issue.** For the 160M-Beta structure head, whose card declares BF16, the reference runs on CUDA, and it still used cuDNN's TF32. The first re-run therefore failed `160M-Beta secondary_structure single (cuda)` and `batch (cuda)`, by 6.2e-4 and 7.3e-4, against a Studio that had stopped using TF32.
- **Reference fixed.** The reference, and `analysis/precision_devices.py`, now switch TF32 off as well (#68). Those rows then pass at 0, and the 160M-Beta structure head at FP32 agrees between CUDA and CPU to 2.8e-6, with no pair call changed (9.3e-4 and one call before).

## D11. The gate's helper tolerance is below FP32 rounding for large activations

Found in the CUDA run on Linux at `9cb6e6c`. This is a property of the release gate, not of Studio.

**Reproduction.** Release gate rows `RiboLoop-SAE-160M16X-T2…T5 published example … (cpu)` (10 rows) and `(cuda)` (11 rows), plus `RiboLoop-SAE-100M16X-Final published example g5793 (cuda)`.

**Measured.** On Linux, Studio's activation track and the released helper's track are not bitwise identical. They differ by 1.1e-5 to 1.5e-4 in absolute terms, which is at most 1.3e-6 of the peak for every SAE on both devices. That is the size of FP32 rounding: between 64 and 512, one unit in the last place is 7.6e-6 to 3.1e-5. The gate's helper tolerance is 1e-5 absolute (`ATLAS_TOLERANCE`), so it fails where activations are large enough for rounding to exceed 1e-5: the failing rows have peaks from 11.6 to 269. In every failing row:
- the evidence position equals the published position;
- Studio's peak is within 0.86% of the published value (the tolerance is 3%).

On the Apple M4 Max, both tracks were bitwise identical on CPU and MPS (gap 0), so the tolerance was never exercised there. The cause: Studio encodes the SAE input in chunks of 128 positions (`atlas/worker.py`), while the helper encodes the whole sequence in one product. On Linux, the CPU and CUDA matrix-product kernels then sum in a different order; every failing example has its peak beyond position 128.

**Why it matters.** These 22 failures say nothing about Studio's wiring, but as written the gate cannot pass on Linux.

**Proposed fix.** Replace the absolute number with the rounding bound of the computation itself, and show that the rule still rejects real errors.

**Resolved by [#68](https://github.com/mbzuai-pai/ISD-Studio/pull/68) (2026-12-09).** The gate now compares Studio's SAE activations with the released helper's by the FP32 rounding bound of the helper's encode. This applies to the 22 published-example rows per device and to the Atlas area's `activations` rows. Attention and stage RMS keep 1e-5 absolute.

- **Derivation.** The helper computes `(x − b_dec) @ W_enc + b_enc` in FP32, keeps the top k per position and applies ReLU. `x − b_dec` is elementwise and identical in every evaluation. Each pre-activation is a sum of n + 1 terms (n is the SAE input width, 640 to 2,048). In any order, its computed value lies within γ(n+1)·(|x − b_dec|·|W_enc| + |b_enc|) of the exact value, where γ(m) = m·u/(1 − m·u) and u = 2⁻²⁴ (Higham 2002, §3.1). Two evaluations therefore differ by at most twice that, and ReLU does not increase a difference.
- **Rule.** The reference (`rounding_terms` in `check_scientific_reference.py`) computes the bound at every position of the track. A row fails if any position exceeds it. The one exception is where TopK keeps the feature in one evaluation and drops it in the other, and the reference finds the feature within that bound of the selection boundary. The bound is derived from the arithmetic; no observed gap was used to set it.
- **Size.** For the 160M16X-T5 examples, the bound at the peak is 0.067–0.074, 2.5e-4 to 3.7e-4 of the peak. The largest Linux gap, 1.5e-4, uses about 0.2% of its bound.
- **Rejects real errors.** For the first published example of each SAE on each device, a control row checks that three wrong answers fail the rule. On the Apple M4 Max all 22 control rows pass, CPU and MPS ([ledger](results/helper-rule-mac/results.md)):
  - the track of the most active other feature at the peak: up to 15,000 times its bound, and at least 2,500 times;
  - Studio's track moved by one position: 540 to 7,200 times its bound;
  - the helper with the backbone at FP32 instead of the released BF16: 2.0 to 31 times its bound, at 1 to 5 positions.

  The precision control has the narrowest margin, because the bound is a worst case: in the synthetic test, a different summation order uses about 5e-4 of it. The Atlas rows also check the backbone precision Studio reports, so a precision error is caught there independently. `tests/scientific/test_helper_rule.py` repeats these checks on synthetic data in CI. It passes the 128-row chunked product, a reversed summation order and the exactly rounded value, and rejects another feature, a shifted track and hidden states 1% away.
- **Mac re-run.** On the Mac data directory, the Atlas and evidence areas ran on CPU and MPS: 330 checks, all passed. Against the earlier Mac ledgers, the 283 rows they share keep their status and their measured gaps (all 0). The exception is the 11 "selected fit marked" rows, which moved from known (D4) to pass with #65. The 22 control rows are new.
- **Linux** (re-run at #63's head `c60eca7`). With the rule, all 44 published-example rows pass on CPU and all 44 on CUDA.
  - The largest Studio-against-helper gap uses 0.085% of its bound on CPU and 0.25% on CUDA.
  - The 22 control rows pass; the FP32-backbone control is rejected at 2 to 30 times its bound.
  - The Atlas `activations` rows pass on CUDA (24 of 24). On CPU, one row failed once, which is [D13](#d13-mkls-first-parallel-vector-math-call-in-a-process-can-lose-accuracy).

## D13. MKL's first parallel vector-math call in a process can lose accuracy

Found as an intermittent Linux CPU difference in the re-run at `c60eca7`, identified and fixed on 2026-12-10. **Resolved by** [#83](https://github.com/mbzuai-pai/ISD-Studio/pull/83).

**What happens.** On x86-64 builds of PyTorch that use Intel MKL, element-wise `sin`, `cos`, `tan`, `exp`, `log`, `log10`, `sqrt`, `tanh`, `erf`, `erfc`, `erfinv`, `acos`, `asin`, `atan` and `trunc` of float32 or float64 tensors do not use PyTorch's own kernels. These builds are PyTorch's Linux and Windows wheels. The fault was seen on Linux; on Windows it was tested only on GitHub's hosted runners at 2 and 4 threads, where nothing deviated.
- **The call.** Each thread calls MKL's vector-math library (VML) for its share of the tensor and asks for high accuracy, `VML_HA`. PyTorch splits the work in grains of 2,048 elements: a tensor of up to 2,048 elements is not split, and a larger one goes to at most one thread per 2,048 elements, so a share can be smaller than 2,048 (PyTorch v2.9.1, `aten/src/ATen/cpu/vml.h` lines 22–23 and 100–157; `aten/src/ATen/native/cpu/UnaryOpsKernel.cpp` lines 722–757 and 836–838).
- **The fault.** When such a call is the process's first use of MKL and runs on several threads, one thread's share sometimes comes back at low accuracy: in 11 of the 13 shares compared, bit for bit what MKL's low-accuracy mode, `VML_EP`, returns, which gets about half of the mantissa bits right.
- **How large.** In float32, errors in that share reach 1.5e-4; normally they stay at or below 2.4e-7. Later calls in the same process are correct.

**Where it entered Studio.** The RiboLoop Beta checkpoints build their rotary-embedding tables at the start of every forward pass, with `cos` and `sin` of float32 angles (RiboLoop `bd1ad93d`, `riboloop/modeling_fixed_sandwich.py`, `rope_tables`).
- **First call.** That happens before any matrix product, so on CPU these were the process's first MKL calls.
- **Every job exposed.** Every Studio worker and every gate reference process is a new process, so every CPU job on a Beta model was exposed once.
- **Which side.** The fault can hit Studio's side, the helper's side or both, because they run in separate processes.
- **Amplified.** The deep loop, BF16 and TopK then amplify the wrong share of the table.

The gate rows it failed before #83:

| Run | Row (CPU) | Measured | Normally |
| --- | --- | --- | --- |
| Re-run 3 at `c60eca7` | 160M-Beta K=T5 nucleotide rows | 9.5e-4 (limit 2e-4) | 2.3e-5 |
| | 160M-Beta K=T5 pooling consistency | 1.5e-5 (limit 1e-5) | 7.6e-6 |
| | 33M16X-T5 activations, 1,022 nt | 0.19, 18 times the FP32 bound | 0 |
| | 33M16X-T5 attention, 1,022 nt | 1.4e-3 (limit 1e-5) | 0 |
| | 33M16X-T5 stage RMS, 1,022 nt | 0.091 (limit 1e-5) | 0 |
| Final run at `c9f12a2` (stopped) | 160M16X-Coda published example g7351 | Studio against helper 0.29, 9.9 times the bound at 20 positions | 9.5e-7 |

Three further rows moved within their limits in re-run 3: the 160M-Beta K=T5 sequence mean, and two Lead 1 characterisations of 160M16X-T3 at CPU BF16.

**How often.** Fresh processes, Intel Xeon w7-2495X, 16 threads, no guard:

| What ran | First calls deviating |
| --- | --- |
| Studio's Atlas worker, started as Studio starts it, 33M16X-T5 at 1,022 nt | 6 of 600 |
| The gate's reference process, run as the gate runs it, same row | 7 of 200 |
| The same Atlas paths, first against second forward in one process | 1 and 1 of 100 first forwards; 0 of 200 second forwards |
| `sin` of the 19,264 rotary angles first, then `cos` | 5 of 600 |
| `cos` first, then `sin` | 1 of 600 |
| Any later call in those 1,200 processes (7 each) | 0 of 8,400 |

**What the wrong share is.** Each deviation is one thread's contiguous share: 19,264 values go to 10 threads, nine shares of 1,927 and a last share of 1,921. Shares of the main thread and of worker threads were both hit, and two processes that hit the same share gave bit-identical values. We installed the standalone `mkl==2024.2.0` wheel, the build PyTorch bundles (20240605), and called `vmsSin`/`vmsCos` on the input slice of each of 13 deviating shares. The mode constants come from `mkl_vml_defines.h` ([comparison](results/d13/mkl-modes.json)). For each mode, how many values of the share equal standalone MKL's output:

| MKL mode | 11 shares: deviating values | 11 shares: normal values | 2 shares, PyTorch's scalar kernels forced: deviating values | Same 2: normal values |
| --- | --- | --- | --- | --- |
| `VML_EP` | all, bit for bit | none in 9; 32 and 1 in two\* | 1,829 and 1,817 of 1,927 | none |
| `VML_HA`, what PyTorch requests | none in 9; 32 and 1 in two\* | all, bit for bit | none | 1,826 and 1,822 of 1,927 |
| `VML_LA` | none in 9; 32 and 1 in two\* | 1,292 to 1,732 per share | none | 1,436 and 1,441 |

\* In those two shares (32 of 1,927 values and 1 of 1,921), the deviating and normal results are the same value, so every mode that gives one gives the other.

So 11 of the 13 deviating shares are `VML_EP`'s output bit for bit. The other two come from the control run with PyTorch's scalar kernels forced (`ATEN_CPU_CAPABILITY=default`, below). There even the normal values differ from standalone MKL's `VML_HA` output in about 5% of elements, so that run's MKL results do not match the standalone library exactly, for a reason not established; `VML_EP` still matches about 95% of the deviating values, and `VML_HA` none.

The deviating values match none of PyTorch's own kernels (default, AVX2 or AVX-512), NumPy, or float64 rounded to float32.

**Controls.** Fresh processes, `sin` first, 16 threads unless stated:

| Before the measured call | Deviating |
| --- | --- |
| Nothing | 5 of 600 |
| One thread for everything | 0 of 600 |
| An exact parallel add over 4M values, which never enters MKL | 5 of 600 |
| A parallel `sin` over 4M values | 0 of 600, and 0 of 1,200 |
| A float32 2,048 × 2,048 matrix product (MKL BLAS) | 0 of 600 |
| One single-threaded `sin` of 1,000 values (the guard) | 0 of 1,200 |

Each kind of first MKL call tested protected: a single-threaded `sin`, a parallel `sin` and an MKL matrix product. An exact add, which never enters MKL, did not. Forcing PyTorch's scalar kernels (`ATEN_CPU_CAPABILITY=default`) did not avoid it, 2 of 600, as expected because `vml.h` sends these functions to MKL whatever the capability. With AVX2 forced, 0 of 600 deviated, which at these rates does not show that it avoids it.

**Machines and stack.**
- **Where it was seen.** Ubuntu 24.04.5, glibc 2.39, kernel 6.12.115. Intel Xeon w7-2495X (stepping 8, microcode 0x2b000620, AMX and AVX-512 BF16). PyTorch 2.9.1+cu128 with GNU OpenMP, MKL 2024.2 and oneDNN 3.7.1. It happened on two machines of that type, at 16 threads: ten repeats of four Beta gate rows on each machine, at `c9f12a2`, gave one deviating repeat on each ([counts](results/d13/counts.json)).
- **The Mac.** Apple M4 Max, whose PyTorch has no MKL: 0 of 200.
- **GitHub-hosted runners.** Linux and Windows, 2 or 4 threads; AMD EPYC 9V74 and 7763, Intel Xeon 6975P-C and Platinum 8573C; MKL 2024.2 on Linux and 2025.3 on Windows: 0 of 7,200. With so few threads, that does not show the fault is absent there.

**Fix ([#83](https://github.com/mbzuai-pai/ISD-Studio/pull/83)).**
- **The guard.** Right after importing PyTorch, before any model code, every process that computes with a model makes one single-threaded MKL call: `torch.sin` of 1,000 float32 values, under one share (`src/isd_studio/providers/mkl_first_call.py`).
- **Where it runs.** Studio's workers, the gate's reference processes and the other reference scripts all make it. The analysis scripts that compute with a model make it too, or say why they need not.
- **What stays the same.** No tolerance or gate row changed.

**Verified.**
- **Studio's worker.** The Atlas worker, started as Studio starts it, alternated with an unguarded arm in one job on one node:
  - guarded at `a983ce4`, whose four worker files are byte-identical to the merged #83: 0 of 1,200 deviated;
  - unguarded at `c9f12a2`: 6 of 600.
- **The gate's reference process.** Guarded at `dd59208` (#83's reviewed head): 0 of 400. Unguarded: 7 of 200.
- **Final validation at `9e1ba56`** (1.0.0-rc.1, #83 merged): no check failed on either machine; 610 passed and 33 record a measurement without a pass mark. On Linux CPU, the seven rows that had moved passed with their usual values:
  - 160M-Beta K=T5 nucleotide rows, 2.29e-5; sequence mean and pooling consistency, 7.63e-6 each;
  - 33M16X-T5 at 1,022 nt: activations, attention and stage RMS, each 0;
  - 160M16X-Coda published example g7351, Studio against helper 9.5e-7.

  The two Lead 1 characterisations of 160M16X-T3 at CPU BF16 also returned to their usual values (published-threshold calls flipped 9 of 460 and 12 of 462).

  | Machine | Devices | Checks | Passed | Characterisations | Failed |
  | --- | --- | ---: | ---: | ---: | ---: |
  | Apple M4 Max | CPU and Apple GPU | 643 | 610 | 33 | 0 |
  | Linux, RTX 5000 Ada | CPU and CUDA | 643 | 610 | 33 | 0 |

**Not known.**
- **Other machines.** Whether other CPUs and MKL versions show it at 10 or more threads. On our node type it still happened at 4 threads, but rarely: 1 of 1,200 processes (one share of 4,816 values, the same error size). At that rate the runners' 2,400 processes at 4 threads would show about 2, so their 0 is inconclusive. At 2 threads, 0 of 1,200 processes deviated.
- **MKL alone.** With the standalone MKL and Python threads, each thread making the first `vmsSin` call on its own share, it was not reproduced: 0 of 2,400 processes at 10 and 16 threads. A version with OpenMP threads, closer to how PyTorch calls MKL (`analysis/d13/d13_vml_omp.c`), was written but not run before this report. So a reproduction without PyTorch is not established.
- **Other operations.** Whether `exp`, `log`, `tanh`, `erf` and the other VML-backed operations deviate in the same way as a process's first parallel call was not measured. The guard's `sin` call runs before any of them, but whether it protects them was not measured.
- **Alpha models and heads.** Whether their first MKL call is a matrix product, which protects, or a vector-math call was not measured. No Alpha or head row moved in any gate run, and the guard runs before either.
- **Outside Studio.** Code outside Studio that runs RiboLoop's Beta models in its own PyTorch process, on a machine where PyTorch uses MKL, can still see it. One small single-threaded `sin` call first avoids it. The [user guide](../../user/checks.md) says so.

**Upstream.** Draft reports for PyTorch and for Intel oneMKL, with a minimal script, are in [upstream/](upstream/). They have not been posted; that is the owner's decision.

**Disposition (2026-12-10).** Fixed in Studio by [#83](https://github.com/mbzuai-pai/ISD-Studio/pull/83), and verified in Studio's workers, in the gate's reference and in the final validation run at 1.0.0-rc.1. Reporting it upstream is the owner's decision.
