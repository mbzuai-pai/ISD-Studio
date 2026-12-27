"""Waiting for a project's changes (ADR 0003, section 4).

A client that waits takes no thread: a :class:`Waiter` is an event of the service's loop,
which the project's store sets from the thread that commits. A waiter listens before its
caller reads the store, so that a commit between the two is never missed: the commit is
either in what was read, or it has set the event. A service that only reads a project hears
nothing of the commits of the service that owns it, so its waiters also wake once a second
to look. :meth:`ChangeFeed.close` ends every wait, which a service that stops does before
it waits for its requests.
"""

import asyncio
import contextlib
import threading
from collections import deque
from collections.abc import Callable, Iterator

from isd_studio.workspace.store import ProjectStore
from isd_workspace_protocol.state import Signal

__all__ = ["LOOK_SECONDS", "SIGNALS_KEPT", "ChangeFeed", "Waiter"]

LOOK_SECONDS = 1.0
"""How often a waiter looks at a store that another service writes."""

SIGNALS_KEPT = 100
"""How many signals wait for a client that does not take them. Past it the oldest are
dropped; signals may be lost, and the state never is."""


class Waiter:
    """One client's wait. It is made and used in the service's loop; :meth:`wake` may be
    called from any thread."""

    def __init__(self, *, hears: bool = False) -> None:
        self._loop = asyncio.get_running_loop()
        self._woken = asyncio.Event()
        self._stops: list[Callable[[], None]] = []
        self._looks = False
        self._signals: deque[Signal] | None = (
            deque(maxlen=SIGNALS_KEPT) if hears else None
        )

    def listen(self, store: ProjectStore) -> None:
        """Hear the changes of ``store`` from now on, and of no store listened to before."""
        self.deafen()
        self._stops = [store.listen(self.wake)]
        if self._signals is not None:
            self._stops.append(store.hear(self._hear))
        self._looks = store.read_only_reason is not None

    def deafen(self) -> None:
        while self._stops:
            self._stops.pop()()

    def _hear(self, signal: Signal) -> None:
        assert self._signals is not None
        self._signals.append(signal)
        self.wake()

    def take(self) -> list[Signal]:
        """The signals heard since the last call, oldest first."""
        taken = []
        while self._signals:
            taken.append(self._signals.popleft())
        return taken

    def wake(self) -> None:
        with contextlib.suppress(RuntimeError):  # the loop has closed: nobody waits
            self._loop.call_soon_threadsafe(self._woken.set)

    def clear(self) -> None:
        """Call this before reading: what happens from here on ends the next sleep."""
        self._woken.clear()

    async def sleep(self, seconds: float) -> None:
        """Until woken, or for ``seconds``; shorter for a store that has to be looked at."""
        if self._looks:
            seconds = min(seconds, LOOK_SECONDS)
        with contextlib.suppress(TimeoutError):
            await asyncio.wait_for(self._woken.wait(), seconds)


class ChangeFeed:
    """Every wait of one run of the service."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._waiters: set[Waiter] = set()
        self._closed = False

    @property
    def closed(self) -> bool:
        """Whether the service is stopping, so that no wait starts."""
        return self._closed

    @property
    def waiting(self) -> int:
        """How many clients wait at this moment."""
        with self._lock:
            return len(self._waiters)

    @contextlib.contextmanager
    def waiter(self, *, hears: bool = False) -> Iterator[Waiter]:
        """``hears``: whether this client is sent the project's signals."""
        waiter = Waiter(hears=hears)
        with self._lock:
            self._waiters.add(waiter)
        try:
            yield waiter
        finally:
            waiter.deafen()
            with self._lock:
                self._waiters.discard(waiter)

    def wake_all(self) -> None:
        """Have every waiter look again, from any thread. Whoever changes what a client may
        see calls this, so that open streams take it up at once (ADR 0006, section 8)."""
        with self._lock:
            waiters = tuple(self._waiters)
        for waiter in waiters:
            waiter.wake()

    def close(self) -> None:
        """End every wait, now and from now on. From any thread."""
        with self._lock:
            self._closed = True
        self.wake_all()
