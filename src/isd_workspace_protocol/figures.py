"""What Studio answers about a figure file, and about a picture that a document names:
what a viewer needs to show it (``docs/design/workspace-protocol-details.md``,
"Figures")."""

from typing import Literal

from isd_workspace_protocol.base import Lineage, ProtocolModel
from isd_workspace_protocol.reads import ReferenceState
from isd_workspace_protocol.refs import ResourceRef

__all__ = ["Figure", "Picture"]


class Figure(ProtocolModel):
    """A PNG, JPEG or SVG file."""

    lineage: Lineage
    rev: int
    ref: ResourceRef
    """The file, pinned to the hash of the bytes that were read for this answer."""
    state: ReferenceState
    """Of the reference asked: ``gone`` where it names another version than this one,
    which is the latest."""
    notes: list[str]
    """Sentences for the person: what they must know about the file and the answer."""
    media_type: Literal["image/png", "image/jpeg", "image/svg+xml"] | str
    """What the file is. A reader does not show one that it does not know."""
    width: int | None
    """Of a PNG or JPEG, in its own pixels, the sides as a window shows them where an Exif
    orientation turns the picture. Null for an SVG, which the window measures."""
    height: int | None
    """The same."""
    data: str
    """The file's bytes in base64, unchanged. Nothing in them is trusted: a reader shows
    them as an image, and never makes an SVG part of its own page."""


class Picture(ProtocolModel):
    """A PNG, JPEG or SVG file of the project's folder that a document names by a path."""

    media_type: Literal["image/png", "image/jpeg", "image/svg+xml"] | str
    """What the file is, as in a figure's answer, like the three that follow."""
    width: int | None
    height: int | None
    data: str
    ref: ResourceRef | None
    """The artifact whose file this is, where the project has one: the newest of that
    path, pinned to the hash of the bytes here. Null where no artifact has that path."""
