// Resource references: the grammar, the parser and the canonical spelling (ADR 0003, section 1; the
// details' "Reference spelling and validity").
//
// This file and src/isd_workspace_protocol/refs.py are two implementations of one specification, and both
// pass the vectors in tests/fixtures/workspace-protocol/refs.json. Neither removes dot segments, so neither
// uses the WHATWG URL parser, which treats ".", "..", "%2e" and "%2e%2e" alike. Keep the files in step: a rule
// changed here changes there and in the vectors. The Python file explains the rules, among them the
// two checks: a reference is checked in full where it is created (parseRef, formatRef, canonicalRef) and for
// spelling only where it is read (readRef), so that a kind, a nesting or a version form a newer Studio adds
// does not stop an older reader.

export type Segment = { kind: string; id: string };

/**
 * A reference taken apart: the project's UUID (null for an installation resource), its kind/ID pairs and its
 * version. `unknown` is true for a reference that was read, is spelled right and fails the full grammar: the
 * reader does not understand it and resolves it as unresolved. Its parts, those of known kinds included, are
 * unchecked text: never resolve them. It cannot be written back (`formatRef` throws a RefError with the
 * reason "unknown"): keep the text that was read.
 */
export type ParsedRef = {
	project: string | null;
	path: Segment[];
	version: string | null;
	unknown: boolean;
};

/** A reference that is invalid. `reason` is a short stable code, shared with the Python parser and the vectors. */
export class RefError extends Error {
	readonly reason: string;
	constructor(reason: string, message: string) {
		super(message);
		this.name = "RefError";
		this.reason = reason;
	}
}

const SCHEME = "isd:";
const UNRESERVED =
	"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~";
const RAW = /^(?:[A-Za-z0-9._~-]|%[0-9A-Fa-f]{2})*$/;
const INT = "[1-9][0-9]{0,14}";
const INT_RE = new RegExp(`^${INT}$`);
const INDEX_RE = new RegExp(`^(?:0|${INT})$`);
const ULID_RE = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
const UUID_RE =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const RANGE_RE = new RegExp(`^(${INT})-(${INT})$`);
const RESIDUE_NUMBER = "(?:0|-?[1-9][0-9]{0,14})[A-Za-z]?";
const RESIDUE_RANGE_RE = new RegExp(
	`^(${RESIDUE_NUMBER})-(${RESIDUE_NUMBER})$`,
);
const LINEAGE = "[0-9a-hjkmnp-tv-z]{8}";
const REVISION_RE = new RegExp(`^r(${INT})\\.(${LINEAGE})$`);
const SHA256_RE = /^sha256:[0-9a-f]{64}$/;
// How a reader spells a kind it may not know, and a version in a form it may not know.
const KIND_RE = /^[a-z][a-z0-9_-]*$/;
const VERSION_RAW = /^(?:[A-Za-z0-9._~:-]|%[0-9A-Fa-f]{2})+$/;
const LONE_SURROGATE =
	/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

const PROJECT_ROOTS = new Set([
	"dataset",
	"file",
	"artifact",
	"experiment",
	"job",
	"run",
	"selection",
	"mark",
]);
const INSTALLATION_ROOTS = new Set(["model", "sae"]);
const PARTS = new Set(["region", "pair", "residue", "row", "point"]);
const CHILDREN: Record<string, Set<string>> = {
	dataset: new Set(["record"]),
	record: new Set(["region", "pair"]),
	file: PARTS,
	artifact: PARTS,
	sae: new Set(["feature"]),
};
export const KINDS: ReadonlySet<string> = new Set([
	...PROJECT_ROOTS,
	...INSTALLATION_ROOTS,
	"record",
	"feature",
	...PARTS,
]);

// Which kinds of version a reference may carry, by the kind it begins with ("" is the project itself).
const VERSIONS: Record<string, string[]> = {
	"": ["revision"],
	dataset: ["sha256"],
	file: ["sha256", "absent"],
	artifact: ["sha256", "revision"],
	experiment: ["revision"],
	job: [],
	run: [],
	selection: [],
	mark: [],
	model: ["opaque"],
	sae: ["opaque"],
};

