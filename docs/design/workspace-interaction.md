# Workspace interaction for version 2.0

- **Status:** Accepted
- **Date:** 2026-12-11
- **Issue:** B01 (M0)
- **Companion:** The [design system](design-system.md) defines the words, the actors, the shell, the tokens and the components used here. Read its sections 2 to 4 first.
- **Related:** [ADR 0001](../adr/0001-agent-runtime-authentication.md) (which sign-ins Studio supports, and what it must show), [ADR 0002](../adr/0002-agent-adapter-interface.md) (what a runtime reports and accepts), [ADR 0003](../adr/0003-workspace-protocol.md) (what the workspace records and allows).
- **Rests on:** the three ADRs as accepted on 2026-12-11. What sections 2 to 4, 8 and 10 say about a session that runs Claude Code follows the parts of ADR 0002 that stay provisional until the signed-in half of the Claude Code prototype (A03). B04 builds the Codex wording first, and A05 confirms or corrects the other before it ships.

This document says how the workspace behaves. `Mod` is Command on macOS and Control on Windows and Linux. The interface never shows the word "Mod": it shows the real key, `⌘K` or `Ctrl+K`. A session has a number, 1, 2 and so on in the order the project's sessions were started, and a name, taken from the first words of its first message, which the person can change. While a project has one session, the interface says "Agent" and shows no number. From the second session on each carries its number, the first included: chips, bars and marks write "Agent 1" and "Agent 2", and the list of sessions shows the number beside the name. A number once shown stays, also when the other sessions are gone. These documents write "Agent 1" throughout.

## 1. Selections, marks and references

**A selection** is a list of items, as ADR 0003 (section 5) defines it: ranges, base pairs, residues, features, rows or points; or a shape in data coordinates, or in an image's own pixels (a range on an axis, a rectangle, a lasso), where a view cannot list items. One range is the simplest case. Both strands of a stem, a base with its partner, and the residues around a pocket are each one selection with several items.

- A project has one selection. A new selection anywhere replaces it.
- A selection holds items of one record and of the structures registered as *of* that record, or items of one other resource. A click on a residue that the record does not cover (another chain of a complex) starts a new selection on the structure file and replaces the record's selection; the two are never mixed.
- In the stem-and-loop track a click on a segment selects that whole element, both strands of a stem included. A double click on a base in any structure view does the same, and so does `S` on the position cursor.
- With nothing selected, the selection bar says how to select in the viewer that has focus, keys included: "Click or drag in the tracks · Shift+arrows extend · S takes the stem or loop · G goes to". Where the pointer is a finger and there is no keyboard, it names what a finger can do: "Tap or drag in the tracks · the menu extends to the stem or loop".
- Only a viewer's selection gesture selects (design system, section 6). Hovering, scrolling, placing a text cursor, changing tabs and moving keyboard focus never do.
- `Mod`-click, or Space on the position cursor, adds or removes one item. Shift-click extends the last range. Shift with an arrow key extends from where the position cursor stood when Shift went down; after the cursor has moved by itself (an arrow key, `G`, a followed reference), that starts a new range there. The selection is set when the gesture ends, not while dragging. A click selects at once on screen; its announcement, its offer to the tray and any scrolling wait for the double-click interval, so that a double click produces one selection.
- Escape in a viewer, or Clear in the selection bar, removes it. After a selection of more than one item is cleared, the bar reads "Cleared · Restore" until the next selection.
- A selection is pinned to the version it was made on and keeps its items by number. If the artifact changes under it, the bar says "Made on v2; this is now v3" and offers Update. Update resolves the items again and names any that no longer exist. A selection is never moved silently.

**The selection bar** shows the selection's summary in the workspace's words, then its actions.

| Selection | Summary |
| --- | --- |
| One range | 18 nt of RNA-001 (35–52) |
| A stem | Stem 3 of RNA-001: 34–41 and 53–60, 8 pairs |
| Rows | 3 rows of table.csv |
| Residues of a chain that is not the record | A:12–30 of complex.pdb |

The actions are Add to message, Name…, Copy reference, Inspect and Clear; a selection in a record also has Copy, as plain sequence, as FASTA or, with its pairs, in dot-bracket form, and Extend to stem or loop, which is what `S` does. Whatever a key selects, the bar's menu can select as well. Add to message is a toggle: when the selection is in the tray it reads "In message" with a check, and pressing it takes the selection out. A single range or rectangle also has its ends as number fields.

**The position cursor.** Every data viewer has one, drawn as the design system's section 5.3 says. It sits on one item, or on a whole run after a reference was followed. One set of keys works in all of them. A move of the cursor scrolls or pans its own view to keep the cursor in sight, and no other view.

| Keys | Action |
| --- | --- |
| Left, Right | The previous and next item. In every structure view this follows the order of the sequence. |
| Up, Down | In the tracks: the track above or below. In a 2D or 3D structure: either key jumps to the base paired with this one, and again to come back; on an unpaired base the cursor stays. In a table or a map: the cell above or below. |
| Shift + arrow keys | Extend the selection |
| Home, End | First and last item of the row or the sequence |
| Page Up, Page Down | Ten items back or forward |
| `G` | "Go to" field. A position, a row number or a residue moves the cursor there; a range ("10–20") or a name ("Stem 3") selects it. The palette takes the same forms. |
| `S` | In a structure view: select the whole stem or loop under the cursor |
| Enter | Select the item under the cursor alone. In a table that can be edited, `F2` edits the cell. |
| Space | Add the item under the cursor to the selection, or take it out |
| `P` | In a structure view: add the partners of the selected bases |
| `Mod+A` | Select everything in the viewer |
| Escape | Clear the selection |

**The readout line** at the viewer's foot names what is under the pointer or the cursor, such as "A37 · paired with U57 · Stem 3 · SHAPE 0.42". Hovering never selects and never scrolls. While a viewer has keyboard focus and the cursor has not moved yet, the line shows the keys: "Arrows move · Shift extends · Enter selects · S takes the stem or loop · G goes to". A track's label has a peek that says what the track is, which run or file it came from, and its scale. A screen reader hears the readout when the cursor moves and the selection's summary when it changes (design system, section 8).

**An agent mark** is what a session pointed at (`workspace.select` from an agent). Each session has at most one on a resource; a new one replaces it.

- Its chip reads "Agent 1 marked RNA-001:35–52". The chip's menu has Add to message, Go to and Dismiss. Added to a message, the reference keeps its origin in its label, in the same words.
- A mark never scrolls the view. When it is out of sight, the readout line says "Agent mark at 35–52 · Go to". A mark placed on a tab that is not in front gives that tab the unseen mark.
- Dismiss hides it, with a toast "Mark dismissed · Undo". The turn's summary lists the mark as a chip. The chip goes to the mark, and once the mark has been dismissed it offers "Show again", at any time.

**A highlight** (`workspace.highlight`) only badges the resource's tab and its Explorer row. It never moves anything, whether Follow is on or not.

**A look request** (`workspace.focus` from an agent) is a row in the conversation: "Agent 1 asks you to look at Figure-2 · Show". Show opens the tab and puts the position cursor there. Nothing moves until the person presses it, unless Follow is on for that session (section 5).

**A reference chip** has one of the reference states of ADR 0003 (section 1) and uses the same words. Hover or focus shows its peek. A chip is a focus stop; Enter does what a click does. Ranges are written with an en dash wherever a person reads them ("RNA-001:35–52"); the hyphen appears only inside a reference's address.

| State | The chip adds | A click |
| --- | --- | --- |
| current | nothing | In the conversation: shows it in the canvas with the position cursor on the whole of it, a range included; the readout line names it, and Enter selects it. The person's selection is not changed. Below 868 px this switches to Canvas. In the composer and the tray: pins its peek open, which has Open in canvas. |
| stale | "stale · v2, now v4", or "stale · v2, now deleted" | Opens the version it holds, read-only, with "Go to current" where there is one. |
| gone | "gone · v2 not kept" | Opens the current version and says that it differs from what was referred to. |
| missing | "missing" | Pins its peek, which says where the file was and offers Locate…. |
| unresolved | "unresolved" | In the composer, opens the picker to choose. Elsewhere, the peek says that nothing matches. |

**Labels.** Name… gives a selection or an artifact a label, such as `Figure-2` or `Cluster-B`, which `@` then finds. A label is unique in the project and may not take the forms `Dataset-n`, `Experiment-n`, `Job-n` or `Artifact-n`, which are Studio's own; the field says so as the person types and suggests the next free name of its kind. A labelled selection is frozen at the version it was made on. Labels are renamed and removed in the inspector and listed in Explorer under their resource.

## 2. Asking with context

```text
╭──────────────────────────────────────────────────────────╮
│ (◉ Your view · 3 tabs)  (⟳ RNA-001 Stem 3  ×)       │
│ (Figure-2 v2 ×)                                          │
│ New selection: [Use RNA-001:12 instead] [+ Add it]       │
│ Is Stem 3 conserved across the dataset?                  │
│                                                          │
│ +   ⛨ Work in this project            gpt-5.5 ▾   ■  ↑   │
╰──────────────────────────────────────────────────────────╯
```

The composer is one card: the chips, the message, and a row with Attach, the session's limits, the model, Stop while a turn runs, and Send. In a low panel the card is one row: the field, "2 attached" while nobody is in it, "+", Stop and Send. The menu of "+" then holds Attach, the model and the limits, and the shield stands beside it only while something goes beyond the limits, or with No limits. The chips are the context tray. It lists every attachment that will go with the message, one chip each, and the message sends exactly those. Each session has its own draft and tray.

