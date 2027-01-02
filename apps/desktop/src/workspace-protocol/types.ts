// Generated from src/isd_workspace_protocol/schema/workspace-protocol.schema.json by
// packaging/generate_workspace_protocol.py. Do not edit: change the Pydantic models in
// src/isd_workspace_protocol/ and run that script. CI fails when this file is out of date.

/** Who did something. The service derives it from the credential, never from the command. */
export type Actor = {
	/**
	 * `person` (the desktop), `local` (the service secret: CLI, SDK, raw REST),
	 * `agent` (a session token) or `studio` (the service's own work), or a kind a newer
	 * Studio added: a reader accepts any string. An unknown kind is shown as unknown.
	 */
	kind: "person" | "local" | "agent" | "studio" | (string & Record<never, never>);
	/** The agent session's ID. Present for `agent` and for no other known kind. */
	session?: string | null;
};

export type ApplyRequest = {
	artifact_id: number;
	records: SequenceInput[];
};

/**
 * A window of an array in cells of `down` rows and `along` columns, the last
 * row and the last column of cells of fewer where the window ends within them.
 */
export type ArrayCells = {
	down: number;
	along: number;
	/**
	 * Rows of cells: of each the smallest finite value, written as `values` are; null
	 * where it has none. Of zeros, -0.0 is the smaller.
	 */
	least: ((string | null)[])[];
	/** The same of the greatest; of zeros, 0.0 is the greater. */
	greatest: ((string | null)[])[];
	/**
	 * The mean of the finite values, and of booleans the share that is true; null where
	 * there is none. Rounded as a float64, so it can pass the texts of the ends by as much
	 * as those are shortened.
	 */
	mean: ((number | null)[])[];
	/** How many values of each cell are nan or infinite. */
	odd: number[][];
};

export type ArrayEntry = {
	/** As the file names it: empty for the one array of a `.npy`. */
	name: string;
	/**
	 * The kind of its values, in the usual words: `float32`, `bfloat16`, `int64`,
	 * `uint8`, `bool`, `complex64`, `text`, `record`, `object`, `datetime64`
	 * and others. A reader treats one that it does not know as it treats `record`.
	 */
	dtype: string;
	/** The length of each axis; empty for one value that stands alone. */
	shape: number[];
	/** The number of values. */
	size: number;
	/**
	 * What the values take, unpacked; null for Python objects, which are not looked
	 * into.
	 */
	bytes: number | null;
};

/** What a `.npy`, `.npz` or `.safetensors` file holds. */
export type ArrayFile = {
	lineage: string;
	rev: number;
	/** The file, pinned to the hash of the bytes that were read. */
	ref: ResourceRef;
	/**
	 * Of the reference asked: `gone` where it names another version than this one,
	 * which is the latest.
	 */
	state: "current" | "stale" | "gone" | "missing" | "unresolved";
	/** Sentences for the person: what they must know about the file and the answer. */
	notes: string[];
	format: "npy" | "npz" | "safetensors" | (string & Record<never, never>);
	/** In the order of the file, the first 10,000. */
	arrays: ArrayEntry[];
	/** The arrays of the file that are not listed here. */
	more: number;
	/** The text pairs of a Safetensors header; empty otherwise. */
	metadata: { [key: string]: string };
};

/** What all the values of one array come to. */
export type ArraySummary = {
	/** Values that are not a number. */
	nan: number;
	/** Values without end, of either sign. */
	infinite: number;
	zero: number;
	/** The smallest finite value, written as the values are; null where none is. */
	least: string | null;
	greatest: string | null;
	/** Of the finite values; true and false count as 1 and 0. */
	mean: number | null;
	/**
	 * The standard deviation of the finite values, with their number in the
	 * denominator (not one less).
	 */
	spread: number | null;
	/**
	 * How many finite values fall into each of 40 equal parts between `least` and
	 * `greatest`, the last with `greatest` itself; one where they are all equal, and
	 * none where there is no finite value.
	 */
	bins: number[];
	/**
	 * Where the first value that is not a number stands, in C order of the array's
	 * shape, whatever the order in the file: the place on each axis, from 0, and so empty
	 * for one value that stands alone. Null where there is none.
	 */
	first_nan: number[] | null;
	/** The same of the first value without end. */
	first_infinite: number[] | null;
	/** The same of the first value that is `least`, where -0.0 is the same as 0.0. */
	first_least: number[] | null;
	/** The same of the first value that is `greatest`. */
	first_greatest: number[] | null;
};

/** One array of a file: its entry, its summary and a window of its values. */
export type ArrayValues = {
	lineage: string;
	rev: number;
	ref: ResourceRef;
	state: "current" | "stale" | "gone" | "missing" | "unresolved";
	/**
	 * Sentences for the person: what they must know about the file. Why there is no
	 * summary, and that texts are cut, are said in fields of their own.
	 */
	notes: string[];
	format: "npy" | "npz" | "safetensors" | (string & Record<never, never>);
	array: ArrayEntry;
	/**
	 * Over all values of the array, whatever the window; null where there can be none,
	 * and `why_no_summary` says why, and where it is still to be asked for.
	 */
	summary: ArraySummary | null;
	/**
	 * Whether `summary` is all that there is to have. False where the answer was
	 * asked not to wait for it (`summary=0`) and it is not made yet: then it is null,
	 * and asking again without that gives it.
	 */
	summarized: boolean;
	/**
	 * Why there can be no summary, as a sentence for the person: of text, complex
	 * numbers, records and an array of more than 250,000,000 values, and where it failed
	 * for this version of the file. Null where there is a summary or it is still to be
	 * asked for.
	 */
	why_no_summary: string | null;
	/** The place on each axis before the last two at which the window is taken. */
	at: number[];
	/**
	 * The length of the axis before the last: of the only one, where there is one; 1
	 * for one value that stands alone.
	 */
	rows: number;
	/** The length of the last axis; 1 where there is none or only one. */
	columns: number;
	/** The row of the first of `values`, from 0. */
	from: number;
	/** The column of the first value of each, from 0. */
	left: number;
	/**
	 * Rows of values. Each number is the shortest text that reads back as the same
	 * number of its own kind, or `nan`, `inf`, `-inf`, `true` or `false`. Fewer
	 * rows than were asked for where the window would have more than 20,000 values. A text
	 * has at most 2,000 characters, and fewer in a window of more than 1,000 values; asked
	 * for alone (`limit=1`, and one column or `across=1`), at most 2,000,000.
	 */
	values: string[][];
	/**
	 * The number of characters (of Unicode, not of UTF-16) that texts of `values` are
	 * cut at, where at least one of them is cut: after a whole character. Null where all are
	 * whole.
	 */
	texts_cut_at: number | null;
	/**
	 * The window in cells, where `down` or `along` of the request is more than 1;
	 * `values` is then empty. Null otherwise.
	 */
	cells: ArrayCells | null;
};

