"""A session's events on disk (ADR 0002, section 11).

``FileLog`` is the core's ``EventLog`` in the released service: an append-only file of
one JSON object a line, ``.isd/runs/<run id>/events.jsonl``, with every event but the
four kinds of deltas. The service gives the file (``BridgeHost.runs``), under its own
checks of the project.

**Scrubbed before it is written.** The core has taken the session's secrets out of every
event. The log takes out what looks like a token, and writes the project folder as
``<project>`` and the home folder as ``~``, in keys as in values, in the spellings that
text takes: as it is, escaped as JSON or a shell escapes it, percent-encoded, and the
project folder also below ``~``.

**Who is signed in** is told to the log by the core before anything is written
(``hide``): the e-mail and IDs of the account are written as ``<account>``.

**Order and disk.** Events are written in the order they are given, in a thread, and
each batch is on the disk before the next one starts. ``append`` returns something to
wait for where an event has to be on the disk before anyone is told of it: an answer to
a request, and the end of a turn.

**What shows a change.** An agent may be able to write ``.isd/``. The data folder keeps,
for each log, how long it is as Studio left it and its SHA-256. Before bytes are added
it keeps them too; once they are on the disk it keeps the new length and SHA-256. A
service that stopped in between finds none, a start or all of those bytes at the end of
the file, and finishes its own write. Any other difference is someone else's: the run is
marked as altered, and nothing in the file is taken out or rewritten. Before each write
the file's identity, size and times are compared with what the last write left, and it
is read again when they differ. The whole file is hashed whenever it is opened and once
more when its session closes (ADR 0016).

What this cannot tell: a change that only takes off the end of the write that was under
way when a service stopped (it is put back, as a crash's would be); a change made and
undone between two looks; and anything done by who can write the data folder. A power
cut that leaves the file in another shape, zeros before bytes that did reach the disk
for one, reads as altered. A change
that puts identity, size and times back is found at the close or the next open and not
before. A program can do that on Windows, where the change time, which it cannot set
elsewhere, is not what ``stat`` gives (that is when the file was made) and NTFS lets it
be set.

**When it cannot write** (a full disk, something else at the path, a project taken over)
it stops for as long as this service holds the session, says so once, and keeps the
events in memory, so that the session goes on. A log that was removed is begun again and
marked.
"""

import asyncio
import base64
import bisect
import contextlib
import hashlib
import json
import logging
import os
import re
import sys
import unicodedata
from collections.abc import Awaitable, Callable, Iterable, Sequence
from pathlib import Path
from typing import Any, Final, NamedTuple, get_args
from urllib.parse import quote

from isd_agent_bridge.encoding import made_whole
from isd_agent_bridge.host import BridgeHost, LogStamp, RunLog
from isd_agent_bridge.interface import BridgeEvent, EventKind, SessionSpec
from isd_agent_bridge.redact import Redactor
from isd_workspace_protocol.refs import parse_ref

__all__ = [
    "DURABLE",
    "FileLog",
    "LogScrubber",
    "OtherSessionsLog",
    "file_logs",
    "read_event",
]

_log = logging.getLogger(__name__)

_HALF: Final = re.compile(rb"\\u[dD][89a-fA-F]")  # half a character, as JSON escapes it

DURABLE: Final[frozenset[EventKind]] = frozenset(
    {"approval.answered", "approval.resolved", "turn.ended", "input.sending"}
)
"""Events that are on the disk before a listener is given them."""

_KINDS: Final = frozenset(get_args(EventKind))
_SCHEMA: Final = 1
RESERVED: Final = 100_000
"""How far ahead of the numbers given the data folder notes them (ADR 0007, point 1:
a number is never given twice, and most deltas are in no log)."""
_NAME: Final = re.compile(r"[0-9A-Za-z-]+")
_SAID: Final = {
    "log-altered": "The record of this session in the project was changed by something "
    "other than Studio. Studio leaves the file as it is, marks it as altered and goes on "
    "recording. What it held until now may not be what happened.",
    "log-marked": "The record of this session is marked as altered: something other than "
    "Studio has changed it.",
    "log-removed": "The record of this session was removed from the project. What happened "
    "until then is no longer recorded. Studio records from here on and marks the record "
    "as altered.",
    "log-unchecked": "Studio has nothing to check the record of this session against, so "
    "it cannot tell whether it was changed.",
    "log-gap": "Part of this session is not in its record: Studio could not write it then.",
    "log-stopped": "Studio can no longer write the record of this session ({why}). What "
    "happens from now on is not recorded. The session goes on.",
}


