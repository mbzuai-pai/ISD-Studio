// Where each base stands in a planar drawing of a secondary structure, and the outline of each of its parts
// (docs/design/workspace-interaction.md, section 13, "2D" and "Small targets"). Pure, as elements.ts.
//
// Units: the pairs of a stem stand 1 apart and its strands 1.6 apart. y grows downwards, as on a screen. The outer part is
// the line y = 0, 5′ at the left; stems stand up from it, and from 5′ to 3′ the chain runs clockwise round the drawing.
//
// The drawing is a tree. Each stem, with the loop that it closes and all that hangs on that loop, is laid out on its own, with
// its outer pair at the origin and pointing up, and is then turned onto the loop below. So the stems are laid out from the
// last to the first, and each loop only has to find angles and a size at which the finished parts on it do not meet. For the
// same reason what hangs on a stem does not reach down past the stem's foot: the outer stems stay above the line, and a
// branch cannot curl round into what it grows from.
//
// Neighbours of the chain are at most 1.75 apart, except where nothing closer keeps the drawing free of overlaps:
// 1. Stems that follow each other on a loop with no unpaired base between them move apart as the loop grows.
// 2. A loop with several stems that cannot make room within that limit stretches its runs, as evenly as clears the stems.
//    Big branches low above the line can still leave a straight run of many units.
// 3. A bulge or an internal loop that no size clears is drawn out, so that the stem after it moves away.
// 4. The line is as long as the outer stems need side by side.

import type {
	HelixElement,
	Pair,
	StructureElement,
	StructureElements,
} from "./elements";

export type Point = { x: number; y: number };

export type ElementShape = {
	element: StructureElement;
	/**
	 * Closed polygons (the last point joins the first) about half a unit outside its bases. A pseudoknot has one for each
	 * strand, everything else has one. Those of a stem and of a loop that it touches overlap around their common pair.
	 */
	outlines: readonly (readonly Point[])[];
	label: Point;
	/** Where its name begins to look for its place. Left out where that is the middle of its bases. */
	stands?: Point;
};

export type Layout = {
	/** By position - 1, as `outward` is. */
	bases: readonly Point[];
	/** A unit vector for each base, away from the drawing around it. */
	outward: readonly Point[];
	/** Around the bases, not the outlines or the labels. */
	box: { x: number; y: number; width: number; height: number };
	/** In the order of `elements.list`. */
	parts: readonly ElementShape[];
};

/** Between the two strands of a stem. */
const STRAND = 1.6;
/** Between unpaired neighbours, and the least and the most to which a loop's spacing is stretched. */
const STEP = 1;
const TIGHT = 0.9;
const FAR = 1.75;
/** Between parts that do not touch; between two stems on one loop it may be as little as between their bases there. */
const CLEAR = 0.95;
const BESIDE = 0.8;
/** Between two loops that stand side by side: any closer and they read as one. Less on the line, to keep its steps short. */
const LOOPS = 1.5;
const LOOPS_ON_LINE = 1.2;
/** How far in front of a stem's outer pair everything on it stays. */
const MARGIN = 0.55;
/** The same for an outer stem, beside which the line passes. */
const OVER_LINE = 0.82;
const SAG = 0.15;
/** The least between two bases that are not neighbours, and between a base and an outline that it is not part of. */
const APART = 0.85;
const OFF = 0.3;
const RIM = 0.5;

const TURN = 2 * Math.PI;
const UP = -Math.PI / 2;
const DOWN = Math.PI / 2;

/** Turned, then moved. */
type Frame = { cos: number; sin: number; x: number; y: number };
/**
 * How far back, towards the line, what stands on a stem may come, as y in that stem's frame: the first pairs of the stems on
 * its loop, which stand on that loop, and all the rest.
 */
type Floor = { first: number; rest: number };
/** A convex polygon and a circle around it. */
type Shape = {
	corners: Point[];
	middle: Point;
	radius: number;
	isLoop: boolean;
};
type Placed = { position: number; at: Point; outward: Point };
/** The loop that a stem closes, in that stem's frame. */
type Loop = {
	shape: Shape | null;
	bases: Placed[];
	label: Point;
	/** Where the stems that leave it stand, in the order of the chain. */
	frames: Frame[];
};
/** A stem with all that hangs on it, and a circle around all of it. */
type Node = {
	stem: Shape;
	loop: Shape | null;
	kids: { node: Node; frame: Frame }[];
	bases: Placed[];
	label: Point;
	middle: Point;
	radius: number;
	/** How far above the line this stem stands if it is an outer one. */
	rise: number;
};

const UNMOVED: Frame = { cos: 1, sin: 0, x: 0, y: 0 };

const frameOf = (angle: number, x: number, y: number): Frame => ({
	cos: Math.cos(angle),
	sin: Math.sin(angle),
	x,
	y,
});

const turned = ({ cos, sin }: Frame, { x, y }: Point): Point => ({
	x: cos * x - sin * y,
	y: sin * x + cos * y,
});

const moved = (frame: Frame, { x, y }: Point): Point => ({
	x: frame.x + frame.cos * x - frame.sin * y,
	y: frame.y + frame.sin * x + frame.cos * y,
});

/** `inner` first, then `outer`. */
const joined = (outer: Frame, inner: Frame): Frame => ({
	cos: outer.cos * inner.cos - outer.sin * inner.sin,
	sin: outer.sin * inner.cos + outer.cos * inner.sin,
	...moved(outer, inner),
});

const onCircle = (centre: Point, radius: number, angle: number): Point => ({
	x: centre.x + radius * Math.cos(angle),
	y: centre.y + radius * Math.sin(angle),
});

function shapeOf(corners: Point[], isLoop: boolean): Shape {
	const middle = { x: 0, y: 0 };
	for (const corner of corners) {
		middle.x += corner.x / corners.length;
		middle.y += corner.y / corners.length;
	}
	let radius = 0;
	for (const corner of corners)
		radius = Math.max(
			radius,
			Math.hypot(corner.x - middle.x, corner.y - middle.y),
		);
	return { corners, middle, radius, isLoop };
}

// --- Whether two things come too close ---

