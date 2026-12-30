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
/** A letter, a digit, or a sign that goes on: "@RNA-0012", "@Figure-2.svg" and "@RNA-001:35–" are something else than what is before that. */
const GOES_ON = /^([\p{L}\p{N}\p{M}_–-]|[.:/](?=[\p{L}\p{N}]))/u;
/** Behind a position these lead to another one: "@RNA-001:35..52", or "…", which a keyboard can make of three points. */
const TO_ANOTHER = /^(\.\.(?!\.)|(\.{3}|[—−…])\d)/;
const IS_UNSPACED = new RegExp(`^[${UNSPACED}]`, "u");
/** Whether the word that begins with these words is over with them. "@RNA-001" is over before "的", and "@样本" is not before "一". */
const isOver = (words: string, after: string) =>
	(!GOES_ON.test(after) ||
		(IS_UNSPACED.test(after) && !IS_UNSPACED.test(words.slice(-1)))) &&
	!(/:\d+$/.test(words) && TO_ANOTHER.test(after));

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
	if (caret < 1 || from < 0 || !BEFORE.test(text.slice(0, from)))
		return undefined;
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
				BEFORE.test(text.slice(0, at)) &&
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

/** A stretch as a keyboard writes it. GenBank writes it "35..52". */
const plain = (text: string) =>
	text.replace(/:(\d+)(?:–|\.\.)(\d+)$/, ":$1-$2");
<<<<<<< origin/main
=======
/** Without capitals, and with each accent in its letter: a file may have it as a character of its own. */
const folded = (text: string) => text.normalize("NFC").toLowerCase();
/**
 * What was typed, and what stands behind each "/" in it. A dataset has more names than the one that is shown, "Dataset-2" among
 * them: whoever looks for the names knows which it is, and here only what stands behind it is compared.
 */
const namesIn = (typed: string) => [
	typed,
	...[...typed.matchAll(/\//g)].map(({ index }) => typed.slice(index + 1)),
];
>>>>>>> 93b63ef216ccdb0a2df269357e820b505a03b378
/**
 * What this is the whole name of, "RNA-001", "tRNA-controls/RNA-001", "RNA-001:35-52", where one thing alone has it. Whoever types
 * fast leaves out the capitals: they count only where two names differ in nothing else.
 */
export function wholeOf(typed: string, found: readonly Referable[]) {
<<<<<<< origin/main
	const text = plain(typed);
	const having = (as: (name: string) => string) =>
		found.filter(({ name, range, within, isShared }) => {
			const whole = plain(`${name}${range ? `:${range}` : ""}`);
			return (
				(as(whole) === as(text) && !isShared) ||
				as(`${within}/${whole}`) === as(text)
			);
		});
	const exact = having((name) => name);
	const all = exact.length > 0 ? exact : having((name) => name.toLowerCase());
	return all.length === 1 ? all[0] : undefined;
}
/** Whether a name goes on with what was typed after a space. "Figure-2 " is the figure and a space, and no name goes on so. */
export function goesOnWith(typed: string, { name, within }: Referable) {
	const text = typed.toLowerCase();
	return [name, `${within}/${name}`]
		.map((name) => name.toLowerCase())
		.some((name) => name.includes(text) || text.startsWith(`${name}:`));
}
/** What was typed of a stretch that is not whole yet: ":35-" of "RNA-001:35-", where the list shows the record alone. */
export function halfRange(typed: string, { name, range, within }: Referable) {
	const text = typed.toLowerCase();
	const before = [name, `${within}/${name}`].find((name) =>
		text.startsWith(`${name.toLowerCase()}:`),
	);
	return before && !range ? typed.slice(before.length) : undefined;
=======
	type As = (name: string) => string;
	const text = plain(typed);
	const whole = ({ name, range }: Referable) =>
		plain(`${name}${range ? `:${range}` : ""}`);
	const isNamed = (one: Referable, as: As) =>
		(as(whole(one)) === as(text) && !one.isShared) ||
		as(`${one.within}/${whole(one)}`) === as(text);
	const isBehind = (one: Referable, as: As) =>
		namesIn(as(text))
			.slice(1)
			.includes(as(whole(one)));
	const ways: As[] = [(name) => name, folded];
	for (const is of [isNamed, isBehind])
		for (const as of ways) {
			const all = found.filter((one) => is(one, as));
			if (all.length > 0) return all.length === 1 ? all[0] : undefined;
		}
}
/** Whether a name goes on with what was typed after a space. "Figure-2 " is the figure and a space, and no name goes on so. */
export function goesOnWith(typed: string, { name, within }: Referable) {
	const [text, ...behind] = namesIn(folded(typed));
	const its = folded(name);
	return (
		folded(`${within}/${name}`).includes(text) ||
		behind.some((one) => its.startsWith(one)) ||
		[text, ...behind].some((one) => one.startsWith(`${its}:`))
	);
}
/** What was typed of a stretch that is not whole yet: ":35-" of "RNA-001:35-", where the list shows the record alone. */
export function halfRange(typed: string, { name, range }: Referable) {
	const text = namesIn(folded(typed)).find((one) =>
		one.startsWith(`${folded(name)}:`),
	);
	return range ? undefined : text?.slice(folded(name).length);
>>>>>>> 93b63ef216ccdb0a2df269357e820b505a03b378
}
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

<<<<<<< origin/main
/** What it is called, as its words have it, and not as somebody wrote it in haste: "RNA-002" for "@rna-002". */
export function labelOf({ words, name, within, kind, range }: Mention) {
	const written = plain(words.slice(1)).toLowerCase();
	const stretch = range ? `:${range}` : "";
	return (
		[name, `${within}/${name}`, `${kindInfo[kind].word}/${name}`].find(
			(label) => plain(`${label}${stretch}`).toLowerCase() === written,
=======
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
>>>>>>> 93b63ef216ccdb0a2df269357e820b505a03b378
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
