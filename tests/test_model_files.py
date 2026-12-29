"""3D structure files and the map to an RNA record: both formats, each refusal, random
structures and hostile input. Every structure and sequence here is invented."""

import random
import time
from collections.abc import Sequence
from dataclasses import dataclass, field

import pytest

from isd_studio.workspace import modelfiles
from isd_studio.workspace.modelfiles import Chain, Model, ModelFileError, read

SUGAR = ("P", "O5'", "C5'", "C4'", "C3'", "O3'", "C2'", "O2'", "C1'")


@dataclass
class R:
    """A residue to write. ``polymer`` residues come before the TER of their chain."""

    chain: str
    number: int
    name: str
    insertion: str = ""
    atoms: tuple[str, ...] = ("P", "C1'")
    polymer: bool = True
    hetero: bool = False
    altlocs: dict[str, list[tuple[str, float]]] = field(default_factory=dict)


@dataclass
class Gone:
    chain: str
    number: int
    name: str
    insertion: str = ""


@dataclass
class Mod:
    chain: str
    number: int
    name: str
    parent: str
    insertion: str = ""


def coordinates(serial: int) -> tuple[float, float, float]:
    s = serial % 700  # so that each number fits its columns
    return s * 1.25, -s * 0.5, 100.0 - s


def rows_of(residues: list[R]) -> list[tuple[R, str, str, float, int]]:
    """(residue, atom, altloc, occupancy, serial) for each atom."""
    rows = []
    serial = 0
    for residue in residues:
        for atom in residue.atoms:
            for altloc, occupancy in residue.altlocs.get(atom, [("", 1.0)]):
                serial += 1
                rows.append((residue, atom, altloc, occupancy, serial))
    return rows


def pdb_line(residue: R, atom: str, altloc: str, occupancy: float, serial: int) -> str:
    record = "HETATM" if residue.hetero or not residue.polymer else "ATOM"
    name = atom if len(atom) == 4 else f" {atom}"
    x, y, z = coordinates(serial)
    return (
        f"{record:<6}{serial:>5} {name:<4}{altloc:1}{residue.name:>3} "
        f"{residue.chain:1}{residue.number:>4}{residue.insertion:1}   "
        f"{x:8.3f}{y:8.3f}{z:8.3f}{occupancy:6.2f}{serial % 90:6.2f}"
        f"          {atom[0]:>2}"
    )


def pdb(
    residues: list[R],
    missing: list[Gone] | None = None,
    mods: list[Mod] | None = None,
    models: int = 1,
) -> bytes:
    lines = ["HEADER    INVENTED"]
    for mod in mods or []:
        lines.append(
            f"MODRES 0XXX {mod.name:>3} {mod.chain:1} {mod.number:>4}"
            f"{mod.insertion:1} {mod.parent:>3}  MADE UP"
        )
    if missing is not None:
        lines += [
            "REMARK 465",
            "REMARK 465 MISSING RESIDUES",
            "REMARK 465 THE FOLLOWING RESIDUES WERE NOT LOCATED IN THE",
            "REMARK 465 EXPERIMENT. (M=MODEL NUMBER; RES=RESIDUE NAME; C=CHAIN",
            "REMARK 465 IDENTIFIER; SSSEQ=SEQUENCE NUMBER; I=INSERTION CODE.)",
            "REMARK 465",
            "REMARK 465   M RES C SSSEQI",
        ]
        for gone in missing:
            lines.append(
                f"REMARK 465     {gone.name:>3} {gone.chain:1} "
                f"{gone.number:>5}{gone.insertion}"
            )
    rows = rows_of(residues)
    polymer = [row for row in rows if row[0].polymer]
    rest = [row for row in rows if not row[0].polymer]
    for model in range(1, models + 1):
        if models > 1:
            lines.append(f"MODEL     {model:>4}")
        for index, row in enumerate(polymer):
            lines.append(pdb_line(*row))
            following = polymer[index + 1 : index + 2]
            if not following or following[0][0].chain != row[0].chain:
                lines.append(f"TER   {row[4] + 1:>5}      {'':3} {row[0].chain:1}")
        lines += [pdb_line(*row) for row in rest]
        if models > 1:
            lines.append("ENDMDL")
    lines.append("END")
    return ("\n".join(lines) + "\n").encode()


def quote(value: str) -> str:
    if not value:
        return "."
    return f'"{value}"' if "'" in value or " " in value else value


COLUMNS = [
    "group_PDB",
    "id",
    "type_symbol",
    "label_atom_id",
    "label_alt_id",
    "label_comp_id",
    "label_asym_id",
    "label_seq_id",
    "pdbx_PDB_ins_code",
    "Cartn_x",
    "Cartn_y",
    "Cartn_z",
    "occupancy",
    "B_iso_or_equiv",
    "auth_seq_id",
    "auth_comp_id",
    "auth_asym_id",
    "pdbx_PDB_model_num",
]


