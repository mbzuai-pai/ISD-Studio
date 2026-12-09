"""Regenerate gc-content.csv, the synthetic dataset for the Train example.

Each sequence is random RNA of 20-40 nucleotides drawn with its own G+C probability,
so the panel spans GC fractions from about 0.1 to 0.9. The target is the exact
fraction of G and C in the sequence. Forty sequences are assigned to training, ten
to validation and ten to the held-out test set. The output is identical on every run.

    python examples/train/make_dataset.py
"""

import csv
import random
from pathlib import Path

SEED = 2026


def main() -> None:
    rng = random.Random(SEED)
    rows = []
    for i in range(60):
        length = rng.randint(20, 40)
        gc_probability = rng.uniform(0.1, 0.9)
        sequence = "".join(
            rng.choice("GC") if rng.random() < gc_probability else rng.choice("AU")
            for _ in range(length)
        )
        gc = sum(base in "GC" for base in sequence) / length
        rows.append([f"syn-{i + 1:02d}", sequence, f"{gc:.6f}"])
    splits = ["train"] * 40 + ["validation"] * 10 + ["test"] * 10
    rng.shuffle(splits)
    path = Path(__file__).with_name("gc-content.csv")
    with path.open("w", newline="", encoding="utf-8") as stream:
        writer = csv.writer(stream, lineterminator="\n")
        writer.writerow(["id", "sequence", "gc_fraction", "split"])
        for row, split in zip(rows, splits, strict=True):
            writer.writerow([*row, split])


if __name__ == "__main__":
    main()
