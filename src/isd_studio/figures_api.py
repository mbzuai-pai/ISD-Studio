"""What a viewer needs of a figure file, and of a picture that a document names
(``docs/design/workspace-protocol-details.md``, "Figures").

``GET /workspace/projects/{project}/figure?ref=<reference>`` answers with the PNG, JPEG
or SVG file of an artifact, its bytes unchanged. It is a read like the structure route
(``structures_api``), with that route's way to the file, and two places of its own: a
figure does not wait behind the large structures.

``GET /workspace/projects/{project}/picture?ref=<reference>&path=<path>`` answers with
such a file that the document of the artifact ``ref`` names by a path, as in
``![Loss](figures/loss.png)``. It need not be an artifact, but it has to be a file of the
project's folder. It has two places of its own: a document full of pictures does not
hold up the figure viewer.
"""

import asyncio
import base64
import errno
import hashlib
import os
import stat
from collections.abc import Callable, Sequence
from functools import partial
from pathlib import Path, PurePath
from typing import Annotated, Final

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response

from isd_studio.changes_api import Reader
from isd_studio.reads_api import LONGEST_QUERY, asked_for, view_of
from isd_studio.structures_api import (
    AT_ONCE,
    MISSING,
    answered,
    as_content,
    file_bytes,
    found_in,
    hashed,
    in_turn,
    of_the_version,
)
from isd_studio.workspace import figurefiles
from isd_studio.workspace.projectfile import ISD_FOLDER
from isd_studio.workspace.projects import Projects
from isd_studio.workspace.reads import View, history_of, newest_artifact
from isd_studio.workspace.registry import _folded as folded_path
from isd_workspace_protocol.figures import Figure, Picture
from isd_workspace_protocol.refs import ResourceRef

__all__ = ["figures_router"]

_NO_FILE: Final = "There is no such file."
_OUTSIDE: Final = "The file is not in the project's folder."
_KEPT: Final = "No file is shown from .git or from a folder that is Studio's own."
_PUT_A_COPY: Final = "Put a copy of it in its place."
# The folders of a project from which nothing is shown.
_HIDDEN: Final = (".git", ISD_FOLDER)
_MOST_LINKS: Final = 40  # in one path, as Linux has it


def figures_router(projects: Projects, reader: Callable[..., Reader]) -> APIRouter:
    """The route, with ``reader`` as :func:`~isd_studio.reads_api.reads_router` takes it."""
    router = APIRouter(prefix="/workspace/projects/{project}")
    Reading = Annotated[Reader, Depends(reader)]
    turns = asyncio.Semaphore(AT_ONCE)
    # Pictures load by themselves and a figure is opened on purpose: neither waits.
    picture_turns = asyncio.Semaphore(AT_ONCE)

    @router.get("/figure", response_model=Figure)
    async def figure(
        request: Request,
        project: str,
        reading: Reading,
        ref: Annotated[str, Query(min_length=1, max_length=LONGEST_QUERY)],
    ) -> Response:
        answer = partial(_answer, projects, project, reading, ref)
        return await in_turn(turns, request, answer)

    @router.get("/picture", response_model=Picture)
    async def picture(
        request: Request,
        project: str,
        reading: Reading,
        ref: Annotated[str, Query(min_length=1, max_length=LONGEST_QUERY)],
        path: Annotated[str, Query(min_length=1, max_length=LONGEST_QUERY)],
    ) -> Response:
        answer = partial(_picture, projects, project, reading, ref, path)
        return await in_turn(picture_turns, request, answer)

    return router


def _answer(projects: Projects, project: str, reading: Reader, ref: str) -> Response:
    asked = asked_for(ref)
    with view_of(projects, project, reading) as view:
        artifact = found_in(view, asked)
        history = history_of(view, asked)
    info = artifact.info
    if info.kind != "artifact":
        raise HTTPException(422, "Send the reference of a figure file.")
    if info.path is None:  # outside the folder, and not this reader's to see
        raise HTTPException(404, MISSING)
    suffix = PurePath(info.path).suffix.lower()
    if suffix not in figurefiles.SUFFIXES:
        raise HTTPException(
            422,
            "A figure is shown from a PNG, JPEG or SVG file (.png, .jpg, .jpeg or "
            ".svg); PDF, GIF, WebP and TIFF cannot be shown yet.",
        )
    read = partial(
        file_bytes,
        view,
        info.storage,
        info.path,
        figurefiles.MAX_BYTES,
        projects.data_dir,
        figurefiles.too_large,
    )
    data, content, stale = of_the_version(history, lambda k: hashed(read(kept=k)))
    common, notes = as_content(asked, artifact, history.registered, content, stale)
    try:
        media_type, width, height = figurefiles.read(data, suffix)
    except figurefiles.FigureError as exc:
        raise HTTPException(422, str(exc)) from exc
    return answered(
        Figure.model_validate(
            {
                **common,
                "notes": notes,
                "media_type": media_type,
                "width": width,
                "height": height,
                "data": base64.b64encode(data).decode("ascii"),
            }
        )
    )


