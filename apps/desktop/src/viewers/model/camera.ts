// Where a model is looked at from. The turn is a matrix of three rows: what lies to the right, up, and towards the person.
import {
	add,
	cross,
	dot,
	length,
	less,
	mean,
	reachOf,
	times,
	unit,
	type Vec,
} from "./model";

export type Turn = readonly [Vec, Vec, Vec];
export type Camera = {
	turn: Turn;
	/** The place in the model that is in the middle of the pane, and round which it turns. */
	at: Vec;
	/** Pixels for an ångström, at that place. */
	scale: number;
};
export type Size = { width: number; height: number };

/** The eye is this many times as far away as the model is large: enough to see what is nearer, and too little to distort it. */
const FAR = 5;
/** Kept free at each side, in pixels. */
const MARGIN = 28;
/** Pixels for an ångström where a base fills the pane. */
const LARGEST = 60;

/** From a place in the model to the right, up and towards the person, in ångströms from the middle. */
export const seenFrom = ({ turn, at }: Camera, place: Vec): Vec => {
	const from = less(place, at);
	return [dot(turn[0], from), dot(turn[1], from), dot(turn[2], from)];
};
export const eyeOf = (radius: number) => FAR * radius;

/** Where a place is in the pane, in pixels from its top left, and how near it is, in ångströms from the middle. */
export function onPane(
	camera: Camera,
	{ width, height }: Size,
	radius: number,
	place: Vec,
) {
	const [x, y, near] = seenFrom(camera, place);
	const larger = camera.scale / Math.max(0.05, 1 - near / eyeOf(radius));
	return {
		x: width / 2 + x * larger,
		y: height / 2 - y * larger,
		near,
		scale: larger,
	};
}

/** So much of what is in the pane may lie before the place that the depth is counted from. */
const BEFORE = 0.1;
/**
 * From where on something in the pane lies behind what is looked at, in ångströms from the middle: once a view was moved to the side
 * all that is in it can lie far behind the place that it turns about.
 */
export function frontOf(
	camera: Camera,
	size: Size,
	radius: number,
	places: readonly Vec[],
	/** Where the person is, or what is selected: the nearest of these is not behind. */
	about: readonly Vec[] = [],
) {
	const inPane = (those: readonly Vec[]) =>
		those
			.flatMap((place) => {
				const { x, y, near } = onPane(camera, size, radius, place);
				const isIn = x > 0 && y > 0 && x < size.width && y < size.height;
				return isIn ? [near] : [];
			})
			.sort((a, b) => b - a);
	const inside = inPane(places);
	const front = inside[Math.floor(inside.length * BEFORE)] ?? 0;
	return Math.min(0, front, inPane(about)[0] ?? 0);
}

/** As far as the farthest point is from this one. */
export const radiusOf = (points: readonly Vec[], middle: Vec) =>
	Math.max(
		6,
		points.reduce((far, one) => Math.max(far, length(less(one, middle))), 0) +
			4,
	);

/** How far some points reach in each direction: the sums of the products of their coordinates. */
type Reach = readonly [Vec, Vec, Vec];
const reachesOf = (points: readonly Vec[]): Reach => {
	const sums = [
		[0, 0, 0],
		[0, 0, 0],
		[0, 0, 0],
	];
	for (const point of points)
		for (const [i, a] of point.entries())
			for (const [j, b] of point.entries()) sums[i][j] += a * b;
	return sums as unknown as Reach;
};
/** Along none of the axes of a file, and of two opposite directions it tells one. */
const SOME: Vec = [0.6, 0.5, 0.62];
/** The direction of the farthest reach, across the ones that are taken. */
function longest(reach: Reach, taken: readonly Vec[]): Vec {
	const free = (v: Vec) =>
		taken.reduce((left, one) => less(left, times(one, dot(left, one))), v);
	let axis = unit(free(SOME));
	for (let turn = 0; turn < 200; turn++) {
		const next = free([
			dot(reach[0], axis),
			dot(reach[1], axis),
			dot(reach[2], axis),
		]);
		if (length(next) < 1e-6) break;
		axis = unit(next);
	}
	return axis;
}
/** So much does it count that helices are seen from the side, beside how much of the pane the model fills. */
const SIDEWAYS = 0.6;

/**
 * The model is as wide as it can be, and then as high; but a short helix, which is as thick as it is long, is not looked at along its
 * axis, where its bases hide each other. For that it is told how the bases are stacked.
 */
