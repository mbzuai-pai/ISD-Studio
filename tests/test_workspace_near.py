"""How two names are compared, where nothing has the name that was typed."""

import random
from functools import cache

import pytest

from isd_studio.workspace import near


@pytest.mark.parametrize(
    ("name", "bare"),
    [
        ("RNA-013", "rna-13"),
        ("RNA-000", "rna-0"),
        ("a007b00c0100", "a7b0c100"),
        # behind a decimal point or comma, zeros count
        ("v1.05", "v1.05"),
        ("1,050", "1,050"),
        ("v01.005", "v1.005"),
        ("RNA.013", "rna.13"),
        ("Gène-7", "gene-7"),
        ("Ge\u0300ne-07", "gene-7"),
        ("Straße", "strasse"),
        ("样本-007", "样本-7"),
        # compatibility forms, and every digit as its ASCII one
        ("ＲＮＡ－０１３", "rna-13"),
        ("x\u0661\u0665", "x15"),
        ("m² H₂O", "m2 h2o"),
        ("ℬ-①", "b-1"),
        # put together again, as Hangul is written
        ("한글", "한글"),
        ("\u0301\u0302", ""),
        # every dash and prime alike
        ("a\u2011b\u2013c\u2212d", "a-b-c-d"),
        ("5\u2019\u2032", "5''"),
    ],
)
def test_a_name_is_compared_without_capitals_accents_and_leading_zeros(
    name: str, bare: str
) -> None:
    assert near.bare(name) == bare


def slips(one: str, other: str) -> int:
    """The same count as ``near`` makes, by the whole table."""
    table = [
        [i + j if not i * j else 0 for j in range(len(other) + 1)]
        for i in range(len(one) + 1)
    ]
    for i in range(1, len(one) + 1):
        for j in range(1, len(other) + 1):
            table[i][j] = min(
                table[i - 1][j] + 1,
                table[i][j - 1] + 1,
                table[i - 1][j - 1] + (one[i - 1] != other[j - 1]),
            )
            if (
                i > 1
                and j > 1
                and one[i - 1] == other[j - 2]
                and one[i - 2] == other[j - 1]
            ):
                table[i][j] = min(table[i][j], table[i - 2][j - 2] + 1)
    return table[-1][-1]


def test_the_slips_are_counted_as_far_as_they_are_forgiven() -> None:
    rng = random.Random(4)
    found = 0
    for _ in range(20_000):
        one = "".join(rng.choices("abc-", k=rng.randint(0, 13)))
        other = list(one)
        for _ in range(rng.randint(0, 3)):  # longer as often as shorter
            if rng.random() < 0.5:
                other.insert(rng.randint(0, len(other)), rng.choice("abc-"))
            if rng.random() < 0.5 and other:
                del other[rng.randrange(len(other))]
        name = "".join(other)
        most = rng.randint(0, 3)
        apart = slips(one, name)
        assert near._slips(one, name, most) == min(apart, most + 1), (one, name, most)
        found += 0 < apart <= most
    assert found > 1000


@pytest.mark.parametrize(
    ("name", "without"),
    [
        ("clone 7 of_plate.b", "clone7ofplateb"),
        ("s-1", "s1"),
        ("样本-7", "样本7"),
        ("a - b", "ab"),
        # a sign: at the end, and as a minus before a number
        ("sirna-", "sirna-"),
        ("cd4+cd8-", "cd4+cd8-"),
        ("at -80", "at-80"),
        ("-80", "-80"),
        ("a+b", "a+b"),
        ("cd4- cells", "cd4-cells"),
        ("1e-5", "1e-5"),
        ("lane1e-mix", "lane1emix"),
        ("-gfp", "-gfp"),
        ("hela -rt", "hela-rt"),
        ("dox/-dox", "dox/-dox"),
    ],
)
def test_separators_cost_nothing_and_signs_are_not_separators(
    name: str, without: str
) -> None:
    assert near.joined(name) == without


