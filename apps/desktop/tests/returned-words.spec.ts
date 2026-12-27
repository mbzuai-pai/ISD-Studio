// What is said of words that came back to the message box, through every way of changing them (`src/workspace/returnedWords.ts`).
import { expect, test } from "@playwright/test";
import {
	type Draft,
	draftOf,
	edited,
	gone,
	putBefore,
	saying,
} from "../src/workspace/returnedWords";

const MAYBE = { line: "The agent may have it.", caution: true };
const UNCHECKED = { line: "Read them.", caution: true };
const STOPPED = { line: "Not sent: the turn was stopped" };
const words = "Then do the same for the loops";

const line = (draft: Draft) => draft.about?.said.line;
/** Letter by letter, as a person writes. */
const typed = (draft: Draft, text: string) =>
	[...text].reduce((d, letter) => edited(d, d.text + letter), draft);
const back = (draft: Draft, letters: number) =>
	Array.from({ length: letters }).reduce<Draft>(
		(d) => edited(d, d.text.slice(0, -1)),
		draft,
	);
const PART = "Then do the same";

test("it stays while the person writes before, after and between the words", () => {
	let draft = draftOf(words, MAYBE);
	draft = typed(draft, ", please");
	expect(line(draft)).toBe(MAYBE.line);
	draft = edited(draft, `Now: ${draft.text}`);
	draft = edited(draft, draft.text.replace("same", "very same"));
	expect(line(draft)).toBe(MAYBE.line);
	const { from = 0, to = 0 } = draft.about ?? {};
	expect(draft.text.slice(from, to)).toBe(
		"Then do the very same for the loops",
	);
	// A word of a short message put right.
	expect(line(edited(draftOf("Go on", MAYBE), "Go in"))).toBe(MAYBE.line);
});

test("it goes with the words, and not with what the person wrote beside them", () => {
	const draft = typed(draftOf(words, MAYBE), "\nAnd the stems");
	// The person's own words are left.
	expect(line(edited(draft, "And the stems"))).toBeUndefined();
	// What came back is left.
	expect(line(edited(draft, words))).toBe(MAYBE.line);
	// Another message in its place, however it begins.
	for (const other of [
		"How many stems are there?",
		"The stems",
		"The maps",
		"T",
	])
		expect(line(edited(draftOf(words, MAYBE), other))).toBeUndefined();
	expect(
		line(typed(edited(draftOf(words, MAYBE), "T"), "ell me")),
	).toBeUndefined();
});

test("undone, whatever the box had held is there again with what is said of it", () => {
	const first = draftOf(words, MAYBE);
	const changed = back(typed(first, " please"), " please".length);
	const shorter = edited(changed, PART);
	const longer = typed(changed, ", all of them");
	for (const held of [first, changed, shorter, longer]) {
		const empty = edited(held, "");
		expect(line(empty)).toBeUndefined();
		expect(line(edited(empty, held.text))).toBe(MAYBE.line);
	}
	// Also where it was taken away letter by letter, and comes back at once.
	expect(line(edited(back(first, words.length), words))).toBe(MAYBE.line);
	const two = back(first, words.length - 2);
	expect(two.text).toBe("Th");
	expect(line(two)).toBeUndefined();
	expect(line(edited(two, words))).toBe(MAYBE.line);
});

test("the same words typed anew are the person's own", () => {
	const empty = edited(draftOf("Go on", STOPPED), "");
	const own = typed(empty, "Go on");
	expect(line(own)).toBeUndefined();
	expect(line(typed(own, "ly to the loops"))).toBeUndefined();
});

test("cut out and pasted back, also after another message has gone", () => {
	const cut = edited(draftOf(words, MAYBE), "");
	const other = gone(typed(cut, "How many stems are there?"));
	expect(line(edited(other, words))).toBe(MAYBE.line);
	const beside = edited(typed(other, "First: "), `First: ${words}`);
	expect(line(beside)).toBe(MAYBE.line);
	expect(beside.about?.from).toBe("First: ".length);
	// Once they are sent there is nothing more to say of them.
	expect(line(edited(gone(draftOf(words, MAYBE)), words))).toBeUndefined();
});

test("words that come back stand before what is written, and each keeps what is said of it", () => {
	const own = draftOf("What I was writing");
	const one = putBefore(own, words, MAYBE);
	expect(one.text).toBe(`${words}\nWhat I was writing`);
	expect(line(edited(one, "What I was writing"))).toBeUndefined();
	// Without anything to say of the words that come, what is said of those that are there goes on.
	const after = putBefore(draftOf(words, MAYBE), "A held message");
	expect(line(after)).toBe(MAYBE.line);
	expect(line(edited(after, "A held message"))).toBeUndefined();
	// Two cautions are two.
	expect(line(putBefore(draftOf(words, MAYBE), "More", UNCHECKED))).toBe(
		`${UNCHECKED.line} ${MAYBE.line}`,
	);
	expect(line(putBefore(draftOf(words, MAYBE), "More", MAYBE))).toBe(
		MAYBE.line,
	);
});

test('"Not sent" does not take the place of a caution, and a caution takes its place', () => {
	expect(line(saying(draftOf(words, MAYBE), STOPPED))).toBe(MAYBE.line);
	expect(line(saying(draftOf(words), STOPPED))).toBe(STOPPED.line);
	expect(line(putBefore(draftOf("More", STOPPED), words, MAYBE))).toBe(
		MAYBE.line,
	);
	expect(line(putBefore(draftOf("More", MAYBE), words, STOPPED))).toBe(
		MAYBE.line,
	);
});
