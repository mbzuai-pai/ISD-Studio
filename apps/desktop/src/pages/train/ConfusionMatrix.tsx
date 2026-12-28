import { useRef } from "react";
import { Section } from "@/components";
import { lettersOn, type Rgb } from "@/design-system/colour";
import { cn } from "@/lib/utils";
import { heatGradient, heatRgb, rgbText, usePalette } from "@/pages/atlas/heat";
import { useWidth } from "./chart";

export type PredRow = {
	id: string;
	target: string | number;
	prediction: string | number;
	split?: string;
};

const ROW_HEADER = 152;
/** The letters on painted data, whichever is easier to read there (design system, section 5.3). */
const LIGHT: Rgb = [255, 255, 255];
const DARK: Rgb = [0, 0, 0];

/**
 * Observed (rows) against predicted (columns) classes on the test records: counts in the cells, shaded by the share
 * of the observed class on the heat tokens, from none to all. Cells size to the
 * width, so 2 to about 12 classes stay readable; wider matrices scroll sideways.
 */
export function ConfusionMatrix({ rows }: { rows: PredRow[] }) {
	return rows.length > 0 ? <Matrix rows={rows} /> : null;
}

function Matrix({ rows }: { rows: PredRow[] }) {
	const [ref, width] = useWidth<HTMLDivElement>();
	const table = useRef<HTMLTableElement>(null);
	const palette = usePalette(table);
	const labels = [
		...new Set(rows.flatMap((r) => [String(r.target), String(r.prediction)])),
	].sort();
	const cell = Math.round(
		Math.min(
			80,
			Math.max(36, (width - ROW_HEADER - 8) / labels.length - 3 || 64),
		),
	);
	const height = labels.length > 8 ? 32 : 36;
	// Class names label the columns when every word fits the cell and the name fits two lines; otherwise the columns
	// are numbered in row order and the row headers carry the numbers.
	const charWidth = 6.6;
	const named = labels.every(
		(l) =>
			l.split(/\s+/).every((w) => w.length * charWidth <= cell - 8) &&
			l.length * charWidth <= 2 * (cell - 8),
	);
	const correct = rows.filter(
		(r) => String(r.target) === String(r.prediction),
	).length;
	return (
		<Section
			title="Confusion matrix"
			description={`${correct} of ${rows.length} test records on the diagonal. Rows are observed classes, columns predicted${named ? "" : " (numbered in row order)"}; the shade is the share of the row.`}
			bodyClassName="grid gap-3"
		>
			<div ref={ref} className="min-w-0 overflow-x-auto">
				<table
					ref={table}
					aria-label="Confusion matrix: observed classes in rows, predicted classes in columns"
					className="border-separate border-spacing-[3px] text-xs"
				>
					<thead>
						<tr>
							<td />
							<th
								scope="colgroup"
								colSpan={labels.length}
								className="eyebrow pb-1 text-center font-normal"
							>
								Predicted
							</th>
						</tr>
						<tr>
							<th
								scope="col"
								className="eyebrow pr-2 text-right align-bottom font-normal"
								style={{ width: ROW_HEADER, maxWidth: ROW_HEADER }}
							>
								Observed
							</th>
							{labels.map((l, i) => (
								<th
									key={l}
									scope="col"
									title={l}
									className="px-1 pb-1 text-center align-bottom font-medium leading-tight text-quiet"
									style={{ width: cell, maxWidth: cell }}
								>
									{named ? (
										<span className="line-clamp-2">{l}</span>
									) : (
										<>
											<span aria-hidden className="tabular-nums">
												{i + 1}
											</span>
											<span className="sr-only">{l}</span>
										</>
									)}
								</th>
							))}
						</tr>
					</thead>
					<tbody>
						{labels.map((observed, row) => {
							const actual = rows.filter((r) => String(r.target) === observed);
							return (
								<tr key={observed}>
									<th
										scope="row"
										title={observed}
										className="truncate pr-2 text-right font-medium text-chalk"
										style={{ maxWidth: ROW_HEADER }}
									>
										{!named && (
											<span
												aria-hidden
												className="mr-1.5 font-normal tabular-nums text-quiet"
											>
												{row + 1}
											</span>
										)}
										{observed}
									</th>
									{labels.map((predicted) => {
										const n = actual.filter(
											(r) => String(r.prediction) === predicted,
										).length;
										const share = actual.length ? n / actual.length : 0;
										const percent = Math.round(share * 100);
										const fill = palette && heatRgb(palette.heat, share);
										return (
											<td
												key={predicted}
												title={`${n} of ${actual.length} observed ${observed} predicted as ${predicted}${actual.length ? ` (${percent}%)` : ""}`}
												className={cn(
													"rounded-sm text-center font-medium tabular-nums",
													n === 0
														? "font-normal text-quiet"
														: fill && lettersOn(fill, LIGHT, DARK) === DARK
															? "text-on-data-dark"
															: "text-on-data-light",
												)}
												style={{
													width: cell,
													height,
													backgroundColor: fill ? rgbText(fill) : undefined,
												}}
											>
												{n}
											</td>
										);
									})}
								</tr>
							);
						})}
					</tbody>
				</table>
			</div>
			<div className="flex items-center gap-2 text-xs text-quiet">
				<span className="tabular-nums">0%</span>
				<span
					aria-hidden
					className="h-2 w-32 rounded-full border border-line"
					style={{ backgroundImage: heatGradient }}
				/>
				<span className="tabular-nums">100% of the observed class</span>
			</div>
		</Section>
	);
}
