"""What a reference or a mention names in a project now, and what a read shows of it
(ADR 0003, section 1).

Everything is asked of one snapshot of the store, so that what an answer holds agrees.
Datasets, their records, experiments and artifacts are read; a reference to anything else,
and to what is inside a file, is ``unresolved`` so far.

Of an artifact's content Studio keeps copies of earlier versions (``snapshots.py``, ADR
0024): a content pin of one that is kept is ``stale``, and of one that is not, ``gone``.
Nothing else has an earlier version, so there another pin than the latest is ``gone``, but
for a pin from before a rename.
"""

import contextlib
import json
import os
import re
import sqlite3
from collections import Counter
from collections.abc import Callable, Collection, Iterator, Sequence
from dataclasses import dataclass
from functools import cache, partial
from pathlib import Path
from time import monotonic
from typing import Any, Final, Literal, NamedTuple, Protocol

from isd_studio.workspace import near, snapshots
from isd_studio.workspace.operations import folded_label
from isd_studio.workspace.projectfile import ISD_FOLDER
from isd_studio.workspace.store import (
    Aspect,
    Maker,
    StoreError,
    made_in,
    makers_in,
)
from isd_studio.workspace.versions import (
    details_revision,
    file_contents,
    resource_version,
)
from isd_studio.workspace.visibility import SEE_ALL
from isd_studio.workspace.words import say
from isd_workspace_protocol.reads import (
    ArtifactInfo,
    ArtifactVersion,
    Attribution,
    DatasetInfo,
    ExperimentInfo,
    JobInfo,
    Label,
    ListedArtifact,
    ListedDataset,
    ListedExperiment,
    ListedJob,
    ListedKind,
    ListedRecord,
    ListedSelection,
    Listing,
    MarkInfo,
    RecordInfo,
    ReferenceState,
    Resolved,
    Resource,
    ResourceMark,
    SelectionInfo,
    VersionList,
    WhyNotKept,
)
from isd_workspace_protocol.refs import (
    ParsedRef,
    ResourceRef,
    Segment,
    format_revision,
    parse_revision,
)
from isd_workspace_protocol.state import Actor
from isd_workspace_protocol.v1 import DatasetRecord

__all__ = [
    "Computations",
    "History",
    "View",
    "artifacts_at",
    "completed",
    "get",
    "history_of",
    "listing",
    "located",
    "mentioned",
    "path_in_project",
    "resolve",
    "resource_of",
    "versions_of",
]

# What a reference can name inside a resource.
_PARTS: Final = frozenset({"region", "pair", "residue", "row", "point"})
# What points at resources and is none itself.
_POINTERS: Final = frozenset({"mark", "selection"})

# ``@Dataset-7`` and its like: the names Studio gives itself, which no label can take.
# ASCII: caseless matching would else take ``ſ`` for ``s`` and ``ı`` and ``İ`` for ``i``,
# and there is no kind spelled so.
_NUMBERED: Final = re.compile(
    r"(dataset|experiment|artifact)-0*([0-9]{1,15})", re.IGNORECASE | re.ASCII
)
# What parts the ends of a stretch as it is written: a hyphen, an en dash, with which a
# range is shown, or two dots, as GenBank writes it.
_MARKS: Final = ("-", "\u2013", "..")
_TO: Final = f"(?:{'|'.join(map(re.escape, _MARKS))})"
# ``@RNA-001:35-52``, and ``@RNA-001:35``, a stretch of one. A record ID may itself hold
# a colon, so both are tried.
_WITH_REGION: Final = re.compile(
    rf"(.+):([1-9][0-9]{{0,14}})(?:{_TO}([1-9][0-9]{{0,14}}))?"
)
# No label is longer once composed, and composing takes time with the square of a run of
# combining marks (see ``operations``).
_LONGEST_LABEL_TYPED: Final = 400

# ``@RNA-001:`` and ``@RNA-001:35-``: a region half typed, which is no stretch yet. One
# point behind a position is not yet two, and may end a sentence.
_HALF_A_REGION: Final = re.compile(
    rf"(.+):(?:([1-9][0-9]{{0,14}}){_TO}([1-9][0-9]{{0,14}})?)?"
)
# What a word of a name or a record ID begins after. A class in a regular expression and in
# a GLOB alike.
_BEFORE_A_WORD: Final = "[-_./: ]"
# What reads as a region, however it is written, in a record ID or a name, which may hold
# line breaks.
_AS_A_REGION: Final = re.compile(_WITH_REGION.pattern, re.DOTALL)
# Characters of a name or a record ID that are folded, for the same reason as above.
_LONGEST_FOLDED: Final = 2000
# Record IDs that are not ASCII that one look through the IDs folds, in Python.
_MOST_FOLDED: Final = 20_000
# A later word is looked for in so many first characters of a record ID.
_WORDS_WITHIN: Final = 200
# From this many matches in one dataset, its records are walked in their order.
_MANY: Final = 500
# More records than a project holds, where all that match are wanted.
_EVERY: Final = 2**31
# What is looked for under a name that nothing has: so many are offered, and so many tried
# where some turn out not to be there for this reader.
_MOST_NEAR: Final = 5
_MOST_TRIED: Final = 20
# Beyond so many records none is looked for under another name, since each is looked at,
# and where SQLite cannot narrow them to so many, Python does not compare them.
_MOST_SEARCHED: Final = 1_000_000
_MOST_COMPARED: Final = 10_000
# A dataset's name with a slip is looked for before so many "/" at most, of those before
# which one is found.
_MOST_DATASETS_BEFORE: Final = 3
# Records are looked for under other names for so many seconds at most, and SQLite looks at
# the clock every so many of its steps.
_NEAR_SECONDS: Final = 1.0
_NEAR_STEPS: Final = 100_000
# An ID as SQLite is asked about it: with something before and after every number, and
# without what may stand between its parts.
_PADDED: Final = "('#' || records.id || '#')"
_PLAIN: Final = (
    "replace(replace(replace(replace(records.id, ' ', ''), '_', ''), '.', ''), '-', '')"
)
# An ID that is not ASCII, which SQLite cannot compare without capitals and accents.
_NOT_ASCII: Final = "length(records.id) < length(CAST(records.id AS BLOB))"
# What an ID that is looked at must be for a reference to hold it: SQLite ends a text at
# a NUL, so one with a NUL is known by its bytes.
_HELD: Final = "NOT instr(CAST(records.id AS BLOB), x'00') AND records.id <> ''"

_Info = (
    DatasetInfo
    | RecordInfo
    | ExperimentInfo
    | ArtifactInfo
    | MarkInfo
    | SelectionInfo
    | JobInfo
)


class Computations(Protocol):
    """The jobs and runs of a project, which are not in its database (ADR 0003, section
    6). ``db`` is the snapshot that the rest of the answer is read from."""

    def ready(self, ref: ParsedRef) -> None:
        """Ask what ``find`` will need that a snapshot must not wait for, before one is
        taken."""

    def ready_page(self, after: int, limit: int) -> None:
        """The same for ``listed``."""

    def find(
        self, db: sqlite3.Connection, kind: str, name: str
    ) -> tuple[str, Callable[[], JobInfo]] | None:
        """The name to show for the job or run, and what reads it; None where the
        project has no such job or run."""

    def listed(
        self, db: sqlite3.Connection, after: int, limit: int
    ) -> tuple[list[ListedJob], int]:
        """``limit`` jobs after the first ``after``, oldest first, and how many there
        are."""


@dataclass(frozen=True)
class View:
    """One snapshot of a project, and who reads it."""

    db: sqlite3.Connection
    """From :meth:`~isd_studio.workspace.store.ProjectStore.read`."""
    lineage: str
    rev: int
    uuid: str
    folder: Path
    actor: Actor
    sees_view: Callable[[], bool] = lambda: False
    """Whether an agent session holds ``workspace.view`` now; not used for another
    actor."""
    computations: Computations | None = None
    """Where there are none, a job or a run is ``unresolved``."""

    @property
    def sees_outside(self) -> bool:
        """Whether what lies outside the project folder is read for this actor: only for
        the person and ``local`` (ADR 0006, section 4)."""
        return self.actor.kind in ("person", "local")

    def ref(self, *path: tuple[str, object]) -> ParsedRef:
        return ParsedRef(self.uuid, tuple(Segment(k, str(i)) for k, i in path))

    def pinned(self, kind: str, number: int) -> ResourceRef:
        """A reference to a dataset, experiment or artifact that a row names, at its
        latest."""
        version = resource_version(self.db, self.lineage, kind, str(number))
        if version is None:  # something else than Studio wrote the database
            raise StoreError(f"{kind}/{number} is referred to and is not there")
        return ResourceRef(uri=str(self.ref((kind, number)).pinned(version)))