/** The gap between the two along the normals of the edges of `a`: a lower bound of their distance, negative if they cross. */
function gapAlong(a: Point[], b: Point[]): number {
	let widest = Number.NEGATIVE_INFINITY;
	for (let index = 0; index < a.length; index++) {
		const from = a[index];
		const to = a[(index + 1) % a.length];
		const length = Math.hypot(to.x - from.x, to.y - from.y);
		if (length < 1e-9) continue;
		const x = (from.y - to.y) / length;
		const y = (to.x - from.x) / length;
		let lowA = Number.POSITIVE_INFINITY;
		let highA = Number.NEGATIVE_INFINITY;
		for (const corner of a) {
			const along = corner.x * x + corner.y * y;
			lowA = Math.min(lowA, along);
			highA = Math.max(highA, along);
		}
		let lowB = Number.POSITIVE_INFINITY;
		let highB = Number.NEGATIVE_INFINITY;
		for (const corner of b) {
			const along = corner.x * x + corner.y * y;
			lowB = Math.min(lowB, along);
			highB = Math.max(highB, along);
		}
		widest = Math.max(widest, lowB - highA, lowA - highB);
	}
	return widest;
}

function isCornerNear(a: Point[], b: Point[], clear: number): boolean {
	for (let index = 0; index < b.length; index++) {
		const from = b[index];
		const to = b[(index + 1) % b.length];
		const dx = to.x - from.x;
		const dy = to.y - from.y;
		const square = dx * dx + dy * dy || 1;
		for (const corner of a) {
			const along = Math.min(
				1,
				Math.max(
					0,
					((corner.x - from.x) * dx + (corner.y - from.y) * dy) / square,
				),
			);
			const x = corner.x - from.x - along * dx;
			const y = corner.y - from.y - along * dy;
			if (x * x + y * y < clear * clear) return true;
		}
	}
	return false;
}

function isNear(
	a: Shape,
	frameA: Frame,
	b: Shape,
	frameB: Frame,
	wanted: number,
): boolean {
	// The smaller clearances are asked where one grows out of the other, which leaves no room for more.
	const clear =
		a.isLoop && b.isLoop && wanted >= BESIDE ? Math.max(wanted, LOOPS) : wanted;
	const middleA = moved(frameA, a.middle);
	const middleB = moved(frameB, b.middle);
	if (
		Math.hypot(middleA.x - middleB.x, middleA.y - middleB.y) >=
		a.radius + b.radius + clear
	)
		return false;
	const cornersA = a.corners.map((corner) => moved(frameA, corner));
	const cornersB = b.corners.map((corner) => moved(frameB, corner));
	const gap = Math.max(
		gapAlong(cornersA, cornersB),
		gapAlong(cornersB, cornersA),
	);
	if (gap >= clear) return false;
	if (gap <= 0) return true;
	return (
		isCornerNear(cornersA, cornersB, clear) ||
		isCornerNear(cornersB, cornersA, clear)
	);
}

function isShapeNear(
	shape: Shape,
	at: Frame,
	node: Node,
	frame: Frame,
	clear = CLEAR,
): boolean {
	const middle = moved(at, shape.middle);
	const other = moved(frame, node.middle);
	if (
		Math.hypot(middle.x - other.x, middle.y - other.y) >=
		shape.radius + node.radius + Math.max(clear, LOOPS)
	)
		return false;
	return (
		isNear(shape, at, node.stem, frame, clear) ||
		(node.loop !== null && isNear(shape, at, node.loop, frame, clear)) ||
		node.kids.some((kid) =>
			isShapeNear(shape, at, kid.node, joined(frame, kid.frame), clear),
		)
	);
}

/** Whether two subtrees come too close anywhere. The bigger one is taken apart until the circles are clear of each other. */
function isTreeNear(a: Node, frameA: Frame, b: Node, frameB: Frame): boolean {
	const middleA = moved(frameA, a.middle);
	const middleB = moved(frameB, b.middle);
	if (
		Math.hypot(middleA.x - middleB.x, middleA.y - middleB.y) >=
		a.radius + b.radius + LOOPS
	)
		return false;
	if (a.radius < b.radius) return isTreeNear(b, frameB, a, frameA);
	return (
		isShapeNear(a.stem, frameA, b, frameB) ||
		(a.loop !== null && isShapeNear(a.loop, frameA, b, frameB)) ||
		a.kids.some((kid) =>
			isTreeNear(kid.node, joined(frameA, kid.frame), b, frameB),
		)
	);
}

/** Whether a shape comes too close to what a stem carries: its loop and the stems on that. */
function isRestNear(
	node: Node,
	frame: Frame,
	shape: Shape,
	at: Frame,
): boolean {
	return (
		(node.loop !== null && isNear(shape, at, node.loop, frame, CLEAR)) ||
		node.kids.some((kid) =>
			isShapeNear(shape, at, kid.node, joined(frame, kid.frame)),
		)
	);
}

/** As `isTreeNear`, for two stems on one loop, whose first pairs stand side by side there. */
function isBranchNear(a: Node, frameA: Frame, b: Node, frameB: Frame): boolean {
	return (
		isNear(a.stem, frameA, b.stem, frameB, BESIDE) ||
		isRestNear(a, frameA, b.stem, frameB) ||
		isRestNear(b, frameB, a.stem, frameA) ||
		(a.loop !== null && isRestNear(b, frameB, a.loop, frameA)) ||
		a.kids.some((kid) => {
			const at = joined(frameA, kid.frame);
			return (
				(b.loop !== null && isShapeNear(b.loop, frameB, kid.node, at)) ||
				b.kids.some((other) =>
					isTreeNear(kid.node, at, other.node, joined(frameB, other.frame)),
				)
			);
		})
	);
}

/** Whether anything of the subtree stands further down than `limit`. */
function reaches(node: Node, frame: Frame, limit: number): boolean {
	if (moved(frame, node.middle).y + node.radius <= limit) return false;
	const isBelow = (shape: Shape) =>
		shape.corners.some((corner) => moved(frame, corner).y > limit);
	return (
		isBelow(node.stem) ||
		(node.loop !== null && isBelow(node.loop)) ||
		node.kids.some((kid) => reaches(kid.node, joined(frame, kid.frame), limit))
	);
}

/** Whether a point is in the shape or within `clear` of it. */
function isWithin(
	shape: Shape,
	frame: Frame,
	point: Point,
	clear: number,
): boolean {
	const corners = shape.corners.map((corner) => moved(frame, corner));
	let turns = 0;
	for (let index = 0; index < corners.length; index++) {
		const from = corners[index];
		const to = corners[(index + 1) % corners.length];
		turns += Math.sign(
			(to.x - from.x) * (point.y - from.y) -
				(to.y - from.y) * (point.x - from.x),
		);
	}
	return (
		Math.abs(turns) === corners.length || isCornerNear([point], corners, clear)
	);
}

