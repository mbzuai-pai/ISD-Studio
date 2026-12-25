import { expect, test } from "@playwright/test";
import {
	actorInLine,
	actorLabel,
	agentName,
	isAgentTone,
} from "../src/design-system/components/actors";
import {
	kindInfo,
	kindWord,
	resourceKinds,
	shownKind,
} from "../src/design-system/components/kinds";
import { changeName } from "../src/design-system/components/marks";
import {
	pairText,
	rangeText,
	refLabel,
} from "../src/design-system/components/RefChip";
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

// "You" is written for the start of a line; after "by" it is "you" (the tab menu's "opened by you", a peek's "by you").
test("an actor in the middle of a line is written in lower case where a name is not, and the rest do not change", () => {
	expect(actorLabel({ kind: "user" })).toBe("You");
	expect(actorInLine({ kind: "user" })).toBe("you");
	// The only session that its project has started has no number, in any form of its name.
	const only = { number: 1, started: 1 };
	expect(agentName(only)).toBe("Agent");
	expect(actorInLine({ kind: "agent", ...only })).toBe("Agent");
	expect(actorLabel({ kind: "agent", ...only, external: true })).toBe(
		"Agent (external)",
	);
	expect(actorLabel({ kind: "outside", reportedBy: only })).toBe(
		"Reported by Agent",
	);
	// From the second on each has its own, the first included; it counts what was started, and not what is still there.
	expect(agentName({ number: 1, started: 2 })).toBe("Agent 1");
	expect(agentName({ number: 3, started: 3 })).toBe("Agent 3");
	expect(
		actorLabel({ kind: "outside", reportedBy: { number: 2, started: 5 } }),
	).toBe("Reported by Agent 2");
	expect(actorInLine({ kind: "agent", number: 1, started: 2 })).toBe("Agent 1");
	expect(
		actorInLine({ kind: "agent", number: 2, started: 2, external: true }),
	).toBe("Agent 2 (external)");
	expect(actorInLine({ kind: "tool", name: "isd CLI" })).toBe(
		"Local tool · isd CLI",
	);
	expect(actorInLine({ kind: "unknown" })).toBe("an unknown actor");
	expect(changeName({ kind: "user" }, "opened")).toBe("opened by you");
});

// A base pair carries its word: "RNA-004 pair G3·C21". A range of nucleotides is a stretch, "RNA-001:35–52", and a pair is two
// positions: "3·21" beside "3–21" was read as the same thing twice over.
test("a base pair is written with its word, and with its two bases when the host has them; a range keeps its en dash", () => {
	expect(pairText("3–21")).toBe("pair 3·21");
	expect(pairText("3-21")).toBe("pair 3·21");
	expect(pairText("3 · 21")).toBe("pair 3·21");
	expect(pairText("3–21", ["G", "C"])).toBe("pair G3·C21");
	expect(refLabel("RNA-004", "3–21", "pair")).toBe("RNA-004 pair 3·21");
	expect(refLabel("RNA-004", "3–21", "pair", ["G", "C"])).toBe(
		"RNA-004 pair G3·C21",
	);
	// Bases that are given for something that is not a pair are not used; a range is a range.
	expect(refLabel("RNA-001", "35-52", "region", ["G", "C"])).toBe(
		"RNA-001:35–52",
	);
	expect(refLabel("RNA-001", undefined, "record")).toBe("RNA-001");
	expect(rangeText("35 - 52")).toBe("35–52");
});
