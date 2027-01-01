"""A session's command that waits, put to the person in the session (ADR 0003, section
3; ADR 0002, section 8).

The command engine keeps the command and decides what comes of it. Here it becomes a
request of kind ``workspace`` in the session that sent it, the person's answer goes
back to the engine, and the request ends when its command stops waiting. A request that
the bridge makes void, as by a Stop, ends its command.
"""

import asyncio
import logging
import unicodedata
from collections.abc import Mapping
from pathlib import Path
from typing import Any, Final, NamedTuple

from isd_agent_bridge.core import Core
from isd_agent_bridge.errors import AdapterError
from isd_agent_bridge.interface import ApprovalOption, ApprovalReply, ApprovalRequest
from isd_agent_bridge.redact import REMOVED
from isd_studio.commands_api import find_project
from isd_studio.job_reads import Hide
from isd_studio.workspace.commands import Commands, Refused, Reply
from isd_studio.workspace.projects import Project, Projects
from isd_workspace_protocol import Actor

__all__ = ["SessionQuestions"]

_log = logging.getLogger(__name__)

_PERSON: Final = Actor(kind="person")
_OPTIONS: Final = [  # no "allow for this session": ADR 0017
    ApprovalOption(id="allow-once", label="Allow once"),
    ApprovalOption(id="deny", label="Deny"),
    ApprovalOption(id="deny-and-stop", label="Deny and stop the turn"),
]
_SENTENCE: Final = 500  # characters of the sentence on a card
_TEXT: Final = 200  # and of one text among its details
_FIRST: Final = 17  # of a long list or object, the entries shown at its start
_LAST: Final = 2  # and at its end, with one line between that says how many are not
_BREAKS: Final = "\t\n\r\u2028\u2029"
_NOT_THERE: Final = "Studio no longer has this question."
_NO_EDIT: Final = "What Studio asks about cannot be changed: allow it or deny it."
_REASON_LOST: Final = (
    "Your reason did not reach the agent: the command had ended already."
)
_NOTHING_LEFT: Final = "The job had ended already, so there was nothing left to cancel."
# letters and signs that show as nothing, beside the control and format characters
_BLANKS: Final = "\u115f\u1160\u2800\u3164\uffa0"
# what stands for a sign that the agent wrote while a card's signs are counted: as long
# as the sign and of no text, so that Studio hides and cuts around it as around the sign
_FILL: Final = "<" + "\ue000" * (len(REMOVED) - 2) + ">"


class _Put(NamedTuple):
    """A request that is in its session."""

    session: str
    project: str  # its UUID
    command: str
    operation: str
    sent: int  # its place among what the engine took, which a Stop voids by


class SessionQuestions:
    """The commands of one service that wait for the person. It is the command engine's
    ``listener`` and the bridge's ``workspace_approvals``, and is made on the service's
    event loop."""

    core: Core  # set by whoever makes the bridge, before any session asks

    def __init__(self, commands: Commands, projects: Projects) -> None:
        self._loop = asyncio.get_running_loop()
        self._commands = commands
        self._projects = projects
        self._put: dict[str, _Put] = {}  # by approval ID
        self._answering: set[str] = set()  # the person's answer is on its way
        self._over: set[str] = set()  # ended before they were put
        commands.listener = self

    # the engine's word, from whatever thread the command is in -------------------------

    def waits(
        self,
        project: Project,
        command_id: str,
        approval_id: str,
        request: Mapping[str, Any],
    ) -> None:
        session = request["actor"].get("session")
        if session is None:
            return
        # made here, where the project's folder may be looked at
        asked = _card(approval_id, session, request, project.folder)
        put = _Put(
            session, project.uuid, command_id, request["operation"], request["sent"]
        )
        self._loop.call_soon_threadsafe(self._ask, asked, put)

    def settled(self, approval_id: str) -> None:
        self._loop.call_soon_threadsafe(self._end, approval_id)

    def _ask(self, asked: ApprovalRequest, put: _Put) -> None:
        # a Stop may have come while the request was on its way here
        over = asked.approval_id in self._over
        if over or self._commands.voided(put.session, put.sent):
            return
        try:
            self.core.ask_workspace(asked.session_id, asked)
        except Exception as error:  # noqa: BLE001 - as of a session that is not held
            _log.warning("a command's question was not put: %s", type(error).__name__)
        else:
            self._put[asked.approval_id] = put

    def _end(self, approval_id: str) -> None:
        put = self._put.get(approval_id)
        if put is None:
            self._over.add(approval_id)
        elif approval_id not in self._answering:  # ``answer`` sees to its own
            del self._put[approval_id]
            self.core.end_workspace(put.session, approval_id)

    # the bridge's word (``WorkspaceApprovals``) ---------------------------------------

    def mark(self) -> int:
        """A point from which a Stop of a turn that starts now voids what is asked."""
        return self._commands.mark()

    def stopped(self, session_id: str, since: int) -> None:
        """The person stopped a turn: nothing that the session sent from ``since`` until
        now can be approved."""
        self._commands.void_waiting(session_id, since)

    async def answer(self, reply: ApprovalReply) -> None:
        """Give the person's answer to the command engine. Raises where it cannot be
        taken now, and then the request waits again."""
        put = self._put.get(reply.approval_id)
        if put is None:
            raise AdapterError(_NOT_THERE)
        if reply.updated_input is not None:
            raise AdapterError(_NO_EDIT)
        allow = reply.option == "allow-once"
        words = "" if allow else (reply.message or "").strip()
        self._answering.add(reply.approval_id)
        try:
            came = await asyncio.to_thread(self._decide, put, allow, words)
        finally:
            self._answering.discard(reply.approval_id)
        self._put.pop(reply.approval_id, None)
        if came is None or came.result.replayed:  # decided before this answer
            self.core.end_workspace(put.session, reply.approval_id)
            if words:  # so that the window does not say that the agent has them
                self.core.notice(
                    put.session,
                    "reason-not-delivered",
                    _REASON_LOST,
                    approval_id=reply.approval_id,
                )
        elif allow and came.result.error is not None:
            message = came.result.error.message
            self.core.notice(
                put.session,
                "command-not-applied",
                message,
                approval_id=reply.approval_id,
            )
        elif allow and came.unchanged and put.operation == "jobs.cancel":
            self.core.notice(
                put.session,
                "nothing-to-cancel",
                _NOTHING_LEFT,
                approval_id=reply.approval_id,
            )

    async def expire(self, approval_id: str) -> None:
        """A request is void: no yes counts for its command from here."""
        self._commands.drop(approval_id)
        put = self._put.pop(approval_id, None)
        if put is not None:  # written now, and by the next read where this cannot
            await asyncio.to_thread(self._write_down, put)

    def _decide(self, put: _Put, allow: bool, words: str) -> Reply | None:
        try:
            project = find_project(self._projects, put.project, self._projects.get)
            if words:  # made plain, short and free of paths, as a card's text is
                words = _cut(Hide(project.folder).text(_plain(words)), _SENTENCE)
            return self._commands.answer(
                project, put.command, _PERSON, allow=allow, words=words
            )
        except Refused as refused:
            raise AdapterError(refused.message) from refused

    def _write_down(self, put: _Put) -> None:
        project = find_project(self._projects, put.project, self._projects.get)
        self._commands.status(project, put.command, _PERSON)


