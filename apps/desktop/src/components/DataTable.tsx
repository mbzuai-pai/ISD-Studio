import type { KeyboardEvent, ReactNode } from "react";
import { cn } from "@/lib/utils";

export type DataTableColumn<T> = {
	/** Stable key for the column. */
	key: string;
	header: ReactNode;
	cell: (row: T, index: number) => ReactNode;
	/** Right-align numbers. `numeric` also sets tabular figures. */
	align?: "left" | "right" | "center";
	numeric?: boolean;
	/** Monospace cell text, for ids, sequences and hashes. */
	mono?: boolean;
	/** CSS width, e.g. "120px" or "30%". */
	width?: string;
	className?: string;
	headerClassName?: string;
};

export type DataTableProps<T> = {
	columns: DataTableColumn<T>[];
	rows: T[];
	rowKey: (row: T, index: number) => string | number;
	/** Key of the selected row: ink-3 fill with a 2px ramp bar on its left edge. */
	selectedKey?: string | number | null;
	/** Makes rows clickable and keyboard-activatable (Enter or Space). */
	onRowClick?: (row: T) => void;
	/** Trailing cell, e.g. "Open" or "Cancel" buttons. Clicks inside do not trigger onRowClick. */
	rowAction?: (row: T) => ReactNode;
	/** Shown in place of the body when there are no rows. */
	empty?: ReactNode;
	/** Shown under the table, e.g. "Showing 20 of 120 records". */
	footer?: ReactNode;
	/** Scroll inside this height; the header stays visible. */
	maxHeight?: number | string;
	/** `compact` rows are 28px (dense lists); `regular` rows are 36px. */
	density?: "compact" | "regular";
	/** The surface the table sits on, so the sticky header matches it. */
	surface?: "card" | "ink";
	/** Accessible name of the table. */
	"aria-label"?: string;
	caption?: ReactNode;
	className?: string;
	rowClassName?: (row: T) => string | undefined;
};

/**
 * A table for records, datasets and runs: sticky header, row hover, a selected row with a left ramp bar,
 * right-aligned numbers, optional row action. Place it flush inside a Section (`flush`) or on its own.
 */
export function DataTable<T>({
	columns,
	rows,
	rowKey,
	selectedKey,
	onRowClick,
	rowAction,
	empty,
	footer,
	maxHeight,
	density = "regular",
	surface = "card",
	caption,
	className,
	rowClassName,
	...props
}: DataTableProps<T>) {
	const headerBg = surface === "card" ? "bg-card" : "bg-ink";
	const rowHeight = density === "compact" ? "h-7" : "h-9";
	function onKey(e: KeyboardEvent<HTMLTableRowElement>, row: T) {
		if (!onRowClick || e.target !== e.currentTarget) return;
		if (e.key === "Enter" || e.key === " ") {
			e.preventDefault();
			onRowClick(row);
		}
	}
	const align = (c: DataTableColumn<T>) =>
		c.align === "right" ||
		(c.numeric && c.align !== "left" && c.align !== "center")
			? "text-right"
			: c.align === "center"
				? "text-center"
				: "text-left";
	return (
		<div data-slot="data-table" className={cn("min-w-0", className)}>
			<div className="relative overflow-auto" style={{ maxHeight }}>
				<table
					className="w-full border-separate border-spacing-0 text-sm"
					aria-label={props["aria-label"]}
				>
					{caption && <caption className="sr-only">{caption}</caption>}
					<thead>
						<tr>
							{columns.map((c) => (
								<th
									key={c.key}
									scope="col"
									style={{ width: c.width }}
									className={cn(
										"sticky top-0 z-10 h-8 whitespace-nowrap border-b border-line px-3 align-middle",
										"text-2xs font-medium uppercase tracking-[0.06em] text-quiet first:pl-4 last:pr-4",
										headerBg,
										align(c),
										c.headerClassName,
									)}
								>
									{c.header}
								</th>
							))}
							{rowAction && (
								<th
									scope="col"
									className={cn(
										"sticky top-0 z-10 h-8 w-px border-b border-line pr-4",
										headerBg,
									)}
								>
									<span className="sr-only">Actions</span>
								</th>
							)}
						</tr>
					</thead>
					<tbody>
						{rows.length === 0 && empty ? (
							<tr>
								<td
									colSpan={columns.length + (rowAction ? 1 : 0)}
									className="p-0"
								>
									{empty}
								</td>
							</tr>
						) : (
							rows.map((row, index) => {
								const key = rowKey(row, index);
								const selected = selectedKey != null && key === selectedKey;
								return (
									<tr
										key={key}
										aria-selected={
											onRowClick || selectedKey !== undefined
												? selected
												: undefined
										}
										tabIndex={onRowClick ? 0 : undefined}
										onClick={onRowClick ? () => onRowClick(row) : undefined}
										onKeyDown={onRowClick ? (e) => onKey(e, row) : undefined}
										className={cn(
											"group/row outline-none transition-colors duration-100",
											onRowClick && "cursor-pointer focus-visible:bg-ink-3",
											"hover:bg-ink-3/60",
											selected && "bg-ink-3 hover:bg-ink-3",
											rowClassName?.(row),
										)}
									>
										{columns.map((c, ci) => (
											<td
												key={c.key}
												className={cn(
													rowHeight,
													"whitespace-nowrap border-b border-line/70 px-3 align-middle text-chalk first:pl-4 last:pr-4",
													"group-last/row:border-b-0",
													c.numeric && "tabular-nums",
													c.mono && "font-mono text-xs",
													ci === 0 &&
														selected &&
														"shadow-[inset_2px_0_0_var(--accent)]",
													align(c),
													c.className,
												)}
											>
												{c.cell(row, index)}
											</td>
										))}
										{rowAction && (
											<td
												className={cn(
													rowHeight,
													"w-px whitespace-nowrap border-b border-line/70 pl-2 pr-3 text-right group-last/row:border-b-0",
												)}
												onClick={(e) => e.stopPropagation()}
												onKeyDown={(e) => {
													// Enter and Space belong to the action; app shortcuts (⌘K, ⌘1–7, ⌘O) still reach the window.
													if (e.key === "Enter" || e.key === " ")
														e.stopPropagation();
												}}
											>
												{rowAction(row)}
											</td>
										)}
									</tr>
								);
							})
						)}
					</tbody>
				</table>
			</div>
			{footer && (
				<div className="flex items-center justify-between gap-3 border-t border-line px-4 py-2.5 text-xs text-quiet">
					{footer}
				</div>
			)}
		</div>
	);
}