1. **The selection chip.** While the session may see the person's view, a selection made in a viewer that does not edit puts a chip in the tray, named by what is selected and marked with a follow glyph. It follows the selection until the draft begins: once the person types in the composer or adds another chip, Studio freezes it (`workspace.freeze` in ADR 0003) and the chip stays as it is. A selection made after that appears after the chips as an offer. Why it is offered stands in sight before its buttons, "New selection:", "Use RNA-001:12 instead", "Add it", and is announced: "New selection: RNA-001:12. Offered, not attached." Nothing already in a draft changes without the person choosing it. The chip's pin, "Keep this selection", freezes it by hand, and changes no width. A frozen chip is named by what it holds, "RNA-001 Stem 3 · v1"; only the chip that still follows has the glyph, and its name for assistive technology says that it follows what the person selects. The version is left out of a chip in the tray while it is the newest; the preview and the name give it always. Its peek says why it stopped following: "Held as it was when you began to write. A new selection is offered, not attached." A selection attaches itself once, to the message being prepared when it is made (rule 9). The following chip appears only in the tray of the session in the panel; a session the person switches to gets the selection as an offer.
2. **Viewers that edit.** In the code editor and the document editor a selection is for editing. Add to message, or `Mod+L`, attaches the file's reference and inserts the selected lines into the message field as a quoted block, which the person can edit before sending. A data table attaches its selected rows by itself until the person edits a cell, and from then until Save only on request.
3. **The view.** The first chip of the tray is a switch and its label in one: "Your view · 3 tabs", or "Your view · off". The switch stands first, so that it never moves when the label changes. Where the next chip has no room, the count goes and the words stay, "Your view"; a screen reader always hears both. It decides whether this session sees the person's view. It is the `workspace.view` grant of ADR 0003 and covers the person's tabs, the tab in front and the selection, on every path. The person's tabs are those the person opened, and those another actor opened that the person has since visited (ADR 0003, section 5). It is on by default for a session inside Studio. What it shares is said in one text, on the chip's peek and in Permissions: "The names of the 3 tabs you have open, and which one is in front. While the switch is on, the agent can also read what is open in these tabs and what you have selected. Its answer lists what it read." The peek lists the tabs. A tab that an agent or a local tool opened is not among them until the person has visited it; a session still sees the tabs it opened itself.
4. **Switched off**, it takes effect at once: the chip says so, a new selection is offered and not attached, and the agent's tools can read neither. Only the view goes. A selection that is already attached stays, held, because the person can see it there and take it out: its peek says "Kept in this message when you turned your view off." The Attach menu has "Your view, with this message only".
5. **A chip's peek shows exactly what is sent:** the reference and its version; for a rectangle of a figure, the crop it refers to; for a part of a record, what tells it from another: its positions, its length and its sequence ("38–42 and 58–62", "5 pairs, 10 nt"); anything that goes inside the message, under "Sent in the message"; and otherwise "Sent as a reference. The agent reads it through Studio, and each read is shown." Studio puts values inside a message by itself only as the project's data-transfer setting allows (F05); until that setting exists it puts none.
6. **`@`** typed at the start of a word opens the picker. Only a pick makes a reference: it becomes a chip in the text and in the tray, which are one object in two places. Text that is typed or pasted and not picked stays text, so an e-mail address or `@property` is never a chip. Taking the chip out of the tray turns it back into text. The message field and an empty session speak of `@` only where the list behind it is there; until then (B04) the field says "Ask about your data…", because whoever has read of `@` presses Enter to pick, and sends half a sentence.
7. **Attach** offers "From the project…", which is the picker, and "From this computer…", which imports the file and then attaches it. Resources can also be dragged from Explorer or added from their menu. A chip that was taken out is offered again, "Taken out: + RNA-001 Stem 3", until the message is sent. What the message has already, at the same version, is never offered.
8. **Sending.** Enter sends, Shift+Enter starts a new line, and `Mod+Enter` always sends. While text is being composed with an input method, Enter never sends. A setting swaps Enter and `Mod+Enter`. Send is unavailable only when there is nothing to send or a chip is missing or unresolved; it then stays focusable and gives the reason beside it.
9. **After sending**, the message shows its chips as they were sent, with their versions. The tray returns to its defaults. A selection made from then on attaches itself as before. What is still selected from before the send, whether it went with that message or was offered and not taken, does not attach itself again: the tray offers it, "Still selected: + RNA-001 Stem 3", until the person selects something else. So nothing goes to the agent twice without a click.
10. **The first message to a runtime in a project**, and the first after the runtime, the credential, the preset or the network setting changes. Before it is sent, a notice above the tray, or above the composer strip where that is what shows, says where the message goes, on which credential, and what the agent may do without asking. The notice is put together from three parts, and no part is written for the occasion:
    - **Where it goes.** "**What you send, and what the agent reads, goes to *provider* through *credential*.**" One sentence, in the text colour and a medium weight, so that a reader who stops after it knows both halves. It speaks of everything sent and not of this one message, because the notice does not show again until something changes. The *provider* is who receives the message: OpenAI for Codex; for a session that runs Claude Code, Anthropic, or the cloud provider whose credentials it uses. The *credential* is the short form of the credential line of section 8, as in "your ChatGPT sign-in" or "your own API key", and "Terms and training" in the part that opens leads to that line.
    - **What the agent may do.** The short line of the session's limits (section 4), as sentences: "It changes files and runs commands in the project folder without asking. It asks before it writes elsewhere." Under it "All it can do without asking" opens the strings for this session's runtime, preset and network setting, word for word from the tables of section 4. While the preset is No limits, the strings stand open. Where they would only repeat the short line, that part is left out with its button: nothing is said twice.
    - **The person's own runtime configuration**, when the runtime loaded any (section 8): "Your own Codex settings also apply, and can let the agent do more without asking." For the other runtime the sentence begins "Your own settings for Claude Code also apply". Show opens the list.

    Send keeps its one label, "Send", for this message as for every other: a button that named the provider once and then went back to "Send" would suggest that later messages stay on the computer, and a provider's name does not fit a button in a narrow panel. What a turn read is listed in its answer, in its summary and in Review (sections 3 and 6). Settings, Permissions and data, decides whether a read beyond what the person attached asks first (F05).
11. **`Mod+L`** goes to the composer from anywhere, also from inside an editor, and adds the current selection if it is not in the message.

## 3. A turn

```text
  Is Stem 3 conserved… ▾                         ···  ▭  ▯     44 px
                    ╭────────────────────────────────────╮
                    │ Is Stem 3 conserved?  [RNA-001 …]  │
                    ╰────────────────────────────────────╯   turns: the
  Read 3 files, ran 1 command · 22 s ›                       part that
  UMAP is not installed, so I will ask to install it.        scrolls
  ● Waiting 0:40 for your decision
                                              [Latest ↓]
 ╭──────────────────────────────────────────────────────╮
 │ Agent (Codex) asks to run a command …                │    as its command needs
 ╰──────────────────────────────────────────────────────╯
 ╭──────────────────────────────────────────────────────╮
 │ (◉ Your view · 3 tabs)  (⟳ RNA-001 Stem 3 ×)         │    two rows
 │ Ask about your data…                                 │    2 to 8 lines
 │ +  ⛨ Work in this project ▾       gpt-5.5 ▾   ■  ↑   │
 ╰──────────────────────────────────────────────────────╯
```

The person's message is a bubble at the right. What the agent says stands on the sheet without a box, and what it does is a quiet line that opens. The name "Agent" heads a turn only for assistive technology and where a second session's words could be meant.

| State | The panel shows | Controls | It ends when |
| --- | --- | --- | --- |
| Sending | The person's message, marked "Sending…" | none | The runtime accepts it. If it cannot, the message returns to the composer with the error. |
| Running | The live line: the current action, its last line of output and the elapsed time. If a workspace request of this turn is still pending while the agent works on, "Request waiting" beside it. | Stop; the composer | The agent finishes, asks, fails, or is stopped. |
| Waiting for you | The live line has the time that it has waited, "Waiting 0:40 for your decision"; the request or question is pinned | The answers; Stop | The person answers. |
| Done | The turn summary (section 6) | Review, Undo, the turn's menu | |
| Stopping | The live line reads "Stopping…" from the moment Stop is pressed | none | Studio refuses the turn's waiting requests and then stops the turn. Where a command is running in a Codex session, stopping means closing the runtime's process, which ends the command; if the process has not ended after a few seconds, Studio ends it by force (ADR 0002, section 3). The turn then reads Stopped. |
| Stopped | "Stopped by you", or "Stopped: budget reached" (F04), then the summary of what was done until then, and the jobs it started that still run, each with Cancel. A turn the person stopped reads "Stopped by you" whatever status the runtime reports for it: after a stop that closed the runtime's process the status is `interrupted`, the same as after a crash, and the panel still says who stopped it. | Review, Undo | |
| Interrupted | "Interrupted · 07:12", and on a line of its own why: "The runtime stopped", or "Studio's service stopped". Then the same summary and the line "Your next message continues this session". Where the runtime no longer holds the session, the line reads "This session is read-only" (section 8). | Review, Undo. There is no Resume: neither runtime takes up a turn again, and the next message starts a new turn in the same session (ADR 0002, sections 3 and 11). | |
| Failed | "Failed · 07:12", and on a line of its own the runtime's error in its own words, "stream disconnected before completion". Then the same summary. A turn that the provider refused for lack of allowance ends this way, with the runtime's notice and the reset time it reports: "No usage left on your ChatGPT plan until 15:00", or "OpenAI's rate limit for your API key". The line names whose allowance it is. The bare word "limits" is kept for the session's limits, so that nobody takes this line for the preset. | Review, Undo; Retry, which sends the same message again | |

