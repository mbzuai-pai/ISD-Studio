"""Session tokens (ADR 0003, section 3; ADR 0006, section 7).

A token is ``ist1.<id>.<secret>``. The id names it and may be logged. The secret is random,
and besides this process's memory it is in one place, the token's own file. What the
service knows of a token is in memory only, so a token dies with the service that made
it. It says nothing of what its session may do: that is read at every call, and to revoke
a token is to forget it here.

The file is owner-only, under ``run/sessions/`` of the data directory, and only its path
is passed on. It is two lines: ``1``, the version of this format, then a JSON object with
``url``, the service's address, and ``token``; or with ``closed``, true, for an external
session whose project this service no longer serves. An external session's file has one
name, ``external-<session>.token``, so that a host's configuration stays valid. Any other
is named ``<process ID>-<token id>.token``, by the launch that wrote it.
"""

import asyncio
import hashlib
import hmac
import json
import logging
import os
import re
import secrets
import threading
import time
from collections.abc import Callable, Iterable, Iterator
from contextlib import contextmanager, suppress
from dataclasses import dataclass, field
from pathlib import Path

from pydantic import SecretStr

from isd_agent_bridge.host import MintedToken
from isd_studio import safeguards, service_secret
from isd_studio.policy.model import Snapshot
from isd_workspace_protocol import Actor, ResourceRef
from isd_workspace_protocol.refs import read_ref

__all__ = ["LIFETIME", "TOKEN_ID_HEADER", "Holder", "TokenService", "holder_proof"]
_LOG = logging.getLogger(__name__)

LIFETIME = 15 * 60.0
"""Seconds that an internal session's token lives from when it was made or last renewed.
An external session's token is not renewed and lives as long as its service serves it."""
PROOF_CONTEXT = b"isd-studio token proof v1\x00"
TOKEN_ID_HEADER = "X-ISD-Studio-Token-Id"
"""On ``/health`` beside a challenge: the id of the token whose holder wants the proof."""
_TOKEN = re.compile(r"ist1\.([0-9a-f]{16})\.([0-9a-f]{64})")
_SESSION = re.compile(r"[A-Za-z0-9_-]{1,64}")  # it is part of a file's name
_OF_A_LAUNCH = re.compile(r"([1-9][0-9]{0,9})-[0-9a-f]{16}\.token")
_TEMPORARY = re.compile(r"\.token-[0-9a-f]{16}\.tmp")
_TEMPORARY_AGE = 60  # seconds after which a temporary file is a crash's leftover
_FOLDER = "sessions"
_CLOSED = b'1\n{"closed": true}\n'


@dataclass(frozen=True)
class Holder:
    """Who a live token says is asking."""

    id: str
    session: str
    project: str
    """Its UUID."""
    external: bool
    """Made for a host outside Studio, where nobody can be waited for."""

    @property
    def actor(self) -> Actor:
        return Actor(kind="agent", session=self.session)


@dataclass
class _Token:
    holder: Holder
    # out of the repr, with ``content``: the first proves the service to a holder
    digest: bytes = field(repr=False)  # the secret's SHA-256
    forgets: int  # how often the project had been forgotten when it was made
    expires: float | None
    name: str  # of its file
    content: bytes = field(repr=False)  # what was written there: it holds the token


def external_file(session_id: str) -> Path:
    """Where the token of an external session is written, by whichever service owns its
    project: the path that the person gives the outside program."""
    return (service_secret.run_directory() / _FOLDER / _external(session_id)).absolute()


def _external(session_id: str) -> str:
    if not _SESSION.fullmatch(session_id):  # it is part of a file's name
        raise ValueError("A session ID has letters, digits, '_' and '-' only.")
    return f"external-{session_id}.token"


def holder_proof(token: str, challenge: str) -> str:
    """What a holder expects of the service on ``/health`` before it sends ``token``."""
    return _proof(_digest(token.rpartition(".")[2]), challenge)


def _digest(secret: str) -> bytes:
    return hashlib.sha256(secret.encode("ascii")).digest()


def _proof(digest: bytes, challenge: str) -> str:
    message = PROOF_CONTEXT + challenge.encode("ascii")
    return hmac.new(digest, message, hashlib.sha256).hexdigest()


