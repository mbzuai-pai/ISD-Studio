import { expect, test } from "@playwright/test";
import { type Block, markdown } from "../src/design-system/markdown";
import { wordsOf } from "../src/design-system/markdownCopy";
import { namesIn, partsOf, readable } from "../src/viewers/document/reading";
import { asWritten, withNames } from "../src/viewers/document/written";

// What only Markdown files have, turned into what the parser reads. No browser: it is all words in and words out.

/** Line for line, so that a failure shows which. */
const written = (...lines: string[]) => asWritten(lines.join("\n")).split("\n");
const same = (...lines: string[]) => expect(written(...lines)).toEqual(lines);

test("addresses that are named further down are put where their names stand", () => {
	expect(
		written(
			"See [the paper][P], [Salmon][] and [salmon], not [none][zz] or [other].",
			"![alt][p] *[the  long",
			"name][Long Name]*",
			"",
			'[p]: https://example.org/p.pdf "The paper"',
			"[SALMON]: <https://example.org/s>",
			"[long   NAME]:",
			"  https://example.org/l",
			"[unused]: https://example.org/u",
		),
	).toEqual([
		'See [the paper](https://example.org/p.pdf "The paper"), [Salmon](https://example.org/s) and [salmon](https://example.org/s), not [none][zz] or [other].',
		'![alt](https://example.org/p.pdf "The paper") *[the  long',
		"name](https://example.org/l)*",
		"",
		"",
		"",
		"",
		"",
		"[unused]: https://example.org/u",
	]);
	// The first of a name counts, a title can be on the next line, and a label can be broken.
	expect(
		written(
			"[a] and [b",
			"c][]",
			"",
			"[a]: one",
			"'T'",
			"[a]: two",
			"[b c]: u",
		),
	).toEqual(['[a](one "T") and [b', "c](u)", "", "", "", "[a]: two", ""]);
	// An address with a space or a bracket stands in angles; what would break it is written as its number.
	expect(
		written(
			"[a] [b] [c]",
			"",
			"[a]: <my file.pdf>",
			"[b]: x_(y)",
			"[c]: a|b\\",
		),
	).toEqual(["[a](<my file.pdf>) [b](<x_(y)>) [c](a%7Cb\\\\)", "", "", "", ""]);
	// A picture that is a link, in a heading, a cell and an item.
	expect(
		written(
			"# [![build][badge]][repo]",
			"| [repo] | x |",
			"|---|---|",
			"- [repo]",
			"- [x] done",
			"- [ ] not",
			"",
			"[badge]: b.svg",
			"[repo]: r",
			"[x]: never",
		),
	).toEqual([
		"# [![build](b.svg)](r)",
		"| [repo](r) | x |",
		"|---|---|",
		"- [repo](r)",
		"- [x] done",
		"- [ ] not",
		"",
		"",
		"",
		"[x]: never",
	]);
	// In a quote as well.
	expect(written("> [a]: u", "> see [a]")).toEqual([">", "> see [a](u)"]);
});

test("what is no reference stays as it was written", () => {
	const definition = ["", "[a]: u"];
	for (const line of [
		"[a](b) and [c](d) e",
		"`[a]` $[a]$ \\[a\\] \\[a]",
		"<!-- [a] -->",
		"<https://example.org/[a]>",
		'<span title="[a]">',
		"[^a] and [a][^1] and [a][zz]",
	])
		same(line, ...definition);
	// A link stands in no other: the inner one is made, as Markdown reads it.
	expect(written("[c [a] d](e)", ...definition)[0]).toBe("[c [a](u) d](e)");
	// "[^1]" is the sign of a note, whatever follows it.
	expect(written("x[^1][a]", ...definition)[0]).toBe("x[^1][a](u)");
	// A definition that no paragraph begins with is words, and so are a note and a sentence.
	same("[a]", "[a]: u");
	same("```", "[a]: u", "```", "", "[a]");
	same("[^1]: x", "", "[^1]");
	same("[Note]: this is no address", "", "[Note]");
	same("[ref]: u", "", "nothing names it");
});

test("a heading that is underlined is one that begins with its sign", () => {
	expect(
		written(
			"Title",
			"=====",
			"Text",
			"",
			"  Sub *title*",
			"---",
			"More, of C #",
			"-",
			"",
			"C#",
			"===",
		),
	).toEqual([
		"# Title",
		"",
		"Text",
		"",
		"## Sub *title*",
		"",
		"## More, of C \\#",
		"",
		"",
		"# C#",
		"",
	]);
	// A rule after an empty line stays one, and so does what is under a list, a quote, a table, code or more lines than one.
	same("a", "", "---");
	same("- a", "---");
	same("> a", "---");
	same("| a |", "|---|", "---");
	same("    a", "---");
	same("```", "a", "===", "```");
	same("two", "lines", "===");
	same("two", "lines", "---");
	same("$$", "a", "===", "$$");
	same("a", "- - -");
	same("[a]: u", "---");
});

test("what a file begins with for a program stays", () => {
	same("---", "title: <b>x</b>", "---", "", "body");
	// Without a name in it, it is a rule and a heading that is underlined.
	expect(written("---", "<b>x</b>", "---")).toEqual(["---", "## **x**", ""]);
});

test("pictures, links and letters that HTML made are made by Markdown", () => {
	expect(
		written(
			'<img src="a b.png" width="3" alt="*A* [1] &amp; &lt;2">',
			'<IMG SRC=x.png /> and <a href="u?a=1&amp;b=2">the <em>paper</em></a>',
			"<b>bold</b> <strong>too</strong> <i>so</i> <em> spaced </em>end",
			"<code>a &lt; b</code> <kbd>Cmd</kbd>+<kbd>`</kbd> <code>x*y_[z]</code>",
			"| <b>a</b> | <a href=u>b</a> |",
			"|---|---|",
		),
	).toEqual([
		"![&#42;A&#42; &#91;1&#93; &#38; &#60;2](<a b.png>)",
		"![](x.png) and [the *paper*](u?a=1&b=2)",
		"**bold** **too** *so*  *spaced* end",
		"`a < b` `Cmd`+`` ` `` `x*y_[z]`",
		"| **a** | [b](u) |",
		"|---|---|",
	]);
	// Over several lines: the brackets at the first and the last word, and no line moves.
	expect(
		written(
			'<a href="x">',
			"<picture>",
			'  <source media="(a)" srcset="s">',
			'  <img alt="logo"',
			'       src="l.png">',
			"</picture>",
			"</a>",
		),
	).toEqual(["", "", "", "  [![logo](l.png)", "](x)", "", ""]);
	// A link stands in no link: the inner one is made.
	expect(written('<a href="a"><a href="b">x</a> y</a>')).toEqual([
		'<a href="a">[x](b) y</a>',
	]);
	// Pairs are within a line; one alone, or where the signs would not work, stays.
	same("<b>open", "closed</b>");
	same("<b></b> and x<b>(y)</b> and <b>:</b>text and <b>a\\.</b>b");
	same("<a name=x>words</a> <img alt=none> <b-x>y</b-x>");
	same("<span title=t>y</span> <br> <h1>z</h1> <table><tr>");
	same("`<b>x</b>` $<i>y</i>$ <!-- <img src=a> -->");
	same("```", "<img src=a>", "<div>", "```");
	same("    <b>x</b>");
});

test("tags that only arrange are taken from the page, and what folds is bold", () => {
	expect(
		written(
			"<details><summary>Session info</summary>",
			"",
			"R version",
			"",
			"</details>",
			'<div align="center">',
			"  <summary>",
			"  <b>More</b>",
			"  </summary>",
			"</div>",
		),
	).toEqual([
		"**Session info**",
		"",
		"R version",
		"",
		"",
		"",
		"  ",
		"  **More**",
		"  ",
		"",
	]);
	// A tag can go over lines; what was indented under one is no code for that.
	expect(
		written("<p", '  align="center">', '    <a href="u">A tool.</a>', "</p>"),
	).toEqual(["", "", "[A tool.](u)", ""]);
	// Around all that a line says.
	expect(
		written(
			'<div align="center"><img src="m.png" width="300"/><b>centred</b></div>',
			"<center><p>words</p></center>",
			'> <p align="center">quoted</p>',
		),
	).toEqual(["![](m.png)**centred**<br>", "words", "> quoted"]);
	// With words beside them they are words themselves, as are two pairs side by side.
	same("a <div> element", "<p>one</p> and <p>two</p>", "x <p>y</p>");
	same("<p>one</p><p>two</p>");
	same("the `<details>` tag", "<details> are folded");
});

