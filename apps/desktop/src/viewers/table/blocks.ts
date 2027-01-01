// What is taken of a table: blocks of cells, whole rows and whole columns, several of them together.
import { columnsText, count, rowsText } from "./table";

/** A cell, by its place in the order that is shown. -1 is the line of names. */
export type Place = { at: number; column: number };
/** From the cell where it was begun to the one where it ends, and all between; or whole rows, or whole columns. */
export type Block = { from: Place; to: Place; of?: "rows" | "columns" };
export type Span = { top: number; foot: number; left: number; right: number };
/** How many rows there are in this order, and how many columns. */
export type Extent = { total: number; columns: number };

export const spanOf = (
	{ from, to, of }: Block,
	{ total, columns }: Extent,
): Span => ({
	top: of === "columns" ? 0 : Math.min(from.at, to.at),
	foot: of === "columns" ? total - 1 : Math.max(from.at, to.at),
	left: of === "rows" ? 0 : Math.min(from.column, to.column),
	right: of === "rows" ? columns - 1 : Math.max(from.column, to.column),
});
/** All of one is in the other. */
export const isWithin = (one: Span, other: Span) =>
	one.top >= other.top &&
	one.foot <= other.foot &&
	one.left >= other.left &&
	one.right <= other.right;

/** Some rows that lie together, and the columns that are taken in each of them. */
export type Part = { top: number; foot: number; columns: readonly number[] };
/** All that was taken, each cell once: from the top down, and the columns from the left. */
export type Taken = {
	parts: readonly Part[];
	columns: readonly number[];
	rows: number;
	cells: number;
	/**
	 * Of what it is made, by its shape and not by how somebody took it. Whole rows and whole columns are copied with the names, and the
	 * names are shaded then.
	 */
	of: "rows" | "columns" | "cells";
};
export function takenOf(
	blocks: readonly Block[],
	{ total, columns }: Extent,
): Taken | undefined {
	const spans = blocks.map((block) => spanOf(block, { total, columns }));
	if (spans.length === 0) return undefined;
	const cuts = [...new Set(spans.flatMap(({ top, foot }) => [top, foot + 1]))];
	cuts.sort((a, b) => a - b);
	const among = (spans: readonly Span[]) =>
		Array.from({ length: columns }, (_, column) => column).filter((column) =>
			spans.some(({ left, right }) => column >= left && column <= right),
		);
	const parts = cuts
		.slice(0, -1)
		.map((top, i) => ({
			top,
			foot: cuts[i + 1] - 1,
			columns: among(
				spans.filter((one) => one.top <= top && one.foot >= cuts[i + 1] - 1),
			),
		}))
		.filter(({ columns }) => columns.length > 0);
	// Where there is one column each cell is as wide as its row, and where there is one row as high as its column: then it is a cell.
	const isRows = ({ of }: Block, i: number) =>
		of === "rows" ||
		(columns > 1 && spans[i].left === 0 && spans[i].right === columns - 1);
	const isColumns = ({ of }: Block, i: number) =>
		of === "columns" ||
		(total > 1 && spans[i].top === 0 && spans[i].foot === total - 1);
	return {
		parts,
		columns: among(spans),
		rows: parts.reduce((all, { top, foot }) => all + foot - top + 1, 0),
		cells: parts.reduce(
			(all, { top, foot, columns }) => all + (foot - top + 1) * columns.length,
			0,
		),
		of: blocks.every(isRows)
			? "rows"
			: blocks.every(isColumns)
				? "columns"
				: "cells",
	};
}

/** The blocks without these cells: what is left round them is up to four blocks. */
export const without = (
	blocks: readonly Block[],
	hole: Span,
	extent: Extent,
): Block[] =>
	blocks.flatMap((block) => {
		const span = spanOf(block, extent);
		const [top, foot, left, right] = [
			Math.max(span.top, hole.top),
			Math.min(span.foot, hole.foot),
			Math.max(span.left, hole.left),
			Math.min(span.right, hole.right),
		];
		if (top > foot || left > right) return [block];
		const piece = (one: Span, of: Block["of"]): Block[] =>
			one.top > one.foot || one.left > one.right
				? []
				: [
						{
							from: { at: one.top, column: one.left },
							to: { at: one.foot, column: one.right },
							of,
						},
					];
		const rows = block.of === "rows" ? "rows" : undefined;
		const columns =
			block.of === "columns" && top === span.top && foot === span.foot
				? "columns"
				: undefined;
		return [
			...piece({ ...span, foot: top - 1 }, rows),
			...piece({ ...span, top: foot + 1 }, rows),
			...piece({ top, foot, left: span.left, right: left - 1 }, columns),
			...piece({ top, foot, left: right + 1, right: span.right }, columns),
		];
	});

/** "3 rows", "2 columns", "24 cells". */
export const sizeText = ({ of, rows, columns, cells }: Taken) =>
	of === "rows"
		? rowsText(rows)
		: of === "columns"
			? columnsText(columns.length)
			: count(cells, "cell");
