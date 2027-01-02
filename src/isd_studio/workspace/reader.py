"""The service's side of the process that reads a project's files
(:mod:`~isd_studio.workspace.reading`, which says why there is one).

Each project has a helper of its own, so that one whose drive hangs holds up that project and
no other, with no queue to manage. It is started when something is first to be read and ended
when nothing was for a while. A helper that says nothing for a while about a request is taken
to hang, and killed; while it reads a long file it says that it goes on, so that a large file
on a slow drive is not taken for that. Where no answer comes, because it was killed, ended or
could not be started, the file is left for a later look, and the project waits longer each
time before it starts another. A helper that does not die, stuck in its drive, is left
behind, and no other is started for that folder while it is there.

A file that got no answer is one to ask for last (:meth:`Reader.unheard`). After
:data:`SILENT_AFTER` requests in a row got none, whatever the files, the folder is taken not
to answer (:attr:`Reader.silent`) until one is answered.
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
"""The longest that a helper may say nothing about a request."""
WAIT_SECONDS: Final = 10.0
"""The wait before another helper after a request with no answer, doubled each time until
one is answered."""
LONGEST_WAIT_SECONDS: Final = 600.0
SILENT_AFTER: Final = 3
"""After this many requests in a row without an answer, the folder is taken not to answer."""
GIVE_UP: Final = 3
"""Each time one file has had this many requests without an answer, it is taken as not to be
read."""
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
    """No helper is asked: the folder waits after one that did not answer, or none is to be
    had."""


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
        """The answer, ``b""`` if the helper is gone. Raises :class:`~queue.Empty` once it
        has said nothing for ``seconds``."""
        assert self.process.stdin is not None
        try:
            self.process.stdin.write(request)
            self.process.stdin.flush()
        except (OSError, ValueError):  # ValueError: closed by another thread
            return b""
        while (line := self.answers.get(timeout=seconds)) == reading.GOING_ON:
            pass
        return line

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
        self._unheard: dict[str, int] = {}  # by path, requests without an answer
        self.spent = 0.0  # seconds spent on requests, answered or not
        self.lost = 0.0  # those of them that went to requests with no answer

    @property
    def silent(self) -> bool:
        """Whether the folder is taken not to answer: requests in a row have not been."""
        return self._unanswered >= SILENT_AFTER

    @property
    def ready(self) -> bool:
        """Whether a request would be tried now, and not turned down for the wait."""
        return self._clock() >= self._not_before

    def unheard(self, path: str) -> bool:
        """Whether a request for the file went without an answer, and none came since."""
        return path in self._unheard

    def digest(self, path: str, stamp: tuple[int, int]) -> str | None:
        """``sha256:`` of the file at ``path`` with the size and modification time of
        ``stamp``, or None for one that is not read (see :func:`reading.answer`), for one
        larger than :data:`HASH_LIMIT`, and for each time that it has had :data:`GIVE_UP`
        requests without an answer.

        Raises :class:`OSError`, ``FileNotFoundError`` where it is gone, and
        :class:`NoAnswer` and :class:`Stopped`.
        """
        return self._hashed(path, stamp, None)[0]

    def copy(
        self, path: str, stamp: tuple[int, int], into: Path, name: str
    ) -> tuple[str | None, int | None]:
        """:meth:`digest`, and the bytes that are hashed written to ``name`` in
        ``.isd/snapshots/`` of the project at ``into``, which is there, and is durable only
        after :meth:`flush`. Returns the hash, and the error's number where no copy was
        written, else None; with no hash there is no copy."""
        return self._hashed(path, stamp, (into, name))

    def flush(self, into: Path, name: str, size: int) -> None:
        """Make durable the copy ``name`` of ``size`` bytes that :meth:`copy` wrote to the
        project at ``into``. Raises :class:`OSError`, which is the copy's and not a
        file's, and :class:`NoAnswer` and :class:`Stopped`."""
        request = {
            "flush": name,
            "into": os.fsencode(into).decode("latin-1"),
            "size": size,
        }
        self._exchange(name, request)

    def _hashed(
        self,
        path: str,
        stamp: tuple[int, int],
        into: tuple[Path, str] | None,
    ) -> tuple[str | None, int | None]:
        try:
            reply = self._ask(path, HASH_LIMIT, stamp, into)
        except NotNow:
            raise
        except NoAnswer:
            self._unheard[path] = self._unheard.get(path, 0) + 1
            if self._unheard[path] % GIVE_UP:
                raise
            return None, None
        self._unheard.pop(path, None)
        sha256, unkept = reply.get("sha256"), reply.get("unkept")
        return None if sha256 is None else str(sha256), (
            None if unkept is None else int(unkept)
        )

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
        self,
        path: str,
        limit: int,
        stamp: tuple[int, int] | None,
        into: tuple[Path, str] | None = None,
    ) -> dict[str, Any]:
        request = {
            "root": os.fsencode(self._root).decode("latin-1"),
            "path": os.fsencode(path).decode("latin-1"),
            "limit": limit,
            "stamp": stamp,
        }
        if into is not None:
            request["into"] = [os.fsencode(into[0]).decode("latin-1"), into[1]]
        return self._exchange(path, request)

    def _exchange(self, path: str, request: dict[str, Any]) -> dict[str, Any]:
        """One request about ``path`` and the answer to it."""
        helper = self._running()
        began = self._clock()
        try:
            line = helper.ask(
                json.dumps(request).encode("ascii") + b"\n", ANSWER_SECONDS
            )
        except Empty:
            line = b""
        if not line:
            with self._lock:
                if self._closed:
                    raise Stopped
                self._helper = None
            self._end(helper)
            took = self._clock() - began
            self.spent += took
            self.lost += took
            self._wait_longer()
            raise NoAnswer(path)
        self._used, self._unanswered = self._clock(), 0
        self.spent += self._used - began
        reply: dict[str, Any] = json.loads(line)
        if "errno" in reply:  # FileNotFoundError and the like, by its number
            raise OSError(reply["errno"], os.strerror(reply["errno"]), path)
        return reply

    def _running(self) -> _Helper:
        with self._lock:
            if self._closed:
                raise Stopped
            if self._helper is None:
                if not self.ready:
                    raise NotNow(self._root)
                stuck = _STUCK.get(self._root)
                if stuck is not None and stuck.poll() is None:
                    self._wait_longer()  # none can be asked: no answer either
                    raise NotNow(self._root)
                _STUCK.pop(self._root, None)
                try:
                    self._helper = _Helper()
                except OSError as exc:
                    log.warning("%s: no process to read files: %s", self._root, exc)
                    self._wait_longer()
                    raise NotNow(self._root) from exc  # not the file's doing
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
