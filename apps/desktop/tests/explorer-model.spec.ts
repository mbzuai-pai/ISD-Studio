// What the sidebar keeps of a project (src/workspace/explorer/explorer.ts), where the order of answers and the time between them
// count: the service answers when the test says so, and the clock goes when the test says so. No page is loaded.
import { mock } from "node:test";
import { expect, test } from "@playwright/test";
import {
	type Mention,
	mentionsIn,
	wordsFor,
} from "../src/design-system/components/mentions";
import {
	Explorer,
	type ExplorerRoutes,
	type FolderItem,
	type FolderPage,
	type Heard,
	inRoot,
	type News,
	namesOf,
	orderOf,
	type Place,
} from "../src/workspace/explorer/explorer";
import { Inspections } from "../src/workspace/inspector/inspections";
import type {
	ListedArtifact,
	Listing,
	Revision,
} from "../src/workspace-protocol/types";

const PROJECT = "isd://6f1f6d3c-2f0b-4d0e-9a55-0b6f7a1c2d3e";
const fileRef = (path: string) => `${PROJECT}/file/${encodeURIComponent(path)}`;
const item = (name: string, more: Partial<FolderItem> = {}): FolderItem => ({
	name,
	ref: { uri: fileRef(name), label: name },
	kind: "file",
	size: 1,
	changed_at: "2027-01-02T08:00:00.000+00:00",
	viewer: null,
	hidden: false,
	artifact: null,
	...more,
});
const folder = (name: string) => item(name, { kind: "folder", size: null });
const artifact = (n: number, path: string): ListedArtifact => ({
	kind: "artifact",
	ref: { uri: `${PROJECT}/artifact/${n}?v=r${n}.aaaa`, label: null },
	state: "current",
	name: path.split("/").at(-1) ?? path,
	artifact_kind: "figure",
	experiment: { uri: `${PROJECT}/experiment/1`, label: null },
	storage: "project",
	path,
});

/** A service whose answers can be held, with what it was asked. */
function service() {
	const has = {
		rev: { dataset: 1, artifact: 1, folder: 1 },
		artifacts: [] as ListedArtifact[],
		folders: { "": [] } as Record<string, FolderItem[]>,
		isAway: false,
	};
	const asked: string[] = [];
	/** While this is a list, no answer is given by itself: each waits in it. */
	let held: (() => void)[] | undefined;
	let hears: ((heard: Heard) => void) | undefined;
	const followed: Place[] = [];
	const answers = <T>(what: string, answer: () => T) => {
		asked.push(what);
		const made = has.isAway ? undefined : answer();
		return new Promise<T>((done, fails) => {
			const gives = () =>
				made === undefined
					? fails(new Error("It does not answer"))
					: done(made);
			if (held) held.push(gives);
			else gives();
		});
	};
	const routes: ExplorerRoutes = {
		list: (_, { kind }) =>
			answers(kind, (): Listing => {
				const items = kind === "artifact" ? has.artifacts : [];
				return {
					lineage: "aaaa",
					rev: has.rev[kind],
					total: items.length,
					items: [...items],
					next: null,
				};
			}),
		folder: (_, { folder = "", after = "0", limit }) =>
			answers(`/${folder}`, (): FolderPage => {
				const all = has.folders[folder];
				if (!all) throw new Error("There is no such folder");
				const to = Number(after) + limit;
				return {
					lineage: "aaaa",
					rev: has.rev.folder,
					total: all.length,
					left_out: 0,
					items: all.slice(Number(after), to),
					next: to < all.length ? String(to) : null,
				};
			}),
		find: async () => ({ items: [], total: 0, whole: true }),
		follow: async (_, from, hear) => {
			if (has.isAway) throw new Error("It does not answer");
			followed.push(from);
			hears = hear;
			return () => {
				if (hears === hear) hears = undefined;
			};
		},
	};
	let rev = 100;
	return {
		has,
		routes,
		asked,
		followed,
		/** What was asked since the last time. */
		since: () => asked.splice(0),
		holds: () => {
			held = [];
			return held;
		},
		answersAgain: () => {
			held = undefined;
		},
		hears: (heard: Heard) => hears?.(heard),
		revision: (uris: string[], more: Partial<Revision> = {}) =>
			hears?.({
				event: "revision",
				revision: {
					rev: ++rev,
					lineage: "aaaa",
					time: "2027-01-02T09:00:00.000Z",
					actor: { kind: "agent" } as Revision["actor"],
					command: null,
					op: "files.changed",
					refs: uris.map((uri) => ({ uri, label: null })),
					more: 0,
					...more,
				},
			}),
	};
}
/** Whatever waits for an answer that has been given goes on. */
const settles = async () => {
	for (let n = 0; n < 50; n++) await Promise.resolve();
};
const passes = async (ms: number) => {
	// In steps: what was asked at one time has its answer before the next.
	for (let at = 0; at < ms; at += 10) {
		mock.timers.tick(10);
		await settles();
	}
};
const names = (explorer: Explorer, path = "") =>
	explorer.get().folders[path]?.items?.map(({ name }) => name);

// The runner would take the time of the tests' own clock for its own.
test.describe.configure({ timeout: 0 });
test.beforeEach(() => {
	mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
});
test.afterEach(() => mock.timers.reset());

/** A project that has been read, and the explorer that follows it. */
async function begins(folders: Record<string, FolderItem[]>, results = []) {
	const at = service();
	Object.assign(at.has, { folders, artifacts: results });
	const explorer = new Explorer(at.routes, 1, undefined);
	const ends = explorer.start();
	await settles();
	at.since();
	return { ...at, explorer, ends };
}

test("a path is written as the system of the project writes it", () => {
	expect(inRoot("a/b 1.csv", "/projects/utr")).toBe("/projects/utr/a/b 1.csv");
	expect(inRoot("a/b 1.csv", "D:\\utr")).toBe("D:\\utr\\a\\b 1.csv");
});

test("of two answers for one folder the later question counts, whichever comes last", async () => {
	const { explorer, has, holds } = await begins({
		"": [folder("a")],
		a: [item("one")],
	});
	const held = holds();
	explorer.toggle("a");
	explorer.toggle("a");
	has.folders.a = [item("one"), item("two")];
	explorer.toggle("a");
	expect(held).toHaveLength(2);
	held[1]();
	await settles();
	expect(names(explorer, "a")).toEqual(["one", "two"]);
	held[0]();
	await settles();
	expect(names(explorer, "a")).toEqual(["one", "two"]);
});

test("the changes are followed from the oldest of what was read", async () => {
	const at = service();
	at.has.rev = { dataset: 7, artifact: 5, folder: 9 };
	new Explorer(at.routes, 1, undefined).start();
	await settles();
	expect(at.followed).toEqual([{ after: 5, lineage: "aaaa" }]);
});

test("a service that is away is asked less and less often, and as at first once it has told something", async () => {
	const at = service();
	at.has.isAway = true;
	const explorer = new Explorer(at.routes, 1, undefined);
	explorer.start();
	await settles();
	const waited: number[] = [];
	for (let n = 0; n < 7; n++) {
		at.since();
		let ms = 0;
		for (; at.asked.length === 0 && ms < 60_000; ms += 500) await passes(500);
		waited.push(ms);
	}
	expect(waited).toEqual([1000, 2000, 4000, 8000, 16_000, 30_000, 30_000]);
	expect(explorer.get().failure).toBe("It does not answer");
	at.has.isAway = false;
	await passes(30_000);
	expect(at.followed).toHaveLength(1);
	expect(explorer.get().failure).toBeUndefined();
	at.revision([]);
	at.hears({ event: "closed" });
	await passes(1000);
	expect(at.followed).toHaveLength(2);
});

test("what somebody looks at is read again after an interruption, and when a change names it or may have", async () => {
	const { explorer, hears, revision } = await begins({ "": [] });
	let read = 0;
	explorer.watch(
		() => [`${PROJECT}/artifact/3`],
		() => read++,
	);
	revision([`${PROJECT}/artifact/4?v=r101.aaaa`]);
	expect(read).toBe(0);
	revision([`${PROJECT}/artifact/3?v=r102.aaaa`]);
	expect(read).toBe(1);
	revision([`${PROJECT}/artifact/4?v=r103.aaaa`], { more: 2 });
	expect(read).toBe(2);
	hears({ event: "closed" });
	await passes(1000);
	expect(read).toBe(3);
});

test("what changes together is read together, and no folder more than once a second", async () => {
	const { explorer, has, since, revision } = await begins({
		"": [folder("a"), folder("b")],
		a: [],
		b: [],
	});
	explorer.toggle("a");
	await settles();
	since();
	for (const name of ["one", "two", "three"]) {
		has.folders.a = [...has.folders.a, item(name)];
		revision([fileRef(`a/${name}`)]);
		await passes(40);
	}
	expect(since()).toEqual([]);
	await passes(300);
	// The folder above is read too, where a new folder would stand, and nothing of one that nobody has opened.
	expect(since().sort()).toEqual(["/", "/a"]);
	expect(names(explorer, "a")).toEqual(["one", "two", "three"]);
	revision([fileRef("a/one")]);
	await passes(200);
	expect(since()).toEqual([]);
	await passes(800);
	expect(since().sort()).toEqual(["/", "/a"]);
	revision([fileRef("a/one")], { more: 1 });
	await passes(1000);
	expect(since().sort()).toEqual(["/", "/a", "artifact", "dataset"]);
});

