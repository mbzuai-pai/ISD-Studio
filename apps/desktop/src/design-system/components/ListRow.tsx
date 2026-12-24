// A row of a list, and the list that gives its rows one tab stop and the arrow keys (docs/design/design-system.md, sections
// 5.3, 5.4, 6 and 8). Explorer and History will build on it. A selected row (`aria-selected`) has the `--select-wash` ground
// and a 2 px `--select` bar on the leading edge at the row's full height, so that neighbouring selected rows read as one bar.
// The row whose resource the front tab shows (`aria-current`) carries the words "in view" after its name, in `--quiet`: no bar
// and no heavier weight, because readers took a short bar for a glitch and bold for "unread". A row that is both has the
// selected look and the words. The bar is a pseudo-element, not a shadow, and takes the system colour Highlight under forced
// colours, where a shadow and a background would be dropped. A change that has not been looked at shows as the unseen mark
// before the name (the sparkle, for an agent only; anyone else's change has no mark) and one quiet word after it, in the
// place and the style of "in view": "changed", "opened", or "new" for what an agent made (readers guessed at the mark alone).
// A row in view has neither: it is being looked at, so nothing on it is unseen, whatever the host passes. The row is at least
// 28 px high.
import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useId,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { cn } from "@/lib/utils";
import { focusAfterRemoval, focusWithRing } from "../focus";
import { removeKey } from "../shortcuts";
import type { ShownActor } from "./actors";
import { KindIcon, type ShownKind } from "./kinds";
import {
	type ChangeVerb,
	ErrorLine,
	HighlightBadge,
	LoadingWord,
	pointsHere,
	UnseenMark,
	unseenName,
	unseenWord,
} from "./marks";
import { useDelayedFlag } from "./useDelayedFlag";

type Roving = {
	/** The row that has the list's one tab stop: its `data-row-id`. */
	stop: string | null;
	setStop: (id: string) => void;
	/** A prefix of this list's own, so that the same resource in two lists (Explorer and History) has two DOM ids. */
	prefix: string;
};

const RovingContext = createContext<Roving | null>(null);

export type ListRowProps = {
	/** Unique in its list. The DOM id is this one behind a prefix of the list's own, and `data-row-id` holds it as it is. */
	id: string;
	name: string;
	kind?: ShownKind;
	/** A glyph that is not a kind's (a folder that opens). 16 px. */
	icon?: ReactNode;
	/** A second, quieter word after the name: a version, a count. */
	meta?: string;
	/** In the person's selection, which may hold many rows: the wash and the full-height bar on the leading edge. */
	selected?: boolean;
	/** The one row whose resource the front tab shows: the words "in view" after its name. No bar, no weight. */
	inView?: boolean;
	/**
	 * Another actor changed, opened or created it and the person has not looked: the unseen mark before the name and its word
	 * after ("changed", "opened", "new"). Not drawn for the row in view: the viewer says what changed in it.
	 */
	unseen?: { actor: ShownActor; verb?: ChangeVerb };
	/** An agent pointed at it: the badge after the name ("Agent 1 points here"). */
	pointed?: Extract<ShownActor, { kind: "agent" }>;
	/**
	 * After the name and the meta: a tag or a count, as text. Not interactive: an option's children are presentational, so a
	 * control here is not exposed and would be a second tab stop in every row. A row's actions go in its context menu; a row
	 * that needs a control belongs in a `grid` or a `treegrid`, not in this list box.
	 */
	trailing?: string | number;
	onActivate?: () => void;
	className?: string;
};

/** "v4" is "version 4" when it is spoken; any other meta is read as it is written. */
const metaWords = (meta: string) =>
	/^v\d+$/i.test(meta) ? `version ${meta.slice(1)}` : meta;

