// The lines of pairs that a planar drawing cannot show side by side: pseudoknots and kissing loops
// (docs/design/workspace-interaction.md, section 13).
import { Cells } from "./cells";
import type { HelixElement, StructureElements } from "./elements";
import type { Layout, Point } from "./layout";
import { RADIUS } from "./view";

/** From one base to the other, with the two points that bend the line. */
export type Curve = readonly [Point, Point, Point, Point];

const STEPS = 24;
export const pointOn = ([a, b, c, d]: Curve, share: number): Point => {
	const rest = 1 - share;
	const of = (axis: "x" | "y") =>
		rest ** 3 * a[axis] +
		3 * rest ** 2 * share * b[axis] +
		3 * rest * share ** 2 * c[axis] +
		share ** 3 * d[axis];
	return { x: of("x"), y: of("y") };
};

/** How far this point is from the line; only as near as `reach` for certain. */
export function awayFrom(curve: Curve, at: Point, reach: number): number {
	const isBeside = (axis: "x" | "y") =>
		curve.every((one) => one[axis] < at[axis] - reach) ||
		curve.every((one) => one[axis] > at[axis] + reach);
	if (isBeside("x") || isBeside("y")) return Infinity;
	const away = (share: number) => {
		const { x, y } = pointOn(curve, share);
		return Math.hypot(x - at.x, y - at.y);
	};
	// The nearest of some points of it, and then nearer and nearer.
	let best = 0;
	for (let step = 1; step <= 2 * STEPS; step++)
		if (away(step / (2 * STEPS)) < away(best)) best = step / (2 * STEPS);
	for (let by = 1 / (4 * STEPS); by > 1e-6; by /= 2)
		for (const share of [Math.max(0, best - by), Math.min(1, best + by)])
			if (away(share) < away(best)) best = share;
	return away(best);
}

/**
 * How a line goes: out of both strands, each to one side of the chain and this share of its length far, the next one of the helix a
 * little further or less far; or over everything between them.
 */
type Way =
	| { first: number; second: number; bend: number; fan: number }
	| { side: number; above: number; slant: number; order: number; wide: number };
const WAYS: readonly Way[] = [
	{ first: 1, second: 1, bend: 0, fan: 0 },
	...[0.15].flatMap((bend) =>
		[1, -1].flatMap((first) =>
			[1, -1].flatMap((second) =>
				[1, -1].map((fan) => ({ first, second, bend, fan })),
			),
		),
	),
	...[1, -1].flatMap((side) =>
		[1.2, 2.5, 5].flatMap((above) =>
			[0, 0.5, 1].flatMap((slant) =>
				[1, -1].flatMap((order) =>
					[0.5, 2, 4].map((wide) => ({ side, above, slant, order, wide })),
				),
			),
		),
	),
];
/** No line goes further out than this before it turns. */
const FURTHEST = 10;
/** From one line to the next at the top of an arch, and nearer than what two of them are hard to tell apart. */
const LANE = 0.7;
const APART = 0.45;

/**
 * All pairs of one helix go the same way, so that they lie side by side and each is seen to reach its base. The way is the one that
 * passes the fewest bases, keeps the lines apart, stays near the drawing and is short.
 */
