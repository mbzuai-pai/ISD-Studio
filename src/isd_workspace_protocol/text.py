"""What Studio answers about a text file: some of its lines
(``docs/design/workspace-protocol-details.md``, "Text")."""

from pydantic import Field

from isd_workspace_protocol.base import Lineage, ProtocolModel
from isd_workspace_protocol.reads import ReferenceState
from isd_workspace_protocol.refs import ResourceRef

__all__ = ["TextFile", "TextLine"]


class TextLine(ProtocolModel):
    text: str
    """As a terminal would be left showing it: without colour codes, and of a line that
    CRs overwrote, its last state. Without the end of the line."""
    cut: bool = False
    """The line is longer than this; absent where it is not."""


class TextFile(ProtocolModel):
    """Some lines of a file that is text."""

    lineage: Lineage
    rev: int
    ref: ResourceRef
    """The file, pinned to the hash of the bytes that the lines are from."""
    state: ReferenceState
    """Of the reference asked: ``stale`` where it names this version and the file has
    more by now (``more``), ``gone`` where it names another version than this one."""
    notes: list[str]
    """Sentences for the person: what they must know about the file and the answer."""
    more: bool = False
    """The file has more bytes than this version: it grew while it was read, or since.
    Absent where it has not."""
    lines_in_file: int
    longest: int
    """Letters of the longest line of the file as it is shown, and no more than a line of
    an answer has unless ``whole`` was asked."""
    from_: int = Field(alias="from")
    """The number, from 0, of the first line here."""
    lines: list[TextLine]
    """Fewer than were asked for where the answer would be too large, and never none
    while ``from`` is below ``lines_in_file``."""
    found: list[int] | None
    """The numbers, from 0, of the lines that have what ``find`` asked for, the first
    10,000 of them in the file; null where nothing was asked."""
    found_total: int | None
    """How many lines of the file have it."""