def cif(
    residues: list[R],
    missing: list[Gone] | None = None,
    mods: list[Mod] | None = None,
    models: int = 1,
    order: list[str] | None = None,
    scheme: bool = False,
) -> bytes:
    """The same structure as :func:`pdb` writes, as mmCIF: a label chain of its own for
    the polymer and for the rest of each chain, and atoms in the order of the PDB file."""
    missing_or_none = missing
    missing = missing or []
    # The sequence numbers of each polymer, missing residues among the others.
    sequences: dict[str, list[tuple[int, str, str]]] = {}
    for residue in residues:
        if residue.polymer:
            sequences.setdefault(residue.chain, []).append(
                (residue.number, residue.insertion, residue.name)
            )
    for gone in missing:
        entry = (gone.number, gone.insertion, gone.name)
        sequences.setdefault(gone.chain, []).append(entry)
    for entries in sequences.values():
        entries.sort()
    label_seq = {
        (chain, number, insertion): n
        for chain, entries in sequences.items()
        for n, (number, insertion, _) in enumerate(entries, 1)
    }
    out = ["data_invented", "#"]
    if mods:
        out += ["loop_"] + [
            f"_pdbx_struct_mod_residue.{name}"
            for name in [
                "id",
                "auth_asym_id",
                "auth_seq_id",
                "auth_comp_id",
                "PDB_ins_code",
                "parent_comp_id",
            ]
        ]
        for n, m in enumerate(mods, 1):
            out.append(
                f"{n} {quote(m.chain)} {m.number} {m.name} {m.insertion or '?'} "
                f"{m.parent or '?'}"
            )
    if missing_or_none is not None and not scheme:
        out += ["loop_"] + [
            f"_pdbx_unobs_or_zero_occ_residues.{name}"
            for name in [
                "id",
                "PDB_model_num",
                "polymer_flag",
                "occupancy_flag",
                "auth_asym_id",
                "auth_comp_id",
                "auth_seq_id",
                "PDB_ins_code",
                "label_asym_id",
                "label_seq_id",
            ]
        ]
        for n, g in enumerate(missing, 1):
            out.append(
                f"{n} 1 Y 1 {quote(g.chain)} {g.name} {g.number} {g.insertion or '?'} "
                f"P{g.chain} {label_seq[g.chain, g.number, g.insertion]}"
            )
        # A residue of zero occupancy has atoms, so it is not missing.
        out.append("99 1 Y 0 A G 9999 ? PA 9999")
    if scheme:
        out += ["loop_"] + [
            f"_pdbx_poly_seq_scheme.{name}"
            for name in [
                "asym_id",
                "seq_id",
                "mon_id",
                "pdb_seq_num",
                "pdb_strand_id",
                "pdb_ins_code",
            ]
        ]
        for chain, entries in sequences.items():
            for n, (number, insertion, name) in enumerate(entries, 1):
                out.append(
                    f"P{chain} {n} {name} {number} {quote(chain)} {insertion or '.'}"
                )
    columns = order or list(COLUMNS)
    out += ["loop_"] + [f"_atom_site.{name}" for name in columns]
    rows = rows_of(residues)
    ordered = [r for r in rows if r[0].polymer] + [r for r in rows if not r[0].polymer]
    for model in range(1, models + 1):
        for residue, atom, altloc, occupancy, serial in ordered:
            x, y, z = coordinates(serial)
            seq = label_seq.get((residue.chain, residue.number, residue.insertion))
            values = {
                "group_PDB": "HETATM"
                if residue.hetero or not residue.polymer
                else "ATOM",
                "id": str(serial),
                "type_symbol": atom[0],
                "label_atom_id": quote(atom),
                "label_alt_id": altloc or ".",
                "label_comp_id": residue.name,
                "label_asym_id": ("P" if residue.polymer else "L") + residue.chain,
                "label_seq_id": str(seq) if residue.polymer else ".",
                "pdbx_PDB_ins_code": residue.insertion or "?",
                "Cartn_x": f"{x:.3f}",
                "Cartn_y": f"{y:.3f}",
                "Cartn_z": f"{z:.3f}",
                "occupancy": f"{occupancy:.2f}",
                "B_iso_or_equiv": f"{serial % 90:.2f}",
                "auth_seq_id": str(residue.number),
                "auth_comp_id": residue.name,
                "auth_asym_id": quote(residue.chain),
                "pdbx_PDB_model_num": str(model),
            }
            out.append(" ".join(values[name] for name in columns))
    out.append("#")
    return ("\n".join(out) + "\n").encode()


def both(
    residues: list[R],
    missing: list[Gone] | None = None,
    mods: list[Mod] | None = None,
    models: int = 1,
) -> Model:
    """Read the structure in both formats, which must agree."""
    first = read(pdb(residues, missing, mods, models), ".pdb")
    second = read(cif(residues, missing, mods, models), ".cif")
    assert first == second
    return first


def rna(chain: str, sequence: str, start: int = 1) -> list[R]:
    return [R(chain, n, base, atoms=SUGAR) for n, base in enumerate(sequence, start)]


def ids(chain: Chain) -> list[str]:
    return [r.id for r in chain.residues]


def chain_of(model: Model, chain_id: str = "A") -> Chain:
    chain = model.chain(chain_id)
    assert chain is not None
    return chain


# -- Reading ----------------------------------------------------------------------------


def complex_structure() -> list[R]:
    return [
        *rna("A", "GCA"),
        R("A", 4, "PSU", atoms=SUGAR, hetero=True),
        R("B", 1, "MET", atoms=("N", "CA", "C", "O")),
        R("B", 2, "LYS", atoms=("N", "CA", "C", "O")),
        R("A", 101, "MG", atoms=("MG",), polymer=False),
        R("A", 201, "HOH", atoms=("O",), polymer=False),
        R("B", 201, "ATP", atoms=SUGAR, polymer=False),
    ]


def test_a_complex_reads_the_same_in_both_formats() -> None:
    model = both(complex_structure())
    assert model.models == 1
    assert [c.id for c in model.chains] == ["A", "B"]
    a, b = model.chains
    assert [(r.name, r.kind, r.letter, r.modified) for r in a.residues] == [
        ("G", "rna", "G", False),
        ("C", "rna", "C", False),
        ("A", "rna", "A", False),
        ("PSU", "rna", "U", True),
        ("MG", "other", "", False),
        ("HOH", "water", "", False),
    ]
    assert [(r.name, r.kind, r.letter) for r in b.residues] == [
        ("MET", "protein", "M"),
        ("LYS", "protein", "K"),
        ("ATP", "other", ""),  # a ligand with a sugar is not part of the chain
    ]
    atom = a.residues[0].atoms[1]
    assert (atom.name, atom.element, atom.x, atom.y, atom.z) == (
        "O5'",
        "O",
        2.5,
        -1.0,
        98.0,
    )
    assert (atom.occupancy, atom.b_factor) == (1.0, 2.0)
    assert not model.missing_listed


def test_insertion_codes_negative_numbers_and_a_blank_chain() -> None:
    residues = [
        R("", -2, "G"),
        R("", -1, "C"),
        R("", 0, "A"),
        R("", 1, "U"),
        R("", 1, "G", insertion="A"),
        R("", 1, "C", insertion="B"),
    ]
    chain = chain_of(both(residues), "")
    assert ids(chain) == ["-2", "-1", "0", "1", "1A", "1B"]
    assert chain.residues[4].number == 1 and chain.residues[4].insertion == "A"


def test_the_order_is_that_of_the_file_and_not_of_the_numbers() -> None:
    chain = chain_of(both([R("A", 7, "G"), R("A", 3, "C"), R("A", 5, "A")]))
    assert ids(chain) == ["7", "3", "5"]


def test_alternative_locations_of_the_higher_mean_occupancy_are_kept() -> None:
    residue = R(
        "A",
        1,
        "G",
        atoms=("P", "C1'", "O2'"),
        altlocs={
            "P": [("A", 0.3), ("B", 0.7)],
            "C1'": [("A", 0.5), ("B", 0.5)],
        },
    )
    kept = chain_of(both([residue])).residues[0]
    assert kept.alternatives
    # Serials 1 to 5: P at A and B, C1' at A and B, O2'.
    assert [(a.name, a.x) for a in kept.atoms] == [
        ("P", 2.5),
        ("C1'", 5.0),
        ("O2'", 6.25),
    ]
    assert not chain_of(both([R("A", 1, "G")])).residues[0].alternatives


@pytest.mark.parametrize("marks", ["AB", "BA", ("", "A"), ("A", "")])
def test_of_equal_locations_the_first_is_kept(marks: Sequence[str]) -> None:
    residue = R("A", 1, "G", atoms=("P",), altlocs={"P": [(a, 0.5) for a in marks]})
    (kept,) = chain_of(both([residue])).residues
    assert [a.x for a in kept.atoms] == [1.25]


def test_two_names_for_one_place_keep_the_more_occupied() -> None:
    residues = [
        R("A", 1, "C", atoms=("C1'",), altlocs={"C1'": [("A", 0.4)]}),
        R(
            "A",
            1,
            "U",
            atoms=("C1'", "C2'"),
            altlocs={"C1'": [("B", 0.6)], "C2'": [("B", 0.6)]},
        ),
    ]
    model = read(pdb(residues), ".pdb")
    (residue,) = chain_of(model).residues
    assert (residue.name, len(residue.atoms), residue.alternatives) == ("U", 2, True)


