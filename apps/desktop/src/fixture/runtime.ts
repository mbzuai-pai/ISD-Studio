// A browser stand-in for the Tauri runtime: it answers every native command the frontend makes, keeps its workspace
// in localStorage, and advances jobs on each poll. Used by the Playwright specs (page.addInitScript(installFixture,
// options)) and by the development preview (npm run dev, then open /?fixture). It is not part of the production
// bundle: main.tsx imports it only behind import.meta.env.DEV.
//
// installFixture must stay self-contained (no imports, no module-level values), because Playwright serialises the
// function's source into the page. Types may live outside it.

export type FixtureProvider = {
	ready: boolean;
	/** Become ready on the second status check (exercises "Check again"). */
	readyAfterCheck?: boolean;
	setup_command?: string;
	model?: string;
	head?: string;
	depth?: number;
	seed?: number;
};

export type FixtureOptions = {
	/** The workspace to start from when the browser has none stored. */
	seed?: "empty" | "demo";
	/**
	 * Realistic outputs: classes taken from the dataset, long loss histories, Atlas tracks over the whole sequence,
	 * jobs that take several polls. Off for the specs, whose assertions use the plain outputs.
	 */
	rich?: boolean;
	/** The RiboLoop provider reported to Single sequence. */
	provider?: FixtureProvider;
	/** A fixed Single sequence prediction. Only its sequence is accepted, and an export must match it exactly. */
	prediction?: { sequence: string } & Record<string, unknown>;
	/** Milliseconds every native call waits, so loading states show. */
	latency?: number;
	/** localStorage key of the workspace (default "test-store", which the specs read). */
	storeKey?: string;
	/** Start from the seed even if a workspace is stored. */
	reset?: boolean;
	/**
	 * Answer only the commands Single sequence uses (connect_runtime, riboloop_status, predict_sequence,
	 * export_prediction); any other native call throws "Unexpected invocation", so a spec notices when a page reaches
	 * for the project runtime.
	 */
	strict?: boolean;
	/** Extra milliseconds before particular scientific_request actions answer, e.g. { projects: 800 }. */
	delay?: Record<string, number>;
	/** scientific_request actions that fail, e.g. ["projects"]. */
	fail?: string[];
	/** Add a dataset with this many generated records to the first project. Records are generated, never stored. */
	largeDataset?: number;
	/** Serve records without sequences, to exercise the page error boundary. */
	malformedRecords?: boolean;
};

