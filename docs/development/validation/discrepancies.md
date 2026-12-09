# Discrepancies found in the v1.0 scientific validation

Each entry gives:
- its reproduction;
- the size of the effect measured on 2026-12-09 (one machine, an Apple M4 Max);
- why it matters scientifically, and whether the validator considers it a release blocker;
- a proposed fix;
- the maintainer's disposition, recorded on 2026-12-09.

Studio's scientific behaviour was not changed by this validation. Each defect has a strict expected-failure reproduction (`xfail(strict=True, raises=AssertionError)` in `tests/scientific/`, or a `known (Dn)` row of the release gate). A fix turns the reproduction into a failure until its marker is removed. Tests under `tests/scientific/` that need no real resources run in CI. The ones in `test_real_resources.py`, and the release gate, need the real models. D1 is a characterised precision effect, not a defect, so it has no expected failure.

| ID | Discrepancy | Severity | Release blocker (validator's view) | Maintainer disposition |
| --- | --- | --- | --- | --- |
| [D3](#d3-the-similarity-split-is-not-a-homology-control) | The similarity-aware split links unrelated RNAs of 150 nt or more and misses close relatives of tRNA length | High | Yes, for the similarity-aware split claim | Fix for v1.0, release blocker. The similarity split must group by sequence identity under alignment, with a guard when one component holds most records; the k-mer set method is removed or renamed for what it is. |
| [D2](#d2-comparison-intervals-labelled-95-under-cover-at-small-held-out-sizes) | Comparison intervals labelled 95% under-cover in simulation at small held-out sizes; resampling ignores the split's grouping | High | Yes, for the "95%" label | Fix for v1.0, release blocker for the label. The resampling unit follows the split's unit, and the interval is not labelled 95% where it does not cover. |
| [D6](#d6-regression-probe-selection-can-keep-a-head-worse-than-the-training-mean) | Regression probes selected by validation Spearman can keep an epoch that is worse than the training mean on validation and test | Medium | No, if the default changes or a warning is shown before release | Fix for v1.0. Regression probes select the epoch by validation loss, and a result worse than its baseline is flagged. |
| [D4](#d4-atlas-evidence-does-not-mark-the-selected-fit) | Atlas evidence shows four non-selected candidate features per concept with their test AUPRC and no rank | Medium | No; small fix recommended before release | Fix for v1.0 as a labelling change on the Atlas evidence (candidate fits shown as candidates, ordered, with the ordering stated). |
| [D8](#d8-160m-beta-heads-declare-bf16-inputs-studio-supplies-fp32) | Three 160M-Beta head cards declare BF16 input states; Studio supplies FP32 states | Low–Medium | No | Fix for v1.0: Studio follows the precision the head card declares. Superseded on 2026-12-09: the card's precision on accelerators, FP32 on CPU ([D8](#d8-160m-beta-heads-declare-bf16-inputs-studio-supplies-fp32)). |
| [D1](#d1-atlas-results-at-bf16-depend-on-the-device) | Atlas results at the released BF16 precision differ between CPU and Apple GPU (a precision effect, not a defect) | Medium | No, with labelling | Accept for v1.0 with labelling: precision and device recorded in provenance and explained in the user guide. |
| [D5](#d5-the-secondary-structure-map-reports-05-for-self-pairs) | The secondary-structure probability map reports 0.5 for self-pairs | Low | No | Fix for v1.0 (self-pairs carry no probability). |
| [D7](#d7-sae-backbones-are-downloaded-twice) | SAE backbones are downloaded a second time, although their weights are byte-identical to the model pins | Low (storage) | No | Fix if time allows in v1.0, otherwise v1.1; not a blocker. |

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

- **CPU cost.** On the Apple M4 Max CPU, BF16 made these heads 1.8–9 times slower (wall time, 4 × 100 to 4 × 1,022 nt), the opposite of BF16's purpose of reducing computation. On MPS it costs nothing. This depends on the processor: a later run on an Intel Xeon w7-2495X found the backbone 2.0–2.7 times faster at BF16 than at FP32 on CPU. The CPU default stays FP32.
- **Device effect.** With one record per call, BF16 results differ between CPU and MPS by up to 0.020, and 18 of 162,618 pair calls cross 0.5. That is about as much as BF16 differs from FP32 (up to 0.02 and 20 pairs). At FP32, CPU and MPS agree to at most 4.3e-6.

Other changes:

- A head can run at float32 or at the precision its card declares, and a `precision` request field chooses between the two. A default BF16 that the device cannot compute falls back to float32, recorded as `precision_source: fallback`, with a warning. A requested precision is never replaced.
- The BF16 default on CUDA has not been run on any CUDA device; only CPU and MPS were measured.
- Every prediction result records `precision`, `precision_source` and `declared_precision`. Its `warnings` say when the precision used is not the card's, and how to request the card's.
- At BF16, each record runs in its own forward pass, so each output equals upstream BF16 for that record on the same device. Padding had moved BF16 outputs by up to 0.04. Batching only records of equal length, as first done here, was not enough: on Linux CPU and CUDA, equal-length records still moved each other's BF16 outputs by up to 0.009.
- The gate rows check this rule: BF16 on MPS, FP32 on CPU, and a requested BF16 on CPU equal to upstream BF16.
