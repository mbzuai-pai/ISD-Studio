import { invoke } from "@tauri-apps/api/core";
import type {
	Listing,
	ModelStructure,
	Resolution,
	Resource,
	SecondaryStructure,
} from "./types";

// The workspace's reads, as the shell passes them on (src-tauri/src/reads.rs). Nothing here
// keeps an answer or asks a second time: who no longer wants one drops it.

/** What every function here rejects with. `status` is null where the service said nothing. */
export class ReadRefusal extends Error {
	readonly status: number | null;
	readonly detail: string;

	constructor(status: number | null, detail: string) {
		super(detail);
		this.name = "ReadRefusal";
		this.status = status;
		this.detail = detail;
	}
}

async function ask<Answer>(
	read: string,
	projectId: number,
	query: object,
): Promise<Answer> {
	try {
		return await invoke<Answer>("workspace_read", { read, projectId, query });
	} catch (error) {
		// The shell rejects with a status and a detail; Tauri itself, with words alone.
		if (typeof error === "object" && error !== null && "detail" in error) {
			const { status, detail } = error as ReadRefusal;
			throw new ReadRefusal(status, detail);
		}
		throw new ReadRefusal(null, String(error));
	}
}

/** The structure in the file of an artifact, compared with the record `of` where one is given. */
export const readStructure = (projectId: number, ref: string, of?: string) =>
	ask<SecondaryStructure | ModelStructure>("structure", projectId, { ref, of });

export const readResource = (projectId: number, ref: string) =>
	ask<Resource>("resource", projectId, { ref });

/** One page of a list: `dataset` goes with the records, `experiment` may go with the artifacts. */
export const listResources = (
	projectId: number,
	query: {
		kind: Listing["items"][number]["kind"];
		after?: number;
		limit?: number;
		dataset?: number;
		experiment?: number;
	},
) => ask<Listing>("resources", projectId, query);

export const resolveReference = (projectId: number, q: string) =>
	ask<Resolution>("resolve", projectId, { q });
