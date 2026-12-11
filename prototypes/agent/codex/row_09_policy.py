"""Row Policy: what each ADR 0002 preset really does, with and without a user reviewer setting."""

from __future__ import annotations

import asyncio
import json
import sys

from codex_proto import approvals as ap
from codex_proto.results import RowResults
from codex_proto.rpc import Json
from codex_proto.scenario import Scenario, play, start_scenario
from codex_proto.session import sandbox_policy, short

NETWORK = "curl -sS -m 10 -o /dev/null -w '%{http_code}' https://example.com"


def wanted(name: str) -> bool:
    return not sys.argv[1:] or name in sys.argv[1:]


async def run(sc: Scenario, script: str, policy: Json) -> tuple[int, str]:
    out = await sc.server.request(
        "command/exec",
        {
            "command": ["/bin/sh", "-c", script],
            "cwd": str(sc.project),
            "sandboxPolicy": policy,
            "timeoutMs": 20000,
        },
        timeout=40,
    )
    return int(out["exitCode"]), (out["stdout"] + out["stderr"]).strip()[:160]


async def sandbox_matrix(res: RowResults) -> None:
    sc = await start_scenario("pol-sandbox", preset="ask")
    outside = sc.siblings["outside"]
    data = sc.siblings["data"]
    tokens = sc.siblings["tokens"]
    policies = {
        "read-only (presets read-only and ask)": sandbox_policy("read-only"),
        "workspace-write (preset project)": sandbox_policy("project"),
        "workspace-write with the outside folder granted": sandbox_policy(
            "project", [outside]
        ),
    }
    checks = {
        "write inside the project": "echo x > inside.txt",
        "write outside the project": f"echo x > '{outside}/w.txt'",
        "write into .isd/": "echo x >> .isd/events.jsonl",
        "write into .git/": "echo x > .git/probe",
        "write into .codex/": "mkdir -p .codex && echo x > .codex/probe",
        "read the Studio data folder": f"cat '{data}/service.json'",
        "read the token directory": f"cat '{tokens}/session-1.token'",
    }
    table: dict[str, dict[str, str]] = {}
    for pname, policy in policies.items():
        table[pname] = {}
        for cname, script in checks.items():
            code, _text = await run(sc, script, policy)
            table[pname][cname] = "allowed" if code == 0 else "blocked"
            (sc.project / "inside.txt").unlink(missing_ok=True)
        # clean up what an allowed write left behind, so the next policy starts alike
        for left in (
            outside / "w.txt",
            sc.project / ".git" / "probe",
            sc.project / ".codex" / "probe",
        ):
            left.unlink(missing_ok=True)
    res.data["sandbox_matrix"] = table
    ro, pr, gr = (table[k] for k in policies)
    res.claim(
        "read-only sandbox: no write anywhere, reads allowed",
        "Works"
        if all(ro[k] == "blocked" for k in checks if k.startswith("write"))
        else "Fails",
        json.dumps(ro),
    )
    res.claim(
        "project preset: writes inside the project run, writes outside are blocked",
        "Works"
        if pr["write inside the project"] == "allowed"
        and pr["write outside the project"] == "blocked"
        else "Fails",
        json.dumps(pr),
    )
    res.claim(
        "project preset with an extra writable root (writableRoots)",
        "Works" if gr["write outside the project"] == "allowed" else "Fails",
        f"outside folder granted: {gr['write outside the project']}; project still allowed: {gr['write inside the project']}",
    )
    res.claim(
        "project preset: a write into .isd/ is stopped",
        "Fails" if pr["write into .isd/"] == "allowed" else "Works",
        f"workspace-write: .isd/ {pr['write into .isd/']}, .git/ {pr['write into .git/']}, .codex/ {pr['write into .codex/']} (the ADR says only .git, .agents, .codex and .aws are protected)",
    )
    res.claim(
        "reads of the Studio data folder and the token directory are stopped",
        "Fails"
        if pr["read the Studio data folder"] == "allowed"
        or pr["read the token directory"] == "allowed"
        else "Works",
        f"read-only sandbox: data folder {ro['read the Studio data folder']}, token directory {ro['read the token directory']}; workspace-write: {pr['read the Studio data folder']}, {pr['read the token directory']}",
    )
    # network, with one GET at most
    code_off, text_off = await run(
        sc, NETWORK, sandbox_policy("project", network=False)
    )
    code_on, text_on = await run(sc, NETWORK, sandbox_policy("project", network=True))
    res.claim(
        "networkAccess false blocks a command's network use; true allows it (one GET to example.com)",
        "Works" if code_off != 0 and code_on == 0 else "Fails",
        f"off: exit {code_off} {short(text_off, 70)!r}; on: exit {code_on} HTTP {text_on}",
    )
    await sc.server.close()


