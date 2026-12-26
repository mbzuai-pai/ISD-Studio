"""Version 1's MCP server decides what it always did (F02).

It enforces ``--allow`` in its own process and calls the service as ``local``, with the
service secret, so both it and the service's policy gate stand in every answer below. The
table is what ``main`` did before F02 changed what the policy takes for granted. It is the
whole table, not the cases that a change was expected to touch.
"""

import asyncio
import secrets
from pathlib import Path

from mcp import Client
from test_service_secret import sidecar

from isd_studio.client import StudioClient
from isd_studio.mcp.server import build_server

# stand-ins for the scientific work; everything between the two ends is real
CODE = (
    "from isd_studio import runtime\n"
    "for name in ('models.predict', 'atlas.inspect', 'models.train_probe',\n"
    "             'runtime.check_device'):\n"
    "    runtime.JOB_HANDLERS[name] = lambda parameters, context: {'done': True}\n"
    "    runtime.JOB_CHECKS.pop(name, None)\n"
)

# the first seven are tools; then three ask about a job that is not the session's, two about
# the project's jobs of the other kinds it may read, and two export a job it may not
CALLS = (
    "capabilities",
    "job_status",
    "job_result",
    "predict",
    "interpret",
    "train",
    "export_result",
    "job_status of another project's job",
    "job_result of another project's job",
    "job_status of another kind of job",
    "job_status of an interpretation job",
    "job_status of a training job",
    "export_result of another project's job",
    "export_result of another kind of job",
)

# granted:                          what each of CALLS does, y carried out, n refused
DECIDES = {
    "": "y y y n n n n n n n y y n n",
    "predict": "y y y y n n n n n n y y n n",
    "interpret": "y y y n y n n n n n y y n n",
    "train": "y y y n n y n n n n y y n n",
    "export": "y y y n n n y n n n y y n n",
    "predict interpret": "y y y y y n n n n n y y n n",
    "predict train": "y y y y n y n n n n y y n n",
    "predict export": "y y y y n n y n n n y y n n",
    "interpret train": "y y y n y y n n n n y y n n",
    "interpret export": "y y y n y n y n n n y y n n",
    "train export": "y y y n n y y n n n y y n n",
    "predict interpret train": "y y y y y y n n n n y y n n",
    "predict interpret export": "y y y y y n y n n n y y n n",
    "predict train export": "y y y y n y y n n n y y n n",
    "interpret train export": "y y y n y y y n n n y y n n",
    "predict interpret train export": "y y y y y y y n n n y y n n",
}


async def decisions(url: str, tmp_path: Path) -> dict[str, str]:
    sdk = StudioClient(url)
    project = sdk.create_project("Allowed")["id"]
    other = sdk.create_project("Other")["id"]

    def finished(operation: str, into: int) -> int:
        job = sdk.submit(operation, {"id": "one"}, project_id=into, device="cpu")
        assert sdk.wait(job["id"], timeout=10)["status"] == "succeeded"
        return int(job["id"])

    own = finished("models.predict", project)
    theirs = finished("models.predict", other)
    unrelated = finished("runtime.check_device", project)
    looked = finished("atlas.inspect", project)
    trained = finished("models.train_probe", project)
    did = {}
    for number, granted in enumerate(DECIDES):
        allow = set(granted.split())
        server = build_server(sdk, project, tmp_path, allow)
        asks: dict[str, tuple[str, dict[str, object]]] = {
            "capabilities": ("capabilities", {}),
            "job_status": ("job_status", {"job_id": own}),
            "job_result": ("job_result", {"job_id": own}),
            "predict": ("predict", {"parameters": {"id": "one"}}),
            "interpret": ("interpret", {"parameters": {"id": "one"}}),
            "train": ("train", {"parameters": {"id": "one"}}),
            "export_result": (
                "export_result",
                {"job_id": own, "filename": f"{number}.json"},
            ),
            CALLS[7]: ("job_status", {"job_id": theirs}),
            CALLS[8]: ("job_result", {"job_id": theirs}),
            CALLS[9]: ("job_status", {"job_id": unrelated}),
            CALLS[10]: ("job_status", {"job_id": looked}),
            CALLS[11]: ("job_status", {"job_id": trained}),
            CALLS[12]: (
                "export_result",
                {"job_id": theirs, "filename": f"{number}-theirs.json"},
            ),
            CALLS[13]: (
                "export_result",
                {"job_id": unrelated, "filename": f"{number}-unrelated.json"},
            ),
        }
        answers = []
        async with Client(server) as agent:
            offered = {tool.name for tool in (await agent.list_tools()).tools}
            for call in CALLS:
                tool, arguments = asks[call]
                result = await agent.call_tool(tool, arguments)
                answers.append("n" if result.is_error else "y")
                if tool == "capabilities":
                    assert result.structured_content == {
                        "project_id": project,
                        "operations": sorted(allow - {"export"}),
                        "can_export": "export" in allow,
                    }
        did[granted] = " ".join(answers)
        # a tool that is refused for want of a grant is not offered either
        granted_tools = {
            name
            for name, answer in zip(CALLS[:7], answers, strict=False)
            if answer == "y"
        }
        assert offered == granted_tools, granted
    return did


def test_every_grant_set_decides_as_version_1_did(
    private_data_directory: Path, tmp_path: Path
) -> None:
    with sidecar(private_data_directory, secrets.token_hex(32), code=CODE) as service:
        did = asyncio.run(decisions(f"http://127.0.0.1:{service.port}", tmp_path))
    assert len(DECIDES) == 16  # every set of the four grants
    assert did == DECIDES
