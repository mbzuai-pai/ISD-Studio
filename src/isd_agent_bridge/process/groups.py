"""Finding the process groups of the commands a runtime started (ADR 0002, section 3).

A Codex command runs in a process group and session of its own, so signalling the
app-server's group does not reach it. The bridge records each command's group so that it
can end what a killed app-server left. Both functions block for as long as one ``ps``
call, so an async caller runs them in a thread. On Windows there are no groups: the job
object of each runtime holds everything it started.
"""

import sys

from isd_agent_bridge.process import _posix


def command_groups(root: int) -> set[int]:
    """The groups, other than ``root``'s own, that hold a process below ``root``."""
    if sys.platform == "win32":
        return set()
    return _posix.command_groups_below(root)


def own_group() -> int | None:
    return None if sys.platform == "win32" else _posix.own_group()
