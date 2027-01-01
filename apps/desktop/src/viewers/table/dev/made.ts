// Tables as an agent's scripts write them, made here, and a stand-in that gives their rows as Studio's service does.
import { type Column, isFound, type ReadTable, type TableRow } from "../table";

type Made = {
	columns: readonly Column[];
	count: number;
	decimal?: ",";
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
	/** Notes that somebody wrote in a spreadsheet: with lines, spaces and quotes of their own; and with commas in the numbers. */
	notes: {
		columns: [text("Sample", 6), text("Note\nby hand", 40), number("Kd")],
		count: 30,
		decimal: ",",
		cells: (row: number) => [
			`WT ${row + 1}`,
			[
				"first line\nsecond line\r\n=1+1",
				"two  spaces,\ttab",
				'"5\' UTR" cut',
				"plain",
			][row % 4],
			["1,5", "0,123456789", "12.25", row === 3 ? "mmol, see\nmemo" : "NA"][
				row % 4
			],
		],
	},
	letters: {
		columns: [text("Sample", 16), number("Reads")],
		count: 3,
		cells: (row: number) => [
			["контроль, 37 °C", "обработка", "ill, ill, ill, i"][row],
			`${row}`,
		],
	},
	/** Names with as many letters each, of which the first is the narrowest; and further down one that is longer. */
	names: {
		columns: [text("Gene", 16), number("Reads")],
		count: 300,
		cells: (row: number) => [
			["ENSG00000111111", "ENSG00000444888", "ENSG00000040034"][row] ??
				(row < 299 ? "ENSG00000171111" : "ENSG000004448880"),
			`${row}`,
		],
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
const NOTHING = ["", "NA"];
const numberOf = (text: string) => Number(text.replace(",", "."));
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
				? numberOf(x) - numberOf(y)
				: words.compare(x, y);
		return by * way || a - b;
	});
}

/** The file as it is later: from version 10 on a column more stands before the others, and from 20 on only the first three are left. */
const later = (made: Made, version: number): Made =>
	version >= 20
		? {
				...made,
				columns: made.columns.slice(0, 3),
				cells: (row) => made.cells(row).slice(0, 3),
			}
		: version >= 10
			? {
					...made,
					columns: [text("batch", 2), ...made.columns],
					cells: (row) => [`b${1 + (row % 3)}`, ...made.cells(row)],
				}
			: made;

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
	const first: Made = TABLES[name];
	const orders = new Map<string, readonly number[]>();
	const orderOf = (
		made: Made,
		sort: number | undefined,
		down: boolean,
		find: string,
	) => {
		const key = JSON.stringify([made.columns.length, sort, down, find]);
		const known = orders.get(key);
		if (known) return known;
		let rows = Array.from({ length: made.count }, (_, i) => i);
		if (find)
			rows = rows.filter((row) =>
				made
					.cells(row)
					.some((cell, column) =>
						isFound(cell, made.columns[column].kind, find, made.decimal),
					),
			);
		if (sort !== undefined) rows = inOrder(rows, made, sort, down);
		orders.set(key, rows);
		return rows;
	};
	return async ({
		from = 0,
		row,
		places,
		limit,
		sort,
		down = false,
		find = "",
		whole,
	}) => {
		if (wait) await new Promise((done) => setTimeout(done, wait));
		const made = later(first, version());
		const isPlain = sort === undefined && !find;
		const order = isPlain
			? undefined
			: orderOf(made, sort, down, find.toLowerCase());
		const total = order?.length ?? made.count;
		const placeOf = (row: number) => {
			const at = order ? order.indexOf(row - 1) : row - 1;
			return at < 0 || at >= total ? null : at;
		};
		const place = row === undefined ? null : placeOf(row);
		const begin =
			row === undefined ? from : Math.floor((place ?? 0) / limit) * limit;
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
			decimal: made.decimal ?? ".",
			rows_in_file: made.count,
			total,
			from: begin,
			at: place,
			places: places?.map(placeOf) ?? null,
			rows,
		};
	};
}
