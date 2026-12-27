"""The workspace state and the view of it that goes with a message (ADR 0003, section 5)."""

from typing import Any, Literal, get_args

from pydantic import Field, field_validator, model_validator
from pydantic.json_schema import SkipJsonSchema

from isd_workspace_protocol.base import Lineage, ProtocolModel, Ulid
from isd_workspace_protocol.refs import RefError, ResourceRef, parse_ref

__all__ = [
    "Actor",
    "ActorKind",
    "Mark",
    "OpenTab",
    "SelectionShape",
    "ShapeType",
    "Signal",
    "SignalKind",
    "WorkspaceSelection",
    "WorkspaceState",
    "WorkspaceView",
]

ActorKind = Literal["person", "local", "agent", "studio"]
"""The actor kinds of protocol 1. A reader accepts any string (see ``Actor``)."""

SignalKind = Literal["highlight", "focus_request"]
"""The kinds of signal of protocol 1. A reader accepts any string (see ``Signal``)."""

ShapeType = Literal["range", "rect", "lasso"]
"""The selection shapes of protocol 1. A reader accepts any string (see ``SelectionShape``)."""


class Actor(ProtocolModel):
    """Who did something. The service derives it from the credential, never from the command."""

    kind: ActorKind | str
    """``person`` (the desktop), ``local`` (the service secret: CLI, SDK, raw REST),
    ``agent`` (a session token) or ``studio`` (the service's own work), or a kind a newer
    Studio added: a reader accepts any string. An unknown kind is shown as unknown."""
    session: str | None = None
    """The agent session's ID. Present for ``agent`` and for no other known kind."""

    @model_validator(mode="after")
    def _agents_have_a_session(self) -> "Actor":
        known = self.kind in get_args(ActorKind)
        if known and (self.kind == "agent") != (self.session is not None):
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
    """For a tab another actor opened: whether it has been in front of its group. Null for
    a session that may not see the person's view."""
    hidden: SkipJsonSchema[bool] = Field(default=False, exclude=True)
    """The service's own, never sent: the person closed this tab, which only its opener is
    still sent (ADR 0012, point 3)."""


class SelectionShape(ProtocolModel):
    """A selection a view cannot list as items, in the view's data coordinates.

    For an image the coordinates are its pixels.
    """

    type: ShapeType | str
    """``range``, ``rect`` or ``lasso``, or a shape a newer Studio added: a reader accepts
    any string. In a ``WorkspaceSelection`` an unknown shape is read as no shape, because
    its other fields are the newer shape's own."""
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
    """The shape, for a selection that cannot list its items. A shape of a type this
    reader does not know is no shape."""
    summary: str

    @field_validator("shape", mode="before")
    @classmethod
    def _an_unknown_shape_is_no_shape(cls, value: Any) -> Any:
        if isinstance(value, dict):
            kind = value.get("type")
            if isinstance(kind, str) and kind not in get_args(ShapeType):
                return None
        return value


class Mark(ProtocolModel):
    """A selection by an actor other than the person, kept on the resource it marks."""

    id: Ulid
    source: ResourceRef
    items: list[ResourceRef]
    summary: str
    actor: Actor


class WorkspaceState(ProtocolModel):
    """What the person has in front of them: one per project."""

    lineage: Lineage
    """The log that ``rev`` and ``state_rev`` are numbers of. The caller sends it back with
    ``state_after``."""
    state_rev: int = Field(ge=0)
    """Counts changes to this state; view operations change it, not ``rev``."""
    rev: int = Field(ge=0)
    """The project revision this state is consistent with."""
    focus: ResourceRef | None
    """The person's focus."""
    focus_by: Actor | None = None
    """Whose request the person's focus follows: the session that they follow and that
    moved it, and null where the person set it (ADR 0012, point 5)."""
    open: list[OpenTab]
    follow_agent: str | None
    """The person's switch: null, or one session ID."""
    follow_paused: bool
    """Set by the desktop while keyboard focus is in the canvas."""
    follow_tab: ResourceRef | None = None
    """Follow's tab: one of the person's, named as that tab's ``ref`` is, which a followed
    request gave them and which they have done nothing with. The next followed request that
    needs a tab takes its place. Sent to the person and ``local`` only: a session that may
    see the person's view sees it as their tab."""
    selection: WorkspaceSelection | None
    """The person's; the only current selection."""
    marks: list[Mark]
    """The marks that have not been dismissed. A dismissed mark leaves the state but
    still resolves, and `workspace.get` lists it with its resource, so the person can
    show it again."""


class Signal(ProtocolModel):
    """Something to show the person at once: a highlight, or a request to look at what a
    session or ``local`` did not get to show (ADR 0003, sections 4 and 5). It is sent to
    the person and ``local`` on the stream, is not kept, and may be dropped."""

    kind: SignalKind | str
    actor: Actor
    refs: list[ResourceRef]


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
        message = "revision is a project reference pinned at r<N>.<lineage>"
        try:
            ref = parse_ref(
                self.revision.uri
            )  # the project's own revision: no leniency
        except RefError as exc:
            raise ValueError(f"{message}: {exc} ({exc.reason})") from exc
        if ref.project is None or ref.path or ref.version is None:
            raise ValueError(message)
        return self
