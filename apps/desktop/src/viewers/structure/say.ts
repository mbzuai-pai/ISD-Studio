// What is said of a record's bases: the readout line, the selection's summary, and what "Go to" takes
// (docs/design/workspace-interaction.md, section 1).
import type { BaseIn, Site } from "../model/file";
import {
	CLOSING,
	OPENING,
	type Range,
	type StructureElement,
	type StructureElements,
} from "./elements";
import { type Track, valueAt } from "./paint";
import type { RecordFacts } from "./pickKeys";
import {
	countOf,
	has,
	isSame,
	joined,
	type Picked,
	positionsIn,
} from "./selection";

export type Structured = {
	/** "RNA-001" */
	name: string;
	sequence: string;
	elements: StructureElements;
	/** Why its pairs are not known, where there is more to say of it than that nobody has given them: "hairpin.dbn was not read". */
	noPairs?: string;
	/** Files that are still being read, "hairpin.pdb": what they have cannot be asked for yet. */
	coming?: string;
	/** Where it has a 3D model. */
	file?: FileNames;
	/** Said in place of all that the model has for a base: which of its residues the person is on. */
	place?: string;
};
/** What the file of a model calls the bases of a record. */
export type FileNames = {
	/** "116 in the file · not in chain A"; nothing where it has every base by its own number. */
	textOf: (position: number) => string;
	/** For a table: what each copy has for a base, and how far that is from its partner. */
	columnsOf: () => readonly {
		head: string;
		cellOf: (position: number) => string;
	}[];
	/** For "A:116", a residue by its chain and number; none for a text that is not written so. */
	targetOf: (text: string) => Target | { why: string } | undefined;
	/** For "B110", a chain and a number without a colon: only where the record has nothing of this name. */
	meantBy: (text: string) => Target | undefined;
	/** How to write a number that the file has and the record does not. */
	hintFor: (text: string) => string | undefined;
	/** "A:101 is number 101 of the file", where its numbers are others. */
	example?: string;
	/** What is in the file and is not the record, by the names that lead to it: "BNZ", "MG", "chain P". */
	others?: readonly string[];
	/** Several of these as one that is looked at. */
	together?: (all: readonly Site[]) => Site;
};

export const rangeText = ([from, to]: Range) =>
	from === to ? `${from}` : `${from}–${to}`;
/** "34–41 and 53–60" */
export function rangesText(ranges: readonly Range[]): string {
	const all = ranges.map(rangeText);
	if (all.length < 2) return all[0] ?? "";
	return `${all.slice(0, -1).join(", ")} and ${all.at(-1)}`;
}

/** What a base belongs to: a crossing helix before the loop that it lies in. */
export const partAt = (
	elements: StructureElements,
	position: number,
): StructureElement => {
	const { element, pseudoknot } = elements.at(position);
	return pseudoknot ?? element;
};
/** The stem or loop that these bases are, where they are one. */
export const partOf = (
	{ list }: StructureElements,
	ranges: readonly Range[],
): StructureElement | undefined =>
	ranges.length === 0
		? undefined
		: list.find((part) => isSame(joined(part.ranges), ranges));

/** What the keys need to know of it. */
export const factsOf = (of: Structured): RecordFacts => {
	const { sequence, elements } = of;
	return {
		sequence,
		whyUnknown: elements.isKnown ? undefined : unknownText(of),
		partnerOf: (position) => elements.at(position).partner ?? undefined,
		partOf: (position) => {
			const { ranges } = partAt(elements, position);
			return ranges.length > 0 ? ranges : undefined;
		},
	};
};

const STANDARD = ["AU", "CG"];
/** What is special about a pair of these two letters; a letter that says nothing of its base makes nothing special. */
export function pairKind(
	a: string,
	b: string,
): "wobble" | "non-canonical" | undefined {
	const two = [a, b].map((letter) => letter.toUpperCase().replace("T", "U"));
	const pair = two.sort().join("");
	if (!/^[ACGU]{2}$/.test(pair) || STANDARD.includes(pair)) return undefined;
	return pair === "GU" ? "wobble" : "non-canonical";
}
const pairCount = (n: number) => `${n} ${n === 1 ? "pair" : "pairs"}`;
/** To three places; one that would read as zero and is none keeps two of its own. */
export function valueText(value: number): string {
	const near = Math.round(value * 1000) / 1000;
	return `${near || Number(value.toPrecision(2))}`.replace(/-/g, "−");
}

