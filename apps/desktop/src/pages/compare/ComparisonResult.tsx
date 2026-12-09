import { invoke } from "@tauri-apps/api/core";
import { Download, FileText } from "lucide-react";
import { type ReactNode, useState } from "react";
import {
	Badge,
	Button,
	Callout,
	DataTable,
	type DataTableColumn,
	Metric,
	MetricGroup,
	Section,
	toast,
} from "@/components";
import { betterDirection, lowerIsBetter } from "@/lib/metrics";
import { errorText } from "@/science";
import { IntervalChart } from "./IntervalChart";
import {
	type Candidate,
	type Comparison,
	count,
	exact,
	type Head,
	interval,
	level,
	metricKey,
	metricName,
	type ReportFile,
	reportFiles,
	signed,
	value,
} from "./model";

/** A label and a value, for the method and provenance lists. */
function Property({ label, children }: { label: string; children: ReactNode }) {
	return (
		<div className="grid min-w-0 content-start gap-0.5">
			<dt className="text-xs text-quiet">{label}</dt>
			<dd className="m-0 min-w-0 break-words text-sm text-chalk">{children}</dd>
		</div>
	);
}

const shown = (v: unknown) =>
	v == null || v === "" ? "—" : typeof v === "number" ? count(v) : String(v);

/** Metric names as a list in a sentence: "MAE and RMSE", "R², Spearman ρ and accuracy". */
function names(keys: string[]) {
	const all = keys.map(metricName);
	return all.length > 1
		? `${all.slice(0, -1).join(", ")} and ${all[all.length - 1]}`
		: all[0];
}

function ReportExport({
	projectId,
	ids,
}: {
	projectId: number;
	ids: Comparison["artifact_ids"];
}) {
	const [busy, setBusy] = useState(false);
	const [saved, setSaved] = useState("");
	const [error, setError] = useState("");
	const complete = reportFiles.every((f) => typeof ids?.[f.key] === "number");
	async function save() {
		if (!complete || !ids) return;
		setBusy(true);
		setSaved("");
		setError("");
		try {
			const path = await invoke<string>("export_comparison_report", {
				projectId,
				reportId: ids.report,
				metricsId: ids.metrics,
				predictionsId: ids.predictions,
				figureId: ids.figure,
			});
			setSaved(path);
			toast.success("Saved the report files", { description: path });
		} catch (e) {
			setError(errorText(e));
		} finally {
			setBusy(false);
		}
	}
	return (
		<Section
			title="Report files"
			description="Saved together in one new folder, so the links in report.md keep working."
			actions={
				<Button
					size="sm"
					data-shortcut="export"
					title="Export report files (⌘/Ctrl+E)"
					disabled={!complete}
					loading={busy}
					onClick={save}
				>
					<Download />
					Export report files
				</Button>
			}
		>
			<ul aria-label="Report files" className="grid gap-1.5">
				{reportFiles.map((f) => (
					<li key={f.key} className="flex min-w-0 items-center gap-2 text-sm">
						<FileText aria-hidden className="size-3.5 shrink-0 text-quiet" />
						<span className="font-mono text-xs text-chalk">{f.name}</span>
						<span className="truncate text-quiet">{f.what}</span>
						<span className="ml-auto shrink-0 font-mono text-xs text-quiet">
							{typeof ids?.[f.key as ReportFile] === "number"
								? `artifact ${ids?.[f.key as ReportFile]}`
								: "—"}
						</span>
					</li>
				))}
			</ul>
			{!complete && (
				<p className="mt-3 text-xs text-quiet">
					This result does not list all four report files.
				</p>
			)}
			{saved && (
				<output className="mt-3 block break-all text-xs text-quiet">
					Saved to <span className="font-mono text-chalk">{saved}</span>
				</output>
			)}
			{error && (
				<Callout tone="danger" className="mt-3">
					{error}
				</Callout>
			)}
		</Section>
	);
}

/**
 * A finished `bench.compare` result: the shared test set, the runtime's warnings verbatim, the primary metric per job
 * with its interval and paired difference (chart and table), every metric per job, and the report files. Method,
 * confidence level, resampling unit and number of units are shown as the result states them.
 */
