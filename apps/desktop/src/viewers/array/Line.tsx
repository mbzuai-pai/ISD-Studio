// The values of an array with one axis as a line: a loss over its steps, a signal along a sequence. Where more values than there are
// pixels stand beside each other, each pixel shows from the least to the greatest of them, so that no peak is lost.
import { useLayoutEffect, useRef } from "react";
import { useTheme } from "@/design-system/theme";
import type { Reach } from "./array";
import type { Level, Stretch } from "./cells";
import type { Tiles } from "./tiles";

/** So much room there is over the highest and under the lowest value, in pixels. */
const ROOM = 8;
/** So far apart each value has a dot of its own. */
const DOTS = 8;
/** And nearer to each other than this they are more a field than a line. */
const DENSE = 2;
/** So high are the signs of what is no number. */
const SIGN = 5;

/** How far down a value stands. Halves, since the way between the two largest numbers there are is none that a number can have. */
export const downOf = (value: number, { from, to }: Reach, height: number) =>
	ROOM +
	(1 - (value / 2 - from / 2) / (to / 2 - from / 2)) * (height - 2 * ROOM);

/** Which values or cells of it are drawn. */
const nthIn = ({ row, each, from, to, least }: Stretch) => [
	Math.max(Math.floor((from - row) / each), 0),
	Math.min(Math.floor((to - row) / each), least.length - 1),
];

/** The least and the greatest of those between two places, as far as they are here. */
export function endsIn(
	tiles: Tiles,
	level: Level | undefined,
	from: number,
	to: number,
): readonly [number, number] | undefined {
	let [least, greatest] = [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];
	for (const one of tiles.over(level, from, to)) {
		const [first, last] = nthIn(one);
		for (let i = first; i <= last; i++) {
			// Of a cell without any number both are none.
			if (one.least[i] < least) least = one.least[i];
			if (one.greatest[i] > greatest) greatest = one.greatest[i];
		}
	}
	return least <= greatest ? [least, greatest] : undefined;
}

/** All values that come to stand in one pixel. */
type Column = {
	x: number;
	first: number;
	last: number;
	least: number;
	greatest: number;
	/** What is no number is among them, or infinite. */
	isOdd: boolean;
	/** They come from cells, in which nobody knows the order of the values. */
	isLoose: boolean;
};

