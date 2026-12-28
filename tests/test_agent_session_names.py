"""What a session is listed by (ADR 0002, section 11): the name the person gave it,
else the runtime's, else the first words said in it; and which never said a thing."""

import sqlite3
from contextlib import closing
from pathlib import Path
from typing import Any

import pytest
from agent_bridge_process_support import scenario
from test_agent_bridge_core import message
from test_agent_event_log import Lab
from test_agent_launcher import Runtime, Service, settled
from test_agent_session_index import Service as Held
from test_agent_session_index import database
from test_workspace_runs import no_hazard

from isd_agent_bridge import (
    AdapterError,
    DeliveryUnknownError,
    SessionInfo,
    UnknownSessionError,
    index,
)
from isd_agent_bridge.fake import FakeAdapter, Say
from isd_agent_bridge.index import ListedSession
from isd_agent_bridge.names import MAX_NAME, first_words, shown
from isd_agent_bridge.redact import Redactor
from isd_studio.agent_records import AgentRunRecords
from isd_studio.workspace import store as store_module
from isd_studio.workspace.projects import Projects

KEY = "sk-proj-0123456789abcdefABCDEF"
# characters that are not seen; the last four stay where nothing hides in them: two say
# only how letters join, and two are marks that show nothing
UNSEEN = ["\u200b", "\u00ad", "\u2060", "\x00", "\u200c", "\u200d", "\ufe0f", "\u034f"]


def apart(mark: str) -> str:
    """The made-up key with ``mark`` between two of its characters."""
    return KEY[:3] + mark + KEY[3:]


class Talking(Runtime):
    """A runtime that may have a name for a conversation, and may lose a message."""

    name: str | None = None
    lose: Exception | None = None

    async def resume(self, native_id: str, spec: Any, secrets: Any) -> SessionInfo:
        info = await super().resume(native_id, spec, secrets)
        return info.model_copy(update={"title": self.name})

    async def send(self, session_id: str, turn: Any) -> str:
        if self.lose is not None:
            raise self.lose
        return await super().send(session_id, turn)


async def say(service: Service, session_id: str, text: str, message_id: str) -> None:
    """Send a message, and wait for its turn to end and the list to be written."""
    await service.core.send(session_id, message(text, message_id))
    held = service.core._sessions[session_id]
    await settled(lambda: not held.turns)
    await held.noted()


async def line(service: Service, session_id: str) -> ListedSession:
    rows = await service.launcher.listed(service.lab.ref)
    return next(row for row in rows if row.session_id == session_id)


async def rename(service: Service, session_id: str, name: str) -> ListedSession:
    return await service.launcher.rename(service.lab.ref, session_id, name)


def known_by(row: ListedSession) -> tuple[str | None, bool, bool]:
    return row.title, row.named, row.unused


def write(folder: Path, statement: str, *given: object) -> None:
    """As an agent can write .isd/, or a person with a tool."""
    with closing(sqlite3.connect(database(folder))) as db:
        db.execute(statement, given)
        db.commit()


# The text of a name ---------------------------------------------------------------


def test_a_name_is_one_line_that_shows_all_it_holds() -> None:
    assert shown("  a \t b\u3000c\u2028d ") == "a b c d"
    # nothing that is not seen, or that turns the reading around
    assert shown("\u202eab\u2066c\u200e\x00\x07\x1b\ufeffd\u200b") == "abcd"
    assert shown("a\u200db\u200cc") == "a\u200db\u200cc"  # how letters join
    assert shown(" \u202e \x00 ") == ""
    long = shown("x" * 5000)
    assert len(long) == MAX_NAME and long.endswith("x\u2026")
    assert shown("x" * MAX_NAME) == "x" * MAX_NAME
    assert first_words("\n \u202e\n  Plot it \r\nthen the rest") == "Plot it"
    assert first_words(" \n\u2066\n") == ""


@pytest.mark.parametrize("mark", ["", *UNSEEN])
@pytest.mark.parametrize("before", ["", "y" * 66], ids=["early", "at the cut"])
def test_no_part_of_a_key_is_left_in_a_name(before: str, mark: str) -> None:
    for name in (
        shown(f"{before} {apart(mark)} now"),
        first_words(f"\n{before} {apart(mark)} now"),
    ):
        assert "sk-" not in name and KEY[3:9] not in name
        assert len(name) <= MAX_NAME


def test_marks_that_show_nothing_stay_where_nothing_hides_in_them() -> None:
    for name in ("\u2764\ufe0f love", "\u8fbb\U000e0100"):
        assert shown(name) == name


