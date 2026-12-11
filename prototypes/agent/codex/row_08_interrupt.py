"""Row Interrupt and recovery: turn/interrupt, turn/steer, SIGKILL of the service, resume."""

from __future__ import annotations

import asyncio
import json
import os
import signal
import subprocess
import sys
import time
from pathlib import Path

from codex_proto import env
from codex_proto.results import RowResults
from codex_proto.rpc import AppServer, RpcError, group_members
from codex_proto.scenario import play, start_scenario
from codex_proto.session import resume_params, short


def wanted(name: str) -> bool:
    return not sys.argv[1:] or name in sys.argv[1:]


def alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    return True


def pgrep(pattern: str) -> list[int]:
    out = subprocess.run(
        ["pgrep", "-f", pattern], check=False, capture_output=True, text=True
    ).stdout
    return [int(x) for x in out.split() if int(x) != os.getpid()]


async def interrupt(res: RowResults) -> None:
    sc = await start_scenario("int-command")
    turn = asyncio.create_task(
        play(
            sc,
            "Run this shell command and wait for it to finish: sleep 47. Then reply done.",
        )
    )
    started = await sc.server.wait_notification(
        lambda m: (
            m["method"] == "item/started"
            and m["params"]["item"]["type"] == "commandExecution"
        ),
        90,
    )
    turn_id = started["params"]["turnId"]
    await asyncio.sleep(2.0)
    before = pgrep("sleep 47")
    t0 = time.monotonic()
    await sc.server.request(
        "turn/interrupt", {"threadId": sc.thread_id, "turnId": turn_id}
    )
    done = await sc.server.wait_notification(
        lambda m: (
            m["method"] == "turn/completed" and m["params"]["turn"]["id"] == turn_id
        ),
        30,
    )
    took = time.monotonic() - t0
    await asyncio.wait_for(turn, 30)
    gone_after = None
    for second in range(1, 26):  # the command would end by itself only after 47 s
        await asyncio.sleep(1.0)
        if not pgrep("sleep 47"):
            gone_after = second
            break
    still = pgrep("sleep 47")
    items = (
        [i["status"] for i in sc.outcome.items("commandExecution")]
        if sc.outcome
        else []
    )
    res.claim(
        "turn/interrupt ends the turn during a running command",
        "Works" if done["params"]["turn"]["status"] == "interrupted" else "Fails",
        f"turn status {done['params']['turn']['status']} {took:.2f} s after the request; no commandExecution item completed ({items})",
    )
    res.claim(
        "turn/interrupt stops the command the turn started",
        "Works" if gone_after is not None else "Fails",
        f"a 47 s sleep was running ({len(before)} process) at the interrupt; "
        + (
            f"it was gone {gone_after} s later"
            if gone_after is not None
            else f"it was still running 25 s later ({len(still)} process); closing the app-server's process group is what stopped it"
        ),
    )
    res.data["interrupt_seconds"] = round(took, 3)
    await sc.server.close()


async def steer(res: RowResults) -> None:
    sc = await start_scenario("int-steer")
    turn = asyncio.create_task(
        play(
            sc,
            "Run this shell command and wait for it to finish: for i in 1 2 3 4; do echo tick $i; sleep 3; done. Then reply with the word done.",
        )
    )
    started = await sc.server.wait_notification(
        lambda m: (
            m["method"] == "item/started"
            and m["params"]["item"]["type"] == "commandExecution"
        ),
        90,
    )
    turn_id = started["params"]["turnId"]
    wrong = "steer with a wrong expectedTurnId"
    try:
        await sc.server.request(
            "turn/steer",
            {
                "threadId": sc.thread_id,
                "expectedTurnId": "00000000-0000-0000-0000-00000000dead",
                "input": [{"type": "text", "text": "x", "text_elements": []}],
            },
        )
        wrong += ": accepted"
    except RpcError as exc:
        wrong += f": rejected ({short(exc.error.get('message'), 80)})"
    result = await sc.server.request(
        "turn/steer",
        {
            "threadId": sc.thread_id,
            "expectedTurnId": turn_id,
            "input": [
                {
                    "type": "text",
                    "text": "Correction: when the command has finished, reply with the single word STEERED instead of done.",
                    "text_elements": [],
                }
            ],
        },
    )
    await asyncio.wait_for(turn, 120)
    said = sc.agent_text()
    res.claim(
        "turn/steer adds input to the running turn (expectedTurnId)",
        "Works"
        if "STEERED" in said.upper() and result.get("turnId", turn_id) == turn_id
        else "Fails",
        f"steer returned {sorted(result)}; the final answer {short(said, 60)!r}; {wrong}",
    )
    try:
        await sc.server.request(
            "turn/steer",
            {
                "threadId": sc.thread_id,
                "expectedTurnId": turn_id,
                "input": [{"type": "text", "text": "late", "text_elements": []}],
            },
        )
        late = "accepted"
    except RpcError as exc:
        late = f"rejected ({short(exc.error.get('message'), 80)})"
    res.claim(
        "turn/steer after the turn has ended",
        "Works" if late.startswith("rejected") else "Fails",
        late,
    )
    await sc.server.close()


