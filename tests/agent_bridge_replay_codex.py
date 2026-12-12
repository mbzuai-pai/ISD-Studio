"""A stand-in for ``codex`` that plays back one of A02's recordings (``tests/fixtures/agent/codex``).

The recording is a conversation seen from the client: ``out`` rows are what A02's client
sent, ``in`` rows what ``codex app-server`` answered and said. This script is the server:
it walks the rows in order. It sends each ``in`` row as it comes, and at each ``out`` row
it waits for the adapter to do that thing (a thread call, ``turn/start``, ``turn/steer``,
``turn/interrupt``, or the answer to a request it sent). What the adapter asks beyond
that (``config/read``, ``model/list``, ``account/read``) is not in the walk: it is answered
from a default table.

``REPLAY_RECORDING``
    The recording. ``REPLAY_STATE``: a folder where the walk's place is kept, so that a new
    process of the same session goes on where the last one stopped, and ``log.jsonl``
    says what each client message was and whether it was the one the walk expected.

No model, no network and no Codex home are involved.
"""

import asyncio
import json
import os
import sys
import threading
from pathlib import Path
from typing import Any

Json = dict[str, Any]

# What a client does that the walk waits for.
SCRIPTED = {
    "thread/start",
    "thread/resume",
    "thread/fork",
    "turn/start",
    "turn/steer",
    "turn/interrupt",
}
RECORDING = (
    Path(os.environ["REPLAY_RECORDING"]) if "REPLAY_RECORDING" in os.environ else None
)
STATE = Path(os.environ["REPLAY_STATE"]) if "REPLAY_STATE" in os.environ else None


def log(entry: Json) -> None:
    if STATE is not None:
        with (STATE / "log.jsonl").open("a", encoding="utf-8") as handle:
            handle.write(json.dumps({"pid": os.getpid(), **entry}) + "\n")


def load() -> tuple[list[Json], Json]:
    """The walk (rows the adapter takes part in) and the recorded answer to ``initialize``."""
    assert RECORDING is not None
    rows = [json.loads(line) for line in RECORDING.read_text().splitlines() if line]
    meta, rows = rows[0].get("meta", {}), rows[1:]
    skipped: set[int] = (
        set()
    )  # ids of requests the adapter makes that are not in the walk
    init: Json = {}
    walk: list[Json] = []
    for row in rows:
        msg = row["msg"]
        method = msg.get("method")
        if row["dir"] == "out":
            if method == "initialize":
                skipped = {msg["id"]}
                init = {"id": msg["id"]}
                continue
            if method == "initialized":
                continue
            if method is not None and "id" in msg and method not in SCRIPTED:
                skipped.add(msg["id"])
                continue
            walk.append(row)
        else:
            if method is None and "id" in msg:
                if msg["id"] in skipped and msg["id"] != init.get("id"):
                    continue
                if msg["id"] == init.get("id"):
                    init["result"] = msg.get("result", {})
                    continue
            walk.append(row)
    return walk, {"codex": meta.get("codex", "0.160.1"), **init}


