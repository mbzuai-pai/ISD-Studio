// What a file of sequences is for the window: its records, their letters, and what somebody takes of them. Pure, so that it can be tried
// without a page.

import type {
	SequenceFile,
	SequenceHit,
	SequenceHits,
	SequenceRow,
} from "@/workspace-protocol/types";

/** What most of the letters in the file are. */
export type Kind = SequenceFile["letters"];
/** One record, with the letters of it that were asked for. */
export type Entry = SequenceRow;
export type SequencePage = Omit<SequenceFile, "lineage" | "rev">;
export type Window = {
	from: number;
	limit: number;
	left: number;
	across: number;
	find?: string;
};
export type ReadSequences = (asked: Window) => Promise<SequencePage>;

export type Hit = Pick<SequenceHit, "nth" | "from" | "to" | "strand">;
export type Hits = Pick<SequenceHits, "ref" | "counted" | "whole" | "next"> & {
	hits: readonly Hit[];
};
export type FindInSequences = (asked: {
	what: string;
	both: boolean;
	/** In this record only. */
	nth?: number;
	after?: string;
	/** No hit that begins there or behind it. */
	until?: string;
	limit: number;
}) => Promise<Hits>;

// ---- What a letter is ----
const GROUPS: Record<"bases" | "residues", readonly string[]> = {
	// U and T are the same one.
	bases: ["A", "C", "G", "UT"],
	// By what their side chains do: the ones that avoid water, the rings, the polar ones, with a charge of one kind and of the other, and the
	// two that bend a chain.
	residues: ["AVLIMC", "FWYH", "STNQ", "KR", "DE", "GP"],
};
export const groupsOf = (kind: Kind): readonly string[] =>
	kind === "protein" ? GROUPS.residues : GROUPS.bases;
/** Which colour a letter has, or none: a gap, one that is not known, and what is no letter of the kind. By its code. */
export function coloursOf(kind: Kind): Int8Array {
	const all = new Int8Array(128).fill(-1);
	groupsOf(kind).forEach((letters, i) => {
		for (const letter of letters + letters.toLowerCase())
			all[letter.charCodeAt(0)] = i;
	});
	return all;
}
export const isGap = (letter: string) => letter === "-" || letter === ".";
/** It says less than the others: a gap, one that is masked, and one that is not known. In a protein N is asparagine. */
export const isQuiet = (letter: string, kind: Kind) =>
	isGap(letter) ||
	(letter >= "a" && letter <= "z") ||
	letter === (kind === "protein" ? "X" : "N");

// ---- What is looked for ----
const CODES: Record<string, string> = {
	A: "A",
	C: "C",
	G: "G",
	U: "U",
	T: "U",
	R: "AG",
	Y: "CU",
	S: "CG",
	W: "AU",
	K: "GU",
	M: "AC",
	B: "CGU",
	D: "AGU",
	H: "ACU",
	V: "ACG",
	N: "ACGUI",
	// Inosine, which only a letter that can be any finds.
	I: "I",
};
const SHORTEST = 2;
/** So many letters can be looked for at once. */
export const LONGEST = 5000;
/** As it is pasted from anywhere: with the ends of a strand, in groups of letters, and in lines that begin with a number. */
const cleaned = (words: string) =>
	words
		.replace(/^\s*5\s*['′’]\s*[-–]?|[-–]?\s*3\s*['′’]\s*$/g, "")
		.replace(/^\s*\d+\s+\D.*$/, (all) => all.replace(/\b\d+\b/g, ""))
		.replace(/\s+/g, "")
		.toUpperCase();
/** In groups of ten, as GenBank writes them, in small letters too. */
const GROUPED = /^\s*(?:\d+\s+)?(?:[a-z*]{10}\s+)+[a-z*]{1,10}\s*$/i;
const GAPPED =
	/^[-.]*[ACGUTN]+(?:[-.]+[ACGUTN]+)+[-.]*$|^[-.]+[ACGUTN]+[-.]*$|^[ACGUTN]+[-.]+$/;
