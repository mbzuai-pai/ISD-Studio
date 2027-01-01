// What the text viewer works with: the lines that the service gives, and what of them is selected. Pure, so that it can be tried without
// a page.
import { count, lastBefore } from "../table/table";

export type TextLine = {
	/** As a terminal would be left showing it, without what ends it. */
	text: string;
	/** It is longer than this. */
	cut?: boolean;
	/** Its number in the file, where only some of its lines were asked for. */
	at?: number;
};
/** What the service answers (`GET …/text`): some lines of a file. They count from 0. */
export type TextPage = {
	ref: { uri: string };
	/** "gone": the version that was asked for is no longer there, and this is the file as it is now. */
	state: string;
	notes: readonly string[];
	/** The file goes on behind this version: it grew since. */
	more?: boolean;
	lines_in_file: number;
	/** How its bytes were taken for lines. Where that is another way by now, its first lines are other ones too. */
	read_as: string;
	/** The letters of its longest line, as far as one is given. */
	longest: number;
	from: number;
	/** From there on, without a gap. They can be fewer than were asked for, and are never none as long as there are lines. */
	lines: readonly TextLine[];
	/** The bytes of all the text, as it is shown. */
	size?: number;
	/** The lines that have what was looked for: all of them, or 10,000 around the line that was named. */
	found?: readonly number[] | null;
	/** So many of them come before these. */
	found_before?: number | null;
	/** So many have it. */
	found_total?: number | null;
	/** Where in the file they are, where not all of them are named: from one line to another, in the order of the file. */
	found_along?: readonly (readonly [number, number])[] | null;
	/** How many places each of these lines has; null where each has one. */
	found_times?: readonly number[] | null;
	/** So many places come before these lines, and so many there are. */
	times_before?: number | null;
	times_total?: number | null;
};
/** Asks Studio for lines. It rejects with an error whose message is a sentence for a person. */
export type ReadText = (asked: {
	/** The version that is wanted, as an answer named it; the file as it is now where there is none. */
	version?: string;
	from: number;
	limit: number;
	/** Up to `FIND` letters. */
	find?: string;
	/** Of the lines that have it those around this one are named. */
	near?: number;
	/** And only these lines are given: `from` counts among them. */
	only?: boolean;
	/** Lines as long as they are. */
	whole?: boolean;
}) => Promise<TextPage>;
/** So many letters can be looked for. */
export const FIND = 200;

export const linesText = (n: number) => count(n, "line");

/** Files whose lines are sentences or messages: they are wrapped at first. In code and in data the columns say something. */
const WORDS = /(^|\/)[^./]+$|\.(log|txt|text|md|markdown|rst|tex|out|err)$/i;
export const isWords = (name: string) => WORDS.test(name);

/** What programs write while they run: their words for what went wrong have a colour. */
const LOGS = /(^|\/)[^./]+$|\.(log|out|err)$/i;
export const isLogged = (name: string) => LOGS.test(name);

/** As the service compares: capitals beside small letters, and the two signs for a millionth, which look the same. */
const plain = (text: string) => text.toLowerCase().replaceAll("µ", "μ");
/** Where a line has what was looked for. */
export function hitsIn(text: string, find: string) {
	const [all, word] = [plain(text), plain(find)];
	const hits: [number, number][] = [];
	// A letter that is two when it is small: no place could be told.
	if (!word || all.length !== text.length) return hits;
	for (
		let at = all.indexOf(word);
		at >= 0;
		at = all.indexOf(word, at + word.length)
	)
		hits.push([at, at + word.length]);
	return hits;
}
/** What begins with a colon is never looked for: it names a line, as in other editors. */
export const isNumber = (words: string) => /^\s*:/.test(words);
/** ":120" names a line, or the last one where there are not so many. So do "line 120" and "120", where the file does not have these words. */
export function lineNamed(words: string, lines: number) {
	const [, digits] = /^\s*(?:l|line|:)?\s*([\d,]+)\s*$/i.exec(words) ?? [];
	const number = Number(digits?.replaceAll(",", ""));
	if (!(number >= 1)) return undefined;
	if (number > lines) return isNumber(words) ? lines - 1 : undefined;
	return number - 1;
}

