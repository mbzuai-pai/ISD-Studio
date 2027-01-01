"""What the job on this thread was submitted with (ADR 0023).

A job of a project reads and writes that project alone, though it asks for it by version
1.0's integer, which another folder can take over. What it reads from a file is the
version that was pinned when it was submitted.
"""

from collections.abc import Mapping
from contextvars import ContextVar
from dataclasses import dataclass
from typing import Final

__all__ = ["CURRENT", "JobScope"]


@dataclass(frozen=True)
class JobScope:
    project: str  # its UUID
    refs: tuple[str, ...]  # the job's and its run's, for what it registers
    pins: Mapping[str, str]  # by path in the project, such as "artifact/3"


CURRENT: Final[ContextVar[JobScope | None]] = ContextVar("isd_job", default=None)
