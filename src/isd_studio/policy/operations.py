"""Every operation the policy knows (ADR 0003, section 3; ADR 0006, section 4).

An operation that is not here is denied. The names beyond ADR 0003's table are for
version 1's routes, so that no route is outside this one. An operation that only the
person may do is added with the route that brings it.
"""

from collections.abc import Callable
from dataclasses import dataclass
from typing import Literal

from isd_studio.policy.model import Call, Maker

Class = Literal["read", "view", "write", "consequential"]


def another_actors(call: Call, maker: Maker) -> bool:
    """Whether what ``maker`` made is someone else's work to whoever makes the call.

    A version the migration wrote is the person's own to them and to their scripts
    (ADR 0006, section 4); what a job or the watcher wrote is nobody's own.
    """
    actor = call.actor.kind
    if maker.kind == "migration":
        return actor not in ("person", "local")
    if maker.kind == "agent":
        return actor != "agent" or maker.session != call.actor.session
    return maker.kind != actor  # "job" and "unknown" are no actor's kind


# A call that changes something and names no target does not say whose it is: each of
# the three below takes it to be someone else's.


def _overwrites(call: Call) -> str | None:
    if not call.targets or any(
        another_actors(call, target.made_by) for target in call.targets
    ):
        return "overwrites_other_actors_version"
    return None


def _changes_a_label(call: Call) -> str | None:
    # A label whose setter is not known counts as one the person set. To an agent so does
    # one that ``local`` set: under ``isd-studio serve`` the person's calls are ``local``.
    persons: tuple[str, ...] = ("person", "migration", "unknown")
    if call.actor.kind == "agent":
        persons += ("local",)
    if not call.targets:
        return "changes_person_label"
    for target in call.targets:
        setter = target.label_set_by
        if setter is not None and setter.kind in persons:
            return "changes_person_label"
    return None


def _cancels(call: Call) -> str | None:
    if not call.targets or any(
        another_actors(call, target.made_by) for target in call.targets
    ):
        return "cancels_other_actors_job"
    return None


def _from_outside(call: Call) -> str | None:
    return None if call.outside_folder is False else "outside_folder"


def _always(reason: str) -> Callable[[Call], str | None]:
    return lambda call: reason


@dataclass(frozen=True)
class Operation:
    kind: Class
    in_v1: bool = False  # version 1 had it: ``local`` does it without being asked
    person_only: bool = False
    # an agent never does it, whatever its preset, its grants or the project it names
    not_for_agents: bool = False
    any_preset: bool = False  # a session's preset does not hold it back
    grantable: bool = False  # a grant may pre-approve it, for its scope
    why: Callable[[Call], str | None] | None = None  # why this call is consequential


_READ = Operation("read")
_V1_READ = Operation("read", in_v1=True)
_VIEW = Operation("view")
_PERSONS_VIEW = Operation("view", person_only=True)
_V1_WRITE = Operation("write", in_v1=True)
# The service's own state, and computing on a model, which an agent does through a job
# (ADR 0006, section 4, version 1's operations with no project)
_V1_NOT_FOR_AGENTS = Operation("read", in_v1=True, not_for_agents=True)

OPERATIONS: dict[str, Operation] = {
    "workspace.resolve": _READ,
    "workspace.get": _READ,
    "workspace.list": _READ,
    "workspace.state": _READ,
    "workspace.changes": _READ,
    "workspace.open": _VIEW,
    "workspace.close": _VIEW,
    "workspace.focus": _VIEW,
    "workspace.select": _VIEW,
    "workspace.highlight": _VIEW,
    "workspace.dismiss": _PERSONS_VIEW,
    "workspace.follow": _PERSONS_VIEW,
    "workspace.freeze": _PERSONS_VIEW,
    # the person's answer to a command that waits (R2)
    "approvals.decide": Operation("write", person_only=True),
    "workspace.label": Operation("write", why=_changes_a_label),
    "artifacts.register": _V1_WRITE,  # version 1 registers an experiment's files
    "artifacts.create": Operation("write"),
    "artifacts.update": Operation("write", why=_overwrites),
    "artifacts.restore": Operation("write", why=_overwrites),
    "artifacts.remove": Operation("consequential", why=_always("removes")),
    "artifacts.export": Operation(
        "consequential", grantable=True, why=_always("exports")
    ),
    "artifacts.record_evidence": Operation("write", any_preset=True),
    "datasets.import": Operation("write", in_v1=True, why=_from_outside),
    "datasets.records": _V1_READ,
    "experiments.create": _V1_WRITE,
    "jobs.submit": Operation(
        "consequential", in_v1=True, grantable=True, why=_always("submits_job")
    ),
    "jobs.cancel": Operation("write", in_v1=True, why=_cancels),
    "jobs.list": _V1_READ,
    "jobs.status": _V1_READ,
    "jobs.result": _V1_READ,
    "jobs.logs": _READ,
    "jobs.operations": _V1_READ,
    "projects.create": _V1_WRITE,
    "projects.open": Operation("write"),
    "projects.locate": Operation("write"),
    "projects.rename": Operation("write"),
    "projects.forget": Operation("write"),
    "projects.list": _V1_READ,
    "projects.get": _V1_READ,
    "models.list": _V1_READ,
    "models.heads": _V1_READ,
    "models.workflows": _V1_READ,
    "atlas.list": _V1_READ,
    "atlas.features": _V1_READ,
    "providers.riboloop": _V1_NOT_FOR_AGENTS,
    "service.status": _V1_NOT_FOR_AGENTS,
    "service.devices": _V1_NOT_FOR_AGENTS,
    # these compute and store nothing
    "predictions.compute": _V1_NOT_FOR_AGENTS,
    "bench.split": _V1_READ,
    "bench.metrics": _V1_READ,
    "bench.probe": _V1_READ,
    "bench.report": _V1_READ,
    # the person's API key: the store's state, and saving and removing the key
    "credentials.status": Operation("read", person_only=True),
    "credentials.save": Operation("write", person_only=True),
    "credentials.remove": Operation("write", person_only=True),
    # Studio's own agent sessions (ADR 0002, section 1): the desktop's secret changes
    # them and either secret reads them; no session's token opens a route of theirs
    "agent.read": Operation("read", not_for_agents=True),
    "agent.control": Operation("write", person_only=True),
    # a project's permission settings
    "permissions.read": Operation("read", person_only=True),
    "permissions.change": Operation("write", person_only=True),
}