@dataclass(frozen=True)
class _Found:
    """What a reference without its pin names."""

    name: str
    """What to show for it."""
    latest: str | None
    """The version that a command's target takes; None where there is none yet."""
    info: Callable[[], _Info] | None = None
    also: str | None = None
    """Another pin that names the latest: the content of an artifact."""
    readable: bool = True
    labelled: str | None = None
    """Its path in the project, where it is of a kind that a label can name."""
    within: ResourceRef | None = None
    """A record's dataset."""
    changed: int | None = None
    """For an experiment or an artifact, the revision that last changed the thing itself,
    apart from its label."""
    kept: Callable[[str], bool] | None = None
    """Whether a copy is held of a content that the thing's file has had, for one who may
    read the file."""

    def state(self, pin: str | None) -> ReferenceState:
        # An older content of which there is a copy, whatever became of the latest.
        if (
            pin is not None
            and pin.startswith("sha256:")
            and pin != self.also
            and self.kept is not None
            and self.kept(pin)
        ):
            return "stale"
        if not self.readable:
            return "missing"
        if pin in (None, self.latest, self.also):
            return "current"
        return "stale" if self._renamed_since(pin) else "gone"

    def _renamed_since(self, pin: str) -> bool:
        """Only the label has changed since ``pin``: nothing of what it named is lost."""
        if self.changed is None or self.latest is None or not pin.startswith("r"):
            return False
        rev, lineage = parse_revision(pin)
        latest, current = parse_revision(self.latest)
        return lineage == current and self.changed <= rev < latest


def resolve(view: View, asked: ResourceRef) -> Resolved:
    """The state of one reference. A reference that this Studio does not understand keeps
    its own text."""
    ref = asked.parsed()
    found = _find(view, ref)
    if found is None:
        return Resolved(ref=ResourceRef(uri=asked.uri), state="unresolved")
    state = found.state(ref.version)
    uri = asked.uri
    if state == "current" and ref.version is None and found.latest is not None:
        uri = str(ref.pinned(found.latest))
    return Resolved(
        ref=ResourceRef(uri=uri, label=found.name), state=state, within=found.within
    )


@cache
def has_json() -> bool:
    """Whether SQLite has its JSON functions, which completing a mention needs. They are
    part of SQLite since 3.38; an older one may be built without them."""
    with contextlib.closing(sqlite3.connect(":memory:")) as db:
        try:
            db.execute("SELECT json_group_array(value) FROM json_each('[]')")
        except sqlite3.DatabaseError:
            return False
    return True


def _rows(
    db: sqlite3.Connection, columns: str, source: str, asked: tuple[str, ...] = ()
) -> list[list[Any]]:
    """The rows of ``SELECT <columns> <source>``, collected into one where SQLite can, as
    :func:`_one_row` says. A mention that is no list asks no more of JSON than this, and
    so is answered without it."""
    if has_json():
        each = f"SELECT json_group_array(json_array({columns})) {source}"
        return _one_row(db, each, asked)
    return [list(row) for row in db.execute(f"SELECT {columns} {source}", asked)]


def _one_row(
    db: sqlite3.Connection, sql: str, asked: tuple[str, ...] | dict[str, object] = ()
) -> list[Any]:
    """The JSON list into which ``sql`` collects its answer. Each step of a statement
    gives up Python's global lock and, beside a busy thread, waits for it again, so a
    look through many rows gives one."""
    got: list[Any] = json.loads(db.execute(sql, asked).fetchone()[0])
    return got


def mentioned(view: View, text: str) -> list[Resolved]:
    """Everything that the mention ``@text`` names (the details, "Mention forms"), which
    may be nothing. The forms that need the view (``@Dataset``, ``@selection``), a file or
    a model are not read yet."""
    matches = [_resolved(view, ref) for ref in _named(view, text)]
    return [match for match in matches if match.state != "unresolved"]


def completed(view: View, text: str, limit: int) -> tuple[list[Resolved], bool]:
    """Up to ``limit`` of what the mention ``@text`` may become, as it is typed, best first,
    and whether there is more than these (the details, "Completing a mention"). Each thing
    comes once, at its best place. Only what :func:`resolve` finds for this actor is listed
    or counted."""
    folding = _Folding(view.db)
    things = _things(view)
    found: dict[ParsedRef, Resolved] = {}
    records: dict[str, Resolved] = {}
    for ref in _candidates(view, text, things, folding, limit + 1):
        if ref in found:
            continue
        match = _listed(view, ref, records)
        if match.state != "unresolved":
            found[ref] = match
        if len(found) > limit:  # one more says that there is more
            break
    listed = dict(list(found.items())[:limit])
    more = len(found) > limit or folding.stopped
    if not (text or more):  # nothing typed lists no record, but there may be one
        one = f"SELECT EXISTS (SELECT 1 FROM records WHERE {_HELD})"
        more = bool(view.db.execute(one).fetchone()[0])
    return _told_apart(view, listed, things), more


class _GivenUp(Exception):
    """Looking for what was meant took too long, or would have compared too many."""


def _in_time(deadline: float) -> None:
    if monotonic() > deadline:
        raise _GivenUp


@contextlib.contextmanager
def _until(db: sqlite3.Connection, deadline: float) -> Iterator[None]:
    """A statement of ``db``, which is one read's own, that runs past ``deadline`` is given
    up."""
    db.set_progress_handler(lambda: monotonic() > deadline, _NEAR_STEPS)
    try:
        yield
    except sqlite3.OperationalError:
        _in_time(deadline)  # given up for its time, or else another fault
        raise
    finally:
        db.set_progress_handler(None, 0)


def near_names(view: View, text: str, listed: list[Resolved]) -> list[Resolved]:
    """Up to ``_MOST_NEAR`` of what the person may have meant by ``@text``, best first,
    where nothing that :func:`completed` ``listed`` is what they typed (the details, "What
    was meant"). None of them is one of ``listed``. Each is there for this actor, as what
    is listed is."""
    if "\0" in text or len(text) > near.LONGEST or not near.joined(near.bare(text)):
        return []
    deadline = monotonic() + _NEAR_SECONDS
    paths = [match.ref.parsed().path for match in listed]
    things = _things(view)
    behind = _behind_a_dataset(view, text, things)
    if _as_typed(text, behind, paths, things):
        return []
    unfinished = {
        folded_label(half)
        for rest in (text, *behind)
        if (half := _half_typed(rest)) is not None
    }
    # Beside what else was found only what differs in zeros, accents or separators is
    # offered: a name with slips is a worse guess than any that begins as typed.
    beside = any(
        len(path) != 2 or folded_label(path[1].id) not in unfinished for path in paths
    )
    # by the slips, then labels, names, numbered names and record IDs, then their order
    ranked: list[tuple[int, int, tuple[int, int], ParsedRef]] = []
    for order, thing in enumerate(things):
        if monotonic() > deadline:  # they are few, so this is a project out of the way
            return []
        names = (*thing.written, f"{thing.kind}-{thing.id}")
        for tier, name in enumerate(names):
            if name is not None and (slips := near.distance(text, name)) is not None:
                ref = view.ref((thing.kind, thing.id))
                ranked.append((slips, tier, (order, 0), ref))
    if view.actor.kind == "person":  # a frozen selection is the person's alone
        for resource, label in _rows(
            view.db,
            "resource, label",
            "FROM labels WHERE folded IS NOT NULL AND resource GLOB 'selection/*'",
        ):
            if (slips := near.distance(text, label)) is not None:
                kind, _, number = resource.partition("/")
                ref = view.ref((kind, number))
                ranked.append((slips, 0, (len(things), 0), ref))
    with contextlib.suppress(_GivenUp):  # all of the records that are meant, or none
        ranked += _near_records_of(view, text, things, behind, deadline)
    if beside:
        ranked = [each for each in ranked if each[0] == 0]
    ranked.sort(key=lambda found: found[:3])
    records: dict[str, Resolved] = {}
    found: dict[ParsedRef, Resolved] = {}
    tried: set[ParsedRef] = set()
    for *_, ref in ranked:
        if len(found) == _MOST_NEAR or len(tried) == _MOST_TRIED:
            break
        if ref in tried or ref.path in paths:
            continue
        tried.add(ref)
        match = _listed(view, ref, records)
        if match.state != "unresolved":
            found[ref] = match
    return _told_apart(view, found, things)


