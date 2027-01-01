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
	empty: {
		columns: [text("Sample"), number("Reads")],
		count: 0,
		cells: () => [],
	},
} satisfies { [name: string]: Made };
export type TableName = keyof typeof TABLES;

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
				made.cells(row).some((cell) => cell.toLowerCase().includes(find)),
			);
		if (sort !== undefined) rows = inOrder(rows, made, sort, down);
		orders.set(key, rows);
		return rows;
	};
	return async ({ from, limit, sort, down = false, find = "" }) => {
		if (wait) await new Promise((done) => setTimeout(done, wait));
		const isPlain = sort === undefined && !find;
		const order = isPlain ? undefined : orderOf(sort, down, find.toLowerCase());
		const total = order?.length ?? made.count;
		const rows: TableRow[] = [];
		for (let at = from; at < Math.min(from + limit, total); at++) {
			const row = order?.[at] ?? at;
			rows.push({ row: row + 1, cells: made.cells(row) });
		}
		return {
			ref: { uri: `isd://studio/artifact/5?v=sha256:${version()}` },
			state,
			notes,
			columns: made.columns,
			rows_in_file: made.count,
			total,
			from,
			rows,
		};
	};
}
