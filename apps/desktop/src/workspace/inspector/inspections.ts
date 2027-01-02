// What the inspector tells of one thing, read when it is looked at and again when the project's changes name it. What was read
// stays until the next answer, so that going from one tab to another shows it at once. Nothing here draws.

import { ReadRefusal } from "@/workspace-protocol/client";
import { formatRef, readRef } from "@/workspace-protocol/refs";
import type {
	Attribution,
	Resource,
	ResourceRef,
} from "@/workspace-protocol/types";
import {
	type Explorer,
	type FolderItem,
	namesOf,
	resultsByRef,
	unpinned,
	type Writer,
} from "../explorer/explorer";

/** One version that a file has had. */
export type FileVersion = {
	ref: ResourceRef | null;
	size: number | null;
	time: string;
	recorded_by: Attribution | null;
	/** Studio has its bytes. */
	kept: boolean;
	/** Why it has not, as a sentence. */
	note: string | null;
};
export type InspectorRoutes = {
	resource: (project: number, ref: string) => Promise<Resource>;
	/** Of a file that is registered: the newest first, and how many older ones are not listed. */
	versions: (
		project: number,
		ref: string,
	) => Promise<{ versions: FileVersion[]; more: number }>;
};
export type Told = {
	resource?: Resource;
	/** Of a file that nobody has registered: what its folder says, and who was heard to write it. */
	file?: FolderItem;
	writer?: Writer;
	isGone?: boolean;
	versions?: readonly FileVersion[];
	older?: number;
	/** Why nothing newer could be read. */
	failure?: string;
};
const NOTHING: Told = {};
/** The file of a result: a change that Studio finds in the folder names only that one. */
function fileOf(ref: string, resource?: Resource) {
	const info = resource?.info;
	if (info?.kind !== "artifact" || info.storage !== "project" || !info.path)
		return [];
	const { project } = readRef(ref);
	return [
		formatRef({
			project,
			path: [{ kind: "file", id: info.path }],
			version: null,
		}),
	];
}
/** The path that a reference to a file has in it. */
export function pathIn(ref: string) {
	try {
		const last = readRef(ref).path.at(-1);
		return last?.kind === "file" ? last.id : undefined;
	} catch {
		return undefined;
	}
}
/** So many are remembered. */
const KEPT = 50;

export class Inspections {
	readonly #routes: InspectorRoutes;
	readonly #project: number;
	readonly #explorer: Explorer;
	readonly #told = new Map<string, Told>();
	readonly #heard = new Set<() => void>();
	/** The number of the last time that each was asked: only the last answer counts. */
	readonly #asked = new Map<string, number>();

	constructor(routes: InspectorRoutes, project: number, explorer: Explorer) {
		this.#routes = routes;
		this.#project = project;
		this.#explorer = explorer;
	}
	subscribe = (heard: () => void) => {
		this.#heard.add(heard);
		return () => this.#heard.delete(heard);
	};
	/** The name of the file that a result is, where the project lists it. */
	fileNameOf = (ref: string) =>
		resultsByRef(this.#explorer.get().results).get(unpinned(ref))?.name;
	/** What tells it from the other results, where several have its name. */
	nameIn = (ref: string) =>
		namesOf(this.#explorer.get().results).get(unpinned(ref));
	/** Of another version of something, what is known of that, until its own is there: then nothing goes and comes again. */
	of = (ref: string | undefined): Told =>
		ref === undefined
			? NOTHING
			: (this.#told.get(ref) ?? this.#told.get(unpinned(ref)) ?? NOTHING);

	/** Somebody looks at it, until what comes back is called. */
	look(ref: string) {
		const path = pathIn(ref);
		if (path !== undefined) {
			const looks = () => {
				const had = this.of(ref);
				const file = this.#explorer.fileAt(path) ?? had.file;
				const writer = this.#explorer.writerOf(path);
				const isGone =
					(had.file !== undefined ||
						this.#explorer.get().unseen.get(path)?.word === "removed") &&
					this.#explorer.isGone(path);
				if (
					file !== had.file ||
					writer !== had.writer ||
					isGone !== !!had.isGone
				)
					this.#tells(ref, { file, writer, isGone });
			};
			looks();
			return this.#explorer.looksAt(path, looks);
		}
		void this.read(ref);
		return this.#explorer.watch(
			() => [ref, ...fileOf(ref, this.#told.get(ref)?.resource)],
			() => void this.read(ref),
		);
	}
	async read(ref: string) {
		const nth = (this.#asked.get(ref) ?? 0) + 1;
		this.#asked.set(ref, nth);
		const isFile = /\/artifact\/[^/]+$/.test(unpinned(ref));
		try {
			const [resource, had] = await Promise.all([
				this.#routes.resource(this.#project, ref),
				isFile ? this.#routes.versions(this.#project, ref) : undefined,
			]);
			if (this.#asked.get(ref) === nth)
				this.#tells(ref, {
					resource,
					versions: had?.versions,
					older: had?.more,
				});
		} catch (error) {
			if (this.#asked.get(ref) !== nth) return;
			// What is not there any more is told as it is, and not as it was.
			const isGone = error instanceof ReadRefusal && error.status === 404;
			this.#tells(ref, {
				...(isGone ? {} : this.#told.get(ref)),
				failure: (error as Error).message,
			});
		}
	}
	#tells(ref: string, told: Told) {
		this.#told.delete(ref);
		this.#told.set(ref, told);
		const [oldest] = this.#told.keys();
		if (this.#told.size > KEPT) this.#told.delete(oldest);
		for (const heard of this.#heard) heard();
	}
}
