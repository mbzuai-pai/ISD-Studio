# ISD Studio design system for version 2.0

- **Status:** Proposed
- **Date:** 2026-12-10
- **Issue:** B01 (M0)
- **Related:** [v2.0 plan](../development/v2.0-plan.md) sections 6 to 8 and 19; ADR 0001 (agent runtimes and sign-in), ADR 0002 (AgentAdapter), ADR 0003 (workspace protocol), each proposed in its own pull request. The interaction prototype (B02) tests this document.

## 1. Scope

Version 1.0 has a design system: the tokens in `apps/desktop/src/styles/tokens.css`, the base styles beside them and the component kit described in `apps/desktop/src/components/README.md`. It is dark only and built for pages: a sidebar, a top bar and one page at a time.

Version 2.0 turns Studio into a workspace that a scientist and a coding agent use together. This document keeps the v1 system and adds what the workspace needs: a shell of resizable regions, a light theme, a way to show who did what, the conversation and reference components, and rules for chart colour. It decides how things look and behave. It does not decide data shapes (ADR 0003) or what the runtimes can do (ADR 0002).

## 2. Principles

1. **The data holds the centre.** The canvas is the largest region. The conversation sits beside it and never covers it.
2. **One set of objects, two actors.** What the agent makes is an ordinary artifact. The scientist can open it, select in it, edit it and revert it, exactly like their own work. Every change says who made it.
3. **Show what is sent and what is done.** The references attached to a message are exactly the context that goes with it. Each agent action is a readable record. A request for permission states the exact command, path or address.
4. **Entry points, not modes.** Free exploration, guided workflows and manual tools (plan section 6) are three ways into the same workspace. There is no mode switch: typing a question, starting from a workflow and opening a tool all work at any time.
5. **The agent never takes focus.** It does not move the scientist's view, selection, scroll position or keyboard focus. Its work arrives marked as unseen and waits to be looked at.
6. **Calm by default.** One colour line, as in v1. Agent activity collapses to a line once it is done. Nothing animates to draw attention except a single working indicator.
7. **Both themes, keyboard and pointer, from the start.** Every rule below holds in dark and light, and every action has a keyboard path.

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
│    │ Search       │ selection bar        └───────────┘ │                      │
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
| Canvas | the rest, at least 480 | Tabs, one viewer per tab, split into at most two columns and two rows. With no tab open it shows **Start**: the project summary, recent artifacts, the tools and workflows to begin from. | always shown |
| Inspector | 300 (260 to 420) | Properties, parameters, provenance and revisions of the current tab or selection. Lives inside the canvas, on its right edge. Closed by default. | `Mod+I` |
| Dock | 240 high (120 to 60 % of the canvas) | Terminal, Jobs, History. Under the canvas only, so the conversation keeps its full height. Closed by default. | `Mod+J` |
| Agent panel | 400 (340 to 640) | One conversation: session header, turns, context tray, composer. Right side by default; a setting moves it to the left. | `Mod+Alt+B` |
| Status bar | 24 high | Service state, running jobs, requests waiting for a decision, the runtime and its sign-in state, the session's permission preset, network access. Each item opens its place. | always shown |

`Mod` is Command on macOS and Control elsewhere.

**Rules**

- Shell regions are flat. A hairline separates them, the ground colour lies behind the sidebar, the status bar and the gaps, and the surface colour behind the canvas and the agent panel. Rounded cards belong inside regions.
- Dragging a divider resizes without animation. Double-clicking it restores the default. Sizes, open tabs, splits and toggles persist for each project under a versioned key; `Reset layout` is a command.
- The inspector pushes the viewer while the viewer keeps 480 px; otherwise it overlays it.
- Opening and closing a region never changes what another region shows.

**Window widths.** The default window grows from 900 × 640 to 1360 × 860. The minimum stays 560 × 480.

| Width | Layout |
| --- | --- |
| 1280 and above | Sidebar, canvas and agent panel side by side. |
| 960 to 1279 | The sidebar opens over the canvas from the rail and closes after a choice. Canvas and agent panel side by side. |
| Below 960 | One main region at a time, Canvas or Agent, switched from the top bar; the other keeps its state. Inspector and dock open as sheets. Below 720 the rail folds into a menu. |

**Where v1 goes.** All v1 functions stay, one step from anywhere.

