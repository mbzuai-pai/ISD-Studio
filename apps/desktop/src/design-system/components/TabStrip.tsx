// The canvas's tabs (docs/design/design-system.md, sections 5.4, 6 and 8; docs/design/workspace-interaction.md, section 5):
// kind icon, unseen mark, name, and a close button that shows a filled dot while the tab has unsaved edits. One tab stop with
// the arrow keys; the strip scrolls when the tabs do not fit (the focused tab is wholly in view) and lists them in a menu; a
// tab's own menu holds Close and the moves, so that nothing depends on dragging. A close is a request: the strip never removes
// a tab itself, the host decides, and every close (a tab's button, Delete, its menu's Close, its menu's Close other tabs) is
// reported in one shape that names the tabs and, among them, the unsaved ones, so that no host can skip the check for the case
// it did not think of. When the focused tab goes, whoever closes it, focus goes to the next tab, else the previous one, else the
// empty state. Reordering and splitting by drag are not part of this piece.
import { ChevronDown, X } from "lucide-react";
import {
	type ReactNode,
	useCallback,
	useEffect,
	useId,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { growingButton } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { focusAfterRemoval, focusWithRing, removalCandidates } from "../focus";
import { actorInLine, type ShownActor } from "./actors";
import { KindIcon, kindInfo, type ShownKind } from "./kinds";
import { ContextMenu, DropdownMenu, type MenuEntry } from "./Menu";
import {
	type ChangeVerb,
	changedTitle,
	ErrorLine,
	HighlightBadge,
	hasUnseenMark,
	LoadingWord,
	pointsHere,
	UnseenMark,
	unseenName,
} from "./marks";
import { useDelayedFlag } from "./useDelayedFlag";

export type TabItem = {
	id: string;
	kind: ShownKind;
	name: string;
	/** Edits that are not saved: the close button shows a filled dot until it is pointed at or focused, and the tab's name says so. */
	unsaved?: boolean;
	/** Another actor opened or changed it and the person has not looked: the mark before the name. */
	unseen?: { actor: ShownActor; verb?: ChangeVerb };
	/** An agent pointed at it: the badge after the name. */
	pointed?: Extract<ShownActor, { kind: "agent" }>;
	/** Who opened it: the tab's menu says. */
	openedBy?: ShownActor;
};

/** A request to close: the tabs, and among them the ones with edits that are not saved. One shape for one tab and for several. */
export type TabCloseRequest = { tabs: TabItem[]; unsaved: TabItem[] };

export type TabStripProps = {
	/** The strip's accessible name ("Canvas tabs"). */
	label: string;
	tabs: TabItem[];
	selectedId: string | null;
	onSelect: (id: string) => void;
	/**
	 * The person asked to close one tab or several (a button, Delete, a menu). A request: the host closes them, or asks first
	 * once for the lot when `unsaved` is not empty.
	 */
	onClose: (request: TabCloseRequest) => void;
	/** The moves of the tab's menu. An entry that has no handler is not offered. */
	onSplit?: (id: string) => void;
	onMoveToNewGroup?: (id: string) => void;
	/** The id of the panel a tab controls, for `aria-controls`. */
	panelId?: (tabId: string) => string;
	status?: "ready" | "loading" | "empty" | "error";
	/** The empty state: one sentence and the action that fills it. */
	emptyText?: string;
	emptyAction?: ReactNode;
	/** What failed, in the service's words. */
	error?: string;
	onRetry?: () => void;
	className?: string;
};

/** The tab's name: the visible words first, each fact once, no space before a comma. */
const tabName = (tab: TabItem) =>
	[
		tab.name,
		tab.unsaved ? "unsaved changes" : null,
		tab.unseen ? unseenName(tab.unseen.actor, tab.unseen.verb) : null,
		tab.pointed ? pointsHere(tab.pointed) : null,
	]
		.filter(Boolean)
		.join(", ");

const closing = (...tabs: TabItem[]): TabCloseRequest => ({
	tabs,
	unsaved: tabs.filter((tab) => tab.unsaved),
});

const tabButtons = (list: HTMLElement) =>
	Array.from(list.querySelectorAll<HTMLElement>('[role="tab"]'));

/** Where focus goes when no tab is left: the empty state's action if the host gave one, else its message, else the strip. */
export function tabStripOwner(strip: HTMLElement): HTMLElement {
	return (
		strip.querySelector<HTMLElement>(
			'[data-slot="tab-strip-empty-action"] :is(button, a[href], input, select, textarea, [tabindex]:not([tabindex="-1"]))',
		) ??
		strip.querySelector<HTMLElement>('[data-slot="tab-strip-empty-message"]') ??
		strip
	);
}

/**
 * The element that takes focus when the tab at `index` has gone: the tab now in its place, else the one before it, else the
 * empty state. For a host whose closing waits for a dialog, where focus is in the dialog and not on the tab: it gives this to
 * the dialog as the place to give focus back to.
 */
export function tabFocusAfterClose(
	strip: HTMLElement,
	index: number,
): HTMLElement {
	return removalCandidates(tabButtons(strip), index, tabStripOwner(strip))[0];
}

export function TabStrip({
	label,
	tabs,
	selectedId,
	onSelect,
	onClose,
	onSplit,
	onMoveToNewGroup,
	panelId,
	status = "ready",
	emptyText = "Nothing is open.",
	emptyAction,
	error,
	onRetry,
	className,
}: TabStripProps) {
	// Two strips can be on screen (a split canvas), and their tabs may share ids: the DOM id carries the strip's own.
	const uid = useId();
	const listRef = useRef<HTMLDivElement>(null);
	const stripRef = useRef<HTMLDivElement>(null);
	/** The tab that last had focus (or whose button did) and the place it had: what to do when it goes, whoever closes it. */
	const lastFocus = useRef<{ id: string; index: number } | null>(null);
	/** After a close from a tab's menu, once the menu has gone: the place the tab had. */
	const afterMenu = useRef<number | null>(null);
	const [overflowing, setOverflowing] = useState(false);
	/** The edges at which the strip goes on: it fades there. */
	const [more, setMore] = useState({ left: false, right: false });
	/** The list of all tabs has been opened and has not finished closing: its button stays, whether or not the tabs still overflow. */
	const [listKept, setListKept] = useState(false);
	const skeleton = useDelayedFlag(status === "loading");
	const stopId = tabs.some((tab) => tab.id === selectedId)
		? selectedId
		: (tabs[0]?.id ?? null);

	// The focused tab went away, closed by the host (here or anywhere) and focus fell to the page: it goes to the next tab, else
	// the previous one, else the empty state. It never falls to the page.
	useLayoutEffect(() => {
		const last = lastFocus.current;
		const list = listRef.current;
		if (!last || !list || tabs.some((tab) => tab.id === last.id)) return;
		lastFocus.current = null;
		const active = document.activeElement;
		if (active && active !== document.body) return;
		const strip = stripRef.current;
		if (strip)
			focusAfterRemoval(tabButtons(list), last.index, tabStripOwner(strip));
	});

	// Whether the tabs fit. More tabs, or a longer name, change what overflows without changing the list's own size, so a change
	// in the tabs measures again.
	// biome-ignore lint/correctness/useExhaustiveDependencies: `tabs` is not read here; its change is the reason to measure again
	const measure = useCallback(() => {
		const list = listRef.current;
		if (!list) return;
		const rest = list.scrollWidth - list.clientWidth;
		setOverflowing(rest > 1);
		const next = {
			left: list.scrollLeft > 1,
			right: list.scrollLeft < rest - 1,
		};
		setMore((now) =>
			now.left === next.left && now.right === next.right ? now : next,
		);
	}, [tabs]);
	useEffect(() => {
		const list = listRef.current;
		if (!list) return;
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(list);
		list.addEventListener("scroll", measure, { passive: true });
		return () => {
			observer.disconnect();
			list.removeEventListener("scroll", measure);
		};
	}, [measure]);
	useLayoutEffect(measure, [measure]);

	// The selected tab stays in view.
	useEffect(() => {
		const list = listRef.current;
		if (!list || !selectedId) return;
		list
			.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(selectedId)}"]`)
			?.scrollIntoView({ block: "nearest", inline: "nearest" });
	}, [selectedId]);

	const onKeyDown = (
		event: React.KeyboardEvent<HTMLElement>,
		index: number,
	) => {
		const list = listRef.current;
		if (!list) return;
		const buttons = tabButtons(list);
		const move = (to: number) => {
			event.preventDefault();
			const next = buttons[(to + buttons.length) % buttons.length];
			if (next) focusWithRing(next);
		};
		switch (event.key) {
			case "ArrowRight":
				return move(index + 1);
			case "ArrowLeft":
				return move(index - 1);
			case "Home":
				return move(0);
			case "End":
				return move(buttons.length - 1);
			case "Delete":
				// Closing asks the host once, however long the key is held.
				event.preventDefault();
				if (!event.repeat) onClose(closing(tabs[index]));
				return;
		}
	};

	const menuFor = (tab: TabItem, index: number): MenuEntry[] => [
		{
			type: "heading",
			id: "opened",
			label: `${tab.name} · opened by ${tab.openedBy ? actorInLine(tab.openedBy) : "you"}`,
		},
		{
			id: "close",
			label: "Close",
			shortcut: "Mod+W",
			onSelect: () => {
				afterMenu.current = index;
				onClose(closing(tab));
			},
		},
		{
			id: "others",
			label: "Close other tabs",
			unavailable: tabs.length < 2 ? "No other tabs" : undefined,
			onSelect: () => {
				// What is left is this tab alone: focus follows it. The others go as one request, with the unsaved ones named in it.
				afterMenu.current = 0;
				onClose(closing(...tabs.filter((other) => other.id !== tab.id)));
			},
		},
		...(onSplit || onMoveToNewGroup
			? [{ type: "separator", id: "sep" } satisfies MenuEntry]
			: []),
		...(onSplit
			? [
					{
						id: "split",
						label: "Split to the right",
						shortcut: "Mod+\\",
						onSelect: () => onSplit(tab.id),
					} satisfies MenuEntry,
				]
			: []),
		...(onMoveToNewGroup
			? [
					{
						id: "group",
						label: "Move to a new group",
						onSelect: () => onMoveToNewGroup(tab.id),
					} satisfies MenuEntry,
				]
			: []),
	];

	// The list of all tabs is one choice among several: radio items, the open tab checked. After a choice focus goes to the chosen
	// tab, not back to the list's button.
	const chosen = useRef<string | null>(null);
	// Each tab as the strip shows it: its kind, the unseen mark before the name, the badge and the unsaved dot after it, and the
	// tab's own accessible name (the marks are pictures of it).
	const overflowEntries: MenuEntry[] = tabs.map((tab) => ({
		type: "radio",
		id: tab.id,
		label: tab.name,
		name: tabName(tab),
		icon: kindInfo[tab.kind].icon,
		leading: tab.unseen ? (
			<UnseenMark decorative actor={tab.unseen.actor} verb={tab.unseen.verb} />
		) : undefined,
		checked: tab.id === selectedId,
		onSelect: () => {
			chosen.current = tab.id;
			onSelect(tab.id);
		},
		trailing:
			tab.pointed || tab.unsaved ? (
				<>
					{tab.pointed && <HighlightBadge decorative actor={tab.pointed} />}
					{tab.unsaved && (
						<span
							aria-hidden="true"
							title="Unsaved changes"
							data-slot="unsaved-dot"
							className="size-2 shrink-0 rounded-full bg-chalk forced-colors:bg-[color:CanvasText]"
						/>
					)}
				</>
			) : undefined,
	}));
	const unseenCount = tabs.filter((tab) => tab.unseen).length;

	return (
		<div
			ref={stripRef}
			tabIndex={-1}
			data-slot="tab-strip"
			className={cn(
				"flex min-h-(--title-row-height) min-w-0 items-center forced-colors:[&_svg]:text-[color:CanvasText]",
				className,
			)}
		>
			<div
				ref={listRef}
				// A tab list holds tabs: with none, it is not a tab list (a loading strip is a busy group, an empty one has no role).
				{...(tabs.length > 0
					? { role: "tablist", "aria-label": label }
					: status === "loading"
						? { role: "group", "aria-label": label, "aria-busy": true }
						: {})}
				className={cn(
					// The room at the ends is wider than the fade, so that a tab brought into view stands clear of it, ring and all.
					"focus-inside flex min-w-0 items-center gap-0.5 overflow-x-auto pr-(--row-inset) pl-[var(--strip-inset,var(--row-inset))] [scroll-padding-inline:28px] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
					tabs.length > 0 ? "flex-1" : "flex-none",
				)}
				data-more-left={more.left || undefined}
				data-more-right={more.right || undefined}
				style={
					more.left || more.right
						? {
								maskImage: `linear-gradient(90deg, ${more.left ? "transparent, black 24px" : "black"}, ${more.right ? "black calc(100% - 24px), transparent" : "black"})`,
							}
						: undefined
				}
			>
				{tabs.map((tab, index) => {
					const selected = tab.id === selectedId;
					const entries = menuFor(tab, index);
					return (
						<div
							key={tab.id}
							data-tab-id={tab.id}
							data-selected={selected || undefined}
							className={cn(
								"group/tab relative flex min-h-(--tab-min-height) shrink-0 items-center rounded-md text-base",
								// A tab that carries the badge has room for its words: the name is not squeezed to its first letters and the
								// close button is not pushed out of the tab.
								tab.pointed ? "max-w-[300px]" : "max-w-[200px]",
								selected
									? "selected"
									: "text-word-2 hover:bg-fill hover:text-chalk",
							)}
						>
							<ContextMenu
								entries={entries}
								label={`${tab.name}, tab menu`}
								onCloseAutoFocus={(event) => {
									// The menu has gone and a tab with it: focus goes where a closed tab sends it, not back to it.
									const at = afterMenu.current;
									afterMenu.current = null;
									const list = listRef.current;
									const strip = stripRef.current;
									if (at === null || !list || !strip) return;
									// A host that asked first has kept the tab: the menu gives focus back to it, as it does.
									const kept = tabButtons(list).some(
										(button) =>
											button.closest<HTMLElement>("[data-tab-id]")?.dataset
												.tabId === tab.id,
									);
									if (kept) return;
									event.preventDefault();
									focusAfterRemoval(tabButtons(list), at, tabStripOwner(strip));
								}}
							>
								<button
									type="button"
									role="tab"
									id={`${uid}-tab-${tab.id}`}
									aria-selected={selected}
									aria-controls={panelId?.(tab.id)}
									// The name says every fact once, the visible words first ("RNA-001, unsaved changes, changed by Agent 1, not
									// yet viewed"); the mark and the dot are pictures of it.
									aria-label={tabName(tab)}
									aria-keyshortcuts="Delete"
									tabIndex={tab.id === stopId ? 0 : -1}
									onClick={() => onSelect(tab.id)}
									onKeyDown={(event) => onKeyDown(event, index)}
									onFocus={(event) => {
										lastFocus.current = { id: tab.id, index };
										// The whole tab (its close button too) comes into view, with room for the ring.
										event.currentTarget
											.closest<HTMLElement>("[data-tab-id]")
											?.scrollIntoView({ block: "nearest", inline: "nearest" });
									}}
									// The whole tab is the button, and its ring runs around the whole of it; the close button lies on its end.
									className="focus-inside flex min-h-(--tab-min-height) min-w-0 flex-1 items-center gap-2 rounded-md pl-[calc(var(--region-inset)-var(--row-inset))] pr-8 text-left"
								>
									<KindIcon kind={tab.kind} className="text-quiet" />
									{/* After the name in the page, before it on the screen: assistive technology reads the name first. */}
									{/* A change by anyone but an agent has no mark: the tab's name says it, and the pointer finds its words here. */}
									<span
										className="order-2 min-w-0 truncate"
										title={
											tab.unseen && !hasUnseenMark(tab.unseen.actor)
												? changedTitle(tab.unseen.actor, {
														unseen: true,
														verb: tab.unseen.verb,
													})
												: undefined
										}
									>
										{tab.name}
									</span>
									{tab.unseen && (
										<UnseenMark
											decorative
											actor={tab.unseen.actor}
											verb={tab.unseen.verb}
											className="order-1"
										/>
									)}
									{tab.pointed && (
										<HighlightBadge
											decorative
											actor={tab.pointed}
											className="order-3"
										/>
									)}
								</button>
							</ContextMenu>
							<span className="absolute right-1 inline-flex size-(--target-min)">
								<button
									type="button"
									tabIndex={-1}
									// For the pointer. A tab list holds tabs, and Delete, the tab's menu and the shell's close say the same.
									aria-hidden="true"
									data-slot="tab-close"
									aria-label={`Close ${tab.name}`}
									// The tooltip of a tab with unsaved edits: closing it always asks.
									title={tab.unsaved ? "Unsaved changes" : undefined}
									// A press does not give it focus. It is hidden from assistive technology, and a confirmation that is
									// cancelled would return focus to it: a button nobody can reach or hear.
									onMouseDown={(event) => event.preventDefault()}
									onClick={() => {
										// Focus is on the page (a press on a tab's × does not move it), and the tab goes: it goes to the tab that takes
										// its place. A tab that has focus keeps its own place.
										const active = document.activeElement;
										if (!active || active === document.body)
											lastFocus.current = { id: tab.id, index };
										onClose(closing(tab));
									}}
									className={cn(
										"group/close peer/close inline-flex size-(--target-min) shrink-0 items-center justify-center rounded-sm text-quiet hover:bg-ink-4 hover:text-chalk",
										// On the front tab, on the tab under the pointer or the ring, and where nothing hovers.
										!selected &&
											!tab.unsaved &&
											"opacity-0 group-focus-within/tab:opacity-100 group-hover/tab:opacity-100 pointer-coarse:opacity-100",
									)}
								>
									<X
										aria-hidden
										className={cn(
											"size-3.5",
											tab.unsaved &&
												"hidden group-hover/close:block group-hover/tab:block group-focus-visible/close:block",
										)}
									/>
								</button>
								{tab.unsaved && (
									// In the close button's place, as a filled dot that gives way to the ×. It is a picture with its own
									// name, outside the button (a button's children are not exposed), and it lets the pointer through.
									<span
										aria-hidden="true"
										title="Unsaved changes"
										data-slot="unsaved-dot"
										className="pointer-events-none absolute inset-0 flex items-center justify-center peer-hover/close:hidden peer-focus-visible/close:hidden group-hover/tab:hidden"
									>
										<span
											aria-hidden
											className="size-2 rounded-full bg-chalk forced-colors:bg-[color:CanvasText]"
										/>
									</span>
								)}
							</span>
						</div>
					);
				})}
				{/* The room of three tabs is there from the first frame. */}
				{status === "loading" &&
					[0, 1, 2].map((n) => (
						<div
							key={n}
							aria-hidden
							data-slot="skeleton"
							className={cn(
								"h-(--tab-min-height) w-28 shrink-0 rounded-md",
								skeleton && "animate-pulse bg-line forced-colors:invisible",
							)}
						/>
					))}
				{status === "loading" && skeleton && (
					<LoadingWord className="self-center px-2 text-sm" />
				)}
			</div>
			{/* The empty list before it is as wide as its two insets: the words start on the region's 16 px. */}
			{status === "empty" && (
				<div className="flex items-center gap-3 pr-3 text-base text-quiet">
					<p data-slot="tab-strip-empty-message" tabIndex={-1}>
						{emptyText}
					</p>
					<span data-slot="tab-strip-empty-action">{emptyAction}</span>
				</div>
			)}
			{status === "error" && (
				<div className="flex items-center gap-3 pr-3 text-base">
					<ErrorLine>{error ?? "Could not restore the tabs."}</ErrorLine>
					{onRetry && (
						<button
							type="button"
							onClick={onRetry}
							className={growingButton({ size: "sm" })}
						>
							Retry
						</button>
					)}
				</div>
			)}
			{/* The button stays while its menu is open: widening the strip, or a tab that an agent closes, must not take the menu and
			    the focus in it away. */}
			{(overflowing || listKept) && (
				<DropdownMenu
					entries={overflowEntries}
					label="All tabs"
					align="end"
					onOpenChange={(open) => {
						if (open) setListKept(true);
					}}
					onCloseAutoFocus={(event) => {
						const id = chosen.current;
						chosen.current = null;
						const list = listRef.current;
						const buttons = list ? tabButtons(list) : [];
						const chosenTab = id
							? buttons.find(
									(button) =>
										button.closest<HTMLElement>("[data-tab-id]")?.dataset
											.tabId === id,
								)
							: undefined;
						// The tabs fit now, so the button is about to go: focus is not given back to it.
						const fits = list ? list.scrollWidth <= list.clientWidth + 1 : true;
						const stays = fits
							? (buttons.find(
									(button) => button.getAttribute("aria-selected") === "true",
								) ?? buttons[0])
							: undefined;
						// Back to the list's button when nothing was chosen (Escape); to the chosen tab when something was.
						const tab = chosenTab ?? stays;
						if (tab) {
							event.preventDefault();
							focusWithRing(tab);
						}
						setListKept(false);
					}}
				>
					<button
						type="button"
						data-slot="tab-list-button"
						// A true count, the visible words first: "All 7 tabs, 3 not yet viewed". The button shows the number and the
						// chevron and no mark: "✦ 10" was read as "10 agent items" and "ten agent notifications", and before it the sparkle as an
						// "AI menu". The count of what has not been viewed is in its name, and each entry of the list has its own mark.
						aria-label={
							unseenCount > 0
								? `All ${tabs.length} tabs, ${unseenCount} not yet viewed`
								: `All ${tabs.length} tabs`
						}
						title="List all tabs"
						className="mr-1 inline-flex h-7 min-w-7 shrink-0 items-center justify-center gap-1 rounded-md px-1.5 text-sm text-quiet hover:bg-fill hover:text-chalk aria-expanded:bg-fill aria-expanded:text-chalk forced-colors:border"
					>
						<span data-slot="tab-count" className="tabular-nums">
							{tabs.length}
						</span>
						<ChevronDown aria-hidden className="size-4" />
					</button>
				</DropdownMenu>
			)}
		</div>
	);
}
