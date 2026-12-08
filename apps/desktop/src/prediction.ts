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
	data_source: string;
	scores: { label: string; probability: number }[];
};

export function sequenceError(sequence: string): string {
	if (sequence.length > 1022) return "Use at most 1,022 nucleotides.";
	if (/[^ACGU]/.test(sequence))
		return "Use A, C, G, or U only. Remove FASTA headers.";
	return "";
}
