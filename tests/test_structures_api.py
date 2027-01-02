"""``GET /workspace/projects/{project}/structure``: what a viewer needs of a structure
file. Every structure and sequence here is invented."""

import hashlib
import os
import threading
import time
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from test_model_files import SUGAR, Gone, Mod, R, cif, pdb
from test_session_access import DESKTOP, SERVICE, Studio, bearer
from test_workspace_changes_api import served, until

from isd_studio import reads_api, structures_api
from isd_studio.changes_api import Reader
from isd_studio.structures_api import structures_router
from isd_studio.workspace import modelfiles, modelmap, reads, structurefiles
from isd_studio.workspace.content import Content
from isd_studio.workspace.hazard import Hazard
from isd_studio.workspace.projects import Projects
from isd_studio.workspace.words import say
from isd_workspace_protocol.state import Actor
from isd_workspace_protocol.structures import ModelStructure, SecondaryStructure

PERSON = Actor(kind="person")
LOCAL = Actor(kind="local")
AGENT = Actor(kind="agent", session="01JF0000000000000000000000")
MISSING = {"detail": "The file is missing or cannot be read."}
CHANGED = "The file has changed since it was added to the project."

SEQUENCE = "GGGAAACCC"
DOTS = "(((...)))"
PAIRS = [[1, 9], [2, 8], [3, 7]]
PARTNERS = [9, 8, 7, 0, 0, 0, 3, 2, 1]
DBN = f">hairpin\n{SEQUENCE}\n{DOTS}\n".encode()
CT = (
    "9 hairpin\n"
    + "".join(
        f"{n} {base} {n - 1} {(n + 1) % 10} {PARTNERS[n - 1]} {n}\n"
        for n, base in enumerate(SEQUENCE, 1)
    )
).encode()
BPSEQ = "".join(
    f"{n} {base} {PARTNERS[n - 1]}\n" for n, base in enumerate(SEQUENCE, 1)
).encode()

# The record ``hp`` is the hairpin; the others differ from it in one way each.
RECORDS = {
    "hp": SEQUENCE,
    "dna": "gggaaaccc",
    "changed": "GGGAGACCC",
    "two": "GGGAGGCCC",
    "short": "GGGAAACC",
}


def rna(
    chain: str = "A", sequence: str = SEQUENCE, first: int = 1, **changes: str
) -> list[R]:
    """A strand, numbered from ``first``. ``changes`` renames a residue: ``n5="PSU"``."""
    return [
        R(chain, first + n, changes.get(f"n{n + 1}", base), atoms=SUGAR)
        for n, base in enumerate(sequence)
    ]


def protein(chain: str = "P") -> list[R]:
    return [
        R(chain, n, name, atoms=("N", "CA", "C"))
        for n, name in enumerate(("ALA", "GLY"), 1)
    ]


def no_hazard(folder: Path) -> list[Hazard]:
    return []


@dataclass
class Lab:
    projects: Projects
    content: Content
    number: int
    tmp: Path
    made: int = 0

    @property
    def project(self) -> Any:
        return self.projects.get(self.number)

    @property
    def uuid(self) -> str:
        return str(self.project.uuid)

    def record(self, name: str, dataset: int = 1) -> str:
        return f"isd://{self.uuid}/dataset/{dataset}/record/{name}"

    def add(self, name: str, data: bytes, *, outside: bool = False) -> tuple[str, Path]:
        """Register a file of these bytes: its reference and where it is."""
        self.made += 1
        folder = self.tmp if outside else self.project.folder
        file = folder / f"files{self.made}" / name
        file.parent.mkdir()
        file.write_bytes(data)
        _, (number,) = self.content.save_experiment(
            self.number,
            1,
            f"e{self.made}",
            [(name, "report", file)],
            actor=LOCAL,
        )
        return f"isd://{self.uuid}/artifact/{number}", file

    def ask(
        self,
        ref: str,
        of: str | None = None,
        actor: Actor = PERSON,
    ) -> Any:
        app = FastAPI()
        app.include_router(structures_router(self.projects, lambda: Reader(actor)))
        query = {"ref": ref} if of is None else {"ref": ref, "of": of}
        with TestClient(app) as client:
            path = f"/workspace/projects/{self.number}/structure"
            reply = client.get(path, params=query)
        assert str(self.tmp.parent) not in reply.text, "a path of this computer"
        return reply

    def secondary(
        self, name: str, data: bytes, record: str | None = None
    ) -> SecondaryStructure:
        ref, _ = self.add(name, data)
        reply = self.ask(ref, None if record is None else self.record(record))
        assert reply.status_code == 200, reply.text
        return SecondaryStructure.model_validate(reply.json())

    def model(
        self, name: str, data: bytes, record: str | None = None
    ) -> ModelStructure:
        ref, _ = self.add(name, data)
        reply = self.ask(ref, None if record is None else self.record(record))
        assert reply.status_code == 200, reply.text
        return ModelStructure.model_validate(reply.json())


