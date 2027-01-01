"""What Studio answers about a table file: one page of it
(``docs/design/workspace-protocol-details.md``, "Tables")."""

from typing import Literal

from pydantic import Field

from isd_workspace_protocol.base import Lineage, ProtocolModel
from isd_workspace_protocol.reads import ReferenceState
from isd_workspace_protocol.refs import ResourceRef

__all__ = ["Table", "TableColumn", "TableRow"]


class TableColumn(ProtocolModel):
    name: str
    """As the file names it: empty where it does not, and two can have the same name."""
    kind: Literal["number", "text"] | str
    """``number`` where every cell of the first 10,000 rows that is not a word for
    nothing reads as one. A value that a reader does not know is treated as ``text``."""
    longest: int
    """The characters of the longest cell of the column in the whole file, the name not
    counted; 0 where there is none, and no more than a cell of an answer has."""


class TableRow(ProtocolModel):
    row: int
    """The data row of the file, from 1, whatever order the rows are shown in."""
    cells: list[str]
    """One for each column, as written in the file, without the quotes of its format."""
    cut: list[int] = Field(default_factory=list)
    """The columns, from 0, whose cell is longer than what is given here; absent where
    none. With ``whole`` a cell is cut only where its row alone is more than a page."""


class Table(ProtocolModel):
    """One page of a CSV or TSV file."""

    lineage: Lineage
    rev: int
    ref: ResourceRef
    """The file, pinned to the hash of the bytes that the rows are from."""
    state: ReferenceState
    """Of the reference asked: ``gone`` where it names another version than this one,
    which is the latest."""
    notes: list[str]
    """Sentences for the person: what they must know about the file and the answer."""
    columns: list[TableColumn]
    rows_in_file: int
    """All data rows."""
    decimal: Literal[".", ","]
    """The sign before a number's fraction: ``,`` where the file may write ``1,5`` as a
    number, as one that is parted by semicolons does."""
    total: int
    """Those that ``find`` left."""
    from_: int = Field(alias="from")
    """The place of the first row here among the ``total``, from 0."""
    at: int | None
    """The place among the ``total``, from 0, of the row that ``row`` asked for; null
    where none was asked for, or it is not among them. ``from`` is then the largest
    multiple of ``limit`` at or before it; a page that is cut short can end before it."""
    places: list[int | None] | None
    """Where each row that ``places`` asked for stands among the ``total``, from 0, in
    the order asked; null for one that is not among them. Null where none were asked."""
    rows: list[TableRow]
    """Fewer than were asked for where the page would be too large, and never none
    while ``from`` is below ``total``."""
