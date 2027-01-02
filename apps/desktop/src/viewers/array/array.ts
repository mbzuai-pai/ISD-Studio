// What an array is to the viewer: how its values lie in the pane, what is shown of each, and what is taken of them. Pure, so that it can
// be tried without a page.
import type {
	ArrayCells,
	ArrayEntry,
	ArrayFile,
	ArraySummary,
	ArrayValues,
} from "@/workspace-protocol/types";

export type { ArrayCells, ArrayEntry, ArrayFile, ArraySummary, ArrayValues };

/** Which window of which array is asked for, as `readArray` takes it. */
export type Asked = {
	name: string;
	at: readonly number[];
	from: number;
	limit: number;
	left: number;
	across: number;
	summary: boolean;
	/** So many rows and columns stand in one cell, of which the least and the greatest value are told. */
	down?: number;
	along?: number;
};
export type ReadArray = (asked: Asked) => Promise<ArrayValues>;

export const clamp = (value: number, least: number, most: number) =>
	Math.max(Math.min(value, most), least);
export const number = (n: number) => n.toLocaleString("en-US");

/** "1,402 × 512", and nothing for one value that stands alone. */
export const shapeText = ({ shape }: Pick<ArrayEntry, "shape">) =>
	shape.map(number).join(" × ");

// ---- How it lies ----
/** So many values of an array with one axis stand in a row: then a place in it can be told from the two numbers beside it. */
export const IN_ROW = 10;
/** So many letters of a text at most are shown in a cell. */
const LETTERS = 300;

/**
 * The rows and columns of the pane. An array with one axis is wrapped, as a text is, and what is taken of it goes on from one row to the
 * next; one of texts is a list, since these are longer.
 */
export type Lay = {
	rows: number;
	columns: number;
	isWrapped: boolean;
	/** So many values there are in all of this. */
	size: number;
};
export function layOf(
	{ shape, dtype }: ArrayEntry,
	/** Each row has a name: then an array with one axis is a column beside them. */
	hasNames = false,
): Lay {
	if (shape.length > 1) {
		const [rows, columns] = shape.slice(-2);
		// Of an array with no places on an axis before these there is no plane either.
		const size = shape.includes(0) ? 0 : rows * columns;
		return { rows, columns, isWrapped: false, size };
	}
	const size = shape[0] ?? 1;
	const columns =
		dtype === "text" || hasNames ? 1 : Math.min(IN_ROW, Math.max(size, 1));
	return {
		rows: Math.ceil(size / columns),
		columns,
		isWrapped: true,
		size,
	};
}
/** All values of an array with one axis beside each other, as a line has them. */
export const inOneRow = ({ size }: Lay): Lay => ({
	rows: 1,
	columns: Math.max(size, 1),
	isWrapped: true,
	size,
});
/** What there is a drawing of: numbers, and of a matrix also what is true and what is not. */
export const canBeDrawn = (dtype: string, lay: Lay) =>
	lay.size > 1 && (isNumeric(dtype) || (dtype === "bool" && !lay.isWrapped));
/** So many values in a row can be read one by one, and a matrix with so many rows and columns too. */
const READABLE = 24;
/**
 * Whether somebody who has not said what they want sees the drawing first: a signal is a line, and what has as many columns as rows is a
 * map of pairs. Beside names the numbers are what these are there for.
 */
export const isDrawnFirst = (dtype: string, lay: Lay) =>
	canBeDrawn(dtype, lay) &&
	(lay.isWrapped
		? isFloat(dtype) && lay.columns > 1 && lay.size > READABLE
		: lay.rows === lay.columns && lay.rows > READABLE);
/** A cell by its row and its column in the pane. */
export type Place = { row: number; column: number };
export const placeAt = (lay: Lay, nth: number): Place => ({
	row: Math.floor(nth / lay.columns),
	column: nth % lay.columns,
});
export const nthOf = (lay: Lay, { row, column }: Place) =>
	row * lay.columns + column;
export const isThere = (lay: Lay, place: Place) => nthOf(lay, place) < lay.size;
/** Where the service has it: of an array with one axis each value is a row. */
export const servedAt = (lay: Lay, place: Place): Place =>
	lay.isWrapped ? { row: nthOf(lay, place), column: 0 } : place;

