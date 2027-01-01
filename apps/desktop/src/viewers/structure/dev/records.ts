// Records with a secondary structure for the development page and its tests: made up, or built by rule.
import { pairsOf, type SecondaryStructure } from "../elements";
import type { Track } from "../paint";

/** Each of these has a secondary structure. */
type Record = SecondaryStructure & { name: string };

const record = (
	name: string,
	sequence: string,
	dotBracket: string,
): Record => ({
	name,
	sequence,
	pairs: pairsOf(dotBracket),
});

/** The same numbers every time. */
function chance(seed: number) {
	let state = seed;
	return () => {
		state = (state * 48271) % 2147483647;
		return state / 2147483647;
	};
}

/** Stems and loops of many sizes, so many bases long or a little less. */
export function built(name: string, length: number, seed: number): Record {
	const random = chance(seed);
	const between = (from: number, to: number) =>
		from + Math.floor(random() * (to - from + 1));
	const dots = (n: number) => ".".repeat(Math.max(0, n));
	const inside = (room: number, depth: number): string => {
		if (room < 14) return dots(Math.min(room, between(3, 8)));
		const pairs = Math.min(between(3, 9), Math.floor((room - 4) / 2));
		const rest = room - 2 * pairs;
		const kind = depth > 14 ? 0 : random();
		let loop: string;
		if (rest < 16 || kind < 0.12) loop = dots(Math.min(rest, between(4, 9)));
		else if (kind < 0.35)
			loop = dots(between(1, 3)) + inside(rest - 3, depth + 1);
		else if (kind < 0.6)
			loop =
				dots(between(1, 4)) + inside(rest - 8, depth + 1) + dots(between(1, 4));
		else {
			const branches = between(2, 4);
			const each = Math.floor((rest - 3 * (branches + 1)) / branches);
			loop = Array.from(
				{ length: branches },
				() => dots(between(0, 3)) + inside(each, depth + 1),
			).join("");
			loop += dots(between(0, 3));
		}
		return "(".repeat(pairs) + loop + ")".repeat(pairs);
	};
	let structure = dots(between(2, 6));
	while (structure.length < length - 20)
		structure +=
			inside(Math.min(length - structure.length - 4, 420), 0) +
			dots(between(1, 6));
	const pairs = pairsOf(structure);
	const letters = Array.from(structure, () => "ACGU"[Math.floor(random() * 4)]);
	for (const [i, j] of pairs) {
		const two = ["GC", "CG", "AU", "UA", "GU", "GC", "CG"][
			Math.floor(random() * 7)
		];
		letters[i - 1] = two[0];
		letters[j - 1] = two[1];
	}
	return { name, sequence: letters.join(""), pairs };
}

export const RECORDS = {
	// The record of the design documents: base 37 is paired with 57, in Stem 3.
	"RNA-001": record(
		"RNA-001",
		"AGGCUCGUAGCUACCAUGAAACGAUGGUAGCAAGCGAGUCCUAACGAAGUAAGGACUUGCACAAUCGAGCCU",
		"(((((((..((((((..........))))))..((((((((...........)))))))).....)))))))",
	),
	// Another state of it: the same name and the same sequence.
	"RNA-001-open": record(
		"RNA-001",
		"AGGCUCGUAGCUACCAUGAAACGAUGGUAGCAAGCGAGUCCUAACGAAGUAAGGACUUGCACAAUCGAGCCU",
		".........((((((..........))))))..((((((((...........))))))))............",
	),
	// Yeast tRNA-Phe without its modifications.
	"tRNA-Phe": record(
		"tRNA-Phe",
		"GCGGAUUUAGCUCAGUUGGGAGAGCGCCAGACUGAAGAUCUGGAGGUCCUGUGUUCGAUCCACAGAAUUCGCACCA",
		"(((((((..((((........)))).(((((.......))))).....(((((.......))))))))))))....",
	),
	pseudoknot: record(
		"PK-1",
		"GGCGCAGUGGGCUAGCGCCACUCAAAGCCCACAUAA",
		".((((.[[[[[[..))))........]]]]]]....",
	),
	// Two hairpin loops that pair with each other.
	kissing: record(
		"KISS-1",
		"GGCGAGCUAACUCGAAUUAGCAUCCUGGAUUAACGAGCAACCAGGAACGCC",
		"(((..((((.[[[[...))))..(((((.....]]]]...)))))...)))",
	),
	hairpin: record("HP-1", "GGCGCAAGCC", "(((....)))"),
	// Three turns of a helix: upright it needs more room than a wide pane has, and seen on end it hides most of itself.
	rod: record(
		"HP-2",
		"GGCAUCGUACGGAUCCGUAAGCUUGCAUCGGAGAAAUCCGAUGCAAGCUUACGGAUCCGUACGAUGCC",
		"((((((((((((((((((((((((((((((((....))))))))))))))))))))))))))))))))",
	),
	unpaired: record("Linker", "AUAUAUAACAUAUAAC", "................"),
	one: record("One", "A", "."),
	empty: record("Nothing", "", ""),
	// What a file can hold: T, small letters, a letter for either of two bases, and a pair that is no standard one.
	odd: record("ODD-1", "GGTaGGAAAAUARC", "(((((....)))))"),
	large: built("lncRNA-7", 1200, 11),
	huge: built("rRNA-like", 3000, 5),
};
export type RecordName = keyof typeof RECORDS;

