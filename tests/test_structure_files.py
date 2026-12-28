"""Secondary-structure files: each format, each refusal, random structures and hostile
input. All sequences and structures here are invented."""

import random
import time

import pytest

from isd_studio.workspace.structurefiles import (
    MAX_BYTES,
    MAX_ENTRIES,
    MAX_LENGTH,
    MAX_TOTAL_LENGTH,
    StructureEntry,
    StructureError,
    from_dot_bracket,
    read,
)

# The same strings as in apps/desktop/tests/structure-elements.spec.ts, and more that the
# interface's ``pairsOf`` reads the same way. Change both together.
ACCEPTED: list[tuple[str, list[tuple[int, int]]]] = [
    ("", []),
    ("...", []),
    ("()", [(1, 2)]),
    ("(())", [(1, 4), (2, 3)]),
    ("([{<Aa>}])", [(1, 10), (2, 9), (3, 8), (4, 7), (5, 6)]),
    ("([)]", [(1, 3), (2, 4)]),
    ("AB..ab", [(1, 5), (2, 6)]),
    ("Zz", [(1, 2)]),
    ("(.-,)", [(1, 5)]),
]
REFUSED: list[tuple[str, str]] = [
    ("((.)", '"(" at position 1 is never closed.'),
    ("(.))", '")" at position 4 closes a pair that was never opened.'),
    ("(]", '"]" at position 2 closes a pair that was never opened.'),
    ("(*)", '"*" at position 2 is not a sign of dot-bracket notation.'),
    ("aA", '"a" at position 1 closes a pair that was never opened.'),
    ("Aaa", '"a" at position 3 closes a pair that was never opened.'),
    ("[(", '"(" at position 2 is never closed.'),
    (
        "( )",
        "The character U+0020 at position 2 is not a sign of dot-bracket notation.",
    ),
    ("(.&.)", '"&" joins two strands, and a structure here has one.'),
    ("(~)", '"~" at position 2 is not a sign of dot-bracket notation.'),
    ("|", '"|" at position 1 is not a sign of dot-bracket notation.'),
    (
        "()\n",
        "The character U+000A at position 3 is not a sign of dot-bracket notation.",
    ),
    # The design document allows no other character, and neither does the interface.
    ("(_)", '"_" at position 2 is not a sign of dot-bracket notation.'),
    ("(:)", '":" at position 2 is not a sign of dot-bracket notation.'),
]


@pytest.mark.parametrize(("notation", "pairs"), ACCEPTED)
def test_dot_bracket_accepted(notation: str, pairs: list[tuple[int, int]]) -> None:
    entry = from_dot_bracket(notation)
    assert entry == StructureEntry("", "", len(notation), tuple(pairs))


@pytest.mark.parametrize(("notation", "sentence"), REFUSED)
def test_dot_bracket_refused(notation: str, sentence: str) -> None:
    with pytest.raises(StructureError) as refused:
        from_dot_bracket(notation)
    assert str(refused.value) == sentence


def test_dot_bracket_with_the_sequence_of_a_column() -> None:
    assert from_dot_bracket("(.)", "GaC") == StructureEntry("", "GaC", 3, ((1, 3),))
    with pytest.raises(StructureError) as refused:
        from_dot_bracket("(.)", "GACU")
    assert str(refused.value) == (
        "The structure has 3 positions and the sequence has 4."
    )


def read_text(text: str, suffix: str) -> list[StructureEntry]:
    return read(text.encode(), suffix)


HAIRPIN = ((1, 7), (2, 6))


def test_dbn_plain_named_and_without_sequence() -> None:
    plain = StructureEntry("", "GGAAACC", 7, HAIRPIN)
    assert read_text("GGAAACC\n((...))\n", ".dbn") == [plain]
    named = StructureEntry("one hairpin", "GGAAACC", 7, HAIRPIN)
    assert read_text(">one hairpin\nGGAAACC\n((...))", ".DBN") == [named]
    assert read_text("((...))", ".dbn") == [StructureEntry("", "", 7, HAIRPIN)]
    assert read_text(">x\n((...))\n", ".dbn") == [StructureEntry("x", "", 7, HAIRPIN)]


