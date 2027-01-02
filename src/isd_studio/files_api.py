"""``GET …/files``: one folder of a project, or the files of the whole of it that a search
finds, for the window's list of files (``docs/design/workspace-protocol-details.md``,
"Files"). What is listed and what is left out is in :mod:`~isd_studio.workspace.browse`.

A folder may hold very many entries, or lie on a disk that does not answer. So each answer
is made on a thread of its own that nothing waits for at the end of the service, and one
that comes no further is given up, as is one whose client has hung up. No more than
:data:`AT_ONCE` of the threads are there for one project, those that were given up and have
not come back from the disk included, and as many again for searches, so that a folder that
is opened does not wait for what somebody typed.
"""

import asyncio
import contextlib
import os
import threading
import time
import weakref
from collections.abc import Awaitable, Callable, Sequence
from datetime import UTC, datetime, timedelta
from functools import partial
from typing import Annotated, Final

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.concurrency import run_in_threadpool

from isd_studio.changes_api import Reader, open_to_read, readable
from isd_studio.commands_api import project_number
from isd_studio.reads_api import LONGEST_QUERY
from isd_studio.structures_api import answered
from isd_studio.workspace import browse
from isd_studio.workspace.projects import Project, Projects
from isd_studio.workspace.reads import View, artifacts_at
from isd_studio.workspace.registry import RegistryBusy, RegistryError
from isd_studio.workspace.store import head
from isd_studio.workspace.viewers import viewer_of
from isd_workspace_protocol.files import FileList, FileMatches, FoundFile, ListedFile
from isd_workspace_protocol.refs import (
    ParsedRef,
    RefError,
    ResourceRef,
    Segment,
    format_ref,
)

__all__ = ["files_router"]

AT_ONCE: Final = 2
"""Folders that are listed for one project at a time, and searches: the others wait, with no
thread."""
STALLED: Final = 15.0
"""Seconds in which an answer comes no further before it is given up, as a call that old
says that a folder does not answer."""
PAGE: Final = 200
MOST: Final = 1000
LONGEST_FIND: Final = 200

_NOT_A_FOLDER: Final = (
    "A folder is named by its path in the project, with '/' between the names."
)
_NOT_THERE: Final = (
    "The project's list has no folder at that path. It may have been moved or removed."
)
_UNREADABLE: Final = (
    "Studio could not list this folder. Check that your account may read it, then try "
    "again."
)
_NOT_ANSWERING: Final = (
    "The folder of this project does not answer. Its drive may be slow or "
    "disconnected; try again once it does."
)
_BAD_AFTER: Final = (
    "This list cannot go on from there. List the folder again from its start."
)
_BAD_LIMIT: Final = f"Ask for 1 to {MOST:,} entries at a time."
_BOTH: Final = (
    "A search goes through the whole project, so it takes neither a folder nor a place "
    "to go on from."
)
_NO_WORDS: Final = f"Type what to look for, in at most {LONGEST_FIND} characters."


class _Turns:
    """The answers under way for one project, :data:`AT_ONCE` at most."""

    def __init__(self) -> None:
        self._free = asyncio.Semaphore(AT_ONCE)
        self._under_way: list[browse.Going] = []

    async def take(
        self, going: browse.Going, hung_up: Callable[[], Awaitable[bool]]
    ) -> bool:
        """Wait for a turn, which :meth:`give_back` ends; False where the client hung up
        meanwhile. Where none of those before comes any further it is refused: each of
        them may have left a thread behind in the disk."""
        while True:
            try:
                await asyncio.wait_for(self._free.acquire(), min(1.0, STALLED))
            except TimeoutError:
                if await hung_up():
                    return False
                # None is there for a moment, where a turn was just given back.
                if self._under_way and all(map(_stalled, self._under_way)):
                    raise _not_answering() from None
                continue
            going.step()  # it begins now
            self._under_way.append(going)
            return True

    def give_back(self, going: browse.Going) -> None:
        self._under_way = [one for one in self._under_way if one is not going]
        self._free.release()


def _stalled(going: browse.Going) -> bool:
    return time.monotonic() - going.beat > STALLED


def _not_answering() -> HTTPException:
    return HTTPException(503, _NOT_ANSWERING, headers={"Retry-After": "15"})


