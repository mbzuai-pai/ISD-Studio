"""The command core's gate, answered by the policy (ADR 0006, section 4)."""

from collections.abc import Iterator
from dataclasses import dataclass
from itertools import product
from pathlib import Path
from typing import Any

import pytest

from isd_studio.policy import operations as policy_operations
from isd_studio.policy.decide import decide
from isd_studio.policy.model import (
    PRESETS,
    Ask,
    Call,
    Grant,
    Maker,
    SessionRecord,
    Snapshot,
    TargetInfo,
)
from isd_studio.workspace import gate, store
from isd_studio.workspace.commands import (
    Affected,
    Commands,
    Question,
    Refused,
    Reply,
)
from isd_studio.workspace.content import Content
from isd_studio.workspace.hazard import Hazard
from isd_studio.workspace.ids import new_ulid
from isd_studio.workspace.operations import OPERATIONS
from isd_studio.workspace.projects import Project, Projects
from isd_studio.workspace.words import TO_ALLOW, say
from isd_workspace_protocol.commands import Command, Target
from isd_workspace_protocol.state import Actor

PERSON = Actor(kind="person")
LOCAL = Actor(kind="local")
AGENT = Actor(kind="agent", session="s1")


def test_every_operation_of_the_core_has_a_row_in_the_policys_table() -> None:
    assert set(OPERATIONS) <= set(policy_operations.OPERATIONS)


def test_every_reason_the_policy_gives_for_asking_is_listed_with_what_would_allow_it() -> (
    None
):
    # Every operation, asked by each actor who can be asked about, on a target of every
    # maker and label setter, from outside the folder, under each preset.
    makers = [
        Maker("person"),
        Maker("local"),
        Maker("agent", "s1"),  # the session that asks
        Maker("agent", "s2"),
        Maker("job"),
        Maker("migration"),
        Maker("unknown"),
    ]
    targets = [
        TargetInfo("isd://p/dataset/1", made_by, setter)
        for made_by in makers
        for setter in (None, *makers)
    ]
    reasons = set()
    for operation in policy_operations.OPERATIONS:
        for actor, preset, target in product((LOCAL, AGENT), PRESETS, targets):
            call = Call(
                actor,
                operation,
                "p",
                project_known=True,
                targets=(target,),
                outside_folder=True,
                scope="x",
            )
            record = SessionRecord("s1", "p", preset, closed=False)
            decision = decide(call, Snapshot({"s1": record}))
            if isinstance(decision, Ask):
                reasons.add(decision.reason)
    assert reasons == set(TO_ALLOW)


@pytest.mark.parametrize("words", [w for w in TO_ALLOW.values() if w is not None])
def test_what_would_allow_a_call_reads_on_after_to_allow_it(words: str) -> None:
    filled = words.format(scope="x")
    assert filled[0].islower() and not filled.endswith(".")


@pytest.mark.parametrize(
    ("asked", "expected"),
    [
        (
            Ask("jobs.submit", (), "submits_job", Grant("jobs.submit", "probe.train")),
            "let this session run probe.train jobs",
        ),
        (
            Ask("artifacts.export", (), "exports", Grant("artifacts.export", "/out")),
            "let this session export to /out",
        ),
        # no grant could cover it: ``local`` has none, and a session none without a scope
        (Ask("artifacts.export", (), "exports"), None),
        (
            Ask("workspace.label", (), "preset_asks"),
            "choose wider limits for the session",
        ),
        (Ask("workspace.label", (), "changes_person_label"), None),
        (Ask("workspace.label", (), "a reason a newer policy gives"), None),
    ],
)
def test_a_question_names_what_would_allow_it(asked: Ask, expected: str | None) -> None:
    assert gate._to_allow(asked) == expected


def found(
    actor: dict[str, Any], studio: store.StudioWrite | None = None
) -> store.Maker:
    return store.Maker(actor, 1, "an.operation", studio)


