"""3D structure files (PDB and mmCIF): the reader for them
(``docs/design/workspace-protocol-details.md``, "Structures").

:func:`read` gives the first model of a file, chain by chain, and
:mod:`~isd_studio.workspace.modelmap` maps its residues to a record. Anything that cannot
be read is refused with a :class:`ModelFileError`, one sentence that says what is wrong and
where. A sentence quotes at most a short, printable piece of the file, and never a path.

**Chains.** A chain is an author chain ID, so the polymer, ligands and water that mmCIF
gives separate label chains are one chain, as in a PDB file. Residues are in the order of
the file. A residue is a number with an insertion code, and a file in which two different
residues share both in one chain is refused, since a reference could mean either.

**Missing residues.** ``REMARK 465`` of a PDB file and ``_pdbx_unobs_or_zero_occ_residues``
or ``_pdbx_poly_seq_scheme`` of an mmCIF file name residues of the polymer that have no
coordinates. They stand in the chain where they belong, with no atoms. mmCIF says where
through its sequence numbers. A PDB file gives only the author number, so they are placed
by it only where the numbers of the chain go up; otherwise they are in ``Chain.unplaced``.
Where a file says nothing about missing residues, ``Model.missing_listed`` is false, and the
reader adds none for a jump in numbering. ``SEQRES`` is not read: it has no author numbers.
A line of ``REMARK 465`` that cannot be understood does not refuse the file; it is told in
``Model.warnings``.

**Ligands.** Water, a ``HETATM`` residue after the last ``TER`` of its chain in a PDB file,
and one with no ``label_seq_id`` in mmCIF are not part of the polymer, unless ``MODRES`` or
``_pdbx_struct_mod_residue`` says that it is a modified residue. A ``TER`` that more
``ATOM`` records of the chain follow is a break in the chain, not its end.

**Alternative locations.** One is chosen for a whole residue: that of the highest mean
occupancy, the first of equals. Its atoms are kept with those that have only one location.
Atoms with no location marked are one of these where each marked atom is there without a mark
as well.
"""

import bisect
import codecs
import math
import re
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from itertools import pairwise
from typing import Final

__all__ = [
    "MAX_ATOMS",
    "MAX_BYTES",
    "MAX_CHAINS",
    "MAX_LINES",
    "MAX_LINE_LENGTH",
    "MAX_MODELS",
    "MAX_RESIDUES",
    "MAX_VALUES",
    "SUFFIXES",
    "Atom",
    "Chain",
    "Model",
    "ModelFileError",
    "Residue",
    "quoted",
    "read",
]

MAX_BYTES: Final = 32 * 1024 * 1024
"""A file is held whole in memory. The mmCIF file of a ribosome is near this."""
MAX_LINES: Final = 1_000_000
"""Lines in one file, so that a file of empty lines is not walked for long."""
MAX_LINE_LENGTH: Final = 16_384
"""Characters in one line. CIF allows 2048 and PDB 80."""
MAX_VALUES: Final = 8_000_000
"""Words in an mmCIF file."""
MAX_ATOMS: Final = 300_000
"""Atoms in the first model, with every alternative location. Above a ribosome."""
MAX_RESIDUES: Final = 100_000
"""Residues in the first model, missing ones and water included."""
MAX_CHAINS: Final = 2_000
MAX_MODELS: Final = 10_000
"""Models in one file. NMR ensembles have some hundreds."""
SUFFIXES: Final = (".pdb", ".ent", ".cif", ".mmcif")
_MAX_CHAIN_ID: Final = 64
_MAX_NAME: Final = 16
_MAX_COLUMNS: Final = 200

_WATER: Final = frozenset({"HOH", "WAT", "SOL", "H2O", "DOD", "TIP", "TIP3"})
_STANDARD_NT: Final = {
    "A": ("rna", "A"),
    "C": ("rna", "C"),
    "G": ("rna", "G"),
    "U": ("rna", "U"),
    "DA": ("dna", "A"),
    "DC": ("dna", "C"),
    "DG": ("dna", "G"),
    "DT": ("dna", "T"),
    "DU": ("dna", "U"),
}
# Used only where a residue with one of these names has no declaration in the file. Each
# is a code of the wwPDB Chemical Component Dictionary for one common modification of one
# parent, so the name fixes the parent. A name outside this list stays unknown.
_MODIFIED_NT: Final = {
    "PSU": "U",
    "5MU": "U",
    "H2U": "U",
    "4SU": "U",
    "OMU": "U",
    "5MC": "C",
    "OMC": "C",
    "OMG": "G",
    "2MG": "G",
    "M2G": "G",
    "7MG": "G",
    "1MA": "A",
    "A2M": "A",
}
# AMBER's names for RNA, with 5 or 3 at an end of a strand. Read so only where the residue
# has a sugar, since RU alone is also a ruthenium ion.
_AMBER: Final = {f"R{base}{end}": base for base in "ACGU" for end in ("", "5", "3")}
# The old name of thymidine and CHARMM's names, which do not say which sugar it is. Read so
# only with a sugar too: ADE and URA alone are also the free bases.
_OTHER_NAMES: Final = {
    "T": "T",
    "ADE": "A",
    "CYT": "C",
    "GUA": "G",
    "URA": "U",
    "THY": "T",
}
_AMINO: Final = {
    "ALA": "A",
    "ARG": "R",
    "ASN": "N",
    "ASP": "D",
    "CYS": "C",
    "GLN": "Q",
    "GLU": "E",
    "GLY": "G",
    "HIS": "H",
    "ILE": "I",
    "LEU": "L",
    "LYS": "K",
    "MET": "M",
    "PHE": "F",
    "PRO": "P",
    "SER": "S",
    "THR": "T",
    "TRP": "W",
    "TYR": "Y",
    "VAL": "V",
    "SEC": "U",
    "PYL": "O",
}

_NUMBER: Final = re.compile(
    r"[-+]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][-+]?[0-9]+)?"
)
_INTEGER: Final = re.compile(r"[-+]?[0-9]{1,9}")


