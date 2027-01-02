"""What ``workspace.resolve``, ``workspace.get`` and ``workspace.list`` answer (ADR 0003,
section 1).

Every reference a read hands out is pinned at the latest version, in the form that a
command's target takes. A project's own record of who made or labelled something is given
as it is, and is null where the project has none.
"""

from typing import Any, Literal

from pydantic import Field

from isd_workspace_protocol.base import Lineage, ProtocolModel
from isd_workspace_protocol.refs import ResourceRef
from isd_workspace_protocol.state import Actor, Mark, SelectionShape
from isd_workspace_protocol.v1 import DatasetRecord, JobStatus

__all__ = [
    "ArtifactInfo",
    "Attribution",
    "DatasetInfo",
    "ExperimentInfo",
    "JobInfo",
    "Label",
    "ListedArtifact",
    "ListedDataset",
    "ListedExperiment",
    "ListedJob",
    "ListedKind",
    "ListedRecord",
    "ListedSelection",
    "Listing",
    "MarkInfo",
    "RecordInfo",
    "ReferenceState",
    "Resolution",
    "Resolved",
    "Resource",
    "ResourceMark",
    "SelectionInfo",
]

ReferenceState = Literal["current", "stale", "gone", "missing", "unresolved"]
"""The five states of a reference (ADR 0003, section 1)."""

ListedKind = Literal["dataset", "record", "experiment", "artifact", "selection", "job"]


class Attribution(ProtocolModel):
    """Who made or labelled something, as the log has it. Where the log has nothing, there
    is none of these, which is not the same as a maker that is not known: a version that
    Studio's watcher saw appear is recorded, and its actor's kind is ``unknown`` (ADR 0003,
    section 8)."""

    actor: Actor
    rev: int
    op: str
    """The revision's operation, which says which of its own writes ``studio`` made."""


class Label(ProtocolModel):
    text: str
    set_by: Attribution | None
    """Null where it is not recorded, which counts as the person's. To an agent, a label
    that ``local`` set counts as the person's too (ADR 0008). This is who the log says set
    it, which is not always whose it counts as: after an approved change of a label that was
    protected from its sender, it goes on counting as whose it was (ADR 0011)."""


class Resolved(ProtocolModel):
    """One thing that a reference or a mention names."""

    ref: ResourceRef
    """Pinned at the latest version when it was asked without a pin and ``state`` is
    ``current``; else as it was asked."""
    state: ReferenceState
    within: ResourceRef | None = None
    """For a record or a part of it, its dataset, with the name to show for it: the
    datasets that hold one record ID tell them apart."""
    shared: bool = False
    """With ``complete``: the name it is shown by does not say which is meant, since
    something else that the reader sees has it too, so more has to be said, such as a
    record's dataset. False where it is left out."""


class Resolution(ProtocolModel):
    """``GET /workspace/projects/{project}/resolve``."""

    lineage: Lineage
    rev: int
    matches: list[Resolved]
    """For a reference, one. For a mention, everything it names, which may be nothing: the
    person picks among several. For a mention that is being typed (``complete``), what it
    may become, best first, up to as many as were asked."""
    more: bool = False
    """With ``complete``: there is more than what is listed, or there may be."""
    near: list[Resolved] = Field(default_factory=list)
    """With ``complete`` and ``near=1``, where nothing in ``matches`` is what was typed,
    by name or by label: up to 5 other things that may have been meant, best first. Those
    that differ only in accents, leading zeros or separators are offered beside other
    matches, those with slips only where ``matches`` is empty or holds only the record of
    an unfinished stretch. Else empty. Records are left out, all of them, where Studio did
    not look through them, as among more than 1,000,000 or past about a second."""


class DatasetInfo(ProtocolModel):
    kind: Literal["dataset"]
    name: str
    source: str
    """The path or file name it was imported from. An agent session is given the file name
    alone."""
    record_count: int
    created: str | None
    made_by: Attribution | None


class RecordInfo(ProtocolModel):
    kind: Literal["record"]
    dataset: ResourceRef
    position: int
    """1 for the dataset's first record."""
    record: DatasetRecord
    part: str | None = None
    """For a region or a pair, the characters of the sequence that it covers."""


class ExperimentInfo(ProtocolModel):
    kind: Literal["experiment"]
    name: str
    dataset: ResourceRef
    artifacts: list[ResourceRef]
    created: str | None
    made_by: Attribution | None


class ArtifactInfo(ProtocolModel):
    kind: Literal["artifact"]
    name: str
    artifact_kind: str
    """What made it says it is, such as ``predictions``."""
    experiment: ResourceRef
    storage: Literal["project", "external"]
    """``external``: the file stays outside the project folder."""
    path: str | None
    """In the project folder, or absolute for an external file, which an agent session is
    not given."""
    content: str | None
    """``sha256:`` of the file's bytes as Studio last recorded them."""
    created: str | None
    made_by: Attribution | None
    """Of its name and kind."""
    content_made_by: Attribution | None


