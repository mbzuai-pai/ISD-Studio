"""The per-launch secret that local clients present to the Studio service.

Whichever process starts the service creates the secret: the desktop shell, which
sends it to the service on its standard input, or ``isd-studio serve``. Once its port
is bound, the service writes a record of its port and secret that only the user who
started it can read, and removes it when it stops. Clients run by that user read the
record, check that the program listening on the port knows the same secret, and then
send it with every request. Standard library only, like the SDK that uses it.

The desktop shell makes a second secret for its own requests and sends it after the
first (ADR 0006, section 11). It is in no record, file, argument or environment variable.
"""

import hashlib
import hmac
import http.client
import json
import logging
import os
import re
import secrets
import stat
import sys
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager, suppress
from dataclasses import dataclass
from functools import partial
from pathlib import Path
from typing import BinaryIO

from isd_studio.paths import data_directory, default_data_directory

SECRET_BYTES = 32
CHALLENGE_HEADER = "X-ISD-Studio-Challenge"
_SECRET = re.compile(r"[0-9a-f]{64}")
_CHALLENGE = re.compile(r"[0-9a-f]{32,128}")
_PROOF_CONTEXT = b"isd-studio service proof v1\x00"
_RECORD_LIMIT = 4096
WORKSPACE_GENERATION = 2
"""The ``workspace`` field of a record: which generation of project storage the service
uses. A service of version 1.0 writes none, and neither does one of version 2.0 that still
writes version 1.0's tables. Migration of version 1.0's projects refuses to start while a
running service has no such field, because a job that finished there would write tables that
version 2.0 no longer reads. The service writes the field once it serves its routes from the
project store, and not before: a build that wrote it while it still wrote version 1.0's
tables would let a migration run beside a service that writes what the migration copies."""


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


def read_desktop_secret(stream: BinaryIO, service: str) -> str:
    """The desktop shell's own secret, the second line of stdin: a request that carries
    it is the person's. It is never the service secret, which clients read from the record."""
    line = stream.readline(256).strip().decode("ascii", "replace")
    if not is_secret(line) or line == service:
        raise ValueError(
            "The desktop program did not send the Studio service a secret of its own on "
            "standard input. Install ISD Studio again."
        )
    return line


def run_directory() -> Path:
    return data_directory() / "run"


def record_path(port: int) -> Path:
    return run_directory() / f"service-{port}.json"


# Service side -----------------------------------------------------------------

_RECORD_NAME = re.compile(r"service-\d{1,5}\.json")
_TEMPORARY_NAME = re.compile(r"\.service-\d{1,5}-[0-9a-f]{16}\.tmp")
_TEMPORARY_AGE = 60  # seconds after which a temporary file is a crash's leftover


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
def service_record(
    port: int,
    secret: str,
    warnings: list[str] | None = None,
    *,
    run: str | None = None,
) -> Iterator[Path]:
    """Record a bound service for local clients until the block ends.

    The record is written only where it can be kept private to the current user; if
    the folder or the file cannot be made owner-only, UnsafeLocation is raised and
    nothing is written. There is no weaker fallback. Records of services that are no
    longer running, and temporary files left by a crash, are removed first. Concerns
    that do not prevent the record, such as a group-writable data folder, are logged
    and appended to `warnings`. A preview of the workspace also writes ``run``.
    """
    if not is_secret(secret):
        raise ValueError("A service secret has 64 lowercase hexadecimal characters.")
    record: dict[str, int | str] = {"port": port, "pid": os.getpid(), "secret": secret}
    if run is not None:
        record["run"] = run
    content = json.dumps(record).encode()
    name = f"service-{port}.json"
    folder = _WindowsFolder() if os.name == "nt" else _PosixFolder()
    for warning in folder.warnings:
        logging.getLogger(__name__).warning(warning)
    if warnings is not None:
        warnings.extend(folder.warnings)
    try:
        _remove_leftovers(folder)
        temporary = f".service-{port}-{secrets.token_hex(8)}.tmp"
        folder.create(temporary, content)
        try:
            # A record left by a service that stopped is replaced.
            folder.replace(temporary, name)
        except BaseException:
            folder.remove(temporary)
            raise
        try:
            yield run_directory() / name
        finally:
            # Once this service has let go of the port, another may have recorded
            # itself under the same name: remove only this service's own record.
            folder.remove_if(name, content)
    finally:
        folder.close()


