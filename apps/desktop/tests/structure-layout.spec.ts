// Where the bases of a secondary structure stand in its drawing (`src/viewers/structure/layout.ts`).
import { expect, test } from "@playwright/test";
import { elementsOf, pairsOf } from "../src/viewers/structure/elements";
import { layoutOf, type Point } from "../src/viewers/structure/layout";

function drawn(notation: string) {
	const elements = elementsOf({
		sequence: "A".repeat(notation.length),
		pairs: pairsOf(notation),
	});
	const layout = layoutOf(elements);
	/** By position, as a person counts. */
	const at = (position: number) => layout.bases[position - 1];
	return { notation, elements, ...layout, at };
}
type Drawn = ReturnType<typeof drawn>;

const apart = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const stepsOf = ({ bases }: Drawn) =>
	bases.slice(1).map((base, index) => apart(bases[index], base));

/** Positive where the points go clockwise on a screen, on which y grows downwards. */
const turnOf = (points: readonly Point[]) =>
	points.reduce((sum, { x, y }, index) => {
		const next = points[(index + 1) % points.length];
		return sum + x * next.y - next.x * y;
	}, 0);

/** How far `point` is from the straight piece from `a` to `b`. */
function off(point: Point, a: Point, b: Point) {
	const dx = b.x - a.x;
	const dy = b.y - a.y;
	const along = Math.min(
		1,
		Math.max(
			0,
			((point.x - a.x) * dx + (point.y - a.y) * dy) / (dx * dx + dy * dy || 1),
		),
	);
	return Math.hypot(point.x - a.x - along * dx, point.y - a.y - along * dy);
}

function isInside(point: Point, polygon: readonly Point[]) {
	let isIn = false;
	for (let index = 0; index < polygon.length; index++) {
		const a = polygon[index];
		const b = polygon[(index + 1) % polygon.length];
		if (
			a.y > point.y !== b.y > point.y &&
			point.x < a.x + ((point.y - a.y) / (b.y - a.y)) * (b.x - a.x)
		)
			isIn = !isIn;
	}
	return isIn;
}

const isCrossed = (a: Point, b: Point, c: Point, d: Point) => {
	const side = (p: Point, q: Point, r: Point) =>
		Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x));
	return side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;
};

test("in a stem the two strands are straight and 1.6 apart, and their pairs 1 apart", () => {
	const { at } = drawn("((((....))))");
	for (let pair = 0; pair < 4; pair++) {
		expect(apart(at(1 + pair), at(12 - pair))).toBeCloseTo(1.6);
		expect(at(1 + pair).x).toBeCloseTo(at(1).x);
		expect(at(1 + pair).y).toBeCloseTo(at(1).y - pair);
	}
});

test("from 5′ to 3′ the chain runs clockwise, with the outer line at the bottom", () => {
	for (const notation of [
		"((((....))))",
		"..(((...)))...((((...))))..",
		"((((..((...))..((...))..))))",
	]) {
		const { bases } = drawn(notation);
		expect(turnOf(bases)).toBeGreaterThan(0);
		expect(Math.max(...bases.map(({ y }) => y))).toBeLessThanOrEqual(1e-9);
	}
});

test("a structure without a pair is one straight line, 5′ at the left, and an empty one is nothing", () => {
	const { bases, outward, box, parts } = drawn(".".repeat(200));
	bases.forEach((base, index) => {
		expect(base).toEqual({ x: index, y: 0 });
	});
	expect(outward[0]).toEqual({ x: 0, y: 1 });
	expect(box).toEqual({ x: 0, y: 0, width: 199, height: 0 });
	expect(parts).toHaveLength(1);

	const empty = drawn("");
	expect(empty.bases).toEqual([]);
	expect(empty.parts).toEqual([]);
	expect(empty.box).toEqual({ x: 0, y: 0, width: 0, height: 0 });
});

test("outer stems stand up from one line in the order of the chain, with the linker and both ends on it", () => {
	const { at } = drawn("..(((...)))...((((...))))..");
	for (const position of [1, 2, 3, 11, 12, 13, 14, 15, 25, 26, 27])
		expect(at(position).y).toBeCloseTo(0);
	const along = [1, 2, 3, 11, 12, 13, 14, 15, 25, 26, 27].map((p) => at(p).x);
	expect(along).toEqual([...along].sort((a, b) => a - b));
	expect(at(4).y).toBeCloseTo(-1);
});

