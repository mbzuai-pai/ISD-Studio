// References in the text of a message: "@RNA-001" (docs/design/workspace-interaction.md, section 2, "@"). A pick from the list makes
// one, or its whole name where one thing alone has it. From then on its words are what holds it: it is a reference wherever they stand in the text, and none once they are
// changed or gone. So an undo brings it back, and a message that is held or comes back keeps it, with nothing to keep in step.

import { kindInfo, type ShownKind } from "./kinds";

/** What the list offers for what was typed. */
export type Referable = {
	/** What it is, whatever it is called: its reference. */
	id: string;
	kind: ShownKind;
	/** "RNA-001", "Figure-2". */
	name: string;
	/** Positions of it: "35–52". */
	range?: string;
	/** The dataset that a record is in. */
	within?: string;
	/** Something else in the project has this name too: only then the list and the text say what it is in. */
	isShared?: boolean;
};
/** What was picked, with the words that stand for it in the text: "@RNA-001". */
export type Mention = Referable & {
	words: string;
	/** Nobody picked it: it was written, and a longer name can still begin with it, "Sample 1" and "Sample 1 treated". */
	isWritten?: boolean;
};

/** Writing that has no spaces between words. */
const UNSPACED =
	"\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}\\p{Script=Thai}";
/** Before "@" stands nothing that it could be a part of: "name@site.org" speaks of nobody. */
const BEFORE = new RegExp(
	`(^|[\\s([{"'“‘«,;:/，。、；：！？（「『【${UNSPACED}])$`,
	"u",
);
/** Whether a name can begin there. Of a long text only what stands right before it is read. */
const canBegin = (text: string, at: number) =>
	BEFORE.test(text.slice(Math.max(0, at - 2), at));
/** A letter, a digit, or a sign that goes on: "@RNA-0012", "@Figure-2.svg" and "@RNA-001:35–" are something else than what is before that. */
const GOES_ON = /^([\p{L}\p{N}\p{M}_–-]|[.:/](?=[\p{L}\p{N}]))/u;
/** Behind a position these lead to another one: "@RNA-001:35..52", or "…", which a keyboard can make of three points. */
const TO_ANOTHER = /^(\.\.(?!\.)|(\.{3}|[—−…])\d)/;
const IS_UNSPACED = new RegExp(`^[${UNSPACED}]`, "u");
/** Behind these a word in such writing goes on, and does not begin: the name behind a dataset's "/" is one with it. */
const GOES_WITH = new RegExp(`[\\s/${UNSPACED}]$`, "u");
/** Where a name can be over within a word: before another writing, and before what parts a sentence. */
const CAN_END = new RegExp(
	`(?<=[^\\s/${UNSPACED}])(?=[${UNSPACED}])|(?<=\\S)(?=[,;!?()，。、；：！？（）])`,
	"gu",
);
/**
 * All that can be a name in these words, the shortest first: "RNA-001" and "RNA-001的样本", since "HEK293细胞-27" is one as well.
 */
export const endsIn = (words: string) => [
	...[...words.matchAll(CAN_END)].map(({ index }) => words.slice(0, index)),
	words,
];
/** Whether the word that begins with these words is over with them. "@RNA-001" is over before "的", and "@样本" is not before "一". */
const isOver = (words: string, after: string) =>
	(!GOES_ON.test(after) ||
		(IS_UNSPACED.test(after) && !IS_UNSPACED.test(words.slice(-1)))) &&
	!(/:\d+$/.test(words) && TO_ANOTHER.test(after));

/** The stretch behind a name: ":35", ":35-52", ":35..52". */
const STRETCHES = /:\d+(?:(?:[-–]|\.\.)\d+)?/g;
const STRETCH = new RegExp(`^${STRETCHES.source}`);

/** No name that anyone types is longer. */
const LONGEST = 100;

/**
 * The reference that is being typed: where its "@" stands, and what follows it up to the caret. A name can have spaces, "Clone 7 of
 * plate B", so a space does not end it: it ends where nothing has such a name. Behind a reference that stands there nothing is typed.
 */
