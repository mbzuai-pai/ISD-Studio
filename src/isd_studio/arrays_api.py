"""The arrays of a NumPy or Safetensors file (``docs/design/workspace-protocol-details.md``,
"Arrays").

``GET /workspace/projects/{project}/arrays?ref=<reference>`` lists what is in the ``.npy``,
``.npz`` or ``.safetensors`` file of an artifact, and
``GET …/array?ref=<reference>&name=&at=&from=&limit=&left=&across=&down=&along=&summary=``
answers with one of the arrays: its summary, and a window of its values, or, where
``down`` or ``along`` is more than 1, the same window in cells, each with the least and
the greatest of its values. They are reads like the figure route (``figures_api``), with
its way to the file and two places of their own.

The first read of a file reads all of it, a piece at a time, for its hash. What was found
is kept of the last few files (``workspace.remembered``): the entries and the hash. A
further window of the same version costs its own values.

A summary reads all values of an array. A small one is made at once, in the place of the
window that asks for it; a large one takes long, so large ones have a place of their own,
one at a time. With ``summary=0`` the answer does not wait for one: it has the summary
where it is made already, and else says with ``summarized`` that there is more to ask
for. One that cannot be made is not tried again for that version of the file. Why there
can be none is said in ``why_no_summary``, and not among the notes.

Cells are made anew for each request. Those of many values have a place of their own as
well, one at a time, so that they never wait for a summary, nor a window for them.

A request that is cancelled, as those under way are when the service ends, ends its
thread at what it reads next.
"""

import asyncio
import hashlib
import io
import os
import re
import threading
import weakref
from collections import OrderedDict
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from functools import partial
from pathlib import PurePath
from typing import IO, Annotated, Any, Final

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response

from isd_studio.changes_api import Reader
from isd_studio.reads_api import LONGEST_QUERY, asked_for, view_of
from isd_studio.structures_api import (
    AT_ONCE,
    MISSING,
    answered,
    as_content,
    found_in,
    in_turn,
    read_unchanged,
)
from isd_studio.workspace import arrayfiles, remembered
from isd_studio.workspace.projects import Projects
from isd_workspace_protocol.arrays import (
    ArrayCells,
    ArrayEntry,
    ArrayFile,
    ArraySummary,
    ArrayValues,
)

__all__ = ["arrays_router"]

ROWS: Final = 200
"""Rows of a window that no ``limit`` was asked of."""
MOST_ROWS: Final = 1_000
COLUMNS: Final = 50
MOST_COLUMNS: Final = 200
"""Of a window of values; of one in cells the cells are counted instead."""
_MOST_ASKED: Final = 1 << 53
_AT: Final = re.compile(r"[0-9]{1,18}(?:,[0-9]{1,18}){0,63}")
_MOST_KEPT: Final = 100_000
"""Arrays that are remembered, of the last files together."""
DRAWN_AT_ONCE: Final = 1
"""Cells of many values made at a time in one service."""
SUMMED_AT_ONCE: Final = 1
"""Large summaries made at a time in one service. They share Python's lock, so two at once
take as long as one after the other, and hold up everything else the more."""
_SMALL: Final = 1 << 20
"""An array of no more values has a small summary, which is made at once: about a fifth
of a second for the slowest kinds on a laptop. Waiting for a place of its own, twelve
values could wait behind two gigabytes."""
_SMALL_MEMBER: Final = 16 << 20
"""Nor is one small whose member of a ``.npz`` has more bytes than this, all of which are
read for its checksum. Cells are small by the same two numbers: of the values that are
read for them, and of a packed member, which is unpacked as far as they stand, or else of
the bytes gone through, since a few values can lie all over the file."""
_MOST_SUMMARIES: Final = 1_000
"""Summaries that are remembered, of the arrays asked of last."""
_STEP: Final = 1 << 20
_PICKLED: Final = (".pt", ".pth", ".ckpt", ".pkl", ".pickle")
_Files = remembered.Files[arrayfiles.Index, object]
# The suffix by which a file was read, what ``fstat`` tells of its version, and a name.
_Key = tuple[str, tuple[int, ...], str]


