"""The macOS keychain (ADR 0006, section 2): one generic password for each item, in the
person's default keychain. Here are the queries and what an answer means; the calls into
the system are in ``_security``.

A query for an item's attributes says to fail where the system would ask the person, so
that looking at the store raises no dialog. Reading a value, saving and removing may
raise one.
"""

from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from importlib import import_module
from typing import Protocol, cast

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


@dataclass(frozen=True)
class Constant:
    """One of the Security framework's own strings, by its name."""

    name: str


Query = Mapping[str, Constant | str | bytes | bool]
"""A dictionary for a SecItem call. Each key is the name of one of the framework's."""


class Keychain(Protocol):
    """The calls, each answering the system's status number."""

    def find_date(self, query: Query) -> tuple[int, float | None]:
        """The found item's modification date, in seconds since 2001."""

    def find_value(self, query: Query) -> tuple[int, bytes | None]: ...

    def add(self, attributes: Query) -> int: ...

    def update(self, query: Query, attributes: Query) -> int: ...

    def delete(self, query: Query) -> int: ...


DONE = 0
DUPLICATE = -25299  # errSecDuplicateItem
NOT_FOUND = -25300  # errSecItemNotFound

STATES: dict[int, State] = {
    -128: "not-allowed",  # errSecUserCanceled: a cancelled unlock, a declined request
    -25293: "not-allowed",  # errSecAuthFailed
    -25308: "locked",  # errSecInteractionNotAllowed: it would have asked the person
    -25315: "locked",  # errSecInteractionRequired
    -25291: "unavailable",  # errSecNotAvailable
    -25294: "unavailable",  # errSecNoSuchKeychain
    -25307: "unavailable",  # errSecNoDefaultKeychain
}

EPOCH = datetime(2001, 1, 1, tzinfo=UTC)  # CoreFoundation counts from here

ATTRIBUTES: Query = {
    "kSecReturnAttributes": True,
    "kSecMatchLimit": Constant("kSecMatchLimitOne"),
    "kSecUseAuthenticationUI": Constant("kSecUseAuthenticationUIFail"),
}
VALUE: Query = {
    "kSecReturnData": True,
    "kSecMatchLimit": Constant("kSecMatchLimitOne"),
}


def _error(code: int) -> StoreError:
    state = STATES.get(code)
    return StoreError("failed", str(code)) if state is None else StoreError(state)


class MacStore:
    def __init__(self, service: str = SERVICE, keychain: Keychain | None = None):
        self.service = service
        self._bound = keychain

    def _keychain(self) -> Keychain:
        if self._bound is None:
            module = load(lambda: import_module("isd_studio.credentials._security"))
            self._bound = cast(Keychain, module)
        return self._bound

    def _items(self) -> Query:
        return {
            "kSecClass": Constant("kSecClassGenericPassword"),
            "kSecAttrService": self.service,
        }

    def _item(self, item: Item) -> Query:
        return {**self._items(), "kSecAttrAccount": item}

    def status(self) -> Status:
        try:
            code, _ = self._keychain().find_date({**self._items(), **ATTRIBUTES})
        except StoreError as error:
            return error.status
        if code in (DONE, NOT_FOUND):
            return Status("ready")
        return _error(code).status

    def _look(self, item: Item) -> tuple[bool, datetime | None]:
        code, seconds = self._keychain().find_date({**self._item(item), **ATTRIBUTES})
        if code == NOT_FOUND:
            return False, None
        if code != DONE:
            raise _error(code)
        return True, None if seconds is None else EPOCH + timedelta(seconds=seconds)

    def present(self) -> frozenset[Item]:
        return frozenset(item for item in ITEMS if self._look(item)[0])

    def since(self, item: Item) -> datetime | None:
        return self._look(item)[1]

    def get(self, item: Item) -> SecretStr | None:
        code, value = self._keychain().find_value({**self._item(item), **VALUE})
        if code == NOT_FOUND:
            return None
        if code != DONE or value is None:
            raise _error(code)
        try:
            return SecretStr(value.decode("ascii"))
        except UnicodeDecodeError:  # its text quotes the value
            raise StoreError("failed", "not-text") from None

    def put(self, item: Item, value: SecretStr) -> None:
        # replaced in place, never deleted and added: a refused add would lose the old one
        keychain = self._keychain()
        data = {"kSecValueData": value.get_secret_value().encode("ascii")}
        code = keychain.update(self._item(item), data)
        if code == NOT_FOUND:
            added = {**self._item(item), **data, "kSecAttrLabel": self.service}
            code = keychain.add(added)
            if code == DUPLICATE:  # another process added it in between
                code = keychain.update(self._item(item), data)
        if code != DONE:
            raise _error(code)

    def delete(self, item: Item) -> None:
        code = self._keychain().delete(self._item(item))
        if code not in (DONE, NOT_FOUND):
            raise _error(code)
