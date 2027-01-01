// biome-ignore-all lint/a11y/useSemanticElements: only the cells in sight are there, and it scrolls: they are none of a table's
// biome-ignore-all lint/a11y/useFocusableInteractive: the grid has the keyboard, and says which cell it is on
// biome-ignore-all lint/a11y/useKeyWithClickEvents: as above
// A cell of the table, and the name of a column. Each is drawn in the part of it that is in sight: what the edge of the pane would cut
// is shortened there like anything else, so that nobody takes the end of a number for the number.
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
import { cn } from "@/lib/utils";
import { type Column, foundIn, nearTo } from "./table";
import { BESIDE, NARROWEST, textOf, type WidthOf } from "./widths";

/** From where to where it lies in the pane, and what of that is in sight. */
export type Sides = { left: number; width: number; isCut: boolean };

/** About what a letter takes, in pixels. */
const LETTER = 8;
/** Less than this of a column is no place for words. */
const SEEN = 2 * BESIDE + 8;

const Found = ({
	shown,
	text,
	find,
}: {
	shown: string;
	text: string;
	find: string | undefined;
}): ReactNode =>
	find
		? foundIn(shown, text, find).map(({ from, text, isFound }) =>
				isFound ? (
					<mark key={from} className="rounded-xs bg-warning/35 text-inherit">
						{text}
					</mark>
				) : (
					text
				),
			)
		: shown;

/**
 * A place for more than a cell holds, over those on its left and then over those on its right. It covers them as a whole: what would be
 * left of a number could be taken for another one.
 */
export function over(
	{ left, width }: { left: number; width: number },
	needs: number,
	[least, most]: readonly [number, number],
	edges: readonly number[],
) {
	const end = left + width;
	const before = edges.filter((edge) => edge <= Math.min(end - needs, left));
	const from = Math.max(least, ...before);
	const until =
		end - from >= needs
			? end
			: Math.min(most, ...edges.filter((edge) => edge >= from + needs));
	return { left: from, width: until - from };
}

export function Cell({
	id,
	index,
	sides,
	pane,
	edges,
	kind,
	isCode,
	isStill,
	isTaken,
	isHere,
	isAlone,
	find,
	text,
	widthOf,
}: {
	id: string;
	index: number;
	sides: Sides;
	/** From where to where it can go. */
	pane: readonly [number, number];
	/** Where the columns that are in sight begin in the pane. */
	edges: readonly number[];
	kind: Column["kind"];
	isCode: boolean;
	/** It stays in its place while the others go by under it. */
	isStill: boolean;
	isTaken: boolean;
	/** The keyboard is on it. */
	isHere: boolean;
	/** It is all that is taken. */
	isAlone: boolean;
	find: string | undefined;
	/** As in the file, and undefined while it is on its way. */
	text: string | undefined;
	widthOf: WidthOf;
}) {
	const isNumber = kind === "number";
	const { left, width } = sides;
	let shown = text && textOf(text, kind);
	const room = width - 2 * BESIDE;
	let at = { left, width };
	let isOver = false;
	if (shown && isNumber) {
		const needs = isAlone && text ? widthOf(text) : 0;
		if (isAlone && text && (shown !== text || needs > room)) {
			// The one that somebody has taken shows all of its digits, over those beside it.
			at = over({ left, width }, widthOf(text) + 2 * BESIDE + 2, pane, edges);
			shown = text;
			isOver = true;
		}
		// Some of the digits would be another number.
		else if (widthOf(shown) > room) shown = "…";
	} else if (shown && width > SEEN)
		shown = nearTo(shown, find, Math.floor(room / LETTER));
	return (
		<div
			id={id}
			role="gridcell"
			aria-colindex={index}
			aria-selected={isTaken}
			aria-busy={text === undefined || undefined}
			className={cn(
				"absolute flex h-full items-center px-2.5",
				isNumber && "justify-end tabular-nums",
				isCode && "font-mono",
				isStill && "z-10 bg-ink",
				isOver && (isStill ? "z-20" : "z-5"),
				isOver && "bg-ink",
				isTaken &&
					"bg-select-wash forced-colors:bg-[Highlight] forced-colors:text-[HighlightText] forced-colors:forced-color-adjust-none",
				isHere &&
					(isTaken
						? "outline-1 outline-quiet -outline-offset-1 group-focus/table:outline-2 group-focus/table:outline-chalk group-focus/table:-outline-offset-2"
						: "group-focus-visible/table:outline-2 group-focus-visible/table:outline-ring group-focus-visible/table:-outline-offset-2"),
			)}
			style={at}
		>
			{width > SEEN && (
				<span className="truncate whitespace-pre">
					{shown && <Found shown={shown} text={text ?? ""} find={find} />}
				</span>
			)}
		</div>
	);
}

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
	order,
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
	/** All of the column is taken. */
	isTaken: boolean;
	/** The rows are in the order of this column. */
	order: "up" | "down" | undefined;
	onPress: (event: MouseEvent) => void;
	children: ReactNode;
}) {
	const Arrow = order === "down" ? ArrowDown : ArrowUp;
	return (
		<div
			id={id}
			role="columnheader"
			aria-label={label}
			aria-colindex={index}
			aria-sort={
				order === "up" ? "ascending" : order === "down" ? "descending" : "none"
			}
			onClick={onPress}
			className={cn(
				"group/name absolute flex h-full cursor-default items-center gap-1 bg-ink px-2.5 font-medium text-quiet hover:text-chalk",
				isNumber && "flex-row-reverse",
				(order || isTaken) && "text-chalk",
				isTaken && "bg-select-wash",
				isStill && "z-10",
				isHere &&
					"group-focus-visible/table:outline-2 group-focus-visible/table:outline-ring group-focus-visible/table:-outline-offset-2",
			)}
			style={{ left: sides.left, width: sides.width }}
		>
			{sides.width > SEEN && (
				<>
					<span className="truncate">
						<Found shown={name} text={name} find={find} />
					</span>
					{/* Under the pointer it says what a press does. */}
					<Arrow
						aria-hidden
						className={cn(
							"size-3.5 shrink-0",
							!order && "opacity-0 group-hover/name:opacity-40",
						)}
					/>
				</>
			)}
			{children}
		</div>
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
	const held = useRef<{ x: number; width: number; now: number }>(undefined);
	const [isHeld, setHeld] = useState(false);
	const goes = () => {
		const { current: at } = held;
		if (at) onWidth(Math.max(NARROWEST, Math.round(at.width + at.now - at.x)));
	};
	const goesOn = useEffectEvent(() => {
		const { current: at } = held;
		if (!at || at.now < until() - 3) return;
		at.width += FURTHER;
		goes();
	});
	useEffect(() => {
		if (!isHeld) return;
		const timer = setInterval(() => goesOn(), HELD);
		return () => clearInterval(timer);
	}, [isHeld]);
	const lets = () => {
		held.current = undefined;
		setHeld(false);
	};
	return (
		<i
			aria-hidden
			data-slot="table-edge"
			className="group/edge absolute inset-y-0 right-0 z-10 w-2 cursor-col-resize"
			onClick={(event) => event.stopPropagation()}
			onDoubleClick={onFits}
			onPointerDown={(event: PointerEvent) => {
				if (event.button !== 0) return;
				event.currentTarget.setPointerCapture(event.pointerId);
				held.current = { x: event.clientX, width, now: event.clientX };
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
					"absolute inset-y-1.5 right-0 w-0.5 rounded-full bg-quiet opacity-0 group-hover/edge:opacity-100",
					isHeld && "opacity-100",
				)}
			/>
		</i>
	);
}
