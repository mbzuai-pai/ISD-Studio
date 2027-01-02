// How an agent's Markdown is read (`src/design-system/markdown.ts`): what it writes in fact, and what it could write to a person's harm.
import { expect, test } from "@playwright/test";
import {
	type Block,
	type Inline,
	inlineOf,
	leavesOf,
	markdown,
	pieces,
} from "../src/design-system/markdown";
import {
	asHtml,
	leadsTo,
	tableAsCells,
	tableAsHtml,
	wordsOf,
} from "../src/design-system/markdownCopy";
import { notesOf } from "../src/viewers/document/reading";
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
				case "math":
					return `<math ${one.sign}>${one.text}</math>`;
				case "comment":
					return `<!--${one.text}-->`;
				case "note":
					return `<note ${one.name}>`;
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
					return `<quote${one.alert ? ` ${one.alert}` : ""}>${blocks(one.of)}</quote>`;
				case "math":
					return `<formula ${one.sign}>${one.text}</formula>`;
				case "comment":
					return `<comment>${one.text}</comment>`;
				case "note":
					return `<note ${one.name}>${blocks(one.of)}</note>`;
				case "rule":
					return "<hr>";
				case "table":
					return `<table ${one.align.map((at) => at ?? "-").join()}>${[one.head, ...one.rows].map((row) => row.map(words).join("|")).join("/")}</table>`;
				default:
					return `<${one.start === undefined ? "ul" : `ol ${one.start}`}${one.loose ? " loose" : ""}>${one.items.map(({ done, number, of }) => `<li${done === undefined ? "" : done ? " x" : " o"}${number === undefined ? "" : ` ${number}`}>${blocks(of)}</li>`).join("")}</${one.start === undefined ? "ul" : "ol"}>`;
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
	// A number that is higher than the next one is meant, and "1." again and again is not.
	expect(read("1. a\n3. b\n4. c")).toBe(
		"<ol 1><li><p>a</p></li><li 3><p>b</p></li><li><p>c</p></li></ol>",
	);
	expect(read("1. a\n1. b\n1. c\n2. d")).toBe(
		"<ol 1><li><p>a</p></li><li><p>b</p></li><li><p>c</p></li><li><p>d</p></li></ol>",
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
	// What a row has more stands there too: it may be what has to be known. What is empty says nothing.
	expect(
		read("a | b\n--|:-:\n1 | 2 | 3\n4 | 5\n6 | 7 | | |\n8 | 9 | | no"),
	).toBe("<table -,center,-,->a|b||/1|2|3/4|5/6|7/8|9||no</table>");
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
		"/data/run_01/*_R1_*.fastq.gz",
		"2 ** 3 ** 2",
		"*.csv and data/*",
		"~5 nt, ~~ and ~a~",
		"5' and 3'",
		"a_b",
		"5*10^3 per mL and 2*10^4, 5*3*2, 10**6 and 10**7",
		"[1, 2] and [a](",
		"x < y > z & R&D",
		"![",
		"\\d+",
	])
		expect(line(same)).toBe(same);
	expect(line("\\*not\\* \\`this\\`")).toBe("*not* `this`");
	expect(line("`` a`b `` and ` `")).toBe("<code>a`b</code> and <code> </code>");
	expect(line("`**a**` `b")).toBe("<code>**a**</code> `b");
	expect(line("**`a`**")).toBe("<strong><code>a</code></strong>");
	expect(line("&lt;b&gt; &amp;amp; &nosuch;")).toBe("<b> &amp; &nosuch;");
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

test("a name and a path keep their signs, and the emphasis that is meant stays", () => {
	const line = (text: string) => words(inlineOf(text));
	for (const same of [
		"/data/run_01/*_R1_*.fastq.gz",
		"ls *_R1*.gz and sample_*_R2_*.fq",
		"__init__.py and pkg/__main__.py",
		"self.__dict__, x.__class__ and obj.__init__()",
		"x/_old_/y and logs/_site_",
		"**/*.ts and src/**/x/**/y",
		"C:\\data\\_old\\run.bam",
		"\\\\server\\share\\_x_",
		".\\run\\*_a_*",
		"data\\_old\\run.bam",
	])
		expect(line(same), same).toBe(same);
	expect(line("Read _this_, __that__ and **_both_**.")).toBe(
		"Read <em>this</em>, <strong>that</strong> and <strong><em>both</em></strong>.",
	);
	// A note under a table begins so, and "\_" in a name is a sign like any other.
	expect(line("_\\* measured once_ in file\\_name\\_here")).toBe(
		"<em>* measured once</em> in file_name_here",
	);
	expect(line("_(a)_, _p_.5 and _e.g._ too")).toBe(
		"<em>(a)</em>, _p_.5 and <em>e.g.</em> too",
	);
	expect(line("[d](C:\\data\\_old) [e](a\\_b)")).toBe(
		"<a C:\\data\\_old>d</a> <a a_b>e</a>",
	);
});

