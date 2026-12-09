import {
	ChevronLeft,
	ChevronRight,
	CircleX,
	Microscope,
	RotateCw,
	Search,
} from "lucide-react";
import { type ReactNode, useCallback, useEffect, useId, useState } from "react";
import {
	Badge,
	Button,
	Callout,
	Checkbox,
	CodeBlock,
	Combobox,
	EmptyState,
	Field,
	Input,
	Kbd,
	NativeSelect,
	PageHeader,
	RunStatus,
	Section,
	Skeleton,
	Textarea,
	Workbench,
} from "@/components";
import { sequenceError } from "@/prediction";
import {
	api,
	type Device,
	errorText,
	type Job,
	type Row,
	running,
	type Submit,
} from "@/science";
import { Inspector } from "./Inspector";
import {
	type Catalog,
	type Feature,
	type Inspection,
	type Sae,
	stageLabel,
} from "./types";

const PAGE = 12;

/** A labelled group of the configuration column. */
function Group({ title, children }: { title: string; children: ReactNode }) {
	return (
		<section
			aria-label={title}
			className="grid gap-3 border-t border-line pt-4 first:border-t-0 first:pt-0"
		>
			<h4 className="eyebrow">{title}</h4>
			{children}
		</section>
	);
}

function ReleaseState({ sae, incomplete }: { sae: Sae; incomplete: boolean }) {
	if (!sae.ready) return <Badge variant="warning">Setup required</Badge>;
	if (incomplete)
		return <Badge variant="warning">Evidence partly cached</Badge>;
	return <Badge variant="success">Ready</Badge>;
}

/** The results column while the job runs: the shape of the tracks to come. */
function PendingResult({ feature }: { feature: unknown }) {
	return (
		<Section
			title={typeof feature === "number" ? `Feature #${feature}` : "Feature"}
			description="Tracks, the attention map and concept evidence appear when the job finishes."
		>
			<div className="grid gap-2" aria-busy="true">
				<span className="sr-only">Waiting for the inspection result…</span>
				{[22, 16, 20, 30, 36, 16, 16].map((h, k) => (
					<div
						// biome-ignore lint/suspicious/noArrayIndexKey: fixed placeholder rows
						key={k}
						className="flex items-center gap-3"
					>
						<Skeleton className="h-3 w-24 shrink-0" />
						<Skeleton className="flex-1" style={{ height: h }} />
					</div>
				))}
			</div>
		</Section>
	);
}

export type AtlasProps = {
	initialSequence: string;
	initialQuery: string;
	rows: Row[];
	devices: Device[];
	job: Job | null;
	submit: Submit;
	onUpdate: (j: Job) => void;
};

/**
 * Atlas: pick a sparse-autoencoder feature, run it on an RNA sequence, and read where it activates beside attention,
 * base pairs, computational stages and the published concept evidence.
 */
