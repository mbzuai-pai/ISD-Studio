"""Names that may stand in a committed file, and stand-ins for every other name.

The name of a process, an app, a plugin or an MCP server on the maintainer's machine says
what is installed there. Nothing in a committed file may carry one: a name is either on the
list below (Codex itself, the prototype's stand-in, a placeholder) or it is replaced by
``child-N`` (a process) or ``user-server-N`` (an MCP server of the user's own).
"""

from __future__ import annotations

import re

# The processes that may be named: Codex itself and the stand-in MCP server of the prototype.
PROCESS_NAMES = frozenset({"codex", "isd"})
# The MCP servers that may be named: the stand-in and its variants, and Codex's own apps server.
STUDIO_SERVERS = frozenset(
    {"isd", "bad", "isd-bad", "required", "ok", "stub", "codex_apps"}
)
# What a replaced name looks like.
STAND_IN = re.compile(r"<[^<>]+>|user-server-\d+|child-\d+")


class Labels:
    """Replace each distinct name by ``<prefix>N``, numbered in the order the names appear."""

    def __init__(self, prefix: str, kept: frozenset[str] = frozenset()) -> None:
        self.prefix = prefix
        self.kept = kept
        self.names: dict[str, str] = {}

    def __call__(self, name: str) -> str:
        if name in self.kept or STAND_IN.fullmatch(name):
            return name
        if name not in self.names:
            self.names[name] = f"{self.prefix}{len(self.names) + 1}"
        return self.names[name]


def is_name_list(value: object) -> bool:
    """A list of ``[name, number]`` pairs, as a row script writes a process list."""
    return (
        isinstance(value, list)
        and bool(value)
        and all(
            isinstance(item, (list, tuple))
            and len(item) == 2
            and sorted(type(x).__name__ for x in item)
            in (["float", "str"], ["int", "str"])
            for item in value
        )
    )
