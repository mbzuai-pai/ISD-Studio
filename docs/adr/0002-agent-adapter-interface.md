# ADR 0002: AgentAdapter interface and Agent Bridge architecture

- **Status:** Proposed
- **Date:** 2026-12-10
- **Issue:** A01 (M0)
- **Related:** [ADR 0001](0001-agent-runtime-authentication.md) (which runtime paths and sign-ins are permitted); [ADR 0003](0003-workspace-protocol.md) (references, the workspace view, session tokens, run records and `authorize`). Prototypes A02 (Codex) and A03 (Claude Code) test this proposal.
- **Evidence:** [Agent runtimes](../development/agent-runtimes.md): what Codex and Claude Code offer a client, how each part of the interface maps to them, and the sources, read on 2026-12-10 and checked by an independent review on the same date.

## Context

The [v2.0 plan](../development/v2.0-plan.md) asks for a thin Agent Bridge between the desktop and existing agent runtimes (sections 4 and 5). The bridge must not take over planning, reasoning, memory or tool choice, and must not reduce the agents to their lowest common denominator (5.3). It carries contextual references and selections to the agent (7.2 to 7.4), attaches ISD's MCP server and user-authorised external servers (10), enforces Studio's execution permissions and records execution evidence (11). The first target is the vertical slice in section 19.

Two runtimes are in scope, both installed by the user and neither bundled ([ADR 0001](0001-agent-runtime-authentication.md)). The Codex app-server speaks JSON-RPC over stdio, with threads, turns and typed items, and asks its client for approvals. Claude Code runs as `claude -p` with stream-JSON on stdin and stdout, and asks for approvals through an MCP tool. Both keep their own conversation history, both take MCP servers, and both load the user's own configuration, which can approve actions without asking anyone. Their sandboxes, approval rules and configuration layers differ in detail; [Agent runtimes](../development/agent-runtimes.md) compares them.

v1 already runs one sidecar: the frozen Python service `isd-runtime`. The Tauri shell starts it, passes a per-launch secret on stdin, reads its port from stdout, relays every webview request to it over HTTP with that secret, and stops it by closing stdin (`apps/desktop/src-tauri/src/main.rs`, `src/isd_studio/runtime.py`). The packaging pipeline lists every shipped component in the notices, digests and signs the service, and tests the installed app offline on three systems ([desktop packages](../development/desktop-packaging.md)). The stdio MCP server (`isd-runtime mcp`) is another client of the same service ([MCP](../development/mcp.md)).

## Decision

### 1. Where the bridge runs

