// The draft in the message box, and what is known of words in it that came back (docs/design/workspace-interaction.md, section 2,
// "A message that comes back"). What is said of them holds for them, not for the box: it goes when they are gone or were sent, and
// it is there again when an undo or a paste brings them back. Words that the person writes, by any means, are their own.

import type { MessageEdit } from "../design-system/components/messageEdit";

/** What is said at the message box of words that came back to it. */
export type SaidOfWords = {
	line: string;
	/** The agent may have them, or they may not be the person's: "Not sent" is never said in the place of that. */
	caution?: boolean;
	/** Something went wrong with them, and the person has to know of it. */
	wrong?: boolean;
	/** Studio cannot answer for them: what cannot be seen in them has to be said, for the box cannot mark it. */
	unchecked?: boolean;
	/** That the agent has them or may have them, in a sentence: it stays true whatever else goes wrong with them, and is said once. */
	maybe?: string;
	/** The message that they were, while nobody has changed them. Sent again under its ID, a service that knows it does not count it twice. */
	again?: Again;
	/** The request that they were the answer to: they are not the answer to another one unasked. */
	answers?: string;
};
export type Again = {
	id: string;
	/** All of its words. */
	text: string;
	/** What they refer to, as it was sent (`agent/references.ts`): the same words that refer to something else are another message. */
	refers?: string;
	/** That it counts once is certain while the service remembers what it did then (`live.ts`). Without this it never is. */
	memory?: number;
	/** Said in the place of the other one, while that is certain. */
	line: string;
};
/** Where they stand in the text. Two of these can stand over the same words: held again, they were not sent, and may have been before. */
export type Part = {
	said: SaidOfWords;
	from: number;
	to: number;
	/** How many characters came back: that tells whether what is left is still them. */
	of: number;
};
/** Words with what is known of them, on their way: held, or taken back. */
export type Told = { text: string; parts?: readonly Part[] };

export type Draft = {
	text: string;
	parts: readonly Part[];
	/** What came back and has not been sent since: a paste can bring it again. */
	returned: readonly { said: SaidOfWords; words: string }[];
	/** What the box has held since anything came back, by the whole text: an undo goes to one of these. */
	seen: ReadonlyMap<string, readonly Part[]>;
};

/** With fewer characters left than this, and less than half, they are not those words any more: "Then" begins many messages. */
const FEW = 8;
/** As many characters in a row are not in another text by chance. */
const MANY = 16;
/** How many texts are remembered: many more than anyone takes back step by step. */
const MOST = 300;

const NOTHING: Draft = {
	text: "",
	parts: [],
	returned: [],
	seen: new Map(),
};

const remembering = ({ text, parts, seen }: Draft) => {
	const next = new Map(seen);
	next.delete(text);
	next.set(text, parts);
	for (const [oldest] of next) {
		if (next.size <= MOST) break;
		next.delete(oldest);
	}
	return next;
};
/** The draft with this text. While nothing has come back there is nothing to remember. */
const holding = (draft: Draft, text: string, parts: readonly Part[]): Draft => {
	const next = { ...draft, text, parts };
	return next.returned.length > 0 ? { ...next, seen: remembering(next) } : next;
};

const moved = (parts: readonly Part[] = [], by: number) =>
	parts.map((part) => ({ ...part, from: part.from + by, to: part.to + by }));

/** One text after another, each on lines of its own, and each with what is known of it. */
export const joined = (first: Told, then: Told) => {
	const between = first.text && then.text ? "\n" : "";
	return {
		text: `${first.text}${between}${then.text}`,
		parts: [
			...(first.parts ?? []),
			...moved(then.parts, first.text.length + between.length),
		],
	};
};

/** Words that come back stand before what is written, and nothing of either is lost. */
export function putBefore(draft: Draft, came: Told): Draft {
	// As a text field has them: it ends a line in one way.
	const text = came.text.replace(/\r\n?/g, "\n");
	const parts = came.parts?.map((part) => ({
		...part,
		to: Math.min(part.to, text.length),
	}));
	const all = joined({ text, parts }, draft);
	const returned = [...draft.returned];
	for (const { said, from, to } of parts ?? []) {
		const words = text.slice(from, to);
		if (!returned.some((r) => r.words === words && r.said.line === said.line))
			returned.push({ said, words });
	}
	// An undo can go to what was there before.
	const seen = returned.length > 0 ? remembering(draft) : draft.seen;
	return holding({ ...draft, returned, seen }, all.text, all.parts);
}

