"""The agent bridge of ISD Studio (ADR 0002).

The bridge carries messages, events and approvals between Studio and an agent runtime
the person installed. It imports ``isd_workspace_protocol`` and never ``isd_studio``:
whatever it needs from the service, the service passes in (``BridgeHost``).
"""

from isd_agent_bridge.errors import (
    AdapterError,
    UnknownApprovalError,
    UnknownSessionError,
)
from isd_agent_bridge.host import (
    Authorize,
    BridgeHost,
    References,
    RunRecords,
    SessionTokens,
    WorkspaceApprovals,
)
from isd_agent_bridge.interface import (
    AgentAdapter,
    ApprovalKind,
    ApprovalOption,
    ApprovalReply,
    ApprovalRequest,
    Attachment,
    AuthStatus,
    BridgeEvent,
    BridgeModel,
    Capabilities,
    EventKind,
    ExecutionPolicy,
    Json,
    McpServer,
    ModelOption,
    PreparedTurn,
    ReferenceAttachment,
    RuntimeStatus,
    SessionApproval,
    SessionInfo,
    SessionSecrets,
    SessionSpec,
    UserTurn,
    WorkspaceViewAttachment,
)

__all__ = [
    "AdapterError",
    "AgentAdapter",
    "ApprovalKind",
    "ApprovalOption",
    "ApprovalReply",
    "ApprovalRequest",
    "Attachment",
    "AuthStatus",
    "Authorize",
    "BridgeEvent",
    "BridgeHost",
    "BridgeModel",
    "Capabilities",
    "EventKind",
    "ExecutionPolicy",
    "Json",
    "McpServer",
    "ModelOption",
    "PreparedTurn",
    "ReferenceAttachment",
    "References",
    "RunRecords",
    "RuntimeStatus",
    "SessionApproval",
    "SessionInfo",
    "SessionSecrets",
    "SessionSpec",
    "SessionTokens",
    "UnknownApprovalError",
    "UnknownSessionError",
    "UserTurn",
    "WorkspaceApprovals",
    "WorkspaceViewAttachment",
]
