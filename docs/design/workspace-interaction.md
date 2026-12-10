# Workspace interaction for version 2.0

- **Status:** Proposed
- **Date:** 2026-12-10
- **Issue:** B01 (M0)
- **Companion:** The [design system](design-system.md) defines the words, the actors, the shell, the tokens and the components used here. Read its sections 2 to 4 first.
- **Related:** [ADR 0002](../adr/0002-agent-adapter-interface.md) (what a runtime reports and accepts), [ADR 0003](../adr/0003-workspace-protocol.md) (what the workspace records and allows).

This document says how the workspace behaves. `Mod` is Command on macOS and Control on Windows and Linux. The interface never shows the word "Mod": it shows the real key, `⌘K` or `Ctrl+K`.

## 1. Selections, marks and references

**A selection** is a list of items of one resource, as ADR 0003 (section 5) defines it: ranges, base pairs, residues, features, rows or points; or a shape (a range on an axis, a rectangle, a lasso) where a view cannot list items. One range is the simplest case. Both strands of a stem, a base with its partner, and the residues around a pocket are each one selection with several items.

- A project has one selection. A new selection anywhere replaces it.
- Only a viewer's selection gesture selects (design system, section 6). Hovering, scrolling, placing a text cursor, changing tabs and moving keyboard focus never do.
- `Mod`-click, or Space on the position cursor, adds or removes one item. Shift-click, or Shift with an arrow key, extends the last range. The selection is set when the gesture ends, not while dragging.
- Escape in a viewer, or Clear in the selection bar, removes it.
- A selection is pinned to the version it was made on and keeps its items by number. If the artifact changes under it, the bar says "Made on v2; this is now v3" and offers Update. Update resolves the items again and names any that no longer exist. A selection is never moved silently.

**The selection bar** shows the selection's summary in the workspace's words, then its actions.

| Selection | Summary |
| --- | --- |
| One range | 18 nt of RNA-001 (35–52) |
| A stem | Stem 3 of RNA-001: 34–41 and 53–60, 8 pairs |
| Rows | 3 rows of table.csv |
| Residues outside the record | A:12–30 of complex.pdb, outside RNA-001 |

The actions are Add to message, Name…, Copy reference, Inspect and Clear. Add to message is a toggle: when the selection is in the tray it reads "In message" with a check, and pressing it takes the selection out. A single range or rectangle also has its ends as number fields.

**The position cursor.** Every data viewer has one, drawn as the design system's section 5.3 says. One set of keys works in all of them.

| Keys | Action |
| --- | --- |
| Arrow keys | Move the cursor by one item |
| Shift + arrow keys | Extend the selection |
| Home, End | First and last item of the row or the sequence |
| Page Up, Page Down | Ten items back or forward |
| `G` | "Go to" field: a position, a row number, a residue |
| Enter | Select the item under the cursor alone |
| Space | Add the item under the cursor to the selection, or take it out |
| `P` | In a structure view: add the partners of the selected bases |
| `Mod+A` | Select everything in the viewer |
| Escape | Clear the selection |

**The readout line** at the viewer's foot names what is under the pointer or the cursor, such as "A37 · paired with U58 · Stem 3 · SHAPE 0.42". Hovering never selects and never scrolls another view. A screen reader hears the readout on every move of the cursor, and the selection's summary whenever it changes.

**An agent mark** is what a session pointed at (`workspace.select` from an agent). Each session has at most one on a resource; a new one replaces it.

- Its chip reads "Agent · *session* · 35–52". The chip's menu has Add to message, Go to and Dismiss. Added to a message, the reference keeps its origin in its label: "Agent mark · RNA-001:35-52".
- A mark never scrolls the view. When it is out of sight, the viewer's edge shows "Agent mark ↓", which goes to it. A mark placed on a tab that is not in front gives that tab the unseen dot.
- Dismissing hides it and can be taken back: the toolbar's Marks menu lists the resource's marks, current and dismissed, with Show again.

**A highlight** is an agent's passing request to look at something. The resource's tab and Explorer row get a badge, and the conversation gets a row: "Agent asks you to look at Figure-2, panel B · Show". Show opens the tab and puts the position cursor there. Nothing moves until the person presses it, unless Follow is on for that session (section 5).