def _as_typed(
    text: str,
    behind: dict[str, list[int]],
    paths: list[tuple[Segment, ...]],
    things: list["_Thing"],
) -> bool:
    """Whether one of what was listed, given by its ``paths``, is what was typed, by ID,
    name or label and without regard to capitals. ``behind`` is ``text`` read as
    ``<dataset>/<record>``. The record of a half typed region is not."""
    typed = folded_label(text)
    written = {typed, *(folded_label(rest) for rest in behind)}
    numbered = re.sub("-0+", "-", text.lower())  # as :func:`_candidates` reads it
    names = {(t.kind, str(t.id)): (t.name, t.label, f"{t.kind}-{t.id}") for t in things}
    for path in paths:
        if len(path) == 3:  # only a region that was typed is listed
            return True
        if len(path) == 2:
            if folded_label(path[1].id) in written:
                return True
        else:  # a selection is listed for its whole label alone
            of = names.get((path[0].kind, path[0].id))
            if of is None or typed in of[:2] or numbered == of[2]:
                return True
    return False


def _near_records_of(
    view: View,
    text: str,
    things: list["_Thing"],
    behind: dict[str, list[int]],
    deadline: float,
) -> list[tuple[int, int, tuple[int, int], ParsedRef]]:
    """The records and regions that ``text`` may have been meant for, ranked as
    :func:`near_names` does. The ID, the dataset before it and both may hold slips, and a
    stretch goes along with the record that is found. Where ``behind`` says that what
    stands before a "/" names a dataset as it is, only that one is looked in."""
    datasets = sorted((t.id for t in things if t.kind == "dataset"), reverse=True)
    held = view.db.execute(  # the last position of a dataset is its length, or near it
        "SELECT SUM((SELECT MAX(position) FROM records WHERE dataset_id = d.id)) "
        "FROM datasets d"
    ).fetchone()[0]
    if (held or 0) > _MOST_SEARCHED:
        return []
    # what may be a record ID, in which datasets, and the slips it took to get there
    if behind:
        named = sorted({d for among in behind.values() for d in among}, reverse=True)
        readings = [(text, named, 0)]
        readings += [(rest, among, 0) for rest, among in behind.items()]
    else:
        readings = [(text, datasets, 0)]
        before = 0
        for at in (i for i, letter in enumerate(text) if letter == "/"):
            _in_time(deadline)
            head = text[:at]
            meant: dict[int, list[int]] = {}
            for thing in things:
                if thing.kind != "dataset":
                    continue
                names = (*thing.written, f"dataset-{thing.id}")
                apart = [near.distance(head, n) for n in names if n is not None]
                least = min((each for each in apart if each is not None), default=None)
                if least is not None:
                    meant.setdefault(least, []).append(thing.id)
            readings += [(text[at + 1 :], meant[cost], cost) for cost in sorted(meant)]
            before += bool(meant)
            if before == _MOST_DATASETS_BEFORE:
                break
    ranked: list[tuple[int, int, tuple[int, int], ParsedRef]] = []
    for rest, among, cost in readings:
        stretch = _stretch(rest)
        half = _half_typed(rest)
        sought: list[tuple[str, str | None]] = [(rest, None)]
        if stretch is not None:
            record, start, end = stretch
            sought.append((record, f"{start}-{end}"))
        elif half is not None:
            sought.append((half, None))
        for name, region in sought:
            found = _near_records(view, name, among, deadline)
            for slips, dataset, position, record in found:
                steps: list[tuple[str, object]] = [
                    ("dataset", dataset),
                    ("record", record),
                ]
                if region is not None:
                    steps.append(("region", region))
                order = (-dataset, position)
                ranked.append((cost + slips, 3, order, view.ref(*steps)))
    return ranked


def _near_records(
    view: View, name: str, datasets: list[int], deadline: float
) -> list[tuple[int, int, int, str]]:
    """The records of ``datasets`` that ``name`` may have been meant for, as the slips and
    the dataset, position and ID. Raises :class:`_GivenUp` past ``deadline``, and where
    more would have to be compared than ``_MOST_COMPARED``: a part of them would not say
    which is nearest."""
    if not near.joined(near.bare(name)):
        return []
    _in_time(deadline)
    found: dict[int, str] = {}
    for reading, _ in near.readings(name):
        narrow, asked = _narrowed(near.bare(reading))
        with _until(view.db, deadline):
            rows = _one_row(  # the row, not the position, not in the index of IDs
                view.db,
                "SELECT json_group_array(json_array(found, id)) FROM ("
                "SELECT records.rowid AS found, records.id AS id "
                "FROM json_each(:datasets) AS d "
                "CROSS JOIN records ON records.dataset_id = d.value "
                f"WHERE {narrow} AND {_HELD} LIMIT :rows)",
                asked | {"datasets": json.dumps(datasets), "rows": _MOST_COMPARED + 1},
            )
        found.update(rows)
    if len(found) > _MOST_COMPARED:
        raise _GivenUp
    meant: dict[str, int] = {}
    for record in found.values():
        _in_time(deadline)
        if (slips := near.distance(name, record)) is not None:
            meant[record] = slips
    if not meant:
        return []
    placed = _in_order(
        view.db,
        "SELECT value FROM json_each(:rows)",
        {
            "rows": json.dumps(
                [row for row, record in found.items() if record in meant]
            ),
            "most": _EVERY,
        },
    )
    return [
        (meant[record], dataset, position, record)
        for dataset, position, record in placed
    ]


def _narrowed(typed: str) -> tuple[str, dict[str, object]]:
    """What SQLite can ask of an ID that the bare name ``typed`` may have been meant for,
    which leaves none of those out, and the values for it. Python compares the rest."""
    letters = near.joined(typed)
    most = near.allowed(letters)
    asked: dict[str, object] = {
        # a bare name is no longer than an ID of ASCII has bytes, and an ID that is meant
        # has not many more bytes than the name has characters
        "least": len(letters) - most,
        "most": 4 * len(typed) + 64,
    }
    # the length first: it is quick, and spares a long ID all that follows
    wanted = [
        "length(CAST(records.id AS BLOB)) <= :most",
        f"(length(CAST(records.id AS BLOB)) >= :least OR {_NOT_ASCII})",
    ]
    values = near.numbers(typed)
    by_number = []  # then what leaves the fewest
    for n, value in enumerate(dict.fromkeys(values)):
        asked[f"n{n}"] = value
        by_number.append(f"instr(records.id, :n{n}) > 0")
    if values:  # the numbers whole but for zeros, in their order and as often
        asked["ordered"] = "*[^1-9]" + "".join(f"{value}[^0-9]*" for value in values)
        by_number.append(f"{_PADDED} GLOB :ordered")
        for n, value in enumerate(list(dict.fromkeys(values))[1:]):
            asked[f"w{n}"] = f"*[^1-9]{value}[^0-9]*"
            by_number.append(f"{_PADDED} GLOB :w{n}")
        asked["coarse"], asked["unusual"] = near.unusual_digits()
        numbers = " AND ".join(by_number)
        # an ID with numbers that Python alone can read is left to it
        unusual = "records.id GLOB :coarse AND records.id GLOB :unusual"
        wanted.append(f"({numbers} OR {_NOT_ASCII} AND {unusual})")
    else:
        wanted.append("records.id NOT GLOB '*[0-9]*'")
    # of the longest stretch without a digit, one of the pieces that the slips leave whole
    run = max(re.split("[0-9]+", re.sub("[ _.-]", "", typed)), key=len)
    if len(run) > 2 * most:
        cut = near.pieces(run, 2 * most + 1)
        for n, piece in enumerate(cut):
            asked[f"s{n}"] = f"*{'*'.join(map(_either_case, piece))}*"
            asked[f"p{n}"] = f"*{_either_case(piece)}*"
        # first whether its letters are there in order, which is quick and rules out
        # most: only the rest have their separators taken out
        for form, name in (("records.id", "s"), (_PLAIN, "p")):
            one_of = " OR ".join(f"{form} GLOB :{name}{n}" for n in range(len(cut)))
            wanted.append(f"({one_of} OR {_NOT_ASCII})")
    return " AND ".join(wanted), asked


def _listed(view: View, ref: ParsedRef, records: dict[str, Resolved]) -> Resolved:
    """:func:`resolve`, asked for one record of each dataset in ``records``, since it takes
    several statements: the records of one are pinned alike and lie within the same, and
    one that a look through the IDs gave is there."""
    if len(ref.path) != 2:  # a region may reach past its record, and things differ
        return _resolved(view, ref)
    dataset, record = (segment.id for segment in ref.path)
    alike = records.get(dataset)
    if alike is None:
        match = _resolved(view, ref)
        if match.state != "unresolved":
            records[dataset] = match
        return match
    pinned = ParsedRef(ref.project, ref.path, alike.ref.parsed().version)
    return alike.model_copy(update={"ref": ResourceRef(uri=str(pinned), label=record)})