/** "A37 · paired with U57 · Stem 3 · SHAPE 0.42" */
export function baseText(
	{ sequence, elements, file, place }: Structured,
	position: number,
	tracks: readonly Track[] = [],
): string {
	const nameOf = (at: number) => `${sequence[at - 1]}${at}`;
	const { partner, element, pseudoknot } = elements.at(position);
	const kind =
		partner && pairKind(sequence[position - 1], sequence[partner - 1]);
	return [
		nameOf(position),
		partner
			? ["paired with", nameOf(partner), kind && `(${kind})`]
					.filter(Boolean)
					.join(" ")
			: // In a loop it is that.
				elements.isKnown && element.kind === "unpaired" && "unpaired",
		pseudoknot?.name,
		// A record without a pair is one part of that name.
		element.kind !== "unpaired" && element.name,
		...tracks.map((track) => {
			const value = valueAt(track, position);
			return `${track.name} ${value === undefined ? "not measured" : valueText(value)}`;
		}),
		place ?? file?.textOf(position),
	]
		.filter(Boolean)
		.join(" · ");
}
/** "Hairpin loop 2 · 42–52 · 11 nt" */
export const partText = ({ name, ranges, ...part }: StructureElement) =>
	[
		name,
		rangesText(ranges),
		"pairs" in part ? pairCount(part.pairs.length) : `${countOf(ranges)} nt`,
	]
		.filter(Boolean)
		.join(" · ");
/** The cursor on a whole run: "RNA-001:35–52 · 18 nt" */
export function cursorText(
	of: Structured,
	cursor: Range,
	tracks?: readonly Track[],
): string {
	const [from, to] = cursor;
	if (from === to) return baseText(of, from, tracks);
	const part = partOf(of.elements, [cursor]);
	return [
		`${of.name}:${rangeText(cursor)}`,
		`${to - from + 1} nt`,
		part?.name,
		of.place,
	]
		.filter(Boolean)
		.join(" · ");
}

/** "Stem 3 of RNA-001: 34–41 and 53–60, 8 pairs" */
export function selectionText(
	{ name, sequence, elements }: Structured,
	ranges: readonly Range[],
): string {
	const nt = countOf(ranges);
	const part = partOf(elements, ranges);
	if (part) {
		const size = "pairs" in part ? pairCount(part.pairs.length) : `${nt} nt`;
		return `${part.name} of ${name}: ${rangesText(ranges)}, ${size}`;
	}
	if (nt === 1)
		return `${sequence[ranges[0][0] - 1]}${ranges[0][0]} of ${name}`;
	return ranges.length === 1
		? `${nt} nt of ${name} (${rangeText(ranges[0])})`
		: `${nt} nt of ${name}: ${rangesText(ranges)}`;
}

/** Of those of these bases that were measured; none where none of them was. */
export function meanOf(
	ranges: readonly Range[],
	track: Track,
): { mean?: number; missing: number } {
	let [sum, many, missing] = [0, 0, 0];
	for (const [from, to] of ranges)
		for (let at = from; at <= to; at++) {
			const value = valueAt(track, at);
			if (value === undefined) missing++;
			else {
				sum += value;
				many++;
			}
		}
	return { mean: many > 0 ? sum / many : undefined, missing };
}
/** "mean SHAPE 0.12, 2 not measured": of several bases, of those of them that were measured. */
export function meanText(
	ranges: readonly Range[],
	track: Track | undefined,
): string {
	if (!track || countOf(ranges) < 2) return "";
	const { mean, missing } = meanOf(ranges, track);
	if (mean === undefined) return `${track.name} not measured`;
	return `mean ${track.name} ${valueText(mean)}${missing > 0 ? `, ${missing} not measured` : ""}`;
}

/** The selected bases as a table for a spreadsheet: a line for each, its fields apart by tabs. */
export function tableOf(
	{ sequence, elements, file }: Structured,
	ranges: readonly Range[],
	tracks: readonly Track[],
): string {
	const columns = file?.columnsOf() ?? [];
	// A name is one field on one line.
	const field = (text: string) => text.replace(/\s+/g, " ");
	return [
		[
			"Position",
			"Base",
			...(elements.isKnown ? ["Paired with", "Part"] : []),
			...tracks.map(({ name }) => name),
			...columns.map(({ head }) => head),
		],
		...positionsIn(ranges).map((at) => [
			`${at}`,
			sequence[at - 1],
			...(elements.isKnown
				? [`${elements.at(at).partner ?? ""}`, partAt(elements, at).name]
				: []),
			// Twelve digits are more than any instrument has, and without the noise of a sum.
			...tracks.map((track) => {
				const value = valueAt(track, at);
				return value === undefined ? "" : `${Number(value.toPrecision(12))}`;
			}),
			...columns.map(({ cellOf }) => cellOf(at)),
		]),
	]
		.map((fields) => fields.map(field).join("\t"))
		.join("\n");
}

