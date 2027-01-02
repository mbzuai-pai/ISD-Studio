// biome-ignore-all lint/a11y/useSemanticElements: only the cells in sight are there, and it scrolls: they are none of a table's
// biome-ignore-all lint/a11y/useFocusableInteractive: the grid has the keyboard, and says which cell it is on
// The values of an array, or of one plane of it, as a grid of numbers or as a picture, with their places beside them, counted from 0 as
// a script counts them. Only what is in sight is drawn.
import {
	type ComponentProps,
	type KeyboardEvent,
	type PointerEvent,
	type Ref,
	type RefObject,
	useEffect,
	useEffectEvent,
	useId,
	useImperativeHandle,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { useDelayedFlag } from "@/design-system/components/useDelayedFlag";
import { isMod } from "@/design-system/shortcuts";
import { cn } from "@/lib/utils";
import { Bars } from "../Bars";
import { PartFails, SOON } from "../reading";
import { isSequence } from "../table/table";
import { barOf } from "../thumb";
import { useWheel } from "../wheel";
import {
	type Box,
	boxOf,
	clamp,
	endText,
	type Form,
	isTaken,
	isThere,
	type Lay,
	meanIn,
	nthOf,
	number,
	numberIn,
	type Place,
	placeAt,
	type Reach,
	reachOf,
	runOf,
	servedAt,
	shownOf,
	sizeOf,
	type Taken,
	ticksOf,
} from "./array";
import {
	type Level,
	levelOfLine,
	levelOfPicture,
	type Shares,
	type What,
} from "./cells";
import { downOf, endsIn, Line } from "./Line";
import type { Names } from "./names";
import { Picture } from "./Picture";
import { type Colours, colourOf } from "./Summary";
import type { Tiles } from "./tiles";

const ROW = 24;
const OVER = 26;
/** Where there are no names. */
const NONE = { subscribe: () => () => {}, version: () => 0 };
/** On each side of the words in a cell, in pixels. */
const BESIDE = 9;
/** So far from the edge one value stands that is all of an array. */
const ALONE = 3;
/** What the bar at the side takes. */
const BAR = 14;
const NOWHERE: Reach = { from: 0, to: 1 };
/** So many rows and columns beside those in sight are asked for too. */
const Ahead = { rows: 40, columns: 10 };
/** So much of a line that is in sight is passed with one key. */
const LEAP = 0.1;
/** So often the view goes on while somebody draws beyond its edge, in ms, and so much of that way at a time. */
const HELD = 30;
const PART = 0.3;
/** How large a square of the picture can be, in pixels, and what it grows by with a key. */
const LARGEST = 40;
const GROWS = 1.25;
/** So much of the pane is left beside what somebody wants to see as large as it can be, and so much larger it is at the least. */
const ROUND = 1.1;
const LARGER = 1.2;
/** So much larger a drawing is at the place of a double press. */
const CLOSER = 4;
/** With more values of a line in sight it is drawn in cells of them. */
const EACH = 50_000;
/** So many values are in sight at most: the service has to go through all of them. */
const SEEN = 2 ** 29;
/** Of no more rows in sight the names are asked for. */
const NAMED = 5000;
/** No cell that stands in for smaller ones is wider than this, in pixels: it would be one stroke for all of the pane. */
const ROUGH = 100;
/** So long the pointer has to stay, in ms, before the value is looked for that it is on among those of a cell. */
const LOOKS = 60;
/** So high it is at most, in pixels or as a share of how wide it is: a narrow and high one is only steep. */
const TALL = 400;
const STEEP = 0.8;
/** Where many values of a line share a pixel, the one is told that stands out the most of those so near to the pointer, in pixels. */
const NEAR = 4;
/** In a picture of cells that are smaller than this, in pixels, one that stands out is met from so many pixels beside it. */
const SMALL = 4;
/** There it is looked for, the nearest places first: so close together that no cell as large as a pixel lies between them. */
const BESIDES = [-1.5, -0.75, 0, 0.75, 1.5]
	.flatMap((y, _, all) => all.map((x) => ({ x, y })))
	.filter(({ x, y }) => x !== 0 || y !== 0)
	.sort((a, b) => Math.hypot(a.x, a.y) - Math.hypot(b.x, b.y));
/** So near to its foot, in pixels, the signs are meant of what is no number. */
const FOOT = 24;
/** So far to both sides it is seen how high a line is usually, so far beyond that a peak of it stands out, and so near its tip it is met. */
const USUAL = 12;
const STANDS = 5;
const TIP = 6;
/** Or so near under or over it, where it is so many times as far out as those beside it stray. */
const UNDER = 1.5;
const LONELY = 4;
/** So few that share a pixel are told one by one, where they are here themselves. */
const FEW = 4;
/** So long, in ms, a part of a line can be on its way before that is shown. */
const MISSING = 80;
/** With less than this the pointer has not been moved, in pixels. */
const STILL = 3;
/** So far apart the numbers of its scale are, at the least. */
const TICKS = 44;
/** So many times longer than wide, or wider than long, it is still drawn with squares. */
const LIKE = 2;

/** 1, 2, 5, 10, 20 …: so many of them apart there is room for the numbers of the rows and the columns. */
const stepOf = (unit: number, room: number) => {
	const least = room / unit;
	if (least <= 1) return 1;
	const ten = 10 ** Math.floor(Math.log10(least));
	return [1, 2, 5, 10].map((n) => n * ten).find((n) => n >= least) ?? 1;
};

/** What a button or a field does here. */
export type Hand = {
	/** To a place, or to a row, or to all between two places. */
	goesTo: (place: Place, to?: Place, of?: Taken["of"]) => void;
	focus: () => void;
	/** What is taken as large as it can be, and all of it in sight again. */
	closer: () => void;
	back: () => void;
};
/** What can be done for that: what is taken can be larger, and all of it be in sight again. */
export type Next = { isCloser: boolean; isBack: boolean };
/** How large somebody had a line, and its first value in sight; or how far down they were. */
export type Seen = { zoom: number; top: number; first: number };

/** One of the values of a cell, and where it stands once somebody has found it. */
type Of = {
	box: Box;
	/** The one of them that is told, as the file has it, and where it stands once that is known. */
	what?: What;
	text?: string;
	place?: Place;
	/** Where none of them stands out, and not all of them are the same: what they are on the whole. */
	about?: {
		mean: number;
		ends: readonly [least: string, greatest: string];
	};
	/** So many of them are no number. */
	odd?: number;
};
type Told = Of & { what: What };
/** What those come to that share a pixel of a line, and which of them stand out, where they are here themselves. */
type Shared =
	| (Omit<NonNullable<ReturnType<Tiles["cells"]["at"]>>, "what"> & {
			places?: Partial<Record<What, number>>;
	  })
	| undefined;
/** What the pointer is on: a value, or one of those that share its pixel. */
type Spotted = Place & { of?: Of };

export function Values({
	hand,
	name,
	lay,
	tiles,
	names,
	form,
	letters,
	dtype,
	isPicture,
	colours,
	ends,
	shares,
	odds,
	seen,
	taken,
	onNext,
	onTakes,
	onCopy,
	onField,
	onPlane,
	onLeave,
	onTell,
}: {
	hand: Ref<Hand>;
	name: string;
	lay: Lay;
	tiles: Tiles;
	/** Of the rows, where the file has them. */
	names?: Names;
	form: Form;
	/** So many letters the longest of them has as it is shown. */
	letters: number;
	dtype: string;
	isPicture: boolean;
	colours?: Colours;
	/** The least and the greatest value of all, where somebody knows them. */
	ends?: readonly [string, string];
	shares: Shares;
	/** What those are that are no number. */
	odds: string;
	/** Where somebody was in the arrays before this one: lines with as many values, and as many rows, are seen in the same part. */
	seen: RefObject<Map<string, Seen>>;
	taken: Taken | undefined;
	onNext: (next: Next) => void;
	onTakes: (taken: Taken | undefined) => void;
	onCopy: () => void;
	/** To the field that leads somewhere. */
	onField: () => void;
	/** To the next plane of one with more axes, or to the one before: along the last of the first axes, or the one before that. */
	onPlane?: (by: 1 | -1, isFar: boolean) => void;
	/** Out of it, where nothing is taken any more. */
	onLeave?: () => void;
	onTell: (what: string) => void;
}) {
	const id = useId();
	const cellId = ({ row, column }: Place) => `${id}-${row}-${column}`;
	const frame = useRef<HTMLDivElement>(null);
	const grid = useRef<HTMLDivElement>(null);
	const [pane, setPane] = useState({ width: 0, height: 0, digit: 8 });
	useLayoutEffect(() => {
		const at = grid.current;
		if (!at) return;
		const measures = () => {
			const probe = document.createElement("span");
			probe.className = "invisible absolute tabular-nums";
			probe.textContent = "0".repeat(20);
			at.append(probe);
			const digit = probe.getBoundingClientRect().width / 20;
			probe.remove();
			setPane({ width: at.clientWidth, height: at.clientHeight, digit });
		};
		measures();
		const watches = new ResizeObserver(measures);
		watches.observe(at);
		// Letters of the system stand here until Studio's own have come.
		document.fonts.addEventListener("loadingdone", measures);
		return () => {
			watches.disconnect();
			document.fonts.removeEventListener("loadingdone", measures);
		};
	}, []);
	const version = useSyncExternalStore(tiles.subscribe, tiles.version);
	useSyncExternalStore(
		names?.tiles.subscribe ?? NONE.subscribe,
		names?.tiles.version ?? NONE.version,
	);

	const isText = dtype === "text";
	const isStrand =
		isText &&
		isSequence(
			Array.from(
				{ length: 20 },
				(_, row) => tiles.at({ row, column: 0 }) ?? "",
			),
		);
	const kind = isStrand
		? "sequence"
		: isText
			? "text"
			: dtype === "bool"
				? "bool"
				: "number";
	// That something is true is no measure: as a picture it has colours, and as a word it needs none.
	const tints = dtype === "bool" ? undefined : colours;

	// ---- What is in sight ----
	// Over a list there is nothing to tell apart.
	const head = lay.columns > 1 ? OVER : 0;
	const last = lay.isWrapped ? lay.size - 1 : lay.rows - 1;
	// One that stands alone has no place, and only stands under what is over it.
	const isAlone = last === 0 && lay.columns === 1;
	const counts = !isAlone ? 2 * BESIDE + pane.digit * number(last).length : 0;
	const isLine = isPicture && lay.isWrapped;
	const isEmpty = lay.size === 0;
	/** So many letters the longest number of its scale has had: with less room again the line would move from side to side. */
	const [longest, setLongest] = useState(1);
	const called = isLine ? 0 : (names?.letters() ?? 0);
	// In a narrow pane the values need the room.
	const side = isLine
		? pane.digit * longest + 2 * BESIDE
		: (isAlone ? ALONE : counts) +
			(called > 0
				? Math.min(called * pane.digit * 1.1, pane.width / 4) + BESIDE
				: 0);
	const fit = {
		width: Math.max(pane.width - side - BAR, 1),
		height: Math.max(pane.height - head - BAR, 1),
	};
	/** So much larger than where all of it is in sight, as far as it can be. */
	const like = isLine
		? `line of ${lay.size}`
		: isPicture
			? undefined
			: `${lay.rows} rows`;
	const [begun] = useState(() => (like ? seen.current.get(like) : undefined));
	const [zoom, setZoom] = useState(begun?.zoom ?? 1);
	const whole = {
		width: fit.width / lay.columns,
		height: fit.height / lay.rows,
	};
	// A matrix of pairs has squares, and a long and narrow one fills the pane.
	const isSquare =
		clamp(lay.rows / lay.columns, 1 / LIKE, LIKE) === lay.rows / lay.columns;
	// Where it has more values than can be in sight, it is so much larger: one that is long or wide only to that side, so that all of
	// its columns are there, or all of its rows.
	const beyond = Math.max(lay.size / SEEN, 1);
	const isLong = lay.rows > lay.columns;
	const base = (side: "width" | "height") =>
		Math.min(
			isSquare
				? Math.min(whole.width, whole.height) * Math.sqrt(beyond)
				: whole[side] * (isLong === (side === "height") ? beyond : 1),
			LARGEST,
		);
	/** A line fills the pane from one side to the other, as far as its values can all be in sight. */
	const least = fit.width / Math.min(Math.max(lay.columns, 1), SEEN);
	const [flat, steep] = [base("width"), base("height")];
	// Made larger, what is narrow grows first, until the values are squares: so all columns of a long matrix stay in sight on the way to
	// its rows.
	const narrow = Math.min(flat, steep);
	const wideAt = (by: number) =>
		isLine
			? Math.max(least, Math.min(least * by, LARGEST))
			: Math.min(Math.max(flat, narrow * by), LARGEST);
	const highAt = (by: number) =>
		Math.min(Math.max(steep, narrow * by), LARGEST);
	const needed = Math.ceil(
		Math.max(letters, String(lay.columns - 1).length) * pane.digit + 2 * BESIDE,
	);
	const wide = isPicture
		? wideAt(zoom)
		: // A list of texts has the pane for itself.
			isText && lay.columns === 1
			? Math.max(needed, fit.width)
			: // As many as there is room for fill it, and none of them is cut.
				needed * lay.columns > fit.width && needed < fit.width
				? fit.width / Math.floor(fit.width / needed)
				: needed;
	const long = isEmpty ? 0 : lay.columns * wide;
	const width = Math.max(pane.width - side - BAR, 0);
	const height = Math.max(
		pane.height - head - (long > width + 0.5 ? BAR : 0),
		0,
	);
	const high = isLine
		? // Before the pane is measured too: nothing is at no place.
			Math.max(Math.min(height, Math.max(TALL, width * STEEP)), 1)
		: isPicture
			? highAt(zoom)
			: ROW;
	/** What is under the pointer stays there when it is made larger, also where the picture does not fill the pane yet: so far beyond the edge it goes. */
	const [room, setRoom] = useState({ top: 0, left: 0 });
	const isRoomy = isPicture && !isLine && zoom > 1;
	const most = {
		left: Math.max(0, long - width, isRoomy ? room.left : 0),
		top: Math.max(0, lay.rows * high - height, isRoomy ? room.top : 0),
	};
	const [own, setOwn] = useState<{
		top: number;
		left: number;
		/** What was in the middle before the pane had another size, as long as nobody has moved the picture since. */
		middle?: readonly number[];
	}>({ top: begun?.top ?? 0, left: 0 });
	const top = clamp(own.top, 0, most.top);
	const left = clamp(own.left, 0, most.left);
	const rows = {
		from: Math.floor(top / high),
		to: Math.min(Math.ceil((top + height) / high), lay.rows) - 1,
	};
	const columns = {
		from: Math.floor(left / wide),
		to: Math.min(Math.ceil((left + width) / wide), lay.columns) - 1,
	};
	/** So many values share a pixel that they are read and drawn in cells. */
	const { down, along } = !isPicture
		? { down: 1, along: 1 }
		: !isLine
			? levelOfPicture(wide, high, window.devicePixelRatio || 1)
			: width / wide > EACH && lay.columns > EACH
				? levelOfLine(1 / wide)
				: { down: 1, along: 1 };
	const isCells = height > 0 && down * along > 1;
	const level = useMemo(
		() => (isCells ? { down, along } : undefined),
		[isCells, down, along],
	);
	/** One pixel more for the last cells of a picture, where they have so few values that none is theirs. */
	const behindOf = (all: number, each: number, unit: number) => {
		const rest = all % each;
		return level && !isLine && rest > 0 && rest * unit < 1 ? 1 : 0;
	};
	const behind = {
		x: behindOf(lay.columns, along, wide),
		y: behindOf(lay.rows, down, high),
	};
	// Who goes from value to value with the keys hears each, also where many share a pixel.
	const heardRow = level && taken?.to.row;
	const heardColumn = level && taken?.to.column;
	const range = ({ from, to }: { from: number; to: number }) =>
		Array.from({ length: Math.max(to - from + 1, 0) }, (_, i) => from + i);
	/** What is asked for: what is in sight, and a little beside it. */
	const near = useMemo(() => {
		if (height === 0 || isEmpty) return undefined;
		const first = {
			row: Math.max(rows.from - Ahead.rows, 0),
			column: Math.max(columns.from - Ahead.columns, 0),
		};
		const last = {
			row: Math.min(rows.to + Ahead.rows, lay.rows - 1),
			column: Math.min(columns.to + Ahead.columns, lay.columns - 1),
		};
		const [a, b] = lay.isWrapped
			? [
					servedAt(lay, isLine ? first : { ...first, column: 0 }),
					servedAt(
						lay,
						placeAt(
							lay,
							Math.min(
								nthOf(
									lay,
									isLine ? last : { ...last, column: lay.columns - 1 },
								),
								lay.size - 1,
							),
						),
					),
				]
			: [first, last];
		return { top: a.row, foot: b.row, left: a.column, right: b.column };
	}, [
		lay,
		isLine,
		isEmpty,
		height,
		rows.from,
		rows.to,
		columns.from,
		columns.to,
	]);
	useEffect(() => {
		if (!near) return;
		if (level)
			tiles.wantsCells(
				level,
				near,
				heardRow === undefined || heardColumn === undefined
					? undefined
					: servedAt(lay, { row: heardRow, column: heardColumn }),
			);
		else tiles.wants(near);
		// Beside a line no names stand, and there can be many thousands of them in sight.
		if (!isLine && near.foot - near.top < NAMED)
			names?.tiles.wants({ ...near, left: 0, right: 0 });
	}, [tiles, names, lay, isLine, near, level, heardRow, heardColumn]);
	// Another plane is shown, or another array: what this one still wanted would keep that waiting.
	useEffect(() => tiles.rests, [tiles]);

	/** Of another plane the values are drawn once all of them are here, and those from before stay until then, or it would flash. */
	const before = useRef(tiles);
	const isHere = near !== undefined && tiles.isHere(level, near);
	const isLate = useDelayedFlag(!isHere, SOON);
	/** Of a line that has been drawn already its place is shown sooner: it would look as if there were nothing. */
	const isMissing = useDelayedFlag(
		!isHere || (isPicture && !lay.isWrapped && !colours),
		MISSING,
	);
	const [isDrawnOnce, setDrawnOnce] = useState(false);
	if ((isHere || isLate) && !isDrawnOnce) setDrawnOnce(true);
	useLayoutEffect(() => {
		if (isHere || isLate) before.current = tiles;
	});
	const drawn = isHere || isLate ? tiles : before.current;

	/** So many values the cells have at most that a line is drawn by. */
	const rough = ROUGH / wide;
	/** What of a line is on its way. */
	// biome-ignore lint/correctness/useExhaustiveDependencies: another version has other pieces
	const gaps = useMemo(
		() => (isLine ? tiles.gaps(level, columns.from, columns.to, rough) : []),
		[isLine, tiles, level, version, columns.from, columns.to, rough],
	);

	// ---- From where to where a line goes ----
	const isAll = columns.from === 0 && columns.to === lay.columns - 1;
	// biome-ignore lint/correctness/useExhaustiveDependencies: another version has other pieces
	const now = useMemo(() => {
		if (!isLine) return undefined;
		const found =
			isAll && ends
				? ends.map(Number)
				: endsIn(drawn, level, columns.from, columns.to);
		return found && reachOf(found[0], found[1]);
	}, [isLine, isAll, ends, drawn, level, version, columns.from, columns.to]);
	const steady = useRef<Reach>(undefined);
	// As long as some of them are on their way nothing that is drawn goes beyond it.
	const reach =
		now && steady.current && !isHere && !isLate
			? {
					from: Math.min(now.from, steady.current.from),
					to: Math.max(now.to, steady.current.to),
				}
			: now;
	useLayoutEffect(() => {
		if (isHere || isLate) steady.current = now;
	});
	/** Where nothing is a number only the signs of that are drawn. */
	const spans = reach ?? NOWHERE;
	const scale = useMemo(
		() => (reach ? ticksOf(reach.from, reach.to, high / TICKS) : []),
		[reach, high],
	);
	const needs = Math.max(longest, ...scale.map(({ text }) => text.length));
	useLayoutEffect(() => setLongest(needs), [needs]);
	useEffect(() => {
		if (like && width > 0)
			seen.current.set(like, { zoom, top, first: isLine ? left / wide : 0 });
	}, [like, seen, isLine, width, zoom, top, left, wide]);

	/** Half of what its number takes over a column of a drawing, and where that stands: at the edges so that it is whole. */
	const halfOf = (column: number) => (pane.digit * number(column).length) / 2;
	const overAt = (column: number) =>
		clamp(
			(column + 0.5) * wide - left,
			column > 0 ? halfOf(column) : 4,
			width + BESIDE - halfOf(column),
		);
	/** What the number of a column needs. */
	const across = pane.digit * number(lay.columns).length + 12;
	const pan = (right: number, down: number) => {
		const next = {
			top: clamp(top - down, 0, most.top),
			left: clamp(left - right, 0, most.left),
		};
		setOwn(next);
		return next.top !== top || next.left !== left;
	};
	/** So much larger than at first it can be. */
	const largest = isLine ? Math.max(LARGEST / least, 1) : LARGEST / narrow;
	/** What is taken, in rows and columns. */
	const box =
		taken &&
		(lay.isWrapped
			? (([left, right]) => ({ top: 0, foot: 0, left, right }))(
					runOf(taken, lay),
				)
			: boxOf(taken, lay));
	/** The middle of what is taken, or of the pane where that is not in sight. */
	const middleOf = () => {
		const x = box && ((box.left + box.right + 1) / 2) * wide - left;
		const y = box && (isLine ? 0 : ((box.top + box.foot + 1) / 2) * high - top);
		const isSeen =
			x !== undefined &&
			y !== undefined &&
			x >= 0 &&
			x <= width &&
			y >= 0 &&
			y <= height;
		return isSeen
			? { x: side + x, y: head + y }
			: { x: side + width / 2, y: head + height / 2 };
	};
	/** What is under that point stays there. */
	const zooms = (
		factor: number,
		{ x, y } = middleOf(),
		/** In values: the place that is at the point then. */
		on = {
			row: Math.min((top + y - head) / high, lay.rows),
			column: Math.min((left + x - side) / wide, lay.columns),
		},
	) => {
		if (!isPicture) return;
		const next = clamp(zoom * factor, 1, largest);
		const then = {
			top: isLine ? 0 : Math.max(on.row * highAt(next) - (y - head), 0),
			left: Math.max(on.column * wideAt(next) - (x - side), 0),
		};
		setZoom(next);
		setOwn(then);
		setRoom(then);
	};
	/** Where somebody points at one that stands out, that one comes to the pointer, and not what is a pixel beside it. */
	const aim = useRef<{ x: number; y: number; in: Tiles; of: Told }>(undefined);
	const meant = () => {
		const { of, x = 0, y = 0 } = pointed ?? {};
		if (!of?.what) return undefined;
		const { box: among, place, what } = of;
		const box = place ? boxAt(place) : among;
		aim.current = { x, y, in: tiles, of: { ...of, what, box } };
		if (place) return { row: place.row + 0.5, column: place.column + 0.5 };
		const [down, across] = [
			(box.top + box.foot + 1) / 2,
			(box.left + box.right + 1) / 2,
		];
		return isLine ? { row: 0, column: down } : { row: down, column: across };
	};
	const zoomsAt = (factor: number, at: { x: number; y: number }) => {
		const on = meant();
		// The pointer is on what is in the middle of its pixel.
		zooms(factor, on ? { x: at.x + 0.5, y: at.y + 0.5 } : at, on);
	};
	/** All of these as large as they can be. */
	const zoomOf = ({ top, foot, left, right }: Box) => {
		const across = fit.width / ((right - left + 1) * ROUND);
		const down = fit.height / ((foot - top + 1) * ROUND);
		return clamp(
			isLine ? across / least : Math.min(across, down) / narrow,
			1,
			largest,
		);
	};
	const fills = (box: Box) => {
		const next = zoomOf(box);
		setZoom(next);
		setOwn({
			top: isLine
				? 0
				: ((box.top + box.foot + 1) / 2) * highAt(next) - height / 2,
			left: ((box.left + box.right + 1) / 2) * wideAt(next) - width / 2,
		});
	};
	const isCloser =
		isPicture &&
		taken !== undefined &&
		box !== undefined &&
		!taken.of &&
		sizeOf(taken, lay) > 1 &&
		zoomOf(box) > zoom * LARGER;
	const isBack = isPicture && zoom > 1;
	const nexts = useEffectEvent(onNext);
	useEffect(() => nexts({ isCloser, isBack }), [isCloser, isBack]);
	const over = useRef<{ x: number; y: number }>(undefined);
	/** What the pointer is on in the picture, and where it is. */
	const [pointed, setPointed] = useState<Spotted & { x: number; y: number }>();
	const points = useEffectEvent(() => {
		const at = over.current;
		const isIn =
			isPicture &&
			at &&
			at.x >= side &&
			at.y >= head &&
			at.x < side + width &&
			at.y < head + height &&
			at.x - side + left < long &&
			at.y - head + top < lay.rows * high;
		setPointed(isIn ? { ...spotUnder(at), ...at } : undefined);
	});
	// Where many share a pixel the one that stands out is told at once, and its place as soon as somebody stays at it.
	const looked = pointed?.of;
	const looksFor =
		looked?.what && Object.values({ ...looked.box, what: looked.what }).join();
	const looks = useEffectEvent((isWanted: () => boolean) => {
		if (looked?.what && !looked.place)
			tiles.cells.finds(looked.box, looked.what, isWanted).catch(() => {});
	});
	useEffect(() => {
		if (!looksFor) return;
		let isOn = true;
		const timer = setTimeout(() => looks(() => isOn), LOOKS);
		return () => {
			isOn = false;
			clearTimeout(timer);
		};
	}, [looksFor]);
	// The picture goes on under a pointer that stays, and a line has another height when more of it has come.
	// biome-ignore lint/correctness/useExhaustiveDependencies: whenever it has been moved
	useEffect(
		() => points(),
		[
			tiles,
			top,
			left,
			high,
			wide,
			isPicture,
			version,
			spans.from,
			spans.to,
			shares,
		],
	);
	useWheel(frame, {
		// A line goes only from side to side: a wheel that only goes up and down moves it too.
		pans: (right, down) => (isLine ? pan(right + down, 0) : pan(right, down)),
		zooms: (factor, at) => zoomsAt(factor, pointOf(at)),
	});
	// From the one to the other somebody stays at what they have taken, or at what is in the middle.
	const was = useRef({
		lay,
		high,
		wide,
		width: 0,
		left,
		zoom,
		middle: [0, 0],
	});
	/** Of what is in sight: a picture does not fill the pane on every side. */
	const middle = [
		(top + Math.min(height, lay.rows * high - top) / 2) / high,
		(left + Math.min(width, long - left) / 2) / wide,
	];
	/** The same value, where all of them lie in another way now. */
	const moved = ({ row, column }: Place) =>
		was.current.lay === lay || !lay.isWrapped
			? { row, column }
			: placeAt(
					lay,
					// The middle of the pane can be beside or under the last of them.
					Math.min(
						nthOf(was.current.lay, {
							row: Math.min(row, was.current.lay.rows - 1),
							column: Math.min(column, was.current.lay.columns - 1),
						}),
						last,
					),
				);
	const changes = useEffectEvent(() => {
		const { middle } = was.current;
		if (!taken) rest.current = moved(rest.current);
		const { row: y, column: x } = moved({
			row: Math.floor(middle[0]),
			column: Math.floor(middle[1]),
		});
		const [row, column] = taken
			? [here.row + 0.5, here.column + 0.5]
			: middle[0] || middle[1]
				? [y + 0.5, x + 0.5]
				: [0, 0];
		setOwn({
			top: clamp(row * high - height / 2, 0, most.top),
			left: clamp(column * wide - width / 2, 0, most.left),
		});
	});
	// Who comes from another array is at the same row of this one.
	const begins = useEffectEvent(() => {
		const from = isLine && begun ? begun.first * wide : left;
		setOwn({ top, left: from });
		if (taken) shows(taken.to, true, from);
	});
	const isMeasured = height > 0;
	useLayoutEffect(() => {
		if (isMeasured) begins();
	}, [isMeasured]);
	const isBegun = useRef(isPicture);
	// Columns become wider where longer numbers come: somebody stays at the same ones, and at the one that they are on.
	const widens = useEffectEvent(() => {
		const before = was.current;
		if (isBegun.current !== isPicture || !before.width) return;
		// A picture is as large as the pane leaves it room for: what was in its middle stays there, unless somebody makes it larger.
		if (isPicture && !isLine) {
			const middle = own.middle ?? before.middle;
			const [row, column] = middle;
			if (before.zoom !== zoom || !(row || column)) return;
			setRoom({ top: 0, left: 0 });
			setOwn({
				top: Math.max(row * high - height / 2, 0),
				left: Math.max(column * wide - width / 2, 0),
				// In a smaller pane it can have to stand nearer to an edge: in a larger one it is back where it was.
				middle,
			});
			return;
		}
		// A line is as wide as the pane, and that as the numbers of its scale leave room: it stays where it is, unless somebody makes it larger.
		if (isLine && before.zoom === zoom)
			setOwn(({ top, left }) => ({ top, left: (left / before.wide) * wide }));
		if (isPicture) return;
		const first = (before.left / before.wide) * wide;
		const { column } = here;
		const isSeen =
			taken &&
			column * before.wide >= before.left - 1 &&
			(column + 1) * before.wide <= before.left + before.width + 1;
		setOwn(({ top }) => ({
			top,
			left: isSeen
				? clamp(first, (column + 1) * wide - width, column * wide)
				: first,
		}));
	});
	// The size of a value in a picture goes by one side of the pane alone: its place by both.
	const sides = isPicture && !isLine ? [width, height] : [0, 0];
	// biome-ignore lint/correctness/useExhaustiveDependencies: whenever they have
	useLayoutEffect(() => widens(), [wide, high, ...sides]);
	useLayoutEffect(() => {
		if (isBegun.current !== isPicture) changes();
		isBegun.current = isPicture;
	}, [isPicture]);
	useLayoutEffect(() => {
		was.current = {
			lay,
			high,
			wide,
			width,
			left,
			zoom,
			middle: top || left ? middle : [0, 0],
		};
	});
	/** No further than it needs to be in sight. */
	const shows = ({ row, column }: Place, isMiddle = false, from = left) => {
		const isOut =
			row * high < top ||
			(row + 1) * high > top + height ||
			column * wide < from ||
			(column + 1) * wide > from + width;
		setOwn(
			isMiddle && isOut
				? {
						top: clamp((row + 0.5) * high - height / 2, 0, most.top),
						left: clamp((column + 0.5) * wide - width / 2, 0, most.left),
					}
				: {
						top: clamp(top, (row + 1) * high - height, row * high),
						left: clamp(from, (column + 1) * wide - width, column * wide),
					},
		);
	};

	// ---- What is taken ----
	/** Where the keys are. */
	const rest = useRef<Place>({ row: 0, column: 0 });
	const here = taken?.to ?? rest.current;
	useEffect(() => {
		if (taken) rest.current = taken.to;
	}, [taken]);
	/** Of the one among those that share a pixel nobody knows it as long as its place is not known. */
	const isKnown = pointed && (!pointed.of || pointed.of.place !== undefined);
	// Of a line only the names of the two rows that are named are asked for.
	const named = [taken && here, isKnown ? pointed : undefined].map(
		(place) => place && servedAt(lay, place).row,
	);
	useEffect(() => {
		if (!isLine) return;
		names?.tiles.wants(
			...[named[0], named[1]].flatMap((row) =>
				row === undefined ? [] : [{ top: row, foot: row, left: 0, right: 0 }],
			),
		);
	}, [isLine, names, named[0], named[1]]);
	const one = (place: Place): Taken => ({ from: place, to: place });
	/** What is told by its number over the columns: the value that the keys are on, and of a line where what is taken begins. */
	const marks = [
		...new Set(
			taken
				? [
						here.column,
						...(isLine
							? [taken.from.column].filter(
									(column) => Math.abs(column - here.column) * wide >= across,
								)
							: []),
					]
				: [],
		),
	];
	useImperativeHandle(hand, () => ({
		goesTo: (place, to, of) => {
			const next: Taken = { from: to ?? place, to: place, of };
			takes(next);
			// Who asks for a stretch of a drawing wants to see that.
			if (to && isPicture && !of) {
				const [left, right] = lay.isWrapped ? runOf(next, lay) : [0, 0];
				fills(
					lay.isWrapped ? { top: 0, foot: 0, left, right } : boxOf(next, lay),
				);
			} else shows(place, true);
		},
		focus: () => grid.current?.focus({ preventScroll: true }),
		closer: () => box && fills(box),
		back: () => zooms(1 / zoom),
	}));
	const within = ({ row, column }: Place): Place => {
		const place = {
			row: clamp(row, 0, lay.rows - 1),
			column: clamp(column, 0, lay.columns - 1),
		};
		return isThere(lay, place) ? place : placeAt(lay, lay.size - 1);
	};
	/** What the press that goes on began, and where the pointer is. */
	const press = useRef<{
		/** Nothing, as long as the pointer has not been moved: then it is the value that it is on. */
		from?: Place;
		at: { x: number; y: number };
		of?: Taken["of"];
		was: Taken | undefined;
	}>(undefined);
	/** The last one, as long as it is looked for where the value stands that was told there. */
	const looking = useRef<typeof press.current>(undefined);
	/** Why that was not found, and how to look again. */
	const [missed, setMissed] = useState<{ why: string; again: () => void }>();
	/** Why something that is wanted now did not come. */
	const why = tiles.why() ?? missed?.why;
	const saysWhy = useEffectEvent(() => why && onTell(why));
	// biome-ignore lint/correctness/useExhaustiveDependencies: whenever it is another one
	useEffect(() => void saysWhy(), [why]);
	const takes = (next: Taken | undefined) => {
		looking.current = undefined;
		setMissed(undefined);
		onTakes(next);
	};
	// Of another plane, and among the numbers, nobody has pressed there.
	// biome-ignore lint/correctness/useExhaustiveDependencies: whenever it is another one
	useEffect(
		() => () => {
			looking.current = undefined;
			setMissed(undefined);
		},
		[tiles, isPicture],
	);
	const pointer = useRef({ x: 0, y: 0 });
	const placeUnder = ({ x, y }: { x: number; y: number }) =>
		within({
			// A pixel is what is in its middle. Up to the very edge: where many values share a pixel, the last one is in it too.
			row: Math.min(
				Math.floor((clamp(y - head + 0.5, 0, height) + top) / high),
				rows.to,
			),
			column: Math.min(
				Math.floor((clamp(x - side + 0.5, 0, width) + left) / wide),
				columns.to,
			),
		});
	/** What is told at the pointer: a value and its place, or what those come to that share a pixel. Of these values, also as long as the plane before is still drawn. */
	const spotUnder = (at: { x: number; y: number }): Spotted => {
		const aimed = aimedAt(at);
		if (aimed) return aimed;
		if (isLine) return lineUnder(at);
		return level ? cellUnder(at, level) : placeUnder(at);
	};
	/** All values that share a pixel of a line, so many pixels beside the pointer. */
	const sharedAt = (at: { x: number; y: number }, n: number): Shared => {
		const under = placeUnder(at).column;
		const each = level ? level.down : Math.ceil(1 / wide);
		const first = (Math.floor(under / each) + n) * each;
		if (first < 0 || first >= lay.columns) return undefined;
		if (level)
			return tiles.cells.at(level, servedAt(lay, { row: 0, column: first }));
		const last = Math.min(first + each, lay.columns) - 1;
		const box = { top: first, foot: last, left: 0, right: 0 };
		const places: Partial<Record<What, number>> = {};
		let [least, greatest]: (string | null)[] = [null, null];
		let [sum, known, odd] = [0, 0, 0];
		for (let i = first; i <= last; i++) {
			const text = tiles.at({ row: i, column: 0 });
			if (text === undefined) return undefined;
			const value = numberIn(text);
			if (!Number.isFinite(value)) {
				odd++;
				// The one that the pointer is the nearest to.
				if (Math.abs(i - under) < Math.abs((places.odd ?? -lay.size) - under))
					places.odd = i;
				continue;
			}
			known++;
			sum += value;
			if (least === null || value < numberIn(least))
				[least, places.least] = [text, i];
			if (greatest === null || value > numberIn(greatest))
				[greatest, places.greatest] = [text, i];
		}
		const mean = known > 0 ? sum / known : null;
		return { box, least, greatest, mean, odd, places };
	};
	/** Who points at a peak of a line means that one. Anywhere else it is told what those on the whole are that share the pixel. */
	const lineUnder = (at: { x: number; y: number }): Spotted => {
		const under = placeUnder(at);
		if (wide >= 1) return under;
		const each = level ? level.down : Math.ceil(1 / wide);
		const pixels = each * wide;
		const near = Math.ceil(NEAR / pixels);
		const around = Math.ceil(USUAL / pixels);
		const all = Array.from({ length: 2 * around + 1 }, (_, i) => {
			const cell = sharedAt(at, i - around);
			return cell ? [{ ...cell, n: i - around }] : [];
		}).flat();
		const own = all.find(({ n }) => n === 0);
		const isNear = ({ n }: { n: number }) => Math.abs(n) <= near;
		const byFar = (a: { n: number }, b: { n: number }) =>
			Math.abs(a.n) - Math.abs(b.n);
		const spotted = (
			{ box, places, ...cell }: (typeof all)[number],
			what: What,
		): Spotted => {
			const text = what === "odd" ? undefined : (cell[what] ?? "");
			const nth = places?.[what];
			if (nth === undefined) return foundIn({ box, what, text });
			const place = { row: 0, column: nth };
			const own = text ?? tiles.at(servedAt(lay, place));
			return foundIn({ box: boxAt(place), what, text: own, place });
		};
		// What is no number has its signs at the foot.
		const on = (at.x - side + left) / wide - 0.5;
		const farOf = ({ n, places }: (typeof all)[number]) =>
			places?.odd === undefined
				? Math.abs(n) * each
				: Math.abs(places.odd - on);
		const odd = all
			.filter((cell) => isNear(cell) && cell.odd > 0)
			.sort((a, b) => farOf(a) - farOf(b))[0];
		if (odd && (at.y > head + high - FOOT || own?.mean === null))
			return spotted(odd, "odd");
		const downAt = at.y - head;
		const met = (["greatest", "least"] as const)
			.flatMap((what) => {
				const ys = all.map((cell) =>
					downOf(numberIn(cell[what] ?? "nan"), spans, high),
				);
				return all.flatMap((cell, i) => {
					if (!isNear(cell)) return [];
					// Of a slope or a step one side is as far out as it is, and then it is no peak.
					const sides = [ys.slice(0, i), ys.slice(i + 1)].flatMap(
						(some) => middleIn(some) ?? [],
					);
					const base = Math[what === "greatest" ? "min" : "max"](...sides);
					const strays = middleIn(ys.map((y) => Math.abs(y - base))) ?? 0;
					const out = what === "greatest" ? base - ys[i] : ys[i] - base;
					const beyond = what === "greatest" ? base - downAt : downAt - base;
					// On the way from where the line is usually to its tip, or right at that.
					const isOn = beyond > 2 && beyond < out + TIP;
					// However high the pointer is, where it is right over or under one that stands alone.
					const isUnder =
						Math.abs(cell.n) * pixels <= UNDER && out > strays * LONELY;
					return out >= STANDS && (isOn || isUnder)
						? [{ cell, what, n: Math.abs(cell.n) + (isOn ? 0 : near + 1), out }]
						: [];
				});
			})
			.sort((a, b) => byFar(a, b) || b.out - a.out)[0];
		if (met) return spotted(met.cell, met.what);
		// Of a few that share a pixel each is told as it is.
		if (!own || own.least === null || own.greatest === null) return under;
		if (!level && each <= FEW) return under;
		const { box, mean, least, greatest, odd: none } = own;
		return aboutIn(under, box, mean ?? 0, [least, greatest], none);
	};
	/** What those are on the whole that share a pixel, where none of them stands out. */
	const aboutIn = (
		under: Place,
		box: Box,
		mean: number,
		ends: readonly [least: string, greatest: string],
		odd: number,
	): Spotted => {
		const text = ends[0] === ends[1] ? ends[0] : undefined;
		// All of them are the same: then it is this one too, unless it can be one that is no number.
		if (text !== undefined && odd === 0)
			return { ...under, of: { box, text, place: under } };
		return { ...under, of: { box, text, about: { mean, ends }, odd } };
	};
	/** The box of one value, as the service has it. */
	const boxAt = (place: Place): Box => {
		const { row, column } = servedAt(lay, place);
		return { top: row, foot: row, left: column, right: column };
	};
	/** That one with its place, as far as it is known: until then it is about there. */
	const foundIn = (
		of: Told,
		about = thereOf({
			row: Math.floor((of.box.top + of.box.foot) / 2),
			column: Math.floor((of.box.left + of.box.right) / 2),
		}),
	): Spotted => {
		const found = tiles.cells.found(of.box, of.what);
		const place = of.place ?? (found && thereOf(found.place));
		return { ...(place ?? about), of: { ...of, ...found, place } };
	};
	/** While somebody makes it larger they still mean the same, until it can be met by itself: unless the pointer goes on, or what is under it. */
	const aimedAt = ({ x, y }: { x: number; y: number }) => {
		const aimed = aim.current;
		if (aimed?.x !== x || aimed.y !== y || aimed.in !== tiles) return undefined;
		if (isLine ? wide >= 1 : Math.min(wide, high) >= SMALL) return undefined;
		const beside = (at: number, from: number, to: number, unit: number) =>
			Math.max(from * unit - at, at - (to + 1) * unit);
		const { box } = aimed.of;
		const far = isLine
			? beside(x - side + left, box.top, box.foot, wide)
			: Math.max(
					beside(x - side + left, box.left, box.right, wide),
					beside(y - head + top, box.top, box.foot, high),
				);
		return far <= NEAR + 2 ? foundIn(aimed.of) : undefined;
	};
	/** What a cell of a picture has its colour from. */
	const cellUnder = (at: { x: number; y: number }, level: Level): Spotted => {
		const cellAt = (at: { x: number; y: number }) => {
			const under = placeUnder(at);
			const cell = tiles.cells.at(level, servedAt(lay, under), shares);
			return cell && { ...cell, under };
		};
		let cell = cellAt(at);
		// One that is a pixel large could hardly be met: who is right beside it means it, where there is nothing else.
		if (
			!cell?.what &&
			Math.min(wide * level.along, high * level.down) < SMALL
		) {
			const all = BESIDES.flatMap(({ x, y }) => {
				const one = cellAt({ x: at.x + x, y: at.y + y });
				return one?.what ? [one] : [];
			});
			const farOf = ({ what, mean, ...one }: (typeof all)[number]) => {
				const text = what === undefined || what === "odd" ? null : one[what];
				return text === null
					? Number.POSITIVE_INFINITY
					: Math.abs(numberIn(text) - (mean ?? 0));
			};
			// The nearest one, unless another is much stronger.
			let best = all[0];
			for (const one of all) if (farOf(one) > farOf(best) * 2) best = one;
			cell = best ?? cell;
		}
		if (!cell) return placeUnder(at);
		const { under, box, what, mean, least, greatest, odd } = cell;
		if (what === "odd") return foundIn({ box, what }, under);
		if (what) return foundIn({ box, what, text: cell[what] ?? "" }, under);
		if (least === null || greatest === null || mean === null) return under;
		return aboutIn(under, box, mean, [least, greatest], odd);
	};
	/** A place of the service, as the values lie in the pane. */
	const thereOf = (place: Place) =>
		lay.isWrapped ? placeAt(lay, place.row) : place;
	const draws = () => {
		if (!press.current) return;
		const { from, of, at } = press.current;
		const now = pointer.current;
		if (!from && Math.hypot(now.x - at.x, now.y - at.y) < STILL) {
			const spot: Spotted = of ? placeUnder(at) : spotUnder(at);
			const looked = spot.of;
			if (looked?.about) {
				const { top, foot, left, right } = looked.box;
				return takes({
					from: thereOf({ row: top, column: left }),
					to: thereOf({ row: foot, column: right }),
				});
			}
			if (!looked?.what || looked.place)
				return takes({
					...one({ row: spot.row, column: spot.column }),
					of,
				});
			// Its place is not known yet: it is taken as soon as it is, unless somebody has gone on.
			if (looking.current !== press.current)
				finds(press.current, { box: looked.box, what: looked.what });
			return;
		}
		press.current.from ??= placeUnder(at);
		takes({ from: press.current.from, to: placeUnder(now), of });
	};
	const finds = (pressed: typeof press.current, { box, what }: Told) => {
		// Until then nothing is taken: what was would be copied as what somebody has just pressed on.
		takes(undefined);
		looking.current = pressed;
		const isWanted = () => looking.current === pressed;
		tiles.cells.finds(box, what, isWanted).then(
			(found) => {
				if (found && isWanted()) takes(one(thereOf(found.place)));
			},
			(error: Error) => {
				if (isWanted())
					setMissed({
						why: error.message,
						again: () => finds(pressed, { box, what }),
					});
			},
		);
	};
	// What has moved under a pointer that stays is taken too, up to the very last row.
	const follows = useEffectEvent(draws);
	// biome-ignore lint/correctness/useExhaustiveDependencies: whenever it has been moved
	useEffect(() => follows(), [top, left]);
	const goesOn = useEffectEvent(() => {
		const { x, y } = pointer.current;
		const beyond = (at: number, from: number, to: number) =>
			at < from ? at - from : at > to ? at - to : 0;
		const [right, down] = [
			press.current?.of === "rows" ? 0 : beyond(x, side, side + width),
			press.current?.of === "columns" ? 0 : beyond(y, head, head + height),
		];
		if (right || down) pan(-right * PART, -down * PART);
	});
	const [isDrawn, setDrawn] = useState(false);
	useEffect(() => {
		if (!isDrawn) return;
		const timer = setInterval(() => goesOn(), HELD);
		return () => clearInterval(timer);
	}, [isDrawn]);
	const lets = () => {
		press.current = undefined;
		setDrawn(false);
	};
	const pointOf = (event: { clientX: number; clientY: number }) => {
		const box = grid.current?.getBoundingClientRect();
		return {
			x: event.clientX - (box?.left ?? 0),
			y: event.clientY - (box?.top ?? 0),
		};
	};
	const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
		if (event.button !== 0 || isEmpty) return;
		const at = pointOf(event);
		pointer.current = at;
		const isOver = at.y < head;
		if (at.x < side && isOver) return takes(all);
		// Who begins at the scale of a line begins at its first value in sight.
		const isBeside = at.x < side && !isLine;
		if (at.y - head + top >= lay.rows * high || at.x - side + left >= long)
			return takes(undefined);
		const of = isBeside
			? "rows"
			: isOver && !lay.isWrapped
				? "columns"
				: undefined;
		// Over a wrapped one there is no column: the numbers only count on.
		if (isOver && lay.isWrapped) return;
		event.currentTarget.setPointerCapture(event.pointerId);
		press.current = {
			from: event.shiftKey && taken ? taken.from : undefined,
			at,
			of: event.shiftKey && taken ? (taken.of ?? of) : of,
			was: taken,
		};
		setDrawn(true);
		draws();
	};
	const all: Taken = {
		from: { row: 0, column: 0 },
		to: { row: Math.max(lay.rows - 1, 0), column: lay.columns - 1 },
		of: "rows",
	};

	/** Places are counted from 0 in a script, and the rows and columns of a grid from 1: so the cell says its own. */
	const spoken = (place: Place) => {
		// Not what is still drawn of the plane before.
		const text = tiles.at(servedAt(lay, place));
		const at = lay.isWrapped
			? lay.size > 1 && nthOf(lay, place)
			: `${place.row}, ${place.column}`;
		const value =
			text !== undefined
				? shownOf(text, form)
				: why
					? "Not read"
					: "Being read";
		return [
			value,
			at !== false && `at ${at}`,
			names?.of(servedAt(lay, place).row),
		]
			.filter(Boolean)
			.join(", ");
	};

	// ---- The keys ----
	/** One screen of it. */
	const page = Math.max(Math.floor(height / high) - 1, 1);
	const reached = (event: KeyboardEvent): Place | undefined => {
		const { key } = event;
		const isFar = isMod(event);
		const { row, column } = here;
		const nth = nthOf(lay, here);
		switch (key) {
			case "ArrowUp":
				return { row: isFar ? 0 : row - 1, column };
			case "ArrowDown":
				return { row: isFar ? lay.rows - 1 : row + 1, column };
			case "ArrowLeft":
			case "ArrowRight": {
				const by = key === "ArrowLeft" ? -1 : 1;
				if (isFar) return { row, column: by < 0 ? 0 : lay.columns - 1 };
				// From the end of a row that is wrapped to the next one.
				return lay.isWrapped
					? placeAt(lay, clamp(nth + by, 0, lay.size - 1))
					: { row, column: column + by };
			}
			case "PageUp":
			case "PageDown": {
				const by = key === "PageUp" ? -1 : 1;
				return isLine
					? {
							row,
							column:
								column + by * Math.ceil((columns.to - columns.from) * LEAP),
						}
					: { row: row + by * page, column };
			}
			case "Home":
				return { row: isFar ? 0 : row, column: 0 };
			case "End":
				return { row: isFar ? lay.rows - 1 : row, column: lay.columns - 1 };
		}
	};
	const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
		const { key, shiftKey, altKey } = event;
		const letter = key.toLowerCase();
		if (
			onPlane &&
			altKey &&
			!isMod(event) &&
			/^(?:Arrow|Page)(?:Up|Down)$/.test(key)
		)
			onPlane(key.endsWith("Up") ? 1 : -1, key.startsWith("Page"));
		else if (key === "Escape" && isEmpty && onLeave) onLeave();
		else if (altKey || isEmpty) return;
		else if (key === "Escape" && press.current) {
			takes(press.current.was);
			lets();
		} else if (key === "Escape" && (taken || looking.current)) takes(undefined);
		else if (key === "Escape" && isBack) zooms(1 / zoom);
		else if (key === "Escape" && onLeave) onLeave();
		else if (isMod(event) && letter === "a") takes(all);
		else if (isMod(event) && letter === "c") onCopy();
		else if (isMod(event) && letter === "f") onField();
		else if (isPicture && !isMod(event) && ["+", "=", "-", "0"].includes(key)) {
			zooms(key === "0" ? 1 / zoom : key === "-" ? 1 / GROWS : GROWS);
		} else {
			const next = reached(event);
			if (!next) return;
			// The first key shows where the keys are: where they were, or in what is in sight.
			const isSeen =
				here.row >= rows.from &&
				here.row <= rows.to &&
				here.column >= columns.from &&
				here.column <= columns.to;
			const to = within(
				taken || isMod(event) || key.startsWith("Page")
					? next
					: isSeen
						? here
						: { row: rows.from, column: columns.from },
			);
			takes(shiftKey && taken ? { ...taken, to } : one(to));
			shows(to);
		}
		event.preventDefault();
		event.stopPropagation();
	};
	/** The value that the pointer is on. */
	const said =
		pointed &&
		(pointed.of ? pointed.of.text : tiles.at(servedAt(lay, pointed)));
	const { about, box: among } = pointed?.of ?? {};
	/** What is nearer to each other than this stands at the same height of a line. */
	const apart = (spans.to - spans.from) / 100;
	return (
		<div ref={frame} className="relative min-h-0 flex-1">
			<div
				ref={grid}
				data-slot="array-values"
				data-takes-keys
				role="grid"
				aria-label={
					isPicture
						? `${name}, a ${isLine ? "line" : "picture"} of its values`
						: name
				}
				aria-readonly
				aria-multiselectable
				aria-rowcount={lay.rows + 1}
				aria-colcount={lay.columns + 1}
				aria-activedescendant={taken ? cellId(here) : undefined}
				tabIndex={0}
				onKeyDown={onKeyDown}
				onFocus={() => {
					// Who comes with the keys is on a cell, as in a spreadsheet.
					if (
						!taken &&
						!isEmpty &&
						!document.documentElement.matches("[data-pointer]")
					)
						onTakes(one(within({ row: rows.from, column: columns.from })));
				}}
				onPointerDown={onPointerDown}
				onPointerMove={(event) => {
					over.current = pointOf(event);
					if (isPicture) points();
					if (!press.current) return;
					if (!(event.buttons & 1)) return lets();
					pointer.current = pointOf(event);
					draws();
				}}
				onPointerLeave={() => {
					over.current = undefined;
					setPointed(undefined);
				}}
				onPointerUp={lets}
				onDoubleClick={(event) => {
					const at = pointOf(event);
					if (at.x >= side && at.y >= head) zoomsAt(CLOSER, at);
				}}
				onPointerCancel={lets}
				className="group/values absolute inset-0 touch-none select-none overflow-clip text-sm tabular-nums outline-none"
			>
				{!isEmpty && lay.columns > 1 && (
					<div
						role="row"
						aria-rowindex={1}
						className={cn(
							"absolute top-0 z-10 overflow-clip bg-ink text-quiet text-xs",
							!isPicture && "border-line-2 border-b",
						)}
						style={{
							left: side,
							// Over a drawing the last number has the room beside it too.
							width: isPicture ? width + BESIDE : Math.min(width, long - left),
							height: head,
						}}
					>
						{heads(columns, wide, across, marks).map((column) => {
							const isOn = marks.includes(column);
							const half = halfOf(column);
							const at = (column + 0.5) * wide - left;
							// The end of a number is another number, and one that is moved to be whole can come to stand on the next.
							if (
								isPicture &&
								!isOn &&
								((column > 0 && at !== overAt(column)) ||
									marks.some(
										(n) => Math.abs(overAt(n) - at) < halfOf(n) + half + BESIDE,
									))
							)
								return null;
							return (
								<Head
									key={column}
									role="columnheader"
									aria-colindex={column + 2}
									aria-colindextext={String(column)}
									isOn={isOn}
									className={cn(
										"h-full items-center",
										isPicture
											? "justify-center"
											: isText
												? "justify-start"
												: "justify-end",
									)}
									style={{
										left: isPicture
											? overAt(column)
											: Math.round(column * wide - left),
										width: isPicture ? 0 : wide,
										paddingInline: isPicture ? 0 : BESIDE,
									}}
								>
									{number(column)}
								</Head>
							);
						})}
					</div>
				)}
				<div
					role="presentation"
					className={cn(
						"absolute left-0 overflow-clip",
						// These are still of the plane before.
						drawn !== tiles && "opacity-50 transition-opacity delay-75",
					)}
					style={{
						top: head,
						width: side + Math.min(width, long - left) + behind.x,
						height: height + behind.y,
					}}
				>
					{isLine && taken && (
						<div
							className="absolute overflow-clip"
							style={{ left: side, width, height: high }}
						>
							<Run
								run={runOf(taken, lay)}
								here={here.column}
								{...{ wide, left, width }}
							/>
						</div>
					)}
					{reach && isDrawnOnce && (
						<Scale all={scale} reach={reach} height={high} side={side} />
					)}
					{counts > 0 &&
						!isLine &&
						!isEmpty &&
						heads(
							rows,
							high,
							isSquare && isPicture ? across : isPicture ? 30 : 22,
							taken ? [here.row] : [],
						).map((row) => {
							const at = row * high - top + (high - ROW) / 2;
							const isOn = taken !== undefined && here.row === row;
							// Each stands at the middle of its row, and only the first one has to stand a little lower to be whole.
							if (isPicture && at < -4 && row > 0 && !isOn) return null;
							return (
								<Head
									key={row}
									role="rowheader"
									isOn={isOn}
									className="left-0 z-10 items-center justify-end gap-2.25 bg-ink"
									style={{
										top: isPicture ? Math.max(at, -4) : at,
										height: ROW,
										width: side,
										paddingInline: BESIDE,
									}}
								>
									<span>{number(lay.isWrapped ? row * lay.columns : row)}</span>
									{called > 0 && (
										<span
											className="truncate text-left"
											style={{ width: side - counts - BESIDE }}
										>
											{names?.of(row)}
										</span>
									)}
								</Head>
							);
						})}
					{isPicture && !isLine && (isMissing || colours) && (
						<div
							className="absolute overflow-clip"
							style={{
								left: side,
								width: width + behind.x,
								height: height + behind.y,
								// Somebody takes it for all there is where it is as small as it can be: it fades out to where it goes on.
								maskImage: zoom === 1 ? fadesOf(most, top, left) : undefined,
								maskComposite: "intersect",
							}}
						>
							{isMissing && (
								<i
									aria-hidden
									data-slot="array-gap"
									// Hatched: the lowest values are as dark as a plain field would be.
									className={cn("absolute top-0 left-0", COMES)}
									style={{
										width: long - left,
										height: lay.rows * high - top,
									}}
								/>
							)}
							{colours && (
								<Picture
									tiles={drawn}
									version={version}
									box={{
										top: rows.from,
										foot: rows.to,
										left: columns.from,
										right: columns.to,
									}}
									unit={{ x: wide, y: high }}
									{...{ top, left, colours, level, shares }}
									isLate={isMissing}
									width={Math.min(width, long - left) + behind.x}
									height={Math.min(height, lay.rows * high - top) + behind.y}
								/>
							)}
						</div>
					)}
					{isLine && !isEmpty && (
						<div
							className="absolute overflow-clip"
							style={{ left: side, width, height: high }}
						>
							{(isLate || (isMissing && isDrawnOnce)) &&
								gaps.map(([from, to]) => (
									<i
										key={from}
										aria-hidden
										data-slot="array-gap"
										className={cn("absolute inset-y-2", COMES)}
										style={{
											left: from * wide - left,
											width: (to - from + 1) * wide,
										}}
									/>
								))}
							{/* At first it does not grow piece by piece before somebody's eyes, unless that takes long. */}
							{isDrawnOnce && (
								<Line
									tiles={drawn}
									version={version}
									reach={spans}
									// Where it is so large that a value is wide, it goes on to the next one beyond the edge.
									from={Math.max(columns.from - 1, 0)}
									to={Math.min(columns.to + 1, lay.columns - 1)}
									unit={wide}
									level={level}
									most={rough}
									left={left}
									width={Math.min(width, long - left)}
									height={high}
								/>
							)}
							{pointed && (
								<i
									aria-hidden
									className="absolute inset-y-0 w-px bg-outline"
									style={{ left: (pointed.column + 0.5) * wide - left }}
								/>
							)}
							{[taken && here, pointed].map(
								(place, i) =>
									place && (
										<Spot
											key={i === 0 ? "here" : "pointed"}
											x={(place.column + 0.5) * wide - left}
											y={downOf(
												i === 1 && about
													? about.mean
													: numberIn(
															i === 0 ? drawn.at(servedAt(lay, place)) : said,
														),
												spans,
												high,
											)}
											isHere={i === 0}
										/>
									),
							)}
						</div>
					)}
					{isPicture && !isLine && pointed?.of?.what && pointed.of.place && (
						<Meant
							x={side + (pointed.column + 0.5) * wide - left}
							y={(pointed.row + 0.5) * high - top}
							size={Math.max(wide, high)}
							at={{ x: pointed.x, y: pointed.y - head }}
						/>
					)}
					{taken &&
						!lay.isWrapped &&
						(isPicture ||
							taken.of !== undefined ||
							taken.from.row !== taken.to.row ||
							taken.from.column !== taken.to.column) && (
							<div
								className="pointer-events-none absolute z-5 overflow-clip"
								style={{ left: side, width, height }}
							>
								<Frame
									{...{ taken, lay, unit: { x: wide, y: high }, top, left }}
									{...{ width, height }}
									// Round numbers there is room for it, and squares of a picture can be as small as the line is wide.
									beyond={isPicture ? 1.5 : 0}
								/>
							</div>
						)}
					{isPicture && taken && (
						<div
							role="row"
							aria-rowindex={here.row + 2}
							aria-rowindextext={String(here.row)}
							className="sr-only"
						>
							<span
								id={cellId(here)}
								role="gridcell"
								aria-colindex={here.column + 2}
								aria-colindextext={String(here.column)}
								aria-label={spoken(here)}
								aria-selected
							>
								{drawn.at(servedAt(lay, here))}
							</span>
						</div>
					)}
					{!isPicture &&
						range(rows).map((row) => (
							<div
								key={row}
								role="row"
								aria-rowindex={row + 2}
								aria-rowindextext={String(
									lay.isWrapped ? row * lay.columns : row,
								)}
								className="absolute inset-x-0"
								style={{ top: row * high - top, height: high }}
							>
								{range(columns)
									.filter((column) => isThere(lay, { row, column }))
									.map((column) => {
										const place = { row, column };
										// From one whole pixel to another, or the ground would show between two colours.
										const from = Math.round(column * wide - left);
										const across =
											Math.round((column + 1) * wide - left) - from;
										return (
											<Cell
												key={column}
												id={cellId(place)}
												label={
													here.row === row && here.column === column
														? spoken(place)
														: undefined
												}
												index={column + 2}
												text={drawn.at(servedAt(lay, place))}
												form={form}
												kind={kind}
												colours={lay.isWrapped ? undefined : tints}
												isTaken={
													taken !== undefined && isTaken(taken, lay, place)
												}
												isHere={
													taken !== undefined &&
													!isAlone &&
													here.row === row &&
													here.column === column
												}
												// The beginning of a number is another number.
												isCut={from < -1 || from + across > width + 1}
												room={Math.floor(
													(wide - 2 * BESIDE) / pane.digit + 0.1,
												)}
												left={side + from}
												width={across}
											/>
										);
									})}
							</div>
						))}
				</div>
				{/* The cell that the keys are on says where somebody is, and where there is none the edge does. */}
				{!taken && (
					<i
						aria-hidden
						className="pointer-events-none absolute inset-1 z-40 hidden rounded-lg border-[1.5px] border-outline group-focus-visible/values:block"
					/>
				)}
				{isEmpty && (
					<div role="row" className="grid h-full place-content-center p-6">
						<div role="gridcell" className="text-center text-quiet">
							No values
						</div>
					</div>
				)}
			</div>
			{pointed && (said !== undefined || about) && (
				<p
					aria-hidden
					data-slot="array-pointed"
					className="pointer-events-none absolute z-40 flex gap-2 whitespace-nowrap rounded-md bg-ink-2 px-2 py-1 text-quiet text-xs tabular-nums shadow-pop"
					style={{
						// Beside the pointer, and no further than there is room.
						left: pointed.x + 14,
						transform: `translateX(max(${-pointed.x - 6}px, min(0px, calc(${pane.width - pointed.x - 22}px - 100%))))`,
						...(pointed.y > pane.height - 60
							? { bottom: pane.height - pointed.y + 10 }
							: { top: pointed.y + 18 }),
					}}
				>
					{isKnown && names?.of(servedAt(lay, pointed).row) && (
						<span>{names.of(servedAt(lay, pointed).row)}</span>
					)}
					{/* Its room is kept: nothing moves when it is known. */}
					<span
						className={cn(pointed.of?.what && !pointed.of.place && "invisible")}
					>
						{lay.isWrapped
							? about && among
								? `${number(among.top)}–${number(among.foot)}`
								: number(nthOf(lay, pointed))
							: about && among
								? `${fromTo(among.top, among.foot)}, ${fromTo(among.left, among.right)}`
								: `${pointed.row}, ${pointed.column}`}
					</span>
					{said !== undefined && (
						<span className="text-chalk">
							{isLine ? endText(said, apart) : shownOf(said, form)}
						</span>
					)}
					{about && said === undefined && (
						<>
							<span className="text-chalk">
								{dtype === "bool" ? "true" : "mean"}{" "}
								{meanIn(about.mean, ...about.ends)}
							</span>
							{dtype !== "bool" && (
								<span>
									{about.ends
										.map((text) =>
											isLine ? endText(text, apart) : shownOf(text, form),
										)
										.join(" to ")}
								</span>
							)}
						</>
					)}
					{(pointed.of?.odd ?? 0) > 0 && (
						<span className="text-warning">
							{number(pointed.of?.odd ?? 0)} {odds}
						</span>
					)}
				</p>
			)}
			{why && (
				<PartFails
					why={why}
					onAgain={() => {
						grid.current?.focus({ preventScroll: true });
						if (missed) missed.again();
						else tiles.again();
					}}
				/>
			)}
			<div
				className="pointer-events-none absolute right-0 z-30 [--bar:var(--outline)]"
				style={{
					left: side,
					top: head,
					// Right under a line that does not fill the pane.
					bottom: isLine ? Math.max(pane.height - head - high - BAR, 0) : 0,
				}}
			>
				<Bars
					across={{
						bar: barOf(
							left + width / 2,
							1,
							Math.max(long, left + width),
							width,
						),
						onGoes: (to) => void pan(left - (to - width / 2), 0),
					}}
					along={{
						bar: barOf(
							top + height / 2,
							1,
							Math.max(lay.rows * high, top + height),
							height,
						),
						onGoes: (to) => void pan(0, top - (to - height / 2)),
					}}
				/>
			</div>
		</div>
	);
}

