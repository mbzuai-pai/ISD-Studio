# Credentials, permissions and session tokens

This page is the design that [ADR 0006](../adr/0006-credentials-permissions-and-session-tokens.md) decides on: what Studio holds of the person's credentials, how a decision about an action is made on every path, and what a session token is. The record has the decisions; this page has the tables, the evidence and the work's cut into pull requests, and the record links here.

It was written as a plan for F02 (#140) and checked on 2026-12-12 by two readers who had no part in it, who then read the record and found it acceptable after changes that this page carries. One read the policy and the cut, the other what Studio holds, the store, tokens and leaks, each against ADR 0001 to 0003, version 1's code on `main` and the published sources. Both found the shape right and nine things without a rule; the record writes those rules, and this page is corrected by them: where the plan said something that the readings showed false (Typer's local variables, `keyring`'s behaviour, three citations, where grants live), the text here says what is true. **[unverified]** marks a statement about a library, an operating system or a runtime that nobody could check, which the design therefore treats as a risk.

**Development limits.** No read or write of a developer's keychain, of any credential file, of `~/.codex` or `~/.claude`, in development or in tests. Tests use an in-memory store. A real operating-system store is touched on CI's runners only. No sign-in, no key, nothing that costs money. A change under `.github/workflows` is its own last commit. No dependency before the maintainer agrees. See [AGENTS.md](../../AGENTS.md).

## 1. What Studio holds, item by item

Sources: ADR 0001 (the decision, conditions 2 and 4, and the consequence "F02 stays small"), ADR 0002 sections 3, 4 and 6 and open question 8, ADR 0003 sections 3 and 8. "Held" means that Studio keeps it between two moments somewhere other than a local variable.

| # | Item | Held in v2.0? | Put there by | Read by | Removed | Where |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | **The person's own Anthropic API key** (Console key) | **Yes, at most one**, optional | The person, in Settings → Agents; the desktop sends it with the desktop secret. Studio never makes one. | The service, when it starts or resumes a Claude session (`SessionSecrets.credentials`), or the helper that Claude Code starts (section 2.5). Never a client over HTTP. | Only when the person removes it; F02 then deletes the item (the adapter's `sign_out()` changes nothing in Claude Code, ADR 0002 section 4). Not by uninstalling Studio or closing a project. One key for the person, not for a project. | The operating system's store |
| 2 | Cloud-provider credentials for Claude (Bedrock, Vertex, Foundry) | **No stored secret.** A non-secret provider choice (provider, region, project or resource, profile name) is an ordinary setting passed in `claude`'s environment. | The person | The runtime, from the person's own files, as in a terminal | – | The setting file |
| 3 | ChatGPT sign-in tokens (SIWC) | **Nothing**, unless the Codex gate of ADR 0001 condition 4 closes. F02 then owes the `siwc` item before v2.0.0, under that condition's own words ("Studio adopts SIWC plan usage, with tokens in the OS keychain"). The store's interface leaves room. | – | – | – | – |
| 4 | **OpenAI API key** | **Nothing.** Passed once through `account/login/start`; Codex keeps it. Studio holds it in memory (`SecretStr`) for that call. | The person, in the sign-in form (A06) | The Codex adapter, once | Codex's own `account/logout` | Codex's store |
| 5 | Claude.ai sign-in, subscription tokens, `claude setup-token` tokens, an inherited `CLAUDE_CODE_OAUTH_TOKEN` | **Never.** An inherited token is recognised as a subscription credential and reported (A06), never copied. | – | – | – | – |
| 6 | Codex's and Claude Code's own credential stores | **Never read, copied or proxied** (ADR 0001) | – | – | – | – |
| 7 | **Service secret** (v1) | Per launch | The shell or `isd-studio serve` | The service, the shell, any client of the same user through the record | At stop; leftovers at the next start | Memory; one owner-only record file, `run/service-<port>.json` |
| 8 | **Desktop secret** (ADR 0003 section 3) | Per launch | The shell, on standard input after the service secret | The service, which derives `person` from it | When the launch ends | Memory of the shell and the service only: never a file, an argument or the environment |
| 9 | **Session tokens** (ADR 0003 section 3) | Per session | The service mints one when the bridge starts or resumes a session; for an external session, when the person creates it | The session's own MCP server, from its file | Section 5 | The service's memory (a hash); one owner-only file for each token in `run/sessions/` |
| 10 | Secrets of user-authorised MCP servers (`SessionSecrets.server_secrets`) | **None in F02's work.** ADR 0002 sections 4 and 6 give F02 the values, and ADR 0001 does not list them among what Studio stores. D06 (#129) brings the item kind and its page, with one ADR line that extends ADR 0001's list. | – | The service, into Claude's owner-only MCP configuration file (ADR 0002 section 6) | With the server's removal | – |
| 11 | Model-hub or dataset credentials | **None.** No token handling in `src`; the SDK's client refuses a URL carrying a password. | – | – | – | – |
| 12 | A Studio account, payment data, the person's e-mail or plan | **None.** Codex's `account/read` e-mail is shown from memory only and stripped from `raw` (ADR 0002 section 4). | – | – | – | – |

**The files Studio writes that may hold a secret, complete.** ADR 0002 and ADR 0003 put secrets in three files, all owner-only and as long-lived as a launch or a session: (a) `run/service-<port>.json`; (b) the token file under `run/sessions/`; (c) Claude's owner-only MCP configuration file, when a user-authorised server has secrets, which Studio is given rather than makes (item 10; none in F02's work). Acceptance criterion 1 says "credentials never appear in files". Read it as: in no file Studio writes other than these three, and never a stored credential in any file. Codex keeps the OpenAI key in its own store (ADR 0001), outside this list. The leak tests assert exactly that list. This is a tension between the criterion and ADR 0002 section 6, settled by this reading.

**What the interface says about the key.** The service answers whether a key is stored, since when, and whether a turn has succeeded with it, and nothing derived from the value (no last four characters). ADR 0001 condition 2 shows a key as accepted, not as working, until a turn has succeeded with it, so "saved, not yet used" is a state the panel can show. Uninstalling Studio leaves the item behind; the user guide names it and says where to find it in Keychain Access, Credential Manager and the Linux keyring tool.

**What Studio never does with these** (kept as tests): log them, transmit them anywhere but to the process that needs them, return any part of them over HTTP, show them in the window.

## 2. The store on each system

### 2.1 What the store is

One small interface, owned by `isd_studio/credentials/`:

```text
status()                  -> ready | locked | not-allowed | unavailable | failed(code)
get(item)                 -> SecretStr | None
put(item, value)          -> None
delete(item)              -> None        # absent is not an error
present()                 -> set of item names, names only
```

An item name is a closed set: `anthropic-api-key`, and `siwc` reserved and not implemented. Values are `SecretStr` end to end; nothing returns a plain `str`. The implementations are `MemoryStore` (tests only; it cannot be selected from the environment), `NoStore` (reports `unavailable`, so `main` stays working and honest at every step) and the platform store.

Every call runs in a worker thread with a time limit, because a locked store may show the system's own dialog and wait for the person, and the service's event loop never waits with it. One call is in flight for a store at a time, and it stays in flight until the system call returns, whatever the caller's time limit: a caller that arrives meanwhile gets `locked` at once and starts no system call, so there is never a second dialog and no caller that waits without end. A result that arrives after the limit is dropped and never logged. Nothing is retried in a loop in the background.

### 2.2 What each system uses

| System | Store | Call | Stored as | Notes |
| --- | --- | --- | --- | --- |
| macOS | The default keychain (Keychain Services, generic password) | Studio's own `ctypes` over the Security framework: `SecItemCopyMatching`, `SecItemAdd`, `SecItemUpdate`, `SecItemDelete`. Neither `keyring` nor `security` on a command line. | Service `ISD Studio`, account = item name | The item's access list names the code that created it, so the signed release service reads it without a prompt, while an unsigned development build, or a build signed with another identity after an update, gets the system's dialog until the person chooses Always Allow. A locked keychain shows its own dialog. Queries from the helper set the authentication interface to fail; that this shows no dialog for an item of the login keychain is **[unverified]** (the option is documented for items with access control, and this item's prompts come from its access list): the keychain job tests it, and `SecKeychainSetUserInteractionAllowed(false)`, public and deprecated, is the fallback. An item is replaced in place, never deleted and added. **[unverified]** with the signed release binary until a release candidate. |
| Windows | Credential Manager | `CredWriteW`, `CredReadW`, `CredDeleteW` through `ctypes`, type `CRED_TYPE_GENERIC`, persistence `CRED_PERSIST_LOCAL_MACHINE` set explicitly (not roaming) | Target `ISD Studio:<item>` | Encrypted for the user's logon and readable by any process of the same user. The blob limit is 2560 bytes: one item for each variable, never a blob for a set. No "locked" state exists. `ERROR_NO_SUCH_LOGON_SESSION` (1312) is `unavailable`. |
| Linux | The Secret Service API on the D-Bus session bus (GNOME Keyring, a recent KWallet, KeePassXC; **[unverified]** which KWallet versions serve it) | SecretStorage, directly | Collection `default`, attributes `application=isd-studio`, `item=<name>` | Needs a session bus (`DBUS_SESSION_BUS_ADDRESS`) and a service on it. The unlock prompt comes from the keyring daemon, and the wait on it has no time limit of its own, which is why the call has one. The `.deb` is the only Linux package, so there is no Flatpak portal case. |
| Linux with no secret service, a container, WSL without D-Bus, `isd-studio serve` on a server | None | – | – | `unavailable`. |
| The frozen service | The same platform store, called from inside the frozen binary | – | – | **[unverified]**. The platform modules are imported by name, which avoids entry points a frozen app may lose. The installed-app job gets a step that calls `status()` in the frozen service. `packaging/collect_notices.py` fails the build for any frozen file without a recorded licence, so a new dependency is checked there for free. |

