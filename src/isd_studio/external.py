"""Launch external interpreters without the frozen desktop library paths."""

import os
import sys
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

_dll_lock = threading.Lock()


def external_env() -> dict[str, str]:
    env = os.environ.copy()
    # PyInstaller's library paths belong to its embedded Python, not to the provider.
    if getattr(sys, "frozen", False):
        bundle = Path(getattr(sys, "_MEIPASS", ""))
        for key in ("PATH", "DYLD_LIBRARY_PATH"):
            if key in env:
                env[key] = os.pathsep.join(
                    entry
                    for entry in env[key].split(os.pathsep)
                    if entry and not Path(entry).is_relative_to(bundle)
                )
        for key in ("LD_LIBRARY_PATH", "LIBPATH"):
            original = env.pop(key + "_ORIG", None)
            if original is None:
                env.pop(key, None)
            else:
                env[key] = original
    env.pop("PYTHONHOME", None)
    env.pop("PYTHONPATH", None)
    return env


@contextmanager
def external_dll_search() -> Iterator[None]:
    # PyInstaller sets the Windows DLL directory on the process. Children inherit
    # it independently of their environment. Reset it only while creating them.
    if sys.platform == "win32" and getattr(sys, "frozen", False):
        import ctypes

        set_dir = ctypes.windll.kernel32.SetDllDirectoryW
        with _dll_lock:
            if not set_dir(None):
                raise ctypes.WinError()
            try:
                yield
            finally:
                if not set_dir(str(getattr(sys, "_MEIPASS", ""))):
                    raise ctypes.WinError()
    else:
        yield
