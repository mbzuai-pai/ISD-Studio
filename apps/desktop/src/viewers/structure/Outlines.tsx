// The marks on a planar drawing: the person's selection, what an agent pointed at, and the position cursor (design system,
// section 5.3). They are drawn in pixels, whatever the size of the drawing.
import { memo } from "react";
import type { Range } from "./elements";
import type { Point } from "./layout";

const n = (value: number) => value.toFixed(1);
const pathOf = (points: readonly Point[]) =>
	points.map(({ x, y }, i) => `${i ? "L" : "M"}${n(x)} ${n(y)}`).join("");

type Layer = { d: string; width: number; colour: string; dashed?: boolean };
/**
 * An outline round each run of neighbours: a line of 2 px between two casings of 1 px in the ground, over a band that is as wide as
 * the bases. It is drawn as strokes along the chain, the widest first, and all runs of one width before the next: so runs that
 * touch are inside one outline, and it never lies over a base.
 */
function layersOf(
	runs: readonly (readonly Point[])[],
	radius: number,
	colour: string,
	dashed: boolean,
	out: number,
): Layer[] {
	const inside = 2 * (radius + 2 + out);
	// A single base has no length to draw along: a line of no length with round ends is a disk.
	const d = runs.map((run) => pathOf(run.length > 1 ? run : [...run, ...run]));
	const layer = (more: number, colour: string, dashed = false): Layer => ({
		d: d.join(""),
		width: inside + more,
		colour,
		dashed,
	});
	return [
		layer(8, "var(--ground)"),
		layer(6, colour, dashed),
		layer(2, "var(--ground)"),
	];
}
const Layers = ({ layers }: { layers: Layer[] }) =>
	layers.map(({ d, width, colour, dashed }) => (
		<path
			key={width}
			d={d}
			fill="none"
			stroke={colour}
			strokeWidth={width}
			strokeLinejoin="round"
			strokeLinecap={dashed ? "butt" : "round"}
			strokeDasharray={dashed ? "4 4" : undefined}
		/>
	));

/** The points of each run, at this size of the drawing. */
const runsOf = (
	ranges: readonly Range[],
	bases: readonly Point[],
	unit: number,
) =>
	ranges.map(([from, to]) =>
		bases.slice(from - 1, to).map(({ x, y }) => ({ x: x * unit, y: y * unit })),
	);

export const Selected = memo(function Selected({
	ranges,
	bases,
	unit,
	radius,
}: {
	ranges: readonly Range[];
	bases: readonly Point[];
	unit: number;
	radius: number;
}) {
	return (
		<g data-slot="drawing-selection">
			<Layers
				layers={layersOf(
					runsOf(ranges, bases, unit),
					radius,
					"var(--chalk)",
					false,
					0,
				)}
			/>
		</g>
	);
});

/** Where a loop is what a click would take: a wash behind its bases, where the selection will have a line round them. */
export const Taken = ({
	name,
	ranges,
	bases,
	unit,
	radius,
}: {
	name: string;
	ranges: readonly Range[];
	bases: readonly Point[];
	unit: number;
	radius: number;
}) => (
	<g
		data-slot="drawing-outline"
		data-name={name}
		className="pointer-events-none fill-none stroke-chalk/18 forced-colors:stroke-[Highlight]"
		strokeLinecap="round"
		strokeLinejoin="round"
	>
		<path
			d={runsOf(ranges, bases, unit)
				.map((run) => pathOf(run.length > 1 ? run : [...run, ...run]))
				.join("")}
			strokeWidth={2 * (radius + 5)}
		/>
	</g>
);

/** A thin ring round the base that the pointer is on in any view, and a quieter one round each that a selected molecule touches. */
export const Pointed = ({
	at,
	radius,
	isQuiet = false,
}: {
	at: Point;
	radius: number;
	isQuiet?: boolean;
}) => (
	<g
		data-slot={isQuiet ? "touched" : "pointed"}
		className="pointer-events-none fill-none"
	>
		<circle
			cx={at.x}
			cy={at.y}
			r={radius}
			stroke="var(--ground)"
			strokeWidth="4"
		/>
		<circle
			cx={at.x}
			cy={at.y}
			r={radius}
			stroke={isQuiet ? "var(--quiet)" : "var(--chalk)"}
			strokeWidth="1.5"
		/>
	</g>
);

/** Four short arcs round a base, or two corners at either end of a run: a closed line is always a selection. */
export const Cursor = memo(function Cursor({
	at,
	bases,
	unit,
	radius,
	isOutside = false,
}: {
	at: Range;
	bases: readonly Point[];
	unit: number;
	radius: number;
	/** This base alone is selected: the arcs stand round that line, and not on it. */
	isOutside?: boolean;
}) {
	const [points] = runsOf([at], bases, unit);
	const [first] = points;
	if (!first) return null;
	const away = radius + (isOutside ? 9.5 : 5);
	let d: string;
	if (points.length === 1)
		d = [45, 135, 225, 315]
			.map((middle) => {
				const on = (degrees: number) => {
					const angle = (degrees * Math.PI) / 180;
					return `${n(first.x + away * Math.cos(angle))} ${n(first.y + away * Math.sin(angle))}`;
				};
				return `M${on(middle - 22)}A${n(away)} ${n(away)} 0 0 1 ${on(middle + 22)}`;
			})
			.join("");
	else {
		const last = points[points.length - 1];
		d = [
			[first, points[1]],
			[last, points[points.length - 2]],
		]
			.flatMap(([end, next]) => {
				const length = Math.hypot(next.x - end.x, next.y - end.y) || 1;
				const [x, y] = [(next.x - end.x) / length, (next.y - end.y) / length];
				/** So far along the run from its end, and so far beside it. */
				const on = (along: number, beside: number) =>
					`${n(end.x + x * along - y * beside)} ${n(end.y + y * along + x * beside)}`;
				return [away, -away].map(
					(side) =>
						`M${on(8 - away, side)}L${on(-away, side)}L${on(-away, side - Math.sign(side) * 8)}`,
				);
			})
			.join("");
	}
	return (
		<g data-slot="drawing-cursor" fill="none">
			<path
				d={d}
				stroke="var(--ground)"
				strokeWidth="4"
				strokeLinecap="square"
			/>
			<path d={d} stroke="var(--chalk)" strokeWidth="2" />
		</g>
	);
});