/** Whether a base at `point`, on the loop below, comes too close to anything of the subtree. */
function isBaseNear(node: Node, frame: Frame, point: Point): boolean {
	const middle = moved(frame, node.middle);
	if (Math.hypot(middle.x - point.x, middle.y - point.y) >= node.radius + CLEAR)
		return false;
	return (
		node.bases.some(({ at }) => {
			const { x, y } = moved(frame, at);
			return Math.hypot(x - point.x, y - point.y) < APART;
		}) ||
		isWithin(node.stem, frame, point, OFF) ||
		(node.loop !== null && isWithin(node.loop, frame, point, OFF)) ||
		node.kids.some((kid) =>
			isBaseNear(kid.node, joined(frame, kid.frame), point),
		)
	);
}

/**
 * Whether a branch on a loop comes too close to the stem below that loop or to the loop itself, or reaches back further than
 * the floor allows.
 */
function isOnto(
	kid: Node,
	frame: Frame,
	stem: Shape,
	loop: Loop,
	floor: Floor,
): boolean {
	const shape = loop.shape as Shape;
	// The loop's outline says only that nothing further on the branch is inside it: how close its bases come is asked of the
	// bases. An outline of a big loop is nearly straight, and a branch starts right beside it.
	const isCrowded = loop.bases.some(({ at }) => isBaseNear(kid, frame, at));
	const isBelow = (shape: Shape, limit: number) =>
		shape.corners.some((corner) => moved(frame, corner).y > limit);
	return (
		isCrowded ||
		// A branch's own bulge can stand against a long chord of this loop, which its bases are too far apart to show.
		kid.bases
			.slice(2)
			.some(({ at }) => isWithin(shape, UNMOVED, moved(frame, at), SAG)) ||
		isBelow(kid.stem, floor.first) ||
		(kid.loop !== null && isBelow(kid.loop, floor.rest)) ||
		kid.kids.some((next) => {
			const at = joined(frame, next.frame);
			return (
				reaches(next.node, at, floor.rest) ||
				// Only well inside counts: a branch's own first stems may dip to the level of its foot, which stays level with the
				// outline however big the circle, and no size would make room for them.
				isShapeNear(shape, UNMOVED, next.node, at, -SAG)
			);
		}) ||
		isNear(stem, UNMOVED, kid.stem, frame, BESIDE) ||
		// The branch's own loop may be a small knob that starts right above this stem, as with one bulge after another: its
		// outline may come closer than its bases.
		(kid.loop !== null && isNear(stem, UNMOVED, kid.loop, frame, OFF)) ||
		kid.bases
			.slice(2)
			.some(({ at }) => isWithin(stem, UNMOVED, moved(frame, at), BESIDE)) ||
		kid.kids.some((next) =>
			isShapeNear(stem, UNMOVED, next.node, joined(frame, next.frame)),
		)
	);
}

// --- Loops ---

/** The angle of a chord of a circle. */
const angleOf = (chord: number, radius: number) =>
	2 * Math.asin(Math.min(1, chord / (2 * radius)));

function solved(
	low: number,
	high: number,
	isTooSmall: (at: number) => boolean,
) {
	for (let round = 0; round < 50; round++) {
		const at = (low + high) / 2;
		if (isTooSmall(at)) low = at;
		else high = at;
	}
	return (low + high) / 2;
}

/** The radius at which the chords of `pairs` pairs and `steps` steps between neighbours go once round. */
function radiusOf(pairs: number, steps: number): number {
	const round = (radius: number) =>
		pairs * angleOf(STRAND, radius) + steps * angleOf(STEP, radius);
	return solved(
		STRAND / 2,
		(pairs * STRAND + steps * STEP) / 2 + 2,
		(radius) => round(radius) > TURN,
	);
}

/**
 * An arc as corners of a polygon: its two ends, and between them corners just outside the circle, so that every point of the
 * arc is in the polygon. They stand out by no more than `SAG`, however big the circle: what stands just outside a big loop is
 * not to be taken for something in it.
 */
function arc(centre: Point, radius: number, from: number, to: number): Point[] {
	const widest = 2 * Math.acos(radius / (radius + SAG));
	const pieces = Math.max(1, Math.ceil((to - from) / widest));
	const half = (to - from) / pieces / 2;
	return [
		onCircle(centre, radius, from),
		...Array.from({ length: pieces }, (_, piece) =>
			onCircle(centre, radius / Math.cos(half), from + (2 * piece + 1) * half),
		),
		onCircle(centre, radius, to),
	];
}

/** Bases at even angles along an arc, without its two ends. */
const along = (
	positions: number[],
	centre: Point,
	radius: number,
	from: number,
	step: number,
): Placed[] =>
	positions.map((position, index) => {
		const angle = from + (index + 1) * step;
		return {
			position,
			at: onCircle(centre, radius, angle),
			outward: { x: Math.cos(angle), y: Math.sin(angle) },
		};
	});

/** A loop whose circle has at least this radius has room for its name inside. */
const ROOMY = 2.2;

/** `top` is the y of the pair that closes the loop. */
function hairpin(unpaired: number[], top: number): Loop {
	if (unpaired.length === 0)
		return {
			shape: null,
			bases: [],
			label: { x: 0, y: top - 1.2 },
			frames: [],
		};
	const steps = unpaired.length + 1;
	// With one base the loop is a flat triangle, and the middle of its circle lies on the stem's side of the pair.
	const isFlat =
		angleOf(STRAND, STRAND / 2) + steps * angleOf(STEP, STRAND / 2) < TURN;
	const radius = isFlat
		? solved(
				STRAND / 2,
				4,
				(at) => steps * angleOf(STEP, at) < angleOf(STRAND, at),
			)
		: radiusOf(1, steps);
	const height = Math.sqrt(radius ** 2 - (STRAND / 2) ** 2);
	const centre = { x: 0, y: top + (isFlat ? height : -height) };
	const from = Math.atan2(top - centre.y, -STRAND / 2);
	let to = Math.atan2(top - centre.y, STRAND / 2);
	if (to <= from) to += TURN;
	const step = angleOf(STEP, radius);
	return {
		shape: shapeOf(arc(centre, radius, from, to), true),
		bases: along(unpaired, centre, radius, from, step),
		label: radius >= ROOMY ? centre : { x: 0, y: centre.y - radius - 1 },
		frames: [],
	};
}

/**
 * A bulge as a small loop at the side of a helix that goes straight on. `side` is -1 for the 5′ strand, at the left, and 1
 * for the 3′ strand.
 */
