import { ArrowRight, Check, Database, FileText, Plus } from "lucide-react";
import { useMemo, useState } from "react";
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
	FileDrop,
	InkPicture,
	Input,
	Metric,
	MetricGroup,
	PageHeader,
	Section,
	Skeleton,
	toast,
} from "@/components";
import { cn } from "@/lib/utils";
import {
	api,
	type Dataset,
	type Detail,
	errorText,
	type Job,
	type PageName,
	type Project,
	type Row,
} from "@/science";

type Props = {
	projects: Project[];
	/** The project list is loading, has arrived, or could not be read (the shell shows that error). */
	projectsState: "loading" | "ready" | "failed";
	detail: Detail | null;
	dataset: Dataset | null;
	rows: Row[];
	jobs: Job[];
	/** True while the active project's detail is loading. */
	loading: boolean;
	onOpen: (p: Project) => void;
	onCreate: (name: string) => Promise<void>;
	onNewProject: () => void;
	onImport: (dataset: Dataset) => void;
	onNavigate: (page: PageName) => void;
};

const columns = ["id", "sequence", "target", "group", "split"];
const PREVIEW_ROWS = 20;

/** First run: no project yet. */
function FirstRun({
	onCreate,
	onNavigate,
}: Pick<Props, "onCreate" | "onNavigate">) {
	const [name, setName] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	async function create(e: React.FormEvent) {
		e.preventDefault();
		if (!name.trim()) return;
		setError("");
		setBusy(true);
		try {
			await onCreate(name.trim());
			setName("");
		} catch (err) {
			setError(errorText(err));
		} finally {
			setBusy(false);
		}
	}
	return (
		<div className="grid min-h-[calc(100vh-var(--topbar-height)-96px)] place-items-center">
			<EmptyState
				size="page"
				illustration={<InkPicture width={196} />}
				title="Start your first project"
				description="A project keeps your datasets, trained heads and runs together, on this computer. Nothing leaves it."
				action={
					<div className="grid w-full justify-items-center gap-4">
						<form
							onSubmit={create}
							className="flex w-[min(400px,100%)] items-end gap-2 text-left"
						>
							<Field
								label="New project name"
								className="flex-1"
								error={error || undefined}
							>
								<Input
									required
									value={name}
									placeholder="e.g. ncRNA pilot"
									onChange={(e) => setName(e.target.value)}
								/>
							</Field>
							<Button type="submit" variant="primary" loading={busy}>
								Create project
							</Button>
						</form>
						<Button
							variant="link"
							className="text-quiet"
							onClick={() => onNavigate("Single sequence")}
						>
							Or classify one sequence without a project
							<ArrowRight />
						</Button>
					</div>
				}
			/>
		</div>
	);
}

function ProjectList({
	projects,
	activeId,
	onOpen,
	onNewProject,
}: {
	projects: Project[];
	activeId: number | null;
	onOpen: (p: Project) => void;
	onNewProject: () => void;
}) {
	return (
		<Section
			title="All projects"
			flush
			actions={
				<Button
					size="icon-sm"
					variant="ghost"
					aria-label="New project"
					onClick={onNewProject}
				>
					<Plus />
				</Button>
			}
		>
			<ul className="m-0 grid list-none gap-0.5 p-1.5 pt-0">
				{projects.map((p) => {
					const active = p.id === activeId;
					return (
						<li key={p.id}>
							<button
								type="button"
								aria-current={active ? "true" : undefined}
								onClick={() => onOpen(p)}
								className={cn(
									"relative flex h-9 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-sm outline-none transition-colors",
									"focus-visible:ring-2 focus-visible:ring-ring/60",
									active
										? "bg-ink-3 text-chalk"
										: "text-quiet hover:bg-ink-3/60 hover:text-chalk",
								)}
							>
								{active && (
									<span
										aria-hidden
										className="absolute inset-y-2 left-0 w-0.5 rounded-full bg-primary"
									/>
								)}
								<span className="min-w-0 flex-1 truncate">{p.name}</span>
								{active && (
									<Check
										aria-label="Active project"
										className="size-3.5 text-chalk"
									/>
								)}
							</button>
						</li>
					);
				})}
			</ul>
		</Section>
	);
}