export function typedAt(
	text: string,
	caret: number,
	picked?: readonly Mention[],
) {
	const from = text.lastIndexOf("@", caret - 1);
	if (caret < 1 || from < 0 || !canBegin(text, from)) return undefined;
	const typed = text.slice(from + 1, caret);
	if (typed.length > LONGEST || /^\s|\n/.test(typed)) return undefined;
	const isThere = mentionsIn(text.slice(0, caret), picked).some(
		(one) => one.from === from && one.to < caret && !one.mention.isWritten,
	);
	return isThere ? undefined : { from, typed };
}

/**
 * Where what was picked stands in the text, in its order. Of two names of which one begins the other the longer counts, and of the
 * same words what was picked last.
 */
export function mentionsIn(text: string, picked: readonly Mention[] = []) {
	const longest = [...picked]
		.reverse()
		.sort((a, b) => b.words.length - a.words.length);
	const found: { from: number; to: number; mention: Mention }[] = [];
	for (let at = text.indexOf("@"); at >= 0; at = text.indexOf("@", at + 1)) {
		const mention = longest.find(
			({ words }) =>
				text.startsWith(words, at) &&
				canBegin(text, at) &&
				isOver(words, text.slice(at + words.length)),
		);
		if (mention)
			found.push({ from: at, to: at + mention.words.length, mention });
	}
	return found;
}

/** Those of what was picked that the text speaks of, each once. */
export const spokenOf = (text: string, picked: readonly Mention[] = []) => [
	...new Set(mentionsIn(text, picked).map(({ mention }) => mention)),
];

/** A stretch as a keyboard writes it. GenBank writes it "35..52", and one position as "35..35". */
const plain = (text: string) =>
	text.replace(/:(\d+)(?:–|\.\.)(\d+)$/, ":$1-$2").replace(/:(\d+)-\1$/, ":$1");
/** Without capitals, and with each accent in its letter: a file may have it as a character of its own. */
const folded = (text: string) => text.normalize("NFC").toLowerCase();
/**
 * What was typed, and what stands behind each "/" in it. A dataset has more names than the one that is shown, "Dataset-2" among
 * them: whoever looks for the names knows which it is, and here only what stands behind it is compared. So a "/" counts only as far
 * as was asked: with an answer for "RNA-013", nobody has said that "RNA-013和set" of "RNA-013和set/RNA-130" is a dataset.
 */