# Names of one series, or of two things: neither is ever offered for the other.
NEVER = [
    ("tRNA-Ala-AGC-1-1", "tRNA-Ala-TGC-1-1"),
    ("p.Gly12Asp", "p.Gly12Asn"),
    ("KRAS-G12C", "NRAS-G12C"),
    ("Bcl-xL", "Bcl-xS"),
    ("HEK293T-WT", "HEK293T-KO"),
    ("siRNA-1", "shRNA-1"),
    ("spliced-RNA", "unspliced-RNA"),
    ("2026-Jun-05", "2026-Jul-05"),
    ("lr1e-5", "lr1e5"),
    ("CD4 cells", "CD4- cells"),
    # a part's first letter, a short part, and a part of bases
    ("riboswitch", "iboswitch"),
    ("day-14-liver", "day-14-river"),
    ("lung-atlas", "long-atlas"),
    ("p.Val600Glu", "p.Val600Gly"),
    ("primer-ACGTACG", "primer-ACGACG"),
    # a part, or a chunk of one, added or left out
    ("HEK293T-control", "HEK293T-control-WT"),
    ("sample", "sample e"),
    ("control", "controlko"),
    ("untreated", "treated"),
    ("hyperoxia", "hypoxia"),
    # parts that capitals begin
    ("plateB", "plateC"),
    ("plate", "plateB"),
    ("PolII", "PolIII"),
    ("polii", "PolIII"),
    ("sgControl", "shControl"),
    ("CRISPRi", "CRISPRa"),
    ("PCRProduct", "PCRroduct"),
    # what tells a series apart
    ("let-7a", "let-7b"),
    ("RNA-A12C", "RNA-A12G"),
    ("plate B", "plate C"),
    ("plate-A-B", "plate-B-A"),
    ("siRNA-", "siRNA+"),
    ("siRNA", "siRNA-"),
    ("CD4-/CD8+", "CD4/CD8+"),
    ("HOXA1", "HOXB1"),
    ("abcdefg1", "abcdefh1"),
    ("abcdefg1", "abcdef1"),
    ("type II cells", "type III cells"),
    ("type V cells", "type VI cells"),
    ("IFN-α", "IFN-β"),
    ("IFNα", "IFNβ"),
    ("interferonα", "interferonβ"),
    ("interferon", "interferonγ"),
    ("第一批次处理样本", "第二批次处理样本"),
    ("第一批样本", "第二批样本"),
    ("处理组样本甲", "处理组样本乙"),
    ("样本处理", "样本处理A"),
    ("plate А", "plate Б"),
    ("plate-15", "plate-１３"),
    # a letter more or less in a short part
    ("DMS-rep1", "DMSO-rep1"),
    ("mRNA-1", "miRNA-1"),
    ("snRNA", "snoRNA"),
    ("MYC", "MYCN"),
    ("trnM", "trnfM"),
    ("primer-ACGTN", "primer-ACGTNN"),  # N is any base
    ("primer-ACGUA", "primer-ACGUAR"),  # a sequence takes no letter from a longer part
    # two slips side by side
    ("ribozyme-1", "ribosome-1"),
    ("hypomethylated", "hypermethylated"),
    # a sign ahead of a word
    ("Dox", "-Dox"),
    ("HeLa RT", "HeLa -RT"),
    ("PolII-ChIP", "PolIII-ChIP"),
    # an "O" with one digit behind it is a letter
    ("O2-low", "2-low"),
    ("hypoxia-O2", "hypoxia-2"),
    ("1.2", "12"),
    ("x1-2", "x12"),
]
# What was typed, what it was meant for, and the slips between them.
OFFERED = [
    ("RNA-13", "RNA-013", 0),
    ("RAN-012", "RNA-012", 1),
    ("RNA-O12", "RNA-012", 1),
    ("RNA-0l2", "RNA-012", 1),
    ("RNA-I2", "RNA-12", 1),
    ("H2O-wash", "H20-wash", 1),
    ("riboswich-set", "riboswitch-set", 1),
    ("Experiment-4", "Experiment 4", 0),
    ("sampel3", "sample3", 1),
    ("Figure 1", "Figure-1", 0),
    ("tRNA-contrls", "tRNA-controls", 1),
    ("RNA–013", "RNA-013", 0),
    ("RNA−13", "RNA-013", 0),
    ("5’UTR", "5'UTR", 0),
    ("5'UTR", "5′UTR", 0),
    ("a - b", "ab", 0),
    ("lte-7A", "let-7a", 1),  # a capital at the front counts for nothing
    ("A549-ctrl", "A549-crtl", 1),
    ("plateB", "plate B", 0),
    ("plateb", "plate B", 0),
    ("mcherry-reproter", "mCherry-reporter", 1),
    ("primmer-list", "primer-list", 1),
    ("barcod-count", "barcode-count", 1),
    ("1.2", "1-2", 0),
    ("abcdefghi", "abcdxfghi", 1),
    ("abcdefghi", "abxdefxhi", 2),  # 9 characters are forgiven two
    ("abcdefgh", "abxdefxh", None),  # and 8 only one
    ("abcd-efgh", "abxd-efxh", None),  # separators are not counted
    ("abcdef", "abcxef", 1),  # a part of 6 may hold a changed letter
    ("abcde", "abcxe", None),  # and a part of 5 none
    ("abcdef", "abcef", 1),  # one may be left out of a part of 6
    ("abcde", "abde", None),  # where both names have 5 letters or more
    ("experinent", "experiment", 1),
    ("RNA O12", "RNA 012", 1),
    ("abc", "abd", None),  # 3 characters are forgiven none
]


