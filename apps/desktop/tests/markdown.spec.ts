// How an agent's Markdown is read (`src/design-system/markdown.ts`): what it writes in fact, and what it could write to a person's harm.
import { expect, test } from "@playwright/test";
import {
	type Block,
	type Inline,
	inlineOf,
	markdown,
	pieces,
} from "../src/design-system/markdown";

/** The tree in one line, with the names of its parts: "<b>bold</b>". */
const words = (all: readonly Inline[]): string =>
	all
		.map((one) => {
			switch (one.kind) {
				case "text":
					return one.text;
				case "code":
					return `<code>${one.text}</code>`;
				case "break":
					return "<br>";
				case "link":
					return `<${one.picture ? "picture" : "a"} ${one.to}>${words(one.of)}</a>`;
				default:
					return `<${one.kind}>${words(one.of)}</${one.kind}>`;
			}
		})
		.join("");
const blocks = (all: readonly Block[]): string =>
	all
		.map((one) => {
			switch (one.kind) {
				case "paragraph":
					return `<p>${words(one.of)}</p>`;
				case "heading":
					return `<h${one.level}>${words(one.of)}</h${one.level}>`;
				case "code":
					return `<pre ${one.language ?? ""}>${one.text}</pre>`;
				case "quote":
					return `<quote>${blocks(one.of)}</quote>`;
				case "rule":
					return "<hr>";
				case "table":
					return `<table ${one.align.map((at) => at ?? "-").join()}>${[one.head, ...one.rows].map((row) => row.map(words).join("|")).join("/")}</table>`;
				default:
					return `<${one.start === undefined ? "ul" : `ol ${one.start}`}${one.loose ? " loose" : ""}>${one.items.map(({ done, of }) => `<li${done === undefined ? "" : done ? " x" : " o"}>${blocks(of)}</li>`).join("")}</${one.start === undefined ? "ul" : "ol"}>`;
			}
		})
		.join("");
const read = (text: string, live = false) => blocks(markdown(text, live));

test("paragraphs, headings and rules", () => {
	expect(read("One line\nand the next.\n\nAnother.")).toBe(
		"<p>One line and the next.</p><p>Another.</p>",
	);
	expect(read("## What I did\nI read it.\n---\nEnd")).toBe(
		"<h2>What I did</h2><p>I read it.</p><hr><p>End</p>",
	);
	expect(read("# Title ##")).toBe("<h1>Title</h1>");
	expect(read("# C#")).toBe("<h1>C#</h1>");
	expect(read("#1 is no heading\n#include neither")).toBe(
		"<p>#1 is no heading #include neither</p>",
	);
	expect(read("Two spaces  \nor a sign\\\nbreak a line")).toBe(
		"<p>Two spaces<br>or a sign<br>break a line</p>",
	);
	expect(read("")).toBe("");
	expect(read("\r\n a\r\nb \r\n")).toBe("<p>a b</p>");
});

