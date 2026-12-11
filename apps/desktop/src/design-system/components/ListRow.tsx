// A row of a list, and the list that gives its rows one tab stop and the arrow keys (docs/design/design-system.md, sections
// 5.3, 5.4, 6 and 8). Explorer and History will build on it. A selected row has the `--select-wash` ground and nothing else
// (`aria-selected`); the current row has a 2 px `--select` bar on the leading edge and weight 500 on the ordinary ground
// (`aria-current`); a row that is both has both. The change marker is on the trailing edge; the row is at least 28 px high.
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
import { type Actor, ActorGlyph } from "./actors";
import { KindIcon, type ResourceKind } from "./kinds";
import {
	ChangeMarker,
	type ChangeVerb,
	HighlightBadge,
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
	/** In the person's selection, which may hold many rows: the `--select-wash` ground and nothing else. */
	selected?: boolean;
	/** The one row whose resource the active tab shows: the bar on the leading edge and weight 500, on the ordinary ground. */
	current?: boolean;
	/** Another actor changed or opened it and the person has not looked: the dot before the name. */
	unseen?: { actor: Actor; verb?: ChangeVerb };
	/** An agent pointed at it: the badge after the name. */
	pointed?: Extract<Actor, { kind: "agent" }>;
	/** Changed by this actor: the marker on the trailing edge, with the actor's glyph. */
	changed?: Actor;
	/** After the name, before the marks: a control or a tag. Controls here are not in the row's name. */
	trailing?: ReactNode;
	onActivate?: () => void;
	className?: string;
};

/**
 * One row. Used inside `ListRows`, which makes it an option of a list box with a roving tab stop; Enter, Space and a
 * click activate it. Its accessible name is what it shows: the dot's words ("changed by Agent · s1, not yet viewed"), the
 * name, the meta and the badge.
 */
export function ListRow({
	id,
	name,
	kind,
	icon,
	meta,
	selected = false,
	current = false,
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
			aria-current={current ? "true" : undefined}
			tabIndex={roving ? (roving.stop === id ? 0 : -1) : 0}
			data-slot="list-row"
			data-current={current || undefined}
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
				"aria-selected:bg-select-wash",
				current && "font-medium shadow-[inset_2px_0_0_var(--select)]",
				changed && "pr-3.5",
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
					className="order-1"
				/>
			)}
			{pointed && <HighlightBadge actor={pointed} className="order-3" />}
			{meta && (
				<span className="order-4 ml-auto shrink-0 pl-2 text-2xs font-normal text-quiet">
					{meta}
				</span>
			)}
			{trailing && (
				<span className={cn("order-5 shrink-0", !meta && "ml-auto")}>
					{trailing}
				</span>
			)}
			{changed && (
				<>
					<ActorGlyph
						actor={changed}
						className={cn("order-6 size-3.5", !meta && !trailing && "ml-auto")}
					/>
					<ChangeMarker actor={changed} />
				</>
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
				{status === "loading" &&
					skeleton &&
					[0, 1, 2].map((n) => (
						<div
							key={n}
							aria-hidden
							className="h-(--row-min-height) animate-pulse rounded-sm bg-ink-3"
						/>
					))}
				{status === "empty" && (
					<div className="grid gap-2 px-3 py-2 text-sm">
						<p className="text-quiet">{emptyText}</p>
						{emptyAction}
					</div>
				)}
				{status === "error" && (
					<div className="grid gap-2 px-3 py-2 text-sm">
						<p role="alert" className="text-danger">
							{error ?? "Could not load the list."}
						</p>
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
