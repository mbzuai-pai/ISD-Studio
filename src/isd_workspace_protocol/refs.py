"""Resource references: the grammar, the parser and the canonical spelling.

ADR 0003, section 1, and the workspace protocol details ("Reference spelling and
validity") define a reference as a URI::

    isd://<project uuid>/<kind>/<id>[/<kind>/<id>…][?v=<version>]   project resource
    isd:<kind>/<id>[/<kind>/<id>][?v=<version>]                      installation resource

The parser here and the TypeScript parser in ``apps/desktop/src/workspace-protocol/refs.ts``
are two implementations of one specification, and both pass the vectors in
``tests/fixtures/workspace-protocol/refs.json``. Neither removes dot segments, so neither
uses a general URL parser. Keep the two files in step: a rule changed here changes there
and in the vectors.

What the parser accepts
-----------------------
* Only unreserved characters (``A-Z a-z 0-9 - . _ ~``) and ``%XX`` escapes appear in an
  ID or in a model's or SAE's version (a revision, a fingerprint and ``absent`` are
  written exactly). The grammar's own delimiters (``/``, ``?``, the ``:`` of a residue
  and of ``sha256:``) are literal; any other character must be escaped.
* Escapes are decoded with either case of hex digit, and an escape of an unreserved
  character is accepted (``%41`` is ``A``). The canonical spelling written back has
  uppercase hex and escapes exactly the characters outside the unreserved set. This is
  the one leniency: everything else (an uppercase UUID, a leading zero, a trailing
  slash) is ``invalid``, so that a reference has one spelling.
* An ID that is ``.`` or ``..`` is an ID, never a dot segment; its canonical spelling is
  ``%2E`` or ``%2E%2E``.

* No ID holds a NUL character. A file path is also the same on every system: it holds
  no backslash and does not begin with a drive (``C:``), because on Windows those name
  absolute paths or other folders, and a reference is read on other machines than the
  one that wrote it.

What it does not check: whether the resource exists, whether a region lies within its
sequence, or whether a file path stays inside the folder after symlinks are resolved.
Those need the project and belong to the service.

A model's or SAE's ID is any non-empty text, so it may hold ``/`` or ``..``. It names an
entry, never a place: whatever resolves it looks it up among the installed models (or
the SAE catalogue) and never builds a path from it.
"""

import re
from dataclasses import dataclass
from typing import Final
from urllib.parse import unquote_to_bytes

from pydantic import field_validator

from isd_workspace_protocol.base import ProtocolModel

__all__ = [
    "KINDS",
    "ParsedRef",
    "RefError",
    "ResourceRef",
    "Segment",
    "canonical_ref",
    "format_ref",
    "format_revision",
    "parse_ref",
    "parse_revision",
]

SCHEME: Final = "isd:"

# What may stand in an ID or a revision as written: unreserved characters (RFC 3986,
# section 2.3, which are never escaped) and escapes.
_RAW_RE = re.compile(r"(?:[A-Za-z0-9._~-]|%[0-9A-Fa-f]{2})*")
_UNRESERVED: Final = frozenset(
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~"
)

# An integer ID is a safe integer in JavaScript, with no sign and no leading zero.
_INT = r"[1-9][0-9]{0,14}"
_INT_RE = re.compile(_INT)
_INDEX_RE = re.compile(r"0|" + _INT)
_ULID_RE = re.compile(r"[0-7][0-9A-HJKMNP-TV-Z]{25}")
_UUID_RE = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
_RANGE_RE = re.compile(rf"({_INT})-({_INT})")
# A Windows drive ("C:"), which makes a path absolute or relative to a drive there.
_DRIVE_RE = re.compile(r"[A-Za-z]:")
# An author residue number, negative or not, with an optional insertion code: 52A, -3.
_RESIDUE_NUMBER = r"(?:0|-?[1-9][0-9]{0,14})[A-Za-z]?"
_RESIDUE_RANGE_RE = re.compile(rf"({_RESIDUE_NUMBER})-({_RESIDUE_NUMBER})")

# The lineage of a log is eight lowercase Crockford base32 characters (as a ULID is):
# the digits and the letters but I, L, O and U. The ADR's own example, k7m2q9xd, has a 9.
LINEAGE_PATTERN: Final = r"[0-9a-hjkmnp-tv-z]{8}"
_REVISION_RE = re.compile(rf"r({_INT})\.({LINEAGE_PATTERN})")
_SHA256_RE = re.compile(r"sha256:[0-9a-f]{64}")

