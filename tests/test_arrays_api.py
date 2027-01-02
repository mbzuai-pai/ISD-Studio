"""``GET /workspace/projects/{project}/arrays`` and ``/array``: what a NumPy or
Safetensors file holds. Every file here is invented and made from bytes; nothing of
NumPy's or of Safetensors' own code is used."""

import asyncio
import errno
import hashlib
import io
import itertools
import json
import math
import os
import pickle
import random
import struct
import subprocess
import sys
import textwrap
import threading
import time
import warnings
import zipfile
from collections.abc import Callable
from decimal import ROUND_CEILING, ROUND_FLOOR, Context, Decimal
from fractions import Fraction
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from urllib.parse import urlencode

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

from isd_studio import arrays_api, structures_api
from isd_studio.arrays_api import arrays_router
from isd_studio.changes_api import Reader
from isd_studio.workspace import arrayfiles, remembered
from isd_studio.workspace.content import Content
from isd_studio.workspace.projects import Projects
from isd_workspace_protocol.arrays import ArrayFile, ArraySummary, ArrayValues
from isd_workspace_protocol.state import Actor

lab = test_structures_api.lab  # the fixture: a project with records

CHANGING = "The file changes while it is read. Try again once it is written."
OBJECTS = (
    "This array holds Python objects. Studio does not open them, since reading one can "
    "run code. Save it again as numbers or text."
)
NOT_PLAIN = (
    "The header of this array is not a plain list of its type and shape, so Studio does "
    "not read it. Save the array again with numpy.save."
)
CUT = (
    "The array is shorter than its header says: the file is damaged or was cut off. "
    "Write it again."
)
DAMAGED_NPZ = (
    "This is not a .npz file, or it is damaged. Save it again with numpy.savez."
)
DAMAGED_TENSORS = (
    "This is not a .safetensors file, or its header is damaged. Write it again."
)
ROTTEN = (
    "The values of this array are not those that were written: the checksum of the .npz "
    "file differs. Save the file again, or copy it again from where it came."
)
TOO_LONG = (
    "The header of this array gives it more values than any file can hold, so it is not "
    "read. Write it again."
)
OF_TEXT = "There is no summary of text."
OF_COMPLEX = "There is no summary of complex numbers."
OF_RECORDS = (
    "Studio lists records, but does not show their values. Save the field that you "
    "want as an array of its own."
)
TOO_MANY = (  # where the most is set to 5, as the tests set it
    "The array has more than 5 values, so there is no summary of it. Save a part of it "
    "to have one."
)
MISPLACED = (
    "The header of this file does not fit its data: an array lies outside the file or "
    "over another one, or has the wrong length. Write the file again."
)
TWICE = (
    "This file names an array twice, so it is not read. Write it again with different "
    "names."
)


# Files made by hand ----------------------------------------------------------------


def npy(
    descr: Any = "<f4",
    shape: tuple[int, ...] = (0,),
    data: bytes = b"",
    *,
    fortran: bool = False,
    version: int = 1,
    header: str | None = None,
) -> bytes:
    """A .npy file, as NumPy lays one out."""
    if header is None:
        header = (
            f"{{'descr': {descr!r}, 'fortran_order': {fortran}, 'shape': {shape!r}, }}"
        )
    raw = header.encode("utf-8" if version == 3 else "latin-1")
    width = 2 if version == 1 else 4
    raw += b" " * (-(8 + width + len(raw) + 1) % 64) + b"\n"
    start = b"\x93NUMPY" + bytes((version, 0)) + len(raw).to_bytes(width, "little")
    return start + raw + data


def floats(values: Any, order: str = "<", letter: str = "f") -> bytes:
    values = list(values)
    return struct.pack(f"{order}{len(values)}{letter}", *values)


def f4(values: Any, shape: tuple[int, ...] | None = None, **how: Any) -> bytes:
    values = list(values)
    return npy("<f4", shape or (len(values),), floats(values), **how)


def npz(*members: tuple[str, bytes], packed: bool = False) -> bytes:
    out = io.BytesIO()
    how = zipfile.ZIP_DEFLATED if packed else zipfile.ZIP_STORED
    with zipfile.ZipFile(out, "w", how) as zipped, warnings.catch_warnings():
        warnings.simplefilter("ignore")  # of a name that stands twice
        for name, data in members:
            zipped.writestr(name, data)
    return out.getvalue()


def listed_in_zip(data: bytes, at: int, value: int, width: int = 2) -> bytes:
    """``data``, with ``value`` written ``at`` so far into the first entry of its list
    of members."""
    start = data.index(b"PK\x01\x02") + at
    return data[:start] + value.to_bytes(width, "little") + data[start + width :]


def tensors_raw(header: str | bytes, data: bytes = b"") -> bytes:
    raw = header.encode() if isinstance(header, str) else header
    raw += b" " * (-len(raw) % 8)
    return struct.pack("<Q", len(raw)) + raw + data


def tensors(*entries: tuple[str, str, list[int], bytes], metadata: Any = None) -> bytes:
    header: dict[str, Any] = {}
    if metadata is not None:
        header["__metadata__"] = metadata
    data = b""
    for name, dtype, shape, raw in entries:
        offsets = [len(data), len(data) + len(raw)]
        header[name] = {"dtype": dtype, "shape": shape, "data_offsets": offsets}
        data += raw
    return tensors_raw(json.dumps(header), data)


def told(*offsets: tuple[int, int], data: int = 8, shape: int = 4) -> bytes:
    """Safetensors whose arrays of ``shape`` bytes are said to lie at ``offsets``."""
    header = {
        f"t{n}": {"dtype": "U8", "shape": [shape], "data_offsets": list(each)}
        for n, each in enumerate(offsets)
    }
    return tensors_raw(json.dumps(header), bytes(data))


# Asking ----------------------------------------------------------------------------


def client_of(lab: Lab, actor: Actor = PERSON) -> TestClient:
    """One service: what it remembers of a file lasts as long as this."""
    app = FastAPI()
    app.include_router(arrays_router(lab.projects, lambda: Reader(actor)))
    return TestClient(app)


