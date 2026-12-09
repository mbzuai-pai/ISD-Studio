// Max-pooling for the attention map. A canvas with more cells than screen pixels shows one arbitrary cell per pixel
// and drops the others, so a single strong query→key cell can vanish. Pooled, each pixel shows the strongest cell of
// the block it covers, and a click on that pixel picks that cell.

export type PooledMatrix = {
	/** Cells along each side of the matrix. */
	n: number;
	/** Cells per pixel along each side: 1 when the matrix fits its display. */
	factor: number;
	/** Pixels along each side, ceil(n / factor). The last block may hold fewer cells. */
	size: number;
	/**
	 * Per pixel, row-major: the largest value of its cells, each divided by its row's scale. A cell without a finite
	 * value is ignored; NaN when no cell of the block has one.
	 */
	values: Float64Array;
	/** Per pixel: the row-major index (row × n + column) of the cell that gave the value, or -1 when there is none. */
	cells: Int32Array;
};

/** Cells per pixel needed to fit n cells into `pixels` pixels along a side; 1 when they fit. */
export function poolFactor(n: number, pixels: number) {
	const available = Math.floor(pixels);
	return available >= n || available < 1 ? 1 : Math.ceil(n / available);
}

/**
 * Pool a square matrix to at most `pixels` pixels per side by taking the maximum of each factor × factor block.
 * `rowScale` divides each row first (the colour scale's bound for that row), so a pixel keeps the cell that draws
 * brightest; a missing or zero scale divides by 1. Ties keep the first cell in row-major order.
 */
export function maxPool(
	matrix: (number | null)[][],
	pixels: number,
	rowScale?: ArrayLike<number>,
): PooledMatrix {
	const n = matrix.length;
	const factor = poolFactor(n, pixels);
	const size = Math.ceil(n / factor);
	const values = new Float64Array(size * size).fill(Number.NaN);
	const cells = new Int32Array(size * size).fill(-1);
	for (let i = 0; i < n; i++) {
		const row = matrix[i];
		if (!row) continue;
		const scale = rowScale?.[i] || 1;
		const base = Math.floor(i / factor) * size;
		for (let j = 0; j < n; j++) {
			const v = row[j];
			if (v == null || !Number.isFinite(v)) continue;
			const f = v / scale;
			const p = base + Math.floor(j / factor);
			// NaN compares false, so the first value of a block always lands.
			if (!(f <= values[p])) {
				values[p] = f;
				cells[p] = i * n + j;
			}
		}
	}
	return { n, factor, size, values, cells };
}

/**
 * The cell a pointer at (x, y), as 0–1 fractions across the map, picks: the cell that gave its pixel the value, or
 * the cell under the pointer when the pixel has nothing above zero. Returns [row, column], 0-based.
 */
export function pickCell(
	pooled: PooledMatrix,
	x: number,
	y: number,
): [number, number] {
	const { n, factor, size } = pooled;
	const at = (f: number) => Math.max(0, Math.min(n - 1, Math.floor(f * n)));
	const row = at(y);
	const col = at(x);
	if (factor === 1) return [row, col];
	const p = Math.floor(row / factor) * size + Math.floor(col / factor);
	const cell = pooled.cells[p];
	return cell >= 0 && pooled.values[p] > 0
		? [Math.floor(cell / n), cell % n]
		: [row, col];
}
