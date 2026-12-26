"""What every system's store has to do, with made-up values."""

from datetime import UTC, datetime, timedelta

from pydantic import SecretStr

from isd_studio.credentials.store import CHARACTERS, CredentialStore, Item, Status

ITEM: Item = "anthropic-api-key"


def value(store: CredentialStore) -> str | None:
    found = store.get(ITEM)
    return None if found is None else found.get_secret_value()


def round_trip(store: CredentialStore) -> None:
    assert store.status() == Status("ready")
    assert store.present() == frozenset()
    assert value(store) is None
    assert store.since(ITEM) is None
    before = datetime.now(UTC) - timedelta(minutes=5)
    for made_up in ("made-up-first", "made-up-second"):  # the second replaces
        store.put(ITEM, SecretStr(made_up))
        assert value(store) == made_up
    assert store.present() == {ITEM}
    since = store.since(ITEM)
    assert since is not None
    assert before < since < datetime.now(UTC) + timedelta(minutes=5)
    store.delete(ITEM)
    store.delete(ITEM)  # what is not there is no error
    assert store.present() == frozenset()
    assert value(store) is None
    longest = "k" * CHARACTERS
    store.put(ITEM, SecretStr(longest))
    assert value(store) == longest
    store.delete(ITEM)
