"""What a viewer needs of a structure file (``docs/design/workspace-protocol-details.md``,
"Structures").

``GET /workspace/projects/{project}/structure?ref=<reference>`` answers with the first
structure or model of the file of an artifact, and ``&of=<record reference>`` compares it
with that record. A file that is only in the project's folder has no reference that Studio
resolves yet, so it is not read.

Where the reference pins an earlier version of the file of which Studio has a copy, the
answer is of that copy, and ``stale`` (ADR 0024). The other routes that hand out a file's
content do the same, with :func:`of_the_version`.

It only reads, and the released app includes it only in a preview, as the other reads
(``reads_api``). A file is read and parsed in a thread, with no snapshot of the project
held, and no more than :data:`AT_ONCE` of them at a time: the others wait their turn.
"""

import asyncio
import contextlib
import hashlib
import io
import os
import stat
import threading
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from functools import partial
from pathlib import Path, PurePath
from typing import Annotated, Any, Final, TypeVar

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from starlette.concurrency import run_in_threadpool

from isd_studio.changes_api import Reader
from isd_studio.reads_api import LONGEST_QUERY, asked_for, view_of
from isd_studio.workspace import modelfiles, modelmap, snapshots, structurefiles
from isd_studio.workspace.projectfile import ISD_FOLDER
from isd_studio.workspace.projects import Projects
from isd_studio.workspace.reads import History, View, get, history_of, located
from isd_studio.workspace.registry import is_studio_database
from isd_studio.workspace.remembered import Changed
from isd_studio.workspace.words import say
from isd_workspace_protocol.base import ProtocolModel
from isd_workspace_protocol.reads import Resource
from isd_workspace_protocol.refs import ResourceRef
from isd_workspace_protocol.structures import (
    ModelChain,
    ModelMap,
    ModelMapChain,
    ModelMapRun,
    ModelResidue,
    ModelStructure,
    SecondaryStructure,
)

__all__ = [
    "AT_ONCE",
    "MISSING",
    "StoppableFile",
    "Stopped",
    "UnderWay",
    "answered",
    "as_content",
    "file_bytes",
    "found_in",
    "hashed",
    "in_turn",
    "of_the_version",
    "opened_file",
    "read_unchanged",
    "stopped_when_cancelled",
    "structures_router",
]

AT_ONCE: Final = 2
"""Files read and parsed at a time for one route in one service: each of the largest
takes some hundreds of megabytes meanwhile."""

_SECONDARY: Final = frozenset(structurefiles.SUFFIXES)
_MODELS: Final = frozenset(modelfiles.SUFFIXES)
MISSING: Final = "The file is missing or cannot be read."
_ADD_A_COPY: Final = "Make a copy of it and add that to the project."
_NAMED: Final = 3
"""So many residues are named in one note."""
_KINDS: Final = {"rna": "nucleotide", "dna": "nucleotide", "protein": "amino"}
# A shorter chain takes as long to align as one of this many residues.
_SHORTEST: Final = 64
_TRIES: Final = 3
"""So often a file is read that changes meanwhile."""
_Read = TypeVar("_Read")
# Whether a file can be opened step by step from a folder, which Windows cannot.
_WALKS: Final = os.open in os.supports_dir_fd


def structures_router(projects: Projects, reader: Callable[..., Reader]) -> APIRouter:
    """The route, with ``reader`` as :func:`~isd_studio.reads_api.reads_router` takes it."""
    router = APIRouter(prefix="/workspace/projects/{project}")
    Reading = Annotated[Reader, Depends(reader)]
    turns = asyncio.Semaphore(AT_ONCE)

    @router.get("/structure", response_model=SecondaryStructure | ModelStructure)
    async def structure(
        request: Request,
        project: str,
        reading: Reading,
        ref: Annotated[str, Query(min_length=1, max_length=LONGEST_QUERY)],
        of: Annotated[str | None, Query(max_length=LONGEST_QUERY)] = None,
    ) -> Response:
        answer = partial(_answer, projects, project, reading, ref, of)
        return await in_turn(turns, request, answer)

    return router


async def in_turn(
    turns: asyncio.Semaphore, request: Request, answer: Callable[[], Response]
) -> Response:
    """``answer``, in a thread, once one of the ``turns`` is free."""
    async with turns:  # waited for here, where it holds no thread
        if await request.is_disconnected():  # hung up while waiting
            return Response(status_code=204)  # which nobody gets
        return await run_in_threadpool(answer)


