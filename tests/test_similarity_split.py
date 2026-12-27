"""The similarity split's identity rule, its guards, and requests and results from Studio 0.5."""

import importlib.util
import json
import random
import time
from collections import Counter
from pathlib import Path
from typing import Any, cast

import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from isd_studio import bench_api, reports, similarity, workspace
from isd_studio.bench import Strategy, split_records
from isd_studio.core.provider import JsonValue
from isd_studio.jobs import JobContext, Jobs
from isd_studio.workspace import Record
from isd_workspace_protocol import Actor

LOCAL = Actor(kind="local")


def rows(*sequences: str, group: str | None = None) -> list[Record]:
    return [
        Record(id=f"r{i:02d}", sequence=s, target="x", group=group, split=None)
        for i, s in enumerate(sequences)
    ]


def random_rna(length: int, rng: random.Random) -> str:
    return "".join(rng.choice("ACGU") for _ in range(length))


@pytest.mark.parametrize(
    ("a", "b", "expected"),
    [
        ("ACGU", "ACGU", 1),
        ("ACGU", "ACCU", 3 / 4),  # one substitution in four
        ("ACGU", "GGACGUGG", 1),  # contained in the longer sequence: end gaps are free
        ("ACGACGU", "ACGUACGU", 6 / 7),  # one insertion, over the shorter length 7
        ("GGGGACGU", "ACGUCCCCCCCC", 4 / 8),  # the shorter one's own overhang counts
        ("acgt", "ACGU", 1),  # case and T are normalised
        ("ANGU", "ANGU", 1),  # identical sequences, whatever they contain
        ("ANGU", "ACGU", 3 / 4),  # N never matches
        ("NNNN", "NNNA", 0),
        ("ARGU", "AYGU", 3 / 4),  # nor does any other non-ACGU character
        ("AC", "CA", 1 / 2),  # equal lengths: both directions are tried
        ("ACGUA", "UACGU", 4 / 5),
    ],
)
def test_identity_is_one_minus_edits_over_the_shorter_length(
    a: str, b: str, expected: float
) -> None:
    assert similarity.identity(a, b) == pytest.approx(expected)
    assert similarity.identity(b, a) == pytest.approx(expected)


def test_threshold_is_read_as_the_decimal_written() -> None:
    # 0.8 * 5 must allow exactly one edit, although float(0.8) is slightly above 4/5.
    assert similarity.allowed_edits(5, 0.8) == 1
    assert similarity.allowed_edits(15, 0.8) == 3
    assert similarity.allowed_edits(76, 0.8) == 15
    assert similarity.allowed_edits(10, 0.9) == 1
    assert similarity.allowed_edits(10, 1) == 0
    assert [len(c) for c in similarity.components(["ACGUA", "ACGUU"], 0.8)] == [2]
    for bad in (0, -0.1, 1.5, float("nan")):
        with pytest.raises(ValueError, match="identity threshold"):
            similarity.components(["ACGU", "ACGU"], bad)


def test_duplicates_fragments_and_chains_are_linked() -> None:
    rng = random.Random(4)
    root = random_rna(200, rng)
    found = similarity.components(
        [
            root,
            root.lower().replace("u", "t"),  # the same RNA written as DNA
            root[50:90],  # a fragment
            "NN" + root[50:90] + "NN",  # a fragment with unknown ends: identity 40/44
            random_rna(200, rng),
            "ACGUN",
            "acgun",  # identical once normalised, although N never matches
        ],
        0.9,
    )
    assert found == [[0, 1, 2, 3], [4], [5, 6]]


def test_alignment_work_is_bounded_before_any_alignment() -> None:
    # Lengths 3, 2, 2 each pack into 8 bits (length, guard bit, whole bytes): 3 x 8
    # for the longest, then 2 x (8 + 8 + 8) for each of the others; 1 + 3 + 3 pairs,
    # each also costing PAIR_WORK.
    assert similarity.alignment_work([3, 2, 2]) == 24 + 96 + 7 * similarity.PAIR_WORK
    # The count is exact: it is the packed layout the aligner works on.
    lengths = [1, 7, 8, 9, 15, 16, 17, 40, 40, 300]
    packed = similarity._Packed(["A" * n for n in lengths])
    longer = [sum(1 for n in packed.lengths if n >= m) for m in packed.lengths]
    assert similarity.alignment_work(lengths) == sum(
        m * packed.offsets[k] + similarity.PAIR_WORK * k
        for m, k in zip(packed.lengths, longer, strict=True)
    )
    for bad in (float("nan"), float("inf"), 0, -1, True, 2.0, "5"):
        with pytest.raises(ValueError, match="positive whole number"):
            similarity.components(["ACGU", "ACGA"], 0.8, work_limit=bad)  # type: ignore[arg-type]
    rng = random.Random(1)
    many = [random_rna(1_000, rng) for _ in range(30)]
    started = time.perf_counter()
    with pytest.raises(ValueError, match="group split") as refused:
        similarity.components(many, 0.8, work_limit=10**6)
    assert time.perf_counter() - started < 1
    assert "CD-HIT-EST" in str(refused.value)