/** "Stem 3", "20 and 22", "57 nt": for a button. */
export function shortText({ elements }: Structured, ranges: readonly Range[]) {
	const part = partOf(elements, ranges);
	if (part) return part.name;
	return ranges.length < 3 ? rangesText(ranges) : `${countOf(ranges)} nt`;
}

/** Behind what is told of a base that is all that is selected. */
export const ALONE = " · selected";

/** What a screen reader says when something has changed: where the cursor is, or what is selected and what of it is new. */
export function changeText(
	of: Structured,
	was: Picked,
	now: Picked,
	tracks?: readonly Track[],
): string {
	const [at, end] = now.cursor;
	if (isSame(now.ranges, was.ranges)) {
		// With a step to the next base nobody wants to hear all this at every end of a stem.
		const part = partAt(of.elements, at);
		const isNew =
			at === end &&
			Math.abs(at - was.cursor[0]) > 1 &&
			part !== partAt(of.elements, was.cursor[0]);
		return [
			cursorText(of, now.cursor, tracks),
			at === end && has(now.ranges, at) && "selected",
			isNew && part.ranges.length > 0 && partText(part),
		]
			.filter(Boolean)
			.join(" · ");
	}
	if (now.ranges.length === 0) return "Selection cleared";
	const summary = selectionText(of, now.ranges);
	if (at !== end || partOf(of.elements, now.ranges)) return summary;
	const isIn = has(now.ranges, at);
	const isOne = countOf(now.ranges) - countOf(was.ranges) === (isIn ? 1 : -1);
	const what =
		was.ranges.length > 0 && isOne && isIn !== has(was.ranges, at)
			? isIn
				? " added"
				: " taken out"
			: "";
	if (!what && was.cursor[0] === at) return summary;
	// Alone it is told as a base is where the cursor comes to it; and so is one that the person has gone on to at once.
	if (!what && (!isIn || countOf(now.ranges) === 1))
		return `${cursorText(of, now.cursor, tracks)}${isIn ? ALONE : `. ${summary}`}`;
	return `${of.sequence[at - 1]}${at}${what}. ${summary}`;
}

/** What a step back or on leads to: the cursor goes with it, and is on a base that has nothing to do with what has changed. */
export function stepText(of: Structured, was: Picked, now: Picked): string {
	const [at] = now.cursor;
	const isThere = at === was.cursor[0];
	return [
		now.ranges.length > 0 ? selectionText(of, now.ranges) : "Selection cleared",
		!isThere && `The cursor is on ${of.sequence[at - 1]}${at}`,
	]
		.filter(Boolean)
		.join(". ");
}

/** Why nothing is said of pairs. */
export const unknownText = ({ noPairs }: Structured) =>
	noPairs ?? "No secondary structure is known";
/** "21 base pairs in 3 stems and 1 pseudoknot" */
export function pairsText(of: Structured): string {
	const { elements } = of;
	if (!elements.isKnown) return unknownText(of);
	const count = (n: number, what: string) =>
		`${n} ${what}${n === 1 ? "" : "s"}`;
	const pairs = elements.nested.length + elements.crossing.length;
	if (pairs === 0) return "No base pairs";
	const helices = (["stem", "pseudoknot"] as const).flatMap((kind) => {
		const all = elements.list.filter((element) => element.kind === kind);
		return all.length > 0 ? [count(all.length, kind)] : [];
	});
	return `${count(pairs, "base pair")} in ${helices.join(" and ")}`;
}
/** What the drawing shows, for who cannot see it. */
export const structureText = (of: Structured) =>
	`Secondary structure of ${of.name}: ${of.sequence.length} nt, ${pairsText(of)}`;

/**
 * What is selected with its pairs, in dot-bracket form, under a line that says where it stands. Several runs are one record, joined by
 * the `&` that RNA programs have between strands: alone, a strand of a stem is not balanced. Pairs that cross have signs of their own
 * kind. A base whose partner is not selected is unpaired here; the first line says how many there are, and so does `cut`.
 */