| v1 | v2 |
| --- | --- |
| Projects page | Project switcher in the top bar; Start lists recent projects. |
| Single sequence, Predict, Train, Compare, Atlas | The Tools view of the sidebar and Start. Each opens as a canvas tab that keeps its v1 layout (a settings column and results), so the pages move with little change. Their results are artifacts like any other. |
| Jobs page | Dock, Jobs tab, and the count in the status bar. One job opens as a canvas tab. |
| `Mod+1` to `Mod+7` for pages | `Mod+1` to `Mod+9` select canvas tabs. Tools are reached by name through `Mod+K`. |

## 4. Tokens

### 4.1. Colour

The ISD token names stay as they are; they come from the shared ISD design tokens, and v1 components use them. A light theme gives the same names light values under `[data-theme="light"]`, so `--ink` means "the ground" in both themes and existing components need no change. The theme follows the operating system until the person pins one in Settings. No component tests which theme is active.

| Role | Token | Dark | Light |
| --- | --- | --- | --- |
| Ground | `--ink` | `#111013` | `#f5f3f0` |
| Surface | `--ink-2` | `#18161b` | `#ffffff` |
| Well, control, hovered row | `--ink-3` | `#201e24` | `#eceae6` |
| Hover and pressed on a well | `--ink-4` | `#29262e` | `#e1ded9` |
| Words | `--chalk` | `#f3f1ee` | `#18161b` |
| Quieter words | `--quiet` | `#aba6b0` | `#5f5a66` |
| Hairline | `--line` | `#34313a` | `#dcd9d5` |
| Popover edge | `--line-2` | `#4a4651` | `#c9c5c0` |
| Control outline (new) | `--outline` | `#77737e` | `#7d7984` |
| Data ramp | `--ramp-1` to `--ramp-6` | unchanged | unchanged |
| Primary action fill | `--accent` | `#d8606c` | `#d8606c` |
| Small coloured words, links | `--accent-2` | `#f8858d` | `#ad3448` |
| Focus ring | `--ring` | `--ramp-1` | `--ramp-5` |
| Selection wash (new) | `--select-wash` | `#2a1f24` | `#fbe9ea` |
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
| Words on `--accent` (`#111013`) | 5.3 | 5.3 | 4.5 |

`--outline` is new because the v1 input outline, `--line-2`, measures 2.0:1 on the surface, under the 3:1 that a control's boundary needs. Inputs, checkboxes and other controls whose edge is their only boundary take `--outline`; `--line-2` stays for popover edges, which a shadow also marks.

### 4.2. The colour roles

- **The colour line (kept).** The ramp is reserved for data, for the person's selection and active state, and for the single primary action of a view. A project can bring its own ramp through `[data-project]`.
- **The agent tone (new).** One provider-neutral colour for what the agent did or is doing: its marks on an artifact, the unseen dot, its working indicator and its name in History. It always comes with the spark glyph or the word "Agent", never fills a button and never encodes data. It sits 24 ΔE (OKLab × 100) from the accent on dark and 26 on light, also under simulated colour-vision deficiency (20 and 19), so the two roles do not merge. It is closer to the chart violet (8.5), which is why a mark on a chart is a dashed outline with a label and never a fill.
- **Status (kept).** Success, warning and danger always carry an icon or a word, and never serve as a series colour.
- **Runtimes are named in words.** "Codex" and "Claude Code" appear as text. Studio shows no provider logo and no provider colour (ADR 0001).

**Actors.** Wherever a change is listed or drawn, one of three marks says who made it.

