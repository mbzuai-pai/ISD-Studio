import { Ban, Check, LoaderCircle, X } from "lucide-react";
import { cn } from "@/lib/utils";

export type RunState =
	| "queued"
	| "running"
	| "succeeded"
	| "failed"
	| "cancelled";

/** Display label and text colour of each run state. Running is an active state: the words' colour and a glyph that turns. */
export const runStates: Record<
	RunState,
	{ label: string; tone: string; soft: string }
> = {
	queued: { label: "Queued", tone: "text-quiet", soft: "bg-ink-3 border-line" },
	running: {
		label: "Running",
		tone: "text-chalk",
		soft: "bg-ink-3 border-line-2",
	},
	succeeded: {
		label: "Succeeded",
		tone: "text-success",
		soft: "bg-success/10 border-success/20",
	},
	failed: {
		label: "Failed",
		tone: "text-danger",
		soft: "bg-danger-wash border-danger/25",
	},
	cancelled: {
		label: "Cancelled",
		tone: "text-quiet",
		soft: "bg-ink-3 border-line",
	},
};

/** The glyph of a run state: a hollow dot (queued), a spinner (running), a check, a cross or a stop sign. */
export function StatusIcon({
	status,
	className,
}: {
	status: RunState;
	className?: string;
}) {
	const tone = runStates[status].tone;
	const base = cn("size-3.5 shrink-0", tone, className);
	if (status === "running")
		return <LoaderCircle aria-hidden className={cn(base, "animate-spin")} />;
	if (status === "queued")
		return (
			<span aria-hidden className={cn("grid place-items-center", base)}>
				<span className="size-2 rounded-full border-[1.5px] border-current" />
			</span>
		);
	if (status === "succeeded")
		return (
			<span
				aria-hidden
				className={cn(
					"grid place-items-center rounded-full bg-success/15",
					base,
				)}
			>
				<Check className="size-2.5" strokeWidth={3} />
			</span>
		);
	if (status === "failed")
		return (
			<span
				aria-hidden
				className={cn(
					"grid place-items-center rounded-full bg-danger/15",
					base,
				)}
			>
				<X className="size-2.5" strokeWidth={3} />
			</span>
		);
	return <Ban aria-hidden className={base} />;
}

export type StatusPillProps = {
	status: RunState;
	/** Replace the default word ("Running") with your own, e.g. "Running · 40%". */
	label?: string;
	/** `pill` (default) has a soft fill; `plain` is the glyph and the word only, for dense rows. */
	variant?: "pill" | "plain";
	className?: string;
};

/** The state of a job or run, as a glyph plus a word. Never colour alone. */
export function StatusPill({
	status,
	label,
	variant = "pill",
	className,
}: StatusPillProps) {
	const meta = runStates[status];
	return (
		<span
			data-slot="status-pill"
			data-status={status}
			className={cn(
				"inline-flex items-center gap-1.5 whitespace-nowrap text-xs font-medium",
				variant === "pill" &&
					cn("h-6 rounded-full border pl-1.5 pr-2.5", meta.soft),
				meta.tone,
				className,
			)}
		>
			<StatusIcon status={status} />
			<span
				className={
					status === "running"
						? "text-chalk"
						: status === "queued" || status === "cancelled"
							? "text-chalk/80"
							: undefined
				}
			>
				{label ?? meta.label}
			</span>
		</span>
	);
}