function sideLoop(unpaired: number[], side: -1 | 1, top: number): Loop {
	// The bulged bases and the two that stay stacked are a regular polygon with sides of 1.
	const corners = unpaired.length + 2;
	const radius = STEP / 2 / Math.sin(Math.PI / corners);
	const centre = {
		x: side * (STRAND / 2 + Math.sqrt(radius ** 2 - (STEP / 2) ** 2)),
		y: top - STEP / 2,
	};
	// The chain goes up the 5′ strand and down the 3′ strand.
	const first = side < 0 ? top : top - STEP;
	const from = Math.atan2(first - centre.y, (side * STRAND) / 2 - centre.x);
	const step = TURN / corners;
	return {
		shape: shapeOf(
			arc(centre, radius, from, from + (unpaired.length + 1) * step),
			true,
		),
		bases: along(unpaired, centre, radius, from, step),
		label:
			radius >= ROOMY
				? centre
				: { x: centre.x + side * (radius + 1.2), y: centre.y },
		frames: [frameOf(0, 0, top - STEP)],
	};
}

/**
 * A bulge or an internal loop as one circle, `size` times its natural radius. The stem that leaves it goes straight on as far as
 * the spacing of the two sides allows, turned by `bend` from there if asked. Nothing if a bigger circle cannot keep the
 * spacing, unless it is given up (`isDrawnOut`) to move that stem further away.
 */
function roundLoop(
	left: number[],
	right: number[],
	top: number,
	bend: number,
	size = 1,
	isDrawnOut = false,
): Loop | null {
	const stepsLeft = left.length + 1;
	const stepsRight = right.length + 1;
	const radius = radiusOf(2, stepsLeft + stepsRight) * size;
	const half = Math.asin(STRAND / 2 / radius);
	const open = TURN - 4 * half;
	const tight = angleOf(TIGHT, radius);
	const far = angleOf(FAR, radius);
	const low = Math.max(stepsLeft * tight, open - stepsRight * far);
	const high = Math.min(stepsLeft * far, open - stepsRight * tight);
	let onLeft = (open * stepsLeft) / (stepsLeft + stepsRight);
	if (isDrawnOut) onLeft = open / 2;
	else if (low <= high) onLeft = Math.min(high, Math.max(low, open / 2 + bend));
	else if (size > 1) return null;
	const onRight = open - onLeft;
	const centre = { x: 0, y: top - radius * Math.cos(half) };
	const from = DOWN + half;
	const angle = from + onLeft + half;
	const middle = onCircle(centre, radius * Math.cos(half), angle);
	return {
		shape: shapeOf(
			[
				...arc(centre, radius, from, from + onLeft),
				...arc(centre, radius, angle + half, angle + half + onRight),
			],
			true,
		),
		bases: [
			...along(left, centre, radius, from, onLeft / stepsLeft),
			...along(right, centre, radius, angle + half, onRight / stepsRight),
		],
		label:
			radius >= ROOMY ? centre : { x: centre.x - radius - 1.5, y: centre.y },
		frames: [frameOf(angle - UP, middle.x, middle.y)],
	};
}

/** The ways to draw a bulge or an internal loop, the best first. The last ones move the next stem away until it fits. */
function* singleLoops(
	left: number[],
	right: number[],
	top: number,
): Generator<Loop> {
	if (left.length === 0) yield sideLoop(right, 1, top);
	if (right.length === 0) yield sideLoop(left, -1, top);
	for (const size of [1, 1.2, 1.45, 1.75])
		for (const bend of [0, -0.5, 0.5, -Math.PI, Math.PI]) {
			const loop = roundLoop(left, right, top, bend, size);
			if (loop) yield loop;
		}
	for (let size = 1.4; size < 300; size *= 1.4)
		yield roundLoop(left, right, top, 0, size, true) as Loop;
}

function singleLoop(
	left: number[],
	right: number[],
	top: number,
	stem: Shape,
	kid: Node,
	floor: Floor,
): { loop: Loop; isClear: boolean } {
	let loop: Loop | undefined;
	for (loop of singleLoops(left, right, top)) {
		// Its own bases may stand beside the first pair but not below it, and further out they keep above it: there the line
		// passes, or the loop that this stem stands on.
		const level = Math.min(floor.first, -0.35);
		const isLow = loop.bases.some(
			({ at }) =>
				at.y > 0.05 || (at.y > level && Math.abs(at.x) > STRAND - 0.4),
		);
		if (!isLow && !isOnto(kid, loop.frames[0], stem, loop, floor))
			return { loop, isClear: true };
	}
	return { loop: loop as Loop, isClear: false };
}

/** Radians that a loop gives at a time to the runs between two parts that meet. */
const NUDGE = 0.14;
/** Radians by which a branch is turned from the way its loop points it, at a time and at the most, to get it out of the way. */
const LEAN = 0.12;
const LEAN_MOST = 1.05;

/**
 * A loop with two or more stems on it. `gaps` are its runs of unpaired bases: before the first stem, between each two and after
 * the last. The stems are spread as evenly round it as the spacing of those runs allows, and then moved apart where they meet.
 */
