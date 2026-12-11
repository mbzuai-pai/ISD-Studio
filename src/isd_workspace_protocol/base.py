"""What every model of the protocol shares."""

from typing import Annotated, Final, Literal

from pydantic import BaseModel, ConfigDict, StringConstraints

__all__ = [
    "PROTOCOL_VERSION",
    "Lineage",
    "ProtocolModel",
    "ProtocolVersion",
    "RequestModel",
    "Ulid",
]

PROTOCOL_VERSION: Final = 1
"""``"protocol": 1`` on every envelope. Changes within a major version only add."""

# A ULID: 26 Crockford base32 characters, uppercase, the first at most 7 (128 bits).
Ulid = Annotated[str, StringConstraints(pattern=r"^[0-7][0-9A-HJKMNP-TV-Z]{25}$")]
"""A ULID, the form of a command, run, selection or mark ID."""

# The lineage of a revision log: 8 lowercase Crockford base32 characters.
Lineage = Annotated[str, StringConstraints(pattern=r"^[0-9a-hjkmnp-tv-z]{8}$")]
"""Names a revision log; a new one starts when a folder is copied or restored."""

ProtocolVersion = Literal[1]


class ProtocolModel(BaseModel):
    """A message or a resource the service sends.

    A reader ignores fields it does not know: the protocol changes by adding fields
    within a major version, so a newer service may send more than an older client knows.
    """

    model_config = ConfigDict(extra="ignore", use_attribute_docstrings=True)


class RequestModel(ProtocolModel):
    """A message the service validates before it acts on it: unknown fields are errors."""

    model_config = ConfigDict(extra="forbid")
