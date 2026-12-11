# A02: Codex through `codex app-server`

A working prototype that drives the user's installed Codex the way ADR 0002 says Studio will, and a script for each cell of the A02 column in [What A02 and A03 must prove](../../../docs/development/agent-runtimes.md#what-a02-and-a03-must-prove). The results are in [the findings](../../../docs/agent/codex-prototype.md). Nothing here is part of the product: `src/`, `apps/` and `packaging/` do not import it, and it adds no dependency.

## What is here

| File | What it is |
| --- | --- |
| `codex_proto/rpc.py` | The JSON-RPC client. Starts `codex app-server --listen stdio://` in its own process group, records every message, and refuses any method that is not on its allow-list. |
| `codex_proto/discovery.py` | Finds `codex` (PATH, login shell, well-known folders), reads and checks its version, builds the child environment. |
| `codex_proto/session.py`, `scenario.py` | Thread parameters for `thread/start`, `thread/resume` and `thread/fork` (one helper puts Studio's settings and the trust entry on all three), "Studio configuration only", the turn runner, and the per-scenario set-up (fake project, approval answers, ISD stub). |
| `codex_proto/approvals.py` | A scripted answerer for server requests. When in doubt it declines. |
| `codex_proto/events.py` | The table that maps every Codex notification and server request to an ADR 0002 event kind or to `provider`. |
| `codex_proto/account.py` | `AuthStatus` from `account/read`, with the e-mail and every account identifier dropped. |
| `codex_proto/relay.py` | An asyncio and SSE relay under uvicorn, used to measure the delay from runtime to consumer. |
| `codex_proto/env.py` | Where the prototype works: the scratch folder, the test home and the checks on it, the one model constant. |
| `codex_proto/names.py` | The names a committed file may carry (`codex`, `isd`, the stand-in servers) and the `child-N` labels for every other process. |
| `codex_proto/scrub.py`, `scrub_recordings.py` | Turn the raw recordings and the results files into the committed fixtures, and check what was written. |
| `stub_isd_mcp.py` | A stand-in for ISD's stdio MCP server. Reads the token file named by `ISD_STUDIO_SESSION_TOKEN_FILE`, logs what reached it, has a tool with a dot in its name and a tool that sleeps. |
| `row_NN_*.py` | One script per checklist row. |

The harness uses the standard library and the packages already in `uv.lock` (`mcp`, `fastapi`, `uvicorn`), and its syntax runs on Python 3.11.

## Safety rules the code enforces

- **Cheapest model.** Every real turn uses `MODEL` in `codex_proto/env.py` at reasoning effort `low`, with a one-line prompt. `A02_MODEL` may be set, but `env.model()` refuses any other value. The table below says how many turns each script starts.
- **Fake projects only.** Turns run in small throw-away git repositories under the scratch folder. No `danger-full-access`, no setting that lets a command run outside the sandbox unasked. "Outside the project" is a sibling folder in the scratch folder.
- **Your Codex home is not touched by the client.** The client never opens a file under it. Codex itself writes its logs and state there on every start, and a thread record when a non-ephemeral thread runs, as it does for any client; the table says which scripts do that.
- **Sign-in methods run only in a marked test home.** `account/login/start`, `account/login/cancel` and `account/logout` raise `GuardError` unless the client was started with `CODEX_HOME` set to the folder named by `A02_TEST_CODEX_HOME` *and* that folder is a test home the harness itself made. `env.test_home()` writes a marker file (`.a02-test-home`) into the folder on first use, and only when the folder is empty or already carries the marker. It refuses a folder that is not empty and unmarked, and a path that resolves to the default Codex home (`~/.codex`), to the `CODEX_HOME` the shell started with, or to a folder inside or around either (links are resolved first). The sign-in row never completes a sign-in and never enters credentials; the API key it passes is an obviously fake string. The tests in `tests/test_agent_fixtures_codex.py` cover each refusal.
- **No credential file is read.** The only code that looks into a Codex home for content is the secret check of `row_04_mcp.py` (`scan_for_marker`), and it runs in the test home. It never opens a file whose name looks like a credential (`auth`, `token`, `secret`, `credential`, `cookie`, key files) and counts those as skipped. It does not use `grep`.
- **Studio's settings go per process or per thread** (`-c`, the `config` of `thread/start`, `thread/resume` and `thread/fork`), never into a user configuration file. Every one of those calls sets `projects.<folder>.trust_level` to `untrusted` through one helper (`trust_entry` in `session.py`). `row_12_trust.py` checks what each call does with and without it.
- **Studio configuration only is the default of `start_scenario`.** It switches off every MCP server of the user's own configuration (`mcp_servers.<name>.enabled = false` for each name `config/read` returns) and the apps and plugins features, for that thread only. The committed recordings were made before this default, with the owner's servers available (names scrubbed); see the findings page.
- **No experimental API.** `initialize` is sent without capabilities, and the client asserts it.

## What each script costs and touches

Turns are model turns that reach the model, for one run of all parts. "Writes in the user's Codex home" is what Codex itself writes there beyond its logs and state files.

| Script | Model turns | Writes in the user's Codex home | Test home | Depends on |
| --- | --- | --- | --- | --- |
| `row_01_discovery.py` | 0 | nothing | no | |
| `row_02_signin.py` | 0 | nothing (it reads `account/read` of the signed-in home, with no turn) | yes: sign-in methods, a fake API key | `A02_TEST_CODEX_HOME` |
| `row_03_session.py` | 3 | the records of its stored threads | no | |
| `row_04_mcp.py` | 7 | nothing; its other threads are ephemeral. It starts the MCP servers of the user's own configuration once, to count which run | `secret` only | `fork` reads `results/session.json` from `row_03_session.py` |
| `row_05_context.py` | 5 | nothing | no | |
| `row_06_events.py` | 3, one with an invalid model id that costs nothing | nothing | no | `map` reads the recordings of the other rows |
| `row_07_approvals.py` | 10 | nothing | no | `recorded` reads recordings |
| `row_08_interrupt.py` | 3 | one thread record (`sigkill`, through `row_08_child.py`) | no | `row_08_child.py` |
| `row_09_policy.py` | 4 | nothing | no | |
| `row_10_timing.py` | 1 | nothing | no | `relay` reads the `timing-live` recording |
| `row_11_terms.py` | 0 | nothing | no | the recordings of every row |
| `row_12_trust.py` | 0: it starts four turns in the signed-out test home, which end at the service with a 401 | nothing | yes, only | |
| `row_13_killgroup.py` | 0: `command/exec` runs a command without a model. The part `turn` (named on its own, never part of a plain run) is 1, on an ephemeral thread in the user's own Codex home, because a turn needs a signed-in account | nothing | yes, except `turn` | |
| `scrub_recordings.py` | 0 | nothing | no | the raw recordings and results of every row |

A full run is 36 model turns, 37 with `row_13_killgroup.py turn`. A `workspace-write` thread makes Codex add a `trusted` entry for its folder to `config.toml` unless the thread config says `untrusted`; the scripts always say it.

## Run it

Set three variables, then run a row from this folder:

```sh
export A02_SCRATCH=<an empty folder outside the repository>
export A02_MODEL=<optional; the model of `MODEL` in env.py>
export A02_TEST_CODEX_HOME=<an empty folder, only for the rows that name the test home>
uv run --no-sync python row_01_discovery.py
```

`codex` must be on the PATH of the shell that runs the script. Each script prints one line per claim (`[Works]`, `[Works with a change]`, `[Fails]` or `[Not tested]`) and saves them under `$A02_SCRATCH/results/`. Raw recordings go to `$A02_SCRATCH/rec/`. A script that takes parts runs one part when you name it (`python row_07_approvals.py void`) and all of them when you name none.

| Checklist row | Script | Parts |
| --- | --- | --- |
| Discovery | `row_01_discovery.py` | |
| Sign-in | `row_02_signin.py` | |
| Session | `row_03_session.py` | |
| MCP | `row_04_mcp.py` | `tokens`, `dotted-direct`, `required`, `secret`, `dotted`, `modes`, `long`, `timeouts` |
| Context | `row_05_context.py` | `refs`, `mention`, `mention-inside`, `image` |
| Events | `row_06_events.py` | `plan`, `command`, `error`, `map` |
| Approvals | `row_07_approvals.py` | `command`, `cancel`, `forsession`, `file`, `elicit`, `probe`, `void`, `bridge`, `recorded` |
| Interrupt and recovery | `row_08_interrupt.py` | `interrupt`, `steer`, `sigkill` |
| Policy | `row_09_policy.py` | `sandbox`, `reviewer`, `network` |
| Platform and timing | `row_10_timing.py` | `start`, `memory`, `cleanup`, `relay`, `replay` |
| Terms | `row_11_terms.py` | |
| Trust entry (review) | `row_12_trust.py` | |
| Process group (review) | `row_13_killgroup.py` | `turn` (alone) |

`row_07_approvals.py recorded` rebuilds the command and file-change claims from the recordings of an earlier run, without a new turn. `row_06_events.py map` and `row_11_terms.py` also read the recordings.

`row_08_child.py` is started by `row_08_interrupt.py sigkill`: it plays the service, and the row kills it with `SIGKILL` in the middle of a turn.

## Fixtures and their test

```sh
uv run --no-sync python scrub_recordings.py <fixture folder>
```

turns each raw recording named in `scrub_recordings.py` into `tests/fixtures/agent/codex/<scenario>.jsonl`, and each row's results file into `tests/fixtures/agent/codex/results/<row>.json`. The scrubber finds the home folder, the user name, the host name and the scratch folder at run time and replaces them, along with e-mail addresses, identifiers (UUIDs, and the provider's `msg_`, `call_`, `rs_`, `fc_`, `resp_`, `ws_` and `sess-` ids), tokens, account and plan details, rate limits and the names of the user's own MCP servers, wherever they occur, free text included. The folders next to the projects have a placeholder each (`<outside>`, `<studio-data>`, `<token-dir>`), so a path that is outside the project stays recognisable. The deltas of a streamed message or command output are joined, scrubbed as one text and cut again, because a model streams a path in pieces (`/`, `Volumes`, …) and no single piece holds it. It condenses the listings of the user's configuration and the `account/updated` notices. What the files may say about the machine is kept to a minimum: a process is `codex`, `isd` or `child-N` (`codex_proto/names.py`; `tree_processes` already labels them, and the scrubber labels every list of `[name, number]` pairs again); the local time in the name of a thread's record, which gives away the time zone, becomes `<time>` and the date folders `YYYY/MM/DD`; the user's login shell becomes `<shell>`; the scrub stops if the text still holds the name of a program or an app that is running or installed here. The test adds an allow-list of the names that may stand in a file. A first line `{"meta": …}` names the scenario. Both the scrubber and the script check the written files for anything personal and stop if they find some.

`tests/test_agent_fixtures_codex.py` fails if a fixture or a results file holds anything personal (including path spellings and provider ids), if a recorded notification or item type does not map to an ADR 0002 event kind or to `provider`, or if a recording no longer shows what the findings say it shows. It needs no Codex.

## Re-recording

Re-record only when a Codex update changes behaviour you rely on: run the rows, run `scrub_recordings.py`, and read the diff of the fixtures before committing it. Check the scratch folder's `turns.log`, which lists the real turns that `run_turn` started, before you start another full run.

Close these gaps in the scrubber and the test before you re-record at a higher reasoning effort, in Plan mode or with other tools. None of them occurs in the committed files.

- Only agent-message and command-output deltas are joined before the text is checked. A path split across reasoning, file-change or plan deltas passes.
- Provider-side identifiers are matched by a list of seven prefixes. Others, such as `req_` in an error text, pass.
- A list of processes is recognised only as `[name, number]` pairs, and a server name only under the listed keys.
- A lower-case or one-word app name in free text is caught only by the scrub on the recording machine, never by the test.
