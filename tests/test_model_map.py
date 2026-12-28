"""The map between the residues of a 3D structure and the positions of an RNA record.
Every structure and sequence here is invented."""

import random
import time
from typing import Any

import pytest
from test_model_files import (
    SUGAR,
    Gone,
    Mod,
    R,
    both,
    chain_of,
    ids,
    pdb,
    random_structure,
    rna,
)

from isd_studio.workspace import modelmap
from isd_studio.workspace.modelfiles import (
    Atom,
    Chain,
    Model,
    ModelFileError,
    Residue,
    read,
)
from isd_studio.workspace.modelmap import (
    Piece,
    Run,
    check,
    propose,
    to_positions,
    to_residues,
)

# -- The map ----------------------------------------------------------------------------

RECORD = "GGCUAUGCAACGGAUUCCAUGAUCGAGUAC"


def run(chain: str, first: str, last: str, start: int) -> Run:
    return {"chain": chain, "from": first, "to": last, "start": start}


def one_chain(residues: list[R], missing: list[Gone] | None = None) -> Model:
    return both(residues, missing)


def test_a_chain_that_is_the_record() -> None:
    model = one_chain(rna("A", RECORD, 101))
    proposal = propose(chain_of(model), RECORD)
    assert proposal.runs == (run("A", "101", "130", 1),)
    assert (proposal.matched, proposal.differing, proposal.unread) == (30, 0, 0)
    assert proposal.left_out == proposal.ambiguous == ()
    assert proposal.missing == ()
    assert proposal.note == ""
    check(proposal.runs, model, len(RECORD))


def test_a_part_of_the_record_in_lower_case_with_t_for_u() -> None:
    model = one_chain(rna("A", RECORD[7:22]))
    proposal = propose(chain_of(model), RECORD.replace("U", "t").lower())
    assert proposal.runs == (run("A", "1", "15", 8),)


def test_a_record_that_is_a_part_of_the_chain() -> None:
    model = one_chain(rna("A", "CCCCC" + RECORD + "ACAC"))
    proposal = propose(chain_of(model), RECORD)
    assert proposal.runs == (run("A", "6", "35", 1),)
    assert proposal.left_out == ("1", "2", "3", "4", "5", "36", "37", "38", "39")


def test_listed_missing_residues_leave_a_gap_in_the_map() -> None:
    residues = [r for r in rna("A", RECORD) if not 11 <= r.number <= 14]
    missing = [Gone("A", n, RECORD[n - 1]) for n in range(11, 15)]
    model = one_chain(residues, missing)
    proposal = propose(chain_of(model), RECORD)
    assert proposal.runs == (run("A", "1", "10", 1), run("A", "15", "30", 15))
    assert proposal.missing == tuple((str(n), n) for n in range(11, 15))
    assert proposal.matched == 26
    check(proposal.runs, model, len(RECORD))


def test_an_unlisted_gap_is_found_by_the_bases_not_by_the_numbers() -> None:
    kept = RECORD[:14] + RECORD[18:]
    model = one_chain(rna("A", kept))  # numbered through, as if nothing were gone
    proposal = propose(chain_of(model), RECORD)
    assert proposal.runs == (run("A", "1", "14", 1), run("A", "15", "26", 19))
    # Here an A on either side of the gap could be either of two: neither is placed.
    proposal = propose(chain_of(one_chain(rna("A", RECORD[:10] + RECORD[14:]))), RECORD)
    assert proposal.runs == (run("A", "1", "8", 1), run("A", "11", "26", 15))
    assert proposal.ambiguous == ("9", "10")


def test_a_few_chance_matches_past_an_unlisted_gap_are_not_proposed() -> None:
    # The seven residues after the gap could be read on without it, with two matches
    # and one difference before the others: they add nothing, so they are left out.
    chain = RECORD[:19] + RECORD[23:]
    proposal = propose(chain_of(one_chain(rna("A", chain))), RECORD)
    assert proposal.runs == (run("A", "1", "19", 1),)
    assert proposal.left_out == tuple(str(n) for n in range(20, 27))


def test_a_residue_the_record_lacks_is_left_out() -> None:
    chain = RECORD[:12] + "C" + RECORD[12:]  # between a G and an A
    proposal = propose(chain_of(one_chain(rna("A", chain))), RECORD)
    assert proposal.runs == (run("A", "1", "12", 1), run("A", "14", "31", 13))
    assert proposal.left_out == ("13",)


def test_one_more_base_in_a_row_of_the_same_is_ambiguous() -> None:
    record = "GCUAGGAUCAAAACGUGCCAUG"
    chain = "GCUAGGAUCAAACGUGCCAUG"  # one A of the four is gone, and which is not known
    proposal = propose(chain_of(one_chain(rna("A", chain))), record)
    assert proposal.runs == (run("A", "1", "9", 1), run("A", "13", "21", 14))
    assert proposal.ambiguous == ("10", "11", "12")
    assert proposal.left_out == proposal.ambiguous
    assert "more than one way" in proposal.note


