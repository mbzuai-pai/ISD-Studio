// A made-up project for the sidebar's Data, Results and Files on the development page (`/?shell&explorer=…`), and a service that
// lists it as the real one does: a folder at a time, in pages, with the changes that somebody makes to it from outside.

import { ReadRefusal } from "@/workspace-protocol/client";
import { formatRef, readRef } from "@/workspace-protocol/refs";
import type {
	ListedArtifact,
	ListedDataset,
	Resource,
	ResourceRef,
	Revision,
} from "@/workspace-protocol/types";
import {
	type ExplorerRoutes,
	type FolderItem,
	type Heard,
	orderOf,
	unpinned,
	type Viewer,
} from "../explorer/explorer";
import type { FileVersion, InspectorRoutes } from "../inspector/inspections";

const UUID = "7f0a1c9e-5f8d-4b57-9f5b-0d6f2f6f4a11";
const LINEAGE = "k3v9x2mq";
const WAIT = 30;

const VIEWERS: readonly [RegExp, Viewer][] = [
	[/\.(csv|tsv)$/, "table"],
	[/\.(png|jpe?g|svg)$/, "figure"],
	[/\.(pdb|cif|ct|dbn|bpseq)$/, "structure"],
	[/\.(npy|npz|safetensors)$/, "arrays"],
	[/\.(fa|fasta|faa|afa)$/, "sequences"],
	[/\.md$/, "document"],
	[/\.(py|txt|log|json|ya?ml|sh|toml)$|^\.\w+$/, "text"],
];
const FILES = [
	"README.md",
	"environment.yml",
	".gitignore",
	"analysis/01_library_overview.py",
	"analysis/02_shape_vs_translation.py",
	"analysis/umap.py",
	"analysis/notes/2026-12-18 meeting.md",
	"analysis/notes/reviewer 2.md",
	"data/utr_library.fasta",
	"data/shape/rep1.csv",
	"data/shape/rep2.csv",
	"data/structures/switch_A.cif",
	"data/structures/switch_A_no_ligand.pdb",
	"figures/fig1_overview.svg",
	"figures/fig2_umap.png",
	"figures/fig2_umap_labelled.png",
	"figures/fig10_controls.png",
	"figures/drafts/fig2_v0.png",
	"models/probe_layer12.safetensors",
	"models/training.log",
	"results/embeddings.npy",
	"results/top_hits.csv",
	"results/riboswitch_alignment.afa",
];
const named = (
	kind: string,
	id: string | number,
	version: string | null = null,
) => formatRef({ project: UUID, path: [{ kind, id: String(id) }], version });
const isOutside = (path: string) => path.startsWith("/");
const refOf = (path: string, version: string | null = null) =>
	named("file", path, version);

/** What the inspector can tell of, and no list has. */
export const THINGS = {
	record: formatRef({
		project: UUID,
		path: [
			{ kind: "dataset", id: "1" },
			{ kind: "record", id: "UTR00012" },
		],
		version: null,
	}),
	experiment: named("experiment", 1),
	job: named("job", 14),
};
const lastOf = (ref: string) =>
	readRef(ref).path.at(-1) ?? { kind: "unknown", id: "" };
/** What the job made, two days ago. */
const MADE = ["Switch A with ligand", "riboswitch_alignment.afa"];
const LETTERS =
	"GGGAGAAUUCAACUGCCAUCUAGGCUGCAUAAGUGCCUAGAUACAAGUACUACAAGCUUCUGGACUCGGUCCAGAACGUA";