@pytest.mark.parametrize("energy", [" (-1.20)", " ( -1.20)", "  (  0.00)", "\t(-12)"])
def test_dbn_energy_after_the_structure(energy: str) -> None:
    assert read_text(f"GGAAACC\n((...)){energy}\n", ".dbn")[0].pairs == HAIRPIN


def test_dbn_several_entries() -> None:
    wanted = [
        StructureEntry("a", "GGAAACC", 7, HAIRPIN),
        StructureEntry("b", "GAC", 3, ((1, 3),)),
    ]
    assert read_text(">a\nGGAAACC\n((...))\n\n>b\nGAC\n(.)\n", ".dbn") == wanted
    # RNAfold's output for sequences without names: the energy ends each.
    unnamed = read_text("GGAAACC\n((...)) (-1.20)\nGAC\n(.) ( 0.00)\n", ".dbn")
    assert [(e.sequence, e.pairs) for e in unnamed] == [
        ("GGAAACC", HAIRPIN),
        ("GAC", ((1, 3),)),
    ]


def test_dbn_comments_as_bprna_writes_them() -> None:
    text = (
        "#Name: invented_1\n#Length:  7\n#PageNumber: 1\nGGAAACC\n((...))\n"
        "#Name: invented_2\n#Length:  3\n# a note\nGAC\n(.)\n"
    )
    assert [(e.name, e.sequence) for e in read_text(text, ".dbn")] == [
        ("invented_1", "GGAAACC"),
        ("invented_2", "GAC"),
    ]
    # A header line is the name, whatever a comment says.
    assert read_text(">mine\n#Name: other\n()\n", ".dbn")[0].name == "mine"


def test_dbn_wrapped_lines_windows_ends_and_byte_order_mark() -> None:
    data = "\ufeff>w  \r\nGGA\r\nAAC\r\nC  \r\n\r\n((.\r\n..)\r\n)\t\r\n".encode()
    assert read(data, ".dbn") == [StructureEntry("w", "GGAAACC", 7, HAIRPIN)]
    assert read(data.replace(b"\r\n", b"\r"), ".dbn")[0].pairs == HAIRPIN


def test_dbn_letters_and_gaps_are_told_from_the_sequence_by_length() -> None:
    # A wrapped line of the structure holds only letters, or only "-".
    entry = read_text("GG-C\nCAUU\nAA..\naa--\n", ".dbn")[0]
    assert (entry.sequence, entry.pairs) == ("GG-CCAUU", ((1, 6), (2, 5)))
    entry = read_text("ACGUAC\nAA\n--\naa\n", ".dbn")[0]
    assert (entry.sequence, entry.pairs) == ("ACGUAC", ((1, 6), (2, 5)))


def ct_row(index: int, base: str, partner: int, natural: int | None = None) -> str:
    natural = index if natural is None else natural
    return f"{index} {base} {index - 1} {index + 1} {partner} {natural}\n"


def ct_rows(sequence: str, partners: list[int]) -> str:
    return "".join(
        ct_row(i, base, partner)
        for i, (base, partner) in enumerate(zip(sequence, partners, strict=True), 1)
    )


HAIRPIN_ROWS = ct_rows("GGAAACC", [7, 6, 0, 0, 0, 2, 1])


@pytest.mark.parametrize(
    ("title", "name"),
    [
        ("7  ENERGY = -20.1  an invented one", "an invented one"),
        ("  7 dG = -20.1 [initially -22.0] an invented one", "an invented one"),
        ("7 dG = -20.1", ""),
        ("7\tan invented one", "an invented one"),
        ("7", ""),
    ],
)
def test_ct_title_lines(title: str, name: str) -> None:
    entries = read_text(f"{title}\n{HAIRPIN_ROWS}", ".ct")
    assert entries == [StructureEntry(name, "GGAAACC", 7, HAIRPIN)]


def test_ct_several_structures_white_space_and_neighbours() -> None:
    circular = "3 ring\r\n1\tG  3\t2   3\t1\r\n\r\n2 A 0 0 0 2\r\n3 C 9 1 1 3\r\n"
    data = f"\ufeff7 first\n{HAIRPIN_ROWS}\n{circular}".encode()
    assert read(data, ".ct") == [
        StructureEntry("first", "GGAAACC", 7, HAIRPIN),
        StructureEntry("ring", "GAC", 3, ((1, 3),)),
    ]


