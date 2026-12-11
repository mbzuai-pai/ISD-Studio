"""ULIDs: the IDs of runs, commands, selections and marks (ADR 0003, section 1).

A ULID is 26 Crockford base32 characters: a 48-bit time in milliseconds and 80 random bits,
so that IDs sort by the time they were made. Within one process the IDs are strictly
increasing even inside one millisecond, so a batch made together keeps its order. A process
that forks starts again in the child: a child that went on from the parent's last ID would
make, within the same millisecond, the ID the parent makes next.
"""

import os
import secrets
import threading
import time
from typing import Final

__all__ = ["new_ulid"]

_ALPHABET: Final = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
_RANDOM_BITS: Final = 80
_lock = threading.Lock()
_last_time = -1
_last_random = 0


def _forget_in_child() -> None:
    """A forked child draws its own random part, and has its own lock: the parent's may
    have been held by another thread at the moment of the fork, and no one will release it."""
    global _lock, _last_time, _last_random
    _lock = threading.Lock()
    _last_time, _last_random = -1, 0


if hasattr(os, "register_at_fork"):
    os.register_at_fork(after_in_child=_forget_in_child)


def _encode(value: int, length: int) -> str:
    return "".join(_ALPHABET[(value >> (5 * i)) & 31] for i in reversed(range(length)))


def new_ulid(milliseconds: int | None = None) -> str:
    """A new ULID.

    With no argument it is made for now and is greater than every one this process made
    before. With a time (milliseconds since the epoch) it is made for that time, at random.
    """
    global _last_time, _last_random
    if milliseconds is not None:
        if not 0 <= milliseconds < 1 << 48:
            raise ValueError("A ULID's time is a 48-bit number of milliseconds")
        return _encode(milliseconds, 10) + _encode(secrets.randbits(_RANDOM_BITS), 16)
    moment = int(time.time() * 1000)
    with _lock:
        if moment > _last_time:
            _last_time, _last_random = moment, secrets.randbits(_RANDOM_BITS)
        else:  # the same millisecond, or a clock that went back: count on from the last
            _last_random += 1
            if _last_random >> _RANDOM_BITS:  # the random part is used up
                _last_time += 1
                _last_random = secrets.randbits(_RANDOM_BITS) >> 1
        return _encode(_last_time, 10) + _encode(_last_random, 16)
