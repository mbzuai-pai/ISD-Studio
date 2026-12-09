"""The per-launch secret that local clients present to the Studio service.

Whichever process starts the service creates the secret: the desktop shell, which
sends it to the service on its standard input, or ``isd-studio serve``. Once its port
is bound, the service writes a record of its port and secret that only the user who
started it can read, and removes it when it stops. Clients run by that user read the
record, check that the program listening on the port knows the same secret, and then
send it with every request. Standard library only, like the SDK that uses it.
"""

import hashlib
import hmac
import json
import os
import re
import secrets
import stat
import sys
import time
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import BinaryIO

from isd_studio.paths import data_directory, default_data_directory

SECRET_BYTES = 32
CHALLENGE_HEADER = "X-ISD-Studio-Challenge"
_SECRET = re.compile(r"[0-9a-f]{64}")
_CHALLENGE = re.compile(r"[0-9a-f]{32,128}")
_PROOF_CONTEXT = b"isd-studio service proof v1\x00"
_RECORD_LIMIT = 4096


class RecordError(RuntimeError):
    """No usable record of a running service was found for the requested port."""


def new_secret() -> str:
    return secrets.token_hex(SECRET_BYTES)


def is_secret(value: str) -> bool:
    return _SECRET.fullmatch(value) is not None


def new_challenge() -> str:
    return secrets.token_hex(16)


def is_challenge(value: str) -> bool:
    return _CHALLENGE.fullmatch(value) is not None


def proof(secret: str, challenge: str) -> str:
    """Shows that the service knows the secret without revealing anything about it."""
    message = _PROOF_CONTEXT + challenge.encode("ascii")
    return hmac.new(secret.encode("ascii"), message, hashlib.sha256).hexdigest()


def read_launch_secret(stream: BinaryIO) -> str:
    """The secret that the launching process writes as the first line of stdin."""
    line = stream.readline(256).strip().decode("ascii", "replace")
    if not is_secret(line):
        raise ValueError(
            "The Studio service expects the program that starts it to send a service "
            "secret on standard input. To start the service yourself, run "
            "`isd-studio serve`."
        )
    return line


def run_directory() -> Path:
    return data_directory() / "run"


def record_path(port: int) -> Path:
    return run_directory() / f"service-{port}.json"


# Service side -----------------------------------------------------------------


class UnsafeLocation(RecordError):
    """The data folder cannot keep the record private, so the service does not start."""


def _unsafe(reason: str) -> UnsafeLocation:
    return UnsafeLocation(
        f"ISD Studio cannot keep its service secret private in the data folder "
        f"{data_directory()}: {reason} Use a data folder on a local disk that your "
        "account owns and that only it can change (or leave ISD_STUDIO_DATA_DIR "
        "unset), then start Studio again."
    )


@contextmanager
def service_record(port: int, secret: str) -> Iterator[Path]:
    """Record a bound service for local clients until the block ends.

    The record is written only where it can be kept private to the current user; if
    the folder or the file cannot be made owner-only, UnsafeLocation is raised and
    nothing is written. There is no weaker fallback.
    """
    if not is_secret(secret):
        raise ValueError("A service secret has 64 lowercase hexadecimal characters.")
    directory = run_directory()
    directory.parent.mkdir(parents=True, exist_ok=True)
    _private_directory(directory)
    path = directory / f"service-{port}.json"
    content = json.dumps({"port": port, "pid": os.getpid(), "secret": secret}).encode()
    temporary = directory / f".service-{port}-{secrets.token_hex(8)}.tmp"
    _create_private_file(temporary, content)
    try:
        # A record left by a service that stopped without removing it is replaced.
        # Windows refuses while a client has the old one open, so try a few times.
        for attempt in range(20):
            try:
                os.replace(temporary, path)
                break
            except PermissionError:
                if os.name != "nt" or attempt == 19:
                    raise
                time.sleep(0.05)
    except BaseException:
        temporary.unlink(missing_ok=True)
        raise
    try:
        yield path
    finally:
        _remove_if_unchanged(path, content)


