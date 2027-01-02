// What the text viewer makes of the lines that it gets (`src/viewers/text/`), without a page.
import { expect, test } from "@playwright/test";
import { PAGE } from "../src/viewers/pages";
import { LETTERS_MADE, readsOf, TEXTS } from "../src/viewers/text/dev/made";
import {
	beside,
	Layout,
	type Letters,
	letterAt,
	lettersIn,
	lineOf,
	nearest,
	rowAt,
	rowsOf,
	runsOf,
	SHOWN,
	xOf,
} from "../src/viewers/text/lay";
import { COPIED_AT_MOST, Lines, TOO_MUCH } from "../src/viewers/text/lines";
import {
	belowTop,
	compared,
	endOf,
	linesIn,
	moved,
	START,
} from "../src/viewers/text/place";
import {
	END,
	hitsIn,
	isLogged,
	isNumber,
	isWords,
	joined,
	lineHeld,
	lineNamed,
	linesOf,
	nthOf,
	partOf,
	placeIn,
	type ReadText,
	sorted,
	stepFrom,
	type TextPage,
	whichOf,
	wordAt,
	wordFrom,
} from "../src/viewers/text/text";
import { tonesOf } from "../src/viewers/text/tones";

/** Ten pixels a letter, and sixteen for those that the font does not have. */
const words: Letters = { cell: 10, widthOf: () => 16, isCode: false };
const code: Letters = { ...words, isCode: true };
const shown = (text: string, letters = words, from = 0, to = text.length) =>
	runsOf(lineOf(text, letters), from, to).map(
		({ from, to, x, sign }) => `${x} ${sign ?? text.slice(from, to)}`,
	);

test.describe("one line", () => {
	test("each letter has its place, and each place its letter", () => {
		for (const text of [
			"plain text",
			"5 µM 样本",
			"\ta\tb",
			"x\u202ey",
			"✅⚠️👩🏽‍🔬 by hand",
			...LETTERS_MADE,
		]) {
			const line = lineOf(text, words);
			expect(xOf(line, 0)).toBe(0);
			expect(xOf(line, text.length)).toBe(line.width);
			expect(xOf(line, END)).toBe(line.width);
			let at = 0;
			let x = -1;
			while (at < text.length) {
				expect(xOf(line, at), `${text} at ${at}`).toBeGreaterThan(x);
				x = xOf(line, at);
				expect(letterAt(line, x)).toBe(at);
				expect(letterAt(line, x + 0.5)).toBe(at);
				const next = beside(line, at, 1);
				expect(next).toBeGreaterThan(at);
				expect(beside(line, next, -1)).toBe(at);
				at = next;
			}
			expect(at).toBe(text.length);
			expect(letterAt(line, line.width)).toBe(text.length);
			expect(beside(line, text.length, 1)).toBe(text.length);
			expect(beside(line, 0, -1)).toBe(0);
		}
	});

	test("a press is on the side of a letter that is nearer", () => {
		const line = lineOf("abc", words);
		expect([-5, 4, 6, 14, 16, 99].map((x) => nearest(line, x))).toEqual([
			0, 0, 1, 1, 2, 3,
		]);
	});

	test("a tab goes to the next stop: after four letters in code, and after eight elsewhere", () => {
		expect(shown("a\tb\t\tc")).toEqual(["0 a", "80 b", "240 c"]);
		expect(shown("a\tb\t\tc", code)).toEqual(["0 a", "40 b", "120 c"]);
		// One at a stop goes on to the next.
		expect(shown("abcd\te", code)).toEqual(["0 abcd", "80 e"]);
	});

	test("what is not seen has a sign, and nothing that is written has one", () => {
		expect(shown("x\u202ey")).toEqual(["0 x", "10 U+202E", "80 y"]);
		// Behind a letter that needs no such thing.
		expect(shown("admin\u200d=1")).toEqual(["0 admin", "50 U+200D", "120 =1"]);
		expect(shown("\u0007")).toEqual(["0 U+0007"]);
		expect(shown("5\u03b2\u200d1")[1]).toMatch(/ U\+200D$/);
		expect(shown("样\u{e0061}")[1]).toMatch(/ U\+E0061$/);
		for (const text of [
			"👩🏽‍🔬",
			"⚠️",
			"©️",
			"1️⃣",
			"\u{1f3f4}\u{e0067}\u{e0062}\u{e0073}\u{e0063}\u{e0074}\u{e007f}",
			"क्षि",
			"می\u200cخواهم",
			"e\u0301",
			"한국어",
		])
			expect(
				shown(text)
					.map((one) => one.replace(/^\d+ /, ""))
					.join(""),
			).toBe(text);
		// Nor is anything hidden behind a picture, or in a flag.
		for (const text of [
			"✅\u{e0041}\u{e0042}",
			"😀\u200d",
			"\u{1f3f4}\u{e0067}\u{e0067}\u{e0067}\u{e0067}\u{e0067}\u{e0067}\u{e0067}\u{e007f}",
		])
			expect(shown(text).join(" "), text).toMatch(/U\+(E00|200D)/);
		// A space that is none breaks a script, and nothing else.
		expect(shown("a\u00a0b")).toEqual(["0 a\u00a0b"]);
		expect(shown("a\u00a0b", code)).toEqual(["0 a", "10 U+00A0", "80 b"]);
	});

	test("it is drawn in parts where something else begins, and only as far as it is wanted", () => {
		const line = lineOf("0123456789", words);
		const runs = runsOf(line, 2, 8, [1, 4, 4, 6, 9]);
		expect(runs.map(({ from, to, x }) => [from, to, x])).toEqual([
			[2, 4, 20],
			[4, 6, 40],
			[6, 8, 60],
		]);
		expect(runsOf(line, 3, 3)).toEqual([]);
		expect(shown("a\tb\u200bc", words, 1, 3)).toEqual(["80 b"]);
	});
});

