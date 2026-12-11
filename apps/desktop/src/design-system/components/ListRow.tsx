// A row of a list, and the list that gives its rows one tab stop and the arrow keys (docs/design/design-system.md, sections
// 5.3, 5.4, 6 and 8). Explorer and History will build on it. A selected row (`aria-selected`) has the `--select-wash` ground
// and a 2 px `--select` bar on the leading edge at the row's full height, so that neighbouring selected rows read as one bar.
// The row whose resource the front tab shows (`aria-current`) carries the words "in view" after its name, in `--quiet`: no bar
// and no heavier weight, because readers took a short bar for a glitch and bold for "unread". A row that is both has the
// selected look and the words. The bar is a pseudo-element, not a shadow, and takes the system colour Highlight under forced
// colours, where a shadow and a background would be dropped. A change that has not been looked at shows as the unseen dot
// before the name and the actor's glyph at the end, and nothing on the trailing edge. The row is at least 28 px high.
import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { cn } from "@/lib/utils";
import { focusAfterRemoval, focusWithRing } from "../focus";
import type { Actor } from "./actors";
import { KindIcon, type ResourceKind } from "./kinds";
import {
	ChangeGlyph,
	type ChangeVerb,
	ErrorLine,
	HighlightBadge,
	LoadingWord,
	UnseenDot,
} from "./marks";
import { useDelayedFlag } from "./useDelayedFlag";

type Roving = {
	/** The row that has the list's one tab stop. */
	stop: string | null;
	setStop: (id: string) => void;
};

const RovingContext = createContext<Roving | null>(null);

export type ListRowProps = {
	/** Unique in its list. */
	id: string;
	name: string;
	kind?: ResourceKind;
	/** A glyph that is not a kind's (a folder that opens). 16 px. */
	icon?: ReactNode;
	/** A second, quieter word after the name: a version, a count. */
	meta?: string;
	/** In the person's selection, which may hold many rows: the wash and the full-height bar on the leading edge. */
	selected?: boolean;
	/** The one row whose resource the front tab shows: the words "in view" after its name. No bar, no weight. */
	inView?: boolean;
	/** Another actor changed or opened it and the person has not looked: the dot before the name. */
	unseen?: { actor: Actor; verb?: ChangeVerb };
	/** An agent pointed at it: the badge after the name. */
	pointed?: Extract<Actor, { kind: "agent" }>;
	/** Changed by this actor: its glyph at the end of the row, named "Changed by Agent 1 · not yet viewed" while `unseen` shows. */
	changed?: Actor;
	/** After the name, before the marks: a control or a tag. Controls here are not in the row's name. */
	trailing?: ReactNode;
	onActivate?: () => void;
	className?: string;
};

/**
 * One row. Used inside `ListRows`, which makes it an option of a list box with a roving tab stop; Enter, Space and a
 * click activate it. Its accessible name is what it shows: the name, "in view", the badge, the meta and the glyph's words
 * ("Changed by Agent 1 · not yet viewed"); a dot beside such a glyph is not announced twice.
 */
export function ListRow({
	id,
	name,
	kind,
	icon,
	meta,
	selected = false,
	inView = false,
	unseen,
	pointed,
	changed,
	trailing,
	onActivate,
	className,
}: ListRowProps) {
	const roving = useContext(RovingContext);
	return (
		<div
			role="option"
			id={id}
			aria-selected={selected}
			aria-current={inView ? "true" : undefined}
			tabIndex={roving ? (roving.stop === id ? 0 : -1) : 0}
			data-slot="list-row"
			data-in-view={inView || undefined}
			onClick={onActivate}
			onKeyDown={(event) => {
				if (event.target !== event.currentTarget) return;
				if (event.key === "Enter" || event.key === " ") {
					event.preventDefault();
					onActivate?.();
				}
			}}
			onFocus={() => roving?.setStop(id)}
			className={cn(
				"relative flex min-h-(--row-min-height) cursor-default select-none items-center gap-2 rounded-sm pl-3 pr-1.5 text-sm text-chalk",
				"[&:not([aria-selected=true])]:hover:bg-ink-3",
				"aria-selected:rounded-l-none aria-selected:bg-select-wash",
				// The leading bar of a selected row, at the row's full height with square ends.
				"aria-selected:before:absolute aria-selected:before:inset-y-0 aria-selected:before:left-0 aria-selected:before:w-[2px] aria-selected:before:bg-select aria-selected:before:content-['']",
				"forced-colors:aria-selected:before:bg-[color:Highlight]",
				className,
			)}
		>
			{kind ? <KindIcon kind={kind} className="text-quiet" /> : icon}
			{/* After the name in the page, before it on the screen: assistive technology reads the name first. */}
			<span className="order-2 min-w-0 truncate">{name}</span>
			{unseen && (
				<UnseenDot
					actor={unseen.actor}
					verb={unseen.verb}
					named={!changed}
					className="order-1"
				/>
			)}
			{inView && (
				<span
					data-slot="in-view"
					className="order-3 shrink-0 text-xs font-normal text-quiet"
				>
					in view
				</span>
			)}
			{pointed && <HighlightBadge actor={pointed} className="order-4" />}
			{meta && (
				<span className="order-5 ml-auto shrink-0 pl-2 text-2xs font-normal tabular-nums text-quiet">
					{meta}
				</span>
			)}
			{trailing && (
				<span className={cn("order-6 shrink-0", !meta && "ml-auto")}>
					{trailing}
				</span>
			)}
			{changed && (
				<ChangeGlyph
					actor={changed}
					unseen={Boolean(unseen)}
					verb={unseen?.verb}
					className={cn("order-7", !meta && !trailing && "ml-auto")}
				/>
			)}
		</div>
	);
}