def _remove_leftovers(folder: "_PosixFolder | _WindowsFolder") -> None:
    """Remove records whose service has stopped and old temporary files.

    A process ID that is still in use, even by an unrelated program, keeps its record:
    clients still require the program on the port to prove the secret."""
    now = time.time()
    for name in folder.names():
        if _TEMPORARY_NAME.fullmatch(name):
            if now - folder.modified(name) > _TEMPORARY_AGE:
                folder.remove(name)
        elif _RECORD_NAME.fullmatch(name):
            raw = folder.read(name)
            pid = _recorded_pid(raw)
            if raw is not None and pid is not None and not process_alive(pid):
                # Checked again just before removal: the record must still be this
                # one, of a process that is still gone.
                folder.remove_if(name, raw, partial(_stopped, pid))


def _recorded_pid(raw: bytes | None) -> int | None:
    try:
        pid = json.loads(raw or b"")["pid"]
    except (ValueError, KeyError, TypeError):
        return None
    return pid if type(pid) is int else None


def _stopped(pid: int) -> bool:
    return not process_alive(pid)


def process_alive(pid: int) -> bool:
    """Whether a process with this ID exists. IDs are reused, so True proves little."""
    if pid <= 0:
        return False
    if os.name == "nt":
        return _windows_process_alive(pid)
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True  # another account's process
    return True


def _sync(descriptor: int) -> None:
    from isd_studio.workspace.durable import sync_file  # it loads the workspace package

    sync_file(descriptor)


def private_folder(
    inner: str | None = None, *, base: str = "run"
) -> "_PosixFolder | _WindowsFolder":
    """The owner-only folder ``base`` of the data folder, or the owner-only folder
    ``inner`` inside it, checked and held open. Raises UnsafeLocation where it cannot be
    kept private."""
    folder = _WindowsFolder if os.name == "nt" else _PosixFolder
    return folder(inner, base)