test("letters are counted as they are seen", () => {
	const line = lineOf("✅ a👩🏽‍🔬 µ", words);
	expect(lettersIn(line, 0, line.text.length)).toBe(6);
	expect(lettersIn(line, 3, 10)).toBe(1);
	expect(lettersIn(lineOf("plain", words), 1, 4)).toBe(3);
});

test.describe("in rows", () => {
	const rows = (text: string, room?: number, letters = words) =>
		rowsOf(lineOf(text, letters), room).map(({ from, to, indent }) => [
			text.slice(from, to),
			indent,
		]);
	test("a line is parted after a word, and a word that is longer than a row where it must be", () => {
		expect(rows("one two three", 80)).toEqual([
			["one two ", 0],
			["three", 0],
		]);
		// A word that has no room is not begun, and the blanks before it stay where they are.
		expect(rows("one two   three", 105)).toEqual([
			["one two   ", 0],
			["three", 0],
		]);
		expect(rows("one two   three", 85)).toEqual([
			["one two   ", 0],
			["three", 0],
		]);
		expect(rows("one two three", 105)).toEqual([
			["one two ", 0],
			["three", 0],
		]);
		expect(rows("ACGUACGUACGU", 50)).toEqual([
			["ACGUA", 0],
			["CGUAC", 0],
			["GU", 0],
		]);
		// After "a" it would leave most of the row empty.
		expect(rows("a ACGUACGUACGU", 80)).toEqual([
			["a ACGUAC", 0],
			["GUACGU", 0],
		]);
		expect(rows("one two", 70)).toEqual([["one two", 0]]);
		expect(rows("one two", undefined)).toEqual([["one two", 0]]);
		expect(rows("", 50)).toEqual([["", 0]]);
	});
	test("what goes on stands under where the line begins, and has at least half of the room", () => {
		expect(rows("  ab cd ef gh", 80)).toEqual([
			["  ab cd ", 0],
			["ef gh", 20],
		]);
		expect(rows(`${" ".repeat(30)}abcdefgh`, 100)[1][1]).toBe(50);
	});
	test("every letter is in one row, no row is wider than the room but for spaces at its end, and a place is in the row it begins", () => {
		for (const text of [...LETTERS_MADE, "样本 ".repeat(40)])
			for (const room of [30, 95, 240, 1000]) {
				const line = lineOf(text, words);
				const rows = rowsOf(line, room);
				let at = 0;
				for (const [i, { from, to, indent }] of rows.entries()) {
					expect(from).toBe(at);
					expect(to > from || text === "").toBe(true);
					at = to;
					const end = text.slice(from, to).trimEnd().length + from;
					const isOne = beside(line, from, 1) >= end;
					const width = xOf(line, end) - xOf(line, from) + indent;
					expect(isOne || width <= room + 0.02, `${text} in ${room}`).toBe(
						true,
					);
					expect(rowAt(rows, from)).toBe(i);
				}
				expect(at).toBe(text.length);
				expect(rowAt(rows, text.length)).toBe(rows.length - 1);
			}
	});
	test("a line is laid out once, and no more of it than is shown", () => {
		const layout = new Layout(words, 100);
		const item = { text: "x".repeat(SHOWN + 5) };
		const laid = layout.of(item);
		expect(layout.of(item)).toBe(laid);
		expect(laid.isShort).toBe(true);
		expect(laid.line.text.length).toBe(SHOWN);
		expect(layout.widest).toBe(SHOWN * 10);
		expect(layout.of({ text: "ab", cut: true }).isShort).toBe(true);
		expect(layout.of({ text: "ab" }).isShort).toBe(false);
		expect(layout.widest).toBe(SHOWN * 10);
	});
});