### 2.3 What the person sees of a store that cannot be used

The store reports a state, never an exception text. The wording belongs to the Settings page's owner (A06 and the design documents); these are the states and suggested sentences. Every status code the system returns is mapped to a state through one closed table, tested with faked codes.

| State | When | Suggested sentence | What the service does |
| --- | --- | --- | --- |
| `ready` | The store answers. | – | – |
| `locked` | A dialog is up and the time ran out, where the system gives that signal; or an earlier call is still in the system. | "Your keychain is locked. Unlock it and try again." | The Claude session does not start; the panel shows sign-in as "needs your key". |
| `not-allowed` | The system did not let Studio use the item: a cancelled unlock, a declined access request, access denied. macOS answers a cancelled unlock and a declined request with the same code (−128), so they are one state. | "Your keychain did not let Studio use the saved key. If it asked, unlock it or choose Allow, then try again." | As above. After this state "enter the key again" does not help by itself, since a `put` meets the same access list. |
| `unavailable` | There is no store on this computer or in this session, or the logon session is gone. | "This computer has no keychain Studio can use, so Studio cannot save an API key. Start Studio with the key in its environment, as you would for `claude` in a terminal." | Studio saves nothing. |
| `failed(code)` | Anything else. | "Studio could not use your keychain (code …)." | A short code from a closed list, never the library's exception text, which may name items or paths. |

The helper is the same program as the service, but another process. A person who answered the service's dialog with Allow and not Always Allow has let that one process in, so a helper that fails after the service read the item says to choose Always Allow.

### 2.4 When there is no store, and no file fallback

A credential is never written to a file as a fallback. Studio enforces it:

- No code path writes an item value anywhere but the store, and no setting or environment variable selects a store that keeps one in a file. The one switch, `ISD_STUDIO_CREDENTIAL_STORE`, accepts one value, `none`, which selects `NoStore`, a weaker store only; the service refuses to start on any other value, so that a misspelt one never falls through to the platform store. A developer sets it for any manual run of the service after the credential store lands.
- Test: with the store forced to fail, `put` of a canary leaves no new or changed file in the data directory, the project, the temporary folder or the isolated test home (a before and after digest of names, sizes and times).

With no store, Studio holds nothing and says so, and the person's own environment reaches `claude` wherever Studio was started with it (`isd-studio serve`, or a desktop started from a terminal; a desktop started from the Finder or a launcher does not have it). That is not Studio holding a key. The adapter reports `apiKeySource` (ADR 0002 section 4) and A06 shows it.

### 2.5 How the key reaches `claude`

ADR 0001 condition 4 and ADR 0002 open question 8 leave the route to F02. The readers read Claude Code's documentation on 2026-12-12, and the facts that decided it were read again from the pages themselves.

| | The environment (`ANTHROPIC_API_KEY` in `claude`'s environment) | An `apiKeyHelper` named in the `--settings` JSON |
| --- | --- | --- |
| Reaches the commands the agent runs, hooks and stdio MCP servers | Yes, by inheritance. `sandbox.credentials.envVars` covers sandboxed commands only: not hooks, not stdio MCP servers, not native Windows (ADR 0002 open question 8). `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1` strips credentials from subprocesses but turns off a sandbox protection, and with it the `project` preset's automatic approval (ADR 0002 open question 8; on Linux the page words it as the sandbox's list of hidden credentials). | **Not through the environment.** It is one more command a process of the same user could run, which is F03's isolation problem, as for the service secret. |
| Lands in Claude Code's own transcript if an agent prints its environment | Yes | No, unless an agent runs the helper |
| Visible in the process list | In the process environment, readable by the same user | The command line holds a path and fixed arguments |
| **Applies when the key changes or is removed** | Only at the next process start | **Not at the next request.** Claude Code runs the helper through the system shell (`/bin/sh`, `cmd` on Windows), caches its output for five minutes by default (`CLAUDE_CODE_API_KEY_HELPER_TTL_MS` changes that; Studio does not set it) and reruns it after a 401 or 403 from the API or when a cached JWT has expired. So Studio ends each Claude session's process at the next turn boundary after a removal or a replacement; a turn that is running keeps the key it began with for at most those five minutes. |
| Credentials that coexist | An inherited `ANTHROPIC_API_KEY` or `ANTHROPIC_AUTH_TOKEN` wins over Studio's key too. | **An inherited credential outranks the helper.** Order, highest first: the cloud-provider switches, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_API_KEY` (in `-p` always used when present), the helper's output, `CLAUDE_CODE_OAUTH_TOKEN`. The same holds for an `env` block in the user's settings files whenever the user's configuration is loaded. ADR 0002 section 4's `apiKeySource` check would end the session only after the first message had gone out on the other credential, since `init` arrives with the first message (A03). |
| Managed settings | – | Claude Code's precedence is managed settings, then `--settings`, then local, project and user settings, and nothing in a person's settings or `--settings` overrides a managed key. So a managed `apiKeyHelper` replaces Studio's, and a managed `forceLoginMethod` or `forceLoginOrgUUID` blocks a helper at startup. Studio reports either and works around neither (ADR 0001 condition 2). |
| Failure | – | A notice after ten seconds for a slow helper; requests fail within three attempts. A helper that raises a dialog in the middle of a turn, or waits on a locked store, is a failure Studio causes, so the helper never shows a dialog and never waits (ADR 0006 section 3). |
| Moving parts | None | A helper subcommand of the frozen service that prints the key to standard output; quoting of the command string on Windows, where the path may hold spaces; the start-up cost of a one-file binary for each call. |
| What can be proven without a real Claude | The environment of a child, with a stand-in runtime. | That the command in `--settings` prints the key and that nothing else carries it, with a stand-in. **Not** that Claude Code runs it from Studio's `--settings`, the `apiKeySource` it reports, or whether a sandboxed command can run it: that needs a real Claude and a real key, which are A03's signed-in half and the maintainer's key. |

**The decision is the helper**, provisionally (the route only; the other rules bind, ADR 0006 section 3), with the rules of the record: with no stored item no helper is passed; when a stored key is in use, the child's environment of a session that uses it loses `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN` and the `CLAUDE_CODE_USE_*` switches and the notice says so; credentials in the person's own settings files are not touched (ADR 0001 condition 4) and are reported through `initialize.account` and `apiKeySource`. The real reason for the helper is that the key stays out of the environment of every command, hook and stdio MCP server, including the person's own hooks and user-authorised third-party servers that the user's configuration loads. It does not hide the key from a process of the same user. The environment route stays in the adapter as a code path for the fallback, never as a setting a person chooses.

**One of three.** A Claude session runs on one of three, never two: a credential `claude` already has (an API key in its environment or its settings, or a Console sign-in; Studio holds nothing, and a subscription counts only once ADR 0001's gate opens), the stored key, or a chosen provider. The helper is passed only for the stored key; with a provider chosen, Studio passes the provider's non-secret settings and no helper.

**The child's environment.** The service's own, without Studio's internal variables; with the stored key, without the credential and provider-switch variables above; plus, with a chosen provider, its non-secret settings, and, on the fallback route only, `ANTHROPIC_API_KEY`. The session token and a server's secret are never in it. **How the adapter learns it:** `SessionSecrets.credentials` carries the stored key, on the fallback route only; the choice among the three, the helper's command and the provider's settings travel in `SessionSpec.provider_options`, under keys A05 names. No new field, and ADR 0006 quotes the comment on `credentials` that no longer holds.

**Cloud providers.** Most cloud set-ups keep their secret in the person's own files (AWS profiles and SSO, application-default credentials from `gcloud`, Entra ID), which the SDKs behind `claude` read wherever it starts. What is missing for someone who starts Studio from the Finder, or who uses "Studio configuration only" (which passes `--setting-sources project,local` and so drops the `env` block of the user's settings), is only the non-secret choice, which is therefore a setting. A Bedrock API key (`AWS_BEARER_TOKEN_BEDROCK`) or a Foundry key (`ANTHROPIC_FOUNDRY_API_KEY`) is a secret and comes from the person's own environment only in 2.0, and the user guide says so; if they are wanted in the panel later, they become item kinds within ADR 0001's "at most".

## 3. Dependencies

Nothing is added by the record. Only the pull request that holds the platform stores adds a dependency, and nothing is added to `pyproject.toml` or the lock before it.

### 3.1 The decision: SecretStorage on Linux, Studio's own `ctypes` elsewhere