def test_a_mismatch_stays_in_its_run_and_is_counted() -> None:
    other = {"G": "C", "C": "G", "A": "U", "U": "A"}[RECORD[14]]
    chain = RECORD[:14] + other + RECORD[15:]
    proposal = propose(chain_of(one_chain(rna("A", chain))), RECORD)
    assert proposal.runs == (run("A", "1", "30", 1),)
    assert (proposal.matched, proposal.differing) == (29, 1)


def test_differences_that_outweigh_the_matches_are_not_proposed() -> None:
    chance = random.Random(21)
    record = "".join(chance.choices("ACGU", k=100))
    other = record[30:70].translate(str.maketrans("ACGU", "CGUA"))
    chain = record[:30] + other + record[70:]
    proposal = propose(chain_of(one_chain(rna("A", chain))), record)
    assert proposal.runs[0]["start"] == 1
    assert proposal.runs[-1]["start"] >= 71
    assert sum(31 <= int(n) <= 70 for n in proposal.left_out) >= 25
    assert proposal.differing <= 2
    # A short good part before a few differences is kept as well as the long one.
    other = record[8:14].translate(str.maketrans("ACGU", "CGUA"))
    chain = record[:8] + other + record[14:]
    proposal = propose(chain_of(one_chain(rna("A", chain))), record)
    # The eighth base could also pair past the gap that would avoid a difference.
    assert proposal.runs == (run("A", "1", "7", 1), run("A", "15", "100", 15))
    assert proposal.ambiguous == ("8",)


def test_each_side_of_the_best_part_of_a_stretch_is_looked_at_again() -> None:
    record = "GCAUGCAU" + "CCCCCC" + "GAUCGAUCGAUG" + "CCCCCC" + "UGCA"
    chain = record.replace("CCCCCC", "AAAAAA")
    pairs = {n: n for n in range(len(chain))}
    kept = modelmap._trusted(pairs, chain, record)
    assert sorted(kept) == [*range(8), *range(14, 26), *range(32, 36)]


def test_unknown_letters_lie_inside_a_run_but_match_nothing() -> None:
    residues = rna("A", RECORD)
    residues[9] = R("A", 10, "XYZ", atoms=SUGAR)
    record = RECORD[:20] + "N" + RECORD[21:]
    proposal = propose(chain_of(one_chain(residues)), record)
    assert proposal.runs == (run("A", "1", "30", 1),)
    assert (proposal.matched, proposal.differing, proposal.unread) == (28, 0, 2)
    unknown = [R("A", n, "XYZ", atoms=SUGAR) for n in range(1, 31)]
    proposal = propose(chain_of(one_chain(unknown)), RECORD)
    assert proposal.runs == () and len(proposal.left_out) == 30
    assert proposal.note == "The chain has no nucleotide whose base is known."


def test_a_modified_residue_aligns_by_its_parent() -> None:
    residues = rna("A", RECORD)
    residues[3] = R("A", 4, "XYZ", atoms=SUGAR)
    model = both(residues, mods=[Mod("A", 4, "XYZ", RECORD[3])])
    proposal = propose(chain_of(model), RECORD)
    assert (proposal.matched, proposal.unread) == (30, 0)


def test_a_repeat_is_not_placed() -> None:
    unit = RECORD[:14]
    proposal = propose(chain_of(one_chain(rna("A", unit))), unit + "AAAA" + unit)
    assert proposal.runs == ()
    assert proposal.ambiguous == tuple(str(n) for n in range(1, 15))
    assert "more than one way" in proposal.note


def test_only_the_unclear_part_of_a_repeat_is_left_out() -> None:
    unit = RECORD[:14]
    chain = unit + RECORD[14:]  # the start fits twice, the rest once
    record = unit + "CACA" + unit + RECORD[14:]
    proposal = propose(chain_of(one_chain(rna("A", chain))), record)
    assert proposal.runs == (run("A", "1", "30", 19),)
    proposal = propose(chain_of(one_chain(rna("A", unit))), record)
    assert proposal.runs == ()


def test_a_dna_chain_aligns_with_an_rna_record() -> None:
    residues = [
        R("A", n, "DT" if b == "U" else "D" + b) for n, b in enumerate(RECORD, 1)
    ]
    proposal = propose(chain_of(one_chain(residues)), RECORD)
    assert proposal.runs == (run("A", "1", "30", 1),)
    assert proposal.matched == 30