test("braces after a picture, a link and a heading are for another program, and go", () => {
	expect(
		written(
			'![a](b.png){ width="384" } ![c](d.png){#fig-loss width=50%}',
			`[a](b){.class target="_blank"} <img src=a>{.w} [b](c){k='v w'}`,
			"[a][r]{.x} [r]{.z}",
			"## Methods {#sec-methods .unnumbered}",
			"> ### Quoted {.x}  ",
			"",
			"Title {#t}",
			"===",
			"",
			"| [a](b){.x} |",
			"|---|",
			"",
			"[r]: u",
		),
	).toEqual([
		"![a](b.png) ![c](d.png)",
		"[a](b) ![](a) [b](c)",
		"[a](u) [r](u)",
		"## Methods",
		"> ### Quoted",
		"",
		"# Title",
		"",
		"",
		"| [a](b) |",
		"|---|",
		"",
		"",
	]);
	// Only where all that they say is a name, a class or a value, and directly after.
	same("[a](b){x} and {see below}, [a](b) {.x}, [a](b){}, [a](b){.x y}");
	same("[a](b){: .x}, word{.y}, [a](b){.x .y z} and [a](b){.x");
	same("## See {below}", "", "## A {#b} c", "", "## x $a_{i=1}$");
	// Nothing in code, formulas or comments, and a "\\" makes a brace a brace.
	same("![a](b)\\{.x} `![a](b){.x}` $[a](b){.x}$ <!-- [a](b){.x} -->");
	same("## A \\{.x}", "", "## B `{.x}`", "", "## C `{a=1` }");
	same("```", "## H {#x}", "![a](b){.x}", "```");
});

test("a heading that HTML writes is one of Markdown's", () => {
	expect(
		written(
			'<h1 align="center">Picomatch</h1>',
			"",
			"<H2>",
			'  <a href="u">Name</a>',
			"  <br>",
			"</H2>",
			"",
			'<p align="center">',
			"<h3>C #</h3>",
			"</p>",
			'<div align="center"><h4>In one</h4></div>',
			"",
			"> <h5>",
			"> <img src=a>",
			">   two   ",
			"> </h5>",
			"",
			"<h6>x</h6>",
			"    words",
			"more",
			"===",
		),
	).toEqual([
		"# Picomatch",
		"",
		"## [Name](u) ",
		"",
		"",
		"",
		"",
		"",
		"### C \\#",
		"",
		"#### In one",
		"",
		"> ##### ![](a) two",
		">",
		">",
		">",
		"",
		"###### x",
		// Without the tag over it, four spaces would make code of it.
		"words",
		"more",
		"===",
	]);
	expect(written("<h2>x</h2>", "more", "===", "<h3></h3>")).toEqual([
		"## x",
		"# more",
		"",
		"",
	]);
	// An anchor before it on its line is not seen: the heading stands alone there.
	expect(
		written(
			'<a name="a"></a><a id=b /><h2>T</h2>',
			"> <a name=c></a><h3>U</h3>",
		),
	).toEqual(["## T", "> ### U"]);
	// With words beside it, with another one, or without its other half, it stays.
	same("x <h1>no</h1>", "<h1>a</h1><h2>b</h2>", "<h1>a</h2>", "<h2>open");
	same("    <h1>code</h1>", "", "```", "<h1>code</h1>", "```");
	// Code that goes from one line into the next cannot be drawn together.
	same("`<h1>a</h1>`", "", "<h1>`a", "b`</h1>");
});

test("a picture that comes in several kinds is the one that is named", () => {
	expect(
		written(
			'a <a href="u"><picture><source srcset=x /><img src=y alt=Y></picture></a> b',
			"",
			"<picture>",
			'  <source media="(a)" srcset="d.svg">',
			'  <img alt="B" src="l.svg">',
			"</picture> and words",
			"",
			"> <picture>",
			"> <source srcset=x> words",
			"> <img src=z></picture>",
			"",
			"| <picture><source><img src=c></picture> |",
			"|---|",
		),
	).toEqual([
		"a [![Y](y)](u) b",
		"",
		"",
		"",
		"  ![B](l.svg)",
		" and words",
		"",
		">",
		">  words",
		"> ![](z)",
		"",
		"| ![](c) |",
		"|---|",
	]);
	same("x <picture><source></picture> y");
	same("`<picture><img src=a></picture>`");
});

test("breaks that hold nothing apart are nothing", () => {
	expect(
		written(
			"<br>",
			"",
			"<br/><br />",
			"",
			"<center><br></center>",
			"",
			'<br>Words <br clear="all">',
			"and</br>more",
			"</br>  ",
			"",
			"- <br> item <br>",
			"- [ ] <br>task",
			"## <br>H<br>",
			"| </br> | a<br>b |",
			"|---|---|",
			"",
			"> <br>",
			"> q",
			"> <br>",
		),
	).toEqual([
		"",
		"",
		"",
		"",
		"",
		"",
		"Words <br>",
		"and<br>more",
		"",
		"",
		"- item ",
		"- [ ] task",
		"## H",
		"| <br> | a<br>b |",
		"|---|---|",
		"",
		"> ",
		"> q",
		"> ",
	]);
	same("a<br>b `<br>` $a<br>b$ <!-- <br> -->");
	// An anchor is not seen: a break behind one stands at the head.
	expect(written('<a name="x"></a><br>words<br><a id=y></a>')).toEqual([
		"words",
	]);
	// A paragraph ends at the line that a tag has left empty.
	expect(written("<p>", "a<br>", "</p>", "<p>", "<br>b", "</p>")).toEqual([
		"",
		"a",
		"",
		"",
		"b",
		"",
	]);
});

test("a comment that is written as an address is a comment", () => {
	const out = written(
		"[//]: # (words)",
		"[//]: <> (Sponsor tiers start)",
		'[comment]: # "in (brackets)"',
		"[//]: # 'a --> b'",
		"[//]: #",
		"(on the next line)",
		"",
		"> [//]: # (quoted (twice))",
	);
	expect(out).toEqual([
		"<!-- words -->",
		"<!-- Sponsor tiers start -->",
		"<!-- in (brackets) -->",
		"<!-- a -- > b -->",
		"<!-- on the next line -->",
		"",
		"",
		"> <!-- quoted (twice) -->",
	]);
	expect(markdown(out.join("\n")).map(({ kind }) => kind)).toEqual([
		...Array(5).fill("comment"),
		"quote",
	]);
	// Within a paragraph, in code and in a comment it is what it says, and so is any other address.
	same("text", "[//]: # (within a paragraph)", "", "[x]: # (a definition)");
	same("```", "[//]: # (code)", "```", "<!--", "[//]: # (comment)", "-->");
});

/** The words of the block that each name leads to, with the file read as the viewer reads it. */
const leads = (...lines: string[]) => {
	const { text, named } = readable(lines.join("\n"));
	const blocks = markdown(text);
	return Object.fromEntries(
		[...namesIn(text, named)].map(([name, at]) => {
			const block = blocks[at];
			if (block.kind === "paragraph" || block.kind === "heading")
				return [name, wordsOf(block.of).trim()];
			return [name, block.kind];
		}),
	);
};

