// The canvas's tabs (docs/design/design-system.md, sections 5.4, 6 and 8; docs/design/workspace-interaction.md, section 5):
// kind icon, unseen mark, name, and a close button that shows a filled dot while the tab has unsaved edits. One tab stop with
// the arrow keys; the strip scrolls when the tabs do not fit and lists them in a menu; a tab's own menu holds Close and the
// moves, so that nothing depends on dragging. Reordering and splitting by drag are not part of this piece.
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
import { cn } from "@/lib/utils";
import { focusAfterRemoval, focusWithRing } from "../focus";
import { type Actor, actorFillClass, actorLabel } from "./actors";
import { KindIcon, kindInfo, type ResourceKind } from "./kinds";
import { ContextMenu, DropdownMenu, type MenuEntry } from "./Menu";
import {
	type ChangeVerb,
	ErrorLine,
	HighlightBadge,
	LoadingWord,
	UnseenMark,
} from "./marks";
import { useDelayedFlag } from "./useDelayedFlag";

export type TabItem = {
	id: string;
	kind: ResourceKind;
	name: string;
	/** Edits that are not saved: the close button shows a filled dot until it is pointed at or focused. */
	unsaved?: boolean;
	/** Another actor opened or changed it and the person has not looked: the dot before the name. */
	unseen?: { actor: Actor; verb?: ChangeVerb };
	/** An agent pointed at it: the badge after the name. */
	pointed?: Extract<Actor, { kind: "agent" }>;
	/** Who opened it: the tab's menu says. */
	openedBy?: Actor;
};

