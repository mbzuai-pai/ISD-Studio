# A03: Claude Code prototype

This folder holds the prototype for task A03 (issue #99). It drives the unmodified
Claude Code CLI with `claude -p` and stream-JSON, the way ADR 0002 describes, and it
records what the CLI does. The findings are in `docs/agent/claude-code-prototype.md`.

It is a prototype, not product code. Nothing here is imported by `src/`. It runs on
macOS and Linux. Windows is not tested.

## What it will not do

- It gives every start of `claude` its environment through one function
  (`harness.guarded_environment`): the session clients, the one-shot runs, `claude
  --version` and `claude auth status` (`discover` and `auth_status` take the environment as
  a required argument), and the runtime that `service_standin` starts. That environment
  has `CLAUDE_CONFIG_DIR` set to the isolated test folder named by `ISD_A03_TEST_HOME`,
  and the guard checks more than that path. It also refuses unless the folder holds the
  marker file `.isd-a03-test-home`, which only `mark-test-home` writes and which names
  that very folder. It refuses a folder that is, lies inside, holds or links to the real
  `~/.claude`, `~/.config/claude`, the `CLAUDE_CONFIG_DIR` the shell started with, or
  the `HOME` the shell started with (and a scratch folder that is, holds or lies inside
  any of them). A mis-set or unset variable therefore fails closed: no marker, no start.
  A test starts a stand-in `claude` through each path and reads what the child received.
- What is not in that environment: the lookup of the login shell's `PATH`
  (`runtime.login_shell_path`) runs the account's own login shell, `-l -c`, with the real
  `HOME` and the Finder's `PATH`, so the shell reads its login profile files and runs
  whatever they run. It starts no `claude`. The lookup of the usual install folders only
  asks the file system whether each is a runnable file.
- If the owner signs in with `CLAUDE_CONFIG_DIR=<the test folder>` exported in the same
  shell that then runs the harness, the harness refuses to start, because it treats the
  inherited `CLAUDE_CONFIG_DIR` as a real configuration. It fails closed: sign in from one
  shell, and run the harness from a fresh one.
- It builds the child's environment from nothing: `PATH`, `HOME`, `LANG` (fixed to
  `en_US.UTF-8`, not inherited), `TZ` (`UTC`, so no local time is written), `TMPDIR`,
  `CLAUDE_CONFIG_DIR` and the variables a case names. It drops every inherited
  `CLAUDE*` and `ANTHROPIC*` variable.
- The child gets a `HOME` of its own, `$ISD_A03_SCRATCH/home`, and the harness refuses the
  real one. Setting `CLAUDE_CONFIG_DIR` is not enough: Claude Code 2.1.341 still creates
  `$HOME/.claude/ssh` when a sandbox starts, and writes caches under `$HOME`.
- It never signs in or out, never reads a credential file or the Keychain, and never sets
  an API key or a token. It does not use the Agent SDK. It never passes
  `--dangerously-skip-permissions` and never builds a `bypassPermissions` preset.
- The harness answers permission prompts. With no answer it denies.

## Set-up

The scripts read three variables, so no path is written in any file:

| Variable | Meaning |
| --- | --- |
| `ISD_A03_TEST_HOME` | The isolated Claude configuration folder. Required. |
| `ISD_A03_SCRATCH` | A folder for fake projects, logs and raw recordings. Required. |
| `ISD_A03_CLAUDE` | The `claude` executable. Optional; discovery is tried if it is unset. |

A fourth variable is not set by hand: `ISD_A03_RECORDING_MACHINE=1`, which the scripts
that make recordings (`probe_signed_out`, `rescrub`, `save_fixture`, `save_json`) set for
themselves. It switches on the leak checks that ask this machine for its own names (the
programs that run, the installed apps, the login shell, the time zone, the locale, the
computer's names and the owner's full name). It is off in the tests and in CI, so the
test suite gives the same result on every machine. The scripts set it for the process;
`save_fixture` and `save_json` set it for the length of one call and put it back.

**Before a push, run the suite once on the recording machine with the variable set:**

```bash
ISD_A03_RECORDING_MACHINE=1 uv run --no-sync pytest -q tests/test_agent_fixtures_claude.py
```

