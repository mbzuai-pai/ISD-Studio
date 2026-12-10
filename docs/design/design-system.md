# ISD Studio design system for version 2.0

- **Status:** Proposed
- **Date:** 2026-12-10
- **Issue:** B01 (M0)
- **Related:** [v2.0 plan](../development/v2.0-plan.md) sections 6 to 8 and 19; [ADR 0001](../adr/0001-agent-runtime-authentication.md) (agent runtimes and sign-in), [ADR 0002](../adr/0002-agent-adapter-interface.md) (AgentAdapter), [ADR 0003](../adr/0003-workspace-protocol.md) (workspace protocol).
- **Prototype:** The interaction prototype (B02) tests this document.

## 1. Scope

Version 1.0 has a design system: the tokens in `apps/desktop/src/styles/tokens.css`, the base styles beside them and the component kit described in `apps/desktop/src/components/README.md`. It is dark only and built for pages: a sidebar, a top bar and one page at a time.

Version 2.0 turns Studio into a workspace that a scientist and a coding agent use together. This document keeps the v1 system and adds what the workspace needs: a shell of resizable regions, a light theme, a way to show who did what, the conversation and reference components, and rules for chart colour. It decides how things look and behave. It does not decide data shapes (ADR 0003) or what the runtimes can do (ADR 0002); where it needs something from them, it says so.

## 2. Principles

1. **The data holds the centre.** The canvas is the largest region. The conversation sits beside it; below 960 px the two take turns.
2. **One set of objects, two actors.** What the agent makes is an ordinary artifact. The scientist can open it, select in it, edit it and go back to an earlier version, exactly as with their own work. Every change says who made it, or that the maker is not known.
3. **Show what is sent and what is done.** The chips above the message field are exactly the context that goes with the message. Each agent action is a readable record. A request for permission states the exact command, path or address.
4. **Entry points, not modes.** Free exploration, guided workflows and manual tools (plan section 6) are three ways into the same workspace. There is no mode switch: typing a question, starting from a workflow and opening a tool all work at any time.
5. **The agent never takes focus.** It does not move the scientist's view, selection, scroll position or keyboard focus, unless the scientist has turned on "Follow the agent". Its work arrives marked as unseen and waits to be looked at.
6. **Calm by default.** One colour line, as in v1. Agent activity collapses to a line once it is done. Nothing animates to draw attention except a single working indicator.
7. **Both themes, keyboard and pointer, from the start.** Every rule below holds in dark and light, and every action has a keyboard path and a pointer path.

## 3. The workspace shell

```text
┌───────────────────────────────────────────────────────────────────────────────┐
│ Top bar: project ▾ · search and commands · layout toggles                  40 │
├────┬──────────────┬────────────────────────────────────┬──────────────────────┤
│Rail│ Sidebar      │ Canvas                             │ Agent panel          │
│ 48 │ 248          │ tab strip                          │ 400                  │
│    │              │ viewer               ┌───────────┐ │ session ▾            │
│    │ Explorer     │                      │ Inspector │ │ turns                │
│    │ Tools        │                      │ 300       │ │                      │
│    │ Search       │ selection bar        └───────────┘ │ requests             │
│    │              ├────────────────────────────────────┤ context tray         │
│    │              │ Dock: Terminal · Jobs · History 240│ composer             │
├────┴──────────────┴────────────────────────────────────┴──────────────────────┤
│ Status bar: service · jobs · requests · runtime · permissions · network    24 │
└───────────────────────────────────────────────────────────────────────────────┘
```

| Region | Size (px) | Holds | Toggle |
| --- | --- | --- | --- |
| Top bar | 40 high | Project switcher, the search and command field, toggles for sidebar, dock and agent panel. | always shown |
| Rail | 48 wide | Switches the sidebar view: Explorer, Tools, Search. Settings at the foot. | always shown from 720 wide |
| Sidebar | 248 (200 to 400) | **Explorer:** the project as typed resources (data, models, runs, artifacts) and as files on disk. **Tools:** the manual tools. **Search:** names and contents. | `Mod+B` |
| Canvas | the rest, at least 480 | Tabs, one viewer per tab, split into at most two columns and two rows. With no tab open it shows **Start**. | always shown |
| Inspector | 300 (260 to 420) | Properties, parameters, provenance and versions of the current tab or selection. Lives inside the canvas, on its right edge. Closed by default. | `Mod+I` |
| Dock | 240 high (120 to 60 % of the canvas) | Terminal, Jobs, History. Under the canvas only, so the conversation keeps its full height. Closed by default. | `Mod+J` |
| Agent panel | 400 (340 to 640) | One conversation: session header, turns, pending requests, context tray, composer. Right side by default; a setting moves it to the left. | `Mod+Shift+A` |
| Status bar | 24 high | Service state, running jobs, requests waiting for a decision in any session, the runtime and its sign-in state, the session's permission preset, network access. Each item opens its place. | always shown |

