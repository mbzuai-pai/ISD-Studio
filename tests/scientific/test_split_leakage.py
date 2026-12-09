"""Split strategies against independent brute-force leakage counts (no model needed)."""

import random

import pytest

from isd_studio.bench import Strategy, dataset_fingerprint, split_records
from isd_studio.workspace import Record

from . import gate

GATE = gate.load()


def records(rows: list[dict[str, str]]) -> list[Record]:
    return [
        Record(
            id=r["id"],
            sequence=r["sequence"],
            target=r.get("label"),
            group=r.get("group"),
            split=r.get("split"),
        )
        for r in rows
    ]


def mutate(sequence: str, rate: float, rng: random.Random) -> str:
    return "".join(
        rng.choice([b for b in "ACGU" if b != base]) if rng.random() < rate else base
        for base in sequence
    )


@pytest.mark.parametrize("seed", range(0, 40, 3))
def test_group_split_never_separates_a_group(seed: int) -> None:
    rows = GATE.family_dataset(families=9 + seed % 5, members=1 + seed % 4, seed=seed)
    split = split_records(records(rows), strategy="group", seed=seed)
    assert GATE.leakage(rows, split["assignments"])["cross_partition_group_pairs"] == 0
    assert all(split["counts"].values())


@pytest.mark.parametrize("seed", range(0, 40, 3))
@pytest.mark.parametrize("threshold", [0.5, 0.8])
def test_similarity_split_keeps_every_qualifying_pair_together(
    seed: int, threshold: float
) -> None:
    rng = random.Random(seed)
    rows = []
    for i in range(30):
        root = "".join(rng.choice("ACGU") for _ in range(rng.randint(20, 60)))
        rows.append({"id": f"s{i}", "sequence": root})
        if i % 3 == 0:  # planted relatives, including chains of relatives
            rows.append({"id": f"s{i}-a", "sequence": mutate(root, 0.02, rng)})
            rows.append(
                {"id": f"s{i}-b", "sequence": mutate(rows[-1]["sequence"], 0.02, rng)}
            )
    split = split_records(
        records(rows), strategy="similarity", seed=seed, similarity_threshold=threshold
    )
    counts = GATE.leakage(rows, split["assignments"], threshold)
    assert counts["cross_partition_similar_pairs"] == 0


def test_predefined_split_is_honoured_and_aliases_map_to_validation() -> None:
    rows = GATE.family_dataset()
    split = split_records(records(rows), strategy="predefined")
    assert split["assignments"] == {r["id"]: r["split"] for r in rows}
    renamed = [
        {**r, "split": "val" if r["split"] == "validation" else r["split"]}
        for r in rows
    ]
    assert (
        split_records(records(renamed), strategy="predefined")["assignments"]
        == split["assignments"]
    )


@pytest.mark.parametrize("strategy", ["random", "group", "similarity"])
def test_generated_splits_are_reproducible_and_order_independent(
    strategy: Strategy,
) -> None:
    rows = GATE.family_dataset(seed=11)
    forward = split_records(records(rows), strategy=strategy, seed=5)
    backward = split_records(records(rows[::-1]), strategy=strategy, seed=5)
    assert forward == backward
    assert forward["dataset_fingerprint"] == dataset_fingerprint(records(rows))


def test_random_split_leaks_families_as_expected() -> None:
    # A control: the leakage counter detects the leakage the random strategy allows.
    rows = GATE.family_dataset()
    split = split_records(records(rows), strategy="random", seed=42)
    assert GATE.leakage(rows, split["assignments"])["cross_partition_group_pairs"] > 0


def test_train_example_fingerprint_matches_the_published_example() -> None:
    rows = [
        Record(id=i, sequence=s, target=t, group=None, split=p)
        for i, s, t, p in GATE.gc_dataset()
    ]
    # Published in examples/train/expected.json (PR #51) for the same generator and seed.
    assert dataset_fingerprint(rows) == (
        "sha256:0860b7c0c8c9710caef734f6ce3054b5c4b3d4549886fd3e2add6bcc1c197d4f"
    )


@pytest.mark.xfail(
    strict=True,
    reason="D3: default 3-mer Jaccard >= 0.8 links unrelated RNAs of 150 nt or more",
)
def test_default_similarity_rule_does_not_link_unrelated_long_rnas() -> None:
    rng = random.Random(3)
    rows = [
        {"id": f"u{i}", "sequence": "".join(rng.choice("ACGU") for _ in range(300))}
        for i in range(12)
    ]
    split = split_records(records(rows), strategy="similarity", seed=1)
    # Unrelated random sequences share no homology, so each should be its own component.
    assert len(set(split["assignments"].values())) == 3
    assert GATE.kmer_jaccard(rows[0]["sequence"], rows[1]["sequence"]) < 0.8


@pytest.mark.xfail(
    strict=True,
    reason="D3: default 3-mer Jaccard >= 0.8 misses 90%-identity relatives of tRNA length",
)
def test_default_similarity_rule_links_close_relatives_of_trna_length() -> None:
    rng = random.Random(5)
    pairs = []
    for _ in range(20):
        root = "".join(rng.choice("ACGU") for _ in range(76))
        pairs.append(GATE.kmer_jaccard(root, mutate(root, 0.10, rng)))
    # Relatives at 90% identity should be linked (and so kept in one partition).
    assert min(pairs) >= 0.8