@pytest.fixture
def lab(private_data_directory: Path, tmp_path: Path) -> Iterator[Lab]:
    projects = Projects(private_data_directory, port=4100, detector=no_hazard)
    content = Content(projects)
    number = content.create_project("Lab", actor=LOCAL)["id"]
    assert isinstance(number, int)
    text = "id,sequence\n" + "".join(f"{k},{v}\n" for k, v in RECORDS.items())
    content.import_dataset(number, filename="a.csv", text=text, actor=LOCAL)
    yield Lab(projects, content, number, tmp_path)
    projects.close()


def sha256(data: bytes) -> str:
    return "sha256:" + hashlib.sha256(data).hexdigest()


# Secondary structures --------------------------------------------------------------


@pytest.mark.parametrize(
    ("name", "data"), [("h.dbn", DBN), ("h.ct", CT), ("h.BPSEQ", BPSEQ)]
)
def test_a_secondary_structure_of_each_format(lab: Lab, name: str, data: bytes) -> None:
    ref, _ = lab.add(name, data)
    reply = lab.ask(ref)
    assert reply.status_code == 200, reply.text
    assert reply.headers["cache-control"] == "no-store"
    answer = reply.json()
    assert answer["kind"] == "secondary"
    assert (answer["sequence"], answer["length"]) == (SEQUENCE, 9)
    assert answer["pairs"] == PAIRS and answer["entries"] == 1
    assert answer["numbering"] is None and answer["matches"] is None
    assert answer["record"] is None and answer["notes"] == []
    assert answer["ref"]["uri"] == f"{ref}?v={sha256(data)}"
    assert answer["ref"]["label"] == name
    assert answer["rev"] == lab.project.store.rev
    assert answer["lineage"] == lab.project.store.lineage


def test_only_the_first_entry_is_shown_and_it_is_said(lab: Lab) -> None:
    answer = lab.secondary("two.dbn", DBN + b">other\nGGCC\n(())\n")
    assert (answer.name, answer.entries, answer.length) == ("hairpin", 2, 9)
    assert answer.notes == ["The file has 2 entries, and only the first is shown."]


def test_a_ct_files_own_numbers_are_given(lab: Lab) -> None:
    data = b"2 x\n1 G 0 2 0 100\n2 C 1 0 0 101\n"
    assert lab.secondary("n.ct", data).numbering == [100, 101]


@pytest.mark.parametrize(
    ("record", "matches", "note"),
    [
        ("hp", True, None),
        ("dna", True, None),
        ("short", False, "The structure has 9 positions and the record has 8."),
        (
            "changed",
            False,
            "The sequence in the file differs from the record's at position 5.",
        ),
        (
            "two",
            False,
            (
                "The sequence in the file differs from the record's at 2 positions, "
                "the first of them 5."
            ),
        ),
    ],
)
def test_a_structure_is_compared_with_a_record(
    lab: Lab, record: str, matches: bool, note: str | None
) -> None:
    answer = lab.secondary("h.dbn", DBN, record)
    assert answer.matches is matches
    assert answer.notes == ([] if note is None else [note])
    assert (answer.sequence, answer.pairs[0]) == (SEQUENCE, (1, 9))  # not cut
    assert answer.record is not None and answer.record.label == record
    assert answer.record.uri.startswith(lab.record(record).split("/record")[0])
    assert f"/record/{record}?v=sha256:" in answer.record.uri


def test_u_and_t_are_the_same(lab: Lab) -> None:
    lab.content.import_dataset(
        lab.number, filename="b.csv", text="id,sequence\nu,GGUU\n", actor=LOCAL
    )
    ref, _ = lab.add("t.dbn", b"ggTt\n....\n")
    answer = lab.ask(ref, lab.record("u", dataset=2)).json()
    assert answer["matches"] is True and answer["notes"] == []


def test_a_file_without_a_sequence_is_compared_by_its_length(lab: Lab) -> None:
    answer = lab.secondary("s.dbn", DOTS.encode(), "changed")
    assert answer.matches is True and answer.sequence == ""
    assert answer.notes == [
        "The file gives no sequence, so only the length was compared with the record."
    ]


# Models ----------------------------------------------------------------------------


@pytest.mark.parametrize(("name", "write"), [("h.pdb", pdb), ("h.cif", cif)])
def test_a_model_of_each_format(lab: Lab, name: str, write: Any) -> None:
    data = write(rna(first=100))
    ref, _ = lab.add(name, data)
    reply = lab.ask(ref)
    assert reply.status_code == 200, reply.text
    assert reply.json()["map"] is None
    answer = ModelStructure.model_validate(reply.json())
    assert answer.ref.uri == f"{ref}?v={sha256(data)}"
    (chain,) = answer.chains
    assert chain.id == "A" and chain.unplaced == []
    first = chain.residues[0]
    assert (first.number, first.name, first.letter, first.kind) == (
        "100",
        "G",
        "G",
        "nucleotide",
    )
    assert first.position is None and not first.modified and not first.water
    assert first.atoms[0] == ("P", "P", 1.25, -0.5, 99.0)

    of = lab.ask(ref, lab.record("hp")).json()
    assert of["map"]["by"] == "proposed"
    assert of["map"]["runs"] == [{"chain": "A", "from": "100", "to": "108", "start": 1}]
    assert of["map"]["chains"] == [
        {
            "chain": "A",
            "note": "",
            "left_out": [],
            "ambiguous": [],
            "differing": 0,
        }
    ]
    assert [r["position"] for r in of["chains"][0]["residues"]] == list(range(1, 10))
    assert of["record"]["label"] == "hp"