class ModelFileError(ValueError):
    """A file or a map that cannot be used; its message is a sentence for a person."""


@dataclass(frozen=True, slots=True)
class Atom:
    name: str
    element: str
    """As written; empty where the file does not give it."""
    x: float
    y: float
    z: float
    occupancy: float | None
    b_factor: float | None


@dataclass(frozen=True, slots=True)
class Residue:
    number: int
    insertion: str
    name: str
    kind: str
    """``rna``, ``dna``, ``protein``, ``water`` or ``other``."""
    letter: str
    """The base or amino acid, or that of the parent. ``N`` or ``X`` where the file does
    not say, and empty for water and other residues."""
    modified: bool
    atoms: tuple[Atom, ...]
    """Empty for a residue that the file names and the model lacks."""
    alternatives: bool = False
    """The file has other locations or names for some of this residue, not kept here."""
    polymer: bool = True
    """False for water, and for an ion or ligand that the file sets apart from the polymer
    (see above). A PDB file without ``TER`` sets none apart but water."""

    @property
    def id(self) -> str:
        return f"{self.number}{self.insertion}"

    @property
    def missing(self) -> bool:
        return not self.atoms


@dataclass(frozen=True, slots=True)
class Chain:
    id: str
    residues: tuple[Residue, ...]
    unplaced: tuple[Residue, ...] = ()
    """Missing residues whose place in ``residues`` the file does not tell."""


@dataclass(frozen=True, slots=True)
class Model:
    """The first model of a file, in file order."""

    models: int
    """How many models the file has."""
    chains: tuple[Chain, ...]
    missing_listed: bool
    """Whether the file says which residues are missing."""
    warnings: tuple[str, ...] = ()
    """What in the file could not be understood and was passed over."""

    def chain(self, chain_id: str) -> Chain | None:
        return next((c for c in self.chains if c.id == chain_id), None)


# -- Sentences -------------------------------------------------------------------------


def quoted(value: str) -> str:
    """A value of the file as a sentence can hold it: short, printable and no path."""
    if "/" in value or "\\" in value or not value.isprintable():
        return "a value"
    return f'"{value}"' if len(value) <= 20 else f'"{value[:20]}..."'


def _refuse(line: int, what: str) -> ModelFileError:
    return ModelFileError(f"Line {line}: {what}.")


def _residue_name(chain: str, number: int, insertion: str) -> str:
    where = f"chain {quoted(chain)}" if chain else "the chain with no name"
    return f"residue {number}{insertion} of {where}"


# -- What both formats collect ---------------------------------------------------------

# One atom of the first model: line, chain, number, insertion code, residue name, atom
# name, alternative location, hetero and outside the polymer, label chain, label number,
# and the Atom. A tuple, since there are many.
_Raw = tuple[int, str, int, str, str, str, str, bool, str, "int | None", Atom]
_Key = tuple[str, int, str]


@dataclass(slots=True)
class _Missing:
    line: int
    chain: str
    number: int
    insertion: str
    name: str
    label_chain: str = ""
    label_number: int | None = None
    remark: bool = False  # from REMARK 465, which may be passed over


@dataclass(slots=True)
class _Collected:
    atoms: list[_Raw]
    declared: dict[tuple[str, int, str, str], tuple[str, int]]
    """(chain, number, insertion, name) of a modified residue: its parent and line."""
    missing: dict[_Key, _Missing]
    missing_listed: bool
    models: int
    warnings: list[str]


def _declare(
    found: _Collected, line: int, key: tuple[str, int, str, str], parent: str
) -> None:
    before = found.declared.get(key)
    if before is not None and before[0] != parent:
        raise _refuse(
            line,
            f"{_residue_name(*key[:3])} is given a second parent, different from "
            f"the one on line {before[1]}",
        )
    found.declared[key] = (parent, line)
    if len(found.declared) > MAX_RESIDUES:
        raise ModelFileError("The file declares too many modified residues.")


def _miss(found: _Collected, item: _Missing) -> None:
    key = (item.chain, item.number, item.insertion)
    before = found.missing.get(key)
    if before is None:
        if len(found.missing) == MAX_RESIDUES:
            raise ModelFileError(
                f"The file has more than {MAX_RESIDUES:,} missing residues."
            )
        found.missing[key] = item
    elif before.name != item.name:
        raise _refuse(
            item.line,
            f"{_residue_name(*key)} is listed as missing under two names",
        )
    elif before.label_number is None:
        found.missing[key] = item


def _warn(found: _Collected, line: int, what: str) -> None:
    if len(found.warnings) < 10:
        found.warnings.append(f"Line {line}: {what}, so it was passed over.")


def _number(line: int, text: str, what: str) -> float:
    if _NUMBER.fullmatch(text) is None:
        raise _refuse(line, f"the {what} {quoted(text)} is not a number")
    value = float(text)
    if not math.isfinite(value):
        raise _refuse(line, f"the {what} {quoted(text)} is not a finite number")
    return value


def _integer(line: int, text: str, what: str) -> int:
    if not text:
        raise _refuse(line, f"the {what} is missing")
    if _INTEGER.fullmatch(text) is None:
        raise _refuse(line, f"the {what} {quoted(text)} is not a whole number")
    return int(text)


def _chain_id(line: int, chain: str) -> None:
    if len(chain) > _MAX_CHAIN_ID or not chain.isprintable():
        raise _refuse(line, "the chain ID is too long or has unprintable characters")


def _name(line: int, name: str, what: str) -> None:
    if not name or len(name) > _MAX_NAME or not name.isprintable():
        raise _refuse(line, f"the {what} name is missing or cannot be read")


def _insertion(line: int, code: str) -> None:
    if code and not (len(code) == 1 and code.isascii() and code.isalpha()):
        raise _refuse(line, f"the insertion code {quoted(code)} is not one letter")


def _element(line: int, element: str) -> None:
    if len(element) > _MAX_NAME or not element.isprintable():
        raise _refuse(line, "the element cannot be read")