/** Nothing but the sign for a letter that is not known: that is looked for as it is written. */
export const isUnknown = (motif: string, kind: Kind) =>
	kind === "protein"
		? /^X+$/.test(motif)
		: kind !== "other" && /^N+$/.test(motif);
/** Under the letters, which base pairs with which, and behind that the energy, as RNAfold writes it. */
const BRACKETED =
	/^[\s().[\]{}<>,|&:_~-]+(?:\+?\d+(?:\.\d*)?(?:\s*kcal\/mol)?[\s)\]}]*)?$/;
/** What is copied as a record, or with its brackets, is looked for by its letters: of a long one the name is enough. */
export function pastedAs(text: string): string | undefined {
	const [head, ...others] = text.trim().split(/\r?\n/);
	const isRecord = head.startsWith(">");
	const name = head.slice(1).trim().split(/\s/)[0];
	// The line of a name alone is the name.
	if (others.length === 0) return isRecord ? name : undefined;
	const lines = isRecord ? others : [head, ...others];
	const next = lines.findIndex((line) => line.startsWith(">"));
	const letters = lines
		.slice(0, next < 0 ? undefined : next)
		.filter((line) => !BRACKETED.test(line))
		// As GenBank numbers them, and EMBL.
		.map((line) => line.replace(/^\s*\d+\s+(?=\D)|(?<=[a-z*])\s+\d+\s*$/gi, ""))
		.join(" ");
	if (!isRecord) return letters;
	// The gaps of an alignment are none of its letters, and its lines are one: with blanks between them small letters read as words.
	const own = letters.replace(/[-.\s]/g, "");
	return own.length > LONGEST ? name : own;
}
/** Copied from where some letters are small, perhaps with a few codes in it: too long for a name, and most of it bases. */
const isMasked = (motif: string) =>
	/^[ACGUTN]+$/.test(motif) ||
	(motif.length >= 8 &&
		motif.replace(/[^ACGUTN]/g, "").length * 2 > motif.length);
/** The letters that somebody can mean: what names have and letters do not is none. */
export function motifOf(words: string, kind: Kind): string | undefined {
	// "RNA helicase" has nothing but letters of residues, and is none.
	const isSaid =
		/\S\s+\S/.test(words) &&
		words !== words.toUpperCase() &&
		!GROUPED.test(words);
	if (isSaid && (kind === "protein" || kind === "other")) return undefined;
	const isBases = kind === "rna" || kind === "dna";
	const all = cleaned(words);
	// A part of an alignment, as other programs copy it. "U-A" can be a name.
	const motif =
		isBases && GAPPED.test(all) && all.replace(/[-.]/g, "").length >= 6
			? all.replace(/[-.]/g, "")
			: all;
	if (motif.length < SHORTEST && !isUnknown(motif, kind)) return undefined;
	// "chrM" has nothing but signs for bases either, and nobody writes those in both sizes.
	const isMixed =
		words !== words.toUpperCase() && words !== words.toLowerCase();
	if (isBases && isMixed && !isMasked(motif)) return undefined;
	const isMotif =
		kind === "protein"
			? /^[ACDEFGHIKLMNPQRSTUVWYXBZ*]+$/.test(motif)
			: kind === "other"
				? /^[^\s\-.]+$/.test(motif)
				: /^[ACGUTRYSWKMBDHVNI]+$/.test(motif);
	return isMotif ? motif : undefined;
}
/** The bases that a sign stands for, one bit for each, by its code. */
const BASES = new Uint8Array(128);
for (const [sign, bases] of Object.entries(CODES))
	for (const base of bases)
		BASES[sign.charCodeAt(0)] |= 1 << "ACGUI".indexOf(base);