def _told_apart(
    view: View, listed: dict[ParsedRef, Resolved], things: list["_Thing"]
) -> list[Resolved]:
    """The matches, ``shared`` where the text that one is shown by does not say which is
    meant: something else that the reader sees, listed or not, is shown by it too, or
    another dataset has a record of the same ID. Only there must a list and a text say
    more, such as a record's dataset. Names are compared as they are here, IDs as they are
    written, and the records are asked once for all the matches."""
    if not listed:
        return []
    # by its path in the project, what a thing is shown by, folded
    shown = {f"{t.kind}/{t.id}": t.label or t.name for t in things}
    if view.actor.kind == "person":  # a frozen selection is the person's alone
        shown |= dict(
            _one_row(
                view.db,
                "SELECT json_group_array(json_array(l.resource, l.folded)) "
                "FROM selections s JOIN labels l ON l.resource = 'selection/' || s.id "
                "WHERE l.folded IS NOT NULL",
            )
        )
    alike = Counter(shown.values())
    texts = [str(match.ref.label) for match in listed.values()]
    # What a record or a thing is shown by that reads as a region, with that region.
    regions = {
        text: region
        for ref, text in zip(listed, texts, strict=True)
        if len(ref.path) < 3 and (region := _stretch(text, _AS_A_REGION))
    }
    bases = [record for record, _, _ in regions.values()]
    records = [ref.path[1].id for ref in listed if len(ref.path) > 1]
    # every text that each region among the matches can be written as
    spelled = {
        ref: _written(ref.path[1].id, ref.path[2].id)
        for ref in listed
        if len(ref.path) > 2
    }
    ids = (
        texts
        + records
        + bases
        + [each for all_of in spelled.values() for each in all_of]
    )
    # CROSS JOIN keeps the datasets outside, so that each is asked by its index of IDs.
    # Of each ID: how many datasets have it, and the longest of the records that a text
    # reads as a region of.
    held = {
        record: (datasets, longest)
        for record, datasets, longest in _one_row(
            view.db,
            "SELECT json_group_array(json_array(id, datasets, longest)) FROM ("
            "SELECT r.id AS id, COUNT(*) AS datasets, MAX(CASE WHEN r.id IN "
            "(SELECT value FROM json_each(:bases)) THEN length(r.sequence) END) "
            "AS longest FROM datasets d CROSS JOIN records r ON r.dataset_id = d.id "
            "AND r.id IN (SELECT value FROM json_each(:ids)) GROUP BY r.id)",
            {
                "bases": json.dumps(bases, ensure_ascii=False),
                "ids": json.dumps(ids, ensure_ascii=False),
            },
        )
    }

    def a_region(text: str) -> bool:
        record, _, end = regions.get(text, ("", 0, 0))
        return record in held and end <= held[record][1]

    matches = []
    for ref, match in listed.items():
        text = str(match.ref.label)
        if len(ref.path) > 2:  # a region, which may be written as an ID or a name reads
            shared = held[ref.path[1].id][0] > 1 or any(
                each in held or _folded(each) in alike for each in spelled[ref]
            )
        elif len(ref.path) > 1:  # a record, of one of those datasets
            shared = held[ref.path[1].id][0] > 1 or _folded(text) in alike
            shared = shared or a_region(text)
        else:
            own = shown.get(path_in_project(ref))
            shared = text in held or a_region(text)
            shared = shared or (own is not None and alike[own] > 1)
        matches.append(match.model_copy(update={"shared": shared}))
    return matches


def _named(
    view: View,
    text: str,
    things: list["_Thing"] | None = None,
    *,
    in_a_list: bool = False,
) -> list[ParsedRef]:
    """What ``text`` can name by the forms that are read, there or not. A record ID with a
    space is chosen as a chip, so only a list names such a record."""
    refs: list[ParsedRef] = []
    numbered = _NUMBERED.fullmatch(text)
    if numbered is not None and int(numbered[2]) > 0:  # no label can take such a name
        refs.append(view.ref((numbered[1].lower(), int(numbered[2]))))
    labelled = None
    if len(text) <= _LONGEST_LABEL_TYPED:
        labelled = view.db.execute(
            "SELECT resource FROM labels WHERE folded = ?", (folded_label(text),)
        ).fetchone()
    if labelled is not None:
        kind, _, number = str(labelled["resource"]).partition("/")
        refs.append(view.ref((kind, number)))
    if "\0" not in text:  # a record ID with one has no reference at all
        refs += _as_record(view, text, spaced=in_a_list)
        behind = _behind_a_dataset(view, text, things)
        for rest, datasets in reversed(behind.items()):
            refs += _as_record(view, rest, datasets, spaced=in_a_list)
    return refs


def _as_record(
    view: View, text: str, among: Collection[int] | None = None, *, spaced: bool
) -> list[ParsedRef]:
    """The records that ``text`` names as an ID, and then as a region of one, of the
    datasets ``among`` where given; an ID with a space only where ``spaced``."""
    refs = [
        view.ref(("dataset", d), ("record", text))
        for d in (_with(view, text, among) if spaced or " " not in text else [])
    ]
    stretch = _stretch(text)
    if stretch is not None and (spaced or " " not in stretch[0]):
        record, start, end = stretch
        refs += [
            view.ref(("dataset", d), ("record", record), ("region", f"{start}-{end}"))
            for d in _with(view, record, among)
        ]
    return refs


def _stretch(
    text: str, reading: re.Pattern[str] = _WITH_REGION
) -> tuple[str, int, int] | None:
    """The record ID and the first and last position of the region that ``text`` reads
    as, if it does."""
    read = reading.fullmatch(text)
    if read is None:
        return None
    start, end = int(read[2]), int(read[3] or read[2])
    return (read[1], start, end) if start <= end else None


def _written(record: str, region: str) -> list[str]:
    """Every text that the region ``<from>-<to>`` of ``record`` can be written as."""
    first, _, last = region.partition("-")
    ends = [f"{first}{mark}{last}" for mark in _MARKS]
    if first == last:  # one position is written by itself
        ends.append(first)
    return [f"{record}:{each}" for each in ends]


def _half_typed(text: str) -> str | None:
    """The record ID of which ``text`` is a region half typed."""
    half = _HALF_A_REGION.fullmatch(text)
    if half is None:
        return None
    record, start, end = half.groups()
    # "35-5" is on the way to "35-52"
    return record if end is None or int(end) < int(start) else None


def _behind_a_dataset(
    view: View, text: str, things: list["_Thing"] | None = None
) -> dict[str, list[int]]:
    """``text`` read as ``<dataset>/<record>``: what stands behind a "/", with the datasets,
    newest first, that what stands before it names by label, name or ``Dataset-<number>``.

    Names and record IDs may hold "/" themselves, so the separator may be any of them. Each
    dataset tells which, by the "/" in its own name: the datasets are read once, and no
    "/" is asked about by itself. ``things`` has them where they were read already."""
    if "/" not in text:
        return {}
    if things is None:
        things = _things(view, "dataset")
    typed = folded_label(text)
    head, _, tail = text.partition("/")
    numbered = _NUMBERED.fullmatch(head)
    datasets = [thing for thing in things if thing.kind == "dataset"]
    behind: dict[str, list[int]] = {}
    for dataset in sorted(datasets, key=lambda thing: thing.id, reverse=True):
        rests = [  # folding neither adds nor takes away a "/"
            text.split("/", form.count("/") + 1)[-1]
            for form in (dataset.name, dataset.label)
            if form is not None and typed.startswith(f"{form}/")
        ]
        number = ("dataset", dataset.id)
        if numbered and (numbered[1].lower(), int(numbered[2])) == number:
            rests.append(tail)
        for rest in dict.fromkeys(rests):
            behind.setdefault(rest, []).append(dataset.id)
    return behind


