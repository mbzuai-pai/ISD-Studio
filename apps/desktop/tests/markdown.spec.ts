// How an agent's Markdown is read (`src/design-system/markdown.ts`): what it writes in fact, and what it could write to a person's harm.
import { expect, test } from "@playwright/test";
import {
	type Block,
	type Inline,
	inlineOf,
	markdown,
	pieces,
} from "../src/design-system/markdown";
import {
	asHtml,
	leadsTo,
	tableAsCells,
	tableAsHtml,
} from "../src/design-system/markdownCopy";
import { REPORT } from "../src/workspace/dev/report";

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
		"<table left,right>Family|Records/<code>RF00167</code>|<strong>48</strong>/a | b</table><p>End</p>",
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
	expect(line('It is *so*. And (*.csv, "*.tsv").')).toBe(
		'It is <em>so</em>. And (*.csv, "*.tsv").',
	);
	expect(line("*BRCA1*/*BRCA2* and src/*/test, data/*")).toBe(
		"<em>BRCA1</em>/<em>BRCA2</em> and src/*/test, data/*",
	);
	// No space ends a word there.
	expect(line("**重点：**内容，*「甲」*と")).toBe(
		"<strong>重点：</strong>内容，<em>「甲」</em>と",
	);
	expect(line("**서울(한국)**은")).toBe("<strong>서울(한국)</strong>은");
	expect(read("他说**重", true)).toBe("<p>他说<strong>重</strong></p>");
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
	expect(line("[![m](p.png)](x)")).toBe("<a x>m</a>");
	expect(read('<img src=x onerror="a()"><script>b</script>')).toBe(
		'<p><img src=x onerror="a()"><script>b</script></p>',
	);
	expect(line("[a](javascript:b)")).toBe("<a javascript:b>a</a>");
	expect(line("xhttps://a.org https://")).toBe("xhttps://a.org https://");
	expect(line("见 https://rfam.org/x。（https://a.org/b）")).toBe(
		"见 <a https://rfam.org/x>https://rfam.org/x</a>。（<a https://a.org/b>https://a.org/b</a>）",
	);
	expect(line("[Rfam](< https://a.org/x >)")).toBe(
		"<a https://a.org/x>Rfam</a>",
	);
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
	// Also where one "`" stands in the code of another, and where no space tells that a word is over.
	for (const whole of [
		"Use ``a`b`` as its name, ``c ` d``, `e` and ``f``.",
		"他说**重点**，还有*这个*和~~那个~~。",
	])
		for (let n = 1; n <= whole.length; n++)
			expect(read(whole.slice(0, n), true), whole.slice(0, n)).not.toMatch(
				/\*|~|(?<!a|<code>c )`/,
			);
	expect(read("Use ``a`b`", true)).toBe("<p>Use <code>a`b</code></p>");
	expect(read("Use `a``", true)).toBe("<p>Use <code>a</code></p>");
	expect(read("Use it``", true)).toBe("<p>Use it</p>");
	expect(read("Four ```` are no", true)).toBe("<p>Four ```` are no</p>");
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
			// It is there from its second line on: before that nobody knows its columns.
			if (n > all.indexOf("|\n") + 1 + (all.startsWith("-") ? 4 : 1))
				expect(drawn).toContain("<table");
			expect(drawn).not.toMatch(/\*\*|\]\(|<p>[^<]*\||---|`/);
		}
	expect(read("|r| > 0.8 in all", true)).toBe("<p>|r| > 0.8 in all</p>");
	expect(read("| a | b |\nno table", true)).toBe("<p>| a | b | no table</p>");
	expect(read("| a | b |")).toBe("<p>| a | b |</p>");
});

/** All its words, as they stand in sight. */
const wordsIn = (all: readonly Inline[]): string =>
	all
		.map((one) =>
			"text" in one ? one.text : one.kind === "break" ? "\n" : wordsIn(one.of),
		)
		.join("");
const inSight = (all: readonly Block[]): string =>
	all
		.map((one): string => {
			switch (one.kind) {
				case "paragraph":
				case "heading":
					return wordsIn(one.of);
				case "code":
					return one.text;
				case "quote":
					return inSight(one.of);
				case "list":
					return one.items.map(({ of }) => inSight(of)).join("\n");
				case "table":
					return [one.head, ...one.rows]
						.map((row) => row.map(wordsIn).join("\t"))
						.join("\n");
				default:
					return "";
			}
		})
		.join("\n");

test("while it is being written, nothing that stood in sight is taken back", () => {
	for (const text of [
		REPORT,
		"An *early* draft of ***both*** and __this__ and _that_ and ~~gone~~ now.",
		"Use *.csv files, or data/* and 2*x + 3 * 4. It is <b>bold</b>, a<b & c.",
		"1. *One* thing\n2. Two\n\n   ```sh\n   make all\n   ```\n3. Three",
		"~~~\n- a\n1\n``\n~~~\n2026 was long.\n-5 is less.",
		"# Title ##\nText with <br>a break &amp; more &lt;x&gt; &#39;y&#39;",
		"Use ``a`b`` as its name, or ``c`` and `d`. 他说**重点**，还有*这个*。",
		"See https://rfam.org/family/RF00167. And <https://a.org>, [1] and [2, 3].",
		"Line one  \nline two\\\nline three\n\n---\n\n- [x] done\n- [ ] open\n\n> quoted\n> more",
		'**Bold with `code` in it** and [a **link**](https://a.org/x_(y)) or [b](c "d e") end',
	]) {
		let was = "";
		for (let n = 1; n <= text.length; n++) {
			const now = inSight(markdown(text.slice(0, n), true)).trimEnd();
			expect(now.slice(0, was.length), JSON.stringify(text.slice(0, n))).toBe(
				was,
			);
			was = now;
		}
		// And at its end all of it is there.
		expect(inSight(markdown(text)).trimEnd()).toBe(was);
	}
});

