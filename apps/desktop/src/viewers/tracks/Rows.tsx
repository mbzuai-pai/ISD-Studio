// What is drawn in the rows of the tracks' view: numbers, letters, stems and loops, bars, and what stands at their left.
import { memo } from "react";
import { cn } from "@/lib/utils";
import type { Range, StructureElement } from "../structure/elements";
import { endsOf, type Painted, type Track } from "../structure/paint";
import { valueText } from "../structure/say";
import {
	type Along,
	type Column,
	LETTERS,
	leftOf,
	peakOf,
	type Room,
} from "./along";
import { type Row, TWO_LINES } from "./heights";

/** Shapes of one colour are one path. */
function pathsBy(
	boxes: readonly {
		fill: string;
		x: number;
		y: number;
		width: number;
		height: number;
	}[],
) {
	const paths = new Map<string, string[]>();
	for (const { fill, x, y, width, height } of boxes) {
		const d = `M${x} ${y}h${width}v${height}h${-width}z`;
		const has = paths.get(fill);
		if (has) has.push(d);
		else paths.set(fill, [d]);
	}
	return [...paths].map(([fill, all]) => (
		<path key={fill} d={all.join("")} fill={fill} />
	));
}

export const Ruler = memo(function Ruler({
	ticks,
	view,
	row,
}: {
	ticks: readonly number[];
	view: Along;
	row: Row;
}) {
	return (
		<g className="fill-quiet text-xs tabular-nums" textAnchor="middle">
			{ticks.map((position) => (
				<text
					key={position}
					x={leftOf(view, position) + view.cell / 2}
					y={row.top + 12}
				>
					{position}
				</text>
			))}
		</g>
	);
});

export const Letters = memo(function Letters({
	sequence,
	columns,
	view,
	row,
}: {
	sequence: string;
	columns: readonly Column[];
	view: Along;
	row: Row;
}) {
	if (view.cell < LETTERS) return null;
	return (
		<g
			aria-hidden
			data-slot="letters"
			className="pointer-events-none fill-chalk font-mono text-xs"
			textAnchor="middle"
		>
			{columns.map(({ from }) => (
				<text
					key={from}
					x={leftOf(view, from) + view.cell / 2}
					y={row.top + row.height / 2 + 4.2}
				>
					{sequence[from - 1]}
				</text>
			))}
		</g>
	);
});

/** Narrower than this a stem has no outline: many of them would be a fence. */
const OUTLINED = 12;
/** A stem is a bar at each of its strands, and a loop the line between them. */
export const Parts = memo(function Parts({
	list,
	view,
	room,
	row,
	under,
	isSmall = false,
}: {
	list: readonly StructureElement[];
	view: Along;
	room: Room;
	row: Row;
	under?: StructureElement;
	/** Without outlines and names. */
	isSmall?: boolean;
}) {
	const middle = row.top + row.height / 2;
	return (
		<g data-slot="parts-row">
			<line
				x1={Math.max(0, leftOf(view, 1))}
				x2={Math.min(room.width, leftOf(view, room.length + 1) - 1)}
				y1={middle + 0.5}
				y2={middle + 0.5}
				className="stroke-outline"
			/>
			{list.flatMap((element) =>
				"pairs" in element
					? element.ranges.map(([from, to]) => {
							const x = Math.round(leftOf(view, from));
							const end = Math.round(leftOf(view, to + 1)) - 1;
							if (end < 0 || x > room.width) return null;
							const key = `${element.name} ${from}`;
							if (isSmall || end - x < OUTLINED)
								return (
									<rect
										key={key}
										x={x}
										y={row.top + 1}
										width={Math.max(end - x, 1)}
										height={row.height - 2}
										// Over the line, which would be seen through it.
										className={
											element === under ? "fill-quiet" : "fill-outline"
										}
									/>
								);
							const isCrossing = element.kind === "pseudoknot";
							/** The middle of what is seen of it. */
							const [left, right] = [Math.max(x, 0), Math.min(end, room.width)];
							return (
								<g key={key}>
									<rect
										// On the middle of a pixel a line is as thin as it can be.
										x={x + 0.5}
										y={row.top + 0.5}
										width={end - x - 1}
										height={row.height - 1}
										rx={3}
										className={cn(
											element === under ? "fill-fill-hover" : "fill-fill",
											"forced-colors:fill-[Canvas]",
											isCrossing ? "stroke-quiet" : "stroke-outline",
										)}
										strokeDasharray={isCrossing ? "3 2" : undefined}
									/>
									{right - left > element.name.length * 6.5 + 6 && (
										<text
											x={(left + right) / 2}
											y={middle + 4}
											textAnchor="middle"
											className="pointer-events-none fill-quiet text-xs"
										>
											{element.name}
										</text>
									)}
								</g>
							);
						})
					: [],
			)}
		</g>
	);
});

