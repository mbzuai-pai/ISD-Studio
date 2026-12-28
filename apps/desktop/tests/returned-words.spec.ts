// What is said of words that came back to the message box, through every way of changing them (`src/workspace/returnedWords.ts`).
import { expect, test } from "@playwright/test";
import {
	kindOfEdit,
	type MessageEdit,
} from "../src/design-system/components/messageEdit";
import {
	type Draft,
	draftOf,
	edited,
	gone,
	joined,
	putBefore,
	said,
	saying,
	taken,
	wholly,
	withoutMessages,
	withoutWords,
} from "../src/workspace/returnedWords";

const MAYBE = { line: "The agent may have it.", caution: true };
const UNCHECKED = { line: "Read them.", caution: true };
const STOPPED = { line: "Not sent: the turn was stopped" };
const words = "Then do the same for the loops";
const PART = "Then do the same";

const lines = (draft: Draft) => said(draft).map(({ line }) => line);
const line = (draft: Draft) => lines(draft)[0];
const about = (draft: Draft) => said(draft)[0]?.words;

/** What the field tells of a change that puts `came` over what is selected. */
const over = (
	draft: Draft,
	from: number,
	to: number,
	came: string,
	by: MessageEdit["by"] = "typing",
) =>
	edited(draft, draft.text.slice(0, from) + came + draft.text.slice(to), {
		by,
		from,
		to: from + came.length,
	});
/** Letter by letter at the end, as a person writes. */
const typed = (draft: Draft, text: string) =>
	[...text].reduce((d, l) => over(d, d.text.length, d.text.length, l), draft);
/** All at once at the end, as dictation and input methods do. */
const dictated = (draft: Draft, text: string) =>
	over(draft, draft.text.length, draft.text.length, text);
const pasted = (draft: Draft, text: string, at = draft.text.length) =>
	over(draft, at, at, text, "paste");
const without = (draft: Draft, part: string) => {
	const from = draft.text.indexOf(part);
	expect(from).toBeGreaterThanOrEqual(0);
	return over(draft, from, from + part.length, "");
};
const emptied = (draft: Draft) => over(draft, 0, draft.text.length, "");
/** Backspace: the selection begins where the caret was, one behind what goes. */
const back = (draft: Draft, letters: number) =>
	Array.from({ length: letters }).reduce<Draft>((d) => {
		const at = d.text.length;
		return edited(d, d.text.slice(0, -1), {
			by: "typing",
			from: at,
			to: at - 1,
		});
	}, draft);
const undone = (draft: Draft, text: string) =>
	edited(draft, text, { by: "undo", from: 0, to: text.length });

test("it stays while the person writes before, after and between the words", () => {
	let draft = draftOf(words, MAYBE);
	draft = typed(draft, ", please");
	expect(about(draft)).toBe(words);
	draft = over(draft, 0, 0, "Now: ");
	expect(about(draft)).toBe(words);
	const at = draft.text.indexOf("same");
	draft = over(draft, at, at, "very ");
	expect(line(draft)).toBe(MAYBE.line);
	expect(about(draft)).toBe("Then do the very same for the loops");
	// A word of a short message put right, by the person and by the browser's spelling check.
	expect(line(over(draftOf("Go on", MAYBE), 3, 5, "in"))).toBe(MAYBE.line);
	expect(line(edited(draftOf("Go on", MAYBE), "Go in"))).toBe(MAYBE.line);
});

test("it goes with the words, and not with what the person wrote beside them", () => {
	const draft = typed(draftOf(words, MAYBE), "\nAnd the stems");
	// The person's own words are left.
	expect(line(without(draft, `${words}\n`))).toBeUndefined();
	// What came back is left.
	expect(line(without(draft, "\nAnd the stems"))).toBe(MAYBE.line);
	// Another message in its place, however it begins.
	for (const other of ["How many stems are there?", "The stems", "The", "T"]) {
		const all = over(draftOf(words, MAYBE), 0, words.length, other);
		expect(line(all)).toBeUndefined();
		expect(line(typed(all, "ell me"))).toBeUndefined();
	}
	// Taken away up to its first word, and written on.
	const first = back(draftOf(words, MAYBE), words.length - "Then ".length);
	expect(first.text).toBe("Then ");
	expect(line(typed(first, "plot the stems"))).toBeUndefined();
});

