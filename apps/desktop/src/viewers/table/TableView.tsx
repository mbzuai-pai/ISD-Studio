// biome-ignore-all lint/a11y/useSemanticElements: only the cells in sight are there, and it scrolls: they are none of a table's
// biome-ignore-all lint/a11y/useFocusableInteractive: the grid has the keyboard, and says which cell it is on
// biome-ignore-all lint/a11y/useKeyWithClickEvents: as above
// A table in its pane (docs/design/design-system.md, section 6, "Viewers"), as a spreadsheet shows one: a press takes a cell, a drag a
// block of them, a press on a row's number the row, and a press on a name puts the rows in the order of that column. Only what is in
// sight is drawn, and the rows come from the service as they are needed.
import { Check, Copy, LoaderCircle, Search, X } from "lucide-react";
import {
	type KeyboardEvent,
	type MouseEvent,
	type PointerEvent,
	type ReactNode,
	useEffect,
	useEffectEvent,
	useId,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { flushSync } from "react-dom";
import { Button } from "@/components/ui/button";
import {
	Popover,
	PopoverAnchor,
	PopoverContent,
} from "@/components/ui/popover";
import { useDelayedFlag } from "@/design-system/components/useDelayedFlag";
import { detectPlatform } from "@/design-system/shortcuts";
import { cn } from "@/lib/utils";
import { Bars } from "../Bars";
import { SOON } from "../reading";
import { Tool } from "../structure/Tool";
import type { Size } from "../structure/view";
import { barOf } from "../thumb";
import { useWheel } from "../wheel";
import { Cell, Edge, Name } from "./Cell";
import { PAGE, Pages } from "./pages";
import {
	type Block,
	columnsText,
	copyOf,
	FORMED,
	foundIn,
	isIn,
	lastBefore,
	namedSo,
	nameOf,
	type Place,
	type Query,
	type ReadTable,
	rowsText,
	type Span,
	sizeText,
	spanOf,
	type TablePage,
	type TableRow,
	takenOf,
	turned,
} from "./table";
import { clamp, type Fit, fits, fitted, NARROWEST, textOf } from "./widths";

const ROW = 28;
const HEAD = 32;
/** A first column that takes no more of the pane than this stays in sight: it says what a row is about. */
const STAYS = 0.4;
/** What a bar takes of the pane, where there is one. */
const BAR = 14;
/** So much is copied at most, in cells. */
const COPIED_AT_MOST = 2_000_000;
const COPIED = 2000;
/** So long nothing is looked for while somebody types, in ms. */
const TYPES = 250;
/** Once the keys have been still for so long, it is told what came of them, in ms. */
const REST = 400;
/** So often the view goes on while a block is drawn beyond its edge, in ms, and so far each time, in pixels. */
const HELD = 30;
const FURTHER = ROW;
/** The line round what is taken ends so far beyond the pane. */
const BEYOND = 8;
/** With a key a column gets wider by this, in pixels. */
const WIDER = 16;

/** The first column of a row in which the word stands. */
const hitIn = (
	{ cells }: TableRow,
	{ columns }: TablePage,
	find: string,
	among: (column: number) => boolean = () => true,
) =>
	cells.findIndex(
		(text, column) =>
			among(column) &&
			foundIn(textOf(text, columns[column].kind), text, find).some(
				({ isFound }) => isFound,
			),
	);

export function TableView({
	name,
	first,
	start,
	read,
	title,
	onOther,
	onTell,
	onSay,
}: {
	name: string;
	/** The first rows, in the order of the file. */
	first: TablePage;
	/** What was looked for, and in which order, before the file became another one. */
	start: Query;
	read: ReadTable;
	/** What has to be known of the file. */
	title?: ReactNode;
	/** The file is another one by now: it has to be read anew. */
	onOther: (now: Query) => void;
	/** For who listens: what came of a key or a button. */
	onTell: (what: string) => void;
	/** And for who looks too. */
	onSay: (why: string) => void;
}) {
	const id = useId();
	const cellId = ({ at, column }: Place) => `${id}-${at}-${column}`;
	const frame = useRef<HTMLDivElement>(null);
	const grid = useRef<HTMLDivElement>(null);
	const [pane, setPane] = useState<Size>({ width: 0, height: 0 });
	const [fit, setFit] = useState<Fit>({
		widths: [],
		codes: new Set(),
		widthOf: () => 0,
	});
	const { widths } = fit;
	const { columns } = first;
	useLayoutEffect(() => {
		const at = grid.current;
		if (!at) return;
		const measure = () =>
			setPane({ width: at.clientWidth, height: at.clientHeight });
		measure();
		const watches = new ResizeObserver(measure);
		watches.observe(at);
		const fits = () => setFit(fitted(at, first));
		fits();
		// Letters of the system stand here until Studio's own have come.
		document.fonts.addEventListener("loadingdone", fits);
		return () => {
			watches.disconnect();
			document.fonts.removeEventListener("loadingdone", fits);
		};
	}, [first]);
	const rests = useRef<ReturnType<typeof setTimeout>>(undefined);
	useEffect(() => () => clearTimeout(rests.current), []);
	/** What came of a key that may be held: it is told once, at the end. */
	const tellsLater = (what: string) => {
		clearTimeout(rests.current);
		rests.current = setTimeout(() => onTell(what), REST);
	};

	// ---- The rows ----
	const other = useRef(onOther);
	useEffect(() => {
		other.current = onOther;
	});
	const open = (query: Query, page: TablePage) =>
		new Pages(read, query, page, () => other.current(query));
	const [pages, setPages] = useState(() => open({}, first));
	useSyncExternalStore(pages.subscribe, pages.version);
	const { query } = pages;
	const { total } = pages.first;
	/** What is asked for now, until it is there. */
	const [asked, setAsked] = useState<Query>();
	const isLast = useRef<Query>(undefined);
	const isLate = useDelayedFlag(asked !== undefined, SOON);
	const [failed, setFailed] = useState<{ why: string; query: Query }>();
	/** The columns that have the word in their names, where no row has it. */
	const [named, setNamed] = useState<readonly number[]>([]);
	/** Whoever pressed Enter in the field wants to be at what was found. */
	const goes = useRef(false);
	const asks = async (next: Query) => {
		isLast.current = next;
		setAsked(next);
		setFailed(undefined);
		// Whoever had found a row and looks at all of them again stays with it.
		const row =
			query.find && !next.find && blocks.length > 0
				? pages.rowAt(place.at)?.row
				: undefined;
		const gets = async (query: Query, row?: number) => {
			const from = row === undefined ? { from: 0 } : { row };
			const page = await read({ ...from, limit: PAGE, ...query });
			if (page.ref.uri !== first.ref.uri) onOther(next);
			return isLast.current === next && page.ref.uri === first.ref.uri
				? page
				: undefined;
		};
		try {
			let now = next;
			let page = await gets(next, row);
			if (!page) return;
			const names =
				next.find && page.total === 0 ? namedSo(columns, next.find) : [];
			if (names.length > 0) {
				now = { ...next, find: undefined };
				page = await gets(now);
				if (!page) return;
			}
			setNamed(names);
			setPages(open(now, page));
			setLanding({ query: now, page, names });
			onTell(
				names.length > 0
					? `${columnsText(names.length)} named ${next.find}`
					: next.find !== query.find
						? next.find
							? `${rowsText(page.total)} with ${next.find}`
							: rowsText(page.total)
						: next.sort === undefined
							? "In the order of the file"
							: `By ${nameOf(columns, next.sort)}, ${next.down ? "descending" : "ascending"}`,
			);
		} catch (error) {
			if (isLast.current !== next) return;
			setFailed({ why: (error as Error).message, query: next });
			onTell((error as Error).message);
		}
		if (isLast.current === next) setAsked(undefined);
	};
	/** What came, to be shown in the view as it is by then and not as it was when it was asked for. */
	const [landing, setLanding] = useState<{
		query: Query;
		page: TablePage;
		names: readonly number[];
	}>();
	const lands = useEffectEvent(() => {
		if (!landing) return;
		const { query, page, names } = landing;
		const isOnNames = place.at < 0 && names.length === 0;
		const to = {
			at: page.at ?? (isOnNames ? -1 : 0),
			column: names[0] ?? place.column,
		};
		setPlace(to);
		setBlocks(
			page.at === null ? [] : [{ from: to, to, of: blocks.at(-1)?.of }],
		);
		setTop(page.at === null ? 0 : page.at * ROW - room.height / 2);
		if (names.length > 0) brings(names[0]);
		else if (query.find && page.rows[0]) {
			const isSeen = (column: number) => inSight.includes(column);
			if (hitIn(page.rows[0], page, query.find, isSeen) < 0)
				brings(hitIn(page.rows[0], page, query.find));
		}
		if (goes.current) goesToHit(query, page, names);
	});
	// biome-ignore lint/correctness/useExhaustiveDependencies: once for each answer
	useLayoutEffect(() => lands(), [landing]);
	const goesOnAs = useEffectEvent(() => {
		const { sort } = start;
		const isThere = sort !== undefined && sort < columns.length;
		const next = isThere ? start : { find: start.find };
		if (isThere || next.find) void asks(next);
	});
	useEffect(() => goesOnAs(), []);

	// ---- What is in sight ----
	const numbers = 20 + 8 * String(first.rows_in_file).length;
	/** Where each column begins, and behind them where the last one ends. */
	const begins = useMemo(() => {
		const all = [0];
		for (const width of widths) all.push(all[all.length - 1] + width);
		return all;
	}, [widths]);
	const long = begins[begins.length - 1];
	const stays =
		columns.length > 1 &&
		numbers + long > pane.width &&
		(widths[0] ?? 0) <= STAYS * pane.width
			? (widths[0] ?? 0)
			: 0;
	/** Without the bars, each of which can make the other one needed. */
	const whole = {
		width: pane.width - numbers,
		height: pane.height - HEAD,
	};
	const isHigh = (room: number) => total * ROW > room;
	const isWide = long > whole.width - (isHigh(whole.height) ? BAR : 0);
	const isLong = isHigh(whole.height - (isWide ? BAR : 0));
	const room = {
		width: Math.max(whole.width - (isLong ? BAR : 0), 0),
		height: Math.max(whole.height - (isWide ? BAR : 0), 0),
	};
	const most = {
		left: Math.max(0, long - room.width),
		top: Math.max(0, total * ROW - room.height),
	};
	const [ownTop, setTop] = useState(0);
	const [ownLeft, setLeft] = useState(0);
	const [top, left] = [
		clamp(ownTop, 0, most.top),
		clamp(ownLeft, 0, most.left),
	];
	const rows = {
		from: Math.floor(top / ROW),
		to: Math.min(Math.ceil((top + room.height) / ROW), total) - 1,
	};
	const across = {
		from: lastBefore(begins.slice(0, -1), left + stays),
		to: lastBefore(begins.slice(0, -1), left + room.width - 1),
	};
	const inSight = [
		...(stays ? [0] : []),
		...Array.from(
			// Before the words are measured no column has a place.
			{ length: widths.length && Math.max(across.to - across.from + 1, 0) },
			(_, i) => across.from + i,
		).filter((column) => !(stays && column === 0)),
	];
	const lines = Array.from(
		{ length: Math.max(rows.to - rows.from + 1, 0) },
		(_, i) => rows.from + i,
	);
	useEffect(() => {
		if (rows.to >= rows.from) pages.wants(rows.from, rows.to);
	}, [pages, rows.from, rows.to]);
	const pan = (right: number, down: number) => {
		const next = {
			top: clamp(top - down, 0, most.top),
			left: clamp(left - right, 0, most.left),
		};
		setTop(next.top);
		setLeft(next.left);
		if (next.top === top && next.left === left) return false;
		setOpened(undefined);
		return true;
	};
	useWheel(frame, { pans: pan, zooms: () => {} });
	/** Moved sideways as little as needed until all of the column is in sight. */
	const brings = (column: number) => {
		if (column < 0 || (stays && column === 0)) return;
		const [from, to] = [begins[column], begins[column + 1]];
		setLeft((left) => clamp(left, to - room.width, from - stays));
	};
	const shows = ({ at, column }: Place) => {
		if (at >= 0)
			setTop((top) => clamp(top, (at + 1) * ROW - room.height, at * ROW));
		brings(column);
	};

	const setWidth = (column: number, width: number) =>
		setFit((fit) => ({
			...fit,
			widths: fit.widths.map((one, i) => (i === column ? width : one)),
		}));
	/** As wide as the longest cell that is here, and not wider than the pane. */
	const fitsTo = (column: number) => {
		const at = grid.current;
		if (!at) return;
		const texts = lines.map((at) =>
			textOf(pages.rowAt(at)?.cells[column] ?? "", columns[column].kind),
		);
		const width = fits(
			at,
			nameOf(columns, column),
			texts,
			fit.codes.has(column),
		);
		const most = Math.max(room.width - stays, NARROWEST);
		setWidth(column, clamp(width, NARROWEST, most));
	};

	// ---- What is taken ----
	const [place, setPlace] = useState<Place>({ at: 0, column: 0 });
	/** The last one is the one that goes on with Shift. */
	const [blocks, setBlocks] = useState<readonly Block[]>([]);
	const spans = blocks.map((block) => spanOf(block, total, columns.length));
	const taken = useMemo(
		() => takenOf(blocks, total, columns.length),
		[blocks, total, columns.length],
	);
	const held = useRef<{ pointer: number }>(undefined);
	const [isDragged, setDragged] = useState(false);
	const pointer = useRef({ x: 0, y: 0 });
	const takes = (next: readonly Block[]) => {
		setBlocks(next);
		setCopied(0);
		const last = next.at(-1);
		if (last) setPlace(last.to);
		const size = takenOf(next, total, columns.length);
		// Of one cell it is said what stands in it.
		if (size && (size.cells > 1 || size.of !== "cells"))
			tellsLater(`${sizeText(size)} taken`);
	};
	const isMod = (event: { metaKey: boolean; ctrlKey: boolean }) =>
		detectPlatform() === "mac" ? event.metaKey : event.ctrlKey;
	/** Another block beside those there are, or without the one that is pressed again. */
	const adds = (next: Block) => {
		const key = (block: Block) =>
			JSON.stringify(spanOf(block, total, columns.length));
		const without = blocks.filter((block) => key(block) !== key(next));
		setPlace(next.to);
		takes(without.length < blocks.length ? without : [...blocks, next]);
	};
	const placeAt = ({ x, y }: { x: number; y: number }): Place => {
		const beside = clamp(x - numbers, 0, Math.max(room.width - 1, 0));
		const from = beside < stays ? beside : beside + left;
		const down = clamp(y - HEAD, 0, Math.max(room.height - 1, 0));
		return {
			// Beyond the edge it is the last row that is seen.
			at: clamp(Math.floor((down + top) / ROW), 0, Math.max(total - 1, 0)),
			column: clamp(
				lastBefore(begins.slice(0, -1), from),
				0,
				columns.length - 1,
			),
		};
	};
	const stretches = () => {
		const last = blocks.at(-1);
		if (held.current && last)
			takes([
				...blocks.slice(0, -1),
				{ ...last, to: placeAt(pointer.current) },
			]);
	};
	const goesOn = useEffectEvent(() => {
		const { x, y } = pointer.current;
		const along = (at: number, from: number, to: number) =>
			at < from ? FURTHER : at > to ? -FURTHER : 0;
		const right = blocks.at(-1)?.of
			? 0
			: along(x, numbers + stays, numbers + room.width);
		const down = along(y, HEAD, HEAD + room.height);
		// What is taken goes with it at once: the button may be let go before the next time.
		if (right || down) flushSync(() => pan(right, down));
	});
	useEffect(() => {
		if (!isDragged) return;
		const timer = setInterval(() => goesOn(), HELD);
		return () => clearInterval(timer);
	}, [isDragged]);
	const follows = useEffectEvent(() => stretches());
	// biome-ignore lint/correctness/useExhaustiveDependencies: whenever the rows have moved under the pointer
	useLayoutEffect(() => follows(), [top, left]);
	const pointOf = (event: { clientX: number; clientY: number }) => {
		const box = grid.current?.getBoundingClientRect();
		return {
			x: event.clientX - (box?.left ?? 0),
			y: event.clientY - (box?.top ?? 0),
		};
	};
	const isOnRows = ({ x, y }: { x: number; y: number }) =>
		y >= HEAD &&
		y - HEAD + top < total * ROW &&
		x < numbers + long - (x - numbers < stays ? 0 : left);
	const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
		if (event.button !== 0 || held.current) return;
		const at = pointOf(event);
		if (at.y < HEAD) return;
		if (!isOnRows(at)) return takes([]);
		event.currentTarget.setPointerCapture(event.pointerId);
		pointer.current = at;
		held.current = { pointer: event.pointerId };
		setDragged(true);
		const to = placeAt(at);
		const of = at.x < numbers ? "rows" : undefined;
		const next = {
			from: to,
			to: of ? { at: to.at, column: place.column } : to,
			of,
		} as const;
		const last = blocks.at(-1);
		if (event.shiftKey)
			takes([
				...blocks.slice(0, -1),
				{ ...next, from: last?.from ?? (place.at < 0 ? to : place) },
			]);
		else if (isMod(event)) adds(next);
		else takes([next]);
	};
	const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
		if (event.pointerId !== held.current?.pointer) return;
		pointer.current = pointOf(event);
		stretches();
	};
	const lets = () => {
		held.current = undefined;
		setDragged(false);
	};
	const takesAll = () => {
		if (total === 0) return;
		const last = { at: total - 1, column: columns.length - 1 };
		const to = { at: Math.max(place.at, 0), column: place.column };
		// The keys go on from where they were.
		takes([{ from: last, to: { at: 0, column: 0 }, of: "rows" }]);
		setPlace(to);
	};
	const onName = (event: MouseEvent, column: number) => {
		const from = { at: 0, column };
		const next = { from, to: from, of: "columns" } as const;
		const last = blocks.at(-1);
		if (event.shiftKey && last?.of === "columns" && total > 0)
			return takes([...blocks.slice(0, -1), { ...last, to: from }]);
		if ((isMod(event) || event.shiftKey) && total > 0) return adds(next);
		setPlace({ at: -1, column });
		void asks(turned(asked ?? query, column));
	};

	/** A cell of which not all is shown, to be read as a whole. */
	const [opened, setOpened] = useState<Place & { whole?: string }>();
	const isOpenable = ({ at, column }: Place) => {
		const text = pages.rowAt(at)?.cells[column] ?? "";
		const words = document.getElementById(
			cellId({ at, column }),
		)?.firstElementChild;
		return (
			pages.rowAt(at)?.cut?.includes(column) ||
			(words && words.textContent !== text) ||
			(words && words.scrollWidth > words.clientWidth)
		);
	};
	const opens = ({ at, column }: Place) => {
		setOpened({ at, column });
		if (!pages.rowAt(at)?.cut?.includes(column)) return;
		// What is longer than the service gives for a cell.
		pages.all(at, at, [column]).then(
			([row]) =>
				setOpened((now) =>
					now?.at === at && now.column === column
						? { at, column, whole: row.cells[column] }
						: now,
				),
			() => {},
		);
	};
	/** The cell above or below, while one is read. */
	const reads = (by: number) => {
		if (!opened) return;
		const to = { at: opened.at + by, column: opened.column };
		if (to.at < 0 || to.at >= total) return;
		takes([{ from: to, to }]);
		shows(to);
		opens(to);
	};

	// ---- Copying ----
	const [copied, setCopied] = useState(0);
	useEffect(() => {
		if (!copied) return;
		const timer = setTimeout(() => setCopied(0), COPIED);
		return () => clearTimeout(timer);
	}, [copied]);
	const [isCopying, setCopying] = useState(false);
	const isLongCopy = useDelayedFlag(isCopying, SOON);
	const copies = useRef(0);
	const copy = () => {
		const one = place.at < 0 ? [] : [{ from: place, to: place }];
		const all = taken ?? takenOf(total > 0 ? one : [], total, columns.length);
		if (!all) return;
		const size = sizeText(all);
		if (all.rows * all.columns.length > COPIED_AT_MOST)
			return onSay(`Not copied: ${size} are more than the clipboard takes.`);
		copies.current++;
		const mine = copies.current;
		const gets = async () => {
			const rows: string[][] = [];
			for (const { top, foot, columns } of all.parts)
				for (const { cells } of await pages.all(top, foot, columns))
					rows.push(
						all.columns.map((column) =>
							columns.includes(column) ? cells[column] : "",
						),
					);
			// Something else has been copied since, and that is what is wanted.
			if (copies.current !== mine) throw new Error("");
			return copyOf(
				all.of === "cells"
					? undefined
					: all.columns.map((column) => columns[column].name),
				rows,
			);
		};
		setCopying(true);
		const made = gets();
		const blob = (type: string, what: (one: Awaited<typeof made>) => string) =>
			made.then((one) => new Blob([what(one)], { type }));
		const items = {
			"text/plain": blob("text/plain", ({ text }) => text),
			...(all.cells <= FORMED && {
				"text/html": blob("text/html", ({ html = "" }) => html),
			}),
		};
		// WebKit lets a page write only in the press itself, so the clipboard is given what is still to come.
		navigator.clipboard
			.write([new ClipboardItem(items)])
			.then(
				() => {
					if (copies.current !== mine) return;
					setCopied((times) => times + 1);
					onTell(`${size} copied`);
				},
				async () => {
					const why = await made.then(
						() => "the system did not take it.",
						(error: Error) => error.message,
					);
					if (why) onSay(`Not copied: ${why}`);
				},
			)
			.finally(() => {
				if (copies.current === mine) setCopying(false);
			});
	};

	// ---- Finding ----
	const [words, setWords] = useState(start.find ?? "");
	const field = useRef<HTMLInputElement>(null);
	const looks = () => {
		const find = words.trim() || undefined;
		const now = asked ?? query;
		if (find === (now.find ?? (named.length ? namedFor : undefined)))
			return false;
		setNamedFor(find);
		void asks({ ...now, find });
		return true;
	};
	/** The word for which the columns were found. */
	const [namedFor, setNamedFor] = useState<string>();
	const looksNow = useEffectEvent(() => void looks());
	// biome-ignore lint/correctness/useExhaustiveDependencies: a while after the last letter
	useEffect(() => {
		const timer = setTimeout(() => looksNow(), TYPES);
		return () => clearTimeout(timer);
	}, [words]);
	const goesToHit = (
		{ find }: Query,
		page: TablePage,
		names: readonly number[],
	) => {
		goes.current = false;
		const row = page.rows[0];
		const hit = names[0] ?? (row && find ? hitIn(row, page, find) : -1);
		if (!row || hit < 0) return;
		const to = { at: 0, column: hit };
		takes([{ from: to, to }]);
		setTop(0);
		brings(hit);
	};
	/** What was found is where the keys go on. */
	const onEnter = () => {
		grid.current?.focus({ preventScroll: true });
		goes.current = true;
		if (looks() || asked) return;
		goesToHit(query, pages.first, named);
	};
	const marked = named.length > 0 ? namedFor : query.find;

	// ---- The keys ----
	const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
		const { key, shiftKey, altKey } = event;
		if (event.nativeEvent.isComposing) return;
		const does = (what: () => void) => {
			event.preventDefault();
			what();
		};
		const isHere = event.target === grid.current;
		const { at, column } = place;
		if (altKey) {
			if (!isHere || at >= 0 || !/^Arrow(Left|Right)$/.test(key)) return;
			return does(() => {
				const by = key === "ArrowLeft" ? -WIDER : WIDER;
				const width = Math.max(widths[column] + by, NARROWEST);
				setWidth(column, width);
				tellsLater(`${width} pixels wide`);
			});
		}
		const isFar = isMod(event);
		if (isFar && !shiftKey) {
			if (key.toLowerCase() === "f")
				return does(() => {
					setOpened(undefined);
					field.current?.focus();
					field.current?.select();
				});
			if (!isHere) return;
			if (key.toLowerCase() === "c") return does(copy);
			if (key.toLowerCase() === "a") return does(takesAll);
		}
		if (!isHere) return;
		const page = Math.max(1, Math.floor(room.height / ROW) - 1);
		const last = { at: total - 1, column: columns.length - 1 };
		// On a Mac both keys are used for this one.
		const isEnd = isFar || event.ctrlKey;
		const ways: { [key: string]: Place | undefined } = {
			ArrowUp: { at: isFar ? 0 : at - 1, column },
			ArrowDown: { at: isFar ? last.at : at + 1, column },
			ArrowLeft: { at, column: isFar ? 0 : column - 1 },
			ArrowRight: { at, column: isFar ? last.column : column + 1 },
			PageUp: { at: Math.max(at - page, 0), column },
			PageDown: { at: at + page, column },
			Home: { at: isEnd ? 0 : at, column: 0 },
			End: { at: isEnd ? last.at : at, column: last.column },
		};
		const way = ways[key];
		if (way)
			return does(() => {
				// Over the first row are the names, which put the rows in order.
				const to = {
					at: clamp(way.at, shiftKey ? 0 : -1, last.at),
					column: clamp(way.column, 0, last.column),
				};
				shows(to);
				// The first column may be in sight all the time: whoever goes there wants to see what is beside it.
				if (to.column === 0 && /Home|ArrowLeft/.test(key)) setLeft(0);
				if (to.at < 0) {
					setBlocks([]);
					return setPlace(to);
				}
				const was = blocks.at(-1);
				const from = was?.from ?? place;
				takes(
					shiftKey
						? [
								...blocks.slice(0, -1),
								{ from: from.at < 0 ? to : from, to, of: was?.of },
							]
						: [{ from: to, to }],
				);
			});
		if (isFar) return;
		if (key === " " && shiftKey && at >= 0)
			return does(() => takes([{ from: place, to: place, of: "rows" }]));
		if (key === "Enter" || key === " ")
			return does(() => {
				if (at < 0) void asks(turned(asked ?? query, column));
				else if (!isPlaceShown) shows(place);
				else if (isOpenable(place)) opens(place);
			});
		if (key === "Escape" && (blocks.length > 0 || words)) {
			event.stopPropagation();
			does(() => (blocks.length > 0 ? takes([]) : setWords("")));
		}
	};

	const sight = [numbers, numbers + room.width] as const;
	/** Where a column lies in the pane, as far as it is in sight. */
	const sides = (column: number) => {
		const isStill = stays > 0 && column === 0;
		const from = numbers + begins[column] - (isStill ? 0 : left);
		const to = from + widths[column];
		const [least, most] = [sight[0] + (isStill ? 0 : stays), sight[1]];
		const [seen, until] = [Math.max(from, least), Math.min(to, most)];
		return {
			left: seen,
			width: Math.max(until - seen, 0),
			isCut: from < least || to > most,
		};
	};
	const edges = inSight.map((column) => sides(column).left);
	const isPlaceShown =
		inSight.includes(place.column) &&
		(place.at < 0 || (place.at >= rows.from && place.at <= rows.to));
	// In a pane that gets smaller the cell with the keys stays in sight.
	const wasShown = useRef(false);
	const keeps = useEffectEvent(() => {
		setOpened(undefined);
		if (wasShown.current) shows(place);
	});
	// biome-ignore lint/correctness/useExhaustiveDependencies: whenever the pane has another size
	useEffect(() => keeps(), [pane]);
	useEffect(() => {
		wasShown.current = isPlaceShown;
	});
	const isAlone = taken?.of === "cells" && taken.cells === 1;
	const size = taken && sizeText(taken);
	const count = words.trim() && !isLate && !failed && (asked ? "" : true);
	const failure =
		failed ?? (pages.failure ? { why: pages.failure } : undefined);
	const openedCell = opened && pages.rowAt(opened.at)?.cells[opened.column];
	return (
		<section
			aria-label="Table"
			onKeyDown={onKeyDown}
			className="flex h-full min-h-0 min-w-0 flex-col overflow-clip rounded-2xl bg-ink"
		>
			<div className="flex min-h-11 flex-wrap items-center gap-x-1 py-1 pr-2 pl-3">
				{title && <div className="min-w-0 grow basis-48">{title}</div>}
				<div className="ml-auto flex min-w-44 max-w-64 flex-1 items-center gap-1">
					<div
						hidden={first.rows_in_file === 0}
						className="relative flex min-w-0 flex-1 items-center"
					>
						<Search
							aria-hidden
							className="absolute left-2 size-3.5 text-quiet"
						/>
						<input
							ref={field}
							type="text"
							aria-label={`Find in ${rowsText(first.rows_in_file)}`}
							placeholder={`Find in ${rowsText(first.rows_in_file)}`}
							spellCheck={false}
							value={words}
							onChange={({ target }) => setWords(target.value)}
							onKeyDown={(event) => {
								if (event.key === "Escape" && words) {
									event.stopPropagation();
									setWords("");
								} else if (event.key === "Enter" || event.key === "ArrowDown") {
									event.preventDefault();
									onEnter();
								}
							}}
							className={cn(
								"h-7 w-full min-w-0 rounded-md bg-fill pr-2 pl-7 text-sm placeholder:text-quiet forced-colors:outline-1",
								words && "pr-16",
							)}
						/>
						{words && (
							<span className="absolute right-0.5 flex items-center text-quiet text-xs tabular-nums">
								{count &&
									(named.length > 0
										? columnsText(named.length)
										: query.find
											? total.toLocaleString("en-US")
											: "")}
								<Button
									variant="ghost"
									size="icon-sm"
									aria-label="Show all rows"
									className="size-6"
									onClick={() => {
										setWords("");
										field.current?.focus();
									}}
								>
									<X aria-hidden className="size-3.5" />
								</Button>
							</span>
						)}
					</div>
					<Tool
						label={
							copied ? "Copied" : isLongCopy ? "Copying…" : `Copy ${size ?? ""}`
						}
						className={cn(!taken && "invisible")}
						onMouseDown={(event) => event.preventDefault()}
						onClick={copy}
					>
						{copied ? (
							<Check aria-hidden />
						) : isLongCopy ? (
							<LoaderCircle
								aria-hidden
								className="animate-spin motion-reduce:animate-none"
							/>
						) : (
							<Copy aria-hidden />
						)}
					</Tool>
				</div>
			</div>
			<Popover
				open={opened !== undefined}
				onOpenChange={(isOpen) => !isOpen && setOpened(undefined)}
			>
				<div ref={frame} className="relative min-h-0 flex-1">
					<div
						ref={grid}
						data-slot="table"
						data-takes-keys
						role="grid"
						aria-label={name}
						aria-readonly
						aria-rowcount={total + 1}
						aria-colcount={columns.length}
						aria-multiselectable
						aria-activedescendant={isPlaceShown ? cellId(place) : undefined}
						tabIndex={0}
						onPointerDown={onPointerDown}
						onPointerMove={onPointerMove}
						onPointerUp={lets}
						onPointerCancel={lets}
						onDoubleClick={(event) => {
							const at = pointOf(event);
							if (!isOnRows(at) || at.x < numbers) return;
							const to = placeAt(at);
							if (isOpenable(to)) opens(to);
						}}
						className="group/table absolute inset-0 touch-none select-none overflow-clip text-sm outline-none"
					>
						<div
							role="row"
							aria-rowindex={1}
							className="absolute top-0 left-0 z-30 overflow-clip border-line-2 border-b bg-ink"
							style={{ height: HEAD, width: numbers + room.width }}
						>
							{inSight.map((column) => {
								const now = asked ?? query;
								const at = sides(column);
								return (
									<Name
										key={column}
										id={cellId({ at: -1, column })}
										index={column + 1}
										sides={at}
										name={columns[column].name}
										label={nameOf(columns, column)}
										find={marked}
										isNumber={columns[column].kind === "number"}
										isStill={stays > 0 && column === 0}
										isHere={place.at === -1 && place.column === column}
										isTaken={blocks.some(
											({ of }, i) =>
												of === "columns" &&
												column >= spans[i].left &&
												column <= spans[i].right,
										)}
										order={
											now.sort === column
												? now.down
													? "down"
													: "up"
												: undefined
										}
										onPress={(event) => onName(event, column)}
									>
										{at.left + at.width < sight[1] + 1 && (
											<Edge
												width={widths[column]}
												until={() =>
													(grid.current?.getBoundingClientRect().left ?? 0) +
													sight[1]
												}
												onWidth={(width) => {
													setWidth(column, width);
													if (!(stays && column === 0))
														setLeft((left) =>
															Math.max(
																left,
																begins[column] + width - room.width,
															),
														);
												}}
												onFits={() => fitsTo(column)}
											/>
										)}
									</Name>
								);
							})}
							{/* biome-ignore lint/a11y/noStaticElementInteractions: for the pointer alone, as in a spreadsheet: a key does the same */}
							<span
								role="presentation"
								data-slot="table-corner"
								className="absolute left-0 z-20 h-full bg-ink"
								style={{ width: numbers }}
								onClick={takesAll}
							/>
						</div>
						<div
							role="presentation"
							className={cn(
								"absolute left-0 overflow-clip",
								// These are the rows from before, until the others are here.
								isLate && "opacity-50",
							)}
							style={{
								top: HEAD,
								width: numbers + room.width,
								height: room.height,
							}}
						>
							{lines.map((at) => {
								const row = pages.rowAt(at);
								const isOnRow = taken?.parts.some(
									({ top, foot }) => at >= top && at <= foot,
								);
								return (
									<div
										key={at}
										role="row"
										aria-rowindex={at + 2}
										aria-selected={
											spans.some(
												({ top, foot, left, right }) =>
													at >= top &&
													at <= foot &&
													left === 0 &&
													right === columns.length - 1,
											) || undefined
										}
										className="absolute inset-x-0 border-line border-b"
										style={{ top: at * ROW - top, height: ROW }}
									>
										<span
											role="rowheader"
											className={cn(
												"absolute left-0 z-20 flex h-full items-center justify-end bg-ink pr-2.5 text-quiet text-xs tabular-nums",
												isOnRow && "bg-select-wash text-chalk",
											)}
											style={{ width: numbers }}
										>
											{row?.row ??
												(query.find || query.sort !== undefined ? "" : at + 1)}
										</span>
										{inSight.map((column) => {
											const isHere = place.at === at && place.column === column;
											return (
												<Cell
													key={column}
													id={cellId({ at, column })}
													index={column + 1}
													sides={sides(column)}
													pane={[sight[0] + (column > 0 ? stays : 0), sight[1]]}
													edges={edges}
													kind={columns[column].kind}
													isCode={fit.codes.has(column)}
													isStill={stays > 0 && column === 0}
													isTaken={spans.some((span) => isIn(span, at, column))}
													isHere={isHere}
													isAlone={isHere && isAlone}
													find={query.find}
													text={row?.cells[column]}
													widthOf={fit.widthOf}
												/>
											);
										})}
									</div>
								);
							})}
							{!isAlone &&
								spans.map((span) => (
									<Round
										key={Object.values(span).join(" ")}
										span={span}
										top={top}
										rows={[rows.from, rows.to]}
										stays={stays > 0}
										sides={sides}
										inSight={inSight}
									/>
								))}
							{total === 0 && (
								<p className="grid h-full place-content-center p-6 text-center text-quiet">
									{query.find ? `No row has “${query.find}”` : "No rows"}
								</p>
							)}
						</div>
						{stays > 0 && left > 0 && (
							<i
								aria-hidden
								className="pointer-events-none absolute inset-y-0 z-30 w-3 border-line-2 border-l bg-linear-to-r from-black/15 to-transparent"
								style={{ left: numbers + stays }}
							/>
						)}
					</div>
					{failure && (
						<div className="absolute inset-x-0 bottom-4 z-40 flex justify-center px-2">
							<p className="flex items-center gap-2 rounded-lg bg-ink-2 py-1 pr-1 pl-3 shadow-pop">
								{failure.why}
								<Button
									size="sm"
									variant="ghost"
									onClick={() => {
										grid.current?.focus({ preventScroll: true });
										if (failed) void asks(failed.query);
										else pages.again();
									}}
								>
									Read it again
								</Button>
							</p>
						</div>
					)}
					{opened && inSight.includes(opened.column) && (
						<PopoverAnchor asChild>
							<i
								aria-hidden
								className="pointer-events-none absolute"
								style={{
									left: sides(opened.column).left,
									width: sides(opened.column).width,
									top: HEAD + opened.at * ROW - top,
									height: ROW,
								}}
							/>
						</PopoverAnchor>
					)}
					<div
						className="pointer-events-none absolute right-0 bottom-0 z-30 [--bar:var(--line-2)]"
						style={{ left: numbers, top: HEAD }}
					>
						<Bars
							across={{
								bar: barOf(left + room.width / 2, 1, long, room.width),
								onGoes: (to) => pan(left - (to - room.width / 2), 0),
							}}
							along={{
								bar: barOf(
									(top + room.height / 2) / ROW,
									ROW,
									total,
									room.height,
								),
								onGoes: (to) => pan(0, top - (to * ROW - room.height / 2)),
							}}
						/>
					</div>
				</div>
				{opened && (
					<PopoverContent
						aria-label={nameOf(columns, opened.column)}
						tabIndex={0}
						onKeyDown={(event) => {
							const at = event.currentTarget;
							const does = (what: () => void) => {
								event.preventDefault();
								event.stopPropagation();
								what();
							};
							const key = event.key.toLowerCase();
							if (isMod(event) && !event.shiftKey && !event.altKey) {
								if (key === "a")
									does(() => getSelection()?.selectAllChildren(at));
								// Words that are marked in it are copied as anywhere.
								if (key === "c" && getSelection()?.isCollapsed !== false)
									does(copy);
							} else if (at.scrollHeight <= at.clientHeight) {
								if (key === "arrowdown") does(() => reads(1));
								if (key === "arrowup") does(() => reads(-1));
							}
						}}
						onCloseAutoFocus={(event) => {
							event.preventDefault();
							// Who has gone to the field for finding stays there.
							if (document.activeElement !== field.current)
								grid.current?.focus({ preventScroll: true });
						}}
						className={cn(
							"wrap-anywhere max-h-60 max-w-md select-text overflow-y-auto whitespace-pre-wrap p-2.5 text-sm",
							fit.codes.has(opened.column) && "font-mono",
						)}
					>
						{opened.whole ?? openedCell}
						{!opened.whole &&
							pages.rowAt(opened.at)?.cut?.includes(opened.column) &&
							"…"}
					</PopoverContent>
				)}
			</Popover>
		</section>
	);
}

