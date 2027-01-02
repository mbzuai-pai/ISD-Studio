"""What Studio answers about a FASTA file: some of its sequences, and where a motif
stands in them (``docs/design/workspace-protocol-details.md``, "Sequences")."""

from typing import Literal

from pydantic import Field

from isd_workspace_protocol.base import Lineage, ProtocolModel
from isd_workspace_protocol.reads import ReferenceState
from isd_workspace_protocol.refs import ResourceRef

__all__ = ["SequenceFile", "SequenceHit", "SequenceHits", "SequenceRow"]


class SequenceRow(ProtocolModel):
    """One record of the file, with the letters that were asked for."""

    nth: int
    """Which record of the file it is, from 1, whatever ``find`` says."""
    name: str
    """The line of its name up to the first blank or tab, without the ``>``; empty where
    the line has none, and for a file without such a line."""
    about: str
    """The rest of that line."""
    length: int
    """The letters of the record."""
    gc: int | None
    """How many of them are G or C, small ones too; null for proteins and other
    letters."""
    known: int | None
    """How many are A, C, G, T or U; null for proteins and other letters."""
    folded: bool
    """A structure in brackets follows the sequence."""
    sequence: str
    """The letters from ``left`` on, ``across`` of them at most, as they are written; one
    that is not printable ASCII is ``?``."""
    structure: str | None
    """The signs of the brackets under those letters; null where ``folded`` is false, and
    where ``across`` is 0."""
    cut: bool = False
    """``name`` or ``about`` is longer than this; absent where neither is."""


class SequenceFile(ProtocolModel):
    """Some records of a FASTA file."""

    lineage: Lineage
    rev: int
    ref: ResourceRef
    """The file, pinned to the hash of the bytes that were read."""
    state: ReferenceState
    """Of the reference asked: ``gone`` where it names another version than this one,
    which is the latest."""
    notes: list[str]
    """Sentences for the person: what they must know about the file and the answer."""
    letters: Literal["rna", "dna", "protein", "other"] | str
    """What most of the file is. A reader treats one that it does not know as
    ``other``."""
    aligned: bool
    """More than one record, all of the same length, and at least one gap (``-`` or
    ``.``) in the file."""
    records: int
    """The records of the file."""
    total: int
    """Those that ``find`` leaves: those whose line of a name has all its words. All of
    them without one."""
    named: int | None
    """How many of ``total`` have all the words of ``find`` in the name itself; null
    without ``find``."""
    shortest: int
    """Of the lengths in letters, of all records; 0 where there are none."""
    longest: int
    sum: int
    from_: int = Field(alias="from")
    """The place, from 0, of the first row among the records that ``find`` leaves."""
    rows: list[SequenceRow]
    """Fewer than were asked for where their letters would be more than an answer has,
    and never none while ``from`` is below ``total``."""


class SequenceHit(ProtocolModel):
    """One place where the motif stands."""

    nth: int
    """The record, from 1."""
    name: str
    from_: int = Field(alias="from")
    """The first letter and the last, from 1, both in it, counted in the letters of the
    record as they stand in the file; in an alignment, its columns."""
    to: int
    strand: Literal["+", "-"] | str
    """``-`` where the reverse complement of the motif stands here, on the strand of the
    file."""
    cut: bool = False
    """``name`` is longer than this; absent where it is not."""


class SequenceHits(ProtocolModel):
    """Where a motif stands, some places at a time."""

    lineage: Lineage
    rev: int
    ref: ResourceRef
    state: ReferenceState
    notes: list[str]
    hits: list[SequenceHit]
    """In the order of the records, then by ``from``, and of one place ``+`` first."""
    counted: int
    """How many there are from where this answer began, as far as it was looked."""
    whole: bool
    """Whether it was looked to the end of the file, or of the record of ``nth``; false
    where ``until`` is before that end."""
    next: str | None
    """What ``after`` takes to go on from here; null where there is nothing more before
    the end, or before ``until``."""
