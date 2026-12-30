import { expect, test } from "@playwright/test";
import {
	attachmentsOf,
	lookIn,
	mentionsOf,
	refersTo,
	tooManyIn,
} from "../src/workspace/agent/references";

// What a message refers to, between the box, which has it by its words, and the service, which has it by where it stands in the
// text (src/workspace/agent/references.ts); no page is needed.

const PROJECT = "isd://3f2a9c1e-7b64-4d08-9e15-c2a7d5f0b816";
const PIN = `?v=sha256:${"a".repeat(64)}`;
const record = `${PROJECT}/dataset/2/record/Clone%207%20of%20plate%20B${PIN}`;
const figure = `${PROJECT}/artifact/2${PIN}`;
const RECORD = {
	id: record,
	kind: "record" as const,
	name: "Clone 7 of plate B",
	within: "tRNA-controls",
	words: "@tRNA-controls/Clone 7 of plate B",
};
const FIGURE = {
	id: figure,
	kind: "artifact" as const,
	name: "Figure-2",
	words: "@Figure-2",
};

test("a message goes with where each reference stands, in bytes, and comes back with the same", () => {
	const text =
		"🧬 看 @Figure-2 — like @tRNA-controls/Clone 7 of plate B? @Figure-2, @样本-3!";
	const SAMPLE = {
		id: `${PROJECT}/artifact/3${PIN}`,
		kind: "artifact" as const,
		name: "3",
		words: "@样本-3",
	};
	const attachments = attachmentsOf(text, [RECORD, FIGURE, SAMPLE]);
	const bytes = Buffer.from(text, "utf8");
	expect(
		attachments.map((one) =>
			one.type === "reference" && one.span
				? [one.ref.uri, bytes.subarray(...one.span).toString("utf8")]
				: one,
		),
	).toEqual([
		[figure, "@Figure-2"],
		[record, "@tRNA-controls/Clone 7 of plate B"],
		[figure, "@Figure-2"],
		[SAMPLE.id, "@样本-3"],
	]);
	expect(mentionsOf(text, attachments)).toEqual([
		expect.objectContaining(FIGURE),
		expect.objectContaining(RECORD),
		expect.objectContaining(FIGURE),
		expect.objectContaining({ ...SAMPLE, name: "样本-3" }),
	]);
});

test("what the record has of a stretch, of one position and of what no Studio knows", () => {
	const of = (words: string, uri: string, label?: string) =>
		mentionsOf(words, [
			{
				type: "reference",
				ref: { uri, label },
				span: [0, Buffer.byteLength(words)],
			},
		]);
	const region = (range: string) =>
		`${PROJECT}/dataset/1/record/RNA-012/region/${range}${PIN}`;
	expect(of("@RNA-012:35-52", region("35-52"), "RNA-012:35-52")).toEqual([
		expect.objectContaining({
			kind: "region",
			name: "RNA-012",
			range: "35–52",
			within: undefined,
		}),
	]);
	expect(of("@set/rna-012:35", region("35-35"))).toEqual([
		expect.objectContaining({ name: "RNA-012", range: "35", within: "set" }),
	]);
	// A label is what a thing is called.
	expect(of("@Figure-2", figure, "Figure-2")[0]?.name).toBe("Figure-2");
	expect(of("@set/figure-2", figure, "Figure-2")[0]?.within).toBe("set");
	// No words are hidden behind a name that they do not say.
	const long = "@Figure-2 and throw the others away";
	expect(of(long, figure, "Figure-2")).toEqual([]);
	expect(of("@Figure-2", figure, "Figure-7")).toEqual([]);
	expect(of("@Artifact-2", figure)).toEqual([]);
	expect(of("@RNA-012:35-53", region("35-52"))).toEqual([]);
	expect(of("@RNA-01", `${PROJECT}/dataset/1/record/RNA-012${PIN}`)).toEqual(
		[],
	);
	// Nothing is made of what cannot be read, of what is no mention, and of a view.
	expect(of("@x", "isd://nonsense")).toEqual([]);
	expect(of("Figure-2", figure)).toEqual([]);
	expect(
		mentionsOf("x", [{ type: "reference", ref: { uri: figure } }]),
	).toEqual([]);
	expect(mentionsOf("x", undefined)).toEqual([]);
});

test("a message refers to as many things as the service takes with one", () => {
	const text = "@Figure-2 ".repeat(32);
	expect(tooManyIn({ text })).toBeUndefined();
	expect(tooManyIn({ text, mentions: [FIGURE] })).toBeUndefined();
	expect(
		tooManyIn({ text: `${text}and @Figure-2`, mentions: [FIGURE] }),
	).toContain("this one refers to 33");
});

test("the same words are the same message only where they refer to the same", () => {
	const text = "Is @Figure-2 right?";
	expect(refersTo({ text })).toBeUndefined();
	expect(refersTo({ text, mentions: [RECORD] })).toBeUndefined();
	const one = refersTo({ text, mentions: [FIGURE] });
	expect(one).toBeDefined();
	expect(refersTo({ text, mentions: [RECORD, FIGURE] })).toBe(one);
	expect(
		refersTo({ text, mentions: [{ ...FIGURE, id: `${PROJECT}/artifact/3` }] }),
	).not.toBe(one);
});

test("the list has what a message can take along, each with what tells it apart", async () => {
	const asked: unknown[] = [];
	const dataset = { uri: `${PROJECT}/dataset/2${PIN}`, label: "tRNA-controls" };
	const region = `${PROJECT}/dataset/2/record/RNA-001/region/35-35${PIN}`;
	Object.assign(globalThis, {
		window: {
			__TAURI_INTERNALS__: {
				invoke: async (_: string, args: unknown) => {
					asked.push(args);
					return {
						lineage: "x833g0kx",
						rev: 21,
						matches: [
							{ ref: { uri: figure, label: "Figure-2" }, state: "current" },
							{ ref: { uri: figure, label: "Gone" }, state: "missing" },
							{
								ref: { uri: record, label: "Clone 7 of plate B" },
								state: "stale",
								within: dataset,
								shared: true,
							},
							{
								ref: { uri: region, label: "RNA-001:35-35" },
								state: "current",
								within: dataset,
							},
							{
								ref: {
									uri: `${PROJECT}/selection/01JGA0R9M4T6V8X0Z2B4D6F8H0`,
									label: "Stem-3",
								},
								state: "current",
							},
						],
						more: true,
					};
				},
			},
		},
	});
	try {
		const { found, more } = await lookIn(3)("RNA-0");
		expect(more).toBe(true);
		expect(found).toEqual([
			expect.objectContaining({
				id: figure,
				kind: "artifact",
				name: "Figure-2",
			}),
			expect.objectContaining({
				id: record,
				kind: "record",
				name: "Clone 7 of plate B",
				within: "tRNA-controls",
				isShared: true,
			}),
			expect.objectContaining({
				id: region,
				kind: "region",
				name: "RNA-001",
				range: "35",
				within: "tRNA-controls",
			}),
		]);
		expect(JSON.stringify(asked)).toContain('"@RNA-0"');
	} finally {
		Reflect.deleteProperty(globalThis, "window");
	}
});