test.describe("where the view stands", () => {
	/** Of ten lines each third has three rows. */
	const heightOf = (line: number) => (line % 3 === 2 ? 54 : 18);
	const all = Array.from({ length: 10 }, (_, line) => heightOf(line));
	const long = all.reduce((sum, height) => sum + height, 0);
	const depth = ({ line, into }: { line: number; into: number }) =>
		all.slice(0, line).reduce((sum, height) => sum + height, into);

	test("it moves by pixels, whatever the lines take, and not over the beginning", () => {
		for (let from = 0; from < long; from += 7)
			for (const by of [-400, -60, -1, 0, 1, 17, 18, 60]) {
				const start = moved(START, from, 10, heightOf);
				expect(depth(start)).toBe(from);
				const next = moved(start, by, 10, heightOf);
				expect(depth(next)).toBe(Math.max(from + by, 0));
				expect(compared(next, start)).toBeGreaterThanOrEqual(
					by < 0 ? -Infinity : 0,
				);
				if (next.line < 9) expect(next.into).toBeLessThan(all[next.line]);
			}
	});
	test("at the end the last line is at the foot, and what has room is shown from the beginning", () => {
		for (const room of [10, 18, 50, 100, 200])
			expect(depth(endOf(10, room, heightOf))).toBe(long - room);
		// Where its room ends between two lines it begins with a line, and not behind one.
		expect(endOf(10, 18, heightOf)).toEqual({ line: 9, into: 0 });
		expect(endOf(10, long, heightOf)).toEqual(START);
		expect(endOf(10, 999, heightOf)).toEqual(START);
		expect(endOf(0, 100, heightOf)).toEqual(START);
	});
	test("so many lines are in sight, parts of them too", () => {
		expect(linesIn(START, 36, 10, heightOf)).toBe(2);
		expect(linesIn(START, 36 + 27, 10, heightOf)).toBe(2.5);
		expect(linesIn({ line: 2, into: 27 }, 27, 10, heightOf)).toBe(0.5);
		expect(linesIn({ line: 9, into: 0 }, 500, 10, heightOf)).toBe(1);
		expect(linesIn(START, 50, 0, heightOf)).toBe(0);
	});
	test("a place is so far below the head of the view, or not in it", () => {
		const top = { line: 2, into: 18 };
		const below = (line: number, into = 0) =>
			belowTop(top, { line, into }, 60, heightOf);
		expect(below(2, 18)).toBe(0);
		expect(below(2, 36)).toBe(18);
		expect(below(3)).toBe(36);
		expect(below(4)).toBe(54);
		expect(below(5)).toBeUndefined();
		expect(below(2)).toBeUndefined();
		expect(below(1)).toBeUndefined();
		// Far away it is not counted line by line.
		let asked = 0;
		const counted = (line: number) => {
			asked++;
			return heightOf(line);
		};
		expect(
			belowTop(START, { line: 5_000_000, into: 0 }, 60, counted),
		).toBeUndefined();
		expect(asked).toBeLessThan(10);
	});
});

