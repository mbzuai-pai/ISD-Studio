// An array that has more values than the pane has pixels: cells of many values, of which the service tells the mean, the least and the
// greatest, so that all of it can be seen at once and no peak is lost. They come in pieces as they are needed, for each size of a cell its
// own.
import {
	type ArrayCells,
	type ArraySummary,
	type ArrayValues,
	type Asked,
	type Box,
	clamp,
	numberIn,
	type Place,
} from "./array";

/** So many rows and columns of values stand in one cell: powers of two, so that the cells of one size lie whole in those of a larger one. */
export type Level = { down: number; along: number };
/** What somebody looks for in a cell: its least value, its greatest, or the first that is no number. */
export type What = "least" | "greatest" | "odd";
/** Where it stands, and how the file has it. */
export type Found = { place: Place; text: string };

/** Where nobody has counted them. */
const NOBODY: Shares = { odd: 1, few: 0 };
/** So many cells are in one piece: of a matrix in each direction, and of an array with one axis, whose values are a row each. */
const SQUARE = 128;
const LINE = 1024;
/** So many values the service goes through for one answer, and so many it gives in one. */
const READ = 2 ** 24;
const GIVEN = { rows: 1000, columns: 200, all: 20_000 };
/** One request at a time: the service makes them one after the other, also those that nobody waits for any more. And so many pieces are kept. */
const AT_ONCE = 1;
const KEPT = 64;
/** So many values that somebody has looked for are remembered. */
const FOUND = 500;
/** So many more values stand in a cell of a line with each step: with fewer steps less is asked for while somebody makes it larger. */
const STEP = 4;
/** And so many cells in a pixel, at the least. */
const FINE = 2;
/** So seldom, of all cells, what is no number has to be to stand out. */
export const RARE = 0.02;
/** Else there has to be more of it than chance brings together: more than so many, and so much further beyond what is usual than that strays. */
const TOGETHER = 3;
const BEYOND = 4;
/** A value stands out that is so many times as far from the mean of its cell as the values around there stray. */
const FAR_OUT = 6;
/** But only where so many cells to each side are mostly calm: where many have one, they are no peaks, and their mean says how many there are. */
const AROUND = 2;
const BUSY = 3 / 8;
/** A line that only touches a cell is not drawn in it where the one beside has so many times as much of it: with just twice as much, one that lies half in each of two would be in neither. */
const TOUCHED = 2.5;

/** On a screen that has more pixels of its own a cell can be a little less than one. */
const FINEST = 0.75;
const powerOf = (n: number) => 2 ** Math.max(Math.ceil(Math.log2(n)), 0);

/** Which cells a line needs in which so many values share a pixel. */
export const levelOfLine = (shared: number): Level => ({
	down: clamp(
		STEP ** Math.floor(Math.log(shared / FINE) / Math.log(STEP)),
		STEP,
		READ,
	),
	along: 1,
});
/** And a picture, where a value has so much of a pixel: no cell is less than one of the screen's own, or some would not be drawn. */
export const levelOfPicture = (
	wide: number,
	high: number,
	/** So many pixels of its own a screen has for each, along. */
	dense = 1,
): Level => {
	const least = dense >= 2 ? FINEST : 1;
	return { down: powerOf(least / high), along: powerOf(least / wide) };
};

/** Cells as the service has them, and as numbers. */
export type CellPiece = {
	/** The first value of the first of them. */
	row: number;
	column: number;
	cells: ArrayCells;
	rows: number;
	columns: number;
	/** Row by row; NaN where a cell has no number in it. */
	least: Float64Array;
	greatest: Float64Array;
	mean: Float64Array;
};
/** What each cell of a piece looks like: the mean of its values, or the one of them that stands out from all that is around it. */
type Look = {
	value: Float64Array;
	what: (What | undefined)[];
	/** What is beside the piece counts too, as far as it was here, and how much of all values is no number. */
	around: readonly (CellPiece | undefined)[];
	shares: Shares;
};
/** How much of all values is no number, and of booleans how much those are that there are fewer of: 0 where nobody knows it. */
export type Shares = { odd: number; few: number };
/** What a line is drawn by: values beside each other, or cells of so many each. */
export type Stretch = {
	/** The first value of the first one. */
	row: number;
	/** So many values stand in each of them. */
	each: number;
	/** From which value to which one it is drawn by these. */
	from: number;
	to: number;
	least: Float64Array;
	greatest: Float64Array;
	/** How many of the values of each are no number; where there are no cells the numbers say so. */
	odd?: readonly (readonly number[])[];
};

