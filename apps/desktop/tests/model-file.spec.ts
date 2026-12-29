// What a model's file has of a record, in words and as rows (docs/design/workspace-interaction.md, section 13, "3D").
import { expect, test } from "@playwright/test";
import { boundOf, complexOf, modelOf } from "../src/viewers/model/dev/made";
import {
	fileOf,
	type ModelFile,
	type Note,
	nextOf,
	type Site,
	withoutThose,
} from "../src/viewers/model/file";
import { labelsOf } from "../src/viewers/model/labels";
import {
	type Linked,
	type Residue,
	residuesOf,
} from "../src/viewers/model/model";
import { atomSeen, CARBON, ribbon, tintsIn } from "../src/viewers/model/shape";
import { RECORDS } from "../src/viewers/structure/dev/records";
import { elementsOf, type Range } from "../src/viewers/structure/elements";
import {
	type Structured,
	tableOf,
	targetOf,
} from "../src/viewers/structure/say";

const textsIn = (notes: readonly { text: string }[]) =>
	notes.map(({ text }) => text);

const record = {
	...RECORDS["RNA-001"],
	elements: elementsOf(RECORDS["RNA-001"]),
};
const complex = fileOf(complexOf(record), record);
/** The same, with a small molecule, an ion and a protein that touch chain A. */
const BOUND = boundOf(record);
const bound = fileOf(BOUND, record);
const plain = fileOf(modelOf(record), record);

/** What it tells of these bases, or before anything is selected. */
const notesOf = (file: ModelFile, ranges?: readonly Range[]) =>
	(ranges ? file.notesOn(ranges) : file.notesOnAll()).map(({ text }) => text);

/** A chain of these residues, each "number name position", without a position for one that is not in the record. */
const linkedOf = (chains: Record<string, readonly string[]>): Linked => {
	const all = Object.values(chains).flat();
	const residueOf = (text: string, i: number): Residue => {
		const [number, name] = text.split(" ");
		const isBase = name.length === 1 || name === "PSU";
		return {
			number,
			name,
			letter: isBase ? name.slice(-1) : "N",
			kind: isBase ? "nucleotide" : "other",
			isModified: name === "PSU",
			atoms: [{ name: "P", element: "P", x: i * 6, y: 0, z: 0 }],
		};
	};
	return {
		model: {
			name: "small",
			chains: Object.entries(chains).map(([id, residues]) => ({
				id: id.trim(),
				residues: residues.map(residueOf),
			})),
		},
		positions: all.map((text) => {
			const position = text.split(" ")[2];
			return position ? Number(position) : undefined;
		}),
	};
};
const small = { name: "small", sequence: "GGCAUCC" };

test("a base is called as the file calls it, only where that is something else", () => {
	expect(plain.names.textOf(8)).toBe("");
	expect(plain.placeOf(7)).toBe("");
	expect(plain.contents()).toBe(
		"All 72 nt are in the model. All 21 pairs in the model: base centres 4.3 Å apart · hydrogen bonds not checked",
	);
	expect(plain.names.example).toBeUndefined();
	expect(complex.names.textOf(1)).toBe("101 in chains A and B");
	expect(complex.names.textOf(8)).toBe(
		"PSU 108 (pseudouridine) in chain A, 108 in chain B",
	);
	expect(complex.names.textOf(18)).toBe("118 in chain B · not in chain A");
	expect(complex.placeOf(7)).toBe("PSU 108 (pseudouridine) in chain A");
	expect(complex.placeOf(69)).toBe("101 in chain B");
	expect(complex.placeOf(complex.residues.length - 1)).toBe(
		"MG 202 in chain L · not part of RNA-001 · 18.6 Å from A24 in chain A",
	);
	expect(complex.names.example).toBe("A:101 is 101 in the file");
	const one = fileOf(linkedOf({ " ": ["1 G 1", "2 PSU 3", "9 HOH"] }), small);
	expect(one.names.textOf(1)).toBe("");
	expect(one.names.textOf(3)).toBe("PSU 2 (pseudouridine) in the file");
	expect(one.names.textOf(2)).toBe("not in the model");
	expect(one.placeOf(2)).toBe("HOH 9 · not part of small · 6.0 Å from C3");
	expect(one.contents()).toBe(
		"The chain without a name is small. Also in the file: water. Not in the model: 2 and 4–7",
	);
});

test("Go to takes a chain and a number, and says how where it has none", () => {
	const of = {
		...record,
		elements: elementsOf(record),
		file: complex.names,
	};
	expect(targetOf("A:116", of)).toEqual({
		cursor: [16, 16],
		ranges: [[16, 16]],
		chain: "A",
	});
	expect(targetOf("chain b : 118", of)).toEqual({
		cursor: [18, 18],
		ranges: [[18, 18]],
		chain: "B",
	});
	expect(targetOf("B:120–116", of)).toEqual({
		cursor: [16, 20],
		ranges: [[16, 20]],
		chain: "B",
	});
	// From its first base to its last one, also over what the file lacks between them.
	expect(targetOf("Chain a", of)).toEqual({
		cursor: [1, 1],
		ranges: [[1, 72]],
		chain: "A",
	});
	expect(targetOf("A:116, 3", of)).toEqual({
		cursor: [16, 16],
		ranges: [
			[3, 3],
			[16, 16],
		],
		chain: "A",
	});
	// The other ways in which people write it.
	for (const text of ["B/110", "110 in chain B", "110 in b", "chain B:110"])
		expect(targetOf(text, of), text).toEqual({
			cursor: [10, 10],
			ranges: [[10, 10]],
			chain: "B",
		});
	for (const text of [
		"B:110 to 112",
		"110-112 in chain B",
		"B/110..112",
		"B:110-B:112",
		"chain B:110 to chain b:112",
	])
		expect(targetOf(text, of), text).toEqual({
			cursor: [10, 12],
			ranges: [[10, 12]],
			chain: "B",
		});
	// One end may be missing there, and the rest of the run is meant; of one that is all missing there is nothing to be shown.
	expect(targetOf("A:114-118", of)).toEqual({
		cursor: [14, 18],
		ranges: [[14, 18]],
		chain: "A",
	});
	expect(targetOf("A:117-119", of)).toEqual({
		why: "17–19 (would be 117–119) is missing in chain A",
	});
	expect(targetOf("A:114-B:116", of)).toHaveProperty("why");
	expect(targetOf("10 to 12", of)).toEqual({
		cursor: [10, 12],
		ranges: [[10, 12]],
	});
	expect(targetOf("Hairpin loop 1 in chain A", of)).toEqual({
		...targetOf("Hairpin loop 1", of),
		chain: "A",
	});
	// Without the sign between them, where the record has nothing of this name.
	for (const text of ["B110", "b 110", "chain B 110"])
		expect(targetOf(text, of)).toEqual({
			cursor: [10, 10],
			ranges: [[10, 10]],
			chain: "B",
		});
	expect(targetOf("B110-112", of)).toEqual({
		cursor: [10, 12],
		ranges: [[10, 12]],
		chain: "B",
	});
	expect(targetOf("A101", of)).toEqual({
		cursor: [1, 1],
		ranges: [[1, 1]],
		chain: "A",
	});
	expect(targetOf("A16", of)).toEqual({
		cursor: [16, 16],
		ranges: [[16, 16]],
	});
	const why = (text: string) => {
		const target = targetOf(text, of);
		return "why" in target ? target.why : undefined;
	};
	expect(why("A:118")).toBe(
		"Chain A has no residue 118: it would be position 18, which is missing there",
	);
	expect(why("A:999")).toBe("Chain A has no residue 999");
	expect(why("B:45")).toBe(
		"Chain B has no residue 45: position 45 is 145 there",
	);
	expect(why("A:18")).toBe("Chain A has no residue 18");
	// Without the sign too, and where it is no chain's nothing has the name.
	for (const text of ["B45", "chain B 45", "45 in chain B"])
		expect(why(text), text).toBe(
			"Chain B has no residue 45: position 45 is 145 there",
		);
	expect(why("B999")).toBe("Chain B has no residue 999");
	expect(why("H999")).toMatch(
		/^Nothing here has that name\. It takes a position, /,
	);
	// What is selected is so in every copy, so that a list of two chains would not mean what it says.
	expect(why("A:130-135, B:145")).toBe(
		"These are in chains A and B: go to one chain at a time",
	);
	expect(why("Stem 1 in chain A and Stem 2 in chain B")).toBe(
		"These are in chains A and B: go to one chain at a time",
	);
	expect(why("Stem 1 in chain P")).toBe(
		"Chain P is not RNA-001, and has no Stem 1",
	);
	expect(why("Stem 9 in chain A")).toMatch(/^Nothing here has that name\. /);
	expect(why("X:1")).toBe(
		"The file has no chain X: it has chains A, B, P and L",
	);
	expect(why("118")).toBe(
		"Positions run from 1 to 72. Residue 118 of the file is B:118",
	);
	expect(why("999")).toBe("Positions run from 1 to 72");
	// A stem that is not there is no residue of that number.
	for (const text of ["Stem 109", "h109", "Loop 103"])
		expect(why(text)).toMatch(/^Nothing here has that name\. /);
	expect(why("chain X 118")).toBe("Residue 118 of the file is B:118");
	// Chains are told apart by their case where both are there.
	const cases = fileOf(
		linkedOf({ a: ["1 G 1"], A: ["1 G 2", "2A G 3"] }),
		small,
	);
	expect(cases.names.targetOf("A:1")).toEqual({
		cursor: [2, 2],
		ranges: [[2, 2]],
		chain: "A",
	});
	// Also without the sign between them, where the first chain of the file has the number too.
	const both = fileOf(linkedOf({ a: ["110 G 1"], A: ["110 G 1"] }), small);
	expect(both.names.meantBy("A110")).toHaveProperty("chain", "A");
	expect(both.names.meantBy("a110")).toHaveProperty("chain", "a");
	expect(cases.names.targetOf("a:1")).toEqual({
		cursor: [1, 1],
		ranges: [[1, 1]],
		chain: "a",
	});
	expect(cases.names.targetOf("A:2a")).toEqual({
		cursor: [3, 3],
		ranges: [[3, 3]],
		chain: "A",
	});
	expect(cases.names.targetOf("small:1")).toBeUndefined();
});

test("what a copy lacks has rows, a gap, and is said", () => {
	const file = fileOf(
		linkedOf({
			A: ["2 G 2", "5 U 5", "90 HOH"],
			B: ["1 G 1", "2 G 2", "3 C 3", "4 A 4", "5 U 5", "6 C 6"],
			W: ["91 HOH"],
		}),
		small,
	);
	const rows = file.rows.map(
		({ chain, residue, position }) =>
			`${chain}${residue?.name ?? "-"}${position ?? ""}`,
	);
	expect(rows.join(" ")).toBe(
		"A-1 AG2 A-3 A-4 AU5 A-6 A-7 AHOH BG1 BG2 BC3 BA4 BU5 BC6 B-7 WHOH",
	);
	expect(file.gaps.map(({ called, ...gap }) => gap)).toEqual([
		{ from: 0, to: 1, range: [3, 4], text: "Not in chain A: 3–4" },
	]);
	expect(complex.gaps.map(({ text }) => text)).toEqual([
		"Not in chain A: 17–19 (would be 117–119)",
	]);
	expect(notesOf(file, [[1, 7]])).toEqual([
		"Not in the model: 7",
		"Not in chain A: 1, 3–4 and 6",
	]);
	expect(notesOf(file, [[2, 2]])).toEqual([]);
	expect(notesOf(file, [])).toEqual([]);
	expect(file.others).toEqual([]);
	expect(file.contents()).toBe(
		"Chains A and B are small. Also in the file: water. Not in the model: 7. Not in chain A: 1, 3–4 and 6",
	);
	// What it lacks has the number that its neighbours leave for it, and none where they leave no room or two.
	const numbered = (...chain: string[]) =>
		fileOf(linkedOf({ A: chain }), small)
			.rows.filter(({ residue }) => !residue)
			.map(({ position, number }) => `${position}: ${number ?? "?"}`)
			.join(", ");
	expect(numbered("101 G 1", "102 G 2", "105 U 5")).toBe(
		"3: 103, 4: 104, 6: 106, 7: 107",
	);
	expect(numbered("104 A 4", "105 U 5")).toBe(
		"1: 101, 2: 102, 3: 103, 6: 106, 7: 107",
	);
	expect(numbered("101 G 1", "102 G 2", "99 U 5")).toBe(
		"3: ?, 4: ?, 6: 100, 7: 101",
	);
	expect(numbered("101 G 1", "102A G 2", "105 U 5")).toBe(
		"3: ?, 4: ?, 6: 106, 7: 107",
	);
	const shifted = fileOf(
		linkedOf({ A: ["11 G 1", "12 G 2", "15 U 5"], B: ["11 G 1", "15 U 5"] }),
		small,
	);
	expect(notesOf(shifted, [[1, 7]])).toEqual([
		"Not in the model: 3–4 and 6–7 (would be 13–14 and 16–17)",
		"Not in chain B: 2 (would be 12)",
	]);
	const uneven = fileOf(
		linkedOf({ A: ["1 G 1", "5 U 5"], B: ["11 G 1", "15 U 5"] }),
		small,
	);
	expect(notesOf(uneven, [[1, 5]])).toEqual(["Not in the model: 2–4"]);
	// The positions of a chain need not rise: each that is missing has one row.
	const turned = fileOf(
		linkedOf({ A: ["1 A 4", "2 U 5", "3 G 1", "4 G 2"] }),
		small,
	);
	expect(
		turned.rows
			.filter(({ residue }) => !residue)
			.map(({ position }) => position),
	).toEqual([3, 6, 7]);
	// Every residue has its row, whatever the model is.
	for (const { rows, residues } of [plain, complex])
		expect(rows.flatMap(({ index }) => index ?? [])).toEqual(
			residues.map((_, i) => i),
		);
});