def _candidates(
    view: View, text: str, things: list["_Thing"], folding: "_Folding", most: int
) -> Iterator[ParsedRef]:
    """What ``text`` may become, best first, some of it more than once. Nothing is asked
    before it is wanted. A look through the records gives up to ``most``, which is enough
    where ``most`` different things are wanted of everything together."""
    if "\0" in text:  # nothing with a reference holds one, and SQLite ends a text there
        return
    # so that an exact name is first
    yield from _named(view, text, things, in_a_list=True)
    scoped = _behind_a_dataset(view, text, things)
    newest = sorted((t.id for t in things if t.kind == "dataset"), reverse=True)
    # A record is found for a region as it is without one: by its ID as written first, then
    # by those that differ from it in capitals. By its ID alone or behind its dataset.
    readings = ((text, None), *scoped.items())
    for rest, among in readings:
        stretch = _stretch(rest)
        if stretch is not None:  # as written, ``_named`` has given it
            record, start, end = stretch
            for dataset, other in _in_any_capitals(
                view, record, among or newest, folding
            ):
                region = ("region", f"{start}-{end}")
                yield view.ref(("dataset", dataset), ("record", other), region)
    for rest, among in readings:  # the record of a half typed region
        half = _half_typed(rest)
        if half is not None:
            for number in reversed(_with(view, half, among)):
                yield view.ref(("dataset", number), ("record", half))
            for dataset, other in _in_any_capitals(
                view, half, among or newest, folding
            ):
                yield view.ref(("dataset", dataset), ("record", other))
    typed = folded_label(text)
    begins = re.compile(re.escape(typed)).match
    word_begins = re.compile(_BEFORE_A_WORD + re.escape(typed)).search
    letters = _either_case(typed)
    # ``@Experiment-004`` is Experiment-4, and ASCII only, as ``_NUMBERED`` says
    numbered = re.sub("-0+", "-", text.lower())
    # The ID that SQLite looks at; "+" keeps it from putting the records in ID order.
    for fits, column, glob, within in (
        (begins, "+id", f"{letters}*", _to_the_start_of(typed)),
        (
            word_begins,
            f"substr(id, 1, {_WORDS_WITHIN})",
            f"*{_BEFORE_A_WORD}{letters}*",
            _WORDS_WITHIN,
        ),
    ):
        for thing in things:
            if thing.label is not None and fits(thing.label):
                yield view.ref((thing.kind, thing.id))
        for thing in things:
            if fits(thing.name):
                yield view.ref((thing.kind, thing.id))
        if fits is begins:  # the names that Studio gives, such as ``Dataset-7``
            for thing in things:
                if f"{thing.kind}-{thing.id}".startswith(numbered):
                    yield view.ref((thing.kind, thing.id))
            # behind "<dataset>/" only beginnings
            for rest, datasets in scoped.items():
                behind = folded_label(rest)
                yield from _records(
                    view,
                    datasets,
                    column="+id",
                    glob=f"{_either_case(behind)}*",
                    folding=folding,
                    within=_to_the_start_of(behind),
                    fits=re.compile(re.escape(behind)).match,
                    most=most,
                )
        if typed:  # with nothing typed no record is listed: there are thousands
            yield from _records(
                view,
                newest,
                column=column,
                glob=glob,
                folding=folding,
                within=within,
                fits=fits,
                most=most,
            )


def _in_any_capitals(
    view: View, record: str, datasets: list[int], folding: "_Folding"
) -> Iterator[tuple[str, str]]:
    """The records of ``datasets``, as dataset and ID, whose ID is ``record`` but for
    capitals, or for how an accent is written: all of them, in :func:`_records`'s
    order."""
    typed = folded_label(record)
    for ref in _records(
        view,
        datasets,
        column="+id",
        glob=_either_case(typed),
        folding=folding,
        within=_to_the_start_of(typed),
        fits=re.compile(re.escape(typed)).fullmatch,
        most=_EVERY,
    ):
        dataset, found = (segment.id for segment in ref.path)
        yield dataset, found


def _to_the_start_of(typed: str) -> int:
    """So many first characters of a record ID as to tell whether it begins with
    ``typed``, which may be folded from several times as many."""
    return max(_WORDS_WITHIN, min(4 * len(typed) + 32, _LONGEST_FOLDED))


class _Thing(NamedTuple):
    """A dataset, experiment or artifact, as what is typed is matched with it."""

    kind: str
    id: int
    name: str
    """Folded."""
    label: str | None
    """Folded."""
    written: tuple[str | None, str]
    """The label and the name with their capitals, which tell the parts of them; of the
    name no more than is folded."""


# For each kind of thing, its table and its place among things of one time.
_THINGS: Final = {
    "dataset": ("datasets", 1),
    "experiment": ("experiments", 2),
    "artifact": ("artifacts", 3),
}


def _things(view: View, *kinds: str) -> list[_Thing]:
    """Every thing of these kinds, of all where none is given, newest first; one that
    version 1.0 made has no time and comes last. They are few beside the records, so they
    are matched in Python."""
    each = " UNION ALL ".join(
        f"SELECT '{kind}' AS kind, {rank} AS rank, id, name, created FROM {table}"
        for kind, (table, rank) in _THINGS.items()
        if not kinds or kind in kinds
    )
    rows = _rows(
        view.db,
        "t.created, t.rank, t.id, t.kind, t.name, l.folded, l.label",
        f"FROM ({each}) t LEFT JOIN labels l ON l.resource = t.kind || '/' || t.id",
    )
    rows.sort(key=lambda row: (row[0] or "", -row[1], row[2]), reverse=True)
    return [
        _Thing(kind, number, _folded(name), folded, (label, name[:_LONGEST_FOLDED]))
        for _, _, number, kind, name, folded, label in rows
    ]


def _records(
    view: View,
    datasets: list[int],
    *,
    column: str,
    glob: str,
    folding: "_Folding",
    within: int,
    fits: Callable[[str], object],
    most: int,
) -> Iterator[ParsedRef]:
    """The first ``most`` records of ``datasets``, a dataset after the other and each one's
    in its order, whose ID fits as it is written, where SQLite looks for ``glob`` in
    ``column``, or whose first ``within`` characters ``fits`` once folded."""
    found: list[list[Any]] = []
    # the first dataset often has enough by itself, which spares looking at the others
    for some in (datasets[:1], datasets[1:]):
        if some and len(found) < most:
            written = f"{column} GLOB :glob AND {_HELD}"
            found += _as_written(view.db, some, written, glob, most - len(found))
    # one that fits only once folded matters where it comes before the last of these
    last = (found[-1][0], found[-1][1]) if len(found) == most else None
    rows = folding.rows(datasets, last, within, fits)
    if rows:
        more = _in_order(
            view.db,
            "SELECT value FROM json_each(:rows)",
            {"rows": json.dumps(rows), "most": most},
        )
        each = {(row[0], row[1]): row for row in found + more}
        found = sorted(each.values(), key=_place)[:most]
    for dataset, _, record in found:
        yield view.ref(("dataset", dataset), ("record", record))


def _as_written(
    db: sqlite3.Connection, datasets: list[int], fits: str, glob: str, most: int
) -> list[list[Any]]:
    """The first ``most`` of the records that :func:`_records` finds as they are written,
    as dataset, position and ID.

    The IDs are looked at in their index, which is small beside the records with their
    sequences. Where few of a dataset's fit, those are fetched and put in order; where
    ``_MANY`` do, the dataset is walked in its order until there are enough."""
    asked: dict[str, object] = {
        "datasets": json.dumps(datasets),
        "glob": glob,
        # never less than is wanted, so that a dataset that is walked has all of it
        "many": max(_MANY, most),
    }
    probed = _one_row(
        db,
        "SELECT json_group_array(json_array(d.value, json(("
        "SELECT CASE WHEN COUNT(*) < :many THEN json_group_array(rowid) END FROM ("
        f"SELECT rowid FROM records WHERE dataset_id = d.value AND {fits} "
        "LIMIT :many))))) FROM json_each(:datasets) AS d",
        asked,
    )
    few: list[int] = []
    walked = None
    for dataset, rows in probed:
        if rows is None:  # it has enough by itself, so what follows is not wanted
            walked = dataset
            break
        few += rows
        if len(few) >= most:
            break
    if not few and walked is None:
        return []
    return _in_order(
        db,
        "SELECT value FROM json_each(:rows) UNION ALL SELECT rowid FROM ("
        f"SELECT rowid FROM records WHERE dataset_id = :walked AND {fits} "
        "ORDER BY position LIMIT :most)",
        {"rows": json.dumps(few), "walked": walked, "glob": glob, "most": most},
    )


def _place(row: list[Any]) -> tuple[int, int]:
    """Where a record, as dataset, position and ID, stands among those found."""
    return -row[0], row[1]


def _in_order(
    db: sqlite3.Connection, which: str, asked: dict[str, object]
) -> list[list[Any]]:
    """The first ``:most`` records of the rows that the query ``which`` gives, as dataset,
    position and ID: the newest dataset's first and each one's in its order."""
    found = _one_row(
        db,
        "SELECT json_group_array(json_array(dataset_id, position, id)) FROM ("
        "SELECT dataset_id, position, id FROM records "
        f"WHERE rowid IN ({which}) ORDER BY dataset_id DESC, position LIMIT :most)",
        asked,
    )
    # an aggregate does not promise to keep the order of what it is given
    return sorted(found, key=_place)


