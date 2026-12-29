// What an RNA's secondary structure consists of: stems and loops, by name (docs/design/workspace-interaction.md, section 13,
// "Names and numbers"). Pure: it imports nothing from React or the DOM, so the views, the selection bar and the tests ask the
// same functions.
//
// A planar drawing can show only pairs that do not cross. So the pairs are split by whole helices: the nested ones, of which
// stems and loops are made, and the crossing ones (pseudoknots), which a view draws as lines over the drawing.

/** Positions are 1-based, as everywhere a person sees them. */
export type SecondaryStructure = {
	sequence: string;
	/** Base pairs, each once, in any order. A base is in one pair at the most. */
	pairs: readonly (readonly [number, number])[];
};

/** The 5′ base first. */
export type Pair = readonly [number, number];
/** Inclusive. */
export type Range = readonly [number, number];

export type HelixElement = {
	kind: "stem" | "pseudoknot";
	name: string;
	/** The 5′ strand, then the 3′ strand. */
	ranges: readonly Range[];
	/** From the outermost pair inwards. */
	pairs: readonly Pair[];
};

export type LoopElement = {
	kind:
		| "hairpin"
		| "bulge"
		| "internal"
		| "multiloop"
		| "fivePrimeEnd"
		| "threePrimeEnd"
		| "linker"
		| "unpaired"
		/** Nobody has said what the base belongs to. */
		| "unknown";
	name: string;
	/** Its unpaired bases only; a loop may have none. */
	ranges: readonly Range[];
	/**
	 * The pairs around it. For a loop: the pair that closes it, then those of the stems that leave it. For an end or a linker:
	 * the outer pairs of the stems that it touches.
	 */
	closing: readonly Pair[];
};

export type StructureElement = HelixElement | LoopElement;

export type Place = {
	/** Its stem, or the loop (end, linker) that it lies in by the nested pairs. */
	element: StructureElement;
	partner: number | null;
	/** Whether its pair is one that the drawing cannot show. */
	isCrossing: boolean;
	/** The crossing helix that it is in as well. */
	pseudoknot: HelixElement | null;
};

export type StructureElements = {
	length: number;
	/** Whether anybody has given the structure: without one a base is neither paired nor unpaired, and has no stem or loop. */
	isKnown: boolean;
	/** In the order in which they begin along the sequence. */
	list: readonly StructureElement[];
	/** By 5′ base, as are the crossing ones. */
	nested: readonly Pair[];
	crossing: readonly Pair[];
	at(position: number): Place;
};

export const OPENING = "([{<ABCDEFGHIJKLMNOPQRSTUVWXYZ";
export const CLOSING = ")]}>abcdefghijklmnopqrstuvwxyz";
/** As the service reads them: `docs/design/workspace-protocol-details.md`, "Structures". */
const UNPAIRED = ".-,";

export function pairsOf(dotBracket: string): [number, number][] {
	const open = Array.from(OPENING, (): number[] => []);
	const pairs: [number, number][] = [];
	for (let index = 0; index < dotBracket.length; index++) {
		const sign = dotBracket[index];
		const position = index + 1;
		if (UNPAIRED.includes(sign)) continue;
		const opens = OPENING.indexOf(sign);
		if (opens >= 0) {
			open[opens].push(position);
			continue;
		}
		const closes = CLOSING.indexOf(sign);
		if (closes < 0)
			throw new Error(
				`"${sign}" at position ${position} is not a sign of dot-bracket notation.`,
			);
		const partner = open[closes].pop();
		if (partner === undefined)
			throw new Error(
				`"${sign}" at position ${position} closes a pair that was never opened.`,
			);
		pairs.push([partner, position]);
	}
	open.forEach((left, kind) => {
		if (left.length > 0)
			throw new Error(
				`"${OPENING[kind]}" at position ${left[0]} is never closed.`,
			);
	});
	return pairs.sort((a, b) => a[0] - b[0]);
}

/** Of a record that has a sequence, and no secondary structure. */
export function unknownOf(sequence: string): StructureElements {
	const element: LoopElement = {
		kind: "unknown",
		name: "",
		ranges: [],
		closing: [],
	};
	const place: Place = {
		element,
		partner: null,
		isCrossing: false,
		pseudoknot: null,
	};
	return {
		length: sequence.length,
		isKnown: false,
		list: [],
		nested: [],
		crossing: [],
		at: () => place,
	};
}

/** The partner of each position, 0 where there is none; index 0 is not used. */
function partnersOf({ sequence, pairs }: SecondaryStructure): Int32Array {
	const partner = new Int32Array(sequence.length + 1);
	for (const [first, second] of pairs) {
		for (const position of [first, second])
			if (
				!Number.isInteger(position) ||
				position < 1 ||
				position > sequence.length
			)
				throw new Error(
					`Position ${position} is outside the sequence, which has ${sequence.length} bases.`,
				);
		if (first === second)
			throw new Error(`Position ${first} is paired with itself.`);
		for (const position of [first, second])
			if (partner[position] !== 0)
				throw new Error(`Position ${position} is in two pairs.`);
		partner[first] = second;
		partner[second] = first;
	}
	return partner;
}