export function dotBracketOf(
	{ name, sequence, elements }: Structured,
	ranges: readonly Range[],
): { text: string; cut: number } {
	const signs = new Map<number, string>();
	const isIn = new Set(positionsIn(ranges));
	const kinds: (readonly [number, number])[][] = Array.from(OPENING, () => []);
	for (const [i, j] of [...elements.nested, ...elements.crossing]) {
		if (!isIn.has(i) || !isIn.has(j)) continue;
		const kind = kinds.findIndex((has) =>
			has.every(([p, q]) => (p < i === i < q) === (p < j === j < q)),
		);
		if (kind < 0) continue;
		kinds[kind].push([i, j]);
		signs.set(i, OPENING[kind]);
		signs.set(j, CLOSING[kind]);
	}
	const cut = [...isIn].filter(
		(at) => elements.at(at).partner && !signs.has(at),
	).length;
	const strands = (signOf: (position: number) => string) =>
		ranges.map((range) => positionsIn([range]).map(signOf).join("")).join("&");
	const note = ` ${cut} of these bases ${cut === 1 ? "is" : "are"} paired with others`;
	const text = [
		`>${name}/${ranges.map(([from, to]) => `${from}-${to}`).join(",")}${cut > 0 ? note : ""}`,
		strands((at) => sequence[at - 1]),
		strands((at) => signs.get(at) ?? "."),
	].join("\n");
	return { text, cut };
}

/** With a capital, as a sentence begins. */
export const begun = (text: string) =>
	text.charAt(0).toUpperCase() + text.slice(1);

