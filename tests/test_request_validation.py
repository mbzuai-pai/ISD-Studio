"""Bad requests are refused when they are submitted, with one explanation (S27).

Each case runs against a real local service and is read through the REST API, the
Python library, the command line and, where it has a tool for the operation, the MCP
server. The service's reason is the same text everywhere; the library, command line
and MCP server put the HTTP status in front of it, and the MCP SDK also names the
tool that failed.
"""

import asyncio
import http.client
import json
import os
import re
import secrets
import subprocess
import sys
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

import pytest

from isd_studio.client import StudioClient, StudioError
from isd_studio.providers import resources
from isd_studio.providers import riboloop as rl

CLI = [sys.executable, "-c", "from isd_studio.cli import main; main()"]
MCP_TOOLS = {"models.predict": "predict", "atlas.inspect": "interpret"}
MCP_TOOLS["models.train_probe"] = "train"
TRNA = "GCGGAUUUAGCUCAGUUGGGAGAGCGCCAGACUGAAGAUCUGGAGGUCCUGUGUUCGAUCCACAGAAUUCGCACCA"


@contextmanager
def service() -> Iterator[str]:
    """The desktop's service in the test's data folder, with the real job handlers."""
    with subprocess.Popen(
        [sys.executable, "-m", "isd_studio.runtime"],
        env={**os.environ, "ISD_STUDIO_PORT": "0"},
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
    ) as process:
        assert process.stdin is not None and process.stdout is not None
        try:
            process.stdin.write(secrets.token_hex(32) + "\n")
            process.stdin.flush()
            yield f"http://127.0.0.1:{int(process.stdout.readline())}"
        finally:
            process.stdin.close()
            try:
                process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()


@pytest.fixture
def studio() -> Iterator[str]:
    with service() as url:
        yield url


def rest(url: str, method: str, path: str, body: object = None) -> tuple[int, Any]:
    sdk = StudioClient(url)
    conn = http.client.HTTPConnection("127.0.0.1", sdk.port)
    try:
        headers = {"Authorization": sdk.authorization()}
        data = None if body is None else json.dumps(body)
        if data is not None:
            headers["Content-Type"] = "application/json"
        conn.request(method, path, body=data, headers=headers)
        response = conn.getresponse()
        return response.status, json.loads(response.read())
    finally:
        conn.close()


def cli(url: str, *arguments: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [*CLI, "--url", url, *arguments],
        capture_output=True,
        text=True,
        timeout=120,
        check=False,
    )


async def mcp_call(url: str, project: int, tool: str, arguments: dict[str, Any]) -> Any:
    from mcp import Client, StdioServerParameters

    args = ["-m", "isd_studio.mcp", "--url", url, "--project-id", str(project)]
    args += ["--workspace", os.environ["ISD_STUDIO_DATA_DIR"], "--allow", tool]
    env = {"ISD_STUDIO_DATA_DIR": os.environ["ISD_STUDIO_DATA_DIR"]}
    async with Client(
        StdioServerParameters(command=sys.executable, args=args, env=env)
    ) as agent:
        return await agent.call_tool(tool, arguments)


def unboxed(message: str) -> str:
    """A command-line usage error as one line, without the box drawn around it or
    the colours that the command line adds when it runs in GitHub Actions."""
    plain = re.sub(r"\x1b\[[0-9;]*m", "", message)
    return " ".join(plain.replace("│", " ").split())


def text(reply: Any) -> str:
    return " ".join(getattr(c, "text", "") for c in reply.content)


def refused_everywhere(
    url: str, project: int, operation: str, params: dict[str, Any], tmp: Path
) -> str:
    """Submit one bad request through every interface; return the common reason."""
    sdk = StudioClient(url)
    status, body = rest(
        url,
        "POST",
        "/jobs",
        {
            "operation": operation,
            "parameters": params,
            "project_id": project,
            "device": "cpu",
        },
    )
    assert status == 422, body
    reason = body["detail"]
    assert isinstance(reason, str)
    with pytest.raises(StudioError) as raised:
        sdk.submit(operation, params, project_id=project, device="cpu")
    assert str(raised.value) == f"HTTP 422: {reason}"
    file = tmp / "parameters.json"
    file.write_text(json.dumps(params))
    shown = cli(url, "submit", operation, str(file), "--project", str(project))
    assert shown.returncode != 0 and shown.stdout == ""
    assert shown.stderr.strip() == f"HTTP 422: {reason}"
    if operation in MCP_TOOLS:
        tool = MCP_TOOLS[operation]
        reply = asyncio.run(
            mcp_call(url, project, tool, {"parameters": params, "device": "cpu"})
        )
        # The MCP SDK frames every tool error with the tool's name.
        framed = f"Error executing tool {tool}: HTTP 422: {reason}"
        assert reply.is_error and text(reply) == framed
    assert sdk.jobs() == [], "a refused request must not create a job"
    return reason