def test_only_the_first_of_several_models_is_kept() -> None:
    model = both(rna("A", "GC"), models=3)
    assert model.models == 3
    assert len(chain_of(model).residues[0].atoms) == len(SUGAR)
    assert sum(len(r.atoms) for r in chain_of(model).residues) == 2 * len(SUGAR)


def test_the_first_model_is_the_first_in_the_file() -> None:
    data = cif(rna("A", "G"), models=2).decode()
    lines = data.splitlines()
    swapped = [
        line[:-1] + {"1": "7", "2": "3"}[line[-1]] if line.startswith("ATOM") else line
        for line in lines
    ]
    model = read("\n".join(swapped).encode(), ".cif")
    assert (model.models, len(chain_of(model).residues[0].atoms)) == (2, len(SUGAR))


@pytest.mark.parametrize(
    ("name", "parent", "atoms", "expected"),
    [
        ("5MC", "C", SUGAR, ("rna", "C", True)),
        ("XYZ", "G", SUGAR, ("rna", "G", True)),
        ("XYZ", "DT", SUGAR, ("dna", "T", True)),
        ("XYZ", "", SUGAR, ("rna", "N", True)),
        ("XYZ", None, SUGAR, ("rna", "N", True)),
        ("XYZ", None, ("P", "C4'", "C3'", "C1'"), ("dna", "N", True)),
        ("XYZ", None, ("P", "C4*", "C3*", "O2*", "C1*"), ("rna", "N", True)),
        ("PSU", None, SUGAR, ("rna", "U", True)),
        ("PSU", "C", SUGAR, ("rna", "C", True)),  # the file is believed
        ("XYZ", "SER", ("N", "CA", "C"), ("protein", "S", True)),
        ("XYZ", None, ("N", "CA", "C"), ("protein", "X", True)),
        ("MSE", None, ("N", "CA", "C"), ("protein", "M", True)),
        ("XYZ", None, ("C1", "O1"), ("other", "", False)),
        ("XYZ", "A,G", ("C1",), ("other", "", True)),
        ("DT", None, ("C1'",), ("dna", "T", False)),
    ],
)
def test_the_kind_and_parent_of_a_residue(
    name: str,
    parent: str | None,
    atoms: tuple[str, ...],
    expected: tuple[str, str, bool],
) -> None:
    mods = None if parent is None else [Mod("A", 1, name, parent)]
    residue = R("A", 1, name, atoms=atoms, hetero=True)
    (found,) = chain_of(both([residue], mods=mods)).residues
    assert (found.kind, found.letter, found.modified) == expected


def test_a_declaration_is_of_one_residue_with_one_name() -> None:
    residues = [R("A", 1, "XYZ", atoms=SUGAR), R("A", 2, "XYZ", atoms=SUGAR)]
    model = both(residues, mods=[Mod("A", 2, "XYZ", "G"), Mod("A", 1, "QQQ", "C")])
    assert [r.letter for r in chain_of(model).residues] == ["N", "G"]


def test_a_declared_residue_after_ter_is_part_of_the_chain() -> None:
    residues = [R("A", 1, "G"), R("A", 2, "PSU", atoms=SUGAR, polymer=False)]
    model = both(residues, mods=[Mod("A", 2, "PSU", "U")])
    assert chain_of(model).residues[1].letter == "U"
    assert chain_of(both(residues)).residues[1].kind == "other"


def test_missing_residues_stand_where_they_belong() -> None:
    residues = [R("A", n, "G") for n in (3, 4, 8)] + [R("B", 1, "C")]
    missing = [
        Gone("A", 1, "A"),
        Gone("A", 2, "C"),
        Gone("A", 4, "U", "A"),
        Gone("A", 6, "PSU"),
        Gone("A", 9, "XYZ"),
        Gone("C", 1, "G"),
    ]
    model = both(residues, missing)
    assert model.missing_listed
    a = chain_of(model)
    assert ids(a) == ["1", "2", "3", "4", "4A", "6", "8", "9"]
    assert [r.missing for r in a.residues] == [
        True,
        True,
        False,
        False,
        True,
        True,
        False,
        True,
    ]
    assert [r.letter for r in a.residues] == list("ACGGUUGN")
    assert a.residues[5].modified and a.residues[7].kind == "rna"
    assert [c.id for c in model.chains] == ["A", "B", "C"]
    assert chain_of(model, "C").residues[0].missing
    assert both(residues, []).missing_listed


def test_the_sequence_scheme_gives_missing_residues_too() -> None:
    residues = [R("A", 2, "G"), R("A", 4, "C")]
    missing = [Gone("A", 1, "A"), Gone("A", 3, "U")]
    assert read(cif(residues, missing, scheme=True), ".cif") == read(
        pdb(residues, missing), ".pdb"
    )


def test_two_names_for_one_place_in_the_sequence_are_one_residue() -> None:
    data = cif([R("A", 2, "G")], [Gone("A", 1, "A")], scheme=True)
    twice = data.replace(b"PA 1 A 1 A .\n", b"PA 1 A 1 A .\nPA 1 G 1 A .\n")
    assert twice != data
    assert ids(chain_of(read(twice, ".cif"))) == ["1", "2"]


def test_missing_residues_without_a_place_are_kept_apart() -> None:
    residues = [R("A", 10, "G"), R("A", 3, "C")]
    model = read(pdb(residues, [Gone("A", 4, "A")]), ".pdb")
    chain = chain_of(model)
    assert ids(chain) == ["10", "3"]
    assert [r.id for r in chain.unplaced] == ["4"]


def test_mmcif_places_missing_residues_by_its_sequence_numbers() -> None:
    # The author numbers go down, so only label_seq_id can say where the gap is.
    data = b"""data_x
loop_
_pdbx_unobs_or_zero_occ_residues.auth_asym_id
_pdbx_unobs_or_zero_occ_residues.auth_comp_id
_pdbx_unobs_or_zero_occ_residues.auth_seq_id
_pdbx_unobs_or_zero_occ_residues.label_asym_id
_pdbx_unobs_or_zero_occ_residues.label_seq_id
A U 50 X 2
A G 7 X 4
loop_
_atom_site.label_atom_id
_atom_site.auth_comp_id
_atom_site.auth_asym_id
_atom_site.auth_seq_id
_atom_site.label_asym_id
_atom_site.label_seq_id
_atom_site.Cartn_x
_atom_site.Cartn_y
_atom_site.Cartn_z
P C A 90 X 1 1 2 3
P A A 10 X 3 1 2 3
"""
    chain = chain_of(read(data, ".cif"))
    assert ids(chain) == ["90", "50", "10", "7"]
    assert not chain.unplaced


def test_a_file_that_says_nothing_of_missing_residues_has_none() -> None:
    model = both([R("A", 1, "G"), R("A", 9, "C")])
    assert ids(chain_of(model)) == ["1", "9"]
    assert not model.missing_listed