- **Activity.** The agent's actions between two pieces of its prose form one group. While it runs, the group shows the live line. When it ends, it collapses to one line, such as "Read 3 files, ran 2 commands · 48 s". A row is waiting for an answer, running, done, failed, stopped, denied or cancelled, and the group's line says what is true now: "Running 1 command · 12 s" with the time counted from when it was allowed, "Ran 1 command · 3 s" when done. A command that was denied or cancelled is counted as denied or cancelled, never as run. A command that was running when the turn was stopped is counted as stopped, with the time it ran ("Stopped 1 command after 12 s"): it may have done part of its work, and Review lists the changes Studio saw in the folder until then. A row that was not asked about names the rule that applied to it, and no other: "Not asked: within this session's limits" for a file or a command, "Not asked: Agent sees your view is on" for a read of the person's view. Where the session has other limits by now, the row names those of then: "Not asked: within the limits this session had then (Ask first)". A row that was asked about shows the answer. A command that ran without the session's limits says so on its row, whichever answer let it run: "Ran without this session's limits". A row shows what was asked: the same command, whole and with its line breaks, with a mark for every character that is not seen (section 4). So do the summary and Review wherever they show a command; only the live line and what is announced have its first line alone. While a request is in the card, its group has no line of its own: the card says what is asked, the live line that it waits, and the agent's last words stay in sight above. The line comes with the answer. A group with a failed or denied row folds like every other, and its line counts them with the danger icon: "ran 2 commands, 1 failed". An agent that tries something, fails and goes on is doing ordinary work. Only when the turn itself ended as Failed does the last group with such a row stay open, until the person folds it. The danger tone is on the icon and on "1 failed", and in a row on the icon and on "failed"; the command and the rest keep their ink. A row opens to its input and output: a command and its output, a file and its diff, a tool call and its result. Studio shows the first and last 32 kB of a row's output; "Show all (1.2 MB)" opens the whole log from the run's folder.
- **Reading while it runs.** The panel follows new output while the person is at the bottom. Scrolling up stops that, and so does focus that the person put on a line of the turns. Focus that Studio put there, as on the record of an answer, does not: the panel goes on following, so that the next request and the answer come into view by themselves. When following has stopped, the Latest button at the foot of the turns shows the number of new items. It is there whenever the end is out of sight, also when a line was opened and nothing new has come. It never goes while it has focus, and focus on it scrolls nothing. Pressing it goes to the end and puts focus on the heading of the newest turn. Rows that collapse above or below never move what is being read: the first visible row keeps its place.
- **Stop** sits beside Send while a turn runs, and `Mod+.` does the same while focus is in the agent panel or in the composer strip. Stopping cancels the turn's waiting requests, ends a command that is running and keeps what was done. The summary counts a command that was still waiting as cancelled, and one that was running as stopped, and never as run (section 6). Every clock in the turn stops with it. It does not cancel jobs the turn started; they are listed with Cancel. To end a running command, Studio may have to end the runtime's process, as it does for Codex (ADR 0002, section 3). The session stays as it is, and the next message continues it.
- **A message sent during a turn.** A runtime either takes a message into the running turn or it does not (ADR 0002). The composer says which before the person sends: "Goes to the running turn" or "Will be held until this turn ends". Send's menu offers "Send after this turn" where the runtime would take it at once. A held message shows under the turn, marked "Held · sent when this turn is done", with its chips, Edit and Withdraw. After Withdraw the place says "Message withdrawn · Put back" until another message is sent or held. Its context is fixed when it is written, and sending again adds to it. It is not yet sent: the selection it carries resolves for the session only when the runtime has the message, and a withdrawn message's selection stays the person's (ADR 0003, section 5). It is sent by itself only when the turn ends as Done. After any other ending (Stop, `Mod+.`, Deny and stop, Failed, Interrupted) it returns to the composer as a draft, whole: its words before what is being written there, and its chips with their versions. The composer says why: "Not sent: the turn was stopped", until the draft is sent or emptied.
- **Model and limits.** While no turn runs, a change applies at once. During a turn it applies from the next one: the buttons go on saying what the running turn has, the tick in the menu stays at what is in force now, the choice for later says "From the next turn" at its own row, and the composer says "From the next turn: Ask first". Where the new limits are stricter, the line offers "Stop the turn and apply now". Choosing what the running turn has takes the line away. A turn that ends in any way is the end of its limits.
- **Time.** The summary gives the whole time first, and what of it was waiting for the person: "1 min 52 s: worked 1 min 12 s, waited for you 40 s". A turn that never waited has one time: "Worked 24 s".
- **What is announced.** One polite region tells assistive technology what happens in the session: "Agent 1 asks to run pip install umap-learn==0.5.7. Press F6 to go to it.", "Message held", "Done", "Failed: …", "Stopped by you". A command is cut to its first line there. While the panel is closed the first ends "It waits in the agent panel." What the agent writes, its steps and its clock are never in it.

## 4. Requests and questions

Two things ask the person to decide. A runtime asks before an action that its preset does not cover (ADR 0002). Studio's workspace policy asks before a consequential operation that an agent sends through Studio's tools (ADR 0003, section 3): replacing a version made by another actor (the person, another session, a local tool, or a change Studio could not attribute), removing or exporting an artifact, submitting a job, importing from outside the project folder, or changing a label the person set. An agent that replaces its own earlier version is not asked. What an agent changes with its own tools is not asked either; section 5 says how that shows.

```text
╭ Request 1 of 2 ─────────────────────────────────── ‹ › ╮
│ Next request                                           │  a quiet line
│ Agent 1 (runs Claude Code) asks to run a command       │
│ ┌────────────────────────────────────────────────────┐ │  as high as
│ │ pip install umap-learn==0.5.7                 Edit │ │  it needs
│ └────────────────────────────────────────────────────┘ │
│ Needs    to run without the limits of “Work in this    │
│          project”. This one command can then change    │
│          any file and use the network.                 │
│ Runs in  the project folder                            │
│ The agent says (not checked by Studio)                 │  gives way
│ ▏ UMAP is not installed, and the map  [3 more lines ↓] │  first
│                                                        │
│ [      Allow once      ] [ Allow for this session ]    │  always
│                                                        │  in view
│ [        Deny…         ] [     Deny and stop      ]    │
│ “For this session”: exactly this command, without      │  two rows,
│ limits, until the session ends or you revoke it.       │  always there
╰────────────────────────────────────────────────────────╯
```

- **Place.** The pending request is part of the panel's layout, between the turns and the tray. It does not float. It shows one request at a time, the oldest first; with more than one it says "Request 1 of 2" and has previous and next, which keep focus, and any of them can be answered first. **Deny…** opens one optional field for the agent, "Why (optional)", in the place of the answers, with Deny and Back. It grows to three lines; Enter there denies and Shift+Enter breaks the line. What was written there stays through Back and on the way to another request and back, until the request is answered. Deny and stop asks for nothing.
- **All four answers are in view, whole,** down to a window of 640 × 480 and at 1440 × 900 with 200 %. Never one pair without the other: whoever sees only the two that allow has no choice. In a panel that is too low for everything, this gives way, in this order: the turns, down to their least height; the agent's reason, down to one line; the composer, down to its one-line form; the command, down to four lines, which then scrolls; and what is left of the turns. In the lowest window the composer keeps its chips folded, also while it is written in, and the panel's header gives its row to the card unless focus is in it. How the panel has given way stays as it is while the answers can be given.
- **Under the answers there is one place for words, always there.** It is two rows high in every window, from the moment the card is shown, and its height never changes: nothing that the card does by itself moves an answer. It holds one of three things, and nothing else on the card speaks about the answers.
  1. At rest: what "For this session" covers. In a panel in which the whole sentence has over two rows a shorter form of it stands there, "“For this session”: exactly this command, without limits, until the session ends or you revoke it."; the description of the button always has the whole one.
  2. While the pointer or focus is on an answer: what that answer does to the turn, at once and without a delay: "The agent does this once and goes on.", "The agent goes on without it. You can say why.", "Stops the agent. What it did so far stays." The answers have no tooltips. While the reason for a denial is written: "The agent goes on without it. What you write here goes with your answer."
  3. After a press that did not count: why, "Not allowed yet: 9 more lines of the command. The next 8 are shown now." or "Too early: nothing was answered. Press again.", which is announced too.