test("outer stems that follow each other stand side by side without a long step between them", () => {
	const drawing = drawn("(((...)))(((...)))");
	expect(apart(drawing.at(9), drawing.at(10))).toBeLessThanOrEqual(1.8);
	expect(drawing.at(10).x).toBeGreaterThan(drawing.at(9).x);
});

test("a bulge of one base, on either side, leaves its stem straight", () => {
	for (const [notation, bulged, first, last] of [
		["(((.(((....))))))", 4, 1, 7],
		["((((((....))).)))", 14, 1, 6],
	] as const) {
		const { at } = drawn(notation);
		expect(at(last).x).toBeCloseTo(at(first).x);
		// The bulged base stands out to the side of the stem.
		expect(Math.abs(at(bulged).x - 0.8 - at(first).x)).toBeGreaterThan(1.2);
	}
});

test("an internal loop with as many bases on each side goes straight on", () => {
	const { at } = drawn("(((..(((....)))..)))");
	expect(at(6).x).toBeCloseTo(at(1).x);
	expect(at(8).x).toBeCloseTo(at(1).x);
	expect(at(15).x).toBeCloseTo(at(20).x);
});

test("the unpaired bases of a loop stand evenly on a circle, about 1 apart", () => {
	const drawing = drawn("((((...............))))");
	const loop = Array.from({ length: 17 }, (_, index) => drawing.at(4 + index));
	const centre = drawing.parts[1].label;
	const radius = apart(centre, loop[0]);
	for (const base of loop) expect(apart(centre, base)).toBeCloseTo(radius);
	for (let index = 1; index < 16; index++)
		expect(apart(loop[index], loop[index + 1])).toBeCloseTo(1);
});

test("the arms of yeast tRNA-Phe point left, up and right from its multiloop: a cloverleaf", () => {
	const drawing = drawn(
		"(((((((..((((........)))).((((.........)))).....(((((.......))))))))))))....",
	);
	const towards = (
		from: number,
		to: number,
		fromToo: number,
		toToo: number,
	) => {
		const start = drawing.at(from);
		const startToo = drawing.at(fromToo);
		const end = drawing.at(to);
		const endToo = drawing.at(toToo);
		const x = end.x + endToo.x - start.x - startToo.x;
		const y = end.y + endToo.y - start.y - startToo.y;
		return (Math.atan2(y, x) * 180) / Math.PI;
	};
	// 0 is to the right and -90 upwards.
	expect(Math.abs(towards(10, 13, 25, 22))).toBeGreaterThan(155);
	expect(towards(27, 30, 43, 40)).toBeGreaterThan(-115);
	expect(towards(27, 30, 43, 40)).toBeLessThan(-65);
	expect(Math.abs(towards(49, 53, 65, 61))).toBeLessThan(35);
	// The stem that closes it stands upright on the line.
	expect(towards(1, 7, 72, 66)).toBeCloseTo(-90);
});

test("pairs that cross do not change where the bases stand", () => {
	const knotted = drawn("(((((..[[[..)))))..]]]..");
	const plain = drawn("(((((.......))))).......");
	expect(knotted.bases).toEqual(plain.bases);
	const knot = knotted.parts.find(
		({ element }) => element.kind === "pseudoknot",
	);
	expect(knot?.outlines).toHaveLength(2);
});

test("a hairpin loop of no bases and a stem of one pair are drawn like any other", () => {
	for (const notation of [
		"((()))",
		"()",
		"(....)",
		"(.)",
		"((((()))..(())))",
		"()()()",
		"(()()())",
		"(.(...).)",
	]) {
		const { bases, outward, parts } = drawn(notation);
		for (const point of [...bases, ...outward, ...parts.map((p) => p.label)])
			expect(Number.isFinite(point.x + point.y)).toBe(true);
		for (let i = 0; i < bases.length; i++)
			for (let j = i + 1; j < bases.length; j++)
				expect(apart(bases[i], bases[j])).toBeGreaterThanOrEqual(0.8);
	}
});