class LogScrubber(Redactor):
    """What a log holds: no secret, nothing shaped like a token, and no path that names the
    project folder or the person's home folder."""

    def __init__(
        self, *, project: Path, home: Path, secrets: Iterable[str] = ()
    ) -> None:
        super().__init__(secrets, shapes=True)
        # how a shell writes a project under the home folder
        short: tuple[str, ...] = ()
        if project.is_relative_to(home) and project != home:
            below = project.relative_to(home).as_posix()
            short = (f"~/{below}", f"$HOME/{below}")
        self._accounts: list[str] = []
        self._account: re.Pattern[str] | None = None
        # the project first: it is most often inside the home folder
        self._places = [
            (pattern, mark)
            for folder, also, mark in ((project, short, "<project>"), (home, (), "~"))
            if (pattern := _pattern(folder, also)) is not None
        ]

    def hide(self, values: Iterable[str]) -> None:
        """Leave these out too: the e-mail and the IDs of an account, in any case and
        also percent-encoded. What is too short to be one is not searched for."""
        kept = [*self._accounts, *(v for v in values if len(v) >= 6)]
        self._accounts = list(dict.fromkeys(kept))
        spellings = {
            s
            for v in self._accounts
            for s in (v, quote(v, safe=""), quote(v, safe="@"))
        }
        if spellings:  # longest first
            found = sorted(spellings, key=len, reverse=True)
            self._account = re.compile("|".join(map(re.escape, found)), re.IGNORECASE)

    def _second(self, name: Any, taken: dict[Any, Any]) -> Any:
        while name in taken:  # two spellings of one folder: keep both entries
            name = f"{name} (again)"
        return name

    def text(self, value: str) -> str:
        value = super().text(value)
        # the folders first: a home folder may be named after its account
        for pattern, mark in self._places:
            value = pattern.sub(mark, value)
        if self._account is not None:
            value = self._account.sub("<account>", value)
        return value


def _pattern(folder: Path, also: Iterable[str]) -> re.Pattern[str] | None:
    """Finds ``folder``, and the ``also`` ways of naming it, however text writes them."""
    path = str(folder)
    if not os.path.isabs(path):
        return None
    path = os.path.normpath(path)
    if path == os.path.splitdrive(path)[0] + os.sep:
        return None  # a root holds everything
    spellings = "|".join(map(re.escape, _spellings(_names(path) | set(also))))
    # these two find a folder by any case of its name
    flags = re.IGNORECASE if sys.platform in ("darwin", "win32") else 0
    # not where the name goes on: /home/al is no part of /home/alice or /home/al.old
    return re.compile(rf"(?:{spellings})(?![\w-]|\.\w)", flags)


def _names(path: str) -> set[str]:
    """The paths that lead to ``path``."""
    paths = {path, os.path.realpath(path)}
    if sys.platform == "darwin":  # /tmp, /var and /etc are links into /private
        short = ("/tmp/", "/var/", "/etc/")
        paths |= {"/private" + p for p in paths if p.startswith(short)}
        paths |= {
            p.removeprefix("/private")
            for p in paths
            if p.startswith(tuple("/private" + s for s in short))
        }
    paths |= {unicodedata.normalize(form, p) for p in paths for form in ("NFC", "NFD")}
    if sys.platform == "win32":
        paths |= {p.replace("\\", "/") for p in paths}
    return paths