| Actor | Mark | Colour | Drawn on an artifact as |
| --- | --- | --- | --- |
| You | filled dot or initial | words | solid outline in the ramp with the selection wash |
| Agent (with the runtime's name) | spark | agent tone | dashed outline in the agent tone with a labelled chip |
| Job | cog | quieter words | not drawn |

### 4.3. Type, shape, space and motion

- **Type** stays Inter 400, 500 and 600 with the system monospace: 13 px on 1.45 for the interface, 12 for captions, 11 for eyebrows. Two additions: agent and document prose is 14 px on 1.55, at most 72 characters wide; code, terminal output and sequences are 12 px monospace with tabular figures.
- **Shape** stays: 14 px panels and cards, 10 menus, 8 controls, 6 chips. Reference chips are 6.
- **Space** stays on the 8 px grid. Controls are 32 px high (28 small); rows in Explorer and History are 28; tab strips 36.
- **Elevation** has three levels: flat with a hairline, raised with the popover shadow, and overlay with a scrim.
- **Motion** stays 150 ms ease-out for state changes. Streaming text appears without per-word animation. One pulsing dot marks a running turn. `prefers-reduced-motion` removes the pulse and the highlight wash.
- **Icons** stay Lucide at 16 px. Spark means the agent, cog a job.

## 5. Components

The v1 kit stays as documented in its README: actions, form controls, view switches, status and feedback, data, surfaces and layout. The v1 page pattern (`PageHeader` with `Workbench`) becomes the body of a tool tab. Version 2.0 adds:

| Group | Component | What it is |
| --- | --- | --- |
| Shell | `PanelGroup`, `Panel`, `Divider` | Resizable regions with stored sizes; the divider is a 1 px line with an 8 px grab area and takes arrow keys. |
| | `TabStrip` | Canvas tabs: kind icon, name, unseen dot, close. Drag to reorder or to a split. Overflow scrolls and lists in a menu. |
| | `Dock`, `StatusBar`, `CommandField` | As in section 3. The command field searches resources, tools, commands and sessions (`Mod+K`). |
| References | `RefChip` | A resource as an inline object: kind icon, label, optional range, for example `RNA-001:35-52`. States: default, hovered, selected, **stale** (a newer version exists; the chip shows the version it holds) and **missing**. Click opens the resource and reveals the range; hover or focus shows a `PeekCard`. |
| | `PeekCard` | A small preview: a rendering or the first lines, kind, version, path, last change and its actor. |
| | `RefPicker` | Opened by `@` in the composer: a typed search over resources, with the current selection and the open tabs first. |
| Conversation | `Turn` | A message of the person, or one agent turn made of the blocks below. |
| | `Prose` | The agent's words as Markdown, with `RefChip` for every reference it makes. |
| | `ActivityGroup`, `ActivityRow` | The agent's actions. While running, the current action is one live line with elapsed time. When done, a run of actions collapses to a summary such as "Read 3 files, ran 2 commands · 48 s". A row opens to its input and output: a command and its output, a file and its diff, a tool call and its result. Long output is cut with a link to the full log. |
| | `Thinking`, `PlanList` | The reasoning summary, collapsed to one line, when the runtime gives one. The runtime's own plan as a checklist, when it reports one. |
| | `RequestCard` | A request for a decision (section 6.3). |
| | `ArtifactCard` | An artifact the turn made or changed: kind icon, name, "Created" or "Changed", a thumbnail for figures, and Open. |
| | `TurnSummary` | Closes an agent turn: what changed, how long it took, the usage or cost the runtime reports, with Review and, where the workspace can do it, Undo. |
| | `Composer`, `ContextTray` | The message field with the chips that will be sent above it, and below it the runtime and model, the permission preset, Attach, and Send, which becomes Stop while a turn runs. |
| | `SessionHeader` | The session's title with a switcher for the project's sessions, the runtime's name and state, and New session. |
| Canvas | `ViewerFrame` | The frame every viewer shares: a toolbar (title, revision, the last change and its actor, Compare, the inspector toggle) and the selection bar. |
| | `SelectionBar` | Appears on a selection: what is selected in words ("RNA-001 · positions 35 to 52 · 18 nt"), then Add to message, Copy reference, Inspect and Clear. |
| | `AgentMark` | The agent's highlight: a dashed outline with a chip that holds the spark and a short note. Click the chip to refer to it; dismiss it from the chip. |
| | `UnseenDot` | A 6 px dot in the agent tone on a tab or an Explorer row that changed while out of view; its accessible name is "changed by the agent, not yet viewed". |
| | `SandboxFrame` | Generated HTML in a sandbox with no access to the application, under a visible "Sandboxed" label. |
| | `DiffView` | Two revisions of a text, table or figure, side by side or as one marked view. |
| History | `HistoryRow` | Actor mark, action, the artifacts touched with their revisions, time, and Open at this revision, Compare and Restore. |

Every component takes its colours from tokens, has visible focus, works with the keyboard, and has a loading, an empty and an error state where it can have one.

## 6. Interaction

### 6.1. Asking with context

A deliberate selection in a viewer (a range of positions, a brushed area of a map, lassoed points, table rows, lines of text) shows the selection bar and puts a chip for it in the context tray. Typing and sending is then enough. The chip is visible before sending and can be removed; it follows the selection until the message is sent, after which the message keeps the reference and its version. Placing the cursor or changing tabs attaches nothing. `@` adds any other resource, and dragging a row from Explorer does the same.

What is in the tray is what is sent. The agent can also ask the workspace what is open and selected through the workspace tools (ADR 0003); a switch in the tray, on by default, turns that off for the session, and the tray says which state it is in.

### 6.2. Following and steering a turn

- The live line shows the current action. Earlier actions collapse as they finish.
- Stop is where Send was, and `Mod+.` does the same. A stopped turn says "Stopped" and keeps what it had done.
- The composer stays usable during a turn. A message sent then is passed to the running turn or queued for the next one, depending on what the runtime supports, and the composer says which.
- The panel scrolls with new output only while the person is at the bottom. Scrolling up stops it, and a "Latest" button returns.

### 6.3. Requests for a decision

A runtime asks before an action its permission preset does not cover (ADR 0002): a command, a file change outside the project, a network address, a tool.

- The request is pinned above the composer until answered, so it cannot scroll away, and the status bar counts it when the agent panel is closed. After the answer it stays in the turn as a record of what was asked, what was chosen and when.
- It states what will run, where, and what it touches, in monospace and in full. It offers only the answers the runtime accepts, with the narrowest first: Allow once, Allow for this session, Deny, Deny and stop.
- It never times out and never answers itself. Escape does not answer it. No answer is bound to Enter alone, so typing cannot approve by accident.
- Requests are about what the agent may execute. They are never about its scientific choices.

### 6.4. What the agent changes

- The agent's changes to artifacts apply at once, within its permissions. They are not proposals to accept one by one.
- An artifact changed out of view gets the unseen dot on its tab and Explorer row; viewing it clears the dot.
- An artifact changed while in view updates in place. The changed part shows the agent wash for about a second, and the toolbar reads "Changed by the agent · just now" with Compare. Scroll position and selection stay.
- When the agent opens something, it opens as a background tab with the unseen dot. If the canvas is empty it becomes the visible tab. A "Follow the agent" switch, off by default, lets the canvas show what the agent opens.
- The turn summary lists everything the turn made and changed. Review opens the differences; Undo restores the artifacts to their state before the turn, where the workspace keeps that state (ADR 0003).
- History in the dock lists every change by all three actors and filters by actor and artifact. The inspector shows the same for one artifact.

### 6.5. Changes that collide

Each edit names the revision it was based on (ADR 0003). If the person saves over something the agent changed in the meantime, the viewer shows a bar: "This changed while you were editing", with Compare, Keep mine and Take theirs. Nothing is overwritten silently. If the agent's edit is the stale one, its activity row says so, and the agent sees the refusal and can retry.

### 6.6. Starting points

Start, the empty canvas, offers the three ways in: a question to the agent, a workflow as an editable first message, and the manual tools. All three stay available afterwards from the composer (`/` lists workflows and skills), the Tools view and `Mod+K`.

### 6.7. When something is missing

| Situation | What the agent panel shows |
| --- | --- |
| No runtime installed | What Studio looked for, and a link to the runtime's own installation instructions. Studio installs nothing itself (ADR 0001). |
| Runtime not signed in | The runtime's own sign-in command or flow. Studio never asks for the credential. |
| Unsupported runtime version | The version found and the supported range. |
| First message to a runtime in a project | One notice saying that the message and the attached references go to that runtime's provider under the person's own account. |
| Runtime or service stopped during a turn | The turn marked interrupted, and Resume if the runtime still holds the session. |

The manual tools work in every one of these cases.

### 6.8. Keyboard

| Keys | Action |
| --- | --- |
| `Mod+K` | Search and commands |
| `Mod+B`, `Mod+J`, `Mod+I`, `Mod+Alt+B` | Sidebar, dock, inspector, agent panel |
| `Mod+L` | Go to the composer; with a selection, attach it |
| `Mod+Enter` | Send |
| `Mod+.` | Stop the turn |
| `Mod+1` to `Mod+9`, `Mod+W`, `Mod+\` | Select a tab, close it, split the canvas |
| `F6`, `Shift+F6` | Next and previous region |

These are proposals for B02 to test against the text editor's and the terminal's own keys.

## 7. Chart colour

Charts use a fixed order of six colours. The first is the project's own; the others are fixed. The order was chosen by computing colour differences, not by eye, with a palette validator that checks lightness, chroma, separation under simulated colour-vision deficiency, separation under normal vision and contrast with the surface.

| Slot | Hue | Dark | Light |
| --- | --- | --- | --- |
| 1 | Project (crimson for RiboLoop) | `--accent` `#d8606c` | `--ramp-4` `#ca4a5d` |
| 2 | Blue | `#338ced` | `#257de0` |
| 3 | Yellow | `#d28e05` | `#f2a600` |
| 4 | Aqua | `#00a888` | `#00b894` |
| 5 | Violet | `#9887ef` | `#6a4ce2` |
| 6 | Green | `#0aac23` | `#008a17` |

| Check, neighbours in this order | Dark on `#18161b` | Light on `#ffffff` | Needs |
| --- | --- | --- | --- |
| Smallest difference with colour-vision deficiency (ΔE, OKLab × 100) | 11.1 | 11.8 | 8 |
| Smallest difference with normal vision | 21.1 | 23.8 | 15 |
| Contrast with the surface | all at least 3:1 | yellow 2.1:1, aqua 2.5:1 | 3:1, or visible labels |
| Slots 1 to 3, every pair | 10.7 and 15.6 | 20.5 and 25.4 | 8 and 15 |

**Rules**

- Colours are assigned in this order and stay with their series when a filter removes others. A seventh series is not a seventh colour: fold the rest into "Other" or use small multiples.
- Where any two marks can end up next to each other (scatter plots, embedding maps), colour alone separates at most the first three slots. Beyond three, add shape.
- Orange and magenta are left out because they sit too close to the crimson project colour and to the danger colour.
- **Magnitude** uses the project ramp, with low values nearest the surface: from `--ink-3` at zero through `--ramp-6` to `--ramp-1` on dark, as v1's Atlas does, and from `--ink-3` through `--ramp-2` to `--ramp-6` on light, where `--ramp-1` is too pale to see (1.4:1; `--ramp-2` is 2.2:1). The stops become theme-aware tokens, `--heat-0` to `--heat-6`, so no chart hard-codes the order.
- **Signed values** use two arms that meet at `--ink-3`: the project ramp for positive and blue (`#84b9f3`, `#519ced`, `#2370cd`, `#0f4a96`) for negative, with the same number of steps on each side.
- Status and agent colours are never series colours. Text in a chart uses the word colours, never a series colour.
- Every chart has a legend or direct labels, a hover readout and a table view. On light, yellow and aqua marks always carry a direct label.
- A project that brings its own ramp must pass the same checks with its colour in slot 1.
- Figures made for publication render on `--paper` in both themes.

Figures an agent draws with its own code are its own. Studio offers these colours to agents as a ready-made style through its skills and does not force them (plan section 2).

## 8. Accessibility

- The target is WCAG 2.2 level AA in both themes. Section 4.1 gives the measured contrast; a unit test will read the token file and fail when a pair drops under its limit.
- Focus is a 2 px ring in `--ring` with a 2 px gap, visible on every surface. Pointer targets are at least 24 px.
- Every region can be reached with `F6`, every divider moved with the arrow keys, and every drag action has a menu equivalent (Add to message, Open to the side, Move tab).
- Colour is never the only signal: actors have glyphs, status has icons and words, stale and missing references have text, charts have labels and a table.
- Streaming text is not announced word by word. A screen reader hears the end of a turn, each request for a decision (assertively) and each failure.
- The interface works at 200 % zoom through the narrow layouts of section 3, and in the operating system's high-contrast mode.

## 9. Implementation

- The system's home is `apps/desktop/src/design-system/` (plan section 12): tokens, the shadcn/ui primitives and the kit. The v1 `styles/` and `components/` folders move there unchanged in B03, and the kit's README stays its reference.
- Token changes: the light values, `--outline`, `--select-wash`, `--agent`, `--agent-wash` and `--heat-0` to `--heat-6` are added; the top bar goes from 48 to 40 px and the sidebar from 232 to 248; nothing is removed or renamed. The light values and the agent tone are offered to the shared ISD design tokens, which own the ISD names.
- Order of work: B02 builds the shell, one conversation and one viewer as a prototype on these tokens; B03 ships the shell and the light theme; B04 the conversation components; B05 and B06 the viewer frame, the inspector and Explorer; B08 and B09 references and selection; B10 audits accessibility.
- Checks: the existing rule that only ISD colours compile stays. Screenshots of each new component in both themes join the browser tests.

## 10. What B02 must test

1. The agent panel on the right: does a scientist read cause and effect comfortably with the conversation after the data, or should the default be the left?
2. Attaching a deliberate selection automatically (6.1): is it noticed before sending, and is it ever unwanted?
3. Applying the agent's changes at once, with the unseen dot and the turn summary (6.4): is that enough to keep track of them, or do some kinds of artifact need a pending state?
4. Background tabs for what the agent opens, with "Follow the agent" off by default.
5. Requests pinned above the composer: are they noticed quickly, and never answered by accident?
6. The keys in 6.8 inside the code editor and the terminal.
7. The compact layout under 960 px with a long conversation and a wide viewer.