@pytest.mark.parametrize(
    ("maker", "expected"),
    [
        (found({"kind": "person"}), Maker("person")),
        (found({"kind": "local"}), Maker("local")),
        (found({"kind": "agent", "session": "s2"}), Maker("agent", "s2")),
        (found({"kind": "studio"}, "migration"), Maker("migration")),
        (found({"kind": "studio"}, "job"), Maker("job")),
        (found({"kind": "studio"}, "watcher"), Maker("unknown")),
        (found({"kind": "studio"}), Maker("unknown")),
        (found({"kind": "unknown"}), Maker("unknown")),
        (found({"kind": "of a newer Studio"}), Maker("unknown")),
        (None, Maker("unknown")),
    ],
)
def test_a_maker_is_put_to_the_policy_as_the_store_tells_it(
    maker: store.Maker | None, expected: Maker
) -> None:
    info = gate._target(Affected("isd://p/dataset/1", maker, "L", maker))
    assert (info.made_by, info.label_set_by) == (expected, expected)


def test_a_thing_without_a_label_has_no_setter() -> None:
    info = gate._target(Affected("isd://p/dataset/1", None, None, None))
    assert info.label_set_by is None


def test_every_target_of_a_question_reaches_the_policy_with_both_its_makers() -> None:
    agent = found({"kind": "agent", "session": "s2"})
    person = found({"kind": "person"})
    targets = (
        Affected("isd://p/dataset/1", agent, "A", person),
        Affected("isd://p/dataset/2", person, "B", agent),
    )
    call = gate._call(Question(AGENT, "workspace.label", "p", targets, True))
    assert call.targets == (
        TargetInfo("isd://p/dataset/1", Maker("agent", "s2"), Maker("person")),
        TargetInfo("isd://p/dataset/2", Maker("person"), Maker("agent", "s2")),
    )


def test_a_source_the_question_does_not_place_is_taken_to_be_outside() -> None:
    # No operation of the core imports yet. One that does must not be let through
    # because nothing said where its source is.
    call = gate._call(Question(AGENT, "datasets.import", "p", (), True))
    record = SessionRecord("s1", "p", "project", closed=False)
    decision = decide(call, Snapshot({"s1": record}))
    assert isinstance(decision, Ask) and decision.reason == "outside_folder"


def no_hazard(folder: Path) -> list[Hazard]:
    return []


@pytest.fixture
def project(private_data_directory: Path) -> Iterator[Project]:
    """A project with one dataset."""
    content = Content(Projects(private_data_directory, port=4100, detector=no_hazard))
    number = content.create_project("Lab", actor=LOCAL)["id"]
    assert isinstance(number, int)
    content.import_dataset(
        number, filename="a.csv", text="id,sequence\nr1,ACGU\n", actor=LOCAL
    )
    yield content.projects.get(number)
    content.close()


@dataclass
class Settings:
    """The person's settings, as the gate reads them at the time of asking."""

    project: str
    preset: str | None = "project"  # None: the session is not one Studio knows

    def __call__(self) -> Snapshot:
        if self.preset is None:
            return Snapshot()
        record = SessionRecord("s1", self.project, self.preset, closed=False)
        return Snapshot({"s1": record})


@pytest.fixture
def settings(project: Project) -> Settings:
    return Settings(project.uuid)


@pytest.fixture
def commands(settings: Settings) -> Commands:
    return Commands(gate.policy_gate(settings), OPERATIONS)


def labelling(project: Project, text: str | None) -> Command:
    """A new command that labels the dataset as it is now; None takes its label off."""
    with project.store.read() as db:
        version = db.execute("SELECT version FROM datasets").fetchone()[0]
    return Command(
        protocol=1,
        id=new_ulid(),
        op="workspace.label",
        targets=[Target(uri=f"isd://{project.uuid}/dataset/1?v={version}")],
        args={"label": text},
    )


def label(
    commands: Commands,
    project: Project,
    actor: Actor,
    text: str | None,
    *,
    can_wait: bool = True,
) -> Reply:
    command = labelling(project, text)
    return commands.execute(project, command, actor, can_wait=can_wait)