const sizeOf = ({ down, along }: Level) => down * along;

type Window = Omit<Asked, "name" | "at" | "summary">;
type Key = { level: Level; y: number; x: number };
const nameOf = ({ level: { down, along }, y, x }: Key) =>
	`${down} ${along} ${y} ${x}`;

/** So many bars a summary has. */
const BARS = 40;
/** Of a cell its ends and its mean are known: all others of its values count as if they were the mean. */
function aboutOf(pieces: readonly CellPiece[]): ArraySummary {
	let [from, to] = [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];
	let [least, greatest]: (string | null)[] = [null, null];
	let [sum, all, strays, n, odd] = [0, 0, 0, 0, 0];
	for (const { cells, columns, least: low, greatest: high, mean } of pieces)
		for (let i = 0; i < low.length; i++) {
			const [y, x] = [Math.floor(i / columns), i % columns];
			odd += cells.odd[y][x];
			if (Number.isNaN(low[i])) continue;
			if (low[i] < from) [from, least] = [low[i], cells.least[y][x]];
			if (high[i] > to) [to, greatest] = [high[i], cells.greatest[y][x]];
			// Those at the end of a row or a column count as if they were whole.
			const own = cells.down * cells.along - cells.odd[y][x];
			sum += mean[i] * own;
			all += own;
			strays += (high[i] - low[i]) / 2;
			n++;
		}
	const each = pieces[0].cells.down * pieces[0].cells.along;
	const bins = Array<number>(from === to ? 1 : n > 0 ? BARS : 0).fill(0);
	const counts = (value: number, many: number) => {
		const at = ((value - from) * BARS) / (to - from);
		bins[from === to ? 0 : Math.min(Math.floor(at), BARS - 1)] += many;
	};
	for (const { least: low, greatest: high, mean } of pieces)
		for (let i = 0; i < low.length; i++) {
			if (Number.isNaN(low[i])) continue;
			counts(low[i], 1);
			counts(high[i], 1);
			counts(mean[i], Math.max(each - 2, 0));
		}
	return {
		nan: odd,
		infinite: 0,
		zero: 0,
		first_nan: null,
		first_infinite: null,
		first_least: null,
		first_greatest: null,
		least,
		greatest,
		mean: all > 0 ? sum / all : null,
		// Of so many values that stray alike, the one that is the farthest out is about so many times as far.
		spread: n > 0 ? strays / n / farthestOf(each) : null,
		bins,
	};
}

/** Of so many values that only stray, the farthest one is about so many times as far out as they stray on the whole. */
const farthestOf = (n: number) =>
	Math.sqrt(2 * Math.log(Math.max(n, 2))) - 0.55;

/** What of a cell is no number is drawn and told where that is most of it, or where there is so little of it in the array that it stands out, or so much more here than elsewhere, as where a row has no values. */
const isOdd = (odd: number, all: number, share: number) => {
	const usual = share * all;
	return (
		odd * 2 >= all ||
		(odd > 0 && usual < RARE) ||
		(odd > TOGETHER && odd > usual + BEYOND * Math.sqrt(usual) + 1.5)
	);
};

/**
 * Among thousands of values that only stray there is always one far out, and with its colour noise would look like more than it is: so a
 * cell looks like its mean. But one peak would be lost in that. It is seen where the cells around have nothing like it, neither as their
 * own peaks, as noise has them, nor in their means, as what is larger than a cell has.
 */
