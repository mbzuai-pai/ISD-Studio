"""What Studio answers about a structure file: what a viewer needs of it, told apart by
``kind`` (``docs/design/workspace-protocol-details.md``, "Structures")."""

from typing import Literal

from pydantic import Field

from isd_workspace_protocol.base import Lineage, ProtocolModel
from isd_workspace_protocol.reads import ReferenceState
from isd_workspace_protocol.refs import ResourceRef

__all__ = [
    "ModelChain",
    "ModelMap",
    "ModelMapChain",
    "ModelMapRun",
    "ModelResidue",
    "ModelStructure",
    "SecondaryStructure",
]


class _Structure(ProtocolModel):
    lineage: Lineage
    rev: int
    ref: ResourceRef
    """The file, pinned to the hash of the bytes that were read for this answer."""
    state: ReferenceState
    """Of the reference asked: ``gone`` where it names another version than this one,
    which is the latest."""
    record: ResourceRef | None
    """The record that was asked about, pinned; null where none was."""
    record_state: ReferenceState | None
    """The same, of ``of``."""
    notes: list[str]
    """Sentences for the person: what they must know about the file and the answer."""


class SecondaryStructure(_Structure):
    """The first structure of a ``.dbn``, ``.ct`` or ``.bpseq`` file."""

    kind: Literal["secondary"]
    name: str
    sequence: str
    """As written; empty where the file gives none."""
    length: int
    pairs: list[tuple[int, int]]
    """``[i, j]`` with ``1 <= i < j <= length``."""
    numbering: list[int] | None
    """A CT file's natural numbers, where any differs from the position."""
    entries: int
    """How many structures the file has."""
    matches: bool | None
    """Whether length and sequence are the record's, U and T and case aside; with no
    sequence in the file, the length alone. Null where no record was asked about."""


class ModelResidue(ProtocolModel):
    number: str
    """The author's, with its insertion code: ``52A``."""
    name: str
    letter: str
    """The base or amino acid, or that of the parent; ``N`` or ``X`` where the file does
    not say, and empty for water and other residues."""
    kind: Literal["nucleotide", "amino", "other"] | str
    """A value that a reader does not know is treated as ``other``."""
    water: bool
    modified: bool
    position: int | None
    """In the record, as proposed. A missing residue has the position it aligns to, and is
    in no run of the map."""
    atoms: list[tuple[str, str, float, float, float]]
    """``[name, element, x, y, z]``, in ångströms. Empty for a residue that the file names
    as missing."""


class ModelChain(ProtocolModel):
    id: str
    residues: list[ModelResidue]
    """In the order of the file, missing ones in their places."""
    unplaced: list[ModelResidue]
    """Missing residues whose place in the chain the file does not tell."""


class ModelMapRun(ProtocolModel):
    """Consecutive residues at consecutive record positions from ``start``."""

    chain: str
    from_: str = Field(alias="from")
    to: str
    start: int


class ModelMapChain(ProtocolModel):
    """What a person must know of the proposal for one chain."""

    chain: str
    note: str
    """Why nothing or only part is proposed, as sentences; often empty."""
    left_out: list[str]
    """Residues of the polymer with coordinates that are in no run: nucleotides, and those
    whose chemistry is not known."""
    ambiguous: list[str]
    """Residues that equally good alignments put in different places, or leave out."""
    differing: int
    """Residues in the runs whose base is not that of their position."""


class ModelMap(ProtocolModel):
    by: Literal["proposed"] | str
    """``proposed``: Studio aligned the sequences just now, and no person has confirmed
    it. A reader treats a value that it does not know as not confirmed either."""
    runs: list[ModelMapRun]
    chains: list[ModelMapChain]


class ModelStructure(_Structure):
    """The first model of a ``.pdb``, ``.ent``, ``.cif`` or ``.mmcif`` file."""

    kind: Literal["model"]
    chains: list[ModelChain]
    map: ModelMap | None
    """Null where no record was asked about."""
