"""The command core's permission gate, answered by the policy (ADR 0006, section 4).

:class:`~isd_studio.workspace.commands.Commands` asks a gate, and :func:`policy_gate` makes
one that puts each question to ``decide``. Nothing in what is asked is a caller's word: the
actor is the credential's, and the rest is what the project's store holds.
"""

from collections.abc import Callable
from typing import Final, Literal

from isd_studio.policy.decide import decide
from isd_studio.policy.model import (
    Allow,
    Ask,
    Call,
    Deny,
    Maker,
    Snapshot,
    TargetInfo,
)
from isd_studio.workspace import store
from isd_studio.workspace.commands import (
    Affected,
    Allowed,
    Asked,
    Denied,
    Gate,
    Question,
)
from isd_studio.workspace.words import TO_ALLOW

__all__ = ["policy_gate"]

# What the policy calls each of the three writes of Studio's that the store tells apart.
# A version that the watcher saw appear has a maker nobody knows.
_STUDIO: Final[dict[store.StudioWrite, Literal["migration", "unknown", "job"]]] = {
    "migration": "migration",
    "watcher": "unknown",
    "job": "job",
}


def policy_gate(snapshot: Callable[[], Snapshot]) -> Gate:
    """A gate that decides against the settings ``snapshot`` gives at the time of asking."""

    def gate(question: Question) -> Allowed | Denied | Asked:
        decision = decide(_call(question), snapshot())
        if isinstance(decision, Allow):
            return Allowed()
        if isinstance(decision, Deny):
            return Denied(decision.reason)
        return Asked(decision.reason, _to_allow(decision))

    return gate


def _call(question: Question) -> Call:
    return Call(
        actor=question.actor,
        operation=question.operation,
        project=question.project,
        project_known=True,  # its store is what the question was read from
        # A question does not say where a source is. Until one does, it is taken to be
        # outside the folder, which asks; no scope is passed, so no grant matches.
        outside_folder=True,
        targets=tuple(_target(affected) for affected in question.targets),
    )


def _target(affected: Affected) -> TargetInfo:
    return TargetInfo(
        ref=affected.uri,
        made_by=_maker(affected.made_by),
        # To the policy, no setter means no label to protect. A label whose setter is not
        # known has one, and so has the place of one that was taken off with the person's
        # yes (ADR 0011).
        label_set_by=None
        if affected.label is None and affected.label_set_by is None
        else _maker(affected.label_set_by),
    )


def _maker(found: store.Maker | None) -> Maker:
    """The store's answer as the policy takes it: what it cannot tell is ``unknown``."""
    if found is None:
        return Maker("unknown")
    kind = found.actor.get("kind")
    if kind == "person" or kind == "local":
        return Maker(kind)
    if kind == "agent":
        return Maker("agent", found.actor.get("session"))
    if kind == "studio" and found.studio is not None:
        return Maker(_STUDIO[found.studio])
    return Maker("unknown")


def _to_allow(asked: Ask) -> str | None:
    """What would let the call through unasked; None where only the person can do it."""
    words = TO_ALLOW.get(asked.reason)
    scope = None if asked.grant is None else asked.grant.scope
    if words is None or ("{scope}" in words and scope is None):
        return None
    return words.format(scope=scope)
