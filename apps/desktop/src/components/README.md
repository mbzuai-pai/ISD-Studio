# Component kit

The ISD Studio desktop UI is built from these components. Import them from `@/components`:

```tsx
import {
	Button,
	Field,
	NativeSelect,
	PageHeader,
	RunStatus,
	Section,
	Workbench,
} from "@/components";
```

See every component in its states with `npm run dev` and `/?kit`. The shell (sidebar, top bar, command palette) lives
in `src/app`; pages live in `src/pages`.

## Rules the kit encodes

- **Ground steps, not outlines.** Page ground is `ink`, panels are `ink-2` (`bg-card`) with a `line` hairline, wells and
  hovered rows are `ink-3`. Inputs use `line-2` (`border-input`), never `quiet`.
- **One colour line.** The crimson ramp is for data, for selection and active state, and for the single primary action
  of a view (`<Button variant="primary">`, one per view). Links and secondary actions are chalk or quiet.
- **Status is never colour alone.** `success`, `warning` and `danger` always come with an icon or a word
  (StatusPill, Callout, Badge with text).
- **Type.** Body 13px (`text-sm`), captions 12px (`text-xs`), eyebrows 11px (`eyebrow`), page title 20px
  (`title-page`), section title 13px/500 (`title-section`). Numbers in columns, counts and timers are tabular (`tabular-nums`); names and running text keep Inter's natural figures and hyphen; sequences, IDs, hashes and
  commands use `font-mono`.
- **Shape.** Panels 14px (`rounded-xl`), menus 10px (`rounded-lg`), controls 8px (`rounded-md`), chips 6px
  (`rounded-sm`). Controls are 32px high (`h-8`), 28px in tables and toolbars (`size="sm"`). Spacing is on an 8px grid.
- **Motion.** 150ms ease-out on hover, press and open; everything is off under `prefers-reduced-motion`.
- **No hex in components.** Use the Tailwind colours below. Tailwind's default palette is removed, so `bg-red-500`
  does not compile.

| Tailwind colour                         | Token                     | Use                                                 |
| --------------------------------------- | ------------------------- | --------------------------------------------------- |
| `background`, `ink`                     | `--ink`                   | page ground                                         |
| `card`, `popover`, `ink-2`              | `--ink-2`                 | panels, menus, dialogs                              |
| `muted`, `secondary`, `accent`, `ink-3` | `--ink-3`                 | wells, hovered and selected rows, secondary buttons |
| `ink-4`                                 | `--ink-4`                 | hover on ink-3                                      |
| `foreground`, `chalk`                   | `--chalk`                 | text                                                |
| `muted-foreground`, `quiet`             | `--quiet`                 | secondary text, icons                               |
| `border`, `line` / `input`, `line-2`    | `--line` / `--line-2`     | hairlines / input and menu edges                    |
| `primary`, `brand` / `brand-2`          | `--accent` / `--accent-2` | primary action, selection / small pink words        |
| `ramp-1` … `ramp-6`, `bg-ramp`          | `--ramp-*`, `--ramp`      | data, selection bars, progress                      |
| `ring`                                  | `--ring`                  | focus rings                                         |
| `success`, `warning`, `danger`          | status tokens             | with an icon or label only                          |

The design system's other tokens (the light theme, `outline`, `select`, `select-wash`, `agent`, `scrim`, the chart, heat and
signed-value stops, `primary-hover` and `primary-press`) are defined in `src/design-system/tokens.css` and described in
[`src/design-system/README.md`](../design-system/README.md).
Every Tailwind colour above follows the theme (`data-theme` on the root element), so a component needs no light or dark variant.

`accent` is shadcn's hover surface (ink-3), not ISD's `--accent`: ISD's salmon is `primary` or `brand`. Colours
resolve where they are used, so a `data-project="…"` block (see `src/design-system/tokens.css`) can bring its own ramp.

## Page pattern

```tsx
<PageHeader eyebrow="Models" title="Predict" description="…" actions={…} />
<Workbench configTitle="Prediction setup" configDescription="qa.csv · 8 records" config={<>…Fields…</>}
  action={<Button variant="primary" data-shortcut="run" type="submit">Run prediction</Button>}>
  {job && <RunStatus job={job} onUpdate={onUpdate} />}
  {result ? <Section title="Prediction results" flush>…</Section> : <EmptyState … />}
</Workbench>
```