/** As the service has it: what was counted there is marked here, and nothing else. */
const meets = (asked: string, there: string, kind: Kind) => {
	if (kind === "protein")
		return asked === "X" ? there >= "A" && there <= "Z" : asked === there;
	if (kind === "other") return asked === there;
	// What the file does not know is no answer to a letter: all that it can be has to be asked for.
	const own = BASES[there.charCodeAt(0)];
	return own > 0 && (own & ~BASES[asked.charCodeAt(0)]) === 0;
};
const COMPLEMENT: Record<string, string> = Object.fromEntries(
	[..."ACGURYSWKMBDHVNT"].map((letter, i) => [letter, "UGCAYRSWMKVHDBNA"[i]]),
);
export const reversed = (motif: string) =>
	[...motif]
		.reverse()
		.map((letter) => COMPLEMENT[letter] ?? letter)
		.join("");
/** The other strand in its own direction, written as the file is, with small letters where there are small ones. */
export const turned = (letters: string, kind: Kind) =>
	[...letters]
		.reverse()
		.map((letter) => {
			const upper = letter.toUpperCase();
			const own = COMPLEMENT[upper] ?? upper;
			const other = kind === "dna" && own === "U" ? "T" : own;
			return letter === upper ? other : other.toLowerCase();
		})
		.join("");
/** It reads the same on both strands: then it has no way. */
export const isSameTurned = (motif: string) =>
	reversed(motif) === motif.replaceAll("T", "U");
/** Where the motif begins in these letters, and where it ends. In an alignment the gaps in it are passed over; elsewhere they part it. */
export function foundIn(
	letters: string,
	motif: string,
	kind: Kind,
	isAligned: boolean,
): (readonly [from: number, to: number])[] {
	const all: [number, number][] = [];
	const isPassed = (letter: string) => isAligned && isGap(letter);
	if (isUnknown(motif, kind)) {
		// Each run of them is one, however long it is.
		const sign = motif[0];
		for (let at = 0; at < letters.length; at++) {
			let [n, last] = [0, at];
			const from = at;
			for (; at < letters.length; at++) {
				if (letters[at].toUpperCase() === sign) [n, last] = [n + 1, at];
				else if (n === 0 || !isPassed(letters[at])) break;
			}
			if (n >= motif.length) all.push([from, last]);
		}
		return all;
	}
	for (let from = 0; from < letters.length; from++) {
		if (isGap(letters[from])) continue;
		let [at, n] = [from, 0];
		for (; n < motif.length && at < letters.length; at++) {
			if (isPassed(letters[at])) continue;
			if (!meets(motif[n], letters[at].toUpperCase(), kind)) break;
			n++;
		}
		if (n === motif.length) all.push([from, at - 1]);
	}
	return all;
}

const PAIRS = ["()", "[]", "{}", "<>"];
/** So far the other one of a pair is looked for. */
const FAR = 20_000;
/** The one that a letter pairs with, by the brackets under them: a letter of its own opens what the small one closes. */
export function partnerOf(
	bracketAt: (at: number) => string,
	at: number,
): number | undefined {
	const sign = bracketAt(at);
	const pair =
		PAIRS.find((pair) => sign && pair.includes(sign)) ??
		(/^[a-z]$/i.test(sign) ? sign.toUpperCase() + sign.toLowerCase() : "");
	if (!pair) return undefined;
	const way = sign === pair[0] ? 1 : -1;
	let open = 0;
	for (let n = 0; n < FAR; n++) {
		const there = bracketAt(at + n * way);
		if (!there) return undefined;
		if (there === sign) open++;
		else if (pair.includes(there) && --open === 0) return at + n * way;
	}
	return undefined;
}

// ---- How they lie in the pane ----
/** A record in each row, or one record with its letters in lines. */
export type Lay = {
	isWrapped: boolean;
	rows: number;
	columns: number;
	/** So many letters there are at most in a row, or in the record. */
	length: number;
};
export type Place = { row: number; column: number };
/** So many letters stand together where they are in lines. */
export const TOGETHER = 10;

