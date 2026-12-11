"""Windows: one job object for each session's runtime.

Windows has no process groups to signal and no ``SIGTERM``. ADR 0002, section 3, leaves
open how the bridge stops one session's runtime and its commands there, and this is the
answer. Each runtime is put in a job object of its own, so that:

* every process the runtime starts, a Codex command included, joins the job;
* ``TerminateJobObject`` ends the runtime and all of them at once, and nothing else of
  the service's, which is the ``SIGKILL`` to a group that does not exist here;
* the job ends its processes when the last handle to it closes, that is, when the
  service exits for any reason, which is the job that ``PR_SET_PDEATHSIG`` does on Linux.

A process may be in several jobs since Windows 8, so these nest inside any job the
service itself is in. If a job cannot be made or the runtime cannot be put in it, the
runtime does not start: no tree is walked by a number, because a command that has
outlived its parent is not on the tree and a number may be someone else's by then.

Nothing here was run on Windows when it was written; ``tests/test_agent_bridge_process.py``
runs it there.
"""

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
    PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
    STILL_ACTIVE = 259
    ERROR_ACCESS_DENIED = 5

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
    _kernel32.GetExitCodeProcess.restype = wintypes.BOOL
    _kernel32.GetExitCodeProcess.argtypes = [
        wintypes.HANDLE,
        ctypes.POINTER(wintypes.DWORD),
    ]

    def process_is_running(pid: int) -> bool:
        """True if a process with this ID is running; also when it cannot be asked about.

        An ID may belong to a later process, and Windows records no start token here, so
        this says "running" for any live process: a record whose service is one is left alone.
        """
        handle = _kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
        if not handle:
            return ctypes.get_last_error() == ERROR_ACCESS_DENIED  # it exists, not ours
        try:
            code = wintypes.DWORD()
            if not _kernel32.GetExitCodeProcess(handle, ctypes.byref(code)):
                return True
            return code.value == STILL_ACTIVE
        finally:
            _kernel32.CloseHandle(handle)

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

        def assign(self, pid: int) -> None:
            """Put a running process, and what it starts from now on, in the job.

            Raises OSError, with the system's own error, when that cannot be done.
            """
            if self._handle is None:
                raise OSError("the job is closed")
            process = _kernel32.OpenProcess(
                PROCESS_SET_QUOTA | PROCESS_TERMINATE, False, pid
            )
            if not process:
                raise ctypes.WinError(ctypes.get_last_error())
            try:
                if not _kernel32.AssignProcessToJobObject(self._handle, process):
                    raise ctypes.WinError(ctypes.get_last_error())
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

    def process_is_running(pid: int) -> bool:
        return False

    class Job:
        def __init__(self) -> None:
            raise OSError("job objects exist only on Windows")

        def assign(self, pid: int) -> None:
            raise OSError("job objects exist only on Windows")

        def terminate(self) -> bool:
            return False

        def close(self) -> None:
            return None