@dataclass(frozen=True)
class _Window:
    name: str
    at: list[int] | None
    first: int
    limit: int
    left: int
    across: int
    wait: bool
    """Whether the answer waits for a summary that is not made yet."""
    down: int = 1
    along: int = 1

    @property
    def in_cells(self) -> bool:
        return self.down > 1 or self.along > 1


@dataclass
class _Shown:
    one: arrayfiles.Entry
    summary: arrayfiles.Summary | None
    summarized: bool
    why_no_summary: str | None
    at: list[int]
    rows: int
    columns: int
    values: list[list[str]]
    texts_cut_at: int | None
    cells: arrayfiles.Cells | None


class _ToBeDrawn(Exception):
    """The cells that the answer is to have are of many values."""


class _ToBeSummed(Exception):
    """The summary that the answer waits for is not made yet."""

    def __init__(self, key: _Key) -> None:
        super().__init__(key)
        self.key = key


class _Summaries:
    """What came of those that were asked for last, by the version of the file and the
    name of the array: the summary, or the sentence that says why there is none. They
    stay where what else is known of the file is forgotten."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._kept: OrderedDict[_Key, arrayfiles.Summary | str] = OrderedDict()

    def get(self, key: _Key) -> arrayfiles.Summary | str | None:
        with self._lock:
            found = self._kept.get(key)
            if found is not None:
                self._kept.move_to_end(key)
            return found

    def put(self, key: _Key, made: arrayfiles.Summary | str) -> None:
        with self._lock:
            self._kept[key] = made
            while len(self._kept) > _MOST_SUMMARIES:
                self._kept.popitem(last=False)


class _Stopped(Exception):
    """The request of an answer is cancelled: its thread ends here."""


class _File(io.BufferedReader):
    """The file that one answer reads. Once ``stop`` is set no more of it is read, and
    :class:`_Stopped` ends whoever asks, also for no bytes."""

    def __init__(self, descriptor: int, stop: threading.Event) -> None:
        super().__init__(io.FileIO(descriptor, closefd=False))
        self._stop = stop

    def read(self, size: int | None = -1, /) -> bytes:
        if self._stop.is_set():
            raise _Stopped
        return super().read(size)


_UnderWay = set[tuple["asyncio.Task[Any]", threading.Event]]


@contextmanager
def _stopped_when_cancelled(under_way: _UnderWay) -> Iterator[threading.Event]:
    """The event that ends the threads of one request, set where the request is
    cancelled: uvicorn cancels those still under way when the service ends and its time
    of grace is over, and no thread ends by that.

    They are cancelled in one go, but each learns of it only after the one before has
    been logged, which is slow beside a thread that still works. So the first ends the
    threads of all of ``under_way`` that are cancelled too."""
    stop = threading.Event()
    task = asyncio.current_task()
    assert task is not None
    mine = (task, stop)
    under_way.add(mine)
    try:
        yield stop
    except asyncio.CancelledError:
        stop.set()
        for other, its_stop in under_way:
            if other.cancelling():
                its_stop.set()
        raise
    finally:
        under_way.discard(mine)


def arrays_router(projects: Projects, reader: Callable[..., Reader]) -> APIRouter:
    """The two routes, with ``reader`` as
    :func:`~isd_studio.reads_api.reads_router` takes it."""
    router = APIRouter(prefix="/workspace/projects/{project}")
    Reading = Annotated[Reader, Depends(reader)]
    turns = asyncio.Semaphore(AT_ONCE)
    summing = asyncio.Semaphore(SUMMED_AT_ONCE)
    drawing = asyncio.Semaphore(DRAWN_AT_ONCE)
    # one lock for each summary that is asked for, while it is
    making: weakref.WeakValueDictionary[_Key, asyncio.Lock] = (
        weakref.WeakValueDictionary()
    )
    files = _Files()
    summaries = _Summaries()
    under_way: _UnderWay = set()

    @router.get("/arrays", response_model=ArrayFile)
    async def arrays(
        request: Request,
        project: str,
        reading: Reading,
        ref: Annotated[str, Query(min_length=1, max_length=LONGEST_QUERY)],
    ) -> Response:
        with _stopped_when_cancelled(under_way) as stop:
            answer = partial(
                _answer, projects, files, summaries, project, reading, ref, None, stop
            )
            return await in_turn(turns, request, answer)

    @router.get("/array", response_model=ArrayValues)
    async def array(
        request: Request,
        project: str,
        reading: Reading,
        ref: Annotated[str, Query(min_length=1, max_length=LONGEST_QUERY)],
        name: Annotated[str, Query(max_length=arrayfiles.LONGEST_NAME)] = "",
        at: Annotated[str, Query(max_length=LONGEST_QUERY)] = "",
        first: Annotated[int, Query(alias="from", ge=0)] = 0,
        limit: Annotated[int, Query(ge=1, le=_MOST_ASKED)] = ROWS,
        left: Annotated[int, Query(ge=0)] = 0,
        across: Annotated[int, Query(ge=1, le=_MOST_ASKED)] = COLUMNS,
        down: Annotated[int, Query(ge=1, le=_MOST_ASKED)] = 1,
        along: Annotated[int, Query(ge=1, le=_MOST_ASKED)] = 1,
        summary: bool = True,
    ) -> Response:
        window = _Window(
            name, _places(at), first, limit, left, across, summary, down, along
        )
        _of_the_window(window)
        with _stopped_when_cancelled(under_way) as stop:
            answer = partial(
                _answer,
                projects,
                files,
                summaries,
                project,
                reading,
                ref,
                window,
                stop,
            )
            large = partial(answer, make=True)
            try:
                return await in_turn(turns, request, answer)
            except _ToBeDrawn:
                return await in_turn(drawing, request, large)
            except _ToBeSummed as wanted:
                lock = making.setdefault(wanted.key, asyncio.Lock())
            async with lock:  # a large one asked for twice at once is made once
                try:  # another may have made it while this one waited
                    return await in_turn(turns, request, answer)
                except _ToBeSummed:
                    return await in_turn(summing, request, large)
                except _ToBeDrawn:
                    pass
            return await in_turn(drawing, request, large)

    return router


def _of_the_window(window: _Window) -> None:
    """Refuse a window that no array could have."""
    if window.in_cells:
        if window.first % window.down or window.left % window.along:
            raise HTTPException(
                422,
                "Cells begin after a whole number of them: “from” takes a multiple of "
                "“down”, and “left” one of “along”.",
            )
    elif window.limit > MOST_ROWS or window.across > MOST_COLUMNS:
        raise HTTPException(
            422,
            f"A window of values has at most {MOST_ROWS:,} rows (“limit”) and "
            f"{MOST_COLUMNS} columns (“across”). More are had in cells, with “down” "
            "or “along” above 1.",
        )


def _places(at: str) -> list[int] | None:
    if not at:
        return None
    if not _AT.fullmatch(at):
        raise HTTPException(
            422,
            "“at” takes whole numbers with commas between them, one for each axis "
            "before the last two.",
        )
    return [int(one) for one in at.split(",")]


def _answer(
    projects: Projects,
    files: _Files,
    summaries: _Summaries,
    project: str,
    reading: Reader,
    ref: str,
    window: _Window | None,
    stop: threading.Event,
    make: bool = False,
) -> Response:
    """The answer to one of the two routes. Where it waits for a large summary that is
    not made, or is to have the cells of many values, it makes them if ``make`` and
    raises :class:`_ToBeSummed` or :class:`_ToBeDrawn` if not."""
    asked = asked_for(ref)
    with view_of(projects, project, reading) as view:
        artifact = found_in(view, asked)
    info = artifact.info
    if info.kind != "artifact":
        raise HTTPException(
            422,
            "This is not a file, so there are no arrays to show. Open a .npy, .npz or "
            ".safetensors file instead.",
        )
    if info.path is None:  # outside the folder, and not this reader's to see
        raise HTTPException(404, MISSING)
    suffix = PurePath(info.path).suffix.lower()
    if suffix in _PICKLED:
        raise HTTPException(
            422,
            "Studio does not open .pt, .pkl and other files that can run code when "
            "they are read. Save the arrays as .safetensors or .npz, and open that.",
        )
    if suffix not in arrayfiles.SUFFIXES:
        raise HTTPException(
            422,
            "Arrays are shown from .npy, .npz and .safetensors files. Open one of "
            "those.",
        )
    index, shown = read_unchanged(
        view,
        info.storage,
        info.path,
        arrayfiles.MAX_BYTES,
        projects.data_dir,
        arrayfiles.too_large,
        partial(_read, files, summaries, suffix, window, make, stop),
        arrayfiles.ArrayError,
    )
    common, notes = as_content(asked, artifact, info.content, index.content)
    head = {**common, "format": index.format}
    if window is None or shown is None:
        return answered(
            ArrayFile.model_validate(
                {
                    **head,
                    "notes": notes + index.notes,
                    "arrays": [_entry(one) for one in index.listed()],
                    "more": index.more,
                    "metadata": index.metadata,
                }
            )
        )
    return answered(
        ArrayValues.model_validate(
            {
                **head,
                "notes": notes + index.notes,
                "array": _entry(shown.one),
                "summary": None
                if shown.summary is None
                else ArraySummary.model_validate(shown.summary, from_attributes=True),
                "summarized": shown.summarized,
                "why_no_summary": shown.why_no_summary,
                "at": shown.at,
                "rows": shown.rows,
                "columns": shown.columns,
                "from": window.first,
                "left": window.left,
                "values": shown.values,
                "texts_cut_at": shown.texts_cut_at,
                "cells": None
                if shown.cells is None
                else ArrayCells.model_validate(shown.cells, from_attributes=True),
            }
        )
    )


def _entry(one: arrayfiles.Entry) -> ArrayEntry:
    return ArrayEntry(
        name=one.name,
        dtype=one.kind.name,
        shape=list(one.shape),
        size=one.size,
        bytes=one.bytes,
    )


def _read(
    files: _Files,
    summaries: _Summaries,
    suffix: str,
    window: _Window | None,
    make: bool,
    stop: threading.Event,
    descriptor: int,
    status: os.stat_result,
) -> tuple[arrayfiles.Index, _Shown | None]:
    """What the opened file holds, and what the answer says of the array asked."""
    identity = remembered.identity(status)

    def unchanged() -> None:
        if remembered.identity(os.fstat(descriptor)) != identity:
            raise remembered.Changed

    size = status.st_size
    # the suffix says how the bytes are read
    with files.of((suffix, *identity)) as held, _File(descriptor, stop) as stream:
        try:
            # two that ask for a file at once read it once
            with held.lock:
                if held.index is None:
                    content = _hashed(stream, size)
                    held.index = arrayfiles.index(stream, size, suffix, content)
                    files.trim(lambda one: len(one.arrays), _MOST_KEPT)
                    unchanged()  # before anything is said of what it holds
                index = held.index
            shown = None
            if window is not None:
                shown = _shown(
                    stream,
                    size,
                    index,
                    window,
                    summaries,
                    (suffix, identity, window.name),
                    make,
                )
        except (arrayfiles.ArrayError, HTTPException):
            # a file that changes under its reader can look damaged, or without an array
            unchanged()
            raise
        unchanged()
    return index, shown


def _hashed(stream: IO[bytes], size: int) -> str:
    digest = hashlib.sha256()
    stream.seek(0)
    while size and (piece := stream.read(min(size, _STEP))):
        digest.update(piece)
        size -= len(piece)
    return "sha256:" + digest.hexdigest()


def _shown(
    stream: IO[bytes],
    size: int,
    index: arrayfiles.Index,
    window: _Window,
    summaries: _Summaries,
    key: _Key,
    make: bool,
) -> _Shown:
    one = arrayfiles.entry(stream, size, index, window.name)
    if one is None:
        raise HTTPException(404, "There is no array of that name in the file.")
    why = arrayfiles.unsummed(one)  # which refuses what is not shown at all
    if window.in_cells and (refused := arrayfiles.uncelled(one)):
        raise HTTPException(422, refused)
    shape = one.shape
    at = _at(shape, window.at)
    rows = shape[-2] if len(shape) > 1 else shape[0] if shape else 1
    columns = shape[-1] if len(shape) > 1 else 1
    down = range(min(window.first, rows), min(window.first + window.limit, rows))
    across = range(min(window.left, columns), min(window.left + window.across, columns))
    if window.in_cells:
        _within(window, down, across)
    elif len(down) * len(across) > arrayfiles.MOST_VALUES:
        down = down[: arrayfiles.MOST_VALUES // len(across)]
    made = None
    if why is None:
        made = summaries.get(key)
        if made is None and window.wait:
            if not make and not _small(one):
                raise _ToBeSummed(key)
            # by the version that was opened, so a change leaves it to no later one
            try:
                made = arrayfiles.summary(stream, size, one)
            except arrayfiles.ArrayError as exc:
                made = str(exc)
            summaries.put(key, made)
    if isinstance(made, str):  # it could not be made, and is not tried again
        if window.wait:
            raise arrayfiles.ArrayError(made)
        why, made = made, None  # said beside the values
    summarized = why is not None or made is not None
    cells, cut = None, None
    values: list[list[str]] = []
    if window.in_cells:
        if not make and not _few(one, down, across):
            raise _ToBeDrawn
        cells = arrayfiles.cells(
            stream, size, one, at, down, across, window.down, window.along
        )
    else:
        # asked for by itself, as whoever wants the whole of a long text asks
        alone = window.limit == 1 and len(across) == 1
        values, cut = arrayfiles.window(stream, size, one, at, down, across, alone)
    return _Shown(one, made, summarized, why, at, rows, columns, values, cut, cells)


def _within(window: _Window, rows: range, columns: range) -> None:
    """Refuse cells that are too many, or of too many values."""
    high = len(range(0, len(rows), window.down))
    wide = len(range(0, len(columns), window.along))
    if high * max(wide, 1) > arrayfiles.MOST_VALUES:  # a row of no cells is sent too
        raise HTTPException(
            422,
            f"That is {high * max(wide, 1):,} cells, and one answer has at most "
            f"{arrayfiles.MOST_VALUES:,}. Take a larger “down” or “along”, or a "
            "smaller “limit” or “across”.",
        )
    if len(rows) * len(columns) > arrayfiles.MOST_READ:
        raise HTTPException(
            422,
            f"That is {len(rows) * len(columns):,} values to go through, and for one "
            f"answer at most {arrayfiles.MOST_READ:,} are. Take a smaller “limit” or "
            "“across”, and ask for the rest after.",
        )


def _small(one: arrayfiles.Entry) -> bool:
    return one.size <= _SMALL and one.held <= _SMALL_MEMBER


def _few(one: arrayfiles.Entry, rows: range, columns: range) -> bool:
    """Whether the cells of these values of ``one`` are soon made."""
    if len(rows) * len(columns) > _SMALL:
        return False
    if one.member is not None:
        return one.held <= _SMALL_MEMBER
    return arrayfiles.passes_over(one, rows, columns) <= _SMALL_MEMBER


def _at(shape: tuple[int, ...], asked: list[int] | None) -> list[int]:
    """The place on each axis before the last two: ``asked``, or the first of each."""
    leading = shape[:-2]
    if asked is None:
        return [0] * len(leading)
    if len(asked) != len(leading):
        raise HTTPException(
            422,
            f"“at” takes one number for each axis before the last two, and this array "
            f"has {len(leading)} of them.",
        )
    for axis, (place, length) in enumerate(zip(asked, leading, strict=True), 1):
        if place >= max(length, 1):  # an axis of no length has its place 0, of nothing
            raise HTTPException(
                422,
                f"“at” is beyond the array: its axis {axis} has {length:,} places, "
                "counted from 0.",
            )
    return asked
