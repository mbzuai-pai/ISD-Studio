import { invoke } from "@tauri-apps/api/core";
import type {
	ArrayFile,
	ArrayValues,
	Figure,
	FileList,
	FileMatches,
	Listing,
	ModelStructure,
	Picture,
	Resolution,
	Resource,
	SecondaryStructure,
	SequenceFile,
	SequenceHits,
	Table,
	TextFile,
} from "./types";

// The workspace's reads, as the shell passes them on (src-tauri/src/reads.rs). Nothing here
// keeps an answer or asks a second time: who no longer wants one drops it. That does not
// cancel the request: the service has two places for structures, two for figures, two for
// pictures, two for arrays and two for sequences, and a request holds one of its kind's until
// it is answered.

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

/** The PNG, JPEG or SVG file of an artifact, with its bytes. */
export const readFigure = (projectId: number, ref: string) =>
	ask<Figure>("figure", projectId, { ref });

/**
 * A picture that a document names: `ref` is the document's artifact, and `path` is what it
 * writes, relative to that file's folder or absolute, with the %-signs undone and without
 * `?…` and `#…`. It need not be an artifact, but it has to lie in the project's folder. A
 * `signal` that has aborted by the answer turns it into the signal's rejection; the request
 * itself is not cancelled.
 */
export const readPicture = async (
	projectId: number,
	{ ref, path }: { ref: string; path: string },
	signal?: AbortSignal,
) => {
	signal?.throwIfAborted();
	return ask<Picture>("picture", projectId, { ref, path }).finally(() =>
		signal?.throwIfAborted(),
	);
};

/** Which rows of a table: from which place, in the order of which column, holding what. */
export type TableQuery = {
	ref: string;
	from?: number;
	/** 200 where left out, and at most 10,000. */
	limit?: number;
	sort?: number;
	down?: boolean;
	/**
	 * The rows with a cell that has this. A column of numbers is searched by what is shown
	 * of it, by how the file writes it from its beginning and by the number's value, a
	 * column of text takes T and U for the same in a motif.
	 */
	find?: string;
	/** A data row, given in place of `from`: the page in which it stands, and its `at`. */
	row?: number;
	/** No cell is shortened, as a copy needs it; the page can then hold fewer rows. */
	whole?: boolean;
	/** Data rows, 1 to 500 of them: the answer's `places` says where each one stands. */
	places?: readonly number[];
};

const one = (is?: boolean) => (is ? 1 : undefined); // the shell takes no boolean

/**
 * `ask`, where a `signal` that has aborted by the answer turns it into the signal's
 * rejection, as in `completeMention`; the request itself is not cancelled.
 */
async function wanted<Answer>(
	signal: AbortSignal | undefined,
	read: string,
	projectId: number,
	query: object,
) {
	signal?.throwIfAborted();
	return ask<Answer>(read, projectId, query).finally(() =>
		signal?.throwIfAborted(),
	);
}

/**
 * A page of the CSV or TSV file of an artifact. A `signal` does not stop the service: a new
 * `find` or `sort` reads the whole file.
 */
export const readTable = async (
	projectId: number,
	{ down, whole, places, ...query }: TableQuery,
	signal?: AbortSignal,
) => {
	const sent = {
		...query,
		down: one(down),
		whole: one(whole),
		places: places?.join(","),
	};
	return wanted<Table>(signal, "table", projectId, sent);
};

/** Which lines of a text file: from which one on, and which have some words. */
export type TextQuery = {
	ref: string;
	/** A line from 0. */
	from?: number;
	/** 500 where left out, and at most 10,000. */
	limit?: number;
	/**
	 * The answer's `found` names lines that have this, and `found_total` says how many do;
	 * no line is left out of `lines` without `only`.
	 */
	find?: string;
	/**
	 * A line from 0. Where more than 10,000 lines have `find`, `found` names those around
	 * it: `found_before` says how many stand before them, `found_along` where all stand.
	 */
	near?: number;
	/**
	 * Only the lines that have `find`, each with its number in the file, `at`; `from` and
	 * `limit` count among them.
	 */
	only?: boolean;
	/** No line is shortened, as a copy needs it; the answer can then hold fewer lines. */
	whole?: boolean;
};

