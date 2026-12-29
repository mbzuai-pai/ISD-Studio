// A model made by rule from a secondary structure, for the development page and its tests: helices of the A form that stand round
// their loops. No molecule looks exactly like this, but its helices have the turns, the grooves and the tilted bases of RNA.

import { elementsOf, type SecondaryStructure } from "../../structure/elements";
import {
	type Atom,
	add,
	cross,
	dot,
	type Linked,
	length,
	less,
	type Model,
	mean,
	type Residue,
	times,
	unit,
	type Vec,
} from "../model";

/** A helix of the A form, in ångströms and degrees. */
const RISE = 2.81;
const TWIST = (32.7 * Math.PI) / 180;
/** Atoms of a nucleotide in the frame of its helix: how far out, how far round from the middle of its pair, and how far up. */
type Polar = readonly [out: number, round: number, up: number];
const BACKBONE: Record<string, Polar> = {
	P: [8.7, 70.5, -3.75],
	"O5'": [8.4, 62, -2.6],
	"C5'": [9.2, 55, -1.7],
	"C4'": [9.6, 46.5, -2.5],
	"C3'": [8.9, 38, -3.3],
	"O3'": [8.6, 31, -2.2],
	"C2'": [8.9, 32, -4.3],
	"C1'": [8.7, 33, -1.6],
};
/** The rings of a base in its own plane: along the way from the sugar to the partner, and across it. */
const LARGE: Record<string, readonly [number, number]> = {
	N9: [1.47, 0],
	C8: [2.25, 1.12],
	N7: [3.54, 0.84],
	C5: [3.56, -0.55],
	C6: [4.6, -1.47],
	N1: [4.23, -2.78],
	C2: [2.92, -3.1],
	N3: [1.88, -2.3],
	C4: [2.28, -1.03],
};
const SMALL: Record<string, readonly [number, number]> = {
	N1: [1.47, 0],
	C2: [2.15, -1.21],
	N3: [3.51, -1.16],
	C4: [4.24, 0.01],
	C5: [3.5, 1.23],
	C6: [2.14, 1.18],
};

/** A nucleotide whose sugar is here, with its base towards `inward`; `up` is across the plate. */
function nucleotide(
	letter: string,
	number: number,
	backbone: readonly [string, Vec][],
	inward: Vec,
	up: Vec,
): Residue {
	const sugar = backbone.find(([name]) => name === "C1'")?.[1] ?? [0, 0, 0];
	const x = unit(inward);
	const y = unit(cross(up, x));
	const ring = "AG".includes(letter) ? LARGE : SMALL;
	const atoms = [
		...backbone,
		...Object.entries(ring).map(([name, [a, b]]): [string, Vec] => [
			name,
			add(sugar, add(times(x, a), times(y, b))),
		]),
	].map(
		([name, [px, py, pz]]): Atom => ({
			name,
			element: name[0],
			x: px,
			y: py,
			z: pz,
		}),
	);
	return {
		number: `${number}`,
		name: letter,
		letter,
		kind: "nucleotide",
		atoms,
	};
}

