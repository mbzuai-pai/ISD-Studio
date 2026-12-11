"""Windows: one job object for each session's runtime.

Windows has no process groups to signal and no ``SIGTERM``. ADR 0002, section 3, leaves
open how the bridge stops one session's runtime and its commands there, and this is the
answer. Each runtime is put in a job object of its own, so that:

* every process the runtime starts, a Codex command included, joins the job;
* ``TerminateJobObject`` ends the runtime and all of them at once, and nothing else of
  the service's, which is the ``SIGKILL`` to a group that does not exist here;
* the job ends its processes when the last handle to it closes, that is, when the
  service exits for any reason, which is the job that ``PR_SET_PDEATHSIG`` does on Linux.

The service is itself in a job object, and a process may be in several of them since
Windows 8, so these are nested. If a job cannot be made or the runtime cannot be put in
it, ``taskkill /T`` ends the tree by parent links, which a command that has outlived its
parent escapes.

Nothing here was run on Windows when it was written; ``tests/test_agent_bridge_process.py``
runs it there.
"""

import subprocess
import sys

if sys.platform == "win32":
    import ctypes
    from ctypes import wintypes

    CREATE_NEW_PROCESS_GROUP = 0x00000200
    CREATE_NO_WINDOW = 0x08000000
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000
    JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS = 9
    PROCESS_SET_QUOTA = 0x0100
    PROCESS_TERMINATE = 0x0001

    class _BasicLimits(ctypes.Structure):
        _fields_ = (
            ("PerProcessUserTimeLimit", ctypes.c_int64),
            ("PerJobUserTimeLimit", ctypes.c_int64),
            ("LimitFlags", wintypes.DWORD),
            ("MinimumWorkingSetSize", ctypes.c_size_t),
            ("MaximumWorkingSetSize", ctypes.c_size_t),
            ("ActiveProcessLimit", wintypes.DWORD),
            ("Affinity", ctypes.c_size_t),
            ("PriorityClass", wintypes.DWORD),
            ("SchedulingClass", wintypes.DWORD),
        )

    class _IoCounters(ctypes.Structure):
        _fields_ = tuple(
            (name, ctypes.c_uint64)
            for name in (
                "ReadOperationCount",
                "WriteOperationCount",
                "OtherOperationCount",
                "ReadTransferCount",
                "WriteTransferCount",
                "OtherTransferCount",
            )
        )

    class _ExtendedLimits(ctypes.Structure):
        _fields_ = (
            ("BasicLimitInformation", _BasicLimits),
            ("IoInfo", _IoCounters),
            ("ProcessMemoryLimit", ctypes.c_size_t),
            ("JobMemoryLimit", ctypes.c_size_t),
            ("PeakProcessMemoryUsed", ctypes.c_size_t),
            ("PeakJobMemoryUsed", ctypes.c_size_t),
        )

    _kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    # Handles are pointer-sized: without these, ctypes would pass and return 32-bit ints.
    _kernel32.CreateJobObjectW.restype = wintypes.HANDLE
    _kernel32.CreateJobObjectW.argtypes = [wintypes.LPVOID, wintypes.LPCWSTR]
    _kernel32.SetInformationJobObject.restype = wintypes.BOOL
    _kernel32.SetInformationJobObject.argtypes = [
        wintypes.HANDLE,
        ctypes.c_int,
        wintypes.LPVOID,
        wintypes.DWORD,
    ]
    _kernel32.OpenProcess.restype = wintypes.HANDLE
    _kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    _kernel32.AssignProcessToJobObject.restype = wintypes.BOOL
    _kernel32.AssignProcessToJobObject.argtypes = [wintypes.HANDLE, wintypes.HANDLE]
    _kernel32.TerminateJobObject.restype = wintypes.BOOL
    _kernel32.TerminateJobObject.argtypes = [wintypes.HANDLE, wintypes.UINT]
    _kernel32.CloseHandle.restype = wintypes.BOOL
    _kernel32.CloseHandle.argtypes = [wintypes.HANDLE]

    def spawn_options() -> dict[str, int]:
        """No console window, and no Ctrl+C from the service's console reaching the runtime."""
        return {"creationflags": CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW}

    class Job:
        """A job object that ends its processes when it is closed or terminated."""

        def __init__(self) -> None:
            handle = _kernel32.CreateJobObjectW(None, None)
            if not handle:
                raise ctypes.WinError(ctypes.get_last_error())
            limits = _ExtendedLimits()
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            if not _kernel32.SetInformationJobObject(
                handle,
                JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS,
                ctypes.byref(limits),
                ctypes.sizeof(limits),
            ):
                error = ctypes.get_last_error()
                _kernel32.CloseHandle(handle)
                raise ctypes.WinError(error)
            self._handle: int | None = handle

        def assign(self, pid: int) -> bool:
            """Put a running process, and what it starts from now on, in the job."""
            if self._handle is None:
                return False
            process = _kernel32.OpenProcess(
                PROCESS_SET_QUOTA | PROCESS_TERMINATE, False, pid
            )
            if not process:
                return False
            try:
                return bool(_kernel32.AssignProcessToJobObject(self._handle, process))
            finally:
                _kernel32.CloseHandle(process)

        def terminate(self) -> bool:
            """End every process in the job, at once."""
            if self._handle is None:
                return False
            return bool(_kernel32.TerminateJobObject(self._handle, 1))

        def close(self) -> None:
            """Close the handle. With the kill-on-close limit, that ends what is still in the job."""
            if self._handle is not None:
                _kernel32.CloseHandle(self._handle)
                self._handle = None

else:  # pragma: no cover - this module is only used on Windows

    def spawn_options() -> dict[str, int]:
        return {}

    class Job:
        def __init__(self) -> None:
            raise OSError("job objects exist only on Windows")

        def assign(self, pid: int) -> bool:
            return False

        def terminate(self) -> bool:
            return False

        def close(self) -> None:
            return None


def taskkill_tree(pid: int) -> bool:
    """End a process and the processes below it by parent links: the fallback without a job."""
    result = subprocess.run(
        ["taskkill", "/PID", str(pid), "/T", "/F"],
        capture_output=True,
        check=False,
    )
    return result.returncode == 0
