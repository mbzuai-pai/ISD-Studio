// What the Compare page reads from finished probe-training jobs and from a `bench.compare` result
// (src/isd_studio/reports.py). Every field is optional: older results and future runtimes may lack some, and the
// page shows a missing value as "—" rather than guessing it.

import type { Job } from "@/science";

export const COMPARE = "bench.compare";
export const TRAIN = "models.train_probe";

/** The four files `compare_job` writes and registers, in the order the page lists them. */
export const reportFiles = [
	{ key: "report", name: "report.md", what: "Comparison report (Markdown)" },
	{
		key: "metrics",
		name: "metrics.json",
		what: "Metrics, settings and splits",
	},
	{
		key: "predictions",
		name: "predictions.csv",
		what: "Paired held-out predictions",
	},
	{ key: "figure", name: "figure.svg", what: "Figure of estimates" },
] as const;
export type ReportFile = (typeof reportFiles)[number]["key"];

export type Primary = {
	estimate?: number | null;
	interval?: number[] | null;
	difference?: number | null;
	difference_interval?: number[] | null;
};

export type Candidate = {
	job_id: number;
	name?: string;
	task?: string;
	model?: string;
	model_revision?: string;
	architecture?: string;
	depth?: number | null;
	device?: string;
	artifact_id?: number;
	best_epoch?: number;
	selection_metric?: string;
	dataset?: { id?: number; name?: string; source?: string };
	metrics?: Record<string, number | null>;
	baseline?: {
		predictor?: string;
		metrics?: Record<string, number | null>;
	} | null;
	primary?: Primary;
};

export type Bootstrap = {
	method?: string;
	confidence?: number;
	difference?: string;
	unit?: string;
	units?: number;
	seed?: number;
	replicates?: number;
};

export type Comparison = {
	name?: string;
	date?: string;
	task?: string;
	test_count?: number;
	eligible_count?: number;
	dataset_fingerprint?: string;
	primary_metric?: string;
	reference_job_id?: number;
	bootstrap?: Bootstrap;
	software?: { isd_studio?: string | null; python?: string | null };
	candidates?: Candidate[];
	experiment_id?: number;
	artifact_ids?: Partial<Record<ReportFile, number>>;
	/**
	 * The caveats about the intervals that report.md states, one sentence each, shown verbatim. Empty when there are
	 * none; missing in a result stored by an older runtime.
	 */
	warnings?: string[];
};

type Split = {
	strategy?: string;
	seed?: number;
	counts?: Record<string, number>;
	dataset_fingerprint?: string;
};

/** A finished probe-training job, as the comparison reads it. */
export type Head = {
	job: Job;
	name: string;
	model: string | null;
	architecture: string | null;
	task: string | null;
	split: Split | null;
	dataset: string | null;
	/** Held-out target by record ID, or null when the result carries no predictions. */
	heldOut: Map<string, unknown> | null;
	metrics: Record<string, number | null>;
};

const text = (v: unknown) => (typeof v === "string" && v ? v : null);

/** The name `compare_job` gives a candidate: the training job's name, else model and architecture. */
export function headName(job: Job) {
	const r = job.result ?? {};
	const named = text(job.parameters?.name);
	if (named) return named;
	const parts = [text(r.model), text(r.architecture)].filter(Boolean);
	return parts.length ? parts.join(" ") : `Job #${job.id}`;
}

export function readHead(job: Job): Head {
	const r = job.result ?? {};
	const rows = Array.isArray(r.predictions) ? r.predictions : null;
	let heldOut: Map<string, unknown> | null = null;
	if (rows) {
		heldOut = new Map();
		for (const row of rows as { id?: unknown; target?: unknown }[])
			if (typeof row?.id === "string") heldOut.set(row.id, row.target);
	}
	const dataset = r.dataset as { name?: unknown } | undefined;
	return {
		job,
		name: headName(job),
		model: text(r.model),
		architecture: text(r.architecture),
		task: text(r.task),
		split: (r.split as Split | undefined) ?? null,
		dataset: text(dataset?.name),
		heldOut,
		metrics: (r.metrics as Record<string, number | null> | undefined) ?? {},
	};
}

