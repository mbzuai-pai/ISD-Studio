// What a secondary structure consists of (`src/viewers/structure/elements.ts`).
import { expect, test } from "@playwright/test";
import {
	elementsOf,
	pairsOf,
	type StructureElement,
} from "../src/viewers/structure/elements";

const of = (notation: string) =>
	elementsOf({
		sequence: "A".repeat(notation.length),
		pairs: pairsOf(notation),
	});

/** Name, ranges, and the pairs of a stem or those around a loop, as one line each. */
const told = (element: StructureElement) => {
	const ranges = element.ranges.map(([from, to]) => `${from}-${to}`).join(",");
	const pairs = "pairs" in element ? element.pairs : element.closing;
	return `${element.name}: ${ranges} [${pairs.map((pair) => pair.join(":")).join(" ")}]`;
};
const listed = (notation: string) => of(notation).list.map(told);

test("dot-bracket notation is read with every kind of bracket, with letters, and with every sign for unpaired", () => {
	expect(pairsOf("([{<Aa>}])")).toEqual([
		[1, 10],
		[2, 9],
		[3, 8],
		[4, 7],
		[5, 6],
	]);
	expect(pairsOf("(.-,)")).toEqual([[1, 5]]);
	expect(pairsOf("")).toEqual([]);
});

test("notation that is not balanced, or has an unknown sign, is refused with a sentence that says where", () => {
	expect(() => pairsOf("((.)")).toThrow('"(" at position 1 is never closed.');
	expect(() => pairsOf("(.))")).toThrow(
		'")" at position 4 closes a pair that was never opened.',
	);
	expect(() => pairsOf("(]")).toThrow(
		'"]" at position 2 closes a pair that was never opened.',
	);
	for (const sign of "*_:&| ")
		expect(() => pairsOf(`(${sign})`)).toThrow(
			`"${sign}" at position 2 is not a sign of dot-bracket notation.`,
		);
});

test("pairs that break the rules are refused with a sentence that says which", () => {
	const given = (pairs: [number, number][]) => () =>
		elementsOf({ sequence: "GGGAAACCC", pairs });
	expect(given([[1, 10]])).toThrow(
		"Position 10 is outside the sequence, which has 9 bases.",
	);
	expect(given([[0, 4]])).toThrow("Position 0 is outside the sequence");
	expect(given([[1.5, 4]])).toThrow("Position 1.5 is outside the sequence");
	expect(given([[4, 4]])).toThrow("Position 4 is paired with itself.");
	expect(
		given([
			[1, 9],
			[2, 9],
		]),
	).toThrow("Position 9 is in two pairs.");
	expect(
		given([
			[1, 9],
			[9, 1],
		]),
	).toThrow("is in two pairs.");
});

test("a pair may be given 3′ base first and in any order", () => {
	const { list } = elementsOf({
		sequence: "GGAAACC",
		pairs: [
			[6, 2],
			[1, 7],
		],
	});
	expect(list.map(told)).toEqual([
		"Stem 1: 1-2,6-7 [1:7 2:6]",
		"Hairpin loop 1: 3-5 [2:6]",
	]);
});

test("a hairpin is its ends, one stem and one hairpin loop, and every position knows its part and its partner", () => {
	const found = of("..((((....))))..");
	expect(found.list.map(told)).toEqual([
		"5′ end: 1-2 [3:14]",
		"Stem 1: 3-6,11-14 [3:14 4:13 5:12 6:11]",
		"Hairpin loop 1: 7-10 [6:11]",
		"3′ end: 15-16 [3:14]",
	]);
	expect(found.length).toBe(16);
	expect(found.at(4)).toEqual({
		element: found.list[1],
		partner: 13,
		isCrossing: false,
		pseudoknot: null,
	});
	expect(found.at(8).element).toBe(found.list[2]);
	expect(found.at(8).partner).toBeNull();
	expect(() => found.at(17)).toThrow("Position 17 is outside the sequence");
});

