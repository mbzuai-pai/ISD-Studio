import { invoke } from "@tauri-apps/api/core";

export type PageName =
	| "Projects"
	| "Single sequence"
	| "Predict"
	| "Train"
	| "Atlas"
	| "Jobs"
	| "Compare";
/** Pages in shortcut order: ⌘/Ctrl+1 opens the first. */
export const pages: PageName[] = [
	"Projects",
	"Single sequence",
	"Predict",
	"Train",
	"Atlas",
	"Jobs",
	"Compare",
];
export type Params = Record<string, unknown>;
export type Project = { id: number; name: string };
export type Dataset = {
	id: number;
	name: string;
	source: string;
	record_count: number;
};
export type Artifact = { id: number; name: string; kind: string; path: string };
export type Experiment = {
	id: number;
	name: string;
	dataset_id: number | null;
	artifacts: Artifact[];
};
export type Detail = Project & {
	datasets: Dataset[];
	experiments: Experiment[];
};
export type Row = {
	id: string;
	sequence: string;
	target?: string | number | null;
	group?: string | null;
	split?: string | null;
};
export type Model = {
	id: string;
	source: string;
	revision: string;
	license: string;
	ready: boolean;
	max_length: number;
	capabilities: string[];
	download_command: string;
	update_command?: string;
	remove_command?: string;
	cached_revisions?: string[];
	head_depth: number | null;
	width: number;
};
export type Workflow = {
	id: string;
	task: string | null;
	ready: boolean;
	head_path: string | null;
	seed: number | null;
	available_seeds: number[];
	depth: number | null;
	max_length: number;
	min_length: number;
	reason?: string;
	setup_command: string | null;
};
export type Device = { id: string; name: string };
export type Job = {
	id: number;
	project_id: number | null;
	operation: string;
	device: string;
	status: "queued" | "running" | "succeeded" | "failed" | "cancelled";
	progress: number;
	message: string;
	result: Params | null;
	error: string | null;
	parameters?: Params;
};
export type Submit = (
	operation: string,
	parameters: Params,
	device: string,
) => Promise<void>;
type Action =
	| "projects"
	| "new_project"
	| "project"
	| "import_dataset"
	| "records"
	| "models"
	| "workflows"
	| "heads"
	| "devices"
	| "jobs"
	| "submit"
	| "job"
	| "cancel"
	| "split"
	| "atlas"
	| "features"
	| "probe";
type Args = {
	projectId?: number;
	datasetId?: number;
	artifactId?: number;
	jobId?: number;
	query?: Record<string, string | number>;
	body?: Params;
};
export function api<T>(action: Action, options: Args = {}) {
	return invoke<T>("scientific_request", { action, ...options });
}
export function running(job: Job) {
	return job.status === "queued" || job.status === "running";
}
export const workflowNames: Record<string, string> = {
	rna_classification: "RNA classification",
	secondary_structure: "Secondary structure",
	mutation_effect: "Mutation effect",
	rna_protein_binding: "RNA–protein binding",
	molecular_interface: "Molecular binding interface",
};
/** Human names of runtime operations, for job lists and run strips. */
export const operationLabels: Record<string, string> = {
	"models.predict": "Batch prediction",
	"models.apply_probe": "Trained-head prediction",
	"models.train_probe": "Probe training",
	"bench.compare": "Probe comparison",
	"models.embed": "Embeddings",
	"atlas.inspect": "Atlas inspection",
};
export function operationLabel(operation: string) {
	return operationLabels[operation] ?? operation;
}
export function numberText(n: number | null | undefined) {
	if (n == null || !Number.isFinite(n)) return "—";
	if (n !== 0 && (Math.abs(n) < 0.001 || Math.abs(n) >= 10000))
		return n.toExponential(2);
	return Number(n.toPrecision(3)).toString();
}
export async function readRecords(
	project: Project,
	dataset: Dataset,
	active = () => true,
) {
	const rows: Row[] = [];
	while (active() && rows.length < dataset.record_count) {
		const batch = await api<Row[]>("records", {
			projectId: project.id,
			datasetId: dataset.id,
			query: { limit: 100, offset: rows.length },
		});
		if (!batch.length)
			throw Error("Dataset changed during read. Reopen the project.");
		rows.push(...batch);
	}
	return rows;
}
export function errorText(error: unknown) {
	return error instanceof Error ? error.message : String(error);
}
