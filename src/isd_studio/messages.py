"""Error messages shared by every interface: bounded in length and readable on one line.

The REST API, the Python library, the command line and the MCP server pass these
messages on unchanged, and the desktop app shows them in a single paragraph, so they
never rely on line breaks. User-supplied values (record IDs, field names) are
shortened, sequences are never repeated, and a batch names only its first problems.
"""

import os

MESSAGE_LIMIT = 2000  # characters in any one message
SHOWN = 5  # problems named in a batch message; the rest are counted
_ID_LIMIT = 40


def bounded(text: str) -> str:
    return text if len(text) <= MESSAGE_LIMIT else text[: MESSAGE_LIMIT - 1] + "…"


def short(value: str) -> str:
    """A user-supplied name, quoted and shortened for a message."""
    if len(value) > _ID_LIMIT:
        value = value[:_ID_LIMIT] + "…"
    return repr(value)


class RecordProblems:
    """Collects one problem per record of a batch, then reports them together."""

    def __init__(self, total: int) -> None:
        self.total = total
        self.problems: list[str] = []
        self.count = 0

    def add(self, position: int, identifier: object, reason: str) -> None:
        self.count += 1
        if len(self.problems) < SHOWN:
            label = f"Record {position:,}"
            if isinstance(identifier, str) and identifier.strip():
                label += f" ({short(identifier)})"
            self.problems.append(f"{label}: {reason}")

    def raise_if_any(self) -> None:
        if not self.count:
            return
        if self.count == 1:
            raise ValueError(bounded(self.problems[0]))
        text = f"{self.count:,} of {self.total:,} records cannot be used. " + " ".join(
            self.problems
        )
        if self.count > SHOWN:
            text += f" {self.count - SHOWN:,} more records have problems."
        raise ValueError(bounded(text))


def setup_message(problem: str, desktop: str, commands: list[str]) -> str:
    """What is missing, then both ways to set it up: the desktop app's copyable
    commands, or the same commands for the runtime that is serving, in its shell."""
    shell = "in PowerShell" if os.name == "nt" else "in a terminal"
    steps = ", then ".join(f"`{command}`" for command in commands)
    return bounded(
        f"{problem} Copy {desktop} in the desktop app, or {shell} run {steps}."
    )