def test_missing_residues_of_other_models_are_left_out() -> None:
    data = pdb(rna("A", "G"), []).decode()
    data = data.replace(
        "SSSEQI\n",
        "SSSEQI\nREMARK 465   2   C A     7\nREMARK 465   1   U A     8\n",
    )
    assert ids(chain_of(read(data.encode(), ".pdb"))) == ["1", "8"]


ONE_ATOM = """data_one
_atom_site.id 1
_atom_site.label_atom_id "C1'"
_atom_site.auth_comp_id G
_atom_site.auth_asym_id A
_atom_site.auth_seq_id 5
_atom_site.Cartn_x 1.5
_atom_site.Cartn_y -2
_atom_site.Cartn_z 3e1
"""


def test_one_atom_needs_no_loop() -> None:
    model = read(ONE_ATOM.encode(), ".mmcif")
    (residue,) = chain_of(model).residues
    assert residue.id == "5"
    (atom,) = residue.atoms
    assert (atom.name, atom.x, atom.y, atom.z) == ("C1'", 1.5, -2.0, 30.0)
    assert (atom.element, atom.occupancy, atom.b_factor) == ("", None, None)


def test_quoted_and_multi_line_values_comments_and_any_case() -> None:
    data = """# written by hand
DATA_x
_struct.title
;A title over
two lines with loop_ and _atom_site.id inside it
;
_entry.id 'it''s' # a comment
_entry.note "data_no 'quote' here"
_entry.more 'loop_'
LOOP_
_citation.id
_citation.text
1
;first
;
2 '_x' 3 . 4 ?
Loop_
_ATOM_SITE.Label_Atom_ID
_atom_site.auth_comp_id
_atom_site.auth_asym_id
_atom_site.auth_seq_id
_atom_site.label_alt_id
_atom_site.pdbx_PDB_ins_code
_atom_site.Cartn_x
_atom_site.Cartn_y
_atom_site.Cartn_z
'P' G '.' 1
. ? 1.0 2.0
;3.0
;
# a row may run over lines, and lines may hold two rows
"O5'" G "." 1 . ? 1 2 3 C4' G "." 1 . ? 1 2 3
loop_
_after.x
1
"""
    chain = chain_of(read(data.encode(), ".cif"), ".")
    (residue,) = chain.residues
    assert [a.name for a in residue.atoms] == ["P", "O5'", "C4'"]
    assert residue.atoms[0].z == 3.0


def test_columns_may_come_in_any_order() -> None:
    residues = complex_structure()
    order = list(COLUMNS)
    random.Random(3).shuffle(order)
    assert read(cif(residues, order=order), ".cif") == read(cif(residues), ".cif")


def test_label_names_stand_in_for_absent_author_columns() -> None:
    dropped = {"auth_asym_id", "auth_seq_id", "auth_comp_id"}
    order = [c for c in COLUMNS if c not in dropped]
    model = read(cif(rna("A", "GC"), order=order), ".cif")
    assert ids(chain_of(model, "PA")) == ["1", "2"]


@pytest.mark.parametrize("ending", [b"\r\n", b"\r"])
def test_line_ends_and_a_byte_order_mark(ending: bytes) -> None:
    for data, suffix in ((pdb(rna("A", "GC")), ".ENT"), (cif(rna("A", "GC")), ".CIF")):
        changed = b"\xef\xbb\xbf" + data.replace(b"\n", ending)
        assert read(changed, suffix) == read(data, suffix)


def test_overflowing_serial_numbers_do_not_matter() -> None:
    plain = pdb(rna("A", "GC"))
    for serial in (b"100000", b"A0000", b"*****"):
        changed = plain.replace(b"ATOM      1", b"ATOM " + serial.rjust(6)[-6:], 1)
        assert read(changed, ".pdb") == read(plain, ".pdb")


def test_a_short_atom_line_may_end_after_z() -> None:
    line = pdb_line(R("A", 1, "G"), "P", "", 1.0, 1)
    for length in (54, 60, 66, 80):
        model = read((line[:length] + "\n").encode(), ".pdb")
        assert chain_of(model).residues[0].atoms[0].z == 99.0


# -- Refusals ---------------------------------------------------------------------------

LINE = pdb_line(R("A", 1, "G"), "P", "", 1.0, 1)


def changed(start: int, text: str) -> str:
    return LINE[:start] + text + LINE[start + len(text) :]


PDB_REFUSALS: list[tuple[str, str]] = [
    ("", "The file has no atoms."),
    ("REMARK nothing\n", "The file has no atoms."),
    (changed(30, "    12,4"), 'Line 1: the x coordinate "12,4" is not a number.'),
    (changed(38, "     nan"), 'Line 1: the y coordinate "nan" is not a number.'),
    (changed(46, "     inf"), 'the z coordinate "inf" is not a number'),
    (changed(46, "   1e400"), 'the z coordinate "1e400" is not a finite number'),
    (changed(54, "  o.nn"), "the occupancy"),
    (changed(60, "   1_0"), "the B factor"),
    (changed(22, "  A0"), 'the residue number "A0" is not a whole number'),
    (changed(26, "1"), 'the insertion code "1" is not one letter'),
    (changed(17, "   "), "the residue name is missing"),
    (changed(12, "    "), "the atom name is missing"),
    (changed(20, "X"), "column 21 should be blank"),
    (changed(27, "9"), "the columns before x should be blank"),
    (changed(30, "    /a/b"), "the x coordinate a value is not a number."),
    (LINE[:53], "Line 1: the atom line is cut short before the end of z."),
    (LINE[:57], "cut short inside the occupancy"),
    (LINE[:64], "cut short inside the B factor"),
    (changed(76, "MG")[:77], "cut short inside the element"),
    (f"{LINE}\n{LINE}", 'Line 2: residue 1 of chain "A" has the atom "P" twice.'),
    (
        f"{LINE}\n{changed(17, '  C')}",
        'residue 1 of chain "A" has two names that are not marked',
    ),
    (
        f"{changed(16, ' ')}\n{changed(16, 'A')[:17]}  C{LINE[20:]}",
        "has two names that are not marked",
    ),
    (f"MODEL        1\n{LINE}\n", "The file is cut short: its last model never ends."),
    (f"MODEL        1\nMODEL        2\n{LINE}\n", "a model starts inside another"),
    (f"{LINE}\nMODEL        1\n{LINE}\nENDMDL\n", "after loose atoms"),
    (f"ENDMDL\n{LINE}\n", "a model ends that never started"),
    (f"MODRES 0XXX PSU A    x  U\n{LINE}", "is not a whole number"),
    (
        f"MODRES 0XXX PSU A    1    U\nMODRES 0XXX PSU A    1    C\n{LINE}",
        'Line 2: residue 1 of chain "A" is given a second parent',
    ),
]


@pytest.mark.parametrize(("text", "sentence"), PDB_REFUSALS)
def test_pdb_refusals(text: str, sentence: str) -> None:
    with pytest.raises(ModelFileError) as caught:
        read(text.encode(), ".pdb")
    assert sentence in str(caught.value)


