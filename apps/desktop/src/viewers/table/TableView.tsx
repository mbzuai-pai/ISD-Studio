// biome-ignore-all lint/a11y/useSemanticElements: only the cells in sight are there, and it scrolls: they are none of a table's
// biome-ignore-all lint/a11y/useFocusableInteractive: the grid has the keyboard, and says which cell it is on
// biome-ignore-all lint/a11y/useKeyWithClickEvents: as above
// A table in its pane (docs/design/design-system.md, section 6, "Viewers"), as a spreadsheet shows one: a press takes a cell, a drag a
// block of them, a press on a row's number the row, and a press on a name puts the rows in the order of that column. Only what is in
// sight is drawn, and the rows come from the service as they are needed.
import { ArrowDown, ArrowUp, Check, Copy, Search, X } from "lucide-react";
import {
	type KeyboardEvent,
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
import { Button } from "@/components/ui/button";
import {
	Popover,
	PopoverAnchor,
	PopoverContent,
} from "@/components/ui/popover";
import { detectPlatform } from "@/design-system/shortcuts";
import { cn } from "@/lib/utils";
import { Bars } from "../Bars";
import { SOON } from "../reading";
import { Tool } from "../structure/Tool";
import type { Size } from "../structure/view";
import { barOf } from "../thumb";
import { useWheel } from "../wheel";
import { PAGE, Pages } from "./pages";
import {
	type Block,
	type Column,
	copyOf,
	foundIn,
	lastBefore,
	type Place,
	type Query,
	type ReadTable,
	rowsText,
	type Span,
	shortened,
	sizeText,
	spanOf,
	type TablePage,
	turned,
} from "./table";

const ROW = 28;
const HEAD = 32;
/** Beside the words of a cell, and the widths that a column can have at first, in pixels. */
const BESIDE = 10;
const NARROWEST = 56;
const WIDEST = 280;
/** The sign of the order, with its room. */
const SIGN = 18;
/** A first column that takes no more of the pane than this stays in sight: it says what a row is about. */
const STAYS = 0.4;
/** What a bar takes of the pane, where there is one. */
const BAR = 14;
/** So much is copied at most, in cells. */
const COPIED_AT_MOST = 200_000;
const COPIED = 2000;
/** So long nothing is looked for while somebody types, in ms. */
const TYPES = 250;
/** So often the view goes on while a block is drawn beyond its edge, in ms, and so far each time, in pixels. */
const HELD = 30;
const FURTHER = ROW;

const clamp = (value: number, least: number, most: number) =>
	Math.max(Math.min(value, most), least);

const nameless = (column: number) => `Column ${column + 1}`;
/** What a cell shows of what stands in the file. */
const textOf = (text: string, kind: Column["kind"]) =>
	kind === "number" ? shortened(text) : text;

/** How wide each of these is in the grid, in pixels: with the digits of its columns, which a canvas does not know. */
function widthsIn(grid: Element, texts: readonly string[]) {
	const all = document.createElement("div");
	all.className =
		"invisible absolute top-0 left-0 size-0 overflow-clip whitespace-pre font-medium tabular-nums";
	for (const text of texts) {
		const one = document.createElement("span");
		one.className = "absolute";
		one.textContent = text;
		all.append(one);
	}
	grid.append(all);
	const widths = Array.from(
		all.children,
		(one) => one.getBoundingClientRect().width,
	);
	all.remove();
	return widths;
}
/** Of texts in one column, the widest as far as their letters tell: digits and capitals are wider than the others. */
function longestOf(texts: readonly string[]) {
	const wide = (text: string) =>
		text.length + (text.match(/[\dA-Z]/g)?.length ?? 0) / 2;
	return texts.reduce((most, one) => (wide(one) > wide(most) ? one : most), "");
}

/** As wide as the words in it need, as far as they are known. */
function fitted(grid: Element, { columns, rows }: TablePage) {
	const shown = columns.map(({ kind }, column) =>
		longestOf(rows.map(({ cells }) => textOf(cells[column] ?? "", kind))),
	);
	const names = widthsIn(
		grid,
		columns.map(({ name }, column) => name || nameless(column)),
	);
	return widthsIn(grid, shown).map((width, column) => {
		const { kind, longest } = columns[column];
		// Rows that are not here yet can have longer cells. Of a number no more is shown than of these.
		const more =
			kind === "text" ? longest / Math.max(shown[column].length, 1) : 1;
		return Math.ceil(
			clamp(
				Math.max(names[column] + SIGN, width * Math.max(more, 1)) + 2 * BESIDE,
				NARROWEST,
				WIDEST,
			),
		);
	});
}

export function TableView({
	name,
	first,
	read,
	title,
	onOther,
	onTell,
	onSay,
}: {
	name: string;
	/** The first rows, in the order of the file. */
	first: TablePage;
	read: ReadTable;
	/** What has to be known of the file. */
	title?: ReactNode;
	/** The file is another one by now: it has to be read anew. */
	onOther: () => void;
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
	/** For letters of their own size: the widths are made of them. */
	const [widths, setWidths] = useState<readonly number[]>([]);
	const { columns } = first;
	useLayoutEffect(() => {
		const at = grid.current;
		if (!at) return;
		const measure = () =>
			setPane({ width: at.clientWidth, height: at.clientHeight });
		measure();
		const watches = new ResizeObserver(measure);
		watches.observe(at);
		const fits = () => setWidths(fitted(at, first));
		fits();
		// Letters of the system stand here until Studio's own have come.
		document.fonts.addEventListener("loadingdone", fits);
		return () => {
			watches.disconnect();
			document.fonts.removeEventListener("loadingdone", fits);
		};
	}, [first]);

	// ---- The rows ----
	const other = useRef(onOther);
	useEffect(() => {
		other.current = onOther;
	});
	const open = (query: Query, page: TablePage) =>
		new Pages(read, query, page, () => other.current());
	const [pages, setPages] = useState(() => open({}, first));
	useSyncExternalStore(pages.subscribe, pages.version);
	const { query } = pages;
	const { total } = pages.first;
	/** What is asked for now, until it is there. */
	const [asked, setAsked] = useState<Query>();
	const isLast = useRef<Query>(undefined);
	const [isLate, setLate] = useState(false);
	useEffect(() => {
		if (!asked) return setLate(false);
		const timer = setTimeout(() => setLate(true), SOON);
		return () => clearTimeout(timer);
	}, [asked]);
	const asks = async (next: Query) => {
		isLast.current = next;
		setAsked(next);
		try {
			const page = await read({ from: 0, limit: PAGE, ...next });
			if (isLast.current !== next) return;
			if (page.ref.uri !== first.ref.uri) return onOther();
			setPages(open(next, page));
			setTop(0);
			setBlock(undefined);
			setPlace(({ at, column }) => ({ at: Math.min(at, 0), column }));
			const of = columns[next.sort ?? 0]?.name;
			onTell(
				next.find !== query.find
					? next.find
						? `${rowsText(page.total)} with ${next.find}`
						: rowsText(page.total)
					: next.sort === undefined
						? "In the order of the file"
						: `By ${of}, ${next.down ? "down" : "up"}`,
			);
		} catch (error) {
			if (isLast.current !== next) return;
			setWords(query.find ?? "");
			onSay((error as Error).message);
		}
		if (isLast.current === next) setAsked(undefined);
	};

	// ---- What is in sight ----
	const numbers = 2 * BESIDE + 8 * String(first.rows_in_file).length;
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
		to: lastBefore(begins.slice(0, -1), left + room.width),
	};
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
		return next.top !== top || next.left !== left;
	};
	useWheel(frame, { pans: pan, zooms: () => {} });
	/** Moved as little as needed until the cell is in sight. */
	const shows = ({ at, column }: Place) => {
		if (at >= 0) setTop(clamp(top, (at + 1) * ROW - room.height, at * ROW));
		const [from, to] = [begins[column], begins[column + 1]];
		if (!(stays && column === 0))
			setLeft(clamp(left, to - room.width, from - stays));
	};

	/** As wide as the longest cell that is here, and not wider than the pane. */
	const fits = (column: number) => {
		const at = grid.current;
		if (!at) return;
		const { kind, name } = columns[column];
		const texts = lines.map((at) =>
			textOf(pages.rowAt(at)?.cells[column] ?? "", kind),
		);
		const [words, of] = widthsIn(at, [
			longestOf(texts),
			name || nameless(column),
		]);
		const width = Math.ceil(Math.max(words, of + SIGN) + 2 * BESIDE);
		setWidths((all) =>
			all.map((one, i) =>
				i === column
					? clamp(width, NARROWEST, Math.max(room.width, NARROWEST))
					: one,
			),
		);
	};

	// ---- What is taken ----
	const [place, setPlace] = useState<Place>({ at: 0, column: 0 });
	const [block, setBlock] = useState<Block>();
	const taken = block && spanOf(block, columns.length);
	const held = useRef<{ pointer: number; isRows: boolean }>(undefined);
	const [isDragged, setDragged] = useState(false);
	const pointer = useRef({ x: 0, y: 0 });
	const takes = (next: Block | undefined) => {
		setBlock(next);
		if (next) setPlace(next.to);
	};
	const placeAt = ({ x, y }: { x: number; y: number }): Place => {
		const beside = x - numbers;
		const from = beside < stays ? beside : beside + left;
		return {
			at: clamp(Math.floor((y - HEAD + top) / ROW), 0, Math.max(total - 1, 0)),
			column: clamp(
				lastBefore(begins.slice(0, -1), from),
				0,
				columns.length - 1,
			),
		};
	};
	const stretches = () => {
		if (held.current && block)
			takes({ ...block, to: placeAt(pointer.current) });
	};
	const goesOn = useEffectEvent(() => {
		const { x, y } = pointer.current;
		const along = (at: number, from: number, to: number) =>
			at < from ? FURTHER : at > to ? -FURTHER : 0;
		const right = held.current?.isRows
			? 0
			: along(x, numbers + stays, pane.width);
		const down = along(y, HEAD, pane.height);
		if ((right || down) && pan(right, down)) stretches();
	});
	useEffect(() => {
		if (!isDragged) return;
		const timer = setInterval(() => goesOn(), HELD);
		return () => clearInterval(timer);
	}, [isDragged]);
	const pointOf = (event: PointerEvent<HTMLElement>) => {
		const box = grid.current?.getBoundingClientRect();
		return {
			x: event.clientX - (box?.left ?? 0),
			y: event.clientY - (box?.top ?? 0),
		};
	};
	const isIn = ({ x, y }: { x: number; y: number }) =>
		y >= HEAD &&
		y - HEAD + top < total * ROW &&
		x < numbers + long - (x - numbers < stays ? 0 : left);
	const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
		if (event.button !== 0 || held.current) return;
		const at = pointOf(event);
		if (at.y < HEAD) return;
		if (!isIn(at)) return takes(undefined);
		event.currentTarget.setPointerCapture(event.pointerId);
		pointer.current = at;
		const isRows = at.x < numbers;
		const to = placeAt(at);
		held.current = { pointer: event.pointerId, isRows };
		setDragged(true);
		takes({
			from: event.shiftKey ? (block?.from ?? place) : to,
			to: isRows ? { at: to.at, column: place.column } : to,
			isRows: isRows || undefined,
		});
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
	/** A cell of which not all is shown, to be read as a whole. */
	const [opened, setOpened] = useState<Place>();
	const opens = ({ at, column }: Place) => {
		const row = pages.rowAt(at);
		const words = document.getElementById(
			cellId({ at, column }),
		)?.firstElementChild;
		// It was out of sight.
		if (!row || !words) return shows({ at, column });
		const text = row.cells[column];
		if (
			row.cut?.includes(column) ||
			textOf(text, columns[column].kind) !== text ||
			words.scrollWidth > words.clientWidth
		)
			setOpened({ at, column });
	};

	// ---- Copying ----
	const [copied, setCopied] = useState(0);
	useEffect(() => {
		if (!copied) return;
		const timer = setTimeout(() => setCopied(0), COPIED);
		return () => clearTimeout(timer);
	}, [copied]);
	const copy = () => {
		if (!block || !taken) return;
		const { top, foot, left, right } = taken;
		const cells = (foot - top + 1) * (right - left + 1);
		if (cells > COPIED_AT_MOST)
			return onSay(
				`Not copied: ${cells.toLocaleString("en-US")} cells are too many at once. ${COPIED_AT_MOST.toLocaleString("en-US")} can be.`,
			);
		const made = pages.all(top, foot).then((rows) =>
			copyOf(
				block.isRows ? columns.map(({ name }) => name) : undefined,
				rows.map(({ cells }) => cells.slice(left, right + 1)),
			),
		);
		const as = (type: string, what: "text" | "html") =>
			made.then((all) => new Blob([all[what]], { type }));
		// WebKit lets a page write only in the press itself, so the clipboard is given what is still to come.
		navigator.clipboard
			.write([
				new ClipboardItem({
					"text/plain": as("text/plain", "text"),
					"text/html": as("text/html", "html"),
				}),
			])
			.then(
				() => {
					setCopied((times) => times + 1);
					onTell(`${sizeText(block, taken)} copied`);
				},
				async () =>
					onSay(
						`Not copied: ${await made.then(
							() => "the system did not take it.",
							(error: Error) => error.message,
						)}`,
					),
			);
	};

	// ---- Finding ----
	const [words, setWords] = useState("");
	const field = useRef<HTMLInputElement>(null);
	const looks = useEffectEvent(() => {
		const find = words.trim() || undefined;
		const now = asked ?? query;
		if (find !== now.find) void asks({ ...now, find });
	});
	// biome-ignore lint/correctness/useExhaustiveDependencies: a while after the last letter
	useEffect(() => {
		const timer = setTimeout(() => looks(), TYPES);
		return () => clearTimeout(timer);
	}, [words]);

	// ---- The keys ----
	const isMod = (event: { metaKey: boolean; ctrlKey: boolean }) =>
		detectPlatform() === "mac" ? event.metaKey : event.ctrlKey;
	const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
		const { key, shiftKey, altKey } = event;
		if (event.nativeEvent.isComposing || altKey) return;
		const does = (what: () => void) => {
			event.preventDefault();
			what();
		};
		const isHere = event.target === grid.current;
		if (isMod(event)) {
			if (key.toLowerCase() === "f" && !shiftKey)
				return does(() => {
					field.current?.focus();
					field.current?.select();
				});
			if (!isHere) return;
			if (key.toLowerCase() === "c" && !shiftKey) return does(copy);
			if (key.toLowerCase() === "a" && !shiftKey && total > 0)
				return does(() => {
					const last = { at: total - 1, column: columns.length - 1 };
					setBlock({ from: last, to: { at: 0, column: 0 }, isRows: true });
					onTell(`${rowsText(total)} taken`);
				});
		}
		if (!isHere) return;
		const { at, column } = place;
		const page = Math.max(1, Math.floor(room.height / ROW) - 1);
		const last = { at: total - 1, column: columns.length - 1 };
		const far = isMod(event);
		const ways: { [key: string]: Place | undefined } = {
			ArrowUp: { at: far ? 0 : at - 1, column },
			ArrowDown: { at: far ? last.at : at + 1, column },
			ArrowLeft: { at, column: far ? 0 : column - 1 },
			ArrowRight: { at, column: far ? last.column : column + 1 },
			PageUp: { at: Math.max(at - page, 0), column },
			PageDown: { at: at + page, column },
			Home: { at: far ? 0 : at, column: 0 },
			End: { at: far ? last.at : at, column: last.column },
		};
		const way = ways[key];
		if (way)
			return does(() => {
				// Over the first row are the names, which put the rows in order.
				const to = {
					at: clamp(way.at, shiftKey ? 0 : -1, last.at),
					column: clamp(way.column, 0, last.column),
				};
				const from = shiftKey ? (block?.from ?? { ...place }) : to;
				shows(to);
				if (to.at < 0) {
					setBlock(undefined);
					return setPlace(to);
				}
				takes({
					from: from.at < 0 ? to : from,
					to,
					isRows: (shiftKey && block?.isRows) || undefined,
				});
			});
		if (far) return;
		if (key === " " && shiftKey && at >= 0)
			return does(() => takes({ from: place, to: place, isRows: true }));
		if (key === "Enter" || key === " ")
			return does(() => {
				if (at < 0) void asks(turned(asked ?? query, column));
				else opens(place);
			});
		if (key === "Escape" && (block || query.find)) {
			event.stopPropagation();
			does(() => (block ? takes(undefined) : setWords("")));
		}
	};

	const nameOf = (column: number) => columns[column].name || nameless(column);
	const inSight = [
		...(stays ? [0] : []),
		...Array.from(
			{ length: Math.max(across.to - across.from + 1, 0) },
			(_, i) => across.from + i,
		).filter((column) => !(stays && column === 0)),
	];
	const sides = (column: number) => ({
		left: numbers + begins[column] - (stays && column === 0 ? 0 : left),
		width: widths[column],
	});
	const isOn = (span: Span | undefined, at: number, column: number) =>
		span !== undefined &&
		at >= span.top &&
		at <= span.foot &&
		column >= span.left &&
		column <= span.right;
	const isPlaceShown =
		inSight.includes(place.column) &&
		(place.at < 0 || (place.at >= rows.from && place.at <= rows.to));
	const openedRow = opened && pages.rowAt(opened.at);
	const size = block && taken && sizeText(block, taken);
	return (
		<section
			aria-label="Table"
			onKeyDown={onKeyDown}
			className="flex h-full min-h-0 min-w-0 flex-col overflow-clip rounded-2xl bg-ink"
		>
			<div className="flex min-h-11 items-center gap-1 py-1 pr-2 pl-3">
				<div className="mr-auto min-w-0">{title}</div>
				<div
					hidden={first.rows_in_file === 0}
					className="relative flex min-w-24 max-w-56 flex-1 items-center"
				>
					<Search aria-hidden className="absolute left-2 size-3.5 text-quiet" />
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
								grid.current?.focus({ preventScroll: true });
							}
						}}
						className="h-7 w-full min-w-0 rounded-md bg-fill pr-2 pl-7 text-sm placeholder:text-quiet"
					/>
					{query.find && (
						<span className="absolute right-1 flex items-center gap-0.5 rounded-md bg-fill pl-1 text-quiet text-xs tabular-nums">
							{total.toLocaleString("en-US")}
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
					label={copied ? "Copied" : size ? `Copy ${size}` : "Copy"}
					aria-disabled={!block || undefined}
					onMouseDown={(event) => event.preventDefault()}
					onClick={copy}
				>
					{copied ? <Check aria-hidden /> : <Copy aria-hidden />}
				</Tool>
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
							const at = pointOf(event as unknown as PointerEvent<HTMLElement>);
							if (isIn(at) && at.x >= numbers) opens(placeAt(at));
						}}
						className="group/table absolute inset-0 touch-none select-none overflow-clip text-sm outline-none"
					>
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
								const isOnRow = taken && at >= taken.top && at <= taken.foot;
								return (
									<div
										key={at}
										role="row"
										aria-rowindex={at + 2}
										aria-selected={isOnRow || undefined}
										className="absolute inset-x-0 border-line-2 border-b"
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
										{inSight.map((column) => (
											<Cell
												key={column}
												id={cellId({ at, column })}
												index={column + 1}
												sides={sides(column)}
												kind={columns[column].kind}
												isStill={stays > 0 && column === 0}
												isTaken={isOn(taken, at, column)}
												isHere={place.at === at && place.column === column}
												find={query.find}
												text={row?.cells[column]}
											/>
										))}
									</div>
								);
							})}
							{total === 0 && (
								<p className="grid h-full place-content-center p-6 text-center text-quiet">
									{query.find ? `No row has “${query.find}”` : "No rows"}
								</p>
							)}
						</div>
						<div
							role="row"
							aria-rowindex={1}
							className="absolute left-0 top-0 z-30 overflow-clip border-line border-b bg-ink"
							style={{ height: HEAD, width: numbers + room.width }}
						>
							{inSight.map((column) => {
								const { kind } = columns[column];
								const now = asked ?? query;
								const isBy = now.sort === column;
								return (
									<div
										key={column}
										id={cellId({ at: -1, column })}
										role="columnheader"
										aria-colindex={column + 1}
										aria-sort={
											isBy ? (now.down ? "descending" : "ascending") : undefined
										}
										onClick={() => {
											setPlace({ at: -1, column });
											void asks(turned(now, column));
										}}
										className={cn(
											"absolute flex h-full cursor-default items-center gap-1 bg-ink px-2.5 font-medium text-quiet hover:text-chalk",
											kind === "number" && "flex-row-reverse",
											isBy && "text-chalk",
											stays > 0 && column === 0 && "z-10",
											place.at === -1 &&
												place.column === column &&
												"group-focus-visible/table:outline-2 group-focus-visible/table:outline-ring group-focus-visible/table:-outline-offset-2",
										)}
										style={sides(column)}
									>
										<span className="truncate">{nameOf(column)}</span>
										{isBy &&
											(now.down ? (
												<ArrowDown aria-hidden className="size-3.5 shrink-0" />
											) : (
												<ArrowUp aria-hidden className="size-3.5 shrink-0" />
											))}
										<Edge
											width={widths[column]}
											onWidth={(width) =>
												setWidths((all) =>
													all.map((one, i) => (i === column ? width : one)),
												)
											}
											onFits={() => fits(column)}
										/>
									</div>
								);
							})}
							<span
								role="presentation"
								className="absolute left-0 z-20 h-full bg-ink"
								style={{ width: numbers }}
							/>
						</div>
						{stays > 0 && left > 0 && (
							<i
								aria-hidden
								className="pointer-events-none absolute inset-y-0 z-30 w-3 bg-linear-to-r from-black/15 to-transparent"
								style={{ left: numbers + stays }}
							/>
						)}
					</div>
					{pages.failure && (
						<div className="absolute inset-x-0 bottom-4 z-40 flex justify-center">
							<p className="flex items-center gap-2 rounded-lg bg-ink-2 py-1 pr-1 pl-3 shadow-pop">
								{pages.failure}
								<Button
									size="sm"
									variant="ghost"
									onClick={() => {
										grid.current?.focus({ preventScroll: true });
										pages.again();
									}}
								>
									Read it again
								</Button>
							</p>
						</div>
					)}
					{opened && (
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
						className="pointer-events-none absolute right-0 bottom-0 z-30"
						style={{ left: numbers, top: HEAD }}
					>
						<Bars
							across={{
								bar: barOf(left + room.width / 2, 1, long, room.width),
								onGoes: (to) => setLeft(to - room.width / 2),
							}}
							along={{
								bar: barOf(
									(top + room.height / 2) / ROW,
									ROW,
									total,
									room.height,
								),
								onGoes: (to) => setTop(to * ROW - room.height / 2),
							}}
						/>
					</div>
				</div>
				{opened && (
					<PopoverContent
						aria-label={nameOf(opened.column)}
						tabIndex={0}
						onCloseAutoFocus={(event) => {
							event.preventDefault();
							grid.current?.focus({ preventScroll: true });
						}}
						className="wrap-anywhere max-h-60 max-w-md select-text overflow-y-auto whitespace-pre-wrap p-2.5 text-sm"
					>
						{openedRow?.cells[opened.column]}
						{openedRow?.cut?.includes(opened.column) && "…"}
					</PopoverContent>
				)}
			</Popover>
		</section>
	);
}