export type TabStripProps = {
	/** The strip's accessible name ("Canvas tabs"). */
	label: string;
	tabs: TabItem[];
	selectedId: string | null;
	onSelect: (id: string) => void;
	onClose: (id: string) => void;
	/** The moves of the tab's menu. An entry that has no handler is not offered. */
	onCloseOthers?: (id: string) => void;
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

const tabButtons = (list: HTMLElement) =>
	Array.from(list.querySelectorAll<HTMLElement>('[role="tab"]'));

export function TabStrip({
	label,
	tabs,
	selectedId,
	onSelect,
	onClose,
	onCloseOthers,
	onSplit,
	onMoveToNewGroup,
	panelId,
	status = "ready",
	emptyText = "No tabs are open.",
	emptyAction,
	error,
	onRetry,
	className,
}: TabStripProps) {
	// Two strips can be on screen (a split canvas), and their tabs may share ids: the DOM id carries the strip's own.
	const uid = useId();
	const listRef = useRef<HTMLDivElement>(null);
	const pendingFocus = useRef<number | null>(null);
	/** After a close from a tab's menu, once the menu has gone: the place the tab had. */
	const afterMenu = useRef<number | null>(null);
	const [overflowing, setOverflowing] = useState(false);
	const [hiddenUnseen, setHiddenUnseen] = useState<Actor | null>(null);
	const skeleton = useDelayedFlag(status === "loading");
	const stopId = tabs.some((tab) => tab.id === selectedId)
		? selectedId
		: (tabs[0]?.id ?? null);

	// After a tab was closed from the strip, focus goes to the next tab, else the previous one, else the strip.
	useLayoutEffect(() => {
		const list = listRef.current;
		if (pendingFocus.current === null || !list) return;
		const index = pendingFocus.current;
		pendingFocus.current = null;
		focusAfterRemoval(tabButtons(list), index, list);
	});

	// Whether the tabs fit, and whether one that has not been looked at is out of sight.
	const measure = useCallback(() => {
		const list = listRef.current;
		if (!list) return;
		setOverflowing(list.scrollWidth > list.clientWidth + 1);
		const box = list.getBoundingClientRect();
		const hidden = Array.from(
			list.querySelectorAll<HTMLElement>("[data-unseen]"),
		).find((tab) => {
			const at = tab.getBoundingClientRect();
			return at.right > box.right + 1 || at.left < box.left - 1;
		});
		const actor = tabs.find((tab) => tab.id === hidden?.dataset.tabId)?.unseen
			?.actor;
		setHiddenUnseen(actor ?? null);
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

	const close = (id: string, index: number) => {
		pendingFocus.current = index;
		onClose(id);
	};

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
				event.preventDefault();
				return close(tabs[index].id, index);
		}
	};

	const menuFor = (tab: TabItem, index: number): MenuEntry[] => [
		{
			type: "heading",
			id: "opened",
			label: `${tab.name} · opened by ${tab.openedBy ? actorLabel(tab.openedBy) : "You"}`,
		},
		{
			id: "close",
			label: "Close",
			shortcut: "Mod+W",
			onSelect: () => {
				afterMenu.current = index;
				onClose(tab.id);
			},
		},
		...(onCloseOthers
			? [
					{
						id: "others",
						label: "Close other tabs",
						unavailable: tabs.length < 2 ? "No other tabs" : undefined,
						onSelect: () => {
							// What is left is this tab alone: focus follows it.
							afterMenu.current = 0;
							onCloseOthers(tab.id);
						},
					} satisfies MenuEntry,
				]
			: []),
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
	const overflowEntries: MenuEntry[] = tabs.map((tab) => ({
		type: "radio",
		id: tab.id,
		label: tab.name,
		icon: kindInfo[tab.kind].icon,
		checked: tab.id === selectedId,
		onSelect: () => {
			chosen.current = tab.id;
			onSelect(tab.id);
		},
		trailing: tab.unseen ? (
			<UnseenMark actor={tab.unseen.actor} verb={tab.unseen.verb} />
		) : undefined,
	}));

	return (
		<div
			data-slot="tab-strip"
			className={cn(
				"flex min-h-(--tab-min-height) min-w-0 items-stretch border-b border-line bg-ink forced-colors:[&_svg]:text-[color:CanvasText]",
				className,
			)}
		>
			<div
				ref={listRef}
				role="tablist"
				aria-label={label}
				aria-busy={status === "loading" || undefined}
				className={cn(
					"focus-room flex min-w-0 items-stretch gap-0.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
					tabs.length > 0 ? "flex-1" : "flex-none",
				)}
			>
				{tabs.map((tab, index) => {
					const selected = tab.id === selectedId;
					const entries = menuFor(tab, index);
					return (
						<div
							key={tab.id}
							data-tab-id={tab.id}
							data-unseen={tab.unseen ? "" : undefined}
							data-selected={selected || undefined}
							className={cn(
								"group/tab relative flex min-h-7 max-w-[220px] shrink-0 items-center rounded-md text-sm",
								selected
									? // The bar under the selected tab is a pseudo-element, so that forced colours can redraw it.
										"bg-ink-2 font-medium text-chalk after:absolute after:inset-x-1 after:bottom-0 after:h-[2px] after:bg-select after:content-[''] forced-colors:after:bg-[color:Highlight]"
									: "text-quiet hover:bg-ink-3 hover:text-chalk",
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
									if (at === null || !list) return;
									event.preventDefault();
									focusAfterRemoval(tabButtons(list), at, list);
								}}
							>
								<button
									type="button"
									role="tab"
									id={`${uid}-tab-${tab.id}`}
									aria-selected={selected}
									aria-controls={panelId?.(tab.id)}
									tabIndex={tab.id === stopId ? 0 : -1}
									onClick={() => onSelect(tab.id)}
									onKeyDown={(event) => onKeyDown(event, index)}
									className="flex min-h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md pl-2 pr-1 text-left"
								>
									<KindIcon kind={tab.kind} className="text-quiet" />
									{/* After the name in the page, before it on the screen: assistive technology reads the name first. */}
									<span className="order-2 min-w-0 truncate">{tab.name}</span>
									{tab.unseen && (
										<UnseenMark
											actor={tab.unseen.actor}
											verb={tab.unseen.verb}
											className="order-1"
										/>
									)}
									{tab.pointed && (
										<HighlightBadge actor={tab.pointed} className="order-3" />
									)}
								</button>
							</ContextMenu>
							<span className="relative mr-0.5 inline-flex size-6 shrink-0">
								<button
									type="button"
									tabIndex={-1}
									aria-label={`Close ${tab.name}`}
									// The tooltip of a tab with unsaved edits: closing it always asks.
									title={tab.unsaved ? "Unsaved changes" : undefined}
									onClick={() => close(tab.id, index)}
									className="group/close peer/close inline-flex size-6 shrink-0 items-center justify-center rounded-sm text-quiet hover:bg-ink-4 hover:text-chalk"
								>
									<X
										aria-hidden
										className={cn(
											"size-3",
											tab.unsaved &&
												"hidden group-hover/close:block group-hover/tab:block group-focus-visible/close:block",
										)}
									/>
								</button>
								{tab.unsaved && (
									// In the close button's place, as a filled dot that gives way to the ×. It is a picture with its own
									// name, outside the button (a button's children are not exposed), and it lets the pointer through.
									<span
										role="img"
										aria-label="Unsaved changes"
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
				{status === "loading" &&
					skeleton &&
					[0, 1, 2].map((n) => (
						<div
							key={n}
							aria-hidden
							className="h-7 w-28 shrink-0 animate-pulse rounded-md bg-ink-3 forced-colors:hidden"
						/>
					))}
				{status === "loading" && skeleton && (
					<LoadingWord className="self-center px-2 text-sm" />
				)}
			</div>
			{status === "empty" && (
				<div className="flex items-center gap-3 px-3 text-sm text-quiet">
					<p>{emptyText}</p>
					{emptyAction}
				</div>
			)}
			{status === "error" && (
				<div className="flex items-center gap-3 px-3 text-sm">
					<ErrorLine>{error ?? "Could not restore the tabs."}</ErrorLine>
					{onRetry && (
						<button
							type="button"
							onClick={onRetry}
							className="inline-flex min-h-(--control-min-height-sm) items-center rounded-md border border-line-2 bg-ink-3 px-2.5 text-xs font-medium text-chalk hover:bg-ink-4"
						>
							Retry
						</button>
					)}
				</div>
			)}
			{overflowing && (
				<DropdownMenu
					entries={overflowEntries}
					label="All tabs"
					align="end"
					onCloseAutoFocus={(event) => {
						const id = chosen.current;
						chosen.current = null;
						const list = listRef.current;
						const tab =
							id && list
								? tabButtons(list).find(
										(button) =>
											button.closest<HTMLElement>("[data-tab-id]")?.dataset
												.tabId === id,
									)
								: undefined;
						// Back to the list's button when nothing was chosen (Escape); to the chosen tab when something was.
						if (tab) {
							event.preventDefault();
							focusWithRing(tab);
						}
					}}
				>
					<button
						type="button"
						aria-label="List all tabs"
						className="relative m-0.5 inline-flex size-7 shrink-0 items-center justify-center self-center rounded-md text-quiet hover:bg-ink-3 hover:text-chalk"
					>
						<ChevronDown aria-hidden className="size-4" />
						{hiddenUnseen && (
							<span
								role="img"
								aria-label="a tab in the list has not been looked at"
								className={cn(
									"absolute right-1 top-1 size-[6px] rounded-full",
									actorFillClass(hiddenUnseen),
									"forced-colors:bg-[color:CanvasText]",
								)}
							/>
						)}
					</button>
				</DropdownMenu>
			)}
		</div>
	);
}
