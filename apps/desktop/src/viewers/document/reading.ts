// A Markdown file as a document: what of its text is not for the parser of an agent's words, and where its parts begin. Pure.
import { type Block, type Inline, pieces } from "@/design-system/markdown";
import { wordsOf } from "@/design-system/markdownCopy";
import { lastBefore } from "../table/table";
import { withNames } from "./written";

/** Longer ones are shown as text: to draw them would hold the window up. */
const LONGEST = 400_000;
export const isDocument = (name: string) =>
	/\.(md|markdown|qmd|rmd)$/i.test(name);
export const isTooLong = (text: string) => text.length > LONGEST;

/** What a program is told of a document stands over it between two rules: it is no heading, but the code that it is. */
const FRONT =
	/^---[ \t]*\n((?:(?!---[ \t]*$|\.\.\.[ \t]*$).*\n)*)(?:---|\.\.\.)[ \t]*(?=\n|$)/m;
const withFront = (text: string) => {
	if (!text.startsWith("---")) return text;
	const found = FRONT.exec(text);
	// "-----" is a rule, and what stands between two others further down is none of this.
	if (found?.index !== 0) return text;
	const [front, inside] = found;
	// Without a name in it, it is a rule and words under it.
	if (!/^[\w-]+:/m.test(inside)) return text;
	// It can hold a fence of its own.
	const longest = (inside.match(/^ *`{3,}/gm) ?? []).reduce(
		(most, run) => Math.max(most, run.trim().length),
		2,
	);
	const fence = "`".repeat(longest + 1);
	return `${fence}yaml\n${inside}${fence}${text.slice(front.length)}`;
};

/**
 * A file as the parser reads it, line for line, whether what a program is told of it stands first, and the names in it that a link
 * can lead to, each with its line.
 */
export function readable(file: string) {
	const { text: written, named } = withNames(file);
	const text = withFront(written);
	return { text, hasFront: text !== written, named };
}

/** In which line each block begins, from 0, and its text. */
export function partsOf(text: string) {
	let line = 0;
	return pieces(text).map(({ block, text }) => {
		const begins = line;
		line += text.split("\n").length;
		return { begins, text, block };
	});
}
/**
 * The block of a newer text that is where somebody was: the first of those that they had before them which is still there, and where
 * it is there several times the nearest one.
 */
export function stillThere(
	parts: readonly { text: string }[],
	/** They had these before them, from this one on. */
	from: number,
	had: readonly string[],
) {
	for (const [i, text] of had.entries()) {
		const all = parts.flatMap((part, at) => (part.text === text ? [at] : []));
		if (!text.trim() || all.length === 0) continue;
		const was = from + i;
		const at = all.reduce((best, at) =>
			Math.abs(at - was) < Math.abs(best - was) ? at : best,
		);
		return { at, nth: i };
	}
	return undefined;
}

/** Where a picture lies, as the document names it; undefined for one that lies on no disk. */
export function pathOf(address: string) {
	const local = address.replace(/^file:\/\/(?:localhost)?(?=\/)/i, "");
	// "C:\\plots" is a path: no address has one letter before its colon.
	if (/^(?:[a-z][a-z\d+.-]+:|\/\/)/i.test(local)) return undefined;
	const path = local.replace(/[?#].*$/s, "");
	try {
		return decodeURIComponent(path) || undefined;
	} catch {
		// "GC_50%.png"
		return path;
	}
}

/** What a heading says, without what is told to an agent in it. */
const titleOf = (of: readonly Inline[]) =>
	wordsOf(of.filter(({ kind }) => kind !== "comment"))
		.replace(/\s+/g, " ")
		.trim();
/** As GitHub names a heading for links to it. */
const nameOf = (of: readonly Inline[]) =>
	titleOf(of)
		.toLowerCase()
		.replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, "")
		.replaceAll(" ", "-");
/**
 * What a link within a document can name, and which block each is. `named` are the names that `readable` found, each with its line:
 * one on a line that has no words leads to the next block, and one at the end of the text to the last.
 */
export function namesIn(
	text: string,
	named: ReadonlyMap<string, number> = new Map(),
) {
	const parts = partsOf(text);
	const blocks = parts.map(({ block }) => block);
	// The empty lines over a block are its own.
	const begins = parts.map(({ begins }) => begins);
	const placed = blocks.length
		? [...named].map(
				([name, line]) => [name, lastBefore(begins, line)] as const,
			)
		: [];
	return new Map([...notesOf(blocks), ...headingsOf(blocks), ...placed]);
}
/** The names of the headings that stand on their own, and which block each is. */
export function headingsOf(blocks: readonly Block[]) {
	const names = new Map<string, number>();
	/** How many of a name there are: a file can have the same heading in each of a thousand parts. */
	const counted = new Map<string, number>();
	blocks.forEach((block, at) => {
		if (block.kind !== "heading") return;
		const name = nameOf(block.of);
		let n = counted.get(name) ?? 0;
		while (names.has(n ? `${name}-${n}` : name)) n++;
		names.set(n ? `${name}-${n}` : name, at);
		counted.set(name, n + 1);
	});
	return names;
}

/** A heading in the list of them: which block it is, and under how many others it stands, whatever levels were left out. */
export type Heading = { at: number; words: string; depth: number };
/** Of more headings than `most` the deepest levels are left out, for as long as there are others. */
export function outlineOf(blocks: readonly Block[], most: number): Heading[] {
	const all = blocks.flatMap((block, at) => {
		const words = block.kind === "heading" && titleOf(block.of);
		return words ? [{ at, words, level: block.level }] : [];
	});
	const fits = [...new Set(all.map(({ level }) => level))]
		.sort((a, b) => b - a)
		.find(
			(deepest) => all.filter((one) => one.level <= deepest).length <= most,
		);
	const over: number[] = [];
	return all
		.filter(
			({ level }) =>
				level <= (fits ?? Math.min(...all.map((one) => one.level))),
		)
		.map(({ at, words, level }) => {
			while (over.length > 0 && over[over.length - 1] >= level) over.pop();
			over.push(level);
			return { at, words, depth: over.length - 1 };
		});
}

/** The names that the signs of notes lead by, "^" before each, and which block each is: of the notes that stand on their own. */
export function notesOf(blocks: readonly Block[]) {
	const names = new Map<string, number>();
	blocks.forEach((block, at) => {
		if (block.kind !== "note") return;
		const name = `^${block.name.toLowerCase()}`;
		if (!names.has(name)) names.set(name, at);
	});
	return names;
}

const letters = (text: string) =>
	text
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]+/gu, " ")
		.trim();
/** Whether the words of a picture stand over it or under it too, as agents write a caption: nobody has to read them twice. */
export function toldBeside(parts: readonly { text: string }[]) {
	const isPicture = (at: number) => /^\s*!\[/.test(parts[at]?.text ?? "");
	const beside = parts.flatMap(({ text }, at) =>
		!isPicture(at) && (isPicture(at - 1) || isPicture(at + 1))
			? [letters(text)]
			: [],
	);
	return (alt: string) => beside.some((one) => one.includes(letters(alt)));
}