test("bold and italic words on both sides of a '/' are both drawn, and a path stays one", () => {
	const line = (text: string) => words(inlineOf(text));
	for (const [text, is] of [
		["**TPM**/**FPKM**", "<strong>TPM</strong>/<strong>FPKM</strong>"],
		["**a:**/**b**", "<strong>a:</strong>/<strong>b</strong>"],
		["_in vitro_/_in vivo_", "<em>in vitro</em>/<em>in vivo</em>"],
		["both _in vivo_/ex vivo", "both <em>in vivo</em>/ex vivo"],
		["_A_/B and `a`/_b_", "<em>A</em>/B and <code>a</code>/<em>b</em>"],
		["**a**/_b_/c", "<strong>a</strong>/<em>b</em>/c"],
		["src/**/*.ts and **/*.py", "src/**/*.ts and **/*.py"],
		["x/_old_/y and logs/_site_", "x/_old_/y and logs/_site_"],
		["_see x/_old_/y here_", "<em>see x/_old_/y here</em>"],
		["pkg/__init__/x", "pkg/__init__/x"],
		// The "_" in "a/_tmp" is a path's, and closes nothing that was opened before it.
		["_both a/_tmp and this_/that", "<em>both a/_tmp and this</em>/that"],
	])
		expect(line(text), text).toBe(is);
});

test("a path keeps the signs of each of its steps, or of none", () => {
	const line = (text: string) => words(inlineOf(text));
	for (const path of ["data/_old_/_raw_/x.csv", "x/__a__/_b_/_c_/d"])
		expect(line(path)).toBe(path);
	expect(line("_a_/_b_/_c_")).toBe("<em>a</em>/<em>b</em>/<em>c</em>");
});

test("'*_two words_*' is emphasis within emphasis, and a pattern of files keeps its signs", () => {
	const line = (text: string) => words(inlineOf(text));
	expect(line("*_E. coli_* and _*two words*_.")).toBe(
		"<em><em>E. coli</em></em> and <em><em>two words</em></em>.",
	);
	for (const pattern of [
		"*_R1_* and *_R2_*",
		"Delete *_trimmed_* files",
		"Merge *_fwd_* and *_rev_*",
		"Move *_fwd.fastq and rev_* there",
		"Move *_fwd and rev_* there",
		"data/*_x_*",
		"*_x_*.txt",
		"all *_trimmed_*/out",
		"a*_b_*c",
		"*_x*_",
	])
		expect(line(pattern)).toBe(pattern);
	// While it is written, it is drawn as soon as it is closed, and does not wait for what could be a name.
	expect(read("*_two words_*", true)).toBe(
		"<p><em><em>two words</em></em></p>",
	);
});

test("an address ends where a sign by its name begins, and a name has its accents", () => {
	const line = (text: string) => words(inlineOf(text));
	expect(line("&lt;https://b.org/x&gt;, or https://b.org/y;")).toBe(
		"<<a https://b.org/x>https://b.org/x</a>>, or <a https://b.org/y>https://b.org/y</a>;",
	);
	expect(
		line("Garc&iacute;a, M&uuml;ller, S&oslash;rensen and &Aring;str&ouml;m"),
	).toBe("García, Müller, Sørensen and Åström");
	const mail = `${"long.".repeat(6)}name@lab.example.org`;
	expect(line(`<${mail}>`)).toBe(`<a mailto:${mail}>${mail}</a>`);
});

test("while it is being written, a name is not drawn as emphasis on the way", () => {
	for (const text of [
		"Run __init__.py now",
		"In x._ and *_R1_* or data/_old_ here",
		"All **/*.ts of C:\\data\\_old\\x_.bam end",
	])
		for (let n = 1; n <= text.length; n++) {
			const now = inSight(markdown(text.slice(0, n), true)).trimEnd();
			expect(text.startsWith(now), JSON.stringify(text.slice(0, n))).toBe(true);
		}
	// It is there once its word is over.
	expect(read("So __init", true)).toBe("<p>So </p>");
	expect(read("So __init__ is", true)).toBe(
		"<p>So <strong>init</strong> is</p>",
	);
	expect(read("So _very_, ", true)).toBe("<p>So <em>very</em>,</p>");
});