export type Artifact = {
	id: number;
	name: string;
	kind: string;
	path: string;
};

export type ArtifactInfo = {
	kind: "artifact";
	name: string;
	/** What made it says it is, such as `predictions`. */
	artifact_kind: string;
	experiment: ResourceRef;
	/** `external`: the file stays outside the project folder. */
	storage: "project" | "external";
	/**
	 * In the project folder, or absolute for an external file, which an agent session is
	 * not given.
	 */
	path: string | null;
	/**
	 * `sha256:` of the file's bytes as Studio last recorded them: at the artifact's
	 * registration, or by the watcher since.
	 */
	content: string | null;
	created: string | null;
	/** Of its name and kind. */
	made_by: Attribution | null;
	content_made_by: Attribution | null;
};

/** One version that an artifact's file has had. */
export type ArtifactVersion = {
	/** `sha256:` of its bytes; null for a change that Studio did not read. */
	content: string | null;
	/**
	 * The artifact pinned at `content`, which the reads of its content open while
	 * `kept`; null with `content`.
	 */
	ref: ResourceRef | null;
	/** In bytes, where Studio knows it. */
	size: number | null;
	/** When the revision that recorded it was made. */
	time: string;
	/**
	 * Who made that revision. For a version that a file had when it was added to the
	 * project, that is who added it, not who wrote the file; for a change that Studio's
	 * watcher saw, `unknown`.
	 */
	recorded_by: Attribution | null;
	/** Whether Studio has its bytes. */
	kept: boolean;
	/** Null where `kept`. */
	why_not: "too_large" | "no_room" | "changed" | "not_read" | "outside" | "copying" | "failed" | "dropped" | "lost" | null;
	/** The sentence for the person that says why not; null where `kept`. */
	note: string | null;
};

/**
 * Who made or labelled something, as the log has it. Where the log has nothing, there
 * is none of these, which is not the same as a maker that is not known: a version that
 * Studio's watcher saw appear is recorded, and its actor's kind is `unknown` (ADR 0003,
 * section 8).
 */
export type Attribution = {
	actor: Actor;
	rev: number;
	/** The revision's operation, which says which of its own writes `studio` made. */
	op: string;
};

/** What `GET …/changes` answers: the revisions after the one the caller named. */
export type Changes = {
	protocol?: 1;
	/** The log that the numbers here are of. The caller sends it back with `after`. */
	lineage: string;
	/**
	 * The log's latest revision, 0 before the first. Where it is more than the last of
	 * `revisions`, there is another page.
	 */
	rev: number;
	/** Those after `after`, oldest first, up to a page. None means nothing new. */
	revisions: Revision[];
	/**
	 * The caller's place is not one of this log: another lineage, or a revision the log
	 * does not have. `revisions` is empty; the caller reads the project again and goes on
	 * from `rev` and `lineage`.
	 */
	reset?: boolean;
	/**
	 * The workspace state, where the caller named a `state_after` that is no longer the
	 * state's `state_rev`.
	 */
	state?: WorkspaceState | null;
};

/** A change to state Studio holds, sent to `POST /workspace/projects/{project}/commands`. */
export type Command = {
	protocol: 1;
	/** Chosen by the caller: the idempotency key. A retry resends the identical body. */
	id: string;
	/** The operation, such as `artifacts.register`. */
	op: string;
	/** Every resource the command changes or depends on, pinned: the stale check. */
	targets?: Target[];
	/** Advisory: the latest revision the caller saw. */
	base_rev?: number | null;
	/**
	 * The operation's arguments. This model does not check them: an operation's own
	 * argument model types a reference that it stores as `Target`, never `ResourceRef`,
	 * so that a reference being created is checked in full.
	 */
	args?: { [key: string]: unknown };
};

/** Why a command was rejected. */
export type CommandError = {
	/**
	 * One of the codes of protocol 1, or one a newer Studio added: a reader accepts any
	 * string. An unknown code is still a rejection: the command did not take effect.
	 */
	code: "invalid" | "not_found" | "stale" | "gone" | "conflict" | "not_owner" | "denied" | "expired" | "unavailable" | (string & Record<never, never>);
	message: string;
	/**
	 * What the caller needs to try again, such as the targets' current versions
	 * for `stale`.
	 */
	current?: { [key: string]: unknown } | null;
};

export type CompareRequest = {
	job_ids: number[];
	name?: string;
	unit?: "split" | "record" | "group" | null;
	seed?: number | null;
	bootstrap_unit?: "record" | "group" | null;
	bootstrap_seed?: number | null;
};

export type Dataset = {
	id: number;
	name: string;
	/** The absolute path of a path import, or the file name of a text import. */
	source: string;
	record_count: number;
};

export type DatasetInfo = {
	kind: "dataset";
	name: string;
	/**
	 * The path or file name it was imported from. An agent session is given the file name
	 * alone.
	 */
	source: string;
	record_count: number;
	created: string | null;
	made_by: Attribution | null;
};

/** A record of a dataset (v1 calls it `Record`). */
export type DatasetRecord = {
	id: string;
	sequence: string;
	/** Text, so that labels and numerical precision survive import. */
	target: string | null;
	group: string | null;
	split: string | null;
};