@pytest.mark.parametrize(
    ("since", "comes_of_it"),
    [("ask", "applied"), ("read-only", "denied"), (None, "expired")],
)
def test_an_answer_is_decided_by_the_settings_as_they_are_then(
    project: Project,
    settings: Settings,
    commands: Commands,
    since: str | None,
    comes_of_it: str,
) -> None:
    settings.preset = "ask"
    waits = label(commands, project, AGENT, "Main")
    assert waits.result.status == "pending_approval"
    for other in (AGENT, LOCAL):
        with pytest.raises(Refused):
            commands.answer(project, waits.result.command, other, allow=True)
    settings.preset = since  # None: the session is gone
    reply = commands.answer(project, waits.result.command, PERSON, allow=True)
    assert reply is not None
    result = reply.result
    assert (result.error.code if result.error else result.status) == comes_of_it


def question(commands: Commands, project: Project, reply: Reply) -> dict[str, Any]:
    """What the person was asked to decide, as a read of the command gives it."""
    assert reply.result.status == "pending_approval"
    read = commands.status(project, reply.result.command, PERSON)
    assert read is not None and read.request is not None
    return read.request


def said(reply: Reply) -> str:
    assert reply.result.status == "rejected" and reply.result.error is not None
    assert reply.result.error.code == "denied"
    return reply.result.error.message


def test_the_persons_label_is_asked_about_and_an_agents_own_is_not(
    project: Project, commands: Commands
) -> None:
    assert label(commands, project, AGENT, "First").result.status == "applied"
    assert label(commands, project, AGENT, "Second").result.status == "applied"
    assert label(commands, project, PERSON, "Mine").result.status == "applied"
    for actor in (AGENT, LOCAL):
        waiting = label(commands, project, actor, "Theirs")
        asked = question(commands, project, waiting)
        assert (asked["reason"], asked["grant"]) == ("changes_person_label", None)
        refused = label(commands, project, actor, "Theirs", can_wait=False)
        assert said(refused) == say("needs_the_person_only")


def test_a_session_that_asks_first_is_told_what_would_let_it(
    project: Project, commands: Commands, settings: Settings
) -> None:
    settings.preset = "ask"
    words = "choose wider limits for the session"
    asked = question(commands, project, label(commands, project, AGENT, "New"))
    assert (asked["reason"], asked["grant"]) == ("preset_asks", words)
    refused = label(commands, project, AGENT, "New", can_wait=False)
    assert said(refused) == say("needs_the_person", grant=words)


def test_the_settings_are_read_when_the_question_is_asked(
    project: Project, commands: Commands, settings: Settings
) -> None:
    settings.preset = "read-only"
    refused = label(commands, project, AGENT, "New")
    assert said(refused) == say("denied_session_read_only")
    settings.preset = None
    refused = label(commands, project, AGENT, "New")
    assert said(refused) == say("denied_session_closed")
    settings.preset = "full"
    assert label(commands, project, AGENT, "New").result.status == "applied"


def test_a_refused_command_stays_refused_and_a_new_one_is_decided_again(
    project: Project, commands: Commands, settings: Settings
) -> None:
    # what the refusal tells a caller who cannot wait for the person
    settings.preset = "ask"
    command = labelling(project, "New")
    refused = said(commands.execute(project, command, AGENT, can_wait=False))
    settings.preset = "project"
    again = commands.execute(project, command, AGENT, can_wait=False)
    assert said(again) == refused
    anew = label(commands, project, AGENT, "New", can_wait=False)
    assert anew.result.status == "applied"


def test_a_label_set_with_the_service_secret_is_the_persons_to_an_agent(
    project: Project, commands: Commands
) -> None:
    assert label(commands, project, LOCAL, "Script").result.status == "applied"
    asked = question(commands, project, label(commands, project, AGENT, "Mine"))
    assert asked["reason"] == "changes_person_label"
    assert label(commands, project, LOCAL, "Again").result.status == "applied"