// ---- What is taken ----
/** From the place where it was begun to the one where it ends, or whole rows or columns. */
export type Taken = { from: Place; to: Place; of?: "rows" | "columns" };
export type Box = { top: number; foot: number; left: number; right: number };
/** All between them in both directions. */
export const boxOf = ({ from, to, of }: Taken, lay: Lay): Box => ({
	top: of === "columns" ? 0 : Math.min(from.row, to.row),
	foot: of === "columns" ? lay.rows - 1 : Math.max(from.row, to.row),
	left: of === "rows" ? 0 : Math.min(from.column, to.column),
	right: of === "rows" ? lay.columns - 1 : Math.max(from.column, to.column),
});
/** In a wrapped one: all from the first to the last, as in a text. */
export function runOf(taken: Taken, lay: Lay): [number, number] {
	const { top, foot } = boxOf(taken, lay);
	if (taken.of)
		return [
			nthOf(lay, { row: top, column: 0 }),
			Math.min((foot + 1) * lay.columns, lay.size) - 1,
		];
	const [a, b] = [nthOf(lay, taken.from), nthOf(lay, taken.to)];
	return [Math.min(a, b), Math.max(a, b)];
}
export function isTaken(taken: Taken, lay: Lay, place: Place) {
	if (lay.isWrapped) {
		const [first, last] = runOf(taken, lay);
		const nth = nthOf(lay, place);
		return nth >= first && nth <= last;
	}
	const { top, foot, left, right } = boxOf(taken, lay);
	return (
		place.row >= top &&
		place.row <= foot &&
		place.column >= left &&
		place.column <= right
	);
}
export function sizeOf(taken: Taken, lay: Lay) {
	if (lay.isWrapped) {
		const [first, last] = runOf(taken, lay);
		return last - first + 1;
	}
	const { top, foot, left, right } = boxOf(taken, lay);
	return (foot - top + 1) * (right - left + 1);
}
/** Where the service has what is taken. */
export function servedBox(taken: Taken, lay: Lay): Box {
	if (!lay.isWrapped) return boxOf(taken, lay);
	const [top, foot] = runOf(taken, lay);
	return { top, foot, left: 0, right: 0 };
}
/** The same of it where the same values lie in another way: only of an array with one axis. */
export function movedTo(taken: Taken, from: Lay, to: Lay): Taken {
	if (from === to) return taken;
	const [first, last] = taken.of
		? runOf(taken, from)
		: [nthOf(from, taken.from), nthOf(from, taken.to)];
	return { from: placeAt(to, first), to: placeAt(to, last) };
}
/** "21 × 4", or "35 values" of an array with one axis. */
export function takenText(taken: Taken, lay: Lay) {
	if (lay.isWrapped) return `${number(sizeOf(taken, lay))} values`;
	const { top, foot, left, right } = boxOf(taken, lay);
	return `${number(foot - top + 1)} × ${number(right - left + 1)}`;
}

// ---- What is shown of a value ----
const isFloat = (dtype: string) => /^(?:b?float|longdouble)/.test(dtype);
const isWhole = (dtype: string) => /^u?int/.test(dtype);
/** The two numbers of a complex one, the second with its sign. */
const PARTS = /^(.+?)([+-](?:nan|inf|[\d.]+(?:e[+-]?\d+)?))j$/;
const partsOf = (text: string) => PARTS.exec(text)?.slice(1) ?? [text];
export const isNumeric = (dtype: string) => isFloat(dtype) || isWhole(dtype);
/** By which it has its colour: what is true counts as 1. */
export const numberIn = (text: string | undefined) =>
	text === "true" ? 1 : text === "false" ? 0 : Number(text);
/** The values of such an array are not given: there is nothing to draw. */
export const hasValues = (dtype: string) =>
	isNumeric(dtype) ||
	["bool", "complex64", "complex128", "text"].includes(dtype);

/** How the numbers of one array are written: all with the same digits behind the point, or each with an exponent. */
export type Form =
	| {
			digits: number;
			/** They are whole numbers that are kept as floats, such as positions with a gap among them: each of their digits says something. */
			isWhole?: true;
	  }
	| "exponent"
	| "as it is";
