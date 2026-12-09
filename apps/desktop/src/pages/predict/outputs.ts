// Reading the records of a prediction job. Every workflow returns one record per input sequence; what the record
// holds depends on the workflow (see src/isd_studio/providers/models_worker.py and models.apply_probe).
import { numberText, type Params } from "@/science";

export type Score = { label: string; probability: number };
export type Variant = { position: number; ref: string; alt: string };
export type ScoredVariant = Variant & { log_odds: number };

/** One record of a prediction result, with its input sequence restored from the job's parameters. */
export type OutputRecord = Params & {
	id?: unknown;
	sequence?: unknown;
	output?: Params;
	prediction?: unknown;
};

/**
 * - `classification`: RNA classification and RNA–protein binding (`output.scores`, ranked class probabilities)
 * - `structure`: secondary structure (`output.pair_probabilities`, `threshold`, `candidate_pairs`)
 * - `interface`: molecular binding interface (`output.labels`, `output.probabilities`, one row per position)
 * - `mutation`: mutation effect (`output.variants` with `log_odds`)
 * - `probe`: a head trained in this project (`prediction`: a class label or a regression value)
 */
export type OutputKind =
	| "classification"
	| "structure"
	| "interface"
	| "mutation"
	| "probe"
	| "other";

export function outputOf(record: OutputRecord): Params {
	return (record.output ?? {}) as Params;
}

export function kindOf(record: OutputRecord | undefined): OutputKind {
	if (!record) return "other";
	if (record.prediction != null) return "probe";
	const o = outputOf(record);
	if (Array.isArray(o.scores)) return "classification";
	if (Array.isArray(o.pair_probabilities)) return "structure";
	if (Array.isArray(o.probabilities) && Array.isArray(o.labels))
		return "interface";
	if (Array.isArray(o.variants)) return "mutation";
	return "other";
}

export function sequenceOf(record: OutputRecord): string {
	return typeof record.sequence === "string" ? record.sequence : "";
}

/**
 * Values derived from a record are computed once per record object and kept while the job's records are: a 1,022 nt
 * record has a million pair probabilities, and the results table reads every row's values on each render. Results
 * are shared, so callers must not mutate them.
 */
function cached<T>(fn: (r: OutputRecord) => T) {
	const cache = new WeakMap<OutputRecord, T>();
	return (r: OutputRecord): T => {
		if (!cache.has(r)) cache.set(r, fn(r));
		return cache.get(r) as T;
	};
}

/** Class probabilities, likeliest first. */
export const scoresOf = cached((record): Score[] => {
	const scores = outputOf(record).scores as Score[] | undefined;
	return scores
		? [...scores].sort((a, b) => b.probability - a.probability)
		: [];
});

/** A probe's output: a class label as it is, a regression value rounded (the exact value goes in a title). */
export function predictionText(value: unknown): string {
	return typeof value === "number"
		? numberText(value).replace(/^-/, "−")
		: String(value);
}

export type Pair = { i: number; j: number; probability: number };

/** Candidate base pairs (1-based) with their probabilities, strongest first. */
export const candidatePairs = cached((record): Pair[] => {
	const o = outputOf(record);
	const matrix = (o.pair_probabilities ?? []) as number[][];
	const pairs = (o.candidate_pairs ?? []) as number[][];
	return pairs
		.map(([i, j]) => ({ i, j, probability: matrix[i - 1]?.[j - 1] ?? 0 }))
		.sort((a, b) => b.probability - a.probability);
});

/** The most probable pair i < j in the matrix, whether or not it passes the threshold. */
export const strongestPair = cached((record): Pair | null => {
	const matrix = (outputOf(record).pair_probabilities ?? []) as number[][];
	let best: Pair | null = null;
	for (let i = 0; i < matrix.length; i++)
		for (let j = i + 1; j < (matrix[i]?.length ?? 0); j++)
			if (!best || matrix[i][j] > best.probability)
				best = { i: i + 1, j: j + 1, probability: matrix[i][j] };
	return best;
});

export type InterfacePeak = {
	position: number;
	label: string;
	probability: number;
};

/** The highest per-position interface probability, with its 1-based position and label. */
export const interfacePeak = cached((record): InterfacePeak | null => {
	const o = outputOf(record);
	const labels = (o.labels ?? []) as string[];
	const rows = (o.probabilities ?? []) as number[][];
	let peak: InterfacePeak | null = null;
	rows.forEach((row, p) => {
		row.forEach((value, l) => {
			if (!peak || value > peak.probability)
				peak = {
					position: p + 1,
					label: labels[l] ?? `#${l}`,
					probability: value,
				};
		});
	});
	return peak;
});

export function variantsOf(record: OutputRecord): ScoredVariant[] {
	return (outputOf(record).variants ?? []) as ScoredVariant[];
}

export function variantName(v: Variant) {
	return `${v.ref}${v.position}${v.alt}`;
}

/** The variant the model disfavours most (lowest log-odds of alternate over reference). */
export const lowestVariant = cached((record): ScoredVariant | null => {
	const variants = variantsOf(record);
	return variants.length
		? variants.reduce((a, b) => (a.log_odds <= b.log_odds ? a : b))
		: null;
});

/** A signed log-odds value with a true minus sign. */
export function logOddsText(value: number) {
	const text = numberText(Math.abs(value));
	return value < 0 ? `−${text}` : value > 0 ? `+${text}` : text;
}