Without it, a program, app or computer name typed by hand into a README, the report or
the code is not found, because the tests plant made-up names instead of reading this
machine's.

From the repository root, after `uv sync --locked --extra runtime`:

```bash
export ISD_A03_TEST_HOME=/path/to/isolated/claude-home
export ISD_A03_SCRATCH=/path/to/scratch/folder
export ISD_A03_CLAUDE=/path/to/claude
```

Mark the test folder once, on purpose. It must exist and must not be a real
configuration. This writes one file, `.isd-a03-test-home`, into it:

```bash
uv run --no-sync python -m prototypes.agent.claude.runtime mark-test-home
```

## Scripts: what each costs and touches

Run each one from the repository root with `uv run --no-sync python -m <module>`. Nothing
in phase 1 calls a model. A phase 2 script will say how many turns it spends in this
table before it is added.

| Module | Model turns | Starts `claude`? | Writes, and where | Needs the test folder? | Depends on |
| --- | --- | --- | --- | --- | --- |
| `prototypes.agent.claude.runtime mark-test-home` | 0 | No | One file, `.isd-a03-test-home`, in `$ISD_A03_TEST_HOME`. Nothing else. | The folder must exist. It is the step that makes the folder usable. | `ISD_A03_TEST_HOME` only. Run once. |
| `prototypes.agent.claude.probe_signed_out` | 0 | Yes: `--version`, `auth status`, stdin-only runs, the flag matrix, and the sandbox-notice runs in fresh folders. The count of starts (each counted once its spawn has succeeded) is in `signed-out-results.json` (`claude_starts`). Each exits without a model call because the folder is signed out, and the script asks `claude auth status` again before every phase that sends a message and stops if the answer is no longer "signed out". | **Overwrites the recordings** in `tests/fixtures/agent/claude/`, scrubbed, including `signed-out-results.json`. Raw, unscrubbed results, logs, fake projects and each child's own `HOME` go to `$ISD_A03_SCRATCH`. `claude` itself writes caches into the test folder and into the scratch `HOME`s, never into the real `~/.claude`. At its end it runs the tests' leak check over the recordings it wrote. | Yes: marked, and **signed out**. It refuses to run if `claude auth status` says signed in. | The three variables, a `claude` executable, the marker, `isd_standin_server.py`. |
| `prototypes.agent.claude.rescrub` | 0 | One `claude --version` (discovery), nothing else | Rewrites the committed recordings in place, only where the scrubber now changes something. At its end it runs the same leak check as the tests, on this machine. | Marked folder, either sign-in state. | The recordings that `probe_signed_out` made, and the three variables. |
| `prototypes.agent.claude.check_standin` | 0 | No. It starts the stand-in MCP server and talks to it with the MCP client. | Nothing, apart from a temporary folder it deletes. With `--record` it writes `standin-server-results.json` into the recordings. `--long` adds a 65-second tool call. | No | `uv sync --extra runtime`. Nothing from other scripts. |
| `prototypes.agent.claude.check_plumbing` | 0 | No. It starts the replay stand-in `fake_claude.py`, a Python script, and a local uvicorn on 127.0.0.1 for the relay. Its "SIGKILL the service" check starts `service_standin`, which starts the stand-in in the guarded environment. | Nothing, apart from a temporary folder it deletes. With `--record` it writes `replay-plumbing-results.json` into the recordings. | `ISD_A03_TEST_HOME` and `ISD_A03_SCRATCH`, for the service stand-in; it stops before anything starts if they are not set. | The `replay/synthetic-*.jsonl` files, `fake_claude.py`, `service_standin.py`, `uvicorn`. |
| `pytest tests/test_agent_fixtures_claude.py` | 0 | No (it starts the replay stand-in) | Only pytest's temporary folders. | No, and none of the three variables. | The recordings in `tests/fixtures/agent/claude/` that the probe wrote, the replay files and ADR 0002. |

None of the scripts needs the signed-in test folder in phase 1; `probe_signed_out` needs
it signed out and stops otherwise.