def _remove_if_unchanged(path: Path, content: bytes) -> None:
    # Once this service has let go of the port, another may have recorded itself.
    try:
        if path.read_bytes() == content:
            path.unlink()
    except FileNotFoundError:
        pass


def _private_directory(path: Path) -> None:
    if os.name == "nt":
        _windows_private_directory(path)
        return
    if os.stat(path.parent).st_uid != os.geteuid():
        raise _unsafe("the folder belongs to another account.")
    try:
        os.mkdir(path, 0o700)
    except FileExistsError:
        pass
    info = os.lstat(path)
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.geteuid():
        raise _unsafe(f"{path} is not a folder that belongs to your account.")
    if info.st_mode & 0o077:
        os.chmod(path, 0o700)
        if os.lstat(path).st_mode & 0o077:
            raise _unsafe(
                f"its file system does not keep {path} private to your account."
            )


def _create_private_file(path: Path, content: bytes) -> None:
    """Create a new file that only the current user can open, then write to it."""
    if os.name == "nt":
        descriptor = _windows_create_private_file(path)
    else:
        flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW
        descriptor = os.open(path, flags | getattr(os, "O_CLOEXEC", 0), 0o600)
        try:
            os.fchmod(descriptor, 0o600)  # an unusual umask must not change it
            info = os.fstat(descriptor)
            if stat.S_IMODE(info.st_mode) != 0o600 or info.st_uid != os.geteuid():
                raise _unsafe("its file system does not keep files private to you.")
        except BaseException:
            os.close(descriptor)
            path.unlink(missing_ok=True)
            raise
    try:
        with os.fdopen(descriptor, "wb") as stream:
            stream.write(content)
    except BaseException:
        path.unlink(missing_ok=True)
        raise


# Client side ------------------------------------------------------------------


def read_secret(port: int) -> str:
    """The secret recorded by the current user's service on this loopback port."""
    path = record_path(port)
    # Nothing is sent to the port here, so the message cannot reveal what listens.
    missing = RecordError(
        f"No ISD Studio service of yours is recorded for 127.0.0.1:{port} in the data "
        f"folder {data_directory()}. If a Studio service is running there, it was "
        "started with another data folder: run this program with ISD_STUDIO_DATA_DIR "
        "set to that folder. The desktop app and `isd-studio serve` use "
        f"{default_data_directory()} unless ISD_STUDIO_DATA_DIR is set. Otherwise, "
        "start a service with `isd-studio serve` or open the desktop app."
    )
    unsafe = RecordError(
        f"The record of the ISD Studio service at 127.0.0.1:{port} is not private to "
        f"you, so it was not used. Stop the service, delete {path} and start it again."
    )
    try:
        raw = _read_private_file(path)
    except FileNotFoundError:
        raise missing from None
    except PermissionError:
        raise unsafe from None
    try:
        record = json.loads(raw)
        secret = record["secret"]
        recorded_port = record["port"]
    except (ValueError, KeyError, TypeError):
        raise unsafe from None
    if recorded_port != port or not isinstance(secret, str) or not is_secret(secret):
        raise unsafe
    return secret


def _read_private_file(path: Path) -> bytes:
    if os.name == "nt":
        return _windows_read_private(path)
    folder = os.lstat(path.parent)
    if (
        not stat.S_ISDIR(folder.st_mode)
        or folder.st_uid != os.geteuid()
        or folder.st_mode & 0o022
    ):
        raise PermissionError(path)
    try:
        descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    except OSError as exc:
        if isinstance(exc, FileNotFoundError):
            raise
        raise PermissionError(path) from exc  # for example a symbolic link
    with os.fdopen(descriptor, "rb") as stream:
        info = os.fstat(stream.fileno())
        if (
            not stat.S_ISREG(info.st_mode)
            or info.st_uid != os.geteuid()
            or info.st_mode & 0o077
        ):
            raise PermissionError(path)
        return stream.read(_RECORD_LIMIT)


