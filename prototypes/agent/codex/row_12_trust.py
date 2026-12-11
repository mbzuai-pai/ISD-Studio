"""Check: which calls make Codex write a project trust entry into the user's config.toml.

Runs only in the test home. Nothing here reaches a model: the test home is signed out, so a
turn started in it ends with a 401 from the service, and the script interrupts it as soon as
its first message is stored (a thread has no record to resume before its first turn).

For each of thread/start, thread/resume and thread/fork it reads the ``projects`` section of
the user layer (``config/read``) before and after the call, with and without Studio's trust
entry. It then checks what the entry does to a folder that is already trusted, and to a
project-level ``.codex/config.toml`` (a marker MCP server in it shows whether it applies).
"""

from __future__ import annotations

import asyncio
import sys
from pathlib import Path

from codex_proto import env, fakeproject
from codex_proto.results import RowResults
from codex_proto.rpc import AppServer, RpcError
from codex_proto.session import (
    fork_params,
    resume_params,
    text_input,
    thread_params,
)

MARKER_SERVER = "a02_marker"


def server_for(tag: str, project: Path) -> AppServer:
    return AppServer(
        codex=env.codex_binary(),
        cwd=project,
        stderr_path=env.logs() / f"trust-{tag}.err",
        record_path=env.recordings() / f"trust-{tag}.raw.jsonl",
        codex_home=env.test_home(),
    )


async def trust_of(server: AppServer, project: Path) -> str | None:
    """The trust level the user layer holds for the folder, or None when there is no entry."""
    cfg = await server.request("config/read", {"includeLayers": False})
    projects = cfg["config"].get("projects") or {}
    entry = projects.get(str(project))
    return None if entry is None else str(entry.get("trust_level"))


async def count_entries(server: AppServer) -> int:
    cfg = await server.request("config/read", {"includeLayers": False})
    return len(cfg["config"].get("projects") or {})


async def persist_thread(project: Path, tag: str) -> str:
    """A thread with a stored first message, started with the trust entry, in its own process."""
    server = server_for(f"{tag}-seed", project)
    await server.start()
    await server.initialize()
    started = await server.request(
        "thread/start", thread_params(project, model=env.model())
    )
    thread_id = str(started["thread"]["id"])
    await server.request(
        "turn/start",
        {
            "threadId": thread_id,
            "input": [text_input("hi")],
            "model": env.model(),
            "effort": "low",
        },
    )
    await server.wait_notification(
        lambda m: (
            m["method"] == "item/completed"
            and m["params"]["item"]["type"] == "userMessage"
        ),
        30,
    )
    turn = [m for m in server.seen if m["method"] == "turn/started"][-1]["params"][
        "turn"
    ]["id"]
    await server.request("turn/interrupt", {"threadId": thread_id, "turnId": turn})
    await server.wait_notification(lambda m: m["method"] == "turn/completed", 30)
    await server.close()
    return thread_id


def fresh(name: str, marker: bool = False) -> Path:
    project = fakeproject.make_project(env.scratch(), name)
    if marker:
        (project / ".codex").mkdir()
        (project / ".codex" / "config.toml").write_text(
            f'[mcp_servers.{MARKER_SERVER}]\ncommand = "/nonexistent-a02-marker"\n'
        )
    return project


async def start_case(
    name: str, trust: str | None, preset: str = "project"
) -> tuple[Path, str]:
    """thread/start in a fresh folder; returns the folder and what the user layer holds after."""
    project = fresh(name)
    server = server_for(name, project)
    await server.start()
    await server.initialize()
    before = await trust_of(server, project)
    await server.request(
        "thread/start",
        thread_params(project, model=env.model(), preset=preset, trust=trust),
    )
    after = await trust_of(server, project)
    await server.close()
    return project, f"entry before {before}, after {after}"


async def move_case(method: str, trust: str | None) -> tuple[bool, str]:
    """thread/resume or thread/fork of a stored thread; returns (wrote an entry, evidence)."""
    label = "with" if trust else "without"
    name = f"trust-{method}-{label}"
    project = fresh(name)
    thread_id = await persist_thread(project, name)
    server = server_for(name, project)
    await server.start()
    await server.initialize()
    before = await trust_of(server, project)
    count_before = await count_entries(server)
    maker = resume_params if method == "resume" else fork_params
    params = maker(project, thread_id, model=env.model(), trust=trust)
    try:
        await server.request(f"thread/{method}", params)
        outcome = "call ok"
    except RpcError as exc:
        outcome = f"call error: {exc.error.get('message')}"
    after = await trust_of(server, project)
    count_after = await count_entries(server)
    await server.close()
    text = (
        f"{label} the entry: {outcome}; entry before {before}, after {after}; "
        f"entries in the user layer {count_before} then {count_after}"
    )
    return after is not None, text


