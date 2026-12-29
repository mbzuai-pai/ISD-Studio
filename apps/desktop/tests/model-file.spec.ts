// What a model's file has of a record, in words and as rows (docs/design/workspace-interaction.md, section 13, "3D").
import { expect, test } from "@playwright/test";
import { complexOf, modelOf } from "../src/viewers/model/dev/made";
import {
	fileOf,
	type ModelFile,
	nextOf,
	withoutThose,
} from "../src/viewers/model/file";
import { labelsOf } from "../src/viewers/model/labels";
import type { Linked, Residue } from "../src/viewers/model/model";
import { RECORDS } from "../src/viewers/structure/dev/records";
import { elementsOf, type Range } from "../src/viewers/structure/elements";
import { tableOf, targetOf } from "../src/viewers/structure/say";

const record = {
	...RECORDS["RNA-001"],
	elements: elementsOf(RECORDS["RNA-001"]),
};
const complex = fileOf(complexOf(record), record);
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
		"All 72 nt are in the model. All 21 pairs are close together in the model",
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
		"MG 202 in chain L · not in RNA-001",
	);
	expect(complex.names.example).toBe("A:101 is 101 in the file");
	const one = fileOf(linkedOf({ " ": ["1 G 1", "2 PSU 3", "9 HOH"] }), small);
	expect(one.names.textOf(1)).toBe("");
	expect(one.names.textOf(3)).toBe("PSU 2 (pseudouridine) in the file");
	expect(one.names.textOf(2)).toBe("not in the model");
	expect(one.placeOf(2)).toBe("HOH 9 · not in small");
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
		why: "17–19 (117–119 in the file) is missing in chain A",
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
	expect(why("Stem 1 in chain P")).toBe(why("chain P"));
	expect(why("Stem 9 in chain A")).toMatch(/^Nothing here has that name\. /);
	expect(why("P:3")).toBe(
		"ARG 3 is not in RNA-001, and cannot be selected here",
	);
	// What the view names is known here too, and why it cannot be gone to.
	expect(why("bnz")).toBe(
		"BNZ 201 is not in RNA-001, and cannot be selected here",
	);
	expect(why("chain P")).toBe(
		"Chain P is protein. Only bases of RNA-001 can be selected here",
	);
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
	expect(file.gaps).toEqual([
		{ from: 0, to: 1, range: [3, 4], text: "Not in chain A: 3–4" },
	]);
	expect(complex.gaps.map(({ text }) => text)).toEqual([
		"Not in chain A: 17–19 (117–119 in the file)",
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
		"Not in the model: 3–4 and 6–7 (13–14 and 16–17 in the file)",
		"Not in chain B: 2 (12 in the file)",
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
		"Far apart in the model: all 4 pairs",
	]);
	expect(notesOf(file, stem.ranges)).toEqual([
		"All 6 pairs are close together in the model",
	]);
	// Of two pairs, of one, and where a base of some of them is missing.
	const [[from], [, to]] = stem.ranges;
	const ends = (count: number): Range[] => [
		[from, from + count - 1],
		[to - count + 1, to],
	];
	expect(notesOf(file, ends(2))).toEqual([
		"Both pairs are close together in the model",
	]);
	expect(notesOf(file, ends(1))).toEqual([
		"The pair is close together in the model",
	]);
	const without = (...gone: number[]) =>
		notesOf(
			fileOf(withoutThose(modelOf(knot), new Set(gone)), of),
			stem.ranges,
		).slice(1);
	expect(without(from - 1)).toEqual([
		"5 of 6 pairs are close together in the model, 1 lacks a base",
	]);
	expect(without(from - 1, from, from + 1, from + 2, from + 3)).toEqual([
		"1 of 6 pairs is close together in the model, 5 lack a base",
	]);
	expect(without(...[0, 1, 2, 3, 4, 5].map((i) => from - 1 + i))).toEqual([]);
	// What is as it should be is told as such, and what is not leads to its bases.
	expect(file.notesOn(stem.ranges)).toEqual([
		{ text: "All 6 pairs are close together in the model", isWell: true },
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
	).toEqual(["Far apart in the model: the pair"]);
	expect(file.names.textOf(2)).toBe("81 Å from C18 in the model");
	expect(file.names.textOf(18)).toBe("81 Å from G2 in the model");
	expect(file.names.textOf(stem.ranges[0][0])).toBe("");
	expect(file.placeOf(1)).toBe("81 Å from C18 in the model");
	// Before anything is selected it is said of all of it, with the name of what is not there.
	expect(notesOf(file)).toEqual([
		"Far apart in the model: 4 of 10 pairs (Pseudoknot 1)",
	]);
	expect(file.contents()).toBe(
		"All 36 nt are in the model. Far apart in the model: 4 of 10 pairs (Pseudoknot 1)",
	);
	expect(notesOf(plain)).toEqual([
		"All 21 pairs are close together in the model",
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
		"Far apart in chain A: all 4 pairs",
		"Far apart in chain B: 3 of 4 pairs",
	]);
	expect(two.notesOn(pseudoknot.ranges)[1]).toMatchObject({
		chain: "B",
		ranges: [
			[3, 5],
			[15, 17],
		],
	});
	expect(two.names.textOf(2)).toBe(
		"in chains A and B · 81 Å from C18 in chain A",
	);
	expect(two.names.textOf(3)).toBe(
		"in chains A and B · 73 Å from G17 in the model",
	);
	expect(two.placeOf(1)).toBe("chain A · 81 Å from C18");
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
	const at = (x: number): Linked => {
		const linked = linkedOf({ A: ["1 G 1", "5 C 5"] });
		linked.model.chains[0].residues.forEach((residue, i) => {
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
		"The pair is close together in the model",
	]);
	expect(notesOf(fileOf(at(12.1), of), ends)).toEqual([
		"Far apart in the model: the pair",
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
		"Chains A and B are RNA-001. Chain P: protein, 10 residues. Also in the file: BNZ and MG. Not in chain A: 17–19 (117–119 in the file). All 21 pairs are close together in chains A and B",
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
		"Chain B is RNA-001. Also in the file: BNZ and MG. All 21 pairs are close together in chain B",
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
	expect(complex.mainOf([[17, 19]], "A")).toBeUndefined();
	expect(complex.mainOf([[16, 18]])).toBeUndefined();
	expect(plain.mainOf([[16, 18]], "A")).toBeUndefined();
	expect(plain.whereAre([[16, 18]])).toBe("");
	expect(file.whereAre([[16, 18]])).toBe("");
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
		"Not in chain A: 17–19 (117–119 in the file)",
	]);
	// Without an ion or the protein it still is the whole record that is seen.
	const withoutSmall = fileOf(
		withoutThose(complexOf(record), new Set(p.residues)),
		record,
		{ hasChains: true, isLessCopies: false },
	);
	expect(notesOf(withoutSmall)).toEqual([
		"All 21 pairs are close together in chains A and B",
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
	expect(cells[3]).toEqual(["", "", "", "117", ""]);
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
		"U8 is Ψ (PSU)",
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
	expect(named("17–19 missing")).toEqual({ ranges: [[17, 19]] });
	const [{ first, why }] = complex.others;
	expect(why).toMatch(/^Chain P is protein\. /);
	expect(named("Chain P")).toEqual({ other: first, why });
	expect(named("Chain P", 1)).toEqual({ other: first, why });
	// While the pointer is on it each says what it is for, but a base and a small molecule, which the line below tells anyway.
	const told = (text: string, copy = 0) =>
		labels.filter((label) => label.text === text)[copy].tells;
	expect(told("Chain A 5′")).toBe("Chain A · 69 of 72 nt of RNA-001");
	expect(told("Chain B")).toBe("Chain B · 72 nt of RNA-001");
	expect(told("Chain P")).toBe(why);
	expect(told("17–19 missing")).toBe(
		"Not in chain A: 17–19 (117–119 in the file)",
	);
	for (const text of ["3′", "A16", "U8 is Ψ (PSU)", "BNZ"])
		expect(told(text), text).toBeUndefined();
	expect(complex.why(first)).toMatch(/ is not in RNA-001/);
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
	expect(textsOf({ A: a })).toEqual(["G2 is Ψ (PSU)"]);
	// The copies need not be the same.
	expect(textsOf({ A: a, B: b })).toEqual(["G2 is Ψ (PSU)"]);
	expect(textsOf({ A: a, B: a })).toEqual(["G2 is Ψ (PSU)", "G2 is Ψ (PSU)"]);
	// The base that the keyboard is on has one word.
	expect(textsOf({ A: a }, 2)).toEqual(["G2 is Ψ (PSU)"]);
	// At an end it is written with the end.
	expect(textsOf({ A: ["1 PSU 1", "2 G 2"] }, 1)).toEqual(["5′ G1 is Ψ (PSU)"]);
	// In a tRNA there would be nothing else to read.
	const many = Object.fromEntries("ABCDEFGHI".split("").map((id) => [id, a]));
	expect(textsOf(many)).toEqual([]);
});
