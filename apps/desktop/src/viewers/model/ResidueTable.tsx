// biome-ignore-all lint/a11y/useSemanticElements: only the rows in sight are there, and it scrolls: neither is a table's
// biome-ignore-all lint/a11y/useFocusableInteractive: the table has the keyboard, and says which row it is on
// biome-ignore-all lint/a11y/useKeyWithClickEvents: as above
// The residues of a model as a table: what the model shows without a picture, also where the window cannot draw in 3D. The selection
// and the cursor are those of every view of the record, but the keys change places, since here the record goes down: Up and Down go
// from row to row, also to those that are not in the record, and Left and Right to the base that this one is paired with.
import {
	type KeyboardEvent,
	type MouseEvent,
	useEffect,
	useEffectEvent,
	useId,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { detectPlatform } from "@/design-system/shortcuts";
import { cn } from "@/lib/utils";
import type { Range } from "../structure/elements";
import { type Track, valueAt } from "../structure/paint";
import { type Sought, type Structured, valueText } from "../structure/say";
import {
	has,
	movedTo,
	type Picked,
	picked as pickedAlone,
	stretchedTo,
	toggled,
} from "../structure/selection";
import {
	chainText,
	type Going,
	type ModelFile,
	type Row,
	RUN,
	type Site,
} from "./file";
import { TOUCHING } from "./near";

const ROW = 28;
/** Rows that are there above and below what is seen. */
const MORE = 8;
/** So many rows a page has for its keys, as it has bases in the other views. */
const PAGE = 10;
/** What the model does with these keys, and a table cannot. */
const LOOKS = ["+", "=", "-", "0"];

const COLUMNS =
	"grid items-center gap-x-2 px-2 @max-[32rem]/pane:gap-x-1 @max-[27rem]/pane:px-1";
/** With the values of a track, and without. */
const WITH_VALUES =
	"grid-cols-[2rem_minmax(2.75rem,0.8fr)_minmax(4rem,1.1fr)_minmax(3.5rem,1fr)_minmax(3.75rem,0.9fr)_minmax(6rem,1.4fr)_minmax(5.5rem,1.3fr)] @max-[32rem]/pane:grid-cols-[1.5rem_minmax(2.25rem,0.8fr)_minmax(3.5rem,1.1fr)_minmax(3.25rem,1fr)_minmax(3.25rem,0.9fr)_minmax(4.75rem,1.4fr)_minmax(5.5rem,1.3fr)] @max-[27rem]/pane:grid-cols-[1.25rem_minmax(0,2.5fr)_minmax(0,3.5fr)_minmax(0,3.4fr)_minmax(0,3.6fr)_minmax(0,5fr)]";
/** A narrow pane has no room for the partners beside the values; the line below the views tells that of the base that the person is on. */
const NO_ROOM = "@max-[27rem]/pane:hidden";
const WITHOUT =
	"grid-cols-[2rem_minmax(2.75rem,0.8fr)_minmax(4rem,1.1fr)_minmax(3.5rem,1fr)_minmax(3.75rem,0.9fr)_minmax(6rem,1.4fr)] @max-[27rem]/pane:grid-cols-[1.25rem_minmax(0,2.5fr)_minmax(0,3.6fr)_minmax(0,3.4fr)_minmax(0,3.4fr)_minmax(0,5fr)]";

/** What touches each base has a column where there is room for it. */
const NEAR = "hidden @min-[40rem]/pane:block";
const IF_WIDE = "@max-[40rem]/pane:hidden";
/** Where no pairs are known there are no partners, and what touches each base has their place at every width. */
const BARE = [
	"grid-cols-[2rem_minmax(2.75rem,0.8fr)_minmax(4rem,1.1fr)_minmax(3.5rem,1fr)_minmax(3.75rem,0.9fr)]",
	"@max-[27rem]/pane:grid-cols-[1.25rem_minmax(0,2.5fr)_minmax(0,3.6fr)_minmax(0,3.4fr)_minmax(0,3.4fr)]",
];
const BARE_WITH_ONE = [
	"grid-cols-[2rem_minmax(2.75rem,0.8fr)_minmax(4rem,1.1fr)_minmax(3.5rem,1fr)_minmax(3.75rem,0.9fr)_minmax(6rem,1.5fr)]",
	"@max-[27rem]/pane:grid-cols-[1.25rem_minmax(0,2.5fr)_minmax(0,3.6fr)_minmax(0,3.4fr)_minmax(0,3.4fr)_minmax(0,5fr)]",
];
const BARE_WITH_BOTH = [
	"grid-cols-[2rem_minmax(2.75rem,0.8fr)_minmax(4rem,1.1fr)_minmax(3.5rem,1fr)_minmax(3.75rem,0.9fr)_minmax(5.5rem,1.3fr)_minmax(6rem,1.6fr)]",
	"@max-[27rem]/pane:grid-cols-[1.25rem_minmax(0,2.2fr)_minmax(0,3fr)_minmax(0,2.6fr)_minmax(0,3fr)_minmax(0,4fr)_minmax(0,5fr)]",
];
const NEAR_WITH_VALUES =
	"@min-[40rem]/pane:grid-cols-[2rem_minmax(2.75rem,0.8fr)_minmax(4rem,1.1fr)_minmax(3.5rem,1fr)_minmax(3.75rem,0.9fr)_minmax(6rem,1.4fr)_minmax(5.5rem,1.3fr)_minmax(7rem,1.6fr)]";
const NEAR_WITHOUT =
	"@min-[40rem]/pane:grid-cols-[2rem_minmax(2.75rem,0.8fr)_minmax(4rem,1.1fr)_minmax(3.5rem,1fr)_minmax(3.75rem,0.9fr)_minmax(6rem,1.4fr)_minmax(7rem,1.8fr)]";

export function ResidueTable({
	structured: { name, sequence, elements, noPairs },
	file,
	picked,
	sought,
	onPick,
	chain,
	meant,
	onChain,
	site,
	onSite,
	onAside,
	onKeyDown,
	onSay,
	onTell,
	track,
	withCursor,
	told,
	description,
}: {
	structured: Structured;
	file: ModelFile;
	picked: Picked;
	/** What the person asked to be taken to. */
	sought?: Sought;
	onPick: (now: Picked, by?: "key" | "pointer" | "double") => void;
	/** The copy of the record that the person is on. */
	chain?: string;
	/** The one that the selection is meant in: none where that is every copy. */
	meant?: string;
	onChain: (chain: string | undefined, how?: Going) => void;
	/** What is selected and is not the record. */
	site?: Site;
	onSite: (site: Site, isBeside: boolean) => void;
	/** The person is on a row that is no base of the record, or no longer. */
	onAside: (what: string | undefined) => void;
	/** The keys that every view of the record has. */
	onKeyDown: (event: KeyboardEvent<HTMLElement>, key: string) => void;
	onSay: (why: string) => void;
	onTell: (what: string) => void;
	track?: Track;
	withCursor: boolean;
	/** How far apart what is selected is, as the person has asked. */
	told: string;
	description: string;
}) {
	const { rows } = file;
	const list = useRef<HTMLDivElement>(null);
	const [view, setView] = useState({ from: 0, count: 40 });
	const looks = () => {
		const at = list.current;
		if (!at) return;
		const from = Math.max(0, Math.floor(at.scrollTop / ROW) - MORE);
		const count = Math.ceil(at.clientHeight / ROW) + 2 * MORE;
		setView((now) =>
			now.from === from && now.count === count ? now : { from, count },
		);
	};
	// biome-ignore lint/correctness/useExhaustiveDependencies: what it reads is the element, which stays
	useLayoutEffect(() => {
		const at = list.current;
		if (!at) return;
		looks();
		const watches = new ResizeObserver(looks);
		watches.observe(at);
		return () => watches.disconnect();
	}, []);

	const rowOfSite = (of: Site) => {
		const [first] = file.whereIs(of);
		return first === undefined
			? -1
			: rows.findIndex(({ index }) => index === first);
	};
	/** The row that the person is on, for as long as the cursor of the record is where it was then. */
	const [own, setOwn] = useState<
		| { row: number; chain: string; cursor: Range; rows: readonly Row[] }
		| undefined
	>(() => {
		// Whoever has selected something else than bases opens the table to read about that.
		const row = site && picked.ranges.length === 0 ? rowOfSite(site) : -1;
		const { cursor } = picked;
		return row < 0 ? undefined : { row, chain: rows[row].chain, cursor, rows };
	});
	const isOn = (row: number, cursor: Range, how?: Going) => {
		setOwn({ row, chain: rows[row].chain, cursor, rows });
		const isBase = rows[row].position !== undefined;
		if (file.hasChains && isBase) onChain(rows[row].chain, how);
		onAside(isBase ? undefined : nameOf(rows[row]));
	};
	// In another view the person is on the base that they left, and here again on the row.
	const leaves = useEffectEvent(() => onAside(undefined));
	useEffect(() => () => leaves(), []);
	const comesBack = () => {
		const row = rows[cursor];
		if (row && row.position === undefined) onAside(nameOf(row));
	};
	/** In the chain that the person is in, if it has one. */
	const rowOf = (position: number, of = chain ?? own?.chain) => {
		const near = rows.findIndex(
			(row) => row.position === position && row.chain === of,
		);
		return near < 0 ? rows.findIndex((row) => row.position === position) : near;
	};
	const cursor =
		own?.cursor === picked.cursor && own.rows === rows
			? own.row
			: rowOf(picked.cursor[0]);
	const shown = useRef<{ picked: Picked; row: number }>(undefined);
	const brings = (row: number) => {
		const at = list.current;
		if (!at || row < 0) return;
		// The head of the table lies over the first row.
		const room = at.clientHeight - ROW;
		const top = row * ROW;
		// When it opens there is something to read on either side of the row.
		if (!shown.current) at.scrollTop = Math.max(0, top - room / 3);
		if (top < at.scrollTop) at.scrollTop = Math.max(0, top - ROW);
		else if (top + ROW > at.scrollTop + room)
			at.scrollTop = top + 2 * ROW - room;
		// The rows are there at once, and not only when the browser tells that it has scrolled.
		looks();
	};
	const isInView = (row: number) => {
		const at = list.current;
		if (!at || row < 0) return false;
		const top = row * ROW - at.scrollTop;
		return top >= 0 && top + 2 * ROW <= at.clientHeight;
	};
	// biome-ignore lint/correctness/useExhaustiveDependencies: what it reads is the element, which stays
	useLayoutEffect(() => {
		if (shown.current?.picked === picked && shown.current.row === cursor)
			return;
		brings(cursor);
		shown.current = { picked, row: cursor };
	}, [picked, cursor]);
	const bringsBack = useEffectEvent(() => {
		const other = sought?.site ? rowOfSite(sought.site) : -1;
		if (other >= 0) {
			isOn(other, picked.cursor, "cursor");
			return brings(other);
		}
		if (!sought?.ranges[0]) return;
		const row = rowOf(sought.ranges[0][0], sought.chain);
		if (row < 0) return;
		if (rows[row].position === picked.cursor[0])
			isOn(row, picked.cursor, "cursor");
		brings(row);
	});
	// What was asked for before the table was there is long done.
	const answered = useRef(sought);
	useEffect(() => {
		if (answered.current === sought) return;
		answered.current = sought;
		if (sought) bringsBack();
	}, [sought]);

	const nameOf = ({ index }: Row) =>
		index === undefined ? "" : file.placeOf(index);
	const whyNot = ({ index }: Row, because?: string) =>
		index === undefined ? "" : file.why(index, because);
	/** To this row: the cursor of the record goes with it, where the record has it. */
	const goes = (to: number, isRun: boolean) => {
		let at = Math.min(Math.max(to, 0), rows.length - 1);
		const { chain: of } = rows[cursor] ?? rows[at];
		// What lies between two chains is no run: it stays in its own.
		const step = to < cursor ? 1 : -1;
		if (isRun) while (at !== cursor && rows[at].chain !== of) at += step;
		const row = rows[at];
		if (at === cursor)
			return onSay(
				`This is the ${to < cursor ? "first" : "last"} row${isRun && file.hasChains ? ` of ${chainText(of)}` : ""}`,
			);
		if (row.position === undefined) {
			if (isRun) return onSay(whyNot(row, RUN));
			isOn(at, picked.cursor, "cursor");
			return onTell(nameOf(row));
		}
		const now = isRun
			? stretchedTo(picked, row.position)
			: movedTo(picked, [row.position, row.position]);
		isOn(at, now.cursor, "cursor");
		onPick(now, "key");
	};
	const presses = (event: KeyboardEvent<HTMLElement>) => {
		const { key, shiftKey, altKey, ctrlKey, metaKey } = event;
		const isPlain = !altKey && !ctrlKey && !metaKey;
		const to: Record<string, number> = {
			ArrowDown: cursor + 1,
			ArrowUp: cursor - 1,
			PageDown: cursor + PAGE,
			PageUp: cursor - PAGE,
			Home: 0,
			End: rows.length - 1,
		};
		if (isPlain && key in to) {
			event.preventDefault();
			return goes(to[key], shiftKey);
		}
		if (isPlain && (key === "t" || key === "T")) {
			event.preventDefault();
			const [first] = picked.ranges;
			// Not the record, and the only thing that is selected: its first row.
			const other = first || !site ? -1 : rowOfSite(site);
			if (other >= 0) {
				isOn(other, picked.cursor, "cursor");
				brings(other);
				return onTell(nameOf(rows[other]));
			}
			if (!first) {
				brings(cursor);
				return onTell("The row that you are on is in view");
			}
			const own = rowOf(first[0]);
			const all = rows.flatMap(({ position }, i) =>
				position === first[0] ? [i] : [],
			);
			// Pressed again it goes on to the next chain that has it.
			const next = isInView(own) ? (all[all.indexOf(own) + 1] ?? all[0]) : own;
			if (next === undefined || next < 0)
				return onSay("Nothing of the selection is in the model");
			const now = movedTo(picked, [first[0], first[0]]);
			isOn(next, now.cursor, "led");
			onPick(now, "key");
			brings(next);
			return;
		}
		if (
			(isPlain && LOOKS.includes(key)) ||
			(altKey && key.startsWith("Arrow"))
		) {
			event.preventDefault();
			return onSay("A table is not zoomed or turned: Ribbon and Sticks are");
		}
		const row = rows[cursor];
		const isOnRow = [
			"Enter",
			" ",
			"s",
			"S",
			"n",
			"N",
			"ArrowLeft",
			"ArrowRight",
		].includes(key);
		if (isPlain && isOnRow && row && row.position === undefined) {
			event.preventDefault();
			return row.index !== undefined && (key === "Enter" || key === " ")
				? onSite(file.siteOf(row.index), key === " ")
				: onSay(whyNot(row));
		}
		if (file.hasChains && row?.position !== undefined)
			onChain(row.chain, "cursor");
		// Across the table is to the partner, as across the line of the sequence is in a drawing.
		const across = { ArrowRight: "ArrowDown", ArrowLeft: "ArrowUp" };
		onKeyDown(event, across[key as keyof typeof across] ?? key);
	};

	const id = useId();
	const isMod = (event: { metaKey: boolean; ctrlKey: boolean }) =>
		detectPlatform() === "mac" ? event.metaKey : event.ctrlKey;
	/** What is selected is so in every copy; in the others than the one that it is meant in it is marked with less weight. */
	const main = file.mainOf(picked.ranges, meant);
	const takes = (event: MouseEvent, at: number) => {
		const row = rows[at];
		const { position } = row;
		const isBox = (event.target as Element).closest("[data-box]") !== null;
		const isBeside = event.shiftKey || isBox || isMod(event);
		if (position === undefined) {
			isOn(at, picked.cursor);
			if (row.index !== undefined) onSite(file.siteOf(row.index), isBeside);
			return;
		}
		const here: Range = [position, position];
		const now = event.shiftKey
			? stretchedTo(picked, position)
			: isBeside
				? // In this copy it is not what the person has selected: it is added.
					has(picked.ranges, position) && main && main !== row.chain
					? { ...picked, cursor: here }
					: toggled(picked, here)
				: pickedAlone(here);
		isOn(at, now.cursor, isBeside ? "beside" : undefined);
		onPick(now, "pointer");
	};
	const seen = rows.slice(view.from, view.from + view.count);
	const others = new Set(site ? file.whereIs(site) : []);
	const withNear = useMemo(() => file.hasTouches(), [file]);
	const withPairs = elements.isKnown;
	const isAllBases = useMemo(
		() => rows.every(({ position }) => position !== undefined),
		[rows],
	);
	const columns = cn(
		COLUMNS,
		withPairs
			? [
					track ? WITH_VALUES : WITHOUT,
					withNear && (track ? NEAR_WITH_VALUES : NEAR_WITHOUT),
				]
			: track && withNear
				? BARE_WITH_BOTH
				: track || withNear
					? BARE_WITH_ONE
					: BARE,
	);
	const near = withPairs && NEAR;
	const partners = withPairs
		? `Partner: position in ${name}, and Å between the base centres`
		: `${noPairs ?? `No secondary structure of ${name} is known`}, so no partners are told`;
	return (
		<>
			<div
				ref={list}
				data-slot="model-table"
				role="grid"
				aria-label={`Residues of ${name}`}
				aria-describedby={`${id}says`}
				aria-rowcount={rows.length + 1}
				aria-multiselectable
				aria-activedescendant={cursor < 0 ? undefined : `${id}${cursor}`}
				tabIndex={0}
				onScroll={looks}
				onKeyDown={presses}
				onFocus={comesBack}
				onBlur={() => leaves()}
				className={cn(
					// With Shift the browser would mark the words, and copy those.
					"group/table focus-inside select-none absolute inset-x-0 top-0 bottom-7 overflow-y-auto rounded-xl text-sm",
					// The row that the keyboard is on has the ring, where there is one.
					cursor >= 0 && "outline-none",
				)}
			>
				<p id={`${id}says`} className="sr-only">
					{description}
				</p>
				<div
					role="row"
					aria-rowindex={1}
					className={cn(
						columns,
						"sticky top-0 z-1 h-7 border-line border-b bg-ink px-3 text-quiet",
					)}
				>
					<span role="columnheader">
						<span className="sr-only">Selected</span>
					</span>
					{["Chain", "Number", isAllBases ? "Base" : "Residue", "Position"].map(
						(text) => (
							<span key={text} role="columnheader" className="truncate">
								{text}
							</span>
						),
					)}
					{withPairs && (
						<span
							role="columnheader"
							className={cn("truncate", track && NO_ROOM)}
						>
							Partner
						</span>
					)}
					{track && (
						<span role="columnheader" className="truncate">
							{track.name}
						</span>
					)}
					{withNear && (
						<span role="columnheader" className={cn("truncate", near)}>
							{`Within ${TOUCHING} Å`}
						</span>
					)}
				</div>
				<div
					role="rowgroup"
					className="relative"
					style={{ height: rows.length * ROW }}
				>
					{seen.map(({ chain, residue, position, number, ...row }, i) => {
						const isAlso =
							position !== undefined && main !== undefined && chain !== main;
						const index = view.from + i;
						const partner =
							position === undefined
								? undefined
								: file.partnerIn(chain, position);
						const value =
							track && position !== undefined
								? valueAt(track, position)
								: undefined;
						// What is no base has neither a position nor a partner nor a value: what it touches stands there in a narrow pane, but where that has a column at every width.
						const touches =
							row.index === undefined ? "" : file.touchesOf(row.index);
						const isOpen = row.index !== undefined && file.isOpen(row.index);
						const isWide =
							withPairs && position === undefined && touches !== "";
						const instead =
							row.index === undefined ? undefined : file.insteadOf(row.index);
						const isSelected =
							position === undefined
								? row.index !== undefined && others.has(row.index)
								: has(picked.ranges, position);
						return (
							<div
								key={index}
								id={`${id}${index}`}
								role="row"
								aria-rowindex={index + 2}
								aria-selected={isSelected}
								data-position={position}
								onClick={(event) => takes(event, index)}
								className={cn(
									columns,
									"absolute inset-x-1 h-7 cursor-default rounded-md tabular-nums hover:bg-ink-3",
									(position === undefined || !residue) && "text-quiet",
									isSelected && !isAlso && "bg-select-wash",
									withCursor &&
										index === cursor &&
										// Dashed while the keyboard is in another view: it is in one place only.
										"outline-2 outline-ring outline-dashed -outline-offset-2 group-focus/table:outline-solid",
								)}
								style={{ top: index * ROW }}
							>
								<span
									role="gridcell"
									data-box={index}
									className="grid h-7 place-content-center"
								>
									<span
										aria-hidden
										className={cn(
											"grid size-4 place-content-center rounded-sm border border-outline text-[11px] leading-none",
											isSelected &&
												(isAlso
													? "border-quiet text-quiet"
													: "border-chalk bg-chalk text-ink forced-colors:border-[CanvasText]"),
										)}
									>
										{isSelected && "✓"}
									</span>
								</span>
								<span role="gridcell" className="truncate">
									{chain || "none"}
								</span>
								<span role="gridcell" className="truncate">
									{residue?.number ?? (
										<>
											{number !== undefined && (
												<span className="@max-[27rem]/pane:hidden">{`${number} `}</span>
											)}
											{number !== undefined && (
												<span className="hidden @max-[27rem]/pane:inline">{`no ${number}`}</span>
											)}
											<span
												className={cn(
													number !== undefined && "@max-[27rem]/pane:hidden",
												)}
											>
												missing
											</span>
											<span className="sr-only"> in the file</span>
										</>
									)}
								</span>
								<span role="gridcell" className="truncate">
									{residue?.name ?? (position && sequence[position - 1])}
									{residue?.isModified && residue.letter !== residue.name && (
										<span className="text-quiet"> ({residue.letter})</span>
									)}
									{instead && (
										<span className="text-quiet"> not {instead}</span>
									)}
								</span>
								{isWide && (
									<span
										role="gridcell"
										className="@min-[40rem]/pane:hidden col-[5/-1] truncate"
										title={touches}
									>
										{`${isOpen ? "not matched · " : ""}within ${TOUCHING} Å: ${touches}`}
									</span>
								)}
								<span
									role="gridcell"
									className={cn("whitespace-nowrap", isWide && IF_WIDE)}
								>
									{position ?? (
										<>
											<span aria-hidden>{isOpen ? "not matched" : "none"}</span>
											<span className="sr-only">
												{isOpen
													? "not matched to the record"
													: "not in the record"}
											</span>
										</>
									)}
								</span>
								{withPairs && (
									<span
										role="gridcell"
										className={cn(
											"truncate",
											track && NO_ROOM,
											isWide && IF_WIDE,
										)}
									>
										{partner && (
											<>
												{partner.text}
												{partner.away !== undefined && (
													<span
														className={cn(!partner.isApart && "text-quiet")}
													>
														{" · "}
														{partner.away.toFixed(1)} Å
													</span>
												)}
											</>
										)}
									</span>
								)}
								{track && (
									<span
										role="gridcell"
										className={cn("truncate", isWide && IF_WIDE)}
									>
										{position === undefined ? null : value === undefined ? (
											<span className="text-quiet">not measured</span>
										) : (
											valueText(value)
										)}
									</span>
								)}
								{withNear && (
									<span
										role="gridcell"
										className={cn("truncate", near)}
										title={touches}
									>
										{touches}
									</span>
								)}
							</div>
						);
					})}
				</div>
			</div>
			{/* The columns count in two ways, and a distance has to be one from something. */}
			<p
				data-slot="table-note"
				className="absolute inset-x-3 bottom-0 flex h-7 items-center text-quiet text-xs"
			>
				{file.isLess && (
					<span className="shrink-0">What is hidden is left out.&nbsp;</span>
				)}
				{told ? (
					<span className="truncate text-chalk" title={told}>
						{told}
					</span>
				) : (
					<>
						<span className="hidden truncate @min-[40rem]/pane:block">
							{partners}
							{withNear &&
								` · Within ${TOUCHING} Å: between the nearest atoms, without water`}
						</span>
						<span
							className={cn(
								"truncate @min-[40rem]/pane:hidden",
								withPairs && track && NO_ROOM,
							)}
						>
							{withPairs && withNear
								? "Partner: Å between base centres · what is near: line below"
								: partners}
						</span>
					</>
				)}
				{withPairs && track && !told && (
					<span className="@max-[27rem]/pane:block hidden truncate">
						{`The line below tells the partner${withNear ? " and what is near" : ""}`}
					</span>
				)}
			</p>
		</>
	);
}