def _spellings(paths: set[str]) -> list[str]:
    """``paths`` as text may hold them, longest first."""
    if sys.platform != "win32":  # as in a shell command, without quotes
        paths = paths | {re.sub(r"""([ ()&;'"!])""", r"\\\1", p) for p in paths}
    written = set(paths)
    for p in paths:
        once = {json.dumps(p)[1:-1], json.dumps(p, ensure_ascii=False)[1:-1]}
        written |= once | {json.dumps(s)[1:-1] for s in once}  # JSON inside JSON
        encoded = {quote(p), quote(p, safe="/:")}  # as in a file: URI
        written |= encoded
        written |= {re.sub(r"%[0-9A-F]{2}", lambda m: m[0].lower(), s) for s in encoded}
    written |= {s.replace("/", "\\/") for s in written}  # as some JSON writers do
    written |= {
        re.sub(r"\\u([0-9a-f]{4})", lambda m: "\\u" + m[1].upper(), s) for s in written
    }
    return sorted(written, key=len, reverse=True)


def read_event(line: bytes) -> BridgeEvent | None:
    """One line of a log, or None where it is none. A newer Studio may have written it:
    fields that are not known are left out, and a kind that is not known is shown as a
    ``provider`` event (ADR 0002, section 11)."""
    try:
        written = json.loads(line)
        known = {
            name: written[name] for name in BridgeEvent.model_fields if name in written
        }
        if _HALF.search(line):  # written before the core mended such text, or by hand
            known = made_whole(known)
        if known["kind"] not in _KINDS:
            known["data"] = {"method": str(known["kind"])}
            known["kind"] = "provider"
        return BridgeEvent.model_validate(known)
    except (ValueError, KeyError, TypeError, RecursionError):
        return None


def _is_own(content: bytes, kept: "_Kept") -> bool:
    """Whether ``content`` is what Studio left, or that and what a write of Studio's
    that did not end left behind it."""
    if len(content) < kept.length:
        return False
    if hashlib.sha256(content[: kept.length]).hexdigest() != kept.digest:
        return False
    tail = content[kept.length :]
    # a power cut may record a file's new length without all of its bytes: zeros,
    # which no line of JSON holds
    return len(tail) <= len(kept.pending) and kept.pending.startswith(
        tail.rstrip(b"\0")
    )


def _unfinished(tail: bytes, pending: bytes) -> bytes:
    """What is still to be added where ``tail`` is what got there of ``pending``."""
    there = tail.rstrip(b"\0")
    if len(there) == len(tail):
        return pending[len(tail) :]
    # after the zeros, on a line of its own, from the first line that is not whole
    return b"\n" + pending[there.rfind(b"\n") + 1 :]


def _events(content: bytes) -> list[BridgeEvent]:
    lines = content.split(b"\n")
    events = [event for line in lines if (event := read_event(line)) is not None]
    return sorted(events, key=lambda event: event.seq)


class OtherSessionsLog(ValueError):
    """The run's log is another session's: the data folder says whose it is, and the
    list of sessions, which an agent can write, may name any run (ADR 0014, point 2)."""


class _Kept(NamedTuple):
    """What the data folder holds of a log."""

    length: int
    digest: str
    pending: bytes  # what the write under way adds after ``length``
    altered: bool
    stopped: bool  # a write failed, so the log misses what came after
    reserved: int = 0  # no number above this has been given
    session: str = ""  # whose log it is: the session that first opened it