The model is named once, as `TEST_MODEL` in `runtime.py` (the cheapest Haiku), and every
session spec that `Harness.spec()` builds starts from it, so a forgotten `model` cannot
fall back to the CLI's default, which is an Opus. A test scans the other files for a
model name. The probe's flag matrix passes the aliases in `MODEL_ALIASES` to `--model`
only to see what the CLI accepts; no turn runs on them.

The user, host and home checks in the tests read the name of the machine that runs them,
so they find the recording machine's own names only on that machine. That is why
`probe_signed_out` and `rescrub` run the same check at their end. The checks that need to
ask the machine more (programs, apps, login shell, zone, locale, computer and owner names)
run only where `ISD_A03_RECORDING_MACHINE` is set, which the recording scripts do; the
tests plant fixed, made-up names instead.

**Known gaps of the leak check** (none of them is checked, and none was seen in a
recording): an app name of one word inside a longer string; a provider ID shorter than 16
characters or with no digit; a clock time with no date; a path split across two different
content blocks. A split across text deltas of one block is joined and checked.

What the recordings keep of the owner's installation: nothing that names it. The lists of
skills, plugins, agents, slash commands and non-Studio MCP servers in `init` and
`initialize` are replaced by one `<omitted>` entry (never a count: how many skills or servers an
owner has is also a description), account and
organisation values by `<redacted>`, and the identifiers of records on the provider's
side by stable placeholders.

## Modules

| File | Role |
| --- | --- |
| `runtime.py` | Finds `claude`, checks the version range, builds the child environment, reads `claude auth status`, refuses any configuration folder that is not the marked test folder, and holds `TEST_MODEL`, the one place a model is named. |
| `stream_client.py` | The client: argument builder, a long-lived stream-JSON process in its own process group, control requests and responses, signals, and the per-turn `--resume` fallback (`run_one_turn`). |
| `session_files.py` | Mints the owner-only token file, MCP config (the `isd` entry with `ISD_STUDIO_SESSION_TOKEN_FILE` in `env`) and `--settings` file; builds the policy presets. |
| `isd_standin_server.py` | A stdio MCP server standing in for Studio's: `workspace_state`, a dotted `workspace.get`, a slow `workspace_slow`, and `permission_prompt`. |
| `event_map.py` | The table from each stream-JSON message type to an ADR 0002 event kind (or `provider`), and a first normaliser. It produces none of the kinds only the core emits (section 9), nothing a client cannot answer as `approval.requested`, only delta kinds for stream events (section 11), and refuses a message type it does not know. |
| `broker.py` | Answers permission prompts for the harness: deny by default. |
| `recovery.py` | Records each runtime's process group and ends orphans after the service dies. |
| `scrub.py` | Removes identifying values from recordings; values come from the machine at run time. It hides each folder as written, resolved, URL-encoded and in the folder-name form Claude Code builds from a path, replaces provider-side identifiers and every `request_id` by stable placeholders, and reduces the owner's installed skills, plugins, agents and servers to one `<omitted>` entry. Text that a model streams in pieces is joined before it is scrubbed and checked, then cut back into the same pieces. A process is `claude`, `isd` or `child-N`; a server, client, tool, app or variable name that is not on the allow-lists is replaced, and a time that is not UTC becomes `<time>`. It also holds the leak check that the tests and the scripts share. `machine.py` finds, when asked, the programs running here, the apps installed here, the login shell, the time zone and the locale, so that the check can fail on any of them without a list of them being kept. |
| `fake_claude.py` | The replay stand-in for `claude`. It reads a scenario file and answers like the recorded protocol. |
| `service_standin.py` | A stand-in for the service, for the "SIGKILL the service" check. |
| `harness.py` | Shared set-up for the scripts. |
| `replay/` | Scenario files for the replay stand-in. |

## The replay files are synthetic

`replay/synthetic-*.jsonl` were written by hand from the documentation and from the
signed-out recording. They were not recorded from a model. A pass against them shows
that the harness plumbing works. It does not show that Claude Code behaves that way.
Phase 2 replaces them with real recordings.

## Not covered here

Linux and Windows are not tested. A Windows run needs a Windows machine with the native
`claude.exe` and with the npm `claude.cmd` shim. A Linux run needs a Linux machine, for
the frozen-service library path and for `PR_SET_PDEATHSIG`.