export type EmbeddingRequest = {
	model: string;
	records: SequenceRecord[];
	level?: "sequence" | "nucleotide" | "both";
	depth?: number | null;
};

export type Experiment = {
	id: number;
	name: string;
	dataset_id: number;
	artifacts: Artifact[];
};

export type ExperimentInfo = {
	kind: "experiment";
	name: string;
	dataset: ResourceRef;
	artifacts: ResourceRef[];
	created: string | null;
	made_by: Attribution | null;
};

/** A PNG, JPEG or SVG file. */
export type Figure = {
	lineage: string;
	rev: number;
	/** The file, pinned to the hash of the bytes that were read for this answer. */
	ref: ResourceRef;
	/**
	 * Of the reference asked: `gone` where it names another version than this one,
	 * which is the latest.
	 */
	state: "current" | "stale" | "gone" | "missing" | "unresolved";
	/** Sentences for the person: what they must know about the file and the answer. */
	notes: string[];
	/** What the file is. A reader does not show one that it does not know. */
	media_type: "image/png" | "image/jpeg" | "image/svg+xml" | (string & Record<never, never>);
	/**
	 * Of a PNG or JPEG, in its own pixels, the sides as a window shows them where an Exif
	 * orientation turns the picture. Null for an SVG, which the window measures.
	 */
	width: number | null;
	/** The same. */
	height: number | null;
	/**
	 * The file's bytes in base64, unchanged. Nothing in them is trusted: a reader shows
	 * them as an image, and never makes an SVG part of its own page.
	 */
	data: string;
};

/** One folder. */
export type FileList = {
	lineage: string;
	/** The answer is no older than this revision. */
	rev: number;
	/** As it was asked for; empty for the top. */
	folder: string;
	/** Entries of the folder, those of other pages too. */
	total: number;
	/**
	 * Entries that are not listed, here or on another page: what the watcher does not
	 * look at, such as `.git`.
	 */
	left_out: number;
	/** Folders first, then by name. */
	items: ListedFile[];
	/** Send as `after` for the next page; null at the end. */
	next: string | null;
};

/** The files of the whole folder whose path has every word that was looked for. */
export type FileMatches = {
	lineage: string;
	rev: number;
	/** Files that were found, of which `items` are the best. */
	total: number;
	/**
	 * False where not all of the folder was looked through, for its size or for a folder
	 * in it that could not be read.
	 */
	whole: boolean;
	/** Best first. */
	items: FoundFile[];
};

export type FoundFile = {
	/** As the disk has it. Bytes that are no text show as U+FFFD; `ref` is then null. */
	name: string;
	/**
	 * `isd://<project>/file/<path>`, unpinned, with the name to show. Null where no
	 * reference can hold the name: bytes that are no text, a backslash, or a drive letter at
	 * the start of the path.
	 */
	ref: ResourceRef | null;
	kind: "folder" | "file" | "link" | "other" | (string & Record<never, never>);
	/** Bytes of a file; null for what is no file. */
	size: number | null;
	/**
	 * When a file was last written, as `…+00:00`; null for what is no file, and where
	 * the disk says a time that no date holds.
	 */
	changed_at: string | null;
	/**
	 * Which viewer opens a file, by the suffix of its name; null where none does. A
	 * viewer that a newer Studio added is any string: the window shows the file's details.
	 */
	viewer: "table" | "text" | "document" | "figure" | "arrays" | "structure" | "sequences" | (string & Record<never, never>) | null;
	/** The name begins with a dot. */
	hidden: boolean;
	/**
	 * The artifact that is registered at this path, pinned at its latest, with its
	 * label; the newest where several are.
	 */
	artifact: ResourceRef | null;
	/** The folder that it is in, from the top, with `/`; empty at the top. */
	folder: string;
};

export type InspectInput = {
	sae: string;
	feature: number;
	sequence: string;
	stages?: number[] | null;
	attention_layer?: number;
	attention_head?: number;
	structure?: string | null;
};

export type Job = {
	id: number;
	project_id: number | null;
	operation: string;
	device: string;
	status: "queued" | "running" | "succeeded" | "failed" | "cancelled";
	progress: number;
	message: string;
	result: { [key: string]: unknown } | null;
	error: string | null;
	parameters: { [key: string]: unknown };
};

/**
 * A job of the project, or its run, which are one computation (ADR 0003, section 6).
 * As far as Studio can tell them, places on a computer are cut to their last name and
 * what is shaped like a secret is left out; this is best effort.
 */
export type JobInfo = {
	kind: "job" | "run";
	/** Null where no number of this project's jobs reads this run back. */
	job: ResourceRef | null;
	/** Null for a job that has no run record. */
	run: ResourceRef | null;
	operation: string;
	status: "queued" | "running" | "succeeded" | "failed" | "cancelled" | (string & Record<never, never>);
	progress: number;
	message: string;
	/** Why it failed. */
	error: string | null;
	/** Who asked for it; of the kind `unknown` where that was not recorded. */
	actor: Actor;
	/**
	 * When it was asked for, and then when it started and ended. Null where it has not
	 * happened or was not recorded.
	 */
	queued: string | null;
	started: string | null;
	finished: string | null;
	device: string | null;
	/** What it read of the project, as pinned when it was asked for. */
	inputs: ResourceRef[];
	models: ResourceRef[];
	parameters: { [key: string]: unknown };
	/** The experiments and artifacts that it made in the project. */
	outputs: ResourceRef[];
	/** What it answered, whole; null where it has answered nothing. */
	result: { [key: string]: unknown } | null;
	/**
	 * The job has ended and the project has not recorded the end yet, so `outputs` and
	 * `finished` are not there yet: it does not say that the job made nothing.
	 */
	unrecorded?: boolean;
};

export type Label = {
	text: string;
	/**
	 * Null where it is not recorded, which counts as the person's. To an agent, a label
	 * that `local` set counts as the person's too (ADR 0008). This is who the log says set
	 * it, which is not always whose it counts as: after an approved change of a label that was
	 * protected from its sender, it goes on counting as whose it was (ADR 0011).
	 */
	set_by: Attribution | null;
};

