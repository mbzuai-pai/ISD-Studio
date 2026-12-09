import { FileText, Target } from "lucide-react";
import { type ReactNode, useEffect, useId, useState } from "react";
import {
	Button,
	Callout,
	CodeBlock,
	EmptyState,
	Field,
	Kbd,
	NativeSelect,
	PageHeader,
	RunStatus,
	Section,
	Textarea,
	Workbench,
} from "./components";
import { type HeadCatalog, ModelCatalog } from "./ModelCatalog";
import { PathText } from "./pages/predict/PathText";
import { PredictionResults } from "./pages/predict/PredictionResults";
import { declaredPrecision } from "./pages/predict/precision";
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
	recordsFailed = false,
}: {
	presetHead: number | null;
	catalog: HeadCatalog | null;
	onRefresh: () => void;
	onAtlas: (s: string) => void;
	/** The dataset's records could not be read (the shell shows the error, with Retry, above the page). */
	recordsFailed?: boolean;
} & RunProps) {
	const formId = useId();
	const [model, setModel] = useState("");
	const [workflows, setWorkflows] = useState<Workflow[]>([]);
	const [workflowsLoad, setWorkflowsLoad] = useState<
		"loading" | "ready" | { error: string }
	>("loading");
	const [choice, setChoice] = useState("");
	const [seed, setSeed] = useState("");
	const [device, setDevice] = useState("auto");
	// "" is the runtime's default for the device; only another choice is sent.
	const [precision, setPrecision] = useState("");
	const [variantText, setVariantText] = useState("");
	const [error, setError] = useState("");
	const [pending, setPending] = useState(false);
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
		setWorkflowsLoad("loading");
		if (!selectedModel) return;
		const modelId = selectedModel.id;
		api<{ workflows: Workflow[] }>("workflows", {
			query: seed ? { model: modelId, seed: Number(seed) } : { model: modelId },
		})
			.then((r) => {
				if (current) {
					setWorkflows(r.workflows);
					setWorkflowsLoad("ready");
				}
			})
			.catch((e) => {
				if (current)
					setWorkflowsLoad({ error: errorText(e) || "Unknown error" });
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
	// Offered only for a released head whose card declares bfloat16, which can run at bfloat16 or float32. Hidden
	// when the listing does not say (older runtimes) and for every other head, which runs at float32.
	const choosePrecision =
		!artifact && declaredPrecision(workflow) === "bfloat16";
	const chosenPrecision = choosePrecision ? precision : "";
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
	const [probeError, setProbeError] = useState("");
	const artifactId = artifact?.id;
	const projectId = project?.id;
	useEffect(() => {
		let active = true;
		setProbeModel(null);
		setProbeError("");
		if (artifactId === undefined || projectId === undefined) return;
		api<{ model: string }>("probe", { projectId, artifactId })
			.then((h) => {
				if (active) {
					setProbeModel(h.model);
					setModel(h.model);
				}
			})
			.catch((e) => {
				if (active) setProbeError(errorText(e) || "Unknown error");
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
	const emptyDataset = dataset?.record_count === 0;
	const workflowsError =
		typeof workflowsLoad === "object" ? workflowsLoad.error : "";
	// Why Run prediction is unavailable, in the order a person would fix it.
	const blocker = !project
		? "Open a project in Projects to run predictions."
		: !dataset
			? "Import a dataset in Projects to run predictions."
			: !rows.length
				? emptyDataset
					? `${dataset.name} has no records. Import another dataset in Projects.`
					: recordsFailed
						? "The records could not be loaded. Retry above."
						: "Loading records…"
				: !selectedModel
					? "No foundation model is available."
					: !selectedModel.ready
						? `Download ${selectedModel.id} to run predictions.`
						: incompatible > 0
							? `${incompatible} of ${rows.length} records are outside ${lengthRange(low, high)} nt.`
							: artifact && probeModel !== modelId
								? probeError
									? "The trained head could not be loaded."
									: probeModel
										? `This head was trained on ${probeModel}, which is not available.`
										: "Loading the trained head…"
								: !artifact && !workflow
									? workflowsError
										? "The workflows could not be loaded."
										: workflowsLoad === "ready"
											? `No released workflows for ${selectedModel.id}.`
											: "Loading workflows…"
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
						...(chosenPrecision ? { precision: chosenPrecision } : {}),
					},
					device,
				);
		} catch (err) {
			setError(errorText(err));
		} finally {
			setPending(false);
		}
	}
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
									: emptyDataset
										? "No records"
										: `${dataset.record_count.toLocaleString("en-US")} records · ${recordsFailed ? "could not be loaded" : "loading…"}`}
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
								setPrecision("");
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
								setPrecision("");
							}}
						>
							{/* Without workflows the select would show its first trained head as if it were chosen. */}
							{!artifact && !workflow && (
								<option value="" disabled>
									{workflowsError
										? "Workflows could not be loaded"
										: workflowsLoad === "ready"
											? "No released workflows"
											: "Loading workflows…"}
								</option>
							)}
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
					{choosePrecision && (
						<Field
							label="Precision"
							className="col-span-2"
							hint="The head card declares bfloat16. Default: bfloat16 on a GPU that supports it, otherwise float32."
						>
							<NativeSelect
								value={precision}
								onChange={(e) => setPrecision(e.target.value)}
							>
								<option value="">Default for this device</option>
								<option value="float32">float32</option>
								<option value="bfloat16">bfloat16</option>
							</NativeSelect>
						</Field>
					)}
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
			{workflowsError && (
				<Callout tone="danger" title="Workflows could not be loaded">
					{workflowsError}
				</Callout>
			)}
			{probeError && (
				<Callout tone="danger" title="The trained head could not be loaded">
					{probeError}
				</Callout>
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
							{chosenPrecision && ` at ${chosenPrecision}`}
						</>
					)
				}
			>
				{job && <RunStatus job={job} onUpdate={onUpdate} />}
				{job ? (
					<PredictionResults
						job={job}
						models={models}
						model={modelId}
						onAtlas={onAtlas}
					/>
				) : (
					<Section>
						<EmptyState
							icon={<Target />}
							title="No predictions yet"
							description={
								!dataset
									? "Import a dataset in Projects, then run a head over its records."
									: emptyDataset
										? `${dataset.name} has no records. Import another dataset in Projects.`
										: `Run a head over the ${dataset.record_count.toLocaleString("en-US")} records of ${dataset.name}. Each record’s prediction appears here.`
							}
						/>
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