test("a name that the text gives leads to its block, and its signs are not seen", () => {
	const file = [
		'<a name="Top"></a>',
		"",
		"## Methods {#sec-methods}",
		"",
		'para <a id="y"></a>here',
		"",
		'## <a name="z"></a>Results',
		"",
		'<h2 id="given">Own</h2>',
		"",
		"![fig](b.png){#fig-loss}",
		"",
		'<p><a name="p"></a></p>',
		"",
		"| a |",
		"|---|",
		'| <a id="c"></a>cell |',
		"",
		'<a name="u"/>',
		"Under",
		"===",
		"",
		'<h3><a name="in"></a>Inside</h3>',
		"",
		'<a name="end"></a>',
	];
	expect(written(...file)).toEqual([
		"",
		"",
		"## Methods",
		"",
		"para here",
		"",
		"## Results",
		"",
		"## Own",
		"",
		"![fig](b.png)",
		"",
		"",
		"",
		"| a |",
		"|---|",
		"| cell |",
		"",
		"",
		"# Under",
		"",
		"",
		"### Inside",
		"",
		"",
	]);
	expect(leads(...file)).toEqual({
		methods: "Methods",
		results: "Results",
		own: "Own",
		given: "Own",
		under: "Under",
		inside: "Inside",
		top: "Methods",
		"sec-methods": "Methods",
		y: "para here",
		z: "Results",
		"fig-loss": "fig",
		p: "table",
		c: "table",
		u: "Under",
		in: "Inside",
		// Behind the last block there is none.
		end: "Inside",
	});
	// An anchor that went into a heading with it leads there too.
	expect(leads('<a name="a"></a><h2>T</h2>')).toEqual({ t: "T", a: "T" });
	// A block can begin on the line after another one.
	expect(leads("# Head", "<a name=y></a>words")).toMatchObject({ y: "words" });
	// A name that is given counts before that of a heading, and the first of two before the second.
	expect(
		leads("## Setup {#install}", "", "## Install", "", "text {#no}"),
	).toMatchObject({ setup: "Setup", install: "Setup" });
	expect(leads("a <a name=x></a>", "", "b <a name=x></a>")).toEqual({ x: "a" });
	// What a program is told of the file stands over it, and counts in its lines.
	expect(
		leads("---", "name: x", "---", "", "one", "", "<a name=a></a>", "", "two"),
	).toEqual({ a: "two" });
	expect(leads("<a name=x></a>")).toEqual({});
});

test("only an anchor without words is taken from the page", () => {
	same("<a name=n>words</a>", '`<a name="no"></a>`', "<a></a> <a id></a>");
	same("```", '<a name="x"></a>', "```", "<!-- <a name=x></a> -->");
	expect(leads("`<a name=no></a>`", "", "<!-- <a name=no></a> -->")).toEqual(
		{},
	);
	// Its end closes no link.
	expect(written('<a href="u">x <a name=m></a> y</a>')).toEqual(["[x  y](u)"]);
	expect(written("<a href=u></a>")).toEqual(["[](u)"]);
});

test("an anchor that only marks a place goes, and a link that has more than that to say stays", () => {
	const file = [
		'<a id="q" class="anchor" href="#q"></a>Title',
		"=====",
		"",
		'## <a href="#next"><span aria-hidden="true" class="octicon"></span></a>Next',
	];
	expect(written(...file)).toEqual(["# Title", "", "", "## Next"]);
	expect([...withNames(file.join("\n")).named]).toEqual([["q", 0]]);
	expect(written('<a href="https://x.org" id="y"></a>')).toEqual([
		"[](https://x.org)",
	]);
});

test("a link that cannot be one of Markdown's stays, and an address has no end of a line", () => {
	same('<a href="u">a ] b</a>');
	same('<a href="u">a [ b</a>');
	same('<a href="u">', "a", "", "b", "</a>");
	// A tag that goes leaves an empty line, and no link is made over it.
	expect(written('<a href="u">', "a", "<div>", "b", "</a>")).toEqual([
		'<a href="u">',
		"a",
		"",
		"b",
		"</a>",
	]);
	// A link has no link in it: only the inner one is one, and "[n]" is its own.
	expect(written("[a [b](c) d][n]", "", "[n]: e")[0]).toBe(
		"[a [b](c) d][n](e)",
	);
	expect(written('<a href="a', 'b">x</a>')).toEqual(["", "[x](ab)"]);
	// A line that is indented is no title.
	expect(written("<a name=x></a>", "    code", "===")).toEqual([
		"",
		"    code",
		"===",
	]);
});

test("a picture over several lines leaves no empty line in what it stands in", () => {
	const file = [
		'<a href="u">',
		'<img src="a.png"',
		'  height="2">',
		"words",
		"</a>",
	];
	expect(written(...file)).toEqual(["", "[", "![](a.png)", "words](u)", ""]);
	expect(markdown(asWritten(file.join("\n")))).toHaveLength(1);
	// Where words follow it on its last line, they keep that one from being empty.
	expect(written('a <img src="a.png"', '  alt="b">c')).toEqual([
		"a ![b](a.png)",
		"c",
	]);
});

test("stars at an end of bold words are words, and two bolds that touch are one", () => {
	const said = (text: string) =>
		markdown(asWritten(text)).map((block) =>
			block.kind === "paragraph" ? wordsOf(block.of) : block.kind,
		);
	for (const [html, words] of [
		["<b>*</b>", "*"],
		["<b>***</b>", "***"],
		["<i>*</i>", "*"],
		["<strong>0.05**</strong>", "0.05**"],
		["<i>*a</i>", "*a"],
		["<b>a</b><b>b</b>", "ab"],
		["<i>a</i><i>b</i>", "ab"],
		["<b>see *this*</b>", "see this"],
		["<b>*p* < 0.05*</b>", "p < 0.05*"],
		["<b>a\\*</b>", "a*"],
	])
		expect(said(html), html).toEqual([words]);
});

test("an address and code of HTML keep what they show", () => {
	const leads = (text: string) =>
		markdown(asWritten(text)).flatMap((block) =>
			block.kind === "paragraph"
				? block.of.flatMap((one) => (one.kind === "link" ? [one.to] : []))
				: [],
		);
	expect(
		leads(
			`<a href="figs\\_a.png">a</a> <img src="b\\_c.png" alt=b> <a href="C:\\x\\_y">c</a> <a href='d?e=1&amp;amp;f'>d</a>`,
		),
	).toEqual(["figs\\_a.png", "b\\_c.png", "C:\\x\\_y", "d?e=1&amp;f"]);
	// Between tags in a paragraph a "\" made a sign of what follows it; in a block of HTML it is one of the signs.
	expect(
		written(
			"<code>\\*args</code> and <code>C:\\_x</code>",
			"",
			"<div>",
			"<code>\\*args</code>",
		),
	).toEqual(["`*args` and `C:\\_x`", "", "", "`\\*args`"]);
});

test("the words of an item stay its words when the tags on its line go, and two paragraphs stay two", () => {
	expect(
		written(
			"- <details>",
			"  <summary>S</summary>",
			"",
			"  x",
			"",
			"  </details>",
		),
	).toEqual(["-", "  **S**", "", "  x", "", ""]);
	expect(
		written("- <p>words</p>", "> - <div>", ">   more", ">   </div>"),
	).toEqual(["- words", "> -", ">   more", ">"]);
	// Alone on its line a "-" would make a heading of the line over it, and with nothing under it the item would be empty.
	same("text", "- <div>", "  more");
	same("- <div>", "", "  more");
	expect(written("<p>one</p>", "<p>two</p>")).toEqual(["one<br>", "two"]);
	expect(written('<div align="left">a</div>', "<center>b</center>")).toEqual([
		"a<br>",
		"b",
	]);
});

test("two lists that count anew stay two when the definition between them is hidden", () => {
	const lists = (...lines: string[]) =>
		markdown(asWritten(lines.join("\n"))).flatMap((block) =>
			block.kind === "list" ? [block.items.length] : [],
		);
	expect(lists("1. a", "", "[n]: u", "", "1. b", "", "[n]")).toEqual([1, 1]);
	expect(written("> 2. a", ">", "> [n]: u", ">", "> 1. b [n]")[2]).toBe(
		"> <br>",
	);
	// One that counts on is one list, as it was.
	expect(lists("1. a", "", "[n]: u", "", "2. b", "", "[n]")).toEqual([2]);
});

