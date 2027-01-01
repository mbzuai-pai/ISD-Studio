"""What the service passes the bridge (ADR 0002, section 1).

The bridge imports ``isd_workspace_protocol`` and never ``isd_studio``. Whatever it needs
from the service, the service hands it as one ``BridgeHost``. Each member below holds one
item of the ADR's list and quotes the words it comes from; ``tests/test_agent_bridge_host.py``
checks that every quotation is in the ADR. The ADR lists the items and gives no
signatures, so each signature is the narrowest that its sentence needs. Anything else
the bridge comes to need is added here, never imported.

The members are small protocols, so that the service's own objects and a test's doubles
both fit.
"""

import sqlite3
from collections.abc import Callable, Sequence
from contextlib import AbstractContextManager
from dataclasses import dataclass
from pathlib import Path
from typing import NamedTuple, Protocol

from pydantic import SecretStr

from isd_agent_bridge.interface import ApprovalReply, Json, SessionInfo, UserTurn
from isd_workspace_protocol import Actor, Command, ResourceRef


class MintedToken(NamedTuple):
    """A session token and the owner-only file the service wrote it to (section 3)."""

    token: SecretStr  # SessionSecrets.session_token (section 2)
    file: Path  # the only thing passed on, as ISD_STUDIO_SESSION_TOKEN_FILE


class SessionTokens(Protocol):
    """ADR 0002, section 1: "the functions that mint, renew and revoke session tokens".

    The service mints a token when the bridge starts or resumes a session, writes it to
    an owner-only file and returns the token and that file (section 3). The bridge
    renews it while the session is open and revokes it when the session ends.

    The core puts ``file`` in the ``env`` of the ``isd`` entry of
    ``SessionSpec.mcp_servers`` (a path is not a secret) and ``token`` in
    ``SessionSecrets``. An adapter passes on only the file's path.
    """

    async def mint(self, session_id: str, project: ResourceRef) -> MintedToken: ...
    async def renew(self, session_id: str) -> None: ...
    async def revoke(self, session_id: str) -> None: ...


class Authorize(Protocol):
    """ADR 0002, section 1: "`authorize`".

    ADR 0003's hook, ``authorize(command, actor, targets)``, answers ``allow``,
    ``allow(limits)``, ``deny(reason)`` or ``ask(request)``. Its ``targets`` are not
    ``Command.targets``: each is a resource the command touches "with its current version
    and the actor of that version" (ADR 0003, section 8), which the service works out and
    the protocol package has no type for; ``Target`` is the caller's pin. So the targets
    and the answer travel as the service's own JSON. The bridge does not call this
    to hand the person a question: the service does that and hands the request to the
    session (``WorkspaceApprovals``).
    """

    async def __call__(
        self, command: Command, actor: Actor, targets: Sequence[Json]
    ) -> Json: ...


class WorkspaceApprovals(Protocol):
    """ADR 0002, section 1: "the workspace service's handling of a pending approval (handing it to the session, answering it, expiring it)".

    Of the three, two are the bridge calling the service, and they are the first members
    here. The other two tell the service of a Stop, which voids what a stopped turn asked,
    also a command that is still on its way to becoming a request: the bridge takes a
    ``mark`` as a turn starts and gives it back to ``stopped``. Neither may wait.
    The person's reply to a ``workspace`` request goes back to the workspace service,
    never to an adapter (section 8), and a request becomes void when its turn is
    stopped, its session ends or the service restarts (section 8). The third, handing a
    request to the session, is the service calling the bridge: it is part of what the
    bridge's core offers the service, and not a member of what the service passes in.
    """

    async def answer(self, reply: ApprovalReply) -> None: ...
    async def expire(self, approval_id: str) -> None: ...
    def mark(self) -> int: ...
    def stopped(self, session_id: str, since: int) -> None: ...


class References(Protocol):
    """ADR 0002, section 1: "resolving and pinning references and freezing a selection".

    The attachments are references, pinned when the message is sent or held, and the
    selection is frozen as ``selection/<ULID>`` (section 5; ADR 0003, section 5).
    ``resolve`` returns the resource as ADR 0003's ``get`` does, for the label and the
    small value the rendered context may carry.

    ``pin`` is given the whole message, since whether a reference may go depends on the
    session's project and on where it stands in the words. It returns the message as it
    is sent and recorded, or raises what the person reads for one that cannot go.
    """

    async def resolve(self, ref: ResourceRef) -> Json: ...
    async def pin(self, session: SessionInfo, turn: UserTurn) -> UserTurn: ...
    async def freeze_selection(self, project: ResourceRef) -> ResourceRef: ...


class LogStamp(NamedTuple):
    """What shows that a file is not as it was left, without reading it."""

    device: int
    inode: int
    size: int
    modified_ns: int
    changed_ns: int


class RunLog(Protocol):
    """The event log of one run, ``.isd/runs/<run id>/events.jsonl`` (section 11),
    reached under the service's checks: the project is still this service's, the folder
    at its path is still the project's, and nothing on the way is a link. Every method
    blocks, is called in a thread and by one task at a time, and raises where it may not
    or cannot."""

    def read(self) -> bytes | None:
        """What the file holds, or None where there is none."""
        ...

    def stamp(self) -> LogStamp | None: ...
    def append(self, data: bytes) -> LogStamp:
        """Add ``data`` at the end, the file made if there is none, and have it on the
        disk before returning."""
        ...

    def mark_altered(self) -> None:
        """Say in the run's record that its log was changed by someone else."""
        ...


class RunRecords(Protocol):
    """ADR 0002, section 1: "run records and access to `studio.sqlite3`".

    Every agent session is a run of kind ``session`` (section 11). ``start`` makes the
    run and returns its ID, which ``SessionInfo.run_id`` carries; ``finish`` says that
    the session has closed and ``reopen`` that it is open again. Who started a run also
    finishes it where the session then fails to open. ``events`` is the run's event log.
    ``database`` opens the project's ``.isd/studio.sqlite3``, which holds the session
    index, the table ``agent_sessions``: a connection set up as the service's own, and
    the bridge reads and writes only ``agent_sessions``.
    """

    async def start(self, project: ResourceRef, session_id: str) -> str: ...
    async def finish(self, project: ResourceRef, run_id: str) -> None: ...
    async def reopen(self, project: ResourceRef, run_id: str) -> None: ...
    def events(self, project: ResourceRef, run_id: str) -> RunLog: ...
    def database(
        self, project: ResourceRef
    ) -> AbstractContextManager[sqlite3.Connection]: ...


@dataclass(frozen=True)
class BridgeHost:
    """ADR 0002, section 1: "The service passes these as one object whose type `isd_agent_bridge` defines"."""

    data_dir: Path
    """ADR 0002, section 1: "the data directory"."""
    tokens: SessionTokens
    authorize: Authorize
    workspace_approvals: WorkspaceApprovals
    references: References
    runs: RunRecords
    mcp_command: tuple[str, ...]
    """ADR 0002, section 1: "the `isd-runtime mcp` command", as the program and its
    arguments up to ``mcp``. The bridge adds ``--project-id`` and ``--agent-session``."""
    child_environment: Callable[[], dict[str, str]]
    """ADR 0002, section 1: "the child-process environment with Studio's variables
    removed and the Linux library path restored". A fresh copy on each call, to which
    the bridge adds what a session needs (section 3)."""
