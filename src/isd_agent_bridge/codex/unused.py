"""Which Codex threads have had no turn yet.

Codex writes a thread's record at its first turn, so before that ``thread/resume`` answers
"no rollout found", and it answers the same for a thread that was deleted. After a service
restart the adapter has to tell the two apart: a thread that never had a turn lost
nothing and is started again, and a deleted one is not replaced by an empty one (ADR 0002,
section 11: the session opens read-only).

The adapter writes a mark when it starts a thread and removes it before it asks for the
thread's first turn; it writes it again if Codex refuses that request, so that no turn began.
A mark holds the thread's native ID and nothing else, in a file of the data directory that
only its owner may use. ``resume`` looks at the mark only when Codex says there is no record.
A mark that is missing, or that cannot be read or trusted, means "not unused": the session
opens read-only, and no empty thread takes the place of a conversation.

A mark stays on a thread that had a turn only if it could not be removed. It is harmless while
the thread has its record, because the resume works and the mark is not asked; a successful
resume removes it. A thread deleted before that is replaced by an empty one.
"""

import contextlib
import logging
import os
import stat
import sys
import time
from collections.abc import Callable
from pathlib import Path

log = logging.getLogger(__name__)

# A thread that has been unused this long is not worth starting again: its mark goes at the
# next start of the service, and the session then opens read-only.
KEEP = 30 * 24 * 3600.0
MAX_NAME = 180  # characters of an escaped ID: a file name may be 255 bytes long
_PLAIN = frozenset("abcdefghijklmnopqrstuvwxyz0123456789-_")


class UnusedThreads:
    """The marks of one data directory. A mark never raises: a failure is "not marked"."""

    def __init__(
        self, data_dir: Path, *, clock: Callable[[], float] = time.time
    ) -> None:
        self.directory = data_dir / "run" / "codex-unused-threads"
        self._clock = clock

    def path(self, native_id: str) -> Path | None:
        """The file of ``native_id``'s mark, or None for an ID that cannot name one."""
        if not native_id:
            return None
        try:
            name = "".join(
                char
                if char in _PLAIN
                else "".join(f"%{byte:02x}" for byte in char.encode("utf-8"))
                for char in native_id
            )
        except UnicodeEncodeError:
            return None  # a lone surrogate: not text a file can be named by
        if len(name) > MAX_NAME:
            return None
        return self.directory / name

    def mark(self, native_id: str) -> bool:
        """Write the mark of a thread that has had no turn. True if it is written."""
        path = self.path(native_id)
        if path is None:
            return False
        try:
            self._make_directory()
            temporary = path.with_name(f".{path.name}.{os.getpid()}.tmp")
            descriptor = os.open(
                temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600
            )
            with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
                handle.write(native_id)
                handle.flush()
                os.fsync(handle.fileno())  # a half-written mark is no mark
            os.replace(temporary, path)
        except (OSError, UnicodeEncodeError):
            log.debug(
                "the mark of an unused thread could not be written", exc_info=True
            )
            return False
        return True

    def clear(self, native_id: str) -> None:
        """Remove the mark of a thread: a turn is asked of it, or it has been replaced."""
        path = self.path(native_id)
        if path is None:
            return
        try:
            path.unlink(missing_ok=True)
        except OSError:
            # a mark that stays is the safe side; the next successful resume removes it
            log.debug("the mark of a thread could not be removed", exc_info=True)

    def is_marked(self, native_id: str) -> bool:
        """True only if the mark exists, is the owner's, and holds this ID and nothing else."""
        path = self.path(native_id)
        if path is None:
            return False
        try:
            status = path.lstat()
            if not stat.S_ISREG(status.st_mode):
                return False  # a link or anything but a file is not a mark
            if sys.platform != "win32" and (
                status.st_uid != os.geteuid() or status.st_mode & 0o022
            ):
                return (
                    False  # not the owner's, or writable by others: not to be trusted
                )
            return path.read_text(encoding="utf-8") == native_id
        except (OSError, UnicodeDecodeError):
            return False

    def sweep(self) -> int:
        """Remove the marks, and the temporaries a dead write left, older than ``KEEP``."""
        removed = 0
        try:
            entries = list(self.directory.iterdir())
        except OSError:
            return 0
        now = self._clock()
        for path in entries:
            try:
                if now - path.lstat().st_mtime > KEEP:
                    path.unlink()
                    removed += 1
            except OSError:
                continue
        return removed

    def _make_directory(self) -> None:
        for folder in (self.directory.parent, self.directory):
            folder.mkdir(exist_ok=True, mode=0o700)
            if sys.platform != "win32":
                with contextlib.suppress(OSError):
                    folder.chmod(0o700)
