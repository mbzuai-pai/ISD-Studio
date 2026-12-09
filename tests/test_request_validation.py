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
SHELL = "in PowerShell" if os.name == "nt" else "in a terminal"
TRNA = "GCGGAUUUAGCUCAGUUGGGAGAGCGCCAGACUGAAGAUCUGGAGGUCCUGUGUUCGAUCCACAGAAUUCGCACCA"


@contextmanager
def service(code: str = "") -> Iterator[str]:
    """The desktop's service in the test's data folder, with the real job handlers."""
    argv = ["-c", f"{code}\nfrom isd_studio import runtime\nruntime.main()"]
    with subprocess.Popen(
        [sys.executable, *(argv if code else ["-m", "isd_studio.runtime"])],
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
        "Record 1 ('r1'): Enter one RNA sequence using A, C, G and U.",
    ),
    (
        "models.predict",
        predict(
            "rna_classification",
            {"id": "r1", "sequence": "ACGU"},
            {"id": "r1", "sequence": "GGCC"},
        ),
        (
            "Record 2 ('r1'): Its ID is also used by record 1. Each record needs a "
            "unique, nonempty ID."
        ),
    ),
    (
        "models.predict",
        predict("rna_protein_binding", {"id": "r1", "sequence": "A" * 99}),
        (
            "Record 1 ('r1'): It has 99 nucleotides; rna_protein_binding accepts "
            "exactly 100 nucleotides per record."
        ),
    ),
    (
        "models.predict",
        predict("secondary_structure", {"id": "r1", "sequence": "A" * 500}),
        (
            "Record 1 ('r1'): It has 500 nucleotides; secondary_structure accepts "
            "1–499 nucleotides per record."
        ),
    ),
    (
        "models.predict",
        {"model": "10M-Alpha", "workflow": "rna_classification"},
        "Invalid parameters for models.predict: records: Field required",
    ),
    (
        # Precision (#63): mutation scoring has no head card, so float32 only.
        "models.predict",
        {
            **predict(
                "mutation_effect",
                {
                    "id": "r1",
                    "sequence": "ACGU",
                    "variants": [{"position": 1, "ref": "A", "alt": "G"}],
                },
            ),
            "precision": "bfloat16",
        },
        "Mutation scoring has no head card and runs the backbone at float32 only.",
    ),
    (
        "models.embed",
        {"model": "10M-Alpha", "records": [{"id": "r1", "sequence": "ACGU-"}]},
        "Record 1 ('r1'): Enter one RNA sequence using A, C, G and U.",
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
        "Record 1 ('r1'): Enter one RNA sequence using A, C, G and U.",
    ),
    (
        # Every record is checked; the first five problems are named, the rest
        # counted. A long ID is shortened and no sequence is repeated.
        "models.predict",
        predict(
            "rna_protein_binding",
            {"id": "ok", "sequence": "A" * 100},
            {"id": "short", "sequence": "A" * 99},
            {"id": "dna", "sequence": "T" * 100},
            {"id": "ok", "sequence": "C" * 100},
            {"id": "x" * 100_000, "sequence": "G" * 101},
            {"id": " ", "sequence": "A" * 100},  # blank: passes the type check
            {"id": "n1", "sequence": "N" * 100},
            {"id": "n2", "sequence": "N" * 100},
        ),
        (
            "7 of 8 records cannot be used. "
            "Record 2 ('short'): It has 99 nucleotides; rna_protein_binding accepts "
            "exactly 100 nucleotides per record. "
            "Record 3 ('dna'): Enter one RNA sequence using A, C, G and U. "
            "Record 4 ('ok'): Its ID is also used by record 1. Each record needs a "
            "unique, nonempty ID. "
            f"Record 5 ('{'x' * 40}…'): It has 101 nucleotides; rna_protein_binding "
            "accepts exactly 100 nucleotides per record. "
            "Record 6: Each record needs a unique, nonempty ID. "
            "2 more records have problems."
        ),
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
    assert reason == "Record 2 ('b'): Enter one RNA sequence using A, C, G and U."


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
        "rna_classification needs files that are not set up: the 10M-Alpha "
        "checkpoint and its prediction head 10M-Alpha/function/ncrna_class/seed-44. "
        "Copy the commands under Download 10M-Alpha and Set up this head on the "
        f"Predict page in the desktop app, or {SHELL} run `{download}`, then `{head}`."
    )
    assert "\n" not in row["error"]  # the desktop shows it as one paragraph
    # The same text through each interface.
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
    install = library.setup_command("install", "RiboLoop-SAE-10M16X-Final")
    assert atlas_error == (
        "RiboLoop-SAE-10M16X-Final and its pinned backbone are not set up. Copy the "
        "setup command for RiboLoop-SAE-10M16X-Final on the Atlas page in the "
        f"desktop app, or {SHELL} run `{install}`."
    )
    assert sdk.wait(device, timeout=60)["error"] == (
        "The PyTorch device check needs the optional RiboLoop environment, which is "
        "not set up. Copy the setup command on the Single sequence page in the "
        f"desktop app, or {SHELL} run `{rl.setup_command()}`."
    )
    status, body = rest(studio, "GET", "/models/heads")
    catalog = rl.setup_command("--model-resources", "catalog")
    assert status == 409 and body["detail"] == (
        "The head catalog is not downloaded. Copy the command under Download the "
        "head catalog on the Predict page in the desktop app, or "
        f"{SHELL} run `{catalog}`."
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


def test_a_large_batch_of_wrong_parameters_gets_a_short_answer(
    studio: str, tmp_path: Path
) -> None:
    from isd_studio.messages import MESSAGE_LIMIT

    records = [{"id": f"r{i}", "sequence": i} for i in range(50_000)]
    params = {
        "model": "10M-Alpha",
        "workflow": "rna_classification",
        "records": records,
    }
    project = StudioClient(studio).create_project("Large")["id"]
    reason = refused_everywhere(studio, project, "models.predict", params, tmp_path)
    assert reason == (
        "Invalid parameters for models.predict: "
        + "; ".join(
            f"records.{i}.sequence: Input should be a valid string" for i in range(5)
        )
        + "; and 49,995 more."
    )
    assert len(reason) <= MESSAGE_LIMIT


def test_a_file_the_check_cannot_read_refuses_the_request_with_a_reason(
    tmp_path: Path,
) -> None:
    unreadable = (
        "from isd_studio import runtime\n"
        "def check(parameters, project):\n"
        "    raise PermissionError(13, 'Permission denied', 'manifest.json')\n"
        "runtime.JOB_CHECKS['models.predict'] = check\n"
    )
    reason = (
        "Studio could not check this request because it could not read "
        "manifest.json (Permission denied). Check that the Studio data folder is "
        "readable, then submit the request again."
    )
    params = predict("rna_classification", {"id": "r1", "sequence": "ACGU"})
    with service(unreadable) as url:
        body = {"operation": "models.predict", "parameters": params, "device": "cpu"}
        assert rest(url, "POST", "/jobs", body) == (503, {"detail": reason})
        with pytest.raises(StudioError) as raised:
            StudioClient(url).predict(params, device="cpu")
        assert str(raised.value) == f"HTTP 503: {reason}"
        assert StudioClient(url).jobs() == []


def test_dataset_option_is_refused_for_operations_without_records(
    tmp_path: Path,
) -> None:
    params = tmp_path / "check.json"
    params.write_text("{}")
    # No service is needed: the command line refuses before it connects.
    refused = cli(
        "http://127.0.0.1:9",
        "submit",
        "runtime.check_device",
        str(params),
        "--project",
        "1",
        "--dataset",
        "1",
    )
    assert refused.returncode == 2
    assert (
        "--dataset does not apply to runtime.check_device, which takes no list of "
        "records. It applies to models.predict, models.embed, models.apply_probe."
    ) in unboxed(refused.stderr)


def test_the_troubleshooting_page_shows_the_messages_as_users_see_them(
    tmp_path: Path,
) -> None:
    """Each message, as the code produces it, appears word for word on the page.

    Setup messages end with commands for this computer, so the page shows the text up
    to the commands."""
    from isd_studio import job_inputs
    from isd_studio.atlas import api as atlas_api
    from isd_studio.jobs import Jobs
    from isd_studio.jobs_api import check_device
    from isd_studio.providers import models, predictions
    from isd_studio.providers.models_api import PredictionRequest

    page = (
        Path(__file__).resolve().parents[1] / "docs/user/troubleshooting.md"
    ).read_text(encoding="utf-8")
    root = rl.data_root()
    shown: list[str] = []

    def message(call: Any) -> str:
        try:
            call()
        except (ValueError, OSError, RuntimeError) as exc:
            return str(exc)
        raise AssertionError("no message")

    def before_commands(text: str) -> str:
        return text[: text.index(" `")]

    info = predictions.workflow_info(root, "10M-Alpha", "rna_classification")
    shown.append(
        before_commands(predictions.missing_resources(root, "10M-Alpha", info))
    )
    shown.append(
        before_commands(
            message(
                lambda: models.embed_batch("10M-Alpha", [{"id": "a", "sequence": "A"}])
            )
        )
    )
    inspect = {"sae": "RiboLoop-SAE-10M16X-Final", "feature": 296, "sequence": TRNA}
    shown.append(before_commands(message(lambda: atlas_api.inspect_job(inspect, None))))  # type: ignore[arg-type]
    shown.append(before_commands(message(lambda: resources.head_catalog(root))))
    shown.append(before_commands(message(lambda: check_device({}, None))))  # type: ignore[arg-type]
    assert all(text.endswith(" run") for text in shown)

    def records(workflow: str, *rows: dict[str, Any]) -> str:
        return message(
            lambda: predictions.checked_request(workflow, "10M-Alpha", list(rows))
        )

    shown += [
        records("rna_classification", {"id": "r1", "sequence": "ACGT"}),
        message(lambda: rl.normalize_sequence("ACGT")),
        records("rna_classification", {"id": "r1", "sequence": "A" * 1023}),
        records("rna_protein_binding", {"id": "r1", "sequence": "A" * 99}),
        records(
            "rna_classification",
            {"id": "r1", "sequence": "A"},
            {"id": "r1", "sequence": "A"},
        ),
        records(
            "rna_classification",
            {"id": "r1", "sequence": "A"},
            {"id": "r2", "sequence": "A"},
            {"id": "", "sequence": "A"},
        ),
    ]
    batch = [{"id": f"r{i}", "sequence": "A"} for i in range(120)]
    for i in range(4):
        batch[i]["sequence"] = "T"
    shown.append(
        records("rna_classification", *batch)[: len("4 of 120 records cannot be used.")]
    )
    for i in range(7):
        batch[i]["sequence"] = "T"
    shown.append(records("rna_classification", *batch).split(". ")[-1])
    shown.append(
        message(
            lambda: job_inputs.parsed(
                PredictionRequest,
                "models.predict",
                {"model": "10M-Alpha", "workflow": "rna_classification"},
            )
        )
    )
    many: dict[str, Any] = {
        "model": "m",
        "workflow": "w",
        "records": [{"id": "a", "sequence": 1}] * 50_000,
    }
    shown.append(
        message(lambda: job_inputs.parsed(PredictionRequest, "models.predict", many))[
            -len("; and 49,995 more.") :
        ]
    )
    shown.append(
        message(
            lambda: job_inputs.check_train(
                {"dataset_id": 1, "task": "classification"}, None
            )
        )
    )

    def unreadable(parameters: Any, project: int | None) -> None:
        raise PermissionError(13, "REASON", "FILE")

    jobs = Jobs(
        tmp_path / "jobs.sqlite3", {"op": lambda p, c: None}, {"op": unreadable}
    )
    try:
        shown.append(message(lambda: jobs.submit("op", {}, "cpu")))
    finally:
        jobs.close()
    params = tmp_path / "check.json"
    params.write_text("{}")
    refused = cli(
        "http://127.0.0.1:9",
        "submit",
        "runtime.check_device",
        str(params),
        "--dataset",
        "1",
    )
    shown.append(
        unboxed(refused.stderr).split("Invalid value: ")[1].split(" ╰")[0].strip()
    )
    for text in shown:
        assert f"`{text}" in page or text in page, text
