"""Record what the agent bridge sends, for the tests of the window's agent panel.

    python packaging/record_agent_events.py            # write the files again
    python packaging/record_agent_events.py --out DIR  # write them somewhere else

Each scenario drives the bridge's ``Core`` with the Codex adapter against the stand-in
``codex`` of the Python tests (``tests/agent_bridge_fake_codex.py``). No real ``codex``
or ``claude`` is started. It writes one file per scenario into
``apps/desktop/tests/fixtures/agent-events/``: the events as the session's stream sends
them (``GET /agent/sessions/{id}/events``), deltas included. It needs the development
dependencies, and macOS or Linux.

So that the same code gives the same bytes: the times count from
2026-01-01T00:00:00.123456Z, one second for each event, written as the service writes a
time; the IDs are numbered in the order in which they appear; the project folder reads
``/project`` and the data folder ``/data``; ``raw`` is empty, since the window does not
read it. Where the order of two events would depend on how fast the machine is, the
stand-in waits until the recorder has seen the one that comes first (``STAND_IN``).
``tests/test_agent_recorded_events.py`` records again and compares.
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

from isd_agent_bridge import (
    ApprovalReply,
    BridgeEvent,
    SessionInfo,
    SessionSpec,
    UserTurn,
)
from isd_agent_bridge.codex import CodexAdapter
from isd_agent_bridge.core import Core
from isd_agent_bridge.eventlog import file_logs
from isd_agent_bridge.host import RunLog
from isd_workspace_protocol import Actor, ResourceRef

OUT = ROOT / "apps/desktop/tests/fixtures/agent-events"

PERSON = Actor(kind="person")
# with microseconds that are not zero: a time without any is written shorter
START = datetime(2026, 1, 1, microsecond=123456, tzinfo=UTC)
TIMEOUT = 30.0
"""Seconds that a wait of the recorder's, or of the stand-in's, may take."""
LAST = 0.1
"""Seconds before a scenario's events are taken. No order depends on it: it lets an
event show that a change of the bridge added after the last one that is waited for."""
# longer than any wait above, so that no turn and no exit is cut short by them on a slow
# machine, which would change ``forced_shutdown``; and no longer, for a recording that
# fails ends only after them
GRACES: dict[str, Any] = {"interrupt_grace": 60.0, "exit_grace": 60.0}

# The stand-in as it is, but it waits for a sign of the recorder's, a file in the
# scenario's folder, before it goes on:
#
# * it reports a turn's start and what follows once the message is recorded as sent,
#   so "input.sent" comes before "turn.started";
# * it acts on an answer once the request is recorded as resolved, so "approval.resolved"
#   comes before what the answer leads to;
# * a step ``{"wait": <kind>}`` holds its turn until an event of that kind has come;
# * a step ``{"hear": <method>}`` holds its turn until a request of that method has been
#   answered, one for each such step, so a turn does not end before the reason of a
#   denial has reached it;
# * a command that asked for a connection ends once the answer to that has been acted on.
#
# A sign that does not come in time ends the recording with an error that names it.
STAND_IN = """\
import asyncio, sys
from pathlib import Path

sys.path.insert(0, {tests!r})
import {fake} as fake

SIGNS = Path({signs!r})
Server = fake.Server
handle, play, step = Server.handle, Server.play, Server.step
ask_network, wait_for = Server.ask_network, Server.wait_for
# those that a process before this one had: the recorder counts all of a scenario's
answers = len(list(SIGNS.glob("approval.resolved-*")))
connection = None  # set once a request for one has been answered
heard = {{}}  # by method: released once for each request of it that has been answered


async def sign(name):
    try:
        async with asyncio.timeout({timeout!r}):
            while not (SIGNS / name).exists():
                await asyncio.sleep(0.005)
    except TimeoutError:
        (SIGNS / "fault").write_text(name)
        raise


async def handle_after(self, message):
    global answers
    if "method" not in message:  # an answer to a request of the runtime's
        answers += 1
        await sign(f"approval.resolved-{{answers}}")
    await handle(self, message)
    if "method" in message:
        heard.setdefault(message["method"], asyncio.Semaphore(0)).release()


async def play_after(self, turn_id, steps):
    await sign(f"input.sent-{{turn_id}}")
    await play(self, turn_id, steps)


