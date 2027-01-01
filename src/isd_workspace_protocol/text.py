"""What Studio answers about a text file: some of its lines
(``docs/design/workspace-protocol-details.md``, "Text")."""

from pydantic import Field
from pydantic.json_schema import SkipJsonSchema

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
    at: int | SkipJsonSchema[None] = None
    """The number, from 0, of the line in the file, where the lines of the answer are
    only those with what ``find`` asked for (``only``); absent otherwise."""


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
    size: int
    """The bytes in UTF-8 of the text of all lines of the file as they are shown, whole
    and without the ends of the lines."""
    read_as: str
    """How the bytes of the file were taken for lines: the encoding, and what ends a line.
    Where a longer version has another one, its first lines can be other ones too."""
    from_: int = Field(alias="from")
    """The number, from 0, of the first line here; with ``only``, its place among the
    lines that have what ``find`` asked for."""
    lines: list[TextLine]
    """Fewer than were asked for where the answer would be too large, and never none
    while ``from`` is below ``lines_in_file``, or with ``only`` below ``found_total``."""
    found: list[int] | None
    """The numbers, from 0, of lines that have what ``find`` asked for: all of them where
    they are 10,000 or fewer, and else 10,000 around the line ``near``; null where
    nothing was asked."""
    found_times: list[int] | None
    """For each line in ``found``, how many places in it have what ``find`` asked for:
    from the left, none over the one before, in the text as it is shown, whole. Null where
    each has one, and where nothing was asked."""
    found_before: int | None
    """How many lines of the file have it before the first one in ``found``."""
    found_total: int | None
    """How many lines of the file have it."""
    found_along: list[tuple[int, int]] | None
    """Where ``found`` does not name all of them: the stretches of the file that have
    any, each ``[from, to)`` in line numbers. A stretch is no finer than some tens of KiB
    of the file, and those that touch are one. Null where ``found`` has them all, and
    where nothing was asked."""
    times_before: int | None
    """How many places have it in the lines before the first one in ``found``."""
    times_total: int | None
    """How many places of the file have it."""