class _Folding:
    """The record IDs that SQLite cannot compare with what is typed: those that are not
    ASCII, which also match it once both are folded. Python folds them, at most
    ``_MOST_FOLDED`` in one look. Where there are more, ``stopped`` says that something may
    be left out: such an ID then matches only as it is written."""

    def __init__(self, db: sqlite3.Connection) -> None:
        self.stopped = False
        self._db = db
        self._looked: dict[object, list[tuple[int, str]]] = {}

    def rows(
        self,
        datasets: list[int],
        last: tuple[int, int] | None,
        within: int,
        fits: Callable[[str], object],
    ) -> list[int]:
        """The rows of those IDs of ``datasets`` of which ``fits`` gives something for the
        first ``within`` characters, folded. With ``last``, a dataset and a position, only
        of what comes before it: the newer datasets, and that one up to there."""
        key = (tuple(datasets), last, within)
        if key not in self._looked:
            dataset, position = last or (None, None)
            folds = f"{_NOT_ASCII} AND {_HELD}"
            ids = _one_row(
                self._db,
                "SELECT json_group_array(json_array(found, head)) FROM ("
                "SELECT records.rowid AS found, substr(records.id, 1, :within) AS head "
                "FROM json_each(:datasets) AS d "
                "CROSS JOIN records ON records.dataset_id = d.value "
                f"WHERE d.value IS NOT :last AND {folds} "
                "UNION ALL "
                "SELECT records.rowid, substr(records.id, 1, :within) FROM records "
                "WHERE records.dataset_id = :last AND records.position <= :position "
                f"AND {folds} LIMIT :most)",
                {
                    "datasets": json.dumps(
                        [d for d in datasets if dataset is None or d >= dataset]
                    ),
                    "last": dataset,
                    "position": position,
                    "within": within,
                    "most": _MOST_FOLDED + 1,
                },
            )
            self.stopped = self.stopped or len(ids) > _MOST_FOLDED
            self._looked[key] = [
                (row, _folded(head)) for row, head in ids[:_MOST_FOLDED]
            ]
        return [row for row, folded in self._looked[key] if fits(folded) is not None]


def _folded(name: str) -> str:
    name = name[:_LONGEST_FOLDED]
    # ASCII, as most names are, folds to its lower case, which is much the faster
    return name.lower() if name.isascii() else folded_label(name)


def _either_case(typed: str) -> str:
    """A GLOB for ``typed``, which is folded: its ASCII letters in either case and all else
    as written, ``*`` and ``?`` too. LIKE ignores case by itself, but cannot ask for one of
    several characters before a word."""
    return "".join(
        f"[{c}{c.upper()}]" if "a" <= c <= "z" else f"[{c}]" if c in "*?[" else c
        for c in typed
    )


def get(view: View, ref: ParsedRef) -> Resource | None:
    """What the reference names, as it is now, and the state of the reference. None where
    it is ``unresolved``."""
    found = _find(view, ref)
    if found is None or found.info is None:
        return None
    latest = ref.unpinned() if found.latest is None else ref.pinned(found.latest)
    pointer = ref.path[0].kind in _POINTERS
    return Resource(
        lineage=view.lineage,
        rev=view.rev,
        ref=ResourceRef(uri=str(latest), label=found.name),
        state=found.state(ref.version),
        label=None if found.labelled is None else _label(view, found.labelled),
        info=found.info(),
        marks=[] if pointer else _marks_on(view, ref),
    )


def newest_artifact(view: View, has_path: Callable[[str], bool]) -> Resource | None:
    """The newest artifact whose file is in the project's folder at a path that
    ``has_path`` takes, as ``.isd/`` keeps it: relative, with ``/``."""
    rows = view.db.execute(
        "SELECT id, path FROM artifacts WHERE storage = 'project' ORDER BY id DESC"
    )
    number = next((row["id"] for row in rows if has_path(row["path"])), None)
    return None if number is None else get(view, view.ref(("artifact", number)))


def artifacts_at(view: View, paths: Collection[str]) -> dict[str, ResourceRef]:
    """The artifact registered at each of ``paths`` of the project folder that has one,
    the newest where several are, pinned at its latest and with its label."""
    rows = view.db.execute(
        "SELECT id, name, path FROM artifacts WHERE storage = 'project' ORDER BY id"
    )
    newest = {row["path"]: (row["id"], row["name"]) for row in rows}
    found = {}
    for path in set(paths) & newest.keys():
        number, name = newest[path]
        label = _shown(view, f"artifact/{number}", name)
        pinned = view.pinned("artifact", number)
        found[path] = pinned.model_copy(update={"label": label})
    return found


def resource_of(ref: ParsedRef) -> ParsedRef:
    """The resource that ``ref`` is in: ``ref`` without its pin and the part."""
    path = ref.path
    while path and path[-1].kind in _PARTS:
        path = path[:-1]
    return ParsedRef(ref.project, path, None, ref.unknown)


def path_in_project(ref: ParsedRef) -> str:
    """``ref`` without the project, as rows keep it: a copy of the folder, which gets
    another UUID, keeps what it knew."""
    return str(ref).removeprefix(f"isd://{ref.project}").removeprefix("/")


def _marks_on(view: View, ref: ParsedRef) -> list[ResourceMark]:
    rows = view.db.execute(
        "SELECT mark, dismissed FROM marks WHERE resource = ? AND replaced = 0 "
        "ORDER BY number",
        (path_in_project(resource_of(ref)),),
    )
    return [
        ResourceMark.model_validate(
            {**json.loads(row["mark"]), "dismissed": bool(row["dismissed"])}
        )
        for row in rows
    ]


# For each kind that is listed: its table, the column that orders it, and the column that
# names what it is listed in.
_LISTS: Final[dict[ListedKind, tuple[str, str, str | None]]] = {
    "dataset": ("datasets", "id", None),
    "record": ("records", "position", "dataset_id"),
    "experiment": ("experiments", "id", None),
    "artifact": ("artifacts", "id", "experiment_id"),
    "selection": ("selections", "number", None),
}
_PARENTS: Final = {"dataset_id": "datasets", "experiment_id": "experiments"}


def listing(
    view: View,
    kind: ListedKind,
    *,
    within: int | None = None,
    after: int = 0,
    limit: int,
) -> Listing | None:
    """One page of the list: up to ``limit`` of what comes after ``after``, which is a
    record's position or an ID. ``within`` is the dataset of the records, which they need,
    or the experiment of the artifacts. None where that dataset or experiment is not there.

    Neither a position nor an ID is ever another's, and IDs only rise, so what is written
    between two pages is on a later page or on none, and nothing comes twice.
    """
    assert within is not None or kind != "record"  # positions are a dataset's
    # A frozen selection is the person's until it is sent with a message.
    if kind == "selection" and view.actor.kind != "person":
        return Listing(lineage=view.lineage, rev=view.rev, total=0, items=[], next=None)
    if kind == "job":
        jobs: list[ListedJob] = []
        total = 0
        if view.computations is not None:
            jobs, total = view.computations.listed(view.db, after, limit)
        # places passed, not items given: one that cannot be read keeps its place
        on = after + limit
        return Listing(
            lineage=view.lineage,
            rev=view.rev,
            total=total,
            items=list(jobs),
            next=on if on < total else None,
        )
    table, order, parent = _LISTS[kind]
    where = ""
    held: tuple[int, ...] = ()
    if within is not None:
        assert parent is not None
        if _row(view, _PARENTS[parent], within) is None:
            return None
        where, held = f"{parent} = ?", (within,)
    columns = (  # a page of records does not read their sequences out
        'position, id, length(sequence) AS length, target, "group", split, dataset_id'
        if kind == "record"
        else "*"
    )
    rows = view.db.execute(
        f"SELECT {columns} FROM {table} WHERE {order} > ? "
        f"{'AND ' + where if where else ''} ORDER BY {order} LIMIT ?",
        (after, *held, limit + 1),  # one more says whether there is a next page
    ).fetchall()
    total = view.db.execute(
        f"SELECT COUNT(*) FROM {table} {'WHERE ' + where if where else ''}", held
    ).fetchone()[0]
    page = rows[:limit]
    return Listing(
        lineage=view.lineage,
        rev=view.rev,
        total=total,
        items=list(_items(view, kind, page)),
        next=page[-1][order] if len(rows) > limit else None,
    )


