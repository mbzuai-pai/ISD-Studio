# Scientific tools for a local MCP client

ISD Studio provides a stdio MCP server using the official MCP Python SDK. It connects to the existing local Studio service and reuses its scientific jobs. The person launching the server chooses the Studio project, export directory and permitted operations. Start with a dedicated project if its scientific results should be isolated from other work.

## Start a scoped session

Install the `mcp` extra alongside `cli` and `runtime`. From a checkout use `uv sync --locked --extra cli --extra runtime --extra mcp`. Start the local service and set up the optional scientific resources as described in [Local interfaces](local-interfaces.md).

```sh
isd-studio serve --port 8765
```

In another terminal, create a project with `isd-studio create-project "Agent experiment"`, note its ID and create a directory for exports. Configure your MCP host to launch the installed program with arguments like these, substituting your own absolute paths and project ID.

```json
{
  "mcpServers": {
    "isd-studio": {
      "command": "/absolute/path/to/venv/bin/isd-studio-mcp",
      "args": [
        "--url", "http://127.0.0.1:8765",
        "--project-id", "1",
        "--workspace", "/absolute/path/to/exports",
        "--allow", "predict",
        "--allow", "export"
      ]
    }
  }
}
```

On Windows the console script is in the environment's `Scripts` directory. Restart the MCP server after changing permissions. The service URL must be a local loopback origin. This MCP server communicates with its client over stdin/stdout.

| Tool | Access |
| --- | --- |
| `capabilities` | Lists the configured project and the scientific operations granted to this session. |
| `job_status`, `job_result` | Read Predict, Interpret or Train jobs belonging to the configured project, including eligible existing jobs after reconnecting. |
| `predict`, `interpret`, `train` | Available when the launcher grants the named operation and the runtime advertises it. Each tool submits a job in the configured project. Train can create a managed probe artifact there. |
| `export_result` | Requires `--allow export`. Writes a new JSON file directly inside the chosen export directory. Absolute paths, subdirectories, parent traversal, existing files and symlinks are refused. |

The default is read-only within the selected project. Scientific inputs are inline operation parameters; the MCP server provides no general file reader, shell tool, resource installer or generic REST proxy. Use Studio to import a labeled dataset into the project before granting Train. The workspace directory governs explicit file exports; the runtime keeps its managed job history and artifacts in its normal Studio data directory.

## Example using the official Python client

Use the yeast RNA `predict.json` from the [local interface guide](local-interfaces.md). Set `PROJECT` to the project ID and `EXPORTS` to an existing directory. Run this example using the Python environment with the MCP extra.

```python
import asyncio
import json
import os
import sys
from pathlib import Path

from mcp import Client, StdioServerParameters


async def run():
    server = StdioServerParameters(
        command=sys.executable,
        args=[
            "-m",
            "isd_studio.mcp",
            "--url",
            "http://127.0.0.1:8765",
            "--workspace",
            os.environ["EXPORTS"],
            "--project-id",
            os.environ["PROJECT"],
            "--allow",
            "predict",
            "--allow",
            "export",
        ],
    )
    async with Client(server) as agent:
        print([tool.name for tool in (await agent.list_tools()).tools])
        launch = await agent.call_tool(
            "predict",
            {
                "parameters": json.loads(Path("predict.json").read_text()),
                "device": "cpu",
            },
        )
        if launch.is_error:
            raise RuntimeError(launch.content)
        job_id = launch.structured_content["id"]
        while True:
            reply = await agent.call_tool("job_status", {"job_id": job_id})
            state = reply.structured_content
            if state["status"] == "succeeded":
                break
            if state["status"] in {"failed", "cancelled"}:
                raise RuntimeError(state["error"])
            await asyncio.sleep(0.25)
        result = await agent.call_tool("job_result", {"job_id": job_id})
        print(result.structured_content["result"]["records"][0]["output"])
        saved = await agent.call_tool(
            "export_result", {"job_id": job_id, "filename": f"yeast-{job_id}.json"}
        )
        if saved.is_error:
            raise RuntimeError(saved.content)


asyncio.run(run())
```

With these grants, `train` is absent from tool discovery and a direct call is denied. An export such as `../outside.json` is denied even though the session has export permission. These grants bind only what the agent does through this MCP server. The Studio REST service does not authenticate local programs, so an agent that also has a shell, code execution or an HTTP tool can reach every project directly. Do not give such tools to an agent whose Studio access must stay within these grants.
