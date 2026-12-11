# Design system

The tokens, themes and shared focus and keyboard conventions of ISD Studio 2.0. The specification is
[docs/design/design-system.md](../../../../docs/design/design-system.md) (sections 5, 7 and 8) and
[docs/design/workspace-interaction.md](../../../../docs/design/workspace-interaction.md) (section 11); where this folder and those
documents disagree, the documents are right. The component kit is still in `src/components` (its
[README](../components/README.md) stays the reference); the folders move here with the shell (B03).

| File               | What it holds                                                                                                                                                                     |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tokens.css`       | Every token of the document under its documented name, in the dark and the light theme: colour, the chart, heat and signed-value stops, type, shape, space, elevation and motion. |
| `focus.css`        | The focus ring of section 8, and `.focus-room` for a part that scrolls or clips.                                                                                                  |
| `theme.ts`         | `installTheme()`, `setThemePreference()`, `useTheme()`.                                                                                                                           |
| `focus.ts`         | `focusWithRing`, `focusSettled`, `focusAfterRemoval`, `nextFocusIndex`, `ignoreActivationKeys`.                                                                                   |
| `shortcuts.ts`     | `parseShortcut`, `matchesShortcut`, `formatShortcut`, `spokenShortcut`.                                                                                                           |
| `colour.ts`        | WCAG 2 contrast, OKLab distance and colour-vision simulation, for the tests and the token gallery.                                                                                |
| `TokenGallery.tsx` | The tokens in both themes side by side: `npm run dev`, then open `/?tokens` (development only).                                                                                   |

## Tokens

- Use a token through a Tailwind colour (`bg-ink-2`, `text-quiet`, `border-outline`, `bg-select-wash`, `text-agent`) or, in CSS and
  SVG, through `var(--name)`. Never write a hex value in a component.
- The theme is the `data-theme` attribute on the root element, `dark` or `light`. Without it the dark theme applies. A subtree may carry
  its own `data-theme`: a figure for publication draws in `data-theme="light"` in either theme.
- A colour that names a step of the project's ramp (`--select`, `--ring`, `--accent-hover`, the `--heat-*`, `--div-pos-*` and `--chart-1`
  stops) is declared again for every `[data-project]`, so that it resolves against that project's ramp. Three values are literals and
  belong to the project's own blocks: `--accent-2` and `--select-wash` in the project's block, and, in light, `--accent-press` and
  `--heat-2`. The generic light block carries RiboLoop's values for the last two (`#d25766`, and `#ed7d86`, the midpoint of ramp-2 and
  ramp-3 in OKLab); a project with another ramp declares its own in a `[data-theme="light"] [data-project="…"]` block, as the `riboloop`
  blocks do for `--accent-2`, `--select-wash` and `--heat-2`. They are literals, and not `color-mix()`, so that no webview needs to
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

## Tests

`tests/tokens.spec.ts` loads `tokens.css` into a browser and checks, in both themes, that every documented token resolves to its
documented value (also on a project element and inside a subtree of the other theme), that a project's own ramp reaches its derived
tokens, that every text and control pairing meets WCAG 2.2 AA, the chart-colour checks of section 7, and that each Tailwind colour of
`styles/index.css` points at the token it is named for. A pair that falls under its limit
is listed with its ratio. The full table of ratios is attached to each run. `tests/focus-keyboard.spec.ts` and `tests/theme.spec.ts` check the
focus styles, the helpers and the theme.

## Not yet done (design system section 9)

This work is version 1 code that assumes a dark ground, or parts of the specification that need the shell. Each item belongs to piece 3
(B03, with the light theme), where the document puts it, and must be done before the default theme preference becomes `system`.

- Charts and bars that draw with `--ramp-1` or `--ramp-2` move to `--select`, the chart slots or the heat tokens: the loss, interval,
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
