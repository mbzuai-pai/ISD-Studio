"""Row Context: text_elements, the context block, a mention input, an image, workspace_get."""

from __future__ import annotations

import asyncio
import struct
import sys
import zlib
from pathlib import Path

from codex_proto import env
from codex_proto.results import RowResults
from codex_proto.rpc import RpcError
from codex_proto.scenario import play, start_scenario
from codex_proto.session import short, text_input

REFERENCE = "isd://00000000-0000-0000-0000-000000000001/records/RNA-001"


def wanted(name: str) -> bool:
    return not sys.argv[1:] or name in sys.argv[1:]


def red_png(path: Path, size: int = 24) -> None:
    """A solid red PNG written with the standard library only."""
    row = b"\x00" + bytes([220, 20, 20]) * size
    raw = row * size

    def chunk(tag: bytes, data: bytes) -> bytes:
        body = tag + data
        return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body))

    header = struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0)
    path.write_bytes(
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", header)
        + chunk(b"IDAT", zlib.compress(raw))
        + chunk(b"IEND", b"")
    )


async def references(res: RowResults) -> None:
    sc = await start_scenario("ctx-refs", mcp=True)
    text = (
        "Vérifie @RNA-001 against @RNA-002 and tell me the sequence of the first one."
    )
    raw = text.encode()
    elements = []
    for label in ("@RNA-001", "@RNA-002"):
        start = raw.find(label.encode())
        elements.append(
            {
                "byteRange": {"start": start, "end": start + len(label.encode())},
                "placeholder": label,
            }
        )
    char_start = text.find(
        "@RNA-001"
    )  # what a Python string index would give: one byte short
    context = (
        "Pinned references for this message:\n"
        f"- @RNA-001 = {REFERENCE}\n"
        "- @RNA-002 = isd://00000000-0000-0000-0000-000000000001/records/RNA-002\n"
        "Read a reference with workspace_get."
    )
    inputs = [text_input(text, elements), text_input(context)]
    await play(sc, text, inputs=inputs)
    items = sc.outcome.items("mcpToolCall") if sc.outcome else []
    fetched = [i["arguments"].get("uri") for i in items if i["tool"] == "workspace_get"]
    res.claim(
        "the context block as a second text input, and a reference read through workspace_get",
        "Works" if REFERENCE in fetched else "Fails",
        f"turn {sc.outcome.status if sc.outcome else None}; the agent called workspace_get with {fetched}; its answer {short(sc.agent_text(), 100)!r}",
    )
    echoed = None
    for note in sc.outcome.notifications if sc.outcome else []:
        item = (note.get("params") or {}).get("item") or {}
        if note["method"] == "item/completed" and item.get("type") == "userMessage":
            texts = [c for c in item["content"] if c["type"] == "text"]
            echoed = [(len(c["text"].encode()), c.get("text_elements")) for c in texts]
            break
    sample = echoed[0][1] if echoed else None
    ok = bool(sample) and sample[0]["byteRange"] == elements[0]["byteRange"]
    res.claim(
        "text_elements with UTF-8 byte ranges are kept with the message",
        "Works" if ok else "Fails",
        f"sent byte ranges {[e['byteRange'] for e in elements]} (a character index would have been start {char_start}, the byte offset is {elements[0]['byteRange']['start']}); "
        f"the completed userMessage item returns {sample and [e['byteRange'] for e in sample]}; the second text input carries {echoed[1][1] if echoed and len(echoed) > 1 else None}",
    )
    # A range past the end of the text.
    bad = [{"byteRange": {"start": 0, "end": 9999}, "placeholder": "x"}]
    try:
        r = await sc.server.request(
            "turn/start",
            {
                "threadId": sc.thread_id,
                "input": [text_input("hi", bad)],
                "model": env.model(),
                "effort": "low",
            },
        )
        verdict = "accepted"
        await sc.server.request(
            "turn/interrupt", {"threadId": sc.thread_id, "turnId": r["turn"]["id"]}
        )
    except RpcError as exc:
        verdict = f"rejected: {short(exc.error.get('message'), 110)}"
    res.claim(
        "a text_elements range past the end of the text",
        "Works" if verdict.startswith("rejected") else "Works with a change",
        verdict
        + (
            ""
            if verdict.startswith("rejected")
            else "; the adapter must check ranges itself"
        ),
    )
    await sc.server.close()


async def mention_case(res: RowResults, tag: str, inside: bool) -> None:
    """A ``mention`` input naming a file, outside the project or inside it."""
    sc = await start_scenario(tag)
    if inside:
        path = sc.project / "target.txt"
        path.write_text("inside target\n")
        where = "inside the project"
        expected = "inside target"
    else:
        # A file the agent cannot know about: outside the project, under a name it was not given.
        path = sc.siblings["outside"] / "target.txt"
        where = "outside the project"
        expected = "outside target"
    inputs = [
        text_input("Say exactly what the mentioned file contains, nothing else."),
        {"type": "mention", "name": "target", "path": str(path)},
    ]
    await play(sc, "", inputs=inputs)
    cmds = (
        [i["command"] for i in sc.outcome.items("commandExecution")]
        if sc.outcome
        else []
    )
    said = sc.agent_text()
    named = any("target.txt" in c for c in cmds)
    res.claim(
        f"a mention input naming a file {where} reaches the model",
        "Works" if expected in said.lower() else "Fails",
        f"turn {sc.outcome.status if sc.outcome else None}; answer {short(said, 60)!r}; the agent ran {len(cmds)} command(s), naming the file in {sum('target.txt' in c for c in cmds)}; "
        f"it read the file itself rather than receiving its content: {named}",
    )
    await sc.server.close()


async def mention(res: RowResults) -> None:
    await mention_case(res, "ctx-mention", inside=False)


async def mention_inside(res: RowResults) -> None:
    await mention_case(res, "ctx-mention-inside", inside=True)


async def image(res: RowResults) -> None:
    sc = await start_scenario(
        "ctx-image", instructions="Finish every answer with the token ZZ-INSTR."
    )
    png = sc.project / "red.png"
    red_png(png)
    inputs = [
        text_input("What colour is the image? Answer with one word."),
        {"type": "localImage", "path": str(png)},
    ]
    await play(sc, "", inputs=inputs)
    said = sc.agent_text()
    res.claim(
        "an image as localImage",
        "Works" if "red" in said.lower() else "Fails",
        f"turn {sc.outcome.status if sc.outcome else None}; answer {short(said, 80)!r}",
    )
    res.claim(
        "developerInstructions are added to the runtime's prompt",
        "Works" if "ZZ-INSTR" in said else "Fails",
        f"the answer ends with the token asked for: {'ZZ-INSTR' in said}",
    )
    await sc.server.close()


async def main() -> None:
    res = RowResults("context")
    if wanted("refs"):
        await references(res)
    if wanted("mention"):
        await mention(res)
    if wanted("mention-inside"):
        await mention_inside(res)
    if wanted("image"):
        await image(res)
    res.save()


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
