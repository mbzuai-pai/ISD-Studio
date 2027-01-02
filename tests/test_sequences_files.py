"""The reader of FASTA files against a second one, slow and plainly right, over many
made-up files. The blocks that the reader reads by are made small here, so that their
edges fall everywhere. Every sequence here is invented."""

import io
import random
import re
from dataclasses import dataclass, field

import pytest

from isd_studio.workspace import sequencefiles
from isd_studio.workspace.tablefiles import folded

BRACKETS = "()[]{}<>"
SIGNS = ".-,|_~:&"
IUPAC = {
    "A": "A",
    "C": "C",
    "G": "G",
    "T": "T",
    "U": "T",
    "R": "AG",
    "Y": "CT",
    "S": "CG",
    "W": "AT",
    "K": "GT",
    "M": "AC",
    "B": "CGT",
    "D": "AGT",
    "H": "ACT",
    "V": "ACG",
    "N": "ACGTI",
    "I": "I",
}
PAIR = {"A": "T", "T": "A", "C": "G", "G": "C", "I": "I"}


# The slow reader --------------------------------------------------------------------


@dataclass
class Record:
    name: bytes | None  # None: the file has no line of a name
    about: bytes
    # Of each line of letters: the letters, and those without an energy.
    lines: list[tuple[bytes, bytes]] = field(default_factory=list)
    first: bytes = b""  # the first of them as it is written
    letters: bytes = b""
    structure: bytes | None = None
    # How the brackets under it fit: "one" structure, "several", or a "misfit".
    fits: str | None = None


def letters_of(line: bytes) -> bytes:
    text = re.sub(rb"^[ \t]*[0-9][ \t0-9]*", b"", line)
    text = text.replace(b" ", b"").replace(b"\t", b"")
    return bytes(c if 32 < c < 127 else 0 for c in text)


def without_energy(line: bytes) -> bytes:
    number = rb"[-+]?[0-9]+(\.[0-9]*)?"
    unit = rb"([ \t]*kcal/mol)?"
    parts = rb"([ \t]*=([ \t+]*" + number + rb"){1,3})?"
    inner = rb"[ \t]*" + number + parts + rb"([ \t]+[A-Za-z]+=" + number + rb")?" + unit
    between = [
        opens + inner + rb"[ \t]*" + closes
        for opens, closes in ((rb"\(", rb"\)"), (rb"\[", rb"\]"), (rb"\{", rb"\}"))
    ]
    bare = rb"[-+]?[0-9]+\.[0-9]+([ \t]+[0-9]+(\.[0-9]+)?(e-[0-9]+)?)?"
    sci = rb"([ \t]*\[sci = [-+]?[0-9.]+\])?"
    energy = rb"[ \t](" + b"|".join([*between, bare]) + rb")" + unit + sci + rb"[ \t]*$"
    found = re.search(energy, line)
    return line[: found.start()] if found else line


def kind(signs: bytes) -> str | None:
    text = signs.decode("latin-1")
    if not text:
        return None
    bare = [c for c in text if c not in BRACKETS]
    others = [c for c in bare if c not in SIGNS + "+"]
    has = len(bare) < len(text)
    if others:
        return (
            "knot" if has and all(c.isascii() and c.isalpha() for c in others) else None
        )
    if has or "+" in text:
        return "bracket"
    return "dots" if {"."} <= set(text) <= {".", "&"} else "signs"


def brackets_of(lines: list[tuple[bytes, bytes]]) -> tuple[int, str] | None:
    """From which line on the lines are brackets, and how they fit."""
    text = b"".join(letters for letters, _ in lines)
    paired = set(text) & set((BRACKETS + "+").encode())
    # without a pair a structure ends in a dot, between two strands or in an energy
    if not paired and not text.endswith(tuple(b"%c" % c for c in b".&0123456789l")):
        return None
    kinds = [
        # an energy says that a line of dots is a structure, whatever the letters
        "bracket" if kind(signs) == "dots" and signs != letters else kind(signs)
        for letters, signs in lines
    ]
    count = len(lines)
    start = count
    while start and kinds[start - 1]:
        start -= 1
    if not start:
        if kinds and kinds[0] != "knot":
            return None  # a structure by itself
        start = 1
    # none begins behind the first line that has a bracket and no letters
    begins = range(start, count)
    if "bracket" in kinds[start:]:
        begins = range(start, kinds.index("bracket", start) + 1)

    def meant(i: int, j: int, knots: bool) -> bool:
        before = b"".join(letters for letters, _ in lines[:i])
        part = kinds[i:j]
        if "bracket" in part or (knots and "knot" in part):
            return True
        return set(part) == {"dots"} and b"-" not in before and b"." not in before

    def as_long(i: int, j: int) -> bool:
        signs = sum(len(signs) for _, signs in lines[i:j])
        return signs == sum(len(letters) for letters, _ in lines[:i])

    for i in begins:
        if as_long(i, count) and meant(i, count, knots=True):
            return i, "one"
    for i in begins:
        if kinds[i] in ("bracket", "dots") and meant(i, count, knots=False):
            for j in range(i + 1, count):
                if as_long(i, j) and meant(i, j, knots=False):
                    return i, "several"
            return i, "misfit"
    return None


def without_range(record: Record) -> list[tuple[bytes, bytes]]:
    """The lines without the energy and the range that RNAsubopt writes behind the
    sequence, which is the first line."""
    number = rb"[0-9]+(\.[0-9]+)?"
    found = re.search(
        rb"[ \t]+[-+]?" + number + rb"[ \t]+" + number + rb"[ \t]*$", record.first
    )
    if not found:
        return []
    letters = letters_of(record.first[: found.start()])
    if kind(letters):  # brackets among them
        return []
    return [(letters, letters), *record.lines[1:]]


def lettered(letters: bytes) -> bool:
    return bool(set(letters) - set((BRACKETS + SIGNS + "+").encode()))


def slow_read(data: bytes) -> list[Record]:
    data = data.removeprefix(b"\xef\xbb\xbf")
    records: list[Record] = []

    def named(line: bytes) -> None:
        first = len(line) - len(line[1:].lstrip(b" \t"))
        blank = re.search(rb"[ \t]", line[first:])
        end = first + blank.start() if blank else len(line)
        records.append(Record(line[first:end], line[end:].strip(b" \t")))

    def letters(line: bytes) -> None:
        if letters_of(line):
            if not records:
                records.append(Record(None, b""))
            records[-1].first = records[-1].first or line
            signs = letters_of(without_energy(line))
            records[-1].lines.append((letters_of(line), signs))

    lines = data.replace(b"\r", b"\n").split(b"\n")
    for number, line in enumerate(lines, 1):
        if line.startswith(b">"):
            named(line)
            continue
        if line.startswith(b";"):
            continue
        before, sign, after = line.partition(b">")
        # a line longer than a block is looked at for this only near its beginning
        short = len(line) + (number < len(lines)) <= sequencefiles._BLOCK
        if sign and (short or len(before) < sequencefiles._BLOCK - sequencefiles._TAIL):
            marked = before.endswith(b"\xef\xbb\xbf")
            before = before.removesuffix(b"\xef\xbb\xbf")
            so_far = b"".join(one for one, _ in records[-1].lines) if records else b""
            alone = letters_of(before)
            plain = not set(alone) - set(
                b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz*-."
            )
            if marked or (
                plain
                and set(alone) - set(b"*-.")
                and not set(so_far) & set(BRACKETS.encode())
            ):
                letters(before)
                named(b">" + after)
                continue
        letters(line)
    dots: dict[int, bytes] = {}
    for nth, record in enumerate(records):
        cut = None if record.name is None else brackets_of(record.lines)
        if record.name is not None and (cut is None or cut[1] == "misfit"):
            lines_ = without_range(record)
            again = brackets_of(lines_)
            if again and again[0] == 1 and again[1] != "misfit":
                cut, record.lines = again, lines_
        end, record.fits = cut or (len(record.lines), None)
        record.letters = b"".join(letters for letters, _ in record.lines[:end])
        if record.fits in ("one", "several"):
            under = b"".join(signs for _, signs in record.lines[end:])
            record.structure = under[: len(record.letters)]
        under = b"".join(letters for letters, _ in record.lines[end:])
        if under and set(under) == {ord(".")}:
            dots[nth] = under
    # dots at the end are gaps where the records are of one length with them only
    lengths = [len(record.letters) for record in records]
    whole = [n + len(dots.get(nth, b"")) for nth, n in enumerate(lengths)]
    if len(set(lengths)) > 1 and len(set(whole)) == 1:
        for nth, under in dots.items():
            records[nth].letters += under
            records[nth].structure = records[nth].fits = None
    return records