/**
 * Bars that stand on zero. The line there is over them, and is drawn where every base was measured: where it is broken, a value is
 * missing. Where several bases share a column it is as high as their mean, and the highest of them is a fainter one behind it.
 */
export const Values = memo(function Values({
	track,
	columns,
	painted,
	row,
}: {
	track: Track;
	columns: readonly Column[];
	/** The colours of the bases, where it is this track that they are painted by. */
	painted?: readonly Painted[];
	row: Row;
}) {
	const [least, most] = endsOf(track);
	/** Of a scale that does not reach zero the end that is next to it. */
	const zero = Math.min(Math.max(least, 0), most);
	const bottom = row.top + row.height;
	/** The line is a pixel high. */
	const ground = Math.round(
		row.top + ((most - zero) / (most - least || 1)) * (row.height - 1),
	);
	const barOf = (value: number) => {
		if (value === zero || value < least) return { y: ground, height: 0 };
		const isUp = value > zero;
		const share = isUp
			? (value - zero) / (most - zero || 1)
			: (zero - value) / (zero - least || 1);
		const room = isUp ? ground - row.top : bottom - ground - 1;
		// What is not nothing is seen, however little it is.
		const height = Math.max(1, Math.min(1, share) * room);
		return { y: isUp ? ground - height : ground + 1, height };
	};
	const all = columns.flatMap((column) => {
		const peak = peakOf(track, column);
		return peak ? [{ ...column, peak }] : [];
	});
	const fillOf = ({ position }: { position: number }) =>
		painted?.[position - 1]?.fill ?? "var(--outline)";
	return (
		<g data-slot="values-row" data-track={track.name}>
			<g data-slot="peaks" fillOpacity={0.45}>
				{pathsBy(
					all
						.filter(({ from, to }) => to > from)
						// In no colour: a faint one of the scale would be another value.
						.map(({ x, width, peak }) => ({
							x,
							width,
							fill: "var(--outline)",
							...barOf(peak.value),
						})),
				)}
			</g>
			<g data-slot="bars">
				{pathsBy(
					all.map(({ x, width, peak }) => ({
						x,
						width,
						fill: fillOf(peak),
						...barOf(peak.mean),
					})),
				)}
			</g>
			<g data-slot="lines">
				{pathsBy(
					all.flatMap(({ from, to, x, width, next, peak }) => {
						const { y, height } = barOf(peak.value);
						const line = { x, width, height: 1, fill: "var(--outline)" };
						return [
							// Without a gap where the next one has a value too.
							...(peak.isWhole
								? [{ ...line, y: ground, width: next - x }]
								: []),
							// A low value is faint in most scales, and so is what stands behind a mean: how high it is can be seen all the same.
							...(height > 0 && (to > from || (painted && width > 3))
								? [{ ...line, y: y > ground ? y + height : y - 1 }]
								: []),
							// It goes on beyond the end of the scale.
							...(peak.value > most
								? [{ ...line, y: row.top - 3, fill: fillOf(peak) }]
								: []),
							...(peak.value < least ? [{ ...line, y: bottom + 2 }] : []),
						];
					}),
				)}
			</g>
		</g>
	);
});

/** So many characters there is room for beside a row. */
const LONG = 6;
/** As much of a value as there is room for beside its row; the line at the foot has all of it. */
function shortText(value: number) {
	const text = valueText(value);
	if (text.length <= LONG) return text;
	const ways = [
		...[5, 4, 3, 2].map((digits) =>
			valueText(Number(value.toPrecision(digits))),
		),
		// Of two that say the same it is the shorter one.
		...[0, 1, 2].map((digits) =>
			value.toExponential(digits).replace(/-/g, "−").replace("+", ""),
		),
	].filter((way) => way.length <= LONG);
	const offBy = (way: string) =>
		Math.abs(Number(way.replace(/−/g, "-")) - value);
	return ways.reduce((best, way) => (offBy(way) < offBy(best) ? way : best));
}
/** Whether the row has all of it. */
export const isShort = (value: number | undefined) =>
	value === undefined || valueText(value).length <= LONG;
