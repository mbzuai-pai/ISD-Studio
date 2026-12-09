"""Split strategies against independent brute-force leakage counts (no model needed)."""

import random

import pytest

from isd_studio import similarity
from isd_studio.bench import (
    Strategy,
    _similarity_groups,
    dataset_fingerprint,
    split_records,
)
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
@pytest.mark.parametrize("threshold", [0.8, 0.9])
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


def test_default_similarity_rule_does_not_link_unrelated_long_rnas() -> None:
    rng = random.Random(3)
    rows = [
        {"id": f"u{i}", "sequence": "".join(rng.choice("ACGU") for _ in range(300))}
        for i in range(12)
    ]
    # Unrelated random sequences share no homology: each should be its own component.
    components = _similarity_groups(records(rows), 0.8)
    assert len(components) == len(rows)


def test_default_similarity_split_keeps_close_relatives_of_trna_length_together() -> (
    None
):
    rng = random.Random(5)
    rows = []
    for i in range(20):
        root = "".join(rng.choice("ACGU") for _ in range(76))
        rows.append({"id": f"r{i}", "sequence": root})
        rows.append({"id": f"r{i}-m", "sequence": mutate(root, 0.10, rng)})
    split = split_records(records(rows), strategy="similarity", seed=1)
    # Relatives at 90% identity belong in the same partition.
    separated = sum(
        split["assignments"][f"r{i}"] != split["assignments"][f"r{i}-m"]
        for i in range(20)
    )
    assert separated == 0


def edited(sequence: str, rate: float, rng: random.Random) -> str:
    out = []
    for base in sequence:
        r = rng.random()
        if r < rate / 3:
            continue  # deletion
        if r < 2 * rate / 3:
            out.append(rng.choice("ACGU"))  # insertion
        elif r < rate:
            base = rng.choice([b for b in "ACGU" if b != base])
        out.append(base)
    return "".join(out) or "A"


@pytest.mark.parametrize("seed", range(4))
def test_identity_and_components_match_an_independent_dynamic_program(
    seed: int,
) -> None:
    rng = random.Random(seed)
    for _ in range(25):
        seqs: list[str] = []
        while len(seqs) < 8:
            kind = rng.random()
            if kind < 0.4 or not seqs:
                length = rng.randint(1, 90)
                seqs.append("".join(rng.choice("ACGUNTacguRY") for _ in range(length)))
            elif kind < 0.7:
                seqs.append(edited(rng.choice(seqs), rng.choice([0.05, 0.1, 0.2]), rng))
            else:
                parent = rng.choice(seqs)
                start = rng.randint(0, len(parent) - 1)
                seqs.append(
                    edited(
                        parent[start : rng.randint(start + 1, len(parent))], 0.1, rng
                    )
                )
        threshold = rng.choice([0.6, 0.7, 0.75, 0.8, 0.85, 0.9, 1.0])
        parent_of = list(range(len(seqs)))

        def root(i: int, parent_of: list[int] = parent_of) -> int:
            while parent_of[i] != i:
                i = parent_of[i]
            return i

        for i in range(len(seqs)):
            for j in range(i + 1, len(seqs)):
                expected = GATE.aligned_identity(seqs[i], seqs[j])
                assert similarity.identity(seqs[i], seqs[j]) == pytest.approx(
                    expected, abs=1e-12
                )
                if expected >= threshold:
                    parent_of[root(j)] = root(i)
        brute = sorted(
            sorted(i for i in range(len(seqs)) if root(i) == r)
            for r in {root(i) for i in range(len(seqs))}
        )
        assert sorted(similarity.components(seqs, threshold)) == brute
