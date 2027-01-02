"""``GET /workspace/projects/{project}/sequences`` and ``…/sequences/find``: what a
viewer needs of a FASTA file. Every sequence here is invented."""

import asyncio
import gzip
import io
import os
import random
import subprocess
import sys
import textwrap
import threading
import time
import tracemalloc
import zipfile
from pathlib import Path
from typing import Any
from urllib.parse import quote

import h11
import pytest
import test_structures_api
from fastapi import FastAPI
from fastapi.testclient import TestClient
from test_arrays_api import _Clock, asgi_request, counted, then_change
from test_structures_api import (
    AGENT,
    CHANGED,
    LOCAL,
    MISSING,
    PERSON,
    Lab,
    sha256,
)
from test_workspace_changes_api import until

from isd_studio import sequences_api, structures_api
from isd_studio.changes_api import Reader
from isd_studio.sequences_api import sequences_router
from isd_studio.workspace import sequencefiles
from isd_workspace_protocol.sequences import SequenceFile, SequenceHits
from isd_workspace_protocol.state import Actor

lab = test_structures_api.lab  # the fixture: a project with records

CHANGING = "The file changes while it is read. Try again once it is written."
SUFFIX = (
    "Sequences are shown from FASTA files: .fa, .fasta, .fna, .ffn, .frn, .faa, .fas "
    "and .afa. Open one of those."
)
RNA = b">hp a hairpin\nGGGAAACCC\n(((...))) (-1.20)\n>tail\nacguacgu\n"


def client_of(lab: Lab, actor: Actor = PERSON) -> TestClient:
    """One service: what it remembers of a file lasts as long as this."""
    app = FastAPI()
    app.include_router(sequences_router(lab.projects, lambda: Reader(actor)))
    return TestClient(app)


def ask(
    lab: Lab,
    ref: str,
    route: str = "sequences",
    actor: Actor = PERSON,
    client: TestClient | None = None,
    start: int | None = None,
    **query: Any,
) -> Any:
    if start is not None:
        query["from"] = start
    path = f"/workspace/projects/{lab.number}/{route}"
    reply = (client or client_of(lab, actor)).get(path, params={"ref": ref, **query})
    assert str(lab.tmp.parent) not in reply.text, "a path of this computer"
    return reply


def read(lab: Lab, ref: str, **query: Any) -> SequenceFile:
    reply = ask(lab, ref, **query)
    assert reply.status_code == 200, reply.text
    return SequenceFile.model_validate(reply.json())


def hits(lab: Lab, ref: str, what: str, **query: Any) -> SequenceHits:
    reply = ask(lab, ref, "sequences/find", what=what, **query)
    assert reply.status_code == 200, reply.text
    return SequenceHits.model_validate(reply.json())


def places(found: SequenceHits) -> list[tuple[int, int, int, str]]:
    return [(one.nth, one.from_, one.to, one.strand) for one in found.hits]


def got(lab: Lab, data: bytes, name: str = "a.fa", **query: Any) -> SequenceFile:
    ref, _ = lab.add(name, data)
    return read(lab, ref, **query)


def refused(
    lab: Lab,
    data: bytes,
    name: str = "a.fa",
    route: str = "sequences",
    status: int = 422,
    **query: Any,
) -> str:
    ref, _ = lab.add(name, data)
    reply = ask(lab, ref, route, **query)
    assert reply.status_code == status, reply.text
    return str(reply.json()["detail"])


def row(nth: int, name: str, sequence: str, **more: Any) -> dict[str, Any]:
    upper = sequence.upper()
    return {
        "nth": nth,
        "name": name,
        "about": "",
        "length": len(sequence),
        "gc": sum(upper.count(c) for c in "GC"),
        "known": sum(upper.count(c) for c in "ACGTU"),
        "folded": False,
        "sequence": sequence,
        "structure": None,
        **more,
    }


# What is answered ------------------------------------------------------------------


def test_the_records_of_a_file(lab: Lab) -> None:
    ref, _ = lab.add("a.fa", RNA)
    reply = ask(lab, ref, across=100)
    assert reply.status_code == 200, reply.text
    assert reply.headers["cache-control"] == "no-store"
    body = reply.json()
    assert body.pop("lineage")
    assert body.pop("rev") > 0
    assert body.pop("ref") == {"uri": f"{ref}?v={sha256(RNA)}", "label": "a.fa"}
    assert body == {
        "state": "current",
        "notes": [],
        "letters": "rna",
        "aligned": False,
        "records": 2,
        "total": 2,
        "named": None,
        "shortest": 8,
        "longest": 9,
        "sum": 17,
        "from": 0,
        "rows": [
            row(
                1,
                "hp",
                "GGGAAACCC",
                about="a hairpin",
                folded=True,
                structure="(((...)))",
            ),
            row(2, "tail", "acguacgu"),
        ],
    }


def test_without_across_a_row_has_no_letters(lab: Lab) -> None:
    found = got(lab, RNA)
    assert [(one.sequence, one.structure, one.length) for one in found.rows] == [
        ("", None, 9),
        ("", None, 8),
    ]


def test_some_letters_of_some_rows(lab: Lab) -> None:
    ref, _ = lab.add("a.fa", b"".join(b">s%d\n%s\n" % (n, b"ACGT" * n) for n in (1, 5)))
    found = read(lab, ref, **{"from": 1}, limit=1, left=2, across=3)
    assert (found.from_, found.total, [r.sequence for r in found.rows]) == (
        1,
        2,
        ["GTA"],
    )
    assert read(lab, ref, left=19, across=5).rows[1].sequence == "T"
    assert read(lab, ref, left=20, across=5).rows[1].sequence == ""
    assert read(lab, ref, **{"from": 5}).rows == []


DESCRIBED = (
    b">x1 DEAD-box RNA helicase [Vibrio cholerae] TE=5\nA\n"
    b">DEAD2 hypothetical protein\nC\n"
    b">x3\thelicase, RNA\tDEAD\nG\n"
    b">x4 TE=50\nT\n"
)


@pytest.mark.parametrize(
    ("find", "found", "named"),
    [
        # both words, in any order, wherever they stand behind ">"
        ("RNA helicase", [1, 3], 0),
        ("helicase rna", [1, 3], 0),
        ("Vibrio", [1], 0),
        ("TE=5", [1, 4], 0),
        ("DEAD", [1, 2, 3], 1),
        ("x3 dead", [3], 0),  # one word of the name and one of the rest
        ("x", [1, 3, 4], 3),
        ("x1 x3", [], 0),  # all of them, in one line
        ("  vibrio \t te=5 ", [1], 0),
        ("dead helicase nothing", [], 0),
    ],
)
def test_records_by_words_of_the_line_of_their_name(
    lab: Lab, find: str, found: list[int], named: int
) -> None:
    got_ = got(lab, DESCRIBED, find=find)
    assert ([r.nth for r in got_.rows], got_.total, got_.named) == (
        found,
        len(found),
        named,
    )
    assert got_.records == 4