function multiloop(
	gaps: number[][],
	top: number,
	stem: Shape,
	kids: Node[],
	floor: Floor,
): Loop {
	const steps = gaps.map((gap) => gap.length + 1);
	const total = steps.reduce((sum, step) => sum + step, 0);
	const stems = kids.length + 1;
	const natural = radiusOf(stems, total);

	/** The angle of each run, none below `demand`; nothing if the circle is too small for that. */
	const spread = (radius: number, demand: number[]) => {
		const open = TURN - stems * 2 * Math.asin(STRAND / 2 / radius);
		const low = steps.map((step, gap) =>
			Math.max(step * angleOf(TIGHT, radius), demand[gap]),
		);
		if (low.reduce((sum, angle) => sum + angle, 0) > open) return null;
		const high = steps.map((step, gap) =>
			Math.max(step * angleOf(FAR, radius), low[gap]),
		);
		const most = high.reduce((sum, angle) => sum + angle, 0);
		if (most < open)
			return high.map(
				(angle, gap) => angle + ((open - most) * steps[gap]) / total,
			);
		const even = open / stems;
		const clamped = (shift: number) =>
			low.map((least, gap) =>
				Math.min(high[gap], Math.max(least, even + shift)),
			);
		const shift = solved(
			-TURN,
			TURN,
			(at) => clamped(at).reduce((sum, angle) => sum + angle, 0) < open,
		);
		return clamped(shift);
	};

	/** How far each branch is turned, clockwise. */
	const lean = kids.map(() => 0);
	/**
	 * A branch on its place on the circle, turned about the base of its first pair on the side that it turns away from: the run
	 * there keeps its spacing, and only the run on the other side has to reach further.
	 */
	const stand = (direction: number, middle: Point, turn: number) => {
		const straight = frameOf(direction - UP, middle.x, middle.y);
		const corner = { x: (-Math.sign(turn) * STRAND) / 2, y: 0 };
		const pivot = moved(straight, corner);
		const frame = frameOf(direction - UP + turn, 0, 0);
		const offset = turned(frame, corner);
		return { ...frame, x: pivot.x - offset.x, y: pivot.y - offset.y };
	};

	const place = (radius: number, angles: number[]) => {
		const half = Math.asin(STRAND / 2 / radius);
		const centre = { x: 0, y: top - radius * Math.cos(half) };
		const corners: Point[] = [];
		const runs: Placed[][] = [];
		const frames: Frame[] = [];
		const directions: number[] = [];
		const middles: Point[] = [];
		let from = DOWN + half;
		angles.forEach((angle, gap) => {
			corners.push(...arc(centre, radius, from, from + angle));
			runs.push(along(gaps[gap], centre, radius, from, angle / steps[gap]));
			from += angle;
			if (gap === kids.length) return;
			const direction = from + half;
			const middle = onCircle(centre, radius * Math.cos(half), direction);
			directions.push(direction);
			middles.push(middle);
			frames.push(stand(direction, middle, lean[gap]));
			from += 2 * half;
		});
		const loop = {
			shape: shapeOf(corners, true),
			bases: runs.flat(),
			label: centre,
			frames,
		};
		return { loop, directions, middles, runs };
	};
	type Arrangement = ReturnType<typeof place>;

	/** Whether the chain still reaches a branch in its spacing when it is turned so. */
	const isReached = (
		{ loop, directions, middles, runs }: Arrangement,
		index: number,
		turn: number,
	) => {
		const side = STRAND / 2;
		const before =
			runs[index].at(-1)?.at ??
			(index === 0
				? { x: -side, y: top }
				: moved(loop.frames[index - 1], { x: side, y: 0 }));
		const after =
			runs[index + 1][0]?.at ??
			(index === kids.length - 1
				? { x: side, y: top }
				: moved(loop.frames[index + 1], { x: -side, y: 0 }));
		const straight = stand(directions[index], middles[index], 0);
		const leant = stand(directions[index], middles[index], turn);
		return [
			[before, -side],
			[after, side],
		].every(([neighbour, x]) => {
			const point = neighbour as Point;
			const at = { x: x as number, y: 0 };
			const now = moved(leant, at);
			const was = moved(straight, at);
			const apart = Math.hypot(now.x - point.x, now.y - point.y);
			return (
				apart >= APART &&
				apart <= Math.max(FAR, Math.hypot(was.x - point.x, was.y - point.y))
			);
		});
	};

	/**
	 * For each two parts that meet: the runs that hold them apart, and for the branches among them the way to turn (1 is
	 * clockwise) and how far that can help.
	 */
	const meetings = ({ loop, directions }: Arrangement) => {
		const found: { runs: number[]; turns: [number, number, number][] }[] = [];
		const range = (from: number, to: number) =>
			Array.from({ length: to - from }, (_, index) => from + index);
		kids.forEach((kid, index) => {
			const frame = loop.frames[index];
			if (isOnto(kid, frame, stem, loop, floor)) {
				// Up and away from the stem below, as far as straight up.
				const off = Math.atan2(
					Math.sin(directions[index] - UP),
					Math.cos(directions[index] - UP),
				);
				found.push({
					runs: off < 0 ? range(0, index + 1) : range(index + 1, stems),
					turns: [[index, -Math.sign(off), Math.min(LEAN_MOST, Math.abs(off))]],
				});
			}
			for (let other = index + 1; other < kids.length; other++) {
				if (!isBranchNear(kid, frame, kids[other], loop.frames[other]))
					continue;
				const isAcross = directions[other] - directions[index] > Math.PI;
				found.push({
					runs: isAcross
						? [...range(0, index + 1), ...range(other + 1, stems)]
						: range(index + 1, other + 1),
					turns: [
						[index, isAcross ? 1 : -1, LEAN_MOST],
						[other, isAcross ? -1 : 1, LEAN_MOST],
					],
				});
			}
		});
		return found;
	};

	/** The longest step of the chain round the circle. */
	const longest = (radius: number, angles: number[]) =>
		Math.max(
			...angles.map(
				(angle, gap) =>
					2 * radius * Math.sin(Math.min(Math.PI, angle / steps[gap]) / 2),
			),
		);

	/** Gives arc to the runs between the parts that meet, and turns branches, until none do. */
	const nudgedApart = (): { loop: Loop; step: number } => {
		// Of a few sizes, the one at which the stems point most nearly evenly round: a cloverleaf then looks like one.
		const none = steps.map(() => 0);
		let radius = natural;
		let cost = Number.POSITIVE_INFINITY;
		for (const scale of [1, 1.12, 1.25, 1.4]) {
			const angles = spread(natural * scale, none);
			if (!angles) continue;
			const { directions } = place(natural * scale, angles);
			const off = directions.reduce(
				(sum, direction, index) =>
					sum + (direction - DOWN - (TURN * (index + 1)) / stems) ** 2,
				(scale - 1) ** 2,
			);
			if (off < cost) {
				cost = off;
				radius = natural * scale;
			}
		}

		let demand = none;
		// Whether runs with unpaired bases may now be stretched past the limit.
		let isForced = false;
		let stuck = 0;
		const grow = (factor: number) => {
			radius *= factor;
			// The same lengths of arc, on the bigger circle.
			demand = demand.map((angle) => angle / factor);
		};
		for (let round = 0; round < 80; round++) {
			const angles = spread(radius, demand);
			if (!angles) {
				grow(1.08);
				continue;
			}
			let placed = place(radius, angles);
			const lost = lean.filter(
				(turn, index) => turn !== 0 && !isReached(placed, index, turn),
			).length;
			if (lost > 0) {
				lean.forEach((turn, index) => {
					if (turn !== 0 && !isReached(placed, index, turn)) lean[index] = 0;
				});
				placed = place(radius, angles);
			}
			const met = meetings(placed);
			if (met.length === 0)
				return { loop: placed.loop, step: longest(radius, angles) };
			const most = steps.map((step) => step * angleOf(FAR, radius));
			const next = [...demand];
			let hasRoom = false;
			for (const { runs, turns } of met) {
				// Turning a branch costs no room, so the circle only grows where that does not help.
				let hasTurned = false;
				// Only a branch that hits what is below, and only one way: two branches turned by turns undo each other.
				for (const [index, way, limit] of turns) {
					if (turns.length > 1 || lean[index] * way < 0) continue;
					const turn = Math.min(
						limit,
						Math.max(-limit, lean[index] + way * LEAN),
					);
					if (turn === lean[index] || !isReached(placed, index, turn)) continue;
					lean[index] = turn;
					hasTurned = true;
					hasRoom = true;
				}
				if (hasTurned) continue;
				const open = runs.filter(
					(gap) => isForced || angles[gap] < most[gap] - 1e-3,
				);
				if (open.length === 0) continue;
				hasRoom = true;
				const share = open.reduce((sum, gap) => sum + steps[gap], 0);
				for (const gap of open) {
					const wanted = angles[gap] + (NUDGE * steps[gap]) / share;
					next[gap] = Math.max(
						next[gap],
						isForced ? wanted : Math.min(wanted, most[gap]),
					);
				}
			}
			demand = next;
			if (hasRoom) continue;
			grow(1.1);
			if (++stuck > 3) isForced = true;
		}
		// The stems spread evenly and the circle grows until they are clear of each other, which a big enough one is.
		lean.fill(0);
		for (;;) {
			radius *= 1.3;
			const open = TURN - stems * 2 * Math.asin(STRAND / 2 / radius);
			let placed: Arrangement | undefined;
			// From an even chain to evenly spread stems.
			for (const share of [0, 0.25, 0.5, 0.75, 1]) {
				const angles = steps.map(
					(step) =>
						(open * (1 - share) * step) / total + (open * share) / stems,
				);
				placed = place(radius, angles);
				if (meetings(placed).length === 0)
					return { loop: placed.loop, step: longest(radius, angles) };
			}
			if (radius > 1e4)
				return {
					loop: (placed as Arrangement).loop,
					step: Number.POSITIVE_INFINITY,
				};
		}
	};
	let { loop: best, step: least } = nudgedApart();
	if (least <= FAR + 0.05) return best;
	// A step of the chain was stretched. Some plain shares of the circle may get clear with less: of each, the smallest
	// circle that does, and of those and the one found, the one whose longest step is the shortest.
	lean.fill(0);
	const weights = [
		steps,
		steps.map(() => 1),
		steps.map((step) => step / total + 1 / stems),
		...[2, 4].map((boost) =>
			steps.map(
				(step, gap) => (gap === 0 || gap === kids.length ? boost : 1) * step,
			),
		),
		steps.map((_, gap) => (gap === 0 || gap === kids.length ? 2 : 1)),
	];
	for (const weight of weights) {
		const sum = weight.reduce((all, one) => all + one, 0);
		const sharedOut = (radius: number) => {
			const tight = angleOf(TIGHT, radius);
			const free =
				TURN - stems * 2 * Math.asin(STRAND / 2 / radius) - total * tight;
			return free < 0
				? null
				: weight.map((one, gap) => steps[gap] * tight + (free * one) / sum);
		};
		/** The placement at this size if it is clear, and could still be the best. */
		const tried = (radius: number) => {
			const angles = sharedOut(radius);
			if (!angles) return null;
			const placed = place(radius, angles);
			return meetings(placed).length === 0
				? { loop: placed.loop, step: longest(radius, angles) }
				: null;
		};
		let low = natural;
		let high = natural;
		let found = tried(high);
		while (!found && high < 1e4) {
			low = high;
			high *= 1.4;
			const angles = sharedOut(high);
			// A step grows with the circle, so this share cannot win any more.
			if (angles && longest(low, sharedOut(low) ?? angles) >= least) break;
			found = tried(high);
		}
		if (!found) continue;
		for (let round = 0; round < 6 && high > low; round++) {
			const middle = (low + high) / 2;
			const closer = tried(middle);
			if (closer) {
				found = closer;
				high = middle;
			} else low = middle;
		}
		if (found.step < least) {
			least = found.step;
			best = found.loop;
		}
	}
	return best;
}

