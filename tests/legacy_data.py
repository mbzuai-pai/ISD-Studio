"""A version 1.0 data directory, made by version 1.0's own code, for migration tests.

The helpers write through ``isd_studio.workspace.v1``, the module that wrote the data of
the released app, so that the databases are what it wrote. They write only to the data
directory a test is given, which must be the temporary one every test has.
"""

import hashlib
import json
import sqlite3
from contextlib import closing
from dataclasses import dataclass, field
from pathlib import Path

from isd_studio.jobs import Jobs
from isd_studio.paths import data_directory
from isd_studio.workspace import v1 as workspace

CSV = (
    "id,sequence,target,group,split\n"
    "r1,ACGU,1.5,g1,train\n"
    "r2,GGCC,,g1,test\n"
    "r3,UUAA,2,g2,\n"
    '"r,4",ACGUACGU,0.25,,validation\n'
)
FASTA = ">s1 first\nACGU\nACGU\n>s2\nGGCC\n"
DEAD_OWNER = 2**22 - 3  # a process ID that is almost surely not in use


@dataclass
class V1Data:
    """What :func:`build_v1` made."""

    data_dir: Path
    outside: Path
    """A folder outside the data directory, with a file an artifact refers to."""
    ids: dict[str, int] = field(default_factory=dict)
    paths: dict[str, Path] = field(default_factory=dict)

    @property
    def workspace_db(self) -> Path:
        return self.data_dir / "workspace.sqlite3"

    @property
    def jobs_db(self) -> Path:
        return self.data_dir / "jobs.sqlite3"


def tree_hashes(root: Path) -> dict[str, str]:
    """Every file and folder under ``root``, by relative path, with a content digest."""
    found: dict[str, str] = {}
    if not root.exists():
        return found
    for path in sorted(root.rglob("*")):
        relative = path.relative_to(root).as_posix()
        if path.is_symlink():
            found[relative] = f"link:{path.readlink()}"
        elif path.is_file():
            found[relative] = hashlib.sha256(path.read_bytes()).hexdigest()
        else:
            found[relative] = "dir"
    return found


