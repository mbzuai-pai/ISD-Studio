// The parts of the sidebar (docs/design/design-system.md, section 4 and the table of section 6): a command at its head or foot; a
// section, whose heading folds its list; and the list, whose rows have a glyph, a name, one quiet value at the end and a menu that
// appears on hover and focus. The frame draws the head, the headings and the foot; what registers a section draws its list.
//
// Each list is one tab stop, on the row in front or the one used last, with that row's menu after it. The up and down arrows go
// through the rows of all the sections that are open, Home and End to the first and the last, and letters to the next row that
// begins with them. The right and left arrows unfold and fold a folder, and then go into it, and from what is in it to it.
import {
	AtSign,
	ChevronRight,
	Ellipsis,
	LoaderCircle,
	type LucideIcon,
	Pencil,
	Sparkles,
} from "lucide-react";
import {
	type ComponentProps,
	type KeyboardEvent,
	memo,
	type ReactNode,
	type RefObject,
	useCallback,
	useEffect,
	useId,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { flushSync } from "react-dom";
import { Kbd } from "@/components/ui/kbd";
import { isCut, Tooltip } from "@/components/ui/tooltip";
import {
	ContextMenu,
	DropdownMenu,
	dragsToMessage,
	type MenuEntry,
	type Referable,
} from "@/design-system/components";
import { platformKeys } from "@/design-system/components/Menu";
import { useDelayedFlag } from "@/design-system/components/useDelayedFlag";
import { focusWithRing } from "@/design-system/focus";
import { formatShortcut } from "@/design-system/shortcuts";
import { cn } from "@/lib/utils";
import { FileName } from "./FileName";
import { NAME_KEY } from "./keys";
import { NameField, type Naming } from "./NameField";

/** Every row and command of the sidebar: a rounded control 8 px inside its edges, with 8 px of its own before the glyph. */
const LINE =
	"focus-inside flex min-h-8 w-full items-center gap-2.5 rounded-md pl-2 text-left text-base";
const GLYPH = "size-4 shrink-0 text-word-2";

/** New session, Search, Settings: a row that does something. The hint of its key shows while it is pointed at or focused. */
export function SidebarCommand({
	icon: Icon,
	label,
	shortcut,
	className,
	...props
}: {
	icon: LucideIcon;
	label: string;
	/** In the document's notation (`Mod+K`). */
	shortcut?: string;
} & Omit<ComponentProps<"button">, "children">) {
	return (
		<button
			type="button"
			aria-keyshortcuts={shortcut && platformKeys(shortcut)}
			className={cn(
				LINE,
				"group/command pr-2 hover:bg-fill aria-expanded:bg-fill",
				className,
			)}
			{...props}
		>
			<Icon aria-hidden className={GLYPH} />
			<span className="min-w-0 flex-1 truncate">{label}</span>
			{shortcut && (
				<Kbd
					aria-hidden
					className="opacity-0 group-hover/command:opacity-100 group-focus-visible/command:opacity-100"
				>
					{formatShortcut(shortcut)}
				</Kbd>
			)}
		</button>
	);
}

/** A section: a heading that folds its list, and the section's own menu, which shows while the pointer or focus is on the heading. */
export function SidebarSection({
	title,
	folded,
	onFold,
	menu = [],
	children,
}: {
	title: string;
	folded: boolean;
	onFold: (folded: boolean) => void;
	menu?: readonly MenuEntry[];
	children: ReactNode;
}) {
	const id = useId();
	return (
		<section
			data-slot="sidebar-section"
			data-section={title}
			aria-labelledby={`${id}-name`}
		>
			<div className="group/heading mt-3 flex h-8 items-center pr-0.5">
				<h2 className="min-w-0 flex-1">
					<button
						type="button"
						id={`${id}-name`}
						aria-expanded={!folded}
						aria-controls={`${id}-list`}
						onClick={() => onFold(!folded)}
						className="focus-inside flex min-h-8 w-full items-center gap-1 rounded-md pl-2 text-left text-sm text-quiet hover:text-chalk"
					>
						<span className="truncate">{title}</span>
						<ChevronRight
							aria-hidden
							className={cn(
								"size-3 shrink-0 motion-safe:transition-transform",
								// An open section shows only its name until it is pointed at; a folded one says that there is more.
								!folded &&
									"rotate-90 not-pointer-coarse:opacity-0 group-focus-within/heading:opacity-100 group-hover/heading:opacity-100",
							)}
						/>
					</button>
				</h2>
				{menu.length > 0 && (
					<DropdownMenu
						entries={[...menu]}
						label={`${title} menu`}
						align="start"
					>
						<Tooltip content={`${title} menu`} side="right">
							<button
								type="button"
								aria-label={`${title} menu`}
								className="focus-inside inline-flex size-7 shrink-0 items-center justify-center rounded-md text-quiet hover:bg-fill hover:text-chalk not-pointer-coarse:opacity-0 group-focus-within/heading:opacity-100 group-hover/heading:opacity-100 aria-expanded:opacity-100"
							>
								<Ellipsis aria-hidden className="size-4" />
							</button>
						</Tooltip>
					</DropdownMenu>
				)}
			</div>
			<div id={`${id}-list`} hidden={folded}>
				{children}
			</div>
		</section>
	);
}

export type SidebarItem = {
	id: string;
	name: string;
	/** More of it, for the tip of a name that is cut: "Agent 2 · Is this stem conserved?" */
	whole?: string;
	icon: LucideIcon;
	/** It is a file's name: where it is cut, its end stays. */
	isFile?: boolean;
	/** Its sign steps back: a session that is closed. */
	isDim?: boolean;
	/** It is no thing of the list: what shows the rest of it. */
	isQuiet?: boolean;
	/** Why it cannot be opened: it stands there, and says so. */
	unavailable?: string;
	/** One quiet value at the row's end: "412 records", "72 nt", "1 d". It gives way to the name. */
	value?: string;
	/** The value says what became of it, so the name gives way to it: "removed". */
	stays?: boolean;
	/** The value is a state, as "failed" is: it does not give way to the menu's button either. */
	isState?: boolean;
	/** Whether an agent did that, or somebody outside of Studio. */
	byAgent?: boolean;
	/** What a short value stands for, for the row's description: "Last used on 24 December 2026". */
	description?: string;
	/**
	 * A session that waits for the person, whose agent is at work, or that came to an end while they were in another one: told in
	 * words or by the running mark, and by the name.
	 */
	state?: "needs you" | "working" | "new answer" | "failed" | "interrupted";
	/** The canvas has it in front, and the row says "in view"; or it is the session that the agent panel shows. */
	current?: "in view" | "in the panel";
	/** A folder: whether it is open. Pressing it opens and closes it. */
	expanded?: boolean;
	/** What is in it is on its way. */
	isBusy?: boolean;
	/** How far in it stands: 1 for what is in a folder. */
	level?: number;
	/** The row's menu: from its "···" button and from a right click. */
	menu?: readonly MenuEntry[];
	/** The person can give it another name: "Rename" is the first of its menu, and F2 does the same. */
	naming?: Naming;
	/** It can be named in a message: "Add to message" is in its menu, and leads to the message box. */
	onRefer?: () => void;
	/** And it can be dragged there. */
	referable?: Referable;
	onSelect: () => void;
};

/** The rows of a list, drawn or not, and the way to one of them. */
type Listed = { items: readonly SidebarItem[]; goTo: (at: number) => void };
const LISTS = new WeakMap<Element, Listed>();
type Place = Listed & { item: SidebarItem; at: number };
/** The rows of all the lists of a region: one that is folded away is passed by. */
const placesAround = (el: Element): Place[] =>
	[
		...(el.closest("[data-region]")?.querySelectorAll("[data-sidebar-list]") ??
			[]),
	]
		.filter((list) => list.getClientRects().length > 0)
		.flatMap((list) => LISTS.get(list) ?? [])
		.flatMap((list) => list.items.map((item, at) => ({ ...list, item, at })));

/** What was typed without a pause longer than this, in ms, is the beginning of one name. */
const TYPES = 700;
let typed = { words: "", at: 0 };
/** The next row whose name begins with what is typed; the same letter again goes from one to the next. */
function typedTo(key: string, rows: readonly Place[], at: number) {
	const now = Date.now();
	const words = now - typed.at < TYPES ? typed.words + key : key;
	typed = { words, at: now };
	const isOne = [...words].every((one) => one === words[0]);
	const wanted = (isOne ? words[0] : words).toLowerCase();
	// With a second letter it can be the one that somebody is at.
	const from = isOne ? at + 1 : at;
	return [...rows.slice(from), ...rows.slice(0, from)].find(({ item }) =>
		item.name.toLowerCase().startsWith(wanted),
	);
}

/** The arrow keys of the rows, over all the sections. */
function onRowKey(
	event: KeyboardEvent<HTMLButtonElement>,
	item: SidebarItem,
	onName: () => void,
) {
	if (event.ctrlKey || event.metaKey || event.altKey) return;
	// A capital and "_" are letters of a name too.
	if (event.shiftKey && event.key.length > 1) return;
	if (event.key === NAME_KEY && item.naming) {
		event.preventDefault();
		return onName();
	}
	// Whoever goes on with another key has done with the name.
	if (event.key.length > 1) typed = { words: "", at: 0 };
	const rows = placesAround(event.currentTarget);
	const at = rows.findIndex((row) => row.item === item);
	const goes = (to?: Place) => to?.goTo(to.at);
	const levelOf = (row?: Place) => row?.item.level ?? 0;
	const level = item.level ?? 0;
	if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
		event.preventDefault();
		if (item.expanded === (event.key === "ArrowLeft")) return item.onSelect();
		// Into the folder that is open, and out to the one that this is in.
		if (event.key === "ArrowLeft")
			return level > 0
				? goes(
						rows
							.slice(0, at)
							.filter((row) => levelOf(row) < level)
							.at(-1),
					)
				: undefined;
		return item.expanded && levelOf(rows[at + 1]) > level
			? goes(rows[at + 1])
			: undefined;
	}
	// A blank belongs to the name that is being typed, and presses the row only by itself.
	const isTyping = typed.words !== "" && Date.now() - typed.at < TYPES;
	if (event.key.length === 1 && (event.key !== " " || isTyping)) {
		event.preventDefault();
		return goes(typedTo(event.key, rows, at));
	}
	if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
	event.preventDefault();
	goes(
		{
			ArrowDown: rows[at + 1],
			ArrowUp: rows[at - 1],
			Home: rows[0],
			End: rows[rows.length - 1],
		}[event.key as "Home"],
	);
}

