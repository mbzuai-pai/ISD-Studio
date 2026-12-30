// Reads the names of things and the places in a sequence out of the agent's words, for `citing.ts`. What the agent writes is a
// sentence: "the figure I made", "an RNA 3D model" and "positions 35 and 52" have parts that look like those of a name or a place.
// So nothing is taken for another name unless it can be nothing else. Where it is not certain the words stay as they are, and the
// name that Studio knows stands behind them.

// These are written without spaces: what stands beside them is a word of its own.
const CJK = String.raw`\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}`;
const LETTER = String.raw`(?:(?![${CJK}])\p{L})`;
/** The same length, with one hyphen for every dash and the ordinary form of wide signs: only to compare. */
export const plain = (text: string) =>
	text
		.replace(/[！-～]/g, (sign) =>
			String.fromCharCode(sign.charCodeAt(0) - 0xfee0),
		)
		.replace(/[\u2010-\u2015\u2212]/g, "-");

/** A word or a number of a name. `varies`: it tells one of a series from the next, as "002", the "B" of "Sample-B" and a strand do. */
export type Part = {
	from: number;
	to: number;
	text: string;
	varies?: "id" | "strand";
};
const PARTS = new RegExp(
	String.raw`\(\s?[-+]\s?\)|(?<=[\p{L}\p{Nd}]):?[-+](?=\s|$)|\p{Nd}+|[${CJK}]+|(?:(?![${CJK}])[\p{L}\p{M}])+`,
	"gu",
);
/** "chrX" is made as "chr1" is; the "miR" of "miR-21" is a word. */
const ENDS_IN_ONE = /^[\p{L}\p{M}]*\p{Ll}(?=\p{Lu}$)/u;
export function partsOf(text: string): Part[] {
	const all: Part[] = [];
	const add = (found: string, from: number, varies?: Part["varies"]) =>
		all.push({
			from,
			to: from + found.length,
			text: found
				.normalize("NFKC")
				.toLowerCase()
				.replace(/^0+(?=.)/, ""),
			varies,
		});
	for (const { 0: found, index } of text.matchAll(PARTS)) {
		const to = index + found.length;
		if (/[-+]/.test(found))
			all.push({
				from: index,
				to,
				text: found.includes("+") ? "+" : "-",
				varies: "strand",
			});
		else if (/^\p{Nd}/u.test(found)) add(found, index, "id");
		else {
			const first = /^-\p{Nd}/u.test(text.slice(to, to + 2))
				? ""
				: (ENDS_IN_ONE.exec(found)?.[0] ?? "");
			if (first) add(first, index);
			const last = found.slice(first.length);
			// "Sample A" and "7b", and no "a" of a sentence.
			const isAlone =
				last.length === 1 &&
				(/\p{Lu}/u.test(last) ||
					/[\p{L}\p{N}_.:-]/u.test(text[index - 1] ?? " "));
			add(last, index + first.length, isAlone ? "id" : undefined);
		}
	}
	return all;
}

const bare = (words: string) =>
	partsOf(words)
		.map(({ text }) => text)
		.join(" ");
/** All that the words say is a part of the name. */
export const holds = (name: string, words: string) =>
	` ${bare(name)} `.includes(` ${bare(words)} `) &&
	(words.match(/[%\p{S}]/gu) ?? []).every((sign) => name.includes(sign));

/** Words that only say what kind of thing a name is of. */
const KINDS =
	/(?<![\p{L}\p{N}])(?:the|this|records?|sequences?|datasets?|figures?|experiments?|artifacts?)(?![\p{L}\p{N}])/giu;
export const saysMore = (words: string) =>
	/[\p{L}\p{N}]/u.test(words.replace(KINDS, ""));