class _PosixFolder:
    """A private folder of the service, opened once and used through its descriptor, so
    the folder that was checked is the one written to even if a path is swapped
    meanwhile."""

    def __init__(self, inner: str | None = None, base: str = "run") -> None:
        self.warnings: list[str] = []
        data = data_directory()
        if not data.is_dir():
            data.parent.mkdir(parents=True, exist_ok=True)
            try:
                os.mkdir(data, 0o700)  # a data folder this service creates is private
            except FileExistsError:
                pass
        data_fd = os.open(data, os.O_RDONLY | os.O_DIRECTORY | _CLOEXEC)
        try:
            info = os.fstat(data_fd)
            if info.st_uid != os.geteuid():
                raise _unsafe("the folder belongs to another account.")
            if info.st_mode & 0o002:
                raise _unsafe("every account on this computer can change the folder.")
            if info.st_mode & 0o020:
                # The secret stays safe in the owner-only run folder, checked below
                # through its handle; group members can only interfere with files.
                self.warnings.append(_group_writable(data, info.st_gid))
            try:
                os.mkdir(base, 0o700, dir_fd=data_fd)
            except FileExistsError:
                pass
            try:
                self.fd = os.open(base, _DIRECTORY_NO_LINK, dir_fd=data_fd)
            except OSError as exc:
                raise _unsafe(f"its {base} entry is not a folder.") from exc
        finally:
            os.close(data_fd)
        try:
            self._keep_private(base)
            if inner is not None:
                self._enter(inner)
                self._keep_private(f"{base}/{inner}")
        except BaseException:
            os.close(self.fd)
            raise

    def _enter(self, inner: str) -> None:
        """Make the folder ``inner`` in the one held, if it is not there, and hold it."""
        try:
            os.mkdir(inner, 0o700, dir_fd=self.fd)
        except FileExistsError:
            pass
        try:
            entered = os.open(inner, _DIRECTORY_NO_LINK, dir_fd=self.fd)
        except OSError as exc:
            raise _unsafe(f"its {inner} entry is not a folder.") from exc
        os.close(self.fd)
        self.fd = entered

    def _keep_private(self, name: str) -> None:
        info = os.fstat(self.fd)
        if info.st_uid != os.geteuid():
            raise _unsafe(f"its {name} folder belongs to another account.")
        if info.st_mode & 0o077:
            os.fchmod(self.fd, 0o700)
            if os.fstat(self.fd).st_mode & 0o077:
                raise _unsafe(
                    f"its file system does not keep the {name} folder private."
                )

    def names(self) -> list[str]:
        return os.listdir(self.fd)

    def modified(self, name: str) -> float:
        return os.stat(name, dir_fd=self.fd, follow_symlinks=False).st_mtime

    def status(self, name: str) -> os.stat_result | None:
        """Of the file itself, never of what a link names; None where there is none."""
        try:
            return os.stat(name, dir_fd=self.fd, follow_symlinks=False)
        except FileNotFoundError:
            return None

    def read(self, name: str, limit: int = _RECORD_LIMIT) -> bytes | None:
        try:
            # never waits, as for a pipe that no one writes to
            flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | _CLOEXEC
            fd = os.open(name, flags, dir_fd=self.fd)
        except OSError:
            return None
        with os.fdopen(fd, "rb") as stream:
            return stream.read(limit)

    def create(self, name: str, content: bytes, *, sync: bool = False) -> None:
        """A new file that only the current user can open, checked before writing.
        ``sync``: it is on the disk when this returns."""
        flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | _CLOEXEC
        fd = os.open(name, flags, 0o600, dir_fd=self.fd)
        try:
            os.fchmod(fd, 0o600)  # an unusual umask must not change it
            info = os.fstat(fd)
            if stat.S_IMODE(info.st_mode) != 0o600 or info.st_uid != os.geteuid():
                raise _unsafe("its file system does not keep files private to you.")
        except BaseException:
            os.close(fd)
            self.remove(name)
            raise
        try:
            with os.fdopen(fd, "wb") as stream:
                stream.write(content)
                if sync:
                    stream.flush()
                    _sync(stream.fileno())
        except BaseException:
            self.remove(name)
            raise

    def replace(self, source: str, target: str) -> None:
        os.replace(source, target, src_dir_fd=self.fd, dst_dir_fd=self.fd)

    def sync(self) -> None:
        """Put the folder's names on the disk, where the file system can."""
        with suppress(OSError):
            _sync(self.fd)

    @contextmanager
    def locked(self, name: str) -> Iterator[None]:
        """Hold the lock file ``name`` against every other holder, in this process or
        another. It waits."""
        # Made and opened in two steps: macOS can answer "no such file" where two make
        # one file at once with O_CREAT and no O_EXCL.
        new = os.O_WRONLY | os.O_CREAT | os.O_EXCL | _CLOEXEC
        with suppress(FileExistsError):
            os.close(os.open(name, new, 0o600, dir_fd=self.fd))
        fd = os.open(name, os.O_RDWR | os.O_NOFOLLOW | _CLOEXEC, dir_fd=self.fd)
        try:
            if sys.platform != "win32":
                import fcntl

                fcntl.flock(fd, fcntl.LOCK_EX)
            yield
        finally:
            os.close(fd)

    def remove(self, name: str) -> None:
        try:
            os.unlink(name, dir_fd=self.fd)
        except FileNotFoundError:
            pass

    def remove_if(
        self, name: str, content: bytes, still: Callable[[], bool] = lambda: True
    ) -> None:
        """Remove `name` only while it is the same file, with this content, and
        `still()` holds. The file is identified by its inode, so a record that another
        service writes meanwhile is kept, except in the instant between the last
        check and the removal (a start-up race that fails closed: see the docs)."""
        try:
            fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | _CLOEXEC, dir_fd=self.fd)
        except OSError:
            return
        with os.fdopen(fd, "rb") as stream:
            opened = os.fstat(stream.fileno())
            if stream.read(_RECORD_LIMIT + 1) != content:
                return
        try:
            current = os.stat(name, dir_fd=self.fd, follow_symlinks=False)
        except FileNotFoundError:
            return
        same = (current.st_dev, current.st_ino) == (opened.st_dev, opened.st_ino)
        if same and still():
            self.remove(name)

    def close(self) -> None:
        os.close(self.fd)


