"""Record what the agent bridge sends, for the tests of the window's agent panel.

    python packaging/record_agent_events.py            # write the files again
    python packaging/record_agent_events.py --out DIR  # write them somewhere else

Each scenario drives the bridge's ``Core`` with the Codex adapter against the stand-in
``codex`` of the Python tests (``tests/agent_bridge_fake_codex.py``). No real ``codex``
or ``claude`` is started. It writes one file per scenario into
``apps/desktop/tests/fixtures/agent-events/``: the events as the session's stream sends
them (``GET /agent/sessions/{id}/events``), deltas included. It needs the development
dependencies, and macOS or Linux.

So that the same code gives the same bytes: the times count from 2026-01-01T00:00:00Z,
one second for each event; the IDs are numbered in the order in which they appear; the
project folder reads ``/project`` and the data folder ``/data``; ``raw`` is empty, since
the window does not read it. ``tests/test_agent_recorded_events.py`` records again and
compares.
"""

import argparse
import asyncio
import contextlib
import dataclasses
import json
import os
import re
import sys
import tempfile
from collections.abc import AsyncIterator, Awaitable, Callable, Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "src"), str(ROOT / "tests")]

from agent_bridge_codex_support import (
    FAKE_CODEX,
    HOME_VARIABLES,
    FakeCodex,
    cleanup,
    command_recorded,
)
from agent_bridge_contract import secrets, spec
from test_agent_bridge_host import Log, Runs

from isd_agent_bridge import ApprovalReply, BridgeEvent, SessionSpec, UserTurn
from isd_agent_bridge.codex import CodexAdapter
from isd_agent_bridge.core import Core
from isd_agent_bridge.eventlog import file_logs
from isd_agent_bridge.host import RunLog
from isd_workspace_protocol import Actor, ResourceRef

OUT = ROOT / "apps/desktop/tests/fixtures/agent-events"

PERSON = Actor(kind="person")
START = datetime(2026, 1, 1, tzinfo=UTC)
QUIET = 0.3
"""Seconds without a new action before the next one, and before a scenario ends: what
the runtime still has to say has arrived by then."""
TIMEOUT = 30.0

# The stand-in as it is, but slower in two places, so that the order of the events is the
# same in every recording. It acts on an answer, and reports a turn's start, after a
# pause. Without one, on a busy machine, what follows can reach the bridge before the
# thread that wrote to the runtime has said so: "approval.resolved" then comes after
# the end of its turn, or "input.sent" after "turn.started".
UNHURRIED = f"""\
import asyncio, sys
sys.path.insert(0, {str(FAKE_CODEX.parent)!r})
import {FAKE_CODEX.stem} as fake

handle, play = fake.Server.handle, fake.Server.play


async def handle_later(self, message):
    if "method" not in message:  # an answer to a request of the runtime's
        await asyncio.sleep(0.2)
    await handle(self, message)


async def play_later(self, turn_id, steps):
    await asyncio.sleep(0.2)
    await play(self, turn_id, steps)


fake.Server.handle, fake.Server.play = handle_later, play_later
fake.main()
"""