export function Atlas({
	initialSequence,
	initialQuery,
	rows,
	devices,
	job,
	submit,
	onUpdate,
}: AtlasProps) {
	const formId = useId();
	const [catalog, setCatalog] = useState<Catalog | null>(null);
	const [loading, setLoading] = useState(true);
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
	const [searching, setSearching] = useState(false);
	const [error, setError] = useState("");
	const [submitting, setSubmitting] = useState(false);

	const sae =
		catalog?.saes.find((s) => s.id === chosen) ??
		catalog?.saes.find((s) => s.ready) ??
		catalog?.saes[0];
	const incomplete =
		!!sae &&
		!(
			sae.evidence_complete ??
			(sae.evidence_reports != null &&
				!!catalog?.concepts.length &&
				sae.evidence_reports >= catalog.concepts.length)
		);
	const loadCatalog = useCallback(async () => {
		setError("");
		setLoading(true);
		try {
			setCatalog(await api<Catalog>("atlas"));
		} catch (e) {
			setError(errorText(e));
		} finally {
			setLoading(false);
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
		setSearching(!!sae);
		if (!sae) return;
		const timer = setTimeout(() => {
			api<{ total: number; features: Feature[] }>("features", {
				query: { sae: sae.id, q: query, offset, limit: PAGE },
			})
				.then((r) => {
					if (current) {
						setFeatures(r.features);
						setTotal(r.total);
						setFeature(r.features[0]?.index ?? null);
						setSearching(false);
					}
				})
				.catch((e) => {
					if (current) {
						setError(errorText(e));
						setSearching(false);
					}
				});
		}, 150);
		return () => {
			current = false;
			clearTimeout(timer);
		};
	}, [sae, query, offset]);
	const seq = sequence.replace(/\s/g, "").toUpperCase();
	const invalid = sequenceError(seq);
	const dotBracket = structure.trim();
	const structureError =
		dotBracket && seq && dotBracket.length !== seq.length
			? `${dotBracket.length} characters for ${seq.length} nucleotides. Use one character per nucleotide.`
			: "";
	const busy = !!(job && running(job));
	const blocked = !sae
		? "Atlas resources are not loaded."
		: !sae.ready
			? "Set up this SAE release to inspect features."
			: feature === null
				? searching
					? "Searching features…"
					: "Choose a feature."
				: !seq
					? "Enter an RNA sequence."
					: invalid
						? "Fix the sequence to continue."
						: structureError
							? "Match the structure to the sequence length."
							: busy
								? "An inspection is running."
								: "";
	const chosenFeature = features.find((f) => f.index === feature);
	const record = rows.find((r) => r.sequence === seq);

	async function run(e: React.FormEvent) {
		e.preventDefault();
		if (!sae || feature === null || !seq || invalid || structureError) return;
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
					...(dotBracket ? { structure: dotBracket } : {}),
				},
				device,
			);
		} catch (err) {
			setError(errorText(err));
		} finally {
			setSubmitting(false);
		}
	}

	const config = (
		<form id={formId} onSubmit={run} className="grid gap-4">
			<Group title="Dictionary">
				{!catalog && loading ? (
					<div className="grid gap-2" aria-busy="true">
						<span className="sr-only" role="status">
							Loading Atlas resources…
						</span>
						<Skeleton className="h-3 w-20" />
						<Skeleton className="h-8" />
						<Skeleton className="h-3 w-48" />
					</div>
				) : (
					<Field
						label="SAE release"
						aside={sae && <ReleaseState sae={sae} incomplete={incomplete} />}
						hint={
							sae && (
								<>
									<span className="font-mono">{sae.id}</span> ·{" "}
									{sae.feature_count.toLocaleString("en-US")} features
									{sae.evidence_reports != null
										? ` · ${sae.evidence_reports} evidence reports cached`
										: ""}{" "}
									· Licence {sae.license}
								</>
							)
						}
					>
						<NativeSelect
							value={sae?.id ?? ""}
							disabled={!catalog?.saes.length}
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
						</NativeSelect>
					</Field>
				)}
				{sae && (!sae.ready || incomplete) && (
					<div className="grid gap-2">
						<Callout
							tone="warning"
							title={!sae.ready ? "Setup required" : "Evidence partly cached"}
						>
							{!sae.ready && (
								<p>
									Install the optional SAE and its compatible backbone to
									inspect activations.
								</p>
							)}
							{incomplete && (
								<p>
									Evidence reports cached: {sae.evidence_reports ?? 0} /{" "}
									{sae.evidence_expected ??
										catalog?.concepts.length ??
										"unknown"}
									. Resume setup to fetch remaining reports.
								</p>
							)}
						</Callout>
						{sae.setup_command && (
							<CodeBlock
								label="Run in your terminal"
								code={sae.setup_command}
								copyLabel="Copy setup command"
							/>
						)}
					</div>
				)}
				{catalog &&
					!catalog.concepts.length &&
					catalog.catalog_setup_command && (
						<CodeBlock
							label="Fetch the concept index"
							code={catalog.catalog_setup_command}
							copyLabel="Copy catalog command"
						/>
					)}
				<Button
					variant="ghost"
					size="sm"
					className="-ml-2.5 justify-self-start"
					loading={loading && !!catalog}
					onClick={loadCatalog}
				>
					<RotateCw />
					Refresh Atlas resources
				</Button>
			</Group>
			<Group title="Feature">
				<Field label="Search features">
					<div className="relative">
						<Search
							aria-hidden
							className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-quiet"
						/>
						<Input
							className="pl-8"
							placeholder="Feature index or concept"
							value={query}
							onChange={(e) => {
								setQuery(e.target.value);
								setOffset(0);
							}}
						/>
					</div>
				</Field>
				<Field
					label="Feature"
					hint="Feature numbers are 0-based, as in the release."
				>
					<NativeSelect
						value={feature ?? ""}
						disabled={!features.length}
						onChange={(e) => setFeature(Number(e.target.value))}
					>
						{!features.length && (
							<option value="">
								{searching ? "Searching…" : "No matching feature"}
							</option>
						)}
						{features.map((f) => (
							<option value={f.index} key={f.index}>
								#{f.index}
								{f.concepts.length
									? ` · ${f.concepts.map((c) => c.name).join(", ")}`
									: ""}
							</option>
						))}
					</NativeSelect>
				</Field>
				<div className="flex items-center gap-1">
					<span className="mr-auto text-xs tabular-nums text-quiet">
						{searching ? (
							"Searching…"
						) : (
							<>
								{total.toLocaleString("en-US")} matching features
								{total > PAGE &&
									` · ${offset + 1}–${Math.min(offset + PAGE, total)}`}
							</>
						)}
					</span>
					<Button
						size="sm"
						variant="ghost"
						disabled={!offset}
						onClick={() => setOffset(Math.max(0, offset - PAGE))}
					>
						<ChevronLeft />
						Previous
					</Button>
					<Button
						size="sm"
						variant="ghost"
						disabled={offset + PAGE >= total}
						onClick={() => setOffset(offset + PAGE)}
					>
						Next
						<ChevronRight />
					</Button>
				</div>
			</Group>
			<Group title="Sequence">
				<Field
					label="Atlas RNA sequence"
					aside={
						<span className="tabular-nums">
							{seq.length.toLocaleString("en-US")} nt
						</span>
					}
					error={invalid || undefined}
				>
					<Textarea
						mono
						rows={3}
						spellCheck={false}
						placeholder="ACGU…"
						value={sequence}
						onChange={(e) => setSequence(e.target.value)}
					/>
				</Field>
				{(rows.length > 0 || initialSequence) && (
					<div className="flex items-end gap-2">
						{rows.length > 0 && (
							<Field label="Use dataset record" className="flex-1">
								<Combobox
									value={record?.id ?? null}
									onValueChange={(id) => {
										const row = rows.find((r) => r.id === id);
										if (row) setSequence(row.sequence);
									}}
									placeholder="Choose record…"
									searchPlaceholder="Find a record…"
									options={rows.map((r) => ({
										value: r.id,
										label: r.id,
										detail: `${r.sequence.length} nt`,
										keywords: r.target != null ? [String(r.target)] : [],
									}))}
								/>
							</Field>
						)}
						{initialSequence && (
							<Button
								variant="ghost"
								onClick={() => setSequence(initialSequence)}
							>
								Use current sequence
							</Button>
						)}
					</div>
				)}
				<Field
					label="Known structure"
					aside={
						dotBracket ? (
							<span className="tabular-nums">
								{dotBracket.length} / {seq.length}
							</span>
						) : (
							"Optional"
						)
					}
					hint={
						structureError
							? undefined
							: "Dot-bracket, one character per nucleotide. Its pairs are drawn on the tracks and the map."
					}
					error={structureError || undefined}
				>
					<Input
						mono
						spellCheck={false}
						placeholder="((((....))))"
						value={structure}
						onChange={(e) => setStructure(e.target.value)}
					/>
				</Field>
			</Group>
			{sae && (
				<Group title="Comparison">
					<fieldset className="m-0 grid min-w-0 gap-2 border-0 p-0">
						<legend className="mb-2 text-xs font-medium text-quiet">
							Compare computational stages
						</legend>
						<div className="flex flex-wrap gap-x-4 gap-y-2">
							{sae.stages.map((stage) => (
								<Checkbox
									key={stage}
									label={
										sae.model.includes("Beta")
											? stageLabel(sae.model, stage)
											: stage
									}
									checked={stages.includes(stage)}
									onCheckedChange={(checked) =>
										setStages(
											checked === true
												? [...stages, stage].sort((a, b) => a - b)
												: stages.filter((v) => v !== stage),
										)
									}
								/>
							))}
						</div>
						<p className="text-xs text-quiet">
							One track per stage: the root mean square of each nucleotide's
							hidden vector after that stage.
						</p>
					</fieldset>
					<div className="grid grid-cols-2 gap-3">
						<Field
							label="Attention call (0-based)"
							hint={`Which of the ${sae.attention_calls} attention calls the map reads.`}
						>
							<Input
								type="number"
								min={0}
								max={sae.attention_calls - 1}
								value={layer}
								className="tabular-nums"
								onChange={(e) => setLayer(Number(e.target.value))}
							/>
						</Field>
						<Field
							label="Attention head (0-based)"
							hint={`Which of its ${sae.attention_heads} heads.`}
						>
							<Input
								type="number"
								min={0}
								max={sae.attention_heads - 1}
								value={head}
								className="tabular-nums"
								onChange={(e) => setHead(Number(e.target.value))}
							/>
						</Field>
					</div>
				</Group>
			)}
			<Group title="Compute">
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
			</Group>
		</form>
	);

	let results: ReactNode;
	if (job?.result)
		results = (
			<Inspector
				key={job.id}
				data={job.result as unknown as Inspection}
				concepts={catalog?.concepts ?? []}
				resource={catalog?.saes.find((s) => s.id === job.result?.sae)}
			/>
		);
	else if (job && running(job))
		results = <PendingResult feature={job.parameters?.feature} />;
	else if (job?.status === "failed" || job?.status === "cancelled")
		results = (
			<Section>
				<EmptyState
					icon={<CircleX />}
					title={
						job.status === "failed"
							? `No result from job #${job.id}`
							: `Job #${job.id} was cancelled`
					}
					description={
						job.status === "failed"
							? "The inspection stopped before it returned tracks. Check the error above, then inspect again."
							: "Inspect the feature again to read its tracks, attention and concept evidence."
					}
				/>
			</Section>
		);
	else
		results = (
			<Section>
				<EmptyState
					icon={<Microscope />}
					title="Inspect a feature on a sequence"
					description="Activation, attention, base pairs and stage tracks appear here, with the feature's published concept evidence."
				/>
			</Section>
		);

	return (
		<>
			<PageHeader
				eyebrow="Interpretability"
				title="Atlas"
				description="Where a sparse-autoencoder feature fires along an RNA, beside attention and base pairs."
			/>
			<Workbench
				configTitle="Feature explorer"
				configDescription={
					feature === null
						? "Choose a feature and a sequence"
						: `Feature #${feature}${chosenFeature?.concepts.length ? ` · ${chosenFeature.concepts.map((c) => c.name).join(", ")}` : ""}${seq ? ` · ${seq.length} nt` : ""}`
				}
				config={config}
				action={
					<Button
						type="submit"
						form={formId}
						variant="primary"
						data-shortcut="run"
						loading={submitting}
						disabled={!!blocked}
					>
						Inspect feature
					</Button>
				}
				actionNote={
					blocked || (
						<>
							<Kbd mod>↵</Kbd> inspects on this computer
						</>
					)
				}
			>
				{error && <Callout tone="danger">{error}</Callout>}
				{job && <RunStatus job={job} onUpdate={onUpdate} />}
				{results}
			</Workbench>
		</>
	);
}
