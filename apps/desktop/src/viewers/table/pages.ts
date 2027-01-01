// The rows of a table that are here, in one order.
import { Pages as Kept } from "../pages";
import type { Query, ReadTable, TablePage, TableRow } from "./table";

export { PAGE } from "../pages";

const rowsOf = ({ from, rows }: TablePage) => ({ from, items: rows });

export class Pages extends Kept<TableRow> {
	constructor(
		read: ReadTable,
		readonly query: Query,
		readonly first: TablePage,
		/** The file is another one by now. */
		onOther: () => void,
	) {
		let isOther = false;
		const reads = async (from: number, limit: number, whole?: boolean) => {
			const page = await read({ from, limit, ...query, whole });
			if (page.ref.uri !== first.ref.uri) {
				// Several answers can say so at the same time.
				if (!isOther) onOther();
				isOther = true;
				throw new Error("The file has changed meanwhile.");
			}
			return rowsOf(page);
		};
		super(rowsOf(first), first.total, reads, ({ cut }) => !cut, "These rows");
	}
	rowAt = this.itemAt;
	/** Goes through all rows of a stretch with these columns whole, also those that are not kept here. */
	each = (
		from: number,
		to: number,
		columns: readonly number[],
		takes: (row: TableRow) => void,
	) =>
		this.goesThrough(
			from,
			to,
			({ cut }) => !cut?.some((column) => columns.includes(column)),
			takes,
			"A cell in it is too long.",
		);
	all = async (from: number, to: number, columns: readonly number[]) => {
		const rows: TableRow[] = [];
		await this.each(from, to, columns, (row) => void rows.push(row));
		return rows;
	};
	/** One row, as far as it is given at once. */
	one = async (at: number) => (await this.all(at, at, []))[0];
}
