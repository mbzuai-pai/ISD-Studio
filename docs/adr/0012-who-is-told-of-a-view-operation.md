# ADR 0012: Who is told of a view operation, and what is kept of it

- **Status:** Proposed
- **Date:** 2026-12-27
- **Issue:** C02 (#117), C05 (#120)
- **Supersedes:** five texts of one accepted record. Everything not quoted stands.
  - [ADR 0003](0003-workspace-protocol.md), section 3, Retries: "The service keeps every command's result." Below (7): not for every command.
  - [ADR 0003](0003-workspace-protocol.md), section 5: "The same operations from any other actor are bounded, and the result tells the caller which effect it had:" Below (5): one session is not told of one effect.
  - [ADR 0003](0003-workspace-protocol.md), section 5: "`workspace.open` opens a tab in the background, recorded with `opened_by` and, once it has been in front of its group, `visited`, up to a cap of unvisited tabs per session (open question 2). `workspace.close` closes only tabs that the same caller opened and the person has not visited." Below (1 to 4).
  - [ADR 0003](0003-workspace-protocol.md), section 5:
    ```text
    `workspace.follow` ("Follow the agent", naming one session or none), `workspace.dismiss` (hide a mark, or show a dismissed one again) and `workspace.freeze` (keep the current selection as `selection/<ULID>`) are the person's only (section 3).
    ```
    All of it stands but what `workspace.freeze` keeps. Below (6).
  - [ADR 0003](0003-workspace-protocol.md), section 5: "**The `workspace.view` grant** covers the person's focus, the person's tabs (those the person opened, and those another actor opened that have since been visited) and the current selection on every path to a session: the tools, `selection/current`, the stream's state channel and `state_after`." Below (5): the grant covers more.

## Context

ADR 0003 keeps every command's result and has a result say which effect it had. Two things show when the view operations are built from that.

- **The answers tell a session what the person has open.** Without `workspace.view`, a session could still learn it from being told that a tab is already open, from a refused `close`, from `visited`, from the cap, from whether a focus was shown, and from `follow_paused`, which is true while the person works in the canvas.
- **The results would be a record of what the person did.** Each tab opened and each thing selected would stay, with its time, in the project folder, which people copy and share. Nothing needs it.

## Decision

1. **An entry for each opener.** `open` in the stored state has one entry for each resource and opener: the person, each session, `local`. The person gets an entry of their own when they open a resource or bring another's tab to the front, and that opener's entry then says `visited`. The window shows one tab for a resource. A session is sent its own entries, and with `workspace.view` also the person's.
2. **A session's close takes only its own.** `workspace.close` from anyone but the person removes the caller's own entry, visited or not, and no other. So `open` and `close` from anyone but the person change and answer the same, whatever the person has open.
3. **The person's close takes the tab out of their window.** It removes the person's entry and hides every other entry of that resource. A hidden entry is sent to nobody but its own opener, and to that one only while it is a session without `workspace.view`, which so learns nothing of the close. An `open` by its opener shows it again. A hidden entry goes when its opener closes it or its session ends.
4. **The cap** is eight for a session and eight for `local`: of entries neither visited nor hidden, and for a session without `workspace.view` of all its entries, hidden ones too. The refusal is `conflict` and says what to do: "8 tabs you opened have not been looked at; close one first", or without the grant "8 tabs you opened are open; close one first".
5. **The grant also covers** `visited`, `follow_agent`, `follow_paused`, the new `focus_by` (whose request the person's focus follows), and whether a `focus` was shown. A session without it is sent `visited` null, `follow_agent` null, `follow_paused` false and `focus_by` null. The result of its `focus` has a null `effect`, shown or not, which means "not told, since the session may not see the person's view". With the grant it is `shown` or `asked`. Every other result of a view operation says its effect.
6. **`workspace.freeze` carries the selection** that the composer's tray shows (`source`, `items`, `shape`, `summary`), checks it as `workspace.select` checks one, and keeps that as `selection/<ULID>`. No form keeps whatever is current.
7. **What only sets the view is not kept.** `open`, `close`, `focus`, `follow`, `dismiss`, `highlight` and the person's `select` write no row in `commands`, applied or refused. The service remembers their results in memory for ten minutes, at most 100 for each sender, the oldest forgotten first; while it does, a known ID is answered as before (ADR 0010 says whom). Later, or after a restart, the same ID is applied as a new command. A `select` by anyone else, which makes a mark, and `freeze` are kept like any command, since what they make can be referred to later. The store has SQLite overwrite what it frees (`secure_delete`).

## Consequences

- A closed project's folder holds the view as it is, and the marks and frozen selections that were made, not a history of where the person looked.
- A client retries a view operation at once. One sent again after ten minutes or a restart is applied again and could undo a newer change.
- A session without the grant still sees `state_rev` count changes that it is not sent, as [the details](../design/workspace-protocol-details.md) say.
- The protocol gains two optional fields, `Result.effect` and `WorkspaceState.focus_by`.

## Alternatives

- **One entry for a resource, with a list of its openers.** `open`, `close` and the cap would each need a case for what the person has.
- **`asked` for a focus that was shown, to a session without the grant.** It says something untrue.
- **Keeping every result, as ADR 0003 says.** The record above.
