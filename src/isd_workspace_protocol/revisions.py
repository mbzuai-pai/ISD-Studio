"""A project's revision log as the change stream gives it (ADR 0003, section 4)."""

from pydantic import AwareDatetime, Field

from isd_workspace_protocol.base import (
    PROTOCOL_VERSION,
    Lineage,
    ProtocolModel,
    ProtocolVersion,
    Ulid,
)
from isd_workspace_protocol.refs import ResourceRef, format_revision
from isd_workspace_protocol.state import Actor, WorkspaceState

__all__ = ["Changes", "Revision"]


class Revision(ProtocolModel):
    """What the change stream sends for each revision.

    It never holds file contents.
    """

    rev: int = Field(ge=1)
    lineage: Lineage
    """Names the log. ``r<rev>.<lineage>`` is the revision as a version in a reference."""
    time: AwareDatetime
    """When it was made, in UTC."""
    actor: Actor
    command: Ulid | None
    """The command that made it, if one did (a finished job or the watcher did not)."""
    op: str
    """The operation, such as ``artifacts.register`` or ``files.changed``."""
    refs: list[ResourceRef]
    """What changed, pinned, up to a cap."""
    more: int = Field(ge=0)
    """How many changed references are not listed in ``refs``."""
    observed_actor: Actor | None = None
    """For a change the watcher recorded: the agent session seen at the same time. The
    interface may say "probably the agent", never that it was."""

    @property
    def version(self) -> str:
        """The revision as it is written after ``?v=`` in a reference."""
        return format_revision(self.rev, self.lineage)


class Changes(ProtocolModel):
    """What ``GET …/changes`` answers: the revisions after the one the caller named."""

    protocol: ProtocolVersion = PROTOCOL_VERSION
    lineage: Lineage
    """The log that the numbers here are of. The caller sends it back with ``after``."""
    rev: int = Field(ge=0)
    """The log's latest revision, 0 before the first. Where it is more than the last of
    ``revisions``, there is another page."""
    revisions: list[Revision]
    """Those after ``after``, oldest first, up to a page. None means nothing new."""
    reset: bool = False
    """The caller's place is not one of this log: another lineage, or a revision the log
    does not have. ``revisions`` is empty; the caller reads the project again and goes on
    from ``rev`` and ``lineage``."""
    state: WorkspaceState | None = None
    """The workspace state, where the caller named a ``state_after`` that is no longer the
    state's ``state_rev``."""
