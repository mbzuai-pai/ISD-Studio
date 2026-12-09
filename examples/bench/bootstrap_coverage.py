"""Simulate the coverage of the paired percentile bootstrap that comparison reports used to give.

Studio 0.5 labelled these intervals 95%. They have been replaced (validation finding D2); the
intervals and test Studio reports now, and their measured coverage, are in
docs/development/validation/analysis/comparison_methods.py.

Each simulated test set has n records. Regression errors of the two heads are correlated
Gaussians (sigma 1.0 and 1.2, correlation 0.7), so the true RMSE difference is 0.2.
Classification outcomes are correlated correct/incorrect indicators with accuracies 0.80 and
0.85, so the true accuracy difference is 0.05. Each set gets 1,000 paired resamples of
record indices, the 2.5th and 97.5th percentiles of the resampled difference form the
interval, as Studio 0.5's `isd_studio.reports._bootstrap` did, and the script counts how often that
interval contains the true difference.

    uv run --no-project --with numpy python examples/bench/bootstrap_coverage.py
"""

import numpy as np

SETS, REPLICATES = 2000, 1000


def main() -> None:
    rng = np.random.default_rng(1)
    print("units  RMSE difference  accuracy difference  (nominal 0.95)")
    for n in [5, 10, 30, 100]:
        rmse_hits = accuracy_hits = 0
        for _ in range(SETS):
            z1, z2 = rng.standard_normal(n), rng.standard_normal(n)
            error_a, error_b = z1, 1.2 * (0.7 * z1 + np.sqrt(1 - 0.49) * z2)
            idx = rng.integers(0, n, size=(REPLICATES, n))
            rmse = np.sqrt((error_b[idx] ** 2).mean(1)) - np.sqrt(
                (error_a[idx] ** 2).mean(1)
            )
            low, high = np.percentile(rmse, [2.5, 97.5])
            rmse_hits += low <= 0.2 <= high
            u = rng.random(n)
            correct_a = (u < 0.80).astype(float)
            correct_b = (u < 0.85).astype(float)
            redraw = rng.random(n) < 0.2
            correct_b[redraw] = rng.random(redraw.sum()) < 0.85
            accuracy = correct_b[idx].mean(1) - correct_a[idx].mean(1)
            low, high = np.percentile(accuracy, [2.5, 97.5])
            accuracy_hits += low <= 0.05 <= high
        print(f"{n:5d}  {rmse_hits / SETS:15.3f}  {accuracy_hits / SETS:19.3f}")


if __name__ == "__main__":
    main()
