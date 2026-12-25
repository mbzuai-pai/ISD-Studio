import { useId, useLayoutEffect, useRef, useState } from "react";
import { value } from "./model";

export type ChartRow = {
	job: number;
	name: string;
	reference: boolean;
	estimate: number | null;
	interval: number[] | null;
	difference: number | null;
	differenceInterval: number[] | null;
};

/** The width of an element, kept current with a ResizeObserver, so the chart draws at its real pixel size. */
function useWidth<T extends HTMLElement>() {
	const ref = useRef<T>(null);
	const [width, setWidth] = useState(0);
	useLayoutEffect(() => {
		const el = ref.current;
		if (!el) return;
		setWidth(el.clientWidth);
		const observer = new ResizeObserver(([entry]) =>
			setWidth(Math.floor(entry.contentRect.width)),
		);
		observer.observe(el);
		return () => observer.disconnect();
	}, []);
	return [ref, width] as const;
}

const clean = (n: number) => Number(n.toPrecision(12));

/** A step of 1, 2 or 5 × 10^k close to `raw`. */
function niceStep(raw: number) {
	const power = 10 ** Math.floor(Math.log10(raw));
	const f = raw / power;
	return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * power;
}

type Axis = { min: number; max: number; ticks: number[] };

/** Round ticks from `min` to at least `max`, widening the top to the next tick. `min` itself is always a tick. */
function axis(min: number, max: number, count: number): Axis {
	const step = niceStep((max - min) / count);
	const top = clean(min + Math.ceil((max - min) / step - 1e-9) * step);
	const ticks: number[] = [];
	for (let t = min; t <= top + step / 2; t += step) ticks.push(clean(t));
	return { min, max: top, ticks };
}

const finite = (n: unknown): n is number =>
	typeof n === "number" && Number.isFinite(n);
const bounds = (v: number[] | null) =>
	v && v.length === 2 && v.every(finite) ? v : null;

const ROW = 40;
/** Room for the panel titles, and for the line under them: which way is better, and which intervals are drawn. */
const TITLE = 30;
const DIRECTION = 14;
const BOTTOM = 46;
const GAP = 40;
const INSET = 10;

/**
 * Point estimates with their intervals on one axis shared by every job, and each job's difference from the
 * reference on a second axis centred on zero. The estimate axis starts at 0 (accuracy spans 0–1), so nothing is
 * truncated. An interval the result does not report is not drawn: that row shows its point alone. Exact values are
 * in the table beside it.
 */