export type ListRowsStatus = "ready" | "loading" | "empty" | "error";

export type ListRowsProps = {
	/** The list's accessible name ("Explorer", "Open resources"). */
	label: string;
	children?: ReactNode;
	multiselectable?: boolean;
	/** Delete on a row asks for its removal. The host removes it; focus then goes to the next row, else the previous, else the list. */
	onRemove?: (id: string) => void;
	/** Where focus lands when the last row goes: the list's owner (a heading). Defaults to the list itself. */
	owner?: React.RefObject<HTMLElement | null>;
	status?: ListRowsStatus;
	/** The empty state: one sentence and the action that fills it. */
	emptyText?: string;
	emptyAction?: ReactNode;
	/** What failed, in the service's words. */
	error?: string;
	onRetry?: () => void;
	className?: string;
};

const rowsOf = (list: HTMLElement) =>
	Array.from(list.querySelectorAll<HTMLElement>('[role="option"]'));

/** A list box of `ListRow`s: one tab stop, the arrow keys, Home and End, Enter and Space, and Delete where it applies. */
export function ListRows({
	label,
	children,
	multiselectable,
	onRemove,
	owner,
	status = "ready",
	emptyText = "Nothing here yet.",
	emptyAction,
	error,
	onRetry,
	className,
}: ListRowsProps) {
	const listRef = useRef<HTMLDivElement>(null);
	const [stop, setStop] = useState<string | null>(null);
	const removed = useRef<number | null>(null);
	const skeleton = useDelayedFlag(status === "loading");

	// The row after one that was removed takes focus once the host has rendered without it.
	useLayoutEffect(() => {
		const list = listRef.current;
		if (!list) return;
		const rows = rowsOf(list);
		if (removed.current !== null) {
			const index = removed.current;
			removed.current = null;
			const target = owner?.current ?? list;
			const landed = focusAfterRemoval(rows, index, target);
			const landedId = landed.getAttribute("id");
			if (landed.getAttribute("role") === "option" && landedId)
				return setStop(landedId);
		}
		// The list always has one tab stop: the row that had it, else the current or selected row, else the first.
		if (rows.some((row) => row.id === stop)) return;
		const first =
			rows.find((row) => row.getAttribute("aria-current") === "true") ??
			rows.find((row) => row.getAttribute("aria-selected") === "true") ??
			rows[0];
		setStop(first?.id ?? null);
	});

	const onKeyDown = useCallback(
		(event: React.KeyboardEvent<HTMLDivElement>) => {
			const list = listRef.current;
			const row = (event.target as HTMLElement).closest<HTMLElement>(
				'[role="option"]',
			);
			if (!list || !row) return;
			const rows = rowsOf(list);
			const at = rows.indexOf(row);
			const move = (to: number) => {
				event.preventDefault();
				const next = rows[(to + rows.length) % rows.length];
				if (next) focusWithRing(next);
			};
			switch (event.key) {
				case "ArrowDown":
					return move(at + 1);
				case "ArrowUp":
					return move(at - 1);
				case "Home":
					return move(0);
				case "End":
					return move(rows.length - 1);
				case "Delete":
					if (!onRemove) return;
					event.preventDefault();
					removed.current = at;
					onRemove(row.id);
					return;
			}
		},
		[onRemove],
	);

	// One container for every state, so that the list's owner outlives its last row and can take focus.
	const ready = status === "ready";
	const roleProps = ready
		? {
				role: "listbox",
				"aria-label": label,
				"aria-multiselectable": multiselectable || undefined,
			}
		: {
				role: "group",
				"aria-label": label,
				"aria-busy": status === "loading" || undefined,
			};
	return (
		<RovingContext.Provider value={{ stop, setStop }}>
			{/* biome-ignore lint/a11y/noStaticElementInteractions: the list box handles the arrow keys of its options */}
			<div
				ref={listRef}
				{...roleProps}
				onKeyDown={onKeyDown}
				className={cn(ready ? "grid gap-px" : "grid gap-0.5", className)}
			>
				{ready && children}
				{status === "loading" && skeleton && (
					<>
						{[0, 1, 2].map((n) => (
							<div
								key={n}
								aria-hidden
								className="h-(--row-min-height) animate-pulse rounded-sm bg-ink-3 forced-colors:hidden"
							/>
						))}
						<LoadingWord className="px-3 py-2 text-sm" />
					</>
				)}
				{status === "empty" && (
					<div className="grid gap-2 px-3 py-2 text-sm">
						<p className="text-quiet">{emptyText}</p>
						{emptyAction}
					</div>
				)}
				{status === "error" && (
					<div className="grid gap-2 px-3 py-2 text-sm">
						<ErrorLine>{error ?? "Could not load the list."}</ErrorLine>
						{onRetry && (
							<button
								type="button"
								onClick={onRetry}
								className="inline-flex min-h-(--control-min-height-sm) w-fit items-center rounded-md border border-line-2 bg-ink-3 px-2.5 text-xs font-medium text-chalk hover:bg-ink-4"
							>
								Retry
							</button>
						)}
					</div>
				)}
			</div>
		</RovingContext.Provider>
	);
}
