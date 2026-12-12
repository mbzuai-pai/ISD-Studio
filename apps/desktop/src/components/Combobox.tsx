import { Check, ChevronsUpDown } from "lucide-react";
import { type ReactNode, useState } from "react";
import { cn } from "@/lib/utils";
import {
	Command,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
} from "./ui/command";
import { fieldProps, useFieldControl } from "./ui/field-context";
import { controlVariants } from "./ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";

export type ComboboxOption = {
	value: string;
	label: string;
	/** A second, quieter line or trailing text (e.g. "128 features", "not cached"). */
	detail?: string;
	/** Extra words that should match the search. */
	keywords?: string[];
	/** Options with the same group are listed under that heading. */
	group?: string;
	disabled?: boolean;
};

export type ComboboxProps = {
	options: ComboboxOption[];
	value: string | null;
	onValueChange: (value: string) => void;
	placeholder?: string;
	searchPlaceholder?: string;
	emptyText?: ReactNode;
	size?: "sm" | "md";
	disabled?: boolean;
	id?: string;
	className?: string;
	/** Width of the list; defaults to the trigger's width (at least 220px). */
	contentClassName?: string;
	"aria-label"?: string;
	/** Render the trigger's content yourself (e.g. a compact picker in a toolbar). */
	renderValue?: (option: ComboboxOption | undefined) => ReactNode;
	/** Replace the default field-styled trigger classes (e.g. a ghost picker). */
	triggerClassName?: string;
	/** Show the up-down chevron at the end of the trigger (default true). */
	indicator?: boolean;
};

/**
 * A searchable picker (Radix Popover + cmdk) for long lists: SAE features, heads, records, datasets. It behaves as an
 * ARIA combobox; type to filter, arrows to move, Enter to choose.
 */
export function Combobox({
	options,
	value,
	onValueChange,
	placeholder = "Choose…",
	searchPlaceholder = "Search…",
	emptyText = "No matches.",
	size = "md",
	disabled,
	id,
	className,
	contentClassName,
	renderValue,
	triggerClassName,
	indicator = true,
	...props
}: ComboboxProps) {
	const [open, setOpen] = useState(false);
	const field = useFieldControl();
	const { required: _required, ...wiring } = fieldProps(field, { id });
	const selected = options.find((o) => o.value === value);
	const groups = [...new Set(options.map((o) => o.group ?? ""))];
	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger asChild disabled={disabled}>
				<button
					type="button"
					role="combobox"
					aria-expanded={open}
					aria-label={props["aria-label"]}
					data-slot="combobox-trigger"
					className={cn(
						triggerClassName ??
							cn(
								controlVariants({ size }),
								"flex items-center gap-2 pr-2 text-left",
							),
						className,
					)}
					{...wiring}
				>
					{renderValue ? (
						renderValue(selected)
					) : (
						<span
							className={cn(
								"min-w-0 flex-1 truncate",
								!selected && "text-quiet/80",
							)}
						>
							{selected?.label ?? placeholder}
						</span>
					)}
					{indicator && (
						<ChevronsUpDown
							aria-hidden
							className="size-3.5 shrink-0 text-quiet"
						/>
					)}
				</button>
			</PopoverTrigger>
			<PopoverContent
				className={cn(
					"w-(--radix-popover-trigger-width) min-w-[220px] p-0",
					contentClassName,
				)}
			>
				<Command>
					<CommandInput
						placeholder={searchPlaceholder}
						wrapperClassName="h-10"
					/>
					<CommandList>
						<CommandEmpty>{emptyText}</CommandEmpty>
						{groups.map((group) => (
							<CommandGroup
								key={group || "options"}
								heading={group || undefined}
							>
								{options
									.filter((o) => (o.group ?? "") === group)
									.map((o) => (
										<CommandItem
											key={o.value}
											value={o.value}
											keywords={[
												o.label,
												...(o.detail ? [o.detail] : []),
												...(o.keywords ?? []),
											]}
											disabled={o.disabled}
											onSelect={() => {
												onValueChange(o.value);
												setOpen(false);
											}}
										>
											<Check
												aria-hidden
												className={cn(
													"size-3.5",
													o.value === value ? "text-chalk" : "invisible",
												)}
											/>
											<span className="min-w-0 flex-1 truncate">{o.label}</span>
											{o.detail && (
												<span className="shrink-0 text-xs tabular-nums text-quiet">
													{o.detail}
												</span>
											)}
										</CommandItem>
									))}
							</CommandGroup>
						))}
					</CommandList>
				</Command>
			</PopoverContent>
		</Popover>
	);
}