/** Of a list with more rows than this only those near the sight are drawn: a folder can have thousands of files. */
const LONG = 300;
/** They come and go by so many at once. */
const STEP = 40;
type Sight = { from: number; to: number; height: number };
/** Which rows are in sight or near it, and how high one is. */
function useSight(list: RefObject<HTMLElement | null>, isLong: boolean) {
	const [sight, setSight] = useState<Sight>({ from: 0, to: LONG, height: 32 });
	useLayoutEffect(() => {
		const el = list.current;
		if (!isLong || !el) return;
		let scroller = el.parentElement;
		while (
			scroller?.parentElement &&
			!/auto|scroll/.test(getComputedStyle(scroller).overflowY)
		)
			scroller = scroller.parentElement;
		if (!scroller) return;
		const around = scroller;
		const looks = () => {
			const height =
				el.querySelector("[data-slot=sidebar-row]")?.getBoundingClientRect()
					.height || 32;
			const { top, bottom } = around.getBoundingClientRect();
			const start = el.getBoundingClientRect().top;
			const stepAt = (y: number) => Math.floor((y - start) / height / STEP);
			const from = Math.max(0, stepAt(top) - 1) * STEP;
			const to = Math.max(0, stepAt(bottom) + 2) * STEP;
			setSight((had) =>
				had.from === from && had.to === to && had.height === height
					? had
					: { from, to, height },
			);
		};
		looks();
		around.addEventListener("scroll", looks, { passive: true });
		// What stands over it can unfold as well.
		const observer = new ResizeObserver(looks);
		for (const one of [around, ...around.children]) observer.observe(one);
		return () => {
			around.removeEventListener("scroll", looks);
			observer.disconnect();
		};
	}, [list, isLong]);
	return sight;
}

