"""The service's side of the process that reads a project's files
(:mod:`~isd_studio.workspace.reading`, which says why there is one).

Each project has a helper of its own, so that one whose drive hangs holds up that project and
no other, with no queue to manage. It is started when something is first to be read and ended
when nothing was for a while. Each request has a time. Where no answer comes, because the time
ran out and the helper was killed, or because it ended, the file is left for a later look, and
the project waits longer each time before it starts another. A helper that does not die, stuck
in its drive, is left behind, and no other is started for that folder while it is there.
"""

import json
import logging
import os
import subprocess
import sys
import threading
import time
from collections.abc import Callable
from contextlib import suppress
from pathlib import Path
from queue import Empty, SimpleQueue
from typing import IO, Any, Final

from isd_studio.workspace import reading

__all__ = ["HASH_LIMIT", "NoAnswer", "NotNow", "Reader", "Stopped"]

log = logging.getLogger(__name__)

HASH_LIMIT: Final = 256 * 1024 * 1024
"""No larger file is read."""
ANSWER_SECONDS: Final = 20.0
BYTES_A_SECOND: Final = 4 * 1024 * 1024
"""A request has :data:`ANSWER_SECONDS`, and a second more for each of this many bytes."""
WAIT_SECONDS: Final = 10.0
"""The wait before another helper after a request with no answer, doubled each time until
one is answered."""
LONGEST_WAIT_SECONDS: Final = 600.0
GIVE_UP: Final = 3
"""After this many requests for one file got no answer, it is taken as not to be read."""
IDLE_SECONDS: Final = 60.0
"""A helper that nothing was asked of for this long is ended."""
_END_SECONDS: Final = 1.0

_KEPT: Final = frozenset(
    {"SYSTEMROOT", "SYSTEMDRIVE", "WINDIR", "TEMP", "TMP", "TMPDIR"}
)
"""All that the helper gets of the service's environment, which may hold keys."""

_STUCK: dict[str, "subprocess.Popen[bytes]"] = {}
"""By folder, a helper that did not die when it was killed."""


class NoAnswer(Exception):
    """The helper was asked and did not answer: the file is left for a later look."""


class NotNow(NoAnswer):
    """No helper is asked: the folder waits after one that did not answer."""


class Stopped(Exception):
    """A look or a read was told to stop."""


def _command() -> list[str]:
    if getattr(sys, "frozen", False):  # packaging/service_entry.py
        return [sys.executable, "read-files"]
    # The file itself: isolated, with no site packages and no bytecode written.
    return [sys.executable, "-I", "-S", "-B", reading.__file__]


def _environment() -> dict[str, str]:
    kept = {name: value for name, value in os.environ.items() if name.upper() in _KEPT}
    if getattr(sys, "frozen", False):
        # What the bootloader says to a child of the same application: where it is
        # unpacked and, on Linux and macOS, where its libraries are.
        for name, value in os.environ.items():
            if name.startswith(("_PYI_", "_MEI")) or name.endswith("LIBRARY_PATH"):
                kept[name] = value
    return kept


class _Helper:
    """One helper process and the lines that it answers with."""

    def __init__(self) -> None:
        self.process = subprocess.Popen(
            _command(),
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            env=_environment(),
            cwd=os.path.abspath(os.sep),  # it holds no folder that may be taken away
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)
            | getattr(subprocess, "BELOW_NORMAL_PRIORITY_CLASS", 0),
        )
        self.answers: SimpleQueue[bytes] = SimpleQueue()
        assert self.process.stdout is not None
        threading.Thread(
            target=self._listen, args=(self.process.stdout,), daemon=True
        ).start()

    def _listen(self, stream: IO[bytes]) -> None:
        with stream:
            for line in stream:
                self.answers.put(line)
        self.answers.put(b"")

    def ask(self, request: bytes, seconds: float) -> bytes:
        """The answer, ``b""`` if the helper is gone. Raises :class:`~queue.Empty` after
        ``seconds``."""
        assert self.process.stdin is not None
        try:
            self.process.stdin.write(request)
            self.process.stdin.flush()
        except (OSError, ValueError):  # ValueError: closed by another thread
            return b""
        return self.answers.get(timeout=seconds)

    def end(self) -> bool:
        """Close its standard input, at which it ends, and kill it if that is not enough.
        False where it is still there, stuck in a drive."""
        assert self.process.stdin is not None
        with suppress(OSError):
            self.process.stdin.close()
        for last in (False, True):
            try:
                self.process.wait(_END_SECONDS)
                return True
            except subprocess.TimeoutExpired:
                if not last:
                    self.process.kill()
        return False