export function Line({
	tiles,
	level,
	version,
	reach,
	from,
	to,
	unit,
	most,
	left,
	width,
	height,
}: {
	tiles: Tiles;
	/** So many values share a pixel that it is drawn by cells of them. */
	level?: Level;
	/** Of what is here of them. */
	version: number;
	reach: Reach;
	/** The first and the last one that is drawn. */
	from: number;
	to: number;
	/** How wide a value is, in pixels, and how far the line has been moved. */
	unit: number;
	/** In cells of at most so many values it is drawn until smaller ones have come. */
	most: number;
	left: number;
	width: number;
	height: number;
}) {
	const canvas = useRef<HTMLCanvasElement>(null);
	const theme = useTheme();
	// biome-ignore lint/correctness/useExhaustiveDependencies: another version has other pieces, and another theme other colours
	useLayoutEffect(() => {
		const at = canvas.current;
		const pen = at?.getContext("2d");
		if (!at || !pen || width <= 0 || height <= 0) return;
		const dense = window.devicePixelRatio || 1;
		const wholes = Math.round(width * dense);
		at.width = wholes;
		at.height = Math.round(height * dense);
		pen.scale(dense, dense);
		const style = getComputedStyle(at);
		const [warning, quiet] = ["--warning", "--quiet"].map((token) =>
			style.getPropertyValue(token).trim(),
		);
		// Where it goes up and down with each pixel, as noise does, it would be a black field.
		const ink = unit < DENSE ? quiet : style.color;

		// ---- What stands in each pixel ----
		/** One line after the other: where a value is missing, or is no number, it ends. */
		const lines: Column[][] = [];
		let open: Column[] | undefined;
		let column: Column | undefined;
		let pixel = Number.NaN;
		const ends = () => {
			if (!column) return;
			if (Number.isNaN(column.first)) open = undefined;
			else if (open) open.push(column);
			else {
				open = [column];
				lines.push(open);
			}
			if (column.isOdd) odd.push(column.x);
			column = undefined;
		};
		const odd: number[] = [];
		let next = from;
		for (const one of tiles.over(level, from, to, most)) {
			const { row, each, least, greatest } = one;
			/** Many of them stand in one pixel. */
			const isFine = unit * each * dense < 1;
			if (one.from > next) {
				// What is on its way is no line from what is before it to what is behind it.
				ends();
				open = undefined;
			}
			const [begins, last] = nthIn(one);
			for (let i = begins; i <= last; i++) {
				const [low, high] = [least[i], greatest[i]];
				// Of a cell that stands in for smaller ones only what it stands in for, and the last of all can have fewer values: the middle
				// of a whole one could be in what has come already, or beyond the end.
				const begin = Math.max(row + i * each, one.from);
				const end = Math.min(row + (i + 1) * each, one.to + 1);
				const x = ((begin + end) / 2) * unit - left;
				// The pane is not as wide as so many whole pixels, and what is in the rest of one is seen in the last.
				const at = Math.floor(x * dense);
				const nth = isFine ? Math.min(at, wholes - 1) : at;
				if (nth !== pixel || !column) {
					ends();
					pixel = nth;
					column = {
						// Where many share a pixel it is all of that one: between two there would be stripes that the values do not have.
						x: isFine ? (pixel + 0.5) / dense : x,
						first: Number.NaN,
						last: Number.NaN,
						least: Number.POSITIVE_INFINITY,
						greatest: Number.NEGATIVE_INFINITY,
						isOdd: false,
						isLoose: each > 1,
					};
				}
				if (one.odd ? one.odd[i][0] > 0 : !Number.isFinite(low))
					column.isOdd = true;
				if (!Number.isFinite(low)) continue;
				if (Number.isNaN(column.first)) column.first = low;
				column.last = high;
				if (low < column.least) column.least = low;
				if (high > column.greatest) column.greatest = high;
			}
			next = one.to + 1;
		}
		ends();

		// ---- The line ----
		const y = (value: number) => downOf(value, reach, height);
		pen.strokeStyle = ink;
		pen.fillStyle = ink;
		pen.lineWidth = unit < DENSE ? 1 : 1.25;
		pen.lineJoin = "round";
		for (const line of lines) {
			pen.beginPath();
			/** Where the line has come to. */
			let now = Number.NaN;
			for (const { x, first, last, least, greatest, isLoose } of line) {
				if (isLoose) {
					// On the shortest way: in at the end that is nearer, and out at the other one.
					const isUp = !(Math.abs(now - greatest) < Math.abs(now - least));
					pen.lineTo(x, y(isUp ? least : greatest));
					now = isUp ? greatest : least;
					pen.lineTo(x, y(now));
					continue;
				}
				now = last;
				pen.lineTo(x, y(first));
				if (least === greatest) continue;
				pen.lineTo(x, y(least));
				pen.lineTo(x, y(greatest));
				pen.lineTo(x, y(last));
			}
			pen.stroke();
			if (unit < DOTS && line.length > 1) continue;
			for (const { x, first } of line) {
				pen.beginPath();
				pen.arc(x, y(first), 2, 0, 2 * Math.PI);
				pen.fill();
			}
		}
		const wide = Math.max(Math.min(unit - 1, DOTS), 3);
		pen.fillStyle = warning;
		for (const x of odd) pen.fillRect(x - wide / 2, height - SIGN, wide, SIGN);
	}, [
		tiles,
		level,
		version,
		theme,
		reach,
		from,
		to,
		unit,
		most,
		left,
		width,
		height,
	]);
	return (
		<canvas
			ref={canvas}
			aria-hidden
			data-slot="array-line"
			style={{ width, height }}
			className="absolute top-0 left-0 text-chalk"
		/>
	);
}