class Window:
    """One session of the core, and what its stream has sent so far."""

    def __init__(self, folder: Path) -> None:
        self.project = folder / "project"
        self.data = folder / "data"
        self.project.mkdir(parents=True)
        self.script = folder / "unhurried_codex.py"
        self.script.write_text(UNHURRIED, encoding="utf-8")
        self.fake = FakeCodex(folder, script=self.script)
        self.core = Core({"codex": self.fake.adapter})
        self.id = ""
        self.seen: list[BridgeEvent] = []
        self.watching: list[asyncio.Task[None]] = []

    def spec(self) -> SessionSpec:
        return spec(self.project)

    async def start(self) -> None:
        info = await self.core.start("codex", self.spec(), secrets(), run_id="run-1")
        self.id = info.session_id
        self.watch()

    def watch(self, after: int = 0) -> None:
        stream = self.core.events(self.id, after)

        async def read() -> None:
            async for event in stream:
                self.seen.append(event)

        self.watching.append(asyncio.create_task(read()))

    def of(self, kind: str) -> list[BridgeEvent]:
        return [event for event in self.seen if event.kind == kind]

    async def until(self, kind: str, count: int = 1) -> BridgeEvent:
        """The ``count``-th event of ``kind``, once it has come."""
        async with asyncio.timeout(TIMEOUT):
            while len(self.of(kind)) < count:
                await asyncio.sleep(0.005)
        return self.of(kind)[count - 1]

    async def idle(self, turns: int = 1) -> None:
        """Until ``turns`` turns have ended and the session waits for the person."""
        await self.until("turn.ended", turns)
        async with asyncio.timeout(TIMEOUT):
            while self.of("session.state")[-1].data["state"] != "idle":
                await asyncio.sleep(0.005)
        await asyncio.sleep(QUIET)

    async def send(
        self, text: str, number: int = 1, *, after_turn: bool = False
    ) -> None:
        turn = UserTurn(message_id=f"message-{number}", text=text)
        await self.core.send(self.id, turn, after_turn=after_turn)

    async def answer(self, option: str, count: int = 1, **more: Any) -> None:
        """Answer the ``count``-th request, after what came with it has arrived."""
        request = await self.until("approval.requested", count)
        await asyncio.sleep(QUIET)
        reply = ApprovalReply(
            approval_id=request.data["approval_id"], option=option, **more
        )
        await self.core.reply(self.id, reply, actor=PERSON)

    async def end(self) -> None:
        with contextlib.suppress(Exception):
            await self.core.close(self.id)
        for task in self.watching:
            task.cancel()
        cleanup(self.fake)


Scenario = Callable[[Window], Awaitable[None]]
SCENARIOS: dict[str, tuple[str, Scenario]] = {}


def scenario(name: str, about: str) -> Callable[[Scenario], Scenario]:
    def add(play: Scenario) -> Scenario:
        SCENARIOS[name] = about, play
        return play

    return add


def command_line(window: Window) -> dict[str, Any]:
    """A step of the stand-in that asks whether a command may run."""
    return {
        "ask": "command",
        "command_line": "touch one.txt",
        "cwd": str(window.project),
    }


@scenario(
    "text-and-command",
    "A turn whose message arrives in pieces and whose command runs and prints.",
)
async def text_and_command(window: Window) -> None:
    item = {
        "type": "commandExecution",
        "id": "exec-00000000",
        "command": "ls",
        "cwd": str(window.project),
        "commandActions": [{"type": "unknown", "command": "ls"}],
        "status": "inProgress",
        "processId": None,
        "source": "agent",
        "aggregatedOutput": None,
        "exitCode": None,
        "durationMs": None,
    }
    output = ("notes.md\n", "results.csv\n")
    done = {
        **item,
        "status": "completed",
        "aggregatedOutput": "".join(output),
        "exitCode": 0,
        "durationMs": 12,
    }
    # no request and no process: the command is only what the runtime reports of it
    window.fake.play(
        {"say": "I will look at the files."},
        {"notify": {"method": "item/started", "params": {"item": item}}},
        *(
            {
                "notify": {
                    "method": "item/commandExecution/outputDelta",
                    "params": {"itemId": item["id"], "delta": piece},
                }
            }
            for piece in output
        ),
        {"notify": {"method": "item/completed", "params": {"item": done}}},
        {"say": "There are two files."},
    )
    await window.send("What is in the project?")
    await window.idle()


@scenario("request-allowed-once", "A command is asked about and allowed once.")
async def allowed_once(window: Window) -> None:
    window.fake.play(command_line(window), {"say": "Done."})
    await window.send("Make one.txt.")
    await window.answer("allow-once")
    await window.idle()