def build_v1(data_dir: Path, outside: Path) -> V1Data:
    """Make three projects, their datasets, an experiment with files, and jobs."""
    assert data_directory() == data_dir, (
        "build_v1 writes to the test's data folder only"
    )
    outside.mkdir(parents=True, exist_ok=True)
    data = V1Data(data_dir, outside)

    alpha = workspace.create_project("Alpha")["id"]
    beta = workspace.create_project("Beta: the sequel / part 2")["id"]
    twin = workspace.create_project("Alpha")["id"]
    assert isinstance(alpha, int) and isinstance(beta, int) and isinstance(twin, int)
    data.ids.update(alpha=alpha, beta=beta, twin=twin)

    csv_set = workspace.import_dataset(
        alpha,
        filename="train.csv",
        text=CSV,
        target_column="target",
        group_column="group",
        split_column="split",
    )
    fasta_set = workspace.import_dataset(alpha, filename="reads.fasta", text=FASTA)
    beta_set = workspace.import_dataset(
        beta, filename="small.tsv", text="id\tsequence\nx\tACGU\n"
    )
    data.ids.update(
        csv_set=int(str(csv_set["id"])),
        fasta_set=int(str(fasta_set["id"])),
        beta_set=int(str(beta_set["id"])),
    )

    folder = data_dir / "artifacts" / str(alpha)
    (folder / "comparison-abc123").mkdir(parents=True)
    probe = folder / "probe-xyz.json"
    probe.write_text('{"classes":["a","b"]}', encoding="utf-8")
    report = folder / "comparison-abc123" / "report.md"
    report.write_text("# Report\n![figure](figure.svg)\n", encoding="utf-8")
    figure = folder / "comparison-abc123" / "figure.svg"
    figure.write_text("<svg xmlns='http://www.w3.org/2000/svg'/>", encoding="utf-8")
    (folder / "comparison-abc123" / "notes-not-registered.txt").write_text("kept too")
    gone = folder / "probe-gone.json"
    gone.write_text("{}", encoding="utf-8")
    elsewhere = outside / "analysis.py"
    elsewhere.write_text("print('mine')\n", encoding="utf-8")
    vanished = outside / "vanished.txt"
    vanished.write_text("it will be gone", encoding="utf-8")
    experiment, artifact_ids = workspace.save_experiment(
        alpha,
        data.ids["csv_set"],
        "First probe",
        [
            ("probe", "probe", probe),
            ("report", "report", report),
            ("figure", "figure", figure),
            ("gone", "probe", gone),
            ("analysis.py", "file", elsewhere),
            ("vanished", "file", vanished),
        ],
    )
    gone.unlink()
    vanished.unlink()
    data.ids["experiment"] = experiment
    for name, key in zip(
        ("probe", "report", "figure", "gone", "elsewhere", "vanished"),
        artifact_ids,
        strict=True,
    ):
        data.ids[f"artifact_{name}"] = key
    data.paths.update(
        probe=probe,
        report=report,
        figure=figure,
        elsewhere=elsewhere,
        vanished=vanished,
    )

    Jobs(data_dir / "jobs.sqlite3", {}).close()  # makes the queue's table
    with closing(sqlite3.connect(data_dir / "jobs.sqlite3")) as db, db:
        rows = [
            (
                alpha,
                "bench.split",
                "cpu",
                {"dataset_id": 1},
                1,
                "succeeded",
                1.0,
                "",
                {"ok": 1},
                None,
            ),
            (
                alpha,
                "models.train_probe",
                "cpu",
                {"seed": 4},
                1,
                "failed",
                0.3,
                "x",
                None,
                "boom",
            ),
            (
                alpha,
                "models.train_probe",
                "cpu",
                {"seed": 5},
                DEAD_OWNER,
                "running",
                0.5,
                "",
                None,
                None,
            ),
            (
                None,
                "models.predict",
                "cpu",
                {"input": 1},
                1,
                "succeeded",
                1.0,
                "",
                {"p": 1},
                None,
            ),
            (99, "bench.split", "cpu", {}, 1, "succeeded", 1.0, "", {"q": 1}, None),
            (beta, "bench.split", "cpu", {}, 1, "cancelled", 0.0, "", None, None),
        ]
        for (
            project,
            op,
            device,
            parameters,
            owner,
            status,
            progress,
            message,
            result,
            error,
        ) in rows:
            db.execute(
                "INSERT INTO jobs(project_id, operation, device, parameters, owner, status, "
                "progress, message, result, error) VALUES (?,?,?,?,?,?,?,?,?,?)",
                (
                    project,
                    op,
                    device,
                    json.dumps(parameters),
                    owner,
                    status,
                    progress,
                    message,
                    None if result is None else json.dumps(result),
                    error,
                ),
            )
    return data


V1_TABLES = ("projects", "datasets", "records", "experiments", "artifacts")


def v1_dump(data_dir: Path) -> dict[str, list[tuple[object, ...]]]:
    """The rows of version 1.0's tables, as a reader sees them, for before-and-after."""
    dump: dict[str, list[tuple[object, ...]]] = {}
    with closing(
        sqlite3.connect(
            f"{(data_dir / 'workspace.sqlite3').as_uri()}?mode=ro", uri=True
        )
    ) as db:
        for table in V1_TABLES:
            dump[table] = [
                tuple(row) for row in db.execute(f"SELECT * FROM {table} ORDER BY 1, 2")
            ]
    with closing(
        sqlite3.connect(f"{(data_dir / 'jobs.sqlite3').as_uri()}?mode=ro", uri=True)
    ) as db:
        dump["jobs"] = [
            tuple(row) for row in db.execute("SELECT * FROM jobs ORDER BY id")
        ]
    return dump


def v1_files(data_dir: Path) -> dict[str, str]:
    """Digests of what migration must never change: the queue and the artifact files."""
    found = {
        f"artifacts/{name}": digest
        for name, digest in tree_hashes(data_dir / "artifacts").items()
    }
    found["jobs.sqlite3"] = hashlib.sha256(
        (data_dir / "jobs.sqlite3").read_bytes()
    ).hexdigest()
    return found


def workspace_digest(data_dir: Path) -> str:
    """The digest of ``workspace.sqlite3`` itself, which only the registry's row changes."""
    return hashlib.sha256((data_dir / "workspace.sqlite3").read_bytes()).hexdigest()
