"""What a viewer needs of a figure file (``docs/design/workspace-protocol-details.md``,
"Figures").

``GET /workspace/projects/{project}/figure?ref=<reference>`` answers with the PNG, JPEG
or SVG file of an artifact, its bytes unchanged. It is a read like the structure route
(``structures_api``), with that route's way to the file, and two places of its own: a
figure does not wait behind the large structures.
"""

import asyncio
import base64
from collections.abc import Callable
from functools import partial
from pathlib import PurePath
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response

from isd_studio.changes_api import Reader
from isd_studio.reads_api import LONGEST_QUERY, asked_for, view_of
from isd_studio.structures_api import (
    AT_ONCE,
    MISSING,
    answered,
    as_read,
    file_bytes,
    found_in,
    in_turn,
)
from isd_studio.workspace import figurefiles
from isd_studio.workspace.projects import Projects
from isd_workspace_protocol.figures import Figure

__all__ = ["figures_router"]


def figures_router(projects: Projects, reader: Callable[..., Reader]) -> APIRouter:
    """The route, with ``reader`` as :func:`~isd_studio.reads_api.reads_router` takes it."""
    router = APIRouter(prefix="/workspace/projects/{project}")
    Reading = Annotated[Reader, Depends(reader)]
    turns = asyncio.Semaphore(AT_ONCE)

    @router.get("/figure", response_model=Figure)
    async def figure(
        request: Request,
        project: str,
        reading: Reading,
        ref: Annotated[str, Query(min_length=1, max_length=LONGEST_QUERY)],
    ) -> Response:
        answer = partial(_answer, projects, project, reading, ref)
        return await in_turn(turns, request, answer)

    return router


def _answer(projects: Projects, project: str, reading: Reader, ref: str) -> Response:
    asked = asked_for(ref)
    with view_of(projects, project, reading) as view:
        artifact = found_in(view, asked)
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
    data = file_bytes(
        view,
        info.storage,
        info.path,
        figurefiles.MAX_BYTES,
        projects.data_dir,
        figurefiles.too_large,
    )
    common, notes = as_read(asked, artifact, info.content, data)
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