def _too_many_atoms() -> ModelFileError:
    return ModelFileError(f"The first model has more than {MAX_ATOMS:,} atoms.")


def _too_many_models() -> ModelFileError:
    return ModelFileError(f"The file has more than {MAX_MODELS:,} models.")


# -- PDB -------------------------------------------------------------------------------

_PDB_RECORD: Final = re.compile(
    r"^(?:ATOM |HETATM|TER(?![A-Z])|MODEL |ENDMDL|MODRES|REMARK 465)[^\n]*",
    re.MULTILINE,
)
_PDB_MODEL_ONLY: Final = re.compile(r"^(?:MODEL |ENDMDL)[^\n]*", re.MULTILINE)


def _pdb_records(text: str) -> Iterator[tuple[int, str]]:
    """The records that are read, each with its line number. After the first model only
    ``MODEL`` and ``ENDMDL`` are looked for."""
    pattern = _PDB_RECORD
    position, line = 0, 1
    while match := pattern.search(text, position):
        line += text.count("\n", position, match.start())
        position = match.start()
        record = match[0]
        yield line, record
        if record.startswith("ENDMDL"):
            pattern = _PDB_MODEL_ONLY
        line += text.count("\n", position, match.end())
        position = match.end()


def _pdb_missing(line: int, record: str) -> _Missing | None:
    """A row of ``REMARK 465``; None for one of another model."""
    model = record[11:14].strip()
    if model and _integer(line, model, "model number") != 1:
        return None
    name = record[15:18].strip()
    number = _integer(line, record[21:26].strip(), "residue number")
    insertion = record[26:27].strip()
    chain = record[19:20].strip()
    _chain_id(line, chain)
    _name(line, name, "residue")
    _insertion(line, insertion)
    if record[18:19].strip() or record[20:21].strip() or record[27:].strip():
        raise _refuse(line, "the missing residue is not in the columns of REMARK 465")
    return _Missing(line, chain, number, insertion, name, remark=True)


class _Remark465:
    """The list of missing residues. Explaining lines come before its header, which for an
    NMR ensemble may follow a ``MODELS 1-20`` line and have no ``M`` column."""

    def __init__(self) -> None:
        self.header = False
        self.applies = True  # to the first model
        self.first_line = 0

    def line(self, found: _Collected, line: int, record: str) -> None:
        words = record[10:].split()
        if words[-3:] == ["RES", "C", "SSSEQI"] and words[:-3] in ([], ["M"]):
            self.header = found.missing_listed = True
        elif words[:1] == ["MODELS"]:
            first = words[1].partition("-")[0] if len(words) > 1 else ""
            self.applies = first == "1"
        elif words and not self.header:
            self.first_line = self.first_line or line
        elif words and self.applies:
            try:
                item = _pdb_missing(line, record)
            except ModelFileError:
                _warn(found, line, "a missing residue of REMARK 465 cannot be read")
                return
            if item is None:
                return
            before = found.missing.get((item.chain, item.number, item.insertion))
            if before is not None and before.name != item.name:
                _warn(found, line, "REMARK 465 lists a residue under two names")
            else:
                _miss(found, item)

    def end(self, found: _Collected) -> None:
        if self.first_line and not self.header:
            _warn(found, self.first_line, "REMARK 465 has no list that can be read")


def _pdb_atom(line: int, record: str, outside: bool) -> _Raw:
    if len(record) < 54:
        raise _refuse(line, "the atom line is cut short before the end of z")
    # The last three fields are of fixed width and aligned to the right, so a line that
    # ends inside one of them was cut.
    for start, end, what in (
        (54, 60, "occupancy"),
        (60, 66, "B factor"),
        (76, 78, "element"),
    ):
        if start < len(record) < end and record[start:].strip():
            raise _refuse(line, f"the line is cut short inside the {what}")
    if record[20] != " " and record[17:21] != "TIP3":
        raise _refuse(line, "column 21 should be blank, between residue name and chain")
    hetero = record.startswith("HETATM")
    name = record[12:16].strip()
    residue = record[17:21].strip()
    chain = record[21].strip()
    number = _integer(line, record[22:26].strip(), "residue number")
    insertion = record[26].strip()
    element = record[76:78].strip()
    _chain_id(line, chain)
    _name(line, residue, "residue")
    _name(line, name, "atom")
    _insertion(line, insertion)
    _element(line, element)
    if record[27:30].strip():
        raise _refuse(line, "the columns before x should be blank")
    x = _number(line, record[30:38].strip(), "x coordinate")
    y = _number(line, record[38:46].strip(), "y coordinate")
    z = _number(line, record[46:54].strip(), "z coordinate")
    occupancy = record[54:60].strip()
    b_factor = record[60:66].strip()
    atom = Atom(
        name,
        element,
        x,
        y,
        z,
        _number(line, occupancy, "occupancy") if occupancy else None,
        _number(line, b_factor, "B factor") if b_factor else None,
    )
    return (
        line,
        chain,
        number,
        insertion,
        residue,
        name,
        record[16].strip(),
        hetero and outside,
        "",
        None,
        atom,
    )