const namesIn = (typed: string, asked: string) => [
	typed,
	...[...typed.matchAll(/\//g)]
		.map(({ index }) => index + 1)
		.filter((to) => asked.startsWith(typed.slice(0, to)))
		.map((to) => typed.slice(to)),
];
/**
 * What this is the whole name of, "RNA-001", "tRNA-controls/RNA-001", "RNA-001:35-52", where one thing alone has it. Whoever types
 * fast leaves out the capitals: they count only where two names differ in nothing else. `asked` is what these were found for.
 */
export function wholeOf(
	typed: string,
	found: readonly Referable[],
	asked = typed,
) {
	type As = (name: string) => string;
	const text = plain(typed);
	const whole = ({ name, range }: Referable) =>
		plain(`${name}${range ? `:${range}` : ""}`);
	const isNamed = (one: Referable, as: As) =>
		(as(whole(one)) === as(text) && !one.isShared) ||
		as(`${one.within}/${whole(one)}`) === as(text);
	const isBehind = (one: Referable, as: As) =>
		namesIn(as(text), as(asked))
			.slice(1)
			.includes(as(whole(one)));
	const ways: As[] = [(name) => name, folded];
	for (const is of [isNamed, isBehind])
		for (const as of ways) {
			const all = found.filter((one) => is(one, as));
			if (all.length > 0) return all.length === 1 ? all[0] : undefined;
		}
}
/**
 * The name that stands behind the "@" at `from`, however it came there, where one thing alone has it: the longest that can be read
 * there, with its spaces.
 */
export function nameAt(
	text: string,
	from: number,
	found: readonly Referable[],
	asked: string,
) {
	const line = `@${lineAt(text, { from })}`;
	for (let end = line.length; end > 1; end--) {
		const words = line.slice(0, end);
		if (/\s$/.test(words) || !isOver(words, text.slice(from + end))) continue;
		const one = wholeOf(words.slice(1), found, asked);
		if (one) return { ...one, words };
	}
}
/**
 * The name that stands there with a stretch behind it, "Clone 7 of plate B:35-52", where the stretch is not of the first word: that
 * one is looked for along with it.
 */
export function stretchedAt(
	text: string,
	from: number,
	found: readonly Referable[],
	asked: string,
) {
	const line = lineAt(text, { from });
	const word = wordEnd(text, from) - from - 1;
	const isIts = (name: string) =>
		namesIn(folded(name), folded(asked)).some((one) =>
			found.some((it) => folded(it.name) === one),
		);
	return [...line.matchAll(STRETCHES)]
		.filter(
			({ 0: { length }, index }) =>
				index + length > word && isIts(line.slice(0, index)),
		)
		.map(({ 0: { length }, index }) => line.slice(0, index + length))
		.at(-1);
}
/** All that a name can have there: "Clone 7 of plate B" and "Clone 7 of plate C" are two, and each begins with "Clone". */
export const lineAt = (text: string, { from }: Pick<Left, "from">) =>
	text.slice(from + 1, from + LONGEST).split(/[\n@]/, 1)[0];
/** What stands behind an "@" and is no reference: a slip, half a name, or one that several things have. */
export type Left = {
	from: number;
	to: number;
	/** Without the "@". */
	name: string;
	/** In writing without spaces nothing tells where a name ends, so nothing can be said of it. */
	isVague: boolean;
};
/** In code an "@" is the code's own. */
const CODE = /```[\s\S]*?(?:```|$)|`[^`\n]+`/g;
/** Where the word ends that stands behind the "@" at `from`. */
export function wordEnd(text: string, from: number) {
	const begins = /^[\p{L}\p{N}]/u.exec(text.slice(from + 1));
	return begins ? goOn(text, from, from + 1 + begins[0].length) : from + 1;
}
/** Where the word that begins behind `from` ends, of which all before `to` is known to belong to it. */
function goOn(text: string, from: number, to: number) {
	for (
		let sign = GOES_ON.exec(text.slice(to));
		sign;
		sign = GOES_ON.exec(text.slice(to))
	) {
		const isNext = IS_UNSPACED.test(sign[0]) && to > from + 1;
		// "@RNA-001的" is a name and a word.
		if (isNext && !GOES_WITH.test(text.slice(to - 1, to))) break;
		to += sign[0].length;
	}
	if (/:\d+$/.test(text.slice(from, to)))
		to += /^\.\.\d+/.exec(text.slice(to))?.[0].length ?? 0;
	return to;
}
/** What stands behind the caret of a word that is mended from its middle. In writing without spaces nobody knows where it ends. */
export function restIn(text: string, from: number, caret: number) {
	// Of a name with spaces it is one word of several.
	const word = Math.max(from, text.lastIndexOf(" ", caret - 1));
	// For whoever only reads it a word ends before the sign in "5'UTR" and in "Probe (1):29-68": from the caret it goes on.
	const rest = text.slice(
		caret,
		Math.max(wordEnd(text, word), goOn(text, word, caret)),
	);
	return [...rest].some((sign) => IS_UNSPACED.test(sign)) ? "" : rest;
}
/** Whether something stands behind the caret that can belong to what was typed: the end of that word, or the next one of a name. */
export function isGoingOn(after: string) {
	// A sign can end a word of a name: "E. coli", "Loop 5' end".
	const [next] = /^[.'’)\]]* ?[^\s@]*/.exec(after) ?? [""];
	return /[\p{L}\p{N}]/u.test(next);
}
/** The end of the name that is picked where it stands behind the caret already: "一" of "样本一" behind "样本", "1)" of "Probe (1)". */
export function endOf({ name }: Referable, typed: string, after: string) {
	const its = name.slice(typed.length);
	// With the stretch behind it, as every rest goes.
	const end = its + (STRETCH.exec(after.slice(its.length))?.[0] ?? "");
	return its !== "" &&
		(IS_UNSPACED.test(its) || isOver(end, after.slice(end.length))) &&
		folded(name).startsWith(folded(typed)) &&
		after.startsWith(end)
		? end
		: "";
}
/**
 * The signs that the picked name ends with, where they stand there: ")" behind the "2" of "@Probe (2)", for "Probe (1)". In
 * "(@Prob)" that one is of the sentence: what it closes was not opened in the name.
 */
export function signsOf({ name }: Referable, typed: string, after: string) {
	const signs = /[^\p{L}\p{N}\s]*$/u.exec(name)?.[0] ?? "";
	const opens = { ")": "(", "]": "[", "}": "{" }[signs[0]] ?? signs[0];
	const isIts = !/[)\]}"'’]/.test(signs[0]) || typed.includes(opens);
	return isIts && after.startsWith(signs) ? signs : "";
}
/**
 * What stands behind the caret of the words that this name goes on with: " 7 of plate B" behind "Clon". One of them can have a slip, but
 * then two more have to be its own: in "@Sampl we treated" nothing goes for "Sample 1 treated".
 */
export function wordsOf(
	{ name }: Referable,
	typed: string,
	after: string,
	others = 1,
) {
	const its = name.split(" ").slice(typed.split(" ").length);
	const there = new RegExp(`^(?: \\S+){${its.length}}`).exec(after)?.[0];
	if (its.length === 0 || !there) return "";
	// The last can have the full stop of the sentence behind it.
	const before = there.slice(0, there.lastIndexOf(" ") + 1);
	const end = before + after.slice(before.length).slice(0, its.at(-1)?.length);
	const stand = end.slice(1).split(" ");
	const [mine, theirs] = [its, stand].map((all) => all.map(folded));
	const same = mine.filter((one, n) => one === theirs[n]);
	// "plaxte" is "plate" with a slip, and "well" is no "dark". Of two numbers, and of two letters, either can be meant.
	const isLike = mine.every(
		(one, n) =>
			one[0] === theirs[n][0] ||
			one.at(-1) === theirs[n].at(-1) ||
			(/^\d/.test(one) && /^\d/.test(theirs[n])) ||
			(one.length === 1 && theirs[n].length === 1),
	);
	const isIts =
		same.length === mine.length ||
		(isLike && mine.length - same.length <= others && same.length > 1);
	return isIts && isOver(end, after.slice(end.length)) ? end : "";
}
/** The word that begins there. */
export function wordAt(text: string, from: number): Left {
	const to = wordEnd(text, from);
	const name = text.slice(from + 1, to);
	return { from, to, name, isVague: IS_UNSPACED.test(name) };
}
/** The first word behind each "@" that is no reference by now. */
export function leftIn(text: string, picked?: readonly Mention[]): Left[] {
	const code = [...text.matchAll(CODE)].map(({ 0: { length }, index }) => [
		index,
		index + length,
	]);
	const there = new Set(mentionsIn(text, picked).map(({ from }) => from));
	return [...text.matchAll(/@(?=[\p{L}\p{N}])/gu)].flatMap(
		({ index: from }) => {
			if (
				there.has(from) ||
				!canBegin(text, from) ||
				code.some(([begins, ends]) => begins < from && from < ends)
			)
				return [];
			const word = wordAt(text, from);
			// No name is so long, and the service would refuse it.
			return word.name.length > LONGEST ? [] : word;
		},
	);
}
/** How far it goes on: "@Clone 7 of" is the beginning of one name, and in "@RNA-00 is" only the first word is. */
export function reachOf(
	text: string,
	left: Left,
	found: readonly Referable[],
	asked: string,
) {
	const line = text.slice(left.from + 1, left.from + LONGEST).split("\n")[0];
	let { to } = left;
	for (const { index } of line.matchAll(/\S(?=\s|$)/g)) {
		const name = line.slice(0, index + 1);
		if (name.length <= left.name.length) continue;
		// Behind a stretch no name goes on.
		if (/:[\d.–-]*$/.test(text.slice(left.from, to))) break;
		if (!found.some((one) => goesOnWith(name, one, asked))) break;
		// The stretch ends before the comma of the sentence.
		const [stretched] = found.some(
			(one) => stretchOf(name, one, asked) !== undefined,
		)
			? (/^.+:\d+(?:(?:[-–]|\.\.)\d*)?/.exec(name) ?? [])
			: [];
		to = left.from + 1 + (stretched ?? name).length;
	}
	return to;
}
/** What this names without the stretch behind it, and that stretch. "RNA-001:35-" has no end yet, and "RNA-001:35" is one position. */
export function stretchIn(name: string) {
	const [, of, from, , to] = /^(.+):(\d+)([-–]|\.\.)?(\d+)?$/.exec(name) ?? [];
	if (!of) return undefined;
	const isOpen = !to && !/\d$/.test(name);
	return { of, from: Number(from), to: Number(to ?? from), isOpen };
}
/** "37C", "10nM", "5x", and the "4" of "@4 °C": how a bench writes "at", and no name. */
const QUANTITY = /^\d+([.,]\d+)?([CFKxX]|[a-zµμ]\p{L}{0,2})?$/u;
export const isQuantity = (name: string) => QUANTITY.test(name);
/** Whether this can only be meant for a name, "RNA-13" and "riboswich-set". Of "@RT" and "@Jonas" nobody knows. */
export const isNameLike = (name: string) => /\d|[_/:-][\p{L}\p{N}]/u.test(name);

/** Whether a name goes on with what was typed after a space. "Figure-2 " is the figure and a space, and no name goes on so. */
export function goesOnWith(
	typed: string,
	{ name, within }: Referable,
	asked = typed,
) {
	const [text, ...behind] = namesIn(folded(typed), folded(asked));
	const its = folded(name);
	return (
		folded(`${within}/${name}`).includes(text) ||
		behind.some((one) => its.startsWith(one)) ||
		[text, ...behind].some((one) => one.startsWith(`${its}:`))
	);
}
const stretchOf = (typed: string, { name }: Referable, asked = typed) =>
	namesIn(folded(typed), folded(asked))
		.find((one) => one.startsWith(`${folded(name)}:`))
		?.slice(folded(name).length);
/** What was typed of a stretch that is not whole yet: ":35-" of "RNA-001:35-", where the list shows the record alone. */
export const halfRange = (typed: string, one: Referable) =>
	one.range ? undefined : stretchOf(typed, one);
/**
 * The end of a reference that somebody changes in its middle, from the caret on: it goes with what is picked instead. Of what else
 * stands behind the caret nothing goes: it is the person's own.
 */
export function restOf(after: string, picked: readonly Mention[]) {
	const rests = picked.flatMap(({ words }) =>
		[...words.slice(1)].map((_, n) => words.slice(n + 1)),
	);
	return rests
		.filter(
			(rest) =>
				after.startsWith(rest) && isOver(rest, after.slice(rest.length)),
		)
		.reduce(
			(longest, rest) => (rest.length > longest.length ? rest : longest),
			"",
		);
}
/** Whether what stands there needs no space before it. */
export const isApart = (after: string) =>
	/^[\s.,;:!?)\]}"'”’»，。、；：！？）」』】]/.test(after) ||
	IS_UNSPACED.test(after);

/** What tells it from another thing of the same name: the dataset of a record, and the kind of what is in none. */
export const apartBy = ({ within, kind }: Referable) =>
	within ?? kindInfo[kind].word;
const named = (one: Referable, isApart?: boolean) =>
	`${isApart ? `${apartBy(one)}/` : ""}${one.name}${one.range ? `:${one.range}` : ""}`;

/** Whether these words are its name, "@RNA-001:35-52", or that behind what it is told apart by, and say nothing else. */
export function isNameOf(words: string, { name, range }: Referable) {
	const written = folded(plain(words.slice(1)));
	const whole = folded(plain(`${name}${range ? `:${range}` : ""}`));
	return (
		words.startsWith("@") &&
		(written === whole || written.endsWith(`/${whole}`))
	);
}

/** What it is called, as its words have it, and not as somebody wrote it in haste: "RNA-002" for "@rna-002". */
export function labelOf({ words, name, within, kind, range }: Mention) {
	const written = folded(plain(words.slice(1)));
	const stretch = range ? `:${range}` : "";
	return (
		[name, `${within}/${name}`, `${kindInfo[kind].word}/${name}`].find(
			(label) => folded(plain(`${label}${stretch}`)) === written,
		) ?? name
	);
}

/**
 * The words for what was picked. Whoever reads the message sees which of two is meant, "@tRNA-controls/RNA-001", and not only whoever
 * asks what is behind it. No two things have the same words in one message.
 */
export function wordsFor(one: Referable, others: readonly Mention[] = []) {
	const words = `@${named(one, one.isShared)}`;
	const isTaken = others.some(
		(other) => other.words === words && other.id !== one.id,
	);
	return isTaken ? `@${named(one, true)}` : words;
}
