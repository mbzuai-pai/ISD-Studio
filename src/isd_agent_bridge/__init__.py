"""The agent bridge of ISD Studio (ADR 0002).

The bridge carries messages, events and approvals between Studio and an agent runtime
the person installed. It imports ``isd_workspace_protocol`` and never ``isd_studio``:
whatever it needs from the service, the service passes in (``BridgeHost``).

Notes for whoever builds on this package:

* **What is read back from a project folder is read leniently.** The event log
  (``.isd/runs/<run id>/events.jsonl``) and the session index (``agent_sessions`` in
  ``.isd/studio.sqlite3``) live in the project folder (ADR 0002, section 11), and an
  older Studio may open a project that a newer one wrote. A model that is read back
  from there accepts the fields and the values it does not know; the strict check
  stays where Studio creates the value. An unknown preset or network setting is never
  read as a looser one, and an unknown event kind is shown as a ``provider`` event.
  More generally, an unknown value never grants more: a session approval or grant of
  an unknown kind is not applied, and an MCP server of an unknown origin or transport
  is not started. A record that is written back, such as a row of the session index,
  keeps the fields and values it did not know, so that an older Studio does not erase
  what a newer one wrote.
  The models here are strict (``extra="forbid"``), so the reader of the store does not
  use them as they are; ``BridgeModel`` lists which models and which closed sets are
  concerned. Nothing is stored yet; the piece that adds the store implements the rule.
* **A timestamp carries a time zone and is held in UTC**, so that no machine's time
  zone reaches a recording.
* **Secrets** (``SessionSecrets``) are never logged: a validation error's text does not
  quote them, but ``errors()`` and ``json()`` do, so whoever reports an error of that
  model passes ``include_input=False``.
* **The core maps the adapter's session ID to Studio's.** An adapter's ID names a live
  session for ``send``, ``events`` and the rest; Studio's own ID survives a resume
  (section 11), so the core keeps the mapping and never adopts a new ID.
"""

from isd_agent_bridge.errors import (
    AdapterError,
    ApprovalRefusedError,
    BrokenTextError,
    ConversationGoneError,
    DeliveryUnknownError,
    MessageIdReusedError,
    MessageNotHeldError,
    ModelNotListedError,
    RequestIdReusedError,
    SessionClosedError,
    SettingsChangedError,
    UnknownApprovalError,
    UnknownSessionError,
)
from isd_agent_bridge.host import (
    Authorize,
    BridgeHost,
    LogStamp,
    MintedToken,
    References,
    RunLog,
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
    "ApprovalRefusedError",
    "ApprovalReply",
    "ApprovalRequest",
    "Attachment",
    "AuthStatus",
    "Authorize",
    "BridgeEvent",
    "BridgeHost",
    "BridgeModel",
    "BrokenTextError",
    "Capabilities",
    "ConversationGoneError",
    "DeliveryUnknownError",
    "EventKind",
    "ExecutionPolicy",
    "Json",
    "LogStamp",
    "McpServer",
    "MessageIdReusedError",
    "MessageNotHeldError",
    "MintedToken",
    "ModelNotListedError",
    "ModelOption",
    "PreparedTurn",
    "ReferenceAttachment",
    "References",
    "RequestIdReusedError",
    "RunLog",
    "RunRecords",
    "RuntimeStatus",
    "SessionApproval",
    "SessionClosedError",
    "SessionInfo",
    "SessionSecrets",
    "SessionSpec",
    "SessionTokens",
    "SettingsChangedError",
    "UnknownApprovalError",
    "UnknownSessionError",
    "UserTurn",
    "WorkspaceApprovals",
    "WorkspaceViewAttachment",
]