**A reference chip** has one of the reference states of ADR 0003 (section 1). Hover or focus shows its peek. A chip is a focus stop; Enter does what a click does.

| State | The chip adds | A click |
| --- | --- | --- |
| Current | nothing | In the conversation: shows it in the canvas, at its range, with the position cursor on it. The person's selection is not changed. Below 868 px this switches to Canvas. In the composer and the tray: pins its peek open, which has Open in canvas. |
| Stale: a newer version exists | "v2, now v4" | Opens the version it holds, read-only, with "Go to current". |
| Gone: a newer version exists and the earlier contents are not kept | "v2 not kept" | Opens the current version and says that it differs from what was referred to. |
| Missing: known, but its contents are absent or unreadable and no copy is kept | "file not found" | Pins its peek, which says where the file was and offers Locate…. |
| Unresolved: nothing in the project matches | "no match" | In the composer, opens the picker to choose. Elsewhere, the peek says so. |

**Labels.** Name… gives a selection or an artifact a label, such as `Figure-2` or `Cluster-B`, which `@` then finds. A label is unique in the project, and names of the form *Kind-number* are Studio's own; the field says so as the person types and offers the next free name. A labelled selection is frozen at the version it was made on. Labels are renamed and removed in the inspector and listed in Explorer under their resource.

## 2. Asking with context

```text
┌ Context ──────────────────────────────── View: shared ▾ ┐
│ [⟳ Selection · RNA-001 Stem 3 ×] [Your view · 3 tabs ×] │
│ [Figure-2 v2 ×]                                         │
│ New selection: RNA-001:12 · Replace · Add               │
└─────────────────────────────────────────────────────────┘
```

The context tray lists every attachment that will go with the message, one chip each, and the message sends exactly those. Each session has its own draft and tray.

1. **The selection chip.** While the session may see the person's view, a selection made in a viewer that does not edit puts a chip in the tray, labelled "Selection" with a follow glyph (provisional, Q2). It follows the selection until the draft begins: once the person types in the composer or adds another chip, the chip stays as it is. A selection made after that appears under the chips as an offer, "New selection: RNA-001:12 · Replace · Add", and is announced. Nothing already in a draft changes without the person choosing it. The chip's pin does the same by hand.
2. **Viewers that edit.** In the code editor, the document editor and a table being edited, a selection is for editing. It is attached only with Add to message or `Mod+L`.
3. **The view chip** reads "Your view · 3 tabs". Its peek lists the open tabs and the one in front, which is all it holds. Taking it off one message says "Not attached. The agent can still look at your view during this turn", because the agent's tools can read the view while the switch is on, and each such read is a row in the conversation.
4. **The view switch** at the tray's right end reads "View: shared" or "View: not shared". It is the `workspace.view` grant of ADR 0003 and covers the open tabs, the tab in front and the selection, on every path. Switched off, it takes effect at once: neither chip attaches by default, the agent's tools cannot read them, and the tray offers "+ Selection" and "+ Your view" to add either to this one message.
5. **A chip's peek shows exactly what is sent:** the reference and its version; any values that go inside the message, such as a range's sequence or a few rows, under "Sent in the message"; and otherwise "Sent as a reference. The agent reads it through Studio, and each read is shown." What may go inside a message is the project's data-transfer setting (F05).
6. **`@`** typed at the start of a word opens the picker. Only a pick makes a reference: it becomes a chip in the text and in the tray, which are one object in two places. Text that is typed or pasted and not picked stays text, so an e-mail address or `@property` is never a chip. Taking the chip out of the tray turns it back into text.
7. **Attach** offers "From the project…", which is the picker, and "From this computer…", which imports the file and then attaches it. Resources can also be dragged from Explorer or added from their menu.
8. **Sending.** Enter sends (provisional, Q9), Shift+Enter starts a new line, and `Mod+Enter` always sends. While text is being composed with an input method, Enter never sends. A setting swaps Enter and `Mod+Enter`. Send is unavailable only when there is nothing to send or a chip is unresolved or missing; it then stays focusable and gives the reason beside it.
9. **After sending**, the message shows its chips as they were sent, with their versions. The tray empties and the selection chip follows the selection again.
10. **The first message to a runtime in a project.** Before it is sent, a notice above the tray says: "This message and its context go to *provider* through *runtime*, under your own account." For that message Send reads "Send to *runtime*".
11. **`Mod+L`** goes to the composer from anywhere and adds the current selection if it is not in the message.