def _picture(
    projects: Projects, project: str, reading: Reader, ref: str, path: str
) -> Response:
    asked = asked_for(ref)
    with view_of(projects, project, reading) as view:
        document = found_in(view, asked)
    info = document.info
    if info.kind != "artifact":
        raise HTTPException(422, "Send the reference of a document.")
    if info.path is None:  # outside the folder, and not this reader's to see
        raise HTTPException(404, MISSING)
    # the folder of the document's file, from which its relative paths go
    beside = (view.folder / info.path).parent
    file, root = _named(view.folder, beside, path, projects.data_dir)
    suffix = file.suffix.lower()
    if suffix not in figurefiles.SUFFIXES:
        raise HTTPException(
            422,
            "A picture is shown from a PNG, JPEG or SVG file (.png, .jpg, .jpeg or "
            ".svg), and from no other kind.",
        )
    data = file_bytes(
        view,
        "project",
        file.relative_to(root).as_posix(),
        figurefiles.MAX_BYTES,
        projects.data_dir,
        figurefiles.too_large,
        partial(_keep_out, root, projects.data_dir),  # of the file that is then opened
        _PUT_A_COPY,
    )
    try:
        media_type, width, height = figurefiles.read(data, suffix)
    except figurefiles.FigureError as exc:
        raise HTTPException(422, str(exc)) from exc
    content = "sha256:" + hashlib.sha256(data).hexdigest()
    with view_of(projects, project, reading) as view:
        artifact = _artifact_of(view, root, file, content)
    return answered(
        Picture.model_validate(
            {
                "media_type": media_type,
                "width": width,
                "height": height,
                "data": base64.b64encode(data).decode("ascii"),
                "ref": artifact,
            }
        )
    )


def _named(folder: Path, beside: Path, path: str, data_dir: Path) -> tuple[Path, Path]:
    """The file that ``path`` names, where it really lies, and where the project's
    ``folder`` does. ``path`` is absolute, or is taken from ``beside``, the folder of the
    document. A ``..`` takes away the name before it, as in a URL, and then symbolic links
    are followed. Only a path that is written under the project's folder is looked up, and
    of what its links say only what lies in that folder, so a document can make nothing
    else on this computer or on a network be asked for."""
    try:
        root = folder.resolve(strict=True)
        written = os.path.normpath(os.path.join(beside, path))
        target = _under(Path(written), folder, root)
        if target is None:
            raise HTTPException(404, _OUTSIDE)
        _keep_out(root, data_dir, root)  # a folder of Studio's can be the project's own
        file = _followed(target, folder, root, data_dir)
        status = os.lstat(file)
    except (FileNotFoundError, NotADirectoryError) as exc:
        raise HTTPException(404, _NO_FILE) from exc
    except (OSError, ValueError, RuntimeError) as exc:  # a loop of links, say
        raise HTTPException(404, MISSING) from exc
    if not stat.S_ISREG(status.st_mode):  # a folder, a pipe or a device
        raise HTTPException(404, _NO_FILE)
    return file, root