class Replay:
    def __init__(self, loop: asyncio.AbstractEventLoop) -> None:
        self.loop = loop
        self.walk, self.init = load()
        self.lock = threading.Lock()
        self.index = self.saved()
        self.idmap: dict[int, Any] = {}
        self.early: dict[Any, Any] = {}  # answers by request id, until their row
        self.inbox: list[Json] = []  # scripted requests not yet matched to a row
        self.wake = asyncio.Event()
        self.served: dict[int, Any] = {}
        self.waiting_for: Json | None = None

    def saved(self) -> int:
        if STATE is not None and (STATE / "position").exists():
            return int((STATE / "position").read_text())
        return 0

    def save(self) -> None:
        if STATE is not None:
            (STATE / "position").write_text(str(self.index))

    def write(self, message: Json) -> None:
        line = json.dumps(message, separators=(",", ":")) + "\n"
        with self.lock:
            sys.stdout.buffer.write(line.encode())
            sys.stdout.buffer.flush()

    async def pump(self) -> None:
        while self.index < len(self.walk):
            row = self.walk[self.index]
            msg = row["msg"]
            if row["dir"] == "in":
                if msg.get("method") is None and "id" in msg:
                    msg = {**msg, "id": self.idmap.get(msg["id"], msg["id"])}
                self.write(msg)
                self.index += 1
                self.save()
                await asyncio.sleep(0.001)
                continue
            self.waiting_for = msg
            self.settle()
            if self.waiting_for is None:
                continue  # what it waited for had come already
            log(
                {
                    "event": "waiting",
                    "row": self.index,
                    "for": msg.get("method") or "answer",
                    "id": msg.get("id"),
                }
            )
            while self.waiting_for is not None:
                self.wake.clear()
                await self.wake.wait()

    def next_request(self) -> Json | None:
        """The next row, from the walk's place, at which the client asks for something."""
        for row in self.walk[self.index :]:
            if row["dir"] == "out" and row["msg"].get("method") in SCRIPTED:
                msg: Json = row["msg"]
                return msg
        return None

    def settle(self) -> None:
        """Let the walk go on if the adapter has done what the current ``out`` row says."""
        expected = self.waiting_for
        if (
            expected is not None
            and expected.get("method") is None
            and expected["id"] in self.early
        ):
            # the answer to a request the server sent
            self.compare(expected, self.early.pop(expected["id"]))
            self.finish()
            return
        while self.inbox:
            upcoming = self.next_request()
            message = self.inbox[0]
            if upcoming is None or upcoming["method"] != message["method"]:
                # not what the recording does next: answered at once, and logged
                self.inbox.pop(0)
                log(
                    {
                        "event": "mismatch",
                        "got": message["method"],
                        "expected": (upcoming or {}).get("method"),
                    }
                )
                self.write({"id": message["id"], "result": {}})
                continue
            if expected is upcoming:
                self.inbox.pop(0)
                self.idmap[expected["id"]] = message["id"]
                self.finish()
            return  # or it comes before its row, and waits for it

    def finish(self) -> None:
        self.waiting_for = None
        self.index += 1
        self.save()
        self.wake.set()

    def compare(self, expected: Json, got: Any) -> None:
        recorded = expected.get("result", expected.get("error"))
        if recorded != got:
            log(
                {
                    "event": "differs",
                    "id": expected["id"],
                    "recorded": recorded,
                    "got": got,
                }
            )

    def client_message(self, message: Json) -> None:
        method = message.get("method")
        if method == "initialized":
            return
        if method == "initialize":
            self.write(
                {
                    "id": message["id"],
                    "result": self.init.get("result")
                    or {
                        "userAgent": "x",
                        "codexHome": "<home>",
                        "platformFamily": "unix",
                        "platformOs": "macos",
                    },
                }
            )
            return
        if method is None:
            self.answer(message)
            return
        if method not in SCRIPTED:
            self.write(
                {
                    "id": message["id"],
                    "result": self.default(method, message.get("params") or {}),
                }
            )
            return
        log({"event": "client", "method": method, "params": message.get("params")})
        self.inbox.append(message)
        self.settle()

    def answer(self, message: Json) -> None:
        """The adapter answered a request the server sent."""
        result = message.get("result", message.get("error"))
        log({"event": "answer", "id": message["id"], "result": result})
        self.early[message["id"]] = result
        self.settle()

    def default(self, method: str, params: Json) -> Json:
        if method == "config/read":
            return {"config": {}, "layers": [], "origins": {}}
        if method == "account/read":
            return {"account": None, "requiresOpenaiAuth": True}
        if method == "model/list":
            return {"data": [], "nextCursor": None}
        if method == "thread/list":
            return {"data": [], "nextCursor": None}
        return {}


def read_stdin(loop: asyncio.AbstractEventLoop, replay: Replay) -> None:
    for line in sys.stdin.buffer:
        try:
            message = json.loads(line)
        except json.JSONDecodeError:
            continue
        loop.call_soon_threadsafe(replay.client_message, message)
    log({"event": "stdin-closed"})
    os._exit(0)


async def serve() -> None:
    loop = asyncio.get_running_loop()
    replay = Replay(loop)
    threading.Thread(target=read_stdin, args=(loop, replay), daemon=True).start()
    await replay.pump()
    log({"event": "end-of-recording"})
    await asyncio.sleep(3600)


def main() -> None:
    args = sys.argv[1:]
    if args[:1] == ["--version"]:
        version = "0.160.1"
        if RECORDING is not None:
            version = load()[1]["codex"]
        sys.stdout.write(f"codex-cli {version}\n")
        return
    if args[:1] == ["app-server"]:
        asyncio.run(serve())
        return
    sys.exit(2)


if __name__ == "__main__":
    main()