@pytest.mark.parametrize(("name", "write"), [("c.ent", pdb), ("c.mmcif", cif)])
def test_two_copies_and_a_protein(lab: Lab, name: str, write: Any) -> None:
    water = R("A", 201, "HOH", atoms=("O",), polymer=False)
    ion = R("A", 202, "MG", atoms=("MG",), polymer=False)
    data = write([*rna("A"), *rna("B"), *protein(), water, ion])
    answer = lab.model(name, data, "hp")
    a, b, p = answer.chains
    assert [r.position for r in a.residues] == [*range(1, 10), None, None]
    assert [r.position for r in b.residues] == list(range(1, 10))
    assert [(r.kind, r.position) for r in p.residues] == [("amino", None)] * 2
    assert [(r.kind, r.water) for r in a.residues[-2:]] == [
        ("other", True),
        ("other", False),
    ]
    assert answer.map is not None
    assert [run.chain for run in answer.map.runs] == ["A", "B"]
    assert [c.chain for c in answer.map.chains] == ["A", "B"]


@pytest.mark.parametrize(("name", "write"), [("m.pdb", pdb), ("m.cif", cif)])
def test_modified_and_missing_residues(lab: Lab, name: str, write: Any) -> None:
    strand = rna(n4="PSU")
    del strand[4]  # number 5
    data = write(strand, missing=[Gone("A", 5, "A")], mods=[Mod("A", 4, "PSU", "A")])
    answer = lab.model(name, data, "hp")
    (chain,) = answer.chains
    assert [r.number for r in chain.residues] == [str(n) for n in range(1, 10)]
    modified, gone = chain.residues[3], chain.residues[4]
    assert (modified.name, modified.letter, modified.modified) == ("PSU", "A", True)
    assert modified.kind == "nucleotide" and modified.position == 4
    assert gone.atoms == [] and gone.position == 5
    assert answer.map is not None
    assert [(r.from_, r.to, r.start) for r in answer.map.runs] == [
        ("1", "4", 1),
        ("6", "9", 6),
    ]


def test_what_a_person_must_know_of_a_proposal(lab: Lab) -> None:
    # One base differs from the record's, and a second chain is of something else.
    data = pdb([*rna("A", n5="G"), *rna("B", "UUUUUUUU")])
    answer = lab.model("d.pdb", data, "hp")
    assert answer.map is not None
    a, b = answer.map.chains
    assert a.differing == 1 and a.left_out == []
    assert b.note == "The chain does not match the record."
    assert b.left_out == [str(n) for n in range(1, 9)]
    assert all(r.position is None for r in answer.chains[1].residues)

    twice = lab.model("t.pdb", pdb(rna(sequence="GGGAAACCCGGGAAACCC")), "hp")
    assert twice.map is not None
    assert twice.map.chains[0].ambiguous and twice.map.chains[0].note


def test_residues_with_no_place_are_listed_apart(lab: Lab) -> None:
    strand = [R("A", 10, "G", atoms=SUGAR), R("A", 2, "C", atoms=SUGAR)]
    answer = lab.model("u.pdb", pdb(strand, missing=[Gone("A", 3, "A")]))
    (chain,) = answer.chains
    assert [r.number for r in chain.residues] == ["10", "2"]
    assert [(r.number, r.atoms) for r in chain.unplaced] == [("3", [])]
    assert any("listed apart" in note for note in answer.notes)


def test_a_residue_of_a_chain_without_a_name_is_named_alone(lab: Lab) -> None:
    strand = rna(chain="")
    strand[3].altlocs = {"P": [("A", 0.6), ("B", 0.4)]}
    assert any(
        note.startswith("The file has more than one location or name for 4. ")
        for note in lab.model("n.pdb", pdb(strand)).notes
    )


