# Claude Code fixtures

Recordings of Claude Code 2.1.341 made by the A03 prototype
(`prototypes/agent/claude/`) while the isolated test configuration was signed out. No
model was called. They are the only recordings so far; phase 2 adds recordings from
real turns.

Every file was scrubbed by `prototypes/agent/claude/scrub.py` before it was written. The
scrubber replaces e-mail addresses, paths in every form (plain, resolved, URL-encoded,
JSON-escaped, relative to the home folder, and the dash-separated folder name that Claude Code builds from a
path), the user and host name, account, organisation and workspace values, tokens and keys.
Session and message UUIDs, the prefixed identifiers of records on the provider's side
(`msg_…`, `toolu_…`, `srvtoolu_…`, `req_…`) and every `request_id` are mapped to stable
placeholders, so one identifier stays one placeholder and a request still joins its
reply. Lists of what the owner has installed (skills, plugins, agents, slash commands,
output styles, MCP servers other than the stand-in) are replaced by one `<omitted>` entry:
how many there were describes the owner's set-up too. A process is named `claude`, `isd`
or `child-N`, never by its real name. A streamed text (a model's reply arrives in pieces) is
scrubbed as the one text it spells. Times are kept in UTC only; a local time, a time zone,
a locale or a login shell does not appear. Durations are kept. The values to remove are read from the
machine at run time, so no real value appears in the repository.

`tests/test_agent_fixtures_claude.py` fails if any file here contains any of those
(`scrub.file_problems`). Other tests plant one leak of each kind in a copy of these files
and check that the same check fails, and that the scrubber hides each one. A test also
checks that every message type recorded in a `*.stream.jsonl` file has a row in the event
table (`prototypes/agent/claude/event_map.py`), that the table agrees with ADR 0002
sections 9 and 11, and that an unknown message type fails. The user, host and home
checks use values of the machine that runs them, so they only catch the recording
machine's own names on that machine; `probe_signed_out` and `rescrub` run the same check
at their end.

| File | What it records |
| --- | --- |
| `discovery.json` | Discovery from a bare, Finder-like environment: not found with only the system `PATH`, found with a configured path. |
| `signed-out-auth-status.json`, `signed-out-auth-status-json-flag.json`, `signed-out-auth-status-text.txt` | `claude auth status` in its three forms, with exit codes. |
| `signed-out-print.stdin.jsonl`, `signed-out-print.stream.jsonl` | One `claude -p` stream-JSON attempt: what was sent and every line received. |
| `signed-out-no-verbose.stderr.txt` | The error when stream-JSON output is asked for without `--verbose`. |
| `signed-out-idle-control.stdin.jsonl`, `signed-out-idle-control.stream.jsonl` | Control requests on a process that has had no user message: `initialize`, `interrupt`, `mcp_status`, an unknown request. |
| `signed-out-mcp.*`, `signed-out-mcp-simple.*` | The stand-in ISD MCP server started through `--mcp-config`, with and without `CLAUDE_CODE_SIMPLE=1`: the CLI's side (`*.stream.jsonl`, `*.stdin.jsonl`) and the server's own log of what it saw (`*.standin.log.jsonl`). |
| `signed-out-sandbox-notice-with-ssh-and-aws-folders.stderr.txt` | The notice the CLI printed to stderr, with a sandbox block in the settings, on the first run in a fresh test folder and a scratch `HOME` that held empty `.ssh` and `.aws` folders. It names the credentials a sandboxed command cannot read. The second run in the same folders, and both runs where those folders did not exist, printed nothing (`signed-out-results.json`, `sandbox_notice`), so there is no file for them. |
| `signed-out-strict-mcp.json` | Which MCP servers connect when a project `.mcp.json` exists, with and without `--strict-mcp-config`. |
| `signed-out-flags.json`, `signed-out-flags-simple.json` | Which flag values the CLI accepts, rejects or only warns about, signed out. |
| `signed-out-help.txt` | `claude --help` of 2.1.341, so that claims about which flags it lists can be checked. |
| `signed-out-results.json` | The measurements and observations the report cites: `auth status` timing, discovery, the print attempt, signals on an idle process, start time, memory (with its method), the MCP stand-in run, what `claude` wrote into an empty `HOME` with and without a sandbox block, the sandbox-notice runs, and the number of times `claude` was started (`claude_starts`). |
| `replay-plumbing-results.json` | Results of `check_plumbing --record`. **Replay stand-in only**, not `claude`. |
| `standin-server-results.json` | Results of `check_standin --long --record`: the stand-in MCP server with the MCP client, no `claude`. |

The replay scenarios in `prototypes/agent/claude/replay/` are not recordings. They were
written by hand, and the prototype's README says so.