@pytest.mark.parametrize(("one", "other"), NEVER)
def test_two_things_are_never_offered_for_each_other(one: str, other: str) -> None:
    assert near.distance(one, other) is None
    assert near.distance(other, one) is None


@pytest.mark.parametrize(("typed", "name", "apart"), OFFERED)
def test_what_was_meant_is_told_by_its_slips(
    typed: str, name: str, apart: int | None
) -> None:
    assert near.distance(typed, name) == apart


@pytest.mark.parametrize(
    ("typed", "name"),
    [
        ("RNA-012", "RNA-O12"),  # the digit was typed and the name has the letter
        ("Il12", "1112"),  # two letters read as digits are two slips
        ("bO12", "b012"),  # an "O" in a word is that letter
        ("sample-O1", "sample-01"),  # and ahead of one digit alone
        ("sample-lOl2", "sample-1012"),  # three slips where two are forgiven
    ],
)
def test_a_letter_is_read_as_a_digit_one_way_only(typed: str, name: str) -> None:
    assert near.distance(typed, name) is None


def fewest(one: list[near._Place], other: list[near._Place]) -> int:
    """By every way there is of making one of the other."""

    @cache
    def left(i: int, j: int, slipped: bool) -> int:
        if i == len(one) and j == len(other):
            return 0
        found = [99]
        both = i < len(one) and j < len(other)
        if both and one[i].letter == other[j].letter:
            found.append(left(i + 1, j + 1, False))
        if not slipped:  # never two side by side
            if both and one[i].change and other[j].change:
                found.append(1 + left(i + 1, j + 1, True))
            two, too = one[i : i + 2], other[j : j + 2]
            if (
                len(two) == len(too) == 2
                and [p.letter for p in two] == [p.letter for p in too[::-1]]
                and all(place.swap for place in two + too)
            ):
                found.append(1 + left(i + 2, j + 2, True))
            # left out or added behind a letter of the other name, whose part counts
            if i < len(one) and j and one[i].drop and other[j - 1].long:
                found.append(1 + left(i + 1, j, True))
            if j < len(other) and i and other[j].drop and one[i - 1].long:
                found.append(1 + left(i, j + 1, True))
        return min(found)

    return left(0, 0, False)


def test_the_slips_that_may_be_forgiven_are_the_fewest_there_are() -> None:
    rng = random.Random(5)
    found = 0
    for _ in range(20_000):

        def place() -> near._Place:
            may = [rng.random() < 0.8 for _ in range(4)]
            return near._Place(rng.choice("abc"), *may)

        one = [place() for _ in range(rng.randint(0, 9))]
        other = list(one)
        for _ in range(rng.randint(0, 3)):  # longer as often as shorter
            at = rng.randint(0, len(other))
            how = rng.randrange(4)
            if how == 0:
                other.insert(at, place())
            elif how == 1:
                del other[at : at + 1]
            elif how == 2:
                other[at : at + 1] = [place()]
            else:
                other[at : at + 2] = other[at : at + 2][::-1]
        most = rng.randint(0, 2)
        apart = fewest(one, other)
        assert near._forgiven(one, other, most) == min(apart, most + 1), (one, other)
        found += 0 < apart <= most
    assert found > 1000


def test_other_numbers_are_another_name() -> None:
    assert near.distance("rna-14", "RNA-012") is None
    assert near.distance("rna-12", "RNA-120") is None
    assert near.distance("rna-12", "RNA") is None
    assert near.distance("plate-2-well-3", "plate-3-well-2") is None
    assert near.distance("rna-12", "RAN-012") == 1


def test_a_slip_leaves_one_piece_whole() -> None:
    rng = random.Random(5)
    for _ in range(20_000):
        name = "".join(rng.choices("abcdefgh", k=rng.randint(4, 20)))
        most = near.allowed(name)
        cut = near.pieces(name, 2 * most + 1)
        assert "".join(cut) == name and all(cut)
        wrong = list(name)
        for _ in range(most):
            at, how = rng.randrange(len(wrong) - 1), rng.randrange(4)
            if how == 0:
                del wrong[at]
            elif how == 1:
                wrong.insert(at, "x")
            elif how == 2:
                wrong[at] = "x"
            else:
                wrong[at : at + 2] = wrong[at + 1], wrong[at]
        assert any(piece in "".join(wrong) for piece in cut), (name, "".join(wrong))
