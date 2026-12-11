import { expect, test } from "@playwright/test";
import { kindInfo, resourceKinds } from "../src/design-system/components/kinds";
import { KINDS } from "../src/workspace-protocol/refs";

// ADR 0003, section 1: the kinds a reference can address. `refs.ts` is the protocol's own list, and a kind the components do not
// know would reach `KindIcon` as `undefined` and break the page, so the two lists are held equal here.
test("every kind of the protocol has a word and a glyph, and the project is the only one the protocol does not list", () => {
	const known = new Set<string>(resourceKinds);
	expect([...KINDS].filter((kind) => !known.has(kind))).toEqual([]);
	expect(resourceKinds.filter((kind) => !KINDS.has(kind))).toEqual(["project"]);
	// Each has a word, the words differ (a person reads the word beside the glyph), and each has a glyph.
	const words = resourceKinds.map((kind) => kindInfo[kind].word);
	expect(words.every((word) => word.length > 0)).toBe(true);
	expect(new Set(words).size).toBe(words.length);
	for (const kind of resourceKinds)
		expect(kindInfo[kind].icon, kind).toBeTruthy();
	// The two the first version lacked.
	expect(kindInfo.point.word).toBe("Point");
	expect(kindInfo.sae.word).toBe("Dictionary");
});