test("lists as agents write them", () => {
	expect(read("I found:\n- one\n- two\n  - deeper\n- three")).toBe(
		"<p>I found:</p><ul><li><p>one</p></li><li><p>two</p><ul><li><p>deeper</p></li></ul></li><li><p>three</p></li></ul>",
	);
	// Two spaces under a number, which CommonMark takes for a list of its own.
	expect(read("1. First\n  - a\n  - b\n2. Second")).toBe(
		"<ol 1><li><p>First</p><ul><li><p>a</p></li><li><p>b</p></li></ul></li><li><p>Second</p></li></ol>",
	);
	expect(read("1. First\n\n2. Second\n\n   More of it.")).toBe(
		"<ol 1 loose><li><p>First</p></li><li><p>Second</p><p>More of it.</p></li></ol>",
	);
	// Code that was not indented ends the list, and the numbers go on.
	expect(read("1. Run:\n```bash\nls\n```\n2. Look")).toBe(
		"<ol 1><li><p>Run:</p></li></ol><pre bash>ls</pre><ol 2><li><p>Look</p></li></ol>",
	);
	expect(read("1. Run:\n   ```bash\n   ls\n\n     -l\n   ```\n2. Look")).toBe(
		"<ol 1><li><p>Run:</p><pre bash>ls\n\n  -l</pre></li><li><p>Look</p></li></ol>",
	);
	expect(read("- [x] read\n- [ ] plot")).toBe(
		"<ul><li x><p>read</p></li><li o><p>plot</p></li></ul>",
	);
	expect(read("- a line\nthat goes on\n\nAfter it")).toBe(
		"<ul><li><p>a line that goes on</p></li></ul><p>After it</p>",
	);
	// Another sign begins another list.
	expect(read("- a\n* b")).toBe(
		"<ul><li><p>a</p></li></ul><ul><li><p>b</p></li></ul>",
	);
	expect(read("In the year\n2026. It was cold.")).toBe(
		"<p>In the year 2026. It was cold.</p>",
	);
	expect(read("-5 °C, and 3.5 of them\n+1")).toBe(
		"<p>-5 °C, and 3.5 of them +1</p>",
	);
	expect(read("- - -")).toBe("<hr>");
	expect(read("-")).toBe("<ul><li></li></ul>");
	// An empty line in the list within it is that one's alone.
	expect(read("- a\n  - b\n\n  - c\n- d")).toBe(
		"<ul><li><p>a</p><ul loose><li><p>b</p></li><li><p>c</p></li></ul></li><li><p>d</p></li></ul>",
	);
	expect(read("- a\n\n\n- b\n\nc")).toBe(
		"<ul loose><li><p>a</p></li><li><p>b</p></li></ul><p>c</p>",
	);
});

test("code stands as it was written", () => {
	expect(
		read("```python title=a\ndf = a * b * c  # **no**\n\n\tx\n```\nend"),
	).toBe("<pre python>df = a * b * c  # **no**\n\n\tx</pre><p>end</p>");
	// What is copied of it runs: make asks for its tab, also in the item of a list.
	expect(
		read("1. Do\n\n   ```make\n   all:\n   \tcc a.c\n   ```\n\n\tend"),
	).toBe(
		"<ol 1 loose><li><p>Do</p><pre make>all:\n\tcc a.c</pre><p>end</p></li></ol>",
	);
	expect(read("~~~\n```\n~~~")).toBe("<pre >```</pre>");
	expect(read("````md\n```\na\n```\n````")).toBe("<pre md>```\na\n```</pre>");
	expect(read("Text\n\n    indented\n\n    twice\n\nText")).toBe(
		"<p>Text</p><pre >indented\n\ntwice</pre><p>Text</p>",
	);
	// One that has not ended goes on to the end.
	expect(read("```\na\nb")).toBe("<pre >a\nb</pre>");
	expect(read("```ls``` is a command")).toBe(
		"<p><code>ls</code> is a command</p>",
	);
});

test("tables, with a sign that says where the numbers stand", () => {
	expect(
		read(
			"| Family | Records |\n|:---|---:|\n| `RF00167` | **48** |\n| a \\| b |\n\nEnd",
		),
	).toBe(
		"<table left,right>Family|Records/<code>RF00167</code>|<strong>48</strong>/a | b|</table><p>End</p>",
	);
	expect(read("a | b\n--|:-:\n1 | 2 | 3")).toBe(
		"<table -,center>a|b/1|2</table>",
	);
	expect(read("Counts:\na | b\n--|--\n1<br>2 | 3")).toBe(
		"<p>Counts:</p><table -,->a|b/1<br>2|3</table>",
	);
	// No row of dashes, or one with other cells: no table.
	expect(read("a | b\nc | d")).toBe("<p>a | b c | d</p>");
	expect(read("a | b\n---")).toBe("<p>a | b</p><hr>");
});

