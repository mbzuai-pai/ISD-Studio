"""Run one scripted scenario: a fresh project, a fresh app-server, one thread, one turn."""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from codex_proto import env, fakeproject
from codex_proto.approvals import Broker
from codex_proto.rpc import AppServer, Json
from codex_proto.session import (
    TurnOutcome,
    isd_mcp_config,
    merge_config,
    run_turn,
    studio_only_config,
    thread_params,
)


@dataclass
class Scenario:
    tag: str
    project: Path
    siblings: dict[str, Path]
    server: AppServer
    broker: Broker
    thread_id: str
    thread: Json
    outcome: TurnOutcome | None
    mcp_log: Path
    extra: dict[str, Any] = field(default_factory=dict)

    def exists(self, name: str) -> bool:
        return (self.project / name).exists()

    def agent_text(self) -> str:
        if self.outcome is None:
            return ""
        return " ".join(
            i["text"]
            for i in self.outcome.items("agentMessage")
            if i.get("phase") != "commentary"
        )

    def mcp_events(self) -> list[Json]:
        import json

        if not self.mcp_log.exists():
            return []
        return [
            json.loads(line)
            for line in self.mcp_log.read_text().splitlines()
            if line.strip()
        ]


async def start_scenario(
    tag: str,
    *,
    preset: str = "project",
    script: dict[str, list[Any]] | None = None,
    mcp: bool = False,
    mcp_mode: str | None = "approve",
    ephemeral: bool = True,
    thread_config: Json | None = None,
    overrides: list[str] | None = None,
    codex_home: Path | None = None,
    reviewer: str | None = "user",
    instructions: str | None = None,
    project_name: str | None = None,
    capabilities: Json | None = None,
    approval_policy: Any = None,
    studio_only: bool = True,
    **mcp_options: Any,
) -> Scenario:
    """Start a project, an app-server and a thread, with Studio configuration only by default.

    ``studio_only`` switches off the MCP servers of the user's own configuration and the apps
    and plugins features for this thread, as Studio's "Studio configuration only" setting
    would. The committed recordings were made before this default; see the page.
    """
    root = env.scratch()
    project = fakeproject.make_project(root, project_name or tag)
    siblings = fakeproject.make_siblings(root)
    broker = Broker(script)
    server = AppServer(
        codex=env.codex_binary(),
        cwd=project,
        stderr_path=env.logs() / f"{tag}.err",
        record_path=env.recordings() / f"{tag}.raw.jsonl",
        config_overrides=overrides or [],
        on_server_request=broker,
        codex_home=codex_home,
    )
    await server.start()
    await server.initialize(capabilities=capabilities)
    config: Json = {}
    if studio_only:
        config = await studio_only_config(server, project)
    config = merge_config(config, thread_config)
    mcp_log = env.logs() / f"{tag}.mcp.jsonl"
    mcp_log.write_text("")
    if mcp:
        config = merge_config(
            config,
            isd_mcp_config(
                token_file=siblings["tokens"] / "session-1.token",
                log_file=mcp_log,
                approval_mode=mcp_mode,
                **mcp_options,
            ),
        )
    params = thread_params(
        project,
        model=env.model(),
        preset=preset,
        config=config,
        ephemeral=ephemeral,
        reviewer=reviewer,
        instructions=instructions,
    )
    if approval_policy is not None:
        params["approvalPolicy"] = approval_policy
    started = await server.request("thread/start", params)
    return Scenario(
        tag=tag,
        project=project,
        siblings=siblings,
        server=server,
        broker=broker,
        thread_id=started["thread"]["id"],
        thread=started,
        outcome=None,
        mcp_log=mcp_log,
    )


async def play(
    sc: Scenario, prompt: str, *, preset: str = "project", **kwargs: Any
) -> Scenario:
    sc.outcome = await run_turn(
        sc.server, sc.thread_id, prompt, model=env.model(), preset=preset, **kwargs
    )
    return sc
