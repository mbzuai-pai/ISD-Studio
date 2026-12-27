# ADR 0012: Who is told of a view operation, and what is kept of it

- **Status:** Accepted; partly superseded by 0015 (2026-12-27)
- **Date:** 2026-12-27
- **Issue:** C02 (#117), C05 (#120)
- **Supersedes:** seven texts of one accepted record and its details. Everything not quoted stands. Point 4 also settles the tab cap of ADR 0003's open question 2.
  - [ADR 0003](0003-workspace-protocol.md), section 3, Retries: "The service keeps every command's result." Below (7): not for every command.
  - [ADR 0003](0003-workspace-protocol.md), section 5: "The same operations from any other actor are bounded, and the result tells the caller which effect it had:" Below (5): the operations stay bounded, and one session is not told of one effect.
  - [ADR 0003](0003-workspace-protocol.md), section 5: "`workspace.open` opens a tab in the background, recorded with `opened_by` and, once it has been in front of its group, `visited`, up to a cap of unvisited tabs per session (open question 2). `workspace.close` closes only tabs that the same caller opened and the person has not visited." Below (1 to 4).
  - [ADR 0003](0003-workspace-protocol.md), section 5:
    ```text
    `workspace.follow` ("Follow the agent", naming one session or none), `workspace.dismiss` (hide a mark, or show a dismissed one again) and `workspace.freeze` (keep the current selection as `selection/<ULID>`) are the person's only (section 3).
    ```
    All of it stands but what `workspace.freeze` keeps. Below (6).
  - [ADR 0003](0003-workspace-protocol.md), section 5: "**The `workspace.view` grant** covers the person's focus, the person's tabs (those the person opened, and those another actor opened that have since been visited) and the current selection on every path to a session: the tools, `selection/current`, the stream's state channel and `state_after`." Below (5), restated with more.
  - [The details of ADR 0003](../design/workspace-protocol-details.md), "Reading the state (section 5)": "The person, `local` and the service see all of it." Below (3): but for hidden entries.
  - [The details of ADR 0003](../design/workspace-protocol-details.md), "Reading the state (section 5)": "Marks and the follow switches are not the view, and every reader sees them." Below (5): marks still, the follow switches no longer.

## Context

ADR 0003 keeps every command's result and has a result say which effect it had. Two things show when the view operations are built from that.

- **The answers tell a session what the person has open.** Without `workspace.view`, a session could still learn it from being told that a tab is already open, from a refused `close`, from `visited`, from the cap, from whether a focus was shown, from whether `state_rev` moved, and from `follow_paused`, which is true while the person works in the canvas.
- **The results would be a record of what the person did.** Each tab opened and each thing selected would stay, with its time, in the project folder, which people copy and share. Nothing needs it.

## Decision

1. **An entry for each opener.** `open` in the stored state has one entry for each resource and opener: the person, each session, `local`. `workspace.open` from anyone but the person opens a tab in the background, its entry recorded with `opened_by`. The person gets an entry of their own when they open a resource or bring another's tab to the front, and a tab brought to the front of its group marks every opener's entry for it `visited`. While the person has an entry, its viewer and version are what the window shows, and another's `open` changes nothing there. While the person has none, the window shows the viewer and version of the entry opened last that is not hidden, and a tab the person brings to the front keeps them. The window shows one tab for a resource. A session is sent its own entries, and with `workspace.view` also the person's.
2. **What one is answered follows from one's own.** From anyone but the person these operations stay bounded, and `workspace.close` removes the caller's own entry, visited or not, and no other. What a session without `workspace.view` is answered, and what it is then sent, `state_rev` included, follow from the command and its own entries and marks alone. So every `open`, `close` or `focus` by anyone but the person that is not refused raises `state_rev` once, whatever it changed, a `focus` that only asks included; and an `open` of an entry the caller holds does the same to what it is sent (`effect`, order, viewer), hidden or not. A `focus` that is shown gives the person an entry and adds none for the session. What the person does to their view changes nothing that a session without `workspace.view` is sent but marks and `state_rev`.
3. **The person's close takes the tab out of their window.** It removes the person's entry and those of `local` and of ended sessions, and hides those of live sessions. A hidden entry is sent to its opener alone, whatever its grants, and the close changes nothing in how it is sent, its place in the order included. So the person, `local` and the service see all of the state but these. It goes when the opener closes it. Once its session has ended it is sent to nobody, and the next `open` or `close` that is applied removes it, also for a session that ended while no service ran. An `open` by its opener shows it again.
4. **The cap** is eight for a session and eight for `local`: of entries neither visited nor hidden, and for a session without `workspace.view` of all its entries, hidden ones too. The refusal is `conflict` and says what to do: "8 tabs you opened have not been looked at; close one first". Without the grant it says how many the session holds, which tells it nothing new, and that can be more than eight after the view was turned off: "12 tabs you opened are not closed, and the limit is 8; close some first".
5. **The grant.** `workspace.view` covers the person's focus, the person's tabs (those the person has an entry for) and the current selection on every path to a session: the tools, `selection/current`, the stream's state channel and `state_after`. It also covers `visited`, `follow_agent`, `follow_paused`, the new `focus_by` (whose request the person's focus follows) and whether a `focus` was shown. A session without it is sent `visited` null, `follow_agent` null, `follow_paused` false and `focus_by` null. The result of its `focus` has a null `effect`, shown or not, which means "not told, since the session may not see the person's view". With the grant it is `shown` or `asked`, and a replay says it only to a caller that held the grant when the command was applied and holds it now. Every other result of a view operation says its effect. A highlight and a request to look are signals to the person and `local` only. Marks are not the view, and every reader sees them.
6. **`workspace.freeze` carries the selection** that the composer's tray shows (`source`, `items`, `shape`, `summary`), checks it as `workspace.select` checks one, and keeps that as `selection/<ULID>`. No form of `freeze` keeps whatever is current.
7. **What only sets the view is not kept.** `open`, `close`, `focus`, `follow`, `dismiss`, `highlight` and the person's `select` write no row in `commands`, applied or refused. The service remembers their results in memory for ten minutes, at most 100 for each sender, the oldest forgotten first; while it does, a known ID is answered as before (ADR 0010 says whom). Later, or after a restart, the same ID is applied as a new command. A `select` by anyone else, which makes a mark, and `freeze` are kept like any command, since what they make can be referred to later. The store has SQLite overwrite what it frees (`secure_delete`).