test("a run of unpaired bases on one side of a helix is a bulge, on the 5′ side as on the 3′ side", () => {
	expect(listed("((.((...))))")).toEqual([
		"Stem 1: 1-2,11-12 [1:12 2:11]",
		"Bulge 1: 3-3 [2:11 4:10]",
		"Stem 2: 4-5,9-10 [4:10 5:9]",
		"Hairpin loop 1: 6-8 [5:9]",
	]);
	expect(listed("((((...)).))")).toEqual([
		"Stem 1: 1-2,11-12 [1:12 2:11]",
		"Bulge 1: 10-10 [2:11 3:9]",
		"Stem 2: 3-4,8-9 [3:9 4:8]",
		"Hairpin loop 1: 5-7 [4:8]",
	]);
});

test("unpaired bases on both sides between two stems are one internal loop", () => {
	expect(listed("((..((...)).))")).toEqual([
		"Stem 1: 1-2,13-14 [1:14 2:13]",
		"Internal loop 1: 3-4,12-12 [2:13 5:11]",
		"Stem 2: 5-6,10-11 [5:11 6:10]",
		"Hairpin loop 1: 7-9 [6:10]",
	]);
});

const TRNA =
	"GCGGAUUUAGCUCAGUUGGGAGAGCGCCAGACUGAAGAUCUGGAGGUCCUGUGUUCGAUCCACAGAAUUCGCACCA";
const CLOVERLEAF =
	"(((((((..((((........)))).((((.........)))).....(((((.......))))))))))))....";

test("yeast tRNA-Phe is a cloverleaf: four stems, a multiloop, three hairpin loops and the 3′ end", () => {
	expect(TRNA).toHaveLength(76);
	expect(CLOVERLEAF).toHaveLength(76);
	const found = elementsOf({ sequence: TRNA, pairs: pairsOf(CLOVERLEAF) });
	expect(found.list.map(told)).toEqual([
		"Stem 1: 1-7,66-72 [1:72 2:71 3:70 4:69 5:68 6:67 7:66]",
		"Multiloop 1: 8-9,26-26,44-48 [7:66 10:25 27:43 49:65]",
		"Stem 2: 10-13,22-25 [10:25 11:24 12:23 13:22]",
		"Hairpin loop 1: 14-21 [13:22]",
		"Stem 3: 27-30,40-43 [27:43 28:42 29:41 30:40]",
		"Hairpin loop 2: 31-39 [30:40]",
		"Stem 4: 49-53,61-65 [49:65 50:64 51:63 52:62 53:61]",
		"Hairpin loop 3: 54-60 [53:61]",
		"3′ end: 73-76 [1:72]",
	]);
});

test("of two helices that cross, the one with fewer pairs is the pseudoknot", () => {
	const found = of("(((((..[[[..)))))..]]]..");
	expect(found.list.map(told)).toEqual([
		"Stem 1: 1-5,13-17 [1:17 2:16 3:15 4:14 5:13]",
		"Hairpin loop 1: 6-12 [5:13]",
		"Pseudoknot 1: 8-10,20-22 [8:22 9:21 10:20]",
		"3′ end: 18-24 [1:17]",
	]);
	expect(found.nested).toHaveLength(5);
	expect(found.crossing).toEqual([
		[8, 22],
		[9, 21],
		[10, 20],
	]);
	// A base of the crossing helix lies in the loop that it is in by the other pairs, and has its pseudoknot besides.
	expect(found.at(9)).toEqual({
		element: found.list[1],
		partner: 21,
		isCrossing: true,
		pseudoknot: found.list[2],
	});
	expect(found.at(21).element).toBe(found.list[3]);
	// The smaller one is the pseudoknot also where it comes first.
	expect(listed("[[..((((..]]..))))")).toContain(
		"Pseudoknot 1: 1-2,11-12 [1:12 2:11]",
	);
});

test("of two crossing helices with as many pairs, the one that starts later is the pseudoknot", () => {
	expect(listed("(((..[[[..)))..]]]")).toContain(
		"Pseudoknot 1: 6-8,16-18 [6:18 7:17 8:16]",
	);
	expect(listed("[[[..(((..]]]..)))")).toContain(
		"Pseudoknot 1: 6-8,16-18 [6:18 7:17 8:16]",
	);
});

