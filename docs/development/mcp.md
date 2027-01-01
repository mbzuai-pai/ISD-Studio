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

The server finds the service's secret in the record that the service keeps in the Studio data folder ([Local interfaces](local-interfaces.md#service-secret-and-threat-model)), so it must run under the same user account as the service. MCP hosts usually start servers with a reduced environment. If the service uses `ISD_STUDIO_DATA_DIR`, add the same value to the server's entry, for example `"env": {"ISD_STUDIO_DATA_DIR": "/absolute/path/to/data"}`.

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

With these grants, `train` is absent from tool discovery and a direct call is denied. An export such as `../outside.json` is denied even though the session has export permission. If the service uses `ISD_STUDIO_DATA_DIR`, pass `env={"ISD_STUDIO_DATA_DIR": ...}` to `StdioServerParameters` as well.

## A session's server

With `ISD_STUDIO_SESSION_TOKEN_FILE` in its environment the server is another one: the tools of one agent session in one project. It takes `--project-id <uuid>` and `--agent-session <id>` alone, and stops if the token is for another project or session. Where Studio is not running or does not serve the session, whether when the server starts or later, the server stays up and answers each call with: “Studio is not running, or does not serve this session; open the project in Studio.” The file names the service and holds the token; the service proves that it knows the token before the token is sent, and the service's record is never read. None of version 1's tools or options are there, and without the variable nothing changes.

For a program outside Studio, the person makes an external session, which gives the path of the token file, and grants it what it may submit. Studio gives the same server to each session that it starts: the `isd` entry of the session's configuration, with the token file's path in that entry's `env` and nowhere else, started as `isd-runtime mcp` in a frozen build and as `python -P -m isd_studio.mcp` otherwise, so that the project folder, where it is started, adds no code to it. A session that cannot be given it starts without it and says so in its log. The service has no route that starts a session yet.

| Tool | Route of the project | Who decides |
| --- | --- | --- |
| `workspace_describe` | none (`GET /session` at the start) | – |
| `workspace_resolve`, `workspace_get`, `workspace_list`, `jobs_status`, `jobs_result`, `jobs_list` | `GET resolve`, `resource`, `resources` | Every session of the project reads. |
| `workspace_state`, `workspace_changes` | `GET state`, `changes` | Every session reads; what the person has open and selected needs `workspace.view`. |
| `jobs_submit` | `POST commands` (`jobs.submit`) | The session's `jobs.submit` grant for the operation; without it the person is asked. A `read-only` session is refused. |
| `jobs_cancel` | `POST commands` (`jobs.cancel`) | A session cancels its own job, and any other only with the person's yes. A `read-only` session is refused, and an `ask` one asks the person first. |
| `workspace_command` | `GET commands/{id}` | A session's own commands. |

`workspace_describe` gives the operations with the JSON Schema of each one's parameters, and the names of the models, workflows and Atlas dictionaries that Studio knows, installed or not. A job's parameters and result are given by `jobs_result` as JSON text, 20,000 characters at a time. Where a job needs the person's yes, `jobs_submit` answers `pending_approval`, and the person is asked in the session: allow once, deny, or deny and stop. Nothing runs until they say yes, no tool call waits for it, and `workspace_command` tells what came of the command; the same asked again under another ID is refused while the question is open. Where the person denies it and writes why, the command's message quotes their words, cut and cleaned as the card's text is, to the session that asked. Where a command still keeps what was asked, `workspace_command` leaves out parameters that are too long for one answer, as `jobs_status` does. The question ends unanswered when the turn that asked is stopped, when the session ends and when the service restarts, and the command has then expired. An external session cannot wait for one and is answered `denied`, with the grant that is missing. A command that went out and got no answer can be made again with the `command_id` that the error names: it is applied once. `jobs_submit` takes a dataset or a probe pinned as `workspace_list` and `workspace_get` give it. Where `jobs_status` or `jobs_result` says `unrecorded`, the job has ended and its outputs are not listed yet.

## What the grants rest on

The grants bind what the agent does through this MCP server. They hold because the agent has no other way to use the service. The Studio service refuses every request that does not carry its per-launch secret. The MCP server reads that secret from the service's record and sends it only to the service, after checking that the service knows it. No tool returns it, and tool results and errors never contain it. An agent whose tools are these MCP tools, or these and general HTTP requests, therefore cannot reach other projects or other routes.

The grants do not hold against an agent that can run commands, execute code or read files under your account. Such an agent can read the service's record, or run `isd-studio auth-header`, and call every route directly, as any program running as you can (see the [threat model](local-interfaces.md#service-secret-and-threat-model)). Do not give such tools to an agent whose Studio access must stay within these grants, or run that agent under another account or in a sandbox that cannot read your Studio data folder.