test("emphasis, and the signs that are none", () => {
	const line = (text: string) => words(inlineOf(text));
	expect(line("**bold**, *slanted*, __bold__, _slanted_, ~~gone~~")).toBe(
		"<strong>bold</strong>, <em>slanted</em>, <strong>bold</strong>, <em>slanted</em>, <del>gone</del>",
	);
	expect(line("***both*** and **a *b* c**")).toBe(
		"<em><strong>both</strong></em> and <strong>a <em>b</em> c</strong>",
	);
	for (const same of [
		"a * b * c",
		"stem_3_id and __init__.py's _x",
		"2 ** 3 ** 2",
		"*.csv and data/*",
		"~5 nt, ~~ and ~a~",
		"5' and 3'",
		"a_b",
		"[1, 2] and [a](",
		"x < y > z & R&D",
		"![",
		"\\d+",
	])
		expect(line(same)).toBe(same.replace("__init__", "<strong>init</strong>"));
	expect(line("\\*not\\* \\`this\\`")).toBe("*not* `this`");
	expect(line("`` a`b `` and ` `")).toBe("<code>a`b</code> and <code> </code>");
	expect(line("`**a**` `b")).toBe("<code>**a**</code> `b");
	expect(line("**`a`**")).toBe("<strong><code>a</code></strong>");
	expect(line("&lt;b&gt; &amp;amp; &copy;")).toBe("<b> &amp; &copy;");
	expect(line("**Größe:** 5")).toBe("<strong>Größe:</strong> 5");
});

test("a link has the address that was written, and a page has nothing of the agent's in it", () => {
	const line = (text: string) => words(inlineOf(text));
	expect(line('[Rfam](https://rfam.org/a_(b) "t") now')).toBe(
		"<a https://rfam.org/a_(b)>Rfam</a> now",
	);
	expect(line("See https://rfam.org/x_y_z. And (https://a.org/b(c)).")).toBe(
		"See <a https://rfam.org/x_y_z>https://rfam.org/x_y_z</a>. And (<a https://a.org/b(c)>https://a.org/b(c)</a>).",
	);
	expect(line("<https://a.org> <mailto:a@b.org>")).toBe(
		"<a https://a.org>https://a.org</a> <a mailto:a@b.org>a@b.org</a>",
	);
	expect(line("[data/x.csv](/data/x.csv:12) [a b](<my file.csv>)")).toBe(
		"<a /data/x.csv:12>data/x.csv</a> <a my file.csv>a b</a>",
	);
	// The words can name another place: the address is what counts, and the words are not a link of their own.
	expect(line("[https://good.org](https://bad.org)")).toBe(
		"<a https://bad.org>https://good.org</a>",
	);
	expect(line("[**a** `b`](x) [](y)")).toBe(
		"<a x><strong>a</strong> <code>b</code></a> <a y>y</a>",
	);
	expect(line("![a map](https://a.org/m.png)")).toBe(
		"<picture https://a.org/m.png>a map</a>",
	);
	expect(line("[![m](p.png)](x)")).toBe("<a x><picture p.png>m</a></a>");
	expect(read('<img src=x onerror="a()"><script>b</script>')).toBe(
		'<p><img src=x onerror="a()"><script>b</script></p>',
	);
	expect(line("[a](javascript:b)")).toBe("<a javascript:b>a</a>");
	expect(line("xhttps://a.org https://")).toBe("xhttps://a.org https://");
});

test("quotes, and lists in them", () => {
	expect(read("> a\n> - b\n>\n> c\n\nd")).toBe(
		"<quote><p>a</p><ul><li><p>b</p></li></ul><p>c</p></quote><p>d</p>",
	);
	expect(read(">".repeat(100))).toContain("<quote>");
});