/** So many digits are shown of a number. The whole of it is where somebody goes to it, and in what they copy. */
const SHOWN = 4;
/** So many times larger than nearly all others one stands for itself alone. */
const ALONE = 1000;
/** From here on a number has an exponent, also among others that have none. */
const HUGE = 1e7;
export function formOf(
	dtype: string,
	/** Some of its values. */
	values: readonly string[],
	/** What all of them come to, where it is known. */
	summary?: ArraySummary | null,
): Form {
	if (!isFloat(dtype) && !dtype.startsWith("complex")) return "as it is";
	const all = Float64Array.from(
		values
			.flatMap(partsOf)
			.map((text) => Math.abs(Number(text)))
			.filter((value) => Number.isFinite(value) && value > 0),
	).sort();
	// One that stands far out does not take the digits from all others.
	const usual = all[Math.ceil(all.length * 0.95) - 1] ?? 0;
	const most = all.at(-1) ?? 0;
	const some = most > ALONE * usual ? usual : most;
	const [low, high, isTold] = (summary && nearOf(summary)) || [0, 0, false];
	const rest = Math.max(Math.abs(low), Math.abs(high));
	// They stand there already when all have been looked at: only where those here tell nothing of the others they are written anew.
	const isOther =
		some === 0 || (isTold && Math.log10(rest) - Math.log10(some) >= 2);
	const far = isOther ? rest : some;
	if (far === 0) return { digits: 1 };
	const exponent = Math.floor(Math.log10(far));
	const isWhole =
		!isOther &&
		isFloat(dtype) &&
		far >= 1000 &&
		all.every(Number.isSafeInteger);
	if (exponent < -3 || (exponent > 6 && !isWhole)) return "exponent";
	return {
		digits: exponent < 0 ? SHOWN - 1 - exponent : Math.max(SHOWN - exponent, 1),
		...(isWhole && { isWhole }),
	};
}
export function shownOf(text: string, form: Form): string {
	if (form === "as it is")
		return text.length > LETTERS ? `${text.slice(0, LETTERS - 1)}…` : text;
	const [real, other] = partsOf(text);
	if (other !== undefined) {
		const shown = shownOf(other, form);
		return `${shownOf(real, form)}${/^[+-]/.test(shown) ? "" : "+"}${shown}j`;
	}
	const value = Number(text);
	if (!Number.isFinite(value)) return text;
	if (
		form === "exponent" ||
		(Math.abs(value) >= HUGE && !(form.isWhole && Number.isSafeInteger(value)))
	)
		return value === 0 ? "0" : value.toExponential(SHOWN - 1);
	const shown = value.toFixed(form.digits);
	// What is nearly nothing is not nothing.
	return value !== 0 && Number(shown) === 0 ? value.toExponential(0) : shown;
}
/** From here on no number is written without an exponent, however many of its digits are needed. */
const ENDLESS = 1e15;
/**
 * A number for a sentence or beside a drawing: as short as it is still told apart from the others, which are so far from it. Before the
 * point each digit stands as it is: with a 0 for it "12350" would pass for a value.
 */
export function briefly(
	value: number | string,
	apart = Number.POSITIVE_INFINITY,
) {
	const n = Number(value);
	const far = Math.abs(n);
	if (Number.isInteger(n) && far < HUGE) return number(n);
	const exponent = Math.floor(Math.log10(far));
	/** So many digits behind the point tell it apart from them. */
	const needs =
		apart > 0 && Number.isFinite(apart)
			? 1 - Math.floor(Math.log10(apart))
			: Number.NEGATIVE_INFINITY;
	const isWritten = far >= HUGE && far < ENDLESS && exponent + needs > SHOWN;
	return (far < 1e-3 || far >= HUGE) && !isWritten
		? n.toExponential(clamp(exponent + needs, 2, 15))
		: n.toLocaleString("en-US", {
				maximumFractionDigits: clamp(
					Math.max(SHOWN - 1 - exponent, needs),
					0,
					15,
				),
			});
}

/** "0.003 ± 1.29": of a mean no more digits say anything than of what the values stray from it. */
export function meanText(mean: number, spread: number) {
	const exponent = Math.floor(Math.log10(spread));
	// They are all the same, or the mean is as small as what they stray.
	if (!Number.isFinite(exponent))
		return `${briefly(mean, Math.abs(mean) / 1e9)} ± ${briefly(spread)}`;
	if (exponent > 6 || (exponent < -3 && Math.abs(mean) < 1e-3))
		return `${briefly(mean, spread)} ± ${briefly(spread)}`;
	const digits = Math.max(2 - exponent, 0);
	const text = (n: number, digits: number) =>
		n.toLocaleString("en-US", {
			minimumFractionDigits: digits,
			maximumFractionDigits: digits,
		});
	// One that is less than ten has two digits all the same: "3 ± 122" looks as if it were a guess.
	const own = Math.abs(mean) >= 1 && Math.abs(mean) < 10 ? 1 : 0;
	return `${text(mean, clamp(Math.max(digits, own), 0, 15))} ± ${exponent < -3 ? briefly(spread) : text(spread, digits)}`.replace(
		/^-(?=0[.0]* )/,
		"",
	);
}

