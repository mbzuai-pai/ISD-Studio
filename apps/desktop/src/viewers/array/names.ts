// The names of the rows: a script that writes several arrays of the same things writes the names of these beside them, as `ids`. Then they
// stand beside the rows of all of them, and a row can be found by its name.
import type { ArrayEntry, ReadArray } from "./array";
import { ALONG, Tiles } from "./tiles";

/** What such an array is called. Others of as many texts are the kinds of the things, or their sequences. */
const USUAL =
	/(?:^|[._\-/ ])(?:ids?|names?|accessions?|keys?|index|genes?|transcripts?|barcodes?|samples?|features?)$/i;
/** More of them are not gone through for one. */
const MOST = 200_000;
/** So many letters of a name have room beside a row. */
const WIDEST = 18;

/** "RNA-7" and "RNA-007" are the same one. */
const plainly = (name: string) =>
	name.toLowerCase().replace(/(?<!\d)0+(?=\d)/g, "");

export class Names {
	readonly tiles: Tiles;
	constructor(
		/** As the file calls them. */
		readonly name: string,
		readonly size: number,
		read: ReadArray,
	) {
		this.tiles = new Tiles(ALONG, (window) =>
			read({ name, at: [], summary: false, ...window }),
		);
		this.looked = Math.min(size, MOST);
		this.tiles.wants({ top: 0, foot: 0, left: 0, right: 0 });
	}
	of = (row: number) => this.tiles.at({ row, column: 0 });
	/** So many letters they take, as far as they are known, and as far as there is room for them. */
	letters = () => {
		let most = 0;
		for (let row = 0; row < Math.min(this.size, ALONG.rows); row++)
			most = Math.max(most, this.of(row)?.length ?? 0);
		return Math.min(most, WIDEST);
	};
	/** So many are gone through: of no more it can be said that a name is not among them. */
	readonly looked: number;
	/** The row with this name, also where its number has zeros before it, or the first one whose name begins with it, or has it. */
	find = async (
		words: string,
		/** Only the whole name counts. */
		isExact = false,
		/** Whether somebody still waits for it. */
		isWanted: () => boolean = () => true,
	) => {
		const [word, plain] = [words.toLowerCase(), plainly(words)];
		let row = 0;
		const found: {
			exact?: number;
			same?: number;
			begins?: number;
			has?: number;
		} = {};
		await this.tiles.each(
			{ top: 0, foot: this.looked - 1, left: 0, right: 0 },
			([text]) => {
				const name = text.toLowerCase();
				if (name === word) found.exact ??= row;
				else if (plainly(name) === plain) found.same ??= row;
				else if (name.startsWith(word)) found.begins ??= row;
				else if (name.includes(word)) found.has ??= row;
				row++;
			},
			() => found.exact === undefined && isWanted(),
		);
		return (
			found.exact ??
			(isExact ? undefined : (found.same ?? found.begins ?? found.has))
		);
	};
}

/** The array in a file that has the names of the rows of this one: as many texts as it has rows. */
export function namesOf(
	arrays: readonly ArrayEntry[],
	{ name, shape }: ArrayEntry,
): ArrayEntry | undefined {
	if (shape.length < 1 || shape.length > 2 || shape[0] < 2) return undefined;
	const all = arrays.filter(
		(one) =>
			USUAL.test(one.name) &&
			one.name !== name &&
			one.dtype === "text" &&
			one.shape.length === 1 &&
			one.shape[0] === shape[0],
	);
	// Genes by cells with as many of the one as of the other: nobody can tell which are the rows.
	return shape[0] === shape[1] && all.length > 1 ? undefined : all[0];
}
