// biome-ignore-all lint/a11y/useSemanticElements: only the cells in sight are there, and it scrolls: they are none of a table's
// biome-ignore-all lint/a11y/useFocusableInteractive: the grid has the keyboard, and says which cell it is on
// biome-ignore-all lint/a11y/useKeyWithClickEvents: as above
// A table in its pane (docs/design/design-system.md, section 6, "Viewers"), as a spreadsheet shows one: a press takes a cell, a drag a
// block of them, a press on a row's number the row, and a press on a name puts the rows in the order of that column. Only what is in
// sight is drawn, and the rows come from the service as they are needed.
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
import { Popover, PopoverAnchor } from "@/components/ui/popover";
import { useDelayedFlag } from "@/design-system/components/useDelayedFlag";
import { detectPlatform, isMod } from "@/design-system/shortcuts";
import { cn } from "@/lib/utils";
import { Bars } from "../Bars";
import { CopyTool, useCopying } from "../copying";
import { SOON } from "../reading";
import type { Size } from "../structure/view";
import { barOf } from "../thumb";
import { useWheel } from "../wheel";
import {
	type Block,
	blockOf,
	isRows,
	isWithin,
	type Place,
	rowsAt,
	sizeText,
	spanOf,
	takenOf,
	without,
} from "./blocks";
import { Cell, Edge, isNameShort, Name, type Sides } from "./Cell";
import { Finder } from "./Finder";
import { Opened } from "./Opened";
import { PAGE, Pages } from "./pages";
import {
	columnsText,
	copyOf,
	count,
	FORMED,
	isFound,
	lastBefore,
	meant,
	namedSo,
	nameOf,
	type Query,
	type ReadTable,
	rowsText,
	type TablePage,
	type TableRow,
	turned,
} from "./table";
import { Whole } from "./Whole";
import {
	BAR,
	clamp,
	type Fit,
	fits,
	fitted,
	keysOf,
	NARROWEST,
	numbersOf,
	textOf,
} from "./widths";

const ROW = 28;
const HEAD = 32;
/** A first column that takes no more of the pane than this stays in sight: it says what a row is about. */
const STAYS = 0.4;
/** So many rows above and below those in sight are asked for too, or a wheel that turns calmly would run into empty ones. */
const AHEAD = 60;
/** So much is copied at most, in cells. */
const COPIED_AT_MOST = 2_000_000;
/** So long nothing is looked for while somebody types, in ms. */
const TYPES = 250;
/** Once the keys have been still for so long, it is told what came of them, in ms. */
const REST = 400;
/** So often the view goes on while a block is drawn beyond its edge, in ms. */
const HELD = 30;
/** So much faster it goes each second. */
const FASTER = 2;
/** So far the pointer may stray from where a name was pressed, in pixels, until that is a drag. */
const STRAYS = 4;
/** So many whole rows stay taken when others are looked for or the order is another one. */
const KEPT_AT_MOST = 500;
/** So much of a cell is told when somebody goes to it from the field. */
const TOLD = 100;
/** With a key a column gets wider by this, in pixels. */
const WIDER = 16;