class _WindowsFolder:
    """A private folder on Windows, where every file is checked through its handle."""

    def __init__(self, inner: str | None = None, base: str = "run") -> None:
        self.warnings: list[str] = []
        self.path = data_directory() / base
        self.path.parent.mkdir(parents=True, exist_ok=True)
        _windows_private_directory(self.path)
        if inner is not None:
            self.path = self.path / inner
            _windows_private_directory(self.path)

    def names(self) -> list[str]:
        return os.listdir(self.path)

    def modified(self, name: str) -> float:
        return os.lstat(self.path / name).st_mtime

    def status(self, name: str) -> os.stat_result | None:
        try:
            return os.lstat(self.path / name)
        except FileNotFoundError:
            return None

    def read(self, name: str, limit: int = _RECORD_LIMIT) -> bytes | None:
        try:
            return _windows_read_private(self.path / name, limit)
        except OSError:
            return None

    def create(self, name: str, content: bytes, *, sync: bool = False) -> None:
        fd = _windows_create_private_file(self.path / name)
        try:
            with os.fdopen(fd, "wb") as stream:
                stream.write(content)
                if sync:
                    stream.flush()
                    _sync(stream.fileno())
        except BaseException:
            self.remove(name)
            raise

    def replace(self, source: str, target: str) -> None:
        # Windows refuses while a client has the old record open; try a few times.
        for attempt in range(20):
            try:
                os.replace(self.path / source, self.path / target)
                return
            except PermissionError:
                if attempt == 19:
                    raise
                time.sleep(0.05)

    def sync(self) -> None:
        pass  # Windows has no way to ask

    @contextmanager
    def locked(self, name: str) -> Iterator[None]:
        """As the other folder's, with the byte range lock Windows has."""
        fd = os.open(self.path / name, os.O_RDWR | os.O_CREAT, 0o600)
        try:
            if sys.platform == "win32":
                import msvcrt

                msvcrt.locking(fd, msvcrt.LK_LOCK, 1)  # tries for 10 s, then raises
            try:
                yield
            finally:
                if sys.platform == "win32":
                    os.lseek(fd, 0, os.SEEK_SET)
                    msvcrt.locking(fd, msvcrt.LK_UNLCK, 1)
        finally:
            os.close(fd)

    def remove(self, name: str) -> None:
        (self.path / name).unlink(missing_ok=True)

    def remove_if(
        self, name: str, content: bytes, still: Callable[[], bool] = lambda: True
    ) -> None:
        if self.read(name) == content and still():
            self.remove(name)

    def close(self) -> None:
        pass


_CLOEXEC = getattr(os, "O_CLOEXEC", 0)
_DIRECTORY_NO_LINK = (
    os.O_RDONLY
    | getattr(os, "O_DIRECTORY", 0)
    | getattr(os, "O_NOFOLLOW", 0)
    | _CLOEXEC
)


def _group_writable(folder: Path, gid: int) -> str:
    try:
        import grp

        group = grp.getgrgid(gid).gr_name
    except (ImportError, KeyError):
        group = str(gid)
    return (
        f"The Studio data folder {folder} can be changed by members of the group "
        f"{group}. They cannot read the service's secret, but they can interfere "
        "with the service's files. Unless you are the only member, remove the "
        "group's write permission from the folder (chmod g-w)."
    )