// --- Stems ---

const circleAround = (node: Node, middle: Point, radius: number) => {
	const dx = middle.x - node.middle.x;
	const dy = middle.y - node.middle.y;
	const apart = Math.hypot(dx, dy);
	if (apart + radius <= node.radius) return;
	if (apart + node.radius <= radius) {
		node.middle = middle;
		node.radius = radius;
		return;
	}
	const wider = (apart + radius + node.radius) / 2;
	const share = (wider - node.radius) / apart;
	node.middle = {
		x: node.middle.x + dx * share,
		y: node.middle.y + dy * share,
	};
	node.radius = wider;
};

function stemNode(
	pairs: readonly Pair[],
	gaps: number[][],
	kids: Node[],
	floor: Floor,
): { node: Node; isClear: boolean } {
	const top = 1 - pairs.length;
	const side = STRAND / 2;
	// A little thickness, so that a stem of one pair is still a polygon.
	const stem = shapeOf(
		[
			{ x: -side, y: 0.02 },
			{ x: -side, y: top - 0.02 },
			{ x: side, y: top - 0.02 },
			{ x: side, y: 0.02 },
		],
		false,
	);
	const { loop, isClear } =
		kids.length === 1
			? singleLoop(gaps[0], gaps[1], top, stem, kids[0], floor)
			: {
					loop:
						kids.length === 0
							? hairpin(gaps[0], top)
							: multiloop(gaps, top, stem, kids, floor),
					isClear: true,
				};
	const bases = pairs.flatMap(([i, j], step): Placed[] => [
		{ position: i, at: { x: -side, y: -step }, outward: { x: -1, y: 0 } },
		{ position: j, at: { x: side, y: -step }, outward: { x: 1, y: 0 } },
	]);
	const node: Node = {
		stem,
		loop: loop.shape,
		kids: kids.map((kid, index) => ({ node: kid, frame: loop.frames[index] })),
		bases: [...bases, ...loop.bases],
		label: loop.label,
		middle: stem.middle,
		radius: stem.radius,
		rise: 0,
	};
	if (loop.shape) circleAround(node, loop.shape.middle, loop.shape.radius);
	for (const { node: kid, frame } of node.kids)
		circleAround(node, moved(frame, kid.middle), kid.radius);
	return { node, isClear };
}

// --- The outer line ---

/** Height of the bands in which the outlines of neighbouring outer stems are compared. */
const BAND = 0.5;
const bandOf = (y: number) => Math.max(0, Math.floor((2 - y) / BAND));

/** A polygon, and how much further than others it keeps from its neighbours. */
type Outline = { corners: Point[]; more: number };