test("every base has a unit vector, and on a loop it points away from the middle", () => {
	const { elements, bases, outward, parts } = drawn(
		"..((((..((...))..((....))..))))..",
	);
	for (const vector of outward)
		expect(Math.hypot(vector.x, vector.y)).toBeCloseTo(1);
	for (const { element } of parts) {
		if (element.kind !== "hairpin" && element.kind !== "multiloop") continue;
		const own = element.ranges.flatMap(([from, to]) =>
			Array.from({ length: to - from + 1 }, (_, step) => from + step),
		);
		const round = [...own, ...element.closing.flat()].map((p) => bases[p - 1]);
		const middle = {
			x: round.reduce((sum, { x }) => sum + x, 0) / round.length,
			y: round.reduce((sum, { y }) => sum + y, 0) / round.length,
		};
		for (const position of own) {
			const base = bases[position - 1];
			const vector = outward[position - 1];
			expect(
				vector.x * (base.x - middle.x) + vector.y * (base.y - middle.y),
			).toBeGreaterThan(0);
		}
	}
	expect(elements.list.length).toBe(parts.length);
});

test("each part has an outline round its own bases, about half a unit out, and a place for its name", () => {
	const { elements, at, parts } = drawn(
		"..((((.[[[..((...))..((....))..))))..]]]..",
	);
	expect(parts.map(({ element }) => element)).toEqual(elements.list);
	for (const { element, outlines, label } of parts) {
		expect(Number.isFinite(label.x + label.y)).toBe(true);
		for (const [from, to] of element.ranges)
			for (let position = from; position <= to; position++) {
				const holding = outlines.filter((o) => isInside(at(position), o));
				expect(holding.length, `${element.name}, base ${position}`).toBe(1);
				const [outline] = holding;
				const nearest = Math.min(
					...outline.map((corner, index) =>
						off(at(position), corner, outline[(index + 1) % outline.length]),
					),
				);
				expect(nearest).toBeGreaterThan(0.45);
			}
	}
});

test("the same structure is drawn the same way every time", () => {
	const notation = structureOf(11, 400);
	expect(drawn(notation)).toMatchObject({
		bases: drawn(notation).bases,
		outward: drawn(notation).outward,
		parts: drawn(notation).parts,
	});
});

// --- Structures made by chance ---

/** The same numbers every time. */
function chance(seed: number) {
	let state = seed;
	return () => {
		state = (state * 48271) % 2147483647;
		return state / 2147483647;
	};
}

/**
 * Stems, some of one pair, with hairpin loops, bulges, internal loops and multiloops of up to `branches` stems, nested, in
 * about `length` bases.
 */
function structureOf(seed: number, length: number, branches = 4): string {
	const random = chance(seed);
	const between = (from: number, to: number) =>
		from + Math.floor(random() * (to - from + 1));
	const dots = (n: number) => ".".repeat(n);
	const stem = (room: number): string => {
		const pairs = between(1, 8);
		const rest = room - 2 * pairs;
		const kind = random();
		let loop: string;
		if (rest < 14) loop = dots(between(0, Math.max(3, Math.min(9, rest))));
		else if (kind < 0.1) loop = dots(between(1, 4)) + stem(rest - 4);
		else if (kind < 0.2) loop = stem(rest - 4) + dots(between(1, 4));
		else if (kind < 0.45)
			loop = dots(between(1, 6)) + stem(rest - 8) + dots(between(1, 6));
		else {
			const count = between(2, branches);
			loop = dots(between(0, 3));
			for (let branch = 0; branch < count; branch++)
				loop += stem(rest / count) + dots(between(0, 3));
		}
		return "(".repeat(pairs) + loop + ")".repeat(pairs);
	};
	let structure = dots(between(0, 5));
	while (structure.length < length - 12)
		structure += stem(length - structure.length) + dots(between(0, 6));
	return structure;
}

let made: Drawn[] | undefined;
/** Three hundred structures of 20 to 400 bases, a third of them with multiloops of many branches. */
const manyDrawn = () => {
	made ??= Array.from({ length: 300 }, (_, index) =>
		drawn(structureOf(index + 1, 20 + ((index * 37) % 381), index % 3 ? 4 : 9)),
	);
	return made;
};

/** The structures in which `find` finds something, with what it found first. */
const faultsIn = (find: (drawing: Drawn) => string | undefined) =>
	manyDrawn().flatMap((drawing) => {
		const fault = find(drawing);
		return fault ? [`${fault} in ${drawing.notation}`] : [];
	});

