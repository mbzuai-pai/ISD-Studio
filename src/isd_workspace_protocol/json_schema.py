"""The protocol's JSON Schema, exported from the models.

``build_schema()`` computes it; ``schema/workspace-protocol.schema.json`` is the committed
copy, which ships in the wheel for clients in other languages. CI regenerates it and
fails if the committed file differs (``packaging/generate_workspace_protocol.py --check``).
"""

import json
from importlib import resources
from typing import Any

from pydantic import BaseModel
from pydantic.json_schema import models_json_schema

from isd_workspace_protocol.arrays import (
    ArrayCells,
    ArrayEntry,
    ArrayFile,
    ArraySummary,
    ArrayValues,
)
from isd_workspace_protocol.commands import Command, CommandError, Result, Target
from isd_workspace_protocol.figures import Figure, Picture
from isd_workspace_protocol.files import (
    FileList,
    FileMatches,
    FoundFile,
    ListedFile,
)
from isd_workspace_protocol.jobs import (
    ApplyRequest,
    CompareRequest,
    EmbeddingRequest,
    InspectInput,
    PredictionRecord,
    PredictionRequest,
    SequenceInput,
    SequenceRecord,
    SplitOptions,
    Substitution,
    TrainRequest,
)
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
    ListedRecord,
    ListedSelection,
    Listing,
    MarkInfo,
    RecordInfo,
    Resolution,
    Resolved,
    Resource,
    ResourceMark,
    SelectionInfo,
    VersionList,
)
from isd_workspace_protocol.refs import ResourceRef
from isd_workspace_protocol.revisions import Changes, Revision
from isd_workspace_protocol.sequences import (
    SequenceFile,
    SequenceHit,
    SequenceHits,
    SequenceRow,
)
from isd_workspace_protocol.state import (
    Actor,
    Mark,
    OpenTab,
    SelectionShape,
    Signal,
    WorkspaceSelection,
    WorkspaceState,
    WorkspaceView,
)
from isd_workspace_protocol.structures import (
    ModelChain,
    ModelMap,
    ModelMapChain,
    ModelMapRun,
    ModelResidue,
    ModelStructure,
    SecondaryStructure,
)
from isd_workspace_protocol.tables import Table, TableColumn, TableRow
from isd_workspace_protocol.text import TextFile, TextLine
from isd_workspace_protocol.v1 import (
    Artifact,
    Dataset,
    DatasetRecord,
    Experiment,
    Job,
    Project,
    ProjectDetail,
)

__all__ = ["MODELS", "SCHEMA_FILE", "build_schema", "load_schema"]

SCHEMA_FILE = "workspace-protocol.schema.json"

# Every model of protocol 1, in the order the TypeScript file lists them.
MODELS: tuple[type[BaseModel], ...] = (
    ResourceRef,
    Actor,
    OpenTab,
    SelectionShape,
    Signal,
    WorkspaceSelection,
    Mark,
    WorkspaceState,
    WorkspaceView,
    Command,
    Target,
    CommandError,
    Result,
    Revision,
    Changes,
    Attribution,
    Label,
    Resolved,
    Resolution,
    DatasetInfo,
    RecordInfo,
    ExperimentInfo,
    ArtifactInfo,
    JobInfo,
    MarkInfo,
    SelectionInfo,
    ResourceMark,
    Resource,
    ListedDataset,
    ListedRecord,
    ListedExperiment,
    ListedArtifact,
    ListedJob,
    ListedSelection,
    Listing,
    ArtifactVersion,
    VersionList,
    ListedFile,
    FoundFile,
    FileList,
    FileMatches,
    SecondaryStructure,
    ModelResidue,
    ModelChain,
    ModelMapRun,
    ModelMapChain,
    ModelMap,
    ModelStructure,
    Figure,
    Picture,
    TableColumn,
    TableRow,
    Table,
    TextLine,
    TextFile,
    ArrayCells,
    ArrayEntry,
    ArrayFile,
    ArraySummary,
    ArrayValues,
    SequenceRow,
    SequenceFile,
    SequenceHit,
    SequenceHits,
    Project,
    Dataset,
    DatasetRecord,
    Artifact,
    Experiment,
    ProjectDetail,
    Job,
    SequenceRecord,
    EmbeddingRequest,
    Substitution,
    PredictionRecord,
    PredictionRequest,
    InspectInput,
    SplitOptions,
    TrainRequest,
    SequenceInput,
    ApplyRequest,
    CompareRequest,
)


def build_schema() -> dict[str, Any]:
    """The JSON Schema (draft 2020-12) of every model: one document with ``$defs``."""
    _, document = models_json_schema(
        [(model, "validation") for model in MODELS],
        title="ISD Studio workspace protocol",
        description="Protocol version 1 (ADR 0003). Generated from the Pydantic models "
        "of isd_workspace_protocol; do not edit.",
    )
    document["$schema"] = "https://json-schema.org/draft/2020-12/schema"
    definitions: dict[str, Any] = dict(sorted(document["$defs"].items()))
    for definition in definitions.values():
        for prop in definition.get("properties", {}).values():
            prop.pop("title", None)  # Pydantic's "Field Name" titles carry nothing
    document["$defs"] = definitions
    return document


def load_schema() -> dict[str, Any]:
    """The committed schema file, as a ``dict``."""
    text = (
        resources.files("isd_workspace_protocol")
        .joinpath("schema", SCHEMA_FILE)
        .read_text(encoding="utf-8")
    )
    document: dict[str, Any] = json.loads(text)
    return document
