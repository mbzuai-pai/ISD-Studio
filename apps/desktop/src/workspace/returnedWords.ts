// The draft in the message box, and what is known of words in it that came back (docs/design/workspace-interaction.md, section 2,
// "A message that comes back"). What is said of them holds for them, not for the box: it goes when they are gone or were sent, and
// it is there again when an emptied draft is undone or they are pasted back.

/** What is said at the message box of words that came back to it. */
export type SaidOfWords = {
	line: string;
	/** The agent may have them, or they may not be the person's: "Not sent" never takes the place of that. */
	caution?: boolean;
};
type About = { said: SaidOfWords; from: number; to: number };

export type Draft = {
	text: string;
	/** Which part of it came back, and what is said of that. */
	about: About | null;
	/** What the box has held with something said of it, by the whole text. */
	seen: ReadonlyMap<string, About>;
};

/** Fewer characters than this that are left of them are not their words any more. */
const FEW = 4;
/** Where one text took the place of another, so many in a row are no chance: two messages can both begin with "The". */
const MANY = 8;
/** How many texts are remembered: many more than anyone takes back step by step. */
const MOST = 300;

const holding = (
	text: string,
	about: About | null,
	seen: Draft["seen"],
): Draft => {
	if (!about) return { text, about, seen };
	const next = new Map(seen);
	next.delete(text);
	next.set(text, about);
	for (const [oldest] of next) {
		if (next.size <= MOST) break;
		next.delete(oldest);
	}
	return { text, about, seen: next };
};

export const draftOf = (text = "", said?: SaidOfWords): Draft =>
	holding(text, said ? { said, from: 0, to: text.length } : null, new Map());

/** The draft after the person changed it, by any means: what of the old text is left is found from its two ends. */
export function edited({ text: was, about, seen }: Draft, text: string): Draft {
	const least = Math.min(was.length, text.length);
	let start = 0;
	while (start < least && was[start] === text[start]) start++;
	let end = 0;
	while (
		end < least - start &&
		was[was.length - 1 - end] === text[text.length - 1 - end]
	)
		end++;
	/** From here the old text goes on, and what came in stands before it. */
	const rest = was.length - end;
	const by = text.length - was.length;
	if (about) {
		const before = Math.max(0, Math.min(about.to, start) - about.from);
		const after = Math.max(0, about.to - Math.max(about.from, rest));
		const all = about.to - about.from;
		const isLeft =
			rest > start && text.length - end > start
				? Math.max(before, after) >= MANY || before + after >= all / 2
				: before + after >= Math.min(FEW, all);
		if (isLeft)
			return holding(
				text,
				{
					said: about.said,
					from: before > 0 ? about.from : Math.max(about.from, rest) + by,
					to: after > 0 ? about.to + by : Math.min(about.to, start),
				},
				seen,
			);
	}
	// It comes back at once, by an undo or a paste. Who types the same words letter by letter writes words of their own.
	const came = text.slice(start, text.length - end);
	if (came.length > 1) {
		const whole = seen.get(text);
		if (whole) return holding(text, whole, seen);
		const part = seen.get(came);
		if (part)
			return holding(
				text,
				{ said: part.said, from: start + part.from, to: start + part.to },
				seen,
			);
	}
	return { text, about: null, seen };
}

/** Both are said where both hold, and once where they are the same. */
const both = (one: SaidOfWords, other: SaidOfWords): SaidOfWords => {
	if (one.line === other.line) return one;
	if (!one.caution !== !other.caution) return one.caution ? one : other;
	return { line: `${one.line} ${other.line}`, caution: one.caution };
};

/** Words that come back stand before what is written, and nothing of either is lost. */
export function putBefore(
	{ text, about, seen }: Draft,
	words: string,
	said?: SaidOfWords,
): Draft {
	const all = [words, text].filter(Boolean).join("\n");
	const by = all.length - text.length;
	const moved = about && {
		...about,
		from: about.from + by,
		to: about.to + by,
	};
	if (!said) return holding(all, moved, seen);
	return holding(
		all,
		{
			said: moved ? both(said, moved.said) : said,
			from: 0,
			to: moved ? moved.to : words.length,
		},
		seen,
	);
}

/** What is said of all that stands there. A caution that is there stays: it is still true. */
export const saying = ({ text, about, seen }: Draft, said: SaidOfWords) =>
	about?.said.caution
		? { text, about, seen }
		: holding(text, { said, from: 0, to: text.length }, seen);

/** The message has gone. What was said of words that are not in it is kept, for they may be pasted yet. */
export const gone = ({ about, seen }: Draft): Draft => ({
	text: "",
	about: null,
	seen: about ? new Map() : seen,
});