def one_atom(old: str, new: str) -> str:
    assert old in ONE_ATOM
    return ONE_ATOM.replace(old, new)


LOOP = """data_x
loop_
_atom_site.label_atom_id
_atom_site.auth_comp_id
_atom_site.auth_asym_id
_atom_site.auth_seq_id
_atom_site.Cartn_x
_atom_site.Cartn_y
_atom_site.Cartn_z
P G A 1 0 0 0
"""

CIF_REFUSALS: list[tuple[str, str]] = [
    ("", "no _atom_site table"),
    ("data_x\n_cell.length_a 10\n", "small molecule"),
    ("data_x\nloop_\n_atom_site_label\n_atom_site_fract_x\nC1 0.5\n", "small molecule"),
    (LINE, "a value stands without a tag"),
    ("_entry.id x\n", 'does not start with a "data_" line'),
    (one_atom("1.5", "12,4"), 'Line 7: the x coordinate "12,4" is not a number.'),
    (one_atom("1.5", "?"), 'the x coordinate "" is not a number'),
    (one_atom("-2", "nan"), 'the y coordinate "nan" is not a number'),
    (one_atom("3e1", "1e400"), "is not a finite number"),
    (one_atom(" 5\n", " 5.0\n"), 'the residue number "5.0" is not a whole number'),
    (one_atom(" 5\n", " .\n"), "the residue number"),
    (one_atom(" G\n", " ?\n"), "the residue name is missing"),
    (one_atom(" A\n", " " + "A" * 65 + "\n"), "the chain ID is too long"),
    (one_atom('"C1\'"', "?"), "the atom name is missing"),
    (one_atom('"C1\'"', "'C1"), "a quoted value is never closed"),
    (one_atom(" G\n", "\n;G\n"), "a text block that starts with ; is never closed"),
    (one_atom(" G\n", "\n;G\n;x\n"), "text follows the ; that ends a block"),
    (one_atom("_atom_site.Cartn_z 3e1\n", ""), "no _atom_site.cartn_z column"),
    (one_atom("3e1", ""), "a tag has no value"),
    (one_atom(" G\n", "\n"), "a tag has no value"),
    (ONE_ATOM + "stray\n", "a value stands without a tag"),
    (ONE_ATOM + "_atom_site.id 2\n", "a tag is given twice"),
    (ONE_ATOM + "save_x\n", "save_, stop_ and global_"),
    (ONE_ATOM + "data_two\n" + LOOP[7:], "two sets of atoms"),
    (LOOP + "P G A\n", "do not fill its last row"),
    (LOOP.replace("P G A 1 0 0 0\n", ""), "the loop has no values"),
    (LOOP.replace("P G A 1 0 0 0\n", "loop_\n_a.b\n1\n"), "the loop has no values"),
    (LOOP + "loop_\n_atom_site.id\n1\n", "a category is given twice"),
    (LOOP + "_atom_site.id 1\n", "a category is given twice"),
    ("data_x\n_atom_site.id 1\n" + LOOP[7:], "a category is given twice"),
    ("data_x\nloop_\n1\n", "a loop has no tags"),
    (LOOP.replace("Cartn_z", "Cartn_y"), "a tag is twice in one loop"),
    (LOOP.replace("_atom_site.Cartn_z", "_other.z"), "one loop mixes two categories"),
    (
        LOOP.replace("_atom_site.label_atom_id", "_other.z"),
        "one loop mixes two categories",
    ),
    (
        "data_x\nloop_\n" + "".join(f"_a.b{n}\n" for n in range(201)),
        "a loop has too many tags",
    ),
    (
        "data_x\n" + "".join(f"_atom_site.b{n} 1\n" for n in range(201)),
        "a category has too many tags",
    ),
    (
        LOOP.replace(
            "_atom_site.Cartn_x", "_atom_site.group_PDB\n_atom_site.Cartn_x"
        ).replace("P G A 1 0 0 0", "P G A 1 ANISOU 0 0 0"),
        'the group "ANISOU" is not ATOM or HETATM',
    ),
    (
        LOOP
        + "loop_\n_pdbx_poly_seq_scheme.asym_id\n_pdbx_poly_seq_scheme.seq_id\n"
        + "_pdbx_poly_seq_scheme.pdb_seq_num\n_pdbx_poly_seq_scheme.pdb_strand_id\n"
        + "X x 1 A\n",
        "the sequence number",
    ),
]


@pytest.mark.parametrize(("text", "sentence"), CIF_REFUSALS)
def test_mmcif_refusals(text: str, sentence: str) -> None:
    with pytest.raises(ModelFileError) as caught:
        read(text.encode(), ".cif")
    assert sentence in str(caught.value)


def test_a_sequence_table_that_disagrees_with_the_atoms_is_refused() -> None:
    data = cif([R("A", 1, "G"), R("A", 2, "C")], scheme=True)
    wrong = data.replace(b"PA 2 C 2 A .", b"PA 2 C 9 A .")
    assert wrong != data
    with pytest.raises(ModelFileError, match="give one residue two numbers"):
        read(wrong, ".cif")


def test_suffix_and_encoding_are_refused() -> None:
    with pytest.raises(ModelFileError, match=r"ends in \.pdb"):
        read(b"", ".xyz")
    with pytest.raises(ModelFileError, match="Line 2 of the file is not UTF-8"):
        read(b"data_x\r\n# \xff\r\n", ".cif")


def test_a_sentence_holds_little_of_the_file() -> None:
    for value in ("x" * 5000, "\x07\x07", "C:\\secret\\name", "/home/someone"):
        with pytest.raises(ModelFileError) as caught:
            read(one_atom("1.5", value).encode(), ".cif")
        message = str(caught.value)
        assert len(message) < 100
        assert "secret" not in message and "home" not in message
        assert message.isprintable()


