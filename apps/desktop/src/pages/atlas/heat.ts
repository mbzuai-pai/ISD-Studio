import { type RefObject, useLayoutEffect, useState } from "react";
import { useTheme } from "@/design-system/theme";

// The sequential scale for Atlas heat cells (activation and stage tracks) and the attention map: the design system's
// heat tokens (section 7), low values nearest the surface. Colours are read where the figure is drawn, so a project's
// own ramp and the theme apply.

/** Token stops of the scale, from zero to the maximum. */
export const heatTokens = [
	"--heat-0",
	"--heat-1",
	"--heat-2",
	"--heat-3",
	"--heat-4",
	"--heat-5",
	"--heat-6",
] as const;

/** The scale as a CSS gradient, for keys. */
export const heatGradient = `linear-gradient(90deg, ${heatTokens.map((t) => `var(${t})`).join(", ")})`;

export type Rgb = [number, number, number];

export type Palette = {
	/** Stops of the heat scale, zero first. */
	heat: Rgb[];
};

let probe: CanvasRenderingContext2D | null | undefined;

/** Resolve any CSS colour to RGB through a canvas, which normalises names, hex and rgb() alike. */
function toRgb(value: string): Rgb {
	if (probe === undefined)
		probe = document.createElement("canvas").getContext("2d");
	if (!probe) return [0, 0, 0];
	probe.fillStyle = "black";
	probe.fillStyle = value.trim() || "black";
	const resolved = String(probe.fillStyle);
	const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(resolved);
	if (hex) return [1, 2, 3].map((k) => Number.parseInt(hex[k], 16)) as Rgb;
	const parts = resolved.match(/[\d.]+/g)?.map(Number) ?? [0, 0, 0];
	return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0];
}

/** Read the scale from the tokens in effect at an element. */
export function readPalette(element: Element): Palette {
	const style = getComputedStyle(element);
	const token = (name: string) => toRgb(style.getPropertyValue(name));
	return { heat: heatTokens.map(token) };
}

/** The colour at a fraction (0–1) of the scale. */
export function heatRgb(stops: Rgb[], fraction: number): Rgb {
	const f = Math.min(1, Math.max(0, fraction)) * (stops.length - 1);
	const low = Math.floor(f);
	const high = Math.min(stops.length - 1, low + 1);
	const t = f - low;
	return [0, 1, 2].map((c) =>
		Math.round(stops[low][c] + (stops[high][c] - stops[low][c]) * t),
	) as Rgb;
}

export function rgbText([r, g, b]: Rgb) {
	return `rgb(${r} ${g} ${b})`;
}

/**
 * The palette at an element, read when it mounts and again when the theme changes. Known limit: if the tokens change
 * for another reason while the figure is shown (a different `data-project` ramp around it), the canvas and heat cells
 * keep the old colours until the result is opened again.
 */
export function usePalette(ref: RefObject<Element | null>) {
	const theme = useTheme();
	const [palette, setPalette] = useState<Palette | null>(null);
	// biome-ignore lint/correctness/useExhaustiveDependencies: the theme is why the tokens are read again
	useLayoutEffect(() => {
		if (ref.current) setPalette(readPalette(ref.current));
	}, [ref, theme]);
	return palette;
}
