"""Windows Credential Manager (ADR 0006, section 2): a generic credential for each item,
kept on this computer and not roaming. Here are the structure and what an answer means;
the calls into the system are in ``_advapi32``.

Windows has no query for an item's attributes alone, so looking at an item reads it: the
date is taken and the value is overwritten with zeros before the system frees it.
"""

import ctypes
from collections.abc import Iterator
from contextlib import contextmanager
from ctypes import c_uint32, c_void_p, c_wchar_p
from datetime import UTC, datetime, timedelta
from importlib import import_module
from typing import Any, Protocol, cast

from pydantic import SecretStr

from isd_studio.credentials.store import (
    ITEMS,
    SERVICE,
    Item,
    Status,
    StoreError,
    load,
)

GENERIC = 1  # CRED_TYPE_GENERIC
LOCAL_MACHINE = 2  # CRED_PERSIST_LOCAL_MACHINE
NOT_FOUND = 1168  # ERROR_NOT_FOUND
NO_LOGON_SESSION = 1312  # ERROR_NO_SUCH_LOGON_SESSION

EPOCH = datetime(1601, 1, 1, tzinfo=UTC)  # a FILETIME counts from here, in 100 ns


class FILETIME(ctypes.Structure):
    _fields_ = [("low", c_uint32), ("high", c_uint32)]


class CREDENTIALW(ctypes.Structure):
    # fixed widths, so that the layout is Windows's wherever the tests run
    _fields_ = [
        ("Flags", c_uint32),
        ("Type", c_uint32),
        ("TargetName", c_wchar_p),
        ("Comment", c_wchar_p),
        ("LastWritten", FILETIME),
        ("CredentialBlobSize", c_uint32),
        ("CredentialBlob", c_void_p),
        ("Persist", c_uint32),
        ("AttributeCount", c_uint32),
        ("Attributes", c_void_p),
        ("TargetAlias", c_wchar_p),
        ("UserName", c_wchar_p),
    ]


class Credentials(Protocol):
    """The calls, each answering the system's error number, 0 where it did it."""

    def read(self, target: str) -> tuple[int, Any]:
        """With 0, a pointer to a CREDENTIALW, to be given to ``free``."""

    def write(self, credential: CREDENTIALW) -> int: ...

    def delete(self, target: str) -> int: ...

    def free(self, credential: Any) -> None: ...


def _error(code: int) -> StoreError:
    if code == NO_LOGON_SESSION:
        return StoreError("unavailable")
    return StoreError("failed", str(code))


class WindowsStore:
    def __init__(
        self, service: str = SERVICE, credentials: Credentials | None = None
    ) -> None:
        self.service = service
        self._bound = credentials

    def _credentials(self) -> Credentials:
        if self._bound is None:
            module = load(lambda: import_module("isd_studio.credentials._advapi32"))
            self._bound = cast(Credentials, module)
        return self._bound

    def _target(self, item: str) -> str:
        return f"{self.service}:{item}"

    @contextmanager
    def _read(self, target: str) -> Iterator[CREDENTIALW | None]:
        """The credential at ``target``, or None. Its value is overwritten with zeros
        before the system frees it."""
        credentials = self._credentials()
        code, found = credentials.read(target)
        if code == NOT_FOUND:
            yield None
            return
        if code != 0:
            raise _error(code)
        held: CREDENTIALW = found.contents
        try:
            yield held
        finally:
            if held.CredentialBlob:
                ctypes.memset(held.CredentialBlob, 0, held.CredentialBlobSize)
            credentials.free(found)

    def status(self) -> Status:
        try:
            with self._read(self._target("nothing")):  # reads no item of Studio's
                return Status("ready")
        except StoreError as error:
            return error.status

    def get(self, item: Item) -> SecretStr | None:
        with self._read(self._target(item)) as held:
            if held is None:
                return None
            size = held.CredentialBlobSize
            value = ctypes.string_at(held.CredentialBlob, size) if size else b""
            try:
                return SecretStr(value.decode("ascii"))
            except UnicodeDecodeError:  # its text quotes the value
                raise StoreError("failed", "not-text") from None

    def put(self, item: Item, value: SecretStr) -> None:
        data = value.get_secret_value().encode("ascii")  # never UTF-16: 2,560 bytes
        buffer = ctypes.create_string_buffer(data, len(data))
        credential = CREDENTIALW(
            Type=GENERIC,
            TargetName=self._target(item),
            CredentialBlobSize=len(data),
            CredentialBlob=ctypes.cast(buffer, c_void_p),
            Persist=LOCAL_MACHINE,
            UserName=item,
        )
        try:
            code = self._credentials().write(credential)
        finally:
            ctypes.memset(buffer, 0, len(data))
        if code != 0:
            raise _error(code)

    def delete(self, item: Item) -> None:
        code = self._credentials().delete(self._target(item))
        if code not in (0, NOT_FOUND):
            raise _error(code)

    def present(self) -> frozenset[Item]:
        there: set[Item] = set()
        for item in ITEMS:
            with self._read(self._target(item)) as held:
                if held is not None:
                    there.add(item)
        return frozenset(there)

    def since(self, item: Item) -> datetime | None:
        with self._read(self._target(item)) as held:
            if held is None:
                return None
            written = held.LastWritten
            ticks = (written.high << 32) | written.low
            return EPOCH + timedelta(microseconds=ticks // 10) if ticks else None