export function IntervalChart({
	rows,
	metric,
	classification,
	differenceLabel,
	intervalLabel,
	estimateNote,
	differenceNote,
	direction,
}: {
	rows: ChartRow[];
	/** The metric as the result names it, e.g. "accuracy" or "RMSE". */
	metric: string;
	classification: boolean;
	/** How the result defines the difference, e.g. "candidate minus reference". */
	differenceLabel: string | null;
	/** The legend for the whiskers, e.g. "95% paired percentile bootstrap"; null when none is drawn. */
	intervalLabel: string | null;
	/** Which intervals a panel draws, from the result: "95% intervals", "approximate intervals", "intervals not reported". */
	estimateNote: string | null;
	differenceNote: string | null;
	/** Which way the metric improves ("lower is better"), or null when the result does not name its metric. */
	direction: string | null;
}) {
	const [ref, width] = useWidth<HTMLDivElement>();
	const titleId = useId();
	const descId = useId();

	let top = 0;
	let spread = 0;
	for (const r of rows) {
		for (const v of [r.estimate, ...(bounds(r.interval) ?? [])])
			if (finite(v) && v > top) top = v;
		for (const v of [r.difference, ...(bounds(r.differenceInterval) ?? [])])
			if (finite(v) && Math.abs(v) > spread) spread = Math.abs(v);
	}
	const left = classification ? axis(0, 1, 5) : axis(0, top || 1, 5);
	const half = axis(0, spread || (classification ? 0.1 : left.max / 10), 2);
	const right: Axis = {
		min: -half.max,
		max: half.max,
		ticks: [...half.ticks.slice(1).map((t) => -t), ...half.ticks].sort(
			(a, b) => a - b,
		),
	};

	const compact = width < 640;
	const labelW = compact ? 64 : 184;
	const plotW = Math.max(80, (width - labelW - GAP - INSET) / 2);
	const subtitle = (note: string | null) =>
		[direction, note].filter(Boolean).join(" · ");
	const panels = [
		{
			key: "estimate",
			axis: left,
			x: labelW,
			title: metric,
			subtitle: subtitle(estimateNote),
		},
		{
			key: "difference",
			axis: right,
			x: labelW + plotW + GAP,
			title: "Difference from reference",
			subtitle: subtitle(differenceNote),
		},
	] as const;
	const plotTop = TITLE + (panels.some((p) => p.subtitle) ? DIRECTION : 0);
	const height = plotTop + rows.length * ROW + BOTTOM;
	const bottom = plotTop + rows.length * ROW;
	const px = (a: Axis, x0: number, v: number) =>
		x0 + ((v - a.min) / (a.max - a.min)) * plotW;

	return (
		<figure className="m-0 grid gap-2">
			<div ref={ref} className="min-w-0">
				{width > 0 && (
					<svg
						role="img"
						aria-labelledby={`${titleId} ${descId}`}
						width={width}
						height={height}
						viewBox={`0 0 ${width} ${height}`}
						className="block font-sans"
					>
						<title id={titleId}>
							{`${metric} by job, with intervals, and difference from the reference job`}
						</title>
						<desc id={descId}>
							{`${rows.length} jobs on one ${metric} axis from ${value(left.min)} to ${value(left.max)}, and their differences from the reference on an axis from ${value(right.min)} to ${value(right.max)}.${direction ? ` For ${metric}, ${direction}.` : ""}${estimateNote ? ` Scores: ${estimateNote}.` : ""}${differenceNote ? ` Differences: ${differenceNote}.` : ""} Exact values are in the results table.`}
						</desc>
						{panels.map((p) => (
							<g key={p.key}>
								<text
									x={p.x}
									y={14}
									fill="var(--chalk)"
									fontSize={12}
									fontWeight={500}
								>
									{p.title}
								</text>
								{p.subtitle && (
									<text
										x={p.x}
										y={14 + DIRECTION}
										fill="var(--quiet)"
										fontSize={11}
									>
										{p.subtitle}
									</text>
								)}
								{p.axis.ticks.map((t) => {
									const x = px(p.axis, p.x, t);
									return (
										<g key={t}>
											<line
												x1={x}
												x2={x}
												y1={plotTop - 6}
												y2={bottom}
												stroke={
													p.key === "difference" && t === 0
														? "var(--quiet)"
														: "var(--line)"
												}
												strokeDasharray={
													p.key === "difference" && t === 0 ? "3 3" : undefined
												}
											/>
											<text
												x={x}
												y={bottom + 16}
												textAnchor="middle"
												fill="var(--quiet)"
												fontSize={11}
												className="tabular-nums"
											>
												{value(t)}
											</text>
										</g>
									);
								})}
								<line
									x1={p.x}
									x2={p.x + plotW}
									y1={bottom}
									y2={bottom}
									stroke="var(--line-2)"
								/>
								<text
									x={p.x + plotW / 2}
									y={bottom + 36}
									textAnchor="middle"
									fill="var(--quiet)"
									fontSize={11}
								>
									{p.key === "estimate"
										? metric
										: `${metric} difference${differenceLabel ? ` (${differenceLabel})` : ""}`}
								</text>
							</g>
						))}
						{rows.map((r, i) => {
							const y = plotTop + i * ROW + ROW / 2;
							return (
								<g key={r.job}>
									<text x={0} y={y - (compact ? -4 : 2)} fontSize={12}>
										<tspan fill="var(--chalk)" fontWeight={500}>
											#{r.job}
										</tspan>
										{!compact && r.reference && (
											<tspan fill="var(--quiet)"> · reference</tspan>
										)}
									</text>
									{!compact && (
										<text x={0} y={y + 13} fontSize={11} fill="var(--quiet)">
											{r.name.length > 26 ? `${r.name.slice(0, 25)}…` : r.name}
										</text>
									)}
									{panels.map((p) => {
										const point =
											p.key === "estimate" ? r.estimate : r.difference;
										const span = bounds(
											p.key === "estimate" ? r.interval : r.differenceInterval,
										);
										if (p.key === "difference" && r.reference) return null;
										return (
											<g key={p.key}>
												{span && (
													<>
														<line
															x1={px(p.axis, p.x, span[0])}
															x2={px(p.axis, p.x, span[1])}
															y1={y}
															y2={y}
															stroke="var(--ramp-4)"
															strokeWidth={2}
														/>
														{span.map((v, k) => (
															<line
																// biome-ignore lint/suspicious/noArrayIndexKey: the two ends of one interval
																key={k}
																x1={px(p.axis, p.x, v)}
																x2={px(p.axis, p.x, v)}
																y1={y - 5}
																y2={y + 5}
																stroke="var(--ramp-4)"
																strokeWidth={1.5}
															/>
														))}
													</>
												)}
												{finite(point) &&
													(r.reference ? (
														<circle
															cx={px(p.axis, p.x, point)}
															cy={y}
															r={5}
															fill="var(--chart-2)"
															stroke="var(--ink-2)"
															strokeWidth={1.5}
														/>
													) : (
														<rect
															x={px(p.axis, p.x, point) - 4.5}
															y={y - 4.5}
															width={9}
															height={9}
															fill="var(--chart-1)"
															stroke="var(--ink-2)"
															strokeWidth={1.5}
														/>
													))}
											</g>
										);
									})}
								</g>
							);
						})}
					</svg>
				)}
			</div>
			<figcaption className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-quiet">
				<span className="flex items-center gap-1.5">
					<svg aria-hidden width="10" height="10" className="shrink-0">
						<circle cx="5" cy="5" r="4" fill="var(--chart-2)" />
					</svg>
					Reference job
				</span>
				<span className="flex items-center gap-1.5">
					<svg aria-hidden width="10" height="10" className="shrink-0">
						<rect x="1" y="1" width="8" height="8" fill="var(--chart-1)" />
					</svg>
					Other job
				</span>
				{intervalLabel && (
					<span className="flex items-center gap-1.5">
						<svg aria-hidden width="18" height="10" className="shrink-0">
							<line
								x1="1"
								x2="17"
								y1="5"
								y2="5"
								stroke="var(--ramp-4)"
								strokeWidth="2"
							/>
							<line x1="1" x2="1" y1="1" y2="9" stroke="var(--ramp-4)" />
							<line x1="17" x2="17" y1="1" y2="9" stroke="var(--ramp-4)" />
						</svg>
						{intervalLabel}
					</span>
				)}
			</figcaption>
		</figure>
	);
}
