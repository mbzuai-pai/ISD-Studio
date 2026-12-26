"""What the policy is asked, and what it answers (ADR 0006, section 4).

The service fills a ``Call`` from what it has itself worked out: the actor from the
credential, the project from the route or the command, and the facts from the resources
the call touches. Nothing in it is taken from a caller's word.
"""

from collections.abc import Mapping
from dataclasses import dataclass, field
from types import MappingProxyType
from typing import Literal

from isd_workspace_protocol import Actor

PRESETS = ("read-only", "ask", "project", "full")
"""ADR 0002, section 7, from the tightest."""


@dataclass(frozen=True)
class Maker:
    """Who wrote a resource's current version, set its label or submitted a job.

    ``job`` and ``migration`` are two of the things that a version made by ``studio``
    can be, and ``unknown`` is the third, the watcher's (ADR 0006, section 10).
    """

    kind: Literal["person", "local", "agent", "job", "migration", "unknown"]
    session: str | None = None  # an agent's


@dataclass(frozen=True)
class TargetInfo:
    """A resource that a call changes, as the service finds it."""

    ref: str
    made_by: Maker
    label_set_by: Maker | None  # None: there is no label to protect


@dataclass(frozen=True)
class Call:
    """One call as the service describes it. What it leaves out does not allow."""

    actor: Actor
    operation: str
    project: str | None = None  # its UUID, or version 1's integer; None: none is named
    project_known: bool = False
    targets: tuple[TargetInfo, ...] = ()  # none, where one is changed: anyone's
    outside_folder: bool | None = (
        None  # an import's source; None: not said to be inside
    )
    scope: str | None = None  # what a grant is for: a job's operation, an export folder


@dataclass(frozen=True)
class Grant:
    """One thing the person lets a session do without being asked."""

    operation: str
    scope: str | None = None


@dataclass(frozen=True)
class SessionRecord:
    """An agent session as the policy knows it."""

    session_id: str
    project: str
    preset: str  # during a turn, the one in effect for it
    grants: frozenset[Grant] = frozenset()
    closed: bool = field(kw_only=True)


@dataclass(frozen=True)
class Snapshot:
    """The settings a decision is made against. It is replaced, never changed."""

    sessions: Mapping[str, SessionRecord] = field(default_factory=dict)
    version: int = 0
    unreadable: frozenset[str] = frozenset()
    """The UUIDs of the projects whose settings cannot be read. None of their sessions is
    in ``sessions``, and that is not to say that they were revoked."""

    def __post_init__(self) -> None:
        object.__setattr__(self, "sessions", MappingProxyType(dict(self.sessions)))


@dataclass(frozen=True)
class Allow:
    pass


@dataclass(frozen=True)
class Deny:
    reason: str


@dataclass(frozen=True)
class Ask:
    """The person is to decide. The wording is the interface's."""

    operation: str
    targets: tuple[str, ...]
    reason: str
    grant: Grant | None = None  # what would pre-approve the next such call


Decision = Allow | Deny | Ask
