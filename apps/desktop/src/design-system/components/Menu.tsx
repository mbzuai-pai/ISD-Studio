// Menus: a dropdown from a button and a context menu from a row or a tab (docs/design/design-system.md, sections 5.4, 6 and
// 8). Both draw the same entries on Radix's menu primitives, which bring the arrow keys, Home, End, type-ahead, the roving
// focus and the focus return. This file adds what the design system asks of them: the shortcut hint written for the
// person's platform (at least 12 px), a check item and a radio item that show a check glyph while they are on and nothing in
// their place while they are off (no bar), an item that is unavailable and says why under its label, the loading, empty and
// error states (a menu in one of them is busy, or described by its message, so that it is read when it is entered), and a
// menu that never leaves the screen: it is at most as tall as the room it has, 8 px clear of the window's edge, and scrolls
// inside that, with the focused item in view.
import * as ContextPrimitive from "@radix-ui/react-context-menu";
import * as DropdownPrimitive from "@radix-ui/react-dropdown-menu";
import { Slot } from "@radix-ui/react-slot";
import { Check, type LucideIcon } from "lucide-react";
import type * as React from "react";
import { useEffect, useId, useRef } from "react";
import { cn } from "@/lib/utils";
import { detectPlatform, formatShortcut, parseShortcut } from "../shortcuts";
import { ErrorLine } from "./marks";
import { usePortalContainer } from "./portal";
import { useDelayedFlag } from "./useDelayedFlag";

type EntryBase = {
	/** A stable id: the entry's React key. */
	id: string;
	label: string;
	icon?: LucideIcon;
	/** Between the icon and the label: the unseen mark of a tab in the list of all tabs. A picture; the entry's name says it. */
	leading?: React.ReactNode;
	/**
	 * The entry's accessible name when it is not its label: the label first, then the facts its marks stand for ("RNA-001, unsaved
	 * changes"). Without it the name is the text of the entry.
	 */
	name?: string;
	/** One quieter line under the label that says what choosing it means: "Asks before it changes a file." */
	description?: string;
	/** In the document's notation (`Mod+W`); shown as `⌘W` or `Ctrl+W`, and announced as the item's key shortcut. */
	shortcut?: string;
	/** Why the entry cannot be used now. The entry stays in the menu and can be reached, and the reason stands under its label in quieter words. */
	unavailable?: string;
	/** After the label: a dot, a count. */
	trailing?: React.ReactNode;
	/** A few quiet words beside the label, over the description: "New sessions start here". */
	mark?: string;
};

export type MenuEntry =
	| (EntryBase & {
			type?: "item";
			/** Wording for destructive actions: the danger colour with its words, never the colour alone. */
			danger?: boolean;
			onSelect?: () => void;
	  })
	| (EntryBase & {
			type: "check";
			checked: boolean;
			onCheckedChange?: (checked: boolean) => void;
			/** The menu stays open, where a person may want to change several of them. */
			staysOpen?: boolean;
	  })
	/** One choice among several: a run of radio entries is one group, and exactly the one with `checked` is on. */
	| (EntryBase & {
			type: "radio";
			checked: boolean;
			onSelect?: () => void;
	  })
	| { type: "separator"; id: string }
	/** A heading that names what follows ("Run 7 · opened by Agent 1"). Not an item: it takes no focus. */
	| { type: "heading"; id: string; label: string }
	/** A line that only tells ("Commands cannot use the network"). It cannot be chosen, so it is no item; it is part of the menu's description. */
	| { type: "note"; id: string; label: string };

export type MenuStatus = "ready" | "loading" | "empty" | "error";

export type MenuStateProps = {
	status?: MenuStatus;
	/** The one sentence of the empty state. */
	emptyText?: string;
	/** What fills the empty state: an entry that is the action. */
	emptyAction?: MenuEntry;
	/** What failed, in the service's words. */
	error?: string;
	onRetry?: () => void;
};

type Primitive = typeof DropdownPrimitive | typeof ContextPrimitive;

/**
 * A shortcut as `aria-keyshortcuts` spells it, with the keys as they are pressed on this platform: "Meta+J" on a Mac, where
 * `Mod` is Command, and "Control+J" elsewhere.
 */