/** The tables of a file as the parser has them: each row, its cells parted by "/". */
const tables = (text: string) =>
	markdown(asWritten(text)).flatMap((block) =>
		block.kind === "table"
			? [[block.head, ...block.rows].map((row) => row.map(wordsOf).join("/"))]
			: [],
	);

test("the table of a notebook's export is rows of '|', and its style sheet says nothing", () => {
	const file = [
		"<div>",
		"<style scoped>",
		"    .dataframe tbody tr th {",
		"        vertical-align: top;",
		"    }",
		"",
		"    .dataframe thead th {",
		"        text-align: right;",
		"    }",
		"</style>",
		'<table border="1" class="dataframe">',
		"  <thead>",
		'    <tr style="text-align: right;">',
		"      <th></th>",
		"      <th>read_count</th>",
		"      <th>a|b *x*</th>",
		"    </tr>",
		"  </thead>",
		"  <tbody>",
		"    <tr>",
		"      <th>0</th>",
		"      <td>/data/run_01/*_R1_*.fastq.gz</td>",
		"      <td>C:\\data\\_old</td>",
		"    </tr>",
		"    <tr>",
		"      <th>1</th>",
		"      <td>&lt;b&gt; [x](y) {#z} `t` $u$</td>",
		"      <td>https://a.org/x_y?q=1&amp;r=2</td>",
		"    </tr>",
		"  </tbody>",
		"</table>",
		"<p>2 rows × 3 columns</p>",
		"</div>",
	];
	const out = written(...file);
	expect(out).toHaveLength(file.length);
	expect(out.filter((line) => line.trim())).toHaveLength(5);
	expect(out.join("\n")).not.toMatch(/style|dataframe|<t|div/);
	// Every sign of a cell is read as it stands in HTML, and an address is still a link.
	expect(tables(file.join("\n"))).toEqual([
		[
			"/read_count/a|b *x*",
			"0//data/run_01/*_R1_*.fastq.gz/C:\\data\\_old",
			"1/<b> [x](y) {#z} `t` $u$/https://a.org/x_y?q=1&r=2",
		],
	]);
	expect(markdown(asWritten(file.join("\n"))).map(({ kind }) => kind)).toEqual([
		"table",
		"paragraph",
	]);
});

test("a cell that goes over columns or rows stands in the first of them, and says nothing twice", () => {
	const file = [
		"<table>",
		"  <thead>",
		'    <tr><th></th><th colspan="2">A</th></tr>',
		"    <tr><th></th><th>x</th><th>y</th></tr>",
		"  </thead>",
		'    <tr><th rowspan="2">s1</th><td>1</td><td>2</td></tr>',
		"    <tr><td>3</td><td>4</td></tr>",
		'    <tr><td>5</td><td rowspan="2">6</td></tr>',
		"    <tr><td>7</td><td>8</td></tr>",
		"</table>",
	];
	expect(written(...file)).toEqual([
		"",
		"",
		"",
		"|  | A |  |",
		"|---|---|---|",
		"|  | x | y |",
		"| s1 | 1 | 2 |",
		"|  | 3 | 4 |",
		"| 5 | 6 |",
		"| 7 |  | 8 |",
	]);
});

test("the table of a README, with pictures, links, lists, code, comments and Markdown in its cells", () => {
	const file = [
		'<div align="center">',
		"<table>",
		"  <!-- sponsors -->",
		"  <tr>",
		'    <td align="center">',
		'      <a href="https://a.org" title="Of A">',
		'        <img src="a.png" alt="A|B"/>',
		"      </a>",
		"    </td>",
		'    <td align="center">',
		"      <b>Bold</b><br><code>a|b</code>",
		"      <ul>",
		"        <li>one</li>",
		"        <li>two_three</li>",
		"      </ul>",
		"      <h3 id=more>More</h3>",
		"    </td>",
		"    <td>",
		"",
		"**so** and `c|d`",
		"- one",
		"- two",
		"",
		"Last.",
		"",
		"    </td>",
		"  </tr>",
		"</table>",
		"</div>",
	];
	const out = written(...file);
	expect(out).toHaveLength(file.length);
	expect(out.filter((line) => line.trim())).toEqual([
		"|  |  |  |",
		"|:-:|:-:|---|",
		'|  [![A&#124;B](a.png)](https://a.org "Of A")  | **Bold**<br>`a\\|b`<br>• one<br>• two&#95;three<br>**More** | **so** and `c\\|d`<br>• one<br>• two<br><br>Last. |',
		"<!-- sponsors -->",
	]);
	// A row of names that has none is not drawn, and a heading in a cell can still be led to.
	const [block] = markdown(asWritten(file.join("\n")));
	expect(
		block.kind === "table" && block.head.every((cell) => !cell.length),
	).toBe(true);
	expect([...withNames(file.join("\n")).named]).toEqual([["more", 2]]);
});

test("a table that cannot be one of '|' rows stays as it was written", () => {
	// A table in a table, a block in a cell, words beside the cells, and no room for the rows.
	same(
		"<table>",
		"<tr><td>",
		"<table><tr><td>a</td></tr></table>",
		"</td></tr>",
		"</table>",
	);
	same("<table>", "<tr><td>", "<pre>a</pre>", "</td></tr>", "</table>");
	same(
		"<table>",
		"<tr><td>",
		"",
		"```sh",
		"make",
		"```",
		"",
		"</td></tr>",
		"</table>",
	);
	same("<table>", "<tr><td>", "", "# a", "", "</td></tr>", "</table>");
	same(
		"<table>",
		"<tr><td>",
		"",
		"| a |",
		"|---|",
		"",
		"</td></tr>",
		"</table>",
	);
	same("<table>", "lost", "<tr><td>a</td></tr>", "", "", "</table>");
	same("<table><tr><td>a</td></tr></table>");
	same("<table>", "<tr><td>a</td></tr>", "</table>", "and no empty line");
	// What is not closed, what only a pointer shows, and more than a file has.
	same("<table>", "<tr><td>a</td></tr>", "", "", "");
	same("<table>", '<tr><td title="why">a</td></tr>', "", "", "</table>");
	same("<table>", '<tr><td colspan="1001">a</td></tr>', "", "", "</table>");
	same("<table>", '<tr><td rowspan="0">a</td></tr>', "", "", "</table>");
	// Code, quotes, a sentence that names the tag, and words before it on its line.
	same("```", "<table>", "<tr><td>a</td></tr>", "", "</table>", "```");
	same(
		"Text.",
		"",
		"    <table>",
		"    <tr><td>a</td></tr>",
		"    ",
		"    </table>",
	);
	same("> <table>", "> <tr><td>a</td></tr>", ">", "> </table>");
	same("See <table>", "<tr><td>a</td></tr>", "", "", "</table>");
	// A "<table>" that is only named leaves the table under it a table.
	expect(
		tables("<table> is a tag.\n\n<table>\n<tr><td>a</td></tr>\n\n</table>"),
	).toEqual([["", "a"]]);
	// A style sheet goes only where it stands directly over a table that is made.
	expect(written("<style>", "a {}", "</style>", "", "Words.")).toEqual([
		"<style>",
		"a {}",
		"</style>",
		"",
		"Words.",
	]);
	same("<style>", "a {}", "</style>", "<table><tr><td>a</td></tr></table>");
	// A comment that nothing closes takes no tag after it along.
	expect(
		tables(
			"<table>\n<tr><td><!-- a</td></tr>\n<tr><td>b</td></tr>\n\n</table>",
		),
	).toEqual([["", "<!-- a", "b"]]);
	// A row of dashes is no line under names, and two tables stay two.
	expect(
		tables(
			"<table>\n<tr><th>-</th></tr>\n<tr><td>--</td></tr>\n\n</table>\n<table>\n<tr><th>c</th></tr>\n\n\n</table>",
		),
	).toEqual([["-", "--"], ["c"]]);
});