def _read_pdb(text: str) -> _Collected:
    found = _Collected([], {}, {}, False, 0, [])
    missing = _Remark465()
    ended: set[str] = set()  # chains whose polymer a TER has closed
    after: dict[str, list[int]] = {}  # their HETATM atoms since that TER
    last_chain = ""
    in_model = loose_atoms = False
    for line, record in _pdb_records(text):
        if record.startswith(("ATOM ", "HETATM")):
            loose_atoms = loose_atoms or not found.models
            if len(found.atoms) == MAX_ATOMS:
                raise _too_many_atoms()
            last_chain = chain = record[21:22].strip()
            if record.startswith("ATOM ") and chain in ended:
                # The chain goes on, so that TER was a break and not its end.
                ended.discard(chain)
                for index in after.pop(chain, []):
                    row = found.atoms[index]
                    found.atoms[index] = (*row[:7], False, *row[8:])
            if chain in ended:
                after.setdefault(chain, []).append(len(found.atoms))
            found.atoms.append(_pdb_atom(line, record, chain in ended))
        elif record.startswith("MODEL "):
            if in_model or loose_atoms:
                raise _refuse(
                    line, "a model starts inside another, or after loose atoms"
                )
            in_model = True
            found.models += 1
            if found.models > MAX_MODELS:
                raise _too_many_models()
        elif record.startswith("ENDMDL"):
            if not in_model:
                raise _refuse(line, "a model ends that never started")
            in_model = False
        elif record.startswith("TER"):
            ended.add(record[21:22].strip() or last_chain)
        elif record.startswith("MODRES"):
            name, chain = record[12:15].strip(), record[16:17].strip()
            number = _integer(line, record[18:22].strip(), "residue number")
            key = (chain, number, record[22:23].strip(), name)
            _declare(found, line, key, record[24:27].strip())
        else:
            missing.line(found, line, record)
    if in_model:
        raise ModelFileError("The file is cut short: its last model never ends.")
    missing.end(found)
    found.models = max(found.models, 1)
    return found


# -- mmCIF -----------------------------------------------------------------------------


class _Quoted(str):
    """A value written in quotes or as a text block: never a tag, a keyword or unknown."""

    __slots__ = ()


_CIF_TOKEN: Final = re.compile(
    r"""[ \t]+
    |(?P<comment>\#.*)
    |'(?P<single>(?:[^']|'(?![ \t]|$))*)'(?=[ \t]|$)
    |"(?P<double>(?:[^"]|"(?![ \t]|$))*)"(?=[ \t]|$)
    |(?P<bare>[^ \t]+)""",
    re.VERBOSE,
)


def _cif_split(number: int, line: str) -> list[str]:
    if "'" not in line and '"' not in line and "#" not in line:
        return line.split()
    tokens: list[str] = []
    for match in _CIF_TOKEN.finditer(line):
        kind = match.lastgroup
        if kind == "bare":
            word = match["bare"]
            if word[0] in "'\"":
                raise _refuse(number, "a quoted value is never closed")
            tokens.append(word)
        elif kind == "single" or kind == "double":
            tokens.append(_Quoted(match[kind]))
        elif kind == "comment":
            break
    return tokens


def _cif_lines(text: str) -> Iterator[tuple[int, list[str], bool]]:
    """The words of each line that has any, with its number, and whether one may be a
    tag or a keyword (all of those hold ``_``)."""
    start, number, values = 0, 1, 0
    length = len(text)
    while start < length:
        end = text.find("\n", start)
        if end < 0:
            end = length
        if text.startswith(";", start):
            close = text.find("\n;", start)
            if close < 0:
                raise _refuse(number, "a text block that starts with ; is never closed")
            tokens: list[str] = [_Quoted(text[start + 1 : close])]
            lines = text.count("\n", start, close) + 1
            end = text.find("\n", close + 1)
            end = length if end < 0 else end
            rest = text[close + 2 : end]
            if rest.strip() and not rest[0].isspace():
                raise _refuse(number + lines, "text follows the ; that ends a block")
            tokens += _cif_split(number + lines, rest)
            special = "_" in rest
            yield number, tokens, special
            number += lines
        else:
            line = text[start:end]
            tokens = _cif_split(number, line)
            if tokens:
                values += len(tokens)
                if values > MAX_VALUES:
                    raise ModelFileError(
                        f"The file has more than {MAX_VALUES:,} values."
                    )
                yield number, tokens, "_" in line
        start, number = end + 1, number + 1


def _is_tag_or_keyword(token: str) -> bool:
    if type(token) is not str:
        return False
    if token[:1] == "_":
        return True
    lower = token[:8].lower()
    return lower.startswith(("data_", "save_")) or lower in (
        "loop_",
        "stop_",
        "global_",
    )


def _value(token: str) -> str:
    """The text of a value; empty where mmCIF says there is none (``.`` or ``?``)."""
    if type(token) is str and (token == "." or token == "?"):
        return ""
    return str(token)


_ATOMS: Final = "_atom_site"
_MODIFIED: Final = "_pdbx_struct_mod_residue"
_UNOBSERVED: Final = "_pdbx_unobs_or_zero_occ_residues"
_SCHEME: Final = "_pdbx_poly_seq_scheme"
_WANTED: Final = (_ATOMS, _MODIFIED, _UNOBSERVED, _SCHEME)
# The columns that are read of the three tables beside the atoms; no others are kept.
_USED: Final = frozenset(
    [
        "auth_asym_id",
        "auth_comp_id",
        "auth_seq_id",
        "label_asym_id",
        "label_comp_id",
        "label_seq_id",
        "asym_id",
        "mon_id",
        "seq_id",
        "pdb_ins_code",
        "pdb_model_num",
        "pdb_seq_num",
        "pdb_strand_id",
        "occupancy_flag",
        "polymer_flag",
        "parent_comp_id",
    ]
)

# The line of each value of a row, where they are not all on one.
_Lines = list[int] | None


@dataclass(slots=True)
class _Row:
    """A row of a wanted table: the columns that are read."""

    columns: dict[str, int]
    values: list[str]
    line: int
    lines: _Lines

    def get(self, *names: str) -> str:
        """The value of the first of the columns that the file has."""
        for name in names:
            index = self.columns.get(name)
            if index is not None:
                return _value(self.values[index])
        return ""

    def integer(self, what: str, *names: str) -> int:
        # The first column with a value: ``auth_seq_id`` may be empty in one row.
        name = next((n for n in names if self.get(n)), names[0])
        line = self.line
        if self.lines is not None and name in self.columns:
            line = self.lines[self.columns[name]]
        return _integer(line, self.get(name), what)


_Tables = dict[str, list[_Row]]