test("a pair of the record that the model does not make is said to be none", () => {
	const knot = RECORDS.pseudoknot;
	const elements = elementsOf(knot);
	const of = { ...knot, elements };
	const file = fileOf(modelOf(knot), of);
	const pseudoknot = elements.list.find(({ kind }) => kind === "pseudoknot");
	const stem = elements.list.find(({ kind }) => kind === "stem");
	if (!pseudoknot || !stem) throw new Error("the record has both");
	expect(notesOf(file, pseudoknot.ranges)).toEqual([
		"Far apart in the model: all 4 pairs, 41–69 Å between the nearest atoms",
	]);
	expect(notesOf(file, stem.ranges)).toEqual([
		"All 6 pairs in the model: base centres 4.3 Å apart · hydrogen bonds not checked",
	]);
	// Of two pairs, of one, and where a base of some of them is missing.
	const [[from], [, to]] = stem.ranges;
	const ends = (count: number): Range[] => [
		[from, from + count - 1],
		[to - count + 1, to],
	];
	expect(notesOf(file, ends(2))).toEqual([
		"Both pairs in the model: base centres 4.3 Å apart · hydrogen bonds not checked",
	]);
	expect(notesOf(file, ends(1))).toEqual([
		"The pair in the model: base centres 4.3 Å apart · hydrogen bonds not checked",
	]);
	const without = (...gone: number[]) =>
		notesOf(
			fileOf(withoutThose(modelOf(knot), new Set(gone)), of),
			stem.ranges,
		).slice(1);
	expect(without(from - 1)).toEqual([
		"5 of 6 pairs in the model: base centres 4.3 Å apart, 1 lacks a base · hydrogen bonds not checked",
	]);
	expect(without(from - 1, from, from + 1, from + 2, from + 3)).toEqual([
		"1 of 6 pairs in the model: base centres 4.3 Å apart, 5 lack a base · hydrogen bonds not checked",
	]);
	expect(without(...[0, 1, 2, 3, 4, 5].map((i) => from - 1 + i))).toEqual([]);
	// A base that is there and is not matched is not lacking.
	const unlinked = (gone: readonly number[], linked = modelOf(knot)) =>
		notesOf(
			fileOf(
				{
					...linked,
					positions: linked.positions.map((position) =>
						gone.includes(position ?? 0) ? undefined : position,
					),
				},
				of,
			),
			stem.ranges,
		).slice(-1);
	expect(unlinked([from])).toEqual([
		"5 of 6 pairs in the model: base centres 4.3 Å apart, 1 has a base that is not matched · hydrogen bonds not checked",
	]);
	expect(
		unlinked(
			[from, from + 1],
			withoutThose(modelOf(knot), new Set([from + 1])),
		),
	).toEqual([
		"3 of 6 pairs in the model: base centres 4.3 Å apart, 1 lacks a base, 2 have a base that is not matched · hydrogen bonds not checked",
	]);
	// What is as it should be is told as such, and what is not leads to its bases.
	expect(file.notesOn(stem.ranges)).toEqual([
		{
			text: "All 6 pairs in the model: base centres 4.3 Å apart · hydrogen bonds not checked",
			isWell: true,
		},
	]);
	expect(file.notesOnAll()[0].ranges).toEqual(pseudoknot.ranges);
	expect(file.partnerIn("A", 2)).toEqual({
		text: "C18",
		away: expect.closeTo(80.8, 1),
		isApart: true,
	});
	expect(file.partnerIn("A", from)?.isApart).toBe(false);
	expect(file.partnerIn("A", 1)).toBeUndefined();
	expect(file.partnerIn("X", 2)).toEqual({ text: "C18", isApart: false });
	// One end of it alone is no pair.
	expect(notesOf(file, [pseudoknot.ranges[0]])).toEqual([]);
	expect(
		notesOf(file, [
			[2, 2],
			[18, 18],
		]),
	).toEqual([
		"Far apart in the model: the pair, 68.7 Å between the nearest atoms",
	]);
	expect(file.names.textOf(2)).toBe("68.7 Å from C18 in the model");
	expect(file.names.textOf(18)).toBe("68.7 Å from G2 in the model");
	expect(file.names.textOf(stem.ranges[0][0])).toBe("");
	expect(file.placeOf(1)).toBe("68.7 Å from C18 in the model");
	// Before anything is selected it is said of all of it, with the name of what is not there.
	expect(notesOf(file)).toEqual([
		"Far apart in the model: 4 of 10 pairs (Pseudoknot 1), 41–69 Å between the nearest atoms",
	]);
	expect(file.contents()).toBe(
		"All 36 nt are in the model. Far apart in the model: 4 of 10 pairs (Pseudoknot 1), 41–69 Å between the nearest atoms",
	);
	expect(notesOf(plain)).toEqual([
		"All 21 pairs in the model: base centres 4.3 Å apart · hydrogen bonds not checked",
	]);
	// Of two copies one may make it.
	const [chain] = modelOf(knot).model.chains;
	const near = chain.residues.map((residue, i) =>
		// The last base of the one strand comes to the first of the other.
		i === 17
			? {
					...residue,
					atoms: chain.residues[1].atoms.map((atom) => ({
						...atom,
						x: atom.x + 6,
					})),
				}
			: residue,
	);
	const { positions } = modelOf(knot);
	const two = fileOf(
		{
			model: {
				name: "two",
				chains: [chain, { id: "B", residues: near }],
			},
			positions: [...positions, ...positions],
		},
		of,
	);
	expect(notesOf(two, pseudoknot.ranges)).toEqual([
		"Far apart in chain A: all 4 pairs, 41–69 Å between the nearest atoms",
		"Far apart in chain B: 3 of 4 pairs, 41–61 Å between the nearest atoms",
	]);
	expect(two.notesOn(pseudoknot.ranges)[1]).toMatchObject({
		chain: "B",
		ranges: [
			[3, 5],
			[15, 17],
		],
	});
	expect(two.names.textOf(2)).toBe(
		"in chains A and B · 68.7 Å from C18 in chain A",
	);
	expect(two.names.textOf(3)).toBe(
		"in chains A and B · 61 Å from G17 in the model",
	);
	expect(two.placeOf(1)).toBe("chain A · 68.7 Å from C18");
});

test("two bases are a pair up to 12 Å from each other, from middle to middle", () => {
	const of = {
		name: "two",
		sequence: "GAAAC",
		elements: elementsOf({ sequence: "GAAAC", pairs: [[1, 5]] }),
	};
	const ends: Range[] = [
		[1, 1],
		[5, 5],
	];
	const at = (...far: readonly number[]): Linked => {
		const linked = linkedOf(
			Object.fromEntries(far.map((_, i) => ["AB"[i], ["1 G 1", "5 C 5"]])),
		);
		residuesOf(linked.model).forEach((residue, n) => {
			const [i, x] = [n % 2, far[Math.floor(n / 2)]];
			residue.atoms = ["N1", "C2", "N3", "C4", "C5", "C6"].map((name) => ({
				...residue.atoms[0],
				name,
				element: name[0],
				x: i * x,
			}));
		});
		return linked;
	};
	expect(notesOf(fileOf(at(11.9), of), ends)).toEqual([
		"The pair in the model: base centres 11.9 Å apart · hydrogen bonds not checked",
	]);
	expect(notesOf(fileOf(at(12.1), of), ends)).toEqual([
		"Far apart in the model: the pair, 12.1 Å between the nearest atoms",
	]);
	expect(notesOf(fileOf(at(5.4, 6.1), of), ends)).toEqual([
		"The pair in chains A and B: base centres 5.4–6.1 Å apart · hydrogen bonds not checked",
	]);
});

test("the parts of a file are its chains and its small molecules, and each can be left out", () => {
	expect(
		complex.parts.map(({ text, what, copy }) => [text, what, copy]),
	).toEqual([
		["Chain A", "RNA-001", "A"],
		["Chain B", "RNA-001", "B"],
		["Chain P", "protein, 10 residues", undefined],
		["BNZ", undefined, undefined],
		["MG", undefined, undefined],
	]);
	expect(complex.contents()).toBe(
		"Chains A and B are RNA-001. Chain P: protein, 10 residues. Also in the file: BNZ and MG. Not in chain A: 17–19 (would be 117–119). All 21 pairs in chains A and B: base centres 4.3 Å apart · hydrogen bonds not checked",
	);
	const all = complex.parts.flatMap(({ residues }) => residues);
	expect(new Set(all).size).toBe(complex.residues.length);
	expect(all).toHaveLength(complex.residues.length);
	const [a, , p] = complex.parts;
	const left = withoutThose(
		complexOf(record),
		new Set([...a.residues, ...p.residues]),
	);
	const file = fileOf(left, record, { hasChains: true, isLessCopies: true });
	expect(file.copies.map(({ id }) => id)).toEqual(["B"]);
	// It still has its name: the file has others.
	expect(file.contents()).toBe(
		"Chain B is RNA-001. Also in the file: BNZ and MG. All 21 pairs in chain B: base centres 4.3 Å apart · hydrogen bonds not checked",
	);
	expect(file.placeOf(0)).toBe("101 in chain B");
	expect(file.placeIn("B", [5, 5])).toBe("105 in chain B");
	expect(file.placeIn("B", [5, 8])).toBe("105–108 in chain B");
	expect(file.placeIn("A", [5, 5])).toBeUndefined();
	expect(complex.placeIn("A", [15, 22])).toBe("115–116 and 120–122 in chain A");
	expect(complex.placeIn("A", [17, 19])).toBe("not in chain A");
	// Where these bases are, if they can be in more than one place.
	expect(complex.whereAre([[14, 16]])).toBe("in chains A and B");
	expect(complex.whereAre([[16, 18]])).toBe(
		"1 of 3 in chain A, all in chain B",
	);
	expect(complex.whereAre([[17, 19]])).toBe("in chain B");
	expect(complex.whereAre([])).toBe("");
	// The copy that the person is on comes first, and it is said how much of these it has.
	expect(complex.whereAre([[1, 5]], "A")).toBe("in chain A, also in chain B");
	expect(complex.whereAre([[1, 5]], "B")).toBe("in chain B, also in chain A");
	expect(complex.whereAre([[16, 25]], "A")).toBe(
		"7 of 10 in chain A, also all in chain B",
	);
	expect(complex.whereAre([[16, 25]], "B")).toBe(
		"in chain B, also 7 of 10 in chain A",
	);
	// Whoever is on neither is told of both in the order of the file.
	expect(complex.whereAre([[16, 25]])).toBe(
		"7 of 10 in chain A, all in chain B",
	);
	expect(complex.whereAre([[17, 19]], "A")).toBe("in chain B");
	// And it is the one that they are looked at in, if it has any of them.
	expect(complex.mainOf([[16, 18]], "A")).toBe("A");
	expect(complex.mainOf([[17, 19]], "A")).toBe("A");
	expect(complex.mainOf([[16, 18]])).toBeUndefined();
	expect(plain.mainOf([[16, 18]], "A")).toBeUndefined();
	expect(plain.whereAre([[16, 18]])).toBe("");
	// While a copy is hidden it is still said which one is meant.
	expect(file.whereAre([[16, 18]])).toBe("in chain B");
	expect(complex.placeIn("A", [17, 17])).toBe("not in chain A");
	expect(complex.placeIn("P", [5, 5])).toBeUndefined();
	expect(plain.placeIn("A", [5, 5])).toBeUndefined();
	expect(complex.copyOf(69)).toBe("B");
	expect(complex.copyOf(complex.residues.length - 1)).toBeUndefined();
	// What the hidden copy has is not missing in the model.
	const onlyA = fileOf(
		withoutThose(complexOf(record), new Set(complex.parts[1].residues)),
		record,
		{ hasChains: true, isLessCopies: true },
	);
	expect(notesOf(onlyA, [[16, 20]])).toEqual([
		"Not in chain A: 17–19 (would be 117–119)",
	]);
	// Without an ion or the protein it still is the whole record that is seen.
	const withoutSmall = fileOf(
		withoutThose(complexOf(record), new Set(p.residues)),
		record,
		{ hasChains: true, isLessCopies: false },
	);
	expect(notesOf(withoutSmall)).toEqual([
		"All 21 pairs in chains A and B: base centres 4.3 Å apart · hydrogen bonds not checked",
	]);
	const nameless = linkedOf({ " ": ["1 G 1", "3 C 3", "9 MG"] });
	const alone = fileOf(withoutThose(nameless, new Set([2])), small, {
		hasChains: false,
		isLessCopies: false,
	});
	expect(notesOf(alone, [[1, 3]])).toEqual(["Not in the model: 2"]);
	// The one after what is in the pane, and round again.
	const three = ["A", "B", "C"];
	expect(nextOf(three, ["A"], ["B", "C"])).toBe("B");
	expect(nextOf(three, ["B"], ["A", "C"])).toBe("C");
	expect(nextOf(three, ["C"], ["A", "B"])).toBe("A");
	expect(nextOf(three, ["A", "B"], ["C"])).toBe("C");
	expect(nextOf(three, [], [])).toBeUndefined();
	// Many kinds are one line, and none has a word in the drawing.
	const kinds = Array.from({ length: 9 }, (_, i) => `${i + 10} LG${i}`);
	const many = fileOf(
		linkedOf({ A: ["1 G 1", "2 G 2", ...kinds, "90 HOH", "91 HOH"] }),
		small,
	);
	expect(many.parts.map(({ text, what }) => [text, what])).toEqual([
		["Chain A", "small"],
		["Small molecules", "9"],
		["Water", "2"],
	]);
	expect(many.small).toEqual([]);
	expect(complex.small.map((at) => complex.residues[at].name)).toEqual([
		"BNZ",
		"MG",
	]);
});

test("a copied table says what the model has for each base", () => {
	const paired = { ...record, elements: elementsOf(record) };
	const of = { ...paired, file: fileOf(complexOf(record), paired).names };
	const lines = tableOf(
		of,
		[
			[7, 8],
			[17, 17],
		],
		[],
	).split("\n");
	const cells = lines.map((line) => line.split("\t").slice(4));
	expect(cells[0]).toEqual([
		"Number in chain A",
		// Only the copy that has a modified base.
		"Residue in chain A",
		"Å between base centres in chain A",
		"Number in chain B",
		"Å between base centres in chain B",
	]);
	expect(cells[1][0]).toBe("107");
	// The middles of two paired bases are 5 to 7 Å from each other.
	expect(Number(cells[1][2])).toBeGreaterThan(4);
	expect(Number(cells[1][2])).toBeLessThan(9);
	expect(cells[2]).toEqual(["108", "PSU", "", "108", ""]);
	expect(cells[3]).toEqual(["missing", "", "", "117", ""]);
	const alone = tableOf({ ...of, file: plain.names }, [[7, 7]], []);
	expect(alone.split("\n")[0].split("\t").slice(4)).toEqual([
		"Number in the model",
		"Å between base centres in the model",
	]);
	expect(tableOf({ ...of, file: undefined }, [[16, 16]], [])).not.toContain(
		"model",
	);
});

test("a word leads to its own residue: the ends of a chain to its tips", () => {
	const placeOf = (residue: number, atom: string) => {
		const found = complex.residues[residue].atoms.find(
			({ name }) => name === atom,
		);
		return found && [found.x, found.y, found.z];
	};
	const labels = labelsOf(complex, record.sequence, [[16, 25]], true);
	const spotOf = (text: string, copy = 0) =>
		labels.filter((label) => label.text === text)[copy].spots[0];
	expect(spotOf("Chain A 5′").at).toEqual(placeOf(0, "P"));
	expect(spotOf("3′").at).toEqual(placeOf(68, "O3'"));
	expect(spotOf("Chain B 5′").at).toEqual(placeOf(69, "P"));
	expect(spotOf("3′", 1).at).toEqual(placeOf(140, "O3'"));
	expect(labels.map(({ text }) => text)).toEqual([
		"A16",
		"U25",
		"A16",
		"U25",
		"Chain A 5′",
		"3′",
		"Chain B 5′",
		"3′",
		"17–19 missing",
		"Ψ8",
		"Chain A",
		"Chain B",
		"Chain P",
		"Chain P",
		"BNZ",
		"MG",
	]);
	// From near every base of it has its name, after all others; of more than fourteen only the ends do.
	const near = (ranges: readonly Range[]) =>
		labelsOf(complex, record.sequence, ranges, true, undefined, true)
			.slice(labels.length)
			.map(({ text }) => text);
	expect(near([[16, 25]])).toHaveLength(5 + 8);
	expect(near([[16, 30]])).toEqual([]);
	// A chain is what its name stands for, also where the name of its first base is behind it.
	// Of two copies, those of the one that the selection is meant in; of all where it is meant in all.
	const innerIn = (main?: string) =>
		labelsOf(
			complex,
			record.sequence,
			[[42, 47]],
			true,
			undefined,
			true,
			main,
		).filter(({ text }) => /^[ACGU]4[3-6]$/.test(text)).length;
	expect([innerIn(), innerIn("A"), innerIn("B")]).toEqual([8, 4, 4]);
	const begin = labelsOf(complex, record.sequence, [[1, 5]], true).find(
		({ text }) => text === "Chain A 5′ A1",
	);
	expect(begin?.names).toEqual({
		ranges: [[1, 72]],
		chain: "A",
		isChain: true,
	});
	// Each has a key of its own, however many chains there are that are not the record.
	const [protein] = complex.others;
	const two = {
		...complex,
		others: [
			protein,
			{ ...protein, id: "Q", first: protein.first + 5, length: 5 },
		],
	};
	for (const file of [complex, two]) {
		const keys = labelsOf(file, record.sequence, [[16, 25]], true).map(
			({ key }) => key,
		);
		expect(new Set(keys).size).toBe(keys.length);
	}
	// A selected end has one word and not two, and so has the base that the keyboard is on.
	const textsOf = (...of: Parameters<typeof labelsOf>) =>
		labelsOf(...of).map(({ text }) => text);
	expect(textsOf(plain, record.sequence, [[66, 72]], true)).toEqual([
		"C66",
		"5′",
		"3′ U72",
	]);
	expect(
		textsOf(plain, record.sequence, [[66, 72]], true, { position: 1 }),
	).toEqual(["C66", "5′ A1", "3′ U72"]);
	const at = { position: 10, chain: "B" };
	const of = labelsOf(complex, record.sequence, [], true, at);
	expect(of[0].text).toBe("G10");
	expect(of[0].key).toMatch(/^1 B /);
	expect(of.filter(({ text }) => text === "G10")).toHaveLength(1);
	expect(
		textsOf(complex, record.sequence, [], true, { position: 10 }).slice(0, 2),
	).toEqual(["G10", "G10"]);
	// What each is pressed for: a chain, a base in it, what is missing, or something that is not the record.
	const named = (text: string, copy = 0) =>
		labels.filter((label) => label.text === text)[copy].names;
	const all = {
		ranges: [[1, 72]],
		chain: "A",
		isChain: true,
	};
	expect(named("Chain A 5′")).toEqual(all);
	expect(named("Chain A")).toEqual(all);
	expect(named("3′", 1)).toEqual({ ranges: [[72, 72]], chain: "B" });
	expect(named("A16", 1)).toEqual({ ranges: [[16, 16]], chain: "B" });
	expect(named("17–19 missing")).toEqual({ ranges: [[17, 19]], chain: "A" });
	const [{ first, length, what }] = complex.others;
	expect(what).toBe("Chain P is protein, 10 residues");
	expect(named("Chain P")).toEqual({ other: first, count: length });
	expect(named("Chain P", 1)).toEqual({ other: first, count: length });
	// While the pointer is on it each says what it is for, but a base and a small molecule, which the line below tells anyway.
	const told = (text: string, copy = 0) =>
		labels.filter((label) => label.text === text)[copy].tells;
	expect(told("Chain A 5′")).toBe("Chain A · 69 of 72 nt of RNA-001");
	expect(told("Chain B")).toBe("Chain B · 72 nt of RNA-001");
	expect(told("Chain P")).toBe(what);
	expect(told("17–19 missing")).toBe(
		"Not in chain A: 17–19 (would be 117–119)",
	);
	for (const text of ["3′", "A16", "Ψ8", "BNZ"])
		expect(told(text), text).toBeUndefined();
	expect(complex.why(first)).toMatch(/ is not part of RNA-001/);
	expect(labelsOf(plain, record.sequence, [], true)[0].names).toEqual({
		ranges: [[1, 1]],
	});
	expect(labelsOf(complex, record.sequence, [[72, 72]], true)[1].names).toEqual(
		{ ranges: [[72, 72]], chain: "A" },
	);
	// Without names only what is selected and what is missing have their words, and of many runs only the first and the last end.
	expect(textsOf(complex, record.sequence, [[72, 72]], false)).toEqual([
		"U72",
		"U72",
		"17–19 missing",
	]);
	const many = Array.from(
		{ length: 9 },
		(_, i) => [i * 6 + 1, i * 6 + 2] as const,
	);
	expect(
		labelsOf(plain, record.sequence, many, false).map(({ text }) => text),
	).toEqual(["A1", "U50"]);
	expect(
		labelsOf(plain, record.sequence, [], true).map(({ text }) => text),
	).toEqual(["5′", "3′"]);
});

