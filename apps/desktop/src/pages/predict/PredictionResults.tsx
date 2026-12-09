import { CircleSlash } from "lucide-react";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import {
	Callout,
	CollapsibleSection,
	DataTable,
	EmptyState,
	Kbd,
	Section,
	Skeleton,
} from "@/components";
import { ExportResults } from "@/ExportResults";
import { isPageShortcut } from "@/lib/shortcuts";
import { type Job, type Model, running, workflowNames } from "@/science";
import { kindOf, type OutputRecord } from "./outputs";
import { type Property, PropertyList, resultProperties } from "./PropertyList";
import {
	precisionKeys,
	precisionProperties,
	reportsPrecision,
	resultWarnings,
} from "./precision";
import { RecordInspector } from "./RecordInspector";
import { resultColumns } from "./resultColumns";

/**
 * The results of the page's latest prediction job: the runtime's warnings, the records table with the selected
 * record's inspector, the provenance and export, or the running, cancelled and failed states. Kept apart from the
 * setup column (and memoised) so that moving the selection re-renders only this, and editing the setup does not
 * re-render the table.
 */
export const PredictionResults = memo(function PredictionResults({
	job,
	models,
	model,
	onAtlas,
}: {
	job: Job;
	models: Model[];
	/** The model chosen in the setup, named when the result does not say which model it used. */
	model?: string;
	onAtlas: (sequence: string) => void;
}) {
	const [selectedId, setSelectedId] = useState("");
	const result = job.result;
	const output = useMemo(() => {
		const reported = (result?.records ??
			result?.predictions ??
			[]) as OutputRecord[];
		const inputRecords = (job.parameters?.records ?? []) as {
			id: string;
			sequence: string;
		}[];
		const seqById = new Map(inputRecords.map((r) => [r.id, r.sequence]));
		return reported.map((r) =>
			r.sequence == null && seqById.has(String(r.id))
				? { ...r, sequence: seqById.get(String(r.id)) }
				: r,
		);
	}, [result, job.parameters]);
	const selected = output.find((x) => String(x.id) === selectedId) ?? output[0];
	const kind = kindOf(output[0]);
	const results = useRef<HTMLDivElement>(null);
	const keyed = useRef(false);
	useEffect(() => {
		function selectRow(e: KeyboardEvent) {
			if (e.key !== "j" && e.key !== "k") return;
			// Not from the sidebar, a dialog or a menu (isPageShortcut), and not while typing or choosing in the setup.
			if (!isPageShortcut(e) || e.metaKey || e.ctrlKey || e.altKey) return;
			if (
				e.target instanceof Element &&
				e.target.closest("input,textarea,select,[contenteditable=true]")
			)
				return;
			if (!selected) return;
			const i = output.indexOf(selected);
			const next =
				output[
					Math.max(0, Math.min(output.length - 1, i + (e.key === "j" ? 1 : -1)))
				];
			if (next) {
				e.preventDefault();
				keyed.current = true;
				setSelectedId(String(next.id));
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
	// The same column objects for the same kind, so the memoised cells keep their identity.
	const columns = useMemo(() => resultColumns(kind, output), [kind, output]);

	if (!output.length)
		return running(job) ? (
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
			</Section>
		);

	const provenance = Object.fromEntries(
		Object.entries(result ?? {}).filter(
			([key]) => !["records", "predictions", "device"].includes(key),
		),
	);
	// The device the run used, as the result reports it; the job's own device only when it differs.
	const reported = result?.device;
	const device =
		reported != null && reported !== "" ? String(reported) : job.device;
	const requested = job.device && job.device !== device ? job.device : null;
	const source =
		job.operation === "models.apply_probe"
			? `Trained head #${String(result?.artifact_id ?? "")}`
			: (workflowNames[String(result?.workflow)] ??
				String(result?.workflow ?? "Released head"));
	const properties: Property[] = [
		{ label: "Job", value: `#${job.id}` },
		...resultProperties(
			Object.fromEntries(
				Object.entries(provenance).filter(
					([key]) => !precisionKeys.includes(key),
				),
			),
		),
		{ label: "Device", value: device, mono: true },
		...(requested
			? [{ label: "Requested device", value: requested, mono: true }]
			: []),
		// Always for a released head ("Unknown" from older runtimes); for a trained head only if its result reports them.
		...(result &&
		(job.operation === "models.predict" || reportsPrecision(result))
			? precisionProperties(result)
			: []),
	];
	const warnings = resultWarnings(result);

	return (
		<>
			{warnings.map((warning) => (
				<Callout key={warning} tone="warning" title="Warning">
					{warning}
				</Callout>
			))}
			<Section
				title="Prediction results"
				description={`${output.length.toLocaleString("en-US")} records · ${source} · ${String(result?.model ?? model ?? "")}`}
				actions={
					<ExportResults
						key={job.id}
						records={output}
						selected={selectedKey}
						provenance={{
							...provenance,
							job_id: job.id,
							device,
							...(requested ? { requested_device: requested } : {}),
							project_id: job.project_id,
							backbone_license:
								models.find(
									(m) => m.id === result?.model || m.source === result?.model,
								)?.license ?? "See provider terms",
						}}
					/>
				}
				flush
			>
				<div ref={results} className="@container/results border-line border-t">
					<div className="grid [--results-height:360px] min-[1200px]:@[44rem]/results:grid-cols-[minmax(0,1fr)_320px] min-[1200px]:@[44rem]/results:[--results-height:600px]">
						<DataTable
							aria-label="Prediction results"
							columns={columns}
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
						<PropertyList items={properties} />
					</CollapsibleSection>
				</div>
			</Section>
		</>
	);
});