# Kinds that begin a project resource and those that begin an installation resource,
# and which kinds may follow which.
_PROJECT_ROOTS: Final = frozenset(
    {"dataset", "file", "artifact", "experiment", "job", "run", "selection", "mark"}
)
_INSTALLATION_ROOTS: Final = frozenset({"model", "sae"})
_PARTS_OF_A_SEQUENCE_OR_FILE: Final = frozenset(
    {"region", "pair", "residue", "row", "point"}
)
_CHILDREN: Final[dict[str, frozenset[str]]] = {
    "dataset": frozenset({"record"}),
    "record": frozenset({"region", "pair"}),
    "file": _PARTS_OF_A_SEQUENCE_OR_FILE,
    "artifact": _PARTS_OF_A_SEQUENCE_OR_FILE,
    "sae": frozenset({"feature"}),
}
KINDS: Final = frozenset(
    _PROJECT_ROOTS
    | _INSTALLATION_ROOTS
    | {"record", "feature"}
    | _PARTS_OF_A_SEQUENCE_OR_FILE
)

# Which kinds of version a reference may carry, by the kind it begins with (the version
# belongs to that resource, a region's to its dataset, file or artifact). A project's own
# reference, with no path, names a revision.
_REVISION: Final = "revision"
_SHA256: Final = "sha256"
_ABSENT: Final = "absent"
_OPAQUE: Final = "opaque"
_VERSIONS: Final[dict[str | None, tuple[str, ...]]] = {
    None: (_REVISION,),
    "dataset": (_SHA256,),
    "file": (_SHA256, _ABSENT),
    "artifact": (_SHA256, _REVISION),
    "experiment": (_REVISION,),
    "job": (),
    "run": (),
    "selection": (),
    "mark": (),
    "model": (_OPAQUE,),
    "sae": (_OPAQUE,),
}


class RefError(ValueError):
    """A reference that is ``invalid``: the spelling or a rule of the grammar is broken.

    ``reason`` is a short stable code (shared by both parsers and listed in the test
    vectors) and the message says what is wrong.
    """

    def __init__(self, reason: str, message: str) -> None:
        super().__init__(message)
        self.reason = reason


@dataclass(frozen=True, slots=True)
class Segment:
    """One ``<kind>/<id>`` pair of a reference; ``id`` is decoded."""

    kind: str
    id: str


@dataclass(frozen=True, slots=True)
class ParsedRef:
    """A reference taken apart.

    ``project`` is the lowercase UUID of a project resource, and ``None`` for an
    installation resource. ``path`` is empty for the project itself. ``version`` is the
    text after ``?v=``, decoded (a revision, ``sha256:…`` or ``absent`` are written the
    same on both sides).
    """

    project: str | None
    path: tuple[Segment, ...]
    version: str | None = None

    @property
    def kind(self) -> str:
        """The kind of the resource named: the last segment's, or ``project``."""
        return self.path[-1].kind if self.path else "project"

    def unpinned(self) -> "ParsedRef":
        return ParsedRef(self.project, self.path, None)

    def pinned(self, version: str) -> "ParsedRef":
        return ParsedRef(self.project, self.path, version)

    def __str__(self) -> str:
        return format_ref(self)


def _encode(text: str) -> str:
    """Percent-encode every UTF-8 byte outside the unreserved set, in uppercase hex."""
    try:
        data = text.encode("utf-8")
    except UnicodeEncodeError as exc:
        raise RefError("bad_utf8", "A reference must be valid Unicode text") from exc
    if text in (".", ".."):
        return text.replace(".", "%2E")
    return "".join(
        chr(byte) if chr(byte) in _UNRESERVED else f"%{byte:02X}" for byte in data
    )


def _decode(raw: str, what: str) -> str:
    """Decode escapes; the raw text may hold only unreserved characters and escapes."""
    if _RAW_RE.fullmatch(raw) is None:
        raise RefError(
            "bad_encoding",
            f"{what} {raw!r} has a character that must be percent-encoded, "
            "or a bad escape",
        )
    try:
        return unquote_to_bytes(raw).decode("utf-8")
    except UnicodeDecodeError as exc:
        raise RefError("bad_utf8", f"{what} {raw!r} is not valid UTF-8") from exc


