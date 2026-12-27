from pathlib import Path

import pytest

from isd_studio import workspace
from isd_studio.runtime import app
from isd_workspace_protocol import Actor

LOCAL = Actor(kind="local")


@pytest.fixture
def project_id(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> int:
    monkeypatch.setenv("ISD_STUDIO_DATA_DIR", str(tmp_path / "data"))
    p = workspace.create_project("Sequence project", actor=LOCAL)
    assert isinstance(p["id"], int)
    return p["id"]


def test_path_and_inline_imports_reopen_with_outputs(
    project_id: int, tmp_path: Path
) -> None:
    fasta = tmp_path / "example.fa"
    fasta.write_text(">s1 description\nACgu\nAA\n>s2\nGU\n")
    a = workspace.import_dataset(project_id, path=fasta, actor=LOCAL)
    fasta.unlink()
    b = workspace.import_dataset(
        project_id,
        filename="table.csv",
        text='id,sequence,target,group,split\nRNA1,AGU,"class, one",family-a,test\n',
        actor=LOCAL,
    )
    c = workspace.import_dataset(
        project_id,
        filename="table.tsv",
        text="key\tbases\tmeasured\nRNA2\tAAAC\t0.90\n",
        id_column="key",
        sequence_column="bases",
        target_column="measured",
        actor=LOCAL,
    )
    assert (
        isinstance(a["id"], int)
        and isinstance(b["id"], int)
        and isinstance(c["id"], int)
    )
    assert [x["sequence"] for x in workspace.records(project_id, a["id"])] == [
        "ACguAA",
        "GU",
    ]
    assert workspace.records(project_id, a["id"], limit=1, offset=1)[0]["id"] == "s2"
    assert workspace.records(project_id, b["id"]) == [
        {
            "id": "RNA1",
            "sequence": "AGU",
            "target": "class, one",
            "group": "family-a",
            "split": "test",
        }
    ]
    assert workspace.records(project_id, c["id"])[0]["target"] == "0.90"
    file = tmp_path / "scores.json"
    file.write_text("[]")
    experiment, artifacts = workspace.save_experiment(
        project_id, b["id"], "evaluation", [("scores", "file", file)], actor=LOCAL
    )
    expected = {
        "id": artifacts[0],
        "name": "scores",
        "kind": "file",
        "path": str(file.resolve()),
    }
    assert workspace.project(project_id) == {
        "id": project_id,
        "name": "Sequence project",
        "datasets": [a, b, c],
        "experiments": [
            {
                "id": experiment,
                "dataset_id": b["id"],
                "name": "evaluation",
                "artifacts": [expected],
            }
        ],
    }
    assert workspace.artifact(project_id, artifacts[0]) == expected


@pytest.mark.parametrize(
    ("filename", "text", "error"),
    [
        ("duplicate.fa", ">s1\nAC\n>s1\nGU\n", "duplicate record ID 's1'"),
        ("empty.fa", ">s1\n>s2\nG\n", "record 's1' has no sequence"),
        ("bad.csv", "id,seq\ns1,AU\n", "missing column 'sequence'"),
        ("short.tsv", "id\tsequence\ns1\n", "line 2: wrong number of fields"),
        ("missing.fa", "ACGU\n", "line 1: expected a FASTA header"),
    ],
)
def test_invalid_import_rolls_back_with_source(
    project_id: int, filename: str, text: str, error: str
) -> None:
    with pytest.raises(ValueError) as info:
        workspace.import_dataset(project_id, filename=filename, text=text, actor=LOCAL)
    assert filename in str(info.value) and error in str(info.value)
    assert workspace.project(project_id)["datasets"] == []


def test_project_ownership_and_atomic_experiment(
    project_id: int, tmp_path: Path
) -> None:
    other = workspace.create_project("Other", actor=LOCAL)["id"]
    dataset = workspace.import_dataset(
        project_id, filename="a.fa", text=">x\nAA", actor=LOCAL
    )["id"]
    assert isinstance(other, int) and isinstance(dataset, int)
    with pytest.raises(workspace.NotFound):
        workspace.records(other, dataset)
    with pytest.raises(workspace.NotFound):
        workspace.save_experiment(other, dataset, "wrong project", [], actor=LOCAL)
    with pytest.raises(ValueError, match="missing.txt"):
        workspace.save_experiment(
            project_id,
            dataset,
            "missing output",
            [("output", "file", tmp_path / "missing.txt")],
            actor=LOCAL,
        )
    assert workspace.project(project_id)["experiments"] == []


def test_workspace_endpoints_are_registered_on_studio_runtime() -> None:
    paths = app.openapi()["paths"]
    assert {"get", "post"} <= set(paths["/workspace/projects"])
    assert "post" in paths["/workspace/projects/{project_id}/datasets"]
    assert (
        "get" in paths["/workspace/projects/{project_id}/datasets/{dataset_id}/records"]
    )