# Windows: owner-only security descriptors through the Win32 API ----------------

if sys.platform == "win32":
    import ctypes
    import msvcrt
    from ctypes import wintypes

    _advapi32 = ctypes.WinDLL("advapi32", use_last_error=True)
    _kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)

    class _SecurityAttributes(ctypes.Structure):
        _fields_ = [
            ("nLength", wintypes.DWORD),
            ("lpSecurityDescriptor", wintypes.LPVOID),
            ("bInheritHandle", wintypes.BOOL),
        ]

    class _SidAndAttributes(ctypes.Structure):
        _fields_ = [("Sid", wintypes.LPVOID), ("Attributes", wintypes.DWORD)]

    _kernel32.GetCurrentProcess.restype = wintypes.HANDLE
    _kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    _kernel32.LocalFree.argtypes = [wintypes.HLOCAL]
    _kernel32.LocalFree.restype = wintypes.HLOCAL
    _kernel32.CreateFileW.argtypes = [
        wintypes.LPCWSTR,
        wintypes.DWORD,
        wintypes.DWORD,
        ctypes.POINTER(_SecurityAttributes),
        wintypes.DWORD,
        wintypes.DWORD,
        wintypes.HANDLE,
    ]
    _kernel32.CreateFileW.restype = wintypes.HANDLE
    _kernel32.CreateDirectoryW.argtypes = [
        wintypes.LPCWSTR,
        ctypes.POINTER(_SecurityAttributes),
    ]
    _advapi32.OpenProcessToken.argtypes = [
        wintypes.HANDLE,
        wintypes.DWORD,
        ctypes.POINTER(wintypes.HANDLE),
    ]
    _advapi32.GetTokenInformation.argtypes = [
        wintypes.HANDLE,
        ctypes.c_int,
        wintypes.LPVOID,
        wintypes.DWORD,
        ctypes.POINTER(wintypes.DWORD),
    ]
    _advapi32.ConvertSidToStringSidW.argtypes = [
        wintypes.LPVOID,
        ctypes.POINTER(wintypes.LPWSTR),
    ]
    _advapi32.ConvertStringSecurityDescriptorToSecurityDescriptorW.argtypes = [
        wintypes.LPCWSTR,
        wintypes.DWORD,
        ctypes.POINTER(wintypes.LPVOID),
        ctypes.POINTER(wintypes.ULONG),
    ]
    _advapi32.GetSecurityInfo.argtypes = [
        wintypes.HANDLE,
        ctypes.c_int,
        wintypes.DWORD,
        ctypes.POINTER(wintypes.LPVOID),
        ctypes.POINTER(wintypes.LPVOID),
        ctypes.POINTER(wintypes.LPVOID),
        ctypes.POINTER(wintypes.LPVOID),
        ctypes.POINTER(wintypes.LPVOID),
    ]
    _advapi32.GetSecurityInfo.restype = wintypes.DWORD
    _advapi32.GetNamedSecurityInfoW.argtypes = [
        wintypes.LPCWSTR,
        ctypes.c_int,
        wintypes.DWORD,
        ctypes.POINTER(wintypes.LPVOID),
        ctypes.POINTER(wintypes.LPVOID),
        ctypes.POINTER(wintypes.LPVOID),
        ctypes.POINTER(wintypes.LPVOID),
        ctypes.POINTER(wintypes.LPVOID),
    ]
    _advapi32.GetNamedSecurityInfoW.restype = wintypes.DWORD
    _advapi32.ConvertSecurityDescriptorToStringSecurityDescriptorW.argtypes = [
        wintypes.LPVOID,
        wintypes.DWORD,
        wintypes.DWORD,
        ctypes.POINTER(wintypes.LPWSTR),
        ctypes.POINTER(wintypes.ULONG),
    ]

    _TOKEN_QUERY = 0x0008
    _TOKEN_USER = 1
    _SE_FILE_OBJECT = 1
    _OWNER_SECURITY_INFORMATION = 0x1
    _DACL_SECURITY_INFORMATION = 0x4
    _GENERIC_WRITE = 0x40000000
    _READ_CONTROL = 0x00020000
    _CREATE_NEW = 1
    _FILE_ATTRIBUTE_NORMAL = 0x80
    _ERROR_ALREADY_EXISTS = 183
    _INVALID_HANDLE = wintypes.HANDLE(-1).value

    def _check(ok: object) -> None:
        if not ok:
            raise ctypes.WinError(ctypes.get_last_error())

    def _sid_string(sid: int | None) -> str:
        text = wintypes.LPWSTR()
        _check(_advapi32.ConvertSidToStringSidW(sid, ctypes.byref(text)))
        try:
            return str(text.value)
        finally:
            _kernel32.LocalFree(ctypes.cast(text, wintypes.LPVOID))

    def _user_sid() -> str:
        token = wintypes.HANDLE()
        _check(
            _advapi32.OpenProcessToken(
                _kernel32.GetCurrentProcess(), _TOKEN_QUERY, ctypes.byref(token)
            )
        )
        try:
            size = wintypes.DWORD()
            _advapi32.GetTokenInformation(
                token, _TOKEN_USER, None, 0, ctypes.byref(size)
            )
            buffer = ctypes.create_string_buffer(size.value)
            _check(
                _advapi32.GetTokenInformation(
                    token, _TOKEN_USER, buffer, size, ctypes.byref(size)
                )
            )
            user = ctypes.cast(buffer, ctypes.POINTER(_SidAndAttributes)).contents
            return _sid_string(user.Sid)
        finally:
            _kernel32.CloseHandle(token)

    @contextmanager
    def _owner_only(inherit: bool) -> Iterator[_SecurityAttributes]:
        # The user owns the object and is the only one granted access; the protected
        # DACL ignores permissions inherited from the parent folder.
        sid = _user_sid()
        flags = "OICI" if inherit else ""
        sddl = f"O:{sid}D:P(A;{flags};FA;;;{sid})"
        descriptor = wintypes.LPVOID()
        _check(
            _advapi32.ConvertStringSecurityDescriptorToSecurityDescriptorW(
                sddl, 1, ctypes.byref(descriptor), None
            )
        )
        try:
            yield _SecurityAttributes(
                ctypes.sizeof(_SecurityAttributes), descriptor.value, False
            )
        finally:
            _kernel32.LocalFree(descriptor)

    def _windows_private_directory(path: Path) -> None:
        with _owner_only(inherit=True) as attributes:
            created = _kernel32.CreateDirectoryW(str(path), ctypes.byref(attributes))
            error = ctypes.get_last_error()
        if not created and error != _ERROR_ALREADY_EXISTS:
            raise ctypes.WinError(error)
        # A folder made here has the descriptor above, unless the file system keeps
        # none; one found here must have it too. Either way, verify before use.
        if not path.is_dir() or not _directory_private(path):
            raise _unsafe(
                f"{path} is not private to your account, or its file system does not "
                "support access control. If the folder was copied or made by hand, "
                "delete it."
            )

    def _directory_private(path: Path) -> bool:
        handle = _kernel32.CreateFileW(
            str(path),
            _READ_CONTROL,
            0x7,  # share reading, writing and deleting
            None,
            3,  # OPEN_EXISTING
            0x02000000,  # FILE_FLAG_BACKUP_SEMANTICS, required to open a folder
            None,
        )
        if handle in (None, _INVALID_HANDLE):
            raise ctypes.WinError(ctypes.get_last_error())
        try:
            return _windows_private(handle)
        finally:
            _kernel32.CloseHandle(handle)

    def _descriptor_text(handle: int) -> str:
        descriptor = wintypes.LPVOID()
        error = _advapi32.GetSecurityInfo(
            handle,
            _SE_FILE_OBJECT,
            _OWNER_SECURITY_INFORMATION | _DACL_SECURITY_INFORMATION,
            None,
            None,
            None,
            None,
            ctypes.byref(descriptor),
        )
        if error:
            raise ctypes.WinError(error)
        try:
            return _sddl(descriptor)
        finally:
            _kernel32.LocalFree(descriptor)

    def _windows_private(handle: int) -> bool:
        """Owned by the user, with a protected DACL that grants only the user."""
        try:
            sddl = _descriptor_text(handle)
        except OSError:
            return False  # for example a file system without security descriptors
        found = re.fullmatch(r"O:(\S+?)D:([A-Z]*)((?:\([^)]*\))+)", sddl)
        if not found or "P" not in found[2]:
            return False
        user = _user_sid()
        aces = [ace.split(";") for ace in re.findall(r"\(([^)]*)\)", found[3])]
        return full_sid(found[1]) == user and all(
            len(ace) == 6 and ace[0] == "A" and full_sid(ace[5]) == user for ace in aces
        )

    def _windows_create_private_file(path: Path) -> int:
        with _owner_only(inherit=False) as attributes:
            handle = _kernel32.CreateFileW(
                str(path),
                _GENERIC_WRITE | _READ_CONTROL,
                0,
                ctypes.byref(attributes),
                _CREATE_NEW,
                _FILE_ATTRIBUTE_NORMAL,
                None,
            )
        if handle in (None, _INVALID_HANDLE):
            raise ctypes.WinError(ctypes.get_last_error())
        if not _windows_private(handle):
            _kernel32.CloseHandle(handle)
            path.unlink(missing_ok=True)
            raise _unsafe("its file system does not keep files private to you.")
        return msvcrt.open_osfhandle(handle, os.O_WRONLY | os.O_BINARY)

    def _windows_read_private(path: Path) -> bytes:
        with path.open("rb") as stream:
            if not _windows_private(msvcrt.get_osfhandle(stream.fileno())):
                raise PermissionError(path)
            return stream.read(_RECORD_LIMIT)

    def _sddl(descriptor: wintypes.LPVOID) -> str:
        text = wintypes.LPWSTR()
        _check(
            _advapi32.ConvertSecurityDescriptorToStringSecurityDescriptorW(
                descriptor,
                1,
                _OWNER_SECURITY_INFORMATION | _DACL_SECURITY_INFORMATION,
                ctypes.byref(text),
                None,
            )
        )
        try:
            return str(text.value)
        finally:
            _kernel32.LocalFree(ctypes.cast(text, wintypes.LPVOID))

    def windows_security(path: Path) -> str:
        """The owner and DACL of a file or folder in SDDL, for tests and support."""
        descriptor = wintypes.LPVOID()
        error = _advapi32.GetNamedSecurityInfoW(
            str(path),
            _SE_FILE_OBJECT,
            _OWNER_SECURITY_INFORMATION | _DACL_SECURITY_INFORMATION,
            None,
            None,
            None,
            None,
            ctypes.byref(descriptor),
        )
        if error:
            raise ctypes.WinError(error)
        try:
            return _sddl(descriptor)
        finally:
            _kernel32.LocalFree(descriptor)

    def user_sid() -> str:
        return _user_sid()

    _advapi32.ConvertStringSidToSidW.argtypes = [
        wintypes.LPCWSTR,
        ctypes.POINTER(wintypes.LPVOID),
    ]

    def full_sid(text: str) -> str:
        """A SID as SDDL writes it, which may be an alias such as LA, in S-1-... form."""
        sid = wintypes.LPVOID()
        _check(_advapi32.ConvertStringSidToSidW(text, ctypes.byref(sid)))
        try:
            return _sid_string(sid.value)
        finally:
            _kernel32.LocalFree(sid)

else:

    def _windows_private_directory(path: Path) -> None:
        raise NotImplementedError

    def _windows_create_private_file(path: Path) -> int:
        raise NotImplementedError

    def _windows_read_private(path: Path) -> bytes:
        raise NotImplementedError