test("an address that a cell names is read for the file, and the table is rows", () => {
	const file = [
		"<table><tr><th>a</th></tr>",
		"<tr><td>",
		"",
		"See [the form][c] and [d].",
		"",
		"[c]: https://c.example",
		"[d]: https://d.example",
		"",
		"</td></tr>",
		"<tr><td>",
		"",
		"words",
		"[e]: https://e.example",
		"",
		"</td></tr>",
		"</table>",
		"",
		"And [c] here.",
	];
	const lines = written(...file);
	expect(lines).toHaveLength(file.length);
	expect(lines.slice(12, 16)).toEqual([
		"| a |",
		"|---|",
		"| See [the form](https://c.example) and [d](https://d.example). |",
		// Directly under words it is words, as Markdown has it.
		"| words [e]: https://e.example |",
	]);
	expect(lines.filter((line) => line.includes("]: "))).toEqual([lines[15]]);
	expect(lines.at(-1)).toBe("And [c](https://c.example) here.");
	// With no room under the rows for what goes there, the table stays as written.
	same("<table>", "<tr><td>a</td></tr><!-- one -->", "</table>");
	// One that nothing leads to stays in sight, over the table.
	expect(
		written(
			"<table><tr><td>",
			"",
			"words",
			"",
			"[f]: https://f.example",
			"",
			"</td></tr>",
			"</table>",
		),
	).toContain("[f]: https://f.example");
});

test("an item keeps its number, a list its title, and a table what stands around it", () => {
	expect(
		written("<ol>", '<li value="5">a</li>', "<li>b</li>", "</ol>"),
	).toEqual(["", "5. a", "6. b", ""]);
	same('<ul><li title="why">a</li></ul>');
	// A style sheet after words is not the sheet over an export's table.
	const words = [
		"See <style>x</style>",
		"<table><tr><th>a</th></tr>",
		"<tr><td>b</td></tr>",
		"</table>",
	];
	expect(written(...words)[0]).toBe("See <style>x</style>");
	expect(tables(words.join("\n"))).toEqual([["a", "b"]]);
	// Directly under words that have a "|", a row of dashes would be the line under their names.
	expect(
		tables("a | b\n<table><tr><th>-</th><th>-</th></tr>\n</table>"),
	).toEqual([["-/-"]]);
});

test("a tag stays before what would begin a block of code without it", () => {
	expect(written("<p>```bash and the rest", "</p>")[0]).toBe(
		"<p>```bash and the rest",
	);
	expect(written("<p>```one``` word", "</p>")[0]).toBe("```one``` word");
});

test("the lists of HTML are lists", () => {
	const file = [
		"<ul>",
		"  <li>first_item",
		'    <ol start="3">',
		"      <li><a href=u>inner</a> *x*</li>",
		"    </ol>",
		"  </li>",
		"  <li><p># two</p></li>",
		"</ul>",
		"After.",
	];
	expect(written(...file)).toEqual([
		"",
		"- first&#95;item",
		"",
		"  3. [inner](u) &#42;x&#42;",
		"",
		"",
		"- &#35; two",
		"",
		"After.",
	]);
	const [list] = markdown(asWritten(file.join("\n")));
	expect(list.kind === "list" && list.items).toHaveLength(2);
	// Two items on a line, words beside the items, and what would take the words under it along.
	same("<ul><li>a</li><li>b</li></ul>");
	same("<ul>", "lost", "<li>a</li>", "</ul>");
	same('<ol type="a">', "<li>a</li>", "</ol>");
	same("<ul>", "<li><pre>a</pre></li>", "</ul>");
	same("<ul>", "<li>a", "</ul></ol>");
	same("Words.", '<ol start="2"><li>a</li></ol>');
	same("<ul>", "<li>a</li></ul>", "more words");
	// In a table that stays, its lists stay too.
	same("<table>", "lost", "<ul>", "<li>a</li>", "</ul>", "</table>");
});

test("a heading in a summary or a link, a summary before words, and tags around several lines", () => {
	expect(written("<details><summary>Sum</summary>inside</details>")).toEqual([
		"**Sum**<br>inside",
	]);
	expect(
		written("<details>", "<summary>Sum</summary>", "inside", "</details>"),
	).toEqual(["", "**Sum**<br>", "inside", ""]);
	expect(
		written(
			"<details>",
			"<summary><h3>Title</h3></summary>",
			"",
			"body",
			"</details>",
		),
	).toEqual(["", "### Title", "", "body", ""]);
	expect(written('<a href="u"><h3>Title</h3></a>')).toEqual(["### [Title](u)"]);
	expect(written('<a href="u">', "<h3>Title</h3>", "</a>")).toEqual([
		"",
		"### [Title](u)",
		"",
	]);
	expect(written('<p align="center">ISD Studio is', "a tool.</p>")).toEqual([
		"ISD Studio is",
		"a tool.",
	]);
	expect(
		written('<p align="center"> <a href="u">x</a> |', "y", "</p>"),
	).toEqual([" [x](u) |", "y", ""]);
	same("See <p>", "this</p> here");
	same('<p align="center">and', "no end");
});

test("a span goes, what marks words stays, and a title is kept", () => {
	expect(
		written(
			'<span style="color:red">red</span> <u>u</u> <mark>m</mark> <span id=here>x</span>',
		),
	).toEqual(["red <u>u</u> <mark>m</mark> x"]);
	expect([...withNames("a <span id=Here>x</span>").named]).toEqual([
		["here", 0],
	]);
	same('<span title="t">kept</span>');
	same("<span># no heading</span>");
	expect(written('<a href="u" title="T &quot;q&quot; | <b>">x</a>')).toEqual([
		'[x](u "T &#34;q&#34; &#124; &#60;b&#62;")',
	]);
	const [block] = markdown(
		asWritten('<img src="i.png" title="A `b` $c$"> [d][e]\n\n[e]: u (\\(f\\))'),
	);
	expect(
		block.kind === "paragraph" &&
			block.of.flatMap((one) => (one.kind === "link" ? [one.title] : [])),
	).toEqual(["A `b` $c$", "(f)"]);
	expect(written("| a |", "|---|", "| <code>x&#124;y</code> |")[2]).toBe(
		"| `x\\|y` |",
	);
	// A "[x]()" is no link, and loses nothing.
	same("[x](){.a}");
});

test("no word of a table or a list is lost, whatever is written in it", () => {
	const pieces = [
		...["<table>", "</table>", "<tr>", "</tr>", "<td>", "</td>", "<th>"],
		...['<td colspan="2">', '<td rowspan="3">', "<thead>", "<caption>"],
		...["<ul>", "</ul>", "<ol>", "<li>", "</li>", "<div>", "</div>", "<p>"],
		...["</p>", "<br>", '<a href="u">', "</a>", "<b>", "</b>", "<code>"],
		...["</code>", "<span>", "</span>", "<!-- ", " -->", "<summary>", "<h3>"],
		...["</h3>", '<img src="i.png">', "<pre>", "\n", "\n", "\n", "\n", "\n\n"],
		...["    ", "  ", " ", "|", "`", "*", "_", "\\", "$", "- ", "1. ", "> "],
		...["# ", "[", "](", ")", "{#", "}"],
		...Array<string>(12).fill("WORD"),
	];
	// The same every time.
	let seed = 11;
	const next = (n: number) => {
		seed = (seed * 48271) % 2147483647;
		return seed % n;
	};
	const said = (node: unknown): string =>
		typeof node === "object" && node !== null
			? Object.values(node).map(said).join(" ")
			: String(node);
	for (let i = 0; i < 20_000; i++) {
		let n = 0;
		const some = Array.from(
			{ length: 1 + next(16) },
			() => pieces[next(pieces.length)],
		);
		const parts = [
			[
				"<table>",
				"\n",
				"<tr><td>",
				...some,
				"</td></tr>",
				"\n\n\n",
				"</table>",
			],
			["<ul>", "\n", "<li>", ...some, "</li>", "\n", "</ul>"],
			["<table>", "\n", ...some, "\n", "</table>", "\n"],
			some,
		][next(4)];
		const text = parts
			.map((one) => (one === "WORD" ? `q${n++}z` : one))
			.join("");
		const out = asWritten(text);
		expect(out.split("\n"), JSON.stringify(text)).toHaveLength(
			text.split("\n").length,
		);
		const [before, after] = [said(markdown(text)), said(markdown(out))];
		for (let w = 0; w < n; w++)
			if (before.includes(`q${w}z`))
				expect(after, JSON.stringify(text)).toContain(`q${w}z`);
	}
});