def _answer(
    projects: Projects, project: str, reading: Reader, ref: str, of: str | None
) -> Response:
    asked = asked_for(ref)
    against = None if of is None else asked_for(of)
    with view_of(projects, project, reading) as view:
        artifact = found_in(view, asked)
        record = None if against is None else found_in(view, against)
        history = history_of(view, asked)
    info = artifact.info
    if info.kind != "artifact":
        raise HTTPException(422, "Send the reference of a structure file.")
    sequence = None
    if record is not None:
        if record.info.kind != "record" or record.info.part is not None:
            raise HTTPException(422, "Send the reference of a record as 'of'.")
        sequence = record.info.record.sequence
    if info.path is None:  # outside the folder, and not this reader's to see
        raise HTTPException(404, MISSING)
    suffix = PurePath(info.path).suffix.lower()
    if suffix not in _SECONDARY | _MODELS:
        raise HTTPException(
            422,
            "A structure file ends in .dbn, .ct, .bpseq, .pdb, .ent, .cif or .mmcif.",
        )
    longest = structurefiles.MAX_BYTES if suffix in _SECONDARY else modelfiles.MAX_BYTES
    mib = longest // (1024 * 1024)
    refusal = (
        f"The file is larger than {mib} MiB, the most that is read as a structure."
    )
    read = partial(
        file_bytes,
        view,
        info.storage,
        info.path,
        longest,
        projects.data_dir,
        lambda _: refusal,
    )
    data, content, stale = of_the_version(history, lambda k: hashed(read(kept=k)))

    common, notes = as_content(asked, artifact, history.registered, content, stale)
    common["record"] = None if record is None else record.ref
    common["record_state"] = None if record is None else record.state
    answer: SecondaryStructure | ModelStructure
    try:
        if suffix in _SECONDARY:
            answer = _secondary(data, suffix, sequence, notes, common)
        else:
            answer = _model(data, suffix, sequence, notes, common)
    except (structurefiles.StructureError, modelfiles.ModelFileError) as exc:
        raise HTTPException(422, str(exc)) from exc
    return answered(answer)


class Stopped(Exception):
    """The request of an answer is cancelled: its thread ends here."""


class StoppableFile(io.BufferedReader):
    """The file that one answer reads. Once ``stop`` is set no more of it is read, and
    :class:`Stopped` ends whoever asks, also for no bytes."""

    def __init__(self, descriptor: int, stop: threading.Event) -> None:
        super().__init__(io.FileIO(descriptor, closefd=False))
        self._stop = stop

    def read(self, size: int | None = -1, /) -> bytes:
        if self._stop.is_set():
            raise Stopped
        return super().read(size)


UnderWay = set[tuple["asyncio.Task[Any]", threading.Event]]


@contextmanager
def stopped_when_cancelled(under_way: UnderWay) -> Iterator[threading.Event]:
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


def answered(answer: ProtocolModel, *, exclude_unset: bool = False) -> Response:
    # written here, in the caller's thread: a large answer takes a while
    return Response(
        answer.model_dump_json(by_alias=True, exclude_unset=exclude_unset),
        media_type="application/json",
        headers={"Cache-Control": "no-store"},
    )


def found_in(view: View, asked: ResourceRef) -> Resource:
    found = get(view, asked.parsed())
    if found is None:
        raise HTTPException(404, say("target_not_there"))
    return found


def hashed(data: bytes) -> tuple[bytes, str]:
    """``data``, and the version it is."""
    return data, "sha256:" + hashlib.sha256(data).hexdigest()


def of_the_version(
    history: History,
    read: Callable[[snapshots.Kept | None], tuple[_Read, str]],
    *,
    file_first: bool = False,
) -> tuple[_Read, str, bool]:
    """What ``read`` makes of the version that a reference pins, the hash of the bytes
    that it read, and whether they are of Studio's copy. ``read`` is given the copy to
    read, or None for the file as it is.

    The copy is read where the reference pins an older version than what Studio last
    recorded, and where the file no longer holds what is pinned, as when it was written
    while Studio was closed. Of what was last recorded, a file that is gone or cannot be
    opened shows nothing (ADR 0003, section 1: ``missing``). With ``file_first``, the
    file is tried first in any case. A copy that turns out lost or damaged is not served:
    the answer is then as for a version that was not kept."""
    kept = history.kept
    if kept is None:
        return (*read(None), False)
    older = kept.content != history.latest
    if older and not file_first:
        with contextlib.suppress(snapshots.Lost):
            return (*read(kept), True)
        return (*read(None), False)
    try:
        made, content = read(None)
    except HTTPException as refused:
        if not older and refused.status_code == 404:
            raise
        try:
            return (*read(kept), True)
        except snapshots.Lost:
            raise refused from None
    if content != kept.content:
        with contextlib.suppress(snapshots.Lost):
            return (*read(kept), True)
    return made, content, False