export type ListedArtifact = {
	kind: "artifact";
	ref: ResourceRef;
	state: "current" | "stale" | "gone" | "missing" | "unresolved";
	name: string;
	artifact_kind: string;
	experiment: ResourceRef;
	storage: "project" | "external";
	/**
	 * As `ArtifactInfo.path`: in the project folder, or absolute for an external file,
	 * which an agent session is not given. A file of the project is what a `file/…`
	 * reference of this path names.
	 */
	path: string | null;
};

export type ListedDataset = {
	kind: "dataset";
	ref: ResourceRef;
	name: string;
	record_count: number;
};

export type ListedExperiment = {
	kind: "experiment";
	ref: ResourceRef;
	name: string;
	dataset: ResourceRef;
};

/** One entry of a folder. */
export type ListedFile = {
	/** As the disk has it. Bytes that are no text show as U+FFFD; `ref` is then null. */
	name: string;
	/**
	 * `isd://<project>/file/<path>`, unpinned, with the name to show. Null where no
	 * reference can hold the name: bytes that are no text, a backslash, or a drive letter at
	 * the start of the path.
	 */
	ref: ResourceRef | null;
	kind: "folder" | "file" | "link" | "other" | (string & Record<never, never>);
	/** Bytes of a file; null for what is no file. */
	size: number | null;
	/**
	 * When a file was last written, as `…+00:00`; null for what is no file, and where
	 * the disk says a time that no date holds.
	 */
	changed_at: string | null;
	/**
	 * Which viewer opens a file, by the suffix of its name; null where none does. A
	 * viewer that a newer Studio added is any string: the window shows the file's details.
	 */
	viewer: "table" | "text" | "document" | "figure" | "arrays" | "structure" | "sequences" | (string & Record<never, never>) | null;
	/** The name begins with a dot. */
	hidden: boolean;
	/**
	 * The artifact that is registered at this path, pinned at its latest, with its
	 * label; the newest where several are.
	 */
	artifact: ResourceRef | null;
};

/** A job without its parameters and result, which `resource` gives. */
export type ListedJob = {
	kind: "job";
	/** The job's reference; its run's where no job reference reads the run back. */
	ref: ResourceRef;
	run: ResourceRef;
	operation: string;
	status: "queued" | "running" | "succeeded" | "failed" | "cancelled" | (string & Record<never, never>);
	actor: Actor;
	queued: string | null;
};

/** A record without its sequence, which `resource` gives. */
export type ListedRecord = {
	kind: "record";
	ref: ResourceRef;
	position: number;
	id: string;
	/** Of its sequence. */
	length: number;
	target: string | null;
	group: string | null;
	split: string | null;
};

/** A frozen selection without its items, which `resource` gives. */
export type ListedSelection = {
	kind: "selection";
	ref: ResourceRef;
	source: ResourceRef;
	summary: string;
};

/** `GET /workspace/projects/{project}/resources`: one page of a list. */
export type Listing = {
	lineage: string;
	rev: number;
	/** How many the whole list holds, on this and other pages. */
	total: number;
	/** Records in the order of their dataset, others in the order they were made. */
	items: (ListedDataset | ListedRecord | ListedExperiment | ListedArtifact | ListedSelection | ListedJob)[];
	/** Send it as `after` for the next page; null on the last. */
	next: number | null;
};

/** A selection by an actor other than the person, kept on the resource it marks. */
export type Mark = {
	id: string;
	source: ResourceRef;
	items: ResourceRef[];
	summary: string;
	actor: Actor;
};

/** A mark, standing or not: a mark does not change. */
export type MarkInfo = {
	kind: "mark";
	source: ResourceRef;
	items: ResourceRef[];
	summary: string;
	actor: Actor;
	/** The person hid it. */
	dismissed: boolean;
	/** A later mark of its sender on the same resource took its place. */
	replaced: boolean;
};

export type ModelChain = {
	id: string;
	/** In the order of the file, missing ones in their places. */
	residues: ModelResidue[];
	/** Missing residues whose place in the chain the file does not tell. */
	unplaced: ModelResidue[];
};

export type ModelMap = {
	/**
	 * `proposed`: Studio aligned the sequences just now, and no person has confirmed
	 * it. A reader treats a value that it does not know as not confirmed either.
	 */
	by: "proposed" | (string & Record<never, never>);
	runs: ModelMapRun[];
	chains: ModelMapChain[];
};

/** What a person must know of the proposal for one chain. */
export type ModelMapChain = {
	chain: string;
	/** Why nothing or only part is proposed, as sentences; often empty. */
	note: string;
	/**
	 * Residues of the polymer with coordinates that are in no run: nucleotides, and those
	 * whose chemistry is not known.
	 */
	left_out: string[];
	/** Residues that equally good alignments put in different places, or leave out. */
	ambiguous: string[];
	/** Residues in the runs whose base is not that of their position. */
	differing: number;
};

/** Consecutive residues at consecutive record positions from `start`. */
export type ModelMapRun = {
	chain: string;
	from: string;
	to: string;
	start: number;
};

export type ModelResidue = {
	/** The author's, with its insertion code: `52A`. */
	number: string;
	name: string;
	/**
	 * The base or amino acid, or that of the parent; `N` or `X` where the file does
	 * not say, and empty for water and other residues.
	 */
	letter: string;
	/** A value that a reader does not know is treated as `other`. */
	kind: "nucleotide" | "amino" | "other" | (string & Record<never, never>);
	water: boolean;
	modified: boolean;
	/**
	 * In the record, as proposed. A missing residue has the position it aligns to, and is
	 * in no run of the map.
	 */
	position: number | null;
	/**
	 * `[name, element, x, y, z]`, in ångströms. Empty for a residue that the file names
	 * as missing.
	 */
	atoms: [string, string, number, number, number][];
};

