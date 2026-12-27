"""Removes secrets from what Studio writes (ADR 0002, section 4; ADR 0006, section 9).

It sees one string at a time. A value split over two strings, or changed in any way other
than the escaping of JSON, passes: this is the last check, not the reason why a secret
stays where it belongs.
"""

import json
import logging
import re
from collections.abc import Iterable
from typing import Any

REMOVED = "<secret>"
# A value this short would also hit ordinary words, and no real token is this short.
MIN_SECRET = 6
# The shapes tokens usually have, removed whether or not the value is known: an error
# message may quote a key that Studio never held (one that was typed in a sign-in, a
# token in a header). Each pattern keeps what is not secret.
TOKEN_SHAPES: tuple[tuple[re.Pattern[str], str], ...] = (
    # a session token of Studio's: its id is no secret and stays (ADR 0006, section 7)
    (
        re.compile(r"(?<![A-Za-z0-9])(ist1\.[0-9a-f]{16}\.)[0-9a-f]{64}"),
        r"\1" + REMOVED,
    ),
    # an OpenAI-style key: sk-..., sk-proj-...
    (re.compile(r"(?<![A-Za-z0-9])sk-[A-Za-z0-9_\-]{16,}"), REMOVED),
    # a bearer credential in a header or a message
    (re.compile(r"(?i)\b(bearer)\s+[A-Za-z0-9._~+/\-]{8,}=*"), r"\1 " + REMOVED),
    # a JSON web token: three base64url parts, the first two starting with an object's `{"`
    (
        re.compile(
            r"(?<![A-Za-z0-9_\-])eyJ[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{4,}"
        ),
        REMOVED,
    ),
)


class Redactor:
    """Removes known secret values from text and from JSON-like values.

    ``shapes`` also removes what looks like a token; ``drop_keys`` are keys that are
    left out of every object.
    """

    def __init__(
        self,
        secrets: Iterable[str] = (),
        *,
        shapes: bool = False,
        drop_keys: frozenset[str] = frozenset(),
    ) -> None:
        self._shapes = TOKEN_SHAPES if shapes else ()
        self._drop_keys = drop_keys
        self._secrets: tuple[str, ...] = ()
        self.add(*secrets)

    def add(self, *secrets: str) -> None:
        known = set(self._secrets)
        for secret in secrets:
            if len(secret) < MIN_SECRET:
                continue
            forms = [secret]
            # as one of several lines reads in a difference, where each of them begins
            # with a mark
            if "\n" in (lines := secret.rstrip("\n")):
                forms += [lines.replace("\n", "\n" + mark) for mark in "+- "]
            for form in forms:
                known.add(form)
                known.add(json.dumps(form)[1:-1])  # as it reads inside JSON text
        # longest first, so that a secret that contains another is removed whole; the
        # tuple is replaced, not changed, so that another thread may be reading it
        self._secrets = tuple(sorted(known, key=len, reverse=True))

    def before_a_gap(self, text: str) -> str:
        """``text``, after which some was left out, without a part of a secret at its
        end: no search finds a part of one. A whole one stays, for ``text`` to remove."""
        return text[: _ahead_of_a_part(text, self._secrets)]

    def after_a_gap(self, text: str) -> str:
        """``text``, before which some was left out, without a part of a secret at its
        start."""
        turned = tuple(secret[::-1] for secret in self._secrets)
        return text[len(text) - _ahead_of_a_part(text[::-1], turned) :]

    def __call__(self, value: Any) -> Any:
        return self._cleaned(value)[0]

    def _cleaned(self, value: Any) -> tuple[Any, bool]:
        """``value`` without what is hidden, and whether two names in it came to be
        one by that."""
        if isinstance(value, str):
            return self.text(value), False
        if isinstance(value, list | tuple):
            items = [self._cleaned(item) for item in value]
            return [item for item, _ in items], any(met for _, met in items)
        if not isinstance(value, dict):
            return value, False
        cleaned: dict[Any, Any] = {}
        met = False
        for key, item in value.items():
            if key in self._drop_keys:
                continue
            name = self.text(key) if isinstance(key, str) else key
            if name in cleaned:
                met, name = True, self._second(name, cleaned)
            cleaned[name], below = self._cleaned(item)
            met = met or below
        if met and cleaned.get("agent_signs") is not None:
            # it names its texts by the names from before this, so a count may now lead
            # to another text than it was taken of: what is not known is not said
            cleaned["agent_signs"] = None
        return cleaned, met

    def _second(self, name: Any, taken: dict[Any, Any]) -> Any:
        """Where the second of two names that came to be one is kept. Here under the
        same: the later value stands in the earlier one's place."""
        return name

    def text(self, value: str) -> str:
        for secret in self._secrets:
            if secret in value:
                value = value.replace(secret, REMOVED)
        for shape, replacement in self._shapes:
            value = shape.sub(replacement, value)
        return value


