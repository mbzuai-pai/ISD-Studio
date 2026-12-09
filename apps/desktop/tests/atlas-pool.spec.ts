import { expect, test } from "@playwright/test";
import { maxPool, pickCell, poolFactor } from "../src/pages/atlas/pool";

// Unit tests of the attention map's max-pooling; no page is opened. A 1,022-nt map on a 440 or 240 px canvas has
// 2.3 to 4.3 cells per screen pixel: drawn one pixel per cell, the browser would keep one cell per pixel and drop the
// rest, so a single strong cell could vanish.

const n = 1022;
const peak = { row: 517, col: 303, value: 0.91 };

/** Low noise below 0.01 everywhere, and one planted peak. */
function planted() {
	let a = 1;
	const noise = () => {
		a = (a * 1664525 + 1013904223) >>> 0;
		return (a / 2 ** 32) * 0.01;
	};
	const matrix = Array.from({ length: n }, () =>
		Array.from({ length: n }, noise),
	);
	matrix[peak.row][peak.col] = peak.value;
	return matrix;
}

for (const pixels of [440, 240]) {
	test(`a single attention peak survives max-pooling a 1,022-nt map to ${pixels} px`, () => {
		const pooled = maxPool(planted(), pixels);
		const f = Math.ceil(n / pixels);
		expect(pooled.factor).toBe(f);
		expect(pooled.size).toBe(Math.ceil(n / f));
		expect(pooled.size).toBeLessThanOrEqual(pixels);
		const block = {
			row: Math.floor(peak.row / f),
			col: Math.floor(peak.col / f),
		};
		const p = block.row * pooled.size + block.col;
		expect(pooled.values[p]).toBe(peak.value);
		expect(pooled.cells[p]).toBe(peak.row * n + peak.col);
		// The peak is the only bright pixel.
		expect(Array.from(pooled.values).filter((v) => v > 0.5)).toEqual([
			peak.value,
		]);
		// Anywhere on the peak's pixel, a click picks the peak itself.
		for (const [dy, dx] of [
			[0.01, 0.01],
			[0.5, 0.5],
			[0.99, 0.99],
		]) {
			const x = ((block.col + dx) * f) / n;
			const y = ((block.row + dy) * f) / n;
			expect(pickCell(pooled, x, y)).toEqual([peak.row, peak.col]);
		}
	});
}

test("each pooled pixel is the maximum of its block, with missing values and row scales", () => {
	// 37 cells into 10 pixels: blocks of 4, the last one a single cell.
	const size = 37;
	let a = 5;
	const next = () => {
		a = (a * 1664525 + 1013904223) >>> 0;
		return a / 2 ** 32;
	};
	const matrix = Array.from({ length: size }, () =>
		Array.from({ length: size }, () => (next() < 0.2 ? null : next())),
	);
	for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) matrix[i][j] = null; // one block with no value
	const rowScale = Array.from({ length: size }, (_, i) => 1 + (i % 3));
	const pooled = maxPool(matrix, 10, rowScale);
	expect(pooled.factor).toBe(4);
	expect(pooled.size).toBe(10);
	for (let r = 0; r < pooled.size; r++)
		for (let c = 0; c < pooled.size; c++) {
			let best = Number.NaN;
			let cell = -1;
			for (let i = r * 4; i < Math.min(size, r * 4 + 4); i++)
				for (let j = c * 4; j < Math.min(size, c * 4 + 4); j++) {
					const v = matrix[i][j];
					if (v == null) continue;
					if (Number.isNaN(best) || v / rowScale[i] > best) {
						best = v / rowScale[i];
						cell = i * size + j;
					}
				}
			expect(pooled.values[r * 10 + c]).toBe(best);
			expect(pooled.cells[r * 10 + c]).toBe(cell);
		}
	// A pixel with no value picks the cell under the pointer.
	expect(Number.isNaN(pooled.values[0])).toBe(true);
	expect(pickCell(pooled, 2.5 / size, 1.5 / size)).toEqual([1, 2]);
});

test("a map that fits its display is not pooled", () => {
	expect(poolFactor(4, 440)).toBe(1);
	expect(poolFactor(440, 440)).toBe(1);
	expect(poolFactor(441, 440)).toBe(2);
	const matrix = [
		[0.1, 0.4],
		[null, 0],
	];
	const pooled = maxPool(matrix, 440, [0.4, 1]);
	expect(pooled.factor).toBe(1);
	expect(Array.from(pooled.values)).toEqual([0.25, 1, Number.NaN, 0]);
	expect(pickCell(pooled, 0.75, 0.25)).toEqual([0, 1]);
	expect(pickCell(pooled, 0.25, 0.75)).toEqual([1, 0]);
});
