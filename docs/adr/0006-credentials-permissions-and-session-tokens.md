# ADR 0006: Credentials, permissions and session tokens

- **Status:** Proposed
- **Date:** 2026-12-12
- **Issue:** F02 (#140)
- **Supersedes:** seven texts of two accepted records, one item each and in the form of `docs/adr/README.md`. Each item says what takes the text's place; what still holds of a text is restated there, and everything not quoted stands.
  - [ADR 0003](0003-workspace-protocol.md), section 5, where the `workspace.view` grant is kept: "It is kept with the session in `agent_sessions` and checked on every call, and a withdrawal takes effect at once on streams already open, which get a new `state` event without those fields." Section 5 below keeps the grant in the data directory. The check on every call still holds; when a withdrawal reaches an open stream is in sections 5 and 8.
  - [ADR 0002](0002-agent-adapter-interface.md), section 3, the child's environment: "**The environment** of a runtime process is the service's own, with Studio's internal variables removed and, for Claude, the credential variables F02 supplies added when the key goes through the environment (section 4)." Section 3 below restates it for each of the three ways a Claude session runs. The rest of that paragraph (the library path restored on Linux; neither the token nor a server's secret in the environment) stands.
  - [ADR 0002](0002-agent-adapter-interface.md), section 4, the Claude credential: "The agent panel's supported path is the user's own API key or cloud-provider credentials, which F02 keeps in the OS keychain and the core supplies to the `claude` process it starts (`SessionSecrets.credentials`), through the environment or through an `apiKeyHelper` named in `--settings`, as ADR 0001 allows; F02 decides which." Section 1 below replaces it: F02 keeps at most one key, the person's own Anthropic API key, and no cloud secret; section 3 says how the key reaches `claude`. The rest of that bullet (the subscription gate, the `apiKeySource` check, `sign_out()`) stands.
  - [ADR 0002](0002-agent-adapter-interface.md), section 2, the comment on `SessionSecrets.credentials`:
    ```text
        # F02, Claude adapter only: the API key or cloud-provider variables, for the
        # environment or an apiKeyHelper named in --settings (section 4)
    ```
    Section 3 below: `credentials` carries the stored key on the environment route only and is empty otherwise; the choice among the three ways and the provider's non-secret settings travel in `SessionSpec.provider_options`.
  - [ADR 0003](0003-workspace-protocol.md), section 3, a token's life: "A token is bound to one session ID and one project, stands for that session's current grants (the service checks them on every call), expires unless the bridge renews it, and is revoked when the session ends." Section 7 below restates it: the binding and the grants hold; an internal session's token is renewed by the bridge and revoked when the session ends; an external session's token has no bridge to renew it and lives as long as the service that owns its project.
  - [ADR 0003](0003-workspace-protocol.md), section 3, a row of the operations table:
    ```text
    | `jobs.cancel` | job status | write |
    ```
    Section 4 below: class `write`, and consequential when the job is another actor's.
  - [ADR 0003](0003-workspace-protocol.md), section 8, what a granted and an ungranted operation do: "A server without a token keeps v1 behaviour exactly; for an agent session inside Studio, a granted operation is pre-approved and an ungranted one asks." Section 4 below restates it: the first half holds (Version 1); for an agent session a granted operation is pre-approved and an ungranted one asks, except in a `read-only` session, where neither runs (R7).
- **Related:** [ADR 0001](0001-agent-runtime-authentication.md), condition 4 and the consequence "F02 stays small" (this record is the "F02 decides"); ADR 0002, sections 4, 7, 8 and 11 and open question 8 (answered by section 3 below); ADR 0003, sections 3 and 8 and open question 2 (answered by section 7 below). Section 4 extends ADR 0003, section 8, from writes to every class of operation, and uses the room that section 3 gives F02 to change the default for `local`.
- **Provisional:** section 3, its first bullet only: that the key reaches `claude` through an `apiKeyHelper` named in `--settings`, until A03's signed-in half shows that `claude -p` runs one. The rest of section 3 binds. Work does not start from the route: the helper subcommand is not built before that half, and a later record settles it.
- **Evidence:** [Credentials, permissions and session tokens](../development/credentials-and-permissions.md) is the design this record decides on, with its tables and sources. Two readers who had no part in it checked it on 2026-12-12 against ADR 0001 to 0003, version 1's code at `main` and the published sources; one of them ran two tests. Their findings are settled in sections 3 to 10. The same two read this record again, found it acceptable after changes, and this version makes them.

## Context

F02 must decide what Studio holds of the person's credentials and where, how a decision about an action is made the same way on every path, and what a session token is. The ADRs leave these open: how the Claude key reaches `claude` (ADR 0001, condition 4; ADR 0002, open question 8), the token lifetime (ADR 0003, open question 2), the default for `local`, and the policy itself.

On `main` there is one credential, the per-launch service secret. Every route but `GET /health` refuses a request without it, and every holder of it is `local`. The project registry exists. The bridge defines `SessionTokens` and `Authorize` in its host object and nothing implements them. The credential and the policy would be two parts of the service that every later piece of v2.0 calls, so this record is accepted before any code of them lands.