/** The words go on right behind it, so that it is a part of a longer one. */
export const GOES_ON = new RegExp(
	String.raw`^(?:${LETTER}|[\p{N}\p{M}_]|[-.:/]+(?=${LETTER}|\p{N})|,(?=\d{3}))+`,
	"u",
);
export const IN_A_WORD = new RegExp(
	String.raw`(?:${LETTER}|[\p{N}\p{M}_.-])$`,
	"u",
);
/** What a number measures is behind it, or a time: "18 nt", "1.5 Å", "4-way", "3 days", "3 May". */
const MEASURES = new RegExp(
	String.raw`^(?:[.,]\d+)?(?:-${LETTER}|\s?[%°Å]|\s?(?:nt|bp|kb|min|m[lL]|[pnµμm]M|[nµμmk]g|[nµμmc]m|days|weeks|months|(?:Jan|Feb|Mar|Apr|May|June?|July?|Aug|Sept?|Oct|Nov|Dec)\p{Ll}*)(?!\p{L}))`,
	"u",
);
/** What a number counts: "4 helices", "1 of 47". But "Experiment 4 results" is said as well. */
const COUNTS =
	/^\s?(?:\(?of \d+|h|day|week|month|(?<=\s)(?!(?:shows|gives|has|was)\b)\p{Ll}{2,}s)(?!\p{L})/u;
const isCount = (after: string) => MEASURES.test(after) || COUNTS.test(after);
/** "Figures 3 and 4", "Sample A or B", "35 and 52": another of them follows. */
const LISTS = new RegExp(
	String.raw`^\s?(and|or|&|to|through|pair(?:s|ed)? with|[,/-])\s?(?:[ACGTUN]?\p{Nd}+|\p{Lu}(?!${LETTER}|\p{N}))`,
	"u",
);
export function isOfMany(rest: string) {
	const [item, join] = LISTS.exec(rest) ?? [];
	if (item === undefined) return false;
	const after = rest.slice(item.length);
	// "RNA-013, 72 nt" and "RNA-013, E. coli" say more of the one.
	const isMore =
		isCount(after) || (/\p{Lu}$/u.test(item) && /^[.-]/.test(after));
	return join !== "," || !isMore;
}

const OWN_KIND = /^(?:figure|experiment|dataset|artifact|table)$/;
/** "Fig. 2" and "Exp 4" are Studio's own names in short. Nobody writes the "The" of "The 47" for Thermus. */
const isShortFor = (one: string, its: string) =>
	one.length > 2 && OWN_KIND.test(its) && its.startsWith(one);
/** Between the parts of a name; "figure (2 panels)" has none. */
const JOINS = /^[\s.#_'’′-]{0,3}$/;
const LETTER_BEHIND = new RegExp(`^${LETTER}`, "u");
const PANEL_BEHIND = new RegExp(String.raw`^\p{L}(?!${LETTER}|\p{N})`, "u");
/**
 * The number or letter that the words end with is that of a name, and none of a sentence: "RNA 3D", "RNA 5′", "RNA 4-way junction",
 * "the figure I made" and "RNA G-quadruplex" have none. "Figure 3a" has.
 */
function isOfName(
	text: string,
	words: readonly Part[],
	its: readonly Part[],
): boolean {
	const one = words[words.length - 1];
	const other = its[words.length - 1];
	if (one.varies !== "id") return true;
	const after = text.slice(one.to, one.to + 40);
	const before = words[words.length - 2];
	const isApart = before && /\s/.test(text.slice(before.to, one.from));
	if (/^\p{Nd}/u.test(one.text)) {
		const isPanel =
			PANEL_BEHIND.test(after) &&
			(/^(?:figure|table)$/.test(its[words.length - 2]?.text) ||
				(!isApart && /^\p{Ll}/u.test(after)));
		if (LETTER_BEHIND.test(after) && !isPanel) return false;
		if (/^['’′″](?!s\b)/.test(after)) return false;
		// "The experiment 2024-05-01", "experiment 2024".
		if (isApart && one.text !== other.text && /^(?:19|20)\d\d$/.test(one.text))
			return false;
	} else if (
		isApart &&
		one.text !== other.text &&
		(one.text === "i" || !/^\p{L}/u.test(other.text))
	)
		return false;
	// Its own number is no count, and "Experiment 5 results" is a name where "the experiment 5 plates were from" is none.
	const isSaid =
		one.text === other.text ||
		(before &&
			OWN_KIND.test(its[words.length - 2].text) &&
			/^\p{Lu}/u.test(text.slice(before.from)));
	return !isApart || !(isSaid ? MEASURES.test(after) : isCount(after));
}
/** How the words from `at` on stand to the beginning of a name; undefined where they are not made as it is. */
export function against(
	text: string,
	parts: readonly Part[],
	at: number,
	name: string,
	its: readonly Part[],
) {
	let n = 0;
	for (; n < its.length && at + n < parts.length; n++) {
		const [one, other] = [parts[at + n], its[n]];
		if (one.varies !== other.varies) break;
		if (
			!one.varies &&
			one.text !== other.text &&
			!isShortFor(one.text, other.text)
		)
			break;
		if (n === 0) continue;
		const join = text.slice(parts[at + n - 1].to, one.from);
		if (join !== name.slice(its[n - 1].to, other.from) && !JOINS.test(join))
			break;
	}
	while (n > 0 && !isOfName(text, parts.slice(at, at + n), its)) n--;
	const words = parts.slice(at, at + n);
	const isIts = (one: Part, n: number) => one.text === its[n].text;
	const isSame = words.every((one, n) => !one.varies || isIts(one, n));
	const hasWord = words.some(
		(one, n) => /\p{L}/u.test(one.text) && (!one.varies || isIts(one, n)),
	);
	const isWhole = n === its.length;
	return (hasWord && n > 1 && words.some(({ varies }) => varies)) ||
		(isWhole && isSame && n > 0)
		? { at, n, isSame, isWhole, hasWord }
		: undefined;
}

const NUMBER = String.raw`\d{1,3}(?:,\d{3})+|\d+`;
/** "35", "35-52", "1,035 to 1,052 nt", "G3·C21", and neither "3D" nor "5′". */
const PLACE = String.raw`([ACGTUN]?)(${NUMBER})(?:\s?(?:[-·:=]|\.\.|to|through)\s?([ACGTUN]?)(${NUMBER})(\s?nt\b)?)?(?!${LETTER}|[\p{N}'’′]|[-.,:]\p{N})`;
/** Before a place, so that it is no count. */
const POSITION =
	"(?:positions?|nucleotides?|residues?|bases?|nt|(?:base )?pair) ";
const BEHIND_NAME = new RegExp(
	String.raw`^(\s?[:(,[]?\s?(?:at |from )?(?:${POSITION})?)${PLACE}`,
	"iu",
);
const ANY_PLACE = new RegExp(
	String.raw`(?<!${LETTER}|[\p{N}.,])${PLACE}`,
	"giu",
);
const NAMES_POSITION = new RegExp(`${POSITION}$`, "i");

export type Place = {
	from: number;
	end: number;
	/** It is the one that the chip has; otherwise it is certainly another. */
	isIts: boolean;
};
/** Of a base pair, as far as they are known. */
export type Bases = readonly [string, string] | readonly [];
type Read = Place & {
	/** It has a beginning and an end. */
	isStretch: boolean;
	hasBases: boolean;
	/** "10-20 nt" is as much a length, and "2-3 stems" are a number. */
	hasUnit: boolean;
	/** It lies inside the one that the chip has: "the loop at positions 40-47". */
	isInside: boolean;
};
function read(
	found: RegExpExecArray | RegExpMatchArray,
	at: number,
	range: string,
	bases?: Bases,
): Read | undefined {
	const [one, from, other, to, unit] = found.slice(at);
	const isBase = (letter: string) => /^[ACGTUN]$/.test(letter);
	const numberOf = (text: string) => Number(text.replaceAll(",", ""));
	const [first, last = first] = (
		range.replaceAll(",", "").match(/\d+/g) ?? []
	).map(Number);
	const a = numberOf(from);
	const b = to ? numberOf(to) : a;
	const start = found.index ?? 0;
	const isStretch = to !== undefined;
	const hasBases = isBase(one) && (!isStretch || isBase(other));
	// The chip has the bases of a pair, and neither one position of it nor those of a region.
	if (bases ? !isStretch : one !== "") return undefined;
	const isTurned = bases !== undefined && a === last && b === first;
	const said = isTurned ? [other, one] : [one, other];
	return {
		from: start,
		end: start + found[0].length,
		isStretch,
		hasBases,
		hasUnit:
			unit !== undefined ||
			isCount(found.input?.slice(start + found[0].length) ?? ""),
		isInside: !bases && a > first && b < last,
		isIts:
			((a === first && b === last) || isTurned) &&
			// "A3-U21" is not the pair G3·C21.
			!(hasBases && bases?.some((base, n) => base !== said[n])),
	};
}
/** The place that is said right behind a name: ":35-52", " (35-52)", ", positions 35 to 52", " pair 3·21". */
export function placeBehind(
	text: string,
	range: string,
	bases?: Bases,
): Place | undefined {
	const found = BEHIND_NAME.exec(text);
	const place = found && read(found, 2, range, bases);
	if (!place) return undefined;
	const lead = found[1];
	const rest = text.slice(place.end);
	const isInBrackets = /[([]/.test(lead);
	const isSaid =
		place.hasBases || lead.endsWith(":") || NAMES_POSITION.test(lead);
	// "RNA-012 3 times", "RNA-012: 18 nt" and "RNA-012, 5-7 pairs" have none.
	const isCertain = place.isIts
		? isSaid || place.isStretch || rest === ""
		: !isOfMany(rest) &&
			!(place.isInside && !/[:([]/.test(lead)) &&
			(isSaid ||
				(place.isStretch &&
					!place.hasUnit &&
					// "[2-4]" may well be a citation.
					(rest === "" || /[:(]/.test(lead))));
	if (!isCertain) return undefined;
	if (!isInBrackets) return place;
	if (/^[)\]]/.test(rest)) return { ...place, end: place.end + 1 };
	// "(35-52, stem 3)" says more, and stays as it is.
	const closes = /^[,;][^()[\]]*[)\]]/.exec(rest)?.[0];
	return closes && !place.isIts
		? { ...place, end: place.end + closes.length }
		: undefined;
}
/** The place that is said without a name, or before it: "nucleotides 35-52 of RNA-012". */
export function placeIn(
	text: string,
	range: string,
	bases?: Bases,
	isBeforeName = false,
): Place | undefined {
	const said = [...text.matchAll(ANY_PLACE)]
		.flatMap((found) => read(found, 1, range, bases) ?? [])
		.filter((place) => {
			const before = text.slice(0, place.from);
			const rest = text.slice(place.end);
			if (isBeforeName && !/^\s(?:of|in|on)\s(?:the\s)?$/.test(rest))
				return false;
			const isAll = before.trim() === "" && rest.trim() === "";
			const isSaid =
				NAMES_POSITION.test(before) ||
				(bases && (place.hasBases || /^\s(?:base )?pair\b/i.test(rest)));
			if (place.isIts) return isSaid || place.isStretch || isAll;
			return (
				!isOfMany(rest) &&
				!/\d\s?(?:and|or|&|,)\s?$/.test(before) &&
				!place.isInside &&
				(isSaid ||
					(place.isStretch && !place.hasUnit && (isBeforeName || isAll)))
			);
		});
	return said.find(({ isIts }) => isIts) ?? said[0];
}