export const platformKeys = (shortcut: string) => {
	const s = parseShortcut(shortcut);
	const mac = detectPlatform() === "mac";
	const key =
		s.key === " " ? "Space" : s.key.length === 1 ? s.key.toUpperCase() : s.key;
	return [
		s.ctrl || (s.mod && !mac) ? "Control" : null,
		s.mod && mac ? "Meta" : null,
		s.alt ? "Alt" : null,
		s.shift ? "Shift" : null,
		key,
	]
		.filter(Boolean)
		.join("+");
};

const itemClass = cn(
	"relative flex min-h-(--row-min-height) cursor-default select-none items-center gap-2.5 rounded-md px-2.5 py-1 text-base text-chalk",
	// The wash and not the well, which is 1.05:1 on a floating card in dark.
	"data-[highlighted]:bg-select-wash forced-colors:data-[highlighted]:outline",
	// An unavailable item is quieter, and under forced colours it takes the system's disabled colour: quieter words are not drawn
	// there, and the item would read as an available one.
	"aria-disabled:cursor-not-allowed aria-disabled:text-quiet forced-colors:aria-disabled:text-[color:GrayText]",
);

const noteId = (note: { id: string }) => `menu-note-${note.id}`;

function Entry({ entry, P }: { entry: MenuEntry; P: Primitive }) {
	if (entry.type === "separator")
		return <P.Separator className="mx-2.5 my-1.5 h-px bg-line-2" />;
	if (entry.type === "note")
		return (
			<p
				id={noteId(entry)}
				data-slot="menu-note"
				className="text-xs/4 text-quiet"
			>
				{entry.label}
			</p>
		);
	if (entry.type === "heading")
		return (
			<P.Label className="px-2.5 pb-0.5 pt-1.5 text-sm font-normal text-quiet">
				{entry.label}
			</P.Label>
		);
	const Icon = entry.icon;
	const unavailable = Boolean(entry.unavailable);
	const marked = entry.type === "check" || entry.type === "radio";
	const common = {
		// An unavailable entry stays focusable, so that the reason in its place can be read; choosing it does nothing.
		"aria-disabled": unavailable || undefined,
		"aria-label": entry.name,
		"aria-keyshortcuts": entry.shortcut
			? platformKeys(entry.shortcut)
			: undefined,
		className: cn(
			itemClass,
			!marked &&
				"danger" in entry &&
				entry.danger &&
				!unavailable &&
				"text-danger",
		),
	};
	const body = (
		<>
			{marked && (
				// The check glyph while it is on, and an empty place of the same width while it is off, so that labels line up.
				<span className="inline-flex size-4 shrink-0 items-center justify-center">
					<P.ItemIndicator>
						<Check aria-hidden className="size-4" />
					</P.ItemIndicator>
				</span>
			)}
			{Icon && <Icon aria-hidden className="size-4 shrink-0 text-quiet" />}
			{entry.leading}
			<span className="min-w-0 flex-1">
				<span className="flex items-baseline gap-2">
					<span className="min-w-0 truncate">{entry.label}</span>
					{entry.mark && (
						<span className="ml-auto shrink-0 text-xs font-normal text-quiet">
							{entry.mark}
						</span>
					)}
				</span>
				{entry.description && !unavailable && (
					<span
						data-slot="menu-description"
						className="block text-xs font-normal text-quiet"
					>
						{entry.description}
					</span>
				)}
				{unavailable && (
					<span
						data-slot="menu-reason"
						className="block text-xs font-normal text-quiet"
					>
						{entry.unavailable}
					</span>
				)}
			</span>
			{entry.trailing}
			{entry.shortcut && (
				<kbd
					aria-hidden
					className="ml-3 shrink-0 font-sans text-xs font-normal text-quiet"
				>
					{formatShortcut(entry.shortcut)}
				</kbd>
			)}
		</>
	);
	if (entry.type === "check")
		return (
			<P.CheckboxItem
				{...common}
				checked={entry.checked}
				onCheckedChange={unavailable ? undefined : entry.onCheckedChange}
				onSelect={
					unavailable || entry.staysOpen
						? (event) => event.preventDefault()
						: undefined
				}
			>
				{body}
			</P.CheckboxItem>
		);
	if (entry.type === "radio")
		return (
			<P.RadioItem
				{...common}
				value={entry.id}
				onSelect={unavailable ? (event) => event.preventDefault() : undefined}
			>
				{body}
			</P.RadioItem>
		);
	return (
		<P.Item
			{...common}
			onSelect={(event) => {
				if (unavailable) event.preventDefault();
				else entry.onSelect?.();
			}}
		>
			{body}
		</P.Item>
	);
}