# A change that the person approved (ADR 0011) ------------------------------------------


def allow(commands: Commands, project: Project, waiting: Reply) -> None:
    reply = commands.answer(project, waiting.result.command, PERSON, allow=True)
    assert reply is not None and reply.result.status == "applied"


def asks(
    commands: Commands, project: Project, text: str | None, actor: Actor = AGENT
) -> Reply:
    """The change waits for the person, as one of a label that is not its sender's."""
    reply = label(commands, project, actor, text)
    assert question(commands, project, reply)["reason"] == "changes_person_label"
    return reply


@pytest.mark.parametrize("owner", [PERSON, LOCAL], ids=["person", "local"])
def test_a_yes_does_not_hand_a_label_over(
    project: Project, commands: Commands, owner: Actor
) -> None:
    assert label(commands, project, owner, "Main").result.status == "applied"
    allow(commands, project, asks(commands, project, "Base"))
    allow(commands, project, asks(commands, project, "Other"))
    asks(commands, project, "Third")
    refused = label(commands, project, AGENT, "Third", can_wait=False)
    assert said(refused) == say("needs_the_person_only")


@pytest.mark.parametrize("owner", [PERSON, LOCAL], ids=["person", "local"])
def test_the_place_of_a_label_taken_off_with_a_yes_is_still_theirs(
    project: Project, commands: Commands, owner: Actor
) -> None:
    assert label(commands, project, owner, "Main").result.status == "applied"
    allow(commands, project, asks(commands, project, None))
    allow(commands, project, asks(commands, project, "Mine"))
    asks(commands, project, "Again")


@pytest.mark.parametrize("sender", [AGENT, LOCAL], ids=["agent", "local"])
def test_a_yes_does_not_hand_the_persons_label_to_its_sender(
    project: Project, commands: Commands, sender: Actor
) -> None:
    # an agent that can read the service record is ``local`` (ADR 0008)
    assert label(commands, project, PERSON, "Main").result.status == "applied"
    for text in ("Base", "Other", None, "Again"):
        allow(commands, project, asks(commands, project, text, sender))
    asks(commands, project, "Third", sender)


def test_a_label_stays_whose_it_was_for_the_service_secret_too(
    project: Project, commands: Commands
) -> None:
    assert label(commands, project, LOCAL, "Script").result.status == "applied"
    allow(commands, project, asks(commands, project, "Base"))
    # a script's label was never protected from a script
    assert label(commands, project, LOCAL, "Script 2").result.status == "applied"
    assert label(commands, project, PERSON, "Mine").result.status == "applied"
    allow(commands, project, asks(commands, project, "Base"))
    waiting = label(commands, project, LOCAL, "Script 3")
    assert question(commands, project, waiting)["reason"] == "changes_person_label"


def test_it_ends_when_the_person_sets_the_label_or_takes_it_off(
    project: Project, commands: Commands
) -> None:
    assert label(commands, project, PERSON, "Main").result.status == "applied"
    allow(commands, project, asks(commands, project, "Base"))
    assert label(commands, project, PERSON, None).result.status == "applied"
    assert label(commands, project, AGENT, "Free").result.status == "applied"
    assert label(commands, project, AGENT, None).result.status == "applied"
    assert label(commands, project, AGENT, "Still free").result.status == "applied"


def test_an_agents_own_label_stays_its_own_through_a_yes(
    project: Project, commands: Commands, settings: Settings
) -> None:
    settings.preset = "ask"  # asked for the session's sake, not the label's
    for text in ("First", "Second", None, "Third"):  # the first where there was none
        allow(commands, project, label(commands, project, AGENT, text))
    settings.preset = "project"
    assert label(commands, project, AGENT, "Fourth").result.status == "applied"


def test_whose_the_label_is_counts_as_it_was_when_the_yes_was_given(
    project: Project, commands: Commands, settings: Settings
) -> None:
    assert label(commands, project, AGENT, "First").result.status == "applied"
    settings.preset = "ask"
    waiting = label(commands, project, AGENT, "Second")
    for text in ("Mine", "First"):  # the person makes it theirs, with the same text
        assert label(commands, project, PERSON, text).result.status == "applied"
    allow(commands, project, waiting)
    settings.preset = "project"
    asks(commands, project, "Third")