test("as many lines come out as went in, and the parser reads what came out", () => {
	const text = [
		"Setext heading",
		"--------------",
		"",
		'<div align="center">',
		'<img src="logo.png"',
		'  alt="logo">',
		"</div>",
		"",
		"See [the paper][r].",
		"",
		"[r]:",
		"https://example.org",
		"[s]: https://example.org/s",
		"'title'",
		"",
		"[s]",
		"",
		"<h2>",
		"Name",
		"</h2>",
		"<picture>",
		"<img",
		"  src=a>",
		"</picture>",
		"<br>",
		"",
		"[//]: #",
		"(c)",
		'<a name="x">',
		"</a>",
	].join("\r\n");
	const out = asWritten(text);
	expect(out.split("\n")).toHaveLength(text.split("\r\n").length);
	expect(markdown(out).map((block) => block.kind)).toEqual([
		"heading",
		"paragraph",
		"paragraph",
		"paragraph",
		"heading",
		"paragraph",
		"comment",
	]);
});

// ---- What the second review found ----

const read = (...lines: string[]) => markdown(asWritten(lines.join("\n")));
/** What is said in blocks, with the number of each item before it. */
const said = (blocks: readonly Block[]): string[] =>
	blocks.flatMap((block) => {
		switch (block.kind) {
			case "paragraph":
			case "heading":
				return [wordsOf(block.of)];
			case "code":
				return [`\`${block.text}\``];
			case "list": {
				let next = block.start;
				return block.items.map(({ number, of }) => {
					if (next !== undefined) next = number ?? next;
					const sign = next === undefined ? "-" : next++;
					return `${sign} ${said(of).join(" ")}`;
				});
			}
			default:
				return [block.kind];
		}
	});
/** A table of one cell with this in it, and another cell after it, with room under it. */
const around = (...cell: string[]) => [
	"<table>",
	"<tr><td>",
	...cell,
	"</td><td>END</td></tr>",
	"",
	"",
	"",
	"</table>",
];
const cellsOf = (...cell: string[]) => {
	const [table] = read(...around(...cell));
	if (table.kind !== "table") throw new Error("no table");
	return table.rows[0];
};

test("a cell over several rows ends with its part of the table", () => {
	const rows = (...lines: string[]) => tables(lines.join("\n"));
	expect(
		rows(
			"<table>",
			'<thead><tr><th rowspan="2">Sample</th><th>Reads</th></tr></thead>',
			"<tbody><tr><td>s1</td><td>10</td></tr>",
			"<tr><td>s2</td><td>20</td></tr></tbody>",
			"</table>",
		),
	).toEqual([["Sample/Reads", "s1/10", "s2/20"]]);
	// Where two go over the same column, each is counted: the longer still holds it after the shorter.
	expect(
		rows(
			"<table>",
			"<tr><td>a</td><td rowspan=3>b</td><td>c</td></tr>",
			"<tr><td colspan=2>d</td><td>e</td></tr>",
			"<tr><td>f</td><td>g</td></tr>",
			"",
			"</table>",
		),
	).toEqual([["//", "a/b/c", "d//e", "f//g"]]);
	// A foot that is written first stands last.
	expect(
		rows(
			"<table>",
			"<tfoot><tr><td>sum</td></tr></tfoot>",
			"<tbody><tr><td>1</td></tr></tbody>",
			"",
			"</table>",
		),
	).toEqual([["", "1", "sum"]]);
});

test("the rows of a table stand on the last of its lines, so that each line of the source leads to it", () => {
	const parts = partsOf(
		asWritten(
			[
				"Before.",
				"",
				"<table>",
				"<caption>Counts</caption>",
				"<tr><th>a</th></tr>",
				"<tr><td>",
				"1",
				"</td></tr>",
				"</table>",
				"After.",
			].join("\n"),
		),
	);
	// The block of a line is the last that begins at it or over it.
	const at = (line: number) =>
		[...parts].reverse().find(({ begins }) => begins <= line)?.block.kind;
	expect([3, 4, 5, 6, 7].map(at)).toEqual(Array(5).fill("table"));
	// Its caption is over it, and what follows it is not one more row.
	expect([at(2), at(9)]).toEqual(["paragraph", "paragraph"]);
});

test("code in a cell keeps its signs, and a tag in code is a word", () => {
	expect(
		tables(
			"<table>\n<tr><th>pattern</th></tr>\n\n<tr><td><code>\\.csv</code></td></tr>\n\n</table>",
		),
	).toEqual([["pattern", "\\.csv"]]);
	same(
		"<table><tr><td>",
		"",
		"Use `<td>` for cells",
		"",
		"</td><td>z</td></tr>",
		"</table>",
	);
	// Code under words has lines, which no cell has.
	for (const code of [["```", "a*b*c", "```"], ["    a*b*c"]])
		same("<table><tr><td>", "", "Words", "", ...code, "", "</td></tr></table>");
	same("<table><tr><td>Words", "", "```", "a", "```", "</td></tr></table>");
});

test("an address in a cell ends where a bare one does, and where a sign by its number begins", () => {
	const [table] = read(
		"<table>",
		"<tr><td>https://a.org/{sample}.gz</td><td>&lt;https://b.org/x&gt;</td><td>(https://c.org/y).`</td></tr>",
		"",
		"</table>",
	);
	if (table.kind !== "table") throw new Error("no table");
	expect(table.rows[0].map(wordsOf)).toEqual([
		"https://a.org/{sample}.gz",
		"<https://b.org/x>",
		"(https://c.org/y).`",
	]);
	expect(
		table.rows[0].map((cell) =>
			cell.flatMap((one) => (one.kind === "link" ? [one.to] : [])),
		),
	).toEqual([
		["https://a.org/{sample}.gz"],
		["https://b.org/x"],
		["https://c.org/y"],
	]);
});

test("the numbers of a list are those that it has", () => {
	expect(
		said(read('<ol start="0">', "<li>a</li>", "<li>b</li>", "</ol>")),
	).toEqual(["0 a", "1 b"]);
	expect(
		said(
			read("<ol>", "<li>a</li>", '<li value="5">b</li>', "<li>c</li>", "</ol>"),
		),
	).toEqual(["1 a", "5 b", "6 c"]);
	// One that goes down, or that is no number or not one that "1." says, leaves the list as it was written.
	for (const stays of [
		["<ol>", "<li>a</li>", '<li value="1">b</li>', "</ol>"],
		["<ol reversed>", "<li>a</li>", "<li>b</li>", "</ol>"],
		["<ol start=-1>", "<li>a</li>", "</ol>"],
		["<ol>", '<li value="x">a</li>', "</ol>"],
		["<ol>", "<li type=a>a</li>", "</ol>"],
	])
		same(...stays);
	// A list of signs has no numbers to go by.
	expect(said(read("<ul>", '<li value="x">a</li>', "</ul>"))).toEqual(["- a"]);
	const cell = (html: string) =>
		tables(`<table>\n<tr><td>${html}</td></tr>\n\n</table>`);
	expect(cell("<ol><li value=5>a</li><li>b</li></ol>")).toEqual([
		["", "5. a 6. b"],
	]);
	expect(cell("<ol type=a><li>x</li></ol>")).toEqual([]);
	expect(cell("<ol><li value=x>x</li></ol>")).toEqual([]);
});