test("while it is being written, what stands open at its end is drawn as closed", () => {
	expect(read("It is **very impor", true)).toBe(
		"<p>It is <strong>very impor</strong></p>",
	);
	expect(read("It is **very important*", true)).toBe(
		"<p>It is <strong>very important</strong></p>",
	);
	expect(read("Run `pip inst", true)).toBe("<p>Run <code>pip inst</code></p>");
	expect(read("Run `", true)).toBe("<p>Run </p>");
	expect(read("- a\n- see [Rfam](https://rf", true)).toBe(
		"<ul><li><p>a</p></li><li><p>see Rfam</p></li></ul>",
	);
	// Only at the end, and only while there is more to come.
	expect(read("**a\n\nb", true)).toBe("<p>**a</p><p>b</p>");
	expect(read("It is **very impor")).toBe("<p>It is **very impor</p>");
	// At every letter of it, what stands there stays: nothing that was drawn turns back into signs.
	const whole = "The **first** has `a_b` and [x](https://a.org).";
	for (let n = 1; n <= whole.length; n++)
		expect(read(whole.slice(0, n), true)).not.toMatch(/\*\*|`|\]\(/);
	// Nor does a table begin as a line of its signs, in the item of a list neither.
	const table =
		"| Family | `a\\|b` |\n| :--- | ---: |\n| SAM | **128** |\n| `TPP` | [87](x.csv) |";
	for (const all of [
		table,
		`Text\n${table}`,
		`- a\n\n  ${table.replaceAll("\n", "\n  ")}`,
	])
		for (let n = all.indexOf("|") + 1; n <= all.length; n++) {
			const drawn = read(all.slice(0, n), true);
			expect(drawn).toContain("<table");
			expect(drawn).not.toMatch(/\*\*|\]\(|<p>[^<]*\||---|`/);
		}
	expect(read("|r| > 0.8 in all", true)).toBe("<p>|r| > 0.8 in all</p>");
	expect(read("| a | b |\nno table", true)).toBe("<p>| a | b | no table</p>");
	expect(read("| a | b |")).toBe("<p>| a | b |</p>");
});

test("each block has the lines that it was read from, and says the same when it is read from them alone", () => {
	const text =
		"# A\n\nOne\ntwo\n- a\n\n  - b\n\n```\n\nx\n```\n| a |\n| - |\n| b |\n\n> q\n---\nEnd\n\n";
	const all = pieces(text);
	expect(all.map(({ block }) => block.kind).join()).toBe(
		"heading,paragraph,list,code,table,quote,rule,paragraph",
	);
	expect(
		all
			.map((one) => one.text)
			.join("\n")
			.trimEnd(),
	).toBe(text.trimEnd());
	for (const { block, text } of all)
		expect(blocks(markdown(text))).toBe(blocks([block]));
});

test("nothing that was written is lost, whatever it is, and it takes no longer than the text is long", () => {
	const signs = [
		..."*_~`[]()<>!|-+#>&\\ \n.1ahé\u{1f600}\t",
		"\n\n",
		"**",
		"```",
		"- ",
		"1. ",
		"](",
		"https://a.b",
		"    ",
		"|--|",
	];
	// The same every time.
	let seed = 7;
	const next = (n: number) => {
		seed = (seed * 48271) % 2147483647;
		return seed % n;
	};
	const letters = (text: string) => text.match(/[ahé\u{1f600}]/gu)?.length ?? 0;
	const said = (node: unknown): string =>
		Array.isArray(node)
			? node.map(said).join("")
			: typeof node === "object" && node !== null
				? Object.entries(node)
						.filter(([key]) => !["kind", "picture", "align"].includes(key))
						.map(([, value]) => said(value))
						.join("")
				: typeof node === "string"
					? node
					: "";
	for (let i = 0; i < 20_000; i++) {
		const text = Array.from(
			{ length: 1 + next(14) },
			() => signs[next(signs.length)],
		).join("");
		// An address that is still being written waits until it is whole.
		markdown(text, true);
		const tree = markdown(text);
		// The words of a language after "```", and cells that a table has no column for, are the only ones that may be left out.
		if (!/```|~~~|\|/.test(text))
			expect(letters(said(tree)), JSON.stringify(text)).toBeGreaterThanOrEqual(
				letters(text),
			);
	}
	const LONG = 60_000;
	for (const one of [
		"*",
		"*a ",
		"**a",
		"_a_",
		"`",
		"` ``",
		"[",
		"[a](",
		"](",
		"![",
		"<",
		"> ",
		"- ",
		"1. a\n",
		"  - a\n",
		"|",
		"|a\n|-\n",
		"# ",
		" ",
		"\\",
		"https://",
		"(https://a",
		"a) ",
		"~~a",
		"\n",
		"    \n",
	]) {
		const text = one.repeat(LONG / one.length);
		const began = performance.now();
		markdown(text, true);
		markdown(`# a${text}b`);
		expect(performance.now() - began, JSON.stringify(one)).toBeLessThan(1500);
	}
});
