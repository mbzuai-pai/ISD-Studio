"""``GET /workspace/projects/{project}/table``: one page of a CSV or TSV file. Every
table here is invented."""

import json
import os
import threading
import time
import tracemalloc
import zlib
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest
import test_structures_api
from fastapi import FastAPI
from fastapi.testclient import TestClient
from test_session_access import DESKTOP, SERVICE, Studio, bearer
from test_structures_api import (
    AGENT,
    CHANGED,
    LOCAL,
    MISSING,
    PERSON,
    Lab,
    no_hazard,
    sha256,
)
from test_workspace_changes_api import until

from isd_studio import reads_api, structures_api, tables_api
from isd_studio.changes_api import Reader
from isd_studio.tables_api import tables_router
from isd_studio.workspace import reads, remembered, tablefiles
from isd_studio.workspace.content import Content
from isd_studio.workspace.projects import Projects
from isd_studio.workspace.registry import DATABASE
from isd_studio.workspace.words import say
from isd_workspace_protocol.state import Actor
from isd_workspace_protocol.tables import Table

lab = test_structures_api.lab  # the fixture: a project with records

SCORES = b"id,score\nRNA-1,0.5\nRNA-2,12\n"
CHANGING = "The file changes while it is read. Try again once it is written."
# the examples that the window's tests read too
EXAMPLES = json.loads(
    (Path(__file__).parent / "fixtures" / "tables" / "found.json").read_bytes()
)


def client_of(lab: Lab, actor: Actor = PERSON) -> TestClient:
    """One service: what it remembers of a file lasts as long as this."""
    app = FastAPI()
    app.include_router(tables_router(lab.projects, lambda: Reader(actor)))
    return TestClient(app)


def ask(
    lab: Lab,
    ref: str,
    actor: Actor = PERSON,
    client: TestClient | None = None,
    start: int | None = None,
    **query: Any,
) -> Any:
    if start is not None:
        query["from"] = start
    path = f"/workspace/projects/{lab.number}/table"
    reply = (client or client_of(lab, actor)).get(path, params={"ref": ref, **query})
    assert str(lab.tmp.parent) not in reply.text, "a path of this computer"
    return reply


def answer(lab: Lab, ref: str, **query: Any) -> Table:
    reply = ask(lab, ref, **query)
    assert reply.status_code == 200, reply.text
    return Table.model_validate(reply.json())


def table(lab: Lab, data: bytes, name: str = "t.csv", **query: Any) -> Table:
    ref, _ = lab.add(name, data)
    return answer(lab, ref, **query)


def refused(lab: Lab, data: bytes, name: str = "t.csv", **query: Any) -> str:
    ref, _ = lab.add(name, data)
    reply = ask(lab, ref, **query)
    assert reply.status_code == 422, reply.text
    return str(reply.json()["detail"])


def names(found: Table) -> list[str]:
    return [column.name for column in found.columns]


def kinds(found: Table) -> list[str]:
    return [column.kind for column in found.columns]


def longest(found: Table) -> list[int]:
    return [column.longest for column in found.columns]


def cells(found: Table) -> list[list[str]]:
    return [row.cells for row in found.rows]


def numbers(found: Table) -> list[int]:
    return [row.row for row in found.rows]


def csv(*lines: str) -> bytes:
    return "".join(f"{line}\n" for line in lines).encode()


# The answer ------------------------------------------------------------------------


def test_the_whole_answer(lab: Lab) -> None:
    ref, _ = lab.add("scores.csv", SCORES)
    reply = ask(lab, ref)
    assert reply.status_code == 200, reply.text
    assert reply.headers["cache-control"] == "no-store"
    assert reply.json() == {
        "lineage": lab.project.store.lineage,
        "rev": lab.project.store.rev,
        "ref": {"uri": f"{ref}?v={sha256(SCORES)}", "label": "scores.csv"},
        "state": "current",
        "notes": [],
        "columns": [
            {"name": "id", "kind": "text", "longest": 5},
            {"name": "score", "kind": "number", "longest": 3},
        ],
        "rows_in_file": 2,
        "decimal": ".",
        "total": 2,
        "from": 0,
        "at": None,
        "places": None,
        "rows": [
            {"row": 1, "cells": ["RNA-1", "0.5"]},
            {"row": 2, "cells": ["RNA-2", "12"]},
        ],
    }


def test_pins_and_a_file_that_changes(lab: Lab) -> None:
    ref, file = lab.add("t.csv", SCORES)
    revision = f"r{lab.project.store.rev}.{lab.project.store.lineage}"

    def state(pin: str) -> str:
        return str(ask(lab, f"{ref}?v={pin}").json()["state"])

    assert [state(sha256(SCORES)), state(revision)] == ["current", "current"]
    assert state("sha256:" + "0" * 64) == "gone"
    new = SCORES + b"RNA-3,1\n"
    file.write_bytes(new)
    found = answer(lab, ref)
    assert (found.notes, found.rows_in_file, found.state) == ([CHANGED], 3, "current")
    assert found.ref.uri == f"{ref}?v={sha256(new)}"
    assert [state(sha256(SCORES)), state(sha256(new))] == ["stale", "current"]


def test_pages(lab: Lab) -> None:
    ref, _ = lab.add("t.csv", csv("n", *map(str, range(1, 1001))))
    assert numbers(answer(lab, ref)) == list(range(1, 201))
    found = answer(lab, ref, start=200, limit=3)
    assert (found.from_, numbers(found), found.total) == (200, [201, 202, 203], 1000)
    assert numbers(answer(lab, ref, start=998, limit=500)) == [999, 1000]
    assert numbers(answer(lab, ref, limit=500))[-1] == 500
    for start in (1000, 10**30):
        found = answer(lab, ref, start=start)
        assert (found.rows, found.total, found.from_) == ([], 1000, start)
    for wrong in (
        {"limit": 0},
        {"limit": 10_001},
        {"from": -1},
        {"sort": -1},
        {"find": "x" * 201},
    ):
        assert ask(lab, ref, **wrong).status_code == 422, wrong
    assert answer(lab, ref, find="x" * 200).total == 0


# How a file is parted --------------------------------------------------------------


@pytest.mark.parametrize(
    ("name", "data"),
    [
        ("t.csv", b"a,b\n1,x y\n"),
        ("T.CSV", b"a,b\r\n1,x y\r\n"),
        ("t.tsv", b"a\tb\n1\tx y\n"),
        ("t.csv", b"a;b\n1;x y\n"),
        ("t.csv", b"a\tb\n1\tx y\n"),
        ("t.csv", b"a,b\n1,x y"),
        ("t.csv", b"a,b\r1,x y\r"),
        ("t.csv", b"\n\na,b\n\n1,x y\n\r\n\n"),
        ("t.csv", b"\xef\xbb\xbfa,b\n1,x y\n"),
        ("t.csv", b'"a","b"\n"1","x y"\n'),
    ],
)
def test_the_ways_a_table_is_written(lab: Lab, name: str, data: bytes) -> None:
    found = table(lab, data, name)
    assert (names(found), cells(found), found.notes) == (["a", "b"], [["1", "x y"]], [])


@pytest.mark.parametrize(
    ("name", "line", "parted"),
    [
        # the most frequent on the first line, and commas where there is a tie
        ("t.csv", "a;b;c,d", ["a", "b", "c,d"]),
        ("t.csv", "a,b;c", ["a", "b;c"]),
        ("t.csv", "a,b\tc", ["a", "b\tc"]),
        ("t.csv", "a\tb\tc;d", ["a", "b", "c;d"]),
        ("t.csv", '"a;b;c;d",e', ["a;b;c;d", "e"]),
        # the first row can be of several lines, and a quote counts at a field's start
        ("t.csv", '"size\n(nm)";n;of,them', ["size\n(nm)", "n", "of,them"]),
        ("t.csv", 'a";b;c', ['a"', "b", "c"]),
        ("t.csv", "1,2;x,3", ["1", "2;x", "3"]),
        # what stands in quotes does not count, whichever of them parts the cells
        (
            "t.csv",
            'gene;"fold (treated, control)"',
            ["gene", "fold (treated, control)"],
        ),
        ("t.csv", '"a";"mean, sd, n";b', ["a", "mean, sd, n", "b"]),
        ("t.csv", 'gene,"GO (BP; MF; CC)"', ["gene", "GO (BP; MF; CC)"]),
        ("t.csv", 'id\t"x, y"', ["id", "x, y"]),
        # a .tsv is parted by tabs, whatever its first line has
        ("t.tsv", "a;b;c,d", ["a;b;c,d"]),
    ],
)
def test_what_parts_the_cells(
    lab: Lab, name: str, line: str, parted: list[str]
) -> None:
    assert names(table(lab, csv(line), name)) == parted


def test_quotes(lab: Lab) -> None:
    data = (
        b"a,b\r\n"
        b'"x,y","say ""no"""\r\n'
        b'"two\r\nlines\n\nand more",5\' end\r\n'
        b'a 5" side,"ab"c"d\r\n'
        b'"",""""\r\n'
        b'""\r\n'
        b",\r\n"
        b'z,"last"'
    )
    assert cells(table(lab, data)) == [
        ["x,y", 'say "no"'],
        ["two\r\nlines\n\nand more", "5' end"],
        ['a 5" side', 'abc"d'],
        ["", '"'],
        ["", ""],
        ["", ""],
        ["z", "last"],
    ]
    # the same in a TSV
    found = table(lab, b'a\tb\n"x\ty"\t"1\n2"\n', "t.tsv")
    assert cells(found) == [["x\ty", "1\n2"]]