test("two lists with numbers stay two, and words under a list are not its last item's", () => {
	const kinds = (...lines: string[]) =>
		read(...lines).map((block) =>
			block.kind === "list" ? block.start : block.kind,
		);
	const first = ["<ol>", "<li>a</li>", "</ol>"];
	const parted = [1, "paragraph", 1];
	expect(kinds(...first, "<ol>", "<li>b</li>", "</ol>")).toEqual(parted);
	expect(kinds(...first, "", "<ol>", "<li>b</li>", "</ol>")).toEqual(parted);
	expect(kinds(...first, "", "<ol><li>b</li></ol>")).toEqual(parted);
	expect(kinds("1. a", "", "<ol>", "<li>b</li>", "</ol>")).toEqual(parted);
	// Where nothing can part them, the one that would be counted on stays as it was written.
	for (const second of [
		["<ol start=3>", "<li>b</li>", "</ol>"],
		["<ol><li>b</li></ol>"],
	])
		expect(said(read(...first, ...second)).at(-1)).toContain("<li>b</li>");
	expect(said(read(...first, "", "1. b"))[0]).toContain("<li>a</li>");
	expect(
		said(read("<ul>", "<li>a</li>", "</ul>", "", "  Words.")),
	).toHaveLength(2);
});

test("an item says what it says, with or without an empty line in the list", () => {
	expect(
		said(
			read("<ul>", "<li>---</li>", "<li>--</li>", "<li>>5 nt</li>", "</ul>"),
		),
	).toEqual(["- ---", "- --", "- >5 nt"]);
	expect(
		said(read("<ul>", "<li>*a* \\* `b`</li>", "", "<li>[x](y)</li>", "</ul>")),
	).toEqual(["- *a* \\* `b`", "- [x](y)"]);
	const code = (language: string, ...lines: string[]) =>
		said(
			read(
				"<ul>",
				"<li>",
				"",
				`\`\`\`${language}`,
				...lines,
				"```",
				"",
				"</li>",
				"</ul>",
			),
		);
	expect(code("py", "def f():", "    return 1")).toEqual([
		"- `def f():\n    return 1`",
	]);
	// The tags in code are words of it.
	expect(code("html", "<ul><li><table>", "</li>")).toEqual([
		"- `<ul><li><table>\n</li>`",
	]);
	expect(code("html", "<p>x")).toEqual(["- `<p>x`"]);
	// A break at the head of an item says nothing, and what follows it begins no block.
	const [list] = read("<ul>", "<li><br>- a</li>", "</ul>");
	expect(
		list.kind === "list" &&
			list.items[0].of.map((one) =>
				one.kind === "paragraph" ? wordsOf(one.of) : one.kind,
			),
	).toEqual(["- a"]);
	expect(said(read("<ul>", "<li>a <!-- x | y --></li>", "</ul>"))).toEqual([
		"- a <!-- x | y -->",
	]);
});

test("a list in an item stays as deep as it stood, and a table in a table or a quote stays", () => {
	const [outer] = read(
		"- a",
		"  - b",
		"",
		"    <ul>",
		"    <li>c</li>",
		"    </ul>",
	);
	const [, inner] = outer.kind === "list" ? outer.items[0].of : [];
	expect(
		inner?.kind === "list" && inner.items[0].of.map(({ kind }) => kind),
	).toEqual(["paragraph", "list"]);
	// The inner table has room for its rows, and the outer one cannot have a table in a cell.
	same(
		"<table>",
		"<tr><td>",
		"<table>",
		"<tr><td>a</td></tr>",
		"",
		"",
		"</table>",
		"</td></tr>",
		"</table>",
	);
	same("> <table>", "<tr><td>a</td></tr>", "", "</table>");
});

test("a sign by its name ends an address, a list ends under words, and Markdown's signs are read in a Markdown cell", () => {
	const [address] = cellsOf("https://a.org/&lt;id&gt;.gz");
	expect(wordsOf(address)).toBe("https://a.org/<id>.gz");
	expect(
		address.flatMap((one) => (one.kind === "link" ? [one.to] : [])),
	).toEqual(["https://a.org/"]);
	expect(cellsOf("https://a.org/?q=1&amp;lt;").map(wordsOf)[0]).toBe(
		"https://a.org/?q=1&lt;",
	);
	// With no item open any more, what is indented under an empty line is code, which no cell holds.
	same(...around("", "- a", "", "Words", "", "    x = 1", ""));
	expect(cellsOf("", "<code>\\*.csv</code>", "").map(wordsOf)).toEqual([
		"*.csv",
		"END",
	]);
});

test("two pieces of code side by side are two", () => {
	const [block] = read("<kbd>Ctrl</kbd><kbd>C</kbd> and `a`<code>b</code>");
	if (block.kind !== "paragraph") throw new Error("no words");
	expect(
		block.of.flatMap((one) => (one.kind === "code" ? [one.text] : [])),
	).toEqual(["Ctrl", "C", "a", "b"]);
});

test("words between two style sheets stay, and a table has its own name", () => {
	const table = ["<table>", "<tr><td>a</td></tr>", "", "</table>"];
	expect(
		said(read("<style>a{}</style> Words", "b </style>", ...table))[0],
	).toContain("Words");
	const fence = ["```html", "<style>", "```", "Words", "</style>"];
	expect(said(read(...fence, ...table)).slice(0, 2)).toEqual([
		"`<style>`",
		"Words </style>",
	]);
	expect([
		...withNames('<table id="counts">\n<tr><td>a</td></tr>\n\n</table>').named,
	]).toEqual([["counts", 0]]);
});

test("a cell of HTML keeps its signs, its room and its comment to itself", () => {
	expect(cellsOf("a <!-- x | y -->").map(wordsOf)).toEqual([
		"a <!-- x | y -->",
		"END",
	]);
	// Words and no formula, which would be told from them only by how it looks.
	expect(cellsOf("$u$ of \\(v\\)")[0].map(({ kind }) => kind)).toEqual([
		"text",
	]);
	// Braces after a picture are words in HTML, and no words for a program.
	expect(wordsOf(cellsOf("<img src=a.png>{.x}")[0])).toContain("{.x}");
	expect(wordsOf(cellsOf("1\u00a0\u00a0000")[0])).toBe("1\u00a0\u00a0000");
	expect(cellsOf("", "a  ", "b\\", "c", "")[0].map(({ kind }) => kind)).toEqual(
		["text", "break", "text", "break", "text"],
	);
});

test("what a cell or an item cannot hold leaves the table and the list as written", () => {
	same(...around("<ul><li>a<ul><li>b</li></ul></li></ul>"));
	same(...around("", "- a", "  - b", ""));
	same(
		"<table>",
		"<input type=checkbox>",
		"<tr><td>a</td></tr>",
		"",
		"",
		"</table>",
	);
	same("<ul>", "<li><h3>a</h3></li>", "</ul>");
	same("<ul>", "<li><table><tr><td>a</td></tr></table></li>", "</ul>");
	same("> <table>", "> <tr><td>a</td></tr>", "> ", "> ", "> </table>");
	// In code there is room enough for it too.
	same(
		"~~~",
		"",
		"<table>",
		"<tr><td>a</td></tr>",
		"",
		"",
		"</table>",
		"",
		"~~~",
	);
	// Directly under the rows of another it would be more of them.
	same("| a |", "|---|", "<table><tr><th>b</th></tr>", "</table>");
});

test("a column stands to a side only if all its cells do, and a list stays in its item", () => {
	const lines = written(
		"<table>",
		'<tr><th align="right">a</th><th align="right">b</th></tr>',
		'<tr><td>c</td><td align="right">d</td></tr>',
		"</table>",
	);
	expect(lines).toContain("|---|--:|");
	const [list] = read("10. x", "", "    <ul>", "    <li>a</li>", "    </ul>");
	expect(
		list.kind === "list" && list.items[0].of.map(({ kind }) => kind),
	).toEqual(["paragraph", "list"]);
});

