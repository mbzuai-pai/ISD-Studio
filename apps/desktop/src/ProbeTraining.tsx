import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import type { RunProps } from "./BatchPredict";
import { ExportResults } from "./ExportResults";
import { JobView } from "./JobView";
import { ScientificControls } from "./ScientificControls";
import { api, errorText, numberText, type Params, running } from "./science";

type Split = {
	counts: Record<string, number>;
	dataset_fingerprint: string;
	strategy: string;
	seed: number;
	protocol: unknown;
};
type PredRow = {
	id: string;
	target: string | number;
	prediction: string | number;
	split?: string;
};
type Epoch = { epoch: number; train_loss: number; validation_loss: number };
function LossHistory({ trace, best }: { trace: Epoch[]; best: unknown }) {
	if (!trace.length) return null;
	const min = Math.min(
		0,
		...trace.map((r) => Math.min(r.train_loss, r.validation_loss)),
	);
	const max = trace.reduce(
		(v, r) => Math.max(v, r.train_loss, r.validation_loss),
		min,
	);
	const epochMax = trace.at(-1)?.epoch ?? 1;
	const points = (key: "train_loss" | "validation_loss") =>
		trace
			.map(
				(r) =>
					`${28 + (340 * (r.epoch - 1)) / Math.max(1, epochMax - 1)},${112 - (96 * (r[key] - min)) / (max - min || 1)}`,
			)
			.join(" ");
	return (
		<figure>
			<figcaption>
				Loss by epoch · train (solid), validation (dashed)
			</figcaption>
			<svg
				viewBox="0 0 392 136"
				className="loss-history"
				role="img"
				aria-label={`Training and validation loss over ${epochMax} epochs; selected epoch ${best ?? "not reported"}`}
			>
				<path d="M28 16V112H368" fill="none" stroke="var(--quiet)" />
				<polyline
					points={points("train_loss")}
					fill="none"
					stroke="var(--chalk)"
					strokeWidth="2"
				/>
				<polyline
					points={points("validation_loss")}
					fill="none"
					stroke="var(--accent-2)"
					strokeDasharray="4 3"
					strokeWidth="2"
				/>
				<text x="28" y="130">
					1
				</text>
				<text x="368" y="130" textAnchor="end">
					{epochMax}
				</text>
			</svg>
			<p className="quiet">
				Loss range {numberText(min)}–{numberText(max)} · selected epoch{" "}
				{String(best ?? "not reported")}
			</p>
		</figure>
	);
}
function Confusion({ rows }: { rows: PredRow[] }) {
	const labels = [
		...new Set(rows.flatMap((r) => [String(r.target), String(r.prediction)])),
	].sort();
	if (!labels.length) return null;
	return (
		<details>
			<summary>Confusion matrix</summary>
			<div className="table-scroll">
				<table className="record-table">
					<caption>
						Rows: observed · columns: predicted · cells: count and row
						percentage
					</caption>
					<thead>
						<tr>
							<th>Observed</th>
							{labels.map((l) => (
								<th key={l}>{l}</th>
							))}
						</tr>
					</thead>
					<tbody>
						{labels.map((l) => {
							const actual = rows.filter((r) => String(r.target) === l);
							return (
								<tr key={l}>
									<th>{l}</th>
									{labels.map((pred) => {
										const n = actual.filter(
											(r) => String(r.prediction) === pred,
										).length;
										const share = actual.length ? n / actual.length : 0;
										return (
											<td
												key={pred}
												style={{
													backgroundColor: `rgb(202 74 93 / ${share * 0.5})`,
												}}
											>
												{n}{" "}
												{actual.length ? `(${(share * 100).toFixed(0)}%)` : ""}
											</td>
										);
									})}
								</tr>
							);
						})}
					</tbody>
				</table>
			</div>
		</details>
	);
}
function Scatter({ rows }: { rows: PredRow[] }) {
	const values = rows
		.map((r) => ({ x: Number(r.target), y: Number(r.prediction), id: r.id }))
		.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
	if (!values.length) return null;
	const min = values.reduce((m, v) => Math.min(m, v.x, v.y), Infinity),
		max = values.reduce((m, v) => Math.max(m, v.x, v.y), -Infinity);
	const coord = (v: number) => 24 + ((v - min) / (max - min || 1)) * 212;
	return (
		<figure>
			<figcaption>
				Predicted versus observed · shared scale {numberText(min)}–
				{numberText(max)}
			</figcaption>
			<svg
				viewBox="0 0 260 260"
				className="scatter"
				role="img"
				aria-label="Predicted versus observed values with identity line"
			>
				<line
					x1="24"
					y1="236"
					x2="236"
					y2="24"
					stroke="var(--quiet)"
					strokeDasharray="4 4"
				/>
				{values.map((p) => (
					<circle
						key={p.id}
						cx={coord(p.x)}
						cy={260 - coord(p.y)}
						r="3"
						fill="var(--accent-2)"
					>
						<title>
							{p.id}: observed {p.x}; predicted {p.y}
						</title>
					</circle>
				))}
			</svg>
		</figure>
	);
}
export function ProbeTraining({
	project,
	dataset,
	rows,
	models,
	devices,
	job,
	submit,
	onUpdate,
	onReuse,
}: RunProps & { onReuse: (id: number) => void }) {
	const [model, setModel] = useState("");
	const [probeName, setProbeName] = useState("Custom probe");
	const [savedPath, setSavedPath] = useState("");
	const [architecture, setArchitecture] = useState("linear");
	const [task, setTask] = useState("classification");
	const [strategy, setStrategy] = useState("random");
	const [seed, setSeed] = useState("42");
	const [trainFraction, setTrainFraction] = useState("0.7");
	const [valFraction, setValFraction] = useState("0.15");
	const [threshold, setThreshold] = useState("0.8");
	const [epochs, setEpochs] = useState("50");
	const [rate, setRate] = useState("0.01");
	const [hidden, setHidden] = useState("32");
	const [device, setDevice] = useState("auto");
	const [preview, setPreview] = useState<Split | null>(null);
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	const id = dataset?.id;
	const labelled =
		rows.length > 0 && rows.every((r) => r.target != null && r.target !== "");
	const initializedDataset = useRef<number | undefined>(undefined);
	useEffect(() => {
		if (!rows.length || initializedDataset.current === id) return;
		initializedDataset.current = id;
		setPreview(null);
		if (rows.length) {
			const numeric = rows.every(
				(r) =>
					r.target !== null &&
					r.target !== "" &&
					Number.isFinite(Number(r.target)),
			);
			setTask(numeric ? "regression" : "classification");
			setStrategy(rows.every((r) => !!r.split) ? "predefined" : "random");
		}
	}, [rows, id]);
	const compatible = models.filter((m) => m.capabilities.includes("embed"));
	const selected =
		compatible.find((m) => m.id === model) ??
		compatible.find((m) => m.ready) ??
		compatible[0];
	const tooLong = selected
		? rows.some((r) => r.sequence.length > selected.max_length)
		: false;
	const split = {
		strategy,
		seed: Number(seed),
		train_fraction: Number(trainFraction),
		validation_fraction: Number(valFraction),
		...(strategy === "similarity"
			? { similarity_threshold: Number(threshold) }
			: {}),
	};
	const splitDisabled = !project || !dataset || !labelled || busy;
	const runDisabled =
		splitDisabled || !selected?.ready || tooLong || !!(job && running(job));
	async function checkSplit() {
		if (!project || !dataset) return;
		setBusy(true);
		setError("");
		setPreview(null);
		try {
			setPreview(
				await api<Split>("split", {
					body: { project_id: project.id, dataset_id: dataset.id, ...split },
				}),
			);
		} catch (e) {
			setError(errorText(e));
		} finally {
			setBusy(false);
		}
	}
	async function train(e: React.FormEvent) {
		e.preventDefault();
		if (!id || !selected || runDisabled) return;
		setError("");
		setBusy(true);
		try {
			await submit(
				"models.train_probe",
				{
					dataset_id: id,
					name: probeName.trim(),
					model: selected.id,
					task,
					architecture,
					split,
					epochs: Number(epochs),
					learning_rate: Number(rate),
					...(architecture === "mlp" ? { hidden_size: Number(hidden) } : {}),
				},
				device,
			);
		} catch (e) {
			setError(errorText(e));
		} finally {
			setBusy(false);
		}
	}
	const result = job?.result;
	const baseline = result?.baseline as
		| {
				predictor: string;
				value: unknown;
				metrics: Record<string, number | null>;
		  }
		| undefined;
	const metrics = (result?.metrics ?? {}) as Record<string, unknown>;
	const testRows = ((result?.predictions ?? []) as PredRow[]).filter(
		(r) => r.split == null || r.split === "test",
	);
	const splitResult = result?.split as Split | undefined;
	const artifacts =
		project?.experiments.flatMap((e) =>
			e.artifacts.filter((a) => a.kind === "probe"),
		) ?? [];
	async function exportProbe(artifactId: number) {
		if (!project) return;
		setError("");
		setSavedPath("");
		try {
			const weights = await api<Params>("probe", {
				projectId: project.id,
				artifactId,
			});
			setSavedPath(
				await invoke<string>("export_scientific_result", {
					format: "json",
					content: JSON.stringify(weights),
				}),
			);
		} catch (e) {
			setError(errorText(e));
		}
	}
	return (
		<div className="science-stack science-workbench">
			<h2>Train</h2>
			<div className="controls-column">
				<ScientificControls title="Train a frozen-backbone probe" job={job}>
					<form onSubmit={train}>
						<label>
							Predictor name
							<input
								required
								value={probeName}
								onChange={(e) => setProbeName(e.target.value)}
							/>
						</label>
						<p>
							{dataset
								? `${dataset.name} · ${rows.length} records`
								: "Choose a project and a labeled dataset in Projects."}
						</p>
						<div className="field-grid">
							<label>
								Frozen backbone
								<select
									value={selected?.id ?? ""}
									onChange={(e) => setModel(e.target.value)}
								>
									{compatible.map((m) => (
										<option key={m.id} value={m.id}>
											{m.id}
											{m.ready ? "" : " · not cached"}
										</option>
									))}
								</select>
							</label>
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
							<label>
								Task
								<select value={task} onChange={(e) => setTask(e.target.value)}>
									<option value="classification">Classification</option>
									<option value="regression">Regression</option>
								</select>
							</label>
							<label>
								Head type
								<select
									value={architecture}
									onChange={(e) => setArchitecture(e.target.value)}
								>
									<option value="linear">Linear</option>
									<option value="mlp">MLP</option>
								</select>
							</label>
						</div>
						<p className="quiet">
							Only the head is trained.
							{selected ? ` Backbone licence: ${selected.license}.` : ""}
						</p>
						{!selected?.ready && selected?.download_command && (
							<pre className="file-preview">{selected.download_command}</pre>
						)}
						<fieldset onChange={() => setPreview(null)}>
							<legend>Held-out split</legend>
							<div className="field-grid">
								<label>
									Split strategy
									<select
										value={strategy}
										onChange={(e) => setStrategy(e.target.value)}
									>
										<option value="random">Random</option>
										<option value="group" disabled={rows.some((r) => !r.group)}>
											Group-based
										</option>
										<option value="similarity">Similarity-aware</option>
										<option
											value="predefined"
											disabled={rows.some((r) => !r.split)}
										>
											Predefined column
										</option>
									</select>
								</label>
								<label>
									Split seed
									<input
										type="number"
										required
										value={seed}
										onChange={(e) => setSeed(e.target.value)}
									/>
								</label>
								{strategy !== "predefined" && (
									<>
										<label>
											Train fraction
											<input
												type="number"
												min={0.01}
												max={0.98}
												step={0.01}
												required
												value={trainFraction}
												onChange={(e) => setTrainFraction(e.target.value)}
											/>
										</label>
										<label>
											Validation fraction
											<input
												type="number"
												min={0.01}
												max={0.98}
												step={0.01}
												required
												value={valFraction}
												onChange={(e) => setValFraction(e.target.value)}
											/>
										</label>
									</>
								)}
								{strategy === "similarity" && (
									<label>
										Similarity threshold
										<input
											type="number"
											min={0}
											max={1}
											step={0.01}
											required
											value={threshold}
											onChange={(e) => setThreshold(e.target.value)}
										/>
									</label>
								)}
							</div>
							<button
								type="button"
								className="secondary"
								disabled={splitDisabled}
								onClick={checkSplit}
							>
								Preview split
							</button>
							{preview && (
								<output>
									{Object.entries(preview.counts)
										.map(([k, v]) => `${k}: ${v}`)
										.join(" · ")}
								</output>
							)}
						</fieldset>
						<details>
							<summary>Training parameters</summary>
							<div className="field-grid">
								<label>
									Epochs
									<input
										required
										type="number"
										min={1}
										value={epochs}
										onChange={(e) => setEpochs(e.target.value)}
									/>
								</label>
								<label>
									Learning rate
									<input
										required
										type="number"
										min={0.000001}
										step="any"
										value={rate}
										onChange={(e) => setRate(e.target.value)}
									/>
								</label>
								{architecture === "mlp" && (
									<label>
										Hidden width
										<input
											required
											type="number"
											min={1}
											value={hidden}
											onChange={(e) => setHidden(e.target.value)}
										/>
									</label>
								)}
							</div>
						</details>
						{dataset && !labelled && (
							<p className="error">
								Import a target column for every training record.
							</p>
						)}
						{tooLong && (
							<p className="error">
								A sequence exceeds the selected backbone's length limit.
							</p>
						)}
						<button
							type="submit"
							data-shortcut="run"
							title="Run job (⌘/Ctrl+Enter)"
							className="primary"
							disabled={runDisabled}
						>
							Train head
						</button>
						{error && (
							<p className="error" role="alert">
								{error}
							</p>
						)}
					</form>
				</ScientificControls>
			</div>
			<div className="outcomes-column">
				{job && (
					<div className="panel pad">
						<JobView job={job} onUpdate={onUpdate} />
					</div>
				)}
				{result && (
					<section className="panel pad">
						<h3>
							Held-out test metrics (n ={" "}
							{splitResult?.counts?.test ?? testRows.length})
						</h3>
						<dl className="metric-list">
							{Object.entries(metrics)
								.filter(([, v]) => typeof v === "number")
								.map(([k, v]) => (
									<div key={k}>
										<dt>{k.replaceAll("_", " ")}</dt>
										<dd title={String(v)}>{numberText(v as number)}</dd>
									</div>
								))}
						</dl>
						{baseline && (
							<details>
								<summary>Training-only baseline · {baseline.predictor}</summary>
								<p>Fixed prediction: {String(baseline.value)}</p>
								<dl>
									{Object.entries(baseline.metrics).map(([key, value]) => (
										<div key={key}>
											<dt>{key.replaceAll("_", " ")}</dt>
											<dd>{numberText(value)}</dd>
										</div>
									))}
								</dl>
							</details>
						)}
						{Array.isArray(result.history) && (
							<LossHistory
								trace={result.history as Epoch[]}
								best={result.best_epoch}
							/>
						)}
						{result.task === "regression" ? (
							<Scatter rows={testRows} />
						) : (
							<Confusion rows={testRows} />
						)}
						<p className="quiet identifier">
							{String(result.model ?? "")} · {String(result.architecture ?? "")}{" "}
							· {splitResult?.strategy} · seed {splitResult?.seed} ·{" "}
							{splitResult?.dataset_fingerprint}
						</p>
						{result.artifact_id != null && (
							<button
								type="button"
								className="secondary"
								onClick={() => onReuse(Number(result.artifact_id))}
							>
								Reload predictor with this head
							</button>
						)}
						{testRows.length > 0 && (
							<ExportResults
								key={job?.id}
								records={testRows as unknown as Params[]}
								selected={null}
								provenance={{
									job_id: job?.id,
									task: result.task,
									artifact_id: result.artifact_id,
									model: result.model,
									device: job?.device,
									split: result.split,
								}}
							/>
						)}
					</section>
				)}
				{artifacts.length > 0 && (
					<section className="panel pad">
						<h3>Saved project heads</h3>
						{savedPath && <output>Saved to {savedPath}</output>}
						{artifacts.map((a) => (
							<div className="artifact-row" key={a.id}>
								<strong>
									{a.name} · #{a.id}
								</strong>
								<code>{a.path}</code>
								<button type="button" onClick={() => exportProbe(a.id)}>
									Export saved head
								</button>
								<button type="button" onClick={() => onReuse(a.id)}>
									Use in Predict
								</button>
							</div>
						))}
					</section>
				)}
			</div>
		</div>
	);
}