def _card(
    approval_id: str, session_id: str, request: Mapping[str, Any], folder: Path
) -> ApprovalRequest:
    """The request that asks about a command: the engine's sentence, and below it what
    the command names and takes."""
    hide = Hide(folder)
    command = _shortened(
        {"op": request["operation"], **request["args"], **request.get("shown", {})}
    )
    shown = _shown(command, hide)
    return ApprovalRequest(
        approval_id=approval_id,
        session_id=session_id,
        turn_id=None,
        item_id=None,
        kind="workspace",
        title=_cut(hide.text(_plain(request["words"])), _SENTENCE),
        detail={
            "command": shown,
            "targets": _shortened(
                [_cut(_plain(uri), _TEXT) for uri in request["targets"]]
            ),
            # counted in what is sent: a sign that is cut away is not seen
            "agent_signs": _signs(
                {"command": shown}, {"command": _shown(command, hide, _FILL)}
            ),
        },
        options=_OPTIONS,
        raw={},
    )


def _shortened(value: Any) -> Any:
    """``value`` with the middle of each long list and object left out, and said so."""
    if isinstance(value, dict):
        value = {key: _shortened(item) for key, item in value.items()}
    elif isinstance(value, list):
        value = [_shortened(item) for item in value]
    else:
        return value
    left = len(value) - _FIRST - _LAST
    if left <= 1:  # a line that says "1 more" would save nothing
        return value
    said = f"… {left} more …"
    if isinstance(value, list):
        return [*value[:_FIRST], said, *value[-_LAST:]]
    entries = list(value.items())
    more = "…"
    while more in value:
        more += "…"
    return dict([*entries[:_FIRST], (more, said), *entries[-_LAST:]])


def _shown(value: Any, hide: Hide, sign: str = REMOVED) -> Any:
    """``value``, some of it text from outside, as a card may show it, with ``sign`` in
    the place of each ``REMOVED`` that came with it."""
    if isinstance(value, str):
        return _cut(hide.text(_plain(value).replace(REMOVED, sign)), _TEXT)
    if isinstance(value, list):
        return [_shown(item, hide, sign) for item in value]
    if isinstance(value, dict):
        kept: dict[str, Any] = {}
        for key, item in value.items():
            name = _shown(key, hide, sign)
            while name in kept:  # two names that read alike: both are shown
                name = f"{name} (again)"
            kept[name] = _shown(item, hide, sign)
        return kept
    return value


def _signs(shown: Any, filled: Any) -> list[dict[str, Any]]:
    """Where what is sent holds signs that the agent wrote, as ``written_signs`` says
    it. ``filled`` is ``shown`` made with ``_FILL`` in the place of the agent's signs,
    so the signs that only ``shown`` has are the agent's, and the others Studio's."""
    found: list[dict[str, Any]] = []

    def look(value: Any, other: Any, at: list[str | int], in_name: int) -> None:
        count = in_name
        if isinstance(value, str):
            count += value.count(REMOVED) - other.count(REMOVED)
        if count > 0:
            found.append({"at": at, "count": count})
        if isinstance(value, dict):
            pairs = zip(value.items(), other.items(), strict=True)
            for (key, item), (name, twin) in pairs:
                names = key.count(REMOVED) - name.count(REMOVED)
                look(item, twin, [*at, key], names)
        elif isinstance(value, list):
            for index, (item, twin) in enumerate(zip(value, other, strict=True)):
                look(item, twin, [*at, index], 0)

    look(shown, filled, [], 0)
    return found


def _plain(text: str) -> str:
    """``text`` without what would show it as other than it is: control and format
    characters, the direction marks among them. A line's end becomes a space."""
    return "".join(
        " " if character in _BREAKS else character
        for character in text
        if character in _BREAKS
        or character not in _BLANKS
        and unicodedata.category(character) not in ("Cc", "Cf", "Cs")
    )


def _cut(text: str, most: int) -> str:
    """``text``, with its middle left out where it is longer than ``most``."""
    if len(text) <= most:
        return text
    first = (most - 1) * 2 // 3
    return f"{text[:first]}…{text[len(text) - (most - 1 - first) :]}"