def _followed(target: Path, folder: Path, root: Path, data_dir: Path) -> Path:
    """Where ``target``, a path under ``root``, leads. Each symbolic link is read and
    taken one name at a time, so that the first step out of the project's folder ends it
    before anything there is looked at, as the first into a folder that nothing is shown
    from does."""
    done = list(root.parts)  # where it stands: reached through no link
    left = list(reversed(target.parts[len(done) :]))
    links = 0
    while left:
        name = left.pop()
        if name == "..":
            done = done[:-1] or done
            continue
        done.append(name)
        if len(done) <= len(root.parts):
            # above the project's folder, from where only the way back down to it goes
            if tuple(done) != root.parts[: len(done)]:
                raise HTTPException(404, _OUTSIDE)
            continue
        if name.casefold() in _HIDDEN:  # before it is looked for: there or not
            raise HTTPException(404, _KEPT)
        at = Path(*done)
        status = os.lstat(at)
        if _is_link(status):
            links += 1
            if links > _MOST_LINKS:
                raise OSError(errno.ELOOP, os.strerror(errno.ELOOP))
            done.pop()
            to = _said_by(at)
            if to.anchor:  # from the top
                under = _under(Path(done[0]) / to, folder, root)
                if under is None:
                    raise HTTPException(404, _OUTSIDE)
                done = list(root.parts)
                left += reversed(under.parts[len(done) :])
            else:
                left += reversed(to.parts)
        elif _kept(at, data_dir):
            raise HTTPException(404, _KEPT)
        elif left and not stat.S_ISDIR(status.st_mode):
            raise NotADirectoryError(errno.ENOTDIR, os.strerror(errno.ENOTDIR))
    if len(done) < len(root.parts):
        raise HTTPException(404, _OUTSIDE)
    return Path(*done)


def _is_link(status: os.stat_result) -> bool:
    """A symbolic link, or a junction of Windows, which leads elsewhere as one does."""
    junction = getattr(stat, "IO_REPARSE_TAG_MOUNT_POINT", None)
    return stat.S_ISLNK(status.st_mode) or (
        junction is not None and getattr(status, "st_reparse_tag", None) == junction
    )


def _said_by(link: Path) -> Path:
    """What ``link`` says, which is not looked up."""
    said = os.readlink(link)
    if os.name == "nt" and said.startswith("\\\\?\\") and said[5:6] == ":":
        said = said[4:]  # Windows puts this before a drive
    return Path(said)


def _under(target: Path, folder: Path, root: Path) -> Path | None:
    """``target`` under ``root``, where it is written under the project's folder: by either
    spelling of the folder, or in other letters that the disk takes for the same."""
    for base in (root, folder):
        head = target.parts[: len(base.parts)]
        if _alike(head, base.parts) and _same(Path(*head), root):
            return root.joinpath(*target.parts[len(head) :])
    return None


def _alike(one: Sequence[str], other: Sequence[str]) -> bool:
    """Whether names are the same but for what some disks pass over."""
    return list(map(folded_path, one)) == list(map(folded_path, other))


def _same(one: Path, other: Path) -> bool:
    """Whether the disk has one thing by these two names."""
    try:
        return os.path.samefile(one, other)
    except (OSError, ValueError):
        return False


def _kept(at: Path, data_dir: Path) -> bool:
    """Whether nothing is shown from ``at``, which is reached through no link: it is
    ``.git`` or ``.isd``, by its name or by being what its folder has under that name (a
    disk may have other names for it), or it is Studio's data folder."""
    if at.name.casefold() in _HIDDEN or _same(at, data_dir):
        return True
    return any(_is_entry(at, at.parent / name) for name in _HIDDEN)


def _is_entry(at: Path, entry: Path) -> bool:
    """Whether ``at`` is what ``entry`` names. A link is taken by what it says, which is
    not looked up."""
    try:
        found = os.lstat(entry)
        if _is_link(found):
            return Path(os.path.normpath(entry.parent / _said_by(entry))) == at
        return os.path.samestat(found, os.lstat(at))
    except (OSError, ValueError):
        return False


def _keep_out(root: Path, data_dir: Path, file: Path) -> None:
    """Refuses ``file``, a real path under ``root``, where nothing is shown from it or from
    a folder on the way to it."""
    at, kept = root, _same(root, data_dir)
    for part in file.relative_to(root).parts:
        at = at / part
        kept = kept or _kept(at, data_dir)
    if kept:
        raise HTTPException(404, _KEPT)


def _artifact_of(
    view: View, root: Path, file: Path, content: str
) -> ResourceRef | None:
    """The newest artifact of the project's own files that is ``file``, pinned to
    ``content``."""
    wanted = file.relative_to(root).as_posix()
    alike = folded_path(wanted)

    def is_it(path: str) -> bool:
        if path == wanted:
            return True
        return folded_path(path) == alike and _same(root / path, file)

    found = newest_artifact(view, is_it)
    if found is None:
        return None
    pinned = found.ref.parsed().pinned(content)
    return ResourceRef(uri=str(pinned), label=found.ref.label)