/** "3.2 %": what is hardly anything is not nothing, and what is nearly all is not all. */
export function shareText(share: number) {
	if (share > 0 && share < 0.001) return "< 0.1 %";
	if (share < 1 && share > 0.999) return "> 99.9 %";
	return `${Number((100 * share).toFixed(1))} %`;
}
/** "82 %": so many of all of them, where that is not hardly any. "100 %" would say that there is no other. */
export function partText(n: number, all: number) {
	const part = (100 * n) / all;
	if (n < all && part > 99) return "> 99 %";
	return part >= 1 ? `${Math.round(part)} %` : undefined;
}
/** The mean of values that go from the one to the other, no more exact than that says anything: "0.012", and of booleans "3 %". */
export function meanIn(mean: number, least: string, greatest: string) {
	if (greatest === "true") return shareText(mean);
	const way = Number(greatest) - Number(least);
	const far = Math.log10(way);
	if (!Number.isFinite(far) || far < -3 || far > 7)
		return briefly(mean, way / 100);
	return String(Number(mean.toFixed(Math.max(Math.ceil(3 - far), 0))) || 0);
}

/**
 * Of a whole number all digits say something, however many they are: "9,007,199,254,740,993". Where nothing is apart from it, because all
 * of them are the same, it is written as it is.
 */
export const endText = (text: string, apart?: number) =>
	/^-?\d+(?:\.0)?$/.test(text)
		? text.replace(/\.0$/, "").replace(/\B(?=(?:\d{3})+$)/g, ",")
		: !Number.isFinite(Number(text))
			? text
			: apart === 0 && !Number.isInteger(Number(text))
				? text.replace(/\B(?=(?:\d{3})+\.)/g, ",")
				: briefly(text, apart);

/** So many of a thousand values may stand beyond the colours, at either end. */
const BEYOND = 1;
/** The colours need so many bars between their ends, or they could not tell the values between them apart. */
const APART = 4;
/**
 * Values from nothing to one, and some above this, are probabilities: in a map of the pairs in a long RNA the few large ones are what it is
 * about, however few they are.
 */
const LIKELY = 0.5;
/** From where to where the colours go: what stands far out does not take them from all others. */
export function rangeOf(
	dtype: string,
	summary: ArraySummary | null,
): { from: number; to: number; isSigned: boolean } | undefined {
	if (dtype === "bool") return { from: 0, to: 1, isSigned: false };
	if (!summary || !isNumeric(dtype)) return undefined;
	const near = nearOf(summary);
	if (!near) return undefined;
	const [low, high] = near;
	if (Number(summary.least) >= 0 || Number(summary.greatest) <= 0)
		return { from: low, to: high, isSigned: false };
	const far = Math.max(-low, high);
	return { from: -far, to: far, isSigned: true };
}
/** From where to where nearly all values are, as far as the bars can tell; undefined where all are the same, or there is none. */
function nearOf({
	least,
	greatest,
	mean,
	spread,
	bins,
}: ArraySummary): [low: number, high: number, isTold: boolean] | undefined {
	if (least === null || greatest === null || mean === null || spread === null)
		return undefined;
	const [from, to] = [Number(least), Number(greatest)];
	if (from === to) return undefined;
	if (from >= 0 && to > LIKELY && to <= 1) return [from, to, true];
	const few = (bins.reduce((all, n) => all + n, 0) * BEYOND) / 1000;
	/** So many bars from that end have no more than a few values in them. */
	const empty = (all: readonly number[]) => {
		let sum = 0;
		const at = all.findIndex((n) => {
			sum += n;
			return sum > few;
		});
		return Math.max(at, 0);
	};
	const wide = (to - from) / bins.length;
	const [first, last] = [empty(bins), bins.length - empty([...bins].reverse())];
	const isTold = last - first >= APART;
	const [low, high] = [
		Math.max(from, isTold ? from + first * wide : mean - 3 * spread),
		Math.min(to, isTold ? from + last * wide : mean + 3 * spread),
	];
	// Where only some of them are known these can all be the same, and from one value to the same one there are no colours.
	return low < high ? [low, high, isTold] : [from, to, isTold];
}
/** One, two, five or ten of a power of ten, and no less than this. */
function roundOf(least: number) {
	const ten = Math.floor(Math.log10(least));
	const step = [1, 2, 5, 10].find((n) => n * 10 ** ten >= least) ?? 10;
	return { ten, step, wide: step * 10 ** ten };
}
/** From where to where a line goes. */
export type Reach = { from: number; to: number };
/** Of so many steps at the most, and of no fewer than eight: no more than one of them is empty at either end. */
const STEPS = 20;
/**
 * So that a line goes over all of its height, from the least to the greatest of what is in sight: a little further, to a round number, or
 * it would go up and down whenever somebody moves it.
 */
