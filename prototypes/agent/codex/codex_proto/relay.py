"""An asyncio relay measured end to end: runtime -> bridge -> SSE over HTTP -> consumer.

The bridge side is a FastAPI app under uvicorn in the same event loop that starts the
runtime, as the service would. The consumer is a raw socket client that parses the
event stream and stamps each event when it arrives.
"""

from __future__ import annotations

import asyncio
import json
import socket
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any

import uvicorn
from fastapi import FastAPI
from fastapi.responses import StreamingResponse

Json = dict[str, Any]


def percentile(values: list[float], q: float) -> float:
    ordered = sorted(values)
    if not ordered:
        return float("nan")
    index = min(len(ordered) - 1, max(0, round(q * (len(ordered) - 1))))
    return ordered[index]


@dataclass
class Sample:
    seq: int
    method: str
    emitted_ms: float | None  # the runtime's own timestamp on the notification
    read_ms: float  # when the bridge read it from the pipe
    sent_ms: float = 0.0  # when the bridge handed it to the SSE response
    client_ms: float = 0.0  # when the consumer parsed it


@dataclass
class Relay:
    queue: asyncio.Queue[Json | None] = field(default_factory=asyncio.Queue)
    samples: dict[int, Sample] = field(default_factory=dict)
    seq: int = 0
    port: int = 0
    _server: uvicorn.Server | None = None
    _task: asyncio.Task[None] | None = None

    def feed(self, message: Json) -> None:
        """Called for each runtime notification as the bridge reads it."""
        now = time.time() * 1000
        self.seq += 1
        emitted = message.get("emittedAtMs")
        self.samples[self.seq] = Sample(
            self.seq,
            str(message.get("method")),
            float(emitted) if emitted else None,
            now,
        )
        self.queue.put_nowait({"seq": self.seq, "method": message.get("method")})

    def app(self) -> FastAPI:
        app = FastAPI()
        relay = self

        @app.get("/stream")
        async def stream() -> StreamingResponse:
            async def events() -> Any:
                while True:
                    item = await relay.queue.get()
                    if item is None:
                        return
                    relay.samples[item["seq"]].sent_ms = time.time() * 1000
                    yield f"id: {item['seq']}\ndata: {json.dumps(item)}\n\n"

            return StreamingResponse(events(), media_type="text/event-stream")

        return app

    async def start(self) -> None:
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", 0))
            self.port = int(probe.getsockname()[1])
        config = uvicorn.Config(
            self.app(),
            host="127.0.0.1",
            port=self.port,
            log_level="warning",
            loop="asyncio",
        )
        self._server = uvicorn.Server(config)
        self._task = asyncio.create_task(self._server.serve())
        for _ in range(100):
            if self._server.started:
                return
            await asyncio.sleep(0.05)
        raise RuntimeError("uvicorn did not start")

    async def consume(self, expected: Callable[[], int], idle: float = 1.5) -> None:
        """Read the event stream until nothing has arrived for ``idle`` seconds."""
        reader, writer = await asyncio.open_connection("127.0.0.1", self.port)
        writer.write(
            b"GET /stream HTTP/1.1\r\nHost: localhost\r\nAccept: text/event-stream\r\n\r\n"
        )
        await writer.drain()
        got = 0
        try:
            while True:
                try:
                    line = await asyncio.wait_for(reader.readline(), idle)
                except TimeoutError:
                    break
                if not line:
                    break
                text = line.decode(errors="replace").strip()
                if text.startswith("data:"):
                    payload = json.loads(text[5:])
                    self.samples[payload["seq"]].client_ms = time.time() * 1000
                    got += 1
        finally:
            writer.close()
        self.received = got

    received: int = 0

    async def stop(self) -> None:
        self.queue.put_nowait(None)
        if self._server is not None:
            self._server.should_exit = True
        if self._task is not None:
            await asyncio.wait_for(self._task, 10)

    def stats(self) -> Json:
        done = [s for s in self.samples.values() if s.client_ms]
        pipe = [s.read_ms - s.emitted_ms for s in done if s.emitted_ms]
        hop = [s.client_ms - s.read_ms for s in done]
        total = [s.client_ms - s.emitted_ms for s in done if s.emitted_ms]

        def block(values: list[float]) -> Json:
            return {
                "n": len(values),
                "p50_ms": round(percentile(values, 0.5), 2),
                "p95_ms": round(percentile(values, 0.95), 2),
                "max_ms": round(max(values), 2) if values else None,
            }

        return {
            "events": len(done),
            "runtime_to_bridge": block(pipe),
            "bridge_to_consumer": block(hop),
            "runtime_to_consumer": block(total),
        }


async def replay(
    relay: Relay,
    messages: list[Json],
    interval_ms: float,
    busy: Callable[[], Awaitable[None]] | None = None,
) -> None:
    """Feed recorded notifications into the relay at a fixed rate, stamped as just emitted."""
    consumer = asyncio.create_task(relay.consume(lambda: len(messages)))
    await asyncio.sleep(0.2)
    for message in messages:
        stamped = dict(message)
        stamped["emittedAtMs"] = time.time() * 1000
        relay.feed(stamped)
        await asyncio.sleep(interval_ms / 1000)
    await consumer