## 3. A turn

```text
┌ s1 ▾  Claude Code · running ●      Follow  Grants · 1  + ┐  40 px
│ You · 14:01                                              │
│   Is this stem conserved?  [RNA-001 Stem 3 · v1]         │
│ Agent · s1                                               │  turns: the
│   ▸ Read 3 files, ran 1 command · 22 s                   │  part that
│   ● Waiting for your decision · 0:40                     │  scrolls
├──────────────────────────────────────────────────────────┤
│ Request 1 of 1 …                                         │  at most 40 %
├──────────────────────────────────────────────────────────┤
│ Context                                 View: shared ▾   │
│ [⟳ Selection · RNA-001:12 ×] [Your view · 3 tabs ×]      │  two rows
├──────────────────────────────────────────────────────────┤
│ Ask about your data…                                     │  2 to 8 lines
│ Claude Code · model ▾   Preset ▾   Attach      Stop Send │
└──────────────────────────────────────────────────────────┘
```

| State | The panel shows | Controls | It ends when |
| --- | --- | --- | --- |
| Sending | The person's message, marked "Sending…" | none | The runtime accepts it. If it cannot, the message returns to the composer with the error. |
| Running | The live line: the current action, its last line of output and the elapsed time | Stop; the composer | The agent finishes, asks, fails, or is stopped. |
| Waiting for you | The live line reads "Waiting for your decision" with the waiting time; the request or question is pinned | The answers; Stop | The person answers. |
| Done | The turn summary (section 6) | Review, Undo, the turn's menu | |
| Stopped | "Stopped by you", then the summary of what was done until then, and the jobs it started that still run, each with Cancel | Review, Undo | |
| Interrupted | "Interrupted: the runtime stopped", or the service, then the same summary | Resume while the runtime still holds the session; otherwise New session from here | Resume returns it to Running. |
| Failed | The runtime's error in its own words, then the same summary | Retry, which sends the same message again | |

- **Activity.** The agent's actions between two pieces of its prose form one group. While it runs, the group shows the live line. When it ends, it collapses to one line, such as "Read 3 files, ran 2 commands · 48 s". A row is running, done, failed, denied or cancelled. A group with a failed or denied row stays open, and its line counts them with the danger icon: "ran 2 commands, 1 failed". A row opens to its input and output: a command and its output, a file and its diff, a tool call and its result. Studio shows the first and last 32 kB of a row's output; "Show all (1.2 MB)" opens the whole log from the run's folder.
- **Reading while it runs.** The panel follows new output only while the person is at the bottom. Scrolling up stops that, and a "Latest" button appears with the number of new items. Rows that collapse above or below never move what is being read: the first visible row keeps its place.
- **Stop** sits beside Send while a turn runs, and `Mod+.` does the same while focus is in the agent panel. Stopping cancels the turn's waiting requests and keeps what was done. It does not cancel jobs the turn started; they are listed with Cancel.
- **A message sent during a turn** goes to the running turn where the runtime accepts that, and its bubble says "Sent to the running turn". Otherwise Studio holds it. The composer says "Will be held until this turn ends" before it is sent. The held message shows under the turn, marked "Held", with Edit and Withdraw; sending again adds to it. It is sent by itself only when the turn ends as Done. After Stopped, Interrupted or Failed it returns to the composer as a draft, and the panel says so.
- **Model and preset.** A change applies from the next turn, and the composer says so. Tightening the preset during a turn offers "Stop the turn and apply now".
- **Time.** The summary gives working time and waiting time separately: "Worked 1 min 12 s · waited for you 40 s".

## 4. Requests and questions

Two things ask the person to decide. A runtime asks before an action that its preset does not cover (ADR 0002). Studio's workspace policy asks before a consequential operation (ADR 0003, section 3): overwriting a version made by another actor (the person, another session, a local tool, or a change Studio could not attribute), removing or exporting an artifact, submitting a job, importing from outside the project folder, or changing a label the person set. An agent that overwrites its own earlier version is not asked.