def predict(workflow: str, *records: dict[str, Any]) -> dict[str, Any]:
    return {"model": "10M-Alpha", "workflow": workflow, "records": list(records)}


CASES = [
    (
        "models.predict",
        predict("rna_classification", {"id": "r1", "sequence": "ACGTN"}),
        "Record 'r1': Enter one RNA sequence using A, C, G and U.",
    ),
    (
        "models.predict",
        predict(
            "rna_classification",
            {"id": "r1", "sequence": "ACGU"},
            {"id": "r1", "sequence": "GGCC"},
        ),
        (
            "Record ID 'r1' is used more than once. Each record needs a unique, "
            "nonempty ID."
        ),
    ),
    (
        "models.predict",
        predict("rna_protein_binding", {"id": "r1", "sequence": "A" * 99}),
        (
            "Record 'r1' has 99 nucleotides; rna_protein_binding accepts exactly 100 "
            "nucleotides per record."
        ),
    ),
    (
        "models.predict",
        predict("secondary_structure", {"id": "r1", "sequence": "A" * 500}),
        (
            "Record 'r1' has 500 nucleotides; secondary_structure accepts 1–499 "
            "nucleotides per record."
        ),
    ),
    (
        "models.predict",
        {"model": "10M-Alpha", "workflow": "rna_classification"},
        "Invalid parameters for models.predict: records: Field required",
    ),
    (
        "models.embed",
        {"model": "10M-Alpha", "records": [{"id": "r1", "sequence": "ACGU-"}]},
        "Record 'r1': Enter one RNA sequence using A, C, G and U.",
    ),
    (
        "atlas.inspect",
        {"sae": "RiboLoop-SAE-10M16X-Final", "feature": 296, "sequence": "ACGT"},
        "Enter one RNA sequence using A, C, G and U.",
    ),
    (
        "atlas.inspect",
        {
            "sae": "RiboLoop-SAE-10M16X-Final",
            "feature": 296,
            "sequence": "ACGU",
            "stages": [99],
        },
        "Choose computational stages from [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]",
    ),
    (
        "models.apply_probe",
        {"artifact_id": 1, "records": [{"id": "r1", "sequence": "ACGUX"}]},
        "Record 'r1': Enter one RNA sequence using A, C, G and U.",
    ),
]


@pytest.mark.parametrize(
    ("operation", "params", "reason"),
    CASES,
    ids=[f"{c[0]}:{c[2][:40]}" for c in CASES],
)
def test_bad_requests_are_refused_at_submission_with_one_reason(
    studio: str, tmp_path: Path, operation: str, params: dict[str, Any], reason: str
) -> None:
    project = StudioClient(studio).create_project("Validation")["id"]
    assert refused_everywhere(studio, project, operation, params, tmp_path) == reason


def test_training_on_a_dataset_with_an_invalid_sequence_is_refused(
    studio: str, tmp_path: Path
) -> None:
    sdk = StudioClient(studio)
    project = sdk.create_project("Training")["id"]
    source = tmp_path / "labels.csv"
    source.write_text("id,sequence,target\na,ACGU,short\nb,ACGTTG,long\n")
    dataset = sdk.import_dataset(project, source, target_column="target")["id"]
    params = {"dataset_id": dataset, "task": "classification", "epochs": 1}
    reason = refused_everywhere(studio, project, "models.train_probe", params, tmp_path)
    assert reason == "Record 'b': Enter one RNA sequence using A, C, G and U."


def test_a_missing_model_names_its_setup_commands(studio: str) -> None:
    sdk = StudioClient(studio)
    project = sdk.create_project("Setup")["id"]
    params = predict("rna_classification", {"id": "trna", "sequence": TRNA})
    job = sdk.predict(params, project_id=project, device="cpu")["id"]
    row = sdk.wait(job, timeout=60)
    root = rl.data_root()
    revision = resources.active_revision(root, "10M-Alpha")
    download = rl.setup_command("--model-resources", "download", "10M-Alpha", revision)
    head = rl.setup_command(
        "--model-resources", "head", "10M-Alpha/function/ncrna_class/seed-44"
    )
    assert row["status"] == "failed"
    assert row["error"] == (
        "rna_classification resources are unavailable offline. Run in a terminal:\n"
        f"  {download}\n  {head}"
    )
    # The same text through each interface, with no reference to desktop screens.
    reason = row["error"]
    assert rest(studio, "GET", f"/jobs/{job}")[1]["error"] == reason
    with pytest.raises(StudioError) as raised:
        sdk.result(job)
    assert str(raised.value) == f"Job {job} is failed: {reason}"
    assert json.loads(cli(studio, "job", str(job)).stdout)["error"] == reason
    assert _status(studio, project, job)["error"] == reason