test("a line of the person's own that begins or ends as the words do is their own", () => {
	const alike = "Then plot the stems of the loops";
	const under = typed(draftOf(words, MAYBE), `\n${alike}`);
	expect(line(without(under, `${words}\n`))).toBeUndefined();
	// Key by key, from the end of the words that came back.
	let draft = under;
	for (let at = words.length; at >= 0; at--)
		draft = over(draft, at, at + 1, "");
	expect(draft.text).toBe(alike);
	expect(line(draft)).toBeUndefined();
	const above = over(draftOf(words, MAYBE), 0, 0, `${alike}\n`);
	expect(line(without(above, `\n${words}`))).toBeUndefined();
	// Spoken over all of them at once, with the same beginning.
	const spoken = over(draftOf(words, MAYBE), 0, words.length, `${PART} maps`);
	expect(line(spoken)).toBeUndefined();
	expect(about(without(above, `${alike}\n`))).toBe(words);
});

test("undone, whatever the box had held is there again with what is said of it", () => {
	const first = draftOf(words, MAYBE);
	const changed = back(typed(first, " please"), " please".length);
	const shorter = without(changed, " for the loops");
	const longer = typed(changed, ", all of them");
	for (const held of [first, changed, shorter, longer]) {
		const empty = emptied(held);
		expect(line(empty)).toBeUndefined();
		expect(line(undone(empty, held.text))).toBe(MAYBE.line);
	}
	// Also where it was taken away letter by letter.
	const two = back(first, words.length - 2);
	expect(two.text).toBe("Th");
	expect(line(two)).toBeUndefined();
	expect(line(undone(two, words))).toBe(MAYBE.line);
	// And an undo of what brought them back: what was there before was the person's.
	const own = typed(draftOf(), "What I was writing");
	const both = putBefore(own, { text: words, parts: wholly(words, MAYBE) });
	expect(line(undone(both, own.text))).toBeUndefined();
	expect(about(undone(undone(both, own.text), both.text))).toBe(words);
});

test("the same words typed, dictated or written with an input method are the person's own", () => {
	const empty = emptied(draftOf("Go on", STOPPED));
	const own = typed(empty, "Go on");
	expect(line(own)).toBeUndefined();
	expect(line(typed(own, "ly to the loops"))).toBeUndefined();
	const spoken = dictated(empty, "Go on");
	expect(line(spoken)).toBeUndefined();
	expect(line(dictated(spoken, " with the loops"))).toBeUndefined();
	// An input method writes over what it wrote before.
	const from = emptied(draftOf("继续", STOPPED));
	const between = over(from, 0, 0, "请ji'xu");
	expect(line(over(between, 0, 6, "请继续画图"))).toBeUndefined();
});

test("cut out and pasted back, wherever and with whatever is round them", () => {
	const cut = emptied(draftOf(words, MAYBE));
	const other = gone(typed(cut, "How many stems are there?"));
	expect(about(pasted(other, words))).toBe(words);
	expect(about(pasted(typed(other, "First: "), words))).toBe(words);
	// Under what the person had written, which stood below them.
	const own = typed(draftOf(), "What I was writing");
	const both = putBefore(own, { text: words, parts: wholly(words, MAYBE) });
	const alone = without(both, `${words}\n`);
	expect(line(alone)).toBeUndefined();
	expect(about(pasted(alone, `\n${words}`))).toBe(words);
	expect(about(pasted(alone, `${words}\n`, 0))).toBe(words);
	// Most of them are still them, and a word of them is not.
	expect(about(pasted(alone, PART))).toBe(PART);
	expect(line(pasted(alone, "the loops"))).toBeUndefined();
	// A short text that holds all of a short message is not that message.
	const short = emptied(draftOf("Go on", MAYBE));
	expect(line(pasted(short, "Go on"))).toBe(MAYBE.line);
	expect(line(pasted(short, "\nGo on."))).toBe(MAYBE.line);
	for (const other of ["Go on with record 7", "CarGo ontology", "CarGo on"])
		expect(line(pasted(short, other))).toBeUndefined();
	// Changed in the box and then moved.
	const longer = typed(draftOf(words, MAYBE), ", all of them");
	expect(about(pasted(emptied(longer), longer.text))).toBe(words);
});