def test_ct_rows_of_eight_columns() -> None:
    eight = "".join(f"{row} 0 x\n" for row in HAIRPIN_ROWS.splitlines())
    wanted = StructureEntry("", "GGAAACC", 7, HAIRPIN)
    # One structure of each width, and the number of columns starts anew with each.
    text = f"7\n{eight}7\n{HAIRPIN_ROWS}7\n{eight}"
    assert read_text(text, ".ct") == [wanted] * 3


def test_ct_natural_numbering() -> None:
    rows = ct_row(1, "G", 3, -1) + ct_row(2, "A", 0, 0) + ct_row(3, "C", 1, 5)
    assert read_text(f"3\n{rows}", ".ct")[0].numbering == (-1, 0, 5)


BPSEQ = "".join(
    f"{i} {base} {partner}\n"
    for i, (base, partner) in enumerate(
        zip("GGAAACC", [7, 6, 0, 0, 0, 2, 1], strict=True), 1
    )
)


def test_bpseq_with_headers() -> None:
    wanted = [StructureEntry("", "GGAAACC", 7, HAIRPIN)]
    assert read_text(BPSEQ, ".bpseq") == wanted
    header = (
        "Filename: invented.bpseq\nOrganism: none\n"
        "Citation and related information available at nowhere\n\n"
    )
    assert read_text(header + BPSEQ, ".bpseq") == wanted
    data = ("\ufeff#Name: n\n# more\n" + BPSEQ.replace(" ", " \t ")).encode()
    assert read(data.replace(b"\n", b" \r\n"), ".bpseq") == [
        StructureEntry("n", "GGAAACC", 7, HAIRPIN)
    ]


def test_a_long_name_is_cut() -> None:
    assert len(read_text(f">{'n' * 1000}\n()\n", ".dbn")[0].name) == 200


MORE_TEXT = (
    "there is a space with more text after it, where a line holds only a sequence, "
    "or a structure and its energy in round brackets."
)
TWO = '"&" joins two strands, and a structure here has one.'


def not_a_sign(line: int, sign: str, place: int) -> str:
    return (
        f"Entry 1, line {line}: {sign} at place {place} of the line is neither a sign "
        "of dot-bracket notation nor part of a sequence."
    )


def second_line(entry: int, line: int) -> str:
    return (
        f"Entry {entry}, line {line}: a second line of structure and no sequence, so "
        "it cannot be told whether this is one structure or two."
    )


