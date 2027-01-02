// One array: its shape, how its values are spread, and the values themselves (docs/design/design-system.md, section 6, "Viewers").
import {
	ChartLine,
	ChevronLeft,
	Image,
	Table2,
	ZoomIn,
	ZoomOut,
} from "lucide-react";
import {
	type ReactNode,
	type RefObject,
	useEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { Button } from "@/components/ui/button";
import { useDelayedFlag } from "@/design-system/components/useDelayedFlag";
import { cn } from "@/lib/utils";
import { CopyTool, useCopying } from "../copying";
import { useScale } from "../structure/paint";
import { SWITCH, Tool } from "../structure/Tool";
import { Tail } from "./ArrayList";
import { Axes } from "./Axes";
import {
	type ArrayValues,
	canBeDrawn,
	clamp,
	type Form,
	formOf,
	hasValues,
	inOneRow,
	isNumeric,
	isThere,
	type Lay,
	layOf,
	meanText,
	movedTo,
	number,
	type Place,
	placeAt,
	type ReadArray,
	rangeOf,
	sampleOf,
	servedAt,
	servedBox,
	shapeText,
	shownOf,
	sizeOf,
	type Taken,
	takenText,
	type Way,
} from "./array";
import { GoTo } from "./GoTo";
import type { Names } from "./names";
import { Summary, SummaryWaits } from "./Summary";
import { cutOf, Tiles } from "./tiles";
import { useSum } from "./useSum";
import { type Hand, type Next, type Seen, Values } from "./Values";

/** So many values are copied at most. */
const COPIED = 1_000_000;
/** So much of the scale's colours the cells with numbers have. */
const UNDER = 0.54;
/** No more letters of one value than this stand beside the button that copies it. */
const BESIDE = 28;
/** A column is no wider than so many letters, where there are others. */
const WIDEST = 40;
const LONGEST = 300;
/** So long somebody has to stay, in ms, before all values are looked at: who goes down a list wants that of none that they pass. */
const STAYS = 250;
/** So long, in ms, a picture waits until all of it is here. Then it has the colours that fit what has come, until the others have. */
const PALE = 3000;

/** A row of an array with so many of them, and the column in it. */
type InRows = {
	name: string;
	length: number;
	row: number;
	column: number;
	across: number;
	/** All that was taken, as the values lay there. */
	taken: Taken;
	lay: Lay;
};
/** The places on the first axes of an array that has more of them: these are its own, and no other one's. */
type InPlanes = { name: string; at: readonly number[]; taken?: Taken };
export type Where = { rows?: InRows; planes?: InPlanes };

export function ArrayView({
	name,
	first,
	read,
	title,
	names,
	finds,
	from,
	seen,
	isApart,
	isPicture,
	onPicture,
	onBack,
	onLeave,
	onTell,
	onSay,
}: {
	/** As it is called where it is listed, or else the file. */
	name: string;
	first: ArrayValues;
	read: ReadArray;
	/** What has to be known of the file, and the array. */
	title?: ReactNode;
	/** Of the rows, where the file has them. */
	names?: Names;
	/** Among these a row is looked for by its name: among the names of the rows, or the texts themselves. */
	finds?: Names;
	/** Where somebody was in the array before this one, and how large they had a line. */
	from: RefObject<Where>;
	seen: RefObject<Map<string, Seen>>;
	/** The list beside does not show which one this is. */
	isApart: boolean;
	/** As a picture, or as a line, and not as numbers. */
	isPicture: boolean;
	onPicture: (isPicture: boolean) => void;
	/** To the list, where there is no room for both. */
	onBack?: () => void;
	/** The keyboard goes back to the list. */
	onLeave?: () => void;
	onTell: (what: string) => void;
	onSay: (why: string) => void;
}) {
	const { array } = first;
	const hasNames = names !== undefined;
	const lay = useMemo(() => layOf(array, hasNames), [array, hasNames]);
	const line = useMemo(() => inOneRow(lay), [lay]);
	const [at, setAt] = useState<readonly number[]>(() => {
		const { planes } = from.current;
		return planes?.name === name &&
			planes.at.length === first.at.length &&
			planes.at.every((place, axis) => place < array.shape[axis])
			? planes.at
			: first.at;
	});
	const key = at.join();
	// biome-ignore lint/correctness/useExhaustiveDependencies: `key` is what `at` holds
	const tiles = useMemo(() => {
		const [rows, columns] =
			array.shape.length > 1 ? array.shape.slice(-2) : [lay.size, 1];
		const all = new Tiles(
			cutOf(array.dtype, lay),
			(window) => read({ name: array.name, at, summary: false, ...window }),
			{ rows, columns },
		);
		if (key === first.at.join()) all.takes(first);
		return all;
	}, [first, read, key]);

	useSyncExternalStore(tiles.subscribe, tiles.version);

	// ---- How its values are spread ----
	const [late, setLate] =
		useState<Pick<ArrayValues, "summary" | "why_no_summary">>();
	const { summary, why_no_summary: why } = late ?? first;
	const waits = !first.summarized && late === undefined;
	useEffect(() => {
		if (!waits) return;
		let isWanted = true;
		const timer = setTimeout(
			() =>
				read({
					name: array.name,
					at: [],
					from: 0,
					limit: 1,
					left: 0,
					across: 1,
					summary: true,
				}).then(
					(there) => isWanted && setLate(there),
					// The values are there: what they come to is missing, and nothing else.
					(error) =>
						isWanted &&
						setLate({
							summary: null,
							why_no_summary:
								error instanceof Error ? error.message : String(error),
						}),
				),
			STAYS,
		);
		return () => {
			isWanted = false;
			clearTimeout(timer);
		};
	}, [waits, read, array.name]);
	const some = useMemo(() => first.values.flat().slice(0, 2000), [first]);
	const ends = useMemo(
		() =>
			summary?.least != null && summary.greatest != null
				? ([summary.least, summary.greatest] as const)
				: undefined,
		[summary],
	);
	/** Until the ends are known, or where nobody will know them, those of what has come: a number further on can be longer than the first ones. */
	const known = ends ?? tiles.ends;
	const form: Form = useMemo(
		() => formOf(array.dtype, some, summary),
		[array.dtype, some, summary],
	);
	const letters = Math.min(
		Math.max(
			...[...(known ?? []), ...some].map((one) => shownOf(one, form).length),
			// A value that is nearly nothing, among others.
			typeof form === "object" || array.dtype === "bool"
				? 5
				: form === "exponent"
					? 9
					: 1,
		),
		// A list of texts is as wide as they are, and can be moved.
		array.dtype === "text" && lay.columns === 1 ? LONGEST : WIDEST,
	);
	const pane = useRef<HTMLDivElement>(null);
	const canPicture = canBeDrawn(array.dtype, lay);
	// Before they are counted those are known that have been drawn, once that is all of them. One plane of several can have other ones.
	const isDrawing = isPicture && canPicture && !lay.isWrapped;
	const seenAll = summary || !isDrawing ? undefined : tiles.sums();
	const isOnly = lay.size === array.shape.reduce((all, n) => all * n, 1);
	const isPale = useDelayedFlag(
		waits && isDrawing && !(seenAll && isOnly),
		PALE,
	);
	const about = isOnly || isPale ? seenAll : undefined;
	// Where nobody will know what all of them come to, it is told of the first ones, but for the ends once all have been seen: the first
	// ones can all be nothing.
	const [least, greatest] = [about?.least, about?.greatest];
	const sample = useMemo(
		() =>
			why && (isNumeric(array.dtype) || array.dtype === "bool")
				? sampleOf(
						first.values.flat(),
						least != null && greatest != null ? [least, greatest] : undefined,
					)
				: null,
		[why, array, first, least, greatest],
	);
	const [low, high] = (isPale && !seenAll && tiles.ends) || [];
	const far = useMemo(
		() =>
			low !== undefined && high !== undefined ? sampleOf([low, high]) : null,
		[low, high],
	);
	const range = useMemo(() => {
		// In a row the values have no colours, and the bars say nothing with theirs.
		if (lay.isWrapped) return undefined;
		// Those that have been seen tell more than the first ones, which can all be nothing.
		const all = summary ?? about ?? sample ?? far;
		const range = rangeOf(array.dtype, all);
		// A picture of values that are all the same is a field of one colour, and still a picture.
		const from = Number(all?.least ?? 0);
		return (
			range ??
			(all && isPicture && canPicture
				? { from, to: from + 1, isSigned: false }
				: undefined)
		);
	}, [array, lay, summary, sample, about, far, isPicture, canPicture]);
	const track = useMemo(
		() => range && { name, values: [], least: range.from, most: range.to },
		[range, name],
	);
	const spread = summary ?? (why ? sample : null);
	const shares = useMemo(() => {
		if (!summary) return { odd: 1, few: 0 };
		const all = array.shape.reduce((all, n) => all * n, 1);
		const { nan, infinite, zero } = summary;
		const few = array.dtype === "bool" ? Math.min(zero, all - zero) / all : 0;
		return { odd: (nan + infinite) / all, few };
	}, [summary, array]);
	const scale = useScale(pane, track);
	// The same ones as long as nothing about them has changed: the picture is painted anew with others.
	const colours = useMemo(
		() =>
			range && scale?.track
				? {
						scale: scale.scale,
						...range,
						// Under numbers the strongest ones would be too dark to read them, and would lose their colour with the half of it.
						part: isPicture ? 1 : UNDER,
					}
				: undefined,
		[range, scale, isPicture],
	);

	// ---- What is taken ----
	// Whoever goes from one array to another of the same things stays at the same one of them.
	const [taken, setTaken] = useState<Taken | undefined>(() => {
		const { rows, planes } = from.current;
		if (array.shape.length > 2) {
			const taken = at === planes?.at ? planes.taken : undefined;
			return taken &&
				[taken.from, taken.to].every(
					({ row, column }) => row < lay.rows && column < lay.columns,
				)
				? taken
				: undefined;
		}
		if (!rows) return undefined;
		const { name: of, length, row, column, across } = rows;
		// A file that is written again can have more of the same.
		const isSame = of === name;
		if (length !== array.shape[0] && !isSame) return undefined;
		if (row >= (array.shape[0] ?? 1)) return undefined;
		// Of another array in which the same values are at the same places they are taken, all of them.
		const { taken } = rows;
		const isLike =
			rows.lay.columns === lay.columns &&
			rows.lay.isWrapped === lay.isWrapped &&
			(rows.lay.rows === lay.rows ||
				(isSame && isThere(lay, taken.from) && isThere(lay, taken.to)));
		if (isLike) return taken;
		const place = lay.isWrapped
			? placeAt(lay, row)
			: { row, column: across === lay.columns ? column : 0 };
		return { from: place, to: place };
	});
	useEffect(() => {
		if (at.length > 0) from.current.planes = { name, at, taken };
	}, [from, name, at, taken]);
	const { copies, isCopied, isCopying, forgets } = useCopying();
	const takes = (next: Taken | undefined) => {
		setTaken(next);
		if (array.shape.length < 3)
			from.current.rows = next && {
				name,
				length: array.shape[0],
				row: servedAt(lay, next.to).row,
				column: next.to.column,
				across: lay.columns,
				taken: next,
				lay,
			};
		forgets();
	};
	const moves = (next: readonly number[]) => {
		if (next.join() === key) return;
		setAt(next);
		// What was copied is of the plane before.
		forgets();
	};
	const isOne = taken !== undefined && sizeOf(taken, lay) === 1;
	const whole = isOne ? tiles.at(servedAt(lay, taken.to)) : undefined;
	const size =
		taken &&
		(isOne
			? whole &&
				(whole.length > BESIDE ? `${whole.slice(0, BESIDE - 1)}…` : whole)
			: takenText(taken, lay));
	// What a block of numbers comes to stands beside how large it is.
	const [sum, isSumming] = useSum(taken, lay, tiles, array.dtype, onTell);
	const copy = () => {
		if (!taken) return onSay("Not copied: nothing is selected.");
		const makes = async () => {
			const all = sizeOf(taken, lay);
			if (all > COPIED)
				throw new Error(
					`these are ${number(all)} values, and ${number(COPIED)} are the most at once.`,
				);
			const lines: string[] = [];
			// Between others a text with a tab or a line end in it would be several.
			const cell = (text: string) =>
				!isOne && /[\t\n\r"]/.test(text)
					? `"${text.replaceAll('"', '""')}"`
					: text;
			await tiles.each(
				servedBox(taken, lay),
				(row) => void lines.push(row.map(cell).join("\t")),
				undefined,
				true,
			);
			return {
				"text/plain": new Blob([lines.join("\n")], { type: "text/plain" }),
			};
		};
		copies(["text/plain"], makes).then(
			(isCopied) =>
				isCopied &&
				onTell(isOne ? "Copied" : `${takenText(taken, lay)} copied`),
			(error: Error) => onSay(error.message),
		);
	};

	// ---- Somewhere else ----
	const hand = useRef<Hand>(null);
	const field = useRef<HTMLInputElement>(null);
	const goes = (way: Way) => {
		const before = Math.max(array.shape.length - 2, 0);
		// On the axes that were not named somebody stays where they are.
		if (before > 0)
			moves([...way.at.slice(0, before), ...at.slice(way.at.length)]);
		if (way.at.length <= before) return hand.current?.focus();
		const placeOf = (all: readonly number[], rest: number): Place => {
			const [a = 0, b] = all.slice(before);
			return lay.isWrapped ? placeAt(lay, a) : { row: a, column: b ?? rest };
		};
		// As in Python, all of a row is meant where there is one number, and whole rows where there are some of them.
		leads(
			placeOf(way.at, way.to ? 0 : (taken?.to.column ?? 0)),
			way.to && placeOf(way.to, lay.columns - 1),
			way.at.length === before + 1 && !way.to,
		);
	};
	const leads = (from: Place, to?: Place, isRow = false) => {
		// First the keyboard: it begins at the cell that is in sight, and goes on from there.
		hand.current?.focus();
		const taken = movedTo({ from, to: to ?? from }, lay, drawn);
		hand.current?.goesTo(
			taken.from,
			to && taken.to,
			isRow && !lay.isWrapped ? "rows" : undefined,
		);
	};
	/** The button goes away with what it does: whoever pressed it with the keys goes on in the drawing. */
	const stays = (button: HTMLElement) => {
		if (document.activeElement === button) hand.current?.focus();
	};
	const isDrawn = hasValues(array.dtype);
	/** What the button for the size of a drawing does next. */
	const [next, setNext] = useState<Next>({ isCloser: false, isBack: false });
	/** As they lie in the pane now: what is taken is kept as the numbers have it. */
	const drawn = isPicture && canPicture && lay.isWrapped ? line : lay;
	const takenThere = useMemo(
		() => taken && movedTo(taken, lay, drawn),
		[taken, lay, drawn],
	);
	return (
		<div
			ref={pane}
			className="@container flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-clip"
		>
			<div className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 py-1 pr-2 pl-3">
				{onBack && (
					<div className="flex min-w-0 flex-1 basis-32">
						<Back name={name} onBack={onBack} />
					</div>
				)}
				{/* In a narrow pane what it is and what somebody has taken stand under the way back and the tools. */}
				{onBack && (
					<i aria-hidden className="@max-md:order-1 @max-md:basis-full" />
				)}
				<p
					className={cn(
						"flex min-w-0 items-baseline gap-1.5 text-sm tabular-nums",
						onBack && "@max-md:order-2",
					)}
				>
					{isApart && (
						<span className="min-w-0 pr-1.5 font-medium">
							<Tail>{name}</Tail>
						</span>
					)}
					<span className="whitespace-nowrap">{shapeText(array)}</span>
					<span className={cn("text-quiet", onBack && "@max-xs:hidden")}>
						{array.dtype}
					</span>
				</p>
				{title && (
					<div className="min-w-0 flex-4 basis-40 @max-3xl:order-4 @max-3xl:basis-full">
						{title}
					</div>
				)}
				{isDrawn && (
					<div
						// As wide as it may be, however long a number is: what stands under it would jump with each step from one to the next.
						className={cn(
							// What has no room beside the button goes on to a second line, and that is out of sight.
							"flex h-7 min-w-0 flex-1 basis-20 flex-row-reverse flex-wrap items-center gap-x-2 gap-y-6 overflow-clip [overflow-clip-margin:4px]",
							onBack && "@max-md:order-3",
						)}
					>
						<CopyTool
							label={`Copy ${size ?? ""}`.trim()}
							size={size || undefined}
							keepsSize={onBack !== undefined}
							isCopied={isCopied}
							isCopying={isCopying}
							className={cn("min-w-0 shrink", !taken && "invisible")}
							onMouseDown={(event) => event.preventDefault()}
							onClick={copy}
						/>
						{isSumming && (
							<i
								aria-hidden
								data-slot="array-sum-gap"
								className="h-3.5 w-20 animate-pulse rounded-sm bg-fill motion-reduce:animate-none"
							/>
						)}
						{sum && (
							<span
								aria-hidden
								data-slot="array-sum"
								className="whitespace-nowrap text-sm tabular-nums"
							>
								{sum.n > 0 && meanText(sum.mean, sum.spread)}
								{sum.nan > 0 && (
									<span className="pl-3 text-warning">
										{number(sum.nan)} nan
									</span>
								)}
								{sum.infinite > 0 && (
									<span className="pl-3 text-warning">
										{number(sum.infinite)} inf
									</span>
								)}
							</span>
						)}
					</div>
				)}
				{isDrawn && lay.size > 1 && (
					<div className="ml-auto flex items-center gap-2 @max-xs:gap-0.5">
						{canPicture && (
							<div className="flex items-center gap-0.5">
								{isPicture && next.isCloser && (
									<Tool
										label="Zoom to the selection"
										className="text-quiet"
										onMouseDown={(event) => event.preventDefault()}
										onClick={({ currentTarget }) => {
											hand.current?.closer();
											stays(currentTarget);
										}}
									>
										<ZoomIn aria-hidden />
									</Tool>
								)}
								{isPicture && (
									<Tool
										label="Zoom out"
										shortcut="0"
										// It keeps its room, or the other one has that: what stands beside it stays where it is. In a narrow pane there is room
										// for one of them, and a second one would push the picture down while somebody draws on it.
										className={cn(
											"text-quiet",
											next.isCloser
												? next.isBack
													? "@max-3xl:hidden"
													: "hidden"
												: !next.isBack && "invisible",
										)}
										onMouseDown={(event) => event.preventDefault()}
										onClick={({ currentTarget }) => {
											hand.current?.back();
											stays(currentTarget);
										}}
									>
										<ZoomOut aria-hidden />
									</Tool>
								)}
								<Tool
									label="Numbers"
									aria-pressed={!isPicture}
									className={SWITCH}
									onMouseDown={(event) => event.preventDefault()}
									onClick={() => onPicture(false)}
								>
									<Table2 aria-hidden />
								</Tool>
								<Tool
									label={lay.isWrapped ? "Line" : "Picture"}
									aria-pressed={isPicture}
									className={SWITCH}
									onMouseDown={(event) => event.preventDefault()}
									onClick={() => onPicture(true)}
								>
									{lay.isWrapped ? (
										<ChartLine aria-hidden />
									) : (
										<Image aria-hidden />
									)}
								</Tool>
							</div>
						)}
						<GoTo
							field={field}
							array={array}
							names={finds}
							onWay={goes}
							onRow={(row, column) =>
								leads(
									{ row, column: column ?? taken?.to.column ?? 0 },
									undefined,
									column === undefined,
								)
							}
							onLeave={() => hand.current?.focus()}
							onTell={onTell}
						/>
					</div>
				)}
			</div>
			{spread && array.size > 1 && (
				<Summary
					summary={spread}
					sample={
						summary || !why
							? undefined
							: {
									// Of a matrix these are not the first ones of the file: its rows can be longer.
									of: [
										first.values,
										...(lay.isWrapped ? [] : [first.values[0]]),
									]
										.map(({ length }) => number(length))
										.join(" × "),
									why,
									hasEnds: least != null,
								}
					}
					dtype={array.dtype}
					size={array.size}
					colours={colours}
					onPlace={(at) => goes({ at })}
				/>
			)}
			{waits && isNumeric(array.dtype) && (
				<SummaryWaits hasColours={!lay.isWrapped} />
			)}
			{at.length > 0 && array.size > 0 && (
				<Axes array={array} at={at} onAt={moves} />
			)}
			{!isDrawn && (
				<p className="grid flex-1 place-content-center p-6 text-center text-quiet text-sm">
					{why}
				</p>
			)}
			{isDrawn && (
				<Values
					hand={hand}
					name={name}
					lay={drawn}
					ends={ends}
					shares={shares}
					odds={summary?.infinite ? "nan or inf" : "nan"}
					seen={seen}
					tiles={tiles}
					names={names}
					form={form}
					letters={letters}
					dtype={array.dtype}
					isPicture={isPicture && canPicture}
					colours={colours}
					taken={takenThere}
					onNext={setNext}
					onTakes={(next) => takes(next && movedTo(next, drawn, lay))}
					onCopy={copy}
					onField={() => field.current?.focus()}
					onPlane={
						at.length > 0
							? (by, isFar) => {
									const axis = at.length - (isFar ? 2 : 1);
									if (axis < 0) return;
									const to = clamp(at[axis] + by, 0, array.shape[axis] - 1);
									moves(at.map((one, i) => (i === axis ? to : one)));
									onTell(`Place ${to} on axis ${axis}`);
								}
							: undefined
					}
					onLeave={onLeave}
					onTell={onTell}
				/>
			)}
		</div>
	);
}

/** To the list, where it does not stand beside. */
export const Back = ({
	name,
	onBack,
}: {
	name: string;
	onBack: () => void;
}) => (
	<Button
		variant="ghost"
		size="sm"
		aria-label={`${name}, back to the list`}
		className="-ml-2 min-w-0 max-w-full shrink font-normal"
		onClick={onBack}
	>
		<ChevronLeft aria-hidden />
		<Tail>{name}</Tail>
	</Button>
);