/** Finished probe-training jobs of the current project, newest first: the heads that can be compared. */
export function finishedHeads(jobs: Job[]) {
	return jobs
		.filter((j) => j.operation === TRAIN && j.status === "succeeded")
		.map(readHead);
}

/** The runtime's refusal for heads that do not share task, dataset and held-out records (reports.py, _collect). */
export const NOT_COMPARABLE =
	"Select jobs for the same task, dataset and complete held-out IDs and targets";

export type Mismatch = {
	job: number;
	/** What differs from the reference, in the runtime's terms. */
	what: ("task" | "dataset" | "held-out IDs" | "targets")[];
};

/**
 * The same cross-job check `compare_job` makes before it writes anything: every candidate must match the reference
 * (the first job) in task, dataset fingerprint, held-out IDs and the target of each ID. A field the result does not
 * carry is not checked here; the runtime still checks it when the job runs.
 */
export function mismatches(reference: Head, others: Head[]): Mismatch[] {
	const out: Mismatch[] = [];
	for (const head of others) {
		const what: Mismatch["what"] = [];
		if (reference.task && head.task && reference.task !== head.task)
			what.push("task");
		const a = reference.split?.dataset_fingerprint;
		const b = head.split?.dataset_fingerprint;
		if (a && b && a !== b) what.push("dataset");
		const x = reference.heldOut;
		const y = head.heldOut;
		if (x && y) {
			const sameIds = x.size === y.size && [...x.keys()].every((k) => y.has(k));
			if (!sameIds) what.push("held-out IDs");
			else if ([...x].some(([k, v]) => y.get(k) !== v)) what.push("targets");
		}
		if (what.length) out.push({ job: head.job.id, what });
	}
	return out;
}

/** The metric key of a result's primary metric ("accuracy", "RMSE" → "rmse"). */
export function metricKey(primary: string | undefined) {
	return primary ? primary.toLowerCase() : undefined;
}

/** Display names of the probe metrics (probe_worker.metrics). Unknown keys are shown as they are. */
export const metricNames: Record<string, string> = {
	accuracy: "Accuracy",
	macro_f1: "Macro-F1",
	mae: "MAE",
	rmse: "RMSE",
	r2: "R²",
	spearman: "Spearman ρ",
};
export const metricName = (key: string) => metricNames[key] ?? key;

const finite = (n: unknown): n is number =>
	typeof n === "number" && Number.isFinite(n);

/** A value with four significant digits; "—" when missing or undefined, never 0. */
export function value(n: unknown) {
	if (!finite(n)) return "—";
	if (n !== 0 && (Math.abs(n) < 0.001 || Math.abs(n) >= 100000))
		return n.toExponential(3).replaceAll("-", "−");
	return Number(n.toPrecision(4)).toString().replaceAll("-", "−");
}

/** A signed difference: "+0.0714", "−0.12", "0". */
export function signed(n: unknown) {
	if (!finite(n)) return "—";
	return n > 0 ? `+${value(n)}` : value(n);
}

/** "[0.571, 0.929]" as in report.md, or "—" when the runtime could not estimate it. */
export function interval(v: unknown, format = value) {
	if (!Array.isArray(v) || v.length !== 2 || !v.every(finite)) return "—";
	return `[${format(v[0])}, ${format(v[1])}]`;
}

/** The exact value for a tooltip. */
export function exact(v: unknown) {
	if (finite(v)) return String(v);
	if (Array.isArray(v) && v.every(finite)) return `[${v.join(", ")}]`;
	return undefined;
}

/** The confidence level as the result states it (0.95 → "95%"), or null when it does not. */
export function level(b: Bootstrap | undefined) {
	const c = b?.confidence;
	return finite(c) ? `${Number((c * 100).toPrecision(4))}%` : null;
}

export function count(n: unknown) {
	return finite(n) ? n.toLocaleString("en-US") : "—";
}
