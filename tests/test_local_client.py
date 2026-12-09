import http.client
import json
import os
import secrets
import subprocess
import sys
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

import pytest
from typer.testing import CliRunner

from isd_studio.cli.app import app
from isd_studio.client import StudioClient, StudioError


@contextmanager
def serve(argv: list[str]) -> Iterator[str]:
    """Start the desktop's service as the shell does, in the test's data folder."""
    env = {**os.environ, "ISD_STUDIO_PORT": "0"}
    with subprocess.Popen(
        [sys.executable, *argv],
        env=env,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
    ) as process:
        assert process.stdout is not None and process.stdin is not None
        try:
            process.stdin.write(secrets.token_hex(32) + "\n")
            process.stdin.flush()
            port = int(process.stdout.readline())
            yield f"http://127.0.0.1:{port}"
        finally:
            process.stdin.close()
            try:
                process.wait(timeout=8)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()


@pytest.fixture
def runtime() -> Iterator[str]:
    with serve(["-m", "isd_studio.runtime"]) as url:
        yield url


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
    with pytest.raises(StudioError, match="is failed: rna_classification needs files"):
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


def auth_header(url: str) -> dict[str, str]:
    """The header the user guide tells curl users to send: `isd-studio auth-header`."""
    printed = CliRunner().invoke(app, ["--url", url, "auth-header"])
    assert printed.exit_code == 0, printed.output
    name, _, value = printed.stdout.strip().partition(": ")
    assert name == "Authorization"
    return {name: value}


def _status(url: str, method: str, path: str, origin: str | None) -> int:
    conn = http.client.HTTPConnection("127.0.0.1", int(url.rsplit(":", 1)[1]))
    try:
        headers = auth_header(url) | ({} if origin is None else {"Origin": origin})
        conn.request(method, path, headers=headers)
        return conn.getresponse().status
    finally:
        conn.close()


def test_runtime_refuses_requests_from_other_web_origins(runtime: str) -> None:
    sdk = StudioClient(runtime)
    job = sdk.submit("runtime.check_device", {}, device="cpu")["id"]
    sdk.wait(job, timeout=10)
    # A page on another site can send a bodyless form post without a preflight. The
    # Origin check refuses it even if the request were to carry the secret.
    assert _status(runtime, "POST", f"/jobs/{job}/cancel", "https://example.com") == 403
    assert _status(runtime, "GET", "/jobs", "null") == 403
    assert _status(runtime, "GET", "/jobs", "http://127.0.0.1:1") == 403
    # Same-origin requests and clients without an Origin keep working.
    assert _status(runtime, "GET", "/jobs", runtime) == 200
    assert _status(runtime, "POST", f"/jobs/{job}/cancel", None) == 200


# Only the scientific calculations are replaced. The HTTP service, project store,
# job queue and each client surface are the real ones.
FIXTURE_RUNTIME = """
from isd_studio import runtime, workspace

def fixture(operation):
    def run(parameters, context):
        context.progress(0.5, operation)
        result = {
            "operation": operation,
            "parameters": parameters,
            "device": context.device,
            "project_id": context.project_id,
        }
        if "dataset_id" in parameters:
            rows = workspace.records(context.project_id, parameters["dataset_id"])
            result["records"] = [[r["id"], r["target"]] for r in rows]
        return result
    return run

for name in ("models.predict", "atlas.inspect", "models.train_probe"):
    runtime.JOB_HANDLERS[name] = fixture(name)
runtime.main()
"""


def _rest(url: str, method: str, path: str, body: object = None) -> Any:
    conn = http.client.HTTPConnection("127.0.0.1", int(url.rsplit(":", 1)[1]))
    try:
        data = None if body is None else json.dumps(body)
        headers = auth_header(url)
        if body is not None:
            headers["Content-Type"] = "application/json"
        conn.request(method, path, body=data, headers=headers)
        response = conn.getresponse()
        assert 200 <= response.status < 300
        return json.loads(response.read())
    finally:
        conn.close()


def test_rest_sdk_and_cli_return_the_same_results_for_three_workflows(
    tmp_path: Path,
) -> None:
    with serve(["-c", FIXTURE_RUNTIME]) as url:
        sdk = StudioClient(url)
        cli = CliRunner()
        project = sdk.create_project("Equivalence")["id"]
        source = tmp_path / "labels.csv"
        source.write_text("id,sequence,target\na,ACGU,short\nb,CCGGAUUGGCAA,long\n")
        dataset = sdk.import_dataset(project, source, target_column="target")["id"]
        sequence = "GCGGAUUUAGCUCAGUUGGGAGAGC"
        workflows: dict[
            str, tuple[str, Callable[..., dict[str, Any]], dict[str, Any]]
        ] = {
            "predict": (
                "models.predict",
                sdk.predict,
                {
                    "model": "10M-Alpha",
                    "workflow": "rna_classification",
                    "records": [{"id": "trna", "sequence": sequence}],
                },
            ),
            "interpret": (
                "atlas.inspect",
                sdk.interpret,
                {
                    "sae": "RiboLoop-SAE-10M16X-Final",
                    "feature": 296,
                    "sequence": sequence,
                },
            ),
            "train": (
                "models.train_probe",
                sdk.train,
                {"dataset_id": dataset, "task": "classification", "epochs": 5},
            ),
        }
        for command, (operation, submit, parameters) in workflows.items():
            file = tmp_path / f"{command}.json"
            file.write_text(json.dumps(parameters))
            via_rest = _rest(
                url,
                "POST",
                "/jobs",
                {
                    "operation": operation,
                    "parameters": parameters,
                    "project_id": project,
                    "device": "cpu",
                },
            )["id"]
            via_sdk = submit(parameters, project_id=project, device="cpu")["id"]
            invoked = cli.invoke(
                app,
                ["--url", url, command, str(file), "--project", str(project)]
                + ["--device", "cpu"],
            )
            assert invoked.exit_code == 0, invoked.output
            via_cli = json.loads(invoked.stdout)["id"]
            for key in (via_rest, via_sdk, via_cli):
                assert sdk.wait(key, timeout=10)["status"] == "succeeded"
            rest_row = _rest(url, "GET", f"/jobs/{via_rest}")
            shown = cli.invoke(app, ["--url", url, "result", str(via_cli)])
            assert shown.exit_code == 0, shown.output
            results = [
                rest_row["result"],
                sdk.result(via_sdk),
                json.loads(shown.stdout),
            ]
            assert results[0] == results[1] == results[2]
            assert results[0] == {
                "operation": operation,
                "parameters": parameters,
                "device": "cpu",
                "project_id": project,
                **(
                    {"records": [["a", "short"], ["b", "long"]]}
                    if command == "train"
                    else {}
                ),
            }
            exported = sdk.export(via_sdk, tmp_path / f"{command}-sdk.json")
            written = tmp_path / f"{command}-cli.json"
            saved = cli.invoke(
                app, ["--url", url, "result", str(via_cli), "--output", str(written)]
            )
            assert saved.exit_code == 0, saved.output
            assert exported.read_bytes() == written.read_bytes()
