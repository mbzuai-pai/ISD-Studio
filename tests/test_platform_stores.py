"""The three systems' stores, each with a stand-in for its system: what is asked, what an
answer means and what is overwritten (ADR 0006, section 2). The calls into the systems are
not made here; tests_os_keychain/ makes them, in the store's own jobs only."""

import ctypes
import sys
from collections.abc import Callable
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any

import pytest
from conftest import _STORE_SAVED, BINDINGS
from pydantic import SecretStr

from isd_studio.credentials import store
from isd_studio.credentials.macos import ATTRIBUTES, Constant, MacStore
from isd_studio.credentials.secret_service import SecretServiceStore
from isd_studio.credentials.store import CredentialStore, Status, StoreError
from isd_studio.credentials.windows import CREDENTIALW, FILETIME, WindowsStore

ITEM: store.Item = "anthropic-api-key"
KEY = "sk-ant-made-up-0123456789"
UNIX_EPOCH_TICKS = 116444736000000000  # 1970-01-01 as a FILETIME


def value(held: CredentialStore) -> str | None:
    found = held.get(ITEM)
    return None if found is None else found.get_secret_value()


def calls(held: CredentialStore) -> list[Callable[[], object]]:
    return [
        lambda: held.get(ITEM),
        lambda: held.put(ITEM, SecretStr(KEY)),
        lambda: held.delete(ITEM),
        held.present,
        lambda: held.since(ITEM),
    ]


# -- macOS


class Keychain:
    """Stands in for the Security framework."""

    def __init__(self) -> None:
        self.items: dict[tuple[str, str], bytes] = {}
        self.asked: list[tuple[str, dict[str, Any]]] = []
        self.answer = 0  # a status that every call gets instead
        self.added_meanwhile = False
        self.date: float | None = 0.0

    def _matching(self, query: Any) -> list[tuple[str, str]]:
        account = query.get("kSecAttrAccount")
        return [
            key
            for key in self.items
            if key[0] == query["kSecAttrService"] and account in (None, key[1])
        ]

    def _call(self, name: str, query: Any) -> int:
        self.asked.append((name, dict(query)))
        return self.answer or (0 if self._matching(query) else -25300)

    def find_date(self, query: Any) -> tuple[int, float | None]:
        status = self._call("find_date", query)
        return status, self.date if status == 0 else None

    def find_value(self, query: Any) -> tuple[int, bytes | None]:
        status = self._call("find_value", query)
        return status, self.items[self._matching(query)[0]] if status == 0 else None

    def add(self, attributes: Any) -> int:
        self.asked.append(("add", dict(attributes)))
        key = attributes["kSecAttrService"], attributes["kSecAttrAccount"]
        if self.added_meanwhile:
            self.added_meanwhile, self.items[key] = False, b"another's"
            return -25299
        self.items[key] = attributes["kSecValueData"]
        return self.answer

    def update(self, query: Any, attributes: Any) -> int:
        status = self._call("update", {**query, **attributes})
        if status == 0:
            self.items[self._matching(query)[0]] = attributes["kSecValueData"]
        return status

    def delete(self, query: Any) -> int:
        status = self._call("delete", query)
        if status == 0:
            del self.items[self._matching(query)[0]]
        return status


def test_macos_keeps_replaces_and_removes_an_item() -> None:
    keychain = Keychain()
    held = MacStore(keychain=keychain)
    assert held.status() == Status("ready")
    assert held.present() == frozenset()
    assert value(held) is None
    assert held.since(ITEM) is None
    held.delete(ITEM)
    held.put(ITEM, SecretStr(KEY))
    assert keychain.items == {("ISD Studio", ITEM): KEY.encode("ascii")}
    assert value(held) == KEY
    assert held.present() == {ITEM}
    assert held.since(ITEM) == datetime(2001, 1, 1, tzinfo=UTC)
    keychain.asked.clear()
    held.put(ITEM, SecretStr(KEY + "-next"))  # in place: nothing is deleted or added
    assert [name for name, _ in keychain.asked] == ["update"]
    assert value(held) == KEY + "-next"
    held.delete(ITEM)
    assert keychain.items == {}


