"""Reproducible record-level and group-preserving dataset splits."""

import hashlib
import json
import math
import random
from collections import Counter, defaultdict
from typing import Literal, TypedDict

from isd_studio.workspace import Record

Strategy = Literal["random", "group", "similarity", "predefined"]
PARTITIONS = ("train", "validation", "test")


class Split(TypedDict):
    assignments: dict[str, str]
    counts: dict[str, int]
    strategy: str
    seed: int
    dataset_fingerprint: str
    protocol: str


def dataset_fingerprint(rows: list[Record]) -> str:
    """Fingerprint model inputs, labels and split-relevant fields independently of row order."""
    digest = hashlib.sha256()
    for r in sorted(rows, key=lambda row: row["id"]):
        fields = [r["id"], r["sequence"], r["target"], r["group"], r["split"]]
        digest.update(
            json.dumps(fields, ensure_ascii=False, separators=(",", ":")).encode(
                "utf-8"
            )
            + b"\n"
        )
    return "sha256:" + digest.hexdigest()


def _similarity_groups(rows: list[Record], threshold: float, k: int) -> list[list[str]]:
    if not 0 < threshold <= 1 or k < 1:
        raise ValueError("Use a Jaccard threshold in (0, 1] and a positive k-mer size")
    parents = list(range(len(rows)))

    def root(i: int) -> int:
        while parents[i] != i:
            parents[i] = parents[parents[i]]
            i = parents[i]
        return i

    index: dict[str, list[int]] = defaultdict(list)
    sizes = []
    for i, record in enumerate(rows):
        sequence = record["sequence"].upper()
        words = {sequence[j : j + k] for j in range(max(1, len(sequence) - k + 1))}
        sizes.append(len(words))
        overlap: Counter[int] = Counter(j for word in words for j in index[word])
        for j, common in overlap.items():
            if common / (len(words) + sizes[j] - common) >= threshold:
                parents[root(j)] = root(i)
        for word in words:
            index[word].append(i)
    grouped: dict[int, list[str]] = defaultdict(list)
    for i, r in enumerate(rows):
        grouped[root(i)].append(r["id"])
    return list(grouped.values())


def split_records(
    rows: list[Record],
    *,
    strategy: Strategy = "random",
    seed: int = 42,
    train_fraction: float = 0.7,
    validation_fraction: float = 0.15,
    similarity_threshold: float = 0.8,
    kmer_size: int = 3,
) -> Split:
    rows = sorted(rows, key=lambda r: r["id"])
    if len({r["id"] for r in rows}) != len(rows):
        raise ValueError("Split assignments require unique record IDs")
    if strategy == "predefined":
        aliases = {"val": "validation", "valid": "validation"}
        assignments = {}
        for r in rows:
            label = (r["split"] or "").strip().lower()
            label = aliases.get(label, label)
            if label not in PARTITIONS:
                raise ValueError(
                    f"Record {r['id']!r} needs a train, validation or test split"
                )
            assignments[r["id"]] = label
        protocol = (
            "Predefined record assignments; val and valid are read as validation."
        )
    else:
        if (
            not 0 < train_fraction < 1
            or not 0 < validation_fraction < 1 - train_fraction
        ):
            raise ValueError(
                "Train and validation fractions must be positive and leave a test partition"
            )
        if strategy == "random":
            groups = [[r["id"]] for r in rows]
            detail = "Seeded record split"
        elif strategy == "group":
            by_group: dict[str, list[str]] = defaultdict(list)
            for r in rows:
                key = r["group"]
                if not key:
                    raise ValueError(f"Record {r['id']!r} has no group label")
                by_group[key].append(r["id"])
            groups = list(by_group.values())
            detail = "Whole groups assigned together"
        elif strategy == "similarity":
            groups = _similarity_groups(rows, similarity_threshold, kmer_size)
            detail = f"Connected components of upper-case {kmer_size}-mer set Jaccard >= {similarity_threshold:g}"
        else:
            raise ValueError(f"Unknown split strategy: {strategy}")
        if len(groups) < 3:
            raise ValueError(
                "At least three independent records or groups are needed for train/validation/test"
            )
        rng = random.Random(seed)
        rng.shuffle(groups)
        groups.sort(key=len, reverse=True)
        n = len(rows)
        train = max(1, min(n - 2, math.floor(n * train_fraction + 0.5)))
        val = max(1, min(n - train - 1, math.floor(n * validation_fraction + 0.5)))
        targets = {"train": train, "validation": val, "test": n - train - val}
        counts = {key: 0 for key in PARTITIONS}
        assignments = {}
        for i, group in enumerate(groups):
            empty = [key for key in PARTITIONS if counts[key] == 0]
            choices = empty if len(empty) == len(groups) - i else list(PARTITIONS)
            partition = max(choices, key=lambda key: targets[key] - counts[key])
            counts[partition] += len(group)
            assignments.update(dict.fromkeys(group, partition))
        protocol = f"{detail}; target fractions train={train_fraction:g}, validation={validation_fraction:g}, remainder test."
    counts = {key: sum(v == key for v in assignments.values()) for key in PARTITIONS}
    if not all(counts.values()):
        raise ValueError(
            "Training requires nonempty train, validation and test partitions"
        )
    return Split(
        assignments=assignments,
        counts=counts,
        strategy=strategy,
        seed=seed,
        dataset_fingerprint=dataset_fingerprint(rows),
        protocol=protocol,
    )