# Client side ------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class RecordedService:
    """A service record, as far as it can be read, for those who ask who is running."""

    name: str
    pid: int | None
    """None when the record could not be read."""
    workspace: int | None
    """The record's ``workspace`` field. None for version 1.0, which wrote none."""
    run: str | None = None
    """The record's ``run`` field, by which a service knows its own (``preview.RUN``)."""


_HEALTH_ANSWER_LIMIT = (
    4096  # bytes of a /health answer read to tell Studio from another
)


def studio_answers(port: int, secret: str | None = None, timeout: float = 2.0) -> bool:
    """Whether an ISD Studio service of any version answers on ``127.0.0.1:port``.

    It asks ``GET /health``, the one route served without the secret. With ``secret``, the
    one a record holds, the question is whether the program there is the service that wrote
    that record: it is sent a challenge and has to answer with the proof made from the
    secret, as Studio's client asks before it sends anything (version 1.0 answers it too).
    The secret itself is not sent. A Studio of another data folder, which has another
    secret, is then no.

    Nothing listening, a refused connection or an answer that is not Studio's (not HTTP, not
    JSON, another ``service``) is no. A connection that is taken and then not answered in
    time is yes: a service busy with a request is still a service.
    """
    if not 0 < port < 65536:  # a record named so cannot belong to a service
        return False
    headers: dict[str, str] = {}
    challenge = new_challenge()
    if secret is not None:
        headers[CHALLENGE_HEADER] = challenge
    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=timeout)
    try:
        connection.request("GET", "/health", headers=headers)
        reply = connection.getresponse()
        raw = reply.read(_HEALTH_ANSWER_LIMIT + 1)
    except TimeoutError:
        return True
    except (OSError, http.client.HTTPException):
        return False
    finally:
        connection.close()
    if reply.status != 200 or len(raw) > _HEALTH_ANSWER_LIMIT:
        return False
    try:
        document = json.loads(raw)
    except ValueError:
        return False
    if not isinstance(document, dict) or document.get("service") != "isd-studio":
        return False
    if secret is None:
        return True
    answer = document.get("proof")
    return (
        isinstance(answer, str)
        and answer.isascii()
        and hmac.compare_digest(answer, proof(secret, challenge))
    )


def running_services(
    answers: Callable[[int, str | None], bool] = studio_answers,
) -> list[RecordedService]:
    """The records in the data folder whose service is running, whoever's version it is.

    Nothing is changed or removed. A record counts when the program on the port in its name
    proves that it knows the record's secret (``answers``): a record that a crash, a forced
    quit or a power cut left is stale and not listed, whoever has its process ID or its port
    since. The process ID is not asked, because IDs are reused and it proves nothing. A
    record that cannot be read as private, or whose content cannot be understood, holds no
    secret to ask with: it is listed with no process ID when any Studio answers on its port,
    because it may belong to a running service, and the caller decides what that means; with
    nothing there it is stale too.
    """
    try:
        names = sorted(
            entry.name
            for entry in run_directory().iterdir()
            if _RECORD_NAME.fullmatch(entry.name)
        )
    except (FileNotFoundError, NotADirectoryError):
        return []
    services = []
    for name in names:
        port = int(name.removeprefix("service-").removesuffix(".json"))
        try:
            record = json.loads(_read_private_file(name))
            pid, generation = record["pid"], record.get("workspace")
            secret, run = record["secret"], record.get("run")
            if (
                type(pid) is not int
                or (generation is not None and type(generation) is not int)
                or not isinstance(secret, str)
                or not is_secret(secret)
            ):
                raise ValueError(name)
        except FileNotFoundError:
            continue  # it was removed meanwhile
        except (OSError, ValueError, KeyError, TypeError):
            if answers(port, None):
                services.append(RecordedService(name, None, None))
            continue
        if answers(port, secret):
            run = run if isinstance(run, str) else None
            services.append(RecordedService(name, pid, generation, run))
    return services


