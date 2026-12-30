// What "@" finds in the pretended project: as the service answers it (docs/design/workspace-protocol-details.md, "Mention forms").
// Two datasets have records of the same name, one name has a space, and one is longer than its row.
import type { Referable } from "@/design-system/components";

const numbered = (n: number) => `RNA-${String(n).padStart(3, "0")}`;
const record = (within: string, name: string): Referable => ({
	id: `${within}/${name}`,
	kind: "record",
	name,
	within,
});
const THINGS: readonly Referable[] = [
	{ id: "artifact/2", kind: "artifact", name: "Figure-2" },
	{ id: "selection/1", kind: "selection", name: "Stem-3" },
	{ id: "artifact/1", kind: "artifact", name: "Figure-1" },
	{ id: "dataset/1", kind: "dataset", name: "riboswitch-set" },
	{ id: "dataset/2", kind: "dataset", name: "tRNA-controls" },
	{ id: "experiment/4", kind: "experiment", name: "Experiment-004" },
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

/** `?refers=slow`: it takes a second. `?refers=broken`: it does not work. */
export async function lookFor(typed: string) {
	const how = new URLSearchParams(window.location.search).get("refers");
	await new Promise((go) => setTimeout(go, how === "slow" ? 1000 : 20));
	if (how === "broken") throw new Error("nothing answers");
	const found = find(typed);
	// With nothing typed no record is listed.
	return { found: found.slice(0, MOST), more: found.length > MOST || !typed };
}
