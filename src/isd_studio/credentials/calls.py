"""Every call to the store: one at a time, in a thread of its own, with a time limit
(ADR 0006, section 2). Each value that passes is registered with the service's log filter.
"""

import threading
from collections.abc import Callable, Mapping
from concurrent.futures import Future
from dataclasses import dataclass
from datetime import datetime
from typing import TypeVar

from pydantic import SecretStr

from isd_studio import safeguards
from isd_studio.credentials.store import CredentialStore, Item, Status, StoreError

LIMIT = 60.0
"""Seconds a caller waits, long enough to unlock a keychain at its dialog."""

Result = TypeVar("Result")


@dataclass(frozen=True)
class Look:
    """What may be told of the store: never a value."""

    status: Status
    # what is there and since when; None where the store did not say
    stored: Mapping[Item, datetime | None] | None


class Calls:
    """The one way to a store. A locked one may show the system's dialog and wait for the
    person, so a caller waits only so long, and a call stays the only one until the system
    returns, whatever became of its caller: there is never a second dialog. A change that
    a caller gave up on may still be made, and its StoreError says ``unanswered``."""

    def __init__(self, store: CredentialStore, limit: float = LIMIT) -> None:
        self.store = store
        self._limit = limit
        self._free = threading.Lock()

    def look(self) -> Look:
        try:
            return self._call(self._see)
        except StoreError as error:
            return Look(error.status, None)

    def save(self, item: Item, value: SecretStr) -> Look:
        safeguards.SECRETS.add(value.get_secret_value())
        return self._change(lambda: self.store.put(item, value))

    def remove(self, item: Item) -> Look:
        return self._change(lambda: self.store.delete(item))

    def value(self, item: Item) -> SecretStr | None:
        found = self._call(lambda: self.store.get(item))
        if found is not None:
            safeguards.SECRETS.add(found.get_secret_value())
        return found

    def _see(self) -> Look:
        status = self.store.status()
        if status.state != "ready":
            return Look(status, None)
        there = self.store.present()
        return Look(status, {item: self.store.since(item) for item in there})

    def _change(self, change: Callable[[], None]) -> Look:
        def work() -> Look:
            change()
            try:
                return self._see()
            except StoreError as error:  # the change was made all the same
                return Look(error.status, None)

        return self._call(work)

    def _call(self, work: Callable[[], Result]) -> Result:
        if not self._free.acquire(blocking=False):
            raise StoreError("locked")  # an earlier call is still in the system
        answer: Future[Result] = Future()

        def run() -> None:
            try:
                result = work()
            except StoreError as error:
                self._free.release()
                answer.set_exception(StoreError(error.status.state, error.status.code))
            except BaseException:  # noqa: BLE001 - its text may quote the value
                self._free.release()
                answer.set_exception(StoreError("failed", "unexpected"))
            else:
                self._free.release()
                answer.set_result(result)

        threading.Thread(target=run, name="credential-store", daemon=True).start()
        try:
            return answer.result(self._limit)
        except TimeoutError:  # what comes later is dropped, though the call goes on
            raise StoreError("locked", unanswered=True) from None


def session_credentials(calls: Calls, *, in_environment: bool) -> dict[str, SecretStr]:
    """What ``SessionSecrets.credentials`` carries for a session on the stored key: the
    key on the fallback route only (ADR 0006, section 3). With the helper, which reads the
    store itself, nothing."""
    key = calls.value("anthropic-api-key") if in_environment else None
    return {} if key is None else {"ANTHROPIC_API_KEY": key}
