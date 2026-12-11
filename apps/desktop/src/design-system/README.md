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
  stops) is declared again for every `[data-project]`, so that it resolves against that project's ramp. A project that brings its own ramp
  also gives its `--accent-2`, `--select-wash` and light `--heat-2`, as the `riboloop` blocks do.
- Names the document does not give, chosen here and easy to change in one place: `--chart-1` to `--chart-6` (chart slots),
  `--font-size-*`, `--leading-*`, `--measure-prose`, `--radius-menu`, `--space-unit`, `--control-height`, `--control-height-sm`,
  `--row-height`, `--tab-height`, `--target-min`, `--motion-duration`, `--motion-ease`, `--focus-width` and `--focus-offset`.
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
- When Studio moves focus, use the helpers: `focusAfterRemoval` after a chip, tab or card goes away, `focusSettled` after Enter or Space
  on something (a heading, never a control), `focusWithRing` for a viewer that focus is sent to, and `ignoreActivationKeys` on that
  viewer for the following second.
- Shortcuts are written as in the document's table (`Mod+Shift+A`, `Ctrl+Tab`, `F6`). `matchesShortcut` matches the modifiers exactly and
  never while text is being composed; `spokenShortcut` spells a shortcut for an announcement ("Shift Command R").

## Tests

`tests/tokens.spec.ts` loads `tokens.css` into a browser and checks, in both themes, that every documented token resolves to its
documented value (also on a project element and inside a subtree of the other theme), that a project's own ramp reaches its derived
tokens, that every text and control pairing meets WCAG 2.2 AA, and the chart-colour checks of section 7. A pair that falls under its limit
is listed with its ratio. The full table of ratios is attached to each run. `tests/focus-keyboard.spec.ts` and `tests/theme.spec.ts` check the
focus styles, the helpers and the theme.
