// What is found in a document, and what is taken along of it (docs/design/design-system.md, section 6, "Viewers").
import { expect, test } from "@playwright/test";
import { patternOf } from "../src/viewers/document/finding";

/** What is found in a text, as it stands there. `patternOf` reads the text as it is typed: here it is that already. */
const found = (find: string, text: string) =>
	[...text.matchAll(patternOf(find))].map(([one]) => one);

test("what is written in more than one way is found in each of them", () => {
	for (const [find, text, ...all] of [
		["1402", "1,402 of 11,402, 1402 and 21402", "1,402", "1402", "1402"],
		["1,402", "1,402 and 1402", "1,402", "1402"],
		["11208", "trained on 11,208", "11,208"],
		["1234567", "1,234,567", "1,234,567"],
		[
			"rna077",
			"rna-077, rna 077, rna_077 and rna077",
			"rna-077",
			"rna 077",
			"rna_077",
			"rna077",
		],
		["rna 077", "rna-077 and rna077", "rna-077", "rna077"],
		["rna-077", "rna_077", "rna_077"],
		["37°c", "at 37 °c and 37°c", "37 °c", "37°c"],
		["37 °c", "at 37°c", "37°c"],
		["4%", "4 % of 14 %", "4 %"],
		["10mm", "10 mm, 110 mm", "10 mm"],
		["10 mm mgcl2", "10 mm\nmgcl2", "10 mm\nmgcl2"],
		["(a|b)*", "x (a|b)* y", "(a|b)*"],
		["-0.5", "x-0.5", "-0.5"],
		["10^6", "2 × 106 reads", "106"],
		["[^acgu]", "s/[^acgu]//", "[^acgu]"],
	])
		expect(found(find, text), `${find} in ${text}`).toEqual(all);
});

test("and nothing else is found with it", () => {
	for (const [find, text] of [
		// The end of a word, and the end of a number, are no name and no number.
		["s2", "two loops 2"],
		["7m", "rna-077 misses"],
		["4%", "14 %"],
		["1402", "11,402"],
		["1402", "1,4021"],
		// A power of ten has its sign for a reason.
		["1e3", "1e-3"],
		["2.5e3", "2.5e-3"],
		["14", "1,4"],
		["35", "3-5"],
		["3-5", "35"],
		["2-aminopurine", "2 aminopurine"],
	])
		expect(found(find, text), `${find} in ${text}`).toEqual([]);
});