@scenario(
    "request-allowed-for-session",
    "A command is allowed for the session, and the same command then runs without "
    "a question to the person.",
)
async def allowed_for_session(window: Window) -> None:
    window.fake.play(command_line(window), {"say": "Done."})
    window.fake.play(command_line(window), {"say": "Done again."})
    await window.send("Make one.txt.")
    await window.answer("allow-session")
    await window.idle()
    await window.send("Make it again.", 2)
    await window.idle(2)


@scenario("request-denied", "A command is denied with a reason and the turn goes on.")
async def denied(window: Window) -> None:
    window.fake.play(command_line(window), {"say": "I did not make the file."})
    await window.send("Make one.txt.")
    await window.answer("deny", message="Do not add files.")
    await window.idle()


@scenario(
    "request-denied-and-stopped", "A command is denied and the turn stopped with it."
)
async def denied_and_stopped(window: Window) -> None:
    window.fake.play(command_line(window), {"say": "This is not said."})
    await window.send("Make one.txt.")
    await window.answer("deny-and-stop")
    await window.idle()


@scenario("turn-stopped", "The person stops a turn while its command runs.")
async def turn_stopped(window: Window) -> None:
    window.fake.play({"command": True, "seconds": 60})
    await window.send("Wait a minute.")
    await window.until("command.started")
    (native,) = window.fake.adapter._sessions
    await command_recorded(window.fake, window.fake.adapter, native)
    await asyncio.sleep(QUIET)
    await window.core.interrupt(window.id)
    await window.idle()


@scenario("turn-failed", "A turn fails with the runtime's error.")
async def turn_failed(window: Window) -> None:
    window.fake.play({"say": "Let me try."}, {"fail": "The model is overloaded."})
    await window.send("Summarise the results.")
    await window.idle()


@scenario("file-change", "A change to a file is asked about, allowed and made.")
async def file_change(window: Window) -> None:
    change = {
        "path": str(window.project / "notes.md"),
        "kind": {"type": "add"},
        "diff": "+# Notes\n",
    }
    window.fake.play({"ask": "file-change", "changes": [change]}, {"say": "Written."})
    await window.send("Start a file of notes.")
    await window.answer("allow-once")
    await window.idle()


@scenario(
    "network-request",
    "A running command asks to run again with access to a host, and is allowed.",
)
async def network_request(window: Window) -> None:
    # long enough that the answer comes while the command still runs
    window.fake.play({"command": True, "seconds": 3, "asks_network": True})
    await window.send("Download the reference.")
    await window.answer("allow-once")
    await window.until("command.ended")
    await window.idle()


@scenario("mcp-tool-approval", "A call of a tool of an MCP server is asked about.")
async def mcp_tool_approval(window: Window) -> None:
    step = {
        "ask": "mcp-elicitation",
        "tool": "workspace_command",
        "arguments": {"command": "models.predict"},
    }
    window.fake.play(step, {"say": "The prediction is queued."})
    await window.send("Run a prediction.")
    await window.answer("allow-once")
    await window.idle()


@scenario("permissions", "The agent asks for more permissions, and they are granted.")
async def permissions(window: Window) -> None:
    window.fake.play({"ask": "permissions"}, {"say": "Thank you."})
    await window.send("Fetch the data into out/.")
    await window.answer("allow-once")
    await window.idle()


@scenario("question", "The agent asks the person a question, and it is answered.")
async def question(window: Window) -> None:
    asked = {
        "id": "colour",
        "header": "Colour",
        "question": "Which colour should the plot use?",
        "options": [
            {"label": "Blue", "description": "As in the last figure"},
            {"label": "Grey", "description": "For print"},
        ],
    }
    window.fake.play(
        {"ask": "user-input", "questions": [asked]}, {"say": "Blue it is."}
    )
    await window.send("Plot the results.")
    await window.answer("allow-once", answers={"colour": "Blue"})
    await window.idle()


