"""Reproducible record-level and group-preserving dataset splits."""

import hashlib
import json
import math
import random
from collections import Counter, defaultdict
from collections.abc import Callable
from typing import Literal, NotRequired, TypedDict

from isd_studio import similarity
from isd_studio.workspace import Record

Strategy = Literal["random", "group", "similarity", "predefined"]
PARTITIONS = ("train", "validation", "test")
GROUP_RULE = "imported group label"
# A split whose largest unit holds more than this share of the records is refused
# (similarity) or flagged (group). See docs/development/bench-probes.md.
LARGEST_UNIT_SHARE = 0.5


class Units(TypedDict):
    """What a generated split keeps together.

    ``record_unit`` maps every record ID to its unit's number. Units are numbered
    0, 1, ... in the order of their first record by ID: the imported group label's
    unit for a group split, the connected component for a similarity split.
    Splits saved before this field existed do not have it.
    """

    rule: str
    rule_version: NotRequired[int]
    threshold: NotRequired[float]
    count: int
    largest: int
    sizes: dict[str, int]
    record_unit: dict[str, int]


class Split(TypedDict):
    assignments: dict[str, str]
    counts: dict[str, int]
    strategy: str
    seed: int
    dataset_fingerprint: str
    protocol: str
    units: NotRequired[Units]
    warnings: NotRequired[list[str]]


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


def _similarity_groups(
    rows: list[Record],
    threshold: float,
    work_limit: int | None = None,
    checkpoint: Callable[[float], None] | None = None,
) -> list[list[str]]:
    """Record IDs grouped by connected components of aligned identity >= threshold."""
    found = similarity.components(
        [r["sequence"] for r in rows],
        threshold,
        work_limit=work_limit,
        checkpoint=checkpoint,
    )
    return [[rows[i]["id"] for i in component] for component in found]


def _units(groups: list[list[str]], rule: str) -> Units:
    """Summarise units listed in the order of their first record by ID."""
    sizes = Counter(len(g) for g in groups)
    return Units(
        rule=rule,
        count=len(groups),
        largest=max(sizes, default=0),
        sizes={str(size): sizes[size] for size in sorted(sizes, reverse=True)},
        record_unit=dict(
            sorted(
                (record, number)
                for number, group in enumerate(groups)
                for record in group
            )
        ),
    )


def _chance_warning(rows: list[Record], threshold: float) -> list[str]:
    """Records whose length makes chance links likely at this threshold."""
    lengths = [len(r["sequence"]) for r in rows]
    if not lengths:
        return []
    longest = max(lengths)
    at_risk = [
        n for n in lengths if similarity.chance_identity(n, longest) >= threshold
    ]
    if not at_risk:
        return []
    return [
        (
            f"At aligned identity >= {float(threshold)!r}, {len(at_risk)} of {len(rows)} "
            f"records ({min(at_risk)}-{max(at_risk)} nt) can be linked by chance to an "
            f"unrelated RNA of up to {longest} nt: among random RNAs of these lengths, at "
            "least 1 pair in 1,000 reaches this identity. Chance links can join unrelated "
            "records. Raise similarity_threshold, or use the group split with family or "
            "Rfam labels."
        )
    ]


def split_records(
    rows: list[Record],
    *,
    strategy: Strategy = "random",
    seed: int = 42,
    train_fraction: float = 0.7,
    validation_fraction: float = 0.15,
    similarity_threshold: float = 0.8,
    kmer_size: int | None = None,
    similarity_work_limit: int | None = None,
    checkpoint: Callable[[float], None] | None = None,
) -> Split:
    """Assign every record to train, validation or test.

    ``kmer_size`` is accepted for requests written for Studio 0.5 and ignored: the
    similarity split links records by aligned identity (see ``similarity``).
    ``similarity_work_limit`` bounds that alignment, in DP cells
    (default ``similarity.MAX_ALIGNMENT_WORK``). ``checkpoint`` receives the
    fraction of the alignment done and may raise to stop it.
    """
    rows = sorted(rows, key=lambda r: r["id"])
    if len({r["id"] for r in rows}) != len(rows):
        raise ValueError("Split assignments require unique record IDs")
    units: Units | None = None
    warnings: list[str] = []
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
            units = _units(groups, GROUP_RULE)
            name, largest = max(
                by_group.items(), key=lambda item: len(item[1]), default=("", [])
            )
            if len(largest) > LARGEST_UNIT_SHARE * len(rows):
                warnings.append(
                    f"Group {name!r} holds {len(largest)} of {len(rows)} records, so the "
                    "validation and test records come almost entirely from the other "
                    "groups and their metrics say little about this one."
                )
        elif strategy == "similarity":
            groups = _similarity_groups(
                rows, similarity_threshold, similarity_work_limit, checkpoint
            )
            units = _units(groups, similarity.RULE)
            units["rule_version"] = similarity.RULE_VERSION
            units["threshold"] = similarity_threshold
            chance = _chance_warning(rows, similarity_threshold)
            if units["largest"] > LARGEST_UNIT_SHARE * len(rows):
                raise ValueError(
                    " ".join(
                        [
                            (
                                f"{units['largest']} of {len(rows)} records form one component "
                                f"at aligned identity >= {float(similarity_threshold)!r}, so the "
                                "held-out partitions could only come from the remaining "
                                "minority. Use the group split with family or Rfam labels, or "
                                "raise similarity_threshold."
                            ),
                            *chance,
                        ]
                    )
                )
            warnings += chance
            if kmer_size is not None:
                warnings.append(
                    "kmer_size is ignored: the similarity split links records by aligned "
                    "identity, not by shared k-mers."
                )
            detail = (
                f"Connected components of {similarity.RULE} >= {float(similarity_threshold)!r} "
                f"(semi-global edit distance, rule version {similarity.RULE_VERSION}): "
                f"{units['count']} components, largest {units['largest']} of {len(rows)} records"
            )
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
    split = Split(
        assignments=assignments,
        counts=counts,
        strategy=strategy,
        seed=seed,
        dataset_fingerprint=dataset_fingerprint(rows),
        protocol=protocol,
    )
    if units is not None:
        split["units"] = units
    if warnings:
        split["warnings"] = warnings
    return split
