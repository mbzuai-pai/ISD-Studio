import { useState } from "react";
import { api, errorText, type Job, running } from "./science";

export function JobView({
	job,
	onUpdate,
}: {
	job: Job;
	onUpdate: (job: Job) => void;
}) {
	const [confirm, setConfirm] = useState(false);
	const [error, setError] = useState("");
	async function cancel() {
		try {
			onUpdate(await api<Job>("cancel", { jobId: job.id }));
			setConfirm(false);
		} catch (e) {
			setError(errorText(e));
		}
	}
	return (
		<section className="job-status" aria-label={`Job ${job.id} status`}>
			<div className="row">
				<strong>
					Job #{job.id} · {job.status}
				</strong>
				<span>{job.device}</span>
			</div>
			{running(job) && (
				<progress max={1} value={job.progress} aria-label="Job progress" />
			)}
			{job.message && <p role="status">{job.message}</p>}
			{job.error && (
				<p className="error" role="alert">
					{job.error}
				</p>
			)}
			{running(job) &&
				(!confirm ? (
					<button
						type="button"
						className="text-button"
						data-shortcut="cancel"
						title="Cancel job (⌘/Ctrl+.)"
						onClick={() => setConfirm(true)}
					>
						Cancel job
					</button>
				) : (
					<div className="row">
						<span>Stop this job?</span>
						<button type="button" onClick={() => setConfirm(false)}>
							Keep running
						</button>
						<button type="button" onClick={cancel}>
							Stop job
						</button>
					</div>
				))}
			{error && (
				<p role="alert" className="error">
					{error}
				</p>
			)}
		</section>
	);
}