function looksOf(
	piece: CellPiece,
	/** From the upper left one to the lower right one, itself among them. */
	around: Look["around"],
	all: { rows: number; columns: number },
	shares: Shares,
): Look {
	const { rows, columns, cells } = piece;
	const { down, along } = cells;
	// Two more to each side: what is beside it in the next piece.
	const wide = columns + 2 * AROUND;
	const [low, high, mean] = (["least", "greatest", "mean"] as const).map(
		(which) => {
			const own = new Float64Array(wide * (rows + 2 * AROUND));
			for (let y = -AROUND; y < rows + AROUND; y++) {
				const isOwn = y >= 0 && y < rows;
				const from = (y + AROUND) * wide + AROUND;
				if (isOwn)
					own.set(piece[which].subarray(y * columns, (y + 1) * columns), from);
				for (let x = -AROUND; x < columns + AROUND; x++) {
					if (isOwn && x === 0) x = columns;
					own[from + x] = beside(y, x, which);
				}
			}
			return own;
		},
	);
	function beside(y: number, x: number, which: "least" | "greatest" | "mean") {
		const [v, h] = [
			y < 0 ? 0 : y < rows ? 1 : 2,
			x < 0 ? 0 : x < columns ? 1 : 2,
		];
		const other = around[v * 3 + h];
		if (!other) return Number.NaN;
		const row = v === 0 ? other.rows + y : v === 1 ? y : y - rows;
		const column = h === 0 ? other.columns + x : h === 1 ? x : x - columns;
		// The last piece can have fewer.
		return row < other.rows && column < other.columns
			? other[which][row * other.columns + column]
			: Number.NaN;
	}
	const ring = (far: number) =>
		Array.from({ length: (2 * far + 1) ** 2 }, (_, i) => [
			Math.floor(i / (2 * far + 1)) - far,
			(i % (2 * far + 1)) - far,
		])
			.filter(([y, x]) => y !== 0 || x !== 0)
			.map(([y, x]) => y * wide + x);
	const near = ring(AROUND);
	const [left, right, up, under] = [-1, 1, -wide, wide];
	const usualAround = (at: number) => {
		let [sum, there] = [0, 0];
		for (const step of near) {
			const one = mean[at + step];
			if (Number.isNaN(one)) continue;
			sum += one;
			there++;
		}
		return sum / Math.max(there, 1);
	};
	const value = Float64Array.from(piece.mean);
	const what = Array<What | undefined>(rows * columns).fill(undefined);
	for (let y = 0; y < rows; y++) {
		const tall = Math.min(down, all.rows - piece.row - y * down);
		for (let x = 0; x < columns; x++) {
			const nth = y * columns + x;
			const n = tall * Math.min(along, all.columns - piece.column - x * along);
			if (isOdd(cells.odd[y][x], n, shares.odd)) {
				[value[nth], what[nth]] = [Number.NaN, "odd"];
				continue;
			}
			// Where about every second cell has one, none of them is alone.
			if (n * shares.few > 0.5) continue;
			const at = (y + AROUND) * wide + x + AROUND;
			// Which one of two stands out is only seen by those around.
			const usual = n === 2 ? usualAround(at) : mean[at];
			const isUp = high[at] - usual >= usual - low[at];
			const ends = isUp ? high : low;
			const far = Math.abs(ends[at] - mean[at]);
			// Of a few values the farthest one can be far out by chance, and it takes its part of their mean.
			const calm = (far * farthestOf(n)) / (FAR_OUT * (1 + 8 / n));
			const rest = Math.abs((isUp ? low : high)[at] - mean[at]);
			if (far === 0 || (n !== 2 && rest * 2 > far)) continue;
			let base = mean[at];
			for (const step of near) {
				const one = mean[at + step];
				if (isUp ? one < base : one > base) base = one;
			}
			const [lift, reach] = [mean[at] - base, ends[at] - base].map(Math.abs);
			/** So much of the same is in the cell beside it. */
			const sameIn = (step: number) =>
				Math.abs(ends[at + step] - base) * 2 >= reach
					? Math.abs(mean[at + step] - base)
					: 0;
			const beside = [left, right, up, under].map(sameIn);
			// How wide it is, whichever way it goes and wherever a cell ends: what takes more than a third of one is seen in the means.
			const across = Math.min(beside[0] + beside[1], beside[2] + beside[3]);
			const isAlone = n === 2 && beside.every((same) => same === 0);
			if (!isAlone && rest * 2 + across * 3 > far) continue;
			// It is seen right beside this cell already, where something ends, or this one is only touched by it.
			const isSeen = (same: number) =>
				same * 2 >= reach || same >= lift * TOUCHED;
			if (beside.some(isSeen)) continue;
			let [there, busy] = [0, 0];
			for (const step of near) {
				const one = mean[at + step];
				if (Number.isNaN(one)) continue;
				there++;
				const strays = Math.max(high[at + step] - one, one - low[at + step]);
				// One that is only touched by the same line is as good as calm.
				if (strays > calm && Math.abs(one - base) >= lift / 10) busy++;
			}
			if (busy > there * BUSY) continue;
			[value[nth], what[nth]] = [ends[at], isUp ? "greatest" : "least"];
		}
	}
	return { value, what, around, shares };
}