export function crossingLines(
	{ pairs }: Pick<HelixElement, "pairs">,
	{ bases, outward, box }: Pick<Layout, "bases" | "outward" | "box">,
	chain = cellsOf(bases),
): readonly Curve[] {
	const ends = pairs.map(([i, j]) => ({
		a: bases[i - 1],
		b: bases[j - 1],
		p: outward[i - 1],
		q: outward[j - 1],
	}));
	/** Along the middle of the helix, from one strand to the other. */
	const along = ends.reduce(
		(sum, { a, b }) => ({ x: sum.x + b.x - a.x, y: sum.y + b.y - a.y }),
		{ x: 0, y: 0 },
	);
	const far = Math.hypot(along.x, along.y) || 1;
	const curvesOf = (way: Way): Curve[] => {
		if ("bend" in way)
			return ends.map(({ a, b, p, q }, k) => {
				const reach =
					Math.min(way.bend * Math.hypot(b.x - a.x, b.y - a.y), FURTHEST) +
					(way.fan === 0 ? 0 : LANE * (way.fan > 0 ? k : ends.length - 1 - k));
				return [
					a,
					moved(a, p, way.first * reach),
					moved(b, q, way.second * reach),
					b,
				];
			});
		const up = {
			x: (along.y / far) * way.side,
			y: (-along.x / far) * way.side,
		};
		const heightOf = ({ x, y }: Point) => x * up.x + y * up.y;
		const top = Math.max(
			...ends.flatMap(({ a, b }) => [heightOf(a), heightOf(b)]),
		);
		return ends.map(({ a, b }, k) => {
			const lane = (way.order > 0 ? k : ends.length - 1 - k) * LANE;
			const height = top + way.above + lane;
			// Halfway a curve is at an eighth of either end and three eighths of either of the points that bend it.
			const bends = (height - (heightOf(a) + heightOf(b)) / 8) / 0.75;
			// All leave at one slant, away from the other strand: so the outer ones are clear of the bases of the inner ones.
			const over = (from: Point, away: number) => {
				const rise = bends - heightOf(from);
				const out = (away * (way.slant * rise + way.wide * lane)) / far;
				return {
					x: from.x + up.x * rise + along.x * out,
					y: from.y + up.y * rise + along.y * out,
				};
			};
			return [a, over(a, -1), over(b, 1), b];
		});
	};
	const costOf = (curves: readonly Curve[]) => {
		let cost = 0;
		let outside = 0;
		const drawn = curves.map((curve) =>
			Array.from({ length: STEPS + 1 }, (_, i) => pointOn(curve, i / STEPS)),
		);
		drawn.forEach((points, k) => {
			const passed = new Set<number>();
			let length = 0;
			points.forEach((at, i) => {
				const from = points[i - 1];
				if (from) length += Math.hypot(at.x - from.x, at.y - from.y);
				chain.some({ ...at, width: 0, height: 0 }, RADIUS, (index) => {
					const { x, y } = bases[index];
					if (Math.hypot(x - at.x, y - at.y) < RADIUS + 0.1)
						passed.add(index + 1);
					return false;
				});
				outside = Math.max(
					outside,
					box.x - at.x,
					at.x - box.x - box.width,
					box.y - at.y,
					at.y - box.y - box.height,
				);
				const next = drawn[k + 1];
				if (!next || !from) return;
				if (next.some((to, n) => n > 0 && meet(from, at, next[n - 1], to)))
					cost += 3;
				// Near their ends all lines are as near to each other as the bases are.
				else if (
					i > STEPS / 8 &&
					i < (STEPS * 7) / 8 &&
					next.some((one) => Math.hypot(one.x - at.x, one.y - at.y) < APART)
				)
					cost += 0.5;
			});
			for (const own of pairs[k]) passed.delete(own);
			const { a, b } = ends[k];
			cost +=
				2 * passed.size + length / (Math.hypot(b.x - a.x, b.y - a.y) || 1);
		});
		return cost + outside / 3;
	};
	let best: { cost: number; curves: Curve[] } | undefined;
	for (const way of WAYS) {
		const curves = curvesOf(way);
		const cost = costOf(curves);
		if (!best || cost < best.cost) best = { cost, curves };
	}
	return best?.curves ?? [];
}

/** Whether the way from `a` to `b` crosses that from `c` to `d`. */
const meet = (a: Point, b: Point, c: Point, d: Point) => {
	const side = (p: Point, q: Point, r: Point) =>
		(q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
	return side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;
};
const moved = (from: Point, towards: Point, by: number): Point => ({
	x: from.x + towards.x * by,
	y: from.y + towards.y * by,
});
function cellsOf(bases: readonly Point[]) {
	const chain = new Cells(2);
	bases.forEach(({ x, y }, index) => {
		chain.put(index, { x, y, width: 0, height: 0 });
	});
	return chain;
}

/** The part of a line between its two bases, from edge to edge, as points. */
export function betweenBases(curve: Curve): readonly Point[] {
	const steps = 4 * STEPS;
	/** How far along it leaves the base at this end: first by steps, then between the last two of them. */
	const edgeFrom = (end: 0 | 1) => {
		const base = curve[end * 3];
		const at = (share: number) => Math.abs(end - share);
		const isIn = (share: number) => {
			const { x, y } = pointOn(curve, at(share));
			return Math.hypot(x - base.x, y - base.y) <= RADIUS + 0.08;
		};
		let step = 1;
		while (step < steps / 2 && isIn(step / steps)) step++;
		let [inside, outside] = [(step - 1) / steps, step / steps];
		for (let i = 0; i < 8; i++) {
			const middle = (inside + outside) / 2;
			if (isIn(middle)) inside = middle;
			else outside = middle;
		}
		return at(outside);
	};
	const [from, to] = [edgeFrom(0), edgeFrom(1)];
	return Array.from({ length: steps + 1 }, (_, i) =>
		pointOn(curve, from + ((to - from) * i) / steps),
	);
}

/**
 * A layout with the lines of its pairs, by part and in the order of its pairs: those of its pseudoknots, and in an arc diagram those
 * of the stems too. The pairs of a stem without lines are straight. All of them are inside the box.
 */
export type Drawn = Layout & {
	lines: readonly (readonly Curve[])[];
	/** The sequence is one straight line. */
	isLine?: boolean;
};
export function drawnOf(
	{ list }: Pick<StructureElements, "list">,
	layout: Layout,
): Drawn {
	const chain = cellsOf(layout.bases);
	const lines = list.map((element) =>
		element.kind === "pseudoknot" ? crossingLines(element, layout, chain) : [],
	);
	const { x, y, width, height } = layout.box;
	const box = { left: x, top: y, right: x + width, bottom: y + height };
	for (const curve of lines.flat())
		for (let step = 0; step <= STEPS; step++) {
			const at = pointOn(curve, step / STEPS);
			box.left = Math.min(box.left, at.x);
			box.top = Math.min(box.top, at.y);
			box.right = Math.max(box.right, at.x);
			box.bottom = Math.max(box.bottom, at.y);
		}
	return {
		...layout,
		lines,
		box: {
			x: box.left,
			y: box.top,
			width: box.right - box.left,
			height: box.bottom - box.top,
		},
	};
}
