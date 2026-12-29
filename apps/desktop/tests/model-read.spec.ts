// What Studio answers about a structure file, as the views take it. The recorded answers are of the files in tests/fixtures/structures,
// which went through the service (packaging/record_structure_answers.py).
import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { fileOf, withoutThose } from "../src/viewers/model/file";
import { drawnOf, linkedOf } from "../src/viewers/model/read";
import { elementsOf } from "../src/viewers/structure/elements";
import { targetOf } from "../src/viewers/structure/say";
import type {
	ModelResidue,
	ModelStructure,
	SecondaryStructure,
} from "../src/workspace-protocol/types";

const recorded: { model: ModelStructure; secondary: SecondaryStructure } =
	JSON.parse(
		readFileSync(
			new URL("./fixtures/structures/hairpin.json", import.meta.url),
			"utf8",
		),
	);
const sequence = "GGCACGAAAGUGCC";
const record = {
	name: "HP-001",
	sequence,
	elements: elementsOf({
		sequence,
		pairs: [
			[1, 14],
			[2, 13],
			[3, 12],
			[4, 11],
			[5, 10],
		],
	}),
};
const linked = linkedOf(recorded.model);
const file = fileOf(linked, record);

/** The first residue of the file with this name, as what a person looks at that is not the record. */
const siteOf = (name: string) =>
	file.siteOf(file.residues.findIndex((one) => one.name === name));

test("every residue with coordinates comes through, with its atoms and its position", () => {
	const answered = recorded.model.chains.flatMap(({ residues }) =>
		residues.filter(({ atoms }) => atoms.length > 0),
	);
	expect(file.residues.map(({ number, name }) => [number, name])).toEqual(
		answered.map(({ number, name }) => [number, name]),
	);
	expect(
		file.residues.map(({ atoms }) =>
			atoms.map(({ name, element, x, y, z }) => [name, element, x, y, z]),
		),
	).toEqual(answered.map(({ atoms }) => atoms));
	expect(linked.positions).toEqual(
		answered.map(({ position }) => position ?? undefined),
	);
	expect(linked.model.name).toBe("hairpin.pdb");
	expect(linked.model.chains.map(({ id }) => id)).toEqual(["A", "B", "P"]);
});

test("the copies, what one of them lacks and what else is in the file are said", () => {
	expect(file.copies.map(({ id, at }) => [id, at.size])).toEqual([
		["A", 12],
		["B", 14],
	]);
	expect(file.contents()).toBe(
		"Chains A and B are HP-001. Chain P: protein, 6 residues. Also in the file: BNZ, water and MG. Not in chain A: 7–8 (107–108 in the file). All 5 pairs in chains A and B: base centres 5.9 Å apart · hydrogen bonds not checked",
	);
});

test("the modified base, the ligand and the ion are named, with how near they are", () => {
	expect(file.names.textOf(11)).toBe(
		"PSU 111 (pseudouridine) in chains A and B",
	);
	expect(file.siteText(siteOf("BNZ"))).toBe(
		"BNZ 201 in chain A · within 4 Å in chain A: G1 3.4 Å (its C2 to BNZ C4), 101 in the file",
	);
	expect(file.siteText(siteOf("MG"))).toBe(
		"MG 202 in chain B · within 4 Å in chain B: G2 2.0 Å (its N7) and C3 3.4 Å (its C1′), 102 and 103 in the file",
	);
});

test("Go to takes a chain and the file's own number", () => {
	const of = { ...record, file: file.names };
	expect(targetOf("B:110", of)).toEqual({
		cursor: [10, 10],
		ranges: [[10, 10]],
		chain: "B",
	});
	expect(targetOf("A:107", of)).toEqual({
		why: "Chain A has no residue 107: it would be position 7, which is missing there",
	});
});

test("water is one part, under each of its names, and can be hidden", () => {
	const water = file.parts.find(({ text }) => text === "Water");
	expect(water?.residues.map((i) => file.residues[i].name)).toEqual([
		"HOH",
		"SOL",
	]);
	// One of them is within reach of the first base of chain B, and water is not told as touching.
	const [, second] = file.copies;
	const first = second.at.get(1) as number;
	expect(file.siteText(siteOf("SOL"))).toBe(
		"SOL 302 in chain B · within 4 Å in chain B: G1 3.3 Å (its C6 to SOL OW), 101 in the file",
	);
	expect(file.touchesOf(first)).not.toContain("SOL");
	const left = fileOf(withoutThose(linked, new Set(water?.residues)), record, {
		hasChains: true,
		isLessCopies: false,
	});
	expect(left.parts.map(({ text }) => text)).not.toContain("Water");
	expect(left.contents()).toContain("Also in the file: BNZ and MG.");
});

/** A residue of an answer, "number name position", with one atom unless it is missing. */
const answeredOf = (
	text: string,
	changes: Partial<ModelResidue> = {},
): ModelResidue => {
	const [number, name, position] = text.split(" ");
	return {
		number,
		name,
		letter: name,
		kind: "nucleotide",
		water: false,
		modified: false,
		position: position ? Number(position) : null,
		atoms: [["P", "P", 1, 2, 3]],
		...changes,
	};
};
const modelOf = (
	chains: ModelStructure["chains"],
	label?: string | null,
): ModelStructure => ({
	...recorded.model,
	ref: { ...recorded.model.ref, label },
	chains,
});

