# ISD Studio design system for version 2.0

- **Status:** Accepted
- **Date:** 2026-12-11
- **Issue:** B01 (M0)
- **Related:** [v2.0 plan](../development/v2.0-plan.md) sections 6 to 8 and 19; [ADR 0001](../adr/0001-agent-runtime-authentication.md) (agent runtimes and sign-in), [ADR 0002](../adr/0002-agent-adapter-interface.md) (AgentAdapter), [ADR 0003](../adr/0003-workspace-protocol.md) (workspace protocol).
- **Companion:** [Workspace interaction](workspace-interaction.md) says how the workspace behaves. The interaction prototype (B02) tests both documents.
- **Rests on:** the three ADRs as accepted on 2026-12-11. What sections 3 and 4 say about a session that runs Claude Code follows the parts of ADR 0002 that stay provisional until the signed-in half of the Claude Code prototype (A03).

## 1. Scope

Version 1.0 has a design system: the tokens in `apps/desktop/src/styles/tokens.css`, the base styles beside them and the component kit described in `apps/desktop/src/components/README.md`. It is dark only and built for pages: a sidebar, a top bar and one page at a time.

Version 2.0 turns Studio into a workspace that a scientist and a coding agent use together. This document keeps the v1 system and adds what the workspace needs: a shell of resizable regions, a light theme, a way to show who did what, the new components, and rules for chart colour. It says what exists and how it looks. The companion document says how it behaves: selection, the conversation, requests, undo, the keyboard and the structure views. Neither decides data shapes (ADR 0003) or what the runtimes can do (ADR 0002). Where either disagrees with ADR 0003, the ADR is right and the design is at fault.

**Issue codes.** The plan's section 15 lists them. Those named here: B02 the prototype; B03 the shell and the light theme; B04 the conversation panel; B05 the canvas and its first viewers; B06 Explorer and the inspector; B07 the terminal and History; B08 `@` references; B09 selection; B10 the accessibility audit and onboarding; C07 versions and project snapshots; D04 the artifact viewers; D09 the 2D and 3D structure viewers; F02 to F05 permissions, isolation, budgets and data-transfer controls.

**Provisional rules.** A rule marked "(provisional, Q6)" waits on question 6 of section 10. Everything else is decided; section 10 says what the prototype settled.

## 2. Principles

1. **The data holds the centre.** The canvas is the largest region. The conversation sits beside it; when the window cannot hold both, they take turns.
2. **One set of objects, several actors.** What the agent makes is an ordinary artifact. The scientist can open it, select in it, edit it and go back to an earlier version, exactly as with their own work. That holds for everything registered as an artifact; a file an agent writes without registering it is shown and can be registered, but has no earlier versions. Every change says who made it, or that the maker is not known.
3. **Show what is sent and what is done.** The context tray lists every attachment that goes with a message, and each chip opens to show exactly what it holds. While a session may see the person's view, its agent can also read that view through its tools, and each such read is a row in the conversation. Each agent action is a readable record. A request for permission states the exact command, path or address.
4. **Entry points, not modes.** Free exploration, guided workflows and manual tools (plan section 6) are three ways into the same workspace. Typing a question, starting from a workflow and opening a tool all work at any time, and none loses the state of another. That is how this design meets the plan's requirement that people can switch between them.
5. **The agent never moves the person's view.** The selection, keyboard focus, the visible tab and the scroll position change only by the person's own action. One exception: the person can let one session lead with **Follow**. A request from that session to look at something then changes the visible tab and its scroll position, and still never the selection or keyboard focus. The agent's work arrives marked as unseen and waits to be looked at.
6. **Calm by default.** One colour line, as in v1. Agent activity collapses to a line once it is done, unless something in it failed. The only motion that asks for attention is one pulsing dot for each running session. Everything else that needs attention is a mark that stays until it has been seen.
7. **Both themes, keyboard and pointer, from the start.** Every rule holds in dark and light. Every action has a keyboard path and a pointer path that needs no dragging.
8. **Nothing is lost quietly.** An action that removes, replaces or restores work first lists what it will do and what it cannot do. A control that is unavailable says why in its place: beside it, or under its label in a menu.

## 3. Words

A word from this table explains itself where the interface uses it as a label or a state (artifact, registered, mark, preset, job, Atlas): its peek gives the sentence below. Nobody should need this document to read the screen. A peek is written for the person and not copied from the table: Preset reads "What the agent may do in this session without asking you". Four of these words never appear on the screen by themselves: the interface writes the runtime's label or names the actor ("Reported by Agent 1"), names the dock's tabs, writes "Project revision 20", and says what a grant lets a session use.

| Word | Meaning |
| --- | --- |
| Person | The scientist at the desktop; "You" in the interface. |
| Runtime | Codex or Claude Code: the program that runs an agent (ADR 0001). Both are named in plain text, without a logo. "Codex" may stand as a label by itself. Until Anthropic has answered the naming question, "Claude Code" may not: a label or a choice reads "Runs Claude Code", and a sentence may say that a session runs Claude Code (ADR 0001, condition 3). The label is one string in the code, so that it can change in one place. The forms below the table show where each runtime's label goes. |
| Session, turn | A session is one conversation with one runtime in one project. A turn is one message from the person and everything the agent does in answer. |
| Resource, reference | A resource is anything in a project with an address: a dataset, a record, a range, a model, a run, an artifact, a file. A reference is that address, with or without a version, shown as a chip (ADR 0003, section 1). |
| Record | One entry of a dataset: one sequence with its values. |
| Artifact | A registered file with a label, a maker and versions: a figure, a table, a script, a structure, a report. |
| Version, revision | A version is an artifact's contents at one time, shown as v1, v2 and so on, counted for each artifact. A revision is one entry in the project's history. The interface shows versions on artifacts and revisions only in History. |
| Range | A run of positions in a sequence (`region` in ADR 0003). In these documents "region" always means a part of the shell. |
| Selection | What the person has picked in a viewer. A project has one. It holds items of one record and of the structures registered as *of* that record, or items of one other resource (ADR 0003, section 5). |
| Agent mark | What an agent session has pointed at on a resource. It stays until it is dismissed or replaced (`mark` in ADR 0003). |
| Highlight | An agent's passing pointer to a resource (`workspace.highlight`). Studio badges the resource and keeps nothing. A highlight never moves the view. |
| Look request | An agent session asking the person to look at something (`workspace.focus`). It is a row in the conversation with Show; under Follow it is applied. |
| Change marker | A static bar on the part of an artifact that changed since the person last looked at it. |
| Unseen | Changed or opened by another actor and not yet looked at. |
| Preset, session approval, grant | A preset is a runtime's permission setting for a session: Read only, Ask first, Work in this project or No limits (workspace interaction, section 4). A session approval is an "Allow for this session" answer (both ADR 0002). A grant is what a session may use of the workspace: the person's view and Studio's tools (ADR 0003). The view is shared by default with sessions inside Studio. **Permissions** is the name of the control in the session header that lists all three. |
| Limits | What a session's preset keeps the agent's commands to: which folders they may change, and whether they may use the network. The runtime enforces them, with what ADR 0002 calls its sandbox. The screen says "limits" for these, and keeps "Sandboxed" for the label of a generated page (section 6). A command that the person allows "to run without this session's limits" has none of them. The peek reads: "What this session's preset keeps the agent's commands to: which folders they may change, and whether they may use the network. A command that runs without them can change any file your account can, and use the network." |
| Request, question | A request asks the person to decide before an action. A question asks the person for information. |
| Tab group | One part of a split canvas, with its own tab strip. |
| Sheet | A panel that slides over the main region from an edge, with a scrim. It takes focus, closes with Escape, its close button or a click on the scrim, and returns focus to what opened it. |
| Peek | A small preview that appears on hover or focus. It never takes focus and closes when focus moves under it. |
| Well, wash, casing | A well is the recessed fill of a control or a hovered row (`--ink-3`). A wash is a pale tint behind a selected or agent-touched row. A casing is a line in a neutral colour on both sides of another line, so that the pair shows on any fill. |
| Colour line, slot | The colour line is v1's rule that the ramp is reserved (section 5.2). A slot is a position in the fixed order of chart colours (section 7). |
| Project block | The element carrying `data-project`, which sets a project's ramp. RiboLoop is the built-in crimson one. |
| Explorer, History | The plan's Asset Explorer and its History of research actions. |

**Where a runtime's label goes.** A template that takes a runtime's name works for "Codex" and fails for the other runtime, because "Claude Code" may not be a label, a subject or a button. So each place has a form for both, and no other form is written:

| Place | Codex | The other runtime |
| --- | --- | --- |
| A label or a choice: the composer, the runtime chooser, Settings | "Codex" | "Runs Claude Code" |
| The session header and the switcher | "Agent 1 · Codex · needs a decision" | "Agent 1 · runs Claude Code · needs a decision" |
| The status bar's runtime item, with the sign-in method | "Codex · ChatGPT" | "Runs Claude Code · API key" |
| A request's heading | "Agent 1 (Codex) asks to run a command" | "Agent 1 (runs Claude Code) asks to run a command" |
| The subject of a sentence, a record, a peek | "the agent", or the actor, "Agent 1" | the same |
| A button | never the runtime and never the provider: "Send" | the same |
| A sentence about the person's own program | "your own Codex settings" | "your own settings for Claude Code" |

**Actors.** The workspace protocol derives the actor of every change from the credential that made it (ADR 0003, section 3). The interface shows all of them, always with a glyph and words.

