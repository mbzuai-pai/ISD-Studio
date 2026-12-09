import { invoke } from "@tauri-apps/api/core";
import {
	ArrowUpRight,
	Ban,
	Check,
	CircleX,
	Database,
	GraduationCap,
	LoaderCircle,
} from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import type { RunProps } from "@/BatchPredict";
import {
	Badge,
	Button,
	Callout,
	CodeBlock,
	CollapsibleSection,
	DataTable,
	type DataTableColumn,
	EmptyState,
	Field,
	Input,
	Kbd,
	Metric,
	MetricGroup,
	NativeSelect,
	PageHeader,
	RunStatus,
	Section,
	Workbench,
} from "@/components";
import { ExportResults } from "@/ExportResults";
import { cn } from "@/lib/utils";
import {
	type Artifact,
	api,
	errorText,
	type Job,
	numberText,
	type Params,
	running,
} from "@/science";
import { ConfusionMatrix, type PredRow } from "./ConfusionMatrix";
import { type Epoch, LossChart } from "./LossChart";
import { ObservedPredicted } from "./ObservedPredicted";
import { type Split, SplitPreview } from "./SplitPreview";

type Baseline = {
	predictor: string;
	value: unknown;
	metrics: Record<string, number | null>;
};
type Problem = { at: "split" | "train" | "export"; text: string };

const hasTarget = (r: { target?: unknown }) =>
	r.target != null && r.target !== "";

/** A labelled group of the configuration column. */
function Group({
	title,
	divider = "always",
	onChange,
	className,
	children,
}: {
	title: string;
	/** Hairline above the group: always, never, or only while the groups are in one column. */
	divider?: "always" | "never" | "stacked";
	onChange?: () => void;
	className?: string;
	children: ReactNode;
}) {
	const id = useId();
	return (
		<fieldset
			aria-labelledby={id}
			onChange={onChange}
			className={cn(
				"grid min-w-0 gap-3",
				divider !== "never" && "border-t border-line pt-3.5",
				divider === "stacked" &&
					"@[40rem]/config:border-t-0 @[40rem]/config:pt-0",
				className,
			)}
		>
			<h4 id={id} className="eyebrow">
				{title}
			</h4>
			{children}
		</fieldset>
	);
}