test("a modified base has its name in the model, unless there are many", () => {
	const textsOf = (chains: Record<string, string[]>, at?: number) => {
		const file = fileOf(linkedOf(chains), small);
		return labelsOf(
			file,
			small.sequence,
			[],
			true,
			at ? { position: at } : undefined,
		).flatMap(({ text }) => (/ is /.test(text) ? [text] : []));
	};
	const [a, b] = [
		["1 G 1", "2 PSU 2", "5 U 5"],
		["1 G 1", "2 G 2", "5 U 5"],
	];
	expect(textsOf({ A: a })).toEqual(["G2 is Ψ"]);
	// The copies need not be the same.
	expect(textsOf({ A: a, B: b })).toEqual(["G2 is Ψ"]);
	expect(textsOf({ A: a, B: a })).toEqual(["G2 is Ψ", "G2 is Ψ"]);
	// The base that the keyboard is on has one word.
	expect(textsOf({ A: a }, 2)).toEqual(["G2 is Ψ"]);
	// At an end it is written with the end.
	const atEnd = { A: ["1 PSU 1", "2 G 2"] };
	expect(textsOf(atEnd, 1)).toEqual(["5′ G1 is Ψ"]);
	expect(textsOf(atEnd)).toEqual(["5′ G1 is Ψ"]);
	// In a tRNA there would be nothing else to read.
	const many = Object.fromEntries("ABCDEFGHI".split("").map((id) => [id, a]));
	expect(textsOf(many)).toEqual([]);
});

/** What Go to finds of this name that is not the record, or why it finds nothing. */
const soughtIn = (file: ModelFile) => {
	const of: Structured = { ...record, file: file.names };
	return (text: string) => {
		const target = targetOf(text, of);
		return "why" in target ? target.why : target.site;
	};
};
const siteOf = (file: ModelFile, text: string) => {
	const site = soughtIn(file)(text);
	if (!site || typeof site === "string") throw new Error(`${text}: ${site}`);
	return site;
};

test("Go to finds what is not the record too: by its name, its number, its chain", () => {
	const sought = soughtIn(bound);
	const placeOf = (text: string) => siteOf(bound, text).place;
	for (const text of [
		"bnz",
		"BNZ 201",
		"BNZ201",
		"L:201",
		"BNZ in chain L",
		"bnz 201 in l",
	])
		expect(placeOf(text), text).toBe("BNZ 201 in chain L");
	expect(placeOf("MG")).toBe("MG 202 in chain L");
	expect(placeOf("LYS 2")).toBe("LYS 2 in chain P");
	expect(placeOf("P:3")).toBe("ARG 3 in chain P");
	expect(placeOf("P:3-7")).toBe("3–7 of chain P");
	expect(placeOf("chain p")).toBe("Chain P");
	expect(siteOf(bound, "chain P").residues).toHaveLength(10);
	// Beside others it is one of what is selected: "BNZ, 24" is from the one to the other.
	const listed = (text: string) => {
		const target = targetOf(text, { ...record, file: bound.names });
		if ("why" in target) throw new Error(target.why);
		const { cursor, ranges, site, chain } = target;
		return [cursor[0], ranges, site?.place, chain];
	};
	expect(listed("BNZ, 24")).toEqual([
		24,
		[[24, 24]],
		"BNZ 201 in chain L",
		undefined,
	]);
	expect(listed("B:124, P:3")).toEqual([
		24,
		[[24, 24]],
		"ARG 3 in chain P",
		"B",
	]);
	expect(listed("BNZ and MG")).toEqual([
		1,
		[],
		"BNZ 201 and MG 202 in chain L",
		undefined,
	]);
	expect(sought("BNZ, ZN")).toMatch(/^ZN: Nothing here has that name\. /);
	// Whoever does not know what the file calls it is told.
	expect(sought("magnesium")).toBe(
		"Nothing here has that name. It takes a position, a range such as 10–20, or a name such as Stem 1, BNZ, MG or chain P",
	);
	expect(sought("MG in chain A")).toBe(
		"Chain A has no MG: there is MG 202 in chain L",
	);
	expect(sought("Stem 1 in chain P")).toBe(
		"Chain P is not RNA-001, and has no Stem 1",
	);
	// An amino acid without its number is in most proteins many times.
	for (const text of ["LYS", "ZN", "MG 1"])
		expect(sought(text), text).toMatch(/^Nothing here has that name\. /);
	// "A" is a base, and nothing of the record is taken for a thing beside it.
	expect(sought("A")).toMatch(/^Nothing here has that name\. /);
	expect(sought("stem 1")).toBeUndefined();
	// Several of one name are told apart by their chains and numbers, and of many only the first ones are named.
	const ions = (count: number) =>
		soughtIn(
			fileOf(
				linkedOf({
					A: ["1 G 1", "2 G 2"],
					M: Array.from({ length: count }, (_, i) => `${i + 1} MG`),
				}),
				small,
			),
		)("mg");
	expect(ions(2)).toBe("There are 2 of MG: M:1 and M:2");
	expect(ions(12)).toBe("There are 12 of MG: M:1, M:2, M:3 and 9 more");
});

test("what is beside the record says which bases it touches, and how near", () => {
	const textOf = (file: ModelFile, text: string) =>
		file.siteText(siteOf(file, text));
	expect(textOf(bound, "BNZ")).toBe(
		"BNZ 201 in chain L · in chain A: A21 (121) 3.3 Å, its C5 to BNZ C5 · C22 (122) 3.4 Å, its C4 to BNZ C2",
	);
	// Of a protein it is said which of its residues that is, also one that is the nearest of no base.
	expect(textOf(bound, "chain P")).toBe(
		"Chain P · LEU 4, ASP 7 and GLY 8 are within 4 Å of C40, C41 and U39 in chain A, the nearest LEU 4 O to C40 C5′, 2.9 Å",
	);
	expect(textOf(bound, "P:5-7")).toBe(
		"5–7 of chain P · ASP 7 is within 4 Å of C40 in chain A, the nearest ASP 7 C to C40 C4′, 3.7 Å",
	);
	expect(textOf(complex, "MG")).toBe(
		"MG 202 in chain L · nothing of RNA-001 within 4 Å: the nearest is A24 in chain A, 18.6 Å away",
	);
	expect(bound.besideIt(siteOf(bound, "MG"))).toEqual({
		ranges: [[32, 33]],
		nearest: 33,
		count: 2,
		chain: "A",
	});
	expect(complex.besideIt(siteOf(complex, "MG")).count).toBe(0);
	// Between two copies it is told of both, and more than three are only counted. Atoms are 6 Å apart here, or on one place.
	const between = linkedOf({
		A: ["1 G 1", "2 G 2"],
		B: ["1 G 1", "2 G 2"],
		M: ["1 MG"],
	});
	const places = [0, 9, 2, 3, 1];
	for (const [i, residue] of between.model.chains
		.flatMap(({ residues }) => residues)
		.entries())
		residue.atoms[0].x = places[i];
	const two = fileOf(between, small);
	expect(textOf(two, "MG")).toBe(
		"MG 1 in chain M · in chain A: G1 1.0 Å, its P to MG P, a bond or a clash · in chain B: G1 1.0 Å, its P to MG P, a bond or a clash · G2 2.0 Å, its P to MG P, a bond or a clash",
	);
	expect(two.besideIt(siteOf(two, "MG")).chain).toBeUndefined();
	// What is a part of one of the chains is there told of both by name, also where the other one is nearer.
	const inOwn = linkedOf({
		A: ["1 G 1", "2 G 2", "9 MG"],
		B: ["1 G 1", "2 G 2"],
	});
	for (const [i, residue] of inOwn.model.chains
		.flatMap(({ residues }) => residues)
		.entries())
		residue.atoms[0].x = [40, 3.2, 0, -2.9, -40][i];
	expect(textOf(fileOf(inOwn, small), "MG")).toBe(
		"MG 9 in chain A · in chain B: G1 2.9 Å, its P to MG P · in chain A: G2 3.2 Å, its P to MG P",
	);
	inOwn.model.chains[1].residues[0].atoms[0].x = -30;
	expect(textOf(fileOf(inOwn, small), "MG")).toBe(
		"MG 9 in chain A · G2 3.2 Å, its P to MG P",
	);
	const crowd = linkedOf({
		A: ["1 G 1", "2 G 2", "3 C 3", "4 A 4", "5 U 5"],
		M: ["1 MG"],
	});
	for (const [i, residue] of crowd.model.chains[0].residues.entries())
		residue.atoms[0].x = i;
	crowd.model.chains[1].residues[0].atoms[0].x = 0.5;
	expect(textOf(fileOf(crowd, small), "MG")).toBe(
		"MG 1 in chain M · 5 nt within 4 Å, the nearest G1 0.5 Å, its P to MG P, a bond or a clash",
	);
	// Of many residues and bases it is how many.
	const crowdOf = (called: string) => {
		const linked = linkedOf({
			A: ["1 G 1", "2 G 2", "3 C 3", "4 A 4", "5 U 5"],
			W: [1, 2, 3, 4].map((number) => `${number} ${called}`),
		});
		for (const { residues } of linked.model.chains)
			for (const [i, { atoms }] of residues.entries()) atoms[0].x = i / 2;
		return linked;
	};
	const many = fileOf(crowdOf("SAM"), small);
	expect(
		many.siteText(
			many.siteOfAll(["W:1", "W:2", "W:3"].map((one) => siteOf(many, one))),
		),
	).toMatch(/ · SAM 1, SAM 2 and SAM 3 are within 4 Å of 5 nt, the nearest /);
	expect(textOf(many, "chain W")).toMatch(
		/^Chain W · 4 residues are within 4 Å of 5 nt, the nearest /,
	);
	// Water touches everything: it is only told of one that is asked for, whatever the file calls it.
	for (const called of ["HOH", "SOL", "TIP3"]) {
		const wet = fileOf(crowdOf(called), small);
		expect(textOf(wet, "W:1")).toMatch(
			new RegExp(`^${called} 1 in chain W · 5 nt within 4 Å, the nearest G1 `),
		);
		expect(wet.measuresOf([], undefined, siteOf(wet, "W:1"))).toHaveLength(5);
		const [, ...copied] =
			wet.distancesOf([], undefined, siteOf(wet, "W:1"))?.split("\n") ?? [];
		expect(copied).toHaveLength(5);
		for (const line of copied) {
			expect(line).toContain(`\t${called}\tW\t1\t`);
			// Each base has one atom here: the nearest one, and near.
			expect(line).toMatch(/\twithin 4 Å, nearest atoms$/);
		}
		const all = siteOf(wet, "chain W");
		expect(wet.isWaters(all)).toBe(true);
		expect(wet.isWaters(siteOf(wet, "W:1"))).toBe(false);
		expect(wet.siteText(all)).toBe(
			"Chain W · 4 waters, which are measured one by one",
		);
		expect(wet.measuresOf([], undefined, all)).toEqual([]);
		expect(wet.distancesOf([], undefined, all)).toBeUndefined();
		expect(wet.besideIt(all).count).toBe(0);
		expect(wet.hasTouches()).toBe(false);
	}
	// Under the pointer it is told as finely as when it is selected.
	const close = crowdOf("HOH");
	for (const [i, { atoms }] of close.model.chains[0].residues.entries())
		atoms[0].x = i === 0 ? -2.77 : 100;
	expect(fileOf(close, small).placeOf(5)).toBe(
		"HOH 1 in chain W · not part of small · 2.8 Å from G1",
	);
	// Whoever asks for the distance from a base to one gets it.
	const one = crowdOf("HOH");
	residuesOf(one.model)[4].atoms[0].x = 30;
	const wet = fileOf(one, small);
	const those = (ranges: Range[]) =>
		wet.measuresOf(ranges, undefined, siteOf(wet, "W:1"));
	expect(those([])).toHaveLength(4);
	expect(those([[5, 5]])).toHaveLength(5);
});

test("under the pointer it is told what it is, which atom, and what it touches", () => {
	const at = (text: string) =>
		bound.residues.indexOf(siteOf(bound, text).residues[0]);
	expect(bound.placeOf(at("BNZ"), "C5")).toBe(
		"BNZ 201 atom C5 in chain L · in chain A: A21 (121) 3.3 Å, its C5 to BNZ C5 · C22 (122) 3.4 Å, its C4 to BNZ C2",
	);
	expect(bound.placeOf(at("P:1"))).toMatch(
		/^MET 1 in chain P · not part of RNA-001 · \d+\.\d Å from [ACGU]\d+ in chain A$/,
	);
	const base = bound.copies[0].at.get(21) as number;
	expect(bound.placeOf(base, "C1'")).toBe(
		"atom C1′ · 121 in chain A · 3.3 Å from BNZ 201",
	);
	expect(bound.placeOf(base)).toBe("121 in chain A · 3.3 Å from BNZ 201");
});

test("what touches the bases that are selected is told of them", () => {
	const loop: Range[] = [[16, 25]];
	const textsOf = (...asked: Parameters<ModelFile["besideThem"]>) =>
		bound.besideThem(...asked).map(({ text }) => text);
	expect(textsOf(loop)).toEqual(["BNZ 201: 3.3 Å from A21 in chain A"]);
	expect(bound.besideThem(loop)[0].site.place).toBe("BNZ 201 in chain L");
	// In the copy that is meant, and of protein all of it.
	expect(textsOf(loop, "A")).toHaveLength(1);
	expect(textsOf(loop, "B")).toEqual([]);
	expect(textsOf([[30, 41]])).toEqual([
		"MG 202: 2.1 Å from A33 in chain A",
		"Chain P: 2.9 Å from C40 in chain A",
	]);
	expect(bound.besideThem([[40, 41]])[0].site.residues).toHaveLength(10);
	// The nearest first, and not in the order of the sequence.
	expect(textsOf([[16, 41]]).map((text) => text.split(":")[0])).toEqual([
		"MG 202",
		"Chain P",
		"BNZ 201",
	]);
	// Of the whole record it is the file that is told of.
	expect(textsOf([[1, 72]])).toEqual([]);
	expect(textsOf([[1, 10]])).toEqual([]);
	expect(complex.besideThem(loop)).toEqual([]);
	// Of two bases in two copies each is meant in its own, and what touches the other one there is not told of.
	const two: Range[] = [
		[21, 21],
		[39, 39],
	];
	const spots = (first: string, second: string) => [
		{ chain: first, position: 21 },
		{ chain: second, position: 39 },
	];
	expect(textsOf(two, undefined, spots("A", "B"))).toEqual([
		"BNZ 201: 3.3 Å from A21 in chain A",
	]);
	expect(textsOf(two, undefined, spots("B", "A"))).toEqual([
		"Chain P: 3.9 Å from U39 in chain A",
	]);
	expect(textsOf(two)).toHaveLength(2);
});

