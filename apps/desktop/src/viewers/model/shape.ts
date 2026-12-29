// The model as triangles: a tube along each backbone, a plate for every base with the stick that holds it, and balls and sticks for
// everything else. Every corner knows its residue, so that colours and the selection change without building anything again.
import {
	type Atom,
	across,
	add,
	cross,
	dot,
	length,
	less,
	type Model,
	mean,
	type Residue,
	times,
	unit,
	type Vec,
} from "./model";

/** By corner: three numbers of its place, three of its normal, and the residue that it belongs to. */
export type Shape = {
	places: Float32Array;
	normals: Float32Array;
	owners: Float32Array;
	corners: Uint32Array;
	/** Half of how thick most of it is, in ångströms. */
	thick: number;
};

/** In ångströms. */
const TUBE = 1.05;
const STICK = 0.38;
const PLATE = 0.42;
/** Where every bond is drawn. */
const THIN = 0.24;
/** The plate reaches this far beyond the middles of its atoms. */
const RIM = 0.5;
const SIDES = 10;
const STEPS = 6;
/** From one phosphorus to the next it is about 6 Å, and never much more than 7.5: further apart, something is missing between them. */
const BROKEN = { nucleotide: 9, amino: 4.6 };

class Builder {
	private places: number[] = [];
	private normals: number[] = [];
	private owners: number[] = [];
	private corners: number[] = [];
	corner(place: Vec, normal: Vec, owner: number) {
		this.places.push(...place);
		this.normals.push(...normal);
		this.owners.push(owner);
		return this.owners.length - 1;
	}
	triangle(a: number, b: number, c: number) {
		this.corners.push(a, b, c);
	}
	done(thick: number): Shape {
		return {
			thick,
			places: new Float32Array(this.places),
			normals: new Float32Array(this.normals),
			owners: new Float32Array(this.owners),
			corners: new Uint32Array(this.corners),
		};
	}
}

type Knot = { at: Vec; owner: number };

/** A round tube through these points, its ends closed by half balls. */
function tube(to: Builder, knots: readonly Knot[], radius: number) {
	if (knots.length < 2) return;
	let normal = across(less(knots[1].at, knots[0].at));
	const directionAt = (i: number) =>
		unit(
			less(
				knots[Math.min(i + 1, knots.length - 1)].at,
				knots[Math.max(i - 1, 0)].at,
			),
		);
	const ring = (
		at: Vec,
		along: Vec,
		wide: number,
		lean: number,
		owner: number,
	) => {
		const side = cross(along, normal);
		return Array.from({ length: SIDES }, (_, i) => {
			const angle = (i / SIDES) * 2 * Math.PI;
			const out = add(
				times(normal, Math.cos(angle)),
				times(side, Math.sin(angle)),
			);
			const leaning = unit(
				add(times(out, Math.cos(lean)), times(along, Math.sin(lean))),
			);
			return to.corner(add(at, times(out, wide)), leaning, owner);
		});
	};
	const joins = (a: readonly number[], b: readonly number[]) => {
		for (let i = 0; i < SIDES; i++) {
			const next = (i + 1) % SIDES;
			to.triangle(a[i], a[next], b[i]);
			to.triangle(a[next], b[next], b[i]);
		}
	};
	let last: readonly number[] | undefined;
	const cap = (at: Vec, along: Vec, owner: number, isStart: boolean) => {
		const leans = [80, 55, 28].map((degree) => (degree * Math.PI) / 180);
		for (const lean of isStart ? leans.map((one) => -one) : leans.reverse()) {
			const now = ring(
				add(at, times(along, radius * Math.sin(lean))),
				along,
				radius * Math.cos(lean),
				lean,
				owner,
			);
			if (last) joins(last, now);
			last = now;
		}
	};
	knots.forEach(({ at, owner }, i) => {
		const along = directionAt(i);
		// Carried along without a twist of its own.
		normal = unit(less(normal, times(along, dot(normal, along))));
		if (i === 0) cap(at, along, owner, true);
		// Where one residue ends and the next begins there are two rings: no colour runs into the other.
		const before = knots[i - 1];
		if (before && before.owner !== owner) {
			const edge = ring(at, along, radius, 0, before.owner);
			if (last) joins(last, edge);
			last = ring(at, along, radius, 0, owner);
		} else {
			const now = ring(at, along, radius, 0, owner);
			if (last) joins(last, now);
			last = now;
		}
		if (i === knots.length - 1) cap(at, along, owner, false);
	});
}

