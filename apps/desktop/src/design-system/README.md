# Design system

The tokens, themes and shared focus and keyboard conventions of ISD Studio 2.0. The specification is
[docs/design/design-system.md](../../../../docs/design/design-system.md) (sections 5, 7 and 8) and
[docs/design/workspace-interaction.md](../../../../docs/design/workspace-interaction.md) (section 11); where this folder and those
documents disagree, the documents are right. The component kit is still in `src/components` (its
[README](../components/README.md) stays the reference); the folders move here with the shell (B03).

| File                   | What it holds                                                                                                                                                                     |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tokens.css`           | Every token of the document under its documented name, in the dark and the light theme: colour, the chart, heat and signed-value stops, type, shape, space, elevation and motion. |
| `focus.css`            | The focus ring of section 8, and `.focus-room` for a part that scrolls or clips.                                                                                                  |
| `theme.ts`             | `installTheme()`, `setThemePreference()`, `useTheme()`.                                                                                                                           |
| `focus.ts`             | `focusWithRing`, `focusSettled`, `focusAfterRemoval`, `nextFocusIndex`, `ignoreActivationKeys`.                                                                                   |
| `shortcuts.ts`         | `parseShortcut`, `matchesShortcut`, `formatShortcut`, `spokenShortcut`.                                                                                                           |
| `colour.ts`            | WCAG 2 contrast, OKLab distance and colour-vision simulation, for the tests and the token gallery.                                                                                |
| `TokenGallery.tsx`     | The tokens in both themes side by side: `npm run dev`, then open `/?tokens` (development only).                                                                                   |
| `components/`          | The first shared components of version 2.0 (below). Nothing in a shipped screen uses them yet.                                                                                    |
| `ComponentGallery.tsx` | Every component in every state, in a dark and a light panel side by side: `npm run dev`, then open `/?components` (development only).                                             |

## Tokens

- Use a token through a Tailwind colour (`bg-ink-2`, `text-quiet`, `border-outline`, `bg-select-wash`, `text-agent`) or, in CSS and
  SVG, through `var(--name)`. Never write a hex value in a component.
- The theme is the `data-theme` attribute on the root element, `dark` or `light`. Without it the dark theme applies. A subtree may carry
  its own `data-theme`: a figure for publication draws in `data-theme="light"` in either theme.
- `--select` (the person's selection on the interface), `--select-wash` and `--ring` (the focus ring) are neutral: `--chalk` and a grey
  lift, in both themes, whatever the project. A colour that names a step of the project's ramp (`--accent-hover`, the `--heat-*`,
  `--div-pos-*` and `--chart-1` stops) is declared again for every `[data-project]`, so that it resolves against that project's ramp.
  Three values are literals and belong to the project's own blocks: `--accent-2` in the project's block, and, in light, `--accent-press`
  and `--heat-2`. The generic light block carries RiboLoop's values for the last two (`#d25766`, and `#ed7d86`, the midpoint of ramp-2 and
  ramp-3 in OKLab); a project with another ramp declares its own in a `[data-theme="light"] [data-project="…"]` block, as the `riboloop`
  blocks do for `--accent-2` and `--heat-2`. They are literals, and not `color-mix()`, so that no webview needs to
  support it and the canvas code and the tests can read the token values as text.
- A `data-theme="dark"` block that holds a `[data-project]` block inside a light page is not supported: both light descendant selectors match
  it and the later, light, one wins. A light block inside a dark page works, with or without a project block.
- Names the document does not give, chosen here and easy to change in one place: `--chart-1` to `--chart-6` (chart slots),
  `--font-size-*`, `--leading-*`, `--measure-prose`, `--radius-menu`, `--space-unit`, `--control-min-height`, `--control-min-height-sm`,
  `--row-min-height`, `--tab-min-height`, `--target-min`, `--motion-duration`, `--motion-ease`, `--focus-width` and `--focus-offset`. The
  four `-min-height` sizes are minimums, as `--target-min` is: use them as `min-height`, so that a row grows with a person's text-spacing
  settings (design system section 5.4, WCAG 1.4.12).
- The shell sizes `--topbar-height`, `--sidebar-rail` and `--sidebar-width` still hold version 1's values; the document's 40, 48 and 248 arrive with the shell.

## Theme

`installTheme()` runs once at start-up (`main.tsx`). It applies the stored preference (`dark`, `light` or `system`, in `localStorage`
under `isd-theme`), follows the operating system while the preference is `system`, and follows a change made in another window.
`public/theme-init.js` does the same before the first paint; the application's content security policy allows scripts from its own
origin only, so it cannot be inline. The default preference is `dark` until version 1's pages are readable in the light theme (B03
changes `DEFAULT_THEME_PREFERENCE` and the script's default to `system`).