@pytest.mark.parametrize(
    ("suffix", "text", "sentence"),
    [
        (".txt", "()", "A structure file ends in .dbn, .ct or .bpseq."),
        (".dbn", "", "The file has no structure."),
        (".dbn", "\n# only a comment\n", "The file has no structure."),
        (".ct", " \n", "The file has no structure."),
        # No space before it, so it is not an energy.
        (
            ".dbn",
            "(.)(1)\n",
            not_a_sign(1, '"1"', 5),
        ),
        (".bpseq", "Organism: none\n", "The file has no structure."),
        (".dbn", ">a\n>b\n()\n", "Entry 1, line 1: the entry has no structure."),
        (".dbn", "()\n>b\n", "Entry 2, line 2: the entry has no structure."),
        (
            ".dbn",
            ">a\nGGAAACC\n",
            "Entry 1, line 1: the entry has a sequence and no structure.",
        ),
        (
            ".dbn",
            ">a\nGGAA\nACC\n((..))\n",
            (
                "Entry 1, line 4: the sequence has 7 positions and the structure after it "
                "has 6."
            ),
        ),
        (
            ".dbn",
            "()\n>b\nGAC\n((.\n..))\n",
            (
                "Entry 2, line 4: the sequence has 3 positions and the structure after it "
                "has 7."
            ),
        ),
        (
            ".dbn",
            ">a\nGACGACGA\n((.\n.))\n.)\n",
            'Entry 1, line 5: ")" at position 8 closes a pair that was never opened.',
        ),
        (
            ".dbn",
            "GACGAC\n..(\n...\n",
            'Entry 1, line 2: "(" at position 3 is never closed.',
        ),
        (
            ".dbn",
            ">a\n()\n>b\n(x)\n",
            'Entry 2, line 4: "x" at position 2 closes a pair that was never opened.',
        ),
        (
            ".dbn",
            "(.) (low)\n",
            f"Entry 1, line 1: {MORE_TEXT}",
        ),
        (
            ".ct",
            "seven\n",
            ("Structure 1, line 1: a title line begins with the number of bases."),
        ),
        (
            ".ct",
            "0 none\n",
            ("Structure 1, line 1: the title says that there are no bases."),
        ),
        (
            ".ct",
            "10000000 big\n1 G 0 2 0 1\n",
            "Structure 1, line 1: the structure has more than 100,000 positions.",
        ),
        (
            ".ct",
            "9" * 5000 + "\n",
            "Structure 1, line 1: the structure has more than 100,000 positions.",
        ),
        (
            ".ct",
            "3\n1 G 0 2 0 1\n2 A 1 3 0 2\n",
            "Structure 1, line 1: the title says 3 bases and 2 rows follow it.",
        ),
        (
            ".ct",
            f"6\n{HAIRPIN_ROWS}",
            (
                "Structure 1, line 2: position 1 is paired with position 7, and there are "
                "only positions 1 to 6."
            ),
        ),
        (
            ".ct",
            "1\n1 G 0 2 0 1\n2 A 1 3 0 2\n",
            (
                "Structure 1, line 3: there are more rows than the 1 bases that the title "
                "says."
            ),
        ),
        (
            ".ct",
            "1\n1 G 0 0 0\n",
            "Structure 1, line 2: the row has 5 columns where a CT row has 6 or 8.",
        ),
        (
            ".ct",
            "1\n1 G 0 0 0 1 7\n",
            "Structure 1, line 2: the row has 7 columns where a CT row has 6 or 8.",
        ),
        (
            ".ct",
            "1\n1 G 0 0 0 1 7 8 9\n",
            (
                "Structure 1, line 2: the row has more than 8 columns where a CT row "
                "has 6 or 8."
            ),
        ),
        (
            ".ct",
            "2\n1 G 0 0 0 1\n2 C 0 0 0 2 1 0\n",
            "Structure 1, line 3: the row has 8 columns where the rows before it have 6.",
        ),
        (
            ".ct",
            "2\n1 G 0 0 0 1 0 0\n2 C 0 0 0 2\n",
            "Structure 1, line 3: the row has 6 columns where the rows before it have 8.",
        ),
        (
            ".ct",
            "1\n1 G 0 0 0 1 0 0\n2 A 0 0 0 2 0 0\n",
            (
                "Structure 1, line 3: there are more rows than the 1 bases that the "
                "title says."
            ),
        ),
        (
            ".ct",
            "1\n1 G 0 0 0 1\n2\n1 G 0 0 0 1\n3 A 0 0 0 2\n",
            "Structure 2, line 5: the row has index 3 where 2 comes next.",
        ),
        (
            ".ct",
            "2\n1 G 0 0 0 1\n1 A 0 0 0 2\n",
            "Structure 1, line 3: the row has index 1 where 2 comes next.",
        ),
        (
            ".ct",
            "1\nx G 0 0 0 1\n",
            "Structure 1, line 2: the index is not a number that can be read.",
        ),
        (
            ".ct",
            "1\n1 G 0 0 x 1\n",
            "Structure 1, line 2: the partner is not a number that can be read.",
        ),
        (
            ".ct",
            "1\n1 G 0 0 0 " + "1" * 5000 + "\n",
            "Structure 1, line 2: the natural number is not a number that can be read.",
        ),
        (
            ".ct",
            "1\n1 GA 0 0 0 1\n",
            'Structure 1, line 2: the base is not a letter or "-".',
        ),
        (
            ".ct",
            "1\n1 \x00 0 0 0 1\n",
            'Structure 1, line 2: the base is not a letter or "-".',
        ),
        (
            ".bpseq",
            "1 G 1\n",
            "Entry 1, line 1: position 1 is paired with itself.",
        ),
        (
            ".bpseq",
            "1 G -1\n",
            (
                "Entry 1, line 1: position 1 is paired with position -1, and there are only "
                "positions 1 to 1."
            ),
        ),
        (
            ".bpseq",
            "1 G 2\n2 C 0\n",
            (
                "Entry 1, line 1: position 1 is paired with position 2, but position 2 is "
                "unpaired."
            ),
        ),
        (
            ".bpseq",
            "# c\n1 G 3\n2 G 3\n3 C 2\n",
            (
                "Entry 1, line 2: position 1 is paired with position 3, but position 3 is "
                "paired with position 2."
            ),
        ),
        (
            ".bpseq",
            "1 G 0\n3 C 0\n",
            "Entry 1, line 2: the row has index 3 where 2 comes next.",
        ),
        (
            ".bpseq",
            "1 G 0\n2 C 0\n1 G 0\n",
            "Entry 1, line 3: the row has index 1 where 3 comes next.",
        ),
        (
            ".bpseq",
            "2 C 0\n",
            "Entry 1, line 1: the row has index 2 where 1 comes next.",
        ),
        (
            ".bpseq",
            "1 G 0\nthe end of the file\n",
            "Entry 1, line 2: the row has more than 3 columns where a BPSEQ row has 3.",
        ),
        (
            ".bpseq",
            "1 G 0\n2 C\n",
            "Entry 1, line 2: the row has 2 columns where a BPSEQ row has 3.",
        ),
        (
            ".bpseq",
            "1 G 0\n2 C x\n",
            "Entry 1, line 2: the partner is not a number that can be read.",
        ),
    ],
)
def test_refusals(suffix: str, text: str, sentence: str) -> None:
    with pytest.raises(StructureError) as refused:
        read_text(text, suffix)
    assert str(refused.value) == sentence