@pytest.mark.parametrize(
    ("data", "where", "kept"),
    [
        (b'a,b\n1,2\n3,"open\n4,5\n', "row 2", [["1", "2"], ["3", "open\n4,5\n"]]),
        (b'a,b\n"open,1\n', "row 1", [["open,1\n", ""]]),
        (b'a,"b\n1,2\n', "the line of names", []),
    ],
)
def test_a_quote_that_is_never_closed(
    lab: Lab, data: bytes, where: str, kept: list[list[str]]
) -> None:
    found = table(lab, data)
    assert cells(found) == kept
    note = f"A quote that opens in {where} is never closed, "
    assert found.notes == [note + "so the rest of the file is in that cell."]


def test_text_that_is_not_utf_8(lab: Lab) -> None:
    text = "name,unit\ncafé,µM\n"
    found = table(lab, text.encode("cp1252"))
    assert cells(found) == [["café", "µM"]] and longest(found) == [4, 2]
    note = "The file is not UTF-8, so it is read as Windows-1252: "
    assert found.notes == [
        note + "check that accented letters and signs such as µ are right."
    ]
    for data in (text.encode(), text.encode("utf-8-sig")):
        found = table(lab, data)
        assert (cells(found), found.notes) == ([["café", "µM"]], [])
    # a byte that Windows-1252 has no letter for is still shown
    assert cells(table(lab, b"a\n\x81\xe9\n")) == [["�é"]]
    # the file is looked over in pieces, and a letter can lie across two of them
    data = b"a\n" + b"x" * ((1 << 20) - 3) + "é\n".encode()
    assert table(lab, data).notes == []


@pytest.mark.parametrize("coding", ["utf-16", "utf-16-le", "utf-16-be"])
def test_utf_16(lab: Lab, coding: str) -> None:
    data = "a,b\n1,2\n".encode(coding)
    said = refused(lab, data)
    assert "UTF-8" in said
    assert ("UTF-16" in said) == (coding == "utf-16")  # known by its first two bytes
    if coding == "utf-16":
        assert said == (
            "The file is UTF-16 text, which is not read. Save it as UTF-8 (in Excel, "
            "“CSV UTF-8”) and open it again."
        )
        big = b"\xfe\xff" + "a\n".encode("utf-16-be")
        assert refused(lab, big) == said
    else:
        assert said == (
            "The file is not a text table: it holds zero bytes, as the files of other "
            "programs do. Save the table as UTF-8 CSV or TSV and open that."
        )


# The line of names -----------------------------------------------------------------


@pytest.mark.parametrize(
    ("data", "named", "rows"),
    [
        (b"1,2.5,-3e4\n4,5,6\n", ["", "", ""], 2),
        (b"x,2\n4,5\n", ["x", "2"], 1),
        (b"1,NA\n4,5\n", ["1", "NA"], 1),
        (b"1,\n4,5\n", ["1", ""], 1),
        (b"1;2,5;3\n4;5;6\n", ["", "", ""], 2),
        (b"a,a,\n1,2,3\n", ["a", "a", ""], 1),
        (b"a,b\n", ["a", "b"], 0),
        (b"", [], 0),
        (b"\xef\xbb\xbf\n\r\n", [], 0),
    ],
)
def test_whether_the_first_line_names_the_columns(
    lab: Lab, data: bytes, named: list[str], rows: int
) -> None:
    found = table(lab, data)
    assert (names(found), found.rows_in_file, found.notes) == (named, rows, [])


@pytest.mark.parametrize(
    ("data", "named", "first"),
    [
        # the last comment line names the columns where it has as many cells
        (b"##v\n#chrom\tstart\nchr1\t5\n", ["chrom", "start"], ["chr1", "5"]),
        (b"# one\n\n# chrom\tstart\n\n1\t5\n", ["chrom", "start"], ["1", "5"]),
        (b'#"a"\t"b c"\n1\t2\n', ["a", "b c"], ["1", "2"]),
        (b"#id\tn\nid\tn\n", ["id", "n"], ["id", "n"]),
        # and is left out where it has not, or has one alone
        (b"#a\tb\tc\nx\ty\n1\t2\n", ["x", "y"], ["1", "2"]),
        (b"#chrom\tstart\n# note\nx\ty\n1\t2\n", ["x", "y"], ["1", "2"]),
        (b"#id\nx\n1\n", ["x"], ["1"]),
        # only at the beginning
        (b"x\ty\n#a\t2\n", ["x", "y"], ["#a", "2"]),
        # where the line under it has no number and the next one has, it is the names
        (b"#run\t7\nid\tn\nx\t1\n", ["id", "n"], ["x", "1"]),
        (b"#gene\tsymbol\nBRCA1\tx\nTP53\ty\n", ["gene", "symbol"], ["BRCA1", "x"]),
        (b"#a\tb\nx\ty\n", ["a", "b"], ["x", "y"]),
        # but a row that lacks a value is no line of names, nor is one with a number
        (b"#gene\tp\nBRCA1\tNA\nTP53\t0.5\n", ["gene", "p"], ["BRCA1", "NA"]),
        (b"#gene\tp\nBRCA1\t\nTP53\t0.5\n", ["gene", "p"], ["BRCA1", ""]),
        (b"#chrom\tstart\nchr1\t5\nchr2\t6\n", ["chrom", "start"], ["chr1", "5"]),
        (b"# run a\tb\n\tn\nx\t1\n", ["", "n"], ["x", "1"]),
    ],
)
def test_comment_lines(
    lab: Lab, data: bytes, named: list[str], first: list[str]
) -> None:
    found = table(lab, data, "t.tsv")
    assert (names(found), cells(found)[0]) == (named, first)


@pytest.mark.parametrize(
    ("name", "data", "named", "row"),
    [
        ("t.csv", b"sep=;\na;b,c\n1;2\n", ["a", "b,c"], ["1", "2"]),
        ("t.csv", b"\xef\xbb\xbfSEP=|\r\na|b;c\r\n1|2\r\n", ["a", "b;c"], ["1", "2"]),
        ("t.csv", b"sep=\t\n#of a run\na\tb,c\n1\t2\n", ["a", "b,c"], ["1", "2"]),
        ("t.tsv", b"sep=,\na,b\n1,2\n", ["a", "b"], ["1", "2"]),
        # only a first line of its own
        ("t.tsv", b"a\nsep=;\n", ["a"], ["sep=;"]),
        ("t.tsv", b"sep=;;\n1\n", ["sep=;;"], ["1"]),
    ],
)
def test_a_first_line_that_names_the_separator(
    lab: Lab, name: str, data: bytes, named: list[str], row: list[str]
) -> None:
    found = table(lab, data, name)
    assert (names(found), cells(found), found.rows_in_file) == (named, [row], 1)


@pytest.mark.parametrize("data", [b"#a,b\n# c,d", b"sep=;", b"\xef\xbb\xbfsep=;\r\n"])
def test_only_comments(lab: Lab, data: bytes) -> None:
    found = table(lab, data)
    assert (names(found), found.rows_in_file) == ([], 0)


def test_rows_of_other_lengths(lab: Lab) -> None:
    found = table(lab, csv("a,b,c", "1", "1,2,3,4", "1,2,3,4,5", ",", "1,2"))
    assert names(found) == ["a", "b", "c", "", ""]
    assert cells(found) == [
        ["1", "", "", "", ""],
        ["1", "2", "3", "4", ""],
        ["1", "2", "3", "4", "5"],
        ["", "", "", "", ""],
        ["1", "2", "", "", ""],
    ]
    rest = ", so the table has columns with no name."
    assert found.notes == [
        "Row 2 is the first with more cells than there are names" + rest
    ]
    assert longest(found) == [1, 1, 1, 1, 1]
    note = "Row 2 is the first with more cells than the first row has"
    assert table(lab, csv("1,2", "3,4,5")).notes == [note + rest]
    assert table(lab, csv("a,b", "1", "2,3")).notes == []


# Numbers and lengths ---------------------------------------------------------------


@pytest.mark.parametrize(
    ("column", "kind"),
    [
        (["1", "-2", "+3.5", ".5", "5.", "1e-3", "2E+8", " 7 "], "number"),
        (["inf", "-Inf", "+INF", "infinity"], "number"),
        (["1", "", "NA", "NaN", "nan", "null", "None", "-", ".", "  "], "number"),
        (["", "NA"], "number"),
        (["1", "x"], "text"),
        (["1_000"], "text"),
        (["0x1F"], "text"),
        (["1,5"], "text"),
        (["N/A"], "text"),
        (["NAN"], "text"),
        (["١٢"], "text"),
        (["1e"], "text"),
    ],
)
def test_what_a_column_holds(lab: Lab, column: list[str], kind: str) -> None:
    data = csv("a\tb", *(f"x\t{cell}" for cell in column))
    assert kinds(table(lab, data, "t.tsv")) == ["text", kind]


def test_a_comma_for_a_point_where_semicolons_part(lab: Lab) -> None:
    found = table(lab, csv("a;b", "1,5;1,234.5", "-0,25;1"), sort=0)
    assert kinds(found) == ["number", "text"]
    assert cells(found)[0] == ["-0,25", "1"]  # as written, and in the order of numbers


def test_the_first_ten_thousand_rows_say_what_a_column_holds(lab: Lab) -> None:
    rows = ["1,1"] * 9_999
    assert kinds(table(lab, csv("a,b", *rows, "x,1"))) == ["text", "number"]
    data = csv("a,b", *rows, "x,1", "2,1")
    assert kinds(table(lab, csv("a,b", *rows, "1,1", "x,1"))) == ["number", "number"]
    assert kinds(table(lab, data)) == ["text", "number"]


