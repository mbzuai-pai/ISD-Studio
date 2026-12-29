// How near two things of a model come to each other, from atom to atom (docs/design/workspace-interaction.md, section 13, "3D").
import { expect, test } from "@playwright/test";
import type { Residue, Vec } from "../src/viewers/model/model";
import {
	type End,
	endsOf,
	nearest,
	ofBase,
	TOUCHING,
	touching,
} from "../src/viewers/model/near";

/** Atoms anywhere in a cube with this side, three to a residue: the same ones each time. */
function cloudOf(count: number, side: number, seed: number, first = 0) {
	let now = seed;
	const next = () => {
		now = (now * 48_271) % 2_147_483_647;
		return (now / 2_147_483_647 - 0.5) * side;
	};
	return Array.from(
		{ length: count },
		(_, i): End => ({
			residue: first + Math.floor(i / 3),
			atom: `C${i % 3}`,
			at: [next(), next(), next()],
		}),
	);
}
const farOf = ({ at: [a, b, c] }: End, { at: [x, y, z] }: End) =>
	Math.hypot(a - x, b - y, c - z);

test("what touches is found without measuring everything, and is the same as if one did", () => {
	// Around the origin, so that some places are below zero.
	const [ours, theirs] = [cloudOf(900, 60, 7), cloudOf(600, 60, 11, 1000)];
	const near = new Map<string, number>();
	for (const from of ours)
		for (const to of theirs) {
			const [key, far] = [`${from.residue} ${to.residue}`, farOf(from, to)];
			if (far <= TOUCHING && far < (near.get(key) ?? Infinity))
				near.set(key, far);
		}
	const found = touching(ours, theirs);
	expect(near.size).toBeGreaterThan(200);
	expect(
		new Map(
			found.map(({ from, to, far }) => [`${from.residue} ${to.residue}`, far]),
		),
	).toEqual(near);
	// The nearest one first, and what it says is where its atoms are.
	const all = found.map(({ far }) => far);
	expect(all).toEqual([...all].sort((a, b) => a - b));
	expect(found.every(({ from, to, far }) => farOf(from, to) === far)).toBe(
		true,
	);
});

test("the nearest atoms of two things are found however far they are from each other", () => {
	const least = (from: readonly End[], to: readonly End[]) => {
		let best = Infinity;
		for (const one of from)
			for (const other of to) best = Math.min(best, farOf(one, other));
		return best;
	};
	const small = [cloudOf(40, 20, 3), cloudOf(30, 20, 5)] as const;
	expect(nearest(...small)?.far).toBe(least(...small));
	// Of so many not each is measured with each.
	const ours = cloudOf(1500, 80, 13);
	for (const away of [0, 60, 300]) {
		const theirs = cloudOf(900, 30, 17, 1000).map(
			(one): End => ({
				...one,
				at: [one.at[0] + away, one.at[1] - away, one.at[2]],
			}),
		);
		expect(nearest(ours, theirs)?.far, `${away}`).toBeCloseTo(
			least(ours, theirs),
			9,
		);
	}
	expect(nearest(ours, [])).toBeUndefined();
	expect(nearest([], ours)).toBeUndefined();
});

test("hydrogens are not measured from, and between neighbours only the bases are", () => {
	/** Each at its place on a line, in ångströms. */
	const residue = (atoms: Record<string, number>): Residue => ({
		number: "1",
		name: "C",
		letter: "C",
		kind: "nucleotide",
		isModified: false,
		atoms: Object.entries(atoms).map(([name, x]) => ({
			name,
			element: name === "D5" ? "D" : name.charAt(0),
			x,
			y: 0,
			z: 0,
		})),
	});
	const names = (all: readonly End[]) => all.map(({ atom }) => atom);
	const all = endsOf(
		[
			// The phosphate is folded back to the base here: what is not bound to the ring is not of it, however near.
			residue({
				P: 5.2,
				OP1: 6.6,
				O2P: 3.7,
				"O5'": -4,
				"C1*": -1.5,
				N1: 0,
				O2: 1.3,
				C5: 1.4,
				H5: 1.4,
				D5: 1.4,
				CM5: -1.4,
			}),
			residue({ P: 9, "O5'": 10 }),
		],
		[0, 1],
	);
	expect(names(all)).toEqual([
		"P",
		"OP1",
		"O2P",
		"O5'",
		"C1*",
		"N1",
		"O2",
		"C5",
		"CM5",
		"P",
		"O5'",
	]);
	expect(names(ofBase(all)).sort()).toEqual(["C5", "CM5", "N1", "O2"]);
	// A model that has the backbone only has none.
	expect(ofBase(all.filter(({ residue }) => residue === 1))).toEqual([]);
});

test("a ribosome is measured in the time of a click", () => {
	const [ours, theirs] = [cloudOf(100_000, 220, 19), cloudOf(60_000, 220, 23)];
	const from = performance.now();
	expect(touching(ours, theirs).length).toBeGreaterThan(1000);
	expect(performance.now() - from).toBeLessThan(4000);
	const again = performance.now();
	nearest(ours, theirs.slice(0, 1));
	expect(performance.now() - again).toBeLessThan(200);
	// A protein that is far away from the RNA takes no longer: residues of twenty atoms, 1,500 of the one and 1,000 of the other.
	const residuesIn = (ends: readonly End[]) =>
		ends.map((one, i): End => {
			const first = ends[i - (i % 20)].at;
			const at = one.at.map((x, k) => first[k] + (x % 5)) as unknown as Vec;
			return { ...one, at, residue: Math.floor(i / 20) };
		});
	const rna = residuesIn(cloudOf(30_000, 100, 29));
	const protein = residuesIn(cloudOf(20_000, 60, 31)).map(
		(one): End => ({ ...one, at: [one.at[0] + 200, one.at[1], one.at[2]] }),
	);
	const last = performance.now();
	const found = nearest(rna, protein);
	expect(performance.now() - last).toBeLessThan(700);
	expect(found?.far).toBeGreaterThan(TOUCHING);
});
