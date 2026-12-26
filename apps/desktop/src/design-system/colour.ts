// Colour arithmetic for the design system's checks: the WCAG 2 contrast ratio, OKLab distance, and the colour-vision
// simulations the document uses (design system, sections 5.1, 5.2 and 7). Pure functions with no dependency, so the
// token tests and the token gallery share one implementation.

/** Red, green and blue, each 0–255 (not necessarily whole numbers). */
export type Rgb = [number, number, number];

export type Colour = { rgb: Rgb; alpha: number };

/** Parse `#rgb`, `#rrggbb`, `rgb(r g b / a)`, `rgb(r, g, b, a)`, and `color(srgb r g b / a)` (how a browser reports a
    `color-mix`); anything else throws. */
export function parseColour(value: string): Colour {
	const text = value.trim().toLowerCase();
	const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(text);
	if (short)
		return {
			rgb: [1, 2, 3].map((i) =>
				Number.parseInt(short[i] + short[i], 16),
			) as Rgb,
			alpha: 1,
		};
	const long = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})?$/.exec(
		text,
	);
	if (long)
		return {
			rgb: [1, 2, 3].map((i) => Number.parseInt(long[i], 16)) as Rgb,
			alpha: long[4] ? Number.parseInt(long[4], 16) / 255 : 1,
		};
	const fn = /^rgba?\(([^)]+)\)$/.exec(text);
	if (fn) {
		const parts = fn[1].split(/[\s,/]+/).filter(Boolean);
		if (parts.length >= 3) {
			const channel = (p: string) =>
				p.endsWith("%")
					? (Number.parseFloat(p) / 100) * 255
					: Number.parseFloat(p);
			const alpha =
				parts[3] === undefined
					? 1
					: parts[3].endsWith("%")
						? Number.parseFloat(parts[3]) / 100
						: Number.parseFloat(parts[3]);
			return {
				rgb: [channel(parts[0]), channel(parts[1]), channel(parts[2])],
				alpha,
			};
		}
	}
	const srgb =
		/^color\(srgb ([\d.e-]+) ([\d.e-]+) ([\d.e-]+)(?: \/ ([\d.e-]+))?\)$/.exec(
			text,
		);
	if (srgb)
		return {
			rgb: [1, 2, 3].map((i) => Number.parseFloat(srgb[i]) * 255) as Rgb,
			alpha: srgb[4] === undefined ? 1 : Number.parseFloat(srgb[4]),
		};
	throw new Error(`Not a colour this module reads: "${value}"`);
}

/** `#rrggbb` for an opaque colour. */
export function toHex([r, g, b]: Rgb): string {
	return `#${[r, g, b]
		.map((v) =>
			Math.round(Math.min(255, Math.max(0, v)))
				.toString(16)
				.padStart(2, "0"),
		)
		.join("")}`;
}

function toLinear(channel: number): number {
	const c = channel / 255;
	return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function fromLinear(linear: number): number {
	const c = Math.min(1, Math.max(0, linear));
	return 255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);
}

/** WCAG 2 relative luminance. */
export function luminance([r, g, b]: Rgb): number {
	return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

/** WCAG 2 contrast ratio, 1 to 21, of two opaque colours in either order. */
export function contrast(a: Rgb, b: Rgb): number {
	const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
	return (hi + 0.05) / (lo + 0.05);
}

/** A translucent colour over an opaque one, in sRGB, as a browser composites it. */
export function over(top: Colour, bottom: Rgb): Rgb {
	return [0, 1, 2].map(
		(i) => top.rgb[i] * top.alpha + bottom[i] * (1 - top.alpha),
	) as Rgb;
}

/** The better of the two letter colours on painted data (design system, section 5.3). */
export function lettersOn(fill: Rgb, light: Rgb, dark: Rgb): Rgb {
	return contrast(light, fill) >= contrast(dark, fill) ? light : dark;
}

export type Oklab = [number, number, number];

/** OKLab (Ottosson, 2020) of an sRGB colour. */
export function toOklab(rgb: Rgb): Oklab {
	const [r, g, b] = rgb.map(toLinear);
	const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
	const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
	const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
	return [
		0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
		1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
		0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
	];
}

/** Distance in OKLab times 100: the "ΔE" of the design system (sections 5.2 and 7). */
export function deltaE(a: Rgb, b: Rgb): number {
	const [l1, a1, b1] = toOklab(a);
	const [l2, a2, b2] = toOklab(b);
	return 100 * Math.hypot(l1 - l2, a1 - a2, b1 - b2);
}

export type Deficiency = "protanopia" | "deuteranopia" | "tritanopia";

// Machado, Oliveira and Fernandes (2009), severity 1.0, applied to linear sRGB.
const machado: Record<Deficiency, number[][]> = {
	protanopia: [
		[0.152286, 1.052583, -0.204868],
		[0.114503, 0.786281, 0.099216],
		[-0.003882, -0.048116, 1.051998],
	],
	deuteranopia: [
		[0.367322, 0.860646, -0.227968],
		[0.280085, 0.672501, 0.047413],
		[-0.01182, 0.04294, 0.968881],
	],
	tritanopia: [
		[1.255528, -0.076749, -0.178779],
		[-0.078411, 0.930809, 0.147602],
		[0.004733, 0.691367, 0.3039],
	],
};

export const deficiencies = Object.keys(machado) as Deficiency[];

/** How a person with full colour-vision deficiency of one kind sees a colour. */
export function simulate(rgb: Rgb, kind: Deficiency): Rgb {
	const linear = rgb.map(toLinear);
	return machado[kind].map((row) =>
		fromLinear(row[0] * linear[0] + row[1] * linear[1] + row[2] * linear[2]),
	) as Rgb;
}

/** The smallest ΔE between two colours under normal vision and under each simulated deficiency. */
export function smallestDeltaE(a: Rgb, b: Rgb) {
	const normal = deltaE(a, b);
	const deficient = Math.min(
		...deficiencies.map((k) => deltaE(simulate(a, k), simulate(b, k))),
	);
	return { normal, deficient };
}
