// What the sidebar's Data, Results and Files list of one project, kept as it is by the stream of its changes. Of the folder only
// what somebody has opened is read, a page at a time. Nothing here draws.

import { readRef } from "@/workspace-protocol/refs";
import type {
	FileList,
	FoundFile,
	ListedArtifact,
	ListedDataset,
	ListedFile,
	Listing,
	Revision,
} from "@/workspace-protocol/types";
import { hasWords } from "../matching";

/** Which viewer shows a file, as the service tells it by the file's name. */
export type Viewer =
	| "table"
	| "text"
	| "document"
	| "figure"
	| "arrays"
	| "structure"
	| "sequences";
export type FolderItem = ListedFile;
export type FolderPage = Omit<FileList, "folder">;
/** Which of the files that a revision names were not there before it, by their places in `refs`. */
type Made = { created?: readonly number[] };
/** What comes of a project's changes: revisions, or that all has to be read again. */
export type Heard =
	| { event: "revision"; revision: Revision & Made }
	| { event: "reset" | "closed" };
export type Place = { after: number; lineage: string };

/** What the window asks of the service here. */
export type ExplorerRoutes = {
	list: (
		project: number,
		query: { kind: "dataset" | "artifact"; after?: number; limit: number },
	) => Promise<Listing>;
	folder: (
		project: number,
		query: { folder?: string; after?: string; limit: number },
	) => Promise<FolderPage>;
	/** Files whose path has each of these words, the best first. */
	find: (
		project: number,
		words: string,
		limit: number,
	) => Promise<{ items: FoundFile[]; total: number; whole: boolean }>;
	follow: (
		project: number,
		from: Place,
		hear: (heard: Heard) => void,
	) => Promise<() => unknown>;
};

/** What became of a file or a result since the window was opened, until somebody has looked at it. */
export type Unseen = {
	word: "new" | "changed" | "removed";
	/** Nothing, where nobody knows who it was. */
	byAgent?: boolean;
	/** Of what was removed: what stood before it in its folder. */
	after?: string;
};
/** What of a revision is told of one file, and when it was heard. */
type Heard1 = { byAgent: boolean; isNew?: boolean; nth: number };
export type News = Unseen & { name: string };
export type Folder = {
	/** Left out until they have come once. */
	items?: readonly FolderItem[];
	total: number;
	next: string | null;
	/** Why it could not be read the last time. */
	failure?: string;
};
/** Who changed a file last, as far as the window has heard, and when. */
export type Writer = Pick<Revision, "actor" | "op" | "time">;
export type ExplorerNow = {
	datasets?: readonly ListedDataset[];
	/** The newest first. */
	results?: readonly ListedArtifact[];
	/** Why one of the two could not be read. */
	failure?: string;
	/** What is in each folder that was opened, by its path; the project's own is "". */
	folders: Readonly<Record<string, Folder>>;
	/** The paths of those that are unfolded. */
	open: ReadonlySet<string>;
	/** A file by its path, and what was registered by its reference without a version. */
	unseen: ReadonlyMap<string, Unseen>;
	showsHidden: boolean;
	/** The path of a file that somebody has come to from elsewhere: its row comes into sight. */
	shows?: string;
};

const PAGE = 200;
/** The service looks for so many letters at a time. */
const WORDS = 200;
/**
 * As much as it takes of a long path, from the beginning of a name: the end tells it from the next one, and whatever has all of it
 * has that.
 */
const endOf = (words: string) =>
	words.length > WORDS
		? words
				.slice(-WORDS)
				.replace(/^[^/\s]+(?=[/\s])/, "")
				.trim()
		: words;
const LISTED = 1000;
/** What changes together is read together: an agent can write hundreds of files in a second. */
const GATHERS = 150;
/** And a folder is read again no sooner than this after the last time. */
const RESTS = 1000;
/** What is told aloud waits so long for more, in ms, and then is quiet for so long: an agent can write for an hour. */
const TELLS = 1500;
const QUIET = 30_000;
/** One press brings so many of a folder's entries at most. */
const MOST = 10_000;
/** Of so many files it is remembered who wrote them last, or that they are gone. */
const WRITERS = 5000;
/** Behind what was read of its folder a removed file is looked for with so many questions, and then none is asked for so long, in ms. */
const LOOKS = 20;
const LOOKS_REST = 3000;
/** Or for as many times as long as the service was at it, which for a large folder is seconds, but never longer than this: a computer can sleep in the middle of it. */
const LOOKS_PAUSE = 10;
const LOOKS_LONGEST = 60_000;
/** So long until the stream is opened again after it broke, and twice as long each time after that. */
const PAUSE = 1000;
const LONGEST_PAUSE = 30_000;

/** A reference without its version: what it is of stays the same. */
export const unpinned = (uri: string) => uri.replace(/\?.*$/, "");
export const pathOf = (folder: string, name: string) =>
	folder ? `${folder}/${name}` : name;
/** The whole path, as every other program takes it. */
export const inRoot = (path: string, root: string) =>
	root.includes("\\")
		? `${root}\\${path.replaceAll("/", "\\")}`
		: `${root}/${path}`;
const folderOf = (path: string) =>
	path.slice(0, Math.max(path.lastIndexOf("/"), 0));
const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const isIn = (folder: string, path: string) =>
	!folder || path.startsWith(`${folder}/`);
/** It, or a folder that it is in, is one that is listed only where somebody asks for hidden files. */
export const isHidden = (path: string) => /(?:^|\/)\./.test(path);
/** The path of a result's file, where it is one of the project's. */
export const pathOfResult = ({ storage, path }: ListedArtifact) =>
	storage === "project" && path ? path : undefined;