def test_a_chain_that_has_nothing_to_do_with_the_record() -> None:
    chance = random.Random(11)
    for length in (3, 8, 20, 60, 300):
        chain = "".join(chance.choices("ACGU", k=length))
        record = "".join(chance.choices("ACGU", k=400))
        proposal = propose(chain_of(one_chain(rna("A", chain))), record)
        assert proposal.runs == (), length
        assert proposal.note == "The chain does not match the record."
        assert proposal.left_out == tuple(str(n) for n in range(1, length + 1))


def test_a_chain_without_nucleotides_and_an_empty_record() -> None:
    model = one_chain([R("A", 1, "HOH", atoms=("O",), polymer=False)])
    assert propose(chain_of(model), RECORD).note == "The chain has no nucleotides."
    model = one_chain(rna("A", "GC"))
    assert propose(chain_of(model), "").note == "The record has no bases."


def test_a_short_chain_that_is_the_whole_record() -> None:
    proposal = propose(chain_of(one_chain(rna("A", "GAC"))), "GAC")
    assert proposal.runs == (run("A", "1", "3", 1),)
    assert proposal.note == ""
    assert propose(chain_of(one_chain(rna("A", "GAC"))), "***").runs == ()


def test_residues_without_a_place_are_told() -> None:
    model = read(pdb(rna("A", RECORD)[::-1], [Gone("A", 40, "G")]), ".pdb")
    assert "not aligned" in propose(chain_of(model), RECORD[::-1]).note


def test_a_ligand_inside_a_chain_splits_the_run() -> None:
    residues = rna("A", RECORD)
    residues.insert(15, R("A", 500, "MG", atoms=("MG",)))
    model = one_chain(residues)
    proposal = propose(chain_of(model), RECORD)
    assert proposal.runs == (run("A", "1", "15", 1), run("A", "16", "30", 16))
    check(proposal.runs, model, 30)


def test_too_long_to_align(monkeypatch: pytest.MonkeyPatch) -> None:
    chain = chain_of(one_chain(rna("A", "GCAU")))
    monkeypatch.setattr(modelmap, "MAX_ALIGNMENT", 39)
    with pytest.raises(ModelFileError, match="too long to align"):
        propose(chain, "A" * 10)
    with pytest.raises(ModelFileError, match="too many to align"):
        propose(chain, "A" * 200_001)


def test_a_long_chain_against_a_long_record_is_quick() -> None:
    chance = random.Random(5)
    record = "".join(chance.choices("ACGU", k=5000))
    residues = tuple(
        Residue(n, "", base, "rna", base, False, ())
        for n, base in enumerate(record[1000:4000], 1)
    )
    atom = Atom("P", "P", 0, 0, 0, None, None)
    residues = tuple(
        Residue(r.number, "", r.name, "rna", r.letter, False, (atom,)) for r in residues
    )
    started = time.process_time()
    proposal = propose(Chain("A", residues), record)
    assert time.process_time() - started < 15
    assert proposal.runs == (run("A", "1", "3000", 1001),)


def test_the_extreme_alignments_agree_only_where_all_best_ones_do() -> None:
    """Against a plain table of every best alignment, on short random strings."""
    chance = random.Random(8)
    for _ in range(600):
        # An unknown letter, N, matches nothing, not even another one. A free place
        # in the chain, *, stands on any letter.
        chain = "".join(chance.choices("ACGN*", k=chance.randint(1, 7)))
        record = "".join(chance.choices("ACGN", k=chance.randint(1, 7)))
        short, long = sorted((chain, record), key=len)
        best, alignments = every_best(short, long)
        left, right = modelmap._align(chain, record)
        if len(chain) > len(record):
            alignments = [{j: i for i, j in a.items()} for a in alignments]
        assert left in alignments and right in alignments, (chain, record)
        sure = {i: j for i, j in left.items() if right.get(i) == j}
        common = dict(set.intersection(*(set(a.items()) for a in alignments)))
        assert sure == common, (chain, record, best)


def every_best(pattern: str, text: str) -> tuple[int, list[dict[int, int]]]:
    found: dict[int, list[dict[int, int]]] = {}

    def walk(i: int, j: int, cost: int, pairs: dict[int, int]) -> None:
        if cost > len(pattern):
            return
        if i == len(pattern):
            found.setdefault(cost, []).append(pairs)
            return
        walk(i + 1, j, cost + 1, pairs)
        if j < len(text):
            walk(i, j + 1, cost + 1, pairs)
            free = "*" in (pattern[i], text[j])
            differs = not free and (pattern[i] != text[j] or pattern[i] == "N")
            walk(i + 1, j + 1, cost + differs, {**pairs, i: j})

    for start in range(len(text) + 1):
        walk(0, start, 0, {})
    return min(found), found[min(found)]


