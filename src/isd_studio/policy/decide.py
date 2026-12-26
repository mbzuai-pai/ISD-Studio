"""The one function that decides (ADR 0006, section 4).

``decide`` reads its two arguments and nothing else: no file, no clock, no global that
changes. The first rule that matches decides, under the labels of
``docs/development/credentials-and-permissions.md``, which has R1 at authentication.
"""

from collections.abc import Iterable

from isd_studio.policy.model import (
    PRESETS,
    Allow,
    Ask,
    Call,
    Decision,
    Deny,
    Grant,
    Snapshot,
)
from isd_studio.policy.operations import OPERATIONS
from isd_workspace_protocol.refs import RefError, read_ref

ACTORS = ("person", "local", "agent", "studio")


def decide(call: Call, snapshot: Snapshot) -> Decision:
    actor = call.actor.kind
    # R0: what is not in the tables, and a project that is not known
    if actor not in ACTORS:
        return Deny("unknown_actor")
    operation = OPERATIONS.get(call.operation)
    if operation is None:
        return Deny("unknown_operation")
    if (
        call.project is not None
        and not call.project_known
        and not (
            # which is how a forgotten project comes back
            actor in ("person", "local")
            and call.operation in ("projects.open", "projects.locate")
        )
    ):
        return Deny("unknown_project")  # answered as the route's own 404
    # R2
    if operation.person_only and actor != "person":
        return Deny("person_only")
    # R3, R4
    if actor in ("studio", "person"):
        return Allow()
    why = operation.why(call) if operation.why else None
    targets = tuple(target.ref for target in call.targets)
    # R5: ``local`` does what version 1 did, and what cannot lose anyone's work
    if actor == "local":
        if operation.in_v1 or why is None:
            return Allow()
        return Ask(call.operation, targets, why)
    # R6, and what an agent never does
    session = snapshot.sessions.get(call.actor.session or "")
    if session is None and call.project in snapshot.unreadable:
        return Deny("settings_unreadable")  # said as it is: nothing has ended
    if session is None or session.closed:
        return Deny("session_closed")
    if operation.not_for_agents or call.operation.startswith("projects."):
        return Deny("not_for_agents")
    if call.project is None:
        return Deny("no_project")  # a session's token reaches its own project only
    if call.project != session.project:
        return Deny("another_project")  # R1 is authentication's; this stands behind it
    if session.preset not in PRESETS:
        return Deny("unknown_preset")  # R12: nothing is read into it
    writes = operation.kind in ("write", "consequential") and not operation.any_preset
    # R7
    if session.preset == "read-only" and writes:
        return Deny("session_read_only")
    # R7a
    if session.preset == "ask" and writes and why is None:
        return Ask(call.operation, targets, "preset_asks")
    # R8, R9
    if why is None:
        return Allow()
    # R10
    grant = None
    if operation.grantable and call.scope is not None:
        grant = Grant(call.operation, call.scope)
        if grant in session.grants:
            return Allow()
    # R11
    return Ask(call.operation, targets, why, grant)


def names_another_project(project: str, refs: Iterable[str]) -> bool:
    """The reference check (R-ref), made before ``decide`` for every actor.

    True where one of ``refs`` names a project other than the call's: the call is then
    answered as for a resource that is not there. A text that cannot be read as a
    reference counts as one that does.
    """
    for ref in refs:
        try:
            named = read_ref(ref).project
        except RefError:
            return True
        if named is not None and named != project:
            return True
    return False