test("what an input method writes is writing, in the words of either engine", () => {
	for (const type of [
		"insertText",
		"insertCompositionText",
		// WebKit's own.
		"insertFromComposition",
		"deleteCompositionText",
		"deleteByCut",
		"insertLineBreak",
	])
		expect(kindOfEdit(type), type).toBe("typing");
	for (const type of ["insertFromPaste", "insertFromDrop", "insertFromYank"])
		expect(kindOfEdit(type), type).toBe("paste");
	for (const type of ["historyUndo", "historyRedo"])
		expect(kindOfEdit(type), type).toBe("undo");
	for (const type of ["insertReplacementText", "", undefined])
		expect(kindOfEdit(type), type).toBeUndefined();
});

test("once they are sent there is nothing more to say of them", () => {
	const sent = gone(draftOf(words, MAYBE));
	expect(line(pasted(sent, words))).toBeUndefined();
	// Only a part went: the rest can still come.
	const part = gone(without(draftOf(words, MAYBE), " for the loops"));
	expect(line(pasted(part, words))).toBe(MAYBE.line);
});

test("each of two texts that came back keeps what is said of it", () => {
	const held = "Label the stems";
	const both = saying(
		putBefore(draftOf(held), { text: words, parts: wholly(words, MAYBE) }),
		STOPPED,
	);
	// The line that warns stands alone: the other would say the opposite.
	expect(lines(both)).toEqual([MAYBE.line]);
	expect(lines(without(both, `${words}\n`))).toEqual([STOPPED.line]);
	expect(lines(without(both, `\n${held}`))).toEqual([MAYBE.line]);
	// Two cautions are two, and one that is said of both is said once.
	const more = { text: "More", parts: wholly("More", UNCHECKED) };
	expect(lines(putBefore(draftOf(words, MAYBE), more))).toEqual([
		UNCHECKED.line,
		MAYBE.line,
	]);
	const again = { text: "More", parts: wholly("More", MAYBE) };
	expect(lines(putBefore(draftOf(words, MAYBE), again))).toEqual([MAYBE.line]);
});

test("words that come back stand before what is written, and nothing of either is lost", () => {
	const own = draftOf("What I was writing");
	const one = putBefore(own, { text: words, parts: wholly(words, MAYBE) });
	expect(one.text).toBe(`${words}\nWhat I was writing`);
	// Without anything to say of the words that come, what is said of those that are there goes on.
	const after = putBefore(draftOf(words, MAYBE), { text: "A held message" });
	expect(about(after)).toBe(words);
	expect(line(without(after, `\n${words}`))).toBeUndefined();
	// The field ends a line in one way, and the words are still found in it.
	const windows = "One\r\nTwo\r\nThree";
	const lined = putBefore(draftOf(), {
		text: windows,
		parts: wholly(windows, MAYBE),
	});
	expect(about(lined)).toBe("One\nTwo\nThree");
	expect(line(pasted(emptied(lined), "One\nTwo\nThree"))).toBe(MAYBE.line);
});

test('"Not sent" does not take the place of a caution, and a caution takes its place', () => {
	expect(line(saying(draftOf(words, MAYBE), STOPPED))).toBe(MAYBE.line);
	expect(line(saying(draftOf(words), STOPPED))).toBe(STOPPED.line);
	const warned = { text: words, parts: wholly(words, MAYBE) };
	expect(line(putBefore(draftOf("More", STOPPED), warned))).toBe(MAYBE.line);
	const stopped = { text: words, parts: wholly(words, STOPPED) };
	expect(line(putBefore(draftOf("More", MAYBE), stopped))).toBe(MAYBE.line);
});

test("a message takes its cautions along, and two that are held together keep both", () => {
	const spaced = over(draftOf(words, MAYBE), 0, 0, "  \n");
	const first = taken(typed(spaced, "  "));
	expect(first.text).toBe(words);
	expect(first.parts).toEqual(wholly(words, MAYBE));
	// "Not sent" is no longer true of what goes.
	expect(taken(draftOf(words, STOPPED)).parts).toEqual([]);
	const both = joined(first, taken(draftOf("More", UNCHECKED)));
	expect(both.text).toBe(`${words}\nMore`);
	const again = putBefore(draftOf(), both);
	expect(lines(again)).toEqual([MAYBE.line, UNCHECKED.line]);
	expect(lines(without(again, `${words}\n`))).toEqual([UNCHECKED.line]);
});

