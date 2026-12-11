"""A stand-in for a runtime, for the tests of the process layer. It is a script, not a test.

It does what the layer cares about in Codex's app-server and nothing else:

* it reads lines from its input and answers each, so pipes can be tested;
* with ``--command`` it starts a "command" in a session of its own, as Codex does, and
  tells which process that is;
* when its input closes or it gets ``SIGTERM`` it ends its command and exits, as Codex
  does when asked to stop (ADR 0002, section 3);
* flags make it worse than that: ``--ignore-eof``, ``--ignore-term``, ``--leave-command``,
  ``--note-term FILE`` (``SIGTERM`` writes FILE and the runtime carries on);
* flags give it processes the layer must reach: ``--child FILE`` (a child in the
  runtime's own group; on ``SIGTERM`` it writes FILE and exits, or with
  ``--child-ignore-term`` it ignores it), ``--command-tree`` (the
  command is a group leader that starts a member in its own group and exits, so the group
  outlives its leader) and ``--hold-stdout`` (a child, in a session of its own, that keeps
  the runtime's standard output open);
* with ``FAKE_RUNTIME_STACKS`` set in its environment it writes where each of its threads is
  to that file every second, so that a test can tell where a runtime that did not end is stuck;
* the word ``pdeathsig`` asks it for its parent-death signal, which it reads from the
  kernel (``PR_GET_PDEATHSIG``, Linux).

The ``ready`` line names every process it started, in ``processes``, by what it is for.

No test starts a real ``codex`` or ``claude``.
"""

import json
import os
import signal
import subprocess
import sys
import time

ARGV = sys.argv[1:]
ARGS = set(ARGV)
COMMAND: subprocess.Popen[bytes] | None = None
# a command that ends by itself in the end, so that a test that fails leaves nothing behind
COMMAND_CODE = "import time; time.sleep(90)"
# a command that is a group leader which starts a member of its own group and exits
TREE_CODE = (
    "import subprocess, sys\n"
    "member = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(90)'])\n"
    "print(member.pid, flush=True)\n"
)
# a child that notes the SIGTERM it was sent in a file and exits, or ignores it
CHILD_CODE = (
    "import os, signal, sys, time\n"
    "def term(number, frame):\n"
    "    open(sys.argv[1], 'w').write('term')\n"
    "    os._exit(0)\n"
    "ignore = len(sys.argv) > 2\n"
    "signal.signal(signal.SIGTERM, signal.SIG_IGN if ignore else term)\n"
    "print('ready', flush=True)\n"
    "time.sleep(90)\n"
)
PROCESSES: dict[str, int] = {}


def value_of(flag: str) -> str:
    return ARGV[ARGV.index(flag) + 1]


def say(**fields: object) -> None:
    sys.stdout.write(json.dumps(fields) + "\n")
    sys.stdout.flush()


def pdeathsig() -> int | None:
    """What the kernel says this process's parent-death signal is (0: none); None off Linux."""
    if sys.platform != "linux":
        return None
    import ctypes

    libc = ctypes.CDLL(None, use_errno=True)
    number = ctypes.c_int(-1)
    if libc.prctl(2, ctypes.byref(number), 0, 0, 0) != 0:  # PR_GET_PDEATHSIG
        return -ctypes.get_errno()
    return number.value


def start_command() -> subprocess.Popen[bytes]:
    # a session and group of its own, as Codex's commands have; Windows has neither
    own_session = sys.platform != "win32"
    if "--command-tree" in ARGS:
        command = subprocess.Popen(
            [sys.executable, "-c", TREE_CODE],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            start_new_session=own_session,
        )
        assert command.stdout is not None
        PROCESSES["member"] = int(command.stdout.readline())
        command.wait()  # the leader is gone, and its group is held by the member
        return command
    return subprocess.Popen(
        [sys.executable, "-c", COMMAND_CODE],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        start_new_session=own_session,
    )


def end_command() -> None:
    if COMMAND is not None and "--leave-command" not in ARGS and COMMAND.poll() is None:
        COMMAND.kill()
        COMMAND.wait()


def on_term(signum: int, frame: object) -> None:
    # A handler runs in the main thread, possibly while it is inside end_command() or
    # another Popen call that holds the Popen's wait lock, which is not reentrant: a wait()
    # here would then never return (a closed input and a SIGTERM arrive together when a
    # service is killed). kill() does not take the lock, and nothing here waits.
    if COMMAND is not None and "--leave-command" not in ARGS:
        try:
            COMMAND.kill()
        except OSError:
            pass
    os._exit(0)


def note_term(signum: int, frame: object) -> None:
    with open(value_of("--note-term"), "w", encoding="utf-8") as handle:
        handle.write("term")


def dump_stacks_while_alive() -> None:
    """With FAKE_RUNTIME_STACKS set, write every thread's stack to that file every second.

    A failing test reads the file to see where a runtime that should have ended is stuck.
    faulthandler does it from a thread of its own in C, so it works when the main thread
    is blocked, and it uses no signal.
    """
    path = os.environ.get("FAKE_RUNTIME_STACKS")
    if path:
        import faulthandler

        faulthandler.dump_traceback_later(1, repeat=True, file=open(path, "w"))  # noqa: SIM115


def main() -> None:
    global COMMAND
    dump_stacks_while_alive()
    if sys.platform != "win32":
        handler: object = on_term
        if "--ignore-term" in ARGS:
            handler = signal.SIG_IGN
        elif "--note-term" in ARGS:
            handler = note_term
        signal.signal(signal.SIGTERM, handler)  # type: ignore[arg-type]
    if "--command" in ARGS or "--command-tree" in ARGS:
        COMMAND = start_command()
        PROCESSES["command"] = COMMAND.pid
    if "--child" in ARGS:
        child = subprocess.Popen(
            [
                sys.executable,
                "-c",
                CHILD_CODE,
                value_of("--child"),
                *(["ignore"] if "--child-ignore-term" in ARGS else []),
            ],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
        )
        assert child.stdout is not None
        child.stdout.readline()  # it has set up its SIGTERM handling: the test may signal it
        PROCESSES["child"] = child.pid
    if "--hold-stdout" in ARGS:
        PROCESSES["holder"] = subprocess.Popen(
            [sys.executable, "-c", COMMAND_CODE],
            stdin=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,  # its standard output is the runtime's
            start_new_session=sys.platform != "win32",
        ).pid
    say(
        event="ready",
        pid=os.getpid(),
        command=PROCESSES.get("command"),
        processes=PROCESSES,
        pdeathsig=pdeathsig(),
    )
    for raw in sys.stdin.buffer:
        line = raw.decode("utf-8").rstrip("\r\n")
        word, _, rest = line.partition(" ")
        if word == "exit":
            end_command()
            os._exit(int(rest or "0"))
        elif word == "big":
            sys.stdout.write("x" * int(rest) + "\n")
            sys.stdout.flush()
        elif word == "err":
            sys.stderr.write(rest + "\n")
            sys.stderr.flush()
        elif word == "env":
            say(event="env", name=rest, value=os.environ.get(rest))
        elif word == "pdeathsig":
            say(event="pdeathsig", value=pdeathsig())
        elif word == "stderr-flood":
            sys.stderr.write("e" * int(rest) + "\nEND\n")
            sys.stderr.flush()
            say(event="flooded")
        else:
            say(event="echo", line=line)
    # the input closed
    if "--ignore-eof" in ARGS:
        while True:
            time.sleep(1)
    end_command()


if __name__ == "__main__":
    main()