async def _job_status(url: str, project: int, job: int) -> Any:
    from mcp import Client, StdioServerParameters

    args = ["-m", "isd_studio.mcp", "--url", url, "--project-id", str(project)]
    args += ["--workspace", os.environ["ISD_STUDIO_DATA_DIR"], "--allow", "predict"]
    env = {"ISD_STUDIO_DATA_DIR": os.environ["ISD_STUDIO_DATA_DIR"]}
    async with Client(
        StdioServerParameters(command=sys.executable, args=args, env=env)
    ) as agent:
        return (await agent.call_tool("job_status", {"job_id": job})).structured_content


def _status(url: str, project: int, job: int) -> Any:
    return asyncio.run(_job_status(url, project, job))


def test_missing_atlas_and_device_resources_name_their_setup_commands(
    studio: str,
) -> None:
    from isd_studio.atlas import library

    sdk = StudioClient(studio)
    inspect = sdk.interpret(
        {"sae": "RiboLoop-SAE-10M16X-Final", "feature": 296, "sequence": TRNA},
        device="cpu",
    )["id"]
    device = sdk.submit("runtime.check_device", {}, device="cpu")["id"]
    atlas_error = sdk.wait(inspect, timeout=60)["error"]
    assert atlas_error == (
        "RiboLoop-SAE-10M16X-Final and its pinned backbone are unavailable offline. "
        "Run in a terminal:\n  "
        + library.setup_command("install", "RiboLoop-SAE-10M16X-Final")
    )
    assert sdk.wait(device, timeout=60)["error"].endswith(
        f"Run in a terminal:\n  {rl.setup_command()}"
    )
    status, body = rest(studio, "GET", "/models/heads")
    assert status == 409 and body["detail"] == (
        "Head catalog unavailable offline. Run in a terminal:\n  "
        + rl.setup_command("--model-resources", "catalog")
    )


def test_the_cli_lists_a_dataset_and_uses_its_records_as_input(
    studio: str, tmp_path: Path
) -> None:
    sdk = StudioClient(studio)
    project = sdk.create_project("CLI dataset")["id"]
    source = tmp_path / "input.fasta"
    source.write_text(">one\nACGU\n>two\nGGCCAU\n")
    created = cli(studio, "import-dataset", str(project), str(source))
    dataset = json.loads(created.stdout)["id"]

    shown = json.loads(cli(studio, "project", str(project)).stdout)
    assert [(d["id"], d["name"], d["record_count"]) for d in shown["datasets"]] == [
        (dataset, "input.fasta", 2)
    ]
    listed = json.loads(cli(studio, "records", str(project), str(dataset)).stdout)
    assert [(r["id"], r["sequence"]) for r in listed] == [
        ("one", "ACGU"),
        ("two", "GGCCAU"),
    ]
    page = cli(studio, "records", str(project), str(dataset), "--offset", "1")
    assert [r["id"] for r in json.loads(page.stdout)] == ["two"]

    params = tmp_path / "predict.json"
    params.write_text(
        json.dumps({"model": "10M-Alpha", "workflow": "rna_classification"})
    )
    for command in (
        ["predict", str(params)],
        ["submit", "models.predict", str(params)],
    ):
        submitted = cli(
            studio,
            *command,
            "--project",
            str(project),
            "--dataset",
            str(dataset),
            "--device",
            "cpu",
        )
        assert submitted.returncode == 0, submitted.stderr
        job = sdk.job(json.loads(submitted.stdout)["id"])
        assert job["parameters"]["records"] == [
            {"id": "one", "sequence": "ACGU"},
            {"id": "two", "sequence": "GGCCAU"},
        ]

    without_project = cli(studio, "predict", str(params), "--dataset", str(dataset))
    assert without_project.returncode == 2
    assert f"Name the project that holds dataset {dataset} with --project." in (
        unboxed(without_project.stderr)
    )
    both = tmp_path / "both.json"
    both.write_text(json.dumps({**json.loads(params.read_text()), "records": []}))
    twice = cli(
        studio,
        "predict",
        str(both),
        "--project",
        str(project),
        "--dataset",
        str(dataset),
    )
    assert twice.returncode == 2
    assert "already lists records. Remove them to use --dataset." in unboxed(
        twice.stderr
    )
