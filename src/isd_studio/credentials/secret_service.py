"""The Secret Service on the session bus (ADR 0006, section 2): GNOME Keyring, KWallet or
KeePassXC, through SecretStorage. An item is in the default collection, found by its
attributes.

SecretStorage is imported by name, at the first call. Looking at the store unlocks
nothing and creates nothing; reading a value, saving and removing may show the keyring's
prompt, and saving creates the default collection where there is none.
"""

from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from importlib import import_module
from typing import Any

from pydantic import SecretStr

from isd_studio.credentials.store import (
    ITEMS,
    SERVICE,
    Item,
    State,
    Status,
    StoreError,
    load,
)

APPLICATION = "isd-studio"
"""The attribute Studio's items carry. A test of a real store gives another."""

# D-Bus error names: the states they are, and the words a failed one may carry
STATES: dict[str, State] = {
    "org.freedesktop.DBus.Error.AccessDenied": "not-allowed",
    "org.freedesktop.Secret.Error.IsLocked": "locked",
}
CODES = {
    "org.freedesktop.DBus.Error.Disconnected": "disconnected",
    "org.freedesktop.DBus.Error.Failed": "failed",
    "org.freedesktop.DBus.Error.InvalidArgs": "invalid-arguments",
    "org.freedesktop.DBus.Error.LimitsExceeded": "limits-exceeded",
    "org.freedesktop.DBus.Error.NoMemory": "no-memory",
    "org.freedesktop.DBus.Error.Timeout": "timeout",
    "org.freedesktop.Secret.Error.NoSession": "no-session",
}


def _named(error: Exception) -> StoreError:
    """A reply's error that SecretStorage passes on: jeepney's, which has a name."""
    name = getattr(error, "name", None)
    if not isinstance(name, str) or not name.startswith("org.freedesktop."):
        return StoreError("failed", "unexpected")
    if state := STATES.get(name):
        return StoreError(state)
    return StoreError("failed", CODES.get(name, "dbus"))


class SecretServiceStore:
    def __init__(
        self, application: str = APPLICATION, library: Any = None, label: str = SERVICE
    ) -> None:
        self.application = application
        self.label = label
        self._bound = library  # the secretstorage package

    @contextmanager
    def _connected(self) -> Iterator[tuple[Any, Any]]:
        """The package and a connection of its own for one call. Its errors and the
        bus's become states; their text, which may name items and paths, goes nowhere."""
        library = self._bound or load(lambda: import_module("secretstorage"))
        errors = library.exceptions
        try:
            connection = library.dbus_init()
            try:
                yield library, connection
            finally:
                connection.close()
        except StoreError:
            raise
        except errors.PromptDismissedException:  # first: it is an ItemNotFound too
            raise StoreError("not-allowed") from None
        except errors.LockedException:
            raise StoreError("locked") from None
        except errors.SecretServiceNotAvailableException:
            raise StoreError("unavailable") from None
        except errors.SecretStorageException:
            raise StoreError("failed", "secret-service") from None
        except OSError:  # the bus is not there, or went away
            raise StoreError("unavailable") from None
        except Exception as error:  # noqa: BLE001 - its text goes nowhere
            raise _named(error) from None

    def _attributes(self, item: Item) -> dict[str, str]:
        return {"application": self.application, "item": item}

    def _items(self, library: Any, connection: Any, item: Item) -> list[Any]:
        try:
            collection = library.Collection(connection)  # the default; creates nothing
        except library.exceptions.ItemNotFoundException:
            return []
        return list(collection.search_items(self._attributes(item)))

    @staticmethod
    def _unlock(thing: Any) -> None:
        if thing.is_locked() and thing.unlock():  # True where the prompt was dismissed
            raise StoreError("not-allowed")

    def status(self) -> Status:
        try:
            with self._connected() as (library, connection):
                if not library.check_service_availability(connection):
                    return Status("unavailable")
        except StoreError as error:
            return error.status
        return Status("ready")

    def get(self, item: Item) -> SecretStr | None:
        with self._connected() as (library, connection):
            found = self._items(library, connection, item)
            if not found:
                return None
            self._unlock(found[0])
            value: bytes = found[0].get_secret()
        try:
            return SecretStr(value.decode("ascii"))
        except UnicodeDecodeError:  # its text quotes the value
            raise StoreError("failed", "not-text") from None

    def put(self, item: Item, value: SecretStr) -> None:
        data = value.get_secret_value().encode("ascii")
        with self._connected() as (library, connection):
            collection = library.get_default_collection(connection)
            self._unlock(collection)
            collection.create_item(
                self.label, self._attributes(item), data, replace=True
            )

    def delete(self, item: Item) -> None:
        with self._connected() as (library, connection):
            for found in self._items(library, connection, item):
                self._unlock(found)
                found.delete()

    def present(self) -> frozenset[Item]:
        with self._connected() as (library, connection):
            return frozenset(
                item for item in ITEMS if self._items(library, connection, item)
            )

    def since(self, item: Item) -> datetime | None:
        with self._connected() as (library, connection):
            found = self._items(library, connection, item)
            modified = found[0].get_modified() if found else 0
        return datetime.fromtimestamp(modified, UTC) if modified else None
