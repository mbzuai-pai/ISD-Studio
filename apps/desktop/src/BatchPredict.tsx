import { CircleSlash, FileText, Target } from "lucide-react";
import {
	type ReactNode,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	Button,
	Callout,
	CodeBlock,
	CollapsibleSection,
	DataTable,
	EmptyState,
	Field,
	Kbd,
	NativeSelect,
	PageHeader,
	RunStatus,
	Section,
	Skeleton,
	Textarea,
	Workbench,
} from "./components";
import { ExportResults } from "./ExportResults";
import { type HeadCatalog, ModelCatalog } from "./ModelCatalog";
import { kindOf, type OutputRecord } from "./pages/predict/outputs";
import { PathText } from "./pages/predict/PathText";
import { PropertyList, resultProperties } from "./pages/predict/PropertyList";
import { RecordInspector } from "./pages/predict/RecordInspector";
import { resultColumns } from "./pages/predict/resultColumns";
import { commandWrap } from "./pages/predict/styles";
import {
	type Artifact,
	api,
	type Dataset,
	type Detail,
	type Device,
	errorText,
	type Job,
	type Model,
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

function lengthRange(low: number, high: number) {
	return low === high
		? high.toLocaleString("en-US")
		: `${low.toLocaleString("en-US")}–${high.toLocaleString("en-US")}`;
}

/** A labelled group of the configuration column. */
function Group({ title, children }: { title: string; children: ReactNode }) {
	return (
		<fieldset className="m-0 grid min-w-0 gap-3 border-0 border-line border-t p-0 pt-4 first:border-t-0 first:pt-0">
			{/* A floated legend is laid out as an ordinary grid item, not cut into the fieldset's border. */}
			<legend className="eyebrow float-left w-full p-0">{title}</legend>
			{children}
		</fieldset>
	);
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
	const formId = useId();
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
	const outside = (w: { min_length: number; max_length: number }) =>
		rows.filter(
			(r) =>
				r.sequence.length < w.min_length || r.sequence.length > w.max_length,
		).length;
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
	const busy = !!(job && running(job));
	const hasSeeds = (workflow?.available_seeds?.length ?? 0) > 0;
	// Why Run prediction is unavailable, in the order a person would fix it.
	const blocker = !project
		? "Open a project in Projects to run predictions."
		: !dataset
			? "Import a dataset in Projects to run predictions."
			: !rows.length
				? "Loading records…"
				: !selectedModel
					? "No foundation model is available."
					: !selectedModel.ready
						? `Download ${selectedModel.id} to run predictions.`
						: incompatible > 0
							? `${incompatible} of ${rows.length} records are outside ${lengthRange(low, high)} nt.`
							: artifact && probeModel !== modelId
								? "Loading the trained head…"
								: !artifact && !workflow
									? "Loading workflows…"
									: !artifact && !workflow?.ready
										? workflow?.reason || "Set up this head to run predictions."
										: busy
											? "A prediction is running. Cancel it to start another."
											: null;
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
	const output = useMemo(() => {
		const reported = (result?.records ??
			result?.predictions ??
			[]) as OutputRecord[];
		const inputRecords = (job?.parameters?.records ?? []) as {
			id: string;
			sequence: string;
		}[];
		const seqById = new Map(inputRecords.map((r) => [r.id, r.sequence]));
		return reported.map((r) =>
			r.sequence == null && seqById.has(String(r.id))
				? { ...r, sequence: seqById.get(String(r.id)) }
				: r,
		);
	}, [result, job?.parameters]);
	const selected = output.find((x) => String(x.id) === selectedId) ?? output[0];
	const kind = kindOf(output[0]);
	const results = useRef<HTMLDivElement>(null);
	const keyed = useRef(false);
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
					keyed.current = true;
					setSelectedId(String(next.id));
				}
			}
		}
		window.addEventListener("keydown", selectRow);
		return () => window.removeEventListener("keydown", selectRow);
	}, [output, selected]);
	const selectedKey = selected ? String(selected.id) : null;
	useEffect(() => {
		// Keep a row chosen with j / k in view inside the scrolling table.
		if (!keyed.current || !selectedKey) return;
		keyed.current = false;
		results.current
			?.querySelector('tr[aria-selected="true"]')
			?.scrollIntoView({ block: "nearest" });
	}, [selectedKey]);
	const provenance = result
		? Object.fromEntries(
				Object.entries(result).filter(
					([key]) => !["records", "predictions"].includes(key),
				),
			)
		: {};
	const predictModels = models.filter((m) =>
		m.capabilities.includes("predict"),
	);
	// A loop, not Math.min(...lengths): large datasets overflow the argument limit.
	const lengths = rows.reduce(
		(range, r) => ({
			min: Math.min(range.min, r.sequence.length),
			max: Math.max(range.max, r.sequence.length),
		}),
		{ min: Number.POSITIVE_INFINITY, max: 0 },
	);
	const source =
		job?.operation === "models.apply_probe"
			? `Trained head #${String(result?.artifact_id ?? "")}`
			: (workflowNames[String(result?.workflow)] ??
				String(result?.workflow ?? "Released head"));
	const deviceName =
		device === "auto"
			? "the best available device"
			: (devices.find((d) => d.id === device)?.name ?? device);

	const config = (
		<form id={formId} onSubmit={run} className="@container/setup grid gap-4">
			<Group title="Data in use">
				{dataset ? (
					<div className="flex min-w-0 items-center gap-3 rounded-lg border border-line bg-ink-3/40 px-3 py-2.5">
						<FileText aria-hidden className="size-4 shrink-0 text-quiet" />
						<div className="min-w-0 flex-1">
							<p className="truncate text-sm text-chalk" title={dataset.name}>
								{dataset.name}
							</p>
							<p className="text-xs tabular-nums text-quiet">
								{rows.length
									? `${rows.length.toLocaleString("en-US")} records · ${lengthRange(lengths.min, lengths.max)} nt`
									: `${dataset.record_count.toLocaleString("en-US")} records · loading…`}
							</p>
						</div>
					</div>
				) : (
					<Callout>Choose a project and import a dataset in Projects.</Callout>
				)}
			</Group>
			<Group title="Model">
				<div className="grid gap-4 @lg/setup:grid-cols-2">
					<Field
						label="Foundation model"
						hint={
							selectedModel &&
							`${artifact ? "Set by the trained head · " : ""}Licence ${selectedModel.license}`
						}
					>
						<NativeSelect
							disabled={!!artifact}
							value={modelId ?? ""}
							onChange={(e) => {
								setModel(e.target.value);
								setChoice("");
								setSeed("");
							}}
						>
							{predictModels.map((m) => (
								<option key={m.id} value={m.id}>
									{m.id}
									{m.ready ? "" : " · not cached"}
								</option>
							))}
						</NativeSelect>
					</Field>
					<Field
						label="Workflow / head"
						hint={`Allowed length ${lengthRange(low, high)} nt`}
						error={
							incompatible > 0
								? `${incompatible} of ${rows.length} records fall outside this range.`
								: undefined
						}
					>
						<NativeSelect
							value={artifact ? choice : (workflow?.id ?? "")}
							onChange={(e) => {
								setChoice(e.target.value);
								setSeed("");
							}}
						>
							<optgroup label="Released workflows">
								{workflows.map((w) => (
									<option key={w.id} value={w.id}>
										{workflowNames[w.id] ?? w.id}
										{!w.ready
											? " · setup required"
											: rows.length && outside(w) > 0
												? ` · ${lengthRange(w.min_length, w.max_length)} nt only`
												: ""}
									</option>
								))}
							</optgroup>
							{saved.length > 0 && (
								<optgroup label="Trained in this project">
									{saved.map((a) => (
										<option key={a.id} value={`probe:${a.id}`}>
											{a.name} · #{a.id}
										</option>
									))}
								</optgroup>
							)}
						</NativeSelect>
					</Field>
				</div>
				<div className="grid grid-cols-2 gap-4">
					{hasSeeds && (
						<Field label="Head seed">
							<NativeSelect
								value={seed || String(workflow?.seed ?? "")}
								onChange={(e) => setSeed(e.target.value)}
							>
								{workflow?.available_seeds.map((v) => (
									<option key={v}>{v}</option>
								))}
							</NativeSelect>
						</Field>
					)}
					<Field label="Device" className={hasSeeds ? undefined : "col-span-2"}>
						<NativeSelect
							value={device}
							onChange={(e) => setDevice(e.target.value)}
						>
							<option value="auto">Automatic</option>
							{devices.map((d) => (
								<option key={d.id} value={d.id}>
									{d.name}
								</option>
							))}
						</NativeSelect>
					</Field>
				</div>
				{(workflow || artifact) && (
					<div className="relative rounded-md bg-ink-3/50 px-3 py-2.5 text-xs text-quiet">
						{artifact ? (
							<p className="grid gap-0.5">
								<span>
									Trained head<span className="sr-only">: </span>
								</span>
								<span className="text-chalk [overflow-wrap:anywhere]">
									{artifact.name}{" "}
									<span className="font-mono text-quiet">{artifact.path}</span>
								</span>
							</p>
						) : workflow?.head_path ? (
							<p className="grid gap-0.5">
								<span>
									Head<span className="sr-only">: </span>
								</span>
								<span className="font-mono text-chalk">
									<PathText path={workflow.head_path} />
								</span>
							</p>
						) : (
							<p className="pr-16">
								No head: the foundation model scores each variant itself, from
								its masked-nucleotide predictions.
							</p>
						)}
						{!artifact && workflow?.depth != null && (
							<span className="absolute top-2.5 right-3">
								depth {workflow.depth}
							</span>
						)}
					</div>
				)}
				{!selectedModel?.ready && selectedModel?.download_command && (
					<CodeBlock
						label={`Download ${selectedModel.id} · run in your terminal`}
						code={selectedModel.download_command}
						className={commandWrap}
					/>
				)}
				{workflow && !workflow.ready && workflow.setup_command && (
					<CodeBlock
						label="Set up this head · run in your terminal"
						code={workflow.setup_command}
						className={commandWrap}
					/>
				)}
			</Group>
			{workflow?.id === "mutation_effect" && (
				<Group title="Variants">
					<Field
						label="Observed variants (record ID, position, ref, alt)"
						hint="One variant per line, for example first,2,C,U. Every record needs at least one."
					>
						<Textarea
							mono
							rows={3}
							spellCheck={false}
							value={variantText}
							onChange={(e) => setVariantText(e.target.value)}
						/>
					</Field>
				</Group>
			)}
			{error && <Callout tone="danger">{error}</Callout>}
		</form>
	);

	return (
		<>
			<PageHeader
				eyebrow="Models"
				title="Predict"
				description="Run a released head, or one trained in this project, over every record of the dataset in use."
			/>
			<Workbench
				configTitle="Prediction setup"
				configDescription="One head over every record in the dataset."
				config={config}
				action={
					<Button
						variant="primary"
						type="submit"
						form={formId}
						data-shortcut="run"
						loading={pending}
						disabled={disabled || busy}
					>
						Run prediction
					</Button>
				}
				actionNote={
					blocker ?? (
						<>
							<Kbd mod>↵</Kbd> runs {rows.length.toLocaleString("en-US")}{" "}
							records on {deviceName}
						</>
					)
				}
			>
				{job && <RunStatus job={job} onUpdate={onUpdate} />}
				{job && output.length > 0 ? (
					<Section
						title="Prediction results"
						description={`${output.length.toLocaleString("en-US")} records · ${source} · ${String(result?.model ?? modelId ?? "")}`}
						actions={
							<ExportResults
								key={job.id}
								records={output}
								selected={selectedKey}
								provenance={{
									...provenance,
									job_id: job.id,
									device: job.device,
									project_id: job.project_id,
									backbone_license:
										models.find(
											(m) =>
												m.id === result?.model || m.source === result?.model,
										)?.license ?? "See provider terms",
								}}
							/>
						}
						flush
					>
						<div
							ref={results}
							className="@container/results border-line border-t"
						>
							<div className="grid [--results-height:360px] min-[1200px]:@[44rem]/results:grid-cols-[minmax(0,1fr)_320px] min-[1200px]:@[44rem]/results:[--results-height:600px]">
								<DataTable
									aria-label="Prediction results"
									columns={resultColumns(kind, output)}
									rows={output}
									rowKey={(r) => String(r.id)}
									selectedKey={selectedKey}
									onRowClick={(r) => setSelectedId(String(r.id))}
									maxHeight="var(--results-height)"
									className="min-w-0"
									footer={
										<>
											<span className="tabular-nums">
												{output.length.toLocaleString("en-US")} records
											</span>
											<span className="flex items-center gap-1">
												<Kbd>J</Kbd>
												<Kbd>K</Kbd>
												<span className="ml-1">next and previous record</span>
											</span>
										</>
									}
								/>
								{selected && (
									<div className="min-w-0 border-line border-t min-[1200px]:@[44rem]/results:border-t-0 min-[1200px]:@[44rem]/results:border-l">
										<RecordInspector
											key={String(selected.id)}
											record={selected}
											kind={kind}
											onAtlas={onAtlas}
										/>
									</div>
								)}
							</div>
							<CollapsibleSection
								bare
								defaultOpen={false}
								title="Provenance"
								className="border-line border-t px-4 py-2"
							>
								<PropertyList
									items={[
										{ label: "Job", value: `#${job.id}` },
										...resultProperties(provenance),
										{ label: "Device", value: job.device, mono: true },
									]}
								/>
							</CollapsibleSection>
						</div>
					</Section>
				) : job && running(job) ? (
					<Section
						title="Prediction results"
						description="Each record’s prediction appears here when the job finishes."
					>
						<div className="grid gap-2" aria-busy="true">
							{[0, 1, 2, 3, 4, 5].map((i) => (
								<Skeleton key={i} className="h-7" />
							))}
						</div>
					</Section>
				) : (
					<Section>
						{job ? (
							<EmptyState
								icon={<CircleSlash />}
								title={
									job.status === "cancelled"
										? "Run cancelled"
										: job.status === "failed"
											? "No results from this run"
											: "No records returned"
								}
								description={
									job.status === "failed"
										? "The error is shown above. Adjust the setup and run again."
										: "Nothing was kept. Run again when the setup is ready."
								}
							/>
						) : (
							<EmptyState
								icon={<Target />}
								title="No predictions yet"
								description={
									dataset
										? `Run a head over the ${rows.length.toLocaleString("en-US")} records of ${dataset.name}. Each record’s prediction appears here.`
										: "Import a dataset in Projects, then run a head over its records."
								}
							/>
						)}
					</Section>
				)}
				{selectedModel && (
					<ModelCatalog
						models={models}
						model={selectedModel}
						catalog={catalog}
						onRefresh={onRefresh}
					/>
				)}
			</Workbench>
		</>
	);
}