def test_split_preview_reports_rule_threshold_and_components(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("ISD_STUDIO_DATA_DIR", str(tmp_path))
    rng = random.Random(9)
    lines = ["id,sequence,target"]
    for i in range(12):
        root = random_rna(76, rng)
        lines.append(f"f{i}-a,{root},1")
        if i < 3:
            lines.append(f"f{i}-b,{root[:40]}A{root[40:]},1")  # one insertion
    project = workspace.create_project("Split", actor=LOCAL)["id"]
    assert isinstance(project, int)
    dataset = workspace.import_dataset(
        project, filename="s.csv", text="\n".join(lines) + "\n", actor=LOCAL
    )["id"]
    assert isinstance(dataset, int)
    preview = bench_api.preview_split(
        bench_api.SplitRequest(
            project_id=project, dataset_id=dataset, strategy="similarity"
        )
    )
    units: dict[str, Any] = dict(preview["units"])
    record_unit = units.pop("record_unit")
    assert units == {
        "rule": "aligned identity over the shorter sequence",
        "rule_version": 1,
        "threshold": 0.8,
        "count": 12,
        "largest": 2,
        "sizes": {"2": 3, "1": 9},
    }
    assert record_unit["f0-a"] == record_unit["f0-b"] != record_unit["f1-a"]
    assert preview["protocol"].startswith(
        "Connected components of aligned identity over the shorter sequence >= 0.8"
    )
    assert "12 components, largest 2 of 15 records" in preview["protocol"]
    assert "warnings" not in preview
    for i in range(3):
        assert preview["assignments"][f"f{i}-a"] == preview["assignments"][f"f{i}-b"]


def test_one_component_holding_most_records_is_refused() -> None:
    rng = random.Random(2)
    root = random_rna(60, rng)
    family = [root[:i] + "G" + root[i + 1 :] for i in range(0, 40, 10)]
    with pytest.raises(ValueError) as refused:
        split_records(
            rows(*family, *(random_rna(60, rng) for _ in range(3))),
            strategy="similarity",
        )
    message = str(refused.value)
    assert message.startswith(
        "4 of 7 records form one component at aligned identity >= 0.8"
    )
    assert "group split with family or Rfam labels" in message
    assert "raise similarity_threshold" in message
    # Exactly half is allowed.
    half = split_records(
        rows(*family[:3], *(random_rna(60, rng) for _ in range(3))),
        strategy="similarity",
    )
    assert half["units"]["largest"] == 3


def test_chance_warnings_follow_the_lengths_and_threshold_present() -> None:
    rng = random.Random(3)
    long_ones = [random_rna(300, rng) for _ in range(5)]
    # A 12-nt record against 300-nt RNAs: 1 pair in 1,000 reaches 0.92 by chance.
    split = split_records(
        rows(*long_ones, random_rna(12, rng), random_rna(40, rng)),
        strategy="similarity",
    )
    assert split["warnings"] == [
        (
            "At aligned identity >= 0.8, 1 of 7 records (12-12 nt) can be linked by "
            "chance to an unrelated RNA of up to 300 nt: among random RNAs of these "
            "lengths, at least 1 pair in 1,000 reaches this identity. Chance links can "
            "join unrelated records. Raise similarity_threshold, or use the group split "
            "with family or Rfam labels."
        )
    ]
    # The same short record beside RNAs of at most 99 nt is below the chance level.
    medium = [random_rna(99, rng) for _ in range(5)]
    assert "warnings" not in split_records(
        rows(*medium, random_rna(20, rng)), strategy="similarity"
    )
    # A threshold near the chance level warns for every record of that length.
    trnas = rows(*(random_rna(76, rng) for _ in range(8)))
    low = split_records(trnas, strategy="similarity", similarity_threshold=0.6)
    assert low["warnings"][0].startswith(
        "At aligned identity >= 0.6, 8 of 8 records (76-76 nt)"
    )
    assert "warnings" not in split_records(
        trnas, strategy="similarity", similarity_threshold=0.65
    )
    # The warning also explains a refusal it may have caused.
    fragments = [long_ones[0][i : i + 12] for i in range(0, 120, 20)]
    with pytest.raises(ValueError, match="6 of 9 records \\(12-12 nt\\) can be linked"):
        split_records(
            rows(long_ones[0], *fragments, *long_ones[1:3]), strategy="similarity"
        )


def test_the_chance_table_is_the_committed_measurement() -> None:
    path = (
        Path(__file__).parents[1]
        / "docs/development/validation/results/similarity_chance.json"
    )
    measured = json.loads(path.read_text())["envelope"]
    assert {
        f"{m},{n}": q
        for m, row in similarity.CHANCE_IDENTITY.items()
        for n, q in row.items()
    } == measured
    assert similarity.chance_identity(5, 100) == 1.0
    assert similarity.chance_identity(76, 20) == similarity.chance_identity(20, 76)
    assert similarity.chance_identity(20, 1_022) == 0.8
    assert similarity.chance_identity(1_022, 1_022) < 0.53


def test_a_dominant_group_is_split_with_a_warning() -> None:
    data = rows(*["ACGU"] * 8)
    for i, r in enumerate(data):
        r["group"] = "big" if i < 5 else f"g{i}"
    split = split_records(data, strategy="group")
    assert split["units"] == {
        "rule": "imported group label",
        "count": 4,
        "largest": 5,
        "sizes": {"5": 1, "1": 3},
        "record_unit": {"r00": 0, "r01": 0, "r02": 0, "r03": 0, "r04": 0}
        | {"r05": 1, "r06": 2, "r07": 3},
    }
    assert split["warnings"][0].startswith("Group 'big' holds 5 of 8 records")
    assert len({split["assignments"][r["id"]] for r in data[:5]}) == 1


def test_requests_written_for_studio_05_are_accepted_and_use_identity() -> None:
    rng = random.Random(6)
    data = rows(*(random_rna(80, rng) for _ in range(9)))
    old = bench_api.SplitOptions.model_validate(
        {"strategy": "similarity", "kmer_size": 3, "similarity_threshold": 0.8}
    )
    current = bench_api.SplitOptions(strategy="similarity")
    with_kmer = split_records(data, **old.model_dump())
    without = split_records(data, **current.model_dump())
    assert with_kmer["assignments"] == without["assignments"]
    assert with_kmer["units"]["rule"] == "aligned identity over the shorter sequence"
    assert with_kmer["warnings"] == [
        (
            "kmer_size is ignored: the similarity split links records by aligned identity, "
            "not by shared k-mers."
        )
    ]
    assert "warnings" not in without
    # kmer_size is irrelevant to the other strategies, as before.
    random_split = split_records(data, strategy="random", kmer_size=3)
    assert "warnings" not in random_split and "units" not in random_split
    # The parameters a 0.5 job stored still validate as a training request.
    stored = {
        "dataset_id": 1,
        "task": "regression",
        "split": {
            "strategy": "similarity",
            "seed": 47,
            "train_fraction": 0.58,
            "validation_fraction": 0.21,
            "kmer_size": 3,
            "similarity_threshold": 0.8,
        },
    }
    assert bench_api.TrainRequest.model_validate(stored).split.kmer_size == 3
    schema = bench_api.SplitOptions.model_json_schema()["properties"]["kmer_size"]
    assert schema["deprecated"] is True


OLD_PROTOCOL = (
    "Connected components of upper-case 3-mer set Jaccard >= 0.8; "
    "target fractions train=0.7, validation=0.15, remainder test."
)


def test_results_recorded_with_the_kmer_rule_still_open_and_name_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("ISD_STUDIO_DATA_DIR", str(tmp_path))
    project = workspace.create_project("Studio 0.5 project", actor=LOCAL)["id"]
    assert isinstance(project, int)
    text = "id,sequence,target\n" + "".join(
        f"r{i},{'ACGU'[i % 4] * 8}{i},{'AB'[i % 2]}\n" for i in range(6)
    )
    dataset = workspace.import_dataset(
        project, filename="old.csv", text=text, actor=LOCAL
    )["id"]
    assert isinstance(dataset, int)
    records = workspace.records(project, dataset)
    fingerprint = split_records(records, strategy="random")["dataset_fingerprint"]
    old_split = {
        "assignments": {
            "r0": "train",
            "r1": "train",
            "r2": "validation",
            "r3": "test",
            "r4": "test",
            "r5": "test",
        },
        "counts": {"train": 2, "validation": 1, "test": 3},
        "strategy": "similarity",
        "seed": 42,
        "dataset_fingerprint": fingerprint,
        "protocol": OLD_PROTOCOL,
    }
    head = tmp_path / "old-probe.json"
    head.write_text(
        json.dumps({"architecture": "linear", "training": {"split": old_split}})
    )
    _, artifacts = workspace.save_experiment(
        project, dataset, "old probe", [("old probe", "probe", head)], actor=LOCAL
    )

    def old_job(params: dict[str, JsonValue], ctx: JobContext) -> JsonValue:
        del ctx
        targets = {r["id"]: r["target"] for r in records}
        return cast(
            JsonValue,
            {
                "dataset": workspace.dataset_source(project, dataset),
                "task": "classification",
                "model": "toy",
                "model_id": "example/test",
                "model_revision": "r1",
                "runtime_revision": "v1",
                "architecture": "linear",
                "depth": 2,
                "fixed_depth": None,
                "device": "cpu",
                "artifact_id": artifacts[0],
                "best_epoch": 1,
                "selection_metric": "accuracy",
                "predictions": [
                    {"id": i, "target": targets[i], "prediction": params["guess"]}
                    for i in ("r3", "r4", "r5")
                ],
                "split": old_split,
            },
        )

    queue = Jobs(
        tmp_path / "jobs.sqlite3",
        {"models.train_probe": old_job, "bench.compare": reports.compare_job},
    )
    try:
        stored_split = {
            "strategy": "similarity",
            "kmer_size": 3,
            "similarity_threshold": 0.8,
        }
        jobs = [
            finish(queue, project, "models.train_probe", guess=g, split=stored_split)
            for g in ("A", "B")
        ]
        compared = finish(
            queue, project, "bench.compare", job_ids=[j["id"] for j in jobs]
        )
    finally:
        queue.close()
    assert compared["status"] == "succeeded", compared["error"]
    metrics = json.loads(Path(compared["result"]["paths"]["metrics"]).read_text())
    assert [c["split"]["protocol"] for c in metrics["candidates"]] == [OLD_PROTOCOL] * 2
    assert [c["parameters"]["split"]["kmer_size"] for c in metrics["candidates"]] == [
        3,
        3,
    ]
    assert (
        bench_api.export_probe(project, artifacts[0])["training"]["split"] == old_split
    )
    assert workspace.project(project)["name"] == "Studio 0.5 project"


def finish(queue: Jobs, project: int, operation: str, **params: Any) -> dict[str, Any]:
    job = queue.submit(operation, params, "cpu", project)
    for _ in range(250):
        job = queue.get(cast(int, job["id"]))
        if job["status"] not in {"queued", "running"}:
            return job
        time.sleep(0.02)
    raise AssertionError("Job did not finish")


def test_the_work_limit_can_be_raised_or_lowered_per_request() -> None:
    rng = random.Random(8)
    data = rows(*(random_rna(200, rng) for _ in range(40)))
    work = similarity.alignment_work([len(r["sequence"]) for r in data])
    with pytest.raises(ValueError) as refused:
        split_records(data, strategy="similarity", similarity_work_limit=work // 4)
    message = str(refused.value)
    assert "40 distinct sequences" in message
    assert "about 4.0 times the work limit" in message
    assert "CD-HIT-EST or MMseqs2" in message and "family or Rfam labels" in message
    assert "raise similarity_work_limit" in message
    assert (
        split_records(data, strategy="similarity", similarity_work_limit=work)["units"][
            "count"
        ]
        == 40
    )
    assert similarity.alignment_work([1_022] * 1_400) > similarity.MAX_ALIGNMENT_WORK
    for bad in (0, -5, 1.5, "many", float("inf")):
        with pytest.raises(ValidationError):
            bench_api.SplitOptions.model_validate(
                {"strategy": "similarity", "similarity_work_limit": bad}
            )


def test_a_training_job_stops_a_long_split_when_cancelled(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("ISD_STUDIO_DATA_DIR", str(tmp_path))
    rng = random.Random(5)
    text = "id,sequence,target\n" + "".join(
        f"r{i},{random_rna(rng.randint(300, 600), rng)},{i % 2}\n" for i in range(500)
    )
    project = workspace.create_project("Cancel", actor=LOCAL)["id"]
    assert isinstance(project, int)
    dataset = workspace.import_dataset(
        project, filename="big.csv", text=text, actor=LOCAL
    )["id"]
    assert isinstance(dataset, int)
    queue = Jobs(tmp_path / "jobs.sqlite3", {"models.train_probe": bench_api.train_job})
    try:
        job = queue.submit(
            "models.train_probe",
            {
                "dataset_id": dataset,
                "task": "classification",
                "split": {"strategy": "similarity"},
            },
            "cpu",
            project,
        )
        key = cast(int, job["id"])
        deadline = time.monotonic() + 60
        while queue.get(key)["message"] != "Grouping records by aligned identity":
            assert time.monotonic() < deadline and queue.get(key)["status"] in {
                "queued",
                "running",
            }
            time.sleep(0.01)
        requested = time.monotonic()
        queue.cancel(key)
        while queue.get(key)["status"] == "running":
            time.sleep(0.01)
        assert queue.get(key)["status"] == "cancelled"
        assert time.monotonic() - requested < 2
    finally:
        queue.close()


def test_cluster_ids_from_external_tools_become_groups(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("ISD_STUDIO_DATA_DIR", str(tmp_path / "data"))
    project = workspace.create_project("Clustered", actor=LOCAL)["id"]
    assert isinstance(project, int)
    path = Path(__file__).parents[1] / "examples" / "bench" / "cluster_groups.py"
    spec = importlib.util.spec_from_file_location("cluster_groups", path)
    assert spec is not None and spec.loader is not None
    helper = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(helper)
    table = tmp_path / "records.csv"
    table.write_text(
        "id,sequence,target\n"
        "tRNA one,acgu,1\nb,ACGA,2\nc,GGGU,1\nd,GGGA,2\ne,UUUU,1\nf,CCCC,2\n"
    )
    helper.main(["fasta", str(table), str(tmp_path / "records.fasta")])
    assert (tmp_path / "records.fasta").read_text().splitlines()[:4] == [
        ">s0",
        "ACGT",
        ">s1",
        "ACGA",
    ]
    # Formats as written by cd-hit-est -d 0 and by mmseqs easy-cluster.
    (tmp_path / "clusters.clstr").write_text(
        ">Cluster 0\n0\t4nt, >s0... *\n1\t4nt, >s1... at +/80.00%\n"
        ">Cluster 1\n0\t4nt, >s2... at +/80.00%\n1\t4nt, >s3... *\n"
        ">Cluster 2\n0\t4nt, >s4... *\n>Cluster 3\n0\t4nt, >s5... *\n"
    )
    (tmp_path / "clusters_cluster.tsv").write_text(
        "s0\ts0\ns0\ts1\ns3\ts2\ns3\ts3\ns4\ts4\ns5\ts5\n"
    )
    for name in ("clusters.clstr", "clusters_cluster.tsv"):
        out = tmp_path / f"grouped-{name}.csv"
        helper.main(["groups", str(table), str(tmp_path / name), str(out)])
        dataset = workspace.import_dataset(
            project,
            path=out,
            target_column="target",
            group_column="cluster",
            actor=LOCAL,
        )["id"]
        assert isinstance(dataset, int)
        imported = workspace.records(project, dataset)
        assert [r["group"] for r in imported] == [
            "tRNA one",
            "tRNA one",
            "d",
            "d",
            "e",
            "f",
        ]
        split = split_records(imported, strategy="group")
        assert split["assignments"]["tRNA one"] == split["assignments"]["b"]
        assert split["assignments"]["c"] == split["assignments"]["d"]
    upper = tmp_path / "CLUSTERS.CLSTR"
    upper.write_text((tmp_path / "clusters.clstr").read_text())
    helper.main(["groups", str(table), str(upper), str(tmp_path / "upper.csv")])
    assert (tmp_path / "upper.csv").read_text() == (
        tmp_path / "grouped-clusters.clstr.csv"
    ).read_text()
    bad_files = {
        "partial.tsv": ("s0\ts0\n", "does not list every record"),
        "foreign.tsv": (
            "x2\ts0\nx2\ts1\ns2\ts2\ns3\ts3\ns4\ts4\ns5\ts5\n",
            "'x2' is not a record of this table",
        ),
        "beyond.tsv": (
            "s0\ts0\ns9\ts1\ns2\ts2\ns3\ts3\ns4\ts4\ns5\ts5\n",
            "'s9' is not a record of this table",
        ),
        "twice.tsv": ("s0\ts0\ns0\ts1\ns2\ts1\n", "s1 is listed more than once"),
        "orphan.tsv": (
            "s1\ts0\ns1\ts2\ns3\ts3\ns4\ts4\ns5\ts5\n",
            "representative s1 is not its own member",
        ),
        "short.clstr": (">Cluster 0\n0\t4nt, >s0... *\n", "does not list every record"),
    }
    for name, (text, message) in bad_files.items():
        (tmp_path / name).write_text(text)
        with pytest.raises(ValueError, match=message):
            helper.main(["groups", str(table), str(tmp_path / name), str(out)])


def test_provenance_records_the_threshold_exactly() -> None:
    rng = random.Random(10)
    split = split_records(
        rows(*(random_rna(60, rng) for _ in range(6))),
        strategy="similarity",
        similarity_threshold=0.8123456789,
    )
    assert split["units"]["threshold"] == 0.8123456789
    assert ">= 0.8123456789 (semi-global edit distance" in split["protocol"]


def test_the_preview_keeps_the_default_work_limit(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("ISD_STUDIO_DATA_DIR", str(tmp_path))
    rng = random.Random(12)
    text = "id,sequence,target\n" + "".join(
        f"r{i},{random_rna(120, rng)},1\n" for i in range(12)
    )
    project = workspace.create_project("Preview", actor=LOCAL)["id"]
    assert isinstance(project, int)
    dataset = workspace.import_dataset(
        project, filename="p.csv", text=text, actor=LOCAL
    )["id"]
    assert isinstance(dataset, int)
    work = similarity.alignment_work([120] * 12)
    request = bench_api.SplitRequest(
        project_id=project,
        dataset_id=dataset,
        strategy="similarity",
        similarity_work_limit=10 * work,
    )
    monkeypatch.setattr(similarity, "MAX_ALIGNMENT_WORK", work // 2)
    with pytest.raises(HTTPException) as refused:
        bench_api.preview_split(request)
    assert refused.value.status_code == 422
    assert "about 2.0 times the work limit" in refused.value.detail
    assert "The split preview always uses the default limit" in refused.value.detail
    # The same limit in a training job's split options is honoured.
    options = request.model_dump(exclude={"project_id", "dataset_id"})
    rows_ = workspace.records(project, dataset)
    assert split_records(rows_, **options)["units"]["count"] == 12
    monkeypatch.setattr(similarity, "MAX_ALIGNMENT_WORK", 2 * work)
    preview = bench_api.preview_split(request)
    assert preview["warnings"] == [
        (
            "similarity_work_limit applies to training jobs only; the preview used the "
            "default limit."
        )
    ]


@pytest.mark.parametrize("strategy", ["group", "similarity"])
def test_stored_membership_reproduces_the_units_and_never_spans_partitions(
    strategy: Strategy,
) -> None:
    rng = random.Random(13)
    data: list[Record] = []
    for family in range(15):
        root = random_rna(rng.randint(40, 200), rng)
        for member in range(1 + family % 4):
            sequence = root[:10] + "G" + root[11:] if member else root
            data.append(
                Record(
                    id=f"f{family}-{member}",
                    sequence=sequence if member < 2 else root[5:],
                    target="x",
                    group=f"family {family}",
                    split=None,
                )
            )
    split = split_records(data, strategy=strategy, seed=3)
    units = split["units"]
    membership = units["record_unit"]
    assert list(membership) == sorted(r["id"] for r in data)
    sizes = Counter(Counter(membership.values()).values())
    assert {str(k): v for k, v in sorted(sizes.items(), reverse=True)} == units["sizes"]
    assert len(set(membership.values())) == units["count"] == 15
    assert sorted(set(membership.values())) == list(range(units["count"]))
    for unit in set(membership.values()):
        partitions = {
            split["assignments"][r] for r, u in membership.items() if u == unit
        }
        assert len(partitions) == 1
    # Held-out predictions are keyed by record ID, like the membership.
    test_ids = [r for r, part in split["assignments"].items() if part == "test"]
    assert all(isinstance(membership[r], int) for r in test_ids)
    # It survives the JSON round trip of a job result or a saved probe.
    assert json.loads(json.dumps(split))["units"]["record_unit"] == membership
