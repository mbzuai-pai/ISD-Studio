import { useCallback, useEffect, useId, useRef, useState } from "react";
import { AttentionMap } from "./AttentionMap";
import { JobView } from "./JobView";
import { sequenceError } from "./prediction";
import { ScientificControls } from "./ScientificControls";
import {
	api,
	type Device,
	errorText,
	type Job,
	numberText,
	type Row,
	running,
	type Submit,
} from "./science";

type Sae = {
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
type Concept = {
	id: string;
	name: string;
	definition: string;
	unit: string;
	source: string;
};
type Feature = { index: number; concepts: { id: string; name: string }[] };
type Evidence = {
	definition?: string;
	unit?: string;
	test_auroc?: number | null;
	concept: string;
	concept_id: string;
	metric: string;
	value: number | null;
	source: string;
	examples: {
		id: string;
		title: string;
		split: string;
		position: number;
		peak: number;
	}[];
};
type Inspection = {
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
type Catalog = {
	saes: Sae[];
	concepts: Concept[];
	catalog_setup_command?: string;
	methods: string[];
};
const ramp = ["#fed0d3", "#f79097", "#e26976", "#ca4a5d", "#ad3448", "#8c2b3b"];
function stageLabel(model: string, stage: number) {
	if (!model.includes("Beta")) return `Stage ${stage}`;
	if (stage === 0) return "0 · Prelude";
	if (stage === 6) return "6 · Coda";
	return `${stage} · Core pass ${stage}`;
}
function maximum(values: (number | null)[]) {
	return values.reduce<number>((m, v) => (v == null ? m : Math.max(v, m)), 0);
}
function trackColor(
	value: number | null | undefined,
	scale: number,
	missing: string,
) {
	if (value == null || !Number.isFinite(value)) return `url(#${missing})`;
	if (value === 0) return "var(--ink-3)";
	return ramp[Math.min(5, Math.max(0, Math.floor((6 * value) / (scale || 1))))];
}
function Tracks({
	data,
	cursor,
	onCursor,
}: {
	data: Inspection;
	cursor: number;
	onCursor: (n: number) => void;
}) {
	const pattern = useId().replaceAll(":", "");
	const n = data.positions.length;
	const frame = useRef<HTMLElement>(null);
	const [width, setWidth] = useState(560);
	useEffect(() => {
		if (!frame.current) return;
		const node = frame.current;
		const observer = new ResizeObserver(() => setWidth(node.clientWidth));
		observer.observe(node);
		return () => observer.disconnect();
	}, []);
	const left = 96;
	const cell = Math.max(1, width - left - 12) / Math.max(n, 1);
	const x = (i: number) => left + (i + 0.5) * cell;
	const selected = Math.max(0, data.positions.indexOf(cursor));
	const attention = data.attention[selected] ?? [];
	const activationMax = maximum(data.activations);
	const stageMax = data.stages.reduce(
		(m, s) => Math.max(m, maximum(s.values)),
		0,
	);
	const lookup = new Map(data.positions.map((p, i) => [p, i]));
	const height = 184 + 24 * data.stages.length;
	return (
		<figure className="track-figure" ref={frame}>
			<figcaption>Nucleotide tracks · 1-based positions</figcaption>
			<div className="track-scroll">
				<svg
					width={width}
					height={height}
					viewBox={`0 0 ${width} ${height}`}
					role="img"
					aria-label={`Feature ${data.feature} activation, attention from position ${cursor}, supplied base pairs and stage comparisons`}
					onKeyDown={(e) => {
						if (e.key === "ArrowRight")
							onCursor(data.positions[Math.min(n - 1, selected + 1)]);
						if (e.key === "ArrowLeft")
							onCursor(data.positions[Math.max(0, selected - 1)]);
					}}
					onClick={(e) => {
						const b = e.currentTarget.getBoundingClientRect();
						const i = Math.floor(
							(((e.clientX - b.left) * width) / b.width - left) / cell,
						);
						if (i >= 0 && i < n) onCursor(data.positions[i]);
					}}
				>
					<defs>
						<pattern
							id={pattern}
							width={4}
							height={4}
							patternUnits="userSpaceOnUse"
						>
							<path d="M0 4L4 0" stroke="var(--line-2)" />
						</pattern>
					</defs>
					{data.positions.map((p, i) => (
						<g key={p}>
							{(i === 0 || p % (cell < 1 ? 100 : cell < 3 ? 50 : 10) === 0) && (
								<text x={x(i)} y={13} textAnchor="middle">
									{p}
								</text>
							)}
							{cell >= 10 && (
								<text x={x(i)} y={36} textAnchor="middle">
									{data.sequence[i]}
								</text>
							)}
						</g>
					))}
					<text x="4" y="36">
						Sequence
					</text>
					<text x="4" y="65">
						SAE activation
					</text>
					<text x="4" y="104">
						Attention
					</text>
					<text x="4" y="155">
						Base pairs
					</text>
					{data.positions.map((p, i) => (
						<rect
							key={p}
							x={left + i * cell}
							y={51}
							width={cell}
							height={19}
							fill={trackColor(data.activations[i], activationMax, pattern)}
						>
							<title>
								{p}: {data.activations[i] ?? "No value"}
							</title>
						</rect>
					))}
					{data.positions.map((p, i) => {
						const v = attention[i];
						const h = v == null ? 18 : 32 * Math.min(1, Math.max(0, v));
						return (
							<rect
								key={p}
								x={left + i * cell}
								y={108 - h}
								width={Math.max(0.4, cell - 0.5)}
								height={h}
								fill={v == null ? `url(#${pattern})` : "var(--accent-2)"}
							>
								<title>
									{cursor} to {p}: {v ?? "No value"}
								</title>
							</rect>
						);
					})}
					<line
						x1={left}
						x2={width - 12}
						y1="108"
						y2="108"
						stroke="var(--line)"
					/>
					{data.base_pairs.map(([a, b]) => {
						const i = lookup.get(a),
							j = lookup.get(b);
						if (i == null || j == null) return null;
						const highlighted = a === cursor || b === cursor;
						return (
							<path
								key={`${a}-${b}`}
								d={`M${x(i)} 157Q${(x(i) + x(j)) / 2} ${157 - Math.min(74, Math.abs(j - i) * 3)} ${x(j)} 157`}
								fill="none"
								stroke={highlighted ? "var(--accent-2)" : "var(--quiet)"}
								strokeOpacity={highlighted ? 1 : 0.6}
							>
								<title>
									{a}–{b}
								</title>
							</path>
						);
					})}
					{data.stages.map((stage, si) => (
						<g key={stage.stage}>
							<text x="4" y={183 + 24 * si}>
								{stageLabel(data.model, stage.stage)}
							</text>
							{data.positions.map((p, i) => (
								<rect
									key={p}
									x={left + i * cell}
									y={170 + 24 * si}
									width={cell}
									height={17}
									fill={trackColor(stage.values[i], stageMax, pattern)}
								>
									<title>
										{p}: {stage.values[i] ?? "No value"}
									</title>
								</rect>
							))}
						</g>
					))}
					<line
						x1={x(selected)}
						x2={x(selected)}
						y1="18"
						y2={height - 5}
						stroke="var(--chalk)"
						strokeDasharray="3 3"
						pointerEvents="none"
					/>
				</svg>
			</div>
			<p className="quiet">
				Activation: 0–{numberText(activationMax)} on this sequence. Stage
				tracks: 0–{numberText(stageMax)} {data.stage_metric}, shared scale.
				Attention: 0–1. Hatched cells: no value.
			</p>
		</figure>
	);
}
function Inspector({
	data,
	concepts,
	resource,
}: {
	data: Inspection;
	concepts: Concept[];
	resource?: Sae;
}) {
	const [cursor, setCursor] = useState(data.positions[0] ?? 1);
	const [target, setTarget] = useState(data.positions[0] ?? 1);
	const i = data.positions.indexOf(cursor);
	const j = data.positions.indexOf(target);
	const evidenceComplete =
		data.evidence_complete ??
		resource?.evidence_complete ??
		(resource?.evidence_reports != null &&
			concepts.length > 0 &&
			resource.evidence_reports >= concepts.length);
	const partners = data.base_pairs
		.filter(([a, b]) => a === cursor || b === cursor)
		.map(([a, b]) => (a === cursor ? b : a));
	return (
		<section className="panel pad">
			<h3>
				Feature {data.feature} · {data.sae}
			</h3>
			<Tracks data={data} cursor={cursor} onCursor={setCursor} />
			<AttentionMap
				matrix={data.attention}
				positions={data.positions}
				pairs={data.base_pairs}
				pairSource={data.base_pair_source}
				from={cursor}
				to={target}
				onSelect={(a, b) => {
					setCursor(a);
					setTarget(b);
				}}
			/>
			<div className="field-grid">
				<label>
					Nucleotide cursor
					<input
						type="number"
						min={1}
						max={data.positions.length}
						value={cursor}
						onChange={(e) =>
							setCursor(
								Math.max(
									1,
									Math.min(data.positions.length, Number(e.target.value)),
								),
							)
						}
					/>
				</label>
				<label>
					Attention target
					<input
						type="number"
						min={1}
						max={data.positions.length}
						value={target}
						onChange={(e) =>
							setTarget(
								Math.max(
									1,
									Math.min(data.positions.length, Number(e.target.value)),
								),
							)
						}
					/>
				</label>
			</div>
			<dl className="metric-list">
				<div>
					<dt>Nucleotide {cursor}</dt>
					<dd>{data.sequence[i] ?? "—"}</dd>
				</div>
				<div>
					<dt>Activation</dt>
					<dd title={String(data.activations[i] ?? "")}>
						{numberText(data.activations[i])}
					</dd>
				</div>
				<div>
					<dt>
						Attention {cursor} → {target}
					</dt>
					<dd title={String(data.attention[i]?.[j] ?? "")}>
						{numberText(data.attention[i]?.[j])}
					</dd>
				</div>
				{data.stages.map((s) => (
					<div key={s.stage}>
						<dt>
							{stageLabel(data.model, s.stage)} · {data.stage_metric}
						</dt>
						<dd title={String(s.values[i] ?? "")}>{numberText(s.values[i])}</dd>
					</div>
				))}
			</dl>
			<p className="quiet">
				{data.base_pair_source
					? `Structure: ${data.base_pair_source}. Position ${cursor}: ${partners.length ? partners.join(", ") : "unpaired"}.`
					: "No base-pair annotation supplied. Attention weights describe attention, not base pairing."}
			</p>
			<p className="identifier quiet">
				{data.model} · {data.model_revision} · {data.sae_revision} · attention
				call {data.attention_layer}, head {data.attention_head}
				{data.backbone_dtype ? ` · backbone ${data.backbone_dtype}` : ""}
				{data.attention_normalization
					? ` · ${data.attention_normalization}`
					: ""}
			</p>
			<h3>Concept evidence</h3>
			{!evidenceComplete && (
				<div className="evidence">
					<p>
						Evidence is not fully cached. Run setup to resume the per-concept
						reports, then inspect this feature again.
					</p>
					{resource?.setup_command && (
						<pre className="file-preview">{resource.setup_command}</pre>
					)}
				</div>
			)}
			{!data.evidence.length && evidenceComplete && (
				<p>
					{data.evidence_complete === true
						? "No published association for this feature in the cached release."
						: "This saved result contains no concept association. Inspect it again after confirming the report cache."}
				</p>
			)}
			{data.evidence.map((e) => {
				const c = concepts.find((c) => c.id === e.concept_id);
				return (
					<article className="evidence" key={e.concept_id}>
						<h4>{c?.name ?? e.concept}</h4>
						{(c?.definition || e.definition) && (
							<p>{c?.definition || e.definition}</p>
						)}
						<p>
							{e.metric}:{" "}
							<strong title={String(e.value ?? "")}>
								{numberText(e.value)}
							</strong>
						</p>
						{e.test_auroc != null && (
							<p>Test AUROC: {numberText(e.test_auroc)}</p>
						)}
						<p className="identifier quiet">{e.source}</p>
						{e.examples?.length ? (
							<table className="record-table">
								<caption>Supporting examples from the release</caption>
								<thead>
									<tr>
										<th>Record</th>
										<th>Split</th>
										<th>Position</th>
										<th>Peak</th>
									</tr>
								</thead>
								<tbody>
									{e.examples.map((x) => (
										<tr key={`${x.id}-${x.position}-${x.split}`}>
											<th>
												<details>
													<summary>{x.id}</summary>
													<span>{x.title}</span>
												</details>
											</th>
											<td>{x.split}</td>
											<td>{x.position}</td>
											<td>{numberText(x.peak)}</td>
										</tr>
									))}
								</tbody>
							</table>
						) : (
							<p className="quiet">
								{evidenceComplete
									? "No supporting example reported."
									: "No supporting example is cached for this association."}
							</p>
						)}
					</article>
				);
			})}
		</section>
	);
}
export function Atlas({
	initialSequence,
	initialQuery,
	rows,
	devices,
	job,
	submit,
	onUpdate,
}: {
	initialSequence: string;
	initialQuery: string;
	rows: Row[];
	devices: Device[];
	job: Job | null;
	submit: Submit;
	onUpdate: (j: Job) => void;
}) {
	const [catalog, setCatalog] = useState<Catalog | null>(null);
	const [chosen, setChosen] = useState("");
	const [query, setQuery] = useState(initialQuery);
	const [offset, setOffset] = useState(0);
	const [features, setFeatures] = useState<Feature[]>([]);
	const [total, setTotal] = useState(0);
	const [feature, setFeature] = useState<number | null>(null);
	const [sequence, setSequence] = useState(initialSequence);
	const [structure, setStructure] = useState("");
	const [stages, setStages] = useState<number[]>([]);
	const [layer, setLayer] = useState(0);
	const [head, setHead] = useState(0);
	const [device, setDevice] = useState("auto");
	const [error, setError] = useState("");
	const [submitting, setSubmitting] = useState(false);

	const sae =
		catalog?.saes.find((s) => s.id === chosen) ??
		catalog?.saes.find((s) => s.ready) ??
		catalog?.saes[0];
	const incomplete =
		sae &&
		!(
			sae.evidence_complete ??
			(sae.evidence_reports != null &&
				!!catalog?.concepts.length &&
				sae.evidence_reports >= catalog.concepts.length)
		);
	const loadCatalog = useCallback(async () => {
		setError("");
		try {
			setCatalog(await api<Catalog>("atlas"));
		} catch (e) {
			setError(errorText(e));
		}
	}, []);
	useEffect(() => {
		void loadCatalog();
	}, [loadCatalog]);
	useEffect(() => {
		if (!sae) return;
		setStages([
			...new Set(
				[sae.stages.at(0), sae.stages.at(-1)].filter(
					(v): v is number => v != null,
				),
			),
		]);
		setLayer(0);
		setHead(0);
	}, [sae]);
	useEffect(() => {
		let current = true;
		setFeatures([]);
		setFeature(null);
		setTotal(0);
		if (!sae) return;
		const timer = setTimeout(() => {
			api<{ total: number; features: Feature[] }>("features", {
				query: { sae: sae.id, q: query, offset, limit: 12 },
			})
				.then((r) => {
					if (current) {
						setFeatures(r.features);
						setTotal(r.total);
						setFeature(r.features[0]?.index ?? null);
					}
				})
				.catch((e) => {
					if (current) setError(errorText(e));
				});
		}, 150);
		return () => {
			current = false;
			clearTimeout(timer);
		};
	}, [sae, query, offset]);
	const seq = sequence.replace(/\s/g, "").toUpperCase(),
		invalid = sequenceError(seq);
	async function run(e: React.FormEvent) {
		e.preventDefault();
		if (!sae || feature === null || !seq || invalid) return;
		setError("");
		setSubmitting(true);
		try {
			await submit(
				"atlas.inspect",
				{
					sae: sae.id,
					feature,
					sequence: seq,
					stages,
					attention_layer: layer,
					attention_head: head,
					...(structure.trim() ? { structure: structure.trim() } : {}),
				},
				device,
			);
		} catch (err) {
			setError(errorText(err));
		} finally {
			setSubmitting(false);
		}
	}
	return (
		<div className="science-stack science-workbench">
			<h2>Atlas</h2>
			<div className="controls-column">
				<ScientificControls title="Feature explorer" job={job}>
					<form onSubmit={run}>
						<div className="field-grid">
							<label>
								SAE release
								<select
									value={sae?.id ?? ""}
									onChange={(e) => {
										setChosen(e.target.value);
										setOffset(0);
									}}
								>
									{catalog?.saes.map((s) => (
										<option key={s.id} value={s.id}>
											{s.model} · {s.stage}
											{s.ready ? "" : " · setup required"}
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
						</div>
						{sae && (
							<p className="quiet identifier">
								{sae.id} · {sae.feature_count} features
								{sae.evidence_reports != null
									? ` · ${sae.evidence_reports} evidence reports cached`
									: ""}{" "}
								· Licence: {sae.license}
							</p>
						)}
						{sae && (!sae.ready || incomplete) && (
							<>
								<p>
									Install the optional SAE and its compatible backbone to
									inspect activations.
								</p>
								{incomplete && (
									<p>
										Evidence reports cached: {sae.evidence_reports ?? 0} /{" "}
										{sae.evidence_expected ??
											catalog?.concepts.length ??
											"unknown"}
										. Resume setup to fetch remaining reports.
									</p>
								)}
								<pre className="file-preview">{sae.setup_command}</pre>
							</>
						)}
						{catalog &&
							!catalog.concepts.length &&
							catalog.catalog_setup_command && (
								<pre className="file-preview">
									{catalog.catalog_setup_command}
								</pre>
							)}
						<button className="text-button" type="button" onClick={loadCatalog}>
							Refresh Atlas resources
						</button>
						<div className="field-grid">
							<label>
								Search features
								<input
									placeholder="Feature index or concept"
									value={query}
									onChange={(e) => {
										setQuery(e.target.value);
										setOffset(0);
									}}
								/>
							</label>
							<label>
								Feature
								<select
									value={feature ?? ""}
									onChange={(e) => setFeature(Number(e.target.value))}
								>
									{features.map((f) => (
										<option value={f.index} key={f.index}>
											#{f.index}
											{f.concepts.length
												? ` · ${f.concepts.map((c) => c.name).join(", ")}`
												: ""}
										</option>
									))}
								</select>
							</label>
						</div>
						<div className="row">
							<span>{total} matching features</span>
							<button
								type="button"
								disabled={!offset}
								onClick={() => setOffset(Math.max(0, offset - 12))}
							>
								Previous
							</button>
							<button
								type="button"
								disabled={offset + 12 >= total}
								onClick={() => setOffset(offset + 12)}
							>
								Next
							</button>
						</div>
						<label>
							Atlas RNA sequence
							<textarea
								value={sequence}
								onChange={(e) => setSequence(e.target.value)}
								rows={2}
								spellCheck={false}
							/>
						</label>
						<div className="row wrap">
							{initialSequence && (
								<button
									type="button"
									className="text-button"
									onClick={() => setSequence(initialSequence)}
								>
									Use current sequence
								</button>
							)}
							{rows.length > 0 && (
								<label>
									Use dataset record
									<select
										value=""
										onChange={(e) => {
											const row = rows.find((r) => r.id === e.target.value);
											if (row) setSequence(row.sequence);
										}}
									>
										<option value="">Choose record…</option>
										{rows.map((r) => (
											<option key={r.id}>{r.id}</option>
										))}
									</select>
								</label>
							)}
						</div>
						{invalid && (
							<p role="alert" className="error">
								{invalid}
							</p>
						)}
						<label>
							Known structure (optional dot-bracket)
							<input
								value={structure}
								onChange={(e) => setStructure(e.target.value)}
							/>
						</label>
						{sae && (
							<>
								<fieldset>
									<legend>Compare computational stages</legend>
									<div className="row wrap">
										{sae.stages.map((stage) => (
											<label className="check" key={stage}>
												<input
													type="checkbox"
													checked={stages.includes(stage)}
													onChange={(e) =>
														setStages(
															e.target.checked
																? [...stages, stage].sort((a, b) => a - b)
																: stages.filter((v) => v !== stage),
														)
													}
												/>
												{sae.model.includes("Beta")
													? stageLabel(sae.model, stage)
													: stage}
											</label>
										))}
									</div>
								</fieldset>
								<div className="field-grid">
									<label>
										Attention call (0-based)
										<input
											type="number"
											min={0}
											max={sae.attention_calls - 1}
											value={layer}
											onChange={(e) => setLayer(Number(e.target.value))}
										/>
									</label>
									<label>
										Attention head (0-based)
										<input
											type="number"
											min={0}
											max={sae.attention_heads - 1}
											value={head}
											onChange={(e) => setHead(Number(e.target.value))}
										/>
									</label>
								</div>
							</>
						)}
						<button
							type="submit"
							data-shortcut="run"
							title="Run job (⌘/Ctrl+Enter)"
							className="primary"
							disabled={
								!sae?.ready ||
								feature === null ||
								!seq ||
								!!invalid ||
								submitting ||
								!!(job && running(job))
							}
						>
							Inspect feature
						</button>
					</form>
				</ScientificControls>
			</div>
			<div className="outcomes-column">
				{error && (
					<p role="alert" className="error">
						{error}
					</p>
				)}
				{job && (
					<div className="panel pad">
						<JobView job={job} onUpdate={onUpdate} />
					</div>
				)}
				{job?.result && (
					<Inspector
						key={job.id}
						data={job.result as unknown as Inspection}
						concepts={catalog?.concepts ?? []}
						resource={catalog?.saes.find((s) => s.id === job.result?.sae)}
					/>
				)}
			</div>
		</div>
	);
}