test("words that are elsewhere now leave the box, and what else stands there stays as it is", () => {
	const doubted = { text: words, said: MAYBE };
	const alone = draftOf(words, MAYBE);
	expect(withoutWords(alone, doubted).text).toBe("");
	const more = typed(alone, "\nMore");
	expect(withoutWords(more, doubted)).toMatchObject({
		text: "More",
		parts: [],
	});
	// Before them, and on both sides, with what is known of it.
	const after = putBefore(alone, {
		text: "Before",
		parts: wholly("Before", STOPPED),
	});
	expect(withoutWords(after, doubted).text).toBe("Before");
	const between = withoutWords(typed(after, "\nMore"), doubted);
	expect(between.text).toBe("Before\nMore");
	expect(line(between)).toBe(STOPPED.line);
	expect(about(between)).toBe("Before");
	// An undo brings them back, with what is said of them.
	const undone = edited(between, `Before\n${words}\nMore`, {
		by: "undo",
		from: 0,
		to: 0,
	});
	expect(line(undone)).toBe(MAYBE.line);
	// Ends of lines as another system has them.
	const windows = { text: "One\r\nTwo", said: MAYBE };
	expect(withoutWords(draftOf(windows.text, MAYBE), windows).text).toBe("");
});

test("words that the person has changed, and the same ones that are said of something else, stay in the box", () => {
	const doubted = { text: words, said: MAYBE };
	const changed = typed(draftOf(words, MAYBE), " now");
	const other = over(draftOf(words, MAYBE), 0, 4, "Next");
	const before = over(draftOf(words, MAYBE), 0, 0, "Now: ");
	const others = [changed, other, before, draftOf(words, STOPPED), draftOf()];
	for (const draft of others) expect(withoutWords(draft, doubted)).toBe(draft);
});

test("messages that have gone are taken out of the ones they went with, whole or not at all", () => {
	const without = (text: string, ...all: [string | undefined, boolean?][]) =>
		withoutMessages(
			text,
			all.map(([words, isOut = false]) => ({ words, isOut })),
		);
	const all = "Load it\n\nPlot it\nby group\n\nPlot it";
	const [load, group, plot] = ["Load it", "Plot it\nby group", "Plot it"];
	expect(without(all, [load, true], [group], [plot])).toBe(
		"Plot it\nby group\n\nPlot it",
	);
	expect(without(all, [load], [group, true], [plot])).toBe(
		"Load it\n\nPlot it",
	);
	expect(without(all, [load], [group], [plot, true])).toBe(
		"Load it\n\nPlot it\nby group",
	);
	expect(without(all, [load, true], [group], [plot, true])).toBe(group);
	expect(without("Load it", [load, true])).toBe("");
	expect(without(all, [load], [group], [plot])).toBe(all);
	// One that has the other as a line or a part of its own stays whole.
	const steps = "Do this:\n\nPlot it\n\nThen stop";
	expect(without(`${steps}\n\nPlot it`, [steps], [plot, true])).toBe(steps);
	expect(without(`${steps}\n\nPlot it`, [steps, true], [plot])).toBe(plot);
	// Of another window's the words are not known.
	const theirs = "Do this:\nPlot it\nThen stop";
	expect(without(`${theirs}\n\nPlot it`, [undefined], [plot, true])).toBe(
		theirs,
	);
	expect(without(`Plot it\n\n${theirs}`, [plot, true], [undefined])).toBe(
		theirs,
	);
	expect(
		without(`${steps}\n\nPlot it`, [undefined], [plot, true]),
	).toBeUndefined();
	expect(without(all, [undefined], [undefined, true])).toBeUndefined();
	expect(without(all, [undefined], ["Load", true])).toBeUndefined();
	expect(without(all, [undefined], ["", true])).toBeUndefined();
});

test("a long draft takes no time that is felt", () => {
	const long = "The loops of record 7 are long. ".repeat(3000);
	let draft = draftOf(long, MAYBE);
	const began = performance.now();
	draft = typed(draft, "a".repeat(100));
	expect(performance.now() - began).toBeLessThan(2000);
	expect(line(draft)).toBe(MAYBE.line);
});
