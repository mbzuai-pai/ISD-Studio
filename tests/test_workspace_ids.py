"""ULIDs for runs and commands."""

import os
import re
import time

import pytest

from isd_studio.workspace import ids
from isd_studio.workspace.ids import new_ulid

PATTERN = re.compile(r"[0-7][0-9A-HJKMNP-TV-Z]{25}")


def test_a_ulid_is_26_crockford_characters_and_the_protocol_accepts_it() -> None:
    from isd_workspace_protocol import parse_ref

    value = new_ulid()
    assert PATTERN.fullmatch(value)
    assert (
        parse_ref(f"isd://6f1e2a40-3c5b-4d7e-8a19-0b2c4d6e8f10/run/{value}").kind
        == "run"
    )


def test_a_ulid_encodes_its_time_in_its_first_ten_characters() -> None:
    assert new_ulid(0)[:10] == "0000000000"
    assert new_ulid(1 << 47)[0] == "4" and new_ulid((1 << 48) - 1)[:10] == "7ZZZZZZZZZ"
    with pytest.raises(ValueError, match="48-bit"):
        new_ulid(1 << 48)
    with pytest.raises(ValueError, match="48-bit"):
        new_ulid(-1)


def test_ulids_made_together_are_distinct_and_increasing() -> None:
    made = [new_ulid() for _ in range(5000)]
    assert len(set(made)) == len(made) and made == sorted(made)


def test_a_clock_that_goes_back_does_not_break_the_order(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(ids, "_last_time", 0)
    monkeypatch.setattr(time, "time", lambda: 1_000.0)
    first = new_ulid()
    monkeypatch.setattr(
        time, "time", lambda: 900.0
    )  # earlier: counted on from the last
    second = new_ulid()
    assert second > first and second[:10] == first[:10]


def test_the_random_part_overflowing_moves_to_the_next_millisecond(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(ids, "_last_time", 5_000)
    monkeypatch.setattr(ids, "_last_random", (1 << 80) - 1)
    monkeypatch.setattr(time, "time", lambda: 5.0)  # 5,000 ms
    value = new_ulid()
    assert PATTERN.fullmatch(value)
    assert value[:10] == new_ulid(5_001)[:10]
    assert value > new_ulid(5_000)


def test_a_ulid_made_for_a_time_leaves_the_running_order_alone(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    before = new_ulid()
    new_ulid(0)
    assert new_ulid() > before


@pytest.mark.skipif(not hasattr(os, "fork"), reason="needs fork")
def test_a_forked_child_does_not_make_the_id_its_parent_makes_next(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Within one millisecond the next ID is the last one plus one; a child that inherited
    the last one would make the parent's next. 183 of 200 pairs matched before the fix."""
    monkeypatch.setattr(ids, "_last_time", -1)  # whatever other tests made before
    monkeypatch.setattr(time, "time", lambda: 1_700_000_000.123)
    new_ulid()  # the parent has made one in this millisecond
    reader, writer = os.pipe()
    pid = os.fork()
    if pid == 0:  # the child: no test machinery, nothing that can return into pytest
        try:
            os.close(reader)
            os.write(writer, new_ulid().encode())
        finally:
            os._exit(0)
    os.close(writer)
    child = os.read(reader, 26).decode()
    os.close(reader)
    os.waitpid(pid, 0)
    parent = new_ulid()
    assert len(child) == 26 and child != parent
    assert child[:10] == parent[:10]  # the same moment, the random part is its own