async def step_or_wait(self, turn_id, one):
    if "wait" in one:
        return await sign(one["wait"])
    if "hear" in one:
        try:
            async with asyncio.timeout({timeout!r}):
                await heard.setdefault(one["hear"], asyncio.Semaphore(0)).acquire()
        except TimeoutError:
            (SIGNS / "fault").write_text("hear " + one["hear"])
            raise
        return None
    return await step(self, turn_id, one)


async def ask_network_and_say(self, turn_id, item_id):
    global connection
    connection = asyncio.Event()
    await ask_network(self, turn_id, item_id)
    connection.set()


async def wait_for_answer(self, child, survives_interrupt):
    if connection is None:
        return await wait_for(self, child, survives_interrupt)
    async with asyncio.timeout({timeout!r}):
        await connection.wait()
    child.kill()
    child.wait()
    child.returncode = 0  # it did what it was for


Server.handle, Server.play, Server.step = handle_after, play_after, step_or_wait
Server.ask_network, Server.wait_for = ask_network_and_say, wait_for_answer
fake.main()
"""


class Window:
    """One session of the core, and what its stream has sent so far."""

    def __init__(self, folder: Path) -> None:
        self.project = folder / "project"
        self.data = folder / "data"
        self.project.mkdir(parents=True)
        self.signs = folder / "signs"
        self.signs.mkdir()
        self.script = folder / "stand_in_codex.py"
        stand_in = STAND_IN.format(
            tests=str(FAKE_CODEX.parent),
            fake=FAKE_CODEX.stem,
            signs=str(self.signs),
            timeout=TIMEOUT - 5,  # it gives up first, and says what it waited for
        )
        self.script.write_text(stand_in, encoding="utf-8")
        self.fake = FakeCodex(folder, script=self.script, **GRACES)
        self.resolved = 0
        # denied with a reason, which follows the answer
        self.reasoned: set[str] = set()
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
                self.sign(event)

        self.watching.append(asyncio.create_task(read()))

    def sign(self, event: BridgeEvent) -> None:
        """Tell the stand-in that ``event`` has come."""
        name: str = event.kind
        if event.kind == "input.sent":
            name = f"{name}-{event.turn_id}"
        elif event.kind == "approval.resolved":
            if event.data.get("reason") == "service-restarted":
                return  # nobody answered it: the process that asked has gone
            if event.data["approval_id"] in self.reasoned:
                return  # the notice that gives its reason is the sign
        if event.kind == "approval.resolved" or event.data.get("code") == "reason-sent":
            self.resolved += 1
            name = f"approval.resolved-{self.resolved}"
        (self.signs / name).touch()

    def of(self, kind: str) -> list[BridgeEvent]:
        return [event for event in self.seen if event.kind == kind]

    async def until(self, kind: str, count: int = 1) -> BridgeEvent:
        """The ``count``-th event of ``kind``, once it has come."""
        async with asyncio.timeout(TIMEOUT):
            while len(self.of(kind)) < count:
                await asyncio.sleep(0.005)
        return self.of(kind)[count - 1]

    async def state(self, state: str) -> None:
        """Until ``state`` is the session's last reported state."""
        async with asyncio.timeout(TIMEOUT):
            while not (told := self.of("session.state")) or (
                told[-1].data["state"] != state
            ):
                await asyncio.sleep(0.005)

    async def idle(self, turns: int = 1) -> None:
        """Until ``turns`` turns have ended and the session waits for the person."""
        await self.until("turn.ended", turns)
        await self.state("idle")

    async def send(
        self, text: str, number: int = 1, *, after_turn: bool = False
    ) -> None:
        turn = UserTurn(message_id=f"message-{number}", text=text)
        await self.core.send(self.id, turn, after_turn=after_turn)

    async def answer(self, option: str, count: int = 1, **more: Any) -> None:
        """Answer the ``count``-th request, after what came with it has arrived."""
        request = await self.until("approval.requested", count)
        await self.state("awaiting-approval")
        reply = ApprovalReply(
            approval_id=request.data["approval_id"], option=option, **more
        )
        if reply.message:
            self.reasoned.add(reply.approval_id)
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


