# ADR 0006: Credentials, permissions and session tokens

- **Status:** Proposed
- **Date:** 2026-12-12
- **Issue:** F02 (#140)
- **Supersedes:** two sentences, and nothing else of either record.
  - [ADR 0003](0003-workspace-protocol.md), section 5, on where the `workspace.view` grant is kept: "It is kept with the session in `agent_sessions` and checked on every call, and a withdrawal takes effect at once on streams already open, which get a new `state` event without those fields." The grant is kept in the data directory; section 5 below restates the rest of the sentence.
  - [ADR 0002](0002-agent-adapter-interface.md), section 3, on the child's environment: "The environment of a runtime process is the service's own, with Studio's internal variables removed and, for Claude, the credential variables F02 supplies added when the key goes through the environment (section 4)." Section 3 below restates it.
- **Related:** [ADR 0001](0001-agent-runtime-authentication.md), condition 4 and the consequence "F02 stays small" (this record is the "F02 decides"); ADR 0002, sections 4, 7, 8 and 11 and open question 8 (answered by section 3 below); ADR 0003, sections 3 and 8 and open question 2 (answered by section 7 below). Section 4 extends ADR 0003, section 8, from writes to every class of operation, and uses the room that section 3 gives F02 to change the default for `local`.
- **Provisional:** section 3, how the Claude key reaches `claude` (the helper), until A03's signed-in half shows that `claude -p` runs an `apiKeyHelper` named in `--settings`. Work does not start from it, and a later record settles it.
- **Evidence:** [Credentials, permissions and session tokens](../development/credentials-and-permissions.md) is the design this record decides on, with its tables and sources. Two readers who had no part in it checked it on 2026-12-12 against ADR 0001 to 0003, version 1's code at `main` and the published sources, and ran two tests; their findings are settled in sections 3 to 10.

## Context

F02 must decide what Studio holds of the person's credentials and where, how a decision about an action is made the same way on every path, and what a session token is. The ADRs leave these open: how the Claude key reaches `claude` (ADR 0001, condition 4; ADR 0002, open question 8), the token lifetime (ADR 0003, open question 2), the default for `local`, and the policy itself.

On `main` there is one credential, the per-launch service secret. Every route but `GET /health` refuses a request without it, and every holder of it is `local`. The project registry exists. The bridge defines `SessionTokens` and `Authorize` in its host object and nothing implements them. The credential and the policy would be two parts of the service that every later piece of v2.0 calls, so this record is accepted before any code of them lands.

## Decision

### 1. What Studio holds

| Item | Held in v2.0 |
| --- | --- |
| The person's own Anthropic API key | **At most one, optional, in the operating system's store.** The person types it in Settings → Agents; the desktop sends it, with the desktop secret. One key for the person, not for a project. Only the person removes it, in Settings, and F02 then deletes the item (the Claude adapter's `sign_out()` changes nothing in Claude Code; ADR 0002, section 4); uninstalling Studio or closing a project does not. |
| A cloud provider's credentials for Claude | **No stored secret.** Provider, region, project or resource and profile name are an ordinary setting, passed in `claude`'s environment. A Bedrock or Foundry API key comes from the person's own environment only, and the user guide says so. A Claude session runs on one of three, never two: the person's own sign-in (Studio holds nothing), the stored key, or a chosen provider (Studio passes the provider's non-secret settings and no helper). |
| ChatGPT sign-in tokens | Nothing, unless the gate of ADR 0001, condition 4, closes; F02 then owes a `siwc` item before v2.0.0, and the store's interface leaves room for it. |
| An OpenAI API key | Nothing: it is passed once through `account/login/start`, and Codex keeps it. |
| Claude.ai sign-in, subscription or `setup-token` tokens; the runtimes' own credential stores | Never read, copied, proxied or held (ADR 0001). |
| Secrets of user-authorised MCP servers | None in F02's work. ADR 0002 gives F02 the values (`SessionSecrets.server_secrets`); D06 brings the item kind and its page, with the one ADR line that extends ADR 0001's list of what Studio stores. |
| The service secret, the desktop secret, session tokens | Secrets Studio makes. Sections 7 and 11 say how each is kept. |

**The files that may hold a secret, complete:** (a) the service record, `run/service-<port>.json`; (b) a session's token file under `run/sessions/`; (c) Claude's owner-only MCP configuration file, when a user-authorised server has secrets (ADR 0002, section 6; none in F02's work). "Credentials never appear in files" is read as: no secret in any file but these three, and a stored credential in none. The leak tests assert exactly this list.

Studio never logs a credential, sends one anywhere but to the process that needs it, returns any part of one over HTTP ("last four characters" included), or shows one in the window. The answer about the stored key says that one is stored, since when, and whether a turn has succeeded with it, so that the panel can show it as "saved", not as "working" (ADR 0001, condition 2). It says nothing derived from the value. Uninstalling Studio leaves the item in the store; the user guide says so, and where to find it in Keychain Access, Credential Manager and the Linux keyring tool.

### 2. The credential store

The store is one small interface, `isd_studio/credentials/`: `status()`, `get(item)`, `put(item, value)`, `delete(item)` (absent is not an error) and `present()` (names only). An item name is a closed set: `anthropic-api-key`, and `siwc` reserved. Values are `SecretStr` from end to end. There are three implementations: `MemoryStore` for tests, which no environment variable can select; `NoStore`, which reports `unavailable` and keeps `main` working before the platform stores land; and the platform store.

**States.** A person can tell these apart, so these are the states and no more:

| State | When |
| --- | --- |
| `ready` | The store answers. |
| `locked` | A dialog is up and the time ran out. Only where the system gives a signal. |
| `not-allowed` | The system did not let Studio use the item: a cancelled unlock, a declined access request, an access denied. On macOS a cancelled unlock and a declined request are the same code, so they are one state. |
| `unavailable` | There is no store on this computer or in this session, or the logon session is gone (Windows `ERROR_NO_SUCH_LOGON_SESSION`). |
| `failed(code)` | Anything else, with a short code from a closed list. |

The store reports a state, never an exception text, and every status code the system returns is mapped through one closed table, tested with faked codes. The interface's wording is the Settings page's.

**Calls.** Each call runs in a worker thread with a time limit, because a locked store may show the system's own dialog and wait for the person, and the service's event loop never waits with it. Only one call is in flight for a store at a time: a second caller waits for it, so that there is never a second dialog. A result that arrives after the limit is dropped and never logged. A dialog, if the store shows one, comes from a call that the service makes before `claude` starts, never from the helper. On macOS an item is replaced in place, never deleted and added again.

**No file fallback, ever.** No code path writes an item value anywhere but the store, and no setting or environment variable selects a store that keeps it in a file. With no store, Studio holds nothing and says so; the person's own environment still reaches `claude`, as in a terminal. One environment variable, `ISD_STUDIO_CREDENTIAL_STORE=none`, selects a weaker store only (`NoStore`); a developer sets it for any manual run of the service, and the development guide says so.

**The platform stores** are SecretStorage on Linux and Studio's own `ctypes` bindings on macOS (`SecItemCopyMatching`, `SecItemAdd`, `SecItemUpdate`, `SecItemDelete`, the item under the service name `ISD Studio`) and on Windows (`CredReadW`, `CredWriteW`, `CredDeleteW`, with `CRED_PERSIST_LOCAL_MACHINE` set explicitly). That is two new packages, on Linux only (SecretStorage, BSD-3-Clause, and `jeepney`, MIT; `cryptography` is already locked), and about 240 lines of our own. A file adapted from `keyring`'s MIT bindings keeps its notice. The macOS binding uses no private call. If it needs one, or grows well past the estimate, the pull request says so before it writes it. Nothing is added to `pyproject.toml` or the lock before the pull request that holds the platform stores.

### 3. How the Claude key reaches `claude` (provisional)

**Provisional until A03's signed-in half.** That half shows whether `claude -p` runs an `apiKeyHelper` named in `--settings`, which `apiKeySource` it then reports, and whether a sandboxed command can run the helper. If it fails, only this section changes, in a later record; the environment route stays in the adapter as a code path for that case, never as a setting a person chooses.

- **The route is the helper.** Studio names a helper command in the `--settings` JSON: a subcommand of the frozen service that prints the key. The real reason is that the key stays out of the environment of every command the agent runs, every hook and every stdio MCP server, the person's own and third-party ones included, and out of any transcript in which an agent prints its environment. It does not stop a process of the same user from running the helper or reading the item: that is F03's isolation problem, as for the service secret. On Windows the command string runs through `cmd`, so an installed path with spaces is quoted.
- **The helper never shows a dialog and never waits.** It queries the store with the system's authentication interface set to fail, ends within a time well under ten seconds, and on any failure prints nothing to standard output, at most a fixed code to standard error, and exits non-zero. With no stored item, Studio passes no helper at all: an inherited key then works as in a terminal, and a failing helper cannot hide it.
- **A removed or replaced key takes effect at the next turn boundary.** Claude Code caches the helper's output for five minutes and reruns it only after that, after a 401 or 403, or when a cached JWT expires. Studio sets `CLAUDE_CODE_API_KEY_HELPER_TTL_MS` in `claude`'s environment (it is not a secret), and when the key is removed or replaced it ends each Claude session's process at the next turn boundary, so that the next turn starts with the new state.
- **A stored key and an inherited credential.** Claude Code's order, highest first, is the cloud-provider switches, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_API_KEY` (in `-p` always, when present), the helper's output, `CLAUDE_CODE_OAUTH_TOKEN`. A Claude session runs on one of three, never two: the person's own sign-in, the stored key, or a chosen provider; the helper is passed only for the stored key. When a session uses the stored key, Studio takes `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN` and the `CLAUDE_CODE_USE_*` switches out of the child's environment, and the `runtime-config` notice says so. A credential in the person's own settings files is not touched (ADR 0001, condition 4: Studio "does not change the user's Claude Code configuration"); the adapter reports it through `initialize.account` and `apiKeySource`. A helper in managed settings replaces Studio's, because Claude Code reads that setting from the highest-priority source only; Studio reports it and does not work around it (ADR 0001, condition 2).
- **The environment of a runtime process** is the service's own, with Studio's internal variables removed and, for Claude, the variables above removed when a stored key is in use. Neither the session token nor a user-authorised server's secret is put in it. On the fallback route only, the key is added.

### 4. The policy

**One function.** `decide(input, snapshot) -> allow | deny(reason) | ask(request)`, pure: no I/O, no clock, no global. It lives in `isd_studio`, because it reads the data directory and the registry. ADR 0003's `authorize` is a thin shell around it, which the service hands the bridge (`BridgeHost.authorize`). `allow(limits)` stays F04's. The function is called for every class of operation, reads included: for a read it answers whether the actor may read in this project at all. What a reader then sees is the visibility function's, below.

**Before the function.** Authentication takes the actor from the credential in one dependency, never from a request body: the desktop secret is `person`, the service secret `local`, a session token `agent` with its session ID. `studio` is the service's own work (finished jobs, the watcher, the migration) and is never derived from a request. A request without a valid credential is 401 before `decide`, except `GET /health`, which stays outside the policy. A service secret is never accepted in place of a token, nor a token in place of the secret: a request carries one credential.

**The function's inputs.** The actor. The project, as the registry's UUID; a project is known when the registry or version 1's data knows it. The operation, and its class (`read`, `view`, `write`, `consequential`) from a table, never from the caller; an operation not in the table is denied, and every route of the service has a row. Each target with its current version and the actor who made that version (section 10). The facts that make an operation consequential, computed by the operation's own function. `can_wait`: false for a v1 route, an external session and a headless service, an input that only turns `ask` into 403 `denied` at the dispatcher and never changes `allow` or `deny`. For an `agent`, the session's record from the snapshot: preset, grants, origin, open or closed. The snapshot is immutable and versioned.

**The rules, in order; the first that matches decides** (the labels are those of the design page, which the tests will cite; its R1, a token for another project, is settled at authentication, below).

- **R0.** The actor kind or the operation is not in the tables: `deny`. A project is unknown only when neither the registry nor version 1's data knows it.
- **R2.** A person-only operation (approval decisions, setting and grant changes, the credential routes, creating or revoking an external session, `workspace.follow`, `.dismiss`, `.freeze`) and the actor is not `person`: `deny(person_only)`.
- **R3, R4.** `studio` and `person`: `allow`.
- **R5.** `local`: an operation of version 1's set, or of class `read`, `view` or `write`: `allow`. A consequential operation that version 1 did not have (removal, export, replacing another actor's version, changing a person's label): `ask`, which is a refusal where no one can answer (below).
- **R6.** `agent`, session closed or not found: `deny(session_closed)`. `projects.*` are not available to an agent in 2.0: `deny`.
- **R7.** `agent`, preset `read-only`, class `write` or `consequential`: `deny(session_read_only)`. `artifacts.record_evidence` and the view operations are never denied for the preset. A grant is then not in force, and Permissions shows it so.
- **R7a.** `agent`, preset `ask`, a write that is not consequential, other than `artifacts.record_evidence` and the view operations: `ask`. A consequential operation falls to R10 and R11, so a grant still pre-approves it.
- **R8.** `agent`, class `read` or `view`: `allow`.
- **R9.** `agent`, a write that is not consequential: `allow`.
- **R10, R11.** `agent`, consequential: `allow` if a grant covers the operation and its scope (R10), otherwise `ask` (R11).
- **R12.** Anything else: `deny`.

R7 and R7a read the preset in effect for the session's current turn, which the bridge reports, not the one chosen for the next.

A consequential operation is one that ADR 0003's table says so, and `jobs.cancel` when the job is another actor's. An agent that replaces its own earlier version does not make one. A target whose version was made by `unknown` (the watcher) or by another actor counts as another actor's; a version that the migration wrote as `studio` counts as the person's own for `person` and `local`, so a person's scripts are not asked about their own version 1 work. A job's own outputs are registered as `studio`, so a job that an agent submitted can replace another actor's version with no check of its own: the submit was decided, and that is accepted.

**Where `ask` cannot be answered.** A v1 route, an external session and a headless service have no one to answer, and `ask` is 403 `denied` (ADR 0003, section 3). The cost is on v2 commands that scripts send later: `artifacts.remove`, `artifacts.export`, replacing another actor's version and changing a person's label cannot be scripted against `isd-studio serve`. Nothing is offered to a person running headless in 2.0; a person-only setting may come once a headless service has a way to authenticate a person. The CLI and SDK on `main` send only version 1's routes, all in its set, so no existing script changes.

**One way in.** The native API, the SDK, the CLI, the v1 MCP server and the v2 MCP server are all clients of the same service, so the choke point is the service: authentication in one dependency, then one `execute(command, actor, entry)` that calls `decide` before anything is applied. The bridge sends every workspace command through `execute`, so that there is one way in. Two structural tests keep it so: every route has a row in the operation table, and every version 1 route answers as on `main` under `local`, its status code included.

**Version 1.** The rules do not refuse version 1's own calls. A route that names a project that neither the registry nor version 1's data knows answers with its own 404 and version 1's text (the v1 MCP server's start depends on it). Operations with no project (the project list and creation, the job queue (`/jobs`, `/jobs/{id}`, cancel, and `POST /jobs`, whose `project_id` is optional), `/operations`, `/status`, `/devices`, the models, the atlas, `/predictions`, and the benchmark splits and metrics) are a declared kind, allowed for `person`, `local` and `studio` as in version 1 and never reachable with a token.

Version 1's MCP grants keep version 1's behaviour exactly. A server without a token is `local` with its own `--allow` filter, unchanged. For an agent session that comes from version 1's flags: it reads the jobs of its own project whose operation is one of the three MCP operations (`models.predict`, `atlas.inspect`, `models.train_probe`) and no others, and a missing job, another project's job and another operation's job get the same answer; `predict`, `interpret` and `train` are `jobs.submit` grants for those operations; the export grant's scope is version 1's: one new JSON file of a succeeded job's result, directly in the chosen folder, no overwrite, no link, no device name. An ungranted call asks where version 1 had no such tool, which is the one deliberate difference and only for agent sessions inside Studio. "Same decision" across paths means the same output of `decide`: an `ask` that meets an entry that cannot wait ends differently by design, and the equivalence test lists those entries.

**The visibility function.** ADR 0003, section 5, makes what a session sees depend on the project's state: the tabs it opened itself, never a tab that another actor opened and the person has not visited, a frozen selection only for the person until it is sent, a held message counted as sent when the bridge passes it on, and the `workspace.view` grant, which removes fields from the state rather than denying the read. That is a second, named function. The event stream, the long-poll route and every read tool call it, so that it is not code spread over the routes, and a test shows that the stream's `state` event and `state_after` give one session the same fields. A read never opens a project to decide it, never computes targets, and costs one registry read.

### 5. Where settings and grants live

**In the data directory, never in the project folder and never in `.isd/`**, which an agent can write under Codex. This is ADR 0002, section 7's rule for the `full` opt-in, extended to every setting the policy reads: the preset that new sessions start with (tighter than `project` or unset), whether `full` is allowed, and each session's preset, grants and origin, with the `workspace.view` grant among them. The file is keyed by the project's UUID, owner-only, written atomically, and keeps fields it does not know. Only the settings routes write it, and they are person-only. The table `agent_sessions` keeps a copy "as applied", as ADR 0002, section 11, lists, for display and history, and it is never read as permission. There is no per-project policy for `local` in 2.0.

The grant is checked on every call, and a withdrawal takes effect at once on streams already open, which get a new `state` event without those fields: this is what ADR 0003's sentence said, and it is unchanged.

| What happens to the project | The settings |
| --- | --- |
| The folder is copied | The copy is a new project: it starts with the defaults (`project`, view on, no `full`, no grants). Sessions copied in `agent_sessions` have no grants here. The copy can be looser than the original, and the interface says so where it announces the copy. |
| The folder is moved, or `.isd/` restored | Same UUID: the settings are kept. |
| Another installation opens it | That data directory has none: the defaults. The user guide says that permissions stay with the installation. |
| It is forgotten and opened again | The presets are kept and the grants are removed. |
| A session without grants in this data directory is resumed | It resumes with the project's defaults (view on, no MCP grants), and the panel says so. |

### 6. Two services on one data directory

`isd-studio serve` can run beside the desktop on one data directory (ADR 0003, section 2). Three rules settle it:

1. **Settings are checked for freshness on every decision**, by a version number or modification time compared before `decide`, so a change made in one service applies in the other at its next request.
2. **A command is decided once, by the service that applies it.** The forwarding hop of ADR 0003, section 2, authenticates the caller, passes the actor kind and session, and does not decide; the owner trusts a forwarder only with the credential that C04 defines. A write with a session token is never forwarded (ADR 0003, section 2), so an owner never has to check a token it did not mint.
3. **A forget is announced through the registry**, which records it already, and every service revokes that project's tokens when it next sees it. Open and closed are a service's own state, not the project's, and nothing announces a close. A token dies on a forget, on its own service's close of the project and on that service's stop, and not on another service's close. A test runs two services on one data directory.

An external session is served by one service at a time: the one that last started writes its launch into the session's record and a new token (section 7), and a service that finds another launch there treats that session's tokens as dead.

### 7. Session tokens

**Format.** `ist1.<id>.<secret>`: `id` is 8 random bytes in hex, not secret, safe to log; `secret` is 32 random bytes in hex from the system's source. The service keeps `sha256(secret)`, the id, the session ID, the project's UUID, the origin and the times. It is not a signed token: a token stands for the session's current grants, so every call consults the service's state, revocation is deleting a row and there is nothing for an agent to decode.

**What it names and where it is accepted.** The project and the session, never the grants, which are read from the snapshot on every call. A token is accepted only on the routes of its own project's commands and reads, not on the version 1 routes, `/status`, the settings routes or the credential routes. A token on another project's route is 401 at authentication, the same 401 as an unknown token. A reference inside a command that names another project (an attachment, a source, a selection) is answered as a missing resource, whatever the route. Job reads are project-scoped in version 2: a token never reaches `GET /jobs/{id}`. A version 1 integer in a route is resolved through the registry without opening the project, compared with the token's project, and only then opened, so that a refused token cannot make a version 1 project migrate. The MCP server's check of `--project-id` and `--agent-session` (ADR 0003, section 3) is made against a token-authenticated "who am I" route that returns the session and the project's UUID and integer.

**Lifetimes (ADR 0003, open question 2).** An internal session's token lives 15 minutes and the bridge renews it every 5 while the runtime's process lives. If renewals fail until the token lapses, the session's tool calls get 401; the session goes on with its runtime's own tools, the panel's notice says that Studio's tools are unavailable in it (the panel's owner words it), and the next message resumes the session with a new token (ADR 0002, section 3). **A token never outlives the service that minted it.** What persists is the external session and its grants, in the data directory: 24 hours idle and 30 days absolute are the session's limits, not a token's. When a service starts it writes a new token for each external session that still stands, at that session's stable path, and replaces the file atomically, so a host's configuration stays valid and a token captured while Studio was down is dead. The token file holds the service's address beside the token (a v2-mode holder never reads the service record, and the desktop's port changes at each launch), and a holder reads the file again when its token is refused or the connection fails.

**A holder proves the service before it sends its token.** On the connection that will carry the request, it sends `GET /health` with the challenge header of ADR 0003's service proof and its token's id. The service answers with `HMAC-SHA256(sha256(secret), b"isd-studio token proof v1\x00" + challenge)` in hexadecimal, which it computes from the hash it keeps. The holder refuses anything else, never reopens the connection, and reads at most 4 KiB, as a client of the service secret does today. A program that takes the port after a crash cannot answer for a live token, and a dead token it has read is worth nothing at the next start.

**How a token ends.** The session ends (the bridge's `revoke`), it is not renewed in time, the person revokes it, the project is forgotten, or closed by the service that minted the token, or the session removed, or the service stops or restarts: its files are removed at the next start, then new ones written for the external sessions that stand. Removing a grant leaves the token valid with fewer grants.

**What a stolen token gives.** The `agent` actor of one session: its current grants in its project until it ends. It cannot mint a token, change a grant or act as `person` or `local`. Only a token file's path reaches a process's environment, never the token. Under Codex, whose reads are not confined, an agent can read every token file and the service record; the record gives `local`, which is more than a token, so tokens add nothing before F03.

### 8. What "applies from the next request" means

| In flight | What happens |
| --- | --- |
| A request that has not reached `decide` | It uses the snapshot that is current when it does, after the freshness check (section 6). A change that has returned to the person is already in it. |
| A command decided `allow` and being applied | It runs to completion. A tightening interrupts nothing. |
| A command waiting on `ask` | It is decided again at the answer: `deny` rejects the command, anything else applies it with the person's answer. |
| A job already submitted | It is not cancelled. |
| An open stream | The grant is checked at each delivery. |
| A runtime's preset (sandbox, approval policy) | From the next turn (ADR 0002, section 7). Studio's own tools follow the preset in effect for the current turn (R7, R7a). |
| A session approval already given | A tightening of the preset, or the person turning off `full`, suspends the session's session approvals from the next turn, and Permissions lists them with Revoke. |
| A session token | It stands for the current grants. |
| The Claude key | Section 3: each Claude session's process ends at the next turn boundary. |

### 9. What must not leak

Every later pull request is tested against this list, with one canary harness that plants known random values and looks for them, and for their JSON-escaped, URL-encoded, base64, hex and SHA-256 forms. It says plainly what it cannot see, such as a value split across chunks.

- **Logs.** The service installs its own stderr handler with a redacting filter on the handler, since a filter on a logger does not see records of its children. No secret in a URL.
- **Exception text.** A handler for `RequestValidationError` returns a fixed shape with no `input`; secret-carrying models hide their input in errors; no `capture_locals`. Typer 0.29.3 does not print local variables by default, and the option is pinned off all the same, with a positive control in the test. A credential route never puts exception text in `detail`. The 422 echo on `main` reaches only the authenticated caller that sent the value; the SDK, the CLI and the MCP server print a whole `detail`, so the change to the 422 body changes their messages, and the change log of the pull request that makes it names it.
- **Events, records and the index.** The core removes every `SessionSecrets` value, and the service and desktop secrets, from what it writes (ADR 0002, section 4). Codex's `account/login/start` message with an `apiKey` is a surface of its own: no transport log, recording or fixture holds it.
- **Process list and environment.** A token or the desktop secret is never an argument or an environment variable. The key is in no child's environment on the helper route, and in `claude`'s on the fallback only.
- **Core dumps and crash reports.** The service sets the core-file limit to 0 and, on Linux, makes itself non-dumpable. Studio has no crash reporter and adds none. A system's own crash reports on macOS and Windows cannot be proven on a runner; the swap and hibernation files are not covered.
- **`repr` and serialisation.** A field named like a secret is `SecretStr`, and a test walks every model.
- **HTTP.** The credential routes answer as section 1 says; no `Set-Cookie`.
- **The window and the shell.** The key field is write-only. The typed key travels from the webview to the Rust shell and on to the service; the shell logs nothing of it, returns a fixed message and has no error string that quotes it.
- **Files.** The list of section 1, and no other.

**No test touches a real store on a developer's machine.** Tests of the platform stores live in a folder that the default test run does not collect, run only where `ISD_OS_KEYCHAIN_RUN` equals `GITHUB_RUN_ID` and the job's marker file exists under `RUNNER_TEMP`, and refuse unless, on macOS, the default keychain is one under `RUNNER_TEMP`, and on Linux the session bus is the one the job started. The ordinary suite fails if the platform binding module was imported. The digest of the home folder that the whole-suite run takes records names, sizes and modification times and never opens a file. The check for a keychain's one file takes its size and modification time and never opens it.

### 10. What the project store must say

Every consequential decision needs "the actor of that version". C02 provides, for each resource, who made its current version (actor, session, revision), not capped: the revision log keeps at most 100 references, and a revision of more than that, the migration for one, would leave most resources with no actor. The registry already records a forget (section 6, rule 3) and resolves a version 1 integer without opening the project (section 7); F02 consumes both. The shape of the actor that F02 consumes is its own; the store's author is told before the route layer's tables merge.

### 11. The desktop secret

F02 does both halves: the service's Python half, a second line on standard input after the first, optional and absent for a headless service, never a file, argument or environment variable; and the shell's Rust half in `main.rs`, where the shell uses it for its own requests. The shell's third piece also edits `main.rs`; whichever of the two comes second moves onto the other. A missing second line means a headless service, and the shell never logs or returns the secret.

### 12. Order

This record is Accepted before the first code pull request: it is reviewed, and a second pull request changes its status line, adds the Provisional line for section 3 and updates the two older records' status lines. The keychain job on three systems proves the platform half; it is not a condition for acceptance. Then: the leak harness and redaction (it changes `runtime.py` and `cli/app.py`; a search shows that nothing in the repository reads a 422 body's `input` by name, and the change log names the change and its effect on printed messages, section 9); the policy; actors and tokens; settings on disk and their routes; the credential store; the desktop secret; the platform stores, with their keychain job as a separate last commit; the wiring to the command endpoint, which needs the store's command layer and section 10. The design page gives each piece's contents and tests.

## Consequences

- Studio holds at most one thing the person gives it. Everything else it keeps is its own, in memory or in the three files of section 1.
- The first code lands behind a record, not before it. Every pull request but the platform stores' needs no dependency; those need the two packages on Linux and a workflow job that the maintainer pushes.
- Headless service: a person's scripts cannot run the consequential v2 operations that version 1 lacked (section 4). The cost is deliberate.
- A project's permissions stay with the installation, and a copy starts loose. The interface and the user guide say so.
- A person who stored a key sees it take effect at the next turn, not the next request, and Claude sessions restart at that boundary.
- The key route may change. Only section 3 does, and the environment route stays in the code for it.
- A token's lifetime is its service's. A host whose MCP server never reads its token file again stops working at the next Studio start until it restarts; Studio's own server reads it again.
- The `docs/adr/README.md` sentences on how a record supersedes part of another, and that 0004 is reserved, are another pull request's.

## Alternatives

The page has the reasons in full.

**`keyring` through three backend classes.** It reads `KEYRING_PROPERTY_*` from the environment, roams on Windows by default, ignores the macOS keychain it is given, and adds eleven packages.

**Our own D-Bus code on Linux.** The riskiest third of our code, with the secret unencrypted on the bus; SecretStorage does it for one package.

**No stored key.** It contradicts ADR 0001's allowance for anyone who does not live in a shell; it is the fallback if the platform stores wait.

**The environment as the key's route.** Every command, hook and stdio MCP server inherits it. Kept as a code path only.

**A file when there is no store.** The criterion forbids it.

**A signed, self-describing token.** Each call consults the service anyway, so it adds only a key to keep and a payload for an agent to read.

**Tokens that persist across a restart, with a hash and no secret in a file.** A token captured while Studio is down would be live at the next start. This is the reader's option that lost.

**`allow` for `local`'s new consequential operations.** An agent under Codex can read the service record (ADR 0002, section 7) and remove or export unseen; `ask` puts it before the person.

**A per-project `local` policy.** It has no route, page or decision in 2.0.

**A choice of route that a person sees.** Over-built: the person chooses a key, not a mechanism.

**Stored cloud secrets.** A far larger blast radius than one Anthropic key, and most cloud set-ups keep their secret in the person's own files.

## Open questions

1. Section 3, the key route. A03's signed-in half answers whether `claude -p` runs a helper named in `--settings`, which `apiKeySource` it then reports, and whether a sandboxed command can run it. It needs a real Claude and the maintainer's key.
2. Whether the signed release service reads its own item on macOS without a prompt, and whether a changed signature causes one. It needs a signed build: a release-candidate check (F09, F11).
3. Which KWallet versions serve the Secret Service API. A Linux runner without `gnome-keyring` shows `unavailable`; the others are not tested.
4. The `siwc` item, if OpenAI's answer closes the Codex gate (ADR 0001, condition 4).
5. What Studio does for a person running headless who wants the consequential operations (section 4). Nothing in 2.0.