/** What there is beside the files: a dataset with its records, an experiment, and the job that it came from. */
function infoOf(
	kind: string,
	id: string,
	path: string | undefined,
	results: ResourceRef[],
): Resource["info"] | undefined {
	const made_by = {
		actor: { kind: "person", session: null },
		rev: 12,
		op: "datasets.import",
	};
	const dataset = { uri: named("dataset", 1), label: "UTR library" };
	const created = "2026-12-04T09:20:00+00:00";
	switch (kind) {
		case "dataset":
			return {
				kind,
				name: ["UTR library", "Riboswitch family", "tRNA controls"][
					Number(id) - 1
				],
				source: "utr_library_2026-12.csv",
				record_count: [11_840, 214, 76][Number(id) - 1],
				created,
				made_by,
			};
		case "record":
			return {
				kind,
				dataset,
				position: 12,
				record: {
					id,
					sequence: LETTERS,
					target: "1.1763",
					group: "5′ leader, uORF",
					split: "train",
				},
				part: null,
			};
		case "experiment":
			return {
				kind,
				name: "SHAPE against translation",
				dataset,
				artifacts: results,
				created,
				made_by,
			};
		case "job":
			return {
				kind,
				job: { uri: named("job", id), label: null },
				run: null,
				operation: "structure_prediction",
				status: "succeeded",
				progress: 1,
				message: "",
				error: null,
				actor: { kind: "agent", session: "s1" },
				queued: "2026-12-30T13:02:00+00:00",
				started: "2026-12-30T13:02:01+00:00",
				finished: "2026-12-30T13:05:21+00:00",
				device: "cpu",
				inputs: [dataset],
				models: [],
				parameters: {
					temperature: 37,
					dangles: 2,
					no_lonely_pairs: true,
					constraint: null,
				},
				outputs: results.filter(({ label }) => MADE.includes(label ?? "")),
				result: null,
			} as Resource["info"];
		case "artifact":
			return path === undefined
				? undefined
				: {
						kind,
						name: path.slice(path.lastIndexOf("/") + 1),
						artifact_kind: "file",
						experiment: {
							uri: named("experiment", 1),
							label: "SHAPE against translation",
						},
						storage: "project",
						path,
						content: null,
						created,
						made_by,
						content_made_by: null,
					};
		default:
			return undefined;
	}
}
export type ProjectStandIn = {
	routes: ExplorerRoutes & InspectorRoutes;
	/** Somebody writes files: new ones, or others over those that are there. Studio finds them, and does not know who it was. */
	writes: (...paths: string[]) => void;
	/** An agent does, and says so. */
	agentWrites: (...paths: string[]) => void;
	removes: (...paths: string[]) => void;
	agentRemoves: (...paths: string[]) => void;
	/** Somebody makes a link to what is elsewhere. */
	links: (path: string) => void;
	/** An agent registers what it made: where the path is a whole one, outside of the project. */
	registers: (path: string, label?: string) => void;
	/** The service does not answer any more, or does again. */
	away: (isAway: boolean) => void;
	/** A search does not get through all of the folder, or does again. */
	partly: (isPart: boolean) => void;
	/** Its answers take so long from now on, in ms. */
	slowly: (wait: number) => void;
	/** What was asked. */
	asked: string[];
};