class Reader:
    """Reads the files of the folder ``root`` through a helper.

    One thread asks at a time; :meth:`close` may be called from another, and ends a wait.
    """

    def __init__(
        self, root: Path, *, clock: Callable[[], float] = time.monotonic
    ) -> None:
        self._root = os.fspath(root)
        self._clock = clock
        self._lock = threading.Lock()  # over the helper and whether this is closed
        self._helper: _Helper | None = None
        self._closed = False
        self._used = 0.0
        self._unanswered = 0  # requests in a row
        self._not_before = 0.0
        self._tries: dict[str, int] = {}  # by path, those without an answer

    def digest(self, path: str, stamp: tuple[int, int]) -> str | None:
        """``sha256:`` of the file at ``path`` with the size and modification time of
        ``stamp``, or None for one that is not read (see :func:`reading.answer`), for one
        larger than :data:`HASH_LIMIT`, and for one that got no answer
        :data:`GIVE_UP` times.

        Raises :class:`OSError`, ``FileNotFoundError`` where it is gone, and
        :class:`NoAnswer` and :class:`Stopped`.
        """
        try:
            reply = self._ask(path, HASH_LIMIT, stamp)
        except NotNow:
            raise
        except NoAnswer:
            self._tries[path] = self._tries.get(path, 0) + 1
            if self._tries[path] < GIVE_UP:
                raise
            del self._tries[path]
            return None
        self._tries.pop(path, None)
        sha256 = reply.get("sha256")
        return None if sha256 is None else str(sha256)

    def content(self, path: str, limit: int) -> bytes | None:
        """The bytes of a file no larger than ``limit``, or None for one that is not read.
        Raises as :meth:`digest`."""
        data = self._ask(path, limit, None).get("data")
        return None if data is None else str(data).encode("latin-1")

    def tidy(self) -> None:
        """End the helper if nothing was asked of it for :data:`IDLE_SECONDS`."""
        with self._lock:
            helper = self._helper
            if helper is None or self._clock() - self._used < IDLE_SECONDS:
                return
            self._helper = None
        self._end(helper)

    def close(self) -> None:
        """End the helper. What waits for it, and what asks after this, is told to stop."""
        with self._lock:
            self._closed = True
            helper, self._helper = self._helper, None
        if helper is not None:
            helper.answers.put(b"")
            self._end(helper)

    def _ask(
        self, path: str, limit: int, stamp: tuple[int, int] | None
    ) -> dict[str, Any]:
        request = {
            "root": os.fsencode(self._root).decode("latin-1"),
            "path": os.fsencode(path).decode("latin-1"),
            "limit": limit,
            "stamp": stamp,
        }
        size = limit if stamp is None else stamp[0]
        helper = self._running()
        try:
            line = helper.ask(
                json.dumps(request).encode("ascii") + b"\n",
                ANSWER_SECONDS + size / BYTES_A_SECOND,
            )
        except Empty:
            line = b""
        if not line:
            with self._lock:
                if self._closed:
                    raise Stopped
                self._helper = None
            self._end(helper)
            self._wait_longer()
            raise NoAnswer(path)
        self._used, self._unanswered = self._clock(), 0
        reply: dict[str, Any] = json.loads(line)
        if "errno" in reply:  # FileNotFoundError and the like, by its number
            raise OSError(reply["errno"], os.strerror(reply["errno"]), path)
        return reply

    def _running(self) -> _Helper:
        with self._lock:
            if self._closed:
                raise Stopped
            if self._helper is None:
                stuck = _STUCK.get(self._root)
                if self._clock() < self._not_before or (
                    stuck is not None and stuck.poll() is None
                ):
                    raise NotNow(self._root)
                _STUCK.pop(self._root, None)
                try:
                    self._helper = _Helper()
                except OSError as exc:
                    log.warning("%s: no process to read files: %s", self._root, exc)
                    self._wait_longer()
                    raise NoAnswer(self._root) from exc
                self._used = self._clock()
            return self._helper

    def _wait_longer(self) -> None:
        """Start no helper for a while: longer after each request with no answer."""
        self._unanswered += 1
        wait = WAIT_SECONDS * 2 ** min(self._unanswered - 1, 10)
        self._not_before = self._clock() + min(wait, LONGEST_WAIT_SECONDS)

    def _end(self, helper: _Helper) -> None:
        if not helper.end():
            _STUCK[self._root] = helper.process
