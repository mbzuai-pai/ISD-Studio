import { ArrowDownRight, ArrowUpRight } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export type MetricProps = {
	label: ReactNode;
	/** The value as shown (already formatted). */
	value: ReactNode;
	unit?: ReactNode;
	/** The unrounded value, shown as a tooltip (title) on the number. */
	exact?: string | number;
	/** A reference to compare with, e.g. a training-only baseline. */
	baseline?: {
		label: string;
		value: number;
		current: number;
		format?: (n: number) => string;
	};
	hint?: ReactNode;
	size?: "md" | "lg";
	className?: string;
};

/** One number with its label: held-out accuracy, record count, nucleotides. Values use tabular figures. */
export function Metric({
	label,
	value,
	unit,
	exact,
	baseline,
	hint,
	size = "md",
	className,
}: MetricProps) {
	const delta = baseline ? baseline.current - baseline.value : 0;
	const fmt =
		baseline?.format ?? ((n: number) => Number(n.toPrecision(3)).toString());
	return (
		<div
			data-slot="metric"
			className={cn("grid min-w-0 content-start gap-1", className)}
		>
			<dt className="eyebrow truncate">{label}</dt>
			<dd className="m-0 flex items-baseline gap-1">
				<span
					title={exact != null ? String(exact) : undefined}
					className={cn(
						"font-medium tabular-nums tracking-[-0.02em] text-chalk",
						size === "lg" ? "text-2xl" : "text-xl",
					)}
				>
					{value}
				</span>
				{unit && <span className="text-xs text-quiet">{unit}</span>}
			</dd>
			{baseline && (
				<dd className="m-0 flex flex-wrap items-center gap-x-1 text-xs text-quiet">
					{delta >= 0 ? (
						<ArrowUpRight aria-hidden className="size-3.5 text-chalk" />
					) : (
						<ArrowDownRight aria-hidden className="size-3.5 text-chalk" />
					)}
					<span className="tabular-nums text-chalk">
						{delta >= 0 ? "+" : "−"}
						{fmt(Math.abs(delta))}
					</span>
					<span className="whitespace-nowrap">
						vs {baseline.label} {fmt(baseline.value)}
					</span>
				</dd>
			)}
			{hint && <dd className="m-0 text-xs text-quiet">{hint}</dd>}
		</div>
	);
}

/** A row of Metrics as a description list. */
export function MetricGroup({
	className,
	children,
}: {
	className?: string;
	children: ReactNode;
}) {
	return (
		<dl
			className={cn(
				"m-0 grid grid-cols-[repeat(auto-fit,minmax(120px,1fr))] gap-x-6 gap-y-4",
				className,
			)}
		>
			{children}
		</dl>
	);
}