def test_macos_looks_without_asking_the_person_and_without_the_value() -> None:
    keychain = Keychain()
    held = MacStore("a name", keychain)
    held.put(ITEM, SecretStr(KEY))
    keychain.asked.clear()
    held.status()
    held.present()
    held.since(ITEM)
    assert keychain.asked
    for name, query in keychain.asked:
        assert name == "find_date"
        assert query.items() >= ATTRIBUTES.items()
        assert query["kSecUseAuthenticationUI"] == Constant(
            "kSecUseAuthenticationUIFail"
        )
        assert "kSecReturnData" not in query
    keychain.asked.clear()
    value(held)  # a read may show the system's dialog
    ((_, query),) = keychain.asked
    assert query == {
        "kSecClass": Constant("kSecClassGenericPassword"),
        "kSecAttrService": "a name",
        "kSecAttrAccount": ITEM,
        "kSecReturnData": True,
        "kSecMatchLimit": Constant("kSecMatchLimitOne"),
    }


def test_macos_replaces_an_item_that_appeared_in_between() -> None:
    keychain = Keychain()
    keychain.added_meanwhile = True
    MacStore(keychain=keychain).put(ITEM, SecretStr(KEY))
    assert [name for name, _ in keychain.asked] == ["update", "add", "update"]
    assert list(keychain.items.values()) == [KEY.encode("ascii")]


@pytest.mark.parametrize(
    ("number", "state", "code"),
    [
        (-128, "not-allowed", None),
        (-25293, "not-allowed", None),
        (-25308, "locked", None),
        (-25315, "locked", None),
        (-25291, "unavailable", None),
        (-25294, "unavailable", None),
        (-25307, "unavailable", None),
        (-50, "failed", "-50"),
        (-34018, "failed", "-34018"),
    ],
)
def test_macos_numbers_become_states(number: int, state: Any, code: str | None) -> None:
    keychain = Keychain()
    keychain.answer = number
    held = MacStore(keychain=keychain)
    assert held.status() == Status(state, code)
    for call in calls(held):
        with pytest.raises(StoreError) as refused:
            call()
        assert refused.value.status == Status(state, code)


def test_macos_dates_are_counted_from_2001() -> None:
    keychain = Keychain()
    held = MacStore(keychain=keychain)
    held.put(ITEM, SecretStr(KEY))
    keychain.date = 86400.0
    assert held.since(ITEM) == datetime(2001, 1, 2, tzinfo=UTC)
    keychain.date = None  # an item whose date the system does not give is still there
    assert held.since(ITEM) is None
    assert held.present() == {ITEM}


# -- Windows


class Advapi:
    """Stands in for advapi32. It keeps what each value's memory held when it was
    freed."""

    def __init__(self) -> None:
        self.items: dict[str, tuple[bytes, int]] = {}
        self.written: list[CREDENTIALW] = []
        self.freed: list[tuple[str, bytes]] = []
        self.answer = 0
        self._buffers: list[Any] = []

    def read(self, target: str) -> tuple[int, Any]:
        if self.answer:
            return self.answer, None
        if target not in self.items:
            return 1168, None
        blob, ticks = self.items[target]
        buffer = ctypes.create_string_buffer(blob, len(blob))
        self._buffers.append(buffer)
        credential = CREDENTIALW(
            Type=1,
            TargetName=target,
            CredentialBlobSize=len(blob),
            CredentialBlob=ctypes.cast(buffer, ctypes.c_void_p),
            LastWritten=FILETIME(ticks & 0xFFFFFFFF, ticks >> 32),
        )
        return 0, ctypes.pointer(credential)

    def write(self, credential: CREDENTIALW) -> int:
        if self.answer:
            return self.answer
        blob = ctypes.string_at(
            credential.CredentialBlob, credential.CredentialBlobSize
        )
        self.items[credential.TargetName] = blob, UNIX_EPOCH_TICKS
        self.written.append(credential)
        return 0

    def delete(self, target: str) -> int:
        if self.answer:
            return self.answer
        return 0 if self.items.pop(target, None) else 1168

    def free(self, found: Any) -> None:
        held = found.contents
        left = ctypes.string_at(held.CredentialBlob, held.CredentialBlobSize)
        self.freed.append((held.TargetName, left))


