// What the agent panel takes for the same, and so does not draw again (`src/workspace/agent/same.ts`).
import { expect, test } from "@playwright/test";
import { createElement } from "react";
import { isSame } from "../src/workspace/agent/same";

const act = () => {};
const seen = new Set([1]);
const day = new Date(0);
const byName = new Map([["a", 1]]);
const drawn = createElement("span");
/** An element as React's production build makes it: plain keys, and nothing that tells one from another. */
const element = () => ({
	$$typeof: Symbol.for("react.transitional.element"),
	type: "span",
	key: null,
	props: {},
});
const made = element();
class Own {
	n = 1;
}
const own = new Own();

/** Both ways round: which of the two is the newer must not matter. */
const both = (a: unknown, b: unknown) => [isSame(a, b), isSame(b, a)];

for (const [what, a, b] of [
	["text and numbers", "one", "one"],
	["NaN", { n: Number.NaN }, { n: Number.NaN }],
	[
		"data made anew, however deep, with its keys in another order",
		{ parts: [{ id: "a", rows: [{ n: 1 }] }], since: undefined, at: null },
		{ at: null, since: undefined, parts: [{ rows: [{ n: 1 }], id: "a" }] },
	],
	[
		"the very function, element, Map, Set, Date and class of its own",
		{ act, drawn, made, byName, seen, day, own },
		{ act, drawn, made, byName, seen, day, own },
	],
] as const)
	test(`says the same: ${what}`, () => {
		expect(both(a, b)).toEqual([true, true]);
	});

for (const [what, a, b] of [
	["a key that only one side has", { n: 1 }, { n: 1, why: "none" }],
	["another key in the place of one", { a: 1 }, { b: 1 }],
	["undefined beside a key that is not there", { why: undefined }, {}],
	[
		"undefined under one key and under another",
		{ a: undefined },
		{ b: undefined },
	],
	["a list that is longer", [1, 2], [1, 2, 3]],
	[
		"a list in a list that is longer",
		{ parts: [{ rows: [[1], [2]] }] },
		{ parts: [{ rows: [[1], [2, 3]] }] },
	],
	["another value far down", [{ a: { b: [1] } }], [{ a: { b: [2] } }]],
	["a list beside an object", ["a"], { 0: "a" }],
	["an empty list beside an empty object", [], {}],
	["null beside an object", null, {}],
	["null beside undefined", { n: null }, { n: undefined }],
	["another function", { act }, { act: () => {} }],
	["another element", { made }, { made: element() }],
	["another element of React's", { drawn }, { drawn: createElement("span") }],
	["another Map", { byName }, { byName: new Map([["a", 2]]) }],
	["another Set", { seen }, { seen: new Set([2]) }],
	["another Date", { day }, { day: new Date(1) }],
	["another one of a class of its own", { own }, { own: new Own() }],
] as const)
	test(`says something else: ${what}`, () => {
		expect(both(a, b)).toEqual([false, false]);
	});