test("what the person does has no mark, and a name that is given is no change of what has it", async () => {
	const at = service();
	at.has.folders = { "": [item("fig.svg")] };
	at.has.artifacts = [artifact(1, "fig.svg")];
	const explorer = new Explorer(at.routes, 1, undefined);
	explorer.start();
	await settles();
	const person = { kind: "person" } as Revision["actor"];
	const one = `${PROJECT}/artifact/1?v=r101.aaaa`;
	at.revision([one], { op: "artifacts.update", actor: person });
	at.revision([fileRef("fig.svg")], { actor: person });
	at.revision([one], { op: "workspace.label" });
	await passes(2000);
	expect([...explorer.get().unseen]).toEqual([]);
	at.revision([one], { op: "artifacts.update" });
	expect([...explorer.get().unseen]).toEqual([
		[`${PROJECT}/artifact/1`, { word: "changed", byAgent: true }],
	]);
	at.revision([`${PROJECT}/artifact/2?v=r105.aaaa`], {
		op: "artifacts.register",
	});
	expect(explorer.get().unseen.get(`${PROJECT}/artifact/2`)).toEqual({
		word: "new",
		byAgent: true,
	});
});

test("what became of the project while nothing was heard of it is found by what it was before", async () => {
	const many = Array.from({ length: 300 }, (_, i) => item(`f${i}`));
	const at = service();
	at.has.folders = {
		"": [folder("long"), item("a"), item("b"), item("c")],
		long: many,
	};
	at.has.artifacts = [artifact(1, "b"), artifact(2, "elsewhere/d")];
	const explorer = new Explorer(at.routes, 1, undefined);
	explorer.start();
	explorer.toggle("long");
	await settles();
	expect(names(explorer, "long")).toHaveLength(200);
	const later = "2027-01-02T10:00:00.000+00:00";
	at.has.folders = {
		"": [
			folder("long"),
			item("a", { changed_at: later }),
			item("b"),
			item("e"),
		],
		// One is gone, so that the first of the next page comes into this one.
		long: many.slice(1),
	};
	at.has.artifacts = [
		artifact(1, "b"),
		{
			...artifact(3, "elsewhere/d"),
			ref: { uri: `${PROJECT}/artifact/2?v=r9.aaaa`, label: null },
		},
		artifact(4, "elsewhere/g"),
	];
	at.hears({ event: "closed" });
	await passes(1000);
	expect(Object.fromEntries(explorer.get().unseen)).toEqual({
		a: { word: "changed" },
		c: { word: "removed", after: "b" },
		e: { word: "new" },
		"elsewhere/d": { word: "changed" },
		"long/f0": { word: "removed" },
		[`${PROJECT}/artifact/4`]: { word: "new" },
	});
	expect(explorer.get().results?.map(({ name }) => name)).toEqual([
		"g",
		"d",
		"b",
	]);
});

test("what is new stays new until somebody looks, also in a folder that nobody has opened", async () => {
	const { explorer, has, revision } = await begins({
		"": [folder("a"), folder("b")],
		a: [],
		b: [],
	});
	explorer.toggle("a");
	await settles();
	const word = (path: string) => explorer.get().unseen.get(path)?.word;
	has.folders.a = [item("one")];
	for (let n = 0; n < 2; n++) {
		// What was not in an open folder is new; of a closed one the service has to say so.
		revision([fileRef("a/one")]);
		revision([fileRef("b/two")], {
			...(n === 0 && { created: [0] }),
		} as Partial<Revision>);
		await passes(1000);
		expect([word("a/one"), word("b/two")]).toEqual(["new", "new"]);
	}
	// Nobody has seen it come, and nobody misses it.
	revision([`${fileRef("a/one")}?v=absent`]);
	expect(word("a/one")).toBeUndefined();
	explorer.seen("b/two");
	revision([fileRef("b/two")]);
	expect(word("b/two")).toBe("changed");
});

test("of a folder that is gone nothing is kept", async () => {
	const { explorer, has, revision } = await begins({
		"": [folder("a")],
		a: [folder("b")],
		"a/b": [item("one")],
	});
	explorer.show("a/b/one");
	await settles();
	expect(names(explorer, "a/b")).toEqual(["one"]);
	has.folders = { "": [] };
	revision([`${fileRef("a/b/one")}?v=absent`]);
	await passes(1000);
	expect([...explorer.get().open]).toEqual([]);
	expect(Object.keys(explorer.get().folders)).toEqual([""]);
});

test("a press brings up to 10,000 more of a folder, and a change does not take them away", async () => {
	const all = Array.from({ length: 25_000 }, (_, i) => item(`f${i}`));
	const { explorer, revision } = await begins({ "": all });
	expect(names(explorer)).toHaveLength(200);
	await explorer.more("");
	expect(names(explorer)).toHaveLength(10_200);
	expect(explorer.get().folders[""].next).toBe("10200");
	revision([fileRef("f3")]);
	await passes(1000);
	expect(names(explorer)).toHaveLength(10_200);
	await explorer.more("");
	await explorer.more("");
	expect(names(explorer)).toHaveLength(25_000);
	expect(explorer.get().folders[""].next).toBeNull();
});

test("one search is out at a time, and of those that somebody typed meanwhile only the last follows", async () => {
	const at = service();
	const sought: string[] = [];
	const answers: (() => void)[] = [];
	at.routes.find = (_, words) => {
		sought.push(words);
		return new Promise((done) => {
			answers.push(() =>
				done({ items: [], total: sought.length, whole: true }),
			);
		});
	};
	const explorer = new Explorer(at.routes, 1, undefined);
	const finds = (words: string) =>
		explorer.find(words, 20).then(
			({ total }) => total,
			() => "left",
		);
	const all = [finds("u")];
	await settles();
	all.push(finds("ut"), finds("utr"));
	await settles();
	expect(sought).toEqual(["u"]);
	answers[0]();
	await settles();
	expect(sought).toEqual(["u", "utr"]);
	answers[1]();
	expect(await Promise.all(all)).toEqual([1, "left", 2]);
});

test("who wrote a file last is known until it is gone", async () => {
	const { explorer, revision } = await begins({ "": [item("one")] });
	revision([fileRef("one")]);
	expect(explorer.writerOf("one")).toMatchObject({
		actor: { kind: "agent" },
		op: "files.changed",
	});
	revision([`${fileRef("one")}?v=absent`], {
		actor: { kind: "studio" } as Revision["actor"],
	});
	expect(explorer.writerOf("one")).toBeUndefined();
});

test("a result is read again when its file goes or comes back, and not each time that it is written", async () => {
	const at = service();
	at.has.folders = { "": [item("fig.svg")] };
	at.has.artifacts = [artifact(1, "fig.svg")];
	const explorer = new Explorer(at.routes, 1, undefined);
	explorer.start();
	await settles();
	at.since();
	at.revision([fileRef("fig.svg")]);
	await passes(1000);
	expect(at.since()).toEqual(["/"]);
	at.has.folders = { "": [] };
	at.has.artifacts = [{ ...artifact(1, "fig.svg"), state: "missing" }];
	at.revision([`${fileRef("fig.svg")}?v=absent`]);
	await passes(1000);
	expect(at.since().sort()).toEqual(["/", "artifact"]);
	at.revision([fileRef("fig.svg")]);
	await passes(1000);
	expect(at.since().sort()).toEqual(["/", "artifact"]);
});

test("what an agent does is told gathered, a file and its result as one thing, and then it is quiet for a while", async () => {
	const at = service();
	at.has.folders = { "": [item("fig.svg"), item("notes.md")] };
	at.has.artifacts = [artifact(1, "fig.svg")];
	const explorer = new Explorer(at.routes, 1, undefined);
	explorer.start();
	await settles();
	const told: (readonly News[])[] = [];
	explorer.onNews((news) => told.push(news));
	at.revision([fileRef("fig.svg")]);
	at.revision([`${PROJECT}/artifact/1?v=r102.aaaa`], {
		op: "artifacts.update",
	});
	await passes(1000);
	at.revision([fileRef("notes.md")]);
	expect(told).toEqual([]);
	await passes(600);
	expect(told.map((news) => news.map(({ name }) => name))).toEqual([
		["fig.svg", "notes.md"],
	]);
	// One that comes just before something is told is not lost: it is told the next time.
	at.revision([fileRef("notes.md")]);
	await passes(28_000);
	expect(told).toHaveLength(1);
	at.revision([fileRef("fig.svg")]);
	await passes(3000);
	expect(told).toHaveLength(2);
	expect(told[1].map(({ name }) => name).sort()).toEqual([
		"fig.svg",
		"notes.md",
	]);
	// What the person does needs no telling.
	at.revision([fileRef("fig.svg")], {
		actor: { kind: "person" } as Revision["actor"],
	});
	await passes(60_000);
	expect(told).toHaveLength(2);
});

