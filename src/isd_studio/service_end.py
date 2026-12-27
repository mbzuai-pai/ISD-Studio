"""How the service ends.

The desktop asks for the end by closing the service's input, anyone else by a signal.
The server then stops and the running work with it. From that moment the process has
LIMIT seconds, whatever hangs, and then about LAST_LINE to say why it ends. A second
signal ends it at once. Before the process is ended in either of these two ways, the
programs that its jobs and predictions are running are killed.
"""

import os
import signal
import sys
import threading
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from queue import SimpleQueue
from types import FrameType
from typing import Any

import uvicorn

# The desktop shell kills its service 10 seconds after closing its input, and a service
# killed that way leaves the programs it started running: it ends itself before that.
LIMIT = 8.0
# How long the end then waits for its last line to be written. On a busy machine the
# thread that writes it can be late, and a pipe that nobody reads never takes it.
LAST_LINE = 1.0
# A launcher can pass on a Ctrl+C that the terminal also sent here, as the one-file
# program of the package does: signals this close together are one.
TOGETHER = 0.3
# When this process will be ended (``time.monotonic``), once its end has been asked for.
_ends_at: float | None = None
# The signals that uvicorn would otherwise take for itself while it serves.
SIGNALS: tuple[int, ...] = (signal.SIGINT, signal.SIGTERM)
if sys.platform == "win32":
    SIGNALS += (signal.SIGBREAK,)


class Ending:
    """The end of one service; `stop` ends its work and `kill` cannot wait for that."""

    def __init__(
        self,
        service: uvicorn.Server,
        stop: Callable[[], None],
        kill: Callable[[], None],
    ) -> None:
        self.service = service
        self._stop = stop
        self._kill = kill
        self._signal: int | None = None  # the first one received
        self._since = 0.0  # and when
        self._owns_process = False
        # A signal handler may put into this queue while the thread it interrupted
        # does; an Event could deadlock there.
        self._asked: SimpleQueue[None] = SimpleQueue()
        # Started here, because a signal handler must not start a thread.
        threading.Thread(target=self._watch, daemon=True).start()

    def ask(self) -> None:
        """Ask for the end. Safe in any thread and in a signal handler."""
        self.service.should_exit = True
        self._asked.put(None)

    def _watch(self) -> None:
        self._asked.get()
        if self._owns_process:
            global _ends_at
            _ends_at = time.monotonic() + LIMIT
        # On a thread of its own, so that a hang there does not hold up the limit.
        threading.Thread(target=self._stop, daemon=True).start()
        time.sleep(LIMIT)
        if self._owns_process:
            try:
                self._kill()
                _say(b"ISD Studio did not stop in time and has been ended.\n")
            finally:
                os._exit(1 if self._signal is None else 128 + self._signal)

    def _signalled(self, sig: int, frame: FrameType | None) -> None:
        if self._signal is not None:
            if time.monotonic() - self._since < TOGETHER:
                return
            self._kill()
            signal.signal(sig, signal.SIG_DFL)
            signal.raise_signal(sig)
        self._since = time.monotonic()
        self._signal = sig
        self.ask()

    @contextmanager
    def signals(self, ends_process: bool) -> Iterator[None]:
        """Take the signals that end the service while the caller holds it, then raise
        the first again, so that the process ends as that signal ends it.

        Only the main thread can take signals. A service held by another thread is not
        this process's to end: it gets no handler and no limit. The limit is only for
        a caller that ends the process with the service (``ends_process``), for it goes
        on counting after the service has stopped.
        """
        if threading.current_thread() is not threading.main_thread():
            yield
            return
        self._owns_process = ends_process
        previous: dict[int, Any] = {
            number: signal.signal(number, self._signalled) for number in SIGNALS
        }
        # What uvicorn installs for itself while it serves.
        self.service.handle_exit = self._signalled  # type: ignore[method-assign]
        try:
            yield
        finally:
            for number, handler in previous.items():
                signal.signal(number, handler)
            if self._signal is not None:
                _raise_again(self._signal, previous[self._signal])


def ends_at() -> float | None:
    """When the process will be ended whatever it is doing (``time.monotonic``), or None
    where nothing has asked for its end."""
    return _ends_at


def _say(line: bytes) -> None:
    """One line to stderr, which the end waits for no longer than LAST_LINE. Not through
    print or logging, whose lock what hangs may hold, and on a thread of its own, since a
    pipe that nobody reads blocks whoever writes to it."""
    writer = threading.Thread(target=os.write, args=(2, line), daemon=True)
    writer.start()
    writer.join(LAST_LINE)


def _raise_again(number: int, previous: Any) -> None:
    if previous is signal.default_int_handler:
        # KeyboardInterrupt, as before; another signal meanwhile ends the process at once.
        signal.signal(number, signal.SIG_DFL)
        raise KeyboardInterrupt
    signal.raise_signal(number)