def _items(
    view: View, kind: ListedKind, rows: list[sqlite3.Row]
) -> Sequence[
    ListedDataset | ListedRecord | ListedExperiment | ListedArtifact | ListedSelection
]:
    def shown(number: int, name: str) -> ResourceRef:
        ref = view.pinned(kind, number)
        return ref.model_copy(update={"label": _shown(view, f"{kind}/{number}", name)})

    match kind:
        case "dataset":
            return [
                ListedDataset(
                    kind=kind,
                    ref=shown(row["id"], row["name"]),
                    name=row["name"],
                    record_count=view.db.execute(
                        "SELECT COUNT(*) FROM records WHERE dataset_id = ?",
                        (row["id"],),
                    ).fetchone()[0],
                )
                for row in rows
            ]
        case "record":
            # An ID with a NUL, which an import takes, has no reference: it is left out, and
            # the positions of the others show where.
            rows = [row for row in rows if "\0" not in row["id"]]
            if not rows:
                return []
            dataset = view.pinned("dataset", rows[0]["dataset_id"]).parsed()
            return [
                ListedRecord(
                    kind=kind,
                    ref=ResourceRef(
                        uri=str(
                            ParsedRef(
                                dataset.project,
                                (*dataset.path, Segment("record", row["id"])),
                                dataset.version,
                            )
                        ),
                        label=row["id"],
                    ),
                    position=row["position"],
                    id=row["id"],
                    length=row["length"],
                    target=row["target"],
                    group=row["group"],
                    split=row["split"],
                )
                for row in rows
            ]
        case "experiment":
            return [
                ListedExperiment(
                    kind=kind,
                    ref=shown(row["id"], row["name"]),
                    name=row["name"],
                    dataset=view.pinned("dataset", row["dataset_id"]),
                )
                for row in rows
            ]
        case "selection":
            frozen = [json.loads(row["selection"]) for row in rows]
            return [
                ListedSelection(
                    kind=kind,
                    ref=ResourceRef(
                        uri=str(view.ref(("selection", each["id"]))),
                        label=each["summary"],
                    ),
                    source=each["source"],
                    summary=each["summary"],
                )
                for each in frozen
            ]
        case "artifact":
            return [
                ListedArtifact(
                    kind=kind,
                    ref=shown(row["id"], row["name"]),
                    state="current"
                    if _readable(view, row["storage"], row["path"])
                    else "missing",
                    name=row["name"],
                    artifact_kind=row["kind"],
                    experiment=view.pinned("experiment", row["experiment_id"]),
                    storage=row["storage"],
                    path=_artifact_path(view, row["storage"], row["path"]),
                )
                for row in rows
            ]
        case "job":
            raise AssertionError("jobs are listed by the project's computations")


def _resolved(view: View, ref: ParsedRef) -> Resolved:
    return resolve(view, ResourceRef(uri=str(ref)))


def _with(view: View, record: str, among: Collection[int] | None = None) -> list[int]:
    """The datasets that have a record of this ID, of those ``among`` where given."""
    if not record:  # no reference holds an empty ID
        return []
    # CROSS JOIN keeps the datasets outside, so that each is asked by its index of IDs
    found = _rows(
        view.db,
        "d.id",
        "FROM datasets d CROSS JOIN records r ON r.dataset_id = d.id AND r.id = ?",
        (record,),
    )
    return sorted(d for (d,) in found if among is None or d in among)


def _find(view: View, ref: ParsedRef) -> _Found | None:
    # A reference to another project is not looked up, and that project is not opened.
    if ref.unknown or ref.project != view.uuid:
        return None
    kinds = tuple(segment.kind for segment in ref.path)
    ids = [segment.id for segment in ref.path]
    match kinds:
        case ():
            return _project(view)
        case ("dataset",):
            return _dataset(view, int(ids[0]))
        case ("dataset", "record"):
            return _record(view, int(ids[0]), ids[1])
        case ("dataset", "record", "region" | "pair"):
            first, _, last = ids[2].partition("-")
            return _record(
                view, int(ids[0]), ids[1], part=(kinds[2], int(first), int(last))
            )
        case ("experiment",):
            return _experiment(view, int(ids[0]))
        case ("artifact",):
            return _artifact(view, int(ids[0]))
        case ("mark",):
            return _mark(view, ids[0])
        case ("selection",):
            return _selection(view, ids[0])
        case ("job" | "run",) if view.computations is not None:
            found = view.computations.find(view.db, kinds[0], ids[0])
            return None if found is None else _Found(found[0], None, found[1])
    return None


def _mark(view: View, name: str) -> _Found | None:
    row = view.db.execute(
        "SELECT mark, dismissed, replaced FROM marks WHERE id = ?", (name,)
    ).fetchone()
    if row is None:
        return None
    mark = json.loads(row["mark"])
    flags = {key: bool(row[key]) for key in ("dismissed", "replaced")}
    info = {**mark, **flags, "kind": "mark"}
    return _Found(mark["summary"], None, lambda: MarkInfo.model_validate(info))


def _selection(view: View, name: str) -> _Found | None:
    """The current one for whoever sees the person's view; a frozen one for the person
    alone, until it is sent with a message (ADR 0003, section 5)."""
    if name == "current":
        if view.actor.kind not in SEE_ALL and not view.sees_view():
            return None
        query, held = "SELECT value FROM state WHERE key = ?", "selection"
    elif view.actor.kind == "person":
        query, held = "SELECT selection FROM selections WHERE id = ?", name
    else:
        return None
    row = view.db.execute(query, (held,)).fetchone()
    selection = None if row is None else json.loads(row[0])
    if selection is None:  # never made, or nothing is selected
        return None
    info = {**selection, "kind": "selection"}
    return _Found(
        selection["summary"], None, lambda: SelectionInfo.model_validate(info)
    )


def _project(view: View) -> _Found:
    latest = None if view.rev == 0 else format_revision(view.rev, view.lineage)
    return _Found("project", latest)


def _row(view: View, table: str, number: int) -> sqlite3.Row | None:
    row: sqlite3.Row | None = view.db.execute(
        f"SELECT * FROM {table} WHERE id = ?", (number,)
    ).fetchone()
    return row


def _label(view: View, resource: str) -> Label | None:
    row = view.db.execute(
        "SELECT label, rev FROM labels WHERE resource = ?", (resource,)
    ).fetchone()
    if row is None or row["label"] is None:
        return None
    return Label(text=row["label"], set_by=_by(made_in(view.db, row["rev"])))


def _shown(view: View, resource: str, name: str) -> str:
    label = _label(view, resource)
    return name if label is None else label.text


def _shown_ref(
    view: View,
    kind: Literal["dataset", "experiment", "artifact"],
    number: int,
    name: str | None = None,
) -> ResourceRef:
    """:meth:`View.pinned`, with what to show for it: ``name`` is the one of its row."""
    ref = view.pinned(kind, number)
    if name is None:
        row = _row(view, f"{kind}s", number)
        assert row is not None  # else it has no version either
        name = row["name"]
    label = _shown(view, f"{kind}/{number}", name)
    return ref.model_copy(update={"label": label})


def _by(maker: Maker | None) -> Attribution | None:
    if maker is None:
        return None
    # The watcher's revision is Studio's, which recorded it, and who wrote the file is
    # not known.
    actor = {"kind": "unknown"} if maker.studio == "watcher" else maker.actor
    return Attribution(actor=Actor.model_validate(actor), rev=maker.rev, op=maker.op)


def _made(
    view: View, resource: str, aspect: Aspect, version: str
) -> Attribution | None:
    (maker,) = makers_in(view.db, [(f"isd://{view.uuid}/{resource}", aspect, version)])
    return _by(maker)


def _details_made(view: View, resource: str) -> Attribution | None:
    rev = details_revision(view.db, resource)
    return _made(view, resource, "details", format_revision(rev, view.lineage))


def _dataset(view: View, number: int) -> _Found | None:
    row = _row(view, "datasets", number)
    if row is None:
        return None
    resource = f"dataset/{number}"

    def info() -> DatasetInfo:
        count = view.db.execute(
            "SELECT COUNT(*) FROM records WHERE dataset_id = ?", (number,)
        ).fetchone()[0]
        source = str(row["source"])
        if not view.sees_outside:  # a path of this computer, or of another's
            source = re.split(r"[\\/]", source)[-1]
        return DatasetInfo(
            kind="dataset",
            name=row["name"],
            source=source,
            record_count=count,
            created=row["created"],
            made_by=_made(view, resource, "content", row["version"]),
        )

    return _Found(
        _shown(view, resource, row["name"]),
        row["version"],
        info,
        labelled=resource,
    )


