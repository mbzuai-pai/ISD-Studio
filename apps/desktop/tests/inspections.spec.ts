// What the inspector knows of a thing (src/workspace/inspector/inspections.ts), and how it says sizes and times (words.ts). No page is
// loaded.
import { expect, test } from "@playwright/test";
import { Explorer, type FolderItem } from "../src/workspace/explorer/explorer";
import { Inspections } from "../src/workspace/inspector/inspections";
import { sizeSaid, spanSaid } from "../src/workspace/inspector/words";
import { ReadRefusal } from "../src/workspace-protocol/client";
import type { Resource } from "../src/workspace-protocol/types";

const ARTIFACT = "isd://6f1f6d3c-2f0b-4d0e-9a55-0b6f7a1c2d3e/artifact/1";

/** What is asked, and its answers when the test gives them. */
function asks() {
	const asked: {
		ref: string;
		gives: (name: string) => void;
		fails: (error: Error) => void;
	}[] = [];
	const never = () => new Promise<never>(() => {});
	const explorer = new Explorer(
		{ list: never, folder: never, find: never, follow: never },
		1,
		undefined,
	);
	const inspections = new Inspections(
		{
			resource: (_, ref) =>
				new Promise((done, fails) => {
					asked.push({
						ref,
						gives: (name) =>
							done({ ref: { uri: ref, label: name }, info: {} } as Resource),
						fails,
					});
				}),
			versions: async () => ({ versions: [], more: 0 }),
		},
		1,
		explorer,
	);
	const name = (ref = ARTIFACT) => inspections.of(ref).resource?.ref.label;
	return { inspections, asked, name };
}
const settles = () => new Promise((done) => setTimeout(done));

test("of two answers for one thing the later question counts", async () => {
	const { inspections, asked, name } = asks();
	void inspections.read(ARTIFACT);
	void inspections.read(ARTIFACT);
	asked[1].gives("as it is");
	await settles();
	asked[0].gives("as it was");
	await settles();
	expect(name()).toBe("as it is");
});

test("another version shows what is known until its own is there, and then that", async () => {
	const { inspections, asked, name } = asks();
	void inspections.read(ARTIFACT);
	asked[0].gives("the newest");
	await settles();
	const earlier = `${ARTIFACT}?v=r2.aaaa`;
	expect(name(earlier)).toBe("the newest");
	void inspections.read(earlier);
	asked[1].gives("an earlier one");
	await settles();
	expect([name(earlier), name()]).toEqual(["an earlier one", "the newest"]);
});

test("where the service is away what is known stays, and what is gone is not told as it was", async () => {
	const { inspections, asked, name } = asks();
	void inspections.read(ARTIFACT);
	asked[0].gives("here");
	await settles();
	void inspections.read(ARTIFACT);
	asked[1].fails(new ReadRefusal(null, "It does not answer"));
	await settles();
	expect(name()).toBe("here");
	expect(inspections.of(ARTIFACT).failure).toBe("It does not answer");
	void inspections.read(ARTIFACT);
	asked[2].fails(new ReadRefusal(404, "It is not there any more"));
	await settles();
	expect(inspections.of(ARTIFACT)).toEqual({
		failure: "It is not there any more",
	});
});

test("sizes are said by thousands, and times as short as they say enough", () => {
	expect(
		[0, 812, 999, 1000, 4210, 18_400, 999_600, 318e6, 2.5e12].map(sizeSaid),
	).toEqual([
		"0 bytes",
		"812 bytes",
		"999 bytes",
		"1.0 KB",
		"4.2 KB",
		"18 KB",
		"1.0 MB",
		"318 MB",
		"2.5 TB",
	]);
	expect([420, 12_300, 200_000, 7_500_000].map(spanSaid)).toEqual([
		"0.4 s",
		"12 s",
		"3 min 20 s",
		"2 h 5 min",
	]);
});

test("a file is gone only where its folder says so, and not where others have come before it", async () => {
	const PROJECT = ARTIFACT.slice(0, ARTIFACT.indexOf("/artifact"));
	const file = (name: string): FolderItem => ({
		name,
		ref: { uri: `${PROJECT}/file/${name}`, label: name },
		kind: "file",
		size: 1,
		changed_at: null,
		viewer: null,
		hidden: false,
		artifact: null,
	});
	let all = Array.from({ length: 300 }, (_, i) => file(`f${1000 + i}`));
	const explorer = new Explorer(
		{
			list: async () => ({
				lineage: "aaaa",
				rev: 1,
				total: 0,
				items: [],
				next: null,
			}),
			folder: async (_, { after = "0", limit }) => {
				const to = Number(after) + limit;
				return {
					lineage: "aaaa",
					rev: 1,
					total: all.length,
					left_out: 0,
					items: all.slice(Number(after), to),
					next: to < all.length ? String(to) : null,
				};
			},
			find: async () => ({ items: [], total: 0, whole: true }),
			follow: async () => () => {},
		},
		1,
		undefined,
	);
	const inspections = new Inspections(
		{
			resource: () => new Promise(() => {}),
			versions: async () => ({ versions: [], more: 0 }),
		},
		1,
		explorer,
	);
	const ends = explorer.start();
	await settles();
	const last = `${PROJECT}/file/f1199`;
	inspections.look(last);
	expect(inspections.of(last).file?.name).toBe("f1199");
	all = [file("a"), ...all];
	explorer.again();
	await settles();
	expect(inspections.of(last).isGone).toBeFalsy();
	all = all.filter(({ name }) => name !== "f1199").slice(0, 150);
	explorer.again();
	await settles();
	expect(inspections.of(last).isGone).toBe(true);
	ends();
});