/** How far down and to the right somebody is. */
type Where = { top: number; left: number };
/** How somebody has the table before them: what is looked for and in which order, where they are in it, and how wide the columns are that they changed. */
export type Look = Where & {
	query: Query;
	widths: ReadonlyMap<string, number>;
};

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
	/** How it looked before the file became another one. */
	start?: Look;
	read: ReadTable;
	/** What has to be known of the file. */
	title?: ReactNode;
	/** The file is another one by now: it has to be read anew. */
	onOther: (now: Look) => void;
	/** For who listens: what came of a key or a button. */
	onTell: (what: string) => void;
	/** And for who looks too. */
	onSay: (why: string) => void;
}) {
	const id = useId();
	const cellId = ({ at, column }: Place) => `${id}-${at}-${column}`;
	const frame = useRef<HTMLDivElement>(null);
	const grid = useRef<HTMLDivElement>(null);
	const { columns } = first;
	const [pane, setPane] = useState<Size>({ width: 0, height: 0 });
	const [fit, setFit] = useState<Fit>({
		widths: [],
		codes: new Set(),
		widthOf: () => 0,
	});
	const { widths } = fit;
	const keys = useMemo(() => keysOf(columns), [columns]);
	/** How wide somebody has made a column. */
	const own = useRef(new Map(start?.widths));
	useLayoutEffect(() => {
		const at = grid.current;
		if (!at) return;
		const measure = () =>
			setPane({ width: at.clientWidth, height: at.clientHeight });
		measure();
		const watches = new ResizeObserver(measure);
		watches.observe(at);
		const fits = () => setFit(fitted(at, first, own.current));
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

	// ---- The rows ----
	const becomesOther = useRef((_: Query) => {});
	useEffect(() => {
		becomesOther.current = (query) =>
			onOther({ query, top, left, widths: own.current });
	});
	const open = (query: Query, page: TablePage) =>
		new Pages(read, query, page, () => becomesOther.current(query));
	const [pages, setPages] = useState(() => open({}, first));
	useSyncExternalStore(pages.subscribe, pages.version);
	const { query } = pages;
	const { total } = pages.first;
	const extent = useMemo(
		() => ({ total, columns: columns.length }),
		[total, columns.length],
	);
	/** What is asked for now, until it is there. */
	const [asked, setAsked] = useState<Query>();
	const isLast = useRef<Query>(undefined);
	const isLate = useDelayedFlag(asked !== undefined, SOON);
	const [failed, setFailed] = useState<{ why: string; query: Query }>();
	/** These rows are not those that somebody has asked for: nothing of them is taken by mistake. */
	const isOff =
		asked !== undefined ||
		(failed !== undefined && failed.query.find !== query.find);
	/** The columns that have the word in their names, where no row has it. */
	const [named, setNamed] = useState<{
		find: string;
		columns: readonly number[];
	}>();
	/** Whoever pressed Enter in the field wants to be at what was found. */
	const goes = useRef(false);
	/** Where somebody was before they looked for something, and in which order. */
	const before = useRef<
		Where & {
			query: Query;
			place: Place;
			/** What was taken, unless something else has been taken since. */
			blocks?: readonly Block[];
		}
	>(undefined);
	/** Rows that are taken and are not among those that were found, by their numbers in the file. */
	const away = useRef<readonly number[]>([]);
	/** They have gone to one of the rows that were found. */
	const isAt = useRef(false);
	/** What came, to be shown in the view as it is by then and not as it was when it was asked for. */
	const [landing, setLanding] = useState<{
		query: Query;
		page: TablePage;
		names: readonly number[];
		/** Where one goes back to, where that is known. */
		back?: Where & { place: Place; blocks?: readonly Block[] };
		/** The rows that stay taken, and those of them that are not here. */
		rows: readonly Block[];
		away: readonly number[];
	}>();
	/** The rows that are taken, by their numbers in the file. */
	const rowsTaken = async () => {
		const own = blocks.filter((block) => isRows(block, extent));
		const all = takenOf(own, extent);
		if (!all) return away.current;
		if (all.rows + away.current.length > KEPT_AT_MOST) return [];
		const numbers = [...away.current];
		for (const { top, foot } of all.parts)
			for (const { row } of await pages.all(top, foot, [])) numbers.push(row);
		return [...new Set(numbers)];
	};
	const asks = async (next: Query, back?: Where & { place: Place }) => {
		isLast.current = next;
		setAsked(next);
		setFailed(undefined);
		if (!query.find && !named && next.find)
			before.current = { query, top, left, place, blocks };
		// Whoever has gone to a row that was found, and looks at all of them again, stays with it.
		const row =
			query.find && !next.find && isAt.current
				? pages.rowAt(place.at)?.row
				: undefined;
		const isAll = taken?.of === "rows" && taken.rows === total;
		const gets = async (query: Query, row?: number) => {
			const from = row === undefined ? { from: 0 } : { row };
			const wanted = places.length > 0 ? { places } : {};
			const page = await read({ ...from, ...wanted, limit: PAGE, ...query });
			if (page.ref.uri !== first.ref.uri) becomesOther.current(next);
			return isLast.current === next && page.ref.uri === first.ref.uri
				? page
				: undefined;
		};
		let places: readonly number[] = [];
		try {
			places = await rowsTaken();
			if (isLast.current !== next) return;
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
			const was = before.current;
			const isBack =
				!now.find &&
				row === undefined &&
				was?.query.sort === now.sort &&
				was?.query.down === now.down;
			if (!next.find) before.current = undefined;
			setNamed(
				next.find && names.length > 0
					? { find: next.find, columns: names }
					: undefined,
			);
			setPages(open(now, page));
			const at = places.map((_, i) => page?.places?.[i] ?? null);
			const isSame = isAll && now.find === query.find;
			setLanding({
				query: now,
				page,
				names,
				back: back ?? (isBack ? was : undefined),
				rows: isSame
					? blocks
					: rowsAt(
							at.filter((at) => at !== null),
							place.column,
						),
				away: isSame ? [] : places.filter((_, i) => at[i] === null),
			});
			tells(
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
			tells((error as Error).message);
		}
		if (isLast.current === next) setAsked(undefined);
	};
	const lands = useEffectEvent(() => {
		if (!landing) return;
		const { query, page, names, back } = landing;
		const { at } = page;
		isAt.current = at !== null;
		forgets();
		// Whole columns are the same columns, whichever rows are shown.
		const kept = [
			...blocks.filter(({ of }) => of === "columns"),
			...(page.total > 0 ? landing.rows : []),
		];
		away.current = landing.away;
		if (at !== null) {
			const to = { at, column: place.column };
			setPlace(to);
			setBlocks(kept.length > 0 ? kept : [{ from: to, to }]);
			setTop(at * ROW - room.height / 2);
		} else {
			const isOnNames =
				page.total === 0 || (place.at < 0 && names.length === 0);
			setPlace({
				at: isOnNames ? -1 : (back?.place.at ?? 0),
				column: names[0] ?? (back ?? { place }).place.column,
			});
			if (back?.blocks) away.current = [];
			setBlocks(back?.blocks ?? kept);
			setTop(back?.top ?? 0);
			if (back) setLeft(back.left);
		}
		if (names.length > 0) brings(names[0]);
		else if (query.find && page.rows[0]) {
			const hits = hitsIn(page.rows[0], query.find);
			if (!hits.some((column) => inSight.includes(column)))
				brings(hits[0] ?? -1);
		}
		if (goes.current) goesToFirst(query, page.rows[0], names);
	});
	// biome-ignore lint/correctness/useExhaustiveDependencies: once for each answer
	useLayoutEffect(() => lands(), [landing]);
	const goesOnAs = useEffectEvent(() => {
		if (!start) return;
		const { sort, find } = start.query;
		const isThere = sort !== undefined && sort < columns.length;
		const back = { ...start, place: { at: 0, column: 0 } };
		if (isThere || find) void asks(isThere ? start.query : { find }, back);
	});
	useEffect(() => goesOnAs(), []);

	// ---- What is in sight ----
	const numbers = numbersOf(first);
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
	const whole = {
		width: Math.max(pane.width - numbers - BAR, 0),
		height: pane.height - HEAD,
	};
	const room = {
		width: whole.width,
		height: Math.max(whole.height - (long > whole.width ? BAR : 0), 0),
	};
	const most = {
		left: Math.max(0, long - room.width),
		top: Math.max(0, total * ROW - room.height),
	};
	const [ownTop, setTop] = useState(start?.top ?? 0);
	const [ownLeft, setLeft] = useState(start?.left ?? 0);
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
		if (rows.to >= rows.from)
			pages.wants(
				Math.max(rows.from - AHEAD, 0),
				Math.min(rows.to + AHEAD, total - 1),
			);
	}, [pages, rows.from, rows.to, total]);
	const { failure } = pages;
	const saysFailure = useEffectEvent((why: string) => tells(why));
	useEffect(() => {
		if (failure) saysFailure(failure);
	}, [failure]);
	const pan = (right: number, down: number) => {
		const next = {
			top: clamp(top - down, 0, most.top),
			left: clamp(left - right, 0, most.left),
		};
		setTop(next.top);
		setLeft(next.left);
		moves();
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

	const setWidth = (column: number, width: number) => {
		own.current.set(keys[column], width);
		setFit((fit) => ({
			...fit,
			widths: fit.widths.map((one, i) => (i === column ? width : one)),
		}));
	};
	/** As wide as its cells need, and not wider than the pane. */
	const fitsTo = (column: number) => {
		const at = grid.current;
		if (!at) return;
		const width = fits(
			at,
			columns[column],
			pages.here().map(({ cells }) => cells[column]),
			fit.codes.has(column),
		);
		const most = Math.max(room.width - stays, NARROWEST);
		setWidth(column, clamp(width, NARROWEST, most));
	};

	// ---- What is taken ----
	const [place, setPlace] = useState<Place>({
		at: total > 0 ? 0 : -1,
		column: 0,
	});
	/** The last one is the one that goes on with Shift. */
	const [blocks, setBlocks] = useState<readonly Block[]>([]);
	const spans = blocks.map((block) => spanOf(block, extent));
	const taken = useMemo(() => takenOf(blocks, extent), [blocks, extent]);
	/** One cell alone is where somebody was last, and does not count where they take rows or columns. */
	const isLone = taken?.of === "cells" && taken.cells === 1 && !taken.isNamed;
	/** What is being drawn, and how it was before. */
	const held = useRef<{
		pointer: number;
		blocks: readonly Block[];
		place: Place;
		away: readonly number[];
		before: readonly Block[] | undefined;
		/** This is let go of, from here on. */
		hole?: Block;
	}>(undefined);
	/** A name that was pressed: if the pointer leaves it, that is a drag. */
	const pressed = useRef<{
		pointer: number;
		x: number;
		y: number;
		column: number;
		isMore: boolean;
	}>(undefined);
	const wasDrawn = useRef(false);
	const [isDragged, setDragged] = useState(false);
	const pointer = useRef({ x: 0, y: 0 });
	/** With keys: the next block is taken beside the others, and not instead of them. */
	const adds = useRef(false);
	/** Something was let go of: with Shift a new block begins there, and the others stay as they are. */
	const isAnew = useRef(false);
	const moves = () => {
		// That an order could not be made is old news by then.
		if (failed && !isOff) setFailed(undefined);
	};
	/** All that is taken from now on. */
	const takes = (next: readonly Block[], to = next.at(-1)?.to) => {
		setBlocks(next);
		forgets();
		moves();
		setOpened(undefined);
		isAnew.current = false;
		if (before.current) before.current.blocks = undefined;
		if (to) {
			setPlace(to);
			isAt.current = to.at >= 0;
		}
		const size = takenOf(next, extent);
		// Of one cell it is said what stands in it.
		if (size && (size.cells > 1 || size.of !== "cells"))
			tellsLater(
				`${sizeText(size)} selected${size.of === "cells" && size.isNamed ? ", with the names" : ""}`,
			);
		else clearTimeout(rests.current);
	};
	/** This alone, or nothing. */
	const takesOnly = (next?: Block, to?: Place) => {
		away.current = [];
		takes(next ? [next] : [], to ?? next?.to);
	};
	/** The last block up to there; or, where something was let go of, one from the cell with the keys. */
	const reaches = (to: Place) => {
		const last = adds.current || isAnew.current ? undefined : blocks.at(-1);
		const from = last?.from ?? (place.at < 0 && to.at >= 0 ? to : place);
		takes([
			...(last ? blocks.slice(0, -1) : blocks),
			last?.of === "rows"
				? { ...last, to: { at: Math.max(to.at, 0), column: to.column } }
				: blockOf(from, to),
		]);
		adds.current = false;
	};
	const letsGo = (from: readonly Block[], hole: Block) => {
		const span = spanOf(hole, extent);
		// A whole column goes with its name.
		const top = hole.of === "columns" ? -1 : span.top;
		takes(without(from, { ...span, top }, extent), hole.to);
		isAnew.current = true;
	};
	/** Another block beside those there are; or, where all of it is taken already, those without it. Whether it was added. */
	const toggles = (next: Block) => {
		const span = spanOf(next, extent);
		const isTaken = spans.some((one) => isWithin(span, one));
		if (isTaken) letsGo(blocks, next);
		else takes(next.of && isLone ? [next] : [...blocks, next]);
		return !isTaken;
	};
	const isTakenAt = ({ at, column }: Place) =>
		at < 0
			? taken?.isNamed && taken.columns.includes(column)
			: spans.some((span) =>
					isWithin({ top: at, foot: at, left: column, right: column }, span),
				);
	/** Where the line round all that is taken goes along a cell or a name. */
	const endsOf = ({ at, column }: Place, sides: Sides) => {
		if (isLone || !isTakenAt({ at, column })) return undefined;
		return {
			top: at < 0 || !isTakenAt({ at: at - 1, column }),
			right: !sides.isCutRight && !isTakenAt({ at, column: column + 1 }),
			// Under the names are the first rows that are seen.
			bottom: !isTakenAt({ at: at < 0 ? rows.from : at + 1, column }),
			left: !sides.isCutLeft && !isTakenAt({ at, column: column - 1 }),
		};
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
	/** The place for a drag: one that began on a name can go along the names. */
	const reached = (at: { x: number; y: number }, isNamed: boolean) =>
		isNamed && at.y < HEAD
			? { at: -1, column: placeAt(at).column }
			: placeAt(at);
	const isFromName = () =>
		(held.current?.hole ?? blocks.at(-1))?.from.at === -1;
	const stretches = () => {
		if (!held.current) return;
		const { hole } = held.current;
		const to = reached(pointer.current, isFromName());
		if (hole) return letsGo(held.current.blocks, { ...hole, to });
		const last = blocks.at(-1);
		if (!last) return;
		takes([
			...blocks.slice(0, -1),
			last.of === "rows" ? { ...last, to } : blockOf(last.from, to),
		]);
	};
	/** So often it has gone on beyond an edge. */
	const times = useRef(0);
	const goesOn = useEffectEvent(() => {
		const { x, y } = pointer.current;
		// The further out, the faster; and the longer it is held there, since a screen has an edge too.
		const faster = 1 + Math.floor((times.current * HELD * FASTER) / 1000);
		const along = (at: number, from: number, to: number) => {
			const beyond = at < from ? from - at : at > to ? to - at : 0;
			const steps = Math.ceil(Math.abs(beyond) / 40) * faster;
			return Math.sign(beyond) * ROW * steps;
		};
		const { of } = held.current?.hole ?? blocks.at(-1) ?? {};
		const right =
			of === "rows" ? 0 : along(x, numbers + stays, numbers + room.width);
		const down =
			isFromName() && y < HEAD ? 0 : along(y, HEAD, HEAD + room.height);
		times.current = right || down ? times.current + 1 : 0;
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
	/** On a Mac that is the other button. */
	const isOtherButton = (event: { ctrlKey: boolean }) =>
		event.ctrlKey && detectPlatform() === "mac";
	const holds = (pointerId: number, hole?: Block) => {
		grid.current?.setPointerCapture(pointerId);
		held.current = {
			pointer: pointerId,
			blocks,
			place,
			away: away.current,
			before: before.current?.blocks,
			hole,
		};
		times.current = 0;
		setDragged(true);
	};
	const letsGoOf = (hole: Block) => {
		if (held.current) held.current.hole = hole;
	};
	const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
		if (event.button !== 0 || held.current || isOtherButton(event)) return;
		const at = pointOf(event);
		wasDrawn.current = false;
		if (isOff || total === 0) return;
		if (at.y < HEAD) {
			const isEdge = (event.target as Element).closest(
				"[data-slot=table-edge]",
			);
			if (!isEdge && !event.shiftKey && at.x >= numbers)
				pressed.current = {
					pointer: event.pointerId,
					...at,
					column: placeAt(at).column,
					isMore: isMod(event),
				};
			return;
		}
		if (!isOnRows(at)) return takesOnly();
		const to = placeAt(at);
		const of = at.x < numbers ? "rows" : undefined;
		const next = {
			from: to,
			to: of ? { at: to.at, column: place.column } : to,
			of,
		} as const;
		pointer.current = at;
		holds(event.pointerId);
		if (event.shiftKey) {
			if (of && blocks.at(-1)?.of !== "rows")
				takes([
					...blocks.slice(0, -1),
					{ ...next, from: blocks.at(-1)?.from ?? place },
				]);
			else reaches(next.to);
		} else if (!isMod(event)) takesOnly(next);
		// What is taken already is let go of, as far as it is drawn.
		else if (!toggles(next)) letsGoOf(next);
		adds.current = false;
	};
	const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
		const name = pressed.current;
		if (event.buttons === 0) {
			pressed.current = undefined;
			// The button was let go where nobody was told of it.
			if (event.pointerId === held.current?.pointer) lets();
			return;
		}
		pointer.current = pointOf(event);
		if (name && event.pointerId === name.pointer) {
			const { x, y } = pointer.current;
			if (Math.hypot(x - name.x, y - name.y) < STRAYS) return;
			const from = { at: -1, column: name.column };
			const to = reached(pointer.current, true);
			if (to.at < 0 && to.column === name.column) return;
			pressed.current = undefined;
			wasDrawn.current = true;
			holds(event.pointerId);
			if (name.isMore) takes([...blocks, blockOf(from, to)]);
			else takesOnly(blockOf(from, to));
			return;
		}
		if (event.pointerId === held.current?.pointer) stretches();
	};
	const lets = () => {
		held.current = undefined;
		pressed.current = undefined;
		setDragged(false);
	};
	const takesAll = () => {
		if (total === 0 || isOff) return;
		const last = { at: total - 1, column: columns.length - 1 };
		// The keys go on from where they were.
		takesOnly(
			{ from: last, to: { at: 0, column: 0 }, of: "rows" },
			{ at: Math.max(place.at, 0), column: place.column },
		);
	};
	const takesColumn = (column: number, isFurther: boolean) => {
		if (total === 0) return;
		// The keys are on its name, and go on to the next one from there.
		const to = { at: -1, column };
		const last = blocks.at(-1);
		if (isFurther && last && !isAnew.current)
			takes([
				...blocks.slice(0, -1),
				blockOf({ at: -1, column: last.from.column }, to),
			]);
		else toggles(blockOf(to, to));
	};
	const sorts = (column: number) => {
		setPlace({ at: -1, column });
		void asks(turned(asked ?? query, column));
	};
	const onName = (event: MouseEvent, column: number) => {
		if (isOtherButton(event) || wasDrawn.current) return;
		if (isMod(event) || event.shiftKey) takesColumn(column, event.shiftKey);
		else sorts(column);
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
	/** It is the cell with the keys, and no other: what is read is what is copied. */
	const isOpened =
		opened?.at === place.at &&
		opened.column === place.column &&
		inSight.includes(place.column);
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
		takesOnly({ from: to, to });
		shows(to);
		opens(to);
	};

	// ---- Copying ----
	const { copies, forgets, isCopied, isCopying } = useCopying();
	const copy = () => {
		if (isOff) return onSay("Not copied: other rows are on their way.");
		const all = taken;
		if (!all) return onSay("Not copied: nothing is selected.");
		if (all.rows * all.columns.length > COPIED_AT_MOST)
			return onSay(
				`Not copied: that is more than the clipboard takes (${COPIED_AT_MOST.toLocaleString("en-US")} cells).`,
			);
		let signs = 0;
		const makes = async () => {
			const rows: string[][] = [];
			for (const { top, foot, columns } of all.parts)
				for (const { cells } of await pages.all(top, foot, columns))
					rows.push(
						all.columns.map((column) =>
							columns.includes(column) ? cells[column] : "",
						),
					);
			const {
				text,
				html = "",
				quoted,
			} = copyOf(
				all.isNamed
					? all.columns.map((column) => columns[column].name)
					: undefined,
				rows,
			);
			signs = quoted;
			return {
				"text/plain": new Blob([text], { type: "text/plain" }),
				"text/html": new Blob([html], { type: "text/html" }),
			};
		};
		const isFormed = all.rows * all.columns.length <= FORMED;
		copies(["text/plain", ...(isFormed ? ["text/html"] : [])], makes).then(
			(isCopied) => {
				if (!isCopied) return;
				tells(`${sizeText(all)} copied`);
				// It is not as in the file any more.
				if (signs > 0)
					onSay(
						`Copied with a ' before ${count(signs, "cell")}, or a spreadsheet would work ${signs === 1 ? "it" : "them"} out.`,
					);
			},
			(error: Error) => onSay(error.message),
		);
	};

	// ---- Finding ----
	const [words, setWords] = useState(start?.query.find ?? "");
	const field = useRef<HTMLInputElement>(null);
	const hitsIn = ({ cells }: TableRow, find: string) =>
		cells.flatMap((text, column) =>
			isFound(text, columns[column].kind, find) ? [column] : [],
		);
	/** Whether something is asked for now that was not before. */
	const looks = () => {
		const find = meant(words) || undefined;
		const now = asked ?? query;
		if (find === (asked ? now.find : (named?.find ?? now.find))) {
			setFailed(undefined);
			return false;
		}
		if (!find && named && !asked) {
			// All rows are here already.
			setNamed(undefined);
			before.current = undefined;
			tells(rowsText(total));
			return false;
		}
		void asks({ ...now, find });
		return true;
	};
	const looksNow = useEffectEvent(() => void looks());
	// biome-ignore lint/correctness/useExhaustiveDependencies: a while after the last letter
	useEffect(() => {
		const timer = setTimeout(() => looksNow(), TYPES);
		return () => clearTimeout(timer);
	}, [words]);
	const goesTo = (to: Place, row = pages.rowAt(to.at)) => {
		const isRead = isOpened;
		takesOnly({ from: to, to });
		shows(to);
		if (isRead) opens(to);
		// Whoever listens is still in the field.
		if (document.activeElement === field.current)
			tells(
				[
					nameOf(columns, to.column),
					textOf(
						row?.cells[to.column].slice(0, TOLD) ?? "",
						columns[to.column].kind,
					),
					`${(to.at + 1).toLocaleString("en-US")} of ${rowsText(total)}`,
				].join(", "),
			);
	};
	const goesToFirst = (
		{ find }: Query,
		row: TableRow | undefined,
		names: readonly number[],
	) => {
		goes.current = false;
		const hit = names[0] ?? (row && find ? hitsIn(row, find)[0] : undefined);
		if (row && hit !== undefined) goesTo({ at: 0, column: hit });
	};
	/** The next one of what was found, or the one before; after the last one comes the first. */
	const goesFurther = async (way: 1 | -1) => {
		const { at, column } = place;
		if (named) {
			const all = named.columns;
			const i = all.indexOf(column);
			const next = i < 0 ? (way > 0 ? 0 : -1) : (i + way) % all.length;
			return goesTo({ at: Math.max(at, 0), column: all.at(next) ?? 0 });
		}
		const { find } = query;
		if (!find || total === 0 || isOff) return;
		const here = pages.rowAt(at);
		const beside =
			here &&
			hitsIn(here, find).filter((one) =>
				way > 0 ? one > column : one < column,
			);
		const next = beside?.at(way > 0 ? 0 : -1);
		if (next !== undefined) return goesTo({ at, column: next });
		const to = (at + way + total) % total;
		try {
			const [row] = await pages.all(to, to, []);
			const column = hitsIn(row, find).at(way > 0 ? 0 : -1) ?? 0;
			goesTo({ at: to, column }, row);
		} catch (error) {
			onSay((error as Error).message);
		}
	};
	/** Whether the keys are on something that was found. */
	const isOnOne = () => {
		const row = pages.rowAt(place.at);
		return (
			isAt.current &&
			(named
				? named.columns.includes(place.column)
				: row && query.find && hitsIn(row, query.find).includes(place.column))
		);
	};
	/** From the field to what was found; and where somebody is there already, to the next one. */
	const onEnter = (way?: 1 | -1) => {
		goes.current = true;
		if (looks() || asked) return;
		goes.current = false;
		if (!isOnOne()) goesToFirst(query, pages.rowAt(0), named?.columns ?? []);
		else if (way) void goesFurther(way);
	};
	const onDown = () => {
		if (words.trim()) onEnter();
		grid.current?.focus({ preventScroll: true });
	};
	const marked = named?.find ?? query.find;
	/** A row was found by something that is not here of it: then it is read as a whole. */
	const isUnseen = lines.filter((at) => {
		const row = pages.rowAt(at);
		return row?.cut && query.find && hitsIn(row, query.find).length === 0;
	});
	const unseen = isUnseen.join(" ");
	useEffect(() => {
		for (const at of unseen.split(" ")) if (at) void pages.whole(Number(at));
	}, [pages, unseen]);

	// ---- The keys ----
	const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
		const { key, shiftKey, altKey } = event;
		if (event.nativeEvent.isComposing) return;
		const isField = event.target === field.current;
		const isMarked = getSelection()?.isCollapsed === false;
		if (event.target === event.currentTarget) {
			// Somebody has marked words over the table: they are copied as anywhere, and any other key goes on in it.
			if (isMarked && isMod(event)) return;
			grid.current?.focus({ preventScroll: true });
		}
		const does = (what: () => void) => {
			event.preventDefault();
			what();
		};
		const isHere =
			event.target === grid.current || event.target === event.currentTarget;
		const { at, column } = place;
		if (held.current && key === "Escape") {
			// It is as it was before the press.
			const was = held.current;
			event.stopPropagation();
			return does(() => {
				lets();
				takes(was.blocks, was.place);
				away.current = was.away;
				if (before.current) before.current.blocks = was.before;
			});
		}
		if (altKey) {
			if (!isHere || !/^Arrow(Left|Right)$/.test(key)) return;
			// In a page the same key goes back to the one before.
			return does(() => {
				if (at >= 0) return;
				const by = key === "ArrowLeft" ? -WIDER : WIDER;
				const width = Math.max(widths[column] + by, NARROWEST);
				setWidth(column, width);
				tellsLater(`${width} pixels wide`);
			});
		}
		const isFar = isMod(event);
		if (key === "F3" || (isFar && key.toLowerCase() === "g"))
			return does(() => void goesFurther(shiftKey ? -1 : 1));
		if (isFar && !shiftKey) {
			if (key.toLowerCase() === "f")
				return does(() => {
					setOpened(undefined);
					field.current?.focus();
					field.current?.select();
				});
			// In the field it copies what was found, unless something is marked there.
			const isFree =
				isField &&
				event.target instanceof HTMLInputElement &&
				event.target.selectionStart === event.target.selectionEnd;
			if (key.toLowerCase() === "c" && (isHere || (isFree && taken)))
				return does(copy);
			if (!isHere) return;
			if (key.toLowerCase() === "a") return does(takesAll);
		}
		if (!isHere) return;
		const page = Math.max(1, Math.floor(room.height / ROW) - 1);
		const last = { at: total - 1, column: columns.length - 1 };
		// On a Mac both keys are used for this one.
		const isEnd = isFar || event.ctrlKey;
		const ways: { [key: string]: Place | undefined } = {
			ArrowUp: { at: isFar && at > 0 ? 0 : at - 1, column },
			ArrowDown: { at: isFar ? last.at : at + 1, column },
			ArrowLeft: { at, column: isFar ? 0 : column - 1 },
			ArrowRight: { at, column: isFar ? last.column : column + 1 },
			PageUp: { at: Math.max(at - page, 0), column },
			PageDown: { at: at + page, column },
			Home: { at: isEnd ? 0 : at, column: 0 },
			End: { at: isEnd ? last.at : at, column: last.column },
		};
		const way = ways[key];
		const isHigh = at < 0 || key === "ArrowUp";
		if (way)
			return does(() => {
				// Over the first row are the names. What moves over them without a name is not wanted there.
				const to = {
					at: clamp(way.at, isHigh ? -1 : 0, last.at),
					column: clamp(way.column, 0, last.column),
				};
				shows(to);
				// The first column may be in sight all the time: whoever goes there wants to see what is beside it.
				if (to.column === 0 && /Home|ArrowLeft/.test(key)) setLeft(0);
				if (isOff) return setPlace(to);
				if (shiftKey && total > 0) return reaches(to);
				// From one name to the next the columns stay taken.
				if (to.at < 0 && at >= 0 && !adds.current) takesOnly();
				if (to.at < 0 || adds.current) return setPlace(to);
				takesOnly({ from: to, to });
			});
		if (key === "F8" && shiftKey)
			return does(() => {
				adds.current = true;
				tells("The next block is added");
			});
		if (isOff) return;
		if (key === " " && shiftKey && at >= 0)
			return does(() => takesOnly({ from: place, to: place, of: "rows" }));
		// A Mac may have that key for itself, so there is a second one.
		if ((key === " " && event.ctrlKey) || (key === "Enter" && isFar && at < 0))
			return does(() => takesColumn(column, shiftKey));
		if (key === "Enter" && isFar)
			return does(() => void toggles({ from: place, to: place }));
		if (isFar) return;
		if ((key === "Enter" || key === " ") && !shiftKey)
			return does(() => {
				if (at < 0) sorts(column);
				else if (!isPlaceShown) shows(place);
				else if (isOpenable(place)) opens(place);
			});
		if (key === "Escape" && (blocks.length > 0 || words)) {
			event.stopPropagation();
			adds.current = false;
			// One cell alone is only where somebody is.
			does(() => (words && (isLone || !taken) ? setWords("") : takesOnly()));
		}
	};

	const sight = [numbers, numbers + room.width] as const;
	/** Where a column lies in the pane, as far as it is in sight. */
	const sides = (column: number) => {
		const isStill = stays > 0 && column === 0;
		const from = numbers + begins[column] - (isStill ? 0 : left);
		const least = Math.max(from, sight[0] + (isStill ? 0 : stays));
		const until = Math.min(from + widths[column], sight[1]);
		return {
			left: least,
			width: Math.max(until - least, 0),
			isCutLeft: least > from,
			isCutRight: until < from + widths[column],
		};
	};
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
	/** Only what is copied stands over the table; and a name, where its place has no room for it. */
	const isPlaceTaken = place.at >= 0 && isTakenAt(place);
	const [isNameCut, setNameCut] = useState(false);
	// As it is drawn now.
	useLayoutEffect(() => {
		const name = document.getElementById(cellId(place));
		setNameCut(place.at < 0 && name !== null && isNameShort(name));
	});
	const why = failed?.why ?? failure;
	const openedRow = opened && pages.rowAt(opened.at);
	/** The rest of it is on its way. */
	const isPart =
		opened !== undefined &&
		opened.whole === undefined &&
		(!openedRow || openedRow.cut?.includes(opened.column));
	const openedText =
		opened?.whole ?? (opened && openedRow?.cells[opened.column]);
	return (
		<section
			aria-label="Table"
			// Words over the table can be marked: then the keys still go to it.
			tabIndex={-1}
			onKeyDown={onKeyDown}
			className="@container flex h-full min-h-0 min-w-0 flex-col overflow-clip rounded-2xl bg-ink outline-none"
		>
			{/* biome-ignore lint/a11y/noStaticElementInteractions: a press beside what is in it leaves the keys in the table */}
			<div
				className="flex min-h-11 flex-wrap items-center gap-x-3 py-1 pr-2 pl-3"
				onMouseDown={(event) => {
					const at = event.target as Element;
					if (
						at.closest("input, button, [tabindex='0'], [data-slot=table-whole]")
					)
						return;
					event.preventDefault();
					grid.current?.focus({ preventScroll: true });
				}}
			>
				{title && <div className="min-w-0 grow basis-48">{title}</div>}
				<div className="flex min-w-0 grow basis-96 items-center gap-2">
					<Whole
						kind={place.at < 0 ? "text" : columns[place.column].kind}
						isCode={place.at >= 0 && fit.codes.has(place.column)}
						isAway={!isPlaceShown}
						isOne={isLone}
					>
						{isPlaceTaken
							? pages.rowAt(place.at)?.cells[place.column]
							: isNameCut
								? columns[place.column].name
								: undefined}
					</Whole>
					<CopyTool
						label={taken ? `Copy ${sizeText(taken)}` : "Copy"}
						size={taken && !isLone ? sizeText(taken) : undefined}
						isCopied={isCopied}
						isCopying={isCopying}
						className={cn(!taken && !isCopying && !isCopied && "invisible")}
						onMouseDown={(event) => event.preventDefault()}
						onClick={copy}
					/>
					{first.rows_in_file > 0 && (
						<Finder
							field={field}
							where={rowsText(first.rows_in_file)}
							words={words}
							onWords={setWords}
							count={
								words.trim() && !asked && !failed
									? named
										? columnsText(named.columns.length)
										: query.find && total.toLocaleString("en-US")
									: undefined
							}
							onEnter={onEnter}
							onDown={onDown}
						/>
					)}
				</div>
			</div>
			<Popover
				open={isOpened}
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
						aria-colcount={columns.length + 1}
						aria-busy={isLate || undefined}
						aria-multiselectable
						aria-activedescendant={isPlaceShown ? cellId(place) : undefined}
						tabIndex={0}
						onFocus={() => {
							// Who comes with the keys is on a cell, as in a spreadsheet.
							const isByKeys =
								!document.documentElement.matches("[data-pointer]");
							if (isByKeys && !isOff && blocks.length === 0 && place.at >= 0)
								setBlocks([{ from: place, to: place }]);
						}}
						onPointerDown={onPointerDown}
						onPointerMove={onPointerMove}
						onPointerUp={lets}
						onPointerCancel={lets}
						onDoubleClick={(event) => {
							const at = pointOf(event);
							if (isOff || !isOnRows(at) || at.x < numbers) return;
							const to = placeAt(at);
							if (isOpenable(to)) opens(to);
						}}
						className="group/table absolute inset-0 touch-none select-none overflow-clip text-sm outline-none"
					>
						<div
							role="row"
							aria-rowindex={1}
							className="absolute top-0 left-0 z-30 overflow-clip border-line-2 border-b bg-ink"
							style={{ height: HEAD, width: sight[1] }}
						>
							<span
								role="columnheader"
								aria-label="Row"
								aria-colindex={1}
								data-slot="table-corner"
								className="absolute left-0 z-20 h-full bg-ink"
								style={{ width: numbers }}
								onClick={takesAll}
							/>
							{inSight.map((column) => {
								const now = asked ?? query;
								const at = sides(column);
								return (
									<Name
										key={column}
										id={cellId({ at: -1, column })}
										index={column + 2}
										sides={at}
										name={columns[column].name}
										label={nameOf(columns, column)}
										find={marked}
										isNumber={columns[column].kind === "number"}
										isStill={stays > 0 && column === 0}
										isHere={place.at === -1 && place.column === column}
										isTaken={isTakenAt({ at: -1, column }) ?? false}
										ends={endsOf({ at: -1, column }, at)}
										order={
											now.sort === column
												? now.down
													? "down"
													: "up"
												: undefined
										}
										isAsked={asked !== undefined}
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
						</div>
						<div
							role="presentation"
							data-slot="table-rows"
							className={cn(
								"absolute left-0 overflow-clip",
								// These are the rows from before, until the others are here.
								(isLate || (isOff && !asked)) && "opacity-50",
							)}
							style={{ top: HEAD, width: sight[1], height: room.height }}
						>
							{lines.map((at) => {
								const row = pages.rowAt(at);
								const part = taken?.parts.find(
									({ top, foot }) => at >= top && at <= foot,
								);
								const isWhole = part?.columns.length === columns.length;
								return (
									<div
										key={at}
										role="row"
										aria-rowindex={at + 2}
										aria-selected={isWhole || undefined}
										className="absolute inset-x-0 border-line border-b"
										style={{ top: at * ROW - top, height: ROW }}
									>
										<span
											role="rowheader"
											aria-colindex={1}
											className={cn(
												"absolute left-0 z-20 flex h-full items-center justify-end bg-ink pr-2.5 text-quiet text-xs tabular-nums",
												part && "text-chalk",
												isWhole &&
													"bg-select-wash forced-colors:bg-[Highlight] forced-colors:text-[HighlightText] forced-colors:forced-color-adjust-none",
											)}
											style={{ width: numbers }}
										>
											{row?.row ??
												(query.find || query.sort !== undefined ? "" : at + 1)}
										</span>
										{inSight.map((column) => (
											<Cell
												key={column}
												id={cellId({ at, column })}
												index={column + 2}
												sides={sides(column)}
												kind={columns[column].kind}
												isCode={fit.codes.has(column)}
												isStill={stays > 0 && column === 0}
												isTaken={part?.columns.includes(column) ?? false}
												ends={endsOf({ at, column }, sides(column))}
												isHere={place.at === at && place.column === column}
												find={query.find}
												text={row?.cells[column]}
												widthOf={fit.widthOf}
											/>
										))}
									</div>
								);
							})}
							{total === 0 && (
								<div
									role="row"
									className="grid h-full place-content-center p-6"
								>
									<div role="gridcell" className="text-center text-quiet">
										{query.find ? `No row has “${query.find}”` : "No rows"}
									</div>
								</div>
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
					{why && (
						<div className="pointer-events-none absolute inset-x-0 bottom-4 z-40 flex justify-center px-2">
							<p className="pointer-events-auto flex items-center gap-2 rounded-lg bg-ink-2 py-1 pr-1 pl-3 shadow-pop">
								{why}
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
					{isOpened && (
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
						className="pointer-events-none absolute right-0 bottom-0 z-30 [--bar:var(--outline)]"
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
				{isOpened && (
					<Opened
						name={nameOf(columns, opened.column)}
						isCode={fit.codes.has(opened.column)}
						find={
							columns[opened.column].kind === "text" ? query.find : undefined
						}
						text={`${openedText ?? ""}${isPart ? "…" : ""}`}
						onCopy={copy}
						onGoes={reads}
						onClosed={() => {
							// Who has gone to the field for finding stays there.
							if (document.activeElement !== field.current)
								grid.current?.focus({ preventScroll: true });
						}}
					/>
				)}
			</Popover>
		</section>
	);
}