/**
 * One run of radio entries, in a group of its own (a radio item must be in one). On opening, focus goes to the one that is on (the
 * open tab in the list of all tabs) and the menu is scrolled to show it, where it is long; Radix focuses the first item, so this
 * waits a frame, and then for the menu to have its place and its height.
 */
function RadioRun({
	run,
	P,
}: {
	run: Extract<MenuEntry, { type: "radio" }>[];
	P: Primitive;
}) {
	const group = useRef<HTMLDivElement>(null);
	useEffect(() => {
		const item = group.current?.querySelector<HTMLElement>(
			'[role="menuitemradio"][aria-checked="true"]',
		);
		const content = group.current?.closest<HTMLElement>('[role="menu"]');
		if (!item || !content) return;
		const centre = () => {
			const room = content.getBoundingClientRect();
			const at = item.getBoundingClientRect();
			content.scrollTop += at.top - room.top - (room.height - at.height) / 2;
		};
		let second = 0;
		const first = requestAnimationFrame(() => {
			item.focus({ preventScroll: true });
			second = requestAnimationFrame(centre);
		});
		return () => {
			cancelAnimationFrame(first);
			cancelAnimationFrame(second);
		};
	}, []);
	return (
		<P.RadioGroup
			ref={group}
			value={run.find((r) => r.checked)?.id ?? ""}
			onValueChange={(id) => {
				const chosen = run.find((r) => r.id === id);
				if (chosen && !chosen.unavailable) chosen.onSelect?.();
			}}
		>
			{run.map((r) => (
				<Entry key={r.id} entry={r} P={P} />
			))}
		</P.RadioGroup>
	);
}

/** The entries, with each run of radio entries in a group of its own, and lines that only tell in one block. */
function Entries({ entries, P }: { entries: MenuEntry[]; P: Primitive }) {
	const out: React.ReactNode[] = [];
	for (let at = 0; at < entries.length; ) {
		const entry = entries[at];
		if (entry.type === "note") {
			const end = entries.findIndex((one, i) => i > at && one.type !== "note");
			const run = entries.slice(at, end === -1 ? undefined : end);
			out.push(
				// Not in the rhythm of the entries: nothing here can be pressed.
				<div key={`notes-${entry.id}`} className="grid gap-1 px-2.5 py-2">
					{run.map((note) => (
						<Entry key={note.id} entry={note} P={P} />
					))}
				</div>,
			);
			at += run.length;
			continue;
		}
		if (entry.type !== "radio") {
			out.push(<Entry key={entry.id} entry={entry} P={P} />);
			at++;
			continue;
		}
		const run: Extract<MenuEntry, { type: "radio" }>[] = [];
		while (at < entries.length) {
			const next = entries[at];
			if (next.type !== "radio") break;
			run.push(next);
			at++;
		}
		out.push(<RadioRun key={`radios-${run[0].id}`} run={run} P={P} />);
	}
	return out;
}

function MenuBody({
	entries,
	P,
	messageId,
	status = "ready",
	emptyText = "Nothing to show.",
	emptyAction,
	error,
	onRetry,
}: { entries: MenuEntry[]; P: Primitive; messageId: string } & MenuStateProps) {
	const skeleton = useDelayedFlag(status === "loading");
	if (status === "loading")
		return (
			<>
				{/* A menu has items, so a menu that is loading has one, unavailable: "Loading…" is what a screen reader finds. */}
				<P.Item
					aria-disabled
					onSelect={(event) => event.preventDefault()}
					className={itemClass}
				>
					Loading…
				</P.Item>
				{/* The room the rows will need is there from the first frame; the pulse comes after a moment. */}
				<div aria-hidden className="grid h-[60px] content-start gap-1 p-1">
					{skeleton &&
						[0, 1].map((n) => (
							<div
								key={n}
								className="h-[22px] animate-pulse rounded-sm bg-line-2 forced-colors:hidden"
							/>
						))}
				</div>
			</>
		);
	if (status === "empty")
		return (
			<>
				<p id={messageId} className="px-2.5 py-1.5 text-sm text-quiet">
					{emptyText}
				</p>
				{emptyAction && <Entry entry={emptyAction} P={P} />}
			</>
		);
	if (status === "error")
		return (
			<>
				<ErrorLine
					id={messageId}
					className="px-2.5 py-1.5 text-sm"
					glyphClassName="mt-px size-3.5"
				>
					{error ?? "Could not load this menu."}
				</ErrorLine>
				{onRetry && (
					<Entry
						entry={{
							id: "retry",
							label: "Retry",
							onSelect: onRetry,
						}}
						P={P}
					/>
				)}
			</>
		);
	return <Entries entries={entries} P={P} />;
}