def _file_path(path: str) -> None:
    parts = path.split("/")
    if (
        path.startswith("/")
        or "\\" in path
        or _DRIVE_RE.match(path) is not None
        or "\0" in path
        or any(p in ("", ".", "..") for p in parts)
    ):
        raise RefError(
            "bad_file_path",
            "A file path is relative, written with '/', and has no drive, NUL, "
            f"or empty, '.' or '..' segment: {path!r}",
        )


def _residue(text: str) -> None:
    _, colon, span = text.rpartition(":")
    if not colon or _RESIDUE_RANGE_RE.fullmatch(span) is None:
        raise RefError(
            "bad_id",
            f"A residue is <chain>:<from>-<to> with author numbers, not {text!r}",
        )


def _check_id(kind: str, value: str) -> None:
    """The rules of one kind's ID, on the decoded text."""
    if kind != "file" and "\0" in value:  # a file path says so itself
        raise RefError("bad_id", f"An ID has no NUL character: {value!r}")
    if kind in ("dataset", "artifact", "experiment", "job", "row", "point"):
        ok = _INT_RE.fullmatch(value) is not None
    elif kind == "feature":
        ok = _INDEX_RE.fullmatch(value) is not None
    elif kind in ("run", "mark"):
        ok = _ULID_RE.fullmatch(value) is not None
    elif kind == "selection":
        ok = value == "current" or _ULID_RE.fullmatch(value) is not None
    elif kind in ("region", "pair"):
        match = _RANGE_RE.fullmatch(value)
        ok = match is not None
        if match is not None:
            first, second = int(match[1]), int(match[2])
            ok = first < second if kind == "pair" else first <= second
    elif kind == "residue":
        _residue(value)
        ok = True
    elif kind == "file":
        _file_path(value)
        ok = True
    else:  # record, model, sae: any non-empty text (see the module docstring)
        ok = value != ""
    if not ok:
        raise RefError("bad_id", f"{value!r} is not a valid {kind} ID")


def _check_version(path: tuple[Segment, ...], version: str, raw: bool) -> str:
    """Check ``version`` against the kinds the reference may carry; return its text.

    ``raw`` is True when ``version`` is still escaped (it came from a URI).
    """
    allowed = _VERSIONS[path[0].kind if path else None]
    if _OPAQUE in allowed:
        text = _decode(version, "A version") if raw else version
        if text == "" or "\0" in text:
            raise RefError("bad_version", "A version is not empty and has no NUL")
        return text
    if (
        (_REVISION in allowed and _REVISION_RE.fullmatch(version))
        or (_SHA256 in allowed and _SHA256_RE.fullmatch(version))
        or (_ABSENT in allowed and version == _ABSENT and len(path) == 1)
    ):
        return version
    raise RefError(
        "bad_version",
        f"{version!r} is not a version a {path[0].kind if path else 'project'} "
        "reference can carry",
    )


def _check_path(project: str | None, path: tuple[Segment, ...]) -> None:
    if project is not None and _UUID_RE.fullmatch(project) is None:
        raise RefError("bad_project", f"A project is a lowercase UUID, not {project!r}")
    if project is None and not path:
        raise RefError("bad_form", "An installation reference names a resource")
    for depth, segment in enumerate(path):
        if segment.kind not in KINDS:
            raise RefError("unknown_kind", f"Unknown kind {segment.kind!r}")
        if depth == 0:
            roots = _PROJECT_ROOTS if project is not None else _INSTALLATION_ROOTS
            allowed = segment.kind in roots
        else:
            allowed = segment.kind in _CHILDREN.get(path[depth - 1].kind, frozenset())
        if not allowed:
            raise RefError(
                "bad_nesting",
                f"A {segment.kind} cannot stand here"
                + (f", inside {path[depth - 1].kind}" if depth else ""),
            )
        _check_id(segment.kind, segment.id)


