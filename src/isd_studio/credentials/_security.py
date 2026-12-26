"""The calls into the Security and CoreFoundation frameworks. Importing this loads them,
so only a store does, at its first call, and no ordinary test.

Every object made here is released here. The dictionaries retain what is put in them, so
all of one call's objects are released together, after it.
"""

import ctypes
from collections.abc import Iterator
from contextlib import contextmanager
from ctypes import c_bool, c_char_p, c_double, c_int32, c_long, c_uint32, c_void_p
from typing import Any

from isd_studio.credentials.macos import Constant, Query

_FRAMEWORKS = "/System/Library/Frameworks"
_CF = ctypes.CDLL(f"{_FRAMEWORKS}/CoreFoundation.framework/CoreFoundation")
_SEC = ctypes.CDLL(f"{_FRAMEWORKS}/Security.framework/Security")

_UTF8 = 0x08000100  # kCFStringEncodingUTF8


def _function(library: ctypes.CDLL, name: str, result: Any, *arguments: Any) -> Any:
    function = getattr(library, name)
    function.restype, function.argtypes = result, list(arguments)
    return function


_release = _function(_CF, "CFRelease", None, c_void_p)
_string = _function(
    _CF, "CFStringCreateWithBytes", c_void_p, c_void_p, c_char_p, c_long, c_uint32,
    c_bool,
)  # fmt: skip
_data = _function(_CF, "CFDataCreate", c_void_p, c_void_p, c_char_p, c_long)
_data_length = _function(_CF, "CFDataGetLength", c_long, c_void_p)
_data_bytes = _function(_CF, "CFDataGetBytePtr", c_void_p, c_void_p)
_dictionary_create = _function(
    _CF, "CFDictionaryCreate", c_void_p, c_void_p, c_void_p, c_void_p, c_long,
    c_void_p, c_void_p,
)  # fmt: skip
_dictionary_get = _function(_CF, "CFDictionaryGetValue", c_void_p, c_void_p, c_void_p)
_date_seconds = _function(_CF, "CFDateGetAbsoluteTime", c_double, c_void_p)

_copy = _function(_SEC, "SecItemCopyMatching", c_int32, c_void_p, c_void_p)
_add = _function(_SEC, "SecItemAdd", c_int32, c_void_p, c_void_p)
_update = _function(_SEC, "SecItemUpdate", c_int32, c_void_p, c_void_p)
_delete = _function(_SEC, "SecItemDelete", c_int32, c_void_p)


def _address(library: ctypes.CDLL, name: str) -> int:
    return ctypes.addressof(ctypes.c_char.in_dll(library, name))


_KEY_CALLBACKS = _address(_CF, "kCFTypeDictionaryKeyCallBacks")
_VALUE_CALLBACKS = _address(_CF, "kCFTypeDictionaryValueCallBacks")


def _framework(library: ctypes.CDLL, name: str) -> int | None:
    return c_void_p.in_dll(library, name).value


@contextmanager
def _dictionary(entries: Query) -> Iterator[int]:
    made: list[int] = []

    def keep(thing: int | None) -> int:
        if not thing:
            raise MemoryError("CoreFoundation made nothing")
        made.append(thing)
        return thing

    def value(of: Constant | str | bytes | bool) -> int | None:
        if isinstance(of, bool):
            return _framework(_CF, "kCFBooleanTrue" if of else "kCFBooleanFalse")
        if isinstance(of, Constant):
            return _framework(_SEC, of.name)
        if isinstance(of, bytes):
            return keep(_data(None, of, len(of)))
        encoded = of.encode("utf-8")
        return keep(_string(None, encoded, len(encoded), _UTF8, False))

    try:
        count = len(entries)
        keys = (c_void_p * count)(*[_framework(_SEC, name) for name in entries])
        values = (c_void_p * count)(*[value(of) for of in entries.values()])
        yield keep(
            _dictionary_create(
                None, keys, values, count, _KEY_CALLBACKS, _VALUE_CALLBACKS
            )
        )
    finally:
        for thing in reversed(made):
            _release(thing)


@contextmanager
def _found(query: Query) -> Iterator[tuple[int, int | None]]:
    result = c_void_p()
    with _dictionary(query) as asked:
        status = int(_copy(asked, ctypes.byref(result)))
    try:
        yield status, result.value
    finally:
        if result.value:
            _release(result.value)


def find_date(query: Query) -> tuple[int, float | None]:
    with _found(query) as (status, attributes):
        if status != 0 or not attributes:
            return status, None
        date = _dictionary_get(attributes, _framework(_SEC, "kSecAttrModificationDate"))
        return status, float(_date_seconds(date)) if date else None


def find_value(query: Query) -> tuple[int, bytes | None]:
    with _found(query) as (status, data):
        if status != 0 or not data:
            return status, None
        length = _data_length(data)
        return status, ctypes.string_at(_data_bytes(data), length) if length else b""


def add(attributes: Query) -> int:
    with _dictionary(attributes) as given:
        return int(_add(given, None))


def update(query: Query, attributes: Query) -> int:
    with _dictionary(query) as asked, _dictionary(attributes) as given:
        return int(_update(asked, given))


def delete(query: Query) -> int:
    with _dictionary(query) as asked:
        return int(_delete(asked))