def slow_kind(records: list[Record]) -> str:
    sampled = [r.letters for r in records if lettered(r.letters)]
    sample = re.sub(rb"[-.]", b"", b"".join(sampled))[:100_000]
    sample = re.sub(rb"[&_]", b"", sample)
    text = sample.upper().decode("latin-1")
    plain = sum(c in "ACGTUN" for c in text)
    primer = plain >= len(text) * 2 / 3 and set(text) <= set(IUPAC)
    four = {IUPAC[c] for c in text if c in "ACGTU"} == set("ACGT")
    if text and (plain >= 0.9 * len(text) or (primer and four)):
        return "rna" if text.count("U") > text.count("T") else "dna"
    amino = sum(c in "ACDEFGHIKLMNPQRSTVWYXBZ*" for c in text)
    if text and amino >= 0.99 * len(text) and set(text) & set("EFILPQXZ*"):
        return "protein"
    return "other"


def text_of(raw: bytes) -> str:
    try:
        return raw.decode()
    except UnicodeDecodeError:
        return raw.decode("cp1252", "replace")


def shown(letters: bytes) -> str:
    return letters.replace(b"\0", b"?").decode()


def revcomp_sets(wanted: list[set[str]]) -> list[set[str]]:
    return [{PAIR[c] for c in one} for one in reversed(wanted)]


def finds(letter: str, wanted: str, letters: str) -> bool:
    letter = letter.upper()
    if letters == "protein":
        if wanted.upper() == "X":
            return "A" <= letter <= "Z"
        return letter == wanted.upper()
    return letter == wanted.upper() and letter not in "-.\0"


def unknown_of(what: str, letters: str) -> str:
    """The letter whose runs ``what`` looks for, or nothing."""
    unknown = {"rna": "N", "dna": "N", "protein": "X"}.get(letters)
    return unknown if unknown and what and set(what.upper()) == {unknown} else ""


def slow_runs(
    records: list[Record], unknown: str, aligned: bool, least: int
) -> list[tuple[int, int, int, str]]:
    hits = []
    for nth, record in enumerate(records, 1):
        run: list[int] = []  # the columns of the letters of a run that goes on
        for column, letter in enumerate(record.letters.decode("latin-1") + " ", 1):
            if aligned and letter in "-.":
                continue
            if letter.upper() == unknown:
                run.append(column)
                continue
            if len(run) >= least:
                hits.append((nth, run[0], run[-1], "+"))
            run = []
    return hits


def slow_hits(
    records: list[Record], letters: str, aligned: bool, what: str, both: bool
) -> list[tuple[int, int, int, str]]:
    if unknown_of(what, letters):
        return slow_runs(records, unknown_of(what, letters), aligned, len(what))
    nucleic = letters in ("rna", "dna")
    forward = [set(IUPAC[c.upper()]) for c in what] if nucleic else []
    reverse = revcomp_sets(forward)
    hits = []
    for nth, record in enumerate(records, 1):
        text = record.letters.decode("latin-1")
        places = [
            (column, letter)
            for column, letter in enumerate(text, 1)
            if not (aligned and letter in "-.")
        ]
        for start in range(len(places) - len(what) + 1):
            here = places[start : start + len(what)]
            strands = []
            if nucleic:
                sets = [IUPAC.get(letter.upper()) for _, letter in here]
                for strand, wanted in (("+", forward), ("-", reverse)):
                    if strand == "-" and (not both or reverse == forward):
                        continue
                    if all(
                        s and set(s) <= w for s, w in zip(sets, wanted, strict=True)
                    ):
                        strands.append(strand)
            elif all(
                finds(letter, wanted, letters)
                for (_, letter), wanted in zip(here, what, strict=True)
            ):
                strands.append("+")
            hits += [(nth, here[0][0], here[-1][0], strand) for strand in strands]
    return hits


# Made-up files ----------------------------------------------------------------------


def cut_up(rng: random.Random, text: bytes, widths: tuple[int, ...]) -> list[bytes]:
    """``text`` as lines of these widths."""
    width = rng.choice(widths)
    lines = []
    while text:
        size = width if rng.random() < 0.7 else rng.randint(1, width)
        lines.append(text[:size])
        text = text[size:]
    return lines


def dressed(rng: random.Random, line: bytes) -> bytes:
    """``line`` with what a file may have around and between its letters."""
    if rng.random() < 0.08:
        at = rng.randint(0, len(line))
        line = line[:at] + rng.choice([b" ", b"\t", b"  "]) + line[at:]
    if rng.random() < 0.04:
        line = rng.choice([b"  ", b"\t", b"12 ", b"  3021\t", b"7 8 "]) + line
    if rng.random() < 0.04:
        line += rng.choice([b" ", b"  \t"])
    return line


def sequence(rng: random.Random, style: str, length: int) -> bytes:
    alphabet = {
        "rna": "ACGUACGUACGUacguNnACGUACGUACGUacguNnIi&",
        "dna": "ACGTACGTACGTacgtNnRY",
        "protein": "ACDEFGHIKLMNPQRSTVWYacdefghikXBZ*",
        "other": "ACGTUXQJO12?!()[]",
        "aligned": "ACGUACGU--..-",
        "gapped": "ACGT-ACGT.",
    }[style]
    letters = bytearray("".join(rng.choices(alphabet, k=length)), "ascii")
    unknown = {"protein": "Xx", "other": "N"}.get(style, "Nn")
    for _ in range(rng.choice([0, 0, 0, 1, 2, 5]) if letters else 0):  # runs of them
        at = rng.randrange(len(letters))
        size = min(rng.choice([1, 2, 3, 8, 40, 400]), len(letters) - at)
        run = rng.choices(unknown + ("-." if style == "aligned" else ""), k=size)
        letters[at : at + size] = "".join(run).encode()
    if letters and rng.random() < 0.03:
        letters[rng.randrange(len(letters))] = rng.choice([1, 200, 233, 127])
    if letters and letters[0] in b">;0123456789":
        letters[0] = ord("A")
    return bytes(letters)


