# Discrepancies found in the v1.0 scientific validation

Each entry names its reproduction, the size of the effect as measured on 2026-12-09, why it matters scientifically, whether the validator considers it a release blocker, and a proposed fix. Studio's scientific behaviour was not changed by this validation. Every reproduction is an expected-failure test (`xfail(strict=True)`), so a fix makes that test fail until the marker is removed. Tests under `tests/scientific/` without real resources run in CI. The ones in `test_real_resources.py` and the `known (Dn)` rows of the release gate need the real models.

The maintainer disposition column is for the owner.

| ID | Discrepancy | Severity | Release blocker (validator's view) | Maintainer disposition |
| --- | --- | --- | --- | --- |
| [D3](#d3-the-similarity-split-does-not-measure-homology) | The similarity-aware split links unrelated RNAs of 150 nt or more and misses close relatives of tRNA length | High | Yes, for the similarity-aware split claim | |
| [D2](#d2-comparison-intervals-labelled-95-under-cover-at-small-held-out-sizes) | Comparison intervals labelled 95% cover the truth 31–82% of the time with 5 held-out units; resampling ignores the split's grouping | High | Yes, for the "95%" label below 30 units | |
| [D6](#d6-regression-probes-can-select-an-untrained-epoch) | Regression probes selected by validation Spearman can keep an almost untrained epoch that is worse than the training mean | Medium | No, if the default changes or a warning is shown before release | |
| [D4](#d4-atlas-evidence-does-not-mark-the-selected-fit) | Atlas evidence shows four non-selected candidate features per concept with their test AUPRC and no rank | Medium | No; small fix recommended before release | |
| [D1](#d1-atlas-results-at-bf16-depend-on-the-device) | Atlas results at the released BF16 precision differ between CPU and Apple GPU | Medium | No, with the recommended labelling | |
| [D8](#d8-160m-beta-heads-declare-bf16-inputs-studio-supplies-fp32) | Three 160M-Beta head cards declare BF16 input states; Studio supplies FP32 states | Low–Medium | No; needs a decision with the RiboLoop authors | |
| [D5](#d5-the-secondary-structure-map-reports-05-for-self-pairs) | The secondary-structure probability map reports 0.5 for self-pairs | Low | No | |
| [D7](#d7-sae-backbones-are-downloaded-twice) | SAE backbones are downloaded a second time, although their weights are byte-identical to the model pins | Low (storage) | No | |

## D3. The similarity split does not measure homology

**Reproduction.** `tests/scientific/test_split_leakage.py::test_default_similarity_rule_does_not_link_unrelated_long_rnas` and `::test_default_similarity_rule_links_close_relatives_of_trna_length` (CI). Rule under test: `isd_studio/bench.py::_similarity_groups` with the defaults k = 3 and Jaccard ≥ 0.8.

**Measured.** Share of sequence pairs linked by the default rule (200 random pairs per cell):

| Length (nt) | Unrelated random RNAs | 95% identity | 90% identity | 80% identity |
| ---: | ---: | ---: | ---: | ---: |
| 40 | 0.00 | 0.58 | 0.15 | 0.01 |
| 76 | 0.00 | 0.85 | 0.41 | 0.04 |
| 150 | 0.69 | 1.00 | 1.00 | 0.95 |
| ≥ 300 | 1.00 | 1.00 | 1.00 | 1.00 |

A sequence of length L has at most 64 distinct 3-mers. Beyond about 150 nt nearly all are present, so the Jaccard index of any two RNAs tends to 1. On the 26 natural test RNAs published with the 160M-Beta ncRNA head (13 Rfam classes, 67–477 nt), the default rule merges 17 RNAs from 10 different classes into one component. The split then follows length rather than relatedness. Longer k does not rescue a Jaccard threshold of 0.8: at k = 5 or 7, only 0–34% of 95%-identity pairs are linked.

**Why it matters.** The similarity split is Studio's protection against homology leakage, the main way held-out RNA metrics become optimistic. For short RNAs it lets close relatives sit in train and test. For long RNAs it collapses the data into one component, which can make a split impossible or assign most records to one partition for reasons unrelated to homology. Reports then attribute the result to a "similarity-aware" protocol.

**Proposed fix.** Link records by pairwise alignment identity (for example a banded global alignment with identity ≥ 80% over the shorter sequence, the convention of CD-HIT-EST and RNA benchmark papers), optionally through an external clusterer (MMseqs2 or CD-HIT-EST). Report the number and size of components, and refuse or warn when the largest component holds more than half of the records. Until then, document the rule as a 3-mer composition filter and limit its use to short sequences.

## D2. Comparison intervals labelled 95% under-cover at small held-out sizes

**Reproduction.** `tests/scientific/test_metrics_and_bootstrap.py::test_report_interval_has_nominal_coverage_at_five_units` and `::test_comparison_resamples_the_split_unit_by_default` (CI). Simulation: `docs/development/validation/analysis/bootstrap_methods.py` (2,000 test sets per size, 1,000 resamples each). It reproduces `examples/bench/bootstrap_coverage.py` exactly (0.806/0.323, 0.867/0.516, 0.918/0.888, 0.944/0.945). The release gate's two comparisons had 9 and 2 units.

**Measured.** Coverage of nominal 95% intervals for the paired difference, and how often a true null is rejected at the 5% level:

| Units | RMSE: percentile (Studio) | RMSE: delta-method t | RMSE: bootstrap-t | RMSE null rejected: percentile / delta-t / exact sign-flip | Accuracy: percentile (Studio) | Accuracy: Newcombe | Accuracy: Bonett–Price |
| ---: | ---: | ---: | ---: | --- | ---: | ---: | ---: |
| 5 | 0.818 | 0.924 | 0.918 | 0.198 / 0.082 / 0.000 | 0.311 | 1.000 | 1.000 |
| 10 | 0.880 | 0.924 | 0.926 | 0.110 / 0.066 / 0.043 | 0.541 | 1.000 | 1.000 |
| 30 | 0.924 | 0.945 | 0.940 | 0.077 / 0.058 / 0.045 | 0.877 | 0.990 | 0.991 |
| 100 | 0.937 | 0.944 | 0.945 | 0.060 / 0.059 / 0.052 | 0.958 | 0.968 | 0.968 |

BCa intervals do no better than percentile ones (0.813 and 0.311 at 5 units). Bootstrap-t reaches 0.92 at 5 units but its intervals are three times wider (3.26 vs 1.02). For accuracy, the percentile interval at 5 units usually collapses to [0, 0] whenever both heads agree on every record, hence 31% coverage of a true difference of 0.05. With families in the held-out set (4 records per family, intra-class correlation 0.5), record-level resampling covers 80–83% at 20–120 records and does not improve with more records. Group resampling covers 83%, 88% and 92% with 5, 10 and 30 groups.

**Why it matters.** Studio exports these intervals as 95% confidence statements in `report.md`, `figure.svg` and `metrics.json`. Below 30 units the report now says "indicative only", but the label, the figure and the JSON `confidence: 0.95` still claim nominal coverage. With RMSE at 5 units, the percentile test would declare a difference between two equally good heads one time in five. Resampling records after a group or similarity split ignores the clustering the split was designed to respect.

**Proposed fix.**
- Accuracy difference: report the exact McNemar test on discordant pairs and a Newcombe (method 10) or Bonett–Price interval. Both are conservative at small n and near nominal at 100.
- RMSE difference: report a delta-method t interval on per-record influence values (0.92 at 5 units, 0.945 at 30, same width scale as now), plus an exact paired sign-flip test on squared-error differences. The sign-flip test cannot reach p < 0.05 two-sided with 5 or fewer non-tied records, and should say so.
- Default the bootstrap unit to the split's unit (`group` for group splits; similarity components once they are exposed as units), and record the unit used.
- Below about 10 units, omit interval endpoints from the figure and state the exact test result instead.

## D6. Regression probes can select an untrained epoch

**Reproduction.** `tests/scientific/test_real_resources.py::test_regression_probe_beats_the_training_mean_on_the_train_example` (real resources). Release gate rows "GC panel regression, random split seed 1/3". Analysis: `docs/development/validation/analysis/probe_selection.py`. It runs Studio's `probe_worker.fit` and a re-implementation that differs only in the selection rule; the re-implementation reproduced Studio's selected epoch and predictions exactly in all 36 configurations.

**Measured.** Train example panel (60 synthetic RNAs, 40/10/10), 10M-Alpha K = 12, linear probe, 50 epochs, learning rate 0.01:

| Split | Selected by validation Spearman (Studio) | Selected by validation MSE | Last epoch | Training mean | Ridge (closed form) |
| --- | --- | --- | --- | ---: | ---: |
| Predefined (Train example) | epoch 16, RMSE 0.141 | epoch 29, 0.149 | 0.112 | 0.311 | 0.027 |
| Random, seed 1 | **epoch 1, RMSE 0.329**, calibration slope 2.26 | epoch 30, 0.054 | 0.061 | 0.250 | 0.018 |
| Random, seed 2 | epoch 10, 0.156 | epoch 11, 0.082 | 0.073 | 0.258 | 0.018 |
| Random, seed 3 | **epoch 1, RMSE 0.520**, slope 2.85 | epoch 37, 0.072 | 0.087 | 0.265 | 0.021 |
| Random, seed 4 | epoch 44, 0.069 | epoch 44, 0.069 | 0.077 | 0.214 | 0.025 |
| Random, seed 5 | epoch 39, 0.072 | epoch 50, 0.074 | 0.074 | 0.176 | 0.026 |

At epoch 1 the probe is an almost random projection. Because GC content dominates the embedding's variance, such a projection already ranks the 9–10 validation records with Spearman 0.95–0.98. No later epoch strictly exceeds that value, and the tie-break on validation loss applies only to equal Spearman values, so the first epoch is kept. The same happened with 240 records (random seed 3: epoch 1, RMSE 0.512) and not with 960. The MLP probe showed it once at 60 records (seed 4: epoch 1, RMSE 0.661). This is the selection criterion interacting with a small validation set, not a code defect. Studio's scaling and reuse are correct (later epochs have calibration slope near 1), and the embeddings carry the signal (ridge RMSE 0.009–0.027).

**Why it matters.** Studio's comparison reports use RMSE as the primary regression metric, while the head was chosen by a scale-free criterion. A user can receive a saved, reusable head whose predictions are systematically miscalibrated and worse than predicting the training mean, with nothing flagging it.

**Proposed fix.** Select regression epochs by validation MSE by default; keep Spearman selection as an option labelled as the RiboLoop-Bench rule for rank-based benchmarks. In either mode, warn in the result and report when the selected head is worse than the training-mean baseline on validation, and report the calibration slope.

## D4. Atlas evidence does not mark the selected fit

**Reproduction.** `tests/scientific/test_atlas_conventions.py::test_evidence_distinguishes_the_selected_fit_from_other_candidates` (CI). Release gate rows "selected fit marked" (11 SAEs).

**Measured.** Each published concept report lists 5 candidate features. Rank 1 is the aligned feature chosen by the Atlas protocol (top 20 by training AUPRC, best on validation AUPRC, test read once); the index's fit equals rank 1 for all 792 concept–dictionary pairs, within the index's 4-decimal rounding. `isd_studio/atlas/library.py::associations` returns all five as evidence rows with `metric: test_auprc`, but without `rank`, a selected flag or the validation AUPRC. For example, the 10M16X-Final tRNA-anticodon concept selects feature 6608 (test AUPRC 0.943), while the non-selected candidate 9202 shows test AUPRC 1.0.

**Why it matters.** A user who compares features by the displayed test AUPRC is selecting on the test set, and may report a candidate that the published protocol rejected on validation. The numbers are copied correctly (0 mismatches against the reports); the problem is the missing context.

**Proposed fix.** Carry `rank` and `selected = (rank == 1)` from the report, and show the training and validation AUPRC alongside test. Label non-selected candidates as such in the evidence viewer and exports.

## D1. Atlas results at BF16 depend on the device

**Reproduction.** `tests/scientific/test_real_resources.py::test_atlas_feature_track_agrees_between_cpu_and_accelerator` (real resources, Apple GPU). Release gate row `determinism · atlas CPU vs MPS` and area `lead 1`. Studio's own MPS path is correct: on MPS it equals the released helper on MPS (gate rows `atlas … (mps)`).

**Measured.** See [lead 1 in the report](README.md#lead-1-atlas-on-apple-gpu). At FP32, MPS and CPU agree to a relative L2 of 3e-6 in the SAE-site activations, and no published-threshold call changes. At the released BF16 precision, 0.9–2.8% of the published-threshold calls of the 72 selected concept features change between CPU and MPS, over six dictionaries and four inputs. The mean TopK overlap per nucleotide is 0.96–0.98. BF16 versus FP32 on the CPU alone changes 0.6–3.6% of calls. Feature 6608 of 10M16X-Final at G37 of yeast tRNA-Phe is 0 on CPU and 0.21 on MPS.

**Why it matters.** Without a precision notice, two users running the same inspection on different machines can see a feature fire or not at a position, and attribute the difference to biology.

**Proposed fix.** Keep BF16 as the published default, record device and precision with every Atlas result (already done), and show a notice that BF16 calls within a few percent of a threshold can change between devices. Offer an FP32 mode for cross-device reproducibility. Do not refuse MPS: at BF16 it is no less faithful to the FP32 computation than the CPU is.

## D5. The secondary-structure map reports 0.5 for self-pairs

**Reproduction.** `tests/scientific/test_real_resources.py::test_secondary_structure_map_has_no_self_pair_probability` (real resources); release gate rows "secondary_structure self-pairs".

**Measured.** Every diagonal entry of `pair_probabilities` is exactly 0.5 for all four checkpoints. The released head zeroes the diagonal logit, and sigmoid(0) = 0.5. Candidate pairs are unaffected (strict upper triangle).

**Why it matters.** The exported matrix is described as base-pair probabilities. A downstream user summing row probabilities, or plotting the map, sees a 0.5 probability that each nucleotide pairs with itself.

**Proposed fix.** Set the diagonal to 0 in the exported matrix (or document it as undefined) and say so in `prediction-workflows.md`.

## D7. SAE backbones are downloaded twice

**Reproduction.** Release gate rows "SAE backbone … vs model pin".

**Measured.** For all four checkpoints, the SAE backbone revision's `model.safetensors` is byte-identical to the model pin. Atlas setup downloads it again under a second revision: about 1.2 GB in total for the four.

**Why it matters.** This is not scientific, but it doubles the largest download in the offline installation path.

**Proposed fix.** Reuse a cached checkpoint whose SHA-256 matches the Hub's LFS object ID, for example with a hard link.

## D8. 160M-Beta heads declare BF16 inputs; Studio supplies FP32

**Reproduction.** Release gate rows "160M-Beta … at the head card's BF16 input precision". The reference reruns the released head on upstream states computed with the backbone at BF16 and compares the result with Studio's export.

**Measured.** The head cards of the 160M-Beta ncRNA classification, secondary-structure and PUM2 heads set `input.precision: bfloat16`; the 10M, 100M and 33M heads set none, and every interface head sets `float32`. Studio, like the upstream `riboloop.heads` usage example, runs the backbone at FP32 for all heads. On the gate's fixtures, BF16 states change:
- class probabilities by up to 0.016;
- PUM2 probabilities by up to 0.019;
- base-pair probabilities by up to 0.020, enough to move 20 candidate pairs across the 0.5 threshold over five RNAs.

No top class changed.

**Why it matters.** If these heads were trained and evaluated on BF16 states, Studio's FP32 inputs are slightly out of distribution, and its outputs differ from the published evaluation by about 0.02 in probability. Near the structure threshold, that changes which pairs are reported. The effect is small for confident predictions.

**Proposed fix.** Confirm with the RiboLoop authors which precision the 160M-Beta heads expect. If BF16, run the backbone at the precision the head card declares, and record the precision in the result, as Atlas already does. Otherwise correct the head cards.

