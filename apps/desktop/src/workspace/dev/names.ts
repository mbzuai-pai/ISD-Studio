// What "@" finds in the pretended project: as the service answers it (docs/design/workspace-protocol-details.md, "Mention forms").
// Two datasets have records of the same name, one name has a space, and one is longer than its row.
<<<<<<< origin/main
import type { Referable } from "@/design-system/components";

const numbered = (n: number) => `RNA-${String(n).padStart(3, "0")}`;
const record = (within: string, name: string): Referable => ({
	id: `${within}/${name}`,
=======
import type { Cited, Referable } from "@/design-system/components";

const numbered = (n: number) => `RNA-${String(n).padStart(3, "0")}`;
export const PROJECT = "isd://3f2a9c1e-7b64-4d08-9e15-c2a7d5f0b816";
const uri = (path: string) => `${PROJECT}/${path}`;
const record = (within: string, name: string): Referable => ({
	id: uri(
		`dataset/${within === "riboswitch-set" ? 1 : 2}/record/${encodeURIComponent(name)}`,
	),
>>>>>>> 93b63ef216ccdb0a2df269357e820b505a03b378
	kind: "record",
	name,
	within,
});
const THINGS: readonly Referable[] = [
<<<<<<< origin/main
	{ id: "artifact/2", kind: "artifact", name: "Figure-2" },
	{ id: "selection/1", kind: "selection", name: "Stem-3" },
	{ id: "artifact/1", kind: "artifact", name: "Figure-1" },
	{ id: "dataset/1", kind: "dataset", name: "riboswitch-set" },
	{ id: "dataset/2", kind: "dataset", name: "tRNA-controls" },
	{ id: "experiment/4", kind: "experiment", name: "Experiment-004" },
=======
	{ id: uri("artifact/2"), kind: "artifact", name: "Figure-2" },
	{
		id: uri("selection/01JGA0R9M4T6V8X0Z2B4D6F8H0"),
		kind: "selection",
		name: "Stem-3",
	},
	{ id: uri("artifact/1"), kind: "artifact", name: "Figure-1" },
	{ id: uri("dataset/1"), kind: "dataset", name: "riboswitch-set" },
	{ id: uri("dataset/2"), kind: "dataset", name: "tRNA-controls" },
	{ id: uri("experiment/4"), kind: "experiment", name: "Experiment-004" },
>>>>>>> 93b63ef216ccdb0a2df269357e820b505a03b378
];
const RECORDS: readonly Referable[] = [
	...Array.from({ length: 412 }, (_, n) =>
		n === 0
			? { ...record("riboswitch-set", numbered(1)), isShared: true }
			: record("riboswitch-set", numbered(n + 1)),
	),
	{ ...record("tRNA-controls", "RNA-001"), isShared: true },
	record("tRNA-controls", "Clone 7 of plate B"),
	record(
		"tRNA-controls",
		"NZ_CP009273.1_Escherichia_coli_BW25113_chromosome_complete_genome_4631469-4640942",
	),
];
/** As many as an answer lists. */
const MOST = 20;

/** Every record of the pretended project is as long. */
const LENGTH = 72;

function find(typed: string) {
	const [, name = typed, range] =
		/^(.+?):(\d*(?:[-–]|\.\.)?\d*)$/.exec(typed) ?? [];
	const text = name.trim().toLowerCase();
	const namesOf = (one: Referable) =>
		[one.name, ...(one.within ? [`${one.within}/${one.name}`] : [])].map((n) =>
			n.toLowerCase(),
		);
	const has = (one: Referable) =>
		[...one.name.matchAll(/(?<![^-_./: ])/g)].some(({ index }) =>
			one.name.toLowerCase().startsWith(text, index),
		);
	const all = text ? [...THINGS, ...RECORDS] : THINGS;
	const exact = all.filter(
		(one) =>
			namesOf(one).includes(text) &&
			(range === undefined || one.kind === "record"),
	);
	if (range !== undefined) {
		const [from, end] = range.split(/[-–]|\.\./).map(Number);
		// One position is a stretch of one.
		const to = /^\d+$/.test(range) ? from : end;
		// Half of it, or an end that can still become one: the record alone.
		if (!to || to < from) return exact.filter(() => from <= LENGTH);
		return exact
			.filter(() => from > 0 && to <= LENGTH)
			.map(
				(one): Referable => ({
					...one,
<<<<<<< origin/main
=======
					id: `${one.id}/region/${from}-${to}`,
>>>>>>> 93b63ef216ccdb0a2df269357e820b505a03b378
					kind: "region",
					range: from === to ? `${from}` : `${from}–${to}`,
				}),
			);
	}
	// By the dataset only behind its "/", as the service does.
	const begins = (one: Referable) =>
		namesOf(one).some(
			(name, n) => name.startsWith(text) && (n === 0 || text.includes("/")),
		);
	return [...new Set([...exact, ...all.filter(begins), ...all.filter(has)])];
}

<<<<<<< origin/main
=======
/** A sequence that this record has every time. */
function sequenceOf(name: string) {
	let at = [...name].reduce((sum, one) => sum * 31 + one.charCodeAt(0), 7);
	return Array.from({ length: LENGTH }, () => {
		at = (at * 1103515245 + 12345) % 2 ** 31;
		return "ACGU"[(at >> 16) % 4];
	}).join("");
}
function factsOf({ kind, name }: Referable): Cited["facts"] {
	if (kind === "record") return [{ name: "Length", value: `${LENGTH} nt` }];
	if (kind !== "dataset") return [];
	const { length } = RECORDS.filter(({ within }) => within === name);
	return [{ value: `${length} records` }];
}

/** What the agent names. Of a file nothing can be told yet, "?v=before" is a version that is not the newest, and the rest is not there. */
export async function lookUp(address: string): Promise<Cited | undefined> {
	const how = new URLSearchParams(window.location.search).get("refers");
	await new Promise((go) => setTimeout(go, how === "slow" ? 1000 : 20));
	if (how === "broken") throw new Error("nothing answers");
	const [id, version] = address.split("?v=");
	if (!id.startsWith(PROJECT) || id.includes("/file/")) return undefined;
	const [whole, from, to] =
		/^(.+)\/region\/(\d+)-(\d+)$/.exec(id)?.slice(1) ?? [];
	const it = [...THINGS, ...RECORDS].find((one) => one.id === (whole ?? id));
	const state = version === "before" ? "stale" : "current";
	if (it && !whole)
		return {
			...it,
			state,
			facts: factsOf(it),
			path: it.kind === "artifact" ? `figures/${it.name}.svg` : undefined,
		};
	if (it && Number(to) <= LENGTH) {
		const part = sequenceOf(it.name).slice(Number(from) - 1, Number(to));
		return {
			...it,
			kind: "region",
			range: `${from}–${to}`,
			state,
			facts: [
				{ name: "Length", value: `${part.length} nt` },
				{ name: "Sequence", value: part, mono: true },
			],
		};
	}
	const [, kind, name] =
		/\/(record|artifact|experiment)\/([^/]+)/.exec(id) ?? [];
	// A run, say.
	if (!kind) return undefined;
	return {
		kind: kind as Cited["kind"],
		name: kind === "record" ? decodeURIComponent(name) : undefined,
		range: whole && `${from}–${to}`,
		state: "unresolved",
	};
}

>>>>>>> 93b63ef216ccdb0a2df269357e820b505a03b378
/** `?refers=slow`: it takes a second. `?refers=broken`: it does not work. */
export async function lookFor(typed: string) {
	const how = new URLSearchParams(window.location.search).get("refers");
	await new Promise((go) => setTimeout(go, how === "slow" ? 1000 : 20));
	if (how === "broken") throw new Error("nothing answers");
	const found = find(typed);
	// With nothing typed no record is listed.
	return { found: found.slice(0, MOST), more: found.length > MOST || !typed };
}