`Mod` is Command on macOS and Control elsewhere.

**Rules**

- Shell regions are flat. A hairline separates them, the ground colour lies behind the sidebar, the status bar and the gaps, and the surface colour behind the canvas and the agent panel. Rounded cards belong inside regions.
- A divider is a 1 px line with a transparent grab area centred on it, 8 px wide for a mouse and 24 px for touch, and no other control within 12 px of the centre of its grab area. Dragging resizes without animation; the arrow keys do the same; double-clicking restores the default; "Resize…" in the region's menu offers fixed sizes for people who cannot drag.
- When the window is too narrow for the stored sizes, the sidebar gives way first, then the agent panel, each down to its minimum; the canvas keeps 480 px. If that is still not enough, the layout for the next narrower width applies.
- Sizes, open tabs, splits and toggles persist for each project under a versioned key; `Reset layout` is a command.
- The inspector pushes the viewer while the viewer keeps 480 px; otherwise it overlays it.
- Opening and closing a region never changes what another region shows. Below 960 px the two main regions take turns instead.
- `F6` and `Shift+F6` move through the visible regions in reading order: top bar, sidebar, canvas, inspector, dock, agent panel, status bar. With the agent panel on the left, it comes before the sidebar.

**Window widths.** The default window grows from 900 × 640 to 1360 × 860, clamped to the screen's work area. The minimum stays 560 × 480.

| Width | Layout |
| --- | --- |
| 1280 and above | Sidebar, canvas and agent panel side by side. |
| 960 to 1279 | The sidebar opens over the canvas from the rail and closes after a choice. Canvas and agent panel side by side. |
| Below 960 | One main region at a time, Canvas or Agent, switched from the top bar; the other keeps its state, and the switch shows a badge when the hidden region needs attention. Inspector and dock open as sheets. Below 720 the rail folds into a menu. |
| 320 (the reflow limit, reached by zooming) | As below 960, with the status bar reduced to icons that open a list, and no content that needs scrolling in two directions except data viewers. |

**Start.** The empty canvas shows the project summary, recent artifacts and the three ways in (section 6.6), and puts the cursor in the composer. With no project open it offers Open folder, New project and the recent projects, and it is where the one-time question about moving v1 projects into folders appears (ADR 0003).

**Where v1 goes.** All v1 functions stay, one step from anywhere.

| v1 | v2 |
| --- | --- |
| Projects page, `Mod+O` | Project switcher in the top bar, also on `Mod+O`; Start lists recent projects. |
| Single sequence, Predict, Train, Compare, Atlas | The Tools view of the sidebar and Start. Each opens as a canvas tab. Their results are artifacts like any other. |
| The top bar's active dataset | Each tool tab chooses its own dataset in its header, starting from the one last used in the project. |
| `Mod+Enter` to run, `Mod+.` to cancel, `Mod+E` to export | Unchanged inside a tool tab. Focus decides: in a tool tab they act on the tab, in the agent panel on the turn (section 6.8). |
| Jobs page | Dock, Jobs tab, and the count in the status bar. One job opens as a canvas tab. |
| Provider panel; licences and notices | Settings, under Models and About. Settings opens as a canvas tab. |
| `Mod+1` to `Mod+7` for pages | `Mod+1` to `Mod+9` select canvas tabs. Tools are reached by name through `Mod+K`. |

A v1 page does not fit a tab unchanged. Its `Workbench` layout becomes two columns only from 960 px, and a canvas beside the sidebar and the agent panel is about 660 px wide in the default window. B05 changes `Workbench` to take two columns from 640 px of its own width with a narrower settings column, and to position its sticky parts against the tab's scroller instead of the window.

**Files from outside.** Files dropped from the operating system onto Explorer are imported into the project through a workspace command, so the import is recorded. Dropped onto the composer, they are imported first and then attached.

## 4. Tokens

### 4.1. Colour

The ISD token names stay as they are; they come from the shared ISD design tokens, and v1 components use them. A light theme gives the same names light values, so `--ink` means "the ground" in both themes.