| Actor | Shown as | Glyph (Lucide) | Colour |
| --- | --- | --- | --- |
| The person | "You" | `User` | words |
| An agent session | "Agent" and the session's number, as in "Agent 1"; the session's name and the runtime's name are in its peek and in a request's heading. A session of an agent outside Studio adds "(external)". | `Sparkles` | agent tone |
| A local tool: the CLI, the Python client, the REST interface, an MCP server outside a session | "Local tool", with the tool's name where the service knows it | `SquareTerminal` | quieter words |
| Studio: a job, a migration | "Studio · *job 14*" | `Cog` | quieter words |
| A change Studio found in the folder | "Reported by" and the session's label, as in "Reported by Agent 1", when that session's runtime reported a file change at the same moment; otherwise "Changed outside Studio" | `Sparkles` in outline, or `FileQuestion` | quieter words |
| An actor this Studio does not know: a newer Studio wrote it | "Unknown" | `FileQuestion` | quieter words |

- In the middle of a line an actor is written as the sentence needs: "opened by you", "changed by Agent 1", "by an unknown actor". "You" has its capital only where it starts a label.
- A kind this Studio does not know is shown the same way, as "Unknown kind" with `FileQuestion`: a project that a newer Studio wrote into stays readable.
- The session's number is always part of an agent's label, with one session as with two. It is a number and a word, not a short code such as "s1": to a biologist that reads as a sample or a supplementary figure.
- The last row exists because an agent's own tools, and the person's own terminal, change files without telling Studio. The workspace records such a change itself and can only say who it probably was. Every place that lists the change repeats that doubt: History, the viewer's toolbar, the inspector and the turn summary. For "Changed outside Studio" the row and the peek say what is known: when, and whether an agent's turn was running then ("While turn 1 of Agent 1 was running: a command of that turn may have written it", or "No agent turn was running: you or another program changed it"). A runtime reports what its editing tool writes and not what its commands write, so the first of these is the usual case for a file that a script made. Where the folder is under version control, the row offers the difference.
- "Local tool" is the actor of anything done with this computer's own access to Studio. Until Studio isolates an agent's process (F03), an agent in a session could use that access too (ADR 0003, section 8), and the peek of "Local tool" says so: "Made with this computer's access to Studio, outside a session. Until Studio confines agents, an agent's command could also have done this."
- Four things are drawn on data, and only four: the person's selection, the position cursor, an agent mark and a change marker (section 5.3). The person's own changes are listed, not drawn.

## 4. The workspace shell

```text
┌───────────────────────────────────────────────────────────────────────────────┐
│ Top bar: project ▾ · search and commands · layout toggles                  40 │
├────┬──────────────┬────────────────────────────────────┬──────────────────────┤
│Rail│ Sidebar      │ Canvas                             │ Agent panel          │
│ 48 │ 248          │ tab strip                          │ 400                  │
│    │              │ viewer toolbar                     │ session header       │
│    │ Explorer     │ viewer               ┌───────────┐ │ turns                │
│    │ Tools        │                      │ Inspector │ │                      │
│    │ Search       │                      │ 300       │ │ pending request      │
│    │              │ selection bar        └───────────┘ │ context tray         │
│    │              ├────────────────────────────────────┤ composer             │
│    │              │ Dock: Terminal · Jobs · History 240│                      │
├────┴──────────────┴────────────────────────────────────┴──────────────────────┤
│ Status bar: service · jobs · requests · runtime · permissions · network    24 │
└───────────────────────────────────────────────────────────────────────────────┘
```

| Region | Size (px) | Holds | The part that scrolls |
| --- | --- | --- | --- |
| Top bar | 40 high | Project switcher, the search and command field, toggles for sidebar, dock and agent panel. | none |
| Rail | 48 wide | Switches the sidebar view: Explorer, Tools, Search. Settings at the foot. | none |
| Sidebar | 248 (200 to 400) | **Explorer:** the project as typed resources (data, models, runs, artifacts) and as files on disk. **Tools:** the manual tools. **Search:** names and contents. | its list |
| Canvas | the rest; at least 480 beside the agent panel | Tab groups, one viewer per tab. With no tab in front it shows **Start**. | the viewer's body |
| Inspector | 300 (260 to 420) | Properties, parameters, provenance and versions of the resource in the focused tab group's viewer, and of the selection when it is in that viewer. One for the canvas, on its right edge, also with two tab groups: there it lies in the right group, describes the focused group's viewer, and names that tab in its header. Closed by default. | its body |
| Dock | 240 high (120 to 60 % of the canvas) | Terminal, Jobs, History. Under the canvas only, so the conversation keeps its full height. Closed by default. | the open tab's body |
| Agent panel | 400 (340 to 640) | One conversation: session header, turns, pending request, context tray, composer. On the right; a setting moves it to the left. | the turns |
| Status bar | 24 high | Service state, running jobs, requests waiting in any session, the runtime with the sign-in method it uses, the preset and session approvals of the session in the panel, and the network item (workspace interaction, sections 4 and 8). Each item opens its place. | none |

The sizes are starting values, to be tested in B02 and B03.

**Rules**

- **The window never scrolls.** Each region has the one scrolling part the table names. The tab strip, the viewer toolbar, the selection bar, the session header, the pending request, the context tray and the composer are always in view. Opening the dock or the inspector shrinks the viewer's body and nothing else. One exception keeps short windows usable: where the agent panel is less than 480 CSS px high, or cannot show the fixed parts of a waiting request whole, its session header, pending request and tray scroll with the turns in one scroller, with the request brought into view, and only the composer stays fixed. Likewise, where the canvas is less than 360 CSS px high, its tab strip, toolbar and selection bar scroll away with the viewer's body, and only the composer strip stays fixed.
- Shell regions are flat, separated by a hairline. The ground colour lies behind the top bar, the rail, the sidebar and the status bar; the surface colour behind the canvas, the inspector, the dock and the agent panel. Rounded cards belong inside regions.
- **One grid.** It holds for the sidebar, the canvas, the inspector, the dock and the agent panel. Text and the outermost controls start 12 px from the region's left edge and end 12 px from its right edge, measured inside its border to the text and to the control's box, in the header, the body, the selection bar and the message field alike. The top bar and the status bar keep the same 12 px at their two ends. A row of a list is a control as wide as the region, so that its wash and its selection bar reach both edges; what stands in the row keeps the 12 px, its last control included.
- **The first row.** A region's first row is at least 36 px high with its rule, whatever it holds (a name, tabs, a session), so that the rules of neighbouring regions meet as one line; a viewer's toolbar, the selection bar and the dock's header are the same. It holds small controls only, 28 px high, and its icon buttons are 28 px squares like the toggles of the top bar, so that icons at the same edge stand in one column. What a row holds is centred in its height. For a coarse pointer the rows beside the dock's divider grow until their controls keep the distance below. The names, headers and bars of the frame are not selectable text; what the regions hold is.
- A divider is a 1 px line with a transparent grab area centred on it: 8 px wide, and 24 px wide where the primary pointer is coarse (`pointer: coarse`). Beside a vertical divider no other control sits within 12 px of its centre; the rows of a list are the exception, and there the divider lies on top. Above and below the dock's divider that distance is 4 px for a fine pointer, so that the rows there keep their height, and 12 px for a coarse one; Resize in the region's menu does the same without the divider. Nothing covers a divider's grab area, an inspector that lies over the viewer included. The distance is a least one: a row's own inset counts towards it and is never added to it. Rules and backgrounds still run to the region's edge. Dragging resizes without animation, and double-clicking restores the default. A divider is also a focus stop between its two regions: the arrow keys move it 16 px, and Home and End go to the minimum and the maximum. A drag and the keys act on the size as it is shown: in a window that has taken room from a region, the first move starts from what is on the screen, so the line never lags the pointer and no key press is dead. A drag that ends at the size it began with changes no stored size, and Escape during a drag puts the size back. Each resizable region's header has one menu, and its last group is "Resize": Minimum, Default and Maximum, each with its size in pixels, for people who do not drag. They are commands, not a choice that stays marked. What a hosted view adds to that menu comes before the group.
- When the window is too narrow for the stored sizes, the sidebar gives way first and the agent panel second, each down to its minimum; the canvas keeps 480 px. This is a function of the window's width alone: the stored sizes are not changed and come back when the window grows. Only the person changes a stored size, by moving that region's divider or choosing from its menu.
- The inspector pushes the viewer while the canvas keeps 360 px beside it; the viewer's body is narrower than that by its own padding. Otherwise it opens over the viewer's body, below the toolbar, with a close button; it then takes focus, closes with Escape and returns focus to its toggle. Every viewer's toolbar has that toggle; pressing it focuses that viewer's tab group, and the inspector describes the viewer of the focused group.
- The canvas splits into at most two columns in version 2.0. Each tab group has its own tab strip and keeps at least 320 px; a split that would leave less is not offered, and a split that no longer fits becomes tabs of one group and comes back when the window grows. The selection bar appears in the group where the selection was made.
- A viewer's toolbar and the selection bar keep their first items when they run out of width and move the rest into a "···" menu, last item first.
- An agent session opens tabs in the background, at the end of the focused group's strip (workspace interaction, section 5). When such a tab does not fit in the strip, its entry in the list of all tabs carries its unseen mark, and the button that opens the list says in its name how many tabs are not yet viewed. The button itself shows no mark: readers took a mark there for something of the agent's ("AI menu", "10 agent items"). When no tab is in front, the canvas shows Start under the tab strip, and Start lists what agents opened.
- Sizes, open tabs, splits, toggles and the window's size persist for each project in the application's own data, not in the project folder, under the key `isd.layout.v2:<project key>`. v1 stored no layout, so nothing is migrated. `Reset layout` is a command.
- `F6` and `Shift+F6` move through the visible regions in reading order: top bar, sidebar, canvas, inspector, dock, agent panel, status bar. With the agent panel on the left, it comes before the sidebar. The rail belongs to the sidebar's stop: with the sidebar closed, the stop lands on the rail. While a sheet is open the regions behind it are out of reach, and `F6` goes to the sheet itself, which is the way out of a terminal or an editor in it.
- **Names for assistive technology.** A divider is named by what it resizes: "Sidebar width", "Agent panel width", "Inspector width", "Dock height". The top bar's toggles are "Sidebar", "Dock" and "Agent panel", each pressed while its region is shown; the inspector's toggle is in the viewer's toolbar and is "Inspector". The rail is the navigation landmark "Sidebar views". A region's menu is "Sidebar menu", "Agent panel menu", "Inspector menu" or "Dock menu", and a sheet's close button "Close sidebar", "Close inspector" or "Close dock". The switch of the narrow layout is the group "Canvas or agent". A status item's name is its label and its value ("Jobs, 2").

