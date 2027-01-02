// A matrix as a picture: a square for each value, in the colour that it has among the numbers. Each piece of values is painted once, a
// pixel for a value, and then only enlarged, so that moving it costs nothing.
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { over, parseColour } from "@/design-system/colour";
import { useTheme } from "@/design-system/theme";
import { colourAt } from "../structure/paint";
import { type Box, numberIn } from "./array";
import { type Level, RARE, type Shares } from "./cells";
import type { Colours } from "./Summary";
import type { Tiles } from "./tiles";

/** So many steps of colour are told apart. */
const STEPS = 256;
/** Smaller than this, in pixels of the screen, a cell is drawn with the exact share that it has of each pixel. */
const CRISP = 8;
/** So many cells are put together at a time, to each side. */
const BLOCK = 64;
/** What is only known from larger cells while its own are on their way is this pale, once that takes longer. */
const PALE = 0.45;

type Piece = readonly (readonly string[])[];
const ONE: Level = { down: 1, along: 1 };
const nameOf = ({ down, along }: Level) => `${down} ${along}`;
const sheetOf = () => ({
	at: document.createElement("canvas"),
	like: "",
	images: [] as readonly HTMLCanvasElement[],
});
/** The same canvas, as large as this and with nothing on it. */
function blankOf(at: HTMLCanvasElement, width: number, height: number) {
	at.width = width;
	at.height = height;
	return at.getContext("2d");
}

