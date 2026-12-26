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
from collections.abc import Callable, Iterator

from isd_studio.workspace.store import ProjectStore

__all__ = ["LOOK_SECONDS", "ChangeFeed", "Waiter"]

LOOK_SECONDS = 1.0
"""How often a waiter looks at a store that another service writes."""


class Waiter:
    """One client's wait. It is made and used in the service's loop; :meth:`wake` may be
    called from any thread."""

    def __init__(self) -> None:
        self._loop = asyncio.get_running_loop()
        self._woken = asyncio.Event()
        self._deafen: Callable[[], None] | None = None
        self._looks = False

    def listen(self, store: ProjectStore) -> None:
        """Hear the changes of ``store`` from now on, and of no store listened to before."""
        self.deafen()
        self._deafen = store.listen(self.wake)
        self._looks = store.read_only_reason is not None

    def deafen(self) -> None:
        if self._deafen is not None:
            self._deafen()
            self._deafen = None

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
    def waiter(self) -> Iterator[Waiter]:
        waiter = Waiter()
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
