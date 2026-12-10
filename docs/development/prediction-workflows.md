# Local RNA prediction workflows

Select a model, workflow and a released training seed from the model workspace. Run its displayed setup command to obtain the required local resources. Studio submits a `models.predict` job against the same local engine for one or more inputs. Each input supplies a unique ID and RNA sequence. The JSON result preserves their order, IDs and normalized sequences, the checkpoint and head revisions, the provider runtime revision, device, training seed, applied depth, the backbone precision (`precision`, `precision_source`, `declared_precision`) and `warnings`.

| Workflow | Released resource | Input and output |
| --- | --- | --- |
| `rna_classification` | `function/ncrna_class` | One ncRNA; 13 labeled class probabilities. The training data had 42–500 nt RNAs. |
| `secondary_structure` | `structure/bprna` | Up to 499 nt; a symmetric L×L base-pair probability matrix and 1-based upper-triangle candidate pairs above the released head's threshold. These candidates can compete for the same partner. The diagonal is 0: a nucleotide cannot pair with itself (see below). |
| `mutation_effect` | The checkpoint's masked language-model head | Up to 1,022 nt and explicit single-base substitutions; masked log probability of the supplied alternate base minus that of the supplied reference. Positions start at one. Each substitution uses the original input as context. |
| `rna_protein_binding` | `interaction/rbp/PUM2_K562` | A 100-nt human transcript window; labeled probabilities of bound and unbound classes for PUM2 in K562. |
| `molecular_interface` | `interaction/interface` | An RNA chain up to 1,022 nt; independent sigmoid contact probabilities for protein, nucleic acid, ion and ligand per nucleotide. |

**Self-pairs.** Each diagonal entry of `pair_probabilities` is exactly 0. This is a structural zero, not a missing value: a nucleotide cannot pair with itself. The released head sets the self-pair logit to 0 instead of excluding it, so the head's sigmoid alone would report 0.5 there, which Studio returned before v1.0. Candidate pairs never included the diagonal and are unchanged. When summing a row to estimate how likely a nucleotide is to be paired, sum the off-diagonal entries; the diagonal adds nothing.

**Backbone precision.** A head card can declare the precision of the hidden states its head was trained and evaluated on (`input.precision`). In the pinned head catalog, the 160M-Beta ncRNA classification, secondary-structure and PUM2 heads declare `bfloat16`. Every other head declares `float32` or nothing and runs at FP32, as does mutation scoring; their outputs did not change.