/** From there on, to the edge behind which there is more. */
const FADES = 36;
const fadesOf = (
	most: { top: number; left: number },
	top: number,
	left: number,
) =>
	[
		["bottom", most.top - top],
		["top", top],
		["right", most.left - left],
		["left", left],
	]
		.filter(([, more]) => Number(more) > 1)
		.map(
			([to]) =>
				`linear-gradient(to ${to}, #000 calc(100% - ${FADES}px), transparent)`,
		)
		.join(", ") || undefined;

/** It is on its way. */
const COMES =
	"animate-pulse bg-[repeating-linear-gradient(135deg,var(--fill-hover)_0_1.5px,transparent_1.5px_7px)] motion-reduce:animate-none";
/** The one in the middle of all that are numbers, where there is one. */
const middleIn = (all: readonly number[]): number | undefined => {
	const some = all.filter(Number.isFinite).sort((a, b) => a - b);
	return some[some.length >> 1];
};
/** "688–691", and of one "688". */
const fromTo = (from: number, to: number) =>
	from === to ? `${from}` : `${from}–${to}`;

/** Which numbers stand beside the rows or over the columns: those that have room, and always those that somebody needs. */
function heads(
	{ from, to }: { from: number; to: number },
	unit: number,
	room: number,
	/** The one with the keys, and the other end of what is taken of a line. */
	marks: readonly number[],
) {
	const step = stepOf(unit, room);
	const first = Math.ceil(from / step) * step;
	const all = Array.from(
		{ length: Math.max(Math.floor((to - first) / step) + 1, 0) },
		(_, i) => first + i * step,
	);
	const needed = step > 1 ? marks.filter((n) => n >= from && n <= to) : [];
	return [
		...all.filter((n) => needed.every((m) => Math.abs(n - m) * unit >= room)),
		...needed,
	];
}

