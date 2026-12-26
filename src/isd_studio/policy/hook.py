"""ADR 0003's ``authorize(command, actor, targets)`` as a shell around ``decide``.

The service hands it to the bridge as ``BridgeHost.authorize``. What a command does is
for the service's command layer to work out, which ``describe`` stands for: a command
names neither its project nor where an import's source lies.
"""

from collections.abc import Callable, Sequence
from dataclasses import asdict

from isd_agent_bridge.host import Authorize
from isd_agent_bridge.interface import Json
from isd_studio.policy.decide import decide
from isd_studio.policy.model import Allow, Call, Decision, Deny, Snapshot
from isd_workspace_protocol import Actor, Command

Describe = Callable[[Command, Actor, Sequence[Json]], Call]


def as_json(decision: Decision) -> Json:
    if isinstance(decision, Allow):
        return {"decision": "allow"}
    if isinstance(decision, Deny):
        return {"decision": "deny", "reason": decision.reason}
    return {"decision": "ask", **asdict(decision), "targets": list(decision.targets)}


def authorize_hook(describe: Describe, snapshot: Callable[[], Snapshot]) -> Authorize:
    async def authorize(
        command: Command, actor: Actor, targets: Sequence[Json]
    ) -> Json:
        return as_json(decide(describe(command, actor, targets), snapshot()))

    return authorize