@pytest.mark.parametrize(
    ("text", "sentence"),
    [
        ("GGCC&GGCC\n((((&))))\n", f"Entry 1, line 1: {TWO}"),
        (">a\nGGCCGGCC\n((((&))))\n", f"Entry 1, line 3: {TWO}"),
        ("GGCC1GGCC\n((((.))))\n", not_a_sign(1, '"1"', 5)),
        ("ggcc1ggcc\n((((.))))\n", not_a_sign(1, '"1"', 5)),
        ("ggcc*ggcc\n((((.)))) (-1.0)\n", not_a_sign(1, '"*"', 5)),
        ("GGCC\ngg1cc\n((((.\n))))\n", not_a_sign(2, '"1"', 3)),
        ("((((\nAA1aa\n", not_a_sign(2, '"1"', 3)),
        ("((((1))))\n", not_a_sign(1, '"1"', 5)),
        ("GGCC GGCC\n((((.))))\n", f"Entry 1, line 1: {MORE_TEXT}"),
        # As RNAsubopt, CentroidFold and "RNAfold -p" write.
        ("GGGAAACCC -520 100\n(((...))) -5.20\n", f"Entry 1, line 1: {MORE_TEXT}"),
        ("GGGAAACCC\n(((...))) -5.20\n", f"Entry 1, line 2: {MORE_TEXT}"),
        ("GAC\n(.) (g=1,th=0.5,e=-5.4)\n", f"Entry 1, line 2: {MORE_TEXT}"),
        ("GAC\n{,} [ -5.62]\n", f"Entry 1, line 2: {MORE_TEXT}"),
        ("GAC\n(.) [-1.5]\n", f"Entry 1, line 2: {MORE_TEXT}"),
        ("GAC\n(.) {0.00 d=0.00}\n", f"Entry 1, line 2: {MORE_TEXT}"),
        ("GAC\n(.) (-\u0661)\n", f"Entry 1, line 2: {MORE_TEXT}"),
        # Without a sequence, one line of structure.
        ("((((....))))\n.(((....))).\n", second_line(1, 2)),
        (">x\n((((....))))\n\n# note\n.(((....))).\n", second_line(1, 5)),
        ("------\n((..))\n", second_line(1, 2)),
        ("--\n--\n(())\n", second_line(1, 2)),
        ("ggcc.ggcc\n((((.))))\n", second_line(1, 2)),
        (">a\n()\n>b\n(.\n.)\n", second_line(2, 5)),
        # The first half is dashes, and the letters come after it.
        ("----\nAAaa\n", second_line(1, 2)),
        # Not an energy: the brackets are not its own.
        ("GAC\n(.) (-1.5]\n", f"Entry 1, line 2: {MORE_TEXT}"),
        ("GAC\n(.) (12\n", f"Entry 1, line 2: {MORE_TEXT}"),
    ],
)
def test_refusals_of_dot_bracket_lines(text: str, sentence: str) -> None:
    with pytest.raises(StructureError) as refused:
        read_text(text, ".dbn")
    assert str(refused.value) == sentence


