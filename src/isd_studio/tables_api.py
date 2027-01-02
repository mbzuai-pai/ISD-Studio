"""A page of a table file (``docs/design/workspace-protocol-details.md``, "Tables").

``GET /workspace/projects/{project}/table?ref=<reference>&from=&limit=&sort=&down=&find=&row=&whole=&places=``
answers with some rows of the CSV or TSV file of an artifact. It is a read like the figure
route (``figures_api``), with its way to the file and two places of its own.

A page does not cost a pass over the file. The file is read whole for where each row
stands, and again only for an order or a search that was not asked before. Those places
and orders are kept, of the last few files (``workspace.remembered``), and of no more
rows together than one file may have.
"""

import asyncio
import os
import re
from array import array
from collections.abc import Callable, Sequence
from dataclasses import dataclass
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
    of_the_version,
    read_unchanged,
)
from isd_studio.workspace import remembered, tablefiles
from isd_studio.workspace.projects import Projects
from isd_studio.workspace.reads import history_of
from isd_studio.workspace.snapshots import Kept
from isd_workspace_protocol.tables import Table

__all__ = ["tables_router"]

PAGE: Final = 200
"""Rows of a page that no ``limit`` was asked of."""
LONGEST_PAGE: Final = 10_000
MOST_CELLS: Final = 200_000
MOST_TEXT: Final = 8 * 1024 * 1024
"""Cells, and bytes of their text, that end a page before its ``limit``."""
LONGEST_FIND: Final = 200
MOST_PLACES: Final = 500
"""Rows that one request can ask the places of."""
_ROW_NUMBER = re.compile("[0-9]{1,18}")
_Files = remembered.Files[tablefiles.Index, "array[int]"]


@dataclass(frozen=True)
class _Page:
    first: int
    limit: int
    sort: int | None
    down: bool
    find: str
    row: int | None
    """A data row from 1: the page in which it stands is the one asked for."""
    whole: bool
    places: list[int] | None
    """Data rows from 1, of which the places are asked."""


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
        first: Annotated[int | None, Query(alias="from", ge=0)] = None,
        limit: Annotated[int, Query(ge=1, le=LONGEST_PAGE)] = PAGE,
        sort: Annotated[int | None, Query(ge=0)] = None,
        down: bool = False,
        find: Annotated[str, Query(max_length=LONGEST_FIND)] = "",
        row: Annotated[int | None, Query(ge=0)] = None,
        whole: bool = False,
        places: str | None = None,
    ) -> Response:
        if first is not None and row is not None:
            raise HTTPException(422, "Send “from” or “row”, not both.")
        asked = None if places is None else _row_numbers(places)
        page = _Page(first or 0, limit, sort, down, find, row, whole, asked)
        answer = partial(_answer, projects, files, project, reading, ref, page)
        return await in_turn(turns, request, answer)

    return router


def _row_numbers(places: str) -> list[int]:
    """The rows that ``places`` names, as "17,121,64" does."""
    numbers = [
        int(one) if _ROW_NUMBER.fullmatch(one) else 0 for one in places.split(",")
    ]
    if len(numbers) > MOST_PLACES or 0 in numbers:
        raise HTTPException(
            422,
            f"“places” takes the numbers of at most {MOST_PLACES} rows, each from 1 "
            "on, with commas between them.",
        )
    return numbers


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
        history = history_of(view, asked)
    info = artifact.info
    if info.kind != "artifact":
        raise HTTPException(
            422,
            "This is not a file, so there is no table to show. Open a CSV or TSV file "
            "instead.",
        )
    if info.path is None:  # outside the folder, and not this reader's to see
        raise HTTPException(404, MISSING)
    suffix = PurePath(info.path).suffix.lower()
    if suffix not in tablefiles.SUFFIXES:
        raise HTTPException(
            422,
            "A table is shown from a CSV or TSV file (.csv or .tsv), not yet from "
            "Excel or Parquet. Save the sheet as CSV, or ask your agent to write the "
            "table as CSV, and open that file.",
        )
    read = partial(
        read_unchanged,
        view,
        info.storage,
        info.path,
        tablefiles.MAX_BYTES,
        projects.data_dir,
        tablefiles.too_large,
        partial(_read, files, suffix, page),
        tablefiles.TableError,
    )

    def version(
        kept: Kept | None,
    ) -> tuple[tuple[tablefiles.Index, dict[str, object]], str]:
        made = read(kept=kept)
        return made, made[0].content

    (table, shown), content, stale = of_the_version(history, version)
    common, notes = as_content(asked, artifact, history.registered, content, stale)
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
                "decimal": table.decimal,
                **shown,
            }
        ),
        exclude_unset=True,  # a row that is not cut has no "cut"
    )