// It fades in and goes at once: while it faded out it would still have focus, and Enter would run what was just dismissed.
// At most as tall as the room the menu has on the side it opened (Radix's measure, which keeps the window's 8 px margin), and
// scrolling inside that: a menu that grows with its entries (the list of all tabs) never leaves the screen. Both strings are
// written out so that the stylesheet scanner finds them.
const contentClass = cn(
	"z-50 floating min-w-[200px] max-w-[min(360px,calc(100vw-16px))] overflow-y-auto overscroll-contain rounded-lg p-1.5 shadow-pop outline-none",
	"forced-colors:[&_svg]:text-[color:CanvasText]",
	"data-[state=open]:animate-in data-[state=open]:fade-in-0 duration-(--motion-duration)",
);
const dropdownRoom = "max-h-(--radix-dropdown-menu-content-available-height)";
const contextRoom = "max-h-(--radix-context-menu-content-available-height)";

/** A menu with nothing in it is described by its message, so that entering it reads it; otherwise by the lines that only tell. */
const describedBy = (
	status: MenuStatus | undefined,
	messageId: string,
	entries: MenuEntry[],
) =>
	status === "empty" || status === "error"
		? messageId
		: entries
				.filter((entry) => entry.type === "note")
				.map(noteId)
				.join(" ") || undefined;

/** The function key that an entry shows works in the menu that shows it, too. Whether it is one of an entry. */
function chooseByKey(event: React.KeyboardEvent<HTMLElement>): boolean {
	const { key, ctrlKey, metaKey, altKey, shiftKey, currentTarget } = event;
	if (!/^F\d+$/.test(key) || ctrlKey || metaKey || altKey || shiftKey)
		return false;
	const item = currentTarget.querySelector<HTMLElement>(
		`[role^=menuitem][aria-keyshortcuts="${key}"]`,
	);
	if (!item) return false;
	event.preventDefault();
	item.click();
	return true;
}

export type DropdownMenuProps = MenuStateProps & {
	entries: MenuEntry[];
	/** The element that opens the menu: a button. It takes `aria-haspopup`, `aria-expanded` and the arrow keys. */
	children: React.ReactElement;
	/** The menu's accessible name. Defaults to the button's name. */
	label?: string;
	open?: boolean;
	onOpenChange?: (open: boolean) => void;
	side?: "top" | "bottom" | "left" | "right";
	align?: "start" | "center" | "end";
	/** Called as the menu closes; `preventDefault()` keeps focus where the caller has put it. */
	onCloseAutoFocus?: (event: Event) => void;
	/**
	 * Where the person goes on after a choice, in the place of the button. Whoever closes the menu without one is on the button again.
	 */
	goesOnTo?: () => HTMLElement | null | undefined;
	/** What is typed in the menu goes there, and leads to no entry that begins with it. */
	onType?: (letter: string) => void;
};