def _record(
    view: View, dataset: int, record: str, *, part: tuple[str, int, int] | None = None
) -> _Found | None:
    parent = _row(view, "datasets", dataset)
    row = view.db.execute(
        'SELECT position, id, sequence, target, "group", split FROM records '
        "WHERE dataset_id = ? AND id = ?",
        (dataset, record),
    ).fetchone()
    if parent is None or row is None:
        return None
    sequence, name, covered = str(row["sequence"]), record, None
    within = _shown_ref(view, "dataset", dataset, parent["name"])
    if part is not None:
        kind, first, last = part
        if last > len(sequence):
            return None
        if kind == "region":
            name, covered = f"{record}:{first}-{last}", sequence[first - 1 : last]
        else:
            name = f"{record}:{first}-{last} pair"
            covered = sequence[first - 1] + sequence[last - 1]

    def info() -> RecordInfo:
        return RecordInfo(
            kind="record",
            dataset=within,
            position=row["position"],
            record=DatasetRecord(
                id=row["id"],
                sequence=sequence,
                target=row["target"],
                group=row["group"],
                split=row["split"],
            ),
            part=covered,
        )

    return _Found(name, parent["version"], info, within=within)


def _experiment(view: View, number: int) -> _Found | None:
    row = _row(view, "experiments", number)
    if row is None:
        return None
    resource = f"experiment/{number}"

    def info() -> ExperimentInfo:
        artifacts = view.db.execute(
            "SELECT id, name FROM artifacts WHERE experiment_id = ? ORDER BY id",
            (number,),
        ).fetchall()
        return ExperimentInfo(
            kind="experiment",
            name=row["name"],
            dataset=_shown_ref(view, "dataset", row["dataset_id"]),
            artifacts=[
                _shown_ref(view, "artifact", each["id"], each["name"])
                for each in artifacts
            ],
            created=row["created"],
            made_by=_details_made(view, resource),
        )

    return _Found(
        _shown(view, resource, row["name"]),
        resource_version(view.db, view.lineage, "experiment", str(number)),
        info,
        labelled=resource,
        changed=details_revision(view.db, resource),
    )


def _artifact_path(view: View, storage: str, path: str) -> str | None:
    """The path of an artifact as this actor is given it: in the project folder, or
    absolute for an external file, which is only for those who see outside it."""
    return None if storage == "external" and not view.sees_outside else path


def _artifact(view: View, number: int) -> _Found | None:
    row = _row(view, "artifacts", number)
    if row is None:
        return None
    resource = f"artifact/{number}"
    external = row["storage"] == "external"
    storage, path = row["storage"], row["path"]
    content, content_made_by = _latest_content(view, row)
    readable = _readable(view, storage, path)

    def info() -> ArtifactInfo:
        return ArtifactInfo(
            kind="artifact",
            name=row["name"],
            artifact_kind=row["kind"],
            experiment=_shown_ref(view, "experiment", row["experiment_id"]),
            storage=storage,
            path=_artifact_path(view, storage, path),
            content=content,
            created=row["created"],
            made_by=_details_made(view, resource),
            content_made_by=content_made_by,
        )

    seen = view.sees_outside or not external
    return _Found(
        _shown(view, resource, row["name"]),
        resource_version(view.db, view.lineage, "artifact", str(number)),
        info,
        also=content,
        readable=readable,
        labelled=resource,
        changed=details_revision(view.db, resource),
        kept=partial(_is_kept, view, storage, path) if seen else None,
    )


def _latest_content(
    view: View, row: sqlite3.Row
) -> tuple[str | None, Attribution | None]:
    """The content of an artifact's file as Studio last recorded it, and who made it: at
    its registration, or by what the watcher saw since. Where the watcher saw the file go,
    the content that it had before."""
    resource = f"artifact/{row['id']}"
    content: str | None = row["hash"]
    if row["storage"] == "project":
        found = file_contents(view.db, view.uuid, [row["path"]]).get(row["path"])
        if found is not None and found.content == "absent":
            content = snapshots.last_content(view.db, "project", row["path"]) or content
        elif found is not None and found.content is not None:
            # Another artifact of the same bytes does not make them this one's.
            if found.resource.startswith("file/") or found.content != content:
                resource = found.resource
            content = found.content
    if content is None:
        return None, None
    return content, _made(view, resource, "content", content)


def _is_kept(view: View, storage: str, path: str, content: str) -> bool:
    return _kept(view, storage, path, content) is not None


def _kept(view: View, storage: str, path: str, content: str) -> snapshots.Kept | None:
    """The copy of ``content``, where it is a version of this file and the copy is
    there."""
    size = snapshots.kept_size(view.db, storage, path, content)
    if size is None or not snapshots.present(view.folder, content, size):
        return None
    return snapshots.Kept(content, size)


@dataclass(frozen=True)
class History:
    """What a read of an artifact's content needs besides the artifact."""

    registered: str | None = None
    """The hash that the file had when it was added."""
    latest: str | None = None
    """What Studio last recorded."""
    kept: snapshots.Kept | None = None
    """The version that the reference pins, where a copy of it is held."""


def history_of(view: View, asked: ResourceRef) -> History:
    """The :class:`History` of the artifact that ``asked`` names; empty for another
    thing."""
    parsed = asked.parsed()
    if parsed.project != view.uuid or [s.kind for s in parsed.path] != ["artifact"]:
        return History()
    row = _row(view, "artifacts", int(parsed.path[0].id))
    if row is None or (row["storage"] == "external" and not view.sees_outside):
        return History()
    storage, path = row["storage"], row["path"]
    content, _ = _latest_content(view, row)
    pin = parsed.version
    kept = None
    if pin is not None and pin.startswith("sha256:"):
        kept = _kept(view, storage, path, pin)
    return History(row["hash"], content, kept)


def versions_of(view: View, ref: ParsedRef) -> VersionList | None:
    """The versions that the file of the artifact ``ref`` names has had, newest first.
    None where it names no artifact whose file this actor may know of."""
    if [segment.kind for segment in ref.path] != ["artifact"]:
        return None
    found = get(view, ref.unpinned())
    if found is None:
        return None
    number = int(ref.path[0].id)
    row = _row(view, "artifacts", number)
    assert row is not None  # it was found in this snapshot
    if row["storage"] == "external" and not view.sees_outside:
        return None
    rows, more = snapshots.version_rows(view.db, row["storage"], row["path"])
    times = _times(view.db, [version["rev"] for version in rows])
    listed = []
    for version in rows:
        content, size = version["content"], version["kept"]
        kept = size is not None and snapshots.present(view.folder, content, size)
        why: WhyNotKept | None = None
        if not kept:  # a row that names a copy which is not there says it is lost
            why = "lost" if size is not None else version["why_not"] or "lost"
        pinned = None
        if content is not None:
            at = str(view.ref(("artifact", number)).pinned(content))
            pinned = ResourceRef(uri=at, label=found.ref.label)
        listed.append(
            ArtifactVersion(
                content=content,
                ref=pinned,
                size=version["size"],
                time=times.get(version["rev"], ""),
                recorded_by=_by(made_in(view.db, version["rev"])),
                kept=kept,
                why_not=why,
                note=None if why is None else say(f"kept_{why}"),
            )
        )
    return VersionList(
        lineage=view.lineage, rev=view.rev, ref=found.ref, versions=listed, more=more
    )


def _times(db: sqlite3.Connection, revs: Sequence[int]) -> dict[int, str]:
    asked = ",".join("?" * len(revs))
    rows = db.execute(f"SELECT rev, time FROM revisions WHERE rev IN ({asked})", revs)
    return {rev: time for rev, time in rows}


def _readable(view: View, storage: str, path: str) -> bool:
    return located(view, storage, path) is not None


def located(view: View, storage: str, path: str) -> Path | None:
    """Where an artifact's file is, links followed, if it is there to be read by this actor.
    The path is what ``.isd/`` says, so a file of the project is looked at only where it
    really lies inside the folder, outside ``.isd/``, and one outside only for the person
    and ``local``."""
    return file_at(view.folder, storage, path, outside=view.sees_outside)


def file_at(folder: Path, storage: str, path: str, *, outside: bool) -> Path | None:
    """:func:`located` in the project at ``folder``; ``outside`` says whether a file
    outside it is to be looked at. Nothing is opened."""
    try:
        if storage == "external":
            if not outside:
                return None
            file = Path(path).resolve(strict=True)
        else:
            folder = folder.resolve(strict=True)
            file = (folder / path).resolve(strict=True)
            parts = file.relative_to(folder).parts
            # ``.ISD`` is the same folder where names are matched without their case
            if not parts or parts[0].casefold() == ISD_FOLDER:
                return None
        return file if file.is_file() and os.access(file, os.R_OK) else None
    except (OSError, ValueError, RuntimeError):  # RuntimeError: a loop of links
        return None
