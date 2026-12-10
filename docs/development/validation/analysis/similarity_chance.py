"""D3 fix: the aligned identity that unrelated RNAs reach by chance, by length.

For a shorter length m and a longer length n on a grid of lengths, 20 random RNAs of
length m are aligned (``isd_studio.similarity.infix_distances``) against 1,000 random
RNAs of length n: 20,000 pairs per cell. The chance level of a cell is the identity
that at least 1 pair in 1,000 reaches or exceeds (the 20th highest of 20,000). For
m = n both directions are aligned and the higher identity is kept, as the rule does.

The table is then made monotone, never lower for a shorter m or a longer n, so that a
lookup that rounds m down and n up to the grid is conservative. Studio warns when a
dataset's similarity threshold is at or below the chance level of a record's length
against the dataset's longest record (``isd_studio.similarity.chance_identity``, whose
table must equal the ``envelope`` written here; a test checks it).

    uv run --no-sync python docs/development/validation/analysis/similarity_chance.py \
        --output docs/development/validation/results/similarity_chance.json

It runs in Studio's interpreter and computes with no model and no PyTorch, so the MKL
first-call guard (D13) does not apply.
"""

import argparse
import json
import random
from pathlib import Path

from isd_studio import similarity

GRID = [10, 12, 15, 20, 25, 30, 40, 50, 60, 80, 100, 150, 200, 300, 500, 1_022]
PATTERNS, TEXTS = 20, 1_000
RANK = PATTERNS * TEXTS // 1_000  # the 20th highest: reached by 1 pair in 1,000


def rna(length: int, rng: random.Random) -> str:
    return "".join(rng.choice("ACGU") for _ in range(length))


def cell(m: int, n: int, rng: random.Random) -> float:
    patterns = [rna(m, rng) for _ in range(PATTERNS)]
    texts = [rna(n, rng) for _ in range(TEXTS)]
    rows = [similarity.infix_distances(p, texts) for p in patterns]
    if m == n:
        columns = [similarity.infix_distances(t, patterns) for t in texts]
        rows = [
            [min(d, columns[k][j]) for k, d in enumerate(row)]
            for j, row in enumerate(rows)
        ]
    identities = sorted(((m - d) / m for row in rows for d in row), reverse=True)
    return identities[RANK - 1]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    rng = random.Random(2027)
    raw = {(m, n): cell(m, n, rng) for m in GRID for n in GRID if n >= m}
    envelope = {
        (m, n): round(
            max(q for (a, b), q in raw.items() if a >= m and b <= n and a <= b), 4
        )
        for (m, n) in raw
    }
    report = {
        "grid": GRID,
        "pairs_per_cell": PATTERNS * TEXTS,
        "level": "identity reached or exceeded by at least 1 pair in 1,000",
        "raw": {f"{m},{n}": round(q, 4) for (m, n), q in raw.items()},
        "envelope": {f"{m},{n}": q for (m, n), q in envelope.items()},
    }
    text = json.dumps(report, indent=2) + "\n"
    if args.output:
        args.output.write_text(text)
    print(text)


if __name__ == "__main__":
    main()
