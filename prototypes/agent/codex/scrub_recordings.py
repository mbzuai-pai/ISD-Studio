"""Turn the raw recordings in the scratch folder into the committed fixtures.

Usage: scrub_recordings.py FIXTURE_DIR
The raw recordings stay in the scratch folder; only the scrubbed copies are written.
"""

from __future__ import annotations

import sys
from pathlib import Path

from codex_proto import env
from codex_proto.scrub import identity_problems, scrub_file, scrub_results, server_names

VERSIONS = {
    "codex": "0.160.1",
    "model": env.MODEL,
    "effort": "low",
    "recorded": "2026-12-11",
}

# fixture name: (raw recording, what the recording shows)
FIXTURES: dict[str, tuple[str, str]] = {
    "session-text": (
        "session-a",
        "initialize, model/list, config/read, thread/start, one turn, thread/list",
    ),
    "session-resume-fork": (
        "session-b",
        "thread/resume in a new process, thread/turns/list, thread/fork and a turn on the fork",
    ),
    "approval-command": ("appr-command", "command approval accepted, then declined"),
    "approval-command-cancel": (
        "appr-cancel",
        "command approval answered cancel: the turn ends interrupted",
    ),
    "approval-command-for-session": (
        "appr-forsession",
        "acceptForSession: the second identical command is not asked",
    ),
    "approval-bridge-session": (
        "appr-bridge-session",
        "the bridge keeps a session approval and answers the repeat itself",
    ),
    "approval-file": ("appr-file", "file change approval accepted and declined"),
    "approval-file-cancel": (
        "appr-file-cancel",
        "file change approval answered cancel",
    ),
    "approval-elicitation": ("appr-elicit", "MCP elicitation accepted and declined"),
    "approval-elicitation-cancel": ("appr-elicit-cancel", "MCP elicitation cancelled"),
    "approval-interrupt-pending": (
        "appr-void",
        "turn/interrupt while a command approval is pending; serverRequest/resolved follows turn/completed before the held answer is sent",
    ),
    "approval-probe-no-request": (
        "appr-probe",
        "a prompt that asks for permissions or a question: no such request arrives",
    ),
    "mcp-per-thread-token": (
        "mcp-token",
        "two threads in one process, each with its own ISD server and token file; fork and resume",
    ),
    "mcp-no-approval-mode": (
        "mcp-default-mode",
        "control without default_tools_approval_mode: the write tool asks through mcpServer/elicitation/request",
    ),
    "mcp-approve-ask": (
        "mcp-approve-ask",
        "default_tools_approval_mode approve in the ask preset: both ISD tools run with no request",
    ),
    "mcp-approve-read-only": (
        "mcp-approve-read-only",
        "default_tools_approval_mode approve in the read-only preset: both ISD tools run with no request",
    ),
    "mcp-approve-project": (
        "mcp-approve-project",
        "default_tools_approval_mode approve in the project preset: both ISD tools run with no request",
    ),
    "mcp-resume-token": (
        "mcp-resume",
        "thread/resume with a new token file: the resumed thread's ISD server reads the new file",
    ),
    "mcp-required-server": (
        "mcp-required",
        "a required MCP server that cannot start makes thread/start fail; the same server not required lets it start",
    ),
    "mcp-sleepy-120": ("mcp-sleepy-120", "a 70 second tool with tool_timeout_sec 120"),
    "mcp-timeout-none": (
        "mcp-timeout-none",
        "mcpServer/tool/call of a 190 second tool with no tool_timeout_sec",
    ),
    "mcp-dotted-tool": (
        "mcp-dotted",
        "a tool with a dot in its name, called by the model",
    ),
    "mcp-dotted-direct": (
        "mcp-dotted-direct",
        "mcpServer/tool/call on a tool with a dot in its name",
    ),
    "mcp-timeout-30": ("mcp-timeout-30", "tool_timeout_sec 30 stops a 40 second tool"),
    "mcp-sleepy-default": (
        "mcp-sleepy-default",
        "a 70 second tool with no tool_timeout_sec",
    ),
    "context-references": (
        "ctx-refs",
        "a second text input with a context block and text_elements byte ranges",
    ),
    "context-image": ("ctx-image", "localImage input"),
    "context-mention": (
        "ctx-mention",
        "mention input with a file path outside the project: no effect",
    ),
    "context-mention-inside": (
        "ctx-mention-inside",
        "mention input with a file path inside the project: no effect either",
    ),
    "signed-in-account-read": (
        "signin-owner-read",
        "account/read against a signed-in home, no turn; the values are placeholders",
    ),
    "events-command": (
        "ev-command",
        "command output deltas, turn/diff/updated, file change item",
    ),
    "events-error": (
        "ev-error",
        "an invalid model id: warning, error, turn/completed failed",
    ),
    "events-plan": (
        "ev-plan",
        "a prompt for a plan at effort low: no plan or reasoning events",
    ),
    "interrupt-command": (
        "int-command",
        "turn/interrupt ends the turn; the command keeps running",
    ),
    "interrupt-steer": (
        "int-steer",
        "turn/steer, a wrong expectedTurnId, and a steer after the turn ended",
    ),
    "kill-mid-turn": (
        "kill-child",
        "the client process is killed with a pending approval",
    ),
    "kill-resume": (
        "kill-resume",
        "thread/resume after the kill: the turn is interrupted, the thread idle",
    ),
    "policy-sandbox": (
        "pol-sandbox",
        "command/exec under read-only and workspace-write",
    ),
    "policy-network": (
        "pol-network",
        "a blocked network call arrives as a plain command approval",
    ),
    "policy-never": (
        "pol-never",
        "approval policy never: nothing asks and the write fails",
    ),
    "policy-reviewer-sent": (
        "pol-reviewer-sent",
        "thread/start with approvalsReviewer user",
    ),
    "policy-reviewer-unsent": (
        "pol-reviewer-unsent",
        "thread/start without approvalsReviewer",
    ),
    "policy-search": ("pol-search", "web_search disabled"),
    "kill-turn": (
        "kill-turn",
        "SIGKILL of the app-server's process group while a turn's command runs: the recording ends there",
    ),
    "turn-live": (
        "timing-live",
        "one real turn with 160 notifications, used for the relay delay measurement",
    ),
}


# results files (what a row script saw, claim by claim) that back the page and are committed
RESULTS = (
    "trust",
    "killgroup",
    "signin",
    "discovery",
    "mcp",
    "context",
    "timing",
    "policy",
    "interrupt",
    "events",
    "approvals",
    "session",
    "terms",
)


def main() -> None:
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    target = Path(sys.argv[1])
    known = server_names(p for p in env.recordings().glob("*.raw.jsonl"))
    for name, (raw_name, note) in FIXTURES.items():
        raw = env.recordings() / f"{raw_name}.raw.jsonl"
        count = scrub_file(
            raw, target / f"{name}.jsonl", name, note, VERSIONS, known_servers=known
        )
        print(f"{name}: {count} lines")
    results = env.scratch() / "results"
    for row in RESULTS:
        source = results / f"{row}.json"
        if source.exists():
            scrub_results(
                source, target / "results" / f"{row}.json", known_servers=known
            )
            print(f"results/{row}.json")
    # one last look at everything that was written, apart from the per-file check
    problems = {
        path.name: identity_problems(path.read_text())
        for path in sorted(target.rglob("*"))
        if path.is_file() and path.suffix in {".jsonl", ".json"}
    }
    bad = {name: found for name, found in problems.items() if found}
    if bad:
        raise SystemExit(f"personal values remain: {bad}")
    print(f"{len(problems)} files checked: no personal values")


if __name__ == "__main__":
    main()