/** From one record to another, both in it. */
export type Run = readonly [from: number, to: number];
/** Which letters, in rows of records: from the one to the other, both in it. */
export type Taken = {
	from: Place;
	to: Place;
	/** Whole records, where they were taken by their names. */
	isWhole?: boolean;
	/** And where these do not all stand beside each other. */
	runs?: readonly Run[];
	/** The same places of all records, taken on the scale over them. */
	isThrough?: boolean;
	/** As the other strand reads it. */
	isTurned?: boolean;
};
export type Box = { top: number; foot: number; left: number; right: number };
export type Size = Pick<Lay, "rows" | "length">;
export const boxOf = (
	{ from, to, isWhole, isThrough, runs }: Taken,
	{ rows, length }: Size,
): Box => ({
	top: isThrough ? 0 : runs ? runs[0][0] : Math.min(from.row, to.row),
	foot: isThrough
		? rows - 1
		: runs
			? runs[runs.length - 1][1]
			: Math.max(from.row, to.row),
	left: isWhole ? 0 : Math.min(from.column, to.column),
	right: isWhole ? length - 1 : Math.max(from.column, to.column),
});
/** One letter: somebody stands there, and has taken nothing yet. */
export const isCaret = ({ from, to, isWhole, isThrough }: Taken) =>
	!isWhole && !isThrough && from.row === to.row && from.column === to.column;
export const runsOf = (taken: Taken, size: Size): readonly Run[] => {
	const { top, foot } = boxOf(taken, size);
	return taken.runs ?? [[top, foot]];
};
export const sizeOf = (runs: readonly Run[]) =>
	runs.reduce((all, [from, to]) => all + to - from + 1, 0);
/** With these records too, or without them where all of them were taken. */
export function toggled(runs: readonly Run[], [a, b]: Run): readonly Run[] {
	const others = runs.flatMap(([from, to]): Run[] => [
		...(from < a ? [[from, Math.min(to, a - 1)] as const] : []),
		...(to > b ? [[Math.max(from, b + 1), to] as const] : []),
	]);
	if (sizeOf(runs) - sizeOf(others) === b - a + 1) return others;
	const all: Run[] = [];
	for (const [from, to] of [...others, [a, b] as const].sort(
		([a], [b]) => a - b,
	)) {
		const last = all.at(-1);
		if (last && last[1] + 1 === from) all[all.length - 1] = [last[0], to];
		else all.push([from, to]);
	}
	return all;
}

const FORMAT = new Intl.NumberFormat("en-US");
export const number = (n: number) => FORMAT.format(n);
/** Of a short piece of DNA nobody knows whether it has a second strand: most are primers. */
const SHORT = 200;
export const isDouble = (kind: Kind, longest: number) =>
	kind === "dna" && longest > SHORT;
/** What the letters of a file are called. */
export type Unit = "aa" | "bp" | "nt" | "letters";
export const unitOf = (kind: Kind, longest: number): Unit =>
	kind === "protein"
		? "aa"
		: kind === "other"
			? "letters"
			: isDouble(kind, longest)
				? "bp"
				: "nt";
export const many = (n: number, unit: Unit) =>
	`${number(n)} ${unit === "letters" && n === 1 ? "letter" : unit}`;
/** The places of a record: in an alignment they are columns, and more than it has letters. */
export const places = (n: number, unit: Unit, isAligned: boolean) =>
	isAligned ? `${number(n)} ${n === 1 ? "column" : "columns"}` : many(n, unit);
export const records = (n: number) =>
	`${number(n)} ${n === 1 ? "sequence" : "sequences"}`;

/** What is counted of letters: 1 for G and C, 2 for A, T and U, 3 for a gap, by their codes. */
const COUNTS = new Uint8Array(128);
for (const [letters, what] of [
	["GCgc", 1],
	["ATUatu", 2],
	["-.", 3],
] as const)
	for (const letter of letters) COUNTS[letter.charCodeAt(0)] = what;
/**
 * How many letters these are, and the share of G and C among the known ones. The gaps of an alignment are none; elsewhere "-" stands for
 * a letter of its own, as in the length of the record and in its places.
 */