def read_secret(port: int) -> str:
    """The secret recorded by the current user's running service on this port."""
    name = f"service-{port}.json"
    # Nothing is sent to the port here, so the messages cannot reveal what listens.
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
        f"you, so it was not used. Stop the service, delete {run_directory() / name} "
        "and start it again."
    )
    stopped = RecordError(
        f"The ISD Studio service recorded for 127.0.0.1:{port} is no longer running, "
        "so nothing was sent to that port. Start the service again."
    )
    try:
        raw = _read_private_file(name)
    except FileNotFoundError:
        raise missing from None
    except PermissionError:
        raise unsafe from None
    try:
        record = json.loads(raw)
        secret, recorded_port, pid = record["secret"], record["port"], record["pid"]
    except (ValueError, KeyError, TypeError):
        raise unsafe from None
    if (
        recorded_port != port
        or type(pid) is not int
        or not isinstance(secret, str)
        or not is_secret(secret)
    ):
        raise unsafe
    if not process_alive(pid):
        raise stopped
    return secret


def _read_private_file(name: str) -> bytes:
    if os.name == "nt":
        return _windows_read_private(run_directory() / name)
    try:
        data_fd = os.open(data_directory(), os.O_RDONLY | os.O_DIRECTORY | _CLOEXEC)
    except NotADirectoryError as exc:
        raise PermissionError(name) from exc
    try:
        run_fd = os.open("run", _DIRECTORY_NO_LINK, dir_fd=data_fd)
    except FileNotFoundError:
        raise
    except OSError as exc:
        raise PermissionError(name) from exc  # a link or a file in place of the folder
    finally:
        os.close(data_fd)
    try:
        folder = os.fstat(run_fd)
        if folder.st_uid != os.geteuid() or folder.st_mode & 0o077:
            raise PermissionError(name)
        try:
            fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | _CLOEXEC, dir_fd=run_fd)
        except FileNotFoundError:
            raise
        except OSError as exc:
            raise PermissionError(name) from exc  # for example a symbolic link
    finally:
        os.close(run_fd)
    with os.fdopen(fd, "rb") as stream:
        info = os.fstat(stream.fileno())
        if (
            not stat.S_ISREG(info.st_mode)
            or info.st_uid != os.geteuid()
            or info.st_mode & 0o077
        ):
            raise PermissionError(name)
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
        try:
            if not _windows_private(handle):
                raise _unsafe("its file system does not keep files private to you.")
            return msvcrt.open_osfhandle(handle, os.O_WRONLY | os.O_BINARY)
        except BaseException:
            _kernel32.CloseHandle(handle)
            path.unlink(missing_ok=True)
            raise

    def _windows_read_private(path: Path, limit: int = _RECORD_LIMIT) -> bytes:
        # The open follows reparse points, but the check is made on the handle that
        # was opened: whatever it reached must be owned by the user, with a protected
        # DACL that grants only the user, or nothing is read.
        with path.open("rb") as stream:
            if not _windows_private(msvcrt.get_osfhandle(stream.fileno())):
                raise PermissionError(path)
            return stream.read(limit)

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

    _kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    _kernel32.OpenProcess.restype = wintypes.HANDLE
    _kernel32.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
    _kernel32.WaitForSingleObject.restype = wintypes.DWORD

    def _windows_process_alive(pid: int) -> bool:
        handle = _kernel32.OpenProcess(0x00100000, False, pid)  # SYNCHRONIZE
        if not handle:
            return ctypes.get_last_error() == 5  # access denied: it exists
        try:
            return bool(_kernel32.WaitForSingleObject(handle, 0) == 0x102)  # timeout
        finally:
            _kernel32.CloseHandle(handle)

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

    def _windows_read_private(path: Path, limit: int = _RECORD_LIMIT) -> bytes:
        raise NotImplementedError

    def _windows_process_alive(pid: int) -> bool:
        raise NotImplementedError