def test_the_longest_cell_of_each_column(lab: Lab) -> None:
    rows = ["x,é,,"] * 10_000
    # past the rows that say what a column holds, with quotes and without
    rows += ["abc,µµµ,,", '"a""b,c",y,,', "x,äöüß€,,"]
    found = table(lab, csv("a long name,b,c,d", *rows), limit=1)
    assert longest(found) == [5, 5, 0, 0]
    assert longest(table(lab, csv("a,b", '"é é",', "é,1234"))) == [3, 4]
    assert longest(table(lab, b"a,b\n")) == [0, 0]
    long = "y" * 2001
    assert longest(table(lab, csv("a,b", f"{long},{long[:2000]}"))) == [2000, 2000]


def test_what_is_too_long_is_cut(lab: Lab) -> None:
    long, enough = "é" * 2001, "é" * 2000
    found = table(lab, csv(f"{long},b,c", f"{enough},{long},{long}", "1,2,3"))
    assert names(found) == [enough, "b", "c"]
    assert [(row.cut, row.cells) for row in found.rows] == [
        ([1, 2], [enough] * 3),
        ([], ["1", "2", "3"]),
    ]
    # more than the 131,072 characters that Python's csv module takes
    huge = "A" * 300_000
    found = table(lab, csv("a,b", f'{huge},"{huge}"'))
    assert found.rows[0].cut == [0, 1] and found.rows[0].cells == [huge[:2000]] * 2


# The order -------------------------------------------------------------------------


def test_numbers_in_order(lab: Lab, monkeypatch: pytest.MonkeyPatch) -> None:
    # the first row says that the column holds numbers, and text comes later
    monkeypatch.setattr(tablefiles, "TYPED_ROWS", 1)
    column = ["10", "x10", "9", "NA", "-1.5", "x2", "inf", "9.0", "", "-inf", "1e1"]
    ref, _ = lab.add("t.csv", csv("n,m", *(f"{cell},." for cell in column)))
    assert kinds(answer(lab, ref)) == ["number", "number"]
    up = answer(lab, ref, sort=0)
    assert [row[0] for row in cells(up)] == [
        *("-inf", "-1.5", "9", "9.0", "10", "1e1", "inf"),
        *("x2", "x10"),
        *("NA", ""),
    ]
    assert numbers(up) == [10, 5, 3, 8, 1, 11, 7, 6, 2, 4, 9]
    # rows that are equal keep the order of the file, and what is nothing stays last
    down = answer(lab, ref, sort=0, down=1)
    assert numbers(down) == [7, 1, 11, 3, 8, 5, 10, 2, 6, 4, 9]
    # a column with nothing in it keeps the order of the file, and so does no column
    for query in ({"sort": 1}, {"sort": 1, "down": 1}, {"down": 1}, {}):
        assert numbers(answer(lab, ref, **query)) == list(range(1, 12)), query


def test_text_in_order(lab: Lab) -> None:
    words = [
        "RNA-10",
        "rna-2",
        "-",
        "Beta",
        "alpha",
        "RNA-2",
        "RNA-02",
        "RNA-1b",
        "RNA-1a",
        "",
        "RNA-1",
        "RNA",
        "RNA-100000000000000000000",
        "RNA-a",
        "RNA 3",
    ]
    data = csv("w,n", *(f"{word},1" for word in words))
    ref, _ = lab.add("t.csv", data)
    ordered = [
        "alpha",
        "Beta",
        "RNA",
        "RNA 3",
        "RNA-1",
        "RNA-1a",
        "RNA-1b",
        "rna-2",
        "RNA-2",
        "RNA-02",
        "RNA-10",
        "RNA-100000000000000000000",
        "RNA-a",
        "-",
        "",
    ]
    up = answer(lab, ref, sort=0)
    assert [row[0] for row in cells(up)] == ordered
    assert numbers(up)[7:10] == [2, 6, 7]  # equal, so as in the file
    down = [row[0] for row in cells(answer(lab, ref, sort=0, down=1))]
    assert down[:3] == ["RNA-a", "RNA-100000000000000000000", "RNA-10"]
    assert down[3:6] == ["rna-2", "RNA-2", "RNA-02"]  # and not turned around
    assert down[-2:] == ["-", ""]


def test_text_is_ordered_by_as_much_of_it_as_is_shown(lab: Lab) -> None:
    long = "a" * 2000
    found = table(lab, csv("w", long + "z", long + "a", "a" * 1999 + "0"), sort=0)
    assert numbers(found) == [3, 1, 2]


def test_an_order_of_rows_that_are_short(lab: Lab) -> None:
    found = table(lab, csv("a,b", "1", "2,5", '3,"1"', "4"), sort=1)
    assert numbers(found) == [3, 2, 1, 4]


def test_no_such_column(lab: Lab) -> None:
    assert refused(lab, SCORES, sort=2) == (
        "There is no column 3 to sort by: the table has 2. Sort by another one, or "
        "not at all."
    )


# The rows that hold a text ---------------------------------------------------------


def test_find(lab: Lab) -> None:
    data = csv(
        "name,RNA-200,n",
        "RNA-200,x,1",
        "a,rna-2000,2",
        'b,"say ""RNA-200""",3',
        "rna-,200,4",
        'c,"1,5",5',
        "1,5,6",
        "STRASSE,straße,7",
        'd,"Rna-200",8',
    )
    ref, _ = lab.add("t.csv", data)

    def found(find: str, **query: Any) -> list[int]:
        page = answer(lab, ref, find=find, **query)
        assert page.rows_in_file == 8 and page.total == len(page.rows)
        return numbers(page)

    assert found("rNa-200") == [1, 2, 3, 8]
    assert found('"RNA') == [3]
    assert found('""') == []
    assert found("1,5") == [5]  # of one cell, and not of two
    assert found("rna-,200") == []
    assert found("Straße") == [7]
    assert found("strasse") == [7]
    assert found(" ") == [3]
    assert found("") == list(range(1, 9))
    assert found("nothing of the kind") == []
    assert found("rna-200", sort=2, down=1) == [8, 3, 2, 1]
    assert found("rna-200", sort=0) == [2, 3, 8, 1]
    page = answer(lab, ref, find="rna-200", sort=2, down=1, start=1, limit=2)
    assert (numbers(page), page.total) == ([3, 2], 4)


def test_a_page_of_ten_thousand_rows(lab: Lab) -> None:
    found = table(lab, csv("n", *["1"] * 10_001), limit=10_000)
    assert (len(found.rows), found.total) == (10_000, 10_001)


# A page that would be too large ----------------------------------------------------


def test_a_page_of_many_columns(lab: Lab) -> None:
    line = ",".join(["1"] * 5000)
    found = table(lab, csv(*[line] * 60), limit=500)
    assert len(found.rows) == 40 and found.total == 60


def test_a_page_of_much_text(lab: Lab, monkeypatch: pytest.MonkeyPatch) -> None:
    ref, _ = lab.add("t.csv", csv("a,b", *["é,123456"] * 10))
    monkeypatch.setattr(tables_api, "MOST_TEXT", 24)  # three rows of 8 bytes
    assert numbers(answer(lab, ref)) == [1, 2, 3]
    assert numbers(answer(lab, ref, start=3)) == [4, 5, 6]
    monkeypatch.setattr(tables_api, "MOST_TEXT", 1)
    assert numbers(answer(lab, ref, start=9)) == [10]  # never none
    monkeypatch.setattr(tables_api, "MOST_CELLS", 1)
    assert numbers(answer(lab, ref)) == [1]


# What is not read ------------------------------------------------------------------


# As an agent's script writes them, and as the window shows them: six digits of each.
MEASURES = csv(
    "name,p,share,count",
    "a,0.0000014943876805625557,0.8886016071938435,1234565",
    "b,0.000001494396,0.888603,-1234565",
    "c,0.00000149,2.0999,1500",
    "d,NA,2.1049,1498",
    "e,,2.1149,inf",
    "f,1.5,2.1,0",
)


@pytest.mark.parametrize(
    ("find", "rows"),
    [
        ("1.49439e-6", [1]),
        ("1.49439E-6", [1]),
        (" 1.49439e-06 ", [1]),
        # both numbers are written so from their beginnings, whatever is shown
        ("0.00000149439", [1, 2]),
        ("0.888602", [1]),
        ("0.888603", [2]),
        # three digits, the zero among them: 2.0999, 2.1049 and 2.1, and not 2.1149
        ("2.10", [3, 4, 6]),
        ("2.11", [5]),
        # two digits with a point: 2.1149 rounds to them too
        ("2.1", [3, 4, 5, 6]),
        # two digits without one: as text alone
        ("21", []),
        ("1500", [3]),
        ("1.50e3", [3, 4]),
        ("1.50e+3", [3, 4]),
        # a half goes away from zero, as the window rounds
        ("1.23457e+6", [1]),
        ("-1.23457e+6", [2]),
        ("1.23456e+6", []),
        # written so or shown so; the zero of the last row is not: a zero typed has no
        # digits to round to
        ("0.00", [1, 2, 3]),
        # no numbers, or none that a number of a cell could be rounded to
        ("inf", [5]),
        ("1.00e999", []),
        ("1.00e-999", []),
        ("1.00e999999999999999999999", []),
        ("1.4.9", []),
    ],
)
def test_a_number_is_found_as_it_is_shown(lab: Lab, find: str, rows: list[int]) -> None:
    assert numbers(table(lab, MEASURES, find=find)) == rows


