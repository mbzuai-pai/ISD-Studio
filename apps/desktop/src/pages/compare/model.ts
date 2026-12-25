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
	/** Null where the interval is not reported or could not be estimated. */
	interval?: number[] | null;
	difference?: number | null;
	difference_interval?: number[] | null;
	/** The paired sign-flip test of the difference (results with `uncertainty`); null for the reference. */
	p_value?: number | null;
	p_value_exact?: boolean | null;
	/** The smallest p-value the test could give for these units. */
	smallest_p?: number | null;
	differing_units?: number | null;
	/** Regression only: the largest unit's share of this head's squared error. */
	squared_error_share?: number | null;
	/** Regression only: the largest unit's share of the absolute unit-level difference from the reference. */
	difference_share?: number | null;
	/**
	 * Why this head's interval is null although intervals are reported: "no squared error" or "squared error in one
	 * unit" (regression); null otherwise.
	 */
	interval_withheld_because?: string | null;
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

/** The block of a result recorded before the `uncertainty` block replaced it (Studio 0.5). */
export type Bootstrap = {
	method?: string;
	confidence?: number;
	difference?: string;
	unit?: string;
	units?: number;
	seed?: number;
	replicates?: number;
};

/** What a simulation of the runtime's own methods supports for one kind of interval (comparison_stats.evidence). */
export type Evidence = {
	method?: string;
	/** "labelled" (a level is claimed), "approximate" (no level) or "withheld" (not reported). */
	status?: string;
	/** The confidence level, only when labelled. */
	level?: number | null;
	/** Labelled, and wider than an interval at that level needs to be (the simulated coverage stays above 0.975). */
	conservative?: boolean;
	/** "dominant unit", "few effective units" or "low simulated coverage"; null when reported. */
	withheld_because?: string | null;
	/** The effective-units band whose evidence applies, e.g. 30 for "30 or more effective units". */
	simulated_effective_units?: number | null;
	/** The lowest and highest coverage simulated in that band. */
	simulated_coverage?: number[] | null;
};

export type SignFlipTest = {
	method?: string;
	statistic?: string;
	alternative?: string;
	null_hypothesis?: string;
	/** p-values are exact up to this many differing units, for real-valued differences. */
	exact_up_to_units?: number;
	/** Random sign patterns used beyond that. */
	replicates?: number;
};