async def hold_a_message(window: Window, *steps: dict[str, Any]) -> None:
    """A turn that plays ``steps``, and a message held while it runs."""
    window.fake.play(*steps)
    await window.send("Read the data.")
    await window.until("turn.started")
    await window.send("Then plot it.", 2, after_turn=True)


@scenario(
    "message-held-and-sent",
    "A message is held while a turn runs and sent after it completes.",
)
async def held_and_sent(window: Window) -> None:
    window.fake.play({"pause": 1.0}, {"say": "Read."})
    window.fake.play({"say": "Plotted."})
    await window.send("Read the data.")
    await window.until("turn.started")
    await window.send("Then plot it.", 2, after_turn=True)
    await window.idle(2)


@scenario("message-held-withdrawn", "The person takes a held message back.")
async def held_withdrawn(window: Window) -> None:
    await hold_a_message(window, {"pause": 1.0}, {"say": "Read."})
    await window.until("input.held")
    await window.core.withdraw(window.id, "message-2", actor=PERSON)
    await window.idle()


@scenario(
    "message-held-returned-on-stop",
    "A held message is given back because the person stops the turn.",
)
async def held_returned(window: Window) -> None:
    await hold_a_message(window, {"hang": True})
    await window.until("input.held")
    await asyncio.sleep(QUIET)
    await window.core.interrupt(window.id)
    await window.idle()


@scenario("preset-changed", "The preset is changed between two turns.")
async def preset_changed(window: Window) -> None:
    window.fake.play({"say": "I can ask before I change things."})
    window.fake.play({"say": "Now I only read."})
    await window.send("What may you do?")
    await window.idle()
    policy = window.spec().policy.model_copy(update={"preset": "read-only"})
    await window.core.configure(window.id, policy=policy)
    await window.send("And now?", 2)
    await window.idle(2)


class KeptRuns(Runs):
    """The run records of the tests, with logs that the next service finds again."""

    def __init__(self) -> None:
        super().__init__()
        self.logs: dict[str, Log] = {}

    def events(self, project: ResourceRef, run_id: str) -> RunLog:
        return self.logs.setdefault(run_id, Log())


@scenario(
    "service-restart",
    "The service restarts in the middle of a turn with a request open: the events "
    "before it, and then those after the last of them from the restarted service.",
)
async def service_restart(window: Window) -> None:
    adapter = window.fake.adapter
    host = dataclasses.replace(adapter.host, runs=KeptRuns())
    logs = file_logs(host, home=window.project.parent / "home")
    window.core = Core({"codex": adapter}, logs=logs)
    await window.start()
    window.fake.play(command_line(window))
    await window.send("Make one.txt.")
    await window.until("approval.requested")
    await asyncio.sleep(QUIET)
    native = window.core.info(window.id).native_id
    # as the tests stop a service without a word: nothing is closed, nothing more read
    before = window.core._sessions[window.id]
    await before.settle()
    assert before.reader is not None
    before.reader.cancel()
    for task in window.watching:
        task.cancel()
    await adapter.close(before.native_session)  # the runtime dies with its service

    again = CodexAdapter(
        host,
        executable=Path(sys.executable),
        launch_prefix=(str(window.script),),
        temp_root=window.project.parent / "tmp",
    )
    window.core = Core({"codex": again}, logs=logs)
    await window.core.resume(
        "codex",
        native,
        window.spec(),
        secrets(),
        session_id=window.id,
        run_id="run-1",
        after_seq=0,
    )
    window.watch(after=window.seen[-1].seq)
    await window.until("turn.ended")
    await asyncio.sleep(QUIET)


# ---- recording -----------------------------------------------------------------------

_RUNTIME_ID = "00000000-0000-4000-8000-[0-9]{12}"  # the stand-in's turns and threads
_IDS = re.compile(
    "|".join(
        (
            r"(?P<session>agent-[0-9a-f]{32})",
            r"(?P<approval>codex-approval-[0-9a-f]{12})",
            r"(?P<session_approval>session-approval-[0-9a-f]{12})",
            r"(?P<item>(?:exec-|msg_)[0-9]{8})",
            rf"(?P<runtime>{_RUNTIME_ID})",
        )
    )
)