function ball(to: Builder, at: Vec, radius: number, owner: number) {
	const rows = 6;
	const columns = 10;
	const grid = Array.from({ length: rows + 1 }, (_, row) =>
		Array.from({ length: columns }, (_, column) => {
			const down = (row / rows) * Math.PI;
			const round = (column / columns) * 2 * Math.PI;
			const out: Vec = [
				Math.sin(down) * Math.cos(round),
				Math.cos(down),
				Math.sin(down) * Math.sin(round),
			];
			return to.corner(add(at, times(out, radius)), out, owner);
		}),
	);
	for (let row = 0; row < rows; row++)
		for (let column = 0; column < columns; column++) {
			const next = (column + 1) % columns;
			to.triangle(grid[row][column], grid[row][next], grid[row + 1][column]);
			to.triangle(grid[row][next], grid[row + 1][next], grid[row + 1][column]);
		}
}
const stick = (to: Builder, a: Vec, b: Vec, owner: number, radius = STICK) =>
	tube(
		to,
		[
			{ at: a, owner },
			{ at: b, owner },
		],
		radius,
	);

const RINGS = {
	// Queuosine and others have a carbon in place of the N7.
	large: "N9 C8 N7/C7 C5 C6 N1 C2 N3 C4",
	small: "N1 C2 N3 C4 C5 C6",
};
/** The atoms of its rings that the file has, in their order, and whether these are all. */
function ringOf(residue: Residue) {
	const names = (atomOf(residue, "N9") ? RINGS.large : RINGS.small).split(" ");
	const points = names
		.map((name) => atomOf(residue, ...name.split("/")))
		.filter((at) => at !== undefined);
	return { points, isWhole: points.length === names.length };
}
/** A base as a flat plate a little larger than its rings. */
function plate(to: Builder, points: readonly Vec[], owner: number) {
	const middle = mean(points);
	let normal: Vec = [0, 0, 0];
	points.forEach((point, i) => {
		const next = points[(i + 1) % points.length];
		normal = add(normal, cross(less(point, middle), less(next, middle)));
	});
	normal = unit(normal);
	const rim = points.map((point, i) => {
		const before = points[(i + points.length - 1) % points.length];
		const next = points[(i + 1) % points.length];
		// Away from the plate, half between the outward sides of its two edges.
		const out = unit(
			add(
				unit(cross(less(point, before), normal)),
				unit(cross(less(next, point), normal)),
			),
		);
		return { at: add(point, times(out, RIM)), out };
	});
	for (const side of [1, -1]) {
		const up = times(normal, side);
		const lifted = times(up, PLATE);
		const centre = to.corner(add(middle, lifted), up, owner);
		const inner = rim.map(({ at, out }) =>
			to.corner(add(add(at, times(out, -0.18)), lifted), up, owner),
		);
		const edge = rim.map(({ at, out }) =>
			to.corner(add(at, times(up, PLATE * 0.55)), unit(add(out, up)), owner),
		);
		rim.forEach((_, i) => {
			const next = (i + 1) % rim.length;
			const turns = (a: number, b: number, c: number) =>
				side > 0 ? to.triangle(a, b, c) : to.triangle(a, c, b);
			turns(centre, inner[i], inner[next]);
			turns(inner[i], edge[i], inner[next]);
			turns(inner[next], edge[i], edge[next]);
		});
	}
	const walls = [1, -1].map((side) =>
		rim.map(({ at, out }) =>
			to.corner(add(at, times(normal, side * PLATE * 0.55)), out, owner),
		),
	);
	rim.forEach((_, i) => {
		const next = (i + 1) % rim.length;
		to.triangle(walls[0][i], walls[1][i], walls[0][next]);
		to.triangle(walls[0][next], walls[1][i], walls[1][next]);
	});
}

