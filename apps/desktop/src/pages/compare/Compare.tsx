import { ArrowUpRight, FolderOpen, Scale } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
	Button,
	Callout,
	Checkbox,
	EmptyState,
	Field,
	Input,
	NativeSelect,
	PageHeader,
	RunStatus,
	Section,
	Workbench,
} from "@/components";
import { cn } from "@/lib/utils";
import {
	type Detail,
	errorText,
	type Job,
	type PageName,
	running,
	type Submit,
} from "@/science";
import { ComparisonResult } from "./ComparisonResult";
import {
	COMPARE,
	type Comparison,
	finishedHeads,
	type Head,
	metricName,
	mismatches,
	NOT_COMPARABLE,
	type Uncertainty,
	value,
} from "./model";

export type CompareProps = {
	project: Detail | null;
	/** The current project's jobs, newest first. */
	jobs: Job[];
	/** The comparison to show: the one just submitted or opened from Jobs, else the newest. */
	job: Job | null;
	submit: Submit;
	onUpdate: (job: Job) => void;
	onNavigate: (page: PageName) => void;
};

/** The runtime's default name (CompareRequest.name), used when the field is left empty. */
const DEFAULT_NAME = "Held-out comparison";

type Unit = "split" | "record" | "group";
/** The analysis units a comparison accepts, with what docs/development/bench-probes.md says each one does. */
const units: { value: Unit; label: string; hint: string }[] = [
	{
		value: "split",
		label: "Follow the split",
		hint: "A unit is a group of held-out records that the split kept together, or a single record.",
	},
	{
		value: "record",
		label: "Records",
		hint: "Treats every held-out record as independent.",
	},
	{
		value: "group",
		label: "Groups",
		hint: "Uses the imported group labels and requires one for every held-out record.",
	},
];
const isUnit = (v: unknown): v is Unit => units.some((u) => u.value === v);

/** The unit a result was asked for: the one it used when requested, else the split's (the default). */
function unitChoice(u: Uncertainty) {
	return u.unit_source === "requested" ? u.unit : "split";
}

function primaryOf(head: Head) {
	const key = head.task === "regression" ? "rmse" : "accuracy";
	return key in head.metrics
		? `${metricName(key)} ${value(head.metrics[key])}`
		: null;
}

function HeadOption({
	head,
	checked,
	onChange,
}: {
	head: Head;
	checked: boolean;
	onChange: (checked: boolean) => void;
}) {
	const id = useId();
	const n = head.heldOut?.size;
	const detail = [head.model, head.architecture, primaryOf(head)]
		.filter(Boolean)
		.join(" · ");
	const data = [
		head.dataset,
		head.split?.strategy
			? `${head.split.strategy}, seed ${head.split.seed ?? "—"}`
			: null,
		n != null ? `n = ${n}` : null,
	]
		.filter(Boolean)
		.join(" · ");
	return (
		<li
			className={cn(
				"flex items-start gap-2.5 rounded-md px-2 py-1.5 transition-colors duration-150 hover:bg-ink-3",
				checked && "bg-ink-3",
			)}
		>
			<Checkbox
				id={id}
				checked={checked}
				onCheckedChange={(v) => onChange(v === true)}
				className="mt-0.5"
			/>
			<label htmlFor={id} className="grid min-w-0 flex-1 cursor-pointer">
				<span className="flex min-w-0 items-baseline gap-1.5 text-sm text-chalk">
					<span className="font-mono text-xs text-quiet">#{head.job.id}</span>
					<span className="truncate" title={head.name}>
						{head.name}
					</span>
				</span>
				<span className="truncate text-xs text-quiet" title={detail}>
					{detail || "—"}
				</span>
				<span className="truncate text-xs text-quiet" title={data}>
					{data || "—"}
				</span>
			</label>
		</li>
	);
}

/**
 * Compare finished probe heads on their shared held-out records (`bench.compare`): pick the jobs, the reference and
 * the unit of analysis, run the comparison as a job, read the paired estimates, tests and intervals exactly as the
 * runtime reports them, and save the four report files.
 */