const Head = ({
	isOn,
	className,
	...props
}: ComponentProps<"span"> & { isOn: boolean }) => (
	<span
		className={cn(
			"absolute flex whitespace-nowrap text-quiet text-xs",
			isOn && "text-chalk",
			className,
		)}
		{...props}
	/>
);

function Cell({
	id,
	label,
	index,
	text,
	form,
	kind,
	colours,
	isTaken,
	isHere,
	isCut,
	room,
	left,
	width,
}: {
	id: string;
	/** What is said of the one that the keys are on. */
	label: string | undefined;
	index: number;
	/** As the service gives it; undefined while it is on its way. */
	text: string | undefined;
	form: Form;
	kind: "number" | "text" | "sequence" | "bool";
	colours?: Colours;
	isTaken: boolean;
	isHere: boolean;
	/** The edge of the pane goes through it. */
	isCut: boolean;
	/** So many letters of a number have room: one with more would pass for another. */
	room: number;
	left: number;
	width: number;
}) {
	const value = numberIn(text);
	const isOdd = text !== undefined && /^-?(?:nan|inf)$/.test(text);
	const isText = kind === "text" || kind === "sequence";
	const shown = text === undefined ? "" : shownOf(text, form);
	const colour =
		colours && text !== undefined && Number.isFinite(value)
			? colourOf(colours, value)
			: undefined;
	return (
		<span
			id={id}
			role="gridcell"
			aria-label={label}
			aria-colindex={index}
			aria-colindextext={String(index - 2)}
			aria-selected={isTaken}
			className={cn(
				"absolute flex h-full items-center",
				isText ? "justify-start" : "justify-end",
				isTaken &&
					"forced-colors:bg-[Highlight]! forced-colors:text-[HighlightText] forced-colors:forced-color-adjust-none",
				// What has a colour keeps it: round the whole block is a line.
				isTaken && !colour && "bg-select-wash",
				kind === "sequence" && "font-mono text-xs",
				// What is false is what is not there.
				kind === "bool" && text === "false" && "text-quiet",
				isHere &&
					"shadow-[inset_0_0_0_1.5px_var(--chalk)] forced-colors:outline-2",
				isOdd && !isText && "text-warning",
			)}
			style={{
				left,
				width,
				paddingInline: BESIDE,
				backgroundColor: colour,
			}}
		>
			{text === undefined ? (
				<i aria-hidden className="h-2 w-2/3 animate-late rounded-sm bg-fill" />
			) : (
				<span
					className={cn(
						"truncate whitespace-pre",
						isCut && !isText && "invisible",
					)}
				>
					{!isText && shown.length > room ? "…" : shown}
				</span>
			)}
		</span>
	);
}

