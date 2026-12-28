"""What a reference or a mention names in a project now, and what a read shows of it
(ADR 0003, section 1).

Everything is asked of one snapshot of the store, so that what an answer holds agrees.
Datasets, their records, experiments and artifacts are read; a reference to anything else,
and to what is inside a file, is ``unresolved`` so far.

Studio keeps no earlier version of any of these yet, so a pin that is not the latest is
``gone``, and ``stale`` is not answered.
"""

import json
import os
import re
import sqlite3
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Final

from isd_studio.workspace.operations import folded_label
from isd_studio.workspace.projectfile import ISD_FOLDER
from isd_studio.workspace.store import (
    Aspect,
    Maker,
    StoreError,
    made_in,
    makers_in,
)
from isd_studio.workspace.versions import details_revision, resource_version
from isd_studio.workspace.visibility import SEE_ALL
from isd_workspace_protocol.reads import (
    ArtifactInfo,
    Attribution,
    DatasetInfo,
    ExperimentInfo,
    Label,
    ListedArtifact,
    ListedDataset,
    ListedExperiment,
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
    "View",
    "get",
    "listing",
    "located",
    "mentioned",
    "path_in_project",
    "resolve",
    "resource_of",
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
# ``@RNA-001:35-52``. A record ID may itself hold a colon, so both are tried.
_WITH_REGION: Final = re.compile(r"(.+):([1-9][0-9]{0,14})-([1-9][0-9]{0,14})")
# No label is longer once composed, and composing takes time with the square of a run of
# combining marks (see ``operations``).
_LONGEST_LABEL_TYPED: Final = 400

_Info = (
    DatasetInfo | RecordInfo | ExperimentInfo | ArtifactInfo | MarkInfo | SelectionInfo
)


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

    def state(self, pin: str | None) -> ReferenceState:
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


def mentioned(view: View, text: str) -> list[Resolved]:
    """Everything that the mention ``@text`` names (the details, "Mention forms"), which
    may be nothing. The forms that need the view (``@Dataset``, ``@selection``), a file or
    a model are not read yet."""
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
    # A record ID with a space is picked from a list, never typed, and one with a NUL has
    # no reference at all.
    if " " not in text and "\0" not in text:
        refs += [view.ref(("dataset", d), ("record", text)) for d in _with(view, text)]
        region = _WITH_REGION.fullmatch(text)
        if region is not None and int(region[2]) <= int(region[3]):
            record, start, end = region[1], region[2], region[3]
            refs += [
                view.ref(
                    ("dataset", d), ("record", record), ("region", f"{start}-{end}")
                )
                for d in _with(view, record)
            ]
    matches = [_resolved(view, ref) for ref in refs]
    return [match for match in matches if match.state != "unresolved"]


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
        items=_items(view, kind, page),
        next=page[-1][order] if len(rows) > limit else None,
    )


def _items(
    view: View, kind: ListedKind, rows: list[sqlite3.Row]
) -> list[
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
                )
                for row in rows
            ]


def _resolved(view: View, ref: ParsedRef) -> Resolved:
    return resolve(view, ResourceRef(uri=str(ref)))


def _with(view: View, record: str) -> list[int]:
    """The datasets that have a record of this ID."""
    # CROSS JOIN keeps the datasets outside, so that each is asked by its index of IDs
    rows = view.db.execute(
        "SELECT d.id FROM datasets d CROSS JOIN records r "
        "ON r.dataset_id = d.id AND r.id = ? ORDER BY d.id",
        (record,),
    )
    return [int(row["id"]) for row in rows]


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
    within = view.pinned("dataset", dataset).model_copy(
        update={"label": _shown(view, f"dataset/{dataset}", parent["name"])}
    )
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
            dataset=view.pinned("dataset", row["dataset_id"]),
            artifacts=[
                view.pinned("artifact", each["id"]).model_copy(
                    update={
                        "label": _shown(view, f"artifact/{each['id']}", each["name"])
                    }
                )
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


def _artifact(view: View, number: int) -> _Found | None:
    row = _row(view, "artifacts", number)
    if row is None:
        return None
    resource = f"artifact/{number}"
    external = row["storage"] == "external"

    def info() -> ArtifactInfo:
        return ArtifactInfo(
            kind="artifact",
            name=row["name"],
            artifact_kind=row["kind"],
            experiment=view.pinned("experiment", row["experiment_id"]),
            storage=row["storage"],
            path=None if external and not view.sees_outside else row["path"],
            content=row["hash"],
            created=row["created"],
            made_by=_details_made(view, resource),
            content_made_by=(
                None
                if row["hash"] is None
                else _made(view, resource, "content", row["hash"])
            ),
        )

    return _Found(
        _shown(view, resource, row["name"]),
        resource_version(view.db, view.lineage, "artifact", str(number)),
        info,
        also=row["hash"],
        readable=_readable(view, row["storage"], row["path"]),
        labelled=resource,
        changed=details_revision(view.db, resource),
    )


def _readable(view: View, storage: str, path: str) -> bool:
    return located(view, storage, path) is not None


def located(view: View, storage: str, path: str) -> Path | None:
    """Where an artifact's file is, links followed, if it is there to be read by this actor.
    The path is what ``.isd/`` says, so a file of the project is looked at only where it
    really lies inside the folder, outside ``.isd/``, and one outside only for the person
    and ``local``."""
    try:
        if storage == "external":
            if not view.sees_outside:
                return None
            file = Path(path).resolve(strict=True)
        else:
            folder = view.folder.resolve(strict=True)
            file = (folder / path).resolve(strict=True)
            parts = file.relative_to(folder).parts
            # ``.ISD`` is the same folder where names are matched without their case
            if not parts or parts[0].casefold() == ISD_FOLDER:
                return None
        return file if file.is_file() and os.access(file, os.R_OK) else None
    except (OSError, ValueError, RuntimeError):  # RuntimeError: a loop of links
        return None