def test_a_whole_number_of_three_digits_is_a_number(lab: Lab) -> None:
    ref, _ = lab.add("t.csv", csv("a", "1999.8", "2000", "19.8", "20", "199.8"))

    def found(find: str) -> list[int]:
        return numbers(answer(lab, ref, find=find))

    assert found("2000") == [1, 2]
    assert found("20") == [2, 4]  # two digits: as text alone
    assert found("20.") == [3, 4]
    assert found("200") == [2, 5]  # three digits: the value of the last


@pytest.mark.parametrize(
    ("cell", "shown"),
    [
        # the window's own cases (table-rows.spec.ts)
        ("21751.3204", "21751.3"),
        ("0.8886016071938435", "0.888602"),
        ("3.352703", "3.35270"),
        ("-2.359101", "-2.35910"),
        ("0.00012345678", "0.000123457"),
        ("0.000001494387680562", "1.49439e-6"),
        ("1.4675737124985498e-38", "1.46757e-38"),
        ("1.23456789e+10", "1.23457e+10"),
        ("1234567.891", "1234567.9"),
        *(
            (same, same)
            for same in (
                "",
                "NA",
                "1200",
                "2999999",
                "12345678901",
                "2.446",
                "0.011506",
                "0.000000",
                "0.00000000",
                "1.5e-7",
                "1.2345678e-400",
                "1.2345678e400",
                "1234567890123456.25",
                "1.2345678 nM",
                "2027.01.01",
            )
        ),
        # what its ``toPrecision`` and ``toExponential`` make of a half
        ("1.953125", "1.95313"),
        ("-1.953125", "-1.95313"),
        ("1.2345650e6", "1.23457e+6"),
        ("623126422063259.75", "623126422063259.8"),
        # and of forms that files have
        ("99.999999999", "100.000"),
        ("99999.999999", "100000"),
        ("1234567.8e-12", "1.23457e-6"),
        ("-0000000123.483427", "-123.483"),
        (".1234567", "0.123457"),
        ("1.5000000e10", "1.50000e+10"),
        ("1234567.0", "1234567.0"),
    ],
)
def test_a_number_as_the_window_shows_it(cell: str, shown: str) -> None:
    assert tablefiles.shown(cell.encode()) == shown.encode()


# Each is a number whose shown form has a word that the file's text of it lacks, or
# has elsewhere: a search that looks only at likely cells must not pass them by.
@pytest.mark.parametrize(
    ("cell", "find"),
    [
        ("9.9999999999", "10.0000"),
        ("99.999999999", "100.000"),
        ("0.0999999999", "0.100"),
        ("12345.67", "45.7"),
        ("1.2999996", "1.30000"),
        ("-.0000088332086", "1e-6"),
        (".1234567", "0.12"),
        ("-0000123.483427", "-12"),
        ("123.4567890e-5", "0.0012"),
        ("12.34567890e3", "45.7"),
        ("0.00000012345678", "e-7"),
        ("6.79684848e-323", "6.9169"),
        ("240545548148874.24148831238387286", "874.3"),
        ("99999.049999999999999999999", "99999.1"),
        ("1.9999999999", "00000"),
        # written with an exponent and shown without one, or with another form of it
        ("9.765625000000000e-4", ".00"),
        ("1.578125000000000e+1", "5.7813"),
        ("9.09755972068e12", "+"),
        ("9.09755972068e12", "756e+1"),
        ("9.9999999999e11", "+12"),
        ("1.2345678e07", "+7"),
        ("-.1234567", "0."),
        # rounded up from a half, and from what a computer takes for one
        ("12.34375", "438"),
        ("99999.049999999999999999999", "999.1"),
    ],
)
def test_what_is_shown_of_a_number_is_found(lab: Lab, cell: str, find: str) -> None:
    assert find.encode() in tablefiles.shown(cell.encode())
    for data in (csv("a,b", f"{cell},x"), csv("a,b", f'x,"{cell}"')):
        assert numbers(table(lab, data, find=find)) == [1]


@pytest.mark.parametrize(
    ("cell", "find"),
    [
        ("12.4394712", "43947"),
        ("0.123456789", "789"),
        ("1.2345678e-9", "45678"),
        ("0.0999999999", "999"),
        ("99.999999999", "9.999"),
        ("-30.12345678", "12345678"),
        ("-0000123.483427", "0123.4"),
    ],
)
def test_a_digit_that_is_not_shown_is_not_found(lab: Lab, cell: str, find: str) -> None:
    assert table(lab, csv("a", cell), find=find).total == 0


def test_a_tie_is_rounded_as_in_the_window(lab: Lab) -> None:
    data = csv("p", "1.25e-5", "1.349e-5", "1.35e-5", "-1.25e-5", "1.41e-5", "0.125")
    ref, _ = lab.add("t.csv", data)

    def found(find: str) -> list[int]:
        return numbers(answer(lab, ref, find=find))

    # 1.35e-5 is held a little under what is written, and so goes down
    assert found("1.3e-5") == [1, 2, 3]
    assert found("1.4e-5") == [5]
    assert found("1.2e-5") == []
    assert found("-1.3e-5") == [4]
    assert found("0.13") == [6]  # a true half goes away from zero


# 50964.963 is shown as 50965.0, and found by what stands in the file all the same
@pytest.mark.parametrize(
    ("cell", "find", "found"),
    [
        ("50964.963", "50964", True),
        ("50964.963", "50964.9", True),
        ("50964.963", "50964.96", True),
        ("50964.963", "50964.963", True),
        ("50964.963", "0964.9", False),  # from its beginning alone
        ("-50964.963", "50964.9", True),  # its sign or not
        ("-50964.963", "-50964.9", True),
        ("+50964.963", "50964.9", True),
        ("50964.963", "-50964.9", False),
        ("50964.963", "+50964.9", False),
        ("1.2345678E-9", "1.2345678e", True),  # capitals or not
        ("12.4394712", "12.4394", True),
        ("-0.000012345678", "0.0000123", True),
    ],
)
def test_a_number_is_found_by_how_it_is_written_from_its_beginning(
    lab: Lab, cell: str, find: str, found: bool
) -> None:
    for data in (csv("a,b", f"{cell},x"), csv("a,b", f'x,"{cell}"')):
        assert table(lab, data, find=find).total == int(found)


def test_a_number_of_more_digits_than_a_computer_holds(lab: Lab) -> None:
    # written another way than typed, so that only the value can tell
    data = csv("a", "1.00000000000000000e-1", "0.1000001")
    assert numbers(table(lab, data, find="0.100000000000000000")) == [1]


@pytest.mark.parametrize("find", ["1e-999999999", "1.5e-999999999999999999999"])
def test_a_number_too_small_to_be_one_is_text_alone(lab: Lab, find: str) -> None:
    assert table(lab, csv("a", "0.5", find), find=find).total == 1


def test_negative_numbers(lab: Lab) -> None:
    data = csv("n", "-30.4999999", "-30.5000001", "30.5", "-0.00012345678", "-7")
    ref, _ = lab.add("t.csv", data)

    def found(find: str) -> list[int]:
        return numbers(answer(lab, ref, find=find))

    assert found("-30.5") == [1, 2]
    assert found("30.5") == [1, 2, 3]  # the first two are shown with it
    assert found("-30") == [1, 2]
    assert found("-1.2346e-4") == [4]
    assert found("-123457") == []


# 98.7 is 1e2 when rounded to one digit, and its exponent is one less
@pytest.mark.parametrize(
    ("find", "rows"), [("1e2", [1, 3]), ("-1e2", [2]), ("1.00e2", [3])]
)
def test_a_value_just_below_a_power_of_ten(
    lab: Lab, find: str, rows: list[int]
) -> None:
    data = csv("n", "9.870703125e+1", "-9.870703125e+1", "99.96")
    assert numbers(table(lab, data, find=find)) == rows


def test_a_word_for_nothing_in_a_column_of_numbers(lab: Lab) -> None:
    data = csv("a,b", "NA,-", "-3,NaN", "nan,0.0000001234567", ",5")
    ref, _ = lab.add("t.csv", data)
    assert kinds(answer(lab, ref)) == ["number", "number"]

    def found(find: str) -> list[int]:
        return numbers(answer(lab, ref, find=find))

    assert found("NA") == [1, 2, 3]
    assert found("nan") == [2, 3]
    assert found("-") == [1, 2, 3]  # the last of these shows 1.23457e-7
    assert found("-3") == [2]


def test_numbers_in_a_row_with_quotes(lab: Lab) -> None:
    data = csv("a,b", '"x, y","0.33333333"', '"1,2",3.1999999')
    ref, _ = lab.add("t.csv", data)

    def found(find: str) -> list[int]:
        return numbers(answer(lab, ref, find=find))

    assert found("0.333333") == [1]
    assert found("0.333334") == []
    assert found("3.20000") == [2]
    assert found("1,2") == [2]


def test_a_number_too_long_to_be_one_is_searched_as_written(lab: Lab) -> None:
    long = "1." + "0" * tablefiles.LONGEST_CELL + "123456789"
    found = table(lab, csv("a", long), find="123456789")
    assert kinds(found) == ["number"] and found.total == 1


def test_t_and_u_are_the_same_in_a_motif(lab: Lab) -> None:
    data = csv(
        "name,seq,note",
        "a,CCGGACUCC,factor",
        "b,CCGGACTCC,facuor",
        "c,ggacu,ACU here",
        "d,GGAGT,CU",
        "e,AAAA,ACT",
    )
    ref, _ = lab.add("t.csv", data)

    def found(find: str) -> list[int]:
        return numbers(answer(lab, ref, find=find))

    assert found("GGACT") == found("ggacu") == [1, 2, 3]
    assert found("ACT") == found("acu") == [1, 2, 3, 5]
    assert found("factor") == [1]  # not a motif: it has other letters
    assert found("CT") == [1, 2, 5]  # nor is one of two letters
    assert found("CU") == [1, 2, 3, 4]
    assert found("GGNCU") == []  # N stands for itself
    # and in a row with quotes
    assert table(lab, csv("a", '"x, GGACU"'), find="ggact").total == 1