Keyboard shortcuts reach a page through `data-shortcut` on a button inside `<main>`: `run` (⌘/Ctrl+↵), `cancel`
(⌘/Ctrl+.), `export` (⌘/Ctrl+E). A page with its own key listener calls `isPageShortcut(e)` from `@/lib/shortcuts` first, so it ignores keys
while a dialog or popover is open or when focus is in the sidebar or top bar, exactly as the shell does. Every page shows real loading (Skeleton), empty (EmptyState), running (RunStatus) and
failed (RunStatus error or Callout `danger`) states.

## Components

### Actions

**Button** — `variant`: `primary` (the one ramp action of a view), `secondary` (default), `ghost` (toolbars, icon
buttons, row actions), `danger` (stop, delete), `link` (inline text action). `size`: `sm` (28px), `md` (32px), `lg`
(36px), `icon`, `icon-sm`. `loading` shows a spinner, disables the button and sets `aria-busy`. `asChild` renders the
child (e.g. an `<a>`) with button styles. `type` defaults to `"button"`; pass `type="submit"` in forms.

**Kbd** — a key or shortcut: `<Kbd>esc</Kbd>`, `<Kbd mod>K</Kbd>` (⌘ on macOS, Ctrl elsewhere).

### Form controls

**Field** — `label`, `hint`, `error`, `aside` (right of the label), `required`, `id`. Wraps one control and hands it
its id, `aria-describedby` and `aria-invalid` through context, so `<Field label="Device"><NativeSelect/></Field>` is
fully labelled. Use it for every form control.

**Input** — single-line text. `size` `sm`/`md`, `mono` for sequences and IDs. All `<input>` props.

**Textarea** — multi-line text; `mono` for sequences and dot-brackets.

**NativeSelect** — a styled native `<select>` with a drawn chevron. Use it for short enumerations (device, export
format, split strategy, task) so that labels, keyboard and option lists stay native. Pass `<option>` children.
`wrapperClassName` sizes the wrapper.

**Combobox** — Popover + cmdk search. Use it for long or searchable lists: SAE features, heads, records, datasets.
Props: `options: { value, label, detail?, keywords?, group?, disabled? }[]`, `value`, `onValueChange`, `placeholder`,
`searchPlaceholder`, `emptyText`, `size`, `aria-label` (outside a Field), `renderValue`, `triggerClassName` and
`indicator` for a toolbar-style trigger (see the dataset picker in `src/app/TopBar.tsx`).

**Checkbox** — Radix checkbox; checked uses the ramp (selection). `label` renders a clickable label beside it.
`checked` / `onCheckedChange`.

**FileDrop** — drag and drop or browse; shows the chosen file with Replace and Remove. Controlled: `file` (`{ name,
size? } | null`) and `onFile(file | null)`. `accept` (".csv,.tsv"), `hint` ("FASTA, CSV or TSV"). A real
`<input type="file">` stays in the DOM, labelled by the surrounding Field, so `getByLabel("Dataset file")
.setInputFiles()` works. Files with another extension are rejected with an inline message.

### Switching views

**Tabs** (`Tabs`, `TabsList`, `TabsTrigger`, `TabsContent`) — separate views of one object (Table / Tracks /
Attention). Active tab: chalk over a ramp underline.

**SegmentedControl** — mutually exclusive options that filter or switch a view in place (All / Running / Failed).
`items: { value, label, count?, disabled? }[]`, `value`, `onValueChange`, `aria-label`, `size`. Neutral, never a
primary action.

### Status and feedback

**StatusPill** — a job state as glyph + word. `status`: `queued` (hollow dot), `running` (spinner), `succeeded`,
`failed`, `cancelled`. `variant`: `pill` (default) or `plain` for dense rows; `label` overrides the word.
`StatusIcon` is the glyph alone; `runStates` holds labels and tones.

**RunStatus** — the run strip at the top of a results column; replaces the boxed JobView. Shows the glyph,
"Job #n · state", the message (`role="status"`), device, percentage, a progress line along the bottom edge while
running, **Cancel job** → "Stop this job?" **Keep running** / **Stop job** (`data-shortcut="cancel"`), and the job's
error as an alert. Props: `job`, `onUpdate`, `showOperation`.

