// What is selected in a record, and the keys that change it (`src/viewers/structure/selection.ts`, `pickKeys.ts`).
import { expect, test } from "@playwright/test";
import {
	everything,
	pressed,
	type RecordFacts,
} from "../src/viewers/structure/pickKeys";
import {
	cleared,
	isLost,
	joined,
	movedTo,
	NOTHING,
	type Picked,
	picked,
	positionsIn,
	stretchedTo,
	toggled,
} from "../src/viewers/structure/selection";

// GGCAAAAGCC with (((....))): a stem of three pairs and a hairpin loop of four.
const PAIRS = new Map([
	[1, 10],
	[2, 9],
	[3, 8],
	[8, 3],
	[9, 2],
	[10, 1],
]);
const hairpin: RecordFacts = {
	sequence: "GGCAAAAGCC",
	partnerOf: (position) => PAIRS.get(position),
	partOf: (position) =>
		PAIRS.has(position)
			? [
					[1, 3],
					[8, 10],
				]
			: [[4, 7]],
};
/** After these keys, from here. "Shift+" stands before a key that is pressed with it. */
function after(from: Picked, ...keys: string[]): Picked {
	return keys.reduce((now, name) => {
		const shiftKey = name.startsWith("Shift+");
		const result = pressed(
			now,
			{ key: name.replace("Shift+", ""), shiftKey },
			hairpin,
		);
		if (!result || "why" in result)
			throw new Error(`${name}: ${result?.why ?? "nothing"}`);
		return result.now;
	}, from);
}
const at = (position: number) => movedTo(NOTHING, [position, position]);

test("ranges that overlap or touch are one, and stand in order", () => {
	expect(
		joined([
			[8, 9],
			[1, 2],
			[3, 4],
			[9, 12],
		]),
	).toEqual([
		[1, 4],
		[8, 12],
	]);
	expect(joined([])).toEqual([]);
	expect(
		positionsIn([
			[1, 2],
			[5, 5],
		]),
	).toEqual([1, 2, 5]);
});

test("a base is added, and taken out of the middle of a run", () => {
	const three = stretchedTo(picked([4, 4]), 6);
	const split = toggled(three, [5, 5]);
	expect(split.ranges).toEqual([
		[4, 4],
		[6, 6],
	]);
	expect(toggled(split, [5, 5]).ranges).toEqual([[4, 6]]);
	expect(toggled(picked([3, 3]), [3, 3]).ranges).toEqual([]);
});

test("a run grows from where it began to either side, and what was selected beside it stays", () => {
	const two = toggled(stretchedTo(picked([1, 1]), 2), [5, 5]);
	expect(stretchedTo(two, 7).ranges).toEqual([
		[1, 2],
		[5, 7],
	]);
	// Over the other run and back again, the other one is as it was.
	const over = stretchedTo(two, 1);
	expect(over.ranges).toEqual([[1, 5]]);
	expect(stretchedTo(over, 6).ranges).toEqual([
		[1, 2],
		[5, 6],
	]);
});

test("the arrows move the cursor and select nothing; with Shift they select from where it stood", () => {
	expect(after(at(4), "ArrowRight", "ArrowRight")).toMatchObject({
		ranges: [],
		cursor: [6, 6],
	});
	expect(after(at(4), "Shift+ArrowRight", "Shift+ArrowRight").ranges).toEqual([
		[4, 6],
	]);
	expect(
		after(at(4), "Shift+ArrowRight", "Shift+ArrowLeft", "Shift+ArrowLeft")
			.ranges,
	).toEqual([[3, 4]]);
	// Once the cursor has moved by itself, Shift begins anew there.
	expect(
		after(at(1), "Shift+ArrowRight", "ArrowRight", "ArrowRight").ranges,
	).toEqual([[1, 2]]);
	expect(
		after(
			at(1),
			"Shift+ArrowRight",
			"ArrowRight",
			"ArrowRight",
			"Shift+ArrowRight",
		).ranges,
	).toEqual([[4, 5]]);
});

test("the cursor stays in the sequence", () => {
	expect(after(at(4), "PageDown").cursor).toEqual([10, 10]);
	expect(after(at(4), "PageUp").cursor).toEqual([1, 1]);
	expect(after(at(4), "End").cursor).toEqual([10, 10]);
	expect(after(at(4), "Shift+Home").ranges).toEqual([[1, 4]]);
	const why = (position: number, key: string, shiftKey = false) =>
		pressed(at(position), { key, shiftKey }, hairpin);
	for (const key of ["ArrowLeft", "PageUp", "Home"])
		expect(why(1, key)).toEqual({ why: "G1 is the first base" });
	expect(why(10, "ArrowRight", true)).toEqual({ why: "C10 is the last base" });
});

test("N goes to where the next stem or loop begins, and Shift+N back", () => {
	expect(after(at(2), "n").cursor).toEqual([4, 4]);
	expect(after(at(2), "n", "n").cursor).toEqual([8, 8]);
	expect(pressed(at(9), { key: "n", shiftKey: false }, hairpin)).toEqual({
		why: "This is the last stem or loop",
	});
	// First to where this one begins, as a word goes back in a text.
	expect(after(at(6), "Shift+N").cursor).toEqual([4, 4]);
	expect(after(at(6), "Shift+N", "Shift+N").cursor).toEqual([1, 1]);
	expect(pressed(at(1), { key: "N", shiftKey: true }, hairpin)).toEqual({
		why: "This is the first stem or loop",
	});
	// What is selected stays.
	expect(after(at(2), "s", "n").ranges).toHaveLength(2);
});