const person = { kind: "person" } as Revision["actor"];
const words = (explorer: Explorer) =>
	Object.fromEntries(
		[...explorer.get().unseen].map(([path, { word }]) => [path, word]),
	);

for (const list of ["Results", "Files"])
	test(`a result that somebody has looked at in ${list} is known in the other list too`, async () => {
		const { explorer, has, revision } = await begins({ "": [item("a")] });
		const result = artifact(1, "a");
		const uri = result.ref.uri.replace(/\?.*/, "");
		has.artifacts = [result];
		revision([uri, fileRef("a")]);
		await passes(1000);
		expect(Object.keys(words(explorer)).sort()).toEqual(["a", uri]);
		explorer.seen(list === "Results" ? uri : "a");
		expect(words(explorer)).toEqual({});
	});

test("what was removed and is there again is listed, whoever brought it back", async () => {
	const all = ["a", "b", "c", "d"].map((name) => item(name));
	const { explorer, has, hears, revision } = await begins({ "": all });
	has.folders[""] = [item("d")];
	revision(["a", "b", "c"].map((name) => `${fileRef(name)}?v=absent`));
	await passes(1000);
	expect(words(explorer)).toEqual({ a: "removed", b: "removed", c: "removed" });
	has.folders[""] = all.slice(0, 1).concat(all.slice(3));
	revision([fileRef("a")], { actor: person });
	await passes(1000);
	expect(words(explorer)).toEqual({ b: "removed", c: "removed" });
	// One that a long revision does not name, and one that came back while nothing was heard.
	has.folders[""] = [item("a"), item("b"), item("d")];
	revision([], { more: 1 });
	await passes(1000);
	expect(words(explorer)).toEqual({ b: "changed", c: "removed" });
	hears({ event: "closed" });
	has.folders[""] = all;
	await passes(1000);
	expect(words(explorer)).toEqual({ b: "changed", c: "changed" });
});

test("files that are made again are not listed as removed, also behind what was read of their folder", async () => {
	const all = Array.from({ length: 300 }, (_, i) => item(`f${1000 + i}`));
	const { explorer, has, revision } = await begins({ "": all });
	has.folders[""] = all.slice(0, 200);
	revision(all.slice(200).map(({ name }) => `${fileRef(name)}?v=absent`));
	await passes(1000);
	expect(Object.keys(words(explorer))).toHaveLength(100);
	has.folders[""] = all;
	revision(all.slice(200).map(({ name }) => fileRef(name)));
	await passes(1000);
	expect(Object.values(words(explorer))).not.toContain("removed");
});

test("what changes while a folder is read is told too, and a folder that answers slowly is listed all the same", async () => {
	const { explorer, has, routes, revision } = await begins({
		"": [item("f0")],
	});
	const { folder: answers } = routes;
	routes.folder = async (...asked) => {
		const answer = await answers(...asked);
		await new Promise<void>((done) => setTimeout(done, 1300));
		return answer;
	};
	for (let n = 1; n <= 20; n++) {
		has.folders[""] = [...has.folders[""], item(`f${n}`)];
		revision([fileRef(`f${n}`)]);
		await passes(500);
	}
	expect(names(explorer)?.length).toBeGreaterThan(15);
	await passes(4000);
	expect(Object.keys(words(explorer))).toHaveLength(20);
});

test("an agent that writes without a pause does not put off what is listed", async () => {
	const { explorer, has, revision } = await begins({ "": [] });
	for (let n = 1; n <= 30; n++) {
		has.folders[""] = [...has.folders[""], item(`f${n}`)];
		revision([fileRef(`f${n}`)]);
		await passes(100);
	}
	expect(names(explorer)?.length).toBeGreaterThan(15);
});

test("a press for the rest of a folder and a change of it do not take each other away", async () => {
	const all = Array.from({ length: 600 }, (_, i) => item(`f${1000 + i}`));
	const { explorer, has, holds, answersAgain, revision } = await begins({
		"": all,
	});
	// The change first, and the press while it is read.
	has.folders[""] = [item("a"), ...all];
	revision([fileRef("a")]);
	let held = holds();
	await passes(200);
	void explorer.more("");
	answersAgain();
	for (const gives of held) gives();
	await passes(3000);
	expect(names(explorer)).toHaveLength(601);
	expect(names(explorer)?.[0]).toBe("a");
	// And the other way round.
	const other = await begins({ "": all });
	held = other.holds();
	void other.explorer.more("");
	await settles();
	other.revision([fileRef("f1000")]);
	await passes(1000);
	other.answersAgain();
	for (const gives of held) gives();
	await passes(3000);
	expect(names(other.explorer)).toHaveLength(600);
	expect(words(other.explorer)).toEqual({ f1000: "changed" });
});

test("of more files than a revision names all have their word", async () => {
	const { explorer, has, revision } = await begins({ "": [item("a")] });
	const made = Array.from({ length: 150 }, (_, i) => item(`n${1000 + i}`));
	has.folders[""] = [item("a"), ...made];
	revision(
		made.slice(0, 100).map(({ name }) => fileRef(name)),
		{ more: 50 },
	);
	await passes(1000);
	expect(Object.values(words(explorer))).toEqual(Array(150).fill("new"));
});

test("what came and went before its folder was read has no row, and what somebody has seen is not marked for it again", async () => {
	const { explorer, has, hears, revision } = await begins({
		"": [item("a"), item("b")],
	});
	revision([fileRef("x.tmp")]);
	revision([`${fileRef("x.tmp")}?v=absent`]);
	await passes(1000);
	expect(words(explorer)).toEqual({});
	has.folders[""] = [item("a", { size: 2 }), item("b")];
	revision([fileRef("a")]);
	hears({ event: "closed" });
	await passes(1000);
	expect(words(explorer)).toEqual({ a: "changed" });
	explorer.seen("a");
	revision([fileRef("b")]);
	await passes(1000);
	expect(words(explorer)).toEqual({ b: "changed" });
});

test("results that do not come are said to be missing, and are not new once they come", async () => {
	const at = service();
	at.has.artifacts = [artifact(1, "a"), artifact(2, "b")];
	const { list } = at.routes;
	let isAway = true;
	at.routes.list = async (project, query) => {
		if (isAway && query.kind === "artifact") throw new Error("Not now");
		// The data come after that.
		await Promise.resolve();
		return list(project, query);
	};
	const explorer = new Explorer(at.routes, 1, undefined);
	explorer.start();
	await settles();
	expect(explorer.get().datasets).toEqual([]);
	expect(explorer.get().failure).toBe("Not now");
	isAway = false;
	explorer.again();
	await settles();
	expect(explorer.get().failure).toBeUndefined();
	expect(explorer.get().results).toHaveLength(2);
	expect(words(explorer)).toEqual({});
});

test("what somebody looks at is read once the service is there, also where it was away from the beginning", async () => {
	const at = service();
	at.has.isAway = true;
	const explorer = new Explorer(at.routes, 1, undefined);
	let read = 0;
	explorer.watch(
		() => [`${PROJECT}/artifact/3`],
		() => read++,
	);
	explorer.start();
	await settles();
	expect(read).toBe(0);
	at.has.isAway = false;
	await passes(1000);
	expect(read).toBe(1);
});

test("a hidden file that changes is not told where hidden files are not listed", async () => {
	const { explorer, revision } = await begins({
		"": [item(".log", { hidden: true }), item("a")],
	});
	const told: (readonly News[])[] = [];
	explorer.onNews((news) => told.push(news));
	revision([fileRef(".log"), fileRef("a"), fileRef("runs/.cache/x")]);
	await passes(3000);
	expect(told.map((news) => news.map(({ name }) => name))).toEqual([["a"]]);
});

test("results of one name are called by as much of their path as tells them apart", () => {
	const named = {
		...artifact(5, "runs/3/metrics.json"),
		ref: { uri: `${PROJECT}/artifact/5?v=r5.aaaa`, label: "Best run" },
	};
	expect(
		[
			...namesOf([
				artifact(1, "runs/1/out/metrics.json"),
				artifact(2, "runs/2/out/metrics.json"),
				artifact(3, "runs/2/loss.svg"),
				artifact(4, "metrics.json"),
				named,
			]),
		].map(([uri, name]) => [uri.at(-1), name]),
	).toEqual([
		["1", "1/out/metrics.json"],
		["2", "2/out/metrics.json"],
		["4", "metrics.json"],
		["3", "loss.svg"],
		["5", "Best run"],
	]);
});

