# ADR 0017: How an answer is recorded, and what "for this session" covers

- **Status:** Accepted; partly superseded by 0019 (2026-12-27) and 0020 (2026-12-28)
- **Date:** 2026-12-27
- **Issue:** #100
- **Supersedes:** three texts of one accepted record. Everything not quoted stands.
  - [ADR 0002](0002-agent-adapter-interface.md), section 8: "F04 owns the matching rules; the first are the same command line in the same directory, the same file, the same tool and the same host." Point 3 below gives the rules.
  - [ADR 0002](0002-agent-adapter-interface.md), section 2, this line of `ApprovalRequest`, which the types below replace:
    ```text
    options: list[ApprovalOption]  # only what this runtime accepts for this request
    ```
  - [ADR 0002](0002-agent-adapter-interface.md), section 2, these two lines of `EventKind`, between which point 1 adds a kind:
    ```text
        "approval.requested",
        "approval.resolved",
    ```

## Context

- The record has a request and its end. It has no line for the answer, so an answer that the runtime never got is lost with the service, and nothing is on the disk when the runtime acts on a yes.
- Section 8 has the bridge keep "allow for this session" answers and leaves open exactly what one covers and how long it lasts. An approval is the one standing answer that lets an agent act without asking, so it must cover what the person was shown and nothing wider.

## Decision

1. **An answer is an event of its own, `approval.answered`.** It holds the request, the option, who answered (`person`, or `session-approval` with the approval's ID), the reason of a denial, and what was typed, without any answer that the request marks secret: those are named only. It is written before whoever asked gets the answer, a runtime or the workspace service. An answer that allows waits until it is on the disk, for two seconds at most, then goes through, and the person is told that it was not written in time. A refusal and a Stop never wait.

2. **`approval.resolved` says that whoever asked has the answer.** Where an answer was given and the request ends another way, because the service stopped or the session ended, `approval.resolved` keeps who answered in `source` and says why in `reason`: whether they got it is not known. Where giving it failed, the request waits again, and a later answer is a second `approval.answered`; the latest is the one that counts. Where an approval of the session had answered it, which leaves no caller to tell, a `notice` says that the request waits for the person: `approval-not-given`, with the request in `approval_id`.

3. **What "allow for this session" covers** is on the request as data, `session_scope`: a kind and its items, the same data that the bridge matches, so that a card cannot say less than the rule does. It holds no sentence of the runtime. A later request is answered from an approval only where one approval covers all of its items. The option is offered only where the items can be named:

   | Request | Covered | Not offered |
   | --- | --- | --- |
   | Command | The same command line, folder, kind of question (start, run again, part of a command, connection), host and protocol, and the same extra permissions and place to run where named. A request to run again that names no command is matched with its item's; a connection that names none, by host and protocol. | Nothing names a command or a host; input typed into a running command, since the request's line says what is typed and not what it goes into. |
   | File change | The files of the approved change, each with the same kind of change (add or update) and the same move target, while each path leads where it led. | A file is removed; a whole folder is asked for; no file is named; a path goes through a link below the working folder, or leads outside it by one. |
   | Tool, MCP tool | The same server and tool, with any arguments, and the card says so. | The request does not name both. |

   Nothing is offered, and no approval covers a request, where any part of what the rule would name was hidden (`<secret>`), by the runtime's adapter or by the bridge's own redaction: two commands that differ only in that part would be one command to the rule, and the person cannot see which of them they allow.

   It is offered for no other request: not permissions, questions, forms or the workspace service's requests, which have their own grants. A runtime's own "for this session" is not passed on. A command line is matched as it is written: Studio does not read it to guess whether it removes or exports anything.

4. **It lasts while the session is held open**, in the bridge's memory: closing the session, quitting Studio or a service that stops in any way ends it, and a resumed session starts with none. It also ends by the person's Revoke, at once, and, from the next turn, by a preset tighter than the one in force, for good: it stays listed with `suspended_by` until revoked. Under `read-only` and `full` nothing is offered or covered. The column `session_approvals` of the project's list shows what was given and grants nothing.

5. A Revoke and a suspension are `notice` events, `approval-revoked` and `approval-suspended`, with the approval's ID in `session_approval_id`.

The types that change:

```python
EventKind = Literal[
    "session.state",
    "session.configured",
    "turn.started",
    "turn.ended",
    "input.held",
    "input.withdrawn",
    "input.sent",
    "message.delta",
    "message.completed",
    "reasoning.delta",
    "reasoning.completed",
    "plan.updated",
    "tool.started",
    "tool.updated",
    "tool.ended",
    "command.started",
    "command.output",
    "command.ended",
    "file.changed",
    "approval.requested",
    "approval.answered",
    "approval.resolved",
    "usage",
    "notice",
    "error",
    "provider",
]


class SessionScope(BaseModel):
    """What "allow for this session" would cover."""

    kind: str  # "command", "file-change" or "tool"
    items: list[Json]


class ApprovalRequest(BaseModel):
    approval_id: str
    session_id: str
    turn_id: str | None
    item_id: str | None
    kind: ApprovalKind
    title: str
    detail: Json
    # only what this runtime accepts for this request, and "allow-session", which the
    # core offers, keeps and applies itself
    options: list[ApprovalOption]
    raw: Json
    session_scope: SessionScope | None = None  # where "allow-session" is offered


class SessionApproval(BaseModel):
    """An "allow for this session" answer, kept by the bridge."""

    session_approval_id: str
    kind: ApprovalKind
    rule: Json  # the request's session_scope
    from_approval: str
    given_at: datetime
    suspended_by: str | None = None  # the preset that ended its force
```

## Consequences

- The record tells "answered" from "the runtime has it", also after a crash between the two. A panel that reads only `approval.resolved` must not take every one with `source: "person"` for a delivered answer: `reason` says.
- A card can show exactly what would be covered. For a tool it must say that any arguments are.
- Someone who returns to a session that was closed is asked again for each command.
- Codex names the tool of an approval only in its sentence to the person. The adapter takes the name from the call that Codex has reported, where one tool alone fits the server and the arguments; otherwise the option is not offered.
- Codex's request does not say whether a command is to run outside the sandbox. Under the presets that ask, a command that is asked for is one that runs without the session's limits, and the card says so.
- The definition of a server that Studio passed to a session cannot change while the session is held open. A way to change it must end that server's approvals. A server of the runtime's own configuration is held to its name.

## Alternatives

- **A `notice` for an answer.** A notice is a sentence for the person; this is the evidence of what was allowed, and what is on the disk before anyone hears of it is decided by kind.
- **One `approval.resolved` for the answer and one for the delivery.** A request would be resolved twice.
- **Keep approvals in the data directory, over restarts and resumes.** Someone who comes back a week later would find a command allowed that they no longer remember; the price of memory is one question more for each command.
- **Match a command's arguments loosely, or a tool's exactly.** A loose command is wider than what was shown; the same arguments of a tool hardly ever come twice.
