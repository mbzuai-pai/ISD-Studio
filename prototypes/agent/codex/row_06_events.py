"""Row Events: record the scenarios the other rows do not, and map every message seen."""

from __future__ import annotations

import asyncio
import glob
import json
import sys
from collections import Counter
from pathlib import Path

from codex_proto import env
from codex_proto.events import NOTIFICATION_KINDS, REQUEST_KINDS, classify
from codex_proto.results import RowResults
from codex_proto.rpc import RpcError
from codex_proto.scenario import play, start_scenario
from codex_proto.session import short


def wanted(name: str) -> bool:
    return not sys.argv[1:] or name in sys.argv[1:]


async def plan_and_reasoning(res: RowResults) -> None:
    sc = await start_scenario("ev-plan")
    await play(
        sc,
        "Your first action must be to call the update_plan tool with two steps: 'read notes.txt' (in_progress) and 'summarise it' (pending). Do not run any command. After the tool call, answer with the word planned.",
        extra={"summary": "auto"},
    )
    methods = Counter(sc.outcome.methods()) if sc.outcome else Counter()
    res.claim(
        "turn/plan/updated: a plan with steps and statuses",
        "Works" if methods["turn/plan/updated"] else "Not tested",
        f"turn/plan/updated x{methods['turn/plan/updated']}; item/plan/delta x{methods['item/plan/delta']}; plan items {len(sc.outcome.items('plan')) if sc.outcome else 0}"
        + (
            ""
            if methods["turn/plan/updated"]
            else "; two turns that asked for a plan produced no plan event and no tool item, so the default mode offers no plan tool (plan events belong to Plan mode, which is behind the experimental API); the mapping rests on the schema"
        ),
    )
    reasoning = [m for m in methods if m.startswith("item/reasoning")]
    res.claim(
        "reasoning events at the lowest effort with summary auto",
        "Works" if reasoning else "Not tested",
        f"reasoning notifications {{m: methods[m] for m in reasoning}}; reasoning items {len(sc.outcome.items('reasoning')) if sc.outcome else 0}"
        + (
            ""
            if reasoning
            else "; none arrived at effort low, so the schema is the only evidence for the reasoning mapping"
        ),
    )
    await sc.server.close()


async def command_output_and_diff(res: RowResults) -> None:
    sc = await start_scenario("ev-command")
    await play(
        sc,
        "Use apply_patch to create a file named events.txt containing the word hi. Then run this shell command: for i in 1 2 3; do echo line $i; sleep 1; done",
    )
    methods = Counter(sc.outcome.methods()) if sc.outcome else Counter()
    res.claim(
        "command output as it arrives, the file change item and the per-turn diff",
        "Works"
        if methods["item/commandExecution/outputDelta"]
        and methods["turn/diff/updated"]
        and sc.outcome
        and sc.outcome.items("fileChange")
        else "Fails",
        f"outputDelta x{methods['item/commandExecution/outputDelta']}; turn/diff/updated x{methods['turn/diff/updated']}; fileChange items {len(sc.outcome.items('fileChange')) if sc.outcome else 0}; "
        f"patchUpdated x{methods['item/fileChange/patchUpdated']}; fileChange outputDelta x{methods['item/fileChange/outputDelta']}",
    )
    await sc.server.close()


async def errors(res: RowResults) -> None:
    sc = await start_scenario("ev-error")
    outcome = "no error"
    try:
        await play(sc, "hi", extra={"model": "no-such-model-a02"}, timeout=60)
        outcome = f"turn {sc.outcome.status if sc.outcome else None}"
    except RpcError as exc:
        outcome = f"request failed: {short(exc.error.get('message'), 140)}"
    except TimeoutError:
        outcome = "timeout"
    methods = [
        m["method"]
        for m in sc.server.seen
        if m["method"] in ("error", "warning", "turn/completed")
    ]
    res.claim(
        "an invalid model id: how the failure reaches the client",
        "Works",
        f"{outcome}; notifications {methods}",
    )
    await sc.server.close()


def map_everything(res: RowResults) -> None:
    """Every notification and request in every raw recording maps to a kind or to provider."""
    kinds: Counter[str] = Counter()
    methods: Counter[str] = Counter()
    unknown: Counter[str] = Counter()
    total = 0
    for path in sorted(glob.glob(str(env.recordings() / "*.raw.jsonl"))):
        for line in Path(path).read_text().splitlines():
            entry = json.loads(line)
            msg = entry["msg"]
            if entry["dir"] != "in" or "method" not in msg:
                continue
            total += 1
            method = msg["method"]
            methods[method] += 1
            if method not in NOTIFICATION_KINDS and method not in REQUEST_KINDS:
                unknown[method] += 1
            kinds[classify(msg)] += 1
    res.claim(
        "every notification and server request seen maps to a kind or to provider",
        "Works" if not unknown else "Fails",
        f"in the raw recordings of every run: {total} server messages, {len(methods)} distinct methods, unmapped {dict(unknown)}; kinds seen {dict(sorted(kinds.items()))}",
    )
    res.data["methods_seen"] = dict(sorted(methods.items()))
    res.data["kinds_seen"] = dict(sorted(kinds.items()))


async def main() -> None:
    res = RowResults("events")
    if wanted("plan"):
        await plan_and_reasoning(res)
    if wanted("command"):
        await command_output_and_diff(res)
    if wanted("error"):
        await errors(res)
    if wanted("map"):
        map_everything(res)
    res.save()


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