/** The rows of a section. */
export function SidebarList({
	label,
	items,
	shows,
	onShown,
}: {
	/** The list's name for assistive technology: the section's. */
	label: string;
	items: readonly SidebarItem[];
	/** The row that is to come into sight, as soon as it is there. */
	shows?: string;
	onShown?: () => void;
}) {
	// What was used can go, as a file does that an agent deletes: what stands there now is in its place.
	const [used, setUsed] = useState<{ id: string; at: number }>();
	const last = items.length - 1;
	const stop =
		items.find((item) => item.id === used?.id) ??
		(used && items[Math.min(used.at, last)]) ??
		items.find((item) => item.current) ??
		items[0];
	const list = useRef<HTMLUListElement>(null);
	const rowAt = (at: number) =>
		list.current?.querySelector<HTMLElement>(`[data-at="${at}"]`);
	const goTo = useCallback(
		(at: number) => {
			// It is the one that Tab comes to, which is drawn wherever it is.
			flushSync(() => setUsed({ id: items[at].id, at }));
			const row = list.current?.querySelector<HTMLElement>(`[data-at="${at}"]`);
			if (row) focusWithRing(row);
		},
		[items],
	);
	const held = useRef<string>(undefined);
	useLayoutEffect(() => {
		if (list.current) LISTS.set(list.current, { items, goTo });
		// The keyboard goes with it to what stands there now, and stays at a row that is drawn anew.
		if (!held.current || document.activeElement !== document.body) return;
		const at = items.findIndex(({ id }) => id === held.current);
		rowAt(at < 0 ? items.indexOf(stop) : at)?.focus();
	});
	const onUse = useCallback((id: string, at: number) => {
		setUsed({ id, at });
		held.current = id;
	}, []);
	const onLeave = useCallback(() => {
		held.current = undefined;
	}, []);
	const isLong = items.length > LONG;
	const sight = useSight(list, isLong);
	useEffect(() => {
		const at = shows ? items.findIndex(({ id }) => id === shows) : -1;
		if (at < 0) return;
		const row = rowAt(at);
		if (!row) return setUsed({ id: items[at].id, at });
		row.scrollIntoView({ block: "nearest" });
		onShown?.();
	});
	if (items.length === 0) return null;
	const rows: ReactNode[] = [];
	/** So many rows that are not drawn are before the next one. */
	let missing = 0;
	const fills = (at: number) => {
		if (missing > 0)
			rows.push(
				<li
					key={`before ${at}`}
					aria-hidden
					style={{ height: missing * sight.height }}
				/>,
			);
		missing = 0;
	};
	for (const [at, item] of items.entries()) {
		if (isLong && item !== stop && (at < sight.from || at >= sight.to)) {
			missing++;
			continue;
		}
		fills(at);
		rows.push(
			<SidebarRow
				key={item.id}
				item={item}
				at={at}
				tabStop={item === stop}
				onUse={onUse}
				onLeave={onLeave}
			/>,
		);
	}
	fills(items.length);
	return (
		<ul ref={list} data-sidebar-list aria-label={label}>
			{rows}
		</ul>
	);
}

