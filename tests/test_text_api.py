"""``GET /workspace/projects/{project}/text``: some lines of a text file. Every file here
is invented."""

import itertools
import os
import random
import subprocess
import sys
import threading
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from pathlib import Path
from types import SimpleNamespace
from typing import Any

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

from isd_studio import structures_api, text_api
from isd_studio.changes_api import Reader
from isd_studio.text_api import text_router
from isd_studio.workspace import reads, remembered, snapshots, textfiles
from isd_studio.workspace.content import Content
from isd_studio.workspace.projects import Projects
from isd_studio.workspace.registry import DATABASE
from isd_studio.workspace.tablefiles import folded
from isd_studio.workspace.words import say
from isd_workspace_protocol.state import Actor
from isd_workspace_protocol.text import TextFile

lab = test_structures_api.lab  # the fixture: a project with records

LOG = b"one\ntwo\n"
CHANGING = "The file changes while it is read. Try again once it is written."
CP1252 = (
    "The file is not UTF-8, so it is read as Windows-1252: check that accented "
    "letters and signs such as µ are right."
)
SEQUENCES = "Colour codes and other terminal sequences are left out."
OVERWRITTEN = "Where a line was written over (CR), only its last state is shown."
MICRO, MU = "\u00b5", "\u03bc"


@pytest.fixture
def no_copies(monkeypatch: pytest.MonkeyPatch) -> None:
    """No file is copied, so an earlier version is not there to be shown."""
    monkeypatch.setattr(snapshots, "FILE_CAP", 0)


def client_of(lab: Lab, actor: Actor = PERSON) -> TestClient:
    """One service: what it remembers of a file lasts as long as this."""
    app = FastAPI()
    app.include_router(text_router(lab.projects, lambda: Reader(actor)))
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
    path = f"/workspace/projects/{lab.number}/text"
    reply = (client or client_of(lab, actor)).get(path, params={"ref": ref, **query})
    assert str(lab.tmp.parent) not in reply.text, "a path of this computer"
    return reply


def answer(lab: Lab, ref: str, **query: Any) -> TextFile:
    reply = ask(lab, ref, **query)
    assert reply.status_code == 200, reply.text
    return TextFile.model_validate(reply.json())


def text(lab: Lab, data: bytes, name: str = "run.log", **query: Any) -> TextFile:
    ref, _ = lab.add(name, data)
    return answer(lab, ref, **query)


def refused(lab: Lab, data: bytes, name: str = "run.log") -> str:
    ref, _ = lab.add(name, data)
    reply = ask(lab, ref)
    assert reply.status_code == 422, reply.text
    return str(reply.json()["detail"])


def lines(found: TextFile) -> list[str]:
    return [line.text for line in found.lines]


def cut(found: TextFile) -> list[bool]:
    return [line.cut for line in found.lines]


def shown(data: bytes) -> tuple[list[str], bool]:
    """The lines that a piece of whole lines shows, and whether anything was left out."""
    found, sequences, written_over = textfiles.shown_lines(data, b"\n")
    return [line.decode() for line in found], sequences or written_over


# The answer ------------------------------------------------------------------------


def test_the_whole_answer(lab: Lab) -> None:
    ref, _ = lab.add("run.log", LOG)
    reply = ask(lab, ref)
    assert reply.status_code == 200, reply.text
    assert reply.headers["cache-control"] == "no-store"
    assert reply.json() == {
        "lineage": lab.project.store.lineage,
        "rev": lab.project.store.rev,
        "ref": {"uri": f"{ref}?v={sha256(LOG)}", "label": "run.log"},
        "state": "current",
        "notes": [],
        "lines_in_file": 2,
        "longest": 3,
        "size": 6,
        "read_as": "utf-8 lf",
        "from": 0,
        "lines": [{"text": "one"}, {"text": "two"}],
        "found": None,
        "found_before": None,
        "found_total": None,
        "found_along": None,
        "found_times": None,
        "times_before": None,
        "times_total": None,
    }


@pytest.mark.parametrize(
    "name", ["run.py", "report.md", "hp.fasta", "model.pdb", "table.csv", "notes", ".x"]
)
def test_the_name_says_nothing(lab: Lab, name: str) -> None:
    assert lines(text(lab, LOG, name)) == ["one", "two"]


def test_pins_and_a_file_that_changes(lab: Lab) -> None:
    ref, file = lab.add("run.log", LOG)
    revision = f"r{lab.project.store.rev}.{lab.project.store.lineage}"
    client = client_of(lab)

    def state(pin: str) -> str:
        return str(ask(lab, f"{ref}?v={pin}", client=client).json()["state"])

    assert [state(sha256(LOG)), state(revision)] == ["current", "current"]
    assert state("sha256:" + "0" * 64) == "gone"
    new = b"zero\n" + LOG  # not only added to
    file.write_bytes(new)
    found = ask(lab, ref, client=client).json()
    assert (found["notes"], found["lines_in_file"], found["state"]) == (
        [CHANGED],
        3,
        "current",
    )
    assert found["ref"]["uri"] == f"{ref}?v={sha256(new)}"
    assert [state(sha256(LOG)), state(sha256(new))] == ["stale", "current"]


# What counts as text, and its letters ------------------------------------------------


def test_utf_8_with_and_without_its_mark(lab: Lab) -> None:
    words = "naïve café, 5 µM, \u03b1-helix, 𝔸\nend\n"
    for data in (words.encode(), words.encode("utf-8-sig")):
        found = text(lab, data)
        assert lines(found) == ["naïve café, 5 µM, \u03b1-helix, 𝔸", "end"]
        assert (found.notes, found.longest) == ([], 28)  # in letters


def test_text_that_is_not_utf_8(lab: Lab) -> None:
    # what cp1252 has no letter for is shown as a mark of that
    found = text(lab, b"5 \xb5M caf\xe9 \x93x\x94 \x81\n")
    assert lines(found) == [f"5 {MICRO}M café “x” \ufffd"]
    assert (found.notes, found.longest) == ([CP1252], 15)


def test_a_mark_before_text_that_is_not_utf_8(lab: Lab) -> None:
    assert lines(text(lab, b"\xef\xbb\xbfcaf\xe9")) == ["café"]


@pytest.mark.parametrize(
    ("head", "tail", "first", "last"),
    [
        (b"", "µ".encode()[:1], "step 5 µM", "\ufffd"),
        ("\ufeff".encode(), "µ".encode()[:1], "step 5 µM", "\ufffd"),
        (b"", "─".encode()[:2], "step 5 µM", "\ufffd"),
        (b"", "𝔸".encode()[:3], "step 5 µM", "\ufffd"),
        ("µ".encode()[1:], b"", "\ufffdstep 5 µM", "done"),
        ("─".encode()[1:], b"", "\ufffd\ufffdstep 5 µM", "done"),
        ("𝔸".encode()[1:], b"", "\ufffd\ufffd\ufffdstep 5 µM", "done"),
        ("─".encode()[2:], "─".encode()[:1], "\ufffdstep 5 µM", "\ufffd"),
    ],
)
def test_a_log_cut_inside_a_letter(
    lab: Lab, head: bytes, tail: bytes, first: str, last: str
) -> None:
    found = text(lab, head + "step 5 µM\ndone\n".encode() + tail, find="5 µm")
    assert (lines(found)[0], lines(found)[-1]) == (first, last)
    assert (found.found, found.notes) == ([0], [])


def test_a_letter_far_from_the_cut_end_says_that_a_log_is_utf_8(lab: Lab) -> None:
    # more than _PART of ASCII behind the only letter that is not
    data = "5 µM\n".encode() + b"step\n" * 20_000 + "µ".encode()[:1]
    found = text(lab, data, limit=1)
    assert (lines(found), found.notes) == (["5 µM"], [])


@pytest.mark.parametrize(
    "data",
    [
        b"caf\xe9",  # no whole letter says that it is UTF-8
        b"\xb5 caf\xe9\n",
        b"\xb5\xb5\xb5\xb5 step 5 \xc2\xb5M\n",  # more than is left of a letter
        "5 µM\n".encode() + b"\xe9 and on\n",  # not at the end
        "5 µM\n".encode() + b"\xe9\n",
    ],
)
def test_half_a_letter_elsewhere_is_not_utf_8(lab: Lab, data: bytes) -> None:
    assert text(lab, data).notes == [CP1252]


@pytest.mark.parametrize("coding", ["utf-16-le", "utf-16-be"])
def test_utf_16(lab: Lab, coding: str) -> None:
    mark = "\ufeff".encode(coding)
    assert refused(lab, mark + "one\n".encode(coding)) == (
        "The file is UTF-16 text, which is not read. Save it as UTF-8 and open it again."
    )


@pytest.mark.parametrize(
    "data",
    [
        b"\x00",
        b"one\ntwo\x00\n",
        "one\n".encode("utf-16-le"),
        b"\x89PNG\r\n\x1a\n\x00\x00",
        b"a line\n" * 20_000 + b"\x00\n",  # far from the beginning
    ],
    ids=["alone", "middle", "utf-16", "png", "late"],
)
def test_a_file_with_a_zero_byte_is_no_text(lab: Lab, data: bytes) -> None:
    assert refused(lab, data) == "This file is not text."


# Lines -----------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("data", "expected"),
    [
        (b"", []),
        (b"\xef\xbb\xbf", []),
        (b"\n", [""]),
        (b"a", ["a"]),
        (b"a\n", ["a"]),
        (b"a\n\n", ["a", ""]),
        (b"a\nb", ["a", "b"]),
        (b"a\r\nb\r\n", ["a", "b"]),
        (b"a\r\nb\nc", ["a", "b", "c"]),
        (b"\r\n\r\n", ["", ""]),
        # a CR alone ends a line only where the file has no LF
        (b"a\rb\rc\r", ["a", "b", "c"]),
        (b"a\rb\r\rc", ["a", "b", "", "c"]),
        (b"a\rb\n", ["b"]),
        (b"a\x0bb\x0cc\xc2\x85d\xe2\x80\xa8e\n", ["a\x0bb\x0cc\x85d\u2028e"]),
        (b"\ta  \n", ["\ta  "]),
    ],
)
def test_line_ends(lab: Lab, data: bytes, expected: list[str]) -> None:
    found = text(lab, data)
    assert (lines(found), found.lines_in_file) == (expected, len(expected))