/** What was found: all lines that have it, or some of them around a place. */
export type Found = {
	find: string;
	lines: readonly number[];
	/** So many come before these. */
	before: number;
	total: number;
	/** Where the lines that have it are, where not all of them are here. */
	along?: readonly (readonly [number, number])[];
	/** The places in them: a line can have several. Undefined where each of these has one. */
	times?: readonly number[];
	timesBefore: number;
	timesTotal: number;
};
/** Which place of all of them somebody is on, from 1: in this line the last one that begins no later than they are. */
export function whichOf(
	found: Found,
	line: number,
	at: number,
	hits: readonly (readonly [number, number])[],
) {
	const nth = nthOf(found, line) - found.before;
	if (nth < 0) return undefined;
	const earlier =
		found.times?.slice(0, nth).reduce((sum, n) => sum + n, 0) ?? nth;
	const inIt = hits.filter(([from]) => from <= at).length;
	return found.timesBefore + earlier + Math.max(inIt, 1);
}
/** Which of them a line is, from 0; -1 where it is none of those that are here. */
export function nthOf(
	{ lines, before }: Pick<Found, "lines" | "before">,
	line: number,
) {
	const at = lastBefore(lines, line);
	return lines[at] === line ? before + at : -1;
}
/**
 * The line that comes after this one, or before it; after the last one comes the first again. Where that one is not here: around which
 * line it is to be asked for, and whether it is an end of them.
 */
export function stepFrom(
	{ lines, before, total }: Pick<Found, "lines" | "before" | "total">,
	line: number,
	way: 1 | -1,
	/** The last one of the file. */
	last: number,
): { to: number } | { near: number; end?: 0 | -1 } {
	const isBegun = before === 0;
	const isEnded = before + lines.length === total;
	const at = lastBefore(lines, way > 0 ? line : line - 1);
	if (way > 0) {
		const next = lines[at] > line ? at : at + 1;
		// Between a line before all of these and the first of them there can be others.
		if (next < lines.length && (next > 0 || isBegun))
			return { to: lines[next] };
		if (line < last && !(isEnded && next === lines.length))
			return { near: line + 1 };
		return isBegun ? { to: lines[0] } : { near: 0, end: 0 };
	}
	const isBehind = at === lines.length - 1 && lines[at] < line - 1;
	if (lines[at] < line && (!isBehind || isEnded)) return { to: lines[at] };
	if (line > 0 && !(isBegun && lines[0] >= line)) return { near: line - 1 };
	return isEnded ? { to: lines[lines.length - 1] } : { near: last, end: -1 };
}
/** And which of the places in a line: the first one, the last one, or the one after or before a letter. */
export type Which = "first" | "last" | { after: number } | { before: number };
export function placeIn(
	hits: readonly (readonly [number, number])[],
	pick: Which,
) {
	if (pick === "first") return hits[0];
	if (pick === "last") return hits[hits.length - 1];
	if ("after" in pick) return hits.find(([from]) => from > pick.after);
	return hits.filter(([from]) => from < pick.before).pop();
}

/** A place between two letters of a line. */
export type Spot = { line: number; at: number };
/** Behind the last letter of a line, however long it is. */
export const END = Number.MAX_SAFE_INTEGER;
export const compared = (a: Spot, b: Spot) => a.line - b.line || a.at - b.at;
/** What is selected: from the one place to the other, whichever comes first. */
export type Stretch = { from: Spot; to: Spot };
export const sorted = ({ from, to }: Stretch): Stretch =>
	compared(from, to) <= 0 ? { from, to } : { from: to, to: from };
export const isNothing = ({ from, to }: Stretch) => compared(from, to) === 0;
/** The line where somebody is who has this: behind whole lines it is the last of them, and not the next one. */
export const lineHeld = ({ from, to }: Stretch) =>
	to.at === 0 && to.line > from.line ? to.line - 1 : to.line;
