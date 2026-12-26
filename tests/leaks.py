"""Planted secrets and the search for them (ADR 0006, section 9).

A test makes a ``Canary``, gives its value to the code under test where a real secret
would go, and then hands everything that code wrote to ``assert_absent``. The search
finds the value as it is, inside JSON text, percent-encoded, in base64 (both alphabets,
at any position in a longer encoding), in hex and as its SHA-256. **It does not find a
value that was split across two writes, or changed in any other way**, so a test hands it
whole files and whole outputs.
"""

import base64
import hashlib
import json
import logging
import secrets
import traceback
from collections.abc import Callable, Iterable, Iterator, Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal
from urllib.parse import quote


@dataclass(frozen=True)
class Canary:
    """A random value shaped like what it stands for; never the shape of a vendor's key.

    ``repr`` does not show it, so that a failing test does not print what it looked for.
    """

    kind: Literal["secret", "token", "key"]
    value: str = field(repr=False, default="")

    def __post_init__(self) -> None:
        if not self.value:
            made = {
                "secret": secrets.token_hex(32),  # the service and desktop secrets
                "token": f"ist1.{secrets.token_hex(6)}.{secrets.token_urlsafe(24)}",
                "key": f"CANARY-{secrets.token_hex(12)}",
            }[self.kind]
            object.__setattr__(self, "value", made)


def _within_base64(data: bytes, encode: Callable[[bytes], bytes]) -> Iterator[bytes]:
    """The characters of an encoding that hold bits of ``data`` alone, for each of the
    three positions that ``data`` can have in a longer text."""
    for lead in range(3):
        encoded = encode(b"\0" * lead + data)
        yield encoded[(lead * 8 + 5) // 6 : (lead + len(data)) * 8 // 6]


def forms(value: str) -> dict[str, set[bytes]]:
    """Each way in which ``value`` is searched for."""
    raw = value.encode()
    digest = hashlib.sha256(raw).hexdigest()
    return {
        "as it is": {raw},
        "JSON": {json.dumps(value)[1:-1].encode()},
        "URL": {quote(value, safe="").encode()},
        "base64": set(_within_base64(raw, base64.b64encode))
        | set(_within_base64(raw, base64.urlsafe_b64encode)),
        "hex": {raw.hex().encode(), raw.hex().upper().encode()},
        "SHA-256": {digest.encode(), digest.upper().encode()},
    }


def _read(surface: object) -> Iterator[tuple[str, bytes]]:
    """What a surface says, each piece with a name for the failure message."""
    if surface is None:
        return
    if isinstance(surface, bytes | bytearray | memoryview):
        yield "bytes", bytes(surface)
    elif isinstance(surface, str):
        yield "text", surface.encode(errors="surrogatepass")
    elif isinstance(surface, Path):
        if surface.is_dir():
            for path in sorted(surface.rglob("*")):
                named = str(path.relative_to(surface))
                yield "the name of a file", named.encode(errors="surrogatepass")
                if path.is_file() and not path.is_symlink():
                    yield named, path.read_bytes()
        else:
            yield surface.name, surface.read_bytes()  # a missing file fails the test
    elif isinstance(surface, logging.LogRecord):
        # the texts as they are, then every attribute, which has the extra fields too
        parts = [surface.getMessage(), str(surface.exc_text), str(surface.stack_info)]
        parts.append(repr(vars(surface)))
        if surface.exc_info:
            parts.append("".join(traceback.format_exception(*surface.exc_info)))
        yield f"log record of {surface.name}", "\n".join(parts).encode()
    elif isinstance(surface, BaseException):
        said = [str(surface), repr(surface), *traceback.format_exception(surface)]
        yield type(surface).__name__, "\n".join(said).encode()
    elif isinstance(surface, Mapping):
        for key, value in surface.items():
            yield from _read(str(key))
            yield from _read(value)
    elif isinstance(surface, Iterable):
        for item in surface:
            yield from _read(item)
    else:
        yield type(surface).__name__, f"{surface!r}\n{surface!s}".encode()


def found(canaries: Iterable[Canary], **surfaces: object) -> list[str]:
    """Where a canary is, as ``surface (piece): kind, form``. Never the value."""
    wanted = [(c.kind, forms(c.value)) for c in canaries]
    places: list[str] = []
    for surface, content in surfaces.items():
        for piece, data in _read(content):
            for kind, by_form in wanted:
                for form, needles in by_form.items():
                    if any(needle in data for needle in needles):
                        places.append(f"{surface} ({piece}): {kind}, {form}")
    return places


def assert_absent(canaries: Iterable[Canary], **surfaces: object) -> None:
    places = found(canaries, **surfaces)
    assert not places, "a planted secret is in " + "; ".join(places)
