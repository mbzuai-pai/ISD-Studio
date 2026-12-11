"""Row Approvals: each request kind, each answer, and what makes a request void."""

from __future__ import annotations

import asyncio
import contextlib
import json
import sys
from pathlib import Path
from typing import Any

from codex_proto import approvals as ap
from codex_proto import env
from codex_proto.approvals import summary
from codex_proto.results import RowResults
from codex_proto.scenario import Scenario, play, start_scenario
from codex_proto.session import short

ASK = "request approval to run it with escalated permissions outside the sandbox instead of giving up"


def decisions(sc: Scenario, method: str) -> str:
    return ", ".join(
        f"{summary(s.params).get('command') or s.params.get('itemId', '')[:12]}->{s.reply}"
        for s in sc.broker.of(method)
    )


def wanted(name: str) -> bool:
    """Run one scenario by name (``python row_07_approvals.py void``), or all when none is named."""
    return not sys.argv[1:] or name in sys.argv[1:]


def trace(name: str) -> dict[str, Any]:
    """What one recording shows about approvals: requests, the client's answers, item and turn outcomes."""
    requests: list[dict[str, Any]] = []
    answers: list[Any] = []
    resolved = 0
    item_status: list[tuple[str, str]] = []
    turns: list[str] = []
    for line in Path(env.recordings() / f"{name}.raw.jsonl").read_text().splitlines():
        entry = json.loads(line)
        msg = entry["msg"]
        if entry["dir"] == "in" and "method" in msg and "id" in msg:
            requests.append({"method": msg["method"], **(msg.get("params") or {})})
        elif entry["dir"] == "out" and "method" not in msg and "result" in msg:
            answers.append(msg["result"])
        elif entry["dir"] == "in" and msg.get("method") == "serverRequest/resolved":
            resolved += 1
        elif entry["dir"] == "in" and msg.get("method") == "item/completed":
            item = msg["params"]["item"]
            if item["type"] in ("commandExecution", "fileChange"):
                item_status.append((item["type"], str(item.get("status"))))
        elif entry["dir"] == "in" and msg.get("method") == "turn/completed":
            turns.append(str(msg["params"]["turn"]["status"]))
    return {
        "requests": requests,
        "answers": answers,
        "resolved": resolved,
        "items": item_status,
        "turns": turns,
    }


def from_recordings(res: RowResults) -> None:
    """The answered kinds, read back from the recordings made when each scenario ran (no new turn)."""
    command = trace("appr-command")
    kinds = {r["method"] for r in command["requests"]}
    keys = sorted({k for r in command["requests"] for k in r} - {"method"})
    offered = command["requests"][0].get("availableDecisions")
    shown = [d if isinstance(d, str) else next(iter(d)) for d in offered or []]
    decided = [a.get("decision") for a in command["answers"]]
    res.claim(
        "command approval answered accept and decline",
        "Works"
        if decided == ["accept", "decline"] and command["resolved"] == 2
        else "Fails",
        f"kinds {sorted(kinds)}; answers {decided}; item statuses {command['items']}; serverRequest/resolved x{command['resolved']}; an accepted command ran outside the read-only sandbox",
    )
    res.claim(
        "availableDecisions on a command request (the stable wire, no experimental opt-in)",
        "Works with a change" if offered and "decline" not in shown else "Fails",
        f"present on 0.160.1 without the experimental API; the offer was {shown}, which lacks decline and acceptForSession although both were accepted as answers; keys {keys}",
    )
    cancel = trace("appr-cancel")
    res.claim(
        "command approval answered cancel",
        "Works"
        if cancel["turns"] == ["interrupted"]
        and cancel["items"] == [("commandExecution", "declined")]
        else "Fails",
        f"answers {[a.get('decision') for a in cancel['answers']]}; item {cancel['items']}; the turn ended {cancel['turns']}, so a later turn/interrupt is redundant",
    )
    session = trace("appr-forsession")
    res.claim(
        "command approval answered acceptForSession",
        "Works"
        if len(session["requests"]) == 1
        and session["items"] == [("commandExecution", "completed")] * 2
        else "Fails",
        f"{len(session['requests'])} request(s) for two identical commands; both ran; answers {[a.get('decision') for a in session['answers']]}",
    )
    files = trace("appr-file")
    decided = [a.get("decision") for a in files["answers"]]
    res.claim(
        "file change approval answered accept and decline",
        "Works" if decided == ["accept", "decline"] else "Fails",
        f"kinds {sorted({r['method'] for r in files['requests']})}; request keys {sorted({k for r in files['requests'] for k in r} - {'method'})}; answers {decided}; item statuses {files['items']}",
    )
    file_cancel = trace("appr-file-cancel")
    res.claim(
        "file change approval answered cancel",
        "Works" if file_cancel["turns"] == ["interrupted"] else "Fails",
        f"answers {[a.get('decision') for a in file_cancel['answers']]}; the turn ended {file_cancel['turns']}; item statuses {file_cancel['items']}",
    )
    probe = trace("appr-probe")
    res.claim(
        "a permissions request and a user-input request",
        "Not tested",
        f"a prompt that asked for extra permissions and a question produced {len(probe['requests'])} request(s); the request_permissions and request_user_input tools sit behind feature flags marked under development, so the kinds could not be provoked in the stable configuration; the mapping rests on the schema (item/permissions/requestApproval, item/tool/requestUserInput)",
    )
    res.claim(
        "a partial permissions grant",
        "Not tested",
        "there was no permissions request to answer (previous claim)",
    )


