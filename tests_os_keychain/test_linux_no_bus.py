"""Without a session bus there is no store."""

import pytest
from pydantic import SecretStr

from isd_studio.credentials.secret_service import SecretServiceStore
from isd_studio.credentials.store import Status, StoreError

from .stores import ITEM

pytestmark = pytest.mark.os_keychain


def test_there_is_no_store(service: str) -> None:
    store = SecretServiceStore(service.replace(" ", "-").lower())
    assert store.status() == Status("unavailable")
    with pytest.raises(StoreError) as refused:
        store.put(ITEM, SecretStr("made-up"))
    assert refused.value.status == Status("unavailable")