const placeOf = ({ x, y, z }: Atom): Vec => [x, y, z];
const atomOf = ({ atoms }: Residue, ...names: string[]): Vec | undefined => {
	for (const name of names) {
		const atom = atoms.find((one) => one.name === name);
		if (atom) return placeOf(atom);
	}
	return undefined;
};
/** Where the backbone passes a residue. The first one of a chain often has no phosphorus. */
export const traceOf = (residue: Residue): Vec | undefined =>
	residue.kind === "nucleotide"
		? atomOf(residue, "P", "O5'", "C5'", "C4'")
		: residue.kind === "amino"
			? atomOf(residue, "CA")
			: undefined;

/** The next residue, where the chain goes on to it. */
function nextOf(residues: readonly Residue[], i: number) {
	const [own, next] = [residues[i], residues[i + 1]];
	const [a, b] = [traceOf(own), next && traceOf(next)];
	return a &&
		b &&
		own.kind !== "other" &&
		next.kind === own.kind &&
		length(less(b, a)) <= BROKEN[own.kind]
		? b
		: undefined;
}
/** The middle of the tube that is a residue's own. */
export function trunkOf(residues: readonly Residue[], i: number): Vec {
	const at = traceOf(residues[i]);
	if (!at) return middleOf(residues[i]);
	const end = nextOf(residues, i) ?? atomOf(residues[i], "O3'", "C3'");
	return residues[i].kind === "nucleotide" && end ? mean([at, end]) : at;
}
/** Where a chain begins and where it ends, and in which direction the chain lies from there. */
export function endsOf(
	residues: readonly Residue[],
	first: number,
	last: number,
): readonly [{ at: Vec; from?: Vec }, { at: Vec; from?: Vec }] {
	const beginning = traceOf(residues[first]) ?? middleOf(residues[first]);
	const before = traceOf(residues[last]) ?? middleOf(residues[last]);
	return [
		{
			at: beginning,
			from:
				nextOf(residues, first) ??
				atomOf(residues[first], "O3'", "C3'") ??
				middleOf(residues[first]),
		},
		{
			at: atomOf(residues[last], "O3'", "C3'") ?? before,
			from: before,
		},
	];
}