test("up and down go to the partner and back, and say it where there is none", () => {
	expect(after(at(2), "ArrowUp").cursor).toEqual([9, 9]);
	expect(after(at(2), "ArrowUp", "ArrowDown").cursor).toEqual([2, 2]);
	expect(pressed(at(5), { key: "ArrowUp", shiftKey: false }, hairpin)).toEqual({
		why: "A5 is not paired",
	});
});

test("S takes the whole stem or loop, Shift+S adds it, and Shift with an arrow adds to it from where the cursor is", () => {
	const stem = after(at(9), "s");
	expect(stem).toMatchObject({
		ranges: [
			[1, 3],
			[8, 10],
		],
		cursor: [9, 9],
	});
	expect(stretchedTo(stem, 7).ranges).toEqual([
		[1, 3],
		[7, 10],
	]);
	// Nothing of it is lost, whichever way.
	expect(after(stem, "Shift+ArrowRight", "Shift+ArrowLeft").ranges).toEqual(
		stem.ranges,
	);
	expect(after(at(5), "s").ranges).toEqual([[4, 7]]);
	expect(after(movedTo(picked([1, 1]), [5, 5]), "Shift+S").ranges).toEqual([
		[1, 1],
		[4, 7],
	]);
	expect(after(at(5), "Shift+S").ranges).toEqual([[4, 7]]);
	expect(
		pressed(after(at(5), "s"), { key: "s", shiftKey: false }, hairpin),
	).toEqual({ why: "This stem or loop is selected already" });
	// Where all of it is selected it is taken out again, and nothing else is.
	expect(after(at(5), "s", "Shift+S").ranges).toEqual([]);
	const both = after(stem, "ArrowLeft", "ArrowLeft", "Shift+S");
	expect(both.ranges).toEqual([[1, 10]]);
	expect(after(both, "Shift+S")).toMatchObject({
		ranges: stem.ranges,
		cursor: [7, 7],
	});
});

test("P adds the partners, and says it where there are none to add", () => {
	expect(after(at(2), "Enter", "p").ranges).toEqual([
		[2, 2],
		[9, 9],
	]);
	const p = { key: "p", shiftKey: false };
	expect(pressed(at(2), p, hairpin)).toEqual({
		why: "Select bases first: P adds their partners",
	});
	expect(pressed(picked([5, 5]), p, hairpin)).toEqual({
		why: "None of the selected bases is paired",
	});
	expect(pressed(after(at(2), "s"), p, hairpin)).toEqual({
		why: "Their partners are selected already",
	});
});

test("Enter takes the base or the run under the cursor alone, Space adds one", () => {
	expect(after(after(at(2), "s"), "ArrowRight", "Enter").ranges).toEqual([
		[3, 3],
	]);
	expect(after(movedTo(NOTHING, [4, 7]), "Enter").ranges).toEqual([[4, 7]]);
	expect(after(at(2), "Enter", "ArrowRight", "ArrowRight", " ").ranges).toEqual(
		[
			[2, 2],
			[4, 4],
		],
	);
});

test("Space adds all of the run that the cursor is on, and takes it out where all of it is selected", () => {
	const run = movedTo(picked([9, 9]), [4, 7]);
	const added = after(run, " ");
	expect(added).toMatchObject({
		ranges: [
			[4, 7],
			[9, 9],
		],
		cursor: [4, 7],
	});
	expect(after(added, " ").ranges).toEqual([[9, 9]]);
	// Where a part of it is selected the rest is added.
	const some = movedTo(picked([5, 5]), [4, 7]);
	expect(after(some, " ").ranges).toEqual([[4, 7]]);
	const more = movedTo(picked([2, 9]), [4, 7]);
	expect(after(more, " ").ranges).toEqual([
		[2, 3],
		[8, 9],
	]);
});

test("what Shift takes back of its own run is not lost, and anything else of more than one base is", () => {
	const run = stretchedTo(picked([2, 2]), 9);
	expect(isLost(run, stretchedTo(run, 4))).toBe(false);
	expect(isLost(run, stretchedTo(run, 1))).toBe(false);
	expect(isLost(run, picked([2, 2]))).toBe(true);
	expect(isLost(run, toggled(run, [5, 5]))).toBe(false);
	expect(isLost(run, toggled(run, [5, 6]))).toBe(true);
	expect(isLost(run, cleared(run))).toBe(true);
	expect(isLost(picked([2, 2]), picked([7, 7]))).toBe(false);
});

test("Escape clears, and is left to others where nothing is selected", () => {
	expect(after(picked([2, 4]), "Escape")).toMatchObject({
		ranges: [],
		cursor: [2, 4],
	});
	const clears = { key: "Escape", shiftKey: false };
	expect(pressed(at(2), clears, hairpin)).toBeUndefined();
});

test("everything can be taken, and an empty record has nothing to take", () => {
	expect(everything(at(3), hairpin).ranges).toEqual([[1, 10]]);
	const empty = { ...hairpin, sequence: "" };
	expect(everything(NOTHING, empty).ranges).toEqual([]);
	expect(
		pressed(NOTHING, { key: "ArrowRight", shiftKey: false }, empty),
	).toBeUndefined();
});
