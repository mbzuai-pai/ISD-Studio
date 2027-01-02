"""What Studio answers about a file of arrays: what is in it, and one of the arrays
(``docs/design/workspace-protocol-details.md``, "Arrays")."""

from typing import Literal

from pydantic import Field

from isd_workspace_protocol.base import Lineage, ProtocolModel
from isd_workspace_protocol.reads import ReferenceState
from isd_workspace_protocol.refs import ResourceRef

__all__ = ["ArrayCells", "ArrayEntry", "ArrayFile", "ArraySummary", "ArrayValues"]


class ArrayEntry(ProtocolModel):
    name: str
    """As the file names it: empty for the one array of a ``.npy``."""
    dtype: str
    """The kind of its values, in the usual words: ``float32``, ``bfloat16``, ``int64``,
    ``uint8``, ``bool``, ``complex64``, ``text``, ``record``, ``object``, ``datetime64``
    and others. A reader treats one that it does not know as it treats ``record``."""
    shape: list[int]
    """The length of each axis; empty for one value that stands alone."""
    size: int
    """The number of values."""
    bytes: int | None
    """What the values take, unpacked; null for Python objects, which are not looked
    into."""


class ArrayFile(ProtocolModel):
    """What a ``.npy``, ``.npz`` or ``.safetensors`` file holds."""

    lineage: Lineage
    rev: int
    ref: ResourceRef
    """The file, pinned to the hash of the bytes that were read."""
    state: ReferenceState
    """Of the reference asked: ``gone`` where it names another version than this one,
    which is the latest."""
    notes: list[str]
    """Sentences for the person: what they must know about the file and the answer."""
    format: Literal["npy", "npz", "safetensors"] | str
    arrays: list[ArrayEntry]
    """In the order of the file, the first 10,000."""
    more: int
    """The arrays of the file that are not listed here."""
    metadata: dict[str, str]
    """The text pairs of a Safetensors header; empty otherwise."""


class ArraySummary(ProtocolModel):
    """What all the values of one array come to."""

    nan: int
    """Values that are not a number."""
    infinite: int
    """Values without end, of either sign."""
    zero: int
    least: str | None
    """The smallest finite value, written as the values are; null where none is."""
    greatest: str | None
    mean: float | None
    """Of the finite values; true and false count as 1 and 0."""
    spread: float | None
    """The standard deviation of the finite values, with their number in the
    denominator (not one less)."""
    bins: list[int]
    """How many finite values fall into each of 40 equal parts between ``least`` and
    ``greatest``, the last with ``greatest`` itself; one where they are all equal, and
    none where there is no finite value."""
    first_nan: list[int] | None
    """Where the first value that is not a number stands, in C order of the array's
    shape, whatever the order in the file: the place on each axis, from 0, and so empty
    for one value that stands alone. Null where there is none."""
    first_infinite: list[int] | None
    """The same of the first value without end."""
    first_least: list[int] | None
    """The same of the first value that is ``least``, where -0.0 is the same as 0.0."""
    first_greatest: list[int] | None
    """The same of the first value that is ``greatest``."""


class ArrayCells(ProtocolModel):
    """A window of an array in cells of ``down`` rows and ``along`` columns, the last
    row and the last column of cells of fewer where the window ends within them."""

    down: int
    along: int
    least: list[list[str | None]]
    """Rows of cells: of each the smallest finite value, written as ``values`` are; null
    where it has none. Of zeros, -0.0 is the smaller."""
    greatest: list[list[str | None]]
    """The same of the greatest; of zeros, 0.0 is the greater."""
    mean: list[list[float | None]]
    """The mean of the finite values, and of booleans the share that is true; null where
    there is none. Rounded as a float64, so it can pass the texts of the ends by as much
    as those are shortened."""
    odd: list[list[int]]
    """How many values of each cell are nan or infinite."""


class ArrayValues(ProtocolModel):
    """One array of a file: its entry, its summary and a window of its values."""

    lineage: Lineage
    rev: int
    ref: ResourceRef
    state: ReferenceState
    notes: list[str]
    """Sentences for the person: what they must know about the file. Why there is no
    summary, and that texts are cut, are said in fields of their own."""
    format: Literal["npy", "npz", "safetensors"] | str
    array: ArrayEntry
    summary: ArraySummary | None
    """Over all values of the array, whatever the window; null where there can be none,
    and ``why_no_summary`` says why, and where it is still to be asked for."""
    summarized: bool
    """Whether ``summary`` is all that there is to have. False where the answer was
    asked not to wait for it (``summary=0``) and it is not made yet: then it is null,
    and asking again without that gives it."""
    why_no_summary: str | None
    """Why there can be no summary, as a sentence for the person: of text, complex
    numbers, records and an array of more than 250,000,000 values, and where it failed
    for this version of the file. Null where there is a summary or it is still to be
    asked for."""
    at: list[int]
    """The place on each axis before the last two at which the window is taken."""
    rows: int
    """The length of the axis before the last: of the only one, where there is one; 1
    for one value that stands alone."""
    columns: int
    """The length of the last axis; 1 where there is none or only one."""
    from_: int = Field(alias="from")
    """The row of the first of ``values``, from 0."""
    left: int
    """The column of the first value of each, from 0."""
    values: list[list[str]]
    """Rows of values. Each number is the shortest text that reads back as the same
    number of its own kind, or ``nan``, ``inf``, ``-inf``, ``true`` or ``false``. Fewer
    rows than were asked for where the window would have more than 20,000 values. A text
    has at most 2,000 characters, and fewer in a window of more than 1,000 values; asked
    for alone (``limit=1``, and one column or ``across=1``), at most 2,000,000."""
    texts_cut_at: int | None
    """The number of characters (of Unicode, not of UTF-16) that texts of ``values`` are
    cut at, where at least one of them is cut: after a whole character. Null where all are
    whole."""
    cells: ArrayCells | None
    """The window in cells, where ``down`` or ``along`` of the request is more than 1;
    ``values`` is then empty. Null otherwise."""
