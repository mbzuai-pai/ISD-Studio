import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** The headline of a result: one or two large values with eyebrow labels, the second right-aligned. */
export function Headline({
	children,
	className,
}: {
	children: ReactNode;
	className?: string;
}) {
	return (
		<dl
			className={cn(
				"m-0 flex min-w-0 items-end justify-between gap-x-6 gap-y-3",
				className,
			)}
		>
			{children}
		</dl>
	);
}

export function HeadlineItem({
	label,
	value,
	exact,
	align = "start",
	size = "md",
}: {
	label: ReactNode;
	value: ReactNode;
	/** The unrounded value, as a title. */
	exact?: string;
	align?: "start" | "end";
	size?: "md" | "lg";
}) {
	return (
		<div
			className={cn(
				"grid min-w-0 gap-1",
				align === "end" && "shrink-0 justify-items-end text-right",
			)}
		>
			<dt className="eyebrow">{label}</dt>
			<dd
				title={exact ?? (typeof value === "string" ? value : undefined)}
				className={cn(
					"m-0 max-w-full truncate font-medium tabular-nums tracking-[-0.02em] text-chalk",
					size === "lg" ? "text-2xl" : "text-lg",
				)}
			>
				{value}
			</dd>
		</div>
	);
}
