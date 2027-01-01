import { cn } from "@/lib/utils";
import type { Span } from "./blocks";
import type { Sides } from "./Cell";

/** It ends so far beyond the pane where the block goes on there. */
const BEYOND = 8;

/** The line round a block. It has no side where the block goes on beyond what is seen. */
export function Round({
	span: { top, foot, left, right },
	rows: [from, to],
	along,
	stays,
	sides,
	inSight,
}: {
	span: Span;
	/** The rows in sight, and where some of them lie. */
	rows: readonly [number, number];
	along: (from: number, to: number) => { top: number; height: number };
	/** The first column stays where it is, over the others. */
	stays: boolean;
	sides: (column: number) => Sides;
	inSight: readonly number[];
}) {
	if (top > to || foot < from) return null;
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
					...along(Math.max(top, from - 1), Math.min(foot, to + 1)),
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