function Cell({
	id,
	index,
	sides,
	kind,
	isStill,
	isTaken,
	isHere,
	find,
	text,
}: {
	id: string;
	index: number;
	sides: { left: number; width: number };
	kind: Column["kind"];
	/** It stays in its place while the others go by under it. */
	isStill: boolean;
	isTaken: boolean;
	/** The keyboard is on it. */
	isHere: boolean;
	find: string | undefined;
	/** As in the file, and undefined while it is on its way. */
	text: string | undefined;
}) {
	const shown = text && textOf(text, kind);
	return (
		<div
			id={id}
			role="gridcell"
			aria-colindex={index}
			aria-selected={isTaken}
			aria-busy={text === undefined || undefined}
			className={cn(
				"absolute flex h-full items-center px-2.5",
				kind === "number" && "justify-end tabular-nums",
				isStill && "z-10 bg-ink",
				isTaken && "bg-select-wash",
				isHere &&
					(isTaken
						? "outline-2 outline-chalk -outline-offset-2"
						: "group-focus-visible/table:outline-2 group-focus-visible/table:outline-ring group-focus-visible/table:-outline-offset-2"),
			)}
			style={sides}
		>
			<span className="truncate">
				{shown &&
					(find
						? foundIn(shown, text, find).map(({ from, text, isFound }) =>
								isFound ? (
									<mark
										key={from}
										className="rounded-xs bg-warning/35 text-inherit"
									>
										{text}
									</mark>
								) : (
									text
								),
							)
						: shown)}
			</span>
		</div>
	);
}

/** The line between two names: it is drawn to where the column is to end, and a double press fits the column to its words. */
function Edge({
	width,
	onWidth,
	onFits,
}: {
	width: number;
	onWidth: (width: number) => void;
	onFits: () => void;
}) {
	const held = useRef<{ x: number; width: number }>(undefined);
	const lets = () => {
		held.current = undefined;
	};
	return (
		<i
			aria-hidden
			data-slot="table-edge"
			className="group/edge absolute inset-y-0 right-0 z-10 w-2 cursor-col-resize"
			onClick={(event) => event.stopPropagation()}
			onDoubleClick={onFits}
			onPointerDown={(event) => {
				if (event.button !== 0) return;
				event.currentTarget.setPointerCapture(event.pointerId);
				held.current = { x: event.clientX, width };
			}}
			onPointerMove={({ clientX }) => {
				if (held.current)
					onWidth(
						Math.max(
							NARROWEST,
							Math.round(held.current.width + clientX - held.current.x),
						),
					);
			}}
			onPointerUp={lets}
			onPointerCancel={lets}
		>
			<b className="absolute inset-y-1.5 right-0 w-0.5 rounded-full bg-quiet opacity-0 group-hover/edge:opacity-100" />
		</i>
	);
}