- **Defaults.** Studio runs the three BF16 heads at BF16 on an accelerator (MPS or CUDA) and at FP32 on CPU. On CUDA it was measured on one GPU model, an NVIDIA RTX 5000 Ada ([validation re-run](validation/README.md#re-run-at-63s-head-c60eca7)):
  - the three heads equal upstream BF16 on the same GPU exactly;
  - CPU and CUDA agree to at most 2.8e-6 at FP32, and differ at BF16 by up to 0.0086 (ncRNA), 0.020 (structure) and 0.0083 (PUM2);
  - one record per pass at BF16 takes 1.03 times the per-record time of FP32 in fours for PUM2, and 0.30 times for ncRNA (300 records).

  On CPU, BF16's speed depends on the processor: these heads ran 1.8–9 times slower at BF16 on an Apple M4 Max, while the backbone ran 2.0–2.7 times faster on an Intel Xeon w7-2495X. BF16 results also differ between CPU and GPU about as much as BF16 differs from FP32. The two switches are `FOLLOW_HEAD_CARD` (accelerators) and `FOLLOW_HEAD_CARD_ON_CPU` in `providers/predictions.py`.
- **Requests.** A head can run at float32 or at the precision its card declares. The optional `precision` parameter (`"float32"` or `"bfloat16"`) chooses between the two; mutation scoring runs at float32 only. Any other combination is refused before inference, as is a requested precision the device cannot compute.
- **Fallback.** When the default is reduced precision and the device cannot compute at it (for example MPS on an older macOS), the worker runs float32 instead of failing and reports the fallback. A requested precision never falls back.
- **Listings.** `GET /models/workflows` (each entry of `workflows`) and `GET /models/heads` (each entry of `heads`) carry `declared_precision`, the card's value. It is null when the card declares none or is not downloaded yet (`ready: false`). The SDK's `workflows()` and `heads()` and the CLI's `workflows` and `heads` commands return the same JSON.
- **Provenance.** Each result records `precision`, `precision_source` (`default`, `requested` or `fallback`) and `declared_precision` (the card's value, or null). When the precision used differs from the card's, `warnings` holds one sentence saying why (CPU default, request or fallback); otherwise it is empty.
- **Batching.** At FP32, up to four records share a forward pass, in input order; that moves a record's outputs by about 2e-5 at most. At reduced precision, each record runs in its own pass (`models_worker.batches`), so its output equals the upstream BF16 result for that record alone on the same device. Padding a record to a longer neighbour moved its BF16 probabilities by up to 0.04 (D8). Records of equal length, which this change first let share a BF16 pass, still moved each other's outputs by up to 0.009 on Linux CPU and CUDA, though not on the Apple M4 Max (validation finding D10). One record per pass costs throughput on MPS: for 16 records, with the backbone loaded once, BF16 ran 0.9–1.7 times as long as FP32 batches of four, and 1.1–2.1 times as long as BF16 batches of four (the PUM2 head, at 100 nt, gained most from batching).
- **Float32 without TF32.** By default PyTorch lets cuDNN run float32 convolutions and recurrent layers in TF32 on NVIDIA GPUs. That moved the FP32 structure (pair ResNet) and interface (BiGRU) heads by up to 8.6e-4 from CPU and changed one candidate pair; with TF32 disabled through NVIDIA's `NVIDIA_TF32_OVERRIDE=0`, they agreed to 1.2e-5 (validation finding D9). The prediction, embedding and probe workers now turn TF32 off for cuDNN and for CUDA matrix multiplication before loading any model, through one function, `providers/strict_float32.py`. There is no option to turn it back on. The flags change nothing on CPU or MPS; on CUDA they have not yet been run.
- **One small MKL call first.** Where PyTorch uses Intel MKL, `sin`, `cos`, `exp`, `log`, `tanh`, `sqrt`, `erf` and other element-wise functions go to MKL's vector math library, one call per thread for each share of at least 2,048 elements. When such a call was a process's first use of MKL and ran on several threads, one thread's share sometimes came back at MKL's reduced accuracy: errors up to 1.5e-4 where the normal error is at most 2.4e-7, in about 0.7% of fresh processes on two Linux Xeon nodes (validation finding D13). The Beta checkpoints build their rotary tables with `cos` and `sin` at the start of every forward pass, so their first MKL call is that one. Every process that computes with a model now first computes `sin` of 1,000 float32 values, which PyTorch runs on the calling thread, and discards it, through one function, `providers/mkl_first_call.py`: the prediction, embedding, probe and Atlas workers, and the scripts under `packaging/` that run in the provider's interpreter, including the gate's reference. In the validation worker's measurement, 0 of 1,200 fresh processes that made this call first deviated. It runs on every platform and device. `tests/test_mkl_first_call.py` finds every file under `src/isd_studio` and `packaging` that imports PyTorch or RiboLoop, and fails unless it applies the guard before anything else uses them or is listed as exempt with a reason. The fault was not seen on the Mac, whose PyTorch has no MKL; whether other machines show it is not yet known.
- **Effect sizes** on the validation fixtures. BF16 against FP32 on one device moves probabilities by up to about 0.02, and 20 candidate pairs cross 0.5. BF16 on CPU against MPS also differs by up to 0.02, with 18 pairs crossing. At FP32, CPU and MPS agree to 4e-6.

The CPU timings are in the [validation report](validation/README.md#cost-of-following-the-head-cards-bf16-d8).

Pretrained Alpha heads require K=12. Beta models use fixed T=5. Classification, secondary structure and PUM2 heads support seeds 42–46 and default here to 44. The interface heads use seeds 0–4 and default to 0. Mutation scoring uses no downloaded task head or training seed. The first-party app calls upstream inference in the isolated provider environment and exports model estimates. Binding classes and substitution scores require experimental validation for biological interpretation.

For example, submit these job parameters for an explicit substitution:

```json
{"model":"10M-Alpha","workflow":"mutation_effect","records":[{"id":"example","sequence":"GAUUCG","variants":[{"position":1,"ref":"G","alt":"A"}]}]}
```

## Scientific reference

For CPU reproduction, install the 10M Alpha checkpoint, its pinned head catalog and the four task heads listed above (the default seed of each Studio workflow). Run `uv run --extra runtime python packaging/check_prediction_workflows.py`. The validation uses the 76-nt yeast tRNA-Phe sequence (PDB 1EHZ) and its 42-nt prefix, including a supplied G1A substitution. PUM2 uses 100-nt windows of human NORAD, RefSeq NR_027451.2 bases 2,601–2,700 and 2,701–2,800. These examples check numerical agreement rather than biological accuracy.

The script runs both the single-record and two-record engine paths, checks their ID mappings and settings, and compares every score, class label and pair index with separate single-sequence upstream forwards. The reference calls the frozen encoder, raw trained networks and the head's prescribed activation directly. For substitutions it compares raw masked alternate and reference logits. The reference sets the self-pair diagonal of the structure map to 0, as Studio does. The maximum absolute float32 tolerance is 2e-4. See the [model collection](https://huggingface.co/collections/mbzuai-pai-lab/riboloop-foundation-models-6b0728d48b18b4207d600c42) and [upstream head card](https://huggingface.co/mbzuai-pai-lab/RiboLoop-Heads/blob/f3be8025793b921be24a522f036cdd4b0e88faf9/README.md) for resource provenance.


The following CPU reference observations used 10M Alpha at K=12. Each row was also run as a two-record batch. The maximum error is taken over both runs and all output scores. Use `--output-directory DIR` to save and validate each JSON export.

| Workflow | Output for the first reference record | Maximum absolute error |
| --- | --- | ---: |
| ncRNA classification | Yeast tRNA-Phe ranked tRNA first, 0.99999535. | 8.74e-11 |
| Secondary structure | The 76×76 pair map contains 22 upper-triangle candidates above 0.5; its diagonal is 0. | 1.40e-6 |
| Mutation effect | G1A in the same tRNA had masked log odds −6.755092. | 0 |
| PUM2 binding | NORAD 2,601–2,700 scored 0.981156 for the bound class. | 1.20e-7 |
| Molecular interface | The 76×4 table began with protein/nucleic-acid/ion/ligand scores 0.88744/0.27787/0.22368/0.00739. | 2.18e-6 |