def files_router(projects: Projects, reader: Callable[..., Reader]) -> APIRouter:
    """The route, with ``reader`` as :func:`~isd_studio.reads_api.reads_router` takes it."""
    router = APIRouter(prefix="/workspace/projects/{project}")
    Reading = Annotated[Reader, Depends(reader)]
    turns: weakref.WeakValueDictionary[tuple[str, bool], _Turns] = (
        weakref.WeakValueDictionary()
    )
    orders = browse.Orders()

    @router.get("/files", response_model=FileList | FileMatches)
    async def files(
        request: Request,
        project: str,
        reading: Reading,
        folder: str = "",
        after: str | None = None,
        limit: str | None = None,
        find: str | None = None,
    ) -> Response:
        # Checked here and not by FastAPI, which answers with a list of errors.
        most = _limit(limit)
        going = browse.Going()
        answer: Callable[[], Response]
        if find is None:
            parts = browse.folder_parts(folder)
            if parts is None or len(folder) > LONGEST_QUERY:
                raise HTTPException(422, _NOT_A_FOLDER)
            if after is not None and len(after) > LONGEST_QUERY:
                raise HTTPException(422, _BAD_AFTER)
            answer = partial(
                _listed,
                projects,
                orders,
                project,
                reading,
                parts,
                after,
                most,
                going,
            )
        else:
            if folder or after is not None:
                raise HTTPException(422, _BOTH)
            if not find.split() or len(find) > LONGEST_FIND:
                raise HTTPException(422, _NO_WORDS)
            answer = partial(_found, projects, project, reading, find, most, going)
        number = await run_in_threadpool(_one_name, projects, project)
        which = (number, find is not None)
        turn = turns.get(which)
        if turn is None:
            turn = turns[which] = _Turns()
        if not await turn.take(going, request.is_disconnected):
            return Response(status_code=204)  # which nobody gets
        return await _on_a_thread(
            answer, going, request.is_disconnected, partial(turn.give_back, going)
        )

    return router


def _one_name(projects: Projects, name: str) -> str:
    """The number of the project that ``name`` spells, or ``name`` where the list has
    none: a project has its turns however the path names it."""
    number = project_number(name)
    if number is None:
        with contextlib.suppress(RegistryBusy, RegistryError):
            entry = projects.registry.by_uuid(name)
            number = None if entry is None else entry.project_id
    return name if number is None else str(number)


def _limit(limit: str | None) -> int:
    if limit is None:
        return PAGE
    if not (limit.isascii() and limit.isdigit() and len(limit) <= len(str(MOST))):
        raise HTTPException(422, _BAD_LIMIT)
    if not 1 <= int(limit) <= MOST:
        raise HTTPException(422, _BAD_LIMIT)
    return int(limit)


async def _nobody_left() -> bool:
    return False


async def _on_a_thread(
    answer: Callable[[], Response],
    going: browse.Going,
    hung_up: Callable[[], Awaitable[bool]] = _nobody_left,
    ended: Callable[[], None] = lambda: None,
) -> Response:
    """``answer``, on a daemon thread of its own: it is asked to stop where the client has
    hung up or the request is cancelled, as those under way are when the service ends, and
    it is given up, and left behind, where it comes no further for :data:`STALLED` seconds.
    ``ended`` is called once the thread is no longer there, which may be much later."""
    loop = asyncio.get_running_loop()
    done: asyncio.Future[Response] = loop.create_future()

    def settle(response: Response | None, error: BaseException | None) -> None:
        ended()
        if done.done():
            return
        if response is None:
            assert error is not None
            done.set_exception(error)
        else:
            done.set_result(response)

    def run() -> None:
        response, error = None, None
        try:
            response = answer()
        except BaseException as exc:  # noqa: BLE001 (raised again where it is awaited)
            error = exc
        with contextlib.suppress(RuntimeError):  # the loop has closed
            loop.call_soon_threadsafe(settle, response, error)

    going.beat = time.monotonic()
    try:
        threading.Thread(target=run, name="isd-files", daemon=True).start()
    except BaseException:  # no thread is to be had
        ended()
        raise
    try:
        while True:
            finished, _ = await asyncio.wait({done}, timeout=min(1.0, STALLED))
            if finished:
                return done.result()
            if _stalled(going):
                raise _not_answering()
            if await hung_up():
                return Response(status_code=204)  # which nobody gets
    finally:
        going.stop.set()
        done.cancel()  # nothing is to be told of what comes after


