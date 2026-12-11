// Menus: a dropdown from a button and a context menu from a row or a tab (docs/design/design-system.md, sections 5.4, 6 and
// 8). Both draw the same entries on Radix's menu primitives, which bring the arrow keys, Home, End, type-ahead, the roving
// focus and the focus return. This file adds what the design system asks of them: the shortcut hint written for the
// person's platform (at least 12 px), a check item that shows a check glyph while it is on and nothing in its place while it
// is off (no bar), an item that is unavailable and says why under its label, and the loading, empty and error states.
import * as ContextPrimitive from "@radix-ui/react-context-menu";
import * as DropdownPrimitive from "@radix-ui/react-dropdown-menu";
import { Slot } from "@radix-ui/react-slot";
import { Check, type LucideIcon } from "lucide-react";
import type * as React from "react";
import { cn } from "@/lib/utils";
import { detectPlatform, formatShortcut, parseShortcut } from "../shortcuts";
import { ErrorLine, LoadingWord } from "./marks";
import { usePortalContainer } from "./portal";
import { useDelayedFlag } from "./useDelayedFlag";

type EntryBase = {
	/** A stable id: the entry's React key. */
	id: string;
	label: string;
	icon?: LucideIcon;
	/** In the document's notation (`Mod+W`); shown as `⌘W` or `Ctrl+W`, and announced as the item's key shortcut. */
	shortcut?: string;
	/** Why the entry cannot be used now. The entry stays in the menu and can be reached, and the reason stands under its label in quieter words. */
	unavailable?: string;
	/** After the label: a dot, a count. */
	trailing?: React.ReactNode;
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
	  })
	| { type: "separator"; id: string }
	/** A heading that names what follows ("Run 7 · opened by Agent 1"). Not an item: it takes no focus. */
	| { type: "heading"; id: string; label: string };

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

const platformKeys = (shortcut: string) => {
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
	"relative flex min-h-[30px] cursor-default select-none items-center gap-2 rounded-sm px-2.5 py-0.5 text-sm text-chalk",
	"data-[highlighted]:bg-ink-3",
	"aria-disabled:text-quiet",
);

function Entry({ entry, P }: { entry: MenuEntry; P: Primitive }) {
	if (entry.type === "separator")
		return <P.Separator className="my-1 h-px bg-line" />;
	if (entry.type === "heading")
		return (
			<P.Label className="px-2.5 pb-0.5 pt-1.5 text-2xs font-medium text-quiet">
				{entry.label}
			</P.Label>
		);
	const Icon = entry.icon;
	const unavailable = Boolean(entry.unavailable);
	const common = {
		// An unavailable entry stays focusable, so that the reason in its place can be read; choosing it does nothing.
		"aria-disabled": unavailable || undefined,
		"aria-keyshortcuts": entry.shortcut
			? platformKeys(entry.shortcut)
			: undefined,
		className: cn(
			itemClass,
			entry.type !== "check" && entry.danger && !unavailable && "text-danger",
		),
	};
	const body = (
		<>
			{entry.type === "check" && (
				// The check glyph while it is on, and an empty place of the same width while it is off, so that labels line up.
				<span className="inline-flex size-4 shrink-0 items-center justify-center">
					<P.ItemIndicator>
						<Check aria-hidden className="size-4" />
					</P.ItemIndicator>
				</span>
			)}
			{Icon && <Icon aria-hidden className="size-4 shrink-0 text-quiet" />}
			<span className="min-w-0 flex-1">
				<span className="block truncate">{entry.label}</span>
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
					className="ml-2 shrink-0 rounded-xs border border-line-2 px-1 font-mono text-xs font-normal text-quiet"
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
				onSelect={unavailable ? (event) => event.preventDefault() : undefined}
			>
				{body}
			</P.CheckboxItem>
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

function MenuBody({
	entries,
	P,
	status = "ready",
	emptyText = "Nothing to show.",
	emptyAction,
	error,
	onRetry,
}: { entries: MenuEntry[]; P: Primitive } & MenuStateProps) {
	const skeleton = useDelayedFlag(status === "loading");
	if (status === "loading")
		return (
			<div role="status" aria-label="Loading" className="grid gap-1 p-1">
				{skeleton && (
					<>
						{[0, 1, 2].map((n) => (
							<div
								key={n}
								aria-hidden
								className="h-[30px] animate-pulse rounded-sm bg-ink-3 forced-colors:hidden"
							/>
						))}
						<LoadingWord className="px-1.5 py-1.5 text-xs" />
					</>
				)}
				{!skeleton && <div className="h-[30px]" aria-hidden />}
			</div>
		);
	if (status === "empty")
		return (
			<>
				<p className="px-2.5 py-1.5 text-xs text-quiet">{emptyText}</p>
				{emptyAction && <Entry entry={emptyAction} P={P} />}
			</>
		);
	if (status === "error")
		return (
			<>
				<ErrorLine
					className="px-2.5 py-1.5 text-xs"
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
	return entries.map((entry) => <Entry key={entry.id} entry={entry} P={P} />);
}

const contentClass = cn(
	"z-50 min-w-[200px] max-w-[min(360px,calc(100vw-16px))] rounded-lg border border-line-2 bg-ink-2 p-1 text-chalk shadow-[var(--shadow-pop)] outline-none",
	"forced-colors:[&_svg]:text-[color:CanvasText]",
	"data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 duration-150",
);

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
	...state
}: DropdownMenuProps) {
	const container = usePortalContainer();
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
					onCloseAutoFocus={onCloseAutoFocus}
					className={contentClass}
				>
					<MenuBody entries={entries} P={DropdownPrimitive} {...state} />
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
	...state
}: ContextMenuProps) {
	const container = usePortalContainer();
	const onKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
		const menuKey =
			event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey);
		if (!menuKey || event.target !== event.currentTarget) return;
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
				<Slot onKeyDown={onKeyDown}>{children}</Slot>
			</ContextPrimitive.Trigger>
			<ContextPrimitive.Portal container={container}>
				<ContextPrimitive.Content
					aria-label={label}
					collisionPadding={8}
					loop
					onCloseAutoFocus={onCloseAutoFocus}
					className={contentClass}
				>
					<MenuBody entries={entries} P={ContextPrimitive} {...state} />
				</ContextPrimitive.Content>
			</ContextPrimitive.Portal>
		</ContextPrimitive.Root>
	);
}
