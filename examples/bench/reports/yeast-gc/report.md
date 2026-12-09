# Held-out probe comparison

Evaluated 5 / 5 eligible held-out records, paired by ID and target. Excluded: 0. Generated 2026-12-08 UTC.

Dataset fingerprint: `sha256:a01d19ab43ca5893474d5cb18aed47ae98916133c53c4805e6d64c23bfb7b9e9`. Reference: job 5.

![Point estimates and paired differences](figure.svg)

RMSE: lower is better. Differences are candidate minus reference. Intervals are the 2.5th and 97.5th percentiles of 1,000 paired bootstrap replicates. Each replicate resamples the 5 held-out record units with replacement and draws the same units for every candidate (seed 42). The intervals treat each trained head as fixed: they reflect which records happened to be held out, not variation from retraining with other seeds or training data. Records are resampled independently, ignoring any shared group or sequence similarity among them. With fewer than 30 units, percentile intervals are too narrow and can collapse to a single value. Treat them as indicative only, not as evidence that the candidates differ or agree.

| Job | Candidate | RMSE | 95% interval | Difference | 95% interval | n |
| ---: | --- | ---: | --- | ---: | --- | ---: |
| 5 | regression linear | 0.0636334 | [0.0142037, 0.0945273] | reference |  | 5 |
| 7 | regression mlp | 0.0751935 | [0.0221506, 0.115997] | 0.0115601 | [-0.062141, 0.0924888] | 5 |

| Job | Candidate | Backbone revision | Split / seed | Metric | Value | n |
| ---: | --- | --- | --- | --- | ---: | ---: |
| 5 | regression linear | 10M-Alpha `f45fbee7d60a139f7f0a608054e63feb89fb1727` | similarity / 47 | mae | 0.0467341 | 5 |
| 5 | regression linear | 10M-Alpha `f45fbee7d60a139f7f0a608054e63feb89fb1727` | similarity / 47 | rmse | 0.0636334 | 5 |
| 5 | regression linear | 10M-Alpha `f45fbee7d60a139f7f0a608054e63feb89fb1727` | similarity / 47 | r2 | 0.767595 | 5 |
| 5 | regression linear | 10M-Alpha `f45fbee7d60a139f7f0a608054e63feb89fb1727` | similarity / 47 | spearman | 0.9 | 5 |
| 7 | regression mlp | 10M-Alpha `f45fbee7d60a139f7f0a608054e63feb89fb1727` | similarity / 47 | mae | 0.0576954 | 5 |
| 7 | regression mlp | 10M-Alpha `f45fbee7d60a139f7f0a608054e63feb89fb1727` | similarity / 47 | rmse | 0.0751935 | 5 |
| 7 | regression mlp | 10M-Alpha `f45fbee7d60a139f7f0a608054e63feb89fb1727` | similarity / 47 | r2 | 0.675484 | 5 |
| 7 | regression mlp | 10M-Alpha `f45fbee7d60a139f7f0a608054e63feb89fb1727` | similarity / 47 | spearman | 1 | 5 |

[Paired predictions](predictions.csv) · [Full metrics, split assignments and run parameters](metrics.json)
