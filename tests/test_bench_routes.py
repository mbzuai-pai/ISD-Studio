import json
from pathlib import Path

import pytest
from fastapi import HTTPException

from isd_studio import bench_api, workspace
from isd_workspace_protocol import Actor

LOCAL = Actor(kind="local")


def test_export_requires_own_project_and_registered_probe(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("ISD_STUDIO_DATA_DIR", str(tmp_path))
    first = workspace.create_project("First", actor=LOCAL)["id"]
    second = workspace.create_project("Second", actor=LOCAL)["id"]
    assert isinstance(first, int) and isinstance(second, int)
    ds = workspace.import_dataset(first, filename="s.fa", text=">s\nAGU", actor=LOCAL)[
        "id"
    ]
    assert isinstance(ds, int)
    path = tmp_path / "head.json"
    path.write_text(json.dumps({"architecture": "linear"}))
    _, ids = workspace.save_experiment(
        first,
        ds,
        "probe",
        [("head", "probe", path), ("ordinary", "file", path)],
        actor=LOCAL,
    )
    assert bench_api.export_probe(first, ids[0]) == {"architecture": "linear"}
    with pytest.raises(HTTPException) as missing:
        bench_api.export_probe(second, ids[0])
    assert missing.value.status_code == 404
    with pytest.raises(HTTPException) as other_kind:
        bench_api.export_probe(first, ids[1])
    assert other_kind.value.status_code == 422


def test_preview_and_metrics_are_available_without_provider(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("ISD_STUDIO_DATA_DIR", str(tmp_path))
    p = workspace.create_project("Frozen", actor=LOCAL)["id"]
    assert isinstance(p, int)
    d = workspace.import_dataset(
        p,
        filename="l.csv",
        text="id,sequence,target,split\na,AA,3,train\nb,GG,4,val\nc,CC,2,test\n",
        actor=LOCAL,
    )["id"]
    assert isinstance(d, int)
    preview = bench_api.preview_split(
        bench_api.SplitRequest(project_id=p, dataset_id=d, strategy="predefined")
    )
    assert preview["assignments"] == {"a": "train", "b": "validation", "c": "test"}
    report = bench_api.score(
        bench_api.EvaluationRequest(
            task="classification", targets=["a", "b"], predictions=["a", "a"]
        )
    )
    assert report["accuracy"] == 0.5


def test_runtime_exposes_split_export_and_asynchronous_probe_jobs() -> None:
    from isd_studio.runtime import JOB_HANDLERS, app

    paths = app.openapi()["paths"]
    assert "post" in paths["/bench/splits"]
    assert "get" in paths["/bench/projects/{project_id}/probes/{artifact_id}"]
    assert JOB_HANDLERS["models.train_probe"] is bench_api.train_job
    assert JOB_HANDLERS["models.apply_probe"] is bench_api.apply_job