/** Stacked pairs without a gap on either side: from (i, j) to (i + size - 1, j - size + 1). */
type Helix = { i: number; j: number; size: number };

function helicesOf(partner: Int32Array): Helix[] {
	const helices: Helix[] = [];
	for (let i = 1; i < partner.length; i++) {
		const j = partner[i];
		if (j < i) continue;
		const last = helices.at(-1);
		if (last && i === last.i + last.size && j === last.j - last.size)
			last.size++;
		else helices.push({ i, j, size: 1 });
	}
	return helices;
}

// Two helices cross as their outer pairs do, because a helix has no gap in which one end of another pair could stand.
const isCrossed = (a: Helix, b: Helix) =>
	(a.i < b.i && b.i < a.j && a.j < b.j) ||
	(b.i < a.i && a.i < b.j && b.j < a.j);

/** Above this a knot is solved greedily: the exact way takes a table of the square of its size. */
const EXACT_LIMIT = 1200;

/**
 * The helices of one knot to keep: none crossing another, with as many pairs as can be. Where two choices have the same number,
 * the one with the helix that starts first wins.
 */
function keptOf(knot: Helix[]): Helix[] {
	if (knot.length > EXACT_LIMIT) {
		const kept: Helix[] = [];
		for (const helix of [...knot].sort((a, b) => b.size - a.size || a.i - b.i))
			if (!kept.some((other) => isCrossed(helix, other))) kept.push(helix);
		return kept;
	}
	// The maximum weight independent set of a circle graph, over the ends of the helices.
	const ends = knot
		.flatMap((helix) => [helix.i, helix.j])
		.sort((a, b) => a - b);
	const indexOf = new Map(ends.map((end, index) => [end, index]));
	const starting = new Map(knot.map((helix) => [helix.i, helix]));
	const count = ends.length;
	const best = new Int32Array((count + 1) * (count + 1));
	const bestOf = (from: number, to: number) =>
		from > to ? 0 : best[from * count + to];
	/** What keeping the helix that starts at `from` is worth, within `from` to `to`. */
	const taking = (from: number, to: number) => {
		const helix = starting.get(ends[from]);
		const mate = helix && (indexOf.get(helix.j) as number);
		if (!helix || mate === undefined || mate > to) return -1;
		return helix.size + bestOf(from + 1, mate - 1) + bestOf(mate + 1, to);
	};
	for (let from = count - 1; from >= 0; from--)
		for (let to = from; to < count; to++)
			best[from * count + to] = Math.max(
				bestOf(from + 1, to),
				taking(from, to),
			);
	const kept: Helix[] = [];
	const open: [number, number][] = [[0, count - 1]];
	for (let next = open.pop(); next; next = open.pop()) {
		const [from, to] = next;
		if (from > to) continue;
		if (taking(from, to) === bestOf(from, to)) {
			const helix = starting.get(ends[from]) as Helix;
			const mate = indexOf.get(helix.j) as number;
			kept.push(helix);
			open.push([from + 1, mate - 1], [mate + 1, to]);
		} else open.push([from + 1, to]);
	}
	return kept;
}

/** Which helices are drawn as crossing. A helix that crosses nothing is in no knot, so it is never one of them. */
function crossingOf(helices: Helix[]): Set<Helix> {
	// Knots are the connected parts of "crosses", and each is solved on its own.
	const group = helices.map((_, index) => index);
	const rootOf = (index: number) => {
		let at = index;
		while (group[at] !== at) {
			group[at] = group[group[at]];
			at = group[at];
		}
		return at;
	};
	const isKnotted = new Uint8Array(helices.length);
	for (let a = 0; a < helices.length; a++)
		// Helices are in the order of their start, so only those that start inside one can cross it from the right.
		for (let b = a + 1; b < helices.length && helices[b].i < helices[a].j; b++)
			if (helices[b].j > helices[a].j) {
				group[rootOf(b)] = rootOf(a);
				isKnotted[a] = 1;
				isKnotted[b] = 1;
			}
	const knots = new Map<number, Helix[]>();
	helices.forEach((helix, index) => {
		if (!isKnotted[index]) return;
		const root = rootOf(index);
		const knot = knots.get(root);
		if (knot) knot.push(helix);
		else knots.set(root, [helix]);
	});
	const crossing = new Set<Helix>();
	for (const knot of knots.values()) {
		const kept = new Set(keptOf(knot));
		for (const helix of knot) if (!kept.has(helix)) crossing.add(helix);
	}
	return crossing;
}

const pairsIn = ({ i, j, size }: Helix): Pair[] =>
	Array.from({ length: size }, (_, step) => [i + step, j - step]);

const rangesIn = ({ i, j, size }: Helix): Range[] => [
	[i, i + size - 1],
	[j - size + 1, j],
];