function ImportDataset({
	detail,
	first,
	onImport,
}: {
	detail: Detail;
	first: boolean;
	onImport: (dataset: Dataset) => void;
}) {
	const [file, setFile] = useState<{
		filename: string;
		text: string;
		size: number;
	} | null>(null);
	const [mapping, setMapping] = useState<Record<string, string>>({});
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	async function add(e: React.FormEvent) {
		e.preventDefault();
		if (!file) return;
		setError("");
		setBusy(true);
		try {
			const added = await api<Dataset>("import_dataset", {
				projectId: detail.id,
				body: {
					filename: file.filename,
					text: file.text,
					...Object.fromEntries(
						Object.entries(mapping).filter(([, v]) => v.trim()),
					),
				},
			});
			setFile(null);
			setMapping({});
			onImport(added);
			toast.success(`Imported ${added.name}`, {
				description: `${added.record_count.toLocaleString("en-US")} records in ${detail.name}`,
			});
		} catch (err) {
			setError(errorText(err));
		} finally {
			setBusy(false);
		}
	}
	const lines = file?.text.split(/\r?\n/) ?? [];
	const fasta = !!file?.text.trimStart().startsWith(">");
	return (
		<Section
			title={first ? "Import your first dataset" : "Import dataset"}
			description="FASTA, CSV or TSV. Records are validated and stored in this project."
		>
			<form onSubmit={add} className="grid gap-4">
				<Field
					label="Dataset file"
					hint={
						file
							? undefined
							: "IDs, RNA sequences, and optional target, group and split columns."
					}
				>
					<FileDrop
						accept=".fa,.fna,.fas,.fasta,.csv,.tsv"
						hint="FASTA, CSV or TSV"
						file={file ? { name: file.filename, size: file.size } : null}
						onFile={async (f) => {
							setError("");
							setFile(null);
							setMapping({});
							if (!f) return;
							try {
								setFile({
									filename: f.name,
									text: await f.text(),
									size: f.size,
								});
							} catch (err) {
								setError(errorText(err));
							}
						}}
					/>
				</Field>
				{file && (
					<>
						<CodeBlock
							label={`Preview · first ${Math.min(lines.length, 20)} of ${lines.length.toLocaleString("en-US")} lines`}
							code={lines.slice(0, 20).join("\n")}
							copyable={false}
							wrap={false}
							maxHeight={184}
						/>
						{!fasta && (
							<CollapsibleSection
								bare
								defaultOpen={false}
								title="Column mapping"
								description="Columns are matched by name. Name them here if your headers differ."
							>
								<div className="grid grid-cols-[repeat(auto-fit,minmax(140px,1fr))] gap-3">
									{columns.map((c) => (
										<Field
											key={c}
											label={`${c[0].toUpperCase()}${c.slice(1)} column`}
										>
											<Input
												placeholder="Automatic"
												value={mapping[`${c}_column`] ?? ""}
												onChange={(e) =>
													setMapping({
														...mapping,
														[`${c}_column`]: e.target.value,
													})
												}
											/>
										</Field>
									))}
								</div>
							</CollapsibleSection>
						)}
					</>
				)}
				{error && <Callout tone="danger">{error}</Callout>}
				<div className="flex items-center justify-end gap-3">
					{file && (
						<span className="mr-auto text-xs text-quiet">
							Into <span className="text-chalk">{detail.name}</span>
						</span>
					)}
					<Button
						type="submit"
						variant="primary"
						loading={busy}
						disabled={!file}
					>
						Import dataset
					</Button>
				</div>
			</form>
		</Section>
	);
}

// One pass over the records. Never spread per-record values into a call (Math.min(...lengths)): WebKit rejects more
// than 65,536 arguments and V8 overflows its stack a little above 100,000.
function summary(rows: Row[]) {
	let min = Number.POSITIVE_INFINITY;
	let max = 0;
	const classes = new Map<string, number>();
	const splits = new Map<string, number>();
	for (const r of rows) {
		const length = r.sequence.length;
		if (length < min) min = length;
		if (length > max) max = length;
		if (r.target != null && r.target !== "")
			classes.set(String(r.target), (classes.get(String(r.target)) ?? 0) + 1);
		if (r.split) splits.set(r.split, (splits.get(r.split) ?? 0) + 1);
	}
	return {
		min: rows.length ? min : 0,
		max,
		classes: [...classes.entries()].sort((a, b) => b[1] - a[1]),
		splits: [...splits.entries()],
	};
}

const rampSteps = [
	"var(--ramp-1)",
	"var(--ramp-2)",
	"var(--ramp-3)",
	"var(--ramp-4)",
	"var(--ramp-5)",
	"var(--ramp-6)",
];

