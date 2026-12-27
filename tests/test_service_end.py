"""The service ends on a signal, or when the desktop closes its input: cleanly, and in
bounded time whatever hangs.

Every service here is a process of its own. What it runs are stand-ins: programs that
listen on a port and wait, started the way the service starts a prediction and the way
a job starts its own.
"""

import os
import signal
import socket
import subprocess
import sys
import time
from collections.abc import Iterator
from concurrent.futures import Future, ThreadPoolExecutor
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path

import pytest
from test_service_secret import bearer, call, free_port

from isd_studio import service_secret

pytestmark = pytest.mark.skipif(
    os.name == "nt", reason="these signals cannot be sent to a process on Windows"
)

END_SIGNALS = [signal.SIGINT, signal.SIGTERM]
# A failing run of a test here can abort the service. `_exit` as the handler of SIGABRT
# ends it there, with the signal's number as status, so that a Mac writes no crash report.
NO_CRASH_REPORT = """
import ctypes, signal
libc = ctypes.CDLL(None)
libc.signal.argtypes = [ctypes.c_int, ctypes.c_void_p]
libc.signal(signal.SIGABRT, ctypes.cast(libc._exit, ctypes.c_void_p))
"""
# A program the service starts: it listens, writes where, and waits.
PROGRAM = """
import os, socket, time
listener = socket.socket()
listener.bind(("127.0.0.1", 0))
listener.listen()
with open(PORT_FILE + ".new", "w") as stream:
    stream.write(str(listener.getsockname()[1]))
os.replace(PORT_FILE + ".new", PORT_FILE)
# Accept every probe: once its queue is full, a listener refuses like one that is gone.
end = time.monotonic() + 60
while time.monotonic() < end:
    listener.settimeout(max(0.1, end - time.monotonic()))
    try:
        listener.accept()[0].close()
    except TimeoutError:
        pass
"""


def stand_ins(folder: Path) -> str:
    """Code that gives the service the stand-ins: a provider for predictions, a job
    that runs a program (`test.program`) and one that ignores cancelling (`test.deaf`)."""
    for name in ("prediction", "job"):
        port_file = str(folder / f"{name}.port")
        program = PROGRAM.replace("PORT_FILE", repr(port_file))
        (folder / f"{name}.py").write_text(program)
    return f"""
import sys, time
from pathlib import Path
from isd_studio import runtime, service_end
runtime.riboloop.ready = lambda root: True
runtime.riboloop.python_path = lambda root: Path(sys.executable)
runtime.riboloop.WORKER = Path({str(folder / "prediction.py")!r})
runtime.JOB_HANDLERS["test.program"] = lambda parameters, context: context.run_process(
    [sys.executable, {str(folder / "job.py")!r}]
)
runtime.JOB_HANDLERS["test.deaf"] = lambda parameters, context: (
    Path({str(folder / "deaf")!r}).write_text(""),
    time.sleep(60),
)
"""


def hang(folder: Path, function: str) -> str:
    """Code that makes `function` of the service never return, and says it was called."""
    return f"""
def hung(*arguments):
    Path({str(folder / "hung")!r}).write_text("")
    time.sleep(60)
{function} = hung
"""


@dataclass
class Running:
    process: "subprocess.Popen[str]"
    port: int
    secret: str
    log: Path

    def end(self, how: signal.Signals | str) -> None:
        if isinstance(how, signal.Signals):
            self.process.send_signal(how)
        else:
            assert how == "window" and self.process.stdin is not None
            self.process.stdin.close()

    def status(self, within: float) -> int:
        return self.process.wait(timeout=within)

    def recorded(self) -> bool:
        return service_secret.record_path(self.port).exists()


@contextmanager
def desktop(folder: Path, secret: str, code: str = "") -> Iterator[Running]:
    """The desktop's service, started as the shell starts it, its input held open."""
    script = (
        f"{NO_CRASH_REPORT}\n{code}\nfrom isd_studio import runtime\nruntime.main()"
    )
    log = folder / "service.log"
    with (
        log.open("w") as errors,
        subprocess.Popen(
            [sys.executable, "-c", script],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=errors,
            text=True,
        ) as process,
    ):
        assert process.stdin is not None and process.stdout is not None
        try:
            process.stdin.write(secret + "\n")
            process.stdin.flush()
            port = int(process.stdout.readline())
            answered(port, secret)
            yield Running(process, port, secret, log)
        finally:
            process.kill()