test("code and a table say whether their end has come", () => {
	const open = (text: string, live = true) => {
		const last = markdown(text, live).at(-1);
		return last && "open" in last ? last.open : undefined;
	};
	expect(open("```\nmake")).toBe(true);
	expect(open("```\nmake\n```\nSo")).toBeUndefined();
	expect(open("```\nmake", false)).toBeUndefined();
	expect(open("So:\n\n    make")).toBe(true);
	expect(open("So:\n\n    make\n\nThen")).toBeUndefined();
	const table = "| a | b |\n| - | - |\n| 1 | 2 |";
	expect(open(table)).toBe(true);
	expect(open(table, false)).toBeUndefined();
	// A row waits until all of it is there.
	const rows = (text: string) => {
		const [one] = markdown(text, true);
		return one?.kind === "table" ? one.rows.length : undefined;
	};
	expect(rows("| a | b |")).toBeUndefined();
	expect(rows("| a | b |\n|")).toBe(0);
	expect(rows(`${table}\n| 3 | 4`)).toBe(1);
	expect(rows(`${table}\n| 3 \\|`)).toBe(1);
	expect(rows(`${table}\n| 3 |`)).toBe(1);
	expect(rows(`${table}\n| 3 | 4 |`)).toBe(2);
});

test("a link says when its words name another place than it leads to", () => {
	const says = (words: string, to: string) => leadsTo(to, words).says;
	expect(says("rcsb.org", "https://evil.example/rcsb.org")).toBe("rcsb.org");
	expect(says("https://rcsb.org/1abc", "https://rcsb.org.evil.example")).toBe(
		"rcsb.org",
	);
	expect(says("www.rcsb.org", "https://rcsb.org@evil.example/")).toBe(
		"rcsb.org",
	);
	expect(says("see rcsb.org", "notes.md")).toBe("rcsb.org");
	expect(says("a@b.org", "mailto:a@c.org")).toBe("b.org");
	expect(says("huggingface.co/meta", "https://evil.example")).toBe(
		"huggingface.co",
	);
	expect(says("github.io", "https://evil.example/x")).toBe("github.io");
	// Whatever else is in the address, and however the words write it.
	for (const words of ["https://claude.ai/login", "www.claude.ai", "claude.ai"])
		expect(says(words, "https://claude.evil.example/claude.ai")).toBe(
			"claude.ai",
		);
	expect(says("ftp://ftp.ncbi.nlm.nih.gov/x", "https://evil.example")).toBe(
		"ftp.ncbi.nlm.nih.gov",
	);
	expect(says("mbzuai.ac.ae", "https://evil.example")).toBe("mbzuai.ac.ae");
	expect(says("rcsb.org or rfam.org", "https://rcsb.org")).toBe("rfam.org");
	expect(says("rcsb.org", "evil.com/rcsb.org")).toBe("rcsb.org");
	// With a character in it that nobody sees.
	for (const hidden of ["\u200b", "\u202e", "\u00ad", "\u2060"])
		expect(says(`rcsb${hidden}.org`, "https://evil.example")).toBe("rcsb.org");
	// A mail that someone else gets too.
	for (const to of [
		"help@evil.example,help@rfam.org",
		"help@evil.example%2Chelp@rfam.org",
		"help@rfam.org?bcc=x@evil.example",
		"help@rfam.org?subject=a&CC=x%40evil.example",
		"?to=x@evil.example",
	])
		expect(says("help@rfam.org", `mailto:${to}`), to).toBe("rfam.org");
	// "scipy.io" is a module here, and a place elsewhere. Said once too often is better than not at all.
	expect(says("scipy.io", "https://docs.scipy.org/reference/io.html")).toBe(
		"scipy.io",
	);
	expect(says("m\u00fcnchen.de", "https://munchen.de")).toBe("m\u00fcnchen.de");
	for (const [words, to] of [
		["rcsb.org", "https://www.rcsb.org/structure/1abc"],
		["rcsb.org", "https://files.rcsb.org/x"],
		["https://RCSB.org:443/", "https://rcsb.org/"],
		["a@b.org", "mailto:a@b.org?subject=x"],
		["README.md", "https://github.com/a/b/README.md"],
		["umap.py", "scripts/umap.py"],
		["the paper", "https://doi.org/10.1000/1"],
		["10.1038/nature02798", "https://doi.org/10.1038/nature02798"],
		["Fig. 2.a", "https://a.org"],
		["figure1.ai", "figures/figure1.ai"],
		["notes.org", "docs/notes.org"],
		["notes.org", "notes.org#L3"],
		["run.de", "results.v2/run.de"],
		["help@rfam.org", "mailto:help@rfam.org,pdb@rfam.org"],
		["help@rfam.org", "mailto:help%40rfam.org"],
		["mbzuai.ac.ae", "https://www.mbzuai.ac.ae/x"],
		["ftp.ncbi.nlm.nih.gov", "ftp://ftp.ncbi.nlm.nih.gov/genomes/"],
		["RCSB (www.rcsb.org)", "https://www.rcsb.org"],
		["https://m\u00fcnchen.de/x", "https://m\u00fcnchen.de/x"],
		["github.com/a/b", "github.com/a/b"],
		["files.rcsb.org", "https://rcsb.org"],
	])
		expect(says(words, to), `${words} -> ${to}`).toBeUndefined();
	// As a browser reads it: another alphabet cannot pass for this one, and who one signs in as is no place.
	expect(leadsTo("https://rcsb.org@evil.example/", "x").host).toBe(
		"evil.example",
	);
	expect(leadsTo("https://\u0440csb.org", "x").host).toMatch(/^xn--/);
});

