"""The service's side of the agent sessions: what it hands the bridge (ADR 0002, section
1), and the bridge's core and the launcher built on that.

Nothing mounts it yet. A session has none of ISD's tools and its messages carry no
attachment; both are refused in words until the service can do them.
"""

import re
from collections.abc import Callable, Mapping, Sequence
from pathlib import Path
from typing import NamedTuple

from isd_agent_bridge.codex import CodexAdapter
from isd_agent_bridge.core import Core
from isd_agent_bridge.errors import AdapterError
from isd_agent_bridge.eventlog import file_logs
from isd_agent_bridge.host import BridgeHost, SessionTokens
from isd_agent_bridge.index import SessionIndex
from isd_agent_bridge.interface import ApprovalReply, Json, UserTurn
from isd_studio import safeguards
from isd_studio.agent_launcher import AgentLauncher
from isd_studio.agent_records import AgentRunRecords
from isd_studio.external import external_env
from isd_studio.paths import data_directory
from isd_studio.policy.state import SettingsStore
from isd_studio.workspace.projects import Projects
from isd_workspace_protocol import Actor, Command, ResourceRef

NO_ATTACHMENTS = (
    "A message to an agent cannot carry an attachment yet. Take it off and send the "
    "words alone."
)
NO_TOOLS = "An agent session cannot use ISD's own tools yet."

# A variable that says by its name that it holds a credential: these endings, and the
# names that ADR 0006 or a much used program gives which have none of them
_CREDENTIAL = re.compile(
    r"(?:^|_)(?:API_?KEY|API_?TOKEN|ACCESS_?TOKEN|TOKEN|PAT|PASSWORD"
    r"|SECRET|SECRET_KEY|SECRET_KEY_BASE|ACCESS_KEY|PRIVATE_KEY)$"
    r"|^(?:PGPASSWORD|MYSQL_PWD|OPENAI_KEY|AWS_BEARER_TOKEN_BEDROCK)$",
    re.IGNORECASE,
)
SHORTEST_CREDENTIAL = 12
"""A shorter value is left: it would be found in ordinary words wherever they stand."""


class AgentParts(NamedTuple):
    """The bridge as one service runs it."""

    launcher: AgentLauncher  # the routes' ``Agents``; its ``core`` is the bridge's
    codex: CodexAdapter


def agent_parts(
    projects: Projects,
    settings: SettingsStore,
    tokens: SessionTokens,
    *,
    secrets: Sequence[str],
    environment: Callable[[], dict[str, str]] = external_env,
    codex: Callable[[BridgeHost], CodexAdapter] = CodexAdapter,
) -> AgentParts:
    """``secrets`` are the service's own, and ``environment`` gives what the service was
    started with, as a program it starts gets it."""

    def inherited() -> dict[str, str]:
        return child_environment(environment())

    # An agent may print its environment. A runtime has it whole (ADR 0006, section 3),
    # and a session's events are kept in the project's folder, which people share
    hidden = [*secrets, *credential_values(inherited())]
    safeguards.SECRETS.add(*hidden)
    records = AgentRunRecords(projects)
    host = BridgeHost(
        data_dir=data_directory(),
        tokens=tokens,
        authorize=_no_tools,
        workspace_approvals=_NoWorkspaceApprovals(),
        references=_NoReferences(),
        runs=records,
        mcp_command=(),  # no session has ISD's server yet
        child_environment=inherited,
    )
    runtime = codex(host)
    core = Core(
        {"codex": runtime},
        logs=file_logs(host, home=Path.home()),
        listing=SessionIndex(records),
        own_secrets=hidden,
        workspace=host.workspace_approvals,
        check=_words_only,
    )
    launcher = AgentLauncher(core, projects, settings, tokens, records)
    return AgentParts(launcher, runtime)


def child_environment(inherited: Mapping[str, str]) -> dict[str, str]:
    """``inherited`` without Studio's own variables (ADR 0006, section 3)."""
    return {
        name: value
        for name, value in inherited.items()
        if not name.upper().startswith("ISD_STUDIO_")
    }


def credential_values(environment: Mapping[str, str]) -> list[str]:
    """What no session's events may hold of an environment."""
    return [
        value
        for name, value in environment.items()
        if _CREDENTIAL.search(name) and len(value) >= SHORTEST_CREDENTIAL
    ]


def _words_only(turn: UserTurn) -> None:
    if turn.attachments:
        raise AdapterError(NO_ATTACHMENTS)


async def _no_tools(command: Command, actor: Actor, targets: Sequence[Json]) -> Json:
    raise AdapterError(NO_TOOLS)


class _NoWorkspaceApprovals:
    async def answer(self, reply: ApprovalReply) -> None:
        raise AdapterError(NO_TOOLS)

    async def expire(self, approval_id: str) -> None:
        """No request of the workspace is made, so none is left to expire."""


class _NoReferences:
    async def resolve(self, ref: ResourceRef) -> Json:
        raise AdapterError(NO_ATTACHMENTS)

    async def pin(self, ref: ResourceRef) -> ResourceRef:
        raise AdapterError(NO_ATTACHMENTS)

    async def freeze_selection(self, project: ResourceRef) -> ResourceRef:
        raise AdapterError(NO_ATTACHMENTS)
