import {
	ArrowUpRight,
	CircleExclamationPoint,
	Cpu,
	ListChecks,
} from "lucide-react";
import { useState } from "react";
import { jobPage } from "@/app/nav";
import {
	Button,
	DataTable,
	type DataTableColumn,
	EmptyState,
	PageHeader,
	Popover,
	PopoverClose,
	PopoverContent,
	PopoverTrigger,
	Progress,
	Section,
	SegmentedControl,
	StatusPill,
	toast,
} from "@/components";
import {
	api,
	errorText,
	type Job,
	operationLabel,
	type PageName,
	running,
} from "@/science";

type Filter = "all" | "active" | "succeeded" | "failed" | "cancelled";

const matches: Record<Filter, (j: Job) => boolean> = {
	all: () => true,
	active: running,
	succeeded: (j) => j.status === "succeeded",
	failed: (j) => j.status === "failed",
	cancelled: (j) => j.status === "cancelled",
};

function CancelJob({
	job,
	onUpdate,
}: {
	job: Job;
	onUpdate: (job: Job) => void;
}) {
	const [busy, setBusy] = useState(false);
	async function cancel() {
		setBusy(true);
		try {
			onUpdate(await api<Job>("cancel", { jobId: job.id }));
		} catch (e) {
			toast.error(`Could not stop job #${job.id}`, {
				description: errorText(e),
			});
		} finally {
			setBusy(false);
		}
	}
	return (
		<Popover>
			<PopoverTrigger asChild>
				<Button
					size="sm"
					variant="ghost"
					aria-label={`Cancel job ${job.id}`}
					// ⌘/Ctrl+. opens the confirmation for the newest running job, as on main.
					data-shortcut="cancel"
				>
					Cancel
				</Button>
			</PopoverTrigger>
			<PopoverContent align="end" className="w-60 p-3">
				<p className="text-sm font-medium text-chalk">Stop job #{job.id}?</p>
				<p className="mt-0.5 text-xs text-quiet">
					{operationLabel(job.operation)} will stop where it is.
				</p>
				<div className="mt-3 flex justify-end gap-1.5">
					<PopoverClose asChild>
						<Button size="sm" variant="ghost">
							Keep running
						</Button>
					</PopoverClose>
					<Button size="sm" variant="danger" loading={busy} onClick={cancel}>
						Stop job
					</Button>
				</div>
			</PopoverContent>
		</Popover>
	);
}

export function Jobs({
	jobs,
	projectName,
	onUpdate,
	onOpen,
	onNavigate,
}: {
	jobs: Job[];
	projectName: string | null;
	onUpdate: (job: Job) => void;
	onOpen: (job: Job) => void;
	onNavigate: (page: PageName) => void;
}) {
	const [filter, setFilter] = useState<Filter>("all");
	const count = (f: Filter) => jobs.filter(matches[f]).length;
	const shown = jobs.filter(matches[filter]);
	const active = count("active");
	const columns: DataTableColumn<Job>[] = [
		{
			key: "status",
			header: "Status",
			width: "132px",
			cell: (j) => <StatusPill status={j.status} />,
		},
		{
			key: "id",
			header: "Job",
			width: "64px",
			mono: true,
			cell: (j) => <span className="text-quiet">#{j.id}</span>,
		},
		{
			key: "operation",
			header: "Operation",
			cell: (j) => (
				<span className="whitespace-nowrap" title={j.operation}>
					{operationLabel(j.operation)}
				</span>
			),
		},
		{
			key: "message",
			header: "Details",
			cell: (j) =>
				j.error ? (
					<span className="flex min-w-0 items-center gap-1.5" title={j.error}>
						<CircleExclamationPoint
							aria-hidden
							className="size-3.5 shrink-0 text-danger"
						/>
						<span className="truncate text-chalk">{j.error}</span>
					</span>
				) : (
					<span className="block truncate text-quiet" title={j.message}>
						{j.message || "—"}
					</span>
				),
			className: "max-w-0 w-[36%]",
		},
		{
			key: "device",
			header: "Device",
			width: "104px",
			cell: (j) => (
				<span className="inline-flex items-center gap-1 font-mono text-xs text-quiet">
					<Cpu aria-hidden className="size-3.5" />
					{j.device}
				</span>
			),
		},
		{
			key: "progress",
			header: "Progress",
			width: "136px",
			cell: (j) =>
				running(j) ? (
					<span className="flex items-center gap-2">
						<Progress
							value={j.status === "queued" ? null : j.progress}
							aria-label={`Job ${j.id} progress`}
							className="w-16"
						/>
						<span className="text-xs tabular-nums text-quiet">
							{Math.round(j.progress * 100)}%
						</span>
					</span>
				) : (
					<span className="text-xs tabular-nums text-quiet">
						{Math.round(j.progress * 100)}%
					</span>
				),
		},
	];
	return (
		<>
			<PageHeader
				eyebrow="Workspace"
				title="Jobs"
				description={
					<>
						<span className="text-chalk">{active} running</span> · {jobs.length}{" "}
						recorded
						{projectName ? ` in ${projectName}` : ""}. Runs continue while you
						work on other pages.
					</>
				}
				actions={
					jobs.length > 0 && (
						<SegmentedControl
							aria-label="Filter jobs"
							value={filter}
							onValueChange={setFilter}
							items={[
								{ value: "all", label: "All", count: jobs.length },
								{ value: "active", label: "Running", count: active },
								{
									value: "succeeded",
									label: "Succeeded",
									count: count("succeeded"),
								},
								{ value: "failed", label: "Failed", count: count("failed") },
								{
									value: "cancelled",
									label: "Cancelled",
									count: count("cancelled"),
								},
							]}
						/>
					)
				}
			/>
			{jobs.length === 0 ? (
				<Section>
					<EmptyState
						icon={<ListChecks />}
						title="No runs yet"
						description="Predictions, training and Atlas inspections you start appear here with their status, device and progress."
						action={
							<Button onClick={() => onNavigate("Predict")}>
								Go to Predict
								<ArrowUpRight />
							</Button>
						}
					/>
				</Section>
			) : (
				<Section flush aria-label="Runs">
					<DataTable
						aria-label="Runs"
						columns={columns}
						rows={shown}
						rowKey={(j) => j.id}
						onRowClick={(j) => jobPage(j.operation) !== "Jobs" && onOpen(j)}
						rowAction={(j) => (
							<span className="inline-flex items-center gap-1">
								{running(j) && <CancelJob job={j} onUpdate={onUpdate} />}
								{jobPage(j.operation) !== "Jobs" && (
									<Button size="sm" variant="ghost" onClick={() => onOpen(j)}>
										Open in {jobPage(j.operation)}
										<ArrowUpRight />
									</Button>
								)}
							</span>
						)}
						empty={
							<EmptyState
								size="inline"
								title={`No ${filter === "active" ? "running" : filter} runs`}
								description="Choose another filter to see the rest."
							/>
						}
						className="rounded-xl"
					/>
				</Section>
			)}
		</>
	);
}