export function Picture({
	tiles,
	version,
	box,
	unit,
	top,
	left,
	width,
	height,
	colours,
	level,
	shares,
	isLate,
}: {
	tiles: Tiles;
	/** Of what is here of them. */
	version: number;
	/** What is in sight. */
	box: Box;
	/** How wide and how high a value is, in pixels, and how far the picture has been moved. */
	unit: { x: number; y: number };
	top: number;
	left: number;
	width: number;
	height: number;
	colours: Colours;
	/** So many values share a pixel that it is drawn in cells of them. */
	level?: Level;
	shares: Shares;
	/** What is missing is on its way for a while now. */
	isLate: boolean;
}) {
	const canvas = useRef<HTMLCanvasElement>(null);
	/** What has been put together last: to move it costs nothing then. */
	const [sheets] = useState(() => ({
		own: sheetOf(),
		other: sheetOf(),
		plain: document.createElement("canvas"),
	}));
	const theme = useTheme();
	// biome-ignore lint/correctness/useExhaustiveDependencies: in another theme and with other colours they are painted anew
	const painted = useMemo(
		() => new WeakMap<Piece | Float64Array, HTMLCanvasElement>(),
		[colours, theme, shares],
	);
	// biome-ignore lint/correctness/useExhaustiveDependencies: another version has other pieces
	useLayoutEffect(() => {
		const at = canvas.current;
		const pen = at?.getContext("2d");
		if (!at || !pen) return;
		// What was drawn for another size would stand there, and beside the numbers of other rows.
		if (width <= 0 || height <= 0) return void blankOf(at, 0, 0);
		const dense = window.devicePixelRatio || 1;
		at.width = Math.round(width * dense);
		at.height = Math.round(height * dense);
		const { scale, from, to } = colours;
		const steps = Array.from({ length: STEPS }, (_, i) =>
			colourAt(scale, i / (STEPS - 1)),
		);
		const style = getComputedStyle(at);
		const [missing, ground] = ["--missing", "--ink"].map(
			(token) => parseColour(style.getPropertyValue(token)).rgb,
		);
		// Where much of it is no number it is not louder than what is, and a single one is not lost.
		const alpha = shares.odd < RARE ? 1 : 0.5;
		const odd = over({ rgb: missing, alpha }, ground);
		const paints = (
			piece: Piece | Float64Array,
			rows: number,
			columns: number,
			valueAt: (y: number, x: number) => number,
		) => {
			const known = painted.get(piece);
			if (known) return known;
			const own = document.createElement("canvas");
			own.width = columns;
			own.height = rows;
			const image = new ImageData(columns, rows);
			for (let y = 0; y < rows; y++)
				for (let x = 0; x < columns; x++) {
					const value = valueAt(y, x);
					const share = (value - from) / (to - from);
					const [r, g, b] = Number.isNaN(value)
						? odd
						: steps[Math.round(Math.min(1, Math.max(0, share)) * (STEPS - 1))];
					image.data.set([r, g, b, 255], (y * columns + x) * 4);
				}
			own.getContext("2d")?.putImageData(image, 0, 0);
			painted.set(piece, own);
			return own;
		};
		/**
		 * All pieces of one size of cells, as one image and so without seams. A cell that takes one pixel here and two there would draw knots
		 * and stripes that the values do not have: so each pixel has of each cell what it covers of it.
		 */
		const lays = (
			pieces: readonly { image: HTMLCanvasElement; x: number; y: number }[],
			{ down, along }: Level,
			/** What is meant to be seen, and not what stands in for it. */
			isOwn: boolean,
			alpha = 1,
		) => {
			if (pieces.length === 0) return;
			const [wide, high] = [unit.x * along * dense, unit.y * down * dense];
			const isCrisp = [wide, high].every(
				(size) => size >= CRISP || Number.isInteger(size),
			);
			const [xs, ys] = isCrisp ? [1, 1] : [Math.ceil(wide), Math.ceil(high)];
			// A little more than what is in sight: whoever moves it sees what is painted already.
			const [x, y] = [box.left / along, box.top / down].map(
				(n) => Math.floor(n / BLOCK) * BLOCK,
			);
			const [columns, rows] = [
				[box.right / along, cells.all.columns / along, x],
				[box.foot / down, cells.all.rows / down, y],
			].map(
				([to, all, from]) =>
					Math.min((Math.floor(to / BLOCK) + 1) * BLOCK, Math.ceil(all)) - from,
			);
			const like = [down, along, x, y, columns, rows, xs, ys].join();
			const images = pieces.map(({ image }) => image);
			const sheet = sheets[isOwn ? "own" : "other"];
			if (
				sheet.like !== like ||
				sheet.images.length !== images.length ||
				sheet.images.some((image, i) => image !== images[i])
			) {
				const plain = xs * ys === 1 ? sheet.at : sheets.plain;
				const own = blankOf(plain, columns, rows);
				for (const piece of pieces)
					own?.drawImage(piece.image, piece.x - x, piece.y - y);
				if (plain !== sheet.at) {
					const large = blankOf(sheet.at, columns * xs, rows * ys);
					if (large) large.imageSmoothingEnabled = false;
					large?.drawImage(plain, 0, 0, columns * xs, rows * ys);
				}
				sheet.like = like;
				sheet.images = images;
			}
			pen.imageSmoothingEnabled = !isCrisp;
			pen.globalAlpha = alpha;
			pen.drawImage(
				sheet.at,
				x * wide - left * dense,
				y * high - top * dense,
				columns * wide,
				rows * high,
			);
			pen.globalAlpha = 1;
		};
		const { cells } = tiles;
		const isWhole = tiles.isHere(level, box);
		const own = level ?? ONE;
		// The larger cells first: where the others are on their way there is something already, and nothing flashes.
		for (const { level, pieces } of cells.within(own, box, isWhole))
			lays(
				pieces.map((piece) => {
					const { row, column, rows, columns } = piece;
					const { down, along } = piece.cells;
					const { value } = cells.looks(piece, shares);
					const image = paints(
						value,
						rows,
						columns,
						(y, x) => value[y * columns + x],
					);
					return { image, x: column / along, y: row / down };
				}),
				level,
				nameOf(level) === nameOf(own),
				isLate && nameOf(level) !== nameOf(own) ? PALE : 1,
			);
		if (level) return;
		lays(
			tiles
				.within(box)
				.filter(({ piece }) => piece.length > 0 && piece[0].length > 0)
				.map(({ row, column, piece }) => ({
					image: paints(piece, piece.length, piece[0].length, (y, x) =>
						numberIn(piece[y][x]),
					),
					x: column,
					y: row,
				})),
			ONE,
			true,
		);
	}, [
		tiles,
		version,
		painted,
		colours,
		box.top,
		box.foot,
		box.left,
		box.right,
		unit.x,
		unit.y,
		level?.down,
		level?.along,
		shares,
		isLate,
		top,
		left,
		width,
		height,
	]);
	return (
		<canvas
			ref={canvas}
			aria-hidden
			data-slot="array-picture"
			style={{ width, height }}
			className="absolute top-0 left-0"
		/>
	);
}