test("a knot keeps the helices with the most pairs together, and never drops one that crosses nothing", () => {
	// Four pairs cross two helices of three each, which do not cross each other: the two stay.
	const found = of("((....))(((..[[[[..)))..(((..]]]]..)))..((...))");
	expect(
		found.list
			.filter(({ kind }) => kind === "stem" || kind === "pseudoknot")
			.map(({ name, ranges }) => `${name} ${ranges[0].join("-")}`),
	).toEqual([
		"Stem 1 1-2",
		"Stem 2 9-11",
		"Pseudoknot 1 14-17",
		"Stem 3 25-27",
		"Stem 4 41-42",
	]);
});

test("a chain of crossing helices keeps every other one", () => {
	// Each of the five crosses the next; the first, third and fifth do not cross.
	const found = of("(((..[[[..)))..{{{..]]]..<<<..}}}..AAA..>>>..aaa");
	expect(
		found.list
			.filter(({ kind }) => kind === "stem")
			.map(({ ranges }) => ranges),
	).toEqual([
		[
			[1, 3],
			[11, 13],
		],
		[
			[16, 18],
			[31, 33],
		],
		[
			[36, 38],
			[46, 48],
		],
	]);
	expect(
		found.list.filter(({ kind }) => kind === "pseudoknot").map(told),
	).toEqual([
		"Pseudoknot 1: 6-8,21-23 [6:23 7:22 8:21]",
		"Pseudoknot 2: 26-28,41-43 [26:43 27:42 28:41]",
	]);
});

test("a knot of more helices than can be weighed against each other is still taken apart, and soon", () => {
	// Each of 1,500 helices of two pairs crosses the next one.
	const pairs = Array.from({ length: 1500 }, (_, i) => i * 8 + 1).flatMap(
		(at): [number, number][] => [
			[at, at + 13],
			[at + 1, at + 12],
		],
	);
	const sequence = "A".repeat(1500 * 8 + 14);
	const begun = performance.now();
	const { nested, crossing } = elementsOf({ sequence, pairs });
	expect(performance.now() - begun).toBeLessThan(2000);
	expect(nested.length + crossing.length).toBe(3000);
	// As many as can be had, or not many fewer.
	expect(nested.length).toBeGreaterThan(1200);
	const across = nested.filter(([i, j]) =>
		nested.some(([p, q]) => i < p && p < j && j < q),
	);
	expect(across).toEqual([]);
});

test("two outer stems have a linker between them and an end on each side", () => {
	expect(listed("..(((...)))...((((...))))..")).toEqual([
		"5′ end: 1-2 [3:11]",
		"Stem 1: 3-5,9-11 [3:11 4:10 5:9]",
		"Hairpin loop 1: 6-8 [5:9]",
		"Linker 1: 12-14 [3:11 15:25]",
		"Stem 2: 15-18,22-25 [15:25 16:24 17:23 18:22]",
		"Hairpin loop 2: 19-21 [18:22]",
		"3′ end: 26-27 [15:25]",
	]);
});

test("outer stems that follow each other have no linker, and no end is named where there is none", () => {
	expect(listed("((...))((...))")).toEqual([
		"Stem 1: 1-2,6-7 [1:7 2:6]",
		"Hairpin loop 1: 3-5 [2:6]",
		"Stem 2: 8-9,13-14 [8:14 9:13]",
		"Hairpin loop 2: 10-12 [9:13]",
	]);
});

test("a multiloop without an unpaired base is still a multiloop", () => {
	expect(listed("(((...)(...)))")[1]).toBe("Multiloop 1:  [2:13 3:7 8:12]");
});

test("a sequence without a pair is one element, and an empty one has none", () => {
	expect(listed("......")).toEqual(["Unpaired: 1-6 []"]);
	expect(listed("")).toEqual([]);
	expect(() => of("").at(1)).toThrow("which has 0 bases.");
});

test("a pair on its own is a stem of one pair", () => {
	expect(listed("(....)")).toEqual([
		"Stem 1: 1-1,6-6 [1:6]",
		"Hairpin loop 1: 2-5 [1:6]",
	]);
});

test("a hairpin loop may have no bases", () => {
	expect(listed("((()))")).toEqual([
		"Stem 1: 1-3,4-6 [1:6 2:5 3:4]",
		"Hairpin loop 1:  [3:4]",
	]);
});