/**
 * One row. Used inside `ListRows`, which makes it an option of a list box with a roving tab stop; Enter, Space and a
 * click activate it. Its accessible name says what it shows, the visible words first and each fact once, and the marks are
 * pictures of the words in it: "Figure-2, changed by Agent 1, not yet viewed, version 4", "Figure-3, new, created by Agent 1,
 * not yet viewed, version 1", "Figure-2, in view, version 4".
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
	trailing,
	onActivate,
	className,
}: ListRowProps) {
	const roving = useContext(RovingContext);
	const ownPrefix = useId();
	// A count of 0 is a count: it is drawn and named, and only an absent or an empty trailing is not.
	const hasTrailing = trailing !== undefined && trailing !== "";
	// What is on the row is in its name, in the order it is read, and each fact once: the row in view has no unseen mark.
	const mark = inView ? undefined : unseen;
	const word = mark ? unseenWord(mark.verb) : null;
	const markName = mark ? unseenName(mark.actor, mark.verb) : null;
	const words = [
		name,
		inView ? "in view" : null,
		// The visible word first when it is not the start of the sentence ("new, created by Agent 1, not yet viewed").
		word && markName && !markName.startsWith(word)
			? `${word}, ${markName}`
			: markName,
		pointed ? pointsHere(pointed) : null,
		meta ? metaWords(meta) : null,
		hasTrailing ? String(trailing) : null,
	]
		.filter((word) => word !== null && word !== "")
		.join(", ");
	return (
		<div
			role="option"
			aria-label={words}
			id={`${roving?.prefix ?? ownPrefix}-${id}`}
			data-row-id={id}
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
				// The row runs to both edges of its region, square, so that the wash and the bar do; what stands in it keeps the inset.
				"focus-inside relative flex min-h-(--row-min-height) cursor-default select-none items-center gap-2 px-(--region-inset) text-sm text-chalk",
				"[&:not([aria-selected=true])]:hover:bg-ink-3",
				"aria-selected:bg-select-wash",
				// The leading bar of a selected row, at the row's full height with square ends.
				"aria-selected:before:absolute aria-selected:before:inset-y-0 aria-selected:before:left-0 aria-selected:before:w-[2px] aria-selected:before:bg-select aria-selected:before:content-['']",
				"forced-colors:aria-selected:before:bg-[color:Highlight]",
				// The ring runs inside the row's edge and over the bar: under focus the bar is as much wider, so that both show.
				"aria-selected:focus-visible:before:w-[4px] aria-selected:[&[data-focus-moved]:focus]:before:w-[4px]",
				className,
			)}
		>
			{kind ? <KindIcon kind={kind} className="text-quiet" /> : icon}
			{/* After the mark on the screen, first in the page: assistive technology reads the name first. */}
			<span className="order-2 min-w-0 truncate">{name}</span>
			{inView && (
				<span
					data-slot="in-view"
					className="order-3 shrink-0 text-xs font-normal text-quiet"
				>
					in view
				</span>
			)}
			{word && (
				<span
					data-slot="unseen-word"
					className="order-3 shrink-0 text-xs font-normal text-quiet"
				>
					{word}
				</span>
			)}
			{pointed && (
				<HighlightBadge decorative actor={pointed} className="order-4" />
			)}
			{meta && (
				<span className="order-5 ml-auto shrink-0 pl-2 text-2xs font-normal tabular-nums text-quiet">
					{meta}
				</span>
			)}
			{hasTrailing && (
				<span className={cn("order-6 shrink-0", !meta && "ml-auto")}>
					{trailing}
				</span>
			)}
			{/* Last in the page, first on the screen: the name reads the visible words first and the mark's words after them. */}
			{mark && (
				<UnseenMark
					decorative
					actor={mark.actor}
					verb={mark.verb}
					className="order-1"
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
	/**
	 * Delete on a row (and Command+Backspace on macOS) asks for its removal, once however long the key is held. It only asks: the
	 * host decides, and removing an artifact goes through `ConfirmDialog`. When the focused row goes, whoever removes it, focus
	 * goes to the next row, else the previous, else the list's owner.
	 */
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
	const prefix = useId();
	const [stop, setStop] = useState<string | null>(null);
	/** The row that last had focus, and the place it had: what to do when it goes, whoever removed it. */
	const lastFocus = useRef<{ id: string; index: number } | null>(null);
	const skeleton = useDelayedFlag(status === "loading");

	useLayoutEffect(() => {
		const list = listRef.current;
		if (!list) return;
		const rows = rowsOf(list);
		const ids = rows.map((row) => row.dataset.rowId);
		// The focused row went away, whether by Delete, by the host, or by anyone else, and focus has fallen to the page: it
		// goes to the next row, else the previous one, else the list's owner. It never falls to the page.
		const last = lastFocus.current;
		if (last && !ids.includes(last.id)) {
			lastFocus.current = null;
			const active = document.activeElement;
			if (!active || active === document.body || list.contains(active)) {
				const landed = focusAfterRemoval(
					rows,
					last.index,
					owner?.current ?? list,
				);
				const landedId = landed.dataset.rowId;
				if (landed.getAttribute("role") === "option" && landedId)
					return setStop(landedId);
			}
		}
		// The list always has one tab stop: the row that had it, else the selected row, else the row in view, else the first.
		if (stop !== null && ids.includes(stop)) return;
		const first =
			rows.find((row) => row.getAttribute("aria-selected") === "true") ??
			rows.find((row) => row.getAttribute("aria-current") === "true") ??
			rows[0];
		setStop(first?.dataset.rowId ?? null);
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
			}
			// Delete (and on macOS Command+Backspace) asks the host to remove the row; a held key asks once.
			if (removeKey(event.nativeEvent)) {
				if (!onRemove) return;
				event.preventDefault();
				if (event.repeat) return;
				onRemove(row.dataset.rowId ?? row.id);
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
		<RovingContext.Provider value={{ stop, setStop, prefix }}>
			{/* biome-ignore lint/a11y/noStaticElementInteractions: the list box handles the arrow keys of its options */}
			<div
				ref={listRef}
				{...roleProps}
				onKeyDown={onKeyDown}
				onFocus={(event) => {
					const list = listRef.current;
					const row = (event.target as HTMLElement).closest<HTMLElement>(
						'[role="option"]',
					);
					if (list && row?.dataset.rowId)
						lastFocus.current = {
							id: row.dataset.rowId,
							index: rowsOf(list).indexOf(row),
						};
				}}
				onBlur={(event) => {
					// Focus that went on to something outside the list is not a focused row that went away.
					const to = event.relatedTarget as Node | null;
					if (to && !listRef.current?.contains(to)) lastFocus.current = null;
				}}
				className={cn(
					// One column that can be narrower than its widest row, whose name then shortens: the default column is as wide
					// as the row would be unshortened, and a row that is wider than its place runs out of it.
					"relative grid-cols-[minmax(0,1fr)]",
					ready ? "grid gap-px" : "grid gap-0.5",
					className,
				)}
			>
				{ready && children}
				{/* Three rows of room from the first frame, so that what follows does not move when the skeleton comes after 200 ms. */}
				{status === "loading" && (
					<>
						{[0, 1, 2].map((n) => (
							<div
								key={n}
								aria-hidden
								data-slot="skeleton"
								className={cn(
									"mx-(--region-inset) h-(--row-min-height) rounded-sm",
									// Under forced colours the box keeps its room and is not drawn; the word stands for it.
									skeleton && "animate-pulse bg-line forced-colors:invisible",
								)}
							/>
						))}
						{skeleton && (
							<LoadingWord className="absolute left-0 top-0 h-(--row-min-height) items-center px-(--region-inset) text-sm forced-colors:flex" />
						)}
					</>
				)}
				{status === "empty" && (
					<div className="grid gap-2 px-(--region-inset) py-2 text-sm">
						<p className="text-quiet">{emptyText}</p>
						{emptyAction}
					</div>
				)}
				{status === "error" && (
					<div className="grid gap-2 px-(--region-inset) py-2 text-sm">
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