def _read(
    files: _Files,
    suffix: str,
    page: _Page,
    descriptor: int,
    status: os.stat_result,
) -> tuple[tablefiles.Index, dict[str, object]]:
    """What the opened file holds, and what the answer says of the rows of the page."""
    identity = remembered.identity(status)
    # the suffix says how the bytes are read
    with files.of((suffix, *identity)) as held:
        # two that ask for a file at once read it once
        with held.lock:
            data = None
            if held.index is None:
                data = remembered.whole(descriptor, status)
                held.index = tablefiles.index(data, suffix)
                files.trim(lambda one: len(one.starts), tablefiles.MAX_ROWS)
            table = held.index
            if page.sort is not None and page.sort >= len(table.names):
                raise tablefiles.TableError(
                    f"There is no column {page.sort + 1:,} to sort by: the table has "
                    f"{len(table.names):,}. Sort by another one, or not at all."
                )
            chosen: Sequence[int] = range(len(table.starts))
            if page.sort is not None or page.find:
                down = page.down and page.sort is not None
                wanted = (page.sort, down, tablefiles.folded(page.find))

                def ordered() -> "array[int]":
                    again = data
                    if again is None:
                        again = remembered.whole(descriptor, status)
                        if tablefiles.content_of(again) != table.content:
                            raise remembered.Changed
                    return tablefiles.order(table, again, *wanted)

                chosen = held.keep(wanted, ordered)
        first, at = page.first, None
        if page.row is not None:
            [at] = tablefiles.places(chosen, [page.row - 1])
            first = 0 if at is None else at - at % page.limit
        stands = None
        if page.places is not None:
            stands = tablefiles.places(chosen, [row - 1 for row in page.places])
        part = chosen[first : first + page.limit]
        rows = _rows(table, descriptor, part, page.whole)
        if remembered.identity(os.fstat(descriptor)) != identity:
            raise remembered.Changed
    part_of = {"total": len(chosen), "from": first, "at": at, "places": stands}
    return table, {**part_of, "rows": rows}


def _rows(
    table: tablefiles.Index, descriptor: int, chosen: Sequence[int], whole: bool
) -> list[dict[str, object]]:
    """The rows ``chosen``, or as many of the first of them as a page holds. ``whole``:
    no cell is shortened, unless one row is more than a page by itself."""
    rows: list[dict[str, object]] = []
    text = 0
    with open(descriptor, "rb", closefd=False) as stream:
        for number in chosen:
            stream.seek(table.starts[number])
            row = stream.read(table.ends[number] - table.starts[number])
            # times can be too coarse to tell of a change: the bytes themselves do
            if tablefiles.check_of(row) != table.checks[number]:
                raise remembered.Changed
            cells = table.cells(row)
            cut: list[int] = []
            if not whole:
                longest = tablefiles.LONGEST_CELL
                cut = [n for n, cell in enumerate(cells) if len(cell) > longest]
                for n in cut:
                    cells[n] = cells[n][:longest]
            elif not rows:
                cut = _fitted(cells)
            text += len("".join(cells).encode())
            # never none, however large it is
            if rows and ((len(rows) + 1) * len(cells) > MOST_CELLS or text > MOST_TEXT):
                break
            answer: dict[str, object] = {"row": number + 1, "cells": cells}
            if cut:
                answer["cut"] = cut
            rows.append(answer)
    return rows


def _fitted(cells: list[str]) -> list[int]:
    """Cut the longest cells of a row that is more than a page holds, each to the same
    size and no further than is needed, and say which."""
    # a longer cell than this cannot stay whole, whatever the others are
    sizes = [len(cell[: MOST_TEXT + 1].encode()) for cell in cells]
    if sum(sizes) <= MOST_TEXT:
        return []
    ordered = sorted(range(len(cells)), key=sizes.__getitem__)
    left = MOST_TEXT
    for at, column in enumerate(ordered):
        share = left // (len(ordered) - at)
        if sizes[column] > share:  # and so is each one after it
            break
        left -= sizes[column]
    for column in ordered[at:]:
        # by bytes, without half a character at the end
        cells[column] = cells[column][:share].encode()[:share].decode(errors="ignore")
    return sorted(ordered[at:])
