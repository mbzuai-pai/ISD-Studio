// What the text viewer works with: the lines that the service gives, and what of them is selected. Pure, so that it can be tried without
// a page.
import { count, lastBefore } from "../table/table";

export type TextLine = {
	/** As a terminal would be left showing it, without what ends it. */
	text: string;
	/** It is longer than this. */
	cut?: boolean;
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
	/** The letters of its longest line, as far as one is given. */
	longest: number;
	from: number;
	/** From there on, without a gap. They can be fewer than were asked for, and are never none as long as there are lines. */
	lines: readonly TextLine[];
	/** The lines that have what was looked for, the first 10,000 of them. */
	found?: readonly number[] | null;
	/** So many have it. */
	found_total?: number | null;
};
/** Asks Studio for lines. It rejects with an error whose message is a sentence for a person. */
export type ReadText = (asked: {
	/** The version that is wanted, as an answer named it; the file as it is now where there is none. */
	version?: string;
	from: number;
	limit: number;
	/** Up to `FIND` letters. */
	find?: string;
	/** Lines as long as they are. */
	whole?: boolean;
}) => Promise<TextPage>;
/** So many letters can be looked for. */
export const FIND = 200;

export const linesText = (n: number) => count(n, "line");

/** Files whose lines are sentences or messages: they are wrapped at first. In code and in data the columns say something. */
const WORDS = /(^|\/)[^./]+$|\.(log|txt|text|md|markdown|rst|tex|out|err)$/i;
export const isWords = (name: string) => WORDS.test(name);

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
/** "line 120", ":120" and "120" name a line, where the file does not have these words. */
export function lineNamed(words: string, lines: number) {
	const [, digits] = /^\s*(?:l|line|:)?\s*([\d,]+)\s*$/i.exec(words) ?? [];
	const number = Number(digits?.replaceAll(",", ""));
	return number >= 1 && number <= lines ? number - 1 : undefined;
}

/** Which of these lines comes after this one, or before it; after the last one comes the first again. They go up. */
export function nextOf(lines: readonly number[], line: number, way: 1 | -1) {
	const last = lastBefore(lines, way > 0 ? line : line - 1);
	if (way < 0) return lines[last] < line ? last : lines.length - 1;
	return lines[last] > line ? 0 : (last + 1) % lines.length;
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
/** The word at a place, or the signs of one kind that stand together there. */
export function wordAt(text: string, at: number): [number, number] {
	const kindOf = (letter: string | undefined) =>
		letter === undefined
			? 0
			: /[\p{L}\p{M}\p{N}_]/u.test(letter)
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
	const isWord = (i: number) => /[\p{L}\p{M}\p{N}_]/u.test(text[i] ?? "");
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
