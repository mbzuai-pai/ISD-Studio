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
import {
	Popover,
	PopoverAnchor,
	PopoverContent,
} from "@/components/ui/popover";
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
	isWithin,
	type Place,
	sizeText,
	spanOf,
	takenOf,
	without,
} from "./blocks";
import { Cell, Edge, Marked, Name } from "./Cell";
import { Finder } from "./Finder";
import { PAGE, Pages } from "./pages";
import { Round } from "./Round";
import {
	columnsText,
	copyOf,
	FORMED,
	isFound,
	lastBefore,
	namedSo,
	nameOf,
	type Query,
	type ReadTable,
	rowsText,
	type TablePage,
	type TableRow,
	turned,
} from "./table";
import {
	BAR,
	clamp,
	type Fit,
	fits,
	fitted,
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
	const before = useRef<Where & { query: Query; place: Place }>(undefined);
	/** They have gone to one of the rows that were found. */
	const isAt = useRef(false);
	/** What came, to be shown in the view as it is by then and not as it was when it was asked for. */
	const [landing, setLanding] = useState<{
		query: Query;
		page: TablePage;
		names: readonly number[];
		/** Where one goes back to, where that is known. */
		back?: Where & { place: Place };
	}>();
	const asks = async (next: Query, back?: Where & { place: Place }) => {
		isLast.current = next;
		setAsked(next);
		setFailed(undefined);
		if (!query.find && !named && next.find)
			before.current = { query, top, left, place };
		// Whoever has gone to a row that was found, and looks at all of them again, stays with it.
		const row =
			query.find && !next.find && isAt.current
				? pages.rowAt(place.at)?.row
				: undefined;
		const gets = async (query: Query, row?: number) => {
			const from = row === undefined ? { from: 0 } : { row };
			const page = await read({ ...from, limit: PAGE, ...query });
			if (page.ref.uri !== first.ref.uri) becomesOther.current(next);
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
			setLanding({
				query: now,
				page,
				names,
				back: back ?? (isBack ? was : undefined),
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
		// Whole columns are the same columns, whichever rows are shown.
		const kept = blocks.filter(({ of }) => of === "columns");
		if (at !== null) {
			const to = { at, column: place.column };
			const of = blocks.at(-1)?.of;
			setPlace(to);
			setBlocks(
				kept.length > 0
					? kept
					: [{ from: to, to, of: of === "rows" ? of : undefined }],
			);
			setTop(at * ROW - room.height / 2);
		} else {
			const isOnNames =
				page.total === 0 || (place.at < 0 && names.length === 0);
			setPlace({
				at: isOnNames ? -1 : (back?.place.at ?? 0),
				column: names[0] ?? (back ?? { place }).place.column,
			});
			setBlocks(kept);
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
		own.current.set(columns[column].name, width);
		setFit((fit) => ({
			...fit,
			widths: fit.widths.map((one, i) => (i === column ? width : one)),
		}));
	};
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
	const [place, setPlace] = useState<Place>({
		at: total > 0 ? 0 : -1,
		column: 0,
	});
	/** The last one is the one that goes on with Shift. */
	const [blocks, setBlocks] = useState<readonly Block[]>([]);
	const spans = blocks.map((block) => spanOf(block, extent));
	/** Two blocks can have become the same one: it has one line round it. */
	const lineOf = new Map(
		spans.map((span) => [Object.values(span).join(" "), span]),
	);
	const taken = useMemo(() => takenOf(blocks, extent), [blocks, extent]);
	/** One cell alone is where somebody was last, and does not count where they take rows or columns. */
	const isLone = taken?.of === "cells" && taken.cells === 1;
	const held = useRef<{
		pointer: number;
		blocks: readonly Block[];
		place: Place;
	}>(undefined);
	const [isDragged, setDragged] = useState(false);
	const pointer = useRef({ x: 0, y: 0 });
	/** With keys: the next block is taken beside the others, and not instead of them. */
	const adds = useRef(false);
	const takes = (next: readonly Block[], to = next.at(-1)?.to) => {
		setBlocks(next);
		forgets();
		if (to) {
			setPlace(to);
			isAt.current = true;
		}
		const size = takenOf(next, extent);
		// Of one cell it is said what stands in it.
		if (size && (size.cells > 1 || size.of !== "cells"))
			tellsLater(`${sizeText(size)} taken`);
		else clearTimeout(rests.current);
	};
	/** Another block beside those there are; or, where all of it is taken already, those without it. Whether it was added. */
	const toggles = (next: Block) => {
		const span = spanOf(next, extent);
		const isTaken = spans.some((one) => isWithin(span, one));
		if (isTaken) takes(without(blocks, span, extent), next.to);
		else takes(next.of && isLone ? [next] : [...blocks, next]);
		return !isTaken;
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
		// The further out, the faster.
		const along = (at: number, from: number, to: number) => {
			const beyond = at < from ? from - at : at > to ? to - at : 0;
			return Math.sign(beyond) * ROW * Math.ceil(Math.abs(beyond) / 40);
		};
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
	/** On a Mac that is the other button. */
	const isOtherButton = (event: { ctrlKey: boolean }) =>
		event.ctrlKey && detectPlatform() === "mac";
	const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
		if (event.button !== 0 || held.current || isOtherButton(event)) return;
		const at = pointOf(event);
		if (at.y < HEAD || isOff) return;
		adds.current = false;
		if (!isOnRows(at)) return takes([]);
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
				{
					...next,
					from: last?.from ?? (place.at < 0 ? to : place),
				},
			]);
		else if (isMod(event)) {
			// A press that lets something go draws nothing.
			if (!toggles(next)) return;
		} else takes([next]);
		event.currentTarget.setPointerCapture(event.pointerId);
		pointer.current = at;
		held.current = { pointer: event.pointerId, blocks, place };
		setDragged(true);
	};
	const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
		if (event.pointerId !== held.current?.pointer) return;
		// The button was let go where nobody was told of it.
		if (event.buttons === 0) return lets();
		pointer.current = pointOf(event);
		stretches();
	};
	const lets = () => {
		held.current = undefined;
		setDragged(false);
	};
	const takesAll = () => {
		if (total === 0 || isOff) return;
		const last = { at: total - 1, column: columns.length - 1 };
		// The keys go on from where they were.
		takes([{ from: last, to: { at: 0, column: 0 }, of: "rows" }], {
			at: Math.max(place.at, 0),
			column: place.column,
		});
	};
	const takesColumn = (column: number, isFurther: boolean) => {
		if (total === 0) return;
		const from = { at: 0, column };
		const last = blocks.at(-1);
		if (isFurther && last?.of === "columns")
			takes([...blocks.slice(0, -1), { ...last, to: from }]);
		else toggles({ from, to: from, of: "columns" });
		// The keys are on its name, and go on to the next one from there.
		setPlace({ at: -1, column });
	};
	const sorts = (column: number) => {
		setPlace({ at: -1, column });
		void asks(turned(asked ?? query, column));
	};
	const onName = (event: MouseEvent, column: number) => {
		if (isOtherButton(event)) return;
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
	const { copies, forgets, isCopied, isCopying } = useCopying();
	const copy = () => {
		if (isOff) return onSay("Not copied: other rows are on their way.");
		const one = place.at < 0 ? [] : [{ from: place, to: place }];
		const all = taken ?? takenOf(one, extent);
		if (!all) return;
		if (all.rows * all.columns.length > COPIED_AT_MOST)
			return onSay(
				`Not copied: that is more than the clipboard takes (${COPIED_AT_MOST.toLocaleString("en-US")} cells).`,
			);
		const makes = async () => {
			const rows: string[][] = [];
			for (const { top, foot, columns } of all.parts)
				for (const { cells } of await pages.all(top, foot, columns))
					rows.push(
						all.columns.map((column) =>
							columns.includes(column) ? cells[column] : "",
						),
					);
			const { text, html = "" } = copyOf(
				all.of === "cells"
					? undefined
					: all.columns.map((column) => columns[column].name),
				rows,
			);
			return {
				"text/plain": new Blob([text], { type: "text/plain" }),
				"text/html": new Blob([html], { type: "text/html" }),
			};
		};
		const isFormed = all.rows * all.columns.length <= FORMED;
		copies(["text/plain", ...(isFormed ? ["text/html"] : [])], makes).then(
			(isCopied) => isCopied && tells(`${sizeText(all)} copied`),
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
		const find = words.trim() || undefined;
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
	const goesTo = (to: Place) => {
		takes([{ from: to, to }]);
		shows(to);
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
			goesTo({ at: to, column: hitsIn(row, find).at(way > 0 ? 0 : -1) ?? 0 });
		} catch (error) {
			onSay((error as Error).message);
		}
	};
	/** What was found is where the keys go on; and where they are there already, the next one. */
	const onEnter = () => {
		grid.current?.focus({ preventScroll: true });
		goes.current = true;
		if (looks() || asked) return;
		goes.current = false;
		const row = pages.rowAt(place.at);
		const isOnOne =
			isAt.current &&
			(named
				? named.columns.includes(place.column)
				: row && query.find && hitsIn(row, query.find).includes(place.column));
		if (isOnOne) void goesFurther(1);
		else goesToFirst(query, pages.rowAt(0), named?.columns ?? []);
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
		const does = (what: () => void) => {
			event.preventDefault();
			what();
		};
		const isHere = event.target === grid.current;
		const { at, column } = place;
		if (held.current && key === "Escape") {
			// It is as it was before the press.
			const { blocks, place } = held.current;
			event.stopPropagation();
			return does(() => {
				lets();
				takes(blocks, place);
			});
		}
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
		if (key === "F3" || (isFar && key.toLowerCase() === "g"))
			return does(() => void goesFurther(shiftKey ? -1 : 1));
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
					at: clamp(way.at, shiftKey && total > 0 ? 0 : -1, last.at),
					column: clamp(way.column, 0, last.column),
				};
				const was = adds.current ? undefined : blocks.at(-1);
				// Along the names whole columns are taken further.
				if (shiftKey && at < 0 && was?.of === "columns") {
					brings(to.column);
					return takesColumn(to.column, true);
				}
				shows(to);
				// The first column may be in sight all the time: whoever goes there wants to see what is beside it.
				if (to.column === 0 && /Home|ArrowLeft/.test(key)) setLeft(0);
				if (to.at < 0 || isOff || (adds.current && !shiftKey)) {
					// From one name to the next the columns stay taken.
					if (to.at < 0 && at >= 0 && !adds.current) takes([]);
					return setPlace(to);
				}
				if (!shiftKey) return takes([{ from: to, to }]);
				// A block that is added begins where the keys are.
				const from = was?.from ?? place;
				const next = { from: from.at < 0 ? to : from, to, of: was?.of };
				takes([
					...(was ? blocks.slice(0, -1) : adds.current ? blocks : []),
					next,
				]);
				adds.current = false;
			});
		if (key === "F8" && shiftKey)
			return does(() => {
				adds.current = true;
				tells("The next block is added");
			});
		if (isOff) return;
		if (key === " " && shiftKey && at >= 0)
			return does(() => takes([{ from: place, to: place, of: "rows" }]));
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
			does(() => (blocks.length > 0 ? takes([]) : setWords("")));
		}
	};

	const sight = [numbers, numbers + room.width] as const;
	/** Where a column lies in the pane, as far as it is in sight. */
	const sides = (column: number) => {
		const isStill = stays > 0 && column === 0;
		const from = numbers + begins[column] - (isStill ? 0 : left);
		const least = Math.max(from, sight[0] + (isStill ? 0 : stays));
		const until = Math.min(from + widths[column], sight[1]);
		return { left: least, width: Math.max(until - least, 0) };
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
	const [hasKeys, setHasKeys] = useState(false);
	const why = failed?.why ?? failure;
	const openedText =
		opened?.whole ?? (opened && pages.rowAt(opened.at)?.cells[opened.column]);
	return (
		<section
			aria-label="Table"
			onKeyDown={onKeyDown}
			className="flex h-full min-h-0 min-w-0 flex-col overflow-clip rounded-2xl bg-ink"
		>
			<div className="flex min-h-11 flex-wrap items-center gap-x-3 py-1 pr-2 pl-3">
				{title && <div className="min-w-0 grow basis-48">{title}</div>}
				{(blocks.length > 0 || hasKeys) && (
					<Whole
						kind={place.at < 0 ? "text" : columns[place.column].kind}
						isCode={place.at >= 0 && fit.codes.has(place.column)}
					>
						{place.at < 0
							? columns[place.column].name
							: pages.rowAt(place.at)?.cells[place.column]}
					</Whole>
				)}
				<div className="ml-auto flex min-w-44 max-w-64 flex-1 items-center gap-1">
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
						/>
					)}
					<CopyTool
						label={taken ? `Copy ${sizeText(taken)}` : "Copy"}
						isCopied={isCopied}
						isCopying={isCopying}
						className={cn(!taken && !isCopying && !isCopied && "invisible")}
						onMouseDown={(event) => event.preventDefault()}
						onClick={copy}
					/>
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
						onFocus={() => setHasKeys(true)}
						onBlur={() => setHasKeys(false)}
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
										isTaken={
											taken !== undefined &&
											taken.of !== "cells" &&
											taken.columns.includes(column)
										}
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
												index={column + 1}
												sides={sides(column)}
												kind={columns[column].kind}
												isCode={fit.codes.has(column)}
												isStill={stays > 0 && column === 0}
												isTaken={part?.columns.includes(column) ?? false}
												isHere={place.at === at && place.column === column}
												find={query.find}
												text={row?.cells[column]}
												widthOf={fit.widthOf}
											/>
										))}
									</div>
								);
							})}
							{!isLone &&
								[...lineOf].map(([key, span]) => (
									<Round
										key={key}
										span={span}
										rows={[rows.from, rows.to]}
										along={(from, to) => ({
											top: from * ROW - top,
											height: (to - from + 1) * ROW,
										})}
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
					{opened && inSight.includes(opened.column) && (
						<PopoverAnchor asChild>
							<i
								aria-hidden
								className="pointer-events-none absolute"
								style={{
									...sides(opened.column),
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
				{opened && (
					<PopoverContent
						aria-label={nameOf(columns, opened.column)}
						tabIndex={0}
						collisionPadding={8}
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
						<Words
							key={`${opened.at} ${openedText?.length}`}
							find={columns[opened.column].kind === "text" ? query.find : ""}
						>
							{openedText ?? ""}
						</Words>
						{!opened.whole &&
							pages.rowAt(opened.at)?.cut?.includes(opened.column) &&
							"…"}
					</PopoverContent>
				)}
			</Popover>
		</section>
	);
}

/** The words of a cell, from where the first of what was looked for stands. */
function Words({
	find,
	children,
}: {
	find: string | undefined;
	children: string;
}) {
	const at = useRef<HTMLSpanElement>(null);
	useEffect(() => {
		at.current?.querySelector("mark")?.scrollIntoView({ block: "nearest" });
	}, []);
	return (
		<span ref={at}>
			<Marked shown={children} text={children} kind="text" find={find} />
		</span>
	);
}

/** All of the cell with the keys: in its place a number is rounded and a text cut short. A number that has no room here is not shown in part either. */
function Whole({
	kind,
	isCode,
	children,
}: {
	kind: "number" | "text";
	isCode: boolean;
	children: string | undefined;
}) {
	return (
		<div
			data-slot="table-whole"
			className={cn(
				"h-5 min-w-0 flex-1 select-text overflow-clip whitespace-pre text-sm",
				kind === "number" && "flex flex-wrap tabular-nums",
				isCode && "font-mono",
			)}
		>
			{kind === "number" ? (
				<>
					{/* Behind it what has no room goes to a second line, which is not seen. */}
					<i aria-hidden className="h-5 w-px" />
					<span className="h-5">{children}</span>
				</>
			) : (
				<p className="truncate">{children}</p>
			)}
		</div>
	);
}