function ClassBar({
	classes,
	total,
}: {
	classes: [string, number][];
	total: number;
}) {
	if (!classes.length) return null;
	return (
		<figure className="m-0 grid gap-2">
			<div
				className="flex h-1.5 w-full gap-px overflow-hidden rounded-full bg-ink-3"
				role="img"
				aria-label={`Target classes: ${classes.map(([c, n]) => `${c} ${n}`).join(", ")}`}
			>
				{classes.map(([c, n], i) => (
					<span
						key={c}
						className="h-full"
						style={{
							width: `${(100 * n) / total}%`,
							background: rampSteps[i % rampSteps.length],
						}}
					/>
				))}
			</div>
			<figcaption className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-quiet">
				{classes.map(([c, n], i) => (
					<span key={c} className="inline-flex items-center gap-1.5">
						<span
							aria-hidden
							className="size-2 rounded-full"
							style={{ background: rampSteps[i % rampSteps.length] }}
						/>
						<span className="text-chalk">{c}</span>
						<span className="tabular-nums">{n}</span>
					</span>
				))}
			</figcaption>
		</figure>
	);
}

function RecordPreview({ dataset, rows }: { dataset: Dataset; rows: Row[] }) {
	const loading = rows.length === 0 && dataset.record_count > 0;
	const stats = useMemo(() => summary(rows), [rows]);
	// A target of numbers (a regression's, in decimals) lines up in tabular figures, at the right; a target of classes is names.
	const targetsAreNumbers = useMemo(() => {
		const given = rows.filter((r) => r.target != null && r.target !== "");
		return (
			given.length > 0 &&
			given.every((r) => Number.isFinite(Number(String(r.target))))
		);
	}, [rows]);
	const recordColumns: DataTableColumn<Row>[] = [
		{ key: "id", header: "ID", cell: (r) => r.id, mono: true, width: "16%" },
		{
			key: "sequence",
			header: "Sequence",
			cell: (r) => (
				<span
					className="block max-w-[44ch] truncate text-quiet"
					title={r.sequence}
				>
					{r.sequence}
				</span>
			),
			mono: true,
		},
		{
			key: "length",
			header: "Length",
			numeric: true,
			width: "84px",
			cell: (r) => (
				<>
					{r.sequence.length} <span className="text-quiet">nt</span>
				</>
			),
		},
		{
			key: "target",
			header: "Target",
			numeric: targetsAreNumbers,
			cell: (r) => r.target ?? <span className="text-quiet">—</span>,
		},
		{
			key: "group",
			header: "Group",
			cell: (r) => r.group ?? <span className="text-quiet">—</span>,
		},
		{
			key: "split",
			header: "Split",
			cell: (r) =>
				r.split ? (
					<Badge>{r.split}</Badge>
				) : (
					<span className="text-quiet">—</span>
				),
		},
	];
	return (
		<Section
			title={`${dataset.name} · Record preview`}
			description={dataset.source}
			flush
		>
			{loading ? (
				<div className="grid gap-2 px-4 pb-4" aria-busy="true">
					<span className="sr-only" role="status">
						Loading records…
					</span>
					{[0, 1, 2, 3, 4].map((i) => (
						<Skeleton key={i} className="h-7" />
					))}
				</div>
			) : (
				<>
					<div className="grid gap-4 border-t border-line px-4 py-4">
						<MetricGroup>
							<Metric
								label="Records"
								value={dataset.record_count.toLocaleString("en-US")}
							/>
							<Metric
								label="Length"
								value={
									stats.min === stats.max
										? stats.max
										: `${stats.min}–${stats.max}`
								}
								unit="nt"
							/>
							<Metric label="Classes" value={stats.classes.length || "—"} />
							<Metric
								label="Splits"
								value={
									stats.splits.length
										? stats.splits.map(([, n]) => n).join(" / ")
										: "—"
								}
								hint={
									stats.splits.length
										? stats.splits.map(([s]) => s).join(" / ")
										: "No split column"
								}
							/>
						</MetricGroup>
						<ClassBar classes={stats.classes} total={rows.length} />
					</div>
					<DataTable
						aria-label={`Records in ${dataset.name}`}
						columns={recordColumns}
						rows={rows.slice(0, PREVIEW_ROWS)}
						rowKey={(r) => r.id}
						density="compact"
						maxHeight={420}
						className="border-t border-line"
						footer={
							<span>
								Showing {Math.min(PREVIEW_ROWS, rows.length)} of{" "}
								{dataset.record_count.toLocaleString("en-US")} records
							</span>
						}
					/>
				</>
			)}
		</Section>
	);
}

function LoadingProjects() {
	return (
		<div className="grid gap-6" aria-busy="true">
			<p role="status" className="sr-only">
				Loading projects…
			</p>
			<div className="grid gap-2">
				<Skeleton className="h-3 w-20" />
				<Skeleton className="h-7 w-40" />
				<Skeleton className="h-4 w-80 max-w-full" />
			</div>
			<div className="grid items-start gap-6 @[48rem]/main:grid-cols-[208px_minmax(0,1fr)]">
				<Skeleton className="h-40 rounded-xl" />
				<Skeleton className="h-64 rounded-xl" />
			</div>
		</div>
	);
}