/** The first model of a `.pdb`, `.ent`, `.cif` or `.mmcif` file. */
export type ModelStructure = {
	lineage: string;
	rev: number;
	/** The file, pinned to the hash of the bytes that were read for this answer. */
	ref: ResourceRef;
	/**
	 * Of the reference asked: `gone` where it names another version than this one,
	 * which is the latest.
	 */
	state: "current" | "stale" | "gone" | "missing" | "unresolved";
	/** The record that was asked about, pinned; null where none was. */
	record: ResourceRef | null;
	/** The same, of `of`. */
	record_state: "current" | "stale" | "gone" | "missing" | "unresolved" | null;
	/** Sentences for the person: what they must know about the file and the answer. */
	notes: string[];
	kind: "model";
	chains: ModelChain[];
	/** Null where no record was asked about. */
	map: ModelMap | null;
};

/** A resource open in the workspace. */
export type OpenTab = {
	ref: ResourceRef;
	/** The viewer's name, such as `figure` or `table`. */
	viewer: string;
	/** Who opened it, when it was not the person. */
	opened_by?: Actor | null;
	/**
	 * For a tab another actor opened: whether it has been in front of its group. Null for
	 * a session that may not see the person's view.
	 */
	visited?: boolean | null;
};

/** A PNG, JPEG or SVG file of the project's folder that a document names by a path. */
export type Picture = {
	/** What the file is, as in a figure's answer, like the three that follow. */
	media_type: "image/png" | "image/jpeg" | "image/svg+xml" | (string & Record<never, never>);
	width: number | null;
	height: number | null;
	data: string;
	/**
	 * The artifact whose file this is, where the project has one: the newest of that
	 * path, pinned to the hash of the bytes here. Null where no artifact has that path.
	 */
	ref: ResourceRef | null;
};

export type PredictionRecord = {
	id: string;
	sequence: string;
	variants?: Substitution[] | null;
};

export type PredictionRequest = {
	model: string;
	workflow: string;
	records: PredictionRecord[];
	seed?: number | null;
	depth?: number | null;
	precision?: "float32" | "bfloat16" | null;
};

export type Project = {
	id: number;
	name: string;
};

/** `GET /workspace/projects/{id}`. */
export type ProjectDetail = {
	id: number;
	name: string;
	datasets: Dataset[];
	experiments: Experiment[];
};

export type RecordInfo = {
	kind: "record";
	dataset: ResourceRef;
	/** 1 for the dataset's first record. */
	position: number;
	record: DatasetRecord;
	/** For a region or a pair, the characters of the sequence that it covers. */
	part?: string | null;
};

/** `GET /workspace/projects/{project}/resolve`. */
export type Resolution = {
	lineage: string;
	rev: number;
	/**
	 * For a reference, one. For a mention, everything it names, which may be nothing: the
	 * person picks among several. For a mention that is being typed (`complete`), what it
	 * may become, best first, up to as many as were asked.
	 */
	matches: Resolved[];
	/** With `complete`: there is more than what is listed, or there may be. */
	more?: boolean;
	/**
	 * With `complete` and `near=1`, where nothing in `matches` is what was typed,
	 * by name or by label: up to 5 other things that may have been meant, best first. Those
	 * that differ only in accents, leading zeros or separators are offered beside other
	 * matches, those with slips only where `matches` is empty or holds only the record of
	 * an unfinished stretch. Else empty. Records are left out, all of them, where Studio did
	 * not look through them, as among more than 1,000,000 or past about a second.
	 */
	near?: Resolved[];
};

/** One thing that a reference or a mention names. */
export type Resolved = {
	/**
	 * Pinned at the latest version when it was asked without a pin and `state` is
	 * `current`; else as it was asked.
	 */
	ref: ResourceRef;
	state: "current" | "stale" | "gone" | "missing" | "unresolved";
	/**
	 * For a record or a part of it, its dataset, with the name to show for it: the
	 * datasets that hold one record ID tell them apart.
	 */
	within?: ResourceRef | null;
	/**
	 * With `complete`: the name it is shown by does not say which is meant, since
	 * something else that the reader sees has it too, so more has to be said, such as a
	 * record's dataset. False where it is left out.
	 */
	shared?: boolean;
};

/** `GET /workspace/projects/{project}/resource`. */
export type Resource = {
	lineage: string;
	rev: number;
	/** The resource, or the part of it that was asked for, pinned at the latest version. */
	ref: ResourceRef;
	/** Of the reference that was asked. What follows is the latest, whatever it says. */
	state: "current" | "stale" | "gone" | "missing" | "unresolved";
	label: Label | null;
	info: DatasetInfo | RecordInfo | ExperimentInfo | ArtifactInfo | MarkInfo | SelectionInfo | JobInfo;
	/**
	 * The marks on the resource, or on the one the part is in, in the order they were
	 * made: those that stand, and those that the person hid.
	 */
	marks?: ResourceMark[];
};

/** A mark as it is listed with the resource it is on. */
export type ResourceMark = {
	id: string;
	source: ResourceRef;
	items: ResourceRef[];
	summary: string;
	actor: Actor;
	/** The person hid it, and can show it again. */
	dismissed: boolean;
};

/**
 * A reference on the wire: its URI and the text to show for it.
 *
 * The URI is the identity. This model is the reader's: it checks spelling and what
 * could name a place outside the project, and no more (`docs/development/workspace-protocol.md`
 * has the rule). A reference it understands is stored in canonical spelling (the
 * escapes are rewritten, nothing else changes); one it does not understand, such as a
 * kind a newer Studio added, is kept exactly as written. The parsed reference says
 * `unknown` for such a reference, and it resolves as `unresolved`. The label is only
 * for display.
 */
export type ResourceRef = {
	/** `isd://<project>/<kind>/<id>[…][?v=<version>]` or `isd:<kind>/<id>[…]`. */
	uri: string;
	/** Display text, such as `RNA-001:35-52`. Not part of the identity. */
	label?: string | null;
};

