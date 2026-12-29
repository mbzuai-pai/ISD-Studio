// What Studio answers about a structure file, as the views take it. The recorded answers are of the files in tests/fixtures/structures,
// which went through the service (packaging/record_structure_answers.py).
import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { fileOf, withoutThose } from "../src/viewers/model/file";
import { drawnOf, linkedOf, toldOf } from "../src/viewers/model/read";
import { elementsOf, unknownOf } from "../src/viewers/structure/elements";
import { tableOf, targetOf } from "../src/viewers/structure/say";
import type {
	ModelResidue,
	ModelStructure,
	SecondaryStructure,
} from "../src/workspace-protocol/types";

const textsIn = (notes: readonly { text: string }[]) =>
	notes.map(({ text }) => text);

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
		drawnOf(secondary({ matches: true }), {
			name: "HP-002",
			sequence: "gggaaaccc",
		}),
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
		why: "1 base differs from HP-001: C5 is A in the file.",
	});
	// A "T" is a "U", and of many only the first is named.
	const of = (sequence: string) =>
		drawnOf(secondary({ matches: false, sequence }), {
			name: "HP-002",
			sequence: "GGGAAAUCC",
		});
	expect(of("GAGAAATAC")).toEqual({
		why: "2 bases differ from HP-002: G2 is A in the file and C8 is A.",
	});
	expect(of("AAAAAATCC")).toEqual({
		why: "3 bases differ from HP-002: G1 is A in the file, G2 is A and G3 is A.",
	});
	expect(of("AAAUAATCC")).toEqual({
		why: "4 bases differ from HP-002, the first: G1 is A in the file.",
	});
	// Of another length nothing can be compared, and what the service says is told.
	expect(
		drawnOf(
			secondary({
				matches: false,
				sequence: "GG",
				notes: ["The structure has 2 positions and the record has 9."],
			}),
			{ name: "HP-002", sequence: "GGGAAAUCC" },
		),
	).toEqual({ why: "The structure has 2 positions and the record has 9." });
	expect(drawnOf(secondary({ matches: false }), record)).toEqual({
		why: "It is not the structure of this record.",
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

test("what has to be checked of a file comes first, and who linked it is told last", () => {
	const { model, secondary } = recorded;
	const told = (answer: ModelStructure | SecondaryStructure) =>
		toldOf(answer, "hairpin.pdb", record).map(({ text, isDoubt }) => [
			text,
			isDoubt,
		]);
	const found = (chains: string) => [
		`Studio matched ${chains} to HP-001 by comparing the sequences. Nobody has checked this yet.`,
		undefined,
	];
	const incomplete = [
		"All 26 nucleotides lack atoms, such as O6, N2 and C2'. The ribbon is drawn as if they were there.",
		undefined,
	];
	expect(told(model)).toEqual([incomplete, found("chains A and B")]);
	const map = model.map ?? { by: "proposed", runs: [], chains: [] };
	const [a, b] = map.chains;
	expect(
		told({
			...model,
			state: "gone",
			record_state: "gone",
			notes: ["The file has 20 models, and only the first is shown."],
			map: {
				...map,
				runs: map.runs.filter(({ chain }) => chain === "B"),
				chains: [
					{ ...a, chain: "", differing: 1 },
					{
						...b,
						note: "Part of the chain fits the record in more than one way, so that part is left without positions.",
						differing: 1200,
					},
				],
			},
		}),
	).toEqual([
		[
			"This is hairpin.pdb as it is now. The version that was asked for is gone.",
			true,
		],
		[
			"It is compared with HP-001 as it is now. The version that was asked for is gone.",
			true,
		],
		// What the file has there is not known: the count is told alone.
		["The chain without a name: 1 base differs from HP-001", true],
		[
			"Part of chain B fits HP-001 in more than one way, so that part is not matched.",
			true,
		],
		["Chain B: 1,200 bases differ from HP-001", true],
		["The file has 20 models, and only the first is shown.", undefined],
		incomplete,
		found("chain B"),
	]);
	// Where the bases are known they are named, by their positions in the record.
	const others = ["102", "110"];
	const [first, ...rest] = model.chains;
	expect(
		told({
			...model,
			chains: [
				{
					...first,
					residues: first.residues.map((one) =>
						others.includes(one.number) ? { ...one, letter: "A" } : one,
					),
				},
				...rest,
			],
			map: { ...map, chains: [{ ...a, differing: 2 }, b] },
		})[0],
	).toEqual([
		"Chain A: 2 bases differ from HP-001: G2 is A in the file and G10 is A",
		true,
	]);
	// One that the model lacks is not among those that the service has counted; and where the number is another one none is named.
	const lacking = (differing: number) =>
		told({
			...model,
			chains: [
				{
					...first,
					residues: first.residues.map((one) =>
						one.number === others[0]
							? { ...one, letter: "A" }
							: one.number === others[1]
								? { ...one, letter: "A", atoms: [] }
								: one,
					),
				},
				...rest,
			],
			map: { ...map, chains: [{ ...a, differing }, b] },
		})[0][0];
	expect(lacking(1)).toBe(
		"Chain A: 1 base differs from HP-001: G2 is A in the file",
	);
	expect(lacking(3)).toBe("Chain A: 3 bases differ from HP-001");
	// The bases that are named can be gone to, and only where these are all.
	const leadsOf = (differing: number) =>
		toldOf(
			{
				...model,
				chains: [
					{
						...first,
						residues: first.residues.map((one) =>
							others.includes(one.number) ? { ...one, letter: "A" } : one,
						),
					},
					...rest,
				],
				map: { ...map, chains: [{ ...a, differing }, b] },
			},
			"x",
			record,
		)[0].those;
	expect(leadsOf(2)).toEqual({
		ranges: [
			[2, 2],
			[10, 10],
		],
		chain: "A",
	});
	expect(leadsOf(3)).toBeUndefined();
	expect(
		told({
			...model,
			map: {
				...map,
				runs: [],
				chains: [
					{ ...a, note: "The chain does not match the record." },
					{ ...b, note: "The match may be chance." },
				],
			},
		}),
	).toEqual([
		["Chain A does not match HP-001.", true],
		["Chain B: The match may be chance.", true],
		incomplete,
	]);
	// A name that has changed since has lost nothing, and where no position was found none has to be confirmed.
	expect(told({ ...model, state: "stale", map: { ...map, runs: [] } })).toEqual(
		[incomplete],
	);
	expect(told({ ...model, map: null })).toEqual([incomplete]);
	// Why a structure is not drawn stands in its place, and not a second time here.
	const [entry, why] = secondary.notes;
	expect(entry).toBe("The file has 2 entries, and only the first is shown.");
	// Nothing of it is shown then: another entry may be the right one.
	expect(told(secondary)).toEqual([
		["The file has 2 entries, and only the first was read.", undefined],
	]);
	expect(told({ ...secondary, matches: true })).toEqual([
		[entry, undefined],
		[why, undefined],
	]);
	expect(secondary.notes).toHaveLength(2);
});

test("what the service leaves out of a chain is not matched, and a chain that it did not compare is told so", () => {
	const { model } = recorded;
	const map = model.map ?? { by: "proposed", runs: [], chains: [] };
	const [a, b] = map.chains;
	const isLeft = (number: string) => ["103", "104"].includes(number);
	const [first, ...rest] = model.chains;
	const left = linkedOf({
		...model,
		chains: [
			{
				...first,
				residues: first.residues.map((one) =>
					isLeft(one.number) ? { ...one, position: null } : one,
				),
			},
			...rest,
		],
		map: { ...map, chains: [{ ...a, left_out: ["103", "104"] }, b] },
	});
	expect([...(left.unlinked ?? [])]).toEqual([2, 3]);
	expect(left.uncompared).toEqual([]);
	expect(textsIn(fileOf(left, record).unlinkedNotes())).toEqual([
		"Not matched in chain A: 3–4 (103–104 in the file)",
	]);
	const none = linkedOf({ ...model, map: { ...map, chains: [b] } });
	expect(none.uncompared).toEqual(["A"]);
	// With no record to compare with nobody has left anything out.
	expect(linkedOf({ ...model, map: null }).unlinked).toBeUndefined();
	expect(linkedOf({ ...model, map: null }).uncompared).toBeUndefined();
});

test("what the service says that has to be checked is marked as such", () => {
	const { model, secondary } = recorded;
	const doubts = (answer: ModelStructure | SecondaryStructure) =>
		toldOf(answer, "x", record).flatMap(({ text, isDoubt }) =>
			isDoubt ? [text] : [],
		);
	const those = [
		"The file has changed since it was registered.",
		'Chain "A" was not aligned to the record: aligning so much would take too long.',
	];
	expect(
		doubts({ ...model, notes: ["The file has 2 models.", ...those] }),
	).toEqual(those);
	const only =
		"The file gives no sequence, so only the length was compared with the record.";
	// They are known by their words alone: these are the service's own.
	const service = readFileSync(
		new URL("../../../src/isd_studio/structures_api.py", import.meta.url),
		"utf8",
	);
	for (const words of [
		"has changed since it was registered",
		"only the length was compared",
		"not aligned to the record",
	])
		expect(service).toContain(words);
	expect(
		doubts({ ...secondary, matches: true, notes: ["Two entries.", only] }),
	).toEqual([only]);
});

test("a base that nobody knows is no other one, and DNA is told as such", () => {
	const { model } = recorded;
	const [first, ...rest] = model.chains;
	const map = model.map ?? { by: "proposed", runs: [], chains: [] };
	const [a, b] = map.chains;
	const told = (
		change: (one: (typeof first.residues)[number], i: number) => object,
		differing = 0,
		of = record,
	) =>
		toldOf(
			{
				...model,
				chains: [
					{
						...first,
						residues: first.residues.map((one, i) => ({
							...one,
							...change(one, i),
						})),
					},
					...rest,
				],
				map: { ...map, chains: [{ ...a, differing }, b] },
			},
			"x",
			of,
		).flatMap(({ text, isDoubt }) => (isDoubt ? [text] : []));
	expect(
		told(
			(_, i) =>
				i === 1
					? { letter: "A" }
					: i === 3
						? { letter: "N", modified: true }
						: {},
			1,
		),
	).toEqual(["Chain A: 1 base differs from HP-001: G2 is A in the file"]);
	// What a modified base is made of says nothing of the others.
	expect(
		told(({ letter, modified }) => (modified ? {} : { name: `D${letter}` })),
	).toEqual(["Chain A is DNA, not RNA"]);
	expect(told((_, i) => (i < 2 ? { name: "DG" } : {}))).toEqual([
		"2 of 12 nt in chain A are DNA",
	]);
	// Old files have no other name for it: then it is the sugar that tells.
	const sugar = (atoms: string[]) => ({
		atoms: atoms.map((name) => [name, name[0], 0, 0, 0]),
	});
	expect(told((_, i) => (i === 0 ? sugar(["C1'", "C2'"]) : {}))).toEqual([
		"1 of 12 nt in chain A is DNA",
	]);
	expect(told((_, i) => (i === 0 ? sugar(["C2'", "O2'"]) : {}))).toEqual([]);
	expect(told((_, i) => (i === 0 ? sugar(["C1'"]) : {}))).toEqual([]);
	// The record itself is written as DNA.
	const dna = { ...record, sequence: record.sequence.replaceAll("U", "T") };
	expect(told((_, i) => (i < 2 ? { name: "DG" } : {}), 0, dna)).toEqual([]);
});

test("nucleotides that lack atoms are named, for the ribbon does not show it", () => {
	const { model } = recorded;
	const SUGAR = ["C1'", "C2'", "C3'", "C4'", "C5'", "O3'", "O4'", "O5'"];
	const RING = ["N1", "C2", "N3", "C4", "C5", "C6"];
	type Own = ModelStructure["chains"][number]["residues"][number];
	const [example] = model.chains[0].residues;
	const one = (
		number: string,
		letter: string,
		names: readonly string[],
		more: Partial<Own> = {},
	): Own => ({
		...example,
		number,
		letter,
		name: letter,
		atoms: names.map((name) => [name, name[0], 0, 0, 0]),
		...more,
	});
	const told = (id: string, ...residues: Own[]) =>
		toldOf(
			{ ...model, map: null, chains: [{ id, residues, unplaced: [] }] },
			"x.pdb",
			record,
		).map(({ text }) => text);
	const C = [...SUGAR, ...RING, "O2", "N4"];
	const G = [...SUGAR, ...RING, "N7", "C8", "N9", "O6", "N2"];
	const U = [...SUGAR, ...RING, "O2", "O4"];
	const whole = [
		one("1", "C", C),
		one("2", "G", G),
		// As old files write them, and what is not asked for: a phosphate, and the ring of a modified base.
		one(
			"3",
			"U",
			U.map((name) => name.replace("'", "*")),
		),
		one("4", "G", [...SUGAR, ...RING], { modified: true }),
		one("5", "N", SUGAR),
		one("6", "", ["N", "CA"], { kind: "amino" }),
		one("7", "C", [], {}),
	];
	expect(told("A", ...whole)).toEqual([]);
	const half = (number: string) => one(number, "G", C);
	const ribbon = "The ribbon is drawn as if they were there.";
	expect(told("A", ...whole, half("8"))).toEqual([
		`1 of 6 nucleotides lacks atoms, A:8. ${ribbon}`,
	]);
	expect(told("", ...whole, half("8"), one("9", "C", RING))).toEqual([
		`2 of 7 nucleotides lack atoms, 8 and 9. ${ribbon}`,
	]);
	expect(
		told("A", ...whole, ...["8", "9", "10", "11", "12"].map(half)),
	).toEqual([
		`5 of 10 nucleotides lack atoms, A:8, A:9, A:10 and 2 more. ${ribbon}`,
	]);
	// What hangs on the ring counts as well: between these atoms it is measured.
	const bare = one("8", "U", [...SUGAR, ...RING]);
	expect(told("A", ...whole, bare)).toEqual([
		`1 of 6 nucleotides lacks atoms, A:8. ${ribbon}`,
	]);
	expect(told("A", bare, half("9"))[0]).toMatch(
		/^Both nucleotides lack atoms, such as O2, O4 and N7\. /,
	);
	const linked = linkedOf({
		...model,
		chains: [{ id: "A", residues: [...whole, bare], unplaced: [] }],
	});
	// The seventh has no atoms at all, and is no residue of the model.
	expect([...(linked.lacking ?? [])]).toEqual([6]);
	expect(told("A", half("8"))).toEqual([
		`The nucleotide lacks atoms, such as N7, C8 and N9. ${ribbon}`,
	]);
});

test("a file in which nothing is the record says so before anything else, and what is copied names the file", () => {
	const { model } = recorded;
	const bare = {
		...model,
		chains: model.chains.map((chain) => ({
			...chain,
			residues: chain.residues.map((one) => ({ ...one, position: null })),
		})),
	};
	const none = fileOf(linkedOf(bare), record);
	expect(none.notesOnAll()).toEqual([
		{
			text: "No chain of the file is HP-001, so nothing here is matched to its sequence",
			isDoubt: true,
		},
	]);
	const target = none.names.targetOf("BNZ");
	if (!target || "why" in target || !target.site) throw new Error("no BNZ");
	// Nothing is said of how near the record is, which is not there.
	expect(none.siteText(target.site)).toBe(
		"BNZ 201 in chain A · not part of HP-001",
	);
	expect(none.measuresOf([], undefined, target.site)).toEqual([]);
	const [head, row] = tableOf({ ...record, file: file.names }, [[2, 2]], [])
		.split("\n")
		.map((line) => line.split("\t"));
	expect(row[head.indexOf("File")]).toBe("hairpin.pdb");
	// The bases are of none that has nothing of them.
	expect(tableOf({ ...record, file: none.names }, [[2, 2]], [])).not.toContain(
		"hairpin.pdb",
	);
	const distances = file
		.distancesOf([
			[1, 1],
			[5, 5],
		])
		?.split("\n")
		.map((line) => line.split("\t").slice(0, 3));
	expect(distances?.slice(0, 2)).toEqual([
		["Record", "File", "From"],
		["HP-001", "hairpin.pdb", expect.any(String)],
	]);
});

test("without a secondary structure no base is said to be unpaired", () => {
	const bare = unknownOf(sequence);
	expect(bare.isKnown).toBe(false);
	expect(record.elements.isKnown).toBe(true);
	expect(bare.length).toBe(14);
	expect(bare.at(5)).toMatchObject({ partner: null, element: { name: "" } });
	const of = { ...record, elements: bare, file: file.names };
	expect(targetOf("stem 1", of)).toEqual({
		why: "Nothing here has that name. It takes a position, a range such as 3–8, or a name such as BNZ, MG or chain P",
	});
	expect(targetOf("stem 1", { ...of, file: undefined })).toEqual({
		why: "Nothing here has that name. It takes a position or a range such as 3–8",
	});
	expect(targetOf("B:110", of)).toMatchObject({ cursor: [10, 10], chain: "B" });
	// Nothing is said of pairs, neither that they are close nor that they are not.
	const alone = fileOf(linked, { ...record, elements: bare });
	expect(alone.contents()).not.toMatch(/pair/i);
	expect(alone.notesOnAll()).toEqual([]);
});
