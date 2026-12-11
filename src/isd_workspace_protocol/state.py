"""The workspace state and the view of it that goes with a message (ADR 0003, section 5)."""

from typing import Literal

from pydantic import Field, model_validator

from isd_workspace_protocol.base import ProtocolModel, Ulid
from isd_workspace_protocol.refs import ResourceRef, parse_ref

__all__ = [
    "Actor",
    "ActorKind",
    "Mark",
    "OpenTab",
    "SelectionShape",
    "WorkspaceSelection",
    "WorkspaceState",
    "WorkspaceView",
]

ActorKind = Literal["person", "local", "agent", "studio"]


class Actor(ProtocolModel):
    """Who did something. The service derives it from the credential, never from the command."""

    kind: ActorKind
    """``person`` (the desktop), ``local`` (the service secret: CLI, SDK, raw REST),
    ``agent`` (a session token) or ``studio`` (the service's own work)."""
    session: str | None = None
    """The agent session's ID. Present for ``agent`` and for no other kind."""

    @model_validator(mode="after")
    def _agents_have_a_session(self) -> "Actor":
        if (self.kind == "agent") != (self.session is not None):
            raise ValueError("An agent actor has a session, and no other actor does")
        return self


class OpenTab(ProtocolModel):
    """A resource open in the workspace."""

    ref: ResourceRef
    viewer: str
    """The viewer's name, such as ``figure`` or ``table``."""
    opened_by: Actor | None = None
    """Who opened it, when it was not the person."""
    visited: bool | None = None
    """For a tab another actor opened: whether it has been in front of its group."""


class SelectionShape(ProtocolModel):
    """A selection a view cannot list as items, in the view's data coordinates.

    For an image the coordinates are its pixels.
    """

    type: Literal["range", "rect", "lasso"]
    axes: list[str]
    """The names of the axes the coordinates are on."""
    coords: list[int | float | list[int | float]]
    """Numbers, or for a lasso a list of points; the viewer defines them."""


class WorkspaceSelection(ProtocolModel):
    """The person's selection, or a frozen copy of it."""

    id: str = Field(pattern=r"^(current|[0-7][0-9A-HJKMNP-TV-Z]{25})$")
    """``current``, or the ULID of a frozen selection."""
    source: ResourceRef
    """The view it was made in."""
    items: list[ResourceRef]
    """Records, regions, pairs, residues, features, rows and points."""
    shape: SelectionShape | None
    summary: str


class Mark(ProtocolModel):
    """A selection by an actor other than the person, kept on the resource it marks."""

    id: Ulid
    source: ResourceRef
    items: list[ResourceRef]
    summary: str
    actor: Actor


class WorkspaceState(ProtocolModel):
    """What the person has in front of them: one per project."""

    state_rev: int = Field(ge=0)
    """Counts changes to this state; view operations change it, not ``rev``."""
    rev: int = Field(ge=0)
    """The project revision this state is consistent with."""
    focus: ResourceRef | None
    """The person's focus."""
    open: list[OpenTab]
    follow_agent: str | None
    """The person's switch: null, or one session ID."""
    follow_paused: bool
    """Set by the desktop while keyboard focus is in the canvas."""
    selection: WorkspaceSelection | None
    """The person's; the only current selection."""
    marks: list[Mark]
    """The marks that have not been dismissed. A dismissed mark leaves the state but
    still resolves, and `workspace.get` lists it with its resource, so the person can
    show it again."""


class WorkspaceView(ProtocolModel):
    """What is attached to a message from the workspace: the project revision, ``state_rev``,
    the person's focus and their tabs, pinned when the message is sent or held."""

    revision: ResourceRef
    """The project, pinned at a revision: ``isd://<project>/?v=r<N>.<lineage>``."""
    state_rev: int = Field(ge=0)
    focus: ResourceRef | None
    open: list[OpenTab]
    """The person's tabs only: those the person opened and those another actor opened
    that have since been visited."""

    @model_validator(mode="after")
    def _revision_names_a_project_revision(self) -> "WorkspaceView":
        ref = parse_ref(self.revision.uri)
        if ref.project is None or ref.path or ref.version is None:
            raise ValueError("revision is a project reference pinned at r<N>.<lineage>")
        return self