A component that draws on a canvas, or reads tokens in script, calls `useTheme()` and reads them again when it changes (see
`usePalette` in `src/pages/atlas/heat.ts`). No other component asks which theme is active.

## Focus and keyboard

- Every focusable element shows the ring of `focus.css` unless a component draws an outline of the same width, offset and colour itself. A
  ring drawn as a shadow does not survive forced colours.
- When Studio moves focus, use the helpers: `focusAfterRemoval` after a chip, tab or card goes away (the next item, else the earlier ones
  in reverse order, else the owner you pass; an item that cannot take focus is skipped, and it returns the element that has focus),
  `focusSettled` after Enter or Space on something (it lands only on a heading, a paragraph, a list item or a status or note, and never
  on or inside a control), `focusWithRing` for a viewer that focus is sent to, and `ignoreActivationKeys` on that viewer for the
  following second.
- Shortcuts are written as in the document's table (`Mod+Shift+A`, `Ctrl+Tab`, `F6`, `Alt++`). `matchesShortcut` matches the modifiers
  exactly, except Shift with a character key (`+`, `=`, `0`), which the character already tells; it never matches while text is being
  composed (`isComposing`, or WebKit's `keyCode` 229). With Option held on macOS it matches by US key position, because Option changes the
  character: on another layout the key labelled `+` may not be the one that matches. That is an open question for the shell, not solved
  here. `spokenShortcut` spells a shortcut for an announcement ("Shift Command R", "Option Left Arrow").

## Components

**The two menu packages are pinned exactly**, `@radix-ui/react-dropdown-menu` to 2.2.1 and `@radix-ui/react-context-menu` to 2.4.1, with no caret. Their `react-menu` (2.2.1) uses the same versions of the layer and focus internals (`react-dismissable-layer`, `react-focus-scope`, `react-focus-guards`, and the rest of the family) that the dialog, the popover and the tooltip already use. A newer menu brings a second copy of them under itself, and those three keep their stack of open layers in module state: with two copies a menu and a dialog are two stacks, a menu item that opens the confirmation leaves focus outside it, `pointer-events: none` stays on the page after the dialog closes, and one Escape closes a menu and the popover around it. `npm update` or a caret would bring the second copy back; `tests/dependencies.spec.ts` fails when the lock file holds more than one, and a keyboard test runs the menu-to-dialog case. Move the whole Radix family together, in one change, when it is moved.

Import from `@/design-system/components`. Each is built from tokens only, shows its focus ring from `focus.css`, can be operated with
the keyboard alone, and has the states of design system section 6: ready, loading (a skeleton after 200 ms, in a box that is there from the first frame, so that nothing after it moves; under forced colours the word "Loading…" in the system's grey text), empty (one sentence and
the action that fills it) and error (what failed, with the warning glyph before it, and Retry). `ErrorLine` and `LoadingWord` draw those two for a part that has its own.

| Component                       | What it is                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RefChip`, `RefChipTray`        | A reference to a resource in a message (ADR 0003): its five states keep their names in the code and are written in plain words on the screen ("older · v2, now v4", "v2 no longer kept", "file not found"); one the agent cannot read is a warning with its glyph; an older reference has a dashed border in `--outline`. Every chip does something when activated: one that can be read (`onActivate`) opens what it points at, at the version it holds; one that cannot shows its peek at once and holds it until Escape, a press elsewhere or focus leaving. Following the selection has the leading bar, the follow glyph and "Selection ·"; pinned, it is kept: an ordinary chip, the pin glyph filled, the pin one name ("Keep this range") with `aria-pressed`. An agent's mark, in one form. Names are composed (`refName`): "Figure-2, older, version 2, now version 4", "RNA-001:35–52, follows your selection", "RNA-001:35–52, kept", "Agent 1, RNA-001:35–52". One focus stop, a remove button of 24 px (4 px from the pin), focus after removal to the next chip, else the previous, else the tray's add button (the empty state's action) if it has one, else its heading.                                                                                                                                                            |
| `PeekCard`                      | The card that opens on hover, and on keyboard focus once any scroll the focus caused has rested. It is a real surface: it takes the pointer, stays while the pointer is on it or on its way, its text can be selected, and a press on it reaches nothing under it (or, in the component tree, what the anchor sits in). With `openOnActivate` (for a chip that has nothing to open) activating the anchor shows it at once and holds it until Escape, a press elsewhere or focus leaving; activating again closes it. It never takes focus when it opens, closes when focus moves under it, when a scroll takes the anchor away from it, when the person presses elsewhere or presses Escape, and after Escape stays closed until focus or the pointer moves; after a menu closes under a resting pointer it stays closed until the pointer leaves and returns. One peek is open at a time. It is placed again when its content changes size. The anchor's description is one short sentence (`peekDescription`: kind, version, state, who last changed it and when), always present; the preview is hidden from assistive technology and the card holds no heading. `PeekCardBody` is the card without the behaviour.                                                                                                                               |
| `TabStrip`                      | The canvas's tabs: kind icon, unseen mark, close button (a filled dot, titled "Unsaved changes", while there are unsaved edits; the tab's own name says "RNA-001, unsaved changes" and lists each fact once, and the button is only for the pointer: `aria-hidden`, out of the tab order). `onClose` is a request, from the button, Delete (once, however long it is held) or the tab's menu: the strip never removes a tab, the host does, and asks first when a tab has unsaved edits (a `ConfirmDialog` with `Save and close`; `tabFocusAfterClose(strip, index)` is where its focus goes after it). Whoever closes the focused tab, focus goes to the next tab, else the previous one, else the empty state's action, else its message (`tabStripOwner`). Arrow keys with one tab stop, the focused tab wholly in view with room for its ring, a menu of all tabs when they do not fit (radio items: focus is on the open tab when it opens and on the chosen tab after a choice; the button's name carries the first hidden unseen tab's words, "List all tabs, one opened by Agent 1, not yet viewed"), a tab menu (Close, Close other tabs, Split, Move) so that nothing depends on dragging, and no `tablist` when there is no tab (a loading strip is a busy group). The tab's `aria-keyshortcuts` is Delete; `Mod+W` belongs to the shell. |
| `DropdownMenu`, `ContextMenu`   | Menus of items, check items, radio items (a run of `radio` entries is one group; the one with `checked` is on, and has focus when the menu opens), headings and separators, with a shortcut hint and an item that says why it is unavailable in its place (it stays focusable, does nothing, and shows the not-allowed cursor). A menu is at most as tall as the room it has (Radix's available height, with an 8 px margin) and scrolls inside that, so it never leaves the screen. Loading is `aria-busy` with one unavailable item, "Loading…"; empty and error menus are described by their message.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `ConfirmDialog`, `ConfirmPanel` | A modal that asks first: what each choice does (both outcomes, `consequence` and `safeConsequence`, are required), to what (a row, not a field), whether it can be undone (`undoable`, in chalk; the acting button is ordinary when it can be and the danger outline when it cannot, never the filled accent). The safe choice has focus, Escape is the safe choice, focus goes back to what opened it. While it works the acting button takes the host's `workingLabel` ("Stopping…"), the dialog is `aria-busy` and a polite status says it once, the safe button reads "Close" and closing does not cancel, and a press outside does nothing; a failure gives "Close" (which has focus) and "Try again". It is an `alertdialog`. `extra` is the one optional third action (a tab with unsaved edits: "Save and close"). `returnFocusTo(how)` says where focus goes: after "cancelled" back to the opener (or the element the host gives), after "confirmed" to a line that records the result and does nothing on Enter (the host gives a heading or a status line; without one focus goes back to the opener). `ConfirmPanel` is the panel alone, for the gallery and for tests.                                                                                                                                                                 |
| `UnseenMark`, `HighlightBadge`  | Who changed something and has not been looked at yet (the unseen mark before a name: the filled sparkle for a session, the outlined one for a change its runtime reported, a 6 px dot for anyone else; the shape stays under forced colours) and what an agent pointed out (a badge with the sparkle and "Agent 1"). The change marker, a bar for a track or a panel in a data view, is not in this pull request: every reader took it for a cursor, a handle or a scrollbar, and it returns with the first data view that has tracks and panels. Each has an accessible name that says who and what ("changed by Agent 1, not yet viewed").                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `ListRow`, `ListRows`           | A row with the kind icon, name, the unseen mark, "in view", a meta word and a `trailing` word or count (text only: an option has no controls inside it); selected (the wash and a full-height bar on the leading edge), in view (the words "in view" after the name: no bar, no weight), both; a change shows once, as the mark before the name, never as a bar or a glyph at the end; the row's name is composed, the visible words first and each fact once ("Figure-2, version 4, changed by Agent 1, not yet viewed"), and the marks in it are pictures of those words; the selected bar survives forced colours. One tab stop (the selected row, else the row in view, else the first) with the arrow keys; Delete, and Command+Backspace on a Mac, ask the host to remove the row once however long the key is held (the host asks the person, with `ConfirmDialog`); when the focused row goes, whoever removes it, focus goes to the next row, else the previous, else the list's owner. DOM ids carry a prefix of the list's own and `data-row-id` holds the id as given, so the same resource in two lists has two ids.                                                                                                                                                                                                                    |
| `actors`, `kinds`               | `ShownActor` (You, an agent session by its number, Local tool, Studio, outside Studio) with its glyph, words and tone: a display model, not the protocol's `Actor` (the shell maps one to the other, because it needs the session list, which the protocol does not hold; the mapping is written on the type); `actors.tsx` writes an agent as "Agent 1", never "s1" (to a biologist that is a sample or a supplementary figure); the eighteen resource kinds of ADR 0003 (the project and the seventeen of the protocol's `KINDS`, including `point` and `sae`) with a word and a glyph; a test holds the list equal to the protocol's.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

Where a component draws a hint of who did something it does so from `ShownActor`: the tone comes from the actor and the words always come
with it, so that nothing is told by colour alone.

A menu, a peek or a dialog is portalled to the nearest `PortalContainerContext` (the gallery gives each panel its own, so that
overlays take that panel's theme); without one it goes to the document body.

## Tests

`tests/components.spec.ts` reads the gallery in both themes: no colour literal, ramp stop or palette colour in a component, no shipped
screen uses a component and the production bundle holds none of them, contrast of every word (4.5:1) and meaningful mark (3:1) of every
section and every open menu, peek and dialog, the focus ring, accessible names, and target and minimum sizes.
`tests/components-keyboard.spec.ts` operates each component with the keyboard alone, with real key events, and checks where focus lands
after a tab closes, a chip is removed, a menu or dialog closes. These tests run against the development server (Playwright starts it
on port 5175), because the gallery is not in the production build.

`tests/tokens.spec.ts` loads `tokens.css` into a browser and checks, in both themes, that every documented token resolves to its
documented value (also on a project element and inside a subtree of the other theme), that a project's own ramp reaches its derived
tokens, that every text and control pairing meets WCAG 2.2 AA, the chart-colour checks of section 7, and that each Tailwind colour of
`styles/index.css` points at the token it is named for. A pair that falls under its limit
is listed with its ratio. The full table of ratios is attached to each run. `tests/focus-keyboard.spec.ts` and `tests/theme.spec.ts` check the
focus styles, the helpers and the theme.

## Not yet done (design system section 9)

This work is version 1 code that assumes a dark ground, or parts of the specification that need the shell. Each item belongs to piece 3
(B03, with the light theme), where the document puts it, and must be done before the default theme preference becomes `system`.

- Charts and bars that draw with `--ramp-1` or `--ramp-2` move to the chart slots or the heat tokens (`--select` is neutral now): the loss, interval,
  observed-against-predicted and split charts, the Atlas track fill, the class bar on Projects, the file drop, the progress fill and the
  sidebar's gradients. Each needs a decision about which chart slot or token it takes.
- Focus rings drawn as translucent shadows (`focus-visible:ring-2 focus-visible:ring-ring/60`, 19 places in version 1) become the outline
  of `focus.css`, which survives forced colours. Input and checkbox outlines take `--outline` (`--input` still holds version 1's
  `--line-2`), and placeholders take the full `--quiet` (they are `text-quiet/70` now).
- **`outline-none` and `outline-hidden` utilities on version 1 components** (buttons, inputs, tabs, dialogs, the command field and others)
  override the moved-focus rule `[data-focus-moved]:focus` of `focus.css`, which is in the base layer. "Focus that Studio moved always
  shows its ring" holds only after B03 removes those utilities.
- The popover's shadow and the scrims take `--shadow-pop` and `--scrim`. The data table's selected row and the Predict probability bar take the
  selection treatment and the heat tokens. The danger and brand badges lighten their tints until their words reach 4.5:1 over `--ink-4`
  in light (4.02 and 4.15 now), and both pairs join the token test.
- The window's background colour and theme are set from the Rust side before the first paint, so that a light theme does not open on a dark
  frame. Interface zoom (`Mod+=`, `Mod+-`, `Mod+0`) is new, at the window level, stored with the application's settings. The bundled Inter
  is extended with the Greek and mathematical ranges (needs the font sources). A theme control goes into Settings.
- The shell sizes `--topbar-height`, `--sidebar-rail` and `--sidebar-width` change to 40, 48 and 248, and the `styles/` and `components/`
  folders move into `src/design-system/`.
- **Check the head script once in the installed application** when the default becomes `system`. Tauri adds `'self'` to `script-src` for
  its nonces, so `/theme-init.js` should stay allowed, but a blocked script fails silently while the static `data-theme="dark"` matches
  the default; it would show only as a flash on a light preference.
