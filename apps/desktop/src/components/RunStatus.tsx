import { CircleExclamationPoint, Cpu } from "lucide-react";
import { useState } from "react";
import { cn } from "@/lib/utils";
import { api, errorText, type Job, operationLabel, running } from "@/science";
import { runStates, StatusIcon } from "./StatusPill";
import { Button } from "./ui/button";
import { Kbd } from "./ui/kbd";
import { Progress } from "./ui/progress";
import { Tooltip } from "./ui/tooltip";

export type RunStatusProps = {
	job: Job;
	/** Receives the job after a cancel request. */
	onUpdate: (job: Job) => void;
	/** Show the operation name before the message (useful outside its own page). */
	showOperation?: boolean;
	className?: string;
};

/**
 * One strip for a job's state: status glyph, "Job #n · state", message, device, progress along the bottom edge, and
 * Cancel job with a confirm step (⌘/Ctrl+. through data-shortcut="cancel"). Errors appear below as an alert.
 */
export function RunStatus({
	job,
	onUpdate,
	showOperation,
	className,
}: RunStatusProps) {
	const [confirm, setConfirm] = useState(false);
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	const active = running(job);
	async function cancel() {
		setBusy(true);
		try {
			onUpdate(await api<Job>("cancel", { jobId: job.id }));
			setConfirm(false);
		} catch (e) {
			setError(errorText(e));
		} finally {
			setBusy(false);
		}
	}
	const meta = runStates[job.status];
	return (
		<section
			data-slot="run-status"
			aria-label={`Job ${job.id} status`}
			className={cn(
				"relative min-w-0 overflow-hidden rounded-xl border border-line bg-card",
				className,
			)}
		>
			<div className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5">
				<StatusIcon status={job.status} className="size-4" />
				<p className="whitespace-nowrap text-sm font-medium text-chalk">
					Job #{job.id} <span className="text-quiet">·</span>{" "}
					<span className={meta.tone}>{job.status}</span>
				</p>
				{showOperation && (
					<span className="text-sm text-quiet">
						{operationLabel(job.operation)}
					</span>
				)}
				{job.message && (
					<p
						role="status"
						className="min-w-0 flex-1 truncate text-sm text-quiet"
						title={job.message}
					>
						{job.message}
					</p>
				)}
				<span className="ml-auto flex items-center gap-3">
					{active && (
						<span className="text-xs tabular-nums text-quiet">
							{Math.round(job.progress * 100)}%
						</span>
					)}
					<span
						className="inline-flex items-center gap-1 font-mono text-xs text-quiet"
						title="Device"
					>
						<Cpu aria-hidden className="size-3.5" />
						{job.device}
					</span>
					{active &&
						(!confirm ? (
							<Tooltip content="Cancel job" shortcut={<Kbd mod>.</Kbd>}>
								<Button
									size="sm"
									variant="ghost"
									data-shortcut="cancel"
									onClick={() => setConfirm(true)}
								>
									Cancel job
								</Button>
							</Tooltip>
						) : (
							<span className="flex items-center gap-1.5">
								<span className="text-xs text-chalk">Stop this job?</span>
								<Button
									size="sm"
									variant="ghost"
									onClick={() => setConfirm(false)}
								>
									Keep running
								</Button>
								<Button
									size="sm"
									variant="danger"
									loading={busy}
									onClick={cancel}
								>
									Stop job
								</Button>
							</span>
						))}
				</span>
			</div>
			{active && (
				<Progress
					value={job.status === "queued" ? null : job.progress}
					size="xs"
					aria-label="Job progress"
					className="absolute inset-x-0 bottom-0 rounded-none bg-transparent"
				/>
			)}
			{(job.error || error) && (
				<div
					role="alert"
					className="flex items-start gap-2 border-t border-line bg-danger/5 px-4 py-2.5 text-sm"
				>
					<CircleExclamationPoint
						aria-hidden
						className="mt-0.5 size-4 shrink-0 text-danger"
					/>
					<p className="min-w-0 break-words text-chalk">{job.error || error}</p>
				</div>
			)}
		</section>
	);
}