## Consequences

- Studio keeps no history of the view of its own. What a message carried, or a session read, stays in that conversation's record (ADR 0002, section 11). Besides that, a project closed cleanly holds the view as it is, hidden entries included (an ended session's too until the next `open` or `close`), and the marks and frozen selections that were made. One copied while Studio runs, or after it was killed, can hold earlier views in `studio.sqlite3-wal`, and a copy of that log that the store set aside keeps them. On a network folder the file that can hold them is `studio.sqlite3-journal`.
- A client retries a view operation at once. One sent again after ten minutes or a restart is applied again and could undo a newer change.
- A session without the grant still learns from `state_rev` that something changed, and so, if it keeps asking, when the person is at work. It sees marks, their dismissal included.
- The window draws the row of a request to look from the call, not from its `effect`, which a session without the grant does not get. Two sentences of the interaction page's section 5 (what an agent can close, and the cap) change with the code.
- The protocol gains two optional fields, `Result.effect` and `WorkspaceState.focus_by`.

## Alternatives

- **One entry for a resource, with a list of its openers.** `open`, `close` and the cap would each need a case for what the person has.
- **`asked` for a focus that was shown, to a session without the grant.** It says something untrue.
- **Keeping every result, as ADR 0003 says.** A lasting record of what the person did, in a folder people copy.
