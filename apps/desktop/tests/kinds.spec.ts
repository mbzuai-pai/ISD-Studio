import { expect, test } from "@playwright/test";
import {
	actorLabel,
	isAgentTone,
} from "../src/design-system/components/actors";
import {
	kindInfo,
	kindWord,
	resourceKinds,
	shownKind,
} from "../src/design-system/components/kinds";
import { changeName } from "../src/design-system/components/marks";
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

// The protocol's reader accepts any string where a kind or an actor's kind goes and shows what it does not know as unknown
// (`workspace-protocol/types.ts`, `refs.ts`). The components have a case for each, so that the shell has something to map to.
test("a kind the protocol does not know is shown as unknown, with its own word", () => {
	expect(shownKind("dataset")).toBe("dataset");
	expect(shownKind("project")).toBe("project");
	for (const unfamiliar of ["", "tracks", "Dataset", "constructor", "toString"])
		expect(shownKind(unfamiliar), unfamiliar).toBe("unknown");
	expect(kindWord("unknown")).toBe("Unknown kind");
	expect(kindInfo.unknown.icon).toBeTruthy();
	// It is a way of showing a kind that is not on the protocol's list, so it is not on the list of kinds either, and its word
	// is not another kind's.
	expect((resourceKinds as readonly string[]).includes("unknown")).toBe(false);
	const words = resourceKinds.map((kind) => kindInfo[kind].word);
	expect(words).not.toContain(kindInfo.unknown.word);
});

test("an actor the protocol does not know is shown as unknown, in quieter words, and reads in a sentence", () => {
	const unknown = { kind: "unknown" } as const;
	expect(actorLabel(unknown)).toBe("Unknown");
	expect(isAgentTone(unknown)).toBe(false);
	expect(changeName(unknown)).toBe("changed by an unknown actor");
	expect(changeName(unknown, "created")).toBe("created by an unknown actor");
});