@pytest.mark.parametrize("mark", ["", *UNSEEN])
def test_a_line_that_another_hand_wrote_is_cleaned_as_it_is_read(mark: str) -> None:
    for column in ("given_name", "title", "opening"):
        data: dict[str, object] = {"given_name": None, "title": None, "opening": None}
        data[column] = f"Old {apart(mark)}"
        index._name(data)
        title = str(data["title"])
        assert title.startswith("Old ") and KEY[3:9] not in title


def test_no_more_of_a_stored_name_is_looked_at_than_its_start(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    looked: list[int] = []

    def counted(text: str) -> str:
        looked.append(len(text))
        return shown(text)

    monkeypatch.setattr(index, "shown", counted)
    data: dict[str, object] = {"given_name": "x" * 1_000_000, "title": None}
    index._name(data | {"opening": None})
    assert looked and max(looked) <= 64 * MAX_NAME


def test_a_name_is_cleaned_of_what_the_caller_holds_too() -> None:
    clean = Redactor(["made-up-value"]).text
    assert shown("a made-up-\u200bvalue", clean) == "a <secret>"
    assert shown("b " * 36 + "made-up-\u200dvalue", clean).count("made") == 0
    assert shown("a\u200db\u200cc", clean) == "a\u200db\u200cc"  # they stay
    # as it is written too: a value may itself hold what is not seen, or lines
    holds = Redactor(["made\u200bup-value", "first line\nsecond line"]).text
    assert shown("a made\u200bup-value", holds) == "a <secret>"
    assert first_words("see first line\nsecond line", holds) == "see <secret>"


# What the list holds --------------------------------------------------------------


@scenario
async def test_the_first_words_said_name_a_session_that_has_no_other(
    tmp_path: Path,
) -> None:
    service = Service(Lab(tmp_path))
    info = await service.start()
    assert known_by(await line(service, info.session_id)) == (None, False, True)

    await say(service, info.session_id, "\n\n Look at the data \nand more", "m1")
    assert known_by(await line(service, info.session_id)) == (
        "Look at the data",
        False,
        False,
    )
    await say(service, info.session_id, "Something else", "m2")
    assert (await line(service, info.session_id)).title == "Look at the data"
    await service.launcher.shutdown()

    after = Service(service.lab, service.runtime)  # and after a restart
    assert (await line(after, info.session_id)).title == "Look at the data"


@scenario
async def test_a_name_made_of_a_message_holds_no_key_and_no_folder(
    tmp_path: Path,
) -> None:
    service = Service(Lab(tmp_path))
    info = await service.start()
    folder, home = service.lab.folder, service.lab.home
    await say(
        service, info.session_id, f"Use {KEY} on {folder}/a.csv and {home}/b", "m1"
    )
    title = (await line(service, info.session_id)).title
    assert title is not None and "<project>/a.csv" in title and "~/b" in title
    assert KEY not in title and str(home) not in title
    await service.launcher.shutdown()
    stored = b"".join(p.read_bytes() for p in (folder / ".isd").glob("studio.*"))
    assert KEY.encode() not in stored


@scenario
async def test_a_message_with_no_words_is_said_and_a_later_one_names_it(
    tmp_path: Path,
) -> None:
    service = Service(Lab(tmp_path))
    info = await service.start()
    await say(service, info.session_id, "", "m1")
    assert known_by(await line(service, info.session_id)) == (None, False, False)
    await say(service, info.session_id, "Now with words", "m2")
    assert (await line(service, info.session_id)).title == "Now with words"
    await service.launcher.shutdown()


@pytest.mark.parametrize(
    ("lost", "expected"),
    [
        (AdapterError("refused"), (None, False, True)),
        (DeliveryUnknownError("no answer"), ("Are you there?", False, False)),
    ],
)
def test_a_message_that_may_have_arrived_was_said(
    tmp_path: Path, lost: Exception, expected: tuple[str | None, bool, bool]
) -> None:
    @scenario
    async def body() -> None:
        service = Service(Lab(tmp_path), Talking())
        info = await service.start()
        assert isinstance(service.runtime, Talking)
        service.runtime.lose = lost
        with pytest.raises(type(lost)):
            await service.core.send(info.session_id, message("Are you there?", "m1"))
        await service.core._sessions[info.session_id].noted()
        await service.launcher.close(info.session_id)
        assert known_by(await line(service, info.session_id)) == expected
        await service.launcher.shutdown()

    body()


# The person's name for it ---------------------------------------------------------


@scenario
async def test_the_persons_name_stays_and_taking_it_back_shows_what_was_there(
    tmp_path: Path,
) -> None:
    service = Service(Lab(tmp_path))
    info = await service.start()
    named = await rename(service, info.session_id, "  Probe\u202e run ")
    assert known_by(named) == ("Probe run", True, True)
    assert named.title_without_name is None  # nothing was said in it yet
    with closing(sqlite3.connect(database(service.lab.folder))) as db:
        stored = db.execute("SELECT given_name FROM agent_sessions").fetchall()
    assert stored == [("Probe run",)]  # made fit to show where it is written too
    await say(service, info.session_id, "Look at the data", "m1")
    named = await line(service, info.session_id)
    assert known_by(named) == ("Probe run", True, False)
    assert named.title_without_name == "Look at the data"  # it is found by that too
    back = await rename(service, info.session_id, "")
    assert known_by(back) == ("Look at the data", False, False)
    assert back.title_without_name is None  # it has no name to take back
    # what shows nothing takes a name back as an empty one does
    await rename(service, info.session_id, "Again")
    assert (await rename(service, info.session_id, " \u202e ")).named is False
    # one that is held is cleaned as its record is, its account's folders included
    named = await rename(service, info.session_id, f"{service.lab.home}/b {KEY}")
    assert named.title is not None and named.title.startswith("~/b ")
    assert KEY[:12] not in named.title
    with pytest.raises(UnknownSessionError):
        await rename(service, "agent-nobody", "x")
    await service.launcher.shutdown()


@scenario
@pytest.mark.parametrize("mark", ["", "\u200b", "\u200d"])
async def test_a_key_is_in_no_name_of_a_session(tmp_path: Path, mark: str) -> None:
    runtime = Talking()
    service = Service(Lab(tmp_path), runtime)
    held = "made-up-value-that-the-service-holds"  # no shape that says what it is
    service.core._own_secrets = (held,)
    info = await service.start()
    folder = service.lab.folder

    def stored() -> bytes:
        return b"".join(p.read_bytes() for p in (folder / ".isd").glob("studio.*"))

    async def title() -> str:
        found = (await line(service, info.session_id)).title
        assert found is not None
        return found

    await say(service, info.session_id, f"Use {apart(mark)}", "m1")  # the first words
    assert (await title()).startswith("Use ") and KEY[3:9] not in await title()
    named = await rename(service, info.session_id, f"Mine {apart(mark)}")
    assert named.title is not None and KEY[3:9] not in named.title
    home = str(service.lab.home)  # and a folder's path, which the record leaves out
    named = await rename(service, info.session_id, f"at {home[:-2]}{mark}{home[-2:]}/x")
    assert named.title == "at ~/x"
    named = await rename(service, info.session_id, f"with {held[:4]}{mark}{held[4:]}")
    assert named.title == "with <secret>"
    await rename(service, info.session_id, "")
    runtime.name = f"Theirs {apart(mark)}"  # the runtime's name for it
    await service.launcher.close(info.session_id)
    again = await service.resume(info.session_id)
    await service.core._sessions[info.session_id].noted()
    assert (await title()).startswith("Theirs ") and KEY[3:9] not in await title()
    told = service.core.info(info.session_id).title
    assert again.title == told == await title()  # one name, wherever it is asked for
    assert KEY[3:12].encode() not in stored()
    await service.launcher.shutdown()


@scenario
async def test_a_value_that_a_session_holds_is_in_no_name_of_it(tmp_path: Path) -> None:
    """One that has no shape to be found by, kept apart as a key may be."""
    lab = Lab(tmp_path)
    fake = FakeAdapter()
    service = Held(lab, fake)
    await service.start()
    fake.script(Say("done"))
    await service.core.send("agent-1", message("use contract-\u200bapi-key now"))
    held = service.core._sessions["agent-1"]
    await settled(lambda: not held.turns)
    await held.noted()
    assert (await service.row()).title == "use <secret> now"
    await service.core.close("agent-1")
    lab.projects.close()


@scenario
async def test_a_session_that_is_closed_or_not_held_can_be_named(
    tmp_path: Path,
) -> None:
    before = Service(Lab(tmp_path))
    info = await before.start()
    await say(before, info.session_id, "Look at the data", "m1")
    await before.launcher.close(info.session_id)
    updated = (await line(before, info.session_id)).updated_at
    closed = await rename(before, info.session_id, "While closed")
    assert (closed.title, closed.state, closed.updated_at) == (
        "While closed",
        "closed",
        updated,  # a name is no activity: the list keeps its order
    )
    await before.launcher.shutdown()

    after = Service(before.lab, before.runtime)  # this one never held it
    lab = after.lab
    # cleaned before it is cut, so the cut leaves no part of a key or of a folder
    typed = f"{Path.home()}/n {lab.folder}/x {KEY}"
    named = await rename(after, info.session_id, typed)
    assert named.title is not None and named.title.startswith("~/n <project>/x ")
    assert KEY[:12] not in named.title
    seen = await after.launcher.open(lab.ref, info.session_id)
    assert seen.title == named.title  # a session that is only read shows it too
    assert (await rename(after, info.session_id, "")).title == "Look at the data"
    await after.launcher.shutdown()


@scenario
async def test_a_runtimes_name_takes_over_from_the_words_and_not_from_the_persons(
    tmp_path: Path,
) -> None:
    before = Service(Lab(tmp_path), Talking())
    info = await before.start()
    await say(before, info.session_id, "Look at the data", "m1")
    await before.launcher.shutdown()

    after = Service(before.lab, before.runtime)
    assert isinstance(after.runtime, Talking)
    after.runtime.name = "What the runtime calls it"
    await after.resume(info.session_id)
    assert (await line(after, info.session_id)).title == "What the runtime calls it"
    await rename(after, info.session_id, "Mine")
    await after.launcher.close(info.session_id)
    await after.resume(info.session_id, "r3")  # the runtime names it again
    assert known_by(await line(after, info.session_id)) == ("Mine", True, False)
    without = (await line(after, info.session_id)).title_without_name
    assert without == "What the runtime calls it"
    back = await rename(after, info.session_id, "")
    assert back.title == "What the runtime calls it"
    await after.launcher.shutdown()


@scenario
async def test_reading_a_session_a_crash_left_open_keeps_its_names_apart(
    tmp_path: Path,
) -> None:
    before = Service(Lab(tmp_path))
    info = await before.start()
    await say(before, info.session_id, "Look at the data", "m1")
    await rename(before, info.session_id, "Mine")
    await before.launcher.shutdown()
    write(before.lab.folder, "UPDATE agent_sessions SET state = 'idle'")

    after = Service(before.lab, before.runtime)
    await after.launcher.open(after.lab.ref, info.session_id)  # writes the line
    await after.core._sessions[info.session_id].noted()
    assert (await line(after, info.session_id)).state == "closed"
    # the shown name was not written where the runtime's own goes
    assert (await rename(after, info.session_id, "")).title == "Look at the data"
    await after.launcher.shutdown()


@scenario
async def test_a_conversation_that_the_runtime_names_is_not_unused(
    tmp_path: Path,
) -> None:
    before = Service(Lab(tmp_path), Talking())
    info = await before.start()
    await before.launcher.shutdown()

    after = Service(before.lab, before.runtime)
    assert isinstance(after.runtime, Talking)
    after.runtime.name = "Said elsewhere"  # as in a terminal, outside this record
    await after.resume(info.session_id)
    assert known_by(await line(after, info.session_id)) == (
        "Said elsewhere",
        False,
        False,
    )
    await after.launcher.shutdown()


# Which never said a thing ----------------------------------------------------------


@scenario
async def test_a_session_nobody_spoke_in_reads_as_unused_after_a_restart(
    tmp_path: Path,
) -> None:
    before = Service(Lab(tmp_path))
    info = await before.start()
    await before.launcher.shutdown()

    after = Service(before.lab, before.runtime)
    assert known_by(await line(after, info.session_id)) == (None, False, True)
    await after.launcher.open(after.lab.ref, info.session_id)
    assert (await line(after, info.session_id)).unused is True
    await after.resume(info.session_id)
    assert (await line(after, info.session_id)).unused is True
    await after.launcher.shutdown()


@scenario
async def test_a_line_that_says_nothing_of_it_is_taken_for_used_and_named_by_the_log(
    tmp_path: Path,
) -> None:
    before = Service(Lab(tmp_path))
    info = await before.start()
    await say(before, info.session_id, "Look at the data", "m1")
    await before.launcher.shutdown()
    write(before.lab.folder, "UPDATE agent_sessions SET opening = ''")

    after = Service(before.lab, before.runtime)
    assert known_by(await line(after, info.session_id)) == (None, False, False)
    await after.resume(info.session_id)
    assert (await line(after, info.session_id)).title == "Look at the data"
    await after.launcher.shutdown()


@pytest.mark.parametrize(
    ("said", "name", "expected"),
    [
        (None, "", (None, False, True)),
        (None, "Mine", (None, False, True)),
        ("Look at the data", "", ("Look at the data", False, False)),
        ("Look at the data", "Mine", ("Mine", False, False)),
        ("", "", (None, False, False)),
    ],
)
def test_a_fork_is_listed_by_what_its_source_is(
    tmp_path: Path,
    said: str | None,
    name: str,
    expected: tuple[str | None, bool, bool],
) -> None:
    @scenario
    async def body() -> None:
        service = Service(Lab(tmp_path))
        info = await service.start()
        if said is not None:
            await say(service, info.session_id, said, "m1")
        await rename(service, info.session_id, name)
        fork = await service.fork(info.session_id)
        assert known_by(await line(service, fork.session_id)) == expected
        await service.launcher.shutdown()

    body()


@scenario
async def test_a_conversation_resumed_as_a_new_session_takes_its_name_along(
    tmp_path: Path,
) -> None:
    service = Service(Lab(tmp_path))
    info = await service.start()
    await say(service, info.session_id, "Look at the data", "m1")
    await rename(service, info.session_id, "Mine")
    await service.launcher.close(info.session_id)
    service.change(lambda draft: draft.remove_session(info.session_id))

    again = await service.resume(info.session_id)
    assert again.session_id != info.session_id
    assert known_by(await line(service, again.session_id)) == ("Mine", False, False)
    await service.launcher.shutdown()


# A line that was edited, and a store that was older --------------------------------


@scenario
async def test_an_edited_name_is_text_to_show_and_nothing_else(tmp_path: Path) -> None:
    service = Service(Lab(tmp_path))
    info = await service.start()
    edited = "\u202eevil\x00\nsecond" + "x" * 10_000
    for column in ("given_name", "title", "opening"):
        write(service.lab.folder, f"UPDATE agent_sessions SET {column} = ?", edited)
        title = (await line(service, info.session_id)).title
        assert title is not None and title.startswith("evil secondx")
        assert len(title) == MAX_NAME
        write(service.lab.folder, f"UPDATE agent_sessions SET {column} = NULL")
    # so is what the session is called without the person's name
    for column in ("title", "opening"):
        write(
            service.lab.folder,
            f"UPDATE agent_sessions SET given_name = 'Mine', {column} = ?",
            edited,
        )
        row = await line(service, info.session_id)
        assert row.named and row.title == "Mine"
        assert row.title_without_name is not None
        assert row.title_without_name.startswith("evil secondx")
        assert len(row.title_without_name) == MAX_NAME
        write(
            service.lab.folder,
            f"UPDATE agent_sessions SET given_name = NULL, {column} = NULL",
        )
    # a name that shows nothing is none
    write(
        service.lab.folder,
        "UPDATE agent_sessions SET given_name = ?, opening = 'Words'",
        " \u202e ",
    )
    row = await line(service, info.session_id)
    assert (row.named, row.title, row.title_without_name) == (False, "Words", None)
    # what is not text names nothing, and the line is still shown
    write(
        service.lab.folder,
        "UPDATE agent_sessions SET given_name = ?, title = ?, opening = ?",
        b"\x00\x01",
        b"\x02",
        b"\x03",
    )
    assert known_by(await line(service, info.session_id)) == (None, False, False)
    await service.launcher.shutdown()


@scenario
async def test_a_store_from_before_the_names_keeps_its_sessions_and_takes_them(
    tmp_path: Path,
) -> None:
    with pytest.MonkeyPatch.context() as older:
        older.setattr(store_module, "MIGRATIONS", store_module.MIGRATIONS[:6])
        lab = Lab(tmp_path)
        folder = lab.folder
        write(
            folder,
            "INSERT INTO agent_sessions (session_id, native_id, run_id, provider, "
            "created_at, updated_at, state, policy) VALUES ('old', 'n', 'r', 'fake', "
            "'2026-01-02T00:00:00Z', '2026-01-02T00:00:00Z', 'closed', '{}')",
        )
        lab.projects.close()
    lab.projects = Projects(lab.data, port=4100, detector=no_hazard)  # upgraded
    lab.records = AgentRunRecords(lab.projects)
    service = Service(lab)
    assert known_by(await line(service, "old")) == (None, False, False)
    assert (await rename(service, "old", "Named now")).title == "Named now"
    await service.launcher.shutdown()