def test_words_are_counted_over_all_pages(lab: Lab) -> None:
    ref, _ = lab.add("a.fa", DESCRIBED)
    client = client_of(lab)
    for start in (0, 1, 2, 3):
        page = read(lab, ref, client=client, find="dead", limit=1, **{"from": start})
        assert (page.total, page.named) == (3, 1)
        assert [r.nth for r in page.rows] == [1, 2, 3][start : start + 1]
    # without words there is nothing to say of names
    for nothing in ("", "   \t "):
        page = read(lab, ref, client=client, find=nothing)
        assert (page.total, page.named) == (4, None)


def test_words_whatever_the_letters_of_a_line(lab: Lab) -> None:
    data = (
        ">alpha\nA\n>Beta_2\nC\n>gamma Straße µ-crystallin\nG\n>µRNA beta\nT\n"
    ).encode()
    ref, _ = lab.add("a.fa", data)
    found = read(lab, ref, find="BETA")
    assert (found.total, found.named, [r.nth for r in found.rows]) == (2, 1, [2, 4])
    assert [r.name for r in read(lab, ref, find="μrna").rows] == ["µRNA"]
    assert [r.nth for r in read(lab, ref, find="STRAẞE μ-CRYS").rows] == [3]
    assert read(lab, ref, find="zzz").total == 0
    # two signs that are letters of ASCII in small letters: Kelvin's and a dotted I
    signs, _ = lab.add(
        "k.fa", ">a \u212a-ras \u00b5\nA\n>b \u0130 \u00b5\nC\n".encode()
    )
    assert [r.nth for r in read(lab, signs, find="k-ras").rows] == [1]
    assert [r.nth for r in read(lab, signs, find="i").rows] == [2]
    # a line that is not UTF-8, and one longer than what is shown of it
    long = b">a caf\xe9 " + b"x" * 5000 + b" needle\nA\n>b\nC\n"
    ref, _ = lab.add("b.fa", long)
    for words in ("needle", "café needle"):
        [one] = read(lab, ref, find=words).rows
        assert (one.nth, one.cut, len(one.about)) == (1, True, 2000)
    # no line of a name, no words of it
    ref, _ = lab.add("c.fa", b"ACGT\n")
    assert (read(lab, ref, find="a").total, read(lab, ref, find="a").named) == (0, 0)


def test_the_brackets_of_rnafold_and_of_a_structure_of_its_own_lines(
    lab: Lab,
) -> None:
    data = (
        b">one\nGGGGAAAACCCC\n((((....)))) ( -4.50)\n"
        b">two\nGGGAAA\nCCCAAA\n(((...\n)))... (-1.00)\n"
        b">none\nAAAAAA\n...... (  0.00)\n"
    )
    found = got(lab, data, across=100)
    assert [(r.sequence, r.structure, r.length) for r in found.rows] == [
        ("GGGGAAAACCCC", "((((....))))", 12),
        ("GGGAAACCCAAA", "(((...)))...", 12),
        ("AAAAAA", "......", 6),
    ]
    assert found.letters == "rna" if b"U" in data else "dna"
    assert found.notes == []


def test_brackets_of_another_length_are_left_out(lab: Lab) -> None:
    data = b">ok\nGGGAAACCC\n>bad one\nGGGAAACCC\n((...))\n>worse\nACGU\n(())()\n"
    found = got(lab, data, across=100)
    assert [(r.sequence, r.folded) for r in found.rows] == [
        ("GGGAAACCC", False),
        ("GGGAAACCC", False),
        ("ACGU", False),
    ]
    assert found.notes == [
        (
            "The line of brackets under sequence 2 (“bad”) is not as long as its "
            "letters, so it is left out. So are those under 1 more of the sequences."
        )
    ]


def test_an_alignment(lab: Lab) -> None:
    data = b">a\nGG-ACU\n..ACGU\n>b\nGGAACU--ACGU\n>c\n------------\n"
    found = got(lab, data, "a.afa", across=100)
    assert (found.aligned, found.shortest, found.longest) == (True, 12, 12)
    assert [r.sequence for r in found.rows] == [
        "GG-ACU..ACGU",
        "GGAACU--ACGU",
        "-" * 12,  # gaps alone are no brackets
    ]
    assert [r.folded for r in found.rows] == [False] * 3


def test_dots_under_letters_with_gaps_are_gaps(lab: Lab) -> None:
    data = b">a\nAC-GU\n.....\n>b\nACGU\n....\n>c\nA.CG\n....\n"
    found = got(lab, data, across=100)
    assert [(r.length, r.folded) for r in found.rows] == [
        (10, False),
        (4, True),
        (8, False),
    ]


@pytest.mark.parametrize(
    ("data", "letters"),
    [
        (b">a\nACGUACGUN\n", "rna"),
        (b">a\nACGTacgt\n", "dna"),
        (b">a\nGGCCGGCCAA\n", "dna"),
        (b">a\nACGUACGTACGU\n", "rna"),  # both, and more U
        (b">a\nACGUACGURYSWKM\n", "other"),  # codes, but no protein
        (b">a\nACGUACGUACGUACGUACGUACGURY\n", "rna"),
        (b">a\nMKVLAAGIEELQ\n", "protein"),
        (b">a\nGAGAGAGPQ\n", "protein"),
        (b">a\nMKV123!!\n", "other"),
        (b">a\n----\n", "other"),
        (b"", "other"),
    ],
)
def test_what_the_letters_are(lab: Lab, data: bytes, letters: str) -> None:
    found = got(lab, data)
    assert found.letters == letters
    # G and C and the known are counted for nucleotides only
    assert all((r.gc is None) == (letters not in ("rna", "dna")) for r in found.rows)


def test_a_file_without_a_line_of_a_name_and_one_that_is_empty(lab: Lab) -> None:
    found = got(lab, b";an old comment\nACGU acgu\n  ACGU\n", across=50)
    assert [(r.name, r.sequence) for r in found.rows] == [("", "ACGUacguACGU")]
    empty = got(lab, b"")
    assert (empty.records, empty.rows, empty.shortest, empty.sum) == (0, [], 0, 0)
    assert got(lab, b"\n;only a comment\n\n").records == 0


def test_comments_numbers_and_letters_that_are_not_printable(lab: Lab) -> None:
    data = b">a\n; comment\n  1 acgt ACGT\n 11 NN*.\n>b\nAC\x01G\xc3\xa9\n"
    found = got(lab, data, across=50)
    assert [r.sequence for r in found.rows] == ["acgtACGTNN*.", "AC?G??"]
    assert found.notes == [
        (
            "Some letters are not printable ASCII and are shown as “?”, first in "
            "sequence 2 (“b”)."
        )
    ]


def test_names_that_are_not_utf_8_or_long(lab: Lab) -> None:
    long = b"n" * 1500
    data = b">caf\xe9 \xb5g\nA\n>" + long + b" x\nC\n>s " + b"a" * 2500 + b"\nG\n"
    found = got(lab, data)
    assert [(r.name, r.about, r.cut) for r in found.rows] == [
        ("café", "µg", False),
        ("n" * 1000, "x", True),
        ("s", "a" * 2000, True),
    ]
    assert found.notes == [
        (
            "Some names are not UTF-8, so they are read as Windows-1252: check "
            "accented letters and signs such as µ."
        )
    ]
    # the whole name is looked through, not what is shown of it
    ref, _ = lab.add("a.fa", b">" + b"n" * 1200 + b"end\nAAC\n")
    assert read(lab, ref, find="nend").total == 1
    [hit] = hits(lab, ref, "AAC").hits
    assert (len(hit.name), hit.cut) == (1000, True)