test.describe("words in it", () => {
	test("they are found as the service finds them", () => {
		expect(hitsIn("Loss loss LOSS", "loss")).toEqual([
			[0, 4],
			[5, 9],
			[10, 14],
		]);
		// The two signs for a millionth look the same, and a T is no U in a text.
		expect(hitsIn("5 \u00b5M", "\u03bcm")).toEqual([[2, 4]]);
		expect(hitsIn("ACGUACGU", "ACGT")).toEqual([]);
		expect(hitsIn("aaaa", "aa")).toEqual([
			[0, 2],
			[2, 4],
		]);
		expect(hitsIn("abc", "")).toEqual([]);
		// Small letters that are more of them: no place could be told.
		expect(hitsIn("\u0130 loss", "loss")).toEqual([]);
	});
	test("a line is named by its number, and only where there is one", () => {
		const named = (words: string) => lineNamed(words, 1200);
		expect(["line 120", "Line 120", ":120", "120", "L120"].map(named)).toEqual([
			119, 119, 119, 119, 119,
		]);
		expect(named("1,200")).toBe(1199);
		// What begins with a colon names a line in any case.
		expect(named(":1201")).toBe(1199);
		expect([":", " :12", ":x"].map(isNumber)).toEqual([true, true, true]);
		expect(["12", "a:1", "line 3"].map(isNumber)).toEqual([
			false,
			false,
			false,
		]);
		for (const words of [
			":",
			":0",
			":a",
			"0",
			"1201",
			"line",
			"12a",
			"",
			"1.5",
			"lines 12",
		])
			expect(named(words)).toBeUndefined();
	});
	test("from one to the next, and round", () => {
		const found = { find: "x", lines: [3, 8, 20], before: 0, total: 3 };
		const next = (line: number, way: 1 | -1) => stepFrom(found, line, way, 40);
		const to = (...lines: number[]) => lines.map((to) => ({ to }));
		expect([0, 3, 7, 8, 20, 30].map((line) => next(line, 1))).toEqual(
			to(3, 8, 8, 20, 3, 3),
		);
		expect([0, 3, 7, 8, 20, 30].map((line) => next(line, -1))).toEqual(
			to(20, 20, 3, 3, 8, 20),
		);
		const one = { ...found, lines: [5], total: 1 };
		expect([1, -1].map((way) => stepFrom(one, 5, way as 1, 40))).toEqual(
			to(5, 5),
		);
	});
	test("where only some of what was found is here, the others are asked for", () => {
		// The third to the fifth of nine, in a file of a hundred lines.
		const found = { find: "x", lines: [30, 40, 50], before: 2, total: 9 };
		const next = (line: number, way: 1 | -1) => stepFrom(found, line, way, 99);
		expect([30, 50, 70].map((line) => next(line, 1))).toEqual([
			{ to: 40 },
			{ near: 51 },
			{ near: 71 },
		]);
		expect([50, 30, 10].map((line) => next(line, -1))).toEqual([
			{ to: 40 },
			{ near: 29 },
			{ near: 9 },
		]);
		// What lies between a line and those that are here may have others.
		expect([0, 10, 25].map((line) => next(line, 1))).toEqual([
			{ near: 1 },
			{ near: 11 },
			{ near: 26 },
		]);
		expect([51, 52, 99].map((line) => next(line, -1))).toEqual([
			{ to: 50 },
			{ near: 51 },
			{ near: 98 },
		]);
		// Round the ends.
		const ends = { ...found, lines: [80, 90], before: 7 };
		expect(stepFrom(ends, 90, 1, 99)).toEqual({ near: 0, end: 0 });
		const begins = { ...found, lines: [5, 6], before: 0 };
		expect(stepFrom(begins, 5, -1, 99)).toEqual({ near: 99, end: -1 });
		// From the first line there is none before, and from behind the last of them none after.
		expect(stepFrom(found, 0, -1, 99)).toEqual({ near: 99, end: -1 });
		expect(stepFrom(found, 99, 1, 99)).toEqual({ near: 0, end: 0 });
		expect(stepFrom(ends, 0, -1, 99)).toEqual({ to: 90 });
		expect(stepFrom(ends, 95, 1, 99)).toEqual({ near: 0, end: 0 });
		expect(stepFrom(ends, 95, -1, 99)).toEqual({ to: 90 });
		expect([30, 50, 45, 7].map((line) => nthOf(found, line))).toEqual([
			2, 4, -1, -1,
		]);
	});
	test("of several in a line each is counted, as the line has them", () => {
		const hits = [
			[4, 6],
			[9, 11],
			[20, 22],
		] as const;
		const found = {
			find: "x",
			lines: [3, 8, 12],
			before: 10,
			total: 40,
			times: [1, 3, 2],
			timesBefore: 15,
			timesTotal: 90,
		};
		const at = (line: number, letter: number, all = hits.slice(0, 3)) =>
			whichOf(found, line, letter, all);
		expect([at(3, 0, []), at(8, 4), at(8, 9), at(8, 20)]).toEqual([
			16, 17, 18, 19,
		]);
		// Between two it is the one before, and before the first of a line that one.
		expect([at(8, 0), at(8, 8), at(8, 99), at(12, 4)]).toEqual([
			17, 17, 19, 20,
		]);
		expect([at(4, 4), at(99, 4)]).toEqual([undefined, undefined]);
		// Where each line has one the service does not say so.
		expect(
			whichOf({ ...found, times: undefined, timesBefore: 10 }, 12, 9, hits),
		).toBe(14);
	});
	test("wherever somebody is, they come to the nearest one, and after two questions at most", () => {
		const all = [3, 4, 9, 10, 11, 12, 30, 31, 55, 70, 71, 72, 73, 74, 90];
		/** As the service answers, which names only six of them. */
		const around = (near: number) => {
			const before = Math.max(
				Math.min(all.filter((at) => at < near).length - 3, all.length - 6),
				0,
			);
			const lines = all.slice(before, before + 6);
			return { find: "x", lines, before, total: all.length };
		};
		const wrong: string[] = [];
		for (const from of [0, 20, 40, 99])
			for (let line = -1; line <= 100; line++)
				for (const way of [1, -1] as const) {
					if (way > 0 ? line > 99 : line < 0) continue;
					let found = around(from);
					let step = stepFrom(found, line, way, 99);
					let asked = 0;
					for (; !("to" in step) && asked < 5; asked++) {
						found = around(step.near);
						const { end } = step;
						step =
							end === undefined
								? stepFrom(found, line, way, 99)
								: { to: found.lines.at(end) ?? -1 };
					}
					const next =
						way > 0
							? (all.find((at) => at > line) ?? all[0])
							: (all.filter((at) => at < line).pop() ?? all.at(-1));
					if (!("to" in step) || step.to !== next || asked > 2)
						wrong.push(`${line} ${way} from ${from}: ${JSON.stringify(step)}`);
				}
		expect(wrong).toEqual([]);
	});
	test("a line can have it many times", () => {
		const hits = [
			[2, 5],
			[9, 12],
			[20, 23],
		] as const;
		expect(placeIn(hits, "first")).toEqual([2, 5]);
		expect(placeIn(hits, "last")).toEqual([20, 23]);
		expect(placeIn(hits, { after: 2 })).toEqual([9, 12]);
		expect(placeIn(hits, { after: 20 })).toBeUndefined();
		expect(placeIn(hits, { before: 20 })).toEqual([9, 12]);
		expect(placeIn(hits, { before: 2 })).toBeUndefined();
		expect(placeIn([], "first")).toBeUndefined();
	});
	test("files of words are wrapped, and code and data are not", () => {
		for (const name of ["train.log", "README", "a/b/report.MD", "slurm-12.out"])
			expect(isWords(name), name).toBe(true);
		for (const name of ["a.py", "results.json", "x.fasta", "notes.v2/run.sh"])
			expect(isWords(name), name).toBe(false);
	});
	test("a log says by its colours when something went wrong, and nothing else has one", () => {
		const tones = (text: string) =>
			tonesOf(text).map(
				([from, to, tone]) => `${text.slice(from, to)} ${tone}`,
			);
		expect(tones("2026-07-04 09:31:38 WARN  Record RNA-7")).toEqual([
			"2026-07-04 09:31:38 quiet",
			"WARN warning",
		]);
		expect(tones("[2026-07-04T09:31:38.120Z] ERROR: no space")).toEqual([
			"[2026-07-04T09:31:38.120Z] quiet",
			"ERROR danger",
		]);
		expect(tones("INFO epoch 3")).toEqual(["INFO quiet"]);
		expect(tones("Traceback (most recent call last):")).toEqual([
			"Traceback (most recent call last): danger",
		]);
		expect(tones("torch.cuda.OutOfMemoryError: CUDA out of memory")).toEqual([
			"torch.cuda.OutOfMemoryError danger",
		]);
		expect(tones("KeyboardInterrupt")).toEqual(["KeyboardInterrupt danger"]);
		for (const text of [
			"epoch 3, the error is small, ErrorRate 0.2",
			"wrote results/ERROR/log and a-WARN-b",
			"wrote out/ERROR and my_ERROR",
			"2026-07-04x and 10:22",
			"",
			`${"x".repeat(300)} ERROR`,
		])
			expect(tones(text), text).toEqual([]);
		expect(
			["a.log", "slurm-12.out", "logs/stderr", "x.py", "a.csv"].map(isLogged),
		).toEqual([true, true, true, false, false]);
	});
	test("a double press takes a row of digits, however long it is", () => {
		const long = `x = ${"01".repeat(1500)};`;
		for (const at of [4, 1504, 3004])
			expect(wordAt(long, at)).toEqual([4, 3004]);
	});
	test("a double press takes a word, and the keys go by words", () => {
		const text = "loss = f(RNA_012), 5 µM";
		const word = (at: number) => text.slice(...wordAt(text, at));
		expect([0, 2, 4, 9, 11, 16].map(word)).toEqual([
			"loss",
			"loss",
			"loss",
			"RNA_012",
			"RNA_012",
			"RNA_012",
		]);
		expect(word(17)).toBe("),");
		expect(word(6)).toBe(" ");
		expect(word(99)).toBe("µM");
		expect(wordAt("", 3)).toEqual([0, 0]);
		// However long it is.
		const sequence = `id ${"ACGU".repeat(5000)} end`;
		for (const isOfWords of [true, false])
			expect(wordAt(sequence, 9000, isOfWords)).toEqual([3, 20_003]);
		// A path begins with its root, and an address is none.
		const path = (text: string, at: number) =>
			text.slice(...wordAt(text, at, true));
		expect(path('File "/opt/conda/a_b.py", line', 9)).toBe("/opt/conda/a_b.py");
		expect(path("wrote ~/runs/3/loss.png.", 20)).toBe("~/runs/3/loss.png");
		expect(path("see ../data/a.csv", 12)).toBe("../data/a.csv");
		expect(path("https://a.org/b", 10)).toBe("a.org/b");
		expect(path("w/o and 3 / 4", 2)).toBe("w/o");
		expect(path("3 / 4", 2)).toBe("/");
		// A number is whole, and a name too where the file is of words.
		const all = (text: string, isOfWords: boolean) => [
			...new Set(
				Array.from({ length: text.length }, (_, at) =>
					text.slice(...wordAt(text, at, isOfWords)),
				),
			),
		];
		expect(
			all("loss 1.1763, lr 3.0e-04.", true).filter((w) => /\d/.test(w)),
		).toEqual(["1.1763", "3.0e-04"]);
		expect(all("lr=3.0e-04", false)).toEqual(["lr", "3.0e-04"]);
		expect(all("x-1.5*RNA_012+12ab", false)).toEqual([
			"x",
			"1.5",
			"RNA_012",
			"12ab",
		]);
		expect(
			all("(RNA-7916) runs/a/loss.png 2026-07-04, done.", true).filter((w) =>
				/\w/.test(w),
			),
		).toEqual(["RNA-7916", "runs/a/loss.png", "2026-07-04", "done"]);
		const long = `${"ACGU ".repeat(20_000)}RNA-7 ${"ACGU ".repeat(20_000)}`;
		const from = long.indexOf("RNA-7");
		expect(wordAt(long, from + 1, true)).toEqual([from, from + 5]);
		const goes = (from: number, way: 1 | -1) => {
			const places = [];
			for (let at = from; ; ) {
				const next = wordFrom(text, at, way);
				if (next === at) return places;
				places.push(next);
				at = next;
			}
		};
		expect(goes(0, 1)).toEqual([4, 8, 16, 20, 23]);
		expect(goes(99, -1)).toEqual([21, 19, 9, 7, 0]);
	});
});

