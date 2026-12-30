"""What a session is listed by: a name that is only ever text to show.

The list lies in the project folder, where an agent or the person can write anything,
so a name is made fit to show where it is read as well as where it is written.

This is the one place where a name is cleaned of secrets and shortened.
"""

from collections.abc import Callable
from typing import Final

from isd_agent_bridge.redact import Redactor

__all__ = ["MAX_NAME", "SHOWS_NOTHING", "first_words", "shown"]

MAX_NAME: Final = 80
"""The most characters of a name."""

SHOWS_NOTHING: Final = frozenset(
    "\u200c\u200d\u034f\u115f\u1160\u17b4\u17b5\u180b\u180c\u180d\u180f\u3164\uffa0"
    + "".join(map(chr, (*range(0xFE00, 0xFE10), *range(0xE0100, 0xE01F0))))
)
"""Characters that show nothing and stay in a name: the two that say how letters join,
and the marks that Unicode says to ignore, the variation selectors of emoji among them.
Words can be spelled in them unseen."""

_TOKENS: Final = Redactor(shapes=True)


def shown(text: str, clean: Callable[[str], str] = str) -> str:
    """``text`` as one line of at most ``MAX_NAME`` characters, with nothing in it that
    is not seen or that reorders what is, and without what has the shape of a token or
    what ``clean`` removes. A longer one ends in an ellipsis.

    It is cleaned as it is written, then again with nothing unseen left between its
    parts, and shortened only after that: a search finds neither a value that is kept
    apart nor a part of one."""

    def without(part: str) -> str:
        return _TOKENS.text(clean(part))

    seen = "".join(
        c for c in without(text) if c.isprintable() or c.isspace() or c in SHOWS_NOTHING
    )
    # cleaned again without those too: they stay only where that finds nothing
    bare = "".join(c for c in seen if c not in SHOWS_NOTHING)
    if (cleaned := without(bare)) != bare:
        seen = cleaned
    kept = " ".join(seen.split())
    if len(kept) <= MAX_NAME:
        return kept
    return kept[: MAX_NAME - 1].rstrip() + "\u2026"


def first_words(text: str, clean: Callable[[str], str] = str) -> str:
    """The first line of ``text`` that shows anything, as a name; empty where none does."""
    # before it is taken apart: a value that is to be removed may hold a line break
    lines = clean(text).splitlines()
    return next((name for line in lines if (name := shown(line, clean))), "")
