// Texts that were read wrongly once, each as short as it can be (src/design-system/markdown.ts, src/viewers/document/written.ts).
import { expect, test } from "@playwright/test";
import {
	type Block,
	type Inline,
	markdown,
} from "../src/design-system/markdown";
import { asHtml, wordsOf } from "../src/design-system/markdownCopy";
import { headingsOf, readable } from "../src/viewers/document/reading";

const read = (...lines: string[]) => markdown(readable(lines.join("\n")).text);
const kinds = (all: readonly Block[]) => all.map(({ kind }) => kind).join();
const said = (all: readonly Inline[]) => wordsOf(all);

test("rules and a name further down do not take the words at the head of the file", () => {
	const file = [
		"-----",
		"Words that matter to everybody here.",
		"",
		"---",
		"a: x",
		"b: y",
		"---",
		"",
		"End",
	];
	const { text, hasFront } = readable(file.join("\n"));
	expect(hasFront).toBe(false);
	expect(text).toBe(file.join("\n"));
});
test("a fence in what a program is told of the file does not end it", () => {
	expect(kinds(read("---", "a: |", "  ```", "  x", "---", "# T"))).toBe(
		"code,heading",
	);
});
test("a | in the code of a cell is no end of the cell", () => {
	const [table] = read(
		"| a | b | c |",
		"|---|---|---|",
		"| x | <code>s &#124; n</code> | 5 |",
	);
	if (table.kind !== "table") throw new Error("no table");
	expect(table.rows[0].map(said)).toEqual(["x", "s | n", "5"]);
});
test("what an item holds stays in it when its tags go", () => {
	expect(
		kinds(
			read(
				"1. a",
				"",
				'   <p align="center">',
				"     <img src=p.png>",
				"   </p>",
				"",
				"2. b",
			),
		),
	).toBe("list");
	expect(
		kinds(
			read(
				"- a",
				"",
				"    <details>",
				"    <summary>S</summary>",
				"",
				"    The `b`.",
				"",
				"    </details>",
				"",
				"- c",
			),
		),
	).toBe("list");
});
test("a link in code is a link, and a name in code leads nowhere", () => {
	expect(read('<code><a href="u">Foo</a></code>')).toEqual([
		{
			kind: "paragraph",
			of: [{ kind: "link", to: "u", of: [{ kind: "code", text: "Foo" }] }],
		},
	]);
	// The address is used by nobody, and has to stay in sight.
	expect(
		readable("<code>[r]</code>\n\n[r]: https://example.org").text,
	).toContain("[r]: https://example.org");
});
test("a tag with the name of something that every object has is a tag like any other", () => {
	expect(readable("<constructor>x</constructor>").text).toBe(
		"<constructor>x</constructor>",
	);
});
test("words in escaped brackets are words, also at the head of a line", () => {
	expect(read("\\[1\\]")).toEqual([
		{ kind: "paragraph", of: [{ kind: "text", text: "[1]" }] },
	]);
	for (let n = 1, text = "\\[1\\] Smith"; n <= text.length; n++)
		expect(kinds(markdown(text.slice(0, n), true))).not.toContain("math");
});
test("no half $ is seen after a sign", () => {
	for (const before of ["**", "“", '"', "—", "="])
		expect(
			said((markdown(`so ${before}$`, true)[0] as { of: Inline[] }).of),
		).not.toContain("$");
});
test("emphasis that ends in a tag or a bracket, at the end of a paragraph", () => {
	for (const text of ["The *K<sub>d</sub>*.", "*(so)*.", "*`a`*."])
		expect(JSON.stringify(markdown(text))).toContain('"kind":"em"');
	expect(
		JSON.stringify(markdown("All *.csv, (*.csv) and data/*")),
	).not.toContain('"kind":"em"');
});
test("a comment in the words of a link hides no other place on the clipboard", () => {
	expect(asHtml(markdown("[rcsb<!---->.org](https://example.com)"))).toBe(
		"<p>rcsb.org (https://example.com)</p>",
	);
});
test("a note whose name is HTML is text on the clipboard", () => {
	expect(asHtml(markdown("[^<img/src=x>] and[^a<b>]"))).not.toMatch(/<img|<b>/);
});
test("as many lines come out, also of a label over two lines", () => {
	expect(
		readable("[the](x) [words][a\nb] end\n\n[a b]: u").text.split("\n"),
	).toHaveLength(4);
});
test("a heading that stands there again and again, and pictures in pictures, take no longer than the text is long", () => {
	const began = performance.now();
	headingsOf(markdown("#\n".repeat(100_000)));
	markdown(`${"![`a`*b*".repeat(30_000)}${"](b)".repeat(30_000)}`);
	markdown(`\`a ${"`".repeat(200_000)}b`, true);
	expect(performance.now() - began).toBeLessThan(3000);
});
