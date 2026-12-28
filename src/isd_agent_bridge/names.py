"""What a session is listed by: a name that is only ever text to show.

The list lies in the project folder, where an agent or the person can write anything,
so a name is made fit to show where it is read as well as where it is written.
"""

from typing import Final

__all__ = ["MAX_NAME", "first_words", "shown"]

MAX_NAME: Final = 80
"""The most characters of a name."""

_JOINERS: Final = frozenset("\u200c\u200d")
"""The two format characters that only say how letters join; some scripts need them."""


def shown(text: str) -> str:
    """``text`` as one line of at most ``MAX_NAME`` characters, with nothing in it that
    is not seen or that reorders what is. A longer one ends in an ellipsis."""
    line = " ".join(text[: 8 * MAX_NAME].split())
    kept = "".join(c for c in line if c.isprintable() or c in _JOINERS).strip()
    if len(kept) <= MAX_NAME:
        return kept
    return kept[: MAX_NAME - 1].rstrip() + "\u2026"


def first_words(text: str) -> str:
    """The first line of ``text`` that shows anything, as a name; empty where none does."""
    return next((name for line in text.splitlines() if (name := shown(line))), "")
