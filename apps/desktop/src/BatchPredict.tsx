import { useEffect, useState } from "react";
import { ExportResults } from "./ExportResults";
import { JobView } from "./JobView";
import { type HeadCatalog, ModelCatalog } from "./ModelCatalog";
import { probabilityText } from "./prediction";
import { ScientificControls } from "./ScientificControls";
import {
	type Artifact,
	api,
	type Dataset,
	type Detail,
	type Device,
	errorText,
	type Job,
	type Model,
	numberText,
	type Params,
	type Row,
	running,
	type Submit,
	type Workflow,
	workflowNames,
} from "./science";

export type RunProps = {
	project: Detail | null;
	dataset: Dataset | null;
	rows: Row[];
	models: Model[];
	devices: Device[];
	job: Job | null;
	submit: Submit;
	onUpdate: (j: Job) => void;
};
type Variant = { position: number; ref: string; alt: string };
function variantsByRecord(text: string, rows: Row[]) {
	const map = new Map<string, Variant[]>();
	for (const line of text.trim().split(/\n/)) {
		const [id, pos, ref, alt] = line.split(",").map((x) => x.trim());
		const position = Number(pos);
		const row = rows.find((r) => r.id === id);
		if (
			!row ||
			!Number.isInteger(position) ||
			position < 1 ||
			position > row.sequence.length ||
			!/^[ACGU]$/.test(ref ?? "") ||
			row.sequence[position - 1].toUpperCase() !== ref ||
			!/^[ACGU]$/.test(alt ?? "") ||
			alt === ref
		)
			throw Error(
				"Enter one matching record ID, 1-based position, reference and alternate nucleotide per line.",
			);
		map.set(id, [...(map.get(id) ?? []), { position, ref, alt }]);
	}
	if (rows.some((r) => !map.has(r.id)))
		throw Error("Each selected record needs an explicit variant.");
	return map;
}