test("what has no coordinates is no residue of the model, and the positions stay in step", () => {
	const missing = { atoms: [] };
	const answer = modelOf([
		{
			id: "A",
			residues: [
				answeredOf("1 G 1"),
				answeredOf("2 G 2", missing),
				answeredOf("3 C"),
				answeredOf("4 A 4"),
			],
			unplaced: [answeredOf("9 U 5", missing)],
		},
		{ id: "B", residues: [answeredOf("1 G 1", missing)], unplaced: [] },
	]);
	const { model, positions } = linkedOf(answer);
	expect(
		model.chains.map(({ id, residues }) => [id, residues.map((r) => r.number)]),
	).toEqual([["A", ["1", "3", "4"]]]);
	expect(positions).toStrictEqual([1, undefined, 4]);
});

test("a letter, a kind, water and a name that are not known have something in their place", () => {
	const answer = modelOf([
		{
			id: "A",
			residues: [
				answeredOf("1 XYZ", { letter: "", kind: "sugar" }),
				answeredOf("2 H2O", { letter: "", kind: "other", water: true }),
				answeredOf("3 ALA", { letter: "X", kind: "amino" }),
			],
			unplaced: [],
		},
	]);
	const [first, water, amino] = linkedOf(answer).model.chains[0].residues;
	expect([first.letter, first.kind, first.isWater]).toEqual([
		"N",
		"other",
		false,
	]);
	expect([water.letter, water.isWater]).toEqual(["N", true]);
	expect([amino.letter, amino.kind]).toEqual(["X", "amino"]);
	for (const label of [undefined, null, ""])
		expect(linkedOf(modelOf(answer.chains, label)).model.name).toBe("model");
});

test("where the reader of the file says nothing of water, its name tells", () => {
	const { model, positions } = linkedOf(
		modelOf([
			{
				id: "A",
				residues: [answeredOf("1 HOH", { kind: "other" })],
				unplaced: [],
			},
		]),
	);
	const [residue] = model.chains[0].residues;
	const { isWater: _, ...unsaid } = residue;
	const partsOf = (of: typeof residue) =>
		fileOf(
			{ model: { ...model, chains: [{ id: "A", residues: [of] }] }, positions },
			record,
		).parts.map(({ text }) => text);
	expect(partsOf(unsaid)).toEqual(["Water"]);
	// And what the reader says comes before the name.
	expect(partsOf(residue)).toEqual(["HOH"]);
});

const secondary = (
	changes: Partial<SecondaryStructure>,
): SecondaryStructure => ({
	...recorded.secondary,
	notes: [],
	matches: null,
	sequence: "GGGAAACCC",
	length: 9,
	pairs: [
		[1, 9],
		[2, 8],
	],
	...changes,
});

test("a structure that matches is drawn over the record's own sequence", () => {
	expect(
		drawnOf(secondary({ matches: true }), { sequence: "gggaaaccc" }),
	).toEqual({
		structure: {
			sequence: "gggaaaccc",
			pairs: [
				[1, 9],
				[2, 8],
			],
		},
	});
});

test("without a record the file's own sequence is drawn, or one of unknown bases", () => {
	const of = (answer: SecondaryStructure) => {
		const drawn = drawnOf(answer);
		return "structure" in drawn ? drawn.structure : undefined;
	};
	expect(of(secondary({}))?.sequence).toBe("GGGAAACCC");
	const unknown = of(secondary({ sequence: "" }));
	expect(unknown?.sequence).toBe("NNNNNNNNN");
	expect(unknown && elementsOf(unknown).list.map(({ name }) => name)).toEqual([
		"Stem 1",
		"Hairpin loop 1",
	]);
});

test("a structure that does not match is not drawn, and it is said what differs", () => {
	expect(drawnOf(recorded.secondary, record)).toEqual({
		why: "The structure cannot be drawn over the record. The sequence in the file differs from the record's at position 5.",
	});
	expect(drawnOf(secondary({ matches: false }), record)).toEqual({
		why: "The structure cannot be drawn over the record.",
	});
});

test("a file that gives no elements has them by the names of its atoms: no hydrogen is drawn or measured", () => {
	const residue = (
		name: string,
		kind: "nucleotide" | "amino" | "other",
		atoms: string[],
	) => ({
		number: 1,
		insertion: "",
		name,
		letter: "",
		kind,
		modified: false,
		water: false,
		position: null,
		atoms: atoms.map((atom, i) => [atom, "", i, 0, 0] as const),
	});
	const elements = (...of: Parameters<typeof residue>) => {
		const bare = structuredClone(recorded.model);
		bare.chains = [{ ...bare.chains[0], residues: [residue(...of)] }] as never;
		return linkedOf(bare).model.chains[0].residues[0].atoms.map(
			({ element }) => element,
		);
	};
	expect(
		elements("G", "nucleotide", [
			"P",
			"OP1",
			"O5'",
			"C1*",
			"N9",
			"H5''",
			"HO2'",
			"1H2",
		]),
	).toEqual(["P", "O", "O", "C", "N", "H", "H", "H"]);
	expect(elements("MSE", "amino", ["CA", "CD", "SE", "HA", "1HB"])).toEqual([
		"C",
		"C",
		"SE",
		"H",
		"H",
	]);
	// Of a modified base, which has a heavy atom for its electrons.
	expect(elements("5BU", "nucleotide", ["C5", "BR", "SE2'", "P"])).toEqual([
		"C",
		"BR",
		"SE",
		"P",
	]);
	expect(elements("3CT", "amino", ["CL3", "CD1"])).toEqual(["CL", "C"]);
	expect(elements("MG", "other", ["MG"])).toEqual(["MG"]);
	expect(elements("NA", "other", ["NA"])).toEqual(["NA"]);
	expect(elements("LIG", "other", ["CL1", "BR2", "CA", "N1", "H1"])).toEqual([
		"CL",
		"BR",
		"C",
		"N",
		"H",
	]);
});