/** A menu that opens from a button, with Enter, Space or the arrow keys, or a click. */
export function DropdownMenu({
	entries,
	children,
	label,
	open,
	onOpenChange,
	side = "bottom",
	align = "start",
	onCloseAutoFocus,
	goesOnTo,
	onType,
	...state
}: DropdownMenuProps) {
	const container = usePortalContainer();
	const messageId = useId();
	const isChoice = useRef(false);
	const isItem = (target: EventTarget) =>
		(target as Element).closest("[role^=menuitem]") !== null;
	return (
		<DropdownPrimitive.Root open={open} onOpenChange={onOpenChange}>
			<DropdownPrimitive.Trigger asChild>{children}</DropdownPrimitive.Trigger>
			<DropdownPrimitive.Portal container={container}>
				<DropdownPrimitive.Content
					aria-label={label}
					// Radix names the menu after its trigger; a label says what the menu holds ("More" opens "Dataset actions").
					{...(label ? { "aria-labelledby": undefined } : {})}
					side={side}
					align={align}
					sideOffset={4}
					collisionPadding={8}
					loop
					aria-describedby={describedBy(state.status, messageId, entries)}
					aria-busy={state.status === "loading" || undefined}
					onPointerUpCapture={({ target }) => {
						isChoice.current = isItem(target);
					}}
					onKeyDownCapture={(event) => {
						const { key, target } = event;
						const isLetter =
							[...key].length === 1 &&
							key !== " " &&
							!(event.ctrlKey || event.metaKey || event.altKey);
						if (onType && isLetter) {
							event.preventDefault();
							event.stopPropagation();
							return onType(key);
						}
						isChoice.current =
							chooseByKey(event) ||
							(["Enter", " "].includes(key) && isItem(target));
					}}
					onCloseAutoFocus={(event) => {
						const chose = isChoice.current;
						isChoice.current = false;
						onCloseAutoFocus?.(event);
						const to = chose && !event.defaultPrevented && goesOnTo?.();
						if (!to) return;
						event.preventDefault();
						to.focus();
					}}
					className={cn(contentClass, dropdownRoom)}
				>
					<MenuBody
						entries={entries}
						P={DropdownPrimitive}
						messageId={messageId}
						{...state}
					/>
				</DropdownPrimitive.Content>
			</DropdownPrimitive.Portal>
		</DropdownPrimitive.Root>
	);
}

export type ContextMenuProps = MenuStateProps & {
	entries: MenuEntry[];
	/** What the menu belongs to: a row, a tab. It gets the pointer's context-menu gesture and the keyboard's. */
	children: React.ReactElement;
	label: string;
	onOpenChange?: (open: boolean) => void;
	onCloseAutoFocus?: (event: Event) => void;
	/**
	 * The child is a button that does nothing but hold the menu: Enter and Space open it, as they open a dropdown's. A tab or a
	 * row, whose own action is Enter, leaves it off and opens its menu with the Menu key. The child has `aria-haspopup="menu"` in
	 * either case.
	 */
	opensOnActivation?: boolean;
};

/**
 * A menu that opens from the secondary click, a long press, the Menu key and Shift+F10. Browsers do not agree about the
 * two keys (some send no `contextmenu` event for them), so the keys are handled here and open the menu at the element's
 * lower left edge. Whatever the menu offers must also be somewhere that needs no gesture: a command, a button.
 */
export function ContextMenu({
	entries,
	children,
	label,
	onOpenChange,
	onCloseAutoFocus,
	opensOnActivation = false,
	...state
}: ContextMenuProps) {
	const container = usePortalContainer();
	const messageId = useId();
	const onKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
		const menuKey =
			event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey);
		// A box that is a button with nothing else to do (the one that holds a menu and no action) opens it on Enter and Space.
		const activation =
			opensOnActivation &&
			!event.shiftKey &&
			!event.ctrlKey &&
			!event.altKey &&
			!event.metaKey &&
			(event.key === "Enter" || event.key === " ");
		if (!(menuKey || activation) || event.target !== event.currentTarget)
			return;
		event.preventDefault();
		const box = event.currentTarget.getBoundingClientRect();
		event.currentTarget.dispatchEvent(
			new MouseEvent("contextmenu", {
				bubbles: true,
				cancelable: true,
				clientX: box.left + 8,
				clientY: box.bottom,
			}),
		);
	};
	return (
		<ContextPrimitive.Root onOpenChange={onOpenChange}>
			<ContextPrimitive.Trigger asChild>
				<Slot aria-haspopup="menu" onKeyDown={onKeyDown}>
					{children}
				</Slot>
			</ContextPrimitive.Trigger>
			<ContextPrimitive.Portal container={container}>
				<ContextPrimitive.Content
					aria-label={label}
					collisionPadding={8}
					onKeyDownCapture={chooseByKey}
					loop
					aria-describedby={describedBy(state.status, messageId, entries)}
					aria-busy={state.status === "loading" || undefined}
					onCloseAutoFocus={onCloseAutoFocus}
					className={cn(contentClass, contextRoom)}
				>
					<MenuBody
						entries={entries}
						P={ContextPrimitive}
						messageId={messageId}
						{...state}
					/>
				</ContextPrimitive.Content>
			</ContextPrimitive.Portal>
		</ContextPrimitive.Root>
	);
}