test("a base says what is beside it, and in which copy", () => {
	expect(bound.names.textOf(21)).toBe(
		"121 in chains A and B · in chain A 3.3 Å from BNZ 201",
	);
	expect(bound.names.textOf(20)).toBe("120 in chains A and B");
	// All that touches it, and not only the nearest.
	expect(bound.names.textOf(40)).toBe(
		"140 in chains A and B · in chain A 2.9 Å from LEU 4, 3.1 Å from GLY 8 and 3.7 Å from ASP 7",
	);
	const residueOf = (position: number, copy = 0) =>
		bound.copies[copy].at.get(position) as number;
	expect(bound.touchesOf(residueOf(21))).toBe("BNZ 201 (3.3)");
	expect(bound.touchesOf(residueOf(21, 1))).toBe("");
	// A row of the small molecule names the bases.
	const bnz = bound.residues.findIndex(({ name }) => name === "BNZ");
	expect(bound.touchesOf(bnz)).toBe("A21 (3.3), C22 (3.4)");
	expect(bound.hasTouches()).toBe(true);
	expect(complex.hasTouches()).toBe(false);
	expect(plain.hasTouches()).toBe(false);
	// Water is beside everything, and is not told.
	const wet = fileOf(linkedOf({ A: ["1 G 1", "2 G 2"], W: ["1 HOH"] }), small);
	expect(wet.hasTouches()).toBe(false);
});

test("a copied table and the copied distances say what touches a base", () => {
	const of = { ...record, file: bound.names };
	const [head, first, second] = tableOf(of, [[21, 22]], []).split("\n");
	const at = head
		.split("\t")
		.indexOf("Within 4 Å in chain A, other bases left out");
	expect(at).toBeGreaterThan(0);
	expect(first.split("\t")[at]).toBe("BNZ 201 (3.3)");
	expect(second.split("\t")[at]).toBe("BNZ 201 (3.4)");
	// What touches nothing is told from what is not there.
	const [, missing, lonely] = tableOf(of, [[19, 20]], []).split("\n");
	expect(missing.split("\t")[at]).toBe("");
	expect(lonely.split("\t")[at]).toBe("none");
	expect(
		tableOf({ ...record, file: complex.names }, [[1, 1]], []),
	).not.toContain("Within");
	const linesOf = (...asked: Parameters<ModelFile["distancesOf"]>) =>
		bound.distancesOf(...asked)?.split("\n") ?? [];
	const bnz = siteOf(bound, "BNZ");
	const HEAD = [
		"Record",
		...["From", "From chain", "From number in the file", "From atom"],
		...["To", "To chain", "To number in the file", "To atom"],
		...["Å", "Measured"],
	].join("\t");
	const touch = [
		"RNA-001\tA21\tA\t121\tC5\tBNZ\tL\t201\tC5\t3.32\twithin 4 Å, nearest atoms",
		"RNA-001\tC22\tA\t122\tC4\tBNZ\tL\t201\tC2\t3.39\twithin 4 Å, nearest atoms",
	];
	// The nearest atoms are what the drawing shows. Whoever goes on from here needs every two that touch, and which is which.
	const own = linesOf([], undefined, bnz);
	expect(own.slice(0, 3)).toEqual([HEAD, ...touch]);
	const rest = own.slice(3).map((line) => line.split("\t"));
	expect(rest).toHaveLength(14);
	expect(new Set(rest.map((cells) => cells.at(-1)))).toEqual(
		new Set(["within 4 Å"]),
	);
	const fars = rest.map((cells) => Number(cells.at(-2)));
	expect(fars).toEqual([...fars].sort((a, b) => a - b));
	expect(fars.at(-1)).toBeLessThanOrEqual(4);
	// What is measured beyond that is in it too, and between two bases without a ligand.
	const more = linesOf([[45, 45]], "A", bnz);
	// It is what the person has selected, and stands before the others.
	expect([more[0], ...more.slice(2)]).toEqual(own);
	expect(more[1]).toMatch(
		/^RNA-001\tC45\tA\t145\t.*\tBNZ\tL\t201\t.*\tnearest atoms$/,
	);
	// A modified base is not the one that the record has.
	expect(linesOf([[8, 9]], "A")[1]).toMatch(
		/^RNA-001\tU8 \(PSU\)\tA\t108\t\S+\t[ACGU]9\tA\t109\t\S+\t\d\.\d\d\t/,
	);
	expect(linesOf([[8, 9]], "A").join("\n")).toContain(
		"\tnearest atoms of the bases",
	);
	expect(
		linesOf(
			[
				[20, 20],
				[45, 45],
			],
			"A",
		)
			.slice(1)
			.join(),
	).toMatch(
		/^RNA-001\tA20\tA\t120\tP\tC45\tA\t145\tP\t62\.\d\d\tnearest atoms,RNA-001\tA20\tA\t120\tC1'\tC45\tA\t145\tC1'\t\d+\.\d\d\tC1′ to C1′$/,
	);
	expect(bound.distancesOf([[21, 21]])).toBeUndefined();
	// Of a protein every residue that touches a base is there, and not only the nearest one of each base.
	const protein = linesOf([], undefined, siteOf(bound, "chain P"));
	expect(new Set(protein).size).toBe(protein.length);
	const pairs = protein.flatMap((line) => {
		const [, base, , , , name, , number, , , what] = line.split("\t");
		return what === "within 4 Å, nearest atoms"
			? [`${base} ${name} ${number}`]
			: [];
	});
	expect(new Set(pairs).size).toBe(pairs.length);
	const each = siteOf(bound, "chain P").residues.flatMap((residue) =>
		linesOf([], undefined, siteOf(bound, `P:${residue.number}`))
			.slice(1)
			.map((line) => line.split("\t"))
			.filter((cells) => Number(cells[9]) <= 4)
			.map(([, base, , , , name, , number]) => `${base} ${name} ${number}`),
	);
	expect(new Set(pairs)).toEqual(new Set(each));
	expect(pairs.length).toBeGreaterThan(
		bound.touchedBy(siteOf(bound, "chain P")).length,
	);
});

test("two that are no bases are measured from one to the other", () => {
	const [bnz, mg] = [siteOf(bound, "BNZ"), siteOf(bound, "MG")];
	const both = bound.siteOfAll([bnz, mg]);
	expect(both.place).toBe("BNZ 201 and MG 202 in chain L");
	expect(bound.siteText(both)).toMatch(
		/^BNZ 201 and MG 202 in chain L · \d+\.\d Å between the nearest atoms, C\d and MG$/,
	);
	const [first, ...others] = bound
		.measuresOf([], undefined, both)
		.filter(({ from }) => bound.copyOf(from.residue) === undefined);
	expect(others).toEqual([]);
	expect(bound.measureText(first)).toBe(`${first.far.toFixed(1)} Å`);
	expect(bound.measureNotes([], undefined, both)).toEqual([
		{
			text: `BNZ 201 to MG 202: ${first.far.toFixed(1)} Å between the nearest atoms, ${first.from.atom} and MG`,
			measured: [[first]],
		},
	]);
	expect(bound.distancesOf([], undefined, both)).toContain(
		`BNZ\tL\t201\t${first.from.atom}\tMG\tL\t202\tMG\t${first.far.toFixed(2)}`,
	);
	// Where neither touches the record nothing else is measured: a line that runs on to a base would be taken for this one.
	const far = complex.siteOfAll([
		siteOf(complex, "BNZ"),
		siteOf(complex, "MG"),
	]);
	expect(complex.measuresOf([], undefined, far)).toHaveLength(1);
	// Of other chains each says where it is, and three have no one distance.
	const protein = siteOf(bound, "P:4");
	expect(bound.siteOfAll([mg, protein]).place).toMatch(
		/^MG 202 in chain L and [A-Z]{3} 4 in chain P$/,
	);
	const three = bound.siteOfAll([bnz, mg, protein]);
	expect(bound.siteText(three)).toMatch(
		/ · BNZ 201, MG 202 and LEU 4 are within 4 Å of 6 nt in chain A, the nearest MG 202 to A33 C1′, 2\.1 Å$/,
	);
	// A residue of a protein that is selected with all of it is in it once.
	const chain = bound.siteOfAll([protein, siteOf(bound, "chain P")]);
	expect(chain.parts).toBeUndefined();
	expect(chain.residues).toHaveLength(10);
});