function encode(text: string): string {
	if (LONE_SURROGATE.test(text))
		throw new RefError("bad_utf8", "A reference must be valid Unicode text");
	if (text === "." || text === "..") return text.replaceAll(".", "%2E");
	let out = "";
	for (const byte of new TextEncoder().encode(text)) {
		const char = String.fromCharCode(byte);
		out +=
			UNRESERVED.includes(char) && byte < 128
				? char
				: `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
	}
	return out;
}

function decode(raw: string, what: string): string {
	if (!RAW.test(raw))
		throw new RefError(
			"bad_encoding",
			`${what} ${JSON.stringify(raw)} has a character that must be percent-encoded, or a bad escape`,
		);
	return decodeEscapes(raw, what);
}

/** The text of `raw` with its escapes decoded; `raw` is already known to be spelled right. */
function decodeEscapes(raw: string, what: string): string {
	const bytes: number[] = [];
	for (let i = 0; i < raw.length; i++) {
		if (raw[i] === "%") {
			bytes.push(Number.parseInt(raw.slice(i + 1, i + 3), 16));
			i += 2;
		} else bytes.push(raw.charCodeAt(i));
	}
	try {
		// ignoreBOM keeps a leading U+FEFF, as Python's utf-8 does.
		return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
			new Uint8Array(bytes),
		);
	} catch {
		throw new RefError(
			"bad_utf8",
			`${what} ${JSON.stringify(raw)} is not valid UTF-8`,
		);
	}
}

function checkFilePath(path: string) {
	const parts = path.split("/");
	if (
		path.startsWith("/") ||
		path.includes("\\") ||
		/^[A-Za-z]:/.test(path) ||
		path.includes("\0") ||
		parts.some((p) => p === "" || p === "." || p === "..")
	)
		throw new RefError(
			"bad_file_path",
			`A file path is relative, written with '/', and has no drive, NUL, or empty, '.' or '..' segment: ${JSON.stringify(path)}`,
		);
}

function checkResidue(text: string) {
	const colon = text.lastIndexOf(":");
	if (colon < 0 || !RESIDUE_RANGE_RE.test(text.slice(colon + 1)))
		throw new RefError(
			"bad_id",
			`A residue is <chain>:<from>-<to> with author numbers, not ${JSON.stringify(text)}`,
		);
}

function checkId(kind: string, value: string) {
	// A file path says so itself.
	if (kind !== "file" && value.includes("\0"))
		throw new RefError(
			"bad_id",
			`An ID has no NUL character: ${JSON.stringify(value)}`,
		);
	let ok: boolean;
	if (
		["dataset", "artifact", "experiment", "job", "row", "point"].includes(kind)
	)
		ok = INT_RE.test(value);
	else if (kind === "feature") ok = INDEX_RE.test(value);
	else if (kind === "run" || kind === "mark") ok = ULID_RE.test(value);
	else if (kind === "selection")
		ok = value === "current" || ULID_RE.test(value);
	else if (kind === "region" || kind === "pair") {
		const match = RANGE_RE.exec(value);
		ok = match !== null;
		if (match) {
			const first = Number(match[1]);
			const second = Number(match[2]);
			ok = kind === "pair" ? first < second : first <= second;
		}
	} else if (kind === "residue") {
		checkResidue(value);
		ok = true;
	} else if (kind === "file") {
		checkFilePath(value);
		ok = true;
	} else if (kind === "model" || kind === "sae")
		// the short name, never a path
		ok =
			value !== "" && value !== "." && value !== ".." && !/[/\\]/.test(value);
	else ok = value !== ""; // record: any non-empty text
	if (!ok)
		throw new RefError(
			"bad_id",
			`${JSON.stringify(value)} is not a valid ${kind} ID`,
		);
}

function checkVersion(path: Segment[], version: string, raw: boolean): string {
	const first = path.length ? path[0].kind : "";
	const allowed = VERSIONS[first];
	if (allowed.includes("opaque")) {
		const text = raw ? decode(version, "A version") : version;
		if (text === "" || text.includes("\0"))
			throw new RefError(
				"bad_version",
				"A version is not empty and has no NUL",
			);
		return text;
	}
	if (
		(allowed.includes("revision") && REVISION_RE.test(version)) ||
		(allowed.includes("sha256") && SHA256_RE.test(version)) ||
		(allowed.includes("absent") && version === "absent" && path.length === 1)
	)
		return version;
	throw new RefError(
		"bad_version",
		`${JSON.stringify(version)} is not a version a ${first || "project"} reference can carry`,
	);
}

function checkPath(project: string | null, path: Segment[]) {
	if (project !== null && !UUID_RE.test(project))
		throw new RefError(
			"bad_project",
			`A project is a lowercase UUID, not ${JSON.stringify(project)}`,
		);
	if (project === null && path.length === 0)
		throw new RefError(
			"bad_form",
			"An installation reference names a resource",
		);
	path.forEach((segment, depth) => {
		if (!KINDS.has(segment.kind))
			throw new RefError(
				"unknown_kind",
				`Unknown kind ${JSON.stringify(segment.kind)}`,
			);
		const allowed =
			depth === 0
				? (project !== null ? PROJECT_ROOTS : INSTALLATION_ROOTS).has(
						segment.kind,
					)
				: (CHILDREN[path[depth - 1].kind]?.has(segment.kind) ?? false);
		if (!allowed)
			throw new RefError(
				"bad_nesting",
				`A ${segment.kind} cannot stand here${depth ? `, inside ${path[depth - 1].kind}` : ""}`,
			);
		checkId(segment.kind, segment.id);
	});
}

/** What a reader checks of a path: its spelling, and no place outside the project. */
function checkSpelling(project: string | null, path: Segment[]) {
	if (project !== null && !UUID_RE.test(project))
		throw new RefError(
			"bad_project",
			`A project is a lowercase UUID, not ${JSON.stringify(project)}`,
		);
	if (project === null && path.length === 0)
		throw new RefError(
			"bad_form",
			"An installation reference names a resource",
		);
	for (const segment of path) {
		if (!KIND_RE.test(segment.kind))
			throw new RefError(
				"bad_path",
				`${JSON.stringify(segment.kind)} is not spelled like a kind`,
			);
		if (segment.kind === "file")
			checkFilePath(segment.id); // wherever it stands: a path never leaves the folder
		else if (segment.id.includes("\0"))
			throw new RefError(
				"bad_id",
				`An ID has no NUL character: ${JSON.stringify(segment.id)}`,
			);
	}
}

/** A version in any form: unreserved characters, colons and escapes; no NUL. */
function readVersion(raw: string): string {
	if (!VERSION_RAW.test(raw))
		throw new RefError(
			"bad_encoding",
			`A version ${JSON.stringify(raw)} has a character that must be percent-encoded, or a bad escape`,
		);
	const text = decodeEscapes(raw, "A version");
	if (text.includes("\0"))
		throw new RefError("bad_version", "A version has no NUL");
	return text;
}

function scan(text: string, created: boolean): ParsedRef {
	if (!text.startsWith(SCHEME))
		throw new RefError("bad_scheme", `A reference starts with '${SCHEME}'`);
	if (text.includes("#"))
		throw new RefError("bad_fragment", "A reference has no fragment");
	const body = text.slice(SCHEME.length);
	const question = body.indexOf("?");
	const rest = question < 0 ? body : body.slice(0, question);
	const query = question < 0 ? "" : body.slice(question + 1);
	if (
		question >= 0 &&
		(!query.startsWith("v=") || query.length === 2 || query.includes("&"))
	)
		throw new RefError("bad_query", "The only query is one ?v=<version>");
	let project: string | null = null;
	let rawSegments: string[];
	if (rest.startsWith("//")) {
		// "isd://<uuid>" and "isd://<uuid>/" both name the project itself.
		const inner = rest.slice(2);
		const slash = inner.indexOf("/");
		project = slash < 0 ? inner : inner.slice(0, slash);
		const pathText = slash < 0 ? "" : inner.slice(slash + 1);
		rawSegments = pathText ? pathText.split("/") : [];
	} else if (rest === "" || rest.startsWith("/")) {
		throw new RefError(
			"bad_form",
			"A reference is isd://<project>/… or isd:<kind>/…",
		);
	} else rawSegments = rest.split("/");
	if (rawSegments.length % 2 || rawSegments.includes(""))
		throw new RefError(
			"bad_path",
			"A path is <kind>/<id> pairs with no empty segment",
		);
	const path: Segment[] = [];
	for (let i = 0; i < rawSegments.length; i += 2) {
		const kind = rawSegments[i];
		const rawId = rawSegments[i + 1];
		const colon = rawId.indexOf(":");
		let id: string;
		if (kind === "residue" && colon >= 0) {
			// The colon after the chain is a delimiter: decode the two sides apart, so that a colon inside a
			// chain ID is written %3A.
			const chain = decode(rawId.slice(0, colon), "A chain ID");
			const range = decode(rawId.slice(colon + 1), "A range");
			if (created && range.includes(":"))
				throw new RefError(
					"bad_id",
					`A residue is <chain>:<from>-<to>: ${JSON.stringify(rawId)}`,
				);
			id = `${chain}:${range}`;
		} else if (kind === "residue" && created) {
			throw new RefError(
				"bad_id",
				`A residue is <chain>:<from>-<to>: ${JSON.stringify(rawId)}`,
			);
		} else id = decode(rawId, "An ID");
		path.push({ kind, id });
	}
	let version: string | null = null;
	if (created) {
		checkPath(project, path);
		if (question >= 0) version = checkVersion(path, query.slice(2), true);
	} else {
		checkSpelling(project, path);
		if (question >= 0) version = readVersion(query.slice(2));
	}
	return { project, path, version, unknown: !created };
}

/**
 * Take a reference apart with the full grammar, or throw a RefError. This is the check for a reference that
 * is being created; to read one that a newer Studio may have written, use readRef.
 */
export function parseRef(text: string): ParsedRef {
	return scan(text, true);
}

/**
 * Take a reference apart for reading: spelling only. A reference that passes parseRef is returned as it
 * parses; one that does not, but is spelled right, comes back with `unknown` set, and the reader keeps its text.
 * A spelling error, or a file path that could leave the folder, throws a RefError.
 */
export function readRef(text: string): ParsedRef {
	try {
		return scan(text, true);
	} catch (error) {
		if (!(error instanceof RefError)) throw error;
		return scan(text, false);
	}
}

/**
 * The canonical spelling of a reference; throws a RefError if it is not valid.
 *
 * A reference read as `unknown` is never written, even when its parts pass the grammar
 * (a residue whose colon was escaped would name another chain): keep the text that was
 * read.
 */
export function formatRef(
	ref: Omit<ParsedRef, "unknown"> & { unknown?: boolean },
): string {
	if (ref.unknown)
		throw new RefError(
			"unknown",
			"A reference read as unknown is kept as it was read, never rewritten",
		);
	checkPath(ref.project, ref.path);
	const pairs = ref.path.map((segment) => {
		if (segment.kind === "residue") {
			const colon = segment.id.lastIndexOf(":");
			return `residue/${encode(segment.id.slice(0, colon))}:${encode(segment.id.slice(colon + 1))}`;
		}
		return `${segment.kind}/${encode(segment.id)}`;
	});
	const text =
		ref.project === null
			? SCHEME + pairs.join("/")
			: `${SCHEME}//${ref.project}/${pairs.join("/")}`;
	if (ref.version === null) return text;
	const version = checkVersion(ref.path, ref.version, false);
	const opaque =
		VERSIONS[ref.path.length ? ref.path[0].kind : ""].includes("opaque");
	return `${text}?v=${opaque ? encode(version) : version}`;
}

/** A reference in canonical spelling: what Studio stores and compares. */
export function canonicalRef(text: string): string {
	return formatRef(parseRef(text));
}

/** `r<N>.<lineage>`, the version of a project revision. */
export function formatRevision(rev: number, lineage: string): string {
	const text = `r${rev}.${lineage}`;
	if (!REVISION_RE.test(text))
		throw new RefError(
			"bad_version",
			`${JSON.stringify(text)} is not a revision`,
		);
	return text;
}

/** [N, lineage] of `r<N>.<lineage>`. */
export function parseRevision(text: string): [number, string] {
	const match = REVISION_RE.exec(text);
	if (!match)
		throw new RefError(
			"bad_version",
			`${JSON.stringify(text)} is not a revision`,
		);
	return [Number(match[1]), match[2]];
}