test("in structures made by chance, no two bases stand closer than 0.8", () => {
	expect(
		faultsIn(({ bases }) => {
			for (let i = 0; i < bases.length; i++)
				for (let j = i + 1; j < bases.length; j++)
					if (apart(bases[i], bases[j]) < 0.8) return `${i + 1} by ${j + 1}`;
		}),
	).toEqual([]);
});

test("no base stands inside a stem that is not its own", () => {
	expect(
		faultsIn(({ elements, bases, at }) => {
			for (const stem of elements.list) {
				if (stem.kind !== "stem" || stem.pairs.length < 2) continue;
				const [i, j] = stem.pairs[0];
				const [p, q] = stem.pairs[stem.pairs.length - 1];
				const quad = [at(i), at(p), at(q), at(j)];
				for (let position = 1; position <= bases.length; position++)
					if (
						elements.at(position).element !== stem &&
						isInside(at(position), quad)
					)
						return `${position} in ${stem.name}`;
			}
		}),
	).toEqual([]);
});

test("no base stands on the chain between two other bases", () => {
	expect(
		faultsIn(({ bases }) => {
			for (let i = 0; i + 1 < bases.length; i++)
				for (let k = 0; k < bases.length; k++)
					if (
						k !== i &&
						k !== i + 1 &&
						off(bases[k], bases[i], bases[i + 1]) < 0.3
					)
						return `${k + 1} on ${i + 1}-${i + 2}`;
		}),
	).toEqual([]);
});

test("the chain never crosses itself", () => {
	expect(
		faultsIn(({ bases }) => {
			for (let i = 0; i + 1 < bases.length; i++)
				for (let j = i + 2; j + 1 < bases.length; j++)
					if (isCrossed(bases[i], bases[i + 1], bases[j], bases[j + 1]))
						return `${i + 1} across ${j + 1}`;
		}),
	).toEqual([]);
});

test("unpaired bases of two different loops stand at least 1 apart", () => {
	expect(
		faultsIn(({ elements, bases, at }) => {
			const loose = bases.flatMap((_, index) => {
				const { element } = elements.at(index + 1);
				return element.kind === "stem" ? [] : [[index + 1, element] as const];
			});
			// Across a single pair, two loops are as close as the chain makes them.
			for (const [p, loop] of loose)
				for (const [q, other] of loose)
					if (loop !== other && q - p > 4 && apart(at(p), at(q)) < 1)
						return `${p} by ${q}`;
		}),
	).toEqual([]);
});

test("in stems, hairpin loops and bulges no step of the chain is longer than 1.8", () => {
	expect(
		faultsIn((drawing) => {
			const { elements } = drawing;
			for (const [index, step] of stepsOf(drawing).entries()) {
				if (step <= 1.8) continue;
				const before = elements.at(index + 1).element;
				const after = elements.at(index + 2).element;
				if (
					before === after
						? before.kind === "stem"
						: [before.kind, after.kind].some(
								(kind) => kind === "hairpin" || kind === "bulge",
							)
				)
					return `a long step after ${index + 1}`;
			}
		}),
	).toEqual([]);
});

test("a small structure has no step over 1.8 anywhere, the design's example and a three-way junction among them", () => {
	for (const notation of [
		"(((((((..((((((..........))))))..((((((((...........)))))))).....)))))))",
		"(((((((..((((........)))).((((.........)))).....(((((.......))))))))))))....",
		"(((((..((((....))))..((((....))))..)))))",
		"((((..((...((((....))))...))..))))",
	])
		expect(Math.max(...stepsOf(drawn(notation)))).toBeLessThanOrEqual(1.8);
});

test("a loop that had to be widened stretches the chain, and in these structures never by more than 40 units a step", () => {
	expect(
		faultsIn((drawing) => {
			const longest = Math.max(0, ...stepsOf(drawing));
			if (longest > 40) return `a step of ${longest.toFixed(0)}`;
		}),
	).toEqual([]);
});

test("5,000 bases are drawn in a moment, also where loops are nested over a thousand deep", () => {
	for (const notation of [
		structureOf(5, 5000),
		`${"(.".repeat(1600)}....${")".repeat(1600)}`,
		`${"(.".repeat(1200)}....${".)".repeat(1200)}`,
	]) {
		const started = performance.now();
		drawn(notation);
		// Half a second on a desktop of today; a shared test machine is allowed four times that.
		expect(performance.now() - started).toBeLessThan(2000);
	}
});
