# Codex through `codex app-server`: findings from prototype A02

**Verdict: ADR 0002 holds for Codex, with changes.** Studio can drive the user's installed Codex for sessions, events, approvals and MCP through `codex app-server`, using only the paths ADR 0001 permits, and nothing in ADR 0002's structure has to move. 108 claims were checked: 74 work, 12 work with a change, 9 fail and 13 were not tested. None of the failures blocks the design, and each has a proposed change in [Where the documents differ](#where-the-documents-differ-from-what-was-observed).

The three changes that matter most:

1. **Stopping a turn does not stop its command, and killing Codex can leave the command running.** `turn/interrupt` ends the turn in a couple of milliseconds, but a command the turn started keeps running; closing the app-server (stdin closed, then `SIGTERM` to its group) ended it. The command is not in the app-server's process group: it has a group and a session of its own, and it ended because the app-server ended it. `SIGKILL` of the app-server's group left a command running, adopted by `init`, 8 s later, for a command that a model turn started (`kill-turn`) and for a `command/exec` command; `SIGKILL` of the app-server alone did the same to a `command/exec` command. "Stop" for a turn with a running command has to close the app-server's stdin and send `SIGTERM` to its group, the sequence that was tested, and resume on the next message. An app-server that ignores `SIGTERM` was not tested: after a grace period the adapter has to kill it and then end the command groups it has recorded. A new service has to look for command groups left behind, not only for app-servers. See [the process group](#where-the-documents-differ-from-what-was-observed) and [M5](#measurements).
2. **Codex writes to the user's `config.toml` on `thread/start`.** A `workspace-write` thread marks its folder `trusted` there. Every thread must pass `projects.<folder>.trust_level = "untrusted"` in its `config`, which leaves the sandbox as it was.
3. **The approval options come from the request.** `availableDecisions` is on the wire of 0.160.1 without the experimental opt-in (the ADR says it is not, and the stable JSON schema does leave it out), and it lists neither `decline` nor `acceptForSession`, although both are accepted. Studio reads it when it is present and works without it. [ADR 0002](../adr/0002-agent-adapter-interface.md#8-approvals) decided otherwise (section 8). For a command or a file change, `cancel` already ends the turn, so the adapter's "refuse, then `turn/interrupt`" is one call, not two; for an MCP elicitation it does not, and `turn/interrupt` is still needed.

The rest are smaller: "Studio configuration only" needs `features.apps` and `features.plugins` switched off as well, no 60 second MCP time limit exists by default, a `mention` input with a file path did nothing, outside the project or inside it, the per-host network approvals ADR 0002 relies on for `allowlist` did not arrive, `.isd/` and reads outside the project are not protected, and a service busy with CPU-bound Python code in the same process adds about 45 ms to every event.

## What was tested

| | |
| --- | --- |
| Codex | `codex-cli 0.160.1`, the maintainer's own install, signed in. The newest release, 0.177.0, was not run. |
| Model | `gpt-6-luna` at reasoning effort `low`, the cheapest model `model/list` offered, with one-line prompts. About 55 real turns in all, two of them added later. |
| Date | 2026-12-11. |
| System | macOS. Linux and Windows were not available; see [Not tested](#not-tested). |
| Transport | `codex app-server --listen stdio://`, started by the harness in its own process group; `initialize` with `clientInfo.name` `isd_studio` and no capabilities. No experimental API. |
| Projects | Throw-away git repositories with small FASTA, CSV and text files. A sibling folder stands in for "outside the project", and two more folders for the Studio data folder and the token directory. |
| Sign-in | Only in a test home: an empty folder that is not signed in, which the harness marks itself and which it refuses to confuse with a real Codex home. Nothing was completed; the one API key passed was an obviously fake string. The project-trust and process-group checks ran there too, apart from one turn on an ephemeral thread in the maintainer's own Codex home (`kill-turn`). |
| Configuration | The committed recordings were made with the maintainer's own Codex configuration, which starts MCP servers of its own and adds plugins and apps (their names are scrubbed). "Studio configuration only" is now the default of the scenario helper, but it was not applied when the recordings were made, so the start-up notices of those servers are in them. |

**What Codex wrote on the machine.** Each non-ephemeral thread leaves a record at `<codex home>/sessions/YYYY/MM/DD/rollout-<time>-<thread id>.jsonl`, and Codex keeps its own state and log databases beside it. Ephemeral threads (`ephemeral: true`) leave no record. `thread/start` with `workspace-write` also adds a `trusted` entry to the user's `config.toml` for the project folder unless the thread `config` says `untrusted` (see the Session table); the recordings made before the entry was put on every thread call did that for their throw-away folders. These eight were recorded before the entry existed, and their thread calls carry none: `approval-elicitation`, `approval-elicitation-cancel`, `approval-probe-no-request`, `mcp-per-thread-token`, `mcp-required-server`, `mcp-resume-token`, `session-resume-fork` and `session-text`. Six other fixtures (`approval-command` and its variants, `approval-file` and `approval-file-cancel`, `approval-bridge-session`) also lack it but use the read-only sandbox, for which Codex writes no entry. The client itself never opened a file under either Codex home.

The prototype is in [`prototypes/agent/codex/`](../../prototypes/agent/codex/README.md), with a script for each row. The fixtures are scrubbed recordings in [`tests/fixtures/agent/codex/`](../../tests/fixtures/agent/codex/), and [`tests/test_agent_fixtures_codex.py`](../../tests/test_agent_fixtures_codex.py) checks that they hold nothing personal and still show what this page says they show. In the tables, a name such as `approval-command` is a fixture; `results/trust` is a results file, the scrubbed output of a row script (what it saw, claim by claim) in [`tests/fixtures/agent/codex/results/`](../../tests/fixtures/agent/codex/results/); **M1** to **M5** are the measurements below; "run, not recorded" means the script ran and its output was read, but nothing was kept.

## Results

### Discovery

| Claim | Result | Evidence |
| --- | --- | --- |
| `codex` is found on the PATH of a shell. | Works | `results/discovery` |
| `codex` is found from a macOS app started by the Finder, which has no login-shell PATH. | Works with a change | `results/discovery`. With only the system folders on the PATH, `codex` is not found: it is installed in a user folder. Asking the login shell (`-l -c` and `-l -i -c` both work) or checking the well-known folders finds it, so `discover()` must try PATH, then the login shell, then the folders. A real Finder launch was not tested; the stripped environment stands in for it. |
| `codex` is found from the frozen service on Linux, which changes the library path of its children. | Not tested | Needs Linux and the frozen service. `child_env()` was checked on macOS with made-up variables only: it drops Studio's own variables and restores the library path from its saved copy. |
| The version is read. | Works | `results/discovery`. `codex --version` prints `codex-cli 0.160.1`; `initialize` returns `userAgent`, `codexHome`, `platformFamily` and `platformOs`. |
| A version outside the range is refused. | Works | `results/discovery`. With the prototype's range (at least 0.160.0, below 0.161.0), 0.160.1 passes and 0.177.0, 0.159.9 and an unreadable string are refused. The range itself is a choice that A02 cannot justify above 0.160.1. |

### Sign-in

All of this ran in the test home, except where it says otherwise. The sign-in recording is not committed, because it holds login URLs and a fake key; `results/signin` is the scrubbed output of the script, and `signed-in-account-read` is the one recording of a signed-in `account/read` (no turn), with every value a placeholder.

| Claim | Result | Evidence |
| --- | --- | --- |
| `account/login/start` with `chatgpt` returns a `loginId` and an `authUrl` for the system browser. | Works | `results/signin`. The URL was not opened. |
| `account/login/start` with `chatgptDeviceCode` returns a `loginId`, a `verificationUrl` and a `userCode`. | Works | `results/signin`. The code was not entered. |
| `account/login/start` with `apiKey` and a fake key. | Works | `results/signin`. Codex does not check the key: `account/login/completed` reports success and `account/read` then reports `apiKey`. The adapter cannot tell a bad key from a good one until a turn fails. |
| `account/login/cancel` ends a pending sign-in. | Works | `results/signin`. It answers `canceled`. |
| `account/login/completed` arrives. | Works | `results/signin`. It arrives after a cancel too, with `success: false` and an error text (twice, once per cancelled sign-in), so the adapter must treat it as an outcome, not as a success signal. |
| `account/logout` signs out. | Works | `results/signin`. `account/read` then reports no account. |
| `account/read` with the e-mail absent from everything stored. | Works with a change | `signed-in-account-read`, `results/signin`. A signed-in answer holds `email` and `planType`, and also `workspaceRouting.chatgptAccountId`, an account identifier the ADR does not name. The prototype's `auth_status()` drops both before anything is kept. |
| No credential file touched. | Works | `results/signin`, `results/terms`. The client opens no file under a Codex home; the one place that looks into a test home for content, the secret check, never opens a file whose name looks like a credential. The only credential file in the test home, an owner-only `auth.json`, was made by Codex when the fake key was passed; it was listed by name and mode, never opened. |
| The sign-in methods cannot be used against the user's own home by mistake. | Works | `results/signin`. The client raises `GuardError` for `account/login/start`, `account/login/cancel` and `account/logout` unless it was started with the test home, and it accepts a folder as the test home only if the folder was empty or already carries the marker the harness wrote, and does not resolve to the default Codex home or to the `CODEX_HOME` the shell started with. The tests cover each refusal. |

### Session

| Claim | Result | Evidence |
| --- | --- | --- |
| `initialize` with `clientInfo.name` `isd_studio` and no experimental API. | Works | `session-text` |
| One process per session: start time and memory. | Works | M1, M2. An idle app-server takes about 24 ms to answer `initialize` and about 170 MiB resident. |
| One app-server per project instead. | Works | M2. Four threads in one process take 177 MiB; four processes take 724 MiB. Per-thread MCP servers work (MCP rows), so the design is possible. |
| `thread/start` with `approvalsReviewer: "user"`. | Works | `session-text`. The answer echoes the reviewer, the sandbox and the approval policy that were sent. |
| `thread/resume` in a new process, with `approvalsReviewer: "user"`. | Works | `session-resume-fork`. With `excludeTurns` no turns come back; the context is kept; `thread/turns/list` returns the turns. |
| `thread/fork` with `approvalsReviewer: "user"`. | Works | `session-resume-fork`. `forkedFromId` names the original; a turn on the fork completes; `thread/list` filtered by folder shows both. |
| `model/list`. | Works | `session-text`. Six visible models, each with its `supportedReasoningEfforts`; one has `isDefault`. |
| `config/read` for the notice. | Works | `session-text`. With `includeLayers` it returns the layers (user and system) and the layer each of 76 settings comes from. |
| A thread started with Studio's settings leaves the user's configuration alone. | Works with a change | `results/trust`. Without a setting, `thread/start` with `workspace-write` adds `projects."<folder>".trust_level = "trusted"` to the user's `config.toml`. With `projects.<folder>.trust_level = "untrusted"` in the thread `config`, nothing is added and the sandbox stays `workspaceWrite`. A `trusted` in the thread `config` adds nothing either. Passing `trusted` on `-c` writes the entry (run in the first round, not recorded). |
| `thread/start` with the `read-only` sandbox adds no trust entry. | Works | `results/trust` |
| `thread/resume` and `thread/fork` add no trust entry, with or without Studio's setting. | Works | `results/trust`. Checked in the signed-out test home, on a stored thread, with the entries of the user layer counted by `config/read` before and after. Studio's helper puts the entry on `thread/start`, `thread/resume` and `thread/fork` all the same, so a later Codex that writes it on those calls is covered. |
| Studio's `untrusted` setting on a folder that the user's `config.toml` already trusts. | Works | `results/trust`. The existing `trusted` entry stays, and the thread's setting does not override it. |
| With Studio's `untrusted` setting, the project's own `.codex/config.toml` is not loaded, unless the user's `config.toml` already trusts the folder. | Works | `results/trust`. A marker MCP server in a project-level `.codex/config.toml` was not listed by `mcpServerStatus/list`, and `config/read` with the folder as `cwd` reported the project layer as disabled until the folder is trusted in the user's config. The same holds with no setting and the read-only sandbox. A trusted folder keeps its layer. |
| Hooks and execution policies of the project layer are switched off along with it. | Not tested | `results/trust`. Codex's reason for disabling the layer names them, but only a marker MCP server was observed. |

### MCP

| Claim | Result | Evidence |
| --- | --- | --- |
| A per-thread `mcp_servers.isd` entry whose `env` holds the token file path, on `thread/start`. | Works | `mcp-per-thread-token`. One app-server process, two threads, two server processes; each read its own token file. |
| The same on `thread/fork`. | Works | `mcp-per-thread-token` |
| The same on `thread/resume`, with a new token file. | Works | `mcp-resume-token` |
| The token and its path stay off the command line and out of Codex's environment. | Works | `mcp-per-thread-token`, `results/mcp` (the process table is in the results, not in the fixture). The process table shows the path in neither Codex's arguments nor its environment, and the variable only in the server process's environment. |
| `default_tools_approval_mode = "approve"` runs ISD's tools without a prompt in `read-only`, `ask` and `project`. | Works | `mcp-approve-read-only`, `mcp-approve-ask`, `mcp-approve-project`. Both a read tool and a write tool completed, and no request reached the client. `full` was not run. |
| Without that mode, a write tool asks. | Works | `mcp-no-approval-mode`. The request is `mcpServer/elicitation/request` with `_meta.codex_approval_kind` `mcp_tool_call`. |
| A dot in a tool name. | Works | `mcp-dotted-tool`, `mcp-dotted-direct`. The model called `workspace.get` and `workspace_get` side by side; both completed and neither hid the other. |
| A call longer than 60 s with `tool_timeout_sec` set. | Works | `mcp-sleepy-120`. A 70 s call with `tool_timeout_sec` 120. |
| An explicit `tool_timeout_sec` is enforced. | Works | `mcp-timeout-30`. A 40 s call stopped after 30 s with "timed out awaiting tools/call after 30s". |
| A default limit of 60 s when `tool_timeout_sec` is not set. | Fails | `mcp-sleepy-default`, `mcp-timeout-none`. A 70 s call driven by the model and a 190 s call through `mcpServer/tool/call` both completed with no setting. |
| A `required` server that cannot start makes `thread/start` fail. | Works | `mcp-required-server`. The error names the server. The same entry without `required` lets the thread start. |
| "Studio configuration only": `enabled = false` for each server in the user's layer. | Works with a change | `results/mcp`. With a user configuration that starts MCP servers of its own, the recipe leaves servers running that it does not name: one started by a plugin and the built-in apps connector. Adding `features.apps = false` and `features.plugins = false` to the thread `config` leaves only `isd`. The scenario helper now does both by default; the committed recordings were made before that, with the maintainer's servers available (names scrubbed). |
| A user-authorised server's secret, passed in the thread config's `env`, is not kept by Codex. | Works with a change | `results/mcp`. After a non-ephemeral thread and a turn, none of the 11,221 files that were read in the test home held the secret. Another 122, whose names look like credential files, were counted but not opened, and those are where a secret would most likely be written. The home is signed out, so the turn stopped at the service (401) before it reached a model: what Codex stores after a model call is not covered, and neither is what a signed-in home adds, a rules file and a state database. |

### Context

| Claim | Result | Evidence |
| --- | --- | --- |
| `text_elements` with UTF-8 byte ranges for `@` labels. | Works | `context-references`. Ranges sent as bytes (start 9 for a label after an accented letter, where the character index is 8) come back unchanged in the completed `userMessage`. |
| A byte range past the end of the text. | Works with a change | `context-references`. Codex accepts it, so the adapter has to check ranges itself. |
| A file path in `mention` has an effect. | Fails | `context-mention` (a file outside the project), `context-mention-inside` (a file inside it). Both times the model answered that it saw no mentioned file. A first recording, with the file outside the project only, left open whether the folder mattered; the second shows it does not. |
| An image. | Works | `context-image`. A `localImage` input; the model described the picture correctly. |
| The rendered context block as a second `text` input. | Works | `context-references`. The person's text stays unchanged in the first input. |
| A reference fetched through `workspace_get`. | Works | `context-references`. The model called `workspace_get` with each pinned reference and answered from the result. |
| `developerInstructions` reach the model. | Works | `results/context`. The answer carried the token the instructions asked for. |

### Events

| Claim | Result | Evidence |
| --- | --- | --- |
| Every notification and server request seen maps to a kind or to `provider`. | Works | `events.py` lists all 83 server notifications and 10 server requests in the stable 0.160.1 schema. Over the 45 committed fixtures, every server message maps, and 161 of the 2,300 became `provider`: `remoteControl/status/changed` 45, `account/updated` 39, `userMessage` items 74 (started and completed; the core makes `input.sent` itself, ADR 0002 section 9) and `thread/goal/cleared` 3. Over the raw recordings of every run (83 files, `results/events`), 233 of 2,649 did, with 23 distinct methods. `thread/settings/updated` maps to `provider` for the same reason, the three auto-review notices to `notice` (the client cannot answer them, so they are not approvals) and `item/fileChange/outputDelta` to `tool.updated` (a delta is not stored). |
| Scrubbed fixtures, free of paths, e-mails and tokens, are committed. | Works | 45 fixtures and 13 results files, checked by the test for the home folder, the user and host names, several spellings of a path, e-mail addresses, token shapes, account identifiers and the provider's own identifiers (`msg_`, `call_` and the like, replaced by numbered placeholders). The scrubber also removes account and plan details, rate limits (nested ones included) and the names of the user's own MCP servers wherever they occur, and condenses `account/updated`. The deltas of a streamed message are scrubbed as one text, because a model streams a path in pieces and no single delta holds it; the test joins them too. The test cannot know the name of a server the scrubber was not shown, which is why the scrubber learns the names from every recording first. |
| Command output as it arrives, the file change item and the per-turn diff. | Works | `events-command`. `item/commandExecution/outputDelta`, `turn/diff/updated`, a `fileChange` item. No `item/fileChange/patchUpdated` was sent. |
| A failed turn. | Works | `events-error`. An unknown model id gives `warning`, `error` and `turn/completed` with status `failed`. |
| `turn/plan/updated`. | Not tested | `events-plan`. Two turns that asked for a plan produced none: the default mode has no plan tool. The mapping rests on the schema. |
| Reasoning events. | Not tested | At effort `low` none arrived. The mapping rests on the schema. |
| `item/mcpToolCall/progress` for a slow MCP tool. | Not tested | `mcp-sleepy-120`, `mcp-sleepy-default`. The stub's `sleepy` tool reports progress every 5 s, but no progress notification reached the client in either 70 s call. Codex may not ask for progress (the stub reports it only when the call carries a progress token), so `tool.updated` for MCP calls rests on the schema. |
| Item events after the turn has ended. | Works with a change | `approval-file-cancel`. The `fileChange` item's `failed` arrives 0.4 ms after `turn/completed`, which already says `interrupted`. The adapter must accept item events after a turn ends. |
| What a killed turn keeps. | Works | `kill-resume`. The turn the kill stopped holds only its `userMessage` item and has status `interrupted`; the command's item and the request behind it are gone. |

### Approvals

| Claim | Result | Evidence |
| --- | --- | --- |
| Command approval answered `accept` and `decline`. | Works | `approval-command`. An accepted command ran outside the read-only sandbox; the declined item has status `declined`. |
| Command approval answered `cancel`. | Works | `approval-command-cancel`. The item is `declined` and the turn ends `interrupted`. |
| Command approval answered `acceptForSession`. | Works | `approval-command-for-session`. Two identical commands, one request. |
| `availableDecisions` on a command request. | Works with a change | `approval-command`. It is present on the stable wire without the experimental opt-in. The offer was `accept`, an accept with an execution-policy amendment, and `cancel`: it lacks `decline` and `acceptForSession`, which Codex nevertheless accepts. |
| File change approval answered `accept` and `decline`. | Works | `approval-file`. The request has `grantRoot`, `itemId` and `reason`. |
| File change approval answered `cancel`. | Works | `approval-file-cancel`. The turn ends `interrupted`; the item is `failed`. |
| MCP elicitation answered `accept` with content, `decline` and `cancel`. | Works with a change | `approval-elicitation`, `approval-elicitation-cancel`. `cancel` dismisses the request, but the turn goes on and ends `completed`, unlike a command or a file change: an elicitation still needs `turn/interrupt` to stop the turn. |
| An elicitation form schema that carries a `title`. | Fails | run, not recorded. Codex cancels it silently and logs that it could not parse the schema (it expects `$schema`, `type`, `properties` and `required` only). |
| A permissions request and a partial grant. | Not tested | `approval-probe-no-request`. A prompt that asked for extra permissions produced no request: the tool sits behind a feature flag marked under development. |
| A user-input request. | Not tested | Same, for `item/tool/requestUserInput`. |
| An execution-policy or network amendment stays within the session. | Not tested | Codex keeps an amendment in a rules file in the user's Codex home, which the test could not change. Requests do carry `proposedExecpolicyAmendment`. |
| A request made void by a stopped turn. | Works with a change | `approval-interrupt-pending`, for a command request only; file changes and elicitations were not tried. `turn/interrupt` ends the turn `interrupted`, and Codex then sends `serverRequest/resolved` itself, under a millisecond after `turn/completed` and before any answer. A late answer is harmless and the command never runs. |
| A request made void by a closed session. | Works | `kill-mid-turn`. The service process was killed with a request pending; the app-server saw its stdin close and exited, and the command behind the request never ran. A session that Studio closes by closing stdin takes the same path but was not recorded separately. |
| A request made void by a service restart. | Works | `kill-resume`. After the same kill, a new process resumed the thread: it is idle, its last turn is `interrupted`, and the command never ran. It is one event with the row above, not a second one. |
| A session approval answering a later request. | Works | `approval-bridge-session`. The bridge keeps an `accept` and answers the repeat itself, so both answers are in its own log. |
| A workspace approval answered through the service. | Not tested | The service and its `authorize` hook do not exist yet. |

### Interrupt and recovery

| Claim | Result | Evidence |
| --- | --- | --- |
| `turn/interrupt` during a command ends the turn. | Works | `interrupt-command`. `turn/completed` with status `interrupted` came 2 ms after the request. |
| `turn/interrupt` stops the command. | Fails | `interrupt-command`. A 47 s sleep was still running 25 s later, and no `commandExecution` item completed. Closing the app-server (stdin closed, then `SIGTERM` to its group) stopped it. |
| `turn/steer`. | Works | `interrupt-steer`. It needs `expectedTurnId`; a wrong id and a call after the turn ended are rejected. |
| `SIGKILL` of the service mid-turn: the app-server exits. | Works | `kill-mid-turn`. The service was killed, not the app-server: the app-server saw its stdin close and exited within a second, and the processes it had started were gone. The command of that turn was still waiting for approval and never ran. That a running command ends when stdin closes is `results/killgroup`, case `stdin-closed`, with a `command/exec` command. |
| `SIGKILL` of the app-server, alone or with its whole process group, while a command runs. | Fails | `results/killgroup`. A `command/exec` command (`sleep`) was still running 8 s later in both cases, with `init` as its parent, in a process group and a session of its own (its group id is its own process id), neither the app-server's. It descends from the app-server but is not in its group, so signalling the group does not reach it. A command that a model turn started did the same (next row). |
| `SIGKILL` of the app-server's process group while a command that a model turn started runs. | Fails | `kill-turn`, `results/killgroup`. The model ran `sleep` through its shell tool; the command was a direct child of the app-server, in a process group and a session of its own, and it was still running 8 s after the kill, with `init` as its parent. One turn on the cheapest model. The recording ends at the kill. |
| Closing the app-server's stdin, or `SIGTERM` to its group, ends a running command. | Works | `results/killgroup`. The app-server and the `command/exec` command were gone at the first look, 0.3 s later: Codex ends the command itself when it exits cleanly. |
| Nothing is appended afterwards. | Works | `kill-resume`. The last turn held the same items right after the resume and six seconds later. |
| `thread/resume` and `thread/turns/list` afterwards. | Works | `kill-resume`. The thread is idle, the last turn is `interrupted`, and the command behind the pending request never ran. |

### Policy

All rows used `command/exec` or a turn in a throw-away project, with `sandboxPolicy` on the turn.

| Claim | Result | Evidence |
| --- | --- | --- |
| `read-only`: no write anywhere. | Works | `policy-sandbox` |
| `project` (`workspace-write`): a write inside the project runs and a write outside is blocked. | Works | `policy-sandbox` |
| An extra folder in `writableRoots` becomes writable. | Works | `policy-sandbox` |
| A write into `.isd/` is stopped. | Fails | `policy-sandbox`. Allowed under `workspace-write`. `.git` and `.codex` were blocked; `.agents` and `.aws` were not tried. |
| A read of the Studio data folder and of the token directory is stopped. | Fails | `policy-sandbox`. Both sandboxes allow both reads: Codex does not confine reads. |
| `networkAccess: false` blocks a command's network use and `true` allows it. | Works | `policy-sandbox`. One GET to a public test site returned 200 with it on, and could not resolve the host with it off. |
| `web_search = "disabled"` in the thread config removes web search. | Works | `policy-search` |
| A blocked network call arrives as a per-host approval Studio can answer from an allow-list. | Fails | `policy-network`. It arrived as an ordinary command approval with no `networkApprovalContext`, and only because the prompt told the model to ask for permission when the sandboxed call failed. Accepting it would run the whole `curl` command outside the sandbox, with no limit to one host, so Studio could not answer it from a list of hosts. That is why `allowlist` must be reported unsupported for Codex. `network_proxy` is marked experimental and was not tried. |
| `approvals_reviewer = "auto_review"` in the user's configuration, with `approvalsReviewer: "user"` sent. | Works | `policy-reviewer-sent`, `policy-reviewer-unsent`. Stood in for with `-c`. `thread/start` echoes `user` when sent and `auto_review` when not, and an approval still reaches the client. |
| The same with the setting in a signed-in user's `config.toml`. | Not tested | It needs a signed-in home that the test may change. |
| `read-only` preset: `read-only` and `never`; nothing asks and a write fails. | Works | `policy-never` |
| `ask` preset: `read-only` and `on-request`; a write asks as an escalation. | Works | `approval-command` |
| `project` preset: `workspace-write` and `on-request`. | Works | `policy-sandbox`, `mcp-approve-project` |
| `full` preset. | Not tested | `danger-full-access` is not allowed in this test. |

### Platform and timing

| Claim | Result | Evidence |
| --- | --- | --- |
| Pipes under uvicorn on macOS. | Works | M3. The runtime's pipes and an SSE response ran in one event loop. |
| p95 delay from runtime to a consumer in the same process. | Works | M3, M4. About 15 ms over the first half of a live turn; 0.6 ms with a replay on an idle service; about 45 ms with a CPU-bound thread in the service process. The consumer was an SSE reader in the same process and event loop, not a panel, so the delay to a real panel is not measured. |
| Cleanup when the window closes, on macOS. | Works with a change | M5, `results/killgroup`. Closing stdin or `SIGTERM` to the app-server's group ends the app-server and its running command; `SIGKILL` does not end the command. |
| Pipes and cleanup on Linux. | Not tested | See [Not tested](#not-tested). |
| Pipes and cleanup on Windows. | Not tested | See [Not tested](#not-tested). |

### Terms

| Claim | Result | Evidence |
| --- | --- | --- |
| Every request the prototype sent is one ADR 0001 permits. | Works | `results/terms`. In the raw recordings of every run, 407 client messages and 19 distinct methods; in the 45 committed fixtures, 229 and 16 (the test checks every request in them against the allow-list). All are on the client's allow-list. |
| Studio names itself `isd_studio` and no other client. | Works | `results/terms`, and every `initialize` in the fixtures. |
| Sign-in only through `chatgpt`, `chatgptDeviceCode` and one API key; never `chatgptAuthTokens`. | Works | `results/terms` |
| Codex never asked the client to supply or refresh ChatGPT tokens. | Works | `results/terms` |
| The prototype never reads, copies or proxies a credential store. | Works | `results/terms`. No source line reads under a Codex home or a keychain, apart from the secret check in the test home, which skips every file whose name looks like a credential. Discovery only checks that the `codex` program exists and runs it with `--version`. |
| Nothing of Codex is bundled or copied. | Works | `results/terms` |
| The user's Codex home is written only by Codex. | Works with a change | `results/terms`. Codex made thread records and state files, and added a trust entry for each `workspace-write` thread until the thread `config` set `trust_level`. |

## Measurements

| | Measurement | Result |
| --- | --- | --- |
| **M1** | Start of one app-server: spawn to `initialize` answer, N = 20 | p50 24 ms, p95 26 ms, max 27 ms. `thread/start` with Studio's settings only: p50 79 ms, p95 82 ms. (`results/timing`) |
| **M2** | Resident memory of idle app-servers, as `ps` reports it. Resident size counts pages that processes share (the Codex program, system libraries) in every process, so a sum over processes counts them more than once and each figure is an upper bound on what a process adds | 1 session: 170 MiB. 2 sessions: 336 MiB in two processes, 166 MiB in one. 3: 490 against 173 MiB. 4: 724 against 177 MiB. With the maintainer's own configuration, a session also starts that configuration's MCP servers, which added several hundred MiB (`results/timing`; it depends on the configuration, and its server count is not recorded). Private (unshared) memory was not measured. |
| **M3** | Delay from the runtime to a consumer in the same process, live: one real turn through an asyncio relay and an SSE stream in a uvicorn server in the same event loop. The consumer stops after 3.0 s without an event, and the turn had a 4.1 s gap after its 163rd notification, so 160 of the turn's 328 notifications were measured: its first half | Runtime to bridge p50 2.1 ms, p95 8.8 ms. Bridge to consumer p50 0.7 ms, p95 7.5 ms. Whole path p50 2.8 ms, p95 15.0 ms, max 15.7 ms. The consumer is not a panel: a browser or another process adds its own delay. |
| **M4** | Relay alone: 6,360 recorded events replayed at 2 ms intervals. The replay stamps each event when it feeds it, in the same process and loop that deliver it | Idle service: p50 0.4 ms, p95 0.6 ms, max 12 ms. With a CPU-bound Python thread in the same process: p50 45.2 ms, p95 45.3 ms, max 53 ms. The delay is nearly the same for every event. That does not show that no queue builds up, because the stamps are taken inside the loop that is being stalled, and the 5 ms switch interval of the interpreter is a candidate cause, not a shown one. A job in another process was not measured. |
| **M5** | Cleanup: stop an app-server that is running a `command/exec` command (`results/timing`, `results/killgroup`) | Closing stdin, or `SIGTERM` to the process group, ended the app-server and its command within 0.01 s (`results/timing`), and both were gone at the first look, 0.3 s later, in `results/killgroup`. The command is not in the app-server's group: it descends from the app-server but has a group and a session of its own, so it ended because the app-server ended it. `SIGKILL` of the group, or of the app-server alone, did not end it: it was still running 8 s later with `init` as its parent. Both cases are recorded with the process, group and session ids. A command that a model turn started survived `SIGKILL` of the group in the same way (`kill-turn`); `SIGKILL` of the app-server alone was tried for `command/exec` only. |

## Answers to the open questions

**ADR 0002, question 2: is "Studio configuration only" enough for Codex?** With the stronger recipe it is enough for v2.0. Setting `enabled = false` for each server in the user's layer is not (servers from a plugin and from the built-in apps connector stay), but adding `features.apps = false` and `features.plugins = false` left only `isd` in a folder the user had not trusted. The user's rules, hooks and profiles still apply, as the ADR says; so does a project's own `.codex/config.toml` when the user already trusts the folder (Studio's `untrusted` entry does not override that). A server defined there stays unless Studio switches off every server that `config/read` reports for the project folder, which was not tried. A Studio-owned `CODEX_HOME` is technically possible: the sign-in methods work in an empty home. It would ask the person to sign in a second time, so it stays a decision for the maintainer, not a necessity.

**ADR 0002, question 4: is one app-server per project worth having later?** It is feasible and it saves memory: about 2 MiB for each extra idle thread in a process (177 MiB for four, 170 MiB for one), against up to 170 MiB for each extra process (resident size counts shared pages, so that figure is an upper bound and the saving is smaller than the table suggests; private memory was not measured). Per-thread MCP servers work on `thread/start`, `thread/fork` and `thread/resume`, each thread with its own token file. The costs are the isolation the ADR already names, plus a new one: `turn/interrupt` does not stop a running command, and the commands are not in the app-server's process group, so ending one session's commands in a shared process would mean finding each command's own group. Keep one process per session for v2.0.

**ADR 0002, question 6: does Studio use any experimental API?** No, and nothing A02 tested needed one: `initialize` goes out with no capabilities. Two things need care. `availableDecisions` on a command request is on the wire of 0.160.1 without the opt-in, but the stable JSON schema leaves it out and only the experimental TypeScript types have it, so nothing promises it stays. Studio reads it when it is present and works without it (allow is `accept`, deny is `decline`, deny-and-stop is `cancel`). [ADR 0002](../adr/0002-agent-adapter-interface.md#8-approvals) decided otherwise (section 8). `item/plan/delta` and `item/tool/requestUserInput` are experimental as well, and none arrived. Every command request in the fixtures was an escalation that the prompt induced, with the same three options, so other kinds of request were not seen. The rows that would need an experimental API are plan events (they belong to Plan mode), the permission profiles that could protect `.isd/` or reads, and `network_proxy`; each stays Not tested or Fails without it. Keep the answer "not in v2.0.0", and let F03 decide about permission profiles.

**ADR 0002, question 7, and ADR 0003's tool names (section 9): do the runtimes accept dots in MCP tool names?** Codex does: a tool named `workspace.get` is listed, called by the model and called through `mcpServer/tool/call`, next to `workspace_get`. Claude Code is A03's. The reason ADR 0003 gives for `_` is OpenAI's function-name rule, which Codex evidently handles, but until A03 answers, `_` is still the one that works everywhere.

## Where the documents differ from what was observed

| The document says | Observed | Proposed change |
| --- | --- | --- |
| ADR 0002, section 8, and the survey: `availableDecisions` is only in the experimental schema of 0.160.1. | It is on the wire without the experimental opt-in, but absent from the stable JSON schema and present in the experimental TypeScript types, so nothing promises it stays. A command request offered `accept`, an accept with an execution-policy amendment, and `cancel`; `decline` and `acceptForSession` are missing from the offer but accepted as answers. Every command request in the fixtures was an escalation that the prompt induced, with these same three options. | Say so. Read `availableDecisions` when it is present and work without it: allow is `accept`, deny is `decline`, deny-and-stop is `cancel`. Offer no amendment, for the reason in [the amendment row of the Approvals table](#approvals) (Codex keeps it in a rules file in the user's Codex home). [ADR 0002](../adr/0002-agent-adapter-interface.md#8-approvals) decided otherwise (section 8). |
| ADR 0002, section 8: a voided request is refused with `cancel` (or a decline) and then the turn is interrupted. | `cancel` ends the turn as `interrupted` by itself, for a command and for a file change. For an MCP elicitation it does not: the request is dismissed and the turn completes. A stopped turn with a request pending was shown for a command request only. | Deny-and-stop is `cancel` alone for a command or a file change, and `cancel` followed by `turn/interrupt` for an elicitation. A stopped turn with a command request pending is `turn/interrupt` alone; for the other kinds, send `cancel` first, as before, until they are tried. [ADR 0002](../adr/0002-agent-adapter-interface.md#8-approvals) decided otherwise (section 8). |
| ADR 0002, section 8: Codex reports each cleared request with `serverRequest/resolved`. | True, and it is also sent after every answer. After an interrupt it arrives under a millisecond after `turn/completed`. | Take the end of the turn, not the notification, as the moment the request is void; accept the notification afterwards without a second event. |
| ADR 0002, section 3: stopping the process group stops the commands. | Not as the ADR means it. A `command/exec` command is not in the app-server's process group: it has a group and a session of its own. Closing the app-server's stdin or `SIGTERM` to its group ended the command, because the app-server ended it. `SIGKILL` of the group, or of the app-server alone, left it running with `init` as its parent. `turn/interrupt` alone leaves a turn's command running too. | The "stop" button, when a command item is in progress, closes the app-server's stdin and sends `SIGTERM` to its group, the sequence that was tested, and resumes the thread on the next message, which shows the turn as interrupted. An app-server that ignores `SIGTERM` or hangs was not tested: after a grace period the adapter sends `SIGKILL` and then ends the command groups its process record holds. For a crash or a `SIGKILL` of the app-server itself, the adapter must track what to end: the process record holds each command's own process group (the `commandExecution` item carries a `processId`; a scan of the app-server's descendants when an item starts finds the group too), and a starting service ends the recorded groups whose app-server is gone. It checks the group, not only its leader, because a leader can exit while the processes it started remain; and it checks the start time, so that a process ID that was reused is not ended. Unproven: whether the `processId` of a `commandExecution` item is the command's process or its group leader (the notification had not arrived when the group was killed in the one run that could have compared them), `SIGKILL` of the app-server alone for a turn's command, and Linux and Windows. [ADR 0002](../adr/0002-agent-adapter-interface.md#3-processes-environment-and-session-tokens) (section 3) finds an approved command's group by a scan after the `accept`, because `item/started` carries no `processId` for a command that asked for approval. |
| ADR 0002, section 3: after a service restart, end any runtime the previous service left. | When the service is killed, the app-server exits when its stdin closes and ends its commands: nothing is left. When the app-server is killed instead, its command stays. | Keep the process record and use it as the row above says: look for command groups, not only for app-servers. |
| ADR 0002, section 6: "Codex ends an MCP call after `tool_timeout_sec`, 60 seconds by default." | No default limit was seen: a 70 s and a 190 s call completed with nothing set. An explicit value is enforced. | Keep setting `tool_timeout_sec`, and drop "60 seconds by default" from the text. |
| ADR 0002, section 6: for "Studio configuration only", set `enabled = false` for each server the user's layer reports. | Servers stay (a plugin's and the built-in apps connector). | Switch off every server that `config/read` reports for the project folder, not only those of the user's layer, and also set `features.apps = false` and `features.plugins = false` in the thread `config`. The notice still says that the user's rules, hooks and profiles apply. Not tested: a folder the user already trusts whose own `.codex/config.toml` defines a server. |
| ADR 0002, section 6: A02 finds a way to keep a user-authorised server's secret out of what Codex persists; until then Studio passes none to Codex. | The thread `config` `env` of a server reached that server alone and was found in no file of an empty home. | Pass such secrets that way, once a signed-in home has been checked for a rules file or state database that holds them. |
| ADR 0002, section 7: `allowlist` answers Codex's per-host network approvals from the bridge's list (A02 confirms the flow). | A blocked call arrived as an ordinary command approval with no host information, and only because the prompt told the model to ask. Accepting it runs the whole command outside the sandbox. | Treat `allowlist` as unsupported for Codex (a capability flag, as for other gaps) until `network_proxy` has been tried; `off` and `on` work. Answering such a request `accept` would lift every limit of the sandbox for that command. |
| ADR 0002, sections 7 and 8: Studio does not change the user's Codex configuration, and amendments are offered only if they stay within the session. | An MCP tool approval (`mcpServer/elicitation/request`, `_meta.codex_approval_kind` `mcp_tool_call`) carries `persist: ["session", "always"]` (`mcp-no-approval-mode`), next to the amendment rule above. An `always` choice would write the approval to the user's Codex home, as an execution-policy amendment does; how a choice is sent back was not tried. | Offer no `always`, and answer `accept` without a persist choice. The bridge keeps a session approval itself. |
| ADR 0002, section 7: for Codex the working directory is protected as `workspace-write` protects it. | `.git` and `.codex` are protected; `.isd/` is writable, and reads of the data folder and token directory are allowed. | As the ADR already says for `.isd/`, prevention stays with F03; add reads outside the project to F03's list, because the token directory is readable by any command. |
| ADR 0002, section 7: Studio does not change the user's configuration. | `thread/start` with `workspace-write` writes a `trusted` entry for the folder into the user's `config.toml`. `thread/resume` and `thread/fork` wrote none in 0.160.1, with or without a setting. With the `untrusted` setting a project's own `.codex/config.toml` is not loaded unless the user already trusts the folder (`results/trust`). | Pass `projects.<project root>.trust_level = "untrusted"` in every thread `config` (`thread/start`, `thread/resume` and `thread/fork`, through one helper), and say in the notice that a project's own configuration applies only to folders the user already trusts. |
| ADR 0002, section 4: `sign_in("apiKey")` passes the key once and the adapter waits for `account/login/completed`. | Codex does not check the key, so `completed` reports success for any string; a cancelled sign-in also sends `completed`, with `success: false`. | Report the outcome from `success` and `error`; do not present an accepted key as a working one. |
| ADR 0002, section 4: `AuthStatus.raw` drops the e-mail and any other account identifier. | `account/read` also returns `workspaceRouting.chatgptAccountId`. | Name it in the scrub list next to `email`; `account.py` in the prototype does. |
| ADR 0002, section 5: send `mention` inputs only if a file path has an effect. | It has none, for a file outside the project or inside it. | Send no `mention` input; the context block carries every reference. |
| ADR 0002, section 5: mention spans are UTF-8 byte offsets. | Kept as sent, but a range past the end of the text is accepted. | Validate the ranges in the adapter. |
| Survey: an elicitation request carries a form schema. | A schema with a top-level `title`, which a generated one has, is cancelled silently. | If ISD's own server ever elicits, write the schema by hand with `$schema`, `type`, `properties` and `required` only. |
| ADR 0002, section 1: a busy service delays agent events (the trigger for moving the bridge to Rust). | CPU-bound Python code in the same process lifts the delay from 0.6 ms to about 45 ms for every event. A live turn through an idle service has a p95 of 15 ms. | Not a trigger on its own; keep long jobs out of the service's event loop (their own processes), and measure again once the real service exists. |
| Survey: plan and reasoning events map to `plan.updated`, `reasoning.delta` and `reasoning.completed`. | None arrived at effort `low` in the default mode. | Keep the mapping, mark it untested, and have the panel work without it, as the ADR already requires. |

## Not tested

- **Linux.** Needs a Linux machine with the same Codex version, the frozen service, and `bubblewrap` for Codex's sandbox. To check: the library-path restore in `child_env()`, `PR_SET_PDEATHSIG` for the child, pipes under uvicorn, process-group cleanup, and the policy table with the Linux sandbox.
- **Windows.** Needs a Windows machine, Codex's Windows sandbox, and the service's job object. To check: starting `codex.exe` rather than an npm `.cmd` shim, pipes under the Windows event loop, cleanup through the job object (there is no process group), and every preset.
- **A real launch from the Finder**, to confirm the stripped environment stands in for it.
- **`SIGKILL` of the app-server alone, for a command that a model turn started** (the group was killed in that run, the app-server alone only for `command/exec`); whether the `processId` of a `commandExecution` item is the command's process or its group leader; and the kill checks on Linux and Windows.
- **Hooks and execution policies of a project's own `.codex/` folder**, which the reason for the disabled project layer names; only a marker MCP server was seen not to load.
- **Elicitations and file changes when a turn is stopped** with the request pending; and the delay to a real panel, and the second half of the live turn in M3.
- **"Studio configuration only" in a folder the user already trusts**, when the project's own `.codex/config.toml` defines an MCP server: whether switching off every server `config/read` reports for that folder removes it.
- **Codex 0.177.0**, the newest release.
- **A signed-in user's `config.toml`** with `approvals_reviewer = "auto_review"`, and what a signed-in home keeps of a server's secret.
- **The `full` preset**, execution-policy and network amendments, permissions and user-input requests, plan and reasoning events, `network_proxy`, and a workspace approval through the service.

## Reproducing and keeping this page

The README in the prototype folder says how to run each row. This page is in `docs/agent/`, outside the MkDocs `docs_dir` (`docs/user`), like `docs/development/` and `docs/adr/`: it has no entry in `nav`, and `mkdocs build --strict` does not read it. Re-record only when a Codex update changes something this page relies on, and read the fixture diff before committing it.