def test_windows_structure_is_laid_out_as_the_system_reads_it() -> None:
    assert ctypes.sizeof(ctypes.c_void_p) == 8  # what Studio's Windows build is
    assert ctypes.sizeof(CREDENTIALW) == 80
    offsets = [getattr(CREDENTIALW, name).offset for name, *_ in CREDENTIALW._fields_]
    assert offsets == [0, 4, 8, 16, 24, 32, 40, 48, 52, 56, 64, 72]


def test_windows_keeps_replaces_and_removes_an_item() -> None:
    advapi = Advapi()
    held = WindowsStore(credentials=advapi)
    assert held.status() == Status("ready")
    assert held.present() == frozenset()
    assert value(held) is None
    assert held.since(ITEM) is None
    held.delete(ITEM)
    held.put(ITEM, SecretStr(KEY))
    target = f"ISD Studio:{ITEM}"
    assert list(advapi.items) == [target]
    assert advapi.items[target][0] == KEY.encode("ascii")  # not UTF-16
    written = advapi.written[-1]
    assert (written.Type, written.Persist) == (1, 2)  # generic, on this computer
    assert written.UserName == ITEM
    assert value(held) == KEY
    assert held.present() == {ITEM}
    assert held.since(ITEM) == datetime(1970, 1, 1, tzinfo=UTC)
    held.put(ITEM, SecretStr(KEY + "-next"))
    assert value(held) == KEY + "-next"
    held.delete(ITEM)
    assert advapi.items == {}


def test_windows_overwrites_each_value_it_read_before_freeing_it() -> None:
    advapi = Advapi()
    held = WindowsStore(credentials=advapi)
    held.put(ITEM, SecretStr(KEY))
    for call in (
        lambda: held.get(ITEM),
        held.present,
        lambda: held.since(ITEM),
    ):
        advapi.freed.clear()
        call()
        assert advapi.freed == [(f"ISD Studio:{ITEM}", bytes(len(KEY)))]


def test_windows_overwrites_its_own_copy_after_saving() -> None:
    advapi = Advapi()
    WindowsStore(credentials=advapi).put(ITEM, SecretStr(KEY))
    written = advapi.written[-1]  # which keeps the buffer alive
    left = ctypes.string_at(written.CredentialBlob, written.CredentialBlobSize)
    assert left == bytes(len(KEY))


def test_windows_status_reads_no_item_of_studios() -> None:
    advapi = Advapi()
    held = WindowsStore(credentials=advapi)
    held.put(ITEM, SecretStr(KEY))
    assert held.status() == Status("ready")
    assert advapi.freed == []


@pytest.mark.parametrize(
    ("number", "state", "code"),
    [(1312, "unavailable", None), (5, "failed", "5"), (87, "failed", "87")],
)
def test_windows_numbers_become_states(
    number: int, state: Any, code: str | None
) -> None:
    advapi = Advapi()
    advapi.answer = number
    held = WindowsStore(credentials=advapi)
    assert held.status() == Status(state, code)
    for call in calls(held):
        with pytest.raises(StoreError) as refused:
            call()
        assert refused.value.status == Status(state, code)


def test_windows_tells_a_value_that_is_not_text_without_it() -> None:
    advapi = Advapi()
    advapi.items[f"ISD Studio:{ITEM}"] = b"\xff\xfeanother program's", 0
    held = WindowsStore(credentials=advapi)
    with pytest.raises(StoreError) as refused:
        held.get(ITEM)
    assert refused.value.status == Status("failed", "not-text")
    assert "another" not in str(refused.value)
    assert set(advapi.freed[-1][1]) == {0}
    assert held.since(ITEM) is None  # no date, but there


# -- Linux


class SecretStorageException(Exception):
    pass


class SecretServiceNotAvailableException(SecretStorageException):
    pass


class LockedException(SecretStorageException):
    pass


class ItemNotFoundException(SecretStorageException):
    pass


class PromptDismissedException(ItemNotFoundException):  # as the package has it
    pass


class BusError(Exception):
    def __init__(self, name: str, text: str) -> None:
        super().__init__(text)
        self.name = name


