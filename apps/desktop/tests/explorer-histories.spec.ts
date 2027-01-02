// Histories of a made-up project that nobody has thought out: agents, other programs and the person write and remove files, folders are
// opened and folded, the service answers late and goes away. Once all is quiet, what the sidebar and the inspector say is held against
// what is there. Each history has a number, so that one that fails is the same the next time. No page is loaded.
import { mock } from "node:test";
import { expect, test } from "@playwright/test";
import {
	Explorer,
	type ExplorerRoutes,
	type FolderItem,
	type Heard,
	orderOf,
} from "../src/workspace/explorer/explorer";
import { Inspections } from "../src/workspace/inspector/inspections";
import type { Revision } from "../src/workspace-protocol/types";

const HISTORIES = 280;
const PROJECT = "isd://6f1f6d3c-2f0b-4d0e-9a55-0b6f7a1c2d3e";
const refOf = (path: string) => `${PROJECT}/file/${encodeURIComponent(path)}`;
const inFolder = (path: string) => path.split("/")[0];
const isLeftOut = (path: string) => path.startsWith("data/");
const timeOf = (n: number) =>
	new Date(1_600_000_000_000 + n * 1000).toISOString();

/** Numbers from 0 to 1 that look like chance, and are the same for the same beginning (mulberry32). */
function chances(seed: number) {
	let state = seed;
	return () => {
		state = (state + 0x6d2b79f5) | 0;
		let t = Math.imul(state ^ (state >>> 15), 1 | state);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}
const settles = async () => {
	for (let n = 0; n < 40; n++) await Promise.resolve();
};
const passes = async (ms: number, step = 20) => {
	for (let at = 0; at < ms; at += step) {
		mock.timers.tick(step);
		await settles();
	}
};

type Kind = {
	/** Of a longer change only three files are named. */
	isUnnamed?: boolean;
	/** The service goes away, and things change meanwhile. */
	hasOutages?: boolean;
};

/** What is wrong at the end of a history. */
async function faultsOf(seed: number, { isUnnamed, hasOutages }: Kind) {
	const chance = chances(seed);
	const upTo = (n: number) => Math.floor(chance() * n);

	// ---- What is there ----
	const files = new Map<string, { size: number; at: string }>();
	let written = 0;
	const puts = (path: string) =>
		files.set(path, { size: 100 + ++written, at: timeOf(written) });
	for (let i = 0; i < 260; i++) puts(`long/f${1000 + i}`);
	for (let i = 0; i < 8; i++) puts(`short/s${i}`);
	for (let i = 0; i < 4; i++) puts(`r${i}.txt`);
	const fromTheBeginning = new Set(files.keys());
	/** What a folder has, each with its place in the order. */
	const listOf = (folder: string) => {
		const over = folder ? `${folder}/` : "";
		const items = new Map<string, FolderItem>();
		for (const [path, { size, at }] of files) {
			// What `.gitignore` names is listed nowhere.
			if (!path.startsWith(over) || isLeftOut(path)) continue;
			const [name, deeper] = path.slice(over.length).split("/");
			const isFolder = deeper !== undefined;
			items.set(name, {
				name,
				ref: { uri: refOf(over + name), label: name },
				kind: isFolder ? "folder" : "file",
				size: isFolder ? null : size,
				changed_at: isFolder ? null : at,
				viewer: null,
				hidden: false,
				artifact: null,
			});
		}
		return [...items.values()]
			.map((item) => ({
				item,
				place: `${item.kind === "folder" ? 0 : 1}${orderOf(item.name)}`,
			}))
			.sort((a, b) => (a.place < b.place ? -1 : 1));
	};

	// ---- The service ----
	let rev = 10;
	let isAway = false;
	let asked = 0;
	let hears: ((heard: Heard) => void) | undefined;
	const revisions: Revision[] = [];
	/** Some answers are of the moment when they were asked for, and the others of when they come. */
	const answers = <Answer>(make: () => Answer) => {
		asked++;
		return new Promise<Answer>((done, fails) => {
			const early = chance() < 0.5 && !isAway ? make() : undefined;
			setTimeout(
				() => {
					if (isAway) return fails(new Error("It does not answer"));
					try {
						done(early ?? make());
					} catch (error) {
						fails(error);
					}
				},
				upTo(4) ? upTo(60) : upTo(1500),
			);
		});
	};
	const routes: ExplorerRoutes = {
		list: () =>
			answers(() => ({ lineage: "a", rev, total: 0, items: [], next: null })),
		folder: (_, { folder = "", after = "", limit }) =>
			answers(() => {
				const all = listOf(folder);
				if (folder && all.length === 0)
					throw new Error("There is no such folder");
				const rest = all.filter(({ place }) => place > after);
				const page = rest.slice(0, limit);
				return {
					lineage: "a",
					rev,
					total: all.length,
					left_out: 0,
					items: page.map(({ item }) => item),
					next: rest.length > page.length ? (page.at(-1)?.place ?? null) : null,
				};
			}),
		find: async () => ({ items: [], total: 0, whole: true }),
		follow: async (_, { after }, hear) => {
			if (isAway) throw new Error("It does not answer");
			hears = hear;
			const missed = revisions.filter((one) => one.rev > after);
			queueMicrotask(() => {
				for (const revision of missed) hear({ event: "revision", revision });
			});
			return () => {
				if (hears === hear) hears = undefined;
			};
		},
	};

	mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
	const explorer = new Explorer(routes, 1, undefined);
	const inspections = new Inspections(
		{
			resource: () => new Promise(() => {}),
			versions: async () => ({ versions: [], more: 0 }),
		},
		1,
		explorer,
	);
	const ends = explorer.start();
	await passes(1600);

	// ---- What happens ----
	/** What somebody else was heard to remove, and nobody has looked at or made again. */
	const missed = new Set<string>();
	/** What others than the person have touched: only that can have a word. */
	const touched = new Set<string>();
	const does = (
		kind: string,
		writes: string[],
		removes: string[],
		op = "files.changed",
	) => {
		rev++;
		for (const path of writes) {
			puts(path);
			missed.delete(path);
		}
		for (const path of removes) files.delete(path);
		if (kind !== "person")
			for (const path of [...writes, ...removes]) touched.add(path);
		const all = [
			...writes.map(refOf),
			...removes.map((path) => `${refOf(path)}?v=absent`),
		];
		const named = isUnnamed && all.length > 3 ? 3 : all.length;
		for (const path of removes.slice(0, Math.max(named - writes.length, 0)))
			if (
				kind !== "person" &&
				hears &&
				fromTheBeginning.has(path) &&
				explorer.get().unseen.get(path)?.word !== "new"
			)
				missed.add(path);
		const revision = {
			rev,
			lineage: "a",
			time: timeOf(rev),
			actor: { kind },
			command: null,
			op,
			refs: all.slice(0, named).map((uri) => ({ uri, label: null })),
			more: all.length - named,
		} as unknown as Revision;
		revisions.push(revision);
		hears?.({ event: "revision", revision });
	};
	const any = () => {
		const listed = [...files.keys()].filter((path) => !isLeftOut(path));
		return listed[upTo(listed.length)];
	};
	let front: string | undefined;
	let leaves: (() => void) | undefined;
	for (let step = 0; step < 28; step++) {
		const kind = ["person", "agent", "agent", "unknown"][upTo(4)];
		switch (upTo(11)) {
			case 0:
			case 1:
				does(kind, [any()], []);
				break;
			case 2: {
				const name = ["a", "f1100x", "z"][upTo(3)] + upTo(5);
				does(kind, [["long/", "short/", ""][upTo(3)] + name], []);
				break;
			}
			case 3:
				does(kind, [], [any()]);
				break;
			case 4: {
				const from = upTo(250);
				const those = [...files.keys()]
					.filter((path) => path.startsWith("long/"))
					.slice(from, from + 2 + upTo(8));
				does(kind, [], those);
				if (upTo(2)) break;
				await passes(upTo(3) * 400);
				does(kind, [...those].reverse(), []);
				break;
			}
			case 5:
				explorer.toggle(["long", "short"][upTo(2)]);
				break;
			case 6:
				void explorer.more("long");
				break;
			case 7:
				front = any();
				leaves?.();
				leaves = inspections.look(refOf(front));
				explorer.seen(front);
				missed.delete(front);
				break;
			case 8:
				if (!hasOutages) break;
				isAway = true;
				hears?.({ event: "closed" });
				hears = undefined;
				await passes(upTo(3) * 500);
				if (upTo(2)) does("agent", [], [any()]);
				if (upTo(2)) does("agent", [any()], []);
				isAway = false;
				explorer.again();
				break;
			case 9:
				// An import has its copy there, and its change names it.
				does("agent", [`data/${upTo(3)}-peaks.csv`], [], "datasets.import");
				break;
			default:
		}
		await passes(upTo(3) ? upTo(20) * 20 : upTo(100) * 20);
	}
	await passes(12_000, 100);
	const before = asked;
	await passes(30_000, 500);
	const faults: string[] = [];
	if (asked > before) faults.push("something is asked while nothing happens");

	// ---- What is said ----
	for (const folder of ["long", "short"])
		if (!explorer.get().open.has(folder)) explorer.toggle(folder);
	await passes(12_000, 100);
	const { unseen, folders } = explorer.get();
	const isListed = (path: string) =>
		!folders[inFolder(path)]?.next ||
		orderOf(path.slice(path.indexOf("/") + 1)) <=
			orderOf(folders[inFolder(path)].items?.at(-1)?.name ?? "");
	for (const [path, { word }] of unseen) {
		const isThere = files.has(path);
		if (word === "removed" && isThere)
			faults.push(`${path} is called removed, and is there`);
		// Behind what was read nobody looks for what may have gone unnamed.
		if (word !== "removed" && !isThere && isListed(path))
			faults.push(`${path} is called ${word}, and is gone`);
		if (!isUnnamed && !hasOutages && !touched.has(path))
			faults.push(`${path} has a word for what the person did`);
	}
	for (const path of missed)
		if (unseen.get(path)?.word !== "removed")
			faults.push(`${path} was removed, and nobody is told`);
	for (const [folder, { items = [], next }] of Object.entries(folders)) {
		const all = listOf(folder).map(({ item }) => item);
		if (folder && all.length === 0) continue;
		const isSo = items.every(
			({ name, size }, i) => all[i]?.name === name && all[i].size === size,
		);
		if (!isSo || (!next && items.length < all.length))
			faults.push(`the list of “${folder}” is not what is there`);
	}
	if (front) {
		const { file, isGone } = inspections.of(refOf(front));
		const there = files.get(front);
		if (isGone && there)
			faults.push(`${front} is in front and there, not gone`);
		if (!isGone && !there && file) faults.push(`${front} in front is gone`);
		if (there && file?.size && file.size !== there.size)
			faults.push(`${front} in front has an old size`);
	}
	leaves?.();
	ends();
	mock.timers.reset();
	return faults;
}

// The runner would take the time of the tests' own clock for its own.
test.describe.configure({ timeout: 0 });
for (const [how, kind] of [
	["each change is named", {}],
	["long changes are not named whole", { isUnnamed: true }],
	["the service goes away at times", { hasOutages: true }],
] as const)
	test(`what is said at the end of a history is so, where ${how}`, async () => {
		const wrong: Record<number, string[]> = {};
		for (let seed = 1; seed <= HISTORIES; seed++) {
			const faults = await faultsOf(seed, kind);
			if (faults.length > 0) wrong[seed] = faults;
		}
		expect(wrong).toEqual({});
	});