/** So many lines have something of it. */
export function linesOf(stretch: Stretch) {
	const { from, to } = sorted(stretch);
	return to.line - from.line + (to.at > 0 || to.line === from.line ? 1 : 0);
}
/** What of a line is in it, and whether the end of the line is too. */
export function partOf(stretch: Stretch, line: number) {
	const { from, to } = sorted(stretch);
	if (line < from.line || line > to.line) return undefined;
	const part = {
		from: line === from.line ? from.at : 0,
		to: line === to.line ? to.at : END,
		isOn: line < to.line,
	};
	return part.to > part.from || part.isOn ? part : undefined;
}
/** Both together. */
export const joined = (a: Stretch, b: Stretch): Stretch => ({
	from: compared(a.from, b.from) < 0 ? a.from : b.from,
	to: compared(a.to, b.to) > 0 ? a.to : b.to,
});
/** A number stands together with its sign of decimals and its exponent. */
const NUMBER = /\d+(?:\.\d+)*(?:e[+-]?\d+)?/giu;
const LETTER = /[\p{L}\p{M}\p{N}_]/u;
/** And where a file is of words, so do a name, a date or a path: "RNA-7916", "/data/loss.png". In code "-" and "." stand between two words. */
function nameAt(text: string, at: number): [number, number] | undefined {
	const isLetter = (i: number) => LETTER.test(text[i] ?? "");
	const isIn = (i: number) =>
		isLetter(i) ||
		(/[-.:/]/.test(text[i] ?? "") && isLetter(i - 1) && isLetter(i + 1));
	const on = [at, at - 1].find(isIn);
	if (on === undefined) return undefined;
	let [from, to] = [on, on + 1];
	while (isIn(from - 1)) from--;
	while (isIn(to)) to++;
	const [root] = /(?<![^\s"'`(<[=,:])(?:~|\.{1,2})?\/$/.exec(
		text.slice(Math.max(from - 4, 0), from),
	) ?? [""];
	return [from - root.length, to];
}
/** So far on each side a number is looked for: a line can be very long. */
const NEAR = 500;
/** The word at a place, or the signs of one kind that stand together there. */
export function wordAt(
	text: string,
	at: number,
	isOfWords = false,
): [number, number] {
	if (isOfWords) return nameAt(text, at) ?? signsAt(text, at);
	let [begin, end] = [Math.max(at - NEAR, 0), Math.min(at + NEAR, text.length)];
	const isDigit = (i: number) => /\d/.test(text[i] ?? "");
	// A row of digits goes on, however long it is.
	while (isDigit(begin - 1)) begin--;
	while (isDigit(end)) end++;
	const near = text.slice(begin, end);
	for (const { index, 0: one } of near.matchAll(NUMBER)) {
		const from = begin + index;
		const to = from + one.length;
		// "RNA_012" and "12ab" are words.
		const isPart = [text[from - 1], text[to]].some((beside) =>
			/[\p{L}\p{M}_]/u.test(beside ?? ""),
		);
		if (at >= from && at <= to && !isPart) return [from, to];
	}
	return signsAt(text, at);
}
function signsAt(text: string, at: number): [number, number] {
	const kindOf = (letter: string | undefined) =>
		letter === undefined
			? 0
			: LETTER.test(letter)
				? 1
				: /\s/.test(letter)
					? 2
					: 3;
	const near = Math.min(at, text.length);
	// Behind the last letter of a word it is that word.
	const on =
		near > 0 && kindOf(text[near - 1]) === 1 && kindOf(text[near]) !== 1
			? near - 1
			: Math.min(near, Math.max(text.length - 1, 0));
	const kind = kindOf(text[on]);
	let [from, to] = [on, on];
	while (from > 0 && kindOf(text[from - 1]) === kind) from--;
	while (to < text.length && kindOf(text[to]) === kind) to++;
	return [from, to];
}
/** Where the next word begins, or where the one before did. */
export function wordFrom(text: string, at: number, way: 1 | -1) {
	const isWord = (i: number) => LETTER.test(text[i] ?? "");
	let to = Math.min(at, text.length);
	if (way > 0) {
		while (to < text.length && !isWord(to)) to++;
		while (to < text.length && isWord(to)) to++;
	} else {
		while (to > 0 && !isWord(to - 1)) to--;
		while (to > 0 && isWord(to - 1)) to--;
	}
	return to;
}