/** What the line goes up and down by. */
const Scale = ({
	all,
	reach,
	height,
	side,
}: {
	all: readonly { value: number; text: string }[];
	reach: Reach;
	height: number;
	side: number;
}) =>
	all.map(({ value, text }) => (
		<div
			key={value}
			aria-hidden
			data-slot="array-tick"
			className="absolute inset-x-0 flex h-0 items-center text-quiet text-xs"
			style={{ top: downOf(value, reach, height) }}
		>
			<span
				className="shrink-0 text-right"
				style={{ width: side, paddingInline: BESIDE }}
			>
				{text}
			</span>
			<i
				className={cn(
					"flex-1 border-t forced-colors:border-[GrayText]",
					value === 0 ? "border-line-2" : "border-line",
				)}
			/>
		</div>
	));

/** So far beyond the pane what is taken still goes, in pixels: its edge is not seen there. */
const OUT = 8;
/** No browser draws anything that is many millions of pixels long. */
const spanOf = (from: number, to: number, most: number) => {
	const [a, b] = [clamp(from, -OUT, most + OUT), clamp(to, -OUT, most + OUT)];
	return { left: a, width: b - a };
};
/** What is taken of a line, and where the keys are in it. */
const Run = ({
	run: [first, last],
	here,
	wide,
	left,
	width,
}: {
	run: readonly [number, number];
	here: number;
	wide: number;
	left: number;
	width: number;
}) => (
	<>
		{last > first && (
			<i
				aria-hidden
				data-slot="array-run"
				className="absolute inset-y-0 bg-select-wash forced-colors:border-2 forced-colors:border-[Highlight]"
				style={spanOf(first * wide - left, (last + 1) * wide - left, width)}
			/>
		)}
		<i
			aria-hidden
			className="absolute inset-y-0 -ml-px w-px bg-chalk forced-colors:bg-[Highlight]"
			style={{ left: (here + 0.5) * wide - left }}
		/>
	</>
);