@pytest.mark.parametrize(
    ("limit", "value", "data", "suffix", "sentence"),
    [
        ("MAX_BYTES", 10, pdb(rna("A", "G")), ".pdb", "larger than"),
        ("MAX_LINES", 3, pdb(rna("A", "G")), ".pdb", "more than 3 lines"),
        ("MAX_LINE_LENGTH", 40, pdb(rna("A", "G")), ".pdb", "Line 2: the line has"),
        ("MAX_VALUES", 30, cif(rna("A", "G")), ".cif", "more than 30 values"),
        ("MAX_ATOMS", 8, pdb(rna("A", "G")), ".pdb", "more than 8 atoms"),
        ("MAX_ATOMS", 8, cif(rna("A", "G")), ".cif", "more than 8 atoms"),
        ("MAX_RESIDUES", 1, pdb(rna("A", "GC")), ".pdb", "more than 1 residues"),
        (
            "MAX_RESIDUES",
            2,
            pdb(rna("A", "GC"), [Gone("A", 3, "G")]),
            ".pdb",
            "more than 2 residues",
        ),
        (
            "MAX_RESIDUES",
            1,
            pdb(rna("A", "G"), [Gone("A", 3, "G"), Gone("A", 4, "G")]),
            ".pdb",
            "more than 1 missing residues",
        ),
        (
            "MAX_RESIDUES",
            1,
            pdb(rna("A", "G"), mods=[Mod("A", 1, "G", "G"), Mod("A", 2, "G", "G")]),
            ".pdb",
            "too many modified residues",
        ),
        (
            "MAX_RESIDUES",
            1,
            cif(rna("A", "G"), mods=[Mod("A", 1, "G", "G"), Mod("A", 2, "G", "G")]),
            ".cif",
            "too many rows",
        ),
        ("MAX_CHAINS", 1, pdb(rna("A", "G") + rna("B", "G")), ".pdb", "1 chains"),
        (
            "MAX_CHAINS",
            1,
            pdb(rna("A", "G"), [Gone("B", 3, "G")]),
            ".pdb",
            "1 chains",
        ),
        ("MAX_MODELS", 2, pdb(rna("A", "G"), models=3), ".pdb", "more than 2 models"),
        ("MAX_MODELS", 2, cif(rna("A", "G"), models=3), ".cif", "more than 2 models"),
    ],
)
def test_the_limits(
    monkeypatch: pytest.MonkeyPatch,
    limit: str,
    value: int,
    data: bytes,
    suffix: str,
    sentence: str,
) -> None:
    monkeypatch.setattr(modelfiles, limit, value)
    with pytest.raises(ModelFileError, match=sentence):
        read(data, suffix)


def test_a_line_longer_than_the_limit_is_found_wherever_it_starts() -> None:
    for before in (0, 1, 8191, 8192, 12345):
        data = b"#" * before + b"\n" + b"#" * (modelfiles.MAX_LINE_LENGTH + 1)
        with pytest.raises(ModelFileError, match="Line 2: the line has more"):
            read(data, ".pdb")
    with pytest.raises(ModelFileError, match="no atoms"):
        read(b"\n" + b"#" * modelfiles.MAX_LINE_LENGTH + b"\n", ".pdb")


def quick(data: bytes, suffix: str, seconds: float = 30.0) -> None:
    """In the time of this process alone: other work on the machine does not count. What the
    reader needs is a few seconds at most, and the square of these sizes would take hours."""
    started = time.process_time()
    try:
        read(data, suffix)
    except ModelFileError:
        pass
    assert time.process_time() - started < seconds


