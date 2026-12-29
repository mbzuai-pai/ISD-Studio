// The parts of the sidebar (docs/design/design-system.md, section 4 and the table of section 6): a command at its head or foot; a
// section, whose heading folds its list; and the list, whose rows have a glyph, a name, one quiet value at the end and a menu that
// appears on hover and focus. The frame draws the head, the headings and the foot; what registers a section draws its list.
//
// Each list is one tab stop, on the row in front or the one used last, with that row's menu after it. The up and down arrows go
// through the rows of all the sections that are open, Home and End to the first and the last, and the right and left arrows
// unfold and fold a folder.
import { ChevronRight, Ellipsis, type LucideIcon, Pencil } from "lucide-react";
import {
	type ComponentProps,
	type KeyboardEvent,
	type ReactNode,
	useId,
	useRef,
	useState,
} from "react";
import { flushSync } from "react-dom";
import { Kbd } from "@/components/ui/kbd";
import { isCut, Tooltip } from "@/components/ui/tooltip";
import {
	ContextMenu,
	DropdownMenu,
	type MenuEntry,
} from "@/design-system/components";
import { platformKeys } from "@/design-system/components/Menu";
import { focusWithRing } from "@/design-system/focus";
import { formatShortcut } from "@/design-system/shortcuts";
import { cn } from "@/lib/utils";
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
	/** Its sign steps back: a session that is closed. */
	isDim?: boolean;
	/** One quiet value at the row's end: "412 records", "72 nt", "1 d". It gives way to the name. */
	value?: string;
	/** The value says what became of it, so the name gives way to it: "removed". */
	stays?: boolean;
	/** The value is a state, as "failed" is: it does not give way to the menu's button either. */
	isState?: boolean;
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
	/** How far in it stands: 1 for what is in a folder. */
	level?: number;
	/** The row's menu: from its "···" button and from a right click. */
	menu?: readonly MenuEntry[];
	/** The person can give it another name: "Rename" is the first of its menu, and F2 does the same. */
	naming?: Naming;
	onSelect: () => void;
};

const rowsAround = (el: Element) => [
	...(el
		.closest("[data-region]")
		?.querySelectorAll<HTMLElement>("[data-sidebar-row]") ?? []),
];

/** The arrow keys of the rows, over all the sections: a row that is folded away is not drawn and is passed by. */
function onRowKey(
	event: KeyboardEvent<HTMLButtonElement>,
	item: SidebarItem,
	onName: () => void,
) {
	if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
	if (event.key === NAME_KEY && item.naming) {
		event.preventDefault();
		return onName();
	}
	const here = event.currentTarget;
	if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
		if (item.expanded === (event.key === "ArrowLeft")) {
			event.preventDefault();
			item.onSelect();
		}
		return;
	}
	const rows = rowsAround(here).filter((row) => row.getClientRects().length);
	const at = rows.indexOf(here);
	const to = {
		ArrowDown: rows[at + 1],
		ArrowUp: rows[at - 1],
		Home: rows[0],
		End: rows[rows.length - 1],
	}[event.key as "Home"];
	if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
	event.preventDefault();
	if (to) focusWithRing(to);
}

/** The rows of a section. */
export function SidebarList({
	label,
	items,
	emptyText,
}: {
	/** The list's name for assistive technology: the section's. */
	label: string;
	items: readonly SidebarItem[];
	/** One sentence, where there is nothing yet. */
	emptyText?: string;
}) {
	const [used, setUsed] = useState<string | null>(null);
	const stop =
		items.find((item) => item.id === used) ??
		items.find((item) => item.current) ??
		items[0];
	if (items.length === 0)
		return emptyText ? (
			<p className="px-2 py-1.5 text-sm text-quiet">{emptyText}</p>
		) : null;
	return (
		<ul aria-label={label}>
			{items.map((item) => (
				<SidebarRow
					key={item.id}
					item={item}
					tabStop={item === stop}
					onUse={() => setUsed(item.id)}
				/>
			))}
		</ul>
	);
}

function SidebarRow({
	item,
	tabStop,
	onUse,
}: {
	item: SidebarItem;
	tabStop: boolean;
	onUse: () => void;
}) {
	const {
		icon: Icon,
		name,
		state,
		current,
		description,
		naming,
		level = 0,
	} = item;
	const row = useRef<HTMLButtonElement>(null);
	const [isNaming, setNaming] = useState(false);
	const [menuOpen, setMenuOpen] = useState(false);
	// What it is in has it no more, and with it goes the field.
	if (isNaming && !naming) setNaming(false);
	/** The field takes the row's place when the menu has gone, which would take the person back to its button. */
	const wantsName = useRef(false);
	const onMenuGone = (event: Event) => {
		if (!wantsName.current) return;
		wantsName.current = false;
		event.preventDefault();
		setNaming(true);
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
							wantsName.current = true;
						},
					},
				]
			: []),
		...(item.menu ?? []),
	];
	const describedBy = useId();
	const { value } = item;
	const button = (
		// The name is whole here where the row cuts it.
		<Tooltip content={item.whole ?? name} side="right" when={isCut}>
			<button
				ref={row}
				type="button"
				data-sidebar-row
				// Whoever goes to the sidebar comes to its first list, and not to a heading.
				data-initial-focus={tabStop || undefined}
				aria-current={current ? "true" : undefined}
				aria-expanded={item.expanded}
				aria-label={[name, item.value, current === "in view" && current, state]
					.filter(Boolean)
					.join(", ")}
				aria-describedby={description && describedBy}
				tabIndex={tabStop ? 0 : -1}
				onClick={item.onSelect}
				onFocus={onUse}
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
				<Icon
					aria-hidden
					className={cn(
						"size-4 shrink-0",
						current ? "text-chalk" : "text-word-2",
						item.isDim && "opacity-60",
					)}
				/>
				{/* One line: a value that does not fit beside the name goes to a second one, which is not seen. */}
				<span
					className={cn(
						"flex h-5 min-w-0 flex-1 justify-between gap-x-2.5 overflow-hidden",
						!item.stays && "flex-wrap",
					)}
				>
					<span data-name className="min-w-0 max-w-full truncate">
						{name}
					</span>
					{value && (
						<span
							data-slot="row-value"
							className={cn(
								"shrink-0 text-sm font-normal text-quiet",
								menu.length > 0 &&
									!item.isState &&
									"group-focus-within/row:opacity-0 group-hover/row:opacity-0 group-has-[[aria-label^=Actions][aria-expanded=true]]/row:opacity-0 pointer-coarse:opacity-0",
							)}
						>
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
				{description && (
					<span id={describedBy} className="sr-only">
						{description}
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
}