/**
 * Some lines of the text file of an artifact. A `signal` does not stop the service: a new
 * `find` reads the whole file.
 */
export const readText = async (
	projectId: number,
	{ only, whole, ...query }: TextQuery,
	signal?: AbortSignal,
) => {
	const sent = { ...query, only: one(only), whole: one(whole) };
	return wanted<TextFile>(signal, "text", projectId, sent);
};

/**
 * What is in the `.npy`, `.npz` or `.safetensors` file of an artifact: its arrays and, of
 * a Safetensors file, the text pairs of its header. A `signal` does not stop the service,
 * which reads a file whole the first time.
 */
export const readArrays = async (
	projectId: number,
	ref: string,
	signal?: AbortSignal,
) => wanted<ArrayFile>(signal, "arrays", projectId, { ref });

/** Which array of a file, and which of its values. */
export type ArrayQuery = {
	ref: string;
	/** As `readArrays` names it; left out for the one array of a `.npy`. */
	name?: string;
	/** The place on each axis before the last two; the first of each where left out. */
	at?: readonly number[];
	/** The first row of the window, from 0: a multiple of `down`. */
	from?: number;
	/** Rows: 200 where left out. At most 1,000 of values; in cells the cells count. */
	limit?: number;
	/** The first column of the window, from 0: a multiple of `along`. */
	left?: number;
	/** Columns: 50 where left out. At most 200 of values; in cells the cells count. */
	across?: number;
	/**
	 * Rows and columns that stand in one cell, 1 where left out. Where either is more, the
	 * answer has `cells` and no values: at most 20,000 cells, of at most 16,777,216 values.
	 */
	down?: number;
	along?: number;
	/**
	 * false: the answer does not wait for a summary that is not made yet. It then has none,
	 * and its `summarized` is false: ask again without this, with a small window.
	 */
	summary?: boolean;
};

/**
 * One array of such a file: its entry, its summary and a window of it, values or cells,
 * each number as text. A `signal` does not stop the service: the first summary of a large
 * array reads all of it, which `summary: false` does not wait for.
 */
export const readArray = async (
	projectId: number,
	{ at, summary, ...query }: ArrayQuery,
	signal?: AbortSignal,
) =>
	wanted<ArrayValues>(signal, "array", projectId, {
		...query,
		at: at?.join(","),
		summary: summary === false ? 0 : undefined, // the shell takes no boolean
	});

/** Which records of a FASTA file, and which of their letters. */
export type SequenceQuery = {
	ref: string;
	/** The first record, from 0, among those that `find` leaves. */
	from?: number;
	/** Records: 200 where left out, at most 1,000. */
	limit?: number;
	/** The first letter of each, from 0. */
	left?: number;
	/** Letters of each, 0 where left out: names and lengths, and no letters. */
	across?: number;
	/** Only the records whose line of a name has all these words, in any order. */
	find?: string;
};

/**
 * Some records of the FASTA file of an artifact, with their letters as they stand. A
 * `signal` does not stop the service: the first read of a file looks through all of it.
 */
export const readSequences = async (
	projectId: number,
	query: SequenceQuery,
	signal?: AbortSignal,
) => wanted<SequenceFile>(signal, "sequences", projectId, query);

/** Letters of a motif that the service takes. */
const LONGEST_WHAT = 5000;

/** Which motif to look for, and where. */
export type SequenceFindQuery = {
	ref: string;
	/**
	 * 2 to 5,000 letters: for nucleotides with the codes of IUPAC, for proteins X for any.
	 * Nothing but N, or but X for proteins, looks for runs of that letter as the file writes
	 * it, at least so long, and may be one letter.
	 */
	what: string;
	/** One record only, from 1. */
	nth?: number;
	/** The other strand too. */
	both?: boolean;
	/** The `next` of an answer, to go on from where it ended. */
	after?: string;
	/** `record:column`: no hit that begins there or behind, and nothing read for one. */
	until?: string;
	/** Hits: 200 where left out, at most 1,000. */
	limit?: number;
};

