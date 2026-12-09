"""Expose a fixed set of tools over stdio for one authorized Studio project."""

import argparse
import json
import ntpath
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path, PureWindowsPath
from typing import Any

from mcp.server import MCPServer
from mcp.server.mcpserver.exceptions import ToolError

from isd_studio.client import DEFAULT_URL, StudioClient, StudioError

OPERATIONS = {
    "predict": "models.predict",
    "interpret": "atlas.inspect",
    "train": "models.train_probe",
}


def _reserved_name(name: PureWindowsPath) -> bool:
    # Python 3.13 moved Windows device-name checks to ntpath.isreserved.
    check = getattr(ntpath, "isreserved", None)
    return bool(check(str(name))) if check else name.is_reserved()


@contextmanager
def _service_errors() -> Iterator[None]:
    # The MCP SDK hides the text of unexpected exceptions from the client. Pass on
    # the service's reason, such as an invalid device, so an agent can correct it.
    try:
        yield
    except StudioError as exc:
        raise ToolError(str(exc)) from exc


def build_server(
    client: StudioClient, project_id: int, workspace: Path, allow: set[str]
) -> MCPServer:
    if project_id <= 0 or not workspace.is_dir():
        raise ValueError(
            "Choose an existing workspace directory and a positive project ID."
        )
    if allow - {*OPERATIONS, "export"}:
        raise ValueError("Unknown MCP permission.")
    workspace = workspace.resolve(strict=True)
    client.project(project_id)
    available = set(client.operations())
    enabled = {
        name: op for name, op in OPERATIONS.items() if name in allow and op in available
    }
    server = MCPServer(
        "ISD Studio",
        instructions="Local scientific tools scoped to one project. Poll submitted jobs by ID.",
    )

    def authorized_job(job_id: int) -> dict[str, Any]:
        try:
            job: dict[str, Any] | None = client.job(job_id)
        except StudioError as exc:
            if exc.status != 404:
                raise ToolError(str(exc)) from exc
            job = None
        # A missing job and another project's job get the same answer, so a
        # session cannot learn which job IDs exist outside its project.
        if (
            job is None
            or job["project_id"] != project_id
            or job["operation"] not in OPERATIONS.values()
        ):
            raise ToolError(f"Job {job_id} is not available in this project.")
        return job

    def completed_result(job_id: int) -> Any:
        job = authorized_job(job_id)
        if job["status"] != "succeeded":
            raise ToolError(
                f"Job {job_id} is {job['status']}: {job.get('error') or 'no result yet'}"
            )
        return job["result"]

    @server.tool()
    def capabilities() -> dict[str, Any]:
        """List this session's project, granted scientific operations and export permission."""
        return {
            "project_id": project_id,
            "operations": sorted(enabled),
            "can_export": "export" in allow,
        }

    @server.tool()
    def job_status(job_id: int) -> dict[str, Any]:
        """Read progress and errors for a scientific job in the configured project."""
        job = authorized_job(job_id)
        return {
            key: job[key]
            for key in (
                "id",
                "project_id",
                "operation",
                "device",
                "status",
                "progress",
                "message",
                "error",
            )
        }

    @server.tool()
    def job_result(job_id: int) -> dict[str, Any]:
        """Read a successful scientific job result from the configured project."""
        return {"result": completed_result(job_id)}

    def register(name: str, operation: str) -> None:
        @server.tool(
            name=name,
            description=f"Submit {operation} in the authorized project using its JSON parameters. Poll the returned job ID.",
        )
        def submit(parameters: dict[str, Any], device: str = "cpu") -> dict[str, Any]:
            with _service_errors():
                job = client.submit(
                    operation, parameters, project_id=project_id, device=device
                )
            return {
                key: job[key]
                for key in ("id", "project_id", "operation", "device", "status")
            }

    for name, op in enabled.items():
        register(name, op)

    if "export" in allow:

        @server.tool()
        def export_result(job_id: int, filename: str) -> dict[str, str]:
            """Create a new JSON file directly in the authorized workspace."""
            # Restrict both POSIX and Windows path syntax, including device names
            # and alternate data streams, regardless of the MCP host platform.
            windows = PureWindowsPath(filename)
            if (
                not filename
                or "/" in filename
                or "\\" in filename
                or ":" in filename
                or _reserved_name(windows)
                or not filename.lower().endswith(".json")
            ):
                raise ToolError(
                    "Choose a single JSON filename inside the authorized workspace."
                )
            target = workspace / filename
            result = completed_result(job_id)
            # Exclusive creation also refuses existing symlinks and existing files.
            try:
                with target.open("x", encoding="utf-8") as stream:
                    json.dump(
                        result, stream, indent=2, ensure_ascii=False, allow_nan=False
                    )
                    stream.write("\n")
            except FileExistsError as exc:
                raise ToolError(
                    "A file already uses that name; choose a new JSON filename."
                ) from exc
            return {"filename": filename}

    return server


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--url", default=DEFAULT_URL, help="Studio loopback REST origin"
    )
    parser.add_argument("--project-id", required=True, type=int)
    parser.add_argument(
        "--workspace",
        required=True,
        type=Path,
        help="Existing directory for explicitly permitted exports",
    )
    parser.add_argument(
        "--allow",
        action="append",
        choices=[*OPERATIONS, "export"],
        default=[],
        help="Grant one named operation. Repeat for multiple grants.",
    )
    args = parser.parse_args()
    try:
        server = build_server(
            StudioClient(args.url), args.project_id, args.workspace, set(args.allow)
        )
    except (StudioError, ValueError) as exc:
        parser.exit(1, f"{parser.prog}: {exc}\n")
    server.run(transport="stdio")