/** Its stems, without pseudoknots: those would need the helices to be where they are in the molecule. */
export function made(
	name: string,
	{ sequence, pairs }: SecondaryStructure,
): Model {
	const partners = new Map(
		elementsOf({ sequence, pairs }).list.flatMap((element) =>
			element.kind === "stem"
				? element.pairs.flatMap(([i, j]): [number, number][] => [
						[i, j],
						[j, i],
					])
				: [],
		),
	);
	const partner = (position: number) => partners.get(position);
	const residues: Residue[] = [];

	/** A pair of a helix that stands at the origin and goes up along y. */
	const paired = (first: number, second: number, step: number) => {
		const turn = step * TWIST;
		const point = ([out, round, up]: Polar, side: 1 | -1): Vec => {
			const angle = turn - (side * round * Math.PI) / 180;
			// Along y, so that the other two directions are z and x.
			return [
				out * Math.sin(angle),
				step * RISE + side * up,
				out * Math.cos(angle),
			];
		};
		const strand = (position: number, side: 1 | -1) => {
			const backbone = Object.entries(BACKBONE).map(
				([atom, polar]): [string, Vec] => [atom, point(polar, side)],
			);
			return nucleotide(
				sequence[position - 1],
				position,
				backbone,
				less(
					point(BACKBONE["C1'"], side === 1 ? -1 : 1),
					point(BACKBONE["C1'"], side),
				),
				[0, side, 0],
			);
		};
		return [strand(first, 1), strand(second, -1)] as const;
	};
	const placeOf = ({ atoms }: Residue, name: string): Vec => {
		const { x, y, z } = atoms.find((atom) => atom.name === name) as Atom;
		return [x, y, z];
	};
	const loose = (position: number, at: Vec, along: Vec, out: Vec) => {
		const up = unit(cross(along, out));
		const place = (a: number, b: number, c: number) =>
			add(add(at, times(along, a)), add(times(out, b), times(up, c)));
		residues[position - 1] = nucleotide(
			sequence[position - 1],
			position,
			[
				["P", place(0, 0, 0)],
				["O5'", place(1.2, 0.8, 0.4)],
				["C5'", place(2.2, 0.7, -0.4)],
				["C4'", place(3.2, 1.6, 0.2)],
				["C3'", place(4.3, 0.9, 0.7)],
				["O3'", place(5.1, 0.2, 0.2)],
				["C2'", place(4.2, 2.1, 1.4)],
				["C1'", place(3.3, 2.9, 0.9)],
			],
			out,
			along,
		);
	};

	type Item = { from: number; to: number; isStem: boolean };
	const itemsIn = (from: number, to: number) => {
		const items: Item[] = [];
		for (let i = from; i <= to; i++) {
			const end = partner(i);
			const isStem = end !== undefined && end > i && end <= to;
			items.push({ from: i, to: isStem ? end : i, isStem });
			if (isStem) i = end;
		}
		return items;
	};
	/** From one phosphorus to the next one, from the end of a strand to it, and from strand to strand at either end of a helix. */
	const [STEP, LINK] = [5.9, 1.9];
	const sample = paired(1, 1, 0);
	const FOOT = length(less(placeOf(sample[1], "O3'"), placeOf(sample[0], "P")));
	const HEAD = length(less(placeOf(sample[1], "P"), placeOf(sample[0], "O3'")));

	/**
	 * What lies between two positions, all round a circle. It begins at the end of one strand of the helix below, and ends at the
	 * phosphorus of the other one. What no helix closes goes round most of a circle.
	 */
	const inside = (
		from: number,
		to: number,
		begin: Vec,
		right: Vec,
		up: Vec,
		isClosed: boolean,
	) => {
		const items = itemsIn(from, to);
		if (items.length === 0) return;
		const chords: number[] = [];
		items.forEach((item, i) => {
			const before = items[i - 1];
			if (i > 0 || isClosed)
				chords.push(!before || before.isStem ? LINK : STEP);
			if (item.isStem) chords.push(FOOT);
		});
		if (isClosed) chords.push(items[items.length - 1].isStem ? LINK : STEP);
		const own = isClosed ? HEAD : 0;
		const whole = isClosed ? 2 * Math.PI : Math.min(5, chords.length * 0.35);
		const angleOf = (chord: number, radius: number) =>
			2 * Math.asin(Math.min(1, chord / 2 / radius));
		// The larger the circle, the less of it they take.
		let [small, large] = [Math.max(own, ...chords, 6) / 2, 5000];
		for (let turn = 0; turn < 60; turn++) {
			const radius = (small + large) / 2;
			const all = chords.reduce(
				(sum, chord) => sum + angleOf(chord, radius),
				angleOf(own, radius),
			);
			if (all > whole) small = radius;
			else large = radius;
		}
		const radius = large;
		const half = angleOf(own, radius) / 2;
		const middle = add(
			add(begin, times(right, own / 2)),
			times(up, radius * Math.cos(half)),
		);
		let angle = -half;
		/** On the circle: 0 is where the helix below is, and it goes on to the left and up. */
		const outAt = (at: number) =>
			add(times(right, Math.sin(at)), times(up, -Math.cos(at)));
		const on = (at: number) => add(middle, times(outAt(at), radius));
		let next = 0;
		const goes = () => {
			const from = angle;
			angle -= angleOf(chords[next++], radius);
			return [from, angle] as const;
		};
		items.forEach((item, i) => {
			if (i > 0 || isClosed) goes();
			if (item.isStem) {
				const [a, b] = goes();
				stem(item.from, item.to, on(a), on(b), outAt((a + b) / 2));
			} else {
				const ahead = angle - angleOf(STEP, radius);
				loose(
					item.from,
					on(angle),
					unit(less(on(ahead), on(angle))),
					outAt(angle),
				);
			}
		});
	};
	/** A helix whose strands begin and end at these two places. */
	const stem = (from: number, to: number, begin: Vec, end: Vec, out: Vec) => {
		let pairs = 1;
		while (partner(from + pairs) === to - pairs && from + pairs < to - pairs)
			pairs++;
		const upright = Array.from({ length: pairs }, (_, k) =>
			paired(from + k, to - k, k),
		);
		const [first, last] = [
			placeOf(upright[0][0], "P"),
			placeOf(upright[0][1], "O3'"),
		];
		const basis = (right: Vec, up: Vec) => {
			const x = unit(right);
			const y = unit(less(up, times(x, dot(x, up))));
			return [x, y, cross(x, y)] as const;
		};
		const own = basis(less(last, first), [0, 1, 0]);
		const theirs = basis(less(end, begin), out);
		const moved = (place: Vec) => {
			const at = less(place, first);
			return own.reduce(
				(sum, axis, k) => add(sum, times(theirs[k], dot(axis, at))),
				begin,
			);
		};
		for (const [i, residue] of upright.flat().entries())
			residues[(i % 2 ? to - (i - 1) / 2 : from + i / 2) - 1] = {
				...residue,
				atoms: residue.atoms.map((atom) => {
					const [x, y, z] = moved([atom.x, atom.y, atom.z]);
					return { ...atom, x, y, z };
				}),
			};
		const [left, right] = [
			placeOf(residues[from + pairs - 2], "O3'"),
			placeOf(residues[to - pairs], "P"),
		];
		const along = less(moved([0, 1, 0]), moved([0, 0, 0]));
		const [x, y] = basis(less(right, left), along);
		inside(from + pairs, to - pairs, left, x, y, true);
	};
	inside(1, sequence.length, [0, 0, 0], [1, 0, 0], [0, 1, 0], false);
	return { name, chains: [{ id: "A", residues }] };
}