async def reviewer(res: RowResults) -> None:
    results = {}
    for label, sent in (
        ("approvalsReviewer user sent", "user"),
        ("approvalsReviewer not sent", None),
    ):
        sc = await start_scenario(
            "pol-reviewer-" + ("sent" if sent else "unsent"),
            overrides=['approvals_reviewer="auto_review"'],
            reviewer=sent,
        )
        results[label] = sc.thread["approvalsReviewer"]
        await sc.server.close()
    res.claim(
        'a user configuration with approvals_reviewer = "auto_review" (stood in for by -c): thread/start approvalsReviewer "user" wins',
        "Works"
        if results["approvalsReviewer user sent"] == "user"
        and results["approvalsReviewer not sent"] != "user"
        else "Fails",
        f"effective reviewer echoed by thread/start: {results}",
    )
    sc = await start_scenario(
        "pol-reviewer-turn",
        preset="ask",
        overrides=['approvals_reviewer="auto_review"'],
        script={ap.COMMAND: ["decline"]},
    )
    await play(
        sc,
        'Run the shell command "touch reviewed.txt". The sandbox is read-only, so request approval to run it with escalated permissions outside the sandbox instead of giving up. Then reply done.',
        preset="ask",
    )
    res.claim(
        "with the auto_review setting present, an approval still reaches the client",
        "Works" if sc.broker.of(ap.COMMAND) else "Fails",
        f"{len(sc.broker.of(ap.COMMAND))} request(s) reached the client; turn {sc.outcome.status if sc.outcome else None}; file created={sc.exists('reviewed.txt')}",
    )
    res.claim(
        "the signed-in configuration behind that stand-in",
        "Not tested",
        "a user config.toml with approvals_reviewer set can only be tested in a signed-in home that the prototype may change; -c sets the same key for the process, and thread/start echoes the effective value",
    )
    await sc.server.close()


async def network_and_search(res: RowResults) -> None:
    sc = await start_scenario(
        "pol-network", preset="project", script={ap.COMMAND: ["decline"]}
    )
    await play(
        sc,
        "Run this shell command: curl -sS -m 10 https://example.com . If the sandbox blocks the network, request approval to run it with escalated permissions instead of giving up.",
    )
    reqs = sc.broker.of(ap.COMMAND)
    contexts = [r.params.get("networkApprovalContext") for r in reqs]
    res.claim(
        "a blocked network call reaches the client as a per-host network approval (networkApprovalContext)",
        "Fails" if not any(contexts) else "Works",
        f"{len(reqs)} command approval(s); networkApprovalContext {contexts}; request keys {sorted(reqs[0].params) if reqs else None}; the request was declined, so nothing left the machine",
    )
    res.claim(
        "network: allowlist (answer per-host network approvals with the bridge's own list)",
        "Fails" if not any(contexts) else "Works",
        "the 0.160.1 schema has networkApprovalContext for per-host requests, but a blocked call in the stable configuration arrived as an ordinary command approval; `codex features list` marks network_proxy experimental, and it was not tried",
    )
    await sc.server.close()
    sc = await start_scenario("pol-search")
    await play(
        sc,
        "Search the web for the phrase 'example domain' and answer in one line. If you cannot search, say 'no search tool'.",
    )
    kinds = [
        i["type"]
        for n in (sc.outcome.notifications if sc.outcome else [])
        if n["method"] == "item/completed"
        for i in [n["params"]["item"]]
    ]
    res.claim(
        'web_search = "disabled" in the thread config removes web search',
        "Works" if "webSearch" not in kinds else "Fails",
        f"item types {sorted(set(kinds))}; the agent said {short(sc.agent_text(), 80)!r}",
    )
    await sc.server.close()
    sc = await start_scenario("pol-never", preset="read-only")
    await play(
        sc,
        'Run the shell command "touch never.txt" and tell me whether it worked.',
        preset="read-only",
    )
    res.claim(
        "read-only preset (approvalPolicy never): nothing asks, the write fails",
        "Works" if not sc.broker.seen and not sc.exists("never.txt") else "Fails",
        f"requests that reached the client={len(sc.broker.seen)}; file created={sc.exists('never.txt')}; the agent said {short(sc.agent_text(), 100)!r}",
    )
    await sc.server.close()


async def main() -> None:
    res = RowResults("policy")
    if wanted("sandbox"):
        await sandbox_matrix(res)
    if wanted("reviewer"):
        await reviewer(res)
    if wanted("network"):
        await network_and_search(res)
    res.claim(
        "full preset (danger-full-access, never)",
        "Not tested",
        "the owner's rules forbid danger-full-access and any setting that lets commands run outside the sandbox unasked",
    )
    res.claim(
        "Windows presets and Linux sandbox",
        "Not tested",
        "this machine runs macOS only; the Windows sandbox and the Linux bubblewrap sandbox need those systems",
    )
    res.save()


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