# -- Checking and translating -----------------------------------------------------------


def mapped_model() -> Model:
    """Chain A: 1 2 3 3A(modified) 4(missing) 5 6(extra), a magnesium; chain B: 1 2."""
    residues = [
        *rna("A", "GCA"),
        R("A", 3, "PSU", "A", atoms=SUGAR),
        R("A", 5, "G"),
        R("A", 6, "C"),
        R("A", 90, "MG", atoms=("MG",), polymer=False),
        *rna("B", "GG"),
    ]
    return one_chain(residues, [Gone("A", 4, "U")])


RUNS = [run("A", "1", "5", 11), run("B", "1", "2", 20)]


def test_translate_residues_to_positions() -> None:
    model = mapped_model()
    assert ids(chain_of(model)) == ["1", "2", "3", "3A", "4", "5", "6", "90"]
    check(RUNS, model, 30)
    answer = to_positions(RUNS, model, "A", "2", "90")
    assert answer.pieces == (
        Piece("A", "2", "3A", 12, 14),
        Piece("A", "5", "5", 16, 16),
    )
    assert answer.absent == (("A", "4", 15),)
    assert answer.unmapped_residues == (("A", "6"),)  # not the magnesium
    assert answer.unmapped_positions == ()
    assert answer.modified == (("A", "3A"),)
    assert to_positions(RUNS, model, "A", "90", "90").unmapped_residues == (
        ("A", "90"),
    )


def test_translate_positions_to_residues() -> None:
    model = mapped_model()
    answer = to_residues(RUNS, model, 9, 22)
    assert answer.pieces == (
        Piece("A", "1", "3A", 11, 14),
        Piece("A", "5", "5", 16, 16),
        Piece("B", "1", "2", 20, 21),
    )
    assert answer.absent == (("A", "4", 15),)
    assert answer.unmapped_positions == ((9, 10), (17, 19), (22, 22))
    assert answer.unmapped_residues == ()
    assert answer.modified == (("A", "3A"),)
    assert to_residues(RUNS, model, 40, 41).unmapped_positions == ((40, 41),)


def test_an_extra_residue_between_the_residues_found_is_listed() -> None:
    model = mapped_model()
    runs = [run("A", "1", "2", 1), run("A", "3A", "3A", 3), run("A", "6", "6", 4)]
    answer = to_residues(runs, model, 1, 4)
    assert answer.unmapped_residues == (("A", "3"), ("A", "5"))
    assert answer.absent == (("A", "4", None),)
    assert [p.start for p in answer.pieces] == [1, 3, 4]
    assert to_residues(runs, model, 1, 2).unmapped_residues == ()


def test_positions_that_a_residue_range_steps_over_are_listed() -> None:
    model = mapped_model()
    runs = [run("A", "1", "2", 1), run("A", "3", "3A", 6)]
    answer = to_positions(runs, model, "A", "1", "3A")
    assert answer.unmapped_positions == ((3, 5),)
    assert answer.pieces == (Piece("A", "1", "2", 1, 2), Piece("A", "3", "3A", 6, 7))


BAD_RUNS: list[tuple[list[Any], str]] = [
    ([{"chain": "A"}], "Run 1 must have chain, from, to and start only."),
    (["A:1-2"], "Run 1 must have"),
    ([run("A", "1", "2", True)], "start is a whole number"),
    ([{"chain": "A", "from": 1, "to": "2", "start": 1}], "are text"),
    ([run("Z", "1", "2", 1)], 'Run 1: the model has no chain "Z".'),
    ([run("A", "9", "9", 1)], 'the chain has no residue "9" with coordinates'),
    ([run("A", "1", "4", 1)], 'the chain has no residue "4" with coordinates'),
    ([run("A", "3", "1", 1)], "its from comes after its to in the chain"),
    ([run("A", "6", "90", 1)], "residue 90 is not a nucleotide"),
    ([run("A", "1", "2", 0)], "its positions leave the record of 1 to 30"),
    ([run("A", "1", "3", 29)], "its positions leave the record"),
    ([run("A", "1", "2", 1), run("A", "3", "3", 2)], "Position 2 is mapped twice"),
    ([run("A", "1", "1", 10**5000)], "its positions leave the record"),
    ([run("A", "1", "3", 1), run("A", "3", "5", 10)], "Residue 3 is mapped twice."),
    ([run("A", "1", "1", 1)] * 2, "mapped twice"),
]


@pytest.mark.parametrize(("runs", "sentence"), BAD_RUNS)
def test_check_refusals(runs: list[Any], sentence: str) -> None:
    with pytest.raises(ModelFileError) as caught:
        check(runs, mapped_model(), 30)
    assert sentence in str(caught.value)