/** The line round a block. It has no side where the block goes on beyond what is seen. */
function Round({
	span: { top: first, foot, left, right },
	top,
	rows: [from, to],
	stays,
	sides,
	inSight,
}: {
	span: Span;
	/** What of all rows is above the pane, in pixels. */
	top: number;
	rows: readonly [number, number];
	/** The first column stays where it is, over the others. */
	stays: boolean;
	sides: (column: number) => { left: number; width: number };
	inSight: readonly number[];
}) {
	if (first > to || foot < from) return null;
	const [upper, lower] = [Math.max(first, from - 1), Math.min(foot, to + 1)];
	const along = {
		top: upper * ROW - top,
		height: (lower - upper + 1) * ROW,
	};
	const shown = inSight.filter((column) => column >= left && column <= right);
	const isStill = stays && shown[0] === 0;
	const others = isStill ? shown.slice(1) : shown;
	const round = (columns: readonly number[], isOver: boolean) => {
		if (columns.length === 0) return null;
		const [a, z] = [columns[0], columns[columns.length - 1]];
		const [begin, end] = [sides(a), sides(z)];
		const [isOpenLeft, isOpenRight] = [a > left, z < right];
		const x = begin.left - (isOpenLeft ? BEYOND : 0);
		return (
			<i
				aria-hidden
				data-slot="table-round"
				className={cn(
					"pointer-events-none absolute border-chalk/70 border-y",
					isOver ? "z-15" : "z-4",
					!isOpenLeft && "border-l",
					!isOpenRight && "border-r",
				)}
				style={{
					...along,
					left: x,
					width: end.left + end.width - x,
				}}
			/>
		);
	};
	return (
		<>
			{round(others, false)}
			{isStill && round([0], true)}
		</>
	);
}