```text
┌ Request 1 of 2 ─────────────────────────────────── ‹ › ┐
│ Claude Code asks to run a command                      │
│ ┌────────────────────────────────────────────────────┐ │
│ │ pip install umap-learn==0.5.7                 Edit │ │
│ └────────────────────────────────────────────────────┘ │
│ In       the project environment (.venv)               │
│ Needs    network: pypi.org                             │
│ Agent's reason   "UMAP is not installed."              │
│ If you deny, tell the agent why (optional) [_________] │
│ [Allow once] [Allow for this session] [Deny]           │
│ [Deny and stop]                                        │
│ "For this session" covers: pip install into .venv      │
└────────────────────────────────────────────────────────┘
```

- **Place.** The pending request is part of the panel's layout, between the turns and the tray. It does not float. It shows one request at a time, the oldest first, with "1 of 2" and previous and next; any of them can be answered first. Its body shows twelve lines and then "Show all".
- **Focus.** A request never takes focus when it arrives. `F6` into the agent panel lands on it when one waits, and `Mod+Shift+R` goes to it from anywhere. After an answer, focus moves to the next request, or to the composer when none is left.
- **Contents.** Who asks; the exact command, path or address, in monospace and in full; where it runs; what it needs beyond the project, such as a network address or a path outside the folder; and the agent's reason where the runtime gives one, marked as the agent's words. A workspace request also names its target, the target's current version and who made that version: "Studio asks before Agent · s1 replaces your v2 of Figure-2".
- **Answers** have equal weight: none has the primary fill, none is bound to Enter alone, and Escape answers nothing, so typing cannot approve by accident. Their order is fixed: Allow once, Allow for this session, Deny, Deny and stop; then any the runtime adds, under the runtime's own labels. An answer the runtime or the policy does not accept is not shown.
- **"Allow for this session"** appears only when the runtime or the policy states what it will cover, and the card says that in words before the person chooses. It is never offered for removing or exporting.
- **Editing.** Where the runtime allows it, the command can be edited. After an edit the answers are "Allow once, as edited", Deny, and Deny and stop. The record keeps both texts.
- **The reason for a denial** is typed in the field above the answers and goes back to the agent with Deny or with Deny and stop.
- **Grants** in the session header lists the session's standing grants: what each covers, when it was given, and Revoke, which takes effect at once. A later action covered by one says so on its row: "Allowed by your grant: pip install into .venv". The status bar shows the preset and the number of grants, and its network item states what is true, such as "Network: asks first · 1 exception".
- **Nothing times out** in the interface, and nothing is answered for the person. A request is cancelled when the person stops the turn that asked, when the session ends, or when the service restarts.

| What happened | The record that stays in the turn |
| --- | --- |
| Allowed once, or by a session grant | "You allowed this once · 14:02", then the action's row with its result |
| Allowed after an edit | Both texts, the agent's and the person's |
| Denied; denied and stopped | The answer, with the reason if one was given |
| Cancelled | "Cancelled: you stopped the turn", or the session ended, or Studio restarted |
| A workspace request, allowed, but its target changed meanwhile | "Not applied: Figure-2 changed after this was asked (now v4)". The agent sees the refusal. |
| A workspace request, answered after its turn ended | "Applied. The agent sees this at its next turn." A turn that ends normally leaves its workspace requests waiting. |

- **A question** from the agent is a `QuestionCard` in the same place: the question, its fields or choices, Send answer and Skip. The turn waits for it. Skip tells the agent that the person chose not to answer. Studio adds no questions of its own about scientific choices.
- **The person's own consequential actions** go through `ConfirmDialog` under the same policy.
- **What an answer can promise.** Until Studio isolates an agent's process (F03), these answers decide what the runtime does when it asks; a command that is allowed to run could still do more than it says (ADR 0003, section 8). The preset chooser and the Grants list say this in one sentence. Choosing the preset without sandbox or prompts shows what it turns off and asks the person to confirm, each time.

## 5. What the agent changes