@contextmanager
def command_line(folder: Path, code: str = "") -> Iterator[Running]:
    """`isd-studio serve`, as a user starts it in a terminal."""
    port = free_port()
    log = folder / "service.log"
    script = f"{NO_CRASH_REPORT}\n{code}\nfrom isd_studio.cli import main\nmain()"
    with (
        log.open("w") as errors,
        subprocess.Popen(
            [sys.executable, "-c", script, "serve", "--port", str(port)],
            stdout=errors,
            stderr=errors,
            text=True,
            start_new_session=True,
        ) as process,
    ):
        try:
            deadline = time.monotonic() + 60
            while not service_secret.record_path(port).exists():
                assert process.poll() is None, log.read_text()
                assert time.monotonic() < deadline, log.read_text()
                time.sleep(0.05)
            secret = service_secret.read_secret(port)
            answered(port, secret)
            yield Running(process, port, secret, log)
        finally:
            process.kill()


def answered(port: int, secret: str) -> None:
    """Wait until the server answers: its own signal handling is then in place."""
    deadline = time.monotonic() + 30
    while True:
        try:
            assert call(port, "GET", "/status", bearer(secret))[0] == 200
            return
        except OSError:
            assert time.monotonic() < deadline
            time.sleep(0.05)


def wait_for(path: Path) -> str:
    deadline = time.monotonic() + 30
    while not path.exists():
        assert time.monotonic() < deadline, f"{path.name} was not written"
        time.sleep(0.025)
    return path.read_text()


def predict(
    running: Running, pool: ThreadPoolExecutor, folder: Path
) -> "tuple[int, Future[tuple[int, dict[str, str], bytes]]]":
    """Start a prediction; return its provider's port and the request still waiting."""
    pending = pool.submit(
        call,
        running.port,
        "POST",
        "/predictions",
        bearer(running.secret),
        {"sequence": "ACGU"},
    )
    port = int(wait_for(folder / "prediction.port"))
    assert not pending.done()
    return port, pending


def start_job(running: Running, operation: str) -> None:
    status, _, body = call(
        running.port,
        "POST",
        "/jobs",
        bearer(running.secret),
        {"operation": operation, "device": "cpu"},
    )
    assert status == 202, body


def stopped(port: int) -> bool:
    """Whether the program that listened on `port` is gone."""
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        with socket.socket() as probe:
            if probe.connect_ex(("127.0.0.1", port)) != 0:
                return True
        time.sleep(0.05)
    return False


@pytest.mark.parametrize("number", END_SIGNALS)
def test_a_signal_ends_the_desktop_service_and_removes_its_record(
    tmp_path: Path, launch_secret: str, number: signal.Signals
) -> None:
    with desktop(tmp_path, launch_secret) as running:
        assert running.recorded()
        running.end(number)
        assert running.status(within=30) == -number, running.log.read_text()
        assert not running.recorded()
    assert "Fatal Python error" not in running.log.read_text()


def test_one_ctrl_c_that_arrives_twice_is_one(tmp_path: Path) -> None:
    """A terminal sends it to the whole group, and the package's launcher passes it on."""
    with command_line(tmp_path) as running:
        running.end(signal.SIGINT)
        time.sleep(0.02)
        running.end(signal.SIGINT)
        assert running.status(within=30) == 130, running.log.read_text()
        assert not running.recorded()


@pytest.mark.parametrize("number", END_SIGNALS)
def test_a_signal_ends_the_command_line_service_and_removes_its_record(
    tmp_path: Path, number: signal.Signals
) -> None:
    with command_line(tmp_path) as running:
        running.end(number)
        # Ctrl+C ends the command with status 130, as it did.
        expected = 130 if number == signal.SIGINT else -number
        assert running.status(within=30) == expected, running.log.read_text()
        assert not running.recorded()


def test_a_signal_before_the_server_takes_over_still_ends_the_service(
    tmp_path: Path,
) -> None:
    """The record is written and uvicorn has installed nothing yet."""
    port = free_port()
    code = (
        "import signal\n"
        "from isd_studio import runtime\n"
        "runtime.serve(runtime.server(log_config=None), "
        f"{port}, 'a' * 64, lambda port: signal.raise_signal(signal.SIGTERM))\n"
        "print('not ended by the signal')\n"
    )
    done = subprocess.run(
        [sys.executable, "-c", code],
        capture_output=True,
        check=False,
        text=True,
        timeout=60,
    )
    assert done.returncode == -signal.SIGTERM, done.stderr
    assert not done.stdout
    assert not service_secret.record_path(port).exists()


@pytest.mark.parametrize("number", END_SIGNALS)
@pytest.mark.parametrize("kind", ["desktop", "command line"])
def test_a_signal_stops_the_running_prediction(
    tmp_path: Path, launch_secret: str, kind: str, number: signal.Signals
) -> None:
    code = stand_ins(tmp_path)
    service = (
        desktop(tmp_path, launch_secret, code)
        if kind == "desktop"
        else command_line(tmp_path, code)
    )
    with ThreadPoolExecutor(1) as pool, service as running:
        provider, pending = predict(running, pool, tmp_path)
        running.end(number)
        # Well before the provider, which waits a minute, could finish by itself.
        running.status(within=20)
        assert stopped(provider)
        assert not running.recorded()
        # Stopped as the end was asked for, so the request was still answered.
        assert pending.result(timeout=10)[0] == 502