class _AtomRows:
    """Takes the rows of ``_atom_site`` as they come, so that they are not kept as words."""

    def __init__(self, columns: dict[str, int]) -> None:
        def pick(*names: str) -> int | None:
            return next((columns[n] for n in names if n in columns), None)

        def need(*names: str) -> int:
            index = pick(*names)
            if index is None:
                raise ModelFileError(f"The file has no _atom_site.{names[0]} column.")
            return index

        self.x, self.y, self.z = need("cartn_x"), need("cartn_y"), need("cartn_z")
        self.atom = need("label_atom_id", "auth_atom_id")
        self.residue = need("auth_comp_id", "label_comp_id")
        self.chain = need("auth_asym_id", "label_asym_id")
        self.number = need("auth_seq_id", "label_seq_id")
        self.group = pick("group_pdb")
        self.insertion = pick("pdbx_pdb_ins_code")
        self.altloc = pick("label_alt_id")
        self.element = pick("type_symbol")
        self.occupancy = pick("occupancy")
        self.b_factor = pick("b_iso_or_equiv")
        self.label_chain = pick("label_asym_id")
        self.label_number = pick("label_seq_id")
        self.model = pick("pdbx_pdb_model_num")
        self.first: str | None = None
        self.models: set[str] = set()
        self.atoms: list[_Raw] = []

    def row(self, line: int, row: list[str], lines: _Lines) -> None:
        if self.model is not None:
            model = row[self.model]
            if model != self.first:
                if self.first is None:
                    self.first = model
                    self.models.add(model)
                else:
                    self.models.add(model)
                    if len(self.models) > MAX_MODELS:
                        raise _too_many_models()
                    return
        if len(self.atoms) == MAX_ATOMS:
            raise _too_many_atoms()

        def get(index: int | None) -> str:
            return "" if index is None else _value(row[index])

        def on(index: int | None) -> int:
            return line if lines is None or index is None else lines[index]

        def number(index: int | None, what: str) -> float:
            return _number(on(index), get(index), what)

        name, residue = get(self.atom), get(self.residue)
        chain, insertion = get(self.chain), get(self.insertion)
        element, group = get(self.element), get(self.group)
        text = get(self.number)
        at: int | None = self.number
        if not text and get(self.label_number):
            text, at = get(self.label_number), self.label_number
        author = _integer(on(at), text, "residue number")
        _chain_id(on(self.chain), chain)
        _name(on(self.residue), residue, "residue")
        _name(on(self.atom), name, "atom")
        _insertion(on(self.insertion), insertion)
        _element(on(self.element), element)
        if group not in ("ATOM", "HETATM", ""):
            what = f"the group {quoted(group)} is not ATOM or HETATM"
            raise _refuse(on(self.group), what)
        label = get(self.label_number)
        atom = Atom(
            name,
            element,
            number(self.x, "x coordinate"),
            number(self.y, "y coordinate"),
            number(self.z, "z coordinate"),
            number(self.occupancy, "occupancy") if get(self.occupancy) else None,
            number(self.b_factor, "B factor") if get(self.b_factor) else None,
        )
        self.atoms.append(
            (
                line,
                chain,
                author,
                insertion,
                residue,
                name,
                get(self.altloc),
                group == "HETATM" and self.label_number is not None and not label,
                get(self.label_chain),
                _integer(on(self.label_number), label, "sequence number")
                if label
                else None,
                atom,
            )
        )


class _CifReader:
    """A walk over the words of an mmCIF file, keeping the categories that are read."""

    def __init__(self) -> None:
        self.blocks: list[_Tables] = []
        self.atom_rows: list[_AtomRows] = []
        self.tag: tuple[int, str] | None = None  # a tag that waits for its value
        self.header: list[str] | None = None  # the tags after loop_
        self.width = 0  # values in a row of the loop that is being read
        self.sink: Callable[[int, list[str], _Lines], None] | None = None
        self.pending: list[str] = []  # of a row that goes on to another line
        self.lines: list[int] = []  # the line of each of them
        self.filled = 0
        self.loop_line = 0
        self.seen: set[str] = set()  # wanted categories of this block
        # Key and value pairs of wanted categories, until the block ends.
        self.pairs: dict[str, dict[str, tuple[int, str]]] = {}

    def values(self, line: int, tokens: list[str]) -> None:
        """Values of the loop being read."""
        self.filled += len(tokens)
        if self.sink is None:
            return
        width, pending = self.width, self.pending
        if not pending and len(tokens) == width:
            self.sink(line, tokens, None)
            return
        pending += tokens
        self.lines += [line] * len(tokens)
        whole = len(pending) - len(pending) % width
        for start in range(0, whole, width):
            lines = self.lines[start : start + width]
            several = lines if lines[0] != lines[-1] else None
            self.sink(lines[0], pending[start : start + width], several)
        del pending[:whole], self.lines[:whole]

    def end_loop(self) -> None:
        if self.header is not None:
            raise _refuse(self.loop_line, "the loop has no values")
        if self.width:
            if not self.filled or self.filled % self.width:
                raise _refuse(
                    self.loop_line, "the values of the loop do not fill its last row"
                )
            self.width, self.sink = 0, None
            self.pending.clear()
            self.lines.clear()

    def table(self, category: str, tags: list[str]) -> Callable[..., None]:
        """A new table of a wanted category, and what takes its rows."""
        rows: list[_Row] = []
        self.blocks[-1][category] = rows
        if category == _ATOMS:
            atoms = _AtomRows({tag: n for n, tag in enumerate(tags)})
            self.atom_rows.append(atoms)
            return atoms.row
        kept = [n for n, tag in enumerate(tags) if tag in _USED]
        columns = {tags[n]: at for at, n in enumerate(kept)}

        def keep(line: int, row: list[str], lines: _Lines) -> None:
            if len(rows) == MAX_RESIDUES:
                raise ModelFileError("A table of the file has too many rows.")
            at = None if lines is None else [lines[n] for n in kept]
            rows.append(_Row(columns, [row[n] for n in kept], line, at))

        return keep

    def end_block(self) -> None:
        self.end_loop()
        if self.tag is not None:
            raise _refuse(self.tag[0], "a tag has no value")
        for category, items in self.pairs.items():
            lines = [line for line, _ in items.values()]
            values = [value for _, value in items.values()]
            self.table(category, list(items))(lines[0], values, lines)
        self.pairs = {}
        self.seen = set()

    def start_loop(self, line: int) -> None:
        """The header is complete and its first value has come."""
        assert self.header is not None
        tags, self.header = self.header, None
        if not tags:
            raise _refuse(line, "a loop has no tags")
        self.width, self.filled = len(tags), 0
        parts = [tag.partition(".") for tag in tags]
        category = parts[0][0]
        if category not in _WANTED:
            if any(p[0] in _WANTED for p in parts):
                raise _refuse(line, "one loop mixes two categories")
            return
        if any(p[0] != category or not p[1] for p in parts):
            raise _refuse(line, "one loop mixes two categories")
        names = [p[2] for p in parts]
        if len(set(names)) != len(names):
            raise _refuse(line, "a tag is twice in one loop")
        if category in self.seen or category in self.pairs:
            raise _refuse(line, "a category is given twice")
        self.seen.add(category)
        self.sink = self.table(category, names)

    def word(self, line: int, token: str) -> None:
        if not _is_tag_or_keyword(token):
            if self.header is not None:
                self.start_loop(line)
            if self.width:
                self.values(line, [token])
            elif self.tag is not None:
                self.pair(line, self.tag[1], token)
                self.tag = None
            else:
                raise _refuse(line, "a value stands without a tag")
            return
        lower = token.lower()
        if self.tag is not None:
            raise _refuse(self.tag[0], "a tag has no value")
        if lower.startswith("data_"):
            self.end_block()
            self.blocks.append({})
        elif not self.blocks:
            raise _refuse(line, 'the file does not start with a "data_" line')
        elif lower == "loop_":
            self.end_loop()
            self.header, self.loop_line = [], line
        elif lower.startswith("_"):
            if self.header is not None:
                if len(self.header) == _MAX_COLUMNS:
                    raise _refuse(line, "a loop has too many tags")
                self.header.append(lower)
            else:
                self.end_loop()
                self.tag = (line, lower)
        else:
            raise _refuse(
                line, "save_, stop_ and global_ are not part of an mmCIF model"
            )

    def pair(self, line: int, tag: str, token: str) -> None:
        category, dot, name = tag.partition(".")
        if category not in _WANTED or not dot:
            return
        if category in self.seen:
            raise _refuse(line, "a category is given twice")
        items = self.pairs.setdefault(category, {})
        if name in items:
            raise _refuse(line, "a tag is given twice")
        if len(items) == _MAX_COLUMNS:
            raise _refuse(line, "a category has too many tags")
        items[name] = (line, token)

    def read(self, text: str) -> None:
        for line, tokens, special in _cif_lines(text):
            if not special and self.width and self.header is None:
                self.values(line, tokens)
            else:
                for token in tokens:
                    self.word(line, token)
        self.end_block()