def _listed(
    projects: Projects,
    orders: browse.Orders,
    name: str,
    reading: Reader,
    parts: list[str],
    after: str | None,
    limit: int,
    going: browse.Going,
) -> Response:
    found = open_to_read(projects, name)  # a read: nothing migrates
    folder = "/".join(parts)
    with readable(found):
        with found.store.read() as db:
            lineage, rev = head(db)  # before the disk: the answer is no older
        try:
            page = browse.list_folder(
                found.folder,
                parts,
                after=after,
                limit=limit,
                ignored=browse.ignored_in(found.folder, going),
                keep_out=(projects.data_dir,),
                going=going,
                orders=orders,
                revision=(lineage, rev),
            )
        except browse.NotThere as exc:
            raise HTTPException(404, _NOT_THERE) from exc
        except browse.BadAfter as exc:
            raise HTTPException(422, _BAD_AFTER) from exc
        except browse.Unreadable as exc:
            raise HTTPException(503, _UNREADABLE) from exc
        registered = _registered(
            found, reading, [(folder, e) for e in page.entries if e.kind != "folder"]
        )
    return answered(
        FileList(
            lineage=lineage,
            rev=rev,
            folder=folder,
            total=page.total,
            left_out=page.left_out,
            items=[_item(found.uuid, folder, e, registered) for e in page.entries],
            next=page.next,
        )
    )


def _found(
    projects: Projects,
    name: str,
    reading: Reader,
    words: str,
    limit: int,
    going: browse.Going,
) -> Response:
    found = open_to_read(projects, name)  # a read: nothing migrates
    with readable(found):
        with found.store.read() as db:
            lineage, rev = head(db)
        try:
            matches = browse.search(
                found.folder,
                words,
                limit=limit,
                ignored=browse.ignored_in(found.folder, going),
                keep_out=(projects.data_dir,),
                going=going,
            )
        except browse.Unreadable as exc:
            raise HTTPException(503, _UNREADABLE) from exc
        registered = _registered(found, reading, matches.matches)
    return answered(
        FileMatches(
            lineage=lineage,
            rev=rev,
            total=matches.total,
            whole=matches.whole,
            items=[
                FoundFile(
                    folder=_shown(m.folder),
                    **dict(_item(found.uuid, m.folder, m.entry, registered)),
                )
                for m in matches.matches
            ],
        )
    )


def _path(folder: str, name: str) -> str:
    return f"{folder}/{name}" if folder else name


def _registered(
    found: Project, reading: Reader, entries: Sequence[tuple[str, browse.Entry]]
) -> dict[str, ResourceRef]:
    with found.store.read() as db:
        lineage, rev = head(db)
        view = View(db, lineage, rev, found.uuid, found.folder, reading.actor)
        return artifacts_at(view, [_path(folder, e.name) for folder, e in entries])


def _shown(name: str) -> str:
    """A name as text: what of it is none shows as U+FFFD."""
    try:
        name.encode()
    except UnicodeEncodeError:  # the bytes of the disk, one U+FFFD for each bad one
        return os.fsencode(name).decode("utf-8", "replace")
    return name


def _item(
    project: str,
    folder: str,
    entry: browse.Entry,
    registered: dict[str, ResourceRef],
) -> ListedFile:
    path, name = _path(folder, entry.name), _shown(entry.name)
    try:
        uri = format_ref(ParsedRef(project, (Segment("file", path),)))
    except RefError:  # no reference can hold it
        ref = None
    else:
        ref = ResourceRef(uri=uri, label=name)
    return ListedFile(
        name=name,
        ref=ref,
        kind=entry.kind,
        size=entry.size,
        changed_at=None if entry.mtime_ns is None else _time(entry.mtime_ns),
        viewer=viewer_of(entry.name) if entry.kind == "file" else None,
        hidden=entry.name.startswith("."),
        artifact=registered.get(path),
    )


def _time(ns: int) -> str | None:
    # by addition, which no system refuses for a time before 1970
    try:
        when = datetime(1970, 1, 1, tzinfo=UTC) + timedelta(microseconds=ns // 1000)
    except OverflowError:
        return None
    return when.isoformat(timespec="milliseconds")