/** All of a text is what this is said of. */
export const wholly = (text: string, said: SaidOfWords): Part[] =>
	text ? [{ said, from: 0, to: text.length, of: text.length }] : [];

export const draftOf = (text = "", said?: SaidOfWords): Draft =>
	text
		? putBefore(NOTHING, { text, parts: said && wholly(text, said) })
		: NOTHING;

/** What is said of all that stands there. A caution that is there stays, and so does the part that it is about. */
export const saying = (draft: Draft, said: SaidOfWords) =>
	putBefore(
		{ ...draft, text: "", parts: [] },
		{
			text: draft.text,
			parts: [
				...draft.parts.filter((part) => part.said.caution),
				...wholly(draft.text, said),
			],
		},
	);

/** More is known now of words that came back: what was said of them is this from here on, wherever they are or come back to. */
export function learned(draft: Draft, was: SaidOfWords, said: SaidOfWords) {
	const now = <Of extends { said: SaidOfWords }>(all: readonly Of[]) =>
		all.map((one) => (one.said === was ? { ...one, said } : one));
	const seen = new Map(
		[...draft.seen].map(([text, parts]) => [text, now(parts)]),
	);
	return {
		...draft,
		parts: now(draft.parts),
		returned: now(draft.returned),
		seen,
	};
}

/** Messages that go as one have an empty line between them. */
const BETWEEN = "\n\n";
/**
 * What is left of messages that went as one without those of them that are out; undefined where one of these is not found in there.
 * `words`: each one's, in their order, where they are known here.
 */
export function withoutMessages(
	text: string,
	all: readonly { words?: string; isOut: boolean }[],
) {
	const left = all.filter(({ isOut }) => !isOut);
	if (all.map(({ words }) => words).join(BETWEEN) === text)
		return left.map(({ words }) => words).join(BETWEEN);
	// Not all are known: these are looked for, and found only where there is no other place that has the same.
	let rest = `${BETWEEN}${text}${BETWEEN}`;
	for (const { words, isOut } of all) {
		if (!isOut) continue;
		const one = `${BETWEEN}${words}${BETWEEN}`;
		const at = words ? rest.indexOf(one) : -1;
		if (at < 0 || at !== rest.lastIndexOf(one)) return undefined;
		rest = rest.slice(0, at) + BETWEEN + rest.slice(at + one.length);
	}
	return rest.slice(BETWEEN.length, -BETWEEN.length);
}

/** The draft without words that stand in it as they came back. Once the person has changed them they are their own, and stay. */
export function withoutWords(
	draft: Draft,
	{ text, said }: { text: string; said: SaidOfWords },
): Draft {
	const words = text.replace(/\r\n?/g, "\n");
	const part = draft.parts.find(
		(one) => one.said === said && draft.text.slice(one.from, one.to) === words,
	);
	const before = draft.text.slice(0, part?.from);
	const after = draft.text.slice(part?.to);
	// What is written on beside them makes them another message.
	if (!part || !/(^|\n)$/.test(before) || !/^(\n|$)/.test(after)) return draft;
	const at = after.startsWith("\n") ? before : before.replace(/\n$/, "");
	return edited(draft, at + after.replace(/^\n/, ""), {
		by: "typing",
		from: at.length,
		to: at.length,
	});
}

/** The message that all of the box is. */
export const sameAgain = ({ text, parts }: Draft) =>
	parts.find(({ said: { again } }) => again?.text === text.trim())?.said.again;

/** The draft as it is said while it is certain that this message counts once. */
export const asSame = (draft: Draft, again: Again): Draft => ({
	...draft,
	parts: draft.parts.map((part) =>
		part.said.again === again
			? { ...part, said: { ...part.said, line: again.line } }
			: part,
	),
});