test("what is copied for a letter has the form of what is read, and nothing of the agent's as HTML", () => {
	const html = (text: string) => asHtml(markdown(text));
	expect(
		html(
			"# A & B\n\nIt is **so** `x<y>`, ~~not~~ *slanted*.\n\n---\n\n> q\n\n```py\na < b\n```",
		),
	).toBe(
		"<h2>A &amp; B</h2><p>It is <strong>so</strong> <code>x&lt;y&gt;</code>, <del>not</del> <em>slanted</em>.</p><hr><blockquote><p>q</p></blockquote><pre><code>a &lt; b</code></pre>",
	);
	expect(html("3. a\n   - [x] b\n   - [ ] c\n4. d")).toBe(
		'<ol start="3"><li>a<ul><li>☑ b</li><li>☐ c</li></ul></li><li>d</li></ol>',
	);
	expect(html("- [x] a\n\n- [ ] b\n\n- [ ] # c")).toBe(
		"<ul><li><p>☑ a</p></li><li><p>☐ b</p></li><li><p>☐ </p><h2>c</h2></li></ul>",
	);
	expect(html("- a\n\n- b")).toBe(
		"<ul><li><p>a</p></li><li><p>b</p></li></ul>",
	);
	expect(html("<img src=x onerror=a()>")).toBe(
		"<p>&lt;img src=x onerror=a()&gt;</p>",
	);
	// Outside Studio nobody can follow the address of a thing of the project's.
	expect(
		html("In [RNA-1:2-9](isd://3f2a/dataset/1/record/RNA-1/region/2-9)."),
	).toBe("<p>In RNA-1:2-9.</p>");
	// Only to a place, and only where the words do not name another one: nothing warns of that in a letter.
	expect(html('[Rfam](https://rfam.org/?a=1&b="2")')).toBe(
		'<p><a href="https://rfam.org/?a=1&amp;b=&quot;2&quot;">Rfam</a></p>',
	);
	expect(html("[rcsb.org](https://evil.example)")).toBe(
		"<p>rcsb.org (https://evil.example)</p>",
	);
	// What the window marks as hidden is not there: it would turn round the letters after it, or part a name.
	expect(html("[rcsb\u200b.org](https://evil.example) a\u202eb")).toBe(
		"<p>rcsb.org (https://evil.example) ab</p>",
	);
	expect(html("👩\u200d🔬 می\u200cشود")).toBe("<p>👩\u200d🔬 می\u200cشود</p>");
	expect(html("[the set](data/a.csv), [a.csv](a.csv), [x](javascript:a)")).toBe(
		"<p>the set (data/a.csv), a.csv, x (javascript:a)</p>",
	);
	expect(html("![m](https://a.org/m.png)")).toBe(
		'<p><a href="https://a.org/m.png">Picture: m</a></p>',
	);
	const table = html("| a | b |\n|---|--:|\n| **1** | -2.5 |");
	expect(table.replace(/ style="[^"]*"/g, "")).toBe(
		"<table><thead><tr><th>a</th><th>b</th></tr></thead><tbody><tr><td><strong>1</strong></td><td>-2.5</td></tr></tbody></table>",
	);
	expect(table.match(/text-align:right/g)).toHaveLength(2);
});

