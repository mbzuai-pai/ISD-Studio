"""The store of the person's API key, and what may go into it (ADR 0006, section 2).

No code here writes a value to a file, and no setting selects a store that would. A value
is stored as its ASCII bytes, never as UTF-16, so that the longest one taken fits the
2,560 bytes of an item of the Windows store.
"""

import os
import sys
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from types import ModuleType
from typing import Literal, Protocol

from pydantic import SecretStr

Item = Literal["anthropic-api-key"]  # "siwc" is reserved and not made
ITEMS: tuple[Item, ...] = ("anthropic-api-key",)

State = Literal["ready", "locked", "not-allowed", "unavailable", "failed"]

CHARACTERS = 2048
"""The longest value taken."""

VARIABLE = "ISD_STUDIO_CREDENTIAL_STORE"
"""Set to ``none``, the service stores nothing: for a run by hand, and for tests."""

SERVICE = "ISD Studio"
"""The name Studio's items are stored under. A test of a real store gives another."""


@dataclass(frozen=True)
class Status:
    state: State
    # of "failed": the system's error number, or a word from a closed list. Never its text
    code: str | None = None


class StoreError(Exception):
    """The store did not do it, or with ``unanswered`` has not said yet. It carries a
    state and never the system's own text, which may name items and paths."""

    def __init__(
        self, state: State, code: str | None = None, *, unanswered: bool = False
    ) -> None:
        super().__init__(state if code is None else f"{state}({code})")
        self.status = Status(state, code)
        # the call was given up on and goes on in the system, which may still do it
        self.unanswered = unanswered


class CredentialStore(Protocol):
    """What a store of the system does. Each method but ``status`` raises StoreError."""

    def status(self) -> Status: ...

    def get(self, item: Item) -> SecretStr | None: ...

    def put(self, item: Item, value: SecretStr) -> None: ...

    def delete(self, item: Item) -> None:
        """An item that is not there is not an error."""

    def present(self) -> frozenset[Item]: ...

    def since(self, item: Item) -> datetime | None:
        """When the item was last written, asked without asking for its value."""


class MemoryStore:
    """A store that lasts as long as its process. For tests: nothing selects it."""

    def __init__(self) -> None:
        self._items: dict[Item, tuple[SecretStr, datetime]] = {}

    def status(self) -> Status:
        return Status("ready")

    def get(self, item: Item) -> SecretStr | None:
        held = self._items.get(item)
        return None if held is None else held[0]

    def put(self, item: Item, value: SecretStr) -> None:
        self._items[item] = (value, datetime.now(UTC))

    def delete(self, item: Item) -> None:
        self._items.pop(item, None)

    def present(self) -> frozenset[Item]:
        return frozenset(self._items)

    def since(self, item: Item) -> datetime | None:
        held = self._items.get(item)
        return None if held is None else held[1]


class NoStore:
    """No store: nothing is stored, and every call says so."""

    def status(self) -> Status:
        return Status("unavailable")

    def get(self, item: Item) -> SecretStr | None:
        raise StoreError("unavailable")

    def put(self, item: Item, value: SecretStr) -> None:
        raise StoreError("unavailable")

    def delete(self, item: Item) -> None:
        raise StoreError("unavailable")

    def present(self) -> frozenset[Item]:
        raise StoreError("unavailable")

    def since(self, item: Item) -> datetime | None:
        raise StoreError("unavailable")


def load(importing: Callable[[], ModuleType]) -> ModuleType:
    """What reaches the system, imported. A store does it at its first call, so that
    opening a store touches nothing, and a failure is told as a state. ``importing``
    names its module as a literal, which the scan for what may load PyTorch can read."""
    try:
        return importing()
    except Exception:  # noqa: BLE001 - its text may name paths
        raise StoreError("failed", "not-loaded") from None


def open_platform_store() -> CredentialStore:
    """The system's own store, or none on a system Studio has no binding for."""
    if sys.platform == "darwin":
        from isd_studio.credentials.macos import MacStore

        return MacStore()
    if sys.platform == "win32":
        from isd_studio.credentials.windows import WindowsStore

        return WindowsStore()
    if sys.platform == "linux":
        from isd_studio.credentials.secret_service import SecretServiceStore

        return SecretServiceStore()
    return NoStore()


def open_store() -> CredentialStore:
    """The store the service uses. The variable selects a weaker one only, and anything
    else in it stops the start, so that a misspelt value never reaches the system's."""
    chosen = os.environ.get(VARIABLE)
    if chosen is None:
        return open_platform_store()
    if chosen == "none":
        return NoStore()
    raise ValueError(f"{VARIABLE} takes one value, none. Unset it, or set it to none.")


def clean(pasted: SecretStr) -> SecretStr:
    """The value in ``pasted``, without the white space people copy along with it.
    ValueError says what is wrong with it, and never any of it."""
    value = pasted.get_secret_value().strip()
    if not value:
        wrong = "The key is empty."
    elif any(character.isspace() for character in value):
        wrong = "The key has a space or a line break inside it. Copy it in one piece."
    elif not (value.isascii() and value.isprintable()):
        wrong = "The key has a character that no API key has. Copy it again."
    elif len(value) > CHARACTERS:
        wrong = f"The key is longer than {CHARACTERS} characters. Copy it again."
    else:
        return SecretStr(value)
    raise ValueError(wrong)