class Item:
    def __init__(self, keyring: "Keyring", attributes: Any, secret: bytes) -> None:
        self.keyring, self.attributes, self.secret = keyring, attributes, secret
        self.modified = 86400

    def is_locked(self) -> bool:
        return self.keyring.locked

    def unlock(self) -> bool:
        return self.keyring.collection.unlock()

    def get_secret(self) -> bytes:
        assert not self.keyring.locked
        return self.secret

    def get_modified(self) -> int:
        return self.modified

    def delete(self) -> None:
        assert not self.keyring.locked
        self.keyring.items.remove(self)


class Default:
    def __init__(self, keyring: "Keyring") -> None:
        self.keyring = keyring

    def is_locked(self) -> bool:
        return self.keyring.locked

    def unlock(self) -> bool:  # True where the person dismissed the prompt
        self.keyring.prompts += 1
        self.keyring.locked = self.keyring.dismisses
        return self.keyring.dismisses

    def search_items(self, attributes: Any) -> list[Item]:
        return [i for i in self.keyring.items if i.attributes == attributes]

    def create_item(
        self, label: str, attributes: Any, secret: bytes, replace: bool = False
    ) -> None:
        assert not self.keyring.locked
        if replace:
            self.keyring.items = [
                i for i in self.keyring.items if i.attributes != attributes
            ]
        self.keyring.label = label
        self.keyring.items.append(Item(self.keyring, attributes, secret))


class Keyring:
    """Stands in for the secretstorage package."""

    exceptions = SimpleNamespace(
        SecretStorageException=SecretStorageException,
        SecretServiceNotAvailableException=SecretServiceNotAvailableException,
        LockedException=LockedException,
        ItemNotFoundException=ItemNotFoundException,
        PromptDismissedException=PromptDismissedException,
    )

    def __init__(self) -> None:
        self.collection = Default(self)
        self.exists = self.available = True
        self.locked = self.dismisses = False
        self.items: list[Item] = []
        self.label = ""
        self.prompts = self.created = self.open = 0
        self.raises: BaseException | None = None

    def dbus_init(self) -> Any:
        if self.raises is not None:
            raise self.raises
        self.open += 1

        def close() -> None:
            self.open -= 1

        return SimpleNamespace(close=close)

    def check_service_availability(self, connection: Any) -> bool:
        return self.available

    def Collection(self, connection: Any) -> Default:  # the package's name for it
        if not self.exists:
            raise ItemNotFoundException("no default collection")
        return self.collection

    def get_default_collection(self, connection: Any) -> Default:
        if not self.exists:
            self.exists = True
            self.created += 1
        return self.collection


def test_linux_keeps_replaces_and_removes_an_item() -> None:
    keyring = Keyring()
    held = SecretServiceStore(library=keyring)
    assert held.status() == Status("ready")
    assert held.present() == frozenset()
    assert value(held) is None
    assert held.since(ITEM) is None
    held.delete(ITEM)
    held.put(ITEM, SecretStr(KEY))
    (item,) = keyring.items
    assert item.attributes == {"application": "isd-studio", "item": ITEM}
    assert (item.secret, keyring.label) == (KEY.encode("ascii"), "ISD Studio")
    assert value(held) == KEY
    assert held.present() == {ITEM}
    assert held.since(ITEM) == datetime(1970, 1, 2, tzinfo=UTC)
    held.put(ITEM, SecretStr(KEY + "-next"))
    assert len(keyring.items) == 1
    assert value(held) == KEY + "-next"
    held.delete(ITEM)
    assert keyring.items == []
    assert keyring.open == 0  # each call closed its connection


def test_linux_looking_unlocks_and_creates_nothing() -> None:
    keyring = Keyring()
    held = SecretServiceStore(library=keyring)
    held.put(ITEM, SecretStr(KEY))
    keyring.locked = True
    assert held.status() == Status("ready")
    assert held.present() == {ITEM}
    assert held.since(ITEM) is not None
    assert keyring.prompts == 0
    keyring.items, keyring.exists = [], False
    assert held.status() == Status("ready")
    assert held.present() == frozenset()
    assert value(held) is None
    held.delete(ITEM)
    assert (keyring.created, keyring.prompts) == (0, 0)
    held.put(ITEM, SecretStr(KEY))  # saving is what may create it
    assert keyring.created == 1