/**
 * Where a motif stands in a FASTA file, some places at a time. One answer goes only so far
 * into a large file: `whole` says whether it was all, and `next` where to go on.
 */
export const findInSequences = async (
	projectId: number,
	{ both, what, ...query }: SequenceFindQuery,
	signal?: AbortSignal,
) =>
	wanted<SequenceHits>(signal, "sequences/find", projectId, {
		...query,
		// One letter more than the service takes is enough for it to say that there are too
		// many. Much more would not fit the request line, and be refused with no sentence.
		what: what.slice(0, LONGEST_WHAT + 1),
		both: one(both),
	});

export const readResource = (projectId: number, ref: string) =>
	ask<Resource>("resource", projectId, { ref });

type Kind = Listing["items"][number]["kind"];

/** Which page of which list, as the route takes them together. */
export type ListQuery = { after?: number; limit?: number } & (
	| { kind: "record"; dataset: number; experiment?: never }
	| { kind: "artifact"; dataset?: never; experiment?: number }
	| {
			kind: Exclude<Kind, "record" | "artifact">;
			dataset?: never;
			experiment?: never;
	  }
);

export const listResources = (projectId: number, query: ListQuery) =>
	ask<Listing>("resources", projectId, query);

/** Which page of which folder of a project; the top one where `folder` is left out. */
export type FileQuery = {
	folder?: string;
	/** `next` of the page before. */
	after?: string;
	/** 200 where left out, at most 1,000. */
	limit?: number;
};

/**
 * One folder of the project: folders first, then by name. What the watcher does not look at
 * is left out and counted in `left_out`. A `signal` does not stop the service, which sorts
 * a large folder's names for each page it does not still have.
 */
export const listFiles = async (
	projectId: number,
	query: FileQuery = {},
	signal?: AbortSignal,
) => wanted<FileList>(signal, "files", projectId, query);

/**
 * The files of the whole project whose path has every word of `find`, best first: up to
 * `limit`, 200 where left out. `whole` is false where not all of it was looked through. A
 * `signal` does not stop the service, which looks for at most a couple of seconds.
 */
export const findFiles = async (
	projectId: number,
	find: string,
	limit?: number,
	signal?: AbortSignal,
) => wanted<FileMatches>(signal, "files", projectId, { find, limit });

export const resolveReference = (projectId: number, q: string) =>
	ask<Resolution>("resolve", projectId, { q });

/**
 * What the mention `@text` may become while it is typed: up to `limit` matches, 50 at most,
 * best first, and `more` where there is more. `text` is what stands after the `@`, such as
 * `RNA-0` or `tRNA-controls/RNA-0`, a record behind its dataset. A match that is `shared`
 * is shown by a name that something else has too: say more, such as a record's dataset. A
 * `signal` that has aborted by the answer turns it into the signal's rejection, so that what
 * was asked at an earlier key does not come late; the request itself is not cancelled.
 */
export const completeMention = async (
	projectId: number,
	text: string,
	limit: number,
	signal?: AbortSignal,
) => {
	signal?.throwIfAborted();
	const query = { q: `@${text}`, complete: limit };
	return ask<Resolution>("resolve", projectId, query).finally(() =>
		signal?.throwIfAborted(),
	);
};

/**
 * The same of a name that is written and stands there, with what may have been meant by it in `near`: `RNA-013` for `RNA-13`. That is
 * looked for only where nothing in `matches` has the name, and takes time of its own, so it is not for every key.
 */
export const meantBy = (projectId: number, text: string, limit: number) =>
	ask<Resolution>("resolve", projectId, {
		q: `@${text}`,
		complete: limit,
		near: 1,
	});