test("lines run to what touches, to a base that is selected as well, and between two bases", () => {
	const bnz = siteOf(bound, "BNZ");
	const farOf = (...asked: Parameters<ModelFile["measuresOf"]>) =>
		bound.measuresOf(...asked).map(({ far }) => far.toFixed(1));
	const textsOf = (...asked: Parameters<ModelFile["measureNotes"]>) =>
		bound.measureNotes(...asked).map(({ text }) => text);
	expect(farOf([], undefined, bnz)).toEqual(["3.3", "3.4"]);
	expect(textsOf([], undefined, bnz)).toEqual([]);
	// One that touches it has its line already: in the copy that the person is on.
	expect(farOf([[21, 21]], "A", bnz)).toEqual(["3.3", "3.4"]);
	expect(textsOf([[21, 21]], "A", bnz)).toEqual([
		"A21 in chain A to BNZ 201: 3.3 Å between the nearest atoms, C5 and C5",
	]);
	// To another one there is one line more, from the copy where it is nearest.
	expect(farOf([[45, 45]], undefined, bnz)).toEqual(["3.3", "3.4", "76.0"]);
	expect(textsOf([[45, 45]], undefined, bnz)).toEqual([
		"C45 in chain A to BNZ 201: 76.0 Å between the nearest atoms, P and C5",
	]);
	// Of several bases it is the nearest one, and the note says so: else the lines to others would be taken for theirs.
	expect(farOf([[45, 46]], undefined, bnz)).toEqual(["3.3", "3.4", "76.0"]);
	expect(textsOf([[45, 46]], undefined, bnz)).toEqual([
		"C45 in chain A to BNZ 201: 76.0 Å between the nearest atoms, P and C5 · the nearest of the bases that are selected",
	]);
	expect(textsOf([[20, 23]], "A", bnz)).toEqual([
		"A21 in chain A to BNZ 201: 3.3 Å between the nearest atoms, C5 and C5 · the nearest of the bases that are selected",
	]);
	expect(farOf([[20, 23]], "A", bnz)).toEqual(["3.3", "3.4"]);
	// Of the whole record nobody has to be told which one is the nearest.
	expect(textsOf([[1, 72]], undefined, bnz)).toEqual([]);
	// What touches nothing is measured to what is nearest.
	expect(complex.measuresOf([], undefined, siteOf(complex, "MG"))).toHaveLength(
		1,
	);
	// Two bases, in each copy or in the one that the person is on.
	const ends: Range[] = [
		[20, 20],
		[45, 45],
	];
	expect(farOf(ends)).toEqual(["62.1", "62.1"]);
	expect(textsOf(ends)[0]).toMatch(
		/^A20 to C45: 62\.1 Å in chains A and B between the nearest atoms, P and P$/,
	);
	expect(bound.measuresOf([], undefined, bnz).map(bound.measureText)).toEqual([
		"A21 (C5) 3.3 Å",
		"C22 (C4) 3.4 Å",
	]);
	expect(bound.measuresOf(ends, "B").map(bound.measureText)).toEqual([
		"62.1 Å",
	]);
	expect(farOf(ends, "B")).toEqual(["62.1"]);
	// Whoever is on one copy is told which one that is.
	expect(textsOf(ends, "B")[0]).toMatch(
		/^A20 to C45: 62\.1 Å in chain B between the nearest atoms, P and P$/,
	);
	const alone = fileOf(linkedOf({ A: ["1 G 1", "2 G 2", "3 C 3"] }), small);
	expect(
		alone.measureNotes([
			[1, 1],
			[3, 3],
		])[0].text,
	).not.toContain(" in ");
	// Of the next one it is not the bond that is asked for.
	const [next] = bound.measuresOf([[21, 22]], "A");
	for (const { atom } of [next.from, next.to]) expect(atom).not.toMatch(/['P]/);
	expect(textsOf([[21, 22]], "A")[0]).toMatch(
		/^A21 to C22: \d+\.\d Å in chain A between the nearest atoms of the bases, [CNO]\d and [CNO]\d \(the backbone joins them\)$/,
	);
	// Neither one base nor three have a distance.
	for (const ranges of [
		[[20, 20]],
		[[20, 22]],
		[
			[1, 2],
			[5, 5],
		],
	] as Range[][])
		expect(farOf(ranges)).toEqual([]);
	// One that this copy lacks has none there.
	expect(
		farOf(
			[
				[18, 18],
				[45, 45],
			],
			"A",
		),
	).toEqual([]);
});

test("a base in one copy is measured to one in another, where they were selected so", () => {
	const ends: Range[] = [
		[20, 20],
		[45, 45],
	];
	const across = [
		{ chain: "B", position: 20 },
		{ chain: "A", position: 45 },
	];
	const [one, ...more] = bound.measuresOf(ends, undefined, undefined, across);
	expect(more).toEqual([]);
	expect(bound.copyOf(one.from.residue)).toBe("B");
	expect(bound.copyOf(one.to.residue)).toBe("A");
	const [note] = bound.measureNotes(ends, undefined, undefined, across);
	expect(note.text).toBe(
		`A20 in chain B to C45 in chain A: ${one.far.toFixed(1)} Å between the nearest atoms, ${one.from.atom.replace("'", "′")} and ${one.to.atom.replace("'", "′")}`,
	);
	const lines = bound.distancesOf(ends, undefined, undefined, across);
	expect(lines).toContain("A20\tB\t120\tP\tC45\tA\t145\tP\t");
	expect(lines).not.toContain("A20\tA");
	// The next base is the next one only in its own chain: elsewhere no backbone joins the two, and all of both is measured.
	const near: Range[] = [[20, 21]];
	const ofNear = (first: string) =>
		bound
			.distancesOf(near, undefined, undefined, [
				{ chain: first, position: 20 },
				{ chain: "A", position: 21 },
			])
			?.split("\n")
			.filter((line) => line.startsWith("RNA-001\tA20\tA\t") || first === "B")
			.map((line) => line.split("\t").at(-1));
	expect(ofNear("A")).toContain("nearest atoms of the bases");
	expect(ofNear("B")).toContain("nearest atoms");
	expect(ofNear("B")).not.toContain("nearest atoms of the bases");
	expect(bound.whereAre(ends, undefined, across)).toBe(
		"20 in chain B, 45 in chain A",
	);
	// The same base in both copies is a pair of ends as well.
	const [same] = bound.measuresOf([[20, 20]], undefined, undefined, [
		{ chain: "A", position: 20 },
		{ chain: "B", position: 20 },
	]);
	expect(same.far).toBeGreaterThan(5);
	// Once something else is selected, or both are in one copy, it is asked in each copy again.
	expect(bound.measuresOf([[45, 45]], undefined, undefined, across)).toEqual(
		[],
	);
	expect(
		bound.measuresOf(ends, undefined, undefined, [
			{ chain: "A", position: 20 },
			{ chain: "A", position: 45 },
		]),
	).toHaveLength(2);
	// It can be asked for by name, but only of single bases.
	const of = { ...record, file: bound.names };
	expect(targetOf("B:120, A:145", of)).toEqual({
		cursor: [20, 20],
		ranges: ends,
		spots: across,
	});
	expect(targetOf("B:120-121, A:145", of)).toHaveProperty("why");
});

test("of an ion the table has every atom near it, and of two bases also phosphorus and sugar", () => {
	const mg = siteOf(bound, "MG");
	const [, ...lines] = bound.distancesOf([], undefined, mg)?.split("\n") ?? [];
	const cells = lines.map((line) => line.split("\t"));
	const [spot] = bound.whereIs(mg);
	const at = residuesOf(BOUND.model)[spot].atoms[0];
	const near = residuesOf(BOUND.model)
		.filter((_, i) => BOUND.positions[i] !== undefined)
		.flatMap(({ atoms }) => atoms)
		.filter(
			({ element, x, y, z }) =>
				element !== "H" && Math.hypot(x - at.x, y - at.y, z - at.z) <= 4,
		);
	expect(cells).toHaveLength(Math.max(near.length, 1));
	const fars = cells.map((line) => Number(line.at(-1)));
	expect(fars).toEqual([...fars].sort((a, b) => a - b));
});

test("a neighbour in the strand touches nothing, by its number and also with a letter behind it", () => {
	/** The bases stand 2.5 Å from what comes before the first of them, and there is no atom that joins the two. */
	const near = (
		before: string,
		first = "101 G 1",
		kind: Residue["kind"] | undefined = undefined,
	) => {
		const linked = linkedOf({ A: [before, first, "102 G 2", "103 C 3"] });
		for (const [i, { atoms }] of linked.model.chains[0].residues.entries())
			Object.assign(atoms[0], { name: "C1'", element: "C", x: i * 2.5 });
		if (kind) Object.assign(linked.model.chains[0].residues[0], { kind });
		const file = fileOf(linked, small);
		return file.placeOf(0).includes("within") || file.hasTouches();
	};
	expect(near("100 A")).toBe(false);
	expect(near("100A A")).toBe(false);
	expect(near("101 A", "101A G 1")).toBe(false);
	expect(near("101A A", "101B G 1")).toBe(false);
	expect(near("-1 A", "0 G 1")).toBe(false);
	// These do not follow on each other.
	expect(near("99 A")).toBe(true);
	expect(near("101B A", "101A G 1")).toBe(true);
	expect(near("100 A", "101A G 1")).toBe(true);
	// And what the next one in the file lies against, though a bond would be no longer, if it is a ligand.
	const against = linkedOf({ A: ["1 G 1", "2 G 2", "3 C 3", "4 BNZ"] });
	Object.assign(residuesOf(against.model)[3].atoms[0], { x: 12 + 1.7 });
	expect(fileOf(against, small).hasTouches()).toBe(true);
	expect(fileOf(against, small).placeOf(3)).toContain("· C3 1.7 Å");
	// Nor does what is no base, whatever its number, be it a ligand or the end of a protein.
	expect(near("100 GTP")).toBe(true);
	expect(near("100 A", "101 G 1", "amino")).toBe(true);
});

test("what a line leads to is drawn atom by atom, and nothing else is", () => {
	const bnz = siteOf(bound, "BNZ");
	const named = (all: readonly number[]) =>
		all.map((residue) => BOUND.positions[residue]).sort();
	expect(named(bound.closeOf([], undefined, bnz))).toEqual([21, 22, undefined]);
	expect(bound.closeOf([[20, 22]])).toEqual([]);
	expect(named(bound.closeOf([[21, 22]], "A"))).toEqual([21, 22]);
	const of = (close: readonly number[]) =>
		ribbon(BOUND.model, [], new Set(close));
	const tinted = ({ tints, owners }: ReturnType<typeof of>) =>
		new Set([...owners].filter((_, i) => tints[i] > 0));
	const close = bound.closeOf([], undefined, bnz);
	// Of a base also the carbon has a colour of its own, whatever its value is.
	const { tints, owners } = of(close);
	expect(
		tints.some((tint, i) => tint === CARBON && close.includes(owners[i])),
	).toBe(true);
	const before = tinted(of([]));
	const now = tinted(of(close));
	expect([...now].filter((residue) => !before.has(residue)).sort()).toEqual(
		close.filter((residue) => BOUND.positions[residue] !== undefined).sort(),
	);
});

test("Go to knows a chain, a kind and a base by the name that the file has for it", () => {
	const of = { ...record, file: bound.names };
	const target = (text: string) => targetOf(text, of);
	expect(target("P")).toEqual(target("chain P"));
	expect(target("protein")).toEqual(target("chain P"));
	expect(target("Ligand")).toEqual(target("BNZ"));
	expect(target("ion")).toEqual(target("MG"));
	expect(target("psu")).toMatchObject({ ranges: [[8, 8]] });
	// The letter of a base stays one, and a number of something else is told.
	expect(target("201")).toHaveProperty(
		"why",
		expect.stringContaining("201 in the file is BNZ 201 in chain L"),
	);
	expect(targetOf("protein", record)).toHaveProperty("why");
});

test("the elements that a model has are told with their colours", () => {
	expect(bound.tints.map(([name]) => name)).toEqual(
		expect.arrayContaining(["C", "N", "O", "P", "metal"]),
	);
	expect(
		tintsIn({
			name: "one",
			chains: [
				{
					...BOUND.model.chains[0],
					residues: BOUND.model.chains[0].residues.slice(0, 1).map((one) => ({
						...one,
						atoms: one.atoms.filter(({ element }) => element === "C"),
					})),
				},
			],
		}).map(([name]) => name),
	).toEqual(["C"]);
});

test("water is not measured: a base that only water is near to has nothing beside it", () => {
	const wet = linkedOf({
		A: ["1 G 1", "2 G 2"],
		B: ["1 G 1", "2 G 2"],
		W: ["1 HOH", "2 HOH", "3 HOH"],
		M: ["1 MG"],
	});
	const places = [0, 40, 80, 120, 1, 41, 121, 43];
	for (const [i, residue] of residuesOf(wet.model).entries())
		residue.atoms[0].x = places[i];
	const file = fileOf(wet, small);
	const touches = residuesOf(wet.model).map((_, i) => file.touchesOf(i));
	expect(touches[0] || undefined).toBeUndefined();
	expect(touches[1]).toBe("MG 1 (3.0)");
	expect(touches[7]).toBe("G2 (3.0)");
	// Where nobody sees the water, or where somebody may take the drawing for all that there is, it is named.
	expect(file.freeOf([[2, 2]])).toBe("Only water within 4 Å in chain B");
	const [head, first, second, third] = tableOf(
		{
			...small,
			elements: elementsOf({ ...small, pairs: [] }),
			file: file.names,
		},
		[[1, 3]],
		[],
	)
		.split("\n")
		.map((line) => line.split("\t"));
	const [inA, inB] = ["A", "B"].map((id) =>
		head.indexOf(`Within 4 Å in chain ${id}, other bases left out`),
	);
	expect([first[inA], second[inA], third[inA]]).toEqual([
		"water (1.0)",
		"MG 1 (3.0), water (1.0)",
		"",
	]);
	expect([first[inB], second[inB]]).toEqual(["none", "water (1.0)"]);
	// Water that touches a copy which is hidden has no line to the other one.
	const seen = fileOf(withoutThose(wet, new Set([0, 1])), small, {
		hasChains: true,
		isLessCopies: true,
		isTouched: file.isTouched,
	});
	expect(seen.measuresOf([], undefined, siteOf(seen, "W:1"))).toEqual([]);
	expect(seen.measuresOf([], undefined, siteOf(seen, "W:3"))).toHaveLength(1);
	// And nothing at all where there is only water.
	const only = linkedOf({ A: ["1 G 1"], W: ["1 HOH"] });
	residuesOf(only.model)[1].atoms[0].x = 1;
	expect(fileOf(only, small).hasTouches()).toBe(false);
});

/** Residues of a protein, of some of a file that is made here. */
const asProtein = (linked: Linked, ids: readonly string[]) => {
	for (const { id, residues } of linked.model.chains)
		if (ids.includes(id))
			for (const residue of residues as unknown as {
				kind: Residue["kind"];
			}[]) {
				const { name } = residue as unknown as Residue;
				if (!["HOH", "MG", "ZN"].includes(name)) residue.kind = "amino";
			}
	return linked;
};
/** Each at its place on a line, in the order of the file. */
const placed = (linked: Linked, places: readonly number[]) => {
	for (const [i, residue] of residuesOf(linked.model).entries())
		residue.atoms[0].x = places[i];
	return linked;
};

test("of many bases round a ligand the nearest six have a line", () => {
	const bases = Array.from({ length: 8 }, (_, i) => `${i + 1} G ${i + 1}`);
	const far = [3.9, 3.1, 3.2, 3.8, 3.3, 3.4, 3.5, 3.6];
	const file = fileOf(
		placed(linkedOf({ A: bases, L: ["1 SAM"] }), [...far, 0]),
		{
			...small,
			sequence: "GGGGGGGG",
			elements: elementsOf({ sequence: "GGGGGGGG", pairs: [] }),
		},
	);
	const lines = file.measuresOf([], undefined, siteOf(file, "L:1"));
	expect(lines.map(({ far: away }) => away.toFixed(1))).toEqual([
		"3.1",
		"3.2",
		"3.3",
		"3.4",
		"3.5",
		"3.6",
	]);
	// The others are told all the same.
	expect(
		file.distancesOf([], undefined, siteOf(file, "L:1"))?.split("\n"),
	).toHaveLength(9);
});

test("with a copy hidden nothing is measured in another one in its place, and it is still said which copy is meant", () => {
	const chain = bound.parts.find(({ copy }) => copy === "B");
	const withoutB = fileOf(
		withoutThose(BOUND, new Set(chain?.residues)),
		record,
		{ hasChains: true, isLessCopies: true, isTouched: bound.isTouched },
	);
	const ends: Range[] = [
		[20, 20],
		[45, 45],
	];
	const spots = [
		{ chain: "A", position: 45 },
		{ chain: "B", position: 20 },
	];
	expect(bound.measuresOf(ends, undefined, undefined, spots)).toHaveLength(1);
	expect(bound.whereAre(ends, undefined, spots)).toBe(
		"45 in chain A, 20 in chain B",
	);
	expect(withoutB.measuresOf(ends, undefined, undefined, spots)).toEqual([]);
	expect(withoutB.measureNotes(ends, undefined, undefined, spots)).toEqual([]);
	// So it is with one base, or two of the hidden copy: that of the same number in the other one was not meant.
	const inB = ends.map(([position]) => ({ chain: "B", position }));
	expect(bound.measuresOf(ends, "B", undefined, inB)).toHaveLength(1);
	expect(withoutB.measuresOf(ends, undefined, undefined, inB)).toEqual([]);
	expect(withoutB.whereAre(ends, undefined, inB)).toBe(
		"in chain B (hidden), also in chain A",
	);
	expect(
		withoutB
			.measuresOf([[20, 20]], undefined, siteOf(withoutB, "BNZ"), [inB[0]])
			.map(({ from }) => withoutB.copyOf(from.residue)),
	).toEqual(["A", "A"]);
	expect(
		withoutB.measuresOf([[20, 20]], undefined, siteOf(withoutB, "BNZ")),
	).toHaveLength(3);
	expect(withoutB.whereAre([[20, 20]], undefined, [inB[0]])).toBe(
		"in chain B (hidden), also in chain A",
	);
	expect(
		withoutB.distancesOf(ends, undefined, undefined, spots),
	).toBeUndefined();
	expect(withoutB.whereAre(ends, undefined, spots)).toBe(
		"45 in chain A, 20 in chain B (hidden)",
	);
	expect(withoutB.measureNotes(ends)[0].text).toMatch(
		/^A20 to C45: 62\.1 Å in chain A between /,
	);
	expect(withoutB.whereAre([[20, 20]])).toBe("in chain A");
	const bnz = siteOf(bound, "BNZ");
	expect(withoutB.measureNotes([[24, 24]], undefined, bnz)[0].text).toMatch(
		/^A24 in chain A to BNZ 201: 15\.5 Å /,
	);
	expect(withoutB.siteText(bnz)).toBe(bound.siteText(bnz));

	// And where the copy is hidden that it touches, no base of another one is called the nearest.
	const first = bound.parts.find(({ copy }) => copy === "A");
	const withoutA = fileOf(
		withoutThose(BOUND, new Set(first?.residues)),
		record,
		{ hasChains: true, isLessCopies: true, isTouched: bound.isTouched },
	);
	expect(withoutA.measuresOf([], undefined, bnz)).toEqual([]);
	expect(
		withoutA.placeOf(withoutA.residues.indexOf(bnz.residues[0]), "C1"),
	).toBe("BNZ 201 atom C1 in chain L · not part of RNA-001");
	expect(bound.copiesBeside(bnz)).toEqual(["A"]);
	// The protein has one residue that touches nothing: that is still told of the others.
	expect(bound.isTouched(siteOf(bound, "P:4").residues[0])).toBe(true);
	expect(bound.isTouched(siteOf(bound, "P:1").residues[0])).toBe(false);
});

test("the water and the ions in a protein's chain are none of the protein", () => {
	const file = fileOf(
		placed(
			asProtein(
				linkedOf({
					A: ["1 G 1", "2 G 2", "3 C 3"],
					P: ["1 LYS", "2 GLY", "201 ZN", "301 HOH", "302 HOH"],
				}),
				["P"],
			),
			[0, 20, 40, 3, 60, 62, 1, 21],
		),
		small,
	);
	const protein = siteOf(file, "chain P");
	expect(protein.residues.map(({ name }) => name)).toEqual(["LYS", "GLY"]);
	expect(protein.place).toBe("Chain P");
	expect(file.siteText(protein)).toBe(
		"Chain P · LYS 1 is within 4 Å of G1, the nearest LYS 1 P to G1 P, 3.0 Å",
	);
	expect(file.besideIt(protein).count).toBe(1);
	expect(file.distancesOf([], undefined, protein)).not.toContain("HOH");
	expect(file.others.map(({ what }) => what)).toEqual([
		"Chain P is protein, 2 residues",
	]);
	// By its own number each of them is found.
	expect(siteOf(file, "P:301").residues[0].name).toBe("HOH");
	expect(siteOf(file, "ZN").residues[0].name).toBe("ZN");
});

test("two residues of one name and number are told apart by their chains", () => {
	const file = fileOf(
		placed(
			asProtein(
				linkedOf({
					A: ["1 G 1", "2 G 2", "3 C 3"],
					P: ["1 LYS", "2 GLY"],
					Q: ["1 LYS"],
				}),
				["P", "Q"],
			),
			[0, 20, 40, 23.2, 60, 17],
		),
		small,
	);
	const [p, q] = [siteOf(file, "P:1"), siteOf(file, "Q:1")];
	expect(file.measureNotes([], undefined, file.siteOfAll([p, q]))[0].text).toBe(
		"LYS 1 in chain P to LYS 1 in chain Q: 6.2 Å between the nearest atoms, P and P",
	);
	expect(file.names.textOf(2)).toBe(
		"3.0 Å from LYS 1 in chain Q and 3.2 Å from LYS 1 in chain P",
	);
	expect(p.place).toBe("LYS 1 in chain P");
	expect(file.siteOfAll([p, q]).place).toBe(
		"LYS 1 in chain P and LYS 1 in chain Q",
	);
	// Only where that is needed.
	expect(siteOf(file, "P:2").text).toBe("GLY 2");
	expect(file.siteOfAll([q, siteOf(file, "chain P")]).place).toBe(
		"LYS 1 in chain Q and chain P",
	);
});

test("protein that a file has in the chain of the record touches it like any other", () => {
	// A file without names of chains is one chain. Atoms are 6 Å apart here, or where they are put.
	const linked = placed(
		linkedOf({
			"": ["1 G 1", "2 G 2", "3 C 3", "60 G", "101 LYS", "102 ALA", "1 MG"],
		}),
		[0, 6, 12, 13.6, 3, 40, 90],
	);
	for (const { name, ...residue } of residuesOf(linked.model))
		if (["LYS", "ALA"].includes(name))
			(
				linked.model.chains[0].residues.find(
					(one) => one.number === residue.number,
				) as { kind: string }
			).kind = "amino";
	const [, second] = residuesOf(linked.model);
	const file = fileOf(linked, small);
	expect(file.names.textOf(2)).toBe("3.0 Å from LYS 101");
	expect(file.besideThem([[1, 2]]).map(({ text }) => text)).toEqual([
		"101–102 of the file: 3.0 Å from G1",
	]);
	const protein = file.names.targetOf("protein");
	if (!protein || "why" in protein || !protein.site) throw new Error("none");
	expect(protein.site.residues.map(({ name }) => name)).toEqual(["LYS", "ALA"]);
	expect(file.siteText(protein.site)).toMatch(
		/^101–102 of the file · LYS 101 is within 4 Å of G/,
	);
	// The next one of the strand is bound to its last base; where another one comes near, it touches that.
	expect(file.names.textOf(3)).toBe("");
	expect(file.siteText(siteOf(file, "G 60"))).toBe(
		"G 60 · not matched to small",
	);
	expect(file.measuresOf([], undefined, siteOf(file, "G 60"))).toEqual([]);
	(second.atoms[0] as { x: number }).x = 16.9;
	const folded = fileOf(linked, small);
	expect(folded.names.textOf(2)).toBe("3.3 Å from G 60");
	expect(folded.names.textOf(3)).toBe("");
	expect(folded.siteText(siteOf(folded, "G 60"))).toBe(
		"G 60 · not matched to small · G2 3.3 Å, its P to G P",
	);
	expect(
		folded.distancesOf([], undefined, siteOf(folded, "G 60"))?.split("\n"),
	).toHaveLength(2);
	(residuesOf(linked.model)[3].atoms[0] as { x: number }).x = 20.2;
	expect(fileOf(linked, small).names.textOf(2)).toBe("3.3 Å from G 60");
});

/** Protein where a file has it: a residue whose name is that of an amino acid. */
const withProtein = (linked: Linked) => {
	for (const residue of residuesOf(linked.model))
		if (["LYS", "ALA"].includes(residue.name))
			(residue as { kind: string }).kind = "amino";
	return linked;
};

test("protein in several pieces of one chain is asked for as it is called, and told of", () => {
	const linked = withProtein(
		placed(
			linkedOf({
				"": ["1 LYS", "2 ALA", "3 G 1", "4 G 2", "5 C 3", "21 LYS", "22 ALA"],
			}),
			[0, 6, 40, 46, 52, 90, 96],
		),
	);
	const file = fileOf(linked, small);
	expect(file.names.targetOf("protein")).toEqual({
		why: "Which one? 1–2 of the file or 21–22 of the file",
	});
	for (const text of [
		"21–22 of the file",
		"21-22 of the file",
		"21 to 22 of the file",
	])
		expect(siteOf(file, text).residues.map(({ number }) => number)).toEqual([
			"21",
			"22",
		]);
	expect(file.names.targetOf("21-29 of the file")).toBeUndefined();
	expect(file.contents()).toContain("Also in the file: protein (4 residues)");
	// What is proposed to be typed has no sign that is on no key.
	expect(file.writtenAs(siteOf(file, "21-22 of the file"))).toEqual([
		"21-22 of the file",
	]);
	expect(bound.writtenAs(siteOf(bound, "3–7 of chain P"))).toEqual([
		"P:3-7",
		"3-7 of chain P",
	]);
	for (const text of bound.writtenAs(siteOf(bound, "P:3-7")))
		expect(siteOf(bound, text).place).toBe("3–7 of chain P");
	const named = fileOf(
		withProtein(
			placed(
				linkedOf({ A: ["1 G 1", "2 G 2", "3 C 3", "21 LYS"], M: ["1 MG"] }),
				[0, 6, 12, 60, 90],
			),
		),
		small,
	);
	expect(named.contents()).toContain(
		"Also in the file: protein (1 residue) in chain A and MG",
	);
	expect(bound.contents()).not.toContain("protein (");
});

test("a base that is another one in the file is called what it is there", () => {
	const file = fileOf(
		linkedOf({ A: ["1 G 1", "102 A 2", "3 PSU 3", "4 A 4"] }),
		small,
	);
	expect(file.names.textOf(2)).toBe("base A, not G (102) in the file");
	expect(file.placeOf(1)).toBe("base A, not G (102) in the file");
	expect(file.insteadOf(0)).toBeUndefined();
	// What is modified is told as that.
	expect(file.insteadOf(2)).toBeUndefined();
	const [head, , second] = tableOf(
		{
			...small,
			elements: elementsOf({ ...small, pairs: [] }),
			file: file.names,
		},
		[[1, 2]],
		[],
	).split("\n");
	const at = head.split("\t").indexOf("Residue in the model");
	expect(second.split("\t")[at]).toBe("A");
	const labels = labelsOf(file, small.sequence, [], true);
	expect(labels.map(({ text }) => text)).toEqual(
		expect.arrayContaining(["G2 is A", "C3 is Ψ"]),
	);
	// Thymine is what the bases of DNA have for uracil, and of what is unknown nobody can tell.
	const same = fileOf(linkedOf({ A: ["5 T 5", "6 N 6"] }), small);
	expect(same.insteadOf(0)).toBeUndefined();
	expect(same.insteadOf(1)).toBeUndefined();
	const other = fileOf(linkedOf({ A: ["2 G 2", "3 T 4"] }), small);
	expect(other.names.textOf(4)).toBe("base T, not A (3) in the file");
	const [heads, last] = tableOf(
		{
			...small,
			elements: elementsOf({ ...small, pairs: [] }),
			file: other.names,
		},
		[[4, 4]],
		[],
	).split("\n");
	expect(
		last.split("\t")[heads.split("\t").indexOf("Residue in the model")],
	).toBe("T");
	// The atoms are those of the base that is there.
	expect(
		other.distancesOf([
			[2, 2],
			[4, 4],
		]),
	).toContain("\tG2\tA\t2\tP\tA4 (T)\tA\t3\tP\t6.00\t");
});

test("a number that several chains have is said to be in each of them", () => {
	const chains = (ids: string) =>
		fileOf(
			linkedOf(
				Object.fromEntries([...ids].map((id) => [id, ["101 G 1", "102 G 2"]])),
			),
			small,
		);
	expect(chains("AB").names.hintFor("102")).toBe(
		"Residue 102 of the file is A:102 and B:102",
	);
	expect(chains("AB").names.hintFor("B102")).toBe(
		"Residue 102 of the file is B:102",
	);
	expect(chains("ABCD").names.hintFor("102")).toBe(
		"Residue 102 is in 4 chains of the file: it takes the chain too, as in A:102",
	);
});

test("what the file has and nobody could link is not said to be missing", () => {
	// Of chain A 103 and 104 fit in more than one way, and 105 is not there; chain B lacks all that.
	const linked = placed(
		linkedOf({
			// An ion has the number that 5 would have.
			A: [
				"101 G 1",
				"102 G 2",
				"103 C",
				"104 A",
				"106 C 6",
				"107 C 7",
				"105 MG",
			],
			B: ["1 G 1", "2 G 2", "3 C 3", "6 C 6", "7 C 7"],
		}),
		[0, 6, 12, 18, 24, 30, 90, 200, 206, 212, 218, 224],
	);
	const file = fileOf(linked, small);
	expect(notesOf(file, [[1, 7]])).toEqual([
		"Not in the model: 5",
		"Not in chain B: 4",
		"Not matched in chain A: 3–4 (103–104 in the file)",
	]);
	// Of some of them only their own numbers are told.
	expect(notesOf(file, [[1, 3]])).toEqual([
		"Not matched in chain A: 3 (103 in the file)",
	]);
	const [chain] = labelsOf(file, small.sequence, [], true).filter(({ text }) =>
		text.startsWith("Chain A"),
	);
	expect(chain.tells).toBe("Chain A · 4 of 7 nt of small matched");
	expect(file.names.textOf(3)).toBe("in chain B · not matched in chain A");
	expect(file.names.textOf(4)).toBe("not in chain B · not matched in chain A");
	expect(file.names.textOf(5)).toBe("not in the model");
	// Behind the files' own button it is one of the things to check.
	expect(file.contents()).not.toContain("Not matched");
	expect(
		file.rows
			.filter(({ chain, residue }) => chain === "A" && !residue)
			.map(({ number }) => number),
	).toEqual([105]);
	const [head, ...lines] = tableOf(
		{
			...small,
			elements: elementsOf({ ...small, pairs: [] }),
			file: file.names,
		},
		[[2, 5]],
		[],
	).split("\n");
	const at = head.split("\t").indexOf("Number in chain A");
	expect(lines.map((line) => line.split("\t")[at])).toEqual([
		"102",
		"not matched",
		"not matched",
		"missing",
	]);
	// The strand goes on there.
	expect(file.gaps.map(({ from, to, text }) => [from, to, text])).toEqual([
		[3, 4, "Not in chain A: 5 (would be 105)"],
		[9, 10, "Not in chain B: 4–5"],
	]);
	const whole = linkedOf({
		A: ["101 G 1", "102 G 2", "103 C", "104 A", "105 U 5"],
	});
	expect(fileOf(whole, small).gaps).toEqual([]);
});

test("a base that nobody could link is not said to be no part of the record", () => {
	const { model, positions } = linkedOf({
		A: [
			"101 G 1",
			"102 G 2",
			"103 C",
			"104 A",
			"105 U",
			"106 C 6",
			"107 C 7",
			"109 A",
			"9 MG",
		],
	});
	const file = fileOf({ model, positions }, small);
	// The numbers tell where 103 to 105 would be, and that 109 is after the end.
	expect([2, 3, 7, 8].map((at) => file.placeOf(at))).toEqual([
		"C 103 · not matched to small",
		"A 104 · not matched to small · 12.0 Å from G2",
		"A 109 · not part of small · 6.0 Å from C7",
		"MG 9 · not part of small · 12.0 Å from C7",
	]);
	expect(file.why(2)).toBe(
		"C 103 is not matched to small: it has no partner, stem or loop there",
	);
	expect(file.why(7)).toContain("A 109 is not part of small: ");
	expect([2, 7].map((at) => file.isOpen(at))).toEqual([true, false]);
	// What it touches is told as of anything else, and that alone would be too little.
	const at = (far: number) =>
		fileOf(
			placed({ model, positions }, [0, 20, 40, far, 90, 120, 150, 180, 210]),
			small,
		);
	const isLinked = "A 104 · not matched to small · G1 (101) 3.0 Å";
	expect(at(3).placeOf(3)).toContain(isLinked);
	expect(at(3).siteText(at(3).siteOf(3))).toContain(isLinked);
	expect(at(60).siteText(at(60).siteOf(3))).toContain(
		"A 104 · not matched to small · nothing of small within 4 Å",
	);
	expect(at(60).siteText(at(60).siteOf(8))).toMatch(/^MG 9 · nothing of small/);
});

test("what is not matched is never said to be missing, whatever the numbers say", () => {
	// The record has six A in a row, the file four of them, and its numbers go on: nobody knows which.
	const record = { name: "R", sequence: "GCAUAAAAAACGUC" };
	const strand = (linked: (at: number) => number | undefined, count: number) =>
		Array.from({ length: count }, (_, i) => {
			const position = linked(i + 1);
			return `${i + 1} A${position ? ` ${position}` : ""}`;
		});
	const shorter = strand(
		(at) => (at < 5 ? at : at > 8 ? at + 2 : undefined),
		12,
	);
	const of = (all: string[], places?: number[]) => {
		const linked = linkedOf({ A: all });
		return fileOf(places ? placed(linked, places) : linked, record);
	};
	const file = of(shorter);
	const only =
		"Not matched in the model: 5–10, with 4 nt in their place (5–8 in the file)";
	expect(notesOf(file, [[1, 14]])).toEqual([only]);
	expect(textsIn(file.unlinkedNotes())).toEqual([only]);
	expect(notesOf(file, [[6, 7]])).toEqual([
		"Not matched or missing in the model: 6–7",
	]);
	expect(file.names.textOf(5)).toBe("not matched or missing in the model");
	expect(file.noneText(5)).toBe("A5 is not matched or missing in the model");
	expect(file.nothingText([[5, 6]])).toBe(
		"Nothing of the selection is matched in the model",
	);
	expect(file.contents()).not.toMatch(/Not in|missing|not part/);
	expect(file.placeOf(4)).toContain("A 5 · not matched to R");
	expect(file.rows.filter(({ residue }) => !residue)).toEqual([]);
	const cells = tableOf(
		{
			...record,
			elements: elementsOf({ ...record, pairs: [] }),
			file: file.names,
		},
		[[4, 5]],
		[],
	).split("\n");
	const column = cells[0].split("\t").indexOf("Number in the model");
	expect(cells.slice(1).map((line) => line.split("\t")[column])).toEqual([
		"4",
		"not matched or missing",
	]);
	// The strand goes on, so there is no gap to be shown; where it is broken is seen in the file.
	expect(file.gaps).toEqual([]);
	const isBroken = [1, 2, 3, 4, 5, 6, 27, 28, 29, 30, 31, 32].map((x) => x * 3);
	const broken = strand(
		(at) => (at < 5 ? at : at > 8 ? at + 2 : undefined),
		12,
	).map((one, i) => (i < 6 ? one : one.replace(/^\d+/, `${i + 21}`)));
	expect(of(broken, isBroken).gaps).toEqual([
		{
			from: 5,
			to: 6,
			range: [5, 10],
			called: "5–10 not matched",
			text: "Not matched in the model: 5–10, with 4 nt in their place (5–6 and 27–28 in the file)",
		},
	]);
	// Whoever is led there sees these four.
	const [{ those }] = of(broken, isBroken).unlinkedNotes();
	expect(those?.ranges).toEqual([[5, 10]]);
	expect(those?.site?.text).toBe("5–6 and 27–28 of the file");
	// As many as there are positions, or more: none of them is missing, as far as anybody knows.
	const other = strand(
		(at) => (at < 5 ? at : at > 10 ? at : undefined),
		14,
	).map((one, i) => (i > 3 && i < 10 ? one.replace(/^\d+/, `${i + 50}`) : one));
	expect(notesOf(of(other), [[1, 14]])).toEqual([
		"Not matched in the model: 5–10 (54–59 in the file)",
	]);
	expect(of(other).names.textOf(6)).toBe("not matched in the model");
	expect(of(other).gaps).toEqual([]);
	const longer = strand(
		(at) => (at < 5 ? at : at > 11 ? at - 1 : undefined),
		15,
	);
	expect(notesOf(of(longer), [[1, 14]])).toEqual([
		"Not matched in the model: 5–10, with 7 nt in their place (5–11 in the file)",
	]);
	expect(notesOf(of(longer), [[5, 6]])).toEqual([
		"Not matched in the model: 5–6",
	]);
	// Where the strand is broken at two places it is the wider one, and none where nothing can be missing.
	const twice = strand(
		(at) => (at < 5 ? at : at > 8 ? at + 2 : undefined),
		12,
	).map((one, i) =>
		one.replace(/^\d+/, `${i < 6 ? i + 1 : i < 8 ? i + 21 : i + 31}`),
	);
	const places = [3, 6, 9, 12, 15, 18, 24, 27, 60, 63, 66, 69];
	expect(of(twice, places).gaps).toMatchObject([{ from: 7, to: 8 }]);
	expect(
		of(longer.map((one, i) => (i < 7 ? one : one.replace(/^\d+/, `${i + 41}`))))
			.gaps,
	).toEqual([]);
	// Some of their numbers tell a place and some do not: then none does.
	const inserted = of([
		...shorter.slice(0, 4),
		...["5 A", "5A A", "6 A", "7 A", "8 A", "9 A"],
		...Array.from({ length: 4 }, (_, i) => `${i + 11} A ${i + 11}`),
	]);
	expect(notesOf(inserted, [[1, 14]])).toEqual([
		"Not matched in the model: 5–10 (5, 5A and 6–9 in the file)",
	]);
	// One alone.
	const one = strand((at) => (at < 5 ? at : at > 5 ? at + 5 : undefined), 9);
	expect(notesOf(of(one), [[1, 14]])).toEqual([
		"Not matched in the model: 5–10, with 1 nt in their place (5 in the file)",
	]);
	// At the ends as well, where the first bases are other ones than those of the record.
	const from3 = strand((at) => (at > 2 ? at : undefined), 14);
	expect(notesOf(of(from3), [[1, 14]])).toEqual([
		"Not matched in the model: 1–2",
	]);
	// "4 linked" of these six, and not that the others are not there.
	const both = fileOf(
		linkedOf({ A: shorter, B: strand((at) => at, 14) }),
		record,
	);
	expect(both.whereAre([[3, 8]])).toBe(
		"2 of 6 matched in chain A, all in chain B",
	);
	expect(both.placeIn("A", [6, 7])).toBe("not matched or missing in chain A");
	expect(both.names.targetOf("A:20")).toEqual({
		why: expect.not.stringContaining("missing"),
	});
});

test("what is hidden and could not be matched is not missing", () => {
	const linked = {
		...linkedOf({
			A: ["1 G 1", "2 G 2", "3 XYZ", "4 A 4", "5 U 5", "6 C 6", "7 C 7"],
			L: ["1 SAM"],
		}),
		unlinked: new Set([2]),
	};
	const file = fileOf(linked, small);
	const told = ["Not matched in chain A: 3"];
	expect(notesOf(file, [[1, 7]])).toEqual(told);
	const left = fileOf(withoutThose(linked, new Set([2])), small, {
		hasChains: true,
		isLessCopies: false,
		opensOf: file.opensOf,
	});
	expect(left.residues).toHaveLength(7);
	expect(notesOf(left, [[1, 7]])).toEqual(told);
	expect(left.names.textOf(3)).toBe("not matched in chain A");
	expect(left.gaps).toEqual([]);
	expect(left.isOpen(2)).toBe(false);
});

test("an ion, a ligand or a tag in the strand's chain is no base that the record lacks", () => {
	const strand = ["1 G 1", "2 G 2", "3 C 3", "4 A 4", "5 U 5"];
	const of = (
		all: readonly string[],
		unlinked: readonly number[],
		change?: (all: readonly Residue[]) => void,
	) => {
		const linked = linkedOf({ A: all });
		change?.(residuesOf(linked.model));
		return fileOf({ ...linked, unlinked: new Set(unlinked) }, small);
	};
	// As a file has them that does not say where its strand ends.
	const ions = of([...strand, "101 MG", "102 MG"], [5, 6]);
	expect(notesOf(ions, [[1, 7]])).toEqual(["Not in the model: 6–7"]);
	expect(ions.isOpen(5)).toBe(false);
	expect(ions.placeOf(5)).toContain("MG 101 · not part of small");
	// Also with the number that the next base would have, and where it holds the last one.
	const near = of([...strand, "6 MG"], [5], (all) => {
		(all[5].atoms[0] as { x: number }).x = 4 * 6 + 2;
	});
	expect(notesOf(near, [[1, 7]])).toEqual(["Not in the model: 6–7"]);
	const ligand = of([...strand, "101 G"], [5]);
	expect(notesOf(ligand, [[1, 7]])).toEqual(["Not in the model: 6–7"]);
	expect(ligand.contents()).toContain(
		"1 nt of the model is not part of small (101)",
	);
	// Nor a nucleotide whose base nobody knows, where nothing joins it, though its number would fit.
	const gtp = of([...strand, "7 GTP"], [5], (all) => {
		Object.assign(all[5], { kind: "nucleotide" });
	});
	expect(notesOf(gtp, [[1, 7]])).toEqual(["Not in the model: 6–7"]);
	// The next one of the strand, and one that is where its number says.
	expect(notesOf(of([...strand, "6 G"], [5]), [[1, 7]])).toEqual([
		"Not in the model: 7",
		"Not matched in the model: 6",
	]);
	expect(notesOf(of([...strand, "7 G"], [5]), [[1, 7]])).toEqual([
		"Not in the model: 6",
		"Not matched in the model: 7",
	]);
	// What the backbone joins is of the strand, whatever it is.
	const bound = of([...strand, "101 XYZ"], [5], (all) => {
		const at = all[4].atoms[0].x;
		(all[4] as { atoms: Residue["atoms"] }).atoms = [
			...all[4].atoms,
			{ name: "O3'", element: "O", x: at + 4.4, y: 0, z: 0 },
		];
	});
	expect(notesOf(bound, [[1, 7]])).toEqual([
		"Not matched in the model: 6–7, with 1 nt in their place (101 in the file)",
	]);
	// A ligand that lies against the last base is not joined to it.
	const against = of([...strand, "101 G"], [5], (all) => {
		const at = all[4].atoms[0].x;
		(all[4] as { atoms: Residue["atoms"] }).atoms = [
			...all[4].atoms,
			{ name: "O3'", element: "O", x: at, y: 3, z: 0 },
		];
		(all[5].atoms[0] as { x: number }).x = at + 1.7;
	});
	expect(notesOf(against, [[1, 7]])).toEqual(["Not in the model: 6–7"]);
	// A tag before the first base, and the rest of a longer chain: as many as there are bases, next to the ones that are matched.
	const tag = of(
		["-2 G", "-1 G", "0 A", "1 C", "2 U", "3 C 3", "4 A 4", "5 U 5"],
		[0, 1, 2, 3, 4],
	);
	expect(notesOf(tag, [[1, 5]])).toEqual(["Not matched in the model: 1–2"]);
	expect(tag.contents()).toContain(
		"3 nt of the model are not part of small (-2–0)",
	);
	const domain = of(
		[
			...Array.from({ length: 8 }, (_, i) => `${i + 41} A`),
			...["49 C 3", "50 A 4", "51 U 5", "52 C 6", "53 C 7", "54 A", "55 A"],
		],
		[0, 1, 2, 3, 4, 5, 6, 7, 13, 14],
	);
	expect(notesOf(domain, [[1, 7]])).toEqual([
		"Not matched in the model: 1–2 (47–48 in the file)",
	]);
	expect(domain.contents()).toContain(
		"8 nt of the model are not part of small (41–46 and 54–55)",
	);
	// After a break one more with the number of the last is not the next of them.
	const twice = of(
		["1 G 1", "2 G 2", "3 C 3", "4A A", "4B A", "4 A", "5 A", "7 A"],
		[3, 4, 5, 6, 7],
	);
	expect(notesOf(twice, [[1, 7]])).toEqual([
		"Not matched in the model: 4–7, with 3 nt in their place (4A, 4B and 7 in the file)",
	]);
	// Where the numbers tell nothing after a break, nobody knows it.
	const lettered = of(
		[...strand.slice(0, 4), "5A U 5", "9B A", "9C A", "9D A"],
		[5, 6, 7],
	);
	expect(notesOf(lettered, [[1, 7]])).toEqual([
		"Not matched in the model: 6–7 (9B and 9C in the file)",
	]);
});

test("many other chains are counted", () => {
	const file = fileOf(
		linkedOf({
			A: ["1 G 1", "2 G 2"],
			...Object.fromEntries([..."BCDEFG"].map((id) => [id, ["1 G", "2 C"]])),
		}),
		small,
	);
	const other = (id: string) => `Chain ${id}: nucleic acid, 2 residues`;
	expect(file.summary()).toBe(
		`Chain A is small. ${["B", "C", "D"].map(other).join(". ")}. 3 more chains`,
	);
});

test("a note on the file knows the bases that it tells of", () => {
	const linked = placed(
		linkedOf({
			A: ["101 G 1", "102 G 2", "103 C", "104 A", "106 C 6", "107 C 7"],
			B: ["1 G 1", "2 G 2", "3 C 3", "4 A 4", "6 C 6", "20 G"],
		}),
		[0, 6, 12, 18, 24, 30, 200, 206, 212, 218, 224, 260],
	);
	const file = fileOf({ ...linked, unlinked: new Set([2, 3]) }, small);
	expect(file.summary()).toBe("Chains A and B are small");
	const those = (notes: readonly Note[]) =>
		notes.map(({ text, those }) => [text, those]);
	// With what the file has in their place, which is all that there is to look at in this chain.
	const { site } = file.unlinkedNotes()[0].those ?? {};
	expect(site?.residues.map(({ number }) => number)).toEqual(["103", "104"]);
	expect(site?.text).toBe("103–104 of chain A");
	expect(those(file.unlinkedNotes())).toEqual([
		[
			"Not matched in chain A: 3–4 (103–104 in the file)",
			{ ranges: [[3, 4]], chain: "A", site },
		],
	]);
	expect(those(file.facts())).toEqual([
		["Not in the model: 5", { ranges: [[5, 5]] }],
		["Not in chain B: 7", { ranges: [[7, 7]], chain: "B" }],
		["1 nt of chain B is not part of small (20)", undefined],
	]);
	// All of it in one text, for whoever hears what the view is of.
	expect(file.contents()).toBe(
		"Chains A and B are small. Not in the model: 5. Not in chain B: 7. 1 nt of chain B is not part of small (20)",
	);
	// Whoever is led there looks at that chain, and is not taken to another one that has them.
	expect(file.mainOf([[3, 4]], "A")).toBe("A");
	expect(file.mainOf([[7, 7]], "B")).toBe("B");
	// What stands in their place is what is to be seen of them, also once one of them is taken out; nothing is measured from it to the
	// same bases in another copy, unless that one is asked for.
	if (!site) throw new Error("nothing in their place");
	expect(file.insteadIn([[3, 4]], site)).toBe("A");
	expect(file.insteadIn([[4, 4]], site)).toBe("A");
	expect(file.insteadIn([[2, 4]], site)).toBeUndefined();
	expect(file.insteadIn([[6, 6]], site)).toBeUndefined();
	const inB = (ranges: readonly Range[], main?: string) =>
		file
			.measuresOf(ranges, main, site)
			.filter(({ from }) => file.copyOf(from.residue) === "B").length;
	expect(inB([[3, 4]])).toBe(0);
	expect(inB([[4, 4]])).toBe(0);
	expect(inB([[4, 4]], "B")).toBe(1);
	expect(inB([[4, 5]], "B")).toBe(1);
	// And the words name those that it is the nearest of.
	const told = (ranges: readonly Range[]) =>
		file.measureNotes(ranges, undefined, site).map(({ text }) => text);
	const nearest = / · the nearest of (.*)$/;
	expect(told([[6, 7]])[0]).toMatch(/ · the nearest of the bases that are/);
	expect(told([[4, 7]])[0].match(nearest)?.[1]).toBe("5–7");
	expect(told([[4, 5]]).join()).not.toMatch(nearest);
	// Of one alone that is left there is none that is nearer.
	const [alone6] = told([
		[3, 4],
		[6, 6],
	]);
	expect(alone6).toMatch(/^C6 .* 6\.0 Å/);
	expect(alone6).not.toMatch(nearest);
	// It stands in the place of 4, and in the other copy it is just that one which it touches: then it is one of those too.
	const near = fileOf(
		{
			...placed(
				linkedOf({
					A: ["101 G 1", "102 G 2", "103 C", "104 A", "106 C 6", "107 C 7"],
					B: ["1 G 1", "2 G 2", "3 C 3", "4 A 4", "6 C 6", "20 G"],
				}),
				[0, 6, 12, 18, 24, 30, 200, 206, 212, 21, 224, 260],
			),
			unlinked: new Set([2, 3]),
		},
		small,
	);
	const [touches4] = near
		.measureNotes([[4, 7]], undefined, near.unlinkedNotes()[0].those?.site)
		.map(({ text }) => text);
	expect(touches4).toMatch(/^A4 in chain B .* 3\.0 Å/);
	expect(touches4).toMatch(/ · the nearest of the bases that are/);
	const { measuredCopy } = file;
	expect(measuredCopy([[4, 7]], undefined, site)).toBe("A");
	expect(measuredCopy([[3, 4]], undefined, site)).toBeUndefined();
	const one = fileOf(
		{ ...linkedOf({ "": ["1 G 1", "2 G", "3 C 3"] }), unlinked: new Set([1]) },
		small,
	);
	expect(one.unlinkedNotes()[0].those?.site?.text).toBe("G 2");
	const alone = fileOf(linkedOf({ "": ["1 G", "2 C"] }), small);
	expect(alone.facts()).toEqual([]);
	expect(alone.summary()).toBe(
		"Nothing in the file is small. The chain without a name: nucleic acid, 2 residues",
	);
});

test("a base that is another one in the file is named with what it is there, and with a line too", () => {
	const linked = placed(
		linkedOf({ A: ["101 G 1", "102 A 2", "103 C 3", "1 MG"] }),
		[0, 6, 12, 8.5],
	);
	const file = fileOf(linked, small);
	const mg = siteOf(file, "MG");
	expect(file.siteText(mg)).toContain("G2 (A 102) 2.5 Å");
	expect(file.measuresOf([], undefined, mg).map(file.measureText)).toEqual([
		"G2 (P) 2.5 Å",
		"C3 (P) 3.5 Å",
	]);
	expect(file.measureNotes([[1, 2]])[0].text).toMatch(/^G1 to G2 \(A\): /);
	const lines = file.distancesOf([], undefined, mg)?.split("\n") ?? [];
	expect(lines[1]).toMatch(/^small\tG2 \(A\)\tA\t102\t/);
});

test("that the file lacks atoms is said with a distance to them", () => {
	const linked = {
		...placed(
			linkedOf({ A: ["1 G 1", "2 G 2", "3 C 3", "4 A 4"], M: ["1 MG"] }),
			[0, 6, 12, 18, 9.5],
		),
		lacking: new Set([1, 2]),
	};
	const file = fileOf(linked, small);
	const text = (ranges: Range[], site?: Site) =>
		file.measureNotes(ranges, undefined, site)[0].text;
	expect(
		text([
			[1, 1],
			[4, 4],
		]),
	).not.toContain("lacks");
	expect(
		text([
			[1, 1],
			[3, 3],
		]),
	).toMatch(/ · the file lacks atoms of C3$/);
	expect(text([[2, 3]])).toMatch(/ · the file lacks atoms of G2 and C3$/);
	expect(text([[2, 2]], siteOf(file, "MG"))).toMatch(
		/ · the file lacks atoms of G2$/,
	);
	// Where something is hidden the residues are counted otherwise.
	expect([...(withoutThose(linked, new Set([0])).lacking ?? [])]).toEqual([
		0, 1,
	]);
});

test("of many parts that are only partly linked three are named", () => {
	const record = { name: "R", sequence: "GAA".repeat(8) };
	// Of each two A one, but for the parts that are asked for.
	const file = (count: number) =>
		fileOf(
			linkedOf({
				A: Array.from({ length: 8 }, (_, i) =>
					i < count
						? [`${i * 20 + 1} G ${i * 3 + 1}`, `${i * 20 + 9} A`]
						: [1, 2, 3].map((one) => `${i * 20 + one} A ${i * 3 + one}`),
				).flat(),
			}),
			record,
		);
	const only = (from: number, at: number) =>
		`Not matched in the model: ${from}–${from + 1}, with 1 nt in their place (${at} in the file)`;
	const first = [only(2, 9), only(5, 29), only(8, 49)];
	expect(textsIn(file(4).unlinkedNotes())).toEqual([...first, only(11, 69)]);
	expect(textsIn(file(5).unlinkedNotes())).toEqual([
		...first,
		"2 more parts of R are not matched in the model, and have fewer or more nt in their place",
	]);
});

test("of more runs than three the residues are counted that are not named", () => {
	const record = { name: "R", sequence: "A".repeat(21) };
	const file = fileOf(
		linkedOf({
			A: Array.from({ length: 21 }, (_, i) =>
				// 2 and 3, 5 and 6, and so on fit in more than one way.
				i % 3 === 0 ? `${i + 101} A ${i + 1}` : `${i + 101} A`,
			),
		}),
		record,
	);
	expect(textsIn(file.unlinkedNotes())[0]).toContain(
		"(102–103, 105–106, 108–109 and 8 more in the file)",
	);
});

test("a chain that is longer than the record, and one that nobody has compared, are told as such", () => {
	const longer = fileOf(
		linkedOf({
			A: [
				"5 G",
				"6 G",
				...[1, 2, 3, 4, 5, 6, 7].map((at) => `${at + 10} G ${at}`),
				"20 C",
			],
		}),
		small,
	);
	expect(longer.contents()).toContain(
		"3 nt of the model are not part of small (5–6 and 20)",
	);
	expect(longer.placeOf(0)).toContain("G 5 · not part of small");
	const linked = {
		...linkedOf({ A: ["1 G", "2 G"], B: ["1 G", "2 C"] }),
		uncompared: ["A"],
	};
	const none = fileOf(linked, small);
	expect(none.notesOnAll()).toEqual([
		{
			text: "Chain A was not compared with small, so nothing here is matched to its sequence",
			isDoubt: true,
		},
	]);
	expect(none.contents()).toBe(
		"Chain A: nucleic acid, 2 residues, not compared with small. Chain B: nucleic acid, 2 residues",
	);
	expect(none.placeOf(0)).toContain("not compared with small");
	expect(none.placeOf(2)).toContain("not part of small");
	expect(none.others.map(({ what }) => what)).toEqual([
		"Chain A is not compared with small, 2 residues",
		"Chain B is not small, 2 residues",
	]);
	// Nobody knows then what is missing, also where another chain is the record.
	expect(notesOf(none, [[1, 7]])).toEqual([]);
	expect(none.names.textOf(3)).toBe("");
	expect(none.noneText(3)).toBe("C3 is not matched in the model");
	const some = fileOf(
		{
			...linkedOf({ A: ["1 G 1", "2 G 2", "3 C 3"], B: ["1 G", "2 C"] }),
			uncompared: ["B"],
		},
		small,
	);
	expect(notesOf(some, [[1, 7]])).toEqual(["Not in chain A: 4–7"]);
	expect(some.names.textOf(5)).toBe("not in chain A");
	// It is so too while something of the file is hidden.
	expect(
		fileOf(withoutThose(linked, new Set([3])), small).notesOnAll()[0].text,
	).toMatch(/^Chain A was not compared/);
});

test("what the service could not link counts, and not what it says nothing of", () => {
	const linked = {
		...linkedOf({ A: ["1 G 1", "2 G 2", "3 XYZ", "4 A 4", "5 U 5", "9 GTP"] }),
		unlinked: new Set([2]),
	};
	const file = fileOf(linked, small);
	// A residue of the strand whose chemistry nobody knows stands where the base would be.
	expect(notesOf(file, [[1, 5]])).toEqual(["Not matched in the model: 3"]);
	expect(file.placeOf(2)).toContain("XYZ 3 · not matched to small");
	expect(file.gaps).toEqual([]);
	expect(notesOf(file, [[6, 7]])).toEqual(["Not in the model: 6–7"]);
	expect(file.noneText(6)).toBe("C6 is not in the model");
	expect(file.nothingText([[6, 7]])).toBe(
		"Nothing of the selection is in the model",
	);
	// The same where something of the file is hidden, and the residues are counted otherwise.
	const left = withoutThose(linked, new Set([0]));
	expect([...(left.unlinked ?? [])]).toEqual([1]);
});

test("what nobody could link ends no strand", () => {
	const wordsOf = (
		chains: { [id: string]: string[] },
		ranges: readonly Range[] = [],
	) =>
		labelsOf(fileOf(linkedOf(chains), small), small.sequence, ranges, true)
			.filter(({ unless }) => !unless)
			.map(({ text }) => text);
	const all = ["101 G 1", "102 G 2", "103 C 3", "104 A 4"];
	// What the file lacks beyond an end is told there: the strand of the record goes on.
	expect(wordsOf({ A: all })).toEqual(["5′", "3′ (5–7 missing)"]);
	expect(wordsOf({ A: all.slice(1) })).toEqual([
		"5′ (1 missing)",
		"3′ (5–7 missing)",
	]);
	expect(wordsOf({ A: [...all, "105 U"] })).toEqual(["5′"]);
	// The last base that is linked has its name where it is selected.
	expect(wordsOf({ A: [...all, "105 U"] }, [[4, 4]])).toEqual(["5′", "A4"]);
	const from2 = ["101 G", ...all.slice(1)];
	expect(wordsOf({ A: from2 })).toEqual(["3′ (5–7 missing)"]);
	expect(wordsOf({ A: from2, B: all })).toEqual([
		"Chain A",
		"3′ (5–7 missing)",
		"Chain B 5′",
		"3′ (5–7 missing)",
	]);
	// What is before the record and what follows it is none of it: that ends where it ends.
	const end = ["105 U 5", "106 C 6", "107 C 7"];
	expect(wordsOf({ A: ["100 A", ...all, ...end, "108 A"] })).toEqual([
		"5′",
		"3′",
	]);
});

test("where a file lacks the atoms that join a strand, the next residue of it is none that touches it", () => {
	const strand = (...numbers: string[]) =>
		placed(
			linkedOf({ A: [`${numbers[0]} A`, `${numbers[1]} G 1`, "20 G 2"] }),
			[0, 3.2, 12],
		);
	expect(fileOf(strand("7", "8"), small).names.textOf(1)).toBe("8 in the file");
	// Something is missing between the two: then it is one that has come near.
	expect(fileOf(strand("4", "8"), small).names.textOf(1)).toBe(
		"8 in the file · 3.2 Å from A 4",
	);
	// Where the file has both atoms they tell it, and not the numbers.
	const apart = strand("7", "8");
	const [first] = residuesOf(apart.model);
	(first.atoms as unknown[]).push({
		name: "O3'",
		element: "O",
		x: -2,
		y: 0,
		z: 0,
	});
	expect(fileOf(apart, small).names.textOf(1)).toBe(
		"8 in the file · 3.2 Å from A 7",
	);
});

test("a protein that lies in the record is said to be too near", () => {
	const file = fileOf(
		withProtein(
			placed(
				linkedOf({ A: ["1 G 1", "2 G 2"], P: ["1 LYS", "2 ALA"] }),
				[0, 9, 1.5, 40],
			),
		),
		small,
	);
	expect(file.siteText(siteOf(file, "chain P"))).toBe(
		"Chain P · LYS 1 is within 4 Å of G1, the nearest LYS 1 P to G1 P, 1.5 Å (a bond or a clash)",
	);
});

test("the base that the file has before the record is bound to it, and does not touch it", () => {
	const file = fileOf(
		placed(
			linkedOf({ A: ["0 G", "1 G 1", "2 G 2"], M: ["1 MG"] }),
			[0, 1.6, 7, 10],
		),
		small,
	);
	expect(file.names.textOf(1)).toBe("");
	expect(file.besideThem([[1, 1]])).toEqual([]);
	expect(file.besideThem([[1, 2]]).map(({ text }) => text)).toEqual([
		"MG 1: 3.0 Å from G2",
	]);
	expect(file.placeOf(0)).toBe("G 0 in chain A · not part of small");
});

test("between neighbours what hangs on the sugar or the phosphate is not of the base", () => {
	const linked = linkedOf({ A: ["1 G 1", "2 G 2", "3 C 3"] });
	const ring = ["N1", "C2", "N3", "C4", "C5", "C6"];
	for (const [i, residue] of residuesOf(linked.model).entries())
		(residue as { atoms: Residue["atoms"] }).atoms = [
			// The ring of each is 10 Å from the next one's; the methyl on the sugar, and a phosphate, are between them.
			...ring.map((name, k) => ({ name, x: i * 10, y: k / 2 })),
			{ name: "CM2", x: i * 10 + 5, y: 0 },
			{ name: "O1A", x: i * 10 + 6, y: 0 },
			{ name: "C1'", x: i * 10 + 1.4, y: 0 },
		].map((atom) => ({ ...atom, element: atom.name[0], z: 0 }));
	const next: Range[] = [[1, 2]];
	const file = fileOf(linked, small);
	expect(file.measureNotes(next)[0].text).toMatch(
		/^G1 to G2: 10\.0 Å between the nearest atoms of the bases, [NC]\d and [NC]\d \(the backbone joins them\)$/,
	);
	// Bases that lie in each other clash, also of neighbours: that is not what the backbone does.
	const flat = linkedOf({ A: ["1 G 1", "2 G 2", "3 C 3"] });
	for (const [i, residue] of residuesOf(flat.model).entries())
		(residue as { atoms: Residue["atoms"] }).atoms = ring.map((name, k) => ({
			name,
			element: name[0],
			x: i,
			y: k * 2,
			z: 0,
		}));
	expect(fileOf(flat, small).measureNotes(next)[0].text).toMatch(
		/^G1 to G2: 1\.0 Å between the nearest atoms of the bases, .* \(a bond or a clash\)$/,
	);
	// Where the file has only one of the two bases it is measured between all atoms of both, as in a loop that is not ordered.
	const [first, second] = residuesOf(linked.model);
	const cut = {
		...linked,
		model: {
			...linked.model,
			chains: [
				{
					...linked.model.chains[0],
					residues: [
						{
							...first,
							atoms: [
								...first.atoms,
								{ name: "O3'", element: "O", x: 8.4, y: 0, z: 0 },
							],
						},
						{
							...second,
							atoms: [{ name: "P", element: "P", x: 10, y: 0, z: 0 }],
						},
					],
				},
			],
		},
		positions: [1, 2],
	};
	const ordered = fileOf(cut, small);
	expect(ordered.measureNotes(next)[0].text).toBe(
		"G1 to G2: 1.6 Å between the nearest atoms, O3′ and P (the backbone joins them)",
	);
	expect(ordered.distancesOf(next)?.split("\n")[1]).toMatch(
		/\tO3'\t.*\tP\t1\.60\tnearest atoms$/,
	);
	// The next base of another chain is no neighbour: all of it is measured.
	const { model, positions } = linkedOf({
		A: ["1 G 1"],
		B: ["2 G 2"],
	});
	const apart = fileOf({ model, positions }, small);
	expect(apart.measuresOf(next)).toEqual([]);
	// A model of phosphorus alone has no bases, and is not said to.
	const trace = fileOf(linkedOf({ A: ["1 G 1", "2 G 2"] }), small);
	expect(trace.measureNotes(next)[0].text).toBe(
		"G1 to G2: 6.0 Å between the nearest atoms, P and P",
	);
});

test("what is nearer than two atoms can be without a bond is said to be so", () => {
	const at = (far: number, name = "SAM") =>
		fileOf(
			placed(linkedOf({ A: ["1 G 1", "2 G 2"], L: [`1 ${name}`] }), [
				0,
				50,
				far,
			]),
			small,
		);
	const noteOf = (file: ModelFile) =>
		file.measureNotes([[1, 1]], undefined, siteOf(file, "L:1"))[0].text;
	expect(noteOf(at(2.1))).toBe(
		"G1 to SAM 1: 2.1 Å between the nearest atoms, P and P (a bond or a clash)",
	);
	expect(noteOf(at(2.3))).toBe(
		"G1 to SAM 1: 2.3 Å between the nearest atoms, P and P",
	);
	// An ion is held so near.
	const ion = at(2.1, "MG");
	const [, , mg] = residuesOf(
		linkedOf({ A: ["1 G 1", "2 G 2"], L: ["1 MG"] }).model,
	);
	expect(mg.name).toBe("MG");
	for (const residue of ion.residues)
		if (residue.name === "MG") residue.atoms[0].element = "MG";
	expect(noteOf(ion)).toBe(
		"G1 to MG 1: 2.1 Å between the nearest atoms, P and P",
	);
	// Just beyond the limit it is not written as if it were within it.
	const beyond = at(4.03);
	expect(beyond.siteText(siteOf(beyond, "L:1"))).toBe(
		"SAM 1 in chain L · nothing of small within 4 Å: the nearest is G1, 4.03 Å away",
	);
});

test("a selection that something touches in one copy says that nothing does in the other", () => {
	const loop: Range[] = [[16, 25]];
	expect(bound.freeOf(loop)).toBe("Nothing within 4 Å in chain B");
	expect(bound.freeOf(loop, "A")).toBeUndefined();
	expect(bound.freeOf(loop, "B")).toBe("Nothing within 4 Å in chain B");
	// Where nothing touches it anywhere there is nothing to tell apart.
	expect(bound.freeOf([[1, 10]])).toBeUndefined();
	expect(complex.freeOf(loop)).toBeUndefined();
	expect(bound.freeOf([[1, 72]])).toBeUndefined();
	const bnz = siteOf(bound, "BNZ");
	expect(bound.measuredIn([[24, 24]], undefined, bnz)).toBe(
		"measured in chain A",
	);
	expect(plain.measuredIn([[24, 24]])).toBeUndefined();
});

test("a chain with a long name is found by it, and water by the word", () => {
	const file = fileOf(
		linkedOf({ RNA_1: ["11 G 1", "12 G 2"], "A-long-one": ["1 HOH", "2 HOH"] }),
		small,
	);
	expect(file.names.targetOf("RNA_1:12")).toMatchObject({ ranges: [[2, 2]] });
	expect(file.names.targetOf("12 in chain RNA_1")).toMatchObject({
		ranges: [[2, 2]],
	});
	expect(file.names.targetOf("chain RNA_1")).toMatchObject({
		ranges: [[1, 2]],
	});
	expect(file.names.targetOf("17 in small")).toBeUndefined();
	expect(file.names.targetOf("water")).toEqual({
		why: "There are 2 waters: A-long-one:1 and A-long-one:2",
	});
	const one = fileOf(linkedOf({ A: ["1 G 1"], W: ["1 HOH"] }), small);
	expect(siteOf(one, "Water").place).toBe("HOH 1 in chain W");
});

test("what is no metal is not called one", () => {
	const namesOf = (...elements: string[]) =>
		tintsIn({
			name: "one",
			chains: [
				{
					id: "A",
					residues: elements.map((element) => ({
						number: "1",
						name: "X",
						letter: "N",
						kind: "other",
						atoms: [{ name: "X", element, x: 0, y: 0, z: 0 }],
					})),
				},
			],
		}).map(([called]) => called);
	expect(namesOf("C", "MG")).toEqual(["C", "metal"]);
	expect(namesOf("C", "N", "B")).toEqual(["C", "N", "other"]);
	expect(namesOf("XE", "MG")).toEqual(["C", "other"]);
	expect(namesOf("SE")).toEqual(["C", "S"]);
});

test("the atom under the pointer is the one in front", () => {
	const atom = (name: string, x: number, y: number, z: number) => ({
		name,
		element: name[0],
		x,
		y,
		z,
	});
	/** Seen from the front, ten pixels for an ångström. */
	const seen = ([x, y, near]: readonly [number, number, number]) => ({
		x: x * 10,
		y: y * 10,
		near,
		scale: 10,
	});
	const nameAt = (
		atoms: Parameters<typeof atomSeen>[0],
		x: number,
		y: number,
	) => atomSeen(atoms, { x, y }, seen)?.name;
	const two = [atom("C1", 0, 0, 0), atom("C2", 0.2, 0, -6)];
	expect(nameAt(two, 2, 0)).toBe("C1");
	expect(nameAt([...two].reverse(), 2, 0)).toBe("C1");
	// Where only the one behind is seen it is that one.
	expect(nameAt(two, 6, 0)).toBe("C2");
	// Of a bond it is the nearer end, also where an atom lies behind the bond.
	const bond = [
		atom("N1", 0, 0, 3),
		atom("C2", 1.4, 0, 3),
		atom("O4", 0.5, 0, -3),
	];
	expect(nameAt(bond, 6, 0)).toBe("N1");
	expect(nameAt(bond, 8, 0)).toBe("C2");
	// Beside everything it is the nearest, and a hydrogen is none.
	expect(nameAt([...bond, atom("H1", 3, 0, 9)], 40, 0)).toBe("C2");
	expect(nameAt([], 0, 0)).toBeUndefined();
});

test("the number between two neighbours tells the same as what is written of it", () => {
	const toldOf = (file: ModelFile, ranges: readonly Range[]) => [
		file.measuresOf(ranges).map(file.measureTold),
		file.measureNotes(ranges).map(({ text }) => text),
	];
	const [[number], [note]] = toldOf(plain, [[1, 2]]);
	expect(number).toMatch(
		/^A1 to G2: 2\.\d Å between the nearest atoms of the bases, \S+ and \S+ \(the backbone joins them\)$/,
	);
	expect(note).toBe(number);
	// Of a model that has only phosphorus it is their distance, which is no clash.
	const chain = linkedOf({ A: ["1 G 1", "2 G 2", "3 C 3"] });
	for (const [i, residue] of chain.model.chains[0].residues.entries())
		residue.atoms[0].x = i * 1.6;
	const [[bond], [bondNote]] = toldOf(fileOf(chain, small), [[1, 2]]);
	expect(bond).toBe(
		"G1 to G2: 1.6 Å between the nearest atoms, P and P (the backbone joins them)",
	);
	expect(bondNote).toBe(bond);
	const [[far]] = toldOf(plain, [
		[20, 20],
		[45, 45],
	]);
	expect(far).toMatch(/^A20 to C45: 62\.1 Å between the nearest atoms, /);
});

test("a base is found by the sign that the model writes for it", () => {
	const linked = linkedOf({ A: ["1 G 1", "2 PSU 2", "3 5MC 3", "4 A 4"] });
	const of = { name: "small", sequence: "GUCA" };
	const file = fileOf(linked, of);
	const found = (text: string) =>
		targetOf(text, {
			...of,
			elements: elementsOf({ ...of, pairs: [] }),
			file: file.names,
		});
	const at = (position: number) => ({
		cursor: [position, position],
		ranges: [[position, position]],
	});
	for (const text of ["Ψ2", "ψ2", " Ψ 2"])
		expect(found(text), text).toEqual(at(2));
	for (const text of ["m⁵C3", "m5C3", "M5c 3"])
		expect(found(text), text).toEqual(at(3));
	// Another base has another sign, and a number alone is a position.
	expect(found("Ψ2 in chain A")).toEqual({ ...at(2), chain: "A" });
	expect(found("Ψ2 in chain Q")).toHaveProperty("why");
	expect(found("Ψ3")).toHaveProperty("why");
	expect(found("2")).toEqual(at(2));
	expect(found("A2")).toHaveProperty("why");
});

test("a gap has both of its ends, and is one of its own chain", () => {
	const file = fileOf(
		linkedOf({
			A: ["1 G 1", "2 G 2", "5 U 5", "6 C 6"],
			B: ["1 G 1", "2 G 2", "3 C 3", "4 A 4", "5 U 5", "6 C 6"],
		}),
		small,
	);
	expect(file.aroundIn("A", [[3, 4]])).toEqual([1, 2]);
	expect(file.aroundIn("A", [[4, 4]])).toEqual([1, 2]);
	// It is drawn as one only in the chain that goes on behind it: where the other one ends there is nothing to see.
	const isDrawnIn = (chains: Record<string, readonly string[]>) =>
		fileOf(linkedOf(chains), small)
			.notesOn([[3, 3]])
			.map(({ text, isDrawn }) => [text, isDrawn]);
	const [a, whole] = [
		["1 G 1", "2 G 2", "5 U 5"],
		["1 G 1", "2 G 2"],
	];
	expect(isDrawnIn({ A: a, B: a })).toEqual([["Not in the model: 3", true]]);
	expect(isDrawnIn({ A: a, B: whole })).toEqual([
		["Not in the model: 3", false],
	]);
});

test("the drawing takes a base that nobody could match for one to check, and not for one that is missing", () => {
	const chain = ["1 G 1", "2 G 2", "3 C", "5 U 5"];
	const linked = { ...linkedOf({ A: chain }), unlinked: new Set([2]) };
	const { marks } = fileOf(linked, small);
	expect(marks.toCheck).toContain(3);
	expect(marks.missing).not.toContain(3);
	expect(marks.missing).toEqual(expect.arrayContaining([6, 7]));
	// Where it is known to be no part of the record its place is empty.
	const known = fileOf({ ...linked, unlinked: new Set() }, small).marks;
	expect(known.toCheck).toEqual([]);
	expect(known.missing).toEqual([3, 4, 6, 7]);
});

test("a note of a distance tells which measures it stands for: one where all copies have the same", () => {
	const chain = ["1 G 1", "2 G 2", "3 C 3", "4 A 4"];
	const sizes = (shift: number) => {
		const linked = linkedOf({ A: chain, B: chain });
		residuesOf(linked.model)[7].atoms[0].x += shift;
		return fileOf(linked, small)
			.measureNotes([
				[1, 1],
				[4, 4],
			])
			.map(({ measured }) => measured?.map((same) => same.length));
	};
	expect(sizes(0)).toEqual([[2]]);
	expect(sizes(7)).toEqual([[1, 1]]);
});