- **Changes apply at once**, within the session's permissions (provisional, Q3). They are not proposals to accept one by one. Section 4 says what asks first.
- **Out of view.** An artifact changed while not in view gets the unseen dot on its tab and its Explorer row, and a collapsed folder that contains one shows a hollow dot. A canvas that is not shown is out of view.
- **In view.** The viewer updates in place. Scroll position and selection stay. Each changed part gets a change marker, and the toolbar says "Changed by Agent · s1 · 2 places", with previous and next, Compare and Mark as seen. Dot and markers clear when the changed parts have been on screen in the tab in front, when the person steps through them or opens Compare, or with Mark as seen. A viewer that holds unsaved edits is not reloaded; the bar of section 7 appears instead.
- **What an agent opens** becomes a background tab with the unseen dot, and the tab's menu says which session opened it. It never comes to the front by itself, also when the canvas is empty: Start then lists it. A session keeps at most eight background tabs that the person has not visited; a ninth closes the oldest of them, which stays reachable from its card in the conversation.
- **Rendering what was made** (plan section 19). An artifact card in the conversation shows a rendering of the artifact, its tab is already open in the background, and with Follow on it comes to the front.
- **What an agent selects** becomes an agent mark, and what it highlights becomes a badge and a link (section 1). The person's selection is untouched.
- **Follow** is a switch in the session header, off by default (provisional, Q4). It names that session, and turning it on for one session turns it off for any other. While it is on, that session's requests to look at something change the visible tab and its scroll position, never the selection or keyboard focus, and the viewer's toolbar says "Following Agent · s1 · Stop". Changing tabs by hand turns it off, and it ends with the session.

## 6. Undo, Review and History

**The turn summary** closes every agent turn, also one that was stopped, interrupted or failed. It lists:

- artifacts created and changed, with versions: "Figure-2 v2 → v3";
- "Also changed in the folder": files that are not registered. Studio does not keep their earlier contents and cannot restore them; Register… keeps them from now on;
- commands run, jobs submitted, packages installed and network addresses reached, as far as the runtime reported them;
- working and waiting time, and the usage or cost the runtime reports.

Where the workspace only knows who probably made a change, the summary says "probably".

**Review** opens one tab for the turn: its artifacts in a list, and the differences of the chosen one beside it.

**Undo** opens the undo list and changes nothing yet. Each line is one step and its outcome:

```text
Undo this turn
  ✓ Restore Figure-2 to v2             now v3, made by this turn
  ✓ Remove umap.csv                    created by this turn; History can bring it back
  ☐ table.csv: you changed it after this turn (v4).   Restore v2 anyway
  –  analysis.py cannot be undone: Studio kept no earlier copy
  –  Not undone: 2 commands, 1 job, 1 package installed into .venv
                                            [Cancel] [Undo 2 of 4]
```

- Each step is an ordinary workspace command: a restore, or a removal that archives the artifact and deletes its file, which a restore brings back (ADR 0003, section 6). Ticking "anyway" is the person's answer to the policy's question about replacing another actor's version, so no second dialog follows.
- If something changes between the list and the button, that step is skipped and the result says so.
- Any turn can be undone, not only the last. What later turns or the person changed shows as "changed after this turn".
- Afterwards the summary reads "Undone by you · 14:20" with Redo, which restores the turn's versions through the same kind of list. The turn's artifact cards read "Restored to v2" or "Removed by Undo". A tab that shows a removed artifact stays open, marked "Removed", with Restore.
- `Mod+Z` belongs to the editors. Outside them it does nothing.

**When a control cannot work**, a sentence takes its place: "Earlier contents not kept, so this cannot be undone."

**History** in the dock lists every recorded change, newest first, grouped by day; the changes of one turn fold under that turn. It filters by actor, artifact and kind. A row has Open at this version, which opens a read-only tab with "Go to current", Compare, and Restore. Restore says what it will do, "Restore Figure-2 to v2 as a new version, v5", and loses nothing, so it is an ordinary button; when it would replace another actor's version it asks through `ConfirmDialog`. Grants given and revoked, marks dismissed and packages installed through an allowed command are rows too. The inspector shows the same list for one artifact.

## 7. Changes that collide

Each edit names the versions it was based on (ADR 0003). If the person saves over something that changed in the meantime, or the viewer holds unsaved edits when a change arrives, the viewer shows a bar: "Figure-2 changed while you were editing (Agent · s1, v3)", with Compare, Keep mine and Take theirs.

- **Keep mine** saves the person's edits as the newest version. The other version stays in History.
- **Take theirs** first saves the person's edits as a version of their own, then makes the other version the newest. The bar says that nothing is lost either way.
- `Mod+S` while the bar shows moves focus to the bar and saves nothing.
- If the agent's edit is the stale one, its row says so, and the agent sees the refusal and can retry.

