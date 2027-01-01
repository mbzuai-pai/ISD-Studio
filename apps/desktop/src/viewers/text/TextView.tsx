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
import {
	beside,
	Layout,
	type Letters,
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
	isWrapped: boolean;
};
type Unit = "letter" | "word" | "line";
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
	/** For who listens: what came of a key or a button. */
	onTell: (what: string) => void;
	/** And for who looks too. */
	onSay: (why: string) => void;
}) {
	const frame = useRef<HTMLDivElement>(null);
	const area = useRef<HTMLDivElement>(null);
	const field = useRef<HTMLInputElement>(null);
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
	const becomesOther = useRef(() => Promise.resolve());
	const linesFrom = (first: TextPage) =>
		new Lines(read, first, () => becomesOther.current());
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
		const fits = () => setLetters(lettersOf(at, !isWords(name)));
		fits();
		// Letters of the system stand here until Studio's own have come.
		document.fonts.addEventListener("loadingdone", fits);
		return () => {
			watches.disconnect();
			document.fonts.removeEventListener("loadingdone", fits);
		};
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
	const numberOf = (line: number) => shown.numberOf(line) ?? 0;
	/** Whoever looks for something and has gone nowhere since is brought back when they look for nothing any more. It counts in the file. */
	const origin = useRef<Pick<Look, "top" | "left">>(undefined);
	/** Who goes to the end stays there, also when more is added. */
	const stands = (next: Top) =>
		setTop(
			compared(next, last) < 0 || compared(last, START) === 0 ? next : "end",
		);
	const pan = (right: number, down: number) => {
		origin.current = undefined;
		const next = moved(top, -down, total, heightOf);
		const nextLeft = clamp(left - right, 0, mostLeft);
		stands(next);
		setLeft(nextLeft);
		const isMoved = compared(compared(next, last) > 0 ? last : next, top) !== 0;
		return isMoved || nextLeft !== left;
	};
	useWheel(frame, { pans: pan, zooms: () => {} });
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
	/** A place behind the last letter is where that is. */
	const settled = ({ line, at }: Spot): Spot => {
		const text = shown.itemAt(line)?.text;
		return { line, at: text === undefined ? at : Math.min(at, text.length) };
	};
	const unitAt = (spot: Spot, unit: Unit): Stretch => {
		const { line } = spot;
		if (unit === "letter") return at(spot);
		if (unit === "line")
			return {
				from: { line, at: 0 },
				to: line < total - 1 ? { line: line + 1, at: 0 } : { line, at: END },
			};
		const [from, to] = wordAt(
			shown.itemAt(line)?.text ?? "",
			spot.at,
			isWords(name),
		);
		return { from: { line, at: from }, to: { line, at: to } };
	};
	const pressed = useRef<{ unit: Unit; began: Stretch }>(undefined);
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
		return { line, at: clamp(to, row.from, end) };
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
	const stretches = () => {
		if (!pressed.current) return;
		const { unit, began } = pressed.current;
		const now = unitAt(spotAt(pointer.current), unit);
		const all = joined(began, now);
		// It ends where the pointer is, on whichever side that is.
		const isBack =
			now.from.line - began.from.line || now.from.at - began.from.at;
		takes(isBack < 0 ? { from: all.to, to: all.from } : all);
	};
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
		takes(all);
		tells(`${linesText(total)} selected`);
	};
	const all = { from: { line: 0, at: 0 }, to: { line: total - 1, at: END } };
	/** All of it, where that is known to be too much before it is read. */
	const isTooMuch =
		!taken && !only && lines.size + lines.total > COPIED_AT_MOST;
	/** What is selected, and where that is nothing the whole file. */
	const copied = taken ?? all;
	const copy = () => {
		const { from, to } = sorted(copied);
		if (isTooMuch) return onSay(`Not copied: ${TOO_MUCH}`);
		const makes = async () => {
			const texts = await shown.textOf(from.line, to.line);
			const end = texts.length - 1;
			texts[end] = texts[end].slice(0, to.at);
			texts[0] = texts[0].slice(from.at);
			const text = new Blob([texts.join("\n")], { type: "text/plain" });
			if (text.size > COPIED_AT_MOST) throw new Error(TOO_MUCH);
			return { "text/plain": text };
		};
		copies(["text/plain"], makes).then(
			(isCopied) => isCopied && tells(`${sizeOf(copied)} copied`),
			(error: Error) => onSay(error.message),
		);
	};
	const sizeOf = (stretch: Stretch) => {
		const { from, to } = sorted(stretch);
		return from.line === to.line && to.at !== END
			? count(to.at - from.at, "character")
			: linesText(linesOf(stretch));
	};

	// ---- Finding ----
	const [words, setWords] = useState(start?.words ?? "");
	/** What is looked for now, until it is there. */
	const [asked, setAsked] = useState<string>();
	const [failed, setFailed] = useState<{ why: string; find: string }>();
	const isLast = useRef<string>(undefined);
	/** So many times something was looked for. */
	const searches = useRef(0);
	const isLate = useDelayedFlag(asked !== undefined, SOON);
	/** A place to which somebody is brought once its line is here. */
	const [aim, setAim] = useState<{ line: number; find: string; pick: Which }>();
	const goesTo = (line: number, find = "", pick: Which = "first") => {
		takes(at({ line, at: 0 }));
		shows({ line, at: 0 }, true);
		setAim({ line, find, pick });
	};
	/** As much of a line as is shown. */
	const textIn = (line: number) => shown.itemAt(line)?.text.slice(0, SHOWN);
	const aimed = aim && shown.itemAt(aim.line);
	const hit =
		aim && placeIn(hitsIn(textIn(aim.line) ?? "", aim.find), aim.pick);
	/** All is here that can be said of it. */
	const isReached =
		aimed && (!aimed.cut || !aim?.find || (hit && aim.pick !== "last"));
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
				`It stands behind the first ${SHOWN.toLocaleString("en-US")} characters of this line, which are all that is shown.`,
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
			setFailed({ why, find });
			tells(why);
		}
		setAsked(undefined);
	};
	/** Which of the lines that have it a line is that is shown. */
	const nthIn = (found: Found, line: number) =>
		isOnly ? line : nthOf(found, line);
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
	/** In the view as it is by then, and not as it was when it was asked for. */
	const comesTo = useEffectEvent((found: Found, line: number) =>
		goesToFound(found, line),
	);
	const landed = useEffectEvent((found: Found, near: number) => {
		if (found.total > 0) return nextFrom(found, near - 1, 1, comesTo);
		const named = lineNamed(found.find, lines.total);
		if (named !== undefined) return goesTo(named);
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
		if (!find) {
			isLast.current = undefined;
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
				setTop(moved({ line: number, into: 0 }, -down, lines.total, () => ROW));
			}
			origin.current = undefined;
			return false;
		}
		const from = begins();
		const near = from === "end" ? numberOf(top.line) : from.line;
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
		if (isNumber(words) || looks() || asked !== undefined || !found?.total)
			return;
		origin.current = undefined;
		setWentOn(words);
		if (!held) return void goesOnTo(top.line - way, way);
		const { line, at: letter } = held.to;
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
		origin.current = undefined;
		setOnly(false);
		goesTo(line);
	};
	const countOf = () => {
		if (!words.trim() || isNumber(words) || failed) return undefined;
		if (asked !== undefined || !found) return isLate ? "…" : undefined;
		if (found.total === 0)
			return lineNamed(found.find, lines.total) === undefined ? "0" : "line";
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
			setOnly(false);
			return goesTo(numberOf(line), found.find, pick);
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
		if (opened.has(numberOf(line)) || (aim?.line === line && !isReached))
			return true;
		return (
			found &&
			nthIn(found, line) >= 0 &&
			hitsIn(item.text, found.find).length === 0
		);
	});
	const wanted = unseen.join(" ");
	useEffect(() => {
		shown.wantsWhole(wanted ? wanted.split(" ").map(Number) : []);
	}, [shown, wanted]);
	/** Shows all of a line that is cut short. */
	const opens = (line: number) => {
		// What comes is read from here on, also where the file ended here.
		setTop(top);
		const item = shown.itemAt(line);
		if (!item?.cut || item.text.length > SHOWN)
			return onSay(
				`Only the first ${SHOWN.toLocaleString("en-US")} characters of a line are shown. A copy has all of them.`,
			);
		setOpened(new Set(opened).add(numberOf(line)));
	};

	// ---- A file that grows, or is another one by now ----
	useEffect(() => {
		becomesOther.current = async () => {
			const first = await read({ from: 0, limit: PAGE });
			setLines(linesFrom(first));
			setFound(undefined);
			setAsked(undefined);
			setAim(undefined);
			setOnly(false);
			// What was selected is not there any more, and the place is the nearest to it that there is.
			if (held) {
				const line = Math.min(numberOf(held.to.line), first.lines_in_file - 1);
				takes(at({ line: Math.max(line, 0), at: 0 }));
			}
			if (only) setTop({ line: numberOf(top.line), into: 0 });
			onOther(first);
			onSay("The file has changed: this is its text now.");
		};
	});
	// What was looked for is looked for again there, and nobody is brought to it.
	const looksAgain = useEffectEvent(() => {
		if (words.trim()) void asksFor(words, numberOf(top.line), () => {});
	});
	const wasLines = useRef(lines);
	useEffect(() => {
		if (wasLines.current !== lines) looksAgain();
		wasLines.current = lines;
	}, [lines]);
	/** The lines that came can have it too. Nobody waits for that, and who steps from one to the next goes on. */
	const findsMore = async () => {
		if (!found || asked !== undefined) return;
		const search = searches.current;
		try {
			const more = await lines.finds(found.find, numberOf(here ?? top.line));
			if (search === searches.current) setFound(more);
		} catch {
			// What was found before stays, and the next time it is looked for again.
		}
	};
	const readsOn = async () => {
		try {
			const stays = () => {
				// Whoever is at the end goes on there only where they follow it.
				if (!isFollowing && ownTop === "end") setTop(top);
			};
			if (!(await lines.readsOn(stays))) return false;
			void findsMore();
			return true;
		} catch {
			// What is here stays, and it is looked at again later.
			return false;
		}
	};
	useGrowing(readsOn, { isLive, hasMore: lines.hasMore });
	/** There is something further down that somebody may not know of. */
	const isBehind = (isLive || lines.hasGrown) && ownTop !== "end";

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
		if (way > 0 && at >= long && laid?.isShort) {
			opens(line);
			return { line, at: long };
		}
		if (way > 0 && at >= long)
			return line < total - 1 ? { line: line + 1, at: 0 } : { line, at };
		if (!laid) return { line, at };
		return {
			line,
			at: isWord
				? wordFrom(laid.line.text, at, way)
				: beside(laid.line, at, way),
		};
	};
	const rowEnd = ({ line, at }: Spot, way: 1 | -1): Spot => {
		const laid = laidAt(line);
		if (!laid) return { line, at: way < 0 ? 0 : END };
		const nth = rowAt(laid.rows, at);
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
						: (shown.itemAt(to.line)?.text.slice(to.at, to.at + 1) ??
							(isRest ? "The line goes on" : ""))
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
					{/* It comes and goes, and nothing else moves. */}
					{words.trim() !== "" && found !== undefined && found.total > 0 && (
						<Tool
							label="Only lines that have it"
							aria-pressed={isOnly}
							className={SWITCH}
							onClick={() => void switchesOnly()}
						>
							<ListFilter aria-hidden />
						</Tool>
					)}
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
							offer={
								offered === undefined
									? undefined
									: {
											label: `Go to line ${(offered + 1).toLocaleString("en-US")}`,
											onPress: () => goesToLine(offered),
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
						if (isByKeys && total > 0 && !(held && isShown(held.to)))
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
									gutter={gutter}
									left={left}
									room={room.width}
									tones={laid && isLog ? tonesOf(laid.line.text) : []}
									hits={laid && found ? hitsIn(laid.line.text, found.find) : []}
									stretch={taken}
									caret={held?.to}
									isBright={taken ? part !== undefined : line === here}
									onOpens={() => {
										// The button goes, and the keys stay in the text.
										area.current?.focus({ preventScroll: true });
										opens(line);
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