# What a terminal overwrites, and its sequences -------------------------------------


@pytest.mark.parametrize(
    ("line", "expected", "noted"),
    [
        (b"0%\r50%\r100%", "100%", True),
        (b"\r 10%\r 20%", " 20%", True),
        (b"0%\r100%\r", "100%", True),
        (b"100%\r\x1b[K", "100%", True),
        (b"100%\r\t \rdone  ", "done  ", True),
        (b"a\r\r\rb", "b", True),
        # nothing that showed was overwritten
        (b"\r\r100%", "100%", False),
        (b"100%\r", "100%", False),
        (b"100%\r \r\r", "100%", False),
        (b"100%\r      \r", "100%", False),
        (b" \r \r", " ", False),
        (b"\r", "", False),
        # a tab is a blank too
        (b"100%\r\t\t", "100%", False),
        (b"\t\r100%", "100%", False),
    ],
)
def test_what_a_progress_bar_overwrites(
    line: bytes, expected: str, noted: bool
) -> None:
    assert shown(line + b"\n") == ([expected], noted)
    assert shown(b"x\n" + line) == (["x", expected], noted)


@pytest.mark.parametrize(
    ("line", "expected"),
    [
        (b"\x1b[32mok\x1b[0m done", "ok done"),
        (b"\x1b[1;38;2;255;128;0mwarm\x1b[m", "warm"),
        (b"\x1b[38:5:208mwarm", "warm"),
        (b"\x1b[?25l\x1b[2K\x1b[1Gspin\x1b[?25h", "spin"),
        (b"\x1b[4 qbar", "bar"),
        (b"\x1b[200~pasted\x1b[201~ \x1b[5@in\x1b[1`", "pasted in"),
        (b"\x1b(B\x1b[mplain", "plain"),
        (b"\x1b7\x1b8\x1b=\x1b>\x1bMkeys", "keys"),
        (b"\x1b]0;a title\x07seen", "seen"),
        (b"\x1b]8;;https://example.org/a\x1b\\link\x1b]8;;\x1b\\ here", "link here"),
        # cut short: the end of a line ends them
        (b"a \x1b[31;", "a "),
        (b"a \x1b[", "a "),
        (b"a \x1b", "a "),
        (b"a\x1b\x1b[0mb", "ab"),
        (b"a\x1b]0;no end", "a0;no end"),
        # not sequences
        (b"[31m] 5 [0m", "[31m] 5 [0m"),
        (b"a\x07b\x08c", "a\x07b\x08c"),
    ],
)
def test_terminal_sequences_are_left_out(line: bytes, expected: str) -> None:
    assert shown(line + b"\nnext\n") == ([expected, "next"], line != expected.encode())


@pytest.mark.parametrize(
    ("line", "expected"),
    [
        (b"fetching\x1b[1Gdone", "done"),
        (b"fetching\x1b[0Gdone", "done"),
        (b"fetching\x1b[Gdone", "done"),
        (b"fetching\x1b[2K\x1b[1G", "fetching"),  # nothing was written after
        (b"fetching\x1b\x1b[1Gdone", "done"),
    ],
)
def test_going_to_the_beginning_of_the_line_is_a_cr(line: bytes, expected: str) -> None:
    found = textfiles.shown_lines(line + b"\n", b"\n")
    assert found == ([expected.encode()], True, line.endswith(b"done"))


@pytest.mark.parametrize(
    ("line", "expected", "left_out"),
    [
        # other places in the line
        (b"12\x1b[2G34\x1b[10G5\x1b[11G", "12345", True),
        (b"ab\x1b[1;1Gc\x1b[01Gd", "abcd", True),
        (b"a\x08b\x08", "a\x08b\x08", False),
    ],
)
def test_what_does_not_go_to_the_beginning_of_the_line(
    line: bytes, expected: str, left_out: bool
) -> None:
    assert shown(line + b"\n") == ([expected], left_out)


def test_in_a_file_without_lf_no_sequence_ends_a_line(lab: Lab) -> None:
    assert lines(text(lab, b"a\x1b[1Gb\rc\x1b[G\r")) == ["ab", "c"]


def test_no_sequence_goes_over_the_end_of_a_line() -> None:
    data = b"a\x1b]0;title\nb\x07\n\x1b[1\n2m\n"
    assert shown(data) == (["a0;title", "b\x07", "", "2m"], True)


def test_a_last_line_of_a_sequence_alone_is_a_line(lab: Lab) -> None:
    found = text(lab, b"a\n\x1b[0m")
    assert (lines(found), found.lines_in_file) == (["a", ""], 2)


def test_a_file_without_lf_keeps_its_states_apart(lab: Lab) -> None:
    found = text(lab, b"\x1b[31ma\x1b[0m\rb\r")
    assert (lines(found), found.notes) == (["a", "b"], [SEQUENCES])


def test_the_note_is_of_the_file_and_said_once(lab: Lab) -> None:
    data = b"plain\n" * 30_000 + b"\x1b[31mred\x1b[0m\nb\rc\n"
    ref, _ = lab.add("run.log", data)
    client = client_of(lab)
    for start in (0, 30_000):
        found = ask(lab, ref, client=client, start=start, limit=1).json()
        assert found["notes"] == [SEQUENCES, OVERWRITTEN]
    assert text(lab, b"plain\r\n").notes == []


@pytest.mark.parametrize(
    ("data", "notes"),
    [
        # lines that end in CR, and one LF somewhere: one line, written over
        (b"one\rtwo\rthree\n", [OVERWRITTEN]),
        (b"\x1b[1mbold\x1b[0m\n", [SEQUENCES]),
        (b"a\r\x1b[1mb\n", [SEQUENCES, OVERWRITTEN]),
        (b"a\rb\r", []),  # a file without LF: nothing is written over
        (b"a\r\r\n\t\rb\n", []),
        # a later line of the same piece has a CR and nothing under it
        (b"a\rb\n\rc\n", [OVERWRITTEN]),
    ],
)
def test_each_note_is_there_where_it_is_so(
    lab: Lab, data: bytes, notes: list[str]
) -> None:
    assert text(lab, data).notes == notes


def test_the_order_of_the_notes(lab: Lab) -> None:
    ref, file = lab.add("run.log", LOG)
    file.write_bytes(b"\xe9\x1b[0m a\rb\n")
    assert answer(lab, ref).notes == [CHANGED, CP1252, SEQUENCES, OVERWRITTEN]


