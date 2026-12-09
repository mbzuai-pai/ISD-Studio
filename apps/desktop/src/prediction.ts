// Example input published in the official RiboLoop-Heads model card.
export const exampleSequence =
	"GCGGAUUUAGCUCAGUUGGGAGAGCGCCAGACUGAAGAUCUGGAGGUCCUGUGUUCGAUCCACAGAAUUCGCACCA";

export type ProviderStatus = {
	ready: boolean;
	setup_command: string;
	model: string;
	head: string;
	depth: number;
	seed: number;
};

export type Prediction = {
	sequence: string;
	model: string;
	model_revision: string;
	head: string;
	head_revision: string;
	runtime_revision: string;
	depth: number;
	seed: number;
	device: string;
	/** The backbone's precision (float32, bfloat16), when the runtime reports it. */
	precision?: string;
	data_source: string;
	scores: { label: string; probability: number }[];
};

export function sequenceError(sequence: string): string {
	if (sequence.length > 1022) return "Use at most 1,022 nucleotides.";
	if (/[^ACGU]/.test(sequence))
		return "Use A, C, G, or U only. Remove FASTA headers.";
	return "";
}

// Keep low-probability alternatives visible without implying certainty for the top class.
export function probabilityText(value: number): string {
	if (value > 0 && value < 0.001) return value.toExponential(2);
	if (value >= 0.9995 && value < 1) return ">0.999";
	return value.toFixed(3);
}