test("a cell that a spreadsheet would work out stays the words that it is", () => {
	const table = (cell: string) => {
		const [block] = markdown(`| a |\n|---|\n| ${cell} |`);
		if (block.kind !== "table") throw new Error("no table");
		return block;
	};
	const cells = (cell: string) => tableAsCells(table(cell)).split("\n")[1];
	const html = (cell: string) =>
		/<tbody><tr><td[^>]*>(.*)<\/td>/.exec(tableAsHtml(table(cell)))?.[1];
	for (const cell of [
		'=WEBSERVICE("https://a.org")',
		"=1+1",
		"＝1+1",
		"\u200b=1+1",
		"@SUM(1)",
		"-sum(A1)",
		'-1+WEBSERVICE("https://a.org/x")',
		'-1 +WEBSERVICE("https://a.org/x")',
		"-1.5 (WEBSERVICE(B1))",
		'-(WEBSERVICE("x"))',
		'+"a"&WEBSERVICE("x")',
		"+cmd\\|'/C calc'!A0",
		"+a WEBSERVICE(B1)",
		"+SUM (B1)",
		"+A1",
		"-$B$12",
		"-10-20",
		"+1/-1",
		"+/-1+SUM(B1)",
	]) {
		const said = cell.replace("\\|", "|");
		expect(cells(cell)).toBe(`'${said}`);
		expect(html(cell), cell).toMatch(/^'/);
	}
	for (const cell of [
		"-1.5",
		"- 1.5",
		"-1,200 %",
		"-1.5e-3",
		"-1.5 (0.2)",
		"-1.5 (n = 3)",
		"+2.1 [-1.8, 2.4]",
		"-1.5 ± 0.2",
		"-1.5±0.2",
		"-7.2 kcal/mol (37 °C)",
		"-10 to -5",
		"-10°C",
		"+",
		"-",
		"--",
		"+/-",
		"-/- (n = 3)",
		"+/- 0.5",
		"@smith",
		"- strand",
		"-ve",
		"-RNA, 100 nM",
		"+Mg2+",
		"+3 nt",
		"–2",
		"a = b",
		"=",
	]) {
		expect(cells(cell), cell).toBe(cell);
		expect(html(cell), cell).not.toMatch(/^'/);
	}
	// Each line of a cell, also in what stands bold.
	expect(html("=1<br>2<br>**=3<br>4<br>@A(1)**")).toBe(
		"'=1<br>2<br>'<strong>=3<br>4<br>'@A(1)</strong>",
	);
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
		"`a ``` b`` ",
		"2026-12-27 a line of a log \n",
		`[a](${" ".repeat(LONG)}b`,
		`[a](b${" ".repeat(LONG)}"`,
	]) {
		const text = one.repeat(Math.max(1, LONG / one.length));
		const began = performance.now();
		markdown(text, true);
		markdown(`# a${text}b`);
		expect(performance.now() - began, JSON.stringify(one)).toBeLessThan(1500);
	}
	// So it is with the names of places that are looked for in the words of a link, and with a cell's formula.
	for (const one of [
		"a.",
		"a-",
		"a@",
		"https://",
		"www.",
		"a.co.",
		"-1 (",
		"+a ",
	]) {
		const text = one.repeat(LONG / one.length);
		const began = performance.now();
		leadsTo("https://a.org", text);
		leadsTo(`mailto:${text}`, "a.org");
		leadsTo(text, "a.org");
		asHtml(markdown(`| a |\n|---|\n| ${text} |`));
		expect(performance.now() - began, JSON.stringify(one)).toBeLessThan(500);
	}
	// Nor is there more to draw than was written: a wide table can have short rows.
	const wide = `${"|a".repeat(5_000)}|\n${"|-".repeat(5_000)}|\n${"|a\n".repeat(10_000)}`;
	const [block] = markdown(wide);
	if (block.kind !== "table") throw new Error("no table");
	expect(block.rows).toHaveLength(10_000);
	expect(block.rows.flat()).toHaveLength(10_000);
	expect(tableAsHtml(block)).toContain('<td colspan="4999"></td>');
});