def test_the_prediction_is_stopped_before_the_signal_is_raised_again(
    tmp_path: Path, launch_secret: str
) -> None:
    """The stop that was asked for runs on a thread of its own, which the signal would
    end with the process: here that thread never gets as far as the provider."""
    code = (
        stand_ins(tmp_path)
        + """
import threading
stop_predictions = runtime.riboloop.stop_predictions
def late():
    if threading.current_thread() is not threading.main_thread():
        time.sleep(60)
    stop_predictions()
runtime.riboloop.stop_predictions = late
"""
    )
    with (
        ThreadPoolExecutor(1) as pool,
        desktop(tmp_path, launch_secret, code) as running,
    ):
        provider, _ = predict(running, pool, tmp_path)
        running.end(signal.SIGTERM)
        assert running.status(within=30) == -signal.SIGTERM, running.log.read_text()
        assert stopped(provider)


def test_a_server_that_stops_by_itself_still_stops_the_prediction(
    tmp_path: Path, launch_secret: str
) -> None:
    """Neither a signal nor the closing of the window: the run of the server just ends,
    with the desktop's input still open."""
    code = (
        stand_ins(tmp_path)
        + f"""
import threading
serve = runtime.serve
def serving(service, *arguments, **options):
    def watch():
        while not Path({str(tmp_path / "stop")!r}).exists():
            time.sleep(0.05)
        service.should_exit = True
    threading.Thread(target=watch, daemon=True).start()
    serve(service, *arguments, **options)
runtime.serve = serving
"""
    )
    with (
        ThreadPoolExecutor(1) as pool,
        desktop(tmp_path, launch_secret, code) as running,
    ):
        provider, _ = predict(running, pool, tmp_path)
        (tmp_path / "stop").write_text("")
        assert running.status(within=30) == 0, running.log.read_text()
        assert stopped(provider)
        assert not running.recorded()


@pytest.mark.parametrize("how", ["window", *END_SIGNALS])
def test_a_clean_up_that_hangs_does_not_keep_the_service_up(
    tmp_path: Path, launch_secret: str, how: signal.Signals | str
) -> None:
    """Neither way of stopping the work returns: the limit ends the service, and the
    programs it started are killed."""
    code = (
        stand_ins(tmp_path)
        + hang(tmp_path, "runtime.riboloop.stop_predictions")
        + hang(tmp_path, "runtime.Jobs.close")
        + "service_end.LIMIT = 2.0\n"
    )
    with (
        ThreadPoolExecutor(1) as pool,
        desktop(tmp_path, launch_secret, code) as running,
    ):
        start_job(running, "test.program")
        job = int(wait_for(tmp_path / "job.port"))
        provider, _ = predict(running, pool, tmp_path)
        running.end(how)
        status = running.status(within=30)
        expected = 128 + how if isinstance(how, signal.Signals) else 1
        assert status == expected, running.log.read_text()
        assert stopped(provider) and stopped(job)
    assert "did not stop in time" in running.log.read_text()


def test_a_slow_machine_does_not_lose_what_is_said_at_the_limit(
    tmp_path: Path, launch_secret: str
) -> None:
    """It is written by a thread that a busy machine may start late."""
    code = (
        stand_ins(tmp_path)
        + hang(tmp_path, "runtime.riboloop.stop_predictions")
        + """
import os
write = os.write
def late(number, data):
    if number == 2:
        time.sleep(0.5)
    return write(number, data)
os.write = late
service_end.LIMIT = 2.0
"""
    )
    with desktop(tmp_path, launch_secret, code) as running:
        running.end("window")
        assert running.status(within=30) == 1, running.log.read_text()
    assert "did not stop in time" in running.log.read_text()


def test_the_limit_holds_for_the_command_line_service_too(tmp_path: Path) -> None:
    code = (
        stand_ins(tmp_path)
        + hang(tmp_path, "runtime.riboloop.stop_predictions")
        + "service_end.LIMIT = 2.0\n"
    )
    with command_line(tmp_path, code) as running:
        running.end(signal.SIGTERM)
        status = running.status(within=30)
        assert status == 128 + signal.SIGTERM, running.log.read_text()