## 8. Sessions

| State | Shown in the switcher as | The composer |
| --- | --- | --- |
| Idle | the name | ready |
| Running | the pulsing dot, "running" | ready; a message is passed on or held (section 3) |
| Waiting for you | a static dot, "needs a decision" | ready |
| Ended | "ended" | "New session from here" |
| No longer held by the runtime | "read-only" | "New session from here" |
| External: an agent outside Studio | "(external)" | none: Studio shows its record and cannot send to it |

- Each session has its own draft, tray, pending requests, grants and Follow switch. The selection belongs to the project.
- When a session that is not in the panel waits, a line at the top of the panel says "s2 needs a decision · Show". The status bar counts waiting requests across sessions; its preset and grants are those of the session in the panel.
- A new session's empty panel shows the runtime and its sign-in state, the preset, the view switch and the three ways in (section 9). The runtime is chosen when a session starts; the model can change within a session.
- "New session from here", in a turn's menu, starts a session whose history ends at that turn, where the runtime can branch. From a read-only session it starts a session whose first message carries Studio's summary of the old one and its references, which the person can edit before sending.

## 9. Starting points

Start offers the three ways in: a question to the agent, a workflow as an editable first message, and the manual tools. All three stay available afterwards: `/` at the start of an empty message lists the workflows and Studio's skills, the Tools view lists the tools, and the command field finds all of them. The runtime's own skills are listed in the session header's menu. A finished turn or session can be saved as a workflow from the turn's menu.

## 10. When something is missing

| Situation | What the person sees |
| --- | --- |
| No runtime installed | What Studio looked for, and a link to the runtime's own installation instructions. Studio installs nothing itself (ADR 0001). |
| Runtime not signed in | The runtime's own sign-in command or flow, and the ways of signing in that Studio supports for it (ADR 0001). Studio never asks for a subscription credential. |
| Sign-in expires during a session | The turn becomes Interrupted and shows the same sign-in step; Resume afterwards. |
| Unsupported runtime version | The version found and the supported range. |
| The runtime stops during a turn | The turn becomes Interrupted, with Resume if the runtime still holds the session. |
| A rate or usage limit is reached | The runtime's notice and, where it reports one, the time the limit resets. The draft is kept. |
| No network | The tools that run on this machine keep working. A runtime that needs the network says so in its own words; Studio does not retry silently. |
| Studio's service stops | Every region says "Studio's service has stopped" with Restart. Unsaved edits stay in their viewers. Running turns become Interrupted and waiting requests are cancelled. |
| The disk is full, or the folder cannot be written | The action that failed names the path. Nothing half-written is registered. |
| The project is read-only | A line under the top bar says why, what still works and how to fix it. |
| The project is open in another Studio | The same line, with "Show the other window". |
| The folder is a copy of another project | A one-time notice: "This is a copy. Its history is its own from here on." |

The manual tools work in every case in which Studio's service runs.

## 11. Keyboard