def test_a_number_is_found_in_a_column_of_numbers_only(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    # the second column holds text, and the third is a number in its first rows only
    data = csv("a,b,c", '1.4999999,x,"1.4999999"', "1,1.4999999,1_500", "2,y,3")
    monkeypatch.setattr(tablefiles, "TYPED_ROWS", 1)
    ref, _ = lab.add("t.csv", data)
    assert numbers(answer(lab, ref, find="1.50")) == [1]
    assert numbers(answer(lab, ref, find="1.50e3")) == []


def test_a_number_is_found_in_rows_that_are_short_and_in_order(lab: Lab) -> None:
    data = csv("a,b", "z", "y,0.33333333", "x,0.3333333", "w,0.4")
    found = table(lab, data, find="0.333", sort=0)
    assert (numbers(found), found.total) == ([3, 2], 2)


@pytest.mark.parametrize("find", ["0,888602", "0.888602"])
def test_a_number_of_a_file_with_decimal_commas(lab: Lab, find: str) -> None:
    data = csv("a;b", "x;0,8886016071938435", "y;0,9")
    assert numbers(table(lab, data, find=find)) == [1]


# Staying with a row -------------------------------------------------------------


NAMED = csv("n,group", *(f"{n},{'odd' if n % 2 else 'even'}" for n in range(1, 24)))


@pytest.mark.parametrize("part", [4, 50_000])
def test_the_page_in_which_a_row_stands(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, part: int
) -> None:
    monkeypatch.setattr(tablefiles, "_PART", part)
    ref, _ = lab.add("t.csv", NAMED)
    client = client_of(lab)

    def page(row: int, **query: Any) -> tuple[int, int | None, list[int]]:
        found = answer(lab, ref, client=client, row=row, limit=5, **query)
        return found.from_, found.at, numbers(found)

    assert page(1) == (0, 0, [1, 2, 3, 4, 5])
    assert page(5) == (0, 4, [1, 2, 3, 4, 5])
    assert page(6) == (5, 5, [6, 7, 8, 9, 10])
    assert page(23) == (20, 22, [21, 22, 23])
    # the place in the order and among what is found, and not the number of the row
    assert page(6, sort=0, down=1) == (15, 17, [8, 7, 6, 5, 4])
    assert page(13, find="odd") == (5, 6, [11, 13, 15, 17, 19])
    assert page(13, find="odd", sort=0, down=1) == (5, 5, [13, 11, 9, 7, 5])
    # not among them, and no such row: the first page
    assert page(12, find="odd") == (0, None, [1, 3, 5, 7, 9])
    for none in (0, 24, 10**30):
        assert page(none) == (0, None, [1, 2, 3, 4, 5])
        assert page(none, sort=0) == (0, None, [1, 2, 3, 4, 5])
    assert answer(lab, ref, client=client).at is None


@pytest.mark.parametrize("part", [2, 50_000])
def test_where_many_rows_stand(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, part: int
) -> None:
    monkeypatch.setattr(tablefiles, "_PART", part)
    ref, _ = lab.add("t.csv", NAMED)

    def places(*rows: int, **query: Any) -> list[int | None] | None:
        asked = ",".join(map(str, rows))
        found = answer(lab, ref, places=asked, **query)
        plain = answer(lab, ref, **query)
        # nothing else changes
        assert found.model_copy(update={"places": None}) == plain
        return found.places

    everything = numbers(answer(lab, ref))
    for query in (
        {},
        {"sort": 0},
        {"sort": 0, "down": 1},
        {"find": "1"},
        {"find": "1", "sort": 0, "down": 1},
        {"find": "no such text"},
        {"sort": 1, "limit": 2, "from": 2},
    ):
        whole = {k: v for k, v in query.items() if k not in ("limit", "from")}
        order = numbers(answer(lab, ref, **whole))
        stand = [order.index(n) if n in order else None for n in everything]
        assert places(*everything, **query) == stand
        # in the order asked, each as often as asked, and no such row
        last = len(everything)
        assert places(last, 1, last + 1, 1, 10**17, **query) == [
            stand[-1],
            stand[0],
            None,
            stand[0],
            None,
        ]
    assert answer(lab, ref).places is None
    # beside "row", which moves the page
    found = answer(lab, ref, places="1,2", row=2, limit=1, sort=0)
    assert found.places is not None
    assert (found.places[1], numbers(found)) == (found.at, [2])


def test_the_places_of_a_changed_file_are_of_its_new_order(lab: Lab) -> None:
    ref, path = lab.add("t.csv", csv("a", "1", "2", "3"))
    assert answer(lab, ref, sort=0, places="1,3").places == [0, 2]
    path.write_bytes(csv("a", "3", "2", "1"))
    found = answer(lab, ref, sort=0, places="1,3")
    assert (found.places, numbers(found)) == ([2, 0], [3, 2, 1])


@pytest.mark.parametrize(
    "places",
    ["", "0", "-1", "+1", "1.5", "a", "1,,2", "1,2,", " 1", "1;2", "1" * 19]
    + [",".join(["1"] * 501)],
)
def test_what_are_no_row_numbers_is_refused(lab: Lab, places: str) -> None:
    ref, _ = lab.add("t.csv", SCORES)
    reply = ask(lab, ref, places=places)
    assert reply.status_code == 422
    assert reply.json()["detail"] == (
        "“places” takes the numbers of at most 500 rows, each from 1 on, with "
        "commas between them."
    )


def test_five_hundred_rows_can_be_asked_at_once(lab: Lab) -> None:
    ref, _ = lab.add("t.csv", SCORES)
    found = answer(lab, ref, places=",".join(["1"] * 500))
    assert found.places == [0] * 500


@pytest.mark.parametrize(
    ("name", "data", "decimal"),
    [
        ("t.csv", b"a,b\n1,2\n", "."),
        ("t.tsv", b"a\tb;c\n1\t2\n", "."),
        ("t.csv", b"a\tb\n1\t2\n", "."),
        ("t.csv", b"a;b\n1,5;2\n", ","),
    ],
)
def test_the_answer_says_which_decimal_sign_the_file_has(
    lab: Lab, name: str, data: bytes, decimal: str
) -> None:
    assert table(lab, data, name).decimal == decimal


def test_a_comma_makes_a_number_only_between_semicolons(lab: Lab) -> None:
    for part, kind in [(";", "number"), ("|", "text"), ("\t", "text")]:
        data = f"sep={part}\na{part}n\nx{part}1,5\n".encode()
        found = table(lab, data)
        assert kinds(found) == ["text", kind]
        assert found.decimal == ("," if part == ";" else ".")


@pytest.mark.parametrize(("cell", "shown"), EXAMPLES["shown"])
def test_a_shared_example_of_what_is_shown(cell: str, shown: str) -> None:
    assert tablefiles.shown(cell.encode()) == shown.encode()


@pytest.mark.parametrize(
    ("cell", "kind", "find", "decimal", "found"), EXAMPLES["found"]
)
def test_a_shared_example_of_what_is_found(
    monkeypatch: pytest.MonkeyPatch,
    cell: str,
    kind: str,
    find: str,
    decimal: str,
    found: bool,
) -> None:
    # three plain rows say what the column holds, and the cell stands below them
    monkeypatch.setattr(tablefiles, "TYPED_ROWS", 3)
    part = ";" if decimal == "," else ","
    plain = ["1", "2", "3"] if kind == "number" else ["a", "b", "c"]
    quoted = '"' + cell.replace('"', '""') + '"'
    bare = [] if part in cell or "\n" in cell else [cell]
    for written in [quoted, *bare]:
        data = csv(f"c{part}d", *(f"{one}{part}" for one in plain), f"{written}{part}")
        index = tablefiles.index(data, ".csv")
        assert (index.kinds[0], index.decimal) == (kind, decimal)
        row = data[index.starts[3] : index.ends[3]]
        assert tablefiles._matcher(index, find)(row) is found, written


def test_a_row_or_a_place_and_not_both(lab: Lab) -> None:
    ref, _ = lab.add("t.csv", SCORES)
    for start in (0, 1):
        reply = ask(lab, ref, start=start, row=1)
        assert (reply.status_code, reply.json()) == (
            422,
            {"detail": "Send “from” or “row”, not both."},
        )
    assert ask(lab, ref, row=-1).status_code == 422


# Cells that are not shortened ------------------------------------------------------


def test_whole_cells(lab: Lab) -> None:
    long = "é" * 3000
    ref, _ = lab.add("t.csv", csv("a,b", f"{long},x", "y,z"))
    short = answer(lab, ref)
    assert (cells(short)[0][0], short.rows[0].cut) == (long[:2000], [0])
    found = answer(lab, ref, whole=1)
    assert cells(found) == [[long, "x"], ["y", "z"]]
    assert [row.cut for row in found.rows] == [[], []]


def test_whole_cells_end_a_page_sooner(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(tables_api, "MOST_TEXT", 5000)
    long = "x" * 3000
    ref, _ = lab.add("t.csv", csv("a", long, long, "y" * 9000, "z"))
    assert cells(answer(lab, ref, whole=1)) == [[long]]
    assert cells(answer(lab, ref, whole=1, start=1)) == [[long]]
    alone = answer(lab, ref, whole=1, start=2)
    assert (cells(alone), alone.rows[0].cut) == ([["y" * 5000]], [0])


def test_a_row_that_is_more_than_a_page(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(tables_api, "MOST_TEXT", 1000)
    # the short ones stay, and the long ones are cut to the same size, that just fits
    row = ["a" * 100, "b" * 2500, "c" * 10, "d" * 600, "é" * 900, "f" * 201]
    ref, _ = lab.add("t.csv", csv("a,b,c,d,e,f", ",".join(row), "1,2,3,4,5,6"))
    found = answer(lab, ref, whole=1)
    (first,) = found.rows
    assert first.cut == [1, 3, 4]
    assert [len(cell.encode()) for cell in first.cells] == [100, 229, 10, 229, 228, 201]
    assert first.cells[4] == "é" * 114  # half a character is left out
    assert (first.cells[1], first.cells[3]) == ("b" * 229, "d" * 229)
    # and one long cell alone, just over and just under
    ref, _ = lab.add("one.csv", csv("a", "é" * 501))
    assert answer(lab, ref, whole=1).rows[0].cells == ["é" * 500]
    ref, _ = lab.add("fits.csv", csv("a", "é" * 500))
    assert answer(lab, ref, whole=1).rows[0].cut == []


# Work in parts -------------------------------------------------------------------


@pytest.mark.parametrize("down", [0, 1])
def test_an_order_in_parts_is_the_order(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, down: int
) -> None:
    data = csv(
        "n,w",
        *(f"{n % 7},RNA-{n % 5}" for n in range(60)),
        "NA,",
        "x,2",
        "3,-",
    )
    ref, _ = lab.add("t.csv", data)
    whole = [numbers(answer(lab, ref, sort=n, down=down)) for n in (0, 1)]
    monkeypatch.setattr(tablefiles, "_PART", 4)
    sizes: list[int] = []

    def sorting(keys: range, **how: Any) -> list[int]:
        sizes.append(len(keys))
        return sorted(keys, **how)

    monkeypatch.setattr(tablefiles, "sorted", sorting, raising=False)
    assert [numbers(answer(lab, ref, sort=n, down=down)) for n in (0, 1)] == whole
    assert max(sizes) == 4, "more than a part sorted in one step"


@pytest.mark.parametrize("quote", ["", '"'])
def test_a_long_cell_is_searched_in_pieces(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, quote: str
) -> None:
    monkeypatch.setattr(tablefiles, "_PIECE", 4)
    data = csv("a,b", f"{quote}abcdefgHIJ{quote},k", "Straßenbahn,")
    ref, _ = lab.add("t.csv", data)
    for find, rows in (
        ("defg", [1]),
        ("ghij", [1]),
        ("j", [1]),
        ("abcdefghij", [1]),
        ("jk", []),
        ("k", [1]),
        ("STRAßENBAHN", [2]),
        ("aße", [2]),
        ("strassenbahn", []),
    ):
        assert numbers(answer(lab, ref, find=find)) == rows, find


def test_half_a_letter_at_the_end_of_a_file(lab: Lab) -> None:
    found = table(lab, b"a\nx\xc3")
    assert cells(found) == [["x\u00c3"]] and "Windows-1252" in found.notes[0]


def test_spaces_round_a_number_do_not_count_in_an_order(lab: Lab) -> None:
    found = table(lab, csv("n", "10", " 9 ", " NA ", "1"), sort=0)
    assert numbers(found) == [4, 2, 1, 3]


def test_a_number_with_spaces_before_it_is_found_by_its_value(lab: Lab) -> None:
    assert numbers(table(lab, csv("n", "  0.123456789"), find="0.1235")) == [1]


def test_a_typed_number_of_very_many_digits(lab: Lab) -> None:
    ref, _ = lab.add("t.csv", csv("n", "0.1"))
    # as many as the window rounds to, and one more
    assert numbers(answer(lab, ref, find="0.1" + "0" * 99)) == [1]
    assert numbers(answer(lab, ref, find="0.1" + "0" * 100)) == []
    for find in ("1e999999999", "1e-999999999", "0.0e999999999"):
        assert numbers(answer(lab, ref, find=find)) == [], find


def test_words_that_are_not_compared_alike_are_searched_apart(lab: Lab) -> None:
    ref, _ = lab.add("t.csv", csv("a", "Stra\u00dfe", "strasse"))
    client = client_of(lab)
    for find, rows in (("stra\u00dfe", [1]), ("strasse", [2]), ("STRASSE", [2])):
        found = ask(lab, ref, client=client, find=find).json()
        assert numbers(Table.model_validate(found)) == rows, find


def test_the_sign_for_a_millionth_in_a_column_of_numbers(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(tablefiles, "TYPED_ROWS", 1)
    # the quoted cell is parted and looked at by itself
    ref, _ = lab.add("t.csv", csv("n", "1", '"5 \u00b5M"', "5 \u03bcM"))
    for find in ("\u00b5m", "\u03bcM"):
        assert numbers(answer(lab, ref, find=find)) == [2, 3], find


def test_a_long_run_of_digits_does_not_hold_up_a_search() -> None:
    # A search once took a time that grew with the square of such a cell: minutes here.
    data = b"name,bits\nprobe," + b"10" * 200_000 + b"\n"
    index = tablefiles.index(data, ".csv")
    before = time.process_time()
    for find in ("0.1", "1.1", "1e-5", "1010.5"):
        tablefiles.order(index, data, None, False, find)
    assert time.process_time() - before < 10


def test_a_long_row_is_checked_in_pieces(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Of more than 5 KiB at once, zlib gives up Python's lock, and for each row of a
    # wide table: nothing else of the service ran until the file was read.
    sizes: list[int] = []

    def noted(data: bytes, value: int = 0) -> int:
        sizes.append(len(data))
        return zlib.crc32(data, value)

    row = bytes(range(256)) * 80
    assert tablefiles.check_of(row) == zlib.crc32(row)
    monkeypatch.setattr(tablefiles, "zlib", SimpleNamespace(crc32=noted))
    found = table(lab, csv("a", "x" * 20_000, "y"), whole=1)
    assert found.rows_in_file == 2 and len(found.rows) == 2
    assert max(sizes) <= 5 * 1024 and sum(sizes) == 2 * 20_001


@pytest.mark.parametrize(
    ("name", "cell", "find"),
    [
        # as shown, rounded up from the digits that are written
        ("t.csv", "0.129999999", "0.13"),
        # as held, a little under what is written
        ("t.csv", "2.3", "2.2999999999999998"),
        # the exponent that a number is shown with is not in what is written
        ("t.csv", "0.00000000000098765432", "-13"),
        ("t.csv", "987.65432e-15", "-13"),
        # as small as this, what a computer holds is not what is written
        ("t.csv", "5e-324", "4.94e-324"),
        ("t.csv", "0.000645e-0320", "4.941e-324"),
        # with 16 digits shown, two off in the last one: 999999999999999.3
        ("t.csv", "999999999999999.199", "999.3"),
        # the quotes of the format can stand in the middle of a number
        ("t.csv", '"1"234.5', "1234"),
        # and a comma for its point
        ("t.csv", "12,3456", "12.35"),
    ],
)
def test_a_row_is_not_passed_over(lab: Lab, name: str, cell: str, find: str) -> None:
    head = "a;b" if "," in cell else "a,b"
    data = csv(head, f"{cell}{head[1]}x")
    found = table(lab, data, name, find=find)
    assert (found.columns[0].kind, numbers(found)) == ("number", [1])


@pytest.mark.parametrize(
    "field", ["st_dev", "st_ino", "st_size", "st_mtime_ns", "st_ctime_ns"]
)
def test_a_file_is_known_again_only_where_all_of_this_is_the_same(field: str) -> None:
    one = dict.fromkeys(
        ("st_dev", "st_ino", "st_size", "st_mtime_ns", "st_ctime_ns"), 1
    )
    other = {**one, field: 2}
    assert remembered.identity(cast(os.stat_result, SimpleNamespace(**one))) != (
        remembered.identity(cast(os.stat_result, SimpleNamespace(**other)))
    )


def test_a_file_that_changes_twice_while_it_is_read(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    ref, file = lab.add("t.csv", csv("n", "1"))
    new = csv("n", "3", "4", "5")
    rewriting(monkeypatch, file, [csv("n", "2", "2"), new])
    assert answer(lab, ref).ref.uri.endswith(sha256(new))


def test_the_files_remembered_have_no_more_rows_together_than_one_may(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, passes: list[str]
) -> None:
    monkeypatch.setattr(tablefiles, "MAX_ROWS", 5)
    refs = [lab.add("t.csv", SCORES)[0] for _ in range(3)]  # two rows each
    client = client_of(lab)

    def indexed(ref: str) -> bool:
        passes.clear()
        assert ask(lab, ref, client=client).status_code == 200
        return "index" in passes

    assert [indexed(ref) for ref in refs] == [True, True, True]
    assert [indexed(refs[1]), indexed(refs[2]), indexed(refs[0])] == [
        False,
        False,
        True,
    ]


def test_numbers_with_decimal_commas_and_no_names(lab: Lab) -> None:
    found = table(lab, b"1,5;2,5;3,5\n4;5,5;6\n")
    assert (names(found), found.decimal) == (["", "", ""], ",")
    assert cells(found) == [["1,5", "2,5", "3,5"], ["4", "5,5", "6"]]


def test_a_refused_file_is_not_remembered(lab: Lab, passes: list[str]) -> None:
    refs = [lab.add("t.csv", SCORES)[0] for _ in range(remembered.FILES)]
    refused, _ = lab.add("t.csv", "n\n1\n".encode("utf-16"))
    client = client_of(lab)
    for ref in refs[:-1]:
        assert ask(lab, ref, client=client).status_code == 200
    assert ask(lab, refused, client=client).status_code == 422
    assert ask(lab, refs[-1], client=client).status_code == 200
    passes.clear()
    assert ask(lab, refs[0], client=client).status_code == 200
    assert passes == []


def test_a_file_that_cannot_be_read(lab: Lab, monkeypatch: pytest.MonkeyPatch) -> None:
    ref, _ = lab.add("t.csv", SCORES)

    def fails(*args: Any) -> bytes:
        raise PermissionError(13, "Permission denied")

    monkeypatch.setattr(remembered, "whole", fails)
    reply = ask(lab, ref)
    assert (reply.status_code, reply.json()) == (404, MISSING)


def test_the_limit_of_bytes(lab: Lab) -> None:
    ref, file = lab.add("t.csv", SCORES)
    os.truncate(file, tablefiles.MAX_BYTES + 1)
    reply = ask(lab, ref)
    file.unlink()  # pytest keeps what a test leaves
    assert (reply.status_code, reply.json()) == (
        422,
        {
            "detail": "The file has 134,217,729 bytes, more than the 134,217,728 "
            "(128 MiB) that are read as a table. Ask your agent for a smaller one: "
            "with only the rows or columns that you need, or in parts."
        },
    )


def test_the_limits_of_rows_and_columns(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert (tablefiles.MAX_ROWS, tablefiles.MAX_COLUMNS) == (5_000_000, 5_000)
    assert len(table(lab, csv(",".join(["a"] * 5000))).columns) == 5000
    assert refused(lab, csv(",".join(["a"] * 5001))) == (
        "The file has more than 5,000 columns, the most that is read as a table. Ask "
        "your agent for a file with fewer columns, or with its rows and columns "
        "swapped."
    )
    monkeypatch.setattr(tablefiles, "MAX_COLUMNS", 3)
    assert refused(lab, csv("a,b", "1,2,3,4")).startswith("The file has more than 3 ")
    monkeypatch.setattr(tablefiles, "MAX_ROWS", 3)
    assert table(lab, csv("a", "1", "2", "3")).rows_in_file == 3
    assert refused(lab, csv("a", "1", "2", "3", "4")) == (
        "The file has more than 3 rows, the most that is read as a table. Ask your "
        "agent to split it, or to keep only the rows that you need."
    )


def test_columns_are_counted_as_the_cells_are_parted(lab: Lab) -> None:
    quoted = ",".join(['"a,b"'] * 5000)
    assert len(table(lab, csv(quoted, quoted), limit=1).columns) == 5000
    assert "5,000 columns" in refused(lab, csv(quoted + ',"x"'))
    assert "5,000 columns" in refused(lab, csv("a", quoted + ","))
    # commas in quotes part nothing, however many there are
    commas = "," * 6000
    assert cells(table(lab, csv("a", f'"{commas}"'))) == [[commas[:2000]]]
    # a comment of more cells than a table has is no more than a comment
    assert names(table(lab, csv("#" + commas, "a,b", "1,2"))) == ["a", "b"]


@pytest.mark.parametrize(
    "data",
    [
        b",".join([b'""'] * 400_000),
        b"a,b\n" + b"," * 1_000_000,
        b"#" + b"," * 1_000_000 + b"\na\n1\n",
        b'"a"b' * 250_000 + b"\n1\n",
        b"a\nx\n" + b"1a" * 500_000,
    ],
    ids=["quoted", "a later row", "a comment", "a first line", "a sort key"],
)
def test_a_line_made_to_take_the_memory(data: bytes) -> None:
    # A list of every cell or digit of such a line takes a hundred times its size.
    tracemalloc.start()
    try:
        try:
            found = tablefiles.index(data, ".csv")
            tablefiles.order(found, data, 0, False, "")
        except tablefiles.TableError:
            pass
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()
    assert peak < 12 * len(data)


def test_a_row_is_matched_no_further_than_it_takes_to_refuse_it() -> None:
    # A pattern that fails on a wider row would be tried again from each byte of it,
    # which for one long line is hours.
    line = b"," * (tablefiles.MAX_COLUMNS + 1000) + b"\n"
    found = tablefiles._PATTERNS[b","][0].search(line)
    assert found is not None
    assert (found.start(), found[1].count(b",")) == (0, tablefiles.MAX_COLUMNS)


@pytest.mark.parametrize("name", ["t.xlsx", "t.parquet", "t.txt", "t.csv.gz", "t"])
def test_a_name_that_is_not_read(lab: Lab, name: str) -> None:
    assert refused(lab, SCORES, name) == (
        "A table is shown from a CSV or TSV file (.csv or .tsv), not yet from Excel "
        "or Parquet. Save the sheet as CSV, or ask your agent to write the table as "
        "CSV, and open that file."
    )


def test_what_is_not_there_or_not_the_right_thing(lab: Lab) -> None:
    ref, file = lab.add("t.csv", SCORES)
    for asked, status in (
        (f"isd://{lab.uuid}/artifact/99", 404),
        (f"{ref}/row/1", 404),
        ("isd://00000000-0000-4000-8000-000000000000/artifact/1", 404),
        ("nonsense", 422),
        (f"isd://{lab.uuid}/dataset/1", 422),
        (lab.record("hp"), 422),
    ):
        reply = ask(lab, asked)
        assert reply.status_code == status, (asked, reply.text)
    assert ask(lab, lab.record("hp")).json() == {
        "detail": "This is not a file, so there is no table to show. Open a CSV or "
        "TSV file instead."
    }
    assert ask(lab, f"isd://{lab.uuid}/artifact/99").json() == {
        "detail": say("target_not_there")
    }
    file.unlink()
    assert ask(lab, ref).json() == MISSING


def test_a_file_outside_the_folder_is_read_for_the_person_and_local_only(
    lab: Lab,
) -> None:
    ref, _ = lab.add("t.csv", SCORES, outside=True)
    for actor in (PERSON, LOCAL):
        assert ask(lab, ref, actor).status_code == 200
    reply = ask(lab, ref, AGENT)
    assert (reply.status_code, reply.json()) == (404, MISSING)


def test_what_is_remembered_is_not_given_to_another_reader(lab: Lab) -> None:
    ref, _ = lab.add("t.csv", SCORES, outside=True)
    actors = [PERSON, AGENT]
    app = FastAPI()
    app.include_router(tables_router(lab.projects, lambda: Reader(actors.pop(0))))
    client = TestClient(app)
    assert ask(lab, ref, client=client).status_code == 200
    assert ask(lab, ref, client=client).json() == MISSING


@pytest.mark.parametrize("when", ["before", "after the check"])
def test_a_link_out_of_the_project_is_not_followed(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, when: str
) -> None:
    ref, file = lab.add("t.csv", SCORES)
    target = lab.tmp / "secret.csv"
    target.write_bytes(b"secret\n1\n")
    checked = reads.located

    def exchange() -> None:
        file.unlink()
        file.symlink_to(target)

    def then_exchange(*args: Any) -> Path | None:
        found = checked(*args)
        exchange()
        return found

    if when == "before":
        exchange()
    else:
        monkeypatch.setattr(structures_api, "located", then_exchange)
    reply = ask(lab, ref)
    assert (reply.status_code, reply.json()) == (404, MISSING)


def test_a_hard_link_is_not_read(lab: Lab) -> None:
    ref, file = lab.add("t.csv", SCORES)
    os.link(file, lab.tmp / "another.csv")
    reply = ask(lab, ref)
    assert reply.status_code == 422 and "hard link" in reply.json()["detail"]


def test_studios_registry_is_never_opened(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Closing it would drop the locks that SQLite holds on it: refused by its path.
    ref, file = lab.add("t.csv", SCORES, outside=True)
    database = lab.projects.data_dir / DATABASE
    assert database.is_file()
    file.unlink()
    file.symlink_to(database)
    opened: list[object] = []
    monkeypatch.setattr(structures_api, "_opened", lambda *args: opened.append(args))
    reply = ask(lab, ref)
    assert (reply.status_code, reply.json(), opened) == (404, MISSING, [])


def test_who_may_ask(private_data_directory: Path) -> None:
    projects = Projects(private_data_directory, port=4100, detector=no_hazard)
    try:
        studio = Studio(projects)
        file = projects.get(studio.number).folder / "t.csv"
        file.write_bytes(SCORES)
        _, (artifact,) = Content(projects).save_experiment(
            studio.number, 1, "e", [("t", "report", file)], actor=LOCAL
        )
        client = TestClient(studio.app)
        path = f"/workspace/projects/{studio.number}/table"
        query = {"ref": f"isd://{studio.uuid}/artifact/{artifact}"}

        def asked(credential: str) -> int:
            reply = client.get(path, params=query, headers=bearer(credential))
            return reply.status_code

        assert [asked(SERVICE), asked(DESKTOP)] == [200, 200]
        assert [asked(studio.token("s1")), asked(studio.token("s2"))] == [401, 401]
    finally:
        projects.close()


# What is remembered ----------------------------------------------------------------


@pytest.fixture
def passes(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """Each pass over a whole file, and each index and order made of one."""
    made: list[str] = []

    def noted(owner: Any, name: str) -> None:
        real = getattr(owner, name)

        def call(*args: Any) -> Any:
            made.append(name.lstrip("_"))
            return real(*args)

        monkeypatch.setattr(owner, name, call)

    noted(remembered, "whole")
    noted(tablefiles, "index")
    noted(tablefiles, "order")
    return made


def test_a_file_is_read_whole_once_and_again_for_a_new_order_alone(
    lab: Lab, passes: list[str]
) -> None:
    ref, _ = lab.add("t.csv", csv("n", *map(str, range(1000))))
    client = client_of(lab)

    def page(**query: Any) -> list[str]:
        passes.clear()
        assert ask(lab, ref, client=client, **query).status_code == 200
        return list(passes)

    assert page() == ["whole", "index"]
    assert page(start=600) == []
    assert page(sort=0) == ["whole", "order"]
    assert page(sort=0, start=600) == []
    assert page(sort=0, down=1) == ["whole", "order"]
    assert page(find="RNA") == ["whole", "order"]
    assert page(find="rna", down=1) == []  # the same rows; ``down`` is of a sort
    assert page(sort=0) == []
    # only the last few orders
    for find in "123":
        page(find=find)
    assert page(sort=0) == []
    assert page(sort=0, down=1) == ["whole", "order"]
    # a column that is not there is not worth forgetting the file for
    assert ask(lab, ref, client=client, sort=9).status_code == 422
    assert page() == []


def test_no_more_than_the_files_size_is_asked_for(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Asked for the limit, each pass over a large file stayed in the process on macOS.
    ref, _ = lab.add("t.csv", SCORES)
    asked: list[int] = []
    rewriting(monkeypatch, lab.tmp / "unused", [], asked)
    client = client_of(lab)
    assert ask(lab, ref, client=client).status_code == 200
    assert ask(lab, ref, client=client, sort=0).status_code == 200
    assert max(asked) == len(SCORES) + 1


def test_only_the_last_few_files(lab: Lab, passes: list[str]) -> None:
    refs = [lab.add("t.csv", SCORES)[0] for _ in range(remembered.FILES + 1)]
    client = client_of(lab)

    def page(ref: str) -> int:
        passes.clear()
        assert ask(lab, ref, client=client).status_code == 200
        return passes.count("index")

    assert [page(ref) for ref in refs[:-1]] == [1] * remembered.FILES
    assert page(refs[0]) == 0
    assert page(refs[-1]) == 1
    assert page(refs[0]) == 0  # used of late
    assert page(refs[1]) == 1


def test_one_file_by_two_names_is_read_as_each_says(lab: Lab) -> None:
    ref, file = lab.add("t.csv", b"a,b\n1,2\n")
    tabbed, link = lab.add("t.tsv", b"x\n")
    link.unlink()
    link.symlink_to(file)  # the same file, opened for both
    client = client_of(lab)

    def named(asked: str) -> list[str]:
        return names(Table.model_validate(ask(lab, asked, client=client).json()))

    assert (named(ref), named(tabbed), named(ref)) == (["a", "b"], ["a,b"], ["a", "b"])


def test_a_file_that_changes_between_two_pages(lab: Lab) -> None:
    ref, file = lab.add("t.csv", csv("n", "1", "2", "3"))
    client = client_of(lab)
    assert ask(lab, ref, client=client, sort=0).status_code == 200
    new = csv("m", "30", "20")
    file.write_bytes(new)
    for order in (None, 0):
        query = {} if order is None else {"sort": order}
        found = ask(lab, ref, PERSON, client, **query).json()
        assert found["ref"]["uri"] == f"{ref}?v={sha256(new)}"
        assert found["rows_in_file"] == 2 and found["columns"][0]["name"] == "m"


@pytest.mark.parametrize("query", [{}, {"sort": 0}])
def test_a_change_that_the_files_times_do_not_tell(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, query: dict[str, Any]
) -> None:
    # Some disks keep times to a second or two: the bytes themselves are looked at.
    monkeypatch.setattr(remembered, "identity", lambda status: (status.st_ino,))
    ref, file = lab.add("t.csv", b"n\n1\n2\n")
    client = client_of(lab)
    assert ask(lab, ref, client=client).status_code == 200
    new = b"n\n5\n4\n"
    file.write_bytes(new)
    found = ask(lab, ref, client=client, **query).json()
    assert found["ref"]["uri"] == f"{ref}?v={sha256(new)}"
    assert sorted(row["cells"][0] for row in found["rows"]) == ["4", "5"]


def test_no_order_is_made_of_other_bytes_than_the_rows_were_found_in(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    # The row of the page is as it was, and one that it is ordered against is not.
    monkeypatch.setattr(remembered, "identity", lambda status: (status.st_ino,))
    ref, file = lab.add("t.csv", b"n\n5\n3\n")
    client = client_of(lab)
    assert ask(lab, ref, client=client).status_code == 200
    new = b"n\n5\n9\n"
    file.write_bytes(new)
    # by the new numbers the first row is the one that has not changed
    found = ask(lab, ref, client=client, sort=0, limit=1).json()
    assert found["ref"]["uri"] == f"{ref}?v={sha256(new)}"
    assert found["rows"] == [{"row": 1, "cells": ["5"]}]


def rewriting(
    monkeypatch: pytest.MonkeyPatch,
    file: Path,
    contents: list[bytes],
    asked: list[int] | None = None,
) -> None:
    """The file is written anew while the service reads it, as often as there are
    ``contents``. ``asked`` takes the size of each read."""

    @contextmanager
    def opened(*args: Any, **kwargs: Any) -> Iterator[Any]:
        with open(*args, **kwargs) as stream:
            read = stream.read

            class Reading:
                seek = stream.seek

                def read(self, size: int = -1) -> bytes:
                    if asked is not None:
                        asked.append(size)
                    data: bytes = read(size)
                    if contents:
                        file.write_bytes(contents.pop(0))
                    return data

            yield Reading()

    for module in (tables_api, remembered):  # the rows, and the whole file
        monkeypatch.setattr(module, "open", opened, raising=False)


def test_a_file_that_changes_while_it_is_read(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, passes: list[str]
) -> None:
    ref, file = lab.add("t.csv", csv("n", "1"))
    new = csv("n", "2", "3")
    rewriting(monkeypatch, file, [new])
    found = answer(lab, ref)
    assert cells(found) == [["2"], ["3"]] and found.ref.uri.endswith(sha256(new))
    # what was read as it changed was never taken for a content
    assert passes == ["whole", "whole", "index"]


def test_a_file_that_changes_while_its_rows_are_read(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    ref, file = lab.add("t.csv", csv("n", "1", "2"))
    client = client_of(lab)
    assert ask(lab, ref, client=client).status_code == 200
    # the first row still stands where it did, and only the times tell
    new = csv("n", "1", "9")
    rewriting(monkeypatch, file, [new])
    found = ask(lab, ref, client=client, limit=1).json()
    assert found["ref"]["uri"] == f"{ref}?v={sha256(new)}"


def test_a_file_that_is_changed_all_the_time(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    ref, file = lab.add("t.csv", csv("n", "1"))
    rewriting(monkeypatch, file, [csv("n", "1" * n) for n in range(2, 12)])
    reply = ask(lab, ref)
    assert (reply.status_code, reply.json()) == (503, {"detail": CHANGING})


def test_a_file_that_grows_past_the_limit_while_it_is_read(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    ref, file = lab.add("t.csv", csv("n", "1"))
    monkeypatch.setattr(tablefiles, "MAX_BYTES", 100)
    rewriting(monkeypatch, file, [csv("n", "1" * 500)])
    reply = ask(lab, ref)
    assert reply.status_code == 422
    assert reply.json()["detail"].startswith("The file has 503 bytes, more than")


def test_two_who_ask_for_a_new_file_at_once_have_it_read_once(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    ref, _ = lab.add("t.csv", SCORES)
    go = threading.Event()
    begun: list[None] = []
    real = tablefiles.index

    def slow(*args: Any) -> Any:
        begun.append(None)
        assert go.wait(20)
        return real(*args)

    monkeypatch.setattr(tablefiles, "index", slow)
    replies: list[int] = []
    with client_of(lab) as client:

        def one() -> None:
            replies.append(ask(lab, ref, client=client).status_code)

        threads = [threading.Thread(target=one) for _ in range(2)]
        for thread in threads:
            thread.start()
        try:
            until(lambda: begun != [])
            time.sleep(0.3)  # for the other to begin, if it could
            assert len(begun) == 1
        finally:
            go.set()
            for thread in threads:
                thread.join(20)
    assert replies == [200, 200] and len(begun) == 1


def test_two_are_read_at_a_time_with_no_view_of_the_project_held(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    refs = [lab.add("t.csv", SCORES)[0] for _ in range(4)]
    go = threading.Event()
    begun: list[None] = []
    mine = threading.local()  # a request is one thread, from its view to its reading
    during: list[bool] = []
    index, view_of = tablefiles.index, reads_api.view_of

    @contextmanager
    def noted(*args: Any) -> Iterator[Any]:
        with view_of(*args) as view:
            mine.held = True
            yield view
            mine.held = False

    def slow(*args: Any) -> Any:
        during.append(mine.held)
        begun.append(None)
        assert go.wait(20)
        return index(*args)

    monkeypatch.setattr(tables_api, "view_of", noted)
    monkeypatch.setattr(tablefiles, "index", slow)
    replies: list[int] = []
    with client_of(lab) as client:

        def one(ref: str) -> None:
            replies.append(ask(lab, ref, client=client).status_code)

        threads = [threading.Thread(target=one, args=(ref,)) for ref in refs]
        for thread in threads:
            thread.start()
        try:
            until(lambda: len(begun) == 2)
            time.sleep(0.3)  # for a third to begin, if it could
            assert len(begun) == 2
        finally:
            go.set()
            for thread in threads:
                thread.join(20)
    assert replies == [200] * 4 and during == [False] * 4
