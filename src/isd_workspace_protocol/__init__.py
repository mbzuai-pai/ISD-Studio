"""The shared workspace protocol: references, commands, results, state and revisions.

ADR 0003 defines it; ``docs/design/workspace-protocol-details.md`` holds the rules and
tables. The models here are the source: ``schema/workspace-protocol.schema.json`` and the
TypeScript types in ``apps/desktop/src/workspace-protocol/`` are generated from them
(``packaging/generate_workspace_protocol.py``).

This package imports nothing from ``isd_studio`` or ``isd_agent_bridge``. It needs
pydantic, which is in the ``runtime`` and ``mcp`` extras and not in the base install.
"""

from isd_workspace_protocol.base import (
    PROTOCOL_VERSION,
    Lineage,
    ProtocolModel,
    RequestModel,
    Ulid,
)
from isd_workspace_protocol.commands import (
    ERROR_HTTP_STATUS,
    Command,
    CommandError,
    ErrorCode,
    Result,
    ResultStatus,
    Target,
)
from isd_workspace_protocol.jobs import (
    JOB_PARAMETERS,
    ApplyRequest,
    CompareRequest,
    EmbeddingRequest,
    InspectInput,
    PredictionRecord,
    PredictionRequest,
    SequenceInput,
    SequenceRecord,
    SplitOptions,
    Strategy,
    Substitution,
    Task,
    TrainRequest,
    UnitChoice,
)
from isd_workspace_protocol.json_schema import (
    MODELS,
    SCHEMA_FILE,
    build_schema,
    load_schema,
)
from isd_workspace_protocol.refs import (
    KINDS,
    ParsedRef,
    RefError,
    ResourceRef,
    Segment,
    canonical_ref,
    format_ref,
    format_revision,
    parse_ref,
    parse_revision,
    read_ref,
)
from isd_workspace_protocol.revisions import Changes, Revision
from isd_workspace_protocol.state import (
    Actor,
    ActorKind,
    Mark,
    OpenTab,
    SelectionShape,
    ShapeType,
    WorkspaceSelection,
    WorkspaceState,
    WorkspaceView,
)
from isd_workspace_protocol.v1 import (
    Artifact,
    Dataset,
    DatasetRecord,
    Experiment,
    Job,
    JobStatus,
    Project,
    ProjectDetail,
)

__all__ = [
    "ERROR_HTTP_STATUS",
    "JOB_PARAMETERS",
    "KINDS",
    "MODELS",
    "PROTOCOL_VERSION",
    "SCHEMA_FILE",
    "Actor",
    "ActorKind",
    "ApplyRequest",
    "Artifact",
    "Changes",
    "Command",
    "CommandError",
    "CompareRequest",
    "Dataset",
    "DatasetRecord",
    "EmbeddingRequest",
    "ErrorCode",
    "Experiment",
    "InspectInput",
    "Job",
    "JobStatus",
    "Lineage",
    "Mark",
    "OpenTab",
    "ParsedRef",
    "PredictionRecord",
    "PredictionRequest",
    "Project",
    "ProjectDetail",
    "ProtocolModel",
    "RefError",
    "RequestModel",
    "ResourceRef",
    "Result",
    "ResultStatus",
    "Revision",
    "Segment",
    "SelectionShape",
    "SequenceInput",
    "SequenceRecord",
    "ShapeType",
    "SplitOptions",
    "Strategy",
    "Substitution",
    "Target",
    "Task",
    "TrainRequest",
    "Ulid",
    "UnitChoice",
    "WorkspaceSelection",
    "WorkspaceState",
    "WorkspaceView",
    "build_schema",
    "canonical_ref",
    "format_ref",
    "format_revision",
    "load_schema",
    "parse_ref",
    "parse_revision",
    "read_ref",
]