/** More of them, as a model gives a value for each of its features. */
export function featuresOf({ sequence }: Record, count: number): Track[] {
	return Array.from({ length: count }, (_, i) => {
		const random = chance(100 + i);
		let left = 0;
		return {
			name: `Feature ${(i + 1) * 731}`,
			// It answers to a few stretches, and to nothing else.
			values: Array.from({ length: sequence.length }, () => {
				if (random() < 0.03) left = 3 + Math.floor(random() * 9);
				left -= 1;
				return left < 0 ? 0 : Math.round(random() * 800) / 100;
			}),
			least: 0,
			most: 8,
		};
	});
}

/** Tracks that a view can go wrong with: two of one name, one with the name of a stem, scales that do not begin at zero, long numbers, a long name. */
export function unusualOf(record: Record): Track[] {
	const [shape] = tracksOf(record);
	const all = (value: (i: number) => number) =>
		Array.from(record.sequence, (_, i) => value(i));
	const numbers = [1234.567, 1499999, 0.00015, 1999999];
	return [
		shape,
		{ name: "SHAPE", values: all((i) => i % 2), least: 0, most: 2 },
		{
			name: "Stem",
			values: all((i) => -10 - (i % 21) / 10),
			least: -12,
			most: -10,
		},
		{ name: "Below", values: all((i) => -(i % 6)), least: -5, most: 0 },
		{ name: "Reads", values: all((i) => numbers[i % 4]), least: 0, most: 2e6 },
		{
			name: "AReallyLongName".repeat(6),
			values: all((i) => 20 + (i % 11)),
			least: 20,
			most: 30,
		},
	];
}

/** Values that look like a measurement: high in loops and low in stems; some bases were not measured. */
export function tracksOf({ name, sequence, pairs }: Record): Track[] {
	if (name === "ODD-1")
		return [
			{
				name: "Odd values",
				// Beyond the ends, next to nothing, no numbers, and fewer than there are bases.
				values: [0, 0.0004, NaN, Infinity, NaN, -0.5, 1.5, 0.5, 1],
				least: 0,
				most: 1,
			},
		];
	const random = chance(7);
	const thousandths = (value: number) => Math.round(value * 1000) / 1000;
	const paired = new Set(pairs.flat());
	const reactivity = Array.from({ length: sequence.length }, (_, i) => {
		if (i % 23 === 11) return null;
		const high = paired.has(i + 1) ? 0.12 : 0.65;
		return thousandths(Math.min(1, Math.max(0, high + (random() - 0.5) * 0.5)));
	});
	return [
		{ name: "SHAPE", values: reactivity, least: 0, most: 1 },
		{
			name: "SHAPE minus prediction",
			values: reactivity.map((value) =>
				value === null
					? null
					: thousandths(value - 0.3 + (random() - 0.5) * 0.6),
			),
			least: -1,
			most: 1,
		},
	];
}
