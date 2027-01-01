// A record along a line: its sequence, its stems and loops and what was measured at each base, one below the other
// (docs/design/workspace-interaction.md, section 13). A drag selects along it, as in every view that shows a line.
import { ChevronDown, ChevronUp, Minus, Plus } from "lucide-react";
import {
	type KeyboardEvent,
	memo,
	type PointerEvent,
	type RefObject,
	useEffect,
	useEffectEvent,
	useId,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { cn } from "@/lib/utils";
import type { Range, StructureElement } from "../structure/elements";
import { PAN, STEP } from "../structure/Moves";
import {
	endsOf,
	type Painted,
	type Track,
	usePaint,
	valueAt,
} from "../structure/paint";
import { everything, pressed } from "../structure/pickKeys";
import { usePointing } from "../structure/pointing";
import { factsOf, partAt, type Structured, valueText } from "../structure/say";
import {
	type Picked,
	picked as pickedAlone,
	stretchedTo,
	taken,
	toggled,
	toggledParts,
} from "../structure/selection";
import { Tool } from "../structure/Tool";
import { useWheel } from "../wheel";
import {
	type Along,
	allOf,
	atSize,
	begun,
	type Column,
	columnsOf,
	EDGE,
	goneTo,
	isPartly,
	LETTERS,
	leftOf,
	moved,
	peakOf,
	positionAt,
	type Room,
	showing,
	ticksOf,
	zoomed,
} from "./along";
import { Strip } from "./Strip";

/** A pointer that moves less than this has clicked. */
const CLICK = 4;
/** So often a run goes on while the pointer is held at the edge of the pane, in ms. */
const HELD = 60;

/** Left of the first base the names of the tracks stand, and the buttons; a base at either end is not cut off by the edge. */
const leftFor = (pane: number) => (pane >= 480 ? 156 : 124);
const RIGHT = 14;
/** Each press of a button or a key. */
const ZOOM = 1.5;
/** From the top, in pixels. */
const TOP = 6;
const STRIP = 18;
/** Under the last one. */
const END = 8;
const RULER = 18;
const SEQUENCE = 18;
const PARTS = 14;
const GAP = 6;
/** How high a track is: as it opens, and where the person gives it less room or more. */
const FIRST = 32;
const LEAST = 24;
const MOST = 240;
/** For the button under them: how many more there are, or fewer again. */
const MORE = 28;
/** From here on a name has room for a second line. */
const TWO_LINES = 32;

type Row = { top: number; height: number };
type Rows = {
	strip: Row;
	ruler: Row;
	sequence: Row;
	parts?: Row;
	/** What of the pane is for the tracks. */
	room: Row;
	/** From the top of that room. */
	values: readonly Row[];
	/** All of the tracks, which can be higher than their room. */
	all: number;
};
function rowsOf(
	height: number,
	count: number,
	withParts: boolean,
	withButton = false,
): Rows {
	let top = TOP;
	const next = (high: number, gap: number): Row => {
		const row = { top, height: high };
		top += high + gap;
		return row;
	};
	const strip = next(STRIP, 0);
	const ruler = next(RULER, 0);
	const sequence = next(SEQUENCE, GAP);
	const parts = withParts ? next(PARTS, GAP) : undefined;
	const left = Math.max(0, height - top - (withButton ? MORE : 0));
	/** So high each of so many rows is that they fill a room. */
	const filled = (room: number, many: number) =>
		Math.floor(Math.min((room + GAP) / Math.max(many, 1) - GAP, MOST));
	const isCut = count * (LEAST + GAP) - GAP + END > left;
	// Where they do not all fit it is said below them, and not over the last one. No row is cut in two: that would show half a number.
	const space = isCut && !withButton ? left - MORE : left - (isCut ? 0 : END);
	const many = isCut
		? Math.max(1, Math.floor((space + GAP) / (LEAST + GAP)))
		: count;
	const high = filled(space, many);
	const values = Array.from({ length: count }, (_, i) => ({
		top: i * (high + GAP),
		height: high,
	}));
	const heightOf = (rows: number) => Math.max(0, rows * (high + GAP) - GAP);
	const all = heightOf(count);
	const room = { top, height: heightOf(many) };
	return { strip, ruler, sequence, parts, room, values, all };
}
/** As high as it opens, where there is room for that. */
export function naturalHeight(count: number, withParts: boolean) {
	const { room } = rowsOf(0, count, withParts);
	return room.top + count * (FIRST + GAP) + END - GAP;
}
/** And with all tracks, where they did not fit at first. */
export const openedHeight = (count: number, withParts: boolean) =>
	naturalHeight(count, withParts) + MORE;

const isMod = ({ metaKey, ctrlKey }: { metaKey: boolean; ctrlKey: boolean }) =>
	metaKey || ctrlKey;

/** Shapes of one colour are one path. */
function pathsBy(
	boxes: readonly {
		fill: string;
		x: number;
		y: number;
		width: number;
		height: number;
	}[],
) {
	const paths = new Map<string, string[]>();
	for (const { fill, x, y, width, height } of boxes) {
		const d = `M${x} ${y}h${width}v${height}h${-width}z`;
		const has = paths.get(fill);
		if (has) has.push(d);
		else paths.set(fill, [d]);
	}
	return [...paths].map(([fill, all]) => (
		<path key={fill} d={all.join("")} fill={fill} />
	));
}

const Ruler = memo(function Ruler({
	ticks,
	view,
	row,
}: {
	ticks: readonly number[];
	view: Along;
	row: Row;
}) {
	return (
		<g className="fill-quiet text-xs tabular-nums" textAnchor="middle">
			{ticks.map((position) => (
				<text
					key={position}
					x={leftOf(view, position) + view.cell / 2}
					y={row.top + 12}
				>
					{position}
				</text>
			))}
		</g>
	);
});

const Letters = memo(function Letters({
	sequence,
	columns,
	view,
	row,
}: {
	sequence: string;
	columns: readonly Column[];
	view: Along;
	row: Row;
}) {
	if (view.cell < LETTERS) return null;
	return (
		<g
			aria-hidden
			data-slot="letters"
			className="pointer-events-none fill-chalk font-mono text-xs"
			textAnchor="middle"
		>
			{columns.map(({ from }) => (
				<text
					key={from}
					x={leftOf(view, from) + view.cell / 2}
					y={row.top + row.height / 2 + 4.2}
				>
					{sequence[from - 1]}
				</text>
			))}
		</g>
	);
});

/** A stem is a bar at each of its strands, and a loop the line between them. */
const Parts = memo(function Parts({
	list,
	view,
	room,
	row,
	under,
	isSmall = false,
}: {
	list: readonly StructureElement[];
	view: Along;
	room: Room;
	row: Row;
	under?: StructureElement;
	/** Without names. */
	isSmall?: boolean;
}) {
	const middle = row.top + row.height / 2;
	return (
		<g data-slot="parts-row">
			<line
				x1={Math.max(0, leftOf(view, 1))}
				x2={Math.min(room.width, leftOf(view, room.length + 1) - 1)}
				y1={middle}
				y2={middle}
				className="stroke-outline"
			/>
			{list.flatMap((element) =>
				"pairs" in element
					? element.ranges.map(([from, to]) => {
							const x = leftOf(view, from);
							const width = (to - from + 1) * view.cell - 1;
							if (x + width < 0 || x > room.width) return null;
							const isCrossing = element.kind === "pseudoknot";
							/** The middle of what is seen of it. */
							const [left, right] = [
								Math.max(x, 0),
								Math.min(x + width, room.width),
							];
							return (
								<g key={`${element.name} ${from}`}>
									<rect
										x={x}
										y={row.top}
										width={Math.max(width, 1)}
										height={row.height}
										rx={Math.min(3, width / 2)}
										className={cn(
											element === under ? "fill-fill-hover" : "fill-fill",
											isCrossing ? "stroke-quiet" : "stroke-outline",
										)}
										strokeDasharray={isCrossing ? "3 2" : undefined}
									/>
									{!isSmall && right - left > element.name.length * 6.5 + 6 && (
										<text
											x={(left + right) / 2}
											y={middle + 4}
											textAnchor="middle"
											className="pointer-events-none fill-quiet text-xs"
										>
											{element.name}
										</text>
									)}
								</g>
							);
						})
					: [],
			)}
		</g>
	);
});

/** Bars that stand on zero. The line there is drawn where every base was measured: where it is broken, a value is missing. */
const Values = memo(function Values({
	track,
	columns,
	painted,
	row,
}: {
	track: Track;
	columns: readonly Column[];
	/** The colours of the bases, where it is this track that they are painted by. */
	painted?: readonly Painted[];
	row: Row;
}) {
	const [least, most] = endsOf(track);
	const shareOf = (value: number) => (value - least) / (most - least || 1);
	const yOf = (share: number) =>
		row.top + row.height * (1 - Math.min(1, Math.max(0, share)));
	const zero = yOf(shareOf(Math.max(least, 0)));
	return (
		<g data-slot="values-row" data-track={track.name}>
			{pathsBy(
				columns.flatMap(({ from, to, x, width, next }) => {
					const peak = peakOf(track, { from, to });
					if (!peak) return [];
					const share = shareOf(peak.value);
					const y = yOf(share);
					const fill = painted?.[peak.position - 1]?.fill ?? "var(--quiet)";
					const line = { x, width, height: 1 };
					return [
						...(peak.isWhole
							? [
									{
										...line,
										y: Math.min(zero, row.top + row.height - 1),
										// Without a gap where the next one has a value too.
										width: next - x,
										fill: "var(--outline)",
									},
								]
							: []),
						{
							x,
							width,
							fill,
							y: Math.min(y, zero),
							height: Math.abs(zero - y),
						},
						// A low value is faint in most scales: how high it is can be seen all the same.
						...(painted && width > 3 && Math.abs(zero - y) >= 2
							? [
									{
										...line,
										y: y > zero ? y : y - 1,
										fill: "var(--outline)",
									},
								]
							: []),
						// It goes on beyond the end of the scale.
						...(share > 1 ? [{ ...line, y: row.top - 3, fill }] : []),
						...(share < 0
							? [{ ...line, y: row.top + row.height + 2, fill }]
							: []),
					];
				}),
			)}
		</g>
	);
});

/** As much of a value as there is room for beside its row; the line at the foot has all of it. */
function shortText(value: number) {
	const text = valueText(value);
	if (text.length <= 6) return text;
	const short = valueText(Number(value.toPrecision(3)));
	return short.length <= 6
		? short
		: value.toExponential(0).replace(/-/g, "−").replace("+", "");
}
/** Left of its bars: the name of a track, and the ends of its scale. Of the base that the person is on its value is there. */
function Name({
	track,
	isColour,
	position,
	style,
	onColour,
}: {
	track: Track;
	isColour: boolean;
	/** The base that the person is on. */
	position?: number;
	style: Row;
	onColour: () => void;
}) {
	const [least, most] = endsOf(track);
	const value = position && valueAt(track, position);
	return (
		<div className="absolute inset-x-0 flex items-center gap-2" style={style}>
			<button
				type="button"
				// The keys have the menu of the colours.
				tabIndex={-1}
				aria-pressed={isColour}
				title={track.name}
				// They stay with whoever has them.
				onMouseDown={(event) => event.preventDefault()}
				onClick={onColour}
				className="min-w-0 flex-1 text-left leading-4 hover:text-chalk aria-pressed:text-chalk"
			>
				<span
					className={style.height < TWO_LINES ? "line-clamp-1" : "line-clamp-2"}
				>
					{track.name}
				</span>
			</button>
			<p
				data-slot="track-values"
				aria-hidden
				className="flex h-full min-w-11 shrink-0 flex-col items-end justify-between leading-none tabular-nums"
			>
				{position ? (
					<b className="my-auto font-normal text-chalk">
						{value === undefined ? "–" : shortText(value)}
					</b>
				) : (
					<>
						<span>{shortText(most)}</span>
						<span>{shortText(least)}</span>
					</>
				)}
			</p>
		</div>
	);
}

/** Four corners round the place where the keyboard is: a closed line is always a selection. */
function Corners({
	x,
	y,
	width,
	height,
}: {
	x: number;
	y: number;
	width: number;
	height: number;
}) {
	const arm = Math.min(5, width / 3);
	const d = [
		[x, y, 1, 1],
		[x + width, y, -1, 1],
		[x, y + height, 1, -1],
		[x + width, y + height, -1, -1],
	]
		.map(
			([left, top, right, down]) =>
				`M${left + right * arm} ${top}H${left}V${top + down * arm}`,
		)
		.join("");
	return (
		<g data-slot="tracks-cursor" className="pointer-events-none" fill="none">
			<path
				d={d}
				stroke="var(--ground)"
				strokeWidth="4"
				strokeLinecap="square"
			/>
			<path d={d} stroke="var(--chalk)" strokeWidth="2" />
		</g>
	);
}

/** What a pane that was closed had been left at. */
export type Kept = { view?: Along; down?: number; picked?: Picked };

/** What is under the pointer: a base, in the row of a track; or a stem or loop. */
export type Under = {
	position?: number;
	part?: StructureElement;
	track?: Track;
};

export function TracksView({
	structured,
	tracks: given,
	track,
	picked,
	went,
	pointed,
	onPick,
	onDrag,
	onHover,
	row,
	onRow,
	onMore,
	onFewer,
	onColour,
	kept,
	onSay,
	onTell,
	onGoTo,
	onReturn,
	withCursor,
	description,
}: {
	structured: Structured;
	tracks: readonly Track[];
	/** The one by which the bases are painted. */
	track?: Track;
	picked: Picked;
	/** What the person asked to be taken to. */
	went?: Picked;
	/** What the pointer is on in another view. */
	pointed?: { position?: number; part?: StructureElement };
	onPick: (now: Picked, by: "key" | "pointer" | "double") => void;
	/** What would be picked if the pointer were let go now; nothing where that has been given up. */
	onDrag: (now?: Picked) => void;
	onHover: (now: Under) => void;
	/** The track in whose row the keyboard is; none where it is in that of the sequence. */
	row?: Track;
	onRow: (track?: Track) => void;
	/** More room for the tracks that there is none for, where they can have it; and less again, where the person has taken it. */
	onMore?: () => void;
	onFewer?: () => void;
	onColour: (track: Track) => void;
	/** Kept for when it is there again. */
	kept: RefObject<Kept>;
	/** Why a key did nothing. */
	onSay: (why: string) => void;
	/** What a key did that is seen, for who cannot see it. */
	onTell: (what: string) => void;
	onGoTo: () => void;
	onReturn: () => void;
	/** The keyboard is in use. */
	withCursor: boolean;
	description: string;
}) {
	const { sequence, elements, name } = structured;
	const { length } = sequence;
	const facts = useMemo(() => factsOf(structured), [structured]);
	const stage = useRef<HTMLElement>(null);
	const graphic = useRef<SVGSVGElement>(null);
	const [size, setSize] = useState<{ width: number; height: number }>();
	useLayoutEffect(() => {
		const at = stage.current;
		if (!at) return;
		const measure = () =>
			setSize({ width: at.clientWidth, height: at.clientHeight });
		measure();
		const watches = new ResizeObserver(measure);
		watches.observe(at);
		return () => watches.disconnect();
	}, []);
	const left = leftFor(size?.width ?? 0);
	const width = Math.max(0, (size?.width ?? 0) - left - RIGHT);
	const room = useMemo((): Room => ({ length, width }), [length, width]);
	const [own, setOwn] = useState(kept.current.view);
	const view = useMemo(
		() => (own ? atSize(own, room) : begun(room)),
		[own, room],
	);
	const withParts = elements.list.some((element) => "pairs" in element);
	const withFewer = onFewer !== undefined;
	const rows = useMemo(
		() => rowsOf(size?.height ?? 0, given.length, withParts, withFewer),
		[size?.height, given.length, withParts, withFewer],
	);
	const hidden = Math.max(0, rows.all - rows.room.height);
	/** What paints the bases is always in sight. */
	const tracks = useMemo(
		() =>
			hidden > 0 && track
				? [track, ...given.filter((one) => one !== track)]
				: given,
		[given, track, hidden],
	);
	const [scrolled, setScrolled] = useState(kept.current.down ?? 0);
	useEffect(() => {
		kept.current = { view: own, down: scrolled, picked };
	}, [kept, own, scrolled, picked]);
	const down = Math.min(scrolled, hidden);
	/** Whoever scrolls down sees what comes next. */
	const below = rows.values.filter(
		({ top, height }) => top + height > down + rows.room.height + 4,
	).length;
	const columns = useMemo(() => columnsOf(view, room), [view, room]);
	const ticks = useMemo(() => ticksOf(view, room), [view, room]);
	const painted = usePaint(stage, track, length);
	const [isInStrip, setInStrip] = useState(false);
	const isCut = isPartly(view, room) || isInStrip;

	const change = (to: (view: Along) => Along) =>
		setOwn((now) => to(now ? atSize(now, room) : begun(room)));
	const isAtEnd = (factor: number) =>
		zoomed(view, room, factor).cell === view.cell;
	const tellsView = (now: Along) =>
		onTell(
			`${positionAt(now, room, 0)}–${positionAt(now, room, width - 1)} of ${length} are in view`,
		);
	const zoomsBy = (factor: number) => {
		// Who sees the button sees that too.
		if (isAtEnd(factor))
			return onTell(
				factor > 1
					? "It does not get any larger"
					: "It does not get any smaller",
			);
		const { cursor } = picked;
		const middle = leftOf(view, (cursor[0] + cursor[1]) / 2) + view.cell / 2;
		const isSeen = middle > 0 && middle < width;
		const next = zoomed(view, room, factor, isSeen ? middle : undefined);
		setOwn(next);
		tellsView(next);
	};
	const fits = () => {
		setOwn(allOf(room));
		onTell("All of it is in view");
	};

	// ---- What is brought into sight ----
	const shown = useRef(kept.current.picked ?? picked);
	/** What was picked here with the pointer: it is where the person looks. */
	const pointers = useRef<Picked>(undefined);
	const keyed = useRef<Picked>(undefined);
	useLayoutEffect(() => {
		if (!width) return;
		const was = shown.current;
		shown.current = picked;
		if (was === picked || picked === pointers.current) return;
		const isSelected =
			picked !== keyed.current &&
			(picked === went || picked.ranges !== was.ranges) &&
			picked.ranges.length > 0;
		const run: Range = isSelected
			? [picked.ranges[0][0], picked.ranges[picked.ranges.length - 1][1]]
			: picked.cursor;
		const next =
			picked === went ? goneTo(view, room, run) : showing(view, room, run);
		if (next !== view) setOwn(next);
	}, [picked, went, view, room, width]);
	const picks = (by: "key" | "pointer" | "double") => (now: Picked) => {
		(by === "key" ? keyed : pointers).current = now;
		onPick(now, by);
	};
	const press = picks("key");
	const click = picks("pointer");

	// ---- The pointer ----
	const [under, setUnder] = useState<Under>({});
	const placeOf = (event: { clientX: number; clientY: number }) => {
		const box = stage.current?.getBoundingClientRect();
		return {
			x: event.clientX - (box?.left ?? 0) - left,
			y: event.clientY - (box?.top ?? 0),
		};
	};
	const isOn = (row: Row | undefined, y: number) =>
		row !== undefined && y >= row.top - 3 && y <= row.top + row.height + 3;
	const isBeyond = (x: number) =>
		x < -EDGE || x > Math.min(width + EDGE, leftOf(view, length + 1));
	const columnAt = (position: number): Pick<Column, "from" | "to"> =>
		columns.find(({ from, to }) => position >= from && position <= to) ?? {
			from: position,
			to: position,
		};
	/** In the row of the stems and loops it is one of these that a click takes. */
	const underAt = (event: { clientX: number; clientY: number }): Under => {
		const { x, y } = placeOf(event);
		if (isBeyond(x)) return {};
		const position = positionAt(view, room, x);
		if (isOn(rows.parts, y))
			return { part: partAt(elements, position), position };
		const at = y - rows.room.top + down;
		const row =
			y > rows.room.top && rows.values.findIndex((one) => isOn(one, at));
		const inRow = tracks[Number(row)];
		// Where several share a column it is the one whose value is drawn there.
		const peak = inRow && peakOf(inRow, columnAt(position));
		return { position: peak?.position ?? position, track: inRow };
	};
	/** Where the pointer lies over them: they can move under it. */
	const rests = useRef<{ clientX: number; clientY: number }>(undefined);
	const pointing = usePointing();
	const hovers = (now: Under) => {
		setUnder(now);
		onHover(now.part ? { part: now.part } : now);
	};
	const hoversAgain = useEffectEvent(() => {
		if (!rests.current || !pointing.isPointing || drag.current) return;
		hovers(underAt(rests.current));
	});
	// biome-ignore lint/correctness/useExhaustiveDependencies: whenever they are moved or drawn larger.
	useEffect(() => hoversAgain(), [view, down]);
	const takes = (
		part: StructureElement,
		event: { metaKey: boolean; ctrlKey: boolean; shiftKey: boolean },
		from: number,
		by: "pointer" | "double",
	) => {
		if (part.ranges.length === 0) return;
		const at: Range = [from, from];
		if (isMod(event)) return picks(by)(toggledParts(picked, part.ranges, at));
		if (!event.shiftKey) return picks(by)(taken(picked, part.ranges, at));
		// As with the bases over it: from where the person was to the far end of this strand.
		const [first, last] =
			part.ranges.find(([a, b]) => a <= from && from <= b) ?? at;
		const begins = picked.anchor ?? picked.cursor[0];
		picks(by)(stretchedTo(picked, begins > last ? first : last));
	};
	const drag = useRef<{
		pointer: number;
		x: number;
		y: number;
		was: Picked;
		/** The pointer has been over the line: beyond its ends it goes on then. */
		isIn: boolean;
		run: Picked;
		now?: Picked;
		at: number;
	}>(undefined);
	const [isSelecting, setSelecting] = useState(false);
	const selectsTo = useEffectEvent(() => {
		const from = drag.current;
		if (!from) return;
		const { x } = placeOf({ clientX: from.at, clientY: 0 });
		const over = x < 0 ? x : x > width ? x - width : 0;
		from.isIn ||= over === 0;
		// The further away, the faster.
		const next =
			over && from.isIn
				? moved(view, room, -Math.sign(over) * 12 - 2 * over)
				: view;
		if (next !== view) setOwn(next);
		const position = positionAt(
			next,
			room,
			Math.min(Math.max(x, 0), width - 1),
		);
		if (from.now?.cursor[0] === position) return;
		from.now = stretchedTo(from.run, position);
		pointers.current = from.now;
		onDrag(from.now);
		onHover({ position });
	});
	useEffect(() => {
		if (!isSelecting) return;
		const timer = setInterval(() => selectsTo(), HELD);
		return () => clearInterval(timer);
	}, [isSelecting]);
	const givesUp = () => {
		setSelecting(false);
		if (drag.current?.now) {
			pointers.current = drag.current.was;
			onDrag();
		}
		drag.current = undefined;
	};
	const onPointerDown = (event: PointerEvent<SVGSVGElement>) => {
		if (event.button !== 0 || drag.current) return;
		const { x } = placeOf(event);
		event.currentTarget.setPointerCapture(event.pointerId);
		// From beside the line a drag begins at its end.
		const position = positionAt(
			view,
			room,
			Math.min(Math.max(x, 0), width - 1),
		);
		const at: Range = [position, position];
		drag.current = {
			pointer: event.pointerId,
			x: event.clientX,
			y: event.clientY,
			at: event.clientX,
			isIn: !isBeyond(x),
			was: picked,
			run: event.shiftKey
				? picked
				: isMod(event)
					? {
							ranges: picked.ranges,
							cursor: at,
							anchor: position,
							beside: picked.ranges,
						}
					: pickedAlone(at),
		};
	};
	const onPointerMove = (event: PointerEvent<SVGSVGElement>) => {
		const from = drag.current;
		rests.current = { clientX: event.clientX, clientY: event.clientY };
		if (!from) return hovers(underAt(event));
		if (event.pointerId !== from.pointer) return;
		if (!isSelecting && Math.abs(event.clientX - from.x) < CLICK) return;
		from.at = event.clientX;
		setUnder({});
		setSelecting(true);
		selectsTo();
	};
	const onPointerUp = (event: PointerEvent<SVGSVGElement>) => {
		const from = drag.current;
		if (event.pointerId !== from?.pointer) return;
		drag.current = undefined;
		setSelecting(false);
		if (from.now) {
			onDrag();
			return click(from.now);
		}
		// A hand that shakes a little means what it was on.
		const { part, position } = underAt({ clientX: from.x, clientY: from.y });
		if (!position) return;
		if (part) return takes(part, event, position, "pointer");
		if (isMod(event)) click(toggled(picked, [position, position]));
		else if (event.shiftKey) click(stretchedTo(picked, position));
		else click(pickedAlone([position, position]));
	};
	useWheel(graphic, {
		pans: (right, up) => {
			const isAcross = Math.abs(right) > Math.abs(up);
			if (hidden > 0 && !isAcross) {
				setScrolled(Math.min(Math.max(down - up, 0), hidden));
				return true;
			}
			if (!isCut) return false;
			// A mouse has one wheel, and then there is one way to go.
			change((now) => moved(now, room, isAcross ? right : up));
			return true;
		},
		zooms: (factor, at) =>
			change((now) => zoomed(now, room, factor, placeOf(at).x)),
	});

	// ---- The keys ----
	const atRow = row ? tracks.indexOf(row) : -1;
	const goesRow = (by: -1 | 1) => {
		const next = atRow + by;
		if (next < -1) return onTell("This is the first row");
		if (next >= tracks.length)
			return onTell(
				tracks.length > 0 ? "This is the last track" : "There is no track",
			);
		const to = tracks[next];
		onRow(to);
		if (!to) return onTell("Sequence");
		const { top, height } = rows.values[next];
		setScrolled(Math.min(Math.max(down, top + height - rows.room.height), top));
		const value = valueAt(to, picked.cursor[0]);
		onTell(
			`${to.name} ${value === undefined ? "not measured" : valueText(value)}`,
		);
	};
	const onKeyDown = (event: KeyboardEvent<SVGSVGElement>) => {
		const { key, altKey, ctrlKey, metaKey, shiftKey } = event;
		if (event.nativeEvent.isComposing) return;
		if (drag.current?.now) {
			event.preventDefault();
			if (key !== "Escape") return;
			event.stopPropagation();
			return givesUp();
		}
		if (event.repeat && (key === " " || key === "Enter"))
			return event.preventDefault();
		if (altKey) {
			const by = PAN[key as keyof typeof PAN];
			if (!by || ctrlKey || metaKey) return;
			event.preventDefault();
			const next = moved(view, room, by[0] * STEP);
			setOwn(next);
			return tellsView(next);
		}
		if (isMod(event) && !shiftKey && key.toLowerCase() === "a") {
			event.preventDefault();
			return press(everything(picked, { sequence }));
		}
		if (ctrlKey || metaKey) return;
		const does = {
			"+": () => zoomsBy(ZOOM),
			"=": () => zoomsBy(ZOOM),
			"-": () => zoomsBy(1 / ZOOM),
			"0": fits,
			g: onGoTo,
			G: onGoTo,
			t: onReturn,
			T: onReturn,
		}[key];
		if (does) {
			event.preventDefault();
			return does();
		}
		if (key === "ArrowUp" || key === "ArrowDown") {
			event.preventDefault();
			return goesRow(key === "ArrowUp" ? -1 : 1);
		}
		const result = pressed(picked, { key, shiftKey }, facts);
		if (!result) return;
		event.preventDefault();
		if ("why" in result) onSay(result.why);
		else press(result.now);
	};

	const describedBy = useId();
	/** The button under them goes on to the next ones, and from the last one back. */
	const goesOn = () => {
		if (below > 0 && onMore) return onMore();
		if (below > 0)
			return setScrolled(Math.min(down + rows.room.height + GAP, hidden));
		setScrolled(0);
		onFewer?.();
	};
	const marked =
		pointed?.position ??
		(under.part || !pointing.isPointing ? undefined : under.position);
	const lit = marked === undefined ? undefined : columnAt(marked);
	const on = marked ?? (withCursor ? picked.cursor[0] : undefined);
	const top = rows.sequence.top - 3;
	const bottom =
		rows.room.top + (tracks.length > 0 ? rows.room.height : -GAP) + 3;
	/** Of a base that is hardly wider than a line it is still a box. */
	const boxOf = ([from, to]: Range, least = 0) => {
		const wide = (to - from + 1) * view.cell + 2;
		const more = Math.max(0, least - wide);
		return { x: leftOf(view, from) - 1.5 - more / 2, width: wide + more };
	};
	const cursor = boxOf(picked.cursor, 11);
	const line = atRow < 0 ? rows.sequence : rows.values[atRow];
	const strip = useMemo(
		() => columnsOf({ cell: width / length, before: 0 }, room),
		[width, length, room],
	);
	const inStrip = { top: 0, height: STRIP - 3 };
	const profile = track ?? given[0];
	return (
		<section
			ref={stage}
			aria-label="Sequence and tracks"
			{...pointing.handlers}
			className="relative min-h-0 min-w-0 select-none overflow-clip rounded-2xl bg-ink [--ground:var(--ink)] forced-colors:[--chalk:CanvasText] forced-colors:[--ground:Canvas] forced-colors:[--outline:CanvasText] forced-colors:[--quiet:CanvasText]"
		>
			<div className="absolute z-10 top-1.5 left-1.5 flex">
				<Tool
					label="Zoom out"
					aria-disabled={isAtEnd(1 / ZOOM) || undefined}
					onClick={() => zoomsBy(1 / ZOOM)}
				>
					<Minus aria-hidden />
				</Tool>
				<Tool
					label="Zoom in"
					aria-disabled={isAtEnd(ZOOM) || undefined}
					onClick={() => zoomsBy(ZOOM)}
				>
					<Plus aria-hidden />
				</Tool>
				<Tool label="Fit" onClick={fits}>
					Fit
				</Tool>
			</div>
			<svg
				ref={graphic}
				data-slot="tracks-view"
				role="application"
				aria-roledescription="sequence with its tracks"
				aria-label={`${name}, sequence`}
				aria-describedby={describedBy}
				// biome-ignore lint/a11y/noNoninteractiveTabindex: it has keys of its own
				tabIndex={0}
				onPointerDown={onPointerDown}
				onPointerMove={onPointerMove}
				onPointerUp={onPointerUp}
				onPointerCancel={({ pointerId }) => {
					if (pointerId === drag.current?.pointer) givesUp();
				}}
				onPointerLeave={() => {
					rests.current = undefined;
					hovers({});
				}}
				onDoubleClick={(event) => {
					const { position } = underAt(event);
					if (position)
						takes(partAt(elements, position), event, position, "double");
				}}
				onKeyDown={onKeyDown}
				onFocus={({ currentTarget }) => {
					// Who comes with the keyboard sees where they are.
					if (currentTarget.matches(":focus-visible"))
						change((now) => showing(now, room, picked.cursor));
				}}
				className="focus-line absolute inset-0 size-full cursor-text touch-none select-none rounded-2xl"
			>
				{width > 0 && (
					<svg
						aria-hidden
						x={left - EDGE}
						width={width + 2 * EDGE}
						height="100%"
					>
						<g transform={`translate(${EDGE} 0)`}>
							<Ruler ticks={ticks} view={view} row={rows.ruler} />
							{lit && !isSelecting && (
								<rect
									data-slot="tracks-pointed"
									x={leftOf(view, lit.from)}
									y={top}
									width={Math.max(1, (lit.to - lit.from + 1) * view.cell - 1)}
									height={bottom - top}
									className={cn(
										"pointer-events-none",
										// As thin as a line it has to be one.
										view.cell < 4 ? "fill-chalk/50" : "fill-chalk/12",
									)}
								/>
							)}
							<Letters
								sequence={sequence}
								columns={columns}
								view={view}
								row={rows.sequence}
							/>
							{rows.parts && (
								<Parts
									list={elements.list}
									view={view}
									room={room}
									row={rows.parts}
									under={under.part ?? pointed?.part}
								/>
							)}
							<svg
								aria-hidden
								x={-EDGE}
								y={rows.room.top - 4}
								width={width + 2 * EDGE}
								height={rows.room.height + 8}
							>
								<g transform={`translate(${EDGE} ${4 - down})`}>
									{tracks.map((one, i) => (
										<Values
											key={one.name}
											track={one}
											columns={columns}
											painted={one === track ? painted : undefined}
											row={rows.values[i]}
										/>
									))}
									{withCursor && atRow >= 0 && (
										<Corners
											{...cursor}
											y={line.top - 2}
											height={line.height + 4}
										/>
									)}
								</g>
							</svg>
							<g
								data-slot="tracks-selection"
								className="pointer-events-none"
								fill="none"
							>
								{picked.ranges.map((range) =>
									(["ground", "chalk"] as const).map((colour) => (
										<rect
											key={`${range[0]} ${colour}`}
											{...boxOf(range)}
											y={top}
											height={bottom - top}
											rx={4}
											stroke={`var(--${colour})`}
											strokeWidth={colour === "ground" ? 4 : 2}
										/>
									)),
								)}
							</g>
							{withCursor && (
								<>
									<path
										d={`M${cursor.x + cursor.width / 2 - 4} ${rows.ruler.top + 14}h8l-4 4z`}
										fill="var(--chalk)"
										className="pointer-events-none"
									/>
									{atRow < 0 && (
										<Corners {...cursor} y={line.top} height={line.height} />
									)}
								</>
							)}
						</g>
					</svg>
				)}
			</svg>
			<fieldset
				aria-label="Colour by"
				className="absolute left-3 overflow-clip text-xs text-quiet"
				style={{ ...rows.room, width: left - 20 }}
			>
				{tracks.map((one, i) => (
					<Name
						key={one.name}
						track={one}
						isColour={one === track}
						position={isSelecting ? undefined : on}
						style={{
							top: rows.values[i].top - down,
							height: rows.values[i].height,
						}}
						onColour={() => onColour(one)}
					/>
				))}
			</fieldset>
			{isCut && (
				<div className="absolute" style={{ top: rows.strip.top, left, width }}>
					<Strip
						view={view}
						room={room}
						height={STRIP}
						selected={picked.ranges}
						onView={setOwn}
						onHeld={setInStrip}
					>
						{profile ? (
							<Values
								track={profile}
								columns={strip}
								painted={profile === track ? painted : undefined}
								row={inStrip}
							/>
						) : (
							<Parts
								list={elements.list}
								view={{ cell: width / length, before: 0 }}
								room={room}
								row={inStrip}
								isSmall
							/>
						)}
					</Strip>
				</div>
			)}
			{(hidden > 0 || withFewer) && (
				<button
					type="button"
					aria-label={
						below > 0
							? `${below} more ${below === 1 ? "track" : "tracks"}`
							: undefined
					}
					onClick={goesOn}
					className="absolute bottom-1.5 left-1.5 flex h-6 items-center gap-1 rounded-md px-1.5 text-xs text-quiet hover:bg-fill hover:text-chalk"
				>
					{below > 0
						? `${below} more`
						: withFewer
							? "Fewer tracks"
							: "Back to the top"}
					{below > 0 ? (
						<ChevronDown aria-hidden className="size-3.5" />
					) : (
						<ChevronUp aria-hidden className="size-3.5" />
					)}
				</button>
			)}
			<p id={describedBy} className="sr-only">
				{description}
			</p>
		</section>
	);
}
