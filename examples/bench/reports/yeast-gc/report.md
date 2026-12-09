# Held-out probe comparison

Evaluated 5 / 5 eligible held-out records, paired by ID and target. Excluded: 0. Generated 2026-12-09 UTC.

Dataset fingerprint: `sha256:a01d19ab43ca5893474d5cb18aed47ae98916133c53c4805e6d64c23bfb7b9e9`. Reference: job 5.

![Point estimates and paired differences](figure.svg)

RMSE: lower is better. Differences are candidate minus reference. The analysis unit is the record: the 5 held-out records are treated as independent. Each trained head is treated as fixed: the intervals and tests reflect which records happened to be held out, not variation from retraining with other seeds or training data. Each difference is tested with a two-sided paired sign-flip test of the summed per-unit difference in squared error: under the null hypothesis that the two heads are exchangeable within each unit, each unit's difference is equally likely to be positive or negative. Its p-values count every sign pattern of the units that differ (exact). The test relies only on that exchangeability, not on how heavy the tails of the errors are. Intervals are reported, and labelled with a confidence level, only as far as a simulation of Studio's own methods supports, by the effective number of units: Gaussian and t5 errors, per record and per unit; 5 to 1,501 units of 1 to 418 records, with intra-class correlation 0.05 to 0.9: units of equal size, of 1 to 7 records, of log-normal sizes, one unit of 100 records among small ones, or a few units of 10 to 100 records among single records. Outside these conditions their coverage is unknown. The RMSE intervals assume that no small set of records or units dominates the squared error, as when squared errors have finite variance; with heavier tails they cover less, and no interval for a mean can guarantee its coverage without such an assumption (Bahadur and Savage, 1956). Jobs 5 and 7 used a similarity split saved without the unit of each record, so the held-out records are analysed as independent units: when held-out records are related, the intervals are too narrow and the test finds differences too often. RMSE intervals for each head are not reported: in that simulation, the leave-one-unit-out jackknife t interval for the log mean squared error contained the true value in as few as 86.7% of test sets with 5 or more effective units; the paired sign-flip test still applies to the differences. Intervals for the differences are approximate: in that simulation, the leave-one-unit-out jackknife t interval contained the true value in 92.1–95.6% of test sets with 5 or more effective units, so no confidence level is claimed. The sign-flip test cannot give a p-value below 0.05 for job 7 (5 units differ, smallest possible p 0.0625).

| Job | Candidate | RMSE | Interval | Difference | Approximate interval | p (sign-flip) | n |
| ---: | --- | ---: | --- | ---: | --- | ---: | ---: |
| 5 | regression linear | 0.0636334 | not reported | reference |  |  | 5 |
| 7 | regression mlp | 0.0751935 | not reported | 0.0115601 | [-0.118912, 0.142033] | 0.75 | 5 |

| Job | Candidate | Backbone revision | Split | Metric | Value | n |
| ---: | --- | --- | --- | --- | ---: | ---: |
| 5 | regression linear | 10M-Alpha `f45fbee7d60a139f7f0a608054e63feb89fb1727` | similarity, seed 47: Connected components of upper-case 3-mer set Jaccard &gt;= 0.8; target fractions train=0.58, validation=0.21, remainder test. | mae | 0.0467341 | 5 |
| 5 | regression linear | 10M-Alpha `f45fbee7d60a139f7f0a608054e63feb89fb1727` | similarity, seed 47: Connected components of upper-case 3-mer set Jaccard &gt;= 0.8; target fractions train=0.58, validation=0.21, remainder test. | rmse | 0.0636334 | 5 |
| 5 | regression linear | 10M-Alpha `f45fbee7d60a139f7f0a608054e63feb89fb1727` | similarity, seed 47: Connected components of upper-case 3-mer set Jaccard &gt;= 0.8; target fractions train=0.58, validation=0.21, remainder test. | r2 | 0.767595 | 5 |
| 5 | regression linear | 10M-Alpha `f45fbee7d60a139f7f0a608054e63feb89fb1727` | similarity, seed 47: Connected components of upper-case 3-mer set Jaccard &gt;= 0.8; target fractions train=0.58, validation=0.21, remainder test. | spearman | 0.9 | 5 |
| 7 | regression mlp | 10M-Alpha `f45fbee7d60a139f7f0a608054e63feb89fb1727` | similarity, seed 47: Connected components of upper-case 3-mer set Jaccard &gt;= 0.8; target fractions train=0.58, validation=0.21, remainder test. | mae | 0.0576954 | 5 |
| 7 | regression mlp | 10M-Alpha `f45fbee7d60a139f7f0a608054e63feb89fb1727` | similarity, seed 47: Connected components of upper-case 3-mer set Jaccard &gt;= 0.8; target fractions train=0.58, validation=0.21, remainder test. | rmse | 0.0751935 | 5 |
| 7 | regression mlp | 10M-Alpha `f45fbee7d60a139f7f0a608054e63feb89fb1727` | similarity, seed 47: Connected components of upper-case 3-mer set Jaccard &gt;= 0.8; target fractions train=0.58, validation=0.21, remainder test. | r2 | 0.675484 | 5 |
| 7 | regression mlp | 10M-Alpha `f45fbee7d60a139f7f0a608054e63feb89fb1727` | similarity, seed 47: Connected components of upper-case 3-mer set Jaccard &gt;= 0.8; target fractions train=0.58, validation=0.21, remainder test. | spearman | 1 | 5 |

[Paired predictions](predictions.csv) · [Full metrics, split assignments and run parameters](metrics.json)