/** "Stem 1, Stem 2, Stem 3 and 4 more" */
const choiceOf = (names: readonly string[]) =>
	names.length < 2
		? (names[0] ?? "")
		: names.length > 4
			? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more`
			: `${names.slice(0, -1).join(", ")} or ${names.at(-1)}`;
export type Target = {
	cursor: Range;
	ranges: readonly Range[];
	/** In this chain of the model, where a residue was asked for by its own number. */
	chain?: string;
	/** Two bases in two copies, to measure from one to the other. */
	spots?: readonly BaseIn[];
	/** Something of the file that is not the record: alone, or beside the ranges. */
	site?: Site;
};
/** What a view is asked to bring into sight. */
export type Sought = {
	ranges: readonly Range[];
	chain?: string;
	/** Asked for again: what is in sight already comes closer. */
	isAgain?: boolean;
	/** And from where all of it is seen already on to the next copy. */
	isNext?: boolean;
	/** What is not the record comes to the middle. */
	site?: Site;
};
const tokensOf = (text: string) =>
	text.toLowerCase().match(/\p{L}+|\d+/gu) ?? [];
/**
 * "hairpin 2", "h2" and "Hairpin loop 2" are the same: each word begins one of the name, in order, and the number is the number. A
 * multiloop is a loop too.
 */
const isCalled = (name: string, wanted: readonly string[]) => {
	let from = 0;
	const own = tokensOf(name);
	return wanted.every((token) => {
		const at = own.findIndex(
			(word, i) =>
				i >= from &&
				(/\d/.test(token)
					? word === token
					: word.startsWith(token) ||
						(token === "loop" && word.endsWith(token))),
		);
		from = at + 1;
		return at >= 0;
	});
};
/** "10–20": a range to show how one is written, of bases that are there. */
export const rangeIn = (sequence: string) => {
	const { length } = sequence;
	return length >= 20 ? "10–20" : length >= 8 ? "3–8" : `1–${length}`;
};
/**
 * "10" and "C10" are a position; "10-20" and "Stem 3" are selected, and so are several of them with commas between. Else the reason why
 * it is none, in words.
 */
export function targetOf(
	text: string,
	of: Structured,
): Target | { why: string } {
	const items = text.split(/[,;+]|\band\b/i).filter((item) => item.trim());
	if (items.length < 2) return oneTarget(items[0] ?? text, of);
	const targets = items.map((item) => oneTarget(item, of));
	const ranges: Range[] = [];
	for (const [i, target] of targets.entries()) {
		if ("why" in target) return { why: `${items[i].trim()}: ${target.why}` };
		ranges.push(...target.ranges);
	}
	const all = targets as Target[];
	const chains = [...new Set(all.flatMap(({ chain }) => chain ?? []))];
	const spots = all.flatMap(({ chain, ranges: [[from, to] = [0, 1]] }) =>
		chain !== undefined && from === to ? [{ chain, position: from }] : [],
	);
	// "A:145, B:120": from the one to the other.
	if (chains.length === 2 && all.length === 2 && spots.length === 2)
		return { cursor: all[0].cursor, ranges: joined(ranges), spots };
	// What is selected is selected in every copy: a list of two chains would not mean what it says.
	if (chains.length > 1)
		return {
			why: `These are in chains ${chains.slice(0, -1).join(", ")} and ${chains.at(-1)}: go to one chain at a time`,
		};
	const sites = all.flatMap(({ site }) => site ?? []);
	return {
		// With "BNZ, 24" the person is on 24.
		cursor: (all.find(({ site }) => !site) ?? all[0]).cursor,
		ranges: joined(ranges),
		...(chains.length > 0 && { chain: chains[0] }),
		...(sites.length > 0 && { site: of.file?.together?.(sites) ?? sites[0] }),
	};
}
function oneTarget(text: string, of: Structured): Target | { why: string } {
	const { sequence, elements, file, coming } = of;
	const inFile = file?.targetOf(text);
	if (inFile) return inFile;
	// "Stem 3 in chain B" is looked at there.
	const [, what, id] = /^(.+?)\s+in\s+(chain\s+\S+)\s*$/i.exec(text) ?? [];
	const there = id && file?.targetOf(id);
	if (there) {
		if ("why" in there) return there;
		const target = oneTarget(what, of);
		if ("why" in target) return target;
		const where = there.site?.text ?? `chain ${there.chain}`;
		if (target.site)
			return {
				why: `${begun(where)} has no ${what.trim()}: there is ${target.site.place}`,
			};
		if (there.site)
			return {
				why: `${begun(where)} is not ${of.name}, and has no ${what.trim()}`,
			};
		return { ...target, chain: there.chain };
	}
	const last = sequence.length;
	const [, end, isPart] = /^\s*([35])\s*['′’]\s*(end)?\s*$/i.exec(text) ?? [];
	// The unpaired bases there have this name, where there are some.
	const named =
		isPart && elements.list.find(({ name }) => name === `${end}′ end`);
	if (named) return { cursor: named.ranges[0], ranges: named.ranges };
	if (end) {
		const at = end === "5" ? 1 : last;
		return { cursor: [at, at], ranges: [[at, at]] };
	}
	const numbers =
		/^\s*([a-z])?(\d+)\s*(?:(?:[-–—]|\.\.|to\b)\s*([a-z])?(\d+)\s*)?$/i.exec(
			text,
		);
	/** As the readout writes this base. */
	const isBase = (letter: string | undefined, at: number) =>
		letter?.toUpperCase() === sequence[at - 1]?.toUpperCase();
	// "S3" is Stem 3, but where the third base is an S.
	const isName =
		numbers?.[1] &&
		!/[acgutn]/i.test(numbers[1]) &&
		!numbers[4] &&
		!isBase(numbers[1], Number(numbers[2]));
	if (numbers && !isName) {
		const ends = [numbers.slice(1, 3), numbers.slice(3, 5)]
			.filter(([, number]) => number)
			.map(([letter, number]) => ({ letter, at: Number(number) }));
		const [a, b = a] = ends.map(({ at }) => at);
		if (Math.min(a, b) < 1 || Math.max(a, b) > last)
			return (
				file?.meantBy(text) ?? {
					why: [
						`Positions run from 1 to ${last}`,
						file?.hintFor(`${a < 1 || a > last ? a : b}`),
					]
						.filter(Boolean)
						.join(". "),
				}
			);
		// "C30", as the readout writes a base: another letter there is another base than the person has in mind.
		for (const { letter, at } of ends)
			if (letter && !isBase(letter, at))
				return {
					why: `Position ${at} is ${sequence[at - 1]}, not ${letter.toUpperCase()}`,
				};
		const range: Range = [Math.min(a, b), Math.max(a, b)];
		return { cursor: range, ranges: [range] };
	}
	const wanted = tokensOf(text);
	const parts = elements.list.filter((part) => part.ranges.length > 0);
	const like = wanted.length
		? parts.filter((part) => isCalled(part.name, wanted))
		: [];
	const exact = like.filter(
		(part) => tokensOf(part.name).join(" ") === wanted.join(" "),
	);
	const found = exact.length > 0 ? exact : like;
	if (found.length === 1) {
		const [[first]] = found[0].ranges;
		return { cursor: [first, first], ranges: found[0].ranges };
	}
	const meant = found.length === 0 && file?.meantBy(text);
	if (meant) return meant;
	const names = [
		...parts.slice(0, 1).map((part) => part.name),
		...(file?.others ?? []),
	];
	if (coming && found.length === 0)
		return {
			why: `Nothing here has that name yet: ${coming} is still being read`,
		};
	return {
		why:
			found.length > 1
				? `Which one? ${choiceOf(found.map((part) => part.name))}`
				: // Whoever is told what is wrong has no need of a list of what there is.
					(file?.hintFor(text) ??
					`Nothing here has that name. It takes a position${names.length > 0 ? `, a range such as ${rangeIn(sequence)}, or a name such as ${choiceOf(names)}` : ` or a range such as ${rangeIn(sequence)}`}`),
	};
}