/** Between b and c, on a smooth curve through all of them. */
function between(a: Vec, b: Vec, c: Vec, d: Vec, t: number): Vec {
	const [t2, t3] = [t * t, t * t * t];
	return [0, 1, 2].map(
		(k) =>
			0.5 *
			(2 * b[k] +
				(c[k] - a[k]) * t +
				(2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t2 +
				(3 * b[k] - a[k] - 3 * c[k] + d[k]) * t3),
	) as unknown as Vec;
}

/** Tubes, plates and sticks. Before some residues the file lacks others, however near the two ends are to each other: they begin a tube of their own. */
export function ribbon(
	{ chains }: Model,
	gaps: readonly { to: number }[],
): Shape {
	const to = new Builder();
	const begin = new Set(gaps.map((gap) => gap.to));
	let first = 0;
	for (const { residues } of chains) {
		const runs: { at: Vec; index: number }[][] = [];
		residues.forEach((residue, i) => {
			const index = first + i;
			const at = traceOf(residue);
			if (!at || residue.kind === "other") {
				lone(to, residue, index);
				return;
			}
			const run = runs.at(-1);
			const before = run?.at(-1);
			const isNext =
				before &&
				!begin.has(index) &&
				residues[before.index - first].kind === residue.kind &&
				length(less(at, before.at)) <= BROKEN[residue.kind];
			if (run && isNext) run.push({ at, index });
			else runs.push([{ at, index }]);
		});
		for (const run of runs) {
			// The last residue goes on to where the next one would begin.
			const last = residues[run[run.length - 1].index - first];
			const tail = atomOf(last, "O3'", "C3'") ?? run[run.length - 1].at;
			const points = [...run.map(({ at }) => at)];
			const goesOn = length(less(tail, points[points.length - 1])) > 0.5;
			if (goesOn) points.push(tail);
			const isAmino = last.kind === "amino";
			/** A nucleotide goes from its phosphorus to the next one. An amino acid is round its CA: half of the way is that of the next. */
			const ownerAt = (i: number, step: number) => {
				const isShared = isAmino || (!goesOn && i === run.length - 2);
				const next = run[i + 1];
				return isShared && next && step >= STEPS / 2
					? next.index
					: run[Math.min(i, run.length - 1)].index;
			};
			if (points.length < 2) {
				ball(to, points[0], TUBE, run[0].index);
				continue;
			}
			const knots: Knot[] = [];
			for (let i = 0; i + 1 < points.length; i++) {
				const [b, c] = [points[i], points[i + 1]];
				const a = points[i - 1] ?? less(times(b, 2), c);
				const d = points[i + 2] ?? less(times(c, 2), b);
				for (let step = 0; step < STEPS; step++)
					knots.push({
						at: between(a, b, c, d, step / STEPS),
						owner: ownerAt(i, step),
					});
			}
			knots.push({
				at: points[points.length - 1],
				owner: ownerAt(points.length - 2, STEPS),
			});
			tube(
				to,
				knots,
				residues[run[0].index - first].kind === "amino" ? 0.7 : TUBE,
			);
			run.forEach(({ index }, i) => {
				const residue = residues[index - first];
				if (residue.kind === "nucleotide")
					base(
						to,
						residue,
						index,
						between(
							points[i - 1] ?? points[i],
							points[i],
							points[i + 1] ?? points[i],
							points[i + 2] ?? points[i + 1] ?? points[i],
							0.5,
						),
					);
			});
		}
		first += residues.length;
	}
	return to.done(TUBE);
}

/** The plate of a nucleotide's base, and the stick from the backbone to it. */
function base(to: Builder, residue: Residue, index: number, from: Vec) {
	const { points, isWhole } = ringOf(residue);
	const sugar = atomOf(residue, "C1'");
	if (sugar) stick(to, from, sugar, index);
	if (!isWhole) return;
	if (sugar) stick(to, sugar, points[0], index);
	plate(to, points, index);
}

/** The middle of its base, where the file has one. */
export function baseOf(residue: Residue): Vec | undefined {
	if (residue.kind !== "nucleotide") return undefined;
	const { points } = ringOf(residue);
	return points.length > 0 ? mean(points) : undefined;
}
/** Where a residue is, for its label and for the cursor: the middle of its base, or of all that there is of it. */
export const middleOf = (residue: Residue): Vec =>
	baseOf(residue) ?? mean(residue.atoms.map(placeOf));

const RADII: Record<string, number> = {
	H: 0.31,
	C: 0.76,
	N: 0.71,
	O: 0.66,
	P: 1.07,
	S: 1.05,
	BR: 1.2,
	I: 1.39,
	SE: 1.2,
	F: 0.57,
	CL: 1.02,
};
/** Of a molecule whose hydrogens the file has not: water, ammonia. */
const LIGHT = new Set(["C", "N", "O", "P", "S"]);
/** Balls and sticks of these atoms, and the bonds between them; hydrogens are left out. */
function lone(
	to: Builder,
	{ atoms }: Residue,
	index: number,
	size = { ball: 0.45, stick: 0.22 },
) {
	const heavy = atoms.filter(({ element }) => element.toUpperCase() !== "H");
	heavy.forEach((atom, i) => {
		// An ion has no bonds that say what it is: chlorine and bromine are such, too, where they are alone.
		const isAlone =
			heavy.length === 1 && !LIGHT.has(atom.element.toUpperCase());
		const reach = isAlone ? undefined : RADII[atom.element.toUpperCase()];
		ball(to, placeOf(atom), reach ? size.ball : 0.9, index);
		if (!reach) return;
		for (const other of heavy.slice(i + 1)) {
			const far = RADII[other.element.toUpperCase()];
			if (
				far &&
				length(less(placeOf(atom), placeOf(other))) < (reach + far) * 1.25
			)
				stick(to, placeOf(atom), placeOf(other), index, size.stick);
		}
	});
}

/** Every atom and every bond. */
export function sticks({ chains }: Model): Shape {
	const to = new Builder();
	let first = 0;
	for (const { residues } of chains) {
		residues.forEach((residue, i) => {
			lone(to, residue, first + i, { ball: 0.4, stick: THIN });
			const next = residues[i + 1];
			const [end, begin] = [
				atomOf(residue, "O3'", "C"),
				next && atomOf(next, "P", "N"),
			];
			// The bond belongs to the residue that comes after it, as its phosphorus does.
			if (end && begin && length(less(end, begin)) < 2.4)
				stick(to, end, begin, first + i + 1, THIN);
		});
		first += residues.length;
	}
	return to.done(THIN);
}
