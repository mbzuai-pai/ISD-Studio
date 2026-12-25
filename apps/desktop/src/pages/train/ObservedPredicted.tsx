import { Section } from "@/components";
import { numberText } from "@/science";
import type { PredRow } from "./ConfusionMatrix";
import { linearScale, tickText, useWidth } from "./chart";

const M = { top: 12, right: 16, bottom: 44, left: 56 };
const MAX_SIZE = 360;

/**
 * Regression runs: each test record's prediction against its observed value, on one shared linear scale with the
 * identity line (perfect agreement) dashed. Hover a point for its record and values.
 */
export function ObservedPredicted({ rows }: { rows: PredRow[] }) {
	const [ref, width] = useWidth<HTMLDivElement>();
	const points = rows
		.map((r) => ({ x: Number(r.target), y: Number(r.prediction), id: r.id }))
		.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
	const size = Math.min(MAX_SIZE, width);
	const plot = Math.max(0, size - M.left - M.right);
	const min = points.reduce((m, p) => Math.min(m, p.x, p.y), Infinity);
	const max = points.reduce((m, p) => Math.max(m, p.x, p.y), -Infinity);
	const scale = points.length ? linearScale(min, max, 5) : null;
	const sx = (v: number) => M.left + (scale ? scale.at(v) : 0) * plot;
	const sy = (v: number) => M.top + (1 - (scale ? scale.at(v) : 0)) * plot;
	const [d0, d1] = scale?.domain ?? [0, 1];
	return (
		<Section
			title="Predicted against observed"
			description={
				points.length
					? `${points.length} test records on a shared linear scale, ${numberText(min)} to ${numberText(max)}. The dashed line is perfect agreement.`
					: "No test record has a numeric observed and predicted value."
			}
		>
			<div ref={ref} className="min-w-0">
				{scale && size > 0 && (
					<svg
						width={size}
						height={plot + M.top + M.bottom}
						role="img"
						aria-label={`Predicted against observed values for ${points.length} test records, with the identity line`}
						className="block overflow-visible"
					>
						{scale.ticks.map((t) => (
							<g key={t}>
								<line
									x1={M.left}
									x2={M.left + plot}
									y1={sy(t)}
									y2={sy(t)}
									stroke="var(--line)"
									strokeOpacity={0.7}
								/>
								<line
									x1={sx(t)}
									x2={sx(t)}
									y1={M.top}
									y2={M.top + plot}
									stroke="var(--line)"
									strokeOpacity={0.7}
								/>
								<text
									x={M.left - 8}
									y={sy(t)}
									dy="0.32em"
									textAnchor="end"
									fill="var(--quiet)"
									fontSize={11}
									className="tabular-nums"
								>
									{tickText(t)}
								</text>
								<text
									x={sx(t)}
									y={M.top + plot + 17}
									textAnchor="middle"
									fill="var(--quiet)"
									fontSize={11}
									className="tabular-nums"
								>
									{tickText(t)}
								</text>
							</g>
						))}
						<line
							x1={sx(d0)}
							y1={sy(d0)}
							x2={sx(d1)}
							y2={sy(d1)}
							stroke="var(--quiet)"
							strokeDasharray="4 4"
						/>
						<text
							x={M.left + plot / 2}
							y={M.top + plot + M.bottom - 4}
							textAnchor="middle"
							fill="var(--quiet)"
							fontSize={11}
						>
							Observed
						</text>
						<text
							transform={`translate(14 ${M.top + plot / 2}) rotate(-90)`}
							textAnchor="middle"
							fill="var(--quiet)"
							fontSize={11}
						>
							Predicted
						</text>
						{points.map((p) => (
							<circle
								key={p.id}
								cx={sx(p.x)}
								cy={sy(p.y)}
								r={4}
								fill="var(--chart-1)"
								fillOpacity={0.85}
								stroke="var(--ink-2)"
								strokeWidth={1}
							>
								<title>
									{p.id}: observed {numberText(p.x)}, predicted{" "}
									{numberText(p.y)}
								</title>
							</circle>
						))}
					</svg>
				)}
			</div>
		</Section>
	);
}