## Decision

### 1. What Studio holds

| Item | Held in v2.0 |
| --- | --- |
| The person's own Anthropic API key | **At most one, optional, in the operating system's store.** The person types it in Settings → Agents; the desktop sends it, with the desktop secret. One key for the person, not for a project. Only the person removes it, in Settings, and F02 then deletes the item (the Claude adapter's `sign_out()` changes nothing in Claude Code; ADR 0002, section 4); uninstalling Studio or closing a project does not. |
| A cloud provider's credentials for Claude | **No stored secret.** Provider, region, project or resource and profile name are an ordinary setting, passed in `claude`'s environment. A Bedrock or Foundry API key comes from the person's own environment only, and the user guide says so. A Claude session runs on one of three, never two: a credential `claude` already has (Studio holds nothing), the stored key, or a chosen provider (section 3). |
| ChatGPT sign-in tokens | Nothing, unless the gate of ADR 0001, condition 4, closes; F02 then owes a `siwc` item before v2.0.0, and the store's interface leaves room for it. |
| An OpenAI API key | Nothing: it is passed once through `account/login/start`, and Codex keeps it. |
| Claude.ai sign-in, subscription or `setup-token` tokens; the runtimes' own credential stores | Never read, copied, proxied or held (ADR 0001). |
| Secrets of user-authorised MCP servers | None in F02's work. ADR 0002 gives F02 the values (`SessionSecrets.server_secrets`); D06 brings the item kind and its page, with the one ADR line that extends ADR 0001's list of what Studio stores. |
| The service secret, the desktop secret, session tokens | Secrets Studio makes. Sections 7 and 11 say how each is kept. |

**The files Studio writes that may hold a secret, complete:** (a) the service record, `run/service-<port>.json`; (b) a session's token file under `run/sessions/`; (c) Claude's owner-only MCP configuration file, when a user-authorised server has secrets, which are secrets Studio is given rather than ones it makes (ADR 0002, section 6; none in F02's work). "Credentials never appear in files" is read as: no secret in any file Studio writes but these three, and a stored credential in none. Codex keeps the OpenAI key in its own store (ADR 0001), outside this list. The leak tests assert exactly this list.

Studio never logs a credential, sends one anywhere but to the process that needs it, returns any part of one over HTTP ("last four characters" included), or shows one in the window. The answer about the stored key says that one is stored, since when, and whether a turn has succeeded with it, so that the panel can show it as "saved", not as "working" (ADR 0001, condition 2). It says nothing derived from the value. Uninstalling Studio leaves the item in the store; the user guide says so, and where to find it in Keychain Access, Credential Manager and the Linux keyring tool.

### 2. The credential store

The store is one small interface, `isd_studio/credentials/`: `status()`, `get(item)`, `put(item, value)`, `delete(item)` (absent is not an error) and `present()` (names only). An item name is a closed set: `anthropic-api-key`, and `siwc` reserved. Values are `SecretStr` from end to end. There are three implementations: `MemoryStore` for tests, which no environment variable can select; `NoStore`, which reports `unavailable` and keeps `main` working before the platform stores land; and the platform store.

**States.** A person can tell these apart, so these are the states and no more:

| State | When |
| --- | --- |
| `ready` | The store answers. |
| `locked` | A dialog is up and the time ran out, where the system gives a signal; or an earlier call is still in the system (Calls, below). |
| `not-allowed` | The system did not let Studio use the item: a cancelled unlock, a declined access request, an access denied. On macOS a cancelled unlock and a declined request are the same code, so they are one state. |
| `unavailable` | There is no store on this computer or in this session, or the logon session is gone (Windows `ERROR_NO_SUCH_LOGON_SESSION`). |
| `failed(code)` | Anything else, with a short code from a closed list. |

The store reports a state, never an exception text, and every status code the system returns is mapped through one closed table, tested with faked codes. The interface's wording is the Settings page's.

**Calls.** Each call runs in a worker thread with a time limit, because a locked store may show the system's own dialog and wait for the person, and the service's event loop never waits with it. Only one call is in flight for a store at a time, and it stays in flight until the system call returns, whatever the caller's time limit: a caller that arrives meanwhile gets `locked` at once and starts no system call. So there is never a second dialog and no caller that waits without end. A result that arrives after the limit is dropped and never logged. A dialog, if the store shows one, comes from a call that the service makes before `claude` starts, never from the helper. On macOS an item is replaced in place, never deleted and added again.

**No file fallback, ever.** No code path writes an item value anywhere but the store, and no setting or environment variable selects a store that keeps it in a file. With no store, Studio holds nothing and says so; the person's own environment still reaches `claude` wherever Studio was started with it (`isd-studio serve`, or a desktop started from a terminal), which a desktop started from the Finder or a launcher does not have. One environment variable, `ISD_STUDIO_CREDENTIAL_STORE`, accepts one value, `none`, which selects a weaker store only (`NoStore`); the service refuses to start on any other value, so that a misspelt one never falls through to the platform store. A developer sets it for any manual run of the service, and the development guide says so.

**The platform stores** are SecretStorage on Linux and Studio's own `ctypes` bindings on macOS (`SecItemCopyMatching`, `SecItemAdd`, `SecItemUpdate`, `SecItemDelete`, the item under the service name `ISD Studio`) and on Windows (`CredReadW`, `CredWriteW`, `CredDeleteW`, with `CRED_PERSIST_LOCAL_MACHINE` set explicitly). That is two new packages, on Linux only (SecretStorage, BSD-3-Clause, and `jeepney`, MIT; `cryptography` is already locked), and about 240 lines of our own. A file adapted from `keyring`'s MIT bindings keeps its notice. The macOS binding uses no private call. If it needs one, or grows well past the estimate, the pull request says so before it writes it. Nothing is added to `pyproject.toml` or the lock before the pull request that holds the platform stores.

**macOS and "no dialog" is [unverified].** That a query with the system's authentication interface set to fail shows no dialog for an item of the login keychain is not established: the option is documented for items with access control, and an item of the file-based login keychain gets its prompts from its access list. The keychain job tests it with the call that the helper will make: an item made by another program in the job's temporary keychain must fail quickly, with no dialog. If it does not hold, the helper calls `SecKeychainSetUserInteractionAllowed(false)`, public and deprecated. A person who answers the service's dialog with Allow, not Always Allow, lets that one process in; the helper, another process, then fails, and the interface says to choose Always Allow.

### 3. How the Claude key reaches `claude`

**Only the route is provisional.** That the key reaches `claude` through an `apiKeyHelper` named in `--settings` (the first bullet) is provisional until A03's signed-in half shows whether `claude -p` runs a helper named there, which `apiKeySource` it then reports, and whether a sandboxed command can run the helper. If it fails, only that bullet changes, in a later record; the environment route stays in the adapter as a code path for that case, never as a setting a person chooses. Everything else in this section binds. The helper subcommand is not built before that half: it is its own pull request after it (section 12).

- **The route is the helper (provisional).** Studio names a helper command in the `--settings` JSON: a subcommand of the frozen service that prints the key. The real reason is that the key stays out of the environment of every command the agent runs, every hook and every stdio MCP server, the person's own and third-party ones included, and out of any transcript in which an agent prints its environment. It does not stop a process of the same user from running the helper or reading the item: that is F03's isolation problem, as for the service secret. On Windows the command string runs through `cmd`, so an installed path with spaces is quoted.
- **The helper never shows a dialog and never waits.** It queries the store with the system's authentication interface set to fail, ends within a time well under ten seconds, and on any failure prints nothing to standard output, at most a fixed code to standard error, and exits non-zero. On macOS, that this shows no dialog is **[unverified]** (section 2). With no stored item, Studio passes no helper at all: an inherited key then works as in a terminal, and a failing helper cannot hide it.
- **A removed or replaced key takes effect at the next turn boundary.** Claude Code caches the helper's output for five minutes and reruns it only after that, after a 401 or 403, or when a cached JWT expires. When the key is removed or replaced, Studio ends each Claude session's process at the next turn boundary, so that the next turn starts with the new state; Studio sets no cache time of its own. A turn that is running keeps the key it began with for at most those five minutes.
- **One of three.** A Claude session runs on one of three, never two: a credential `claude` already has (an API key in its environment or its settings, or a Console sign-in; Studio holds nothing, and a subscription counts only once ADR 0001's gate opens), the stored key, or a chosen provider (Studio passes the provider's non-secret settings and no helper). The helper is passed only for the stored key.
- **A stored key and an inherited credential.** Claude Code's order, highest first, is the cloud-provider switches, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_API_KEY` (in `-p` always, when present), the helper's output, `CLAUDE_CODE_OAUTH_TOKEN`. When a session uses the stored key, Studio takes `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN` and the `CLAUDE_CODE_USE_*` switches out of the child's environment, and the `runtime-config` notice says so. A credential in the person's own settings files is not touched (ADR 0001, condition 4: Studio "does not change the user's Claude Code configuration"); the adapter reports it through `initialize.account` and `apiKeySource`.
- **A managed setting wins.** Claude Code's precedence is managed settings, then `--settings`, then local, project and user settings, and nothing in a person's settings or in `--settings` overrides a managed key. So a managed `apiKeyHelper` replaces Studio's, and a managed `forceLoginMethod` or `forceLoginOrgUUID` blocks a helper at startup. Studio reports either and works around neither (ADR 0001, condition 2).
- **The environment of a runtime process** is the service's own, with these differences. Removed: Studio's internal variables; and, when the stored key is in use, the variables that the bullet on a stored key names. Added, by the way the Claude session runs: with a credential `claude` already has, nothing; with the stored key, nothing on the helper route (the helper reads the store) and `ANTHROPIC_API_KEY` on the fallback route only; with a chosen provider, that provider's non-secret settings (the `CLAUDE_CODE_USE_*` switch, the region, project or resource and profile name) and no helper. Never in it: the session token or a user-authorised server's secret. A Bedrock or Foundry API key comes from the person's own environment, not from Studio. The library path restored on Linux (ADR 0002, section 3) stands.
- **How the choice reaches the adapter.** No new field. `SessionSecrets.credentials` carries the stored key, on the fallback route only, and is empty otherwise. The choice among the three, the helper's command and the provider's non-secret settings are in `SessionSpec.provider_options`, under keys that A05 names. The adapter builds `--settings` and the child's environment from them and removes the variables itself (ADR 0002, section 7).

### 4. The policy

**One function.** `decide(input, snapshot) -> allow | deny(reason) | ask(request)`, pure: no I/O, no clock, no global. It lives in `isd_studio`, where the snapshot that it takes is read from the data directory and the registry. ADR 0003's `authorize` is a thin shell around it, which the service hands the bridge (`BridgeHost.authorize`); the bridge never calls it for a command, which goes through `execute` (below). `allow(limits)` stays F04's. The function is called for every class of operation, reads included: for a read it answers whether the actor may read in this project at all. What a reader then sees is the visibility function's, below.

**Before the function.** Authentication takes the actor from the credential in one dependency, never from a request body: the desktop secret is `person`, the service secret `local`, a session token `agent` with its session ID. `studio` is the service's own work (finished jobs, the watcher, the migration) and is never derived from a request. A request without a valid credential is 401 before `decide`, except `GET /health`, which stays outside the policy. A service secret is never accepted in place of a token, nor a token in place of the secret: a request that carries two credentials is 401, whichever of them is valid.

**The function's inputs.** The actor. The project: the registry's UUID, version 1's integer while the project is not migrated, or none for a declared project-less operation (below). A project is known when the registry holds it as registered or version 1's data knows it. **A forgotten project is unknown for every operation but `projects.open` and `projects.locate` by `person` or `local`, and a token on it is 401.** The operation, and its class (`read`, `view`, `write`, `consequential`) from a table, never from the caller; an operation not in the table is denied, and every route of the service has a row. Each target with its current version and the actor who made that version (section 10). The facts that make an operation consequential, computed by the operation's own function. `can_wait`: false for a v1 route, an external session and a headless service, an input that only turns `ask` into 403 `denied` at the dispatcher and never changes `allow` or `deny`. For an `agent`, the session's record from the snapshot: preset, grants, origin, open or closed. The snapshot is immutable and versioned.

**The rules, in order; the first that matches decides** (the labels are those of the design page, which the tests will cite; its R1, a token for another project, is settled at authentication, below).

- **R0.** The actor kind or the operation is not in the tables: `deny`. A project that is unknown (above): not found, the route's own 404; a version 1 route answers with version 1's text, on which the v1 MCP server's start depends.
- **R2.** A person-only operation (approval decisions, setting and grant changes, the credential routes, creating or revoking an external session, `workspace.follow`, `.dismiss`, `.freeze`) and the actor is not `person`: `deny(person_only)`.
- **R3, R4.** `studio` and `person`: `allow`.
- **R5.** `local`: an operation of version 1's set, of class `read` or `view`, or a write that is not consequential: `allow`. A consequential operation that version 1 did not have (removal, export, replacing another actor's version, changing a person's label): `ask`, which is a refusal where no one can answer (below).
- **R6.** `agent`, session closed or not found: `deny(session_closed)`. It is a backstop: authentication refuses a closed session's token with 401, which is what a caller sees, and R6 decides only a session that closes between authentication and the decision. `projects.*` are not available to an agent in 2.0: `deny`.
- **R7.** `agent`, preset `read-only`, class `write` or `consequential`: `deny(session_read_only)`. `artifacts.record_evidence` and the view operations are never denied for the preset. A grant is then not in force, and Permissions shows it so.
- **R7a.** `agent`, preset `ask`, a write that is not consequential, other than `artifacts.record_evidence` and the view operations: `ask`. A consequential operation falls to R10 and R11, so a grant still pre-approves it.
- **R8.** `agent`, class `read` or `view`: `allow`.
- **R9.** `agent`, a write that is not consequential: `allow`.
- **R10, R11.** `agent`, consequential: `allow` if a grant covers the operation and its scope (R10), otherwise `ask` (R11).
- **R12.** Anything else: `deny`.

**The preset** that R7 and R7a read is, during a turn, the one in effect for it, which the bridge reports, and not the one chosen for the next; between turns, the one the next turn will start with; and for an external session, which has no bridge and no turn, the one stored in the settings, from the next request. A pending `ask` answered after a tightening to `read-only` is therefore decided again and denied, by rule. Under `ask`, a grant stays in force, and Permissions shows it so.

**The reference check (R-ref).** Before `decide`, one named check looks, for every actor, at the pinned targets, every reference in the arguments and every reference a read resolves: a reference that names a project other than the call's is answered as a missing resource. Nothing in 2.0 reaches another project through a command, so the check has no exception.

A consequential operation is one that ADR 0003's table says so, and `jobs.cancel` when the job is another actor's (the row quoted in the header). An agent that replaces its own earlier version does not make one. A target whose version was made by `unknown` (the watcher) or by another actor counts as another actor's; a version that the migration wrote as `studio` counts as the person's own for `person` and `local`, so a person's scripts are not asked about their own version 1 work. A job's own outputs are registered as `studio`, so a job that an agent submitted can replace another actor's version with no check of its own: the submit was decided, and that is accepted.

**Where `ask` cannot be answered.** A v1 route, an external session and a headless service have no one to answer, and `ask` is 403 `denied` (ADR 0003, section 3). The cost is on v2 commands that scripts send later: `artifacts.remove`, `artifacts.export`, replacing another actor's version and changing a person's label cannot be scripted against `isd-studio serve`. Nothing is offered to a person running headless in 2.0; a person-only setting may come once a headless service has a way to authenticate a person. The CLI and SDK on `main` send only version 1's routes, all in its set, so no existing script changes. A file the person edited in their own editor is the watcher's version (`unknown`), so on `isd-studio serve` the person's own script cannot `artifacts.update` it either.

**One way in.** The native API, the SDK, the CLI, the v1 MCP server and the v2 MCP server are all clients of the same service, so the choke point is the service: authentication in one dependency, then one `execute(command, actor, entry)` that calls `decide` before anything is applied. The bridge sends every workspace command through `execute`, so that there is one way in. Two structural tests keep it so: every route has a row in the operation table, and every version 1 route answers as on `main` under `local`, its status code included.

**Version 1.** The rules do not refuse version 1's own calls. A route that names a project that neither the registry nor version 1's data knows answers with its own 404 and version 1's text (the v1 MCP server's start depends on it). Operations with no project (the project list and creation, the job queue (`GET /jobs`, `/jobs/{id}` and its cancel route), `/operations`, `/status`, `/devices`, the models, the atlas, `/predictions`, and the benchmark splits and metrics) are a declared kind, allowed for `person`, `local` and `studio` as in version 1 and never reachable with a token, with one exception: the "who am I" route (section 7). `POST /jobs` is `jobs.submit` on its `project_id` when it has one.

Version 1's MCP server keeps version 1's behaviour exactly. Without a token file it is a `local` caller with its own `--allow` filter, unchanged on `main`, and a test holds it to that. A token file selects version 2, where grants decide. No agent session is made from version 1's flags, so nothing is mapped between the two, and "an ungranted call asks" is a property of version 2.

**Grants of 2.0.** There are three, and no others: `workspace.view`, `jobs.submit:<operation>` and `artifacts.export:<folder>`; a grant covers exactly its operation and scope. An agent session reads every job of its own project (R8), which is not version 1's filter. The export limits (one new JSON file, directly in the folder, no overwrite, no link, no device name) are the export operation's own, an exclusive create of one name directly in the folder, and "one new file directly in the folder" is a fact the operation computes for `decide`, which is pure. "Same decision" across paths means the same output of `decide`: an `ask` that meets an entry that cannot wait ends differently by design, and the equivalence test lists those entries.

**The visibility function.** ADR 0003, section 5, makes what a session sees depend on the project's state: the tabs it opened itself, never a tab that another actor opened and the person has not visited, a frozen selection only for the person until it is sent, a held message counted as sent when the bridge passes it on, and the `workspace.view` grant, which removes fields from the state rather than denying the read. That is a second, named function. The event stream, the long-poll route and every read tool call it, so that it is not code spread over the routes, and a test shows that the stream's `state` event and `state_after` give one session the same fields. A read never opens a project to decide it, never computes targets, and costs one registry read.

### 5. Where settings and grants live

**In the data directory, never in the project folder and never in `.isd/`**, which an agent can write under Codex. This is ADR 0002, section 7's rule for the `full` opt-in, extended to every setting the policy reads: the preset that new sessions start with (tighter than `project` or unset), whether `full` is allowed, and each session's preset, grants and origin, with the `workspace.view` grant among them. The file is keyed by the project's UUID, owner-only, written atomically, and keeps fields it does not know. Two things write it: the settings routes, which are person-only, and a forget, which removes the project's grants and nothing else, so that it can only tighten. The table `agent_sessions` keeps a copy "as applied", as ADR 0002, section 11, lists, for display and history, and it is never read as permission. There is no per-project policy for `local` in 2.0.

The grant is checked on every call, as ADR 0003's sentence said. When a withdrawal reaches a stream already open is in section 8.

| What happens to the project | The settings |
| --- | --- |
| The folder is copied | The copy is a new project: it starts with the defaults (`project`, view on, no `full`, no grants). Sessions copied in `agent_sessions` have no grants here. The copy can be looser than the original, and the interface says so where it announces the copy. |
| The folder is moved, or `.isd/` restored | Same UUID: the settings are kept. |
| Another installation opens it | That data directory has none: the defaults. The user guide says that permissions stay with the installation. |
| It is forgotten and opened again | The presets are kept, and the forget has removed the grants. |
| A session without grants in this data directory is resumed | It resumes with the project's defaults (view on, no MCP grants), and the panel says so. |

### 6. Two services on one data directory

`isd-studio serve` can run beside the desktop on one data directory (ADR 0003, section 2). Four rules settle it:

1. **Settings are checked for freshness on every decision.** For each file that the snapshot reads, the session records included, the file's identity, its modification time in nanoseconds and its size are compared before `decide`, so a change made in one service applies in the other at its next request. A modification time alone can miss two writes within its resolution, and an atomic replacement gives a new file.
2. **A command is decided once, by the service that applies it.** The forwarding hop of ADR 0003, section 2, authenticates the caller, passes the actor kind and session, and does not decide; the owner trusts a forwarder only with the credential that C04 defines. A write with a session token is never forwarded (ADR 0003, section 2), so an owner never has to check a token it did not mint.
3. **A forget is announced through the registry**, which records it already, and every service revokes that project's tokens when it next sees it. The registry's row also says when the project was last forgotten (section 10), so that a token minted before it is dead even if the project was opened again before this service looked. Open and closed are a service's own state, not the project's, and nothing announces a close. A token dies on a forget, on its own service's close of the project and on that service's stop, and not on another service's close.
4. **An external session is served by the service that owns its project**, as the owner lock of ADR 0003, section 2, says. Only the owner can apply a write with a session token, and ADR 0003 refuses such a write anywhere else, so any other rule would give a session that reads and cannot write. A service writes the session's token file when it becomes the owner of the project, replacing the file in place, and marks the file closed when it closes the project or stops. A second service that starts, or that opens the project and finds it owned, changes nothing. When the owner stops, no service serves the session until one takes the project, and that one writes a new token. A project that no service has open has no live token, and the holder's error says to open the project in Studio. A service that crashes cannot mark its file: the token is dead with the service, and the next owner replaces the file. Creating an external session is applied by the owner, as any write is.

A test runs two services on one data directory, the second started while the first has an internal session open.

### 7. Session tokens

**Format.** `ist1.<id>.<secret>`: `id` is 8 random bytes in hex, not secret, safe to log; `secret` is 32 random bytes in hex from the system's source. The service keeps `sha256(secret)`, the id, the session ID, the project's UUID, the origin and the times. It is not a signed token: a token stands for the session's current grants, so every call consults the service's state, revocation is deleting a row and there is nothing for an agent to decode.

**What it names and where it is accepted.** The project and the session, never the grants, which are read from the snapshot on every call. A token is accepted only on the routes of its own project's commands and reads, not on the version 1 routes, `/status`, the settings routes or the credential routes. A token on another project's route is 401 at authentication, the same 401 as an unknown token. A reference inside a command that names another project is answered as a missing resource (R-ref, section 4). Job reads are project-scoped in version 2: a token never reaches `GET /jobs/{id}`. A version 1 integer in a route is resolved through the registry without opening the project, compared with the token's project, and only then opened, so that a refused token cannot make a version 1 project migrate. The MCP server's check of `--project-id` and `--agent-session` (ADR 0003, section 3) is made against a token-authenticated "who am I" route that returns the session and the project's UUID and integer. It is the one operation without a project that a token may call, and it returns nothing else.

**Lifetimes (ADR 0003, open question 2).** An internal session's token lives 15 minutes and the bridge renews it every 5 while the session is open (ADR 0002, section 3). If renewals fail until the token lapses, the session's tool calls get 401; the session goes on with its runtime's own tools, the panel's notice says that Studio's tools are unavailable in it (the panel's owner words it), and the next message resumes the session with a new token (ADR 0002, section 3). **A token never outlives the service that minted it.** What persists is the external session and its grants, in the data directory: 24 hours idle and 30 days absolute are the session's limits, not a token's, and an external session's token is not renewed. The new owner of a project (rule 4 of section 6) writes a new token for each external session of it that stands, at that session's stable path, replacing the file atomically and never deleting it first, so that a host's configuration stays valid and a token captured while Studio was down is dead.

