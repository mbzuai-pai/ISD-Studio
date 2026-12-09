# Scientific validation and hardware benchmarks (v1.0)

This report records how ISD Studio's scientific results were checked against named upstream references with the real RiboLoop models, and how Studio performs on the hardware that was available. It covers [issue #24](https://github.com/mbzuai-pai/ISD-Studio/issues/24) (S19). Every number below can be regenerated with the commands in [Rerun the validation](#rerun-the-validation). Where Studio and a reference disagree, the entry links to [the discrepancy list](discrepancies.md), which records the maintainer's disposition of each.

Validated: Studio at commit `72e07d9` (main `014601c`, which includes MCP from #46, plus the validation code), on 2026-12-09. Hardware measured at `146e0da` (no Studio change between them).

**Rerun after the fixes for D5, D6 and D8 ([#63](https://github.com/mbzuai-pai/ISD-Studio/pull/63), 2026-12-09).** The ledger in [results/](results/results.md) now comes from a rerun at Studio commit `9cb6e6c`, on CPU and the Apple GPU, in 30 minutes, exit 0:

- 619 checks: 573 passed, none failed;
- 13 known discrepancies (D2: 2, D4: 11), 33 characterisations, none not run.

The D5, D6 and D8 rows are now ordinary checks. The D8 rows check the default chosen by the maintainer and confirmed by the checkpoints' author: the head card's BF16 on the GPU, FP32 on CPU. The rerun adds four rows: one probes row checking each training job's `warnings`, and one CPU row per BF16 head checking that a requested `bfloat16` equals upstream BF16. The summary and tables below describe the original run; its ledger is in the repository history at `cc5b196`.

After that rerun, the CUDA run ([#68](https://github.com/mbzuai-pai/ISD-Studio/pull/68)) found two defects in this change, which #63 then fixed: BF16 records of equal length that shared a forward pass changed each other's outputs on Linux CPU and CUDA (D10; each BF16 record now runs alone), and FP32 heads ran cuDNN layers in TF32 on CUDA (D9; the workers now turn TF32 off). The ledger here predates both fixes.

## Summary

On 2026-12-09, [#65](https://github.com/mbzuai-pai/ISD-Studio/pull/65) resolved [D4](discrepancies.md#d4-atlas-evidence-does-not-mark-the-selected-fit) (Atlas evidence now marks the selected fit); the counts, tables and ledger in this report, including the rerun at `9cb6e6c` above, are as measured before that change.

The release gate ran 615 checks on CPU and the Apple GPU (Apple M4 Max) in 35 minutes and exited 0. That count includes one row-manifest check per area. Results by status:

- 554 passed and none failed;
- 28 are expected failures that reproduce a listed defect (D2, D4, D5, D6, D8);
- 33 characterise behaviour without a pass criterion;
- none was "not run" or "not verified".

| Area | Checks | Pass | Fail | Known discrepancy | Characterisation | Not run |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Foundation checkpoints | 32 | 28 | 0 | 0 | 4 (D7) | 0 |
| Embeddings | 49 | 49 | 0 | 0 | 0 | 0 |
| Prediction workflows | 150 | 130 | 0 | 14 (D5, D8) | 6 (D8 size) | 0 |
| Atlas activations, attention, stages | 195 | 195 | 0 | 0 | 0 | 0 |
| Concept evidence and published examples | 113 | 102 | 0 | 11 (D4) | 0 | 0 |
| Probes, splits, metrics, reports | 28 | 20 | 0 | 3 (D2, D6) | 5 | 0 |
| SDK, CLI, MCP and HTTP-route agreement | 12 | 12 | 0 | 0 | 0 | 0 |
| Determinism | 13 | 11 | 0 | 0 | 2 (incl. D1) | 0 |
| Lead 1 (precision across devices) | 23 | 7 | 0 | 0 | 16 | 0 |

| Discrepancy | Severity | Validator's blocker view | Maintainer disposition |
| --- | --- | --- | --- |
| [D3](discrepancies.md#d3-the-similarity-split-is-not-a-homology-control) Similarity split links unrelated RNAs ≥ 150 nt, misses close tRNA-length relatives | High | Yes | Fix for v1.0; release blocker |
| [D2](discrepancies.md#d2-comparison-intervals-labelled-95-under-cover-at-small-held-out-sizes) "95%" comparison intervals under-cover in simulation (31–82% at 5 units); record resampling ignores groups | High | Yes, for the label | Fix for v1.0; blocker for the label |
| [D6](discrepancies.md#d6-regression-probe-selection-can-keep-a-head-worse-than-the-training-mean) Regression probe selection can keep an epoch worse than the training mean | Medium | No, if the default changes or a warning is shown | Fix for v1.0 |
| [D4](discrepancies.md#d4-atlas-evidence-does-not-mark-the-selected-fit) Atlas evidence does not mark the protocol-selected fit | Medium | No | Fix for v1.0 (labelling) |
| [D1](discrepancies.md#d1-atlas-results-at-bf16-depend-on-the-device) Atlas BF16 results depend on the device (precision effect, not a defect) | Medium | No, with labelling | Accept for v1.0 with labelling |
| [D8](discrepancies.md#d8-160m-beta-heads-declare-bf16-inputs-studio-supplies-fp32) 160M-Beta head cards declare BF16 inputs; Studio supplies FP32 | Low–Medium | No | Fix for v1.0 |
| [D5](discrepancies.md#d5-the-secondary-structure-map-reports-05-for-self-pairs) Secondary-structure map reports 0.5 for self-pairs | Low | No | Fix for v1.0 |
| [D7](discrepancies.md#d7-sae-backbones-are-downloaded-twice) SAE backbones downloaded twice (identical weights) | Low | No | v1.0 if time allows, else v1.1 |

**Scope.** One machine (Apple M4 Max), CPU and Apple GPU; at most six records per check; the default training seed of each head; the pinned revisions below. Within that scope, Studio agrees with the upstream RiboLoop calculations it wraps:

- embeddings of all four checkpoints;
- the five prediction workflows on all four checkpoints;
- attention and stage metrics of all 11 SAEs, recomputed independently;
- SAE activations, through the same published helper Studio uses, so this part checks wiring rather than an independent recomputation;
- the published Atlas concept evidence, including 44 published example peaks at their published positions.

The SDK, the CLI, MCP and the HTTP routes return the same results. Two repeated runs on this machine were bitwise identical on each device.

The open problems are in the statistics around the models, not in the model calls:

- the similarity-aware split uses shared 3-mers, as documented, which does not control homology ([D3](discrepancies.md#d3-the-similarity-split-is-not-a-homology-control));
- comparison intervals labelled 95% under-cover, in simulation, at the held-out sizes Studio's own examples use ([D2](discrepancies.md#d2-comparison-intervals-labelled-95-under-cover-at-small-held-out-sizes));
- regression probe selection can keep an epoch (even epoch 1, after one optimiser step) that is worse than the training mean ([D6](discrepancies.md#d6-regression-probe-selection-can-keep-a-head-worse-than-the-training-mean));
- Atlas evidence omits which candidate fit the published protocol selected ([D4](discrepancies.md#d4-atlas-evidence-does-not-mark-the-selected-fit)).

Atlas results at the released BF16 precision depend on the device ([D1](discrepancies.md#d1-atlas-results-at-bf16-depend-on-the-device)). This is a characterised precision effect, not a defect, and is accepted with labelling.

## References, revisions and fixtures

| Item | Reference | Revision |
| --- | --- | --- |
| Provider code | [RiboLoop](https://github.com/mbzuai-pai/RiboLoop) runtime, installed by Studio's setup command (PolyForm Noncommercial 1.0.0) | `bd1ad93d4de5a097b64aa46cebdc2d6a2283153c`, PyTorch 2.9.1, transformers 4.57.6 |
| 10M-Alpha | `mbzuai-pai-lab/RiboLoop-FM-10M-Alpha-Base` | `f45fbee7d60a139f7f0a608054e63feb89fb1727` |
| 100M-Alpha | `mbzuai-pai-lab/RiboLoop-FM-100M-Alpha-Base` | `13b57da1fc144cac0a1378e4d09f7d61dd7cfded` |
| 33M-Beta | `mbzuai-pai-lab/RiboLoop-FM-33M-Beta-Base` | `a4e727bff425fd6c2836abd06cbeaf781cf94ee6` |
| 160M-Beta | `mbzuai-pai-lab/RiboLoop-FM-160M-Beta-Base` | `9fcbc7d73045f4f7045227b245ae198da0da2a30` |
| Released heads and head cards | `mbzuai-pai-lab/RiboLoop-Heads` (`manifest.json`, each head's `config.json`) | `f3be8025793b921be24a522f036cdd4b0e88faf9` |
| SAEs | the 11 `mbzuai-pai-lab/RiboLoop-SAE-*` repositories, their `config.json` and published `infer_sae.py` helper | revisions pinned in `src/isd_studio/atlas/release.py` |
| Concept evidence | RiboLoop SAE Concept Atlas v2.1 (`index.json` and 72 per-concept reports per SAE) | v2.1, as served on 2026-12-09 |
| Example sequences for published Atlas peaks | `mbzuai-pai-lab/RiboLoop-SAE-Concepts` (tRNA anticodon and ARE 3′ UTR concepts) | `fb569579817795c4470fe3339a8a19073a792074` |
| ncRNA test examples | `160M-Beta/function/ncrna_class/test_examples.json` in the heads repository (SHA-256 checked against the manifest) | `f3be8025` |
| Metrics | scikit-learn and SciPy (installed only for the gate) | versions resolved by `uv run --with` |

Fixture sequences: yeast tRNA-Phe (76 nt, PDB 1EHZ, the head-card example), its 42-nt prefix, human NORAD (RefSeq NR_027451.2) windows 2,601–2,700 and 2,701–2,800, the whitespace and lower-case input `ac guacgu`, a single `G`, and seeded random RNAs of 64, 100, 256, 499 and 1,022 nt. Probe fixtures: the Train example's 60-RNA GC panel, regenerated by the gate with the same generator (dataset fingerprint `sha256:0860b7c0…`, identical to `examples/train/expected.json`), and a synthetic family panel (12 families × 5 members at 5% substitution).

Downloaded for this validation, through Studio's own resource manager into a scratch Studio data directory: the runtime, the four checkpoints, the head catalog and the default-seed heads of the four head workflows for every checkpoint, and all 11 SAEs with their pinned backbones and concept reports. Total 5.0 GB. The small public fixtures above (under 1.5 MB) were fetched at pinned revisions into the same directory. None of these files are in the repository.

## Tolerances

- **Embeddings, 2e-4 absolute (FP32).** Studio runs records in padded batches of four on the provider's kernels; the reference runs one record per forward. Padding changes matrix shapes and therefore floating-point summation order, so agreement is to rounding, not bitwise. Hidden states reach ±80 (160M-Beta), so 2e-4 is a relative bound of about 3e-6 at the largest values. It is the tolerance documented in `model-resources.md`. Observed: at most 6.8e-5.
- **Prediction outputs, 5e-5 absolute.** These are probabilities and log-odds. The observed batch-against-single and CPU-against-MPS gaps reach 1.9e-5, and 5e-5 leaves room for kernel variation without admitting a real error. This is tighter than the 2e-4 documented in `prediction-workflows.md`. Class labels, pair indices, variant mappings and IDs must match exactly; a candidate pair may differ only if its reference probability is within 5e-5 of the threshold.
- **Atlas, 1e-5 absolute.** Studio and the reference run the same BF16 backbone on the same device (CPU or MPS), one sequence each. SAE activations come from the same published `infer_sae.py` helper in both, so they confirm wiring: hook site, loop depth, valid positions and feature index. Attention, recomputed from hooked queries and keys with a separately written RoPE, and the stage RMS values from separate hooks are the independent checks. Differences between devices are characterised separately (lead 1).
- **Published Atlas peaks, 3% relative; position exact.** The Atlas v2.1 reports round peaks to four decimals and were computed at BF16 on other hardware. Lead 1 shows BF16 itself moves values by about 1–2%.
- **Metrics, 1e-12 absolute.** Both sides compute exactly from the same predictions in double precision.
- **Reloaded regression heads, 1e-5 absolute.** Embeddings are recomputed in a different batch (see the FP32 tolerance above), and the head is applied in FP32.

## Results by area

The release gate records one row per check with its reference, fixture, tolerance, measured value and status:

- `known (Dn)` is an expected failure tied to a discrepancy;
- `info` is a characterisation without a pass criterion;
- `not run` marks a check that could not run, which fails the gate unless the caller allows that check by name (`--allow-not-run`);
- `not verified (allowed)` is reserved for an optional leg that cannot run; no check uses it at present.

Each area must also write exactly the number of rows its pinned resources imply (the `row manifest` rows), so an area that returns early fails. The complete ledger for the run on CPU and Apple GPU is [results/results.md](results/results.md) (machine-readable: [results/results.json](results/results.json)). The tables below summarise it. `known (Dn)` rows are expected failures tied to a discrepancy.

### Foundation checkpoints

Reference: each checkpoint's `config.json`, its weights' SHA-256 as recorded by the Hugging Face Hub at the pinned commit, and an upstream forward pass of a 1,022-nt input (ACGU repeat) and a 1,023-nt input. Tolerance: exact.

| Checkpoint | Revision (active = pin) | Weights SHA-256 = Hub | Width: registry, config, forward | 1,022 / 1,023 nt | Depth rule | Status |
| --- | --- | --- | --- | --- | --- | --- |
| 10M-Alpha | `f45fbee7` | `fd7b8f3a…` | 640 | 1,024 tokens / upstream IndexError, Studio refuses | K 4–20 accepted (config `k_min`/`k_max`), K = 12 for released heads | pass |
| 100M-Alpha | `13b57da1` | `85b8384d…` | 2,048 | 1,024 tokens / upstream IndexError, Studio refuses | K 4–16 accepted, K = 12 for released heads | pass |
| 33M-Beta | `a4e727bf` | `869221f6…` | 768 | 1,024 tokens / upstream ValueError, Studio refuses | P1/R2/C1, T = 5 fixed; depth 6 refused | pass |
| 160M-Beta | `9fcbc7d7` | `d18bf1e7…` | 1,280 | 1,024 tokens / upstream ValueError, Studio refuses | P1/R6/C1, T = 5 fixed; depth 6 refused | pass |

Inputs containing T or N, empty inputs, inputs of 1,023 nt and duplicate IDs are refused before inference (5/5). The SAE backbone pins of all four checkpoints carry byte-identical weights to the model pins (D7).

### Embeddings

Reference: an upstream forward of each record on its own (no padding), the nucleotide rows 1..L of the last hidden state without CLS and EOS, and their mean. The tokenizer is checked independently to produce CLS, one token per base, EOS. Fixture: six records (8, 76, 64, 256, 1,022 and 1 nt, including lower-case and whitespace input), which Studio processes as padded batches of 4 and 2; Alpha depths K = 4, 12 and the maximum. Tolerance: 2e-4 absolute (FP32).

| Checkpoint | Device | Depths | Nucleotide rows, max abs | Sequence mean, max abs | Studio mean vs its own rows | Status |
| --- | --- | --- | ---: | ---: | ---: | --- |
| 10M-Alpha | CPU | 4, 12, 20 | 1.0e-5 | 3.1e-6 | 4.8e-7 | pass |
| 100M-Alpha | CPU | 4, 12, 16 | 3.0e-5 | 1.0e-5 | 1.9e-6 | pass |
| 33M-Beta | CPU | T = 5 | 3.8e-5 | 7.6e-6 | 7.6e-6 | pass |
| 160M-Beta | CPU | T = 5 | 3.8e-5 | 7.6e-6 | 7.6e-6 | pass |
| 10M-Alpha | MPS | 4, 12, 20 | 4.6e-5 | 6.2e-6 | 4.8e-7 | pass |
| 100M-Alpha | MPS | 4, 12, 16 | 6.8e-5 | 1.9e-5 | 1.9e-6 | pass |
| 33M-Beta | MPS | T = 5 | 6.5e-5 | 7.6e-6 | 7.6e-6 | pass |
| 160M-Beta | MPS | T = 5 | 5.3e-5 | 1.5e-5 | 7.6e-6 | pass |

Every record returned exactly L nucleotide rows, and Studio applied the requested depth and the pinned revision. The MPS rows compare Studio on MPS with the CPU reference.

### Prediction workflows

Reference: the upstream backbone with one record per forward pass and the released head network, built from its own `config.json`, with the activation, state (mean of nucleotide states or nucleotide states) and threshold that config declares. The head path comes from the pinned manifest. For mutation effects, the masked-LM log-probability difference at the 1-based position. Fixtures:

- classification, interface and mutation: tRNA-Phe, its 42-nt prefix, 64, 256 and 1,022-nt RNAs;
- secondary structure: the same, but 499 nt instead of 1,022;
- PUM2: two NORAD windows and three random 100-mers;
- mutation: four substitutions per record, at the first, middle and last position, and a second alternative at position 1.

Each fixture ran single and as one batch. Tolerance: 5e-5 absolute (see Tolerances); labels, ranking, pair indices, IDs and variant mapping exact.

| Workflow | 10M-Alpha CPU / MPS | 100M-Alpha CPU / MPS | 33M-Beta CPU / MPS | 160M-Beta CPU / MPS |
| --- | --- | --- | --- | --- |
| RNA classification | 1.3e-6 / 5.5e-6 | 2.0e-6 / 4.6e-6 | 1.3e-6 / 1.6e-6 | 1.9e-6 / 4.9e-7 |
| Secondary structure | 2.4e-6 / 1.3e-5 | 3.8e-6 / 5.4e-6 | 2.2e-6 / 7.9e-6 | 2.5e-6 / 4.1e-6 |
| Mutation effect | 2.4e-7 / 1.9e-5 | 2.4e-7 / 1.1e-5 | 6.0e-8 / 8.1e-6 | 2.4e-7 / 6.2e-6 |
| RNA–protein binding (PUM2) | 7.3e-7 / 2.6e-6 | 8.3e-7 / 3.6e-7 | 3.0e-8 / 8.6e-7 | 1.2e-6 / 1.3e-6 |
| Molecular interface | 2.3e-6 / 1.6e-5 | 3.4e-6 / 3.1e-6 | 2.6e-6 / 7.1e-6 | 3.1e-6 / 3.2e-6 |

All 40 cells pass: maximum absolute difference over single and batch runs, with no label, pair, ID or variant mismatch. Also checked:

- **Head identity (16/16).** Each head path, its training seed and its SHA-256 match the manifest.
- **Seed paths.** Every seed Studio offers resolves to a manifest entry with that seed.
- **Input constraints (all refused before inference).** Secondary structure above 499 nt, PUM2 at 99 or 101 nt, seeds outside the released set, a seed for mutation scoring, a mismatched reference base, position 0, variants on another workflow, and K ≠ 12 with an Alpha head.
- **Published test examples.** The 160M-Beta ncRNA head classifies all 26 of its published test examples correctly; the head card reports test accuracy 0.970 on 13,646 RNAs.
- **Discrepancies.** The self-pair diagonal is 0.5 for every checkpoint and device (D5). For the three 160M-Beta heads whose cards declare BF16 inputs, Studio's output is closer to the FP32 than to the BF16 upstream result (D8). On five records, BF16 inputs change probabilities by up to 0.02 and move 20 candidate pairs.

### Atlas

Reference: the published `infer_sae.py` (`site_activations` and `encode`) on the pinned BF16 backbone, on the same device as Studio. Attention is recomputed from hooked query/key projections (Alpha), or from the Beta `Wqkv` input with a separately written split-half RoPE, scaled and softmaxed over all tokens and restricted to nucleotides. Stage RMS comes from forward hooks: the recurrent block for Alpha; the end of the Prelude, the last Core layer of each pass and the final norm for Beta. Fixture: tRNA-Phe at call 0 head 0 and at the last call and head, and a 1,022-nt RNA for 10M16X-Final and 33M16X-T5. The feature is the dictionary's selected tRNA-anticodon feature; for the long input, the densest published feature. All stages ran. Tolerance: 1e-5 absolute.

| SAE | Activations CPU / MPS | Attention CPU / MPS | Stage RMS CPU / MPS | Attention calls |
| --- | --- | --- | --- | ---: |
| 10M16X-Final | 0 / 0 | 1.2e-7 / 1.2e-7 | 0 / 0 | 12 |
| 100M16X-Final | 0 / 0 | 0 / 0 | 0 / 0 | 12 |
| 33M16X-T5, 33M16X-Coda | 0 / 0 | 0 / 0 | 0 / 0 | 12 |
| 160M16X-Prelude, T1–T5, Coda (7 SAEs) | 0 / 0 | 0 / 0 | 0 / 0 | 32 |

All 194 checks pass. Positions are 1..L and call and head indices are echoed 0-based as requested (48/48). The SAE config's backbone repository and revision match Studio's registry for all 11. A feature index equal to `d_sae`, an attention call or head equal to the count, stage 13 and a mismatched structure length are refused (5/5).

### Concept evidence and published examples

Reference: the Atlas v2.1 `index.json` and the 72 per-concept reports of each SAE.

- **Library and registry.** Studio lists the 72 binary concepts; `d_sae` matches the index and the SAE config for all 11 dictionaries.
- **Evidence values.** For every concept and every candidate feature (5 per concept, 360 per SAE), Studio's test AUPRC, test AUROC, example IDs, splits and peaks equal the report: 0 mismatches in all 11 SAEs. Example positions equal the report's 0-based `argmax` + 1. The index's fit is the report's rank-1 feature for all 792 concept–SAE pairs.
- **Published example peaks.** For each SAE, two published examples of the tRNA anticodon and ARE 3′ UTR concepts were recovered: the full sequence comes from the concept dataset, where the report's snippet, offset and length identify exactly one RNA. Studio's inspection reproduced:

| Device | Examples | Peak: max relative difference from the report | Position = report `argmax` + 1 | Studio vs released helper on the same device |
| --- | ---: | ---: | ---: | ---: |
| CPU | 44 | 0.62% (median about 0.1%) | 44/44 | identical |
| MPS | 44 | 1.17% | 44/44 | identical |

This is the published-number reference for Atlas: Studio finds the published peak, at the published nucleotide, through its own job path. The remaining 11 rows are D4.

### Probes, splits, metrics and reports

| Check | Reference | Fixture | Tolerance | Measured | Status |
| --- | --- | --- | --- | --- | --- |
| Random split | brute-force leakage counts | 12 synthetic families × 5 (5% substitutions) | reproducible with the seed | 49 cross-partition family pairs (leakage expected) | pass |
| Group split | same | same | 0 cross-partition family pairs | 0 | pass |
| Similarity split | 3-mer Jaccard ≥ 0.8 by brute force | same | 0 qualifying pairs across partitions | 0 (but 45 family pairs separated, see D3) | pass |
| Predefined split | imported assignments | same | as imported | as imported, 40/10/10 | pass |
| Held-out metrics, 4 probes | scikit-learn, SciPy | group (classification) and similarity (GC regression) splits, linear and MLP | 1e-12 | max abs 1.1e-16 | pass |
| Baselines | training majority / mean from the CSV | same | exact / 1e-6 | equal | pass |
| Saved head reload | stored held-out predictions | `models.apply_probe` on the same sequences | labels exact; 1e-5 | labels identical; max abs 1.2e-7 | pass |
| Train example (predefined) | `examples/train/expected.json` | GC panel, 60 RNAs | epoch 16, RMSE 0.1407 ± 1e-3 | epoch 16, RMSE 0.141 vs baseline 0.311 | pass |
| Train example, random seeds 1–5 | training-mean baseline | same panel | characterisation | seeds 1 and 3 select epoch 1: test RMSE 0.329 and 0.520 against baselines 0.250 and 0.265 | info |
| Epoch selection rule | validation MSE of every epoch against the training-mean baseline's | predefined split and seeds 1–5 | whenever an epoch beats the baseline on validation, the selected one does too | violated on seeds 1 and 3: epoch 1 kept with validation MSE 3.08 and 3.00 against baselines 1.54 and 0.64, while epochs 30 and 37 reach 0.038 and 0.071 | known (D6) |
| Comparison report (record and group units) | independent pairing from the exported CSV against the dataset; re-implementation of the percentile bootstrap on the same seeded draws (same algorithm, so this checks the implementation, not the method) | jobs above; 9 and 2 units | CSV exact; endpoints 1e-12 | identical; endpoint difference 0 | pass |
| Report uncertainty label | lead 2 simulation | 9 and 2 units | a 95% claim only where coverage is nominal | "95% paired percentile bootstrap" | known (D2) |

The CI subset adds 14 seeds of group splits and 28 seeded similarity splits with planted chains of relatives, 60 random metric cases against independent formulas, and a re-implementation check of the bootstrap on the same seeded draws.

### Agreement across interfaces

All four requests went to one runtime and one project. Each was submitted, read and exported through the Python SDK and the CLI (the `submit`, `result` and `result --output` commands). The three MCP tools were driven with the official MCP client over stdio, with grants for predict, interpret, train and export. The SDK result is the baseline. The HTTP routes were also called directly, without a client library. The service did not yet require a secret in the recorded run; since [#54](https://github.com/mbzuai-pai/ISD-Studio/issues/54) the gate sends the `Authorization` header that `isd-studio auth-header` prints, as the user guide does for curl, and this leg remains a required check.

| Operation | SDK = CLI | MCP = SDK | HTTP routes = SDK |
| --- | --- | --- | --- |
| `models.predict` (secondary structure, two records) | identical results, byte-identical exports | identical results, byte-identical exports | identical |
| `models.embed` (33M-Beta) | identical results, byte-identical exports | no MCP embed tool | identical |
| `atlas.inspect` (10M16X-Final, feature 6608, call 3, head 5) | identical results, byte-identical exports | identical results, byte-identical exports | identical |
| `models.train_probe` (predefined split, linear) | identical apart from each job's own artifact ID and path | identical apart from artifact IDs | identical |

The SDK has no split-preview method; the gate previews splits through the SDK's transport.

### The repository's existing real-model checks

Before this validation, the four documented checks in `packaging/` had only been reviewed on test doubles. All four pass with the real resources on CPU:

| Check | Result |
| --- | --- |
| `check_model_embeddings.py` (all four checkpoints, 8 and 76 nt, batch vs single upstream forwards, tolerance 2e-4) | Max abs nucleotide 5.7e-6 (10M), 2.7e-5 (100M), 2.1e-5 (33M), 3.8e-5 (160M); sequence ≤ 7.6e-6 |
| `check_prediction_workflows.py` (10M-Alpha, five workflows, single and two-record batch, tolerance 2e-4) | Max abs 8.7e-11, 1.4e-6, 0, 1.2e-7, 2.2e-6. The first-record outputs equal the values documented in `prediction-workflows.md` (tRNA 0.99999535, 22 pairs, G1A −6.755092, PUM2 bound 0.981156, interface 0.88744/0.27787/0.22368/0.00739) |
| `check_riboloop_reference.py` (first-prediction export, 13 labels, tolerance 1e-6) | PASS, max abs 3.4e-12 |
| `check_atlas.py` (10M16X-Final, feature 6608, call 5, head 7, stages 1/6/12, tolerance 1e-5) | Activations and stage RMS exact; attention 6.0e-8 |

The head catalog lists 1,300 unique heads: 325 per checkpoint, 65 tasks with 5 training seeds each, as the plan requires (`test_real_resources.py::test_head_catalog_lists_1300_unique_heads`).

## The three leads

### Lead 1: Atlas on Apple GPU

**Confirmed, and characterised as a precision effect (accepted for v1.0 with labelling).** The gate ran the released helper for six dictionaries (10M16X-Final, 100M16X-Final, 33M16X-T5, 33M16X-Coda, 160M16X-T3, 160M16X-Coda) on four inputs: yeast tRNA-Phe, a 256-nt random RNA, a 278-nt tRNA window and a 600-nt mRNA window (the first test records of the tRNA-anticodon and ARE concepts). Each ran on CPU and MPS, at the released BF16 and at FP32. "Calls" are (nucleotide, feature) pairs where one of the dictionary's protocol-selected concept features (the distinct rank-1 features of the 72 concepts, for example 63 for 10M16X-Final) exceeds the decision threshold published in its concept report; the count is of pairs above threshold on either side.

| SAE | MPS vs CPU at BF16: hidden rel. L2, TopK overlap, calls changed | MPS vs CPU at FP32: same | BF16 vs FP32 on CPU: same |
| --- | --- | --- | --- |
| 10M16X-Final | 0.011, 0.975, 49/2239 (2.19%) | 3.4e-06, 1.000, 0/2226 (0.00%) | 0.016, 0.963, 82/2259 (3.63%) |
| 100M16X-Final | 0.01, 0.982, 11/1279 (0.86%) | 3e-06, 1.000, 0/1279 (0.00%) | 0.014, 0.975, 8/1280 (0.62%) |
| 33M16X-T5 | 0.011, 0.967, 38/1999 (1.90%) | 2e-06, 1.000, 0/1988 (0.00%) | 0.0098, 0.971, 29/2001 (1.45%) |
| 33M16X-Coda | 0.0078, 0.968, 57/3194 (1.78%) | 8.1e-07, 1.000, 0/3180 (0.00%) | 0.0065, 0.971, 55/3204 (1.72%) |
| 160M16X-T3 | 0.0075, 0.963, 13/460 (2.83%) | 1.1e-06, 1.000, 0/455 (0.00%) | 0.0077, 0.965, 13/461 (2.82%) |
| 160M16X-Coda | 0.005, 0.964, 30/2325 (1.29%) | 6.3e-07, 1.000, 0/2325 (0.00%) | 0.0052, 0.963, 31/2334 (1.33%) |

- **Studio against upstream on the same device.** On MPS, Studio's Atlas results equal the released helper's on MPS: activations and stage values exactly, attention to 1.2e-7. Studio's wiring is device-independent; the differences below come from the device.
- **FP32 MPS against FP32 CPU.** In this sample (six dictionaries × four inputs, one machine), the SAE-site activations agree to a relative L2 of at most 3.4e-6, attention to 2e-6, and no published-threshold call changes. Within it, the Apple GPU kernels compute the same function as the CPU kernels.
- **BF16 MPS against BF16 CPU.** The activations differ by 0.5–1.1% (relative L2). Between 0.9% and 2.8% of calls change, and the per-nucleotide TopK sets overlap by 0.96–0.98 on average. This reproduces the reported case: feature 6608 of 10M16X-Final at G37 of tRNA-Phe is 0 on CPU and 0.21 on MPS.
- **BF16 against FP32, both on CPU.** The changes are of the same size (0.6–3.6% of calls). A single BF16 matrix product is identical on both devices (relative error 2.87e-3 against FP64 on each). The device differences therefore come from how each backend rounds the BF16 steps between products (normalisation, activation, attention), accumulated over 12 recurrent steps or Core passes. That is a property of BF16 arithmetic, not an MPS operator error.
- **Published peaks.** Against the 24 published example peaks of these six dictionaries, BF16 on CPU is closest (median relative difference 0.12%, maximum 0.46%), then BF16 on MPS (0.22%, 0.81%) and FP32 on either device (0.24%, 1.05%). Every configuration finds the published position 24/24.

**Recommendation.** Allow MPS for Atlas. Keep the released BF16 precision as the default, so results stay comparable with the published dictionaries and reports. Studio already records device and precision; also state in the result and the viewer that BF16 calls within a few percent of a threshold can differ between devices. Offer an FP32 option for cross-device reproducibility, since FP32 agrees across CPU and MPS to a few parts per million and changed no call. Refusing MPS or forcing it to CPU would not make results more faithful: BF16 on CPU differs from the FP32 computation as much as BF16 on MPS does. See [D1](discrepancies.md#d1-atlas-results-at-bf16-depend-on-the-device).

### Lead 2: bootstrap coverage of comparison reports

**Confirmed.** `examples/bench/bootstrap_coverage.py` reproduces exactly: 0.806 and 0.323 coverage at 5 units, 0.867 and 0.516 at 10, 0.918 and 0.888 at 30, 0.944 and 0.945 at 100 (RMSE and accuracy differences). [analysis/bootstrap_methods.py](analysis/bootstrap_methods.py) compares alternatives on the same data-generating process. The CI subset also runs Studio's own `_bootstrap` in a reduced simulation (300 test sets at 5 units, strict expected failure).

| Units | RMSE: Studio percentile | RMSE: delta-method t | Accuracy: Studio percentile | Accuracy: Newcombe | Clustered RMSE: record resampling | Clustered RMSE: group resampling |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 5 | 0.818 | 0.924 | 0.311 | 1.000 | 0.800 (5 groups) | 0.833 |
| 10 | 0.880 | 0.924 | 0.541 | 1.000 | 0.817 (10 groups) | 0.879 |
| 30 | 0.924 | 0.945 | 0.877 | 0.990 | 0.828 (30 groups) | 0.916 |
| 100 | 0.937 | 0.944 | 0.958 | 0.968 | | |

These figures hold for the simulation's assumptions: Gaussian errors, and two classification heads that disagree on about 10% of records. They show the direction and rough size of the problem, not the coverage of any particular real report. A heavy-tailed case is in [D2](discrepancies.md#d2-comparison-intervals-labelled-95-under-cover-at-small-held-out-sizes). At the 5% level, the percentile interval rejects a true null RMSE difference 19.8% of the time at 5 units. The delta-method t interval rejects it 8.2% of the time, and the exact sign-flip test never does (it cannot reach p < 0.05 with five records). For accuracy, the exact McNemar test rejects a true null at most 1.7% of the time at every size. The accuracy collapse comes from intervals of [0, 0] whenever two heads agree on every resampled record. Clustering matters independently of size: record-level resampling stays near 80% coverage however many records are held out. Group resampling alone reaches only 83% at 5 groups, rising to 92% at 30.

**Recommendation.** For accuracy, report the exact McNemar test with a Newcombe interval. For RMSE, report an exact sign-flip test, with the delta-method t interval as the candidate interval; it was tested on Gaussian and t(5) errors only (see D2). Resample the split's unit by default, and say how many units there are. Below about 10 units, show the exact test instead of interval endpoints. See [D2](discrepancies.md#d2-comparison-intervals-labelled-95-under-cover-at-small-held-out-sizes).

### Lead 3: regression probe variability

**Cause: the selection criterion, made worse by small validation sets.** The code does what it documents; the rule is unsuitable. [analysis/probe_selection.py](analysis/probe_selection.py) trains Studio's own probe worker on frozen 10M-Alpha embeddings of the Train example panel. It also runs a line-for-line re-implementation whose only change is the epoch criterion. The re-implementation reproduced Studio's selected epoch and every prediction exactly in all 36 configurations, and the predefined split reproduces the published example (epoch 16, RMSE 0.1407). Test RMSE over five random 40/10/10 splits (seeds 1–5), with the training-mean baseline at 0.18–0.27:

| Records | Probe | Validation Spearman (Studio): median, worst | Worse than baseline | Validation MSE: median, worst | Worse than baseline |
| ---: | --- | --- | ---: | --- | ---: |
| 60 | linear | 0.156, 0.520 | 2/5 | 0.072, 0.082 | 0/5 |
| 60 | MLP | 0.092, 0.661 | 1/5 | 0.078, 0.143 | 0/5 |
| 240 | linear | 0.103, 0.512 | 1/5 | 0.047, 0.055 | 0/5 |
| 240 | MLP | 0.040, 0.055 | 0/5 | 0.037, 0.042 | 0/5 |
| 960 | linear | 0.046, 0.054 | 0/5 | 0.044, 0.050 | 0/5 |
| 960 | MLP | 0.028, 0.032 | 0/5 | 0.028, 0.032 | 0/5 |

Every failure is the same event. "Epoch 1" is the probe after one optimiser step from its random initialisation. Because GC content dominates the embedding's variance, that probe already ranks the 9–10 validation records with Spearman 0.95–0.98. No later epoch strictly exceeds that value, and the validation-loss tie-break only separates equal Spearman values, so epoch 1 is kept. Its predictions are badly scaled (calibration slope 2.3–3.6 against the true values, where 1 is ideal). On this one synthetic panel, later epochs are well calibrated (slope near 1) and closed-form ridge regression on the same embeddings reaches RMSE 0.009–0.027. So the embeddings carry the signal, and Studio's scaling and reuse behaved correctly here; that was not tested on other targets. Sample size matters through the validation set: the failure persists at 240 records (40 validation records) and is gone at 960.

**Recommendation** (adopted by the maintainer for v1.0). Select regression epochs by validation loss, and flag a result worse than its baseline. See [D6](discrepancies.md#d6-regression-probe-selection-can-keep-a-head-worse-than-the-training-mean).

## Hardware measurements

Measured on an Apple M4 Max (10 performance and 4 efficiency cores, 36 GB unified memory, macOS 15.7.3). Software: PyTorch 2.9.1 (CPU wheel with MPS), transformers 4.57.6, provider Python 3.11.15, RiboLoop runtime `bd1ad93d`. Devices: CPU and Apple GPU (MPS). **CUDA: not measured**, because no NVIDIA GPU was available. The script detects CUDA, records `torch.cuda.max_memory_allocated`, and needs a CUDA build of PyTorch in the provider environment.

**These timings are provisional.** Other development work was running on the same machine (load average 7.7 at the start, between 6 and 12 during the run, 5.6 at the end, on 14 cores). Machine-readable results: [results/benchmark.json](results/benchmark.json). All 160 measurements: [results/benchmark.md](results/benchmark.md).

**Studio jobs, end to end.** Warm median of two repeats after one cold run, in seconds. Each run is a fresh Studio job process calling Studio's handler, which starts the provider worker and loads the checkpoint. The training row includes computing the 60 embeddings.

| Operation | 10M-Alpha CPU / MPS | 100M-Alpha CPU / MPS | 33M-Beta CPU / MPS | 160M-Beta CPU / MPS |
| --- | --- | --- | --- | --- |
| Embed 4 × 256 nt | 2.4 / 2.4 | 4.1 / 3.3 | 2.6 / 2.5 | 3.3 / 2.9 |
| Classify 4 × 256 nt | 2.1 / 2.1 | 3.2 / 2.4 | 2.3 / 2.1 | 2.8 / 2.4 |
| Structure 499 nt | 2.4 / 2.2 | 3.1 / 2.4 | 2.5 / 2.2 | 2.8 / 2.4 |
| Interface 1,022 nt | 2.2 / 2.4 | 3.2 / 2.7 | 2.3 / 2.4 | 2.9 / 2.6 |
| Atlas 256 nt | 2.5 / 2.6 | 4.9 / 2.8 | 2.7 / 2.6 | 3.8 / 2.7 |
| Atlas 1,022 nt | 4.3 / 3.2 | 16.7 / 3.4 | 4.6 / 3.0 | 11.8 / 3.2 |
| Train probe (60 RNAs, 50 epochs) | 4.0 / 4.0 | 6.6 / 5.8 | 4.2 / 3.9 | 5.9 / 4.4 |
| Peak worker RSS, any CPU job (GiB) | 1.17 | 1.72 | 1.27 | 1.82 |

**Backbone forward pass**, model loaded once: batch of 4 × 1,022 nt, warm median of 3, with throughput in nucleotides per second.

| Checkpoint | CPU FP32 | MPS FP32 | CPU BF16 | MPS BF16 | Memory, CPU FP32 RSS / MPS FP32 driver (GiB) |
| --- | ---: | ---: | ---: | ---: | --- |
| 10M-Alpha | 0.79 s (5,201 nt/s) | 0.25 s (16,643) | 6.98 s (586) | 0.20 s (20,727) | 0.97 / 1.90 |
| 100M-Alpha | 4.44 s (921 nt/s) | 1.73 s (2,366) | 59.18 s (69) | 1.24 s (3,307) | 2.90 / 3.56 |
| 33M-Beta | 0.67 s (6,108 nt/s) | 0.18 s (22,342) | 8.15 s (502) | 0.15 s (26,745) | 0.92 / 1.73 |
| 160M-Beta | 3.02 s (1,353 nt/s) | 1.15 s (3,554) | 37.02 s (110) | 0.80 s (5,141) | 1.67 / 2.81 |

What the measurements show:

- **Per-job overhead dominates interactive use.** Every Studio job starts a new provider process, imports PyTorch and loads the checkpoint. That costs about 2 s for 10M and 33M and 2.5–4 s for 100M and 160M, against forward passes of 0.01–0.8 s for these inputs. Cold and warm runs therefore take about the same time, and the Apple GPU barely changes job latency except for Atlas. A persistent provider worker per checkpoint would cut interactive latency roughly tenfold; this is a performance recommendation, not a defect.
- **Apple GPU.** The backbone forward is 2.6–3.7 times faster than on CPU at FP32 for 4 × 1,022 nt.
- **BF16 is slow on this CPU.** PyTorch's CPU BF16 kernels are 9–13 times slower than FP32 here for 4 × 1,022 nt (100M-Alpha: 59 s against 4.4 s), and about twice as slow for the shortest inputs. Atlas runs its backbone at the released BF16, so Atlas on CPU is the slowest operation: 16.7 s for 100M at 1,022 nt and 11.8 s for 160M, against 3.4 s and 3.2 s on MPS. This is a further reason to allow MPS for Atlas (lead 1).
- **Memory.** The largest CPU job used 1.82 GiB of worker RSS (160M-Beta secondary structure, 499 nt: the pair map is L × L × 64 channels). The largest forward measured used 2.90 GiB of RSS (100M-Alpha FP32, 4 × 1,022 nt). On MPS, `driver_allocated_memory` includes the allocator's cache and peaked at 3.56 GiB. Single-record jobs on every checkpoint should fit on an 8 GB machine; this was not measured there. Worker RSS on MPS excludes Metal allocations.

### Cost of following the head cards' BF16 (D8)

Since the fix for [D8](discrepancies.md#d8-160m-beta-heads-declare-bf16-inputs-studio-supplies-fp32), the three 160M-Beta heads whose cards declare `input.precision: bfloat16` run their backbone at BF16 on an accelerator. On CPU they stay at FP32 by default, because of the cost measured here; a request can ask for BF16. The 160M-Beta rows in the table above were measured at FP32. The table below was measured on 2026-12-09 on the same machine, with Studio's `predict_batch`: a fresh provider process, model load included, FP32 against BF16, median of three runs in seconds. Other sessions were running: the load average was 8–34 on 14 cores (about 29 during the CPU BF16 runs at 1,022 nt), so the CPU figures are pessimistic.

| Head (160M-Beta) | Input | CPU FP32 → BF16 | MPS FP32 → BF16 |
| --- | --- | ---: | ---: |
| ncRNA classification | 4 × 256 nt | 2.9 → 8.0 (2.7×) | 3.0 → 2.7 |
| ncRNA classification | 4 × 1,022 nt | 5.2 → 46.4 (8.9×) | 3.5 → 3.6 |
| Secondary structure | 4 × 256 nt | 3.3 → 10.0 (3.0×) | 2.9 → 3.0 |
| Secondary structure | 4 × 499 nt (the head's maximum) | 5.1 → 21.4 (4.2×) | 3.6 → 3.7 |
| PUM2 binding | 4 × 100 nt (the only accepted length) | 2.7 → 4.8 (1.8×) | 2.8 → 2.8 |

On the Apple GPU, following the cards costs nothing. On CPU, the cost grows with input length, as in the forward-pass table above. Unpadded, with one record per call, CPU and MPS agree at FP32 to at most 4.3e-6 for these heads. At BF16 they differ by up to 0.0099 (ncRNA), 0.020 (structure; 18 of 162,618 pair calls cross 0.5) and 0.0070 (PUM2). That is about the size of the BF16-against-FP32 effect itself.

The BF16 column above was measured while records of equal length still shared a BF16 forward pass, four to a pass. Since the fix for D10 (found in the CUDA run, [#68](https://github.com/mbzuai-pai/ISD-Studio/pull/68)), each BF16 record runs alone. Its cost on MPS was measured on 2026-12-09 with the prediction worker in one process: backbone loaded once, 16 random RNAs per request, head loading included, median of three warm runs, in records per second. The machine was heavily shared (load average 70–200 on 14 cores), so these are rough.

| Head (160M-Beta) | Input | FP32, 4 per pass | BF16, 4 per pass (before) | BF16, 1 per pass (now) |
| --- | --- | ---: | ---: | ---: |
| ncRNA classification | 256 nt | 13.4 | 12.3 | 11.6 |
| ncRNA classification | 1,022 nt | 2.9 | 3.5 | 3.0 |
| Secondary structure | 256 nt | 9.9 | 9.3 | 6.0 |
| Secondary structure | 499 nt | 4.0 | 4.3 | 3.6 |
| PUM2 binding | 100 nt | 15.0 | 21.1 | 10.2 |

A Studio job also spends about 3 s starting the provider and loading the model, so for a request of a few records the difference is small.

## Determinism

Two runs with the same inputs, device and precision, each in a fresh provider process, on one machine (a sample of four operations, not a guarantee for other hardware or library versions):

| Operation | CPU, run 1 vs run 2 | MPS, run 1 vs run 2 | CPU vs MPS |
| --- | --- | --- | --- |
| Prediction (10M-Alpha interface, 2 records) | bitwise identical | bitwise identical | max abs 1.5e-5 (FP32 kernels) |
| Embedding (33M-Beta) | bitwise identical | bitwise identical | max abs 7.6e-6 |
| Atlas (10M16X-Final, feature 6608, BF16) | bitwise identical | bitwise identical | max abs 0.21 (characterisation, D1) |
| Probe training (Train example, MLP, seed 42) | bitwise identical head and predictions | bitwise identical | same selected epoch (45); predictions within 1.2e-7 |

Where results legitimately differ:

- **Batch against single.** Padding changes summation order, so batched FP32 outputs differ from one-record outputs by up to about 7e-5 in hidden states and 2e-5 in probabilities (the embedding and prediction tables).
- **Device.** FP32 results differ between CPU and MPS by up to about 7e-5 (embeddings) and 2e-5 (probabilities). BF16 Atlas results differ by up to 0.21 in a feature value (lead 1).
- **Python version.** Comparison-report interval endpoints can differ in the last bit between Python 3.11 and 3.12 or later (documented in `bench-probes.md`).
- **Reload.** A reloaded head reproduces stored predictions to 1.2e-7 rather than exactly, because the embeddings are recomputed in a different batch.
- **Seeds.** Split assignments and probe fits depend on the seed by design.

## What was not verified

- **CUDA.** No NVIDIA GPU was available and no remote machine was used. `packaging/benchmark.py` and the gate's `--devices cuda` path detect CUDA through the provider's PyTorch and record `torch.cuda.max_memory_allocated`; neither has been run on CUDA. The provider setup installs the CPU build of PyTorch (`--torch-backend cpu`), so a CUDA run also needs a CUDA build of PyTorch in the provider environment.
- **Windows and Linux.** All real-model checks ran on macOS (Apple silicon). Studio's provider paths for Windows are exercised only by CI on test doubles.
- **Seeds other than the defaults.** Only the default training seed of each head workflow was downloaded (44, and 0 for the interface heads). The gate checks that every seed Studio offers resolves to a manifest entry with that seed, but does not run the other heads.
- **Biological accuracy.** These are numerical agreement checks against upstream calculations. The one biological sanity check is the 160M-Beta ncRNA head on its own 26 published test examples. It does not re-estimate published benchmark scores.
- **Desktop UI.** The desktop app runs the same runtime; its pages were not driven for this validation.

## Rerun the validation

This is a manual release gate. It needs about 5 GB of resources; on an Apple M4 Max the gate takes about 30 minutes and the benchmark 25. It cannot run in CI.

1. Prepare a Studio data directory with every resource the gate uses. Answer `y` to each licence prompt (the resources are for non-commercial research use, CC BY-NC 4.0; the runtime is PolyForm Noncommercial):

   ```sh
   export ISD_STUDIO_DATA_DIR="$HOME/.cache/isd-studio-qa"
   R="uv run --no-sync python -m isd_studio.runtime"
   $R --install-riboloop
   for m in 100M-Alpha 33M-Beta 160M-Beta; do $R --model-resources download $m; done
   $R --model-resources catalog
   for m in 10M-Alpha 100M-Alpha 33M-Beta 160M-Beta; do
     for h in function/ncrna_class/seed-44 structure/bprna/seed-44 interaction/rbp/PUM2_K562/seed-44 interaction/interface; do
       $R --model-resources head "$m/$h"
     done
   done
   for s in 10M16X-Final 100M16X-Final 33M16X-T5 33M16X-Coda 160M16X-Prelude 160M16X-T1 160M16X-T2 160M16X-T3 160M16X-T4 160M16X-T5 160M16X-Coda; do
     $R --atlas-resources install "RiboLoop-SAE-$s"
   done
   ```

2. Run the gate (one command). Add `mps` or `cuda` to `--devices` where present:

   ```sh
   uv run --no-sync --with scikit-learn --with scipy --with pyarrow \
     python packaging/check_scientific_validation.py --output validation-results --devices cpu mps
   ```

   It writes `results.json` and `results.md`. It exits nonzero if any check fails, if a known discrepancy unexpectedly passes, if an area writes a different number of rows than its manifest expects, or if a check could not run. On purpose, a run without an accelerator or without network access fails. To accept a check that cannot run on your machine, name it: for example `--allow-not-run "CPU vs accelerator" "CPU vs accelerator precision"` on a CPU-only machine. Use `--areas`, `--models` and `--saes` for a subset.

3. Run the real-resource reproductions and the CI subset:

   ```sh
   ISD_STUDIO_VALIDATION_DATA_DIR="$ISD_STUDIO_DATA_DIR" uv run --no-sync pytest tests/scientific
   ```

   Without `ISD_STUDIO_VALIDATION_DATA_DIR` only the CI subset runs, as it does in CI.

4. Run the hardware benchmark and render its tables:

   ```sh
   uv run --no-sync python packaging/benchmark.py --output benchmark.json
   uv run --no-sync python packaging/benchmark.py --render benchmark.json
   ```

5. Run the lead analyses:

   ```sh
   uv run --no-project --with numpy --with scipy python docs/development/validation/analysis/bootstrap_methods.py
   uv run --no-sync python docs/development/validation/analysis/probe_selection.py
   ```

### What runs in CI

`tests/scientific/` runs with the rest of the test suite in about 3 seconds, without models or PyTorch:

- split strategies against brute-force leakage counts over many seeds;
- metrics against independent formulas (and against scikit-learn and SciPy where they are installed);
- the paired bootstrap against a re-implementation of the same algorithm on the same seeded draws;
- Atlas coordinate and evidence mapping through a stub worker;
- the Train example's dataset fingerprint;
- strict expected-failure reproductions of D2, D3 and D4.

No existing test was changed. The scikit-learn and SciPy cross-check of the metrics runs only in the manual release gate (and in the CI test file wherever scikit-learn happens to be installed). CI has no scikit-learn, and this PR adds no dependency, so in CI the metrics are checked against independent formulas only.

## Files

| Path | Contents |
| --- | --- |
| `packaging/check_scientific_validation.py` | The release gate: Studio side, ledger, Markdown and JSON output |
| `packaging/check_scientific_reference.py` | Independent upstream calculations, run in the provider interpreter; never imports Studio |
| `packaging/benchmark.py` | Hardware benchmark (`isd-studio-benchmark/1` JSON) and table renderer |
| `tests/scientific/` | CI subset and real-resource reproductions |
| `docs/development/validation/analysis/` | Lead 2 and lead 3 analyses |
| `docs/development/validation/results/` | Results of the run reported here |
| `docs/development/validation/discrepancies.md` | Discrepancies with reproduction, size, impact, blocker view, proposed fix and maintainer disposition |
