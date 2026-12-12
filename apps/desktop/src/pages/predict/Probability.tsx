import { cn } from "@/lib/utils";
import { probabilityText } from "@/prediction";

/**
 * A probability as a horizontal bar. Like the kit's Progress, the fill reveals the ramp, so a likelier value reaches
 * deeper into it. Decorative: the number beside it carries the value.
 */
export function Meter({
	value,
	className,
}: {
	value: number;
	className?: string;
}) {
	const fraction = Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
	return (
		<span
			aria-hidden
			data-slot="meter"
			className={cn(
				"relative block h-1.5 min-w-8 overflow-hidden rounded-full bg-ink-3",
				className,
			)}
		>
			<span
				className="absolute inset-0 bg-ramp"
				style={{
					clipPath: `inset(0 ${100 - fraction * 100}% 0 0 round 999px)`,
				}}
			/>
		</span>
	);
}

/** A probability for a table cell: a short bar, then the number (exact value as its title). */
export function ProbabilityValue({ value }: { value: number }) {
	return (
		<span className="inline-flex items-center justify-end gap-2.5">
			<Meter value={value} className="w-14" />
			<span title={String(value)} className="min-w-10 text-right tabular-nums">
				{probabilityText(value)}
			</span>
		</span>
	);
}

const head =
	"h-8 border-b border-line px-2 align-middle text-2xs font-medium uppercase tracking-[0.06em] text-quiet first:pl-0 last:pr-0";
const cell =
	"h-8 border-b border-line/70 px-2 align-middle first:pl-0 last:pr-0 group-last/row:border-b-0";

/**
 * Ranked probabilities as a table of bars: rank, label, bar, value. Used for class probabilities (Single sequence and
 * the Predict inspector) and for per-position interface probabilities.
 */
export function ProbabilityTable({
	rows,
	label,
	labelHeader = "Class",
	numericLabels = false,
	density = "regular",
	maxHeight,
	className,
}: {
	rows: { label: string; probability: number }[];
	/** Accessible name of the table, e.g. "Ranked probabilities". */
	label: string;
	labelHeader?: string;
	/** The labels are numbers or ranges ("12–45"): they are set in tabular figures so that a column of them lines up. Class names are not. */
	numericLabels?: boolean;
	/** `compact` narrows the rank, bar and value columns for a side panel. */
	density?: "regular" | "compact";
	/** Scroll inside this height when there are many classes. */
	maxHeight?: number;
	className?: string;
}) {
	const compact = density === "compact";
	return (
		<div
			className={cn("min-w-0 overflow-y-auto", className)}
			style={{ maxHeight }}
		>
			<table
				aria-label={label}
				className="w-full table-fixed border-separate border-spacing-0 text-sm"
			>
				{/* A fixed table takes its column widths from here, not from the cells. */}
				<colgroup>
					<col className={compact ? "w-7" : "w-10"} />
					<col />
					<col className={compact ? "w-[24%]" : "w-[38%]"} />
					<col className={compact ? "w-14" : "w-18"} />
				</colgroup>
				<thead>
					<tr>
						<th scope="col" className={cn(head, "text-left")}>
							{compact ? (
								<>
									<span aria-hidden>#</span>
									<span className="sr-only">Rank</span>
								</>
							) : (
								"Rank"
							)}
						</th>
						<th scope="col" className={cn(head, "text-left")}>
							{labelHeader}
						</th>
						<th scope="col" colSpan={2} className={cn(head, "text-right")}>
							Probability
						</th>
					</tr>
				</thead>
				<tbody>
					{rows.map(({ label: name, probability }, index) => (
						<tr key={name} className="group/row">
							<td className={cn(cell, "text-xs tabular-nums text-quiet")}>
								{index + 1}
							</td>
							<th
								scope="row"
								title={name}
								className={cn(
									cell,
									"truncate text-left",
									numericLabels && "tabular-nums",
									index === 0
										? "font-medium text-chalk"
										: "font-normal text-chalk",
								)}
							>
								{name}
							</th>
							<td aria-hidden className={cell}>
								<Meter value={probability} />
							</td>
							<td
								title={String(probability)}
								className={cn(
									cell,
									"text-right tabular-nums",
									index === 0 ? "text-chalk" : "text-quiet",
								)}
							>
								{probabilityText(probability)}
							</td>
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}