test.describe("what is selected", () => {
	test("whole lines are left at the last of them", () => {
		const from = { line: 3, at: 0 };
		const held = (line: number, at: number) =>
			lineHeld({ from, to: { line, at } });
		expect([
			held(4, 0),
			held(6, 0),
			held(4, 1),
			held(3, 0),
			held(1, 0),
		]).toEqual([3, 5, 4, 3, 1]);
	});
	const from = { line: 2, at: 4 };
	const to = { line: 5, at: 3 };
	test("is the same from whichever end it was drawn", () => {
		expect(sorted({ from: to, to: from })).toEqual({ from, to });
		for (const stretch of [
			{ from, to },
			{ from: to, to: from },
		]) {
			expect(linesOf(stretch)).toBe(4);
			expect([1, 2, 3, 5, 6].map((line) => partOf(stretch, line))).toEqual([
				undefined,
				{ from: 4, to: END, isOn: true },
				{ from: 0, to: END, isOn: true },
				{ from: 0, to: 3, isOn: false },
				undefined,
			]);
		}
	});
	test("a line with its end is one line, and nothing of the next", () => {
		const line = { from: { line: 2, at: 0 }, to: { line: 3, at: 0 } };
		expect(linesOf(line)).toBe(1);
		expect(partOf(line, 3)).toBeUndefined();
		expect(linesOf({ from, to: from })).toBe(1);
		expect(partOf({ from, to: from }, 2)).toBeUndefined();
	});
	test("two of them together go from the first place to the last", () => {
		const other = { from: { line: 0, at: 9 }, to: { line: 2, at: 5 } };
		expect(joined({ from, to }, other)).toEqual({ from: other.from, to });
		expect(joined(other, { from, to })).toEqual({ from: other.from, to });
	});
});

