"""The adapter interface of ADR 0002, section 2, as Pydantic models.

This module is the one place where the interface is written. The ADR's code block and
this file are compared field by field by ``tests/test_agent_bridge_adr.py``.
"""

from collections.abc import AsyncIterator
from datetime import UTC, datetime
from pathlib import Path
from typing import Annotated, Any, Literal, Protocol, Self

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    SecretStr,
    field_validator,
    model_validator,
)

from isd_workspace_protocol import ResourceRef, WorkspaceView

Json = dict[str, Any]


class BridgeModel(BaseModel):
    """What every bridge model shares.

    ``extra="forbid"`` makes a misspelt or unknown field an error instead of a
    silent drop, and keeps ``additionalProperties: false`` in the generated schema.
    That suits what the service validates on the way in: a session spec, a turn, a
    reply. It does **not** suit what is read back from the project folder, which an
    older Studio may open after a newer one wrote it (ADR 0002, section 11): the event
    log (``BridgeEvent``, with ``ApprovalRequest``, ``ApprovalReply`` and ``UserTurn`` in
    its ``data``) and the session index in ``.isd/studio.sqlite3`` (``SessionInfo``'s
    fields, ``ExecutionPolicy``, ``McpServer``, ``SessionApproval``). Their reader must
    ignore unknown fields, and an unknown value of a closed set (``EventKind``,
    ``ApprovalKind``, ``SessionInfo.state``, ``ExecutionPolicy.preset`` and
    ``.network``, ``McpServer.origin`` and ``.transport``, ``ApprovalReply.scope``,
    an attachment's ``type``) must not fail the record: an unknown event kind is
    shown as a ``provider`` event, and an unknown preset or network setting is never
    read as a looser one. More generally, an unknown value never grants more: a
    session approval or grant of an unknown kind is not applied, and an MCP server of
    an unknown origin or transport is not started. A record that is written back, such
    as a row of the session index, keeps the fields and values it did not know, so
    that an older Studio does not erase what a newer one wrote. That reader is decided
    when the store is built.

    The rule behind it: a model that is read back from a project folder accepts the
    fields and values it does not know. The strict check stays where Studio creates
    the value. Nothing is stored yet, so nothing here implements it; the piece that
    adds the store does.

    ``protected_namespaces=()`` lets ``Capabilities.model_listing`` keep the name the
    ADR gives it on every Pydantic 2 release.

    A timestamp must carry a time zone and is held in UTC. A time with a local offset
    would put the machine's time zone into recordings and fixtures, which this
    repository scrubs.
    """

    model_config = ConfigDict(extra="forbid", protected_namespaces=())

    @field_validator("*", mode="after")
    @classmethod
    def _timestamps_are_utc(cls, value: Any) -> Any:
        if isinstance(value, datetime):
            if value.utcoffset() is None:
                raise ValueError("a timestamp needs a time zone; Studio writes UTC")
            return value.astimezone(UTC)
        return value


def _is_project_uri(ref: ResourceRef) -> bool:
    """``isd://<uuid>/``: a project's own reference, with no path and no pin."""
    parsed = ref.parsed()
    return parsed.project is not None and not parsed.path and parsed.version is None


class RuntimeStatus(BridgeModel):
    provider: str  # "codex", "claude-code"
    installed: bool
    # the user's installation, or a path set in Studio; never bundled
    executable: Path | None
    version: str | None
    supported: bool  # inside the adapter's tested version range
    problems: list[str]


class AuthStatus(BridgeModel):
    state: Literal["signed-in", "signed-out", "unknown"]
    # the runtime's label: "chatgpt", "apiKey", "claude.ai", "oauth_token", "api_key", ...
    method: str | None
    # Codex "chatgpt"; Claude "claude.ai" or "oauth_token" (ADR 0001, condition 2)
    subscription: bool | None
    plan: str | None  # e.g. Codex planType
    sign_in_pending: str | None  # login ID of a sign-in started with sign_in()
    error: str | None  # why the last sign-in failed
    how_to_sign_in: str | None  # shown where Studio does not run the sign-in itself
    raw: Json  # the runtime's answer, without the account e-mail or other identifiers


