"""Version 1.0's resource shapes, typed as the database has them (ADR 0003, section 7).

The v1 routes keep these response shapes in v2.0. The frontend's hand-written types had
drifted from the database: an experiment's dataset is required (``NOT NULL``), and a
record's target is text or null, never a number.
"""

from typing import Any, Literal

from isd_workspace_protocol.base import ProtocolModel

__all__ = [
    "Artifact",
    "Dataset",
    "DatasetRecord",
    "Experiment",
    "Job",
    "JobStatus",
    "Project",
    "ProjectDetail",
]


class Project(ProtocolModel):
    id: int
    name: str


class Dataset(ProtocolModel):
    id: int
    name: str
    source: str
    """The absolute path of a path import, or the file name of a text import."""
    record_count: int


class DatasetRecord(ProtocolModel):
    """A record of a dataset (v1 calls it ``Record``)."""

    id: str
    sequence: str
    target: str | None
    """Text, so that labels and numerical precision survive import."""
    group: str | None
    split: str | None


class Artifact(ProtocolModel):
    id: int
    name: str
    kind: str
    path: str


class Experiment(ProtocolModel):
    id: int
    name: str
    dataset_id: int
    artifacts: list[Artifact]


class ProjectDetail(Project):
    """``GET /workspace/projects/{id}``."""

    datasets: list[Dataset]
    experiments: list[Experiment]


JobStatus = Literal["queued", "running", "succeeded", "failed", "cancelled"]


class Job(ProtocolModel):
    id: int
    project_id: int | None
    operation: str
    device: str
    status: JobStatus
    progress: float
    message: str
    result: dict[str, Any] | None
    error: str | None
    parameters: dict[str, Any]