export function Projects({
	projects,
	projectsState,
	detail,
	dataset,
	rows,
	jobs,
	loading,
	onOpen,
	onCreate,
	onNewProject,
	onImport,
	onNavigate,
}: Props) {
	// Never show the first-run form before the list has arrived, or when it could not be read: the shell shows that
	// error with Retry above the page.
	if (projectsState === "loading") return <LoadingProjects />;
	if (projectsState === "failed" && !projects.length) return null;
	if (!projects.length)
		return <FirstRun onCreate={onCreate} onNavigate={onNavigate} />;
	const datasetColumns: DataTableColumn<Dataset>[] = [
		{
			key: "name",
			header: "Name",
			cell: (d) => (
				<span className="flex min-w-0 items-center gap-2">
					<FileText aria-hidden className="size-3.5 shrink-0 text-quiet" />
					<span className="truncate">{d.name}</span>
					{d.id === dataset?.id && <Badge variant="brand">In use</Badge>}
				</span>
			),
		},
		{
			key: "source",
			header: "Source",
			mono: true,
			cell: (d) => <span className="text-quiet">{d.source}</span>,
		},
		{
			key: "records",
			header: "Records",
			numeric: true,
			width: "96px",
			cell: (d) => d.record_count.toLocaleString("en-US"),
		},
	];
	const heads =
		detail?.experiments.reduce((n, e) => n + e.artifacts.length, 0) ?? 0;
	const records = detail?.datasets.reduce((n, d) => n + d.record_count, 0) ?? 0;
	return (
		<>
			<PageHeader
				eyebrow="Workspace"
				title="Projects"
				description="Datasets, trained heads and runs, kept together on this computer."
				actions={
					<Button onClick={onNewProject}>
						<Plus />
						New project
					</Button>
				}
			/>
			<div className="grid items-start gap-6 @[48rem]/main:grid-cols-[208px_minmax(0,1fr)]">
				<ProjectList
					projects={projects}
					activeId={detail?.id ?? null}
					onOpen={onOpen}
					onNewProject={onNewProject}
				/>
				<div className="grid min-w-0 gap-4">
					{!detail || loading ? (
						<Section aria-label="Loading project">
							<div className="grid gap-3" aria-busy="true">
								<span className="sr-only" role="status">
									Loading project…
								</span>
								<Skeleton className="h-5 w-48" />
								<Skeleton className="h-16" />
								<Skeleton className="h-24" />
							</div>
						</Section>
					) : (
						<>
							<Section>
								<div className="flex flex-wrap items-start justify-between gap-4">
									<div className="min-w-0">
										<p className="eyebrow mb-1">Active project</p>
										<h3 className="m-0 truncate text-lg font-medium tracking-[-0.01em] text-chalk">
											{detail.name}
										</h3>
									</div>
									{dataset && (
										<div className="flex flex-wrap gap-2">
											<Button size="sm" onClick={() => onNavigate("Predict")}>
												Go to Predict
												<ArrowRight />
											</Button>
											<Button size="sm" onClick={() => onNavigate("Train")}>
												Go to Train
												<ArrowRight />
											</Button>
										</div>
									)}
								</div>
								<MetricGroup className="mt-4">
									<Metric label="Datasets" value={detail.datasets.length} />
									<Metric
										label="Records"
										value={records.toLocaleString("en-US")}
									/>
									<Metric label="Trained heads" value={heads} />
									<Metric label="Runs" value={jobs.length} />
								</MetricGroup>
							</Section>
							{detail.datasets.length > 0 && (
								<Section
									title="Datasets"
									description="The dataset in use feeds Predict, Train and Atlas. Choose a row to switch."
									flush
								>
									<DataTable
										aria-label={`Datasets in ${detail.name}`}
										className="border-t border-line"
										columns={datasetColumns}
										rows={detail.datasets}
										rowKey={(d) => d.id}
										selectedKey={dataset?.id ?? null}
										onRowClick={onImport}
									/>
								</Section>
							)}
							<ImportDataset
								detail={detail}
								first={!detail.datasets.length}
								onImport={onImport}
							/>
							{dataset ? (
								<RecordPreview dataset={dataset} rows={rows} />
							) : (
								!detail.datasets.length && (
									<EmptyState
										size="inline"
										icon={<Database />}
										title="No datasets yet"
										description="Import a FASTA, CSV or TSV file to preview its records here."
									/>
								)
							)}
						</>
					)}
				</div>
			</div>
		</>
	);
}