class ModelOption(BridgeModel):
    id: str
    label: str
    default: bool
    reasoning_efforts: list[str]  # [] when the runtime exposes none
    raw: Json


class Capabilities(BridgeModel):
    model_listing: Literal["runtime", "static"]
    # Codex: "chatgpt", "chatgptDeviceCode", "apiKey"; Claude: none
    sign_in_methods: list[str]
    mid_turn_input: Literal["steer", "queue", "none"]
    fork: bool
    approval_kinds: list[str]  # subset of ApprovalKind
    reasoning: Literal["summary", "full", "none"]
    plan_events: bool
    turn_diff: bool
    cost_reported: bool
    sandbox: Literal["commands-and-edits", "commands-only", "none"]  # on this system
    # how far use_runtime_config=False isolates
    studio_config_only: Literal["full", "partial"]
    # ExecutionPolicy.network "allowlist"; the panel offers it only when True
    network_allowlist: bool
    # ExecutionPolicy.preset "project", on this system; True only where its issue
    # saw a write to the system's temporary folders blocked under it (section 7)
    project_preset: bool
    # ExecutionPolicy.preset "full", on this system; True only where its issue tested it
    full_preset: bool
    # provider-specific, namespaced: "codex.review", "codex.compact", ...
    features: dict[str, Json]


class ExecutionPolicy(BridgeModel):
    """Studio's permission setting for a session; F02 to F04 own the UI; `project` is the default (section 7)."""

    preset: Literal["read-only", "ask", "project", "full"]
    network: Literal["off", "allowlist", "on"]
    allowed_domains: list[str] = []
    extra_writable: list[Path] = []  # granted by the person, outside the project root


class McpServer(BridgeModel):
    name: str  # "isd" is reserved for Studio's own server
    origin: Literal["studio", "user-authorised"]
    transport: Literal["stdio", "http"]
    command: str | None = None
    args: list[str] = []
    env: dict[str, str] = {}  # never secret values
    # variables whose values F02 supplies; written only to an owner-only file
    secret_env: list[str] = []
    url: str | None = None
    required: bool = False

    @model_validator(mode="after")
    def reserve_studio_name(self) -> Self:
        # "reserved for Studio's own server": a user-authorised server cannot take it
        if self.name == "isd" and self.origin != "studio":
            raise ValueError('the name "isd" is reserved for Studio\'s own server')
        return self


class SessionSpec(BridgeModel):
    project: ResourceRef  # the project URI, isd://<uuid>/
    working_directory: Path  # the project root; adapters refuse anything outside it
    model: str | None = None
    reasoning_effort: str | None = None
    policy: ExecutionPolicy
    mcp_servers: list[McpServer]
    # the user's own runtime configuration; False: "Studio configuration only"
    use_runtime_config: bool = True
    # appended to the runtime's prompt, never replacing it
    instructions: str | None = None
    provider_options: Json = {}  # passed through untouched, e.g. {"serviceTier": "fast"}
    # folders of skills for the runtime, one folder per skill in each; absolute paths
    skill_folders: list[Path] = []

    @model_validator(mode="after")
    def project_is_a_project_uri(self) -> Self:
        if not _is_project_uri(self.project):
            raise ValueError("project is a project's own URI, isd://<uuid>/")
        return self


