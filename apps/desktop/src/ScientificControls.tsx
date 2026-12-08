import { type ReactNode, useEffect, useRef, useState } from "react";
import type { Job } from "./science";

export function ScientificControls({
	title,
	job,
	children,
}: {
	title: string;
	job: Job | null;
	children: ReactNode;
}) {
	const [open, setOpen] = useState(true);
	const jobId = job?.id;
	const last = useRef(jobId);
	useEffect(() => {
		if (jobId !== last.current) {
			last.current = jobId;
			if (jobId && window.matchMedia("(max-width: 1199px)").matches)
				setOpen(false);
		}
	}, [jobId]);
	return (
		<details
			className="panel pad controls"
			open={open}
			onToggle={(e) => setOpen(e.currentTarget.open)}
		>
			<summary>{title}</summary>
			{children}
		</details>
	);
}
