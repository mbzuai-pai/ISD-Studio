"""D3 fix: which pairs the similarity split links, for unrelated RNAs and for relatives.

Reproduces the validation report's D3 table for Studio's rule (aligned identity over the
shorter sequence >= 0.8, ``isd_studio/similarity.py``), next to the Studio 0.5 rule
(3-mer set Jaccard >= 0.8, re-implemented here because Studio no longer contains it).

Relatives at identity p are made from a random root of length L with exactly
k = round((1 - p) * L) edit operations: each is a substitution (probability 1/2) or an
insertion paired with a deletion at another random place (two operations), so the
relative also has length L and its aligned identity is at least p by construction.
A second table uses the report's own model, random substitution at rate 1 - p, whose
identity varies around p. Every Studio decision is checked against an independent
plain dynamic-programming identity (``packaging/check_scientific_validation.py``).

    uv run --no-sync python docs/development/validation/analysis/similarity_split.py \
        --output docs/development/validation/results/similarity_split.json

It runs in Studio's interpreter and computes with no model and no PyTorch, so the MKL
first-call guard (D13) does not apply.
"""

import argparse
import importlib.util
import json
import random
from pathlib import Path
from typing import Any

from isd_studio import similarity

ROOT = Path(__file__).parents[4]
LENGTHS = [40, 76, 150, 300, 600, 1_022]
IDENTITIES = [0.95, 0.90, 0.80]
PAIRS = 200
SHORT = [12, 16, 20, 25, 30, 40]


def gate() -> Any:
    path = ROOT / "packaging" / "check_scientific_validation.py"
    spec = importlib.util.spec_from_file_location("check_scientific_validation", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def kmer_jaccard(a: str, b: str, k: int = 3) -> float:
    """Studio 0.5's similarity measure on upper-case sequences."""
    sa = {a[i : i + k] for i in range(max(1, len(a) - k + 1))}
    sb = {b[i : i + k] for i in range(max(1, len(b) - k + 1))}
    return len(sa & sb) / len(sa | sb)


def random_rna(length: int, rng: random.Random) -> str:
    return "".join(rng.choice("ACGU") for _ in range(length))


def exact_relative(root: str, identity: float, rng: random.Random) -> str:
    seq = list(root)
    budget = round((1 - identity) * len(root))
    while budget > 0:
        if budget >= 2 and rng.random() < 0.5:
            del seq[rng.randrange(len(seq))]
            seq.insert(rng.randrange(len(seq) + 1), rng.choice("ACGU"))
            budget -= 2
        else:
            i = rng.randrange(len(seq))
            seq[i] = rng.choice([b for b in "ACGU" if b != seq[i]])
            budget -= 1
    return "".join(seq)


def substituted(root: str, identity: float, rng: random.Random) -> str:
    return "".join(
        rng.choice([b for b in "ACGU" if b != base])
        if rng.random() < 1 - identity
        else base
        for base in root
    )


def linked(a: str, b: str) -> bool:
    return len(similarity.components([a, b], 0.8)) == 1


def cell(pairs: list[tuple[str, str]], reference: Any) -> dict[str, float]:
    new = [linked(a, b) for a, b in pairs]
    truth = [reference.aligned_identity(a, b) >= 0.8 for a, b in pairs]
    if new != truth:
        raise AssertionError("Studio and the independent identity disagree")
    return {
        "identity_rule": sum(new) / len(pairs),
        "kmer_rule": sum(kmer_jaccard(a, b) >= 0.8 for a, b in pairs) / len(pairs),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    reference = gate()
    rng = random.Random(2026)
    tables: dict[str, Any] = {"exact_edits": {}, "random_substitution": {}}
    for length in LENGTHS:
        unrelated = [
            (random_rna(length, rng), random_rna(length, rng)) for _ in range(PAIRS)
        ]
        row = {"unrelated": cell(unrelated, reference)}
        sub_row = {"unrelated": row["unrelated"]}
        for p in IDENTITIES:
            roots = [random_rna(length, rng) for _ in range(PAIRS)]
            row[f"{p:.2f}"] = cell(
                [(r, exact_relative(r, p, rng)) for r in roots], reference
            )
            sub_row[f"{p:.2f}"] = cell(
                [(r, substituted(r, p, rng)) for r in roots], reference
            )
        tables["exact_edits"][str(length)] = row
        tables["random_substitution"][str(length)] = sub_row
        print(length, json.dumps(row), flush=True)
    chance: dict[str, dict[str, float]] = {}
    for partner in (300, 1_022):
        texts = [random_rna(partner, rng) for _ in range(PAIRS)]
        chance[str(partner)] = {}
        for short in SHORT:
            pairs = [(random_rna(short, rng), t) for t in texts for _ in range(10)]
            chance[str(partner)][str(short)] = sum(
                linked(a, b) for a, b in pairs
            ) / len(pairs)
        print(partner, json.dumps(chance[str(partner)]), flush=True)
    report = {
        "threshold": 0.8,
        "pairs_per_cell": PAIRS,
        "rule": f"{similarity.RULE}, version {similarity.RULE_VERSION}",
        "old_rule": "3-mer set Jaccard (Studio 0.5)",
        "tables": tables,
        "chance_links_short_against_long": {
            "pairs_per_cell": PAIRS * 10,
            "by_partner_length": chance,
        },
    }
    text = json.dumps(report, indent=2) + "\n"
    if args.output:
        args.output.write_text(text)
    else:
        print(text)


if __name__ == "__main__":
    main()