- The theme is the `data-theme` attribute on the root element, `dark` or `light`. It follows the operating system until the person pins one in Settings. The `dark` variant in the stylesheet is keyed to the same attribute.
- Light values are declared for `[data-theme="light"]` and for `[data-theme="light"] [data-project]`, because a project block sets `--accent-2`, `--ring` and the ramp on its own element and would otherwise keep its dark values. A project that brings its own ramp gives `--accent-2` and the heat stops for both themes.
- Only the shell reads the theme, to set `color-scheme`, the toaster's theme and the window's theme. No component tests which theme is active. Components that draw on a canvas or read tokens in script read them again when the theme changes.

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
| Primary action, hovered | | `--ramp-2` | `--ramp-3` |
| Words on the primary action (new) | `--on-accent` | `#111013` | `#111013` |
| Small coloured words, links | `--accent-2` | `#f8858d` | `#ad3448` |
| Selection outline (new) | `--select` | `--ramp-1` | `--ramp-5` |
| Selection wash (new) | `--select-wash` | `#2a1f24` | `#fbe9ea` |
| Focus ring | `--ring` | `--ramp-1` | `--ramp-5` |
| Success | `--success` | `#6fbf8f` | `#1b6f44` |
| Warning | `--warning` | `#e2ad5a` | `#855600` |
| Danger | `--danger` | `#f07a4f` | `#b0360f` |
| Agent tone (new) | `--agent` | `#9aa9ff` | `#3d4bb8` |
| Agent wash (new) | `--agent-wash` | `#1f2030` | `#eceefb` |
| Figure background | `--paper` | `#ffffff` | `#ffffff` |

Measured contrast (WCAG 2 ratio) against ground, surface, well and pressed well, in that order:

| Colour | Dark | Light | Needs |
| --- | --- | --- | --- |
| Words | 16.8, 15.9, 14.6, 13.2 | 16.2, 18.0, 15.0, 13.4 | 4.5 |
| Quieter words | 8.0, 7.5, 6.9, 6.3 | 6.0, 6.7, 5.6, 5.0 | 4.5 |
| `--accent-2` | 7.9, 7.5, 6.9, 6.2 | 5.6, 6.3, 5.2, 4.7 | 4.5 |
| Success | 8.6, 8.1, 7.5, 6.8 | 5.6, 6.2, 5.1, 4.6 | 4.5 |
| Warning | 9.4, 8.9, 8.1, 7.3 | 5.7, 6.3, 5.3, 4.7 | 4.5 |
| Danger | 6.9, 6.5, 6.0, 5.4 | 5.6, 6.2, 5.2, 4.6 | 4.5 |
| Agent tone | 8.6, 8.1, 7.5, 6.7 | 6.6, 7.3, 6.0, 5.4 | 4.5 |
| Control outline | 4.1, 3.9, 3.6, 3.2 | 3.8, 4.3, 3.5, 3.2 | 3 |
| Focus ring, solid | at least 10.7 | at least 4.7 | 3 |
| Words on `--accent`, and on its hover fill | 5.3, 8.5 | 5.3, 5.9 | 4.5 |

Words and quieter words also pass on both washes (quieter words on the light washes: 5.7 and 5.8).

Four things follow from the measurements:

- `--outline` is new because the v1 input outline, `--line-2`, measures 2.0:1 on the surface, under the 3:1 that a control's boundary needs. Inputs, checkboxes and other controls whose edge is their only boundary take `--outline`; `--line-2` stays for popover edges, which a shadow also marks.
- `--on-accent` is new because v1 writes the primary action's label in `--ink`, which becomes a light colour in the light theme.
- The primary action's fill measures 3.6:1 on the light surface and less on the light wells. That is acceptable because its label, at 5.3:1, identifies it; a control drawn only as a ramp-coloured shape uses `--select` instead.
- The two washes are close to their surfaces and to each other, so a wash never carries meaning alone: the selection wash comes with the `--select` outline, the agent wash with the agent's outline or glyph.
- Over data marks (heat cells, bars, bases) a selection is the `--select` outline with a translucent fill of `--select` at about 14%, so that the data stays readable under it. The opaque wash is for rows and text.

### 4.2. The colour roles

- **The colour line (kept).** The ramp is reserved for data, for the person's selection and active state, and for the single primary action of a view. A project can bring its own ramp through `[data-project]`.
- **The agent tone (new).** One provider-neutral colour for what the agent did or is doing: its marks on an artifact, the unseen dot, its working indicator and its name in History. It always comes with the spark glyph or the word "Agent", never fills a button and never encodes data. Against either accent token it is at least 20 ΔE away (OKLab × 100) under normal vision and 16 under simulated colour-vision deficiency. It is close to two chart colours, the violet (8.5) and the blue arm of the signed scale (5.4), and a line in it disappears against bright heat cells. So on a chart or a map an agent mark is a dashed outline with a 1 px casing in the surface colour and a labelled chip, never a fill.
- **Status (kept).** Success, warning and danger always carry an icon or a word, and never serve as a series colour.
- **Runtimes are named in words.** Studio shows no provider logo and no provider colour, and names a runtime as ADR 0001 allows.

**Actors.** Wherever a change is listed or drawn, one of four marks says who made it.

| Actor | Mark | Colour | Drawn on an artifact as |
| --- | --- | --- | --- |
| You | filled dot or initial | words | solid outline in `--select` with the selection wash |
| Agent, with the runtime's and the session's name | spark | agent tone | dashed outline in the agent tone with a labelled chip |
| Studio: a job, the file watcher, a migration | cog | quieter words | not drawn |
| Not known for certain | spark with "probably the agent", or "changed outside Studio" | quieter words | not drawn |