class SessionSecrets(BridgeModel):
    """Secrets for one session. Never on a command line, stored, logged or put in raw; sections 3 and 4 say where each goes."""

    # A validation error's text does not quote the value it rejected; errors() and
    # json() still carry it, so whoever reports this model's errors passes
    # include_input=False.
    model_config = ConfigDict(hide_input_in_errors=True)

    # ADR 0003; written to an owner-only file, never to an environment
    session_token: SecretStr
    # F02, Claude adapter only: the API key or cloud-provider variables, for the
    # environment or an apiKeyHelper named in --settings (section 4)
    credentials: dict[str, SecretStr] = {}
    # F02: values for user-authorised servers' secret_env
    server_secrets: dict[str, SecretStr] = {}

    def revealed(self) -> list[str]:
        """Every value in plain text, for the code that removes them from what it writes."""
        values = (
            self.session_token,
            *self.credentials.values(),
            *self.server_secrets.values(),
        )
        return [value.get_secret_value() for value in values]


class SessionInfo(BridgeModel):
    session_id: str  # Studio's ID
    run_id: str  # the session's run, .isd/runs/<run id>/ (ADR 0003)
    provider: str
    native_id: str  # Codex thread.id, Claude session_id
    project: ResourceRef
    title: str | None
    created_at: datetime
    updated_at: datetime
    state: Literal[
        "starting", "idle", "running", "awaiting-approval", "closed", "failed"
    ]
    resumable: bool  # the runtime still holds the history

    @model_validator(mode="after")
    def project_is_a_project_uri(self) -> Self:
        if not _is_project_uri(self.project):
            raise ValueError("project is a project's own URI, isd://<uuid>/")
        return self


class ReferenceAttachment(BridgeModel):
    type: Literal["reference"] = "reference"
    ref: ResourceRef  # pinned: a resource, region, file, frozen selection/<ULID> or mark (ADR 0003)
    # UTF-8 byte offsets of its mention in UserTurn.text
    span: tuple[int, int] | None = None


class WorkspaceViewAttachment(BridgeModel):
    type: Literal["workspace-view"] = "workspace-view"
    view: WorkspaceView  # revision, state_rev, focus, open resources; default only with workspace.view


Attachment = Annotated[
    ReferenceAttachment | WorkspaceViewAttachment, Field(discriminator="type")
]


class UserTurn(BridgeModel):
    message_id: str  # set by the panel; joins input.held and input.sent
    text: str
    # one per chip in the tray, at most one workspace view; nothing else is sent
    attachments: list[Attachment] = []

    @model_validator(mode="after")
    def at_most_one_workspace_view(self) -> Self:
        views = [a for a in self.attachments if isinstance(a, WorkspaceViewAttachment)]
        if len(views) > 1:
            raise ValueError("a message carries at most one workspace view")
        return self


class PreparedTurn(BridgeModel):
    """What the core hands an adapter: the attachments rendered once, the same way for every runtime."""

    message_id: str
    text: str  # the person's words, unchanged
    mentions: list[tuple[int, int, str]]  # UTF-8 byte ranges in text, with labels
    context: str  # the rendered attachments; adapters only place it
    files: list[Path]  # files among the reference attachments
    images: list[Path]  # image files among them, sent as images where F05 allows


EventKind = Literal[
    "session.state",
    "session.configured",
    "turn.started",
    "turn.ended",
    "input.held",
    "input.withdrawn",
    "input.sent",
    "input.sending",
    "input.refused",
    "message.delta",
    "message.completed",
    "reasoning.delta",
    "reasoning.completed",
    "plan.updated",
    "tool.started",
    "tool.updated",
    "tool.ended",
    "command.started",
    "command.output",
    "command.ended",
    "file.changed",
    "approval.requested",
    "approval.answered",
    "approval.resolved",
    "usage",
    "notice",
    "error",
    "provider",
]


class BridgeEvent(BridgeModel):
    seq: int  # per session, gap-free on the live stream; the SSE event ID
    session_id: str
    turn_id: str | None  # Codex turn.id; assigned by the bridge for Claude
    item_id: str | None  # joins started, updated and ended
    at: datetime
    kind: EventKind
    data: Json  # normalised fields for the kind
    provider: str
    # the provider message(s), scrubbed; empty only for the core's own events
    raw: list[Json]