**Window widths.** The breakpoints come from the sizes above. Rail, canvas minimum and agent-panel minimum need 48 + 480 + 340 = 868 px. With the sidebar and the agent panel at their defaults the sum is 48 + 248 + 480 + 400 = 1176 px, rounded up to 1180 to leave room for the hairlines.

| Width | Layout |
| --- | --- |
| 1180 and above | Sidebar, canvas and agent panel side by side. |
| 868 to 1179 | Canvas and agent panel side by side. The sidebar opens from the rail as a sheet from the left; opening a resource closes it, and expanding a folder or searching does not. |
| Below 868 | One main region at a time, Canvas or Agent. The sidebar, the inspector and the dock open as sheets. Below 720 the rail folds into a menu button in the top bar. |
| 320 (the reflow limit, reached with the interface zoom) | As below 868. No content needs scrolling in two directions except data viewers. |

| Window | Layout | Canvas | Notes |
| --- | --- | --- | --- |
| 1360 × 860, the new default | wide | 664 | The inspector pushes: the canvas keeps 364 beside it. |
| 1280 × 800 | wide | 584 | The inspector opens over the viewer's body. |
| 960 × 1080, half of a 1920 screen | medium | 512 | Agent panel 400. |
| 900 × 640, the v1 default | medium | 480 | Agent panel gives way to 372; its height is 576. |
| 720 × 900, half of a 1440 screen | narrow | 672 | One main region at a time. |

The default window grows from 900 × 640 to 1360 × 860, clamped to the screen's work area. The minimum grows from 560 × 480 to 640 × 512, so that the interface zoom reaches 200 % in every window (section 8). v1 did not remember its window size, so every upgrading user starts at the new default.

**One main region at a time (below 868).**

- The top bar's centre holds a two-part switch, **Canvas | Agent**, and the search and command field becomes a button. The region that is not shown keeps its state.
- The switch shows a dot on **Agent** when a request or a question waits or a turn has ended unread, and on **Canvas** when something there is unseen.
- While Canvas is shown, a one-line **composer strip** sits at its foot: the number of chips in the tray, a message field that grows to three lines, Send, and while a turn runs its live line with Stop. It sends to the session in the panel, and its count includes every chip, the view chip too. A waiting request shows there as "1 request waiting · Show". So a person can select, see that the selection is attached, ask and stop without leaving the data. Opening the chip count or the request switches to Agent.
- Opening a resource from a sheet while Agent is shown switches to Canvas. Adding a selection to the message does not switch; the strip's chip count changes and says "Added" beside it.
- A canvas that is not shown counts as out of view: what changes there is unseen.

**The session header when narrow.** What each item shows is decided by the panel's width alone and never by the session's state, so that nothing moves under a pointer while a turn runs: the state has a slot as wide as its longest wording at that width. As the panel narrows the header gives up, in this order: the session's name (the number stays); the word "Permissions" (its icon and count stay); the state's words, which shorten ("needs a decision" to "asks you"). "Follow" keeps its word beside its switch at every width.

**The status bar when narrow.** Items leave in a fixed order as the bar narrows: network, permissions, runtime, jobs. They move into a "More" item at its right end. Requests waiting and the service's state always stay. Below 480 px every item is an icon with its count, and the service's icon itself shows the state by its shape (a tick, a warning sign), not by colour alone. The status bar never scrolls.

**The agent panel's height.** At the smallest side-by-side window the panel is 576 px high. The session header takes 40. The pending request takes up to 40 % of the panel, and more only where its fixed parts need it. Those parts are never cut: its heading, the command or target, where it runs, what it needs beyond the project, the first three lines of the agent's reason and its answers stay in place, and a longer reason scrolls under a "More" mark. The tray shows two rows of chips and then "+3 more", which expands it in place to its full list. While a request waits, the tray shows one row. The composer's field is 2 to 8 lines. The turns get the rest. A short panel gives up height in this order: the turns, down to 120 px, and to 72 px while a request waits; then the agent's reason, down to two lines. If the request's fixed parts still do not fit, the panel scrolls as one, as it does under 480 px.

**Start.** With no tab in front, the canvas shows the project summary, what agents opened in the background ("Opened by Agent 1"), recent artifacts and the three ways in (workspace interaction, section 9). Start moves keyboard focus to the composer only when the project opens, and only when the composer is visible. With no project open, Start offers Open folder, New project, the recent projects, and the one tool that needs no project, Single sequence, as v1 does. Its result can be exported and is not kept as an artifact, and the agent panel waits for a project. New project asks for a name and a folder, and proposes a folder of that name in the person's documents. It is also where the one-time offer to copy v1 projects into folders appears: the migration copies and never moves (ADR 0003).

**Where v1 goes.** All v1 functions stay. [The function map](v1-function-map.md) lists every v1 screen and action with its place; the table below gives the rules it follows.

| v1 | v2 |
| --- | --- |
| Projects page, `Mod+O` | Project switcher in the top bar, also on `Mod+O`; Start lists recent projects. A project opens in its own window, one window for each project (ADR 0003). |
| Single sequence, Predict, Train, Compare, Atlas | The Tools view of the sidebar and Start. Each opens as a canvas tab. A tool tab holds everything its v1 page held, unless a row below says it moved. Their results are artifacts like any other. Atlas is built from the Track viewer and the Map viewer of section 6. |
| Open in Atlas, Use in Predict and the other hand-offs from one tool to another | The other tool opens in a new tab, filled in. A tab that an earlier hand-off filled and nobody has changed since is used again, so nothing typed is lost and tabs do not pile up. |
| Importing a dataset: choosing the file, the preview, the column mapping | The Import dataset sheet, opened from Explorer's menu, from the command field, or by dropping a FASTA, CSV or TSV file. It copies the file into `data/` and makes it a dataset in one step (`datasets.import`, ADR 0003). |
| The top bar's active dataset | Each tool tab chooses its own dataset in its header, starting from the one last used in the project. |
| `Mod+Enter` to run, `Mod+.` to cancel, `Mod+E` to export | Unchanged while focus is in a tool tab (workspace interaction, section 11). Two keys change, and the release notes say so: Single sequence exports on `Mod+E` and no longer on `Mod+S`, which saves; and Predict's results move with the arrow keys and no longer with `J` and `K`. |
| Exports to the Downloads folder | Unchanged: an export puts a copy in Downloads without asking, and "Export to…" chooses another place. The results themselves stay in the project's `results/` folder. |
| Jobs page | Dock, Jobs tab, and the count in the status bar. The tab lists this project's jobs, and a switch shows every job on this computer, as the v1 page did. A job opens in its tool's tab with its inputs and results filled in, by the hand-off rule above; a job that no tool owns opens in the Job viewer (section 6). Stopping a job asks first, as in v1. |
| Provider panel; licences and notices | Settings, under Models and About. |
| Predict's model resources and head catalog | Settings, Models: the models on this computer with their Download, Update and Remove commands, and the head catalog. A tool tab keeps the copy command for the model or head it has chosen. A control that cannot run because the provider or a model is missing says so in its place and links to Settings, Models. |
| `Mod+1` to `Mod+7` for pages | `Mod+1` to `Mod+9` select canvas tabs. Tools are reached by name through the command field. `Mod+W` closes a tab and no longer the window. The release notes say both. |

A v1 page does not fit a tab unchanged. Its `Workbench` layout becomes two columns only from 960 px, and the canvas is 664 px wide in the default window. B05 changes `Workbench` to take two columns from 640 px of its own width with a 280 px settings column, and to position its sticky parts against the tab's scroller instead of the window.