class FileLog:
    """The events of one session, in memory and in the run's file.

    One event loop calls it. The file is read and written in a thread, by one task at a
    time.
    """

    def __init__(
        self, file: RunLog, kept: Path, scrub: LogScrubber, session: str = ""
    ) -> None:
        self._file = file
        self._session = session
        self._kept = kept
        self._scrub = scrub
        self._events: list[BridgeEvent] = []
        self._queued: list[BridgeEvent] = []
        self._waiting: list[asyncio.Future[None]] = []
        self._writer: asyncio.Task[None] | None = None
        self._check_due = False
        self._reserved = 0  # noted in the data folder: numbers up to it may be given
        self._wanted = 0  # and up to this it is to be noted next
        self._given = 0  # the highest number that an earlier service may have given
        self._report: Callable[[str, str], None] | None = None
        self._untold: list[tuple[str, str]] = []
        self._told: set[str] = set()
        # the file as Studio left it
        self._length = 0
        self._digest = hashlib.sha256()
        self._stamp: LogStamp | None = None
        self._open_line = False  # it does not end with a newline
        self._stopped = False
        self.altered = False
        self.unchecked = False  # there was nothing to check what it held against
        self.recording = True

    @classmethod
    async def open(
        cls, file: RunLog, kept: Path, scrub: LogScrubber, session: str = ""
    ) -> "FileLog":
        """The log of a run, new or with what it holds already. Raises
        ``OtherSessionsLog`` where it is another session's than ``session``."""
        log = cls(file, kept, scrub, session)
        try:
            found = await asyncio.to_thread(log._look_at_open)
        except OtherSessionsLog:
            raise  # nothing of it is read or written
        except Exception as error:  # noqa: BLE001 - whatever the file or service refuses with
            log._stop(error)
        else:
            for code in found:
                log._tell(code)
        return log

    # ---- what the core asks -----------------------------------------------------

    @property
    def given(self) -> int:
        """The highest number that may have been given, by the log and by what the data
        folder notes."""
        return max(self._events[-1].seq if self._events else 0, self._given)

    def numbered(self, seq: int) -> None:
        """``seq`` was given to an event, a delta included."""
        if seq + RESERVED // 2 > self._wanted:
            self._wanted = seq + RESERVED
            self._start_writer()

    def append(self, event: BridgeEvent) -> Awaitable[None] | None:
        """Keep ``event``. Where it has to be on the disk before anyone hears of it, what
        is returned is done once it is, or once it is known that it will not be."""
        self._events.append(event)
        if not self.recording:
            return None
        self._queued.append(event)
        done: asyncio.Future[None] | None = None
        if event.kind in DURABLE:
            done = asyncio.get_running_loop().create_future()
            self._waiting.append(done)
        self._start_writer()
        return done

    def _start_writer(self) -> None:
        if self._writer is None or self._writer.done():
            self._writer = asyncio.get_running_loop().create_task(self._write_out())

    def after(self, seq: int) -> Sequence[BridgeEvent]:
        start = bisect.bisect_right(self._events, seq, key=lambda event: event.seq)
        return self._events[start:]

    def watch(self, report: Callable[[str, str], None]) -> None:
        """``report(code, message)`` is called for what the person has to be told of the
        record, once for each code, what was found before this call included."""
        self._report = report
        untold, self._untold = self._untold, []
        for code, message in untold:
            report(code, message)

    def clean(self, text: str) -> str:
        return self._scrub.text(text)

    def hide(self, values: Sequence[str]) -> None:
        self._scrub.hide(values)

    async def check(self) -> None:
        """Read the whole file once more, after what is under way, as at an open."""
        if self.recording:
            self._check_due = True
            self._start_writer()
        await self.flush()

    async def flush(self) -> None:
        """Until everything that was appended is written, or will not be."""
        while self._writer is not None and not self._writer.done():
            await asyncio.shield(self._writer)

    # ---- on the loop ------------------------------------------------------------

    def _tell(self, code: str, why: str = "") -> None:
        if code in self._told:
            return
        self._told.add(code)
        message = _SAID[code].format(why=why)
        if self._report is None:
            self._untold.append((code, message))
        else:
            self._report(code, message)

    def _stop(self, error: Exception) -> None:
        self.recording = False
        self._queued.clear()
        _log.warning("a session's record cannot be written: %s", type(error).__name__)
        self._tell("log-stopped", why=getattr(error, "strerror", None) or str(error))

    async def _write_out(self) -> None:
        while (
            self._queued
            or self._waiting
            or self._check_due
            or self._wanted > self._reserved
        ):
            batch, self._queued = self._queued, []
            waiting, self._waiting = self._waiting, []
            check, self._check_due = self._check_due, False
            found: list[str] = []
            if self._wanted > self._reserved:  # whether or not the log can be written
                try:
                    await asyncio.to_thread(self._reserve, self._wanted)
                except Exception as error:  # noqa: BLE001 - as in ``open``
                    self._reserved = self._wanted  # not tried at every event
                    _log.warning("event numbers not noted: %s", type(error).__name__)
            try:
                if batch and self.recording:
                    found = await asyncio.to_thread(self._write, batch)
                if check and self.recording:
                    found += await asyncio.to_thread(self._verify)
            except Exception as error:  # noqa: BLE001 - as in ``open``
                self._stop(error)
            finally:
                for done in waiting:
                    if not done.done():
                        done.set_result(None)
            for code in found:
                self._tell(code)

    # ---- in a thread ------------------------------------------------------------

    def _line(self, event: BridgeEvent) -> bytes:
        written = event.model_dump(mode="json")
        written["data"] = self._scrub(written["data"])
        written["raw"] = self._scrub(written["raw"])
        text = json.dumps(written, ensure_ascii=False, separators=(",", ":"))
        # half a surrogate pair goes back to the escape it came as
        return text.encode("utf-8", "backslashreplace") + b"\n"

    def _write(self, events: list[BridgeEvent]) -> list[str]:
        found: list[str] = []
        unsure = b""  # what may be partly in the file when this fails
        try:
            stamp = self._file.stamp()
            if stamp != self._stamp:
                self._look_again(stamp, found)
            added = b"".join(map(self._line, events))
            if self._open_line:  # someone else's unfinished line stays one of its own
                added = b"\n" + added
                self._open_line = False
            self._keep(pending=added)
            unsure = added
            self._stamp = self._file.append(added)
            unsure = b""
            self._length += len(added)
            self._digest.update(added)
            if self._stamp.size != self._length:  # something else wrote beside this
                self._look_again(self._stamp, found)
            # the write is done: from here a shorter file is someone else's doing
            self._keep(flush_drive=False)
        except BaseException:
            self._stopped = True
            with contextlib.suppress(Exception):
                self._keep(pending=unsure)
            raise
        return found

    def _reserve(self, upto: int) -> None:
        # only the number: after an open that failed, what stands of the file is all
        # that is known of it
        kept = _load(self._kept)
        if kept is not None:
            _replace(self._kept, _written(kept._replace(reserved=upto)))
        self._reserved = upto

    def _verify(self) -> list[str]:
        found: list[str] = []
        self._look_again(self._file.stamp(), found)  # reads and hashes all of it
        if found:
            self._keep()
        return found

    def _look_again(self, stamp: LogStamp | None, found: list[str]) -> None:
        """The file is not as the last write left it, by what tells without reading."""
        content = None if stamp is None else self._file.read()
        if content is None and not self._length:
            self._stamp = None  # nothing had been written
            return
        if content is not None and self._is_as_left(content):
            self._stamp = stamp  # only touched
            return
        found.append("log-removed" if content is None else "log-altered")
        self._mark()
        self._take_as_left(content or b"")
        self._stamp = None if content is None else stamp

    def _is_as_left(self, content: bytes) -> bool:
        return (
            len(content) == self._length
            and hashlib.sha256(content).digest() == self._digest.digest()
        )

    def _take_as_left(self, content: bytes) -> None:
        self._length = len(content)
        self._digest = hashlib.sha256(content)
        self._open_line = bool(content) and not content.endswith(b"\n")

    def _mark(self) -> None:
        self.altered = True
        with contextlib.suppress(Exception):  # the data folder's record is what counts
            self._file.mark_altered()

    def _look_at_open(self) -> list[str]:
        kept = _load(self._kept)
        if kept is not None and self._session not in ("", kept.session):
            if kept.session:
                raise OtherSessionsLog("the record of this run is another session's")
        elif kept is not None:
            self._session = kept.session  # it stays whose it was
        if kept is not None:
            self._given = kept.reserved  # whatever fails from here
        try:
            return self._take_up(kept)
        except BaseException:
            if kept is not None:  # so that the next open says what is missing
                with contextlib.suppress(Exception):
                    latest = _load(self._kept) or kept  # it may have gone on since
                    _replace(self._kept, _written(latest._replace(stopped=True)))
            raise

    def _take_up(self, kept: "_Kept | None") -> list[str]:
        found: list[str] = []
        stamp = self._file.stamp()
        content = None if stamp is None else self._file.read()
        # first: whatever fails from here, the numbers go on above these
        self._events = _events(content or b"")
        if kept is None:
            if content:
                self.unchecked = True
                found.append("log-unchecked")
        else:
            self.altered = marked = kept.altered
            if content is None and not kept.length:
                content = b""  # the first write did not get there
            if content is None:
                found.append("log-removed")
            elif not _is_own(content, kept):
                found.append("log-altered")
            elif rest := _unfinished(content[kept.length :], kept.pending):
                # the write that was under way, finished as every write is: what is
                # there is kept first, zeros and all, so that a stop before its record
                # is no alteration either
                there = kept._replace(
                    length=len(content),
                    digest=hashlib.sha256(content).hexdigest(),
                    pending=rest,
                )
                _replace(self._kept, _written(there))
                stamp = self._file.append(rest)
                content += rest
                self._events = _events(content)
            if found:
                self._mark()
            elif marked:
                found.append("log-marked")
            if kept.stopped:
                found.append("log-gap")
        self._take_as_left(content or b"")
        self._stamp = stamp
        # noted before a number is given, and well above it
        self._reserved = self._wanted = self.given + RESERVED
        self._keep()
        return found

    def _keep(self, pending: bytes = b"", *, flush_drive: bool = True) -> None:
        kept = _Kept(
            self._length,
            self._digest.hexdigest(),
            pending,
            self.altered,
            self._stopped,
            self._reserved,
            self._session,
        )
        _replace(self._kept, _written(kept), flush_drive=flush_drive)