def parse_ref(text: str) -> ParsedRef:
    """Take a reference apart, or raise :class:`RefError` (``invalid``)."""
    if not text.startswith(SCHEME):
        raise RefError("bad_scheme", f"A reference starts with {SCHEME!r}")
    if "#" in text:
        raise RefError("bad_fragment", "A reference has no fragment")
    rest, question, query = text[len(SCHEME) :].partition("?")
    if question and (not query.startswith("v=") or len(query) == 2):
        raise RefError("bad_query", "The only query is ?v=<version>")
    project: str | None = None
    if rest.startswith("//"):
        # "isd://<uuid>" and "isd://<uuid>/" both name the project itself.
        project, _, path_text = rest[2:].partition("/")
        raw_segments = path_text.split("/") if path_text else []
    elif rest == "" or rest.startswith("/"):
        raise RefError("bad_form", "A reference is isd://<project>/… or isd:<kind>/…")
    else:
        raw_segments = rest.split("/")
    if len(raw_segments) % 2 or "" in raw_segments:
        raise RefError("bad_path", "A path is <kind>/<id> pairs with no empty segment")
    path: list[Segment] = []
    for kind, raw_id in zip(raw_segments[0::2], raw_segments[1::2], strict=True):
        if kind == "residue":
            # The colon after the chain is a delimiter: decode the two sides apart,
            # so that a colon inside a chain ID is written %3A.
            chain, colon, span = raw_id.partition(":")
            if not colon:
                raise RefError(
                    "bad_id", f"A residue is <chain>:<from>-<to>: {raw_id!r}"
                )
            chain_text = _decode(chain, "A chain ID")
            range_text = _decode(span, "A range")
            if ":" in range_text:
                raise RefError(
                    "bad_id", f"A residue is <chain>:<from>-<to>: {raw_id!r}"
                )
            value = chain_text + ":" + range_text
        else:
            value = _decode(raw_id, "An ID")
        path.append(Segment(kind, value))
    parsed_path = tuple(path)
    _check_path(project, parsed_path)
    version = _check_version(parsed_path, query[2:], raw=True) if question else None
    return ParsedRef(project, parsed_path, version)


def format_ref(ref: ParsedRef) -> str:
    """The canonical spelling of ``ref``; raise :class:`RefError` if it is not valid."""
    _check_path(ref.project, ref.path)
    pairs: list[str] = []
    for segment in ref.path:
        if segment.kind == "residue":
            chain, _, span = segment.id.rpartition(":")
            pairs.append(f"residue/{_encode(chain)}:{_encode(span)}")
        else:
            pairs.append(f"{segment.kind}/{_encode(segment.id)}")
    if ref.project is None:
        text = SCHEME + "/".join(pairs)
    else:
        text = f"{SCHEME}//{ref.project}/" + "/".join(pairs)
    if ref.version is None:
        return text
    version = _check_version(ref.path, ref.version, raw=False)
    allowed = _VERSIONS[ref.path[0].kind if ref.path else None]
    return f"{text}?v={_encode(version) if _OPAQUE in allowed else version}"


def canonical_ref(text: str) -> str:
    """``text`` in canonical spelling (what Studio stores and compares)."""
    return format_ref(parse_ref(text))


def format_revision(rev: int, lineage: str) -> str:
    """``r<N>.<lineage>``, the version of a project revision."""
    text = f"r{rev}.{lineage}"
    if _REVISION_RE.fullmatch(text) is None:
        raise RefError("bad_version", f"{text!r} is not a revision")
    return text


def parse_revision(text: str) -> tuple[int, str]:
    """``(N, lineage)`` of ``r<N>.<lineage>``."""
    match = _REVISION_RE.fullmatch(text)
    if match is None:
        raise RefError("bad_version", f"{text!r} is not a revision")
    return int(match[1]), match[2]


class ResourceRef(ProtocolModel):
    """A reference on the wire: its URI and the text to show for it.

    The URI is the identity. It is checked on input and stored in canonical spelling
    (the escapes are rewritten, nothing else changes). The label is only for display.
    """

    uri: str
    """``isd://<project>/<kind>/<id>[…][?v=<version>]`` or ``isd:<kind>/<id>[…]``."""
    label: str | None = None
    """Display text, such as ``RNA-001:35-52``. Not part of the identity."""

    @field_validator("uri")
    @classmethod
    def _canonical(cls, value: str) -> str:
        try:
            return canonical_ref(value)
        except RefError as exc:
            raise ValueError(f"{exc} ({exc.reason})") from exc

    def parsed(self) -> ParsedRef:
        return parse_ref(self.uri)