/** What came of a command. */
export type Result = {
	protocol?: 1;
	/** The command's ID. */
	command: string;
	/**
	 * `applied`, `rejected` or `pending_approval`, or a status a newer Studio
	 * added: a reader accepts any string. An unknown status means the command is not known
	 * to have applied, so the client reads the state again.
	 */
	status: "applied" | "rejected" | "pending_approval" | (string & Record<never, never>);
	/**
	 * The revision the command made, when it made one. Null also where it is not stored
	 * yet, as a cancel that did not wait for the project's writes can be: send the same ID
	 * again, or read the job.
	 */
	rev: number | null;
	/** The resources it made or changed, pinned. */
	refs: ResourceRef[];
	/** Set when, and only when, the command was rejected. */
	error: CommandError | null;
	/** The approval to follow, when the status is `pending_approval`. */
	approval_id?: string | null;
	/** True when this is the stored result of a command ID the service already knew. */
	replayed?: boolean;
	/**
	 * For a command that only sets the view, what it did (ADR 0003, section 5). Null for
	 * any other command, and for the `workspace.focus` of a session that may not see the
	 * person's view, which is not told whether it was shown (ADR 0012, point 5).
	 */
	effect?: "opened" | "closed" | "shown" | "asked" | "highlighted" | "set" | "selected" | "marked" | "frozen" | (string & Record<never, never>) | null;
};

/**
 * What the change stream sends for each revision.
 *
 * It never holds file contents.
 */
export type Revision = {
	rev: number;
	/** Names the log. `r<rev>.<lineage>` is the revision as a version in a reference. */
	lineage: string;
	/** When it was made, in UTC. */
	time: string;
	actor: Actor;
	/** The command that made it, if one did (a finished job or the watcher did not). */
	command: string | null;
	/** The operation, such as `artifacts.register` or `files.changed`. */
	op: string;
	/** What changed, pinned, up to a cap. */
	refs: ResourceRef[];
	/** How many changed references are not listed in `refs`. */
	more: number;
	/**
	 * For a change the watcher recorded: the agent session seen at the same time. The
	 * interface may say "probably the agent", never that it was.
	 */
	observed_actor?: Actor | null;
};

/** The first structure of a `.dbn`, `.ct` or `.bpseq` file. */
export type SecondaryStructure = {
	lineage: string;
	rev: number;
	/** The file, pinned to the hash of the bytes that were read for this answer. */
	ref: ResourceRef;
	/**
	 * Of the reference asked: `gone` where it names another version than this one,
	 * which is the latest.
	 */
	state: "current" | "stale" | "gone" | "missing" | "unresolved";
	/** The record that was asked about, pinned; null where none was. */
	record: ResourceRef | null;
	/** The same, of `of`. */
	record_state: "current" | "stale" | "gone" | "missing" | "unresolved" | null;
	/** Sentences for the person: what they must know about the file and the answer. */
	notes: string[];
	kind: "secondary";
	name: string;
	/** As written; empty where the file gives none. */
	sequence: string;
	length: number;
	/** `[i, j]` with `1 <= i < j <= length`. */
	pairs: [number, number][];
	/** A CT file's natural numbers, where any differs from the position. */
	numbering: number[] | null;
	/** How many structures the file has. */
	entries: number;
	/**
	 * Whether length and sequence are the record's, U and T and case aside; with no
	 * sequence in the file, the length alone. Null where no record was asked about.
	 */
	matches: boolean | null;
};

/** The person's selection, or a frozen one. */
export type SelectionInfo = {
	kind: "selection";
	source: ResourceRef;
	items: ResourceRef[];
	shape: SelectionShape | null;
	summary: string;
};

/**
 * A selection a view cannot list as items, in the view's data coordinates.
 *
 * For an image the coordinates are its pixels.
 */
export type SelectionShape = {
	/**
	 * `range`, `rect` or `lasso`, or a shape a newer Studio added: a reader accepts
	 * any string. In a `WorkspaceSelection` an unknown shape is read as no shape, because
	 * its other fields are the newer shape's own.
	 */
	type: "range" | "rect" | "lasso" | (string & Record<never, never>);
	/** The names of the axes the coordinates are on. */
	axes: string[];
	/** Numbers, or for a lasso a list of points; the viewer defines them. */
	coords: (number | number[])[];
};

/** Some records of a FASTA file. */
export type SequenceFile = {
	lineage: string;
	rev: number;
	/** The file, pinned to the hash of the bytes that were read. */
	ref: ResourceRef;
	/**
	 * Of the reference asked: `gone` where it names another version than this one,
	 * which is the latest.
	 */
	state: "current" | "stale" | "gone" | "missing" | "unresolved";
	/** Sentences for the person: what they must know about the file and the answer. */
	notes: string[];
	/**
	 * What most of the file is. A reader treats one that it does not know as
	 * `other`.
	 */
	letters: "rna" | "dna" | "protein" | "other" | (string & Record<never, never>);
	/**
	 * More than one record, all of the same length, and at least one gap (`-` or
	 * `.`) in the file.
	 */
	aligned: boolean;
	/** The records of the file. */
	records: number;
	/**
	 * Those that `find` leaves: those whose line of a name has all its words. All of
	 * them without one.
	 */
	total: number;
	/**
	 * How many of `total` have all the words of `find` in the name itself; null
	 * without `find`.
	 */
	named: number | null;
	/** Of the lengths in letters, of all records; 0 where there are none. */
	shortest: number;
	longest: number;
	sum: number;
	/** The place, from 0, of the first row among the records that `find` leaves. */
	from: number;
	/**
	 * Fewer than were asked for where their letters would be more than an answer has,
	 * and never none while `from` is below `total`.
	 */
	rows: SequenceRow[];
};

/** One place where the motif stands. */
export type SequenceHit = {
	/** The record, from 1. */
	nth: number;
	name: string;
	/**
	 * The first letter and the last, from 1, both in it, counted in the letters of the
	 * record as they stand in the file; in an alignment, its columns.
	 */
	from: number;
	to: number;
	/**
	 * `-` where the reverse complement of the motif stands here, on the strand of the
	 * file.
	 */
	strand: "+" | "-" | (string & Record<never, never>);
	/** `name` is longer than this; absent where it is not. */
	cut?: boolean;
};