test("of two lists of the results the later question counts, and a long list is read to its end", async () => {
	const { explorer, has, holds, routes, answersAgain } = await begins({
		"": [],
	});
	const held = holds();
	has.artifacts = [artifact(1, "a")];
	explorer.again();
	has.artifacts = [artifact(1, "a"), artifact(2, "b")];
	explorer.again();
	await settles();
	answersAgain();
	for (const gives of held.reverse()) gives();
	await passes(1000);
	expect(explorer.get().results?.map(({ name }) => name)).toEqual(["b", "a"]);
	const all = Array.from({ length: 2500 }, (_, i) => artifact(i, `f${i}`));
	routes.list = async (_, { kind, after = 0, limit }) => ({
		lineage: "aaaa",
		rev: 1,
		total: all.length,
		items: kind === "artifact" ? all.slice(after, after + limit) : [],
		next: kind === "artifact" && after + limit < 2500 ? after + limit : null,
	});
	explorer.again();
	await passes(1000);
	expect(explorer.get().results).toHaveLength(2500);
	expect(explorer.get().results?.[0].name).toBe("f2499");
});

test("names stand in the order of the service", () => {
	const sorted = [
		"Fig2.png",
		"fig2.png",
		"fig2_umap.png",
		"fig2_umap_labelled.png",
		"fig10.png",
		"fig010b.png",
		"plate1_rep9.csv",
		"plate1_rep10.csv",
		"Zebra.csv",
		"\u00e9lan.csv",
		"e\u0301lan2.csv",
	];
	expect(
		[...sorted].reverse().sort((a, b) => (orderOf(a) < orderOf(b) ? -1 : 1)),
	).toEqual([
		"\u00e9lan.csv",
		"e\u0301lan2.csv",
		"Fig2.png",
		"fig2.png",
		"fig2_umap.png",
		"fig2_umap_labelled.png",
		"fig10.png",
		"fig010b.png",
		"plate1_rep9.csv",
		"plate1_rep10.csv",
		"Zebra.csv",
	]);
});

