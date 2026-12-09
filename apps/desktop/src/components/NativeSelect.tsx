import { ChevronDown } from "lucide-react";
import type * as React from "react";
import { cn } from "@/lib/utils";
import { fieldProps, useFieldControl } from "./ui/field-context";
import { controlVariants } from "./ui/input";

export type NativeSelectProps = Omit<React.ComponentProps<"select">, "size"> & {
	size?: "sm" | "md";
	/** Class for the wrapper (width, margins). `className` styles the select itself. */
	wrapperClassName?: string;
};

/**
 * A styled native <select> with a drawn chevron. Use it for short enumerations (device, format, split strategy):
 * the label, the keyboard and the option list stay native. For long or searchable lists use Combobox.
 */
export function NativeSelect({
	className,
	wrapperClassName,
	size,
	children,
	...props
}: NativeSelectProps) {
	const field = useFieldControl();
	return (
		<div
			data-slot="native-select-wrapper"
			className={cn("relative min-w-0", wrapperClassName)}
		>
			<select
				data-slot="native-select"
				className={cn(
					controlVariants({ size }),
					"cursor-pointer appearance-none pr-8 [&>option]:bg-ink-2 [&>option]:text-chalk",
					className,
				)}
				{...props}
				{...fieldProps(field, props)}
			>
				{children}
			</select>
			<ChevronDown
				aria-hidden
				className="pointer-events-none absolute right-2.5 top-1/2 size-4 -translate-y-1/2 text-quiet"
			/>
		</div>
	);
}
