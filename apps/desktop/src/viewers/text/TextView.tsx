// The text viewer: the lines of a file with their numbers, as an editor shows them, in which words are found and from which they are
// copied. What it can do is in `docs/design/design-system.md`, section 6.
import { WrapText } from "lucide-react";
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
import { Button } from "@/components/ui/button";
import { useDelayedFlag } from "@/design-system/components/useDelayedFlag";
import { isMod } from "@/design-system/shortcuts";
import { Bars } from "../Bars";
import { CopyTool, useCopying } from "../copying";
import { Finder } from "../Finder";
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
import { Lines } from "./lines";
import {
	belowTop,
	compared,
	endOf,
	linesIn,
	moved,
	START,
	type Top,
} from "./place";
import { type DrawnRow, TextRow } from "./TextRow";
import {
	END,
	FIND,
	hitsIn,
	isNothing,
	isWords,
	joined,
	lineNamed,
	linesOf,
	linesText,
	nextOf,
	partOf,
	type ReadText,
	type Spot,
	type Stretch,
	sorted,
	type TextPage,
	wordAt,
	wordFrom,
} from "./text";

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
/** Presses that follow each other so soon, in ms, and so near, in pixels, are one that counts more. */
const AGAIN = 500;
const NEAR = 4;
/** So far from the edge a place is brought, in pixels. */
const MARGIN = 48;
/** The room under the last line, and with a button there. */
const UNDER = 8;
const FOOT = 40;
/** So often a file that is being written is looked at, in ms; and where that takes a while, so much less often than it takes. */
const LIVE = 2000;
const SPARES = 10;

