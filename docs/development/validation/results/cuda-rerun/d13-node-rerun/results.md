# Scientific validation results

- date: 2026-12-09
- hardware: x86_64, 48 cores, Linux 6.12.115-ql-generic-14-24
- studio: c60eca7
- studio python: 3.11.18
- provider: RiboLoop bd1ad93d, torch 2.9.1+cu128, transformers 4.57.6, Python 3.11.18
- accelerators: MPS False, CUDA True
- load average at start: 0.6 2.1 2.9
- duration: 0.6 min
- load average at end: 2.3 2.4 3.0

| Area | Checks | Pass | Fail | Known discrepancy | Characterisation | Not run | Not verified (allowed) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| embeddings | 4 | 4 | 0 | 0 | 0 | 0 | 0 |
| atlas | 14 | 14 | 0 | 0 | 0 | 0 | 0 |

## Checks that did not run

None.

## embeddings

| Check | Reference | Fixture | Tolerance | Measured | Status |
| --- | --- | --- | --- | --- | --- |
| 160M-Beta K=T5 nucleotide rows (cpu) | Upstream single-record forward, states 1..L (no CLS/EOS) | 6 records, 1–1022 nt, Studio batches of 4 | max abs 0.0002 (FP32; hidden states up to \|80\|, about 3e-6 relative) | max_abs 2.29e-05, max_rel 0.0989, max_value 79.8 | pass |
| 160M-Beta K=T5 sequence mean (cpu) | Mean of upstream single-record nucleotide states | 6 records, 1–1022 nt, Studio batches of 4 | max abs 0.0002 | max_abs 7.63e-06, max_rel 0.00844, max_value 79.8 | pass |
| 160M-Beta K=T5 pooling consistency (cpu) | Studio sequence vector = mean of Studio nucleotide rows | 6 records, 1–1022 nt, Studio batches of 4 | max abs 1e-5 | max_abs 7.63e-06, max_rel 6.55e-05, max_value 79.8 | pass |
| row manifest | Rows this area writes for the pinned resources and the chosen models, SAEs and devices | 1 models, 1 SAEs, devices cpu | exact count | expected 3 rows, found 3 | pass |

## atlas

| Check | Reference | Fixture | Tolerance | Measured | Status |
| --- | --- | --- | --- | --- | --- |
| RiboLoop-SAE-33M16X-T5 activations · trna (cpu) | Published infer_sae.py site_activations + encode (cpu, BF16 backbone) | trna (76 nt), feature 5361, call 0, head 0 | within the FP32 rounding bound at every position: 2·γ(n+1)·(\|x − b_dec\|·\|W_enc\| + \|b_enc\|), n = SAE input width, γ(m) = m·u/(1 − m·u), u = 2^-24; a TopK swap allowed only where the feature is within that bound of the selection boundary (D11) | max_abs 0, max_rel 0, max_value 93.5, max gap / bound 0, positions over bound 0, TopK boundary swaps 0 | pass |
| RiboLoop-SAE-33M16X-T5 attention · trna (cpu) | Hooked Q/K projections (+ split-half RoPE for Beta), scaled softmax over all tokens | trna (76 nt), feature 5361, call 0, head 0 | max abs 1e-05; call count = registry | max_abs 0, max_rel 0, max_value 0.073, calls 12, min row sum 0.906 | pass |
| RiboLoop-SAE-33M16X-T5 stage RMS · trna (cpu) | Forward hooks on the recurrent block / Prelude, Core and final norm | trna (76 nt), feature 5361, call 0, head 0, stages 0–6 | max abs 1e-05 | max_abs 0, max_rel 0, max_value 28 | pass |
| RiboLoop-SAE-33M16X-T5 coordinates · trna | 1-based nucleotide positions; 0-based call/head as requested | trna (76 nt), feature 5361, call 0, head 0 | exact | positions 1..76, call 0, head 0, attention 76×76 | pass |
| RiboLoop-SAE-33M16X-T5 activations · trna last call/head (cpu) | Published infer_sae.py site_activations + encode (cpu, BF16 backbone) | trna last call/head (76 nt), feature 5361, call 11, head 11 | within the FP32 rounding bound at every position: 2·γ(n+1)·(\|x − b_dec\|·\|W_enc\| + \|b_enc\|), n = SAE input width, γ(m) = m·u/(1 − m·u), u = 2^-24; a TopK swap allowed only where the feature is within that bound of the selection boundary (D11) | max_abs 0, max_rel 0, max_value 93.5, max gap / bound 0, positions over bound 0, TopK boundary swaps 0 | pass |
| RiboLoop-SAE-33M16X-T5 attention · trna last call/head (cpu) | Hooked Q/K projections (+ split-half RoPE for Beta), scaled softmax over all tokens | trna last call/head (76 nt), feature 5361, call 11, head 11 | max abs 1e-05; call count = registry | max_abs 0, max_rel 0, max_value 0.697, calls 12, min row sum 0.144 | pass |
| RiboLoop-SAE-33M16X-T5 stage RMS · trna last call/head (cpu) | Forward hooks on the recurrent block / Prelude, Core and final norm | trna last call/head (76 nt), feature 5361, call 11, head 11, stages 0–6 | max abs 1e-05 | max_abs 0, max_rel 0, max_value 28 | pass |
| RiboLoop-SAE-33M16X-T5 coordinates · trna last call/head | 1-based nucleotide positions; 0-based call/head as requested | trna last call/head (76 nt), feature 5361, call 11, head 11 | exact | positions 1..76, call 11, head 11, attention 76×76 | pass |
| RiboLoop-SAE-33M16X-T5 activations · 1,022 nt (cpu) | Published infer_sae.py site_activations + encode (cpu, BF16 backbone) | 1,022 nt (1022 nt), feature 7331, call 6, head 6 | within the FP32 rounding bound at every position: 2·γ(n+1)·(\|x − b_dec\|·\|W_enc\| + \|b_enc\|), n = SAE input width, γ(m) = m·u/(1 − m·u), u = 2^-24; a TopK swap allowed only where the feature is within that bound of the selection boundary (D11) | max_abs 0, max_rel 0, max_value 7.17, max gap / bound 0, positions over bound 0, TopK boundary swaps 0 | pass |
| RiboLoop-SAE-33M16X-T5 attention · 1,022 nt (cpu) | Hooked Q/K projections (+ split-half RoPE for Beta), scaled softmax over all tokens | 1,022 nt (1022 nt), feature 7331, call 6, head 6 | max abs 1e-05; call count = registry | max_abs 0, max_rel 0, max_value 0.0451, calls 12, min row sum 0.984 | pass |
| RiboLoop-SAE-33M16X-T5 stage RMS · 1,022 nt (cpu) | Forward hooks on the recurrent block / Prelude, Core and final norm | 1,022 nt (1022 nt), feature 7331, call 6, head 6, stages 0–6 | max abs 1e-05 | max_abs 0, max_rel 0, max_value 12.8 | pass |
| RiboLoop-SAE-33M16X-T5 coordinates · 1,022 nt | 1-based nucleotide positions; 0-based call/head as requested | 1,022 nt (1022 nt), feature 7331, call 6, head 6 | exact | positions 1..1022, call 6, head 6, attention 1022×1022 | pass |
| index ranges refused | Registry dimensions (10M16X: 10,240 features, 12 calls, 20 heads, stages 1–12) | feature = d_sae, call = calls, head = heads, stage 13, structure length | refused before inference | 5/5 refused | pass |
| row manifest | Rows this area writes for the pinned resources and the chosen models, SAEs and devices | 1 models, 1 SAEs, devices cpu | exact count | expected 13 rows, found 13 | pass |
