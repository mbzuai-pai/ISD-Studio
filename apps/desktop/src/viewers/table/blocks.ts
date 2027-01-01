// What is taken of a table: blocks of cells, whole rows and whole columns, several of them together.
import { columnsText, count, rowsText } from "./table";

/** A cell, by its place in the order that is shown. -1 is the line of names. */
export type Place = { at: number; column: number };
/** From the cell where it was begun to the one where it ends, and all between; or whole rows, or whole columns. */
export type Block = {
	from: Place;
	to: Place;
	of?: "rows" | "columns";
	/** It is what is left of a block that had its names with it. */
	isNamed?: boolean;
};
/** From one cell to another, with the names where one of the two is a name. Along the names it is whole columns. */
export const blockOf = (from: Place, to: Place): Block => ({
	from,
	to,
	of: from.at < 0 && to.at < 0 ? "columns" : undefined,
});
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
/** Where there is one column each cell is as wide as its row: then it is a cell. */
export const isRows = (block: Block, extent: Extent) => {
	const { left, right } = spanOf(block, extent);
	return (
		block.of === "rows" ||
		(extent.columns > 1 && left === 0 && right === extent.columns - 1)
	);
};
/** And where there is one row, as high as its column. */
const isColumns = (block: Block, extent: Extent) => {
	const { top, foot } = spanOf(block, extent);
	return (
		block.of === "columns" ||
		(extent.total > 1 && top <= 0 && foot === extent.total - 1)
	);
};
/** The names of its columns are copied with it. */
const isNamed = (block: Block, extent: Extent) =>
	block.isNamed ||
	spanOf(block, extent).top < 0 ||
	isRows(block, extent) ||
	isColumns(block, extent);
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
	/** Of what it is made, by its shape and not by how somebody took it. */
	of: "rows" | "columns" | "cells";
	/** The names of these columns are copied too, and they are shaded then: as soon as there is a whole row, a whole column or a name. */
	isNamed: boolean;
};
export function takenOf(
	blocks: readonly Block[],
	extent: Extent,
): Taken | undefined {
	const { columns } = extent;
	const spans = blocks.map((block) => spanOf(block, extent));
	const cuts = [
		...new Set(spans.flatMap(({ top, foot }) => [Math.max(top, 0), foot + 1])),
	];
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
	if (parts.length === 0) return undefined;
	return {
		parts,
		columns: among(spans),
		rows: parts.reduce((all, { top, foot }) => all + foot - top + 1, 0),
		cells: parts.reduce(
			(all, { top, foot, columns }) => all + (foot - top + 1) * columns.length,
			0,
		),
		of: blocks.every((block) => isRows(block, extent))
			? "rows"
			: blocks.every((block) => isColumns(block, extent))
				? "columns"
				: "cells",
		isNamed: blocks.some((block) => isNamed(block, extent)),
	};
}

/** The blocks without these cells: what is left round them is up to four blocks. */
export const without = (
	blocks: readonly Block[],
	hole: Span,
	extent: Extent,
): Block[] =>
	blocks.flatMap((block) => {
		const all = spanOf(block, extent);
		const span = { ...all, top: Math.max(all.top, 0) };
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
							...(isNamed(block, extent) && { isNamed: true }),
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

/** Rows by their places, as few blocks as it can be. */
export function rowsAt(places: readonly number[], column: number): Block[] {
	const all = [...new Set(places)].sort((a, b) => a - b);
	const begins = all.filter((at, i) => i === 0 || all[i - 1] !== at - 1);
	const ends = all.filter((at, i) => all[i + 1] !== at + 1);
	return begins.map((at, i) => ({
		from: { at, column },
		to: { at: ends[i], column },
		of: "rows",
	}));
}

/** "3 rows", "2 columns", "24 cells". */
export const sizeText = ({ of, rows, columns, cells }: Taken) =>
	of === "rows"
		? rowsText(rows)
		: of === "columns"
			? columnsText(columns.length)
			: count(cells, "cell");