export class Cells {
	readonly #looks = new WeakMap<CellPiece, Look>();
	readonly #pieces = new Map<string, CellPiece>();
	readonly #asked = new Set<string>();
	#wanted: readonly Key[] = [];
	/** The largest that somebody has seen it by, which are the fewest: whoever goes on sees these until others have come. */
	#largest?: Level;
	readonly #levels = new Map<string, Level>();
	readonly #found = new Map<string, Found>();
	failure?: string;
	constructor(
		/** All rows and columns of the service. */
		readonly all: { rows: number; columns: number },
		readonly reads: (window: Window) => Promise<ArrayValues>,
		/** Something has come: cells, or only what somebody has looked for in them. */
		readonly onTell: (cells?: ArrayCells) => void,
	) {}
	/** So many rows and columns of values are in one piece. */
	cutOf = ({ down, along }: Level) => {
		const { rows, columns } = this.all;
		let high = down * (columns === 1 ? LINE : SQUARE);
		let wide = along * (rows === 1 ? LINE : SQUARE);
		while (Math.min(high, rows) * Math.min(wide, columns) > READ) {
			if (high > down) high /= 2;
			else if (wide > along) wide /= 2;
			else break;
		}
		return { rows: high, columns: wide };
	};
	#keysIn(level: Level, { top, foot, left, right }: Box) {
		const { rows, columns } = this.cutOf(level);
		const all: Key[] = [];
		for (let y = Math.floor(top / rows); y * rows <= foot; y++)
			for (let x = Math.floor(left / columns); x * columns <= right; x++)
				all.push({ level, y, x });
		return all;
	}
	wants = (level: Level, box: Box) => {
		const all = this.#keysIn(level, box);
		const isOther = all.map(nameOf).join() !== this.#wanted.map(nameOf).join();
		if (isOther) this.failure = undefined;
		if (!this.#largest || sizeOf(level) > sizeOf(this.#largest))
			this.#largest = level;
		this.#levels.set(`${level.down} ${level.along}`, level);
		this.#wanted = all;
		// Those that are kept the longest without being wanted go first.
		for (const name of all.map(nameOf)) {
			const piece = this.#pieces.get(name);
			if (!piece) continue;
			this.#pieces.delete(name);
			this.#pieces.set(name, piece);
		}
		this.#asks();
	};
	rests = () => {
		this.#wanted = [];
	};
	again = () => {
		this.failure = undefined;
		this.#asks();
	};
	isHere = (level: Level, box: Box) =>
		this.#keysIn(level, box).every((key) => this.#pieces.has(nameOf(key)));
	isWhole = () =>
		this.#wanted.length > 0 &&
		this.#wanted.every((key) => this.#pieces.has(nameOf(key)));
	/** Those that are here of what is in sight, the largest cells first: what has come of the wanted ones lies over them. */
	within = (level: Level, box: Box, isWhole = this.isHere(level, box)) => {
		const all = [...this.#levels.values()]
			.filter(({ down, along }) =>
				isWhole
					? down === level.down && along === level.along
					: down >= level.down && along >= level.along,
			)
			.sort((a, b) => sizeOf(b) - sizeOf(a))
			.map((one) => ({ level: one, pieces: this.#here(one, box) }));
		return all.filter(({ pieces }) => pieces.length > 0);
	};
	#here = (level: Level, box: Box) =>
		this.#keysIn(level, box).flatMap(
			(key) => this.#pieces.get(nameOf(key)) ?? [],
		);
	#sums?: ArraySummary;
	/** About what all values come to, once all of them have been seen in cells: their ends are right, and the rest is near. */
	sums = (): ArraySummary | undefined => {
		const level = this.#largest;
		if (this.#sums || !level) return this.#sums;
		const { rows, columns } = this.all;
		const all = { top: 0, foot: rows - 1, left: 0, right: columns - 1 };
		const pieces = this.#here(level, all);
		if (pieces.length === this.#keysIn(level, all).length)
			this.#sums = aboutOf(pieces);
		return this.#sums;
	};
	/** What the cells of one of them look like, beside what there is around it. */
	looks = (piece: CellPiece, shares: Shares): Look => {
		const { down, along } = piece.cells;
		const level = { down, along };
		const cut = this.cutOf(level);
		const [y, x] = [piece.row / cut.rows, piece.column / cut.columns];
		const around = [-1, 0, 1].flatMap((v) =>
			[-1, 0, 1].map((h) =>
				this.#pieces.get(nameOf({ level, y: y + v, x: x + h })),
			),
		);
		const known = this.#looks.get(piece);
		if (
			known?.shares.odd === shares.odd &&
			known.shares.few === shares.few &&
			known.around.every((one, i) => one === around[i])
		)
			return known;
		const look = looksOf(piece, around, this.all, shares);
		this.#looks.set(piece, look);
		return look;
	};
	/** What there is of a line from one value to another, in cells of this size or else in larger ones, of at most so many values. */
	over = (
		level: Level,
		from: number,
		to: number,
		most = Number.POSITIVE_INFINITY,
	): Stretch[] => {
		const larger = this.#upTo(most).filter(({ down }) => down > level.down);
		const all: Stretch[] = [];
		const box = { top: from, foot: to, left: 0, right: 0 };
		for (const key of this.#keysIn(level, box)) {
			const { rows } = this.cutOf(level);
			const first = Math.max(key.y * rows, from);
			const last = Math.min((key.y + 1) * rows - 1, to);
			const own = this.#pieces.get(nameOf(key));
			if (own) all.push(stretchOf(own, first, last));
			else all.push(...this.#instead(larger, first, last));
		}
		return all;
	};
	/** The same by larger cells alone, where the values themselves are on their way. */
	instead = (from: number, to: number, most = Number.POSITIVE_INFINITY) =>
		this.#instead(this.#upTo(most), from, to);
	/** The smallest cells first. */
	#upTo = (most: number) =>
		[...this.#levels.values()]
			.filter(({ down }) => down <= most)
			.sort((a, b) => a.down - b.down);
	#instead(levels: readonly Level[], from: number, to: number): Stretch[] {
		for (const level of levels) {
			const keys = this.#keysIn(level, {
				top: from,
				foot: to,
				left: 0,
				right: 0,
			});
			const pieces = keys.map((key) => this.#pieces.get(nameOf(key)));
			if (pieces.some((piece) => !piece)) continue;
			const { rows } = this.cutOf(level);
			return pieces.flatMap((piece) =>
				piece
					? [
							stretchOf(
								piece,
								Math.max(piece.row, from),
								Math.min(piece.row + rows - 1, to),
							),
						]
					: [],
			);
		}
		return [];
	}
	/** The cell that a value stands in, and which of its values it looks like, where that is not their mean. */
	at = (level: Level, { row, column }: Place, shares = NOBODY) => {
		const [key] = this.#keysIn(level, {
			top: row,
			foot: row,
			left: column,
			right: column,
		});
		const piece = this.#pieces.get(nameOf(key));
		if (!piece) return undefined;
		const y = Math.floor((row - piece.row) / level.down);
		const x = Math.floor((column - piece.column) / level.along);
		return {
			least: piece.cells.least[y][x],
			greatest: piece.cells.greatest[y][x],
			mean: piece.cells.mean[y][x],
			what: this.looks(piece, shares).what[y * piece.columns + x],
			odd: piece.cells.odd[y][x],
			box: {
				top: piece.row + y * level.down,
				foot: Math.min(piece.row + (y + 1) * level.down, this.all.rows) - 1,
				left: piece.column + x * level.along,
				right:
					Math.min(piece.column + (x + 1) * level.along, this.all.columns) - 1,
			},
		};
	};
	/** Where somebody has found it already. */
	found = (box: Box, what: What) => this.#found.get(nameIn(box, what));
	/** Where in a cell its least or its greatest value stands: in ever smaller ones, and then among the values. */
	finds = async (
		box: Box,
		what: What,
		/** Whether somebody still waits for it. */
		isWanted: () => boolean = () => true,
	): Promise<Found | undefined> => {
		const known = this.found(box, what);
		if (known) return known;
		let { top, foot, left, right } = box;
		while (isWanted()) {
			const [rows, columns] = [foot - top + 1, right - left + 1];
			const isGiven =
				rows <= GIVEN.rows &&
				columns <= GIVEN.columns &&
				rows * columns <= GIVEN.all;
			const window = { from: top, limit: rows, left, across: columns };
			if (isGiven) {
				const { values } = await this.reads(window);
				const at = mostOf(
					values,
					values,
					values,
					what,
					(text) => !Number.isFinite(numberIn(text)),
				);
				if (!at) return undefined;
				const found = {
					place: { row: top + at.y, column: left + at.x },
					text: values[at.y][at.x],
				};
				this.#found.set(nameIn(box, what), found);
				for (const old of this.#found.keys()) {
					if (this.#found.size <= FOUND) break;
					this.#found.delete(old);
				}
				this.onTell();
				return found;
			}
			const [down, along] = [
				powerOf(rows / (columns === 1 ? GIVEN.rows : SQUARE)),
				powerOf(columns / SQUARE),
			];
			const { cells } = await this.reads({ ...window, down, along });
			const at =
				cells &&
				mostOf(cells.least, cells.greatest, cells.odd, what, (n) => n > 0);
			if (!at) return undefined;
			top += at.y * down;
			left += at.x * along;
			foot = Math.min(top + down - 1, foot);
			right = Math.min(left + along - 1, right);
		}
	};
	#asks() {
		for (const key of this.#wanted) {
			if (this.#asked.size >= AT_ONCE || this.failure) return;
			const name = nameOf(key);
			if (!this.#pieces.has(name) && !this.#asked.has(name))
				void this.#asksFor(key);
		}
	}
	async #asksFor(key: Key) {
		const name = nameOf(key);
		let came: ArrayCells | undefined;
		this.#asked.add(name);
		const { level, y, x } = key;
		const cut = this.cutOf(level);
		const [row, column] = [y * cut.rows, x * cut.columns];
		try {
			const { cells } = await this.reads({
				from: row,
				limit: Math.min(cut.rows, this.all.rows - row),
				left: column,
				across: Math.min(cut.columns, this.all.columns - column),
				...level,
			});
			if (!cells?.least.length)
				throw new Error("These values could not be read.");
			came = cells;
			this.#pieces.set(name, pieceOf(row, column, cells));
			for (const [old, { cells }] of this.#pieces) {
				if (this.#pieces.size <= KEPT) break;
				if (
					(cells.down !== this.#largest?.down ||
						cells.along !== this.#largest.along) &&
					!this.#wanted.some((one) => nameOf(one) === old)
				)
					this.#pieces.delete(old);
			}
		} catch (error) {
			// Whoever has gone on is not stopped by what they have only passed by.
			if (this.#wanted.some((one) => nameOf(one) === name))
				this.failure = (error as Error).message;
		}
		this.#asked.delete(name);
		this.#asks();
		this.onTell(came);
	}
}

const nameIn = ({ top, foot, left, right }: Box, what: What) =>
	`${what} ${top} ${foot} ${left} ${right}`;

const numbersOf = (rows: readonly (readonly (string | null)[])[]) =>
	Float64Array.from(rows.flat(), (text) =>
		text === null ? Number.NaN : numberIn(text),
	);
const pieceOf = (
	row: number,
	column: number,
	cells: ArrayCells,
): CellPiece => ({
	row,
	column,
	cells,
	rows: cells.least.length,
	columns: cells.least[0].length,
	least: numbersOf(cells.least),
	greatest: numbersOf(cells.greatest),
	mean: Float64Array.from(cells.mean.flat(), (n) => n ?? Number.NaN),
});
const stretchOf = (
	{ row, cells, least, greatest }: CellPiece,
	from: number,
	to: number,
): Stretch => ({
	row,
	each: cells.down,
	from,
	to,
	least,
	greatest,
	odd: cells.odd,
});

const WHOLE = /^-?\d+$/;
/** Whole numbers can have more digits than a number here tells apart. */
const isLess = (a: string, b: string) => {
	const [x, y] = [numberIn(a), numberIn(b)];
	return x === y && !Number.isSafeInteger(x) && WHOLE.test(a) && WHOLE.test(b)
		? BigInt(a) < BigInt(b)
		: x < y;
};

/** The first one that has the least, or the greatest, or any that is no number. */
function mostOf<Odd>(
	least: readonly (readonly (string | null)[])[],
	greatest: readonly (readonly (string | null)[])[],
	odd: readonly (readonly Odd[])[],
	what: What,
	isOdd: (one: Odd) => boolean,
) {
	let found: { y: number; x: number } | undefined;
	let most = "";
	for (const [y, row] of least.entries())
		for (const [x, text] of row.entries()) {
			if (what === "odd") {
				if (isOdd(odd[y][x])) return { y, x };
				continue;
			}
			const one = (what === "least" ? text : greatest[y][x]) ?? "nan";
			if (!Number.isFinite(numberIn(one))) continue;
			if (found && !(what === "least" ? isLess(one, most) : isLess(most, one)))
				continue;
			[found, most] = [{ y, x }, one];
		}
	return found;
}