**The token file** starts with its format version, on a line of its own, since a host starts the reader and it may come from another Studio release. It holds the service's address beside the token (a v2-mode holder never reads the service record, and the desktop's port changes at each launch). A holder reads the file again when its token is refused, the connection fails or the proof fails. If the content is unchanged, it backs off and answers the tool call with a fixed text: Studio is not running, or does not serve this session; open the project in Studio. A file that the owner marked closed says to open the project in Studio.

**A holder proves the service before it sends its token.** On the connection that will carry the request, it sends `GET /health` with the challenge header of ADR 0003's service proof and its token's id. The service answers with `HMAC-SHA256(sha256(secret), b"isd-studio token proof v1\x00" + challenge)` in hexadecimal, which it computes from the hash it keeps. The holder refuses anything else, never reopens the connection, and reads at most 4 KiB, as a client of the service secret does today. `/health` gives a proof only for a live id, so it tells anyone on the port which ids are live; ids are public by design, and that is accepted. A program that takes the port after a crash cannot answer the proof without reading the token file, which only the person's account can, and a dead token that it has read is worth nothing at the next start.

**How a token ends.** The session ends (the bridge's `revoke`), it is not renewed in time, the person revokes it, the project is forgotten, or closed by the service that minted the token, the session is removed, or that service stops or restarts. Token files are named by launch: a starting service removes only the files of launches that have ended, by the check that the service record's own sweep uses, and never another running service's. An external session's file is never swept: it is marked closed or replaced by its owner (section 6). Removing a grant leaves the token valid with fewer grants.

**What a stolen token gives.** The `agent` actor of one session: its current grants in its project until it ends. It cannot mint a token, change a grant or act as `person` or `local`. Only a token file's path reaches a process's environment, never the token. Under Codex, whose reads are not confined, an agent can read every token file and the service record; the record gives `local`, which is more than a token, so tokens add nothing before F03.

### 8. What "applies from the next request" means

| In flight | What happens |
| --- | --- |
| A request that has not reached `decide` | It uses the snapshot that is current when it does, after the freshness check (section 6). A change that has returned to the person is already in it. |
| A command decided `allow` and being applied | It runs to completion. A tightening interrupts nothing. |
| A command waiting on `ask` | It is decided again at the answer: `deny` rejects the command, anything else applies it with the person's answer. |
| A job already submitted | It is not cancelled. |
| An open stream | A withdrawal takes effect at once, with a new `state` event, in the service that made the change; in another service, at its next freshness check, which runs at each delivery and at each heartbeat, so the longest delay is one heartbeat interval (the route layer sets it; ADR 0003 sets none). This is where a second service changes ADR 0003's words. |
| A runtime's preset (sandbox, approval policy) | From the next turn (ADR 0002, section 7). Studio's own tools follow the preset of section 4 (R7, R7a). |
| A session approval already given | A tightening of the preset, or the person turning off `full`, suspends the session's session approvals from the next turn, and Permissions lists them with Revoke. Loosening the preset again does not bring them back: the person allows each anew. |
| A session token | It stands for the current grants. |
| The Claude key | Section 3: each Claude session's process ends at the next turn boundary. |

### 9. What must not leak

Every later pull request is tested against this list, with one canary harness that plants known random values and looks for them, and for their JSON-escaped, URL-encoded, base64, hex and SHA-256 forms. It says plainly what it cannot see, such as a value split across chunks.

- **Logs.** The service installs its own stderr handler with a redacting filter on the handler, since a filter on a logger does not see records of its children. No secret in a URL.
- **Exception text.** A handler for `RequestValidationError` returns a fixed shape with no `input`; secret-carrying models hide their input in errors; no `capture_locals`. Typer 0.29.3 does not print local variables by default, and the option is pinned off all the same, with a positive control in the test. A credential route never puts exception text in `detail`. The 422 echo on `main` reaches only the authenticated caller that sent the value; the SDK, the CLI and the MCP server print a whole `detail`, so the change to the 422 body changes their messages, and the change log of the pull request that makes it names it.
- **Events, records and the index.** The core removes every `SessionSecrets` value, and the service and desktop secrets, from what it writes (ADR 0002, section 4). Codex's `account/login/start` message with an `apiKey` is a surface of its own: no transport log, recording or fixture holds it.
- **Process list and environment.** A token or the desktop secret is never an argument or an environment variable. The key is in no child's environment on the helper route, and in `claude`'s on the fallback only.
- **Studio's MCP server.** It reads the token file, which holds the address and the token. It never logs, prints or returns its token, the file's contents or the proof, and its errors are fixed text. Its standard error is the host's log, which MCP hosts commonly write to files outside the data directory; its tool errors go into the host's transcript; and its HTTP library may log the `Authorization` header at debug level. A test runs it with a canary token file and debug logging on and looks for the canary in its output, its errors and its logs.
- **The helper process.** "At most a fixed code to standard error" holds only if nothing else can write there: a top-level handler catches every exception, there is no default traceback, and warnings are off. A test gives the helper a stored value that makes it fail after the read (bytes that are not UTF-8 are one) and looks for the value in its output.
- **Core dumps and crash reports.** The service sets the core-file limit to 0 and, on Linux, makes itself non-dumpable. Studio has no crash reporter and adds none. A system's own crash reports on macOS and Windows cannot be proven on a runner; the swap and hibernation files are not covered.
- **`repr` and serialisation.** A field named like a secret is `SecretStr`, and a test walks every model.
- **HTTP.** The credential routes answer as section 1 says; no `Set-Cookie`.
- **The window and the shell.** The key field is write-only. The typed key travels from the webview to the Rust shell and on to the service; the shell logs nothing of it, returns a fixed message and has no error string that quotes it.
- **Files.** Of the files Studio writes, the list of section 1 and no other.

**No test touches a real store on a developer's machine.** Tests of the platform stores live in a folder that the default test run does not collect, run only where `ISD_OS_KEYCHAIN_RUN` equals `GITHUB_RUN_ID` and the job's marker file exists under `RUNNER_TEMP`, and refuse unless, on macOS, the default keychain is one under `RUNNER_TEMP`, and on Linux the session bus is the one the job started. The ordinary suite fails if the platform binding module was imported. The check of the home folder that the whole-suite run takes records the top-level names of the home folder, with their sizes and modification times; it never opens a file and does not walk the folder. The check for a keychain's one file takes its size and modification time and never opens it.

### 10. What the project store must say

Every consequential decision needs "the actor of that version". C02 provides, for each resource:

- **who made its current version** (actor, session, revision), not capped: the revision log keeps at most 100 references, and a revision of more than that, the migration for one, would leave most resources with no actor;
- **who set its current label**: `workspace.label` is consequential when it changes a label the person set, and the actor of the current version no longer says that once an agent's approved version becomes current;
- **which of three meanings a version made by `studio` has**: the migration's, which counts as the person's own for `person` and `local`; a job's output, which counts as another actor's; and the watcher's, which the store records as `unknown` for the policy. The revision is there so that F02 can read its operation (`projects.migrate`, `files.changed`) where the store does not.

The registry records a forget, resolves a version 1 integer without opening the project (section 7), and keeps when the project was last forgotten (a count or a time), which section 6 reads. It keeps the row of a forgotten project and returns it, so F02 treats a forgotten project as unknown by its own rule (section 4). The shape of the actor that F02 consumes is its own; the store's author is told before the route layer's tables merge.

### 11. The desktop secret

F02 does both halves: the service's Python half, a second line on standard input after the first, optional and absent for a headless service, never a file, argument or environment variable; and the shell's Rust half in `main.rs`, where the shell uses it for its own requests. The shell's third piece also edits `main.rs`; whichever of the two comes second moves onto the other. A missing second line means a headless service, and the shell never logs or returns the secret.

### 12. Order

This record is Accepted before the first code pull request: it is reviewed, and a second pull request changes its status and Date lines and the status lines of ADR 0002 and ADR 0003 ("Accepted; partly superseded by 0006", with the date). The keychain job on three systems proves the platform half; it is not a condition for acceptance. Then, in three groups:

1. **What can be built and used on `main` now:** the leak harness and redaction (it changes `runtime.py` and `cli/app.py`; a search shows that nothing in the repository reads a 422 body's `input` by name, and the change log names the change and its effect on printed messages, section 9); the policy; the actor dependency and both halves of the desktop secret; the credential store, without the helper; the platform stores, with their keychain job as a separate last commit.
2. **What is built and tested against fakes,** and can be used only when version 2's project routes exist, so it merges after the route layer: session tokens; settings on disk and their routes.
3. **Last:** the wiring to the command endpoint, which needs the store's command layer and section 10.

The helper subcommand is its own pull request after A03's signed-in half. The design page gives each piece's contents and tests.

## Consequences

- Studio holds at most one thing the person gives it. Everything else it keeps is its own, in memory or in the three files of section 1.
- The first code lands behind a record, not before it. Every pull request but the platform stores' needs no dependency; those need the two packages on Linux and a workflow job that the maintainer pushes.
- Headless service: a person's scripts cannot run the consequential v2 operations that version 1 lacked, nor replace a file the person edited by hand (section 4). The cost is deliberate.
- An external session works while a service has its project open. When the desktop quits, `isd-studio serve` does not take the project over unless something opens it there, and the holder's error says to open the project in Studio.
- A project's permissions stay with the installation, and a copy starts loose. The interface and the user guide say so.
- A person who stored a key sees it take effect at the next turn, not the next request, and Claude sessions restart at that boundary.
- The key route may change. Only the first bullet of section 3 does, and the environment route stays in the code for it.
- A token's lifetime is its service's. A reader that is not Studio's own server (an MCP server of another release, or a person's script) and never reads its token file again stops working at the next Studio start until it restarts; the file's format version makes a mismatch visible, and Studio's own server reads the file again.
- The `docs/adr/README.md` sentences on how a record supersedes part of another, and that 0004 is reserved, are pull request 177's.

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

**External sessions served by the service that started last,** or by a headless service only when no desktop runs. A service that does not own the project can read and cannot write, and ADR 0003 refuses such a write; the owner lock already names the one service that can do both.

**Stored cloud secrets.** A far larger blast radius than one Anthropic key, and most cloud set-ups keep their secret in the person's own files.

## Open questions

1. Section 3, the key route (its first bullet). A03's signed-in half answers whether `claude -p` runs a helper named in `--settings`, which `apiKeySource` it then reports, and whether a sandboxed command can run it. It needs a real Claude and the maintainer's key.
2. Whether the signed release service reads its own item on macOS without a prompt, and whether a changed signature causes one. It needs a signed build: a release-candidate check (F09, F11).
3. Which KWallet versions serve the Secret Service API. A Linux runner without `gnome-keyring` shows `unavailable`; the others are not tested.
4. The `siwc` item, if OpenAI's answer closes the Codex gate (ADR 0001, condition 4).
5. What Studio does for a person running headless who wants the consequential operations (section 4). Nothing in 2.0.