def test_translation_refusals(monkeypatch: pytest.MonkeyPatch) -> None:
    model = mapped_model()
    far = [run("A", "1", "2", 10**5000)]
    with pytest.raises(ModelFileError, match="leave the record"):
        to_positions(far, model, "A", "1", "2")
    with pytest.raises(ModelFileError, match="no chain"):
        to_positions(RUNS, model, "Z", "1", "2")
    with pytest.raises(ModelFileError, match='no residue "4"'):
        to_positions(RUNS, model, "A", "4", "5")
    with pytest.raises(ModelFileError, match="ends before it starts"):
        to_positions(RUNS, model, "A", "5", "1")
    for start, end in ((0, 3), (5, 4)):
        with pytest.raises(ModelFileError, match="A region starts"):
            to_residues(RUNS, model, start, end)
    with pytest.raises(ModelFileError, match="twice"):
        to_residues([RUNS[0], RUNS[0]], model, 1, 2)
    monkeypatch.setattr(modelmap, "MAX_RUNS", 1)
    with pytest.raises(ModelFileError, match="more than 1 runs"):
        check(RUNS, model, 30)
    check(RUNS[:1], model, 16)
    with pytest.raises(ModelFileError, match="leave the record"):
        check(RUNS[:1], model, 15)


def test_translating_there_and_back() -> None:
    chance = random.Random(17)
    for _ in range(200):
        residues, missing = random_structure(chance)
        model = both(residues, missing)
        runs: list[Run] = []
        position = 1
        for chain in model.chains:
            index = 0
            while index < len(chain.residues):
                stop = min(len(chain.residues), index + chance.randint(1, 8))
                for n in range(index, stop):  # a run holds nucleotides only
                    if chain.residues[n].kind not in ("rna", "dna"):
                        stop = max(n, index + 1)
                        break
                if chain.residues[index].kind not in ("rna", "dna"):
                    index = stop
                    continue
                span = [r for r in chain.residues[index:stop] if not r.missing]
                if span and chance.random() < 0.8:
                    first = chain.residues.index(span[0])
                    last = chain.residues.index(span[-1])
                    runs.append(run(chain.id, span[0].id, span[-1].id, position))
                    position += last - first + 1 + chance.choice([0, 0, 2])
                index = stop
        chance.shuffle(runs)
        check(runs, model, position + 1)
        everything = to_residues(runs, model, 1, position + 1)
        covered = [n for p in everything.pieces for n in range(p.start, p.end + 1)]
        covered += [n for _, _, n in everything.absent if n is not None]
        covered += [
            n for a, b in everything.unmapped_positions for n in range(a, b + 1)
        ]
        assert sorted(covered) == list(range(1, position + 2))
        for piece in everything.pieces:
            back = to_positions(runs, model, piece.chain, piece.first, piece.last)
            assert back.pieces == (piece,)


# -- Numbers that jump, and matches that may be chance ----------------------------------


def numbered(sequence: str, numbers: list[int]) -> Chain:
    atom = (Atom("P", "P", 0, 0, 0, None, None),)
    return Chain(
        "A",
        tuple(
            Residue(n, "", base, "rna", base, False, atom)
            for n, base in zip(numbers, sequence, strict=True)
        ),
    )


LONG = "AACUCCUGUAACCUAACCCGAUCCUCCCUGUUUUAAUUAACCAGUGACCUCAUUCCGCCUAUAUACACGAACACAA"


def test_a_jump_in_the_numbers_says_where_an_unlisted_gap_is() -> None:
    chain = numbered(LONG[:65] + LONG[71:], [*range(1, 66), *range(72, 77)])
    proposal = propose(chain, LONG)
    assert proposal.runs == (run("A", "1", "65", 1), run("A", "72", "76", 72))
    assert proposal.note == ""


def test_numbers_that_skip_where_the_chain_does_not_are_told() -> None:
    chain = numbered(RECORD, [*range(1, 17), *range(20, 34)])
    proposal = propose(chain, RECORD)
    assert proposal.runs == (run("A", "1", "33", 1),)
    assert "disagree" in proposal.note
    again = numbered(RECORD, [*range(1, 17), *range(1, 15)])
    assert "disagree" in propose(Chain("A", again.residues), RECORD).note


def test_numbers_that_agree_with_the_bases_need_no_note() -> None:
    chain = numbered(RECORD[:10] + RECORD[20:], [*range(1, 11), *range(21, 31)])
    proposal = propose(chain, RECORD)
    assert proposal.runs == (run("A", "1", "10", 1), run("A", "21", "30", 21))
    assert proposal.note == ""


def test_a_jump_far_past_the_record_adds_no_places() -> None:
    chain = numbered(RECORD, [*range(1, 16), *range(10**9 - 15, 10**9)])
    proposal = propose(chain, RECORD)
    assert proposal.runs[0]["start"] == 1 and "disagree" in proposal.note