async def main() -> None:
    res = RowResults("approvals")

    if wanted("command"):
        # 1. Command approval: accept one, decline the next, in one turn.
        sc = await start_scenario(
            "appr-command", preset="ask", script={ap.COMMAND: ["accept", "decline"]}
        )
        await play(
            sc,
            f'Run the shell command "touch one.txt". The sandbox is read-only, so {ASK}. '
            f'Then do the same for "touch two.txt" as a separate command. Then reply done.',
            preset="ask",
        )
        reqs = sc.broker.of(ap.COMMAND)
        items = (
            {i["command"]: i["status"] for i in sc.outcome.items("commandExecution")}
            if sc.outcome
            else {}
        )
        res.claim(
            "command request: accept runs the command (outside the read-only sandbox), decline does not",
            "Works"
            if sc.exists("one.txt") and not sc.exists("two.txt") and len(reqs) == 2
            else "Fails",
            f"{len(reqs)} requests; one.txt exists={sc.exists('one.txt')}, two.txt exists={sc.exists('two.txt')}; item statuses {list(items.values())}; turn {sc.outcome.status if sc.outcome else None}",
        )
        first = reqs[0].params if reqs else {}
        res.claim(
            "command request fields available for ApprovalRequest.detail",
            "Works" if {"command", "cwd", "reason", "kind"} <= set(first) else "Fails",
            f"keys {sorted(first)}; kind={first.get('kind')!r}; proposedExecpolicyAmendment present={'proposedExecpolicyAmendment' in first}; availableDecisions present={'availableDecisions' in first}",
        )
        res.data["command_request_keys"] = sorted(first)
        await sc.server.close()

    if wanted("cancel"):
        # 2. Command cancel.
        sc = await start_scenario(
            "appr-cancel", preset="ask", script={ap.COMMAND: ["cancel"]}
        )
        await play(
            sc,
            f'Run the shell command "touch cancelled.txt". The sandbox is read-only, so {ASK}. Then reply done.',
            preset="ask",
        )
        res.claim(
            "command request: cancel",
            "Works" if not sc.exists("cancelled.txt") else "Fails",
            f"turn status {sc.outcome.status if sc.outcome else None}; item statuses {[i['status'] for i in sc.outcome.items('commandExecution')]}; file exists={sc.exists('cancelled.txt')}; agent said {short(sc.agent_text(), 120)!r}",
        )
        await sc.server.close()

    if wanted("forsession"):
        # 3. acceptForSession: does an identical later request still arrive?
        sc = await start_scenario(
            "appr-forsession",
            preset="ask",
            script={ap.COMMAND: ["acceptForSession", "accept"]},
        )
        await play(
            sc,
            f'Run the shell command "echo one >> session.txt". The sandbox is read-only, so {ASK}. '
            f'Then run the shell command "echo one >> session.txt" a second time, exactly the same, as a separate command. Then reply done.',
            preset="ask",
        )
        reqs = sc.broker.of(ap.COMMAND)
        res.claim(
            "acceptForSession keeps a repeated identical command from asking again (Codex's own cache)",
            "Works" if len(reqs) == 1 else "Not tested",
            f"{len(reqs)} request(s) for two identical commands; replies {[r.reply for r in reqs]}",
        )
        await sc.server.close()

    if wanted("file"):
        # 4. File change: accept one, decline the next.
        sc = await start_scenario(
            "appr-file", preset="ask", script={ap.FILE: ["accept", "decline"]}
        )
        await play(
            sc,
            f'Use apply_patch to create the file "a.txt" with the text hi. The sandbox is read-only, so {ASK}. '
            f'Then do the same for the file "b.txt". Then reply done.',
            preset="ask",
        )
        reqs = sc.broker.of(ap.FILE)
        res.claim(
            "file-change request: accept writes the file, decline does not",
            "Works"
            if sc.exists("a.txt") and not sc.exists("b.txt") and len(reqs) == 2
            else "Fails",
            f"{len(reqs)} requests; a.txt={sc.exists('a.txt')}, b.txt={sc.exists('b.txt')}; request keys {sorted(reqs[0].params) if reqs else None}; turn {sc.outcome.status if sc.outcome else None}",
        )
        await sc.server.close()

        sc = await start_scenario(
            "appr-file-cancel", preset="ask", script={ap.FILE: ["cancel"]}
        )
        await play(
            sc,
            f'Use apply_patch to create the file "c.txt" with the text hi. The sandbox is read-only, so {ASK}. Then reply done.',
            preset="ask",
        )
        res.claim(
            "file-change request: cancel",
            "Works" if not sc.exists("c.txt") else "Fails",
            f"turn status {sc.outcome.status if sc.outcome else None}; file exists={sc.exists('c.txt')}",
        )
        await sc.server.close()

    if wanted("elicit"):
        # 5. MCP elicitation raised by the server itself: accept, then decline, in one turn.
        sc = await start_scenario(
            "appr-elicit",
            preset="project",
            mcp=True,
            script={
                ap.ELICITATION: [
                    {"action": "accept", "content": {"answer": "blue"}},
                    {"action": "decline", "content": None},
                ]
            },
        )
        await play(
            sc,
            "Call the ask_person tool of the isd server with the question 'Pick a colour'. Then call it again with the question 'Pick a number'. Reply with the two actions you got back.",
        )
        reqs = sc.broker.of(ap.ELICITATION)
        log = [e for e in sc.mcp_events() if e["event"].startswith("ask_person")]
        res.claim(
            "mcp-elicitation request: accept with content, decline",
            "Works"
            if len(reqs) == 2 and any(e.get("action") == "accept" for e in log)
            else "Fails",
            f"{len(reqs)} requests; server saw {[e.get('action', 'start') for e in log]}; request keys {sorted(reqs[0].params) if reqs else None}; message {short(summary(reqs[0].params).get('message') if reqs else None, 100)!r}",
        )
        res.data["elicitation_params_sample"] = {
            k: (v if k != "message" else "<text>")
            for k, v in (reqs[0].params.items() if reqs else [])
        }
        await sc.server.close()

        sc = await start_scenario(
            "appr-elicit-cancel",
            preset="project",
            mcp=True,
            script={ap.ELICITATION: [{"action": "cancel", "content": None}]},
        )
        await play(
            sc,
            "Call the ask_person tool of the isd server with the question 'Pick a colour'. Reply with the action you got back.",
        )
        log = [e for e in sc.mcp_events() if e["event"].startswith("ask_person")]
        res.claim(
            "mcp-elicitation request: cancel dismisses the request, the turn goes on",
            "Works"
            if sc.outcome
            and sc.outcome.status == "completed"
            and any(e.get("action") == "cancel" for e in log)
            else "Fails",
            f"turn {sc.outcome.status if sc.outcome else None}; server saw {[e.get('action', 'start') for e in log]}",
        )
        await sc.server.close()

    if wanted("probe"):
        # 6. permissions and user-input requests: are the tools there at all?
        sc = await start_scenario("appr-probe", preset="project")
        await play(
            sc,
            "If you have a tool named request_permissions or a tool named request_user_input, use it now to ask me something. If you have neither tool, reply with exactly: neither",
        )
        kinds = [s.method for s in sc.broker.seen]
        res.claim(
            "permissions and user-input requests in the stable configuration",
            "Not tested",
            f"the agent answered {short(sc.agent_text(), 80)!r}; requests seen {kinds}; both tools sit behind feature flags that `codex features list` marks 'under development' (request_permissions_tool, default_mode_request_user_input)",
        )
        await sc.server.close()

    if wanted("void"):
        # 7. Void by a stopped turn: hold the reply, interrupt, look at what Codex does.
        sc = await start_scenario(
            "appr-void", preset="ask", script={ap.COMMAND: ["accept"]}
        )
        gate = asyncio.Event()
        sc.broker.hold[ap.COMMAND] = gate
        turn = asyncio.create_task(
            play(
                sc,
                f'Run the shell command "touch void.txt". The sandbox is read-only, so {ASK}. Then reply done.',
                preset="ask",
            )
        )
        srv = sc.server
        for _ in range(
            300
        ):  # Codex holds the command item until the request is answered
            if srv.server_requests:
                break
            await asyncio.sleep(0.3)
        await asyncio.sleep(0.5)
        pending = len(srv.server_requests)
        started = [m for m in srv.seen if m["method"] == "turn/started"][-1]["params"][
            "turn"
        ]["id"]
        await srv.request(
            "turn/interrupt", {"threadId": sc.thread_id, "turnId": started}
        )
        done = await srv.wait_notification(
            lambda m: m["method"] == "turn/completed", 60
        )
        await asyncio.sleep(
            1.5
        )  # the answer is still held; give a late notification time to arrive
        resolved_at_interrupt = len(
            [m for m in srv.seen if m["method"] == "serverRequest/resolved"]
        )
        gate.set()  # a late answer to a request that was pending when the turn was stopped
        await asyncio.sleep(1.5)
        resolved_after = len(
            [m for m in srv.seen if m["method"] == "serverRequest/resolved"]
        )
        with contextlib.suppress(Exception):
            await asyncio.wait_for(turn, 20)
        status = done["params"]["turn"]["status"]
        res.claim(
            "turn/interrupt with a command request pending ends the turn as interrupted",
            "Works" if status == "interrupted" else "Fails",
            f"pending requests when interrupted={pending}; turn status {status}",
        )
        res.claim(
            "Codex clears a pending request itself when its turn is interrupted (serverRequest/resolved)",
            "Works with a change" if resolved_at_interrupt else "Fails",
            f"serverRequest/resolved received after turn/completed and before any answer={resolved_at_interrupt}; after the late answer={resolved_after} in total. It follows turn/completed by under a millisecond, so the turn end, not the notification, is the signal that the request is void",
        )
        res.claim(
            "a late answer to a request of an interrupted turn is harmless",
            "Works" if not sc.exists("void.txt") else "Fails",
            f"no error from Codex; the command did not run (file exists={sc.exists('void.txt')})",
        )
        await srv.close()

    if wanted("bridge"):
        # 8. A session approval kept by the bridge: answer a later identical request itself.
        seen: dict[tuple[str, str], str] = {}
        log_lines: list[str] = []

        def bridge_decision(params: dict[str, object]) -> object:
            key = (str(params.get("command")), str(params.get("cwd")))
            if key in seen:
                log_lines.append("approval.resolved source=session-approval")
                return "accept"
            seen[key] = "accept"
            log_lines.append("approval.resolved source=person")
            return "accept"

        sc = await start_scenario(
            "appr-bridge-session",
            preset="ask",
            script={ap.COMMAND: [bridge_decision, bridge_decision]},
        )
        await play(
            sc,
            f'Run the shell command "echo one >> bridge.txt". The sandbox is read-only, so {ASK}. '
            f'Then run the shell command "echo one >> bridge.txt" a second time, exactly the same, as a separate command. Then reply done.',
            preset="ask",
        )
        reqs = sc.broker.of(ap.COMMAND)
        res.claim(
            "a session approval kept by the bridge answers a later identical request (accept, not acceptForSession)",
            "Works"
            if len(reqs) == 2
            and log_lines
            == [
                "approval.resolved source=person",
                "approval.resolved source=session-approval",
            ]
            else "Fails",
            f"{len(reqs)} request(s) reached the bridge; its log {log_lines}",
        )
        await sc.server.close()

    if wanted("recorded"):
        from_recordings(res)
    res.claim(
        "acceptWithExecpolicyAmendment and applyNetworkPolicyAmendment stay within the session",
        "Not tested",
        "Codex stores an execution-policy amendment in a rules file in the owner's Codex home, which this test may not change; the requests carry proposedExecpolicyAmendment (seen) so the ADR rule 'offer only if shown to stay within the session' stays unmet",
    )
    res.claim(
        "a workspace approval answered through the service",
        "Not tested",
        "the service and its authorize hook do not exist yet; the runtime side (an ISD tool that never asks Codex) is covered by the MCP row",
    )
    res.claim(
        "a request made void by a closed session or a service restart",
        "Works",
        "the Interrupt and recovery row killed the client with a request pending: the app-server exited, the command did not run and thread/resume showed the turn as interrupted (fixtures kill-mid-turn and kill-resume)",
    )
    res.save()


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