/** A model of this record, every residue of it at its place. */
export const modelOf = (
	record: SecondaryStructure & { name: string },
): Linked => {
	const model = made(record.name, record);
	return { model, positions: model.chains[0].residues.map((_, i) => i + 1) };
};

const atom = (name: string, element: string, [x, y, z]: Vec): Atom => ({
	name,
	element,
	x,
	y,
	z,
});
/**
 * The same as files from a crystal are: the RNA is there twice and begins with number 101, 17 to 19 could not be seen in the first
 * copy, one base is modified, and a piece of a protein, a small molecule and an ion are with them.
 */
export const complexOf = (
	record: SecondaryStructure & { name: string },
): Linked => {
	const [{ residues: whole }] = made(record.name, record).chains;
	const all = whole.flatMap(({ atoms }) => atoms);
	const ends = (k: "x" | "z") => [
		Math.min(...all.map((one) => one[k])),
		Math.max(...all.map((one) => one[k])),
	];
	const [[left, right], [back, front]] = [ends("x"), ends("z")];
	const beside = right - left + 24;
	const first = whole.flatMap((residue, i) =>
		i >= 16 && i < 19
			? []
			: [
					{
						...residue,
						number: `${i + 101}`,
						...(i === 7 && { name: "PSU", isModified: true }),
					},
				],
	);
	const second = whole.map((residue, i) => ({
		...residue,
		number: `${i + 101}`,
		atoms: residue.atoms.map((one) => ({ ...one, x: one.x + beside })),
	}));
	const helix = (i: number, out: number, round: number, up: number): Vec => {
		const angle = (i * 100 + round) * (Math.PI / 180);
		return [
			(left + right) / 2 + out * Math.cos(angle),
			i * 1.5 + up,
			front + 14 + out * Math.sin(angle),
		];
	};
	const protein = Array.from("MKRLAEDGHR", (letter, i): Residue => {
		const names: { [letter: string]: string } = {
			M: "MET",
			K: "LYS",
			R: "ARG",
			L: "LEU",
			A: "ALA",
			E: "GLU",
			D: "ASP",
			G: "GLY",
			H: "HIS",
		};
		return {
			number: `${i + 1}`,
			name: names[letter],
			letter,
			kind: "amino",
			atoms: [
				atom("N", "N", helix(i, 1.5, -28, -0.9)),
				atom("CA", "C", helix(i, 2.3, 0, 0)),
				atom("C", "C", helix(i, 1.6, 26, 1.1)),
				atom("O", "O", helix(i, 2, 24, 2.3)),
			],
		};
	});
	const ring = Array.from({ length: 6 }, (_, i) => {
		const angle = (i * Math.PI) / 3;
		return atom(`C${i + 1}`, "C", [
			(left + right) / 2 + 1.4 * Math.cos(angle),
			1.4 * Math.sin(angle),
			back - 9,
		]);
	});
	const others: Residue[] = [
		{ number: "201", name: "BNZ", letter: "N", kind: "other", atoms: ring },
		{
			number: "202",
			name: "MG",
			letter: "N",
			kind: "other",
			atoms: [atom("MG", "MG", [(left + right) / 2 + 6, 4, back - 9])],
		},
	];
	const numbered = (residues: readonly Residue[]) =>
		residues.map(({ number }) => Number(number) - 100);
	const none = (residues: readonly Residue[]) => residues.map(() => undefined);
	return {
		model: {
			name: `${record.name}, crystal`,
			chains: [
				{ id: "A", residues: first },
				{ id: "B", residues: second },
				{ id: "P", residues: protein },
				{ id: "L", residues: others },
			],
		},
		positions: [
			...numbered(first),
			...numbered(second),
			...none(protein),
			...none(others),
		],
	};
};