def written_signs(value: Any) -> list[dict[str, Any]]:
    """Where ``value`` holds ``REMOVED``, and how often: the keys and indexes that lead
    there, and the number. The sign in a name counts for what stands under that name.

    Taken of what an agent wrote **before** anything is removed from it, this tells the
    signs that are the agent's own from those that Studio puts there, however much is
    removed or renamed afterwards."""
    found: list[dict[str, Any]] = []

    def look(value: Any, at: list[str | int], in_name: int) -> None:
        count = in_name + (value.count(REMOVED) if isinstance(value, str) else 0)
        if count:
            found.append({"at": at, "count": count})
        if isinstance(value, dict):
            for key, item in value.items():
                look(item, [*at, key], str(key).count(REMOVED))
        elif isinstance(value, list | tuple):
            for index, item in enumerate(value):
                look(item, [*at, index], 0)

    look(value, [], 0)
    return found


def _ahead_of_a_part(text: str, secrets: tuple[str, ...]) -> int:
    """How much of ``text`` stays so that it does not end with the start of a secret."""
    part = max(
        (n for s in secrets for n in range(1, len(s)) if text.endswith(s[:n])),
        default=0,
    )
    stays, before = len(text) - part, -1
    while stays != before:  # a whole one across that place would leave its start
        before = stays
        for secret in secrets:
            at = text.find(secret, max(0, stays - len(secret) + 1))
            if 0 <= at < stays:
                stays = at
    return stays


class RedactingFilter(logging.Filter):
    """Put on a handler: nothing it writes holds what ``redactor`` removes.

    It belongs on a handler, since a filter on a logger does not see the records of its
    children. A record that holds no secret is passed on as it is.
    """

    def __init__(self, redactor: Redactor) -> None:
        super().__init__()
        self.redactor = redactor

    def filter(self, record: logging.LogRecord) -> bool:
        try:
            self._clean(record)
        except Exception:  # noqa: BLE001 - logging would print a bad record's arguments
            record.msg, record.args = "A log record could not be written.", ()
            record.exc_info = record.exc_text = record.stack_info = None
        return True

    def _clean(self, record: logging.LogRecord) -> None:
        text = self.redactor.text
        written = record.getMessage()
        if text(written) != written:
            if isinstance(record.args, tuple):
                # a formatter may read the arguments, as uvicorn's access log does
                record.args = tuple(
                    text(a) if isinstance(a, str) else a for a in record.args
                )
            after = record.getMessage()
            if text(after) != after:  # it was not in one argument
                record.msg, record.args = text(written), ()
        if record.exc_info:
            trace = logging.Formatter().formatException(record.exc_info)
            if text(trace) != trace:
                record.exc_text, record.exc_info = text(trace), None
        if record.exc_text:
            record.exc_text = text(record.exc_text)
        if record.stack_info:
            record.stack_info = text(record.stack_info)