def _read_cif(text: str) -> _Collected:
    reader = _CifReader()
    reader.read(text)
    with_atoms = [block for block in reader.blocks if _ATOMS in block]
    if not with_atoms:
        raise ModelFileError(
            "The file has no _atom_site table, so it is not a 3D model of a molecule. "
            "A CIF file of a small molecule is not read."
        )
    if len(with_atoms) > 1:
        raise ModelFileError("The file has two sets of atoms, in two data blocks.")
    tables = with_atoms[0]
    (atoms,) = reader.atom_rows
    found = _Collected(atoms.atoms, {}, {}, False, max(len(atoms.models), 1), [])

    for row in tables.get(_MODIFIED, []):
        key = (
            row.get("auth_asym_id", "label_asym_id"),
            row.integer("residue number", "auth_seq_id", "label_seq_id"),
            row.get("pdb_ins_code"),
            row.get("auth_comp_id", "label_comp_id"),
        )
        _declare(found, row.line, key, row.get("parent_comp_id"))

    for row in tables.get(_UNOBSERVED, []):
        found.missing_listed = True
        model = row.get("pdb_model_num")
        # A residue of zero occupancy has coordinates, and is not missing.
        if (
            (atoms.first is not None and model and model != atoms.first)
            or row.get("polymer_flag") == "N"
            or row.get("occupancy_flag") == "0"
        ):
            continue
        _cif_missing(
            found,
            row,
            row.get("auth_asym_id"),
            row.integer("residue number", "auth_seq_id", "label_seq_id"),
            "label_",
        )

    if _SCHEME in tables:
        found.missing_listed = True
        _missing_from_scheme(found, tables[_SCHEME])
    return found


def _cif_missing(
    found: _Collected, row: _Row, chain: str, number: int, label: str
) -> None:
    name = row.get("auth_comp_id", "label_comp_id", "mon_id")
    insertion = row.get("pdb_ins_code")
    _chain_id(row.line, chain)
    _name(row.line, name, "residue")
    _insertion(row.line, insertion)
    place = (f"{label}seq_id", "seq_id")
    _miss(
        found,
        _Missing(
            row.line,
            chain,
            number,
            insertion,
            name,
            row.get(f"{label}asym_id", "asym_id"),
            row.integer("sequence number", *place) if row.get(*place) else None,
        ),
    )


def _missing_from_scheme(found: _Collected, rows: list[_Row]) -> None:
    """``_pdbx_poly_seq_scheme`` lists the whole polymer, so its rows that have no atoms
    are the missing residues."""
    present: set[_Key] = set()
    numbered: dict[tuple[str, int], _Key] = {}
    for raw in found.atoms:
        key = (raw[1], raw[2], raw[3])
        present.add(key)
        if raw[9] is not None:
            numbered[raw[8], raw[9]] = key
    seen: set[tuple[str, str]] = set()
    for row in rows:
        label, sequence = row.get("asym_id"), row.get("seq_id")
        if (label, sequence) in seen:  # two names for one place in the sequence
            continue
        seen.add((label, sequence))
        if not row.get("pdb_seq_num"):
            continue
        key = (
            row.get("pdb_strand_id"),
            row.integer("residue number", "pdb_seq_num"),
            row.get("pdb_ins_code"),
        )
        at = numbered.get((label, row.integer("sequence number", "seq_id")))
        if at is not None and at != key:
            raise _refuse(
                row.line,
                f"the sequence table and the atoms give one residue two numbers, "
                f"{quoted(str(key[1]))} and {quoted(str(at[1]))}",
            )
        if key not in present:
            _cif_missing(found, row, key[0], key[1], "")