class _Stable:
    """Replaces what differs from one recording to the next."""

    def __init__(self, window: Window, turns: set[str]) -> None:
        self.folders = {
            str(window.project): "/project",
            str(window.data): "/data",
            "<project>": "/project",  # as the stand-in names it
        }
        self.scratch = str(window.project.parent)
        self.turns = turns
        self.names: dict[str, str] = {}
        self.counts: dict[str, int] = {}

    def __call__(self, value: Any) -> Any:
        if isinstance(value, dict):
            return {self(name): self(v) for name, v in value.items()}
        if isinstance(value, list):
            return [self(item) for item in value]
        if not isinstance(value, str):
            return value
        for folder, name in self.folders.items():
            value = value.replace(folder, name)
        if self.scratch in value:
            raise RuntimeError(f"a folder of the recording is left in {value!r}")
        return _IDS.sub(self._name, value)

    def _name(self, found: re.Match[str]) -> str:
        real = found[0]
        if real not in self.names:
            kind = str(found.lastgroup).replace("_", "-")
            if kind == "runtime":
                kind = "turn" if real in self.turns else "thread"
            self.counts[kind] = self.counts.get(kind, 0) + 1
            self.names[real] = f"{kind}-{self.counts[kind]}"
        return self.names[real]


def _stable(window: Window) -> list[dict[str, Any]]:
    stable = _Stable(window, {e.turn_id for e in window.seen if e.turn_id})
    events = []
    for number, event in enumerate(window.seen):
        sent = json.loads(event.model_dump_json())
        sent["at"] = (START + timedelta(seconds=number)).strftime("%Y-%m-%dT%H:%M:%SZ")
        sent["raw"] = []
        if event.kind == "approval.requested":
            sent["data"]["raw"] = {}
        events.append(stable(sent))
    return events


@contextlib.contextmanager
def _home(folder: Path) -> Iterator[None]:
    """This process's home is a folder of the recording's while it records."""
    before = {name: os.environ.get(name) for name in HOME_VARIABLES}
    os.environ.update(dict.fromkeys(HOME_VARIABLES, str(folder)))
    try:
        yield
    finally:
        for name, value in before.items():
            if value is None:
                os.environ.pop(name, None)
            else:
                os.environ[name] = value


async def _record(name: str, folder: Path) -> str:
    about, play = SCENARIOS[name]
    window = Window(folder)
    try:
        if play is not service_restart:  # which starts its session with a log on disk
            await window.start()
        await play(window)
        events = _stable(window)
    finally:
        await window.end()
    text = json.dumps({"about": about, "events": events}, indent=2, ensure_ascii=False)
    return text + "\n"


async def record() -> AsyncIterator[tuple[str, str]]:
    """Each scenario's name and the text of its file."""
    for name in SCENARIOS:
        with tempfile.TemporaryDirectory(prefix="isd-record-") as scratch:
            folder = Path(scratch).resolve()  # macOS: the temporary folder is a link
            (folder / "home").mkdir()
            with _home(folder / "home"):
                yield name, await _record(name, folder)


async def write(out: Path) -> None:
    out.mkdir(parents=True, exist_ok=True)
    written = set()
    async for name, text in record():
        (out / f"{name}.json").write_bytes(text.encode())
        written.add(f"{name}.json")
    for old in out.glob("*.json"):
        if old.name not in written:
            old.unlink()


def main() -> None:
    parser = argparse.ArgumentParser(description=(__doc__ or "").splitlines()[0])
    parser.add_argument("--out", type=Path, default=OUT, help="where to write")
    asyncio.run(write(parser.parse_args().out))


if __name__ == "__main__":
    main()