def as_content(
    asked: ResourceRef,
    artifact: Resource,
    registered: str | None,
    content: str,
    stale: bool = False,
) -> tuple[dict[str, object], list[str]]:
    """What every answer about the file of ``artifact`` begins with, now that ``content``
    was read, and the notes so far. ``registered`` is the hash that it had, and ``stale``
    says that an earlier version was read from Studio's copy."""
    # A content pin is of what was read, and not of what was registered.
    pin = asked.parsed().version
    state = artifact.state
    if pin is not None and pin.startswith("sha256:"):
        state = "current" if pin == content else "gone"
    if stale:
        state = "stale"
    notes = []
    # Of a version that is gone, and of an earlier one that is shown, the window says
    # itself what it shows.
    if state not in ("gone", "stale") and registered not in (None, content):
        notes.append("The file has changed since it was added to the project.")
    read = ResourceRef(
        uri=str(artifact.ref.parsed().pinned(content)), label=artifact.ref.label
    )
    common: dict[str, object] = {
        "lineage": artifact.lineage,
        "rev": artifact.rev,
        "ref": read,
        "state": state,
    }
    return common, notes


def file_bytes(
    view: View,
    storage: str,
    path: str,
    longest: int,
    data_dir: Path,
    too_large: Callable[[int], str],
    keep_out: Callable[[Path], None] | None = None,
    linked: str = _ADD_A_COPY,
    kept: snapshots.Kept | None = None,
) -> bytes:
    """The file that :func:`opened_file` opens, or its first ``longest`` bytes and one
    more where it grew while it was read, which its reader refuses."""
    with opened_file(
        view, storage, path, longest, data_dir, too_large, keep_out, linked, kept
    ) as (fd, _):
        try:
            with open(fd, "rb", closefd=False) as stream:
                return stream.read(longest + 1)
        except (OSError, ValueError, RuntimeError) as exc:
            raise HTTPException(404, MISSING) from exc


@contextlib.contextmanager
def opened_file(
    view: View,
    storage: str,
    path: str,
    longest: int,
    data_dir: Path,
    too_large: Callable[[int], str],
    keep_out: Callable[[Path], None] | None = None,
    linked: str = _ADD_A_COPY,
    kept: snapshots.Kept | None = None,
) -> Iterator[tuple[int, os.stat_result]]:
    """A descriptor of the file of an artifact, to read it with, and what was opened. With
    ``kept``, of Studio's copy of an earlier version of it (:func:`snapshots.opened`,
    which raises :class:`~isd_studio.workspace.snapshots.Lost`).
    ``too_large`` words the refusal of a file of more than ``longest`` bytes, from its
    size. The file can be exchanged for a link at any moment, so it is opened once, what
    was opened is checked, and that is what is read. ``keep_out`` refuses more files, by
    where they really lie, before anything is opened. ``linked`` says what to do about a
    file that has a hard link.

    Closing any descriptor of a file drops the locks that this process holds on it,
    SQLite's and the owner's included, so what may be such a file is refused unopened."""
    if kept is not None:
        with snapshots.opened(view.folder, kept.content, kept.size) as copy:
            if copy[1].st_size > longest:
                raise HTTPException(422, too_large(copy[1].st_size))
            yield copy
        return
    descriptor = None
    try:
        try:
            file = located(view, storage, path)
            if (
                file is None
                or ISD_FOLDER in (part.casefold() for part in file.parts)
                or is_studio_database(file, data_dir)
            ):
                raise HTTPException(404, MISSING)
            if keep_out is not None:
                keep_out(file)
            # it could be a database by another name
            _refuse_hard_link(os.lstat(file), linked)
            descriptor = _opened(view, storage, file)
            opened = os.fstat(descriptor)
            if not stat.S_ISREG(opened.st_mode):
                raise HTTPException(404, MISSING)
            _refuse_hard_link(opened, linked)
            if storage == "project" and not _WALKS:  # ask again what the path names
                now = located(view, storage, path)
                if now is None or not os.path.samestat(opened, os.lstat(now)):
                    raise HTTPException(404, MISSING)
                if keep_out is not None:
                    keep_out(now)
            if opened.st_size > longest:
                raise HTTPException(422, too_large(opened.st_size))
        except (OSError, ValueError, RuntimeError) as exc:
            raise HTTPException(404, MISSING) from exc
        yield descriptor, opened
    finally:
        if descriptor is not None:
            os.close(descriptor)