- **No line of text is ever cut through its letters,** neither the command nor the reason, at any height. What is left over under the last whole line stays empty, and the button that says how much is missing lies on the row of a line and counts it as missing. In a low window the card's upper edge is in view when it opens, and where the card goes on above the answers its edge ends on something whole.
- **The command is shown, not hinted at.** The card opens as high as its command needs, and after that its reason, while the turns keep their least height. The command is cut only where there is no room, and then a button in its corner says how much is missing, "14 more lines", and goes on to them. While any line of the command has never been in view, the two answers that allow do not allow. A press on one of them shows the rest, and the place under the answers says so: "Not allowed yet: 14 more lines of the command. They are shown now." Where the card has no room for the facts and the reason it scrolls above the answers, and a line along its edge says that it goes on. Where the rest does not fit at once the press shows the next part of it, "The next 5 are shown now.", and so on to the end. A line has been in view once it has stood there for a moment (0.15 s): what the person jumps over with the End key, or what flies past, has not. The next press counts, once its second is over. Deny… and Deny and stop work at any time. A change to a file and its difference follow the same rule. A line that hides below an edge is how a reader allowed a write to a shared folder without having seen it.
- **The reason** can be cut to one line with the button "3 more lines" at its end. It opens into the room of the turns and then of the command, which keeps four lines; the answers stay under the pointer. The button then reads "Less". Where there is nothing to give, the same button scrolls.
- **Focus.** A request never takes focus when it arrives. `F6` into the agent panel when one waits, `Mod+Shift+R` from anywhere, and the move after an answer all put focus on the card's heading, never on an answer, so that a second press of Enter cannot approve the next request. Nobody comes back to an answer either: whoever left the panel, or opened the palette, with focus on one finds it on the heading. When none is left, focus stays where the card was, on the line that records the answer ("You allowed this once · 14:02"), which does nothing on Enter; when the next request comes it goes on to that card's heading, and when the turn ends to the heading of its summary, unless the person has moved it meanwhile. Tab, `F6` or `Mod+L` move on from there. Focus never goes to the message field by itself, because Enter there would send a draft. A press on an answer moves no focus: the message that is being written keeps it, and with it the form of the composer that the answers stand on.
- **An answer counts** from one second after the answers came into view, whenever something new has come under the pointer: the card arrives, it follows an answer, "Show" or the panel's toggle or the Canvas/Agent switch brings it, previous and next bring it, Deny… brings the form in the place of the answers, or Back brings them again. The clock starts when all of them are really in view: drawn, inside their panel and with nothing over them, and not when the card exists.
  - What counts is when the press **began**: pointer down, or key down. A press that began during that second is none, also when it is let go after it. The place under the answers says so, and the next press counts from half a second after it: a double click never answers. A key that is held never counts, however often it repeats; that includes the Enter that opened the field for a denial.
  - The second also starts again when the answers have moved by more than 4 px, when a dialog lay over them, and when the window comes to the front: a press that gave the window its focus never answers. After a menu or a popover of the panel the answers stand where the person had left them, and half a second is enough.
  - A reason that is written and breaks onto a second line moves no button and starts nothing.
  - Nothing that the person did not do moves the answers while they can be given: a second request, more of the agent's words and a longer message all take their room elsewhere.
  - One request has one answer: after it the others wait again until the card has gone.
  - All four look equally unavailable for that second, also the one under the pointer. Where the card stands in the place of one that was just answered, a small quiet line above its heading says so ("Next request", or "Asked again" with the agent's reason when it is the same command); the card's name for assistive technology has both.
- **When Studio is not in front.** If a request or a question waits while the window is not focused, Studio sends one system notification and badges its dock or taskbar icon. Every announcement of a request names who asks: "Agent 1 asks to run pip install umap-learn==0.5.7".
- **Contents.** Who asks, with the session and its runtime; the exact command, path or address, in monospace; directly under it what it needs beyond the session's limits (design system, section 3); then where it runs; and the agent's reason where the runtime gives one. The card shows what the runtime reported and nothing that Studio has guessed; no path is picked out of a command. "Runs in" is the working directory the runtime reported, written as "the project folder" or as a path inside it, and in full when it lies outside; the short forms have the full path in their tooltip. "Needs" is what the request asks for beyond the limits. Where allowing would run the command without them, which is how Codex asks for the network and for a path outside the folder, the line names the limits and says what that means, in two sentences: "to run without the limits of “Work in this project”. This one command can then change any file and use the network." It names an address or a path only if the runtime reported one, and Codex reports neither (ADR 0002, section 7). A workspace request also names its target, the target's current version and who made that version: "Studio asks before Agent 1 replaces your v2 of Figure-2".
- **The agent's words cannot pass for Studio's.** What Studio says on the card is in the full ink. Before the reason stands whose words follow, "The agent says (not checked by Studio)", and the reason is in the second ink beside a rule at its left. It is one paragraph: a line break in it becomes a space, so that nothing in it can look like a line of the card. In the reason and in the command, characters that hide or turn round what is written (directional controls, zero-width and control characters) are drawn as their code, `U+202E`, in a small box, and are not obeyed. The same holds for a command wherever the panel shows it, the live line and the record of an answer included. Where the command of a request has any, Studio says so directly under it, with the warning icon: "Contains 4 hidden characters, shown in frames. They can make a command look like another one." No other word of a command is marked, however much it can do: a mark on one would read as a judgement on all the others.
- **Answers** have equal weight: all four are ordinary buttons of one size, none has the primary fill, none is bound to Enter alone, and Escape answers nothing. Their order is fixed: Allow once, Allow for this session, Deny…, Deny and stop. They have an edge at 3:1 and no fill, and more room between the two that allow and the two that deny than between two that are alike. Each says what it does to the turn, as its description and in the place under the answers. Version 2.0 shows no others: what a runtime offers beyond these, such as Codex's standing rule for similar commands, is not used, and Studio keeps "Allow for this session" itself and does not hand it to the runtime (ADR 0002, section 8). Where the runtime or the policy does not accept one of the four, the card says so in a line in its place. "Deny and stop" is not offered once the turn has ended.
- **Other kinds of request.** A request to change a file shows the path and the difference where a command request shows the command. A request for wider permissions (the `permissions` kind of ADR 0002, which Codex marks as under development and the Codex prototype never saw) lists every folder and every kind of access it asks for. Version 2.0 answers it whole and for the turn only: Allow once grants all of it for that turn, no part of it can be granted alone, and Allow for this session is not offered, because a wider permission that lasts is a change of preset, which the person makes in the chooser. A request of a kind that this section does not describe shows the runtime's own title and detail, with Allow once, Deny… and Deny and stop.
- **"Allow for this session"** is a session approval (ADR 0002). The card states what it will cover in the bridge's own terms, which for a command is exactly that command line, started in the folder that "Runs in" names. Where the request is to run without the session's limits, every later run under the approval is without them too, and the line says so: "exactly this command, each time without this session's limits". This is the one standing approval that lifts every limit, so its wording must never read as a confinement, as "in the project folder" would. Permissions, History and the notice on revoking use the card's words and add the folder, which the card names above: "Covers exactly this command, started in the project folder, each time without this session's limits". The limits' button counts the approval (below). It is never offered for removing or exporting.
- **What "for this session" lasts.** The place under the answers says what the approval covers and when it ends: "“For this session”: exactly this command, each time without this session's limits, until the session ends or you revoke it."
- **An earlier refusal.** A request for a command the person denied earlier in the session says so above the answers, with the time and the reason: "You denied this at 22:58: no network today".
- **Never more than Studio knows, and never less.** A card, a row and a summary state what a runtime reported and what Studio itself saw, and nothing else. Studio does not work out from a command line what a command will install, write or reach. What an installer says it installed is in the command's output, which the row, Review and History show.
- **Editing.** Where the runtime allows it, the command can be edited. After an edit the answers are "Allow once, as edited", Deny…, and Deny and stop. The record keeps both texts.
- **The reason for a denial** is the field that Deny… opens. What is typed there goes back to the agent with the denial, and stands in the record of the answer when that is opened.
- **Permissions of this session…**, in the session's menu and in that of the limits, opens a popover, not a menu, with focus on its heading. It says what the session may do without asking, in the whole string of its limits, and lists two things, kept apart. "Approved for this session" has each session approval: what it covers, in the card's words, when it was given, and Revoke, which takes effect at once and leaves a line in the turns. While the session is under Read only, where nothing asks and no approval is in force (ADR 0006), each is marked "Not in force under Read only" and keeps its Revoke; under wider limits it counts again. The list ends with: "An allowed command can do more than it says. Read it before you allow it." "Workspace access" has the view switch and the Studio tools the session may use (the grants of ADR 0003). A later action covered by an approval says so on its row: "Allowed by your session approval". The limits' button in the composer states what is true beyond them for the session in the panel (the last table of this section).
- **Studio sets no time limit** on a request, and nothing is answered for the person. A request can still end without an answer, in four ways, and each leaves its own record in the table below. It is cancelled when the person stops the turn that asked, when the session ends, or when the service restarts. The runtime may withdraw it during the turn, because it no longer needs the answer. Its turn may end first, as a failed turn does. And a runtime may itself stop waiting: a session that runs Claude Code does after about 28 hours (ADR 0002, sections 6 and 8).

Every record names what was asked for on its line, cut to one line: "You denied this · 21:39 `pip install umap-learn==0.5.7`". A denied command stands nowhere else. The line opens to the whole of it, with what it needed, the folder it was to run in, the agent's reason and the person's. A request that is no command has its own subject there. Focus on a record is on the line, and Enter there does nothing; the next Tab reaches what opens it.

| What happened | The record that stays in the turn |
| --- | --- |
| Allowed once, or by a session approval | "You allowed this once · 14:02", then the action's row with its result |
| An approval for the session is revoked | "You took back your approval of `pip install umap-learn==0.5.7` · 21:52" |
| Allowed after an edit | Both texts, the agent's and the person's |
| Denied; denied and stopped | "You denied this · 21:39"; "You denied this and stopped the turn · 21:39" |
| Cancelled | "Cancelled: you stopped the turn", or the session ended, or Studio restarted |
| Withdrawn by the runtime during the turn | "Withdrawn: the agent no longer needs an answer" |
| The turn ended before the person answered | "Closed: the turn ended before you answered" |
| The runtime stopped waiting | "Expired: the runtime stopped waiting after 28 h" |
| A workspace request, allowed, but its target changed meanwhile | "Not applied: Figure-2 changed after this was asked (now v4)". The agent sees the refusal. |
| A workspace request, answered after its turn ended | "Applied. The agent sees this at its next turn." A turn that ends normally leaves its workspace requests waiting. |

These are the words on the screen, not the protocol's. ADR 0003 (section 8) ends a pending workspace command as `rejected` with the code `expired` when the turn is stopped, the session ends or Studio restarts; the panel shows each of those as Cancelled. "Expired" on the screen is only a runtime that stopped waiting.

- **A question** from the agent is a `QuestionCard` in the same place: the question, its fields or choices, and Send answer. The turn waits for it. A question has no Deny: the card offers Stop the turn beside Send answer. Where the turn goes on without an answer, as it does after a Codex question that is marked as not blocking, the card says "Optional" and offers Skip as well. Studio adds no questions of its own about scientific choices.
- **The person's own actions.** The default policy never asks the person about running their own jobs, exporting, or importing files they drop in. It asks, through `ConfirmDialog`, before the person replaces another actor's version, removes an artifact, or stops a job, whose work cannot be brought back ("Keep running" and "Stop job", as in v1). Stopping an agent's turn never asks, because a stopped turn keeps what was done.
- **What an answer can promise.** Until Studio isolates an agent's process (F03), these answers decide what the runtime does when it asks; a command that is allowed to run can do more than it says (ADR 0003, section 8). The Permissions list says this in its last line, and what to do about it: "An allowed command can do more than it says. Read it before you allow it." The summary of a turn and Review say of each command how it came to run: after the person's answer, under a session approval, or not asked because it stayed within the session's limits.
- **The presets.** The four presets of ADR 0002 (section 7) carry the labels below, and the chooser lists them in this order. Each label says what the agent may do without asking. None is called "Default" or "Standard": neither word says what the preset allows, and a project may start its sessions with another one. The chooser marks the preset that new sessions start with ("New sessions start here"), and under each label one short line. "Preset" is a word of these documents and of the code and not of the window, where it names nothing that a person can see: the menu's heading is "Limits of this session", its button's name for assistive technology begins "Limits:", and a sentence says "this session's limits". "What the agent can do here" opens the strings of the preset for this session's runtime.

| Preset in ADR 0002 | Label | In general |
| --- | --- | --- |
| `read-only` | Read only | The agent reads. It changes nothing, uses no network and asks nothing. |
| `ask` | Ask first | The agent reads without asking, and asks before it changes anything. |
| `project` | Work in this project | The agent works inside the project folder without asking, and asks before it goes beyond it. |
| `full` | No limits | Nothing is confined and no command asks. Only Studio's own tools do. |

The general sentence is not what the person reads. The chooser shows a short line, and one press away the string that says all of it:

| Label | The short line for Codex |
| --- | --- |
| Read only | "Changes nothing and asks nothing: what it may not do is refused." |
| Ask first | "Runs commands that cannot change files. Asks before it changes one." |
| Work in this project | "Changes files and runs commands in the project folder without asking. Asks before it writes elsewhere." |
| No limits | "Nothing is confined, and no command asks. Only Studio's own tools ask before they replace or remove your work." |

While No limits is unavailable, the reason stands in the place of its line. Under the list stand two facts that hold with Codex whatever is chosen, each on a line of its own: "Commands can read files outside the project." and "Your own Codex settings can let the agent do more without asking." During a turn a third line says "A change applies from the next turn.", and while a request waits a fourth: "The command that waits is yours to decide either way." A short line never says more than its string, and a test compares the two tables in code with this one.

What a preset allows is one string for each runtime, preset and platform, followed by one for the network setting. Each is taken from that runtime's column in ADR 0002 and says what that runtime really does. The chooser, the first-message notice (section 2), a new session's panel (section 8) and Permissions take them from here and from nowhere else. For version 2.0.0 they are:

| Label | Codex | Runs Claude Code | Runs Claude Code, on Windows |
| --- | --- | --- | --- |
| Read only | "The agent reads files and runs commands, which cannot change files but can read files outside the project folder. It asks nothing: what it may not do is refused." | "The agent reads files in the project folder and runs commands that only read. It asks nothing: what it may not do is refused." | The same, and then: "On Windows those commands are not confined and can read any file." |
| Ask first | "The agent reads files and runs commands without asking; its commands cannot change files, but can read files outside the project folder. It asks before changing a file, and before running a command without this session's limits." | "The agent reads files in the project folder and runs commands that only read, without asking. It asks before changing a file and before running any other command." | The same, and then: "On Windows the commands that only read are not confined and can read any file." |
| Work in this project | "The agent reads, writes and runs commands inside the project folder without asking; its commands can also read files outside it and write to this session's temporary folder. It asks before writing anywhere else, and before running a command without this session's limits." | "The agent reads, writes and runs commands inside the project folder without asking. It asks before writing outside the folder, and before running a command without this session's limits." | "The agent reads and writes inside the project folder without asking, and runs commands that only read, which on Windows are not confined and can read any file. It asks before every other command." |
| No limits | "Nothing is confined: the agent's commands can do whatever your account can, and none of them asks. Studio's own tools still ask before they replace or remove something of yours, and before they write outside the project folder. A command can do all of that without asking." | The same | The same |

| Network setting | Codex | Runs Claude Code |
| --- | --- | --- |
| `off` | "Its commands cannot use the network." | The same |
| `allowlist` | Not offered: Codex has no list of allowed sites in version 2.0.0. | "Its commands reach only the 3 allowed sites." |
| `on` | "Its commands use the network without asking." | The same |

Read only keeps the network off whatever the project's setting, and No limits has no network string, because its own string covers it. The Codex strings follow what the Codex prototype saw on macOS, and say that commands can read files outside the project folder for as long as that is true, which is until F03 confines them. Left alone, Codex's policy for Work in this project would let commands write the system's temporary folders. Studio does not leave it so: those folders hold other programs' files, among them scripts that Studio's own service runs, so a session gets a temporary folder of its own, which build and plotting tools need, and the string says so (ADR 0002, section 7). The prototype did not try this. A04 tries it, and the fallback, before the preset is offered: if Codex cannot do it, the clause goes and a write to a temporary folder asks, as any write outside the project does. Whether Claude Code's sandbox lets commands write the system's temporary folders is not yet known; A03's signed-in half finds out, and the Claude Code string follows what it finds. On macOS the prototype's recordings (A02) confirm the rest of the Codex strings for the three presets it tried. Codex has not been tried on Windows or Linux. A preset is offered on a system only once its string has been confirmed there (A04, F03); until then its entry is listed as unavailable with the reason, "Not yet tested on Windows", as No limits is below, and a runtime with no confirmed preset on a system is listed the same way in the new-session panel. The other two columns are provisional, as this document's status block says. Where a session that runs Claude Code has no confinement, as on Windows, its panel and its first-message notice carry the Windows string, so the difference is stated wherever the preset is. There a row's reason and a card's Needs line end "· not confined on this system", because "within the preset's limits" would be false; A05 settles those words with the column.

**No limits has two locks** (ADR 0002, section 7). The project must first allow it, in Settings, Permissions and data, behind a warning that names what it switches off. That setting is off by default and is not carried to another project. Studio never changes it for an agent, a project file or a tool, and keeps it outside the project folder, where a command within the session's limits cannot write it; a command the person lets run without the limits could, and so could any command of a session already under No limits (ADR 0002, section 7, lists what else could). Turning it on only makes the preset available. The person then chooses the preset for one session and confirms it each time, in a dialog that repeats its string. It is never the preset that new sessions start with. Turning the project's setting off does not stop a running turn by itself: as for any tightening of a preset, the person may stop the turn and apply it now (section 3). From its next turn a session that used No limits runs with the preset that new sessions start with, and the first-message notice shows again. While a session uses it, the title row says "No limits" with the warning icon, whether the agent panel is open or not, and so does the limits' button. The chooser offers No limits for a runtime only where that runtime's adapter reports that the preset was tested (`Capabilities.full_preset`). Until then the entry is listed as unavailable, with the reason in its place: "Not yet tested with Codex".

**What goes beyond the preset stands on its button** in the composer, after its label. Where the row has no room for all of it, the label gives way first and what goes beyond stays: "Work in this project · 1 command without limits", then "1 command without limits", then "1 without limits", for which the chevrons of the row give way too. With nothing beyond the limits the shield stands alone where the label has no room. No word is ever cut. The name for assistive technology is always the whole sentence, and so is the tooltip wherever something is left out. For the network, where the setting is `off`, the button says nothing; the menu has the line in every case. Until the project's network setting is there to open (F03), it is a line of text and not an entry.

| Network setting | The line in the menu | Its peek |
| --- | --- | --- |
| `off` | "Network: off" | "Commands the agent runs cannot use the network. The agent may ask to run one without this session's limits, and you decide." It adds "Web search is off" for Codex, and "Web search and fetching pages are off" for a session that runs Claude Code. |
| `allowlist` | "Network: 3 allowed sites" | The sites, with Edit. The setting is offered only for a runtime that has a list of allowed sites (`Capabilities.network_allowlist`), which in version 2.0.0 Codex does not have (ADR 0002, section 7). |
| `on` | "Network: on" | "Commands the agent runs use the network without asking." |

While the setting is not `off`, the button adds it: "Work in this project · network on". After it comes the number of session approvals that let a command run without this session's limits: "Work in this project · 1 command without limits", and in the menu "Network: off, except 1 command". The line names commands, because a bare "1 exception" reads as an allowed site. Its peek lists them, with Revoke, and Permissions says "Its commands cannot use the network, except the one below." Under Read only the line reads "Network: off", its peek ends after the first sentence, and the button counts no approval, because under that preset nothing asks and none is in force; under No limits it reads "Network: on" with the warning icon. The button, its menu, Permissions and the first-message notice take all of this from one function, so that no two of them can say different things of one session. No state reads "asks first": no runtime asks before each address, and a Codex command that needs the network fails or asks to run without the limits.

## 5. What the agent changes

- **Changes apply at once**, within the session's permissions. They are not proposals to accept one by one.
- **Two ways to change a file, and what each shows.** A change sent through Studio's tools is certain: "Changed by Agent 1". A change an agent makes with its own tools, such as writing a file from a script, reaches Studio only when the folder is read again; it is recorded afterwards as "Reported by Agent 1" when the runtime reported writing it, and otherwise as "Changed outside Studio", and it was not asked about. A runtime reports what its own editing tool writes. It does not report what a command writes: a script that a Codex command runs leaves no report of the files it made (ADR 0002). Such a file is "Changed outside Studio", and its row and its peek add what Studio does know, "while turn 1 of Agent 1 was running". "Reported by" has a peek that says what it means: the agent's runtime said it wrote this file with its own tools; Studio saw the file change and did not make the change itself. It names the source of the claim and is never shown as certain (ADR 0003). For a registered artifact every version Studio recorded stays in History either way and can be restored.
- **Out of view.** An artifact changed while not in view gets the unseen mark on its tab and its Explorer row (design system, section 5.3: the agent's glyph for a session's change and no mark for anyone else's, and on a row a word after the name, "changed" or "new"), with the actor in its name, and a collapsed folder that contains one says how many in the same quiet words ("2 changed"). A dot before the name of a resource (a file, a tab, a row) means unsaved edits and nothing else; a running session's pulsing dot sits before the session's name in the session switcher and at the start of the live line. A canvas that is not shown is out of view.
- **In view.** The viewer updates in place. Scroll position and selection stay. Each changed part gets a change marker, and the toolbar gains an item, "Changed · 2 places" with the actor's glyph, that opens previous and next, Compare and Mark as seen. It takes no row of its own: nothing an agent does moves what the person is looking at, not even by the height of a line. A changed part counts as seen after 2 s on screen with the window focused and its tab in front. The unseen mark and the markers also clear when the person steps through the changes or opens Compare, or with Mark as seen. A viewer that holds unsaved edits is not reloaded; the bar of section 7 appears instead.
- **What an agent opens** becomes a background tab with the unseen mark, at the end of the focused group's strip, and the tab's menu says which session opened it. It never comes to the front by itself, also when the canvas is empty: Start then lists it. A session can hold eight background tabs that the person has not visited; past that the service refuses, and the conversation says "Not opened: 8 background tabs". An agent can close only tabs it opened that the person has not visited.
- **Rendering what was made** (plan section 19). An artifact card in the conversation shows a rendering of the artifact, and its tab is already open in the background.
- **What an agent selects** becomes an agent mark, what it highlights becomes a badge, and what it asks the person to look at becomes a row with Show (section 1). The person's selection is untouched.
- **Follow what the agent points at** is a switch in the session's menu, off by default. Its tooltip, and the toast when it is turned on, say what it does: "When Agent 1 asks you to look at something, the canvas shows it." It names that session, and turning it on for one session turns it off for any other. While it is on, the switch reads "Following", and a look request from that session changes the visible tab and its scroll position by itself; the tab it brought forward carries the session's glyph. It does not follow what the agent merely opens or reads. It never changes the selection or keyboard focus, and it never changes the tab while keyboard focus is in the canvas: there Studio pauses Follow, the switch reads "Following · paused", the request stays a row with Show, and the tab it asks for gets a badge. Highlights and marks move nothing under Follow either. Changing tabs by hand turns Follow off, and it ends with the session. Turning Follow on or off changes nothing in the canvas.

## 6. Undo, Review and History

**The turn summary** closes every agent turn, however it ended. It lists:

- artifacts created and changed, with versions: "Figure-2 v2 → v3";
- "Also changed in the folder while this turn ran": files that are not registered, and every file that Studio saw change during the turn without a report from the runtime. Studio ties such a file to the turn by time alone, and the heading says so. A file an agent writes with its own tools stays unregistered unless the agent registers it. Studio does not keep the earlier contents of such a file and cannot restore it; Register… keeps it from now on;
- commands run and jobs submitted. What did not run, or not to its end, is counted for what it is: "Ran 2 commands, 1 failed; 1 stopped; 2 denied; 1 cancelled", and "1 command denied" where none ran. A command that ran without the session's limits is counted apart, with what that means: "1 command ran without this session's limits: what it read, wrote and reached is not limited and not listed";
- network addresses, only where a runtime reported them. Codex reports none, so a Codex turn has no such line and never names a host;
- working and waiting time, and the usage or cost the runtime reports.

Where the workspace has only the runtime's report of who made a change, the summary says "reported by". Each line keeps its present state up to date: in effect, undone, or changed since and by whom. The summary has a line for what the turn read and where that went: "Read 3 items: riboswitch-set.csv (412 records), feature 14647 of every record, your view. They went to OpenAI." Its counts are taken from the same list that Review shows, so the two cannot disagree. Every ending, Done as much as Stopped, Interrupted and Failed, has its lines from one function over the turn's own record: what a turn did does not depend on how it ended. A turn that changed nothing says so, "This turn changed nothing", and offers no Undo; it still lists what it read and what was denied, and Review opens them. Where a command ran without the session's limits Studio does not know that, and says what it does know: "No change seen in the project folder".

**Review** opens one tab for the turn, the same tab each time. It lists everything the summary lists, in two groups: what Studio keeps versions of (artifacts, with the differences of the chosen one beside the list, and marks), and what it does not (files that are not registered, and commands with their output, each marked if it ran without the session's limits). A third group lists what the turn read and where that went, each item with its size: "Read and sent to OpenAI: riboswitch-set.csv, 412 records". A command cannot be undone, and its row says so; Studio does not propose a command that would reverse another. Review ends with "Show in History", and a turn's menu has the same. Compare likewise reuses one tab for each artifact.

**Undo…** opens the undo list and changes nothing yet, as its three dots say. Every change in the summary has a line, and each line is one step and its outcome:

```text
Undo this turn
  ✓ Restore Figure-2 to v2             now v3, made by this turn
  ✓ Remove umap.csv                    created by this turn; History can bring it back
  ☐ table.csv: you changed it after this turn (v4).   Restore v2 anyway
  –  analysis.py cannot be undone: it is not registered.   Register…
  –  Not undone: 2 commands (1 ran without this session's limits), 1 job
                                            [Cancel] [Undo 2 steps]
```

- Register… on a line keeps versions of that file from now on. It cannot bring back what the file held before, and says so.
- Each step is an ordinary workspace command: a restore, or a removal that archives the artifact and deletes its file, which a restore brings back (ADR 0003, section 6). Ticking "anyway" is the person's answer to the policy's question about replacing another actor's version, so no second dialog follows.
- If something changes between the list and the button, that step is skipped and the result says so.
- The list also names what was made from the things being undone and will stay: "Cluster-B.csv, made in turn 2 from Figure-2 v1, stays." A chip in the tray whose resource the undo removes goes with it.
- Any turn can be undone, not only the last. What later turns or the person changed shows as "changed after this turn".
- Afterwards the summary reads "Undone by you · 14:20" with Redo, whose list names each version it brings back ("Bring back Figure-2 v1 as v4"). The turn's artifact cards read "Restored to v2" or "Removed by Undo". A tab that shows a removed artifact stays open, marked "Removed", with Restore, and is read-only until then.
- `Mod+Z` belongs to the editors. Outside them it does nothing.

**When a control cannot work**, a sentence takes its place: "Earlier contents not kept, so this cannot be undone."

**History** in the lower panel lists every recorded change and every run (an agent's commands and Studio's jobs, each with its output), newest first by time, grouped by day; what one turn did folds under that turn. It filters by actor, artifact and kind. Rows show the time; the project's revision number is in a row's details, written out as "Project revision 20". The Kind filter has Changes, Runs, Decisions and Reads. A row has Open at this version, which opens a read-only tab with "Go to current", Compare, and Restore. Restore says what it will do, "Restore Figure-2 to v2 as a new version, v5", and loses nothing, so it is an ordinary button; when it would replace another actor's version it asks through `ConfirmDialog`. Every answer to a request is a row, a refusal as much as an approval, with the reason the person gave. So are session approvals revoked, every command that ran without the session's limits, and what each turn read. The title row's button for the lower panel is named by what it holds, "Terminal, Jobs, History": the interface never says "dock". The inspector shows the same list for one artifact.

## 7. Changes that collide

Each edit names the versions it was based on (ADR 0003). If the person saves over something that changed in the meantime, or the viewer holds unsaved edits when a change arrives, the viewer shows a bar: "Figure-2 changed while you were editing (reported by Agent 1, v2)". The bar sits directly under the viewer's toolbar, is always in view, and is the one bar a viewer ever inserts. Until the person answers, the viewer goes on showing what they were editing, the version their edits were made on, and Compare shows the other. The bar has Compare and the answers, and under each answer it says what the newest version will then hold.

- **Compare** sets the person's unsaved edits beside the other version, and offers the same answers.
- **Keep mine** makes the artifact as the person had it, with their edits, the newest version: "the figure as you had it (v1), with your caption, as v3; v2 stays in History".
- **Take theirs** saves the person's edits as a version of their own and then makes the other version the newest again, as Restore does: "the new figure and its caption, as v4; yours is saved as v3". The newest version always has the highest number, and a version saved this way says so: "Saved when you took theirs". Nothing is lost either way, and the bar says that. Afterwards the viewer's header says what happened, "Took theirs · the same as v2", and Compare sets the saved version beside the newest.
- **Theirs with my caption** is offered when the person's edits are to one part of the artifact that can be put on the other version, such as its caption, its name or its note: "the new figure (v2) with your caption, as v3; their caption stays in v2". It is named by the part it keeps.
- `Mod+S` while the bar shows moves focus to the bar and saves nothing.
- If the agent's edit through Studio's tools is the stale one, its row says so, and the agent sees the refusal and can retry.

## 8. Sessions

The sidebar's Sessions section lists the project's sessions, the most recent first, each with its state, and the menu on the session's name in the panel is the same list with the date each was last used. The panel opens on the session that was in it last. Each row shows the session's number and its name, as in "Agent 1 · Is this stem conserved?", and the name can be changed there.

| State | Shown in the list as | The composer |
| --- | --- | --- |
| Starting | "starting" | unavailable until the runtime has answered |
| Idle | the name | ready |
| Running | the pulsing dot, "running" | ready; a message is passed on or held (section 3) |
| Waiting for you | "Needs you" with a dot | ready |
| Ended | "ended" | "New session" |
| Failed: the runtime's process could not start, or ended and could not be continued | "failed" with the danger icon, and the runtime's error in the panel | "New session"; the record stays readable |
| No longer held by the runtime | "read-only" | "New session" |
| External: an agent outside Studio | "(external)" | none: Studio shows its record and cannot send to it |

- Each session has its own draft, tray, pending requests, approvals, grants and Follow switch. The selection belongs to the project.
- When a session that is not in the panel waits, its row says "Needs you" and a line at the top of the panel says "Agent 2 needs a decision · Show". While the agent panel is closed, the title row says "Agent needs you", with the number where more than one session waits, and pressing it goes to the oldest request (design system, section 4). The limits' button in the composer is that of the session in the panel.
- **A new session's empty panel** shows, before anything is sent: the runtime's label; the credential line; the preset with its strings (section 4); the view switch; the person's own runtime configuration, where the runtime loaded any; and the three ways in (section 9). The runtime is chosen when a session starts; the model can change within a session.
- **The credential line** is how Studio meets condition 2 of ADR 0001. It names the sign-in method, the terms that govern it and whether what is sent may be used for training, each with a link to the provider's own page: "ChatGPT sign-in (Plus) · OpenAI Terms of Use and Service Terms · may be used for training unless you turned that off in ChatGPT". The words for each method come from one table kept with the code, taken from section 5 of the [terms review](../development/agent-runtime-terms.md) and read again before each release (A06). Where the runtime does not say which plan a sign-in is on, the line says that Studio cannot tell and gives the links for each case. For a session that runs Claude Code through a cloud provider, the provider named here and in the first-message notice is that cloud provider. An API key that no turn has used yet reads "API key, not yet used", because a runtime may accept a key that it has not checked (ADR 0002, section 4). The head of the model's menu gives the method in short: "Codex · ChatGPT", "Codex · API key, not yet used", "Runs Claude Code · API key", "Codex · not signed in", or "Codex · sign-in unknown" where the runtime could not say.
- **The person's own runtime configuration.** A session runs the person's own runtime, so their own rules, hooks, plugins and MCP servers apply, and what those rules approve never reaches Studio as a request (ADR 0002, section 6). The panel says so before the first turn, in a notice that lists what the runtime reported loading, by kind and with counts: "Your own Codex settings are loaded: 3 MCP servers, 2 plugins, 1 rules file · Show". The same notice is the first row of the session's record. The project setting "Studio configuration only", in Settings, Agents, turns the loading off as far as the runtime allows; where it cannot turn everything off, as for Codex, the notice names what still applies. For a session that runs Claude Code the list is complete only after the first message, and until then the notice says that more may follow.
- "New session from here", in a turn's menu, starts a session whose history ends at that turn, where the runtime can branch. "New session" from an ended or read-only session starts an empty one with a reference to the old session's record in its tray.

## 9. Starting points

Start offers the three ways in: a question to the agent, a workflow as an editable first message, and the manual tools. All three stay available afterwards: the sidebar's Tools section lists the tools, and the palette finds all of them. Once Epic E provides workflows and Studio's skills, `/` at the start of an empty message lists them, and a finished turn can be saved as a workflow from its menu. The runtime's own skills are listed in the session's menu.

## 10. When something is missing

| Situation | What the person sees |
| --- | --- |
| No runtime installed | What Studio looked for, and a link to the runtime's own installation instructions. Studio installs nothing itself (ADR 0001). |
| Runtime not signed in | The runtime's own sign-in command or flow, and the ways of signing in that Studio supports for it (ADR 0001). Studio never asks for a subscription credential. |
| The only sign-in for a session that runs Claude Code is a subscription | No session starts. The panel says that this version needs an API key or cloud-provider credentials for this runtime in the agent panel, and offers Settings, Agents, and the terminal, where the person's own sign-in works (ADR 0001, condition 4; ADR 0002, section 4). |
| The runtime used another credential than the one set in Studio | The session ends. The notice names the source that the runtime reported and says whether the first message had already been sent on it. |
| An organisation's managed settings do not allow an API key | Studio says so and offers nothing that works around them (ADR 0001, condition 2). |
| An API key fails at its first turn | The turn is Failed, with the runtime's error and a link to Settings, Agents. The runtime item goes on reading "API key, not yet used". |
| Sign-in expires during a session | The turn becomes Interrupted and shows the same sign-in step. After the person has signed in again, the next message continues the session. |
| Unsupported runtime version | The version found and the supported range. |
| The runtime stops during a turn | The turn becomes Interrupted. The next message continues the session; if the runtime no longer holds it, the session is read-only (section 8). |
| The runtime's process cannot start, or ends and cannot be continued | The session reads "failed", with the runtime's error. Its record stays readable, and New session starts another. |
| The plan's usage or the provider's rate limit is used up | The turn becomes Failed, with the runtime's notice, whose allowance it was and the reset time it reports ("Failed · 14:20", and under it "No usage left on your ChatGPT plan until 15:00"). The draft and any held message are kept, and Retry sends the same message again. |
| No network | The tools that run on this machine keep working. A runtime that needs the network says so in its own words; Studio does not retry silently. |
| Studio's service stops | The notice under the title row: "Studio's service stopped. You can read what is open; nothing can run or be saved. Restart." Unsaved edits stay in their viewers. Running turns become Interrupted and waiting requests are cancelled. |
| The disk is full, or the folder cannot be written | The action that failed names the path. Nothing half-written is registered. |
| The project is read-only | The notice under the title row says why, what still works and how to fix it. |
| The project is open in another Studio | The same notice, with "Show the other window". |
| The folder is a copy of another project | A one-time notice: "This is a copy. Its history is its own from here on." |

The manual tools work in every case in which Studio's service runs.

## 11. Keyboard

| Keys | Action |
| --- | --- |
| `Mod+K`, `Mod+Shift+P` | Search and commands |
| `Mod+O`, `Mod+,` | Switch project; Settings |
| `Mod+B`, `Mod+J`, `Mod+I`, `Mod+Shift+A` | Show or hide the sidebar, the lower panel, the inspector, the agent panel. The lower panel and the agent panel take focus into the place to type; the other two leave it where it is (design system, section 4). Below 868 px the last one switches between Canvas and Agent. |
| `Mod+Shift+E`, `Mod+Shift+F` | Go to the sidebar's list; to the palette, which searches names and contents |
| `Mod+L` | Go to the composer, adding the selection. It shows the agent panel if it is hidden. |
| Enter, Shift+Enter, `Mod+Enter` | In the composer: send, new line, send |
| `Mod+.` | With focus in the agent panel or the composer strip, stop the turn. With focus in a tool tab that has a running job, or on a running job in the Jobs tab, stop that job after asking. Elsewhere, nothing. |
| `Mod+Shift+R` | Go to the pending request, from anywhere. What shows that one waits names the key in its tooltip: "Agent needs you" in the title row, and Show in the composer strip. |
| `Mod+Enter`, `Mod+E` | In a tool tab: run, export |
| `Mod+S`, `Mod+F` | In a viewer: save, find |
| `Mod+1` to `Mod+9` | The first to ninth tab of the focused tab group |
| `Ctrl+Tab`, `Ctrl+Shift+Tab` | Next and previous tab |
| `Mod+W` | Close the tab; with no tab, nothing |
| `Mod+\` | Split the canvas into two columns, or join them |
| `F6`, `Shift+F6` | Next and previous region, of those that are open |
| `Mod+=`, `Mod+-`, `Mod+0` | Interface zoom |
| `Mod+/` | The list of keyboard shortcuts, which is also an item in Settings |
| Escape | Close the topmost peek, menu, sheet or overlay. Otherwise, in a data viewer, clear the selection. It never discards a draft. |
| The keys of section 1 | Move the position cursor and select, in every data viewer |
| `Alt` + arrow keys, `+`, `-`, `0` | Pan a 2D drawing or turn a 3D model; zoom; reset |

- A shortcut matches its modifiers exactly: `Mod+Shift+A` is never also `Mod+A`.
- Show, Show again, Go to, Open in canvas and a click on a reference take the person where they asked to go: focus moves to that viewer with the cursor on the target. The viewer then ignores Enter and Space for one second, as a replaced request does, so that a second press of the key that brought the person there selects nothing.
- Focus decides what a key does. Whatever a stop key stopped is named in a toast and announced.
- **Keys that always reach Studio**, also from inside the terminal and the editors: `F6`, `Shift+F6`, and every combination of `Mod` with Shift in this table (`Mod+Shift+P`, `Mod+Shift+A`, `Mod+Shift+R`, `Mod+Shift+E`, `Mod+Shift+F`). `Mod+L` reaches Studio from the editors.
- **In the terminal** every other key goes to the shell, Escape included: Escape in a terminal in the lower panel's sheet does not close the sheet. `F6` goes from the terminal to the sheet itself, where Tab reaches its close button and Escape closes it. On macOS the Command combinations stay Studio's, since a shell does not use them.
- **In the code editor and the document editor** a key the editor binds goes to the editor: `Mod+B` and `Mod+I` are bold and italic in a document. An editor names the keys of Studio's that it binds, in the attribute `data-key-binds` beside its `data-key-scope="editor"`, in Studio's spelling and with spaces between them (`Mod+B Mod+I`); it builds the list from its own keymap, so that the two cannot drift. Every other key reaches Studio, and the keys that always do (`F6` is one) cannot be named away. An entry that Studio cannot read is ignored, and reported in development.
- No shortcut uses Control and Alt together, which is how some keyboard layouts type brackets.
- Every shortcut is also a command in the palette and, for tabs and regions, an item in a menu. No action depends on a key.
- These keys are the defaults of version 2.0 (provisional, Q6). Changing them in Settings comes later.
- On macOS `Mod+W` must be taken from the window's default Close item, or it closes the window; the window closes with `Mod+Shift+W`.

## 12. The terminal

The terminal in the lower panel is the person's own shell, started in the project folder with the person's own environment. It is not the agent's: Studio does not type into it or read from it, and what the person runs there is outside the presets, exactly as in a terminal outside Studio. It is also where a person signs in to a runtime (ADR 0001). The agent's commands and their output appear in the conversation, and a job's log appears with the job. Files changed from the terminal show up in the project as "Changed outside Studio".

## 13. Sequence, 2D structure and 3D structure

```text
┌ RNA-001 · v1 · Structure: rna001.pdb ▾ · Colour by: SHAPE ▾ · [2D] [3D] ··· ⓘ ┐
│ position  1        10        20        30        40 …                        │
│ sequence  G G C A U C …                                    tracks: scroll →  │
│ SHAPE     ▁ ▃ ▇ ▅ ▂ ▁ …                                                      │
├──────────────────────────────────────┬───────────────────────────────────────┤
│ 2D  Drawing ▾  ← → ↑ ↓ + − Fit Labels│ 3D  Ribbon ▾  ← → ↑ ↓ + − Reset Table │
│        (planar drawing)              │        (model)                        │
├──────────────────────────────────────┴───────────────────────────────────────┤
│ A37 · paired with U57 · Stem 3 · SHAPE 0.42            0 ░▒▓█ 1  SHAPE       │
│ Stem 3 of RNA-001: 34–41 and 53–60, 8 pairs   [In message ✓] Name… Copy ···  │
└──────────────────────────────────────────────────────────────────────────────┘
```

A record's tab always shows its sequence and tracks. Where the project holds a secondary structure or a 3D structure *of* that record (ADR 0003, section 6), the toolbar offers **2D** and **3D**, two toggles. Studio draws structures; which predictors exist is not its decision (plan section 2). The sidebar's Tools section has **Structure**, which opens these views for a chosen record.

- **Layout.** The tracks lie across the top, at least 96 px high, with a divider below them. The 2D and 3D views sit side by side under them while each keeps 320 px; in a narrower tab only one shows, and the two buttons switch between them. Either can also open as a tab of its own. Where the viewer's body is less than 360 px high, it shows one of the three at a time, and the buttons read Tracks, 2D and 3D. There is one set of these buttons, in the viewer's bar, and a pressed one always means that its view is shown now. Pressing the only structure that is shown hides it and gives its room to the tracks. The tracks keep their order and their place at every height.
- **Which structure.** A record can have several: a file, a dataset column, the result of a run, the models of an ensemble. The Structure menu lists them by source and version, and opens on the structure last used for that record, or the newest. For an ensemble the menu adds "Model 1 of 20"; in version 2.0 selection works on the first model, and the other models show it read-only and say so.
- **One selection.** A selection made in any of the three views is the project's one selection, drawn in all three and shown once in the selection bar and the tray. The workspace translates between positions and the residue numbers of a 3D file. A residue the sequence lacks, or a position the model lacks, is drawn hollow and named in the selection bar, never mapped silently. Chains of a file that are not this record are selected on the structure file (section 1).
- **Gestures.** Dragging selects only along the sequence: in the tracks and on the baseline of the arc diagram. In the planar drawing and the 3D model dragging moves the view (it pans the drawing and turns the model), so that one hand movement never means two things in the same picture. There, a click selects one base, Shift-click extends along the sequence, and `Mod`-click adds or removes one base. A double click takes the whole stem, both strands, or the whole loop. A pointer that moves less than 4 px is a click. A click on empty space does nothing.
- **Keys.** The position cursor and its keys (section 1) work in all three views, and the cursor is shown in all three at once. `Alt` with the arrow keys pans the drawing and turns the model, and both views have buttons for the same moves and for zoom. The arrows move the view, as scrolling does: ← shows what lies to the left.
- **Names and numbers.** Studio numbers stems in sequence order and names loops by their kind: "Stem 3", "Hairpin loop 2", "Internal loop 1", "Multiloop". These are descriptions of the drawing, not biological names. The 2D drawing shows a tick and a number every ten positions and, with Labels on, the names. The 3D model labels the ends of the selection.
- **The whole record.** An overview strip above the ruler shows the record from end to end: the part the tracks show now (dragging it scrolls them), the selection, the cursor and the marks. Where tracks lie below the visible ones, a button on the last row's edge says so: "3 more tracks". It gives the tracks the height they need, taking it from the views below, which keep at least 160 px; tracks that still do not fit scroll inside their own area. Pressing it again gives the height back. When tracks are cut, the track chosen in Colour by moves up under Sequence, so that what paints the drawing is always in sight.
- **Small targets.** In the planar drawing a click takes the nearest base within 12 px. A double click anywhere inside the outline of a stem or a loop takes that element, and hovering shows that outline faintly, so that what a double click would take is seen first. A label in the drawing belongs to its element: a click on "Stem 2" takes Stem 2. The drawing is fitted to its view when the record opens.
- **Keeping the selection in sight.** When the person selects in one view, or by a command, Go to or a chip, the views that do not show that selection bring it into sight: the tracks scroll and the drawing pans. The 3D model never turns by itself; it shows "Selection is behind · Turn to it". An agent mark and a hover never scroll anything.
- **Colour by.** One control paints bases and residues with a track of the record on the heat tokens, with a signed track on the signed scale, or with a property in categories on the chart slots (design system, section 7). The legend sits on the readout line and states the scale and the track. Outlines, letters and edges follow the design system's section 5.3.
- **An agent's marks** appear in all three views.
- **2D.** A planar drawing by default, with an arc diagram and a base-pair matrix as alternatives. Pairs the planar drawing cannot show (pseudoknots) are drawn as crossing lines, and the arc diagram shows them all. The drawing zooms with its buttons, with `Mod` and the wheel, and with a pinch.
- **3D.** Representations (ribbon, sticks, surface) are a menu. Table opens the residue table: chain, number, base, position in the record and the value of the colouring track, with a checkbox to select each row. Without WebGL the viewer says so, and the tracks, the 2D view and the table still work.
- **Figures.** Export stores the view with the artifact (camera, representation, colouring, selection), so the same picture can be drawn again (ADR 0003, section 6).

## 14. Three walks through

**Asking about a stem.**

1. In RNA-001's tab the person double-clicks base 37 in the 2D drawing. Both strands of Stem 3 are outlined in the tracks, the drawing and the model. The selection bar reads "Stem 3 of RNA-001: 34–41 and 53–60, 8 pairs", and the tray shows "RNA-001 Stem 3" with the follow glyph, beside "Your view · 3 tabs".
2. The person starts typing "Is this stem conserved in the other records?". At the first character Studio freezes the stem, and the chip no longer follows.
3. To check a value, the person clicks base 12. The selection moves there. The tray keeps the stem and offers "New selection:", with "Use RNA-001:12 instead" and "Add it". The person ignores the offer.
4. Enter. The message appears with the chips "RNA-001 Stem 3 · v1" and "Your view · 3 tabs".
5. The agent's answer names "RNA-014:30–37". A click on that chip opens RNA-014 and puts the position cursor on the range. The selection is still base 12.

**A request, a result and an undo.**

1. The agent, in a Codex session, wants to run `pip install umap-learn==0.5.7`. Its commands cannot use the network, so it asks to run this one without the session's limits. The request appears above the tray, and its Needs line reads "to run without the limits of “Work in this project”. This one command can then change any file and use the network." The live line reads "Waiting 0:04 for your decision". Focus stays in the composer, where the person was typing.
2. The person presses `Mod+Shift+R`, which puts focus on the card's heading, reads that "For this session" covers exactly this command, run without this session's limits each time, and chooses Allow for this session. The limits' button reads "Work in this project · 1 command without limits". Focus stays on the line "You allowed this for the session"; `Mod+L` takes the person back to the message.
3. The agent writes `umap.py` with its own tools, runs it, and registers the picture it made as Figure-2. The card shows a thumbnail, and the tab opens in the background with the unseen mark.
4. The summary reads: Created Figure-2 v1. Also changed in the folder while this turn ran: `umap.py` (reported by Agent 1), `cache/umap.npy`. Ran 3 commands. 1 command ran without this session's limits: what it read, wrote and reached is not limited and not listed. 1 min 52 s: worked 1 min 12 s, waited for you 40 s. The row of the install holds pip's own output, which names the four packages it installed.
5. Later the person edits Figure-2's caption, which makes v2, and then presses Undo on that turn. The list reads: "Figure-2: you changed it after this turn (v2). Remove anyway", unticked; "umap.py and cache/umap.npy cannot be undone: they are not registered. Register…"; "Not undone: 3 commands (1 ran without this session's limits)". Nothing is ticked, so the button reads "Undo 0 steps" and is unavailable, with the reason beside it. The person closes the list. Figure-2 stays.

**In a window 720 px wide.**

1. The canvas fills the window, with the composer strip at its foot: "1 attached" (the view), the field, Send. Above it, because this is the first message, is the notice that it goes to the provider.
2. The person drags across positions 35 to 52 in the tracks. The strip reads "2 attached · Added".
3. The person types a question into the strip and presses Enter. The strip shows the live line: "Reading RNA-001 · 4 s · Stop".
4. The agent asks to run a command. The strip shows "1 request waiting · Show", and the switch shows a dot on Agent. Show switches to Agent with focus on the request's heading.
5. After the answer the person switches back to Canvas. The selection and the scroll position are as they were.
