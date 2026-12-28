// What the colour of a base says: a track of the record on the heat tokens, or on the two arms of the signed scale (design system,
// section 7), and the letter that can be read on it (section 5.3).
import { type RefObject, useLayoutEffect, useState } from "react";
import {
	contrast,
	deltaE,
	parseColour,
	type Rgb,
} from "@/design-system/colour";
import { useTheme } from "@/design-system/theme";
import { heatTokens, rgbText } from "@/pages/atlas/heat";

export type Track = {
	name: string;
	/** By position - 1. A position that was not measured has none. */
	values: readonly (number | null)[];
	least: number;
	most: number;
};

/** None where it was not measured, and a value that is no number is none. */
export function valueAt(track: Track, position: number): number | undefined {
	const value = track.values[position - 1];
	return typeof value === "number" && Number.isFinite(value)
		? value
		: undefined;
}

/** The two arms meet at zero, so a signed track reaches as far to either side. */
const signedTokens = [
	"--div-neg-4",
	"--div-neg-3",
	"--div-neg-2",
	"--div-neg-1",
	"--ink-3",
	"--div-pos-1",
	"--div-pos-2",
	"--div-pos-3",
	"--div-pos-4",
];
export const isSigned = ({ least, most }: Track) => least < 0 && most > 0;
const tokensOf = (track: Track) =>
	isSigned(track) ? signedTokens : heatTokens;

export type Scale = { rgb: readonly Rgb[]; places: readonly number[] };
/**
 * Each colour stands as far from the one before as it looks different from it, so that two values which are as far apart as two
 * others look so too. Evenly spaced, the first sixth of the light scale would hold two fifths of all that can be told apart, and a
 * low value would pass for one in the middle.
 */
export function scaleOf(rgb: readonly Rgb[], isSigned: boolean): Scale {
	/** From here to the end on one side, as shares of it. */
	const arm = (colours: readonly Rgb[]) => {
		const sums = [0];
		for (let i = 1; i < colours.length; i++)
			sums.push(sums[i - 1] + deltaE(colours[i - 1], colours[i]));
		const all = sums[sums.length - 1] || 1;
		return sums.map((sum) => sum / all);
	};
	if (!isSigned) return { rgb, places: arm(rgb) };
	// Both arms begin at zero, in the middle.
	const middle = (rgb.length - 1) / 2;
	const below = arm(rgb.slice(0, middle + 1).reverse());
	const above = arm(rgb.slice(middle));
	return {
		rgb,
		places: [
			...below.map((place) => (1 - place) / 2).reverse(),
			...above.slice(1).map((place) => (1 + place) / 2),
		],
	};
}
/** The colour of a value, given as its share of the way from the least to the most. */
export function colourAt({ rgb, places }: Scale, share: number): Rgb {
	const at = Math.min(1, Math.max(0, share));
	const next = Math.max(
		1,
		places.findIndex((place) => place >= at),
	);
	if (rgb.length < 2) return rgb[0];
	const [from, to] = [places[next - 1], places[next]];
	const part = (at - from) / (to - from || 1);
	return [0, 1, 2].map((c) =>
		Math.round(rgb[next - 1][c] + (rgb[next][c] - rgb[next - 1][c]) * part),
	) as Rgb;
}
/** The scale as it is drawn in the legend. */
export const gradientOf = ({ rgb, places }: Scale) =>
	`linear-gradient(90deg, ${rgb
		.map((colour, i) => `${rgbText(colour)} ${(places[i] * 100).toFixed(1)}%`)
		.join(", ")})`;
/** The ends of the scale. A signed one is as long on either side of zero. */
export function endsOf(track: Track): [number, number] {
	if (!isSigned(track)) return [track.least, track.most];
	const far = Math.max(-track.least, track.most);
	return [-far, far];
}

export type Painted = {
	/** Left out for a base that was not measured: its edge is dotted, so that it is not taken for the lowest value. */
	fill?: string;
	/** Its letter. */
	on: string;
};

/** The scale of a track, or the one colour of bases without one, in the colours in effect at an element. */
export function useScale(
	at: RefObject<Element | null>,
	track: Track | undefined,
): { track?: Track; scale: Scale } | undefined {
	const theme = useTheme();
	const [read, setRead] = useState<{ track?: Track; scale: Scale }>();
	// biome-ignore lint/correctness/useExhaustiveDependencies: the theme is why the tokens are read again
	useLayoutEffect(() => {
		if (!at.current) return;
		const style = getComputedStyle(at.current);
		const tokens = track ? tokensOf(track) : ["--ink-3"];
		setRead({
			track,
			scale: scaleOf(
				tokens.map((token) => parseColour(style.getPropertyValue(token)).rgb),
				track !== undefined && isSigned(track),
			),
		});
	}, [at, track, theme]);
	return read;
}

/** The colours of all bases, by position - 1; read again when the theme changes. */
export function usePaint(
	at: RefObject<Element | null>,
	track: Track | undefined,
	length: number,
): readonly Painted[] {
	const stops = useScale(at, track);
	const [painted, setPainted] = useState<readonly Painted[]>([]);
	useLayoutEffect(() => {
		if (!stops) return;
		const [from, to] = stops.track ? endsOf(stops.track) : [0, 1];
		const paint = (value: number): Painted => {
			const rgb = colourAt(stops.scale, (value - from) / (to - from || 1));
			return {
				fill: rgbText(rgb),
				// Whichever of the two has the higher contrast with it.
				on:
					contrast(rgb, [0, 0, 0]) > contrast(rgb, [255, 255, 255])
						? "var(--on-data-dark)"
						: "var(--on-data-light)",
			};
		};
		const plain = paint(0);
		setPainted(
			Array.from({ length }, (_, i) => {
				if (!stops.track) return plain;
				const value = valueAt(stops.track, i + 1);
				return value === undefined ? { on: "var(--chalk)" } : paint(value);
			}),
		);
	}, [stops, length]);
	return painted;
}