def read_unchanged(
    view: View,
    storage: str,
    path: str,
    longest: int,
    data_dir: Path,
    too_large: Callable[[int], str],
    read: Callable[[int, os.stat_result], _Read],
    refused: type[ValueError],
    kept: snapshots.Kept | None = None,
) -> _Read:
    """What ``read`` makes of the file that :func:`opened_file` opens, from the start again
    where it says that the file :class:`~isd_studio.workspace.remembered.Changed`. What
    it raises of ``refused`` is a sentence for the person."""
    for _ in range(_TRIES):
        with opened_file(
            view, storage, path, longest, data_dir, too_large, kept=kept
        ) as opened:
            try:
                return read(*opened)
            except Changed:
                continue
            except refused as exc:
                raise HTTPException(422, str(exc)) from exc
            except OSError as exc:
                raise HTTPException(404, MISSING) from exc
    raise HTTPException(
        503, "The file changes while it is read. Try again once it is written."
    )


def _refuse_hard_link(status: os.stat_result, advice: str) -> None:
    if stat.S_ISREG(status.st_mode) and status.st_nlink > 1:
        raise HTTPException(
            422,
            "The file has another name on this disk (a hard link), so it is not read. "
            + advice,
        )


def _opened(view: View, storage: str, file: Path) -> int:
    """A descriptor of ``file``, a resolved path. A file of the project is reached from the
    folder step by step, through no link, so that what opens lies inside it."""
    flags = os.O_RDONLY
    for name in ("O_NOFOLLOW", "O_NONBLOCK", "O_BINARY"):
        flags |= getattr(os, name, 0)
    if storage != "project" or not _WALKS:
        return os.open(file, flags)
    root = view.folder.resolve(strict=True)
    *folders, name = file.relative_to(root).parts
    # A folder that may be searched and not read is not passed: Python has no O_SEARCH.
    step = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    folder = os.open(root, step)
    try:
        for part in folders:
            inner = os.open(part, step, dir_fd=folder)
            os.close(folder)
            folder = inner
        return os.open(name, flags, dir_fd=folder)
    finally:
        os.close(folder)


def _secondary(
    data: bytes,
    suffix: str,
    record: str | None,
    notes: list[str],
    common: dict[str, object],
) -> SecondaryStructure:
    entries = structurefiles.read(data, suffix)
    first = entries[0]
    if len(entries) > 1:
        notes.append(
            f"The file has {len(entries):,} entries, and only the first is shown."
        )
    matches = None
    if record is not None:
        matches, note = _compared(first, record)
        notes += note
    return SecondaryStructure.model_validate(
        {
            **common,
            "kind": "secondary",
            "notes": notes,
            "name": first.name,
            "sequence": first.sequence,
            "length": first.length,
            "pairs": first.pairs,
            "numbering": first.numbering,
            "entries": len(entries),
            "matches": matches,
        }
    )


def _compared(
    entry: structurefiles.StructureEntry, record: str
) -> tuple[bool, list[str]]:
    """Whether the structure can be the record's, and the sentence that says what differs
    or was not compared. Nothing is shifted or cut to make them fit."""
    if entry.length != len(record):
        lengths = f"{entry.length:,} positions and the record has {len(record):,}"
        return False, [f"The structure has {lengths}."]
    if not entry.sequence:
        return True, [
            "The file gives no sequence, so only the length was compared with the record."
        ]
    ours, theirs = (modelmap.folded(s) for s in (entry.sequence, record))
    differ = [n for n, (a, b) in enumerate(zip(ours, theirs, strict=True), 1) if a != b]
    if not differ:
        return True, []
    where = (
        f"position {differ[0]}"
        if len(differ) == 1
        else f"{len(differ):,} positions, the first of them {differ[0]}"
    )
    return False, [f"The sequence in the file differs from the record's at {where}."]


