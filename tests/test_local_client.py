import json
import os
import subprocess
import sys
from collections.abc import Iterator
from pathlib import Path

import pytest
from typer.testing import CliRunner

from isd_studio.cli.app import app
from isd_studio.client import StudioClient, StudioError


@pytest.fixture
def runtime(tmp_path: Path) -> Iterator[str]:
    env = {
        **os.environ,
        "ISD_STUDIO_DATA_DIR": str(tmp_path / "data"),
        "ISD_STUDIO_PORT": "0",
    }
    with subprocess.Popen(
        [sys.executable, "-m", "isd_studio.runtime"],
        env=env,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
    ) as process:
        assert process.stdout is not None and process.stdin is not None
        try:
            port = int(process.stdout.readline())
            yield f"http://127.0.0.1:{port}"
        finally:
            process.stdin.close()
            try:
                process.wait(timeout=8)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()


def test_local_interfaces_share_projects_operations_and_jobs(
    runtime: str, tmp_path: Path
) -> None:
    sdk = StudioClient(runtime)
    cli = CliRunner()
    assert {"models.predict", "atlas.inspect", "models.train_probe"} <= set(
        sdk.operations()
    )
    assert (
        json.loads(cli.invoke(app, ["--url", runtime, "operations"]).stdout)
        == sdk.operations()
    )
    project = sdk.create_project("Test")["id"]
    source = tmp_path / "records.fasta"
    source.write_text(">one\nACGU\n>two\nGGCC\n")
    dataset = sdk.import_dataset(project, source)["id"]
    assert [r["id"] for r in sdk.records(project, dataset)] == ["one", "two"]
    assert [r["id"] for r in sdk.records(project, dataset, offset=1, limit=1)] == [
        "two"
    ]
    params = tmp_path / "predict.json"
    params.write_text(
        '{"workflow":"rna_classification","model":"10M-Alpha","records":[{"id":"one","sequence":"ACGU"}]}'
    )
    response = cli.invoke(
        app,
        [
            "--url",
            runtime,
            "predict",
            str(params),
            "--project",
            str(project),
            "--device",
            "cpu",
        ],
    )
    assert response.exit_code == 0, response.exception
    key = json.loads(response.stdout)["id"]
    assert sdk.wait(key, timeout=10)["status"] == "failed"
    assert sdk.job(key)["project_id"] == project
    assert sdk.jobs(project)[0]["id"] == key
    with pytest.raises(StudioError, match="unavailable offline"):
        sdk.result(key)
    with pytest.raises(StudioError, match="422"):
        sdk.submit("missing.operation", {}, device="cpu")


@pytest.mark.parametrize(
    "url",
    [
        "https://example.com",
        "http://localhost:8080/files",
        "http://name:pw@localhost:80",
        "http://localhost:0",
    ],
)
def test_only_loopback_origins(url: str) -> None:
    with pytest.raises(ValueError):
        StudioClient(url)