def test_an_approved_change_is_still_marked_after_a_restart(
    private_data_directory: Path,
) -> None:
    def opened() -> Content:
        return Content(Projects(private_data_directory, port=4100, detector=no_hazard))

    first = opened()
    number = first.create_project("Lab", actor=LOCAL)["id"]
    assert isinstance(number, int)
    first.import_dataset(
        number, filename="a.csv", text="id,sequence\nr1,ACGU\n", actor=LOCAL
    )
    project = first.projects.get(number)
    commands = Commands(gate.policy_gate(Settings(project.uuid)), OPERATIONS)
    assert label(commands, project, PERSON, "Main").result.status == "applied"
    allow(commands, project, asks(commands, project, "Base"))
    first.close()

    second = opened()
    project = second.projects.get(number)
    commands = Commands(gate.policy_gate(Settings(project.uuid)), OPERATIONS)
    asks(commands, project, "Other")
    second.close()


def damage(project: Project, reply: Reply, record: bytes) -> None:
    """The record of ``reply``'s command as a hand that writes ``.isd/`` can leave it."""
    # through the store's own connection: another one's write would close the project
    with project.store.transaction({"kind": "studio"}, "files.changed") as tx:
        tx.db.execute("DROP TRIGGER decided_commands_are_never_changed")
        tx.db.execute(
            "UPDATE commands SET result = CAST(? AS TEXT) WHERE id = ?",
            (record, reply.result.command),
        )


def damaged_own_label(
    project: Project, commands: Commands, record: str | bytes, *, taken_off: bool
) -> int:
    """An agent's own label, or the place it took it from, whose command's record is then
    ``record``: were that ignored, the agent would not be asked about it."""
    reply = label(commands, project, AGENT, "First")
    if taken_off:
        reply = label(commands, project, AGENT, None)
    rev = project.store.revisions()[-1].rev
    if isinstance(record, str):
        record = record.format(rev=rev).encode()
    damage(project, reply, record)
    return rev


@pytest.mark.parametrize("taken_off", [False, True], ids=["there", "taken off"])
@pytest.mark.parametrize(
    "record",
    [
        '{{"label_set_in": "{rev}"}}',  # SQLite would take the text for the number
        '{{"label_set_in": {rev}.0}}',
        '{{"label_set_in": [{rev}]}}',
        '{{"label_set_in": true}}',
        '{{"label_set_in": null}}',
        '{{"label_set_in": {{}}}}',
        "[]",
        "7",
        "not JSON",
        b"\xff",
    ],
)
def test_a_damaged_mark_counts_as_the_persons(
    project: Project, commands: Commands, record: str | bytes, taken_off: bool
) -> None:
    rev = damaged_own_label(project, commands, record, taken_off=taken_off)
    with project.store.transaction({"kind": "studio"}, "files.changed") as tx:
        setter, kept = tx.label_setter(rev)
    assert (setter.actor, kept) == ({"kind": "unknown"}, True)
    asks(commands, project, "Second")
    assert label(commands, project, PERSON, "Mine").result.status == "applied"


def test_a_record_that_is_not_there_says_nothing_that_can_be_trusted() -> None:
    # a table remade without its constraints can hold no result at all
    assert store._label_mark(None) == 0  # type: ignore[arg-type]


@pytest.mark.parametrize("revision", [999, 0, -1, 10**30])
def test_a_mark_that_names_no_revision_counts_as_the_persons(
    project: Project, commands: Commands, revision: int
) -> None:
    record = f'{{{{"label_set_in": {revision}}}}}'
    damaged_own_label(project, commands, record, taken_off=False)
    allow(commands, project, asks(commands, project, "Second"))
    asks(commands, project, "Third")  # and a yes does not make it known
