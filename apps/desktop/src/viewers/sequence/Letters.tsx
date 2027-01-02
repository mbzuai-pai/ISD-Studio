// biome-ignore-all lint/a11y/useSemanticElements: the letters are painted, and only the one that somebody is on is there: no table's cells
// biome-ignore-all lint/a11y/useFocusableInteractive: the grid has the keyboard, and says which letter it is on
// The letters of sequences: a record in each row with what belongs together under each other, or one record in lines, as it is read. They
// are painted on a canvas, each on a tint of its colour; where they are too small to be read only the colours are left.
import { Undo2 } from "lucide-react";
import {
	type KeyboardEvent,
	type PointerEvent,
	type Ref,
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
import { parseColour } from "@/design-system/colour";
import { useDelayedFlag } from "@/design-system/components/useDelayedFlag";
import { isMod } from "@/design-system/shortcuts";
import { useTheme } from "@/design-system/theme";
import { cn } from "@/lib/utils";
import { Bars, type Mark } from "../Bars";
import { PartFails } from "../reading";
import { Tool } from "../structure/Tool";
import { barOf } from "../thumb";
import { useWheel } from "../wheel";
import { arrowOf, type Frame, imageOf, outlineOf, paintsOf } from "./paint";
import {
	type Box,
	boxOf,
	foundIn,
	type Hit,
	isCaret,
	isGap,
	isQuiet,
	isSameTurned,
	isUnknown,
	type Kind,
	type Lay,
	many,
	number,
	type Place,
	partnerOf,
	type Run,
	reversed,
	runsOf,
	type Taken,
	TOGETHER,
	toggled,
	type Unit,
} from "./sequence";
import type { Known, Sheet } from "./sheet";

/** A letter is so wide, in pixels: where it can be read, where it is comfortable, and at most. */
const READABLE = 8;
const USUAL = 10;
const LARGEST = 16;
/** Smaller than a pixel nothing would be told apart, and a row takes two. */
const LEAST = 1;
const LOWEST = 2;
/** A row with letters, and a line of a record with the room under it. */
const ROW = 22;
const LINE = 26;
/** What the brackets under a row take. */
const BRACKETS = 17;
/** Between the letters that stand together in a line. */
const GAP = 8;
const HEAD = 24;
const BAR = 12;
const BESIDE = 8;
/** So wide a name is at most, of the pane and in pixels. */
const WIDEST = 220;
const SHARE = 0.34;
/** And where what is written behind the names is why they are here. */
const WIDE = 420;
const LARGE_SHARE = 0.5;
const GROWS = 1.25;
/** A press that goes no further than this, in pixels, is one of a letter. */
const STILL = 3;
/** What is missing is seen after so long, in ms. */
const MISSING = 120;
/** The place of a letter is told to whoever rests on it, in ms. */
const RESTS = 350;
/** What was found ends in a tip, so many pixels long: it shows which way the strand runs. */
const TIP = 6;
/** So far beside what is in sight the rest of something is looked for, over the gaps in it. */
const FAR = 5000;
/** A drag that is held beyond an edge goes on, every so many ms. */
const HELD = 30;

const clamp = (value: number, least: number, most: number) =>
	Math.min(Math.max(value, least), Math.max(least, most));

/** Where somebody had it, and how large. */
export type Stand = { top: number; left: number; chosen?: number };
/** Where somebody was before they were led away. */
export type Way = { stand: Stand; first: Place; taken: Taken | undefined };
export type Hand = {
	focus: () => void;
	/** The first letter in sight. */
	first: () => Place;
	/** That is taken, and comes into sight. */
	goesTo: (taken: Taken) => void;
	/** All of it that there is room for, or so large again that the letters can be read. */
	turns: () => void;
	/** To where somebody was before they were led away. Whether there was such a place. */
	goesBack: () => boolean;
};

export function Letters({
	hand,
	label,
	unit,
	told,
	stand,
	sheet,
	kind,
	isAligned,
	lay,
	record = 0,
	hasLengths,
	hasBrackets,
	hasAbout = false,
	looked,
	here: hit,
	hits,
	onHit,
	taken,
	onTakes,
	onOpens,
	onLeave,
	onCopy,
	onField,
	onSmall,
	way,
	onWay,
	keys,
}: {
	hand: Ref<Hand>;
	label: string;
	unit: Unit;
	/** What is taken, for who listens. */
	told?: string;
	/** As it was left, and as it is. */
	stand: { current: Stand | undefined };
	sheet: Sheet;
	kind: Kind;
	/** Its gaps are passed over, where something is found. */
	isAligned: boolean;
	lay: Lay;
	/** Of which record the lines are, where it is one. */
	record?: number;
	/** They differ, so that each row says its own. */
	hasLengths: boolean;
	hasBrackets: boolean;
	/** What is written behind the names stands beside them. */
	hasAbout?: boolean;
	looked?: { motif: string; isBoth: boolean };
	/** What was found last, and somebody is at. */
	here?: Taken;
	/** Where there is one, as far as that is known: it is marked beside the bar, and a press there leads to it. */
	hits?: readonly Hit[];
	onHit?: (i: number) => void;
	taken: Taken | undefined;
	/** `isByItself`: nobody has chosen it. The pane had nothing yet when the keys came into it, or the record ends before. */
	onTakes: (taken: Taken | undefined, isByItself?: true) => void;
	/** One record by itself, at this place, or from its beginning where its name was meant. */
	onOpens?: (place: Place, isName: boolean) => void;
	onLeave?: () => void;
	onCopy: () => void;
	onField: () => void;
	/** Whether it can be seen from further away, or from nearer, than now. */
	onSmall: (state: "all" | "part" | "whole") => void;
	/** Where somebody was before they were led away, until they are there again. */
	way?: Way;
	onWay?: (way: Way | undefined) => void;
	/** Who has the keys here has them in what stands here next, as where the names come that they looked for. */
	keys?: { current: boolean };
}) {
	const id = useId();
	const frame = useRef<HTMLDivElement>(null);
	const grid = useRef<HTMLDivElement>(null);
	const canvas = useRef<HTMLCanvasElement>(null);
	const theme = useTheme();
	const version = useSyncExternalStore(sheet.subscribe, sheet.version);
	const { isWrapped } = lay;
	const [pane, setPane] = useState({ width: 0, height: 0, digit: 7 });
	useLayoutEffect(() => {
		const at = grid.current;
		if (!at) return;
		const measures = () => {
			const probe = document.createElement("span");
			probe.className = "invisible absolute text-sm tabular-nums";
			probe.textContent = "0".repeat(20);
			at.append(probe);
			const digit = probe.getBoundingClientRect().width / 20;
			probe.remove();
			setPane({ width: at.clientWidth, height: at.clientHeight, digit });
		};
		measures();
		const watches = new ResizeObserver(measures);
		watches.observe(at);
		document.fonts.addEventListener("loadingdone", measures);
		return () => {
			watches.disconnect();
			document.fonts.removeEventListener("loadingdone", measures);
		};
	}, []);

	useLayoutEffect(() => {
		const at = grid.current;
		if (!keys || !at) return;
		if (keys.current) at.focus({ preventScroll: true });
		keys.current = false;
		return () => {
			keys.current = at === document.activeElement;
		};
	}, [keys]);

	// ---- How large everything is ----
	/** As wide as the longest name that has been in sight: "seq_1…" names none of a thousand. */
	const [{ longest }, setLongest] = useState({ longest: 0, digit: 0 });
	const counts = Math.ceil(pane.digit * number(lay.length).length);
	const named = Math.min(
		longest,
		hasAbout ? WIDE : WIDEST,
		pane.width * (hasAbout ? LARGE_SHARE : SHARE),
	);
	const side = Math.ceil(
		isWrapped
			? counts + 2 * BESIDE
			: named + (hasLengths ? counts + 12 : 0) + 2 * BESIDE,
	);
	const head = isWrapped ? 0 : HEAD;
	// The bars have their own room.
	const width = Math.max(pane.width - side - BAR, 0);
	const height = Math.max(pane.height - head - BAR, 0);
	const dense = typeof window === "undefined" ? 1 : window.devicePixelRatio;
	/** A letter takes whole pixels of the screen, or some would be wider than others. */
	const snapped = (size: number) =>
		Math.max(Math.round(size * dense) / dense, 1 / dense);
	/** So large that all letters of a row are in sight. */
	const fit = clamp(
		Math.floor((width / Math.max(lay.length, 1)) * dense) / dense,
		LEAST,
		USUAL + 2,
	);
	const brackets = hasBrackets ? BRACKETS : 0;
	const isTall = !isWrapped && lay.rows * (ROW + brackets) > height;
	/** And so small somebody can go: where all letters of a row can be read, but there is no room for all rows, a little smaller than that. */
	const least = fit >= READABLE && isTall ? READABLE - 1 : fit;
	/** So large that they can be read. */
	const large = fit >= READABLE ? fit : USUAL - 1;
	/** All rows then, where there is room for them. */
	const low = clamp(
		Math.floor((height / Math.max(lay.rows, 1)) * dense) / dense,
		LOWEST,
		ROW,
	);
	const highOf = (cell: number) => {
		if (isWrapped) return LINE + brackets;
		if (cell >= READABLE) return ROW + brackets;
		const part = clamp((cell - least) / (READABLE - least), 0, 1);
		return Math.round(low * (ROW / low) ** part * dense) / dense;
	};
	/** What somebody has chosen, as soon as they have. */
	const [chosen, setChosen] = useState(stand.current?.chosen);
	const cell = isWrapped ? USUAL : snapped(chosen ?? large);
	const isRead = cell >= READABLE;
	const high = highOf(cell);
	const group = TOGETHER * cell + GAP;
	/** In a line there are as many letters as have room, by tens. */
	const columns = isWrapped
		? Math.max(Math.floor((width - BESIDE + GAP) / group), 1) * TOGETHER
		: lay.columns;
	const rows = isWrapped
		? Math.max(Math.ceil(lay.length / columns), 1)
		: lay.rows;
	const xOf = (column: number) =>
		isWrapped
			? column * cell + Math.floor(column / TOGETHER) * GAP
			: column * cell;
	const columnAt = (x: number) =>
		isWrapped
			? Math.floor(x / group) * TOGETHER +
				Math.min(Math.floor((x - Math.floor(x / group) * group) / cell), 9)
			: Math.floor(x / cell);
	const long = isWrapped ? xOf(columns) - GAP : lay.length * cell;
	const all = rows * high;
	const most = {
		top: Math.max(0, all - height),
		left: Math.max(0, long - width),
	};
	const [at, setAt] = useState(() => ({
		top: stand.current?.top ?? 0,
		left: stand.current?.left ?? 0,
	}));
	const top = clamp(at.top, 0, most.top);
	const left = isWrapped ? 0 : clamp(at.left, 0, most.left);
	useEffect(() => {
		stand.current = { ...at, chosen };
	}, [stand, at, chosen]);
	const first = Math.floor(top / high);
	const last = Math.min(Math.ceil((top + height) / high), rows) - 1;
	const begins = isWrapped ? 0 : Math.floor(left / cell);
	const ends = isWrapped
		? columns - 1
		: Math.min(Math.ceil((left + width) / cell), lay.length) - 1;

	// biome-ignore lint/correctness/useExhaustiveDependencies: with each answer, and when the letters of names have come
	useLayoutEffect(() => {
		const at = grid.current;
		if (!at || isWrapped) return;
		const nameOf = (row: number) => {
			const { name = "", about = "" } = sheet.known(row) ?? {};
			return hasAbout ? `${name}  ${about}` : name;
		};
		const begin = Array.from({ length: Math.min(lay.rows, 100) }, (_, i) => i);
		const seen = Array.from(
			{ length: Math.max(last - first + 1, 0) },
			(_, i) => first + i,
		);
		const probe = document.createElement("span");
		probe.className = "invisible absolute whitespace-pre";
		probe.textContent = [...begin, ...seen].map(nameOf).join("\n");
		at.append(probe);
		const wide = Math.ceil(probe.getBoundingClientRect().width);
		probe.remove();
		const { digit } = pane;
		// Under who goes up and down it never becomes narrower again.
		setLongest((was) =>
			was.digit === digit && was.longest >= wide
				? was
				: { longest: wide, digit },
		);
	}, [sheet, isWrapped, lay.rows, pane.digit, hasAbout, first, last, version]);

	// ---- Where a letter of the file stands, and which one stands here ----
	/** In the file: the record, and how many letters are before it. */
	const servedAt = ({ row, column }: Place): Place =>
		isWrapped
			? { row: record, column: row * columns + column }
			: { row, column };
	const thereOf = ({ row, column }: Place): Place =>
		isWrapped
			? { row: Math.floor(column / columns), column: column % columns }
			: { row, column };
	const lengthOf = (row: number) => sheet.known(row)?.length ?? 0;
	/** What of the file is in sight, and the same again above and under it. */
	const wanted: Box = isWrapped
		? {
				top: record,
				foot: record,
				left: Math.max(first - 10, 0) * columns,
				right: Math.min((last + 11) * columns, lay.length) - 1,
			}
		: { top: first, foot: last, left: begins, right: ends };
	const isEmpty = rows === 0 || lay.length === 0;
	useEffect(() => {
		if (height > 0)
			sheet.wants({
				top: wanted.top,
				foot: wanted.foot,
				left: wanted.left,
				right: wanted.right,
			});
	}, [sheet, height, wanted.top, wanted.foot, wanted.left, wanted.right]);
	const isMissing = useDelayedFlag(!sheet.isHere(), MISSING);

	// ---- Moving ----
	const pan = (right: number, down: number) => {
		const next = {
			top: clamp(top - down, 0, most.top),
			left: clamp(left - right, 0, most.left),
		};
		setAt(next);
		return next.top !== top || next.left !== left;
	};
	const zooms = (factor: number, x = side, y = head) => {
		if (isWrapped) return;
		const before = chosen ?? cell;
		const size = clamp(before * factor, least, LARGEST);
		if (size === before) return;
		setChosen(size);
		const next = snapped(size);
		setAt({
			top: Math.max(((top + y - head) / high) * highOf(next) - (y - head), 0),
			left: Math.max(((left + x - side) / cell) * next - (x - side), 0),
		});
	};
	useWheel(frame, {
		pans: (right, down) => pan(right, down),
		zooms: (factor, event) => {
			const { x, y } = pointOf(event);
			zooms(factor, Math.max(x, side), Math.max(y, head));
		},
	});
	const small =
		!isWrapped && !isRead
			? "all"
			: !isWrapped && (long > width + 1 || isTall)
				? "part"
				: "whole";
	const tellsSmall = useEffectEvent(onSmall);
	useEffect(() => tellsSmall(small), [small]);
	/**
	 * No further than it needs to be in sight, and into the middle where it was far away. Of whole records any letters will do: those
	 * that are in sight stay there.
	 */
	const shows = (
		place: Place,
		{
			isFar = false,
			isWhole = false,
			to = place,
		}: {
			isFar?: boolean;
			isWhole?: boolean;
			/** And as much of what goes on to there as has room. */
			to?: Place;
		},
	) => {
		const { row, column } = thereOf(place);
		const y = row * high;
		const x = xOf(column);
		const wide = isWrapped
			? cell
			: clamp(xOf(to.column) + cell - x, cell, width);
		const isBeside = !isWhole && (x < left || x + wide > left + width);
		const isOut = y < top || y + high > top + height || isBeside;
		if (!isOut) return;
		if (isFar && !way && stand.current)
			onWay?.({ stand: { top, left, chosen }, first: firstPlace(), taken });
		setAt(
			isFar
				? {
						top: clamp(y + high / 2 - height / 2, 0, most.top),
						left: isBeside
							? clamp(x - Math.max((width - wide) / 2, 2 * cell), 0, most.left)
							: left,
					}
				: {
						top: clamp(top, y + high - height, y),
						left: isWhole ? left : clamp(left, x + cell - width, x),
					},
		);
	};
	const firstPlace = () =>
		servedAt({ row: Math.ceil(top / high), column: isWrapped ? 0 : begins });
	/** In lines they can be longer or shorter than they were. */
	const backTo = way && {
		top: isWrapped ? thereOf(way.first).row * high : way.first.row * high,
		left: isWrapped ? 0 : xOf(way.first.column),
	};
	const isNear =
		backTo !== undefined &&
		Math.abs(backTo.top - top) < height / 2 &&
		Math.abs(backTo.left - left) < width / 2;
	const isThere = isNear && !looked;
	const arrives = useEffectEvent(() => onWay?.(undefined));
	useEffect(() => {
		// Who goes through what they found can pass it on their way.
		if (isThere) arrives();
	}, [isThere]);
	const goesBack = () => {
		if (!way || !backTo) return false;
		setChosen(way.stand.chosen);
		setAt(isWrapped ? backTo : way.stand);
		onTakes(way.taken);
		onWay?.(undefined);
		grid.current?.focus({ preventScroll: true });
		return true;
	};
	// The same letters stay in sight when the lines become longer or shorter.
	const was = useRef({ columns, top, high });
	const keeps = useEffectEvent(() => {
		const { columns: before, top, high: each } = was.current;
		if (!isWrapped || before === columns || !before) return;
		const letter = Math.floor(top / each) * before;
		setAt({ top: Math.floor(letter / columns) * high, left: 0 });
	});
	// biome-ignore lint/correctness/useExhaustiveDependencies: whenever there is room for more or fewer in a line
	useLayoutEffect(() => keeps(), [columns]);
	useLayoutEffect(() => {
		was.current = { columns, top, high };
	});
	const isShown = useRef(false);
	const beginsAt = useEffectEvent(() => {
		if (taken) shows(taken.to, { isFar: true, isWhole: taken.isWhole });
	});
	const isMeasured = height > 0;
	useLayoutEffect(() => {
		if (!isMeasured || isShown.current) return;
		isShown.current = true;
		beginsAt();
	}, [isMeasured]);
	useImperativeHandle(hand, () => ({
		focus: () => grid.current?.focus({ preventScroll: true }),
		first: firstPlace,
		goesTo: (next) => {
			from.current = undefined;
			onTakes(next);
			shows(next.from, { isFar: true, isWhole: next.isWhole, to: next.to });
		},
		turns: () => {
			// What is taken stays where it is, or else the first letters do.
			const on = taken && thereOf(taken.to);
			const [x, y] = on
				? [xOf(on.column) - left, on.row * high - top]
				: [-1, -1];
			const isIn = x >= 0 && x < width && y >= 0 && y < height;
			zooms(
				(small === "part" ? least : large) / (chosen ?? cell),
				side + (isIn ? x : 0),
				head + (isIn ? y : 0),
			);
		},
		goesBack,
	}));

	const box = taken && boxOf(taken, lay);
	const runs = taken ? runsOf(taken, lay) : [];
	/** One letter: somebody stands there. */
	const isAlone = taken !== undefined && isCaret(taken);
	const isIn = (row: number) => runs.some(([a, b]) => row >= a && row <= b);
	/** What is taken as rectangles, and the line round it, in the pane. */
	// biome-ignore lint/correctness/useExhaustiveDependencies: these are what it is made of
	const { frames, outline } = useMemo(() => {
		const nothing = { frames: [], outline: "" };
		if (!box || !taken) return nothing;
		const deep = isWrapped
			? ROW - 2 + (hasBrackets ? BRACKETS + 1 : 0)
			: high - (isRead ? 1 : 0);
		if (!isWrapped) {
			const frames: Frame[] = [];
			for (const [from, to] of runs) {
				if (to < first || from > last) continue;
				// Of whole records the frame is as wide as they are.
				const seen = Array.from(
					{ length: Math.min(to, last) - Math.max(from, first) + 1 },
					(_, i) => lengthOf(Math.max(from, first) + i),
				);
				const right = taken.isWhole ? Math.max(...seen, 1) - 1 : box.right;
				frames.push({
					x: box.left * cell - left,
					y: from * high - top,
					width: (right - box.left + 1) * cell,
					height: (to - from) * high + deep,
				});
			}
			return {
				frames,
				outline: (isAlone && isRead ? frames.map(footOf) : frames)
					.map((one) => outlineOf([one]))
					.join(" "),
			};
		}
		const [a, b] = [
			Math.floor(box.left / columns),
			Math.floor(box.right / columns),
		];
		const lineOf = (row: number): Frame => {
			const from = row === a ? box.left % columns : 0;
			const to = row === b ? box.right % columns : columns - 1;
			return {
				x: xOf(from),
				y: row * high - top,
				width: xOf(to) + cell - xOf(from),
				height: deep,
			};
		};
		const frames = Array.from(
			{ length: Math.max(Math.min(b, last) - Math.max(a, first) + 1, 0) },
			(_, i) => lineOf(Math.max(a, first) + i),
		);
		// What is far outside is none of the line's business.
		const ends = [a, a + 1, b - 1, b].map((row) =>
			clamp(row, Math.max(a, first - 3), Math.min(b, last + 3)),
		);
		return {
			frames,
			outline: isAlone
				? outlineOf(frames.map(footOf))
				: outlineOf([...new Set(ends)].map(lineOf)),
		};
	}, [
		taken,
		version,
		isWrapped,
		cell,
		high,
		top,
		left,
		first,
		last,
		columns,
		lay.rows,
		lay.length,
	]);

	// ---- What is painted ----
	const paints = useMemo(() => {
		const style = getComputedStyle(document.documentElement);
		const colourOf = (token: string) =>
			parseColour(style.getPropertyValue(token)).rgb;
		return paintsOf(kind, theme, colourOf("--ink"));
	}, [kind, theme]);
	/** The letters of a row that are in sight, and a few beyond the edges, so that what was found there is found whole. */
	const lettersIn = (row: number, from: number, to: number) => {
		const { row: y, column } = servedAt({ row, column: 0 });
		const begin = column + Math.max(from, 0);
		const end = Math.min(column + to, lengthOf(y) - 1);
		return end < begin ? "" : sheet.lettersOf(y, begin, end);
	};
	/** So many letters beside a place, and in an alignment the gaps between them too. */
	const beside = (row: number, at: number, way: 1 | -1, n: number) => {
		for (let far = n; ; far *= 4) {
			const part =
				way < 0
					? sheet.lettersOf(row, Math.max(at - far, 0), at - 1)
					: sheet.lettersOf(row, at + 1, Math.min(at + far, lengthOf(row) - 1));
			if (!isAligned || part.length < far || far > FAR) return part;
			if (part.replace(/[-.]/g, "").length >= n) return part;
		}
	};
	// biome-ignore lint/correctness/useExhaustiveDependencies: another version has other letters
	useLayoutEffect(() => {
		const on = canvas.current;
		const pen = on?.getContext("2d");
		if (!on || !pen || width <= 0 || height <= 0) return;
		on.width = Math.round(width * dense);
		on.height = Math.round(height * dense);
		pen.setTransform(dense, 0, 0, dense, 0, 0);
		if (isEmpty) return;
		const style = getComputedStyle(on);
		const token = (name: string) => style.getPropertyValue(name);
		const lines = Array.from({ length: last - first + 1 }, (_, i) =>
			lettersIn(first + i, begins, ends),
		);
		pen.imageSmoothingEnabled = false;
		const y0 = first * high - top;
		// A row is as high as its letters, and what stands under them has no ground.
		const deep = isWrapped
			? ROW - 2
			: isRead
				? ROW - 1
				: high > 5
					? high - 1
					: high;
		const draws = (colours: Uint32Array) => {
			const image = imageOf(lines, ends - begins + 1, colours);
			const sheetOf = document.createElement("canvas");
			sheetOf.width = image.width;
			sheetOf.height = image.height;
			sheetOf.getContext("2d")?.putImageData(image, 0, 0);
			if (deep === high && !isWrapped)
				pen.drawImage(
					sheetOf,
					begins * cell - left,
					y0,
					lines.length ? image.width * cell : 0,
					lines.length * high,
				);
			else
				lines.forEach((letters, i) => {
					if (!letters) return;
					if (isWrapped)
						for (let n = 0; n < letters.length; n += TOGETHER)
							pen.drawImage(
								sheetOf,
								n,
								i,
								TOGETHER,
								1,
								xOf(n),
								y0 + i * high,
								TOGETHER * cell,
								deep,
							);
					else
						pen.drawImage(
							sheetOf,
							0,
							i,
							image.width,
							1,
							begins * cell - left,
							y0 + i * high,
							image.width * cell,
							deep,
						);
				});
		};
		// What somebody looks for stands out from the others, and so does what they have taken.
		draws(looked ? paints.faint : isRead ? paints.tints : paints.strong);
		if (isRead && frames.length > 0) {
			pen.save();
			pen.beginPath();
			for (const { x, y, width, height } of frames)
				pen.rect(x, y, width, height);
			pen.clip();
			draws(paints.taken);
			pen.restore();
		}
		/** Letters that are quiet elsewhere are bright there. */
		const lit = new Set<string>();
		// What was found, over its tint and under its letters.
		if (looked) {
			const isAny = isUnknown(looked.motif, kind);
			const hasWays = looked.isBoth && !isAny && !isSameTurned(looked.motif);
			/** The motif, and which way its strand runs: one that is the same on both has none. */
			const motifs: [motif: string, way: 1 | -1 | 0][] = hasWays
				? [
						[looked.motif, 1],
						[reversed(looked.motif), -1],
					]
				: [[looked.motif, 0]];
			lines.forEach((_, i) => {
				const row = first + i;
				const { row: y, column } = servedAt({ row, column: 0 });
				const end = Math.min(column + ends, lengthOf(y) - 1);
				if (end < column + begins) return;
				// Over the end of a line, or an edge, it goes on beyond it.
				const before = beside(y, column + begins, -1, looked.motif.length);
				const begin = column + begins - before.length;
				const text =
					before +
					sheet.lettersOf(y, column + begins, end) +
					beside(y, end, 1, looked.motif.length);
				for (const [motif, way] of motifs)
					for (const [a, b] of foundIn(text, motif, kind, isAligned)) {
						const isHere =
							hit?.from.row === y &&
							(isAny
								? hit.from.column <= a + begin && hit.to.column >= b + begin
								: hit.from.column === a + begin && hit.to.column === b + begin);
						const [one, two] = [a + begin - column, b + begin - column];
						const [from, to] = [Math.max(one, begins), Math.min(two, ends)];
						if (from > to) continue;
						// Of letters that are not drawn nobody asks it, and there are very many.
						if (isRead) for (let n = from; n <= to; n++) lit.add(`${i} ${n}`);
						const [x, y_] = [xOf(from) - left, y0 + i * high];
						if (!isRead) {
							// Of letters that are smaller than that none would be seen.
							pen.fillStyle = token(isHere ? "--chalk" : "--warning");
							const wide = Math.max((to - from + 1) * cell, 3);
							pen.fillRect(x, y_, wide, Math.max(deep, 2));
							continue;
						}
						const frame = {
							x,
							y: y_,
							width: xOf(to) + cell - xOf(from),
							height: deep,
						};
						// Beside the tip there is the ground.
						if (way) {
							pen.fillStyle = token("--ink");
							pen.fillRect(x, y_, frame.width, deep);
						}
						const isTip = way > 0 ? to === two : from === one;
						pen.fillStyle = token(isHere ? "--found-on" : "--found");
						pen.fill(new Path2D(arrowOf(frame, isTip ? way * TIP : 0)));
					}
			});
		}
		if (!isRead) return;
		const [bright, quiet] = [token("--chalk"), token("--quiet")];
		pen.font = `12px ${token("--font-code")}`;
		pen.textAlign = "center";
		pen.textBaseline = "alphabetic";
		lines.forEach((letters, i) => {
			const y = y0 + i * high + deep / 2 + 4.3;
			const { row, column } = servedAt({ row: first + i, column: begins });
			const isRowIn = isIn(row);
			const isTaken = (n: number) =>
				isRowIn &&
				box !== undefined &&
				column + n >= box.left &&
				column + n <= box.right;
			for (let n = 0; n < letters.length; n++) {
				const letter = letters[n];
				if (letter === " ") continue;
				pen.fillStyle =
					isQuiet(letter, kind) && !isTaken(n) && !lit.has(`${i} ${begins + n}`)
						? quiet
						: bright;
				pen.fillText(letter, xOf(begins + n) - left + cell / 2, y);
			}
			if (!hasBrackets) return;
			pen.fillStyle = quiet;
			for (let n = 0; n < letters.length; n++)
				pen.fillText(
					sheet.bracketAt(row, column + n),
					xOf(begins + n) - left + cell / 2,
					y + BRACKETS,
				);
		});
	}, [
		sheet,
		version,
		paints,
		theme,
		looked,
		hit,
		frames,
		first,
		last,
		begins,
		ends,
		columns,
		cell,
		high,
		top,
		left,
		width,
		height,
		record,
	]);

	// ---- What is taken ----
	/** The last letter of a record, where it is known by now. */
	const endOf = (row: number) => {
		const length = isWrapped ? lay.length : sheet.known(row)?.length;
		return length === undefined ? undefined : Math.max(length, 1) - 1;
	};
	// Whoever goes far down is beyond the end of a record until that has come.
	const keepsIn = useEffectEvent(() => {
		if (!taken || taken.isWhole || taken.isThrough || press.current) return;
		const within = (place: Place) => ({
			...place,
			column: Math.min(place.column, endOf(place.row) ?? place.column),
		});
		const [from, to] = [within(taken.from), within(taken.to)];
		const isAlone = taken.from.row === taken.to.row;
		if (
			!isAlone ||
			(from.column === taken.from.column && to.column === taken.to.column)
		)
			return;
		onTakes({ ...taken, from, to }, true);
		shows(to, {});
	});
	// biome-ignore lint/correctness/useExhaustiveDependencies: with each answer
	useEffect(() => keepsIn(), [version]);
	const rest = useRef<Place>({ row: isWrapped ? record : 0, column: 0 });
	const here = taken?.to ?? rest.current;
	useEffect(() => {
		if (taken) rest.current = taken.to;
	}, [taken]);
	const pointOf = (event: { clientX: number; clientY: number }) => {
		const box = grid.current?.getBoundingClientRect();
		return {
			x: event.clientX - (box?.left ?? 0),
			y: event.clientY - (box?.top ?? 0),
		};
	};
	/** The letter under a point, or the next one to it; `isFree` also where the record has none any more. */
	const placeAt = (
		{ x, y }: { x: number; y: number },
		isFree: (row: number) => boolean = () => false,
	): Place => {
		const row = clamp(
			Math.floor((clamp(y - head, 0, height - 0.01) + top) / high),
			0,
			rows - 1,
		);
		const column = clamp(
			columnAt(clamp(x - side, 0, width - 0.01) + left),
			0,
			columns - 1,
		);
		const there = servedAt({ row, column });
		return {
			row: there.row,
			column: clamp(
				there.column,
				0,
				(isWrapped || isFree(there.row)
					? lay.length
					: Math.max(lengthOf(there.row), 1)) - 1,
			),
		};
	};
	const press = useRef<{
		from: Place;
		at: { x: number; y: number };
		/** The letters themselves, whole records by their names, or the same places of all on the scale. */
		of: "letters" | "names" | "scale";
		/** With these, which were taken before. */
		with?: readonly Run[];
		was: Taken | undefined;
	}>(undefined);
	const pointer = useRef({ x: 0, y: 0 });
	const [isDrawn, setDrawn] = useState(false);
	const draws = () => {
		if (!press.current) return;
		const { from, at, of, with: others, was } = press.current;
		const now = pointer.current;
		const isStill = Math.hypot(now.x - at.x, now.y - at.y) < STILL;
		// A block is as wide as it is drawn, also over a record that ends before.
		const to =
			isStill && was?.from !== from
				? from
				: placeAt(now, (row) => of === "scale" || row !== from.row);
		const runs =
			others &&
			toggled(others, [Math.min(from.row, to.row), Math.max(from.row, to.row)]);
		const isLet =
			runs && !runs.some(([a, b]) => to.row >= a && to.row <= b) && runs.at(-1);
		/** Where the last one is let go of, somebody is in another one of those that are left. */
		const on = isLet ? { ...to, row: isLet[1] } : undefined;
		onTakes(
			runs?.length === 0
				? undefined
				: {
						from: on ?? from,
						to: on ?? to,
						isWhole: of === "names" || undefined,
						isThrough: of === "scale" || undefined,
						runs,
					},
		);
	};
	const follows = useEffectEvent(draws);
	// biome-ignore lint/correctness/useExhaustiveDependencies: what has moved under a pointer that stays is taken too
	useEffect(() => follows(), [top, left]);
	const goesOn = useEffectEvent(() => {
		const { x, y } = pointer.current;
		const beyond = (at: number, from: number, to: number) =>
			at < from ? at - from : at > to ? at - to : 0;
		const of = press.current?.of;
		const right = of === "names" ? 0 : beyond(x, side, side + width);
		const down = of === "scale" ? 0 : beyond(y, head, head + height);
		if (right || down) pan(-right / 2, -down / 2);
	});
	useEffect(() => {
		if (!isDrawn) return;
		const timer = setInterval(() => goesOn(), HELD);
		return () => clearInterval(timer);
	}, [isDrawn]);
	const lets = () => {
		press.current = undefined;
		setDrawn(false);
	};
	const whole = (): Taken =>
		isWrapped
			? {
					from: { row: record, column: 0 },
					to: { row: record, column: lay.length - 1 },
				}
			: {
					from: { row: 0, column: 0 },
					to: { row: rows - 1, column: 0 },
					isWhole: true,
				};
	const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
		if (event.button !== 0 || isEmpty) return;
		const at = pointOf(event);
		if (at.x < side && at.y < head) return onTakes(whole());
		const isOver = at.y < head;
		if (!isOver && at.y - head + top >= all) return onTakes(undefined);
		event.currentTarget.setPointerCapture(event.pointerId);
		pointer.current = at;
		const goesOn = event.shiftKey && taken;
		const of = isOver
			? "scale"
			: !isWrapped && (at.x < side || (goesOn && taken.isWhole))
				? "names"
				: goesOn && taken.isThrough
					? "scale"
					: "letters";
		press.current = {
			from: goesOn ? taken.from : placeAt(at, () => isOver),
			at,
			of,
			with:
				of === "names" && isMod(event) && !goesOn
					? taken?.isWhole
						? runsOf(taken, lay)
						: []
					: undefined,
			was: taken,
		};
		setDrawn(true);
		draws();
	};
	/** What the pointer is on: its place stands over it, or beside it. */
	const [pointed, setPointed] = useState<
		Place & { x: number; y: number; isName: boolean }
	>();
	const over = useRef<{ x: number; y: number }>(undefined);
	const points = useEffectEvent(() => {
		const at = over.current;
		const isHere =
			at && at.y >= head && at.y - head + top < all && at.x < pane.width;
		setPointed(
			isHere && !isEmpty
				? { ...placeAt(at), ...at, isName: !isWrapped && at.x < side }
				: undefined,
		);
	});
	// biome-ignore lint/correctness/useExhaustiveDependencies: it goes on under a pointer that stays
	useEffect(() => points(), [top, left, cell, columns, version]);
	/** In lines nothing stands over the letters: who rests on one is told its place. */
	const [rested, setRested] = useState<number>();
	const on = isWrapped && !isDrawn ? pointed?.column : undefined;
	useEffect(() => {
		setRested(undefined);
		if (on === undefined) return;
		const timer = setTimeout(() => setRested(on), RESTS);
		return () => clearTimeout(timer);
	}, [on]);

	// ---- The keys ----
	/** The row that the keys were in: where they stay in it, its name is not told again. */
	const from = useRef<number>(undefined);
	/** Who goes up and down comes back to the same place, also over one that ends before. */
	const column = useRef<number>(undefined);
	const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
		const { key, shiftKey, altKey } = event;
		const letter = key.toLowerCase();
		const isFar = isMod(event);
		const end = (row: number) => endOf(row) ?? lay.length - 1;
		const reached = (): Place | undefined => {
			const { row, column: at } = here;
			const kept = column.current;
			column.current = undefined;
			const by = /Up|Left/.test(key) ? -1 : 1;
			const page = Math.max(Math.floor(height / high) - 1, 1);
			switch (key) {
				case "ArrowLeft":
				case "ArrowRight":
					return isFar
						? { row, column: by < 0 ? 0 : end(row) }
						: { row, column: at + by };
				case "ArrowUp":
				case "ArrowDown":
				case "PageUp":
				case "PageDown": {
					const far = key.startsWith("Page") ? page : isFar ? rows : 1;
					if (isWrapped) return { row, column: at + by * far * columns };
					column.current = kept ?? at;
					return { row: row + by * far, column: column.current };
				}
				case "Home":
					return {
						row: isFar && !isWrapped ? 0 : row,
						column: isFar || !isWrapped ? 0 : at - (at % columns),
					};
				case "End":
					return isWrapped && !isFar
						? { row, column: at - (at % columns) + columns - 1 }
						: {
								row: isFar && !isWrapped ? rows - 1 : row,
								column: Number.MAX_SAFE_INTEGER,
							};
			}
		};
		if (altKey || event.defaultPrevented) return;
		if (key === "Escape" && press.current) {
			onTakes(press.current.was);
			lets();
		} else if (key === "Escape" && taken) onTakes(undefined);
		else if (key === "Escape" && onLeave) onLeave();
		else if (isFar && letter === "f") onField();
		else if (isEmpty) return;
		else if (isFar && letter === "a") onTakes(whole());
		else if (isFar && letter === "c") onCopy();
		else if (key === "Enter" && onOpens) onOpens(here, taken?.isWhole === true);
		// As in a table: the whole record, and with Shift and the arrows more of them.
		else if (key === " " && shiftKey && !isWrapped)
			onTakes({ from: here, to: here, isWhole: true });
		else if (!isFar && !isWrapped && ["+", "=", "-", "0"].includes(key))
			zooms(
				key === "0"
					? least / (chosen ?? cell)
					: key === "-"
						? 1 / GROWS
						: GROWS,
				side + clamp(here.column * cell - left, 0, width),
				head + clamp(here.row * high - top, 0, height),
			);
		else {
			const next = reached();
			if (!next) return;
			const isBegun =
				taken !== undefined || isFar || /^(?:Page|Home|End)/.test(key);
			const row = isWrapped
				? record
				: clamp(isBegun ? next.row : here.row, 0, rows - 1);
			const goesOn = shiftKey && taken !== undefined;
			const isFree =
				goesOn && key !== "End" && (taken.isThrough || row !== taken.from.row);
			const to = {
				row,
				column: clamp(
					isBegun ? next.column : here.column,
					0,
					isFree ? lay.length - 1 : end(row),
				),
			};
			from.current = taken && here.row;
			onTakes(goesOn ? { ...taken, to, runs: undefined } : { from: to, to });
			shows(to, { isWhole: goesOn && taken.isWhole });
		}
		event.preventDefault();
		event.stopPropagation();
	};

	// ---- What stands beside them ----
	const across = pane.digit * 0.93 * number(lay.length).length + 14;
	const isApart = (
		mark: { at: number; room: number },
		at: number,
		room: number,
	) => Math.abs(mark.at - at) * cell >= (mark.room + room) / 2;
	/** The positions that stand over the letters: round ones, the one under the pointer, and the ends of what is taken, as one where they are near. */
	const marks: { at: number; text: string; room: number }[] = [];
	if (!isWrapped) {
		const marksAt = (from: number, to = from) => {
			const mark = {
				at: (from + to) / 2,
				text: [...new Set([from, to])].map((n) => number(n + 1)).join("–"),
				room: from === to ? across : across * 1.6,
			};
			if (marks.every((one) => isApart(one, mark.at, mark.room)))
				marks.push(mark);
		};
		if (pointed && !pointed.isName) marksAt(pointed.column);
		if (box && !taken?.isWhole) {
			const { left: from, right: to } = box;
			if ((to - from) * cell < across) marksAt(from, to);
			else for (const end of [from, to]) marksAt(end);
		}
	}
	const step = stepOf(cell, across);
	const ticks = isWrapped
		? []
		: [
				...Array.from(
					{
						length:
							Math.ceil((ends + 1) / step) - Math.floor(begins / step) + 1,
					},
					(_, i) => (Math.floor(begins / step) + i) * step - 1,
				),
				...(begins === 0 ? [0] : []),
			].filter(
				(column) =>
					column >= begins &&
					column <= ends &&
					(column > 0 || step > 1) &&
					marks.every((mark) => isApart(mark, column, across)) &&
					(column === 0 || column * cell >= across),
			);
	const every = Math.max(Math.ceil(ROW / high), 1);
	/** Where rows are lower than their names, the first ones have no room over them for half of a name. */
	const begun = isRead ? 0 : Math.ceil((ROW - high) / 2 / high);
	/** Those that somebody is on have their names, and no other name lies under them. */
	const ons = isWrapped
		? []
		: [pointed?.row, taken?.to.row].filter((n) => n !== undefined);
	const heads = isEmpty
		? []
		: [
				...new Set([
					...Array.from(
						{ length: Math.ceil((last - first + 1) / every) + 1 },
						(_, i) => (Math.ceil((first - begun) / every) + i) * every + begun,
					).filter((row) =>
						ons.every((on) => Math.abs(on - row) * high >= ROW - 1),
					),
					...ons,
				]),
			].filter((row) => row >= first && row <= last);
	const brightRow = (row: number) =>
		isWrapped
			? taken !== undefined && Math.floor(taken.to.column / columns) === row
			: pointed?.row === row || (!taken?.isThrough && isIn(row));
	/** The letter that is paired with this one. */
	const pairOf = ({ row, column }: Place) => {
		const own = partnerOf((at) => sheet.bracketAt(row, at), column);
		return own === undefined ? undefined : { row, column: own };
	};
	const spoken = () => {
		if (taken?.isWhole) return told;
		const known = sheet.known(here.row);
		const letter = sheet.letterAt(here.row, here.column);
		const pair = hasBrackets ? pairOf(here) : undefined;
		return [
			letter && isGap(letter) ? "gap" : letter,
			number(here.column + 1),
			pair && `pairs with ${number(pair.column + 1)}`,
			!isWrapped && from.current !== here.row && known?.name,
			!isWrapped &&
				hasLengths &&
				from.current !== here.row &&
				known &&
				many(known.length, unit),
			told,
		]
			.filter(Boolean)
			.join(", ");
	};
	/** Who rests on a letter of a pair, or stands at one, sees the other one. */
	const isOver = pointed && !pointed.isName && !isDrawn;
	const one =
		!hasBrackets || !isRead
			? undefined
			: isOver
				? pointed
				: isAlone
					? here
					: undefined;
	const other = one && pairOf(one);
	const paired = one && other ? [one, other].map(thereOf) : [];
	const along = barOf(top + height / 2, 1, Math.max(all, top + height), height);
	const room = along?.room;
	// biome-ignore lint/correctness/useExhaustiveDependencies: a hundred thousand of them are worked out once
	const found = useMemo(
		() =>
			room !== undefined && hits
				? marksOf(
						hits.map(
							({ nth, from }) =>
								thereOf({ row: nth - 1, column: from - 1 }).row,
						),
						rows,
						room,
					)
				: undefined,
		[hits, rows, room, columns],
	);
	const why = sheet.failure;
	return (
		<div ref={frame} className="relative min-h-0 flex-1">
			<div
				ref={grid}
				data-slot="letters"
				data-takes-keys
				role="grid"
				aria-label={label}
				aria-readonly
				aria-multiselectable
				aria-rowcount={rows}
				aria-colcount={columns}
				aria-activedescendant={taken ? `${id}-here` : undefined}
				tabIndex={0}
				onKeyDown={onKeyDown}
				onFocus={() => {
					from.current = undefined;
					if (
						!taken &&
						!isEmpty &&
						!document.documentElement.matches("[data-pointer]")
					) {
						const place = servedAt({ row: first, column: begins });
						onTakes({ from: place, to: place }, true);
					}
				}}
				onPointerDown={onPointerDown}
				onPointerMove={(event) => {
					over.current = pointOf(event);
					points();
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
				onPointerCancel={lets}
				onDoubleClick={(event) => {
					const at = pointOf(event);
					if (at.y >= head && at.y - head + top < all)
						onOpens?.(placeAt(at), at.x < side);
				}}
				className="group/letters absolute inset-0 touch-none select-none overflow-clip text-sm tabular-nums outline-none"
			>
				{!isWrapped && !isEmpty && (
					<div
						aria-hidden
						className="absolute top-0 overflow-clip text-quiet text-xs"
						style={{
							left: side - BESIDE,
							width: width + BESIDE + BAR,
							height: HEAD,
						}}
					>
						{[
							...marks,
							...ticks.map((at) => ({ at, text: number(at + 1), room: 0 })),
						]
							.filter(({ at, text }) => {
								// None is cut at the edges.
								const x = (at + 0.5) * cell - left;
								const half = (pane.digit * 0.93 * text.length) / 2;
								return x > half - BESIDE && x < width + BAR - half;
							})
							.map(({ at, text, room }) => (
								<span
									key={text}
									className={cn(
										"absolute top-1 -translate-x-1/2",
										room > 0 && "text-chalk",
									)}
									style={{ left: BESIDE + (at + 0.5) * cell - left }}
								>
									{text}
								</span>
							))}
					</div>
				)}
				<div
					role="presentation"
					className="absolute inset-x-0 overflow-clip"
					style={{ top: head, height }}
				>
					{heads.map((row) => {
						const known = isWrapped ? undefined : sheet.known(row);
						const isOn = brightRow(row);
						const y = row * high - top;
						return (
							<div
								key={row}
								aria-hidden
								className={cn(
									"absolute left-0 flex items-center gap-3 whitespace-nowrap bg-ink",
									isOn ? "z-1 text-chalk" : "text-quiet",
								)}
								style={{
									// Of the one that somebody is on the name is whole.
									top: isRead
										? y
										: Math.max(
												y + high / 2 - ROW / 2,
												isOn ? 0 : Number.NEGATIVE_INFINITY,
											),
									height: isWrapped ? ROW - 2 : ROW - 1,
									width: side,
									paddingInline: BESIDE,
								}}
							>
								{isWrapped ? (
									<span className="ml-auto text-xs">
										{number(row * columns + 1)}
									</span>
								) : (
									<>
										<span className="min-w-0 flex-1 truncate">
											{known?.name}
											{hasAbout && known?.about && (
												<span className="pl-2 text-quiet">{known.about}</span>
											)}
										</span>
										{hasLengths && (
											<span className="text-quiet text-xs">
												{known && number(known.length)}
											</span>
										)}
									</>
								)}
							</div>
						);
					})}
					<div
						className="absolute inset-y-0 overflow-clip"
						style={{ left: side, width }}
					>
						{isMissing && (
							<i
								aria-hidden
								data-slot="letters-gap"
								className="absolute inset-0 animate-pulse bg-fill motion-reduce:animate-none"
								style={{ width: long - left, height: all - top }}
							/>
						)}
						<canvas
							ref={canvas}
							aria-hidden
							data-slot="letters-drawn"
							className="absolute top-0 left-0"
							style={{ width, height }}
						/>
						{paired.map(({ row, column }) => (
							<i
								key={`${row} ${column}`}
								aria-hidden
								data-slot="letters-paired"
								className="absolute rounded-sm bg-chalk/25 forced-colors:outline-1"
								style={{
									left: xOf(column) - left,
									top: row * high - top,
									width: cell,
									height: high - (isWrapped ? LINE - ROW : 1),
								}}
							/>
						))}
					</div>
					{taken && (
						<div role="row" className="sr-only">
							<span
								id={`${id}-here`}
								role="gridcell"
								aria-label={spoken()}
								aria-selected={!isAlone || undefined}
							/>
						</div>
					)}
				</div>
				{outline && (
					// The line round the first row and the first letter is outside of the letters' own room.
					<div
						aria-hidden
						data-slot="letters-taken"
						className="pointer-events-none absolute z-2 [clip-path:inset(-2px)]"
						style={{ left: side, top: head, width, height }}
					>
						<svg aria-hidden="true" className="size-full overflow-visible">
							<path
								d={outline}
								fill="none"
								strokeWidth={1.5}
								strokeLinejoin="round"
								className="stroke-chalk forced-colors:stroke-[Highlight]"
							/>
						</svg>
					</div>
				)}
				{!taken && (
					<i
						aria-hidden
						className="pointer-events-none absolute inset-1 z-40 hidden rounded-lg border-[1.5px] border-outline group-focus-visible/letters:block"
					/>
				)}
				{isEmpty && (
					<div role="row" className="grid h-full place-content-center p-6">
						<div role="gridcell" className="text-center text-quiet">
							{rows === 0 ? "Nothing found" : "No letters"}
						</div>
					</div>
				)}
			</div>
			{pointed?.isName && !hasAbout && !isIn(pointed.row) && (
				<NameTip
					known={sheet.known(pointed.row)}
					isCut={longest > named}
					left={side}
					middle={head + pointed.row * high - top + (isRead ? ROW : high) / 2}
				/>
			)}
			{pointed && !pointed.isName && !isRead && (
				<p
					aria-hidden
					data-slot="letters-pointed"
					className="pointer-events-none absolute z-40 flex gap-2 whitespace-nowrap rounded-md bg-ink-2 px-2 py-1 text-quiet text-xs tabular-nums shadow-pop"
					style={{
						...(pointed.x > pane.width / 2
							? { right: pane.width - pointed.x + 12 }
							: { left: pointed.x + 14 }),
						...(pointed.y > pane.height - 60
							? { bottom: pane.height - pointed.y + 10 }
							: { top: pointed.y + 18 }),
					}}
				>
					<span>{sheet.known(pointed.row)?.name}</span>
					<span>{number(pointed.column + 1)}</span>
					<span className="font-mono text-chalk">
						{sheet.letterAt(pointed.row, pointed.column)}
					</span>
				</p>
			)}
			{pointed && rested === pointed.column && (
				<p
					aria-hidden
					data-slot="letters-pointed"
					className="pointer-events-none absolute z-40 -translate-x-1/2 rounded-md bg-ink-2 px-2 py-1 text-chalk text-xs tabular-nums shadow-pop"
					style={{
						left: side + xOf(pointed.column % columns) + cell / 2,
						...placedOver(
							Math.floor(pointed.column / columns) * high - top,
							height,
						),
					}}
				>
					{number(pointed.column + 1)}
				</p>
			)}
			{way && !isNear && (
				<div className="absolute right-5 bottom-4 z-40 rounded-full bg-ink-2 shadow-pop">
					<Tool
						label="Back to where you were"
						className="rounded-full"
						onMouseDown={(event) => event.preventDefault()}
						onClick={goesBack}
					>
						<Undo2 aria-hidden />
					</Tool>
				</div>
			)}
			{why && (
				<PartFails
					why={why}
					onAgain={() => {
						grid.current?.focus({ preventScroll: true });
						sheet.again();
					}}
				/>
			)}
			<div
				className="pointer-events-none absolute right-0 bottom-0 z-30 [--bar:var(--outline)]"
				style={{ left: side, top: head }}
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
						bar: along,
						onGoes: (to) => void pan(0, top - (to - height / 2)),
						marks: found,
						onMark: onHit,
					}}
				/>
			</div>
			{/* One letter is only where the keys are: nothing stands beside it. */}
			{isAlone && <span className="sr-only">{spoken()}</span>}
		</div>
	);
}