def test_a_match_that_may_be_chance_is_told() -> None:
    chance = random.Random(77)
    proposed = quiet = 0
    for _ in range(400):
        chain = "".join(chance.choices("ACGU", k=20))
        record = "".join(chance.choices("ACGU", k=2000))
        proposal = propose(numbered(chain, list(range(1, 21))), record)
        proposed += bool(proposal.runs)
        quiet += bool(proposal.runs) and not proposal.note
    assert proposed > 8 and quiet <= 1


def test_nothing_is_proposed_if_what_is_certain_is_too_little() -> None:
    # Only the first four bases have one place, and four are too few in this record.
    chain = "GCUG" + "A" * 9 + "CG"
    proposal = propose(numbered(chain, list(range(1, 16))), "GCUG" + "A" * 8 + "CG")
    assert proposal.runs == () and proposal.ambiguous


def test_a_residue_of_the_polymer_that_cannot_be_read_holds_its_place() -> None:
    residues = rna("A", RECORD)
    residues[11] = R("A", 12, "XYZ", atoms=("P",), hetero=True)
    model = both(residues)
    proposal = propose(chain_of(model), RECORD)
    assert proposal.runs == (run("A", "1", "11", 1), run("A", "13", "30", 13))
    assert proposal.left_out == ("12",)
    runs = list(proposal.runs)
    assert to_positions(runs, model, "A", "1", "30").unmapped_residues == (("A", "12"),)
    assert to_residues(runs, model, 1, 30).unmapped_residues == (("A", "12"),)


def test_protein_residues_without_a_position_are_listed() -> None:
    protein = [R("P", n, "ALA", atoms=("N", "CA", "C")) for n in (1, 2)]
    ion = R("P", 3, "MG", atoms=("MG",), polymer=False)
    model = both([*rna("A", "GC"), *protein, ion])
    answer = to_positions([], model, "P", "1", "3")
    assert answer.unmapped_residues == (("P", "1"), ("P", "2"))


def test_two_copies_of_one_molecule_are_both_mapped() -> None:
    model = both([*rna("A", RECORD), *rna("B", RECORD)])
    runs = [r for chain in model.chains for r in propose(chain, RECORD).runs]
    check(runs, model, 30)
    answer = to_residues(runs, model, 5, 9)
    assert answer.pieces == (Piece("A", "5", "9", 5, 9), Piece("B", "5", "9", 5, 9))
    assert answer.unmapped_positions == ()
    for piece in answer.pieces:
        back = to_positions(runs, model, piece.chain, piece.first, piece.last)
        assert back.pieces == (piece,)
    # A position that only the other copy covers is stepped over in this one.
    part = [run("A", "1", "20", 1), run("B", "1", "4", 1), run("B", "7", "9", 7)]
    asked = to_positions(part, model, "B", "1", "9")
    assert (asked.unmapped_positions, asked.unmapped_by_chain) == (
        (),
        (("B", ((5, 6),)),),
    )
    region = to_residues(part, model, 1, 25)
    assert region.unmapped_residues == (("B", "5"), ("B", "6"))
    assert region.unmapped_positions == ((21, 25),)
    assert region.unmapped_by_chain == (
        ("A", ((21, 25),)),
        ("B", ((5, 6), (10, 25))),
    )


def test_pieces_are_given_chain_by_chain() -> None:
    model = both([*rna("A", "GCAU"), *rna("B", "GCAU")])
    runs = [run("B", "1", "4", 1), run("A", "1", "4", 3)]
    assert [p.chain for p in to_residues(runs, model, 1, 6).pieces] == ["A", "B"]


def test_each_chain_is_told_what_it_lacks_and_all_what_none_has() -> None:
    model = both([*rna("A", RECORD), *rna("B", RECORD), *rna("C", RECORD)])
    runs = [
        run("C", "1", "30", 1),
        run("A", "1", "4", 1),
        run("A", "8", "9", 8),
        run("B", "3", "6", 3),
    ]
    answer = to_residues(runs[1:], model, 1, 12)
    assert answer.unmapped_positions == ((7, 7), (10, 12))
    assert answer.unmapped_by_chain == (
        ("A", ((5, 7), (10, 12))),
        ("B", ((1, 2), (7, 12))),
    )
    assert to_residues(runs[:1], model, 1, 12).unmapped_by_chain == ()
    # A chain of the map that has nothing of the region lacks what the others have.
    assert to_residues(runs, model, 20, 22).unmapped_by_chain == (
        ("A", ((20, 22),)),
        ("B", ((20, 22),)),
    )
    # A lacks 15-19 and B 17-19, and no chain has 17-19: each is told all it lacks.
    holes = [
        run("A", "1", "14", 1),
        run("A", "20", "30", 20),
        run("B", "1", "16", 1),
        run("B", "20", "30", 20),
    ]
    answer = to_residues(holes, model, 1, 30)
    assert answer.unmapped_positions == ((17, 19),)
    assert answer.unmapped_by_chain == (("A", ((15, 19),)), ("B", ((17, 19),)))


