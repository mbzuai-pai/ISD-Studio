// The sign on the bases of a drawing that a structure file has as other ones, or could not be matched to: the same triangle as before the
// notes on that file, which say it in words (docs/design/workspace-interaction.md, section 13, "What the model lacks").
import { memo } from "react";
import type { Point } from "./layout";

/** What a model tells of the bases of the record. */
export type Marks = {
	/** They may be other bases than the record says. */
	toCheck: readonly number[];
	/** The model has none of them. */
	missing: readonly number[];
};
export const NO_MARKS: Marks = { toCheck: [], missing: [] };

const sizeAt = (unit: number) => Math.min(6, Math.max(2.2, unit * 0.2));
/** Where the sign of a base stands, from the middle of it, in pixels. */
const besideAt = (unit: number, radius: number, isLine = false) =>
	isLine ? [0.3 * unit, radius * 0.9] : [radius * 0.75, -radius * 0.75];
/** Whether so far from the middle of a base its sign is: it belongs to that base, also where it stands out of it. */
export const isOnSign = (
	{ x, y }: Point,
	unit: number,
	radius: number,
	isLine?: boolean,
) => {
	const [right, down] = besideAt(unit, radius, isLine);
	return Math.hypot(x - right, y - down) <= 1.3 * sizeAt(unit) + 1;
};

/** On the edge of each base, always on the same side: over a line of them there are arcs, so there it is below. */
export const Marked = memo(function Marked({
	positions,
	bases,
	unit,
	radius,
	isLine,
}: {
	positions: readonly number[];
	bases: readonly Point[];
	unit: number;
	radius: number;
	isLine?: boolean;
}) {
	/** In a tiny drawing they are still to be seen, as specks. */
	const size = sizeAt(unit);
	const [right, down] = besideAt(unit, radius, isLine);
	return (
		<path
			aria-hidden
			data-slot="to-check"
			data-of={positions.join(" ")}
			d={positions
				.map((position) => {
					const { x, y } = bases[position - 1];
					return `M${x * unit + right} ${y * unit + down - 1.1 * size}l${1.1 * size} ${1.95 * size}h${-2.2 * size}Z`;
				})
				.join("")}
			className="pointer-events-none fill-warning stroke-(--ground) [paint-order:stroke] [stroke-linejoin:round] forced-colors:fill-[CanvasText]"
			strokeWidth={Math.min(3, size)}
		/>
	);
});