def test_a_model_says_what_else_must_be_known(lab: Lab) -> None:
    strand = rna()
    strand[0].altlocs = {"P": [("A", 0.6), ("B", 0.4)]}
    answer = lab.model("k.pdb", pdb(strand, models=3))
    assert answer.notes == [
        "The file has 3 models, and only the first is shown.",
        "The file has no list of the residues that are missing.",
        (
            "The file has more than one location or name for A:1. "
            "Of each, the one with the highest mean occupancy is shown, or the first "
            "of equals."
        ),
    ]
    for one in strand:
        one.altlocs = {"P": [("A", 0.6), ("B", 0.4)]}
    for some, named in (
        (2, "A:1 and A:2"),
        (3, "A:1, A:2 and A:3"),
        (4, "A:1, A:2, A:3 and 1 more residue"),
        (5, "A:1, A:2, A:3 and 2 more residues"),
    ):
        answer = lab.model(f"k{some}.pdb", pdb(strand[:some]))
        assert (
            f"The file has more than one location or name for {named}. "
            "Of each, the one with the highest mean occupancy is shown, or the first "
            "of equals."
        ) in answer.notes
    unreadable = b"REMARK 465   M RES C SSSEQI\nREMARK 465 G A 5\n" + pdb(rna())
    (warning,) = lab.model("w.pdb", unreadable).notes
    assert warning.startswith("Line 2: ")


def test_a_model_with_no_nucleotides_has_nothing_mapped(lab: Lab) -> None:
    answer = lab.model("p.pdb", pdb(protein(), missing=[]), "hp")
    assert answer.map is not None
    assert answer.map.runs == [] and answer.map.chains == []
    assert answer.notes == [
        "The model has no chain of nucleotides to map to the record."
    ]


