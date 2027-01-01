"""A page of a table file (``docs/design/workspace-protocol-details.md``, "Tables").

``GET /workspace/projects/{project}/table?ref=<reference>&from=&limit=&sort=&down=&find=``
answers with some rows of the CSV or TSV file of an artifact. It is a read like the figure
route (``figures_api``), with its way to the file and two places of its own.

A page does not cost a pass over the file. The file is read whole for where each row
stands, and again only for an order or a search that was not asked before. Those places
and orders are kept, of the last few files, which are known again by what was opened
(device, inode, size and times). No text of the rows is kept.
"""

import asyncio
import os
import threading
import zlib
from array import array
from collections import OrderedDict
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from functools import partial
from pathlib import PurePath
from typing import Annotated, Final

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
    opened_file,
)
from isd_studio.workspace import tablefiles
from isd_studio.workspace.projects import Projects
from isd_workspace_protocol.tables import Table

__all__ = ["tables_router"]

FILES: Final = 4
"""Files whose rows are remembered, for one route in one service."""
ORDERS: Final = 4
"""Orders and searches remembered of each of them."""
PAGE: Final = 200
"""Rows of a page that no ``limit`` was asked of."""
LONGEST_PAGE: Final = 500
MOST_CELLS: Final = 200_000
MOST_TEXT: Final = 8 * 1024 * 1024
"""Cells, and bytes of their text, that end a page before its ``limit``."""
LONGEST_FIND: Final = 200
_TRIES: Final = 3


@dataclass(frozen=True)
class _Page:
    first: int
    limit: int
    sort: int | None
    down: bool
    find: str


@dataclass
class _Held:
    """What is remembered of one file, made while ``lock`` is held."""

    lock: threading.Lock = field(default_factory=threading.Lock)
    index: tablefiles.Index | None = None
    orders: "OrderedDict[tuple[int | None, bool, str], array[int]]" = field(
        default_factory=OrderedDict
    )