| Package | Version seen | Licence | Needed on | Notes |
| --- | --- | --- | --- | --- |
| `SecretStorage` | 3.5.0 | BSD-3-Clause | Linux | Negotiates the encrypted transfer of the secret and handles the unlock prompt. Requires `cryptography` and `jeepney`. |
| `jeepney` | 0.9.0 | MIT | Linux | Pure Python, no dependencies. |
| `cryptography` | 51.x, already in `uv.lock` | Apache-2.0 OR BSD-3-Clause | Linux | Locked through `mcp`, and so probably in the frozen service already **[unverified: the build's notice list will show]**. |

macOS needs about 150 lines of `ctypes` over `SecItem*` and Windows about 90 over `Cred*`; `keyring`'s MIT-licensed macOS binding is a good reference, and a file adapted from it keeps its notice. If the macOS binding turns out to need a call Apple documents as private, or grows well past the estimate, the pull request says so before it writes it. About 240 lines of our own, tests aside, in the one place where an error is a security defect.

### 3.2 The alternatives, and why the first did not stand

**`keyring` 25.7.0, through three backend classes.** The plan proposed it, on the ground that `keyring`'s backend search, its `keyringrc.cfg` and `PYTHON_KEYRING_BACKEND` are never consulted when its classes are imported by name. That holds. The reader read the package's own source at its release tag and found four things that it does not do:

1. **Environment properties still reach a backend built directly.** `KeyringBackend.__init__` calls `set_properties_from_env()`, so every `KEYRING_PROPERTY_<NAME>` in the service's environment becomes an attribute of the instance: `PERSIST` on Windows, `PREFERRED_COLLECTION` on Linux (which can name another collection, the in-memory one included), `SCHEME`, `APPID`. Only the person's own environment can set these.
2. **Windows roams by default.** `WinVaultKeyring.persist` defaults to `CRED_PERSIST_ENTERPRISE`, which roams with a roaming profile, where the plan's table said `CRED_PERSIST_LOCAL_MACHINE`. A second user name for one service moves the first credential to `username@service`, and every item carries the comment "Stored using python-keyring".
3. **macOS ignores the keychain it is given.** The backend ignores its `keychain` property and `KEYCHAIN_PATH` ("Specified keychain is ignored", upstream issue 623), so every call goes to the user's default search list. `set_password` deletes and then adds, and if the add is refused after the delete succeeded, the old key is gone.
4. **The status codes are collapsed.** −128 becomes `KeyringLocked`; −25293 and −67030 become a "make sure executable is signed" error; −25308 (interaction not allowed) and every other code become "Unknown Error". The API cannot tell a lock from a refusal, and cannot ask for "no dialog", which the helper needs. On Linux the items are stored with the attributes `service`, `username` and `application="Python keyring library"`, not Studio's.

Its packages: on Python 3.11 `keyring.backend` imports `importlib_metadata` at import time even though Studio loads no plug-in, and the current `importlib-metadata` (10.2.0) requires `lazy-importer` (Apache-2.0, one release, 0.1.0 of 2026-10-20, published from its author's repository through trusted publishing), which the plan's table left out. Eleven packages would be new to the lock (the first eleven rows); `pywin32-ctypes` and `cryptography` are already in it:

| Package | Version | Licence |
| --- | --- | --- |
| keyring | 25.7.0 | MIT |
| jaraco.classes | 3.4.0 | MIT (classifier) |
| jaraco.functools | 4.6.0 | MIT |
| jaraco.context | 6.1.2 | MIT |
| more-itertools | 11.2.1 | MIT |
| importlib-metadata | 10.2.0 | Apache-2.0 |
| zipp | 4.1.2 | MIT |
| backports.tarfile | 1.2.0 | MIT (classifier) |
| SecretStorage | 3.5.0 | BSD-3-Clause |
| jeepney | 0.9.0 | MIT |
| lazy-importer | 0.1.0 | Apache-2.0 |
| pywin32-ctypes | 0.2.3 | BSD-3-Clause (locked) |
| cryptography | 51.0.1 | Apache-2.0 OR BSD-3-Clause (locked) |

If `keyring` were chosen anyway, the conditions would be: every package pinned by hash; each backend subclassed so that `set_properties_from_env` does nothing and every property set explicitly; states mapped from the status code in `__cause__`; `lazy-importer` in the table and the notices; and a test that fails on any module-level `keyring.` call outside the adapter and checks that `keyring.core._keyring_backend` is still `None` after the suite. A future `keyring` that initialised at import would bring back `keyring-path`, which puts a folder of the person's configuration at the front of `sys.path`: code execution in the service.

**Our own code on all three systems.** About 400 lines, with D-Bus written by hand on Linux with the `plain` algorithm, which sends the secret over the session bus unencrypted. SecretStorage removes the riskiest third of it for two packages.

**No library and no stored key.** Studio saves nothing, and the person sets `ANTHROPIC_API_KEY` where Studio starts. F02 is then the policy and the tokens only. It contradicts ADR 0001's allowance for a person who does not live in a shell, and it is the fallback while the platform stores wait: the pull requests before them stand without them.

## 4. The policy

### 4.1 Inputs and the one output

```text
Decision = allow | deny(reason) | ask(request)        # allow(limits) is F04's: ADR 0003 section 8
decide(call, snapshot) -> Decision                    # pure: no I/O, no clock, no globals
```

Everything in `call` is derived by the service, never read from the caller's body.

| Input | Source | Note |
| --- | --- | --- |
| `actor` | The credential (ADR 0003 section 3): desktop secret → `person`; service secret → `local`; session token → `agent` and its session ID. | `studio` is the service's own work and is never derived from a request. A request without a valid credential is 401 before `decide`, `GET /health` apart. Any other or unknown kind: deny. |
| `project` | The route or the command; for a token, also its own project. | The registry's UUID; version 1's integer while the project is not migrated; none for a declared project-less operation. A project is known when the registry holds it as registered or version 1's data knows it. A forgotten project is unknown for every operation but `projects.open` and `projects.locate` by `person` or `local`, and a token on it is 401. An unknown project's answer is the route's own 404 (a version 1 route's with version 1's text). |
| `operation` and its **class** | The operation table, never the caller: `read`, `view`, `write`, `consequential` (ADR 0003 section 3). | An operation not in the table is denied (`unknown_operation`). Every route has a row; `POST /bench/splits`, `/bench/metrics` and `/predictions` compute and store nothing and get a `compute` row, so no route is outside the table. Operations with no project are a declared kind. |
| `targets` | Each resource touched, with its current version and the actor who made that version (ADR 0003 section 8). A version recorded by the watcher is `unknown`. | Produced by the command layer, which needs the store to say it (ADR 0006 section 10); F02 defines the shape (`TargetInfo`) and tests with fakes. For a read, never computed. |
| Facts for "consequential when…" | From `args` and `targets`: overwrites another actor's version, a source outside the folder, a label the person set. | Pure functions in the operation table. |
| `can_wait` | The entry that carried the command: false for a v1 route, an external session and a headless service. | Only turns an `ask` into 403 `denied` at the dispatcher; never changes `allow` or `deny`. |
| The session record, for an `agent` | The snapshot: the preset (below), grants, origin (`internal` or `external`), open or closed. | The current grants (ADR 0003 section 3). |
| Project overrides | The snapshot: the preset new sessions start with, whether `full` is allowed. | Tighter-only for presets (ADR 0002 section 7). There is no per-project `local` policy in 2.0: it had no route, page or decision. |

The snapshot is immutable and versioned. It is rebuilt and swapped when a setting changes, and a freshness check on each decision (section 4.7) covers a change made by another service.

The operation table (`isd_studio/policy/operations.py`) lists every operation of ADR 0003 section 3 with its class, whether it is `person` only, whether version 1 had it (`in_v1`), and its "consequential when" predicate. Version 1's routes are rows too: `projects.create`, `datasets.import` (consequential when the source is outside the folder), `experiments.create` with `artifacts.register`, `jobs.submit`, `jobs.cancel` and the reads. The routes of version 1 that name no project are `GET` and `POST /workspace/projects`, `GET /jobs`, `GET /jobs/{id}`, `POST /jobs/{id}/cancel`, `/operations`, `/status`, `/devices`, `/models`, `/models/heads`, `/models/workflows`, `/atlas`, `/atlas/features`, `/providers/riboloop`, `/predictions`, `/bench/splits` and `/bench/metrics`, and `POST /jobs` takes `project_id` as optional, so a job without a project is valid. The routes that do name a project are the workspace project routes (`/workspace/projects/{id}/…`) and the benchmark's probe and report routes; they answer as they do on `main` for an unknown project. They are allowed for `person`, `local` and `studio` as in version 1 and never reachable with a token.

### 4.2 The rules

First match wins. The labels are the plan's; R7a is new, and R1 has moved.

| # | Rule | Result |
| --- | --- | --- |
| R0 | The actor kind or the operation is not in the tables; a project that is unknown (section 4.1) | `deny` (`unknown_actor`, `unknown_operation`); for a project, the route's own 404 |
| R1 | The credential names a project (a token) and the route's project differs | **Moved to authentication**: 401, the same as an unknown token, before `decide` (section 5). The plan's `deny(wrong_project)` is not needed. |
| R2 | A person-only operation (approval decisions, setting and grant changes, the credential routes, creating or revoking an external session, `workspace.follow`, `.dismiss`, `.freeze`) and the actor is not `person` | `deny(person_only)` |
| R3 | `studio` | `allow` |
| R4 | `person` | `allow` |
| R5 | `local`: an operation of version 1's set, of class `read` or `view`, or a write that is not consequential | `allow` |
| R5 | `local`: a consequential operation that version 1 did not have | `ask`; where no one can answer, 403 `denied` |
| R6 | `agent`, session closed or not found | `deny(session_closed)`; a backstop, since authentication refuses a closed session's token with 401 |
| R6 | `agent`, `projects.*` | `deny` (not available to an agent in 2.0) |
| R7 | `agent`, preset `read-only`, class `write` or `consequential`, except `artifacts.record_evidence` and the view operations | `deny(session_read_only)` |
| R7a | `agent`, preset `ask`, a write that is not consequential, except `artifacts.record_evidence` and the view operations | `ask` |
| R8 | `agent`, class `read` or `view` | `allow`; what it sees is section 4.5's |
| R9 | `agent`, a write that is not consequential | `allow` |
| R10 | `agent`, consequential, a grant covers the operation and its scope | `allow` |
| R11 | `agent`, consequential, no grant | `ask` |
| R12 | Anything else | `deny` |

`ask(request)` carries the operation, the targets in the interface's words, the reason code (`overwrites_other_actors_version`, `outside_folder`, `removes`, `exports`, `submits_job`, `changes_person_label`) and the grant that would pre-approve it. The wording is the interface's.

- **The preset** is, during a turn, the one in effect for it, which the bridge reports; a tightening during a turn changes what Studio's own tools may do only from the next turn, as it does for the runtime's own tools, unless the person chose "Stop the turn and apply now" (workspace interaction, section 3). Between turns it is the one the next turn will start with, and for an external session, which has no bridge and no turn, the one stored in the settings, from the next request. A pending `ask` answered after a tightening to `read-only` is therefore decided again and denied.
- **The reference check (R-ref).** Before `decide`, one named check over the pinned targets, every reference in the arguments and every reference a read resolves, for every actor: a reference that names another project is answered as a missing resource. Nothing in 2.0 reaches another project through a command.
- **Grants.** Under `read-only`, a grant is dead, since R7 comes first; Permissions shows it as not in force. Under `ask` a grant stays in force, because it is the person's own pre-approval (ADR 0003 section 8): R7a asks about writes that no grant covers, a consequential operation goes on to R10 and R11, and Permissions shows the grant as in force.
- **`jobs.cancel`** is consequential when the job is another actor's: the design asks the person before stopping a job whose work cannot be brought back. An agent that replaces its own earlier version does not make a consequential change.
- **`unknown` and `studio`.** A target whose version was made by `unknown` or by another actor counts as another actor's (ADR 0003 section 8). A version that the migration wrote as `studio` counts as the person's own for `person` and `local`, so a person's scripts are not asked about their own version 1 work, and an agent still sees it as another actor's.
- **A job's own writes are `studio`'s.** A job that an agent submitted can replace another actor's version with no "consequential when" check of its own. The submit was decided; this is accepted.
- **`local` on a headless service.** A scripted client of a desktop-run service gets `pending_approval` and a dialog for a v2 command, and 403 `denied` on a v1 route. On `isd-studio serve` every consequential operation that version 1 lacked is denied: `artifacts.remove`, `artifacts.export`, replacing another actor's version, changing a person's label. They cannot be scripted against a headless service in 2.0, nor can a person's own script replace a file that the person edited in their own editor, which is the watcher's version (`unknown`); and a person-only setting may come once such a service can authenticate a person. `allow` would be simpler and would leave an agent under Codex, which can read the service record (ADR 0002 section 7), free to remove or export without anyone seeing it.

### 4.3 Where the function lives, and how every path reaches it

- **Code:** `src/isd_studio/policy/` (`operations.py`, `model.py`, `decide.py`, `state.py` for the snapshot and its files, `v1.py` for version 1's operation set, `hook.py` for the `Authorize` shell). It lives in `isd_studio` because it reads the data directory and the registry. The bridge imports `isd_workspace_protocol` only (ADR 0002 section 1), so it receives `hook.authorize` through `BridgeHost.authorize`; the direction is `isd_studio` → `isd_agent_bridge` → `isd_workspace_protocol`.
- **One choke point.** The native API, the SDK, the CLI, the v1 MCP server and the v2 MCP server are clients of the same service, so the choke point is on the service's side: authentication in one dependency, then one `execute(command, actor, entry)` in the command layer that calls `decide` before anything is applied, for every class. ADR 0003 section 8 names the hook "before a write or consequential command is applied"; the same function decides reads and views in the same place, which the token's "current grants checked on every call" (section 3) and criterion 2 need. The bridge sends every workspace command through `execute`; it never calls `BridgeHost.authorize` for a command (`authorize` takes `(command, actor, targets)`, `Command` has no project, and nothing in the bridge calls it on `main`), so there is one way in.
- **Two structural tests keep it so:** every route in the route table has a row in the operation table, and every v1 route answers as on `main` under `local`, its status code included.
- **What F02 owns.** The command endpoint and the store's command layer (`record_command`, `pending_approval`, replay, expiry) are the C issues'. Until they land, `decide` is wired in front of what exists on `main`: the v1 routes behind the credential check that already stands there, `local` → `allow`, so version 1 does not change.

### 4.4 Version 1's MCP server, and the grants of 2.0

Version 1's server (`isd_studio/mcp/server.py`; tests in `tests/test_mcp_permissions.py`) takes `--allow predict|interpret|train|export`, enforces them inside its own process, and calls the service as `local` with the service secret. **It keeps version 1's behaviour exactly, and nothing about it changes.** A token file selects version 2 of the server, where grants decide. No agent session is made from version 1's flags, so nothing is mapped from the one to the other; "an ungranted call asks" is a property of version 2.

| What version 1's server does | |
| --- | --- |
| No flag: `job_status`, `job_result` | A job is readable only if it is in the configured project and its operation is one of the three MCP operations (`models.predict`, `atlas.inspect`, `models.train_probe`), whatever the flags. A missing job, another project's job and another operation's job get the same text, "Job N is not available in this project". |
| No flag: `capabilities` | Answered by the server itself; not a service operation. |
| `--allow predict`, `interpret`, `train` | The tool exists only if granted and the service lists the operation; an ungranted tool is absent from discovery. |
| `--allow export` and `--workspace DIR` | Writes a job result as JSON, which must be readable (above) and `succeeded`: one new file (exclusive create), one name directly in DIR, `.json` only, never a Windows device name; a dangling link is refused. The server's own process writes it. |

**The grants of 2.0 are three, and no others:** `workspace.view`, `jobs.submit:<operation>` and `artifacts.export:<folder>`; a grant covers exactly its operation and scope. An agent session reads every job of its own project (R8), which is not version 1's filter. The export limits (one new JSON file, directly in the folder, no overwrite, no link, no device name) are the export operation's own, an exclusive create of one name directly in the folder, and "one new file directly in the folder" is a fact that the operation computes for `decide`, which is pure.

**Tests.** `tests/test_mcp_permissions.py` and the other v1 MCP tests run unmodified, and one test holds version 1's server without a token file to its behaviour on `main`. A table test goes over the grants of 2.0 and asserts that each covers exactly its operation and scope.

### 4.5 Reads, and the visibility function

ADR 0003 section 5 makes what a session sees depend on the state of the project, not on class and grants: the tabs it opened itself, never a tab another actor opened that the person has not visited; a frozen selection resolves only for the person until it is sent, then for the session it was sent to; a held message counts as sent when the bridge passes it on; `workspace.list` lists frozen selections on the same terms; and the `workspace.view` grant removes fields from the state as a filter, rather than denying the read. None of those is a fact that `decide`'s input carries, and bounded view operations (`select` becoming a mark, `focus` becoming a signal) are the operation's own semantics.

So `decide` answers, for a read, whether the actor may read in this project at all, and a second, named function answers what it sees. The event stream, the long-poll route and every read tool call it. A test checks that the stream's `state` event and `state_after` give one session the same fields. The cost on every read is a registry read: the actor is what authentication already worked out, the operation a table lookup, the project one registry read, never an open (on a project another service owns, a reader is about 95 ms per `get`). A read never computes `TargetInfo`. Nothing in version 1 breaks if a read can be denied: every version 1 caller is `local`, which R5 allows to read, and the first read anyone could see denied is an agent session's.

### 4.6 Where settings live

**The data directory, in a file for each project's UUID** (`permissions/<project-uuid>.json`; owner-only, written atomically, `schema: 1`, unknown fields kept). Nothing the policy reads comes from the project folder or from `.isd/`, because under Codex an agent can write `.isd/` (ADR 0002 section 7), and ADR 0002 already says that a stored `agent_sessions` row is never taken as permission for `full`. This generalises that rule to presets, grants and overrides, `workspace.view` included. ADR 0003 section 5 says the opposite for that grant ("It is kept with the session in `agent_sessions`"), and ADR 0006 supersedes that sentence. `agent_sessions` keeps a copy "as applied" (ADR 0002 section 11), for display and history. The data directory is the only place an agent under `project` cannot write, under either runtime.

Writers: the settings routes, which are person-only (R2), and a forget, which removes the project's grants and nothing else, so it can only tighten. Each writes the file and swaps the snapshot before it answers. The file is keyed by UUID; version 1's integer is resolved through the registry.

| What happens to the folder | What the store does | What happens to permissions | Would a person expect it? |
| --- | --- | --- | --- |
| Copied (both folders exist) | The copy becomes a new project (`copied`) | Keyed by the old UUID, so they stay with the original. The copy starts with the defaults: `project`, view on, no `full`, no grants. | Yes for `full` (ADR 0002: "never carried to another project"). For a tighter default the person set, the copy is looser than the original, and the interface says so where it announces the copy. |
| Moved, or `.isd/` restored from a backup | Same UUID | Kept | Yes |
| Opened by another installation | Same UUID, registered there | That data directory has none: the defaults again | Mostly. The user guide says that permissions stay with the installation. A tighten-only hint (a preset in `project.json` that the data directory can only tighten) could travel safely and is not needed for 2.0. |
| Forgotten, then opened again | Same UUID | The file is still there; the forget removed the grants and kept the presets | Yes |
| A session with no grants in this data directory is resumed (copied or from another installation) | – | It resumes with the project's defaults (view on, no MCP grants), and the panel says so | Yes |
| Two services on one data directory | One owner, readers | One file, two snapshots | Section 4.7 |

### 4.7 Two services on one data directory

ADR 0003's consequences name the case: `isd-studio serve` beside the desktop. A non-owning service forwards a `local` write to the owner; a write with a session token is never forwarded and gets 409 `not_owner` (ADR 0003 section 2). Without a rule, the plan would have let settings drift between the processes, a grant withdrawn in the desktop go on admitting a token that `serve` minted, an `ask` on a headless owner deny what the desktop would have asked, and `projects.forget` received by one service revoke nothing in the other. Four rules:

1. **The snapshot is checked for freshness on every decision.** For each file it reads, the session records included: the file's identity, its modification time in nanoseconds and its size, compared before `decide`. A modification time alone can miss two writes within its resolution, and an atomic replacement gives a new file. A `stat` of each is cheap.
2. **A command is decided once, by the service that applies it, the owner.** The forwarding hop authenticates the caller and passes the actor kind and session; it does not decide. The owner trusts a forwarder only with the forwarding credential that C04 defines. A token never needs the owner to check it, because a write with one is never forwarded.
3. **A forget is announced through the registry**, which records it already (`state` is `registered` or `forgotten`), and every service revokes that project's tokens when it next sees it. The row also says when the project was last forgotten, so that a token minted before it is dead even if the project was opened again before another service looked. Open and closed are a service's own state, not the project's, and a registry row saying "closed" would be wrong for the other service the moment it was written, so nothing announces a close. A token dies on a forget, on its own service's close of the project and on that service's stop, and not on another service's close.
4. **An external session is served by the service that owns its project** (the owner lock on `.isd/lock`): only the owner can apply a write with a session token. It writes the session's token file when it becomes the owner, replacing the file in place, and marks the file closed when it closes the project or stops. A second service that starts, or opens the project and finds it owned, changes nothing. When the owner stops, nobody serves the session until a service takes the project, which writes a new token; a project that no service has open has no live token, and the holder's error says to open it in Studio. A service that crashes cannot mark its file: the token is dead with it, and the next owner replaces the file. Creating an external session is applied by the owner, as any write is.

A test runs two services on one data directory, the second started while the first has an internal session open, and checks that the owner's sessions keep working, that the second removes nothing of the first's token files and that the session moves only when the second takes the project.

### 4.8 "Applies from the next request"

Criterion 5 is read as: per command for the service's decisions, per turn for a runtime's preset, with these rules by what is in flight:

| In flight | Rule |
| --- | --- |
| A request that has not reached `decide` | It uses the snapshot current when it does, after the freshness check. A change that has returned to the person has been swapped in, so there is no window in which it is applied and not used. |
| A command decided `allow` and being applied | It runs to completion. A tightening interrupts nothing. |
| A command waiting on an `ask` | Decided again at the answer. `deny` rejects the command; anything else applies it with the person's answer. ADR 0003 section 8 already checks the pins again at that point. |
| A job already submitted | Not cancelled by a tightening. `jobs.cancel` stays with whoever may cancel it. |
| An open stream (`workspace.changes`) | A withdrawal takes effect at once, with a new `state` event, in the service that made the change; in another service, at its next freshness check, run at each delivery and at each heartbeat, so the longest delay is one heartbeat interval (the route layer sets it; ADR 0003 sets none). This is where a second service changes ADR 0003's words. |
| A runtime's preset (sandbox, approval policy) | From the next turn (the design, and ADR 0002 section 7). The service tells the bridge; the bridge's `reconfigure` is A04's. Studio's own tools follow the preset of section 4.2 (R7, R7a). |
| A session approval already given ("Allow for this session", the bridge's, ADR 0002 section 8) | A tightening of the preset, or the person turning off `full`, suspends the session's session approvals from the next turn, and Permissions lists them with Revoke. One given under `project` would otherwise keep answering after a tightening to `ask`. F04 owns the matching; this is where a person would look. Loosening the preset again does not bring a suspended approval back: the person allows it anew. |
| A session token | It stands for the current grants, so the next call sees a change. |
| The Claude key | Each Claude session's process ends at the next turn boundary after a removal or a replacement (section 2.5). |

## 5. Tokens

**What it is.** An opaque random string, `ist1.<id>.<secret>`. `id` is 8 random bytes in hex (not secret, safe to log and to show); `secret` is 32 random bytes in hex from the system's secure random source. The service keeps `sha256(secret)`, the id, the session ID, the project's UUID, the origin and the times. An unsalted SHA-256 is enough for a 256-bit secret, the comparison is constant-time, only the id is logged, and a 64-bit id makes collisions negligible. It is not a signed, self-describing token: a token stands for the session's current grants (ADR 0003 section 3), so every call consults the service's state anyway; revocation is deleting a row; there is no key to keep and nothing for an agent to decode.

**How made.** `TokenService.mint(session_id, project) -> MintedToken` implements the bridge's `SessionTokens.mint` and is called in the service by the bridge, never over HTTP. An external session's token is minted by a person-only route. The secret is only in its file and in memory.

**How checked.** One function; every failure gets the same 401 as the service secret's, so a refused caller learns nothing: the shape, a lookup by id, `hmac.compare_digest` on the hash, not expired, the session open in the snapshot, and the route's project equal to the token's. It yields `Actor(kind="agent", session=<id>)`.

**What it names, and where it is accepted.** The project (UUID) and the session, never the grants, which come from the snapshot on every call. A token is accepted only on the routes of its own project's commands and reads, not on the v1 routes, `/status`, the settings routes or the credential routes, and a service secret is never accepted in its place.

- **A token for another project's route** is 401 at authentication, the same as an unknown token.
- **A reference inside a command** (attachments, a source, a selection) is an `isd://<uuid>/…` URI that names a project itself. A token for P that resolves, pins, exports or registers `isd://<Q>/…` is refused with the answer for a missing resource, by the reference check of section 4.2.
- **Job reads are project-scoped in version 2.** `GET /jobs/{id}` and the cancel route name only a job and are not reachable with a token; version 1's MCP server checks the project in its own process after it reads the job.
- **A version 1 integer** in a route is resolved through the registry without opening the project, compared with the token's project, and only then opened. On the project store, the first use of a version 1 integer migrates it (a write, by `studio`), so a dispatcher that opened first would let a refused token make project 7 migrate.
- **The MCP server's own check.** ADR 0003 section 3 has the server check `--project-id` and `--agent-session` against the token, and the token is opaque, so the service has a token-authenticated "who am I" route that returns the session, the project's UUID and its integer, and nothing else. It is the one operation without a project that a token may call.

**Lifetimes (ADR 0003 open question 2).** An internal session's token lives 15 minutes and is renewed by the bridge every 5 while the session is open (ADR 0002 section 3), so a file left by a dead session is useless within 15 minutes, and an event-loop stall of up to ten minutes does not expire a live one. If renewals fail until the token lapses, the session's tool calls get 401; the session goes on with its runtime's own tools, the panel's notice says that Studio's tools are unavailable in it (the panel's owner words it), and the next message resumes the session with a new token (ADR 0002 section 3). **A token never outlives the service that minted it.** What persists is the external session and its grants in the data directory; the 24 hours idle and the 30 days absolute are the session's limits, not a token's. An external session's token is not renewed: the service that owns its project writes a new one for each external session that stands when it takes the project (section 4.7), at that session's stable path, replacing the file atomically and never deleting it first. A host's configuration stays valid, because it names the path, and a token captured while Studio was down is dead. The token file starts with its format version, on a line of its own (a host starts the reader, which may come from another Studio release), and holds the service's address beside the token, since a holder in v2 mode never reads the service record and the desktop's port changes at each launch. A holder reads the file again when its token is refused, the connection fails or the proof fails; if the content is unchanged it backs off and answers the tool call with a fixed text, that Studio is not running or does not serve this session, and to open the project in Studio. A file that the owner marked closed says the same. The reader's other option, a row with the hash and no secret that survives a restart, would leave a token captured while Studio was down live at the next start; it stays in the record's Alternatives as the one that lost.

**A holder proves the service before it sends its token.** In version 1 a client proves the service before it sends the secret: `GET /health` with a random challenge in `X-ISD-Studio-Challenge`, answered with `HMAC-SHA256(secret, b"isd-studio service proof v1\x00" + challenge)`, on the same connection that then carries the request, at most 4 KiB, never reopened. It is what protects a long-lived client from a program that took the port after the service stopped. A token holder that never reads the record would otherwise send its token to whatever listens on the port. It sends the same challenge and its token's id, and the service answers `HMAC-SHA256(sha256(secret), b"isd-studio token proof v1\x00" + challenge)`, which it computes from the hash it keeps; the holder applies version 1's rules. `/health` gives a proof only for a live id, so it tells anyone on the port which ids are live; ids are public by design, and that is accepted. A program that took the port after a crash cannot answer the proof without reading the token file, which only the person's account can, and a dead token that it has read is worth nothing at the next start.

**How a token ends.**

| Cause | Effect |
| --- | --- |
| The session ends (the bridge's `revoke`) | Row and file removed |
| Not renewed in time (an internal session) | Rejected; row swept; file removed |
| The person revokes (an external session; the Agents page) | As above |
| The project is forgotten, or closed by the service that minted the token, or the person removes the session | All its tokens revoked. Another service's close of the project does not revoke them. |
| The service stops or restarts | Every token goes with the process. Token files are named by launch: a starting service removes only the files of launches that have ended (the check the service record's own sweep uses), never another running service's. An external session's file is never swept: its owner marks it closed, or the next service to take the project replaces it in place. |
| A grant is removed | The token continues with fewer grants. |

**Relation to the service secret.** Independent random values, neither derived from the other. A token never makes `local`; the service secret never mints one; minting needs the bridge in the service's own process or the desktop secret. An agent that can run commands can read the service secret and act as `local`: that is ADR 0003's acknowledged gap until F03's read isolation, and the reason R5 asks. Under Codex, whose reads are not confined, any agent can read every token file in `run/sessions/`, other projects' included, and the service record; the record gives `local`, which is more than any token, so tokens add nothing new before F03. Under Claude, the sandbox's `denyRead` covers `run/sessions/` (ADR 0002 section 7), except under `full`. A stolen token is the `agent` actor of one session, with that session's current grants in its project until it ends: it cannot mint a token, change grants or act as `person` or `local`.

**Where it is kept out of.**

| Place | How |
| --- | --- |
| Files | Exactly one: its owner-only token file in `run/sessions/` (folder `0700` and file `0600` on POSIX, an owner-only ACL on Windows), created through the same open-handle code as the service record, never anywhere else |
| Logs | Only `id`; the secret and the full string are registered with the redactor; `SecretStr` end to end |
| Events and records | The core removes every `SessionSecrets` value from anything it writes (ADR 0002 section 4) |
| The process list and a child's environment | Never an argument or an environment variable; only the file's path, as `ISD_STUDIO_SESSION_TOKEN_FILE` in the `env` of Studio's own `isd` MCP entry (ADR 0002 sections 3 and 6) |
| The window | The shell and the frontend never see a token |

## 6. What can leak, and the test for each

### 6.1 The harness

`tests/leaks.py`: `Canary(kind)` makes a random value shaped like what it stands for (64 hex for the service and desktop secrets; `ist1.<id>.<secret>` for a token; `CANARY-<24 random hex>` for a key, never the shape of a vendor's key). `assert_absent(canaries, *surfaces)` searches each surface for the raw value and for its JSON-escaped, URL-encoded, base64 (standard and URL-safe), hex and SHA-256 forms; a token's hash is not secret, but a key's hash in a log is still a fingerprint. It does not catch a value split across chunks or transformed otherwise, and its failure message says so. The surfaces it reads are captured log records (message, arguments and `exc_info` text, at DEBUG on all loggers, `uvicorn` and `httpx` included), `capfd` output, every file under the test data directory, project and temporary tree (bytes, so SQLite and its WAL are included), every HTTP response the service produced, the change stream, the argv and environment of every child process that a fake runtime records, and `str`, `repr` and `traceback.format_exception` of every exception a scenario raised. An adversarial fake runtime (extending `tests/agent_bridge_fake_runtime.py`) prints its own environment and arguments back as output, so that the redactor is tested on runtime output too.

### 6.2 What the two tests found

- **Typer's local variables are not a leak on `main`.** Typer 0.29.3 defaults `pretty_exceptions_show_locals` to `False`. A subprocess ran the real entry point with a broken connection and a made-up 64-hex secret in a local variable; Rich printed the frames without it, also under a forced colour terminal. With the option set to `True` as a control, the value was printed three times, so the test can see a leak. The option is still pinned off in `cli/app.py`.
- **FastAPI's 422 echo is real, and reaches only the caller that sent the value.** Three bodies holding a made-up value (an extra field, a missing field beside it, a wrong type wrapping it) came back as 422 with the value in `detail[].input`. Without the service secret the answer was 401 first and echoed nothing, since `RequireSecret` answers before validation. No log record held the value. The shell passes `detail` to the window only when it is a string, so a validation list reaches the window as "Local runtime returned 422". The SDK, the CLI and the MCP server print the whole `detail`, so a 422 from FastAPI's own validation shows the echo in their messages; a job submission's own refusals are strings. With a credential route, any layer that logs or shows a response body would carry the key, so the first code pull request adds a handler that returns a fixed shape without `input`. A search at `main` for a reader of that field by name found none; the pull request repeats it across the SDK, the CLI, the shell, the MCP server, the tests and the documents, and its change log names the change and what it does to printed messages.

### 6.3 One row for each surface

| Surface | How it could leak | Prevention | Test |
| --- | --- | --- | --- |
| **Logs** | An f-string with a header, a URL or a model; a library logging a request; `lastResort` printing a WARNING with no filter (`runtime.py` starts uvicorn with `log_config=None`, so the logging setup is the service's own) | Never pass a secret to a log call. The service installs its own stderr handler with a redacting filter (on the handler, since a filter on a logger does not see its children's records). Every secret the service creates or loads is registered with the redactor. No secret in a URL path or query. | A scenario drives start, a session's life with the fake runtime, a token's mint, renewal and revoke, a key's `put` and `delete`, and 401, 403, 422 and 500 answers, at DEBUG; `assert_absent` on the records. A second test fails if a route declares a path or query parameter named like a secret. |
| **Exception text** | `pydantic.ValidationError` and the 422 body echo the rejected input; a `StudioError` carrying a response body | A `RequestValidationError` handler with a fixed shape and no `input`; secret-carrying models set `hide_input_in_errors=True` (`SessionSecrets` already does); `include_input=False` in the error reporter; `pretty_exceptions_show_locals=False`; no `capture_locals=True`; a catch-all 500 with a fixed body; **a credential route never puts exception text in `detail`**, which the shell shows as it is | Invalid bodies holding a canary to the credential, token and settings routes and to a v1 route; a CLI command that fails with a canary in a local; assert the response, the log, `str(exc)`, `repr(exc)`, `e.errors()`, `e.json()` and the CLI's output. An AST test fails on `capture_locals`. |
| **Events and records** | Adapter `raw`, `provider` events, run records, the `agent_sessions` index, an event carrying a header or an environment | An allow-listed set of event fields; the core removes every `SessionSecrets` value and the service and desktop secrets from what it writes (ADR 0002 section 4) | The adversarial fake runtime echoes canaries into output, tool results and errors; read the whole `.isd/` tree and the SQLite file and its WAL; one test for each event kind that has a free-text field |
| **Process list and child environment** | A secret as an argument or in `claude`'s or an MCP server's environment | Tokens and the desktop secret: never an argument or an environment variable. The key: in no child's environment on the helper route. Only a file path in `env`. | The fake runtime records its own argv, environment and its child's; assert no canary in either for a token, a key (helper route) and server secrets (only in the file), and the key's presence in `claude`'s environment on the environment route only. On macOS and Linux CI, a real child service started with canary secrets on standard input has its argv and environment read back (`ps`, `/proc`): absent. Windows: argv only. |
| **Core dumps and crash reports** | A core file holds the heap; a Python or system crash report may hold stacks and registers | The service sets `RLIMIT_CORE` to 0 and, on Linux, `prctl(PR_SET_DUMPABLE, 0)` at start (which also keeps a same-user process from reading `/proc/<pid>/environ` and `/proc/<pid>/mem`: a free step towards F03). Studio has no crash reporter and adds none (no `sentry`, `crashpad` or `faulthandler` use in `src` or the shell). | Linux CI asserts `getrlimit(RLIMIT_CORE) == (0, 0)` and `PR_GET_DUMPABLE == 0` in a child service, then crashes it with `SIGABRT` with a canary in memory and finds no core file. **macOS and Windows reports are written by the system, asynchronously, and cannot be proven on a runner**; they are reviewed by reading. Swap and hibernation files are not covered. |
| **`repr` and serialisation of models** | `repr(model)`, `model_dump()`, `model_dump_json()`, a dataclass or `NamedTuple` printed in a log or a debugger | Every secret field is `SecretStr` (the bridge already does this); the Python `str` type is forbidden for a field named like a secret | A test walks every pydantic model, dataclass and `NamedTuple` in `isd_studio` and `isd_agent_bridge` and fails for a field named like `token\|secret\|key\|password\|credential` whose type is not `SecretStr` or a container of it; another builds each with a canary and asserts `repr`, `str`, `model_dump(mode="json")`, `model_dump_json()` and `exc.errors()` hold none |
| **HTTP** | A response echoing a stored secret, "last four characters", a status page | The credential routes answer as section 1 says; `/status` shows no secret; no `Set-Cookie` | A scenario calls every route in the table as every actor and asserts every response against all canaries |
| **The window and the shell** | The key typed in the webview, echoed, kept in state or storage. Then from the webview to the Rust shell (Tauri's IPC) and to the service: Rust error strings (`reqwest`'s, `eprintln!`) and panics are surfaces the Python harness cannot see. | The field is write-only: cleared on submit, not echoed, not in the URL, not in `localStorage`. The shell makes the request, the webview never holds the desktop secret, and the shell's credential command logs nothing and returns a fixed message. | The desktop's Playwright suite (the B issues own it): after setting a canary key, the DOM text, `localStorage` and `sessionStorage`, console messages and the requests the page made hold no canary. A Rust test that the credential command logs nothing and returns a fixed message. F02 asks the Settings page's owner to add the first. |
| **Codex sign-in** | `account/login/start` with `apiKey` is a JSON-RPC message on the app-server's standard input; any transport log, recording or fixture capture in the bridge or the A02 and A04 tooling sees it | The adapter passes it once; nothing records it | A canary run through the fake runtime |
| **Studio's MCP server** | It reads the token file, which holds the address and the token. Its standard error is the host's log, often written outside the data directory; its tool errors reach the host's transcript; its HTTP library may log the `Authorization` header at debug level | It never logs, prints or returns its token, the file's contents or the proof; its errors are fixed text | A canary token file and debug logging on; the canary in no output, error or log |
| **The helper process** | A default traceback or a warning on standard error | A top-level handler that catches every exception, no default traceback, warnings off; at most a fixed code to standard error | A stored value that makes the helper fail after the read (bytes that are not UTF-8 are one); the value in no output |
| **Files** | The stored key or a token in a settings file, the project, a temporary file, a crash file | The list in section 1; no fallback (section 2.4) | A scan of the data directory, project and temporary tree after each scenario: a canary appears only in the files named in section 1, and only the right one in each |
| **Claude Code's own transcript, the person's shell history, the environment route's `claude` debug log** | Outside Studio (the environment route puts the key in `claude`'s environment and, with it, in these) | The helper route (section 2.5); nothing on a command line | Not provable by us; the user guide says so |

## 7. The cut into pull requests

Each leaves `main` working and merges alone. "Based on" says what a branch needs merged first; stacked branches are rebased after the one below merges (squash merges). The record is accepted before the first of these. Three groups: what can be built and used on `main` now; what is built against fakes and used when version 2's project routes exist; and the wiring, last.

| # | Pull request | Contents | Based on | New dependency |
| --- | --- | --- | --- | --- |
| 0 | **ADR 0006 and this page** (documents only), then its acceptance | Status Proposed, then Accepted; the status lines of ADR 0002 and ADR 0003 | `main` | none |
| 1 | **Leak harness and redaction** | `tests/leaks.py`, the redactor (`isd_agent_bridge/redact.py`, since the bridge's core removes secrets from what it writes and the service imports the bridge), the service's own log handler with the filter, the 422 handler, `pretty_exceptions_show_locals=False`, `RLIMIT_CORE` and `PR_SET_DUMPABLE`, the model-walk tests, canary tests for the existing service secret | `main` | none |
| 2 | **The policy** | `isd_studio/policy/`: operation table, `decide`, `Snapshot`, grants, the reference check, `v1.py`, `hook.py`; the matrix and equivalence tests; v1 routes wired under `local` → `allow` as a dependency the switch keeps; the route-table structural test. No settings routes yet. | `main` | none |
| 3 | **The actor dependency and the desktop secret** | Credential → actor in one dependency (the service secret is `local`, the desktop secret `person`); the service's Python half; the shell's Rust half in `apps/desktop/src-tauri/src/main.rs`, a second per-launch secret sent after the first and used for the shell's own requests, with a Rust build in the existing desktop jobs. The shell's third piece edits the same file: whichever comes second moves onto the other. | 1 | none |
| 4 | **The credential store** | `CredentialStore`, `MemoryStore`, `NoStore`, states, the credential routes, `SessionSecrets.credentials` assembly, the session-wide guard. **No helper subcommand.** | 3 and 1 | none |
| 5 | **The platform stores** | The Linux binding with SecretStorage and the two `ctypes` bindings, lock-file change, notices, spec hidden imports, `status()` in the installed-app check, tests marked `os_keychain` that skip everywhere but CI. **Last commit, pushed by the maintainer:** the workflow job and the added test path in `service-secret.yml` | 4; the maintainer's yes on the dependency | SecretStorage and `jeepney`, Linux only |
| 6 | **Session tokens** (against fakes) | `TokenService` implementing `SessionTokens`; token files named by launch, the external session's file replaced in place; the token proof on `/health`; the "who am I" route; the routes' project scope; criterion 3's tests; the two-service token-file test | 2 and 3, after the route layer | none |
| 7 | **Settings on disk, person-only routes** (against fakes) | `permissions/<uuid>.json`, the snapshot swap and its freshness check, settings and grant routes, external-session create and revoke, the "next request" tests and the two-service test | 6 | none |
| 8 | **Wiring to the command endpoint and the bridge host** | `execute()` calls `decide` for every class; `BridgeHost.tokens`, `.authorize` and the credential source from F02's objects; a test through `isd_agent_bridge.fake` | 6 and 7, and the store's command layer | none |
| – | **The helper subcommand**, after A03's signed-in half | The subcommand of the frozen service that prints the key, its quoting on Windows, its top-level handler and its tests, and the `--settings` route in the Claude adapter | 4 and A03's signed-in half | none |

**What these need of the project store.** "Nothing needs the store's unmerged parts until the wiring" is true for building and testing with fakes, not for use:

- **Pull request 2** has to cope with version 1 integers that the registry on `main` does not know until the migration merges, which the rule for a project that neither the registry nor version 1's data knows settles.
- **Pull request 6's tokens** name a project UUID that only the store's project layer gives a version 2 project, and are accepted on version 2's project routes, which do not exist on `main`; their revocation on a forget, and on their own service's close, needs that layer's forget and the service's own close. So nothing can use them until those routes exist, and the pull request merges after the route layer, so that its tests run against real routes and a registered project.
- **Pull request 7's files** are keyed by UUID, and no project reachable through the service has one until the migration; a forget that removes grants needs a forget route.
- **Pull request 8** needs the command layer (`record_command` with `pending_approval`, `save_command`, the rejection of a pending command, the `actor` and `observed_actor` columns), the command endpoint and `execute()`, and **a per-resource actor, who set each label and which meaning a `studio` version has** (ADR 0006 section 10).
- **Textual conflicts.** Pull requests 1, 2 and 3 change `runtime.py`, and so does the switch (the lifespan's close, `set_port`); pull request 6 changes the standard-input protocol beside `service_secret.py`, which the migration extends; pull request 1 also changes `cli/app.py`.

**The order that merges best.** The store below the switch, in its order; this record at any time; pull request 1 at any time, then 3 and then 4, none of which touches the store; pull request 2 on `main` as it is, and if the route layer merges first, its version 1 wiring sits in front of the routes that the layer brings; 5 when the maintainer agrees to the dependency; 6 and 7 after the route layer; 8 after the command endpoint; the helper subcommand after A03's signed-in half. Pull requests 1 and 2 do not depend on one another and could be built in parallel by separate sessions if no two touch the same files: 1 touches `runtime.py` and `cli/app.py`, so 2 starts after 1 merges or its wiring moves into 3.

## 8. What cannot be proven on a developer's machine, and how it will be

| Not provable here | Why | How it will be proven |
| --- | --- | --- |
| Any real keychain, on any system | The development limits above | CI runners only |
| The signed release service reading its own item without a prompt; a changed signature causing one | Needs the signed binary | A release-candidate check by the maintainer, added to the release checklist (F09, F11) |
| Linux: no secret service; a locked collection; KWallet and KeePassXC | No Linux runner at hand | A Linux job with `gnome-keyring` and a D-Bus session; a second run without a session bus for `unavailable`. `locked` is best effort on CI (an unanswered unlock prompt); its classification is unit-tested with faked codes. |
| Windows Credential Manager limits and the "another logon session" failure | No Windows | CI on `windows-2025` for the round trip and the size limit; the failure by a faked code only |
| The platform stores inside the frozen service on three systems | No frozen build run | The installed-app job gains a `status()` call in the frozen service |
| Claude Code accepting `apiKeyHelper` from `--settings` in `-p` mode, and the `apiKeySource` values | Needs a real Claude and a real key | A03's signed-in half, with the maintainer's key. What is proven first: the command in `--settings` prints the key and no other channel carries it, with a stand-in `claude`. |
| macOS and Windows crash reports | Written asynchronously by the system | Reviewed by reading; Linux proves the core limit and dumpable setting |
| The Rust shell on Windows and Linux | No Rust build for those targets here | The existing desktop jobs |
| Token-file privacy on Windows | No Windows | The service-secret workflow already proves the helpers on macOS and Windows; pull request 6 adds its new test file to that workflow's path list, a workflow change in a separate last commit |
| Anything that costs money or needs an account | The limits | Not proven; A03 and A06 |

**The keychain job** (a separate last commit of pull request 5, pushed by the maintainer): a workflow `os-keychain.yml`, triggered on changes to the credential code and by `workflow_dispatch`: `macos-15`, which creates and unlocks a temporary keychain with `security` (the runner's own virtual machine) and makes it the default and the only one in the search list; `windows-2025`; and `ubuntu-24.04` with `gnome-keyring`, `libsecret-1-0` and `dbus-x11` under `dbus-run-session`, and a second step without a bus for `unavailable`. Every test uses item names with a random run suffix and deletes them in `finally`. One test makes an item with another program in the temporary keychain and reads it with the call that the helper will make, with the authentication interface set to fail: it must fail quickly, with no dialog; if it does not, the helper calls `SecKeychainSetUserInteractionAllowed(false)`. Expect several rounds of "the Linux runner image lacks X"; that is the main schedule risk of pull request 5.

**Guards that keep a developer's keychain untouched.** `GITHUB_ACTIONS=true` is also set by local runners of GitHub workflows and by anyone who copies the job's command, and the isolated `HOME` does not move the macOS keychain search list, so the plan's guard of two environment variables was not enough.

1. `PlatformStore` is built only through `open_platform_store()`, which a session-wide fixture replaces with a function that raises, so no test reaches a real store by accident.
2. Real-store tests live in a folder that the default `testpaths` does not collect, and run only where `ISD_OS_KEYCHAIN_RUN` equals `GITHUB_RUN_ID` and a marker file that the job writes under `RUNNER_TEMP` exists; the first two conditions of the plan (`GITHUB_ACTIONS` and `RUNNER_ENVIRONMENT`) stay, and are not enough alone.
3. On macOS the test refuses unless the default keychain's path is under `RUNNER_TEMP`; checking a path is not a read of any keychain's contents. On Linux it refuses unless the session bus is the one that `dbus-run-session` started.
4. `ISD_STUDIO_CREDENTIAL_STORE=none` selects a weaker store only, `NoStore`, never `MemoryStore` and never a file. A developer sets it for any manual run of the service, since the guards above cover `pytest` only.
5. The tripwire: the platform binding module is not imported by the ordinary suite, and a session-finish hook fails the suite if it was. Unit tests of the error mapping stub the module.
6. No `security dump-keychain` or other read of a keychain to check that the suite left it alone: that would be the read the limit forbids. The check of the home folder that a whole-suite run takes records the top-level names of the home folder, with their sizes and modification times; it never opens a file and does not walk the folder. The check of the default keychain's one file takes its size and modification time, never opening it.

## 9. Acceptance criteria as tests

| Criterion (#140) | Tests |
| --- | --- |
| 1. Credentials never appear in files, logs, event logs, crash reports or the window | Section 6: the canary scenarios over every surface; the file allow-list scan; the Linux core-limit and dumpable check; the Settings page's Playwright check; the shell's Rust test and the Codex sign-in canary. **Crash reports on macOS and Windows and the window's DOM check are not provable by F02 alone** (section 8). |
| 2. The same decision through the API, the SDK, the CLI, MCP and workspace commands | The route-table structural test; every version 1 route answering as on `main` under `local`; a smaller equivalence test that sends one operation through the entries and asserts **the same output of `decide`**, with the `can_wait` entries listed. Version 1's MCP server without a token file is `local` plus its own filter, which narrows and is a separate unchanged layer. |
| 3. A session token cannot be used for another project or actor | A token for project A on project B's routes and reads: the same 401 as an unknown token; a reference to another project inside a command: the answer for a missing resource; a token of session X cannot be made into session Y (the service takes the actor from the token); a service secret or token on the wrong routes is refused; a revoked, expired or unrenewed token is refused; a refused token on a version 1 integer migrates nothing; the token proof and a dead token read from a file; two services on one data directory, the second started while the first has an internal session open: the first one's token files stay. |
| 4. Version 1's MCP grants map onto the policy without changing version 1's behaviour | `tests/test_mcp_permissions.py` and the v1 MCP tests unmodified, and one test that holds version 1's server without a token file to its behaviour on `main`; a table test over the three grants of 2.0 (section 4.4). Version 1's flags make no agent session, so nothing is mapped. |
| 5. A settings change applies from the next request | A change, then the next request differs; the in-flight table of section 4.8 (decided and applying runs on; a pending `ask` decided again at the answer; a submitted job not cancelled; a withdrawn grant changes an open stream at once in the service that made the change and at the next freshness check in another; a session approval suspended from the next turn; the key's row); a preset change applies at the next turn through the fake adapter; two services on one data directory. |

## 10. Where the ADRs were silent or pulled apart, and what the record does

1. **Criterion 1 against ADR 0002 section 6 and ADR 0003 section 3.** The ADRs write secrets into owner-only files; the criterion is read as the list of three (section 1).
2. **Reads under `authorize`.** ADR 0003 section 8 calls the hook "before a write or consequential command is applied", while section 3 says a token's grants are "checked on every call" and criterion 2 wants one decision for any operation. One function for every class, which for a read answers whether the actor may read in this project at all, plus the visibility function (section 4.5).
3. **Presets and Studio's own tools.** ADR 0002 section 7 defines presets for the runtime's sandbox; no ADR says whether a preset limits what an agent does through Studio's tools. R7 and R7a do, for `read-only` and `ask`.
4. **`ask` for non-agent actors.** ADR 0003 section 8 sends such a request "as a desktop dialog" without saying which non-agent actor can ask. Only `local` can (R5), and a person's own consequential command is confirmed in the interface before it is sent.
5. **Where grants and settings are kept.** ADR 0002 section 7 says where the `full` opt-in is kept and that the session index is never taken as permission. **ADR 0003 section 5 says where the `workspace.view` grant is kept, in `agent_sessions`**, which an agent can write under Codex. The plan called the ADRs silent here, which was wrong; ADR 0006 supersedes that sentence and keeps every grant in the data directory (section 4.6).
6. **`allow(limits)`.** F04's budgets (ADR 0003 section 8); F02 returns `allow` with no limits.
7. **The key route.** ADR 0001 condition 4 and ADR 0002 open question 8 leave it to F02 "with A03's signed-in half"; decided, provisionally (section 2.5).
8. **Token renewal returns nothing** (`SessionTokens.renew(session_id) -> None`), so a token's string does not change in its life; "rotation" is minting a new token on resume.
9. **ADR 0003 section 3: "F02 can change the default" for `local`.** Changed for new consequential operations only (R5).
10. **"ADR 0003 open question 4"** in the issue's note about who mints tokens. ADR 0003 lists three open questions, and none is about minting. Its section 3 says the service mints for the bridge. What is open is external sessions, which the service mints on the person's request with the desktop secret.
11. **ADR 0001 citations.** The plan cited "conditions 3, 4, 5"; the ADR has conditions 1 to 4, and the ones that bear here are 2 (show the active credential; "accepted, not working"; an inherited OAuth token; managed settings) and 4 (the route). `sign_out()` is in ADR 0002 section 4, not 3. The SIWC item needs no new ADR: condition 4 already says that, if OpenAI requires SIWC, Studio adopts it "with tokens in the OS keychain", and ADR 0001's rule is that an answer takes effect as it already says.
12. **The seven texts that the record replaces**, quoted in its header: ADR 0003 section 5 (where the `workspace.view` grant is kept); ADR 0002 section 3 (the child's environment) and section 4 (who keeps the Claude credential) and the comment on `SessionSecrets.credentials` in its section 2; ADR 0003 section 3 (a token expires unless the bridge renews it, and the `jobs.cancel` row) and section 8 (a granted operation is pre-approved and an ungranted one asks, which a `read-only` session now breaks in the second half).

## 11. Alternatives the record did not take

The record keeps a short paragraph for each; this is the table they were cut from, with the detail.

| Alternative | Why not |
| --- | --- |
| `keyring`, through three backend classes | 25.7.0 still reads `KEYRING_PROPERTY_*` from the environment into a backend built directly, which can move where the item is kept or make it roam; the Windows backend persists for the enterprise by default; the macOS backend ignores the keychain it is given and deletes before it adds; its status codes cannot tell a refusal from a lock and there is no "no dialog"; and it brings eleven new packages, one of them a first release under two months old. |
| Our own D-Bus code on Linux with the `plain` algorithm | The riskiest third of our own code, and it sends the secret over the session bus unencrypted. SecretStorage does both for two packages. |
| No stored key | The person sets `ANTHROPIC_API_KEY` where Studio starts. It contradicts ADR 0001's allowance for anyone who does not live in a shell. It is the fallback if the platform stores wait. |
| The environment as the key's route | Every command, hook and stdio MCP server inherits the key, and it lands in any transcript that prints an environment. Kept as a code path only. |
| A file when there is no store | The criterion forbids it and the reading of section 1 depends on it. |
| A signed, self-describing token | A token stands for current grants, so each call consults the service anyway; it adds a key to keep and a payload for an agent to read. |
| Tokens that persist across a restart, with a hash and no secret in a file | A token captured while Studio is down would be live at the next start. |
| `allow` for `local`'s new consequential operations | An agent under Codex can read the service record (ADR 0002, section 7) and then remove or export without anyone seeing it. `ask` puts it in front of the person, labelled `local`. |
| A per-project `local` policy | It has no route, page or decision in 2.0. |
| A choice of route that a person sees | Over-built: the person chooses a key, not a mechanism. |
| External sessions served by the service that started last, or by a headless service only when no desktop runs | A service that does not own the project can read and cannot write, and ADR 0003 refuses such a write; the owner lock already names the one service that can do both. |
| Stored cloud secrets | Cloud keys have a far larger blast radius than one Anthropic key, and most cloud set-ups keep their secret in the person's own files, which the SDKs of `claude` read wherever it starts. |

## 12. What was read

Read whole or in the parts F02 touches: ADR 0001 to 0003; `docs/development/agent-runtime-terms.md` (the section on what this means for Studio), `local-interfaces.md` (the threat model), `mcp.md`, `v2.0-plan.md` (sections 10, 11 and Epic F); `docs/design/design-system.md` (Settings pages, the words for preset, grant and limits), `workspace-interaction.md` (sections 3 and 4), `workspace-protocol-details.md` (error codes and the version 1 route map); `isd_agent_bridge/interface.py` and `host.py`; `isd_studio/service_secret.py`, `client.py`, `runtime.py`, `mcp/server.py`, `cli/app.py` and `paths.py`; `.github/workflows/service-secret.yml` and the runners the other workflows use; `pyproject.toml` and `uv.lock` for which libraries are already locked; the desktop shell's `main.rs`, `prediction.rs` and `science.rs`; the project store's registry; Claude Code's settings page and reference, authentication and headless pages and environment-variable reference; PyPI's metadata for `keyring`, its eleven dependencies and `lazy-importer`, and `keyring` 25.7.0's own source at its release tag.

**What the two readings changed in the plan:** where grants live (ADR 0003 section 5 is not silent); two services on one data directory; version 1's own calls and `studio` never derived from a request; the version 1 MCP mapping, which was not equivalent; reads and the visibility function; `ask` and the timing of the preset; session approvals and a pending `ask`'s wording; tokens and projects; the per-resource actor; `projects.*` and `jobs.cancel`; the helper's cache and the coexistence of credentials; `keyring`; tokens across a restart and the proof of the service; the status of the record (accepted before code); cloud providers; the two expected leaks; surfaces the plan left out; the guards for real-store tests; two items and three citations of part 1; and the five store states. **Not checked by either reader:** the design system's Settings words, the SDK, and how C04 authenticates a forwarded call, which is not written yet.

**What the second reading changed in the record:** the header quotes seven replaced texts and not two; only the helper route is provisional, and the helper subcommand has its own pull request; token files are named by launch, and an external session belongs to the service that owns its project; no agent session comes from version 1's flags; the rules for a forgotten project, the preset between turns, the reference check, a forget's second write, open streams in a second service, the three grants and the cut were written out; and the store is asked for who set each label and which meaning a `studio` version has.

**Not done:** nothing was run against a real store, a real `claude` or a real `codex`. The body of `service_secret.py`'s folder helpers was read by name and docstring only: pull request 6 reads them closely. No library was installed.