export function projectStandIn(
	has: "some" | "nothing" | "many",
): ProjectStandIn {
	const DAY = 86_400_000;
	/** How large each is, and when it was last written. */
	const files = new Map<
		string,
		{ size: number; at: number; isLink?: boolean }
	>();
	const start = has === "nothing" ? [] : FILES;
	for (const [i, path] of start.entries())
		files.set(path, {
			size: 900 + ((i * 7919) % 61) * 870,
			at: Date.now() - (34 - i) * DAY,
		});
	if (has === "many")
		for (let i = 1; i <= 12_000; i++)
			files.set(`results/folds/UTR${String(i).padStart(5, "0")}.ct`, {
				size: 2400 + (i % 90) * 31,
				at: Date.now() - 4 * DAY,
			});
	let rev = 40;
	let isAway = false;
	let isPart = false;
	let wait = WAIT;
	const hearing = new Set<(heard: Heard) => void>();
	const asked: string[] = [];
	const datasets: ListedDataset[] = (
		has === "nothing"
			? []
			: ([
					["UTR library", 11_840],
					["Riboswitch family", 214],
					["tRNA controls", 76],
				] as const)
	).map(([name, record_count], i) => ({
		kind: "dataset",
		ref: { uri: named("dataset", i + 1), label: null },
		name,
		record_count,
	}));
	const artifacts: ListedArtifact[] = [];
	const registered = new Map<string, ResourceRef>();
	/** What became of each file, the oldest first. */
	const history = new Map<string, FileVersion[]>();
	const wasWritten = (
		path: string,
		kind: string,
		at = Date.now(),
		notKept?: string,
	) => {
		const had = history.get(path) ?? [];
		const size = 18_400 + 1_310 * had.length;
		files.set(path, { size, at });
		history.set(path, [
			...had,
			{
				ref: null,
				size,
				time: new Date(at).toISOString(),
				recorded_by: {
					actor: { kind, session: kind === "agent" ? "s1" : null },
					rev: rev + 1,
					op: kind === "unknown" ? "files.changed" : "artifacts.register",
				},
				kept: !notKept,
				note: notKept ?? null,
			},
		]);
	};
	/** As the service names what is registered: at its newest version, and by its label or else its file's name. */
	const pinned = (path: string): ResourceRef | null => {
		const ref = registered.get(path);
		if (!ref) return null;
		const n = history.get(path)?.length ?? 1;
		return {
			uri: `${ref.uri}?v=sha256:${String(n).padStart(64, "0")}`,
			label: ref.label ?? path.slice(path.lastIndexOf("/") + 1),
		};
	};
	const made = (path: string, label: string | null = null) => {
		const ref = { uri: named("artifact", artifacts.length + 1), label };
		registered.set(path, ref);
		artifacts.push({
			kind: "artifact",
			ref,
			state: "current",
			name: path.slice(path.lastIndexOf("/") + 1),
			artifact_kind: "file",
			experiment: { uri: named("experiment", 1), label: null },
			storage: isOutside(path) ? "external" : "project",
			path,
		});
	};
	if (has !== "nothing")
		for (const [path, label] of [
			["results/embeddings.npy"],
			["results/top_hits.csv", "Top hits"],
			["figures/fig1_overview.svg", "Figure-1"],
			["figures/fig2_umap.png", "Figure-2"],
			["data/structures/switch_A.cif", "Switch A with ligand"],
			["results/riboswitch_alignment.afa"],
			["models/probe_layer12.safetensors"],
			["figures/fig10_controls.png"],
			["figures/fig2_umap_labelled.png"],
			["analysis/notes/reviewer 2.md"],
			["data/shape/rep1.csv"],
		])
			made(path, label);
	for (const [i, [path, { label }]] of [...registered].entries())
		if (MADE.includes(label ?? path.slice(path.lastIndexOf("/") + 1)))
			wasWritten(path, "agent", Date.parse("2026-12-30T13:05:21+00:00"));
		else
			wasWritten(path, i % 3 ? "person" : "agent", Date.now() - (30 - i) * DAY);
	if (registered.has("figures/fig2_umap.png")) {
		const figure = "figures/fig2_umap.png";
		wasWritten(
			figure,
			"unknown",
			Date.now() - 9 * DAY,
			"The file changed again before Studio had copied it",
		);
		wasWritten(figure, "person", Date.now() - 3 * 3_600_000);
		wasWritten(figure, "agent", Date.now() - 12 * 60_000);
	}
	const answers = async <Answer>(what: string, answer: () => Answer) => {
		asked.push(what);
		await new Promise((done) => setTimeout(done, wait));
		if (isAway) throw new Error("Studio's service does not answer");
		return answer();
	};
	const itemsOf = (folder: string) => {
		const inside = folder ? `${folder}/` : "";
		const folders = new Set<string>();
		const own: FolderItem[] = [];
		for (const [path, { size, at, isLink }] of files) {
			if (!path.startsWith(inside)) continue;
			const [name, deeper] = path.slice(inside.length).split("/");
			if (deeper !== undefined) folders.add(name);
			else
				own.push({
					name,
					ref: { uri: refOf(path), label: name },
					kind: isLink ? "link" : "file",
					size: isLink ? null : size,
					changed_at: isLink ? null : new Date(at).toISOString(),
					viewer: isLink
						? null
						: (VIEWERS.find(([suffix]) => suffix.test(name))?.[1] ?? null),
					hidden: name.startsWith("."),
					artifact: pinned(path),
				});
		}
		const sorted = (all: FolderItem[]) =>
			all
				.map((item) => ({ item, at: orderOf(item.name) }))
				.sort((a, b) => (a.at < b.at ? -1 : 1))
				.map(({ item }) => item);
		return [
			...sorted(
				[...folders].map((name) => ({
					name,
					ref: { uri: refOf(inside + name), label: name },
					kind: "folder",
					size: null,
					changed_at: null,
					viewer: null,
					hidden: name.startsWith("."),
					artifact: null,
				})),
			),
			...sorted(own),
		];
	};
	const tells = (
		op: string,
		refs: string[],
		kind: string,
		created: number[] = [],
	) => {
		rev++;
		const revision = {
			rev,
			lineage: LINEAGE,
			time: new Date().toISOString(),
			actor: { kind, id: null },
			command: null,
			op,
			refs: refs.slice(0, 200).map((uri) => ({ uri, label: null })),
			more: Math.max(refs.length - 200, 0),
			created,
		} as unknown as Revision;
		if (!isAway)
			for (const hear of hearing) hear({ event: "revision", revision });
	};
	const wrote = (paths: string[], kind: string) => {
		const created = paths.flatMap((path, i) => (files.has(path) ? [] : [i]));
		for (const path of paths) {
			if (registered.has(path))
				wasWritten(path, kind === "studio" ? "unknown" : kind);
			else
				files.set(path, {
					size: (files.get(path)?.size ?? 2_100) + 640,
					at: Date.now(),
				});
		}
		const hash = "0".repeat(64);
		tells(
			"files.changed",
			paths.map((path) => refOf(path, `sha256:${hash}`)),
			kind,
			created,
		);
	};
	const removes = (paths: string[], kind: string) => {
		for (const path of paths) files.delete(path);
		tells(
			"files.changed",
			paths.map((path) => refOf(path, "absent")),
			kind,
		);
	};
	return {
		asked,
		routes: {
			resource: (_, ref) =>
				answers(`resource ${ref}`, () => {
					const { kind, id } = lastOf(ref);
					const pathOf = [...registered].find(
						([, one]) => one.uri === unpinned(ref),
					)?.[0];
					const info = infoOf(
						kind,
						id,
						pathOf,
						artifacts.map(({ ref, name }) => ({
							uri: ref.uri,
							label: ref.label ?? name,
						})),
					);
					if (!info) throw new ReadRefusal(404, "There is no such thing here");
					const label = [...registered.values()].find(
						({ uri }) => uri === unpinned(ref),
					)?.label;
					return {
						lineage: LINEAGE,
						rev,
						ref: { uri: unpinned(ref), label: label ?? null },
						state: pathOf && !files.has(pathOf) ? "missing" : "current",
						label: label ? { text: label, set_by: null } : null,
						info,
						marks: [],
					} as unknown as Resource;
				}),
			versions: (_, ref) =>
				answers(`versions ${ref}`, () => {
					const path = [...registered].find(
						([, one]) => one.uri === unpinned(ref),
					)?.[0];
					const all = (path && history.get(path)) || [];
					return {
						versions: all
							.map((one, i) => ({
								...one,
								ref: {
									uri: `${unpinned(ref)}?v=sha256:${String(i + 1).padStart(64, "0")}`,
									label: null,
								},
							}))
							.reverse(),
						more: 0,
					};
				}),
			list: (_, { kind }) =>
				answers(kind, () => {
					const items =
						kind === "dataset"
							? [...datasets]
							: artifacts.map((one) => ({
									...one,
									ref: pinned(one.path ?? "") ?? one.ref,
									state:
										one.storage === "external" || files.has(one.path ?? "")
											? ("current" as const)
											: ("missing" as const),
								}));
					return {
						lineage: LINEAGE,
						rev,
						total: items.length,
						items,
						next: null,
					};
				}),
			folder: (_, { folder = "", after, limit }) =>
				answers(`/${folder}${after ? ` after ${after}` : ""}`, () => {
					const all = itemsOf(folder);
					if (folder && all.length === 0)
						throw new Error("There is no such folder any more");
					const from = after
						? all.findIndex(({ name }) => name === after) + 1
						: 0;
					const items = all.slice(from, from + limit);
					return {
						lineage: LINEAGE,
						rev,
						total: all.length,
						left_out: folder ? 0 : 3,
						items,
						next:
							from + limit < all.length ? (items.at(-1)?.name ?? null) : null,
					};
				}),
			find: (_, words, limit) =>
				answers(`find ${words}`, () => {
					const parts = words.toLowerCase().split(/\s+/);
					const has = (text: string) =>
						parts.every((part) => text.toLowerCase().includes(part));
					const found = [...files.keys()].filter(has).map((path) => {
						const at = path.lastIndexOf("/");
						const [folder, name] = [
							path.slice(0, Math.max(at, 0)),
							path.slice(at + 1),
						];
						return { path, folder, name };
					});
					// Those whose name has the words come first, and then shorter paths.
					found.sort(
						(a, b) =>
							Number(has(b.name)) - Number(has(a.name)) ||
							a.path.length - b.path.length,
					);
					return {
						whole: !isPart,
						total: found.length,
						items: found.slice(0, limit).flatMap(({ folder, name }) =>
							itemsOf(folder)
								.filter((item) => item.name === name)
								.map((item) => ({ ...item, folder })),
						),
					};
				}),
			follow: async (_, from, hear) => {
				asked.push(`changes after ${from.after}`);
				if (isAway) throw new Error("Studio's service does not answer");
				hearing.add(hear);
				return () => hearing.delete(hear);
			},
		},
		writes: (...paths) => wrote(paths, "studio"),
		agentWrites: (...paths) => wrote(paths, "agent"),
		removes: (...paths) => removes(paths, "studio"),
		agentRemoves: (...paths) => removes(paths, "agent"),
		links: (path) => {
			files.set(path, { size: 0, at: Date.now(), isLink: true });
			tells("files.changed", [refOf(path)], "studio");
		},
		registers: (path, label) => {
			made(path, label);
			if (!isOutside(path)) wasWritten(path, "agent");
			tells("artifacts.register", [artifacts.at(-1)?.ref.uri ?? ""], "agent");
		},
		slowly: (ms) => {
			wait = ms;
		},
		partly: (part) => {
			isPart = part;
		},
		away: (away) => {
			isAway = away;
			if (away) for (const hear of [...hearing]) hear({ event: "closed" });
			if (away) hearing.clear();
		},
	};
}
