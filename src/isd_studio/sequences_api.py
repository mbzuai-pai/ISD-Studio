"""The sequences of a FASTA file (``docs/design/workspace-protocol-details.md``,
"Sequences").

``GET /workspace/projects/{project}/sequences?ref=<reference>&from=&limit=&left=&across=&find=``
answers with some records of the file of an artifact, and
``GET …/sequences/find?ref=<reference>&what=&nth=&both=&after=&until=&limit=`` with where a
motif stands in them. They are reads like the array routes (``arrays_api``), with their way to
the file and two places of their own.

The first read of a file looks through all of it once, for where its records stand
(``workspace.sequencefiles``), and that is kept of the last few files
(``workspace.remembered``). A further read takes from the file the names and letters that
it answers with, and no more of them are held after it.

A request that is cancelled, as those under way are when the service ends, ends its
thread at what it reads next.
"""

import asyncio
import os
import re
import threading
from array import array
from collections.abc import Callable
from dataclasses import dataclass
from functools import partial
from pathlib import PurePath
from typing import Annotated, Any, Final

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response

from isd_studio.changes_api import Reader
from isd_studio.reads_api import LONGEST_QUERY, asked_for, view_of
from isd_studio.structures_api import (
    AT_ONCE,
    MISSING,
    StoppableFile,
    UnderWay,
    answered,
    as_content,
    found_in,
    in_turn,
    of_the_version,
    read_unchanged,
    stopped_when_cancelled,
)
from isd_studio.workspace import remembered, sequencefiles
from isd_studio.workspace.projects import Projects
from isd_studio.workspace.reads import history_of
from isd_studio.workspace.snapshots import Kept
from isd_studio.workspace.tablefiles import folded
from isd_workspace_protocol.sequences import SequenceFile, SequenceHits

__all__ = ["sequences_router"]

ROWS: Final = 200
"""Records or hits of an answer that no ``limit`` was asked of."""
MOST_ROWS: Final = 1_000
LONGEST_FIND: Final = 200
_ONE_STRAND: Final = (
    "The other strand is looked for in RNA and DNA only, and this file is read "
    "as neither."
)
_PLACE: Final = re.compile(r"([0-9]{1,10}):([0-9]{1,10})")
# What is kept of a file beside its index: the records that a ``find`` left, and how
# many of them have its words in their names.
_Found = tuple["array[int]", int]
_Files = remembered.Files[sequencefiles.Index, _Found]
_Held = remembered.Held[sequencefiles.Index, _Found]
# What a route answers with, from the index of the file and its letters.
_Of = Callable[[sequencefiles.Index, _Held, sequencefiles.Read], dict[str, Any]]


@dataclass(frozen=True)
class _Page:
    first: int
    limit: int
    left: int
    across: int
    find: str


@dataclass(frozen=True)
class _Sought:
    what: str
    nth: int | None
    both: bool
    after: tuple[int, int] | None
    """The record, from 1, and the column after which to go on."""
    until: tuple[int, int] | None
    """The record and the column, both from 1, at which and behind which no hit is
    told."""
    limit: int


def sequences_router(projects: Projects, reader: Callable[..., Reader]) -> APIRouter:
    """The two routes, with ``reader`` as
    :func:`~isd_studio.reads_api.reads_router` takes it."""
    router = APIRouter(prefix="/workspace/projects/{project}")
    Reading = Annotated[Reader, Depends(reader)]
    turns = asyncio.Semaphore(AT_ONCE)
    files = _Files()
    under_way: UnderWay = set()

    async def read(
        request: Request, project: str, reading: Reader, ref: str, of: _Of, model: type
    ) -> Response:
        with stopped_when_cancelled(under_way) as stop:
            answer = partial(
                _answer, projects, files, project, reading, ref, of, model, stop
            )
            return await in_turn(turns, request, answer)

    @router.get("/sequences", response_model=SequenceFile)
    async def sequences(
        request: Request,
        project: str,
        reading: Reading,
        ref: Annotated[str, Query(min_length=1, max_length=LONGEST_QUERY)],
        first: Annotated[int, Query(alias="from", ge=0)] = 0,
        limit: Annotated[int, Query(ge=1, le=MOST_ROWS)] = ROWS,
        left: Annotated[int, Query(ge=0)] = 0,
        across: Annotated[int, Query(ge=0, le=sequencefiles.MOST_LETTERS)] = 0,
        find: Annotated[str, Query(max_length=LONGEST_FIND)] = "",
    ) -> Response:
        page = _Page(first, limit, left, across, find)
        of = partial(_listed, page)
        return await read(request, project, reading, ref, of, SequenceFile)

    @router.get("/sequences/find", response_model=SequenceHits)
    async def find(
        request: Request,
        project: str,
        reading: Reading,
        ref: Annotated[str, Query(min_length=1, max_length=LONGEST_QUERY)],
        what: str = "",  # what it may be depends on the file, and is said there
        nth: Annotated[int | None, Query(ge=1)] = None,
        both: bool = False,
        after: Annotated[str, Query(max_length=LONGEST_QUERY)] = "",
        until: Annotated[str, Query(max_length=LONGEST_QUERY)] = "",
        limit: Annotated[int, Query(ge=1, le=MOST_ROWS)] = ROWS,
    ) -> Response:
        begun = _place(after, "after")
        if begun is not None and nth is not None and begun[0] != nth:
            raise HTTPException(
                422,
                "“after” is of another sequence than “nth”. Leave one of the two out.",
            )
        sought = _Sought(what, nth, both, begun, _place(until, "until"), limit)
        of = partial(_found, sought)
        return await read(request, project, reading, ref, of, SequenceHits)

    return router