/** Where a motif stands, some places at a time. */
export type SequenceHits = {
	lineage: string;
	rev: number;
	ref: ResourceRef;
	state: "current" | "stale" | "gone" | "missing" | "unresolved";
	notes: string[];
	/** In the order of the records, then by `from`, and of one place `+` first. */
	hits: SequenceHit[];
	/** How many there are from where this answer began, as far as it was looked. */
	counted: number;
	/**
	 * Whether it was looked to the end of the file, or of the record of `nth`; false
	 * where `until` is before that end.
	 */
	whole: boolean;
	/**
	 * What `after` takes to go on from here; null where there is nothing more before
	 * the end, or before `until`.
	 */
	next: string | null;
};

export type SequenceInput = {
	id: string;
	sequence: string;
};

export type SequenceRecord = {
	id: string;
	sequence: string;
};

/** One record of the file, with the letters that were asked for. */
export type SequenceRow = {
	/** Which record of the file it is, from 1, whatever `find` says. */
	nth: number;
	/**
	 * The line of its name up to the first blank or tab, without the `>`; empty where
	 * the line has none, and for a file without such a line.
	 */
	name: string;
	/** The rest of that line. */
	about: string;
	/** The letters of the record. */
	length: number;
	/**
	 * How many of them are G or C, small ones too; null for proteins and other
	 * letters.
	 */
	gc: number | null;
	/** How many are A, C, G, T or U; null for proteins and other letters. */
	known: number | null;
	/** A structure in brackets follows the sequence. */
	folded: boolean;
	/**
	 * The letters from `left` on, `across` of them at most, as they are written; one
	 * that is not printable ASCII is `?`.
	 */
	sequence: string;
	/**
	 * The signs of the brackets under those letters; null where `folded` is false, and
	 * where `across` is 0.
	 */
	structure: string | null;
	/** `name` or `about` is longer than this; absent where neither is. */
	cut?: boolean;
};

/**
 * Something to show the person at once: a highlight, or a request to look at what a
 * session or `local` did not get to show (ADR 0003, sections 4 and 5). It is sent to
 * the person and `local` on the stream, is not kept, and may be dropped.
 */
export type Signal = {
	kind: "highlight" | "focus_request" | (string & Record<never, never>);
	actor: Actor;
	refs: ResourceRef[];
};

export type SplitOptions = {
	strategy?: "random" | "group" | "similarity" | "predefined";
	seed?: number;
	train_fraction?: number;
	validation_fraction?: number;
	/** Similarity split: link records whose aligned identity over the shorter sequence is at least this value. */
	similarity_threshold?: number;
	/**
	 * Ignored. Accepted for requests written for Studio 0.5, whose similarity split compared k-mer sets; a similarity split that receives it says so in its warnings.
	 * @deprecated
	 */
	kmer_size?: number | null;
	/** Similarity split in a training job: the most alignment work to accept, in dynamic-programming cells (default 300000000000, about a minute on one fast core). A split whose work is larger is refused before it starts. Raising it accepts a proportionally longer job, which reports its progress and can be cancelled. The split preview always uses the default. */
	similarity_work_limit?: number | null;
};

export type Substitution = {
	position: number;
	ref: string;
	alt: string;
};

/** One page of a CSV or TSV file. */
export type Table = {
	lineage: string;
	rev: number;
	/** The file, pinned to the hash of the bytes that the rows are from. */
	ref: ResourceRef;
	/**
	 * Of the reference asked: `gone` where it names another version than this one,
	 * which is the latest.
	 */
	state: "current" | "stale" | "gone" | "missing" | "unresolved";
	/** Sentences for the person: what they must know about the file and the answer. */
	notes: string[];
	columns: TableColumn[];
	/** All data rows. */
	rows_in_file: number;
	/**
	 * The sign before a number's fraction: `,` where the file may write `1,5` as a
	 * number, as one that is parted by semicolons does.
	 */
	decimal: "." | ",";
	/** Those that `find` left. */
	total: number;
	/** The place of the first row here among the `total`, from 0. */
	from: number;
	/**
	 * The place among the `total`, from 0, of the row that `row` asked for; null
	 * where none was asked for, or it is not among them. `from` is then the largest
	 * multiple of `limit` at or before it; a page that is cut short can end before it.
	 */
	at: number | null;
	/**
	 * Where each row that `places` asked for stands among the `total`, from 0, in
	 * the order asked; null for one that is not among them. Null where none were asked.
	 */
	places: (number | null)[] | null;
	/**
	 * Fewer than were asked for where the page would be too large, and never none
	 * while `from` is below `total`.
	 */
	rows: TableRow[];
};

export type TableColumn = {
	/** As the file names it: empty where it does not, and two can have the same name. */
	name: string;
	/**
	 * `number` where every cell of the first 10,000 rows that is not a word for
	 * nothing reads as one. A value that a reader does not know is treated as `text`.
	 */
	kind: "number" | "text" | (string & Record<never, never>);
	/**
	 * The characters of the longest cell of the column in the whole file, the name not
	 * counted; 0 where there is none, and no more than a cell of an answer has.
	 */
	longest: number;
};

export type TableRow = {
	/** The data row of the file, from 1, whatever order the rows are shown in. */
	row: number;
	/** One for each column, as written in the file, without the quotes of its format. */
	cells: string[];
	/**
	 * The columns, from 0, whose cell is longer than what is given here; absent where
	 * none. With `whole` a cell is cut only where its row alone is more than a page.
	 */
	cut?: number[];
};

/**
 * A reference in a command: it is being created, so it is checked in full.
 *
 * A kind, a nesting or a version form that protocol 1 does not have is `invalid`
 * here, and so is an unknown field, as in the command. Every other reference in the
 * protocol is read, and is checked for spelling only.
 */
export type Target = {
	/** `isd://<project>/<kind>/<id>[…][?v=<version>]` or `isd:<kind>/<id>[…]`. */
	uri: string;
	/** Display text, such as `RNA-001:35-52`. Not part of the identity. */
	label?: string | null;
};

