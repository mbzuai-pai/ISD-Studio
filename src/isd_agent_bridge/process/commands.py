"""The group of a command, and the one rule for when the layer may end it (ADR 0002, section 3).

A Codex command runs in a session and group of its own, so it is not reached by signalling
the app-server's group; the bridge records each group and ends it when it ends a runtime.
A group is an ID, and an ID can be reused, so a recorded group is ended only if it is
still the group that was recorded. That is decided here, by one function that both the
live stop (``RuntimeProcess.stop``) and the cleanup after a restart
(``ProcessRegistry.end_left_by_previous_service``) use:

* a command leads its own session, so its group's ID is the ID of its leader. A group is
  recorded with the leader's start token. If the leader is alive with the same token the
  group is the recorded one, whatever the clock says;
* if the leader is gone and members are left, the group's ID cannot have been reused for
  another group (that needs a process with that ID), but the members may belong to a later
  group whose leader started and died. The ADR's rule then decides: at least one member
  started no later than the moment the group was recorded, with a little slack for the
  coarse clocks;
* if a different process has the leader's ID, the recorded group is gone and the number is
  someone else's. Nothing is ended;
* a group recorded with no leader is not ended while any process has its ID. No process had
  the ID then, or (macOS) ``ps`` could not read the leader's start: the process that has it
  now is one that came later, or the leader itself, and the two cannot be told apart. The
  safe side is to end nothing, and the reason says so;

It only ever makes the ADR's rule stricter. On Windows there are no groups, and the job
object of each runtime does this work.
"""

import dataclasses
import subprocess
import sys
import time
from collections.abc import Callable
from typing import Any

from isd_agent_bridge.process import _posix

# The clock of a start time is a second or two coarse, and so is a record's time.
CLOCK_SLACK = 2.0
# The reason that says nothing is left to end, which is not a refusal.
GONE = "no process is in the group"
# The refusal that says the check could not be made.
UNREADABLE = "the process table could not be read"
# The refusals that say the recorded group is not at that number: it is another process's
# now, or a number this service never signals. See :func:`may_run`.
REUSED = "its ID belongs to another process now"
NOT_OURS = "not a group this service may signal"
NO_GROUPS = "there are no process groups on Windows"

# What a recorded group is. A command is what the person's agent ran; a helper is a process
# group that the runtime started for itself below it (an MCP server, say). A record written
# without a kind is a command: the reader's default, so that an older record is read as it
# always was, and a helper is only ever named so by the adapter that saw it start.
COMMAND = "command"
HELPER = "helper"


@dataclasses.dataclass(frozen=True)
class CommandGroup:
    """A command's process group as it was recorded."""

    pgid: int
    # the start token of the process whose ID is ``pgid`` when it was recorded: the
    # command's leader. None if no process had the ID then, or (macOS) ``ps`` could not read
    # its start, or on Windows. Such a group is not ended while any process has its ID: one
    # that came later, or the leader itself
    leader: str | None
    recorded: float  # seconds since the epoch
    kind: str = COMMAND  # COMMAND or HELPER; the same rule ends both

    @classmethod
    def capture(
        cls,
        pgid: int,
        *,
        clock: Callable[[], float] = time.time,
        kind: str = COMMAND,
    ) -> "CommandGroup":
        """Record a group now, with the start token of the process that has its ID."""
        leader = None if sys.platform == "win32" else _posix.start_token(pgid)
        return cls(pgid, leader, clock(), kind)

    def to_json(self) -> dict[str, Any]:
        entry: dict[str, Any] = {
            "pgid": self.pgid,
            "leader": self.leader,
            "recorded": self.recorded,
        }
        if self.kind != COMMAND:
            entry["kind"] = self.kind  # a command's entry is what it always was
        return entry

    @classmethod
    def from_json(cls, raw: object) -> "CommandGroup | None":
        """The group a stored entry describes, or None if it is not a well-formed entry."""
        if not isinstance(raw, dict):
            return None
        pgid, leader, recorded = (
            raw.get("pgid"),
            raw.get("leader"),
            raw.get("recorded"),
        )
        if type(pgid) is not int or pgid <= 1:
            return None
        if leader is not None and not isinstance(leader, str):
            return None
        if isinstance(recorded, bool) or not isinstance(recorded, int | float):
            return None
        kind = raw.get("kind", COMMAND)
        if kind not in (COMMAND, HELPER):
            return None
        return cls(pgid, leader, float(recorded), kind)


def why_not(group: CommandGroup, *, slack: float = CLOCK_SLACK) -> str | None:
    """None if ``group`` is still the group that was recorded and may be ended; else why not.

    :data:`GONE` says there is nothing to end. Any other reason is a refusal. This reads
    the process table, which on macOS runs ``ps``, so an async caller runs it in a thread.
    """
    if sys.platform == "win32":
        return NO_GROUPS
    if not _posix.may_signal(group.pgid):
        return NOT_OURS
    leader_now = _posix.start_token(group.pgid)
    if leader_now is not None:
        # a process has the group's ID. A group recorded with a leader's token is the
        # recorded one only if it is that process. One recorded with none is either a
        # process that came later, whose group is its own, or the leader whose start could
        # not be read; nothing tells them apart, so it is not ended
        if leader_now == group.leader:
            return None
        if group.leader is None:
            return "a process has its ID, and no leader was recorded"
        return REUSED
    try:
        members = _posix.group_members(group.pgid)
        if not members:
            return GONE
        for member in members:
            started = _posix.start_time(member)
            if started is not None and started <= group.recorded + slack:
                return None
    except (OSError, subprocess.SubprocessError):
        return UNREADABLE
    return "no member started before the group was recorded"


def may_run(reason: str) -> bool:
    """Whether a group that :func:`why_not` gave ``reason`` for may still be running.

    False where the reason says the recorded group is not there. Any other refusal means
    that nothing can vouch that it ended (ADR 0005, point 6): it is not ended, its record
    is kept, and no command is told ended on the strength of it.
    """
    return reason not in (GONE, REUSED, NOT_OURS, NO_GROUPS)


def is_alive(group: CommandGroup, *, slack: float = CLOCK_SLACK) -> bool | None:
    """Whether ``group`` still has a live member, by the rule of :func:`why_not`.

    True if it is still the group that was recorded and has members; False if it is gone, or
    its ID is another group's now (a record of either is of nothing); None if that could not
    be told, so that the record stays. Reads the process table: an async caller runs it in
    a thread.
    """
    reason = why_not(group, slack=slack)
    if reason is None:
        return True
    if may_run(reason):
        return None
    return False
