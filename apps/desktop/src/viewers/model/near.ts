// How near one thing of a model comes to another: from atom to atom, as one measures it in any program, and without the hydrogens,
// which most files do not have.
import type { Residue, Vec } from "./model";

/** The two atoms that are nearest to each other, of two residues or of all that was asked about. */
export type Near = {
	/** By their numbers in the whole model. */
	from: End;
	to: End;
	/** In ångströms. */
	far: number;
};
export type End = { residue: number; atom: string; at: Vec };
/** Two measures between the same atoms are the same one. */
export const keyOf = ({ from, to }: Near) =>
	[from, to].map(({ residue, atom }) => `${residue} ${atom}`).join(" ");

/** What comes this near to something touches it, in ångströms. */
export const TOUCHING = 4;
/** Of more pairs of atoms than this not each is measured. */
const MANY = 400_000;

/** The atoms of these residues that are measured from. */
export const endsOf = (residues: readonly Residue[], of: readonly number[]) =>
	of.flatMap((residue) =>
		residues[residue].atoms.flatMap(({ name, element, x, y, z }): End[] =>
			/^[HD]$/i.test(element) ? [] : [{ residue, atom: name, at: [x, y, z] }],
		),
	);
/** The six atoms that every base has. */
const RING = ["N1", "C2", "N3", "C4", "C5", "C6"];
/** No bond between two atoms of a base is longer, in ångströms: that of an iodine on it is 2.1. */
const BOUND = 2.2;
/**
 * The atoms of a base without its sugar and phosphate, of which a base and the next one are neighbours in any case: what hangs together
 * with its ring, but not over the sugar. A methyl on the sugar and the phosphates of a triphosphate are none of it, whatever they are
 * called. Nothing where the model does not have the ring.
 */
export function ofBase(ends: readonly End[]): readonly End[] {
	const own = ends.filter(({ atom }) => RING.includes(atom));
	const others = new Set(
		ends.filter(({ atom }) => !RING.includes(atom) && !/['*]$/.test(atom)),
	);
	// Each that is found is looked from in its turn.
	for (const one of own)
		for (const other of others)
			if (farApart(one, other) < BOUND) {
				own.push(other);
				others.delete(other);
			}
	return own;
}
const farApart = ({ at: [a, b, c] }: End, { at: [x, y, z] }: End) =>
	Math.hypot(a - x, b - y, c - z);

/** The atoms of the one that lie near one of the other: in the cells beside its own, or a ribosome would take minutes. */
function* beside(
	from: readonly End[],
	to: readonly End[],
	within: number,
): Generator<Near> {
	const cellOf = ({ at }: End) => at.map((one) => Math.floor(one / within));
	// Two cells a thousand apart have the same number: what is far away is left out by its distance.
	const numberOf = (x: number, y: number, z: number) =>
		((x & 1023) << 20) | ((y & 1023) << 10) | (z & 1023);
	const cells = new Map<number, End[]>();
	for (const one of to) {
		const [x, y, z] = cellOf(one);
		const key = numberOf(x, y, z);
		const there = cells.get(key);
		if (there) there.push(one);
		else cells.set(key, [one]);
	}
	for (const one of from) {
		const [x, y, z] = cellOf(one);
		for (const right of [x - 1, x, x + 1])
			for (const up of [y - 1, y, y + 1])
				for (const front of [z - 1, z, z + 1])
					for (const other of cells.get(numberOf(right, up, front)) ?? []) {
						const far = farApart(one, other);
						if (far <= within) yield { from: one, to: other, far };
					}
	}
}

/** Every two atoms of these that touch each other, the nearest two first. */
export const atomsTouching = (
	from: readonly End[],
	to: readonly End[],
): readonly Near[] =>
	[...beside(from, to, TOUCHING)].sort((a, b) => a.far - b.far);

/** Every two residues of these that touch each other, where they are nearest: the nearest two first. */
export function touching(
	from: readonly End[],
	to: readonly End[],
): readonly Near[] {
	const out = new Map<number, Near>();
	for (const near of beside(from, to, TOUCHING)) {
		const key = near.from.residue * 2 ** 26 + near.to.residue;
		if (near.far < (out.get(key)?.far ?? Infinity)) out.set(key, near);
	}
	return [...out.values()].sort((a, b) => a.far - b.far);
}

/** A residue as a ball round its atoms: no atom of it is nearer to anything than its edge. */
type Ball = { ends: End[]; at: Vec; reach: number };
const known = new WeakMap<readonly End[], readonly Ball[]>();
function ballsOf(ends: readonly End[]) {
	const found = known.get(ends);
	if (found) return found;
	const those = new Map<number, End[]>();
	for (const one of ends) {
		const own = those.get(one.residue);
		if (own) own.push(one);
		else those.set(one.residue, [one]);
	}
	const balls = [...those.values()].map((ends): Ball => {
		const at = [0, 1, 2].map(
			(i) => ends.reduce((sum, one) => sum + one.at[i], 0) / ends.length,
		) as unknown as Vec;
		return {
			ends,
			at,
			reach: Math.max(...ends.map((one) => farApart(one, { ...one, at }))),
		};
	});
	known.set(ends, balls);
	return balls;
}

/** Where these come nearest to each other, however far that is; nothing where one of them has no atoms. */
export function nearest(
	from: readonly End[],
	to: readonly End[],
): Near | undefined {
	if (from.length === 0 || to.length === 0) return undefined;
	let best: Near | undefined;
	const measures = (some: readonly End[], others: readonly End[]) => {
		for (const one of some)
			for (const other of others) {
				const far = farApart(one, other);
				if (far < (best?.far ?? Infinity)) best = { from: one, to: other, far };
			}
	};
	if (from.length * to.length <= MANY) {
		measures(from, to);
		return best;
	}
	// Of a protein far away from the RNA nearly every two atoms would be measured: only residues that can be nearer than the best two are.
	const [own, others] = [ballsOf(from), ballsOf(to)];
	const leastOf = (a: Ball, b: Ball) => {
		const [x, y, z] = [a.at[0] - b.at[0], a.at[1] - b.at[1], a.at[2] - b.at[2]];
		return Math.sqrt(x * x + y * y + z * z) - a.reach - b.reach;
	};
	let least = Infinity;
	let first: readonly [Ball, Ball] = [own[0], others[0]];
	for (const a of own)
		for (const b of others) {
			const far = leastOf(a, b);
			if (far >= least) continue;
			least = far;
			first = [a, b];
		}
	measures(first[0].ends, first[1].ends);
	for (const a of own)
		for (const b of others)
			if (leastOf(a, b) < (best?.far ?? Infinity)) measures(a.ends, b.ends);
	return best;
}