def test_two_strands_in_a_column() -> None:
    with pytest.raises(StructureError) as refused:
        from_dot_bracket("((((&))))", "GGCC&GGCC")
    assert str(refused.value) == TWO


def test_a_structure_that_is_mostly_letters_is_still_read() -> None:
    assert read_text("AAAA.aaaa\n", ".dbn")[0].pairs == (
        (1, 9),
        (2, 8),
        (3, 7),
        (4, 6),
    )


def test_not_utf8() -> None:
    for data in (b"()\n\xff\n", b"\xef\xbb\xbf()\n\xff\n"):
        with pytest.raises(StructureError) as refused:
            read(data, ".dbn")
        assert str(refused.value) == "Line 2 of the file is not UTF-8 text."


def test_adjacent_positions_may_pair_in_every_format() -> None:
    assert read_text("()", ".dbn")[0].pairs == ((1, 2),)
    assert read_text("2\n1 G 0 2 2 1\n2 C 1 0 1 2\n", ".ct")[0].pairs == ((1, 2),)
    assert read_text("1 G 2\n2 C 1\n", ".bpseq")[0].pairs == ((1, 2),)


def write_dbn(sequence: str, partner: list[int], width: int) -> str:
    """Each pair takes the first kind of bracket in which it crosses nothing open."""
    kinds = ["()", "[]", "{}", "<>"] + [
        chr(c) + chr(c + 32) for c in range(ord("A"), ord("Z") + 1)
    ]
    signs = ["."] * len(partner)
    stacks: list[list[int]] = [[] for _ in kinds]
    for i, j in enumerate(partner, 1):
        if j > i:
            kind = next(k for k, s in enumerate(stacks) if not s or s[-1] > j)
            stacks[kind].append(j)
            signs[i - 1], signs[j - 1] = kinds[kind][0], kinds[kind][1]
    lines = [
        text[at : at + width]
        for text in (sequence, "".join(signs))
        for at in range(0, len(text), width)
    ]
    return "\n".join(lines) + "\n"


def random_partner(rng: random.Random, length: int) -> list[int]:
    """Helices placed anywhere free, so that they often cross."""
    partner = [0] * length
    for _ in range(rng.randrange(0, 12)):
        size = rng.randrange(1, 6)
        i, j = sorted((rng.randrange(length), rng.randrange(length)))
        if j - i < 2 * size - 1:
            continue
        ends = [(i + step, j - step) for step in range(size)]
        if all(not partner[a] and not partner[b] for a, b in ends):
            for a, b in ends:
                partner[a], partner[b] = b + 1, a + 1
    return partner


def test_random_structures_round_trip_in_every_format() -> None:
    rng = random.Random(9)
    crossed = 0
    for _ in range(400):
        length = rng.randrange(1, 120)
        sequence = "".join(rng.choice("ACGU") for _ in range(length))
        partner = random_partner(rng, length)
        pairs = tuple((i, j) for i, j in enumerate(partner, 1) if j > i)
        crossed += any(a < c < b < d for a, b in pairs for c, d in pairs)
        wanted = StructureEntry("r", sequence, length, pairs)
        width = rng.randrange(20, 80)
        dbn = write_dbn(sequence, partner, width)
        assert read_text(">r\n" + dbn, ".dbn") == [wanted]
        ct = f"{length} dG = -1.0 r\n" + ct_rows(sequence, partner)
        assert read_text(ct + ct, ".ct") == [wanted, wanted]
        bpseq = "".join(
            f"{i} {b} {p}\n"
            for i, (b, p) in enumerate(zip(sequence, partner, strict=True), 1)
        )
        assert read_text("#Name: r\n" + bpseq, ".bpseq") == [wanted]
    assert crossed > 100