test("what stands in quotes after an address or a language is carried, and a mail address is one", () => {
	const links = inlineOf(
		'[a](u "One &amp; \\"two\\"") ![b](v \'3\') [c](w) <lab@example.org> <mailto:a@b.org>',
	).flatMap((one) => (one.kind === "link" ? [[one.to, one.title]] : []));
	expect(links).toEqual([
		["u", 'One & "two"'],
		["v", "3"],
		["w", undefined],
		["mailto:lab@example.org", undefined],
		["mailto:a@b.org", undefined],
	]);
	const code = (info: string) => {
		const [block] = markdown(`\`\`\`${info}\nx\n\`\`\``);
		return block.kind === "code" && [block.language, block.title];
	};
	expect(code('python title="a b.py"')).toEqual(["python", "a b.py"]);
	expect(code("sh filename=run.sh {1,3}")).toEqual(["sh", "run.sh"]);
	expect(code("filename='x'")).toEqual([undefined, "x"]);
	expect(code("js subtitle=no")).toEqual(["js", undefined]);
	// What leads nowhere, what is no address, and marks in pairs.
	const line = (text: string) => words(inlineOf(text));
	expect(line("[x]() [y]( ) ![z]() ssh <user@host>")).toBe(
		"[x]() [y]( ) ![z]() ssh <user@host>",
	);
	expect(line("[![m](p.png)]()")).toBe("<picture p.png>m</a>");
	expect(line("<u>a</u> <MARK>b</MARK> <u c>d</u>")).toBe(
		"<u>a</u> <mark>b</mark> <u c>d</u>",
	);
	expect(asHtml(markdown("<u>a</u> <mark>b</mark>"))).toBe(
		"<p><u>a</u> <mark>b</mark></p>",
	);
	// A table without names of its columns has no row of them to draw or to copy.
	const [table] = markdown("|  |  |\n|---|---|\n| a | b |");
	if (table.kind !== "table") throw new Error("no table");
	expect(tableAsHtml(table)).not.toContain("<thead");
	expect(tableAsCells(table)).toBe("a\tb");
});

test("money in brackets and text that a tool escaped are no formulas", () => {
	const line = (text: string) => words(inlineOf(text));
	for (const same of [
		"$100 (US$) and $5 (in $)",
		"Cost ($) and benefit ($) of it",
		"$(a$ b)$",
		'say "$" or "$HOME" here',
		'say "$" or "$" here',
		"echo $'x' and $'",
	])
		expect(line(same), same).toBe(same);
	// What has its brackets in pairs is one, a range that is open at one end too.
	expect(
		inlineOf("$f(x)$ in $[0,1)$").flatMap((one) =>
			one.kind === "math" ? [one.text] : [],
		),
	).toEqual(["f(x)", "[0,1)"]);
	expect(line("Use #\\[proc\\_macro\\] here")).toBe("Use #[proc_macro] here");
	expect(read("\\[proc\\_macro\\]")).toBe("<p>[proc_macro]</p>");
	for (const text of ["\\[a\\_b = 1\\]", "\\[\\alpha\\]"])
		expect(markdown(text)[0].kind, text).toBe("math");
	// An escaped "`" begins no code, which would win over the formula around it.
	expect(inlineOf("$a\\`b$ and `c`").map((one) => one.kind)).toEqual([
		"math",
		"text",
		"code",
	]);
});

test("while it is written, a $ of prose, a pattern or a shell stays in sight", () => {
	for (const text of [
		"use $name: x",
		'the "$" sign, \'$',
		'and "$" or "$',
		"run $((a+1)) or $((",
		"match (?m)^#$) here",
		"Cost ($) and",
		`so $${"x^".repeat(600)}`,
	]) {
		const signs = (words: string) => words.split("$").length - 1;
		const [block] = markdown(text, true);
		if (block.kind !== "paragraph") throw new Error(`no words: ${text}`);
		expect(
			block.of.map((one) => one.kind),
			text,
		).not.toContain("math");
		// Its last sign may wait for the one after it.
		expect(signs(inSight([block])), text).toBeGreaterThanOrEqual(
			signs(text) - (text.endsWith("$") ? 1 : 0),
		);
	}
});