export function installFixture(options: FixtureOptions = {}) {
	type Row = Record<string, unknown>;
	type Rec = {
		id: string;
		sequence: string;
		target: string | null;
		split: string | null;
		group: string | null;
	};
	type Job = {
		id: number;
		operation: string;
		parameters: Row;
		project_id: number | null;
		device: string;
		progress: number;
		message: string;
		status: string;
		error: string | null;
		result: Row | null;
		hold?: boolean;
	};
	type Dataset = {
		id: number;
		project_id: number;
		name: string;
		source: string;
		record_count: number;
	};
	type Artifact = {
		id: number;
		project_id: number;
		name: string;
		kind: string;
		path: string;
	};
	type Store = {
		projects: { id: number; name: string }[];
		datasets: Dataset[];
		records: Record<string, Rec[]>;
		jobs: Job[];
		artifacts: Artifact[];
	};
	const rich = !!options.rich;
	// Id of the generated dataset added by options.largeDataset.
	const LARGE = 9999;
	const key = options.storeKey ?? "test-store";

	// A small seeded generator, so the demo looks the same on every load.
	function random(seed: number) {
		let a = seed >>> 0;
		return () => {
			a = (a + 0x6d2b79f5) >>> 0;
			let t = a;
			t = Math.imul(t ^ (t >>> 15), t | 1);
			t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
			return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
		};
	}
	function hash(text: string) {
		let h = 2166136261;
		for (let i = 0; i < text.length; i++)
			h = Math.imul(h ^ text.charCodeAt(i), 16777619);
		return h >>> 0;
	}
	function rna(length: number, rand: () => number) {
		const gc = "GGCCGCAGCU";
		let s = "";
		for (let i = 0; i < length; i++)
			s +=
				rand() < 0.62
					? gc[Math.floor(rand() * gc.length)]
					: "AU"[Math.floor(rand() * 2)];
		return s;
	}
	const classes = [
		{ name: "tRNA", prefix: "trna", length: [72, 78] },
		{ name: "5S rRNA", prefix: "rrn5", length: [110, 120] },
		{ name: "snoRNA", prefix: "snord", length: [64, 98] },
		{ name: "miRNA precursor", prefix: "mir", length: [60, 86] },
		{ name: "riboswitch", prefix: "rbsw", length: [88, 118] },
	];

	// Probe comparison (the Compare page). Project 4 holds finished probe-training jobs on three datasets and
	// comparisons of them. Its datasets (record IDs, targets, groups and predefined splits), the splits and held-out
	// predictions of its training jobs, and the result of every comparison of them the fixture can be asked for are
	// recorded from src/isd_studio/reports.py by apps/desktop/scripts/record_comparisons.py (RECORDED, below), so the
	// numbers and sentences are the runtime's own. The fixture adds the sequences, refuses what compare_job refuses
	// before it computes anything, and returns the recorded result.
	const NOT_COMPARABLE =
		"Select jobs for the same task, dataset and complete held-out IDs and targets";
	type RecordedRecord = [
		id: string,
		length: number,
		/** G or C bases in the sequence, where the target is the GC fraction. */
		gc: number | null,
		target: string,
		group: string | null,
		split: string | null,
	];
	type Recorded = {
		datasets: Record<
			string,
			{ name: string; task: string; records: RecordedRecord[] }
		>;
		heads: Record<
			string,
			{
				dataset: number;
				name: string;
				architecture: string;
				depth: number;
				split: Row;
				held_out: string[];
				predictions: (string | number)[];
			}
		>;
		/** By `${unit}:${job_ids}`: indices into the tables below, or the runtime's refusal. */
		comparisons: Record<
			string,
			| { error: string }
			| { uncertainty: number; primary: number[]; warnings: number[] }
		>;
		uncertainty: Row[];
		primary: Row[];
		sentences: string[];
	};
	// <recorded-comparisons>
	// Written by apps/desktop/scripts/record_comparisons.py from isd_studio.reports. Do not edit by hand;
	// run the script again after any change to the comparison statistics or wording.
	// biome-ignore format: generated
	const RECORDED: Recorded = {
		"datasets": {
			"4": {"name": "rfam-families.csv", "task": "classification", "records": [
				["fam-001", 73, null, "tRNA", "family-1", "train"],
				["fam-002", 114, null, "5S rRNA", "family-2", "train"],
				["fam-003", 70, null, "snoRNA", "family-3", "train"],
				["fam-004", 83, null, "miRNA precursor", "family-4", "train"],
				["fam-005", 100, null, "riboswitch", "family-5", "train"],
				["fam-006", 75, null, "tRNA", "family-6", "train"],
				["fam-007", 112, null, "5S rRNA", "family-1", "train"],
				["fam-008", 69, null, "snoRNA", "family-2", "train"],
				["fam-009", 62, null, "miRNA precursor", "family-3", "train"],
				["fam-010", 88, null, "riboswitch", "family-4", "train"],
				["fam-011", 75, null, "tRNA", "family-5", "train"],
				["fam-012", 118, null, "5S rRNA", "family-6", "train"],
				["fam-013", 82, null, "snoRNA", "family-1", "train"],
				["fam-014", 85, null, "miRNA precursor", "family-2", "train"],
				["fam-015", 112, null, "riboswitch", "family-3", "train"],
				["fam-016", 72, null, "tRNA", "family-4", "train"],
				["fam-017", 113, null, "5S rRNA", "family-5", "train"],
				["fam-018", 97, null, "snoRNA", "family-6", "train"],
				["fam-019", 77, null, "miRNA precursor", "family-1", "train"],
				["fam-020", 99, null, "riboswitch", "family-2", "train"],
				["fam-021", 74, null, "tRNA", "family-3", "train"],
				["fam-022", 112, null, "5S rRNA", "family-4", "train"],
				["fam-023", 70, null, "snoRNA", "family-5", "train"],
				["fam-024", 68, null, "miRNA precursor", "family-6", "train"],
				["fam-025", 94, null, "riboswitch", "family-1", "train"],
				["fam-026", 72, null, "tRNA", "family-2", "train"],
				["fam-027", 120, null, "5S rRNA", "family-3", "train"],
				["fam-028", 80, null, "snoRNA", "family-4", "train"],
				["fam-029", 85, null, "miRNA precursor", "family-5", "train"],
				["fam-030", 96, null, "riboswitch", "family-6", "train"],
				["fam-031", 73, null, "tRNA", "family-1", "train"],
				["fam-032", 112, null, "5S rRNA", "family-2", "train"],
				["fam-033", 83, null, "snoRNA", "family-3", "train"],
				["fam-034", 69, null, "miRNA precursor", "family-4", "train"],
				["fam-035", 108, null, "riboswitch", "family-5", "train"],
				["fam-036", 78, null, "tRNA", "family-6", "train"],
				["fam-037", 115, null, "5S rRNA", "family-1", "train"],
				["fam-038", 69, null, "snoRNA", "family-2", "train"],
				["fam-039", 79, null, "miRNA precursor", "family-3", "train"],
				["fam-040", 98, null, "riboswitch", "family-4", "train"],
				["fam-041", 77, null, "tRNA", "family-5", "train"],
				["fam-042", 116, null, "5S rRNA", "family-6", "train"],
				["fam-043", 96, null, "snoRNA", "family-1", "train"],
				["fam-044", 67, null, "miRNA precursor", "family-2", "train"],
				["fam-045", 93, null, "riboswitch", "family-3", "train"],
				["fam-046", 73, null, "tRNA", "family-4", "train"],
				["fam-047", 117, null, "5S rRNA", "family-5", "train"],
				["fam-048", 81, null, "snoRNA", "family-6", "train"],
				["fam-049", 62, null, "miRNA precursor", "family-1", "train"],
				["fam-050", 118, null, "riboswitch", "family-2", "train"],
				["fam-051", 78, null, "tRNA", "family-3", "train"],
				["fam-052", 118, null, "5S rRNA", "family-4", "train"],
				["fam-053", 83, null, "snoRNA", "family-5", "train"],
				["fam-054", 60, null, "miRNA precursor", "family-6", "train"],
				["fam-055", 117, null, "riboswitch", "family-1", "train"],
				["fam-056", 74, null, "tRNA", "family-2", "train"],
				["fam-057", 119, null, "5S rRNA", "family-3", "train"],
				["fam-058", 83, null, "snoRNA", "family-4", "train"],
				["fam-059", 84, null, "miRNA precursor", "family-5", "train"],
				["fam-060", 104, null, "riboswitch", "family-6", "train"],
				["fam-061", 73, null, "tRNA", "family-1", "train"],
				["fam-062", 116, null, "5S rRNA", "family-2", "train"],
				["fam-063", 91, null, "snoRNA", "family-3", "train"],
				["fam-064", 79, null, "miRNA precursor", "family-4", "train"],
				["fam-065", 97, null, "riboswitch", "family-5", "train"],
				["fam-066", 75, null, "tRNA", "family-6", "train"],
				["fam-067", 117, null, "5S rRNA", "family-1", "train"],
				["fam-068", 74, null, "snoRNA", "family-2", "train"],
				["fam-069", 67, null, "miRNA precursor", "family-3", "train"],
				["fam-070", 97, null, "riboswitch", "family-4", "train"],
				["fam-071", 74, null, "tRNA", "family-5", "train"],
				["fam-072", 110, null, "5S rRNA", "family-6", "train"],
				["fam-073", 69, null, "snoRNA", "family-1", "validation"],
				["fam-074", 61, null, "miRNA precursor", "family-2", "validation"],
				["fam-075", 102, null, "riboswitch", "family-3", "validation"],
				["fam-076", 77, null, "tRNA", "family-4", "validation"],
				["fam-077", 114, null, "5S rRNA", "family-5", "validation"],
				["fam-078", 97, null, "snoRNA", "family-6", "validation"],
				["fam-079", 77, null, "miRNA precursor", "family-1", "validation"],
				["fam-080", 108, null, "riboswitch", "family-2", "validation"],
				["fam-081", 75, null, "tRNA", "family-3", "validation"],
				["fam-082", 115, null, "5S rRNA", "family-4", "validation"],
				["fam-083", 73, null, "snoRNA", "family-5", "validation"],
				["fam-084", 81, null, "miRNA precursor", "family-6", "validation"],
				["fam-085", 94, null, "riboswitch", "family-1", "validation"],
				["fam-086", 72, null, "tRNA", "family-2", "validation"],
				["fam-087", 116, null, "5S rRNA", "family-3", "validation"],
				["fam-088", 76, null, "snoRNA", "family-4", "validation"],
				["fam-089", 80, null, "miRNA precursor", "family-5", "test"],
				["fam-090", 108, null, "riboswitch", "family-6", "test"],
				["fam-091", 75, null, "tRNA", "family-1", "test"],
				["fam-092", 114, null, "5S rRNA", "family-2", "test"],
				["fam-093", 75, null, "snoRNA", "family-3", "test"],
				["fam-094", 71, null, "miRNA precursor", "family-4", "test"],
				["fam-095", 101, null, "riboswitch", "family-5", "test"],
				["fam-096", 77, null, "tRNA", "family-6", "test"],
				["fam-097", 119, null, "5S rRNA", "family-1", "test"],
				["fam-098", 84, null, "snoRNA", "family-2", "test"],
				["fam-099", 80, null, "miRNA precursor", "family-3", "test"],
				["fam-100", 105, null, "riboswitch", "family-4", "test"],
				["fam-101", 73, null, "tRNA", "family-5", "test"],
				["fam-102", 115, null, "5S rRNA", "family-6", "test"],
				["fam-103", 70, null, "snoRNA", "family-1", "test"],
				["fam-104", 86, null, "miRNA precursor", "family-2", "test"],
				["fam-105", 89, null, "riboswitch", "family-3", "test"],
				["fam-106", 77, null, "tRNA", "family-4", "test"],
				["fam-107", 113, null, "5S rRNA", "family-5", "test"],
				["fam-108", 81, null, "snoRNA", "family-6", "test"],
				["fam-109", 84, null, "miRNA precursor", "family-1", "test"],
				["fam-110", 106, null, "riboswitch", "family-2", "test"],
				["fam-111", 76, null, "tRNA", "family-3", "test"],
				["fam-112", 113, null, "5S rRNA", "family-4", "test"],
				["fam-113", 71, null, "snoRNA", "family-5", "test"],
				["fam-114", 70, null, "miRNA precursor", "family-6", "test"],
				["fam-115", 117, null, "riboswitch", "family-1", "test"],
				["fam-116", 73, null, "tRNA", "family-2", "test"],
				["fam-117", 114, null, "5S rRNA", "family-3", "test"],
				["fam-118", 93, null, "snoRNA", "family-4", "test"],
				["fam-119", 60, null, "miRNA precursor", "family-5", "test"],
				["fam-120", 89, null, "riboswitch", "family-6", "test"]
			]},
			"5": {"name": "gc-fraction.csv", "task": "regression", "records": [
				["gc-001", 87, 42, "0.4828", "cluster-1", "train"],
				["gc-002", 70, 46, "0.6571", "cluster-2", "train"],
				["gc-003", 81, 25, "0.3086", "cluster-3", "train"],
				["gc-004", 77, 38, "0.4935", "cluster-1", "train"],
				["gc-005", 51, 20, "0.3922", "cluster-2", "train"],
				["gc-006", 55, 27, "0.4909", "cluster-3", "train"],
				["gc-007", 78, 38, "0.4872", "cluster-1", "train"],
				["gc-008", 72, 39, "0.5417", "cluster-2", "train"],
				["gc-009", 54, 34, "0.6296", "cluster-3", "train"],
				["gc-010", 63, 19, "0.3016", "cluster-1", "train"],
				["gc-011", 61, 31, "0.5082", "cluster-2", "train"],
				["gc-012", 65, 25, "0.3846", "cluster-3", "train"],
				["gc-013", 72, 27, "0.3750", "cluster-1", "train"],
				["gc-014", 52, 20, "0.3846", "cluster-2", "train"],
				["gc-015", 87, 54, "0.6207", "cluster-3", "train"],
				["gc-016", 56, 21, "0.3750", "cluster-1", "train"],
				["gc-017", 48, 14, "0.2917", "cluster-2", "train"],
				["gc-018", 61, 42, "0.6885", "cluster-3", "train"],
				["gc-019", 61, 23, "0.3770", "cluster-1", "train"],
				["gc-020", 58, 26, "0.4483", "cluster-2", "train"],
				["gc-021", 68, 26, "0.3824", "cluster-3", "validation"],
				["gc-022", 82, 38, "0.4634", "cluster-1", "validation"],
				["gc-023", 59, 40, "0.6780", "cluster-2", "validation"],
				["gc-024", 60, 30, "0.5000", "cluster-3", "validation"],
				["gc-025", 67, 20, "0.2985", "cluster-1", "test"],
				["gc-026", 71, 34, "0.4789", "cluster-2", "test"],
				["gc-027", 58, 21, "0.3621", "cluster-3", "test"],
				["gc-028", 64, 21, "0.3281", "cluster-1", "test"],
				["gc-029", 69, 30, "0.4348", "cluster-2", "test"],
				["gc-030", 86, 26, "0.3023", "cluster-3", "test"]
			]},
			"6": {"name": "aptamer-affinity.csv", "task": "regression", "records": [
				["apt-001", 110, null, "7.30", null, null],
				["apt-002", 65, null, "6.94", null, null],
				["apt-003", 76, null, "5.15", null, null],
				["apt-004", 69, null, "7.65", null, null],
				["apt-005", 90, null, "8.86", null, null],
				["apt-006", 107, null, "6.49", null, null],
				["apt-007", 109, null, "5.09", null, null],
				["apt-008", 91, null, "8.21", null, null],
				["apt-009", 106, null, "8.49", null, null],
				["apt-010", 94, null, "7.16", null, null],
				["apt-011", 66, null, "5.77", null, null],
				["apt-012", 95, null, "7.80", null, null],
				["apt-013", 106, null, "6.06", null, null],
				["apt-014", 99, null, "7.74", null, null],
				["apt-015", 87, null, "6.34", null, null],
				["apt-016", 65, null, "6.45", null, null],
				["apt-017", 86, null, "8.22", null, null],
				["apt-018", 88, null, "7.80", null, null],
				["apt-019", 108, null, "5.79", null, null],
				["apt-020", 100, null, "8.19", null, null],
				["apt-021", 66, null, "8.81", null, null],
				["apt-022", 97, null, "8.61", null, null],
				["apt-023", 101, null, "8.65", null, null],
				["apt-024", 91, null, "8.73", null, null],
				["apt-025", 72, null, "7.06", null, null],
				["apt-026", 101, null, "8.88", null, null],
				["apt-027", 92, null, "8.91", null, null],
				["apt-028", 61, null, "7.53", null, null],
				["apt-029", 75, null, "7.41", null, null],
				["apt-030", 79, null, "6.43", null, null],
				["apt-031", 67, null, "5.36", null, null],
				["apt-032", 103, null, "7.10", null, null],
				["apt-033", 67, null, "7.43", null, null],
				["apt-034", 77, null, "6.25", null, null],
				["apt-035", 72, null, "6.52", null, null],
				["apt-036", 74, null, "5.55", null, null],
				["apt-037", 73, null, "8.34", null, null],
				["apt-038", 104, null, "7.09", null, null],
				["apt-039", 72, null, "8.11", null, null],
				["apt-040", 61, null, "7.59", null, null]
			]}
		},
		"heads": {
			"21": {"dataset": 4, "name": "Linear probe", "architecture": "linear", "depth": 12, "split": {"strategy": "predefined", "seed": 42, "counts": {"train": 72, "validation": 16, "test": 32}, "protocol": "held-out test split, fixed before training"}, "held_out": ["fam-089", "fam-090", "fam-091", "fam-092", "fam-093", "fam-094", "fam-095", "fam-096", "fam-097", "fam-098", "fam-099", "fam-100", "fam-101", "fam-102", "fam-103", "fam-104", "fam-105", "fam-106", "fam-107", "fam-108", "fam-109", "fam-110", "fam-111", "fam-112", "fam-113", "fam-114", "fam-115", "fam-116", "fam-117", "fam-118", "fam-119", "fam-120"], "predictions": ["riboswitch", "riboswitch", "miRNA precursor", "5S rRNA", "snoRNA", "tRNA", "riboswitch", "riboswitch", "riboswitch", "snoRNA", "riboswitch", "riboswitch", "snoRNA", "5S rRNA", "snoRNA", "miRNA precursor", "miRNA precursor", "tRNA", "5S rRNA", "snoRNA", "miRNA precursor", "snoRNA", "5S rRNA", "5S rRNA", "snoRNA", "miRNA precursor", "riboswitch", "tRNA", "5S rRNA", "snoRNA", "riboswitch", "riboswitch"]},
			"22": {"dataset": 4, "name": "MLP probe", "architecture": "mlp", "depth": 12, "split": {"strategy": "predefined", "seed": 42, "counts": {"train": 72, "validation": 16, "test": 32}, "protocol": "held-out test split, fixed before training"}, "held_out": ["fam-089", "fam-090", "fam-091", "fam-092", "fam-093", "fam-094", "fam-095", "fam-096", "fam-097", "fam-098", "fam-099", "fam-100", "fam-101", "fam-102", "fam-103", "fam-104", "fam-105", "fam-106", "fam-107", "fam-108", "fam-109", "fam-110", "fam-111", "fam-112", "fam-113", "fam-114", "fam-115", "fam-116", "fam-117", "fam-118", "fam-119", "fam-120"], "predictions": ["miRNA precursor", "riboswitch", "tRNA", "5S rRNA", "snoRNA", "miRNA precursor", "riboswitch", "tRNA", "5S rRNA", "snoRNA", "riboswitch", "riboswitch", "tRNA", "5S rRNA", "5S rRNA", "miRNA precursor", "riboswitch", "tRNA", "5S rRNA", "5S rRNA", "miRNA precursor", "riboswitch", "tRNA", "5S rRNA", "tRNA", "miRNA precursor", "riboswitch", "tRNA", "5S rRNA", "snoRNA", "riboswitch", "riboswitch"]},
			"23": {"dataset": 4, "name": "Linear probe \u00b7 layer 6", "architecture": "linear", "depth": 6, "split": {"strategy": "predefined", "seed": 42, "counts": {"train": 72, "validation": 16, "test": 32}, "protocol": "held-out test split, fixed before training"}, "held_out": ["fam-089", "fam-090", "fam-091", "fam-092", "fam-093", "fam-094", "fam-095", "fam-096", "fam-097", "fam-098", "fam-099", "fam-100", "fam-101", "fam-102", "fam-103", "fam-104", "fam-105", "fam-106", "fam-107", "fam-108", "fam-109", "fam-110", "fam-111", "fam-112", "fam-113", "fam-114", "fam-115", "fam-116", "fam-117", "fam-118", "fam-119", "fam-120"], "predictions": ["miRNA precursor", "riboswitch", "tRNA", "5S rRNA", "snoRNA", "miRNA precursor", "riboswitch", "tRNA", "5S rRNA", "snoRNA", "tRNA", "riboswitch", "5S rRNA", "5S rRNA", "snoRNA", "snoRNA", "riboswitch", "tRNA", "5S rRNA", "snoRNA", "miRNA precursor", "riboswitch", "tRNA", "5S rRNA", "snoRNA", "miRNA precursor", "riboswitch", "tRNA", "5S rRNA", "5S rRNA", "5S rRNA", "tRNA"]},
			"24": {"dataset": 5, "name": "GC linear", "architecture": "linear", "depth": 12, "split": {"strategy": "predefined", "seed": 42, "counts": {"train": 20, "validation": 4, "test": 6}, "protocol": "held-out test split, fixed before training"}, "held_out": ["gc-025", "gc-026", "gc-027", "gc-028", "gc-029", "gc-030"], "predictions": [0.2877, 0.4558, 0.3208, 0.3093, 0.427, 0.301]},
			"25": {"dataset": 5, "name": "GC MLP", "architecture": "mlp", "depth": 12, "split": {"strategy": "predefined", "seed": 42, "counts": {"train": 20, "validation": 4, "test": 6}, "protocol": "held-out test split, fixed before training"}, "held_out": ["gc-025", "gc-026", "gc-027", "gc-028", "gc-029", "gc-030"], "predictions": [0.3351, 0.3331, 0.3877, 0.3191, 0.5399, 0.3384]},
			"26": {"dataset": 4, "name": "Linear probe \u00b7 random split", "architecture": "linear", "depth": 12, "split": {"strategy": "random", "seed": 7, "counts": {"train": 70, "validation": 18, "test": 32}, "protocol": "Seeded record split; target fractions train=0.7, validation=0.15, remainder test."}, "held_out": ["fam-001", "fam-002", "fam-003", "fam-017", "fam-023", "fam-025", "fam-027", "fam-028", "fam-031", "fam-032", "fam-033", "fam-042", "fam-045", "fam-048", "fam-074", "fam-077", "fam-079", "fam-083", "fam-085", "fam-087", "fam-089", "fam-091", "fam-095", "fam-097", "fam-098", "fam-099", "fam-102", "fam-107", "fam-112", "fam-113", "fam-115", "fam-117"], "predictions": ["tRNA", "5S rRNA", "snoRNA", "5S rRNA", "miRNA precursor", "riboswitch", "5S rRNA", "5S rRNA", "tRNA", "5S rRNA", "miRNA precursor", "5S rRNA", "riboswitch", "snoRNA", "miRNA precursor", "5S rRNA", "miRNA precursor", "tRNA", "riboswitch", "5S rRNA", "miRNA precursor", "tRNA", "tRNA", "5S rRNA", "snoRNA", "miRNA precursor", "5S rRNA", "5S rRNA", "tRNA", "snoRNA", "tRNA", "riboswitch"]},
			"27": {"dataset": 6, "name": "Aptamer linear", "architecture": "linear", "depth": 12, "split": {"strategy": "similarity", "seed": 7, "counts": {"train": 22, "validation": 6, "test": 12}, "protocol": "Connected components of aligned identity over the shorter sequence >= 0.8 (semi-global edit distance, rule version 1): 28 components, largest 7 of 40 records; target fractions train=0.7, validation=0.15, remainder test.", "units": {"rule": "aligned identity over the shorter sequence", "rule_version": 1, "threshold": 0.8, "count": 28, "largest": 7, "sizes": {"7": 1, "3": 2, "2": 2, "1": 23}, "record_unit": {"apt-001": 0, "apt-002": 1, "apt-003": 2, "apt-004": 3, "apt-005": 4, "apt-006": 5, "apt-007": 6, "apt-008": 7, "apt-009": 8, "apt-010": 0, "apt-011": 0, "apt-012": 6, "apt-013": 9, "apt-014": 10, "apt-015": 11, "apt-016": 12, "apt-017": 0, "apt-018": 0, "apt-019": 13, "apt-020": 14, "apt-021": 15, "apt-022": 16, "apt-023": 4, "apt-024": 17, "apt-025": 18, "apt-026": 19, "apt-027": 20, "apt-028": 21, "apt-029": 16, "apt-030": 0, "apt-031": 6, "apt-032": 22, "apt-033": 0, "apt-034": 23, "apt-035": 12, "apt-036": 24, "apt-037": 25, "apt-038": 26, "apt-039": 27, "apt-040": 12}}}, "held_out": ["apt-001", "apt-003", "apt-010", "apt-011", "apt-017", "apt-018", "apt-021", "apt-026", "apt-027", "apt-028", "apt-030", "apt-033"], "predictions": [6.9675, 5.3369, 6.9223, 5.6081, 8.1091, 6.8369, 8.9367, 9.0166, 8.9672, 7.542, 6.4521, 7.5082]},
			"28": {"dataset": 6, "name": "Aptamer MLP", "architecture": "mlp", "depth": 12, "split": {"strategy": "similarity", "seed": 7, "counts": {"train": 22, "validation": 6, "test": 12}, "protocol": "Connected components of aligned identity over the shorter sequence >= 0.8 (semi-global edit distance, rule version 1): 28 components, largest 7 of 40 records; target fractions train=0.7, validation=0.15, remainder test.", "units": {"rule": "aligned identity over the shorter sequence", "rule_version": 1, "threshold": 0.8, "count": 28, "largest": 7, "sizes": {"7": 1, "3": 2, "2": 2, "1": 23}, "record_unit": {"apt-001": 0, "apt-002": 1, "apt-003": 2, "apt-004": 3, "apt-005": 4, "apt-006": 5, "apt-007": 6, "apt-008": 7, "apt-009": 8, "apt-010": 0, "apt-011": 0, "apt-012": 6, "apt-013": 9, "apt-014": 10, "apt-015": 11, "apt-016": 12, "apt-017": 0, "apt-018": 0, "apt-019": 13, "apt-020": 14, "apt-021": 15, "apt-022": 16, "apt-023": 4, "apt-024": 17, "apt-025": 18, "apt-026": 19, "apt-027": 20, "apt-028": 21, "apt-029": 16, "apt-030": 0, "apt-031": 6, "apt-032": 22, "apt-033": 0, "apt-034": 23, "apt-035": 12, "apt-036": 24, "apt-037": 25, "apt-038": 26, "apt-039": 27, "apt-040": 12}}}, "held_out": ["apt-001", "apt-003", "apt-010", "apt-011", "apt-017", "apt-018", "apt-021", "apt-026", "apt-027", "apt-028", "apt-030", "apt-033"], "predictions": [7.3634, 5.2177, 7.6367, 5.7475, 7.7079, 7.8946, 9.0203, 8.6964, 8.7822, 7.4723, 6.4263, 7.1585]},
			"29": {"dataset": 6, "name": "Aptamer linear \u00b7 0.5 split", "architecture": "linear", "depth": 12, "split": {"strategy": "similarity", "seed": 5, "counts": {"train": 22, "validation": 6, "test": 12}, "protocol": "Connected components of aligned identity over the shorter sequence >= 0.8 (semi-global edit distance, rule version 1): 28 components, largest 7 of 40 records; target fractions train=0.7, validation=0.15, remainder test."}, "held_out": ["apt-004", "apt-007", "apt-008", "apt-012", "apt-013", "apt-015", "apt-016", "apt-031", "apt-035", "apt-038", "apt-039", "apt-040"], "predictions": [7.9461, 4.6499, 7.5979, 8.2173, 5.6757, 5.9304, 6.4001, 5.3101, 5.9186, 7.8711, 7.952, 6.9029]},
			"30": {"dataset": 6, "name": "Aptamer MLP \u00b7 0.5 split", "architecture": "mlp", "depth": 12, "split": {"strategy": "similarity", "seed": 5, "counts": {"train": 22, "validation": 6, "test": 12}, "protocol": "Connected components of aligned identity over the shorter sequence >= 0.8 (semi-global edit distance, rule version 1): 28 components, largest 7 of 40 records; target fractions train=0.7, validation=0.15, remainder test."}, "held_out": ["apt-004", "apt-007", "apt-008", "apt-012", "apt-013", "apt-015", "apt-016", "apt-031", "apt-035", "apt-038", "apt-039", "apt-040"], "predictions": [7.2387, 4.8828, 7.553, 7.7668, 5.859, 6.6479, 6.0519, 5.0691, 6.531, 7.4844, 8.0974, 7.0589]}
		},
		"comparisons": {
			"split:21,22": {"uncertainty": 0, "primary": [0, 1], "warnings": [0]},
			"record:21,22": {"uncertainty": 1, "primary": [0, 1], "warnings": []},
			"group:21,22": {"uncertainty": 2, "primary": [2, 3], "warnings": [1]},
			"split:21,23": {"uncertainty": 0, "primary": [0, 4], "warnings": [0]},
			"record:21,23": {"uncertainty": 1, "primary": [0, 4], "warnings": []},
			"group:21,23": {"uncertainty": 2, "primary": [2, 5], "warnings": [2]},
			"split:22,21": {"uncertainty": 0, "primary": [6, 7], "warnings": [0]},
			"record:22,21": {"uncertainty": 1, "primary": [6, 7], "warnings": []},
			"group:22,21": {"uncertainty": 2, "primary": [8, 9], "warnings": [3]},
			"split:22,23": {"uncertainty": 0, "primary": [6, 10], "warnings": [0]},
			"record:22,23": {"uncertainty": 1, "primary": [6, 10], "warnings": []},
			"group:22,23": {"uncertainty": 2, "primary": [8, 11], "warnings": [2]},
			"split:23,21": {"uncertainty": 0, "primary": [12, 13], "warnings": [0]},
			"record:23,21": {"uncertainty": 1, "primary": [12, 13], "warnings": []},
			"group:23,21": {"uncertainty": 2, "primary": [14, 15], "warnings": [4]},
			"split:23,22": {"uncertainty": 0, "primary": [12, 16], "warnings": [0]},
			"record:23,22": {"uncertainty": 1, "primary": [12, 16], "warnings": []},
			"group:23,22": {"uncertainty": 2, "primary": [14, 17], "warnings": [5]},
			"split:21,22,23": {"uncertainty": 0, "primary": [0, 1, 4], "warnings": [0, 6]},
			"record:21,22,23": {"uncertainty": 1, "primary": [0, 1, 4], "warnings": [6]},
			"group:21,22,23": {"uncertainty": 2, "primary": [2, 3, 5], "warnings": [7, 6]},
			"split:21,23,22": {"uncertainty": 0, "primary": [0, 4, 1], "warnings": [0, 6]},
			"record:21,23,22": {"uncertainty": 1, "primary": [0, 4, 1], "warnings": [6]},
			"group:21,23,22": {"uncertainty": 2, "primary": [2, 5, 3], "warnings": [8, 6]},
			"split:22,21,23": {"uncertainty": 0, "primary": [6, 7, 10], "warnings": [0, 6]},
			"record:22,21,23": {"uncertainty": 1, "primary": [6, 7, 10], "warnings": [6]},
			"group:22,21,23": {"uncertainty": 2, "primary": [8, 9, 11], "warnings": [9, 6]},
			"split:22,23,21": {"uncertainty": 0, "primary": [6, 10, 7], "warnings": [0, 6]},
			"record:22,23,21": {"uncertainty": 1, "primary": [6, 10, 7], "warnings": [6]},
			"group:22,23,21": {"uncertainty": 2, "primary": [8, 11, 9], "warnings": [10, 6]},
			"split:23,21,22": {"uncertainty": 0, "primary": [12, 13, 16], "warnings": [0, 6]},
			"record:23,21,22": {"uncertainty": 1, "primary": [12, 13, 16], "warnings": [6]},
			"group:23,21,22": {"uncertainty": 2, "primary": [14, 15, 17], "warnings": [11, 6]},
			"split:23,22,21": {"uncertainty": 0, "primary": [12, 16, 13], "warnings": [0, 6]},
			"record:23,22,21": {"uncertainty": 1, "primary": [12, 16, 13], "warnings": [6]},
			"group:23,22,21": {"uncertainty": 2, "primary": [14, 17, 15], "warnings": [12, 6]},
			"split:24,25": {"uncertainty": 3, "primary": [18, 19], "warnings": [13, 14, 15]},
			"record:24,25": {"uncertainty": 4, "primary": [18, 19], "warnings": [14, 15]},
			"group:24,25": {"uncertainty": 5, "primary": [20, 21], "warnings": [16, 17]},
			"split:25,24": {"uncertainty": 3, "primary": [22, 23], "warnings": [13, 14, 15]},
			"record:25,24": {"uncertainty": 4, "primary": [22, 23], "warnings": [14, 15]},
			"group:25,24": {"uncertainty": 5, "primary": [24, 25], "warnings": [16, 18]},
			"split:27,28": {"uncertainty": 6, "primary": [26, 27], "warnings": [19]},
			"record:27,28": {"uncertainty": 7, "primary": [28, 29], "warnings": [20, 21, 22]},
			"group:27,28": {"error": "Group analysis requires a group label for every held-out record"},
			"split:28,27": {"uncertainty": 6, "primary": [30, 31], "warnings": [19]},
			"record:28,27": {"uncertainty": 7, "primary": [32, 33], "warnings": [20, 21, 22]},
			"group:28,27": {"error": "Group analysis requires a group label for every held-out record"},
			"split:29,30": {"uncertainty": 8, "primary": [34, 35], "warnings": [23, 21, 22]},
			"record:29,30": {"uncertainty": 7, "primary": [34, 35], "warnings": [24, 21, 22]},
			"group:29,30": {"error": "Group analysis requires a group label for every held-out record"},
			"split:30,29": {"uncertainty": 8, "primary": [36, 37], "warnings": [25, 21, 22]},
			"record:30,29": {"uncertainty": 7, "primary": [36, 37], "warnings": [26, 21, 22]},
			"group:30,29": {"error": "Group analysis requires a group label for every held-out record"}
		},
		"uncertainty": [
			{"unit": "record", "unit_rule": null, "unit_source": "split", "units": 32, "records": 32, "effective_units": 32.0, "largest_share": 0.03125, "degrees_of_freedom": 31.0, "seed": 42, "nominal_level": 0.95, "tail_check": null, "estimate": {"method": "Clopper-Pearson exact interval", "status": "labelled", "level": 0.95, "withheld_because": null, "simulated_effective_units": 30, "simulated_coverage": [0.952, 0.997]}, "difference": {"definition": "candidate minus reference", "method": "Newcombe hybrid score interval for paired proportions", "status": "labelled", "level": 0.95, "withheld_because": null, "simulated_effective_units": 30, "simulated_coverage": [0.948, 1.0], "test": {"method": "paired sign-flip test", "statistic": "sum over units of candidate minus reference correct records", "alternative": "two-sided", "null_hypothesis": "the two heads are exchangeable within each unit", "exact_up_to_units": 30, "replicates": 10000}}},
			{"unit": "record", "unit_rule": null, "unit_source": "requested", "units": 32, "records": 32, "effective_units": 32.0, "largest_share": 0.03125, "degrees_of_freedom": 31.0, "seed": 42, "nominal_level": 0.95, "tail_check": null, "estimate": {"method": "Clopper-Pearson exact interval", "status": "labelled", "level": 0.95, "withheld_because": null, "simulated_effective_units": 30, "simulated_coverage": [0.952, 0.997]}, "difference": {"definition": "candidate minus reference", "method": "Newcombe hybrid score interval for paired proportions", "status": "labelled", "level": 0.95, "withheld_because": null, "simulated_effective_units": 30, "simulated_coverage": [0.948, 1.0], "test": {"method": "paired sign-flip test", "statistic": "sum over units of candidate minus reference correct records", "alternative": "two-sided", "null_hypothesis": "the two heads are exchangeable within each unit", "exact_up_to_units": 30, "replicates": 10000}}},
			{"unit": "group", "unit_rule": "imported group label", "unit_source": "requested", "units": 6, "records": 32, "effective_units": 5.953488372093023, "largest_share": 0.1875, "degrees_of_freedom": 4.953488372093023, "seed": 42, "nominal_level": 0.95, "tail_check": null, "estimate": {"method": "Clopper-Pearson interval on Kish's effective number of units", "status": "labelled", "level": 0.95, "withheld_because": null, "simulated_effective_units": 5, "simulated_coverage": [0.9705, 1.0]}, "difference": {"definition": "candidate minus reference", "method": "Newcombe hybrid score interval on counts scaled to Kish's effective number of units", "status": "labelled", "level": 0.95, "withheld_because": null, "simulated_effective_units": 5, "simulated_coverage": [0.999, 1.0], "test": {"method": "paired sign-flip test", "statistic": "sum over units of candidate minus reference correct records", "alternative": "two-sided", "null_hypothesis": "the two heads are exchangeable within each unit", "exact_up_to_units": 30, "replicates": 10000}}},
			{"unit": "record", "unit_rule": null, "unit_source": "split", "units": 6, "records": 6, "effective_units": 6.0, "largest_share": 0.16666666666666666, "degrees_of_freedom": 5.0, "seed": 42, "nominal_level": 0.95, "tail_check": {"statistic": "largest unit's share of the squared error, and of the absolute unit-level difference", "estimate_threshold": 0.967, "difference_threshold": 0.937, "withholds": false}, "estimate": {"method": "leave-one-unit-out jackknife t interval for the log mean squared error", "status": "withheld", "level": null, "withheld_because": "low simulated coverage", "simulated_effective_units": 5, "simulated_coverage": [0.8675, 0.949]}, "difference": {"definition": "candidate minus reference", "method": "leave-one-unit-out jackknife t interval", "status": "approximate", "level": null, "withheld_because": null, "simulated_effective_units": 5, "simulated_coverage": [0.9215, 0.956], "test": {"method": "paired sign-flip test", "statistic": "sum over units of candidate minus reference squared errors", "alternative": "two-sided", "null_hypothesis": "the two heads are exchangeable within each unit", "exact_up_to_units": 30, "replicates": 10000}}},
			{"unit": "record", "unit_rule": null, "unit_source": "requested", "units": 6, "records": 6, "effective_units": 6.0, "largest_share": 0.16666666666666666, "degrees_of_freedom": 5.0, "seed": 42, "nominal_level": 0.95, "tail_check": {"statistic": "largest unit's share of the squared error, and of the absolute unit-level difference", "estimate_threshold": 0.967, "difference_threshold": 0.937, "withholds": false}, "estimate": {"method": "leave-one-unit-out jackknife t interval for the log mean squared error", "status": "withheld", "level": null, "withheld_because": "low simulated coverage", "simulated_effective_units": 5, "simulated_coverage": [0.8675, 0.949]}, "difference": {"definition": "candidate minus reference", "method": "leave-one-unit-out jackknife t interval", "status": "approximate", "level": null, "withheld_because": null, "simulated_effective_units": 5, "simulated_coverage": [0.9215, 0.956], "test": {"method": "paired sign-flip test", "statistic": "sum over units of candidate minus reference squared errors", "alternative": "two-sided", "null_hypothesis": "the two heads are exchangeable within each unit", "exact_up_to_units": 30, "replicates": 10000}}},
			{"unit": "group", "unit_rule": "imported group label", "unit_source": "requested", "units": 3, "records": 6, "effective_units": 3.0, "largest_share": 0.3333333333333333, "degrees_of_freedom": 2.0, "seed": 42, "nominal_level": 0.95, "tail_check": {"statistic": "largest unit's share of the squared error, and of the absolute unit-level difference", "estimate_threshold": null, "difference_threshold": null, "withholds": false}, "estimate": {"method": "leave-one-unit-out jackknife t interval for the log mean squared error", "status": "withheld", "level": null, "withheld_because": "few effective units", "simulated_effective_units": null, "simulated_coverage": null}, "difference": {"definition": "candidate minus reference", "method": "leave-one-unit-out jackknife t interval", "status": "withheld", "level": null, "withheld_because": "few effective units", "simulated_effective_units": null, "simulated_coverage": null, "test": {"method": "paired sign-flip test", "statistic": "sum over units of candidate minus reference squared errors", "alternative": "two-sided", "null_hypothesis": "the two heads are exchangeable within each unit", "exact_up_to_units": 30, "replicates": 10000}}},
			{"unit": "group", "unit_rule": "aligned identity over the shorter sequence \u2265 0.8", "unit_source": "split", "units": 6, "records": 12, "effective_units": 2.6666666666666665, "largest_share": 0.5833333333333334, "degrees_of_freedom": 1.6666666666666665, "seed": 42, "nominal_level": 0.95, "tail_check": {"statistic": "largest unit's share of the squared error, and of the absolute unit-level difference", "estimate_threshold": null, "difference_threshold": null, "withholds": false}, "estimate": {"method": "leave-one-unit-out jackknife t interval for the log mean squared error", "status": "withheld", "level": null, "withheld_because": "dominant unit", "simulated_effective_units": null, "simulated_coverage": null}, "difference": {"definition": "candidate minus reference", "method": "leave-one-unit-out jackknife t interval", "status": "withheld", "level": null, "withheld_because": "dominant unit", "simulated_effective_units": null, "simulated_coverage": null, "test": {"method": "paired sign-flip test", "statistic": "sum over units of candidate minus reference squared errors", "alternative": "two-sided", "null_hypothesis": "the two heads are exchangeable within each unit", "exact_up_to_units": 30, "replicates": 10000}}},
			{"unit": "record", "unit_rule": null, "unit_source": "requested", "units": 12, "records": 12, "effective_units": 12.0, "largest_share": 0.08333333333333333, "degrees_of_freedom": 11.0, "seed": 42, "nominal_level": 0.95, "tail_check": {"statistic": "largest unit's share of the squared error, and of the absolute unit-level difference", "estimate_threshold": 0.858, "difference_threshold": 0.832, "withholds": false}, "estimate": {"method": "leave-one-unit-out jackknife t interval for the log mean squared error", "status": "withheld", "level": null, "withheld_because": "low simulated coverage", "simulated_effective_units": 10, "simulated_coverage": [0.8675, 0.949]}, "difference": {"definition": "candidate minus reference", "method": "leave-one-unit-out jackknife t interval", "status": "approximate", "level": null, "withheld_because": null, "simulated_effective_units": 10, "simulated_coverage": [0.9215, 0.956], "test": {"method": "paired sign-flip test", "statistic": "sum over units of candidate minus reference squared errors", "alternative": "two-sided", "null_hypothesis": "the two heads are exchangeable within each unit", "exact_up_to_units": 30, "replicates": 10000}}},
			{"unit": "record", "unit_rule": null, "unit_source": "fallback", "units": 12, "records": 12, "effective_units": 12.0, "largest_share": 0.08333333333333333, "degrees_of_freedom": 11.0, "seed": 42, "nominal_level": 0.95, "tail_check": {"statistic": "largest unit's share of the squared error, and of the absolute unit-level difference", "estimate_threshold": 0.858, "difference_threshold": 0.832, "withholds": false}, "estimate": {"method": "leave-one-unit-out jackknife t interval for the log mean squared error", "status": "withheld", "level": null, "withheld_because": "low simulated coverage", "simulated_effective_units": 10, "simulated_coverage": [0.8675, 0.949]}, "difference": {"definition": "candidate minus reference", "method": "leave-one-unit-out jackknife t interval", "status": "approximate", "level": null, "withheld_because": null, "simulated_effective_units": 10, "simulated_coverage": [0.9215, 0.956], "test": {"method": "paired sign-flip test", "statistic": "sum over units of candidate minus reference squared errors", "alternative": "two-sided", "null_hypothesis": "the two heads are exchangeable within each unit", "exact_up_to_units": 30, "replicates": 10000}}}
		],
		"primary": [
			{"estimate": 0.65625, "interval": [0.4680689637197317, 0.8142809082834337], "difference": 0.0, "difference_interval": null, "p_value": null, "p_value_exact": null, "smallest_p": null, "differing_units": null, "squared_error_share": null, "difference_share": null},
			{"estimate": 0.84375, "interval": [0.6721212343179588, 0.9472494355978656], "difference": 0.1875, "difference_interval": [-0.025844430605036856, 0.3815410540217737], "p_value": 0.14599609375, "p_value_exact": true, "smallest_p": 0.00048828125, "differing_units": 12, "squared_error_share": null, "difference_share": null},
			{"estimate": 0.65625, "interval": [0.21389205159658997, 0.953577235360539], "difference": 0.0, "difference_interval": null, "p_value": null, "p_value_exact": null, "smallest_p": null, "differing_units": null, "squared_error_share": null, "difference_share": null},
			{"estimate": 0.84375, "interval": [0.36648065213274883, 0.9969034346618295], "difference": 0.1875, "difference_interval": [-0.27950392415859754, 0.5747735805991906], "p_value": 0.0625, "p_value_exact": true, "smallest_p": 0.0625, "differing_units": 5, "squared_error_share": null, "difference_share": null},
			{"estimate": 0.8125, "interval": [0.6356076901359098, 0.9279238345415022], "difference": 0.15625, "difference_interval": [-0.05234211265697419, 0.349075986259894], "p_value": 0.2265625, "p_value_exact": true, "smallest_p": 0.0009765625, "differing_units": 11, "squared_error_share": null, "difference_share": null},
			{"estimate": 0.8125, "interval": [0.33784131277617047, 0.9933655177276197], "difference": 0.15625, "difference_interval": [-0.3080510633954382, 0.5511759561255751], "p_value": 0.25, "p_value_exact": true, "smallest_p": 0.25, "differing_units": 3, "squared_error_share": null, "difference_share": null},
			{"estimate": 0.84375, "interval": [0.6721212343179588, 0.9472494355978656], "difference": 0.0, "difference_interval": null, "p_value": null, "p_value_exact": null, "smallest_p": null, "differing_units": null, "squared_error_share": null, "difference_share": null},
			{"estimate": 0.65625, "interval": [0.4680689637197317, 0.8142809082834337], "difference": -0.1875, "difference_interval": [-0.3815410540217737, 0.025844430605036856], "p_value": 0.14599609375, "p_value_exact": true, "smallest_p": 0.00048828125, "differing_units": 12, "squared_error_share": null, "difference_share": null},
			{"estimate": 0.84375, "interval": [0.36648065213274883, 0.9969034346618295], "difference": 0.0, "difference_interval": null, "p_value": null, "p_value_exact": null, "smallest_p": null, "differing_units": null, "squared_error_share": null, "difference_share": null},
			{"estimate": 0.65625, "interval": [0.21389205159658997, 0.953577235360539], "difference": -0.1875, "difference_interval": [-0.5747735805991906, 0.27950392415859754], "p_value": 0.0625, "p_value_exact": true, "smallest_p": 0.0625, "differing_units": 5, "squared_error_share": null, "difference_share": null},
			{"estimate": 0.8125, "interval": [0.6356076901359098, 0.9279238345415022], "difference": -0.03125, "difference_interval": [-0.2087229517499477, 0.14705448369429694], "p_value": 1.0, "p_value_exact": true, "smallest_p": 0.015625, "differing_units": 7, "squared_error_share": null, "difference_share": null},
			{"estimate": 0.8125, "interval": [0.33784131277617047, 0.9933655177276197], "difference": -0.03125, "difference_interval": [-0.44789321081935024, 0.39547524816658536], "p_value": 1.0, "p_value_exact": true, "smallest_p": 0.25, "differing_units": 3, "squared_error_share": null, "difference_share": null},
			{"estimate": 0.8125, "interval": [0.6356076901359098, 0.9279238345415022], "difference": 0.0, "difference_interval": null, "p_value": null, "p_value_exact": null, "smallest_p": null, "differing_units": null, "squared_error_share": null, "difference_share": null},
			{"estimate": 0.65625, "interval": [0.4680689637197317, 0.8142809082834337], "difference": -0.15625, "difference_interval": [-0.349075986259894, 0.05234211265697419], "p_value": 0.2265625, "p_value_exact": true, "smallest_p": 0.0009765625, "differing_units": 11, "squared_error_share": null, "difference_share": null},
			{"estimate": 0.8125, "interval": [0.33784131277617047, 0.9933655177276197], "difference": 0.0, "difference_interval": null, "p_value": null, "p_value_exact": null, "smallest_p": null, "differing_units": null, "squared_error_share": null, "difference_share": null},
			{"estimate": 0.65625, "interval": [0.21389205159658997, 0.953577235360539], "difference": -0.15625, "difference_interval": [-0.5511759561255751, 0.3080510633954382], "p_value": 0.25, "p_value_exact": true, "smallest_p": 0.25, "differing_units": 3, "squared_error_share": null, "difference_share": null},
			{"estimate": 0.84375, "interval": [0.6721212343179588, 0.9472494355978656], "difference": 0.03125, "difference_interval": [-0.14705448369429694, 0.20872295174994768], "p_value": 1.0, "p_value_exact": true, "smallest_p": 0.015625, "differing_units": 7, "squared_error_share": null, "difference_share": null},
			{"estimate": 0.84375, "interval": [0.36648065213274883, 0.9969034346618295], "difference": 0.03125, "difference_interval": [-0.39547524816658536, 0.44789321081935024], "p_value": 1.0, "p_value_exact": true, "smallest_p": 0.25, "differing_units": 3, "squared_error_share": null, "difference_share": null},
			{"estimate": 0.021493836325793495, "interval": null, "difference": 0.0, "difference_interval": null, "p_value": null, "p_value_exact": null, "smallest_p": null, "differing_units": null, "squared_error_share": 0.6153482616679474, "difference_share": null},
			{"estimate": 0.07711763741194358, "interval": null, "difference": 0.05562380108615009, "difference_interval": [-0.0133964504752742, 0.12464405264757437], "p_value": 0.1875, "p_value_exact": true, "smallest_p": 0.03125, "differing_units": 6, "squared_error_share": 0.5957394575198456, "difference_share": 0.5828493371518665},
			{"estimate": 0.021493836325793495, "interval": null, "difference": 0.0, "difference_interval": null, "p_value": null, "p_value_exact": null, "smallest_p": null, "differing_units": null, "squared_error_share": 0.6159579495726775, "difference_share": null},
			{"estimate": 0.07711763741194358, "interval": null, "difference": 0.05562380108615009, "difference_interval": null, "p_value": 0.25, "p_value_exact": true, "smallest_p": 0.25, "differing_units": 3, "squared_error_share": 0.9053008201715225, "difference_share": 0.9634871396593283},
			{"estimate": 0.07711763741194358, "interval": null, "difference": 0.0, "difference_interval": null, "p_value": null, "p_value_exact": null, "smallest_p": null, "differing_units": null, "squared_error_share": 0.5957394575198456, "difference_share": null},
			{"estimate": 0.021493836325793495, "interval": null, "difference": -0.05562380108615009, "difference_interval": [-0.12464405264757437, 0.0133964504752742], "p_value": 0.1875, "p_value_exact": true, "smallest_p": 0.03125, "differing_units": 6, "squared_error_share": 0.6153482616679474, "difference_share": 0.5828493371518665},
			{"estimate": 0.07711763741194358, "interval": null, "difference": 0.0, "difference_interval": null, "p_value": null, "p_value_exact": null, "smallest_p": null, "differing_units": null, "squared_error_share": 0.9053008201715225, "difference_share": null},
			{"estimate": 0.021493836325793495, "interval": null, "difference": -0.05562380108615009, "difference_interval": null, "p_value": 0.25, "p_value_exact": true, "smallest_p": 0.25, "differing_units": 3, "squared_error_share": 0.6159579495726775, "difference_share": 0.9634871396593283},
			{"estimate": 0.3179089387439952, "interval": null, "difference": 0.0, "difference_interval": null, "p_value": null, "p_value_exact": null, "smallest_p": null, "differing_units": null, "squared_error_share": 0.9397589755456399, "difference_share": null},
			{"estimate": 0.23784986160741547, "interval": null, "difference": -0.0800590771365797, "difference_interval": null, "p_value": 0.75, "p_value_exact": true, "smallest_p": 0.03125, "differing_units": 6, "squared_error_share": 0.8494846323308582, "difference_share": 0.8624250532525929},
			{"estimate": 0.3179089387439952, "interval": null, "difference": 0.0, "difference_interval": null, "p_value": null, "p_value_exact": null, "smallest_p": null, "differing_units": null, "squared_error_share": 0.764814373287342, "difference_share": null},
			{"estimate": 0.23784986160741547, "interval": null, "difference": -0.0800590771365797, "difference_interval": [-0.4619454303689937, 0.3018272760958344], "p_value": 0.8525390625, "p_value_exact": true, "smallest_p": 0.00048828125, "differing_units": 12, "squared_error_share": 0.3862980354373237, "difference_share": 0.5637621509779012},
			{"estimate": 0.23784986160741547, "interval": null, "difference": 0.0, "difference_interval": null, "p_value": null, "p_value_exact": null, "smallest_p": null, "differing_units": null, "squared_error_share": 0.8494846323308582, "difference_share": null},
			{"estimate": 0.3179089387439952, "interval": null, "difference": 0.0800590771365797, "difference_interval": null, "p_value": 0.75, "p_value_exact": true, "smallest_p": 0.03125, "differing_units": 6, "squared_error_share": 0.9397589755456399, "difference_share": 0.8624250532525929},
			{"estimate": 0.23784986160741547, "interval": null, "difference": 0.0, "difference_interval": null, "p_value": null, "p_value_exact": null, "smallest_p": null, "differing_units": null, "squared_error_share": 0.3862980354373237, "difference_share": null},
			{"estimate": 0.3179089387439952, "interval": null, "difference": 0.0800590771365797, "difference_interval": [-0.3018272760958344, 0.4619454303689937], "p_value": 0.8525390625, "p_value_exact": true, "smallest_p": 0.00048828125, "differing_units": 12, "squared_error_share": 0.764814373287342, "difference_share": 0.5637621509779012},
			{"estimate": 0.46721490148182004, "interval": null, "difference": 0.0, "difference_interval": null, "p_value": null, "p_value_exact": null, "smallest_p": null, "differing_units": null, "squared_error_share": 0.23291564323883768, "difference_share": null},
			{"estimate": 0.34893396342765703, "interval": null, "difference": -0.11828093805416301, "difference_interval": [-0.2573629186481189, 0.020801042539792897], "p_value": 0.09716796875, "p_value_exact": true, "smallest_p": 0.00048828125, "differing_units": 12, "squared_error_share": 0.29543572208959473, "difference_share": 0.23779075831331808},
			{"estimate": 0.34893396342765703, "interval": null, "difference": 0.0, "difference_interval": null, "p_value": null, "p_value_exact": null, "smallest_p": null, "differing_units": null, "squared_error_share": 0.29543572208959473, "difference_share": null},
			{"estimate": 0.46721490148182004, "interval": null, "difference": 0.11828093805416301, "difference_interval": [-0.020801042539792897, 0.2573629186481189], "p_value": 0.09716796875, "p_value_exact": true, "smallest_p": 0.00048828125, "differing_units": 12, "squared_error_share": 0.23291564323883768, "difference_share": 0.23779075831331808}
		],
		"sentences": [
			"32 of the 32 held-out records share an imported group label with another held-out record, but the split kept no groups together, so records are analysed as independent units. Request unit \"group\" to treat each imported group as one unit.",
			"The sign-flip test cannot give a p-value below 0.05 for job 22 (5 units differ, smallest possible p 0.0625).",
			"The sign-flip test cannot give a p-value below 0.05 for job 23 (3 units differ, smallest possible p 0.25).",
			"The sign-flip test cannot give a p-value below 0.05 for job 21 (5 units differ, smallest possible p 0.0625).",
			"The sign-flip test cannot give a p-value below 0.05 for job 21 (3 units differ, smallest possible p 0.25).",
			"The sign-flip test cannot give a p-value below 0.05 for job 22 (3 units differ, smallest possible p 0.25).",
			"The 2 p-values are not adjusted for testing 2 candidates against one reference.",
			"The sign-flip test cannot give a p-value below 0.05 for job 22 (5 units differ, smallest possible p 0.0625); job 23 (3 units differ, smallest possible p 0.25).",
			"The sign-flip test cannot give a p-value below 0.05 for job 23 (3 units differ, smallest possible p 0.25); job 22 (5 units differ, smallest possible p 0.0625).",
			"The sign-flip test cannot give a p-value below 0.05 for job 21 (5 units differ, smallest possible p 0.0625); job 23 (3 units differ, smallest possible p 0.25).",
			"The sign-flip test cannot give a p-value below 0.05 for job 23 (3 units differ, smallest possible p 0.25); job 21 (5 units differ, smallest possible p 0.0625).",
			"The sign-flip test cannot give a p-value below 0.05 for job 21 (3 units differ, smallest possible p 0.25); job 22 (3 units differ, smallest possible p 0.25).",
			"The sign-flip test cannot give a p-value below 0.05 for job 22 (3 units differ, smallest possible p 0.25); job 21 (3 units differ, smallest possible p 0.25).",
			"6 of the 6 held-out records share an imported group label with another held-out record, but the split kept no groups together, so records are analysed as independent units. Request unit \"group\" to treat each imported group as one unit.",
			"RMSE intervals for each head are not reported: in that simulation, the leave-one-unit-out jackknife t interval for the log mean squared error contained the true value in as few as 86.8% of test sets with 5 or more effective units; the paired sign-flip test still applies to the differences.",
			"Intervals for the differences are approximate: in that simulation, the leave-one-unit-out jackknife t interval contained the true value in 92.2\u201395.6% of test sets with 5 or more effective units, so no confidence level is claimed.",
			"No interval is reported: the 3 units are worth 3 equal units (Kish's effective number), fewer than the 5 that were simulated; the paired sign-flip test still applies to the differences.",
			"The sign-flip test cannot give a p-value below 0.05 for job 25 (3 units differ, smallest possible p 0.25).",
			"The sign-flip test cannot give a p-value below 0.05 for job 24 (3 units differ, smallest possible p 0.25).",
			"One unit holds 7 of the 12 held-out records (58.3%), so the comparison rests mostly on that unit and no interval is reported; the paired sign-flip test still applies to the differences.",
			"The held-out records are analysed as independent units, as requested, although the split kept them in 6 groups (aligned identity over the shorter sequence \u2265 0.8): when held-out records are related, the intervals are too narrow and the test finds differences too often.",
			"RMSE intervals for each head are not reported: in that simulation, the leave-one-unit-out jackknife t interval for the log mean squared error contained the true value in as few as 86.8% of test sets with 10 or more effective units; the paired sign-flip test still applies to the differences.",
			"Intervals for the differences are approximate: in that simulation, the leave-one-unit-out jackknife t interval contained the true value in 92.2\u201395.6% of test sets with 10 or more effective units, so no confidence level is claimed.",
			"Jobs 29 and 30 used a similarity split saved without the unit of each record, so the held-out records are analysed as independent units: when held-out records are related, the intervals are too narrow and the test finds differences too often.",
			"The held-out records are analysed as independent units, as requested, although jobs 29 and 30 used a similarity split, which keeps related records together: when held-out records are related, the intervals are too narrow and the test finds differences too often.",
			"Jobs 30 and 29 used a similarity split saved without the unit of each record, so the held-out records are analysed as independent units: when held-out records are related, the intervals are too narrow and the test finds differences too often.",
			"The held-out records are analysed as independent units, as requested, although jobs 30 and 29 used a similarity split, which keeps related records together: when held-out records are related, the intervals are too narrow and the test finds differences too often."
		],
	};
	// </recorded-comparisons>
	// A comparison stored by Studio 0.5, before the uncertainty block: paired percentile bootstrap over the six
	// imported families of jobs 21, 22 and 23 (reports.py at that version, on the recorded held-out predictions).
	const STUDIO_05 = {
		date: "2026-12-05",
		bootstrap: {
			method: "paired percentile bootstrap",
			confidence: 0.95,
			difference: "candidate minus reference",
			unit: "group",
			units: 6,
			seed: 42,
			replicates: 1000,
		},
		primary: [
			{
				estimate: 0.65625,
				interval: [0.5294117647058824, 0.7741935483870968],
				difference: 0.0,
				difference_interval: [0.0, 0.0],
			},
			{
				estimate: 0.84375,
				interval: [0.7575757575757576, 0.9354838709677419],
				difference: 0.1875,
				difference_interval: [0.08823529411764708, 0.2814768145161288],
			},
			{
				estimate: 0.8125,
				interval: [0.7428571428571429, 0.9],
				difference: 0.15625,
				difference_interval: [0.030303030303030276, 0.29032258064516137],
			},
		],
		warnings: [
			"With fewer than 30 units, percentile intervals are too narrow and can collapse to a single value. Treat them as indicative only, not as evidence that the candidates differ or agree.",
		],
	};
	function fingerprint(records: Rec[]) {
		const text = records
			.map((r) => [r.id, r.sequence, r.target, r.group, r.split].join("|"))
			.join("\n");
		let hex = "";
		for (let k = 0; k < 8; k++)
			hex += hash(`${k}:${text}`).toString(16).padStart(8, "0");
		return `sha256:${hex}`;
	}
	function ranks(values: number[]) {
		const order = values.map((v, i) => [v, i]).sort((a, b) => a[0] - b[0]);
		const out = new Array<number>(values.length);
		for (let i = 0; i < order.length; ) {
			let k = i;
			while (k + 1 < order.length && order[k + 1][0] === order[i][0]) k++;
			for (let m = i; m <= k; m++) out[order[m][1]] = (i + k) / 2 + 1;
			i = k + 1;
		}
		return out;
	}
	function pearson(a: number[], b: number[]) {
		const ma = a.reduce((x, y) => x + y, 0) / a.length;
		const mb = b.reduce((x, y) => x + y, 0) / b.length;
		let ab = 0;
		let aa = 0;
		let bb = 0;
		for (let i = 0; i < a.length; i++) {
			ab += (a[i] - ma) * (b[i] - mb);
			aa += (a[i] - ma) ** 2;
			bb += (b[i] - mb) ** 2;
		}
		return ab / Math.sqrt(aa * bb);
	}
	/** The held-out metrics of probe_worker.metrics: accuracy and macro-F1, or MAE, RMSE, R² and Spearman. */
	function probeMetrics(task: string, truth: unknown[], pred: unknown[]) {
		const n = truth.length;
		if (task === "classification") {
			const labels = new Set([...truth, ...pred].map(String));
			let correct = 0;
			for (let i = 0; i < n; i++) if (truth[i] === pred[i]) correct++;
			let f1 = 0;
			for (const label of labels) {
				let both = 0;
				let actual = 0;
				let predicted = 0;
				for (let i = 0; i < n; i++) {
					const t = String(truth[i]) === label;
					const p = String(pred[i]) === label;
					if (t) actual++;
					if (p) predicted++;
					if (t && p) both++;
				}
				f1 += (2 * both) / (actual + predicted);
			}
			return { accuracy: correct / n, macro_f1: f1 / labels.size };
		}
		const y = truth.map(Number);
		const yhat = pred.map(Number);
		const mean = y.reduce((a, b) => a + b, 0) / n;
		let abs = 0;
		let sq = 0;
		let variance = 0;
		for (let i = 0; i < n; i++) {
			abs += Math.abs(y[i] - yhat[i]);
			sq += (y[i] - yhat[i]) ** 2;
			variance += (y[i] - mean) ** 2;
		}
		variance /= n;
		return {
			mae: abs / n,
			rmse: Math.sqrt(sq / n),
			r2: variance ? 1 - sq / n / variance : null,
			spearman:
				new Set(y).size > 1 && new Set(yhat).size > 1
					? pearson(ranks(y), ranks(yhat))
					: null,
		};
	}
	/**
	 * reports.compare_job: refuses what the runtime refuses, registers the four report files and returns the recorded
	 * result, or for `stored` the result Studio 0.5 stored.
	 */
	function compareResult(j: Job, s: Store, stored?: typeof STUDIO_05): Row {
		const p = j.parameters;
		const ids = Array.isArray(p.job_ids) ? (p.job_ids as number[]) : [];
		if (ids.length < 2) throw Error("Select at least two training jobs");
		if (new Set(ids).size !== ids.length)
			throw Error("Select distinct training jobs");
		// CompareRequest: bootstrap_unit and bootstrap_seed, the names of requests written before the unit followed
		// the split, are still accepted with their old meaning.
		if (
			p.unit != null &&
			p.bootstrap_unit != null &&
			p.unit !== p.bootstrap_unit
		)
			throw Error("unit and bootstrap_unit disagree; send unit only");
		if (
			p.seed != null &&
			p.bootstrap_seed != null &&
			p.seed !== p.bootstrap_seed
		)
			throw Error("seed and bootstrap_seed disagree; send seed only");
		const unit = String(p.unit ?? p.bootstrap_unit ?? "split");
		const seed = Number(p.seed ?? p.bootstrap_seed ?? 42);
		type Prediction = { id: string; target: unknown; prediction: unknown };
		const candidates: Row[] = [];
		let order: string[] = [];
		let truth: unknown[] = [];
		let first: Row | null = null;
		for (const key of ids) {
			const t = s.jobs.find((x) => x.id === key);
			if (!t) throw Error(`Job ${key} is unavailable for this project`);
			if (
				t.project_id !== j.project_id ||
				t.operation !== "models.train_probe" ||
				t.status !== "succeeded" ||
				!t.result
			)
				throw Error(
					`Job ${key} must be a successful probe training job in this project`,
				);
			const r = t.result;
			const rows = (r.predictions ?? []) as Prediction[];
			const byId = new Map(rows.map((x) => [x.id, x]));
			const ids2 = [...byId.keys()].sort();
			const targets = ids2.map((i) => byId.get(i)?.target);
			const split = (r.split ?? {}) as Row;
			if (
				first &&
				(split.dataset_fingerprint !==
					(first.split as Row).dataset_fingerprint ||
					r.task !== first.task ||
					ids2.join("\n") !== order.join("\n") ||
					targets.some((v, i) => v !== truth[i]))
			)
				throw Error(NOT_COMPARABLE);
			if (!first) {
				first = r;
				order = ids2;
				truth = targets;
			}
			candidates.push({
				job_id: key,
				name:
					t.parameters.name || `${String(r.model)} ${String(r.architecture)}`,
				task: r.task,
				dataset: r.dataset,
				model: r.model,
				model_id: r.model_id,
				model_revision: r.model_revision,
				runtime_revision: r.runtime_revision,
				depth: r.depth,
				fixed_depth: r.fixed_depth ?? null,
				architecture: r.architecture,
				device: t.device,
				artifact_id: r.artifact_id,
				best_epoch: r.best_epoch,
				selection_metric: r.selection_metric,
				metrics: probeMetrics(
					String(r.task),
					targets,
					ids2.map((i) => byId.get(i)?.prediction),
				),
				baseline: r.baseline ?? null,
			});
		}
		const reference = first as Row;
		const task = String(reference.task);
		let statistics: Row;
		if (stored)
			statistics = {
				bootstrap: stored.bootstrap,
				primary: stored.primary,
				warnings: stored.warnings,
			};
		else {
			if (!["split", "record", "group"].includes(unit))
				throw Error("Input should be 'split', 'record' or 'group'");
			const recorded = RECORDED.comparisons[`${unit}:${ids.join(",")}`];
			if (!recorded)
				throw Error(
					`The development fixture has no recorded comparison of jobs ${ids.join(", ")} by unit "${unit}": add them to apps/desktop/scripts/record_comparisons.py and run it.`,
				);
			if ("error" in recorded) throw Error(recorded.error);
			statistics = {
				// Recorded with seed 42. Every recorded p-value is exact, so the seed changes nothing but this field.
				uncertainty: { ...RECORDED.uncertainty[recorded.uncertainty], seed },
				primary: recorded.primary.map((k) => RECORDED.primary[k]),
				warnings: recorded.warnings.map((k) => RECORDED.sentences[k]),
			};
		}
		const base = s.artifacts.reduce((m, a) => Math.max(m, a.id), 0) + 1;
		const files = [
			["predictions", "predictions.csv", "report-predictions"],
			["metrics", "metrics.json", "report-metrics"],
			["figure", "figure.svg", "report-figure"],
			["report", "report.md", "report-markdown"],
		];
		const artifactIds: Record<string, number> = {};
		files.forEach(([file, name, kind], i) => {
			artifactIds[file] = base + i;
			s.artifacts.push({
				id: base + i,
				project_id: j.project_id ?? 0,
				name,
				kind,
				path: `artifacts/${j.project_id}/comparison-${j.id}/${name}`,
			});
		});
		const { primary, ...rest } = statistics;
		return {
			name: String(p.name ?? "Held-out comparison"),
			date: stored?.date ?? "2026-12-10",
			task,
			test_count: order.length,
			eligible_count: order.length,
			project_id: j.project_id,
			dataset_fingerprint: (reference.split as Row).dataset_fingerprint,
			primary_metric: task === "classification" ? "accuracy" : "RMSE",
			reference_job_id: ids[0],
			...rest,
			software: { isd_studio: "0.5.0.dev0", python: "3.11.15" },
			candidates: candidates.map((c, i) => ({
				...c,
				primary: (primary as Row[])[i],
			})),
			experiment_id: 100 + j.id,
			artifact_ids: artifactIds,
		};
	}
	/** A sequence of `length` bases, exactly `gc` of them G or C. */
	function gcSequence(length: number, gc: number, rand: () => number) {
		const bases = Array.from({ length }, (_, i) =>
			i < gc ? "GC"[Math.floor(rand() * 2)] : "AU"[Math.floor(rand() * 2)],
		);
		for (let i = length - 1; i > 0; i--) {
			const k = Math.floor(rand() * (i + 1));
			[bases[i], bases[k]] = [bases[k], bases[i]];
		}
		return bases.join("");
	}
	/** Project 4: the recorded datasets and training jobs, and nine comparisons of them (see compareResult). */
	function benchmark(): Pick<
		Store,
		"datasets" | "records" | "jobs" | "artifacts"
	> & {
		project: { id: number; name: string };
		stored: Record<number, typeof STUDIO_05>;
	} {
		const rand = random(20261210);
		const datasets: Dataset[] = [];
		const records: Record<string, Rec[]> = {};
		for (const [id, d] of Object.entries(RECORDED.datasets)) {
			datasets.push({
				id: Number(id),
				project_id: 4,
				name: d.name,
				source: d.name,
				record_count: d.records.length,
			});
			records[id] = d.records.map(
				([rid, length, gc, target, group, split]) => ({
					id: rid,
					sequence:
						gc == null ? rna(length, rand) : gcSequence(length, gc, rand),
					target,
					split,
					group,
				}),
			);
		}
		const artifacts: Artifact[] = [];
		const trained = (id: number): Job => {
			const h = RECORDED.heads[String(id)];
			const rows = records[String(h.dataset)];
			const task = RECORDED.datasets[String(h.dataset)].task;
			const target = new Map(rows.map((x) => [x.id, x.target]));
			const predictions = h.held_out.map((rid, i) => ({
				id: rid,
				target:
					task === "classification" ? target.get(rid) : Number(target.get(rid)),
				prediction: h.predictions[i],
			}));
			const truth = predictions.map((x) => x.target);
			const held = new Set(h.held_out);
			const train = rows.filter((x) => !held.has(x.id));
			const names = [...new Set(rows.map((x) => String(x.target)))];
			const majority = names.reduce((best, n) =>
				train.filter((x) => x.target === n).length >
				train.filter((x) => x.target === best).length
					? n
					: best,
			);
			const baselineValue =
				task === "classification"
					? majority
					: Number(
							(
								train.reduce((a, x) => a + Number(x.target), 0) / train.length
							).toFixed(4),
						);
			const strategy = String(h.split.strategy);
			const seed = Number(h.split.seed);
			const dataset = datasets.find((d) => d.id === h.dataset) as Dataset;
			artifacts.push({
				id: 100 + id,
				project_id: 4,
				name: h.name,
				kind: "probe",
				path: `heads/probe-${100 + id}.json`,
			});
			return {
				id,
				operation: "models.train_probe",
				status: "succeeded",
				project_id: 4,
				device: "cpu",
				progress: 1,
				message: "Finished",
				error: null,
				parameters: {
					dataset_id: h.dataset,
					name: h.name,
					model: "10M-Alpha",
					depth: h.depth,
					task,
					architecture: h.architecture,
					split: {
						strategy,
						seed,
						...(strategy === "similarity" ? { similarity_threshold: 0.8 } : {}),
					},
					epochs: 12,
				},
				result: {
					model: "10M-Alpha",
					model_id: "riboloop/RiboLoop-Alpha-10M",
					model_revision: "7f3c2a1",
					runtime_revision: "fixture-runtime",
					depth: h.depth,
					fixed_depth: null,
					architecture: h.architecture,
					task,
					device: "cpu",
					dataset: {
						id: h.dataset,
						name: dataset.name,
						source: dataset.source,
					},
					experiment_id: id,
					artifact_id: 100 + id,
					classes: task === "classification" ? names : null,
					metrics: probeMetrics(
						task,
						truth,
						predictions.map((x) => x.prediction),
					),
					baseline: {
						predictor:
							task === "classification"
								? "training majority label"
								: "training mean target",
						value: baselineValue,
						metrics: probeMetrics(
							task,
							truth,
							truth.map(() => baselineValue),
						),
					},
					predictions,
					split: { ...h.split, dataset_fingerprint: fingerprint(rows) },
					history: Array.from({ length: 12 }, (_, e) => ({
						epoch: e + 1,
						train_loss: Number((1.2 * Math.exp(-e / 4) + 0.1).toFixed(4)),
						validation_loss: Number((1.1 * Math.exp(-e / 5) + 0.2).toFixed(4)),
					})),
					best_epoch: 9,
					selection_metric: task === "classification" ? "accuracy" : "spearman",
					epochs: 12,
				},
			};
		};
		const compare = (
			id: number,
			jobIds: number[],
			name: string,
			unit: string,
			status = "succeeded",
		): Job => ({
			id,
			operation: "bench.compare",
			status,
			project_id: 4,
			device: "cpu",
			progress: status === "succeeded" ? 1 : 0.1,
			message:
				status === "succeeded"
					? "Finished"
					: "Pairing held-out IDs and targets",
			error: status === "failed" ? NOT_COMPARABLE : null,
			hold: status === "running",
			// #31 was requested before the unit followed the split, with the names of that version.
			parameters:
				id === 31
					? { job_ids: jobIds, name, bootstrap_seed: 42, bootstrap_unit: unit }
					: { job_ids: jobIds, name, unit, seed: 42 },
			result: null,
		});
		const jobs = [
			compare(39, [21, 22, 23], "Rfam families · three heads", "split"),
			compare(38, [29, 30], "Aptamer heads · 0.5 splits", "split"),
			compare(37, [27, 28], "Aptamer heads · records", "record"),
			compare(36, [27, 28], "Aptamer heads", "split"),
			compare(35, [24, 25], "GC fraction · by cluster", "group"),
			compare(34, [24, 25], "GC fraction heads", "split"),
			compare(33, [24, 25], "GC fraction rerun", "split", "running"),
			compare(32, [21, 26], "Split check", "split", "failed"),
			compare(31, [21, 22, 23], "Rfam families · group resampling", "group"),
			...[30, 29, 28, 27, 26, 25, 24, 23, 22, 21].map(trained),
		];
		return {
			project: { id: 4, name: "Probe benchmark" },
			datasets,
			records,
			jobs,
			artifacts,
			stored: { 31: STUDIO_05 },
		};
	}

	// Probe training (the Train page). From v1.0 the runtime adds to a group or similarity split its units (what it
	// kept together) and warnings (a large group, a threshold that unrelated RNAs of these lengths reach by chance),
	// and refuses a similarity split whose largest component holds more than half the records or whose alignment
	// would exceed the work limit, with the messages of src/isd_studio/bench.py and similarity.py. The similarity grouping here is a stand-in for the alignment: identical sequences link, and
	// otherwise runs of 1, 2 or 3 distinct sequences at thresholds from 0.95, 0.85 and 0.75; below 0.75 most of them link.
	// A training result adds `warnings` (where the head is worse than its baseline), `calibration_slope` (regression)
	// and its `selection_metric`. Project 3 holds a regression dataset and a head saved by an earlier runtime, which
	// has none of these fields and was selected by Spearman correlation.
	// similarity.CHANCE_IDENTITY: identity unrelated random RNAs reach in at least 1 pair in 1,000, by shorter
	// length (outer key) and longer length (inner key).
	const CHANCE_IDENTITY: Record<number, Record<number, number>> = {
		10: {
			10: 0.8,
			12: 0.8,
			15: 0.8,
			20: 0.8333,
			25: 0.8333,
			30: 0.9,
			40: 0.9,
			50: 0.9,
			60: 0.9,
			80: 0.9,
			100: 0.9,
			150: 0.9,
			200: 0.9,
			300: 0.9167,
			500: 0.9167,
			1022: 1.0,
		},
		12: {
			12: 0.75,
			15: 0.75,
			20: 0.8333,
			25: 0.8333,
			30: 0.8333,
			40: 0.8333,
			50: 0.8333,
			60: 0.8333,
			80: 0.8333,
			100: 0.8333,
			150: 0.8333,
			200: 0.8333,
			300: 0.9167,
			500: 0.9167,
			1022: 0.9167,
		},
		15: {
			15: 0.7333,
			20: 0.7333,
			25: 0.8,
			30: 0.8,
			40: 0.8,
			50: 0.8,
			60: 0.8,
			80: 0.8,
			100: 0.8,
			150: 0.8,
			200: 0.8,
			300: 0.8,
			500: 0.8667,
			1022: 0.8667,
		},
		20: {
			20: 0.7,
			25: 0.7,
			30: 0.7,
			40: 0.75,
			50: 0.75,
			60: 0.75,
			80: 0.75,
			100: 0.75,
			150: 0.75,
			200: 0.75,
			300: 0.76,
			500: 0.8,
			1022: 0.8,
		},
		25: {
			25: 0.68,
			30: 0.68,
			40: 0.68,
			50: 0.72,
			60: 0.72,
			80: 0.72,
			100: 0.72,
			150: 0.72,
			200: 0.72,
			300: 0.76,
			500: 0.76,
			1022: 0.76,
		},
		30: {
			30: 0.6667,
			40: 0.6667,
			50: 0.6667,
			60: 0.7,
			80: 0.7,
			100: 0.7,
			150: 0.7,
			200: 0.7,
			300: 0.7,
			500: 0.7333,
			1022: 0.7333,
		},
		40: {
			40: 0.65,
			50: 0.65,
			60: 0.65,
			80: 0.65,
			100: 0.65,
			150: 0.675,
			200: 0.675,
			300: 0.675,
			500: 0.675,
			1022: 0.7,
		},
		50: {
			50: 0.62,
			60: 0.62,
			80: 0.64,
			100: 0.64,
			150: 0.64,
			200: 0.66,
			300: 0.66,
			500: 0.66,
			1022: 0.68,
		},
		60: {
			60: 0.6167,
			80: 0.6167,
			100: 0.6167,
			150: 0.6333,
			200: 0.6333,
			300: 0.6333,
			500: 0.65,
			1022: 0.65,
		},
		80: {
			80: 0.6,
			100: 0.6,
			150: 0.6125,
			200: 0.6125,
			300: 0.6125,
			500: 0.6125,
			1022: 0.625,
		},
		100: { 100: 0.59, 150: 0.59, 200: 0.59, 300: 0.6, 500: 0.6, 1022: 0.61 },
		150: { 150: 0.5667, 200: 0.5667, 300: 0.5733, 500: 0.58, 1022: 0.5867 },
		200: { 200: 0.56, 300: 0.56, 500: 0.565, 1022: 0.575 },
		300: { 300: 0.55, 500: 0.5533, 1022: 0.5533 },
		500: { 500: 0.538, 1022: 0.54 },
		1022: { 1022: 0.5274 },
	};
	const MAX_ALIGNMENT_WORK = 300_000_000_000;
	const IDENTITY_RULE = "aligned identity over the shorter sequence";

	/** Python's `repr(float(x))`, as the runtime writes thresholds: 1 is "1.0". */
	function pyFloat(x: number) {
		return Number.isInteger(x) ? x.toFixed(1) : String(x);
	}
	/** similarity.chance_identity: shorter length rounded down, longer rounded up to the measured grid. */
	function chanceIdentity(a: number, b: number) {
		const [shorter, longer] = a <= b ? [a, b] : [b, a];
		const rows = Object.keys(CHANCE_IDENTITY)
			.map(Number)
			.filter((m) => m <= shorter);
		if (!rows.length) return 1;
		const row = CHANCE_IDENTITY[Math.max(...rows)];
		const columns = Object.keys(row).map(Number);
		const column = columns.find((n) => n >= longer) ?? Math.max(...columns);
		return row[column];
	}
	/** Python's `f"{x:.4g}"` for the magnitudes the fixture produces. */
	function g4(x: number) {
		return String(Number(x.toPrecision(4)));
	}
	function unitsOf(sizes: number[], rule: string) {
		const tally = new Map<number, number>();
		for (const k of sizes) tally.set(k, (tally.get(k) ?? 0) + 1);
		const ordered = [...tally.keys()].sort((a, b) => b - a);
		return {
			rule,
			count: sizes.length,
			largest: ordered[0] ?? 0,
			sizes: Object.fromEntries(ordered.map((k) => [String(k), tally.get(k)])),
		};
	}
	/** Dynamic-programming cells the runtime's component search aligns (similarity.alignment_work). */
	function alignmentWork(lengths: number[]) {
		const ordered = [...lengths].sort((a, b) => b - a);
		let work = 0;
		let wider = 0;
		let i = 0;
		while (i < ordered.length) {
			let j = i;
			while (j < ordered.length && ordered[j] === ordered[i]) {
				wider += Math.floor((ordered[j] + 8) / 8) * 8;
				j++;
			}
			work += (j - i) * (ordered[i] * wider + 1000 * j);
			i = j;
		}
		return work;
	}
	/** bench._chance_warning: records whose length makes chance links likely at this threshold. */
	function chanceWarning(records: Rec[], threshold: number) {
		const lengths = records.map((r) => r.sequence.length);
		const longest = lengths.reduce((a, b) => Math.max(a, b), 0);
		const risk = lengths.filter((n) => chanceIdentity(n, longest) >= threshold);
		if (!risk.length) return [];
		const low = risk.reduce((a, b) => Math.min(a, b));
		const high = risk.reduce((a, b) => Math.max(a, b));
		return [
			`At aligned identity >= ${pyFloat(threshold)}, ${risk.length} of ${records.length} records (${low}-${high} nt) can be linked by chance to an unrelated RNA of up to ${longest} nt: among random RNAs of these lengths, at least 1 pair in 1,000 reaches this identity. Chance links can join unrelated records. Raise similarity_threshold, or use the group split with family or Rfam labels.`,
		];
	}
	/**
	 * The `split` action (preview) and the split of a training job: counts, then units, warnings or a refusal. Only
	 * the work-limit refusal differs between the two.
	 */
	function heldOutSplit(records: Rec[], body: Row, preview = false) {
		const strategy = String(body.strategy ?? "predefined");
		const n = records.length;
		const trainFraction = Number(body.train_fraction ?? 0.7);
		const validationFraction = Number(body.validation_fraction ?? 0.15);
		const counts: Record<string, number> = { train: 0, validation: 0, test: 0 };
		if (strategy === "predefined")
			for (const r of records)
				counts[r.split ?? "train"] = (counts[r.split ?? "train"] ?? 0) + 1;
		else {
			counts.validation = Math.round(n * validationFraction);
			counts.train = Math.round(n * trainFraction);
			counts.test = n - counts.train - counts.validation;
		}
		const fractions = `target fractions train=${trainFraction}, validation=${validationFraction}, remainder test.`;
		let protocol = "held-out test split, fixed before training";
		let units: Row | undefined;
		const warnings: string[] = [];
		if (strategy === "group") {
			const groups = new Map<string, number>();
			for (const r of records)
				groups.set(r.group ?? r.id, (groups.get(r.group ?? r.id) ?? 0) + 1);
			units = unitsOf([...groups.values()], "imported group label");
			const [name, largest] = [...groups].reduce((a, b) =>
				b[1] > a[1] ? b : a,
			);
			if (largest > n / 2)
				warnings.push(
					`Group '${name}' holds ${largest} of ${n} records, so the validation and test records come almost entirely from the other groups and their metrics say little about this one.`,
				);
			protocol = `Whole groups assigned together; ${fractions}`;
		} else if (strategy === "similarity") {
			const threshold = Number(body.similarity_threshold ?? 0.8);
			if (!(threshold > 0 && threshold <= 1))
				throw Error("Use an identity threshold above 0 and at most 1");
			const normal = records.map((r) =>
				r.sequence.toUpperCase().replaceAll("T", "U"),
			);
			const distinct = [...new Set(normal)];
			const work = alignmentWork(distinct.map((x) => x.length));
			if (work > MAX_ALIGNMENT_WORK)
				throw Error(
					`Aligning the ${distinct.length.toLocaleString("en-US")} distinct sequences of this dataset for the similarity split is about ${(
						work / MAX_ALIGNMENT_WORK
					).toLocaleString("en-US", {
						minimumFractionDigits: 1,
						maximumFractionDigits: 1,
					})} times the work limit (${work.toExponential(2)} of ${MAX_ALIGNMENT_WORK.toExponential(2)} alignment cells; the default limit takes about a minute and covers about 1,400 RNAs of mixed length up to 1,022 nt). Use the group split with family or Rfam labels, or with cluster IDs from CD-HIT-EST or MMseqs2 run at the same identity threshold and imported as the group column. ${
						preview
							? "The split preview always uses the default limit; a models.train_probe job accepts a higher similarity_work_limit, reports its progress and can be cancelled."
							: "Or raise similarity_work_limit to accept a longer run."
					}`,
				);
			const run =
				threshold >= 0.95
					? 1
					: threshold >= 0.85
						? 2
						: threshold >= 0.75
							? 3
							: Math.ceil(distinct.length * 0.85);
			const component = new Map(
				distinct.map((x, i) => [x, Math.floor(i / run)]),
			);
			const sizes = new Map<number, number>();
			for (const x of normal) {
				const c = component.get(x) ?? 0;
				sizes.set(c, (sizes.get(c) ?? 0) + 1);
			}
			const u = unitsOf([...sizes.values()], IDENTITY_RULE);
			units = { ...u, rule_version: 1, threshold };
			const chance = chanceWarning(records, threshold);
			if (u.largest > n / 2)
				throw Error(
					[
						`${u.largest} of ${n} records form one component at aligned identity >= ${pyFloat(threshold)}, so the held-out partitions could only come from the remaining minority. Use the group split with family or Rfam labels, or raise similarity_threshold.`,
						...chance,
					].join(" "),
				);
			warnings.push(...chance);
			if (body.kmer_size != null)
				warnings.push(
					"kmer_size is ignored: the similarity split links records by aligned identity, not by shared k-mers.",
				);
			protocol = `Connected components of ${IDENTITY_RULE} >= ${pyFloat(threshold)} (semi-global edit distance, rule version 1): ${u.count} components, largest ${u.largest} of ${n} records; ${fractions}`;
		}
		if (units && Number(units.count) < 3)
			throw Error(
				"At least three independent records or groups are needed for train/validation/test",
			);
		return {
			counts,
			strategy,
			seed: Number(body.seed ?? 42),
			dataset_fingerprint: `sha256:${hash(
				records.map((r) => r.id + r.sequence).join(),
			)
				.toString(16)
				.padStart(8, "0")}9c41e07b`,
			protocol,
			...(units ? { units } : {}),
			...(warnings.length ? { warnings } : {}),
		};
	}
	/** probe_worker.calibration_slope: least-squares slope of the targets on the predictions. */
	function calibrationSlope(truth: number[], pred: number[]) {
		if (truth.length < 2 || new Set(pred).size < 2) return null;
		const mp = pred.reduce((a, b) => a + b, 0) / pred.length;
		const mt = truth.reduce((a, b) => a + b, 0) / truth.length;
		let cov = 0;
		let spread = 0;
		for (let i = 0; i < pred.length; i++) {
			cov += (pred[i] - mp) * (truth[i] - mt);
			spread += (pred[i] - mp) ** 2;
		}
		return cov / spread;
	}
	/**
	 * A regression head on the training split. The linear head spreads its predictions a little too widely (slope
	 * below 1) and beats the training mean; the MLP head is worse than the mean on both held-out partitions, so the
	 * result warns twice.
	 */
	function regressionRun(
		p: Row,
		records: Rec[],
		heldOut: ReturnType<typeof heldOutSplit>,
		artifactId: number,
	) {
		const byRecord =
			heldOut.strategy === "predefined"
				? (r: Rec) => r.split ?? "train"
				: (() => {
						const order = new Map(records.map((r, i) => [r.id, i]));
						const firstTest = records.length - heldOut.counts.test;
						const firstValidation = firstTest - heldOut.counts.validation;
						return (r: Rec) => {
							const i = order.get(r.id) ?? 0;
							return i >= firstTest
								? "test"
								: i >= firstValidation
									? "validation"
									: "train";
						};
					})();
		const part = (name: string) => records.filter((r) => byRecord(r) === name);
		const train = part("train");
		const mean =
			train.reduce((a, r) => a + Number(r.target), 0) /
			Math.max(1, train.length);
		const linear = String(p.architecture ?? "linear") !== "mlp";
		const rand = random(hash(`${p.architecture}${records.length}`));
		const predict = (rows: Rec[]) =>
			rows.map((r) =>
				Number(
					(
						mean +
						(Number(r.target) - mean) * (linear ? 1.3 : 0.25) +
						(rand() - 0.5) * (linear ? 0.3 : 3.4)
					).toFixed(4),
				),
			);
		const evaluate = (rows: Rec[]) => {
			const truth = rows.map((r) => Number(r.target));
			const pred = predict(rows);
			return {
				truth,
				pred,
				head: probeMetrics("regression", truth, pred),
				base: probeMetrics(
					"regression",
					truth,
					truth.map(() => mean),
				),
			};
		};
		const validation = evaluate(part("validation"));
		const testRows = part("test");
		const test = evaluate(testRows);
		const warnings: string[] = [];
		for (const [name, score] of [
			["validation", validation],
			["test", test],
		] as const) {
			const ours = Number(score.head.rmse);
			const theirs = Number(score.base.rmse);
			const n = score.truth.length;
			if (ours > theirs * (1 + 1e-9))
				warnings.push(
					`On the ${n} ${name} ${n === 1 ? "record" : "records"}, the saved head is worse than the baseline, which predicts the training mean ${g4(mean)} for every record: RMSE ${g4(ours)} against ${g4(theirs)}.`,
				);
		}
		const epochs = Number(p.epochs) || 20;
		const history = Array.from({ length: epochs }, (_, e) => ({
			epoch: e + 1,
			train_loss: Number(
				(0.9 * Math.exp(-e / 5) + 0.05 + rand() * 0.02).toFixed(4),
			),
			validation_loss: Number(
				(
					0.8 * Math.exp(-e / 6) +
					0.12 +
					rand() * 0.03 +
					(e > epochs * 0.7 ? 0.015 * (e - epochs * 0.7) : 0)
				).toFixed(4),
			),
		}));
		const best = history.reduce((a, b) =>
			b.validation_loss < a.validation_loss ? b : a,
		);
		return {
			model: String(p.model ?? "10M-Alpha"),
			task: "regression",
			architecture: String(p.architecture ?? "linear"),
			classes: null,
			experiment_id: 3,
			artifact_id: artifactId,
			metrics: test.head,
			validation_metrics: validation.head,
			calibration_slope: calibrationSlope(test.truth, test.pred),
			baseline: {
				predictor: "training mean target",
				value: Number(mean.toFixed(4)),
				metrics: test.base,
				validation_metrics: validation.base,
			},
			warnings,
			predictions: testRows.map((r, i) => ({
				id: r.id,
				target: test.truth[i],
				prediction: test.pred[i],
				split: "test",
			})),
			split: heldOut,
			history,
			best_epoch: best.epoch,
			selection_metric: "negative_validation_mse",
			epochs,
		} as Row;
	}
	/** Project 3: PUM2 binding scores (regression) and one head trained by an earlier runtime. */
	function bindingDemo(): Pick<
		Store,
		"datasets" | "records" | "jobs" | "artifacts"
	> {
		const rand = random(20261211);
		const motif = "UGUAAAUA";
		const rows: Rec[] = [];
		// 40 records: 36 windows of 100 nt and 4 motif oligos of 14-16 nt; 22 from UTRs; 26 train, 6 validation, 8 test.
		for (let i = 0; i < 40; i++) {
			const short = i % 10 === 9;
			let sequence = rna(short ? 14 + (i % 3) : 100, rand);
			const sites = short ? 1 : i % 4;
			for (let k = 0; k < sites; k++) {
				const at = short ? 3 : 10 + k * 28;
				sequence =
					sequence.slice(0, at) + motif + sequence.slice(at + motif.length);
			}
			const slot = i % 20;
			rows.push({
				id: `pum2-${String(i + 1).padStart(3, "0")}`,
				sequence,
				target: (-0.8 + 1.1 * sites + (rand() - 0.5) * 0.9).toFixed(3),
				split: slot < 13 ? "train" : slot < 16 ? "validation" : "test",
				group: i < 22 ? "UTR" : ["CDS", "intron", "ncRNA"][i % 3],
			});
		}
		const dataset = {
			id: 6,
			project_id: 3,
			name: "pum2-k562-scores.csv",
			source: "pum2-k562-scores.csv",
			record_count: rows.length,
		};
		const parameters = {
			dataset_id: 6,
			name: "PUM2 linear head",
			model: "10M-Alpha",
			task: "regression",
			architecture: "linear",
			split: { strategy: "predefined", seed: 42 },
			epochs: 30,
			learning_rate: 0.01,
		};
		const result = regressionRun(
			parameters,
			rows,
			heldOutSplit(rows, parameters.split),
			105,
		);
		// What a runtime before v1.0 saved: no warnings, no calibration slope, chosen by validation Spearman.
		const { warnings, calibration_slope, validation_metrics, ...earlier } =
			result;
		const { validation_metrics: _, ...baseline } = result.baseline as Row;
		return {
			datasets: [dataset],
			records: { 6: rows },
			jobs: [
				{
					id: 5,
					operation: "models.train_probe",
					status: "succeeded",
					project_id: 3,
					device: "cuda:0",
					progress: 1,
					message: "Finished",
					error: null,
					parameters,
					result: {
						...earlier,
						baseline,
						best_epoch: 24,
						selection_metric: "spearman",
					},
				},
			],
			artifacts: [
				{
					id: 105,
					project_id: 3,
					name: "PUM2 linear head",
					kind: "probe",
					path: "heads/probe-105.json",
				},
			],
		};
	}

	function demoStore(): Store {
		const rand = random(20261209);
		const records: Rec[] = [];
		const splits = ["train", "train", "train", "train", "validation", "test"];
		for (let i = 0; i < 36; i++) {
			const c = classes[i % classes.length];
			const length =
				c.length[0] + Math.floor(rand() * (c.length[1] - c.length[0] + 1));
			records.push({
				id: `${c.prefix}-${String(101 + Math.floor(rand() * 880)).padStart(4, "0")}`,
				sequence:
					i === 0
						? "GCGGAUUUAGCUCAGUUGGGAGAGCGCCAGACUGAAGAUCUGGAGGUCCUGUGUUCGAUCCACAGAAUUCGCACCA"
						: rna(length, rand),
				target: c.name,
				split: splits[Math.floor(i / 5) % splits.length],
				group: `family-${1 + (i % 7)}`,
			});
		}
		const holdout: Rec[] = [];
		for (let i = 0; i < 12; i++)
			holdout.push({
				id: `ho26-${String(i + 1).padStart(3, "0")}`,
				sequence: rna(64 + Math.floor(rand() * 52), rand),
				target: null,
				split: null,
				group: null,
			});
		const screen: Rec[] = records
			.slice(0, 24)
			.map((r, i) => ({ ...r, id: `scr-${String(i + 1).padStart(3, "0")}` }));
		const job = (
			j: Partial<Job> & Pick<Job, "id" | "operation" | "status">,
		): Job => ({
			parameters: {},
			project_id: 1,
			device: "cuda:0",
			progress: 1,
			message: "",
			error: null,
			result: null,
			...j,
		});
		const bench = benchmark();
		const binding = bindingDemo();
		const store: Store = {
			projects: [
				{ id: 1, name: "ncRNA pilot" },
				{ id: 2, name: "Riboswitch screen" },
				{ id: 3, name: "PUM2 binding" },
				bench.project,
			],
			datasets: [
				{
					id: 1,
					project_id: 1,
					name: "rfam-pilot.csv",
					source: "rfam-pilot.csv",
					record_count: records.length,
				},
				{
					id: 2,
					project_id: 1,
					name: "holdout-2026.fasta",
					source: "holdout-2026.fasta",
					record_count: holdout.length,
				},
				{
					id: 3,
					project_id: 2,
					name: "screen-plate-1.tsv",
					source: "screen-plate-1.tsv",
					record_count: screen.length,
				},
				...bench.datasets,
				...binding.datasets,
			],
			records: {
				1: records,
				2: holdout,
				3: screen,
				...bench.records,
				...binding.records,
			},
			jobs: [
				...bench.jobs,
				...binding.jobs,
				job({
					id: 4,
					operation: "models.embed",
					status: "running",
					progress: 0.62,
					message: "Embedding records · 22 / 36",
					hold: true,
					parameters: { dataset_id: 1, model: "10M-Alpha" },
				}),
				job({
					id: 3,
					operation: "atlas.inspect",
					status: "cancelled",
					progress: 0.4,
					device: "cpu",
					message: "Cancelled by request",
					parameters: {
						sae: "fixture-sae",
						feature: 117,
						sequence: records[0].sequence,
						stages: [1, 3],
					},
				}),
				job({
					id: 2,
					operation: "models.train_probe",
					status: "failed",
					progress: 0.35,
					message: "Training stopped at epoch 7 of 20",
					error:
						"CUDA out of memory: tried to allocate 2.1 GiB on cuda:0 (1.6 GiB free of 24 GiB). Lower the batch size or run on CPU.",
					parameters: {
						dataset_id: 1,
						name: "MLP probe",
						model: "10M-Alpha",
						task: "classification",
						architecture: "mlp",
					},
				}),
				job({
					id: 1,
					operation: "models.embed",
					status: "succeeded",
					message: "Embedded 12 records",
					device: "cpu",
					parameters: { dataset_id: 2, model: "10M-Alpha" },
				}),
			],
			artifacts: [...bench.artifacts, ...binding.artifacts],
		};
		// The finished comparisons: the recorded results for the training jobs above, and one stored by Studio 0.5.
		for (const j of store.jobs)
			if (j.operation === "bench.compare" && j.status === "succeeded")
				j.result = compareResult(j, store, bench.stored[j.id]);
		return store;
	}
	const empty = (): Store => ({
		projects: [],
		datasets: [],
		records: {},
		jobs: [],
		artifacts: [],
	});
	const read = (): Store => {
		const raw = localStorage.getItem(key);
		if (!raw) return options.seed === "demo" ? demoStore() : empty();
		const s = JSON.parse(raw) as Store;
		return { ...empty(), ...s };
	};
	const persist = (s: Store) => localStorage.setItem(key, JSON.stringify(s));
	try {
		if (options.reset || !localStorage.getItem(key)) persist(read());
	} catch {
		// about:blank and other opaque documents have no storage; the fixture only matters on the app's own pages.
	}

	const sae = {
		id: "fixture-sae",
		model: "10M-Alpha",
		stage: "Final",
		revision: "fixture-sae-rev",
		license: "CC-BY-NC-4.0",
		source: "fixture source",
		ready: true,
		feature_count: rich ? 4096 : 128,
		attention_calls: rich ? 12 : 2,
		attention_heads: rich ? 20 : 2,
		stages: [1, 2, 3],
		setup_command: "",
	};
	const concepts = rich
		? [
				[
					"hairpin",
					"Hairpin",
					"A stem closed by a loop of unpaired nucleotides.",
				],
				[
					"internal_loop",
					"Internal loop",
					"Unpaired nucleotides on both strands of a stem.",
				],
				["bulge", "Bulge", "Unpaired nucleotides on one strand of a stem."],
				[
					"multiloop",
					"Multibranch junction",
					"Three or more stems meeting at one loop.",
				],
				[
					"gnra",
					"GNRA tetraloop",
					"A four-nucleotide loop with the GNRA sequence.",
				],
				[
					"pseudoknot",
					"Pseudoknot",
					"Loop nucleotides pairing outside their stem.",
				],
				["kink_turn", "Kink-turn", "A sharp bend at a three-nucleotide bulge."],
				["t_loop", "T-loop", "The tRNA T-arm loop motif."],
			].map(([id, name, definition]) => ({
				id,
				name,
				definition,
				source: "riboloop-atlas-2026.11",
			}))
		: [
				{
					id: "hairpin",
					name: "Hairpin",
					definition: "Fixture structural annotation",
					source: "fixture-release",
				},
			];
	const features = rich
		? concepts.flatMap((c, i) =>
				[23, 117, 305, 811, 1290].slice(0, 2 + (i % 4)).map((index, k) => ({
					index: index + i * 37 + k,
					concepts: [{ id: c.id, name: c.name }],
				})),
			)
		: [{ index: 23, concepts: [{ id: "hairpin", name: "Hairpin" }] }];
	const split = {
		counts: { train: 4, validation: 2, test: 2 },
		strategy: "predefined",
		seed: 42,
		dataset_fingerprint: "fixture-dataset",
		protocol: "fixture protocol",
	};

	function datasetRecords(s: Store, datasetId: unknown) {
		return s.records[String(datasetId)] ?? [];
	}
	function splitFor(s: Store, body: Row) {
		// The specs' plain split, except for a group or similarity split, which depends on the records.
		if (!rich && body.strategy !== "group" && body.strategy !== "similarity")
			return split;
		return heldOutSplit(datasetRecords(s, body.dataset_id), body, true);
	}
	function scores(sequence: string, target: string | null) {
		const rand = random(hash(sequence));
		const raw = classes.map(
			(c) => (c.name === target ? 3.2 : 0.4) + rand() * 1.6,
		);
		const total = raw.reduce((a, b) => a + b, 0);
		return classes
			.map((c, i) => ({
				label: c.name,
				probability: Number((raw[i] / total).toFixed(4)),
			}))
			.sort((a, b) => b.probability - a.probability);
	}

	function jobResult(j: Job, s: Store): Row {
		const p = j.parameters;
		if (j.operation === "bench.compare") return compareResult(j, s);
		if (j.operation === "models.predict") {
			const records = p.records as { id: string; sequence: string }[];
			const targets = new Map(
				Object.values(s.records)
					.flat()
					.map((r) => [r.id, r.target]),
			);
			return {
				model: "10M-Alpha",
				model_revision: "fixture-model",
				head: "seed-44/fixture",
				seed: 44,
				workflow: "rna_classification",
				records: records.map((r) => ({
					...r,
					output: {
						scores: rich
							? scores(r.sequence, targets.get(r.id) ?? null)
							: [
									{ label: "class A", probability: 0.875 },
									{ label: "class B", probability: 0.125 },
								],
					},
				})),
			};
		}
		if (j.operation === "models.train_probe") {
			const id = rich ? Math.max(16, ...s.artifacts.map((a) => a.id)) + 1 : 17;
			const artifact = {
				id,
				project_id: j.project_id ?? 1,
				name: rich ? String(p.name || "Linear probe") : "Fixture probe",
				kind: "probe",
				path: rich ? `heads/probe-${id}.json` : "fixture-head.json",
			};
			s.artifacts = rich ? [...s.artifacts, artifact] : [artifact];
			if (!rich)
				return {
					model: "10M-Alpha",
					task: "classification",
					architecture: "linear",
					classes: ["a", "b"],
					experiment_id: 3,
					artifact_id: 17,
					metrics: { accuracy: 1, macro_f1: 1 },
					predictions: [
						{ id: "r7", target: "a", prediction: "a" },
						{ id: "r8", target: "b", prediction: "b" },
					],
					split,
					history: [
						{ epoch: 1, train_loss: 0.8, validation_loss: 0.7 },
						{ epoch: 2, train_loss: 0.54, validation_loss: 0.6 },
					],
					selection_metric: "accuracy",
					calibration_slope: null,
					warnings: [],
				};
			const records = datasetRecords(s, p.dataset_id);
			// A split the runtime refuses fails the job with its message (see finish).
			const heldOut = heldOutSplit(records, (p.split as Row) ?? {});
			if (p.task === "regression")
				return regressionRun(p, records, heldOut, id);
			const names = [
				...new Set(
					records.map((r) => r.target).filter((t): t is string => !!t),
				),
			];
			const strategy = String(
				(p.split as Row | undefined)?.strategy ?? "predefined",
			);
			const test = (
				strategy === "predefined"
					? records.filter((r) => r.split === "test")
					: records.slice(-Math.round(records.length * 0.15))
			).slice(0, 12);
			const rand = random(hash(String(p.architecture) + test.length));
			const predictions = test.map((r, i) => ({
				id: r.id,
				target: r.target,
				prediction:
					i % 5 === 3
						? names[(names.indexOf(String(r.target)) + 1) % names.length]
						: r.target,
				split: "test",
			}));
			const epochs = Number(p.epochs) || 20;
			const history = Array.from({ length: epochs }, (_, e) => ({
				epoch: e + 1,
				train_loss: Number(
					(1.55 * Math.exp(-e / 5.5) + 0.12 + rand() * 0.04).toFixed(4),
				),
				validation_loss: Number(
					(
						1.5 * Math.exp(-e / 6.5) +
						0.28 +
						rand() * 0.06 +
						(e > epochs * 0.75 ? 0.02 * (e - epochs * 0.75) : 0)
					).toFixed(4),
				),
			}));
			const correct = predictions.filter(
				(r) => r.prediction === r.target,
			).length;
			const accuracy = correct / Math.max(1, predictions.length);
			const majority = predictions.filter((r) => r.target === names[0]).length;
			const baselineAccuracy = majority / Math.max(1, predictions.length);
			return {
				model: String(p.model ?? "10M-Alpha"),
				task: "classification",
				architecture: String(p.architecture ?? "linear"),
				classes: names,
				experiment_id: 3,
				artifact_id: id,
				metrics: {
					accuracy: Number(
						(correct / Math.max(1, predictions.length)).toFixed(4),
					),
					macro_f1: Number(
						(correct / Math.max(1, predictions.length) - 0.031).toFixed(4),
					),
					balanced_accuracy: Number(
						(correct / Math.max(1, predictions.length) - 0.012).toFixed(4),
					),
				},
				baseline: {
					predictor: "majority class",
					value: names[0],
					metrics: { accuracy: 0.2, macro_f1: 0.0667 },
				},
				warnings:
					accuracy < baselineAccuracy
						? [
								`On the ${predictions.length} test records, the saved head is less accurate than the baseline, which predicts the training majority label \u201c${names[0]}\u201d for every record: accuracy ${g4(accuracy)} against ${g4(baselineAccuracy)}.`,
							]
						: [],
				calibration_slope: null,
				predictions,
				split: heldOut,
				history,
				best_epoch: Math.round(epochs * 0.7),
				selection_metric: "accuracy",
			};
		}
		if (j.operation === "models.apply_probe")
			return {
				model: "10M-Alpha",
				artifact_id: p.artifact_id,
				predictions: (p.records as { id: string; sequence: string }[]).map(
					(r) => ({
						id: r.id,
						prediction: rich ? scores(r.sequence, null)[0].label : "a",
					}),
				),
			};
		if (j.operation === "atlas.inspect") {
			const stages = p.stages as number[];
			const partial = !!sessionStorage.getItem("test-partial");
			if (!rich)
				return {
					sae: sae.id,
					model: sae.model,
					feature: p.feature,
					sequence: "ACGU",
					positions: [1, 2, 3, 4],
					activations: [0, 0.125, 1.75, 0],
					attention: [
						[0.1, 0.2, 0.3, 0.4],
						[0.2, 0.1, 0.4, 0.3],
						[0.05, 0.45, 0.4, 0.1],
						[0.2, 0.2, 0.3, 0.3],
					],
					base_pairs: [[1, 4]],
					base_pair_source: "user-supplied dot-bracket",
					stage_metric: "hidden RMS",
					backbone_dtype: "bfloat16",
					attention_normalization: "per-query row normalization",
					stages: stages.map((stage) => ({
						stage,
						values: [0, stage + 0.125, stage + 0.25, stage + 0.5],
					})),
					attention_layer: p.attention_layer,
					attention_head: p.attention_head,
					evidence: partial
						? []
						: [
								{
									concept_id: "hairpin",
									concept: "Hairpin",
									metric: "test_auprc",
									value: 0.8125,
									source: "fixture-release",
									examples: [
										{
											id: "reference-42",
											title: "Fixture example",
											position: 3,
											split: "held-out",
											peak: 1.75,
										},
									],
								},
							],
				};
			// The feature's published fits, as Atlas reports rank them (5 candidates per concept). For
			// Hairpin it is the selected fit. For Internal loop it is only the rank-3 candidate, yet its
			// test AUPRC (0.9306) is higher than that of the concept's selected fit, feature 1187 (0.8790).
			const fits = [
				{
					rank: 1,
					selectedFeature: Number(p.feature),
					train: 0.7712,
					validation: 0.8046,
					test: 0.8125,
					auroc: 0.9874,
				},
				{
					rank: 3,
					selectedFeature: 1187,
					train: 0.6934,
					validation: 0.6418,
					test: 0.9306,
					auroc: 0.9911,
				},
			];
			const sequence = String(p.sequence);
			const n = sequence.length;
			const rand = random(hash(sequence) + Number(p.feature));
			const centre = Math.floor(n * (0.3 + rand() * 0.4));
			const activations = Array.from({ length: n }, (_, i) =>
				Number(
					Math.max(
						0,
						2.4 * Math.exp(-((i - centre) ** 2) / 18) + (rand() - 0.6) * 0.25,
					).toFixed(3),
				),
			);
			const pairs: number[][] = [];
			const structure = typeof p.structure === "string" ? p.structure : "";
			if (structure.length === n) {
				const stack: number[] = [];
				for (let i = 0; i < n; i++) {
					if (structure[i] === "(") stack.push(i + 1);
					else if (structure[i] === ")" && stack.length)
						pairs.push([stack.pop() as number, i + 1]);
				}
			} else
				for (let k = 0; k < 6 && centre - 6 - k > 0 && centre + 6 + k <= n; k++)
					pairs.push([centre - 6 - k, centre + 6 + k]);
			const attention = Array.from({ length: n }, (_, i) => {
				const row = Array.from({ length: n }, (_, k) => {
					const paired = pairs.some(
						([a, b]) =>
							(a === i + 1 && b === k + 1) || (b === i + 1 && a === k + 1),
					);
					return (
						(paired ? 1.2 : 0) +
						Math.exp(-Math.abs(i - k) / 3) * 0.5 +
						rand() * 0.08
					);
				});
				const total = row.reduce((a, b) => a + b, 0);
				return row.map((v) => Number((v / total).toFixed(4)));
			});
			return {
				sae: sae.id,
				model: sae.model,
				feature: p.feature,
				sequence,
				positions: Array.from({ length: n }, (_, i) => i + 1),
				activations,
				attention,
				base_pairs: pairs,
				base_pair_source:
					structure.length === n
						? "user-supplied dot-bracket"
						: "predicted (fixture)",
				stage_metric: "hidden RMS",
				backbone_dtype: "bfloat16",
				attention_normalization: "per-query row normalization",
				stages: stages.map((stage) => ({
					stage,
					values: activations.map((a, i) =>
						Number((stage * 0.8 + a * 0.6 + Math.sin(i / 4) * 0.2).toFixed(3)),
					),
				})),
				attention_layer: p.attention_layer,
				attention_head: p.attention_head,
				evidence: partial
					? []
					: concepts.slice(0, 2).map((c, i) => ({
							concept_id: c.id,
							concept: c.name,
							metric: "test_auprc",
							value: fits[i].test,
							test_auroc: fits[i].auroc,
							rank: fits[i].rank,
							selected: fits[i].rank === 1,
							candidates: 5,
							selected_feature: fits[i].selectedFeature,
							train_auprc: fits[i].train,
							validation_auprc: fits[i].validation,
							source: "riboloop-atlas-2026.11",
							examples: [0, 1, 2].map((k) => ({
								id: `RF0000${5 + k + i}_${100 + k * 17}`,
								title: `${c.name} example ${k + 1}`,
								position: 8 + k * 11,
								split: "held-out",
								peak: Number((2.2 - k * 0.31 - i * 0.2).toFixed(2)),
							})),
						})),
			};
		}
		if (j.operation === "models.embed")
			return { model: "10M-Alpha", records: 36, width: 640 };
		throw Error("Unexpected fixture job");
	}
	function parseDataset(filename: string, text: string, body: Row): Rec[] {
		if (text.trimStart().startsWith(">")) {
			const out: Rec[] = [];
			for (const block of text.split(">").slice(1)) {
				const [header, ...lines] = block.split(/\r?\n/);
				out.push({
					id: header.trim().split(/\s+/)[0],
					sequence: lines.join("").trim().toUpperCase(),
					target: null,
					split: null,
					group: null,
				});
			}
			return out;
		}
		const sep = filename.toLowerCase().endsWith(".tsv") ? "\t" : ",";
		const [header, ...lines] = text.trim().split(/\r?\n/);
		const keys = header.split(sep).map((k) => k.trim());
		const column = (name: string) => String(body[`${name}_column`] ?? name);
		return lines
			.filter((line) => line.trim())
			.map((line) => {
				const values = Object.fromEntries(
					line.split(sep).map((v, i) => [keys[i], v]),
				);
				return {
					id: values[column("id")],
					sequence: values[column("sequence")],
					target: values[column("target")] ?? null,
					split: values[column("split")] ?? null,
					group: values[column("group")] ?? null,
				};
			});
	}

	// Completes a job. A comparison or training split the runtime would refuse fails with the runtime's message instead.
	function finish(j: Job, s: Store) {
		try {
			j.result = jobResult(j, s);
		} catch (e) {
			const training = j.operation === "models.train_probe";
			if (j.operation !== "bench.compare" && !training) throw e;
			j.status = "failed";
			j.progress = training ? 0.05 : 0.1;
			j.message = training
				? "Grouping records by aligned identity"
				: "Pairing held-out IDs and targets";
			j.error = e instanceof Error ? e.message : String(e);
			return;
		}
		j.progress = 1;
		j.status = "succeeded";
		if (rich) j.message = "Finished";
	}

	let checks = 0;
	async function handle(command: string, args: Row) {
		if (command === "connect_runtime") return;
		if (command === "riboloop_status") {
			const provider = options.provider ?? {
				ready: true,
				model: "fixture",
				head: "fixture",
				depth: 12,
				seed: 44,
				setup_command: "",
			};
			return {
				setup_command: "",
				model: "fixture",
				head: "fixture",
				depth: 12,
				seed: 44,
				...provider,
				ready: provider.ready || (!!provider.readyAfterCheck && checks++ > 0),
			};
		}
		if (command === "predict_sequence") {
			const sequence = String(args.sequence);
			if (options.prediction) {
				if (sequence === options.prediction.sequence) return options.prediction;
				throw Error("Unexpected invocation");
			}
			return {
				sequence,
				model: "riboloop/RiboLoop-Alpha-10M",
				model_revision: "7f3c2a1",
				head: "function/ncrna_class/seed-44",
				head_revision: "b91e04d",
				runtime_revision: "isd-runtime 0.5.0",
				depth: 12,
				seed: 44,
				device: "cpu",
				data_source: "user input",
				scores: scores(sequence, null),
			};
		}
		if (command === "export_prediction") {
			if (
				options.prediction &&
				JSON.stringify(args.prediction) !== JSON.stringify(options.prediction)
			)
				throw Error("Export content mismatch");
			localStorage.setItem("test-export", JSON.stringify(args.prediction));
			return "/Downloads/isd-studio-prediction.json";
		}
		// The desktop app hands THIRD-PARTY-NOTICES.txt to the system's default application and answers nothing.
		if (command === "open_notices") return;
		if (command === "export_scientific_result") {
			localStorage.setItem("test-export", String(args.content ?? ""));
			return `Downloads/isd-studio-results.${args.format}`;
		}
		if (command === "export_comparison_report") {
			// Like the native command: four numeric IDs, each a report file of the given kind in this project.
			const s = read();
			const slots: Record<string, string> = {
				reportId: "report-markdown",
				metricsId: "report-metrics",
				predictionsId: "report-predictions",
				figureId: "report-figure",
			};
			for (const [arg, kind] of Object.entries(slots)) {
				const a = s.artifacts.find(
					(x) => x.id === args[arg] && x.project_id === args.projectId,
				);
				if (!a || a.kind !== kind)
					throw Error("Report artifact unavailable in this project");
			}
			localStorage.setItem("test-report-export", JSON.stringify(args));
			return "Downloads/isd-studio-comparison";
		}
		if (command !== "scientific_request")
			throw Error(`Unexpected native call ${command}`);
		const action = String(args.action);
		if (options.delay?.[action])
			await new Promise((r) => setTimeout(r, options.delay?.[action]));
		if (options.fail?.includes(action))
			throw Error(`The local runtime did not answer (${action}).`);
		const s = read();
		const b = (args.body ?? {}) as Row;
		const query = (args.query ?? {}) as Row;
		switch (args.action) {
			case "projects":
				return s.projects;
			case "new_project": {
				const p = {
					id: Math.max(0, ...s.projects.map((x) => x.id)) + 1,
					name: String(b.name),
				};
				s.projects.push(p);
				persist(s);
				return p;
			}
			case "project": {
				const p =
					s.projects.find((x) => x.id === args.projectId) ?? s.projects[0];
				const artifacts = s.artifacts.filter(
					(a) => a.project_id === p.id || a.project_id == null,
				);
				const large =
					options.largeDataset && p.id === s.projects[0]?.id
						? [
								{
									id: LARGE,
									name: "large.csv",
									source: "large.csv",
									record_count: options.largeDataset,
								},
							]
						: [];
				return {
					...p,
					datasets: [
						...large,
						...s.datasets
							.filter((d) => d.project_id === p.id || d.project_id == null)
							.map(({ project_id, ...d }) => d),
					],
					experiments: artifacts.length
						? [
								{
									id: 3,
									name: "Fixture training",
									dataset_id: null,
									artifacts: artifacts.map(({ project_id, ...a }) => a),
								},
							]
						: [],
				};
			}
			case "import_dataset": {
				if (
					b.path ||
					typeof b.text !== "string" ||
					typeof b.filename !== "string"
				)
					throw Error("Fixture expects chosen file text");
				const rows = parseDataset(b.filename, b.text, b);
				if (rows.some((r) => !r.id || !r.sequence))
					throw Error("Every record needs an ID and a sequence.");
				const d = {
					id: Math.max(0, ...s.datasets.map((x) => x.id)) + 1,
					project_id: Number(args.projectId),
					name: b.filename,
					source: b.filename,
					record_count: rows.length,
				};
				s.datasets.push(d);
				s.records[String(d.id)] = rows;
				persist(s);
				const { project_id, ...dataset } = d;
				return dataset;
			}
			case "records": {
				const offset = Number(query.offset ?? 0);
				const end = offset + Number(query.limit ?? 100);
				const rows: Rec[] =
					args.datasetId === LARGE
						? Array.from(
								{
									length: Math.max(
										0,
										Math.min(end, options.largeDataset ?? 0) - offset,
									),
								},
								(_, k) => {
									const i = offset + k;
									return {
										id: `large-${i}`,
										sequence: "ACGU".repeat(1 + (i % 30)),
										target: ["a", "b", "c"][i % 3],
										split: ["train", "train", "validation", "test"][i % 4],
										group: null,
									};
								},
							)
						: datasetRecords(s, args.datasetId).slice(offset, end);
				return options.malformedRecords
					? rows.map((r) => ({ ...r, sequence: null }))
					: rows;
			}
			case "models":
				return {
					models: [
						{
							id: "10M-Alpha",
							ready: true,
							source: rich ? "riboloop/RiboLoop-Alpha-10M" : "fixture",
							revision: rich ? "7f3c2a1" : "fixture-model",
							license: "CC-BY-NC-4.0",
							max_length: 1022,
							width: 640,
							capabilities: ["predict", "embed"],
						},
					],
				};
			case "workflows":
				return {
					workflows: [
						{
							id: "rna_classification",
							task: "function/ncrna_class",
							head_path: "10M-Alpha/function/ncrna_class/seed-44",
							ready: true,
							seed: 44,
							depth: 12,
							available_seeds: rich ? [42, 43, 44] : [44],
							min_length: 1,
							max_length: 1022,
						},
						{
							id: "rna_protein_binding",
							task: "PUM2_K562",
							ready: true,
							head_path: "PUM2_K562",
							min_length: 100,
							max_length: 100,
							seed: 44,
							available_seeds: [44],
						},
					],
				};
			case "devices":
				return rich
					? {
							devices: [
								{ id: "cpu", name: "CPU" },
								{ id: "cuda:0", name: "NVIDIA RTX A5000 (24 GB)" },
							],
							default: "cuda:0",
						}
					: { devices: [{ id: "cpu", name: "CPU" }], default: "cpu" };
			case "jobs":
				return query.project_id == null
					? s.jobs
					: s.jobs.filter((j) => j.project_id === query.project_id);
			case "split":
				return splitFor(s, b);
			case "submit": {
				const j: Job = {
					id: Math.max(0, ...s.jobs.map((x) => x.id)) + 1,
					operation: String(b.operation),
					parameters: b.parameters as Row,
					project_id: b.project_id as number | null,
					device:
						rich && b.device && b.device !== "auto"
							? String(b.device)
							: rich
								? "cuda:0"
								: "cpu",
					progress: 0,
					message: rich ? "Waiting for the device" : "fixture job",
					status: "queued",
					result: null,
					error: null,
				};
				s.jobs.unshift(j);
				persist(s);
				return j;
			}
			case "job": {
				const j = s.jobs.find((x) => x.id === args.jobId);
				if (!j) throw Error("Missing job");
				if (j.hold) return j;
				if (!rich) {
					if (j.status === "queued") {
						j.status = "running";
						j.progress = 0.5;
					} else if (j.status === "running") finish(j, s);
				} else if (j.status === "queued") {
					j.status = "running";
					j.progress = 0.15;
					j.message =
						j.operation === "bench.compare"
							? "Pairing held-out IDs and targets"
							: "Loading 10M-Alpha";
				} else if (j.status === "running" && j.progress < 0.8) {
					j.progress = Number((j.progress + 0.3).toFixed(2));
					j.message =
						j.operation === "atlas.inspect"
							? "Reading activations"
							: j.operation === "bench.compare"
								? "Writing the paired predictions, figure and report"
								: "Embedding records";
				} else if (j.status === "running") finish(j, s);
				persist(s);
				return j;
			}
			case "cancel": {
				const j = s.jobs.find((x) => x.id === args.jobId);
				if (!j) throw Error("Missing job");
				j.status = "cancelled";
				if (rich) j.message = "Cancelled by request";
				persist(s);
				return j;
			}
			case "atlas":
				return {
					saes: [
						{
							...sae,
							setup_command:
								"isd-runtime --atlas-resources install fixture-sae",
							evidence_complete: !sessionStorage.getItem("test-partial"),
							evidence_reports: sessionStorage.getItem("test-partial")
								? 0
								: concepts.length,
							evidence_expected: concepts.length,
						},
					],
					concepts,
					methods: ["sae"],
				};
			case "features": {
				if (!rich) return { total: 1, features };
				const q = String(query.q ?? "").toLowerCase();
				const found = features.filter(
					(f) =>
						!q ||
						f.concepts.some((c) => c.name.toLowerCase().includes(q)) ||
						String(f.index) === q,
				);
				const offset = Number(query.offset ?? 0);
				return {
					total: found.length,
					features: found.slice(offset, offset + Number(query.limit ?? 12)),
				};
			}
			case "probe":
				return { weights: [1, 2], task: "classification", model: "10M-Alpha" };
			default:
				throw Error(`Unexpected operation ${args.action}`);
		}
	}
	Object.assign(window, {
		isTauri: true,
		__TAURI_INTERNALS__: {
			async invoke(command: string, args: Row = {}) {
				if (
					options.strict &&
					![
						"connect_runtime",
						"riboloop_status",
						"predict_sequence",
						"export_prediction",
					].includes(command)
				)
					throw Error("Unexpected invocation");
				if (options.latency)
					await new Promise((r) => setTimeout(r, options.latency));
				return handle(command, args);
			},
			transformCallback() {
				return 0;
			},
		},
	});
}