/** Made once of each list of the results: one that has changed is another list. */
function onceOf<Made>(make: (results: readonly ListedArtifact[]) => Made) {
	const all = new WeakMap<readonly ListedArtifact[], Made>();
	return (results: readonly ListedArtifact[] = []) => {
		const made = all.get(results) ?? make(results);
		all.set(results, made);
		return made;
	};
}
/** Each result by its reference. */
export const resultsByRef = onceOf(
	(results) => new Map(results.map((one) => [unpinned(one.ref.uri), one])),
);
/** The names of a path from its end: of a file outside of the project it is one of the disk, and can be one of Windows. */
const upwards = ({ storage, path, name }: ListedArtifact) =>
	path
		? path
				.split(storage === "project" || path.startsWith("/") ? "/" : /[\\/]/)
				.reverse()
		: [name];
/** How many names two paths have in common, from their ends. */
function inCommon(one: readonly string[], other: readonly string[] = []) {
	const at = one.findIndex((name, i) => name !== other[i]);
	return at < 0 ? one.length : at;
}
/**
 * What each result is called, by its reference: as somebody has named it, or as its file is, with as many of the folders over it as
 * tell it from the others of that name. Each run can have a "metrics.json".
 */
export const namesOf = onceOf((results): ReadonlyMap<string, string> => {
	const called = new Map<string, { uri: string; end: string }[]>();
	for (const one of results) {
		const name = one.ref.label ?? one.name;
		const those = called.get(name) ?? [];
		if (those.length === 0) called.set(name, those);
		those.push({
			uri: unpinned(one.ref.uri),
			// What somebody has named is called so and not otherwise.
			end: (one.name === name ? upwards(one) : [name]).join("\0"),
		});
	}
	const names = new Map<string, string>();
	for (const [name, those] of called) {
		// In this order each stands beside the one that has the most in common with it.
		const ends = [...new Set(those.map(({ end }) => end))]
			.sort()
			.map((end) => end.split("\0"));
		const byEnd = new Map(
			ends.map((end, i) => {
				const most = Math.max(
					inCommon(end, ends[i - 1]),
					inCommon(end, ends[i + 1]),
				);
				return [
					end.join("\0"),
					end
						.slice(0, most + 1)
						.reverse()
						.join("/"),
				];
			}),
		);
		for (const { uri, end } of those)
			names.set(uri, (ends.length > 1 && byEnd.get(end)) || name);
	}
	return names;
});
/** By this the names of a folder are in the order of the service: numbers by their value, letter case and accents only in a tie. */
export const orderOf = (name: string) =>
	`${name
		.normalize("NFD")
		.toLowerCase()
		.replace(/[\u0300-\u036f]+/g, "")
		.replace(/\d+/g, (all) => {
			const digits = all.replace(/^0+/, "");
			return `0${String(digits.length).padStart(6, "0")}${digits}`;
		})}\0${name}`;
/**
 * Whether what has this name can lie behind what was read of its folder: that goes on, and has not come to where the name would be.
 * Of other letters than these the order of the service is not known for certain.
 */
function isBehind(
	name: string,
	{ items, next }: Partial<Folder> = {},
	isFolder = false,
) {
	if (!items) return true;
	if (!next) return false;
	const last = items.at(-1);
	if (!last) return true;
	// The folders come first.
	if ((last.kind === "folder") !== isFolder) return !isFolder;
	const isPlain = /^[ -~]*$/.test(name + last.name);
	return !isPlain || orderOf(last.name) < orderOf(name);
}
/** The folders that a path is in, from the top. */
const foldersOf = (path: string) =>
	path
		.split("/")
		.slice(0, -1)
		.map((_, i, names) => names.slice(0, i + 1).join("/"));
/** The path that a reference to a file names, and whether it says that there is none any more. */
function fileOf(uri: string) {
	try {
		const { path, version } = readRef(uri);
		const [{ kind, id }] = path;
		return { kind, path: id, isGone: version === "absent" };
	} catch {
		return undefined;
	}
}

const rests = (ms: number) => new Promise((done) => setTimeout(done, ms));

type Kept = Pick<Storage, "getItem" | "setItem">;
const OPEN = "isd.explorer.v2:";
function webStorage(): Kept | undefined {
	try {
		return localStorage;
	} catch {
		// Storage can be blocked.
		return undefined;
	}
}

