// What is said and copied of a record, and the scale of its colours, without a page.
import { expect, test } from "@playwright/test";
import type { Rgb } from "../src/design-system/colour";
import { RECORDS } from "../src/viewers/structure/dev/records";
import { elementsOf, pairsOf } from "../src/viewers/structure/elements";
import {
	colourAt,
	endsOf,
	isSigned,
	scaleOf,
	type Track,
} from "../src/viewers/structure/paint";
import {
	changeText,
	dotBracketOf,
	meanText,
	pairKind,
	type Structured,
	targetOf,
} from "../src/viewers/structure/say";
import {
	movedTo,
	NOTHING,
	picked,
	stretchedTo,
	taken,
	toggled,
} from "../src/viewers/structure/selection";

const structured = (
	name: string,
	sequence: string,
	pairs: readonly (readonly [number, number])[],
): Structured => ({
	name,
	sequence,
	elements: elementsOf({ sequence, pairs }),
});
const of = (key: keyof typeof RECORDS) => {
	const { name, sequence, pairs } = RECORDS[key];
	return structured(name, sequence, pairs);
};
const track = (
	values: Track["values"],
	least: number,
	most: number,
): Track => ({ name: "SHAPE", values, least, most });

test("T pairs as U does, small letters as large ones, and what may be a standard pair is not marked", () => {
	for (const two of ["GC", "CG", "AU", "UA", "AT", "TA", "gc", "aT"])
		expect(pairKind(two[0], two[1]), two).toBeUndefined();
	for (const two of ["GU", "UG", "GT", "TG", "gt", "uG"])
		expect(pairKind(two[0], two[1]), two).toBe("wobble");
	for (const two of ["GA", "AA", "CT", "UU"])
		expect(pairKind(two[0], two[1]), two).toBe("non-canonical");
});

test("a mean is that of the bases that were measured", () => {
	const values = [0.2, null, 0.4, Number.NaN, 0.6, null];
	expect(meanText([[1, 3]], track(values, 0, 1))).toBe("mean SHAPE 0.3");
	expect(
		meanText(
			[
				[1, 2],
				[4, 5],
			],
			track(values, 0, 1),
		),
	).toBe("mean SHAPE 0.4");
	expect(meanText([[4, 4]], track(values, 0, 1))).toBe("");
	expect(
		meanText(
			[
				[2, 2],
				[4, 4],
			],
			track(values, 0, 1),
		),
	).toBe("SHAPE not measured");
	// There are fewer values than bases.
	expect(meanText([[5, 9]], track(values, 0, 1))).toBe("mean SHAPE 0.6");
});

test("a signed scale is as long on both sides of zero, however far the values go to one of them", () => {
	expect(endsOf(track([], -0.5, 2))).toEqual([-2, 2]);
	expect(endsOf(track([], -3, 1))).toEqual([-3, 3]);
	expect(endsOf(track([], 0, 2))).toEqual([0, 2]);
	expect(isSigned(track([], 0, 1))).toBe(false);
	expect(isSigned(track([], -1, 0))).toBe(false);
	expect(isSigned(track([], -0.1, 1))).toBe(true);
});

test("the steps of a scale are as far apart as they look, and zero is the middle of a signed one", () => {
	// Two steps that look alike, and one that looks far from them.
	const uneven = [
		[250, 250, 250],
		[240, 240, 240],
		[20, 20, 20],
	] satisfies Rgb[];
	const { places } = scaleOf(uneven, false);
	expect(places[0]).toBe(0);
	expect(places[2]).toBe(1);
	expect(places[1]).toBeGreaterThan(0.01);
	expect(places[1]).toBeLessThan(0.1);
	const signed = scaleOf(
		[
			[0, 0, 120],
			[190, 190, 255],
			[245, 245, 245],
			[255, 60, 60],
			[90, 0, 0],
		],
		true,
	);
	expect(signed.places[2]).toBe(0.5);
	expect(colourAt(signed, 0.5)).toEqual([245, 245, 245]);
	expect(signed.places).toEqual([...signed.places].sort((a, b) => a - b));
	expect(signed.places[0]).toBe(0);
	expect(signed.places[4]).toBe(1);
	// The colour of each step at its place, and what lies beyond an end has the colour of that end.
	signed.places.forEach((place, i) => {
		expect(colourAt(signed, place)).toEqual(signed.rgb[i]);
	});
	expect(colourAt(signed, -1)).toEqual(signed.rgb[0]);
	expect(colourAt(signed, 7)).toEqual(signed.rgb[4]);
});

test("a pair for which no kind of bracket is left is unpaired in the copy, and counted", () => {
	// Forty pairs, each of which crosses all others.
	const n = 40;
	const sequence = "G".repeat(n) + "C".repeat(n);
	const pairs = Array.from(
		{ length: n },
		(_, i) => [i + 1, n + i + 1] as const,
	);
	const { text, cut } = dotBracketOf(structured("Knot", sequence, pairs), [
		[1, 2 * n],
	]);
	const [head, letters, signs] = text.split("\n");
	expect(letters).toBe(sequence);
	const left = [...signs].filter((sign) => sign === ".").length;
	expect(left).toBe(2 * (n - 30));
	expect(cut).toBe(left);
	expect(head).toBe(`>Knot/1-80 ${left} of these bases are paired with others`);
	// The others are read back as they were.
	expect(pairsOf(signs)).toHaveLength(30);
	for (const [i, j] of pairsOf(signs)) expect(j - i).toBe(n);
});

test("a key that leaves the selection as it was says where the cursor is", () => {
	const record = of("RNA-001");
	const stem = record.elements.list.find(({ name }) => name === "Stem 1");
	const all = taken(movedTo(NOTHING, [3, 3]), stem?.ranges ?? []);
	expect(changeText(record, NOTHING, all)).toBe(
		"Stem 1 of RNA-001: 1–7 and 66–72, 7 pairs",
	);
	expect(changeText(record, all, stretchedTo(all, 4))).toBe(
		"C4 · paired with G69 · Stem 1 · selected",
	);
	expect(changeText(record, all, toggled(all, [4, 4]))).toBe(
		"C4 taken out. 13 nt of RNA-001: 1–3, 5–7 and 66–72",
	);
	expect(changeText(record, picked([4, 4]), picked([4, 4]))).toContain(
		"C4 · paired with G69",
	);
});

test("an end is a place, and by its whole name the unpaired bases that stand there", () => {
	const tRNA = of("tRNA-Phe");
	expect(targetOf("3'", tRNA)).toEqual({ cursor: [76, 76] });
	expect(targetOf("3′ end", tRNA)).toEqual({
		cursor: [73, 76],
		ranges: [[73, 76]],
	});
	expect(targetOf("3'end", tRNA)).toEqual(targetOf("3′ end", tRNA));
	// Here the first base is paired, so that no unpaired end has the name.
	expect(targetOf("5' end", tRNA)).toEqual({ cursor: [1, 1] });
	expect(targetOf("5′", of("pseudoknot"))).toEqual({ cursor: [1, 1] });
});