function OutputInspector({
	record,
	onAtlas,
}: {
	record: Params;
	onAtlas: (s: string) => void;
}) {
	const [from, setFrom] = useState(1);
	const [to, setTo] = useState(1);
	const sequence = String(record.sequence ?? "");
	const output = (record.output ?? {}) as Params;
	const scores = output.scores as
		| { label: string; probability: number }[]
		| undefined;
	const matrix = output.pair_probabilities as number[][] | undefined;
	const interfaceValues = output.probabilities as number[][] | undefined;
	const variants = output.variants as
		| (Variant & { log_odds: number })[]
		| undefined;
	const labels = output.labels as string[] | undefined;
	return (
		<aside className="inspector">
			<h3>Record · {String(record.id)}</h3>
			{sequence && (
				<>
					<p className="sequence-readout">{sequence}</p>
					<button
						type="button"
						className="text-button"
						onClick={() => onAtlas(sequence)}
					>
						Open in Atlas
					</button>
				</>
			)}
			{scores && (
				<table className="record-table">
					<caption>Model scores</caption>
					<tbody>
						{scores.map((s) => (
							<tr key={s.label}>
								<th>{s.label}</th>
								<td title={String(s.probability)}>
									{probabilityText(s.probability)}
								</td>
							</tr>
						))}
					</tbody>
				</table>
			)}
			{(matrix || interfaceValues) && (
				<label>
					Position from
					<input
						type="number"
						min={1}
						max={sequence.length}
						value={from}
						onChange={(e) => setFrom(Number(e.target.value))}
					/>
				</label>
			)}
			{matrix && (
				<>
					<label>
						Position to
						<input
							type="number"
							min={1}
							max={sequence.length}
							value={to}
							onChange={(e) => setTo(Number(e.target.value))}
						/>
					</label>
					<output>
						Pair probability ({from}, {to}):{" "}
						{numberText(matrix[from - 1]?.[to - 1])}
					</output>
				</>
			)}
			{interfaceValues && labels && (
				<dl>
					{labels.map((l, i) => (
						<div key={l}>
							<dt>{l}</dt>
							<dd>{numberText(interfaceValues[from - 1]?.[i])}</dd>
						</div>
					))}
				</dl>
			)}
			{variants && (
				<table className="record-table">
					<thead>
						<tr>
							<th>Variant</th>
							<th>Log odds</th>
						</tr>
					</thead>
					<tbody>
						{variants.map((v) => (
							<tr key={v.ref + v.position + v.alt}>
								<th>
									{v.ref}
									{v.position}
									{v.alt}
								</th>
								<td>{numberText(v.log_odds)}</td>
							</tr>
						))}
					</tbody>
				</table>
			)}
			{record.prediction != null && (
				<p>Prediction: {String(record.prediction)}</p>
			)}
		</aside>
	);
}
function summary(row: Params): string {
	if (row.prediction != null) return String(row.prediction);
	const o = (row.output ?? {}) as Params;
	const scores = o.scores as
		| { label: string; probability: number }[]
		| undefined;
	if (scores?.length) {
		const max = scores.reduce((a, b) =>
			a.probability >= b.probability ? a : b,
		);
		return `${max.label} · ${probabilityText(max.probability)}`;
	}
	if (Array.isArray(o.variants)) return `${o.variants.length} variant(s)`;
	if (Array.isArray(o.pair_probabilities))
		return `${o.pair_probabilities.length} × ${o.pair_probabilities.length} pair matrix`;
	if (Array.isArray(o.probabilities))
		return `${o.probabilities.length} position scores`;
	return "Inspect output";
}
export function BatchPredict({
	project,
	dataset,
	rows,
	models,
	devices,
	job,
	submit,
	onUpdate,
	presetHead,
	catalog,
	onRefresh,
	onAtlas,
}: {
	presetHead: number | null;
	catalog: HeadCatalog | null;
	onRefresh: () => void;
	onAtlas: (s: string) => void;
} & RunProps) {
	const [model, setModel] = useState("");
	const [workflows, setWorkflows] = useState<Workflow[]>([]);
	const [choice, setChoice] = useState("");
	const [seed, setSeed] = useState("");
	const [device, setDevice] = useState("auto");
	const [variantText, setVariantText] = useState("");
	const [error, setError] = useState("");
	const [pending, setPending] = useState(false);
	const [selectedId, setSelectedId] = useState("");
	const selectedModel =
		models.find((m) => m.id === model) ??
		models.find((m) => m.ready) ??
		models[0];
	const modelId = selectedModel?.id;
	const saved: Artifact[] = (project?.experiments ?? [])
		.flatMap((e) => e.artifacts)
		.filter((a) => a.kind === "probe");
	useEffect(() => {
		if (presetHead !== null) setChoice(`probe:${presetHead}`);
	}, [presetHead]);
	useEffect(() => {
		let current = true;
		setWorkflows([]);
		if (!selectedModel) return;
		const modelId = selectedModel.id;
		api<{ workflows: Workflow[] }>("workflows", {
			query: seed ? { model: modelId, seed: Number(seed) } : { model: modelId },
		})
			.then((r) => {
				if (current) setWorkflows(r.workflows);
			})
			.catch((e) => {
				if (current) setError(errorText(e));
			});
		return () => {
			current = false;
		};
	}, [selectedModel, seed]);
	const artifact = choice.startsWith("probe:")
		? saved.find((a) => a.id === Number(choice.slice(6)))
		: undefined;
	const workflow = artifact
		? undefined
		: (workflows.find((w) => w.id === choice) ??
			workflows.find((w) => w.ready) ??
			workflows[0]);
	const low = workflow?.min_length ?? 1;
	const high = workflow?.max_length ?? selectedModel?.max_length ?? 1022;
	const incompatible = rows.filter(
		(r) => r.sequence.length < low || r.sequence.length > high,
	).length;
	const [probeModel, setProbeModel] = useState<string | null>(null);
	const artifactId = artifact?.id;
	const projectId = project?.id;
	useEffect(() => {
		let active = true;
		setProbeModel(null);
		if (artifactId === undefined || projectId === undefined) return;
		api<{ model: string }>("probe", { projectId, artifactId })
			.then((h) => {
				if (active) {
					setProbeModel(h.model);
					setModel(h.model);
				}
			})
			.catch((e) => {
				if (active) setError(errorText(e));
			});
		return () => {
			active = false;
		};
	}, [artifactId, projectId]);
	const disabled =
		!project ||
		!dataset ||
		!rows.length ||
		!selectedModel?.ready ||
		incompatible > 0 ||
		(!!artifact && probeModel !== modelId) ||
		(!artifact && !workflow?.ready) ||
		pending;
	async function run(e: React.FormEvent) {
		e.preventDefault();
		if (disabled || !modelId) return;
		setPending(true);
		setError("");
		try {
			const variants =
				workflow?.id === "mutation_effect"
					? variantsByRecord(variantText, rows)
					: null;
			const records = rows.map((r) =>
				variants
					? { id: r.id, sequence: r.sequence, variants: variants.get(r.id) }
					: { id: r.id, sequence: r.sequence },
			);
			if (artifact)
				await submit(
					"models.apply_probe",
					{ artifact_id: artifact.id, records },
					device,
				);
			else if (workflow)
				await submit(
					"models.predict",
					{
						model: modelId,
						workflow: workflow.id,
						records,
						...(workflow.seed != null ? { seed: workflow.seed } : {}),
						...(workflow.depth != null ? { depth: workflow.depth } : {}),
					},
					device,
				);
		} catch (err) {
			setError(errorText(err));
		} finally {
			setPending(false);
		}
	}
	const result = job?.result;
	const reported = (result?.records ?? result?.predictions ?? []) as Params[];
	const inputRecords = (job?.parameters?.records ?? []) as {
		id: string;
		sequence: string;
	}[];
	const seqById = new Map(inputRecords.map((r) => [r.id, r.sequence]));
	const output = reported.map((r) =>
		r.sequence == null && seqById.has(String(r.id))
			? { ...r, sequence: seqById.get(String(r.id)) }
			: r,
	);
	const selected = output.find((x) => String(x.id) === selectedId) ?? output[0];
	useEffect(() => {
		function selectRow(e: KeyboardEvent) {
			const t = e.target as HTMLElement;
			if (
				t.closest("input,textarea,select,[contenteditable=true]") ||
				e.metaKey ||
				e.ctrlKey ||
				e.altKey
			)
				return;
			if ((e.key === "j" || e.key === "k") && selected) {
				const i = output.indexOf(selected);
				const next =
					output[
						Math.max(
							0,
							Math.min(output.length - 1, i + (e.key === "j" ? 1 : -1)),
						)
					];
				if (next) {
					e.preventDefault();
					setSelectedId(String(next.id));
				}
			}
		}
		window.addEventListener("keydown", selectRow);
		return () => window.removeEventListener("keydown", selectRow);
	}, [output, selected]);
	const provenance = result
		? Object.fromEntries(
				Object.entries(result).filter(
					([key]) => !["records", "predictions"].includes(key),
				),
			)
		: {};
	return (
		<div className="science-stack science-workbench">
			<h2>Predict</h2>
			<div className="controls-column">
				<ScientificControls title="Prediction setup" job={job}>
					<form onSubmit={run}>
						<p>
							{dataset
								? `${dataset.name} · ${rows.length} records`
								: "Choose a project and import a dataset in Projects."}
						</p>
						<div className="field-grid">
							<label>
								Foundation model
								<select
									disabled={!!artifact}
									value={modelId ?? ""}
									onChange={(e) => {
										setModel(e.target.value);
										setChoice("");
										setSeed("");
									}}
								>
									{models
										.filter((m) => m.capabilities.includes("predict"))
										.map((m) => (
											<option key={m.id} value={m.id}>
												{m.id}
												{m.ready ? "" : " · not cached"}
											</option>
										))}
								</select>
							</label>
							<label>
								Workflow / head
								<select
									value={artifact ? choice : (workflow?.id ?? "")}
									onChange={(e) => {
										setChoice(e.target.value);
										setSeed("");
									}}
								>
									{workflows.map((w) => (
										<option key={w.id} value={w.id}>
											{workflowNames[w.id] ?? w.id}
											{w.ready ? "" : " · setup required"}
										</option>
									))}
									{saved.map((a) => (
										<option key={a.id} value={`probe:${a.id}`}>
											Trained in this project · {a.name}
										</option>
									))}
								</select>
							</label>
							{(workflow?.available_seeds?.length ?? 0) > 0 && (
								<label>
									Head seed
									<select
										value={seed || String(workflow?.seed ?? "")}
										onChange={(e) => setSeed(e.target.value)}
									>
										{workflow?.available_seeds.map((v) => (
											<option key={v}>{v}</option>
										))}
									</select>
								</label>
							)}
							<label>
								Device
								<select
									value={device}
									onChange={(e) => setDevice(e.target.value)}
								>
									<option value="auto">Automatic</option>
									{devices.map((d) => (
										<option key={d.id} value={d.id}>
											{d.name}
										</option>
									))}
								</select>
							</label>
						</div>
						{selectedModel && (
							<p className="quiet">
								Allowed length:{" "}
								{low === high
									? high.toLocaleString()
									: `${low}–${high.toLocaleString()}`}{" "}
								nt · Licence: {selectedModel.license}
							</p>
						)}
						{workflow?.head_path && (
							<p className="identifier">
								Head: {workflow.head_path}
								{workflow.depth != null ? ` · depth ${workflow.depth}` : ""}
							</p>
						)}
						{!selectedModel?.ready && selectedModel?.download_command && (
							<pre className="file-preview">
								{selectedModel.download_command}
							</pre>
						)}
						{workflow && !workflow.ready && workflow.setup_command && (
							<pre className="file-preview">{workflow.setup_command}</pre>
						)}
						{workflow?.id === "mutation_effect" && (
							<label>
								Observed variants (record ID, position, ref, alt)
								<textarea
									rows={2}
									value={variantText}
									onChange={(e) => setVariantText(e.target.value)}
								/>
							</label>
						)}
						{incompatible > 0 && (
							<p className="error">
								{incompatible} record(s) fall outside this workflow’s nucleotide
								length range.
							</p>
						)}
						<button
							type="submit"
							data-shortcut="run"
							title="Run job (⌘/Ctrl+Enter)"
							className="primary"
							disabled={disabled || !!(job && running(job))}
						>
							Run prediction
						</button>
						{error && (
							<p role="alert" className="error">
								{error}
							</p>
						)}
					</form>
				</ScientificControls>
				{selectedModel && (
					<ModelCatalog
						key={selectedModel.id}
						model={selectedModel}
						catalog={catalog}
						onRefresh={onRefresh}
					/>
				)}
			</div>
			<div className="outcomes-column">
				{job && (
					<div className="panel pad">
						<JobView job={job} onUpdate={onUpdate} />
					</div>
				)}
				{output.length > 0 && job && (
					<section className="panel pad">
						<h3>Prediction results</h3>
						<div className="results-grid">
							<div className="table-scroll">
								<table className="record-table">
									<thead>
										<tr>
											<th>Record ID</th>
											<th>Length</th>
											<th>Prediction</th>
										</tr>
									</thead>
									<tbody>
										{output.map((row) => (
											<tr key={String(row.id)} aria-selected={row === selected}>
												<th>
													<button
														type="button"
														className="text-button"
														onClick={() => setSelectedId(String(row.id))}
													>
														{String(row.id)}
													</button>
												</th>
												<td>
													{typeof row.sequence === "string"
														? row.sequence.length
														: "—"}{" "}
													nt
												</td>
												<td>{summary(row)}</td>
											</tr>
										))}
									</tbody>
								</table>
							</div>
							{selected && (
								<OutputInspector
									key={String(selected.id)}
									record={selected}
									onAtlas={onAtlas}
								/>
							)}
						</div>
						<ExportResults
							key={job.id}
							records={output}
							selected={selected ? String(selected.id) : null}
							provenance={{
								...provenance,
								job_id: job.id,
								device: job.device,
								project_id: job.project_id,
								backbone_license:
									models.find(
										(m) => m.id === result?.model || m.source === result?.model,
									)?.license ?? "See provider terms",
							}}
						/>
					</section>
				)}
			</div>
		</div>
	);
}