The fourth row exists because an agent's own tools change files without telling Studio. The workspace records such a change itself and can only say who it probably was (ADR 0003). The interface repeats that doubt instead of hiding it.

### 4.3. Type, shape, space and motion

- **Type** stays Inter 400, 500 and 600 with the system monospace: 13 px on 1.45 for the interface, 12 for captions, 11 for eyebrows. Three additions: agent and document prose is 14 px on 1.55, at most 72 characters wide; code, terminal output and sequences are 12 px monospace with tabular figures; the bundled Inter gains the Greek and mathematical ranges, which scientific prose needs and the v1 subset lacks.
- **Shape** stays: 14 px panels and cards, 10 menus, 8 controls, 6 chips. Reference chips are 6.
- **Space** stays on the 8 px grid. Controls are 32 px high (28 small); rows in Explorer and History are 28; tab strips 36. Small controls such as a tab's close button and a chip's remove button keep a 24 px target around a smaller glyph.
- **Elevation** has three levels: flat with a hairline, raised with the popover shadow, and overlay with a scrim. Shadow and scrim strengths are tokens with a value for each theme.
- **Motion** stays 150 ms ease-out for state changes. Streaming text appears without per-word animation. One pulsing dot marks a running turn. `prefers-reduced-motion` removes the pulse and the highlight wash.
- **Icons** stay Lucide at 16 px. Spark means the agent, cog means Studio.

## 5. Components

The v1 kit stays as documented in its README: actions, form controls, view switches, status and feedback, data, surfaces and layout. Version 2.0 adds:

| Group | Component | What it is |
| --- | --- | --- |
| Shell | `PanelGroup`, `Panel`, `Divider` | Resizable regions with stored sizes (section 3). |
| | `TabStrip` | Canvas tabs: kind icon, name, unseen dot, close. Drag to reorder or to a split, with the same moves in the tab's menu. Overflow scrolls and lists in a menu. |
| | `Dock`, `StatusBar`, `CommandField` | As in section 3. The command field searches resources, tools, commands and sessions (`Mod+K`). |
| | `ConfirmDialog` | Asks the person before their own consequential action, where the workspace policy requires it (ADR 0003): what will happen, to what, and whether it can be undone. |
| References | `RefChip` | A resource as an inline object: kind icon, label, optional range, for example `RNA-001:35-52`. States: default, hovered, selected, and the reference states of ADR 0003 other than current: **stale** (a newer version exists; the chip shows the version it holds and still opens it), **gone** (a newer version exists and the earlier contents are no longer kept), **missing** (the resource is known, but its contents are absent or unreadable) and **unresolved** (nothing in the project matches; in the composer, also an `@` that matches more than one thing). Click opens the resource and reveals the range; hover or focus shows a `PeekCard`. |
| | `PeekCard` | A small preview: a rendering or the first lines, kind, version, path, last change and its actor. It stays open while the pointer is on it and closes on Escape. |
| | `RefPicker` | Opened by `@` in the composer: a typed search over resources, with the current selection and the open tabs first. |
| Conversation | `Turn` | A message of the person, or one agent turn made of the blocks below. Its menu offers Copy, Fork from here where the runtime can, and Save as workflow. |
| | `Prose` | The agent's words as Markdown without raw HTML, with a `RefChip` for every reference it makes. |
| | `ActivityGroup`, `ActivityRow` | The agent's actions. While running, the current action is one live line with elapsed time. When done, a run of actions collapses to a summary such as "Read 3 files, ran 2 commands · 48 s". A row opens to its input and output: a command and its output, a file and its diff, a tool call and its result. Output that Studio cut says so: "Show all (cut at 64 kB by Studio)". |
| | `Thinking`, `PlanList` | The reasoning summary, collapsed to one line, when the runtime gives one. The runtime's own plan as a checklist, when it reports one. |
| | `NoticeRow` | A notice from the runtime (a retry, a compaction, a rate limit) and, as a plain fallback, any event Studio has no component for. Nothing a runtime sends is dropped. |
| | `RequestCard`, `QuestionCard` | A request for permission, and a question or form from the agent (section 6.3). |
| | `ArtifactCard` | An artifact the turn made or changed: kind icon, name, "Created" or "Changed", a thumbnail for figures, Open, and Name… to give it a label. |
| | `TurnSummary` | Closes an agent turn: what changed, how long it took, the usage or cost the runtime reports, with Review and Undo where the workspace can do them (section 6.4). |
| | `Composer`, `ContextTray` | The message field with the chips that will be sent above it, and below it the runtime and model, the permission preset, Attach, and Send. While a turn runs, Stop appears beside Send. |
| | `SessionHeader` | The session's title with a switcher for the project's sessions (each with a badge when it waits for the person), the runtime's name and state, context and rate-limit use where the runtime reports them, the runtime's own tools and skills that the session loads, and New session. |
| Canvas | `ViewerFrame` | The frame every viewer shares: a toolbar (title, version, the last change and its actor, an unsaved mark, Compare, the inspector toggle) and the selection bar. |
| | `SelectionBar` | Appears on a selection: what is selected, in the words the workspace gives for it ("RNA-001 · positions 35 to 52 · 18 nt"), then Add to message, Name…, Copy reference, Inspect and Clear. For a range it also offers the two ends as number fields. |
| | `AgentMark` | The agent's highlight (section 4.2). Click its chip to refer to it; dismiss it from the chip. |
| | `UnseenDot` | A 6 px dot in the agent tone on a tab or an Explorer row that changed while out of view; its accessible name is "changed, not yet viewed". |
| | `SandboxFrame` | Generated HTML on its own origin with no access to the application or the network, under a visible "Sandboxed" label. |
| | `DiffView` | Two versions of a text, table or figure, side by side or as one marked view. |
| Dock | `Terminal` | The person's own shell in the project folder (section 6.9). |
| | `HistoryRow` | Actor mark, action, the artifacts touched with their versions, time, and Open at this version, Compare and Restore where the workspace can do them. |