def test_an_answer_has_a_most_of_letters(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(sequencefiles, "MOST_LETTERS", 25)
    ref, _ = lab.add("a.fa", b"".join(b">s%d\nACGTACGTAC\n" % n for n in range(9)))
    found = read(lab, ref, across=10)
    assert ([len(r.sequence) for r in found.rows], found.total) == ([10, 10], 9)
    assert len(read(lab, ref, across=8).rows) == 3
    assert len(read(lab, ref).rows) == 9  # without letters, all that were asked
    # at least one row, with all its letters
    client = client_of(lab)  # made while as many letters could be asked of a row
    monkeypatch.setattr(sequencefiles, "MOST_LETTERS", 3)
    [only] = read(lab, ref, client=client, across=10).rows
    assert only.sequence == "ACGTACGTAC"


# Motifs ----------------------------------------------------------------------------


def test_where_a_motif_stands(lab: Lab) -> None:
    data = b">a\nCAGGA\nUCCGG\n>b\naaGGAuccAA\n"
    ref, _ = lab.add("a.fa", data)
    reply = ask(lab, ref, "sequences/find", what="GGAUCC")
    assert reply.status_code == 200, reply.text
    body = reply.json()
    assert (body.pop("lineage") != "", body.pop("rev") > 0) == (True, True)
    assert body.pop("ref") == {"uri": f"{ref}?v={sha256(data)}", "label": "a.fa"}
    assert body == {
        "state": "current",
        "notes": [],
        "hits": [
            {"nth": 1, "name": "a", "from": 3, "to": 8, "strand": "+"},
            {"nth": 2, "name": "b", "from": 3, "to": 8, "strand": "+"},
        ],
        "counted": 2,
        "whole": True,
        "next": None,
    }
    # that one lies across two lines of the first record; and with codes
    assert places(hits(lab, ref, "AUCCG")) == [(1, 5, 9, "+")]
    assert places(hits(lab, ref, "GGWYC")) == [(1, 3, 7, "+"), (2, 3, 7, "+")]
    assert places(hits(lab, ref, "GGNNYC")) == [(1, 3, 8, "+"), (2, 3, 8, "+")]


def test_the_other_strand(lab: Lab) -> None:
    ref, _ = lab.add("a.fa", b">a\nAAACCCGGGTTT\n")
    # AAAC and its reverse complement GTTT
    assert places(hits(lab, ref, "AAAC", both=1)) == [(1, 1, 4, "+"), (1, 9, 12, "-")]
    assert places(hits(lab, ref, "AAAC")) == [(1, 1, 4, "+")]
    # one that is its own reverse complement is given once
    assert places(hits(lab, ref, "CCGG", both=1)) == [(1, 5, 8, "+")]
    # both strands at one place
    assert places(hits(lab, ref, "SS", both=1))[:2] == [(1, 4, 5, "+"), (1, 5, 6, "+")]
    at = places(hits(lab, ref, "NN", both=1))
    assert at == [] or len(at) == 11  # NN is its own reverse complement
    twice = places(hits(lab, ref, "RR", both=1))
    assert twice[:2] == [(1, 1, 2, "+"), (1, 2, 3, "+")]


def test_an_n_of_the_file_is_found_by_an_n_only(lab: Lab) -> None:
    ref, _ = lab.add("a.fa", b">a\nANNRACCCCCCCCCCCCCCC\n")
    assert places(hits(lab, ref, "AA")) == []
    assert places(hits(lab, ref, "ANNRA")) == [(1, 1, 5, "+")]
    # and a code of the file by one that takes all its bases
    assert places(hits(lab, ref, "DR")) == [(1, 4, 5, "+")]


def test_a_motif_in_an_alignment_passes_over_gaps(lab: Lab) -> None:
    data = b">a\nAC--GU.AC\n>b\n-ACGUAC--\n"
    ref, _ = lab.add("a.afa", data)
    assert places(hits(lab, ref, "CGUA")) == [(1, 2, 8, "+"), (2, 3, 6, "+")]
    assert places(hits(lab, ref, "ACG", both=1)) == [
        (1, 1, 5, "+"),
        (1, 2, 6, "-"),
        (2, 2, 4, "+"),
        (2, 3, 5, "-"),
    ]
    # in a file that is not aligned, gaps stand between the letters
    ref, _ = lab.add("b.fa", b">a\nAC--GU\n>b\nAAA\n")
    assert places(hits(lab, ref, "CG")) == []


def test_a_motif_of_proteins_and_of_other_letters(lab: Lab) -> None:
    ref, _ = lab.add("a.faa", b">a\nMKVLmkvlM*\n")
    assert places(hits(lab, ref, "kXl")) == [(1, 2, 4, "+"), (1, 6, 8, "+")]
    assert places(hits(lab, ref, "M*")) == [(1, 9, 10, "+")]
    assert places(hits(lab, ref, "XM"))[-1] == (1, 8, 9, "+")
    # the other strand is of nucleotides, and who asks for it is told
    found = hits(lab, ref, "VK", both=1)
    assert (places(found), found.notes) == (
        [],
        [
            (
                "The other strand is looked for in RNA and DNA only, and this file is "
                "read as neither."
            )
        ],
    )
    assert hits(lab, ref, "VK").notes == []
    ref, _ = lab.add("b.fa", b">a\n12!?x!?\n")  # numbers that begin a line are none
    assert places(hits(lab, ref, "!?")) == [(1, 1, 2, "+"), (1, 4, 5, "+")]


def test_the_hits_of_one_record_and_after_a_place(lab: Lab) -> None:
    data = b">a\n" + b"GC" * 10 + b"\n>b\n" + b"GC" * 3 + b"\n"
    ref, _ = lab.add("a.fa", data)
    first = hits(lab, ref, "GC", limit=4)
    assert places(first) == [(1, n, n + 1, "+") for n in (1, 3, 5, 7)]
    assert (first.counted, first.whole, first.next) == (13, True, "1:7")
    rest = hits(lab, ref, "GC", after=first.next, limit=1000)
    assert (len(rest.hits), rest.counted, rest.next) == (9, 9, None)
    assert places(rest)[0] == (1, 9, 10, "+")
    one = hits(lab, ref, "GC", nth=2)
    assert places(one) == [(2, 1, 2, "+"), (2, 3, 4, "+"), (2, 5, 6, "+")]
    assert places(hits(lab, ref, "GC", nth=2, after="2:3")) == [(2, 5, 6, "+")]
    assert hits(lab, ref, "GC", after="3:0").hits == []


def test_a_search_goes_a_way_and_says_where_to_go_on(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(sequencefiles, "MOST_SEARCHED", 3000)
    monkeypatch.setattr(sequencefiles, "_BLOCK", 256)
    monkeypatch.setattr(sequencefiles, "_CHUNK", 256)
    ref, _ = lab.add("a.fa", b">a\n" + b"A" * 20_000 + b"TTTT\n>b\nTTTT\n")
    client = client_of(lab)
    found: list[tuple[int, int, int, str]] = []
    after, asked = "", 0
    while True:
        page = hits(lab, ref, "TTTT", after=after, client=client)
        asked += 1
        found += places(page)
        if page.next is None:
            break
        assert not page.whole
        after = page.next
    assert found == [(1, 20_001, 20_004, "+"), (2, 1, 4, "+")]
    assert page.whole and 5 < asked < 20


# Letters that are not known --------------------------------------------------------

# Record 1: N at 1-8 across two lines, 13-14 and 19-22. Record 2 begins with more.
UNKNOWN = b">c1\nNNNNN\nNNNacgtnNACGTNNNN\n>c2\nNNACGT\n"


def test_a_motif_of_n_alone_is_the_runs_of_n_in_the_file(lab: Lab) -> None:
    ref, _ = lab.add("a.fa", UNKNOWN)
    every = [(1, 1, 8), (1, 13, 14), (1, 19, 22), (2, 1, 2)]
    runs = [(*one, "+") for one in every]
    for what in ("N", "n", "Nn"):
        found = hits(lab, ref, what)
        assert (places(found), found.counted, found.whole, found.next) == (
            runs,
            4,
            True,
            None,
        )
    assert places(hits(lab, ref, "N", both=1)) == runs  # the other strand says no more
    # only those at least as long as what was asked
    assert places(hits(lab, ref, "NNN")) == [runs[0], runs[2]]
    assert places(hits(lab, ref, "NNNNNNNN")) == [runs[0]]
    assert places(hits(lab, ref, "N" * 9)) == []
    # in another motif an N is any letter, as it was
    assert places(hits(lab, ref, "NA"))[0] == (1, 8, 9, "+")
    # and a code of the file that is no N is not unknown in this sense
    ref, _ = lab.add("b.fa", b">a\nACGTRYNACGTACGTACGTAC\n")
    assert places(hits(lab, ref, "N")) == [(1, 7, 7, "+")]


def test_runs_one_at_a_time_and_from_a_place(lab: Lab) -> None:
    ref, _ = lab.add("a.fa", UNKNOWN)
    seen, after = [], ""
    for left in (4, 3, 2, 1):
        page = hits(lab, ref, "N", limit=1, after=after)
        assert (page.counted, page.whole) == (left, True)
        seen += places(page)
        after = page.next or ""
    assert not after
    assert [one[:3] for one in seen] == [(1, 1, 8), (1, 13, 14), (1, 19, 22), (2, 1, 2)]
    # a run that began at or before the column of "after" is not told
    for column, first in [(0, (1, 1)), (1, (1, 13)), (3, (1, 13)), (8, (1, 13))]:
        assert places(hits(lab, ref, "N", after=f"1:{column}"))[0][:2] == first
    assert places(hits(lab, ref, "N", after="1:12"))[0][:2] == (1, 13)
    assert places(hits(lab, ref, "N", after="1:13"))[0][:2] == (1, 19)
    assert places(hits(lab, ref, "N", after="1:999"))[0][:2] == (2, 1)
    assert places(hits(lab, ref, "N", nth=2)) == [(2, 1, 2, "+")]


@pytest.mark.parametrize("before", [0, 300])
def test_a_run_longer_than_an_answer_looks_through_is_told_once_and_whole(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, before: int
) -> None:
    monkeypatch.setattr(sequencefiles, "MOST_SEARCHED", 200)
    monkeypatch.setattr(sequencefiles, "_BLOCK", 128)
    monkeypatch.setattr(sequencefiles, "_CHUNK", 128)
    letters = "A" * before + "N" * 1000 + "ACGT" * 100 + "NN" + "A" * 300
    lines = "\n".join(letters[i : i + 60] for i in range(0, len(letters), 60))
    ref, _ = lab.add("a.fa", f">a\n{lines}\n>b\nNACGTACGTACGT\n".encode())
    client = client_of(lab)
    found: list[tuple[int, int, int, str]] = []
    after, asked = "", 0
    while True:
        page = hits(lab, ref, "NN", after=after, client=client)
        asked += 1
        found += places(page)
        if page.next is None:
            break
        assert not page.whole and page.next != after
        after = page.next
    assert found == [
        (1, before + 1, before + 1000, "+"),
        (1, before + 1401, before + 1402, "+"),
    ]
    assert page.whole and asked > 3
    # from within the long run, block by block, and it is not told again
    first = hits(lab, ref, "NN", after=f"1:{before + 100}", client=client)
    assert first.next is not None and places(first) == []


def test_a_run_of_n_in_an_alignment_goes_over_its_gaps(lab: Lab) -> None:
    # columns 1, 2, 4 and 7 are N, with gaps between them
    ref, _ = lab.add("a.afa", b">a\nNN-N--NACG\n>b\nACGTACGTAC\n")
    assert read(lab, ref).aligned
    assert places(hits(lab, ref, "NNNN")) == [(1, 1, 7, "+")]
    assert places(hits(lab, ref, "NNNNN")) == []
    for column in (1, 2, 3, 5, 6, 7):  # it began before: not told from within
        assert places(hits(lab, ref, "N", after=f"1:{column}")) == [], column
    # where nothing is aligned, a gap ends a run
    ref, _ = lab.add("b.fa", b">a\nNN-NN\n")
    assert places(hits(lab, ref, "N")) == [(1, 1, 2, "+"), (1, 4, 5, "+")]


def test_the_unknown_letters_of_proteins_are_x(lab: Lab) -> None:
    ref, _ = lab.add("a.faa", b">p\nMKXXXxxVLXM\n")
    assert read(lab, ref).letters == "protein"
    assert places(hits(lab, ref, "X")) == [(1, 3, 7, "+"), (1, 10, 10, "+")]
    assert places(hits(lab, ref, "xx", both=1)) == [(1, 3, 7, "+")]
    assert places(hits(lab, ref, "KX"))[0] == (1, 2, 3, "+")  # any letter here


# How far a search goes -------------------------------------------------------------


def test_until_ends_a_search_before_a_place(lab: Lab) -> None:
    data = b">a\n" + b"GC" * 10 + b"\n>b\n" + b"GC" * 3 + b"\n"
    ref, _ = lab.add("a.fa", data)

    def told(what: str = "GC", **query: Any) -> tuple[list[int], int, bool, Any]:
        page = hits(lab, ref, what, **query)
        return [one.from_ for one in page.hits], page.counted, page.whole, page.next

    assert told(until="1:7") == ([1, 3, 5], 3, False, None)
    # one that begins right before it and ends behind it is told; one at it is not
    assert told(until="1:8") == ([1, 3, 5, 7], 4, False, None)
    assert told("GCGCGC", until="1:4") == ([1, 3], 2, False, None)
    assert told(until="1:1") == ([], 0, False, None)
    assert told(until="1:0") == ([], 0, False, None)
    assert told(until="2:0", after="1:15") == ([17, 19], 2, False, None)
    assert told(until="2:4", nth=2) == ([1, 3], 2, False, None)
    # whole: whether that was to the end of the file, or of the record of "nth"
    assert told(until="2:6", nth=2)[2] is False
    assert told(until="2:7", nth=2) == ([1, 3, 5], 3, True, None)
    assert told(until="3:0")[2:] == (True, None)
    assert told(until="2:0", nth=1)[1:] == (10, True, None)
    # before "after" there is nothing, which is no error
    for after, before in [("1:9", "1:3"), ("1:9", "1:10"), ("2:0", "1:5")]:
        assert told(after=after, until=before) == ([], 0, False, None)
    # where there are more hits than the answer takes, "next" goes on towards it
    assert told(until="1:11", limit=2) == ([1, 3], 5, False, "1:3")
    assert told(until="1:11", limit=2, after="1:7") == ([9], 1, False, None)
    for wrong in ("x", "0:4", "1", "1:2:3"):
        reply = ask(lab, ref, "sequences/find", what="GC", until=wrong)
        assert (reply.status_code, reply.json()["detail"]) == (
            422,
            "“until” takes a record and a column, such as 3:120.",
        )


def test_until_and_runs_of_n(lab: Lab) -> None:
    ref, _ = lab.add("a.fa", UNKNOWN)
    # a run that begins before it is told whole; one that begins at it is not
    assert places(hits(lab, ref, "N", until="1:3")) == [(1, 1, 8, "+")]
    assert places(hits(lab, ref, "N", until="1:13")) == [(1, 1, 8, "+")]
    assert places(hits(lab, ref, "N", until="1:14")) == [
        (1, 1, 8, "+"),
        (1, 13, 14, "+"),
    ]
    assert places(hits(lab, ref, "N", after="1:12", until="1:19")) == [(1, 13, 14, "+")]
    ref, _ = lab.add("b.afa", b">a\nAC-GN--NNA\n>b\nACGTACGTAC\n")
    assert places(hits(lab, ref, "N", until="1:6")) == [(1, 5, 9, "+")]
    assert places(hits(lab, ref, "G-".replace("-", "N"), until="1:5")) == [
        (1, 4, 5, "+")
    ]
    assert places(hits(lab, ref, "CG", until="1:3")) == [(1, 2, 4, "+")]
    assert places(hits(lab, ref, "CG", until="1:2")) == []


@pytest.mark.parametrize("what", ["ACGTAC", "N"])
def test_nothing_is_read_for_what_is_behind_until(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, what: str
) -> None:
    line = b"ACGTACGTAC" * 8 + b"\n"
    letters = 60_000 * 80
    ref, _ = lab.add("a.fa", b">a\n" + line * 60_000 + b">b\n" + line * 60_000)
    seen = bytes_read(monkeypatch)
    client = client_of(lab)
    read(lab, ref, client=client)
    for after, before in [(0, 20_000), (letters - 40_000, letters - 20_000)]:
        seen.clear()
        page = hits(
            lab, ref, what, after=f"1:{after}", until=f"1:{before}", client=client
        )
        assert page.next is None or page.counted > len(page.hits)
        assert 0 < sum(seen) < 400_000, sum(seen)
    seen.clear()
    hits(lab, ref, what, after=f"1:{letters - 40_000}", client=client)
    assert sum(seen) > 4_000_000  # without it, on through what follows


# What is looked for ----------------------------------------------------------------

ALONE = (
    "A motif takes 2 letters at least. Only {0} can be looked for alone: it finds the "
    "letters that are written {0}."
)
TOO_LONG = "A motif takes 5,000 letters at most. Look for a part of it."


@pytest.mark.parametrize(
    ("data", "what", "said"),
    [
        (b">a\nACGU\n", "", ALONE.format("N")),
        (b">a\nACGU\n", "A", ALONE.format("N")),
        (b">a\nACGT\n", "X", ALONE.format("N")),
        (b">a\nMKVL\n", "M", ALONE.format("X")),
        (b">a\nMKVL\n", "N", ALONE.format("X")),
        (b">a\n!!12\n", "N", "A motif takes 2 letters at least."),
        (b">a\nACGU\n", "A" * 5001, TOO_LONG),
        (b">a\nACGU\n", "N" * 5001, TOO_LONG),
        (b">a\nACGU\n", "A" * 20_000, TOO_LONG),
    ],
)
def test_a_motif_too_short_or_too_long_is_said_in_a_sentence(
    lab: Lab, data: bytes, what: str, said: str
) -> None:
    assert refused(lab, data, route="sequences/find", what=what) == said


def test_without_what_the_sentence_is_the_same(lab: Lab) -> None:
    assert refused(lab, b">a\nACGU\n", route="sequences/find") == ALONE.format("N")


def revcomp(letters: str) -> str:
    return letters[::-1].translate(str.maketrans("ACGT", "TGCA"))


def test_a_motif_of_5000_letters_across_lines_and_blocks(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(sequencefiles, "_BLOCK", 512)
    monkeypatch.setattr(sequencefiles, "_CHUNK", 1024)
    rng = random.Random(9)
    insert = "".join(rng.choices("ACGT", k=5000))
    first = "".join(rng.choices("ACGT", k=7001)) + insert + "ACGTACGT" + insert
    other = "ACGT" * 30 + revcomp(insert) + insert[:4999]
    data = "".join(
        f">{name}\n" + "".join(text[i : i + 70] + "\n" for i in range(0, len(text), 70))
        for name, text in (("a", first), ("b", other))
    )
    ref, _ = lab.add("a.fa", data.encode())
    client = client_of(lab)
    expected = [
        (1, 7002, 12_001, "+"),
        (1, 12_010, 17_009, "+"),
    ]
    assert places(hits(lab, ref, insert, client=client)) == expected
    assert places(hits(lab, ref, insert, client=client, both=1)) == [
        *expected,
        (2, 121, 5120, "-"),
    ]
    assert places(hits(lab, ref, insert.lower(), client=client)) == expected
    # one letter of it changed, and it is not there
    changed = (
        insert[:2500] + "ACGT"[("ACGT".index(insert[2500]) + 1) % 4] + insert[2501:]
    )
    assert places(hits(lab, ref, changed, client=client, both=1)) == []
    # and it is found where an answer can look only a little way at a time
    monkeypatch.setattr(sequencefiles, "MOST_SEARCHED", 2000)
    seen: list[tuple[int, int, int, str]] = []
    after = ""
    while True:
        page = hits(lab, ref, insert, client=client, after=after, both=1)
        seen += places(page)
        if page.next is None:
            break
        after = page.next
    assert seen == [*expected, (2, 121, 5120, "-")]


def test_the_longest_motif_fits_the_request_line(lab: Lab) -> None:
    """The service's server takes a request line of 16 KiB with its headers, as it
    comes in pieces; a “*” is sent as three letters."""
    connection = h11.Connection(h11.SERVER)
    target = (
        f"/workspace/projects/{lab.number}/sequences/find?ref="
        f"{quote(f'isd://{lab.uuid}/artifact/123456?v=sha256:' + 'f' * 64, safe='')}"
        f"&what={quote('*' * (sequencefiles.LONGEST_WHAT + 1), safe='')}"
        "&nth=5000000&both=1&after=5000000%3A4294967295&until=5000000%3A4294967295"
        "&limit=1000"
    )
    request = (
        f"GET {target} HTTP/1.1\r\nhost: 127.0.0.1:65535\r\nauthorization: Bearer "
        f"{'f' * 64}\r\naccept: */*\r\nuser-agent: isd-studio-desktop\r\n\r\n"
    ).encode()
    for at in range(0, len(request), 1000):
        connection.receive_data(request[at : at + 1000])
        event = connection.next_event()
        if event is not h11.NEED_DATA:
            break
    assert isinstance(event, h11.Request)


def test_short_records_and_long_motifs_cost_a_search_more(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(sequencefiles, "MOST_SEARCHED", 10 * 1024)
    ref, _ = lab.add("a.fa", b">\nAC\n" * 40)
    found = hits(lab, ref, "GG")
    assert (found.whole, found.next) == (False, "11:0")  # 1 KiB a record
    monkeypatch.setattr(sequencefiles, "MOST_SEARCHED", 1 << 19)
    monkeypatch.setattr(sequencefiles, "_BLOCK", 1 << 12)
    ref, _ = lab.add("b.fa", b">a\n" + (b"A" * 63 + b"\n") * 16_000 + b"CGT\n")
    client = client_of(lab)
    short, long = (
        hits(lab, ref, what, client=client).next for what in ("GG", "AS" * 100)
    )
    assert short and long
    assert 0 < 3 * int(long[2:]) < int(short[2:])


def test_a_line_of_a_name_is_never_whole_in_memory(lab: Lab) -> None:
    line = b">a" + b" " * 8_000_000 + b"x"
    data = line + b"\nACGU\n"
    tracemalloc.start()
    try:
        index = sequencefiles.index(io.BytesIO(data), len(data))
        most = tracemalloc.get_traced_memory()[1]
    finally:
        tracemalloc.stop()
    assert (index.records, most < 4_500_000) == (1, True), most
    # no more than its first 64 KiB are read, and it is said to be longer
    [one] = got(lab, data, across=9).rows
    assert (one.name, one.about, one.cut, one.sequence) == ("a", "", True, "ACGU")


# Refusals --------------------------------------------------------------------------


def packed() -> bytes:
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as zipped:
        zipped.writestr("a.fa", ">a\nACGU\n")
    return out.getvalue()


@pytest.mark.parametrize(
    ("data", "words"),
    [
        (gzip.compress(b">a\nACGU\n"), "This file is compressed (gzip)"),
        (packed(), "This is a zip file"),
        (">a\nACGU\n".encode("utf-16"), "The file is UTF-16 text"),
        (b"\x00\x01\x02binary", "This file is not text"),
        (b"@r1\nACGU\n+\nIIII\n", "This looks like a FASTQ file"),
        (b"LOCUS       X 4 bp\nORIGIN\n 1 acgu\n//\n", "This looks like a GenBank"),
        (b"ID   X; SV 1;\nSQ\n acgu\n//\n", "This looks like an EMBL file"),
        (b"# STOCKHOLM 1.0\na ACGU\n//\n", "an alignment in Stockholm form"),
        (b"CLUSTAL W (1.83)\n\na ACGU\n", "an alignment of Clustal"),
        (b"#NEXUS\nbegin data;\n", "a Nexus file"),
        (b"<html><body>", "a web page or XML"),
        (b'{"a": "ACGU"}', "JSON"),
        (b"name,sequence\na,ACGU\n", "This looks like a table"),
        (b"ACGU (1)\n", "This file does not look like FASTA"),
        (b"ACGU\n>a\nACGU\n", "letters before its first line that begins with “>”"),
    ],
)
def test_a_file_that_is_not_fasta(lab: Lab, data: bytes, words: str) -> None:
    for route in ("sequences", "sequences/find"):
        detail = refused(lab, data, route=route, what="AC")
        assert words in detail and detail.endswith("."), detail


def test_what_is_not_a_file_of_sequences(lab: Lab) -> None:
    for route in ("sequences", "sequences/find"):
        for ref, status, said in [
            (
                lab.record("hp"),
                422,
                (
                    "This is not a file, so there are no sequences to show. Open a "
                    "FASTA file instead."
                ),
            ),
            (lab.add("a.txt", b">a\nA\n")[0], 422, SUFFIX),
            (f"isd://{lab.uuid}/artifact/999", 404, None),
        ]:
            reply = ask(lab, ref, route, what="AC")
            assert reply.status_code == status, reply.text
            if said:
                assert reply.json()["detail"] == said
    for name in sequencefiles.SUFFIXES:
        assert got(lab, b">a\nA\n", "x" + name.upper()).records == 1


@pytest.mark.parametrize(
    ("data", "what", "words"),
    [
        (b">a\nACGU\n", "AC-G", "A motif of nucleotides takes A, C, G, T, U, I and"),
        (b">a\nACGU\n", "ACE", "A motif of nucleotides takes"),
        (b">a\nMKVL\n", "M1", "A motif of proteins takes letters"),
        (b">a\n!!12\n", "1 2", "A motif takes letters and signs that are printed"),
    ],
)
def test_a_motif_that_is_not_looked_for(
    lab: Lab, data: bytes, what: str, words: str
) -> None:
    detail = refused(lab, data, route="sequences/find", what=what)
    assert detail.startswith(words), detail


def test_what_is_asked_wrongly(lab: Lab) -> None:
    ref, _ = lab.add("a.fa", b">a\nACGU\n")
    wrong: list[tuple[dict[str, Any], str]] = [
        ({"after": "x"}, "“after” takes what “next” of an answer before it had"),
        ({"after": "0:1"}, "“after” takes what “next”"),
        ({"after": "2:1", "nth": 1}, "“after” is of another sequence than “nth”."),
    ]
    for query, said in wrong:
        reply = ask(lab, ref, "sequences/find", what="AC", **query)
        assert reply.status_code == 422, reply.text
        assert reply.json()["detail"].startswith(said)
    reply = ask(lab, ref, "sequences/find", what="AC", nth=2)
    assert (reply.status_code, reply.json()["detail"]) == (
        404,
        "There is no sequence of that number in the file.",
    )
    beyond: list[tuple[str, dict[str, Any]]] = [
        ("sequences", {"limit": 0}),
        ("sequences", {"limit": 1001}),
        ("sequences", {"across": 1_000_001}),
        ("sequences", {"left": -1}),
        ("sequences", {"find": "a" * 201}),
        ("sequences/find", {"what": "A"}),
        ("sequences/find", {"what": "A" * 5001}),
        ("sequences/find", {"what": "AC", "nth": 0}),
        ("sequences/find", {"what": "AC", "limit": 1001}),
    ]
    for route, query in beyond:
        assert ask(lab, ref, route, **query).status_code == 422, query


def test_the_limits_of_a_file(lab: Lab, monkeypatch: pytest.MonkeyPatch) -> None:
    assert sequencefiles.MAX_BYTES == 4 * 1024**3 - 1
    assert sequencefiles.MAX_RECORDS == 5_000_000
    monkeypatch.setattr(sequencefiles, "MAX_RECORDS", 3)
    assert got(lab, b">\nA\n>\nC\n>\nG\n").records == 3
    assert refused(lab, b">\nA\n>\nC\n>\nG\n>\nT\n") == (
        "The file has more than 3 sequences, the most that is read. Ask your agent "
        "for a part of it, or for the file in parts."
    )
    monkeypatch.setattr(sequencefiles, "MAX_BYTES", 10)
    detail = refused(lab, b">a\nACGUACGUACGU\n")
    assert detail.startswith("The file has 16 bytes, more than the 10 (4 GiB)")


def test_a_file_outside_the_folder_and_who_may_see_it(lab: Lab) -> None:
    ref, _ = lab.add("a.fa", b">a\nA\n", outside=True)
    for actor in (PERSON, LOCAL):
        assert ask(lab, ref, actor=actor).status_code == 200
    for route in ("sequences", "sequences/find"):
        reply = ask(lab, ref, route, actor=AGENT, what="AC")
        assert (reply.status_code, reply.json()) == (404, MISSING)


def test_a_hard_link_is_not_read(lab: Lab) -> None:
    ref, file = lab.add("a.fa", b">a\nA\n")
    os.link(file, lab.tmp / "another.fa")
    reply = ask(lab, ref)
    assert reply.status_code == 422 and "hard link" in reply.json()["detail"]


# What is kept, and what changes ----------------------------------------------------


def long_file(records: int = 20_000) -> bytes:
    rng = random.Random(5)
    return b"".join(
        b">read_%d\n%s\n" % (n, "".join(rng.choices("ACGT", k=200)).encode())
        for n in range(records)
    )


def bytes_read(monkeypatch: pytest.MonkeyPatch) -> list[int]:
    real = structures_api.StoppableFile.read
    seen: list[int] = []

    def read(self: Any, size: int | None = -1, /) -> bytes:
        data = real(self, size)
        seen.append(len(data))
        return data

    monkeypatch.setattr(structures_api.StoppableFile, "read", read)
    return seen


def test_a_further_answer_reads_what_it_answers_with(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    data = long_file()
    ref, _ = lab.add("a.fa", data)
    looked = counted(monkeypatch, sequencefiles, "index")
    seen = bytes_read(monkeypatch)
    client = client_of(lab)
    read(lab, ref, client=client, across=50)
    assert sum(seen) >= len(data)
    seen.clear()
    found = read(lab, ref, client=client, start=15_000, limit=100, across=100)
    assert (found.rows[0].nth, len(found.rows)) == (15_001, 100)
    assert 0 < sum(seen) < 250_000
    seen.clear()
    assert read(lab, ref, client=client, find="read_19999").total == 1
    assert sum(seen) > len(data) // 2  # the names are all over the file
    seen.clear()
    assert read(lab, ref, client=client, find="read_19999").total == 1
    assert sum(seen) < 1000  # and what was found is kept
    assert len(looked) == 1


def test_names_far_apart_are_read_without_the_letters_between(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    data = b"".join(b">s%d\n" % n + b"A" * 300_000 + b"\n" for n in range(5))
    ref, _ = lab.add("a.fa", data)
    seen = bytes_read(monkeypatch)
    client = client_of(lab)
    read(lab, ref, client=client)
    seen.clear()
    assert read(lab, ref, client=client, find="s3").rows[0].nth == 4
    assert 0 < sum(seen) < 1000


def test_a_page_in_the_middle_of_a_long_record_reads_that_part(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    line = b"ACGTACGTAC" * 8 + b"\n"
    ref, _ = lab.add("a.fa", b">a\n" + line * 60_000 + b">b\nA\n")
    seen = bytes_read(monkeypatch)
    client = client_of(lab)
    read(lab, ref, client=client)
    seen.clear()
    [one] = read(lab, ref, client=client, left=2_400_000, across=1000, limit=1).rows
    assert one.sequence == (b"ACGTACGTAC" * 100).decode()
    assert sum(seen) < 200_000


def test_a_file_that_changes_between_two_answers(lab: Lab) -> None:
    ref, file = lab.add("a.fa", b">a\nAAAA\n")
    client = client_of(lab)
    first = read(lab, ref, client=client, across=9)
    file.write_bytes(b">a\nCCCC\n>b\nGG\n")
    found = read(lab, ref, client=client, across=9)
    assert [r.sequence for r in found.rows] == ["CCCC", "GG"]
    assert found.ref.uri != first.ref.uri
    assert (found.state, found.notes) == ("current", [CHANGED])
    old = read(lab, first.ref.uri, client=client)
    assert (old.state, old.records) == ("stale", 1)  # from Studio's copy


@pytest.mark.parametrize(
    ("owner", "name"),
    [(sequencefiles, "index"), (sequencefiles, "rows"), (sequencefiles, "matching")],
)
def test_a_file_that_changes_while_it_is_read(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, owner: Any, name: str
) -> None:
    ref, file = lab.add("a.fa", b">a\nAAAA\n")
    new = b">a\nCCCC\n>b\nGG\n"
    calls = then_change(monkeypatch, owner, name, file, 1, lambda: new)
    found = read(lab, ref, across=9, find="a" if name == "matching" else "")
    assert found.rows[0].sequence == "CCCC"
    assert found.ref.uri.endswith(sha256(new))
    assert len(calls) == 2


def test_a_file_that_changes_while_it_is_looked_through_gives_no_mixed_letters(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(sequencefiles, "_BLOCK", 128)
    monkeypatch.setattr(sequencefiles, "_CHUNK", 128)
    old = b">a\n" + b"A" * 300 + b"\n>b\n" + b"A" * 300 + b"\n"
    new = old.replace(b"A", b"C")
    ref, file = lab.add("a.fa", old)
    taken: list[None] = []
    real = sequencefiles._Scan.take

    def take(self: Any, block: bytes, at: int) -> None:
        taken.append(None)
        if len(taken) == 3:
            file.write_bytes(new)
        real(self, block, at)

    monkeypatch.setattr(sequencefiles._Scan, "take", take)
    found = read(lab, ref, across=1000)
    assert [set(r.sequence) for r in found.rows] == [{"C"}, {"C"}]
    assert found.ref.uri.endswith(sha256(new))


def test_a_file_that_changes_every_time(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    ref, file = lab.add("a.fa", b">a\nA\n")
    sizes = iter(range(2, 20))
    calls = then_change(
        monkeypatch,
        sequencefiles,
        "index",
        file,
        9,
        lambda: b">a\n" + b"A" * next(sizes) + b"\n",
    )
    reply = ask(lab, ref)
    assert (reply.status_code, reply.json()["detail"]) == (503, CHANGING)
    assert len(calls) == 3


def test_a_file_that_is_cut_under_its_reader(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    ref, file = lab.add("a.fa", b">a\n" + b"ACGT" * 100 + b"\n")
    client = client_of(lab)
    read(lab, ref, client=client)
    real = sequencefiles.rows
    cuts: list[None] = []

    def cut(*args: Any) -> Any:
        if not cuts:
            cuts.append(None)
            file.write_bytes(b">a\nAC\n")
        return real(*args)

    monkeypatch.setattr(sequencefiles, "rows", cut)
    assert read(lab, ref, client=client, across=999).rows[0].sequence == "AC"


def service(lab: Lab) -> FastAPI:
    app = FastAPI()
    app.include_router(sequences_router(lab.projects, lambda: Reader(PERSON)))
    return app


def test_a_file_asked_for_twice_at_once_is_looked_through_once(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    ref, _ = lab.add("a.fa", b">a\nA\n")
    go = threading.Event()
    looked: list[None] = []
    real = sequencefiles.index

    def held(*args: Any) -> Any:
        looked.append(None)
        assert go.wait(20)
        return real(*args)

    monkeypatch.setattr(sequencefiles, "index", held)
    done: list[Any] = []
    with TestClient(service(lab)) as client:
        asked = [
            threading.Thread(
                target=lambda: done.append(ask(lab, ref, client=client).json())
            )
            for _ in range(2)
        ]
        try:
            for one in asked:
                one.start()
            until(lambda: len(looked) > 0)
            time.sleep(0.5)
            assert len(looked) == 1
        finally:
            go.set()
            for one in asked:
                one.join(20)
    assert (len(looked), len(done)) == (1, 2)


def test_a_word_asked_for_twice_at_once_is_looked_for_once(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    ref, _ = lab.add("a.fa", b">a\nA\n")
    go = threading.Event()
    looked: list[None] = []
    real = sequencefiles.matching

    def held(*args: Any) -> Any:
        looked.append(None)
        assert go.wait(20)
        return real(*args)

    monkeypatch.setattr(sequencefiles, "matching", held)
    found: list[int] = []
    with TestClient(service(lab)) as client:

        def one() -> None:
            found.append(ask(lab, ref, client=client, find="A").json()["total"])

        asked = [threading.Thread(target=one) for _ in range(2)]
        try:
            for thread in asked:
                thread.start()
            until(lambda: len(looked) > 0)
            time.sleep(0.5)
        finally:
            go.set()
            for thread in asked:
                thread.join(20)
    assert (len(looked), found) == (1, [1, 1])


def test_the_files_that_are_kept_have_a_most_of_records(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(sequencefiles, "MAX_RECORDS", 5)
    looked = counted(monkeypatch, sequencefiles, "index")
    one, _ = lab.add("a.fa", b">\nA\n" * 3)
    two, _ = lab.add("b.fa", b">\nC\n" * 3)
    client = client_of(lab)
    for ref in (one, two, two, one):
        read(lab, ref, client=client)
    assert len(looked) == 3  # two of three records are more than are kept


@pytest.mark.parametrize("where", ["looking through", "names", "letters", "a motif"])
def test_a_thread_ends_with_its_cancelled_request(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, where: str
) -> None:
    """The server cancels what is under way when the service ends. A thread does not end
    by that, and the process would wait for it."""
    monkeypatch.setattr(sequencefiles, "_BLOCK", 128)
    monkeypatch.setattr(sequencefiles, "_CHUNK", 128)
    monkeypatch.setattr(sequencefiles, "_TAIL", 64)
    data = b"".join(b">s%d\n%s\n" % (n, b"ACGT" * 50) for n in range(20))
    ref, _ = lab.add("a.fa", data)
    reached, go, over = threading.Event(), threading.Event(), threading.Event()
    armed: list[None] = []
    steps: list[None] = []
    ended: list[type[BaseException]] = []

    def stepping(owner: Any, name: str) -> None:
        real = getattr(owner, name)

        def one(*args: Any) -> Any:
            if armed:
                steps.append(None)
                if len(steps) == 2:
                    reached.set()
                    assert go.wait(20)
            return real(*args)

        monkeypatch.setattr(owner, name, one)

    real_read = sequences_api._read

    def noted(*args: Any) -> Any:
        try:
            found = real_read(*args)
        except BaseException as exc:
            ended.append(type(exc))
            over.set()
            raise
        over.set()
        return found

    route = "sequences"
    query: dict[str, Any] = {}
    if where == "looking through":
        stepping(sequencefiles._Scan, "take")
    else:
        stepping(sequencefiles, "_rest")
        if where == "names":
            query = {"find": "s1"}
        elif where == "letters":
            query = {"across": 200}
        else:
            route, query = "sequences/find", {"what": "ACGT"}
    app = service(lab)

    async def run() -> None:
        if where != "looking through":  # what is cancelled is not the looking through
            await asgi_request(app, lab, ref, "sequences", [])
        armed.append(None)
        monkeypatch.setattr(sequences_api, "_read", noted)
        task = asgi_request(app, lab, ref, route, [], **query)
        for _ in range(2000):
            if reached.is_set():
                break
            await asyncio.sleep(0.01)
        assert reached.is_set()
        task.cancel()
        await asyncio.wait([task])
        assert task.cancelled()
        go.set()
        assert await asyncio.to_thread(over.wait, 20)
        assert ended == [structures_api.Stopped]
        # it read little more: of all the steps there were to take
        assert len(steps) <= 4
        # and nothing of it is remembered as a failure: asked again, it is answered
        after: list[Any] = []
        await asgi_request(app, lab, ref, route, after, **query)
        assert after[0]["status"] == 200, after

    asyncio.run(run())


def test_the_reading_rests_for_other_threads(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(sequencefiles, "_BLOCK", 64)
    monkeypatch.setattr(sequencefiles, "_CHUNK", 64)
    ref, _ = lab.add("a.fa", b">a\n" + (b"A" * 63 + b"\n") * 30)
    clock = _Clock()
    monkeypatch.setattr(sequencefiles, "time", clock)
    assert read(lab, ref).records == 1
    # the clock is read once for a block, and 10 thousandths have gone at every third
    assert clock.pauses == [0.001] * 10


# Memory ----------------------------------------------------------------------------

_MEASURE = textwrap.dedent(
    """
    import os, resource, sys
    from isd_studio.workspace import sequencefiles

    def peak():
        most = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
        return most if sys.platform == "darwin" else most * 1024

    path = sys.argv[1]
    before = peak()
    with open(path, "rb") as stream:
        index = sequencefiles.index(stream, os.path.getsize(path))
        read = sequencefiles.reading(stream)
        [row] = sequencefiles.rows(index, read, [1], 50_000_000, 1000)
        motif = sequencefiles.motif("GGNNAC", index.letters, True)
        found = sequencefiles.search(index, read, motif, range(2), 0, 10)
    print(peak() - before, len(row["sequence"]), len(found.hits), found.counted)
    """
)


@pytest.mark.skipif(sys.platform == "win32", reason="no resource module")
def test_a_large_file_is_never_whole_in_memory(tmp_path: Path) -> None:
    line = b"ACGTTGCAAGTCATGGCTAC" * 4 + b"\n"
    file = tmp_path / "large.fa"
    try:
        with open(file, "wb") as stream:
            for name in (b">one\n", b">two\n"):
                stream.write(name)
                stream.writelines(line * 10_000 for _ in range(130))  # 100 MB each
        done = subprocess.run(
            [sys.executable, "-c", _MEASURE, str(file)],
            capture_output=True,
            text=True,
            timeout=600,
            check=True,
        )
    finally:
        file.unlink(missing_ok=True)
    grown, letters, shown, _ = map(int, done.stdout.split())
    assert (letters, shown) == (1000, 10)
    assert grown < 60_000_000, f"{grown:,} bytes more"


def test_what_is_remembered_of_words_is_of_all_of_them(lab: Lab) -> None:
    ref, _ = lab.add("a.fa", b">a one two\nAC\n>b one three\nAC\n>one two\nAC\n")
    client = client_of(lab)
    for words, nths, named in (
        ("one two", [1, 3], 0),
        ("one three", [2], 0),
        ("one", [1, 2, 3], 1),
        ("two one", [1, 3], 0),
    ):
        found = read(lab, ref, client=client, find=words)
        assert ([one.nth for one in found.rows], found.named) == (nths, named), words