def test_the_lines_of_a_crlf_file_are_not_taken_one_by_one(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(textfiles, "_last_state", None)  # a call would fail
    found = text(lab, b"a\r\nb\r\n")
    assert (lines(found), found.notes) == (["a", "b"], [])


def test_a_sequence_that_the_end_of_a_part_cuts(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    data = (
        b"ab\x1b[1;32mcd\x1b]8;;http://x\x1b\\ef\x1b(Bg\x1b[0m\x1b[K\x1b]0;t\x07h"
        b"\x1b\x1b[1mij\x1b[2"
    )
    for size in range(1, len(data) + 2):
        monkeypatch.setattr(textfiles, "_PART", size)
        assert textfiles._plain(data, True) == b"abcdefghij", size


def test_a_run_of_escapes_that_the_end_of_a_part_cuts(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    data = b"a" + b"\x1b" * 10_000 + b"[31mb"
    # where the search for a sequence over the end stops: in the run, and behind it
    reach = len(data) - textfiles._LONGEST_SEQUENCE
    for size in [1, 100, *range(reach - 12, reach + 2)]:
        monkeypatch.setattr(textfiles, "_PART", size)
        assert textfiles._plain(data, True) == b"ab", size


def test_a_run_of_escapes_goes_at_once() -> None:
    # one step for each would take seconds over the largest file
    assert len(textfiles._SEQUENCE.findall(b"\x1b" * 10_000)) == 2


def test_a_long_line_is_cleared_of_sequences_in_parts(lab: Lab) -> None:
    # every part ends inside a sequence
    for before in range(8):
        data = b"." * before + b"\x1b[38;5;1mx" * 200_000 + b"\n"
        found = text(lab, data, whole=1)
        assert lines(found) == ["." * before + "x" * 200_000], before


def test_the_longest_sequence_is_as_long_as_said() -> None:
    longest = b"\x1b]" + b"a" * 4096 + b"\x1b\\"
    assert len(longest) == textfiles._LONGEST_SEQUENCE
    assert textfiles._SEQUENCE.fullmatch(longest)
    assert not textfiles._SEQUENCE.fullmatch(b"\x1b]" + b"a" * 4097 + b"\x1b\\")
    for start in (b"\x1b[", b"\x1b]", b"\x1b"):
        for filling in (b"1", b" ", b"a"):
            found = textfiles._SEQUENCE.match(start + filling * 9000 + b"m")
            assert found and found.end() <= len(longest), (start, filling)


def test_a_long_line_is_taken_in_parts(monkeypatch: pytest.MonkeyPatch) -> None:
    # one pass over millions of sequences would hold Python's lock for seconds
    real = textfiles._SEQUENCE
    passed: list[int] = []

    def sub(new: bytes, data: bytes) -> bytes:
        passed.append(len(data))
        return real.sub(new, data)

    noted = SimpleNamespace(sub=sub, finditer=real.finditer)
    monkeypatch.setattr(textfiles, "_SEQUENCE", noted)
    data = b"x\x1b[0m" * 700_000
    assert textfiles._plain(data, True) == b"x" * 700_000
    assert len(passed) > 2
    assert max(passed) <= textfiles._PART + textfiles._LONGEST_SEQUENCE


class Long(bytes):
    """A line that no call may go through in one step: over a hundred million CRs or
    blanks, that holds Python's lock for long."""

    def replace(self, *args: Any) -> bytes:
        raise AssertionError("all of the line at once")

    def rstrip(self, *args: Any) -> bytes:
        raise AssertionError("all of the line at once")


def test_a_long_line_of_crs_is_not_gone_through_for_crlf() -> None:
    found = textfiles.shown_lines(Long(b"\r" * 100_000 + b"x\r\n"), b"\n")
    assert found == ([b"x"], False, False)


@pytest.mark.parametrize(
    ("line", "state"),
    [
        (b"a" + b"\r " * 200_000, (b"a", False)),
        (b" \r" * 200_000 + b"z" + b" " * 200_000, (b"z" + b" " * 200_000, False)),
        (b"y" + b"\r" * 400_000 + b"z", (b"z", True)),
    ],
    ids=["blanks behind", "blanks before", "returns"],
)
def test_the_states_of_a_long_line_are_looked_at_in_parts(
    monkeypatch: pytest.MonkeyPatch, line: bytes, state: tuple[bytes, bool]
) -> None:
    real = textfiles._VISIBLE
    spans: list[int] = []

    def search(data: bytes, at: int, stop: int) -> object:
        spans.append(stop - at)
        return real.search(data, at, stop)

    monkeypatch.setattr(textfiles, "_VISIBLE", SimpleNamespace(search=search))
    assert textfiles._last_state(Long(line)) == state
    assert max(spans, default=0) <= textfiles._PART


def test_the_last_state_is_the_same_in_parts_of_any_size(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pick = random.Random(2)
    for _ in range(3000):
        line = bytes(pick.choice(b"\r \tab") for _ in range(pick.randint(0, 12)))
        states = line.split(b"\r")
        full = [at for at, state in enumerate(states) if state.strip(b" \t")]
        expected = (states[full[-1] if full else 0], len(full) > 1)
        size = pick.choice((1, 2, 3, 7, 100))
        monkeypatch.setattr(textfiles, "_PART", size)
        assert textfiles._last_state(line) == expected, (line, size)


@pytest.mark.parametrize(
    "data",
    [
        b"\x1b[" + b"1" * 4_000_000,
        b"\x1b]" + b"a" * 4_000_000,
        b"\x1b[" * 2_000_000,
        b"\x1b]" * 2_000_000,
        b"\x1b " * 2_000_000,
        b"\x1b" * 4_000_000,
        b"\r" * 4_000_000 + b"x",
        b"x" + b"\r\x1b[K" * 1_000_000,
        b"a\r" * 2_000_000,
    ],
    ids=[
        "params",
        "title",
        "csi",
        "osc",
        "short",
        "escapes",
        "returns",
        "cleared",
        "states",
    ],
)
def test_a_line_made_to_hold_the_service_up(data: bytes) -> None:
    began = time.monotonic()
    textfiles.index(data + b"\n")
    assert time.monotonic() - began < 5  # a pattern that goes back would take hours


# Pieces ----------------------------------------------------------------------------


def expected_of(data: bytes) -> list[str]:
    """What a file of lines with LF, some with CRLF, shows, worked out the slow way."""
    found = data.decode().replace("\r\n", "\n").split("\n")
    return found[:-1] if data.endswith(b"\n") else found


def invented() -> bytes:
    pick = random.Random(1)
    words = ["", "a", "bb", "µ" * 7, "x" * 30, "y" * 90, "z ", "Word"]
    return "".join(
        pick.choice(words) + pick.choice(["\n", "\r\n"]) for _ in range(300)
    ).encode()


@pytest.mark.parametrize("piece", [1, 2, 3, 5, 16, 31, 64, 91, 200, 100_000])
def test_pieces_of_any_size_show_the_same_lines(
    monkeypatch: pytest.MonkeyPatch, piece: int
) -> None:
    monkeypatch.setattr(textfiles, "_PIECE", piece)
    data = invented()[:-1]  # the last line has no end
    expected = expected_of(data)
    index = textfiles.index(data)
    assert (index.lines, index.longest) == (len(expected), 90)

    def read(at: int, size: int) -> bytes:
        return data[at : at + size]

    for first in range(0, len(expected) + 2, 7):
        for limit in (1, 13, 1000):
            found = textfiles.page(index, read, first, limit, False)
            assert [line["text"] for line in found] == expected[first : first + limit]
    for word in ("a", "x", MU, "word", "z ", "nowhere"):
        having = [n for n, line in enumerate(expected) if word in folded(line)]
        search = textfiles.search(index, read, word)
        assert search.every is not None
        assert (search.every.lines.tolist(), search.total) == (having, len(having)), (
            word
        )
        assert search.times[-1] == sum(places(line, word) for line in expected), word
    # a piece is whole lines, and no more than its size unless it is one line
    assert list(index.firsts) == sorted(set(index.firsts))
    for at in range(len(index.checks)):
        held = data[index.starts[at] : index.starts[at + 1]]
        assert len(held) <= piece or held.count(b"\n") <= 1


def test_the_lines_of_a_large_file(lab: Lab) -> None:
    data = "".join(f"line {n}\n" for n in range(60_000)).encode()
    ref, _ = lab.add("run.log", data)
    client = client_of(lab)
    for start in (0, 9_000, 37_000, 59_998):
        found = ask(lab, ref, client=client, start=start, limit=3).json()
        assert [line["text"] for line in found["lines"]] == [
            f"line {n}" for n in range(start, min(start + 3, 60_000))
        ]
    found = ask(lab, ref, client=client, find="line 59999").json()
    assert (found["found"], found["found_total"], found["lines_in_file"]) == (
        [59_999],
        1,
        60_000,
    )


# Pages and their bounds ------------------------------------------------------------


def test_pages(lab: Lab) -> None:
    ref, _ = lab.add("run.log", "".join(f"{n}\n" for n in range(20_000)).encode())
    client = client_of(lab)

    def page(**query: Any) -> tuple[int, int, str]:
        found = ask(lab, ref, client=client, **query).json()
        texts = [line["text"] for line in found["lines"]]
        return found["from"], len(texts), ",".join(texts[:1] + texts[1:][-1:])

    assert page() == (0, 500, "0,499")
    assert page(limit=10_000) == (0, 10_000, "0,9999")
    assert page(start=19_999) == (19_999, 1, "19999")
    assert page(start=20_000) == (20_000, 0, "")
    assert page(start=10**15) == (10**15, 0, "")
    for query in ({"limit": 0}, {"limit": 10_001}, {"start": -1}):
        reply = ask(lab, ref, PERSON, client, **query)
        assert reply.status_code == 422, query


def test_a_line_that_is_too_long_is_cut(lab: Lab) -> None:
    data = "\n".join(
        ["a" * 2000, "b" * 2001, MU * 2000, "𝔸" * 2001, "\x1b[0m" * 900 + "c" * 2000]
    ).encode()
    found = text(lab, data)
    assert lines(found) == ["a" * 2000, "b" * 2000, MU * 2000, "𝔸" * 2000, "c" * 2000]
    assert cut(found) == [False, True, False, True, False]
    assert found.longest == 2000
    reply = ask(lab, lab.add("run.log", b"x\n")[0]).json()
    assert reply["lines"] == [{"text": "x"}]  # no "cut" where nothing is cut

    whole = text(lab, data, whole=1)
    assert lines(whole) == ["a" * 2000, "b" * 2001, MU * 2000, "𝔸" * 2001, "c" * 2000]
    assert cut(whole) == [False] * 5


def test_a_line_of_cp1252_that_is_too_long(lab: Lab) -> None:
    found = text(lab, b"\xe9" * 2001 + b"\n" + b"\xe9" * 2000)
    assert lines(found) == ["é" * 2000] * 2 and cut(found) == [True, False]


@pytest.mark.parametrize(
    ("data", "longest"),
    [
        (b"ab\nabcd\nabc", 4),
        (b"ab\n" + b"x" * 70_000 + b"\nabc", 2000),
        # more bytes than a line of an answer has letters, and fewer letters
        (b"ab\n" + ("\u00e9" * 1500).encode(), 1500),
        (("\u20ac" * 700).encode(), 700),
        (b"abc\n" + (MU * 5).encode(), 5),  # ten bytes
        ((MU * 5).encode() + b"\n" + b"a" * 7, 7),  # fewer bytes, more letters
        (b"abc\n" + (MU * 5).encode() + b"\n" + b"a" * 70_000 + b"\n", 2000),
        (b"\xe9" * 5 + b"\n" + b"a" * 4, 5),
        (b"\x1b[31mab\x1b[0m\n" + b"1000000%\r9%", 2),
        (b"\ta", 2),
        (b"", 0),
        (b"\n\n", 0),
    ],
)
def test_the_longest_line(lab: Lab, data: bytes, longest: int) -> None:
    assert text(lab, data).longest == longest


def test_the_longest_line_of_any_piece(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(textfiles, "_PIECE", 8)
    data = "abcdefg\n" + MU * 9 + "\nx\n"
    assert textfiles.index(data.encode()).longest == 9


def test_a_page_of_much_text(lab: Lab, monkeypatch: pytest.MonkeyPatch) -> None:
    ref, _ = lab.add("run.log", f"ab\n{MU}{MU}\nef\nghijklmnop\nq\n".encode())
    monkeypatch.setattr(textfiles, "MOST_TEXT", 8)  # bytes: 2, 4 and 2
    assert lines(answer(lab, ref)) == ["ab", MU + MU, "ef"]
    monkeypatch.setattr(textfiles, "MOST_TEXT", 7)
    assert lines(answer(lab, ref)) == ["ab", MU + MU]
    # never none, however long the first line is
    monkeypatch.setattr(textfiles, "MOST_TEXT", 1)
    found = ask(lab, ref, start=3).json()
    assert found["lines"] == [{"text": "ghijklmnop"}]


def test_whole_cuts_nothing_but_a_line_of_more_than_an_answer(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(textfiles, "MOST_TEXT", 5000)
    data = b"a" * 5000 + b"\n" + b"b" * 5001 + b"\n" + ("a" + MU * 2500).encode()
    ref, _ = lab.add("run.log", data)
    for start, expected, longer in (
        (0, "a" * 5000, False),
        (1, "b" * 5000, True),
        (2, "a" + MU * 2499, True),  # not half a letter
    ):
        found = answer(lab, ref, start=start, limit=1, whole=1)
        assert (lines(found), cut(found)) == ([expected], [longer]), start


def test_the_text_of_a_line_of_cp1252_counts_as_it_is_sent(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(textfiles, "MOST_TEXT", 9)  # each é is two bytes in an answer
    found = text(lab, b"\xe9" * 6, whole=1)
    assert (lines(found), cut(found)) == (["é" * 4], [True])


# Find ------------------------------------------------------------------------------


def test_find(lab: Lab) -> None:
    data = (
        "Error at the start\n"
        "no\n"
        "an ERROR, an error and an erRor\n"
        f"5 {MICRO}M and 7 {MU}M\n"
        "ACGTACGU\n"
        "the end: error"
    ).encode()
    ref, _ = lab.add("run.log", data)
    client = client_of(lab)

    def find(word: str) -> tuple[list[int] | None, int | None]:
        found = ask(lab, ref, client=client, find=word).json()
        assert len(found["lines"]) == 6  # nothing is left out
        return found["found"], found["found_total"]

    assert find("error") == ([0, 2, 5], 3)
    assert find("ERROR") == ([0, 2, 5], 3)
    assert find(f"{MICRO}m") == find(f"{MU}m") == ([3], 1)
    assert find("acgt") == ([4], 1)
    assert find("acgu") == ([4], 1)
    assert find("ACGUACGU") == ([], 0)  # this is text: T is not U
    assert find("the end: error") == ([5], 1)
    assert find("e\nn") == ([], 0)
    assert find("x" * 200) == ([], 0)
    assert find("") == (None, None)
    assert ask(lab, ref, client=client, find="x" * 201).status_code == 422


def test_find_is_in_what_is_shown(lab: Lab) -> None:
    data = b"er\x1b[0mror\nerror\rfine\n\x1b]0;error\x07ok\n" + b"." * 3000 + b"error\n"
    found = text(lab, data, find="error")
    assert (found.found, found.found_total) == ([0, 3], 2)
    assert cut(found) == [False, False, False, True]  # found beyond the cut


def test_find_in_a_file_of_cp1252(lab: Lab) -> None:
    found = text(lab, b"CAF\xc9\n\xb5M\n", find="café")
    assert found.found == [0]
    assert text(lab, b"CAF\xc9\n\xb5M\n", find=f"{MU}m").found == [1]


def test_no_more_than_ten_thousand_lines_are_named(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    data = b"x\ny\n" * 30_000
    found = text(lab, data, find="x")
    assert found.found is not None
    assert (len(found.found), found.found[-1], found.found_total) == (
        10_000,
        19_998,
        30_000,
    )
    monkeypatch.setattr(textfiles, "MOST_FOUND", 3)
    monkeypatch.setattr(textfiles, "_PIECE", 5)
    found = text(lab, data[:40], find="x")
    assert (found.found, found.found_total) == ([0, 2, 4], 10)


def test_find_in_a_line_longer_than_a_part(monkeypatch: pytest.MonkeyPatch) -> None:
    line = f"ab{MU}cde𝔸fghij"
    for part in range(1, len(line.encode()) + 2):
        monkeypatch.setattr(textfiles, "_PART", part)
        for at in range(len(line)):
            for size in (1, 2, 5, len(line) - at):
                word = line[at : at + size]
                assert textfiles._has(line.encode(), "utf-8", word), (part, word)
        assert not textfiles._has(line.encode(), "utf-8", "abc"), part
    assert textfiles._has(b"CAF\xc9", "cp1252", "fé")


def test_a_file_of_one_long_line(lab: Lab) -> None:
    data = b"start " + "é".encode() * 1_500_000 + b" End"
    found = text(lab, data, find="end")
    assert (found.found, found.lines_in_file, cut(found)) == ([0], 1, [True])
    assert found.ref.uri.endswith(sha256(data))
    assert text(lab, data, find="é end").found == [0]


def test_one_line_that_is_the_whole_file_is_counted_in_parts(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Counted at once it would hold up every other request."""
    counted: list[int] = []
    in_parts = textfiles._times

    def watched(line: Any, encoding: str, word: str) -> int:
        counted.append(len(line))
        return in_parts(line, encoding, word)

    monkeypatch.setattr(textfiles, "_times", watched)
    found = text(lab, b"GGA" * 20, find="gga")
    assert (found.found_total, found.times_total, counted) == (1, 20, [60])


def test_a_word_with_the_end_of_a_line_in_it_is_nowhere(lab: Lab) -> None:
    found = text(lab, b"a\nb\na\nb\n", find="a\nb")
    assert (found.found, found.found_total, found.times_total) == ([], 0, 0)


def test_find_in_an_empty_file(lab: Lab) -> None:
    found = text(lab, b"", find="x", only=True)
    assert (found.found, found.found_total, found.lines, found.size) == ([], 0, [], 0)


# The lines with a word around a place, and they alone --------------------------------


def every_other(count: int) -> bytes:
    """``count`` lines, of which those with an even number have an ``x``."""
    return b"".join(b"x %d\n" % n if n % 2 == 0 else b"o\n" for n in range(count))


@pytest.mark.parametrize(
    ("near", "expected", "before"),
    [
        (0, [0, 2, 4, 6], 0),
        (3, [0, 2, 4, 6], 0),  # two stand before it: all of one side
        (4, [0, 2, 4, 6], 0),  # the line itself counts with those from it on
        (5, [2, 4, 6, 8], 1),
        (20, [16, 18, 20, 22], 8),
        (21, [18, 20, 22, 24], 9),
        (37, [32, 34, 36, 38], 16),  # one stands behind it: more before
        (39, [32, 34, 36, 38], 16),
        (10**30, [32, 34, 36, 38], 16),  # behind the end of the file
    ],
)
@pytest.mark.parametrize("piece", [1, 9, 30, 1 << 16])
def test_the_lines_that_are_named_stand_around_near(
    lab: Lab,
    monkeypatch: pytest.MonkeyPatch,
    piece: int,
    near: int,
    expected: list[int],
    before: int,
) -> None:
    monkeypatch.setattr(textfiles, "MOST_FOUND", 4)
    monkeypatch.setattr(textfiles, "_PIECE", piece)
    found = text(lab, every_other(40), find="x", near=near)
    assert (found.found, found.found_before, found.found_total) == (
        expected,
        before,
        20,
    )
    # the page is as it is without ``find``
    assert lines(found) == every_other(40).decode().splitlines()


def test_where_the_named_lines_stand_is_said_by_pieces(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(textfiles, "MOST_FOUND", 2)
    monkeypatch.setattr(textfiles, "_PIECE", 10)  # five lines of two bytes each
    data = b"".join(b"x\n" if n in (1, 7, 8, 22, 39) else b"o\n" for n in range(40))
    ref, _ = lab.add("run.log", data)
    client = client_of(lab)
    found = ask(lab, ref, client=client, find="x").json()
    # the first two pieces touch, and are one
    assert found["found_along"] == [[0, 10], [20, 25], [35, 40]]
    assert (found["found"], found["found_before"], found["found_total"]) == (
        [1, 7],
        0,
        5,
    )
    # where all of them are named, there is nothing to say
    monkeypatch.setattr(textfiles, "MOST_FOUND", 5)
    ref, _ = lab.add("run.log", data)
    found = ask(lab, ref, client=client, find="x").json()
    assert (found["found"], found["found_before"], found["found_along"]) == (
        [1, 7, 8, 22, 39],
        0,
        None,
    )


def test_ten_thousand_lines_are_named_of_more(lab: Lab) -> None:
    ref, _ = lab.add("run.log", b"x\ny\n" * 30_000)
    client = client_of(lab)
    found = ask(lab, ref, client=client, find="x", near=40_001, limit=1).json()
    assert (found["found_before"], found["found_total"]) == (15_001, 30_000)
    assert found["found"] == list(range(30_002, 50_002, 2))
    assert found["found_along"] == [[0, 60_000]]


@pytest.mark.parametrize("most", [3, 10_000], ids=["counted", "kept"])
def test_only_the_lines_with_the_word(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, most: int
) -> None:
    monkeypatch.setattr(textfiles, "MOST_FOUND", most)
    monkeypatch.setattr(textfiles, "_PIECE", 12)
    ref, _ = lab.add("run.log", every_other(40))
    client = client_of(lab)

    def only(**query: Any) -> list[tuple[int | None, str]]:
        found = answer(lab, ref, client=client, find="x", only=True, **query)
        assert (found.found_total, found.lines_in_file) == (20, 40)
        assert found.from_ == query.get("from", 0)
        return [(line.at, line.text) for line in found.lines]

    all_of_them = [(n, f"x {n}") for n in range(0, 40, 2)]
    assert only() == all_of_them
    for first in (0, 1, 7, 19, 20, 100):
        for limit in (1, 3, 100):
            found = only(limit=limit, **{"from": first})
            assert found == all_of_them[first : first + limit], (first, limit)
    # where the lines are named from does not say which are shown
    assert only(limit=2, near=30) == all_of_them[:2]
    # without a word there is nothing to keep to
    page = answer(lab, ref, client=client, only=True, limit=3)
    assert lines(page) == ["x 0", "o", "x 2"]
    assert all("at" not in line.model_fields_set for line in page.lines)
    page = answer(lab, ref, client=client, find="x", limit=3)
    assert all("at" not in line.model_fields_set for line in page.lines)


def test_the_lines_with_a_word_are_a_page_like_any_other(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    long = b"x" + b"." * 2500
    ref, _ = lab.add("run.log", b"no\n" + long + b"\nno\n" + long + b"\nx\n")
    client = client_of(lab)

    def only(**query: Any) -> TextFile:
        return answer(lab, ref, client=client, find="x", only=True, **query)

    assert [(line.at, len(line.text), line.cut) for line in only().lines] == [
        (1, 2000, True),
        (3, 2000, True),
        (4, 1, False),
    ]
    assert [len(line.text) for line in only(whole=True).lines] == [2501, 2501, 1]
    monkeypatch.setattr(textfiles, "MOST_TEXT", 3000)
    # as many as an answer holds, and never none
    assert [line.at for line in only(whole=True).lines] == [1]
    assert [line.at for line in only(whole=True, **{"from": 1}).lines] == [3, 4]
    assert [line.at for line in only(limit=2).lines] == [1]


def test_no_piece_without_the_word_is_read_for_it(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(textfiles, "MOST_FOUND", 2)
    monkeypatch.setattr(textfiles, "_PIECE", 100)  # fifty lines of two bytes each
    data = b"".join(b"x\n" if n in (10, 510, 710, 910) else b"o\n" for n in range(1000))
    ref, _ = lab.add("run.log", data)
    client = client_of(lab)
    read: list[int] = []
    real = remembered.taken

    def taken(stream: Any, at: int, size: int) -> Any:
        read.append(at // 100)
        return real(stream, at, size)

    monkeypatch.setattr(remembered, "taken", taken)
    assert ask(lab, ref, client=client, find="x", limit=1).status_code == 200
    # the search, which has the first that can be named, and the page
    assert read == [*range(20), 0]
    read.clear()
    query: dict[str, Any] = {
        "find": "x",
        "only": True,
        "near": 701,
        "from": 3,
        "limit": 1,
    }
    found = ask(lab, ref, client=client, **query).json()
    assert [line["at"] for line in found["lines"]] == [910]
    assert found["found"] == [510, 710]
    # the piece of ``near``, those of the two lines that are named, that of the page
    assert read == [14, 10, 14, 18]
    read.clear()
    # what was named is remembered
    ask(lab, ref, client=client, **query)
    assert read == [14, 18]
    read.clear()
    # and the first that can be named are, since the search
    ask(lab, ref, client=client, **(query | {"near": 0}))
    assert read == [18]


def test_what_the_last_few_answers_named_is_remembered(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(textfiles, "MOST_FOUND", 2)
    monkeypatch.setattr(textfiles, "_PIECE", 2)  # a line each
    monkeypatch.setattr(remembered, "KEPT", 2)
    ref, _ = lab.add("run.log", b"x\n" * 10)
    client = client_of(lab)
    read: list[int] = []
    real = remembered.taken

    def taken(stream: Any, at: int, size: int) -> Any:
        read.append(at // 2)
        return real(stream, at, size)

    monkeypatch.setattr(remembered, "taken", taken)

    def named(near: int) -> list[int]:
        """The lines that are read to name those around ``near``, without the page."""
        read.clear()
        found = ask(lab, ref, client=client, find="x", near=near, limit=1).json()
        assert found["found"] == [near - 1, near]
        assert read[-1] == 0  # the page
        return read[:-1]

    assert ask(lab, ref, client=client, find="x", limit=1).status_code == 200
    assert named(3) == [2, 3]
    assert named(5) == [4, 5]
    assert named(3) == []  # kept, and now the last that was asked
    assert named(7) == [6, 7]  # in the place of what was asked longest ago
    assert named(7) == named(3) == []
    assert named(5) == [4, 5]


@pytest.mark.parametrize(
    ("data", "size"),
    [
        (b"", 0),
        (b"\n\n", 0),
        (b"one\ntwo\n", 6),
        (b"one\r\ntwo\r\n", 6),
        (b"one\rtwo\r", 6),
        (b"0%\r50%\r100%\ndone\n", 8),  # what is left of a line that was written over
        (b"\x1b[31mred\x1b[0m\n\x1b]0;title\x07x\n", 4),
        ("\ufeff5 \u00b5M \U0001d538\n".encode(), 10),
        (b"5 \xb5M caf\xe9\n", 11),  # Windows-1252: two bytes each in an answer
        (b"\x80 \x81 \x8c\n", 10),  # a euro sign, a byte that is no letter, OE
        # half a letter at each end of a cut log shows as U+FFFD, three bytes
        ("\u2500".encode()[1:] + "5 \u00b5M\n".encode() + "\u2500".encode()[:2], 14),
        ("\u00b5".encode() * 100_000, 200_000),
        (b"\xe9" * 100_000, 200_000),
    ],
    ids=[
        "empty",
        "empty lines",
        "lines",
        "crlf",
        "cr",
        "written over",
        "sequences",
        "utf-8",
        "cp1252",
        "cp1252 odd",
        "halves",
        "long",
        "long cp1252",
    ],
)
def test_the_size_of_the_text(lab: Lab, data: bytes, size: int) -> None:
    found = text(lab, data, whole=True, limit=10_000)
    assert found.size == size
    assert sum(len(line.text.encode()) for line in found.lines) == size


def told(found: dict[str, Any]) -> tuple[Any, ...]:
    keys = ("found", "found_times", "times_before", "times_total")
    return tuple(found[key] for key in keys)


def test_places_are_counted_and_not_only_lines(lab: Lab) -> None:
    motif = b"GGAAUAAC" * 26
    ref, _ = lab.add("transcript.fa", b">one\n" + motif + b"\n")
    client = client_of(lab)
    found = ask(lab, ref, client=client, find="aauaa").json()
    assert (found["found_total"], *told(found)) == (1, [1], [26], 0, 26)
    # from the left, none over the one before
    found = ask(lab, ref, client=client, find="gg").json()
    assert told(found) == ([1], [26], 0, 26)
    assert told(ask(lab, ref, client=client, find="no such").json()) == ([], None, 0, 0)


def test_a_word_once_in_each_line_has_no_list_of_times(lab: Lab) -> None:
    ref, _ = lab.add("run.log", b"x one\nno\ntwo x\n")
    found = ask(lab, ref, find="x").json()
    assert told(found) == ([0, 2], None, 0, 2)


@pytest.mark.parametrize(
    ("data", "word", "times"),
    [
        (b"aaaaa\n", "aa", 2),
        (b"x" + b" " * 3000 + b"x x\n", "x", 3),  # more than the answer shows of it
        (b"x x x\r x\n", "x", 1),  # as the terminal would be left
        (b"x\x1b[31m x\x1b[0m\n", "x x", 1),
        (b"X x\n", "x", 2),
        ("\u0130 x x\n".encode(), "x", 1),  # no place can be marked in it
    ],
)
def test_places_are_of_the_text_as_it_is_shown(
    lab: Lab, data: bytes, word: str, times: int
) -> None:
    ref, _ = lab.add("run.log", data)
    found = ask(lab, ref, find=word).json()
    assert told(found) == ([0], [times] if times > 1 else None, 0, times)


@pytest.mark.parametrize(
    ("near", "lines", "times", "before"),
    [
        (0, [0, 1, 2, 3], [1, 2, 3, 1], 0),
        (6, [4, 5, 6, 7], [2, 3, 1, 2], 7),
        (9, [6, 7, 8, 9], [1, 2, 3, 1], 12),
    ],
)
def test_the_places_before_the_lines_that_are_named(
    lab: Lab,
    monkeypatch: pytest.MonkeyPatch,
    near: int,
    lines: list[int],
    times: list[int],
    before: int,
) -> None:
    monkeypatch.setattr(textfiles, "MOST_FOUND", 4)
    monkeypatch.setattr(textfiles, "_PIECE", 16)
    ref, _ = lab.add("run.log", b"".join(b"x" * (n % 3 + 1) + b"\n" for n in range(10)))
    found = ask(lab, ref, find="x", near=near).json()
    assert told(found) == (lines, times, before, 19)


@pytest.mark.usefixtures("no_copies")
@pytest.mark.parametrize(
    ("first", "asked", "piece"),
    [
        # the lines that have it alone
        ({}, {"only": True, "from": 10}, 10),
        # how many stand before the line that was named, where the answer is kept
        ({"near": 19}, {"near": 21}, 10),
        # the lines around it, where it is not
        ({}, {"near": 21}, 11),
    ],
    ids=["only", "before a line", "around a line"],
)
def test_a_piece_that_changed_is_not_searched(
    lab: Lab,
    monkeypatch: pytest.MonkeyPatch,
    first: dict[str, Any],
    asked: dict[str, Any],
    piece: int,
) -> None:
    monkeypatch.setattr(textfiles, "MOST_FOUND", 4)
    monkeypatch.setattr(textfiles, "_PIECE", 9)
    old = every_other(40)  # each piece of it is a line with an x and one without
    ref, file = lab.add("run.log", old)
    client = client_of(lab)
    pinned = ask(lab, ref, client=client).json()["ref"]["uri"]
    ask(lab, pinned, client=client, find="x", limit=1, **first)
    # grown, and changed far from its two ends, which alone a page looks at
    was = b"x %d\no\n" % (2 * piece)
    file.write_bytes(old.replace(was, b"o\nx %d\n" % (2 * piece)) + b"o\n")
    found = ask(lab, pinned, client=client, find="x", limit=1, **asked).json()
    assert (found["state"], found["lines_in_file"]) == ("gone", 41)


def test_an_older_version_is_searched_around_a_line_too(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(textfiles, "MOST_FOUND", 4)
    monkeypatch.setattr(textfiles, "_PIECE", 9)
    ref, file = lab.add("run.log", every_other(40))
    client = client_of(lab)
    pinned = ask(lab, ref, client=client).json()["ref"]["uri"]
    added_to(file, every_other(20))
    # a word that was not asked of this version before
    found = ask(
        lab, pinned, client=client, find="x", near=21, only=True, limit=2
    ).json()
    assert (found["state"], found["more"]) == ("stale", True)
    assert (found["found"], found["found_before"], found["found_total"]) == (
        [18, 20, 22, 24],
        9,
        20,
    )
    assert [line["at"] for line in found["lines"]] == [0, 2]
    assert found["size"] == sum(map(len, every_other(40).splitlines()))
    # and the file as it is now
    found = ask(lab, ref, client=client, find="x", near=59).json()
    assert (found["found"], found["found_total"]) == ([52, 54, 56, 58], 30)


WORDS = ["x", "ab", "\u00b5", "\u00e9", "step 1", "no such", "aa", "abab", "y y"]


def places(line: str, word: str) -> int:
    """How often ``line`` has ``word``, as the window marks it (``hitsIn``), one place
    after the other; 1 for a line that it can mark nothing in."""
    text, times, at = folded(line), 0, 0
    if "\u0130" in line:
        return int(word in text)
    while (at := text.find(word, at)) >= 0:
        times, at = times + 1, at + len(word)
    return times


def test_places_in_a_long_line_taken_in_parts(monkeypatch: pytest.MonkeyPatch) -> None:
    # Places that lie over the end of a part, and words that can overlap themselves.
    pick = random.Random(5)
    for trial in range(3000):
        part = pick.choice([1, 2, 3, 5, 8, 100])
        monkeypatch.setattr(textfiles, "_PART", part)
        line = "".join(
            pick.choice(
                ["a", "A", "a", "b", "u", "\u00e9", "\u0130", " "][: trial % 8 + 1]
            )
            for _ in range(pick.randint(0, 60))
        )
        word = folded(pick.choice(["a", "aa", "aaa", "ab", "aba", "abab", "aauaa"]))
        counted = textfiles._times(line.encode(), "utf-8", word)
        assert counted == places(line, word), (line, word, part)


def test_a_search_is_as_if_every_line_were_looked_at(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Against all the lines of a file as a page shows them: which have the word is
    # worked out the slow way, and what is kept and read again of it has to agree.
    pick = random.Random(3)
    parts = [*WORDS[:5], "X", "AB", "no", " ", "y" * 40, "\r", "\x1b[1m", "\x1b[G"]
    parts += ["a", "a", "y ", "\u0130"]
    for trial in range(900):
        most = pick.choice([1, 2, 5, 10_000])
        monkeypatch.setattr(textfiles, "MOST_FOUND", most)
        monkeypatch.setattr(textfiles, "_PIECE", pick.choice([1, 4, 16, 64, 1 << 16]))
        monkeypatch.setattr(textfiles, "_PART", pick.choice([1, 3, 16, 1 << 16]))
        ends = [] if trial % 5 == 0 else ["\n", "\n", "\n", "\r\n"]  # or one line
        written = "".join(
            pick.choice([*parts, *ends]) for _ in range(pick.randint(0, 80))
        )
        data = written.encode(pick.choice(["utf-8", "cp1252"]), "replace")
        index = textfiles.index(data)

        def read(at: int, size: int, data: bytes = data) -> bytes:
            return data[at : at + size]

        shown = textfiles.page(index, read, 0, 10_000, True)
        every = [str(line["text"]) for line in shown]
        assert len(every) == index.lines
        assert index.size == sum(len(line.encode()) for line in every), (trial, data)
        word = folded(pick.choice(WORDS))
        having = [n for n, line in enumerate(every) if word in folded(line)]
        of = (trial, data, word, most)
        times = [places(line, word) for line in every]
        search = textfiles.search(index, read, word)
        assert search.total == len(having), of
        assert search.times[-1] == sum(times), of
        # where they are, by pieces
        stretches = textfiles.along(index, search)
        if len(having) <= most:
            assert stretches is None, of
        else:
            assert stretches is not None, of
            covered = {
                n
                for start, end in itertools.pairwise(index.firsts)
                if any(start <= at < end for at in having)
                for n in range(start, end)
            }
            assert {n for a, b in stretches for n in range(a, b)} == covered, of
            # those that touch are one
            assert all(a[1] < b[0] for a, b in itertools.pairwise(stretches)), of
        for near in (0, pick.randint(0, index.lines + 1), index.lines):
            behind = sum(n < near for n in having)
            first = max(min(behind - most // 2, len(having) - most), 0)
            named, before = textfiles.around(index, read, search, word, near)
            told = having[first : first + most]
            assert (named.lines.tolist(), before) == (told, first), (*of, near)
            each = [times[n] for n in told]
            assert (None if named.times is None else named.times.tolist()) == (
                each if any(one > 1 for one in each) else None
            ), (*of, near)
            assert named.earlier == sum(times[n] for n in having[:first]), (*of, near)
        first, limit = pick.randint(0, len(having) + 1), pick.choice([1, 2, 7, 100])
        found = textfiles.page_found(index, read, search, word, first, limit, True)
        assert [(line["at"], line["text"]) for line in found] == [
            (n, every[n]) for n in having[first : first + limit]
        ], (*of, first, limit)


# What is remembered, and a file that changes ---------------------------------------


@pytest.fixture
def passes(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """Each pass over a whole file: to index it and to search it."""
    made: list[str] = []

    def noted(owner: Any, name: str) -> None:
        real = getattr(owner, name)

        def call(*args: Any) -> Any:
            made.append(name)
            return real(*args)

        monkeypatch.setattr(owner, name, call)

    noted(remembered, "as_opened")
    noted(textfiles, "index")
    noted(textfiles, "search")
    return made


def test_a_file_is_read_whole_once(lab: Lab, passes: list[str]) -> None:
    ref, _ = lab.add("run.log", b"a\n" * 1000)
    client = client_of(lab)

    def page(**query: Any) -> list[str]:
        passes.clear()
        assert ask(lab, ref, client=client, **query).status_code == 200
        return list(passes)

    assert page() == ["as_opened", "index"]
    assert page(start=600) == []
    assert page(find="a") == ["search"]
    assert page(find="A", start=600) == []
    assert page(find="b") == ["search"]
    # only the last few searches
    for find in "123":
        page(find=find)
    assert page(find="b") == []
    assert page(find="a") == ["search"]


def test_a_page_reads_its_own_lines_alone(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    ref, _ = lab.add("run.log", b"0123456789\n" * 100_000)
    client = client_of(lab)
    assert ask(lab, ref, client=client).status_code == 200
    asked: list[int] = []
    rewriting(monkeypatch, lab.tmp / "unused", [], asked)
    assert ask(lab, ref, client=client, start=50_000).status_code == 200
    assert len(asked) == 1 and asked[0] <= 1 << 16


def test_only_the_last_few_files(lab: Lab, passes: list[str]) -> None:
    refs = [lab.add("run.log", LOG)[0] for _ in range(remembered.FILES + 1)]
    client = client_of(lab)

    def page(ref: str) -> int:
        passes.clear()
        assert ask(lab, ref, client=client).status_code == 200
        return passes.count("index")

    assert [page(ref) for ref in refs[:-1]] == [1] * remembered.FILES
    assert [page(ref) for ref in refs[:-1]] == [0] * remembered.FILES
    assert page(refs[-1]) == 1 and page(refs[0]) == 1


def test_a_refused_file_is_not_remembered(lab: Lab, passes: list[str]) -> None:
    refs = [lab.add("run.log", LOG)[0] for _ in range(remembered.FILES)]
    refused, _ = lab.add("run.log", b"\0")
    client = client_of(lab)
    for ref in refs[:-1]:
        assert ask(lab, ref, client=client).status_code == 200
    assert ask(lab, refused, client=client).status_code == 422
    assert ask(lab, refs[-1], client=client).status_code == 200
    passes.clear()
    assert ask(lab, refs[0], client=client).status_code == 200
    assert passes == []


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

    for module in (text_api, remembered):  # the pieces, and the whole file
        monkeypatch.setattr(module, "open", opened, raising=False)


def test_a_file_that_changes_while_it_is_read(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, passes: list[str]
) -> None:
    ref, file = lab.add("run.log", b"1\n")
    new = b"2\n3\n"
    rewriting(monkeypatch, file, [new])
    found = answer(lab, ref)
    assert lines(found) == ["2", "3"] and found.ref.uri.endswith(sha256(new))
    # what was read as it changed was never taken for a content
    assert passes == ["as_opened", "as_opened", "index"]


@pytest.mark.parametrize("query", [{}, {"find": "9"}])
def test_a_file_that_changes_between_two_reads_or_during_one(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, query: dict[str, Any]
) -> None:
    ref, file = lab.add("run.log", b"1\n2\n")
    client = client_of(lab)
    assert ask(lab, ref, client=client).status_code == 200
    new = b"1\n9\n"  # the first line still stands where it did
    rewriting(monkeypatch, file, [new])
    found = ask(lab, ref, client=client, limit=1, **query).json()
    assert found["ref"]["uri"] == f"{ref}?v={sha256(new)}"
    assert found["found"] == ([1] if query else None)


@pytest.mark.parametrize("query", [{}, {"find": "4"}])
def test_a_change_that_the_files_times_do_not_tell(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, query: dict[str, Any]
) -> None:
    # Some disks keep times to a second or two: the bytes themselves are looked at.
    monkeypatch.setattr(remembered, "identity", lambda status: (status.st_ino,))
    ref, file = lab.add("run.log", b"1\n2\n")
    client = client_of(lab)
    assert ask(lab, ref, client=client).status_code == 200
    new = b"5\n4\n"
    file.write_bytes(new)
    found = ask(lab, ref, client=client, **query).json()
    assert found["ref"]["uri"] == f"{ref}?v={sha256(new)}"
    assert [line["text"] for line in found["lines"]] == ["5", "4"]


def test_a_file_that_is_changed_all_the_time(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    ref, file = lab.add("run.log", b"1\n")
    rewriting(monkeypatch, file, [bytes([48 + n]) * n for n in range(2, 10)])
    reply = ask(lab, ref)
    assert (reply.status_code, reply.json()) == (503, {"detail": CHANGING})


def test_a_file_that_grows_past_the_limit_while_it_is_read(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    ref, file = lab.add("run.log", b"1\n")
    monkeypatch.setattr(textfiles, "MAX_BYTES", 100)
    rewriting(monkeypatch, file, [b"1" * 500])
    reply = ask(lab, ref)
    assert reply.status_code == 422
    assert reply.json()["detail"].startswith("The file has 500 bytes, more than")


def test_two_who_ask_for_a_new_file_at_once_have_it_read_once(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    ref, _ = lab.add("run.log", LOG)
    go = threading.Event()
    begun: list[None] = []
    real = textfiles.index

    def slow(*args: Any) -> Any:
        begun.append(None)
        assert go.wait(20)
        return real(*args)

    monkeypatch.setattr(textfiles, "index", slow)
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


# A file that is being written ---------------------------------------------------------


def added_to(file: Path, data: bytes) -> None:
    with open(file, "ab") as stream:
        stream.write(data)


def test_a_file_that_is_added_to_all_the_time_is_answered_as_it_was(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, passes: list[str]
) -> None:
    old = b"1\n2\n"
    ref, file = lab.add("run.log", old)
    # written to after every read of the service
    rewriting(monkeypatch, file, [old + b"3\n" * n for n in range(1, 12)])
    reply = ask(lab, ref)
    assert reply.status_code == 200, reply.text
    found = reply.json()
    assert [line["text"] for line in found["lines"]] == ["1", "2"]
    assert (found["lines_in_file"], found["more"]) == (2, True)
    assert found["ref"]["uri"] == f"{ref}?v={sha256(old)}"
    assert passes == ["as_opened", "index"]


def test_a_file_that_is_added_to_while_its_lines_are_read(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, passes: list[str]
) -> None:
    ref, file = lab.add("run.log", b"1\n2\n")
    client = client_of(lab)
    assert "more" not in ask(lab, ref, client=client).json()
    passes.clear()
    rewriting(monkeypatch, file, [b"1\n2\n3\n"])
    found = ask(lab, ref, client=client).json()
    assert [line["text"] for line in found["lines"]] == ["1", "2"]
    assert (found["more"], passes) == (True, [])


@pytest.mark.parametrize(
    "new",
    [b"1\n9\n3\n", b"9\n2\n", b"1\n"],
    ids=["changed-and-longer", "changed", "shorter"],
)
def test_a_file_that_is_not_only_added_to_while_it_is_read(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, passes: list[str], new: bytes
) -> None:
    ref, file = lab.add("run.log", b"1\n2\n")
    rewriting(monkeypatch, file, [new])
    found = ask(lab, ref).json()
    assert found["ref"]["uri"] == f"{ref}?v={sha256(new)}"
    assert "more" not in found
    assert passes == ["as_opened", "as_opened", "index"]


@pytest.mark.parametrize("step", [3, 1 << 20])
def test_all_that_was_read_is_compared(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, step: int
) -> None:
    # the page reads the first line alone, which stays as it was
    monkeypatch.setattr(textfiles, "_PIECE", 5)
    monkeypatch.setattr(remembered, "_STEP", step)
    ref, file = lab.add("run.log", b"aaaa\nbbbb\n")
    new = b"aaaa\nbbXb\nc\n"
    rewriting(monkeypatch, file, [new])
    found = ask(lab, ref, limit=1).json()
    assert (found["ref"]["uri"], found["lines_in_file"]) == (
        f"{ref}?v={sha256(new)}",
        3,
    )


def around_the_first_read(
    monkeypatch: pytest.MonkeyPatch,
    before: Callable[[], object],
    after: Callable[[], object],
) -> None:
    """The file is written to just before the service reads it whole, and just after."""
    left = [True]

    @contextmanager
    def opened(*args: Any, **kwargs: Any) -> Iterator[Any]:
        with open(*args, **kwargs) as stream:

            def read(size: int = -1) -> bytes:
                first = bool(left) and left.pop()
                if first:
                    before()
                data: bytes = stream.read(size)
                if first:
                    after()
                return data

            yield SimpleNamespace(seek=stream.seek, read=read)

    monkeypatch.setattr(remembered, "open", opened, raising=False)


def test_a_file_that_was_emptied_and_written_anew_is_not_only_added_to(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    ref, file = lab.add("run.log", b"1\n2\n")
    new = b"9\n8\n7\n"
    # nothing was read, which is how the new file begins
    around_the_first_read(
        monkeypatch, lambda: os.truncate(file, 0), lambda: file.write_bytes(new)
    )
    assert answer(lab, ref).ref.uri.endswith(sha256(new))


def test_the_second_read_is_of_the_file_and_not_of_what_the_first_held(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(textfiles, "_PIECE", 5)
    ref, file = lab.add("run.log", b"aaaa\nbbbb\n")
    new = b"aaaa\nbbXb\nc\n"
    # longer before the read, which may take more of it than it was asked for
    around_the_first_read(
        monkeypatch,
        lambda: added_to(file, b"c\n"),
        lambda: file.write_bytes(new),
    )
    found = ask(lab, ref, limit=1).json()
    assert (found["ref"]["uri"], found["lines_in_file"]) == (
        f"{ref}?v={sha256(new)}",
        3,
    )


@pytest.mark.parametrize("query", [{}, {"find": "2"}], ids=["page", "search"])
def test_a_person_reads_on_in_the_version_that_was_opened(
    lab: Lab, passes: list[str], query: dict[str, Any]
) -> None:
    old = b"1\n2\n"
    ref, file = lab.add("run.log", old)
    client = client_of(lab)
    pinned = ask(lab, ref, client=client).json()["ref"]["uri"]
    added_to(file, b"22\n")
    passes.clear()
    found = ask(lab, pinned, client=client, start=1, **query).json()
    assert [line["text"] for line in found["lines"]] == ["2"]
    assert (found["lines_in_file"], found["more"]) == (2, True)
    assert (found["ref"]["uri"], found["state"]) == (pinned, "stale")
    assert found["notes"] == []  # it is what was added to the project
    assert found["found"] == ([1] if query else None)
    assert passes == (["search"] if query else [])
    # and it is read on, by asking for no version
    found = ask(lab, ref, client=client).json()
    assert found["ref"]["uri"] == f"{ref}?v={sha256(old + b'22' + chr(10).encode())}"
    assert found["lines_in_file"] == 3 and "more" not in found
    assert found["state"] == "current"
    # the version before is still there for the one who reads it
    found = ask(lab, pinned, client=client).json()
    assert (found["lines_in_file"], found["state"]) == (2, "stale")


def test_the_versions_of_a_growing_file_are_each_its_own(lab: Lab) -> None:
    ref, file = lab.add("run.log", b"1\n")
    client = client_of(lab)
    pins = []
    for line in (b"2\n", b"3\n", b"4\n"):
        pins.append(ask(lab, ref, client=client).json()["ref"]["uri"])
        added_to(file, line)
    for count, pinned in enumerate(pins, 1):
        found = ask(lab, pinned, client=client).json()
        assert (found["lines_in_file"], found["ref"]["uri"]) == (count, pinned)
        assert (found["state"], found["more"]) == ("stale", True)


@pytest.mark.parametrize(
    ("first", "added", "read_as", "shown"),
    [
        # a progress bar before the first line ends, and after it
        (b"\r10%\r20%", b"\r99%\ndone\n", ("utf-8 cr", "utf-8 lf"), ["99%", "done"]),
        # one byte, and every letter before it is another one
        (
            "5 \N{MICRO SIGN}M\n".encode(),
            b"caf\xe9\n",
            ("utf-8 lf", "cp1252 lf"),
            ["5 \xc2\xb5M", "caf\xe9"],
        ),
        (b"1\n", b"2\r\n", ("utf-8 lf", "utf-8 lf"), ["1", "2"]),
        # nothing was parted yet
        (b"", b"1\n", ("utf-8 lf", "utf-8 lf"), ["1"]),
        (b"Start", b"ing\n2\n", ("utf-8 lf", "utf-8 lf"), ["Starting", "2"]),
        (b"10%\r", b"20%\r", ("utf-8 lf", "utf-8 cr"), ["10%", "20%"]),
        # cut inside a letter, of which there was one before
        (
            "\N{MICRO SIGN}\n1 ".encode() + b"\xc2",
            b"\xb5M\n",
            ("utf-8 lf", "utf-8 lf"),
            ["\N{MICRO SIGN}", "1 \N{MICRO SIGN}M"],
        ),
    ],
    ids=[
        "the first end of a line",
        "another encoding",
        "as before",
        "empty",
        "one line without an end",
        "the first two that a CR has parted",
        "cut inside a letter",
    ],
)
def test_it_says_where_a_longer_version_is_read_in_another_way(
    lab: Lab, first: bytes, added: bytes, read_as: tuple[str, str], shown: list[str]
) -> None:
    ref, file = lab.add("run.log", first)
    client = client_of(lab)
    found = ask(lab, ref, client=client).json()
    assert found["read_as"] == read_as[0]
    searched = ask(lab, ref, client=client, find="1").json()
    assert searched["read_as"] == read_as[0]
    added_to(file, added)
    # the older version is answered as it was
    again = ask(lab, found["ref"]["uri"], client=client).json()
    assert (again["read_as"], again["lines"]) == (read_as[0], found["lines"])
    new = ask(lab, ref, client=client)
    assert new.json()["read_as"] == read_as[1]
    assert [line["text"] for line in new.json()["lines"]] == shown


def test_a_log_that_was_empty_is_read_on(lab: Lab) -> None:
    ref, file = lab.add("run.log", b"")
    client = client_of(lab)
    pinned = ask(lab, ref, client=client).json()["ref"]["uri"]
    added_to(file, b"1\n")
    found = ask(lab, pinned, client=client, limit=1).json()
    assert (found["ref"]["uri"], found["lines_in_file"]) == (pinned, 0)
    assert (found["lines"], found["state"], found["more"]) == ([], "stale", True)
    assert ask(lab, ref, client=client).json()["lines"] == [{"text": "1"}]


@pytest.mark.parametrize(
    ("pin", "state"),
    [(sha256(b"1\n"), "stale"), ("", "current"), ("sha256:" + "0" * 64, "gone")],
    ids=["the version that is read", "no version", "another version"],
)
def test_the_state_of_a_file_that_grew_while_it_was_read(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, pin: str, state: str
) -> None:
    ref, file = lab.add("run.log", b"1\n")
    around_the_first_read(monkeypatch, lambda: added_to(file, b"2\n"), lambda: None)
    found = ask(lab, f"{ref}?v={pin}" if pin else ref).json()
    assert (found["lines_in_file"], found["state"], found["more"]) == (1, state, True)


@pytest.mark.usefixtures("no_copies")
@pytest.mark.parametrize(
    "query", [{"limit": 1}, {"find": "error", "limit": 1}], ids=["page", "search"]
)
def test_a_run_that_is_started_again_over_its_log_has_another_version(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, query: dict[str, Any]
) -> None:
    monkeypatch.setattr(textfiles, "_PIECE", 16)
    head = b"lr 0.1\nbatch 32\n" * 3
    ref, file = lab.add("run.log", head + b"error: no space\n")
    client = client_of(lab)
    pinned = ask(lab, ref, client=client, **query).json()["ref"]["uri"]
    # the same first lines, written over what was there, and then longer
    new = head + b"step 1 fine\nstep 2 fine\n"
    file.write_bytes(new)
    # the first page would stand as it was, if only its own pieces were looked at
    found = ask(lab, pinned, client=client, **query).json()
    assert (found["ref"]["uri"], found["state"]) == (
        f"{ref}?v={sha256(new)}",
        "gone",
    )
    assert found["found_total"] == (0 if "find" in query else None)
    assert "more" not in found


@pytest.mark.usefixtures("no_copies")
@pytest.mark.parametrize("query", [{}, {"find": "9"}], ids=["page", "search"])
def test_a_version_of_a_file_that_was_changed_is_not_read_on(
    lab: Lab, query: dict[str, Any]
) -> None:
    ref, file = lab.add("run.log", b"1\n2\n")
    client = client_of(lab)
    pinned = ask(lab, ref, client=client).json()["ref"]["uri"]
    new = b"1\n9\n3\n"  # longer, and not only by what was added
    file.write_bytes(new)
    found = ask(lab, pinned, client=client, **query).json()
    assert found["ref"]["uri"] == f"{ref}?v={sha256(new)}"
    assert (found["lines_in_file"], found["state"]) == (3, "gone")
    assert "more" not in found


@pytest.mark.usefixtures("no_copies")
@pytest.mark.parametrize("new", [b"8\n9\n", b"8\n"], ids=["as long", "shorter"])
def test_a_version_of_a_file_that_is_no_longer_has_gone(lab: Lab, new: bytes) -> None:
    ref, file = lab.add("run.log", b"1\n2\n")
    client = client_of(lab)
    pinned = ask(lab, ref, client=client).json()["ref"]["uri"]
    file.write_bytes(new)
    # a page that would stand as it was, if only the pieces were looked at
    found = ask(lab, pinned, client=client, start=5).json()
    assert (found["lines_in_file"], found["state"]) == (new.count(b"\n"), "gone")


def test_the_version_of_another_file_is_not_taken_for_this_ones(lab: Lab) -> None:
    ref, _ = lab.add("run.log", b"1\n")
    other, _ = lab.add("run.log", b"1\n3\n")  # which begins the same
    client = client_of(lab)
    assert ask(lab, ref, client=client).status_code == 200
    found = ask(lab, f"{other}?v={sha256(b'1' + chr(10).encode())}", client=client)
    assert [line["text"] for line in found.json()["lines"]] == ["1", "3"]
    assert found.json()["state"] == "gone"


def test_no_more_than_two_files_are_read_at_once(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    refs = [lab.add("run.log", LOG)[0] for _ in range(3)]
    go = threading.Event()
    begun: list[None] = []
    real = textfiles.index

    def slow(*args: Any) -> Any:
        begun.append(None)
        assert go.wait(20)
        return real(*args)

    monkeypatch.setattr(textfiles, "index", slow)
    replies: list[int] = []
    with client_of(lab) as client:

        def one(ref: str) -> None:
            replies.append(ask(lab, ref, client=client).status_code)

        threads = [threading.Thread(target=one, args=(ref,)) for ref in refs]
        for thread in threads:
            thread.start()
        try:
            until(lambda: len(begun) == 2)
            time.sleep(0.3)  # for the third to begin, if it could
            assert len(begun) == 2
        finally:
            go.set()
            for thread in threads:
                thread.join(20)
    assert replies == [200, 200, 200]


# What following a file costs -----------------------------------------------------

BAR = b"\rEpoch 3:  45%|#####     | 45012/100000"


@pytest.mark.parametrize(
    ("begun", "added"),
    [
        (b"step 5 loss 0.1\n" * 20_000, b"step 5 loss 0.1\n" * 50),
        # one line that grows, as a progress bar writes it, with sequences or not
        (b"start\n" + BAR * 8_000, BAR * 50),
        (b"start\n" + (BAR + b"\x1b[K") * 8_000, (BAR + b"\x1b[K") * 50),
    ],
    ids=["lines", "bar", "bar-with-sequences"],
)
def test_the_blocks_asked_for_while_a_log_grows_are_of_one_size(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, begun: bytes, added: bytes
) -> None:
    # macOS keeps a block that was freed for a request that fits in it. A log asked for
    # a little more at every read, and each read left its size in the process. What is
    # measured of that is the allocator's own, and another on Linux (the test below is
    # for macOS): held to here is the rule that prevents it, wherever this runs.
    monkeypatch.setattr(remembered, "_STEP", 1 << 14)
    blocks: list[int] = []

    def block(size: int) -> bytearray:
        blocks.append(size)
        return bytearray(size)

    monkeypatch.setattr(remembered, "bytearray", block, raising=False)
    reads: list[int] = []
    rewriting(monkeypatch, lab.tmp / "unused", [], reads)
    ref, file = lab.add("run.log", begun)
    client = client_of(lab)
    for _ in range(4):
        added_to(file, added)
        assert ask(lab, ref, client=client, find="epoch").status_code == 200
    # nothing of the size of the file is asked of it in one call
    assert max(reads) <= 1 << 16
    assert set(blocks) == {1 << 19}


def test_a_line_that_is_still_being_written_is_not_copied() -> None:
    piece = bytearray(b"." * 100_000)
    (line,), *_ = textfiles.shown_lines(piece, b"\n")
    assert line is piece


FOLLOWED = """
import os, resource, sys
from isd_studio.workspace import remembered, textfiles

path, how = sys.argv[1], sys.argv[2]
state = b"\\r 45%|" + b"#" * 90 + b"\\x1b[K"
whole, more = {
    "lines": (b"step 5 loss 0.1\\n" * 800_000, b"step 5 loss 0.1\\n" * 5_000),
    "bar": (b"start\\n" + b"\\r 45%|#####" * 1_200_000, b"\\r 45%|#####" * 8_000),
    "bar-with-sequences": (b"start\\n" + state * 130_000, state * 800),
}["lines" if how == "table" else how]
with open(path, "wb") as file:
    file.write(whole)
peaks = []
for _ in range(20):
    with open(path, "ab") as file:
        file.write(more)
    with open(path, "rb", buffering=0) as held:
        status = os.fstat(held.fileno())
        if how == "table":
            remembered.whole(held.fileno(), status)
        else:
            index = textfiles.index(remembered.as_opened(held.fileno(), status))
            with open(held.fileno(), "rb", closefd=False) as stream:
                read = lambda at, size: remembered.taken(stream, at, size)
                textfiles.page(index, read, index.lines - 1, 1, False)
    peaks.append(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss)
os.unlink(path)
print(peaks[-1] - peaks[3])
"""


@pytest.mark.skipif(sys.platform != "darwin", reason="what macOS's allocator keeps")
@pytest.mark.parametrize("how", ["lines", "bar", "bar-with-sequences", "table"])
def test_reading_a_file_again_and_again_as_it_grows_keeps_no_memory(
    tmp_path: Path, how: str
) -> None:
    # In a process of its own, whose peak is then of this alone. The file has some
    # 13 MB, and so has what is shown of it. Kept at each read, sixteen reads would be
    # far over the bound.
    source = str(Path(textfiles.__file__).parents[2])
    done = subprocess.run(
        [sys.executable, "-c", FOLLOWED, str(tmp_path / "run.log"), how],
        env={**os.environ, "PYTHONPATH": source},
        capture_output=True,
        text=True,
        timeout=120,
        check=True,
    )
    assert int(done.stdout) < 64 * 1024 * 1024


# Limits, and who may read what -----------------------------------------------------


def test_the_limit_of_bytes(lab: Lab) -> None:
    ref, file = lab.add("run.log", LOG)
    os.truncate(file, textfiles.MAX_BYTES + 1)
    reply = ask(lab, ref)
    file.unlink()  # pytest keeps what a test leaves
    assert (reply.status_code, reply.json()) == (
        422,
        {
            "detail": "The file has 134,217,729 bytes, more than the 134,217,728 "
            "(128 MiB) that are read as text. Ask your agent for a smaller one: "
            "only its end, say, or the file in parts."
        },
    )


def test_a_file_that_cannot_be_read(lab: Lab, monkeypatch: pytest.MonkeyPatch) -> None:
    ref, _ = lab.add("run.log", LOG)

    def fails(*args: Any) -> bytes:
        raise PermissionError(13, "Permission denied")

    monkeypatch.setattr(remembered, "as_opened", fails)
    reply = ask(lab, ref)
    assert (reply.status_code, reply.json()) == (404, MISSING)


def test_what_is_not_there_or_not_the_right_thing(lab: Lab) -> None:
    ref, file = lab.add("run.log", LOG)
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
        "detail": "This is not a file, so there is no text to show. Open a file "
        "instead."
    }
    assert ask(lab, f"isd://{lab.uuid}/artifact/99").json() == {
        "detail": say("target_not_there")
    }
    file.unlink()
    assert ask(lab, ref).json() == MISSING


def test_a_file_outside_the_folder_is_read_for_the_person_and_local_only(
    lab: Lab,
) -> None:
    ref, _ = lab.add("run.log", LOG, outside=True)
    for actor in (PERSON, LOCAL):
        assert ask(lab, ref, actor).status_code == 200
    reply = ask(lab, ref, AGENT)
    assert (reply.status_code, reply.json()) == (404, MISSING)


def test_what_is_remembered_is_not_given_to_another_reader(lab: Lab) -> None:
    ref, _ = lab.add("run.log", LOG, outside=True)
    actors = [PERSON, AGENT]
    app = FastAPI()
    app.include_router(text_router(lab.projects, lambda: Reader(actors.pop(0))))
    client = TestClient(app)
    assert ask(lab, ref, client=client).status_code == 200
    assert ask(lab, ref, client=client).json() == MISSING


@pytest.mark.parametrize("when", ["before", "after the check"])
def test_a_link_out_of_the_project_is_not_followed(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, when: str
) -> None:
    ref, file = lab.add("run.log", LOG)
    target = lab.tmp / "secret.txt"
    target.write_bytes(b"secret\n")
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
    ref, file = lab.add("run.log", LOG)
    os.link(file, lab.tmp / "another.log")
    reply = ask(lab, ref)
    assert reply.status_code == 422 and "hard link" in reply.json()["detail"]


@pytest.mark.parametrize("name", [DATABASE, "jobs.sqlite3"])
def test_studios_databases_are_never_opened(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, name: str
) -> None:
    # Closing one would drop the locks that SQLite holds on it: refused by its path.
    ref, file = lab.add("run.log", LOG, outside=True)
    database = lab.projects.data_dir / name
    database.touch()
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
        file = projects.get(studio.number).folder / "run.log"
        file.write_bytes(LOG)
        _, (artifact,) = Content(projects).save_experiment(
            studio.number, 1, "e", [("t", "report", file)], actor=LOCAL
        )
        client = TestClient(studio.app)
        path = f"/workspace/projects/{studio.number}/text"
        query = {"ref": f"isd://{studio.uuid}/artifact/{artifact}"}

        def asked(credential: str) -> int:
            reply = client.get(path, params=query, headers=bearer(credential))
            return reply.status_code

        assert [asked(SERVICE), asked(DESKTOP)] == [200, 200]
        assert [asked(studio.token("s1")), asked(studio.token("s2"))] == [401, 401]
    finally:
        projects.close()