def outcome(data: bytes, suffix: str) -> str:
    """How a hostile input ends, within a time that a slow machine holds."""
    start = time.monotonic()
    try:
        entries = read(data, suffix)
        result = f"{len(entries)} read"
    except StructureError as error:
        result = str(error)
    assert time.monotonic() - start < 20
    assert "\n" not in result and len(result) < 200
    return result


def test_hostile_sizes() -> None:
    assert outcome(b"." * (MAX_BYTES + 1), ".dbn") == (
        "The file is larger than 8 MiB, the most that is read as a structure."
    )
    assert outcome(b"\n" * MAX_BYTES, ".dbn") == "The file has no structure."
    assert outcome(b"(" * MAX_BYTES, ".dbn") == (
        "Entry 1, line 1: the entry has more than 100,000 positions."
    )
    assert outcome(b"(\n" * (MAX_BYTES // 2), ".dbn") == (
        "Entry 1, line 200001: the entry has more than 100,000 positions."
    )
    assert outcome(b"." * (MAX_LENGTH + 1), ".dbn") == (
        "Entry 1, line 1: the structure has more than 100,000 positions."
    )
    deep = b"(" * (MAX_LENGTH // 2) + b")" * (MAX_LENGTH // 2)
    assert outcome(deep, ".dbn") == "1 read"
    assert outcome(b"A" * MAX_LENGTH + b"\n" + deep, ".dbn") == "1 read"
    assert outcome(b"1 " * (MAX_BYTES // 2), ".ct").startswith("Structure 1")
    assert outcome(b"1\n" + b"1 " * 1_000_000, ".ct") == (
        "Structure 1, line 2: the row has more than 8 columns where a CT row has 6 or 8."
    )
    assert outcome(b"1 " * (MAX_BYTES // 2), ".bpseq") == "The file has no structure."
    assert outcome(b"100000 (\n" + b"x" * 1_000_000, ".ct").startswith("Structure 1")
    assert outcome(b"(" + b" " * 1_000_000 + b"(1)", ".dbn") == (
        'Entry 1, line 1: "(" at position 1 is never closed.'
    )
    rows = "".join(f"{i} A 0\n" for i in range(1, MAX_LENGTH + 2))
    assert outcome(rows.encode(), ".bpseq") == (
        "Entry 1, line 100001: the structure has more than 100,000 positions."
    )


def test_hostile_numbers_of_entries() -> None:
    assert outcome(b">\n.\n" * MAX_ENTRIES, ".dbn") == "10000 read"
    too_many = "The file has more than 10,000 entries."
    assert outcome(b">\n.\n" * (MAX_ENTRIES + 1), ".dbn") == too_many
    assert outcome(b"1\n1 A 0 0 0 1\n" * (MAX_ENTRIES + 1), ".ct") == too_many
    full = b">\n" + b"." * MAX_LENGTH + b"\n"
    count = MAX_TOTAL_LENGTH // MAX_LENGTH
    assert outcome(full * count, ".dbn") == "10 read"
    assert outcome(full * count + b">\n.\n", ".dbn") == (
        "The structures in the file have more than 1,000,000 positions together."
    )


def test_the_limit_of_a_dataset_column() -> None:
    assert from_dot_bracket("." * MAX_LENGTH).length == MAX_LENGTH
    with pytest.raises(StructureError) as refused:
        from_dot_bracket("." * (MAX_LENGTH + 1))
    assert str(refused.value) == "The structure has more than 100,000 positions."


def test_dashes_alone_are_a_structure_and_no_sequence() -> None:
    assert read_text("------\n", ".dbn") == [StructureEntry("", "", 6, ())]


@pytest.mark.parametrize(
    ("suffix", "text"),
    [
        (".dbn", "gGtTuAc\n((...))\n"),
        (".ct", "7\n" + ct_rows("gGtTuAc", [7, 6, 0, 0, 0, 2, 1])),
        (".bpseq", "1 g 7\n2 G 6\n3 t 0\n4 T 0\n5 u 0\n6 A 2\n7 c 1\n"),
    ],
)
def test_the_sequence_is_as_written(suffix: str, text: str) -> None:
    assert read_text(text, suffix)[0].sequence == "gGtTuAc"


def test_a_name_in_a_comment_is_of_one_entry_and_the_first_one_counts() -> None:
    text = "#Name: a\nGAC\n(.) (0)\nGAC\n(.)\n>b\n()\n>c\n()\n"
    assert [e.name for e in read_text(text, ".dbn")] == ["a", "", "b", "c"]
    bpseq = "#Name: first\n#Name: second\n1 G 0\n#Name: later\n2 C 0\n"
    assert read_text(bpseq, ".bpseq")[0].name == "first"
    assert read_text("1 G 0\n#Name: later\n", ".bpseq")[0].name == ""


def test_every_name_is_cut() -> None:
    long = "n" * 1000
    for suffix, text in [
        (".dbn", f"#Name: {long}\n()\n"),
        (".bpseq", f"#Name: {long}\n1 G 0\n"),
        (".ct", f"1 {long}\n1 G 0 0 0 1\n"),
        (".ct", f"1 dG = -1.0 {long}\n1 G 0 0 0 1\n"),
    ]:
        assert read_text(text, suffix)[0].name == "n" * 200


def test_ct_comment_lines_and_the_other_spelling_of_energy() -> None:
    text = "# a\n1 Energy = -1.0 x\n# b\n1 G 0 0 0 1\n# c\n"
    assert read_text(text, ".ct") == [StructureEntry("x", "G", 1, ())]


@pytest.mark.parametrize(
    ("suffix", "text", "sentence"),
    [
        (
            ".ct",
            "\u0661\n1 G 0 0 0 1\n",
            "Structure 1, line 1: a title line begins with the number of bases.",
        ),
        (
            ".ct",
            "1\n\u0661 G 0 0 0 1\n",
            "Structure 1, line 2: the index is not a number that can be read.",
        ),
        (
            ".bpseq",
            "1 G 0\n2 C \u0660\n",
            "Entry 1, line 2: the partner is not a number that can be read.",
        ),
        (
            ".ct",
            "1\n1 * 0 0 0 1\n",
            'Structure 1, line 2: the base is not a letter or "-".',
        ),
        (
            ".ct",
            "1\n1 \u00e9 0 0 0 1\n",
            'Structure 1, line 2: the base is not a letter or "-".',
        ),
        (".bpseq", "1 7 0\n", 'Entry 1, line 1: the base is not a letter or "-".'),
    ],
)
def test_other_digits_and_bases_are_refused(
    suffix: str, text: str, sentence: str
) -> None:
    with pytest.raises(StructureError) as refused:
        read_text(text, suffix)
    assert str(refused.value) == sentence


def test_a_dash_is_a_base_and_the_columns_not_read_hold_anything() -> None:
    assert read_text("1\n1 - x y 0 1\n", ".ct")[0].sequence == "-"
    assert read_text("1 - 0\n", ".bpseq")[0].sequence == "-"


@pytest.mark.parametrize(
    "title", ["3", "3 a name", "3 name", "3 dG = -1.0", "3 dG = -1.0 one two", "9"]
)
def test_ct_a_title_before_all_the_rows(title: str) -> None:
    rows = ct_row(1, "G", 0) + ct_row(2, "C", 0)
    with pytest.raises(StructureError) as refused:
        read_text(f"3\n{rows}{title}\n{rows}", ".ct")
    assert str(refused.value) == (
        "Structure 1, line 1: the title says 3 bases and 2 rows follow it."
    )


def test_ct_a_line_of_words_is_no_title() -> None:
    with pytest.raises(StructureError) as refused:
        read_text("2\n1 G 0 0 0 1\nend of data\n", ".ct")
    assert str(refused.value) == (
        "Structure 1, line 3: the row has 3 columns where a CT row has 6 or 8."
    )


def test_an_invisible_character_is_named_and_not_quoted() -> None:
    with pytest.raises(StructureError) as refused:
        from_dot_bracket("\u202e")
    assert str(refused.value) == (
        "The character U+202E at position 1 is not a sign of dot-bracket notation."
    )


def test_the_line_of_bytes_that_are_not_utf8_with_any_line_end() -> None:
    for end in (b"\n", b"\r\n", b"\r"):
        with pytest.raises(StructureError) as refused:
            read(b"()" + end + b"()" + end + b"\xff", ".dbn")
        assert str(refused.value) == "Line 3 of the file is not UTF-8 text."