| Keys | Action |
| --- | --- |
| `Mod+K`, `F1` | Search and commands. `F1` works everywhere. |
| `Mod+O`, `Mod+,` | Switch project; Settings |
| `Mod+B`, `Mod+J`, `Mod+I`, `Mod+Shift+A` | Sidebar, dock, inspector, agent panel. Below 868 px the last one switches between Canvas and Agent. |
| `Mod+Shift+F` | The Search view |
| `Mod+L` | Go to the composer, adding the selection |
| Enter, Shift+Enter, `Mod+Enter` | In the composer: send, new line, send |
| `Mod+.` | With focus in the agent panel, stop the turn. With focus in a tool tab that has a running job, cancel the job. Elsewhere, nothing. |
| `Mod+Shift+R` | Go to the pending request |
| `Mod+Enter`, `Mod+E` | In a tool tab: run, export |
| `Mod+S`, `Mod+F` | In a viewer: save, find |
| `Mod+1` to `Mod+9` | The first to ninth tab of the focused tab group |
| `Ctrl+Tab`, `Ctrl+Shift+Tab` | Next and previous tab |
| `Mod+W` | Close the tab; with no tab, nothing |
| `Mod+\`, `Mod+Shift+\` | Split to the right; split downward |
| `F6`, `Shift+F6` | Next and previous region |
| `Mod+=`, `Mod+-`, `Mod+0` | Interface zoom |
| Escape | Close the topmost peek, menu, sheet or overlay. Otherwise, in a data viewer, clear the selection. It never discards a draft. |
| The keys of section 1 | Move the position cursor and select, in every data viewer |
| `Alt` + arrow keys, `+`, `-`, `0` | In the 3D view: turn, zoom, reset |

- Focus decides what a key does. Whatever a stop key stopped is named in a toast and announced.
- **In the terminal** every key goes to the shell, except `F6`, `Shift+F6` and `F1`. On macOS the Command combinations stay Studio's, since a shell does not use them.
- **In the code editor and the document editor** a key the editor binds goes to the editor: `Mod+B` and `Mod+I` are bold and italic in a document. Every other key reaches Studio, and `F1` always does.
- No shortcut uses Control and Alt together, which is how some keyboard layouts type brackets.
- Every shortcut is also a command in the command field and, for tabs and regions, an item in a menu. No action depends on a key.
- The keys are defaults (provisional, Q6) and can be changed in Settings.
- On macOS `Mod+W` must be taken from the window's default Close item, or it closes the window; the window closes with `Mod+Shift+W`.

## 12. The terminal

The terminal in the dock is the person's own shell, started in the project folder with the person's own environment. It is not the agent's: Studio does not type into it or read from it, and what the person runs there is outside the presets, exactly as in a terminal outside Studio. It is also where a person signs in to a runtime (ADR 0001). The agent's commands and their output appear in the conversation, and a job's log appears with the job. Files changed from the terminal show up in the project as "Changed outside Studio".

## 13. Sequence, 2D structure and 3D structure

```text
┌ RNA-001 · v1 · Structure: rna001.pdb ▾ · Colour by: SHAPE ▾ · [2D] [3D] ··· ⓘ ┐
│ position  1        10        20        30        40 …                        │
│ sequence  G G C A U C …                                    tracks: scroll →  │
│ SHAPE     ▁ ▃ ▇ ▅ ▂ ▁ …                                                      │
├──────────────────────────────────────┬───────────────────────────────────────┤
│ 2D  Drawing ▾   + − Fit   Labels     │ 3D  Ribbon ▾   ← → ↑ ↓ + − Reset      │
│        (planar drawing)              │        (model)                        │
├──────────────────────────────────────┴───────────────────────────────────────┤
│ A37 · paired with U58 · Stem 3 · SHAPE 0.42            0 ░▒▓█ 1  SHAPE       │
│ Stem 3 of RNA-001: 34–41 and 53–60, 8 pairs   [In message ✓] Name… Copy ···  │
└──────────────────────────────────────────────────────────────────────────────┘
```

A record's tab always shows its sequence and tracks. Where the project holds a secondary structure or a 3D structure *of* that record (ADR 0003, section 6), the toolbar offers **2D** and **3D**. Studio draws structures; which predictors exist is not its decision (plan section 2). The Tools view has **Structure**, which opens these views for a chosen record.

- **Layout.** The tracks lie across the top, at least 96 px high, with a divider below them. The 2D and 3D views sit side by side under them while each keeps 320 px; in a narrower tab they share the space behind a 2D and 3D switch. Either can also open as a tab of its own.
- **Which structure.** A record can have several: a file, a dataset column, the result of a run, the models of an ensemble. The Structure menu lists them by source and version, and an ensemble adds "Model 1 of 20". The menu opens on the structure last used for that record, or the newest.
- **One selection.** A selection made in any of the three views is the project's one selection, drawn in all three and shown once in the selection bar and the tray. The workspace translates between positions and the residue numbers of a 3D file. A residue the sequence lacks, or a position the model lacks, is drawn hollow and named in the selection bar, never mapped silently. Chains of a file that are not this record keep their own residue references and are summarised as "outside RNA-001".
- **Gestures.** Dragging selects only along the sequence: in the tracks and on the baseline of the arc diagram. In the planar drawing and the 3D model dragging moves the view (it pans the drawing and turns the model), so that one hand movement never means two things in the same picture. There, a click selects one base, Shift-click extends along the sequence, and `Mod`-click adds or removes one base. A double click takes the whole stem, both strands, or the whole loop. A pointer that moves less than 4 px is a click. A click on empty space does nothing.
- **Keys.** The position cursor and its keys (section 1) work in all three views, and the cursor is shown in all three at once. The 3D model turns with `Alt` and the arrow keys and with its buttons.
- **Names and numbers.** Studio numbers stems in sequence order and names loops by their kind: "Stem 3", "Hairpin loop 2", "Internal loop 1", "Multiloop". These are descriptions of the drawing, not biological names. The 2D drawing shows a tick and a number every ten positions and, with Labels on, the names. The 3D model labels the ends of the selection.
- **Keeping the selection in sight.** When the person selects in one view, the other two bring that selection into sight if it is not: the tracks scroll and the drawing pans. The 3D model never turns by itself; it shows "Selection is behind · Turn to it". An agent mark, a hover and a cursor move never scroll anything.
- **Colour by.** One control paints bases and residues with a track of the record on the heat tokens, with a signed track on the signed scale, or with a property in categories on the chart slots (design system, section 7). The legend sits on the readout line and states the scale and the track. Letters and edges follow the design system's section 5.3.
- **An agent's marks** appear in all three views.
- **2D.** A planar drawing by default, with an arc diagram and a base-pair matrix as alternatives. Pairs the planar drawing cannot show (pseudoknots) are drawn as crossing lines, and the arc diagram shows them all. The drawing zooms with its buttons, with `Mod` and the wheel, and with a pinch.
- **3D.** Representations (ribbon, sticks, surface) are a menu. Table opens the residue table: chain, number, base, position in the record and the value of the colouring track, with a checkbox to select each row. Without WebGL the viewer says so, and the tracks, the 2D view and the table still work.
- **Figures.** Export stores the view with the artifact (camera, representation, colouring, selection), so the same picture can be drawn again (ADR 0003, section 6).

## 14. Three walks through

**Asking about a stem.**

1. In RNA-001's tab the person double-clicks base 37 in the 2D drawing. Both strands of Stem 3 are outlined in the tracks, the drawing and the model. The selection bar reads "Stem 3 of RNA-001: 34–41 and 53–60, 8 pairs", and the tray shows "Selection · RNA-001 Stem 3", following.
2. The person starts typing "Is this stem conserved in the other records?". From the first character the chip no longer follows.
3. To check a value, the person clicks base 12. The selection moves there. The tray keeps the stem and offers "New selection: RNA-001:12 · Replace · Add". The person ignores the offer.
4. Enter. The message appears with the chips "RNA-001 Stem 3 · v1" and "Your view · 3 tabs".
5. The agent's answer names "RNA-014:30–37". A click on that chip opens RNA-014 and puts the position cursor on the range. The selection is still base 12.

**A request, a result and an undo.**

1. The agent wants to run `pip install umap-learn==0.5.7`. The request appears above the tray; the live line reads "Waiting for your decision". Focus stays in the composer, where the person was typing.
2. The person presses `Mod+Shift+R`, reads that "For this session" covers pip install into `.venv`, and chooses Allow for this session. Grants shows 1. Focus returns to the composer.
3. The agent writes `umap.py`, runs it and registers Figure-2. Its card shows a thumbnail, and its tab opens in the background with the unseen dot.
4. The summary reads: Created Figure-2 v1 and umap.py v1. Also changed in the folder: `cache/umap.npy`. Ran 3 commands. Installed umap-learn into `.venv`. Worked 1 min 12 s · waited for you 40 s.
5. Later the person edits Figure-2's caption, which makes v2, and then presses Undo on that turn. The list reads: "Figure-2: you changed it after this turn (v2). Remove anyway", unticked; "Remove umap.py", ticked; "Not undone: 3 commands, 1 package installed". The person presses Undo 1 of 2. Figure-2 stays.

**In a window 720 px wide.**

1. The canvas fills the window, with the composer strip at its foot: "0 chips", the field, Send.
2. The person drags across positions 35 to 52 in the tracks. The strip reads "1 chip · Added".
3. The person types a question into the strip and presses Enter. The strip shows the live line: "Reading RNA-001 · 4 s · Stop".
4. The agent asks to run a command. The strip shows "1 request waiting · Show", and the switch shows a dot on Agent. Show switches to Agent with focus on the request.
5. After the answer the person switches back to Canvas. The selection and the scroll position are as they were.
