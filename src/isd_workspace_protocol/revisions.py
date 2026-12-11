"""One entry of a project's revision log (ADR 0003, section 4)."""

from pydantic import AwareDatetime, Field

from isd_workspace_protocol.base import Lineage, ProtocolModel, Ulid
from isd_workspace_protocol.refs import ResourceRef, format_revision
from isd_workspace_protocol.state import Actor

__all__ = ["Revision"]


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