@pytest.mark.parametrize(
    "broken",
    [
        # what is said at the limit goes into a pipe that is full and that nobody reads
        """
def stuck(*arguments):
    import os
    read_end, write_end = os.pipe()
    os.set_blocking(write_end, False)
    for size in (65536, 4096, 1):
        try:
            while True:
                os.write(write_end, b"x" * size)
        except BlockingIOError:
            pass
    os.set_blocking(write_end, True)
    os.dup2(write_end, 2)
    time.sleep(60)
runtime.riboloop.stop_predictions = stuck
""",
        # killing what runs fails
        """
runtime.riboloop.stop_predictions = lambda: time.sleep(60)
runtime.riboloop.kill_predictions = lambda: 1 / 0
""",
    ],
    ids=["nobody reads stderr", "the kill fails"],
)
def test_the_limit_ends_the_service_whatever_happens_as_it_does(
    tmp_path: Path, launch_secret: str, broken: str
) -> None:
    code = stand_ins(tmp_path) + broken + "service_end.LIMIT = 2.0\n"
    with desktop(tmp_path, launch_secret, code) as running:
        running.end("window")
        assert running.status(within=30) == 1, running.log.read_text()


def test_a_job_that_ignores_cancelling_does_not_keep_the_service_up(
    tmp_path: Path, launch_secret: str
) -> None:
    code = stand_ins(tmp_path) + "service_end.LIMIT = 2.0\n"
    with desktop(tmp_path, launch_secret, code) as running:
        start_job(running, "test.deaf")
        wait_for(tmp_path / "deaf")
        running.end("window")
        assert running.status(within=30) == 1, running.log.read_text()


@pytest.mark.parametrize("second", END_SIGNALS)
@pytest.mark.parametrize("first", ["window", *END_SIGNALS])
def test_a_second_signal_ends_the_service_at_once(
    tmp_path: Path,
    launch_secret: str,
    first: signal.Signals | str,
    second: signal.Signals,
) -> None:
    # After the closing of the window, a first signal only says how to end.
    signals = [second, second] if first == "window" else [second]
    code = (
        stand_ins(tmp_path)
        + hang(tmp_path, "runtime.riboloop.stop_predictions")
        + hang(tmp_path, "runtime.Jobs.close")
        + "service_end.LIMIT = 600.0\n"
    )
    with (
        ThreadPoolExecutor(1) as pool,
        desktop(tmp_path, launch_secret, code) as running,
    ):
        start_job(running, "test.program")
        job = int(wait_for(tmp_path / "job.port"))
        provider, _ = predict(running, pool, tmp_path)
        running.end(first)
        wait_for(tmp_path / "hung")
        for number in signals:
            time.sleep(0.5)  # two of one signal at once would arrive as one
            assert running.process.poll() is None, running.log.read_text()
            running.end(number)
        assert running.status(within=30) == -signals[-1], running.log.read_text()
        assert stopped(provider) and stopped(job)


@pytest.mark.parametrize("second", END_SIGNALS)
def test_a_second_signal_is_heard_while_the_end_waits_for_a_job(
    tmp_path: Path, launch_secret: str, second: signal.Signals
) -> None:
    """The main thread waits for the job's thread, inside the server's own shutdown."""
    code = stand_ins(tmp_path) + "service_end.LIMIT = 600.0\n"
    with desktop(tmp_path, launch_secret, code) as running:
        start_job(running, "test.deaf")
        wait_for(tmp_path / "deaf")
        running.end(second)
        time.sleep(2)  # past the server's shutdown, into the wait for the job
        assert running.process.poll() is None, running.log.read_text()
        running.end(second)
        assert running.status(within=30) == -second, running.log.read_text()


def test_a_service_held_by_another_thread_takes_no_signal_and_ends_no_process(
    tmp_path: Path,
) -> None:
    code = """
import signal, threading, time
from isd_studio import runtime, service_end
service_end.LIMIT = 0.2
server = runtime.server(log_config=None)
seen = []

def ready(port):
    seen.append(signal.getsignal(signal.SIGTERM) is signal.SIG_DFL)
    server.should_exit = True

thread = threading.Thread(target=runtime.serve, args=(server, 0, "a" * 64, ready))
thread.start()
thread.join()
time.sleep(1)  # several times the limit
print("alive", seen)
"""
    done = subprocess.run(
        [sys.executable, "-c", code],
        capture_output=True,
        check=False,
        text=True,
        timeout=60,
    )
    assert done.returncode == 0, done.stderr
    assert done.stdout.split() == ["alive", "[True]"], done.stderr


def test_a_program_that_serves_and_goes_on_is_not_ended() -> None:
    code = """
import time
from isd_studio import runtime, service_end
service_end.LIMIT = 0.2
server = runtime.server(log_config=None)

def ready(port):
    server.should_exit = True

runtime.serve(server, 0, "a" * 64, ready)
time.sleep(1)  # several times the limit
print("alive")
"""
    done = subprocess.run(
        [sys.executable, "-c", code],
        capture_output=True,
        check=False,
        text=True,
        timeout=60,
    )
    assert (done.returncode, done.stdout.split()) == (0, ["alive"]), done.stderr