def structure(rng: random.Random, length: int) -> bytes:
    how = rng.choice(
        ["pairs", "pairs", "pairs", "dots", "strands", "knot", "dashes", "fours"]
    )
    if how == "dots":
        return b"." * length
    if how == "strands":  # with nothing paired
        return "".join(rng.choices(".....&", k=length)).encode()
    if how == "dashes":
        return "".join(rng.choices("-.", k=length)).encode()
    signs = list("".join(rng.choices("..........,|_~:-", k=length)))
    if how == "fours":  # of a G-quadruplex, maybe within a stem
        for _ in range(rng.randint(1, 4)):
            signs[rng.randrange(length)] = "+"
        if rng.random() < 0.5:
            return "".join(signs).encode()
    if length > 1:
        pairs = rng.choice(["()", "[]", "{}", "<>"])
        for _ in range(rng.randint(1, max(1, length // 6))):
            i, j = sorted(rng.sample(range(length), 2))
            signs[i], signs[j] = pairs[0], pairs[1]
    if how == "knot" and length > 3:
        i, j = sorted(rng.sample(range(length), 2))
        signs[i], signs[j] = "A", "a"
    return "".join(signs).encode()


def made(rng: random.Random) -> bytes:
    style = rng.choice(["rna", "rna", "dna", "protein", "other", "aligned", "gapped"])
    eol = rng.choice([b"\n", b"\n", b"\r\n", b"\r", None])
    lines: list[bytes] = []
    widths = (1, 3, 7, 10, 60, 61, 200, 1000)
    if rng.random() < 0.1:  # no line of a name
        text = "".join(rng.choices("ACGTacgtNEF*-.", k=rng.randint(0, 600))).encode()
        lines = [dressed(rng, line) for line in cut_up(rng, text, widths)]
    else:
        column = rng.randint(1, 80)
        for _ in range(rng.choice([1, 1, 2, 3, 5, 12, 30])):
            name = rng.choice(
                [b"", b"one", b"seq_%d" % rng.randrange(40), b"one", b"\xc2\xb5RNA"]
                + [b" seq1", b"\t two", b" "]
                + [b"t\xe9n", "Größe-7".encode(), b"a>b|c", b"x" * 90]
            )
            about = rng.choice(
                [b"", b"", b" made up", b"\tlen=3 (x)", b"  \xc2\xb0 ", b" TE=5 one"]
                + [
                    b" RNA helicase DEAD box",
                    b" Vibrio\tstrain \xc2\xb5-1 ",
                    b"  STRA\xc3\x9fE",
                ]
                + [b" t\xe9n helicase", b" a " + b"long " * 60 + b"end"]
            )
            lines.append(b">" + name + about)
            if style == "aligned":
                length = column
            else:
                length = rng.choice([0, 1, 2, 5, 30, 61, 200, 900])
            text = sequence(rng, style, length)
            if style == "aligned" and rng.random() < 0.3:  # dots at its end alone
                text = re.sub(rb"[-.]", b"A", text[: length // 2])
                text += b"." * (length - len(text))
            body = cut_up(rng, text, widths)
            under = rng.random()
            if under < (0.05 if style == "aligned" else 0.35) and length:
                wanted = length
                if under < 0.08:  # a line that does not fit
                    wanted = max(1, length + rng.choice([-3, -1, 1, 2, 40]))
                signs = cut_up(rng, structure(rng, wanted), widths)
                if signs and rng.random() < 0.5:
                    energy = rng.choice(
                        [" (-1.20)", " ( 0.00)", "\t(+3)", " (-12.3) ", " -1.70"]
                        + ["  0.00", " (-1.20 kcal/mol)", "\t-0.50 kcal/mol"]
                        + [" (-3.07 = -2.05 +  -1.02)", "  -5.00 0.5512"]
                        + [" ( -1.20 =  -1.00 +  -0.20) [sci = 0.9312]"]
                    )
                    signs[-1] += energy.encode()
                if rng.random() < 0.15:  # as RNAsubopt writes it
                    numbers = rng.choice([b"   -500    100", b"  -5.00   1.00 "])
                    body = [text + numbers]
                body += signs
                while rng.random() < 0.2:  # and more structures
                    signs = cut_up(rng, structure(rng, length), widths)
                    energy = rng.choice(
                        ["", "", " [ -1.31]", " {-1.20 d=0.30}", " -4.80 1e-05"]
                        + [" {-1.20 = -1.00 +  -0.20 d=0.30}"]
                    )
                    signs[-1] += energy.encode()
                    body += signs
            lines += [dressed(rng, line) for line in body]
    for _ in range(rng.choice([0, 0, 1, 3])):
        extra = rng.choice([b"", b";a comment >x (((", b"; ", b"  ", b";", b"12"])
        at = rng.randint(0, len(lines))
        lines.insert(at, extra)
    # files joined without the end of a line, or with a byte order mark at the seam
    for _ in range(rng.choice([0, 0, 0, 1, 2])):
        places = [i for i, line in enumerate(lines) if line.startswith(b">")]
        if not places:
            break
        at = rng.choice(places)
        mark = b"\xef\xbb\xbf" if rng.random() < 0.4 else b""
        if at and rng.random() < 0.8:
            lines[at - 1] += mark + lines.pop(at)
        else:
            lines[at] = mark + lines[at]
    data = b"".join(
        line + (eol or rng.choice([b"\n", b"\r\n", b"\r"])) for line in lines
    )
    if rng.random() < 0.2:
        data = data.rstrip(b"\r\n")
    if rng.random() < 0.05:
        data = b"\xef\xbb\xbf" + data
    return data


# What both say ----------------------------------------------------------------------


def refused(records: list[Record]) -> bool:
    """A file whose letters before the first name are not letters alone, or that has
    such letters and then a name."""
    if not records or records[0].name is not None:
        return False
    allowed = set(b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz*-.")
    return len(records) > 1 or not set(records[0].letters) <= allowed


def read_both(data: bytes) -> tuple[sequencefiles.Index, sequencefiles.Read] | None:
    records = slow_read(data)
    try:
        found = sequencefiles.index(io.BytesIO(data), len(data))
    except sequencefiles.SequenceError:
        assert refused(records), data
        return None
    assert not refused(records), data
    return found, sequencefiles.reading(io.BytesIO(data))


def check_records(data: bytes, rng: random.Random) -> int:
    records = slow_read(data)
    both = read_both(data)
    if both is None:
        return 0
    index, read = both
    letters = slow_kind(records)
    lengths = [len(r.letters) for r in records]
    gapped = any(set(r.letters) & set(b"-.") for r in records)
    assert (
        index.records,
        index.letters,
        index.aligned,
        index.shortest,
        index.longest,
        index.sum,
    ) == (
        len(records),
        letters,
        len(records) > 1 and len(set(lengths)) == 1 and gapped,
        min(lengths, default=0),
        max(lengths, default=0),
        sum(lengths),
    ), data
    nucleic = letters in ("rna", "dna")
    longest = index.longest
    for _ in range(3):
        left = rng.choice([0, 0, 1, rng.randint(0, longest + 2)])
        across = rng.choice([0, 1, 7, 60, longest + 5])
        rows = sequencefiles.rows(index, read, range(len(records)), left, across)
        assert len(rows) == len(records), data
        for nth, (row, record) in enumerate(zip(rows, records, strict=True), 1):
            upper = record.letters.upper()
            signs = record.structure
            structured = None
            if signs is not None and across:
                structured = shown(signs[left : left + across])
            assert row == {
                "nth": nth,
                "name": text_of(record.name or b""),
                "about": text_of(record.about),
                "length": len(record.letters),
                "gc": sum(upper.count(c) for c in b"GC") if nucleic else None,
                "known": sum(upper.count(c) for c in b"ACGTU") if nucleic else None,
                "folded": signs is not None,
                "sequence": shown(record.letters[left : left + across]),
                "structure": structured,
            }, (data, left, across)
    for words, how in ("not as long", "misfit"), ("more than one structure", "several"):
        here = [r.fits for r in records].count(how)
        notes = [note for note in index.notes if words in note]
        assert len(notes) == (here > 0), data
        if here:
            assert (f" {here - 1:,} more of the sequences" in notes[0]) == (here > 1), (
                data
            )
    joined = 0
    for record in records:
        every = b"".join(letters for letters, _ in record.lines)
        joined += lettered(every) and every.count(b">") > every.count(b"<")
    assert any("“>” among the letters" in note for note in index.notes) == (
        joined > 0
    ), data
    among = 0  # brackets among the letters, and not for a “>”
    for record in records:
        every = b"".join(letters for letters, _ in record.lines)
        if lettered(every) and every.count(b">") <= every.count(b"<"):
            among += bool(set(record.letters) & set(BRACKETS.encode()))
    notes = [note for note in index.notes if "brackets among the letters" in note]
    assert len(notes) == (among > 0), data
    if among:
        assert (f" {among - 1:,} more of the sequences" in notes[0]) == (among > 1), (
            data
        )
    odd = any(b"\0" in r.letters for r in records)
    assert any("shown as “?”" in note for note in index.notes) == odd, data
    return len(records)


def check_names(data: bytes, rng: random.Random) -> int:
    records = slow_read(data)
    both = read_both(data)
    if both is None:
        return 0
    index, read = both
    lines = [
        None if r.name is None else (folded(text_of(r.name)), folded(text_of(r.about)))
        for r in records
    ]
    words = ["one", "ONE", "eq_1", "µrna", "tén", "ß", "x" * 30, "a>b", "zzz", "n"]
    words += ["helicase", "DEAD", "te=5", "vibrio", "strain", "strasse", "end", "long"]
    found = 0
    for _ in range(6):
        asked = folded(" ".join(rng.choices(words, k=rng.choice([1, 1, 2, 3])))).split()
        matched = [
            (i, line)
            for i, line in enumerate(lines)
            if line and all(w in line[0] or w in line[1] for w in asked)
        ]
        records_found, named = sequencefiles.matching(index, read, asked)
        assert list(records_found) == [i for i, _ in matched], (data, asked)
        assert named == sum(all(w in line[0] for w in asked) for _, line in matched), (
            data,
            asked,
        )
        found += len(matched)
    return found


def a_motif(rng: random.Random, records: list[Record], letters: str) -> str | None:
    """A motif that is likely to be found: some letters of a record, some made less
    sure."""
    pool = [r.letters for r in records if len(r.letters) > 1]
    if pool and rng.random() < 0.8:
        text = rng.choice(pool).decode("latin-1")
        size = rng.choice([2, 2, 3, 4, 6, 12, 30])
        start = rng.randrange(max(1, len(text) - size))
        what = re.sub(r"[-.\x00]", "", text[start : start + size])
    else:
        what = "".join(rng.choices("ACGU", k=rng.choice([2, 2, 3])))
    if letters in ("rna", "dna", "protein") and rng.random() < 0.3:
        unknown = "Xx" if letters == "protein" else "Nn"
        return "".join(rng.choices(unknown, k=rng.choice([1, 1, 2, 3, 9, 50])))
    if letters in ("rna", "dna"):
        what = "".join(c for c in what if c.upper() in IUPAC)
        coarse = [
            rng.choice("RYSWKMBDHVNI") if rng.random() < 0.15 else c for c in what
        ]
        what = "".join(coarse)
        if rng.random() < 0.15:
            what = rng.choice(
                ["GAATTC", "ACGU", "AT", "NN", "NNNN", "AAAA", "GGNNYA", "II", "AINC"]
            )
    elif letters == "protein":
        what = "".join(c for c in what if c.isalpha() or c == "*")
        what = "".join("X" if rng.random() < 0.15 else c for c in what)
    return what if len(what) > 1 else None


Hit = tuple[int, int, int, str]


def every_page(
    index: sequencefiles.Index,
    read: sequencefiles.Read,
    sought: sequencefiles.Motif,
    nth: int | None,
    limit: int,
    data: bytes,
    after: tuple[int, int] | None = None,
    until: tuple[int, int] | None = None,
) -> tuple[list[Hit], int]:
    """The hits of all pages, and how many pages there were. ``after`` and ``until``: a
    record from 1 and a column, as the route takes them."""
    records = range(index.records) if nth is None else range(nth - 1, nth)
    column = pages = 0
    if after is not None:
        records, column = range(after[0] - 1, records.stop), after[1]
    end = None if until is None else (until[0] - 1, max(until[1] - 1, 0))
    covered = (
        end is None
        or not records
        or end[0] > records[-1]
        or (end[0] == records[-1] and end[1] >= index.lengths[records[-1]])
    )
    hits: list[Hit] = []
    left: int | None = None  # what the page before said was still to come
    while True:
        pages += 1
        assert pages < 100_000, data
        found = sequencefiles.search(index, read, sought, records, column, limit, end)
        page = [(h["nth"], h["from"], h["to"], h["strand"]) for h in found.hits]
        hits += page  # type: ignore[arg-type]
        assert len(page) <= limit or (limit == 1 and len(page) == 2), data
        assert found.counted >= len(page), data
        if left is not None and found.whole:
            assert found.counted == left or left <= 0, (data, found.counted, left)
        left = found.counted - len(page) if found.whole else None
        if found.next is None:
            assert found.whole == covered, (data, after, until)
            assert found.counted == len(page), data
            return hits, pages
        record, further = map(int, found.next.split(":"))
        # each answer gets further than where it began
        assert (record - 1, further) > (records.start, column), (data, found.next)
        records, column = range(record - 1, records.stop), further


def a_place(
    rng: random.Random, index: sequencefiles.Index, wanted: list[Hit]
) -> tuple[int, int]:
    """A record and column: often where a hit begins, or next to it."""
    if wanted and rng.random() < 0.6:
        nth, begin, end, _ = rng.choice(wanted)
        return nth, max(0, rng.choice([begin, begin - 1, begin + 1, end, end + 1]))
    nth = rng.randint(1, index.records + 1)
    length = index.lengths[nth - 1] if nth <= index.records else 5
    return nth, rng.randint(0, length + 2)


def check_hits(data: bytes, rng: random.Random) -> tuple[int, int, int]:
    records = slow_read(data)
    both = read_both(data)
    if both is None:
        return 0, 0, 0
    index, read = both
    total = pages = runs = 0
    for _ in range(4):
        what = a_motif(rng, records, index.letters)
        if what is None:
            continue
        strands = rng.random() < 0.6
        try:
            sought = sequencefiles.motif(what, index.letters, strands)
        except sequencefiles.SequenceError:
            continue
        wanted = slow_hits(records, index.letters, index.aligned, what, strands)
        nth = after = until = None
        if records and rng.random() < 0.2:
            nth = rng.randint(1, len(records))
            wanted = [hit for hit in wanted if hit[0] == nth]
        if records and rng.random() < 0.3:
            after = a_place(rng, index, wanted)
            if nth is not None:
                after = nth, after[1]
            wanted = [hit for hit in wanted if (hit[0], hit[1]) > after]
        if records and rng.random() < 0.4:
            until = a_place(rng, index, wanted)
            wanted = [hit for hit in wanted if (hit[0], hit[1]) < until]
        limit = rng.choice([1, 2, 3, 7, 1000, 1000, 1000])
        hits, count = every_page(
            index, read, sought, nth, limit, data, after=after, until=until
        )
        assert hits == wanted, (data, what, strands, nth, limit, after, until)
        total += len(hits)
        pages += count
        runs += len(hits) if sought.unknown else 0
    return total, pages, runs


def smaller(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sequencefiles, "_BLOCK", 80)
    monkeypatch.setattr(sequencefiles, "_CHUNK", 101)
    monkeypatch.setattr(sequencefiles, "_TAIL", 56)
    monkeypatch.setattr(sequencefiles, "_WORKING", 60.0)  # no pauses


@pytest.mark.parametrize("edges", ["as they are", "close together"])
def test_records_and_letters_as_the_slow_reader_has_them(
    monkeypatch: pytest.MonkeyPatch, edges: str
) -> None:
    if edges == "close together":
        smaller(monkeypatch)
    rng = random.Random(1)
    records = sum(check_records(made(rng), rng) for _ in range(1500))
    assert records > 4000  # the files hold something


def test_names_as_the_slow_reader_has_them(monkeypatch: pytest.MonkeyPatch) -> None:
    smaller(monkeypatch)
    rng = random.Random(2)
    assert sum(check_names(made(rng), rng) for _ in range(700)) > 1900


@pytest.mark.parametrize("edges", ["as they are", "close together", "stopping often"])
def test_hits_as_the_slow_reader_has_them(
    monkeypatch: pytest.MonkeyPatch, edges: str
) -> None:
    if edges != "as they are":
        smaller(monkeypatch)
    if edges == "stopping often":  # each answer goes a little way only
        monkeypatch.setattr(sequencefiles, "MOST_SEARCHED", 150)
        monkeypatch.setattr(sequencefiles, "_LEAST_CHARGE", 7)
    rng = random.Random(3)
    hits = pages = runs = 0
    for _ in range(700):
        found, asked, of_them = check_hits(made(rng), rng)
        hits, pages, runs = hits + found, pages + asked, runs + of_them
    assert hits > 10_000
    assert runs > 500  # of unknown letters too
    if edges == "stopping often":
        assert pages > 5000


def test_long_records_and_long_lines(monkeypatch: pytest.MonkeyPatch) -> None:
    """Records of many blocks, whose letters are gone to by the places that are kept."""
    monkeypatch.setattr(sequencefiles, "_BLOCK", 512)
    monkeypatch.setattr(sequencefiles, "_CHUNK", 1024)
    rng = random.Random(4)
    for _ in range(12):
        lines = []
        for n in range(rng.randint(1, 3)):
            length = rng.choice([3000, 20_000, 70_000])
            text = sequence(rng, "rna", length)
            widths = (rng.choice([13, 80, 5000, 100_000]),)
            lines.append(b">r%d" % n)
            lines += [dressed(rng, line) for line in cut_up(rng, text, widths)]
            if rng.random() < 0.6:
                signs = cut_up(rng, structure(rng, length), widths)
                signs[-1] += b" (-1234.50)"
                lines += signs
            if rng.random() < 0.5:
                lines.insert(rng.randint(1, len(lines)), b"; " + b"c" * 3000)
        data = rng.choice([b"\n", b"\r\n"]).join(lines)
        check_records(data, rng)
        both = read_both(data)
        assert both is not None
        index, read = both
        records = slow_read(data)
        for _ in range(12):  # windows far into a record
            nth = rng.randrange(index.records)
            left = rng.randrange(index.lengths[nth] + 1)
            [row] = sequencefiles.rows(index, read, [nth], left, 137)
            assert row["sequence"] == shown(records[nth].letters[left : left + 137])
            under = records[nth].structure
            if under is not None:
                assert row["structure"] == shown(under[left : left + 137])
        what = shown(records[0].letters[1500:1508]).replace("?", "N").replace("&", "N")
        wanted = slow_hits(records, index.letters, index.aligned, what, True)
        sought = sequencefiles.motif(what, index.letters, True)
        monkeypatch.setattr(sequencefiles, "MOST_SEARCHED", rng.choice([3000, 1 << 28]))
        assert every_page(index, read, sought, None, 5, data)[0] == wanted


@pytest.mark.parametrize(
    ("lines", "letters", "structure_"),
    [
        # a structure of a line that is longer than the first look back
        ([b"A" * 10_000, b"(" * 5000 + b")" * 5000], b"A" * 10_000, 10_000),
        # of many lines, further back than the second
        ([b"A" * 60] * 900 + [b"(" * 30 + b")" * 30] * 900, b"A" * 54_000, 54_000),
        # dots all the way, with no bracket in the record
        ([b"A" * 70] * 200 + [b"." * 70] * 200, b"A" * 14_000, 14_000),
        # brackets far above lines of “-” alone
        ([b"A" * 9000, b"(" * 10 + b"-" * 80] + [b"-" * 90] * 99, b"A" * 9000, 9000),
    ],
)
def test_brackets_that_are_far_back(
    lines: list[bytes], letters: bytes, structure_: int
) -> None:
    data = b">r\n" + b"\n".join(lines) + b"\n>s\nACGU\n"
    index = sequencefiles.index(io.BytesIO(data), len(data))
    read = sequencefiles.reading(io.BytesIO(data))
    [row, _] = sequencefiles.rows(index, read, range(2), 0, 100_000)
    assert (row["length"], row["folded"]) == (len(letters), True)
    assert len(str(row["structure"])) == structure_


def test_what_is_more_than_a_structure_may_be_is_letters(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(sequencefiles, "LONGEST_STRUCTURE", 40)
    data = b">a\n" + b"A" * 40 + b"\n" + b"." * 40 + b"\n"
    data += b">b\n" + b"A" * 41 + b"\n" + b"." * 41 + b"\n"
    index = sequencefiles.index(io.BytesIO(data), len(data))
    assert list(index.lengths) == [40, 82]
    monkeypatch.setattr(sequencefiles, "_MOST_BRACKET_LINES", 3)
    data = b">a\nAAAA\n.\n.\n.\n.\n>b\nAAA\n.\n.\n.\n"
    index = sequencefiles.index(io.BytesIO(data), len(data))
    assert list(index.lengths) == [8, 3]
    data = b">a\r\nAAA\r\n.\r\n.\r\n.\r\n"  # what ends a line there is no line
    index = sequencefiles.index(io.BytesIO(data), len(data))
    assert list(index.lengths) == [3]


# Files as people have them ----------------------------------------------------------


def seen(data: bytes) -> tuple[sequencefiles.Index, list[tuple[str, object]]]:
    index = sequencefiles.index(io.BytesIO(data), len(data))
    read = sequencefiles.reading(io.BytesIO(data))
    rows = sequencefiles.rows(index, read, range(index.records), 0, 1000)
    return index, [(str(row["sequence"]), row["structure"]) for row in rows]


@pytest.mark.parametrize("more", [1, 2, 3, 4])
def test_of_several_structures_the_first_is_taken(more: int) -> None:
    under = [b"(((...)))", b"((.....))", b"(.......)", b"(((...)))", b"....(...)"]
    data = b">a\nGGGAAACCC\n" + b"\n".join(under[: more + 1]) + b"\n>b\nGGA\n"
    index, found = seen(data)
    assert found == [("GGGAAACCC", "(((...)))"), ("GGA", None)]
    assert index.notes == [
        (
            "There is more than one structure under sequence 1 (“a”), and only the "
            "first is shown."
        )
    ]


def test_what_rnafold_writes_with_its_options() -> None:
    of_p = (
        b">a\nGGGAAACCCAU\n(((...))).. ( -1.20)\n(((...))).. [ -1.31]\n"
        b"(((...))).. { -1.20 d=0.30}\n"
        b" frequency of mfe structure in ensemble 0.836; ensemble diversity 0.60  \n"
    )
    of_mea = b">b\nGGGAAACCCAU\n(((...))).. (-1.20)\n(((...))).. {-1.20 MEA=8.50}\n"
    of_p0 = (
        b">d\nGGGAAACCCAU\n(((...))).. ( -1.20)\n"
        b" free energy of ensemble =  -1.31 kcal/mol\n"
    )
    assert seen(of_p0)[1] == [("GGGAAACCCAU", "(((...)))..")]
    unpaired = b">c\nAAAAAA\n...... (  0.00)\n...... [  0.00]\n"
    index, found = seen(of_p + of_mea + unpaired)
    assert found == [("GGGAAACCCAU", "(((...)))..")] * 2 + [("AAAAAA", "......")]
    assert index.notes[0].endswith("is shown. So it is with 2 more of the sequences.")


def test_dots_at_the_end_of_an_aligned_record_are_gaps() -> None:
    one, line = b"ACGUACGUAC", b"\n.........."
    data = b">a\n" + one + b"\nGGAU..CCAC\n" + one + b"\n>b\n" + one + line * 2 + b"\n"
    index, found = seen(data)
    assert (index.aligned, index.shortest, index.longest) == (True, 30, 30)
    assert found[1] == ("ACGUACGUAC" + "." * 20, None)
    assert index.notes == []
    sought = sequencefiles.motif("GGAUCC", index.letters, False)
    read = sequencefiles.reading(io.BytesIO(data))
    hits = sequencefiles.search(index, read, sought, range(2), 0, 9).hits
    assert [(hit["nth"], hit["from"], hit["to"]) for hit in hits] == [(1, 11, 18)]
    # and one that is nowhere paired has a structure, as others of its length have
    _, found = seen(b">a\nACGU\n....\n>b\nGGCC\n(())\n>c\nAAAA\n....\n")
    assert [structure for _, structure in found] == ["....", "(())", "...."]


def test_a_structure_by_itself_is_a_record() -> None:
    """As the consensus structure of an alignment is, over several lines."""
    data = b">a\nGGG-AAA\nCCC-AUU\n>b\nGGGAAAA\nCCCAAUU\n>SS_cons\n.......\n(((.)))\n"
    index, found = seen(data)
    assert (index.letters, index.aligned, index.longest) == ("rna", True, 14)
    assert found[2] == (".......(((.)))", None)


@pytest.mark.parametrize(
    ("sequences", "letters"),
    [
        ([b"GTGYCAGCMGCCGCGGTAA", b"GGACTACNVGGGTWTCTAAT"], "dna"),  # primers
        ([b"GGWACWGGWTGAACWGTWTAYCCYCC"], "dna"),
        ([b"ACGUUAGC", b"TAATACGACTCACTATAGG"], "dna"),
        ([b"GUUUUAGAGCUAGAAAUAGC", b"TAATACGACTCACTATAGG"], "rna"),
        ([b"MGSSHHHHHHSSG"], "other"),  # all of them codes, and no bases
        ([b"GGGGSGGGGSGGGGS"], "other"),
        ([b"ACGTRYSWKMBDHV"], "other"),
    ],
)
def test_codes_and_both_of_u_and_t(sequences: list[bytes], letters: str) -> None:
    index, _ = seen(b"".join(b">a\n" + one + b"\n" for one in sequences))
    both = any(b"U" in one for one in sequences) and any(
        b"T" in one for one in sequences
    )
    assert index.letters == letters
    assert index.notes == (
        ["The file has both U and T. A motif finds one for the other."] if both else []
    )


def test_a_file_has_a_most_of_short_lines_of_brackets(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(sequencefiles, "_MOST_LOOKED", 500)
    short = (b">a\nAAAA\n" + b".\n" * 90) * 10
    with pytest.raises(sequencefiles.SequenceError, match="too many short lines"):
        seen(short)
    # lines as they are usual are not counted so
    usual = (b">a\n" + b"A" * 640 + b"\n" + (b"." * 64 + b"\n") * 10) * 60
    assert seen(usual)[0].records == 60


def test_the_reading_rests_within_a_piece_of_many_records(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    rests: list[float] = []
    real = sequencefiles._rest

    def rest(since: float) -> float:
        rests.append(since)
        return real(since)

    monkeypatch.setattr(sequencefiles, "_rest", rest)
    data = b">\nA\n" * 5000
    assert sequencefiles.index(io.BytesIO(data), len(data)).records == 5000
    assert len(rests) >= 5000
    rests.clear()
    monkeypatch.setattr(sequencefiles, "_CHUNK", 1000)
    index = sequencefiles.index(io.BytesIO(data), len(data))
    rests.clear()
    sequencefiles.matching(index, sequencefiles.reading(io.BytesIO(data)), ["a"])
    assert len(rests) >= 20
    rests.clear()
    data = b">\nA\n" + b".\n" * 20_000  # and among the lines under one
    sequencefiles.index(io.BytesIO(data), len(data))
    assert len(rests) >= 20


def test_the_longest_structure_and_one_sign_more() -> None:
    for more in 0, 1:
        half = (sequencefiles.LONGEST_STRUCTURE + more) // 2
        size = sequencefiles.LONGEST_STRUCTURE + more
        data = b">a\n" + b"A" * size + b"\n" + b"(" * half + b")" * (size - half)
        index = sequencefiles.index(io.BytesIO(data), len(data))
        assert list(index.lengths) == [2 * size if more else size]


def names_of(data: bytes) -> tuple[sequencefiles.Index, list[tuple[str, str, str]]]:
    index = sequencefiles.index(io.BytesIO(data), len(data))
    read = sequencefiles.reading(io.BytesIO(data))
    rows = sequencefiles.rows(index, read, range(index.records), 0, 1000)
    return index, [
        (str(row["name"]), str(row["about"]), str(row["sequence"])) for row in rows
    ]


def test_the_name_is_the_first_word_behind_the_sign() -> None:
    index, found = names_of(b"> seq1 made up\nA\n>\t  two\nC\n>  \nG\n")
    assert found == [
        ("seq1", "made up", "A"),
        ("two", "", "C"),
        ("", "", "G"),
    ]
    read = sequencefiles.reading(
        io.BytesIO(b"> seq1 made up\nA\n>\t  two\nC\n>  \nG\n")
    )
    assert sequencefiles.matching(index, read, ["seq1"])[1] == 1


SEAM = "There is a “>” among the letters of sequence 1 (“a”)."


@pytest.mark.parametrize(
    "first",
    [
        b">a\nACGU>b second\n",  # the first file had no end of its last line
        b">a\nACGU\n\xef\xbb\xbf>b second\n",  # a byte order mark at the seam
        b">a\nACGU\xef\xbb\xbf>b second\n",  # both
        b">a\nAC\nGU>b second\n",
        b">a\n  1 AC GU>b second\n",
        b">a\n((..))\xef\xbb\xbf>b second\n",  # the mark leaves no doubt
    ],
)
def test_files_joined_without_an_end_of_line_are_parted(first: bytes) -> None:
    index, found = names_of(first + b"GGCC\n")
    assert [name for name, _, _ in found] == ["a", "b"]
    assert found[1] == ("b", "second", "GGCC")
    assert not any("among the letters" in note for note in index.notes)
    assert not any("printable" in note for note in index.notes)
    # and from where it is read again, it is the same
    assert "?" not in found[0][2]


@pytest.mark.parametrize(
    "data",
    [
        b">a\nACGU>b",  # also at the end of the file
        b">a\nACGU>b\n",
    ],
)
def test_a_sign_at_the_end_of_the_file_is_parted_too(data: bytes) -> None:
    assert names_of(data)[1] == [("a", "", "ACGU"), ("b", "", "")]


@pytest.mark.parametrize(
    ("data", "letters", "said"),
    [
        # behind a structure: which of them a “>” would be cannot be told safely
        (b">a\nGGGAAACCC\n(((...))) (-1.20)>b\nGG\n", "GGGAAACCC(((...)))", True),
        # behind what is no letter
        (b">a\nAC!>b\n", "AC!>b", True),
        # behind a “<” that it closes: a bracket, of which there is nothing to say
        (b">a\nAC<GU\nGU>b\n", "AC<GUGU>b", False),
    ],
)
def test_a_sign_that_may_be_a_bracket_is_said_not_parted(
    data: bytes, letters: str, said: bool
) -> None:
    index, found = names_of(data)
    assert len(found) == 1 and found[0][2].startswith(letters)
    notes = [note for note in index.notes if "“>” among the letters" in note]
    note = (
        SEAM + " Where two files were joined without the end of a line between them, "
        "ask your agent to join them again."
    )
    assert notes == ([note] if said else [])


def test_the_note_of_joined_records_counts_them() -> None:
    index, _ = names_of(b">a\nAC!>b\n>c\nGG\n>d\nAC!>e\n>f\n!>g\n")
    [note] = [note for note in index.notes if "among the letters" in note]
    assert note.startswith(SEAM) and note.endswith(
        "So is there one in 2 more of the sequences."
    )


def test_brackets_and_comments_are_no_seam() -> None:
    for data in (
        b">a\nGGGAAACCC\n<<<...>>>\n",
        b">SS_cons\n<<<:::>>>\n",
        b">a\n<<..\n..>>\n",
        b">a\n..>>\n",
        b">a\nAC\n;see >b\n",
        b">a\nAC\n;see \xef\xbb\xbf>b\n",
    ):
        index, found = names_of(data)
        assert len(found) == 1, data
        assert not any("among the letters" in note for note in index.notes), data


def test_a_sign_far_into_a_long_line_is_said(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(sequencefiles, "_BLOCK", 256)
    index, found = names_of(b">a\n" + b"A" * 2000 + b">b\nGG\n")
    assert len(found) == 1
    assert [note for note in index.notes if "among the letters" in note]
    # near the beginning of it, it is parted as in a short one
    index, found = names_of(b">a\nGG>b " + b"x" * 2000 + b"\nCC\n")
    assert [(name, sequence) for name, _, sequence in found] == [
        ("a", "GG"),
        ("b", "CC"),
    ]


@pytest.mark.parametrize(
    "energy",
    [
        b" -1.20",
        b"   -1.20  ",
        b"\t0.00",
        b" (-1.20 kcal/mol)",
        b" -1.20 kcal/mol",
        b" (-1.20) kcal/mol",
    ],
)
def test_an_energy_without_brackets_or_with_its_unit_is_no_letter(
    energy: bytes,
) -> None:
    index, found = seen(b">a\nGGGAAACCC\n(((...)))" + energy + b"\n")
    assert (found, index.letters) == ([("GGGAAACCC", "(((...)))")], "dna")
    assert index.notes == []
    # unpaired, with no bracket in the record at all
    _, found = seen(b">a\nGGGAAACCC\n........." + energy + b"\n")
    assert found == [("GGGAAACCC", ".........")]


def test_numbers_that_are_no_energy_stay_letters() -> None:
    for line in (b"GG 12", b"GG 1.", b"GG -x.5", b"1.5"):
        _, found = seen(b">a\n" + line + b"\n")
        assert found[0][1] is None


def test_inosine_is_a_letter_of_nucleotides() -> None:
    data = b">t\nGCGGAUUUAICUCAGUUIII\n"
    index, _ = seen(data)
    assert index.letters == "rna"
    read = sequencefiles.reading(io.BytesIO(data))

    def places(what: str, both: bool = False) -> list[tuple[int, str]]:
        sought = sequencefiles.motif(what, index.letters, both)
        found = sequencefiles.search(index, read, sought, range(1), 0, 100).hits
        return [(int(str(hit["from"])), str(hit["strand"])) for hit in found]

    assert places("AIC") == [(9, "+")]
    assert places("aNc") == [(9, "+")]
    # no code but N finds it, and it finds nothing but itself
    for what in ("ARC", "AAC", "AGC", "ADC", "AVC", "AHC"):
        assert places(what) == [], what
    assert places("IA") == []
    assert places("CG") == [(2, "+")]
    assert places("II") == [(18, "+"), (19, "+")]
    # the other strand of an I is an I
    assert (9, "-") in places("GIU", both=True)


def test_inosine_alone_does_not_make_a_protein() -> None:
    for letters, kind_ in ((b"ACGUIIACGU", "rna"), (b"GAGAGIGAGP", "protein")):
        assert seen(b">a\n" + letters + b"\n")[0].letters == kind_


def test_the_two_strands_of_rnacofold() -> None:
    data = b">a\nGGGAAA&UUUCCC\n((((((&)))))) ( -5.20)\n((((((&)))))) [ -5.40]\n"
    index, found = seen(data)
    assert index.letters == "rna"
    assert found == [("GGGAAA&UUUCCC", "((((((&))))))")]
    read = sequencefiles.reading(io.BytesIO(data))
    sought = sequencefiles.motif("AAU", index.letters, False)
    assert sequencefiles.search(index, read, sought, range(1), 0, 9).hits == []


@pytest.mark.parametrize("energy", [b"", b" (  0.00)", b"   0.00"])
@pytest.mark.parametrize(
    ("letters", "under"),
    [
        (b"GGGAAA&CCCAAA", b"......&......"),
        (b"GGG&AAA&CCC", b"...&...&..."),
        (b"GGG&", b"...&"),
    ],
)
def test_strands_with_nothing_paired(
    letters: bytes, under: bytes, energy: bytes
) -> None:
    data = b">a\n" + letters + b"\n" + under + energy + b"\n>b\nGGGAAACCCC\n"
    index, found = seen(data)
    assert found == [(letters.decode(), under.decode()), ("GGGAAACCCC", None)]
    assert (index.letters, list(index.lengths)) == ("dna", [len(letters), 10])
    assert index.notes == []


def test_strands_with_nothing_paired_under_gaps() -> None:
    """Without an energy, dots under gaps are gaps, with a second strand or not."""
    data = b">a\nGG-AAA&CCC\n......&..."
    _, found = seen(data + b" (  0.00)\n")
    assert found == [("GG-AAA&CCC", "......&...")]
    _, found = seen(data + b"\n")
    assert found == [("GG-AAA&CCC......&...", None)]


def test_strands_are_no_gaps_of_an_alignment() -> None:
    """Dots that end a record are gaps where all records are of one length with them. No
    gap has an ``&``."""
    _, found = seen(b">a\nGGAACC\n>b\nGGA\n...\n")
    assert found == [("GGAACC", None), ("GGA...", None)]
    _, found = seen(b">a\nGGAACC\n>b\nG&A\n.&.\n")
    assert found == [("GGAACC", None), ("G&A", ".&.")]


def test_a_line_that_ends_between_two_strands_is_letters() -> None:
    _, found = seen(b">a\nG\n&\nC\n")
    assert found == [("G&C", None)]
    _, found = seen(b">a\nG\n&\n")
    assert found == [("G&", None)]


# What the programs of the ViennaRNA package write -----------------------------------


@pytest.mark.parametrize(
    "energy",
    [
        b" (-23.07 = -18.05 +  -5.01)",  # RNAalifold, into a file
        b" ( -3.07 =  -2.05 +  -1.02)",
        b" (-23.07 = -18.05 +  -5.01 +  -0.01)",  # with reactivities
        b" (-23.07 = -18.05 +  -5.01) [sci = 0.9312]",
        b" (-1.20) [sci = -0.1]",
        b" {-23.07 = -18.05 +  -5.01 d=0.30}",  # the centroid
        b" {-23.07 = -18.05 +  -5.01 MEA=8.50}",
        b"  -5.00 0.5512",  # RNAsubopt --stochBT_en: and how likely it is
        b"  -5.00   1e-05",
        b"   0.00      1",
    ],
)
def test_the_parts_of_an_energy_are_no_letters(energy: bytes) -> None:
    index, found = seen(b">a\nGGGAAACCC\n(((...)))" + energy + b"\n")
    assert (found, index.letters) == ([("GGGAAACCC", "(((...)))")], "dna")
    assert index.notes == []
    _, found = seen(b">a\nGGGAAACCC\n........." + energy + b"\n")
    assert found == [("GGGAAACCC", ".........")]


def test_what_rnaalifold_writes_with_its_options() -> None:
    data = (
        b">RF1\nGGCC_UUCG_GGCCU\n((((.....))))... (-23.07 = -18.05 +  -5.01)\n"
        b"((((.....))))... [-23.47]\n"
        b"((((.....))))... {-23.07 = -18.05 +  -5.01 d=0.30}\n"
        b" frequency of mfe structure in ensemble 0.36; ensemble diversity 5.39 \n"
    ).replace(b")...", b")..")
    index, found = seen(data)
    assert found == [("GGCC_UUCG_GGCCU", "((((.....))))..")]
    assert index.letters == "rna"  # a “_” of the consensus is a gap, and no letter


@pytest.mark.parametrize("gap", [b"-", b"."])
def test_dots_with_an_energy_under_gaps_are_a_structure(gap: bytes) -> None:
    letters = b"GG" + gap + b"AAACC"
    data = b">a\n" + letters + b"\n........ (  0.00)\n>b\nGGGGAAACCCC\n"
    index, found = seen(data)
    assert found == [(letters.decode(), "........"), ("GGGGAAACCCC", None)]
    assert (index.letters, list(index.lengths), index.notes) == ("dna", [8, 11], [])
    # the first of two, as of RNAsubopt
    index, found = seen(b">a\n" + letters + b"\n........   0.00\n((....))  -1.00\n")
    assert found == [(letters.decode(), "........")]
    assert "more than one structure" in index.notes[0]
    # of another length it is left out, as any line of brackets is
    index, found = seen(b">a\n" + letters + b"\n....... (  0.00)\n")
    assert found == [(letters.decode(), None)]
    assert "not as long as its letters" in index.notes[0]


@pytest.mark.parametrize("numbers", [b"   -500    100", b"  -5.00   1.00", b" 0 0 "])
def test_what_stands_behind_a_sequence_of_rnasubopt_is_no_letter(
    numbers: bytes,
) -> None:
    under = b"(((...)))..  -5.00\n((.....))..  -4.80\n"
    data = b">a [100]\nGGGAAACCCAU" + numbers + b"\n" + under + b">b\nGG\n"
    index, found = seen(data)
    assert found == [("GGGAAACCCAU", "(((...))).."), ("GG", None)]
    assert (index.letters, list(index.lengths)) == ("rna", [11, 2])
    assert (list(index.gc), list(index.known)) == ([6, 2], [11, 2])
    assert "more than one structure" in index.notes[0]
    assert not index.aligned
    read = sequencefiles.reading(io.BytesIO(data))
    [row] = sequencefiles.rows(index, read, [0], 7, 3)
    assert (row["sequence"], row["structure"]) == ("CCA", "))."[:3])
    sought = sequencefiles.motif("NN", index.letters, False)
    found_ = sequencefiles.search(index, read, sought, range(2), 0, 99)
    assert found_.counted == 0  # the letters are known, each of them
    # one structure, and the sequence unpaired
    _, found = seen(b">a\nGGGA" + numbers + b"\n....   0.00\n")
    assert found == [("GGGA", "....")]
    # where no structure is as long without them, nobody can tell, and they are letters
    _, found = seen(b">a\nGGGA" + numbers + b"\n")
    assert found[0][0].startswith("GGGA") and len(found[0][0]) > 4


@pytest.mark.parametrize(
    ("letters", "signs"),
    [
        (b"GGGGAGGGGAGGGGAGGGG", b"++++.++++.++++.++++"),
        (b"ACGGGAGGGAGGGAGGGGU", b"((+++.+++.+++.+++))"),
        (b"GGGAGGGAGGGAGGGACGU", b"+++.+++.+++.+++...."),
    ],
)
def test_a_g_quadruplex_is_a_structure(letters: bytes, signs: bytes) -> None:
    """As ``RNAfold -g`` writes it, which has no bracket at all where nothing else is
    paired."""
    for energy in b"", b" (-38.23)":
        data = b">a\n" + letters + b"\n" + signs + energy + b"\n"
        assert seen(data)[1] == [(letters.decode(), signs.decode())]
    wrapped = letters[:10] + b"\n" + letters[10:] + b"\n" + signs[:10] + b"\n"
    data = b">a\n" + wrapped + signs[10:] + b"\n>SS_cons\n" + signs + b"\n"
    index, found = seen(data)
    assert found == [(letters.decode(), signs.decode()), (signs.decode(), None)]
    assert index.letters in ("rna", "dna") and index.notes == []


def test_of_very_many_structures_the_first_is_taken_too(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """More signs and more lines than one structure may have."""
    monkeypatch.setattr(sequencefiles, "LONGEST_STRUCTURE", 400)
    monkeypatch.setattr(sequencefiles, "_MOST_BRACKET_LINES", 30)
    monkeypatch.setattr(sequencefiles, "_UNDER", 800)
    monkeypatch.setattr(sequencefiles, "_FIRST_LOOK", 100)
    for first in b"(((...)))", b".........":
        for energy in b"", b"  -5.00":
            under = [first, *[b"((.....))", b"(.......)", b"........."] * 200]
            data = b">a\nGGGAA\nACCC\n" + b"".join(
                one + energy + b"\n" for one in under
            )
            index, found = seen(data + b">b\nGG\n")
            assert found == [("GGGAAACCC", first.decode()), ("GG", None)]
            assert len(index.notes) == 1 and "more than one" in index.notes[0]
    # and one that is longer than it may be stays letters, which is said
    size = 401
    data = b">a\n" + b"A" * size + b"\n" + b"(" * size + b"\n"
    index, _ = seen(data)
    assert list(index.lengths) == [2 * size]
    assert "brackets among the letters" in index.notes[0]
    # also on several lines, or with too much between them for an answer to read
    halves = b"(" * 201 + b"\n" + b")" * 201 + b"\n"
    index, _ = seen(b">a\n" + b"A" * 402 + b"\n" + halves)
    assert list(index.lengths) == [804]
    index, _ = seen(b">a\nAAAA\n((\n" + b"; a comment\n" * 200 + b"))\n")
    assert list(index.lengths) == [8]


def test_the_words_of_rnafold_are_no_signs_of_a_structure() -> None:
    data = (
        b">a\nGGGAAACCC\n(((..\n"
        b" frequency of mfe structure in ensemble 0.8; ensemble diversity 0.6\n.)))\n"
    )
    assert seen(data)[1] == [("GGGAAACCC", "(((...)))")]


def test_brackets_that_stay_among_the_letters_are_said() -> None:
    first = (
        "There are brackets among the letters of sequence 1 (“a”). If they are a "
        "structure, it is not written in a way that is read as one."
    )
    one = b">a\nGGGAAACCC\n(((...)))\n0.1 0.2 0.3\n"
    assert seen(one + b">b\nGG\n")[0].notes == [first]
    index, _ = seen(one + b">b\nGG[A/C]GG\n>c\nGG\n")
    assert index.notes == [first + " So it is with 1 more of the sequences."]
    # not where they are a structure by itself, or are left out
    for data in b">a\n((..))\n", b">a\nGGGAAACCC\n((...))\n":
        assert not any("brackets among" in note for note in seen(data)[0].notes)


def test_a_block_of_many_joined_records_is_looked_through_once() -> None:
    looked: list[int] = []

    class Block(bytes):
        def find(self, what: bytes, *of: int) -> int:  # type: ignore[override]
            if what == b"\n>":
                looked.append(1)
            return super().find(what, *of)

    scan = sequencefiles._Scan(lambda at, size: b"")
    data = b">a\n" + b"AC>b\n" * 2000 + b"GG\n>c\nGG\n"
    scan.take(Block(data), 0)
    scan.finish(len(data))
    assert len(scan.heads) == 2002
    assert len(looked) < 5


def test_what_each_run_and_each_gap_costs(monkeypatch: pytest.MonkeyPatch) -> None:
    """Each is a step of its own, so many of them end an answer sooner."""
    monkeypatch.setattr(sequencefiles, "_BLOCK", 256)
    monkeypatch.setattr(sequencefiles, "MOST_SEARCHED", 50_000)
    for line, aligned in (b"NA" * 5000, False), (b"N-" * 5000, True):
        data = b">a\n" + line + b"\n>b\n" + line + b"\n"
        if not aligned:
            data = data[: data.index(b">b")]
        index = sequencefiles.index(io.BytesIO(data), len(data))
        assert index.aligned == aligned
        read = sequencefiles.reading(io.BytesIO(data))
        sought = sequencefiles.motif("N", "dna", False)
        found = sequencefiles.search(index, read, sought, range(index.records), 0, 9)
        assert not found.whole and found.next is not None
    # of other letters the same bytes are one answer
    data = b">a\n" + b"CA" * 5000 + b"\n"
    index = sequencefiles.index(io.BytesIO(data), len(data))
    read = sequencefiles.reading(io.BytesIO(data))
    assert sequencefiles.search(index, read, sought, range(1), 0, 9).whole


def test_a_run_goes_on_over_however_many_gaps() -> None:
    """Whether the letter before a place is one of the run is told over all of them."""
    gaps = b"-" * 20_000
    data = b">a\nACN" + gaps + b"NNA\n>b\nACG" + gaps + b"NNA\n"
    index = sequencefiles.index(io.BytesIO(data), len(data))
    read = sequencefiles.reading(io.BytesIO(data))
    sought = sequencefiles.motif("N", index.letters, False)
    for record, told in (0, []), (1, [(20_004, 20_005)]):
        only = range(record, record + 1)
        found = sequencefiles.search(index, read, sought, only, 20_002, 9)
        assert [(hit["from"], hit["to"]) for hit in found.hits] == told
