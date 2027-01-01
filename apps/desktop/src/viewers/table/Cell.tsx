// biome-ignore-all lint/a11y/useSemanticElements: only the cells in sight are there, and it scrolls: they are none of a table's
// biome-ignore-all lint/a11y/useFocusableInteractive: the grid has the keyboard, and says which cell it is on
// biome-ignore-all lint/a11y/useKeyWithClickEvents: as above
// A cell of the table, and the name of a column. Each is drawn in the part of it that is in sight: what the edge of the pane would cut
// is shortened there like anything else, so that nobody takes the beginning of a number for the number.
import { ArrowDown, ArrowUp } from "lucide-react";
import {
	type MouseEvent,
	type PointerEvent,
	type ReactNode,
	useEffect,
	useEffectEvent,
	useRef,
	useState,
} from "react";
import { isCut, Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import {
	type Column,
	isFound,
	nearTo,
	oneLine,
	pieces,
	type TablePage,
} from "./table";
import { BESIDE, NARROWEST, textOf, type WidthOf } from "./widths";

/** From where to where it lies in the pane, as far as that is in sight. */
export type Sides = {
	left: number;
	width: number;
	/** The edge of the pane, or the column that stays, cuts it there. */
	isCutLeft: boolean;
	isCutRight: boolean;
};
/** What is taken has one line round it, which each cell draws where it ends. */
export type Ends = {
	top: boolean;
	right: boolean;
	bottom: boolean;
	left: boolean;
};

/** Less than this of a column is no place for words: a letter and "…". */
const SEEN = 2 * BESIDE + 24;
/** The sign of the order takes this too. */
const SIGN = 18;

/** What is shown of a cell, with what was looked for marked. */
export function Marked({
	shown,
	text,
	kind,
	find,
	decimal,
}: {
	shown: string;
	/** As in the file. */
	text: string;
	kind: Column["kind"];
	find: string | undefined;
	decimal?: TablePage["decimal"];
}): ReactNode {
	if (!find) return shown;
	const all = pieces(shown, find);
	// A number can be what somebody typed, rounded, and show other digits.
	if (
		kind === "number" &&
		!all.some(({ isFound }) => isFound) &&
		isFound(text, kind, find, decimal)
	)
		return <Mark>{shown}</Mark>;
	return all.map(({ from, text, isFound }) =>
		isFound ? <Mark key={from}>{text}</Mark> : text,
	);
}
const Mark = ({ children }: { children: string }) => (
	<mark className="rounded-xs bg-warning/35 text-inherit forced-colors:bg-[Mark] forced-colors:text-[MarkText] forced-colors:forced-color-adjust-none">
		{children}
	</mark>
);

const Line = ({ top, right, bottom, left }: Ends) =>
	(top || right || bottom || left) && (
		<i
			aria-hidden
			data-slot="table-line"
			className={cn(
				"pointer-events-none absolute inset-x-0 top-0 -bottom-px border-chalk/70 forced-colors:border-[CanvasText]",
				top && "border-t",
				right && "border-r",
				bottom && "border-b",
				left && "border-l",
			)}
		/>
	);

const TAKEN =
	"bg-select-wash forced-colors:bg-[Highlight] forced-colors:text-[HighlightText] forced-colors:forced-color-adjust-none";

export function Cell({
	id,
	index,
	sides: { left, width },
	kind,
	isCode,
	isStill,
	isTaken,
	ends,
	isHere,
	find,
	decimal,
	text,
	widthOf,
}: {
	id: string;
	index: number;
	sides: Sides;
	kind: Column["kind"];
	isCode: boolean;
	/** It stays in its place while the others go by under it. */
	isStill: boolean;
	isTaken: boolean;
	/** Undefined for a cell that is taken alone. */
	ends: Ends | undefined;
	/** The keyboard is on it. */
	isHere: boolean;
	find: string | undefined;
	decimal: TablePage["decimal"];
	/** As in the file, and undefined while it is on its way. */
	text: string | undefined;
	widthOf: WidthOf;
}) {
	const isNumber = kind === "number";
	const whole = text && textOf(text, kind);
	const room = width - 2 * BESIDE;
	// Some of the digits would be another number.
	const hasRoom = !isNumber || !whole || widthOf(whole, "number") <= room;
	const shown =
		whole && !isNumber
			? nearTo(whole, find, room, (text) =>
					widthOf(text, isCode ? "code" : "text"),
				)
			: hasRoom
				? whole
				: "…";
	return (
		<div
			id={id}
			role="gridcell"
			aria-colindex={index}
			aria-selected={isTaken}
			aria-busy={text === undefined || undefined}
			// Who listens has no edge of the pane that cuts it.
			aria-label={
				whole && (shown !== whole || width <= SEEN) ? whole : undefined
			}
			className={cn(
				"absolute flex h-full items-center px-2.5",
				isNumber && "justify-end tabular-nums",
				isCode && "font-mono",
				isStill && "z-10 bg-ink",
				isTaken && TAKEN,
				isHere &&
					(isTaken
						? "outline-1 outline-quiet -outline-offset-1 group-focus/table:outline-2 group-focus/table:outline-chalk group-focus/table:-outline-offset-2"
						: // It is not copied: nothing of it is filled.
							"group-focus/table:outline-1 group-focus/table:outline-dashed group-focus/table:outline-quiet group-focus/table:-outline-offset-1 group-focus-visible/table:outline-2 group-focus-visible/table:outline-ring group-focus-visible/table:-outline-offset-2"),
			)}
			style={{ left, width }}
		>
			{ends && <Line {...ends} />}
			{width > SEEN &&
				(text === undefined ? (
					<i
						aria-hidden
						data-slot="table-late"
						className={cn(
							"h-2 max-w-full animate-late rounded-full bg-fill",
							isNumber ? "w-10" : "w-2/3",
						)}
					/>
				) : (
					<span className="truncate whitespace-pre">
						{shown && (
							<Marked
								shown={shown}
								text={text}
								kind={kind}
								find={find}
								decimal={decimal}
							/>
						)}
					</span>
				))}
		</div>
	);
}

/** Not all of it is there, or nothing of it where a letter has no room. */
export const isNameShort = (name: HTMLElement) =>
	isCut(name) || !name.querySelector("[data-name]");
export function Name({
	id,
	index,
	sides,
	name,
	label,
	find,
	isNumber,
	isStill,
	isHere,
	isTaken,
	ends,
	order,
	isAsked,
	onPress,
	children,
}: {
	id: string;
	index: number;
	sides: Sides;
	/** As in the file: nothing where it has none. */
	name: string;
	/** What it is called for assistive technology. */
	label: string;
	find: string | undefined;
	isNumber: boolean;
	isStill: boolean;
	isHere: boolean;
	/** It is copied with what is taken. */
	isTaken: boolean;
	ends: Ends | undefined;
	/** The rows are in the order of this column. */
	order: "up" | "down" | undefined;
	/** Or they will be, once they are here. */
	isAsked: boolean;
	onPress: (event: MouseEvent) => void;
	children: ReactNode;
}) {
	const Arrow = order === "down" ? ArrowDown : ArrowUp;
	const isSorted = order && !isAsked;
	return (
		<Tooltip content={name} when={isNameShort}>
			<div
				id={id}
				role="columnheader"
				aria-label={label}
				aria-colindex={index}
				// It is called what it is, also where its tip says so.
				aria-describedby={undefined}
				aria-sort={
					!isSorted ? "none" : order === "up" ? "ascending" : "descending"
				}
				aria-selected={isTaken || undefined}
				onClick={onPress}
				className={cn(
					"group/name absolute flex h-full cursor-default items-center gap-1 bg-ink px-2.5 font-medium text-quiet hover:text-chalk",
					isNumber && "flex-row-reverse",
					(isSorted || isTaken) && "text-chalk",
					isStill && "z-10",
					isTaken && TAKEN,
					isHere &&
						"group-focus-visible/table:outline-2 group-focus-visible/table:outline-ring group-focus-visible/table:-outline-offset-2",
				)}
				style={{ left: sides.left, width: sides.width }}
			>
				{ends && <Line {...ends} />}
				{sides.width > SEEN + SIGN && (
					<>
						<span data-name className="truncate whitespace-pre">
							<Marked
								shown={oneLine(name)}
								text={name}
								kind="text"
								find={find}
							/>
						</span>
						{/* Under the pointer it says what a press does. */}
						<Arrow
							aria-hidden
							className={cn(
								"size-3.5 shrink-0",
								!isSorted && "opacity-0 group-hover/name:opacity-40",
								order && isAsked && "opacity-40",
							)}
						/>
					</>
				)}
				{children}
			</div>
		</Tooltip>
	);
}

/** So often a column goes on getting wider while its edge is held at the edge of the pane, in ms, and so far each time, in pixels. */
const HELD = 30;
const FURTHER = 10;

/** The line between two names: it is drawn to where the column is to end, and a double press fits the column to its words. */
export function Edge({
	width,
	until,
	onWidth,
	onFits,
}: {
	width: number;
	/** Where the pane ends, for the pointer. */
	until: () => number;
	onWidth: (width: number) => void;
	onFits: () => void;
}) {
	const held = useRef<{ x: number; was: number; more: number; now: number }>(
		undefined,
	);
	const [isHeld, setHeld] = useState(false);
	const goes = () => {
		const { current: at } = held;
		if (at)
			onWidth(
				Math.max(NARROWEST, Math.round(at.was + at.more + at.now - at.x)),
			);
	};
	const goesOn = useEffectEvent(() => {
		const { current: at } = held;
		if (!at || at.now < until() - 3) return;
		at.more += FURTHER;
		goes();
	});
	const lets = () => {
		held.current = undefined;
		setHeld(false);
	};
	const givesUp = useEffectEvent((event: KeyboardEvent) => {
		if (event.key !== "Escape" || !held.current) return;
		event.stopPropagation();
		event.preventDefault();
		onWidth(held.current.was);
		lets();
	});
	useEffect(() => {
		if (!isHeld) return;
		const timer = setInterval(() => goesOn(), HELD);
		const onKey = (event: KeyboardEvent) => givesUp(event);
		window.addEventListener("keydown", onKey, true);
		return () => {
			clearInterval(timer);
			window.removeEventListener("keydown", onKey, true);
		};
	}, [isHeld]);
	return (
		<i
			aria-hidden
			data-slot="table-edge"
			className="group/edge absolute inset-y-0 -right-1 z-10 flex w-2.5 cursor-col-resize justify-center"
			onClick={(event) => event.stopPropagation()}
			onDoubleClick={onFits}
			onPointerDown={(event: PointerEvent) => {
				if (event.button !== 0) return;
				event.currentTarget.setPointerCapture(event.pointerId);
				const { clientX: x } = event;
				held.current = { x, was: width, more: 0, now: x };
				setHeld(true);
			}}
			onPointerMove={({ clientX }) => {
				if (!held.current) return;
				held.current.now = clientX;
				goes();
			}}
			onPointerUp={lets}
			onPointerCancel={lets}
		>
			<b
				className={cn(
					"my-1.5 w-0.5 rounded-full bg-quiet opacity-0 group-hover/edge:opacity-100",
					isHeld && "opacity-100",
				)}
			/>
		</i>
	);
}