export function reachOf(least: number, greatest: number): Reach {
	if (least === greatest) {
		const far = Math.abs(least) / 2 || 1;
		return { from: least - far, to: least + far };
	}
	const { wide } = roundOf((greatest - least) / STEPS);
	const [from, to] = [
		Math.floor(least / wide) * wide,
		Math.ceil(greatest / wide) * wide,
	];
	return to > from && Number.isFinite(to - from)
		? { from: Math.min(from, least), to: Math.max(to, greatest) }
		: { from: least, to: greatest };
}
/** Round numbers between the two, no more than so many, and as they are written there. */
export function ticksOf(from: number, to: number, most: number) {
	const { ten, step, wide } = roundOf((to - from) / Math.max(most, 1));
	const first = Math.ceil(from / wide - 1e-9);
	const count = Math.floor(to / wide + 1e-9) - first + 1;
	const digits = Math.max(-ten - (step === 10 ? 1 : 0), 0);
	const far = Math.max(Math.abs(from), Math.abs(to));
	// "48,120,000" and "48,130,000", and not "4.812e+7": with so many digits an exponent makes nothing shorter.
	const isNear = Math.log10(far) - ten >= 3 && far < ENDLESS;
	const isLong = far < 1e-3 ? digits > 4 : far >= 1e6 && !isNear;
	return Array.from({ length: Math.max(count, 0) }, (_, i) => {
		const value = (first + i) * wide;
		const own =
			value === 0
				? 0
				: Math.max(Math.floor(Math.log10(Math.abs(value)) + 1e-9) - ten, 0);
		return {
			value,
			text:
				value === 0
					? "0"
					: isLong
						? value.toExponential(Math.min(own, 20)).replace(/\.?0+(?=e)/, "")
						: value.toLocaleString("en-US", {
								minimumFractionDigits: digits,
								maximumFractionDigits: digits,
							}),
		};
	});
}

/** A whole number that has no more than so many values, as the classes of a label, has a bar for each of them. */
const KINDS = 40;
/** How many there are of each, by what they are; undefined where there are more kinds, or it is not a whole number. */
export function kindsOf(
	dtype: string,
	{ least, greatest, bins }: ArraySummary,
): readonly { value: string; n: number }[] | undefined {
	if (!isWhole(dtype) || least === null || greatest === null) return undefined;
	// Exactly: of whole numbers beyond 2^53 a number here has only every second one.
	const from = BigInt(least);
	const far = Number(BigInt(greatest) - from);
	if (far <= 0 || far >= KINDS) return undefined;
	// Each bar is narrower than the way from one to the next, so that no two are in the same.
	return Array.from({ length: far + 1 }, (_, i) => ({
		value: String(from + BigInt(i)),
		n: bins[Math.min(Math.floor((i * bins.length) / far), bins.length - 1)],
	}));
}

/** What some values come to, as far as they are numbers, and how many are none or infinite. */
export type Sum = {
	n: number;
	mean: number;
	spread: number;
	nan: number;
	infinite: number;
};
export function sumOf(values: Iterable<string>): Sum {
	let [n, mean, far, nan, infinite] = [0, 0, 0, 0, 0];
	for (const text of values) {
		const value = numberIn(text);
		if (!Number.isFinite(value)) {
			if (/^-?inf$/.test(text)) infinite++;
			else nan++;
			continue;
		}
		n++;
		const off = value - mean;
		mean += off / n;
		far += off * (value - mean);
	}
	return { n, mean, spread: Math.sqrt(far / Math.max(n, 1)), nan, infinite };
}