/** How a comparison's uncertainty was computed (reports._analyse; docs/development/bench-probes.md, Result schema). */
export type Uncertainty = {
	unit?: string;
	unit_rule?: string | null;
	/** "split" (followed the split), "requested" or "fallback" (the split recorded no units; records used). */
	unit_source?: string;
	units?: number;
	records?: number;
	effective_units?: number;
	largest_share?: number;
	degrees_of_freedom?: number;
	seed?: number;
	nominal_level?: number;
	estimate?: Evidence;
	difference?: Evidence & { definition?: string; test?: SignFlipTest };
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
	uncertainty?: Uncertainty;
	/** Only in results recorded before `uncertainty`; the page shows them as they were stored. */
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
	balanced_accuracy: "Balanced accuracy",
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

/** A labelled interval's level, with the result's qualifier when it is conservative: "95%", "95% … conservative". */
function labelled(e: Evidence | undefined, noun: string) {
	const lvl = e?.status === "labelled" ? levelText(e.level) : null;
	return lvl
		? `${lvl} ${noun}${e?.conservative ? ", conservative" : ""}`
		: null;
}

/** A level as a percentage (0.95 → "95%"), or null when the result states none. */
export function levelText(n: unknown) {
	return finite(n) ? `${Number((n * 100).toPrecision(4))}%` : null;
}

/** The confidence level of an older result (0.95 → "95%"), or null when it states none. */
export function level(b: Bootstrap | undefined) {
	return levelText(b?.confidence);
}

/**
 * A share or coverage with one decimal, as reports._percent writes it: rounded half up (0.8715 → "87.2%"), or down
 * with `floor`, as the runtime writes the lower end of a coverage range (0.9215 → "92.1%"). The small offset keeps a
 * stored decimal such as 0.8715, which is a hair below it in binary, rounding as it does there.
 */
export function percent(n: unknown, sign = "%", floor = false) {
	if (!finite(n)) return "—";
	const tenths = (floor ? Math.floor : Math.round)(n * 1000 + 1e-9) / 10;
	return `${tenths.toFixed(1)}${sign}`;
}

/** An effective number of units, truncated to one decimal as the report shows it (4.96 → "4.9"). */
export function effective(n: unknown) {
	return finite(n) ? String(Math.floor(n * 10) / 10) : "—";
}

/** A p-value with three significant digits, as report.md writes it (Python's "{:.3g}"). */
export function pValue(n: unknown) {
	if (!finite(n)) return "—";
	const rounded = Number(n.toPrecision(3));
	const exponent =
		rounded === 0 ? 0 : Math.floor(Math.log10(Math.abs(rounded)));
	if (exponent < -4 || exponent >= 3) {
		const [mantissa, power] = n.toExponential(2).split("e");
		const digits = power.slice(1).padStart(2, "0");
		return `${Number(mantissa)}e${power[0]}${digits}`.replaceAll("-", "−");
	}
	return String(rounded).replaceAll("-", "−");
}

/**
 * The header of an interval column, from what the result says about that kind of interval: the level only when it
 * is labelled (with "conservative" when the result says so), "Approximate interval" when approximate, and
 * "Interval" (its cells read "not reported") when withheld.
 */
export function intervalHeader(e: Evidence | undefined) {
	const lvl = labelled(e, "interval");
	if (lvl) return lvl;
	return e?.status === "approximate" ? "Approximate interval" : "Interval";
}

/**
 * An interval cell: the interval, else "not reported" wherever the result gives no interval, whatever its reason
 * (withheld for every head, withheld for this one with a reason, or left out without one). A result that says
 * nothing about its intervals shows "—".
 */
export function intervalCell(
	v: unknown,
	e: Evidence | undefined,
	format = value,
	withheldBecause?: string | null,
) {
	const shown = interval(v, format);
	if (shown !== "—") return shown;
	return e?.status || withheldBecause ? "not reported" : "—";
}

/** The intervals of one panel of the chart, in the words of the runtime's figure. */
export function intervalNote(e: Evidence | undefined) {
	const lvl = labelled(e, "intervals");
	if (lvl) return lvl;
	if (e?.status === "approximate") return "approximate intervals";
	return e?.status === "withheld" ? "intervals not reported" : null;
}

/** What the result says about one kind of interval, with the reason it gives when it reports none. */
export function statusText(e: Evidence | undefined) {
	const lvl = labelled(e, "interval");
	if (lvl) return lvl;
	if (e?.status === "approximate") return "Approximate, no level claimed";
	if (e?.status === "withheld")
		return e.withheld_because
			? `Not reported · ${e.withheld_because}`
			: "Not reported";
	return e?.status ?? "—";
}

/** The simulated coverage in the runtime's words: "90.0–95.7% of test sets with 30 or more effective units". */
export function coverageText(e: Evidence | undefined) {
	const c = e?.simulated_coverage;
	if (!Array.isArray(c) || c.length !== 2 || !c.every(finite)) return "—";
	const band = e?.simulated_effective_units;
	return `${percent(c[0], "", true)}–${percent(c[1])} of test sets${finite(band) ? ` with ${band} or more effective units` : ""}`;
}

/** How the analysis unit was chosen (`unit_source`). */
export const unitSources: Record<string, string> = {
	split: "Followed the split",
	requested: "Requested",
	fallback: "Fallback: the split recorded no units",
};

export function count(n: unknown) {
	return finite(n) ? n.toLocaleString("en-US") : "—";
}