Every component takes its colours from tokens, has visible focus, works with the keyboard, and has a loading, an empty and an error state where it can have one.

**Viewers.** Each format the plan lists (section 8) has a viewer inside `ViewerFrame` and one selection gesture, which also has a keyboard form.

| Content | Viewer | What can be selected |
| --- | --- | --- |
| Sequences and their tracks; SAE features along a sequence | Track viewer | A range of positions; a feature |
| CSV, TSV, Parquet | Data table | Rows; a column |
| Python, R, JavaScript, shell | Code editor | Lines, attached only on request (section 6.1) |
| Markdown | Document | A passage |
| PNG, SVG, PDF | Figure viewer; SVG is shown as an image | The figure; a rectangle of it |
| Plotly, Vega-Lite | Interactive chart | Points; a brushed range |
| Secondary structure: dot-bracket, CT or BPSEQ, or a dataset column | 2D structure viewer: planar drawing, arc diagram, base-pair matrix | Bases; a stem or a loop; a base pair |
| PDB, mmCIF | 3D structure viewer | Residues; a range of them; a chain |
| NumPy, Safetensors | Numerical inspector | A slice |
| Attention and other maps | Map viewer | A rectangle of cells |
| Embedding maps | Scatter viewer | Lassoed points; a cluster |
| HTML | `SandboxFrame` | The whole artifact only; nothing inside it in version 2.0 |
| Notebooks (optional) | Notebook viewer | A cell |

The sequence, 2D and 3D viewers of one record work as one (section 6.10). Viewers with editing (code, tables, documents) save on `Mod+S` and show an unsaved mark until then. The workflow editor is a further kind of canvas tab; it is a later issue and is not designed here.

## 6. Interaction

### 6.1. Asking with context

A deliberate selection in a viewer (a range of positions, a brushed area of a map, lassoed points, table rows) shows the selection bar and puts a chip for it in the context tray. Typing and sending is then enough.

- The tray holds three kinds of chip: the current selection, the resources added with `@`, with Add to message or by dragging from Explorer, and one chip for the **workspace view** (which tabs are open and which has focus). Each can be removed before sending. What is in the tray is what is sent. Removing the workspace-view chip leaves the view out of that one message; the agent can still ask Studio for it through its tools, and each such read shows as an activity row. A switch in the tray's menu withdraws the view for the whole session, on every path (ADR 0003).
- The selection chip follows the selection until the message is sent; the message then keeps the reference and its version. There is one current selection in a project, so a new selection anywhere replaces that chip. A selection added with Add to message is kept as its own chip.
- Placing the cursor or changing tabs attaches nothing beyond the workspace view. A text selection in the code editor is for editing and is attached only with `Mod+L`.
- Name… gives a selection or an artifact a label, such as `Figure-2` or `Cluster-B`, that `@` then finds. A labelled selection is frozen at the version it was made on.
- An `@` that matches nothing, or more than one thing, stays an unresolved chip and Send is disabled until the person picks or removes it.

### 6.2. Following and steering a turn