**Python, as the package `isd_agent_bridge` under `packages/agent-bridge/`, loaded by the existing service.** [Agent runtimes](../development/agent-runtimes.md#where-the-bridge-could-run) compares it with Rust in the Tauri core and TypeScript in a Node sidecar. The deciding points:

- The runtimes speak line-delimited JSON over stdio, so no client library is needed. The one library that would favour TypeScript, the Claude Agent SDK, is refused by ADR 0001 for v2.0.
- Everything the bridge must reach besides the runtimes (the workspace protocol, session tokens, `authorize`, ISD's MCP server, job and run records) is already in the service, as local calls.
- The service is already packaged, signed, attributed in the notices and tested offline on three systems. A Node sidecar would add a third executable to sign, digest and test, and tens of MB to every installer.

**Runner-up: Rust in the Tauri core**, which avoids the extra hop and survives service restarts. The choice would change if A02 or A03 show that event latency through the service and relay is visible in the panel, that a busy service (long scientific jobs) delays agent events, or that service restarts lose sessions in practice (move adapters to Rust; the interface below is plain JSON and ports directly). It would also change if v2.0 ships a Node runtime for another reason, which removes the TypeScript option's main cost.

```text
Webview (Agent Panel) ── invoke("agent_request") ──▶ Tauri shell ── HTTP + secret ──▶ service
        ▲                                              │     ▲                           │
        └────────── Tauri event "agent-event" ─────────┘     └───── SSE per session ─────┤
                                                                                         ▼
                        Agent Bridge (isd_agent_bridge): sessions, context, approvals, store
                    │ stdio JSON-RPC                            │ stdio stream-JSON
                    ▼                                           ▼
   codex app-server --listen stdio://                       claude -p
        (one process per session)                   (one process per session)
                    │ stdio MCP, token file                     │ stdio MCP, token file
                    └─────────────────────┬─────────────────────┘
                                          ▼
              isd-runtime mcp --project-id <uuid> --agent-session <id> ── HTTP + session token ──▶ service
```

The service gains `/agent/*` routes and one SSE stream per session, `/agent/sessions/{id}/events`, like ADR 0003's stream per project. Event IDs are the session's sequence numbers, so a reconnecting relay resumes each stream with its own `Last-Event-ID`. The relay holds a stream open for each session the panel shows. The bridge's public types are pydantic models; their JSON Schema is exported next to the package and the frontend's TypeScript types are generated from it, as ADR 0003 does for the workspace protocol.

### 2. The AgentAdapter interface

One adapter per runtime. The bridge core owns the registry, the session store, the process environment, context rendering, held messages, session approvals and the approval broker; adapters only translate. The provider IDs `codex` and `claude-code` are internal; the panel names the providers as ADR 0001 requires (condition 3: a provider that "runs Claude Code").

```python
from collections.abc import AsyncIterator
from datetime import datetime
from pathlib import Path
from typing import Annotated, Any, Literal, Protocol

from pydantic import BaseModel, Field, SecretStr

from isd_workspace_protocol import ResourceRef, WorkspaceView  # ADR 0003, packages/workspace-protocol/

Json = dict[str, Any]


class RuntimeStatus(BaseModel):
    provider: str                      # "codex", "claude-code"
    installed: bool
    executable: Path | None            # the user's installation, or a path set in Studio; never bundled
    version: str | None
    supported: bool                    # inside the adapter's tested version range
    problems: list[str]


class AuthStatus(BaseModel):
    state: Literal["signed-in", "signed-out", "unknown"]
    method: str | None                 # the runtime's label: "chatgpt", "apiKey", "claude.ai", "oauth_token", "api_key", ...
    subscription: bool | None          # Codex "chatgpt"; Claude "claude.ai" or "oauth_token" (ADR 0001, condition 2)
    plan: str | None                   # e.g. Codex planType
    sign_in_pending: str | None        # login ID of a sign-in started with sign_in()
    error: str | None                  # why the last sign-in failed
    how_to_sign_in: str | None         # shown where Studio does not run the sign-in itself
    raw: Json                          # the runtime's answer, without the account e-mail or other identifiers


class ModelOption(BaseModel):
    id: str
    label: str
    default: bool
    reasoning_efforts: list[str]       # [] when the runtime exposes none
    raw: Json


class Capabilities(BaseModel):
    model_listing: Literal["runtime", "static"]
    sign_in_methods: list[str]         # Codex: "chatgpt", "chatgptDeviceCode", "apiKey"; Claude: none
    mid_turn_input: Literal["steer", "queue", "none"]
    fork: bool
    approval_kinds: list[str]          # subset of ApprovalKind
    reasoning: Literal["summary", "full", "none"]
    plan_events: bool
    turn_diff: bool
    cost_reported: bool
    sandbox: Literal["commands-and-edits", "commands-only", "none"]   # on this system
    studio_config_only: Literal["full", "partial"]   # how far use_runtime_config=False isolates
    features: dict[str, Json]          # provider-specific, namespaced: "codex.review", "codex.compact", ...


class ExecutionPolicy(BaseModel):
    """Studio's permission setting for a session; F02 to F04 own the UI and defaults."""
    preset: Literal["read-only", "ask", "project", "full"]
    network: Literal["off", "allowlist", "on"]
    allowed_domains: list[str] = []
    extra_writable: list[Path] = []    # granted by the person, outside the project root


class McpServer(BaseModel):
    name: str                          # "isd" is reserved for Studio's own server
    origin: Literal["studio", "user-authorised"]
    transport: Literal["stdio", "http"]
    command: str | None = None
    args: list[str] = []
    env: dict[str, str] = {}           # never secret values
    secret_env: list[str] = []         # variables whose values F02 supplies; written only to an owner-only file
    url: str | None = None
    required: bool = False


class SessionSpec(BaseModel):
    project: ResourceRef               # the project URI, isd://<uuid>/
    working_directory: Path            # the project root; adapters refuse anything outside it
    model: str | None = None
    reasoning_effort: str | None = None
    policy: ExecutionPolicy
    mcp_servers: list[McpServer]
    use_runtime_config: bool = True    # the user's own runtime configuration; False: "Studio configuration only"
    instructions: str | None = None    # appended to the runtime's prompt, never replacing it
    provider_options: Json = {}        # passed through untouched, e.g. {"serviceTier": "fast"}


class SessionSecrets(BaseModel):
    """Secrets for one session. Never on a command line, stored, logged or put in raw; section 3 says where each goes."""
    session_token: SecretStr                    # ADR 0003; written to an owner-only file, never to an environment
    credentials: dict[str, SecretStr] = {}      # F02, Claude adapter only: ANTHROPIC_API_KEY or cloud-provider variables
    server_secrets: dict[str, SecretStr] = {}   # F02: values for user-authorised servers' secret_env


class SessionInfo(BaseModel):
    session_id: str                    # Studio's ID
    run_id: str                        # the session's run, .isd/runs/<run id>/ (ADR 0003)
    provider: str
    native_id: str                     # Codex thread.id, Claude session_id
    project: ResourceRef
    title: str | None
    created_at: datetime
    updated_at: datetime
    state: Literal["starting", "idle", "running", "awaiting-approval", "closed", "failed"]
    resumable: bool                    # the runtime still holds the history


class ReferenceAttachment(BaseModel):
    type: Literal["reference"] = "reference"
    ref: ResourceRef                   # pinned: a resource, region, file, frozen selection/<ULID> or mark (ADR 0003)
    span: tuple[int, int] | None = None   # UTF-8 byte offsets of its mention in UserTurn.text


class WorkspaceViewAttachment(BaseModel):
    type: Literal["workspace-view"] = "workspace-view"
    view: WorkspaceView                # revision, state_rev, focus, open resources; needs the workspace.view grant


Attachment = Annotated[ReferenceAttachment | WorkspaceViewAttachment, Field(discriminator="type")]


class UserTurn(BaseModel):
    message_id: str                    # set by the panel; joins input.held and input.sent
    text: str
    attachments: list[Attachment] = [] # one per chip in the tray, at most one workspace view; nothing else is sent


class PreparedTurn(BaseModel):
    """What the core hands an adapter: the attachments rendered once, the same way for every runtime."""
    message_id: str
    text: str                          # the person's words, unchanged
    mentions: list[tuple[int, int, str]]   # UTF-8 byte ranges in text, with labels
    context: str                       # the rendered attachments; adapters only place it
    files: list[Path]                  # files among the reference attachments
    images: list[Path]                 # image files among them, sent as images where F05 allows


EventKind = Literal[
    "session.state", "session.configured", "turn.started", "turn.ended",
    "input.held", "input.withdrawn", "input.sent",
    "message.delta", "message.completed",
    "reasoning.delta", "reasoning.completed", "plan.updated",
    "tool.started", "tool.updated", "tool.ended",
    "command.started", "command.output", "command.ended",
    "file.changed", "approval.requested", "approval.resolved",
    "usage", "notice", "error", "provider",
]


class BridgeEvent(BaseModel):
    seq: int                           # per session, gap-free on the live stream; the SSE event ID
    session_id: str
    turn_id: str | None                # Codex turn.id; assigned by the bridge for Claude
    item_id: str | None                # joins started, updated and ended
    at: datetime
    kind: EventKind
    data: Json                         # normalised fields for the kind
    provider: str
    raw: list[Json]                    # the provider message(s), scrubbed; empty only for the core's own events


ApprovalKind = Literal["command", "file-change", "permissions", "tool", "mcp-elicitation",
                       "user-input", "workspace"]


class ApprovalOption(BaseModel):
    id: str                            # "allow-once", "allow-session", "deny", "deny-and-stop", or "<provider>.<name>"
    label: str


class ApprovalRequest(BaseModel):
    approval_id: str
    session_id: str
    turn_id: str | None
    item_id: str | None
    kind: ApprovalKind                 # "workspace": from ADR 0003's authorize, answered by the workspace service
    title: str
    detail: Json                       # command and cwd, paths and diff, tool and input, host, permissions asked
    options: list[ApprovalOption]      # only what this runtime accepts for this request
    raw: Json


class ApprovalReply(BaseModel):
    approval_id: str
    option: str
    message: str | None = None         # returned to the agent with a denial
    updated_input: Json | None = None  # Claude only: allow with edited input
    answers: Json | None = None        # user-input answers, elicitation content
    granted: Json | None = None        # permissions: the subset granted; None grants what was asked
    scope: Literal["turn", "session"] | None = None   # permissions


class SessionApproval(BaseModel):
    """An "allow for this session" answer, kept by the bridge. Not one of ADR 0003's session grants."""
    session_approval_id: str
    kind: ApprovalKind
    rule: Json                         # what it matches; F04 owns the matching rules
    from_approval: str                 # the request it answered
    given_at: datetime


class AgentAdapter(Protocol):
    provider: str

    async def discover(self) -> RuntimeStatus: ...
    async def auth_status(self) -> AuthStatus: ...
    async def sign_in(self, method: str, params: Json) -> Json: ...    # Codex: login ID, URL, user code
    async def sign_out(self) -> None: ...                              # cancels a pending sign-in, else signs out
    async def capabilities(self) -> Capabilities: ...
    async def list_models(self) -> list[ModelOption]: ...

    async def start(self, spec: SessionSpec, secrets: SessionSecrets) -> SessionInfo: ...
    async def resume(self, native_id: str, spec: SessionSpec, secrets: SessionSecrets) -> SessionInfo: ...
    async def fork(self, native_id: str, spec: SessionSpec, secrets: SessionSecrets) -> SessionInfo: ...
    async def native_sessions(self, working_directory: Path) -> list[Json]: ...
    async def close(self, session_id: str) -> None: ...

    async def send(self, session_id: str, turn: PreparedTurn) -> str: ...   # the turn it started or joined
    async def interrupt(self, session_id: str) -> None: ...
    async def reply(self, reply: ApprovalReply) -> None: ...                # never for kind "workspace"
    async def configure(self, session_id: str, *, model: str | None = None,
                        reasoning_effort: str | None = None,
                        policy: ExecutionPolicy | None = None) -> None: ...   # applies from the next turn
    async def call(self, session_id: str | None, feature: str, params: Json) -> Json: ...
    def events(self, session_id: str) -> AsyncIterator[BridgeEvent]: ...
```

How each method maps to Codex and Claude Code is in [Agent runtimes](../development/agent-runtimes.md#how-the-adapters-map-the-interface). Sections 3 to 11 state what the core and both adapters must do.

### 3. Processes, environment and session tokens

**One runtime process per agent session, for both runtimes.** A crash, a hang or a runaway command then affects one session, and each process starts with its own session's policy, MCP configuration and credentials. The cost is a Codex process start and its memory for every session rather than every project. A02 measures both, and whether one app-server per project is worth having later. When no session is running, a short-lived Codex process with no thread and no token answers `account/read`, `model/list`, `config/read` and sign-in.

**The environment** of a runtime process is the service's own, with Studio's internal variables removed and, for Claude, the credential variables F02 supplies added (section 4). On Linux, the library path that the frozen service changes is restored for the child. Neither the session token nor any user-authorised server's secret is put in it, because every command the agent runs and every MCP server the runtime starts inherits it.

**Session tokens.** The service mints a token when the bridge starts or resumes a session, renews it while the session is open and revokes it when the session ends (ADR 0003). It writes the token to an owner-only file under the data directory's `run/sessions/`. Only that file's path is passed on, as `ISD_STUDIO_SESSION_TOKEN_FILE` in the `env` of Studio's own `isd` server entry:

- Claude: the entry is in an owner-only MCP configuration file in the same directory, passed by path (`--mcp-config <file>`).
- Codex: A02 finds the equivalent. A per-thread `mcp_servers.isd` entry in `thread/start`'s `config`, whose `env` holds the path, is acceptable, since a path is not a secret.

Neither the token nor its path appears on a command line, in the runtime's environment, in the project folder or in the event log. `--project-id` and `--agent-session <id>` carry no credential, and the server checks that they match the token. A token's presence puts the server in v2 mode, in which it never reads the service record. This limits accidental exposure. It does not keep the token from an agent that runs commands as the same user; that depends on F03's read isolation. For Claude, the token directory is also in the sandbox's denied read paths (section 7).

**Process lifetime.** Each runtime runs in its own process group (a new session on macOS and Linux), and the bridge stops it by signalling the group, so the commands it started stop too. On Linux the child also gets `PR_SET_PDEATHSIG`, so it ends if the service is killed. On Windows runtimes belong to the service's job object. The bridge records each runtime's process ID and start time in the data directory. After a service restart it ends any runtime left by the previous service before resuming that session, so an orphan cannot append to a history that a resumed process also writes.

### 4. Sign-in

Studio follows ADR 0001.

- **Codex.** `sign_in("chatgpt" | "chatgptDeviceCode", {})` calls `account/login/start` and returns the `loginId` with `authUrl`, or with `verificationUrl` and `userCode`; Studio opens the URL in the system browser. `sign_in("apiKey", {"apiKey": …})` passes the key once; Codex keeps it, and the bridge neither stores nor logs it. The adapter waits for `account/login/completed` and reports the outcome through `auth_status`, which the panel polls while a sign-in is pending. `sign_out()` sends `account/login/cancel` for a pending sign-in and `account/logout` otherwise. Codex's `chatgptAuthTokens` mode is not used.
- **Claude Code.** Studio builds no Claude sign-in, so `sign_in` returns only `how_to_sign_in`. The agent panel's supported path is the user's own API key or cloud-provider credentials, which F02 keeps in the OS keychain and the core passes to `claude` in its environment (`SessionSecrets.credentials`). Commands the agent runs inherit that environment, and so the key (open question 8). Subscription sign-in in the agent panel is a release gate (ADR 0001, condition 4). Until it is answered, the panel does not start a session whose only credential is a subscription (`authMethod` `claude.ai` or `oauth_token`, including an inherited `CLAUDE_CODE_OAUTH_TOKEN`); it points to the API key setting and to the terminal panel. Claude Code prefers `ANTHROPIC_API_KEY` to a subscription, but cloud-provider variables and `ANTHROPIC_AUTH_TOKEN` come before it, so the adapter checks `init.apiKeySource` at start and ends the session if Claude Code is not using the credential Studio supplied. `sign_out()` changes nothing in Claude Code; F02 removes the key from the keychain.

Credentials never reach `raw`, logs or fixtures. The core knows every value in `SessionSecrets` and removes it from anything it writes. Codex's `account/read` returns the ChatGPT account e-mail; `AuthStatus.raw` and every stored message drop it, with any other account identifier.

### 5. Context

One chip in the composer's context tray is one attachment, and nothing is sent that is not an attachment (ADR 0003, section 5). An attachment is either a reference or the workspace view. Mentions, regions and the person's selection are all references: the selection is frozen as `selection/<ULID>` when the message is sent, so there is no separate selection field. The workspace view (project revision, `state_rev`, focus and open resources) comes at most once per message. It is absent when the person removed its chip, and the core refuses it when the session lacks ADR 0003's `workspace.view` grant.

The core renders the attachments once, into one plain-text block, in the same way for both runtimes. For each reference the block gives its label, its pinned reference and, where the project's data-transfer policy (F05) allows, a small value such as a region's sequence; for the workspace view, its fields. Image files among the attachments go as images where F05 allows. Larger content stays behind the reference, and the agent reads it with `workspace_get` and the other `workspace_*` tools. Adapters only place the block: Codex as a second `text` input after the person's text, Claude as a second text block in the same message. The person's text goes to the runtime unchanged.

Mention spans are UTF-8 byte offsets, the unit of Codex's `text_elements`; code that holds Python string indexes converts them. The Codex adapter sends them as `text_elements`, which Codex uses to render and persist the message, not as context for the model. It sends project files named with `@` as `mention` inputs only if A02 shows that a file path there has an effect; the Codex docs show `mention` only for apps.

The agent cannot move the person's view. `workspace_select` records a mark, `workspace_open` opens a background tab and `workspace_focus` is only a request; each returns the effect it had, so the agent does not report a change it did not make (ADR 0003, section 5).

### 6. MCP servers and the user's runtime configuration

**Studio's server** is `isd-runtime mcp --project-id <uuid> --agent-session <id>`, which reads its token from the file its entry names (section 3). Its tools use underscores (`workspace_get`, `workspace_command`), because OpenAI function names reject dots (ADR 0003, section 9). They are allowed at the runtime level, so that only the workspace service's `authorize` decides about them and nothing is asked twice: `--allowedTools "mcp__isd__*"` for Claude, `mcp_servers.isd.default_tools_approval_mode = "approve"` for Codex. `permission_prompt` therefore never asks a second time about a Studio tool. The Codex configuration reference lists `approve` without defining it; A02 confirms that it runs ISD's tools without a prompt in every preset.

Tools that wait must outlast the runtimes' MCP time limits. These are Claude's permission prompt and any ISD tool waiting on an ADR 0003 approval. Claude aborts a stdio tool call after 30 minutes without a response or progress, so Studio's server sends a progress notification every minute while it waits. It sets no per-server `timeout`, which would cap the whole call. Codex ends an MCP call after `tool_timeout_sec`, 60 seconds by default, so the bridge sets `mcp_servers.isd.tool_timeout_sec` above ADR 0003's wait limit. The permission prompt tool returns one text block and no `structuredContent` (with the MCP Python SDK, `structured_output=False`).

**User-authorised servers** come from the project's list. Their secrets come from F02 (`SessionSecrets.server_secrets`) and, like the token, stay out of the runtime's environment and off the command line. For Claude they go in that server's `env` in the owner-only MCP configuration file. For Codex, A02 finds a way that also keeps them out of anything Codex persists; until then Studio passes no such secret to Codex.

MCP hosts outside Studio are not bridge sessions. They use ADR 0003's external sessions, with a token file, and `ask` resolves to deny for them.

**The user's runtime configuration** is loaded by default (`use_runtime_config`), because a session runs the user's runtime. The user's allow rules, hooks, plugins and other extensions therefore apply, and approvals they decide never reach Studio. At session start the bridge emits a `notice` (`code: "runtime-config"`) that says so, and lists what the runtime reports it loaded: Claude's `init` message (MCP servers, plugins, skills, permission mode); Codex's `config/read` with `includeLayers` (each layer, and which layer each setting comes from) and `mcpServerStatus/list`. The panel shows the notice before the first turn.

A per-project setting, **"Studio configuration only"**, turns this off:

- Claude: `--setting-sources project,local`, without `user`, and `--strict-mcp-config`. Managed settings still apply.
- Codex 0.160.1 has no documented switch that ignores the user's `config.toml`. The bridge overrides what matters for every session anyway (the approvals reviewer, sandbox, approval policy and web search), and also sets `enabled = false` for each MCP server that `config/read` reports from the user's layer. The user's other Codex settings, such as rules, hooks and profiles, still apply, and the notice says so (`Capabilities.studio_config_only = "partial"`). Pointing `CODEX_HOME` at a Studio folder would ignore all of them but also the user's sign-in, so v2.0 does not do it (open question 2).

### 7. Execution policy

The working directory is always the project root; extra writable folders are explicit grants. Studio does not relocate the runtime's home (`CODEX_HOME`, the Claude configuration folder), so the user's sign-in stays where the runtime keeps it. Each row is the closest equivalent, not an identical policy; A02 and A03 test every row.

| Studio preset | Meaning | Codex (`sandbox`, `approvalPolicy`) | Claude Code |
| --- | --- | --- | --- |
| `read-only` | No writes and no network. Commands that only read run without asking; nothing asks. | `read-only`, `never`. Every command runs, inside a read-only sandbox. | `--permission-mode dontAsk`, sandbox on, sandboxed writes to the working directory denied (`sandbox.filesystem.denyWrite`). Reads, read-only commands and whatever the user's own rules approve run (section 6); everything else is denied. |
| `ask` | Read-only commands run. Edits, other commands, network use and escalations ask. | **Approximate:** `read-only`, `on-request`. A command the read-only sandbox allows runs without asking, whatever it was meant to do; edits, writes and network ask as escalations. | `--permission-mode default`, sandbox on. |
| `project` (proposed default) | Edits and commands inside the project run, except writes to `.isd/`. Writes elsewhere, network use and escalations ask. | `workspace-write`, `on-request`; `writableRoots` = grants. | `--permission-mode acceptEdits`; sandbox on with `sandbox.autoAllowBashIfSandboxed: true` and `sandbox.filesystem.allowWrite` = grants; `--add-dir` per grant. |
| `full` | No sandbox and no prompts; a per-project opt-in with a warning. | `danger-full-access`, `never`. | `--permission-mode bypassPermissions`, sandbox off. |

**In every session:**

- Codex: `approvalsReviewer: "user"` on every `thread/start`, `thread/resume` and `thread/fork`, so that a user's `approvals_reviewer = "auto_review"` cannot send Studio's approvals to a reviewer agent. `thread/start` takes only the `sandbox` mode; `writableRoots` and `networkAccess` go in `sandboxPolicy` on every `turn/start`, including the first turn after a resume. The `granular` approval policy (an object, `{"granular": {…}}`) is not used.
- Claude, every preset except `full`: in the `--settings` JSON, `sandbox.enabled: true`, `sandbox.failIfUnavailable: true`, `permissions.blockReadsOutsideWorkingDirectories: true`, `permissions.blockWritesOutsideWorkingDirectories: true`, and the token directory (the data directory's `run/sessions/`) in `sandbox.filesystem.denyRead`. With the sandbox on, the read block also keeps sandboxed commands out of the home folder and other user roots. Every flag that changes behaviour is passed explicitly, `--model`, `--effort` and `--setting-sources` included.

**`.isd/`.** ADR 0003 lets agents read `.isd/` but never write it, and the session's evidence lives there (section 11). For Claude, `permissions.deny` holds `Edit(./.isd/**)`, which covers every built-in editing tool, and `sandbox.filesystem.denyWrite` holds `.isd`, so sandboxed commands cannot write it either. Claude does not match `Write(path)` rules, so none is added. Under `full` nothing protects `.isd/`. Codex 0.160.1 cannot protect a subfolder of a writable root: `workspace-write` protects only `.git`, `.agents`, `.codex` and `.aws`, and the beta permission profiles that can deny a subtree are experimental in the app-server. For Codex, prevention is F03's to decide; the bridge detects a rewritten event log (section 11).

**Network.**

- `off`: Codex `networkAccess: false` and `web_search = "disabled"`, since web search is `cached` by default and does not follow `networkAccess`. Claude's sandbox allows no domains, and `permissions.deny` holds `WebFetch` and `WebSearch`, which follow permission rules rather than the sandbox.
- `allowlist`: Claude `sandbox.network.allowedDomains` and `WebFetch(domain:…)` allow rules. Codex has no per-domain list in its stable policy, so the bridge keeps `networkAccess: false` and answers Codex's per-host network approvals itself: `accept` for a listed host, a prompt to the person for any other (A02 confirms the flow).
- `on`: Codex `networkAccess: true`; Claude without a domain restriction.

**Windows.** Claude Code has no sandbox on native Windows, and with `failIfUnavailable` it would refuse to start. On Windows the bridge therefore does not ask for the sandbox, and every command asks: `read-only` stays `dontAsk`, `ask` stays `default`, and `project` becomes `acceptEdits` without automatic approval of commands. The panel says so. Under `read-only` a command that the user's own rules allow then runs unconfined. Codex documents its own Windows sandbox; A02 checks each preset there.

### 8. Approvals

The broker turns each runtime request into an `ApprovalRequest`. The workspace service hands it each `ask` that ADR 0003's `authorize` returns for an agent session, as kind `workspace`. Both kinds appear in the session's stream, and the person's reply to a `workspace` request goes back to the workspace service, never to an adapter.

**Lifetime, for both kinds.** A request never times out while its session lives: the bridge sets no limit of its own, and section 6 keeps the runtimes' MCP limits from imposing one. Every pending request becomes void when the person stops the turn that asked, when its session ends or when the service restarts, and workspace commands then report `expired` (ADR 0003). A turn that ends normally leaves a workspace request pending; the agent's tool call has by then returned the pending status. When a request becomes void, the adapter sends:

| Pending request | Turn stopped, or session ended | Service restarted |
| --- | --- | --- |
| Codex `command`, `file-change` | `cancel`, then `turn/interrupt` | Nothing. The runtime ended with the service (section 3); the resumed turn shows as interrupted. |
| Codex `permissions` | An empty grant with scope `turn`, then `turn/interrupt` | Nothing, as above. |
| Codex `mcp-elicitation` | `{action: "cancel"}`, then `turn/interrupt` | Nothing, as above. |
| Codex `user-input` | Empty answers, then `turn/interrupt` | Nothing, as above. |
| Claude `command`, `file-change`, `tool` | The prompt tool returns deny with the reason, then the turn is interrupted (section 10) | Nothing. A Claude process that outlives the service gets deny from Studio's MCP server, which can no longer reach the service, and is ended before the session resumes. |
| `workspace` | Nothing to the runtime; the service expires the command | The same. |

When the session ends, the adapter then closes the runtime process. Codex also reports each cleared request with `serverRequest/resolved`.

**Answers.** Options come from what each request accepts:

| Kind | Allow | `deny` / `deny-and-stop` |
| --- | --- | --- |
| Codex `command`, `file-change` | `accept` | `decline` / `cancel` |
| Codex `permissions` | `{permissions: granted, scope}` | An empty grant / an empty grant and `turn/interrupt` |
| Codex `mcp-elicitation` | `{action: "accept", content}` | `{action: "decline"}` / `{action: "cancel"}` |
| Codex `user-input` (labelled EXPERIMENTAL) | `{answers}` | None; the person answers or stops the turn |
| Claude `command`, `file-change`, `tool` | `{"behavior": "allow"}`, optionally with `updatedInput` | `{"behavior": "deny", "message": …}` / the same, then interrupt |
| `workspace` | Those the workspace policy accepts (F04), sent to the workspace service | The same |

When a Codex command approval carries `availableDecisions`, the options are built from it; the current docs describe the field, and 0.160.1 has it only in its experimental schema. Codex's execution-policy and network-policy amendments are offered only if A02 shows that they stay within the session, since otherwise they would change the user's Codex rules. Claude's prompt tool sees a tool name and input; the bridge files shell commands as `command`, built-in editing tools as `file-change` and everything else as `tool`.

**Session approvals.** The bridge keeps "allow for this session" answers itself, for both runtimes. It answers the runtime with a single allow (`accept` for Codex), records a `SessionApproval`, and answers later requests that it matches without asking. Each such answer is an `approval.resolved` event with `source: "session-approval"`, the request and the session approval it used, so the panel can show that an earlier answer covered it. Keeping these in the bridge, rather than using Codex's `acceptForSession`, puts every answer in the event log, gives both runtimes the same rules and lets the person withdraw one. F04 owns the matching rules; the first are the same command line in the same directory, the same file, the same tool and the same host. Session approvals are not ADR 0003's session grants (`workspace.view` and the MCP grants), which the workspace service keeps and checks; they never widen those.

### 9. Events

Every provider message becomes at least one `BridgeEvent` and is kept in `raw`. A message with no normalised meaning becomes a `provider` event, so nothing is dropped and the panel can render it with a provider-specific component. The mapping for each runtime is in [Agent runtimes](../development/agent-runtimes.md#events). Codex labels `item/plan/delta` and `item/tool/requestUserInput` EXPERIMENTAL in its schema, and the `app-server` subcommand itself experimental; the adapter maps them, and the panel must work without them.

Studio records what an agent session does as the actor `agent` with the session ID (ADR 0003). A `file.changed` event is advisory: the file watcher records the revision with the actor `studio`, and the event only sets that revision's `observed_actor`, which the interface shows as probable, never as certain.

For Claude, the adapter passes `--replay-user-messages`, puts a `uuid` on each message it writes, and starts a turn when that message comes back. Claude may merge queued messages into one turn, which then carries several message IDs.

The core adds events of its own, with `raw` empty:

| Event | When |
| --- | --- |
| `notice`, `code: "runtime-config"` | At session start: what of the user's runtime configuration applies (section 6). |
| `input.sent` | Each message, when it reaches the runtime: its `message_id`, the `turn_id`, and how it went (`new-turn`, `steer`, `queue`). |
| `input.held` | A message sent during a turn when the runtime's `mid_turn_input` is `none`. The core holds it and sends it when the turn ends, then emits `input.sent`. Until then the person may withdraw it (`input.withdrawn`). |
| `approval.resolved`, `source: "session-approval"` | The bridge answered a request from a session approval (section 8). Other sources are `person`, `policy` (the network allow-list), `void` (section 8) and `runtime` (the runtime cleared the request). |
| `session.configured` | A change of model, effort or policy: `status: "pending"` when requested during a turn, then `status: "applied"` with the first `turn_id` it applies to. Changes always apply from the next turn. |

### 10. Claude Code transport

v2.0 drives Claude Code only as the user's installed, unmodified `claude -p` with stream-JSON input and output. One process takes several turns if A03 confirms it; otherwise there is one process per turn with `--resume`. The stdin message follows the TypeScript SDK's `SDKUserMessage`. The control protocol behind the SDK's `interrupt()` is now partly documented in the TypeScript SDK reference, so A03 tries the documented interrupt request first and SIGINT second. On Windows, if neither ends the turn cleanly, the bridge stops the process and continues with `--resume`. A model or mode change restarts the process with `--resume` between turns. On Windows the bridge runs `claude.exe` rather than the npm `claude.cmd` shim where both exist, since the shim runs under `cmd.exe`, which adds a process and its own Ctrl+C handling; A03 checks both.

`--bare` (`CLAUDE_CODE_SIMPLE`) "will become the default for `-p` in a future release", and no flag turns it off today. When it does, `-p` skips hooks, skills, discovered MCP servers and `CLAUDE.md`, whatever other flags say, and `use_runtime_config` loses its meaning. A03 runs its tests a second time with `CLAUDE_CODE_SIMPLE=1` to see what breaks. A change of that default revises this ADR together with ADR 0001.

The Claude Agent SDK is not part of v2.0: ADR 0001 refuses bundling it and v2.0 does not depend on it, which supersedes the SDK clause of plan 5.2. It remains a later option. It offers `canUseTool`, `interrupt()`, `setModel()` and `setPermissionMode()` on the same binary, and the adapter interface would not change. ADR 0001 decides whether it is used and with which credentials.

### 11. Persistence and recovery

An agent session is a run in ADR 0003's sense, of kind `session`.

| The bridge stores | The runtime keeps |
| --- | --- |
| The session index: the table `agent_sessions` in the project's `.isd/studio.sqlite3` (ADR 0003). Studio and native IDs, run ID, provider, runtime version, title, times, state, model, and as applied: the policy, MCP servers, `use_runtime_config`, the session's grants (ADR 0003, `workspace.view` included) and its session approvals. No secrets. | The conversation and model context, compaction and memory. |
| The event log: `.isd/runs/<run id>/events.jsonl`, referenced by that run's `run.json`. Append-only: every event except deltas (`message.delta`, `reasoning.delta`, `command.output`, `tool.updated`), each with `raw`; user turns with their attachments, references pinned; approvals with the answer, its source and the time. This is the execution evidence of plan section 11. | Codex thread files, Claude transcripts, and their retention. |
| Nothing else: no credentials, tokens or copies of the runtime's home. | Sign-in and credentials (ADR 0001). |

Deltas go only to the live stream; the completed item holds the full content. The stored log therefore has gaps in `seq`, and the live stream does not.

Before writing, the store scrubs every event. It removes the session's secrets and account e-mails or other identifiers, and it replaces the project folder's absolute path with `<project>` and the home folder with `~`; Claude's `init` message carries both paths. A payload over the size cap is cut and marked truncated; the runtime's own history keeps the full output.

**Tamper evidence.** An agent may be able to write `.isd/` (section 7). The service therefore keeps a running SHA-256 of each event log outside the project folder, in the data directory, and updates it with every append. When a log is opened or appended to and its hash differs, the run is marked as altered and the panel says so.

**Recovery.** After a restart Studio lists sessions from its index and continues one through the runtime's own resume, after ending any runtime left by the previous service (section 3). If the runtime no longer has the session (a deleted Codex thread, a Claude transcript past its retention), the session opens read-only from the event log. The bridge never rebuilds a runtime's context from its own log. Approvals pending at a crash are void, and the resumed turn shows as interrupted. A held message that was never sent shows as not sent.

## Consequences

- New code: `packages/agent-bridge` (Python, with its JSON Schema), `/agent/*` routes and the per-session SSE streams in the service, one relay command in the shell, a `permission_prompt` tool, session tokens and `--agent-session` in ISD's MCP server, and generated frontend types.
- CI gains a bridge test job on Linux, macOS and Windows. It replays recorded, scrubbed transcripts through both adapters against fake runtime executables, and covers pipes, process groups and interrupts on each system, which are the top risk. `ci.yml` runs pytest on Linux only today; macOS and Windows run only the service-secret tests and the packaging workflow.
- Installers gain no executable and no runtime; nothing from Codex or Claude Code is bundled. The sidecar build must install the new workspace member into the frozen service, where the notices step attributes it as a second Studio distribution.
- Each adapter declares a tested version range. Codex types are regenerated from `generate-json-schema` when the range moves.
- Every open session costs a runtime process, for Codex as well as for Claude Code.
- A service restart ends running turns. Sessions survive through resume.

**Risks**

- **Reads.** Claude can confine reads (`blockReadsOutsideWorkingDirectories`, and with the sandbox, sandboxed commands too). Codex 0.160.1 cannot without beta permission profiles; later Codex versions document `readOnlyAccess` with `readableRoots`. Until F03 settles this for each runtime and platform, a Codex agent that runs commands can read the service record and call every route, as [MCP](../development/mcp.md#what-the-grants-rest-on) already notes, and on native Windows Claude has no sandbox at all.
- **Session tokens and the Claude API key.** The token file limits accidental exposure only; an agent that runs commands as the same user can read it until F03 isolates reads. The Claude API key is in `claude`'s environment, which every command the agent runs inherits (open question 8).
- **The user's configuration** can approve what Studio would ask about. The notice makes this visible; it does not prevent it.
- **Approximations.** Codex's `ask` preset, the missing per-domain list in Codex's stable policy, and Claude's sandbox, which covers shell commands only.
- **`.isd/` under Codex** stays writable until F03 decides; the bridge only detects a rewritten log.
- **Moving protocols.** Codex labels its app-server experimental and has retired `untrusted`; `--bare` will become the default for `-p`.
- **Process control on Windows** (pipes under uvicorn, interrupting a turn) is unproven.

## Alternatives

- **TypeScript in a Node sidecar.** Best typed (generated Codex types, the richest Claude SDK) and matches section 12 literally, but adds a runtime to every installer and a third executable to sign, digest and test. Its main library advantage, the Claude Agent SDK, is what ADR 0001 refuses for v2.0.
- **Rust in the Tauri core.** The runner-up (section 1).
- **TypeScript in the webview, with the shell only spawning processes.** Sessions would end on every page reload, and the webview would gain process control, against section 8's rule that rendered content gets no privileged access.
- **The Agent Client Protocol (ACP)** with its community adapters. ACP (Apache-2.0, JSON-RPC over stdio) has `session/new` with `mcpServers`, `session/prompt`, `session/update` and `session/request_permission`. Its Claude adapter is built on the Claude Agent SDK and its standalone builds bundle the CLI; its Codex adapter bundles `@openai/codex` and starts the app-server. Both conflict with ADR 0001, and both add Node. The event kinds above are chosen so that an ACP adapter could be added later as another provider (A09).
- **The official Codex SDKs.** `@openai/codex-sdk` wraps `codex exec`, not the app-server the plan names (5.1); `openai-codex` installs its own Codex binary.
- **One Codex app-server per project**, with the ISD server set per thread. It saves processes, but a crash or a runaway command would affect every session of the project, and whatever is fixed at launch would be shared. A02 measures whether the saving is worth having later (section 3).
- **One lowest-common-denominator event schema without raw payloads**, or a bridge-owned conversation history. Both contradict sections 4 and 5.3.

## Open questions

1. Does the maintainer accept the Python home, and the package location under `packages/agent-bridge/` rather than `src/isd_studio/`?
2. For Codex, "Studio configuration only" is partial. Is that enough, or should it use a Studio-owned `CODEX_HOME` with a sign-in of its own (A02, F02)?
3. Is `project` the right default preset (plan sections 6 and 11), and is `full` offered at all?
4. Is one Codex app-server per project worth having later? A02 measures what one process per session costs and whether per-thread MCP servers work.
5. How long are raw payloads kept, and at what size cap (F05)?
6. Does Studio use any Codex experimental API? Proposed: not in v2.0.0, except permission profiles if F03 needs them for reads or `.isd/`.
7. Do the runtimes accept dots in MCP tool names (ADR 0003, open question 3)? `_` works meanwhile.
8. How is the Claude API key kept from the commands the agent runs, which inherit `claude`'s environment? Claude Code documents two ways. `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1` strips credentials from the environment of commands, hooks and stdio MCP servers, but it turns off the sandbox's automatic approval, so the `project` preset would ask before each command. An `apiKeyHelper` command in `--settings` that reads the key from the keychain keeps it out of the environment, but changes ADR 0001's "through the environment". F02 and ADR 0001 decide.

### What A02 and A03 must prove

| | A02 (Codex) | A03 (Claude Code) |
| --- | --- | --- |
| Discovery | Find `codex` from a macOS app started from the Finder, which does not get the login shell's `PATH`, and from the frozen service on Linux, which changes the library path for its children; read the version and refuse one outside the range. | The same for `claude`; on Windows, `claude.exe` against the npm `claude.cmd`. |
| Sign-in | `account/login/start` with `chatgpt`, `chatgptDeviceCode` and `apiKey`; `account/login/completed`, `account/login/cancel`, `account/logout`; `account/read` with the e-mail absent from everything stored; no credential file touched. | `claude auth status` for each `authMethod`; an API key and cloud credentials through the environment, confirmed by `init.apiKeySource`; a subscription-only setup refused in the panel; the key absent from `raw`, logs and fixtures. |
| Session | `initialize` with `clientInfo.name` `isd_studio` and no experimental API; one process per session, with its start time and memory, against one app-server per project; `thread/start`, `thread/resume` and `thread/fork` with `approvalsReviewer: "user"`; `model/list`; `config/read` for the notice. | A long-lived `claude -p` taking several stream-JSON turns, or the per-turn `--resume` fallback; every behaviour-relevant flag explicit; the whole suite again with `CLAUDE_CODE_SIMPLE=1`. |
| MCP | ISD's server reading the token file whose path a per-thread `mcp_servers.isd.env` gives, or another way that keeps the token and its path off the command line and out of Codex's environment; `default_tools_approval_mode = "approve"` running its tools without a prompt in each preset; a dot in a tool name; a call longer than 60 s with `tool_timeout_sec` set; a `required` server failing. | ISD's server reading the token file named in an owner-only `--mcp-config <file>`; `--allowedTools "mcp__isd__*"` in each preset, `dontAsk` included; a dot in a tool name; a permission prompt unanswered for more than 30 minutes, with progress notifications; the prompt result without `structuredContent`; `--strict-mcp-config` on and off. |
| Context | `text_elements` with UTF-8 byte ranges for `@` labels; whether a file path in `mention` has an effect; an image; the rendered context block; a reference fetched through `workspace_get`. | Text and image blocks with the same context block; the same reference fetch. |
| Events | Every notification seen maps to a kind or `provider`; scrubbed fixtures, free of paths, e-mails and tokens, committed for tests. | The same, with partial messages, thinking, tool progress and turn correlation through `--replay-user-messages`. |
| Approvals | Each kind answered with each option, including a partial permissions grant and `availableDecisions` where present; each kind made void by a stopped turn, a closed session and a service restart; a session approval answering a later request; a workspace approval answered through the service. | `permission_prompt` allow, allow with `updatedInput`, deny; a request made void by a stopped turn and by a service restart; session approvals; a user `PermissionRequest` hook deciding first; a workspace approval. |
| Interrupt and recovery | `turn/interrupt` during a command; `turn/steer`; SIGKILL the service mid-turn, then check that no runtime survives and nothing is appended afterwards, then `thread/resume` and `thread/turns/list`. | The documented interrupt request, then SIGINT, during a tool call on each system, and whether the process keeps reading stdin; a message held during a turn (per-turn fallback); the same SIGKILL test, then `--resume` and `--fork-session`. |
| Policy | Each preset, with and without a user configuration that sets `approvals_reviewer = "auto_review"`: a write inside and outside the project, a write into `.isd/`, a network call, web search under `network: off`, a host on and off the allow-list, a read of the Studio data folder and of the token directory. | Each preset, with and without a user allow rule `Bash(*)` and a user `PermissionRequest` hook: the same checks; "Studio configuration only"; each preset on native Windows without the sandbox. |
| Platform and timing | macOS, Linux, Windows: pipes under uvicorn, process-group cleanup when the window closes; p95 delay from runtime to panel. | The same. |
| Terms | Only the paths ADR 0001 permits; nothing bundled. | The same. |