async def marker_listed(
    project: Path, tag: str, preset: str, trust: str | None
) -> bool:
    server = server_for(tag, project)
    await server.start()
    await server.initialize()
    started = await server.request(
        "thread/start",
        thread_params(
            project, model=env.model(), preset=preset, trust=trust, ephemeral=True
        ),
    )
    listing = await server.request(
        "mcpServerStatus/list", {"threadId": started["thread"]["id"]}
    )
    names = [entry["name"] for entry in listing["data"]]
    await server.close()
    return MARKER_SERVER in names


async def main() -> None:
    res = RowResults("trust")
    env.test_home()  # refuses unless the folder is a marked test home

    _, with_entry = await start_case("trust-start-with", "untrusted")
    _, without = await start_case("trust-start-without", None)
    _, thread_trusted = await start_case("trust-start-thread-trusted", "trusted")
    _, read_only = await start_case("trust-start-read-only", None, preset="ask")
    res.claim(
        "thread/start with workspace-write writes a trust entry unless Studio's thread config sets untrusted",
        "Works"
        if "after None" in with_entry and "after trusted" in without
        else "Fails",
        f"with the untrusted entry: {with_entry}; without: {without}",
    )
    res.claim(
        "thread/start with the read-only sandbox writes no trust entry, with or without Studio's entry",
        "Works" if "after None" in read_only else "Fails",
        f"without the entry, read-only: {read_only}",
    )
    res.claim(
        "a thread config that says trusted writes no entry either (it applies to the thread only)",
        "Works" if "after None" in thread_trusted else "Fails",
        thread_trusted,
    )
    for method in ("resume", "fork"):
        wrote_with, text_with = await move_case(method, "untrusted")
        wrote_without, text_without = await move_case(method, None)
        res.claim(
            f"thread/{method} writes no trust entry, with or without Studio's entry",
            "Works" if not (wrote_with or wrote_without) else "Fails",
            f"{text_with}. {text_without}. Studio sends the entry on {method} all the same (one helper)",
        )

    # An already trusted folder (marked by a start without the entry), then the untrusted entry.
    seeded, _ = await start_case("trust-already", None)
    server = server_for("already", seeded)
    await server.start()
    await server.initialize()
    before = await trust_of(server, seeded)
    await server.request(
        "thread/start", thread_params(seeded, model=env.model(), ephemeral=True)
    )
    after = await trust_of(server, seeded)
    await server.close()
    res.claim(
        "a thread with the untrusted entry leaves an existing trusted entry as it was",
        "Works" if before == after == "trusted" else "Fails",
        f"entry before {before}, after {after}",
    )

    # A project-level .codex/config.toml: a marker MCP server in it shows whether it applies.
    cases = (
        (
            "folder not in config.toml; untrusted entry; project preset",
            None,
            "untrusted",
            "project",
        ),
        ("folder not in config.toml; no entry; read-only preset", None, None, "ask"),
        (
            "folder not in config.toml; trusted in the thread config; project preset",
            None,
            "trusted",
            "project",
        ),
        (
            "folder not in config.toml; no entry; project preset (writes the entry)",
            None,
            None,
            "project",
        ),
        (
            "folder already trusted in config.toml; untrusted entry; project preset",
            "seed",
            "untrusted",
            "project",
        ),
    )
    results: dict[str, bool] = {}
    for number, (label, seed, trust, preset) in enumerate(cases):
        project = fresh(f"trust-layer-{number}", marker=True)
        if seed:
            await marker_listed(project, f"layer-{number}-seed", "project", None)
        results[label] = await marker_listed(project, f"layer-{number}", preset, trust)
    reason = None
    probe = fresh("trust-layer-reason", marker=True)
    server = server_for("layer-reason", probe)
    await server.start()
    await server.initialize()
    layers = await server.request(
        "config/read", {"includeLayers": True, "cwd": str(probe)}
    )
    for layer in layers.get("layers", []):
        if layer["name"].get("type") == "project":
            reason = layer.get("disabledReason")
    await server.close()
    res.data["project_config_applies"] = results
    res.data["project_layer_disabled_reason"] = reason
    not_loaded = not results[cases[0][0]] and not results[cases[1][0]]
    stays_loaded = results[cases[4][0]]
    res.claim(
        "with Studio's untrusted entry, the project's own .codex/config.toml is not loaded, unless the user's config.toml already trusts the folder",
        "Works" if not_loaded and stays_loaded else "Fails",
        "a marker MCP server in the project's .codex/config.toml is listed by mcpServerStatus/list when the layer applies. "
        + "; ".join(
            f"{k}: {'applies' if v else 'does not apply'}" for k, v in results.items()
        )
        + f". config/read with the folder as cwd lists the project layer as disabled with the reason: {reason!r}",
    )
    res.claim(
        "hooks and execution policies of the project layer (named in the same reason) are switched off with the layer",
        "Not tested",
        "only a marker MCP server was observed; no hook or execution policy file was written",
    )
    res.save()


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