/** What happened to the latest run when it has no results to show. */
function RunOutcome({ job }: { job: Job | null }) {
	if (!job)
		return (
			<EmptyState
				icon={<GraduationCap />}
				title="No training run yet"
				description="Preview the held-out split, then train a head. Test metrics, the loss by epoch and the confusion matrix appear here."
			/>
		);
	if (running(job))
		return (
			<EmptyState
				icon={
					<LoaderCircle className="animate-spin motion-reduce:animate-none" />
				}
				title={
					job.status === "queued" ? "Waiting to start" : "Training the head"
				}
				description={`Held-out test metrics, the loss by epoch and the confusion matrix appear when job #${job.id} finishes. It keeps running if you leave this page.`}
			/>
		);
	if (job.status === "failed")
		return (
			<EmptyState
				icon={<CircleX />}
				title="No head was saved"
				description={`Job #${job.id} stopped before it finished. Your setup is unchanged: adjust it and train again.`}
			/>
		);
	if (job.status === "cancelled")
		return (
			<EmptyState
				icon={<Ban />}
				title="Training was stopped"
				description={`Job #${job.id} was cancelled before a head was saved. Train again when you are ready.`}
			/>
		);
	return (
		<EmptyState
			icon={<GraduationCap />}
			title="This run returned no results"
			description={`Job #${job.id} finished without metrics. Train again to produce a head.`}
		/>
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
	const formId = useId();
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
	const [error, setError] = useState<Problem | null>(null);
	const [pending, setPending] = useState<"split" | "train" | null>(null);
	const busy = pending !== null;
	const id = dataset?.id;
	const missing = rows.filter((r) => !hasTarget(r)).length;
	const labelled = rows.length > 0 && missing === 0;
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
	const longest = rows.reduce((n, r) => Math.max(n, r.sequence.length), 0);
	const tooLong = selected ? longest > selected.max_length : false;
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
		setPending("split");
		setError(null);
		setPreview(null);
		try {
			setPreview(
				await api<Split>("split", {
					body: { project_id: project.id, dataset_id: dataset.id, ...split },
				}),
			);
		} catch (e) {
			setError({ at: "split", text: errorText(e) });
		} finally {
			setPending(null);
		}
	}
	async function train(e: React.FormEvent) {
		e.preventDefault();
		if (!id || !selected || runDisabled) return;
		setError(null);
		setPending("train");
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
			setError({ at: "train", text: errorText(e) });
		} finally {
			setPending(null);
		}
	}
	const result = job?.result;
	const baseline = result?.baseline as Baseline | undefined;
	const metrics = (result?.metrics ?? {}) as Record<string, unknown>;
	const testRows = ((result?.predictions ?? []) as PredRow[]).filter(
		(r) => r.split == null || r.split === "test",
	);
	const splitResult = result?.split as Split | undefined;
	const history = Array.isArray(result?.history)
		? (result.history as Epoch[])
		: [];
	const artifacts =
		project?.experiments.flatMap((e) =>
			e.artifacts.filter((a) => a.kind === "probe"),
		) ?? [];
	async function exportProbe(artifactId: number) {
		if (!project) return;
		setError(null);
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
			setError({ at: "export", text: errorText(e) });
		}
	}

	const targets = rows.filter(hasTarget);
	const numericTargets = targets.every((r) =>
		Number.isFinite(Number(r.target)),
	);
	const targetValues = numericTargets
		? targets.map((r) => Number(r.target))
		: [];
	const classCount = new Set(targets.map((r) => String(r.target))).size;
	const targetSummary =
		task === "regression" && numericTargets && targetValues.length
			? `numeric, ${numberText(Math.min(...targetValues))} to ${numberText(Math.max(...targetValues))}`
			: `${classCount} ${classCount === 1 ? "class" : "classes"}`;
	const disabledReason = !project
		? "Open a project to train a head."
		: !dataset
			? "Choose a labelled dataset to train on."
			: !rows.length
				? "Loading the dataset's records…"
				: !labelled
					? "Every record needs a target value."
					: !selected
						? "No installed backbone can embed sequences."
						: !selected.ready
							? "Fetch the backbone weights first."
							: tooLong
								? "A record is longer than this backbone accepts."
								: job && running(job)
									? `Job #${job.id} is still running.`
									: null;

	const metricEntries = Object.entries(metrics).filter(
		(entry): entry is [string, number] => typeof entry[1] === "number",
	);
	const baselineName = String(baseline?.predictor ?? "baseline");
	const baselineLabel = baselineName.replace(/^training\s+/i, "");
	const baselineValue =
		typeof baseline?.value === "number"
			? numberText(baseline.value)
			: `“${String(baseline?.value ?? "")}”`;
	const testCount = splitResult?.counts?.test ?? testRows.length;
	const provenance = {
		model: result?.model != null ? String(result.model) : "",
		architecture:
			result?.architecture != null ? String(result.architecture) : "",
	};

	const headColumns: DataTableColumn<Artifact>[] = [
		{
			key: "name",
			header: "Name",
			cell: (a) => (
				<span className="flex min-w-0 items-center gap-2">
					<span className="truncate font-medium text-chalk" title={a.name}>
						{a.name}
					</span>
					{result?.artifact_id != null &&
						Number(result.artifact_id) === a.id && (
							<Badge variant="brand">This run</Badge>
						)}
				</span>
			),
			className: "max-w-0 w-[38%]",
		},
		{
			key: "id",
			header: "ID",
			width: "72px",
			mono: true,
			cell: (a) => <span className="text-quiet">#{a.id}</span>,
		},
		{
			key: "path",
			header: "File",
			mono: true,
			cell: (a) => (
				<span className="block truncate text-quiet" title={a.path}>
					{a.path}
				</span>
			),
			className: "max-w-0",
		},
	];

	return (
		<>
			<PageHeader
				eyebrow="Models"
				title="Train"
				description="Fit a small head on a frozen backbone's embeddings and score it on held-out data."
			/>
			<Workbench
				configTitle="Training setup"
				config={
					<form
						id={formId}
						onSubmit={train}
						className="@container/config grid min-w-0 gap-4"
					>
						<div className="grid min-w-0 gap-3.5 @[40rem]/config:grid-cols-2 @[40rem]/config:items-start @[40rem]/config:gap-x-8 @[40rem]/config:gap-y-5">
							<Group
								title="Predictor"
								divider="never"
								className="@[40rem]/config:col-start-1 @[40rem]/config:row-span-2 @[40rem]/config:row-start-1"
							>
								<Field label="Predictor name" required>
									<Input
										required
										value={probeName}
										onChange={(e) => setProbeName(e.target.value)}
									/>
								</Field>
								<div className="grid grid-cols-2 gap-3">
									<Field
										label="Frozen backbone"
										error={
											tooLong && selected
												? `The longest record is ${longest} nt; this backbone accepts ${selected.max_length}.`
												: undefined
										}
									>
										<NativeSelect
											value={selected?.id ?? ""}
											onChange={(e) => setModel(e.target.value)}
										>
											{compatible.map((m) => (
												<option key={m.id} value={m.id}>
													{m.id}
													{m.ready ? "" : " · not cached"}
												</option>
											))}
										</NativeSelect>
									</Field>
									<Field label="Device">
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
									<Field label="Task">
										<NativeSelect
											value={task}
											onChange={(e) => setTask(e.target.value)}
										>
											<option value="classification">Classification</option>
											<option value="regression">Regression</option>
										</NativeSelect>
									</Field>
									<Field label="Head type">
										<NativeSelect
											value={architecture}
											onChange={(e) => setArchitecture(e.target.value)}
										>
											<option value="linear">Linear</option>
											<option value="mlp">MLP</option>
										</NativeSelect>
									</Field>
								</div>
								<p className="text-xs text-quiet">
									Only the head is trained
									{selected && (
										<>
											{" "}
											· backbone licence{" "}
											<span className="whitespace-nowrap text-chalk">
												{selected.license}
											</span>
										</>
									)}
								</p>
								{!selected?.ready && selected?.download_command && (
									<CodeBlock
										label="Not on this computer yet. Fetch the weights with:"
										code={selected.download_command}
										copyLabel="Copy download command"
									/>
								)}
							</Group>

							<Group
								title="Data and held-out split"
								divider="stacked"
								onChange={() => setPreview(null)}
								className="@[40rem]/config:col-start-2 @[40rem]/config:row-start-1"
							>
								{dataset ? (
									<div className="grid gap-1 rounded-lg border border-line bg-ink-3/40 px-3 py-2">
										<p className="flex min-w-0 items-center gap-2 text-sm">
											<Database
												aria-hidden
												className="size-4 shrink-0 text-quiet"
											/>
											<span
												className="truncate font-medium text-chalk"
												title={dataset.name}
											>
												{dataset.name}
											</span>
											<span className="ml-auto shrink-0 text-xs tabular-nums text-quiet">
												{rows.length} records
											</span>
										</p>
										{labelled && (
											<p className="flex items-center gap-2 text-xs text-quiet">
												<Check
													aria-hidden
													className="size-3.5 shrink-0 text-success"
												/>
												<span>
													Target column ·{" "}
													<span className="text-chalk">{targetSummary}</span>
												</span>
											</p>
										)}
									</div>
								) : (
									<Callout tone="info" title="No dataset in use">
										{project
											? "Choose a labelled dataset in the top bar, or import one in Projects."
											: "Choose a project and a labelled dataset in Projects."}
									</Callout>
								)}
								{dataset && rows.length > 0 && !labelled && (
									<Callout
										tone="warning"
										title="Training needs a target column"
									>
										{missing === rows.length
											? "This dataset has no target values. Import a file with a target column for every record in Projects."
											: `${missing} of ${rows.length} records have no target value. Every training record needs one: complete the file and import it again in Projects.`}
									</Callout>
								)}
								<div className="grid grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)] gap-3">
									<Field label="Split strategy">
										<NativeSelect
											value={strategy}
											onChange={(e) => setStrategy(e.target.value)}
										>
											<option value="random">Random</option>
											<option
												value="group"
												disabled={rows.some((r) => !r.group)}
											>
												Group-based
											</option>
											<option value="similarity">Similarity-aware</option>
											<option
												value="predefined"
												disabled={rows.some((r) => !r.split)}
											>
												Predefined column
											</option>
										</NativeSelect>
									</Field>
									<Field label="Split seed">
										<Input
											type="number"
											required
											value={seed}
											onChange={(e) => setSeed(e.target.value)}
										/>
									</Field>
									{strategy !== "predefined" && (
										<>
											<Field label="Train fraction">
												<Input
													type="number"
													min={0.01}
													max={0.98}
													step={0.01}
													required
													value={trainFraction}
													onChange={(e) => setTrainFraction(e.target.value)}
												/>
											</Field>
											<Field label="Validation fraction">
												<Input
													type="number"
													min={0.01}
													max={0.98}
													step={0.01}
													required
													value={valFraction}
													onChange={(e) => setValFraction(e.target.value)}
												/>
											</Field>
										</>
									)}
									{strategy === "similarity" && (
										<Field label="Similarity threshold">
											<Input
												type="number"
												min={0}
												max={1}
												step={0.01}
												required
												value={threshold}
												onChange={(e) => setThreshold(e.target.value)}
											/>
										</Field>
									)}
								</div>
								<div className="flex flex-wrap items-center gap-x-3 gap-y-1">
									<Button
										size="sm"
										disabled={splitDisabled}
										loading={pending === "split"}
										onClick={checkSplit}
									>
										Preview split
									</Button>
									{!preview && (
										<span className="text-xs text-quiet">
											Check the partitions before training.
										</span>
									)}
								</div>
								{preview && <SplitPreview split={preview} />}
								{error?.at === "split" && (
									<Callout tone="danger" title="Could not preview the split">
										{error.text}
									</Callout>
								)}
							</Group>

							<CollapsibleSection
								bare
								level={4}
								defaultOpen={false}
								title="Training parameters"
								description={`${epochs || "—"} epochs · learning rate ${rate || "—"}${architecture === "mlp" ? ` · hidden width ${hidden || "—"}` : ""}`}
								className="self-start border-t border-line pt-2.5 @[40rem]/config:col-start-2 @[40rem]/config:row-start-2"
							>
								<div className="grid grid-cols-2 gap-3 pt-1">
									<Field label="Epochs">
										<Input
											required
											type="number"
											min={1}
											value={epochs}
											onChange={(e) => setEpochs(e.target.value)}
										/>
									</Field>
									<Field label="Learning rate">
										<Input
											required
											type="number"
											min={0.000001}
											step="any"
											value={rate}
											onChange={(e) => setRate(e.target.value)}
										/>
									</Field>
									{architecture === "mlp" && (
										<Field label="Hidden width">
											<Input
												required
												type="number"
												min={1}
												value={hidden}
												onChange={(e) => setHidden(e.target.value)}
											/>
										</Field>
									)}
								</div>
							</CollapsibleSection>
						</div>
						{error?.at === "train" && (
							<Callout tone="danger" title="Could not start training">
								{error.text}
							</Callout>
						)}
					</form>
				}
				action={
					<Button
						variant="primary"
						type="submit"
						form={formId}
						data-shortcut="run"
						disabled={runDisabled}
						loading={pending === "train"}
					>
						Train head
					</Button>
				}
				actionNote={
					disabledReason ?? (
						<>
							<Kbd mod>↵</Kbd> runs on this computer
						</>
					)
				}
			>
				{job && <RunStatus job={job} onUpdate={onUpdate} />}
				{result ? (
					<>
						<Section
							title={`Held-out test metrics (n = ${testCount})`}
							description="Scored once on the test split, which neither training nor epoch selection saw."
							actions={
								result.artifact_id != null && (
									<Button
										size="sm"
										onClick={() => onReuse(Number(result.artifact_id))}
									>
										Reload predictor with this head
									</Button>
								)
							}
							bodyClassName="grid gap-4"
						>
							<MetricGroup>
								{metricEntries.map(([k, v]) => {
									const reference = baseline?.metrics?.[k];
									return (
										<Metric
											key={k}
											label={k.replaceAll("_", " ")}
											value={numberText(v)}
											exact={v}
											baseline={
												typeof reference === "number"
													? {
															label: baselineLabel,
															value: reference,
															current: v,
														}
													: undefined
											}
										/>
									);
								})}
							</MetricGroup>
							{baseline && (
								<p className="text-xs text-quiet">
									Baseline: the {baselineName},{" "}
									<span className="text-chalk">{baselineValue}</span>, predicted
									for every test record and computed from the training split
									only. The arrows show the head's difference from it.
								</p>
							)}
							<div className="grid gap-2.5 border-t border-line pt-4">
								<h4 className="eyebrow">Provenance</h4>
								<div className="flex flex-wrap items-center gap-x-3 gap-y-2">
									<div className="flex flex-wrap items-center gap-1.5">
										{provenance.model && (
											<Badge variant="outline" title="Frozen backbone">
												{provenance.model}
											</Badge>
										)}
										{provenance.architecture && (
											<Badge title="Head type">
												{provenance.architecture} head
											</Badge>
										)}
										{splitResult?.strategy && (
											<Badge title="Split strategy">
												{splitResult.strategy} split
											</Badge>
										)}
										{splitResult?.seed != null && (
											<Badge mono title="Split seed">
												seed {splitResult.seed}
											</Badge>
										)}
									</div>
									{splitResult?.dataset_fingerprint && (
										<CodeBlock
											code={splitResult.dataset_fingerprint}
											copyLabel="Copy dataset fingerprint"
											className="min-w-[16rem] flex-1"
										/>
									)}
								</div>
							</div>
							{testRows.length > 0 && (
								// ExportResults belongs to the Predict page and still uses the legacy markup; the wrapper
								// keeps its styles until it moves to the kit.
								<div className="legacy border-t border-line pt-4 [&_.export-row]:m-0 [&_.export-row]:border-0 [&_.export-row]:p-0">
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
								</div>
							)}
						</Section>
						{history.length > 0 && (
							<LossChart
								history={history}
								best={
									result.best_epoch != null
										? Number(result.best_epoch)
										: undefined
								}
								selection={
									typeof result.selection_metric === "string"
										? result.selection_metric
										: undefined
								}
							/>
						)}
						{testRows.length > 0 &&
							(result.task === "regression" ? (
								<ObservedPredicted rows={testRows} />
							) : (
								<ConfusionMatrix rows={testRows} />
							))}
					</>
				) : (
					<Section>
						<RunOutcome job={job} />
					</Section>
				)}
				{artifacts.length > 0 && (
					<Section
						title="Saved project heads"
						description="Heads trained in this project. Use one in Predict, or export its weights as JSON."
						flush
					>
						<DataTable
							aria-label="Saved project heads"
							columns={headColumns}
							rows={artifacts}
							rowKey={(a) => a.id}
							rowAction={(a) => (
								<span className="inline-flex items-center gap-1">
									<Button
										size="sm"
										variant="ghost"
										onClick={() => exportProbe(a.id)}
									>
										Export saved head
									</Button>
									<Button
										size="sm"
										variant="ghost"
										onClick={() => onReuse(a.id)}
									>
										Use in Predict
										<ArrowUpRight />
									</Button>
								</span>
							)}
							footer={
								savedPath ? <output>Saved to {savedPath}</output> : undefined
							}
						/>
						{error?.at === "export" && (
							<div className="px-4 pb-4">
								<Callout tone="danger" title="Could not export the head">
									{error.text}
								</Callout>
							</div>
						)}
					</Section>
				)}
			</Workbench>
		</>
	);
}
