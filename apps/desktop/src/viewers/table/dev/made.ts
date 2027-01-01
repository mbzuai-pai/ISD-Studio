// Tables as an agent's scripts write them, made here, and a stand-in that gives their rows as Studio's service does.
import type { Column, ReadTable, TableRow } from "../table";

type Made = {
	columns: readonly Column[];
	count: number;
	/** The cells of a data row, from 0 on. */
	cells: (row: number) => readonly string[];
};

/** A number between 0 and 1 that is always the same for this place. */
const chance = (row: number, column: number) => {
	const at = Math.sin(row * 127.1 + column * 311.7) * 43758.5453;
	return at - Math.floor(at);
};
const number = (name: string): Column => ({
	name,
	kind: "number",
	longest: 22,
});
const text = (name: string, longest = 10): Column => ({
	name,
	kind: "text",
	longest,
});
const sequence = (row: number, length: number) =>
	Array.from(
		{ length },
		(_, i) => "ACGU"[Math.floor(chance(row, i + 50) * 4)],
	).join("");
const KINDS = ["tRNA", "lncRNA", "snoRNA", "miRNA", "riboswitch"];
const idOf = (row: number) => `RNA-${String(row + 1).padStart(3, "0")}`;

/** What a comparison of two conditions gives: with "NA" where there was too little to say. */
const expression = (count: number): Made => ({
	columns: [
		text("rna_id", idOf(count - 1).length),
		text("class"),
		number("baseMean"),
		number("log2FoldChange"),
		number("lfcSE"),
		number("stat"),
		number("pvalue"),
		number("padj"),
		text("sequence", 114),
	],
	count,
	cells: (row) => {
		const change = (chance(row, 1) + chance(row, 2) + chance(row, 3) - 1.5) * 4;
		const error = 0.1 + chance(row, 4) * 0.5;
		const p = 10 ** (-Math.abs(change / error) * 0.8);
		return [
			idOf(row),
			KINDS[Math.floor(chance(row, 5) * KINDS.length)],
			String(Number((10 ** (chance(row, 6) * 5)).toFixed(3))),
			change.toFixed(6),
			error.toFixed(6),
			(change / error).toFixed(6),
			String(p),
			chance(row, 7) < 0.06 ? "NA" : String(Math.min(1, p * 9)),
			sequence(row, 24 + Math.floor(chance(row, 8) * 90)),
		];
	},
});

export const TABLES = {
	expression: expression(12_480),
	huge: expression(3_000_000),
	wide: {
		columns: [
			text("rna_id"),
			...Array.from({ length: 600 }, (_, i) => number(`sample_${i + 1}`)),
		],
		count: 2000,
		cells: (row: number) => [
			idOf(row),
			...Array.from({ length: 600 }, (_, i) =>
				String(Math.round(10 ** (chance(row, i) * 4))),
			),
		],
	},
	small: {
		columns: [text("Sample"), number("Reads"), text("")],
		count: 3,
		cells: (row: number) => [
			["WT", "∆loop", "=SUM(B1:B2)"][row],
			["1200", "-4", ""][row],
			["kept", "", "no"][row],
		],
	},
	long: {
		columns: [text("rna_id", 7), text("sequence", 5000), number("length")],
		count: 40,
		cells: (row: number) => {
			const length = row % 2 ? 60 + row : 4000 + row;
			return [idOf(row), sequence(row, length), String(length)];
		},
	},
	empty: {
		columns: [text("Sample"), number("Reads")],
		count: 0,
		cells: () => [],
	},
} satisfies { [name: string]: Made };
export type TableName = keyof typeof TABLES;

/** So much of a cell is given, unless all of it is asked for. */
const LONGEST = 2000;
/** A number is found as it is shown too, which is rounded. */
function isSameNumber(cell: string, find: string) {
	if (!/^[-+]?\d*(?:\.\d*(?:e[-+]?\d+)?|e[-+]?\d+)$/.test(find)) return false;
	const digits = find
		.replace(/e.*/, "")
		.replace(/[-+.]/g, "")
		.replace(/^0+/, "").length;
	return (
		digits >= 3 &&
		cell !== "" &&
		Number(Number(cell).toPrecision(digits)) === Number(find)
	);
}

const NOTHING = ["", "NA"];
/** Numbers by value, words as a person puts them, and what is missing at the end, whichever way. */
function inOrder(
	rows: number[],
	{ cells, columns }: Made,
	sort: number,
	down: boolean,
) {
	const way = down ? -1 : 1;
	const words = new Intl.Collator("en", { numeric: true });
	const keys = new Map(rows.map((row) => [row, cells(row)[sort]]));
	return rows.sort((a, b) => {
		const [x, y] = [keys.get(a) ?? "", keys.get(b) ?? ""];
		const [isX, isY] = [NOTHING.includes(x), NOTHING.includes(y)];
		if (isX || isY) return Number(isX) - Number(isY) || a - b;
		const by =
			columns[sort].kind === "number"
				? Number(x) - Number(y)
				: words.compare(x, y);
		return by * way || a - b;
	});
}

/** With `wait` in ms before each answer. */
export function readsOf(
	name: TableName,
	{
		wait = 0,
		notes = [],
		state = "current" as string,
		version = (): number => 1,
	} = {},
): ReadTable {
	const made: Made = TABLES[name];
	const orders = new Map<string, readonly number[]>();
	const orderOf = (sort: number | undefined, down: boolean, find: string) => {
		const key = JSON.stringify([sort, down, find]);
		const known = orders.get(key);
		if (known) return known;
		let rows = Array.from({ length: made.count }, (_, i) => i);
		if (find)
			rows = rows.filter((row) =>
				made
					.cells(row)
					.some(
						(cell, column) =>
							cell.toLowerCase().includes(find) ||
							(made.columns[column].kind === "number" &&
								isSameNumber(cell, find)),
					),
			);
		if (sort !== undefined) rows = inOrder(rows, made, sort, down);
		orders.set(key, rows);
		return rows;
	};
	return async ({
		from = 0,
		row,
		limit,
		sort,
		down = false,
		find = "",
		whole,
	}) => {
		if (wait) await new Promise((done) => setTimeout(done, wait));
		const isPlain = sort === undefined && !find;
		const order = isPlain ? undefined : orderOf(sort, down, find.toLowerCase());
		const total = order?.length ?? made.count;
		const place = row === undefined ? -1 : (order?.indexOf(row - 1) ?? row - 1);
		const begin =
			row === undefined ? from : Math.floor(Math.max(place, 0) / limit) * limit;
		const rows: TableRow[] = [];
		for (let at = begin; at < Math.min(begin + limit, total); at++) {
			const row = order?.[at] ?? at;
			const cells = made.cells(row);
			const cut = whole
				? []
				: cells.flatMap((cell, column) =>
						cell.length > LONGEST ? [column] : [],
					);
			rows.push({
				row: row + 1,
				cells: cut.length ? cells.map((cell) => cell.slice(0, LONGEST)) : cells,
				...(cut.length > 0 && { cut }),
			});
		}
		return {
			ref: { uri: `isd://studio/artifact/5?v=sha256:${version()}` },
			state,
			notes,
			columns: made.columns,
			rows_in_file: made.count,
			total,
			from: begin,
			at: place < 0 ? null : place,
			rows,
		};
	};
}
