"""Row Session: initialize, thread/start, thread/resume, thread/fork, model/list, config/read."""

from __future__ import annotations

import asyncio
import sys

from codex_proto import env, fakeproject
from codex_proto.results import RowResults
from codex_proto.rpc import AppServer, tree_processes
from codex_proto.session import fork_params, resume_params, run_turn, thread_params


async def main() -> None:
    res = RowResults("session")
    model = env.model()
    project = fakeproject.make_project(env.scratch(), "session")
    created: list[str] = []

    async def open_server(tag: str) -> AppServer:
        server = AppServer(
            codex=env.codex_binary(),
            cwd=project,
            stderr_path=env.logs() / f"session-{tag}.err",
            record_path=env.recordings() / f"session-{tag}.raw.jsonl",
        )
        await server.start()
        return server

    # -- process A: initialize, model/list, config/read, thread/start, a turn ----------
    a = await open_server("a")
    init = await a.initialize(name="isd_studio")
    sent = a.recorder.messages[0]["msg"]["params"]
    res.claim(
        "initialize with clientInfo.name isd_studio and no experimental API",
        "Works"
        if "capabilities" not in sent and "isd_studio" in init["userAgent"]
        else "Fails",
        f"sent keys {sorted(sent)}; clientInfo.name={sent['clientInfo']['name']}; userAgent begins {init['userAgent'].split(' ')[0]}",
    )
    startup_ms = round((a.ready_at - a.spawned_at) * 1000)
    procs = tree_processes(a.pid)
    res.data["startup_ms_first"] = startup_ms
    res.data["rss_kib_after_initialize"] = [(c, k) for _, k, c in procs]

    models = await a.request("model/list", {})
    ids = [m["id"] for m in models["data"]]
    chosen = next(m for m in models["data"] if m["id"] == model)
    efforts = [e["reasoningEffort"] for e in chosen["supportedReasoningEfforts"]]
    res.claim(
        "model/list: id, displayName, isDefault, supportedReasoningEfforts",
        "Works" if model in ids and "low" in efforts else "Fails",
        f"{len(ids)} visible models; {model} offers efforts {efforts}; default flag on {[m['id'] for m in models['data'] if m['isDefault']]}",
    )

    cfg = await a.request("config/read", {"includeLayers": True, "cwd": str(project)})
    layers = cfg.get("layers") or []
    layer_names = [(l.get("name") or {}).get("type") for l in layers]
    res.claim(
        "config/read with includeLayers: each layer and the origin of each setting",
        "Works" if layers and cfg.get("origins") else "Fails",
        f"{len(layers)} layers {layer_names}; {len(cfg['origins'])} settings with an origin; config keys {sorted(cfg['config'])[:12]}",
    )
    res.data["config_layer_types"] = layer_names

    params = thread_params(project, model=model, preset="project", effort="low")
    started = await a.request("thread/start", params)
    thread = started["thread"]
    tid = thread["id"]
    created.append(tid)
    res.claim(
        "thread/start echoes approvalsReviewer, sandbox and approvalPolicy as sent",
        "Works"
        if started["approvalsReviewer"] == "user"
        and started["sandbox"]["type"] == "workspaceWrite"
        and started["approvalPolicy"] == "on-request"
        else "Fails",
        f"approvalsReviewer={started['approvalsReviewer']}, sandbox={started['sandbox']['type']}, "
        f"approvalPolicy={started['approvalPolicy']}, reasoningEffort={started['reasoningEffort']}, model={started['model']}",
    )
    res.data["thread_path_is_set"] = bool(thread.get("path"))
    res.data["thread_path_shape"] = (
        "<codex home>/" + "sessions/YYYY/MM/DD/rollout-<time>-<thread id>.jsonl"
        if thread.get("path")
        else None
    )
    res.data["thread_keys"] = sorted(thread)
    t1 = await run_turn(a, tid, "Reply with exactly: ok", model=model, preset="project")
    res.claim(
        "turn/start then turn/completed on a started thread",
        "Works" if t1.status == "completed" else "Fails",
        f"status={t1.status}, {t1.seconds:.1f} s, {len(t1.notifications)} notifications: {sorted(set(t1.methods()))}",
    )
    procs = tree_processes(a.pid)
    res.data["rss_kib_after_turn"] = [(c, k) for _, k, c in procs]
    listed = await a.request("thread/list", {"cwd": str(project)})
    ids_listed = [t["id"] for t in listed["data"]]
    res.claim(
        "thread/list filtered by cwd (native_sessions)",
        "Works" if tid in ids_listed else "Fails",
        f"{len(ids_listed)} thread(s) for the project folder; ours listed={tid in ids_listed}",
    )
    await a.close()

    # -- process B: resume, turns/list, a second turn, fork, a third turn ---------------
    b = await open_server("b")
    await b.initialize()
    resumed = await b.request("thread/resume", resume_params(project, tid, model=model))
    res.claim(
        "thread/resume in a new process with excludeTurns and approvalsReviewer user",
        "Works"
        if resumed["thread"]["id"] == tid and resumed["approvalsReviewer"] == "user"
        else "Fails",
        f"same id={resumed['thread']['id'] == tid}; turns returned={len(resumed['thread'].get('turns') or [])}; approvalsReviewer={resumed['approvalsReviewer']}",
    )
    turns = await b.request("thread/turns/list", {"threadId": tid, "itemsView": "full"})
    res.claim(
        "thread/turns/list after resume",
        "Works" if len(turns["data"]) == 1 else "Fails",
        f"{len(turns['data'])} turn(s); item types {[i['type'] for i in turns['data'][0]['items']]}",
    )
    t2 = await run_turn(
        b,
        tid,
        "Which single word did I ask you to reply with before? Answer with that word only.",
        model=model,
    )
    answer2 = " ".join(i["text"] for i in t2.items("agentMessage"))
    res.claim(
        "the resumed thread keeps its context",
        "Works" if "ok" in answer2.lower() and t2.status == "completed" else "Fails",
        f"status={t2.status}; the agent answered {answer2!r}",
    )
    forked = await b.request("thread/fork", fork_params(project, tid, model=model))
    fid = forked["thread"]["id"]
    created.append(fid)
    res.claim(
        "thread/fork with approvalsReviewer user",
        "Works"
        if fid != tid
        and forked["thread"].get("forkedFromId") == tid
        and forked["approvalsReviewer"] == "user"
        else "Fails",
        f"new id={fid != tid}; forkedFromId matches={forked['thread'].get('forkedFromId') == tid}; approvalsReviewer={forked['approvalsReviewer']}",
    )
    t3 = await run_turn(b, fid, "Reply with exactly: forked", model=model)
    res.claim(
        "a turn on the forked thread",
        "Works" if t3.status == "completed" else "Fails",
        f"status={t3.status}, {t3.seconds:.1f} s",
    )
    listed = await b.request("thread/list", {"cwd": str(project)})
    ids_listed = [t["id"] for t in listed["data"]]
    res.claim(
        "thread/list shows the original and the fork",
        "Works" if tid in ids_listed and fid in ids_listed else "Fails",
        f"{len(ids_listed)} thread(s) for the project folder",
    )
    await b.close()
    res.data["thread_ids"] = created
    res.save()


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