def _model(
    data: bytes,
    suffix: str,
    record: str | None,
    notes: list[str],
    common: dict[str, object],
) -> ModelStructure:
    model = modelfiles.read(data, suffix)
    if model.models > 1:
        notes.append(
            f"The file has {model.models:,} models, and only the first is shown."
        )
    notes += model.warnings
    if not model.missing_listed:
        notes.append("The file has no list of the residues that are missing.")
    if any(chain.unplaced for chain in model.chains):
        notes.append(
            "The file does not say where in their chains some missing residues are, "
            "so they are listed apart."
        )
    several = [
        f"{chain.id}:{r.id}" if chain.id else r.id
        for chain in model.chains
        for r in chain.residues
        if r.alternatives
    ]
    if several:
        # A crystal structure can have hundreds: the first ones say where to look.
        some, more = several[:_NAMED], len(several) - _NAMED
        if more > 0:
            some.append(f"{more:,} more {'residue' if more == 1 else 'residues'}")
        named = " and ".join(filter(None, (", ".join(some[:-1]), some[-1])))
        notes.append(
            f"The file has more than one location or name for {named}. "
            "Of each, the one with the highest mean occupancy is shown, or the first "
            "of equals."
        )
    positions: dict[tuple[str, str], int] = {}
    proposed = None
    if record is not None:
        proposed, positions, unmapped = _proposed(model, record)
        notes += unmapped

    def residue(chain: str, found: modelfiles.Residue) -> ModelResidue:
        return ModelResidue(
            number=found.id,
            name=found.name,
            letter=found.letter,
            kind=_KINDS.get(found.kind, "other"),
            water=found.kind == "water",
            modified=found.modified,
            position=positions.get((chain, found.id)),
            atoms=[(a.name, a.element, a.x, a.y, a.z) for a in found.atoms],
        )

    chains = [
        ModelChain(
            id=chain.id,
            residues=[residue(chain.id, r) for r in chain.residues],
            unplaced=[residue(chain.id, r) for r in chain.unplaced],
        )
        for chain in model.chains
    ]
    return ModelStructure.model_validate(
        {
            **common,
            "kind": "model",
            "notes": notes,
            "chains": chains,
            "map": proposed,
        }
    )


def _proposed(
    model: modelfiles.Model, record: str
) -> tuple[ModelMap, dict[tuple[str, str], int], list[str]]:
    """A map of the nucleotide chains onto the record, the position of each residue in it,
    and what to tell where chains were not aligned."""
    runs: list[ModelMapRun] = []
    chains: list[ModelMapChain] = []
    positions: dict[tuple[str, str], int] = {}
    notes: dict[str, None] = {}  # each sentence once
    skipped: list[str] = []
    left = modelmap.MAX_ALIGNMENT  # for all the chains of the file together
    nucleic = [
        c for c in model.chains if any(r.kind in ("rna", "dna") for r in c.residues)
    ]
    for chain in nucleic:
        cost = max(modelmap.cells(chain, record), _SHORTEST * len(record))
        if cost > left:
            skipped.append(modelfiles.quoted(chain.id))
            continue
        left -= cost
        try:
            found = modelmap.propose(chain, record)
        except modelfiles.ModelFileError as exc:
            notes[str(exc)] = None
            continue
        index = {r.id: n for n, r in enumerate(chain.residues)}
        for run in found.runs:
            runs.append(ModelMapRun.model_validate(run))
            for offset, at in enumerate(
                range(index[run["from"]], index[run["to"]] + 1)
            ):
                positions[chain.id, chain.residues[at].id] = run["start"] + offset
        positions.update({(chain.id, name): at for name, at in found.missing})
        chains.append(
            ModelMapChain(
                chain=chain.id,
                note=found.note,
                left_out=list(found.left_out),
                ambiguous=list(found.ambiguous),
                differing=found.differing,
            )
        )
    if not nucleic:
        notes["The model has no chain of nucleotides to map to the record."] = None
    if skipped:
        named = ", ".join(skipped[:3])
        if len(skipped) > 3:
            named += f" and {len(skipped) - 3:,} more"
        notes[
            f"{'Chain' if len(skipped) == 1 else 'Chains'} {named} "
            f"{'was' if len(skipped) == 1 else 'were'} not aligned to the record: "
            "aligning so much would take too long."
        ] = None
    return ModelMap(by="proposed", runs=runs, chains=chains), positions, list(notes)