export function firstTurn(
	points: readonly Vec[],
	stacks: readonly Vec[] = [],
): Turn {
	const middle = mean(points);
	const model = reachesOf(points.map((one) => less(one, middle)));
	const bases = reachesOf(stacks);
	const sizeOf = ([a, b, c]: Reach) => a[0] + b[1] + c[2];
	const share = (SIDEWAYS * sizeOf(model)) / (sizeOf(bases) || 1);
	const both = model.map((row, i) =>
		add(row, times(bases[i], share)),
	) as unknown as Reach;
	// What is least of both is what it is looked at along; in the plane that is left the model alone counts.
	const first = longest(both, []);
	const towards = cross(first, longest(both, [first]));
	const right = longest(model, [towards]);
	const up = cross(towards, right);
	// The same side is up however the bases are stacked: what is told of a file is found again in the next one like it.
	return dot(up, SOME) < 0
		? [right, times(up, -1), times(towards, -1)]
		: [right, up, towards];
}

/** All of it is in the pane, seen from where it is seen now. */
export function fitted(
	points: readonly Vec[],
	turn: Turn,
	size: Size,
	radius: number,
): Camera {
	const middle = mean(points);
	const camera = { turn, at: middle, scale: 1 };
	// How large a place may be drawn so that it is still inside, on either side of the middle.
	const from = points.map((one) => seenFrom(camera, one));
	const ends = (k: 0 | 1) => {
		const near = from.map(
			(one) => one[k] / Math.max(0.05, 1 - one[2] / eyeOf(radius)),
		);
		const [least, most] = reachOf(near);
		return [least - 4, most + 4];
	};
	const [left, right] = ends(0);
	const [down, up] = ends(1);
	const at = add(
		middle,
		add(times(turn[0], (left + right) / 2), times(turn[1], (down + up) / 2)),
	);
	const scale = Math.min(
		Math.max(40, size.width - 2 * MARGIN) / (right - left),
		Math.max(40, size.height - 2 * MARGIN) / (up - down),
		LARGEST,
	);
	return { turn, at, scale };
}

/** Turned about an axis of the pane: to the right, up, and towards the person. */
export function turned(camera: Camera, axis: Vec, angle: number): Camera {
	const [c, s] = [Math.cos(angle), Math.sin(angle)];
	const [x, y, z] = unit(axis);
	const rows: Turn = [
		[c + x * x * (1 - c), x * y * (1 - c) - z * s, x * z * (1 - c) + y * s],
		[y * x * (1 - c) + z * s, c + y * y * (1 - c), y * z * (1 - c) - x * s],
		[z * x * (1 - c) - y * s, z * y * (1 - c) + x * s, c + z * z * (1 - c)],
	];
	const next = rows.map((row) =>
		add(
			add(times(camera.turn[0], row[0]), times(camera.turn[1], row[1])),
			times(camera.turn[2], row[2]),
		),
	) as unknown as Turn;
	return { ...camera, turn: squared(next) };
}
/** After many small turns the three directions are still square to each other. */
export function squared([right, up]: Turn): Turn {
	const x = unit(right);
	const y = unit(less(up, times(x, dot(x, up))));
	return [x, y, cross(x, y)];
}

/** Moved in the plane of the pane, in pixels. */
export const shifted = (
	camera: Camera,
	right: number,
	down: number,
): Camera => ({
	...camera,
	at: add(
		camera.at,
		add(
			times(camera.turn[0], -right / camera.scale),
			times(camera.turn[1], down / camera.scale),
		),
	),
});

/** Larger or smaller, and what is under this point stays under it. */
export function zoomed(
	camera: Camera,
	size: Size,
	factor: number,
	smallest: number,
	at?: { x: number; y: number },
): Camera {
	const scale = Math.min(LARGEST, Math.max(smallest, camera.scale * factor));
	if (!at) return { ...camera, scale };
	const [x, y] = [at.x - size.width / 2, at.y - size.height / 2];
	const by = scale / camera.scale - 1;
	return shifted({ ...camera, scale }, -x * by, -y * by);
}

/**
 * The same picture, but for a hair, seen from there: a turn is about what lies as deep as this place then. What is not as far away as what
 * the model turns about would run out of the pane at the first turn.
 */
export function aimedAt(camera: Camera, radius: number, place: Vec): Camera {
	const [, , near] = seenFrom(camera, place);
	return {
		...camera,
		at: add(camera.at, times(camera.turn[2], near)),
		scale: camera.scale / Math.max(0.05, 1 - near / eyeOf(radius)),
	};
}

/** The middle of the pane stays on the model. */
export function heldTo(camera: Camera, middle: Vec, radius: number): Camera {
	const away = less(camera.at, middle);
	const far = length(away);
	return far <= radius
		? camera
		: { ...camera, at: add(middle, times(away, radius / far)) };
}