class Looked:
    """Stands for the service's look at the project folder: after each turn it has at
    once the next of what it was given."""

    def __init__(self, *found: dict[str, Any]) -> None:
        self.found = list(found)

    def turn(self, session: SessionInfo, folder: Path) -> "Looked":
        return self

    def ended(self) -> dict[str, Any]:
        return self.found.pop(0)

    so_far = ended

    def drop(self) -> None:
        pass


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
    window.fake.play(
        command_line(window),
        {"hear": "turn/steer"},
        {"say": "I did not make the file."},
    )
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
        "diff": "# Notes\n",  # as Codex gives an added file: its bare text
    }
    window.fake.play({"ask": "file-change", "changes": [change]}, {"say": "Written."})
    await window.send("Start a file of notes.")
    await window.answer("allow-once")
    await window.idle()


@scenario(
    "turn-files",
    "After each turn Studio says what changed in the project folder: files, then that "
    "it may have missed some and another session ran, then that it did not look.",
)
async def turn_files(window: Window) -> None:
    project = window.spec().project.uri
    notes = {
        "path": "notes.md",
        "ref": f"{project}file/notes.md?v=sha256:{'a' * 64}",
        "new": True,
    }
    gone = {"path": "out/old.csv", "ref": f"{project}file/out%2Fold.csv?v=absent"}
    fold = {
        "path": "results/fold.csv",
        "ref": f"{project}file/results%2Ffold.csv?v=sha256:{'b' * 64}",
        "new": False,
    }
    looked = Looked(
        {
            "looked": "all",
            "files": [gone, fold, notes],  # the order the service names them in
            "more_files": 0,
            "other_sessions": False,
        },
        {"looked": "part", "files": [], "more_files": 0, "other_sessions": True},
        {"looked": "none"},
    )
    window.core = Core({"codex": window.fake.adapter}, folders=looked)
    await window.start()
    change = {
        "path": str(window.project / "notes.md"),
        "kind": {"type": "add"},
        "diff": "# Notes\n",
    }
    window.fake.play({"ask": "file-change", "changes": [change]}, {"say": "Written."})
    await window.send("Start a file of notes.")
    await window.answer("allow-once")
    await window.idle()
    window.fake.play({"say": "Tidied."})
    await window.send("Tidy the folder.", 2)
    await window.idle(2)
    window.fake.play({"say": "Done."})
    await window.send("And once more.", 3)
    await window.idle(3)


@scenario(
    "network-request",
    "A running command asks to run again with access to a host, and is allowed.",
)
async def network_request(window: Window) -> None:
    # it ends once the answer has been acted on (``STAND_IN``), long before its time
    window.fake.play({"command": True, "seconds": 60, "asks_network": True})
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
    window.fake.play({"wait": "input.held"}, {"say": "Read."})
    window.fake.play({"say": "Plotted."})
    await window.send("Read the data.")
    await window.until("turn.started")
    await window.send("Then plot it.", 2, after_turn=True)
    await window.idle(2)


@scenario("message-held-withdrawn", "The person takes a held message back.")
async def held_withdrawn(window: Window) -> None:
    await hold_a_message(window, {"wait": "input.withdrawn"}, {"say": "Read."})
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
    await window.state("awaiting-approval")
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
        **GRACES,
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
    await window.until("notice", 2)  # the last that a resume tells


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
        timed = event.model_copy(update={"at": START + timedelta(seconds=number)})
        sent = json.loads(timed.model_dump_json())  # as the stream writes it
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


OWN_START = (service_restart, turn_files)
"""The scenarios that start their session themselves, on a core of their own."""


async def _record(name: str, folder: Path) -> str:
    about, play = SCENARIOS[name]
    window = Window(folder)
    try:
        try:
            if play not in OWN_START:
                await window.start()
            await play(window)
            await asyncio.sleep(LAST)
        finally:  # a sign that did not come, also where that ended the scenario
            if (fault := window.signs / "fault").exists():
                said = fault.read_text()
                raise RuntimeError(f"{name}: the stand-in waited for {said}")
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
    async for name, text in record():
        (out / f"{name}.json").write_bytes(text.encode())


def main() -> None:
    parser = argparse.ArgumentParser(description=(__doc__ or "").splitlines()[0])
    parser.add_argument("--out", type=Path, default=OUT, help="where to write")
    asyncio.run(write(parser.parse_args().out))


if __name__ == "__main__":
    main()