test.describe("the lines that are here", () => {
	const dev = { version: 1, added: 0, readAs: "utf-8 lf" };
	const made = readsOf(TEXTS.long, {
		wait: 0,
		state: "current",
		notes: () => [],
		readAs: () => dev.readAs,
		version: () => dev.version,
		added: () => dev.added,
	});
	let asked: Parameters<ReadText>[0][] = [];
	const read: ReadText = (query) => {
		asked.push(query);
		return made(query);
	};
	const nothing = () => {};
	const opens = async (onOther = async (_isFile: boolean) => {}) => {
		Object.assign(dev, { version: 1, added: 0, readAs: "utf-8 lf" });
		const first = await made({ from: 0, limit: PAGE });
		asked = [];
		return new Lines(read, first, onOther);
	};

	test("a copy has every line as long as it is, and asks only for those that were cut", async () => {
		const lines = await opens();
		expect(lines.itemAt(1)?.cut).toBe(true);
		const texts = await lines.textOf(0, 3);
		expect(texts).toEqual([0, 1, 2, 3].map(TEXTS.long.line));
		expect(asked.every(({ whole, version }) => whole && version)).toBe(true);
		asked = [];
		expect(await lines.textOf(3, 3)).toEqual(['  "model": "probe-7",']);
		expect(asked).toEqual([]);
	});

	test("no more is copied than a clipboard takes", async () => {
		const letters = COPIED_AT_MOST / 2;
		const page: TextPage = {
			...(await made({ from: 0, limit: 1 })),
			lines: ["a", "b"].map((letter) => ({ text: letter.repeat(letters) })),
			lines_in_file: 2,
		};
		const lines = new Lines(async () => page, page, nothing as never);
		expect((await lines.textOf(0, 0))[0].length).toBe(letters);
		await expect(lines.textOf(0, 1)).rejects.toThrow(TOO_MUCH);
	});

	test("those far from what is seen go again, and come back when they are needed", async () => {
		const first = await readsOf(TEXTS.huge, {
			wait: 0,
			state: "current",
			notes: () => [],
			readAs: () => "utf-8 lf",
			version: () => 1,
			added: () => 0,
		})({ from: 0, limit: PAGE });
		const lines = new Lines(
			async ({ from, limit }) => ({
				...first,
				from,
				lines: Array.from({ length: limit }, (_, i) => ({
					text: `${from + i}`,
				})),
			}),
			first,
			async () => {},
		);
		for (let at = 0; at < 30_000; at += PAGE) {
			lines.wants(at, at + PAGE - 1);
			await new Promise((done) => setTimeout(done));
			expect(lines.itemAt(at)).toBeDefined();
		}
		expect(lines.here().length).toBeLessThan(10_001);
		expect(lines.itemAt(0)).toBeUndefined();
		expect(lines.itemAt(29_900)?.text).toBe("29900");
		lines.wants(0, 10);
		await expect.poll(() => lines.itemAt(0)?.text).toBe("0");
	});

	test("it is read on in the version that is shown, and says when the file goes on", async () => {
		const lines = await opens();
		let heard = 0;
		lines.subscribe(() => heard++);
		expect(lines.hasMore).toBe(false);
		expect(await lines.readsOn(nothing)).toBeUndefined();
		dev.added = 300;
		const { total } = await lines.finds("epoch");
		// Of what has come since nothing is told before it is here.
		expect(total).toBe(0);
		expect([lines.total, lines.hasMore, heard]).toEqual([6, true, 1]);
		// Whoever shows it is told before it has changed.
		let was = 0;
		expect(
			await lines.readsOn(() => {
				was = lines.total;
			}),
		).toMatchObject({ lines_in_file: 306 });
		expect(was).toBe(6);
		expect([lines.total, lines.hasMore]).toEqual([306, false]);
		// The last one can have been written only in part before.
		expect(asked.at(-1)).toMatchObject({ from: 5 });
		expect(lines.itemAt(100)?.text).toContain("epoch");
		const found = await lines.finds("epoch");
		expect(found.total).toBe(300);
		// Those that have it are more by then too, where only they are shown.
		const only = lines.only(found);
		dev.added = 310;
		await lines.readsOn(nothing);
		await lines.finds("epoch");
		expect([only.total, lines.only(found) === only]).toEqual([310, true]);
	});

	test("where only those that have it are shown, the last one is as it was written in the end", async () => {
		let texts = ["epoch 1", "epoch 2, lo"];
		const read: ReadText = async ({ from, limit }) => ({
			...(await made({ from: 0, limit: 1 })),
			ref: { uri: "a" },
			more: false,
			from,
			lines: texts.map((text, at) => ({ text, at })).slice(from, from + limit),
			lines_in_file: texts.length,
			found: texts.map((_, at) => at),
			found_before: 0,
			found_total: texts.length,
		});
		const lines = new Lines(
			read,
			await read({ from: 0, limit: 9 }),
			nothing as never,
		);
		const only = lines.only(await lines.finds("epoch"));
		only.wants(0, 1);
		await expect.poll(() => only.itemAt(1)?.text).toBe("epoch 2, lo");
		texts = ["epoch 1", "epoch 2, loss 0.4"];
		await lines.finds("epoch");
		expect(only.itemAt(1)?.text).toBe("epoch 2, loss 0.4");
		// And where there are more of them.
		texts = ["epoch 1", "epoch 2, loss 0.4, done", "epoch 3"];
		await lines.finds("epoch");
		expect([1, 2].map((at) => only.itemAt(at)?.text)).toEqual(texts.slice(1));
	});

	test("another file is never read on, and says so once", async () => {
		let others = 0;
		const lines = await opens(async () => {
			others++;
		});
		dev.version = 2;
		await expect(lines.finds("a")).rejects.toThrow("changed meanwhile");
		await expect(lines.readsOn(nothing)).rejects.toThrow("changed meanwhile");
		expect([others, lines.total]).toEqual([1, 6]);
	});

	test("one that is read in another way by now has none of its lines left, and is no other file", async () => {
		const others: boolean[] = [];
		const lines = await opens(async (isFile) => void others.push(isFile));
		// As with the first end of a line behind a progress bar, or the first letter that is not in UTF-8.
		Object.assign(dev, { added: 2, readAs: "cp1252 lf" });
		expect(await lines.readsOn(nothing)).toBeUndefined();
		expect([others, lines.total]).toEqual([[false], 6]);
	});

	test("lines of two files never stand together, also where one comes between two reads", async () => {
		let others = 0;
		const file = { of: "old", next: [] as string[] };
		const texts: { [of: string]: readonly string[] } = {
			old: ["run 1", "a", "b"],
			grown: ["run 1", "a", "b", "c"],
			other: ["run 2", "x", "y", "z", "w"],
		};
		const read: ReadText = async ({ version, from, limit }) => {
			const isOlder = version === "old" && file.of === "grown";
			const of = isOlder ? version : file.of;
			// The run is started again over its log as soon as it has been said that this one goes on.
			file.of = file.next.shift() ?? file.of;
			return {
				...(await made({ from: 0, limit: 1 })),
				ref: { uri: of },
				...(isOlder && { more: true }),
				from,
				lines: texts[of].slice(from, from + limit).map((text) => ({ text })),
				lines_in_file: texts[of].length,
			};
		};
		const lines = new Lines(
			read,
			await read({ from: 0, limit: PAGE }),
			async () => void others++,
		);
		Object.assign(file, { of: "grown", next: ["other"] });
		await expect(lines.readsOn(nothing)).rejects.toThrow("changed meanwhile");
		expect(others).toBe(1);
		expect([0, 1, 2].map((at) => lines.itemAt(at)?.text)).toEqual(texts.old);
	});

	test("the last line is whole again once it is longer", async () => {
		let text = "x".repeat(3000);
		const read: ReadText = async ({ version, from, whole }) => {
			const isOlder = version !== undefined && version !== `${text.length}`;
			return {
				...(await made({ from: 0, limit: 1 })),
				ref: { uri: isOlder ? version : `${text.length}` },
				...(isOlder && { more: true }),
				from,
				lines: [whole ? { text } : { text: text.slice(0, 2000), cut: true }],
				lines_in_file: 1,
				longest: isOlder ? 1900 : 2000,
				size: text.length,
			};
		};
		const first = await read({ from: 0, limit: PAGE });
		const lines = new Lines(read, { ...first, longest: 1900 }, async () => {});
		lines.wantsWhole([0]);
		await expect.poll(() => lines.itemAt(0)?.text.length).toBe(3000);
		text = "x".repeat(3500);
		await lines.readsOn(nothing);
		// Nobody asks again for what they have opened.
		await expect.poll(() => lines.itemAt(0)?.text.length).toBe(3500);
		// Nor is there less room for it, or to copy than there is.
		expect([lines.longest, lines.size]).toEqual([2000, 3500]);
	});

	test("a line that is longer than is given is as whole as it can be, once all was asked for", async () => {
		const made = { text: "x".repeat(2000), cut: true };
		const first: TextPage = {
			ref: { uri: "a" },
			state: "current",
			notes: [],
			read_as: "utf-8 lf",
			lines_in_file: 1,
			longest: 2000,
			from: 0,
			lines: [made],
		};
		let asks = 0;
		const lines = new Lines(
			async () => {
				asks++;
				return first;
			},
			first,
			async () => {},
		);
		expect(lines.isAll(0)).toBe(false);
		lines.wantsWhole([0]);
		await expect.poll(() => lines.isAll(0)).toBe(true);
		lines.wantsWhole([0]);
		await new Promise((done) => setTimeout(done, 50));
		expect(asks).toBe(1);
	});

	test("an answer that was on its way while the file was read on is asked for again", async () => {
		Object.assign(dev, { version: 1, added: 0 });
		const first = await made({ from: 0, limit: PAGE });
		const late: ((page: TextPage) => void)[] = [];
		let isHeld = false;
		const lines = new Lines(
			(query) =>
				isHeld && query.find
					? new Promise((done) => late.push(done))
					: made(query),
			first,
			async () => {},
		);
		isHeld = true;
		const found = lines.finds("epoch");
		const old = await made({
			version: first.ref.uri,
			from: 0,
			limit: 1,
			find: "epoch",
		});
		dev.added = 50;
		await lines.readsOn(nothing);
		isHeld = false;
		late[0](old);
		expect((await found).total).toBe(50);
	});
});
