# Claude Code prototype (A03): findings

This is the findings report for task A03 (issue #99). It tests ADR 0002's plan for Claude Code: Studio drives the user's own, unmodified `claude -p` with stream-JSON for sessions, events, approvals and MCP, using only what ADR 0001 permits. The prototype is in `prototypes/agent/claude/`; the recordings are in `tests/fixtures/agent/claude/`.

**Status: phase 1 of 2.** Everything here was found with the isolated test configuration **signed out**, so no model was called and no turn ran. Rows that need a model are marked "Waits for the sign-in". Phase 2 fills them in once the owner has signed in the test configuration.

| | |
| --- | --- |
| Claude Code tested | 2.1.341 (the native binary from the npm package) |
| Model | None yet. Phase 2 uses the cheapest Haiku. The harness names it once, as `TEST_MODEL` (`claude-haiku-5-5`) in `runtime.py`, and every session spec starts from it. `initialize.models` showed that the alias `haiku` resolves to that ID |
| Date | 2026-12-11 |
| System | macOS only. Linux and Windows are not tested |
| Real model turns so far | 0 |

## Verdict so far

No row fails, and nothing found so far breaks ADR 0001. The transport ADR 0002 describes is there: one long-lived `claude -p` process, started in its own process group, answers control requests (`initialize`, `interrupt`, `mcp_status`) on stdin before any message has been sent, starts the ISD MCP server from an owner-only `--mcp-config`, and ends cleanly on stdin close or a signal. That is evidence for the process model only. Whether the process takes several real turns, answers approvals, and survives an interrupt is a phase 2 question.

Phase 1 found twelve places where the documents and the CLI differ, or where the documents are silent on something that matters. They are listed under [Where the documents differ](#where-the-documents-differ). The four that most affect the design:

1. **A project's own `.mcp.json` server starts under `-p` with no approval** unless `--strict-mcp-config` is passed. This confirms the survey, whose MCP row already says that project `.mcp.json` servers load without asking under `-p`; the recording adds the safety point that a cloned project's server starts with no prompt and no notice. Whether Studio should always pass `--strict-mcp-config` is a [proposed design change](#where-the-documents-differ) with costs (difference 11), which ADR 0002 decides.
2. **The signed-out failure has `subtype: "success"` with `is_error: true`** (`terminal_reason: "api_error"`, `api_error: "no_credential"`). Whether other failures do too waits for the sign-in. Read `is_error`, `terminal_reason` and `api_error`, and keep handling the `error_*` subtypes.
3. **The `init` message does not arrive until the first user message does.** State before the first turn (version, models, account) comes from the `initialize` control request instead.
4. **`CLAUDE_CONFIG_DIR` does not keep `claude` out of `~/.claude`.** A sandbox start creates `$HOME/.claude/ssh` whatever the setting. This broke the test rule that nothing is written to the real `~/.claude`: one empty folder was created before it was understood. Details under [How it was tested](#how-it-was-tested).

## How it was tested

- Every start of `claude` goes through one function, `harness.guarded_environment`, and ran with `CLAUDE_CONFIG_DIR` set to an isolated test folder: the session clients, the one-shot runs, `claude --version` and `claude auth status` (both ask for their environment, which has no default) and the service stand-in's runtime. A test starts a stand-in `claude` through each of those paths and reads the environment the child received (the configuration folder, its own home, and no inherited key, token or `CLAUDE*` variable). **One thing in an earlier run of this phase was not isolated:** discovery started `claude --version` with a `PATH` and nothing else, so it had no `CLAUDE_CONFIG_DIR` and the account's own home. `--version` is not known to read or write the configuration, but that was not checked; every start of the rerun for this version of the report used the guarded environment. The one start that is not `claude`, and not in that environment, is the login-shell lookup of discovery (`login_shell_path`): it runs the account's own login shell with the real `HOME` and the Finder's `PATH`, so the shell reads its login profile files and runs whatever they run; it starts no `claude` and reads and writes no Claude Code file. The lookup of the usual install folders (`_known_locations`) only asks the file system whether each is a runnable file. The guard checks more than the path: the folder must be the one `ISD_A03_TEST_HOME` names and must carry a marker file that the harness wrote for that very folder, and it must not be, hold, lie inside or link to the real `~/.claude`, `~/.config/claude`, the `CLAUDE_CONFIG_DIR` or the `HOME` the shell started with. A mis-set or unset variable therefore fails closed. The child's environment is built from nothing: every inherited `CLAUDE*` and `ANTHROPIC*` variable is dropped (the recording says that some were, not how many, because the number describes the shell that ran the harness), and the locale and time zone are fixed (`en_US.UTF-8`, UTC) instead of inherited, so nothing the child writes can carry the machine's own.
- Nothing signed in or out, nothing read the Keychain or a credentials file, and no API key, token or cloud credential was set. No Agent SDK, no `--dangerously-skip-permissions`, no `bypassPermissions`.
- **One write into the real `~/.claude` did happen, and the CLI made it.** `~/.claude` was listed by name and time before and after the runs. During the second signed-out run, the first one that passed a settings file with a sandbox, an empty folder `~/.claude/ssh` (mode 0700) appeared, in the same second as three new folders in the test configuration. Two runs with no model, each with an empty scratch `HOME`, showed why (recorded: `signed-out-results.json`, `home_writes`; the listings of the real `~/.claude` before and after each run are **run, not recorded**, because that folder holds the owner's own files): with `CLAUDE_CONFIG_DIR` set, Claude Code 2.1.341 still creates `$HOME/.claude/ssh` when a sandbox starts. With a sandbox block in the settings the run also created an empty `$HOME/.config/anthropic`, an npm log under `$HOME/.npm/_logs`, and its MCP connection log under `$HOME/Library/Caches/claude-cli-nodejs/<project>/mcp-logs-isd/`; with no sandbox block only that last log appeared. Nothing was read from it and no existing file there changed. From then on the harness gives every child a `HOME` of its own inside the scratch folder and refuses the real one (`child_environment`), and a full rerun left the real `~/.claude` listing unchanged. The empty folder is still there for its owner to remove. See difference 12.
- Each recording was scrubbed before it was written (`scrub.py`). `tests/test_agent_fixtures_claude.py` fails if a recording, the prototype or this report contains an e-mail address, a path in any of its forms, the machine's user or host name, a prefixed identifier of a record on the provider's side (`msg_…`, `toolu_…`, `srvtoolu_…`, `req_…`), a `request_id`, an organisation or workspace value, something shaped like a token, a list of the owner's installed skills, plugins, agents, slash commands or MCP servers, a number that counts them (a recording keeps one `<omitted>` entry or none, never how many), a name that is not on a short allow-list where a recording names a process, server, client, tool, app or variable (a process is `claude`, `isd` or `child-N`), a time that is not UTC, or text that a model's reply spells in pieces (the pieces of each stream are joined and checked as one text). Those checks are shown to work: other tests plant one leak of each kind in a copy of the recordings and require the same check to fail, and require the scrubber to hide each one. The user, host and home checks use values read from the machine that runs the test, so they find the recording machine's names only on that machine; `probe_signed_out` and `rescrub` run the same check at their end, and so does `save_fixture` before it writes a file. **The checks that need to ask the machine** (the programs that run, the apps that are installed, the login shell, the time zone, the locale, and the names a person gave the computer or themselves) run only where a script that makes recordings switched them on (`ISD_A03_RECORDING_MACHINE`, set by `probe_signed_out`, `rescrub`, `save_fixture` and `save_json`), at that moment and without storing what they read. Everywhere else, including CI and the checks of the prototype's own code and notes, only the shape checks run, so the suite gives the same answer on every machine; the tests that plant a leak use fixed, made-up names. The shape checks include a UUID that is not a placeholder, and every JSON recording is scrubbed on its way out, not only the streams. **Before a push, run the whole suite once on the recording machine with `ISD_A03_RECORDING_MACHINE=1`**, because without it a program, app or computer name typed by hand into this page, a README or the code is not found (the switch is set for the length of one call in `save_fixture` and `save_json`, so a test cannot leave it on). **Known gaps of the leak check:** a one-word app name inside a longer string; a provider ID shorter than 16 characters or with no digit; a clock time with no date; a path split across two different content blocks (a split across text deltas of one block is joined and checked).
- Some plumbing checks run against a replay stand-in for `claude` (`fake_claude.py`), because no model could be called. Its scenario files were written by hand from the documentation and from the signed-out recording. A pass against the stand-in shows that the harness works. It does not show that Claude Code behaves that way, and the tables mark which evidence is which. A row's evidence is a file in `tests/fixtures/agent/claude/` (a test fails if a cited file is missing); where it is not, the row says "run, not recorded".

Results use these words: **Works**, **Works with a change** (the design needs an edit), **Fails**, **Not tested** (with the reason) and **Waits for the sign-in** (a phase 2 row). Rows add six more, each defined here: **Observed** (a fact was recorded; no document made a claim for it to pass or fail), **Observed otherwise** (what the documents say is wrong, and nothing needs to change), **Partly done** (some of the row ran; the row says which), **Replay only** (checked against the stand-in, not `claude`, so the real result waits for the sign-in), and **Works so far** and **Works for what was seen** (**Works**, with the limit of the evidence named in the row).

## Results by checklist cell

### Discovery

| Claim | Result | Evidence |
| --- | --- | --- |
| Find `claude` from a macOS app started from the Finder, which does not get the login shell's `PATH`. | **Works with a change.** With only the system `PATH`, `claude` was not found on this machine, and the login shell's `PATH` did not hold it either, because it is installed in a folder that only a set-up script adds. It was found at once with a configured path, or with the install folder on `PATH`. Studio needs a "choose `claude`" setting that is tried first, then `PATH`, the login shell's `PATH` and the usual install folders. Whether the usual folders find a normal install was not tested: this machine has none. | `discovery.json`, `signed-out-results.json` (`discovery`) |
| The npm package needs Node. | **Observed otherwise on macOS.** The package installs a native binary, and `claude --version` and `auth status` ran as that binary. When a sandbox starts, though, `claude` itself runs `npm root --global` (under Node): `npm` is on the `PATH` the harness gives it, because `claude` lives in the same folder, and an npm log folder `.npm/_logs` appears under the empty home only in the run whose settings had a sandbox block (`signed-out-results.json`, `home_writes`; the command is in npm's own log, read once in the scratch folder: **run, not recorded**). A Studio started from the Finder has no `npm` on its `PATH`, and what `claude` does then was not tested. | `discovery.json` (`native_binary`), `signed-out-results.json` (`home_writes`) |
| Read the version and refuse one outside the range. | **Works for reading the version; the refusal is unit-tested on version strings only**, because only 2.1.341 is installed. `claude --version` prints `2.1.341 (Claude Code)`, and `initialize` returns `claude_code_version`. See [the version range](#supported-version-range). | `signed-out-results.json` (`version`), `signed-out-idle-control.stream.jsonl` |
| On Windows, `claude.exe` against the npm `claude.cmd`. | **Not tested.** Needs a Windows machine with both installed. The discovery code prefers `claude.exe`. | |

#### Supported version range

Only 2.1.341 was run, and one tested version cannot set a floor. Proposed, and written in `runtime.version_problems` and `runtime.version_notice` with a unit test for each case: refuse anything that is not `2.x`; call 2.1.341 and later in `2.1` "tested"; show a "not tested" notice, and do not refuse, for every other `2.x` that is not refused. Below 2.1.292 nothing can be relied on: that release added MCP tools marked `requiresUserInteraction`, which the Approvals row needs. Feature detection should use the `capabilities` list on `initialize` and `init` (for example `interrupt_receipt_v1`, `msg_lifecycle_v1`) rather than version numbers.

### Sign-in

| Claim | Result | Evidence |
| --- | --- | --- |
| `claude auth status` while signed out. | **Works.** JSON by default, `--json` the same, `--text` plain. All three exit with 1 and write nothing to stderr. JSON has `loggedIn: false` and `authMethod: "none"`; text says "Not logged in. Run claude auth login to authenticate." It answers in about 0.06 s. The JSON also names the configuration and projects folders, so the scrubber and `auth_status()` drop those keys. | `signed-out-auth-status*.json`, `signed-out-auth-status-text.txt`, `signed-out-results.json` (`auth_status`) |
| `claude auth status` for each other `authMethod`. | **Waits for the sign-in**, for the method the owner uses. | |
| An API key and cloud credentials through the environment, confirmed by `init.apiKeySource`. | **Not tested: needs a key, which is the owner's decision because it costs money.** Signed out, `apiKeySource` is `none`. | `signed-out-print.stream.jsonl` |
| A subscription-only setup refused in the panel. | **Waits for the sign-in.** `runtime.py` treats `claude.ai` and `oauth_token` as subscription methods. The value `authMethod` takes under the owner's sign-in is recorded in phase 2 as evidence for ADR 0001's release gate, not as a decision. | |
| The key absent from `raw`, logs and fixtures. | **Not tested: needs a key, which is the owner's decision because it costs money.** No key exists in the test configuration, so there was nothing that could leak. The leak test runs over every recording and runs again over the phase 2 ones. | `test_recording_holds_nothing_private` |

### Session

| Claim | Result | Evidence |
| --- | --- | --- |
| One long-lived `claude -p` takes several stream-JSON turns. | **Waits for the sign-in.** The process starts and answers requests without a message, and stays up until stdin closes or it is signalled. Signed out, a message ends the turn at once with a "Not logged in" result and the process then waits for more input (`command_lifecycle` `cancelled`, `idle: true`). | `signed-out-print.stream.jsonl`, `signed-out-idle-control.stream.jsonl`, `signed-out-results.json` (`print_attempt`) |
| The per-turn `--resume` fallback. | **Waits for the sign-in.** `run_one_turn` is written. `--resume` with an unknown ID exits with 1 and "No conversation found with session ID", with no `init`. | `signed-out-flags.json` |
| Every behaviour-relevant flag explicit. | **Works.** `SessionSpec` has a field for each flag in [the flag list](#flags-studio-would-pass) that the list does not mark "Not used" (those three go through `extra`), and a test reads the list from this page, sets every field, and checks that each flag is in the argument list, that none is a bypass flag and that no argument is a prompt. Each flag was checked against `--help` (see the list for the two that are not in it). | `tests/test_agent_fixtures_claude.py`, `signed-out-flags.json`, `signed-out-help.txt` |
| The whole suite again with `CLAUDE_CODE_SIMPLE=1`. | **Partly done.** The MCP run and a flag subset were repeated signed out. The turn rows wait for the sign-in. See the `CLAUDE_CODE_SIMPLE=1` results below. | `signed-out-mcp-simple.*`, `signed-out-flags-simple.json` |

### MCP

| Claim | Result | Evidence |
| --- | --- | --- |
| ISD's server reads the token file named in an owner-only `--mcp-config`. | **Works.** `claude` started the server before any message was sent: the first `mcp_status` request said `pending` and the second, sent 0.25 s of sleeping later, said `connected` (N=1; the time each request took is not counted, and the `CLAUDE_CODE_SIMPLE=1` run needed one more request). The server read the token from the file its entry's `env` named. The token was not in `claude`'s command line, its path was not either (only the `--mcp-config` path was), and the token was not in the server's environment. The config and token files were mode 0600. | `signed-out-mcp.standin.log.jsonl`, `signed-out-mcp.stream.jsonl`, `signed-out-results.json` (`mcp_standin`) |
| The server's environment. | **Observed.** `claude` hands the server its own `CLAUDE_*` variables (`CLAUDE_CONFIG_DIR`, `CLAUDE_PROJECT_DIR`, `CLAUDE_CODE_SESSION_ID`, a messaging socket and token) plus `HOME`, `PATH`, `LANG`, `TMPDIR`. The messaging token is a `claude` internal, not Studio's. `claude` ends the server with SIGINT at exit. | `signed-out-mcp.standin.log.jsonl` |
| `--allowedTools "mcp__isd__*"` in each preset, `dontAsk` included. | **Waits for the sign-in.** | |
| A dot in a tool name. | **Works.** The server's `workspace.get` connects and `tools/list` keeps the dot, but the model sees `mcp__isd__workspace_get`. No change is needed, because ADR 0003 already names its tools with `_`. See [open question 7](#adr-0002-open-questions). | `signed-out-mcp.stream.jsonl`, `signed-out-mcp.standin.log.jsonl` |
| A call longer than 60 s. | **Waits for the sign-in.** The stand-in's 65 s tool, with 64 progress notifications, works with the MCP client alone. | `standin-server-results.json` |
| A permission prompt unanswered for more than 30 minutes, with progress, and `MCP_TOOL_TIMEOUT` set. | **Waits for the sign-in.** One real turn must wait that long. | |
| The prompt result without `structuredContent`. | **Waits for the sign-in.** The stand-in returns one JSON text block and no structured content, as the docs ask. Whether `claude` accepts it is not known. | `standin-server-results.json` |
| `--strict-mcp-config` on and off. | **Works. This confirms the survey** (its MCP row says project `.mcp.json` servers load without asking under `-p`) **and shows what that means.** Off, a project `.mcp.json` server connects under `-p` with no approval and no prompt, as scope `project`, with or without `user` among the setting sources. On, only the `isd` server connects. A cloned project can carry such a file, so a server it names would start on every session. Always passing the flag is a [proposed design change](#where-the-documents-differ) (difference 11). | `signed-out-strict-mcp.json`, `signed-out-results.json` (`strict_mcp`) |

### Context

| Claim | Result | Evidence |
| --- | --- | --- |
| Text and image blocks with the same context block. | **Waits for the sign-in.** | |
| A reference fetched through `workspace_get`. | **Waits for the sign-in.** The stand-in server has the tool; the model is what is missing. | |

### Events

| Claim | Result | Evidence |
| --- | --- | --- |
| Every message type seen maps to an ADR 0002 event kind or `provider`. | **Works for what was seen.** The table in `event_map.py` covers every type in the signed-out recordings and every type the documentation lists. The prototype's mapper **raises** on a message, content block or stream event with no row, where the product would emit a `provider` event (ADR 0002 section 9), so that a new type in a Claude Code update is noticed and not hidden; a test plants each kind of unknown type. The mapping agrees with ADR 0002 section 9 (it never produces `input.sent`, `input.held`, `input.withdrawn`, `session.configured`, `approval.resolved` or the `runtime-config` notice, which the core emits, and never `approval.requested`, which the client cannot answer) and section 11 (every stream event and progress message becomes a delta kind, which the store leaves out), and the tests read both sections from the ADR. Real turns add the tool, thinking and partial-message types in phase 2. | `test_every_recorded_message_type_is_in_the_table`, `signed-out-print.stream.jsonl` |
| Scrubbed fixtures, free of paths, e-mails and tokens. | **Works.** | `tests/fixtures/agent/claude/` |
| Partial messages, thinking and tool progress. | **Waits for the sign-in.** | |
| Turn correlation through `--replay-user-messages`. | **Works with a change.** Without that flag, `claude` writes `command_lifecycle` messages whose `command_uuid` is the `uuid` Studio put on its message: `queued`, `started`, and a final state (`cancelled` with `idle: true` here). `init` also lists `user_message_uuids`. See difference 1. `event_map.py` follows ADR 0002 as written: the replayed message starts the turn and `command_lifecycle` is a `provider` event. Whether a merged turn carries several IDs waits for the sign-in. | `signed-out-print.stream.jsonl`, `signed-out-print.stdin.jsonl` |
| Every message has a timestamp. | **Works with a change: not every message has one, and not every one has the same field.** `command_lifecycle`, `system/init`, `system/status` and `result` messages carry `written_at`; `assistant` and `user` messages carry `timestamp` instead (both ISO times to the millisecond, runtime side); the ten `control_response` lines in the recordings carry neither. Phase 2 measures the delay from runtime to the relay's consumer from `written_at` where it exists and from `timestamp` otherwise, and does not measure control responses; the panel is another process, so the figure is a bound on the part before it. | `signed-out-print.stream.jsonl`, `signed-out-idle-control.stream.jsonl` |

### Approvals

All rows wait for the sign-in: `permission_prompt` allow, allow with `updatedInput`, deny; whether the model can call `permission_prompt` directly; an MCP tool marked as requiring user interaction; rule denials in `result.permission_denials`; a request made void by a stopped turn and by a service restart; session approvals; a user `PermissionRequest` hook; a workspace approval.

Two things are settled. The stand-in `permission_prompt` returns the documented allow and deny shapes, and the broker in the harness answers every prompt and denies when it has no answer (`standin-server-results.json`). And **`permission_prompt` is not in the model's tool list**: the `init` message listed `mcp__isd__workspace_get`, `workspace_slow` and `workspace_state` and not `mcp__isd__permission_prompt`, although `mcp_status` shows the server offering it (`signed-out-mcp.stream.jsonl`, `signed-out-results.json` under `mcp_standin`). That points to the model being unable to call it directly, which would make ADR 0002's "match each prompt to a pending `tool_use`" safeguard unnecessary. **It rests on `init.tools` in two signed-out runs** (`signed-out-mcp.stream.jsonl` and `signed-out-mcp-simple.stream.jsonl`) and not on a model that was asked to call the tool, so the safeguard must stay in the ADR until phase 2 has done that.

### Interrupt and recovery

| Claim | Result | Evidence |
| --- | --- | --- |
| The documented interrupt request. | **Works while idle; waits for the sign-in during a tool call.** `{"subtype": "interrupt"}` gets a response with `still_queued: []`; `"cancel_queued": true` adds `cancelled`. An unknown subtype gets `error_code: "unsupported_request"`. | `signed-out-idle-control.*` |
| SIGINT. | **Observed before any message was sent (N=1 per signal): it ends the process** (exit 0 in 0.3 s). SIGTERM gives exit 143, SIGHUP 129, and closing stdin exit 0 in about 0.3 s. The group was gone afterwards in every case. Whether SIGINT ends only the turn during a turn, which is what the documents say it does, waits for the sign-in. | `signed-out-results.json` (`signals_idle`) |
| The process keeps reading stdin after an interrupt. | **Replay only.** True of the stand-in, which was written to behave as the documents say. Waits for the sign-in. | `replay-plumbing-results.json` |
| A message held during a turn (per-turn fallback). | **Waits for the sign-in.** | |
| SIGKILL the service mid-turn: no runtime survives, nothing is appended afterwards. | **Replay only, and it shows the hazard.** With the harness standing in for the service, SIGKILL on the service leaves the runtime's process group alive. A stand-in runtime that keeps running after stdin closes outlives the service, and one that exits at EOF still leaves the commands it started running. `recovery.py` records each runtime's group and ends orphans by group when the service starts; after that nothing was appended. The real service needs the same registry (and, on Linux, `PR_SET_PDEATHSIG`, which is not tested). The real `claude` exits when stdin closes (`signed-out-results.json`, `signals_idle`). Whether a command it starts stays in its group, and survives it, waits for the sign-in. | `replay-plumbing-results.json` |
| Then `--resume` and `--fork-session`. | **Waits for the sign-in.** | |
| asyncio's `wait()` after the leader is killed. | **Observed, replay only.** If a descendant holds the runtime's inherited pipes, `wait()` does not return. The client reaps the group, not just the leader, and the harness detaches its own children's stdio. | `replay-plumbing-results.json` |

### Policy

All rows wait for the sign-in: each preset with and without a user allow rule `Bash(*)`, an allow rule that approves the unsandboxed retry of a blocked command, a user `Edit` allow rule and a user `PermissionRequest` hook; a write inside and outside the project, a write into `.isd/`, a network call, a read of the Studio data folder and of the token directory; "Studio configuration only"; each preset on native Windows without the sandbox.

What phase 1 settled:

- `session_files.policy_settings` builds three presets: `read-only` (`dontAsk`), `ask` (`default`) and `project` (`acceptEdits`). Each sets `sandbox.enabled` and `sandbox.failIfUnavailable`, the two `block…OutsideWorkingDirectories` permission settings, a denied write into `.isd/`, and denied reads of the token and data folders. `read-only` also denies `Edit` and sandboxed writes to the project; `project` sets `autoAllowBashIfSandboxed`. Every key was checked against the settings reference.
- **`full` (bypass) is not built**, because the task forbids `bypassPermissions`. Row: **Not tested: forbidden by the task's limits.**
- `--settings` with a sandbox block turns the sandbox on (`init.sandbox_enabled: true`; `signed-out-mcp.stream.jsonl`). A settings file that configures the sandbox but fails validation makes `claude` refuse to start (exit 1, "sandbox required but unavailable"; cases `settings sandbox file` and `settings broken file` in `signed-out-flags.json`). That is the behaviour `failIfUnavailable` needs, though the message names the sandbox and not the file.
- **Other settings mistakes are silent.** A file with a wrong-typed `permissions` value or an unknown key starts normally with nothing on stderr (cases `settings permissions only, wrong type` and `settings unknown key` in `signed-out-flags.json`). Whether the rules in it apply waits for the sign-in. Studio must validate its own settings file against its own schema before it writes it.
- A JSON string in place of a file name is read as a file name ("Settings file not found"; case `settings invalid json string`).
- With a sandbox block in the settings, `claude` printed a notice to stderr that sandboxed commands cannot read "SSH, AWS credentials" by default, and how to allow one. Four runs in two fresh test folders, each with its own scratch `HOME` (`signed-out-results.json`, `sandbox_notice`; each variant ran twice in the same folders): with empty `.ssh` and `.aws` folders in that `HOME`, the first run printed the notice (`signed-out-sandbox-notice-with-ssh-and-aws-folders.stderr.txt`) and the second run in the same folders did not; without those folders, neither run printed anything. So the list in the notice follows which credential folders exist in `HOME`, and it is printed once per configuration folder and `HOME`. The earlier notice, which came from the owner's own home, is not kept, because it described that home.

### Platform and timing

| Claim | Result | Evidence |
| --- | --- | --- |
| Pipes under uvicorn on macOS. | **Replay only.** Replay stand-in → pipe → asyncio → uvicorn SSE → consumer, 3000 lines. Delay from `written_at` to the consumer's read: median 0.6 ms, p95 1.1 ms, p99 1.2 ms, max 1.5 ms. `written_at` has a resolution of 1 ms, so figures near 1 ms say "within the clock's resolution". The consumer ran in the same process, and on the same event loop host, as the server, so this shows that the relay keeps up with a stand-in's output; it is not the delay to the panel, which is another process (a browser). | `replay-plumbing-results.json` |
| Pipes under uvicorn with the real runtime; p95 delay from runtime to panel. | **Waits for the sign-in.** Phase 2 measures from `written_at` where a message has it and from `timestamp` otherwise, as the Events row says. | |
| Process-group cleanup when the window closes. | **Works on macOS for an idle `claude` with no children; replay only with children; waits for the sign-in** for the commands a real turn starts. Each signal and EOF case ended the whole group, and `stop()` ends the group even when the leader is gone. `killpg` answers `EPERM`, not `ESRCH`, when only zombies remain, so liveness is read from `ps` and zombies are ignored. | `replay-plumbing-results.json`, `signed-out-results.json` (`signals_idle`) |
| Linux, including the frozen service's library path and `PR_SET_PDEATHSIG`. | **Not tested.** Needs a Linux machine and a CI job. | |
| Windows, including the process tree and Ctrl+C. | **Not tested.** Needs a Windows machine with `claude.exe` and the npm `claude.cmd`. The prototype's process-group code is POSIX only. | |

### Terms

**Works so far.** The prototype used only the user's installed `claude` as a subprocess. It bundled nothing, used no Agent SDK, signed nothing in or out, and held no credential. Which sign-in the owner uses in phase 2 decides the rest, and it feeds ADR 0001's release gate.

## Measurements

macOS, Claude Code 2.1.341, signed out, no model turn. Each row says what its method can and cannot show.

| What | Value | N | Method and limits | Evidence |
| --- | --- | --- | --- | --- |
| Spawn to the `initialize` response | median 0.094 s, p95 0.099 s (nearest rank), max 0.101 s | 20 | The clock starts before the spawn and stops when the response is read, so it includes `exec` and start-up. 20 consecutive starts, none discarded. | `signed-out-results.json` (`start_time`) |
| `claude -p` signed out: one message to exit 1 | 1.65 s | 1 | One run, so no spread; it includes the start-up that the row above measures. | `signed-out-results.json` (`print_attempt`) |
| Memory of an idle `claude` group | sum of resident set sizes: median 151.8 MB, max 152.2 MB | 20 | `ps` resident size added up over the process group. A resident size counts every page the process has mapped, including pages that processes share (system libraries, the runtime binary), and the sum counts such pages once in each process. It is an upper bound on what the group costs, not the cost of a session, and it does not say how much memory the machine loses. | `signed-out-results.json` (`start_time`) |
| `claude` plus the Python stand-in MCP server | sum of resident set sizes: 241.2 MB | 1 | The same method, so the same limits. The stand-in is a Python process with the whole MCP library, so the real `isd-runtime mcp` process will differ. | `signed-out-results.json` (`mcp_standin`) |
| MCP server connected | at the second status request (the first said `pending`), after 0.25 s of waiting between requests; the third request, 0.5 s, in the `CLAUDE_CODE_SIMPLE=1` run | 1 each | The status was polled with a 0.25 s sleep between requests, so the time is that coarse, and each request's own time is not in it. | `signed-out-results.json` (`mcp_standin`, `mcp_standin-simple`) |
| Exit after stdin closed | 0.28 s | 1 | One run. | `signed-out-results.json` (`signals_idle`) |
| Interrupt request to the end of the interrupted turn | 2 ms | 1 | **Replay stand-in only**, not `claude`. The stand-in answers at once by construction, so this is the client's own overhead and says nothing about how fast `claude` stops. | `replay-plumbing-results.json` |
| Relay delay, p95 | 1.1 ms | 3000 | **Replay stand-in only.** `written_at` has 1 ms resolution, and the consumer shared a process with the server, so this is not the delay to the panel. | `replay-plumbing-results.json` |

The memory figure is the cost of one process group as far as a resident-size sum can say; it is not an exact one. ADR 0002 did not ask A03 to measure memory, but the figure bears on the cost of one process per session (section 3). Memory during a turn waits for the sign-in.

## Transport: long-lived process or per turn

**Recommendation for now: the long-lived process, with the per-turn fallback kept.** In favour: the process is ready in about 0.1 s (p95 0.099 s, N=20), a control request needs no message, `mcp_status` and `get_context_usage` work between turns, `initialize` gives the model list and account without spending a turn, and `capabilities` names the features present. Against: nothing found yet, but the main risks (a message during a turn, SIGINT during a tool call, a held message, resume after SIGKILL) were not tried. ADR 0002 section 10 decides on the phase 2 results. The harness uses one code path for both, `run_one_turn` being the same client started with `--resume`.

## ADR 0002 open questions

**Question 7: do the runtimes accept dots in MCP tool names?** For Claude Code: the server connects, and `tools/list` keeps the dotted name, but the model-facing name replaces the dot with an underscore (`mcp__isd__workspace_get`). A call through the dotted name, and a collision between `workspace.get` and a `workspace_get` on the same server, wait for the sign-in. Keeping `_` in Studio's names, as ADR 0003 already does, avoids the question.

**Question 8: how is the Claude API key kept from the commands the agent runs?** Not tested: needs the owner's decision, because it costs money. A test needs an API key in `claude`'s environment, and the task forbids setting one. What was checked is the documentation for ADR 0002's third way, a `sandbox.credentials.envVars` entry with `mode: "deny"`: the sandboxing page says `claude` enforces it independently of the filesystem layer, and `claude` reads settings passed with `--settings`, which Studio controls. It covers sandboxed Bash commands only. The same page says `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB` strips credentials from all subprocesses, which is ADR 0002's first way. Signed out, passing a sandbox block printed, once in each test folder and only where `.ssh` and `.aws` folders existed in `HOME`, a notice about SSH and AWS credentials, which shows that `claude` has a default list of hidden credential files; it says nothing about environment variables.

## Where the documents differ

| # | The document says | Observed | Proposed change |
| --- | --- | --- | --- |
| 1 | ADR 0002 section 9: the adapter passes `--replay-user-messages` and starts a turn when its message comes back. | `command_lifecycle` messages with `command_uuid` equal to the message's `uuid` arrive without the flag, and `init` has `user_message_uuids`. | Use `command_lifecycle` as the first source of turn correlation, with the replayed message as the fallback. Confirm merged turns in phase 2. |
| 2 | `agent-runtimes.md`, Events: `turn.ended` comes from `result` with `subtype` `success` or `error_*`. | The signed-out failure (`no_credential`) has `subtype: "success"`, `is_error: true`, `terminal_reason: "api_error"` and `api_error: "no_credential"`. Other failures were not seen. | Read `is_error`, `terminal_reason` and `api_error`, never `subtype` alone, and keep handling the `error_*` subtypes. The prototype's mapper gives one `error` for this failure, from the CLI's own message, and none from `result`. |
| 3 | `agent-runtimes.md`: `session.state` comes from `system`/`init`. | `init` is written with the first user message, not at start. | Take state before the first turn from `initialize` (`claude_code_version`, `models`, `account`, `current_permission_mode`, `sandbox_enabled`). `list_models` can come from `initialize.models` (with `resolvedModel` and `supportedEffortLevels`) and need not be a fixed list. |
| 4 | `agent-runtimes.md` and the CLI reference name `--permission-mode default`. | `--help` lists `manual` and not `default`. Both are accepted and both report `permissionMode: "default"`; an invalid value fails before start. | Pass `default`, and check `init.permissionMode`. |
| 5 | The CLI reference lists `--permission-prompt-tool` and `--max-turns`; `agent-runtimes.md` passes the first. | `--help` has neither as its own entry (it mentions the first only under `--permission-prompts`). Both are accepted. | None. Note that a flag can be missing from `--help` and still work, so the check is the CLI reference plus a startup self-test. |
| 6 | Neither ADR 0002 nor `agent-runtimes.md` mentions `--permission-prompts host\|none`. | It is a documented flag. `host` (the default) sends prompts to the host or the prompt tool; `none` denies anything that would prompt. | Pass `--permission-prompts host` explicitly with the prompt tool, so a changed default cannot change the behaviour. Test `none` as the `read-only` preset's backstop in phase 2. |
| 7 | `agent-runtimes.md` passes Studio's instructions with `--append-system-prompt`. | `--system-prompt-snapshot` is `on` by default: the first request's prompt, including `--append-system-prompt`, is recorded and reused on every later request and resume. | Test in phase 2 whether a changed appended prompt is ignored on `--resume`. If it is, pass `--system-prompt-snapshot off`. |
| 8 | `agent-runtimes.md` passes `--model` and `--effort` from the session's configuration and does not say what a bad value does. | A bad `--effort` only prints a warning and runs at the default; `ultracode` is accepted though `--help` does not list it. A bad `--model` is not refused at start (`init.model` echoes it, stderr notes `unrecognized_model`). | Validate both against `initialize.models` before they are passed. |
| 9 | ADR 0002 section 10: `--bare` and `CLAUDE_CODE_SIMPLE` skip hooks, skills and discovered MCP servers. | Confirmed in part: see the `CLAUDE_CODE_SIMPLE=1` results below. | None to the text; add that `--settings` and `--mcp-config` still apply. |
| 10 | ADR 0002 section 10: A03 tries the interrupt request first and SIGINT second. | Before any message was sent, SIGINT ended the process (N=1). | Treat SIGINT as "stop the process", and recover with `--resume`, unless phase 2 shows otherwise during a tool call. |
| 11 | `agent-runtimes.md`: `--strict-mcp-config` unless `use_runtime_config`; project `.mcp.json` servers load without asking under `-p`. | Confirmed: with `--setting-sources project,local` and no `--strict-mcp-config`, a server in the project's `.mcp.json` connected under `-p` without an approval. A cloned project can carry such a file. | No change to the documents. **Proposed design change, for ADR 0002 to decide:** always pass `--strict-mcp-config`, and with `use_runtime_config` write the servers the person chose into the `--mcp-config` file by name instead of letting `claude` discover them. Costs: Studio would have to read the user's MCP configuration, whose `env` and headers often hold secrets, to copy it; and servers that the person approved in `claude` for this project would stop loading until chosen in Studio. |
| 12 | The documents do not say where `claude` writes. Setting `CLAUDE_CONFIG_DIR` looks like enough to keep it out of `~/.claude`. | `claude` also writes under `$HOME`. With a sandbox block in the settings: an empty `$HOME/.claude/ssh`, an empty `$HOME/.config/anthropic`, an npm log in `$HOME/.npm/_logs` (it runs `npm root --global`), and its MCP connection log under `$HOME/Library/Caches/claude-cli-nodejs/<project>/mcp-logs-isd/`. Without a sandbox block, only the MCP log. (Two runs, each from an empty `HOME`: `signed-out-results.json`, `home_writes`.) | In tests, give each child its own `HOME`. In the product the child inherits the person's `HOME`, so these writes land in the person's own home folder. Only the empty `~/.claude/ssh` is inside `~/.claude`, and only when a sandbox starts. The write that matters for the product is the per-project MCP connection log in the person's cache folder (`Library/Caches/claude-cli-nodejs/<project>/mcp-logs-isd/` under their home, one folder per project, named from the project's path), which appeared with and without a sandbox block; the documents should mention it, and a Studio that cleans up after itself should know it is there. A `HOME` of its own may change where the credentials are found, which phase 2 must check before it depends on it. |

### `CLAUDE_CODE_SIMPLE=1`

Signed out, with `CLAUDE_CODE_SIMPLE=1`: the built-in tools in `init` fall from 25 to 6 in the MCP run (`Bash`, `Edit`, `Read` and three MCP-resource tools; `signed-out-mcp.stream.jsonl` against `signed-out-mcp-simple.stream.jsonl`), and from 23 to 3 with `--bare` alone (`signed-out-flags.json`, case `bare`). `--mcp-config` still connects the `isd` server and its tools reach the list. `--settings` still applies (`sandbox_enabled: true`). The messaging socket and token that `claude` normally hands to MCP servers are not passed (`signed-out-mcp-simple.standin.log.jsonl`). `init` still reports skills, plugins and slash commands under `CLAUDE_CODE_SIMPLE=1`, and `any_skills`, `any_plugins` and `any_slash_commands` are true in every case of both flag matrices, `bare` included. The test configuration holds none of its own, so these are what `claude` carries itself; the recordings do not show whether either switch skips skills, as ADR 0002 section 10 says, and that bears on that section. Hooks, `CLAUDE.md` and discovered servers were not tested without a model.

## Flags Studio would pass

Each was started once signed out (`signed-out-flags.json`) and checked against `claude --help` of 2.1.341 (`signed-out-help.txt`), apart from the two marked.

| Flag | Why | Result |
| --- | --- | --- |
| `-p`, `--input-format stream-json`, `--output-format stream-json` | The transport. | Needs `--verbose`: without it `claude` exits with 1 and "requires --verbose". |
| `--verbose` | Required by the above. | Works. |
| `--include-partial-messages` | `stream_event` deltas. | Accepted. Output waits. |
| `--replay-user-messages` | Turn correlation. | Accepted. Output waits. |
| `--permission-mode` | The preset. | See difference 4. |
| `--permission-prompt-tool` (not its own entry in `--help`) | The ISD prompt tool. | Accepted. |
| `--permission-prompts` | Who answers prompts. | Accepted. |
| `--settings <file>` | Sandbox and rules. | Works. See Policy. |
| `--setting-sources project,local` | Leave out the user's settings. | Accepted; an invalid source is an error. |
| `--mcp-config <file>`, `--strict-mcp-config` | The `isd` server only. | Works. |
| `--allowedTools`, `--disallowedTools` | Tool rules. | Accepted. Effect waits. |
| `--append-system-prompt` | Studio's instructions. | Accepted. See difference 7. |
| `--add-dir` | Extra folders. | Accepted. |
| `--session-id`, `--resume`, `--fork-session` | Identity and recovery. | `--session-id` needs a UUID; an unknown `--resume` is an error; `--fork-session` without `--resume` is silently accepted. |
| `--model`, `--effort` | Per session. | See difference 8. |
| `--include-hook-events` | Hook messages as events. | Accepted. |
| `--no-session-persistence` | Not used. | Accepted. |
| `--max-budget-usd` | Not used. | Accepted. |
| `--max-turns` (not in `--help`) | Not used. | Accepted. |

Never passed: `--dangerously-skip-permissions` and `--allow-dangerously-skip-permissions` (the task forbids them), and `--bare` (it turns off the user's hooks, skills and discovered servers; see ADR 0002 section 10 and the simple-mode results). Flags that appear in `--help` and not in ADR 0002: `--permission-prompts`, `--restricted`, `--safe-mode`, `--system-prompt-snapshot`, `--exclude-dynamic-system-prompt-sections`, `--fallback-model`, `--forward-subagent-text`, `--tools`, `--name`.

## What phase 2 needs

About **48 real turns on the cheapest Haiku**, plus a reserve of 6 for re-recording, so at most 54 and under the cap of about 60. One-line prompts, each run once and recorded, then the tests run against the recording. The turns run only in fake project folders. Two of them wait a long time: the unanswered permission prompt (more than 30 minutes of wall clock) and the 75 s tool.

| Cell | Turns | What |
| --- | --- | --- |
| Session | 5 | Two turns in one process; `--resume` in a new process; `--fork-session`; `--session-id`. |
| Events | 3 | Partial messages and thinking; tool progress with the slow tool; two queued messages. |
| MCP | 8 | A state call; a dotted-name call; the 75 s tool; the unanswered prompt; `mcp__isd__*` allowed in `dontAsk`; `--strict-mcp-config` off; two under `CLAUDE_CODE_SIMPLE=1`. |
| Context | 2 | Text with an image; a `workspace_get` fetch. |
| Approvals | 11 | Allow; allow with `updatedInput`; deny; a model asked to call `permission_prompt`; an interaction-marked tool; void by a stopped turn; void by a restart; a session approval; a `PermissionRequest` hook; `permission_denials`; a workspace approval. |
| Interrupt and recovery | 7 | The interrupt request and SIGINT during a tool call; a held message; SIGKILL the service then `--resume` and `--fork-session`. |
| Policy | 12 | Each preset with and without `Bash(*)` (six); the unsandboxed retry rule (two); the `Edit` rule (two); a `PermissionRequest` hook (one); "Studio configuration only" (one). |
| Sign-in | 0 | Read from the first turn's `init.apiKeySource` and `claude auth status`. |

Phase 2 uses the user-level rules a row needs in the test configuration's `settings.json`, never the real one. The first turn also confirms that `TEST_MODEL` runs, because a bad model name is only found on the first request. Only `runtime.py` names a model (a test scans the other files); the flag matrix feeds `--model` the aliases listed in `MODEL_ALIASES` only to see what the CLI accepts, and no turn runs on them.

## Not tested

- **Linux:** needs a Linux machine, for the frozen service's library path and `PR_SET_PDEATHSIG`, and a CI job.
- **Windows:** needs a Windows machine with `claude.exe` and the npm `claude.cmd`, for process-tree cleanup, Ctrl+C and each preset without the sandbox.
- **API key and cloud credentials:** needs the owner's decision, because it costs money.
- **`full` preset:** forbidden by the task's limits.
