"""A stand-in for a runtime, for the tests of the process layer. It is a script, not a test.

It does what the layer cares about in Codex's app-server and nothing else:

* it reads lines from its input and answers each, so pipes can be tested;
* with ``--command`` it starts a "command" in a session of its own, as Codex does, and
  tells which process that is;
* when its input closes or it gets ``SIGTERM`` it ends its command and exits, as Codex
  does when asked to stop (ADR 0002, section 3);
* flags make it worse than that: ``--ignore-eof``, ``--ignore-term``, ``--leave-command``.

No test starts a real ``codex`` or ``claude``.
"""

import json
import os
import signal
import subprocess
import sys
import time

ARGS = set(sys.argv[1:])
COMMAND: subprocess.Popen[bytes] | None = None
# a command that ends by itself in the end, so that a test that fails leaves nothing behind
COMMAND_CODE = "import time; time.sleep(90)"


def say(**fields: object) -> None:
    sys.stdout.write(json.dumps(fields) + "\n")
    sys.stdout.flush()


def start_command() -> subprocess.Popen[bytes]:
    # a session and group of its own, as Codex's commands have; Windows has neither
    own_session = sys.platform != "win32"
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
    end_command()
    os._exit(0)


def main() -> None:
    global COMMAND
    if sys.platform != "win32":
        signal.signal(
            signal.SIGTERM, signal.SIG_IGN if "--ignore-term" in ARGS else on_term
        )
    if "--command" in ARGS:
        COMMAND = start_command()
    say(event="ready", pid=os.getpid(), command=COMMAND.pid if COMMAND else None)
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
