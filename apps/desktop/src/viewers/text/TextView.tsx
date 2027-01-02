// The text viewer: the lines of a file with their numbers, as an editor shows them, in which words are found and from which they are
// copied. What it can do is in `docs/design/design-system.md`, section 6.
import { ArrowDown, ListFilter, WrapText } from "lucide-react";
import {
	type KeyboardEvent,
	type PointerEvent,
	type ReactNode,
	useEffect,
	useEffectEvent,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { flushSync } from "react-dom";
import { growingButton } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { useDelayedFlag } from "@/design-system/components/useDelayedFlag";
import { HIDDEN, nameOf } from "@/design-system/hidden";
import { isMod } from "@/design-system/shortcuts";
import { cn } from "@/lib/utils";
import { Bars, type Mark } from "../Bars";
import { CopyTool, useCopying } from "../copying";
import { Finder } from "../Finder";
import { PAGE } from "../pages";
import { PartFails, SOON } from "../reading";
import { SWITCH, Tool } from "../structure/Tool";
import { count } from "../table/table";
import { barOf } from "../thumb";
import { useWheel } from "../wheel";
import { AsText } from "./AsText";
import {
	beside,
	Layout,
	type Letters,
	lettersIn,
	nearest,
	ROW,
	rowAt,
	SHOWN,
	xOf,
} from "./lay";
import { lettersOf } from "./letters";
import { COPIED_AT_MOST, Lines, TOO_MUCH } from "./lines";
import {
	belowTop,
	compared,
	endOf,
	linesIn,
	moved,
	START,
	type Top,
} from "./place";
import { type DrawnRow, MORE, TextRow } from "./TextRow";
import {
	END,
	FIND,
	type Found,
	hitsIn,
	isLogged,
	isNothing,
	isNumber,
	isWords,
	joined,
	lineHeld,
	lineNamed,
	linesOf,
	linesText,
	nthOf,
	partOf,
	placeIn,
	type ReadText,
	type Spot,
	type Stretch,
	sorted,
	stepFrom,
	type TextPage,
	type Which,
	whichOf,
	wordAt,
	wordFrom,
} from "./text";
import { tonesOf } from "./tones";
import { useGrowing } from "./useGrowing";

/** The room for a bar at an edge, in pixels. */
const BAR = 14;
/** Before the numbers, and between them and the text. */
const EDGE = 12;
const GAP = 14;
/** So many lines beyond the edges are wanted too. */
const AHEAD = 100;
/** So long after the last letter it is looked for, in ms. */
const TYPES = 250;
/** So long a key may be held until what came of it is told, in ms. */
const REST = 400;
/** So much of a line is told. */
const TOLD = 200;
/** So often the view goes on while somebody draws beyond its edge, in ms. */
const HELD = 30;
/** And at least so far, in half pixels. */
const PACE = 8;
/** Presses that follow each other so soon, in ms, and so near, in pixels, are one that counts more. */
const AGAIN = 500;
const NEAR = 4;
/** So far from the edge a place is brought, in pixels. */
const MARGIN = 48;
/** The room under the last line. */
const UNDER = 8;
/** So long a line that is to be told may take to come, in ms. */
const COMES = 10_000;
/** The words of a line that stand before a place in it are told too, as far as this. */
const BEFORE = 40;

/** How somebody has the file before them: where they are in it, what they look for, and whether its lines are wrapped. */
export type Look = {
	/** Or at its end, also when that is further on. */
	top: Top | "end";
	left: number;
	words: string;
	/** Undefined: as its name says. */
	isWrapped?: boolean;
	/** The line with the one that somebody was on, of those that have the words. */
	hit?: number;
	/** What they changed to the text with: the keys stay on the button, and after the pointer they are in the text. */
	by?: "keys" | "pointer";
};
type Unit = "letter" | "word" | "line";
const knownHits = new WeakMap<
	object,
	{ find: string; hits: ReturnType<typeof hitsIn> }
>();
const clamp = (value: number, least: number, most: number) =>
	Math.min(Math.max(value, least), Math.max(most, least));
const at = (spot: Spot): Stretch => ({ from: spot, to: spot });

export function TextView({
	name,
	first,
	read,
	start,
	title,
	isLive = false,
	onOther,
	onMore,
	onDocument,
	onTell,
	onSay,
}: {
	name: string;
	/** Its first lines. */
	first: TextPage;
	read: ReadText;
	/** Where it begins. */
	start?: Look;
	/** What has to be known of the file. */
	title?: ReactNode;
	/** It is being written, as the log of a job that runs is: it opens at its end, and goes on there. */
	isLive?: boolean;
	/** The file has become another one, which is shown now. */
	onOther: (first: TextPage) => void;
	/** It was read on, and there can be something else to know of it. */
	onMore: (page: TextPage) => void;
	/** It can be shown as a document too, and is to be. */
	onDocument?: (now: {
		line: number;
		words: string;
		hit?: number;
		by: "keys" | "pointer";
	}) => void;
	/** For who listens: what came of a key or a button. */
	onTell: (what: string) => void;
	/** And for who looks too. */
	onSay: (why: string) => void;
}) {
	const frame = useRef<HTMLDivElement>(null);
	const area = useRef<HTMLDivElement>(null);
	const field = useRef<HTMLInputElement>(null);
	const switches = useRef<HTMLButtonElement>(null);
	// Who changed from the document to this goes on here.
	const comes = useEffectEvent(() => {
		if (start?.by === "keys") switches.current?.focus();
		else if (start?.by) area.current?.focus({ preventScroll: true });
	});
	useEffect(() => comes(), []);
	const rests = useRef<ReturnType<typeof setTimeout>>(undefined);
	useEffect(() => () => clearTimeout(rests.current), []);
	/** What was to be told of a key is old news by then. */
	const tells = (what: string) => {
		clearTimeout(rests.current);
		onTell(what);
	};
	/** What came of a key that may be held: it is told once, at the end, and once the line is here that it is about. */
	const tellsLater = (says: () => string | undefined) => {
		clearTimeout(rests.current);
		const began = performance.now();
		const tries = () => {
			const what = says();
			if (what !== undefined) onTell(what);
			else if (performance.now() - began < COMES)
				rests.current = setTimeout(tries, REST);
		};
		rests.current = setTimeout(tries, REST);
	};

	// ---- The lines, and how they are laid out ----
	const becomesOther = useRef((_isFile: boolean) => Promise.resolve());
	const linesFrom = (first: TextPage) =>
		new Lines(read, first, (isFile) => becomesOther.current(isFile));
	const [lines, setLines] = useState(() => linesFrom(first));
	useSyncExternalStore(lines.subscribe, lines.version);
	const [found, setFound] = useState<Found>();
	/** Only the lines that have what is looked for are shown. */
	const [isOnly, setOnly] = useState(false);
	const only = useMemo(
		() => (isOnly && found?.total ? lines.only(found) : undefined),
		[isOnly, found, lines],
	);
	/** What is shown: all lines, or some of them. Places and selections count in these. */
	const shown = only ?? lines;
	useSyncExternalStore(shown.subscribe, shown.version);
	const { total } = shown;
	const [isWrapped, setWrapped] = useState(start?.isWrapped ?? isWords(name));
	const [pane, setPane] = useState({ width: 0, height: 0 });
	const [letters, setLetters] = useState<Letters>();
	useLayoutEffect(() => {
		const at = area.current;
		if (!at) return;
		const measures = () =>
			setPane({ width: at.clientWidth, height: at.clientHeight });
		measures();
		const watches = new ResizeObserver(measures);
		watches.observe(at);
		setLetters(lettersOf(at, !isWords(name)));
		return () => watches.disconnect();
	}, [name]);
	const isLog = isLogged(name);
	const cell = letters?.cell ?? 0;
	const gutter = EDGE + Math.max(String(lines.total).length, 2) * cell + GAP;
	const width = Math.max(pane.width - gutter - BAR, 0);
	const layout = useMemo(
		() => letters && new Layout(letters, isWrapped ? width : undefined),
		[letters, isWrapped, width],
	);
	const laidAt = (line: number) => {
		const item = shown.itemAt(line);
		return item && layout?.of(item);
	};
	/** A line that is not here yet takes one row until it is. */
	const rowsIn = (line: number) => laidAt(line)?.rows.length ?? 1;
	const heightOf = (line: number) => rowsIn(line) * ROW;

	// ---- What is in sight ----
	const [ownTop, setTop] = useState<Top | "end">(
		start?.top ?? (isLive ? "end" : START),
	);
	const [ownLeft, setLeft] = useState(start?.left ?? 0);
	/** At the end it goes on with what is added there. */
	const [isFollowing, setFollowing] = useState(isLive);
	/** Where the view stands when so much room is left. */
	const standsIn = (height: number) => {
		const last = endOf(total, height - UNDER, heightOf);
		const top = ownTop === "end" || compared(ownTop, last) > 0 ? last : ownTop;
		// The line can have fewer rows than when this was its place.
		const high = heightOf(top.line);
		const into = top.into < high ? top.into : high - ROW;
		return { last, top: compared(top, last) < 0 ? { ...top, into } : top };
	};
	const drawnFrom = ({ line: from, into }: Top) => {
		const drawn: DrawnRow[] = [];
		let y = -into;
		let line = from;
		for (; line < total && y < pane.height; line++) {
			const laid = laidAt(line);
			const rows = laid?.rows.length ?? 1;
			for (
				let nth = Math.max(Math.floor(-y / ROW), 0);
				nth < rows && y + nth * ROW < pane.height;
				nth++
			)
				drawn.push({ line, laid, nth, y: y + nth * ROW });
			y += rows * ROW;
		}
		return { drawn, until: line - 1 };
	};
	// What is in sight tells how wide the lines are, and so whether there is a bar under them.
	const loose = drawnFrom(standsIn(pane.height).top);
	const widest = Math.max(lines.longest * cell, layout?.widest ?? 0);
	const isWide = widest > width && width > 0;
	const room = {
		width,
		height: pane.height - (isWide && !isWrapped ? BAR : 0),
	};
	const { top, last } = standsIn(room.height);
	const { drawn, until } = room.height === pane.height ? loose : drawnFrom(top);
	const mostLeft = isWrapped
		? 0
		: Math.max(widest + 2 * cell + MORE - room.width, 0);
	const left = clamp(ownLeft, 0, mostLeft);
	useEffect(() => {
		if (pane.height > 0) shown.wants(top.line - AHEAD, until + AHEAD);
	}, [shown, top.line, until, pane.height]);
	const failure =
		lines.isOther || drawn.every(({ laid }) => laid)
			? undefined
			: shown.failure;
	const saysFailure = useEffectEvent((why: string) => tells(why));
	useEffect(() => {
		if (failure) saysFailure(failure);
	}, [failure]);

	/** Where somebody is among all lines of the file. */
	const numberOf = (line: number) =>
		shown.numberOf(line) ?? found?.lines[line - found.before] ?? 0;
	/** Whoever looks for something and has gone nowhere since is brought back when they look for nothing any more. It counts in the file. */
	const origin = useRef<Pick<Look, "top" | "left">>(undefined);
	/** Who goes to the end stays there, also when more is added. */
	const stands = (next: Top) =>
		setTop(
			compared(next, last) < 0 || compared(last, START) === 0 ? next : "end",
		);
	const pan = (right: number, down: number) => {
		origin.current = undefined;
		leaves();
		const next = moved(top, -down, total, heightOf);
		const nextLeft = clamp(left - right, 0, mostLeft);
		stands(next);
		setLeft(nextLeft);
		const isMoved = compared(compared(next, last) > 0 ? last : next, top) !== 0;
		return isMoved || nextLeft !== left;
	};
	useWheel(frame, {
		// The next turn can come before the page is drawn again, and goes on from this one.
		pans: (right, down) => flushSync(() => pan(right, down)),
		zooms: () => {},
	});
	/** Where a place in a line is, by rows. */
	const placeOf = ({ line, at }: Spot): Top => {
		const laid = laidAt(line);
		return { line, into: (laid ? rowAt(laid.rows, at) : 0) * ROW };
	};
	const isShown = (spot: Spot) =>
		belowTop(top, placeOf(spot), room.height - ROW, heightOf) !== undefined;
	/** Moved as little as needed, or so that it is in the middle where it was not in sight. */
	const shows = (
		spot: Spot,
		isCentred = false,
		/** And what stands from there to this letter. */
		to = spot.at,
	) => {
		const place = placeOf(spot);
		if (!isShown(spot))
			setTop(
				moved(
					place,
					isCentred
						? -(room.height - ROW) / 2
						: compared(place, top) < 0
							? 0
							: ROW - room.height,
					total,
					heightOf,
				),
			);
		// What somebody looks at is not pushed away by what is written at the end.
		else if (ownTop === "end" && spot.line < total - 1) setTop(top);
		const laid = laidAt(spot.line);
		if (isWrapped || !laid) return;
		const x = xOf(laid.line, spot.at);
		const before = isCentred ? room.width / 2 : MARGIN;
		if (x < left + (left > 0 ? MARGIN : 0)) setLeft(Math.max(x - before, 0));
		else if (xOf(laid.line, to) > left + room.width - MARGIN)
			setLeft(x - (isCentred ? before : room.width - before));
	};

	// ---- What is selected ----
	/** From where it was begun to where somebody is now; both are the same where nothing is selected. */
	const [held, setHeld] = useState<Stretch | undefined>();
	const taken = held && !isNothing(held) ? held : undefined;
	const { copies, isCopied, isCopying, forgets } = useCopying();
	const takes = (next: Stretch | undefined) => {
		setHeld(next);
		forgets();
	};
	/** A place behind the last letter is where that is. Where a line goes on behind what is here of it, its end is its end all the same. */
	const settled = ({ line, at }: Spot): Spot => {
		const item = shown.itemAt(line);
		return {
			line,
			at: !item || item.cut ? at : Math.min(at, item.text.length),
		};
	};
	/** Whoever is at the end of all that can be shown of a line is at its end. */
	const inLine = (line: number, at: number): Spot => {
		const laid = laidAt(line);
		const isEnd = laid?.isShort && at >= laid.line.text.length;
		return { line, at: isEnd && shown.isAll(line) ? END : at };
	};
	const unitAt = (spot: Spot, unit: Unit): Stretch => {
		const { line } = spot;
		if (unit === "letter") return at(spot);
		if (unit === "line")
			return {
				from: { line, at: 0 },
				to: line < total - 1 ? { line: line + 1, at: 0 } : { line, at: END },
			};
		const text = shown.itemAt(line)?.text ?? "";
		const [from, to] = wordAt(text, spot.at, isWords(name));
		const laid = laidAt(line);
		if (!laid || from === to)
			return { from: { line, at: from }, to: { line, at: to } };
		// A picture can be several signs, and none of them goes alone.
		const isShown = to <= laid.line.text.length;
		return {
			from: { line, at: beside(laid.line, from + 1, -1) },
			to: { line, at: isShown ? beside(laid.line, to - 1, 1) : to },
		};
	};
	const pressed = useRef<{ unit: Unit; began: Stretch }>(undefined);
	/** A word that was taken in a line of which not all was here: it can go on behind that. */
	const word = useRef<{ of: Stretch; spots: readonly Spot[] }>(undefined);
	const pointer = useRef({ x: 0, y: 0 });
	const presses = useRef({ count: 0, time: 0, x: 0, y: 0 });
	const pointOf = (event: { clientX: number; clientY: number }) => {
		const box = area.current?.getBoundingClientRect();
		return {
			x: event.clientX - (box?.left ?? 0),
			y: event.clientY - (box?.top ?? 0),
		};
	};
	/** The place in a row that is nearest to so many pixels from its left. */
	const spotIn = (line: number, nth: number, x: number): Spot => {
		const laid = laidAt(line);
		const row = laid?.rows[nth];
		if (!laid || !row) return { line, at: 0 };
		const to = nearest(laid.line, xOf(laid.line, row.from) + x - row.indent);
		// Behind the last letter of a row that goes on is the beginning of the next.
		const end =
			nth < laid.rows.length - 1 ? beside(laid.line, row.to, -1) : row.to;
		return inLine(line, clamp(to, row.from, end));
	};
	const spotAt = ({ x, y }: { x: number; y: number }): Spot => {
		const row = drawn
			.filter((row) => row.y <= clamp(y, 0, room.height - 1))
			.at(-1);
		if (!row) return { line: 0, at: 0 };
		if (y >= row.y + ROW && row.line === total - 1)
			return settled({ line: row.line, at: END });
		return spotIn(row.line, row.nth, x - gutter + left);
	};
	/** Something is in it, and it is no place alone. */
	const isSome = ({ from, to }: Stretch) =>
		from.line !== to.line || from.at !== to.at;
	const stretches = () => {
		if (!pressed.current) return;
		const { unit } = pressed.current;
		let { began } = pressed.current;
		// More of its line can have come since.
		if (unit === "word" && isSome(began))
			began = joined(began, unitAt(began.from, unit));
		const spot = spotAt(pointer.current);
		const now = unitAt(spot, unit);
		const all = joined(began, now);
		// It ends where the pointer is, on whichever side that is.
		const isBack =
			now.from.line - began.from.line || now.from.at - began.from.at;
		const next = isBack < 0 ? { from: all.to, to: all.from } : all;
		takes(next);
		// The one where it began can be such a word as well as the one under the pointer.
		const spots = [spot, began.from].filter(
			({ line }) => shown.itemAt(line)?.cut,
		);
		word.current =
			unit === "word" && spots.length > 0 ? { of: next, spots } : undefined;
	};
	/** All of the line is here now in which somebody is. */
	const isHeldWhole =
		held && [held.from.line, held.to.line].every((line) => shown.isAll(line));
	const goesOnWith = useEffectEvent(() => {
		const { of, spots = [] } = word.current ?? {};
		word.current = undefined;
		if (!of || of !== held) return;
		const was = sorted(of);
		const all = spots.reduce(
			(all, spot) => joined(all, unitAt(spot, "word")),
			was,
		);
		// What was drawn upwards still ends above.
		takes(was.from === of.from ? all : { from: all.to, to: all.from });
	});
	useEffect(() => {
		if (isHeldWhole) goesOnWith();
	}, [isHeldWhole]);
	const follows = useEffectEvent(stretches);
	const [isDrawn, setDrawn] = useState(false);
	const goesOn = useEffectEvent(() => {
		const { x, y } = pointer.current;
		// Also just beyond the edge it goes on at a pace that somebody can see: there may be no room for more on the screen.
		const beyond = (at: number, from: number, to: number) =>
			at < from ? at - from - PACE : at > to ? at - to + PACE : 0;
		const down = beyond(y, 0, room.height);
		const right = isWrapped ? 0 : beyond(x, gutter, gutter + room.width);
		if (down || right) pan(-right / 2, -down / 2);
	});
	useEffect(() => {
		if (!isDrawn) return;
		const timer = setInterval(() => goesOn(), HELD);
		return () => clearInterval(timer);
	}, [isDrawn]);
	// The view moves under the pointer.
	// biome-ignore lint/correctness/useExhaustiveDependencies: whenever it has moved
	useLayoutEffect(() => follows(), [top.line, top.into, left]);
	const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
		// With the other button, and with Ctrl on a Mac, the system's menu opens.
		if (event.button !== 0 || (event.ctrlKey && !isMod(event))) return;
		const point = pointOf(event);
		event.currentTarget.setPointerCapture(event.pointerId);
		const before = presses.current;
		const isAgain =
			event.timeStamp - before.time < AGAIN &&
			Math.hypot(point.x - before.x, point.y - before.y) < NEAR;
		const count = isAgain ? (before.count % 3) + 1 : 1;
		presses.current = { count, time: event.timeStamp, ...point };
		pointer.current = point;
		origin.current = undefined;
		leaves();
		// What somebody reads and takes does not go on under them when more is written.
		setTop(top);
		goal.current = undefined;
		const unit =
			point.x < gutter - GAP / 2 || count === 3
				? "line"
				: count === 2
					? "word"
					: "letter";
		const now = unitAt(spotAt(point), unit);
		pressed.current = {
			unit,
			began: event.shiftKey && held ? at(held.from) : now,
		};
		setDrawn(true);
		stretches();
	};
	const lets = () => {
		pressed.current = undefined;
		setDrawn(false);
	};
	const takesAll = () => {
		leaves();
		takes(all);
		tells(`${linesText(total)} selected`);
	};
	const all = { from: { line: 0, at: 0 }, to: { line: total - 1, at: END } };
	/** All of it, where that is known to be too much before it is read. */
	const { from: head, to: tail } = sorted(taken ?? all);
	const isAll =
		head.line + head.at === 0 && tail.line === total - 1 && tail.at === END;
	const isTooMuch = isAll && !only && lines.size + lines.total > COPIED_AT_MOST;
	/** What is selected, and where that is nothing the whole file. */
	const copied = taken ?? all;
	const copy = () => {
		const { from, to } = sorted(copied);
		if (isTooMuch) return onSay(`Not copied: ${TOO_MUCH}`);
		const { of, spots } = word.current ?? {};
		const spot = spots?.find(({ line }) => line === to.line);
		let size = sizeOf(copied);
		const makes = async () => {
			// Of the line behind the last end nothing is taken, and it can be too long to be read.
			const isBehindEnd = to.at === 0 && to.line > from.line;
			const texts = await shown.textOf(
				from.line,
				to.line - (isBehindEnd ? 1 : 0),
			);
			if (isBehindEnd) texts.push("");
			const end = texts.length - 1;
			const until =
				of === held && spot
					? Math.max(wordAt(texts[end], spot.at, isWords(name))[1], to.at)
					: to.at;
			if (from.line === to.line)
				size = sizeOf({ from, to: { ...to, at: until } }, texts[end].length);
			texts[end] = texts[end].slice(0, until);
			texts[0] = texts[0].slice(from.at);
			const text = new Blob([texts.join("\n")], { type: "text/plain" });
			if (text.size > COPIED_AT_MOST) throw new Error(TOO_MUCH);
			return { "text/plain": text };
		};
		copies(["text/plain"], makes).then(
			(isCopied) => isCopied && tells(`${size} copied`),
			(error: Error) => onSay(error.message),
		);
	};
	/** `long`: how long its line is, where more of it has come than what is here. */
	const sizeOf = (stretch: Stretch, long?: number) => {
		const { from, to } = sorted(stretch);
		const item = shown.itemAt(from.line);
		const laid = item && layout?.of(item);
		const isToEnd = to.at === END && (from.at === 0 || item?.cut !== false);
		if (from.line !== to.line || !laid || (isToEnd && from.at === 0))
			return linesText(linesOf(stretch));
		const end = Math.min(to.at, long ?? item.text.length);
		const shownTo = Math.min(end, laid.line.text.length);
		return count(
			lettersIn(laid.line, from.at, shownTo) + end - shownTo,
			"character",
		);
	};

	// ---- Finding ----
	const [words, setWords] = useState(start?.words ?? "");
	/** What is looked for now, until it is there. */
	const [asked, setAsked] = useState<string>();
	const [failed, setFailed] = useState<{ why: string; find: string }>();
	const isLast = useRef<string>(undefined);
	/** The line of what somebody was on in the document, until it is looked for here. */
	const wasOn = useRef(start?.hit);
	/** So many times something was looked for. */
	const searches = useRef(0);
	const isLate = useDelayedFlag(asked !== undefined, SOON);
	/** A place to which somebody is brought once its line is here. */
	const [aim, setAim] = useState<{ line: number; find: string; pick: Which }>();
	/** Steps that were pressed before that line was here, where they go on from one place in it. */
	const waiting = useRef<(1 | -1)[]>([]);
	/** Enter was pressed before there was an answer: whoever did that wants to be there, and does not only look. */
	const isMeant = useRef(false);
	/** Somebody goes elsewhere before they were brought there. */
	const leaves = () => {
		isMeant.current = false;
		waiting.current = [];
		setAim(undefined);
	};
	const goesTo = (line: number, find = "", pick: Which = "first") => {
		takes(at({ line, at: 0 }));
		shows({ line, at: 0 }, true);
		setAim({ line, find, pick });
	};
	/** As much of a line as is shown. */
	const textIn = (line: number) => shown.itemAt(line)?.text.slice(0, SHOWN);
	const aimed = aim && shown.itemAt(aim.line);
	const isWhole = aim && shown.isAll(aim.line);
	const hit =
		aim && placeIn(hitsIn(textIn(aim.line) ?? "", aim.find), aim.pick);
	/** All is here that can be said of it. */
	const isReached =
		aimed && (isWhole || !aim?.find || (hit && aim.pick !== "last"));
	const arrives = useEffectEvent(() => {
		if (!aim || !aimed) return;
		const { line, find, pick } = aim;
		setAim(undefined);
		// Behind the last one of a line comes the next line.
		if (!hit && typeof pick === "object")
			return void goesOnTo(line, "after" in pick ? 1 : -1);
		const spot = { line, at: hit?.[0] ?? 0 };
		takes(at(spot));
		shows(spot, true, hit?.[1]);
		if (find && !hit && aimed.text.length > SHOWN)
			onSay(
				`It stands behind character ${SHOWN.toLocaleString("en-US")} of this line, and no more of a line is shown.`,
			);
		// Of very many only those around a place are named: among these one goes on by their order alone.
		if (isOnly && found && nthOf(found, numberOf(line)) < 0)
			lines.finds(found.find, numberOf(line)).then(
				(around) => isLast.current === around.find && setFound(around),
				() => {},
			);
		const place = found && whichAt(found, spot);
		tells(
			[
				place && found && `${said(place)} of ${said(found.timesTotal)}`,
				toldOf(line, spot.at),
			]
				.filter(Boolean)
				.join(", "),
		);
		const way = waiting.current.shift();
		if (way) goesOnFrom(spot, way);
	});
	// From one place it can go on to the next at once.
	const reached = isReached ? aim : undefined;
	useLayoutEffect(() => {
		if (reached) arrives();
	}, [reached]);
	/** What is told of a line, with the place in it that somebody came to; undefined until it is here. */
	const toldOf = (line: number, at = 0) => {
		const text = shown.itemAt(line)?.text;
		if (text === undefined) return undefined;
		const from = at > TOLD - BEFORE ? at - BEFORE : 0;
		const told = text.slice(from, from + TOLD).trim();
		return `Line ${(numberOf(line) + 1).toLocaleString("en-US")}: ${from ? "… " : ""}${told || "empty"}`;
	};
	const asksFor = async (
		find: string,
		near: number,
		lands: (found: Found) => void | Promise<void>,
	) => {
		isLast.current = find;
		searches.current++;
		setAsked(find);
		setFailed(undefined);
		try {
			const found = await lines.finds(find, near);
			if (isLast.current !== find) return;
			setFound(found);
			await lands(found);
			if (isLast.current !== find) return;
		} catch (error) {
			// Of another file it is looked for once that is here.
			if (isLast.current !== find || lines.isOther) return;
			const why = (error as Error).message;
			// What was found before is not what the field has now.
			drops(find);
			setFailed({ why, find });
			tells(why);
		}
		setAsked(undefined);
	};
	/** Nothing has it any more, and all lines are shown: what was selected and where somebody was counts among these. */
	const showsAll = useEffectEvent(() => {
		if (!only) return;
		takes(undefined);
		setTop({ line: numberOf(top.line), into: 0 });
	});
	/** What was found goes, where it is of other words than these. */
	const drops = useEffectEvent((find: string) => {
		if (!found || found.find === find) return;
		showsAll();
		setFound(undefined);
	});
	/** Which of the lines that have it a line is that is shown. */
	const nthIn = (found: Found, line: number) =>
		only ? line : nthOf(found, line);
	/** Which place of all that have it is the one where somebody is, from 1. */
	const whichAt = (found: Found, { line, at }: Spot) =>
		whichOf(
			found,
			numberOf(line),
			at,
			hitsIn(shown.itemAt(line)?.text ?? "", found.find),
		);
	/** To a line of the file that has it. */
	const goesToFound = (found: Found, line: number, pick: Which = "first") =>
		goesTo(isOnly ? nthOf(found, line) : line, found.find, pick);
	/** The next one from a line on, or the one before. Where that is not among those that are here, they are asked for first. */
	const nextFrom = async (
		found: Found,
		line: number,
		way: 1 | -1,
		lands: (found: Found, line: number) => void,
	) => {
		const step = stepFrom(found, line, way, lines.total - 1);
		if ("to" in step) return lands(found, step.to);
		const { near, end } = step;
		await asksFor(found.find, near, (next) =>
			end === undefined
				? nextFrom(next, line, way, lands)
				: lands(next, next.lines[end === 0 ? 0 : next.lines.length - 1]),
		);
	};
	/** The line where somebody is, and whether they see it. */
	const here = held && lineHeld(held);
	const isInSight =
		here !== undefined &&
		isShown(here === held?.to.line ? held.to : { line: here, at: 0 });
	/** Whoever has gone elsewhere, or has selected something, since they began to look is not taken from there. */
	const hasLeft = () =>
		// Where only the lines that have it are shown, others take their places now, and nobody can stay where they are.
		!only && origin.current === undefined && !isMeant.current;
	/** In the view as it is by then, and not as it was when it was asked for. */
	const comesTo = useEffectEvent((found: Found, line: number) => {
		if (hasLeft()) return;
		goesToFound(found, line);
		if (isMeant.current) origin.current = undefined;
	});
	const landed = useEffectEvent((found: Found, near: number) => {
		if (found.total > 0)
			return hasLeft() ? undefined : nextFrom(found, near - 1, 1, comesTo);
		showsAll();
		const named = lineNamed(found.find, lines.total);
		if (named !== undefined) {
			if (hasLeft()) return;
			goesTo(named);
			if (isMeant.current) origin.current = undefined;
			return;
		}
		tells(`No line has ${found.find}`);
	});
	/** Where somebody is who begins to look for something. */
	const begins = () => {
		const isHere = top.line > 0 || top.into > 0;
		origin.current ??= {
			top: only ? { line: isHere ? numberOf(top.line) : 0, into: 0 } : ownTop,
			left,
		};
		return origin.current.top;
	};
	/** Whether something is asked for now that was not before. */
	const looks = () => {
		const find = words.trim() && !isNumber(words) ? words : undefined;
		if (find && find === (asked ?? found?.find)) return false;
		isMeant.current = false;
		// Steps that still wait went through what was looked for before.
		waiting.current = [];
		if (!find) {
			isLast.current = undefined;
			searches.current++;
			setAsked(undefined);
			setFailed(undefined);
			setFound(undefined);
			if (words) {
				begins();
				const line = lineNamed(words, lines.total);
				if (line !== undefined) goesTo(line);
				return false;
			}
			const back = origin.current;
			if (back) {
				setTop(back.top);
				setLeft(back.left);
				takes(undefined);
			} else if (only) {
				// All lines are there again, and the one where somebody was is where it was.
				const line = isInSight ? here : top.line;
				const number = numberOf(line);
				const { into } = placeOf({ line, at: 0 });
				const down = belowTop(top, { line, into }, room.height, heightOf) ?? 0;
				takes(held && at({ line: number, at: held.to.at }));
				const high = (line: number) => {
					const item = lines.itemAt(line);
					return ((item && layout?.of(item).rows.length) ?? 1) * ROW;
				};
				setTop(moved({ line: number, into: 0 }, -down, lines.total, high));
			}
			origin.current = undefined;
			return false;
		}
		const from = begins();
		const near =
			wasOn.current ?? (from === "end" ? numberOf(top.line) : from.line);
		wasOn.current = undefined;
		void asksFor(find, near, (found) => landed(found, near));
		return true;
	};
	const looksNow = useEffectEvent(() => void looks());
	useEffect(() => {
		// Nothing is at once nothing.
		const timer = setTimeout(() => looksNow(), words ? TYPES : 0);
		return () => clearTimeout(timer);
	}, [words]);
	/** Which one of what was found somebody is on. */
	const nth = here === undefined || !found ? -1 : nthIn(found, here);
	/** To the next line that has it, or the one before. */
	const goesOnTo = async (line: number, way: 1 | -1) => {
		if (!found) return;
		const pick = way > 0 ? "first" : "last";
		if (only) return goesTo((line + way + total) % total, found.find, pick);
		await nextFrom(found, line, way, ({ find }, to) => goesTo(to, find, pick));
	};
	const steps = (way: 1 | -1) => {
		const isNamed = isNumber(words) || (found?.find === words && !found.total);
		const named = isNamed ? lineNamed(words, lines.total) : undefined;
		if (named !== undefined) {
			// Somebody is there, and the field has done what it was for.
			goesToLine(named);
			setWords("");
			return area.current?.focus({ preventScroll: true });
		}
		if (isNumber(words)) return;
		if (looks() || asked !== undefined) {
			isMeant.current = true;
			return;
		}
		if (!found?.total) return;
		origin.current = undefined;
		setWentOn(words);
		if (aim && !aimed) return void waiting.current.push(way);
		if (!held) return void goesOnTo(top.line - way, way);
		goesOnFrom(held.to, way);
	};
	const goesOnFrom = ({ line, at: letter }: Spot, way: 1 | -1) => {
		if (!found) return;
		// Another one in the same line comes first.
		const item = shown.itemAt(line);
		const pick = way > 0 ? { after: letter } : { before: letter };
		const other = placeIn(hitsIn(textIn(line) ?? "", found.find), pick);
		if (other || (way > 0 && item?.cut && nth >= 0))
			return setAim({ line, find: found.find, pick });
		void goesOnTo(line, way);
	};
	/** Whoever has gone on to what was found did not mean the line. */
	const [wentOn, setWentOn] = useState("");
	const offered =
		/^\s*[\d,]+\s*$/.test(words) &&
		words !== wentOn &&
		found?.total &&
		found.find === words
			? lineNamed(words, lines.total)
			: undefined;
	/** To a line by its number in the file, among all of them. */
	const goesToLine = (line: number) => {
		leaves();
		origin.current = undefined;
		setOnly(false);
		goesTo(line);
	};
	const countOf = () => {
		if (!words.trim() || failed) return undefined;
		if (isNumber(words))
			// It leads to the last one then, and that is not the one that was named.
			return lineNamed(words, Number.MAX_SAFE_INTEGER) !==
				lineNamed(words, lines.total)
				? linesText(lines.total)
				: undefined;
		if (asked !== undefined || !found) return isLate ? "…" : undefined;
		if (found.total === 0)
			return lineNamed(found.find, lines.total) === undefined ? "None" : "line";
		const place =
			here === undefined || !held
				? undefined
				: whichAt(found, {
						line: here,
						at: here === held.to.line ? held.to.at : 0,
					});
		const all = said(found.timesTotal);
		return <span>{place === undefined ? all : `${said(place)}/${all}`}</span>;
	};
	/** Between all lines and those that have it: the line where somebody is stays where it is, or the next one that has it. */
	const switchesOnly = async () => {
		if (!found) return;
		origin.current = undefined;
		const line = isInSight ? here : top.line;
		/** One line can have several, and somebody is on one of them. */
		const on = held?.to.line === line ? held.to.at : -1;
		const pick = hitsIn(textIn(line) ?? "", found.find).some(
			([from]) => from === on,
		)
			? { after: on - 1 }
			: "first";
		if (only) {
			const number = shown.numberOf(line) ?? (await shown.numberWhen(line));
			setOnly(false);
			return goesTo(number, found.find, pick);
		}
		await nextFrom(found, line - 1, 1, (found, to) => {
			setOnly(true);
			// Behind the last of them that one is the nearest.
			const nth = to < line ? found.total - 1 : nthOf(found, to);
			goesTo(nth, found.find, to === line ? pick : "first");
		});
	};
	/** Lines that have it somewhere behind what is here of them, and those that somebody wants to see whole. */
	const [opened, setOpened] = useState<ReadonlySet<number>>(new Set());
	const unseen = [...new Set(drawn.map(({ line }) => line))].filter((line) => {
		const item = shown.itemAt(line);
		if (!item?.cut) return false;
		// Also those in which somebody is, or began: what they take there does not end where what is here does.
		const isHeld = held?.from.line === line || here === line;
		if (isHeld || opened.has(numberOf(line))) return true;
		return (
			found &&
			nthIn(found, line) >= 0 &&
			hitsIn(item.text, found.find).length === 0
		);
	});
	const wanted = unseen.join(" ");
	/** A long line is drawn in many rows, and what was found in it is the same for each. */
	const hitsOf = (line: { text: string }, find: string) => {
		const known = knownHits.get(line);
		if (known?.find === find) return known.hits;
		const hits = hitsIn(line.text, find);
		knownHits.set(line, { find, hits });
		return hits;
	};
	useEffect(() => {
		shown.wantsWhole(wanted ? wanted.split(" ").map(Number) : []);
	}, [shown, wanted]);
	// What somebody came to can stand in what did not come, and then there is nothing to see of it.
	const missed = here === undefined ? undefined : shown.missedOf(here);
	const saysMissed = useEffectEvent((why: string) => {
		// That it is another file by now is said by itself.
		if (!lines.isOther) onSay(`The rest of this line did not come. ${why}`);
	});
	useEffect(() => {
		if (missed) saysMissed(missed);
	}, [missed]);
	/** Shows all of a line that is cut short. */
	const opens = async (line: number) => {
		// What comes is read from here on, also where the file ended here.
		setTop(top);
		const item = shown.itemAt(line);
		if (!item?.cut || item.text.length > SHOWN)
			return onSay(
				`No more than ${SHOWN.toLocaleString("en-US")} characters of a line are shown. A press on its number takes all of it.`,
			);
		try {
			await shown.asksNow(line);
			setOpened((opened) => new Set(opened).add(numberOf(line)));
		} catch (error) {
			onSay((error as Error).message);
		}
	};

	// ---- A file that grows, or is another one by now ----
	useEffect(() => {
		becomesOther.current = async (isFile) => {
			const first = await read({ from: 0, limit: PAGE });
			// Nobody is there any more who would want to know.
			if (!area.current) return;
			setLines(linesFrom(first));
			setFound(undefined);
			setAsked(undefined);
			leaves();
			setOnly(false);
			// What was selected is not there any more, and the place is the nearest to it that there is.
			if (held) {
				const line = Math.min(numberOf(held.to.line), first.lines_in_file - 1);
				takes(at({ line: Math.max(line, 0), at: 0 }));
			}
			if (only) setTop({ line: numberOf(top.line), into: 0 });
			if (!isFile) return onMore(first);
			onOther(first);
			onSay("The file has changed: this is its text now.");
		};
	});
	// What was looked for is looked for again there, and nobody is brought to it.
	const looksAgain = useEffectEvent(() => {
		if (words.trim() && !isNumber(words))
			void asksFor(words, numberOf(top.line), () => {});
	});
	const wasLines = useRef(lines);
	useEffect(() => {
		if (wasLines.current !== lines) looksAgain();
		wasLines.current = lines;
	}, [lines]);
	/** The lines that came can have it too. Nobody waits for that, and who steps from one to the next goes on. */
	const findsMore = useEffectEvent(async () => {
		if (!found || asked !== undefined) return;
		const search = searches.current;
		try {
			const more = await lines.finds(found.find, numberOf(here ?? top.line));
			if (search === searches.current) setFound(more);
		} catch {
			// What was found before stays, and the next time it is looked for again.
		}
	});
	/** By where somebody is when it has been read, and not when that began. */
	const stays = useEffectEvent(() => {
		// Whoever is at the end goes on there only where they follow it. A place beyond the end would go on too, until it is there.
		if (!isFollowing || ownTop !== "end") setTop(top);
	});
	const readsOn = async () => {
		try {
			const more = await lines.readsOn(() => stays());
			if (!more) return false;
			onMore(more);
			void findsMore();
			return true;
		} catch {
			// What is here stays, and it is looked at again later.
			return false;
		}
	};
	useGrowing(readsOn, { isLive, hasMore: lines.hasMore });
	/** There is something further down that somebody may not know of. */
	const isBehind =
		(isLog || lines.hasGrown) && ownTop !== "end" && compared(top, last) < 0;

	// ---- The keys ----
	/** How far to the right somebody was before they went over a shorter row. */
	const goal = useRef<number>(undefined);
	const xOfSpot = (spot: Spot) => {
		const laid = laidAt(spot.line);
		if (!laid) return 0;
		const row = laid.rows[rowAt(laid.rows, spot.at)];
		return xOf(laid.line, spot.at) - xOf(laid.line, row.from) + row.indent;
	};
	/** So many rows further down, or up. */
	const byRows = (spot: Spot, by: number): Spot => {
		const laid = laidAt(spot.line);
		let { line } = spot;
		let nth = (laid ? rowAt(laid.rows, spot.at) : 0) + by;
		while (nth < 0 && line > 0) {
			line--;
			nth += rowsIn(line);
		}
		while (nth >= rowsIn(line) && line < total - 1) {
			nth -= rowsIn(line);
			line++;
		}
		if (nth < 0) return { line: 0, at: 0 };
		if (nth >= rowsIn(line)) return settled({ line, at: END });
		goal.current ??= xOfSpot(spot);
		return spotIn(line, nth, goal.current);
	};
	const besideSpot = (
		{ line, at }: Spot,
		way: 1 | -1,
		isWord: boolean,
	): Spot => {
		const laid = laidAt(line);
		const long = laid?.line.text.length ?? 0;
		if (way < 0 && at === 0)
			return line > 0 ? settled({ line: line - 1, at: END }) : { line, at };
		// All of it comes, and the next press goes on in it.
		if (way > 0 && at >= long && laid?.isShort && !shown.isAll(line)) {
			void opens(line);
			return { line, at };
		}
		if (way > 0 && at >= long)
			return line < total - 1 ? { line: line + 1, at: 0 } : { line, at };
		if (!laid) return { line, at };
		return inLine(
			line,
			isWord ? wordFrom(laid.line.text, at, way) : beside(laid.line, at, way),
		);
	};
	/** The letter behind a place, as it is told. */
	const letterOf = ({ line, at }: Spot) => {
		const laid = laidAt(line)?.line;
		const letter = laid?.text.slice(at, beside(laid, at, 1)) ?? "";
		return HIDDEN.test(letter) && [...letter].length === 1 && letter !== "\t"
			? nameOf(letter)
			: letter;
	};
	const rowEnd = ({ line, at }: Spot, way: 1 | -1): Spot => {
		const laid = laidAt(line);
		if (!laid) return { line, at: way < 0 ? 0 : END };
		const nth = rowAt(laid.rows, at);
		if (way > 0 && laid.isShort && nth === laid.rows.length - 1)
			return { line, at: END };
		return spotIn(line, nth, way < 0 ? 0 : Number.MAX_SAFE_INTEGER);
	};
	const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
		const { key, shiftKey, altKey, ctrlKey } = event;
		if (event.nativeEvent.isComposing) return;
		const does = (what: () => void) => {
			event.preventDefault();
			what();
		};
		const isField = event.target === field.current;
		const isHere = event.target === area.current;
		const isFar = isMod(event);
		const letter = key.toLowerCase();
		if (key === "F3" || (isFar && letter === "g"))
			return does(() => steps(shiftKey ? -1 : 1));
		// As in other editors on a Mac; elsewhere it is the one above.
		if (ctrlKey && letter === "g")
			return does(() => {
				setWords(":");
				field.current?.focus();
			});
		if (isFar && !shiftKey && !altKey) {
			if (letter === "f")
				return does(() => {
					// What is selected in a line is most likely what is looked for.
					const { from, to } = sorted(taken ?? all);
					const isWord =
						isHere && from.line === to.line && to.at - from.at <= FIND;
					const word = isWord && textIn(from.line)?.slice(from.at, to.at);
					// Before the next key is pressed: the field has them, and that key takes their place.
					if (word) flushSync(() => setWords(word));
					field.current?.focus();
					field.current?.select();
				});
			// In the field it copies what is selected under it, unless something is marked there.
			const isFree =
				isField &&
				field.current?.selectionStart === field.current?.selectionEnd;
			if (letter === "c" && taken && (isHere || isFree)) return does(copy);
			if (letter === "a" && isHere) return does(takesAll);
		}
		if (!isHere || total === 0) return;
		if (key === "Escape") {
			if (!taken && !words) return;
			event.stopPropagation();
			return does(() => (taken ? takes(held && at(held.to)) : setWords("")));
		}
		const isMac = isFar && !ctrlKey;
		// On a Mac Option goes by words, elsewhere Ctrl does.
		const isByWord = isMac ? false : altKey || ctrlKey;
		const isEnd = isFar || ctrlKey;
		const page = Math.max(1, Math.floor(room.height / ROW) - 1);
		const from: Spot =
			held && isShown(held.to) ? held.to : { line: top.line, at: 0 };
		const head = { line: 0, at: 0 };
		const tail = { line: total - 1, at: END };
		const ways: { [key: string]: (() => Spot) | undefined } = {
			ArrowUp: () => (isMac ? head : byRows(from, -1)),
			ArrowDown: () => (isMac ? tail : byRows(from, 1)),
			ArrowLeft: () =>
				isMac ? rowEnd(from, -1) : besideSpot(from, -1, isByWord),
			ArrowRight: () =>
				isMac ? rowEnd(from, 1) : besideSpot(from, 1, isByWord),
			PageUp: () => byRows(from, -page),
			PageDown: () => byRows(from, page),
			Home: () => (isEnd ? head : rowEnd(from, -1)),
			End: () => (isEnd ? settled(tail) : rowEnd(from, 1)),
			" ": () => byRows(from, shiftKey ? -page : page),
		};
		const way = ways[key];
		if (!way) return;
		does(() => {
			origin.current = undefined;
			leaves();
			const isUpDown = /^(ArrowUp|ArrowDown|Page|PageUp|PageDown| )$/.test(key);
			if (!isUpDown) goal.current = undefined;
			// Whoever has looked elsewhere goes on from what is in sight.
			const isAway = !held || !isShown(held.to);
			const isJump = isEnd && !isByWord;
			const to = isAway && !isJump && key.startsWith("Arrow") ? from : way();
			const isLong = shiftKey && key !== " ";
			const next = { from: isLong && held ? held.from : to, to };
			takes(next);
			if (to.line === total - 1 && to.at === END) setTop("end");
			else if (/^(Page| )/.test(key))
				pan(
					0,
					(key === "PageUp" || (key === " " && shiftKey) ? 1 : -1) * page * ROW,
				);
			else shows(to);
			const isRest = laidAt(to.line)?.isShort && to.at > 0 && to.at !== END;
			tellsLater(() =>
				isNothing(next)
					? isUpDown || isEnd || !held || held.to.line !== to.line
						? toldOf(to.line)
						: isRest && !letterOf(to)
							? "The line goes on"
							: letterOf(to)
					: `${sizeOf(next)} selected`,
			);
		});
	};

	const why = failed?.why ?? failure;
	const inSight = linesIn(top, room.height, total, heightOf);
	const whole = heightOf(top.line);
	const along = barOf(
		top.line + top.into / whole + inSight / 2,
		inSight > 0 ? room.height / inSight : ROW,
		total,
		room.height,
	);
	/** Where a bar stands in the file, by the line in the middle of the view. */
	const goesAlong = (middle: number) => {
		origin.current = undefined;
		leaves();
		// The lines there can take more rows than those that are in sight now.
		if (middle + inSight / 2 > total - 0.01) return setTop("end");
		const line = clamp(middle - inSight / 2, 0, total - 1);
		const from = Math.floor(line);
		stands({ line: from, into: (line - from) * heightOf(from) });
	};
	/** The line at the head of the view has its number in its first whole row, where it begins above. */
	const firstWhole = drawn.find(({ y }) => y >= 0);
	const isNumbered = (row: DrawnRow) =>
		row === firstWhole ||
		(row.nth === 0 && !(row.y < 0 && firstWhole?.line === row.line));
	const marks =
		along && found && !only ? marksOf(found, total, along.room) : [];
	const goesToMark = (line: number) => {
		if (!found) return;
		origin.current = undefined;
		leaves();
		void nextFrom(found, line - 1, 1, ({ find }, to) => goesTo(to, find));
	};
	/** Where somebody was before the lines were wrapped, or were not any more, and how far down that was. */
	const kept = useRef<{ spot: Spot; down: number }>(undefined);
	const wraps = () => {
		const isHeld = held && isShown(held.to);
		const first = firstWhole ?? drawn[0];
		const spot = isHeld
			? held.to
			: { line: first.line, at: first.laid?.rows[first.nth].from ?? 0 };
		const down = belowTop(top, placeOf(spot), room.height, heightOf) ?? 0;
		if (ownTop !== "end") kept.current = { spot, down };
		setWrapped(!isWrapped);
		setLeft(0);
	};
	const keeps = useEffectEvent(() => {
		if (!kept.current) return;
		const { spot, down } = kept.current;
		kept.current = undefined;
		setTop(moved(placeOf(spot), -down, total, heightOf));
		const laid = laidAt(spot.line);
		const x = laid && !isWrapped ? xOf(laid.line, spot.at) : 0;
		setLeft(x > room.width - MARGIN ? x - room.width / 3 : 0);
	});
	// biome-ignore lint/correctness/useExhaustiveDependencies: once the lines are laid out anew
	useLayoutEffect(() => keeps(), [isWrapped]);
	/** The letter at the head of the view, where that is in the middle of a line, and the place that was made of it. */
	const headed = useRef<{ top: Top; at: number }>(undefined);
	/** In a pane of another width a line has other rows, and the same letter is at the head of the view. */
	const rewraps = useEffectEvent((was: Layout, now: Layout) => {
		if (was.room === undefined || now.room === undefined) return;
		const item = shown.itemAt(top.line);
		if (ownTop === "end" || top.into === 0 || !item) return;
		const before = headed.current;
		const at =
			before && compared(before.top, top) === 0
				? before.at
				: (was.of(item).rows[Math.floor(top.into / ROW)]?.from ?? 0);
		const next = {
			line: top.line,
			into: rowAt(now.of(item).rows, at) * ROW,
		};
		headed.current = { top: next, at };
		setTop(next);
	});
	const wasLayout = useRef(layout);
	useLayoutEffect(() => {
		if (wasLayout.current && layout) rewraps(wasLayout.current, layout);
		wasLayout.current = layout;
	}, [layout]);
	return (
		<section
			aria-label="Text"
			tabIndex={-1}
			onKeyDown={onKeyDown}
			className="@container flex h-full min-h-0 min-w-0 flex-col overflow-clip rounded-2xl bg-ink outline-none"
		>
			{/* biome-ignore lint/a11y/noStaticElementInteractions: a press beside what is in it leaves the keys in the text */}
			<div
				className="flex min-h-11 flex-wrap items-center gap-x-3 py-1 pr-2 pl-3"
				onMouseDown={(event) => {
					const { target, currentTarget } = event;
					if ((target as Element).closest("input, [tabindex='0']")) return;
					// A button takes the keys from nobody who has them here.
					event.preventDefault();
					const isHere = currentTarget.parentElement?.contains(
						document.activeElement,
					);
					if (!isHere || !(target as Element).closest("button"))
						area.current?.focus({ preventScroll: true });
				}}
			>
				{title && <div className="min-w-0 flex-1 basis-64">{title}</div>}
				<div className="ml-auto flex min-w-0 shrink grow basis-100 items-center justify-end gap-1 @md:gap-2">
					{total > 0 && (
						<CopyTool
							label={
								isTooMuch
									? `All ${sizeOf(copied)}: ${TOO_MUCH}`
									: `Copy ${taken ? "" : "all "}${sizeOf(copied)}`
							}
							aria-disabled={isTooMuch || undefined}
							size={taken && sizeOf(taken)}
							isCopied={isCopied}
							isCopying={isCopying}
							onClick={copy}
						/>
					)}
					{isWide && (
						<Tool
							label="Wrap long lines"
							aria-pressed={isWrapped}
							className={SWITCH}
							onClick={wraps}
						>
							<WrapText aria-hidden />
						</Tool>
					)}
					{/* Beside the field, so that it is in the same place in the document. */}
					{onDocument && (
						<AsText
							ref={switches}
							isOn
							onPress={(by) =>
								onDocument({
									line: numberOf(top.line),
									words,
									hit:
										found && held && nth >= 0 && isInSight
											? numberOf(held.to.line)
											: undefined,
									by,
								})
							}
						/>
					)}
					{lines.total > 0 && (
						<Finder
							field={field}
							where={linesText(lines.total)}
							words={words}
							onWords={setWords}
							most={FIND}
							clears="Clear"
							onEscape={() => {
								setWords("");
								area.current?.focus({ preventScroll: true });
								return true;
							}}
							count={countOf()}
							more={
								words.trim() !== "" &&
								found !== undefined &&
								found.total > 0 && (
									<Tool
										label="Only matching lines"
										aria-pressed={isOnly}
										className={cn(SWITCH, "size-6")}
										onMouseDown={(event) => event.preventDefault()}
										onClick={() =>
											void switchesOnly().catch((error: Error) =>
												onSay(error.message),
											)
										}
									>
										<ListFilter aria-hidden />
									</Tool>
								)
							}
							offer={
								offered === undefined
									? undefined
									: {
											label: `Go to line ${(offered + 1).toLocaleString("en-US")}`,
											onPress: () => {
												goesToLine(offered);
												area.current?.focus({ preventScroll: true });
											},
										}
							}
							onStep={steps}
							onEnter={steps}
							onDown={() => area.current?.focus({ preventScroll: true })}
						/>
					)}
				</div>
			</div>
			<div ref={frame} className="relative min-h-0 flex-1">
				<div
					ref={area}
					data-slot="text"
					data-takes-keys
					role="application"
					aria-roledescription="text"
					aria-label={`${name}, ${linesText(lines.total)}`}
					// biome-ignore lint/a11y/noNoninteractiveTabindex: the keys go through it and select
					tabIndex={0}
					onFocus={() => {
						// Who comes with the keys is at a place, as in an editor.
						const isByKeys =
							!document.documentElement.matches("[data-pointer]");
						if (isByKeys && total > 0 && !taken && !(held && isShown(held.to)))
							takes(at({ line: top.line, at: 0 }));
					}}
					onPointerDown={onPointerDown}
					onPointerMove={(event) => {
						if (!pressed.current) return;
						pointer.current = pointOf(event);
						stretches();
					}}
					onPointerUp={lets}
					onPointerCancel={lets}
					className="group/text absolute inset-0 cursor-text touch-none select-none overflow-clip font-mono text-xs leading-4.5 outline-none [font-variant-ligatures:none]"
				>
					{/* The bars have their own room. */}
					<div
						className="absolute top-0 left-0 overflow-clip"
						style={{ height: room.height, width: gutter + room.width }}
					>
						{drawn.map((row) => {
							const { line, laid } = row;
							const part = taken && partOf(taken, line);
							return (
								<TextRow
									key={`${line} ${row.nth}`}
									row={row}
									number={isNumbered(row) ? shown.numberOf(line) : undefined}
									inFile={numberOf(line)}
									gutter={gutter}
									left={left}
									room={room.width}
									tones={laid && isLog ? tonesOf(laid.line.text) : []}
									hits={laid && found ? hitsOf(laid.line, found.find) : []}
									stretch={taken}
									caret={held?.to}
									isBright={taken ? part !== undefined : line === here}
									isHere={!taken && line === here}
									onOpens={() => {
										// The button goes, and the keys stay in the text.
										area.current?.focus({ preventScroll: true });
										void opens(line);
									}}
								/>
							);
						})}
					</div>
					{left > 0 && (
						<i
							aria-hidden
							className="pointer-events-none absolute inset-y-0 z-20 border-line-2 border-l"
							style={{ left: gutter - 4 }}
						/>
					)}
					{lines.total === 0 && (
						<p className="grid h-full place-content-center p-6 font-sans text-quiet text-sm">
							The file is empty
						</p>
					)}
				</div>
				{why && (
					<PartFails
						why={why}
						onAgain={() => {
							area.current?.focus({ preventScroll: true });
							if (!failed) return shown.again();
							const near = numberOf(top.line);
							void asksFor(failed.find, near, (found) => landed(found, near));
						}}
					/>
				)}
				<div className="pointer-events-none absolute inset-0 [--bar:var(--outline)]">
					{marks.map(({ y, height }) => (
						<i
							key={y}
							aria-hidden
							data-slot="text-found"
							className="absolute right-0.5 w-2.5 bg-warning/55 forced-colors:bg-[Mark]"
							style={{ top: 4 + y, height }}
						/>
					))}
					<div className="absolute inset-y-0 right-0" style={{ left: gutter }}>
						<Bars
							across={{
								bar: isWrapped
									? undefined
									: barOf(
											left + room.width / 2,
											1,
											mostLeft + room.width,
											room.width,
										),
								onGoes: (to) => pan(left - (to - room.width / 2), 0),
							}}
							along={{
								bar: along,
								onGoes: goesAlong,
								marks,
								onMark: goesToMark,
							}}
						/>
					</div>
				</div>
				{isBehind && (
					<div className="absolute right-5 bottom-3">
						<Tooltip content="To the end">
							<button
								type="button"
								aria-label="To the end"
								className={cn(
									growingButton({ size: "icon-sm" }),
									"floating rounded-full shadow-card",
								)}
								onMouseDown={(event) => event.preventDefault()}
								onClick={() => {
									area.current?.focus({ preventScroll: true });
									origin.current = undefined;
									leaves();
									takes(undefined);
									setFollowing(true);
									setTop("end");
								}}
							>
								<ArrowDown aria-hidden />
							</button>
						</Tooltip>
					</div>
				)}
			</div>
		</section>
	);
}

const said = (n: number) => n.toLocaleString("en-US");

/** Where along its bar something was found, each place once, how long that is, and from which line on. What is nearly everywhere has no marks. */
function marksOf(
	{ lines, total: all, along }: Found,
	total: number,
	room: number,
) {
	// None lies over another, or it would be brighter and mean nothing by it.
	const placeOf = (line: number) =>
		Math.round(((line / total) * (room - 2)) / 2) * 2;
	const marks = new Map<number, Mark>();
	if (along && lines.length < all)
		for (const [from, to] of along) {
			const y = placeOf(from);
			marks.set(y, { y, height: Math.max(placeOf(to) - y, 2), line: from });
		}
	else
		for (const line of lines) {
			const y = placeOf(line + 0.5);
			if (!marks.has(y)) marks.set(y, { y, height: 2, line });
		}
	const own = [...marks.values()];
	return own.reduce((sum, { height }) => sum + height, 0) < room / 2 ? own : [];
}