/** Every shape of a subtree that stands in `placed`. */
function cornersOf(root: Node, placed: Frame): Outline[] {
	const found: Outline[] = [];
	const open: [Node, Frame][] = [[root, placed]];
	for (let next = open.pop(); next; next = open.pop()) {
		const [node, frame] = next;
		for (const shape of [node.stem, node.loop])
			if (shape)
				found.push({
					corners: shape.corners.map((corner) => moved(frame, corner)),
					// Half from each side, so that two loops keep `LOOPS_ON_LINE`.
					more: shape.isLoop ? (LOOPS_ON_LINE - CLEAR) / 2 : 0,
				});
		for (const kid of node.kids)
			open.push([kid.node, joined(frame, kid.frame)]);
	}
	return found;
}

/** The least and the greatest x of each polygon between two heights. */
function spanOf(corners: Point[], low: number, high: number) {
	let left = Number.POSITIVE_INFINITY;
	let right = Number.NEGATIVE_INFINITY;
	for (let index = 0; index < corners.length; index++) {
		const from = corners[index];
		const to = corners[(index + 1) % corners.length];
		const rise = to.y - from.y;
		let start = 0;
		let end = 1;
		if (rise === 0) {
			if (from.y < low || from.y > high) continue;
		} else {
			const a = (low - from.y) / rise;
			const b = (high - from.y) / rise;
			start = Math.max(0, Math.min(a, b));
			end = Math.min(1, Math.max(a, b));
			if (start > end) continue;
		}
		for (const at of [start, end]) {
			const x = from.x + (to.x - from.x) * at;
			left = Math.min(left, x);
			right = Math.max(right, x);
		}
	}
	return { left, right };
}

/** How far a subtree reaches to each side in each band. `room` widens each band, up and down. */
function profileOf(shapes: Outline[], room: number) {
	const left: number[] = [];
	const right: number[] = [];
	for (const { corners, more } of shapes) {
		let low = Number.POSITIVE_INFINITY;
		let high = Number.NEGATIVE_INFINITY;
		for (const corner of corners) {
			low = Math.min(low, corner.y);
			high = Math.max(high, corner.y);
		}
		const wide = room + more;
		for (let band = bandOf(high + wide); band <= bandOf(low - wide); band++) {
			const bottom = 2 - band * BAND;
			const span = spanOf(corners, bottom - BAND - wide, bottom + wide);
			if (span.left > span.right) continue;
			left[band] = Math.min(left[band] ?? span.left - more, span.left - more);
			right[band] = Math.max(
				right[band] ?? span.right + more,
				span.right + more,
			);
		}
	}
	return { left, right };
}

/** Puts the outer stems on the line, each as close to the one before it as they allow, and the unpaired bases between. */
function outerLine(gaps: number[][], nodes: Node[]): Placed[] {
	const bases: Placed[] = [];
	const onLine = (position: number, x: number) =>
		bases.push({ position, at: { x, y: 0 }, outward: { x: 0, y: 1 } });
	if (nodes.length === 0) {
		gaps[0].forEach((position, index) => {
			onLine(position, index * STEP);
		});
		return bases;
	}
	/** How far to the right anything placed so far reaches, by band. */
	const reached: number[] = [];
	const open: [Node, Frame][] = [];
	const side = STRAND / 2;
	let x = 0;
	nodes.forEach((node, index) => {
		const run = gaps[index];
		const stand = (at: number) => frameOf(0, at, -node.rise);
		if (index > 0) {
			const before = x + side;
			let next = before + (run.length + 1) * STEP + side;
			const { left } = profileOf(cornersOf(node, stand(0)), CLEAR);
			left.forEach((edge, band) => {
				if (reached[band] !== undefined)
					next = Math.max(next, reached[band] - edge + CLEAR);
			});
			x = next;
			const step = (x - side - before) / (run.length + 1);
			const isRaisedBefore = nodes[index - 1].rise > 0;
			run.forEach((position, at) => {
				let place = before + (at + 1) * step;
				// Beside a raised stem the chain comes down at once: a long step on a slant would pass by other bases.
				if (isRaisedBefore && at === 0) place = Math.min(place, before + STEP);
				if (node.rise > 0 && at === run.length - 1)
					place = Math.max(place, x - side - STEP);
				onLine(position, place);
			});
		} else
			run.forEach((position, at) => {
				onLine(position, -side - (run.length - at) * STEP);
			});
		profileOf(cornersOf(node, stand(x)), 0).right.forEach((edge, band) => {
			reached[band] = Math.max(reached[band] ?? edge, edge);
		});
		open.push([node, stand(x)]);
	});
	gaps[nodes.length].forEach((position, at) => {
		onLine(position, x + side + (at + 1) * STEP);
	});
	const corner = Math.SQRT1_2;
	for (const [node] of open)
		node.bases.slice(0, 2).forEach((base, side) => {
			base.outward = { x: side === 0 ? -corner : corner, y: corner };
		});
	for (let next = open.pop(); next; next = open.pop()) {
		const [node, frame] = next;
		for (const { position, at, outward } of node.bases)
			bases.push({
				position,
				at: moved(frame, at),
				outward: turned(frame, outward),
			});
		for (const kid of node.kids)
			open.push([kid.node, joined(frame, kid.frame)]);
	}
	return bases;
}

// --- Outlines and names ---

/** The convex hull, by Andrew's monotone chain. */
function hullOf(points: Point[]): Point[] {
	points.sort((a, b) => a.x - b.x || a.y - b.y);
	const half = (of: Point[]) => {
		const chain: Point[] = [];
		for (const point of of) {
			while (chain.length > 1) {
				const a = chain[chain.length - 2];
				const b = chain[chain.length - 1];
				if (
					(b.x - a.x) * (point.y - a.y) - (b.y - a.y) * (point.x - a.x) >
					1e-12
				)
					break;
				chain.pop();
			}
			chain.push(point);
		}
		chain.pop();
		return chain;
	};
	return [...half(points), ...half([...points].reverse())];
}

/** Round the points at `RIM` from them: each grown to a twelve-sided ring, and the hull of those. */
const outlineOf = (points: Point[]) =>
	hullOf(
		points.flatMap((point) =>
			Array.from({ length: 12 }, (_, side) =>
				onCircle(
					point,
					RIM / Math.cos(Math.PI / 12),
					((side + 0.5) * TURN) / 12,
				),
			),
		),
	);

const middleOf = (points: Point[]) => ({
	x: points.reduce((sum, point) => sum + point.x, 0) / points.length,
	y: points.reduce((sum, point) => sum + point.y, 0) / points.length,
});