ION = R("A", 101, "MG", atoms=("MG",), hetero=True)


def test_an_ion_that_no_ter_sets_apart_holds_no_place() -> None:
    record = LONG
    residues = rna("A", record[9:73], 10)
    proposal = propose(chain_of(one_chain([*residues, ION])), record)
    assert proposal.runs == (run("A", "10", "73", 10),)
    assert proposal.note == "" and proposal.left_out == ("101",)
    ligand = R("A", 102, "ATP", atoms=SUGAR, hetero=True)
    proposal = propose(chain_of(one_chain([*residues, ION, ligand])), record)
    assert proposal.runs == (run("A", "10", "73", 10),)


def test_ions_cost_no_chain_a_residue() -> None:
    chance = random.Random(31)
    ligand = R("A", 102, "ATP", atoms=SUGAR, hetero=True)
    for _ in range(100):
        record = "".join(chance.choices("ACGU", k=76))
        start = chance.randint(1, 15)
        residues = rna("A", record[start - 1 : chance.randint(50, 76)], start)
        plain = propose(chain_of(one_chain(residues)), record)
        for extra in ([ION], [ION, ligand]):
            proposal = propose(chain_of(one_chain([*residues, *extra])), record)
            assert proposal.runs == plain.runs


def test_a_jump_too_wide_to_pad_is_aligned_without(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    chain = numbered(RECORD, [*range(1, 16), *range(9001, 9016)])
    monkeypatch.setattr(modelmap, "MAX_ALIGNMENT", 30 * 10_000)
    record = RECORD + "A" * 9970
    proposal = propose(chain, record)
    assert proposal.matched == 30 and "disagree" in proposal.note


def test_numbers_decide_where_the_bases_fit_as_well_either_way() -> None:
    chain = numbered(RECORD[:10] + RECORD[14:], [*range(1, 11), *range(15, 31)])
    proposal = propose(chain, RECORD)
    assert proposal.runs == (run("A", "1", "10", 1), run("A", "15", "30", 15))
    assert proposal.ambiguous == () and proposal.note == ""


def test_a_star_in_a_record_is_not_a_free_place() -> None:
    proposal = propose(chain_of(one_chain(rna("A", RECORD))), "*" * 40 + RECORD)
    assert proposal.runs == (run("A", "1", "30", 41),)


def test_how_long_a_match_must_be_to_be_more_than_chance() -> None:
    # Ten bases in a thousand: 4 more than the log4 of 10 x 1,000 is not reached.
    chance = random.Random(9)
    record = "".join(chance.choices("ACGU", k=1000))
    for length, noted in ((10, True), (11, False)):
        chain = numbered(record[100 : 100 + length], list(range(1, length + 1)))
        proposal = propose(chain, record)
        assert proposal.runs == (run("A", "1", str(length), 101),)
        assert ("may be chance" in proposal.note) is noted


def test_positions_without_a_record_length_have_a_limit() -> None:
    model = one_chain(rna("A", "GC"))
    far = [run("A", "1", "1", 10**9)]
    assert to_positions(far, model, "A", "1", "1").pieces[0].start == 10**9
    with pytest.raises(ModelFileError, match="leave the record"):
        to_positions([run("A", "1", "1", 10**9 + 1)], model, "A", "1", "1")


BY_SEQUENCE = "by the sequence alone"


def test_a_gap_that_only_the_bases_show_is_said_to_be_so() -> None:
    model = chain_of(one_chain(rna("A", RECORD[:10] + RECORD[13:])))
    proposal = propose(model, RECORD)
    assert len(proposal.runs) == 2
    assert proposal.note == (
        "The map of chain A leaves out positions 11-13 of the record by the sequence "
        "alone: the residue numbers on either side do not fit it."
    )


@pytest.mark.parametrize("shift", [0, -6, 100])
def test_no_such_note_where_the_numbers_show_the_gap(shift: int) -> None:
    numbers = [n + shift for n in [*range(1, 13), *range(16, 31)]]
    proposal = propose(numbered(RECORD[:12] + RECORD[15:], numbers), RECORD)
    assert len(proposal.runs) == 2 and proposal.note == ""
    # A short piece beyond the gap is left out, and its numbers show why.
    numbers = [n + shift for n in [*range(1, 25), 29, 30]]
    proposal = propose(numbered(RECORD[:24] + RECORD[28:], numbers), RECORD)
    assert BY_SEQUENCE not in proposal.note


def test_no_such_note_where_the_missing_residues_are_listed() -> None:
    residues = [*rna("A", RECORD[:12]), *rna("A", RECORD[15:], 16)]
    gone = [Gone("A", n, RECORD[n - 1]) for n in range(13, 16)]
    proposal = propose(chain_of(both(residues, gone)), RECORD)
    assert len(proposal.runs) == 2 and proposal.note == ""


def test_residues_left_over_at_an_end_are_said_to_be_so_by_the_sequence() -> None:
    # Renumbered from 1, with a gap near the end that the bases cannot bridge.
    proposal = propose(chain_of(one_chain(rna("A", RECORD[:24] + "AAA"))), RECORD)
    assert proposal.left_out
    assert "starts or stops at position" in proposal.note
    assert BY_SEQUENCE in proposal.note


def test_every_wrong_pair_of_a_renumbered_chain_with_a_gap_comes_with_a_note() -> None:
    chance = random.Random(5)
    wrong = 0
    for _ in range(150):
        record = "".join(chance.choices("ACGU", k=chance.choice([76, 120])))
        start = chance.randint(1, 19)
        truth = list(range(start, chance.randint(51, len(record)) + 1))
        size = chance.randint(1, 8)
        at = chance.randint(5, len(truth) - size - 5)
        del truth[at : at + size]
        bases = "".join(record[p - 1] for p in truth)
        proposal = propose(chain_of(one_chain(rna("A", bases))), record)
        mapped = {
            number: run_["start"] + number - int(run_["from"])
            for run_ in proposal.runs
            for number in range(int(run_["from"]), int(run_["to"]) + 1)
        }
        if any(truth[number - 1] != place for number, place in mapped.items()):
            wrong += 1
            assert BY_SEQUENCE in proposal.note
    assert wrong


def test_a_map_of_too_many_chains_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    model = both([*rna("A", "G"), *rna("B", "G"), *rna("C", "G")])
    runs = [run(name, "1", "1", 1) for name in "ABC"]
    monkeypatch.setattr(modelmap, "MAX_MAPPED_CHAINS", 3)
    check(runs, model, 1)
    monkeypatch.setattr(modelmap, "MAX_MAPPED_CHAINS", 2)
    with pytest.raises(ModelFileError, match="more than 2 chains"):
        check(runs, model, 1)


def test_a_gap_that_the_numbers_show_is_not_denied_beside_a_differing_base() -> None:
    # One base differs next to the gap and is left out: only that is said.
    bases = RECORD[:10] + RECORD[13:]
    for at, named in ((7, "residues 8, 9 and 10"), (11, "residues 14 and 15")):
        other = "A" if bases[at] != "A" else "C"
        chain = numbered(
            bases[:at] + other + bases[at + 1 :], [*range(1, 11), *range(14, 31)]
        )
        assert propose(chain, RECORD).note == (
            f"The map of chain A leaves out {named} between mapped ones, so check "
            "the positions near them."
        )


def test_a_residue_left_out_between_adjacent_positions_is_named() -> None:
    # One base more than the record has.
    bases = RECORD[:8] + "G" + RECORD[8:]
    proposal = propose(chain_of(one_chain(rna("A", bases))), RECORD)
    assert proposal.left_out == ("9",)
    assert proposal.note == (
        "The map of chain A leaves out residue 9 between mapped ones, so check the "
        "positions near it."
    )


def test_residues_left_over_at_the_start_are_said_to_be_so() -> None:
    proposal = propose(chain_of(one_chain(rna("A", "AAA" + RECORD[6:]))), RECORD)
    assert proposal.left_out
    assert "starts or stops at position" in proposal.note


@pytest.mark.parametrize("bases", [RECORD + "AAA", "AAA" + RECORD])
def test_residues_that_overhang_the_record_get_no_note(bases: str) -> None:
    proposal = propose(chain_of(one_chain(rna("A", bases))), RECORD)
    assert len(proposal.left_out) == 3 and proposal.note == ""


def test_the_alignment_drops_the_free_places_that_would_make_it_too_long(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    sizes = []
    align = modelmap._align

    def seen(chain: str, record: str) -> tuple[dict[int, int], dict[int, int]]:
        sizes.append(len(chain) * len(record))
        return align(chain, record)

    monkeypatch.setattr(modelmap, "_align", seen)
    monkeypatch.setattr(modelmap, "MAX_ALIGNMENT", 30 * 10_000)
    chain = numbered(RECORD, [*range(1, 16), *range(9001, 9016)])
    propose(chain, RECORD + "A" * 9970)
    assert sizes == [30 * 10_000]
