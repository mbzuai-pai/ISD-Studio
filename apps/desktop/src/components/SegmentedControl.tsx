import * as ToggleGroup from "@radix-ui/react-toggle-group";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export type SegmentedItem<V extends string> = {
	value: V;
	label: ReactNode;
	/** A count shown after the label, in quiet tabular figures. */
	count?: number;
	disabled?: boolean;
};

export type SegmentedControlProps<V extends string> = {
	items: SegmentedItem<V>[];
	value: V;
	onValueChange: (value: V) => void;
	size?: "sm" | "md";
	className?: string;
	"aria-label": string;
};

/**
 * A row of mutually exclusive options that filter or switch a view in place (All / Running / Failed; Table / Chart).
 * Neutral by design: it is not a primary action. For separate panels of content use Tabs.
 */
export function SegmentedControl<V extends string>({
	items,
	value,
	onValueChange,
	size = "md",
	className,
	...props
}: SegmentedControlProps<V>) {
	return (
		<ToggleGroup.Root
			type="single"
			value={value}
			onValueChange={(v) => {
				if (v) onValueChange(v as V);
			}}
			data-slot="segmented-control"
			className={cn(
				"inline-flex items-center gap-0.5 rounded-md border border-line bg-ink p-0.5",
				size === "sm" ? "h-7" : "h-8",
				className,
			)}
			aria-label={props["aria-label"]}
		>
			{items.map((item) => (
				<ToggleGroup.Item
					key={item.value}
					value={item.value}
					disabled={item.disabled}
					className={cn(
						"inline-flex h-full items-center gap-1.5 rounded-[5px] px-2.5 text-xs font-medium text-quiet outline-none transition-colors duration-150",
						"hover:text-chalk focus-visible:ring-2 focus-visible:ring-ring/60",
						"data-[state=on]:bg-ink-3 data-[state=on]:text-chalk data-[state=on]:shadow-[inset_0_0_0_1px_var(--line-2)]",
						"disabled:cursor-not-allowed disabled:opacity-50",
					)}
				>
					{item.label}
					{item.count != null && (
						<span className="tabular-nums text-quiet">{item.count}</span>
					)}
				</ToggleGroup.Item>
			))}
		</ToggleGroup.Root>
	);
}