class MarkInfo(ProtocolModel):
    """A mark, standing or not: a mark does not change."""

    kind: Literal["mark"]
    source: ResourceRef
    items: list[ResourceRef]
    summary: str
    actor: Actor
    dismissed: bool
    """The person hid it."""
    replaced: bool
    """A later mark of its sender on the same resource took its place."""


class SelectionInfo(ProtocolModel):
    """The person's selection, or a frozen one."""

    kind: Literal["selection"]
    source: ResourceRef
    items: list[ResourceRef]
    shape: SelectionShape | None
    summary: str


class JobInfo(ProtocolModel):
    """A job of the project, or its run, which are one computation (ADR 0003, section 6).
    As far as Studio can tell them, places on a computer are cut to their last name and
    what is shaped like a secret is left out; this is best effort."""

    kind: Literal["job", "run"]
    job: ResourceRef | None
    """Null where no number of this project's jobs reads this run back."""
    run: ResourceRef | None
    """Null for a job that has no run record."""
    operation: str
    status: JobStatus | str
    progress: float
    message: str
    error: str | None
    """Why it failed."""
    actor: Actor
    """Who asked for it; of the kind ``unknown`` where that was not recorded."""
    queued: str | None
    """When it was asked for, and then when it started and ended. Null where it has not
    happened or was not recorded."""
    started: str | None
    finished: str | None
    device: str | None
    inputs: list[ResourceRef]
    """What it read of the project, as pinned when it was asked for."""
    models: list[ResourceRef]
    parameters: dict[str, Any]
    outputs: list[ResourceRef]
    """The experiments and artifacts that it made in the project."""
    result: dict[str, Any] | None
    """What it answered, whole; null where it has answered nothing."""
    unrecorded: bool = False
    """The job has ended and the project has not recorded the end yet, so ``outputs`` and
    ``finished`` are not there yet: it does not say that the job made nothing."""


class ResourceMark(Mark):
    """A mark as it is listed with the resource it is on."""

    dismissed: bool
    """The person hid it, and can show it again."""


class Resource(ProtocolModel):
    """``GET /workspace/projects/{project}/resource``."""

    lineage: Lineage
    rev: int
    ref: ResourceRef
    """The resource, or the part of it that was asked for, pinned at the latest version."""
    state: ReferenceState
    """Of the reference that was asked. What follows is the latest, whatever it says."""
    label: Label | None
    info: (
        DatasetInfo
        | RecordInfo
        | ExperimentInfo
        | ArtifactInfo
        | MarkInfo
        | SelectionInfo
        | JobInfo
    )
    marks: list[ResourceMark] = Field(default_factory=list)
    """The marks on the resource, or on the one the part is in, in the order they were
    made: those that stand, and those that the person hid."""


class ListedDataset(ProtocolModel):
    kind: Literal["dataset"]
    ref: ResourceRef
    name: str
    record_count: int


class ListedRecord(ProtocolModel):
    """A record without its sequence, which ``resource`` gives."""

    kind: Literal["record"]
    ref: ResourceRef
    position: int
    id: str
    length: int
    """Of its sequence."""
    target: str | None
    group: str | None
    split: str | None


class ListedExperiment(ProtocolModel):
    kind: Literal["experiment"]
    ref: ResourceRef
    name: str
    dataset: ResourceRef


class ListedArtifact(ProtocolModel):
    kind: Literal["artifact"]
    ref: ResourceRef
    state: ReferenceState
    name: str
    artifact_kind: str
    experiment: ResourceRef
    storage: Literal["project", "external"]
    path: str | None
    """As ``ArtifactInfo.path``: in the project folder, or absolute for an external file,
    which an agent session is not given. A file of the project is what a ``file/…``
    reference of this path names."""


class ListedSelection(ProtocolModel):
    """A frozen selection without its items, which ``resource`` gives."""

    kind: Literal["selection"]
    ref: ResourceRef
    source: ResourceRef
    summary: str


class ListedJob(ProtocolModel):
    """A job without its parameters and result, which ``resource`` gives."""

    kind: Literal["job"]
    ref: ResourceRef
    """The job's reference; its run's where no job reference reads the run back."""
    run: ResourceRef
    operation: str
    status: JobStatus | str
    actor: Actor
    queued: str | None


class Listing(ProtocolModel):
    """``GET /workspace/projects/{project}/resources``: one page of a list."""

    lineage: Lineage
    rev: int
    total: int
    """How many the whole list holds, on this and other pages."""
    items: list[
        ListedDataset
        | ListedRecord
        | ListedExperiment
        | ListedArtifact
        | ListedSelection
        | ListedJob
    ]
    """Records in the order of their dataset, others in the order they were made."""
    next: int | None
    """Send it as ``after`` for the next page; null on the last."""