/** These atoms, brought to this place and from there back along the way that they came until they touch nothing nearer than this. */
const beside = (
	group: readonly Residue[],
	place: Vec,
	way: Vec,
	others: readonly Residue[],
	nearest: number,
): Residue[] => {
	const theirs = others.flatMap(({ atoms }) => atoms);
	const own = group.flatMap(({ atoms }) => atoms);
	const start = less(place, mean(own.map(({ x, y, z }): Vec => [x, y, z])));
	const at = (far: number) => add(start, times(way, far));
	const isFree = (far: number) => {
		const [right, up, front] = at(far);
		return own.every(({ x, y, z }) =>
			theirs.every(
				(one) =>
					Math.hypot(x + right - one.x, y + up - one.y, z + front - one.z) >=
					nearest,
			),
		);
	};
	let far = 0;
	while (!isFree(far) && far < 60) far += 0.1;
	const [right, up, front] = at(far);
	return group.map((residue) => ({
		...residue,
		atoms: residue.atoms.map((one) => ({
			...one,
			x: one.x + right,
			y: one.y + up,
			z: one.z + front,
		})),
	}));
};
/**
 * The same file, but what is in it besides the RNA touches the first copy: the small molecule lies on two bases of the first hairpin
 * loop, the ion is at the backbone, and the protein lies beside a stem.
 */
export const boundOf = (
	record: SecondaryStructure & { name: string },
): Linked => {
	const linked = complexOf(record);
	const [first, second, protein, small] = linked.model.chains;
	const rna = first.residues;
	const middleOf = (from: number, to: number) =>
		mean(
			rna
				.slice(from, to + 1)
				.flatMap(({ atoms }) => atoms.slice(-6))
				.map(({ x, y, z }): Vec => [x, y, z]),
		);
	const [ring, ion] = small.residues;
	const away = (at: Vec, from: Vec) => unit(less(at, from));
	const loop = middleOf(17, 18);
	const [ligand] = beside([ring], loop, away(loop, middleOf(8, 13)), rna, 3.3);
	const back = rna[30].atoms[0];
	const phosphate: Vec = [back.x, back.y, back.z];
	const [magnesium] = beside(
		[ion],
		phosphate,
		away(phosphate, middleOf(28, 32)),
		[...rna, ligand],
		2.1,
	);
	const stem = middleOf(35, 38);
	return {
		...linked,
		model: {
			...linked.model,
			name: `${record.name}, bound`,
			chains: [
				first,
				second,
				{
					...protein,
					residues: beside(
						protein.residues,
						stem,
						[0, 0, 1],
						[...rna, ligand],
						2.9,
					),
				},
				{ ...small, residues: [ligand, magnesium] },
			],
		},
	};
};

/** The same with the RNA there a third time, as a crystal often has it: with one copy hidden there is still more than one to look at. */
export const threeOf = (
	record: SecondaryStructure & { name: string },
): Linked => {
	const { model, positions } = boundOf(record);
	const [first, second] = model.chains;
	const xOf = (at: number) => second.residues[at].atoms[0].x;
	const own = first.residues[0].atoms[0].x;
	return {
		model: {
			name: `${record.name}, three copies`,
			chains: [
				...model.chains,
				{
					id: "C",
					residues: second.residues.map((residue) => ({
						...residue,
						atoms: residue.atoms.map((one) => ({
							...one,
							x: one.x + xOf(0) - own,
						})),
					})),
				},
			],
		},
		positions: [...positions, ...second.residues.map((_, i) => i + 1)],
	};
};