/** Of "Feature 1462" the end is what tells it from the others. */
const NUMBERED = /^(.*\s)(\S*\d\S*)$/;
/** Left of its bars: the name of a track, and the ends of its scale, each where it is; that a scale begins with nothing its line says. Of the bases that the person is on their value is there. */
export function Name({
	track,
	isColour,
	told,
	isOn,
	style,
	onColour,
}: {
	track: Track;
	isColour: boolean;
	/** Of the base that the person is on, or the mean of those that are selected. */
	told?: { value?: number };
	/** The person is in this row. */
	isOn: boolean;
	style: Row;
	onColour: () => void;
}) {
	const [least, most] = endsOf(track);
	const [, name, number] =
		(style.height < TWO_LINES && NUMBERED.exec(track.name)) || [];
	return (
		<div
			className="absolute inset-x-0 flex items-center justify-between gap-1.5"
			style={style}
		>
			<button
				type="button"
				// The keys have the menu of the colours.
				tabIndex={-1}
				aria-label={track.name}
				aria-pressed={isColour}
				title={track.name}
				// They stay with whoever has them.
				onMouseDown={(event) => event.preventDefault()}
				onClick={onColour}
				className="-mx-1 flex min-w-0 rounded-md px-1 text-left leading-4 hover:bg-fill aria-pressed:text-chalk"
			>
				{number ? (
					<>
						<span className="truncate whitespace-pre">{name}</span>
						<span className="shrink-0">{number}</span>
					</>
				) : (
					<span
						className={cn(
							"wrap-anywhere",
							style.height < TWO_LINES ? "line-clamp-1" : "line-clamp-2",
						)}
					>
						{track.name}
					</span>
				)}
			</button>
			<p
				data-slot="track-values"
				aria-hidden
				className="flex h-full shrink-0 flex-col items-end justify-between leading-none tabular-nums"
			>
				{told ? (
					<b className={cn("my-auto font-normal", isOn && "text-chalk")}>
						{told.value === undefined ? "–" : shortText(told.value)}
					</b>
				) : (
					<>
						<span className="-mt-1.5">{shortText(most)}</span>
						{least !== 0 && <span className="-mb-1.5">{shortText(least)}</span>}
					</>
				)}
			</p>
		</div>
	);
}

/** A run that is selected, round all rows. */
export function Run({
	range: [from, to],
	view,
	top,
	height,
}: {
	range: Range;
	view: Along;
	top: number;
	height: number;
}) {
	const x = leftOf(view, from);
	const width = (to - from + 1) * view.cell;
	// Too narrow for an outline it is a band, with a mark over it.
	if (width < 6)
		return (
			<g>
				<rect
					x={x}
					y={top}
					width={Math.max(width, 2)}
					height={height}
					className="fill-chalk/25"
				/>
				<rect
					x={x - 1}
					y={top}
					width={Math.max(width, 2) + 2}
					height={2}
					className="fill-chalk"
				/>
			</g>
		);
	const isClose = view.cell < 14;
	const box = { y: top, height, rx: isClose ? 3 : 4 };
	return (
		<g fill="none">
			{/* Where the letters stand close to each other it would cover some of the next one. */}
			{!isClose && (
				<rect
					{...box}
					x={x - 1.5}
					width={width + 2}
					stroke="var(--ground)"
					strokeWidth={4}
				/>
			)}
			<rect
				{...box}
				x={isClose ? x - 0.5 : x - 1.5}
				width={isClose ? width : width + 2}
				stroke="var(--chalk)"
				strokeWidth={isClose ? 1.5 : 2}
			/>
		</g>
	);
}

/** Four corners round the place where the keyboard is: a closed line is always a selection. */
export function Corners({
	x,
	y,
	width,
	height,
}: {
	x: number;
	y: number;
	width: number;
	height: number;
}) {
	const arm = Math.min(5, width / 3);
	const d = [
		[x, y, 1, 1],
		[x + width, y, -1, 1],
		[x, y + height, 1, -1],
		[x + width, y + height, -1, -1],
	]
		.map(
			([left, top, right, down]) =>
				`M${left + right * arm} ${top}H${left}V${top + down * arm}`,
		)
		.join("");
	return (
		<g data-slot="tracks-cursor" className="pointer-events-none" fill="none">
			<path
				d={d}
				stroke="var(--ground)"
				strokeWidth="4"
				strokeLinecap="square"
			/>
			<path d={d} stroke="var(--chalk)" strokeWidth="2" />
		</g>
	);
}
