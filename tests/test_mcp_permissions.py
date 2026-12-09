import asyncio
import json
import os
import secrets
import sys
from pathlib import Path

from mcp import Client, StdioServerParameters
from mcp.types import CallToolResult, TextContent

from isd_studio.client import StudioClient


def text(result: CallToolResult) -> str:
    return " ".join(c.text for c in result.content if isinstance(c, TextContent))


async def exercise(tmp: Path) -> None:
    # The fixture only replaces the scientific calculation. The actual local
    # HTTP service, project store, job queue and both stdio protocol ends run.
    code = (
        "from isd_studio import runtime\n"
        "runtime.JOB_HANDLERS['models.predict']=lambda p,c: {'fixture_record':p['id']}\n"
        "runtime.JOB_CHECKS.pop('models.predict')\n"
        "runtime.main()"
    )
    service = await asyncio.create_subprocess_exec(
        sys.executable,
        "-c",
        code,
        env={
            **os.environ,
            "ISD_STUDIO_PORT": "0",
        },
        stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE,
    )
    assert service.stdout is not None and service.stdin is not None
    try:
        service.stdin.write(secrets.token_hex(32).encode() + b"\n")
        await service.stdin.drain()
        port = int(await asyncio.wait_for(service.stdout.readline(), 10))
        url = f"http://127.0.0.1:{port}"
        sdk = StudioClient(url)
        project = sdk.create_project("Allowed")["id"]
        other = sdk.create_project("Other")["id"]
        forbidden = sdk.predict({"id": "private"}, project_id=other, device="cpu")["id"]
        sdk.wait(forbidden, timeout=3)
        work = tmp / "exports"
        work.mkdir()
        for bad, reason in (
            (["--project-id", "999", "--workspace", str(work)], "Project 999"),
            (
                ["--project-id", str(project), "--workspace", str(tmp / "no")],
                "workspace",
            ),
        ):
            launch = await asyncio.create_subprocess_exec(
                sys.executable,
                "-m",
                "isd_studio.mcp",
                "--url",
                url,
                *bad,
                stdin=asyncio.subprocess.DEVNULL,
                stderr=asyncio.subprocess.PIPE,
            )
            _, err = await asyncio.wait_for(launch.communicate(), 20)
            assert launch.returncode == 1
            assert reason in err.decode() and "Traceback" not in err.decode()
        args = [
            "-m",
            "isd_studio.mcp",
            "--url",
            url,
            "--workspace",
            str(work),
            "--project-id",
            str(project),
        ]
        # MCP hosts start the server with a reduced environment. A service that uses
        # its own data folder is named in the host's configuration, as here.
        data = {"ISD_STUDIO_DATA_DIR": os.environ["ISD_STUDIO_DATA_DIR"]}
        async with Client(
            StdioServerParameters(
                command=sys.executable,
                args=args + ["--allow", "predict", "--allow", "export"],
                env=data,
            )
        ) as agent:
            tools = await agent.list_tools()
            assert {t.name for t in tools.tools} == {
                "capabilities",
                "job_status",
                "job_result",
                "predict",
                "export_result",
            }
            denied = await agent.call_tool("train", {"parameters": {}})
            assert denied.is_error
            receipt = await agent.call_tool("predict", {"parameters": {"id": "sample"}})
            assert not receipt.is_error and receipt.structured_content is not None
            key = receipt.structured_content["id"]
            assert sdk.wait(key, timeout=3)["status"] == "succeeded"
            status = await agent.call_tool("job_status", {"job_id": key})
            assert (
                status.structured_content
                and status.structured_content["status"] == "succeeded"
            )
            got = await agent.call_tool("job_result", {"job_id": key})
            assert got.structured_content == {"result": {"fixture_record": "sample"}}
            private = await agent.call_tool("job_result", {"job_id": forbidden})
            assert private.is_error and "private" not in str(private.content)
            # Another project's job and a missing job are indistinguishable.
            other = await agent.call_tool("job_status", {"job_id": forbidden})
            missing = await agent.call_tool("job_status", {"job_id": 10**6})
            assert other.is_error and missing.is_error
            assert text(other).endswith(
                f"Job {forbidden} is not available in this project."
            )
            assert text(other).replace(str(forbidden), "N") == text(missing).replace(
                str(10**6), "N"
            )
            # The service's validation reason reaches the agent.
            device = await agent.call_tool(
                "predict", {"parameters": {"id": "sample"}, "device": "tpu"}
            )
            assert device.is_error and "HTTP 422" in text(device)
            for filename in (
                "../outside.json",
                str(tmp / "outside.json"),
                r"..\outside.json",
                "CON.json",
            ):
                answer = await agent.call_tool(
                    "export_result", {"job_id": key, "filename": filename}
                )
                assert answer.is_error
            assert not (tmp / "outside.json").exists()
            if os.name != "nt":
                # A dangling symlink must not redirect a new export outside the workspace.
                (work / "linked.json").symlink_to(tmp / "outside.json")
                linked = await agent.call_tool(
                    "export_result", {"job_id": key, "filename": "linked.json"}
                )
                assert linked.is_error and not (tmp / "outside.json").exists()
            exported = await agent.call_tool(
                "export_result", {"job_id": key, "filename": "result.json"}
            )
            assert not exported.is_error
            assert json.loads((work / "result.json").read_text()) == {
                "fixture_record": "sample"
            }
            duplicate = await agent.call_tool(
                "export_result", {"job_id": key, "filename": "result.json"}
            )
            assert duplicate.is_error
        async with Client(
            StdioServerParameters(command=sys.executable, args=args, env=data)
        ) as readonly:
            assert {t.name for t in (await readonly.list_tools()).tools} == {
                "capabilities",
                "job_status",
                "job_result",
            }
            assert (
                await readonly.call_tool("predict", {"parameters": {"id": "ungranted"}})
            ).is_error
            prior = await readonly.call_tool("job_result", {"job_id": key})
            assert prior.structured_content == {"result": {"fixture_record": "sample"}}
    finally:
        service.stdin.close()
        try:
            await asyncio.wait_for(service.wait(), 10)
        except TimeoutError:
            service.kill()
            await service.wait()


def test_stdio_tools_enforce_grants_project_and_export_directory(
    tmp_path: Path,
) -> None:
    asyncio.run(exercise(tmp_path))