**Settings** opens as a canvas tab with these pages: General (theme, interface zoom, keyboard), Agents (runtimes and their credentials, "Studio configuration only", the preset new sessions start with, each session's grants, external sessions), Permissions and data (what asks first, what may leave the machine, network access, whether the project allows the preset No limits), Tools and skills (external MCP servers; review of skills and plugins before they load), Budgets, Models, About. Each page is designed in the issue that builds what it controls (F02 to F05, D06, Epic E); this document fixes only where they live. Start, the Tools view and About are built with the shell (B03), the dock's Jobs tab with the dock's other views (B07), and the Models page with the tool tabs (B05), which moves the v1 provider panel and model catalog there.

**Files from outside.** Files dropped from the operating system onto Explorer or the canvas are imported into the project's `data/` folder through a workspace command, so the import is recorded; the person's own drop never asks (workspace interaction, section 4). A file that can be a dataset opens the Import dataset sheet instead, as the table above says. Dropped onto the composer, they are imported the same way and then attached.

## 5. Tokens

### 5.1. Colour

The ISD token names stay as they are; they come from the shared ISD design tokens, and v1 components use them. A light theme gives the same names light values, so `--ink` means "the ground" in both themes.

- The theme is the `data-theme` attribute on the root element, `dark` or `light`. It follows the operating system until the person pins one in Settings. Tailwind's `dark` variant, which v1 keys to the `.dark` class, is keyed to the same attribute. The shell sets the attribute and the window's background colour before the first paint, so a light window never starts dark.
- Light values are declared for `[data-theme="light"]` and for `[data-theme="light"] [data-project]`, because a project block sets `--accent`, `--accent-2` and the ramp on its own element and would otherwise keep its dark values. A project that brings its own ramp gives `--accent-2` and the heat stops for both themes. The selection and the focus ring take nothing from it: they are neutral (section 5.3).
- Only the shell reads the theme, to set `color-scheme`, the toaster's theme and the window's theme. No component tests which theme is active. A component that draws on a canvas or reads tokens in script uses the `useTheme()` hook of the design-system folder, which watches the attribute, and draws again when it changes.

| Role | Token | Dark | Light |
| --- | --- | --- | --- |
| Ground | `--ink` | `#111013` | `#f5f3f0` |
| Surface | `--ink-2` | `#18161b` | `#ffffff` |
| Well, control, hovered row | `--ink-3` | `#201e24` | `#eceae6` |
| Hover and pressed on a well | `--ink-4` | `#29262e` | `#e1ded9` |
| Words | `--chalk` | `#f3f1ee` | `#18161b` |
| Quieter words, placeholders | `--quiet` | `#aba6b0` | `#5f5a66` |
| Hairline | `--line` | `#34313a` | `#dcd9d5` |
| Popover edge | `--line-2` | `#4a4651` | `#c9c5c0` |
| Control outline (new) | `--outline` | `#77737e` | `#7d7984` |
| Data ramp | `--ramp-1` to `--ramp-6` | unchanged | unchanged |
| Primary action fill | `--accent` | `#d8606c` | `#d8606c` |
| Primary action, hovered (new) | `--accent-hover` | `--ramp-2` | `--ramp-3` |
| Primary action, pressed (new) | `--accent-press` | `--ramp-3` | `#d25766` |
| Words on the primary action (new) | `--on-accent` | `#111013` | `#111013` |
| Small coloured words, links | `--accent-2` | `#f8858d` | `#ad3448` |
| Selection on the interface (new) | `--select` | `--chalk` | `--chalk` |
| Selection wash (new) | `--select-wash` | `#322f39` | `#e1ded9` |
| Focus ring | `--ring` | `--chalk` | `--chalk` |
| Letters on painted data (new) | `--on-data-light`, `--on-data-dark` | `#ffffff`, `#000000` | `#ffffff`, `#000000` |
| Success | `--success` | `#6fbf8f` | `#1b6f44` |
| Warning (dark value new) | `--warning` | `#e8c547` | `#855600` |
| Danger | `--danger` | `#f07a4f` | `#b0360f` |
| Agent tone (new) | `--agent` | `#9aa9ff` | `#3d4bb8` |
| Agent wash (new) | `--agent-wash` | `#1f2030` | `#eceefb` |
| Popover shadow (new) | `--shadow-pop` | `0 8px 24px rgb(0 0 0 / 0.5)` | `0 8px 24px rgb(24 22 27 / 0.16)` |
| Scrim (new) | `--scrim` | `rgb(0 0 0 / 0.55)` | `rgb(24 22 27 / 0.32)` |
| Figure background | `--paper` | `#ffffff` | `#ffffff` |

Measured contrast (WCAG 2 ratio) against ground, surface, well and pressed well, in that order:

| Colour | Dark | Light | Needs |
| --- | --- | --- | --- |
| Words | 16.8, 15.9, 14.6, 13.2 | 16.2, 18.0, 14.9, 13.4 | 4.5 |
| Quieter words | 8.0, 7.5, 6.9, 6.2 | 6.0, 6.7, 5.6, 5.0 | 4.5 |
| `--accent-2` | 7.9, 7.5, 6.9, 6.2 | 5.6, 6.2, 5.2, 4.7 | 4.5 |
| Success | 8.6, 8.1, 7.5, 6.8 | 5.6, 6.2, 5.1, 4.6 | 4.5 |
| Warning | 11.3, 10.7, 9.8, 8.9 | 5.7, 6.3, 5.3, 4.7 | 4.5 |
| Danger | 6.9, 6.5, 6.0, 5.4 | 5.6, 6.2, 5.2, 4.6 | 4.5 |
| Agent tone | 8.6, 8.1, 7.5, 6.7 | 6.5, 7.2, 6.0, 5.4 | 4.5 |
| Control outline | 4.1, 3.9, 3.6, 3.2 | 3.8, 4.3, 3.5, 3.2 | 3 |
| Focus ring, solid (`--chalk`; on the grounds and both washes) | at least 11.6 | at least 13.3 | 3 |
| Words on `--accent`, its hovered fill and its pressed fill | 5.2, 8.5, 5.9 | 5.2, 5.9, 4.8 | 4.5 |

Words and quieter words also pass on both washes, the selection wash first: words at 11.6 and 14.2 in dark and 13.4 and 15.5 in light, quieter words at 5.5 and 6.7 in dark and 5.0 and 5.8 in light. `--accent-2` passes on the selection wash as well (5.5 in dark, 4.7 in light). The selection wash measures 1.26:1 (dark) and 1.12:1 (light) against a hovered row, `--ink-3`: it is a lift and not a signal, and the full-height bar is what tells a selected row from a hovered one.

Five things follow from the measurements:

- `--outline` is new because the v1 input outline, `--line-2`, measures 2.0:1 on the surface, under the 3:1 that a control's boundary needs. Inputs, checkboxes and other controls whose edge is their only boundary take `--outline`; `--line-2` stays for popover edges, which a shadow also marks.
- `--on-accent` is new because v1 writes the primary action's label in `--ink`, which becomes a light colour in the light theme.
- `--accent-hover` and `--accent-press` are new because v1's button names ramp steps directly, and the light pressed step, `--ramp-4`, would leave its label at 4.2:1.
- The primary action's fill measures 3.6:1 on the light surface and less on the light wells. That is acceptable because its label, at 5.2:1, identifies it; a control drawn only as a shape takes `--outline`.
- The two washes are close to their surfaces and to each other, so a wash never carries meaning alone (section 5.3). The selection wash is neutral on purpose: the first readers took a rose selected row and a rose focus ring for errors, and readers of a neutral selection did not.

**States every control has.** Hovered: the well, or `--ink-4` on a well. Pressed: `--ink-4`. Disabled: quieter words on the well, a hairline edge, the not-allowed cursor, and its reason beside it or in its description; it stays focusable (`aria-disabled`) so that the reason can be read. On, for a toggle: the well, a 2 px bar in `--select` on one edge, and `aria-pressed`; never the wash alone. Text selection (`::selection`) is `--accent` at 38 % in both themes, as in v1.

### 5.2. The colour roles

- **The colour line (kept, narrowed).** The ramp is reserved for data and for the single primary action of a view; links and text selection (`::selection`) also use it. It no longer marks the person's selection or keyboard focus on the interface: those are neutral (section 5.3), so that a rose never says "error" where it means "picked". A project can bring its own ramp through `[data-project]`.
- **The agent tone (new).** One provider-neutral colour for what an agent did or is doing: the chips of its marks, its change markers and unseen marks, its working indicator and its name in History. It always comes with the `Sparkles` glyph or the word "Agent", never fills a button and never encodes data. Against either accent token it is at least 20 ΔE away (OKLab distance × 100) under normal vision and 16 under simulated colour-vision deficiency. It is close to two chart colours, the violet (8.5 ΔE) and the blue arm of the signed scale (5.4 ΔE), and a line in it disappears against bright heat cells. So on data an agent mark is never a fill (section 5.3).
- **Status (kept; the dark warning is new).** Success, warning and danger always carry an icon or a word, and never serve as a series colour. In the dark theme the warning is a yellower amber than v1's `#e2ad5a`, which stood 12 ΔE from danger (7 under simulated deuteranopia): a reader of the components called the two "nearly the same colour". It now stands 18 ΔE from danger and 16 from success under normal vision, and at least 12 and 10 under simulated colour-vision deficiency. The light theme has no such colour: every status colour there has to be dark enough for 4.5:1 on the grounds, which leaves warning 10 ΔE from danger, and 2 under simulated deuteranopia. There the glyph and the word tell the two apart and the colour does not, which is why neither may ever be missing.
- **Runtimes are named in words.** Studio shows no provider logo and no provider colour, and names a runtime as ADR 0001 allows.

The limits of 20 and 16 ΔE here, and of 8 and 15 in section 7, were chosen: 8 is where two adjacent fills stay distinguishable under colour-vision deficiency in our tests, and 15 is where two marks that touch do under normal vision.

### 5.3. Selection, focus and marks

Selection and keyboard focus are neutral: on the interface they take `--chalk` (as `--select` and `--ring`), and on data they were already a `--chalk` line. The ramp is not used for them: it carries the data, the primary action and the links, and a rose that marks a selected row or a focus ring reads as an error. A selected thing still looks different on the interface and on data, because on data a fill under it would change the values it covers.

| | On the interface: rows, chips, text | On data: bases, residues, cells, bars, points |
| --- | --- | --- |
| The person's selection | `--select-wash` with a 2 px bar in `--select` (`--chalk`) on the leading edge; text keeps its colour | A 2 px `--chalk` line between two 1 px `--ink-2` casings, around each run of selected items. No fill, so the values under it keep their colour. Where the view has an axis or a ruler, a bracket on it in `--chalk` as well. |
| Keyboard focus | A 2 px outline in `--ring` (`--chalk`) with a 2 px gap | The **position cursor**: four corner brackets in the same three lines, just outside the item or the run it is on (four arcs around a round mark), and a caret on the ruler where there is one. A closed outline is always a selection; corners are always the cursor. |
| An agent mark | `--agent-wash` with the `Sparkles` glyph and a chip "Agent 1" | The same three lines, dashed 4 px on and 4 px off, with the chip "Agent 1" beside them. The agent tone is in the chip only. Never a fill. |
| A change marker | On a list row or a tab, for a change by an agent's session: the unseen mark before the name, once, and nothing at the end of the row and no bar. On a list row one quiet word after the name says what happened: "changed", "new" or "opened"; a tab has the mark alone. A change by anyone else has no mark: its row has the word, and its tab has nothing. What is in view has neither. The name and the tooltip say who and that it is not yet viewed ("changed by Agent 1, not yet viewed"; "Changed by Agent 1 · not yet viewed") | A 3 px bar in the actor's colour on the trailing edge of the changed track or panel, or a corner tag on a figure |

- Selection and focus share a colour on the interface and differ by shape: the focus ring is an outline with a gap around the whole control, and a selected row is a bar flush with one edge and a wash. A control that is both shows both.
- An outline encloses each run of neighbouring items as one shape, not each base. The chalk line always meets its own casings at 15.9:1 or more, so the outline shows whatever lies inside and outside it; the token test checks that pair and the chalk line against the surface. Where an agent mark and the selection overlap, the mark's lines run 4 px outside the selection's along the part they share, so both show.
- **Letters on painted data** take `--on-data-light` or `--on-data-dark`, whichever has the higher contrast with the fill. Pure white and pure black are used because one of them reaches at least 4.58:1 on any colour at all, which the two word colours do not (they leave `--ramp-4` near 4.1:1). On the fills defined here the lowest is 4.65:1. A letter is drawn only at 10 px or larger; smaller, the mark carries no letter, and the readout line and the table view give it.
- Every base in a 2D drawing has a 1 px edge in `--outline`, so that one painted with `--heat-0` still shows. The 3D model draws its lowest stop in `--outline` instead of `--heat-0` for the same reason, and uses its library's own selection highlight where that passes the same test; D09 checks this when it chooses the library. The legend shows the lowest stop as the model draws it.
- The leading edge of a row belongs to selection. A change that has not been looked at shows once, as the unseen mark before the name, and the mark carries the actor by its shape as well as its colour (two dots of two colours were told apart by colour alone, and under forced colours not at all): the filled `Sparkles` in the agent tone for a session, the outlined `Sparkles` in quieter words for a change a session's runtime reported. A change by anyone else (a tool, a job, a program outside Studio, an actor Studio does not know) has no mark: a row says it by its word alone and a tab shows nothing, while names and tooltips keep their words ("Changed outside Studio · not yet viewed"). Before the name of a resource (a file, a tab, a row) a dot means unsaved edits and nothing else; the pulsing dot of a running session (section 5.4) sits before the session's name in the session switcher and at the start of the live line, and nowhere on a resource: five readers of five, in two rounds, could not say whether a dot there meant unsaved or unseen, and the two readers of the last round told "not the agent" from the missing sparkle. On a row the mark comes with one quiet word after the name, in the place and style of "in view": "changed", "new" for what was made, "opened" for a tab an agent opened. Readers took the sparkle alone for "made by AI"; the word settles it. A row whose resource is in view carries neither the mark nor the word, because the viewer says what changed in it. Nothing is drawn at the end of the row for it, because one fact is shown once. No bar is drawn on a row's trailing edge: all nine first readers took it for a scrollbar, a flag or a second selection. The change marker, the 3 px bar, is for the tracks and panels of a data view and the corner tag for a figure. It is not built yet: in two rounds no first reader read the bar or the tag right on the components page (a cursor, a handle, a button that asks the agent), so it is drawn in the first data view and read there before this rule is relied on.
- The row whose resource the front tab shows (the open resource in Explorer, the session in the switcher) carries the words "in view" after its name, in `--quiet` at 12 px, with `aria-current="true"`. It has no bar and no heavier weight: readers took a short bar for a glitch and bold for "unread", and neither said "open". A selected row has the full-height bar and the wash. A row that is both has the selected look and the words. In Explorer the highlight follows the front tab, so that the highlighted row is normally the one in view; the words show which row is in view when the person has picked others. A link inside a sentence is underlined.

### 5.4. Type, shape, space and motion

- **Type** stays Inter 400, 500 and 600 with the system monospace: 13 px on 1.45 for the interface, 12 for captions, 11 for eyebrows. Three additions: agent and document prose is 14 px on 1.55, at most 72 characters wide; code, terminal output and sequences are 12 px monospace with tabular figures; the bundled Inter gains the Greek and mathematical ranges, which scientific prose needs and the v1 subset lacks. Names, identifiers and prose use Inter's natural figures and hyphen: its tabular figures widen the hyphen from 0.46 em to 0.65 em, so "RNA-001" reads as if spaced, and they are kept for columns of numbers, counts and timers (`tabular-nums`). Version 1 set them on the whole page. Agent prose carries a `lang` attribute where the runtime reports the language.
- **Shape** stays: 14 px panels and cards, 10 menus, 8 controls, 6 chips.
- **Space** stays on the 8 px grid. Controls are at least 32 px high (28 small); rows in Explorer and History at least 28; tab strips at least 36. These are minimums, so a row grows when a person's text-spacing settings need it. A tab's close button and a chip's remove button keep a 24 px target around a smaller glyph.
- **Elevation** has three levels: flat with a hairline, raised with `--shadow-pop`, and a sheet or dialog over `--scrim`.
- **Motion** stays 150 ms ease-out for state changes. Streaming text appears without per-word animation. One pulsing dot marks each running session, in the session switcher and on the live line. `prefers-reduced-motion` turns off every animation and transition, as in v1; nothing is told by motion alone, so nothing is lost.
- **Icons** stay Lucide at 16 px. `Sparkles` means an agent, `Cog` means Studio.

## 6. Components

The v1 kit stays as documented in its README: actions, form controls, view switches, status and feedback, data, surfaces and layout. Version 2.0 adds the components below. The last column names the section of the companion document that gives the behaviour.

| Group | Component | What it is | Behaviour |
| --- | --- | --- | --- |
| Shell | `PanelGroup`, `Panel`, `Divider`, `Sheet` | Resizable regions with stored sizes, and the sheet of section 3. | section 4 here |
| | `MainSwitch`, `ComposerStrip` | The Canvas and Agent switch and the strip at the canvas's foot, below 868 px. | section 4 here |
| | `TabStrip` | Canvas tabs: kind icon, unseen mark, name, and a close button that shows a filled dot, titled "Unsaved changes", while the tab has unsaved edits; the tab's own name says so ("RNA-001, unsaved changes"), and the button is for the pointer only. Closing is a request (the button, Delete, the tab's menu), for one tab or for several: the strip reports the tabs and, among them, those with unsaved edits, and the host closes them, asking once for the lot when any has unsaved edits, with a third choice, Save and close. When the focused tab goes, focus goes to the next tab, else the previous one, else the empty state's action. With no tab there is no tab list; the empty state says "Nothing is open." Drag to reorder or to a split, with the same moves in the tab's menu. Overflow scrolls, and a button at the end lists all tabs: it shows their number and a chevron and no mark, and is named with a true count ("All 10 tabs, 3 not yet viewed"). The list shows each tab as the strip does, its unseen mark included. A tab's menu is headed with its tab's name and who opened it ("Run 7 · opened by Agent 1"). | 5 |
| | `DropdownMenu`, `ContextMenu` | Menus of items, check items, radio items (one choice among several: the list of all tabs), headings and separators. A check or radio item that is on shows a check glyph and one that is off shows nothing in its place, with no bar. The reason an item is unavailable stands under its label in quieter words, the item stays focusable, does nothing, and shows the not-allowed cursor. A shortcut's hint is at least 12 px. A menu never leaves the screen: it is at most as tall as the room it has, 8 px inside the window, and scrolls inside that with the focused item in view (checked at 720 × 450, the size of 1440 × 900 at 200 %). On opening, focus is on the checked radio item where there is one. Loading is a busy menu with one unavailable item, "Loading…"; an empty menu and one that failed are described by their message, so that entering them reads it. | 5 |
| | `Dock`, `StatusBar`, `CommandField` | As in section 4. The command field filters resources, tools, commands and sessions as the person types. | 11 |
| | `ConfirmDialog` | Asks the person before their own consequential action, where the workspace policy requires it: what each choice does (both outcomes are written, the action's and the safe choice's), to what (the object as a row with its kind's icon and name, between hairlines, never as a well, which reads as a field), and whether it can be undone (always said, in `--chalk`). The acting button is never the filled accent: an ordinary button when the action can be undone, the danger outline when it cannot. The safe choice has focus and is the one Escape and a press outside make. While the action runs the safe button reads "Close" and stays usable, closing does not cancel what was asked for, and a line says so ("What you asked for still happens."). When it fails the buttons are "Close" and "Try again", focus goes to "Close", and the message says what is known and where to look. The dialog is an `alertdialog`. Working is announced: the acting button takes the host's word ("Stopping…") and is `aria-busy`, and a polite status outside it says it once (a busy part may hold back what changes inside it, so the dialog itself is not marked). A press outside while it works does nothing and moves no focus. One optional third action, an ordinary button between the two, serves a tab with unsaved edits ("Close RNA-001 without saving?": "Keep editing", "Save and close", "Close without saving") and several tabs at once ("Close 9 tabs?", with the unsaved ones listed as its objects). An object's name wraps and is never cut short, and a dialog taller than the window scrolls its body and keeps its buttons in sight. After the action focus goes to a line that records the result and does nothing on Enter; after a cancel it goes back to what opened the dialog. Replacing another actor's version is a restore ("Restore Figure-2 to version 2?" with "Keep version 3" and "Restore as version 4"), and removing an artifact archives it and leaves its file in the project folder, unless the person asks for the file to go as well; History brings the artifact back (ADR 0003, sections 3 and 6). | 4 |
| References | `RefChip` | A resource as an object in a line of text or in the tray: kind icon (the same in its peek; a range of a record has the region icon in both), label, optional range with an en dash, such as `RNA-001:35–52`. A base pair carries its word and a middle dot, `RNA-004 pair G3·C21` with the two bases' letters when the host has them and `RNA-004 pair 3·21` without, and has an arc for its icon: with the dash of a range and a chain link a reader took it for a hyperlinked region, and two readers took "3·21" beside a range "3–21" for the same thing. A state that is not current is written in plain words and not in the protocol's names ("stale" reads as bread, "gone" as loss and "unresolved" as loading to a biologist). A reference the agent can still read as pinned is quiet and dashed: "older · v2, now v4", "removed · v2 kept". One it cannot read is a warning, with the warning glyph and in the warning tone (the danger tone is for errors and for what cannot be undone): "v2 not kept", "file not found", "not found in this project". The peek of "v2 not kept" says why it was not kept, or "bring it back from History" is not believed elsewhere. The peek says in one sentence what that means and which version the agent reads ("The agent reads version 2, the one you attached. Version 4 is the newest."), and the refresh button on a missing file is named "Look for notes.md again"; a reference that matches nothing has no such button, and its peek shows no facts. An agent's mark has one form, always with the record's ID: "Agent 1 marked RNA-001:35–52". Every chip does something when it is activated: one that can be read opens what it points at, at the version it holds (read-only when that is not the newest); one that cannot be read has nothing to open, so activating it shows its peek at once and holds it until Escape, a press elsewhere or focus leaving. A dashed border is drawn in `--outline`, so that it can be seen in the light theme. The chip that follows the selection has the leading bar and "Current selection ·", is named "Current selection, RNA-001:35–52, follows what you select" and has the tooltip "Follows what you select until you start typing"; once its pin ("Keep this range", `aria-pressed`) is pressed it is kept: an ordinary chip without the bar and the words, the pin glyph filled, named "RNA-001:35–52, kept". Names put the visible words first and say each fact once ("Figure-2, older, version 2, now version 4"; "Agent 1 marked RNA-001:35–52"), with no space before a comma. The description holds the kind, the last change and, for a chip the agent cannot read, the consequence ("The agent cannot read it. Attach the current version."); such a chip says that it is expanded while its peek is held. When the tray's last chip is removed, focus goes to its add button if it has one, else to its heading. | 1 |
| | `PeekCard` | A small preview that is a real surface (it takes the pointer; its text can be selected): a rendering or the first lines, kind, version, path, last change and its actor. For a chip in the tray, exactly what will be sent. The last change separates who and when with a dot ("Agent 1 · 2 min ago", "You · yesterday", "Outside Studio · today"). Nothing to show is "No preview for this kind of file. Open it to see it.", and a preview that did not arrive is "Studio could not load the preview in time." | 1, 2 |
| | `RefPicker` | Opened by `@` in the composer: a list that filters as the person types, with the current selection and the open tabs first. | 2 |
| Conversation | `Turn` | A message of the person, or one agent turn made of the blocks below. Its menu offers Copy, New session from here where the runtime can branch, and Save as workflow once Epic E provides workflows. | 3 |
| | `Prose` | The agent's words as Markdown without raw HTML, with a `RefChip` for every reference it makes. | 3 |
| | `ActivityGroup`, `ActivityRow` | The agent's actions: one live line while running, a summary line when done, each row opening to its input and output. | 3 |
| | `Thinking`, `PlanList` | The reasoning summary, collapsed to one line, when the runtime gives one. The runtime's own plan as a checklist, when it reports one. | 3 |
| | `NoticeRow` | A notice from the runtime (a retry, a compaction, a rate limit) and, as a plain fallback, any event Studio has no component for. Nothing a runtime sends is dropped. | 3 |
| | `RequestCard`, `QuestionCard`, `PermissionList` | A request for a decision, a question from the agent, and the session's approvals and grants, with Revoke. The list is a popover with a heading, not a menu, so that every line in it can be read with the keyboard. | 4 |
| | `LookRow`, `HeldMessage`, `Latest` | An agent's request to look at something, with Show; a message that waits for the turn to end; the button back to the newest output, at the foot of the turns. | 3, 5 |
| | `HighlightBadge` | The badge on a tab and an Explorer row that an agent pointed at. It reads "Agent 1 points here": with the session's label alone, three first readers of three took it for "the agent is working on this now". It goes when the person shows the resource. | 1 |
| | `ArtifactCard` | An artifact the turn made or changed: kind icon, name, version, "Created" or "Changed", a rendering of it (a thumbnail for a figure, the first rows of a table), Open, and Name… to give it a label. | 5 |
| | `TurnSummary`, `UndoList` | Closes an agent turn: what changed, what else happened, how long it worked and waited, the usage the runtime reports, with Review and Undo. The undo list states each step before anything is undone. | 6 |
| | `Composer`, `ContextTray` | The message field with the chips that will be sent above it, and below it the runtime's label and the model, the preset, Attach, and Send. While a turn runs, Stop appears beside Send. | 2, 3 |
| | `SessionHeader` | The session's number and name with a switcher, the runtime's label and the session's state ("Agent 1 · Codex · needs a decision"), Follow, Permissions, New session, and a menu with context and rate-limit use and the runtime's own tools and skills. | 8 |
| Canvas | `ViewerFrame` | The frame every viewer shares: a toolbar (name, version, last change and its actor, the Changed item, Table view, Compare, the inspector toggle), the body, a readout line and the selection bar. The readout line also says when an agent mark is out of sight. Nothing an agent does adds a row to a viewer. | 5 |
| | `CollisionBar` | Appears in a viewer when its unsaved edits meet a change by someone else. | 7 |
| | `SelectionBar` | Appears with a selection: its summary in the workspace's words ("18 nt of RNA-001 (35–52)"), then Add to message, Name…, Copy reference, Inspect and Clear. For a single range it also offers the two ends as number fields. | 1 |
| | `ReadoutLine` | One line at the viewer's foot that names what is under the pointer or the position cursor. | 1, 13 |
| | `AgentMark`, `ChangeMarker`, `UnseenMark` | Section 5.3. The mark is before a tab's or an Explorer row's name: a 12 px sparkle for a session (filled) or a change its runtime reported (outlined), and nothing for anyone else; on a row one word follows the name ("changed", "new", "opened"); its accessible name says who, as in "changed by Agent 1, not yet viewed". | 5 |
| | `SandboxFrame` | Generated HTML on its own origin with no access to the application or the network, under a visible "Sandboxed" label. | |
| | `DiffView` | Two versions of a text, table or figure, side by side or as one marked view. | 6 |
| Dock | `Terminal` | The person's own shell in the project folder. | 12 |
| | `HistoryRow` | Actor, action, the artifacts touched with their versions, time, and Open at this version, Compare and Restore. | 6 |

Every component takes its colours from tokens, has visible focus, works with the keyboard, and has a loading, an empty and an error state: loading is a skeleton of its own shape after 200 ms, with its room there from the first frame so that nothing after it moves when it is drawn (under forced colours the word "Loading…" in the system's grey text, with no boxes drawn), empty is one sentence and the action that fills it, error is what failed, in the service's words, with Retry and always with the warning glyph before it, in every theme: the danger colour is never the only sign of an error.

**Viewers.** Each format the plan lists (section 8) has a viewer inside `ViewerFrame`. Each viewer says what its selection gesture is; nothing else in it selects. Viewers that edit keep their selection for editing. Version 2.0 selects only what ADR 0003 can address: records, ranges, base pairs, residues, features, rows and points, and a shape in data coordinates or in an image's own pixels (ADR 0003, section 5).

| Content | Viewer | Edits | What can be selected | How |
| --- | --- | --- | --- | --- |
| Sequences (FASTA, dataset records) and their tracks; SAE features along a sequence | Track viewer | no | Ranges of positions; a feature | Drag along the sequence; cursor keys; number fields |
| CSV, TSV, Parquet | Data table | CSV and TSV | Rows | Row checkboxes; Shift for a run of rows. The selection attaches itself until a cell is edited, and from then until Save only on request. |
| Python, R, JavaScript, shell | Code editor | yes | Text, sent as a quotation | The editor's own selection. Add to message attaches the file's reference and inserts the selected lines into the message field as a quoted block, which the person can edit before sending. |
| Markdown | Document | yes | Text, sent as a quotation | As in the code editor |
| PNG, SVG, PDF | Figure viewer; SVG is shown as an image | no | The figure; a rectangle of it, in the image's own pixels | "Select area", then drag or type four numbers; a drag without it says how, with the action. The viewer opens fitted and has Zoom in, Zoom out and Fit. The chip's peek shows the crop and says what an area is: a rectangle of the image, in which Studio does not know the records. The message sends the figure's reference with the rectangle, and the agent reads the pixels through Studio. |
| Plotly, Vega-Lite | Interactive chart | no | Points; a range on an axis | Click and Shift-click; a brush; rows of the table view |
| Secondary structure: dot-bracket, CT or BPSEQ, or a dataset column | 2D structure viewer: planar drawing, arc diagram, base-pair matrix | no | Bases; a stem or a loop; a base pair | Click; cursor keys; double-click |
| PDB, mmCIF | 3D structure viewer | no | Residues; a range of them; a chain | Click; cursor keys; the residue table |
| NumPy, Safetensors | Numerical inspector | no | The whole file only, in version 2.0 | |
| Attention and other maps | Map viewer | no | A cell; a rectangle of cells | Click; drag; cursor keys; four number fields |
| Embedding maps | Scatter viewer | no | Points; a cluster | Lasso; click a cluster in the legend; rows of the table view |
| HTML | `SandboxFrame` | no | The whole artifact only | |
| Notebooks (optional) | Notebook viewer | no | The whole notebook only, in version 2.0 | |
| A job that no tool owns: a script, an agent's command, an embedding run | Job viewer: state, inputs, log, and outputs as reference chips | no | The whole job only | |
| Any other file | File details: name, size, type, maker, versions, Open with the system | no | The whole file only | |

The sequence, 2D and 3D viewers of one record work as one (workspace interaction, section 13). Viewers that edit save on `Mod+S` and show the unsaved dot until then. In version 2.0 a workflow is edited as text, in a document tab; a graphical workflow editor is not part of this release.

## 7. Chart colour

Charts use a fixed order of six colours. The first is the project's own; the others are fixed. The order was chosen by computing colour differences, not by eye: OKLab distance × 100 between slots, under normal vision and under simulated protanopia, deuteranopia and tritanopia (Machado 2009, full severity), with limits on lightness and chroma and a contrast check against the surface.

| Slot | Hue | Dark | Light |
| --- | --- | --- | --- |
| 1 | Project (crimson for RiboLoop) | `--accent` `#d8606c` | `--ramp-4` `#ca4a5d` |
| 2 | Blue | `#338ced` | `#257de0` |
| 3 | Yellow | `#d28e05` | `#f2a600` |
| 4 | Aqua | `#00a888` | `#00b894` |
| 5 | Violet | `#9887ef` | `#6a4ce2` |
| 6 | Green | `#0aac23` | `#008a17` |

| Check | Dark on `#18161b` | Light on `#ffffff` | Needs |
| --- | --- | --- | --- |
| Smallest difference between adjacent slots (1–2, 2–3, … 5–6), colour-vision deficiency | 10.0 | 8.8 | 8 |
| The same, normal vision | 21.1 | 23.8 | 15 |
| Contrast with the surface | all at least 3:1 | yellow 2.1:1, aqua 2.5:1 | 3:1, or visible labels |
| Slots 1 to 3, every pair: deficiency and normal vision | 8.5 and 15.6 | 19.5 and 25.4 | 8 and 15 |

**Rules**

- Colours are assigned in this order and stay with their series when a filter removes others. A seventh series is not a seventh colour: fold the rest into "Other" or use small multiples.
- The adjacent-slot check covers bars and stacked areas. Wherever marks can touch or cross (scatter plots, embedding maps and line charts), colour alone separates only the first three slots. Beyond three, add shape, dash or direct labels: blue and violet, and crimson and green, are too close for some readers.
- Orange and magenta are left out because they sit too close to the crimson project colour and to the danger colour.
- **Magnitude** uses the project ramp, with low values nearest the surface. The stops are theme-aware tokens, so no chart hard-codes their order:

  | | `--heat-0` | `--heat-1` | `--heat-2` | `--heat-3` | `--heat-4` | `--heat-5` | `--heat-6` |
  | --- | --- | --- | --- | --- | --- | --- | --- |
  | Dark (as v1's Atlas) | `--ink-3` | `--ramp-6` | `--ramp-5` | `--ramp-4` | `--ramp-3` | `--ramp-2` | `--ramp-1` |
  | Light | `--ink-3` | `--ramp-2` | `#ed7d86` | `--ramp-3` | `--ramp-4` | `--ramp-5` | `--ramp-6` |

  On light, `--ramp-1` is left out because it is too pale to see on white (1.4:1; `--ramp-2` is 2.2:1), and `--heat-2` is the midpoint of `--ramp-2` and `--ramp-3` in OKLab.
- **Signed values** use two arms of four steps that meet at `--ink-3`:

  | | `--div-neg-4` | `--div-neg-3` | `--div-neg-2` | `--div-neg-1` | zero | `--div-pos-1` | `--div-pos-2` | `--div-pos-3` | `--div-pos-4` |
  | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
  | Dark | `#84b9f3` | `#519ced` | `#2370cd` | `#0f4a96` | `--ink-3` | `--ramp-6` | `--ramp-4` | `--ramp-3` | `--ramp-2` |
  | Light | `#0f4a96` | `#2370cd` | `#519ced` | `#84b9f3` | `--ink-3` | `--ramp-2` | `--ramp-3` | `--ramp-4` | `--ramp-6` |

  Each arm is the same four steps in both themes, in opposite order, and the two arms match in lightness step for step (OKLab lightness 42, 55, 68, 77 for blue and 44, 59, 67, 76 for the ramp), so neither sign looks stronger.

- Status and agent colours are never series colours. Text beside a chart uses the word colours, never a series colour. Letters drawn on a painted mark follow section 5.3.
- Every chart, map, track view and structure view has a legend or direct labels that state the scale, a readout for the mark under the pointer or the cursor, and a table view. On light, yellow and aqua marks always carry a direct label.
- A project that brings its own ramp must pass the same checks with its colour in slot 1.
- A figure exported for publication (Export in a figure or structure viewer) renders on `--paper` with the light values of the slots, in both themes, by drawing inside a subtree that carries `data-theme="light"`.

Figures an agent draws with its own code are its own. Studio offers these colours to agents as a ready-made style through its skills and does not force them (plan section 2).

## 8. Accessibility

The target is WCAG 2.2 level AA in both themes, checked in every interface issue and audited in B10. A unit test reads the token file and fails when a pair in section 5.1, a rule in section 5.3 or a check in section 7 drops under its limit.

- **Focus is visible and is never lost.** It is a solid 2 px outline in `--ring` with a 2 px gap, drawn as an outline and not as a shadow, so that it survives forced colours. A scrolling part leaves room for the ring, so that it is not clipped. Where a control fills a bar or a region that clips, as a status item and a list's row do, the ring runs inside the control's own edge. When the focused control goes away (a chip is removed, a request is answered, a tab is closed, a card is dismissed), focus moves to a stated place: the next item of the same kind, else the previous one, else the control that owns the list (the tray's add button, else its heading, for chips; the empty state's action, else its message, for tabs). It never falls to the page. Where a view has not said where focus goes, the shell puts it on the region the control was in, or on the sheet that holds it: on the region itself and never on one of its controls, so that a second Enter does nothing, and nothing scrolls. Only when that region has gone too does it go to the control that opened it, the canvas or the agent panel, in that order. That rule wins whenever the thing the person pressed on is what went: a removal, even one confirmed in a dialog, moves focus to the next item and not to a line of text. When Studio moves focus after the person pressed Enter or Space on something that stays (an answer given, a dialog confirmed whose subject is still there), it lands on a heading or a line of text that does nothing on Enter, never in the message field and never on a button. The one exception is an action whose purpose is to go somewhere (Show, Go to, Open in canvas, a reference): focus lands in that viewer, which ignores Enter and Space for one second (workspace interaction, section 11). While focus is on a line of the turns, the panel does not scroll it away to follow new output. Focus that Studio moved always shows its ring. On opening a project, focus starts in the front tab of the canvas. Follow never changes the tab of a group that holds keyboard focus.
- **Nothing covers focus.** A sheet or dialog takes focus into itself and returns it when closed. A peek never takes focus and closes when focus moves under it. Peeks, menus and sheets form one stack: opening a menu closes a peek, and Escape closes the top of the stack before it does anything else. Sticky headers, the pending request, the Latest button and the notice of an agent mark out of sight have places in the layout and do not float over content. A peek is a real surface, not a window onto what lies under it: it takes the pointer and stays open while the pointer is on it or on its way to it, its text can be selected and copied, and a press on it reaches nothing under it (a press anywhere else closes it). Once Escape has closed it, it stays closed until focus or the pointer has moved. Focus that a closing menu or dialog hands back to a control does not open that control's peek, and neither does a pointer that was resting on the control while the menu closed; the pointer must leave and come back. Focus that a key puts on a control opens its peek where the control comes to rest, even when the page had to scroll to show it, and only a scroll by the person closes it. Only one peek is open at a time. What assistive technology hears is one short sentence on the control, not the card: the kind, the version, what is not current, and who last changed it and when ("Record, version 3. Last changed by Agent 1, 2 min ago."); the preview is for the eye, and the card holds no heading. A peek by touch is not part of this release: the control's own action (Show) opens what the peek previews.
- **Nothing moves under the pointer.** A control keeps its place while a turn runs. Output arriving, a request appearing or a state changing never pushes a button, a switch or an answer sideways or into another's place; what must appear takes a place the layout already keeps for it. A change of layout happens in the same moment as the event that causes it and never later on a timer: what was put away while a request waited comes back when the person answers it, while their pointer is still on the request.
- **Pointer.** Targets are at least 24 px, chips and links in a summary and the items of the status bar included. Data marks smaller than that (bases, cells, residues, points) rely on the equivalent controls: the number fields of the selection bar and the rows of the table view. Every action done by dragging or by a double click has a way without it: `S` for a whole stem or loop, Resize… for a divider, Move in a tab's menu, row checkboxes, number fields for a range or a rectangle, Shift-click for a run, buttons for turning and zooming a 3D model and for panning a drawing. The second click of a double click does nothing on a toggle, on the rail, or in a sheet that the first click opened, so that a person who double-clicks out of habit does not undo what they did.
- **Tooltips.** A tooltip only names or describes its control and never says more than the control's own accessible name or description. It stays while the pointer is over it. Unlike a peek, which has content of its own, it never takes a press: the press goes to the control under it, and the tooltip closes, also when the press opens a menu. Focus that a closing menu, dialog or sheet hands back opens no tooltip. It keeps 8 px from the window's edge.
- **Keyboard.** Every data viewer has a position cursor that the arrow keys move and Shift extends (workspace interaction, section 11). The code editor, the terminal and the 3D model take keys that would otherwise move focus; `F6` always leaves them, and in the code editor Escape followed by Tab does too. The terminal runs with its screen-reader mode available.
- **Colour is never the only signal.** Actors have glyphs and words. Status has icons and words. A reference that is not current says so in plain words, and one the agent cannot read has the warning glyph as well. A toggle that is on has a bar and `aria-pressed`. The chip that follows the selection says "Selection"; a chip that no longer follows is named by what it holds. Charts have labels and a table.
- **Structure for assistive technology.** Each region is a landmark with a name. The conversation is a `log` in which each turn is an article with a heading. The pending request and the context tray are named groups. A viewer's graphic is one focus stop with a name, a text alternative that states what it shows and what is selected, and a visually hidden live region that repeats the readout politely when the position cursor moves or the selection changes. Pointer hover changes only the visible line. The table view of a viewer is a real table, open to everyone, and is how its values are read and selected without sight. Nothing depends on detecting a screen reader.
- **Announcements.** Streaming text is not announced word by word, and the live line with its running time is not a live region. Politely: the end of a turn with its summary line, a message being held, a job finishing, a new selection offered to the tray, a tab opened by an agent, a change out of view, and what a stop key stopped. Assertively: a request or a question in the session in the panel, a collision bar, and a failure. A session that is not in the panel announces politely and starts with its name. When a request or a question waits while the window is not focused, Studio sends one system notification and badges its dock or taskbar icon. Announcements queue: one never replaces another that has not been read out. Each names its actor, and keys are spelled in words ("Shift Command R"). A toast has one place, at the foot of the canvas just above the readout line (in the narrow layout above the composer strip, and above the tray when the agent's view shows). It never covers the readout line, the selection bar, the status bar, a request, the tray or the composer. A toast that offers an action stays while it is hovered or focused, its action is announced with it, and the same action is always available somewhere that is not timed.
- **Reflow and zoom.** The interface zooms from 50 % to 300 % with `Mod+=`, `Mod+-` and `Mod+0`, and remembers the level. The zoom is capped so that the window keeps at least 320 × 256 CSS px, which at the minimum window is 200 %. With the layouts of section 4 it works down to 320 CSS px wide: the top bar keeps the project (as an icon below 400 px), the switch and one menu button.
- **Forced colours.** Outlines, the leading bars, the change markers, the unseen mark (its shape stays and takes the system's text colour), the agent's badge (which keeps its border) and the two-tone selection survive forced colours. A loading placeholder is the word "Loading…" in the system's text colour, not a dashed box. An unavailable menu item and a button that is working take the system's grey text. Data views set `forced-color-adjust: none` for their fills and keep system colours for their outlines and text.
- Content shown on hover can be dismissed with Escape, stays while hovered, and is also reached by focus.

## 9. Implementation

- **Home.** `apps/desktop/src/design-system/` (plan section 12) holds the tokens, the shadcn/ui primitives and the kit. The v1 `styles/` and `components/` folders move there in B03, and the kit's README stays its reference.
- **Token changes.** Added: the light values, `--outline`, `--on-accent`, `--accent-hover`, `--accent-press`, `--select`, `--select-wash`, `--on-data-light`, `--on-data-dark`, `--agent`, `--agent-wash`, `--shadow-pop`, `--scrim`, `--heat-0` to `--heat-6`, `--div-neg-1` to `-4` and `--div-pos-1` to `-4`. Changed: `--ring`, from a ramp step to `--chalk`; the top bar from 48 to 40 px, the rail from 56 to 48, the sidebar from 232 to 248. Nothing is removed or renamed. The light values and the agent tone are offered to the shared ISD design tokens, which own the ISD names.
- **v1 code that assumes a dark ground.** Components that use tokens need no change. B03 updates the rest together with the light theme, so that no v1 page ships unreadable in light:
  - the button, which names `--ramp-2` and `--ramp-3` for its hovered and pressed fills and takes `--accent-hover` and `--accent-press`;
  - charts and bars that draw with `--ramp-1` or `--ramp-2` (the loss, interval, observed-against-predicted and split charts, the Atlas track fill, the class bar on Projects, the file drop, the progress fill, the sidebar), which move to the chart slots or the heat tokens (`--select` is neutral and no longer a ramp step);
  - the two heat scales (Atlas and Train), which move to the heat tokens and draw again on a theme change;
  - focus rings drawn as translucent shadows, which become the outline of section 8, and input outlines, which take `--outline`;
  - the fixed dark settings: the `dark` class and `color-scheme` on the page, the toaster's theme, the popover shadow and the scrims;
  - the primary action's label and the checkbox tick, which are drawn in `--ink` and take `--on-accent`, and placeholders, which take the full `--quiet`;
  - the data table's selected row and the Predict probability bar, which draw with the ramp and take the selection treatment and the heat tokens;
  - the danger badge and the brand badge, whose words fall under 4.5:1 on their tints over `--ink-4` in light (4.02 and 4.15): their tints are lightened until the words reach 4.5:1 over `--ink-4`, and both pairs join the token test.
- **Interface zoom** is new: v1 has none. B03 adds it at the window level and stores the level with the application's settings.
- **Risks to settle early.** `Workbench` inside a tab (section 4). `SandboxFrame`: the application's content security policy has no frame source, and a generated page needs its own origin, so B05 starts with a spike on a custom protocol and proves that a frame cannot reach the application, the service or the network. The terminal, the code editor, the structure viewer and the chart viewers each bring dependencies; the issue that adds one chooses it and checks its licence (AGENTS.md).
- **Order of work.** B02 builds the shell, one conversation and the linked sequence, 2D and 3D views as a prototype on these tokens. B03 ships the shell, the light theme, the interface zoom and the v1 fixes above. B04 ships the conversation components. B05 and B06 ship the viewer frame, the first viewers, the inspector and Explorer. D09 ships the 2D and 3D structure viewers on that frame. B07 ships the terminal and History. B08 and B09 ship references and selection, once each viewer's selection items are defined (ADR 0003). B10 audits accessibility and adds onboarding.

## 10. What the prototype answered

B02 tested nine provisional rules with the [prototype](prototype/README.md) and four readers who had not seen the design: three used it as a scientist would, each on a later build, and one checked interaction and accessibility, twice. The last of them finished the whole task without help. Eight are settled below, and their marks are removed. The sixth stays open.

1. **The agent panel stays on the right.** Both readers followed cause and effect with the conversation beside the data, and neither asked for the other side.
2. **A selection attaches itself, with two guards.** The tray's previews were read and trusted. One reader sent a selection made only to look at: it had been offered during an earlier draft, passed over, and then attached itself once that draft was sent. A third reader, on a later build, sent an area of a figure a second time: it was still selected, so it went with the next message too. A selection now attaches itself once: what is still selected after a send is offered and not attached, and a held message keeps the context it was written with (workspace interaction, sections 2 and 3). The view chip and the view switch read as two controls for one thing, so they are now one: the switch decides, and the chip shows it. "View: shared" did not say with whom, so the switch reads "Agent sees your view".
3. **The agent's changes apply at once, and the account of them must be complete.** A third reader found a command that ran without a question under a preset whose label said it asks, and a Review that said every command had been approved. The preset chooser now says what runs without asking, each command says how it came to run, History lists runs as well as changes, and the first-message notice says that the agent can read the project (sections 2 to 4 and 6 there). The unseen dot, the change markers and the summary were enough to find what a turn did. They were not enough after Review, Undo and Redo: each line of a summary now carries its present state, and Review lists everything the summary lists (section 6 there). The fourth reader finished the task and still could not say what had left the computer: the whole dataset had been read without a question, and no list showed it. The summary, Review and History now list what a turn read and where it went, every answer to a request is in History, and the first-message notice states what the preset allows without asking. The same reader lost a caption to the version numbers after taking the agent's figure, so the answers to a collision are now three, each says the version it will make, and the newest version always has the highest number (section 7 there). The readers saw one preset, labelled "Default". The four presets are now labelled by what the agent may do without asking: Read only, Ask first, Work in this project and No limits (section 4 there).
4. **Background tabs stay, and Follow follows only what the agent asks the person to look at.** A reader expected Follow to show every tab the agent opened; the control now says what it does. Tabs an agent opened are not part of "Your view" until the person has visited them, and Compare and Review each reuse one tab.
5. **The pending request stays above the composer.** It was noticed at once. In a short panel its answers must never be cut, so the order in which a panel gives up height is now stated (section 4). Two ways to answer by accident were found, and both are closed: a request that takes the place of one just answered says that it is new and is inactive for a second, and after the last answer focus stays on the result and does not go to the message field (section 4 there). At 900 × 640 the answers hid what the command needed, and later where it runs; the card now keeps both lines in place and scrolls only the agent's reason, and the reason for a denial is asked for after Deny, not hidden behind a scroll.
6. **The keys** of section 11 there, inside the code editor and the terminal, on macOS, Windows and Linux, remain provisional. The prototype cannot answer this; B03 and B07 do, in the real editor and terminal.
7. **One main region at a time works** with the composer strip. The strip must show the first-message notice, and a viewer under 360 px high shows one of its views at a time (section 13 there).
8. **Sequence, 2D and 3D as one selection was understood**, and so was dragging to select along the sequence and to move the view elsewhere. The double click for a whole stem or loop was not found, and the keys were found only by trying. A click on a segment of the stem-and-loop track now selects that element, `S` does the same from the keyboard, and the readout line shows the keys while a viewer has focus. The position cursor looked like a selection of one base, so it is now drawn as corners (section 5.3). More than half of a 72-nt record was out of sight with nothing to say so, and bases of 6 to 12 px were hard to hit, so the tracks get an overview strip and the drawing takes the nearest base and shows what a double click would take (section 13 there).
9. **Enter sends.** Both readers used it without comment. It is safe only together with the focus rule of section 8: Studio never puts focus in the message field as the result of Enter or Space pressed elsewhere.

**Read against the ADRs before acceptance.** One of the four readers then read both documents for the first time, beside ADR 0001 to 0003 and the Codex findings. The prototype had shown one runtime and one preset, and the documents said more than the runtimes do. What changed: one table of strings states what each preset allows for each runtime, and the notice, the chooser and the panel all take their words from it; a command that runs without the session's limits says so on its card, its row, its approval and its summary, and no host is named that a runtime did not report; the panel shows the credential, its terms and its training default before the first message, and the person's own runtime configuration; Resume is gone, because neither runtime takes up a turn again; and "sandbox" left the screen for "limits". The same reader then read the prototype with these words and would keep "Work in this project", "No limits" and "this session's limits"; the network item was changed to count commands, and the first-message notice to speak of everything sent, with one label for Send. One reader is not a test. The first cold read of B04's panel tests the words again, the four preset labels first.