export function Compare({
	project,
	jobs,
	job,
	submit,
	onUpdate,
	onNavigate,
}: CompareProps) {
	const heads = useMemo(() => finishedHeads(jobs), [jobs]);
	const [selected, setSelected] = useState<number[]>([]);
	const [reference, setReference] = useState<number | null>(null);
	const [name, setName] = useState("");
	const [seed, setSeed] = useState("42");
	const [unit, setUnit] = useState<Unit>("split");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	// Jobs of the comparison on screen that are no longer finished training jobs here, so not selected.
	const [unavailable, setUnavailable] = useState<{
		comparison: number;
		jobs: number[];
	} | null>(null);
	// The setup shows how the comparison on screen was made: whenever another comparison is shown (opened from
	// Jobs, or just submitted), take its jobs, reference, name, seed and unit. Edits stay until the next one. If some
	// of its jobs are gone, select the rest, say which are missing, and drop its name: it is not the same comparison.
	// A comparison requested before the unit followed the split named them bootstrap_seed and bootstrap_unit, which
	// the runtime still reads with their old meaning: bootstrap_unit was an explicit choice of unit. A request that
	// named neither ran with that version's defaults, which its result records, so the result is the fallback.
	const shown = useRef<number | null>(null);
	useEffect(() => {
		if (!job || shown.current === job.id) return;
		shown.current = job.id;
		const p = job.parameters ?? {};
		const ids = Array.isArray(p.job_ids)
			? p.job_ids.filter((id): id is number => typeof id === "number")
			: [];
		const available = ids.filter((id) => heads.some((h) => h.job.id === id));
		const missing = ids.filter((id) => !available.includes(id));
		setSelected(available);
		setReference(available[0] ?? null);
		setName(typeof p.name === "string" && !missing.length ? p.name : "");
		const stored =
			job.status === "succeeded" ? (job.result as Comparison) : null;
		const recorded = stored?.uncertainty
			? { unit: unitChoice(stored.uncertainty), seed: stored.uncertainty.seed }
			: { unit: stored?.bootstrap?.unit, seed: stored?.bootstrap?.seed };
		setSeed(String(p.seed ?? p.bootstrap_seed ?? recorded.seed ?? 42));
		const chosen = p.unit ?? p.bootstrap_unit ?? recorded.unit;
		setUnit(isUnit(chosen) ? chosen : "split");
		setUnavailable(
			missing.length ? { comparison: job.id, jobs: missing } : null,
		);
	}, [job, heads]);

	const chosen = selected
		.map((id) => heads.find((h) => h.job.id === id))
		.filter((h): h is Head => !!h);
	const ref =
		chosen.find((h) => h.job.id === reference) ?? chosen[0] ?? undefined;
	const others = chosen.filter((h) => h !== ref);
	const problems = ref ? mismatches(ref, others) : [];
	// A whole number that survives the trip to the runtime exactly (JSON numbers beyond 2^53 do not).
	const seedValid =
		/^-?\d+$/.test(seed.trim()) && Number.isSafeInteger(Number(seed.trim()));
	const ready =
		!!project && chosen.length >= 2 && !problems.length && seedValid && !busy;

	function toggle(id: number, on: boolean) {
		setSelected((s) => (on ? [...s, id] : s.filter((x) => x !== id)));
	}
	async function run(e?: React.FormEvent) {
		e?.preventDefault();
		if (!ready || !ref) return;
		setError("");
		setBusy(true);
		try {
			await submit(
				COMPARE,
				{
					job_ids: [ref.job.id, ...others.map((h) => h.job.id)],
					...(name.trim() ? { name: name.trim() } : {}),
					unit,
					seed: Number(seed.trim()),
				},
				"cpu",
			);
		} catch (err) {
			setError(errorText(err));
		} finally {
			setBusy(false);
		}
	}

	const header = (
		<PageHeader
			eyebrow="Models"
			title="Compare"
			description="Compare finished probe heads on the held-out records they share, and save the comparison as report files."
		/>
	);
	if (!project)
		return (
			<>
				{header}
				<Section>
					<EmptyState
						icon={<FolderOpen />}
						title="Open a project to compare its heads"
						description="Comparisons use the probe-training jobs of one project."
						action={
							<Button onClick={() => onNavigate("Projects")}>
								Go to Projects
								<ArrowUpRight />
							</Button>
						}
					/>
				</Section>
			</>
		);

	const note = !chosen.length
		? "Select at least two finished training jobs."
		: chosen.length === 1
			? "Select at least one more training job."
			: problems.length
				? "These jobs cannot be compared."
				: !seedValid
					? "Enter a whole-number seed."
					: `Compares ${chosen.length} heads against job #${ref?.job.id}.${unavailable ? ` Not the same heads as job #${unavailable.comparison}.` : ""}`;
	const result =
		job?.status === "succeeded" ? (job.result as Comparison | null) : null;

	return (
		<>
			{header}
			<form onSubmit={run}>
				<Workbench
					configTitle="Comparison setup"
					configDescription={`${heads.length} finished training job${heads.length === 1 ? "" : "s"} in ${project.name}`}
					config={
						<>
							<fieldset className="grid min-w-0 gap-1.5">
								<legend className="mb-1.5 text-xs font-medium text-quiet">
									Heads to compare
								</legend>
								{heads.length ? (
									<ul
										aria-label="Finished training jobs"
										className="-mx-2 grid gap-0.5"
									>
										{heads.map((h) => (
											<HeadOption
												key={h.job.id}
												head={h}
												checked={selected.includes(h.job.id)}
												onChange={(on) => toggle(h.job.id, on)}
											/>
										))}
									</ul>
								) : (
									<p className="text-sm text-quiet">
										No finished probe-training jobs yet.
									</p>
								)}
							</fieldset>
							{unavailable && (
								<Callout
									tone="warning"
									title={`Not every head of job #${unavailable.comparison} is available`}
								>
									{unavailable.jobs.map((id) => `#${id}`).join(", ")}{" "}
									{unavailable.jobs.length === 1 ? "is" : "are"} no longer a
									finished training job in this project, so{" "}
									{unavailable.jobs.length === 1 ? "it is" : "they are"} not
									selected. A new comparison uses only the heads selected here.
								</Callout>
							)}
							{problems.length > 0 && (
								<Callout tone="warning" title={NOT_COMPARABLE}>
									<ul className="grid gap-0.5">
										{problems.map((p) => (
											<li key={p.job}>
												Job #{p.job} differs from reference job #{ref?.job.id}{" "}
												in {p.what.join(", ")}.
											</li>
										))}
									</ul>
								</Callout>
							)}
							<Field
								label="Reference job"
								hint="Differences are reported against this job."
							>
								<NativeSelect
									value={ref?.job.id ?? ""}
									disabled={chosen.length < 2}
									onChange={(e) => setReference(Number(e.target.value))}
								>
									{!chosen.length && <option value="">—</option>}
									{chosen.map((h) => (
										<option key={h.job.id} value={h.job.id}>
											#{h.job.id} · {h.name}
										</option>
									))}
								</NativeSelect>
							</Field>
							<Field label="Report name" aside="Optional">
								<Input
									value={name}
									placeholder={DEFAULT_NAME}
									onChange={(e) => setName(e.target.value)}
								/>
							</Field>
							<Field
								label="Unit of analysis"
								hint={units.find((u) => u.value === unit)?.hint}
							>
								<NativeSelect
									value={unit}
									onChange={(e) => {
										if (isUnit(e.target.value)) setUnit(e.target.value);
									}}
								>
									{units.map((u) => (
										<option key={u.value} value={u.value}>
											{u.label}
										</option>
									))}
								</NativeSelect>
							</Field>
							<Field
								label="Seed"
								hint="Seeds the random sign patterns of the test when it is not exact."
								error={seedValid ? undefined : "Use a whole number."}
							>
								<Input
									value={seed}
									inputMode="numeric"
									mono
									onChange={(e) => setSeed(e.target.value)}
								/>
							</Field>
						</>
					}
					action={
						<Button
							type="submit"
							variant="primary"
							data-shortcut="run"
							title="Compare heads (⌘/Ctrl+↵)"
							disabled={!ready}
							loading={busy}
						>
							<Scale />
							Compare heads
						</Button>
					}
					actionNote={note}
				>
					{error && (
						<Callout tone="danger" title="The comparison could not start">
							{error}
						</Callout>
					)}
					{job && <RunStatus job={job} onUpdate={onUpdate} />}
					{job && running(job) && (
						<Section>
							<EmptyState
								icon={<Scale />}
								title="Comparing heads"
								description="The paired estimates, tests, intervals and report files appear here when the job finishes."
							/>
						</Section>
					)}
					{result ? (
						<ComparisonResult
							key={job?.id}
							result={result}
							heads={heads}
							projectId={job?.project_id ?? project.id}
						/>
					) : (
						!job &&
						(heads.length < 2 ? (
							<Section>
								<EmptyState
									icon={<Scale />}
									title="Nothing to compare yet"
									description="A comparison needs at least two finished probe-training jobs in this project, trained on the same held-out records."
									action={
										<Button onClick={() => onNavigate("Train")}>
											Go to Train
											<ArrowUpRight />
										</Button>
									}
								/>
							</Section>
						) : (
							<Section>
								<EmptyState
									icon={<Scale />}
									title="No comparison yet"
									description="Select two or more heads trained on the same held-out records, then compare them."
								/>
							</Section>
						))
					)}
				</Workbench>
			</form>
		</>
	);
}