ApprovalKind = Literal[
    "command",
    "file-change",
    "permissions",
    "tool",
    "mcp-elicitation",
    "user-input",
    "workspace",
]


class ApprovalOption(BridgeModel):
    id: str  # "allow-once", "allow-session", "deny", "deny-and-stop", or "<provider>.<name>"
    label: str


class SessionScope(BridgeModel):
    """What "allow for this session" would cover: the data that the bridge's rule
    matches, and nothing else is covered (ADR 0017). ``payloads.SCOPE_ITEMS`` says what
    ``items`` holds for each ``kind``; a kind that the reader does not know is not
    applied."""

    kind: str  # "command", "file-change" or "tool"
    items: list[Json]


class ApprovalRequest(BridgeModel):
    approval_id: str
    session_id: str
    turn_id: str | None
    item_id: str | None
    kind: ApprovalKind  # "workspace": from ADR 0003's authorize, answered by the workspace service
    title: str  # whose the signs of a hidden part in it are is not known
    # command and cwd, paths and diff, tool and input, host, permissions asked
    detail: Json
    # only what this runtime accepts for this request, and "allow-session", which the
    # core offers, keeps and applies itself
    options: list[ApprovalOption]
    raw: Json
    session_scope: SessionScope | None = None  # where "allow-session" is offered


class ApprovalReply(BridgeModel):
    approval_id: str
    option: str
    message: str | None = None  # returned to the agent with a denial
    updated_input: Json | None = None  # Claude only: allow with edited input
    answers: Json | None = None  # user-input answers, elicitation content
    # permissions: the subset granted; None grants what was asked
    granted: Json | None = None
    scope: Literal["turn", "session"] | None = None  # permissions


class SessionApproval(BridgeModel):
    """An "allow for this session" answer, kept by the bridge. Not one of ADR 0003's session grants."""

    session_approval_id: str
    kind: ApprovalKind
    rule: Json  # what it matches; F04 owns the matching rules
    from_approval: str  # the request it answered
    given_at: datetime
    # the preset whose limits ended its force; it covers nothing from then on
    suspended_by: str | None = None


class AgentAdapter(Protocol):
    provider: str

    async def discover(self) -> RuntimeStatus: ...
    async def auth_status(self) -> AuthStatus: ...
    async def sign_in(
        self, method: str, api_key: SecretStr | None = None
    ) -> Json: ...  # Codex: login ID, URL, user code
    async def sign_out(self) -> None: ...  # cancels a pending sign-in, else signs out
    async def capabilities(self) -> Capabilities: ...
    async def list_models(self) -> list[ModelOption]: ...

    async def start(
        self, spec: SessionSpec, secrets: SessionSecrets
    ) -> SessionInfo: ...
    async def resume(
        self, native_id: str, spec: SessionSpec, secrets: SessionSecrets
    ) -> SessionInfo: ...
    async def fork(
        self, native_id: str, spec: SessionSpec, secrets: SessionSecrets
    ) -> SessionInfo: ...
    async def native_sessions(self, working_directory: Path) -> list[Json]: ...
    async def close(self, session_id: str) -> None: ...

    async def send(
        self, session_id: str, turn: PreparedTurn
    ) -> str: ...  # the turn it started or joined
    async def interrupt(self, session_id: str) -> None: ...
    async def reply(
        self, reply: ApprovalReply
    ) -> None: ...  # never for kind "workspace"
    async def configure(
        self,
        session_id: str,
        *,
        model: str | None = None,
        reasoning_effort: str | None = None,
        policy: ExecutionPolicy | None = None,
    ) -> None: ...  # applies from the next turn
    async def call(
        self, session_id: str | None, feature: str, params: Json
    ) -> Json: ...
    def events(self, session_id: str) -> AsyncIterator[BridgeEvent]: ...
    async def account_identifiers(
        self, session_id: str
    ) -> list[str]: ...  # the signed-in account's e-mail and IDs (ADR 0016)