test("a path that is longer than the service takes is looked for by its end", async () => {
	const { explorer, routes } = await begins({ "": [] });
	const sought: string[] = [];
	routes.find = async (_, words) => {
		sought.push(words);
		return { items: [], total: 0, whole: true };
	};
	const path = `${"runs/lr=1e-3/".repeat(20)}metrics.json`;
	await explorer.find(path, 20);
	await explorer.find("shape rep2", 20);
	expect(path.endsWith(sought[0])).toBe(true);
	expect(sought[0]).toMatch(/^\/(runs|lr=1e-3)\//);
	expect(sought[0].length).toBeLessThanOrEqual(200);
	expect(sought[0].length).toBeGreaterThan(180);
	expect(sought[1]).toBe("shape rep2");
});

test("what the search has found behind what was read of a folder is known as it was found", async () => {
	const all = Array.from({ length: 300 }, (_, i) => item(`f${1000 + i}`));
	const { explorer, has, revision } = await begins({ "": all });
	expect(explorer.fileAt("f1299")).toBeUndefined();
	explorer.show("f1299", item("f1299", { size: 77 }));
	expect(explorer.fileAt("f1299")?.size).toBe(77);
	expect(explorer.get().shows).toBe("f1299");
	// Whoever presses something else does not come to its row later.
	explorer.seen("f1000");
	expect(explorer.get().shows).toBeUndefined();
	// How large it is after a change nobody has said, and then it is gone.
	revision([fileRef("f1299")]);
	expect(explorer.fileAt("f1299")?.size).toBeNull();
	has.folders[""] = all.slice(0, 299);
	revision([`${fileRef("f1299")}?v=absent`]);
	expect(explorer.fileAt("f1299")).toBeUndefined();
	expect(explorer.isGone("f1299")).toBe(true);
});

test("once it has ended nothing is asked and nothing is heard", async () => {
	const at = service();
	let closed = 0;
	const { follow } = at.routes;
	at.routes.follow = async (...asked) => {
		const ends = await follow(...asked);
		return () => {
			closed++;
			ends();
		};
	};
	const explorer = new Explorer(at.routes, 1, undefined);
	const ends = explorer.start();
	await settles();
	// A second beginning closes the stream of the first one.
	explorer.again();
	await settles();
	expect(closed).toBe(1);
	at.revision([fileRef("a")]);
	at.since();
	ends();
	expect(closed).toBe(2);
	await passes(60_000);
	expect(at.since()).toEqual([]);
});

/** More than are read at once, in order. */
const many = (n = 600) =>
	Array.from({ length: n }, (_, i) => item(`f${1000 + i}`));

test("what lies behind what was read of a folder is changed and not new, and what comes before its end is new", async () => {
	const all = many();
	const { explorer, has, revision } = await begins({ "": all });
	has.folders[""] = [item("a"), ...all];
	revision([fileRef("a"), fileRef("f1500")]);
	await passes(1000);
	expect(words(explorer)).toEqual({ a: "new" });
	await Promise.all([explorer.more(""), passes(1000)]);
	expect(words(explorer)).toEqual({ a: "new", f1500: "changed" });
});

test("what somebody has found and opened is not marked for what was heard of it before", async () => {
	const all = many();
	const { explorer, revision } = await begins({ "": all });
	revision([fileRef("f1500")]);
	await passes(1000);
	explorer.seen("f1500");
	await Promise.all([explorer.more(""), passes(1000)]);
	expect(words(explorer)).toEqual({});
});

test("what was just removed stays so where somebody presses for the rest, and two presses are one", async () => {
	const all = many(25_000);
	const { explorer, has, revision } = await begins({ "": all });
	has.folders[""] = all.slice(1);
	revision([`${fileRef("f1000")}?v=absent`]);
	void explorer.more("");
	void explorer.more("");
	await passes(3000);
	expect(words(explorer)).toEqual({ f1000: "removed" });
	expect(names(explorer)).toHaveLength(10_200);
});

test("of a file that is looked at no size stands there that it may not have any more", async () => {
	const all = many();
	const { explorer, has, hears, revision } = await begins({ "": all });
	const size = (name: string) => explorer.fileAt(name)?.size;
	explorer.show("f1500", all[500]);
	expect([size("f1199"), size("f1500")]).toEqual([1, 1]);
	// Others push it behind what is read, and it is written then.
	has.folders[""] = [item("a"), ...all];
	revision([fileRef("a")]);
	await passes(1000);
	expect(size("f1199")).toBe(1);
	revision([fileRef("f1199")]);
	expect([size("f1199"), size("f1500")]).toEqual([null, 1]);
	// A long revision does not name all, and of an outage nobody tells.
	revision([], { more: 1 });
	expect(size("f1500")).toBeNull();
	explorer.show("f1500", all[500]);
	has.isAway = true;
	hears({ event: "closed" });
	await passes(2000);
	// What was known stays until the service is there again.
	expect(size("f1500")).toBe(1);
	has.isAway = false;
	await passes(5000);
	expect(size("f1500")).toBeNull();
});

test("a file of a long folder is gone where it was removed, whoever did it, and where the list has passed its place", async () => {
	const all = many();
	const { explorer, has, hears, revision } = await begins({ "": all });
	const without = (...gone: string[]) =>
		all.filter(({ name }) => !gone.includes(name));
	has.folders[""] = without("f1005");
	revision([`${fileRef("f1005")}?v=absent`], { actor: person });
	await passes(1000);
	expect(explorer.isGone("f1005")).toBe(true);
	// The row of one that an agent removed is pressed, and it is gone all the same.
	has.folders[""] = without("f1005", "f1500");
	revision([`${fileRef("f1500")}?v=absent`]);
	await passes(1000);
	explorer.seen("f1500");
	expect(explorer.isGone("f1500")).toBe(true);
	hears({ event: "closed" });
	has.folders[""] = without("f1006");
	await passes(1000);
	expect(["f1005", "f1006", "f1400"].map((at) => explorer.isGone(at))).toEqual([
		false,
		true,
		false,
	]);
	has.folders[""] = all;
	revision([fileRef("f1500")]);
	expect(explorer.isGone("f1500")).toBe(false);
});

test("the last thing that changes while a folder is read is listed and told, also where it is not named", async () => {
	const { explorer, has, holds, answersAgain, revision } = await begins({
		"": [item("a"), item("b")],
	});
	revision([fileRef("a")]);
	const held = holds();
	await passes(200);
	has.folders[""] = [item("a"), item("b", { size: 2 }), item("c")];
	revision([], { more: 1 });
	await passes(2000);
	answersAgain();
	for (const gives of held) gives();
	await passes(2000);
	expect(words(explorer)).toEqual({ a: "changed", b: "changed", c: "new" });
});

test("an answer from before a removal does not bring the file back", async () => {
	const { explorer, holds, answersAgain, revision } = await begins({
		"": [item("a"), item("b")],
	});
	revision([fileRef("b")]);
	const held = holds();
	await passes(200);
	revision([`${fileRef("a")}?v=absent`]);
	for (const gives of held) gives();
	await settles();
	expect(words(explorer)).toEqual({ a: "removed", b: "changed" });
	answersAgain();
});

test("who wrote a file before an outage is not told for what became of it meanwhile", async () => {
	const { explorer, has, hears, revision } = await begins({
		"": [item("a"), item("b")],
	});
	revision([fileRef("a"), fileRef("b")]);
	await passes(1000);
	has.folders[""] = [item("a", { size: 2 }), item("b")];
	hears({ event: "closed" });
	await passes(1000);
	expect(explorer.writerOf("a")).toBeUndefined();
	expect(explorer.writerOf("b")?.actor.kind).toBe("agent");
});

/** What a page or the inspector of a file is told. */
const inspects = (explorer: Explorer) =>
	new Inspections(
		{
			resource: () => new Promise(() => {}),
			versions: async () => ({ versions: [], more: 0 }),
		},
		1,
		explorer,
	);
/** A folder that goes on behind what is read of it, and is open. */
async function opensLong(n = 300) {
	const all = many(n);
	const at = await begins({ "": [folder("long")], long: all });
	at.explorer.toggle("long");
	await settles();
	at.since();
	return {
		...at,
		all,
		/** It has all but these from now on. */
		without: (...gone: string[]) => {
			at.has.folders.long = all.filter(({ name }) => !gone.includes(name));
		},
		removes: (...gone: string[]) =>
			at.revision(gone.map((name) => `${fileRef(`long/${name}`)}?v=absent`)),
		/** Somebody changes more than is named. */
		changesMore: () => at.revision([], { more: 300 }),
		/** How often the long folder was asked for. */
		asks: () => at.since().filter((what) => what === "/long").length,
	};
}

for (const how of ["a change that does not name it", "an outage"])
	test(`a removed file that is made again in ${how} is called removed no more, also behind what was read`, async () => {
		const at = await opensLong();
		const { explorer } = at;
		const inspections = inspects(explorer);
		const ref = fileRef("long/f1290");
		explorer.show("long/f1290", item("f1290", { size: 77 }));
		inspections.look(ref);
		at.without("f1290", "f1295");
		at.removes("f1290", "f1295");
		await passes(1000);
		expect(words(explorer)).toEqual({
			"long/f1290": "removed",
			"long/f1295": "removed",
		});
		expect(inspections.of(ref).isGone).toBe(true);
		at.without("f1295");
		at.has.folders.long = at.has.folders.long.map((one) =>
			one.name === "f1290" ? { ...one, size: 2 } : one,
		);
		if (how === "an outage") at.hears({ event: "closed" });
		else at.changesMore();
		await passes(4000);
		// The other one is still not there, and keeps its row.
		expect(words(explorer)).toEqual({
			"long/f1290": "changed",
			"long/f1295": "removed",
		});
		expect(inspections.of(ref)).toMatchObject({
			isGone: false,
			file: { size: 2 },
		});
		// Once it is known nothing more is asked.
		at.since();
		await passes(60_000);
		expect(at.since()).toEqual([]);
	});

test("what the search has found is there, and what goes after that is gone", async () => {
	const at = await opensLong();
	const { explorer, routes } = at;
	routes.find = async () => ({
		items: [{ ...item("f1290", { size: 77 }), folder: "long" }],
		total: 1,
		whole: true,
	});
	at.without("f1290");
	at.removes("f1290");
	await passes(1000);
	// Nobody has said that it is there again: the search finds it.
	at.has.folders.long = at.all;
	const [found] = (await explorer.find("f1290", 20)).items;
	explorer.show("long/f1290", found);
	expect(words(explorer)).toEqual({ "long/f1290": "changed" });
	expect(explorer.isGone("long/f1290")).toBe(false);
	expect(explorer.fileAt("long/f1290")?.size).toBe(77);
	// Another change does not take that back.
	at.revision([fileRef("other")]);
	await passes(1000);
	expect(explorer.isGone("long/f1290")).toBe(false);
	// And what was found before it went is no proof.
	await explorer.find("f1290", 20);
	at.removes("f1290");
	explorer.show("long/f1290", found);
	expect(words(explorer)).toEqual({ "long/f1290": "removed" });
	expect(explorer.isGone("long/f1290")).toBe(true);
	// Nor is its size what it was, where it was written since.
	await explorer.find("f1291", 20);
	at.revision([fileRef("long/f1291")]);
	explorer.show("long/f1291", item("f1291", { size: 77 }));
	expect(explorer.fileAt("long/f1291")?.size).toBeNull();
});

test("a removed file is looked for only while somebody can see that it is called so", async () => {
	const at = await opensLong();
	const { explorer } = at;
	at.without("f1290");
	at.removes("f1290");
	await passes(1000);
	explorer.toggle("long");
	at.has.folders.long = at.all;
	at.asks();
	at.changesMore();
	await passes(10_000);
	// The folder itself is kept as it is, and that is all.
	expect(at.asks()).toBe(1);
	expect(words(explorer)).toEqual({ "long/f1290": "removed" });
	explorer.toggle("long");
	await passes(1000);
	expect(at.asks()).toBe(2);
	expect(words(explorer)).toEqual({ "long/f1290": "changed" });
	// Whoever has it in front sees it too, where its folder is folded and its row was pressed.
	const inspections = inspects(explorer);
	const ref = fileRef("long/f1291");
	explorer.show("long/f1291", item("f1291", { size: 77 }));
	inspections.look(ref)();
	at.without("f1291");
	at.removes("f1291");
	await passes(5000);
	explorer.seen("long/f1291");
	explorer.toggle("long");
	at.has.folders.long = at.all;
	at.changesMore();
	await passes(5000);
	at.asks();
	expect(explorer.isGone("long/f1291")).toBe(true);
	const leaves = inspections.look(ref);
	expect(inspections.of(ref).isGone).toBe(true);
	await settles();
	expect(at.asks()).toBe(1);
	expect(inspections.of(ref)).toMatchObject({
		isGone: false,
		file: { size: 1 },
	});
	// And not once they have left it.
	at.without("f1291");
	at.removes("f1291");
	leaves();
	at.has.folders.long = at.all;
	at.changesMore();
	await passes(5000);
	expect(explorer.isGone("long/f1291")).toBe(true);
});

test("a removed file is not looked for in an open folder that lies in a folded one, nor where the list has its place", async () => {
	const all = many(300);
	const { explorer, has, revision, since } = await begins({
		"": [folder("a")],
		a: [folder("long")],
		"a/long": all,
	});
	explorer.toggle("a");
	explorer.toggle("a/long");
	await settles();
	const without = (...gone: string[]) =>
		all.filter(({ name }) => !gone.includes(name));
	has.folders["a/long"] = without("f1005", "f1290");
	revision(
		["f1005", "f1290"].map((at) => `${fileRef(`a/long/${at}`)}?v=absent`),
	);
	await passes(1000);
	since();
	explorer.toggle("a");
	revision([], { more: 1 });
	await passes(5000);
	expect(since().filter((what) => what === "/a/long")).toHaveLength(1);
	explorer.toggle("a");
	await passes(1000);
	expect(since()).toEqual(["/a", "/a/long"]);
	// Of the first one the list itself says that it is gone.
	has.folders["a/long"] = without("f1005");
	revision([fileRef("a/long/f1290")]);
	revision([], { more: 1 });
	await passes(5000);
	expect(since().filter((what) => what === "/a/long")).toHaveLength(1);
	expect(words(explorer)).toEqual({
		"a/long/f1005": "removed",
		"a/long/f1290": "changed",
	});
});

test("while the service is away no removed file is looked for, and its row stays", async () => {
	const at = await opensLong();
	const { explorer } = at;
	at.without("f1290");
	at.removes("f1290");
	await passes(1000);
	at.has.isAway = true;
	at.hears({ event: "closed" });
	// It is asked after 1, 2 and 4 s, and then after 8.
	await passes(8000);
	explorer.showHidden(true);
	await passes(6500);
	expect(words(explorer)).toEqual({ "long/f1290": "removed" });
	at.has.isAway = false;
	await passes(20_000);
	expect(words(explorer)).toEqual({ "long/f1290": "removed" });
});

test("a removed file that is hidden is looked for once somebody has hidden files listed", async () => {
	const hidden = item(".z", { hidden: true });
	const all = Array.from({ length: 300 }, (_, i) => item(`.f${1000 + i}`));
	const { explorer, has, revision, since } = await begins({
		"": [...all, hidden],
	});
	has.folders[""] = all;
	revision([`${fileRef(".z")}?v=absent`]);
	await passes(1000);
	has.folders[""] = [...all, hidden];
	revision([], { more: 1 });
	await passes(5000);
	expect(words(explorer)).toEqual({ ".z": "removed" });
	since();
	explorer.showHidden(true);
	await settles();
	expect(since()).toEqual(["/"]);
	expect(words(explorer)).toEqual({ ".z": "changed" });
});

test("however much is changed without a name, a removed file is looked for now and then, and as far as 20,000 files", async () => {
	const at = await opensLong(30_000);
	const { explorer, all } = at;
	const [near, far] = [all[2500].name, all[29_000].name];
	at.without(near, far);
	at.removes(near, far);
	await passes(1000);
	expect(Object.values(words(explorer))).toEqual(["removed", "removed"]);
	at.asks();
	at.changesMore();
	await passes(1000);
	// Once the folder, and then the rest.
	expect(at.asks()).toBe(21);
	// Of the one that lies further nobody can say that it is gone.
	expect(words(explorer)).toEqual({ [`long/${near}`]: "removed" });
	expect(explorer.isGone(`long/${far}`)).toBe(false);
	await passes(3000);
	at.asks();
	for (let n = 0; n < 60; n++) {
		at.changesMore();
		await passes(500);
	}
	// In 30 s the folder is read each second, and no more than each third time the rest, which ends where the file would be.
	expect(at.asks()).toBeLessThan(30 + 11 * 3 + 1);
	expect(words(explorer)).toEqual({ [`long/${near}`]: "removed" });
});

test("a folder that is listed slowly is looked through more seldom", async () => {
	const at = await opensLong(5000);
	const { explorer, all, routes } = at;
	const { name } = all[4500];
	at.without(name);
	at.removes(name);
	await passes(1000);
	const { folder: answers } = routes;
	let looks = 0;
	routes.folder = async (project, query) => {
		if (!query.after) return answers(project, query);
		if (query.after === "200") looks++;
		await new Promise((done) => setTimeout(done, 200));
		return answers(project, query);
	};
	for (let n = 0; n < 120; n++) {
		at.changesMore();
		await passes(500);
	}
	// Five pages of a fifth of a second each, and then ten times as long nothing.
	expect(looks).toBeGreaterThan(3);
	expect(looks).toBeLessThan(7);
	expect(words(explorer)).toEqual({ [`long/${name}`]: "removed" });
});

test("where the computer sleeps while a removed file is looked for, the next look is not put off for hours", async () => {
	const at = await opensLong();
	const { explorer, has, routes } = at;
	at.without("f1290");
	at.removes("f1290");
	await passes(1000);
	const { folder: answers } = routes;
	let sleeps = true;
	routes.folder = async (project, query) => {
		if (sleeps && query.after) {
			sleeps = false;
			mock.timers.setTime(Date.now() + 8 * 3_600_000);
		}
		return answers(project, query);
	};
	at.changesMore();
	await passes(1000);
	expect(sleeps).toBe(false);
	expect(words(explorer)).toEqual({ "long/f1290": "removed" });
	has.folders.long = at.all;
	at.changesMore();
	await passes(61_000);
	expect(words(explorer)).toEqual({ "long/f1290": "changed" });
});

test("where an agent writes into one folder without a pause, a removed file of another is looked for too", async () => {
	const at = await begins({
		"": [folder("a"), folder("b")],
		a: many(300),
		b: many(300),
	});
	const { explorer, has, revision } = at;
	explorer.toggle("a");
	explorer.toggle("b");
	await settles();
	const isOther = ({ name }: FolderItem) => name !== "f1290";
	has.folders.a = many(300).filter(isOther);
	has.folders.b = many(300).filter(isOther);
	revision(["a", "b"].map((one) => `${fileRef(`${one}/f1290`)}?v=absent`));
	await passes(1000);
	expect(words(explorer)).toEqual({
		"a/f1290": "removed",
		"b/f1290": "removed",
	});
	has.folders.b = many(300);
	for (let n = 0; n < 20; n++) {
		revision([fileRef("a/f1000")], { more: 300 });
		await passes(500);
	}
	expect(words(explorer)).toEqual({
		"a/f1000": "changed",
		"a/f1290": "removed",
		"b/f1290": "changed",
	});
});

test("what a change names and no list has is not called removed", async () => {
	const { explorer, revision } = await begins({ "": [item("notes.md")] });
	// `.gitignore` names “data/”, where an import has its copy. The other is of a folder that goes before it was listed.
	revision([`${PROJECT}/dataset/3`, fileRef("data/3-peaks.csv")], {
		op: "datasets.import",
	});
	revision([fileRef("runs/loss.csv")]);
	await passes(1000);
	expect(words(explorer)).toMatchObject({
		"data/3-peaks.csv": "changed",
		"runs/loss.csv": "changed",
	});
	revision([], { more: 300 });
	await passes(1000);
	const said = words(explorer);
	expect(said["data/3-peaks.csv"]).toBeUndefined();
	expect(said["runs/loss.csv"]).toBe("removed");
});

test("how large a found file is counts only until something changes that nobody names", async () => {
	for (const isChanged of [false, true]) {
		const at = await opensLong();
		at.routes.find = async () => ({
			items: [{ ...item("f1290"), folder: "long" }],
			total: 1,
			whole: true,
		});
		const { items } = await at.explorer.find("f1290", 20);
		if (isChanged) at.changesMore();
		at.explorer.show("long/f1290", items[0]);
		expect(at.explorer.fileAt("long/f1290")?.size).toBe(isChanged ? null : 1);
		at.ends();
	}
});

test("where a removed file cannot be looked for it is not called so for ever, and after an outage it is looked for again", async () => {
	const at = await opensLong();
	const { explorer, has, routes } = at;
	at.without("f1290");
	at.removes("f1290");
	await passes(1000);
	const { folder: answers } = routes;
	let isBroken = true;
	routes.folder = async (project, query) => {
		if (isBroken && query.after) throw new Error("Not now");
		return answers(project, query);
	};
	// The service goes in the middle of it.
	at.changesMore();
	await passes(500);
	has.isAway = true;
	at.hears({ event: "closed" });
	await passes(2000);
	expect(words(explorer)).toEqual({ "long/f1290": "removed" });
	isBroken = false;
	has.isAway = false;
	await passes(10_000);
	expect(words(explorer)).toEqual({ "long/f1290": "removed" });
	// It is there, and only this is never answered.
	isBroken = true;
	at.changesMore();
	await passes(10_000);
	expect(words(explorer)).toEqual({});
	expect(explorer.isGone("long/f1290")).toBe(false);
	at.since();
	await passes(60_000);
	expect(at.since()).toEqual([]);
});

test("what is heard while a removed file is looked for counts more than what was found", async () => {
	const at = await opensLong();
	const { explorer, has, routes } = at;
	at.without("f1290", "f1291");
	at.removes("f1290", "f1291");
	await passes(1000);
	const { folder: answers } = routes;
	const held: (() => void)[] = [];
	routes.folder = async (project, query) => {
		const answer = await answers(project, query);
		if (query.after) await new Promise<void>((done) => held.push(done));
		return answer;
	};
	has.folders.long = at.all;
	at.changesMore();
	await passes(500);
	expect(held).toHaveLength(1);
	// Both are there in the answer, and one goes once more before it comes.
	at.without("f1290");
	at.removes("f1290");
	held[0]();
	await passes(2000);
	expect(words(explorer)).toEqual({
		"long/f1290": "removed",
		"long/f1291": "changed",
	});
	expect(explorer.isGone("long/f1290")).toBe(true);
	// Nor does it take a row away that nobody could look for.
	routes.folder = async (project, query) => {
		if (!query.after) return answers(project, query);
		at.removes("f1290");
		throw new Error("Not now");
	};
	await passes(5000);
	at.changesMore();
	await passes(10_000);
	expect(words(explorer)["long/f1290"]).toBe("removed");
});

test("a row stays where its file was there again for a moment", async () => {
	const at = await opensLong();
	for (const name of ["f1100", "f1290"]) {
		at.without(name);
		at.removes(name);
		await passes(1500);
		at.revision([fileRef(`long/${name}`)]);
		at.removes(name);
		await passes(1500);
		expect(words(at.explorer)[`long/${name}`]).toBe("removed");
	}
});

test("an answer from before the person removed a file does not say that it is there", async () => {
	const at = await opensLong();
	const held = at.holds();
	at.revision([fileRef("long/f1000")]);
	await passes(200);
	at.without("f1005");
	at.revision([`${fileRef("long/f1005")}?v=absent`], { actor: person });
	expect(at.explorer.isGone("long/f1005")).toBe(true);
	for (const gives of held.splice(0)) gives();
	await settles();
	expect(names(at.explorer, "long")).toContain("f1005");
	expect(at.explorer.isGone("long/f1005")).toBe(true);
	at.answersAgain();
});

for (const how of ["a change that does not name them", "an outage"])
	test(`what has a word and goes in ${how} is removed, and what was new goes without one`, async () => {
		const { explorer, has, hears, revision } = await begins({
			"": [folder("a"), folder("b"), item("c")],
			a: [item("one"), item("two"), folder("deep")],
			"a/deep": [item("x")],
			b: [item("three")],
		});
		explorer.toggle("a");
		await settles();
		has.folders.a = [item("new"), ...has.folders.a];
		revision(["a/one", "a/two", "a/new", "a/deep/x", "b/three"].map(fileRef));
		await passes(1000);
		expect(words(explorer)).toEqual({
			"a/deep/x": "changed",
			"b/three": "changed",
			"a/new": "new",
			"a/one": "changed",
			"a/two": "changed",
		});
		// The person takes one away, which nobody has to be told.
		has.folders = { "": [folder("a"), folder("b")], a: [item("two")], b: [] };
		revision([`${fileRef("c")}?v=absent`], { actor: person });
		// Nor of what they write.
		has.folders[""].push(item("mine"));
		revision([fileRef("mine")], { actor: person });
		if (how === "an outage") hears({ event: "closed" });
		else revision([], { more: 5 });
		await passes(2000);
		expect(words(explorer)).toEqual({
			"a/deep/x": "removed",
			"b/three": "changed",
			"a/one": "removed",
			"a/two": "changed",
		});
		expect(explorer.get().unseen.get("a/one")).toEqual({
			word: "removed",
			after: "new",
		});
		expect(explorer.isGone("a/one")).toBe(true);
		// What is in a folder that nobody has read is found out when it is opened.
		explorer.toggle("b");
		await settles();
		expect(words(explorer)).toMatchObject({ "b/three": "removed" });
	});

test("what is heard while a folder is compared is told by the next answer", async () => {
	const { explorer, has, holds, answersAgain, revision } = await begins({
		"": [item("a"), item("b")],
	});
	revision([fileRef("a")]);
	await passes(1000);
	has.folders[""] = [item("b")];
	revision([], { more: 1 });
	const held = holds();
	await passes(1000);
	expect(held).toHaveLength(3);
	// Both are made after that answer.
	has.folders[""] = [item("a"), item("b"), item("c")];
	revision([fileRef("a"), fileRef("c")]);
	for (const gives of held.splice(0)) gives();
	await settles();
	expect(names(explorer)).toEqual(["b"]);
	expect(words(explorer)).toEqual({ a: "changed" });
	answersAgain();
	await passes(2000);
	expect(words(explorer)).toEqual({ a: "changed", c: "new" });
});

test("what goes while its folder is read for the first time is told, and what an agent wrote before the person did", async () => {
	const { explorer, has, holds, answersAgain, revision } = await begins({
		"": [folder("a")],
		a: [item("one"), item("two")],
	});
	const held = holds();
	explorer.toggle("a");
	await settles();
	revision([fileRef("a/one"), fileRef("a/two")]);
	has.folders.a = [item("two")];
	revision([`${fileRef("a/one")}?v=absent`]);
	revision([fileRef("a/two")], { actor: person });
	answersAgain();
	for (const gives of held.splice(0)) gives();
	await passes(2000);
	expect(words(explorer)).toEqual({ "a/one": "removed", "a/two": "changed" });
});

test("a folder that goes from a long one is not open any more, and what is said of its files is that they are removed", async () => {
	const { explorer, has, hears, revision } = await begins({
		"": [folder("zz"), ...many(300)],
		zz: [item("one")],
	});
	explorer.toggle("zz");
	await settles();
	const inspections = inspects(explorer);
	inspections.look(fileRef("zz/one"));
	inspections.look(fileRef("zz/deep/two"));
	revision([fileRef("zz/one")]);
	await passes(1000);
	expect(words(explorer)).toEqual({ "zz/one": "changed" });
	has.folders = { "": many(300) };
	hears({ event: "closed" });
	await passes(3000);
	expect(words(explorer)).toEqual({ "zz/one": "removed" });
	expect([...explorer.get().open]).toEqual([]);
	expect(Object.keys(explorer.get().folders)).toEqual([""]);
	expect(inspections.of(fileRef("zz/one")).isGone).toBe(true);
	// Also of one that is deeper, and that nobody has named.
	expect(explorer.isGone("zz/deep/two")).toBe(true);
});

test("what has a word and is gone behind what was read is removed once somebody asks for the rest", async () => {
	const at = await opensLong();
	const { explorer } = at;
	// The search has led there, and then it was written.
	at.removes("f1290");
	at.revision([fileRef("long/f1290")]);
	await passes(1000);
	expect(words(explorer)).toEqual({ "long/f1290": "changed" });
	at.without("f1290");
	at.changesMore();
	await passes(5000);
	await Promise.all([explorer.more("long"), passes(1000)]);
	expect(words(explorer)).toEqual({ "long/f1290": "removed" });
});

test("a result whose file is in no list is not called removed for that", async () => {
	const { explorer, has, hears } = await begins(
		{ "": [folder("a")], a: [item("one")] },
		[artifact(1, "a/left-out.npy"), artifact(2, "out/left-out.npy")] as never,
	);
	has.artifacts = [1, 2].map((n) => ({
		...has.artifacts[n - 1],
		ref: { uri: `${PROJECT}/artifact/${n}?v=r9.aaaa`, label: null },
	}));
	hears({ event: "closed" });
	await passes(2000);
	explorer.toggle("a");
	await settles();
	expect(words(explorer)).toEqual({
		"a/left-out.npy": "changed",
		"out/left-out.npy": "changed",
	});
});

for (const [by, opens] of [
	["somebody unfolds it", (one: Explorer) => one.toggle("a")],
	["the inspector asks for it", (one: Explorer) => one.fileAt("a/one")],
] as const)
	for (const isNamed of [true, false])
		test(`what changes while a folder is read for the first time, since ${by}, is listed${isNamed ? "" : ", also without a name"}`, async () => {
			const at = await begins({ "": [folder("a")], a: [item("one")] });
			const { explorer, has } = at;
			const held = at.holds();
			opens(explorer);
			await settles();
			has.folders.a = [item("one", { size: 9 }), item("two")];
			if (isNamed) at.revision([fileRef("a/two"), fileRef("a/one")]);
			else at.revision([], { more: 2 });
			await passes(300);
			at.answersAgain();
			for (const gives of held.splice(0)) gives();
			await passes(2000);
			expect(explorer.get().folders.a?.items?.map(({ size }) => size)).toEqual([
				9, 1,
			]);
			expect(words(explorer)).toEqual({ "a/one": "changed", "a/two": "new" });
			expect(at.since().filter((what) => what === "/a")).toHaveLength(2);
			await passes(60_000);
			expect(at.since()).toEqual([]);
		});

test("a folder that is read for the first time when the service goes is read again", async () => {
	const at = await begins({ "": [folder("a")], a: [item("one")] });
	const held = at.holds();
	at.explorer.fileAt("a/one");
	await settles();
	at.has.folders.a = [item("one", { size: 9 })];
	at.hears({ event: "closed" });
	await passes(1000);
	at.answersAgain();
	for (const gives of held.splice(0)) gives();
	await passes(2000);
	expect(at.explorer.fileAt("a/one")?.size).toBe(9);
});

test("a file in front is found again where its folder was gone", async () => {
	const at = await begins({ "": [folder("a")], a: [item("one")] });
	const { explorer, has } = at;
	const inspections = inspects(explorer);
	const ref = fileRef("a/one");
	inspections.look(ref);
	await settles();
	expect(inspections.of(ref).file?.size).toBe(1);
	has.folders = { "": [] };
	at.revision([`${ref}?v=absent`]);
	await passes(1000);
	at.since();
	// Nobody asks for a folder that is not there.
	at.revision([fileRef("b")]);
	await passes(5000);
	expect(at.since()).toEqual(["/"]);
	expect(inspections.of(ref).isGone).toBe(true);
	has.folders = { "": [folder("a")], a: [item("one", { size: 9 })] };
	at.hears({ event: "closed" });
	await passes(3000);
	expect(inspections.of(ref)).toMatchObject({
		isGone: false,
		file: { size: 9 },
	});
});

test("no size stands at a file that went and is there again, but its own", async () => {
	const at = await opensLong();
	const { explorer } = at;
	const inspections = inspects(explorer);
	const [listed, behind] = ["f1100", "f1290"].map((name) =>
		fileRef(`long/${name}`),
	);
	const sizes = () =>
		[listed, behind].map((ref) => inspections.of(ref).file?.size);
	explorer.show("long/f1290", item("f1290", { size: 77 }));
	inspections.look(listed);
	inspections.look(behind);
	expect(sizes()).toEqual([1, 77]);
	at.without("f1100", "f1290");
	at.removes("f1100", "f1290");
	await passes(1000);
	expect([listed, behind].map((ref) => inspections.of(ref).isGone)).toEqual([
		true,
		true,
	]);
	at.has.folders.long = at.all.map((one) => ({ ...one, size: 2 }));
	at.revision([listed, behind], { time: "2027-01-02T12:00:00.000Z" });
	await passes(1000);
	expect(sizes()).toEqual([2, null]);
	expect(inspections.of(behind)).toMatchObject({
		isGone: false,
		writer: { time: "2027-01-02T12:00:00.000Z" },
	});
});

test("a file that came and went in a long folder has no row, where it would have been among those that were read", async () => {
	const at = await opensLong();
	for (const name of ["a.tmp", "f1100.tmp"]) {
		at.revision([fileRef(`long/${name}`)]);
		await passes(50);
		at.removes(name);
		await passes(1500);
	}
	expect(words(at.explorer)).toEqual({});
	// Behind them nobody knows whether it was there before, but where that is said.
	at.revision([fileRef("long/z1.tmp")]);
	at.revision([fileRef("long/z2.tmp")], { created: [0] } as Partial<Revision>);
	at.revision([fileRef("long/z2.tmp")]);
	at.removes("z1.tmp", "z2.tmp");
	expect(words(at.explorer)).toEqual({ "long/z1.tmp": "removed" });
});

test("of what is written behind what was read only the last 10,000 files are remembered", async () => {
	const at = await opensLong(200);
	const { explorer, has } = at;
	const more = many(12_200).slice(200);
	has.folders.long = many(12_200);
	for (let n = 0; n < more.length; n += 200)
		at.revision(
			more.slice(n, n + 200).map(({ name }) => fileRef(`long/${name}`)),
		);
	await passes(2000);
	await explorer.more("long");
	await explorer.more("long");
	expect(names(explorer, "long")).toHaveLength(12_200);
	expect(explorer.get().unseen.size).toBe(10_000);
	expect(explorer.get().unseen.has(`long/${more.at(-1)?.name}`)).toBe(true);
});

test("each file that a row calls removed stays so, however many there are", async () => {
	const at = await opensLong(6000);
	const gone = at.all.slice(0, 5900).map(({ name }) => name);
	const held = at.holds();
	at.revision([fileRef("long/f1000")]);
	await passes(200);
	at.without(...gone);
	for (let n = 0; n < gone.length; n += 100)
		at.removes(...gone.slice(n, n + 100));
	// This answer is from before all of that.
	at.answersAgain();
	for (const gives of held.splice(0)) gives();
	await passes(2000);
	expect(Object.values(words(at.explorer))).toEqual(
		Array(5900).fill("removed"),
	);
	// And they are all found again.
	at.has.folders.long = at.all;
	at.changesMore();
	await passes(5000);
	expect(Object.values(words(at.explorer))).not.toContain("removed");
});

/** A result whose file lies outside of the project. */
const outside = (n: number, path: string): ListedArtifact => ({
	...artifact(n, path.replaceAll("\\", "/")),
	storage: "external",
	path,
});
const called = (all: readonly ListedArtifact[]) => [...namesOf(all).values()];

test("results outside of the project are told apart by as little of their path as does it", () => {
	expect(
		called([
			outside(1, "/disk/ada/scratch/run1/metrics.json"),
			outside(2, "/disk/ada/scratch/run2/metrics.json"),
			artifact(3, "results/run3/metrics.json"),
			outside(4, "/disk/eve/scratch/run4/out/metrics.json"),
			outside(5, "/disk/ada/scratch/run5/out/metrics.json"),
			outside(6, "/disk/ada/scratch/loss.svg"),
		]),
	).toEqual([
		"run1/metrics.json",
		"run2/metrics.json",
		"run3/metrics.json",
		"run4/out/metrics.json",
		"run5/out/metrics.json",
		"loss.svg",
	]);
	expect(
		called([
			outside(1, "D:\\scratch\\run1\\metrics.json"),
			outside(2, "D:\\scratch\\run2\\metrics.json"),
		]),
	).toEqual(["run1/metrics.json", "run2/metrics.json"]);
	// Elsewhere such a sign belongs to the name.
	expect(
		called([outside(1, "/data/x\\1/m.json"), outside(2, "/data/x\\2/m.json")]),
	).toEqual(["x\\1/m.json", "x\\2/m.json"]);
	// What has another name than its file is called so where that is enough.
	const report = (n: number) => ({
		...outside(n, `/data/report-${n}.html`),
		name: "Report",
	});
	expect(called([report(1)])).toEqual(["Report"]);
	expect(called([report(1), report(2)])).toEqual([
		"report-1.html",
		"report-2.html",
	]);
});

test("one file twice, or one that lies deep, makes no other name longer", () => {
	expect(
		called([
			outside(1, "/disk/ada/a/x/m.json"),
			outside(2, "/disk/ada/b/x/m.json"),
			outside(3, "/disk/ada/y/m.json"),
			outside(4, "/disk/ada/y/m.json"),
		]),
	).toEqual(["a/x/m.json", "b/x/m.json", "y/m.json", "y/m.json"]);
	expect(
		called([
			outside(1, "/disk/ada/y/m.json"),
			outside(2, "/disk/ada/y/m.json"),
		]),
	).toEqual(["m.json", "m.json"]);
	// The whole of one can be the end of another.
	expect(
		called([artifact(1, "scratch/m.json"), outside(2, "/scratch/m.json")]),
	).toEqual(["scratch/m.json", "/scratch/m.json"]);
	// What somebody has called like a file keeps that name, and the file gets more.
	expect(
		called([
			{
				...artifact(1, "x/other.csv"),
				ref: { uri: `${PROJECT}/artifact/1`, label: "hits.csv" },
			},
			artifact(2, "results/hits.csv"),
		]),
	).toEqual(["hits.csv", "results/hits.csv"]);
});

test("three results outside of the project are three things in one message", () => {
	const all = [1, 2, 3].map((n) => outside(n, `/scratch/run${n}/metrics.json`));
	const said: Mention[] = [];
	for (const [id, name] of namesOf(all)) {
		const one = { id, name, kind: "artifact" } as const;
		said.push({ ...one, words: wordsFor(one, said) });
	}
	expect(said.map(({ words }) => words)).toEqual([
		"@run1/metrics.json",
		"@run2/metrics.json",
		"@run3/metrics.json",
	]);
	const text = said.map(({ words }) => words).join(" and ");
	expect(mentionsIn(text, said).map(({ mention }) => mention.id)).toEqual(
		said.map(({ id }) => id),
	);
});

test("the names of a list are made once, and their work grows as the list does", async () => {
	const all = (n: number) =>
		Array.from({ length: n }, (_, i) =>
			artifact(i, `results/sweep/run${i}/metrics.json`),
		);
	/** How often the names of a path are put together. */
	const joins = (n: number) => {
		const { join } = Array.prototype;
		let count = 0;
		Array.prototype.join = function (...by) {
			count++;
			return join.apply(this, by);
		};
		try {
			namesOf(all(n));
		} finally {
			Array.prototype.join = join;
		}
		return count;
	};
	expect(joins(800)).toBeLessThan(2.5 * joins(400));
	expect(joins(400)).toBeLessThan(400 * 5);
	// And a row that asks for its name does not have them made again.
	let read = 0;
	const results = all(50).map((one) => ({
		...one,
		get name() {
			read++;
			return one.name;
		},
	}));
	const { explorer } = await begins({ "": [] }, results as never);
	const inspections = inspects(explorer);
	const refs = results.map(({ ref }) => ref.uri);
	expect(refs.map(inspections.nameIn).slice(0, 2)).toEqual([
		"run0/metrics.json",
		"run1/metrics.json",
	]);
	const once = read;
	expect(once).toBeLessThan(50 * 5);
	refs.map(inspections.nameIn);
	expect(read).toBe(once);
	expect(inspections.fileNameOf(refs[7])).toBe("metrics.json");
});

test("a long path finds the file that is meant, and not each one with the same end", async () => {
	const { explorer, routes } = await begins({ "": [] });
	const tail = `${"model=evo,lr=1e-3/".repeat(12)}metrics.json`;
	const sweeps = Array.from({ length: 30 }, (_, i) => `results/sweep_${i}`);
	const limits: number[] = [];
	routes.find = async (_, words, limit) => {
		limits.push(limit);
		const found = sweeps
			.map((sweep) => `${sweep}/${tail}`)
			.filter((path) => path.includes(words));
		return {
			items: found.slice(0, limit).map((path) => ({
				...item("metrics.json"),
				folder: path.slice(0, path.lastIndexOf("/")),
			})),
			total: found.length,
			whole: true,
		};
	};
	const { items, ...rest } = await explorer.find(`${sweeps[29]}/${tail}`, 20);
	expect(items.map(({ folder }) => folder.slice(0, 16))).toEqual([
		"results/sweep_29",
	]);
	expect(rest).toEqual({ total: 1, whole: true });
	// What fits in one question is asked as before.
	expect((await explorer.find("metrics", 20)).items).toHaveLength(20);
	expect(limits).toEqual([1000, 20]);
	// More with that end than the service gives: then nobody knows.
	sweeps.unshift(...Array.from({ length: 1000 }, (_, i) => `old/${i}`));
	expect(await explorer.find(`results/sweep_29/${tail}`, 20)).toMatchObject({
		total: 0,
		whole: false,
	});
});