export function layoutOf(elements: StructureElements): Layout {
	const { length, list } = elements;
	const partner = new Int32Array(length + 1);
	for (const [i, j] of elements.nested) {
		partner[i] = j;
		partner[j] = i;
	}
	/** The runs of unpaired bases between two positions, and the stems that start between the runs. */
	const between = (from: number, to: number) => {
		const gaps: number[][] = [[]];
		const starts: number[] = [];
		for (let position = from; position <= to; position++) {
			if (partner[position] > position) {
				starts.push(position);
				gaps.push([]);
				position = partner[position];
			} else gaps[gaps.length - 1].push(position);
		}
		return { gaps, starts };
	};

	const outer = between(1, length);
	const isOuter = new Set(outer.starts);
	const stems = list.filter(
		(element): element is HelixElement => element.kind === "stem",
	);
	const indexOf = new Map(
		stems.map((stem, index) => [stem.pairs[0][0], index]),
	);
	const nodes = new Map<number, Node>();
	/** The labels of the loops, by the 5′ base of the pair that closes each. */
	const loopLabels = new Map<number, { node: Node; point: Point }>();
	const loopOf = ({ pairs }: HelixElement) => {
		const [p, q] = pairs[pairs.length - 1];
		return { p, ...between(p + 1, q - 1) };
	};
	/** The index after the last of the stems that stand on this one. */
	const endOf = (index: number) => {
		const [, j] = stems[index].pairs[0];
		let end = index + 1;
		while (end < stems.length && stems[end].pairs[0][0] < j) end++;
		return end;
	};

	/**
	 * Lays out a run of stems that holds everything standing on each of them. A stem's branches start after it does, so from the
	 * last stem to the first each finds its branches laid out. What stands on a loop with one stem may reach back along the
	 * stem below, unless `isStrict`.
	 */
	const lay = (first: number, end: number, isStrict: boolean) => {
		// A multiloop grows until its branches are clear, which needs each of them to stay in front of its own first pair.
		const reach = new Map<number, number>();
		for (let index = first; index < end && !isStrict; index++) {
			const { starts } = loopOf(stems[index]);
			if (starts.length === 1)
				reach.set(
					indexOf.get(starts[0]) as number,
					(reach.get(index) ?? 0) + stems[index].pairs.length,
				);
		}
		for (let index = end - 1; index >= first; index--) {
			const { pairs } = stems[index];
			const { p, gaps, starts } = loopOf(stems[index]);
			const back = reach.get(index) ?? 0;
			// An outer stem of one pair stands a little above the line, so that what it carries is clear of it: a loop on so short a
			// stem reaches down beside its pair.
			const isLone = isOuter.has(pairs[0][0]) && pairs.length === 1;
			const rise = isLone && (starts.length > 0 || gaps[0].length > 0) ? 1 : 0;
			const floor =
				isOuter.has(pairs[0][0]) && rise === 0
					? { first: -OVER_LINE, rest: -OVER_LINE }
					: { first: back + 0.05, rest: back - MARGIN };
			const make = () =>
				stemNode(
					pairs,
					gaps,
					starts.map((start) => nodes.get(start) as Node),
					floor,
				);
			let made = make();
			if (!made.isClear && !isStrict) {
				// No way to draw the loop with a branch that reaches back: that branch is laid out again so that it does not.
				const kid = indexOf.get(starts[0]) as number;
				lay(kid, endOf(kid), true);
				made = make();
			}
			made.node.rise = rise;
			nodes.set(pairs[0][0], made.node);
			loopLabels.set(p, { node: made.node, point: made.node.label });
		}
	};
	lay(0, stems.length, false);

	const placed = outerLine(
		outer.gaps,
		outer.starts.map((start) => nodes.get(start) as Node),
	);
	const bases: Point[] = new Array(length);
	const outward: Point[] = new Array(length);
	for (const base of placed) {
		bases[base.position - 1] = base.at;
		outward[base.position - 1] = base.outward;
	}
	// The first base is at the origin of x.
	const shift = length > 0 ? bases[0].x : 0;
	for (const base of bases) base.x -= shift;

	// The loops' labels were set in the frames of their stems; each frame is found again from where its first pair stands.
	const placedLabel = (node: Node, point: Point): Point => {
		const [first, second] = node.bases;
		const a = bases[first.position - 1];
		const b = bases[second.position - 1];
		const apart = Math.hypot(b.x - a.x, b.y - a.y);
		return moved(
			{
				cos: (b.x - a.x) / apart,
				sin: (b.y - a.y) / apart,
				x: (a.x + b.x) / 2,
				y: (a.y + b.y) / 2,
			},
			point,
		);
	};

	const at = (position: number) => bases[position - 1];
	const parts = list.map((element): ElementShape => {
		const own = element.ranges.map(([from, to]) =>
			Array.from({ length: to - from + 1 }, (_, step) => at(from + step)),
		);
		if (element.kind === "stem") {
			const ends = [element.pairs[0], element.pairs.at(-1) as Pair];
			const corners = ends.flat().map(at);
			const five = middleOf(ends.map(([i]) => at(i)));
			const three = middleOf(ends.map(([, j]) => at(j)));
			const middle = middleOf([five, three]);
			const out = 2.2 / Math.hypot(three.x - five.x, three.y - five.y);
			return {
				element,
				outlines: [outlineOf(corners)],
				label: {
					x: middle.x + (three.x - five.x) * out,
					y: middle.y + (three.y - five.y) * out,
				},
			};
		}
		if (element.kind === "pseudoknot") {
			const [from, to] = element.ranges[0];
			const position = Math.floor((from + to) / 2);
			const base = at(position);
			const away = outward[position - 1];
			return {
				element,
				outlines: own.map(outlineOf),
				label: { x: base.x + 1.6 * away.x, y: base.y + 1.6 * away.y },
			};
		}
		if (
			element.kind === "hairpin" ||
			element.kind === "bulge" ||
			element.kind === "internal" ||
			element.kind === "multiloop"
		) {
			const loop = loopLabels.get(element.closing[0][0]) as {
				node: Node;
				point: Point;
			};
			return {
				element,
				outlines: [
					outlineOf([...own.flat(), ...element.closing.flat().map(at)]),
				],
				label: placedLabel(loop.node, loop.point),
			};
		}
		const middle = middleOf(own.flat());
		return {
			element,
			outlines: [outlineOf(own.flat())],
			label: { x: middle.x, y: middle.y + 1.5 },
		};
	});

	let minX = 0;
	let maxX = 0;
	let minY = 0;
	let maxY = 0;
	for (const { x, y } of bases) {
		minX = Math.min(minX, x);
		maxX = Math.max(maxX, x);
		minY = Math.min(minY, y);
		maxY = Math.max(maxY, y);
	}
	return {
		bases,
		outward,
		box: { x: minX, y: minY, width: maxX - minX, height: maxY - minY },
		parts,
	};
}
