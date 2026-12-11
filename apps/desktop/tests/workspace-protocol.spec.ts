import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import {
	canonicalRef,
	formatRef,
	formatRevision,
	KINDS,
	type ParsedRef,
	parseRef,
	parseRevision,
	RefError,
	readRef,
} from "../src/workspace-protocol/refs";

// The vectors tests/test_workspace_protocol_refs.py reads too: both parsers must agree on every one.
// Each has two outcomes: created (the full grammar: parseRef) and read (spelling only: readRef). An invalid
// reference is read as its `read` says, and as its `reason` when it has none: refused with that reason, refused
// with another reason (a string), or accepted and unknown (the parts).
type Parts = {
	project: string | null;
	path: [string, string][];
	version: string | null;
};
type Valid = Parts & { name: string; input: string; canonical: string };
type Invalid = {
	name: string;
	input: string;
	reason: string;
	read?: string | Parts;
};
type FormatInvalid = Parts & { name: string; reason: string };
const vectors = JSON.parse(
	readFileSync(
		fileURLToPath(
			new URL(
				"../../../tests/fixtures/workspace-protocol/refs.json",
				import.meta.url,
			),
		),
		"utf-8",
	),
) as {
	valid: Valid[];
	invalid: Invalid[];
	format_invalid: FormatInvalid[];
	revisions: {
		valid: { text: string; rev: number; lineage: string }[];
		invalid: string[];
	};
};

function parts(vector: Parts, unknown = false): ParsedRef {
	return {
		project: vector.project,
		path: vector.path.map(([kind, id]) => ({ kind, id })),
		version: vector.version,
		unknown,
	};
}

function reasonOf(run: () => unknown) {
	try {
		run();
	} catch (error) {
		if (error instanceof RefError) return error.reason;
		throw error;
	}
	return "accepted";
}

test.describe("the reference parser, on the vectors shared with Python", () => {
	for (const vector of vectors.valid) {
		test(`valid: ${vector.name}`, () => {
			const parsed = parseRef(vector.input);
			expect(parsed).toEqual(parts(vector));
			expect(formatRef(parsed)).toBe(vector.canonical);
			expect(canonicalRef(vector.input)).toBe(vector.canonical);
			expect(parseRef(vector.canonical)).toEqual(parsed);
		});
	}
	for (const vector of vectors.valid) {
		test(`read as itself: ${vector.name}`, () => {
			expect(readRef(vector.input)).toEqual(parts(vector));
		});
	}
	for (const vector of vectors.invalid) {
		test(`invalid: ${vector.name}`, () => {
			expect(reasonOf(() => parseRef(vector.input))).toBe(vector.reason);
		});
		test(`read: ${vector.name}`, () => {
			const outcome = vector.read ?? vector.reason;
			if (typeof outcome === "string")
				expect(reasonOf(() => readRef(vector.input))).toBe(outcome);
			else {
				expect(readRef(vector.input)).toEqual(parts(outcome, true));
				// Its parts may pass the grammar and, re-spelled, name another reference.
				expect(reasonOf(() => formatRef(readRef(vector.input)))).toBe(
					"unknown",
				);
			}
		});
	}
	for (const vector of vectors.format_invalid) {
		test(`not written: ${vector.name}`, () => {
			expect(reasonOf(() => formatRef(parts(vector)))).toBe(vector.reason);
		});
	}
	for (const { text, rev, lineage } of vectors.revisions.valid) {
		test(`revision ${text}`, () => {
			expect(parseRevision(text)).toEqual([rev, lineage]);
			expect(formatRevision(rev, lineage)).toBe(text);
		});
	}
	for (const text of vectors.revisions.invalid) {
		test(`malformed revision ${JSON.stringify(text)}`, () => {
			expect(reasonOf(() => parseRevision(text))).toBe("bad_version");
		});
	}
	test("the vectors cover every kind and every reason", () => {
		const kinds = new Set(vectors.valid.flatMap((v) => v.path.map(([k]) => k)));
		expect([...kinds].sort()).toEqual([...KINDS].sort());
		const reasons = new Set(vectors.invalid.map((v) => v.reason));
		expect(reasons.size).toBe(13);
	});
});