test("bold before a word has the marks that end it after its signs, and two bolds are one only on a line", () => {
	for (const [html, is] of [
		["<b>Note:</b><span>text</span>", "**Note**:text"],
		["<b>Note:</b>text", "**Note**:text"],
		["<b>Fig. 1.</b>Legend", "**Fig. 1**.Legend"],
		["<b>注意：</b>内容", "**注意**：内容"],
		["<b>Note:</b> text", "**Note:** text"],
	]) {
		expect(written(html), html).toEqual([is]);
		const [block] = read(html);
		expect(block.kind === "paragraph" && block.of[0].kind, html).toBe("strong");
	}
	expect(asWritten("<b>a</b><b>b\n</b>")).toBe("**a**<b>b\n</b>");
});

/** As long to read as so many of one piece, or of several, are long. */
const hostile = (many: number) => [
	...[
		"$",
		"`",
		"$$\n",
		"<sub>",
		"<!--",
		"<",
		"<a ",
		'<a x="',
		"<a href=x>",
		"</a>",
		"<b>",
		"</b>",
		"<b>x</b>",
		"<code>",
		"<img ",
		"<div>",
		"<div>\n",
		"<p></p>",
		"<summary>",
		"</summary>",
		"[",
		"](",
		"[a]",
		"[a][",
		"[a]: b\n",
		"===\n",
		"a\n---\n",
		"- a\n",
		"|\n|-\n",
		"> ",
		"<h1>",
		"</h1>",
		"<h1>\n",
		"<h1>x</h1>\n",
		"<h1></h1>",
		"<picture>",
		"<source>",
		"<br>",
		"<br>\n",
		"{",
		"{.a ",
		"[a](b){",
		"[a](b){.x}",
		"[//]: #\n",
		"[//]: # (a)\n",
		"<a id=x></a>",
		"<a id=x></a>\n",
		"# {#a}\n",
		"</b><b>",
		"<i>*</i>",
		"- <div>\n  a\n",
		"<p>a</p>\n",
		"[a]: b\n\n1. [a]\n\n",
		"<code>\\_</code> ",
	].flatMap((one) => [one.repeat(many), `[a]: b\n\n# x${one.repeat(many)}y`]),
	`${"<div>".repeat(many)}x${"</div>".repeat(many)}`,
	`x ${"<p></p>".repeat(many)}`,
	`${"<a href=x>y ".repeat(many / 10)}${"</a>".repeat(many / 10)}`,
	`${"<b>x ".repeat(many)}${"</b>".repeat(many)}`,
	`<b>x${" ".repeat(many)}</b>`,
	`[r]: u\n\n${"[".repeat(many)}${"[r]".repeat(many)}`,
	`[r]: u\n\n${"[](".repeat(many)}`,
	`${" ".repeat(many)}- [x]`,
	// Nested links around a "]", nested summaries, and tags that each look for their end past the others.
	`${"<a href=x>".repeat(many / 2)}]${"</a>".repeat(many / 2)}`,
	`<div>\n${"<summary>".repeat(many / 4)}x${"</summary>".repeat(many / 4)}`,
	// Tags that never end, one with more attributes than any and one with a "<" in the words of each.
	`<a ${"b='\"' ".repeat(many)}`,
	`${'<a x="<a " '.repeat(many)}`,
	`[a]: ${"<"}${' "'.repeat(many)}>`,
	`<code>${"` ".repeat(many * 3)}</code>`,
	// Headings and pictures in one another, breaks by the thousand, and braces and comments that do not end.
	`<h1>\n${"x\n".repeat(many)}</h1>`,
	`${"<h1>".repeat(many / 2)}x${"</h1>".repeat(many / 2)}`,
	`x${"<h1></h1>".repeat(many / 2)}${" ".repeat(many * 3)}`,
	`${"<a id=x></a>".repeat(many / 2)}${"<h1></h1>".repeat(many / 2)}`,
	`${"<picture>".repeat(many / 2)}<img>${"</picture>".repeat(many / 2)}`,
	`x ${"<br> ".repeat(many)}`,
	`${"<br> ".repeat(many)}x`,
	`[a](b){${"k=v ".repeat(many)}`,
	`[a](b){k="${"x ".repeat(many)}`,
	`## ${"{".repeat(many)}}`,
	`[//]: # (${") ".repeat(many)}x`,
	`${"<a name=x></a> ".repeat(many / 2)}x\n===`,
	`<a name=x></a>${" <a ".repeat(many)}\n===`,
	// Tables and lists that are not closed, in one another, or on one long line, and more cells than were written.
	"<table>\n".repeat(many / 4),
	`${"<table>\n".repeat(many / 4)}${"</table>\n".repeat(many / 4)}`,
	`${"<ul>\n".repeat(many / 5)}${"</ol>\n".repeat(many / 5)}`,
	`${"<ul>\n<li>a\n".repeat(many / 33)}${"</li>\n</ul>\n".repeat(many / 33)}`,
	`${"<div>".repeat(many / 10)}${"<table></table>".repeat(many / 20)}`,
	`${"<ul></ul>".repeat(many / 12)}${"</div>".repeat(many / 10)}`,
	`${">".repeat(many / 3)}${"<ul></ul>".repeat(many / 16)}`,
	"</style>\n<table>\n<tr>\n<td>a</td>\n</tr>\n</table>\n\n".repeat(many / 50),
	`<table>\n${'<tr><td colspan="1000">a</td></tr>\n'.repeat(many / 50)}\n</table>`,
	`<table>\n<tr>\n${'<td rowspan="10000">a</td>\n'.repeat(many / 111)}</tr>\n${"<tr><td>b</td></tr>\n".repeat(many / 33)}</table>`,
	`<table>\n<tr>\n${"<td>a</td>\n".repeat(many / 111)}<td rowspan="10000">a</td></tr>\n${"<tr></tr>\n".repeat(many / 12)}</table>`,
	`<table>\n<tr><td>${"<!-- ".repeat(many / 5)}</td></tr>\n\n</table>`,
	`<table>\n<tr><td>${"a_*[`<".repeat(many / 6)}</td></tr>\n\n</table>`,
	`<table>\n<tr><td>\n\n${"a | ".repeat(many / 4)}\n\n</td></tr>\n</table>`,
	"<summary><h3>".repeat(many / 13),
	`<span>${" ".repeat(50)}a</span>`.repeat(many / 60),
	"<p>a\n".repeat(many / 5),
	"<p>a\n</p>".repeat(many / 9),
	// Bold in bold, each with a star, anchors with spans by the thousand, and one address with no end of names in it.
	`${"<b> * ".repeat(many / 5)}${"</b>".repeat(many / 5)}`,
	`a <a name=x>${"<span></span> ".repeat(many / 2)}`,
	`<a href="${"&amp;".repeat(many)}">x</a>`,
	// Pictures by the thousand on one line, and openers of formulas before one long run of "\\".
	`${"<img src=a> ".repeat(many / 4)}`,
	`${"\\[".repeat(many / 2)}${"\\".repeat(many * 2)}`,
	`<table>\n<tr><td>${"https://a.org/x).` ".repeat(many / 20)}</td></tr>\n\n</table>`,
	`<ul>\n${"<li>a</li>\n".repeat(many / 20)}</ul>\n`.repeat(20),
	"<ul>\n<li>a</li>\n</ul>\n\n".repeat(many / 24),
];

test("it takes no longer than the text is long", () => {
	test.setTimeout(120_000);
	const many = 30_000;
	const took = (text: string) => {
		const began = performance.now();
		asWritten(text);
		return performance.now() - began;
	};
	const longer = hostile(many);
	for (const [i, text] of hostile(many / 3).entries()) {
		// Three times as long a text takes about three times as long; by the square it would take nine times as long. How fast the
		// machine is does not come into that. Other work on it can make one of the two long, so it has three tries.
		let grows = Number.POSITIVE_INFINITY;
		for (let attempt = 0; attempt < 3 && grows >= 6; attempt++)
			grows = took(longer[i]) / Math.max(took(text), 15);
		expect(grows, JSON.stringify(longer[i].slice(0, 40))).toBeLessThan(6);
	}
});