export function ComparisonResult({
	result,
	heads,
	projectId,
}: {
	result: Comparison;
	heads: Head[];
	projectId: number;
}) {
	const candidates = result.candidates ?? [];
	const referenceId = result.reference_job_id ?? candidates[0]?.job_id;
	const reference = candidates.find((c) => c.job_id === referenceId);
	const head = (id: number) => heads.find((h) => h.job.id === id);
	const split = head(referenceId ?? -1)?.split;
	const boot = result.bootstrap;
	const lvl = level(boot);
	const metric = result.primary_metric ?? "primary metric";
	// Which way is better, in Train's words; nothing is claimed for a result that does not name its metric.
	const direction = result.primary_metric
		? betterDirection(result.primary_metric)
		: null;
	const intervalHeader = lvl ? `${lvl} interval` : "Interval";
	const n = result.test_count;
	const classification = result.task === "classification";
	// Every warning the runtime returns, verbatim; an identical sentence twice is shown once. A result without the
	// field was stored by a runtime that did not return its caveats (null), which is not the same as none ([]).
	const warnings = Array.isArray(result.warnings)
		? [...new Set(result.warnings.filter((w) => typeof w === "string"))]
		: null;

	const columns: DataTableColumn<Candidate>[] = [
		{
			key: "job",
			header: "Job",
			width: "104px",
			cell: (c) => (
				<span className="inline-flex items-center gap-1.5">
					<span className="font-mono text-xs text-chalk">#{c.job_id}</span>
					{c.job_id === referenceId && (
						<Badge variant="outline">Reference</Badge>
					)}
				</span>
			),
		},
		{
			key: "head",
			header: "Head",
			className: "max-w-0 w-[30%]",
			cell: (c) => (
				<span className="grid min-w-0">
					<span className="truncate text-chalk" title={c.name}>
						{c.name ?? "—"}
					</span>
					<span className="truncate text-xs text-quiet">
						{[c.model, c.architecture].filter(Boolean).join(" · ") || "—"}
					</span>
				</span>
			),
		},
		{
			key: "estimate",
			header: metric,
			numeric: true,
			cell: (c) => (
				<span title={exact(c.primary?.estimate)} className="text-chalk">
					{value(c.primary?.estimate)}
				</span>
			),
		},
		{
			key: "interval",
			header: intervalHeader,
			numeric: true,
			cell: (c) => (
				<span title={exact(c.primary?.interval)} className="text-quiet">
					{interval(c.primary?.interval)}
				</span>
			),
		},
		{
			key: "difference",
			header: "Difference",
			numeric: true,
			cell: (c) =>
				c.job_id === referenceId ? (
					<span className="text-quiet">reference</span>
				) : (
					<span title={exact(c.primary?.difference)} className="text-chalk">
						{signed(c.primary?.difference)}
					</span>
				),
		},
		{
			key: "difference_interval",
			header: intervalHeader,
			numeric: true,
			cell: (c) =>
				c.job_id === referenceId ? (
					""
				) : (
					<span
						title={exact(c.primary?.difference_interval)}
						className="text-quiet"
					>
						{interval(c.primary?.difference_interval, signed)}
					</span>
				),
		},
		{
			key: "n",
			header: "n",
			numeric: true,
			width: "56px",
			cell: () => <span className="text-quiet">{count(n)}</span>,
		},
	];

	const metricKeys: string[] = [];
	for (const c of candidates)
		for (const k of Object.keys(c.metrics ?? {}))
			if (!metricKeys.includes(k)) metricKeys.push(k);
	const primaryKey = metricKey(result.primary_metric);
	const metricColumns: DataTableColumn<Candidate>[] = [
		{
			key: "job",
			header: "Job",
			width: "72px",
			cell: (c) => (
				<span className="font-mono text-xs text-chalk">#{c.job_id}</span>
			),
		},
		{
			key: "model",
			header: "Backbone",
			className: "max-w-0 w-[24%]",
			cell: (c) => (
				<span className="grid min-w-0">
					<span className="truncate text-chalk">{c.model ?? "—"}</span>
					<span
						className="truncate font-mono text-xs text-quiet"
						title={c.model_revision}
					>
						{c.model_revision ? c.model_revision.slice(0, 12) : "—"}
					</span>
				</span>
			),
		},
		{
			key: "split",
			header: "Split / seed",
			cell: (c) => {
				const s = head(c.job_id)?.split;
				return (
					<span className="text-quiet">
						{s?.strategy ?? "—"} / {s?.seed ?? "—"}
					</span>
				);
			},
		},
		...metricKeys.map(
			(k): DataTableColumn<Candidate> => ({
				key: `metric-${k}`,
				header: metricName(k),
				numeric: true,
				cell: (c) => (
					<span
						title={exact(c.metrics?.[k])}
						className={k === primaryKey ? "text-chalk" : "text-quiet"}
					>
						{value(c.metrics?.[k])}
					</span>
				),
			}),
		),
		{
			key: "n",
			header: "n",
			numeric: true,
			width: "56px",
			cell: () => <span className="text-quiet">{count(n)}</span>,
		},
	];

	const methodLabel =
		[lvl, boot?.method].filter(Boolean).join(" ") || "Interval";
	const lower = direction === "lower is better";
	// The sign only reads one way when the difference is the one the runtime defines.
	const sign =
		direction && boot?.difference === "candidate minus reference"
			? `: a ${lower ? "negative" : "positive"} difference means a ${lower ? "lower" : "higher"} ${metric} than the reference`
			: "";
	const primaryDirection = direction
		? ` ${lower ? "Lower" : "Higher"} is better for ${metric}${sign}.`
		: "";
	const lowerNames = metricKeys.filter((k) => lowerIsBetter.has(k));
	const higherNames = metricKeys.filter((k) => !lowerIsBetter.has(k));
	const metricsDirection = [
		lowerNames.length && `Lower is better for ${names(lowerNames)}`,
		higherNames.length &&
			`${lowerNames.length ? "higher" : "Higher"} is better for ${names(higherNames)}`,
	]
		.filter(Boolean)
		.join("; ");

	return (
		<>
			<Section
				title={result.name ?? "Comparison"}
				description={
					<>
						{result.date ? `${result.date} UTC` : "—"} · reference job #
						{referenceId ?? "—"}
						{reference?.name ? ` (${reference.name})` : ""}
					</>
				}
			>
				<MetricGroup>
					<Metric
						label="Held-out records"
						value={count(n)}
						hint={
							result.eligible_count != null
								? `of ${count(result.eligible_count)} eligible`
								: undefined
						}
					/>
					<Metric label="Task" value={result.task ?? "—"} />
					<Metric
						label="Primary metric"
						value={metric}
						hint={direction ?? undefined}
					/>
					<Metric
						label="Split"
						value={split?.strategy ?? "—"}
						hint={split?.seed != null ? `seed ${split.seed}` : undefined}
					/>
				</MetricGroup>
				<dl className="mt-4 grid grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-x-6 gap-y-3 border-t border-line pt-3">
					<Property label="Dataset">{reference?.dataset?.name ?? "—"}</Property>
					<Property label="Dataset fingerprint">
						<span
							className="font-mono text-xs"
							title={result.dataset_fingerprint}
						>
							{result.dataset_fingerprint ?? "—"}
						</span>
					</Property>
				</dl>
			</Section>
			{warnings ? (
				warnings.map((w) => (
					<Callout key={w} tone="warning" title="Warning">
						{w}
					</Callout>
				))
			) : (
				<Callout tone="info" title="Caveats are in the report">
					This result predates caveat reporting in the comparison result. Read
					the caveats about its intervals in report.md, under Report files.
				</Callout>
			)}
			<Section
				title={`Held-out ${metric}`}
				description={`Each job's estimate on the shared held-out records, and its difference from the reference.${primaryDirection}`}
			>
				<div className="grid gap-5">
					<IntervalChart
						rows={candidates.map((c) => ({
							job: c.job_id,
							name: c.name ?? `Job #${c.job_id}`,
							reference: c.job_id === referenceId,
							estimate: c.primary?.estimate ?? null,
							interval: c.primary?.interval ?? null,
							difference: c.primary?.difference ?? null,
							differenceInterval: c.primary?.difference_interval ?? null,
						}))}
						metric={metric}
						classification={classification}
						differenceLabel={boot?.difference ?? null}
						intervalLabel={methodLabel}
						direction={direction}
					/>
					<DataTable
						aria-label={`Held-out ${metric} by job`}
						columns={columns}
						rows={candidates}
						rowKey={(c) => c.job_id}
						surface="card"
						className="-mx-4"
					/>
					<dl
						aria-label="Interval method"
						className="grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-x-6 gap-y-3 border-t border-line pt-3"
					>
						<Property label="Method">{shown(boot?.method)}</Property>
						<Property label="Confidence level">{lvl ?? "—"}</Property>
						<Property label="Resampling unit">{shown(boot?.unit)}</Property>
						<Property label="Units">{shown(boot?.units)}</Property>
						<Property label="Replicates">{shown(boot?.replicates)}</Property>
						<Property label="Bootstrap seed">
							{boot?.seed == null ? "—" : String(boot.seed)}
						</Property>
						<Property label="Difference">{shown(boot?.difference)}</Property>
					</dl>
				</div>
			</Section>
			<Section
				title="All held-out metrics"
				description={`Recomputed by the comparison from each job's held-out predictions.${metricsDirection ? ` ${metricsDirection}.` : ""}`}
				flush
			>
				<DataTable
					aria-label="All held-out metrics by job"
					columns={metricColumns}
					rows={candidates}
					rowKey={(c) => c.job_id}
					className="rounded-b-xl"
				/>
			</Section>
			<ReportExport projectId={projectId} ids={result.artifact_ids} />
			<p className="text-xs text-quiet">
				Experiment #{result.experiment_id ?? "—"} · ISD Studio{" "}
				{result.software?.isd_studio ?? "—"} · Python{" "}
				{result.software?.python ?? "—"}
			</p>
		</>
	);
}
