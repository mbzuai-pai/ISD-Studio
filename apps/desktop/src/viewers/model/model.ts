// A three-dimensional model as the view draws it: the chains of the first model in a file, their residues and their atoms, in the
// order of the file and in ångströms. Residues are counted from 0 through all chains: that is how everything here names them.

export type Atom = {
	name: string;
	element: string;
	x: number;
	y: number;
	z: number;
};
export type Residue = {
	/** As the file has it, with its insertion code: "12", "-3", "52A". */
	number: string;
	/** Its name in the file: "G", "PSU", "ALA". */
	name: string;
	/** Of its parent for a modified one; "N" where that is not known. */
	letter: string;
	kind: "nucleotide" | "amino" | "other";
	isModified?: boolean;
	/** Where the reader of the file says so; where it does not, the name tells. */
	isWater?: boolean;
	atoms: readonly Atom[];
};
export type Chain = { id: string; residues: readonly Residue[] };
export type Model = {
	name: string;
	/** The file that it was read from: "hairpin.pdb". */
	file?: string;
	chains: readonly Chain[];
};

export type Vec = readonly [number, number, number];
export const add = (a: Vec, b: Vec): Vec => [
	a[0] + b[0],
	a[1] + b[1],
	a[2] + b[2],
];
export const less = (a: Vec, b: Vec): Vec => [
	a[0] - b[0],
	a[1] - b[1],
	a[2] - b[2],
];
export const times = (a: Vec, by: number): Vec => [
	a[0] * by,
	a[1] * by,
	a[2] * by,
];
export const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec, b: Vec): Vec => [
	a[1] * b[2] - a[2] * b[1],
	a[2] * b[0] - a[0] * b[2],
	a[0] * b[1] - a[1] * b[0],
];
export const length = (a: Vec) => Math.hypot(a[0], a[1], a[2]);
export const unit = (a: Vec): Vec => {
	const long = length(a);
	return long > 1e-9 ? times(a, 1 / long) : [0, 0, 1];
};
/** Any direction across this one. */
export const across = (a: Vec): Vec =>
	unit(cross(a, Math.abs(a[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0]));
/** The least and the most of them: of more numbers than a function takes at once. */
export const reachOf = (all: readonly number[]): readonly [number, number] => {
	let [least, most] = [Infinity, -Infinity];
	for (const one of all) {
		if (one < least) least = one;
		if (one > most) most = one;
	}
	return [least, most];
};
export const mean = (points: readonly Vec[]): Vec =>
	times(points.reduce(add, [0, 0, 0]), 1 / Math.max(1, points.length));

export const residuesOf = ({ chains }: Model) =>
	chains.flatMap(({ residues }) => residues);

/** A model and the record that it is of. */
export type Linked = {
	model: Model;
	/** By residue: the position in the record, and none for one that the record does not have. */
	positions: readonly (number | undefined)[];
	/** Of its strands, the residues that Studio could not link to the record. Where nobody has told, these are the nucleotides without a position. */
	unlinked?: ReadonlySet<number>;
	/** The nucleotides of which the file does not have every atom. */
	lacking?: ReadonlySet<number>;
	/** The chains of nucleotides that nobody has compared with the record. */
	uncompared?: readonly string[];
};
