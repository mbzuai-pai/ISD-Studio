"""The Secret Service of the session bus that the job started, with gnome-keyring."""

from collections.abc import Iterator

import pytest

from isd_studio.credentials.secret_service import SecretServiceStore

from .stores import ITEM, round_trip

pytestmark = pytest.mark.os_keychain


@pytest.fixture
def store(service: str) -> Iterator[SecretServiceStore]:
    held = SecretServiceStore(service.replace(" ", "-").lower(), label=service)
    yield held
    held.delete(ITEM)


def test_round_trip(store: SecretServiceStore) -> None:
    round_trip(store)
