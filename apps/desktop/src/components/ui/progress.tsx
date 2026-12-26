import * as ProgressPrimitive from "@radix-ui/react-progress";
import { cn } from "@/lib/utils";

export type ProgressProps = {
	/** Fraction done, 0 to 1. `null` shows an indeterminate bar. */
	value: number | null;
	size?: "xs" | "sm" | "md";
	className?: string;
	"aria-label"?: string;
};

/** A progress bar. The fill reveals the heat scale, which starts nearest the surface, as the job advances. */
export function Progress({
	value,
	size = "sm",
	className,
	...props
}: ProgressProps) {
	const fraction = value == null ? null : Math.min(1, Math.max(0, value));
	return (
		<ProgressPrimitive.Root
			data-slot="progress"
			value={fraction == null ? null : Math.round(fraction * 100)}
			max={100}
			className={cn(
				"relative w-full overflow-hidden rounded-full bg-ink-3",
				size === "xs" ? "h-0.5" : size === "sm" ? "h-1" : "h-1.5",
				className,
			)}
			{...props}
		>
			{fraction == null ? (
				<ProgressPrimitive.Indicator className="absolute inset-y-0 left-0 w-1/3 animate-indeterminate rounded-full bg-heat" />
			) : (
				<ProgressPrimitive.Indicator
					className="absolute inset-0 bg-heat transition-[clip-path] duration-300 ease-out"
					style={{
						clipPath: `inset(0 ${100 - fraction * 100}% 0 0 round 999px)`,
					}}
				/>
			)}
		</ProgressPrimitive.Root>
	);
}
