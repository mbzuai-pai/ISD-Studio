"""Starting, reading, stopping and recording the processes of agent runtimes (ADR 0002, section 3).

``RuntimeProcess`` is one runtime: its pipes, which work under any event loop, and its
stop. ``ProcessRegistry`` records each runtime and its command groups in the data
directory and ends what a previous service left behind. Nothing here knows what a runtime
says on its pipes: the adapters do.
"""

from isd_agent_bridge.process.commands import CommandGroup
from isd_agent_bridge.process.groups import command_groups, own_group
from isd_agent_bridge.process.records import CleanupReport, ProcessRegistry
from isd_agent_bridge.process.runtime import (
    EXIT_GRACE,
    INTERRUPT_GRACE,
    KILL_WAIT,
    OUTPUT_WAIT,
    InputClosed,
    LineStream,
    LineTooLong,
    ProcessError,
    RuntimeProcess,
    StopReport,
    UnsupportedExecutable,
    check_executable,
)

__all__ = [
    "EXIT_GRACE",
    "INTERRUPT_GRACE",
    "KILL_WAIT",
    "OUTPUT_WAIT",
    "CleanupReport",
    "CommandGroup",
    "InputClosed",
    "LineStream",
    "LineTooLong",
    "ProcessError",
    "ProcessRegistry",
    "RuntimeProcess",
    "StopReport",
    "UnsupportedExecutable",
    "check_executable",
    "command_groups",
    "own_group",
]