class TokenService:
    """The session tokens of one run of the service, and their files.

    It is the bridge's ``SessionTokens`` (ADR 0002, section 1). ``url`` is the service's
    address and ``snapshot`` gives the settings in which a session is looked up.
    ``forgets`` says how often the project of a UUID has been forgotten, or None where the
    registry does not hold it as registered. Every method may be called from any thread.
    """

    def __init__(
        self,
        url: str,
        snapshot: Callable[[], Snapshot],
        forgets: Callable[[str], int | None],
        *,
        # monotonic, which on macOS and Linux stands still while the computer sleeps, so
        # that a token does not lapse because the bridge could not renew it then. Python
        # 3.11 on Windows counts that time: a PC that slept past LIFETIME wakes with its
        # internal tokens lapsed, and their sessions are refused until new ones are made
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._url = url
        self._snapshot = snapshot
        self._forgets = forgets
        self._clock = clock
        self._lock = threading.RLock()
        self._tokens: dict[str, _Token] = {}  # by id
        self._closed = False

    async def mint(self, session_id: str, project: ResourceRef) -> MintedToken:
        """A token for an internal session, which ends any it had."""
        uuid = read_ref(project.uri).project
        if uuid is None:
            raise ValueError("A session's token names a project.")
        return await asyncio.to_thread(self._make, session_id, uuid, external=False)

    async def renew(self, session_id: str) -> None:
        """Give the session's token another :data:`LIFETIME`. Raises ``LookupError``
        where it has none that is live: one that lapsed stays dead."""
        await asyncio.to_thread(self._renew, session_id)

    async def revoke(self, session_id: str) -> None:
        """The session has ended or was revoked: its token and its file are gone."""
        await asyncio.to_thread(self.end, session_id)

    def end(self, session_id: str) -> None:
        """:meth:`revoke`, for a caller that is already in a worker thread."""
        self._end(self._of(session=session_id))

    def serve_external(self, session_id: str, project: str) -> MintedToken:
        """Write a new token for an external session at its own path, for the service
        that owns ``project``, a UUID. The file is replaced, never deleted first."""
        _external(session_id)
        return self._make(session_id, project, external=True)

    def discard_external(self, session_id: str) -> None:
        """An external session was revoked, and this service owns its project: its
        token here is dead and the file at its path goes, whoever wrote it."""
        self.end(session_id)
        with self._folder() as folder:
            folder.remove(_external(session_id))

    def serves(self, session_id: str) -> bool:
        """Whether this run has a token of the session that it has not ended."""
        return bool(self._of(session=session_id))

    def check(self, token: str) -> Holder | None:
        """Who sends ``token``, or None where it is not a live token of this service."""
        held = self._matching(token)
        return None if held is None else self._live(held)

    def stands(self, holder: Holder) -> bool:
        """Whether the token that ``holder`` came with is still live, for a request that
        is still being answered. What would refuse it at the door ends it here too."""
        held = self._held(holder)
        return held is not None and self._live(held) is not None

    def waits(self, holder: Holder) -> bool:
        """Whether the token of ``holder`` is refused only because the settings of its
        project cannot be read."""
        held = self._held(holder)
        return held is not None and self._unread(held)

    def _held(self, holder: Holder) -> _Token | None:
        with self._lock:
            held = self._tokens.get(holder.id)
        return held if held is not None and held.holder == holder else None

    def unread(self, token: str) -> Holder | None:
        """Its holder where ``token`` is this service's and is refused only because the
        settings of its project cannot be read, so that the holder can be told so. It
        opens nothing."""
        held = self._matching(token)
        return held.holder if held is not None and self._unread(held) else None

    def proof(self, token_id: str, challenge: str) -> str | None:
        """Shows the holder of a token that is live, or waits for settings that cannot
        be read, that this service knows it; None for any other id."""
        with self._lock:
            held = self._tokens.get(token_id)
        if held is None or not (self._live(held) or self._unread(held)):
            return None
        return _proof(held.digest, challenge)

    def close_project(self, project: str) -> None:
        """The project was closed here or forgotten, or its settings were started again:
        its tokens are dead, and the file of an external session says that it is
        closed."""
        self._end(self._of(project=project), closing=True)

    def close(self) -> None:
        """The service stops: every token is dead, and none is made after this."""
        with self._lock:
            self._closed = True
            self._end(self._of(), closing=True)

    def sweep(self) -> None:
        """Remove what launches that have ended left behind, by the check that the
        service record's own sweep uses: never another running service's file, and never
        an external session's."""
        with self._folder() as folder:
            now = time.time()
            for name in folder.names():
                # what cannot be removed stays: a clear-out does not stop a start
                with suppress(OSError, OverflowError):
                    if _TEMPORARY.fullmatch(name):
                        if now - folder.modified(name) > _TEMPORARY_AGE:
                            folder.remove(name)
                    elif (found := _OF_A_LAUNCH.fullmatch(name)) and (
                        not service_secret.process_alive(int(found[1]))
                    ):
                        folder.remove(name)

    # -- within

    def _matching(self, token: str) -> _Token | None:
        """What is held of ``token``, where its secret is right."""
        found = _TOKEN.fullmatch(token)
        if found is None:
            return None
        token_id, secret = found.groups()
        with self._lock:
            held = self._tokens.get(token_id)
        # the secret first: who only knows an id learns and changes nothing
        if held is None or not hmac.compare_digest(_digest(secret), held.digest):
            return None
        return held

    def _unread(self, token: _Token) -> bool:
        """Whether ``token`` would be asked about settings that cannot be read: not
        lapsed, its project not forgotten since, and that project's file unreadable."""
        holder = token.holder
        if token.expires is not None and self._clock() >= token.expires:
            return False
        if self._forgets(holder.project) != token.forgets:
            return False
        return holder.project in self._snapshot().unreadable

    def _make(self, session_id: str, project: str, *, external: bool) -> MintedToken:
        forgets = self._forgets(project)
        if forgets is None:
            raise LookupError("The registry does not hold this project.")
        token_id, secret = secrets.token_hex(8), secrets.token_hex(32)
        token = f"ist1.{token_id}.{secret}"
        safeguards.SECRETS.add(token, secret)  # before it is anywhere
        written = json.dumps({"url": self._url, "token": token}).encode("ascii")
        launch = f"{os.getpid()}-{token_id}"
        name = _external(session_id) if external else f"{launch}.token"
        made = _Token(
            Holder(token_id, session_id, project, external),
            _digest(secret),
            forgets,
            None if external else self._clock() + LIFETIME,
            name,
            b"1\n" + written + b"\n",
        )
        with self._lock:
            if self._closed:
                raise RuntimeError("The service is stopping.")
            self._end(self._lapsed())
            with self._folder() as folder:
                _put(folder, made.name, made.content)
                for old in self._of(session=session_id):
                    del self._tokens[old.holder.id]
                    if old.name != made.name:
                        folder.remove(old.name)
            self._tokens[token_id] = made
        # a host, and a server in another working directory, read it by this path
        path = (service_secret.run_directory() / _FOLDER / name).absolute()
        return MintedToken(SecretStr(token), path)

    def _renew(self, session_id: str) -> None:
        with self._lock:
            self._end(self._lapsed())
            held = [
                t
                for t in self._of(session=session_id)
                # one that waits for its settings is kept, so that its holder is told why
                if self._live(t) or self._unread(t)
            ]
            if not held:
                raise LookupError("This session has no token to renew.")
            for token in held:
                if token.expires is not None:
                    token.expires = self._clock() + LIFETIME

    def _live(self, token: _Token) -> Holder | None:
        """Its holder while it stands for an open session of a project that was not
        forgotten since it was made."""
        holder = token.holder
        if token.expires is not None and self._clock() >= token.expires:
            self._end([token])
            return None
        if self._forgets(holder.project) != token.forgets:
            self._end([token], closing=True)
            return None
        snapshot = self._snapshot()
        session = snapshot.sessions.get(holder.session)
        if session is None and holder.external:  # revoked, perhaps in another service
            # not where the settings cannot be read: the token is refused and kept
            if holder.project not in snapshot.unreadable:
                self._end([token])
            return None
        if session is None or session.closed or session.project != holder.project:
            return None
        return holder

    def _of(
        self, session: str | None = None, project: str | None = None
    ) -> list[_Token]:
        with self._lock:
            return [
                token
                for token in self._tokens.values()
                if session in (None, token.holder.session)
                and project in (None, token.holder.project)
            ]

    def _lapsed(self) -> list[_Token]:
        now = self._clock()
        return [t for t in self._of() if t.expires is not None and now >= t.expires]

    def _end(self, tokens: Iterable[_Token], *, closing: bool = False) -> None:
        """Forget ``tokens`` and see to their files. ``closing``: an external session
        stays, so its file says that it is closed instead of going away."""
        with self._lock:
            # forgotten first: a token is dead even where its file cannot be reached
            ended = [
                token
                for token in list(tokens)
                if self._tokens.pop(token.holder.id, None) is not None
            ]
            if not ended:
                return  # none, or another thread was first
            self._see_to_files(ended, closing)

    def _see_to_files(self, ended: list[_Token], closing: bool) -> None:
        with self._folder() as folder:
            for token in ended:
                try:  # one file that cannot be reached keeps none of the others
                    if not token.holder.external:
                        folder.remove(token.name)
                    elif not closing:
                        folder.remove_if(token.name, token.content)
                    elif folder.read(token.name) == token.content:  # not another's
                        _put(folder, token.name, _CLOSED)
                except OSError:
                    _LOG.warning("The file of token %s was left.", token.holder.id)

    @contextmanager
    def _folder(
        self,
    ) -> Iterator["service_secret._PosixFolder | service_secret._WindowsFolder"]:
        folder = service_secret.private_folder(_FOLDER)
        try:
            yield folder
        finally:
            folder.close()


def _put(
    folder: "service_secret._PosixFolder | service_secret._WindowsFolder",
    name: str,
    content: bytes,
) -> None:
    """Write ``name`` whole or not at all, owner-only from its first byte."""
    temporary = f".token-{secrets.token_hex(8)}.tmp"
    folder.create(temporary, content)
    try:
        folder.replace(temporary, name)
    except BaseException:
        folder.remove(temporary)
        raise
