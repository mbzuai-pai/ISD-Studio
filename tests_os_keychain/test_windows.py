"""The runner account's Credential Manager. There is no temporary one, so the items'
names, which are the run's own, are what keeps them apart."""

from collections.abc import Iterator

import pytest
from pydantic import SecretStr

from isd_studio.credentials.store import StoreError
from isd_studio.credentials.windows import WindowsStore

from .stores import ITEM, round_trip, value

pytestmark = pytest.mark.os_keychain

LIMIT = 5 * 512  # CRED_MAX_CREDENTIAL_BLOB_SIZE


@pytest.fixture
def store(service: str) -> Iterator[WindowsStore]:
    held = WindowsStore(service)
    yield held
    held.delete(ITEM)


def test_round_trip(store: WindowsStore) -> None:
    round_trip(store)


def test_the_systems_size_limit(store: WindowsStore) -> None:
    store.put(ITEM, SecretStr("k" * LIMIT))
    assert value(store) == "k" * LIMIT
    with pytest.raises(StoreError) as refused:
        store.put(ITEM, SecretStr("k" * (LIMIT + 1)))
    assert refused.value.status.state == "failed"