/** The nearest of these places is in the pane, so far from its edge: moved there where none of them is. */
export function inSight(
	camera: Camera,
	size: Size,
	radius: number,
	places: readonly Vec[],
	edgeAt: (scale: number) => number,
): Camera {
	const past = (at: number, side: number, edge: number) => {
		const free = Math.min(edge, side / 2);
		return at - Math.min(Math.max(at, free), side - free);
	};
	let nearest = { away: Number.POSITIVE_INFINITY, right: 0, down: 0 };
	for (const place of places) {
		const { x, y, scale } = onPane(camera, size, radius, place);
		const right = past(x, size.width, edgeAt(scale));
		const down = past(y, size.height, edgeAt(scale));
		const away = Math.hypot(right, down);
		if (away < 1) return camera;
		// What is nearer goes further for the same step.
		const share = camera.scale / scale;
		if (away < nearest.away)
			nearest = { away, right: right * share, down: down * share };
	}
	return nearest.away === Number.POSITIVE_INFINITY
		? camera
		: shifted(camera, -nearest.right, -nearest.down);
}

/** The shortest way from one turn to another, as an axis of the pane and an angle. */
export function between(from: Turn, to: Turn): { axis: Vec; angle: number } {
	// The rows of `to` in the directions of `from`.
	const m = to.map((row) => from.map((one) => dot(row, one)));
	const cosine = Math.min(
		1,
		Math.max(-1, (m[0][0] + m[1][1] + m[2][2] - 1) / 2),
	);
	const angle = Math.acos(cosine);
	const axis: Vec = [m[2][1] - m[1][2], m[0][2] - m[2][0], m[1][0] - m[0][1]];
	if (length(axis) > 1e-6) return { axis: unit(axis), angle };
	if (angle < 1) return { axis: [0, 1, 0], angle: 0 };
	// Half a turn: the axis is the direction that stays as it is.
	const k = [0, 1, 2].reduce(
		(best, i) => (m[i][i] > m[best][best] ? i : best),
		0,
	);
	const row = [0, 1, 2].map(
		(i) => m[k][i] + (i === k ? 1 : 0),
	) as unknown as Vec;
	return { axis: unit(row), angle };
}

/** Directions all round, as the pane has them: to the right, up, and towards the person. */
const AROUND: readonly Vec[] = [-1, 0, 1].flatMap((x) =>
	[-1, 0, 1].flatMap((y) =>
		[-1, 0, 1].flatMap((z) => (x || y || z ? [unit([x, y, z])] : [])),
	),
);
/** Turned the shortest way so that this direction of the pane comes to the front, and by how much. */
function facing(camera: Camera, direction: Vec) {
	const axis = cross(direction, [0, 0, 1]);
	const angle = Math.acos(Math.min(1, Math.max(-1, direction[2])));
	return {
		turn: turned(camera, length(axis) > 1e-6 ? axis : [0, 1, 0], angle).turn,
		angle,
	};
}

/** What stands before a place hides it if it is no further beside it than this, in ångströms. */
const HIDES = 3.6;
/** So many of the asked ones are enough to tell. */
const TOLD = 24;
/**
 * The smallest turn that shows most of these residues with nothing before them. It is worked out from the places of all residues, a few
 * for each, and not from pictures: a large model takes long to draw where there is no graphics card.
 */
export function turnTo(
	camera: Camera,
	places: readonly (readonly Vec[])[],
	asked: readonly number[],
): Turn {
	const every = Math.max(1, asked.length / TOLD);
	const told = asked.filter(
		(_, i) => Math.floor(i / every) > Math.floor((i - 1) / every),
	);
	const shownFrom = ([, , towards]: Turn) => {
		let shown = 0;
		for (const one of told)
			for (const at of places[one]) {
				const isHidden = places.some(
					(others, other) =>
						other !== one &&
						others.some((place) => {
							const [x, y, z] = less(place, at);
							const before = x * towards[0] + y * towards[1] + z * towards[2];
							return (
								before > 1 && x * x + y * y + z * z - before ** 2 < HIDES ** 2
							);
						}),
				);
				if (!isHidden) shown++;
			}
		return shown;
	};
	const ways = [
		{ turn: camera.turn, angle: 0 },
		...AROUND.map((direction) => facing(camera, direction)),
	]
		.sort((a, b) => a.angle - b.angle)
		.map((way) => ({ ...way, shown: shownFrom(way.turn) }));
	const best = Math.max(...ways.map(({ shown }) => shown));
	return (ways.find(({ shown }) => shown >= best * 0.75) ?? ways[0]).turn;
}