/** Some lines of a file that is text. */
export type TextFile = {
	lineage: string;
	rev: number;
	/** The file, pinned to the hash of the bytes that the lines are from. */
	ref: ResourceRef;
	/**
	 * Of the reference asked: `stale` where it names this version and the file has
	 * more by now (`more`), `gone` where it names another version than this one.
	 */
	state: "current" | "stale" | "gone" | "missing" | "unresolved";
	/** Sentences for the person: what they must know about the file and the answer. */
	notes: string[];
	/**
	 * The file has more bytes than this version: it grew while it was read, or since.
	 * Absent where it has not.
	 */
	more?: boolean;
	lines_in_file: number;
	/**
	 * Letters of the longest line of the file as it is shown, and no more than a line of
	 * an answer has unless `whole` was asked.
	 */
	longest: number;
	/**
	 * The bytes in UTF-8 of the text of all lines of the file as they are shown, whole
	 * and without the ends of the lines.
	 */
	size: number;
	/**
	 * How the bytes of the file were taken for lines: the encoding, and what ends a line.
	 * Where a longer version has another one, its first lines can be other ones too.
	 */
	read_as: string;
	/**
	 * The number, from 0, of the first line here; with `only`, its place among the
	 * lines that have what `find` asked for.
	 */
	from: number;
	/**
	 * Fewer than were asked for where the answer would be too large, and never none
	 * while `from` is below `lines_in_file`, or with `only` below `found_total`.
	 */
	lines: TextLine[];
	/**
	 * The numbers, from 0, of lines that have what `find` asked for: all of them where
	 * they are 10,000 or fewer, and else 10,000 around the line `near`; null where
	 * nothing was asked.
	 */
	found: number[] | null;
	/**
	 * For each line in `found`, how many places in it have what `find` asked for:
	 * from the left, none over the one before, in the text as it is shown, whole. Null where
	 * each has one, and where nothing was asked.
	 */
	found_times: number[] | null;
	/** How many lines of the file have it before the first one in `found`. */
	found_before: number | null;
	/** How many lines of the file have it. */
	found_total: number | null;
	/**
	 * Where `found` does not name all of them: the stretches of the file that have
	 * any, each `[from, to)` in line numbers. A stretch is no finer than some tens of KiB
	 * of the file, and those that touch are one. Null where `found` has them all, and
	 * where nothing was asked.
	 */
	found_along: [number, number][] | null;
	/** How many places have it in the lines before the first one in `found`. */
	times_before: number | null;
	/** How many places of the file have it. */
	times_total: number | null;
};

export type TextLine = {
	/**
	 * As a terminal would be left showing it: without colour codes, and of a line that
	 * CRs overwrote, its last state. Without the end of the line.
	 */
	text: string;
	/** The line is longer than this; absent where it is not. */
	cut?: boolean;
	/**
	 * The number, from 0, of the line in the file, where the lines of the answer are
	 * only those with what `find` asked for (`only`); absent otherwise.
	 */
	at?: number;
};

export type TrainRequest = {
	dataset_id: number;
	model?: string;
	depth?: number | null;
	task: "classification" | "regression";
	architecture?: "linear" | "mlp";
	split?: SplitOptions;
	epochs?: number;
	learning_rate?: number;
	hidden_size?: number;
	name?: string;
};

/** `GET /workspace/projects/{project}/versions`: the versions of one artifact. */
export type VersionList = {
	lineage: string;
	rev: number;
	/** The artifact, at its latest. */
	ref: ResourceRef;
	/** Newest first. */
	versions: ArtifactVersion[];
	/** How many older ones are not listed. */
	more?: number;
};

/** The person's selection, or a frozen copy of it. */
export type WorkspaceSelection = {
	/** `current`, or the ULID of a frozen selection. */
	id: string;
	/** The view it was made in. */
	source: ResourceRef;
	/** Records, regions, pairs, residues, features, rows and points. */
	items: ResourceRef[];
	/**
	 * The shape, for a selection that cannot list its items. A shape of a type this
	 * reader does not know is no shape.
	 */
	shape: SelectionShape | null;
	summary: string;
};

/** What the person has in front of them: one per project. */
export type WorkspaceState = {
	/**
	 * The log that `rev` and `state_rev` are numbers of. The caller sends it back with
	 * `state_after`.
	 */
	lineage: string;
	/** Counts changes to this state; view operations change it, not `rev`. */
	state_rev: number;
	/** The project revision this state is consistent with. */
	rev: number;
	/** The person's focus. */
	focus: ResourceRef | null;
	/**
	 * Whose request the person's focus follows: the session that they follow and that
	 * moved it, and null where the person set it (ADR 0012, point 5).
	 */
	focus_by?: Actor | null;
	open: OpenTab[];
	/** The person's switch: null, or one session ID. */
	follow_agent: string | null;
	/** Set by the desktop while keyboard focus is in the canvas. */
	follow_paused: boolean;
	/**
	 * Follow's tab: one of the person's, named as that tab's `ref` is, which a followed
	 * request gave them and which they have done nothing with. The next followed request that
	 * needs a tab takes its place. Sent to the person and `local` only: a session that may
	 * see the person's view sees it as their tab.
	 */
	follow_tab?: ResourceRef | null;
	/** The person's; the only current selection. */
	selection: WorkspaceSelection | null;
	/**
	 * The marks that have not been dismissed. A dismissed mark leaves the state but
	 * still resolves, and `workspace.get` lists it with its resource, so the person can
	 * show it again.
	 */
	marks: Mark[];
};

/**
 * What is attached to a message from the workspace: the project revision, `state_rev`,
 * the person's focus and their tabs, pinned when the message is sent or held.
 */
export type WorkspaceView = {
	/** The project, pinned at a revision: `isd://<project>/?v=r<N>.<lineage>`. */
	revision: ResourceRef;
	state_rev: number;
	focus: ResourceRef | null;
	/**
	 * The person's tabs only: those the person opened and those another actor opened
	 * that have since been visited.
	 */
	open: OpenTab[];
};
