"""The harness side of the permission prompt: answers what the stand-in server asks.

The stand-in's `permission_prompt` tool writes `<id>.request.json` into a folder and
waits for `<id>.answer.json`. This broker polls the folder and answers through a
`decide` function. The default denies: when in doubt the harness denies.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

Json = dict[str, Any]
Decide = Callable[[Json], Json | None]  # None: leave the request pending


def deny(_request: Json) -> Json:
    return {"behavior": "deny", "message": "Denied by the harness."}


def allow(request: Json) -> Json:
    return {"behavior": "allow", "updatedInput": request["input"]}


class PromptBroker:
    def __init__(self, folder: Path, decide: Decide = deny) -> None:
        self.folder = folder
        self.decide = decide
        self.requests: list[Json] = []
        self.answered: dict[str, float] = {}
        self._task: asyncio.Task[None] | None = None

    def start(self) -> None:
        self.folder.mkdir(parents=True, exist_ok=True)
        self._task = asyncio.create_task(self._run())

    async def stop(self) -> None:
        if self._task:
            self._task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._task

    async def _run(self) -> None:
        seen: set[str] = set()
        while True:
            for path in sorted(self.folder.glob("*.request.json")):
                request_id = path.name.removesuffix(".request.json")
                if request_id in seen:
                    continue
                request: Json = json.loads(path.read_text(encoding="utf-8"))
                request["_seen_at"] = time.monotonic()
                self.requests.append(request)
                answer = self.decide(request)
                if answer is None:
                    continue  # left pending; the caller answers or voids it later
                seen.add(request_id)
                self.answer(request_id, answer)
            await asyncio.sleep(0.05)

    def answer(self, request_id: str, answer: Json) -> None:
        target = self.folder / f"{request_id}.answer.json"
        target.write_text(json.dumps(answer), encoding="utf-8")
        self.answered[request_id] = time.monotonic()