const SidebarRow = memo(function SidebarRow({
	item,
	at,
	tabStop,
	onUse,
	onLeave,
}: {
	item: SidebarItem;
	at: number;
	tabStop: boolean;
	onUse: (id: string, at: number) => void;
	onLeave: () => void;
}) {
	const {
		icon: Icon,
		name,
		state,
		current,
		description,
		naming,
		onRefer,
		referable,
		level = 0,
	} = item;
	const row = useRef<HTMLButtonElement>(null);
	const [isNaming, setNaming] = useState(false);
	const [menuOpen, setMenuOpen] = useState(false);
	// What it is in has it no more, and with it goes the field.
	if (isNaming && !naming) setNaming(false);
	/** What leads elsewhere does so when the menu has gone, which would take the person back to its button. */
	const leads = useRef<() => void>(undefined);
	const onMenuGone = (event: Event) => {
		if (!leads.current) return;
		event.preventDefault();
		leads.current();
		leads.current = undefined;
	};
	const menu: readonly MenuEntry[] = [
		...(naming
			? [
					{
						id: "rename",
						label: "Rename",
						icon: Pencil,
						shortcut: NAME_KEY,
						onSelect: () => {
							leads.current = () => setNaming(true);
						},
					},
				]
			: []),
		...(onRefer
			? [
					{
						id: "refer",
						label: "Add to message",
						icon: AtSign,
						onSelect: () => {
							leads.current = onRefer;
						},
					},
				]
			: []),
		...(item.menu ?? []),
	];
	const isSlow = useDelayedFlag(!!item.isBusy);
	const Sign = isSlow ? LoaderCircle : Icon;
	const describedBy = useId();
	const said = item.unavailable ?? description;
	const { value } = item;
	const button = (
		// The name is whole here where the row cuts it.
		<Tooltip
			content={item.unavailable ?? item.whole ?? name}
			side="right"
			when={item.unavailable ? undefined : isCut}
		>
			<button
				ref={row}
				type="button"
				data-sidebar-row
				data-at={at}
				data-level={level || undefined}
				// Whoever goes to the sidebar comes to its first list, and not to a heading.
				data-initial-focus={tabStop || undefined}
				aria-current={current ? "true" : undefined}
				aria-expanded={item.expanded}
				aria-busy={isSlow || undefined}
				aria-label={[
					name,
					item.value &&
						item.value +
							(item.byAgent === undefined
								? ""
								: item.byAgent
									? " by an agent"
									: " outside Studio"),
					current === "in view" && current,
					state,
				]
					.filter(Boolean)
					.join(", ")}
				aria-describedby={said && describedBy}
				aria-disabled={item.unavailable ? true : undefined}
				tabIndex={tabStop ? 0 : -1}
				onClick={item.unavailable ? undefined : item.onSelect}
				onFocus={() => onUse(item.id, at)}
				onBlur={onLeave}
				aria-keyshortcuts={naming && NAME_KEY}
				onKeyDown={(event) => onRowKey(event, item, () => setNaming(true))}
				// The whole row is the button and its ring runs round the whole of it; the menu's button lies on its end.
				className={cn(
					LINE,
					"pr-2",
					// The menu's button takes this place while it shows: the words stay where they are, and the name ends before it.
					menu.length > 0 &&
						"group-focus-within/row:pr-8 group-hover/row:pr-8 group-has-[[aria-label^=Actions][aria-expanded=true]]/row:pr-8 pointer-coarse:pr-8",
				)}
				style={level > 0 ? { paddingLeft: 8 + 26 * level } : undefined}
			>
				<Sign
					aria-hidden
					className={cn(
						"size-4 shrink-0",
						current ? "text-chalk" : "text-word-2",
						item.isDim && "opacity-60",
						isSlow && "motion-safe:animate-spin",
					)}
				/>
				{/* One line: a value that does not fit beside the name goes to a second one, which is not seen. */}
				<span
					className={cn(
						"flex h-5 min-w-0 flex-1 justify-between gap-x-2.5 overflow-hidden",
						!item.stays && "flex-wrap",
					)}
				>
					<span
						data-name
						className={cn(
							"min-w-0 max-w-full truncate",
							(item.isQuiet || item.unavailable) && "text-quiet",
						)}
					>
						{item.isFile ? <FileName name={name} /> : name}
					</span>
					{value && (
						<span
							data-slot="row-value"
							className={cn(
								"flex shrink-0 items-center gap-1 text-sm font-normal text-quiet",
								menu.length > 0 &&
									!item.isState &&
									"group-focus-within/row:opacity-0 group-hover/row:opacity-0 group-has-[[aria-label^=Actions][aria-expanded=true]]/row:opacity-0 pointer-coarse:opacity-0",
							)}
						>
							{item.byAgent && (
								<Sparkles aria-hidden className="size-3.5 text-agent" />
							)}
							{value}
						</span>
					)}
				</span>
				{state && (
					<span
						data-slot="row-state"
						className={cn(
							"flex shrink-0 items-center gap-1.5 text-sm font-normal",
							state === "needs you" ? "text-agent" : "text-chalk",
						)}
					>
						<span
							className={cn(
								"size-1.75 rounded-full forced-colors:bg-[Highlight]",
								state === "failed" || state === "interrupted"
									? "bg-warning"
									: "bg-agent",
								state === "working" && "motion-safe:animate-pulse-dot",
							)}
						/>
						{state !== "working" && state[0].toUpperCase() + state.slice(1)}
					</span>
				)}
				{said && (
					<span id={describedBy} className="sr-only">
						{said}
					</span>
				)}
			</button>
		</Tooltip>
	);
	if (isNaming && naming)
		return (
			<li data-slot="sidebar-row" className="relative rounded-md">
				<span
					className="flex min-h-8 items-start gap-2.5 py-0.5 pr-0.5 pl-2"
					style={level > 0 ? { paddingLeft: 8 + 26 * level } : undefined}
				>
					<Icon aria-hidden className="mt-1.5 size-4 shrink-0 text-chalk" />
					<NameField
						naming={naming}
						onDone={() => flushSync(() => setNaming(false))}
						leadsTo={() => row.current}
						// Its words stand where the name stands.
						className="-ml-2.25 flex-1"
					/>
				</span>
			</li>
		);
	return (
		<li
			{...dragsToMessage(referable)}
			data-slot="sidebar-row"
			className={cn(
				"group/row relative rounded-md",
				current ? "selected" : "hover:bg-(--row-hover)",
				// The row whose menu is open is seen under it.
				!current && menuOpen && "bg-(--row-hover)",
			)}
		>
			{menu.length > 0 ? (
				<ContextMenu
					entries={[...menu]}
					label={`Actions for ${name}`}
					onOpenChange={setMenuOpen}
					onCloseAutoFocus={onMenuGone}
				>
					{button}
				</ContextMenu>
			) : (
				button
			)}
			{menu.length > 0 && (
				<DropdownMenu
					entries={[...menu]}
					label={`Actions for ${name}`}
					align="start"
					onOpenChange={setMenuOpen}
					onCloseAutoFocus={onMenuGone}
				>
					<Tooltip content={`Actions for ${name}`} side="right">
						<button
							type="button"
							aria-label={`Actions for ${name}`}
							tabIndex={tabStop ? 0 : -1}
							className="focus-inside absolute inset-y-0.5 right-0.5 inline-flex w-7 items-center justify-center rounded-md text-quiet opacity-0 hover:text-chalk focus-visible:opacity-100 group-focus-within/row:opacity-100 group-hover/row:opacity-100 aria-expanded:opacity-100 pointer-coarse:opacity-100"
						>
							<Ellipsis aria-hidden className="size-4" />
						</button>
					</Tooltip>
				</DropdownMenu>
			)}
		</li>
	);
});