/** So many bars a summary has. */
const BARS = 40;
/**
 * What these values come to, where nobody knows it of all: an array has its colours from them. Where the ends of all of them are known, it
 * is those.
 */
export function sampleOf(
	values: readonly string[],
	ends?: readonly [string, string],
): ArraySummary {
	const { n, mean, spread, nan, infinite } = sumOf(values);
	const all = values.filter((text) => Number.isFinite(Number(text)));
	let [least, greatest] = ends ?? [all[0], all[0]];
	for (const text of all) {
		if (Number(text) < Number(least)) least = text;
		if (Number(text) > Number(greatest)) greatest = text;
	}
	const [from, to] = [Number(least), Number(greatest)];
	const bins = Array<number>(from === to ? 1 : BARS).fill(0);
	for (const text of all)
		bins[
			from === to
				? 0
				: Math.min(
						Math.floor(((Number(text) - from) * BARS) / (to - from)),
						BARS - 1,
					)
		]++;
	return {
		nan,
		infinite,
		zero: all.filter((text) => Number(text) === 0).length,
		first_nan: null,
		first_infinite: null,
		first_least: null,
		first_greatest: null,
		...(n > 0
			? { least, greatest, mean, spread, bins }
			: { least: null, greatest: null, mean: null, spread: null, bins: [] }),
	};
}

// ---- Where somebody wants to go ----
/** "120", "-1", and "10:30" for all from the one to before the other, as in Python. */
const STEP = /^(?:-?\d+|(-?\d+)?:(-?\d+)?|\d+–\d+)$/;
/** "700-760", as it is written of positions: both of them are meant. Where there is room only before the line it is a minus. */
const STRETCH = /(?<=\d)(?:[-–]| [-–] )(?=\d)/g;
export type Way = {
	/** A place on each axis that was named. As in Python those are the first ones, where they are fewer than it has. */
	at: readonly number[];
	/** And the last one of a block, where it is one. */
	to?: readonly number[];
};
/**
 * "120, 5", or "3, 0, 120, 5" with the places on the axes before; "-1" is the last of one, and "10:30, :5" a block, as "10-29" is, whose
 * end is in it. Undefined while it is no place, and the axis that it goes beyond, where it does.
 */
export function wayOf(
	words: string,
	shape: readonly number[],
): Way | { beyond: number } | undefined {
	const inside = words
		.trim()
		.replace(/^[[(]|[\])]$/g, "")
		.trim()
		.replace(/,$/, "")
		.replace(STRETCH, "–");
	const parts = (text: string) => text.split(/\s*[,×]\s*|\s+/);
	const way = wayBy(parts(inside), shape);
	// Studio writes "39,999,999": where that is no place as it stands, it is one number.
	const grouped = inside.replace(/(?<=\d),(?=\d{3}(?!\d))/g, "");
	return (way && "at" in way) || grouped === inside
		? way
		: (wayBy(parts(grouped), shape) ?? way);
}
function wayBy(
	parts: readonly string[],
	shape: readonly number[],
): ReturnType<typeof wayOf> {
	const axes = Math.max(shape.length, 1);
	if (parts.length > axes || !parts.every((part) => STEP.test(part)))
		return undefined;
	const [at, to]: [number[], number[]] = [[], []];
	for (const [axis, part] of parts.entries()) {
		const long = shape[axis] ?? 1;
		const from0 = (n: number) => (n < 0 ? n + long : n);
		if (!/[:–]/.test(part)) {
			const n = from0(Number(part));
			if (n < 0 || n >= long) return { beyond: axis };
			at.push(n);
			to.push(n);
			continue;
		}
		// Of the axes before there is one place at a time.
		if (axis < shape.length - 2) return undefined;
		const [from, end] = part.split(/[:–]/);
		const isStretch = part.includes("–");
		const [begin, last] = isStretch
			? [Number(from), Number(end)].sort((a, b) => a - b)
			: [from ? from0(Number(from)) : 0, (end ? from0(Number(end)) : long) - 1];
		if (begin < 0 || begin >= long || last < begin) return { beyond: axis };
		at.push(begin);
		// As in Python a block that goes beyond the end goes to the end.
		to.push(Math.min(last, long - 1));
	}
	return parts.some((part) => /[:–]/.test(part)) ? { at, to } : { at };
}
