// Shapes of the runtime's Atlas answers: the catalog (GET /atlas), the feature search (GET /atlas/features) and the
// result of an `atlas.inspect` job. Positions are 1-based nucleotide indices; attention call and head are 0-based.

export type Sae = {
	id: string;
	model: string;
	stage: string;
	revision: string;
	source: string;
	license: string;
	ready: boolean;
	setup_command: string;
	feature_count: number;
	evidence_reports?: number;
	evidence_expected?: number;
	evidence_complete?: boolean;
	stages: number[];
	attention_calls: number;
	attention_heads: number;
};

export type Concept = {
	id: string;
	name: string;
	definition: string;
	unit: string;
	source: string;
};

export type Feature = {
	index: number;
	concepts: { id: string; name: string }[];
};

export type EvidenceExample = {
	id: string;
	title: string;
	split: string;
	position: number;
	peak: number;
};

export type Evidence = {
	definition?: string;
	unit?: string;
	test_auroc?: number | null;
	concept: string;
	concept_id: string;
	metric: string;
	value: number | null;
	source: string;
	examples: EvidenceExample[];
	/**
	 * The feature's rank among the concept's published candidates; rank 1 is the selected fit. Results saved
	 * before Studio recorded it lack these fields, and null means the source does not say: unknown, never selected.
	 */
	rank?: number | null;
	selected?: boolean | null;
	/** How many candidates the concept's report lists. */
	candidates?: number | null;
	/** The concept's selected feature. */
	selected_feature?: number | null;
	train_auprc?: number | null;
	validation_auprc?: number | null;
};

export type Inspection = {
	sae: string;
	feature: number;
	model: string;
	model_revision?: string;
	sae_revision?: string;
	sequence: string;
	positions: number[];
	activations: (number | null)[];
	attention: (number | null)[][];
	attention_layer: number;
	attention_head: number;
	base_pairs: number[][];
	base_pair_source: string | null;
	stages: { stage: number; values: (number | null)[] }[];
	stage_metric: string;
	backbone_dtype?: string;
	attention_normalization?: string;
	evidence: Evidence[];
	evidence_reports?: number;
	evidence_expected?: number;
	evidence_complete?: boolean;
};

export type Catalog = {
	saes: Sae[];
	concepts: Concept[];
	catalog_setup_command?: string;
	methods: string[];
};

/** How the attention colour scale is bounded: the map's maximum, the selected row's maximum, or a fixed 0–1. */
export type AttentionScale = "matrix" | "row" | "fixed";

/** The name of a computational stage. Beta models have a Prelude (0), core passes (1–5) and a Coda (6). */
export function stageLabel(model: string, stage: number) {
	if (!model.includes("Beta")) return `Stage ${stage}`;
	if (stage === 0) return "0 · Prelude";
	if (stage === 6) return "6 · Coda";
	return `${stage} · Core pass ${stage}`;
}

/** The largest finite value, or 0. */
export function maximum(values: (number | null)[]) {
	return values.reduce<number>(
		(m, v) => (v == null || !Number.isFinite(v) ? m : Math.max(v, m)),
		0,
	);
}

/** Per-row maxima of the attention matrix and their overall maximum. */
export function attentionBounds(matrix: (number | null)[][]) {
	const rows = matrix.map((row) => maximum(row));
	return { rows, max: rows.reduce((m, v) => Math.max(m, v), 0) };
}

/** The upper bound of the attention colour scale for the selected query row. */
export function attentionUpper(
	scale: AttentionScale,
	bounds: { rows: number[]; max: number },
	row: number,
) {
	if (scale === "matrix") return bounds.max;
	if (scale === "row") return bounds.rows[row] ?? 0;
	return 1;
}

/**
 * A position typed into a field: rounded to a whole nucleotide and kept within first..last. Null for anything that
 * is not a number, so the field can ignore it.
 */
export function parsePosition(text: string, first: number, last: number) {
	if (!text.trim()) return null;
	const value = Number(text);
	if (!Number.isFinite(value)) return null;
	return Math.max(first, Math.min(last, Math.round(value)));
}