/** The line under a letter, over the bracket that stands under it. */
const footOf = ({ x, y, width }: Frame): Frame => ({
	x,
	y: y + ROW - 3,
	width,
	height: 1,
});

/** Over the line, or under it where that is the first one. */
const placedOver = (y: number, height: number) =>
	y < ROW ? { top: y + ROW + 2 } : { bottom: height + BAR - y + 3 };

/** Where along the bar something was found, each place once: `line` is the first of them there. What is nearly everywhere has no marks. */
function marksOf(places: readonly number[], rows: number, room: number) {
	const marks = new Map<number, Mark>();
	places.forEach((row, line) => {
		const y = Math.round((((row + 0.5) / rows) * (room - 2)) / 2) * 2;
		if (!marks.has(y)) marks.set(y, { y, height: 2, line });
	});
	return marks.size < room / 4 ? [...marks.values()] : [];
}

/** The whole name, and what else is written beside it in the file. */
const NameTip = ({
	known,
	isCut,
	left,
	middle,
}: {
	known: Known | undefined;
	isCut: boolean;
	left: number;
	middle: number;
}) =>
	known &&
	(known.about || isCut) && (
		<p
			aria-hidden
			data-slot="letters-named"
			className="pointer-events-none absolute z-40 max-w-lg -translate-y-1/2 rounded-md bg-ink-2 px-2 py-1 text-sm shadow-pop [overflow-wrap:anywhere]"
			style={{ left, top: middle, marginRight: BESIDE }}
		>
			{isCut && <span className="pr-2">{known.name}</span>}
			<span className="text-quiet">{known.about}</span>
		</p>
	);

/** 5, 10, 20, 50 …: so many of them apart there is room for the numbers. */
function stepOf(cell: number, room: number) {
	const least = room / cell;
	let step = 10;
	while (step < least) step *= String(step).startsWith("2") ? 2.5 : 2;
	return step;
}
