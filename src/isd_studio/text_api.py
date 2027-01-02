"""Some lines of a text file (``docs/design/workspace-protocol-details.md``, "Text").

``GET /workspace/projects/{project}/text?ref=<reference>&from=&limit=&find=&near=&only=&whole=``
answers with lines of the file of an artifact, whatever its name: a script, the log of a
run, a report, or a sequence or structure file that no other viewer reads. It is a read
like the table route (``tables_api``).

The file is read whole once, for where its lines stand (``workspace.textfiles``), and
piece by piece for a new search; a page reads the pieces that hold its lines, and what a
search found is named by reading those that have some. A file that
is still being written is answered as it was when it was opened.
"""

import asyncio
import os
from collections.abc import Callable
from dataclasses import dataclass
from functools import partial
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
from isd_studio.workspace import remembered, textfiles
from isd_studio.workspace.projects import Projects
from isd_studio.workspace.reads import View, history_of, located
from isd_studio.workspace.snapshots import Kept
from isd_studio.workspace.tablefiles import folded
from isd_workspace_protocol.text import TextFile

__all__ = ["text_router"]

PAGE: Final = 500
"""Lines of a page that no ``limit`` was asked of."""
LONGEST_PAGE: Final = 10_000
LONGEST_FIND: Final = 200
_Files = remembered.Files[textfiles.Index, textfiles.Found]


@dataclass(frozen=True)
class _Page:
    first: int
    limit: int
    find: str
    near: int
    """The line around which the lines with ``find`` are named, where not all are."""
    only: bool
    """Only the lines with ``find``: ``first`` and ``limit`` count among those."""
    whole: bool


def text_router(projects: Projects, reader: Callable[..., Reader]) -> APIRouter:
    """The route, with ``reader`` as :func:`~isd_studio.reads_api.reads_router` takes it."""
    router = APIRouter(prefix="/workspace/projects/{project}")
    Reading = Annotated[Reader, Depends(reader)]
    turns = asyncio.Semaphore(AT_ONCE)
    files = _Files()

    @router.get("/text", response_model=TextFile)
    async def text(
        request: Request,
        project: str,
        reading: Reading,
        ref: Annotated[str, Query(min_length=1, max_length=LONGEST_QUERY)],
        first: Annotated[int, Query(alias="from", ge=0)] = 0,
        limit: Annotated[int, Query(ge=1, le=LONGEST_PAGE)] = PAGE,
        find: Annotated[str, Query(max_length=LONGEST_FIND)] = "",
        near: Annotated[int, Query(ge=0)] = 0,
        only: bool = False,
        whole: bool = False,
    ) -> Response:
        page = _Page(first, limit, find, near, only, whole)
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
        history = history_of(view, asked)
    info = artifact.info
    if info.kind != "artifact":
        raise HTTPException(
            422, "This is not a file, so there is no text to show. Open a file instead."
        )
    if info.path is None:  # outside the folder, and not this reader's to see
        raise HTTPException(404, MISSING)
    read = partial(
        read_unchanged,
        view,
        info.storage,
        info.path,
        textfiles.MAX_BYTES,
        projects.data_dir,
        textfiles.too_large,
        partial(_read, files, page, asked.parsed().version),
        textfiles.TextError,
    )

    def version(
        kept: Kept | None,
    ) -> tuple[tuple[textfiles.Index, dict[str, object]], str]:
        made = read(kept=kept)
        return made, made[0].content

    # The file first: a log that has only grown is read on in from what is remembered.
    (index, shown), content, stale = of_the_version(history, version, file_first=True)
    common, notes = as_content(asked, artifact, history.registered, content, stale)
    # ``starts[-1]`` is the file's size; ``size`` is that of the text, without line ends.
    if stale and _longer(view, info.storage, info.path, index.starts[-1]):
        shown["more"] = True
    if "more" in shown and asked.parsed().version == index.content:
        common["state"] = "stale"  # an older version, whose lines are still there
    return answered(
        TextFile.model_validate(
            {
                **common,
                "notes": notes + index.notes,
                "lines_in_file": index.lines,
                "longest": index.longest,
                "size": index.size,
                "read_as": textfiles.read_as(index),
                "from": page.first,
                **shown,
            }
        ),
        exclude_unset=True,  # a line that is not cut has no "cut"
    )


def _longer(view: View, storage: str, path: str, size: int) -> bool:
    """Whether the file has more bytes than ``size``."""
    file = located(view, storage, path)
    try:
        return file is not None and file.stat().st_size > size
    except OSError:
        return False


def _read(
    files: _Files,
    page: _Page,
    version: str | None,
    descriptor: int,
    status: os.stat_result,
) -> tuple[textfiles.Index, dict[str, object]]:
    """What the opened file holds, and what the answer says of the lines of the page."""
    opened = remembered.identity(status)

    def read_before(identity: tuple[int, ...], index: textfiles.Index) -> bool:
        """Whether this was made of the ``version`` that the reference names, of the
        same file, which has only grown since: the person reads on in it."""
        same = identity[:2] == opened[:2]  # the device and the inode
        longer = index.starts[-1] < status.st_size
        return same and longer and index.content == version

    with (
        files.of(opened, read_before) as held,
        open(descriptor, "rb", closefd=False) as stream,
    ):
        read = partial(remembered.taken, stream)

        word = folded(page.find)
        search: textfiles.Found | None = None
        named: textfiles.Named | None = None
        before = total = stretches = None
        # two that ask for a file at once read it once
        with held.lock:
            if held.index is None:
                held.index = textfiles.index(remembered.as_opened(descriptor, status))
            index = held.index
            # An older version is read on in. Its end has to be there still: a run that
            # is started again over its log may write the same first lines, and no more.
            if index.starts[-1] < status.st_size:
                textfiles.check_end(index, read)
            if page.find:
                search = held.keep(word, partial(textfiles.search, index, read, word))
                named, before = textfiles.around(index, read, search, word, page.near)
                total = search.total
                stretches = textfiles.along(index, search)
        if search is not None and page.only:
            lines = textfiles.page_found(
                index, read, search, word, page.first, page.limit, page.whole
            )
        else:
            lines = textfiles.page(index, read, page.first, page.limit, page.whole)
        now = os.fstat(descriptor)
        # a file that has only grown still holds the version: its pieces were checked
        if now.st_size <= index.starts[-1] and remembered.identity(now) != opened:
            raise remembered.Changed
    times = None if named is None else named.times
    shown: dict[str, object] = {
        "lines": lines,
        "found": None if named is None else named.lines.tolist(),
        "found_times": None if times is None else times.tolist(),
        "found_before": before,
        "found_total": total,
        "found_along": stretches,
        "times_before": None if named is None else named.earlier,
        "times_total": None if search is None else search.times[-1],
    }
    if now.st_size > index.starts[-1]:
        shown["more"] = True
    return index, shown