def ask(
    lab: Lab,
    ref: str,
    route: str = "array",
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


def listing(lab: Lab, data: bytes, name: str = "a.npy") -> ArrayFile:
    ref, _ = lab.add(name, data)
    reply = ask(lab, ref, "arrays")
    assert reply.status_code == 200, reply.text
    return ArrayFile.model_validate(reply.json())


def read(lab: Lab, ref: str, **query: Any) -> ArrayValues:
    reply = ask(lab, ref, **query)
    assert reply.status_code == 200, reply.text
    return ArrayValues.model_validate(reply.json())


def got(lab: Lab, data: bytes, name: str = "a.npy", **query: Any) -> ArrayValues:
    ref, _ = lab.add(name, data)
    return read(lab, ref, **query)


def refused(
    lab: Lab,
    data: bytes,
    name: str = "a.npy",
    route: str = "arrays",
    status: int = 422,
    **query: Any,
) -> str:
    ref, _ = lab.add(name, data)
    reply = ask(lab, ref, route, **query)
    assert reply.status_code == status, reply.text
    return str(reply.json()["detail"])


def flat(found: ArrayValues) -> list[str]:
    return [value for row in found.values for value in row]


def summed(found: ArrayValues) -> ArraySummary:
    assert found.summary is not None, found.notes
    return found.summary


def check_summary(found: ArraySummary, values: list[Any], write: Any = None) -> None:
    """``found``, against what exact fractions give of ``values``."""
    finite = [Fraction(v) for v in values if math.isfinite(v)]
    assert found.nan == sum(math.isnan(v) for v in values)
    assert found.infinite == sum(math.isinf(v) for v in values)
    assert found.zero == sum(v == 0 for v in values)
    if not finite:
        assert (found.least, found.greatest, found.mean, found.spread) == (None,) * 4
        assert found.bins == []
        return
    count = len(finite)
    low, high = min(finite), max(finite)
    mean = sum(finite, Fraction()) / count
    variance = sum(((v - mean) ** 2 for v in finite), Fraction()) / count
    assert found.least is not None and found.greatest is not None
    if write is not None:
        assert (found.least, found.greatest) == (write(low), write(high))
    assert found.mean is not None and found.spread is not None
    assert math.isclose(found.mean, mean, rel_tol=1e-12, abs_tol=0)
    # by way of the logarithm: the square of a spread may be more than a float holds
    spread = (Decimal(variance.numerator) / Decimal(variance.denominator)).sqrt()
    assert math.isclose(found.spread, float(spread), rel_tol=1e-9, abs_tol=0)
    if low == high:
        assert found.bins == [count]
        return
    bins = [0] * 40
    for value in finite:
        bins[min(int((value - low) * 40 / (high - low)), 39)] += 1
    assert found.bins == bins


# The answers -----------------------------------------------------------------------


def test_the_whole_listing(lab: Lab) -> None:
    data = f4([1.0, 2.0, 0.0, -1.0, 0.5, 4.0], (2, 3))
    ref, _ = lab.add("a.npy", data)
    reply = ask(lab, ref, "arrays")
    assert reply.status_code == 200, reply.text
    assert reply.headers["cache-control"] == "no-store"
    assert reply.json() == {
        "lineage": lab.project.store.lineage,
        "rev": lab.project.store.rev,
        "ref": {"uri": f"{ref}?v={sha256(data)}", "label": "a.npy"},
        "state": "current",
        "notes": [],
        "format": "npy",
        "arrays": [
            {"name": "", "dtype": "float32", "shape": [2, 3], "size": 6, "bytes": 24}
        ],
        "more": 0,
        "metadata": {},
    }


def test_the_whole_array(lab: Lab) -> None:
    data = f4([0.0, 1.0, 2.0, 3.0, 5.0, 40.0], (2, 3))
    ref, _ = lab.add("a.npy", data)
    reply = ask(lab, ref)
    assert reply.status_code == 200, reply.text
    assert reply.headers["cache-control"] == "no-store"
    bins = [0] * 40
    for place in (0, 1, 2, 3, 5, 39):
        bins[place] += 1
    mean = 51 / 6
    assert reply.json() == {
        "lineage": lab.project.store.lineage,
        "rev": lab.project.store.rev,
        "ref": {"uri": f"{ref}?v={sha256(data)}", "label": "a.npy"},
        "state": "current",
        "notes": [],
        "format": "npy",
        "array": {
            "name": "",
            "dtype": "float32",
            "shape": [2, 3],
            "size": 6,
            "bytes": 24,
        },
        "summary": {
            "nan": 0,
            "infinite": 0,
            "zero": 1,
            "least": "0.0",
            "greatest": "40.0",
            "mean": mean,
            "spread": math.sqrt(sum((v - mean) ** 2 for v in (0, 1, 2, 3, 5, 40)) / 6),
            "bins": bins,
            "first_nan": None,
            "first_infinite": None,
            "first_least": [0, 0],
            "first_greatest": [1, 2],
        },
        "summarized": True,
        "why_no_summary": None,
        "texts_cut_at": None,
        "at": [],
        "rows": 2,
        "columns": 3,
        "from": 0,
        "left": 0,
        "values": [["0.0", "1.0", "2.0"], ["3.0", "5.0", "40.0"]],
        "cells": None,
    }


INTEGERS = [
    ("i1", "b", "int8", [-128, 0, 127, -1, 5]),
    ("i2", "h", "int16", [-32768, 0, 32767, -1, 5]),
    ("i4", "i", "int32", [-(2**31), 0, 2**31 - 1, -1, 5]),
    ("i8", "q", "int64", [-(2**63), 0, 2**63 - 1, -1, 2**53 + 1]),
    ("u1", "B", "uint8", [0, 1, 255, 128, 5]),
    ("u2", "H", "uint16", [0, 1, 65535, 32768, 5]),
    ("u4", "I", "uint32", [0, 1, 2**32 - 1, 2**31, 5]),
    ("u8", "Q", "uint64", [0, 1, 2**64 - 1, 2**63, 2**53 + 1]),
]


@pytest.mark.parametrize("order", ["<", ">"])
@pytest.mark.parametrize(("code", "letter", "dtype", "values"), INTEGERS)
def test_integers(
    lab: Lab, order: str, code: str, letter: str, dtype: str, values: list[int]
) -> None:
    mark = "|" if code.endswith("1") and order == "<" else order
    data = npy(
        mark + code,
        (len(values),),
        struct.pack(f"{order}{len(values)}{letter}", *values),
    )
    found = got(lab, data)
    assert (found.array.dtype, found.array.bytes) == (
        dtype,
        len(values) * int(code[1]),
    )
    assert flat(found) == [str(v) for v in values]
    check_summary(summed(found), values, write=str)


@pytest.mark.parametrize("order", ["<", ">"])
def test_true_and_false(lab: Lab, order: str) -> None:
    mark = "|" if order == "<" else order
    found = got(lab, npy(mark + "b1", (4,), bytes([0, 1, 1, 7])))
    assert (found.array.dtype, flat(found)) == ("bool", ["false", *["true"] * 3])
    summary = summed(found)
    check_summary(summary, [0, 1, 1, 1], write=lambda v: "true" if v else "false")


FLOATS = [
    (
        "f2",
        "e",
        "float16",
        [0.1, -2.5, 65504.0, 0.015625, 2**-24],
        ["0.1", "-2.5", "65500.0", "0.01563", "6e-08"],
    ),
    (
        "f4",
        "f",
        "float32",
        [0.1, -2.5, 1 / 3, 16777216.0, 1e-5],
        ["0.1", "-2.5", "0.33333334", "16777216.0", "1e-05"],
    ),
    (
        "f8",
        "d",
        "float64",
        [0.1, -2.5, 1 / 3, 1e300, 5e-324],
        ["0.1", "-2.5", "0.3333333333333333", "1e+300", "5e-324"],
    ),
]


@pytest.mark.parametrize("order", ["<", ">"])
@pytest.mark.parametrize(("code", "letter", "dtype", "values", "texts"), FLOATS)
def test_floats(
    lab: Lab,
    order: str,
    code: str,
    letter: str,
    dtype: str,
    values: list[float],
    texts: list[str],
) -> None:
    raw = floats(values, order, letter)
    found = got(lab, npy(order + code, (len(values),), raw))
    assert (found.array.dtype, flat(found)) == (dtype, texts)
    held = list(struct.unpack(f"{order}{len(values)}{letter}", raw))
    check_summary(summed(found), held)
    ends = summed(found)
    assert ends.least == "-2.5"
    assert ends.greatest == texts[held.index(max(held))]


@pytest.mark.parametrize("order", ["<", ">"])
@pytest.mark.parametrize("letter", ["f", "d"])
def test_complex_numbers(lab: Lab, order: str, letter: str) -> None:
    parts = [1.5, -0.5, 0.1, math.nan, -0.0, -math.inf, 0.0, 2.0]
    code, dtype = ("c8", "complex64") if letter == "f" else ("c16", "complex128")
    found = got(lab, npy(order + code, (4,), floats(parts, order, letter)))
    assert found.array.dtype == dtype
    assert flat(found) == ["1.5-0.5j", "0.1+nanj", "-0.0-infj", "0.0+2.0j"]
    assert (found.summary, found.why_no_summary, found.notes) == (None, OF_COMPLEX, [])


@pytest.mark.parametrize("order", ["<", ">"])
def test_text(lab: Lab, order: str) -> None:
    coding = "utf-32-le" if order == "<" else "utf-32-be"
    words = ["a", "héllo µ", "", "𝔸B"]
    data = b"".join(word.encode(coding).ljust(28, b"\0") for word in words)
    found = got(lab, npy(order + "U7", (2, 2), data))
    assert (found.array.dtype, found.array.bytes) == ("text", 112)
    assert found.values == [["a", "héllo µ"], ["", "𝔸B"]]
    assert (found.summary, found.why_no_summary, found.notes) == (None, OF_TEXT, [])


def test_text_of_bytes(lab: Lab) -> None:
    data = b"ab\0\0" + b"\xff\xfe\0\0" + "é".encode().ljust(4, b"\0")
    found = got(lab, npy("|S4", (3,), data))
    assert flat(found) == ["ab", "\ufffd\ufffd", "é"]


def test_text_of_no_length(lab: Lab) -> None:
    assert got(lab, npy("|S0", (2,))).values == [[""], [""]]


def test_what_is_no_character_in_text(lab: Lab) -> None:
    data = struct.pack("<2I", 0xD800, 0x110000)  # half of a pair, and past the last
    assert flat(got(lab, npy("<U1", (2,), data))) == ["\ufffd", "\ufffd"]


@pytest.mark.parametrize("descr", ["<U100000", "|S400000"])
def test_a_long_text_is_cut(lab: Lab, descr: str) -> None:
    wide = 4 if "U" in descr else 1
    word = ("x" * 5000).encode("utf-32-le" if wide == 4 else "ascii")
    found = got(lab, npy(descr, (1,), word.ljust(400_000, b"\0")))
    assert flat(found) == ["x" * 2000]
    assert (found.texts_cut_at, found.notes) == (2000, [])
    assert found.why_no_summary == OF_TEXT
    whole = got(
        lab,
        npy(
            descr,
            (1,),
            ("y" * 2000)
            .encode("utf-32-le" if wide == 4 else "ascii")
            .ljust(400_000, b"\0"),
        ),
    )
    assert flat(whole) == ["y" * 2000]
    assert (whole.texts_cut_at, whole.notes) == (None, [])


def test_much_text_is_cut_shorter(lab: Lab) -> None:
    word = b"z" * 300
    found = got(lab, npy("|S300", (1000, 20), word * 20_000), limit=1000, across=20)
    assert {len(value) for value in flat(found)} == {100}  # 2,000,000 among 20,000
    assert (found.texts_cut_at, found.notes) == (100, [])


def texts(kind: str, values: list[str], shape: tuple[int, ...], length: int) -> bytes:
    """A .npy of text: of UCS-4 (``U``) or of bytes in UTF-8 (``S``), each value in
    ``length`` characters or bytes."""
    coding, width = ("utf-32-le", 4) if kind == "U" else ("utf-8", 1)
    data = b"".join(v.encode(coding).ljust(length * width, b"\0") for v in values)
    return npy(f"<U{length}" if kind == "U" else f"|S{length}", shape, data)


@pytest.mark.parametrize("kind", ["U", "S"])
def test_a_text_that_is_asked_for_alone_is_given_whole(lab: Lab, kind: str) -> None:
    long, exact = "A" * 2600, "C" * 2000
    ref, _ = lab.add("a.npy", texts(kind, [long, "abc", exact], (3,), 9000))
    client = client_of(lab)

    def window(**query: Any) -> tuple[list[str], int | None]:
        found = read(lab, ref, client=client, **query)
        assert found.notes == []
        return flat(found), found.texts_cut_at

    assert window() == (["A" * 2000, "abc", exact], 2000)
    assert window(limit=2) == (["A" * 2000, "abc"], 2000)
    assert window(limit=1) == ([long], None)
    # of just as many characters as a window gives, which is not cut
    assert window(start=1) == (["abc", exact], None)
    assert window(start=2, limit=1) == ([exact], None)
    assert window(start=3, limit=1) == ([], None)


def test_what_is_asked_for_alone(lab: Lab) -> None:
    long = "A" * 2600
    ref, _ = lab.add("a.npy", texts("S", [long] * 6, (2, 3), 2600))
    client = client_of(lab)

    def lengths(ref: str, **query: Any) -> tuple[set[int], int | None]:
        found = read(lab, ref, client=client, **query)
        return {len(value) for value in flat(found)}, found.texts_cut_at

    assert lengths(ref, limit=1, across=1, left=1) == ({2600}, None)
    assert lengths(ref, limit=1, left=2) == ({2600}, None)  # the last column is one
    assert lengths(ref, limit=1) == ({2000}, 2000)  # three columns
    assert lengths(ref, across=1) == ({2000}, 2000)  # two rows
    assert lengths(ref, limit=2, across=1) == ({2000}, 2000)
    # one value that stands alone has no rows, but is asked for as any other
    alone, _ = lab.add("a.npy", texts("S", [long], (), 2600))
    assert lengths(alone, limit=1) == ({2600}, None)
    assert lengths(alone) == ({2000}, 2000)
    # what is not text is not cut
    assert got(lab, f4([1]), limit=1).texts_cut_at is None


@pytest.mark.parametrize(("kind", "letter"), [("U", "\U0001d538"), ("S", "\u00e9")])
def test_the_most_that_one_value_is_given(lab: Lab, kind: str, letter: str) -> None:
    most = 2_000_000
    assert arrayfiles._ALL_TEXT == most
    for count, cut in [(most, None), (most + 1, most)]:
        length = count if kind == "U" else len((letter * count).encode())
        data = texts(kind, [letter * count], (1,), length)
        found = got(lab, data, limit=1)
        assert (found.texts_cut_at, found.notes) == (cut, [])
        assert found.values == [[letter * most]]


@pytest.mark.parametrize(
    ("kind", "value", "given"),
    [
        # four bytes a character in UCS-4, and two halves as UTF-16 has them
        ("U", "a" * 1999 + "\U0001d538\U0001d538", "a" * 1999 + "\U0001d538"),
        ("U", "a" * 1999 + "\ud835\udd38" + "b", "a" * 1999 + "\ufffd"),
        # of one to four bytes in UTF-8, and longer than what is read of them
        ("S", "x" + "\U0001d538" * 3000, "x" + "\U0001d538" * 1999),
        ("S", "\u00e9" * 1999 + "\u20ac" * 5000, "\u00e9" * 1999 + "\u20ac"),
    ],
    ids=["astral", "surrogates", "four bytes", "three bytes"],
)
def test_a_text_is_cut_after_a_whole_character(
    lab: Lab, kind: str, value: str, given: str
) -> None:
    coding, width = ("utf-32-le", 4) if kind == "U" else ("utf-8", 1)
    raw = value.encode(coding, "surrogatepass")
    length = len(raw) // width
    descr = f"<U{length}" if kind == "U" else f"|S{length}"
    found = got(lab, npy(descr, (1,), raw))
    assert (found.values, found.texts_cut_at) == ([[given]], 2000)


@pytest.mark.parametrize("packed", [False, True])
@pytest.mark.parametrize("kind", ["U", "S"])
def test_a_text_that_goes_on_behind_nuls_is_cut(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, kind: str, packed: bool
) -> None:
    """What is read of it ends in NULs, as that of a short text in a long value does."""
    monkeypatch.setattr(arrayfiles, "_ALL_TEXT", 12_000)
    monkeypatch.setattr(arrayfiles, "_STEP", 4096)
    nuls = 1 if kind == "U" else 6004  # up to the end of the part: one character more
    begun = "A" * 2000
    hidden, short = begun + "\0" * nuls + "B", begun
    far = begun + "\0" * 50_000 + "B"
    data = texts(kind, [short, hidden, far, "", short], (5,), 60_000)
    ref, _ = lab.add("a.npz", npz(("a.npy", data), packed=packed))
    client = client_of(lab)

    def window(**query: Any) -> tuple[list[str], int | None]:
        found = read(lab, ref, client=client, name="a", **query)
        return flat(found), found.texts_cut_at

    assert window() == ([begun, begun, begun, "", begun], 2000)
    for start, cut in [(0, 2000), (1, 2000), (2, 2000), (3, None)]:
        assert window(start=start, limit=2)[1] == cut
    assert window(start=3) == (["", begun], None)
    # asked for alone, each is given whole as far as 12,000 characters go
    assert window(start=0, limit=1) == ([begun], None)
    assert window(start=1, limit=1) == ([hidden], None)
    assert window(start=2, limit=1) == ([far[:12_000]], 12_000)
    # in a window of several, the look behind them ends somewhere, and not for one
    monkeypatch.setattr(arrayfiles, "_LOOKED_BEHIND", 4096)
    assert window(start=2, limit=3) == ([begun, "", begun], None)
    assert window(start=2, limit=1) == ([far[:12_000]], 12_000)


@pytest.mark.parametrize("packed", [False, True])
@pytest.mark.parametrize("kind", ["U", "S"])
def test_of_a_value_no_more_is_read_than_is_given(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, kind: str, packed: bool
) -> None:
    # two values of 12 MB, of which one alone is given 2,000,000 characters
    long = 12_000_000
    coding = "utf-32-le" if kind == "U" else "ascii"
    value = ("g" * long).encode(coding)[:long]
    descr = f"<U{long // 4}" if kind == "U" else f"|S{long}"
    data = npy(descr, (2,), value * 2)
    header = len(data) - 2 * long
    ref, _ = lab.add("a.npz", npz(("a.npy", data), packed=packed))
    sizes: list[int] = []
    owner: Any = arrayfiles._Unpacked if packed else arrayfiles._Stored
    name = "_read" if packed else "at"
    real = getattr(owner, name)

    def noted(source: Any, *args: int) -> Any:
        sizes.append(args[-1])  # how many bytes are asked for
        return real(source, *args)

    monkeypatch.setattr(owner, name, noted)
    client = client_of(lab)
    one: dict[str, Any] = {"client": client, "name": "a", "limit": 1}
    most = 4 * (2_000_000 + 1)
    for start, before in [(0, 0), (1, long)]:
        sizes.clear()
        found = read(lab, ref, start=start, **one)
        assert (len(found.values[0][0]), found.texts_cut_at) == (2_000_000, 2_000_000)
        # a packed member is unpacked up to the value, a piece at a time
        assert sum(sizes) == most + (header + before if packed else 0)
        assert max(sizes) == most
    sizes.clear()
    assert read(lab, ref, client=client, name="a").texts_cut_at == 2000
    assert sizes[-1] == 4 * (2000 + 1)


def test_records_are_listed_and_not_shown(lab: Lab) -> None:
    descr = [("a", "<f4"), ("b.c", "|S3", (2, 2)), (("t", "d"), [("e", ">i8")])]
    data = npy(descr, (3,), bytes(3 * 24))
    found = listing(lab, data)
    assert [(a.dtype, a.shape, a.bytes) for a in found.arrays] == [("record", [3], 72)]
    one = got(lab, data)
    assert (one.summary, one.values, one.rows) == (None, [], 3)
    assert (one.why_no_summary, one.notes) == (OF_RECORDS, [])
    assert got(lab, npy("|V5", (2,), bytes(10))).array.dtype == "record"


@pytest.mark.parametrize(
    ("descr", "item", "dtype", "wanted"),
    [
        ("<M8[D]", 8, "datetime64", "int64"),
        ("<m8[10ms]", 8, "timedelta64", "int64"),
        ("<f16", 16, "float128", "float64"),
        ("<c32", 32, "complex256", "complex128"),
    ],
)
def test_kinds_that_are_listed_and_refused(
    lab: Lab, descr: str, item: int, dtype: str, wanted: str
) -> None:
    data = npy(descr, (2,), bytes(2 * item))
    assert listing(lab, data).arrays[0].dtype == dtype
    assert refused(lab, data, route="array") == (
        f"Studio does not show the values of {dtype} yet. Save the array as {wanted} "
        "to see them."
    )


@pytest.mark.parametrize("version", [2, 3])
def test_the_later_versions_of_the_format(lab: Lab, version: int) -> None:
    data = f4([1.5, 2.5], version=version)
    assert flat(got(lab, data)) == ["1.5", "2.5"]


def test_a_field_named_beyond_latin_1(lab: Lab) -> None:
    data = npy([("α", "<i4")], (1,), bytes(4), version=3)
    assert listing(lab, data).arrays[0].dtype == "record"


def test_a_header_of_version_3_is_utf_8(lab: Lab) -> None:
    data = npy([("x", "<i4")], (1,), bytes(4), version=3)
    assert refused(lab, data.replace(b"'x'", b"'\xff'")) == NOT_PLAIN


# The shortest text -----------------------------------------------------------------


def neighbours(
    bits: int, decode: Callable[[int], float], infinity: int
) -> tuple[Decimal, Decimal, float]:
    value, lower = decode(bits), decode(bits - 1)
    higher = decode(bits + 1) if bits + 1 < infinity else value + (value - lower)
    return Decimal((lower + value) / 2), Decimal((value + higher) / 2), value


def is_shortest(
    text: str, bits: int, decode: Callable[[int], float], infinity: int
) -> bool:
    """Whether ``text`` is read back as the number of ``bits``, and no decimal of fewer
    digits is."""
    low, high, value = neighbours(bits, decode, infinity)

    def within(number: Decimal) -> bool:
        return low <= number <= high if not bits & 1 else low < number < high

    digits = len("".join(map(str, Decimal(text).as_tuple().digits)).rstrip("0"))
    shorter = (
        Context(prec=max(digits - 1, 1), rounding=way).plus(Decimal(value))
        for way in (ROUND_FLOOR, ROUND_CEILING)
    )
    return within(Decimal(text)) and (digits == 1 or not any(map(within, shorter)))


@pytest.mark.parametrize(
    ("code", "decode", "infinity"),
    [
        ("f2", arrayfiles._float16, 0x7C00),
        ("bf16", arrayfiles._bfloat16, 0x7F80),
    ],
)
def test_every_number_of_two_bytes(
    code: str, decode: Callable[[int], float], infinity: int
) -> None:
    wrong = [
        bits
        for bits in range(1, infinity)
        if not is_shortest(arrayfiles._half(code, bits), bits, decode, infinity)
    ]
    assert wrong == []
    assert arrayfiles._half(code, 0) == "0.0"
    assert arrayfiles._half(code, 0x8000) == "-0.0"
    assert arrayfiles._half(code, infinity) == "inf"
    assert arrayfiles._half(code, infinity | 0x8000) == "-inf"
    assert arrayfiles._half(code, infinity + 1) == "nan"
    assert arrayfiles._half(code, 0xFFFF) == "nan"


def test_numbers_of_four_bytes() -> None:
    chosen = random.Random(5).sample(range(1, 0x7F800000), 3000)
    # each power of two, and what lies beside it, where the neighbours differ
    chosen += [
        (exponent << 23) + step for exponent in range(1, 255) for step in (-1, 0, 1)
    ]
    chosen += [1, 2, 0x7F7FFFFF]
    wrong = [
        bits
        for bits in chosen
        if not is_shortest(
            arrayfiles._single(arrayfiles._float32(bits)),
            bits,
            arrayfiles._float32,
            0x7F800000,
        )
    ]
    assert wrong == []


@pytest.mark.parametrize(
    ("value", "text"),
    [
        (2.0**87, "1.5474251e+26"),  # the nearest of eight digits is read as another
        (2.0**-149, "1e-45"),
        (33554448.0, "33554450.0"),  # on the middle, and the even one takes it
        (33554452.0, "33554452.0"),  # the odd one does not
        (3.4028234663852886e38, "3.4028235e+38"),
        (-0.0, "-0.0"),
        (math.nan, "nan"),
        (math.inf, "inf"),
        (-math.inf, "-inf"),
    ],
)
def test_a_float32_in_words(value: float, text: str) -> None:
    assert arrayfiles._single(value) == text


# Shapes and windows ----------------------------------------------------------------


@pytest.mark.parametrize("fortran", [False, True])
@pytest.mark.parametrize("name", ["a.npy", "stored.npz", "packed.npz"])
def test_a_window_of_four_axes(lab: Lab, fortran: bool, name: str) -> None:
    shape = (3, 4, 30, 20)
    wanted = {}
    values = [0.0] * math.prod(shape)
    for at in (
        (i, j, k, n)
        for i in range(3)
        for j in range(4)
        for k in range(30)
        for n in range(20)
    ):
        i, j, k, n = at
        number = float(i * 10000 + j * 1000 + k * 30 + n)
        wanted[at] = f"{number}"
        if fortran:
            values[i + 3 * (j + 4 * (k + 30 * n))] = number
        else:
            values[((i * 4 + j) * 30 + k) * 20 + n] = number
    data = f4(values, shape, fortran=fortran)
    if name != "a.npy":
        data = npz(("a.npy", data), packed=name.startswith("packed"))
    ref, _ = lab.add(name, data)
    query = {"name": "" if name == "a.npy" else "a"}
    found = read(lab, ref, at="2,3", start=7, limit=5, left=4, across=6, **query)
    assert (found.at, found.rows, found.columns) == ([2, 3], 30, 20)
    assert (found.from_, found.left) == (7, 4)
    assert found.values == [
        [wanted[2, 3, k, n] for n in range(4, 10)] for k in range(7, 12)
    ]
    first = read(lab, ref, limit=2, across=2, **query)
    assert first.at == [0, 0]
    assert first.values == [[wanted[0, 0, k, n] for n in (0, 1)] for k in (0, 1)]
    assert summed(first).greatest == f"{max(values)}"
    last = read(lab, ref, at="1,0", start=29, left=19, **query)
    assert last.values == [[wanted[1, 0, 29, 19]]]
    assert read(lab, ref, start=30, **query).values == []
    assert read(lab, ref, left=20, limit=2, **query).values == [[], []]


def test_one_axis_is_one_column_and_none_is_one_value(lab: Lab) -> None:
    line = got(lab, f4(range(5)), start=1, limit=2)
    assert (line.rows, line.columns, line.values) == (5, 1, [["1.0"], ["2.0"]])
    assert got(lab, f4(range(5)), left=1).values == [[]] * 5
    one = got(lab, npy("<i8", (), struct.pack("<q", -7)))
    assert (one.array.shape, one.array.size, one.array.bytes) == ([], 1, 8)
    assert (one.at, one.rows, one.columns, one.values) == ([], 1, 1, [["-7"]])
    assert summed(one).bins == [1]
    assert got(lab, npy("<i8", (), struct.pack("<q", -7)), start=1).values == []


@pytest.mark.parametrize(
    ("shape", "values", "at"),
    [
        ((0,), [], []),
        ((0, 4), [], []),
        ((3, 0), [], []),
        ((0, 3, 4), [], [0]),
        ((2, 0, 4), [], [0]),
        ((0, 10**18), [], []),
        ((10**18, 0), [], []),
    ],
)
def test_empty_arrays(
    lab: Lab, shape: tuple[int, ...], values: list[list[str]], at: list[int]
) -> None:
    found = got(lab, npy("<f4", shape))
    assert (found.array.size, found.array.bytes) == (0, 0)
    assert (found.values, found.at) == (values, at)
    assert summed(found) == ArraySummary(
        nan=0,
        infinite=0,
        zero=0,
        least=None,
        greatest=None,
        mean=None,
        spread=None,
        bins=[],
        first_nan=None,
        first_infinite=None,
        first_least=None,
        first_greatest=None,
    )


def test_a_window_has_no_more_than_twenty_thousand_values(lab: Lab) -> None:
    data = npy("|u1", (2000, 300), bytes(600_000))
    ref, _ = lab.add("a.npy", data)
    assert [len(read(lab, ref).values), len(read(lab, ref).values[0])] == [200, 50]
    wide = read(lab, ref, limit=1000, across=200)
    assert (len(wide.values), len(wide.values[0])) == (100, 200)
    narrow = read(lab, ref, limit=1000, across=20)
    assert (len(narrow.values), len(narrow.values[0])) == (1000, 20)
    outside: list[dict[str, Any]] = [
        {"limit": 1001},
        {"limit": 0},
        {"across": 201},
        {"across": 0},
        {"start": -1},
        {"left": -1},
    ]
    for query in outside:
        assert ask(lab, ref, **query).status_code == 422, query


def test_where_a_window_is_taken(lab: Lab) -> None:
    ref, _ = lab.add("a.npy", f4(range(24), (2, 3, 4)))
    assert read(lab, ref, at="1").values[0] == ["12.0", "13.0", "14.0", "15.0"]
    assert read(lab, ref, at="").at == [0]
    for at, said in [
        ("2", "“at” is beyond the array: its axis 1 has 2 places, counted from 0."),
        (
            "0,0",
            (
                "“at” takes one number for each axis before the last two, and this array "
                "has 1 of them."
            ),
        ),
        *(
            (
                bad,
                (
                    "“at” takes whole numbers with commas between them, one for each axis "
                    "before the last two."
                ),
            )
            for bad in ("-1", "a", "1,", "1.0", " 1", "9" * 19)
        ),
    ]:
        reply = ask(lab, ref, at=at)
        assert (reply.status_code, reply.json()["detail"]) == (422, said), at


# Headers that are not what they say ------------------------------------------------


@pytest.mark.parametrize(
    "header",
    [
        "__import__('os').system('true')",
        "{'descr': '<f4', 'fortran_order': False, 'shape': (1,), 'x': print(1)}",
        "{'descr': '<f4', 'fortran_order': False, 'shape': (1,)}.keys()",
        "{'descr': '<f4', 'fortran_order': False, 'shape': (2**62,)}",
        "{'descr': '<f4', 'fortran_order': False, 'shape': (-1,)}",
        "{'descr': None, 'fortran_order': False, 'shape': (1,)}",
        # what Python reads as a literal and NumPy never writes
        "{'descr': '<f4', 'fortran_order': False, 'shape': (+1,)}",
        "{'descr': '<f4', 'fortran_order': False, 'shape': (1,), } # more",
        "{'descr': " + "[" * 16 + "1" + "]" * 16 + ", 'fortran_order': False, "
        "'shape': (1,)}",
        "{'descr': [('a', '<f4', -1)], 'fortran_order': False, 'shape': (1,)}",
        "{'descr': '<f4', 'fortran_order': False, 'shape': (1.0,)}",
        "{'descr': '<f4', 'fortran_order': False, 'shape': (True,)}",
        "{'descr': '<f4', 'fortran_order': False, 'shape': [1]}",
        "{'descr': '<f4', 'fortran_order': False, 'shape': 1}",
        "{'descr': '<f4', 'fortran_order': 0, 'shape': (1,)}",
        "{'descr': '<f4', 'fortran_order': False, 'shape': (9223372036854775808,)}",
        "{'descr': '<f4', 'fortran_order': False, 'shape': (" + "9" * 5000 + ",)}",
        "{'descr': '<f4', 'fortran_order': False, 'shape': (" + "1," * 65 + ")}",
        "{'descr': '<f4', 'fortran_order': False}",
        "{'descr': '<f4', 'fortran_order': False, 'shape': (1,), 'more': 1}",
        "['<f4', False, (1,)]",
        "{" * 20000 + "}" * 20000,
        "(" * 17 + ")" * 17,
        "{'descr': " + "[" * 30000 + "]" * 30000 + "}",
        "-" * 60000 + "1",
        "1" + "+1" * 30000,
        "{'descr': '<f4' '<f8', 'fortran_order': False, 'shape': (1,",
        "",
    ],
)
def test_a_header_that_is_not_plain(lab: Lab, header: str) -> None:
    data = npy(header=header, data=bytes(8))
    assert refused(lab, data) == NOT_PLAIN


@pytest.mark.parametrize(
    "descr",
    [
        "f",
        "<f3",
        "<f4x",
        "<q8",
        "<i4[D]",
        "<U",
        "",
        4,
        [("a",)],
        [("a", "<f4", 10**12)],
        ["<f4"],
    ],
)
def test_a_type_that_studio_does_not_know(lab: Lab, descr: Any) -> None:
    detail = refused(lab, npy(descr, (1,), bytes(8)))
    assert detail == (
        "The header of this array names a type that Studio does not know. Save the "
        "array again with numpy.save."
    )


@pytest.mark.parametrize(
    "data",
    [
        npy("<f4", (3,), bytes(11)),
        npy("<f4", (1 << 40, 1 << 40), bytes(16)),
        npy("<U99999999", (999999,), bytes(16)),
        npy("<f4", (1,))[:30],
        npy("<f4", (1,))[:9],
        npy("<f4", (1,))[:8],
        npy([("a", "<f8")], (3,), bytes(23)),
    ],
)
def test_a_shape_that_the_file_is_too_short_for(lab: Lab, data: bytes) -> None:
    assert refused(lab, data) == CUT


def test_what_is_not_a_npy_file(lab: Lab) -> None:
    not_numpy = (
        "This file does not begin as a .npy file does, so it is not read. Save the "
        "array again with numpy.save."
    )
    for data in (b"", b"\x93NUMPY", b"x,y\n1,2\n", npz(("a.npy", f4([1.0])))):
        assert refused(lab, data) == not_numpy
    later = b"\x93NUMPY\x04\x00" + bytes(12)
    assert refused(lab, later).startswith("This .npy file is of version 4.0,")
    long = b"\x93NUMPY\x02\x00" + (65537).to_bytes(4, "little") + b" " * 65537
    assert refused(lab, long) == (
        "The header of this array is longer than 64 KiB, so it is not read. Save the "
        "array again with numpy.save."
    )
    bad = b"\x93NUMPY\x03\x00" + (4).to_bytes(4, "little") + b"\xff\xfe{}"
    assert refused(lab, bad) == NOT_PLAIN


def test_more_after_the_array_is_said(lab: Lab) -> None:
    found = listing(lab, f4([1.0]) + f4([2.0]))
    assert found.notes == [
        (
            "The file holds more after this array, and only this one is shown. Save "
            "several arrays in one file with numpy.savez."
        )
    ]


# Python objects --------------------------------------------------------------------


class _Runs:
    """What a pickle can do: this one would make a file as it is read."""

    def __init__(self, mark: Path) -> None:
        self.mark = mark

    def __reduce__(self) -> Any:
        return Path.touch, (self.mark,)


@pytest.fixture
def unpickled(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> tuple[bytes, Path]:
    mark = tmp_path / "ran"
    code = pickle.dumps(_Runs(mark))

    def never(*args: Any, **kwargs: Any) -> None:
        raise AssertionError("unpickled")

    for name in ("load", "loads", "Unpickler"):
        monkeypatch.setattr(pickle, name, never)
    return code, mark


@pytest.mark.parametrize("descr", ["|O", "O8", [("a", "<f4"), ("b", "|O")]])
def test_an_array_of_objects_is_never_opened(
    lab: Lab, unpickled: tuple[bytes, Path], descr: Any
) -> None:
    code, mark = unpickled
    data = npy(descr, (2,), code)
    found = listing(lab, data)
    assert [(a.dtype, a.shape, a.bytes) for a in found.arrays] == [
        ("object", [2], None)
    ]
    assert refused(lab, data, route="array") == OBJECTS
    for packed in (False, True):
        both = npz(("ok.npy", f4([1.0])), ("bad.npy", data), packed=packed)
        ref, _ = lab.add("a.npz", both)
        assert flat(read(lab, ref, name="ok")) == ["1.0"]
        reply = ask(lab, ref, name="bad")
        assert (reply.status_code, reply.json()["detail"]) == (422, OBJECTS)
    assert not mark.exists()


@pytest.mark.parametrize("suffix", [".pt", ".pth", ".ckpt", ".pkl", ".PICKLE"])
def test_files_that_are_pickled_are_not_opened(
    lab: Lab, unpickled: tuple[bytes, Path], suffix: str
) -> None:
    code, mark = unpickled
    ref, _ = lab.add("model" + suffix, code)
    for route in ("arrays", "array"):
        reply = ask(lab, ref, route)
        assert reply.status_code == 422
        assert "can run code" in reply.json()["detail"]
    assert not mark.exists()


# A .npz ----------------------------------------------------------------------------


@pytest.mark.parametrize("packed", [False, True])
def test_the_arrays_of_a_npz(lab: Lab, packed: bool) -> None:
    data = npz(
        ("zeta.npy", f4([1.0, 2.0])),
        ("about.txt", b"hello"),
        ("layer/0.npy", npy("<i2", (1, 2), struct.pack("<2h", 3, -4))),
        ("folder/", b""),
        ("alpha.npy", npy("|b1", (1,), b"\x01")),
        packed=packed,
    )
    found = listing(lab, data, "a.npz")
    assert found.format == "npz"
    assert [(a.name, a.dtype, a.shape, a.bytes) for a in found.arrays] == [
        ("zeta", "float32", [2], 8),
        ("layer/0", "int16", [1, 2], 4),
        ("alpha", "bool", [1], 1),
    ]
    assert found.notes == ["Left out, as they are no arrays (.npy): “about.txt”."]
    ref, _ = lab.add("b.npz", data)
    one = read(lab, ref, name="layer/0")
    assert (one.values, one.array.name) == ([["3", "-4"]], "layer/0")
    assert one.notes == found.notes
    for name in ("about.txt", "layer/0.npy", "", "nothing"):
        reply = ask(lab, ref, name=name)
        assert (reply.status_code, reply.json()["detail"]) == (
            404,
            "There is no array of that name in the file.",
        )


def test_a_npz_as_numpy_writes_it(lab: Lab) -> None:
    out = io.BytesIO()
    with (
        zipfile.ZipFile(out, "w", zipfile.ZIP_STORED) as zipped,
        zipped.open("arr_0.npy", "w", force_zip64=True) as member,
    ):
        member.write(f4([1.0, 2.0]))
    ref, _ = lab.add("a.npz", out.getvalue())
    assert flat(read(lab, ref, name="arr_0")) == ["1.0", "2.0"]


class _NoSeek(io.RawIOBase):
    """A stream that a zip is written to without going back: the sizes then stand after
    each member, and in the list."""

    def __init__(self) -> None:
        self.data = bytearray()

    def writable(self) -> bool:
        return True

    def write(self, part: Any) -> int:
        self.data += part
        return len(part)


@pytest.mark.parametrize("packed", [False, True])
def test_a_npz_written_as_a_stream(lab: Lab, packed: bool) -> None:
    out = _NoSeek()
    how = zipfile.ZIP_DEFLATED if packed else zipfile.ZIP_STORED
    with zipfile.ZipFile(out, "w", how) as zipped:
        zipped.writestr("a.npy", f4([1.0, 2.0]))
    ref, _ = lab.add("a.npz", bytes(out.data))
    assert flat(read(lab, ref, name="a")) == ["1.0", "2.0"]


def test_no_member_is_written_anywhere(lab: Lab) -> None:
    inside = f4([1.0])
    data = npz(("../../out.npy", inside), ("/etc/x.npy", inside), packed=True)
    ref, file = lab.add("a.npz", data)
    before = sorted(lab.tmp.rglob("*"))
    for name in ("../../out", "/etc/x"):
        assert flat(read(lab, ref, name=name)) == ["1.0"]
    assert sorted(lab.tmp.rglob("*")) == before
    assert not (file.parent.parent / "out.npy").exists()


def test_a_member_that_cannot_be_read_is_left_out(lab: Lab) -> None:
    data = npz(
        ("code.npy", npy(header="print(1)")),
        ("short.npy", npy("<f4", (100,), bytes(8))),
        ("text.npy", b"not numpy"),
        ("fine.npy", f4([1.0])),
        ("d.npy", npy("<f3", (1,))),
    )
    found = listing(lab, data, "a.npz")
    assert [a.name for a in found.arrays] == ["fine"]
    assert found.notes == [
        f"“code” is left out. {NOT_PLAIN}",
        f"“short” is left out. {CUT}",
        (
            "“text” is left out. This file does not begin as a .npy file does, so it is "
            "not read. Save the array again with numpy.save."
        ),
        "1 more arrays are left out too.",
    ]


@pytest.mark.parametrize("packed", [False, True])
def test_a_member_whose_header_grows_past_what_is_read(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, packed: bool
) -> None:
    monkeypatch.setattr(arrayfiles, "_LARGEST_MEMBER", 1000)
    data = npz(("big.npy", f4([0.0] * 500)), ("ok.npy", f4([1.0])), packed=packed)
    found = listing(lab, data, "a.npz")
    assert [a.name for a in found.arrays] == ["ok"]
    assert "grows to more than is read" in found.notes[0]


def test_a_zip_that_grows_too_much_in_all(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(arrayfiles, "_LARGEST_TOGETHER", 1000)
    data = npz(("a.npy", f4([0.0] * 200)), ("b.npy", f4([0.0] * 200)), packed=True)
    assert refused(lab, data, "a.npz") == (
        "This file grows to more than is read when it is unpacked. Save a part of it."
    )


@pytest.mark.parametrize("claimed", [10, 100, 10_000])
def test_a_size_of_the_list_that_is_not_the_members(lab: Lab, claimed: int) -> None:
    data = npz(("a.npy", f4(range(100))), packed=True)
    lies = listed_in_zip(data, 24, claimed, 4)  # what it says it unpacks to
    ref, _ = lab.add("a.npz", lies)
    listed = ask(lab, ref, "arrays")
    if claimed == 10_000:  # more than there is: the values end before it says
        assert flat(read(lab, ref, name="a"))[-1] == "99.0"
    else:
        assert listed.status_code == 200
        assert listed.json()["arrays"] == []
        assert ask(lab, ref, name="a").status_code == 404


def test_a_member_that_ends_before_its_header_says(lab: Lab) -> None:
    short = npy("<f4", (1000,), floats(range(10)))
    data = npz(("a.npy", short), packed=True)
    lies = listed_in_zip(data, 24, len(short) + 4 * 990, 4)
    ref, _ = lab.add("a.npz", lies)
    assert [a["name"] for a in ask(lab, ref, "arrays").json()["arrays"]] == ["a"]
    reply = ask(lab, ref, name="a", start=500)
    assert reply.status_code == 422 and reply.json()["detail"] in (CUT, DAMAGED_NPZ)


def test_a_stored_member_that_the_file_is_too_short_for(lab: Lab) -> None:
    data = npz(("a.npy", f4(range(100))))
    for claimed in (10**6, 2**31):
        lies = listed_in_zip(data, 24, claimed, 4)
        lies = listed_in_zip(lies, 20, claimed, 4)  # and what it takes in the zip
        found = ask(lab, lab.add("a.npz", lies)[0], "arrays").json()
        assert found.get("arrays") == [] or found["detail"] == DAMAGED_NPZ


def test_a_stored_member_is_not_read_past_its_own_end(lab: Lab) -> None:
    short = npy("<f4", (1000,), floats(range(10)))
    data = npz(("a.npy", short), ("b.npy", f4(range(2000))))
    # what it unpacks to is said to hold the 1,000 values, what it takes is as it is
    lies = listed_in_zip(data, 24, len(short) + 4 * 990, 4)
    found = listing(lab, lies, "a.npz")
    assert [a.name for a in found.arrays] == ["b"]
    assert found.notes == [f"“a” is left out. {CUT}"]


def plainly_packed(member: bytes) -> bytearray:
    """A .npz with this one member, packed into blocks that hold its bytes as they are,
    so that one of them can be spoilt in a known way."""
    out = io.BytesIO()
    how = zipfile.ZIP_DEFLATED
    with zipfile.ZipFile(out, "w", how, compresslevel=0) as zipped:
        zipped.writestr("a.npy", member)
    return bytearray(out.getvalue())


@pytest.mark.parametrize(
    ("spoilt", "said"), [("block", DAMAGED_NPZ), ("value", ROTTEN)]
)
def test_a_member_that_is_damaged(lab: Lab, spoilt: str, said: str) -> None:
    data = plainly_packed(f4(range(100_000)))
    first = 30 + len("a.npy")  # each block: a byte, its length, and its length again
    second = first + 5 + int.from_bytes(data[first + 1 : first + 3], "little")
    data[second + (3 if spoilt == "block" else 100)] ^= 0x10
    ref, _ = lab.add("a.npz", bytes(data))
    reply = ask(lab, ref, name="a")
    assert (reply.status_code, reply.json()["detail"]) == (422, said)


@pytest.mark.parametrize(
    ("data", "said"),
    [
        (b"", DAMAGED_NPZ),
        (b"PK\x03\x04" + bytes(100), DAMAGED_NPZ),
        (f4([1.0]), DAMAGED_NPZ),
        (npz(("a.npy", f4([1.0])))[:-10], DAMAGED_NPZ),
        (npz(("a.npy", f4([1.0])))[30:], DAMAGED_NPZ),
        (
            listed_in_zip(npz(("a.npy", f4([1.0]))), 8, 1),
            (
                "This .npz file holds “a.npy” encrypted, so it is not read. Save the "
                "arrays again with numpy.savez."
            ),
        ),
        (
            listed_in_zip(npz(("a.npy", f4([1.0]))), 10, 12),
            (
                "This .npz file holds “a.npy” packed in a way that Studio does not read. "
                "Save the arrays again with numpy.savez_compressed."
            ),
        ),
        (npz(("a.npy", f4([1.0])), ("a.npy", f4([2.0]))), TWICE),
    ],
    ids=["empty", "start", "npy", "cut", "headless", "locked", "bzip2", "twice"],
)
def test_a_npz_that_is_not_read(lab: Lab, data: bytes, said: str) -> None:
    detail = refused(lab, data, "a.npz")
    if said == DAMAGED_NPZ and detail != said:  # a member of it, then
        raise AssertionError(detail)
    assert detail == said


@pytest.mark.parametrize("limit", ["_MOST_MEMBERS", "_LARGEST_DIRECTORY"])
def test_a_npz_of_too_many_members(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, limit: str
) -> None:
    # the list of 40 members takes more than 1,000 bytes
    data = npz(*((f"{n}.npy", f4([1.0])) for n in range(40)))
    monkeypatch.setattr(arrayfiles, limit, 39 if limit == "_MOST_MEMBERS" else 1000)
    assert refused(lab, data, "a.npz") == (
        "This .npz file has too many files in it to be read. Save fewer arrays in one "
        "file."
    )


def test_the_time_a_npz_may_take(lab: Lab, monkeypatch: pytest.MonkeyPatch) -> None:
    slow = (
        "Unpacking this file takes too long, so it is not read. Save the array without "
        "packing it, with numpy.save."
    )
    ref, _ = lab.add("a.npz", npz(("a.npy", f4(range(100))), packed=True))
    client = client_of(lab)
    monkeypatch.setattr(arrayfiles, "_TIME_TO_LIST", -1.0)
    reply = ask(lab, ref, "arrays", client=client)
    assert (reply.status_code, reply.json()["detail"]) == (422, slow)
    monkeypatch.setattr(arrayfiles, "_TIME_TO_LIST", 30.0)
    monkeypatch.setattr(arrayfiles, "_TIME_TO_UNPACK", -1.0)
    reply = ask(lab, ref, name="a", client=client)
    assert (reply.status_code, reply.json()["detail"]) == (422, slow)


@pytest.mark.parametrize("packed", [False, True])
def test_more_arrays_than_are_listed(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, packed: bool
) -> None:
    monkeypatch.setattr(arrayfiles, "MOST_LISTED", 3)
    data = npz(*((f"a{n}.npy", f4([n])) for n in range(8)), packed=packed)
    ref, _ = lab.add("a.npz", data)
    client = client_of(lab)
    found = ask(lab, ref, "arrays", client=client).json()
    assert [a["name"] for a in found["arrays"]] == ["a0", "a1", "a2"]
    assert found["more"] == 5
    assert found["notes"] == ["5 more arrays are not listed: a list has at most 3."]
    assert flat(read(lab, ref, name="a7", client=client)) == ["7.0"]
    assert read(lab, ref, name="a7", client=client).array.name == "a7"


def test_a_name_that_is_too_long(lab: Lab) -> None:
    data = npz(("n" * 1001 + ".npy", f4([1.0])), ("m" * 1000 + ".npy", f4([2.0])))
    found = listing(lab, data, "a.npz")
    assert [a.name for a in found.arrays] == ["m" * 1000]
    assert found.notes == [
        "1 arrays are left out, as their names have more than 1,000 characters."
    ]


# Safetensors -----------------------------------------------------------------------

TENSORS = [
    ("BOOL", "bool", b"\x00\x01", ["false", "true"]),
    ("U8", "uint8", b"\x00\xff", ["0", "255"]),
    ("I8", "int8", b"\x80\x7f", ["-128", "127"]),
    ("U16", "uint16", struct.pack("<2H", 1, 65535), ["1", "65535"]),
    ("I16", "int16", struct.pack("<2h", -2, 3), ["-2", "3"]),
    ("U32", "uint32", struct.pack("<2I", 1, 2**32 - 1), ["1", "4294967295"]),
    ("I32", "int32", struct.pack("<2i", -2, 3), ["-2", "3"]),
    ("U64", "uint64", struct.pack("<2Q", 1, 2**64 - 1), ["1", "18446744073709551615"]),
    ("I64", "int64", struct.pack("<2q", -(2**63), 3), ["-9223372036854775808", "3"]),
    ("F16", "float16", struct.pack("<2e", 0.1, -1), ["0.1", "-1.0"]),
    ("BF16", "bfloat16", struct.pack("<2H", 0x3DCD, 0x7F7F), ["0.1", "3.39e+38"]),
    ("F32", "float32", floats([0.1, -1]), ["0.1", "-1.0"]),
    ("F64", "float64", floats([0.1, -1], letter="d"), ["0.1", "-1.0"]),
    ("C64", "complex64", floats([1, 2, 0.1, -3]), ["1.0+2.0j", "0.1-3.0j"]),
]


def test_each_kind_of_safetensors(lab: Lab) -> None:
    data = tensors(
        *((f"t.{form}", form, [2], raw) for form, _, raw, _ in TENSORS),
        metadata={"format": "pt", "note": "µ"},
    )
    ref, _ = lab.add("m.safetensors", data)
    client = client_of(lab)
    found = ask(lab, ref, "arrays", client=client).json()
    assert found["format"] == "safetensors"
    assert found["metadata"] == {"format": "pt", "note": "µ"}
    assert found["notes"] == []
    assert [(a["name"], a["dtype"], a["bytes"]) for a in found["arrays"]] == [
        (f"t.{form}", dtype, len(raw)) for form, dtype, raw, _ in TENSORS
    ]
    for form, _, _, texts in TENSORS:
        assert flat(read(lab, ref, name=f"t.{form}", client=client)) == texts, form
    assert summed(read(lab, ref, name="t.BF16", client=client)).greatest == "3.39e+38"


def test_the_order_is_the_headers(lab: Lab) -> None:
    header = {
        "second": {"dtype": "U8", "shape": [1], "data_offsets": [1, 2]},
        "first": {"dtype": "U8", "shape": [1], "data_offsets": [0, 1]},
        "nothing": {"dtype": "U8", "shape": [0, 3], "data_offsets": [1, 1]},
    }
    ref, _ = lab.add("m.safetensors", tensors_raw(json.dumps(header), b"\x07\x09"))
    client = client_of(lab)
    found = ask(lab, ref, "arrays", client=client).json()
    assert [a["name"] for a in found["arrays"]] == ["second", "first", "nothing"]
    assert flat(read(lab, ref, name="second", client=client)) == ["9"]
    assert read(lab, ref, name="nothing", client=client).values == []


@pytest.mark.parametrize(
    ("form", "dtype", "raw", "shape"),
    [
        ("F8_E4M3", "float8_e4m3", bytes(2), [2]),
        ("F8_E5M2", "float8_e5m2", bytes(2), [2]),
        ("F8_E4M3FNUZ", "float8_e4m3fnuz", bytes(2), [2]),
        ("F4", "float4", bytes(2), [3]),
        ("F6_E2M3FN", "float6_e2m3fn", bytes(3), [4]),
        ("NEW9", "NEW9", bytes(5), [2]),
        ("FLOAT32", "FLOAT32", bytes(8), [2]),
    ],
)
def test_kinds_of_safetensors_that_are_listed_and_refused(
    lab: Lab, form: str, dtype: str, raw: bytes, shape: list[int]
) -> None:
    data = tensors(("w", form, shape, raw), ("ok", "F32", [1], floats([1])))
    ref, _ = lab.add("m.safetensors", data)
    client = client_of(lab)
    found = ask(lab, ref, "arrays", client=client).json()
    assert (found["arrays"][0]["dtype"], found["arrays"][0]["bytes"]) == (
        dtype,
        len(raw),
    )
    reply = ask(lab, ref, name="w", client=client)
    said = (
        f"Studio does not show the values of {dtype} yet. Save the array as float32 "
        "to see them."
    )
    if dtype == form:  # one that it does not know, named as the file names it
        said = (
            f"Studio does not know the type “{form}” that this file gives the array, so "
            "it does not show its values. Write the file with one of the types of "
            "Safetensors, as F32."
        )
    assert (reply.status_code, reply.json()["detail"]) == (422, said)
    assert flat(read(lab, ref, name="ok", client=client)) == ["1.0"]


@pytest.mark.parametrize(
    ("data", "said"),
    [
        (told((0, 4), (2, 6)), MISPLACED),  # over one another
        (told((0, 8), (2, 6), shape=4), MISPLACED),
        (told((4, 8), (3, 7)), MISPLACED),
        (told((0, 4), (6, 10)), MISPLACED),  # past the end
        (told((4, 0)), MISPLACED),
        (  # of a kind whose length cannot be checked
            tensors_raw(
                '{"w": {"dtype": "NEW9", "shape": [1], "data_offsets": [4, 0]}}',
                bytes(8),
            ),
            MISPLACED,
        ),
        (told((0, 3)), MISPLACED),  # shorter than its shape
        (told((0, 5)), MISPLACED),
        (tensors(("w", "F32", [2], bytes(4))), MISPLACED),
        (tensors(("w", "F4", [3], bytes(1))), MISPLACED),
        (tensors(("w", "F32", [1 << 62, 1 << 62], bytes(4))), MISPLACED),
        (told((-1, 3)), DAMAGED_TENSORS),
        (told((0, 4), data=2), MISPLACED),
        (b"", DAMAGED_TENSORS),
        (bytes(7), DAMAGED_TENSORS),
        (struct.pack("<Q", 100) + b"{}", DAMAGED_TENSORS),
        (tensors_raw("{"), DAMAGED_TENSORS),
        (tensors_raw("[]"), DAMAGED_TENSORS),
        (tensors_raw(b'{"\xff": 1}'), DAMAGED_TENSORS),
        (tensors_raw("[" * 100_000 + "]" * 100_000), DAMAGED_TENSORS),
        (tensors_raw('{"w": 1}'), DAMAGED_TENSORS),
        (tensors_raw('{"w": {}}'), DAMAGED_TENSORS),
        (
            tensors_raw('{"w": {"dtype": 1, "shape": [], "data_offsets": [0, 0]}}'),
            DAMAGED_TENSORS,
        ),
        (
            tensors_raw('{"w": {"dtype": "U8", "shape": [-1], "data_offsets": [0,0]}}'),
            DAMAGED_TENSORS,
        ),
        (
            tensors_raw(
                '{"w": {"dtype": "U8", "shape": [1.0], "data_offsets": [0,0]}}'
            ),
            DAMAGED_TENSORS,
        ),
        (
            tensors_raw('{"w": {"dtype": "U8", "shape": [0], "data_offsets": [0]}}'),
            DAMAGED_TENSORS,
        ),
        (
            tensors_raw(
                '{"w": {"dtype": "U8", "shape": [0], "data_offsets": [0,0,0]}}'
            ),
            DAMAGED_TENSORS,
        ),
        (
            tensors_raw(
                '{"w": {"dtype": "U8", "shape": [0], "data_offsets": [0, 0]}, '
                '"w": {"dtype": "U8", "shape": [0], "data_offsets": [0, 0]}}'
            ),
            TWICE,
        ),
        (tensors_raw('{"__metadata__": {"a": "1", "a": "2"}}'), TWICE),
        (
            tensors_raw(
                '{"\\ud800": {"dtype": "U8", "shape": [0], "data_offsets": [0, 0]}, '
                '"?": {"dtype": "U8", "shape": [0], "data_offsets": [0, 0]}}'
            ),
            TWICE,
        ),
    ],
)
def test_safetensors_that_lie(lab: Lab, data: bytes, said: str) -> None:
    assert refused(lab, data, "m.safetensors") == said


def test_a_header_of_safetensors_that_is_too_long(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    header = '{"__metadata__": {"a": "' + "x" * 100 + '"}}'
    monkeypatch.setattr(arrayfiles, "_LONGEST_JSON", len(header) - 5)
    assert "is longer than" in refused(lab, tensors_raw(header), "m.safetensors")


@pytest.mark.parametrize(
    "header",
    [
        # more arrays, more lists and more numbers than arrays would have
        json.dumps(
            {
                f"t{n}": {"dtype": "U8", "shape": [0], "data_offsets": [0, 0]}
                for n in range(11)
            }
        ),
        '{"__metadata__": {"a": [' + "[], " * 40 + "[]]}}",
        '{"__metadata__": {"a": [' + "1, " * 130 + "1]}}",
    ],
)
def test_a_header_of_safetensors_that_holds_too_much(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, header: str
) -> None:
    monkeypatch.setattr(arrayfiles, "_MOST_TENSORS", 10)
    assert refused(lab, tensors_raw(header), "m.safetensors") == (
        "The header of this file holds too much to be read. Write the arrays in "
        "several files."
    )


def test_metadata_is_bounded(lab: Lab) -> None:
    metadata: dict[str, Any] = {f"k{n}": "v" for n in range(199)}
    metadata["long"] = "x" * 4001
    metadata["k" * 201] = "v"
    metadata["number"] = 3
    metadata["fits"] = "y" * 4000
    metadata["one too many"] = "z"
    found = listing(lab, tensors(metadata=metadata), "m.safetensors")
    assert len(found.metadata) == 200
    assert found.metadata["fits"] == "y" * 4000
    assert {"long", "k" * 201, "number", "one too many"}.isdisjoint(found.metadata)
    assert found.notes == [
        "Some of the metadata is not shown: there is too much of it."
    ]
    much = {f"k{n}": "y" * 4000 for n in range(30)}
    found = listing(lab, tensors(metadata=much), "m.safetensors")
    assert sum(len(k) + len(v) for k, v in found.metadata.items()) <= 1 << 16
    assert len(found.metadata) == 16
    assert listing(lab, tensors(metadata="a"), "m.safetensors").metadata == {}


def test_half_a_character_in_the_header(lab: Lab) -> None:
    header = (
        '{"__metadata__": {"\\ud800": "\\udfff"}, '
        '"\\ud800": {"dtype": "U8", "shape": [0], "data_offsets": [0, 0]}}'
    )
    found = listing(lab, tensors_raw(header), "m.safetensors")
    assert (found.metadata, found.arrays[0].name) == ({"?": "?"}, "?")


def test_more_tensors_than_are_listed(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(arrayfiles, "MOST_LISTED", 3)
    data = tensors(*((f"t{n}", "U8", [1], bytes([n])) for n in range(8)))
    ref, _ = lab.add("m.safetensors", data)
    client = client_of(lab)
    found = ask(lab, ref, "arrays", client=client).json()
    assert ([a["name"] for a in found["arrays"]], found["more"]) == (
        ["t0", "t1", "t2"],
        5,
    )
    assert flat(read(lab, ref, name="t7", client=client)) == ["7"]


# The summary -----------------------------------------------------------------------


def doubles(values: list[float]) -> bytes:
    return npy("<f8", (len(values),), floats(values, letter="d"))


@pytest.mark.parametrize(
    "values",
    [
        [1e9 + n * 1e-3 for n in range(1000)],
        [1e16, 1.0, -1e16],
        [1e16] + [1.0] * 200 + [-1e16],
        [1e300, -1e300, 3e299, 7.0],
        [1.7e308, 1.7e308, 1.6e308],
        [-1.7e308, 1.7e308, 1.0],
        [1e-300, 2e-300, 4e-300],
        [5e-324, 1e-323, 0.0],
        [1e100, 1.5e100, 2e100],
        [3.25] * 100,
        [0.1] * 100,
        [math.nan, math.inf, -math.inf, 0.0, -0.0, 2.0],
        [math.nan, math.inf],
        [math.inf, math.inf, 1.0, 2.0],
    ],
)
@pytest.mark.parametrize("piece", [1 << 16, 7])
def test_the_summary_of_large_and_small_numbers(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, values: list[float], piece: int
) -> None:
    monkeypatch.setattr(arrayfiles, "_PIECE", piece)
    check_summary(
        summed(got(lab, doubles(values))), values, write=lambda v: repr(float(v))
    )


@pytest.mark.parametrize(
    ("order", "code", "letter"),
    [
        ("<", "f4", "f"),
        (">", "f8", "d"),
        ("<", "f2", "e"),
        (">", "i4", "i"),
        ("<", "i8", "q"),
        ("<", "i2", "h"),
    ],
)
def test_the_summary_of_a_long_array(
    lab: Lab, order: str, code: str, letter: str
) -> None:
    pick = random.Random(11)
    count = 150_000  # three pieces
    if code[0] == "f":
        values: list[Any] = [pick.gauss(1000, 3) for _ in range(count)]
        values[70_000] = math.nan
        values[140_000] = -math.inf
    else:
        values = [pick.randrange(-1000, 30_000) for _ in range(count)]
    raw = struct.pack(f"{order}{count}{letter}", *values)
    held = list(struct.unpack(f"{order}{count}{letter}", raw))
    found = summed(got(lab, npy(order + code, (count,), raw)))
    finite = [v for v in held if math.isfinite(v)]
    assert (found.nan, found.infinite) == ((1, 1) if code[0] == "f" else (0, 0))
    assert found.zero == held.count(0)
    mean = sum(map(Fraction, finite), Fraction()) / len(finite)
    variance = sum(((Fraction(v) - mean) ** 2 for v in finite), Fraction()) / len(
        finite
    )
    assert found.mean is not None and found.spread is not None
    assert math.isclose(found.mean, mean, rel_tol=1e-13)
    assert math.isclose(found.spread, math.sqrt(variance), rel_tol=1e-9)
    low, high = min(finite), max(finite)
    assert float(found.least or "") == pytest.approx(low, rel=1e-3)
    assert float(found.greatest or "") == pytest.approx(high, rel=1e-3)
    bins = [0] * 40
    width = (high - low) / 40
    for value in finite:
        bins[min(int((value - low) / width), 39)] += 1
    assert sum(found.bins) == len(finite)
    assert sum(abs(a - b) for a, b in zip(found.bins, bins, strict=True)) <= 2


def test_integers_past_what_a_float_holds(lab: Lab) -> None:
    values = [2**62 + 1, 2**62 + 3, 2**62 + 5, 2**62 + 7]
    data = npy("<i8", (4,), struct.pack("<4q", *values))
    found = summed(got(lab, data))
    assert (found.least, found.greatest) == (str(values[0]), str(values[-1]))
    assert (found.mean, found.spread) == (float(2**62 + 4), math.sqrt(5))
    assert found.bins[0] == found.bins[13] == found.bins[26] == found.bins[39] == 1


def test_bins_of_integers_are_exact(lab: Lab) -> None:
    # 0 to 120 in 40 parts of 3: each edge belongs to the part that it begins
    for code, letter in (("i4", "i"), ("u1", "B")):
        data = npy("<" + code, (121,), struct.pack(f"<121{letter}", *range(121)))
        assert summed(got(lab, data)).bins == [3] * 39 + [4]


def test_an_array_of_too_many_values_has_no_summary(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert arrayfiles.MOST_SUMMED == 250_000_000
    monkeypatch.setattr(arrayfiles, "MOST_SUMMED", 5)
    assert summed(got(lab, f4(range(5)))).mean == 2.0
    found = got(lab, f4(range(6)))
    assert (found.summary, flat(found)[-1]) == (None, "5.0")
    assert (found.why_no_summary, found.notes) == (TOO_MANY, [])


# What is remembered, and the file --------------------------------------------------


def counted(monkeypatch: pytest.MonkeyPatch, owner: Any, name: str) -> list[Any]:
    calls: list[Any] = []
    real = getattr(owner, name)

    def noted(*args: Any) -> Any:
        calls.append(args)
        return real(*args)

    monkeypatch.setattr(owner, name, noted)
    return calls


def test_a_file_is_hashed_and_summed_once(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    hashed = counted(monkeypatch, arrays_api, "_hashed")
    indexed = counted(monkeypatch, arrayfiles, "index")
    summed_up = counted(monkeypatch, arrayfiles, "summary")
    ref, file = lab.add("a.npy", f4(range(100_000), (1000, 100)))
    client = client_of(lab)
    ask(lab, ref, "arrays", client=client)
    first = read(lab, ref, client=client)
    asked = counted(monkeypatch, arrayfiles._Stored, "at")
    again = read(lab, ref, client=client, start=900, left=90, across=5, limit=3)
    assert again.values[0][0] == "90090.0"
    assert (len(hashed), len(indexed), len(summed_up)) == (1, 1, 1)
    assert sum(args[2] for args in asked) <= 3 * 5 * 4 + 3 * 95 * 4  # its own bytes
    assert again.summary == first.summary
    assert again.ref == first.ref
    # another version of the file is read anew
    file.write_bytes(f4(range(7)))
    new = read(lab, ref, client=client)
    assert (new.array.shape, summed(new).greatest) == ([7], "6.0")
    assert (len(hashed), len(indexed), len(summed_up)) == (2, 2, 2)
    assert new.ref.uri != first.ref.uri
    assert new.notes == [CHANGED]
    assert read(lab, str(first.ref.uri), client=client).state == "stale"


def test_a_packed_member_is_unpacked_as_far_as_it_is_needed(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    pick = random.Random(1)
    data = npz(("a.npy", f4(pick.random() for _ in range(2_000_000))), packed=True)
    ref, _ = lab.add("a.npz", data)
    client = client_of(lab)
    read(lab, ref, name="a", client=client)
    taken: list[int] = []
    real = arrayfiles._Unpacked._read

    def noted(self: Any, count: int) -> bytes:
        part = real(self, count)
        taken.append(len(part))
        return part

    monkeypatch.setattr(arrayfiles._Unpacked, "_read", noted)
    assert len(read(lab, ref, name="a", client=client, limit=10).values) == 10
    header = 128  # which is passed to get to the values
    assert sum(taken) == header + 40
    taken.clear()
    read(lab, ref, name="a", client=client, start=1_000_000, limit=10)
    assert sum(taken) == header + 4_000_040


def test_only_a_few_files_are_remembered(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    indexed = counted(monkeypatch, arrayfiles, "index")
    refs = [lab.add("a.npy", f4([n]))[0] for n in range(5)]
    client = client_of(lab)
    for ref in [*refs, refs[4], refs[1]]:
        ask(lab, ref, "arrays", client=client)
    assert len(indexed) == 5
    ask(lab, refs[0], "arrays", client=client)
    assert len(indexed) == 6


def test_the_arrays_of_the_last_files_are_bounded(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(arrays_api, "_MOST_KEPT", 5)
    indexed = counted(monkeypatch, arrayfiles, "index")
    data = npz(*((f"{n}.npy", f4([1.0])) for n in range(3)))
    one, _ = lab.add("a.npz", data)
    other, _ = lab.add("b.npz", data + b" ")  # of another size
    client = client_of(lab)
    for ref in (one, other, other, one):
        ask(lab, ref, "arrays", client=client)
    assert len(indexed) == 3


def test_a_refused_file_is_not_remembered(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    indexed = counted(monkeypatch, arrayfiles, "index")
    ref, _ = lab.add("a.npy", b"nonsense")
    client = client_of(lab)
    for _ in range(2):
        assert ask(lab, ref, "arrays", client=client).status_code == 422
    assert len(indexed) == 2


def then_change(
    monkeypatch: pytest.MonkeyPatch,
    owner: Any,
    name: str,
    file: Path,
    times: int,
    new: Callable[[], bytes],
) -> list[None]:
    """After each of the first ``times`` calls of ``name``, the file is written over."""
    calls: list[None] = []
    real = getattr(owner, name)

    def changed(*args: Any) -> Any:
        found = real(*args)
        calls.append(None)
        if len(calls) <= times:
            file.write_bytes(new())
        return found

    monkeypatch.setattr(owner, name, changed)
    return calls


@pytest.mark.parametrize(
    ("owner", "name"),
    [
        (arrays_api, "_hashed"),
        (arrayfiles, "index"),
        (arrayfiles, "summary"),
        (arrayfiles, "window"),
    ],
)
def test_a_file_that_changes_while_it_is_read(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, owner: Any, name: str
) -> None:
    ref, file = lab.add("a.npy", f4(range(4)))
    sizes = iter(range(5, 20))
    then_change(monkeypatch, owner, name, file, 1, lambda: f4(range(next(sizes))))
    client = client_of(lab)
    found = read(lab, ref, client=client)
    assert (found.array.shape, summed(found).greatest) == ([5], "4.0")
    assert flat(found) == ["0.0", "1.0", "2.0", "3.0", "4.0"]
    assert found.ref.uri.endswith(sha256(file.read_bytes()))
    monkeypatch.undo()
    assert read(lab, ref, client=client).summary == found.summary


def test_nothing_is_said_of_a_shape_that_the_file_no_longer_has(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    ref, file = lab.add("a.npy", f4(range(8), (2, 2, 2)))
    longer = f4(range(24), (6, 2, 2))
    then_change(monkeypatch, arrayfiles, "index", file, 1, lambda: longer)
    # a place that the file did not have as it was opened, and has now
    assert read(lab, ref, at="5").values == [["20.0", "21.0"], ["22.0", "23.0"]]


def test_a_file_that_changes_every_time(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    ref, file = lab.add("a.npy", f4(range(4)))
    sizes = iter(range(5, 20))
    calls = then_change(
        monkeypatch, arrays_api, "_hashed", file, 9, lambda: f4(range(next(sizes)))
    )
    reply = ask(lab, ref, "arrays")
    assert (reply.status_code, reply.json()["detail"]) == (503, CHANGING)
    assert len(calls) == 3


def test_a_file_that_is_cut_under_its_reader_is_not_called_damaged(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    ref, file = lab.add("a.npy", f4(range(1000)))
    client = client_of(lab)
    assert ask(lab, ref, "arrays", client=client).status_code == 200
    real = arrayfiles.window

    cuts: list[None] = []

    def cut(*args: Any) -> Any:
        if not cuts:
            cuts.append(None)
            file.write_bytes(f4(range(2)))
        return real(*args)

    monkeypatch.setattr(arrayfiles, "window", cut)
    reply = ask(lab, ref, client=client)
    assert reply.status_code == 200, reply.text
    assert reply.json()["array"]["shape"] == [2]


def test_the_limit_of_a_file(lab: Lab, monkeypatch: pytest.MonkeyPatch) -> None:
    assert arrayfiles.MAX_BYTES == 4 * 1024**3
    monkeypatch.setattr(arrayfiles, "MAX_BYTES", 100)
    detail = refused(lab, f4([1.0] * 20), route="arrays")
    assert detail.startswith("The file has 208 bytes, more than the 100 ")


def test_a_file_outside_the_folder_and_who_may_see_it(lab: Lab) -> None:
    ref, _ = lab.add("a.npy", f4([1.0]), outside=True)
    for actor in (PERSON, LOCAL):
        assert ask(lab, ref, actor=actor).status_code == 200
    for route in ("arrays", "array"):
        reply = ask(lab, ref, route, actor=AGENT)
        assert (reply.status_code, reply.json()) == (404, MISSING)


def test_a_hard_link_is_not_read(lab: Lab) -> None:
    ref, file = lab.add("a.npy", f4([1.0]))
    os.link(file, lab.tmp / "another.npy")
    reply = ask(lab, ref, "arrays")
    assert reply.status_code == 422 and "hard link" in reply.json()["detail"]


@pytest.mark.skipif(sys.platform == "win32", reason="no named pipes of this kind")
def test_a_pipe_in_the_place_of_the_file_is_not_waited_for(lab: Lab) -> None:
    ref, file = lab.add("a.npy", f4([1.0]))
    file.unlink()
    os.mkfifo(file)
    for route in ("arrays", "array"):
        reply = ask(lab, ref, route)
        assert (reply.status_code, reply.json()) == (404, MISSING)


def test_what_is_not_there_or_not_the_right_thing(lab: Lab) -> None:
    for route in ("arrays", "array"):
        for ref, status, said in [
            (lab.record("hp"), 422, "This is not a file"),
            (lab.add("a.csv", b"a\n1\n")[0], 422, "Arrays are shown from .npy, .npz"),
            (f"isd://{lab.uuid}/artifact/999", 404, ""),
            ("nonsense", 422, ""),
        ]:
            reply = ask(lab, ref, route)
            assert reply.status_code == status, (ref, reply.text)
            assert said in str(reply.json()["detail"]), ref
    ref, file = lab.add("gone.npy", f4([1.0]))
    file.unlink()
    reply = ask(lab, ref, "arrays")
    assert (reply.status_code, reply.json()) == (404, MISSING)


def test_the_suffix_may_be_in_capitals(lab: Lab) -> None:
    assert listing(lab, f4([1.0]), "A.NPY").format == "npy"


def test_who_may_ask(private_data_directory: Path) -> None:
    projects = Projects(private_data_directory, port=4100, detector=no_hazard)
    try:
        studio = Studio(projects)
        project = projects.get(studio.number)
        file = project.folder / "a.npy"
        file.write_bytes(f4([1.0]))
        _, (artifact,) = Content(projects).save_experiment(
            studio.number, 1, "e", [("a", "report", file)], actor=LOCAL
        )
        client = TestClient(studio.app)
        query = {"ref": f"isd://{studio.uuid}/artifact/{artifact}"}
        for route in ("arrays", "array"):
            path = f"/workspace/projects/{studio.number}/{route}"

            def asked(credential: str, path: str = path) -> int:
                reply = client.get(path, params=query, headers=bearer(credential))
                return reply.status_code

            # reading rights are enough for the person and ``local``
            assert [asked(SERVICE), asked(DESKTOP)] == [200, 200]
            # and no session's token opens it, of this project or of another
            assert [asked(studio.token("s1")), asked(studio.token("s2"))] == [401, 401]
    finally:
        projects.close()


# The summary that is not waited for ------------------------------------------------


def test_values_do_not_wait_for_a_summary(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    made = counted(monkeypatch, arrayfiles, "summary")
    ref, _ = lab.add("a.npy", f4(range(6), (2, 3)))
    client = client_of(lab)
    first = read(lab, ref, client=client, summary=0)
    assert (first.summary, first.summarized, first.notes) == (None, False, [])
    assert first.why_no_summary is None  # still to be asked for
    assert first.values == [["0.0", "1.0", "2.0"], ["3.0", "4.0", "5.0"]]
    # nor does a window that is refused make one
    assert ask(lab, ref, client=client, at="1").status_code == 422
    assert made == []
    full = read(lab, ref, client=client, limit=1, across=1)
    assert (full.summarized, summed(full).mean, len(made)) == (True, 2.5, 1)
    assert full.why_no_summary is None
    again = read(lab, ref, client=client, summary=0)
    assert (again.summarized, again.summary, len(made)) == (True, full.summary, 1)
    for flag, status in [
        ("false", 200),
        ("true", 200),
        ("1", 200),
        ("2", 422),
        ("", 422),
    ]:
        assert ask(lab, ref, client=client, summary=flag).status_code == status, flag


@pytest.mark.parametrize(
    ("data", "why"),
    [
        (npy([("a", "<f4")], (2,), bytes(8)), OF_RECORDS),
        (npy("<U1", (2,), bytes(8)), OF_TEXT),
        (npy("<c8", (2,), bytes(16)), OF_COMPLEX),
        (f4(range(6)), TOO_MANY),
    ],
    ids=["record", "text", "complex", "too many"],
)
def test_where_there_is_no_summary_there_is_none_to_wait_for(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, data: bytes, why: str
) -> None:
    monkeypatch.setattr(arrayfiles, "MOST_SUMMED", 5)
    ref, file = lab.add("a.npy", data)
    client = client_of(lab)
    without = read(lab, ref, client=client, summary=0)
    for asked in (without, read(lab, ref, client=client)):
        assert (asked.summary, asked.summarized) == (None, True)
        assert (asked.why_no_summary, asked.notes) == (why, [])
    # what is to be said of the file stands apart from it
    file.write_bytes(data[:-1] + bytes([data[-1] ^ 1]))
    changed = read(lab, ref, client=client)
    assert (changed.why_no_summary, changed.notes) == (why, [CHANGED])
    objects = npy("|O", (1,), b"x")
    assert refused(lab, objects, route="array", summary=0) == OBJECTS


def test_a_summary_belongs_to_one_array_of_one_version(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    made = counted(monkeypatch, arrayfiles, "summary")
    ref, file = lab.add("a.npz", npz(("a.npy", f4([1, 2])), ("b.npy", f4([5]))))
    client = client_of(lab)
    assert summed(read(lab, ref, client=client, name="a")).greatest == "2.0"
    other = read(lab, ref, client=client, name="b", summary=0)
    assert (other.summary, other.summarized) == (None, False)
    assert summed(read(lab, ref, client=client, name="b")).greatest == "5.0"
    # it is kept where more files are asked for than are remembered
    indexed = counted(monkeypatch, arrayfiles, "index")
    for n in range(4):
        ask(lab, lab.add("x.npy", f4([n]))[0], "arrays", client=client)
    back = read(lab, ref, client=client, name="a", summary=0)
    assert (back.summarized, summed(back).greatest) == (True, "2.0")
    assert (len(indexed), len(made)) == (5, 2)  # read again, and not summed again
    file.write_bytes(npz(("a.npy", f4([1, 9])), ("b.npy", f4([5]))))
    new = read(lab, ref, client=client, name="a", summary=0)
    assert (new.summary, new.summarized) == (None, False)


def test_the_summaries_that_are_remembered_are_bounded(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(arrays_api, "_MOST_SUMMARIES", 2)
    one, two, three = (lab.add("a.npy", f4([n]))[0] for n in range(3))
    client = client_of(lab)

    def known(ref: str) -> bool:
        return read(lab, ref, client=client, summary=0).summarized

    read(lab, one, client=client)
    read(lab, two, client=client)
    assert known(one)  # asked for again, so the other is the older one
    read(lab, three, client=client)
    assert [known(one), known(three), known(two)] == [True, True, False]


class _Clock:
    """A clock that goes on by four thousandths of a second each time it is read."""

    def __init__(self) -> None:
        self.now = 0.0
        self.pauses: list[float] = []

    def monotonic(self) -> float:
        self.now += 0.004
        return self.now

    def sleep(self, seconds: float) -> None:
        self.pauses.append(seconds)


@pytest.mark.parametrize(
    # of one byte: once to count, and once for where the ends stand
    ("code", "letter", "passes"),
    [("f4", "f", 2), ("i4", "i", 2), ("u1", "B", 2)],
)
def test_a_summary_stands_still_as_it_goes(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, code: str, letter: str, passes: int
) -> None:
    monkeypatch.setattr(arrayfiles, "_PIECE", 10)
    order = "|" if code == "u1" else "<"
    data = npy(order + code, (240,), struct.pack(f"<240{letter}", *range(240)))
    ref, _ = lab.add("a.npy", data)
    clock = _Clock()
    monkeypatch.setattr(arrayfiles, "time", clock)
    assert summed(read(lab, ref)).greatest in ("239", "239.0")
    # the clock is read once for a piece, and 10 thousandths have gone at every third:
    # 24 pieces make 8 pauses, in each pass
    assert clock.pauses == [0.001] * (8 * passes)


def all_large(monkeypatch: pytest.MonkeyPatch) -> None:
    """Every summary of an array that holds a value waits for the place of large ones."""
    monkeypatch.setattr(arrays_api, "_SMALL", 0)


def held_summaries(
    monkeypatch: pytest.MonkeyPatch, *sizes: int
) -> tuple[dict[int, threading.Event], list[int]]:
    """A summary of an array of one of ``sizes`` values waits for the event of that
    size. The second says of which sizes a summary was begun."""
    gates = {size: threading.Event() for size in sizes}
    begun: list[int] = []
    real = arrayfiles.summary

    def held(stream: Any, size: int, one: arrayfiles.Entry) -> Any:
        begun.append(one.size)
        if one.size in gates:
            assert gates[one.size].wait(20)
        return real(stream, size, one)

    monkeypatch.setattr(arrayfiles, "summary", held)
    return gates, begun


def asking(
    lab: Lab, client: TestClient, ref: str, replies: list[Any]
) -> threading.Thread:
    def run() -> None:
        replies.append(ask(lab, ref, client=client).json())

    thread = threading.Thread(target=run)
    thread.start()
    return thread


def service(lab: Lab) -> FastAPI:
    app = FastAPI()
    app.include_router(arrays_router(lab.projects, lambda: Reader(PERSON)))
    app.get("/other")(lambda: None)
    return app


def test_values_come_while_summaries_are_made(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    one, two, other, made = (lab.add("a.npy", f4(range(n)))[0] for n in range(1, 5))
    all_large(monkeypatch)
    gates, begun = held_summaries(monkeypatch, 1, 2)
    done: list[Any] = []
    with TestClient(service(lab)) as client:
        before = read(lab, made, client=client)
        asked = [asking(lab, client, one, done)]
        try:
            until(lambda: len(begun) == 2)
            asked.append(asking(lab, client, two, done))
            time.sleep(0.5)
            assert len(begun) == 2  # one large summary is made at a time
            for ref in (one, two, other):
                found = read(lab, ref, client=client, summary=0)
                assert found.values and (found.summary, found.summarized) == (
                    None,
                    False,
                )
            assert ask(lab, one, "arrays", client=client).status_code == 200
            # one that is made already is not queued behind those being made
            assert read(lab, made, client=client).summary == before.summary
            assert client.get("/other").status_code == 200
            assert done == []
        finally:
            for gate in gates.values():
                gate.set()
            for thread in asked:
                thread.join(20)
    assert [reply["summarized"] for reply in done] == [True] * 2
    assert sorted(reply["summary"]["greatest"] for reply in done) == ["0.0", "1.0"]


def test_a_summary_asked_for_twice_at_once_is_made_once(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    ref, _ = lab.add("a.npy", f4([7]))
    all_large(monkeypatch)
    gates, begun = held_summaries(monkeypatch, 1)
    looked = counted(monkeypatch, arrayfiles, "unsummed")
    done: list[Any] = []
    with TestClient(service(lab)) as client:
        asked = [asking(lab, client, ref, done)]
        try:
            until(lambda: begun == [1])
            so_far = len(looked)
            asked.append(asking(lab, client, ref, done))
            until(lambda: len(looked) > so_far)
            time.sleep(0.5)
            assert begun == [1]
        finally:
            gates[1].set()
            for thread in asked:
                thread.join(20)
    assert begun == [1]
    assert [reply["summary"]["greatest"] for reply in done] == ["7.0", "7.0"]


def test_one_that_waited_for_another_does_not_wait_for_a_place(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    one, two = (lab.add("a.npy", f4(range(n)))[0] for n in (1, 2))
    all_large(monkeypatch)
    gates, begun = held_summaries(monkeypatch, 1, 2)
    firsts: list[Any] = []
    others: list[Any] = []
    with TestClient(service(lab)) as client:
        asked = [asking(lab, client, one, firsts)]
        try:
            until(lambda: begun == [1])
            asked.append(asking(lab, client, two, others))  # waits for the place
            time.sleep(0.5)
            asked.append(asking(lab, client, one, firsts))  # waits for the first
            time.sleep(0.5)
            gates[1].set()
            # the one that stood behind is not behind the other summary too
            until(lambda: begun == [1, 2] and len(firsts) == 2)
            assert others == []
        finally:
            for gate in gates.values():
                gate.set()
            for thread in asked:
                thread.join(20)
    assert len(others) == 1


def test_those_who_wait_for_a_summary_of_a_file_that_is_replaced(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    ref, file = lab.add("a.npy", f4([1, 1, 1]))
    new = f4([9, 9, 9, 9])
    all_large(monkeypatch)
    gates, begun = held_summaries(monkeypatch, 3)
    done: list[Any] = []
    with TestClient(service(lab)) as client:
        asked = [asking(lab, client, ref, done)]
        try:
            until(lambda: begun == [3])
            asked.append(asking(lab, client, ref, done))  # waits for the first
            time.sleep(0.5)
            file.with_name("new").write_bytes(new)
            os.replace(file.with_name("new"), file)
            asked.append(asking(lab, client, ref, done))  # asks of the new version
            time.sleep(0.5)
        finally:
            gates[3].set()
            for thread in asked:
                thread.join(20)
    assert begun == [3, 4]  # the new version's is made once, for all three
    assert len(done) == 3
    for reply in done:
        assert (reply["array"]["shape"], reply["summary"]["greatest"]) == ([4], "9.0")
        assert reply["ref"]["uri"].endswith(sha256(new))


# A large summary, a small one and one that is cancelled ----------------------------


def test_a_small_summary_does_not_wait_behind_a_large_one(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    sizes = (arrays_api._SMALL, arrays_api._SMALL_MEMBER, arrays_api.SUMMED_AT_ONCE)
    assert sizes == (1 << 20, 16 << 20, 1)
    monkeypatch.setattr(arrays_api, "_SMALL", 12)
    monkeypatch.setattr(arrays_api, "_SMALL_MEMBER", 200)
    large, larger, small = (lab.add("a.npy", f4(range(n)))[0] for n in (13, 14, 12))
    # of few values, in a member of a .npz that has more to read for its checksum
    long = npy("<f4", (3,), floats([1, 2, 3]) + bytes(100))
    held = [lab.add("a.npz", npz(("a.npy", long), packed=p))[0] for p in (False, True)]
    gates, begun = held_summaries(monkeypatch, 13, 14)
    done: list[Any] = []
    waiting: list[Any] = []
    at_once: list[Any] = []

    def member(ref: str) -> None:
        waiting.append(ask(lab, ref, client=client, name="a").json())

    with TestClient(service(lab)) as client:
        asked = [asking(lab, client, large, done)]
        try:
            until(lambda: begun == [13])
            asked.append(asking(lab, client, larger, done))
            asked += [threading.Thread(target=member, args=(ref,)) for ref in held]
            for thread in asked[1:]:
                if thread.ident is None:
                    thread.start()
            asked.append(asking(lab, client, small, at_once))
            until(lambda: len(at_once) == 1)  # made in the place of its window
            time.sleep(0.5)
            assert (begun, done, waiting) == ([13, 12], [], [])
        finally:
            for gate in gates.values():
                gate.set()
            for thread in asked:
                thread.join(20)
    assert at_once[0]["summary"]["greatest"] == "11.0"
    assert [reply["summary"]["greatest"] for reply in waiting] == ["3.0", "3.0"]
    assert len(done) == 2


def asgi_request(
    app: FastAPI,
    lab: Lab,
    ref: str,
    route: str,
    sent: list[Any],
    gone: asyncio.Event | None = None,
    **query: Any,
) -> "asyncio.Task[None]":
    """The request as a server runs it: a task, which the server can cancel, and whose
    caller hangs up where ``gone`` is set."""
    path = f"/workspace/projects/{lab.number}/{route}"
    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": "GET",
        "scheme": "http",
        "path": path,
        "raw_path": path.encode(),
        "query_string": urlencode({"ref": ref, **query}).encode(),
        "headers": [],
        "client": ("127.0.0.1", 1),
        "server": ("127.0.0.1", 2),
        "root_path": "",
    }
    messages = [{"type": "http.request", "body": b"", "more_body": False}]

    async def receive() -> Any:
        if gone is not None and gone.is_set():
            return {"type": "http.disconnect"}
        if messages:
            return messages.pop()
        return await asyncio.Future()  # the caller stays on the line

    async def send(message: Any) -> None:
        sent.append(message)

    return asyncio.ensure_future(app(scope, receive, send))


WHERE = ["summing", "a large one", "hashing", "unpacking"]
WHERE += ["cells", "large cells", "cells of a packed member"]


@pytest.mark.parametrize("where", WHERE)
def test_a_thread_ends_with_its_cancelled_request(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, where: str
) -> None:
    """The server cancels what is under way when the service ends. A thread does not end
    by that, and the process would wait for it."""
    reached, go, over = threading.Event(), threading.Event(), threading.Event()
    steps: list[None] = []
    ended: list[type[BaseException]] = []

    def step() -> None:  # the third one waits until the request is cancelled
        steps.append(None)
        if len(steps) == 3:
            reached.set()
            assert go.wait(20)

    def stepping(owner: Any, name: str) -> None:
        real = getattr(owner, name)

        def one(*args: Any) -> Any:
            step()
            return real(*args)

        monkeypatch.setattr(owner, name, one)

    real_read = arrays_api._read

    def noted(*args: Any) -> Any:
        try:
            found = real_read(*args)
        except (arrays_api._ToBeSummed, arrays_api._ToBeDrawn):
            raise  # which goes on in another thread
        except BaseException as exc:
            ended.append(type(exc))
            over.set()
            raise
        over.set()
        return found

    monkeypatch.setattr(arrays_api, "_read", noted)
    route = "array"
    query: dict[str, Any] = {}
    if where == "hashing":
        route = "arrays"
        monkeypatch.setattr(arrays_api, "_STEP", 16)
        real_hash = hashlib.sha256

        class Slowly:
            def __init__(self) -> None:
                self.digest = real_hash()
                self.hexdigest = self.digest.hexdigest

            def update(self, data: bytes) -> None:
                step()
                self.digest.update(data)

        monkeypatch.setattr(arrays_api, "hashlib", SimpleNamespace(sha256=Slowly))
        ref, _ = lab.add("a.npy", f4(range(100)))
    elif where in ("unpacking", "cells of a packed member"):
        # on the way to a window far in a packed member
        monkeypatch.setattr(arrayfiles, "_STEP", 64)
        stepping(arrayfiles._Unpacked, "_read")
        ref, _ = lab.add("a.npz", npz(("a.npy", f4(range(100))), packed=True))
        query = {"name": "a", "from": 90, "summary": 0}
        if where != "unpacking":
            query["down"] = 10
    elif where in ("cells", "large cells"):
        if where == "large cells":
            monkeypatch.setattr(arrays_api, "_SMALL", 0)
        monkeypatch.setattr(arrayfiles, "_SPAN", 40)  # ten values at a time
        stepping(arrayfiles._Stored, "at")
        ref, _ = lab.add("a.npy", f4(range(100)))
        query = {"down": 10, "summary": 0}
    else:
        if where == "a large one":
            all_large(monkeypatch)
        monkeypatch.setattr(arrayfiles, "_PIECE", 10)
        stepping(arrayfiles._Stored, "at")
        ref, _ = lab.add("a.npy", f4(range(100)))
    app = service(lab)
    after: list[Any] = []

    async def run() -> None:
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
        assert (ended, len(steps)) == ([structures_api.Stopped], 3)
        # and nothing of it is remembered as a failure: asked again, it is answered
        await asgi_request(app, lab, ref, route, after, **query)

    asyncio.run(run())
    assert after[0]["status"] == 200, after


def test_all_that_are_cancelled_at_once_end_at_once() -> None:
    """The first does not wait for the others to learn of it, nor do those go on that
    are not cancelled."""
    seen: list[list[bool]] = []

    async def run() -> None:
        under_way: structures_api.UnderWay = set()
        stops: list[threading.Event] = []

        async def one() -> None:
            try:
                with structures_api.stopped_when_cancelled(under_way) as stop:
                    stops.append(stop)
                    await asyncio.Future()
            finally:
                seen.append([stop.is_set() for stop in stops])

        tasks = [asyncio.ensure_future(one()) for _ in range(3)]
        await asyncio.sleep(0)
        for task in tasks[:2]:
            task.cancel()
        await asyncio.wait(tasks[:2])
        assert seen == [[True, True, False]] * 2
        tasks[2].cancel()
        await asyncio.wait(tasks)
        assert not under_way

    asyncio.run(run())
    assert seen[2] == [True] * 3


def test_one_that_hung_up_while_it_waited_leaves_its_turn(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    one, two = (lab.add("a.npy", f4(range(n)))[0] for n in (1, 2))
    all_large(monkeypatch)
    gates, begun = held_summaries(monkeypatch, 1)
    app = service(lab)
    first: list[Any] = []
    left: list[Any] = []
    behind: list[Any] = []

    async def run() -> None:
        gone = asyncio.Event()
        asked = [asgi_request(app, lab, one, "array", first)]
        try:
            for _ in range(2000):
                if begun:
                    break
                await asyncio.sleep(0.01)
            # one that waits for the place, and one that waits for that one
            asked.append(asgi_request(app, lab, two, "array", left, gone))
            await asyncio.sleep(0.5)
            asked.append(asgi_request(app, lab, two, "array", behind))
            await asyncio.sleep(0.5)
            gone.set()
        finally:
            gates[1].set()
        await asyncio.wait_for(asyncio.gather(*asked), 20)

    asyncio.run(run())
    assert begun == [1, 2]
    assert [sent[0]["status"] for sent in (first, left, behind)] == [200, 204, 200]


# What is checked, and what failed --------------------------------------------------


@pytest.mark.parametrize("packed", [False, True])
def test_a_damaged_value_is_not_summed_as_sound(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, packed: bool
) -> None:
    monkeypatch.setattr(arrayfiles, "_STEP", 64)  # the checksum is of many pieces
    sound = f4(range(1000))
    data = plainly_packed(sound) if packed else bytearray(npz(("a.npy", sound)))
    ref, _ = lab.add("sound.npz", bytes(data))
    assert summed(read(lab, ref, name="a")).greatest == "999.0"
    at = data.index(struct.pack("<f", 500.0))
    data[at + 3] ^= 0x3F
    ref, file = lab.add("a.npz", bytes(data))
    made = counted(monkeypatch, arrayfiles, "summary")
    client = client_of(lab)
    one: dict[str, Any] = {"client": client, "name": "a", "start": 500, "limit": 1}
    # values alone are not checked
    unchecked = read(lab, ref, summary=0, **one)
    assert (unchecked.summarized, unchecked.notes, unchecked.values != [["500.0"]]) == (
        False,
        [],
        True,
    )
    for _ in range(3):
        reply = ask(lab, ref, **one)
        assert (reply.status_code, reply.json()["detail"]) == (422, ROTTEN)
    assert len(made) == 1  # what failed is not tried again
    known = read(lab, ref, summary=0, **one)
    assert (known.summary, known.summarized) == (None, True)
    assert (known.why_no_summary, known.notes) == (ROTTEN, [])
    assert known.values == unchecked.values
    # another damaged version, of which the change is to be said too
    data[at + 2] ^= 0x01
    file.write_bytes(bytes(data))
    assert ask(lab, ref, **one).status_code == 422
    changed = read(lab, ref, summary=0, **one)
    assert (changed.why_no_summary, changed.notes) == (ROTTEN, [CHANGED])
    # another version of the file is another matter
    file.write_bytes(npz(("a.npy", f4([1, 2]))))
    assert summed(read(lab, ref, client=client, name="a")).greatest == "2.0"
    assert len(made) == 3


def test_a_member_longer_than_its_array_is_checked_to_its_end(lab: Lab) -> None:
    data = plainly_packed(f4(range(1000)) + bytes(200_000))
    data[data.index(struct.pack("<f", 500.0)) + 3] ^= 0x3F
    ref, _ = lab.add("a.npz", bytes(data))
    reply = ask(lab, ref, name="a")
    assert (reply.status_code, reply.json()["detail"]) == (422, ROTTEN)


def test_a_summary_that_fails_is_made_once_for_all_who_wait(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    def failing(*args: Any) -> Any:
        raise arrayfiles.ArrayError("It cannot be made.")

    monkeypatch.setattr(arrayfiles, "summary", failing)
    all_large(monkeypatch)
    ref, _ = lab.add("a.npy", f4([7]))
    gates, begun = held_summaries(monkeypatch, 1)
    done: list[Any] = []
    with TestClient(service(lab)) as client:
        asked = [asking(lab, client, ref, done)]
        try:
            until(lambda: begun == [1])
            asked += [asking(lab, client, ref, done) for _ in range(2)]
            time.sleep(0.5)
        finally:
            gates[1].set()
            for thread in asked:
                thread.join(20)
    assert begun == [1]
    assert done == [{"detail": "It cannot be made."}] * 3


def test_only_what_is_said_of_a_file_is_remembered(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    real = arrayfiles.summary
    failed: list[None] = []

    def once(*args: Any) -> Any:
        if not failed:
            failed.append(None)
            raise OSError("the disk did not answer")
        return real(*args)

    monkeypatch.setattr(arrayfiles, "summary", once)
    ref, _ = lab.add("a.npy", f4([7]))
    client = client_of(lab)
    assert ask(lab, ref, client=client).status_code == 404
    assert summed(read(lab, ref, client=client)).greatest == "7.0"


@pytest.mark.parametrize("error", [errno.EIO, errno.ETIMEDOUT, errno.EINVAL])
def test_a_disk_that_was_away_is_no_fault_of_the_file(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, error: int
) -> None:
    """``zipfile`` says "not a zip file" where the end of one cannot be read."""
    ref, _ = lab.add("a.npz", npz(("a.npy", f4(range(10))), packed=True))
    client = client_of(lab)
    assert not read(lab, ref, client=client, name="a", summary=0).summarized
    real = structures_api.StoppableFile.read
    away: list[None] = []

    def once(self: Any, size: int | None = -1, /) -> bytes:
        if not away:
            away.append(None)
            raise OSError(error, os.strerror(error))
        return real(self, size)

    monkeypatch.setattr(structures_api.StoppableFile, "read", once)
    reply = ask(lab, ref, client=client, name="a")
    assert (reply.status_code, reply.json()) == (404, MISSING)
    assert summed(read(lab, ref, client=client, name="a")).greatest == "9.0"


def test_the_time_to_unpack_is_not_that_of_other_threads(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    clock = _Timed(monkeypatch)
    monkeypatch.setattr(clock, "monotonic", itertools.count(0, 1000).__next__)
    monkeypatch.setattr(arrayfiles, "time", clock)
    ref, _ = lab.add("a.npz", npz(("a.npy", f4(range(100))), packed=True))
    monkeypatch.setattr(arrayfiles, "_TIME_TO_LIST", math.inf)
    assert summed(read(lab, ref, name="a")).greatest == "99.0"


class _Timed:
    """A clock that goes on only where the test says that time passes."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch) -> None:
        self.monkeypatch = monkeypatch
        self.now = 0.0

    def monotonic(self) -> float:
        return self.now

    thread_time = monotonic

    def sleep(self, seconds: float) -> None:
        pass

    def takes(self, owner: Any, name: str, seconds: float) -> None:
        real = getattr(owner, name)

        def slow(*args: Any) -> Any:
            self.now += seconds
            return real(*args)

        self.monkeypatch.setattr(owner, name, slow)


def test_the_time_to_unpack_is_that_of_unpacking_alone(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    clock = _Timed(monkeypatch)
    monkeypatch.setattr(arrayfiles, "time", clock)
    monkeypatch.setattr(arrayfiles, "_PIECE", 10)
    monkeypatch.setattr(arrayfiles, "_TIME_TO_UNPACK", 3.0)
    one, two = (
        lab.add("a.npz", npz(("a.npy", f4(range(n))), packed=True))[0]
        for n in (100, 101)
    )
    # summing takes long, which is not counted against the file
    clock.takes(arrayfiles, "_read_as", 1000)
    assert summed(read(lab, one, name="a")).greatest == "99.0"
    # each step of unpacking is within the time, and all of them together are not
    clock.takes(zipfile.ZipExtFile, "read", 1)
    reply = ask(lab, two, name="a")
    assert reply.status_code == 422
    assert reply.json()["detail"].startswith("Unpacking this file takes too long")


@pytest.mark.parametrize("descr", ["|O", "|S0", "<U0", "|V0", []])
def test_more_values_than_a_window_can_hold_are_refused(lab: Lab, descr: Any) -> None:
    most = 2**53
    assert listing(lab, npy(descr, (most,))).arrays[0].size == most
    for shape in ((most + 1,), (2**27, 2**27), (2**62,) * 64):
        assert refused(lab, npy(descr, shape)) == TOO_LONG, shape
    # a member is left out, and the rest is listed
    data = npz(("a.npy", npy(descr, (most + 1,))), ("b.npy", f4([1.0])))
    found = listing(lab, data, "a.npz")
    assert [one.name for one in found.arrays] == ["b"]
    assert found.notes == [f"“a” is left out. {TOO_LONG}"]


def test_a_tensor_of_an_unknown_type_cannot_claim_any_size(lab: Lab) -> None:
    def data(shape: list[int]) -> bytes:
        return tensors(("w", "NEW9", shape, bytes(4)))

    assert listing(lab, data([2**53]), "m.safetensors").arrays[0].size == 2**53
    assert refused(lab, data([2**53 + 1]), "n.safetensors") == TOO_LONG


def test_an_empty_array_may_stand_inside_another(lab: Lab) -> None:
    header = {
        name: {"dtype": "U8", "shape": [end - begin], "data_offsets": [begin, end]}
        for name, begin, end in [("w", 0, 8), ("nothing", 4, 4)]
    }
    found = listing(lab, tensors_raw(json.dumps(header), bytes(8)), "m.safetensors")
    assert [one.name for one in found.arrays] == ["w", "nothing"]


# Where the first values that are no numbers stand ----------------------------------


def in_c_order(shape: tuple[int, ...]) -> list[tuple[int, ...]]:
    return list(itertools.product(*map(range, shape)))


@pytest.mark.parametrize("fortran", [False, True])
@pytest.mark.parametrize(
    ("descr", "letter"), [("<f4", "f"), (">f8", "d"), ("<f2", "e"), (">f2", "e")]
)
def test_where_the_first_values_that_are_not_finite_stand(
    lab: Lab,
    monkeypatch: pytest.MonkeyPatch,
    descr: str,
    letter: str,
    fortran: bool,
) -> None:
    monkeypatch.setattr(arrayfiles, "_PIECE", 4)  # pieces shorter than an axis, too
    pick = random.Random(f"{descr} {fortran}")
    client = client_of(lab)
    for shape in [(30,), (10, 3), (3, 10), (2, 3, 5), (7, 2, 3), (2, 2, 2, 5)]:
        places = in_c_order(shape)
        values = dict.fromkeys(places, 1.0)
        for odd in (math.nan, math.inf, -math.inf):
            values.update(dict.fromkeys(pick.sample(places, 2), odd))
        # in the file, the first axis of a Fortran array is the fastest
        written = sorted(places, key=lambda place: place[::-1]) if fortran else places
        data = floats((values[place] for place in written), descr[0], letter)
        ref, _ = lab.add("a.npy", npy(descr, shape, data, fortran=fortran))
        found = summed(read(lab, ref, client=client))
        for first, odd_one in [
            (found.first_nan, math.isnan),
            (found.first_infinite, math.isinf),
        ]:
            wanted = (list(place) for place in places if odd_one(values[place]))
            assert first == next(wanted, None), (shape, values)


def test_the_first_value_of_each_sort_alone(lab: Lab) -> None:
    for values, nan, infinite in [
        ([1.0, math.nan], [1], None),
        ([1.0, 2.0, -math.inf], None, [2]),
        ([math.inf, math.nan, math.inf], [1], [0]),
        ([1.0], None, None),
    ]:
        found = summed(got(lab, f4(values)))
        assert (found.first_nan, found.first_infinite) == (nan, infinite), values
    alone = summed(got(lab, npy("<f4", (), floats([math.nan]))))
    assert (alone.first_nan, alone.first_infinite) == ([], None)
    whole = summed(got(lab, npy("<i4", (2,), struct.pack("<2i", 1, 2))))
    assert (whole.first_nan, whole.first_infinite) == (None, None)


def test_where_a_bfloat16_is_no_number(lab: Lab) -> None:
    #   1.0     largest   no number with the lowest bit alone     endless   and below 0
    bits = [0x3F80, 0x7F7F, 0x7F81, 0x3F80, 0xFF80, 0xFFFF, 0x7F80]
    raw = struct.pack(f"<{len(bits)}H", *bits)
    ref, _ = lab.add("m.safetensors", tensors(("w", "BF16", [len(bits)], raw)))
    found = summed(read(lab, ref, name="w"))
    assert (found.nan, found.infinite) == (2, 2)
    assert (found.first_nan, found.first_infinite) == ([2], [4])


def test_the_first_in_c_order_of_a_piece_in_fortran_order() -> None:
    pick = random.Random(5)
    for _ in range(3000):
        shape = tuple(pick.randrange(1, 7) for _ in range(pick.randrange(1, 5)))
        places = sorted(in_c_order(shape), key=lambda place: place[::-1])
        start = pick.randrange(len(places))
        marks = bytearray(pick.randrange(1, len(places) - start + 1))
        for at in pick.sample(range(len(marks)), pick.randrange(1, len(marks) + 1)):
            marks[at] = 1
        wanted = min(places[start + at] for at, mark in enumerate(marks) if mark)
        found = arrayfiles._first_of_fortran(bytes(marks), start, shape)
        assert tuple(found) == wanted, (shape, start, bytes(marks))


# Smaller matters -------------------------------------------------------------------


@pytest.mark.parametrize(
    ("code", "letter"), [("f4", "f"), ("f8", "d"), ("f2", "e"), ("i4", "i")]
)
def test_a_value_on_an_edge_is_counted_above_it(
    lab: Lab, code: str, letter: str
) -> None:
    values = [0, 49, 98, 147, 196, 245] * 10  # a part is 6.125 wide: 49 is on an edge
    data = npy("<" + code, (60,), struct.pack(f"<60{letter}", *values))
    bins = [0] * 40
    for value in values:
        bins[min(value * 40 // 245, 39)] += 1
    assert summed(got(lab, data)).bins == bins


def test_the_ends_of_float32_are_written_as_float32(lab: Lab) -> None:
    found = summed(got(lab, f4([0.1, 0.2, 0.7])))
    assert (found.least, found.greatest) == ("0.1", "0.7")


def test_large_numbers_below_zero_are_scaled_too(lab: Lab) -> None:
    values = [-1.7e308, -1.6e308, -1.0, 1.0]
    found = summed(got(lab, doubles(values)))
    check_summary(found, values, write=lambda value: repr(float(value)))


def test_no_more_than_a_step_is_read_at_once(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(arrayfiles, "_STEP", 64)
    ref, _ = lab.add("a.npy", f4(range(300), (100, 3)))
    asked = counted(monkeypatch, arrayfiles._Stored, "at")
    found = read(lab, ref, summary=0, across=1)
    assert found.values == [[repr(float(3 * row))] for row in range(100)]
    assert max(args[2] for args in asked) <= 64  # one value in 12 bytes, and close


def test_a_file_is_known_by_its_suffix_too(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    # as one file is under two names, through a link: how it is read differs
    monkeypatch.setattr(remembered, "identity", lambda status: (1,))
    one, _ = lab.add("a.npy", f4([1.0]))
    two, _ = lab.add("a.safetensors", tensors(("", "F32", [1], floats([2.0]))))
    client = client_of(lab)
    assert summed(read(lab, one, client=client)).greatest == "1.0"
    assert summed(read(lab, two, client=client)).greatest == "2.0"


def test_two_lists_and_windows_at_a_time(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    refs = [lab.add("a.npy", f4(range(n)))[0] for n in (1, 2, 3)]
    go = threading.Event()
    begun: list[int] = []
    real = arrayfiles.window

    def held(*args: Any) -> Any:
        begun.append(args[2].size)
        assert go.wait(20)
        return real(*args)

    monkeypatch.setattr(arrayfiles, "window", held)
    listed: list[int] = []

    def list_one() -> None:
        listed.append(ask(lab, refs[2], "arrays", client=client).status_code)

    done: list[Any] = []
    with TestClient(service(lab)) as client:
        asked = [asking(lab, client, ref, done) for ref in refs]
        try:
            until(lambda: len(begun) == 2)
            asked.append(threading.Thread(target=list_one))
            asked[-1].start()
            time.sleep(0.5)
            assert (len(begun), listed, done) == (2, [], [])
        finally:
            go.set()
            for thread in asked:
                thread.join(20)
    assert (len(done), listed) == (3, [200])


def test_a_file_asked_for_twice_at_once_is_read_once(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    ref, _ = lab.add("a.npy", f4([7]))
    go = threading.Event()
    hashed: list[None] = []
    real = arrays_api._hashed

    def held(*args: Any) -> Any:
        hashed.append(None)
        assert go.wait(20)
        return real(*args)

    monkeypatch.setattr(arrays_api, "_hashed", held)
    done: list[Any] = []
    with TestClient(service(lab)) as client:
        asked = [asking(lab, client, ref, done) for _ in range(2)]
        try:
            until(lambda: len(hashed) > 0)
            time.sleep(0.5)
            assert len(hashed) == 1
        finally:
            go.set()
            for thread in asked:
                thread.join(20)
    assert (len(hashed), len(done)) == (1, 2)


def test_an_array_that_is_missing_for_a_moment_is_looked_for_again(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    ref, file = lab.add("a.npz", npz(("a.npy", f4([1]))))
    real = arrayfiles.entry
    looked: list[None] = []

    def gone(*args: Any) -> Any:
        looked.append(None)
        if len(looked) == 1:
            file.write_bytes(npz(("a.npy", f4([1, 2]))))  # written anew meanwhile
            return None
        return real(*args)

    monkeypatch.setattr(arrayfiles, "entry", gone)
    assert read(lab, ref, name="a").array.shape == [2]


# Memory ----------------------------------------------------------------------------

_MEASURE = textwrap.dedent(
    """
    import os, resource, sys, threading
    from isd_studio import arrays_api

    def peak():
        most = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
        return most if sys.platform == "darwin" else most * 1024

    path, suffix, name = sys.argv[1:]
    before = peak()
    descriptor = os.open(path, os.O_RDONLY)
    window = arrays_api._Window(name, None, 7_000_000, 1000, 0, 20, True)
    files, summaries = arrays_api._Files(), arrays_api._Summaries()
    status = os.fstat(descriptor)
    index, shown = arrays_api._read(
        files, summaries, suffix, window, True, threading.Event(), descriptor, status
    )
    print(peak() - before, shown.summary.mean, len(shown.values))
    """
)


@pytest.mark.skipif(sys.platform == "win32", reason="no resource module")
@pytest.mark.parametrize("suffix", [".npy", ".npz"])
def test_a_large_file_is_never_whole_in_memory(tmp_path: Path, suffix: str) -> None:
    count = 75_000_000  # 300 MB of float32
    block = floats(range(1_000_000))
    head = npy("<f4", (count,))
    file = tmp_path / f"large{suffix}"
    try:
        if suffix == ".npy":
            with open(file, "wb") as stream:
                stream.write(head)
                stream.writelines(block for _ in range(75))
        else:  # packed, it is small and grows as it is read
            how = zipfile.ZIP_DEFLATED
            with (
                zipfile.ZipFile(file, "w", how, compresslevel=1) as zipped,
                zipped.open("a.npy", "w", force_zip64=True) as member,
            ):
                member.write(head)
                for _ in range(75):
                    member.write(block)
        done = subprocess.run(
            [
                sys.executable,
                "-c",
                _MEASURE,
                str(file),
                suffix,
                "a" if suffix == ".npz" else "",
            ],
            capture_output=True,
            text=True,
            timeout=300,
            check=True,
        )
    finally:
        file.unlink(missing_ok=True)
    grown, mean, rows = done.stdout.split()
    assert (float(mean), rows) == (499_999.5, "1000")
    assert int(grown) < 100_000_000, f"{int(grown):,} bytes more"


# Cells -----------------------------------------------------------------------------
# Invented arrays of every kind of number, against the plainest way there is to make
# cells: the values one by one, and of each cell those that are its.

_INTEGERS = {"i1": "b", "u1": "B", "i2": "h", "u2": "H", "i4": "i", "u4": "I"}
_INTEGERS |= {"i8": "q", "u8": "Q"}
_FLOATS = {"f2": "e", "f4": "f", "f8": "d"}
NUMBERS = ["b1", *_INTEGERS, *_FLOATS, "bf16"]
_LARGEST = {"f2": 65504.0, "f4": 3.4028234663852886e38, "f8": 1.7976931348623157e308}


def a_number(pick: random.Random, kind: str, sorts: str) -> tuple[float, bytes]:
    """A number of ``kind`` and its bytes, the smallest first. ``sorts``: "any",
    "finite" or "zeros", of which most are a zero of one sign or the other."""
    if kind == "b1":
        byte = pick.choice((0, 1))
        return byte, bytes([byte])
    if kind in _INTEGERS:
        size = struct.calcsize(_INTEGERS[kind])
        over, signed = 1 << 8 * size, kind[0] == "i"
        low = -over // 2 if signed else 0
        high = low + over - 1
        number = pick.choice((low, high, 0, 1, pick.randrange(low, high + 1)))
        if sorts == "zeros" or (kind[1] == "8" and pick.random() < 0.3):
            number = pick.choice((0, 1, high - 1, high) if size == 8 else (0, 1))
        return number, struct.pack("<" + _INTEGERS[kind], number)
    largest = _LARGEST.get(kind, 3e38)
    some: list[float] = [0.0, -0.0, 1.0, -1.0, pick.uniform(-9, 9), largest, -largest]
    some += [pick.uniform(-1e-5, 1e-5), float(pick.randrange(-3, 4))]
    if sorts == "any":
        some += [math.nan, math.inf, -math.inf] * 2
    if sorts == "zeros":
        some = [0.0, -0.0, 0.0, -0.0, 1.0, -1.0, math.nan]
    value = pick.choice(some)
    if kind == "bf16":  # the upper half of a float32
        raw = struct.pack("<f", value)[2:]
        return struct.unpack("<f", bytes(2) + raw)[0], raw
    raw = struct.pack("<" + _FLOATS[kind], value)
    return struct.unpack("<" + _FLOATS[kind], raw)[0], raw


def an_array(
    pick: random.Random,
    kind: str,
    shape: tuple[int, ...],
    container: str,
    *,
    big: bool = False,
    fortran: bool = False,
    sorts: str = "any",
) -> tuple[bytes, str, str, dict[tuple[int, ...], float]]:
    """A file of one array: its bytes, its suffix, the array's name in it, and what
    stands at each place."""
    places = in_c_order(shape)
    numbers: dict[tuple[int, ...], float] = {}
    raw: dict[tuple[int, ...], bytes] = {}
    for place in places:
        numbers[place], raw[place] = a_number(pick, kind, sorts)
    written = sorted(places, key=lambda place: place[::-1]) if fortran else places
    data = b"".join(raw[place][:: -1 if big else 1] for place in written)
    if container == "safetensors":
        spelt = {"b1": "BOOL", "f2": "F16", "f4": "F32", "f8": "F64"}.get(kind, "BF16")
        if kind in _INTEGERS:
            spelt = f"{kind[0].upper()}{8 * int(kind[1])}"
        return tensors(("w", spelt, list(shape), data)), ".safetensors", "w", numbers
    descr = (">" if big else "|" if kind in ("b1", "i1", "u1") else "<") + kind
    one = npy(descr, shape, data, fortran=fortran)
    if container == "npy":
        return one, ".npy", "", numbers
    return npz(("a.npy", one), packed=container == "packed"), ".npz", "a", numbers


def opened(data: bytes, suffix: str, name: str) -> tuple[io.BytesIO, arrayfiles.Entry]:
    stream = io.BytesIO(data)
    index = arrayfiles.index(stream, len(data), suffix, "sha256:0")
    one = arrayfiles.entry(stream, len(data), index, name)
    assert one is not None
    return stream, one


def in_order(number: float) -> tuple[float, float]:
    return number, math.copysign(1.0, number)  # -0.0 before 0.0


def slow_cells(
    numbers: dict[tuple[int, ...], float],
    texts: list[list[str]],
    shape: tuple[int, ...],
    at: list[int],
    rows: range,
    columns: range,
    down: int,
    along: int,
) -> tuple[
    list[list[str | None]],
    list[list[str | None]],
    list[list[Any]],
    list[list[int]],
]:
    """``texts`` are the values of the window as they are written."""
    least: list[list[str | None]] = []
    greatest: list[list[str | None]] = []
    mean: list[list[Any]] = []
    odd: list[list[int]] = []
    for top in range(rows.start, rows.stop, down):
        least.append([])
        greatest.append([])
        mean.append([])
        odd.append([])
        for left in range(columns.start, columns.stop, along):
            cell = []
            for r in range(top, min(top + down, rows.stop)):
                for c in range(left, min(left + along, columns.stop)):
                    place = (*at, r, c) if len(shape) > 1 else (r,) if shape else ()
                    text = texts[r - rows.start][c - columns.start]
                    cell.append((numbers[place], text))
            finite = [one for one in cell if math.isfinite(one[0])]
            ends = sorted(finite, key=lambda one: in_order(one[0]))
            least[-1].append(ends[0][1] if ends else None)
            greatest[-1].append(ends[-1][1] if ends else None)
            total = sum(Fraction(number) for number, _ in finite)
            mean[-1].append(
                # a number beside the largest of them, or beside nothing
                pytest.approx(
                    float(total / len(finite)),
                    rel=1e-12,
                    abs=1e-12 * max(abs(number) for number, _ in finite),
                )
                if finite
                else None
            )
            odd[-1].append(len(cell) - len(finite))
    return least, greatest, mean, odd


def containers(kind: str, fortran: bool, big: bool) -> list[str]:
    if kind == "bf16":
        return ["safetensors"]
    plain = not fortran and not big
    return ["npy", "stored", "packed", *(["safetensors"] if plain else [])]


@pytest.mark.parametrize("kind", NUMBERS)
def test_cells_are_those_of_the_plain_way(
    monkeypatch: pytest.MonkeyPatch, kind: str
) -> None:
    pick = random.Random(kind)
    for turn in range(400):
        # a few bytes at a time, so that lines, cells and spans end in every way
        monkeypatch.setattr(arrayfiles, "_SPAN", pick.choice((8, 24, 64, 200, 4 << 20)))
        monkeypatch.setattr(arrayfiles, "_STEP", pick.choice((7, 1 << 20)))
        # what lies between is passed over: always, where it is long, or never
        monkeypatch.setattr(arrayfiles, "_GAP", pick.choice((0, 8, 40, 1 << 12)))
        shape = tuple(
            pick.choice((1, 2, 3, 5, 8, 13, 21))
            for _ in range(pick.choice((0, 1, 2, 2, 2, 3, 4)))
        )
        if len(shape) > 2:
            shape = (*(min(n, 3) for n in shape[:-2]), *shape[-2:])
        big = kind not in ("b1", "i1", "u1", "bf16") and pick.random() < 0.3
        fortran = kind != "bf16" and pick.random() < 0.4
        container = pick.choice(containers(kind, fortran, big))
        sorts = pick.choice(("any", "any", "finite", "zeros"))
        data, suffix, name, numbers = an_array(
            pick, kind, shape, container, big=big, fortran=fortran, sorts=sorts
        )
        stream, one = opened(data, suffix, name)
        at = [pick.randrange(length) for length in shape[:-2]]
        high = shape[-2] if len(shape) > 1 else shape[0] if shape else 1
        wide = shape[-1] if len(shape) > 1 else 1
        down, along = (pick.choice((1, 2, 3, 4, 7, 100)) for _ in range(2))
        first = down * pick.randrange(-(-high // down))
        left = along * pick.randrange(-(-wide // along))
        rows = range(first, min(first + pick.choice((1, 4, 9, 100)), high))
        columns = range(left, min(left + pick.choice((1, 4, 9, 100)), wide))
        texts, _ = arrayfiles.window(stream, len(data), one, at, rows, columns)
        found = arrayfiles.cells(stream, len(data), one, at, rows, columns, down, along)
        wanted = slow_cells(numbers, texts, shape, at, rows, columns, down, along)
        said = (turn, shape, at, rows, columns, down, along, container, big, fortran)
        assert (found.least, found.greatest, found.mean, found.odd) == wanted, said
        assert (found.down, found.along) == (down, along)


def test_cells_of_long_lines_and_many_of_them(monkeypatch: pytest.MonkeyPatch) -> None:
    pick = random.Random(7)
    for shape, down, along in [
        ((3000,), 7, 1),
        ((2, 700, 90), 4, 4),
        ((2000, 3), 512, 1),
        ((5, 4000), 2, 1000),
    ]:
        for fortran in (False, True):
            monkeypatch.setattr(arrayfiles, "_SPAN", pick.choice((1000, 4 << 20)))
            data, suffix, name, numbers = an_array(
                pick, "f4", shape, "npy", fortran=fortran
            )
            stream, one = opened(data, suffix, name)
            at = [1] * len(shape[:-2])
            rows = range(shape[-2] if len(shape) > 1 else shape[0])
            columns = range(shape[-1] if len(shape) > 1 else 1)
            texts, _ = arrayfiles.window(stream, len(data), one, at, rows, columns)
            found = arrayfiles.cells(
                stream, len(data), one, at, rows, columns, down, along
            )
            wanted = slow_cells(numbers, texts, shape, at, rows, columns, down, along)
            assert (found.least, found.greatest, found.mean, found.odd) == wanted, (
                shape,
                fortran,
            )


@pytest.mark.parametrize(
    ("shape", "at", "fortran", "columns", "read"),
    [
        # of 12,000 bytes to a row, the values alone and not what lies between
        ((100, 3000), [], False, range(1), 100),
        ((100, 3000), [], False, range(7, 9), 200),
        ((100, 3000), [], False, range(3000), 300_000),
        ((3000, 100), [], True, range(1), 3000),
        ((3000, 2, 2), [1], True, range(2), 4),
    ],
)
def test_no_more_is_read_for_cells_than_lies_close(
    monkeypatch: pytest.MonkeyPatch,
    shape: tuple[int, ...],
    at: list[int],
    fortran: bool,
    columns: range,
    read: int,
) -> None:
    pick = random.Random(str(shape))
    data, suffix, name, numbers = an_array(pick, "f4", shape, "npy", fortran=fortran)
    stream, one = opened(data, suffix, name)
    asked: list[int] = []
    real = arrayfiles._Stored.at

    def noted(self: Any, offset: int, count: int) -> bytes:
        asked.append(count)
        return real(self, offset, count)

    rows = range(shape[-2])
    texts, _ = arrayfiles.window(stream, len(data), one, at, rows, columns)
    monkeypatch.setattr(arrayfiles._Stored, "at", noted)
    found = arrayfiles.cells(stream, len(data), one, at, rows, columns, 7, 3)
    wanted = slow_cells(numbers, texts, shape, at, rows, columns, 7, 3)
    assert (found.least, found.greatest, found.mean, found.odd) == wanted
    assert sum(asked) == 4 * read


def test_lines_of_many_cells_are_read_more_at_a_time(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(arrayfiles, "_SPAN", 800)
    monkeypatch.setattr(arrayfiles, "_MANY", 20)
    data = f4(range(1600), (40, 40))
    stream, one = opened(data, ".npy", "")
    asked: list[int] = []
    real = arrayfiles._Stored.at

    def noted(self: Any, offset: int, count: int) -> bytes:
        asked.append(count)
        return real(self, offset, count)

    monkeypatch.setattr(arrayfiles._Stored, "at", noted)
    for along, count, calls in [(2, 3200, 2), (3, 800, 8)]:
        asked.clear()
        arrayfiles.cells(stream, len(data), one, [], range(40), range(40), 40, along)
        assert asked == [count] * calls


def test_zeros_and_what_is_not_a_number_in_one_cell() -> None:
    """``min`` and ``max`` take the zero that comes first, and are wrong beside nan."""
    nan, inf = math.nan, math.inf
    for values, least, greatest, odd in [
        ([0.0, -0.0], "-0.0", "0.0", 0),
        ([-0.0, 0.0], "-0.0", "0.0", 0),
        ([0.0, 0.0], "0.0", "0.0", 0),
        ([-0.0, -0.0], "-0.0", "-0.0", 0),
        ([1.0, 0.0, -0.0], "-0.0", "1.0", 0),
        ([-1.0, -0.0, 0.0], "-1.0", "0.0", 0),
        ([nan, 2.0, 1.0], "1.0", "2.0", 1),
        ([2.0, nan, 1.0], "1.0", "2.0", 1),
        ([2.0, 1.0, nan], "1.0", "2.0", 1),
        ([nan, nan], None, None, 2),
        ([inf, -inf], None, None, 2),
        ([inf, 3.0, -inf], "3.0", "3.0", 2),
        ([1.7e38, 3e38, 3e38], "1.7e+38", "3e+38", 0),  # whose sum has no end
    ]:
        data = f4(values)
        stream, one = opened(data, ".npy", "")
        rows = range(len(values))
        found = arrayfiles.cells(
            stream, len(data), one, [], rows, range(1), len(values), 1
        )
        assert (found.least, found.greatest, found.odd) == (
            [[least]],
            [[greatest]],
            [[odd]],
        ), values
    doubles_ = npy("<f8", (3,), floats([1.7e308, 1.7e308, math.nan], "<", "d"))
    stream, one = opened(doubles_, ".npy", "")
    found = arrayfiles.cells(stream, len(doubles_), one, [], range(3), range(1), 3, 1)
    assert (found.least, found.greatest, found.mean, found.odd) == (
        [["1.7e+308"]],
        [["1.7e+308"]],
        [[1.7e308]],
        [[1]],
    )


def test_any_byte_but_0_is_true_in_cells_too() -> None:
    data = npy("|b1", (6,), bytes([0, 2, 255, 128, 0, 0]))
    stream, one = opened(data, ".npy", "")
    found = arrayfiles.cells(stream, len(data), one, [], range(6), range(1), 2, 1)
    assert found.least == [["false"], ["true"], ["false"]]
    assert found.greatest == [["true"], ["true"], ["false"]]
    assert found.mean == [[0.5], [1.0], [0.0]]


def test_the_mean_of_a_cell_that_is_read_in_parts(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Each part counts by how many values it has, and nan and infinite ones not at
    all; large integers stay as close as a float is."""
    monkeypatch.setattr(arrayfiles, "_SPAN", 24)
    monkeypatch.setattr(arrayfiles, "_MANY", 1 << 30)
    values = [1.0, 2.0, 3.0, 4.0, math.nan, 6.0, math.inf, 100.0]
    stream, one = opened(data := f4(values), ".npy", "")
    found = arrayfiles.cells(stream, len(data), one, [], range(8), range(1), 8, 1)
    assert found.mean == [[pytest.approx(116 / 6)]]
    large = [(1 << 62) + n for n in range(5)]
    data = npy("<i8", (5,), struct.pack("<5q", *large))
    stream, one = opened(data, ".npy", "")
    found = arrayfiles.cells(stream, len(data), one, [], range(5), range(1), 5, 1)
    assert found.mean == [[pytest.approx(float(1 << 62), rel=1e-15)]]


@pytest.mark.parametrize("span", [1 << 20, 24])
def test_the_mean_of_a_cell_lies_between_its_ends(
    monkeypatch: pytest.MonkeyPatch, span: int
) -> None:
    """Rounding takes the sum of many equal values past them, and of the largest floats
    past any number, which an answer cannot hold."""
    monkeypatch.setattr(arrayfiles, "_SPAN", span)
    most = _LARGEST["f8"]
    alike: list[tuple[str, str, Any]] = [
        ("<f8", "d", most),
        ("<f8", "d", -most),
        ("<f8", "d", 0.1),
        ("<f8", "d", 5e-324),
        ("<i4", "i", 7),
        ("|b1", "B", 1),
    ]
    for descr, letter, value in alike:
        for count in (2, 3, 11, 15, 100, 131):
            data = npy(
                descr, (count,), struct.pack(f"<{count}{letter}", *[value] * count)
            )
            stream, one = opened(data, ".npy", "")
            found = arrayfiles.cells(
                stream, len(data), one, [], range(count), range(1), count, 1
            )
            assert found.mean == [[value]], (descr, count)


def test_the_mean_of_whole_numbers_is_the_nearest_float(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(arrayfiles, "_SPAN", 24)
    whole = [3, -(1 << 62), (1 << 62) - 1, 5, 1, 1, 2]
    true = [0] * 999 + [200]
    for descr, letter, values, mean in [
        ("<i8", "q", whole, 11 / 7),
        ("|b1", "B", true, 0.001),
    ]:
        count = len(values)
        data = npy(descr, (count,), struct.pack(f"<{count}{letter}", *values))
        stream, one = opened(data, ".npy", "")
        found = arrayfiles.cells(
            stream, len(data), one, [], range(count), range(1), count, 1
        )
        assert found.mean == [[mean]], descr


def test_a_whole_array_in_cells_over_the_route(lab: Lab) -> None:
    values = [float(n) for n in range(30)]
    values[7] = 100.5
    values[8] = math.nan
    data = f4(values, (6, 5))
    ref, _ = lab.add("a.npy", data)
    found = read(lab, ref, down=4, along=2)
    assert found.cells is not None
    assert (found.cells.down, found.cells.along) == (4, 2)
    assert found.cells.least == [["0.0", "2.0", "4.0"], ["20.0", "22.0", "24.0"]]
    assert found.cells.greatest == [["16.0", "100.5", "19.0"], ["26.0", "28.0", "29.0"]]
    assert found.cells.odd == [[0, 1, 0], [0, 0, 0]]
    assert found.cells.mean == [
        [pytest.approx(8.0), pytest.approx(165.5 / 7), pytest.approx(11.5)],
        [pytest.approx(23.0), pytest.approx(25.0), pytest.approx(26.5)],
    ]
    assert (found.values, found.texts_cut_at) == ([], None)
    assert (found.rows, found.columns, found.from_, found.left) == (6, 5, 0, 0)
    assert summed(found).greatest == "100.5"
    plain = read(lab, ref)
    assert plain.cells is None and plain.values
    part = read(lab, ref, down=2, along=5, start=2, limit=3, summary=0)
    assert part.cells is not None
    assert part.cells.greatest == [["19.0"], ["24.0"]]  # the last cell is of one row
    assert (part.from_, part.left) == (2, 0)


def test_cells_at_places_on_the_axes_before(lab: Lab) -> None:
    data = f4(range(2 * 3 * 4 * 5), (2, 3, 4, 5))
    ref, _ = lab.add("a.npy", data)
    found = read(lab, ref, at="1,2", down=4, along=5)
    assert found.cells is not None and found.at == [1, 2]
    assert (found.cells.least, found.cells.greatest) == ([["100.0"]], [["119.0"]])
    reply = ask(lab, ref, at="1", down=2)
    assert reply.status_code == 422, reply.text
    reply = ask(lab, ref, at="2,0", down=2)
    assert reply.status_code == 422, reply.text


NOTHING: list[Any] = []


@pytest.mark.parametrize(
    ("shape", "query", "found"),
    [
        ((0,), {"down": 5}, NOTHING),
        ((0, 3), {"along": 5}, NOTHING),
        ((3, 0), {"down": 5}, NOTHING),
        ((2, 0, 4), {"down": 2}, NOTHING),
        ((4,), {"down": 2, "start": 8}, NOTHING),
        ((4, 3), {"down": 2, "left": 3}, [[], []]),
        ((), {"down": 2}, [["7.0"]]),
        ((1,), {"along": 3}, [["7.0"]]),
        ((1, 1), {"down": 1 << 53, "along": 1 << 53}, [["7.0"]]),
    ],
)
def test_cells_of_nothing_and_of_one_value(
    lab: Lab, shape: tuple[int, ...], query: dict[str, Any], found: list[Any]
) -> None:
    data = npy("<f4", shape, floats([7.0] * math.prod(shape)))
    cells = got(lab, data, **query).cells
    assert cells is not None
    assert (cells.least, cells.greatest) == (found, found)
    assert cells.mean == [[text and float(text) for text in row] for row in found]
    assert cells.odd == [[0 for _ in row] for row in found]


BEGIN = (
    "Cells begin after a whole number of them: “from” takes a multiple of “down”, and "
    "“left” one of “along”."
)
WINDOW = (
    "A window of values has at most 1,000 rows (“limit”) and 200 columns (“across”). "
    "More are had in cells, with “down” or “along” above 1."
)


def test_where_cells_may_begin_and_how_large_they_may_be(lab: Lab) -> None:
    ref, _ = lab.add("a.npy", f4(range(3000 * 300), (3000, 300)))
    cases: list[tuple[dict[str, Any], str]] = [
        ({"down": 2, "start": 1}, BEGIN),
        ({"down": 4, "start": 2}, BEGIN),
        ({"along": 2, "left": 3}, BEGIN),
        ({"down": 2, "along": 3, "left": 2}, BEGIN),
        ({"limit": 1001}, WINDOW),
        ({"across": 201}, WINDOW),
        ({"limit": 1001, "down": 1, "along": 1}, WINDOW),
    ]
    for query, said in cases:
        reply = ask(lab, ref, **query)
        assert (reply.status_code, reply.json()["detail"]) == (422, said), query
    wrong: list[dict[str, Any]] = [
        {"down": 0},
        {"along": 0},
        {"down": -1},
        {"down": "2.5"},
        {"down": (1 << 53) + 1},
        {"limit": (1 << 53) + 1, "down": 2},
    ]
    for query in wrong:
        assert ask(lab, ref, **query).status_code == 422, query
    # more rows and columns than a window of values may have, since cells are counted
    found = read(lab, ref, down=100, along=100, limit=1 << 53, across=300, summary=0)
    assert found.cells is not None
    assert [len(row) for row in found.cells.least] == [3] * 30
    assert found.cells.greatest[-1] == ["899799.0", "899899.0", "899999.0"]


def test_the_most_cells_of_one_answer(lab: Lab) -> None:
    ref, _ = lab.add("a.npy", f4(range(40_002), (20_001, 2)))
    found = read(lab, ref, down=2, limit=20_000, summary=0)
    assert found.cells is not None and len(found.cells.least) == 10_000
    assert len(found.cells.least[0]) == 2
    assert ask(lab, ref, down=2, limit=20_001).status_code == 422  # 20,002
    reply = ask(lab, ref, along=2, limit=20_001)
    assert reply.status_code == 422, reply.text
    assert reply.json()["detail"] == (
        "That is 20,001 cells, and one answer has at most 20,000. Take a larger “down” "
        "or “along”, or a smaller “limit” or “across”."
    )
    found = read(lab, ref, along=2, limit=20_000, summary=0)
    assert found.cells is not None and len(found.cells.least) == 20_000
    # rows without a column are sent too, each a list
    reply = ask(lab, ref, along=2, limit=20_001, left=2)
    assert reply.status_code == 422, reply.text


def test_the_most_values_of_one_answer(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert arrayfiles.MOST_READ == 1 << 24
    monkeypatch.setattr(arrayfiles, "MOST_READ", 12)
    ref, _ = lab.add("a.npy", f4(range(15), (5, 3)))
    assert read(lab, ref, down=5, along=3, limit=4).cells is not None
    reply = ask(lab, ref, down=5, along=3)
    assert reply.status_code == 422, reply.text
    assert reply.json()["detail"] == (
        "That is 15 values to go through, and for one answer at most 12 are. Take a "
        "smaller “limit” or “across”, and ask for the rest after."
    )
    line, _ = lab.add("a.npy", f4(range(13)))
    assert read(lab, line, down=13, limit=12).cells is not None
    assert ask(lab, line, down=13, limit=13).status_code == 422
    assert read(lab, ref).values  # a window of values is counted by itself


def test_an_array_of_too_many_values_for_a_summary_has_cells(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(arrayfiles, "MOST_SUMMED", 5)
    found = got(lab, f4(range(8)), down=8)
    assert found.summary is None and found.why_no_summary
    assert found.cells is not None and found.cells.greatest == [["7.0"]]


@pytest.mark.parametrize(
    ("data", "name", "what"),
    [
        (npy("<U2", (2,), "ab".encode("utf-32-le") * 2), "a.npy", "text"),
        (npy("|S2", (2,), b"abcd"), "a.npy", "text"),
        (npy("<c8", (1,), floats([1, 2])), "a.npy", "complex numbers"),
        (npy([("a", "<f4")], (1,), floats([1])), "a.npy", "records"),
    ],
)
def test_what_has_no_cells(lab: Lab, data: bytes, name: str, what: str) -> None:
    ref, _ = lab.add(name, data)
    either: tuple[dict[str, Any], ...] = ({"down": 2}, {"along": 2})
    for query in either:
        reply = ask(lab, ref, **query)
        assert reply.status_code == 422, reply.text
        assert reply.json()["detail"] == (
            f"There are no cells of {what}, which have no least and no greatest value. "
            "Ask with “down” and “along” of 1."
        )
    assert read(lab, ref).cells is None


def test_objects_are_not_opened_for_cells_either(lab: Lab) -> None:
    data = npy("|O", (2,), b"anything")
    assert refused(lab, data, route="array", down=2) == OBJECTS


@pytest.mark.parametrize("spoilt", ["too short", "block"])
def test_cells_of_a_member_that_is_damaged(lab: Lab, spoilt: str) -> None:
    if spoilt == "block":
        data = plainly_packed(f4(range(100_000)))
        first = 30 + len("a.npy")
        second = first + 5 + int.from_bytes(data[first + 1 : first + 3], "little")
        data[second + 3] ^= 0x10
        said: tuple[str, ...] = (DAMAGED_NPZ,)
    else:  # the zip says that it holds more than it does
        short = npy("<f4", (1000,), floats(range(10)))
        packed = npz(("a.npy", short), packed=True)
        data = bytearray(listed_in_zip(packed, 24, len(short) + 4 * 990, 4))
        said = (CUT, DAMAGED_NPZ)
    ref, _ = lab.add("a.npz", bytes(data))
    reply = ask(lab, ref, name="a", down=100, limit=1 << 20, summary=0)
    assert reply.status_code == 422, reply.text
    assert reply.json()["detail"] in said


def held_cells(
    monkeypatch: pytest.MonkeyPatch, *sizes: int
) -> tuple[dict[int, threading.Event], list[int]]:
    """As :func:`held_summaries`, of cells."""
    gates = {size: threading.Event() for size in sizes}
    begun: list[int] = []
    real = arrayfiles.cells

    def held(stream: Any, size: int, one: arrayfiles.Entry, *args: Any) -> Any:
        begun.append(one.size)
        if one.size in gates:
            assert gates[one.size].wait(20)
        return real(stream, size, one, *args)

    monkeypatch.setattr(arrayfiles, "cells", held)
    return gates, begun


def in_cells(
    lab: Lab, client: TestClient, ref: str, replies: list[Any], **query: Any
) -> threading.Thread:
    def run() -> None:
        replies.append(ask(lab, ref, client=client, down=2, **query).json())

    thread = threading.Thread(target=run)
    thread.start()
    return thread


def test_cells_of_many_values_are_made_one_at_a_time(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    one, two, three = (lab.add("a.npy", f4(range(n)))[0] for n in (11, 12, 3))
    monkeypatch.setattr(arrays_api, "_SMALL", 10)
    gates, begun = held_cells(monkeypatch, 11, 12)
    done: list[Any] = []
    with TestClient(service(lab)) as client:
        asked = [in_cells(lab, client, one, done, summary=0)]
        try:
            until(lambda: begun == [11])
            asked.append(in_cells(lab, client, two, done, summary=0))
            time.sleep(0.5)
            assert begun == [11]
            # a window, a summary of a large array and cells of few values go on
            assert read(lab, two, client=client, summary=0).values
            assert read(lab, two, client=client).summary is not None
            assert read(lab, three, client=client, down=3).cells is not None
            assert ask(lab, one, "arrays", client=client).status_code == 200
            assert begun == [11, 3] and done == []
        finally:
            for gate in gates.values():
                gate.set()
            for thread in asked:
                thread.join(20)
    assert begun == [11, 3, 12]
    assert sorted(len(reply["cells"]["least"]) for reply in done) == [6, 6]


def test_cells_do_not_wait_for_a_large_summary(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    one, two = (lab.add("a.npy", f4(range(n)))[0] for n in (11, 12))
    monkeypatch.setattr(arrays_api, "_SMALL", 10)
    gates, begun = held_summaries(monkeypatch, 11)
    done: list[Any] = []
    with TestClient(service(lab)) as client:
        asked = [asking(lab, client, one, done)]
        try:
            until(lambda: begun == [11])
            assert read(lab, two, client=client, down=2, summary=0).cells
            assert done == []
            # one that waits for the summary as well waits, and then has both
            asked.append(in_cells(lab, client, one, done))
            time.sleep(0.5)
            assert done == []
        finally:
            for gate in gates.values():
                gate.set()
            for thread in asked:
                thread.join(20)
    assert begun == [11]
    assert [reply["summarized"] for reply in done] == [True, True]
    assert sorted(bool(reply["cells"]) for reply in done) == [False, True]


def test_which_cells_are_soon_made(lab: Lab, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(arrays_api, "_SMALL", 10)
    monkeypatch.setattr(arrays_api, "_SMALL_MEMBER", 100)
    seen: list[str] = []
    real = arrays_api._ToBeDrawn

    class Seen(real):  # type: ignore[valid-type, misc]
        def __init__(self) -> None:
            seen.append("large")
            super().__init__()

    monkeypatch.setattr(arrays_api, "_ToBeDrawn", Seen)
    member = ("a.npy", f4(range(40)))
    cases: list[tuple[bytes, dict[str, Any], bool]] = [
        (f4(range(40)), {"limit": 10}, False),
        (f4(range(40)), {"limit": 11}, True),
        (npz(member), {"limit": 10, "name": "a"}, False),
        (npz(member, packed=True), {"limit": 10, "name": "a"}, True),
        # few values that lie all over the file are many bytes, or many reads
        (f4(range(40), (4, 10)), {"limit": 4, "across": 2}, True),
        (f4(range(40), (4, 10)), {"limit": 2, "across": 2}, False),
        (f4(range(40), (10, 4), fortran=True), {"limit": 2, "across": 4}, True),
    ]
    for data, query, large in cases:
        seen.clear()
        ref, _ = lab.add("a.npz" if data[:2] == b"PK" else "a.npy", data)
        assert read(lab, ref, down=2, summary=0, **query).cells is not None
        assert bool(seen) == large, query


@pytest.mark.parametrize("fortran", [False, True])
def test_what_is_passed_over_for_cells(
    monkeypatch: pytest.MonkeyPatch, fortran: bool
) -> None:
    """Told beforehand as it is read: each read counts as ``_GAP`` bytes at least."""
    gap = 16
    monkeypatch.setattr(arrayfiles, "_GAP", gap)
    monkeypatch.setattr(arrayfiles, "_SPAN", 1 << 30)
    asked: list[int] = []
    real = arrayfiles._Stored.at

    def noted(self: Any, offset: int, count: int) -> bytes:
        asked.append(max(count, gap))
        return real(self, offset, count)

    monkeypatch.setattr(arrayfiles._Stored, "at", noted)
    pick = random.Random(3)
    for shape in [(9, 7), (40, 3), (3, 40), (2, 9, 7), (30, 4, 5), (11,), (1, 9), ()]:
        data = f4(range(math.prod(shape)), shape, fortran=fortran)
        stream, one = opened(data, ".npy", "")
        high = shape[-2] if len(shape) > 1 else shape[0] if shape else 1
        wide = shape[-1] if len(shape) > 1 else 1
        for _ in range(20):
            rows = range(pick.randrange(1, high + 1))
            columns = range(pick.randrange(1, wide + 1))
            asked.clear()
            at = [0] * len(shape[:-2])
            arrayfiles.cells(stream, len(data), one, at, rows, columns, high, wide)
            said = arrayfiles.passes_over(one, rows, columns)
            if len(asked) == 1:
                assert max(said, gap) == asked[0], (shape, rows, columns)
            else:
                assert said == sum(asked), (shape, rows, columns)


# The places of the ends ------------------------------------------------------------


@pytest.mark.parametrize("fortran", [False, True])
@pytest.mark.parametrize("kind", NUMBERS)
def test_where_the_first_least_and_greatest_stand(
    monkeypatch: pytest.MonkeyPatch, kind: str, fortran: bool
) -> None:
    if fortran and kind == "bf16":
        pytest.skip("Safetensors has one order")
    monkeypatch.setattr(arrayfiles, "_PIECE", 4)  # pieces shorter than an axis, too
    pick = random.Random(f"ends {kind} {fortran}")
    shapes = [(), (1,), (30,), (10, 3), (3, 10), (2, 3, 5), (7, 2, 3), (2, 2, 2, 5)]
    for turn in range(15 * len(shapes)):
        shape = shapes[turn % len(shapes)]
        big = kind not in ("b1", "i1", "u1", "bf16") and pick.random() < 0.3
        sorts = pick.choice(("any", "finite", "zeros"))
        container = "safetensors" if kind == "bf16" else "npy"
        data, suffix, name, numbers = an_array(
            pick, kind, shape, container, big=big, fortran=fortran, sorts=sorts
        )
        stream, one = opened(data, suffix, name)
        found = arrayfiles.summary(stream, len(data), one)
        finite = {place: n for place, n in numbers.items() if math.isfinite(n)}
        for first, end in [(found.first_least, min), (found.first_greatest, max)]:
            wanted = None
            if finite:
                value = end(finite.values())
                wanted = next(list(p) for p, n in finite.items() if n == value)
            assert first == wanted, (turn, shape, big, numbers)


@pytest.mark.parametrize(("descr", "letter"), [("<f2", "e"), ("<f4", "f")])
def test_of_zeros_the_first_stands_whatever_its_sign(
    lab: Lab, descr: str, letter: str
) -> None:
    for values in ([0.0, -0.0, 1.0], [-0.0, 0.0, 1.0]):
        data = npy(descr, (3,), floats(values, "<", letter))
        assert summed(got(lab, data)).first_least == [0], values
    for values in ([-1.0, 0.0, -0.0], [-1.0, -0.0, 0.0]):
        data = npy(descr, (3,), floats(values, "<", letter))
        assert summed(got(lab, data)).first_greatest == [1], values
    # in Fortran order the zero that is written first need not stand first
    values = [1.0, 0.0, -0.0, 1.0]  # at [0, 0], [1, 0], [0, 1] and [1, 1]
    data = npy(descr, (2, 2), floats(values, "<", letter), fortran=True)
    assert summed(got(lab, data)).first_least == [0, 1]


def test_the_places_of_the_ends_are_told(lab: Lab) -> None:
    found = summed(got(lab, f4([2.0, 5.0, -1.0, 5.0, -1.0, math.inf], (3, 2))))
    assert (found.first_least, found.first_greatest) == ([1, 0], [0, 1])
    none = summed(got(lab, f4([math.nan])))
    assert (none.first_least, none.first_greatest) == (None, None)