/** The value that the keys or the pointer are on. */
const Spot = ({ x, y, isHere }: { x: number; y: number; isHere: boolean }) =>
	Number.isFinite(y) && (
		<i
			aria-hidden
			data-slot="array-spot"
			className={cn(
				"absolute size-2 rounded-full border-[1.5px] border-chalk",
				isHere ? "bg-chalk" : "bg-ink",
			)}
			style={{ left: x - 4, top: y - 4 }}
		/>
	);

/** Round the small one that is told, where it is beside the pointer and not under it. */
const Meant = ({
	x,
	y,
	size,
	at,
}: {
	x: number;
	y: number;
	size: number;
	at: { x: number; y: number };
}) =>
	size < SMALL &&
	Math.max(Math.abs(x - at.x - 0.5), Math.abs(y - at.y - 0.5)) > 1 && (
		<i
			aria-hidden
			data-slot="array-meant"
			className="absolute size-2.25 rounded-[3px] border border-chalk shadow-[0_0_0_1px_var(--ink)]"
			style={{ left: x - 4.5, top: y - 4.5 }}
		/>
	);

/** Round what is taken in the picture, whose colours have to stay as they are. */
function Frame({
	taken,
	lay,
	unit,
	top,
	left,
	width,
	height,
	beyond,
}: {
	taken: Taken;
	lay: Lay;
	unit: { x: number; y: number };
	top: number;
	left: number;
	width: number;
	height: number;
	beyond: number;
}) {
	const box = boxOf(taken, lay);
	const x = Math.round(box.left * unit.x - left);
	const y = Math.round(box.top * unit.y - top);
	const down = spanOf(
		y - beyond,
		Math.round((box.foot + 1) * unit.y - top) + beyond,
		height,
	);
	return (
		<i
			aria-hidden
			data-slot="array-frame"
			className="pointer-events-none absolute border-[1.5px] border-chalk shadow-[0_0_0_1.5px_var(--ink)] forced-colors:border-[Highlight]"
			style={{
				...spanOf(
					x - beyond,
					Math.round((box.right + 1) * unit.x - left) + beyond,
					width,
				),
				top: down.left,
				height: down.width,
			}}
		/>
	);
}
