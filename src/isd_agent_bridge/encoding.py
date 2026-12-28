"""Text that can be written out.

Half of a character, a lone surrogate, comes into Python from a JSON escape or from a
text that something cut in the middle of one, and nothing can encode it: an event that
holds one ends the stream of everyone who listens, each time they listen.
"""

from typing import Any

__all__ = ["is_whole", "made_whole", "whole"]


def whole(text: str) -> str:
    """``text`` with nothing in it that cannot be encoded: two halves of one character
    that stand side by side are joined, and a half that is alone becomes U+FFFD."""
    try:
        text.encode("utf-8")
    except UnicodeEncodeError:
        halves = text.encode("utf-16-le", "surrogatepass")
        return halves.decode("utf-16-le", "replace")
    return text


def made_whole(value: Any) -> Any:
    """A JSON-like value with each of its texts, names included, made ``whole``."""
    if isinstance(value, str):
        return whole(value)
    if isinstance(value, dict):
        return {made_whole(key): made_whole(item) for key, item in value.items()}
    if isinstance(value, list | tuple):
        return [made_whole(item) for item in value]
    return value


def is_whole(value: Any) -> bool:
    """Whether every text of a JSON-like value, names included, can be encoded."""
    if isinstance(value, str):
        return whole(value) is value
    if isinstance(value, dict):
        return all(map(is_whole, value)) and all(map(is_whole, value.values()))
    if isinstance(value, list | tuple):
        return all(map(is_whole, value))
    return True