def _written(kept: _Kept) -> bytes:
    record = {
        **kept._asdict(),
        "schema": _SCHEMA,
        "pending": base64.b64encode(kept.pending).decode("ascii"),
    }
    return json.dumps(record).encode("ascii")


def _load(path: Path) -> _Kept | None:
    try:
        record: dict[str, Any] = json.loads(path.read_bytes())
        return _Kept(
            int(record["length"]),
            str(record["digest"]),
            base64.b64decode(record["pending"], validate=True),
            bool(record["altered"]),
            bool(record["stopped"]),
            int(record.get("reserved", 0)),
            str(record.get("session", "")),
        )
    except (OSError, ValueError, KeyError, TypeError):
        return None


def _replace(path: Path, data: bytes, *, flush_drive: bool = True) -> None:
    """Put ``data`` at ``path``, whole or not at all, for its owner only, on the disk.

    With ``flush_drive`` False a power cut may bring back what was there before, which
    will do for a record that the one before it stands in for."""
    for folder in (path.parent.parent, path.parent):
        folder.mkdir(mode=0o700, exist_ok=True)
    temporary = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    flags = os.O_WRONLY | os.O_CREAT | os.O_TRUNC | getattr(os, "O_BINARY", 0)
    descriptor = os.open(temporary, flags, 0o600)
    with os.fdopen(descriptor, "wb") as file:
        file.write(data)
        file.flush()
        os.fsync(file.fileno())
    os.replace(temporary, path)
    if flush_drive and sys.platform != "win32":  # Windows has no way to ask
        folder_descriptor = os.open(path.parent, os.O_RDONLY)
        try:
            # once for both: a full flush takes the file's bytes with it
            _sync(folder_descriptor)
        finally:
            os.close(folder_descriptor)


def _sync(descriptor: int) -> None:
    os.fsync(descriptor)
    if sys.platform == "darwin":  # fsync leaves the drive's own cache unflushed here
        import fcntl

        with contextlib.suppress(OSError):
            fcntl.fcntl(descriptor, fcntl.F_FULLFSYNC)


def file_logs(
    host: BridgeHost, *, home: Path
) -> Callable[[str, str, SessionSpec], Awaitable[FileLog]]:
    """What the core is given as ``logs``: each session's file in its run."""

    async def opened(session_id: str, run_id: str, spec: SessionSpec) -> FileLog:
        project = parse_ref(spec.project.uri).project or ""
        if not _NAME.fullmatch(run_id) or not _NAME.fullmatch(project):
            raise ValueError("a session's record needs its project and its run")
        kept = host.data_dir / "agent-logs" / project / f"{run_id}.json"
        scrub = LogScrubber(project=spec.working_directory, home=home)
        file = host.runs.events(spec.project, run_id)
        return await FileLog.open(file, kept, scrub, session=session_id)

    return opened