/** Where the two texts part, from their beginnings and from the end of the old one. */
function changed(was: string, text: string, edit?: MessageEdit) {
	const least = Math.min(was.length, text.length);
	let from = 0;
	let end = 0;
	// Where the caret is, what came in ends. From the texts alone it is not to be told which "Then " of two has gone.
	const after = edit && edit.by !== "undo" ? text.slice(edit.to) : undefined;
	const isTold =
		after !== undefined && after.length <= least && was.endsWith(after);
	if (isTold) end = after.length;
	const most = Math.min(
		least - end,
		isTold && edit ? edit.from : Number.POSITIVE_INFINITY,
	);
	while (from < most && was[from] === text[from]) from++;
	if (!isTold)
		while (
			end < least - from &&
			was[was.length - 1 - end] === text[text.length - 1 - end]
		)
			end++;
	return {
		from,
		to: was.length - end,
		came: text.slice(from, text.length - end),
	};
}

/** The draft after the person changed it. */
export function edited(draft: Draft, text: string, edit?: MessageEdit): Draft {
	if (edit?.by === "undo") {
		const then = draft.seen.get(text);
		if (then) return holding(draft, text, then);
	}
	const { from, to, came } = changed(draft.text, text, edit);
	const by = text.length - draft.text.length;
	const left = draft.parts.flatMap((part) => {
		const before = Math.max(0, Math.min(part.to, from) - part.from);
		const after = Math.max(0, part.to - Math.max(part.from, to));
		if (before + after < Math.min(FEW, part.of / 2)) return [];
		return [
			{
				...part,
				from: before > 0 ? part.from : Math.max(part.from, to) + by,
				to: after > 0 ? part.to + by : Math.min(part.to, from),
			},
		];
	});
	if (edit?.by !== "paste") return holding(draft, text, left);
	// The box may have held just this, changed since it came back.
	const then = moved(draft.seen.get(came), from);
	const back = then.length > 0 ? then : found(draft, came, from);
	return holding(draft, text, [...left, ...back]);
}

/** Whether what stands there is a word of its own, and no part of one. */
const isApart = (text: string, from: number, to: number) =>
	!/[\p{L}\p{N}]$/u.test(text.slice(0, from)) &&
	!/^[\p{L}\p{N}]/u.test(text.slice(to));

/** What had come back in a text that is pasted: all of it, or most of it. A few words, as "Go on", can stand in any text. */
const found = ({ returned }: Draft, came: string, at: number) =>
	returned.flatMap(({ said, words }): Part[] => {
		const all = came.trim();
		const here = came.indexOf(words);
		const isIt =
			here >= 0 &&
			(words.length >= MANY ||
				(words.length * 2 >= all.length &&
					isApart(came, here, here + words.length)));
		const some = isIt ? words : all;
		if (!isIt && (some.length * 2 < words.length || !words.includes(some)))
			return [];
		const from = at + came.indexOf(some);
		return [{ said, from, to: from + some.length, of: words.length }];
	});

/** The message as it goes: without the room round it, and with the cautions that go along. */
export function taken({ text, parts }: Draft): Required<Told> {
	const words = text.trim();
	const from = text.indexOf(words);
	return {
		text: words,
		parts: parts
			.filter(({ said }) => said.caution)
			.map((part) => ({
				...part,
				from: Math.max(0, part.from - from),
				to: Math.min(words.length, part.to - from),
			}))
			.filter((part) => part.from < part.to),
	};
}

/** The message has gone. What came back and was not in it can still be pasted, with what is known of it. */
export function gone({ text, returned, seen }: Draft): Draft {
	const left = returned.filter(({ words }) => !text.includes(words));
	return left.length > 0
		? { text: "", parts: [], returned: left, seen }
		: NOTHING;
}

/** What there is to say at the box, each once, with the words that it is about. "Not sent" is said where there is no caution. */
export function said({ text, parts }: Draft) {
	const cautions = parts.filter((part) => part.said.caution);
	const all = cautions.length > 0 ? cautions : parts.slice(0, 1);
	const lines = new Map<string, SaidOfWords & { words: string }>();
	for (const { said, from, to } of all)
		lines.set(said.line, {
			...said,
			words: (lines.get(said.line)?.words ?? "") + text.slice(from, to),
		});
	return [...lines.values()];
}
