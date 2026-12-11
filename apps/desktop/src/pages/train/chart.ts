// Small scale helpers for the Train page's SVG charts (no charting library).

import { useCallback, useState } from "react";

/**
 * The width of an element, kept current with a ResizeObserver, so charts draw at their real pixel size. The ref is a
 * callback, so the measurement starts whenever the element mounts, including after renders that drew nothing.
 */
export function useWidth<T extends HTMLElement>() {
	const [width, setWidth] = useState(0);
	const ref = useCallback((el: T | null) => {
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

/**
 * The smallest and largest of `values`, or null when there are none. A loop, not Math.min(...values): spreading
 * per-record values into one call fails past 65,536 arguments in WebKit and overflows V8's stack a little later.
 */
export function extent(values: Iterable<number>): [number, number] | null {
	let low = Number.POSITIVE_INFINITY;
	let high = Number.NEGATIVE_INFINITY;
	for (const v of values) {
		if (v < low) low = v;
		if (v > high) high = v;
	}
	return low <= high ? [low, high] : null;
}

/** A step of 1, 2 or 5 × 10^k close to `raw`. */
function niceStep(raw: number) {
	const power = 10 ** Math.floor(Math.log10(raw));
	const f = raw / power;
	return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * power;
}

const clean = (n: number) => Number(n.toPrecision(12));

export type Scale = {
	kind: "linear" | "log";
	domain: [number, number];
	ticks: number[];
	/** Position of a value as a fraction of the axis, 0 at domain[0]. */
	at: (v: number) => number;
};

/** A linear scale over [min, max] with about `count` round ticks; the domain is widened to the nearest ticks. */
export function linearScale(min: number, max: number, count = 4): Scale {
	if (min === max) {
		const pad = Math.abs(min) * 0.1 || 1;
		min -= pad;
		max += pad;
	}
	const step = niceStep((max - min) / count);
	const d0 = clean(Math.floor(min / step) * step);
	const d1 = clean(Math.ceil(max / step) * step);
	const ticks: number[] = [];
	for (let t = d0; t <= d1 + step / 2; t += step) ticks.push(clean(t));
	return {
		kind: "linear",
		domain: [d0, d1],
		ticks,
		at: (v) => (v - d0) / (d1 - d0),
	};
}

/**
 * A log10 scale over [min, max] (both > 0). The domain ends on the nearest 1-2-5 values around the data. Ticks are
 * 1-2-3-5 or 1-2-5 steps for a narrow span and whole decades for a wide one, plus the domain ends when they sit far
 * from a decade.
 */
export function logScale(min: number, max: number): Scale {
	const a = Math.floor(Math.log10(min));
	const b = Math.ceil(Math.log10(max));
	const decades = Math.max(1, b - a);
	const bounds: number[] = [];
	for (let k = a; k <= b; k++)
		for (const m of [1, 2, 5]) bounds.push(clean(m * 10 ** k));
	const d0 = Math.max(...bounds.filter((t) => t <= min));
	const d1 = Math.min(...bounds.filter((t) => t >= max));
	const steps = decades <= 1 ? [1, 2, 3, 5] : decades <= 3 ? [1, 2, 5] : [1];
	const every = decades > 6 ? 2 : 1;
	const ticks: number[] = [];
	for (let k = a; k <= b; k++)
		for (const m of steps) {
			const t = clean(m * 10 ** k);
			if (t >= d0 && t <= d1 && (k - a) % every === 0) ticks.push(t);
		}
	const gap = (x: number) =>
		Math.min(...ticks.map((t) => Math.abs(Math.log10(t) - Math.log10(x))));
	for (const end of [d0, d1])
		if (!ticks.includes(end) && (!ticks.length || gap(end) >= 0.3))
			ticks.push(end);
	ticks.sort((x, y) => x - y);
	const l0 = Math.log10(d0);
	const l1 = Math.log10(d1);
	return {
		kind: "log",
		domain: [d0, d1],
		ticks,
		at: (v) => (Math.log10(v) - l0) / (l1 - l0 || 1),
	};
}

/** Integer ticks for an epoch axis from `first` to `last`, always starting at `first`. */
export function epochTicks(first: number, last: number) {
	if (last <= first) return [first];
	const step = Math.max(1, niceStep((last - first) / 5));
	const ticks = [first];
	for (let t = Math.ceil(first / step) * step; t <= last; t += step)
		if (t > first && t - first >= step * 0.6) ticks.push(t);
	const end = ticks[ticks.length - 1];
	if (last - end >= step * 0.6) ticks.push(last);
	return ticks;
}

/** A tick label: plain decimals in the readable range, otherwise a short exponent ("1e-4", "5e-6"). */
export function tickText(n: number) {
	if (n === 0) return "0";
	const abs = Math.abs(n);
	if (abs >= 0.001 && abs < 100000) return String(clean(n));
	const exp = Math.floor(Math.log10(abs));
	const mantissa = clean(n / 10 ** exp);
	return `${mantissa}e${exp}`;
}

// Five of the design system's seven heat tokens (section 7), so that the scale follows the theme and the project.
const stops = [
	"var(--heat-0)",
	"var(--heat-1)",
	"var(--heat-3)",
	"var(--heat-5)",
	"var(--heat-6)",
];

/** The sequential heat ramp: the lowest heat token at 0 to the highest at 1. */
export function heat(t: number) {
	const x = Math.min(1, Math.max(0, t)) * (stops.length - 1);
	const i = Math.min(stops.length - 2, Math.floor(x));
	const u = Math.round((x - i) * 100);
	return `color-mix(in oklab, ${stops[i + 1]} ${u}%, ${stops[i]})`;
}

/** The same ramp as a CSS gradient, for the legend. */
export const heatGradient = `linear-gradient(90deg, ${stops.join(", ")})`;