def test_hostile_input_is_refused_quickly() -> None:
    size = modelfiles.MAX_BYTES
    loop = b"data_x\nloop_\n_a.b\n"
    quick(b"\n" * size, ".pdb", 8)
    quick(b"TER\n" * (modelfiles.MAX_LINES - 1), ".pdb")
    quick(b"REMARK 465\n" * (modelfiles.MAX_LINES - 1), ".pdb")
    quick(b"data_x\n" + b"a " * (size // 2 - 4), ".cif", 8)
    quick(loop + (b"'a' " * 4000 + b"\n") * 2000, ".cif")
    quick(loop + (b"'a " * 4000 + b"\n") * 2000, ".cif", 8)
    quick(loop + b"# x\n" * (modelfiles.MAX_LINES - 4), ".cif")
    quick(b"data_x\n;" + b"x\n" * (modelfiles.MAX_LINES - 4), ".cif", 8)
    quick(loop + (b"_ " * 4000 + b"\n") * 2000, ".cif")
    quick(loop + (b"1_ " * 5000 + b"\n") * 2000, ".cif")
    quick(loop + (b"1 " * 8000 + b"\n") * 1900, ".cif")


# -- Random structures ------------------------------------------------------------------


def random_structure(chance: random.Random) -> tuple[list[R], list[Gone]]:
    residues: list[R] = []
    missing: list[Gone] = []
    for chain in chance.sample(["A", "B", "C", "", "x"], chance.randint(1, 3)):
        number = chance.randint(-20, 20)
        code = ""
        for index in range(chance.randint(1, 25)):
            insertion = ""
            if index and chance.random() < 0.15:
                insertion = chr(ord(code or "@") + 1)
            else:
                number += chance.choice([1, 1, 1, 4])
            code = insertion
            name = chance.choice(["A", "C", "G", "U", "DA", "DT", "PSU", "XYZ"])
            if index and chance.random() < 0.2:
                missing.append(Gone(chain, number, name, insertion))
                continue
            atoms = tuple(chance.sample(SUGAR, chance.randint(4, len(SUGAR))))
            altlocs = {
                atom: [("A", chance.choice([0.25, 0.5])), ("B", 0.5)]
                for atom in atoms
                if chance.random() < 0.05
            }
            residues.append(R(chain, number, name, insertion, atoms, altlocs=altlocs))
    return residues, missing


def test_random_structures_read_the_same_in_both_formats() -> None:
    chance = random.Random(2026)
    for _ in range(150):
        residues, missing = random_structure(chance)
        model = both(residues, missing)
        written = [(r.chain, f"{r.number}{r.insertion}", r.name) for r in residues]
        read_back = [
            (c.id, r.id, r.name)
            for c in model.chains
            for r in c.residues
            if not r.missing
        ]
        assert read_back == written
        for chain in model.chains:
            entries: list[R | Gone] = [*residues, *missing]
            expected = sorted(
                (r.number, r.insertion) for r in entries if r.chain == chain.id
            )
            assert [(r.number, r.insertion) for r in chain.residues] == expected


def test_a_damaged_file_is_refused_or_read() -> None:
    chance = random.Random(4)
    pieces = [b"", b" ", b"'", b'"', b";", b"#", b"_", b"\n", b"loop_", b"1e999", b"?"]
    for _ in range(1200):
        residues, missing = random_structure(chance)
        suffix = chance.choice([".pdb", ".cif"])
        writer = pdb if suffix == ".pdb" else cif
        data = writer(residues[:4], missing[:3])
        start = chance.randrange(len(data))
        stop = start + chance.choice([0, 1, 1, 5, 60])
        data = data[:start] + chance.choice(pieces) + data[stop:]
        if chance.random() < 0.2:
            data = data[: chance.randrange(len(data) + 1)]
        try:
            model = read(data, suffix)
        except ModelFileError as error:
            assert str(error).isprintable() and len(str(error)) < 200
        else:
            for chain in model.chains:
                for residue in chain.residues:
                    assert all(
                        abs(v) < float("inf")
                        for a in residue.atoms
                        for v in (a.x, a.y, a.z)
                    )


# -- What REMARK 465 may hold -----------------------------------------------------------

NMR = """REMARK 465
REMARK 465 MISSING RESIDUES
REMARK 465 THE FOLLOWING RESIDUES WERE NOT LOCATED IN THE
REMARK 465 EXPERIMENT. (RES=RESIDUE NAME; C=CHAIN IDENTIFIER;
REMARK 465 SSSEQ=SEQUENCE NUMBER; I=INSERTION CODE.)
REMARK 465   MODELS 1-20
REMARK 465     RES C SSSEQI
REMARK 465       G A     1
"""


def test_the_list_of_an_nmr_ensemble() -> None:
    atoms = pdb(rna("A", "CA", 2), models=2).decode()
    model = read((NMR + atoms).encode(), ".pdb")
    assert ids(chain_of(model)) == ["1", "2", "3"]
    assert model.missing_listed and not model.warnings
    later = read((NMR.replace("1-20", "2-20") + atoms).encode(), ".pdb")
    assert ids(chain_of(later)) == ["2", "3"]


HEADER = "REMARK 465   M RES C SSSEQI\n"


@pytest.mark.parametrize(
    ("remark", "warning", "kept"),
    [
        (HEADER + "REMARK 465 G A 5", "cannot be read", ["1"]),
        (HEADER + "REMARK 465     G   A     5   x", "cannot be read", ["1"]),
        (
            HEADER + "REMARK 465       G A     5\nREMARK 465       C A     5",
            "under two names",
            ["1", "5"],
        ),
        (HEADER + "REMARK 465       G A     1", "that has atoms", ["1"]),
        ("REMARK 465 SOMETHING ELSE, SSSEQ=1", "no list that can be read", ["1"]),
    ],
)
def test_a_remark_that_cannot_be_understood_is_passed_over(
    remark: str, warning: str, kept: list[str]
) -> None:
    model = read(f"{remark}\n{LINE}\n".encode(), ".pdb")
    assert ids(chain_of(model)) == kept
    (told,) = model.warnings
    assert warning in told and told.startswith("Line ")
    assert not read(LINE.encode(), ".pdb").warnings


def test_only_the_first_warnings_are_kept() -> None:
    rows = "REMARK 465 G A 5\n" * 30
    assert len(read((HEADER + rows + LINE).encode(), ".pdb").warnings) == 10


def test_bytes_that_are_not_utf_8_matter_only_where_a_pdb_file_is_read() -> None:
    model = read(b"REMARK   2 M\xfcLLER\n" + LINE.encode(), ".pdb")
    assert ids(chain_of(model)) == ["1"]
    for start in (17, 21, 77):
        data = bytearray(LINE.encode())
        data[start] = 0xFF
        with pytest.raises(ModelFileError, match="Line 1"):
            read(bytes(data), ".pdb")


# -- What belongs to a chain, and which atoms are kept ----------------------------------


def test_a_ter_that_atoms_of_the_chain_follow_is_a_break() -> None:
    lines = [
        pdb_line(R("A", 1, "G"), "P", "", 1.0, 1),
        "TER",
        pdb_line(R("A", 2, "PSU", hetero=True), "C1'", "", 1.0, 2),
        pdb_line(R("A", 3, "G"), "P", "", 1.0, 3),
        "TER",
        pdb_line(R("A", 9, "GTP", hetero=True), "C1'", "", 1.0, 4),
    ]
    residues = chain_of(read("\n".join(lines).encode(), ".pdb")).residues
    assert [r.polymer for r in residues] == [True, True, True, False]


def test_a_ter_without_a_chain_closes_the_chain_before_it() -> None:
    lines = [
        pdb_line(R("A", 1, "G"), "P", "", 1.0, 1),
        "TER",
        pdb_line(R("A", 9, "MG", hetero=True), "C1'", "", 1.0, 2),
    ]
    residues = chain_of(read("\n".join(lines).encode(), ".pdb")).residues
    assert [r.polymer for r in residues] == [True, False]


def test_water_is_not_part_of_the_polymer() -> None:
    # Water numbered from 1 after the polymer does not stop placing by number.
    residues = [R("A", 2, "G"), R("A", 4, "C")]
    residues.append(R("A", 1, "HOH", atoms=("O",), hetero=True))
    chain = chain_of(read(pdb(residues, [Gone("A", 3, "A")]), ".pdb"))
    assert ids(chain) == ["2", "3", "4", "1"]
    assert not chain.residues[3].polymer


def test_one_location_is_chosen_for_a_whole_residue() -> None:
    residue = R(
        "A",
        1,
        "G",
        atoms=("P", "C1'", "O2'", "C2'"),
        altlocs={
            "P": [("A", 0.6), ("B", 0.4)],
            "C1'": [("A", 0.2), ("B", 0.7)],
            "O2'": [("A", 0.3)],
        },
    )
    (kept,) = chain_of(both([residue])).residues
    # B has the higher mean: its atoms and those with one location are kept.
    assert [(a.name, a.occupancy) for a in kept.atoms] == [
        ("P", 0.4),
        ("C1'", 0.7),
        ("C2'", 1.0),
    ]
    assert kept.alternatives


@pytest.mark.parametrize(
    ("altlocs", "expected"),
    [
        # Without a mark is a location too, and the highest occupancy is shown.
        ({"P": [("", 0.9), ("B", 0.1)]}, [0.9, 1.0]),
        ({"P": [("B", 0.1), ("", 0.9)]}, [0.9, 1.0]),
        ({"P": [("", 0.3), ("A", 0.7)]}, [0.7, 1.0]),
        # The first of equals.
        ({"P": [("", 0.5), ("A", 0.5)]}, [0.5, 1.0]),
        ({"P": [("A", 0.4), ("", 0.2), ("B", 0.3)]}, [0.4, 1.0]),
        # An atom that only a marked location has stays, from the best of these.
        ({"P": [("", 1.0), ("A", 0.5)], "C1'": [("A", 0.4)]}, [1.0, 0.4]),
        ({"P": [("", 0.9), ("B", 0.1)], "C1'": [("A", 0.1), ("B", 0.3)]}, [0.9, 0.3]),
        ({"P": [("", 0.3), ("A", 0.6)], "C1'": [("A", 0.4)]}, [0.6, 0.4]),
    ],
)
def test_an_atom_with_and_without_a_location(
    altlocs: dict[str, list[tuple[str, float]]], expected: list[float]
) -> None:
    residue = R("A", 1, "G", atoms=("P", "C1'"), altlocs=altlocs)
    (kept,) = chain_of(both([residue])).residues
    assert [a.occupancy for a in kept.atoms] == expected and kept.alternatives


@pytest.mark.parametrize("name", ["RA", "RC5", "RG3", "RU"])
def test_amber_names_of_rna(name: str) -> None:
    (found,) = chain_of(both([R("A", 1, name, atoms=SUGAR)])).residues
    assert (found.kind, found.letter, found.modified) == ("rna", name[1], False)
    (ion,) = chain_of(both([R("A", 1, name, atoms=("RU",))])).residues
    assert ion.kind == "other"


@pytest.mark.parametrize("element", ["\x07", "\x1bP", "X" * 17])
def test_an_element_that_cannot_be_read(element: str) -> None:
    with pytest.raises(ModelFileError, match="the element cannot be read"):
        read((ONE_ATOM + f"_atom_site.type_symbol {element}\n").encode(), ".cif")
    if len(element) <= 2:
        with pytest.raises(ModelFileError, match="the element cannot be read"):
            read(changed(76, element.rjust(2)).encode(), ".pdb")


# -- mmCIF values and lines -------------------------------------------------------------


@pytest.mark.parametrize("value", ["loop_region", "stop_codon", "global_fit"])
def test_a_value_may_begin_like_a_keyword(value: str) -> None:
    data = ONE_ATOM.replace("data_one\n", f"data_one\n_struct.title {value}\n")
    assert read(data.encode(), ".cif").chains


def refusal_of(data: str) -> str:
    with pytest.raises(ModelFileError) as caught:
        read(data.encode(), ".cif")
    return str(caught.value)


@pytest.mark.parametrize(
    ("rows", "line"),
    [
        ("P G A 1 0 0 zz\n", 14),
        ("P G A 1 0 0 0\nP\nG A 2 0 0\nzz\n", 17),
        ("P G A\nzz\n0 0 0\n", 15),
    ],
)
def test_the_line_at_fault_is_named(rows: str, line: int) -> None:
    text = "data_x\n_a.b\n;one\ntwo\n;\n" + LOOP[7:].replace("P G A 1 0 0 0\n", rows)
    assert refusal_of(text).startswith(f"Line {line}: ")


def test_the_line_at_fault_in_a_table_of_missing_residues() -> None:
    table = "loop_\n" + "".join(
        f"_pdbx_unobs_or_zero_occ_residues.{name}\n"
        for name in ("auth_asym_id", "other", "auth_comp_id", "auth_seq_id")
    )
    assert refusal_of(LOOP + table + "A\nx G\nzz\n").startswith("Line 18: ")


def test_only_the_polymer_residues_of_model_one_are_missing() -> None:
    table = "loop_\n" + "".join(
        f"_pdbx_unobs_or_zero_occ_residues.{name}\n"
        for name in [
            "PDB_model_num",
            "polymer_flag",
            "auth_asym_id",
            "auth_comp_id",
            "auth_seq_id",
        ]
    )
    atoms = LOOP.replace(
        "_atom_site.Cartn_x", "_atom_site.pdbx_PDB_model_num\n_atom_site.Cartn_x"
    ).replace("1 0 0 0", "1 1 0 0 0")
    rows = "1 Y A G 2\n2 Y A G 3\n1 N A G 4\n"
    assert ids(chain_of(read((atoms + table + rows).encode(), ".cif"))) == ["1", "2"]


def test_missing_residues_are_put_in_order_however_they_are_listed() -> None:
    gone = [Gone("A", 3, "C"), Gone("A", 2, "A")]
    model = both([R("A", 1, "G"), R("A", 4, "U")], gone)
    assert ids(chain_of(model)) == ["1", "2", "3", "4"]


def test_sequence_numbers_that_do_not_rise_are_not_used_for_places() -> None:
    table = "loop_\n" + "".join(
        f"_pdbx_unobs_or_zero_occ_residues.{name}\n"
        for name in [
            "auth_asym_id",
            "auth_comp_id",
            "auth_seq_id",
            "label_asym_id",
            "label_seq_id",
        ]
    )
    atoms = LOOP.replace(
        "_atom_site.Cartn_x",
        "_atom_site.label_asym_id\n_atom_site.label_seq_id\n_atom_site.Cartn_x",
    ).replace("P G A 1 0 0 0\n", "P G A 1 X 5 0 0 0\nP G A 3 X 1 0 0 0\n")
    model = read((atoms + table + "A C 2 X 3\n").encode(), ".cif")
    assert ids(chain_of(model)) == ["1", "2", "3"]


# -- Names and numbers ------------------------------------------------------------------


@pytest.mark.parametrize("name", ["HOH", "WAT", "SOL", "H2O", "DOD", "TIP", "TIP3"])
def test_the_names_of_water(name: str) -> None:
    line = pdb_line(R("A", 1, "HOH", hetero=True), "O", "", 1.0, 1)
    line = line[:17] + name.rjust(3).ljust(4) + line[21:]
    (found,) = chain_of(read(line.encode(), ".pdb")).residues
    assert (found.name, found.kind, found.polymer) == (name, "water", False)


@pytest.mark.parametrize(
    ("name", "atoms", "expected"),
    [
        ("T", SUGAR, ("rna", "T")),
        ("T", ("C1'", "C3'", "C4'"), ("dna", "T")),
        ("THY", SUGAR, ("dna", "T")),
        ("ADE", SUGAR, ("rna", "A")),
        ("CYT", ("C1'", "C3'", "C4'"), ("dna", "C")),
        ("GUA", SUGAR, ("rna", "G")),
        ("URA", SUGAR, ("rna", "U")),
    ],
)
def test_other_names_of_the_bases(
    name: str, atoms: tuple[str, ...], expected: tuple[str, str]
) -> None:
    # T has a sugar of its own name, whatever its atoms.
    if name == "T" and "O2'" in atoms:
        expected = ("dna", "T")
    (found,) = chain_of(both([R("A", 1, name, atoms=atoms)])).residues
    assert (found.kind, found.letter, found.modified) == (*expected, False)
    (base,) = chain_of(both([R("A", 1, name, atoms=("N1",))])).residues
    assert base.kind == "other"
    model = both([R("A", 1, "G")], [Gone("A", 2, name)])
    assert chain_of(model).residues[1].letter == expected[1]


def test_the_label_number_stands_in_for_an_absent_author_number() -> None:
    atoms = LOOP.replace(
        "_atom_site.Cartn_x", "_atom_site.label_seq_id\n_atom_site.Cartn_x"
    ).replace("P G A 1 0 0 0", "P G A . 7 0 0 0")
    assert ids(chain_of(read(atoms.encode(), ".cif"))) == ["7"]
    neither = atoms.replace("P G A . 7", "P G A . .")
    assert refusal_of(neither) == "Line 11: the residue number is missing."
    table = "loop_\n" + "".join(
        f"_pdbx_unobs_or_zero_occ_residues.{name}\n"
        for name in ["auth_asym_id", "auth_comp_id", "auth_seq_id", "label_seq_id"]
    )
    model = read((atoms + table + "A C ? 8\n").encode(), ".cif")
    assert ids(chain_of(model)) == ["7", "8"]


def test_a_later_listing_that_has_a_sequence_number_takes_the_place_of_one_without() -> (
    None
):
    # The author numbers go down, so only the sequence number gives the place.
    listed = "loop_\n" + "".join(
        f"_pdbx_unobs_or_zero_occ_residues.{name}\n"
        for name in ["auth_asym_id", "auth_comp_id", "auth_seq_id"]
    )
    scheme = "loop_\n" + "".join(
        f"_pdbx_poly_seq_scheme.{name}\n"
        for name in ["asym_id", "seq_id", "mon_id", "pdb_seq_num", "pdb_strand_id"]
    )
    atoms = LOOP.replace(
        "_atom_site.Cartn_x",
        "_atom_site.label_asym_id\n_atom_site.label_seq_id\n_atom_site.Cartn_x",
    ).replace("P G A 1 0 0 0\n", "P G A 9 X 1 0 0 0\nP G A 3 X 3 0 0 0\n")
    data = atoms + listed + "A U 5\n" + scheme + "X 2 U 5 A\n"
    chain = chain_of(read(data.encode(), ".cif"))
    assert ids(chain) == ["9", "5", "3"] and not chain.unplaced