# -- Residues and chains ---------------------------------------------------------------


def _kind(
    name: str, declared: str | None, atoms: set[str], outside: bool
) -> tuple[str, str, bool]:
    """Kind, letter and whether modified. ``declared`` is the parent that the file gives
    for a modified residue, empty where it gives none."""
    if name in _WATER:
        return "water", "", False
    if declared is not None:
        if declared in _STANDARD_NT:
            return *_STANDARD_NT[declared], True
        if declared in _AMINO:
            return "protein", _AMINO[declared], True
    elif outside:
        return "other", "", False
    if name in _STANDARD_NT:
        return *_STANDARD_NT[name], declared is not None
    if name in _AMINO:
        return "protein", _AMINO[name], declared is not None
    if declared is None:
        if name in _MODIFIED_NT:
            return "rna", _MODIFIED_NT[name], True
        if name == "MSE":  # selenomethionine
            return "protein", "M", True
    sugar = {a.replace("*", "'") for a in atoms}
    has_sugar = {"C1'", "C3'", "C4'"} <= sugar
    # A missing residue has no atoms to show a sugar, and is part of the polymer.
    if declared is None and (has_sugar or not atoms):
        if name in _AMBER:
            return "rna", _AMBER[name], False
        if name in _OTHER_NAMES:
            base = _OTHER_NAMES[name]
            ribose = base != "T" and (not atoms or "O2'" in sugar)
            return "rna" if ribose else "dna", base, False
    if has_sugar:
        return "rna" if "O2'" in sugar else "dna", "N", True
    if {"N", "CA", "C"} <= atoms:
        return "protein", "X", True
    return "other", "", declared is not None


def _one_location(rows: list[_Raw]) -> tuple[list[_Raw], bool]:
    """The rows of the residue at one location, and whether others were dropped."""
    marked = {row[4:6] for row in rows if row[6]}
    if not marked:
        return rows, False
    # An atom without a mark is a location too where a marked one has the same atom.
    twins = marked & {row[4:6] for row in rows if not row[6]}
    occupancies: dict[str, list[float]] = {}
    for row in rows:
        if row[6] or row[4:6] in twins:
            occupancies.setdefault(row[6], []).append(row[10].occupancy or 0.0)

    def mean(location: str) -> float:
        return sum(occupancies[location]) / len(occupancies[location])

    chosen = max(occupancies, key=mean)
    if chosen:
        kept = [row for row in rows if not row[6] or row[6] == chosen]
    else:
        # What has a place at a marked location only is taken from the best of these.
        names = {row[4] for row in rows if not row[6]}
        alone = {key for key in marked - twins if key[0] in names}
        marks = dict.fromkeys(row[6] for row in rows if row[6] and row[4:6] in alone)
        best = max(marks, key=mean, default="")
        kept = [r for r in rows if not r[6] or (r[6] == best and r[4:6] in alone)]
    return kept, len(kept) < len(rows)


def _residue(found: _Collected, rows: list[_Raw]) -> Residue:
    """One residue from its atom rows: one name, and one location for all its atoms."""
    line, chain, number, insertion = rows[0][:4]
    mixed = _refuse(
        line,
        f"{_residue_name(chain, number, insertion)} has two names that are not marked "
        "as alternative locations",
    )
    if len({row[4] for row in rows if not row[6]}) > 1:
        raise mixed
    locations: set[tuple[str, str]] = set()
    for row in rows:
        if (row[5], row[6]) in locations:
            raise _refuse(
                row[0],
                f"{_residue_name(chain, number, insertion)} has the atom "
                f"{quoted(row[5])} twice",
            )
        locations.add((row[5], row[6]))
    rows, alternatives = _one_location(rows)
    name = next((row[4] for row in rows if row[6]), rows[0][4])
    if any(row[4] != name for row in rows):
        raise mixed
    kept = {row[5]: row for row in rows}
    if len(kept) != len(rows):  # an atom with a location and without one
        kept = {row[5]: row for row in sorted(rows, key=lambda r: bool(r[6]))}
        alternatives = True
    declared = found.declared.get((chain, number, insertion, name))
    kind, letter, modified = _kind(
        name,
        None if declared is None else declared[0],
        set(kept),
        all(r[7] for r in rows),
    )
    return Residue(
        number,
        insertion,
        name,
        kind,
        letter,
        modified,
        tuple(r[10] for r in kept.values()),
        alternatives,
        kind != "water" and (declared is not None or not all(r[7] for r in rows)),
    )


_POLYMER: Final = frozenset({"rna", "dna", "protein"})


def _missing_residue(found: _Collected, item: _Missing, kinds: set[str]) -> Residue:
    declared = found.declared.get((item.chain, item.number, item.insertion, item.name))
    kind, letter, modified = _kind(
        item.name, None if declared is None else declared[0], set(), False
    )
    # A missing residue is part of the polymer. Where the name says nothing, the chain
    # says what polymer it is; the letter stays unknown.
    if kind == "other":
        if kinds & {"rna", "dna"} and "protein" not in kinds:
            kind, letter, modified = "rna" if "rna" in kinds else "dna", "N", True
        elif kinds == {"protein"}:
            kind, letter, modified = "protein", "X", True
    return Residue(item.number, item.insertion, item.name, kind, letter, modified, ())


