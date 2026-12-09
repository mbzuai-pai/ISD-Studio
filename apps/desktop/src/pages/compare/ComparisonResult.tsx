import { invoke } from "@tauri-apps/api/core";
import { Download, FileText } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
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
	type Bootstrap,
	type Candidate,
	type Comparison,
	count,
	coverageText,
	effective,
	exact,
	type Head,
	interval,
	intervalCell,
	intervalHeader,
	intervalNote,
	level,
	levelText,
	metricKey,
	metricName,
	percent,
	pValue,
	type ReportFile,
	reportFiles,
	signed,
	statusText,
	type Uncertainty,
	unitSources,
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

/** A titled list of properties within the method block. */
function Group({ title, children }: { title: string; children: ReactNode }) {
	const id = useId();
	return (
		<div className="grid min-w-0 content-start gap-2">
			<h4 id={id} className="m-0 text-xs font-medium text-chalk">
				{title}
			</h4>
			<dl
				aria-labelledby={id}
				className="m-0 grid grid-cols-[repeat(auto-fit,minmax(140px,1fr))] gap-x-6 gap-y-3"
			>
				{children}
			</dl>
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

/** How the uncertainty was computed, field by field as the result states it. */
function UncertaintyMethod({ u }: { u: Uncertainty }) {
	const test = u.difference?.test;
	const lvl = levelText(u.nominal_level);
	const nominal = lvl ? `${lvl} (nominal)` : "—";
	const sign =
		test?.exact_up_to_units != null
			? `Exact for real-valued differences up to ${count(test.exact_up_to_units)} differing units${test.replicates != null ? `; beyond that, ${count(test.replicates)} random sign patterns` : ""}`
			: "—";
	return (
		<div className="grid gap-x-8 gap-y-5 border-t border-line pt-4 lg:grid-cols-2">
			<Group title="Analysis unit">
				<Property label="Unit">{shown(u.unit)}</Property>
				<Property label="Chosen">
					{u.unit_source ? (unitSources[u.unit_source] ?? u.unit_source) : "—"}
				</Property>
				<Property label="Rule">{shown(u.unit_rule)}</Property>
				<Property label="Units">{shown(u.units)}</Property>
				<Property label="Effective units">
					{effective(u.effective_units)}
				</Property>
				<Property label="Records">{shown(u.records)}</Property>
				<Property label="Largest unit">
					{u.largest_share == null
						? "—"
						: `${percent(u.largest_share)} of records`}
				</Property>
			</Group>
			<Group title="Paired test">
				<Property label="Test">
					{test?.method
						? `${test.method}${test.alternative ? ` (${test.alternative})` : ""}`
						: "—"}
				</Property>
				<Property label="Null hypothesis">
					{shown(test?.null_hypothesis)}
				</Property>
				<Property label="Statistic">{shown(test?.statistic)}</Property>
				<Property label="p-values">{sign}</Property>
				<Property label="Seed">
					{u.seed == null ? "—" : String(u.seed)}
				</Property>
			</Group>
			<Group title="Score intervals">
				<Property label="Method">{shown(u.estimate?.method)}</Property>
				<Property label="Computed at">{nominal}</Property>
				<Property label="Reported">{statusText(u.estimate)}</Property>
				<Property label="Simulated coverage">
					{coverageText(u.estimate)}
				</Property>
			</Group>
			<Group title="Difference intervals">
				<Property label="Difference">
					{shown(u.difference?.definition)}
				</Property>
				<Property label="Method">{shown(u.difference?.method)}</Property>
				<Property label="Computed at">{nominal}</Property>
				<Property label="Reported">{statusText(u.difference)}</Property>
				<Property label="Simulated coverage">
					{coverageText(u.difference)}
				</Property>
			</Group>
		</div>
	);
}

/** The method of a result recorded before the `uncertainty` block, as it was stored. */
function BootstrapMethod({ boot }: { boot: Bootstrap | undefined }) {
	return (
		<dl
			aria-label="Interval method"
			className="grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-x-6 gap-y-3 border-t border-line pt-3"
		>
			<Property label="Method">{shown(boot?.method)}</Property>
			<Property label="Confidence level">{level(boot) ?? "—"}</Property>
			<Property label="Resampling unit">{shown(boot?.unit)}</Property>
			<Property label="Units">{shown(boot?.units)}</Property>
			<Property label="Replicates">{shown(boot?.replicates)}</Property>
			<Property label="Bootstrap seed">
				{boot?.seed == null ? "—" : String(boot.seed)}
			</Property>
			<Property label="Difference">{shown(boot?.difference)}</Property>
		</dl>
	);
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
 * with its interval, paired difference and sign-flip test (chart and table), how the uncertainty was computed, every
 * metric per job, and the report files. Interval headers, levels and methods come from the result: an interval is
 * labelled with a level only where the result claims one, and one it does not report is neither printed nor drawn.
 * A result recorded before the `uncertainty` block is shown with its `bootstrap` block, as it was stored.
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
	const u = result.uncertainty;
	// An older result: its bootstrap block, read as before. A current one never falls back to it.
	const boot = u ? undefined : result.bootstrap;
	const lvl = level(boot);
	const metric = result.primary_metric ?? "primary metric";
	// Which way is better, in Train's words; nothing is claimed for a result that does not name its metric.
	const direction = result.primary_metric
		? betterDirection(result.primary_metric)
		: null;
	const definition = u ? u.difference?.definition : boot?.difference;
	const oldHeader = lvl ? `${lvl} interval` : "Interval";
	const n = result.test_count;
	const classification = result.task === "classification";
	// Every warning the runtime returns, verbatim; an identical sentence twice is shown once. A result without the
	// field was stored by a runtime that did not return its caveats (null), which is not the same as none ([]).
	const warnings = Array.isArray(result.warnings)
		? [...new Set(result.warnings.filter((w) => typeof w === "string"))]
		: null;
	const isReference = (c: Candidate) => c.job_id === referenceId;

	const jobColumn: DataTableColumn<Candidate> = {
		key: "job",
		header: "Job",
		width: "104px",
		cell: (c) => (
			<span className="inline-flex items-center gap-1.5">
				<span className="font-mono text-xs text-chalk">#{c.job_id}</span>
				{isReference(c) && <Badge variant="outline">Reference</Badge>}
			</span>
		),
	};
	const headColumn: DataTableColumn<Candidate> = {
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
	};
	const estimateColumn: DataTableColumn<Candidate> = {
		key: "estimate",
		header: metric,
		numeric: true,
		cell: (c) => (
			<span title={exact(c.primary?.estimate)} className="text-chalk">
				{value(c.primary?.estimate)}
			</span>
		),
	};
	const nColumn: DataTableColumn<Candidate> = {
		key: "n",
		header: "n",
		numeric: true,
		width: "56px",
		cell: () => <span className="text-quiet">{count(n)}</span>,
	};
	const differenceCell = (c: Candidate) => (
		<span title={exact(c.primary?.difference)} className="text-chalk">
			{signed(c.primary?.difference)}
		</span>
	);

	// A current result: each job's score with its interval, then each candidate's difference from the reference with
	// its interval and paired test, the two panels of the chart as two tables.
	const scoreColumns: DataTableColumn<Candidate>[] = [
		jobColumn,
		headColumn,
		estimateColumn,
		{
			key: "interval",
			header: intervalHeader(u?.estimate),
			numeric: true,
			cell: (c) => (
				<span title={exact(c.primary?.interval)} className="text-quiet">
					{intervalCell(
						c.primary?.interval,
						u?.estimate,
						value,
						c.primary?.interval_withheld_because,
					)}
				</span>
			),
		},
		nColumn,
	];
	const differenceColumns: DataTableColumn<Candidate>[] = [
		{
			key: "job",
			header: "Job",
			width: "72px",
			cell: (c) => (
				<span className="font-mono text-xs text-chalk" title={c.name}>
					#{c.job_id}
				</span>
			),
		},
		{
			key: "difference",
			header: "Difference",
			numeric: true,
			cell: differenceCell,
		},
		{
			key: "difference_interval",
			header: intervalHeader(u?.difference),
			numeric: true,
			cell: (c) => (
				<span
					title={exact(c.primary?.difference_interval)}
					className="text-quiet"
				>
					{intervalCell(c.primary?.difference_interval, u?.difference, signed)}
				</span>
			),
		},
		{
			key: "p",
			header: "p (sign-flip)",
			numeric: true,
			cell: (c) => {
				const p = c.primary;
				const how =
					p?.p_value_exact === true
						? "exact"
						: p?.p_value_exact === false
							? "estimated"
							: null;
				return (
					<span className="inline-flex items-baseline justify-end gap-1.5">
						<span title={exact(p?.p_value)} className="text-chalk">
							{pValue(p?.p_value)}
						</span>
						{how && <span className="text-xs text-quiet">{how}</span>}
					</span>
				);
			},
		},
		{
			key: "smallest_p",
			header: "Smallest possible p",
			numeric: true,
			cell: (c) => (
				<span title={exact(c.primary?.smallest_p)} className="text-quiet">
					{pValue(c.primary?.smallest_p)}
				</span>
			),
		},
		{
			key: "differing_units",
			header: "Units that differ",
			numeric: true,
			cell: (c) => (
				<span className="text-quiet">{count(c.primary?.differing_units)}</span>
			),
		},
	];

	// An older result, as it was shown when it was stored: one table with the bootstrap's intervals.
	const columns: DataTableColumn<Candidate>[] = [
		jobColumn,
		headColumn,
		estimateColumn,
		{
			key: "interval",
			header: oldHeader,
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
				isReference(c) ? (
					<span className="text-quiet">reference</span>
				) : (
					differenceCell(c)
				),
		},
		{
			key: "difference_interval",
			header: oldHeader,
			numeric: true,
			cell: (c) =>
				isReference(c) ? (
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
		nColumn,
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

	const lower = direction === "lower is better";
	// The sign only reads one way when the difference is the one the runtime defines.
	const sign =
		direction && definition === "candidate minus reference"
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
	const rows = candidates.map((c) => ({
		job: c.job_id,
		name: c.name ?? `Job #${c.job_id}`,
		reference: isReference(c),
		estimate: c.primary?.estimate ?? null,
		interval: c.primary?.interval ?? null,
		difference: c.primary?.difference ?? null,
		differenceInterval: c.primary?.difference_interval ?? null,
	}));
	const drawn = rows.some((r) => r.interval || r.differenceInterval);
	const methodLabel =
		[lvl, boot?.method].filter(Boolean).join(" ") || "Interval";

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
			{!u && boot && (
				<Callout tone="info" title="Recorded by an earlier version">
					Shown as it was stored, with the method that produced it; its
					intervals are not recomputed. Compare the heads again for the paired
					sign-flip test.
				</Callout>
			)}
			<Section
				title={`Held-out ${metric}`}
				description={`Each job's estimate on the shared held-out records, and its difference from the reference${u ? ", with the paired sign-flip test of each difference" : ""}.${primaryDirection}`}
			>
				<div className="grid gap-5">
					<IntervalChart
						rows={rows}
						metric={metric}
						classification={classification}
						differenceLabel={definition ?? null}
						intervalLabel={u ? (drawn ? "Interval" : null) : methodLabel}
						estimateNote={u ? intervalNote(u.estimate) : null}
						differenceNote={u ? intervalNote(u.difference) : null}
						direction={direction}
					/>
					<DataTable
						aria-label={`Held-out ${metric} by job`}
						columns={u ? scoreColumns : columns}
						rows={candidates}
						rowKey={(c) => c.job_id}
						surface="card"
						className="-mx-4"
					/>
					{u && (
						<div className="grid gap-1.5">
							<h4 className="m-0 text-xs font-medium text-chalk">
								Differences from reference job #{referenceId ?? "—"}
								<span className="font-normal text-quiet">
									{" "}
									· {definition ?? "—"}
								</span>
							</h4>
							<DataTable
								aria-label={`Differences from reference job #${referenceId ?? "—"}`}
								caption={`${metric} difference (${definition ?? "—"}) and the paired sign-flip test of each`}
								columns={differenceColumns}
								rows={candidates.filter((c) => !isReference(c))}
								rowKey={(c) => c.job_id}
								surface="card"
								className="-mx-4"
							/>
						</div>
					)}
					{u ? <UncertaintyMethod u={u} /> : <BootstrapMethod boot={boot} />}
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