- The live line shows the current action. Earlier actions collapse as they finish.
- While a turn runs, Stop sits beside Send, and `Mod+.` does the same from the agent panel. Send stays, so a message can be sent during a turn with the pointer as well as with `Mod+Enter`. A stopped turn says "Stopped" and keeps what it had done.
- The composer stays usable during a turn. A message sent then is passed to the running turn where the runtime supports it; otherwise Studio holds it and sends it when the turn ends. The composer says which.
- A change of model or permission preset applies from the next turn, and the composer says so.
- The panel scrolls with new output only while the person is at the bottom. Scrolling up stops it, and a "Latest" button returns.
- A session the runtime no longer holds opens read-only from Studio's record, with the composer replaced by "New session from here".
- Two sessions can run in one project. Actor marks then carry the session's name, and the session switcher and the status bar show which session waits for the person.

### 6.3. Requests and questions

Two things can ask the person for a decision: a runtime, before an action its permission preset does not cover (ADR 0002), and Studio's own workspace policy, before a consequential workspace operation such as overwriting the person's version of an artifact, removing or exporting one, submitting a job or importing from outside the project (ADR 0003).

- A request is pinned above the composer until answered, so it cannot scroll away. Several requests stack with the oldest on top and a count. The status bar counts requests in every session, and the Agent switch and the session switcher show a badge when the panel or the session is not in view. The pinned request never covers the element that has keyboard focus.
- A request states what will run or change, where, and what it touches, in monospace and in full. It offers the answers the runtime or the policy accepts, in their order: the four standard ones first (Allow once, Allow for this session, Deny, Deny and stop), then any the runtime adds, under the runtime's own label. Deny takes an optional reason, which goes back to the agent. Where a runtime allows it, the command can be edited before it is allowed.
- No request times out in the interface, and none is answered for the person. Escape does not answer it, and no answer is bound to Enter alone, so typing cannot approve by accident. When an earlier "Allow for this session" covers a later action, the action's row says "Allowed by your session grant".
- After the answer the request stays in the turn as a record of what was asked, what was chosen and when. A workspace request has more states: waiting; allowed and applied; allowed but refused because the target changed meanwhile; denied; void. A request never times out while its session lives. It becomes void when the person stops the turn that asked, when the session ends, or when the service restarts; the record then says which. A workspace request can outlive a turn that ends normally; it then stays pinned.
- An agent may also ask the person a question or present a form. That is a `QuestionCard`: the question, the fields or choices, Send answer and Skip. Studio adds no requests of its own about scientific choices.
- The person's own consequential actions go through `ConfirmDialog` under the same policy.

### 6.4. What the agent changes

- The agent's changes to artifacts apply at once, within its permissions. They are not proposals to accept one by one. Overwriting the person's version asks first (section 6.3).
- An artifact changed out of view gets the unseen dot on its tab and Explorer row; viewing it clears the dot.
- An artifact changed while in view updates in place. The changed part shows the agent wash for 1 s, and the toolbar says who changed it and when, with Compare. Scroll position and selection stay. If the viewer holds unsaved edits, it is not reloaded and the bar of section 6.5 appears at once. A selection whose target the change removed stays, marked stale.
- When the agent opens something, it opens as a background tab with the unseen dot, and the tab's menu says which session opened it. If the canvas is empty it becomes the visible tab. When the agent selects something, that becomes an `AgentMark`, which the person can dismiss; the person's selection is untouched. When the agent asks the person to look at something, the request appears in the conversation as a link. A "Follow the agent" switch, off by default, lets the canvas go where the agent points instead.
- The turn summary lists everything the turn made and changed. Review opens the differences. Undo restores those artifacts to their versions before the turn, through ordinary workspace commands: if the person has changed one of them since, Undo stops there and shows the bar of section 6.5. Undo does not reverse commands that ran, jobs or network calls, and the summary says so.
- Review, Compare, Open at this version, Restore and Undo are shown only when the workspace still holds the earlier contents (ADR 0003 and issue C07). Otherwise they are absent, not disabled.
- History in the dock lists the recorded changes by every actor and filters by actor and artifact. The inspector shows the same for one artifact.

### 6.5. Changes that collide

Each edit names the versions it was based on (ADR 0003). If the person saves over something that changed in the meantime, or the viewer holds unsaved edits when a change arrives, the viewer shows a bar: "This changed while you were editing", with Compare, Keep mine and Take theirs. Nothing is overwritten silently. If the agent's edit is the stale one, its activity row says so, and the agent sees the refusal and can retry.

### 6.6. Starting points

Start offers the three ways in: a question to the agent, a workflow as an editable first message, and the manual tools. All three stay available afterwards from the composer (`/` lists workflows and skills), the Tools view and `Mod+K`. A finished turn or session can be saved as a workflow from the turn's menu.

### 6.7. When something is missing