**Progress** — `value` is a fraction 0–1, or `null` for indeterminate. The fill reveals the ramp. `size` `xs`/`sm`/
`md`; always pass `aria-label`.

**Badge** — metadata chip. `variant`: `neutral` (split, kind), `outline`, `brand` (selection: "In use"),
`success` / `warning` / `danger` (always with a word). `mono` for hashes.

**Callout** — a message inside a page. `tone`: `info`, `success`, `warning` (`role="status"`), `danger`
(`role="alert"`). `title`, `action` (e.g. a Retry button).

**Toast** — `toast.success("Imported qa.csv", { description })`, `toast.error(…)`. The `Toaster` is mounted once in
the shell. For confirmations of finished actions; errors that need action belong in a Callout.

**Tooltip** — `<Tooltip content="Cancel job" shortcut={<Kbd mod>.</Kbd>}>{button}</Tooltip>`. For icon buttons and
truncated values; never the only label. The provider is in the shell.

**Skeleton** — a placeholder block while content loads; size it like the content. Pair it with an `sr-only`
`role="status"` text.

**EmptyState** — `illustration` (e.g. `<InkPicture />`) or `icon`, `title`, `description` (one line), `action`.
`size`: `page` (first run), `panel` (inside a Section), `inline` (table body).

### Data

**DataTable** — records, datasets and runs. `columns: { key, header, cell(row), align?, numeric?, mono?, width?,
className? }[]`, `rows`, `rowKey`. `selectedKey` gives the selected row an ink-3 fill and a 2px ramp bar.
`onRowClick` makes rows clickable and keyboard-activatable. `rowAction(row)` adds a trailing cell whose clicks do not
select the row. `empty`, `footer` ("Showing 20 of 120"), `maxHeight` (sticky header), `density` (`compact` 28px /
`regular` 36px), `surface` (`card` / `ink`, for the sticky header), `aria-label`. Cells do not wrap: truncate long
values yourself with `truncate` and a `title`.

**Metric** / **MetricGroup** — one number with its label (eyebrow), `unit`, `exact` (unrounded value as a title),
`baseline: { label, value, current }` (shows the difference), `hint`. Always inside a `MetricGroup` (a `<dl>`).

**CodeBlock** — monospace text in a well with a Copy button: setup commands, hashes, paths, file previews. `code`,
`label`, `wrap` (default true), `maxHeight`, `copyable`, `copyLabel`.

### Surfaces and layout

**PageHeader** — the top of every page: `title` (h2, 20px), `eyebrow` (the nav group), `description`, `actions`,
`meta`. The breadcrumb in the top bar already names project, dataset and page.

**Section** — a panel: `title` (h3), `description`, `eyebrow`, `actions`, `flush` (no body padding, for a DataTable
running to the edges), `level`.

**CollapsibleSection** — a Section that folds behind a chevron; replaces `<details>`. `defaultOpen` (default true) or
`open` / `onOpenChange`; `bare` drops the panel chrome for a group inside another Section.

**Dialog** (`Dialog`, `DialogTrigger`, `DialogContent`, `DialogHeader`, `DialogTitle`, `DialogDescription`,
`DialogFooter`, `DialogClose`) — modal tasks such as "New project". One primary action in the footer.

**Popover** (`Popover`, `PopoverTrigger`, `PopoverContent`, `PopoverClose`) — pickers and small confirmations (the
Jobs table's "Stop job #n?").

**Workbench** — the run layout for Predict, Train and Atlas: a sticky 360px configuration column (`config`,
`configTitle`, `configDescription`) with the primary `action` and an `actionNote` pinned at its foot, and a results
column (`children`). The columns stack when the content is narrower than 960px.

### Brand

**RingsMark** — the ISD rings as inline SVG (`size` is the height). **Lockup** — rings + "ISD Studio".
**InkPicture** — the "Draft" ink picture for first-run screens. Sources and licences: `src/assets/brand/README.md`.

## shadcn/ui

The primitives in `ui/` are shadcn/ui components (Radix + `class-variance-authority`), vendored and restyled for ISD.
`cn()` in `src/lib/utils.ts` merges classes and knows the ISD type scale. To add another shadcn component, copy it
into `ui/`, replace its colours with the names above (it will not compile with default palette names) and export it
from `index.ts` if pages should use it.
