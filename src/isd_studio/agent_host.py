"""The service's side of the agent sessions: what it hands the bridge (ADR 0002, section
1), and the bridge's core and the launcher built on that.

Nothing mounts it yet. A session that is started is given Studio's tool server, which
reaches the service with the session's token; ``authorize`` is not the bridge's to call,
and refuses in words. A message may carry references to things of the project
(``agent_references``).
"""

import logging
import re
import sys
from collections.abc import Callable, Mapping, Sequence
from importlib.util import find_spec
from pathlib import Path
from typing import NamedTuple

from isd_agent_bridge.codex import CodexAdapter
from isd_agent_bridge.core import Core
from isd_agent_bridge.errors import AdapterError
from isd_agent_bridge.eventlog import file_logs
from isd_agent_bridge.host import BridgeHost, SessionTokens
from isd_agent_bridge.index import SessionIndex
from isd_agent_bridge.interface import ApprovalReply, Json, McpServer
from isd_studio import agent_skills, safeguards
from isd_studio.agent_asks import SessionQuestions
from isd_studio.agent_folders import AgentFolders
from isd_studio.agent_launcher import AgentLauncher
from isd_studio.agent_records import AgentRunRecords
from isd_studio.agent_references import MessageReferences
from isd_studio.external import external_env
from isd_studio.paths import data_directory
from isd_studio.policy.state import SettingsStore
from isd_studio.workspace.commands import Commands
from isd_studio.workspace.projects import Projects
from isd_workspace_protocol import Actor, Command

NO_TOOLS = "An agent session cannot use ISD's own tools yet."
_log = logging.getLogger(__name__)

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
    commands: Commands | None = None,
    tools: Callable[[], tuple[str, ...]] | None = None,
    environment: Callable[[], dict[str, str]] = external_env,
    codex: Callable[[BridgeHost], CodexAdapter] = CodexAdapter,
) -> AgentParts:
    """``secrets`` are the service's own, and ``environment`` gives what the service was
    started with, as a program it starts gets it. ``commands`` are the service's: a
    session's command that waits is then put to the person in the session, and this is
    to be called on the service's event loop. ``tools`` says how Studio's tool server
    is started (``tool_server``)."""

    def inherited() -> dict[str, str]:
        return child_environment(environment())

    # An agent may print its environment. A runtime has it whole (ADR 0006, section 3),
    # and a session's events are kept in the project's folder, which people share
    hidden = [*secrets, *credential_values(inherited())]
    safeguards.SECRETS.add(*hidden)
    records = AgentRunRecords(projects)
    references = MessageReferences(projects)
    data = data_directory()
    files = _studios_skills()
    questions = None if commands is None else SessionQuestions(commands, projects)
    served = (tools or tool_server)()
    host = BridgeHost(
        data_dir=data,
        tokens=tokens,
        authorize=_no_tools,
        workspace_approvals=questions or _NoWorkspaceApprovals(),
        references=references,
        runs=records,
        mcp_command=served,
        child_environment=inherited,
    )
    runtime = codex(host)
    core = Core(
        {"codex": runtime},
        logs=file_logs(host, home=Path.home()),
        listing=SessionIndex(records),
        own_secrets=hidden,
        workspace=host.workspace_approvals,
        pin=host.references.pin,
        render=references.render,
        folders=AgentFolders(projects),
    )
    if questions is not None:
        questions.core = core
    launcher = AgentLauncher(
        core,
        projects,
        settings,
        tokens,
        records,
        servers=_studios_server(served),
        skills=lambda: [agent_skills.prepare(data, files)],
    )
    return AgentParts(launcher, runtime)


def tool_server() -> tuple[str, ...]:
    """The program that serves Studio's tools from this installation, and its first
    arguments (ADR 0002, section 6); nothing where it has no server."""
    if find_spec("mcp") is None:  # an extra of the package, which a build may leave out
        return ()
    if getattr(sys, "frozen", False):
        return (sys.executable, "mcp")
    # -P: the folder that the server is started in, a project's, adds no code to it
    return (sys.executable, "-P", "-m", "isd_studio.mcp")


def _studios_server(
    command: tuple[str, ...],
) -> Callable[[str, str, Path], list[McpServer] | None]:
    def servers(
        project: str, session_id: str, token_file: Path
    ) -> list[McpServer] | None:
        """Studio's own server for one session, where there is one. The token reaches it
        by its file alone: its path is no secret, and nothing else of the token is here
        (ADR 0002, section 3)."""
        if not command:  # a build without the 'mcp' extra
            return None
        program, *first = command
        return [
            McpServer(
                name="isd",
                origin="studio",
                transport="stdio",
                command=program,
                args=[*first, "--project-id", project, "--agent-session", session_id],
                env={"ISD_STUDIO_SESSION_TOKEN_FILE": str(token_file)},
            )
        ]

    return servers


def _studios_skills() -> dict[str, bytes]:
    """Studio's skills, read once as the service starts, so that an installation that is
    upgraded or cleaned up under a running service gives no session half a skill. Where
    they cannot be read there are none, which ``prepare`` refuses for each session."""
    try:
        return agent_skills.shipped()
    except Exception as error:  # noqa: BLE001 - the service does not need them
        why = agent_skills.why(error)
        _log.warning("Studio's skills could not be read: %s", why)
        return {}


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


async def _no_tools(command: Command, actor: Actor, targets: Sequence[Json]) -> Json:
    raise AdapterError(NO_TOOLS)


class _NoWorkspaceApprovals:
    async def answer(self, reply: ApprovalReply) -> None:
        raise AdapterError(NO_TOOLS)

    async def expire(self, approval_id: str) -> None:
        """No request of the workspace is made, so none is left to expire."""

    def mark(self) -> int:
        return 0

    def stopped(self, session_id: str, since: int) -> None:
        """Nothing was asked, so a Stop voids nothing."""