def _place(text: str, named: str) -> tuple[int, int] | None:
    """The record and column that ``text``, of the parameter ``named``, says."""
    if not text:
        return None
    parts = _PLACE.fullmatch(text)
    if parts is None or not int(parts[1]):
        takes = (
            "what “next” of an answer before it had"
            if named == "after"
            else "a record and a column"
        )
        raise HTTPException(422, f"“{named}” takes {takes}, such as 3:120.")
    return int(parts[1]), int(parts[2])


def _answer(
    projects: Projects,
    files: _Files,
    project: str,
    reading: Reader,
    ref: str,
    of: _Of,
    model: type[SequenceFile] | type[SequenceHits],
    stop: threading.Event,
) -> Response:
    asked = asked_for(ref)
    with view_of(projects, project, reading) as view:
        artifact = found_in(view, asked)
        history = history_of(view, asked)
    info = artifact.info
    if info.kind != "artifact":
        raise HTTPException(
            422,
            "This is not a file, so there are no sequences to show. Open a FASTA file "
            "instead.",
        )
    if info.path is None:  # outside the folder, and not this reader's to see
        raise HTTPException(404, MISSING)
    if PurePath(info.path).suffix.lower() not in sequencefiles.SUFFIXES:
        *others, last = sequencefiles.SUFFIXES
        raise HTTPException(
            422,
            f"Sequences are shown from FASTA files: {', '.join(others)} and {last}. "
            "Open one of those.",
        )
    read = partial(
        read_unchanged,
        view,
        info.storage,
        info.path,
        sequencefiles.MAX_BYTES,
        projects.data_dir,
        sequencefiles.too_large,
        partial(_read, files, of, stop),
        sequencefiles.SequenceError,
    )

    def version(
        kept: Kept | None,
    ) -> tuple[tuple[sequencefiles.Index, dict[str, Any]], str]:
        made = read(kept=kept)
        return made, made[0].content

    (index, shown), content, stale = of_the_version(history, version)
    common, notes = as_content(asked, artifact, history.registered, content, stale)
    return answered(
        model.model_validate(
            {**common, **shown, "notes": notes + index.notes + shown.get("notes", [])}
        ),
        exclude_unset=True,  # a name that is not cut has no "cut"
    )


def _read(
    files: _Files,
    of: _Of,
    stop: threading.Event,
    descriptor: int,
    status: os.stat_result,
) -> tuple[sequencefiles.Index, dict[str, Any]]:
    """What the opened file holds, and what the answer says of it."""
    identity = remembered.identity(status)

    def unchanged() -> None:
        if remembered.identity(os.fstat(descriptor)) != identity:
            raise remembered.Changed

    with files.of(identity) as held, StoppableFile(descriptor, stop) as stream:
        try:
            # two that ask for a file at once look through it once
            with held.lock:
                if held.index is None:
                    index = sequencefiles.index(stream, status.st_size)
                    unchanged()  # before anything is kept or said of it
                    held.index = index
                    files.trim(lambda one: one.records, sequencefiles.MAX_RECORDS)
                index = held.index
            shown = of(index, held, sequencefiles.reading(stream))
        except Exception:
            # a file that changes under its reader can look like anything
            unchanged()
            raise
        unchanged()
    return index, shown


def _listed(
    page: _Page,
    index: sequencefiles.Index,
    held: _Held,
    read: sequencefiles.Read,
) -> dict[str, Any]:
    records: range | array[int] = range(index.records)
    named = None
    words = folded(page.find).split()
    if words:
        with held.lock:
            records, named = held.keep(
                " ".join(words),
                partial(sequencefiles.matching, index, read, words),
            )
    asked = records[page.first : page.first + page.limit]
    return {
        "letters": index.letters,
        "aligned": index.aligned,
        "records": index.records,
        "total": len(records),
        "named": named,
        "shortest": index.shortest,
        "longest": index.longest,
        "sum": index.sum,
        "from": page.first,
        "rows": sequencefiles.rows(index, read, asked, page.left, page.across),
    }


def _found(
    sought: _Sought,
    index: sequencefiles.Index,
    held: _Held,
    read: sequencefiles.Read,
) -> dict[str, Any]:
    motif = sequencefiles.motif(sought.what, index.letters, sought.both)
    records = range(index.records)
    if sought.nth is not None:
        if sought.nth > index.records:
            raise HTTPException(404, "There is no sequence of that number in the file.")
        records = range(sought.nth - 1, sought.nth)
    column = 0
    if sought.after is not None:
        record, column = sought.after
        records = range(record - 1, records.stop)
    until = None
    if sought.until is not None:
        record, before = sought.until
        until = record - 1, max(before - 1, 0)
    found = sequencefiles.search(
        index, read, motif, records, column, sought.limit, until
    )
    return {
        "notes": [_ONE_STRAND] if sought.both and not motif.nucleic else [],
        "hits": found.hits,
        "counted": found.counted,
        "whole": found.whole,
        "next": found.next,
    }