test("an address has its signs, and a space has its name", () => {
	const line = (text: string) => words(inlineOf(text));
	expect(
		line('[a](u?x=1&amp;y=2 "t") [b](<c\\_d&amp;e>) a&emsp;b&ensp;c&thinsp;d'),
	).toBe("<a u?x=1&y=2>a</a> <a c_d&e>b</a> a\u2003b\u2002c\u2009d");
	// A "\" before it makes "&amp;" the five signs that it is.
	expect(line("[a](u\\&amp;)")).toBe("<a u&amp;>a</a>");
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
			"text" in one
				? one.text
				: one.kind === "break"
					? "\n"
					: one.kind === "note"
						? one.name
						: wordsIn(one.of),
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
				case "math":
				case "comment":
					return one.text;
				case "quote":
					return inSight(one.of);
				case "note":
					return `${one.name}\n${inSight(one.of)}`;
				case "list":
					return one.items.map(({ of }) => inSight(of)).join("\n");
				case "table":
					return (
						[one.head, ...one.rows]
							// A column without a name can come behind the others.
							.map((row) => row.map(wordsIn).filter(Boolean).join("\t"))
							.join("\n")
					);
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
		"At 5*10^3 per mL and 2*10^4, or 10**6 and *so 5*.",
		"| a | b |\n|---|---|\n| 1 | 2 | not used |\n| 3 | 4 |\n\nThen 5*3.",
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
	// What comes behind the last column waits until its cell is whole, and the row stays meanwhile.
	const last = (text: string) => {
		const [one] = markdown(text, true);
		return one?.kind === "table" ? one.rows.at(-1)?.map(wordsOf) : undefined;
	};
	expect(last(`${table}\n| 3 | 4 | not us`)).toEqual(["3", "4"]);
	expect(last(`${table}\n| 3 | 4 | not used |`)).toEqual([
		"3",
		"4",
		"not used",
	]);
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
		"$",
		"$$",
		"\\(",
		"\\)",
		"\\[",
		"\\]",
		"<sub>",
		"</sub>",
		"<!--",
		"-->",
		"[^",
		"]: ",
		"&mu;",
		"> [!NOTE]",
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
						.filter(
							([key]) =>
								!["kind", "picture", "align", "sign", "alert"].includes(key),
						)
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
		// Names and paths, and what may yet become one.
		"_a",
		"__",
		"*_",
		"/**",
		"C:\\a\\_b ",
		"\\_",
		"<a@b.",
		'[a](b "',
		'```x title="',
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

const line = (text: string) => words(inlineOf(text));

test("a formula keeps every character that was written in it", () => {
	// Nothing in it is Markdown, an entity or a tag.
	expect(line("$a_{i}*b*$ and $$x__y__ &mu; <sub>1</sub> [a](b)$$")).toBe(
		"<math $>a_{i}*b*</math> and <math $$>x__y__ &mu; <sub>1</sub> [a](b)</math>",
	);
	expect(line("\\(a^*_1 \\\\ b\\) \\[ \\{x\\}_* \\] end")).toBe(
		"<math \\(>a^*_1 \\\\ b</math> <math \\[> \\{x\\}_* </math> end",
	);
	expect(line("$\\$5 + x$, ($y$), *$z$*, $n$-th, $α$.")).toBe(
		"<math $>\\$5 + x</math>, (<math $>y</math>), <em><math $>z</math></em>, <math $>n</math>-th, <math $>α</math>.",
	);
	// Over two lines of a paragraph.
	expect(read("and $a +\nb$ then")).toBe(
		"<p>and <math $>a +\nb</math> then</p>",
	);
	// In a cell, a heading and an item.
	expect(read("# $x_1$\n- $y_2$\n\n| $z_3$ |\n|---|")).toBe(
		"<h1><math $>x_1</math></h1><ul><li><p><math $>y_2</math></p></li></ul><table -><math $>z_3</math></table>",
	);
});

test("money and a shell's variables are no formulas, and code wins over one", () => {
	for (const same of [
		"$5 and $6",
		"$5–$6",
		"$5-$6 a week",
		"$HOME and $PATH",
		"$HOME/$USER",
		"cost US$ 5, (5$) and 6$ each",
		"$ x$ and $x $",
		"$x$y and $x$2 and x$y$",
		"$x$$",
		"$$ $$",
		"$$$x$$$",
		"\\$x$ and $x\\$",
		"\\\\$x$",
		"one $ sign, and $",
		"\\( without its end",
		"\\[ without its end",
		"\\(\\)",
	])
		expect(line(same), same).toBe(same.replace(/\\([\\$()[\]])/g, "$1"));
	// No code stands between the two, and what is code stays it.
	expect(line("$a `b` c$")).toBe("$a <code>b</code> c$");
	expect(line("`$x$` and `a` $y$")).toBe(
		"<code>$x$</code> and <code>a</code> <math $>y</math>",
	);
	expect(line("$$ `a` $$ and \\( `b` \\)")).toBe(
		"$$ <code>a</code> $$ and ( <code>b</code> )",
	);
	// A "`" alone begins no code.
	expect(line("$a`b$")).toBe("<math $>a`b</math>");
	expect(read("```\n$x$\n$$\ny\n$$\n```\n\n    $$z$$")).toBe(
		"<pre >$x$\n$$\ny\n$$</pre><pre >$$z$$</pre>",
	);
	// A thousand signs apart at the most.
	expect(line(`$${"x".repeat(999)}$`)).toContain("<math $>");
	expect(line(`$${"x".repeat(1000)}$`)).not.toContain("<math");
	// Nor in two paragraphs.
	expect(read("$a\n\nb$")).toBe("<p>$a</p><p>b$</p>");
});

test("a formula on lines of its own is a block of it", () => {
	expect(read("The model:\n$$\ny = x_1 * z*\n\n- not a list\n$$\nwhere")).toBe(
		"<p>The model:</p><formula $$>y = x_1 * z*\n\n- not a list</formula><p>where</p>",
	);
	expect(read("\\[\n a\n   b\n\\]")).toBe("<formula \\[>a\n   b</formula>");
	expect(read("  $$\n  a\n    b\n  $$")).toBe("<formula $$>a\n  b</formula>");
	expect(read("$$ E = mc^2 $$\n\\[ x \\]")).toBe(
		"<formula $$>E = mc^2</formula><formula \\[>x</formula>",
	);
	expect(read("$$ a = b\n c = d $$")).toBe(
		"<formula $$>a = b\n c = d</formula>",
	);
	expect(read("- item\n$$\nx\n$$")).toBe(
		"<ul><li><p>item</p></li></ul><formula $$>x</formula>",
	);
	expect(read("> $$\n> x\n> $$")).toBe(
		"<quote><formula $$>x</formula></quote>",
	);
	expect(read("a | b\n--|--\n1 | 2\n$$\nx\n$$")).toBe(
		"<table -,->a|b/1|2</table><formula $$>x</formula>",
	);
	// With more after it on its last line, it stands within a line.
	expect(read("$$ a\nb $$ and")).toBe("<p><math $$> a\nb </math> and</p>");
	expect(read("$$a$$ and $$b$$")).toBe(
		"<p><math $$>a</math> and <math $$>b</math></p>",
	);
	// Without an end it is words, and takes nothing after it in.
	expect(read("$$ is the PID\n\nMore")).toBe("<p>$$ is the PID</p><p>More</p>");
	expect(read("$$\nx\n\nMore")).toBe("<p>$$ x</p><p>More</p>");
	expect(read("$$\n$$")).toBe("<p>$$ $$</p>");
	// Where its words begin on the line of the sign, an empty line ends the search; code ends it everywhere.
	expect(read("$$ a\n\nb $$")).toBe("<p>$$ a</p><p>b $$</p>");
	expect(read("the PID is $$\n```sh\necho $$\n```")).toBe(
		"<p>the PID is $$</p><pre sh>echo $$</pre>",
	);
	expect(read("$$\n```sh\necho $$\n```")).toBe(
		"<p>$$</p><pre sh>echo $$</pre>",
	);
	// Each stands on its own, also where it is read from its lines alone.
	for (const { block, text } of pieces("a\n$$\nb\n$$\n$$ c $$\nd"))
		expect(blocks(markdown(text))).toBe(blocks([block]));
});

test("sub and sup, where they are closed in their paragraph and have nothing else", () => {
	expect(
		line("H<sub>2</sub>O, 10<SUP>-3</Sup>, <sup>*a*<sub>b</sub></sup>"),
	).toBe("H<sub>2</sub>O, 10<sup>-3</sup>, <sup><em>a</em><sub>b</sub></sup>");
	expect(line("[x<sup>1</sup>](a) **y<sub>2</sub>**")).toBe(
		"<a a>x<sup>1</sup></a> <strong>y<sub>2</sub></strong>",
	);
	expect(line("a<sub></sub>b")).toBe("a<sub></sub>b");
	for (const same of [
		"<sub>open",
		"closed</sup>",
		'<sub class="a">x</sub>',
		"<subs>x</subs>",
		"<sub >x",
	])
		expect(line(same), same).toBe(same);
	expect(line("<sub><sup>x</sub></sup>")).toBe("<sub><sup>x</sub></sup>");
	// What opens within a link that closes, closes in it or not at all.
	expect(line("[<sub>](a)x</sub>")).toBe("<a a><sub></a>x</sub>");
	expect(line("<sub>[</sub>](a)")).toBe("<sub>[</sub>](a)");
	expect(read("<sub>a\n\nb</sub>")).toBe("<p><sub>a</p><p>b</sub></p>");
	// No deeper than lists go: the rest is text.
	const deep = inlineOf(`${"<sub>".repeat(20)}x${"</sub>".repeat(20)}`);
	let depth = 0;
	for (let one = deep[0]; one?.kind === "sub"; one = one.of[0]) depth++;
	expect(depth).toBe(16);
});

test("names and numbers for a sign are read, and what comes out is text", () => {
	expect(
		line("&mu;M &lt;0.05 &plusmn;&nbsp;1 &rarr; &Rightarrow; &alpha;&Omega;"),
	).toBe("μM <0.05 ±\u00a01 → ⇒ αΩ");
	expect(line("&#8722;3 &#x3BC; &#X3bc; &#39;")).toBe("−3 μ μ '");
	// Nothing of it is Markdown again.
	expect(line("&ast;a&ast; &lsqb;b&rsqb;(c) &#96;d&#96; &lt;sub&gt;e")).toBe(
		"*a* [b](c) `d` <sub>e",
	);
	// What would not be seen or would turn the letters round stays as it was written, and so does what is no name.
	for (const same of [
		"&#x202E;",
		"&#8203;",
		"&#0;",
		"&#10;",
		"&#xD800;",
		"&#x110000;",
		"&#99999999;",
		"&nosuch;",
		"&constructor;",
		"&amp",
		"R&D;",
	])
		expect(line(same), same).toBe(same);
	expect(line("`&mu;` $&mu;$")).toBe("<code>&mu;</code> <math $>&mu;</math>");
	expect(read("```\n&mu;\n```")).toBe("<pre >&mu;</pre>");
});

test("a comment stays in sight, and nothing in it is read", () => {
	expect(line("a <!-- **b** [c](d) $e$ &mu; --> f")).toBe(
		"a <!-- **b** [c](d) $e$ &mu; --> f",
	);
	const [paragraph] = markdown("a <!-- **b** --> f");
	expect(paragraph).toMatchObject({
		of: [{}, { kind: "comment", text: " **b** " }, {}],
	});
	// On lines of its own it is a block, whatever stands in it.
	expect(read("x\n<!--\n```\n- y\n\n```\n-->\nz")).toBe(
		"<p>x</p><comment>\n```\n- y\n\n```\n</comment><p>z</p>",
	);
	expect(read("<!-- a -->\n<!---->")).toBe(
		"<comment> a </comment><comment></comment>",
	);
	expect(read("<!-- a --> b")).toBe("<p><!-- a --> b</p>");
	expect(read("`<!--` a -->")).toBe("<p><code><!--</code> a --></p>");
	// Without an end it is words.
	expect(read("<!-- a\n\nb")).toBe("<p><!-- a</p><p>b</p>");
	expect(read("a <!--> b")).toBe("<p>a <!--> b</p>");
});

test("notes at the foot, and the signs that lead to them", () => {
	expect(line("used[^1], and[^gc-2].")).toBe("used<note 1>, and<note gc-2>.");
	// An address makes a link of it.
	expect(line("[^a](x) ![^b] [^c d] [^] [^")).toBe(
		"<a x>^a</a> !<note b> [^c d] [^] [^",
	);
	expect(
		read(
			"Text[^1].\n[^1]: Patro *et al.*\n    more of it\n\n      and this\n\n    - an item\n[^2]: two\nand no more",
		),
	).toBe(
		"<p>Text<note 1>.</p><note 1><p>Patro <em>et al.</em> more of it</p><p>and this</p><ul><li><p>an item</p></li></ul></note><note 2><p>two</p></note><p>and no more</p>",
	);
	expect(read("[^1]:\n  after its sign\n\n unindented")).toBe(
		"<note 1><p>after its sign</p></note><p>unindented</p>",
	);
	expect(read("- a\n[^1]: b")).toBe(
		"<ul><li><p>a</p></li></ul><note 1><p>b</p></note>",
	);
	// No deeper than lists go: the rest is words.
	let [note] = markdown(`${"[^a]: ".repeat(30)}x`);
	let depth = 0;
	for (; note.kind === "note"; note = note.of[0]) depth++;
	expect(depth).toBe(16);
});

test("the names that a sign leads to its note by", () => {
	const names = notesOf(
		markdown("a[^Gc]\n\n[^Gc]: one\n> [^in]: two\n\n[^2]: three\n[^gc]: four"),
	);
	// The first of a name counts, whatever its capitals; one that stands in a quote is no block of the page.
	expect([...names]).toEqual([
		["^gc", 1],
		["^2", 3],
	]);
});

test("alerts are quotes that say what they are", () => {
	expect(read("> [!WARNING]\n> Low replicate count.")).toBe(
		"<quote warning><p>Low replicate count.</p></quote>",
	);
	for (const kind of ["note", "tip", "important", "warning", "caution"])
		expect(read(`> [!${kind.toUpperCase()}]  \n> a`)).toBe(
			`<quote ${kind}><p>a</p></quote>`,
		);
	expect(read("> [!note]")).toBe("<quote note></quote>");
	// The sign stands alone on the first line, or it is words.
	expect(read("> [!NOTE] a\n> b")).toBe("<quote><p>[!NOTE] a b</p></quote>");
	expect(read("> a\n> [!NOTE]")).toBe("<quote><p>a [!NOTE]</p></quote>");
	expect(read("> [!OTHER]\n> b")).toBe("<quote><p>[!OTHER] b</p></quote>");
});

test("while it is being written, no half sign of the new kinds flickers", () => {
	const cases: [string, string][] = [
		["a $", "<p>a</p>"],
		["a $$", "<p>a</p>"],
		["a $x", "<p>a</p>"],
		["a $x$", "<p>a <math $>x</math></p>"],
		["a $y =", "<p>a <math $>y =</math></p>"],
		["a $\\alpha + ", "<p>a <math $>\\alpha +</math></p>"],
		["a $\\", "<p>a</p>"],
		["It costs $5", "<p>It costs $5</p>"],
		["It costs $5 and $", "<p>It costs $5 and</p>"],
		["$5–$", "<p>$5–</p>"],
		["in $HOME", "<p>in $HOME</p>"],
		["the $path of it all", "<p>the $path of it all</p>"],
		["a $$x_1", "<p>a <math $$>x_1</math></p>"],
		["a $$x$", "<p>a <math $$>x</math></p>"],
		["a \\(", "<p>a</p>"],
		["a \\(x_*", "<p>a <math \\(>x_*</math></p>"],
		["a \\(x\\", "<p>a <math \\(>x</math></p>"],
		["a \\[ x_i [0, 1", "<p>a <math \\[> x_i [0, 1</math></p>"],
		["a \\[1", "<p>a</p>"],
		["a \\[1\\", "<p>a</p>"],
		["a \\[1\\]", "<p>a [1]</p>"],
		[
			"a \\[as it is written there, and",
			"<p>a [as it is written there, and</p>",
		],
		["a <!", "<p>a</p>"],
		["a <!-- ", "<p>a</p>"],
		["a <!-- b --", "<p>a <!-- b --></p>"],
		["H<sub>", "<p>H</p>"],
		["H<sub>2", "<p>H<sub>2</sub></p>"],
		["H<sub>2</su", "<p>H<sub>2</sub></p>"],
		["H<sub>**2", "<p>H<sub><strong>2</strong></sub></p>"],
		["a &", "<p>a</p>"],
		["a &Leftrightarro", "<p>a</p>"],
		["a &#x3B", "<p>a</p>"],
		["a [^", "<p>a</p>"],
		["a [^1", "<p>a</p>"],
		["$x$ [^note", "<p><math $>x</math></p>"],
		["Used[^1]", "<p>Used<note 1></p>"],
		["Use `x[`", "<p>Use <code>x[</code></p>"],
		["\\([0, x) \\)", "<p><math \\(>[0, x) </math></p>"],
		["Text\n\n$$", "<p>Text</p>"],
		["Text\n\n$$\n", "<p>Text</p>"],
		["Text\n\n$$\nx", "<p>Text</p><formula $$>x</formula>"],
		["Text\n\n$$\nx\n$", "<p>Text</p><formula $$>x</formula>"],
		["Text\n\n$$\nx\n$$", "<p>Text</p><formula $$>x</formula>"],
		["\\[\nx\\", "<formula \\[>x</formula>"],
		["$$ E = m", "<formula $$>E = m</formula>"],
		["<!-", ""],
		["<!--\n", ""],
		["<!--\nx -", "<comment>\nx </comment>"],
		["> [!", ""],
		["> [!WARN", ""],
		["> [!WARNING]\n> a", "<quote warning><p>a</p></quote>"],
		["A[^1].\n[^1]:", "<p>A<note 1>.</p>"],
		["A[^1].\n[^1]: B", "<p>A<note 1>.</p><note 1><p>B</p></note>"],
	];
	for (const [text, drawn] of cases)
		expect(read(text, true), JSON.stringify(text)).toBe(drawn);
	// Only at the end, and only while there is more to come.
	expect(read("a $x_1\n\nb", true)).toBe("<p>a $x_1</p><p>b</p>");
	expect(read("a \\(x")).toBe("<p>a (x</p>");
	// A block says whether its end has come.
	const open = (text: string) => {
		const last = markdown(text, true).at(-1);
		return last && "open" in last ? last.open : undefined;
	};
	expect(open("$$\nx")).toBe(true);
	expect(open("\\[\nx")).toBe(true);
	expect(open("$$\nx\n$$\nSo")).toBeUndefined();
	// Code being written takes a formula in.
	expect(read("Run `echo $x_1", true)).toBe(
		"<p>Run <code>echo $x_1</code></p>",
	);
	expect(read("a \\(x `y", true)).toBe("<p>a (x <code>y</code></p>");
});

test("while they are being written, nothing of the new kinds that stood in sight is taken back", () => {
	const texts = [
		"The model is $y = \\beta_0 + x_1$ and $$E = mc^2$$, with \\(a_i\\) and \\[_b*c\\], as \\[1\\] has it, for $5 and $6 or $HOME/$USER.",
		"H<sub>2</sub>O at 10<sup>-3</sup> M, &mu;M &Leftrightarrow; &#8722;1 <!-- a note for you --> done.",
		"Used[^1] twice[^gc].\n\n[^1]: Patro, *Nature*.\n    More.\n\n> [!WARNING]\n> Low count.\n\n$$\n\\sum_i x_i\n$$\n\n<!--\nhidden\n-->\n\nEnd",
	];
	for (const text of texts) {
		let was = "";
		for (let n = 1; n <= text.length; n++) {
			const prefix = text.slice(0, n);
			const now = inSight(markdown(prefix, true)).trimEnd();
			expect(now.slice(0, was.length), JSON.stringify(prefix)).toBe(was);
			was = now;
			// Nor does a sign of one of them stand in sight on the way: what is in code, a formula or a comment aside.
			// A price and a shell's variable stay in sight with their sign.
			expect(
				now.replace(/\$[\dA-Z]+/g, ""),
				JSON.stringify(prefix),
			).not.toMatch(/\$|<!|<\/?su|\[\^|\[!|&[a-z#]/i);
		}
		expect(inSight(markdown(text)).trimEnd()).toBe(was);
	}
});

test("what is copied of a formula, a note and the others", () => {
	const html = (text: string) => asHtml(markdown(text));
	expect(
		wordsOf(
			inlineOf(
				"$a$ $$b$$ \\(c\\) \\[d_1\\] \\[2\\] <!--e--> f[^1] H<sub>2</sub>",
			),
		),
	).toBe("$a$ $$b$$ \\(c\\) \\[d_1\\] [2] <!--e--> f[^1] H2");
	expect(
		html("$a<b$ <!-- not for a letter --> H<sub>2</sub> x<sup>3</sup>"),
	).toBe("<p><code>$a&lt;b$</code>  H<sub>2</sub> x<sup>3</sup></p>");
	expect(html("$$\ny\n$$\n\n<!-- c -->\n\n\\[ x \\]")).toBe(
		"<pre><code>$$\ny\n$$</code></pre><pre><code>\\[\nx\n\\]</code></pre>",
	);
	expect(html("> [!TIP]\n> a")).toBe(
		"<blockquote><p><strong>Tip</strong></p><p>a</p></blockquote>",
	);
	expect(html("a[^1]\n\n[^1]: b\n[^2]:\n  - c")).toBe(
		"<p>a<sup>1</sup></p><p><sup>1</sup> b</p><p><sup>2</sup> </p><ul><li>c</li></ul>",
	);
	// A spreadsheet would work out what is pasted: a comment is not, and a note is its name there.
	const cells = (cell: string) =>
		/<tbody><tr><td[^>]*>(.*)<\/td>/.exec(
			asHtml(markdown(`| a |\n|---|\n| ${cell} |`)),
		)?.[1];
	expect(cells("<!-- a -->=1+1")).toBe("'=1+1");
	expect(cells("[^=1]")).toBe("'[^=1]");
	expect(cells("<sup>=</sup>1")).toBe("'<sup>=</sup>1");
	expect(cells("$=1$")).toBe("<code>$=1$</code>");
	const [table] = markdown("| a |\n|---|\n| <!-- a --> =1+1 |");
	if (table.kind !== "table") throw new Error("no table");
	expect(tableAsCells(table)).toBe("a\n<!-- a --> =1+1");
});

test("the blocks that hold words or code, each with its lines", () => {
	const text =
		"# A\n\nOne\ntwo\n- b\n\n  ```\n  c\n  ```\n> [!NOTE]\n> d\n\n[^1]: e\n\n$$\nf\n$$\n<!-- g -->";
	expect(
		leavesOf(text).map(
			({ kind, from, to, inside }) =>
				`${kind} ${from}-${to}${inside ? " inside" : ""}`,
		),
	).toEqual([
		"heading 0-1",
		"paragraph 2-4",
		"paragraph 4-5 inside",
		"code 6-9 inside",
		"paragraph 10-11 inside",
		"paragraph 12-13 inside",
		"math 14-17",
		"comment 17-18",
	]);
});

test("a hundred thousand signs of the new kinds are read as fast as other words", () => {
	test.setTimeout(120_000);
	for (const one of [
		"$",
		"$a ",
		"$$",
		"$$a",
		"$$\n",
		"$$ a\n",
		"<sub>",
		"</sub>",
		"<sub><sup>",
		"<sub></sub>",
		"[^",
		"[^a]",
		"[^a]: ",
		"[^a]: x\n",
		"<!--",
		"<!-- a\n",
		"-->",
		"&",
		"&amp",
		"&#",
		"\\(",
		"\\[",
		"\\[\n",
		"> [!NOTE]\n",
	]) {
		const text = one.repeat(100_000);
		for (const live of [false, true]) {
			const began = performance.now();
			markdown(text, live);
			expect(
				performance.now() - began,
				`${JSON.stringify(one)} ${live}`,
			).toBeLessThan(1500);
		}
	}
	// Open formulas, each of which would look to the end for a "`" or a "\\".
	for (const text of [
		`${"\\(".repeat(50_000)}\``,
		`${"\\(".repeat(25_000)}${"\\".repeat(50_000)}`,
		`${"<!-- a\n".repeat(10_000)}${"x".repeat(100_000)}--> y`,
		// Of many "\[" none counts the long run of "\" at the end for itself.
		`${"\\[".repeat(30_000)}${"\\".repeat(60_000)}`,
	]) {
		const began = performance.now();
		markdown(text, true);
		markdown(text);
		expect(performance.now() - began, text.slice(0, 20)).toBeLessThan(1500);
	}
});