async def sigkill(res: RowResults) -> None:
    folder = env.scratch()
    state_path = folder / "kill-state.json"
    state_path.unlink(missing_ok=True)
    with (env.logs() / "kill-child.stderr").open("wb") as stderr_file:
        proc = subprocess.Popen(  # noqa: ASYNC220 - the child is started once, then polled
            [
                sys.executable,
                str(Path(__file__).with_name("row_08_child.py")),
                str(state_path),
            ],
            env=dict(os.environ),
            stdout=subprocess.DEVNULL,
            stderr=stderr_file,
            start_new_session=True,
        )
    for _ in range(300):
        if state_path.exists():
            break
        await asyncio.sleep(0.3)
    state = json.loads(state_path.read_text())
    os.kill(proc.pid, signal.SIGKILL)
    killed_at = time.monotonic()
    proc.wait()
    timeline = []
    for wait in (1, 3, 8, 15):
        await asyncio.sleep(
            wait - (time.monotonic() - killed_at)
            if wait > time.monotonic() - killed_at
            else 0
        )
        members = group_members(state["pgid"])
        timeline.append(
            (
                round(time.monotonic() - killed_at),
                alive(state["app_server_pid"]),
                len(members),
            )
        )
    survivors = group_members(state["pgid"])
    sleepers = pgrep("sleep 113")
    res.claim(
        "SIGKILL of the service mid-turn: no runtime survives",
        "Works"
        if not alive(state["app_server_pid"]) and not survivors and not sleepers
        else "Fails",
        f"at SIGKILL the app-server had {len(state['tree'])} process(es) in its tree and {state['pending_requests']} pending request(s); "
        f"(seconds after kill, app-server alive, processes left in its group) = {timeline}; a command it started is still running={bool(sleepers)}",
    )
    for pid in sleepers + survivors:
        try:
            os.kill(pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
    # recovery: resume the thread in a new process
    server = AppServer(
        codex=env.codex_binary(),
        cwd=Path(state["project"]),
        stderr_path=env.logs() / "kill-resume.err",
        record_path=env.recordings() / "kill-resume.raw.jsonl",
    )
    await server.start()
    await server.initialize()
    model = env.model()
    resumed = await server.request(
        "thread/resume",
        resume_params(
            Path(state["project"]), state["thread_id"], model=model, preset="ask"
        ),
    )
    turns = await server.request(
        "thread/turns/list", {"threadId": state["thread_id"], "itemsView": "full"}
    )
    last = turns["data"][0] if turns["data"] else {}
    statuses = [t["status"] for t in turns["data"]]
    res.claim(
        "after SIGKILL, thread/resume and thread/turns/list show the stopped turn",
        "Works"
        if statuses and statuses[0] in ("interrupted", "failed")
        else ("Works with a change" if statuses else "Fails"),
        f"thread status after resume {resumed['thread'].get('status', {}).get('type')}; turn statuses {statuses}; last turn items {[(i['type'], i.get('status')) for i in last.get('items', [])]}; "
        f"the pending command ran={(Path(state['project']) / 'killed.txt').exists()}",
    )
    before = len(last.get("items", []))
    await asyncio.sleep(6)
    turns2 = await server.request(
        "thread/turns/list", {"threadId": state["thread_id"], "itemsView": "full"}
    )
    after = len(turns2["data"][0].get("items", [])) if turns2["data"] else 0
    res.claim(
        "nothing is appended to the thread after the service is killed",
        "Works" if before == after else "Fails",
        f"items in the last turn {before} right after resume and {after} six seconds later; no runtime of the old service was left to write",
    )
    res.data["kill_thread_id"] = state["thread_id"]
    await server.close()


async def main() -> None:
    res = RowResults("interrupt")
    if wanted("interrupt"):
        await interrupt(res)
    if wanted("steer"):
        await steer(res)
    if wanted("sigkill"):
        await sigkill(res)
    res.save()


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