/** Positions in ascending order, as ranges. */
function rangesOf(positions: number[]): Range[] {
	const ranges: [number, number][] = [];
	for (const position of positions) {
		const last = ranges.at(-1);
		if (last && last[1] === position - 1) last[1] = position;
		else ranges.push([position, position]);
	}
	return ranges;
}

export function elementsOf(structure: SecondaryStructure): StructureElements {
	const length = structure.sequence.length;
	const partner = partnersOf(structure);
	const helices = helicesOf(partner);
	const crossed = crossingOf(helices);
	const stems = helices.filter((helix) => !crossed.has(helix));
	const knots = helices.filter((helix) => crossed.has(helix));

	/** The elements with where they begin, by which they are listed. */
	const found: {
		from: number;
		element: StructureElement;
		bases: number[];
	}[] = [];
	const counts = new Map<string, number>();
	const numbered = (name: string) => {
		const count = (counts.get(name) ?? 0) + 1;
		counts.set(name, count);
		return `${name} ${count}`;
	};
	const helix = (kind: "stem" | "pseudoknot", name: string, of: Helix) => ({
		kind,
		name: numbered(name),
		ranges: rangesIn(of),
		pairs: pairsIn(of),
	});

	const nested = new Int32Array(length + 1);
	for (const stem of stems)
		for (const [i, j] of pairsIn(stem)) {
			nested[i] = j;
			nested[j] = i;
		}
	/** What stands directly between two positions: the unpaired bases and the outer pairs of the stems there. */
	const between = (from: number, to: number) => {
		const unpaired: number[] = [];
		const branches: Pair[] = [];
		for (let position = from; position <= to; position++) {
			if (nested[position] > position) {
				branches.push([position, nested[position]]);
				position = nested[position];
			} else unpaired.push(position);
		}
		return { unpaired, branches };
	};

	for (const stem of stems) {
		found.push({
			from: stem.i,
			element: helix("stem", "Stem", stem),
			bases: pairsIn(stem).flat(),
		});
		const p = stem.i + stem.size - 1;
		const q = stem.j - stem.size + 1;
		const { unpaired, branches } = between(p + 1, q - 1);
		let kind: LoopElement["kind"] = "multiloop";
		let name = "Multiloop";
		if (branches.length === 0) {
			kind = "hairpin";
			name = "Hairpin loop";
		} else if (branches.length === 1) {
			const [k, l] = branches[0];
			const isOneSided = k === p + 1 || l === q - 1;
			kind = isOneSided ? "bulge" : "internal";
			name = isOneSided ? "Bulge" : "Internal loop";
		}
		found.push({
			from: p + 0.5,
			element: {
				kind,
				name: numbered(name),
				ranges: rangesOf(unpaired),
				closing: [[p, q], ...branches],
			},
			bases: unpaired,
		});
	}
	for (const knot of knots)
		found.push({
			from: knot.i,
			element: helix("pseudoknot", "Pseudoknot", knot),
			bases: [],
		});

	const outer = between(1, length).branches;
	const exterior = (
		kind: LoopElement["kind"],
		name: string,
		from: number,
		to: number,
		closing: Pair[],
	) => {
		if (from > to) return;
		const bases = Array.from({ length: to - from + 1 }, (_, at) => from + at);
		found.push({
			from,
			element: { kind, name, ranges: [[from, to]], closing },
			bases,
		});
	};
	if (outer.length === 0) exterior("unpaired", "Unpaired", 1, length, []);
	else {
		exterior("fivePrimeEnd", "5′ end", 1, outer[0][0] - 1, [outer[0]]);
		for (let index = 1; index < outer.length; index++) {
			const from = outer[index - 1][1] + 1;
			const to = outer[index][0] - 1;
			if (from <= to)
				exterior("linker", numbered("Linker"), from, to, [
					outer[index - 1],
					outer[index],
				]);
		}
		const last = outer[outer.length - 1];
		exterior("threePrimeEnd", "3′ end", last[1] + 1, length, [last]);
	}

	found.sort((a, b) => a.from - b.from);
	const list = found.map((entry) => entry.element);
	const elementAt = new Int32Array(length + 1);
	found.forEach(({ bases }, index) => {
		for (const position of bases) elementAt[position] = index;
	});
	const knotAt = new Map<number, HelixElement>();
	for (const element of list)
		if (element.kind === "pseudoknot")
			for (const [i, j] of element.pairs) {
				knotAt.set(i, element);
				knotAt.set(j, element);
			}

	return {
		length,
		isKnown: true,
		list,
		nested: stems.flatMap(pairsIn).sort((a, b) => a[0] - b[0]),
		crossing: knots.flatMap(pairsIn).sort((a, b) => a[0] - b[0]),
		at(position) {
			if (!Number.isInteger(position) || position < 1 || position > length)
				throw new Error(
					`Position ${position} is outside the sequence, which has ${length} bases.`,
				);
			const pseudoknot = knotAt.get(position) ?? null;
			return {
				element: list[elementAt[position]],
				partner: partner[position] || null,
				isCrossing: pseudoknot !== null,
				pseudoknot,
			};
		},
	};
}
