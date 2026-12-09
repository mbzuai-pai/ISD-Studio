# Local RNA prediction workflows

Select a model, workflow and a released training seed from the model workspace. Run its displayed setup command to obtain the required local resources. Studio submits a `models.predict` job against the same local engine for one or more inputs. Each input supplies a unique ID and RNA sequence. The JSON result preserves their order, IDs and normalized sequences, the checkpoint and head revisions, the provider runtime revision, device, training seed and applied depth.

| Workflow | Released resource | Input and output |
| --- | --- | --- |
| `rna_classification` | `function/ncrna_class` | One ncRNA; 13 labeled class probabilities. The training data had 42–500 nt RNAs. |
| `secondary_structure` | `structure/bprna` | Up to 499 nt; a symmetric L×L base-pair probability matrix and 1-based upper-triangle candidate pairs above the released head's threshold. These candidates can compete for the same partner. The diagonal is 0: a nucleotide cannot pair with itself (see below). |
| `mutation_effect` | The checkpoint's masked language-model head | Up to 1,022 nt and explicit single-base substitutions; masked log probability of the supplied alternate base minus that of the supplied reference. Positions start at one. Each substitution uses the original input as context. |
| `rna_protein_binding` | `interaction/rbp/PUM2_K562` | A 100-nt human transcript window; labeled probabilities of bound and unbound classes for PUM2 in K562. |
| `molecular_interface` | `interaction/interface` | An RNA chain up to 1,022 nt; independent sigmoid contact probabilities for protein, nucleic acid, ion and ligand per nucleotide. |

**Self-pairs.** Each diagonal entry of `pair_probabilities` is exactly 0. This is a structural zero, not a missing value: a nucleotide cannot pair with itself. The released head sets the self-pair logit to 0 instead of excluding it, so the head's sigmoid alone would report 0.5 there, which Studio returned before v1.0. Candidate pairs never included the diagonal and are unchanged. When summing a row to estimate how likely a nucleotide is to be paired, sum the off-diagonal entries; the diagonal adds nothing.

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