class _Files:
    """The last files that were asked for."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._held: OrderedDict[tuple[object, ...], _Held] = OrderedDict()

    def held(self, key: tuple[object, ...]) -> _Held:
        with self._lock:
            found = self._held.setdefault(key, _Held())
            self._held.move_to_end(key)
            while len(self._held) > FILES:
                self._held.popitem(last=False)
            return found

    def drop(self, key: tuple[object, ...]) -> None:
        with self._lock:
            self._held.pop(key, None)


class _Changed(Exception):
    """The file is no longer what it was when it was opened, or when it was read."""


def tables_router(projects: Projects, reader: Callable[..., Reader]) -> APIRouter:
    """The route, with ``reader`` as :func:`~isd_studio.reads_api.reads_router` takes it."""
    router = APIRouter(prefix="/workspace/projects/{project}")
    Reading = Annotated[Reader, Depends(reader)]
    turns = asyncio.Semaphore(AT_ONCE)
    files = _Files()

    @router.get("/table", response_model=Table)
    async def table(
        request: Request,
        project: str,
        reading: Reading,
        ref: Annotated[str, Query(min_length=1, max_length=LONGEST_QUERY)],
        first: Annotated[int, Query(alias="from", ge=0)] = 0,
        limit: Annotated[int, Query(ge=1, le=LONGEST_PAGE)] = PAGE,
        sort: Annotated[int | None, Query(ge=0)] = None,
        down: bool = False,
        find: Annotated[str, Query(max_length=LONGEST_FIND)] = "",
    ) -> Response:
        page = _Page(first, limit, sort, down, find)
        answer = partial(_answer, projects, files, project, reading, ref, page)
        return await in_turn(turns, request, answer)

    return router


def _answer(
    projects: Projects,
    files: _Files,
    project: str,
    reading: Reader,
    ref: str,
    page: _Page,
) -> Response:
    asked = asked_for(ref)
    with view_of(projects, project, reading) as view:
        artifact = found_in(view, asked)
    info = artifact.info
    if info.kind != "artifact":
        raise HTTPException(422, "Send the reference of a table file.")
    if info.path is None:  # outside the folder, and not this reader's to see
        raise HTTPException(404, MISSING)
    suffix = PurePath(info.path).suffix.lower()
    if suffix not in tablefiles.SUFFIXES:
        raise HTTPException(
            422,
            "A table is read from a CSV or TSV file (.csv or .tsv); Excel and Parquet "
            "files cannot be read yet.",
        )
    for _ in range(_TRIES):
        with opened_file(
            view,
            info.storage,
            info.path,
            tablefiles.MAX_BYTES,
            projects.data_dir,
            tablefiles.too_large,
        ) as (descriptor, status):
            try:
                table, total, rows = _read(files, descriptor, status, suffix, page)
            except _Changed:
                continue
            except tablefiles.TableError as exc:
                raise HTTPException(422, str(exc)) from exc
            except OSError as exc:
                raise HTTPException(404, MISSING) from exc
        common, notes = as_content(asked, artifact, info.content, table.content)
        return answered(
            Table.model_validate(
                {
                    **common,
                    "notes": notes + table.notes,
                    "columns": [
                        {"name": name, "kind": kind, "longest": longest}
                        for name, kind, longest in zip(
                            table.names, table.kinds, table.longest, strict=True
                        )
                    ],
                    "rows_in_file": len(table.starts),
                    "total": total,
                    "from": page.first,
                    "rows": rows,
                }
            ),
            exclude_unset=True,  # a row that is not cut has no "cut"
        )
    raise HTTPException(
        503, "The file changes while it is read. Try again once it is written."
    )


def _identity(status: os.stat_result) -> tuple[int, ...]:
    return (
        status.st_dev,
        status.st_ino,
        status.st_size,
        status.st_mtime_ns,
        status.st_ctime_ns,
    )


def _read(
    files: _Files,
    descriptor: int,
    status: os.stat_result,
    suffix: str,
    page: _Page,
) -> tuple[tablefiles.Index, int, list[dict[str, object]]]:
    """What the opened file holds, how many rows ``find`` left, and those of the page."""
    identity = _identity(status)
    key = (suffix, *identity)  # the suffix says how the bytes are read
    held = files.held(key)
    try:
        # two that ask for a file at once read it once
        with held.lock:
            data = None
            if held.index is None:
                data = _whole(descriptor, status)
                held.index = tablefiles.index(data, suffix)
            table = held.index
            if page.sort is not None and page.sort >= len(table.names):
                raise tablefiles.TableError(
                    f"There is no column {page.sort}: the table has {len(table.names):,}, "
                    "counted from 0."
                )
            chosen: Sequence[int] = range(len(table.starts))
            if page.sort is not None or page.find:
                down = page.down and page.sort is not None
                wanted = (page.sort, down, page.find.casefold())
                found = held.orders.get(wanted)
                if found is None:
                    if data is None:
                        data = _whole(descriptor, status)
                        if tablefiles.content_of(data) != table.content:
                            raise _Changed
                    found = tablefiles.order(table, data, *wanted)
                    held.orders[wanted] = found
                    while len(held.orders) > ORDERS:
                        held.orders.popitem(last=False)
                held.orders.move_to_end(wanted)
                chosen = found
        rows = _rows(table, descriptor, chosen[page.first : page.first + page.limit])
        if _identity(os.fstat(descriptor)) != identity:
            raise _Changed
    except _Changed:
        files.drop(key)
        raise
    except tablefiles.TableError:
        if held.index is None:
            files.drop(key)
        raise
    return table, len(chosen), rows


def _whole(descriptor: int, status: os.stat_result) -> bytes:
    """The whole file, unless it changed since ``status``, which is from its opening."""
    with open(descriptor, "rb", closefd=False) as stream:
        stream.seek(0)
        # Ask for its size and no more. macOS keeps a freed block for the next request
        # that fits in it: asked for the limit, each pass left another block of the
        # file's size in the process.
        data = stream.read(status.st_size + 1)
    if _identity(os.fstat(descriptor)) != _identity(status):
        raise _Changed
    return data


def _rows(
    table: tablefiles.Index, descriptor: int, chosen: Sequence[int]
) -> list[dict[str, object]]:
    rows: list[dict[str, object]] = []
    text = 0
    with open(descriptor, "rb", closefd=False) as stream:
        for number in chosen:
            stream.seek(table.starts[number])
            row = stream.read(table.ends[number] - table.starts[number])
            # times can be too coarse to tell of a change: the bytes themselves do
            if zlib.crc32(row) != table.checks[number]:
                raise _Changed
            cells = table.cells(row)
            cut = [
                n for n, cell in enumerate(cells) if len(cell) > tablefiles.LONGEST_CELL
            ]
            for n in cut:
                cells[n] = cells[n][: tablefiles.LONGEST_CELL]
            text += len("".join(cells).encode())
            # never none, however large it is
            if rows and ((len(rows) + 1) * len(cells) > MOST_CELLS or text > MOST_TEXT):
                break
            answer: dict[str, object] = {"row": number + 1, "cells": cells}
            if cut:
                answer["cut"] = cut
            rows.append(answer)
    return rows