def test_linux_reading_saving_and_removing_ask_to_unlock() -> None:
    keyring = Keyring()
    held = SecretServiceStore(library=keyring)
    held.put(ITEM, SecretStr(KEY))
    asks: list[Callable[[], object]] = [
        lambda: held.get(ITEM),
        lambda: held.put(ITEM, SecretStr(KEY)),
        lambda: held.delete(ITEM),
    ]
    for call in asks:
        keyring.locked, keyring.dismisses, before = True, True, list(keyring.items)
        with pytest.raises(StoreError) as refused:
            call()
        assert refused.value.status == Status("not-allowed")
        assert keyring.items == before
        keyring.dismisses, prompts = False, keyring.prompts
        call()
        assert keyring.prompts == prompts + 1
    assert keyring.open == 0


def test_linux_without_a_secret_service_is_unavailable() -> None:
    keyring = Keyring()
    keyring.available = False
    assert SecretServiceStore(library=keyring).status() == Status("unavailable")
    assert keyring.open == 0


@pytest.mark.parametrize(
    ("raised", "state", "code"),
    [
        (PromptDismissedException("TEXT"), "not-allowed", None),
        (LockedException("TEXT"), "locked", None),
        (SecretServiceNotAvailableException("TEXT"), "unavailable", None),
        (SecretStorageException("TEXT"), "failed", "secret-service"),
        (ConnectionResetError("TEXT"), "unavailable", None),
        (FileNotFoundError("TEXT"), "unavailable", None),
        (
            BusError("org.freedesktop.DBus.Error.AccessDenied", "TEXT"),
            "not-allowed",
            None,
        ),
        (BusError("org.freedesktop.Secret.Error.IsLocked", "TEXT"), "locked", None),
        (BusError("org.freedesktop.DBus.Error.Failed", "TEXT"), "failed", "failed"),
        (BusError("org.freedesktop.Secret.Error.TEXT", "TEXT"), "failed", "dbus"),
        (BusError("TEXT", "TEXT"), "failed", "unexpected"),
        (RuntimeError("TEXT"), "failed", "unexpected"),
    ],
)
def test_linux_errors_become_states_without_their_text(
    raised: Exception, state: Any, code: str | None
) -> None:
    keyring = Keyring()
    keyring.raises = raised
    held = SecretServiceStore(library=keyring)
    assert held.status() == Status(state, code)
    for call in calls(held):
        with pytest.raises(StoreError) as refused:
            call()
        assert refused.value.status == Status(state, code)
        assert "TEXT" not in str(refused.value)
        assert refused.value.__suppress_context__


def test_linux_closes_its_connection_after_an_error() -> None:
    keyring = Keyring()
    held = SecretServiceStore(library=keyring)
    held.put(ITEM, SecretStr(KEY))
    keyring.items[0].secret = b"\xff"
    with pytest.raises(StoreError) as refused:
        held.get(ITEM)
    assert refused.value.status == Status("failed", "not-text")
    keyring.items[0].modified = 0
    assert held.since(ITEM) is None
    assert keyring.open == 0


# -- which store, and the tests' own guard

STORES = {"darwin": MacStore, "win32": WindowsStore, "linux": SecretServiceStore}


@pytest.mark.parametrize("system", ["darwin", "win32", "linux", "freebsd14"])
def test_each_system_gets_its_store_without_reaching_it(
    system: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    opener = _STORE_SAVED[-1][1]  # the function the tests replaced
    monkeypatch.setattr(sys, "platform", system)
    assert type(opener()) is STORES.get(system, store.NoStore)
    assert all(sys.modules.get(name) is None for name in BINDINGS)


def test_a_binding_that_does_not_load_is_told_as_a_state(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    for name in BINDINGS:  # blocked for the whole run, and here once more
        monkeypatch.setitem(sys.modules, name, None)
    for held in (MacStore(), WindowsStore(), SecretServiceStore()):
        assert held.status() == Status("failed", "not-loaded")
        for call in calls(held):
            with pytest.raises(StoreError) as refused:
                call()
            assert refused.value.status == Status("failed", "not-loaded")