/** How somebody has the file before them: where they are in it, what they look for, and whether its lines are wrapped. */
export type Look = {
	/** Or at its end, also when that is further on. */
	top: Top | "end";
	left: number;
	words: string;
	isWrapped: boolean;
};
type Found = Awaited<ReturnType<Lines["finds"]>>;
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
	/** How it looked before the file became another one. */
	start?: Look;
	/** What has to be known of the file. */
	title?: ReactNode;
	/** It is being written, as the log of a job that runs is: what is added to it is shown as it comes. */
	isLive?: boolean;
	/** The file is another one by now: it has to be read anew. */
	onOther: (now: Look) => void;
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
	/** What came of a key that may be held: it is told once, at the end. */
	const tellsLater = (what: string) => {
		clearTimeout(rests.current);
		rests.current = setTimeout(() => onTell(what), REST);
	};

	// ---- The lines, and how they are laid out ----
	const becomesOther = useRef(() => {});
	const [lines] = useState(
		() => new Lines(read, first, () => becomesOther.current()),
	);
	useSyncExternalStore(lines.subscribe, lines.version);
	const { total } = lines;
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
	const cell = letters?.cell ?? 0;
	const gutter = EDGE + Math.max(String(total).length, 2) * cell + GAP;
	const width = Math.max(pane.width - gutter - BAR, 0);
	const layout = useMemo(
		() => letters && new Layout(letters, isWrapped ? width : undefined),
		[letters, isWrapped, width],
	);
	const laidAt = (line: number) => {
		const item = lines.itemAt(line);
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
	const isOffered = lines.hasMore && !isLive;
	/** Where the view stands when so much room is left. */
	const standsIn = (height: number) => {
		const last = endOf(total, height - (isOffered ? FOOT : UNDER), heightOf);
		const top = ownTop === "end" || compared(ownTop, last) > 0 ? last : ownTop;
		const into = Math.min(top.into, heightOf(top.line) - ROW / 2);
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
		return { drawn, foot: y, until: line - 1 };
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
	const { drawn, foot, until } =
		room.height === pane.height ? loose : drawnFrom(top);
	const mostLeft = isWrapped ? 0 : Math.max(widest + 2 * cell - room.width, 0);
	const left = clamp(ownLeft, 0, mostLeft);
	useEffect(() => {
		if (pane.height > 0) lines.wants(top.line - AHEAD, until + AHEAD);
	}, [lines, top.line, until, pane.height]);
	const failure = drawn.every(({ laid }) => laid) ? undefined : lines.failure;
	const saysFailure = useEffectEvent((why: string) => tells(why));
	useEffect(() => {
		if (failure) saysFailure(failure);
	}, [failure]);

	/** Whoever looks for something and has gone nowhere since is brought back when they look for nothing any more. */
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
	const shows = (spot: Spot, isCentred = false) => {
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
		const laid = laidAt(spot.line);
		if (isWrapped || !laid) return;
		const x = xOf(laid.line, spot.at);
		if (x < left + (left > 0 ? MARGIN : 0)) setLeft(Math.max(x - MARGIN, 0));
		if (x > left + room.width - MARGIN) setLeft(x - room.width + MARGIN);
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
		const text = lines.itemAt(line)?.text;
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
		const [from, to] = wordAt(lines.itemAt(line)?.text ?? "", spot.at);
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
		const beyond = (at: number, from: number, to: number) =>
			at < from ? at - from : at > to ? at - to : 0;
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
		if (point.y >= foot && isOffered) return;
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
	/** What is selected, and where that is nothing the whole file. */
	const copied = taken ?? all;
	const copy = () => {
		const { from, to } = sorted(copied);
		const makes = async () => {
			const texts = await lines.textOf(from.line, to.line);
			const end = texts.length - 1;
			texts[end] = texts[end].slice(0, to.at);
			texts[0] = texts[0].slice(from.at);
			return {
				"text/plain": new Blob([texts.join("\n")], { type: "text/plain" }),
			};
		};
		copies(["text/plain"], makes).then(
			(isCopied) => isCopied && tells(`${sizeOf(copied)} copied`),
			(error: Error) => onSay(error.message),
		);
	};
	const sizeOf = (stretch: Stretch) => {
		const { from, to } = sorted(stretch);
		return from.line === to.line && to.at !== END
			? count(to.at - from.at, "letter")
			: linesText(linesOf(stretch));
	};

	// ---- Finding ----
	const [words, setWords] = useState(start?.words ?? "");
	const [found, setFound] = useState<Found>();
	/** What is looked for now, until it is there. */
	const [asked, setAsked] = useState<string>();
	const [failed, setFailed] = useState<{ why: string; find: string }>();
	const isLast = useRef<string>(undefined);
	const isLate = useDelayedFlag(asked !== undefined, SOON);
	/** A line to which somebody is brought once it is here. */
	const [aim, setAim] = useState<{ line: number; find: string }>();
	const goesTo = (line: number, find = "") => {
		takes(at({ line, at: 0 }));
		shows({ line, at: 0 }, true);
		setAim({ line, find });
	};
	const aimed = aim && lines.itemAt(aim.line);
	const hit = aim && aimed && hitsIn(aimed.text, aim.find)[0];
	/** All is here that can be said of it. */
	const isReached = aimed && (hit || !aimed.cut || !aim?.find);
	const arrives = useEffectEvent(() => {
		if (!aim || !aimed) return;
		const spot = { line: aim.line, at: hit?.[0] ?? 0 };
		takes(at(spot));
		shows(spot, true);
		setAim(undefined);
		const nth = found?.lines.indexOf(aim.line) ?? -1;
		tells(
			[
				nth >= 0 &&
					found &&
					`${(nth + 1).toLocaleString("en-US")} of ${linesText(found.total)}`,
				toldOf(aim.line),
			]
				.filter(Boolean)
				.join(", "),
		);
	});
	useLayoutEffect(() => {
		if (isReached) arrives();
	}, [isReached]);
	const toldOf = (line: number) => {
		const text = lines.itemAt(line)?.text.slice(0, TOLD).trim();
		return `Line ${(line + 1).toLocaleString("en-US")}: ${text || "empty"}`;
	};
	const asksFor = async (find: string, lands: (found: Found) => void) => {
		isLast.current = find;
		setAsked(find);
		setFailed(undefined);
		try {
			const found = await lines.finds(find);
			if (isLast.current !== find) return;
			setFound(found);
			lands(found);
		} catch (error) {
			if (isLast.current !== find) return;
			const why = (error as Error).message;
			setFailed({ why, find });
			tells(why);
		}
		setAsked(undefined);
	};
	/** In the view as it is by then, and not as it was when it was asked for. */
	const landed = useEffectEvent((found: Found) => {
		const from = origin.current?.top ?? top;
		const line = from === "end" ? top.line : from.line;
		const next = found.lines.find((one) => one >= line) ?? found.lines[0];
		if (next !== undefined) return goesTo(next, found.find);
		const named = lineNamed(found.find, total);
		if (named !== undefined) return goesTo(named);
		tells(`No line has ${found.find}`);
	});
	/** Whether something is asked for now that was not before. */
	const looks = () => {
		const find = words.trim() ? words : undefined;
		if (find === (asked ?? found?.find)) return false;
		if (!find) {
			isLast.current = undefined;
			setAsked(undefined);
			setFailed(undefined);
			setFound(undefined);
			if (origin.current) {
				setTop(origin.current.top);
				setLeft(origin.current.left);
				takes(undefined);
			}
			origin.current = undefined;
			return false;
		}
		origin.current ??= { top: ownTop, left };
		void asksFor(find, (found) => landed(found));
		return true;
	};
	const looksNow = useEffectEvent(() => void looks());
	// biome-ignore lint/correctness/useExhaustiveDependencies: a while after the last letter
	useEffect(() => {
		const timer = setTimeout(() => looksNow(), TYPES);
		return () => clearTimeout(timer);
	}, [words]);
	const here = held?.to.line;
	/** Which one of what was found somebody is on. */
	const nth = here === undefined ? -1 : (found?.lines.indexOf(here) ?? -1);
	const steps = (way: 1 | -1) => {
		if (looks() || asked !== undefined || !found) return;
		origin.current = undefined;
		const { lines: all } = found;
		if (all.length === 0) return;
		const line = here ?? top.line - way;
		const next = nextOf(all, line, way);
		const isOver = way > 0 ? all[next] <= line : all[next] >= line;
		if (isOver && all.length < found.total)
			return onSay(
				`Only the first ${linesText(all.length)} that have it can be gone through.`,
			);
		goesTo(all[next], found.find);
	};
	const countOf = () => {
		if (!words.trim() || failed) return undefined;
		if (asked !== undefined || !found) return isLate ? "…" : undefined;
		const all = found.total.toLocaleString("en-US");
		if (found.total === 0 && lineNamed(found.find, total) !== undefined)
			return "line";
		return nth < 0 ? all : `${(nth + 1).toLocaleString("en-US")}/${all}`;
	};
	/** Lines that have it somewhere behind what is here of them, and those that somebody wants to see whole. */
	const [opened, setOpened] = useState<ReadonlySet<number>>(new Set());
	const unseen = [...new Set(drawn.map(({ line }) => line))].filter((line) => {
		const item = lines.itemAt(line);
		if (!item?.cut) return false;
		if (opened.has(line)) return true;
		return (
			found?.lines.includes(line) && hitsIn(item.text, found.find).length === 0
		);
	});
	const wanted = unseen.join(" ");
	useEffect(() => {
		lines.wantsWhole(wanted ? wanted.split(" ").map(Number) : []);
	}, [lines, wanted]);

	// ---- A file that grows, or is another one by now ----
	useEffect(() => {
		becomesOther.current = () =>
			onOther({ top: ownTop, left, words, isWrapped });
	});
	const readsOn = async () => {
		try {
			if (!(await lines.readsOn())) return;
			const find = isLast.current;
			if (find) void asksFor(find, () => {});
		} catch (error) {
			if (!isLive) onSay((error as Error).message);
		}
	};
	const goesOnReading = useEffectEvent(readsOn);
	const wasLive = useRef(false);
	useEffect(() => {
		// What was written last came after the last look.
		if (!isLive && wasLive.current) void goesOnReading();
		wasLive.current = isLive;
		if (!isLive) return;
		let timer: ReturnType<typeof setTimeout>;
		let isOver = false;
		const looksAgain = async () => {
			const began = performance.now();
			if (!document.hidden) await goesOnReading();
			if (isOver) return;
			const took = performance.now() - began;
			timer = setTimeout(looksAgain, Math.max(LIVE, took * SPARES));
		};
		timer = setTimeout(looksAgain, LIVE);
		return () => {
			isOver = true;
			clearTimeout(timer);
		};
	}, [isLive]);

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
		if (isFar && !shiftKey && !altKey) {
			if (letter === "f")
				return does(() => {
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
			tellsLater(
				isNothing(next)
					? isUpDown || isEnd || !held || held.to.line !== to.line
						? toldOf(to.line)
						: (lines.itemAt(to.line)?.text.slice(to.at, to.at + 1) ?? "")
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
	/** The line at the head of the view has its number there too, where it begins above. */
	const firstWhole = drawn.find(({ y }) => y >= 0);
	const marks = along && found ? marksOf(found.lines, total, along.room) : [];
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
					if (
						(event.target as Element).closest("input, button, [tabindex='0']")
					)
						return;
					event.preventDefault();
					area.current?.focus({ preventScroll: true });
				}}
			>
				{title && <div className="min-w-0 grow basis-48">{title}</div>}
				<div className="flex min-w-0 grow basis-80 items-center justify-end gap-2">
					{total > 0 && (
						<CopyTool
							label={`Copy ${taken ? "" : "all "}${sizeOf(copied)}`}
							size={taken && sizeOf(taken)}
							isCopied={isCopied}
							isCopying={isCopying}
							onMouseDown={(event) => event.preventDefault()}
							onClick={copy}
						/>
					)}
					{isWide && (
						<Tool
							label="Wrap long lines"
							aria-pressed={isWrapped}
							className={SWITCH}
							onMouseDown={(event) => event.preventDefault()}
							onClick={() => {
								setWrapped(!isWrapped);
								// The line at the head of the view stays there, from its beginning.
								if (ownTop !== "end") setTop({ line: top.line, into: 0 });
								setLeft(0);
							}}
						>
							<WrapText aria-hidden />
						</Tool>
					)}
					{total > 0 && (
						<Finder
							field={field}
							where={linesText(total)}
							words={words}
							onWords={setWords}
							most={FIND}
							clears="Clear"
							onEscape={() => {
								setWords("");
								return words !== "";
							}}
							count={countOf()}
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
					aria-label={`${name}, ${linesText(total)}`}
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
					{/* The bar under them has its own room. */}
					<div
						className="absolute inset-x-0 top-0 overflow-clip"
						style={{ height: room.height }}
					>
						{drawn.map((row) => {
							const { line, laid } = row;
							const part = taken && partOf(taken, line);
							return (
								<TextRow
									key={`${line} ${row.nth}`}
									row={row}
									isNumbered={row.nth === 0 || row === firstWhole}
									gutter={gutter}
									left={left}
									room={room.width}
									hits={laid && found ? hitsIn(laid.line.text, found.find) : []}
									isOnHit={line === here}
									stretch={taken}
									caret={held?.to}
									isBright={taken ? part !== undefined : line === here}
									onOpens={() => {
										// The button goes, and the keys stay in the text.
										area.current?.focus({ preventScroll: true });
										// What comes is read from here on, also where the file ended here.
										setTop(top);
										const item = lines.itemAt(line);
										if (!item?.cut || item.text.length > SHOWN)
											return onSay(
												`Only the first ${SHOWN.toLocaleString("en-US")} letters of a line are shown. A copy has all of them.`,
											);
										setOpened(new Set(opened).add(line));
									}}
								/>
							);
						})}
					</div>
					{left > 0 && (
						<i
							aria-hidden
							className="pointer-events-none absolute inset-y-0 z-20 w-3 border-line-2 border-l bg-linear-to-r from-black/15 to-transparent"
							style={{ left: gutter - 4 }}
						/>
					)}
					{total === 0 && (
						<p className="grid h-full place-content-center p-6 font-sans text-quiet text-sm">
							The file is empty
						</p>
					)}
					{isOffered && until === total - 1 && (
						<Button
							size="sm"
							variant="secondary"
							className="absolute font-sans"
							style={{ top: foot + 6, left: gutter }}
							onClick={() => {
								area.current?.focus({ preventScroll: true });
								void readsOn();
							}}
						>
							Read on
						</Button>
					)}
				</div>
				{why && (
					<PartFails
						why={why}
						onAgain={() => {
							area.current?.focus({ preventScroll: true });
							if (failed) void asksFor(failed.find, (found) => landed(found));
							else lines.again();
						}}
					/>
				)}
				<div className="pointer-events-none absolute inset-0 [--bar:var(--outline)]">
					{marks.map((y) => (
						<i
							key={y}
							aria-hidden
							data-slot="text-found"
							className="absolute right-0.5 h-0.5 w-2.5 bg-warning forced-colors:bg-[Mark]"
							style={{ top: 4 + y }}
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
							along={{ bar: along, onGoes: goesAlong }}
						/>
					</div>
				</div>
			</div>
		</section>
	);
}

/** Where along its bar something was found, each place once. */
function marksOf(lines: readonly number[], total: number, room: number) {
	const marks = new Set<number>();
	for (const line of lines)
		marks.add(Math.round(((line + 0.5) / total) * (room - 2)));
	return [...marks];
}