export class Explorer {
	readonly #routes: ExplorerRoutes;
	readonly #project: number;
	readonly #storage?: Kept;
	readonly #heard = new Set<() => void>();
	readonly #watched = new Set<{
		refs: () => readonly string[];
		changed: () => void;
	}>();
	#now: ExplorerNow;
	/** The number of the last time that something was asked, by what it was: only the last answer counts. */
	readonly #asked = new Map<string, number>();
	/** What has changed and was not read again yet. */
	readonly #stale = new Set<string>();
	/**
	 * How many changes were heard. An answer knows of those that were heard before it was asked for, and what was heard since counts
	 * more than it.
	 */
	#heardSoFar = 0;
	/** And at how many something changed last that nobody has named: what was known before that may not be so any more. */
	#unnamedAt = 0;
	/** At how many each folder was asked for, as it is listed now. */
	readonly #listedAt = new Map<string, number>();
	/** What is being read, by what it is. */
	readonly #reading = new Map<string, Promise<void>>();
	/** Until the stream is opened again. */
	#timer?: ReturnType<typeof setTimeout>;
	/** Until what has changed is read. */
	#refreshing?: ReturnType<typeof setTimeout>;
	#readAt = 0;
	#place?: Place;
	#stops?: () => unknown;
	/** Only the last time that all was read counts. */
	#round = 0;
	#hasBegun = false;
	#isOver = false;
	#pause = PAUSE;

	constructor(
		routes: ExplorerRoutes,
		project: number,
		storage: Kept | undefined = webStorage(),
	) {
		this.#routes = routes;
		this.#project = project;
		this.#storage = storage;
		const { open = [], hidden = false } = this.#kept();
		this.#now = {
			folders: {},
			open: new Set(open),
			unseen: new Map(),
			showsHidden: hidden,
		};
	}

	get = () => this.#now;
	/** A file as its folder has it, which is read where it was not and is kept as it is from then on. */
	fileAt(path: string) {
		const folder = folderOf(path);
		// Not where a folder above says that this one is gone.
		if (!this.#isRead(folder) && !this.#isMissing(folder, true))
			void this.#reads(folder);
		const found = this.#find(path);
		if (found && !this.#met.has(path))
			this.#meets(path, found, this.#listedAt.get(folder));
		if (this.#gone.has(path)) return undefined;
		const goesOn = !!this.#now.folders[folder]?.next;
		return found ?? (goesOn ? this.#met.get(path) : undefined);
	}
	/** It is listed, or will be in a moment. */
	#isRead = (folder: string) =>
		!!this.#now.folders[folder] || this.#reading.has(`/${folder}`);
	/**
	 * What somebody looks at or has looked at, as the service had it last: others that come before it can push it behind what was read
	 * of its folder.
	 */
	readonly #met = new Map<string, FolderItem>();
	#meets(path: string, item: FolderItem, asked = 0) {
		const since = this.#writers.get(path)?.nth ?? 0;
		this.#met.set(path, item);
		if (Math.max(since, this.#unnamedAt) > asked) this.#forgets(path);
	}
	/** How large these are now nobody has said, or of all of them. */
	#forgets(...paths: readonly string[]) {
		for (const path of paths) {
			const met = this.#met.get(path);
			if (met) this.#met.set(path, { ...met, size: null, changed_at: null });
		}
	}
	/** What was removed, until it is there again, and at how many changes that was known. */
	readonly #gone = new Map<string, number>();
	#find(path: string) {
		const name = nameOf(path);
		return this.#now.folders[folderOf(path)]?.items?.find(
			(one) => one.name === name,
		);
	}
	/** Its folder is listed as far as to where it would be, and has it not, or is itself not there. */
	#isMissing(path: string, isFolder = false): boolean {
		const folder = folderOf(path);
		const listed = this.#now.folders[folder];
		if (!listed?.items) return !!folder && this.#isMissing(folder, true);
		return !this.#find(path) && !isBehind(nameOf(path), listed, isFolder);
	}
	writerOf = (path: string) => this.#writers.get(path);
	/** Whether a file that was listed is there no more: where its folder goes on behind what was read of it, it may be there. */
	isGone = (path: string) => this.#gone.has(path) || this.#isMissing(path);
	/** What somebody has in front. */
	readonly #inFront = new Set<{ path: string }>();
	/** Says when something can have become of a file that somebody has in front, until what comes back is called. */
	looksAt(path: string, changed: () => void) {
		const one = { path };
		this.#inFront.add(one);
		const ends = this.subscribe(changed);
		void this.#looks();
		return () => {
			this.#inFront.delete(one);
			ends();
		};
	}
	/** Says when a change of the project names one of these, or when it is not known what it names. */
	watch(refs: () => readonly string[], changed: () => void) {
		const one = { refs, changed };
		this.#watched.add(one);
		return () => {
			this.#watched.delete(one);
		};
	}
	/** The search that the service is at: it goes through the folder for it, and nothing stops it. */
	#finding?: Promise<unknown>;
	#sought = 0;
	/** At how many changes was asked for what it has found. */
	#foundAt?: number;
	/** One at a time, and of those that came meanwhile only the last. */
	find = async (words: string, limit: number) => {
		const nth = ++this.#sought;
		await this.#finding?.catch(() => {});
		if (nth !== this.#sought) throw new Error("Something else is looked for");
		const asked = this.#heardSoFar;
		const end = endOf(words);
		const isCut = end !== words;
		const finds = this.#routes.find(this.#project, end, isCut ? LISTED : limit);
		this.#finding = finds;
		const found = await finds;
		this.#foundAt = asked;
		if (!isCut) return found;
		// Others can have the same end.
		const items = found.items.filter(({ folder, name }) =>
			hasWords(pathOf(folder, name), words),
		);
		return {
			items: items.slice(0, limit),
			total: items.length,
			whole: found.whole && found.items.length === found.total,
		};
	};
	subscribe = (hear: () => void) => {
		this.#heard.add(hear);
		return () => {
			this.#heard.delete(hear);
		};
	};
	#set(change: Partial<ExplorerNow>) {
		this.#now = { ...this.#now, ...change };
		for (const hear of this.#heard) hear();
	}

	/** Read all that is shown, and hear of every change after that. Returns what ends it. */
	start = () => {
		this.#isOver = false;
		void this.#begins();
		return () => {
			this.#isOver = true;
			clearTimeout(this.#telling);
			this.#telling = undefined;
			this.#ends();
		};
	};
	#ends() {
		clearTimeout(this.#timer);
		clearTimeout(this.#refreshing);
		this.#refreshing = undefined;
		this.#stops?.();
		this.#stops = undefined;
	}
	async #begins() {
		this.#ends();
		const round = ++this.#round;
		const isLast = () => round === this.#round && !this.#isOver;
		// What became of the project while nothing was heard of it is found by what it was before.
		const compares = this.#hasBegun;
		if (compares) this.#unnamedAt = ++this.#heardSoFar;
		this.#place = undefined;
		// All of it is read now.
		this.#stale.clear();
		const folders = new Set(["", ...this.#now.open, ...this.#folders()]);
		await Promise.all([
			this.#lists("dataset"),
			this.#lists("artifact", compares),
			...[...folders].map((path) => this.#reads(path)),
		]);
		if (!isLast()) return;
		if (this.#place) {
			// Also where nothing could be read the first time.
			if (round > 1) for (const { changed } of [...this.#watched]) changed();
			this.#hasBegun = true;
		}
		await this.#follows(isLast);
	}
	/** From the oldest of what was read: what has changed since is read once more, and nothing is missed. */
	#knows({ rev, lineage }: { rev: number; lineage: string }) {
		if (!this.#place || rev < this.#place.after)
			this.#place = { after: rev, lineage };
	}
	async #follows(isLast: () => boolean) {
		const again = () => {
			if (!isLast()) return;
			clearTimeout(this.#timer);
			this.#timer = setTimeout(() => void this.#begins(), this.#pause);
			this.#pause = Math.min(this.#pause * 2, LONGEST_PAUSE);
		};
		// Nothing could be read: the service is away, and there is no place to go on from.
		if (!this.#place) return again();
		try {
			const stops = await this.#routes.follow(
				this.#project,
				this.#place,
				(heard) => {
					if (!isLast()) return;
					if (heard.event !== "revision") return again();
					this.#pause = PAUSE;
					this.#hears(heard.revision);
				},
			);
			if (!isLast()) return void stops();
			this.#stops = stops;
		} catch {
			again();
		}
	}

	// ---- What the service has ----
	/** The folders that are listed, and those that are read for the first time. */
	#folders = () => [
		...new Set([
			...Object.keys(this.#now.folders),
			...[...this.#reading.keys()]
				.filter((what) => what.startsWith("/"))
				.map((what) => what.slice(1)),
		]),
	];
	#nth(what: string) {
		const nth = (this.#asked.get(what) ?? 0) + 1;
		this.#asked.set(what, nth);
		return () => nth === this.#asked.get(what) && !this.#isOver;
	}
	/** Why each of the two lists could not be read. */
	readonly #failed = new Map<string, string>();
	#says(kind: string, why?: string) {
		if (why === undefined) this.#failed.delete(kind);
		else this.#failed.set(kind, why);
		return { failure: [...this.#failed.values()][0] };
	}
	async #listsNow(kind: "dataset" | "artifact", compares = false) {
		const isLast = this.#nth(kind);
		const all: Listing["items"] = [];
		try {
			for (let after: number | undefined; ; ) {
				const page = await this.#routes.list(this.#project, {
					kind,
					after,
					limit: LISTED,
				});
				if (!isLast()) return;
				if (after === undefined) this.#knows(page);
				all.push(...page.items);
				if (page.next === null) break;
				after = page.next;
			}
			if (kind === "dataset")
				return this.#set({
					datasets: all.filter((one) => one.kind === "dataset"),
					...this.#says(kind),
				});
			const results = all.filter((one) => one.kind === "artifact").reverse();
			if (compares) this.#comparesResults(results);
			this.#set({ results, ...this.#says(kind) });
		} catch (error) {
			if (isLast()) this.#set(this.#says(kind, (error as Error).message));
		}
	}
	/** What has changed while something was read is read after that, and does not take its answer away. */
	#inTurn(what: string, reads: Promise<void>) {
		const done = reads.finally(() => {
			if (this.#reading.get(what) !== done) return;
			this.#reading.delete(what);
			if (this.#stale.has(what) && !this.#isOver) this.#plans();
		});
		this.#reading.set(what, done);
		return done;
	}
	#lists = (kind: "dataset" | "artifact", compares?: boolean) =>
		this.#inTurn(kind, this.#listsNow(kind, compares));
	#reads = (path: string) => this.#inTurn(`/${path}`, this.#readsNow(path));
	/**
	 * A folder from its beginning, as far as it was read before. Of what somebody was heard to change in it the word is known then;
	 * where not all was heard, it is compared with what was there.
	 */
	async #readsNow(path: string) {
		const isLast = this.#nth(`/${path}`);
		const asked = this.#heardSoFar;
		const had = this.#now.folders[path];
		const wanted = Math.max(had?.items?.length ?? 0, PAGE);
		const items: FolderItem[] = [];
		try {
			for (let after: string | undefined; ; ) {
				const page = await this.#routes.folder(this.#project, {
					folder: path || undefined,
					after,
					limit: Math.min(wanted - items.length, LISTED),
				});
				if (!isLast()) return;
				if (after === undefined) this.#knows(page);
				items.push(...page.items);
				if (page.next !== null && items.length < wanted) {
					after = page.next;
					continue;
				}
				const folder = { items, total: page.total, next: page.next };
				const isPartTold = (this.#listedAt.get(path) ?? 0) < this.#unnamedAt;
				// What lies behind what is read can have changed meanwhile.
				if (isPartTold)
					this.#forgets(
						...[...this.#met.keys()].filter((one) => folderOf(one) === path),
					);
				this.#finds(path, items, asked);
				this.#marks(path, had, items);
				if (isPartTold) {
					this.#compares(path, had, items);
					this.#misses(path, had, folder, asked);
				}
				this.#listedAt.set(path, asked);
				this.#setFolder(path, folder);
				void this.#looks();
				return;
			}
		} catch (error) {
			if (isLast())
				this.#setFolder(path, {
					...(had ?? { total: 0, next: null }),
					failure: (error as Error).message,
				});
		}
	}
	#setFolder(path: string, folder: Folder) {
		const folders = { ...this.#now.folders, [path]: folder };
		const open = new Set(this.#now.open);
		// A folder that is not there any more is not open either, and nothing of it is kept.
		if (!folder.failure)
			for (const one of [...open, ...Object.keys(folders)]) {
				if (!one || !isIn(path, one)) continue;
				const [name] = one.slice(path ? path.length + 1 : 0).split("/");
				if (folder.items?.some((item) => item.name === name)) continue;
				if (isBehind(name, folder, true)) continue;
				open.delete(one);
				delete folders[one];
			}
		this.#set({ folders, open });
	}
	/** The rest of a folder. */
	more = (path: string) => {
		const asks = async () => {
			// What is being read of it comes first: the rest goes on from there.
			for (const what = `/${path}`; this.#reading.has(what); )
				await this.#reading.get(what);
			await this.#inTurn(`/${path}`, this.#readsOn(path));
		};
		// Whoever presses twice wants it once.
		const rest =
			this.#rests.get(path) ?? asks().finally(() => this.#rests.delete(path));
		this.#rests.set(path, rest);
		return rest;
	};
	/** Of which folders the rest is asked for. */
	readonly #rests = new Map<string, Promise<void>>();
	async #readsOn(path: string) {
		const had = this.#now.folders[path];
		if (!had?.next) return;
		const isLast = this.#nth(`/${path}`);
		const asked = this.#heardSoFar;
		const items = [...(had.items ?? [])];
		const most = items.length + MOST;
		try {
			for (let after = had.next; ; ) {
				const page = await this.#routes.folder(this.#project, {
					folder: path || undefined,
					after,
					limit: LISTED,
				});
				if (!isLast()) return;
				items.push(...page.items);
				const { total, next } = page;
				if (next !== null && items.length < most) {
					after = next;
					continue;
				}
				// Of those before nothing newer is known.
				const rest = items.slice(had.items?.length);
				const folder = { items, total, next };
				this.#finds(path, rest, asked);
				this.#marks(path, had, rest);
				if (this.#unnamedAt > 0) this.#misses(path, had, folder, asked);
				return this.#setFolder(path, folder);
			}
		} catch (error) {
			if (isLast())
				this.#setFolder(path, { ...had, failure: (error as Error).message });
		}
	}
	again = () => {
		this.#pause = PAUSE;
		void this.#begins();
	};
	#isLooking = false;
	/** The folder that was looked through last. */
	#looked = "";
	/**
	 * Looks for the removed files that may be there again: one folder after the other and with a rest between them, for somebody can
	 * change thousands of files each second and name a few.
	 */
	async #looks() {
		if (this.#isLooking) return;
		this.#isLooking = true;
		for (;;) {
			// While the service is away nothing is looked for.
			const all = this.#isOver || !this.#place ? [] : this.#doubted();
			if (all.length === 0) break;
			// In turn: one that an agent writes into is in doubt again each time.
			const folders = [...new Set(all.map(folderOf))];
			const at = folders.indexOf(this.#looked) + 1;
			const folder = folders[at % folders.length];
			this.#looked = folder;
			const names = all.filter((path) => folderOf(path) === folder).map(nameOf);
			const took = await this.#looksFor(folder, new Set(names));
			await rests(
				Math.min(Math.max(LOOKS_REST, LOOKS_PAUSE * took), LOOKS_LONGEST),
			);
		}
		this.#isLooking = false;
	}
	/**
	 * What was removed and may be there again, since something has changed that nobody has named: behind what is listed of its folder,
	 * and where somebody sees that it is called so.
	 */
	#doubted() {
		const { unseen, folders, open, showsHidden } = this.#now;
		const isShown = (path: string) =>
			unseen.get(path)?.word === "removed" &&
			(showsHidden || !isHidden(path)) &&
			foldersOf(path).every((one) => open.has(one));
		return [...this.#gone].flatMap(([path, nth]) => {
			const folder = folderOf(path);
			return nth < this.#unnamedAt &&
				folders[folder]?.next &&
				isBehind(nameOf(path), folders[folder]) &&
				(isShown(path) || [...this.#inFront].some((one) => one.path === path))
				? [path]
				: [];
		});
	}
	/** Goes through the rest of a folder until it has come to where each of these would be, and says how long the service was at it. */
	async #looksFor(folder: string, names: Set<string>) {
		const began = Date.now();
		let took = 0;
		const asked = this.#heardSoFar;
		const found: FolderItem[] = [];
		const passed: string[] = [];
		try {
			let after = this.#now.folders[folder]?.next;
			for (let n = 0; after && names.size > 0 && n < LOOKS; n++) {
				const page = await this.#routes.folder(this.#project, {
					folder: folder || undefined,
					after,
					limit: LISTED,
				});
				if (this.#isOver) return 0;
				for (const item of page.items)
					if (item.kind !== "folder" && names.delete(item.name))
						found.push(item);
				for (const name of names)
					if (!isBehind(name, page) && names.delete(name)) passed.push(name);
				after = page.next;
			}
			took = Date.now() - began;
		} catch {
			// Where the service is away all is read anew before long, and then this is looked for once more.
			await rests(LOOKS_REST);
			if (this.#unnamedAt > asked) return 0;
		}
		this.#finds(folder, found, asked);
		const isOld = (path: string) =>
			(this.#gone.get(path) ?? asked + 1) <= asked;
		for (const path of passed.map((name) => pathOf(folder, name)))
			if (isOld(path)) this.#gone.set(path, asked);
		// Of the others nobody can say that they are gone.
		const unseen = new Map(this.#now.unseen);
		for (const path of [...names].map((name) => pathOf(folder, name)))
			if (isOld(path) && this.#gone.delete(path)) unseen.delete(path);
		this.#set({ unseen });
		return took;
	}

	// ---- What changes ----
	readonly #writers = new Map<string, Writer & { nth: number }>();
	/** What somebody else has changed, until its folder has been read after that. */
	readonly #told = new Map<string, Heard1>();
	#hears({ refs, more, op, actor, time, created }: Revision & Made) {
		const nth = ++this.#heardSoFar;
		// Which the others are is not said.
		if (more > 0) this.#unnamedAt = nth;
		const files = refs.flatMap(({ uri }, i) => {
			const file = fileOf(uri);
			return file ? [{ ...file, isNew: created?.includes(i) }] : [];
		});
		const named = new Set(refs.map(({ uri }) => unpinned(uri)));
		for (const { refs, changed } of [...this.#watched])
			if (more > 0 || refs().some((ref) => named.has(unpinned(ref)))) changed();
		const byAgent = actor.kind === "agent";
		if (op !== "workspace.label" && actor.kind !== "person")
			this.#marksResults(
				refs
					.map(({ uri }) => uri)
					.filter((uri) => fileOf(uri)?.kind === "artifact"),
				byAgent,
			);
		const gone: string[] = [];
		const back: string[] = [];
		for (const { kind, path, isGone, isNew } of files) {
			if (kind === "dataset" || kind === "artifact") this.#stale.add(kind);
			if (kind !== "file") continue;
			// A folder in it can be new too, so those above it are read as well.
			for (let at = folderOf(path); ; at = folderOf(at)) {
				if (this.#isRead(at)) this.#stale.add(`/${at}`);
				if (!at) break;
			}
			this.#forgets(path);
			this.#writers.delete(path);
			this.#gone.delete(path);
			if (isGone) this.#gone.set(path, nth);
			else this.#writers.set(path, { actor, op, time, nth });
			const result = this.#resultAt(path);
			// Whether its file is there is told with a result, and is not read again where it stays so.
			if (result && isGone === (result.state !== "missing"))
				this.#stale.add("artifact");
			const told = this.#told.get(path);
			this.#told.delete(path);
			if (isGone) {
				// What came and went before its folder was read again nobody has seen.
				const isKnown =
					!told ||
					this.#now.unseen.has(path) ||
					!!this.#find(path) ||
					(!told.isNew &&
						isBehind(nameOf(path), this.#now.folders[folderOf(path)]));
				if (actor.kind === "person" || !isKnown) this.#saw(path);
				else gone.push(path);
				continue;
			}
			const wasGone = this.#now.unseen.get(path)?.word === "removed";
			if (actor.kind === "person") {
				if (told) this.#told.set(path, told);
				if (wasGone) this.#saw(path);
			} else {
				if (wasGone) back.push(path);
				this.#told.set(path, {
					byAgent,
					isNew: told?.isNew || isNew,
					nth,
				});
			}
		}
		if (gone.length > 0) this.#marksGone(gone, byAgent);
		if (back.length > 0) this.#marksBack(back, byAgent);
		if (more > 0) {
			this.#forgets(...this.#met.keys());
			this.#stale.add("dataset").add("artifact");
			for (const path of this.#folders()) this.#stale.add(`/${path}`);
		}
		if (op.startsWith("artifacts.") || op.startsWith("jobs."))
			this.#stale.add("artifact");
		if (op === "workspace.label") this.#stale.add("artifact");
		this.#marksFolded();
		this.#trims();
		if (this.#stale.size > 0) this.#plans();
	}
	/** Of what nobody lists only so much is remembered: the oldest goes, but not where a row says that it is gone. */
	#trims() {
		const isCalled = (path: string) =>
			this.#now.unseen.get(path)?.word === "removed";
		const trims = (
			all: Map<string, unknown>,
			most: number,
			stays = (_: string) => false,
		) => {
			for (const path of all.keys()) {
				if (all.size <= most) break;
				if (!stays(path)) all.delete(path);
			}
		};
		trims(this.#writers, WRITERS);
		trims(this.#gone, WRITERS, isCalled);
		// One press brings no more of them.
		trims(this.#told, MOST);
	}
	/** Once it is planned nothing puts it off: an agent can write without a pause. */
	#plans() {
		this.#refreshing ??= setTimeout(
			() => {
				this.#refreshing = undefined;
				this.#refreshes();
			},
			Math.max(GATHERS, this.#readAt + RESTS - Date.now()),
		);
	}
	/** They were removed, and somebody has made them again. */
	#marksBack(paths: readonly string[], byAgent: boolean) {
		const unseen = new Map(this.#now.unseen);
		for (const path of paths) unseen.set(path, { word: "changed", byAgent });
		this.#set({ unseen });
	}
	// ---- What is told of it ----
	readonly #news = new Set<string>();
	#telling?: ReturnType<typeof setTimeout>;
	#toldAt = 0;
	readonly #listening = new Set<(what: readonly News[]) => void>();
	/** Says what has become of the project, gathered, for who does not see it. */
	onNews(hear: (what: readonly News[]) => void) {
		this.#listening.add(hear);
		return () => {
			this.#listening.delete(hear);
		};
	}
	#tells(...keys: readonly string[]) {
		for (const key of keys) this.#news.add(key);
		this.#telling ??= setTimeout(
			() => {
				this.#telling = undefined;
				this.#toldAt = Date.now();
				const { unseen, results = [] } = this.#now;
				const all = new Map<string, News>();
				for (const key of this.#news) {
					const what = unseen.get(key);
					const result = results.find(
						(one) => key === unpinned(one.ref.uri) || key === pathOfResult(one),
					);
					// What is not listed is not told either.
					if (!result && !this.#now.showsHidden && isHidden(key)) continue;
					// A file and the result that it is are one thing.
					const path = (result && pathOfResult(result)) ?? key;
					const name =
						result?.ref.label ??
						result?.name ??
						key.slice(key.lastIndexOf("/") + 1);
					if (what) all.set(path, { ...what, name });
				}
				this.#news.clear();
				if (all.size > 0)
					for (const hear of this.#listening) hear([...all.values()]);
			},
			Math.max(TELLS, this.#toldAt + QUIET - Date.now()),
		);
	}
	#refreshes() {
		this.#readAt = Date.now();
		for (const what of [...this.#stale]) {
			// It is read again when that has come.
			if (this.#reading.has(what)) continue;
			this.#stale.delete(what);
			if (what === "dataset" || what === "artifact") void this.#lists(what);
			else void this.#reads(what.slice(1));
		}
	}
	/** In a folder that nobody has opened it is known that something changed, and not whether it is new. */
	#marksFolded() {
		const unseen = new Map(this.#now.unseen);
		const marked: string[] = [];
		for (const [path, { byAgent, isNew }] of this.#told) {
			if (this.#isRead(folderOf(path))) continue;
			unseen.set(path, {
				word: isNew || this.#wasAt(path) === "new" ? "new" : "changed",
				byAgent,
			});
			marked.push(path);
			this.#told.delete(path);
		}
		if (marked.length === 0) return;
		this.#set({ unseen });
		this.#tells(...marked);
	}
	/** What is told of a file already, by itself or as the result that it is. */
	#wasAt(path: string) {
		const { unseen } = this.#now;
		const result = this.#resultAt(path);
		return (
			unseen.get(path) ??
			(result && unseen.get(unpinned(result.ref.uri)))
		)?.word;
	}
	#marksResults(uris: readonly string[], byAgent: boolean) {
		if (uris.length === 0) return;
		const unseen = new Map(this.#now.unseen);
		const had = new Set(this.#now.results?.map(({ ref }) => unpinned(ref.uri)));
		for (const uri of uris) {
			const one = unpinned(uri);
			if (uri.endsWith("?v=absent")) unseen.delete(one);
			else
				unseen.set(one, {
					word:
						unseen.get(one)?.word ??
						(this.#now.results && !had.has(one) ? "new" : "changed"),
					byAgent,
				});
		}
		this.#set({ unseen });
		this.#tells(...uris.map(unpinned));
	}
	/** The service has these, in an answer that was asked for at so many changes: what was removed before that is there again. */
	#finds(folder: string, items: readonly FolderItem[], asked: number) {
		const unseen = new Map(this.#now.unseen);
		let isOther = false;
		for (const item of items) {
			const path = pathOf(folder, item.name);
			if (item.kind === "folder" || (this.#gone.get(path) ?? 0) > asked)
				continue;
			if (this.#met.has(path)) this.#meets(path, item, asked);
			if (!this.#gone.delete(path) || unseen.get(path)?.word !== "removed")
				continue;
			unseen.set(path, { word: "changed" });
			isOther = true;
		}
		if (isOther) this.#set({ unseen });
	}
	/** What somebody was heard to change has its word once it is listed. */
	#marks(
		folder: string,
		before: Folder | undefined,
		items: readonly FolderItem[],
	) {
		const had = new Set(before?.items?.map(({ name }) => name));
		const unseen = new Map(this.#now.unseen);
		const marked: string[] = [];
		for (const { name, kind } of items) {
			const path = pathOf(folder, name);
			const heard = this.#told.get(path);
			if (kind === "folder" || !heard) continue;
			// What is in no answer yet waits for the next one.
			this.#told.delete(path);
			// What was new stays so until somebody has looked at it, and what was removed and is there again was there before.
			const was = this.#wasAt(path);
			const isNew = was
				? was === "new"
				: (heard.isNew ??
					(before?.items && !had.has(name) && !isBehind(name, before)));
			unseen.set(path, {
				word: isNew ? "new" : "changed",
				byAgent: heard.byAgent,
			});
			marked.push(path);
		}
		if (marked.length === 0) return;
		this.#set({ unseen });
		// Not before: only now it is known what became of it.
		this.#tells(...marked);
	}
	#marksGone(paths: readonly string[], byAgent: boolean) {
		const unseen = new Map(this.#now.unseen);
		// What nobody has seen come is not missed.
		for (const path of paths)
			if (unseen.get(path)?.word === "new") unseen.delete(path);
			else
				unseen.set(path, {
					word: "removed",
					byAgent,
					after: this.#before(path),
				});
		this.#set({ unseen });
		this.#tells(...paths);
	}
	/** What stands before it in its folder. */
	#before(path: string) {
		const name = nameOf(path);
		const { items = [] } = this.#now.folders[folderOf(path)] ?? {};
		return items[items.findIndex((one) => one.name === name) - 1]?.name;
	}
	#resultAt = (path: string) =>
		this.#now.results?.find((one) => pathOfResult(one) === path);
	/** What became of the results while nothing was heard: who it was is not known. */
	#comparesResults(results: readonly ListedArtifact[]) {
		// Where they never came before, nothing is known of what is new.
		if (!this.#now.results) return;
		const before = new Map(
			this.#now.results.map(({ ref }) => [unpinned(ref.uri), ref.uri]),
		);
		const unseen = new Map(this.#now.unseen);
		for (const one of results) {
			const id = unpinned(one.ref.uri);
			const was = before.get(id);
			if (was === one.ref.uri) continue;
			const key = was ? (pathOfResult(one) ?? id) : id;
			if (!unseen.has(key)) unseen.set(key, { word: was ? "changed" : "new" });
		}
		this.#set({ unseen });
	}
	/** What is new in a folder, or is another than before, though nobody has named it. */
	#compares(
		folder: string,
		had: Folder | undefined,
		items: readonly FolderItem[],
	) {
		if (!had?.items) return;
		const listedAt = this.#listedAt.get(folder) ?? 0;
		const before = new Map(had.items.map((item) => [item.name, item]));
		const unseen = new Map(this.#now.unseen);
		for (const { name, kind, changed_at: at, size } of items) {
			const path = pathOf(folder, name);
			// What somebody has named since is known from that.
			if (kind !== "file" || (this.#writers.get(path)?.nth ?? 0) > listedAt)
				continue;
			const was = before.get(name);
			const isOther = was && (was.changed_at !== at || was.size !== size);
			// Whoever wrote it before is not known to have done this.
			if (isOther) this.#writers.delete(path);
			if (!unseen.has(path) && (isOther || (!was && !isBehind(name, had))))
				unseen.set(path, { word: was ? "changed" : "new" });
		}
		this.#set({ unseen });
	}
	/**
	 * What is there no more, though nobody has named it: of what was listed before, and of all that something is said of. What was new
	 * nobody misses, nor what may be listed nowhere: a change can name such a file, as an import does its copy where `.gitignore` names
	 * the folder.
	 */
	#misses(folder: string, had: Folder | undefined, now: Folder, asked: number) {
		const keyOf = (name: string, isFolder: boolean) =>
			isFolder ? `${name}/` : name;
		const namesIn = ({ items = [] }: Partial<Folder> = {}) =>
			new Set(items.map(({ name, kind }) => keyOf(name, kind === "folder")));
		const [before, there] = [namesIn(had), namesIn(now)];
		/** What of this folder it is, or is in. */
		const partOf = (path: string) => {
			const [name, ...deeper] = path
				.slice(folder ? folder.length + 1 : 0)
				.split("/");
			const isFolder = deeper.length > 0;
			return { name, isFolder, key: keyOf(name, isFolder) };
		};
		const isMissed = (path: string) => {
			// What is said of a result stands under its reference.
			if (path.startsWith("isd://") || !isIn(folder, path)) return false;
			const { name, isFolder, key } = partOf(path);
			if (there.has(key) || isBehind(name, now, isFolder)) return false;
			// A result can be one of those that are listed nowhere.
			const { state = "missing" } = this.#resultAt(path) ?? {};
			return before.has(key) || state === "missing";
		};
		const isOfLists = (path: string) =>
			before.has(partOf(path).key) ||
			// This is said only of files that are listed.
			this.#writers.get(path)?.op === "files.changed";
		for (const [path, { nth }] of this.#told)
			if (nth <= asked && isMissed(path)) this.#told.delete(path);
		const unseen = new Map(this.#now.unseen);
		const listed = (had?.items ?? [])
			.filter(({ kind }) => kind === "file")
			.map(({ name }) => pathOf(folder, name));
		for (const path of new Set([...listed, ...unseen.keys()])) {
			// Of what was heard to go it is known already, and who did it.
			if (this.#gone.has(path) || this.#told.has(path) || !isMissed(path))
				continue;
			const isMissing = unseen.get(path)?.word !== "new" && isOfLists(path);
			if (isMissing)
				unseen.set(path, { word: "removed", after: this.#before(path) });
			else unseen.delete(path);
			this.#gone.set(path, asked);
		}
		this.#set({ unseen });
	}
	#saw(...keys: readonly string[]) {
		// Nor is it marked for what was heard of it before, once its row is read.
		for (const key of keys) this.#told.delete(key);
		if (!keys.some((key) => this.#now.unseen.has(key))) return;
		const unseen = new Map(this.#now.unseen);
		for (const key of keys) unseen.delete(key);
		this.#set({ unseen });
	}
	/** Somebody looks at it: a file by its path, or a result by its reference. It can stand in both lists. */
	seen = (...those: readonly string[]) => {
		// Whoever looks at something else waits no more for the row of what they have opened before.
		if (this.#now.shows && !those.includes(this.#now.shows)) this.shown();
		this.#saw(
			...those,
			...(this.#now.results ?? []).flatMap((one) => {
				const both = [unpinned(one.ref.uri), pathOfResult(one)];
				return both.some((key) => key !== undefined && those.includes(key))
					? both.filter((key) => key !== undefined)
					: [];
			}),
		);
	};

	/** It is in front, as it is now: what became of it is seen there, and only that it is gone has still to be told. */
	inView = (ref: string) => {
		if (ref !== unpinned(ref)) return;
		const keys = [ref, this.pathOf(ref)].filter((key) => key !== undefined);
		if (keys.every((key) => this.#now.unseen.get(key)?.word !== "removed"))
			this.#saw(...keys);
	};

	/** Where the file lies that a reference names, or the one of a result. An earlier version is not the file as it lies there. */
	pathOf = (ref: string) => {
		const file = fileOf(ref);
		if (file?.kind === "file") return file.path;
		const result = resultsByRef(this.#now.results).get(ref);
		return result && pathOfResult(result);
	};

	// ---- What the person does ----
	toggle = (path: string) => {
		const open = new Set(this.#now.open);
		if (open.delete(path)) this.#set({ open });
		else {
			open.add(path);
			this.#set({ open });
			// What was read before is there at once, and what is true now comes after it.
			void this.#reads(path);
		}
		this.#keeps();
	};
	/** Unfolds the folders that a file is in, and has its row come into sight. */
	show = (path: string, item?: FolderItem) => {
		if (item) {
			this.#met.set(path, item);
			this.#finds(folderOf(path), [item], this.#foundAt ?? this.#heardSoFar);
		}
		const open = new Set(this.#now.open);
		for (const folder of foldersOf(path)) {
			if (open.has(folder)) continue;
			open.add(folder);
			void this.#reads(folder);
		}
		this.#set({ open, shows: path });
		this.#keeps();
	};
	shown = () => this.#set({ shows: undefined });
	showHidden = (showsHidden: boolean) => {
		this.#set({ showsHidden });
		void this.#looks();
		this.#keeps();
	};
	#kept(): { open?: string[]; hidden?: boolean } {
		try {
			const kept = JSON.parse(
				this.#storage?.getItem(OPEN + this.#project) ?? "{}",
			);
			return {
				open: Array.isArray(kept.open)
					? kept.open.filter((one: unknown) => typeof one === "string")
					: [],
				hidden: kept.hidden === true,
			};
		} catch {
			return {};
		}
	}
	#keeps() {
		const { open, showsHidden: hidden } = this.#now;
		try {
			this.#storage?.setItem(
				OPEN + this.#project,
				JSON.stringify({ open: [...open], hidden }),
			);
		} catch {
			// Not kept.
		}
	}
}
