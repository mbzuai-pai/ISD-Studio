// What is drawn in the rows of the tracks' view: numbers, letters, stems and loops, bars, and what stands at their left.
import { memo } from "react";
import { cn } from "@/lib/utils";
import type { StructureElement } from "../structure/elements";
import { endsOf, type Painted, type Track, valueAt } from "../structure/paint";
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
	/** Without names. */
	isSmall?: boolean;
}) {
	const middle = row.top + row.height / 2;
	return (
		<g data-slot="parts-row">
			<line
				x1={Math.max(0, leftOf(view, 1))}
				x2={Math.min(room.width, leftOf(view, room.length + 1) - 1)}
				y1={middle}
				y2={middle}
				className="stroke-outline"
			/>
			{list.flatMap((element) =>
				"pairs" in element
					? element.ranges.map(([from, to]) => {
							const x = leftOf(view, from);
							const width = (to - from + 1) * view.cell - 1;
							if (x + width < 0 || x > room.width) return null;
							const isCrossing = element.kind === "pseudoknot";
							/** The middle of what is seen of it. */
							const [left, right] = [
								Math.max(x, 0),
								Math.min(x + width, room.width),
							];
							return (
								<g key={`${element.name} ${from}`}>
									<rect
										x={x}
										y={row.top}
										width={Math.max(width, 1)}
										height={row.height}
										rx={Math.min(3, width / 2)}
										className={cn(
											element === under ? "fill-fill-hover" : "fill-fill",
											isCrossing ? "stroke-quiet" : "stroke-outline",
										)}
										strokeDasharray={isCrossing ? "3 2" : undefined}
									/>
									{!isSmall && right - left > element.name.length * 6.5 + 6 && (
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

/** Bars that stand on zero. The line there is drawn where every base was measured: where it is broken, a value is missing. */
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
	const shareOf = (value: number) => (value - least) / (most - least || 1);
	const yOf = (share: number) =>
		row.top + row.height * (1 - Math.min(1, Math.max(0, share)));
	const zero = yOf(shareOf(Math.max(least, 0)));
	return (
		<g data-slot="values-row" data-track={track.name}>
			{pathsBy(
				columns.flatMap(({ from, to, x, width, next }) => {
					const peak = peakOf(track, { from, to });
					if (!peak) return [];
					const share = shareOf(peak.value);
					const y = yOf(share);
					const fill = painted?.[peak.position - 1]?.fill ?? "var(--quiet)";
					const line = { x, width, height: 1 };
					return [
						...(peak.isWhole
							? [
									{
										...line,
										y: Math.min(zero, row.top + row.height - 1),
										// Without a gap where the next one has a value too.
										width: next - x,
										fill: "var(--outline)",
									},
								]
							: []),
						{
							x,
							width,
							fill,
							y: Math.min(y, zero),
							height: Math.abs(zero - y),
						},
						// A low value is faint in most scales: how high it is can be seen all the same.
						...(painted && width > 3 && Math.abs(zero - y) >= 2
							? [
									{
										...line,
										y: y > zero ? y : y - 1,
										fill: "var(--outline)",
									},
								]
							: []),
						// It goes on beyond the end of the scale.
						...(share > 1 ? [{ ...line, y: row.top - 3, fill }] : []),
						...(share < 0
							? [{ ...line, y: row.top + row.height + 2, fill }]
							: []),
					];
				}),
			)}
		</g>
	);
});

/** As much of a value as there is room for beside its row; the line at the foot has all of it. */
function shortText(value: number) {
	const text = valueText(value);
	if (text.length <= 6) return text;
	const short = valueText(Number(value.toPrecision(3)));
	return short.length <= 6
		? short
		: value.toExponential(0).replace(/-/g, "−").replace("+", "");
}
/** Left of its bars: the name of a track, and the ends of its scale. Of the base that the person is on its value is there. */
export function Name({
	track,
	isColour,
	position,
	style,
	onColour,
}: {
	track: Track;
	isColour: boolean;
	/** The base that the person is on. */
	position?: number;
	style: Row;
	onColour: () => void;
}) {
	const [least, most] = endsOf(track);
	const value = position && valueAt(track, position);
	return (
		<div className="absolute inset-x-0 flex items-center gap-2" style={style}>
			<button
				type="button"
				// The keys have the menu of the colours.
				tabIndex={-1}
				aria-pressed={isColour}
				title={track.name}
				// They stay with whoever has them.
				onMouseDown={(event) => event.preventDefault()}
				onClick={onColour}
				className="min-w-0 flex-1 text-left leading-4 hover:text-chalk aria-pressed:text-chalk"
			>
				<span
					className={style.height < TWO_LINES ? "line-clamp-1" : "line-clamp-2"}
				>
					{track.name}
				</span>
			</button>
			<p
				data-slot="track-values"
				aria-hidden
				className="flex h-full min-w-11 shrink-0 flex-col items-end justify-between leading-none tabular-nums"
			>
				{position ? (
					<b className="my-auto font-normal text-chalk">
						{value === undefined ? "–" : shortText(value)}
					</b>
				) : (
					<>
						<span>{shortText(most)}</span>
						<span>{shortText(least)}</span>
					</>
				)}
			</p>
		</div>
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
