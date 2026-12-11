# ADR 0002: AgentAdapter interface and Agent Bridge architecture

- **Status:** Accepted
- **Provisional:** section 10 as a whole, and every other statement about Claude Code, in this ADR and in [Agent runtimes](../development/agent-runtimes.md), except those marked (A03), which A03's signed-out half confirmed. A05 does not start from these parts; A04 and the core start from everything else. ADR 0004 will record what A03's signed-in half changes.
- **Date:** 2026-12-11
- **Issue:** A01 (M0)
- **Partly superseded by:** [ADR 0005](0005-codex-command-groups.md), proposed: section 3's sentence on how a Codex command's group is found, which takes it from the `processId`.
- **Related:** [ADR 0001](0001-agent-runtime-authentication.md) (which runtime paths and sign-ins are permitted); [ADR 0003](0003-workspace-protocol.md) (references, the workspace view, session tokens, run records and `authorize`). Prototypes A02 (Codex) and A03 (Claude Code) test it.
- **Evidence:** [Agent runtimes](../development/agent-runtimes.md): what Codex and Claude Code offer a client, how each part of the interface and each approval reply maps to them, what A02 and A03 must prove, and the sources, read on 2026-12-10 and checked by an independent review on the same date. [Codex through `codex app-server`](../agent/codex-prototype.md): what prototype A02 found against `codex-cli 0.160.1` on macOS on 2026-12-11, which this revision follows for Codex except where [the closing paragraph](#what-a02-and-a03-must-prove) says it departs from it. [Claude Code prototype](../agent/claude-code-prototype.md): what A03's signed-out half found against Claude Code 2.1.341 on macOS on 2026-12-11.

## Context

The [v2.0 plan](../development/v2.0-plan.md) asks for a thin Agent Bridge between the desktop and existing agent runtimes (sections 4 and 5). The bridge must not take over planning, reasoning, memory or tool choice, and must not reduce the agents to their lowest common denominator (5.3). It carries contextual references and selections to the agent (7.2 to 7.4), attaches ISD's MCP server and user-authorised external servers (10), enforces Studio's execution permissions and records execution evidence (11). The first target is the vertical slice in section 19.

Two runtimes are in scope, both installed by the user and neither bundled ([ADR 0001](0001-agent-runtime-authentication.md)). The Codex app-server speaks JSON-RPC over stdio, with threads, turns and typed items, and asks its client for approvals. Claude Code runs as `claude -p` with stream-JSON on stdin and stdout, and asks for approvals through an MCP tool. Both keep their own conversation history, both take MCP servers, and both load the user's own configuration, which can approve actions without asking anyone. Their sandboxes, approval rules and configuration layers differ in detail; [Agent runtimes](../development/agent-runtimes.md) compares them.

v1 already runs one sidecar: the frozen Python service `isd-runtime`. The Tauri shell starts it, passes a per-launch secret on stdin, reads its port from stdout, relays every webview request to it over HTTP with that secret, and stops it by closing stdin (`apps/desktop/src-tauri/src/main.rs`, `src/isd_studio/runtime.py`). The packaging pipeline lists every shipped component in the notices, digests and signs the service, and tests the installed app offline on three systems ([desktop packages](../development/desktop-packaging.md)). The stdio MCP server (`isd-runtime mcp`) is another client of the same service ([MCP](../development/mcp.md)).

## Decision

### 1. Where the bridge runs

**Python, as the import package `isd_agent_bridge` under `src/`, beside `isd_studio` and in the same `isd-studio` wheel, loaded by the existing service.** [Agent runtimes](../development/agent-runtimes.md#where-the-bridge-could-run) compares it with Rust in the Tauri core and TypeScript in a Node sidecar. The deciding points:

- The runtimes speak line-delimited JSON over stdio, so no client library is needed. The one library that would favour TypeScript, the Claude Agent SDK, is refused by ADR 0001 for v2.0.
- Everything the bridge must reach besides the runtimes (the workspace protocol, session tokens, `authorize`, ISD's MCP server, job and run records) is already in the service, as local calls.
- The service is already packaged, signed, attributed in the notices and tested offline on three systems. A Node sidecar would add a third executable to sign, digest and test, and tens of MB to every installer.

**Runner-up: Rust in the Tauri core**, which avoids the extra hop and survives service restarts. The choice would change if A03 or the real service shows that event latency through the service and relay is visible in the panel, or that service restarts lose sessions in practice (move adapters to Rust; the interface below is plain JSON and ports directly). A02 saw neither for Codex: a p95 of 15 ms from the runtime to a consumer in the service's own process over the first half of a live turn (the second half and the delay to a panel were not measured), and threads that resumed after the service was killed ([findings](../agent/codex-prototype.md#measurements)). A busy service delaying events is not by itself a reason to move: CPU-bound Python code in a thread of the service's process added about 45 ms to every event in A02, so CPU-bound work belongs in processes of its own. In v1, `jobs.py` runs each job's handler in one worker thread of the service's process, one job at a time; the device check, probe training and applying, embedding, prediction and atlas handlers do their heavy work in child processes through `JobContext.run_process`, but `bench.compare` computes its statistics in that thread. The delay is measured again once the real service exists; a job in another process was not measured. It would also change if v2.0 ships a Node runtime for another reason, which removes the TypeScript option's main cost.

This departs from the plan's sketch in section 12, which puts the bridge in `packages/agent-bridge/`: one distribution means one wheel, one version and one release, where a second would have to be published, versioned and installed into the sidecar on its own. The sketch's sub-folders (`core`, `adapters/codex`, `adapters/claude_code`, `sessions`, `events`, `permissions`) become sub-packages as issues need them. `isd_agent_bridge` imports `isd_workspace_protocol` and never `isd_studio`. When the service loads the bridge, it passes in what the bridge needs from `isd_studio`: the data directory; the functions that mint, renew and revoke session tokens; `authorize` and the workspace service's handling of a pending approval (handing it to the session, answering it, expiring it); resolving and pinning references and freezing a selection; run records and access to `studio.sqlite3`; the `isd-runtime mcp` command; and the child-process environment with Studio's variables removed and the Linux library path restored. The service passes these as one object whose type `isd_agent_bridge` defines. Anything else the bridge comes to need is added to that type, never imported. A04 adds a test for the rule: it imports `isd_agent_bridge` in a fresh interpreter and checks that no `isd_studio` module was loaded.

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

The service gains `/agent/*` routes and one SSE stream per session, `/agent/sessions/{id}/events`, like ADR 0003's stream per project. Every `/agent/*` route that changes anything (sending a message, answering an approval, starting, resuming, forking, configuring, interrupting or closing a session, withdrawing a session approval, signing in or out) accepts only the desktop secret (ADR 0003, section 3), and otherwise returns 403 `denied`. The session streams accept either secret. Event IDs are the session's sequence numbers, so a reconnecting relay resumes each stream with its own `Last-Event-ID`. The relay holds a stream open for each session the panel shows. The bridge's public types are pydantic models; their JSON Schema is exported next to the package and the frontend's TypeScript types are generated from it, as ADR 0003 does for the workspace protocol.

### 2. The AgentAdapter interface

One adapter per runtime. The bridge core owns the registry, the session store, the process environment, context rendering, held messages, session approvals and the approval broker; adapters only translate. The provider IDs `codex` and `claude-code` are internal; the panel names the providers as ADR 0001 requires (condition 3: a provider that "runs Claude Code").

```python
from collections.abc import AsyncIterator
from datetime import datetime
from pathlib import Path
from typing import Annotated, Any, Literal, Protocol

from pydantic import BaseModel, Field, SecretStr

# ADR 0003, src/isd_workspace_protocol/
from isd_workspace_protocol import ResourceRef, WorkspaceView

Json = dict[str, Any]


class RuntimeStatus(BaseModel):
    provider: str  # "codex", "claude-code"
    installed: bool
    # the user's installation, or a path set in Studio; never bundled
    executable: Path | None
    version: str | None
    supported: bool  # inside the adapter's tested version range
    problems: list[str]


class AuthStatus(BaseModel):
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


class ModelOption(BaseModel):
    id: str
    label: str
    default: bool
    reasoning_efforts: list[str]  # [] when the runtime exposes none
    raw: Json


class Capabilities(BaseModel):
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


class ExecutionPolicy(BaseModel):
    """Studio's permission setting for a session; F02 to F04 own the UI; `project` is the default (section 7)."""

    preset: Literal["read-only", "ask", "project", "full"]
    network: Literal["off", "allowlist", "on"]
    allowed_domains: list[str] = []
    extra_writable: list[Path] = []  # granted by the person, outside the project root


class McpServer(BaseModel):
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


class SessionSpec(BaseModel):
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


class SessionSecrets(BaseModel):
    """Secrets for one session. Never on a command line, stored, logged or put in raw; sections 3 and 4 say where each goes."""

    # ADR 0003; written to an owner-only file, never to an environment
    session_token: SecretStr
    # F02, Claude adapter only: the API key or cloud-provider variables, for the
    # environment or an apiKeyHelper named in --settings (section 4)
    credentials: dict[str, SecretStr] = {}
    # F02: values for user-authorised servers' secret_env
    server_secrets: dict[str, SecretStr] = {}


class SessionInfo(BaseModel):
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


class ReferenceAttachment(BaseModel):
    type: Literal["reference"] = "reference"
    ref: ResourceRef  # pinned: a resource, region, file, frozen selection/<ULID> or mark (ADR 0003)
    # UTF-8 byte offsets of its mention in UserTurn.text
    span: tuple[int, int] | None = None


class WorkspaceViewAttachment(BaseModel):
    type: Literal["workspace-view"] = "workspace-view"
    view: WorkspaceView  # revision, state_rev, focus, open resources; default only with workspace.view


Attachment = Annotated[
    ReferenceAttachment | WorkspaceViewAttachment, Field(discriminator="type")
]


class UserTurn(BaseModel):
    message_id: str  # set by the panel; joins input.held and input.sent
    text: str
    # one per chip in the tray, at most one workspace view; nothing else is sent
    attachments: list[Attachment] = []


class PreparedTurn(BaseModel):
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
    "approval.resolved",
    "usage",
    "notice",
    "error",
    "provider",
]


class BridgeEvent(BaseModel):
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


class ApprovalOption(BaseModel):
    id: str  # "allow-once", "allow-session", "deny", "deny-and-stop", or "<provider>.<name>"
    label: str


class ApprovalRequest(BaseModel):
    approval_id: str
    session_id: str
    turn_id: str | None
    item_id: str | None
    kind: ApprovalKind  # "workspace": from ADR 0003's authorize, answered by the workspace service
    title: str
    # command and cwd, paths and diff, tool and input, host, permissions asked
    detail: Json
    options: list[ApprovalOption]  # only what this runtime accepts for this request
    raw: Json


class ApprovalReply(BaseModel):
    approval_id: str
    option: str
    message: str | None = None  # returned to the agent with a denial
    updated_input: Json | None = None  # Claude only: allow with edited input
    answers: Json | None = None  # user-input answers, elicitation content
    # permissions: the subset granted; None grants what was asked
    granted: Json | None = None
    scope: Literal["turn", "session"] | None = None  # permissions


class SessionApproval(BaseModel):
    """An "allow for this session" answer, kept by the bridge. Not one of ADR 0003's session grants."""

    session_approval_id: str
    kind: ApprovalKind
    rule: Json  # what it matches; F04 owns the matching rules
    from_approval: str  # the request it answered
    given_at: datetime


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
```

How each method maps to Codex and Claude Code is in [Agent runtimes](../development/agent-runtimes.md#how-the-adapters-map-the-interface). Sections 3 to 11 state what the core and both adapters must do.

### 3. Processes, environment and session tokens

**One runtime process per agent session, for both runtimes.** A crash, a hang or a runaway command then affects one session, and each process starts with its own session's policy, MCP configuration and credentials. The cost is a Codex process start and its memory for every session rather than every project. For `codex-cli 0.160.1` on macOS, A02 measured about 24 ms from spawn to the `initialize` answer and about 170 MiB resident for an idle app-server, an upper bound since resident size counts shared pages, with the user's own MCP servers on top ([M1 and M2](../agent/codex-prototype.md#measurements)). One app-server per project is not pursued for v2.0 (open question 4). A separate short-lived Codex process with no thread and no token answers `account/read`, `model/list`, `config/read` and sign-in. It stays alive through a sign-in until `account/login/completed` arrives, and `auth_status` reads from it, since a running session's process learns of a new sign-in only through its own `account/updated`.

**Finding Codex.** The Codex adapter's `discover()` tries a path set in Studio first, then the PATH, then the login shell's PATH, then well-known install folders. An app started from the macOS Finder does not get the login shell's PATH, and in A02 `codex`, installed in a user folder, was not found with only the system folders on the PATH; a real Finder launch was not tested.

**The environment** of a runtime process is the service's own, with Studio's internal variables removed and, for Claude, the credential variables F02 supplies added when the key goes through the environment (section 4). On Linux, the library path that the frozen service changes is restored for the child. Neither the session token nor any user-authorised server's secret is put in it, because every command the agent runs and every MCP server the runtime starts inherits it.

**Session tokens.** The service mints a token when the bridge starts or resumes a session; the bridge renews it while the session is open; it is revoked when the session ends (ADR 0003). The service writes the token to an owner-only file under the data directory's `run/sessions/`. Only that file's path is passed on, as `ISD_STUDIO_SESSION_TOKEN_FILE` in the `env` of Studio's own `isd` server entry:

- Claude: the entry is in an owner-only MCP configuration file in the same directory, passed by path with `--mcp-config <file>` (A03: the server read its token from that file, and neither the token nor its path was on `claude`'s command line).
- Codex: a per-thread `mcp_servers.isd` entry in the `config` of `thread/start`, `thread/resume` and `thread/fork`, whose `env` holds the path; a path is not a secret. It is sent on resume and fork too, because each resume mints a new token. In A02 this worked on all three calls, each thread's server read its own token file, and neither the token nor its path was in Codex's arguments or environment.

Neither the token nor its path appears on a command line, in the runtime's environment, in the project folder or in the event log. `--project-id` and `--agent-session <id>` carry no credential, and the server checks that they match the token. A token's presence puts the server in v2 mode, in which it never reads the service record. This limits accidental exposure. It does not keep the token from an agent that runs commands as the same user; that depends on F03's read isolation. For Claude, the token directory is also in the sandbox's denied read paths (section 7).

**Process lifetime.** Each runtime runs in its own process group (a new session on macOS and Linux), and the bridge stops it by signalling the group, so the commands it started stop too; Codex is the exception (below). On Linux the child also gets `PR_SET_PDEATHSIG` with `SIGTERM`, never `SIGKILL`, so it ends if the service is killed, and a Codex app-server then ends its commands as it does when asked to stop; for Codex the closed input pipe is a second route. Neither was tested on Linux. The signal follows the thread that started the child, not the process, so the bridge starts runtimes from a thread that lives as long as the service. On Windows runtimes belong to the service's job object, so they end with it; how the bridge stops one session's runtime and its commands there is A04's to define.

The bridge records in the data directory each runtime's process ID and start time and, for Codex, the process group of each command in progress. A command's group comes from the `processId` on its `item/started` when that has one; otherwise from a scan of the app-server's descendants after an `accept`, repeated until the command is found. In A02 only commands that needed no approval had a `processId` on `item/started`; an approved command's `processId` first appeared on `item/completed`. Two gaps are known: until its group is recorded, a command that outlives a killed app-server is not found; and a recorded group whose members that started before the record's last write have all exited is not ended (below). After a service restart the bridge ends any runtime left by the previous service whose start time matches the record, before resuming that session, so an orphan cannot append to a history that a resumed process also writes. It also ends the recorded command groups whose app-server is gone: the whole group, not only its leader, because a leader can exit while processes it started remain, and only if at least one of its members started no later than the last write of the record, since a group's ID is not reused while any member lives.

**Stopping a Codex turn.** A command that Codex starts runs in a process group and session of its own. In A02 (`codex-cli 0.160.1`, macOS), `turn/interrupt` ended the turn but not the command. A turn's command survived `SIGKILL` of the app-server's group; a `command/exec` command survived both that and `SIGKILL` of the app-server alone. Each surviving command was adopted by `init`. Closing the app-server's input and sending `SIGTERM` to its group ended both, because the app-server ends its commands when it exits ([findings](../agent/codex-prototype.md#interrupt-and-recovery)). In A02 a command's `item/started`, with status `inProgress`, came before its approval request, so a command waiting for approval has an item in progress but has not run. So stop has three steps:

1. The adapter refuses every pending request (section 8).
2. If a `commandExecution` item has started, has not completed and had no approval request pending at the stop, its command is running, whether or not its `processId` is known. The adapter closes the app-server's input and sends `SIGTERM` to its group, the sequence that was tested, and resumes the thread in a new process on the next message, where the turn shows as interrupted. If the app-server has not exited after a grace period (3 s in the prototype; the Codex adapter issue sets the default), the adapter sends `SIGKILL` and then ends the command groups in its process record. This fallback was not tested.
3. Otherwise it sends `turn/interrupt` if the turn has not ended. If the turn has not ended within a grace period after `turn/interrupt`, the adapter closes the app-server as in step 2.

After a stop that closed the app-server, if the runtime has not reported the turn's end by the time its output ends, that is, once the adapter has read the app-server's output to the end, the core emits `turn.ended` with `status: "interrupted"` itself (section 9). The session is then `idle`, with no turn open and no process until the next message, which starts one and resumes the thread; the adapter does not report that planned exit as a `failed` or `closed` session. The session's event stream and its `seq` continue across the two processes, and the turn that the resumed thread's own record shows as interrupted is not emitted a second time. Interrupting the turn and then signalling the command's own group, which would keep the app-server, is an untested alternative for the Codex adapter issue to try.

Unproven: whether a `commandExecution` item's `processId` is the command's process or its group leader, how an approved command's group is found, whether the app-server sends `turn/completed` before it exits on `SIGTERM`, and all of this on Linux and Windows.

### 4. Sign-in

Studio follows ADR 0001.

- **Codex.** `sign_in("chatgpt" | "chatgptDeviceCode")` calls `account/login/start` and returns the `loginId` with `authUrl`, or with `verificationUrl` and `userCode`; Studio opens the URL in the system browser. `sign_in("apiKey", api_key=…)` passes the key once, as a `SecretStr`; Codex keeps it, and the bridge neither stores nor logs it. The adapter waits for `account/login/completed` and reports the outcome from its `success` and `error` through `auth_status`, which the panel polls while a sign-in is pending; a cancelled sign-in also sends `completed`, with `success: false`. Codex 0.160.1 does not check an API key (in A02 a made-up key was reported as a success), so the panel never shows an accepted key as a working one: a bad key shows only when a turn fails. `sign_out()` sends `account/login/cancel` for a pending sign-in and `account/logout` otherwise. Codex's `chatgptAuthTokens` mode is not used.
- **Claude Code.** Studio builds no Claude sign-in, so `sign_in` returns only `how_to_sign_in`. The agent panel's supported path is the user's own API key or cloud-provider credentials, which F02 keeps in the OS keychain and the core supplies to the `claude` process it starts (`SessionSecrets.credentials`), through the environment or through an `apiKeyHelper` named in `--settings`, as ADR 0001 allows; F02 decides which. Through the environment, the commands the agent runs inherit the key (open question 8). Subscription sign-in in the agent panel is a release gate (ADR 0001, condition 4). Until it is answered, the panel does not start a session whose only credential is a subscription (`authMethod` `claude.ai` or `oauth_token`, including an inherited `CLAUDE_CODE_OAUTH_TOKEN`); it points to the API key setting and to the terminal panel. Claude Code prefers `ANTHROPIC_API_KEY` to a subscription, but cloud-provider variables and `ANTHROPIC_AUTH_TOKEN` come before it, so the adapter checks `init.apiKeySource` and ends the session if Claude Code is not using the credential Studio supplied. `init` arrives only with the first user message (A03). The check can therefore come only after the first message has been sent on whichever credential Claude Code chose, unless `initialize.account` (`tokenSource`, `apiProvider`), which arrives before the first turn, is enough to make it; A03's signed-in half settles which. `sign_out()` changes nothing in Claude Code; F02 removes the key from the keychain.

Credentials never reach `raw`, logs or fixtures. The core knows every value in `SessionSecrets` and removes it from anything it writes. Codex's `account/read` returns the ChatGPT account e-mail and `workspaceRouting.chatgptAccountId`; `AuthStatus.raw` and every stored message drop both, with any other account identifier.

### 5. Context

One chip in the composer's context tray is one attachment, and nothing is sent that is not an attachment (ADR 0003, section 5). An attachment is either a reference or the workspace view. Mentions, regions and the person's selection are all references: the selection is frozen as `selection/<ULID>` when the person starts a draft or pins its chip, and otherwise when the person presses Send (ADR 0003, section 5), so there is no separate selection field. The workspace view (project revision, `state_rev`, focus and open resources) comes at most once per message. While the session holds ADR 0003's `workspace.view` grant, it is attached to every message and its chip cannot be removed; without the grant it is absent unless the person adds it to one message (ADR 0003, section 5).

The core renders the attachments once, into one plain-text block, in the same way for both runtimes. For each reference the block gives its label, its pinned reference and, where the project's data-transfer policy (F05) allows, a small value such as a region's sequence; for the workspace view, its fields. Image files among the attachments go as images where F05 allows. Larger content stays behind the reference, and the agent reads it with `workspace_get` and the other `workspace_*` tools. Adapters only place the block: Codex as a second `text` input after the person's text, Claude as a second text block in the same message. The person's text goes to the runtime unchanged.

Mention spans are UTF-8 byte offsets, the unit of Codex's `text_elements`; code that holds Python string indexes converts them. The Codex adapter sends them as `text_elements`, which Codex uses to render and persist the message, not as context for the model, and checks each range first, because Codex 0.160.1 accepts a range past the end of the text. It sends no `mention` input: in A02 a file path there had no effect, for a file inside the project or outside it, so the context block carries every reference.

The agent cannot move the person's view. `workspace_select` records a mark, `workspace_open` opens a background tab and `workspace_focus` is only a request; each returns the effect it had, so the agent does not report a change it did not make (ADR 0003, section 5).

### 6. MCP servers and the user's runtime configuration

**Studio's server** is `isd-runtime mcp --project-id <uuid> --agent-session <id>`, which reads its token from the file its entry names (section 3). Its tools use underscores (`workspace_get`, `workspace_command`), as ADR 0003, section 9, decides (open question 7): both runtimes list tools spelled with `_` (A02; A03, signed out), and a call from Claude Code waits for A03's signed-in half. They are allowed at the runtime level, so that only the workspace service's `authorize` decides about them and nothing is asked twice: `--allowedTools "mcp__isd__*"` for Claude, `mcp_servers.isd.default_tools_approval_mode = "approve"` for Codex. `permission_prompt` therefore never asks a second time about a Studio tool. The Codex configuration reference does not define `approve`; in A02 it ran a read tool and a write tool without a prompt under `read-only`, `ask` and `project`; the Claude Code flag, and a call that waits past 30 minutes, wait for A03's signed-in half. If Studio's server ever asks for input through an MCP elicitation, its form schema is written by hand with only `$schema`, `type`, `properties` and `required`: Codex 0.160.1 silently cancels a request whose schema has a top-level `title`, which a generated schema has.

Tools that wait must outlast the runtimes' MCP time limits. These are Claude's permission prompt and any ISD tool waiting on an ADR 0003 approval. Claude aborts a stdio tool call after 30 minutes without a response or progress, so Studio's server sends a progress notification every minute while it waits, and the bridge sets `MCP_TOOL_TIMEOUT` very high in `claude`'s environment, since Claude's wall-clock limit of about 28 hours applies even with progress. It sets no per-server `timeout`, which would cap the whole call. Codex ends an MCP call after `tool_timeout_sec` (with 0.160.1, A02 saw no limit when it is not set), so the bridge sets `mcp_servers.isd.tool_timeout_sec` above ADR 0003's wait limit. The permission prompt tool returns one text block and no `structuredContent` (with the MCP Python SDK, `structured_output=False`).

**User-authorised servers** come from the project's list. Their secrets come from F02 (`SessionSecrets.server_secrets`) and, like the token, stay out of the runtime's environment and off the command line. For Claude they go in that server's `env` in the owner-only MCP configuration file. For Codex they can go in that server's `env` in the thread `config`: in A02 the value reached that server alone, and a signed-out Codex home kept it in none of the files that were read. Studio still passes no such secret to Codex until the maintainer has confirmed, on a signed-in Codex home, that no file keeps it; agents do not open credential files ([`AGENTS.md`](../../AGENTS.md), rule 6). Claude's prompt tool cannot approve an MCP tool marked as requiring user interaction: Claude turns such an `allow` into a deny. User-authorised tools with that marking are therefore always denied in the panel.

MCP hosts outside Studio are not bridge sessions. They use ADR 0003's external sessions, with a token file, and `ask` resolves to deny for them.

**The user's runtime configuration** is loaded by default (`use_runtime_config`), because a session runs the user's runtime. The user's allow rules, hooks, plugins and other extensions therefore apply, and approvals they decide never reach Studio. At session start the bridge emits a `notice` (`code: "runtime-config"`) that says so, and lists what the runtime reports it loaded: for Claude, before the first turn, the `initialize` response (permission mode, sandbox, commands, agents) and `mcp_status` (MCP servers), since `init`, which also lists plugins and skills, arrives only with the first message (A03); for Codex, `config/read` with `includeLayers` (each layer, and which layer each setting comes from) and `mcpServerStatus/list`. The panel shows the notice before the first turn.

A per-project setting, **"Studio configuration only"**, turns this off:

- Claude: `--setting-sources project,local`, without `user`, and `--strict-mcp-config`. Managed settings still apply.
- Codex 0.160.1 has no documented switch that ignores the user's `config.toml`. The bridge overrides what matters for every session anyway (the approvals reviewer, sandbox, approval policy and web search). In the thread `config` of `thread/start`, `thread/resume` and `thread/fork` it also sets `enabled = false` for every MCP server that `config/read` reports for the project folder, and `features.apps = false` and `features.plugins = false`; in A02, without the two features a plugin's server and the built-in apps connector kept running. The user's rules, hooks and profiles still apply, and so does a project's own `.codex/config.toml` in a folder the user already trusts (section 7; that case, with a server defined there, was not tested). The notice says so (`Capabilities.studio_config_only = "partial"`). This is enough for v2.0 (open question 2). Pointing `CODEX_HOME` at a Studio folder would ignore all of them but also the user's sign-in, so Studio does not use a `CODEX_HOME` of its own.

### 7. Execution policy

The working directory is always the project root; extra writable folders are explicit grants. Studio does not relocate the runtime's home (`CODEX_HOME`, the Claude configuration folder), so the user's sign-in stays where the runtime keeps it. Each row is the closest equivalent, not an identical policy. A02 tested the Codex column of `read-only`, `ask` and `project` on macOS; `full` was not tested. A03 tests every row.

| Studio preset | Meaning | Codex (`sandbox`, `approvalPolicy`) | Claude Code |
| --- | --- | --- | --- |
| `read-only` | No writes and no network. Commands that only read run without asking; nothing asks. | `read-only`, `never`. Every command runs, inside a read-only sandbox. | `--permission-mode dontAsk`, sandbox on, sandboxed writes to the working directory denied (`sandbox.filesystem.denyWrite`), no unsandboxed retry, `Edit` denied. Reads, read-only commands and the commands the user's own rules approve run (section 6), inside the sandbox; everything else is denied. |
| `ask` | Read-only commands run. Edits, other commands, network use and escalations ask. | **Approximate:** `read-only`, `on-request`. A command the read-only sandbox allows runs without asking, whatever it was meant to do; edits, writes and network ask as escalations. | `--permission-mode default`, sandbox on. |
| `project` (default) | Edits and commands inside the project run, except writes to `.isd/`. Writes elsewhere, other than to a temporary folder of the session's own, network use and escalations ask. | `workspace-write`, `on-request`; `writableRoots` = grants; a temporary folder of the session's own (below). | `--permission-mode acceptEdits`; sandbox on with `sandbox.autoAllowBashIfSandboxed: true` and `sandbox.filesystem.allowWrite` = grants; `--add-dir` per grant. |
| `full` | No sandbox and no prompts; chosen per project by the person (below). | `danger-full-access`, `never`. | `--permission-mode bypassPermissions`, sandbox off. |

New sessions in a project start with `project`, unless the project chooses a tighter preset for them; F02 to F04 own that setting.

**`full`.** The person turns it on per project, in the desktop only (the desktop secret), behind a warning that names what it switches off, and the status bar shows it while it is active. It is never a default and never carried to another project. Studio never sets it for an agent, from a project file or on a session token's request, and no tool of Studio's changes it. The opt-in is kept in the data directory, keyed by the project's ID, never in `.isd/`, which an agent can write under Codex (below). A command inside the sandbox cannot write it there. It can be written by a command or file change that runs outside the sandbox, whether the person approves it in Studio or their own rules or hooks do (section 6); by any Claude Code command on native Windows, which has no sandbox; by a tool of another MCP server, or a hook, which no sandbox covers (ADR 0003, section 2); and by any command of a session already under `full`. The core reads it there each time it starts, resumes, forks or reconfigures a session with `full`, and never takes the policy recorded in the session index as permission. Turning it on only makes `full` available in that project: it applies to no session by itself, and the person chooses it per session, in the desktop. Turning it off does not stop a running turn by itself; the person may stop it and apply the change at once, as for any tightening of a preset during a turn ([workspace interaction](../design/workspace-interaction.md#3-a-turn), section 3). From its next turn, a session that used `full` runs with the preset that new sessions start with in that project, and the session says so; a resume or fork of such a session starts with that preset too. The panel offers `full` only for a runtime whose adapter reports `Capabilities.full_preset`. Like `sandbox`, that flag is reported for the system the adapter runs on, and an adapter reports it only on a system where its issue (A04, A05) has tested `full`; the core refuses `full` otherwise, as it refuses `allowlist`.

**In every session:**

- Codex: `approvalsReviewer: "user"` on every `thread/start`, `thread/resume` and `thread/fork`, so that a user's `approvals_reviewer = "auto_review"` cannot send Studio's approvals to a reviewer agent; A02 stood in for the user's setting with `-c`, and this was not tested against a real `config.toml`. `thread/start` takes only the `sandbox` mode; `writableRoots` and `networkAccess` go in `sandboxPolicy` on every `turn/start`, including the first turn after a resume. The `granular` approval policy (an object, `{"granular": {…}}`) is not used. Under `project` the adapter keeps the system's temporary folders read-only and gives each session a temporary folder of its own, outside the project and the data directory, so that build and plotting tools still have one; the preset's description to the person says so. The system's temporary folders hold other programs' files, among them the worker scripts that the one-file service unpacks there and runs by path, outside any sandbox, for its model, probe and atlas jobs: a session that could write them could run code as the person without asking. How this is done is A04's to try: for example, `sandboxPolicy` sets both exclusions and lists the session's folder in `writableRoots`, and the app-server's `TMPDIR` names that folder, so that commands use it. If 0.160.1 cannot give commands that folder, A04 tries the fallback: the system's folders stay read-only and a write to a temporary folder asks, as any write outside the project does. An adapter reports `Capabilities.project_preset` only on a system where its issue (A04, A05) has seen a write to the system's temporary folders blocked under `project`. Elsewhere the core refuses `project` for that runtime, as it refuses `full`, and that runtime's sessions start and resume with `ask`, until a later ADR decides. In A02 the prototype sent `workspaceWrite` without excluding the temporary folders, and 0.160.1 answered with `excludeTmpdirEnvVar` and `excludeSlashTmp` both false; neither exclusion, nor a write to a temporary folder, was tried. The same three thread calls carry `projects.<project root>.trust_level = "untrusted"` in their `config`, through one helper: without it, `thread/start` with `workspace-write` writes a `trusted` entry for the folder into the user's `config.toml` (0.160.1, A02), and Studio never changes the user's configuration. The cost: a project's own `.codex/config.toml` then loads only in a folder the user already trusts, and the session-start notice says so. Only a marker MCP server was seen not to load; the hooks and execution policies of a project's own `.codex/` folder were not observed.
- Claude, every preset except `full`: in the `--settings` JSON, `sandbox.enabled: true`, `sandbox.failIfUnavailable: true`, `permissions.blockReadsOutsideWorkingDirectories: true`, `permissions.blockWritesOutsideWorkingDirectories: true`, and the token directory (the data directory's `run/sessions/`) in `sandbox.filesystem.denyRead`. With the sandbox on, the read block also keeps sandboxed commands out of the home folder and other user roots. `sandbox.filesystem` entries in `--settings` are absolute paths (the project's `.isd`, the data directory's `run/sessions`), because the docs define relative ones only for project and user settings. Every flag that changes behaviour is passed explicitly, `--model`, `--effort`, `--setting-sources` and `--permission-prompts host` included, and `--model` and `--effort` are first checked against `initialize.models`, since `claude` 2.1.341 starts with a bad value instead of refusing it: a bad `--effort` runs at the default, and a bad `--model` is found only at the first request (A03).
- Claude's unsandboxed retry: Claude may retry a command that the sandbox blocked outside the sandbox (`dangerouslyDisableSandbox`), and a user allow rule that matches the command also approves the retry. `read-only` therefore adds `sandbox.allowUnsandboxedCommands: false`, so Claude ignores the retry, and `Edit` in `permissions.deny`, which wins over the user's allow rules. `ask` and `project` add an ask rule `Bash(dangerouslyDisableSandbox:true)`, which takes precedence over a matching allow rule.

**`.isd/`.** ADR 0003 lets agents read `.isd/` but never write it, and the session's evidence lives there (section 11). For Claude, `permissions.deny` holds `Edit(./.isd/**)`, which covers every built-in editing tool, and `sandbox.filesystem.denyWrite` holds the project's `.isd` as an absolute path, so sandboxed commands cannot write it either; the retry settings above keep a command retried outside the sandbox from writing it without a prompt. Claude does not match `Write(path)` rules, so none is added. Under `full` nothing protects `.isd/`. Codex 0.160.1 cannot protect a subfolder of a writable root: in A02 `workspace-write` blocked writes to `.git` and `.codex` but not to `.isd/`, and the beta permission profiles that can deny a subtree are experimental in the app-server. Nor does Codex confine reads: in both sandboxes a command read the Studio data folder and the token directory. For Codex, prevention is F03's to decide, for reads outside the project as well as for `.isd/`; the bridge detects a rewritten event log (section 11). So, in short: under Codex the read-only sandbox of `read-only` and `ask` blocked a write into `.isd/` in A02, though in `ask` the person may approve one as an escalation, and `project` and `full` do not protect it; under Claude Code every preset but `full` denies its file tools and sandboxed commands writes to it, except that commands are not sandboxed on native Windows; A03's signed-in half and A05 confirm it. Under either runtime, a tool of another MCP server or a hook is not kept out (ADR 0003, section 2).

**Network.**

- `off`: Codex `networkAccess: false` and `web_search = "disabled"` in the thread `config`, since web search is `cached` by default and does not follow `networkAccess`. Claude's sandbox allows no domains, and `permissions.deny` holds `WebFetch` and `WebSearch`, which follow permission rules rather than the sandbox.
- `allowlist`: Claude `sandbox.network.allowedDomains` and `WebFetch(domain:…)` allow rules. Codex has no per-domain list in its stable policy, and its adapter reports `Capabilities.network_allowlist = False`; the panel does not offer `allowlist` for a runtime without it. If a policy with `allowlist` still reaches such a runtime (a project default set while another runtime was chosen, say), the core refuses to start or reconfigure the session, with a clear error, and never treats it as `on`. The Claude adapter reports `True`, which A03 confirms. `network_proxy` was not tried and is experimental, so Codex has no `allowlist` in v2.0.0 (open question 6). In A02 a blocked network call arrived as an ordinary command approval with no host, and only because the prompt told the model to ask; accepting it would run the whole command outside the sandbox, so it cannot be answered from a list of hosts.
- `on`: Codex `networkAccess: true`; Claude without a domain restriction.

Codex's `web_search` goes in the thread `config` of `thread/start`, `thread/resume` and `thread/fork`, as A02 set it, and `turn/start` takes no `config`. A change of `network` between turns is therefore applied by resuming the thread in a new process with the new `config`; such a change within a session was not tested.

**Windows.** Claude Code has no sandbox on native Windows, and with `failIfUnavailable` it would refuse to start. On Windows the bridge therefore does not ask for the sandbox: `read-only` stays `dontAsk`, `ask` stays `default`, and `project` becomes `acceptEdits` without automatic approval of commands. Every command that Claude does not class as read-only asks (`ask`, `project`) or is denied (`read-only`); read-only commands run unconfined. The panel says so. Under `read-only` a command that the user's own rules allow also runs unconfined. Codex documents its own Windows sandbox; A02 did not test Windows or Linux, so no Codex preset has been tried on either.

### 8. Approvals

The broker turns each runtime request into an `ApprovalRequest`. The workspace service hands it each `ask` that ADR 0003's `authorize` returns for an agent session, as kind `workspace`. Both kinds appear in the session's stream, and the person's reply to a `workspace` request goes back to the workspace service, never to an adapter.

**Lifetime, for both kinds.** A request never times out while its session lives: the bridge sets no limit of its own, and section 6 keeps the runtimes' MCP limits from imposing one. Every pending request becomes void when the person stops the turn that asked, when its session ends or when the service restarts: at that moment the bridge refuses it as below and resolves it with `source: "void"`, and workspace commands then report `expired` (ADR 0003). A turn that ends normally leaves a workspace request pending; the agent's tool call has by then returned the pending status. For Codex, a request that the bridge never answered before its turn ended is not void: it is resolved at `turn/completed` with `source: "runtime"` (below).

When a request becomes void because its turn was stopped, the adapter refuses it in the form the request accepts and then interrupts the turn; when its session ends, the adapter refuses it and then closes the runtime process. For Codex one rule covers every kind: the refusal is `cancel`, an empty grant, an elicitation `cancel` or empty answers, and after a stopped turn the adapter sends `turn/interrupt` only if the turn has not ended, and treats an "already ended" error from it as harmless. When a Codex session ends, the adapter refuses each pending request and closes the process as section 3 says, without `turn/interrupt`. For Claude, deny from the prompt tool, then an interrupt (section 10). After a service restart it sends nothing, since the runtime ended with the service (section 3) and the resumed turn shows as interrupted; a Claude process that outlives the service gets deny from Studio's MCP server, which can no longer reach the service, and is ended before the session resumes. A `workspace` request sends nothing to the runtime; the service expires the command. [Agent runtimes](../development/agent-runtimes.md#when-a-request-becomes-void) lists each reply. Codex 0.160.1 sends `serverRequest/resolved` after every answer as well as for a cleared request, so that notification does not make a request void: the bridge's refusal at the stop does. A request that the bridge never answered before its turn ended, in a failed turn for example, is resolved at `turn/completed` with `source: "runtime"`. A `serverRequest/resolved` for a request still pending in the middle of a turn also becomes `approval.resolved` with `source: "runtime"`; in every other case that notification is a `provider` event.

**Answers.** Options come from what each request accepts: allow, `deny`, and `deny-and-stop`, which is the deny reply followed by stopping the turn (for Codex, the stop of section 3, which for an elicitation is `cancel` and then `turn/interrupt`). For a Codex command or file change, `cancel` alone already ended the turn in A02, but the stop still runs, so that any other command of the turn is ended too; A02 never saw two commands run at once. Each option is mapped to the runtime's reply as [Agent runtimes](../development/agent-runtimes.md#how-the-options-map-to-replies) lists. A Codex `user-input` request has no deny: the person answers or stops the turn, and one with `isBlocking: false` is shown as optional, since the turn goes on without the answer. A `workspace` request offers what the workspace policy accepts (F04) and is answered through the workspace service.

The Codex adapter does not build its options from `availableDecisions`. For a command or file-change request the three answers are fixed: allow is `accept`, deny is `decline`, deny-and-stop is `cancel`. The field is kept in `raw` and not used, because 0.160.1 omits from it answers that Codex accepts (in A02, `decline` and `acceptForSession`), and the stable schema does not promise it: it is on the wire without the experimental opt-in but absent from that schema. The adapter's tested version range guards against a Codex that accepts fewer answers. Studio offers no execution-policy or network-policy amendment, which Codex keeps in a rules file in the user's Codex home, and no `always` for an MCP tool approval (an elicitation whose `persist` offers `session` and `always`): it answers `accept` without a persist choice and keeps session approvals in the bridge. Claude's prompt tool sees a tool name and input; the bridge files shell commands as `command`, built-in editing tools as `file-change` and everything else as `tool`. `--allowedTools "mcp__isd__*"` also covers `permission_prompt`. If A03 finds that the model can call it directly, the bridge answers only prompts that it can match to a pending `tool_use` block from the stream and denies the others.

**Session approvals.** The bridge keeps "allow for this session" answers itself, for both runtimes. It answers the runtime with a single allow (`accept` for Codex), records a `SessionApproval`, and answers later requests that it matches without asking. Each such answer is an `approval.resolved` event with `source: "session-approval"`, the request and the session approval it used, so the panel can show that an earlier answer covered it. Keeping these in the bridge, rather than using Codex's `acceptForSession`, puts every answer in the event log, gives both runtimes the same rules and lets the person withdraw one. F04 owns the matching rules; the first are the same command line in the same directory, the same file, the same tool and the same host. Session approvals are not ADR 0003's session grants (`workspace.view` and the MCP grants), which the workspace service keeps and checks; they never widen those.

### 9. Events

Every provider message becomes at least one `BridgeEvent` and is kept in `raw`. A message with no normalised meaning becomes a `provider` event, so nothing is dropped and the panel can render it with a provider-specific component. The mapping for each runtime is in [Agent runtimes](../development/agent-runtimes.md#events). Codex labels `item/plan/delta` and `item/tool/requestUserInput` EXPERIMENTAL in its schema, and the `app-server` subcommand itself experimental; the adapter maps them, and the panel must work without them. Codex's plan and reasoning events keep their mapping but are untested: none arrived in A02, at reasoning effort `low` in the default mode. The Codex adapter accepts item events that arrive after `turn/completed` and files them under that turn; in A02 a file change's `failed` came 0.4 ms after the `turn/completed` of its turn.

Studio records what an agent session does as the actor `agent` with the session ID (ADR 0003). A `file.changed` event is advisory: the file watcher records the revision with the actor `studio`, and the event only sets that revision's `observed_actor`, which the interface shows as probable, never as certain.

For Claude, the adapter passes `--replay-user-messages`, puts a `uuid` on each message it writes, and starts a turn when that message comes back. Claude may merge queued messages into one turn, which then carries several message IDs.

The core adds events of its own, with `raw` empty. Adapters also emit `notice` and `turn.ended`; for those kinds each row names the core's own variant:

| Event | When |
| --- | --- |
| `notice`, `code: "runtime-config"` | At session start: what of the user's runtime configuration applies (section 6). |
| `input.sent` | Each message, when it reaches the runtime: its `message_id`, the `turn_id`, and how it went (`new-turn`, `steer`, `queue`). |
| `input.held` | A message sent during a turn when the runtime's `mid_turn_input` is `none`. The core holds it and sends it when the turn ends, then emits `input.sent`. Until then the person may withdraw it (`input.withdrawn`). |
| `approval.resolved`, `source: "session-approval"` | The bridge answered a request from a session approval (section 8). Other sources are `person`, `policy` (reserved for a Codex allow-list; the core does not emit it in v2.0.0), `void` (section 8) and `runtime` (the runtime cleared the request). |
| `turn.ended`, `status: "interrupted"` | A stop closed the runtime's process, and its output ended before it reported the turn's end (section 3, and Claude Code's Windows fallback in section 10); or a service crash left a turn open in the event log, when the session is next opened (section 11). |
| `session.configured` | A change of model, effort or policy: `status: "pending"` when requested during a turn, then `status: "applied"` with the first `turn_id` it applies to. Changes always apply from the next turn. |

### 10. Claude Code transport

v2.0 drives Claude Code only as the user's installed, unmodified `claude -p` with stream-JSON input and output. One process takes several turns if A03 confirms it; otherwise there is one process per turn with `--resume`. The stdin message follows the TypeScript SDK's `SDKUserMessage`. The control protocol behind the SDK's `interrupt()` is now partly documented in the TypeScript SDK reference, so A03 tries the documented interrupt request first and SIGINT second. On Windows, if neither ends the turn cleanly, the bridge stops the process and continues with `--resume`. A model or mode change restarts the process with `--resume` between turns. On Windows the bridge runs `claude.exe` rather than the npm `claude.cmd` shim where both exist, since the shim runs under `cmd.exe`, which adds a process and its own Ctrl+C handling; A03 checks both.

`--bare` (`CLAUDE_CODE_SIMPLE`) "will become the default for `-p` in a future release", and no flag turns it off today. When it does, `-p` skips hooks, skills, discovered MCP servers and `CLAUDE.md`, whatever other flags say, though `--settings` and `--mcp-config` still apply (A03, with `CLAUDE_CODE_SIMPLE=1`), and `use_runtime_config` loses its meaning. A03 runs its tests a second time with `CLAUDE_CODE_SIMPLE=1` to see what breaks. Such a change calls for a new ADR that supersedes ADR 0001 (ADR 0001, Consequences), and section 10, being provisional, is settled with it.

The Claude Agent SDK is not part of v2.0: ADR 0001 refuses bundling it and v2.0 does not depend on it, which supersedes the SDK clause of plan 5.2. It remains a later option. It offers `canUseTool`, `interrupt()`, `setModel()` and `setPermissionMode()` on the same binary, and the adapter interface would not change. ADR 0001 decides whether it is used and with which credentials.

### 11. Persistence and recovery

Every agent session is a run in ADR 0003's sense, of kind `session`, whether or not it changes the project.

| The bridge stores | The runtime keeps |
| --- | --- |
| The session index: the table `agent_sessions` in the project's `.isd/studio.sqlite3` (ADR 0003). Studio and native IDs, run ID, provider, runtime version, title, times, state, model, and as applied: the policy, MCP servers, `use_runtime_config`, the session's grants (ADR 0003, `workspace.view` included) and its session approvals. No secrets. | The conversation and model context, compaction and memory. |
| The event log: `.isd/runs/<run id>/events.jsonl`, referenced by that run's `run.json`. Append-only: every event except deltas (`message.delta`, `reasoning.delta`, `command.output`, `tool.updated`), each with `raw`; user turns with their attachments, references pinned; approvals with the answer, its source and the time. This is the execution evidence of plan section 11. | Codex thread files, Claude transcripts and Claude's per-project MCP connection logs in the person's cache folder (A03), and their retention. |
| Nothing else: no credentials, tokens or copies of the runtime's home. | Sign-in and credentials (ADR 0001). |

Deltas go only to the live stream; the completed item holds the full content. The stored log therefore has gaps in `seq`, and the live stream does not.

Before writing, the store scrubs every event. It removes the session's secrets and account e-mails or other identifiers, and it replaces the project folder's absolute path with `<project>` and the home folder with `~`; Claude's `init` message carries both paths. Until F05 sets a size cap (open question 5), the store keeps payloads whole; then a payload over the cap is cut and marked truncated, and the runtime's own history keeps the full output.

**Tamper evidence.** An agent may be able to write `.isd/` (section 7). The service therefore keeps a running SHA-256 of each event log outside the project folder, in the data directory, and updates it with every append. When a log is opened or appended to and its hash differs, the run is marked as altered and the panel says so.

**Recovery.** After a restart Studio lists sessions from its index and continues one through the runtime's own resume, after ending any runtime, and any recorded Codex command group, left by the previous service (section 3). If the runtime no longer has the session (a deleted Codex thread, a Claude transcript past its retention), the session opens read-only from the event log. The bridge never rebuilds a runtime's context from its own log. Approvals pending at a crash are void, and the resumed turn shows as interrupted. A turn that a crash left open in the event log is closed as after a stop (section 3): when the session is next opened, the core emits `turn.ended` with `status: "interrupted"` for it. A held message that was never sent shows as not sent.

## Consequences

- New code: the package `isd_agent_bridge` (with its JSON Schema), `/agent/*` routes and the per-session SSE streams in the service, one relay command in the shell, a `permission_prompt` tool, session tokens and `--agent-session` in ISD's MCP server, and generated frontend types.
- CI gains a bridge test job on Linux, macOS and Windows. It replays recorded, scrubbed transcripts through both adapters against fake runtime executables, and covers pipes, process groups and interrupts on each system, which are the top risk. `ci.yml` runs pytest on Linux only today; macOS and Windows run only the service-secret tests and the packaging workflow.
- Installers gain no executable and no runtime; nothing from Codex or Claude Code is bundled. The bridge ships in the `isd-studio` wheel, whose `[tool.uv.build-backend] module-name` lists `isd_studio`, `isd_workspace_protocol` (ADR 0003) and `isd_agent_bridge`, so the sidecar and the notices gain no distribution. As a second barrier, F09 unpacks the service outside the system's temporary folders, for example with `runtime_tmpdir`, into a folder that no sandboxed command can write under any preset but `full`.
- Each adapter declares a tested version range. Codex types are regenerated from `generate-json-schema` when the range moves.
- Every open session costs a runtime process, for Codex as well as for Claude Code; A02 measured up to 170 MiB resident for an idle Codex one.
- A service restart ends running turns. Sessions survive through resume.
- Stopping a Codex turn while a command runs ends that session's app-server; the next message resumes the thread in a new one (section 3).
- The panel offers `allowlist` only for a runtime that supports it, which Codex does not in v2.0.0 (section 7).

**Risks**

- **Reads.** Codex 0.160.1 cannot confine reads (in A02 a command read the Studio data folder and the token directory), so until F03 decides, a Codex agent that runs commands can read the service record and call every route ([MCP](../development/mcp.md#what-the-grants-rest-on)); Claude has no sandbox on native Windows (section 7).
- **Session tokens and the Claude API key.** The token file limits accidental exposure only (section 3); through the environment, the Claude key reaches every command (open question 8).
- **The user's configuration** can approve what Studio would ask about; the notice shows this but does not prevent it (section 6).
- **Approximations.** Codex's `ask` preset, and Claude's sandbox, which covers shell commands only. Codex has no `allowlist` in v2.0.0 (section 7).
- **`.isd/` under Codex** stays writable until F03 decides; the bridge only detects a rewritten log (sections 7 and 11).
- **Moving protocols.** Codex labels its app-server experimental, and `--bare` will become the default for `-p` (sections 9 and 10).
- **Codex commands outlive a killed app-server.** The stop sequence was tested on macOS; the process record, the `SIGKILL` fallback and how an approved command's group is found are untested design, and Linux and Windows were not tested (section 3).
- **Process control on Windows** (pipes under uvicorn, interrupting a turn) is unproven (sections 3 and 10).

## Alternatives

- **TypeScript in a Node sidecar.** Best typed (generated Codex types, the richest Claude SDK) and matches section 12 literally, but adds a runtime to every installer and a third executable to sign, digest and test. Its main library advantage, the Claude Agent SDK, is what ADR 0001 refuses for v2.0.
- **Rust in the Tauri core.** The runner-up (section 1).
- **TypeScript in the webview, with the shell only spawning processes.** Sessions would end on every page reload, and the webview would gain process control, against section 8's rule that rendered content gets no privileged access.
- **The Agent Client Protocol (ACP)** with its community adapters. Both adapters build on what ADR 0001 refuses and add Node; an ACP provider can be added later (A09). [Agent runtimes](../development/agent-runtimes.md#protocols-and-sdks-not-used) has the detail.
- **The official Codex SDKs.** They drive `codex exec` or install their own Codex binary, not the user's app-server (plan 5.1).
- **One Codex app-server per project**, with the ISD server set per thread. It saves memory (in A02 four idle threads took 177 MiB resident in one process, 724 MiB in four), but a crash or a runaway command would affect every session of the project, whatever is fixed at launch would be shared, and stopping one session's command would mean finding that command's own group. Not pursued for v2.0 (section 3).
- **One lowest-common-denominator event schema without raw payloads**, or a bridge-owned conversation history. Both contradict sections 4 and 5.3.

## Open questions

1. Does the maintainer accept the Python home, and where does the package live? Accepted, as an import package in the `isd-studio` distribution (section 1).
2. Is the partial "Studio configuration only" enough for Codex, or should Studio own a `CODEX_HOME`? Enough for v2.0, from A02 (section 6).
3. Is `project` the default preset (plan sections 6 and 11), and is `full` offered? Yes to both (section 7).
4. Is one Codex app-server per project worth having later? Not for v2.0, from A02 (section 3 and Alternatives).
5. How long are raw payloads kept, and at what size cap? Open, for F05. Nothing in the bridge or the panel reads `raw` to decide behaviour (the panel only displays it, for example in `provider` events), so any cap F05 sets is safe; until then the store keeps payloads whole (section 11).
6. Does Studio use any Codex experimental API? None in v2.0.0: nothing A02 tested needed one, F03 decides about permission profiles, and `network_proxy` is experimental, so Codex has no `allowlist` (section 7).
7. Do the runtimes accept dots in MCP tool names (ADR 0003, section 9)? Settled: v2.0 uses `_` in every MCP tool name, whatever A03 finds. Both runtimes list tools spelled with `_` (A02; A03, signed out), and a call from Claude Code waits for A03's signed-in half. Codex also accepted dots in A02; Claude Code shows the model `_` in place of a dot (A03).
8. How is the Claude API key kept from the commands the agent runs, which inherit `claude`'s environment? Claude Code documents three ways. `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1` strips credentials from the environment of commands, hooks and stdio MCP servers, but it turns off the sandbox's automatic approval, so the `project` preset would ask before each command. An `apiKeyHelper` command in `--settings` that reads the key from the keychain keeps it out of the environment. A `sandbox.credentials.envVars` entry `{"name": "ANTHROPIC_API_KEY", "mode": "deny"}` in `--settings` removes the key from each sandboxed command's environment and keeps automatic approval, but covers sandboxed commands only: not hooks, stdio MCP servers or native Windows. ADR 0001 allows both routes, the environment and an `apiKeyHelper`. Open: F02 decides, with A03's signed-in half; it does not block Codex.

### What A02 and A03 must prove

A02 and A03 test this decision against the checklist in [Agent runtimes](../development/agent-runtimes.md#what-a02-and-a03-must-prove). If either fails a row, a later ADR changes this one; section 1 names the main triggers. A02's findings for Codex are in [Codex through `codex app-server`](../agent/codex-prototype.md#where-the-documents-differ-from-what-was-observed), and this ADR follows them except in sections 3 and 8, which depart from the page's proposals in two places: the Codex adapter does not read `availableDecisions`, because 0.160.1 leaves out answers it accepts and the stable schema does not promise the field, and a pending command request at a stop is refused with `cancel` before anything else rather than met with `turn/interrupt` alone, so that one rule covers every kind of request. What is still unproven for Codex is listed in [Agent runtimes](../development/agent-runtimes.md#still-unproven-for-codex-after-a02), each item with the issue that takes it up: A04 most of them; F03 the presets on Linux and Windows and `network_proxy`; F04 a workspace approval; A06 sign-in; A07 a change of model; A08 plan events and `call()`; D06 and F02 a server's secret; F09 the Finder launch and the frozen service on Linux; B04 the delay to the panel. A04 takes up first the three items marked there, which bear on sections 1 and 3. For Claude Code, A03's signed-in half takes up the provisional parts, and ADR 0004 records the result, including three points raised in review: whether the core removes from `claude`'s environment the variables that outrank the credential it supplies (`ANTHROPIC_AUTH_TOKEN` and the cloud-provider switches), so that the `init.apiKeySource` check confirms the credential rather than gates it; and whether `--permission-mode` is checked against `initialize.current_permission_mode`, which comes before the first message, rather than `init.permissionMode`; and whether Claude Code's sandbox lets commands write the system's temporary folders, which hold the worker scripts the service runs (section 7).