def test_the_alignment_of_all_chains_together_is_bounded(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    data = pdb([r for name in "ABCDEF" for r in rna(name)], missing=[])
    # A short chain costs as one of 64 residues: two chains of 64 * 9 fit.
    monkeypatch.setattr(modelmap, "MAX_ALIGNMENT", 2 * 64 * 9)
    answer = lab.model("six.pdb", data, "hp")
    assert answer.map is not None
    assert [c.chain for c in answer.map.chains] == ["A", "B"]
    assert answer.notes == [
        (
            'Chains "C", "D", "E" and 1 more were not aligned to the record: aligning so '
            "much would take too long."
        )
    ]
    assert [r.position for r in answer.chains[2].residues] == [None] * 9


# What is refused -------------------------------------------------------------------


def test_a_file_changed_since_it_was_registered(lab: Lab) -> None:
    ref, file = lab.add("h.dbn", DBN)
    new = f"{SEQUENCE}\n.........\n".encode()
    file.write_bytes(new)
    answer = lab.ask(ref).json()
    assert answer["notes"] == [CHANGED] and answer["pairs"] == []
    assert answer["ref"]["uri"] == f"{ref}?v={sha256(new)}"


@pytest.mark.parametrize(
    ("name", "module"), [("h.dbn", structurefiles), ("h.pdb", modelfiles)]
)
def test_a_file_that_is_too_large_is_not_read(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, name: str, module: Any
) -> None:
    ref, _ = lab.add(name, b"x" * (2 * 1024 * 1024))
    monkeypatch.setattr(module, "MAX_BYTES", 1024 * 1024)
    monkeypatch.setattr(module, "read", None)  # it is not reached
    reply = lab.ask(ref)
    assert reply.status_code == 422
    assert reply.json() == {
        "detail": "The file is larger than 1 MiB, the most that is read as a structure."
    }


@pytest.mark.parametrize(
    ("name", "data", "sentence"),
    [
        ("h.dbn", b"((.\n", 'Entry 1, line 1: "(" at position 1 is never closed.'),
        ("h.cif", b"data_x\n", "The file has no _atom_site table"),
        ("h.csv", b"a,b\n", "A structure file ends in .dbn, .ct, .bpseq"),
    ],
)
def test_a_file_that_cannot_be_used(
    lab: Lab, name: str, data: bytes, sentence: str
) -> None:
    ref, _ = lab.add(name, data)
    reply = lab.ask(ref)
    assert reply.status_code == 422
    assert reply.json()["detail"].startswith(sentence)


def test_what_is_not_there_or_not_the_right_thing(lab: Lab) -> None:
    ref, _ = lab.add("h.dbn", DBN)
    elsewhere = "isd://00000000-0000-4000-8000-000000000000/dataset/1/record/hp"
    dataset = f"isd://{lab.uuid}/dataset/1"
    for asked, of, status in (
        (f"isd://{lab.uuid}/artifact/99", None, 404),
        (f"{ref}/residue/A:1-2", None, 404),
        (ref, lab.record("nothing"), 404),
        (ref, elsewhere, 404),
        ("nonsense", None, 422),
        (ref, "nonsense", 422),
        (dataset, None, 422),
        (ref, dataset, 422),
        (ref, lab.record("hp") + "/region/1-2", 422),
        (ref, ref, 422),
    ):
        reply = lab.ask(asked, of)
        assert reply.status_code == status, (asked, of, reply.text)
    assert lab.ask(ref, elsewhere).json() == {"detail": say("target_not_there")}


def test_a_file_that_is_gone(lab: Lab) -> None:
    ref, file = lab.add("h.dbn", DBN)
    file.unlink()
    reply = lab.ask(ref)
    assert (reply.status_code, reply.json()) == (404, MISSING)


# Where a file may be ---------------------------------------------------------------


@pytest.mark.parametrize("to", ["outside", "inside Studio's folder"])
def test_a_link_that_leads_out_of_the_project_is_not_read(lab: Lab, to: str) -> None:
    ref, file = lab.add("h.dbn", DBN)
    if to == "outside":
        target = lab.tmp / "secret.dbn"
    else:
        target = lab.project.folder / ".isd" / "secret.dbn"
    target.write_bytes(DBN)
    file.unlink()
    file.symlink_to(target)
    for actor in (PERSON, AGENT):
        reply = lab.ask(ref, actor=actor)
        assert (reply.status_code, reply.json()) == (404, MISSING)


@pytest.mark.parametrize("walks", [True, False])
@pytest.mark.parametrize(
    "exchanged",
    [
        "the file",
        "its folder",
        "its folder and back",
        "for a pipe",
        "for a folder",
        "for a hard link",
    ],
)
def test_a_file_exchanged_between_the_check_and_the_opening(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, exchanged: str, walks: bool
) -> None:
    ref, file = lab.add("h.dbn", DBN)
    away, kept = lab.tmp / "away", lab.tmp / "kept"
    away.mkdir()
    (away / "h.dbn").write_bytes(DBN)
    other = (away / "h.dbn").stat()
    checked, real, close = reads.located, os.open, os.close
    calls: list[None] = []
    opened: list[os.stat_result] = []
    held: set[int] = set()

    def then_exchange(*args: Any) -> Path | None:
        if calls and exchanged == "its folder and back":
            file.parent.unlink()
            kept.rename(file.parent)
        found = checked(*args)
        if not calls:
            if exchanged.startswith("its folder"):
                file.parent.rename(kept)
                file.parent.symlink_to(away)
            else:
                file.unlink()
                if exchanged == "the file":
                    file.symlink_to(away / "h.dbn")
                elif exchanged == "for a folder":
                    file.mkdir()
                elif exchanged == "for a hard link":
                    os.link(away / "h.dbn", file)
                else:
                    os.mkfifo(file)  # opening one can wait for ever
        calls.append(None)
        return found

    def noted(path: Any, *args: Any, **kwargs: Any) -> int:
        descriptor = real(path, *args, **kwargs)
        held.add(descriptor)
        opened.append(os.fstat(descriptor))
        return descriptor

    def closed(descriptor: int) -> None:
        held.discard(descriptor)
        close(descriptor)

    monkeypatch.setattr(structures_api, "located", then_exchange)
    monkeypatch.setattr(structures_api, "_WALKS", walks)
    ask = lab.ask  # the application and its client open nothing through ``os``
    monkeypatch.setattr(os, "open", noted)
    monkeypatch.setattr(os, "close", closed)
    reply = ask(ref)
    monkeypatch.undo()
    linked = exchanged == "for a hard link"
    assert reply.status_code == (422 if linked else 404), reply.text
    assert "pairs" not in reply.json()
    assert not held, "a descriptor was left open"
    if exchanged == "the file":  # the link is not even followed
        assert not any(os.path.samestat(each, other) for each in opened)


@pytest.mark.parametrize("name", ["studio.sqlite3", "studio.sqlite3-shm", "lock"])
def test_a_hard_link_to_a_file_that_is_locked_is_never_opened(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, name: str
) -> None:
    ref, file = lab.add("h.dbn", DBN)
    target = lab.project.folder / ".isd" / name
    file.unlink()
    os.link(target, file)
    opened = []
    real = os.open

    def noted(*args: Any, **kwargs: Any) -> int:
        descriptor = real(*args, **kwargs)
        opened.append(os.path.samestat(os.fstat(descriptor), target.stat()))
        return descriptor

    monkeypatch.setattr(os, "open", noted)
    reply = lab.ask(ref)
    monkeypatch.undo()
    assert reply.status_code == 422 and "hard link" in reply.json()["detail"]
    assert not any(opened)


def test_a_hard_link_made_after_the_name_was_looked_at_is_not_read(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    ref, file = lab.add("h.dbn", DBN)
    opened = structures_api._opened

    def linked(*args: Any) -> int:
        os.link(file, lab.tmp / "another.dbn")
        return opened(*args)

    monkeypatch.setattr(structures_api, "_opened", linked)
    reply = lab.ask(ref)
    assert reply.status_code == 422 and "hard link" in reply.json()["detail"]


@pytest.mark.parametrize("name", ["studio.sqlite3-wal", "lock"])
def test_an_outside_link_into_studios_folder_is_not_opened(lab: Lab, name: str) -> None:
    ref, file = lab.add("h.dbn", DBN, outside=True)
    file.unlink()
    file.symlink_to(lab.project.folder / ".isd" / name)
    reply = lab.ask(ref)
    assert (reply.status_code, reply.json()) == (404, MISSING)


def test_an_outside_file_that_became_a_link_is_followed(lab: Lab) -> None:
    ref, file = lab.add("h.dbn", DBN, outside=True)
    target = file.parent / "moved.dbn"
    file.rename(target)
    file.symlink_to(target)
    assert lab.ask(ref).json()["pairs"] == PAIRS


def test_a_file_outside_the_folder_is_read_for_the_person_and_local_only(
    lab: Lab,
) -> None:
    ref, _ = lab.add("h.dbn", DBN, outside=True)
    for actor in (PERSON, LOCAL):
        assert lab.ask(ref, actor=actor).json()["pairs"] == PAIRS
    for actor in (AGENT, Actor(kind="studio"), Actor(kind="something newer")):
        reply = lab.ask(ref, actor=actor)
        assert (reply.status_code, reply.json()) == (404, MISSING)


def test_a_database_of_studios_is_never_opened(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Closing it would drop the locks that SQLite holds on it.
    ref, file = lab.add("h.dbn", DBN, outside=True)
    database = lab.project.folder / ".isd" / "studio.sqlite3"
    file.unlink()
    file.symlink_to(database)
    opened = []
    real = os.open

    def noted(path: Any, *args: Any, **kwargs: Any) -> int:
        opened.append(Path(path).name)
        return real(path, *args, **kwargs)

    monkeypatch.setattr(os, "open", noted)
    reply = lab.ask(ref)
    assert (reply.status_code, reply.json()) == (404, MISSING)
    assert "studio.sqlite3" not in opened


# How it is served ------------------------------------------------------------------


def test_no_view_of_the_project_is_held_while_a_file_is_parsed(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    held = []
    view_of, read = reads_api.view_of, structurefiles.read

    @contextmanager
    def noted(*args: Any) -> Iterator[Any]:
        with view_of(*args) as view:
            held.append(True)
            yield view
            held.pop()

    def parse(*args: Any) -> Any:
        assert not held
        return read(*args)

    monkeypatch.setattr(structures_api, "view_of", noted)
    monkeypatch.setattr(structurefiles, "read", parse)
    lab.secondary("h.dbn", DBN)


def test_two_are_read_at_a_time_and_the_others_wait_without_a_thread(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    ref, _ = lab.add("h.dbn", DBN)
    go = threading.Event()
    begun: list[None] = []
    views: list[None] = []
    read, view_of = structurefiles.read, reads_api.view_of

    def slow(*args: Any) -> Any:
        begun.append(None)
        assert go.wait(20)
        return read(*args)

    def noted(*args: Any) -> Any:
        views.append(None)  # opened in a thread of the pool
        return view_of(*args)

    monkeypatch.setattr(structurefiles, "read", slow)
    monkeypatch.setattr(structures_api, "view_of", noted)
    app = FastAPI()
    app.include_router(structures_router(lab.projects, lambda: Reader(PERSON)))
    app.get("/other")(lambda: None)
    replies: list[int] = []
    with TestClient(app) as client:

        def ask() -> None:
            path = f"/workspace/projects/{lab.number}/structure"
            replies.append(client.get(path, params={"ref": ref}).status_code)

        threads = [threading.Thread(target=ask) for _ in range(5)]
        for thread in threads:
            thread.start()
        try:
            until(lambda: len(begun) == 2)
            time.sleep(0.3)  # for a third to begin, if it could
            assert (len(begun), len(views)) == (2, 2)
            assert client.get("/other").status_code == 200  # nothing is held up
        finally:
            go.set()
            for thread in threads:
                thread.join(20)
    assert replies == [200] * 5


def test_who_may_ask(private_data_directory: Path) -> None:
    projects = Projects(private_data_directory, port=4100, detector=no_hazard)
    try:
        studio = Studio(projects)
        project = projects.get(studio.number)
        file = project.folder / "h.dbn"
        file.write_bytes(DBN)
        _, (artifact,) = Content(projects).save_experiment(
            studio.number, 1, "e", [("h", "report", file)], actor=LOCAL
        )
        client = TestClient(studio.app)
        path = f"/workspace/projects/{studio.number}/structure"
        query = {"ref": f"isd://{studio.uuid}/artifact/{artifact}"}

        def asked(credential: str) -> int:
            reply = client.get(path, params=query, headers=bearer(credential))
            return reply.status_code

        # reading rights are enough for the person and ``local``
        assert [asked(SERVICE), asked(DESKTOP)] == [200, 200]
        # and no session's token opens it, of this project or of another
        assert [asked(studio.token("s1")), asked(studio.token("s2"))] == [401, 401]
    finally:
        projects.close()


def test_the_readers_of_a_project_that_another_service_owns(lab: Lab) -> None:
    ref, _ = lab.add("h.dbn", DBN)
    other = Projects(lab.projects.data_dir, port=4200, detector=no_hazard)
    try:
        assert not other.open(lab.project.folder).owner
        viewer = Lab(other, Content(other), lab.number, lab.tmp)
        assert viewer.ask(ref).json()["pairs"] == PAIRS
    finally:
        other.close()


def test_dna_is_nucleotides_too(lab: Lab) -> None:
    strand = [R("D", 1, "DG", atoms=SUGAR), R("D", 2, "DC", atoms=SUGAR)]
    (chain,) = lab.model("dna.pdb", pdb(strand)).chains
    assert [(r.letter, r.kind) for r in chain.residues] == [
        ("G", "nucleotide"),
        ("C", "nucleotide"),
    ]


@pytest.mark.parametrize(
    ("name", "data"), [("h.dbn", DBN), ("h.pdb", pdb(rna(), missing=[]))]
)
def test_a_pin_of_another_version_is_said(lab: Lab, name: str, data: bytes) -> None:
    ref, file = lab.add(name, data)
    record = lab.record("hp")

    def states(pin: str | None = None, of: str = record) -> tuple[str, str]:
        reply = lab.ask(ref if pin is None else f"{ref}?v={pin}", of)
        assert reply.status_code == 200, reply.text
        answer = reply.json()
        assert (answer["rev"], answer["lineage"]) == (
            lab.project.store.rev,
            lab.project.store.lineage,
        )
        return answer["state"], answer["record_state"]

    other = "sha256:" + "0" * 64
    revision = f"r{lab.project.store.rev}.{lab.project.store.lineage}"
    latest = lab.ask(ref, record).json()["record"]["uri"]
    assert states() == ("current", "current")
    assert states(sha256(data), latest) == ("current", "current")
    assert states(revision) == ("current", "current")
    assert states(other) == ("gone", "current")
    dataset = f"isd://{lab.uuid}/dataset/1/record/hp?v={other}"
    assert states(of=dataset) == ("current", "gone")
    file.write_bytes(data + b"\n")
    assert states(sha256(data)) == ("stale", "current")  # the registered one, kept
    assert lab.ask(ref).json()["record_state"] is None


def test_a_file_with_no_registered_hash_is_not_called_changed(lab: Lab) -> None:
    ref, _ = lab.add("h.dbn", DBN)
    with lab.project.store.transaction(PERSON.model_dump(), "test") as tx:
        tx.db.execute("UPDATE artifacts SET hash = NULL")
    assert lab.ask(ref).json()["notes"] == []


def test_a_file_of_exactly_the_longest_size_is_read(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(structurefiles, "MAX_BYTES", len(DBN))
    lab.secondary("h.dbn", DBN)


def test_a_file_that_grows_while_it_is_read_is_read_no_further(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    ref, file = lab.add("h.dbn", DBN)
    monkeypatch.setattr(structurefiles, "MAX_BYTES", 100)
    lengths: list[int] = []
    read, fstat = structurefiles.read, os.fstat

    def grown(descriptor: int) -> os.stat_result:
        status = fstat(descriptor)
        if os.path.samestat(status, file.stat()):
            with file.open("ab") as stream:
                stream.write(b"#" * 500)
        return status

    def noted(data: bytes, suffix: str) -> Any:
        lengths.append(len(data))
        return read(data, suffix)

    monkeypatch.setattr(os, "fstat", grown)
    monkeypatch.setattr(structurefiles, "read", noted)
    reply = lab.ask(ref)
    assert reply.status_code == 422 and lengths == [101], reply.text


@pytest.mark.parametrize(("name", "data"), [("s.dbn", None), ("s.pdb", None)])
def test_a_letter_that_has_no_one_upper_case_moves_nothing(
    lab: Lab, name: str, data: None
) -> None:
    text = "id,sequence\ns,GGG\u00dfAACCC\n"
    lab.content.import_dataset(lab.number, filename="s.csv", text=text, actor=LOCAL)
    made = DBN if name == "s.dbn" else pdb(rna(), missing=[])
    ref, _ = lab.add(name, made)
    reply = lab.ask(ref, lab.record("s", dataset=2))
    assert reply.status_code == 200, reply.text
    answer = reply.json()
    if name == "s.dbn":
        assert answer["notes"] == [
            "The sequence in the file differs from the record's at position 4."
        ]
    else:
        residues = answer["chains"][0]["residues"]
        assert [r["position"] for r in residues] == list(range(1, 10))


@pytest.mark.parametrize("kind", ["plain", "jumps", "unknown", "too long to pad"])
def test_the_cost_of_a_chain_is_what_is_aligned_for_it(
    monkeypatch: pytest.MonkeyPatch, kind: str
) -> None:
    strand = rna(sequence="GGGAAACCCGGGAAACCC")
    if kind in ("jumps", "too long to pad"):
        for residue in strand[9:]:
            residue.number += 30
    if kind == "unknown":
        strand[5] = R("A", 6, "XYZ", atoms=("P",))
    (chain,) = modelfiles.read(pdb(strand), ".pdb").chains
    sequence = "GGGAAACCCGGGAAACCC" * 4
    if kind == "too long to pad":
        monkeypatch.setattr(modelmap, "MAX_ALIGNMENT", 20 * len(sequence))
    aligned: list[int] = []
    align = modelmap._align

    def noted(one: str, two: str) -> Any:
        aligned.append(len(one) * len(two))
        return align(one, two)

    monkeypatch.setattr(modelmap, "_align", noted)
    modelmap.propose(chain, sequence)
    assert modelmap.cells(chain, sequence) == sum(aligned)
    assert len(aligned) == (2 if kind == "jumps" else 1)


def test_the_free_places_of_a_jump_count_against_the_limit(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    def strand(name: str) -> list[R]:
        return [*rna(name, "GGGA"), *rna(name, "AACCC", first=10)]

    record = lab.record("hp")
    ref, _ = lab.add("j.pdb", pdb([*strand("A"), *strand("B")], missing=[]))
    monkeypatch.setattr(modelmap, "MAX_ALIGNMENT", 2 * 64 * 9)
    monkeypatch.setattr(structures_api, "_SHORTEST", 1)
    chain = modelfiles.read(pdb(strand("A"), missing=[]), ".pdb").chains[0]
    assert modelmap.cells(chain, SEQUENCE) > 9 * 9
    monkeypatch.setattr(modelmap, "MAX_ALIGNMENT", modelmap.cells(chain, SEQUENCE))
    mapped = lab.ask(ref, record).json()["map"]
    assert [c["chain"] for c in mapped["chains"]] == ["A"]


def test_a_chain_of_dna_is_mapped(lab: Lab) -> None:
    strand = [
        R("D", n, f"D{base.replace('U', 'T')}", atoms=SUGAR)
        for n, base in enumerate(SEQUENCE, 1)
    ]
    answer = lab.model("dna.pdb", pdb(strand, missing=[]), "hp")
    assert answer.map is not None
    assert [(r.chain, r.start) for r in answer.map.runs] == [("D", 1)]


def test_a_refusal_of_the_alignment_is_a_note(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(modelmap, "_MAX_RECORD", 5)
    data = pdb([*rna("A"), *rna("B")], missing=[])
    answer = lab.model("long.pdb", data, "hp")
    assert answer.map is not None and answer.map.runs == []
    assert answer.notes == ["The record has more than 5 bases, too many to align."]


def test_a_chain_that_is_not_aligned_takes_no_work_on_the_record(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    def strand(name: str) -> list[R]:  # with a jump, so that it has free places
        return [*rna(name, "GGGA"), *rna(name, "AACCC", first=10)]

    data = pdb([r for name in "ABCDEF" for r in strand(name)], missing=[])
    chain = modelfiles.read(data, ".pdb").chains[0]
    monkeypatch.setattr(modelmap, "MAX_ALIGNMENT", modelmap.cells(chain, SEQUENCE))
    monkeypatch.setattr(structures_api, "_SHORTEST", 1)
    done: list[str] = []
    for name in ("folded", "_by_numbers"):
        real = getattr(modelmap, name)

        def noted(*args: Any, real: Any = real, name: str = name) -> Any:
            done.append(name)
            return real(*args)

        monkeypatch.setattr(modelmap, name, noted)
    answer = lab.model("six.pdb", data, "hp")
    assert answer.map is not None and [c.chain for c in answer.map.chains] == ["A"]
    assert sorted(done) == ["_by_numbers", "folded"]  # of the one that was aligned


def test_a_record_too_long_for_any_chain_is_not_folded(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    (chain,) = modelfiles.read(pdb(rna()), ".pdb").chains
    monkeypatch.setattr(modelmap, "_MAX_RECORD", 5)
    monkeypatch.setattr(modelmap, "folded", None)  # it is not reached
    assert modelmap.cells(chain, SEQUENCE) == 9 * 9
    with pytest.raises(modelfiles.ModelFileError):
        modelmap.propose(chain, SEQUENCE)


def test_who_hangs_up_while_waiting_has_nothing_read(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    ref, _ = lab.add("h.dbn", DBN)
    go = threading.Event()
    begun: list[None] = []
    read = structurefiles.read

    def slow(*args: Any) -> Any:
        begun.append(None)
        assert go.wait(20)
        return read(*args)

    monkeypatch.setattr(structurefiles, "read", slow)
    app = FastAPI()
    app.include_router(structures_router(lab.projects, lambda: Reader(PERSON)))
    path = f"/workspace/projects/{lab.number}/structure?ref={ref}"
    with served(app, monkeypatch) as at:
        try:
            first, second = at.send(path), at.send(path)
            until(lambda: len(begun) == 2)
            gone = at.send(path)
            time.sleep(0.3)  # until it waits for its turn
            gone.close()
            time.sleep(0.3)  # until the service has seen that
            last = at.send(path)  # waits behind the one that left
            time.sleep(0.3)
        finally:
            go.set()
        assert [c.getresponse().status for c in (first, second, last)] == [200] * 3
    assert len(begun) == 3
