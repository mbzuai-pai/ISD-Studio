# ADR 0014: A resumed session is found by its conversation, in the data folder

- **Status:** Accepted
- **Date:** 2026-12-27
- **Issue:** #140 (F02)
- **Supersedes:** two texts of one accepted record. Everything not quoted stands.
  - [ADR 0006](0006-credentials-permissions-and-session-tokens.md), section 5: "which notes when an external session was last used and writes nothing else". Point 1 below says what the project's owner writes. The sentence has not been true since #221, with which the owner writes the record of a session as it makes one.
  - [ADR 0006](0006-credentials-permissions-and-session-tokens.md), section 5, the row of the table:
    ```text
    | A session without grants in this data directory is resumed | It resumes with the project's defaults (view on, no MCP grants), and the panel says so. |
    ```
    It still holds, but not after the project's settings were started again (point 3).

## Context

ADR 0006 keeps every permission setting in the data folder, because an agent can write the project folder. It does not say where a resume learns which session it resumes. The index of sessions is in `.isd/` (ADR 0002, section 11), which an agent can write under Codex's `project` preset and under `full`, and two things follow from taking a session's ID from it.

- A copy of a project has the same index. Resumed there under the same ID, a session has a record in two projects. The policy cannot tell which is meant and drops both, so the original's session ends with nobody having touched it.
- An agent that edits the index can put the ID of a session with `full` on the row of its own conversation and have that preset at the next resume.

## Decision

1. The project's owner writes in the project's file in the data folder a record of each session that Studio starts, before its runtime starts: that it runs inside Studio, the preset that new sessions start with and the view grant; and, once the runtime has named it, what the runtime calls its conversation. A runtime can put another conversation in a session's place (Codex does where it has no record of the old one), and the record keeps every name the session's conversation has had. The owner also notes when an external session was last used. It writes nothing else.
2. Nothing in `.isd/` says which session a resumed conversation is, or what it may do. A resume names a conversation, and the record of this project's file that has it gives the session: its ID, its preset, its grants and whether the person ended its use of Studio. A name that is a UUID is one name in every spelling a runtime takes.
3. A conversation that no record of this project's file has is from elsewhere: from the project this one was copied from, from another installation or from a terminal. Its session gets a new ID with the project's defaults (view on, no MCP grants), and the panel says so. Where a record of another project has the conversation, or that cannot be told (a file cannot be read, or another project's settings were once started again, which set its records aside), the runtime forks it, into a new conversation that begins with its history, and does not go on in it: what is done here is not written into the other project's conversation. After this project's settings were started again, such a conversation is refused, one begun in a terminal included, since nobody can say any more which of them had been held to less. The refusal says that the person can start a new session and that the old conversation stays readable.
4. A session ID is one project's: a session is not started under an ID that another project's file has. A conversation is one session's: a name that another record has, in this project or another, is not recorded again, so that a fork that came back as what it was made from is refused.

## Consequences

- A moved project keeps its UUID and so its file: its sessions resume under their IDs. A copy has a new UUID and no file: a session resumed there is a new one, and a fork while the original's file has the conversation. Another installation has neither: a new session with the defaults.
- A record of a fork has the fork's name and not its source's. The row of the conversation that was forked, chosen again, is forked again, unless what builds the list points the row at the fork. That happens in a copy. Once any project's settings were started again, it also happens in every other project with every conversation that it has no record of, a terminal's included: Studio forks those from then on.
- After the settings were started again, Studio resumes no conversation that was begun in a terminal before or since. The terminal still does.
- The files in the data folder hold the runtimes' names of conversations. They are not secrets, and the files are the person's alone.
- **The fork was tried against a stand-in only.** A stand-in for Codex's app-server shows `thread/fork` asked with the new session's folder as its working directory and the source's entry unchanged after a turn on the fork. That the original's conversation is untouched is the promise here; a real Codex has to show it before the window offers a resume in a copied project. There is no Claude Code adapter yet, so nothing of this was tried with it.
- Nothing in the released service starts or resumes an agent session yet. The wiring that will has to call these in this order: the record, the token, the runtime, the conversation's name.

## Alternatives

- **Keep the time a session was made, in the data folder, to tell which are older than a start-again.** A time does not say which conversation a session is, so the index in `.isd/` would still say which record applies.
- **Take the ID from the index and refuse only an ID that another project holds.** The index, which an agent can write, would still hand one conversation another's preset.
- **Go on in the original's conversation from a copy, with the defaults.** The copy would write into the original's conversation, and the original would resume with what was done elsewhere.
