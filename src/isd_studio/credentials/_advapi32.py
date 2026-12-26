"""The calls into advapi32. Importing this loads it, so only a store does, at its first
call, and no ordinary test."""

import ctypes
import sys
from ctypes import c_int32, c_uint32, c_void_p, c_wchar_p
from typing import Any

from isd_studio.credentials.windows import CREDENTIALW, GENERIC

assert sys.platform == "win32"  # ctypes has WinDLL there only, and mypy knows it

_ADVAPI32 = ctypes.WinDLL("advapi32", use_last_error=True)


def _function(name: str, result: Any, *arguments: Any) -> Any:
    function = getattr(_ADVAPI32, name)
    function.restype, function.argtypes = result, list(arguments)
    return function


_FOUND = ctypes.POINTER(CREDENTIALW)

_read = _function(
    "CredReadW", c_int32, c_wchar_p, c_uint32, c_uint32, ctypes.POINTER(_FOUND)
)
_write = _function("CredWriteW", c_int32, ctypes.POINTER(CREDENTIALW), c_uint32)
_delete = _function("CredDeleteW", c_int32, c_wchar_p, c_uint32, c_uint32)
_free = _function("CredFree", None, c_void_p)


def read(target: str) -> tuple[int, Any]:
    found = _FOUND()
    if not _read(target, GENERIC, 0, ctypes.byref(found)):
        return ctypes.get_last_error(), None
    return 0, found


def write(credential: CREDENTIALW) -> int:
    return 0 if _write(ctypes.byref(credential), 0) else ctypes.get_last_error()


def delete(target: str) -> int:
    return 0 if _delete(target, GENERIC, 0) else ctypes.get_last_error()


def free(credential: Any) -> None:
    _free(credential)