| Situation | What the agent panel shows |
| --- | --- |
| No runtime installed | What Studio looked for, and a link to the runtime's own installation instructions. Studio installs nothing itself (ADR 0001). |
| Runtime not signed in | The runtime's own sign-in command or flow, and the ways of signing in that Studio supports for it (ADR 0001). Studio never asks for a subscription credential. |
| Unsupported runtime version | The version found and the supported range. |
| First message to a runtime in a project | One notice saying that the message and the attached context go to that runtime's provider under the person's own account. |
| The permission preset without sandbox or prompts is chosen | A warning that names what it turns off, each time it is chosen. |
| Runtime or service stopped during a turn | The turn marked interrupted, and Resume if the runtime still holds the session. |

The manual tools work in every one of these cases.

### 6.8. Keyboard

| Keys | Action |
| --- | --- |
| `Mod+K` | Search and commands |
| `Mod+O` | Switch project |
| `Mod+B`, `Mod+J`, `Mod+I`, `Mod+Shift+A` | Sidebar, dock, inspector, agent panel |
| `Mod+L` | Go to the composer; with a selection, attach it |
| `Mod+Enter`, `Mod+.` | Send and stop in the agent panel; run and cancel in a tool tab |
| `Mod+S` | Save in a viewer with editing |
| `Mod+1` to `Mod+9`, `Mod+W`, `Mod+\` | Select a tab, close it, split the canvas |
| `F6`, `Shift+F6` | Next and previous region |

- Focus decides what a key does. Inside the terminal and the code editor every key goes to them, except `F6`, `Shift+F6` and `Mod+K`.
- No shortcut uses Control and Alt together, which is how some keyboard layouts type brackets.
- Every shortcut is also a command in `Mod+K` and, for tabs and regions, an item in a menu, so no action depends on a key that a layout lacks.
- On macOS `Mod+W` must be taken from the window's default Close item, or it closes the window.

These are proposals for B02 and B03 to test in the real editor and terminal.

### 6.9. The terminal

The terminal in the dock is the person's own shell, started in the project folder with the person's own environment. It is not the agent's: Studio does not type into it or read from it, and what the person runs there is outside the permission presets, exactly as in a terminal outside Studio. It is also where a person signs in to a runtime (ADR 0001). The agent's commands and their output appear in the conversation as activity rows, and a job's log appears with the job. Files changed from the terminal show up in the project like any change made outside Studio.

### 6.10. Sequence, 2D structure and 3D structure

A record's tab always shows its sequence and tracks. Where the project holds a secondary structure or a 3D structure *of* that record (ADR 0003, section 6), the viewer bar offers **2D structure** and **3D structure**. They open beside the tracks in the same tab, and as tabs of their own from Explorer. A structure is an artifact like any other, with a maker and versions: it comes from a file, a dataset column or a run. Studio draws structures; which predictors exist is not its decision (plan section 2). The Tools view gains **Structure**, which opens these views for a chosen record.

- **One selection.** A selection made in any of the three views is one reference, a range of the record's positions, drawn in all three with `--select` and shown once in the selection bar and the context tray. The workspace translates between positions and the residue numbers of a 3D file. A residue the sequence lacks, or a position the model lacks, is drawn hollow and named in the selection bar, never mapped silently.
- **Gestures.** In the tracks and the 2D drawing: drag along positions, or move with the arrow keys and hold Shift. In 2D, a double click takes the whole stem or loop. In 3D: click a residue, Shift-click to extend; dragging turns the model and never selects. The selection bar's number fields work for all three.
- **Hover** on a position in one view shows it in the others, with its base, its partner if it is paired, and the value of the colouring track.
- **Colour by.** One control paints bases and residues with a track of the record on the heat tokens, or with a property in categories on the chart slots under the rules of section 7. A legend states the scale. Letters on a painted base take whichever of the two word colours reaches 4.5:1 on it.
- **The agent's marks** appear in all three views in the agent's dashed outline over a casing in the surface colour (section 4.2).
- **2D.** A planar drawing by default, with an arc diagram and a base-pair matrix as alternatives; pairs the planar drawing cannot show (pseudoknots) are drawn as crossing lines, and the arc diagram shows them all.
- **3D.** The model never turns by itself. The arrow keys turn it, `+` and `-` zoom and `0` resets, only while the viewer has focus; the same actions are buttons. Representations (ribbon, sticks, surface) are a menu. A screen reader gets the residue table instead of the picture. Without WebGL the viewer says so, and the tracks and the 2D view still work.
- **Figures.** Export stores the view with the figure (camera, representation, colouring, selection), so the same picture can be drawn again.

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

- Status and agent colours are never series colours. Text in a chart uses the word colours, never a series colour.
- Every chart has a legend or direct labels, a hover readout and a table view. On light, yellow and aqua marks always carry a direct label.
- A project that brings its own ramp must pass the same checks with its colour in slot 1.
- Figures made for publication render on `--paper` in both themes.

Figures an agent draws with its own code are its own. Studio offers these colours to agents as a ready-made style through its skills and does not force them (plan section 2).

## 8. Accessibility

- The target is WCAG 2.2 level AA in both themes, checked in every interface issue and audited in B10. A unit test reads the token file and fails when a pair in section 4.1 or a check in section 7 drops under its limit.
- **Focus** is a solid 2 px outline in `--ring` with a 2 px gap, drawn as an outline and not as a shadow, so that it survives the operating system's forced-colours mode; selected rows and tab underlines are drawn so that they survive it too. Overlays, the pinned request and sticky headers never cover the focused element.
- **Targets** are at least 24 px (section 4.3). **Dragging** always has another way: sizes in a region's menu, Move in a tab's menu, Add to message for a row, number fields and Shift-click for a range, buttons and keys for turning a 3D model, and a keyboard form for each viewer's selection gesture.
- **Colour is never the only signal:** actors have glyphs, status has icons and words, stale, gone, missing and unresolved references have text, charts have labels and a table.
- **Announcements.** Streaming text is not announced word by word, and the live line with its running time is not a live region. A screen reader hears the end of a turn, a message being held, a job finishing, a collision bar appearing, each failure and, assertively, each request and question.
- **Reflow.** The narrow layouts of section 3 carry the interface down to 320 CSS px wide.
- `PeekCard` and every other content shown on hover can be dismissed with Escape, stays while hovered, and is also reachable by focus.

## 9. Implementation

- **Home.** `apps/desktop/src/design-system/` (plan section 12) holds the tokens, the shadcn/ui primitives and the kit. The v1 `styles/` and `components/` folders move there in B03, and the kit's README stays its reference.
- **Token changes.** Added: the light values, `--outline`, `--on-accent`, `--select`, `--select-wash`, `--agent`, `--agent-wash`, `--heat-0` to `--heat-6`, `--div-neg-1` to `-4`, `--div-pos-1` to `-4`, and shadow and scrim strengths per theme. Changed: the top bar from 48 to 40 px, the rail from 56 to 48, the sidebar from 232 to 248. Nothing is removed or renamed. The light values and the agent tone are offered to the shared ISD design tokens, which own the ISD names.
- **v1 code that assumes a dark ground.** Components that use tokens need no change. B03 updates the rest together with the light theme, so that no v1 page ships unreadable in light:
  - charts and bars that draw with `--ramp-1` or `--ramp-2` (the loss, interval, observed-against-predicted and split charts, the class bar on Projects, the file drop, the progress fill, the sidebar), which move to `--select`, the chart slots or the heat tokens;
  - the two heat scales (Atlas and Train), which move to the heat tokens and read them again on a theme change;
  - focus rings drawn as translucent shadows, which become the outline of section 8, and input outlines, which take `--outline`;
  - the fixed dark settings: the `dark` class and `color-scheme` on the page, the toaster's theme, the popover shadow and the scrims;
  - the primary action's label, which takes `--on-accent`, and placeholders, which take the full `--quiet`;
  - the danger badge and the brand badge, whose words measure 4.47:1 and 4.44:1 on their tints in light: their tints are lightened until the words reach 4.5:1, and both pairs join the token test of section 8.
- **Risks to settle early.** `Workbench` inside a tab (section 3). `SandboxFrame`: the application's content security policy has no frame source, and a generated page needs its own origin, so B05 starts with a spike on a custom protocol and proves that a frame cannot reach the application, the service or the network. The terminal, the code editor, the structure viewer and the chart viewers each bring dependencies; the issue that adds one chooses it and checks its licence (AGENTS.md).
- **Order of work.** B02 builds the shell, one conversation and the linked sequence, 2D and 3D views as a prototype on these tokens. B03 ships the shell, the light theme and the v1 fixes above. B04 ships the conversation components. B05 and B06 ship the viewer frame, the first viewers, the inspector and Explorer. D09 ships the 2D and 3D structure viewers on that frame. B07 ships the terminal and History. B08 and B09 ship references and selection, once each viewer's selection coordinates are defined (ADR 0003). B10 audits accessibility and adds onboarding.

## 10. What B02 must test

1. The agent panel on the right: does a scientist read cause and effect comfortably with the conversation after the data, or should the default be the left?
2. Attaching a deliberate selection automatically (6.1): is it noticed before sending, and is it ever unwanted? Is the workspace-view chip understood?
3. Applying the agent's changes at once, with the unseen dot and the turn summary (6.4): is that enough to keep track of them, or do some kinds of artifact need a pending state?
4. Background tabs for what the agent opens, with "Follow the agent" off by default.
5. Requests pinned above the composer: are they noticed quickly, and never answered by accident?
6. The keys in 6.8 inside the code editor and the terminal.
7. The narrow layout under 960 px with a long conversation and a wide viewer.
8. Sequence, 2D and 3D as one selection (6.10): is it clear that the three views show the same thing, and is selecting in 3D by click, with drag kept for turning, what people expect?