export function sumOf(letters: string, kind: Kind, isAligned: boolean) {
	const all = [0, 0, 0, 0];
	for (let i = 0; i < letters.length; i++)
		all[COUNTS[letters.charCodeAt(i)] ?? 0]++;
	const [, gc, others, gaps] = all;
	const isBases = kind === "rna" || kind === "dna";
	return {
		letters: letters.length - (isAligned ? gaps : 0),
		gc: isBases && gc + others > 0 ? gc / (gc + others) : undefined,
	};
}

/**
 * In lines of 60 letters, as most programs write and read them; with brackets each is one line, as RNAfold has them. No line begins with
 * ">", which is a bracket too: for any other program a record would begin there. What begins with it cannot be written so.
 */
const LINE = /.{1,60}>*/g;
export function fastaOf(
	head: string,
	letters: string,
	brackets?: string,
): string | undefined {
	const lines = brackets ? [letters, brackets] : (letters.match(LINE) ?? []);
	return lines.some((line) => line.startsWith(">"))
		? undefined
		: [`>${head}`, ...lines].join("\n");
}

const TO = String.raw`(?:-|–|—|…|\.\.+|\bto\b)`;
const PLACE = new RegExp(
	String.raw`^()(\d[\d,]*)(?:\s*(?:${TO}|:)\s*(\d[\d,]*))?$`,
	"i",
);
const NAMED = new RegExp(
	String.raw`^(.+)[:/\s]\s*(\d[\d,]*)(?:\s*${TO}\s*(\d[\d,]*))?$`,
	"i",
);
/** "1,200", "1200-1300", "1200 to 1300", "1200:1300" and "RNA-012:35-52": the place that somebody writes, with the name before it. */
export function placeOf(
	words: string,
): { name?: string; from: number; to: number; isOwn?: true } | undefined {
	// Two numbers are a stretch, and only what is no number is a name.
	const found = words.trim().match(PLACE) ?? words.trim().match(NAMED);
	if (!found) return undefined;
	const [, named, ...ends] = found;
	const name = named?.replace(/[\s:/,]+$/, "") || undefined;
	const [from, to = from] = ends
		.filter((end) => end !== undefined)
		.map((end) => Number(end.replaceAll(",", "")));
	if (!(from > 0) || !(to > 0)) return undefined;
	return {
		name,
		from: Math.min(from, to),
		to: Math.max(from, to),
		// As it is copied here, and called elsewhere: these are letters of the record, whatever gaps an alignment has before them.
		...(name &&
			/^\s*\//.test(words.trim().slice(name.length)) && { isOwn: true }),
	};
}
/** "17:2000" is a stretch, unless a record is called "17", as chromosomes are. */
export function ofNumbered(
	words: string,
): { name: string; from: number; to: number; isOwn?: true } | undefined {
	const [, name, sign, at] =
		words.trim().match(/^(\d+)\s*([:/])\s*(\d[\d,]*)$/) ?? [];
	const from = Number(at?.replaceAll(",", ""));
	return from > 0
		? { name, from, to: from, ...(sign === "/" && { isOwn: true }) }
		: undefined;
}
/** Letters of an aligned record that were counted so far, and in which columns those stand that are looked for, all from 1. */
export type Counted = {
	letters: number;
	columns: number;
	/** 0 until they are there. */
	from: number;
	to: number;
};
export const NONE: Counted = { letters: 0, columns: 0, from: 0, to: 0 };
/** In which columns these of its letters stand, as far as its next part goes; not further than it has to be read. */
export function columnsOf(
	part: string,
	from: number,
	to: number,
	before = NONE,
): Counted {
	const all = { ...before, columns: before.columns + part.length };
	for (let i = 0; i < part.length && all.letters < to; i++) {
		if (isGap(part[i])) continue;
		all.letters++;
		if (all.letters === from) all.from = before.columns + i + 1;
		if (all.letters >= from) all.to = before.columns + i + 1;
	}
	return all;
}
