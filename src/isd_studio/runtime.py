"""Loopback service owned by the desktop process."""

import os
import platform
import socket
import sys
import threading

import uvicorn
from fastapi import FastAPI

app = FastAPI()


@app.get("/health")
def health() -> dict[str, str | int]:
    return {"status": "ok", "pid": os.getpid(), "python": platform.python_version()}


def main() -> None:
    config = uvicorn.Config(
        app,
        loop="asyncio",
        http="h11",
        ws="none",
        log_config=None,
        timeout_graceful_shutdown=2,
    )
    server = uvicorn.Server(config)

    def stop_when_owner_exits() -> None:
        sys.stdin.buffer.read()
        server.should_exit = True

    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        print(listener.getsockname()[1], flush=True)
        threading.Thread(target=stop_when_owner_exits, daemon=True).start()
        server.run(sockets=[listener])


if __name__ == "__main__":
    main()