def _place(
    present: list[tuple[Residue, str, int | None]],
    missing: list[tuple[_Missing, Residue]],
) -> tuple[list[Residue], list[Residue]]:
    """The residues of a chain with the missing ones among them, and those without a
    place. ``present`` gives each residue with its label chain and label number."""
    # Where the file numbers the sequence itself, that number says where a residue is.
    by_label: dict[str, tuple[list[int], list[int]]] = {}
    for index, (_, label, at) in enumerate(present):
        if at is not None:
            numbers, indexes = by_label.setdefault(label, ([], []))
            numbers.append(at)
            indexes.append(index)
    usable = {
        label: (numbers, indexes)
        for label, (numbers, indexes) in by_label.items()
        if all(a < b for a, b in pairwise(numbers))
    }
    # Otherwise the author number does, where the numbers of the polymer only go up.
    polymer = [i for i, (r, _, _) in enumerate(present) if r.polymer]
    keys = [(present[i][0].number, present[i][0].insertion) for i in polymer]
    rising = all(a < b for a, b in pairwise(keys))

    before: dict[int, list[tuple[tuple[int, int, str], Residue]]] = {}
    unplaced: list[Residue] = []
    for item, residue in missing:
        key = (residue.number, residue.insertion)
        at = item.label_number
        if at is not None and item.label_chain in usable:
            numbers, indexes = usable[item.label_chain]
            slot = bisect.bisect_left(numbers, at)
            where = indexes[slot] if slot < len(indexes) else indexes[-1] + 1
        elif not polymer:
            where = len(present)
        elif rising:
            slot = bisect.bisect_left(keys, key)
            where = polymer[slot] if slot < len(polymer) else polymer[-1] + 1
        else:
            unplaced.append(residue)
            continue
        order = (at if at is not None else 0, *key)
        before.setdefault(where, []).append((order, residue))
    merged: list[Residue] = []
    for index in range(len(present) + 1):
        merged += (r for _, r in sorted(before.get(index, []), key=lambda p: p[0]))
        if index < len(present):
            merged.append(present[index][0])
    return merged, unplaced


def _assemble(found: _Collected) -> Model:
    if not found.atoms:
        raise ModelFileError("The file has no atoms.")
    chains: dict[str, dict[tuple[int, str], list[_Raw]]] = {}
    count = 0
    for raw in found.atoms:
        residues = chains.get(raw[1])
        if residues is None:
            if len(chains) == MAX_CHAINS:
                raise ModelFileError(f"The file has more than {MAX_CHAINS:,} chains.")
            residues = chains[raw[1]] = {}
        rows = residues.get((raw[2], raw[3]))
        if rows is None:
            count += 1
            if count > MAX_RESIDUES:
                raise _too_many_residues()
            residues[raw[2], raw[3]] = [raw]
        else:
            rows.append(raw)

    missing: dict[str, list[_Missing]] = {}
    for (chain, number, insertion), item in found.missing.items():
        if (number, insertion) in chains.get(chain, {}):
            if item.remark:
                what = "REMARK 465 lists a residue as missing that has atoms"
                _warn(found, item.line, what)
                continue
            raise _refuse(
                item.line,
                f"{_residue_name(chain, number, insertion)} is listed as missing "
                "and also has atoms",
            )
        if chain not in chains and len(chains) + len(missing) >= MAX_CHAINS:
            raise ModelFileError(f"The file has more than {MAX_CHAINS:,} chains.")
        count += 1
        if count > MAX_RESIDUES:
            raise _too_many_residues()
        missing.setdefault(chain, []).append(item)

    result: list[Chain] = []
    for chain_id in dict.fromkeys([*chains, *missing]):
        present = [
            (_residue(found, rows), rows[0][8], rows[0][9])
            for rows in chains.get(chain_id, {}).values()
        ]
        kinds = {r.kind for r, *_ in present if r.kind in _POLYMER}
        gone = [
            (item, _missing_residue(found, item, kinds))
            for item in missing.get(chain_id, [])
        ]
        placed, unplaced = _place(present, gone)
        result.append(Chain(chain_id, tuple(placed), tuple(unplaced)))
    return Model(
        found.models, tuple(result), found.missing_listed, tuple(found.warnings)
    )


def _too_many_residues() -> ModelFileError:
    return ModelFileError(f"The file has more than {MAX_RESIDUES:,} residues.")


def read(data: bytes, suffix: str) -> Model:
    """The first model of a ``.pdb``, ``.ent``, ``.cif`` or ``.mmcif`` file."""
    readers = {
        ".pdb": _read_pdb,
        ".ent": _read_pdb,
        ".cif": _read_cif,
        ".mmcif": _read_cif,
    }
    reader = readers.get(suffix.lower())
    if reader is None:
        raise ModelFileError("A 3D structure file ends in .pdb, .ent, .cif or .mmcif.")
    if len(data) > MAX_BYTES:
        raise ModelFileError(
            f"The file is larger than {MAX_BYTES // (1024 * 1024)} MiB, "
            "the most that is read as a 3D structure."
        )
    data = data.removeprefix(codecs.BOM_UTF8)
    data = data.replace(b"\r\n", b"\n").replace(b"\r", b"\n")
    if data.count(b"\n") > MAX_LINES:
        raise ModelFileError(f"The file has more than {MAX_LINES:,} lines.")
    try:
        errors = "surrogateescape" if reader is _read_pdb else "strict"
        text = data.decode("utf-8", errors)
    except UnicodeDecodeError as error:
        line = data.count(b"\n", 0, error.start) + 1
        raise ModelFileError(f"Line {line} of the file is not UTF-8 text.") from None
    _check_line_lengths(text)
    return _assemble(reader(text))


def _check_line_lengths(text: str) -> None:
    # A line that is too long covers a whole stretch of this length with no line end.
    half = MAX_LINE_LENGTH // 2
    for start in range(0, len(text), half):
        if text.find("\n", start, start + half) >= 0:
            continue
        begin = text.rfind("\n", 0, start) + 1
        end = text.find("\n", start)
        if (len(text) if end < 0 else end) - begin > MAX_LINE_LENGTH:
            line = text.count("\n", 0, begin) + 1
            raise _refuse(
                line, f"the line has more than {MAX_LINE_LENGTH:,} characters"
            )
