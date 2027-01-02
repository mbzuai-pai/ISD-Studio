// What Markdown files have and the parser of an agent's words leaves as it stands, turned into what that reads: addresses that are
// named further down, headings that are underlined or in HTML, comments that are written as addresses, and the HTML that such files
// are full of, tables and lists among it (`htmlBlocks.ts`). What stands in braces for another program goes. No line moves, for the viewer goes by lines. Code, formulas and
// comments stay as they are, and so does every other tag. What it takes grows with the length of the text and with nothing else,
// whatever is written (`tests/document-written.spec.ts`). Pure.
import { ENTITY, signOf } from "@/design-system/entities";
import { isWindowsPath, leavesOf, TARGET } from "@/design-system/markdown";
import { charBefore, isEscaped } from "@/design-system/markdownKept";
import { listed, tabled } from "./htmlBlocks";
import { attributeOf, byLines, QUOTED, TAG, type Tag, walk } from "./htmlTags";

export const asWritten = (file: string) => withNames(file).text;

/**
 * The file as the parser reads it, and the names that a link within it can lead to beside those of its headings and notes, each
 * with its line: "{#name}", `<h2 id="name">` and `<a name="name"></a>`. Their signs are gone from the text.
 */
export function withNames(file: string) {
	const all = file.replace(/\r\n?/g, "\n").split("\n");
	const front = frontOf(all);
	const lines = all.slice(front);
	const named = new Map<string, number>();
	/** The first of a name counts. */
	const name: Name = (id, line) => {
		const lower = id.toLowerCase();
		if (!named.has(lower)) named.set(lower, front + line);
	};
	// Looked at before any tag is taken away.
	const raw = htmlOf(lines);
	tabled(lines, name, raw);
	const parted = listed(lines, raw);
	shaped(lines, name);
	referred(lines, name, raw);
	for (const [at, words] of parted) lines[at] = words;
	return { text: [...all.slice(0, front), ...lines].join("\n"), named };
}
/** Told of a name, and of the line that it leads to. */
type Name = (id: string, line: number) => void;

/** How many lines what a program is told of the file takes, over its words: they are not for reading (`withFront`). */
function frontOf(lines: readonly string[]) {
	const rule = /^---[ \t]*$/;
	if (!rule.test(lines[0])) return 0;
	const end = lines.findIndex(
		(line, at) => at > 0 && /^(?:---|\.\.\.)[ \t]*$/.test(line),
	);
	const named = lines.slice(1, end).some((line) => /^[\w-]+:/.test(line));
	return end > 0 && named ? end + 1 : 0;
}

/** A tag that begins a block of HTML: from its line to an empty one no Markdown is read. */
const HTML_BLOCK =
	/^(?:[ \t]*>)*[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)?<\/?(?:address|article|aside|blockquote|body|center|details|dialog|div|dl|dt|dd|fieldset|figcaption|figure|footer|form|h[1-6]|head|header|hr|html|li|main|menu|nav|ol|p|pre|section|summary|table|tbody|td|tfoot|th|thead|tr|ul)(?![\w-])/i;

/** The lines that stand in such a block. */
function htmlOf(lines: readonly string[]) {
	const found = new Set<number>();
	let inside = false;
	lines.forEach((line, at) => {
		if (!line.replace(QUOTED, "").trim()) inside = false;
		else inside ||= HTML_BLOCK.test(line);
		if (inside) found.add(at);
	});
	return found;
}

/** A line with its quote's signs and no more. */
const emptied = (line: string) => (QUOTED.exec(line)?.[0] ?? "").trimEnd();
/** The line of a heading. */
const HEADED = /^ {0,3}#{1,6}(?:[ \t]|$)/;

type Leaf = ReturnType<typeof leavesOf>[number];
/** From where to where in a text something else is to stand. */
type Edit = [from: number, to: number, words: string];

/** With what is to stand in it. One that only puts something in comes before one that begins there; one within another is left. */
function edited(text: string, edits: Edit[]) {
	let out = "";
	let done = 0;
	for (const [from, to, words] of edits.sort(
		(a, b) => a[0] - b[0] || a[1] - b[1],
	)) {
		if (from < done) continue;
		out += text.slice(done, from) + words;
		done = to;
	}
	return out + text.slice(done);
}
/** As many ends of lines as it has: what takes its place must not move what follows. */
const linesOf = (text: string) => "\n".repeat(text.split("\n").length - 1);

/** Whether any code, formula or comment in a text is as asked. */
function holdsKept(text: string, is: (from: number, to: number) => boolean) {
	let does = false;
	walk(
		text,
		() => undefined,
		undefined,
		(from, to) => {
			does ||= is(from, to);
		},
	);
	return does;
}

/** An address as a link has it: in angles, where it has a space or a bracket. */
function addressed(to: string) {
	const plain = to
		.replace(/[\r\n]/g, "")
		.replace(/[<>|]/g, (sign) => encodeURIComponent(sign));
	// A "\" at its end would make a sign of the bracket that closes it.
	const safe = /(?<!\\)(?:\\\\)*\\$/.test(plain) ? `${plain}\\` : plain;
	return /[\s()[\]]/.test(safe) ? `<${safe}>` : safe;
}

/** An address that HTML has, as Markdown has it: there an "&amp;" or a "\" would be read once more. */
function linked(to: string) {
	const plain = to.replace(
		/&(?=(?:#\d+|#[xX][\da-fA-F]+|[A-Za-z][A-Za-z\d]+);)/g,
		"&amp;",
	);
	return addressed(
		// In the path of a Windows file it is read as it stands.
		isWindowsPath(plain)
			? plain
			: plain.replace(/\\(?=[!-/:-@[-`{-~])/g, "\\\\"),
	);
}

/** The end of an `<a>` with nothing in it but room and spans that are empty, as the signs beside headings are. */
const SHUT = /(?:\s|<span(?![\w-])[^<>]*>\s*<\/span\s*>)*<\/a\s*>/iy;
/**
 * Where `<a name="x"></a>`, `<a id="x" />` or a link to a place in the same page ends, and its name: it holds no words, and nothing
 * of it is seen.
 */
function anchorAt(text: string, tag: Tag) {
	if (tag.name !== "a" || tag.closing) return undefined;
	const href = attributeOf(tag.attributes, "href");
	if (href && !href.startsWith("#")) return undefined;
	const id =
		attributeOf(tag.attributes, "name") || attributeOf(tag.attributes, "id");
	if (!id && !href) return undefined;
	if (text[tag.to - 2] === "/") return { id, to: tag.to };
	SHUT.lastIndex = tag.to;
	return SHUT.test(text) ? { id, to: SHUT.lastIndex } : undefined;
}
/** One anchor, and then another. */
const ANCHOR = /\s*<a\s[^<>]*(?:\/>|>\s*<\/a\s*>)/iy;
/** A line that holds such anchors and nothing else. */
const ANCHORS = /^(?:\s*<a\s[^<>]*(?:\/>|>\s*<\/a\s*>))+\s*$/i;

/** One thing that braces say: "#name", ".class" or "key=value". */
const SAYS = String.raw`[#.][^\s{}"'=<>]+|[A-Za-z_][\w:.-]*=(?:"[^"{}\n]*"|'[^'{}\n]*'|[^\s{}"'=]+)`;
/** "{#name .class key=value}", as MkDocs, Pandoc and Quarto have it after a picture, a link or a heading. */
const BRACES = new RegExp(
	String.raw`\{[ \t]*(?:(?:${SAYS})(?:[ \t]+|(?=\})))+\}`,
	"y",
);
/** Where such braces end that begin here, and the names in them. */
function bracesAt(text: string, at: number) {
	BRACES.lastIndex = at;
	const found = BRACES.exec(text)?.[0];
	if (!found) return undefined;
	const ids = [...found.matchAll(new RegExp(SAYS, "g"))].flatMap(([one]) =>
		one.startsWith("#") ? [one.slice(1)] : [],
	);
	return { to: at + found.length, ids };
}

// ---- Blocks: pictures and lines of tags, links around several lines, and headings in HTML or underlined ----

/** `<picture>`, with its `<source>` around an `<img>`, is that `<img>`. A line that is left with no words is empty. */
function unpictured(text: string) {
	const edits: Edit[] = [];
	/** The tags of each `<picture>` that is open, and whether a picture stands in it. */
	const open: { tags: Tag[]; holds: boolean }[] = [];
	walk(text, (tag) => {
		if (tag.name === "picture" && !tag.closing) {
			open.push({ tags: [tag], holds: false });
			return;
		}
		const one = open.at(-1);
		if (!one) return;
		if (tag.name === "source") one.tags.push(tag);
		else if (tag.name === "img") one.holds = true;
		else if (tag.name === "picture") {
			open.pop();
			if (!one.holds) return;
			for (const { from, to } of [...one.tags, tag])
				edits.push([from, to, linesOf(text.slice(from, to))]);
		}
	});
	if (edits.length === 0) return text;
	const was = text.split("\n");
	return edited(text, edits)
		.split("\n")
		.map((line, i) =>
			line !== was[i] && line.trim() === emptied(line).trim()
				? emptied(line)
				: line,
		)
		.join("\n");
}

/** Nothing but one heading: its opening tag, its words and its closing tag. */
const ONE_HEADING =
	/^(\s*<h([1-6])(?![\w-])[^<>]*>)((?:(?!<\/?h[1-6])[\s\S])*)<\/h\2\s*>\s*$/i;

/** A heading with a summary or a link around it: the summary goes, for a heading stands out by itself, and the link goes into it. */
function unwrapped(text: string) {
	const open: Tag[] = [];
	const edits: Edit[] = [];
	walk(text, (tag) => {
		if (tag.name !== "summary" && tag.name !== "a") return;
		if (!tag.closing) {
			open.push(tag);
			return;
		}
		const from = open.pop();
		if (from?.name !== tag.name) return;
		const heading = ONE_HEADING.exec(text.slice(from.to, tag.from));
		if (!heading) return;
		const opening = text.slice(from.from, from.to);
		const closing: Edit = [tag.from, tag.to, linesOf(opening.slice(0, 0))];
		if (from.name === "summary")
			edits.push([from.from, from.to, linesOf(opening)], closing);
		// A tag of several lines cannot move to another one.
		else if (attributeOf(from.attributes, "href") && !opening.includes("\n")) {
			const words = from.to + heading[1].length;
			const end = words + heading[3].length;
			edits.push(
				[from.from, from.to, ""],
				[words, words, opening],
				[end, end, "</a>"],
				closing,
			);
		}
	});
	return edited(text, edits);
}

/** Tags that only arrange: a line with nothing else on it is a line of no words. */
const ARRANGES = new Set([
	"details",
	"div",
	"p",
	"center",
	"picture",
	"source",
]);
const UNDERLINE = /^ {0,3}(?:=+|-+)[ \t]*$/;
/** What would begin a list, a heading, a quote or code, were it not indented. */
const BEGINS = /^(?:(?:[-+*]|\d{1,9}[.)]|#{1,6})(?:[ \t]|$)|>|```|~~~)/;
/** "[name]: address", and perhaps a title. */
const DEFINITION =
	/^\[((?:[^\\[\]^]|\\.)(?:[^\\[\]]|\\.){0,998})\]:[ \t]*(<[^<>]*>|[^\s<]\S*)(?:[ \t]+("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\((?:[^()\\]|\\.)*\)))?[ \t]*$/;

/** A tag that arranges, with its line, and the tag that closes it. */
type Arranging = Tag & { line: number; lastLine: number; end?: Arranging };

/** The signs of a quote and of an item before the words of a line. */
const ITEM_HEAD = /^(?:[ \t]*>)*(?:[ \t]*(?:[-*+]|\d{1,9}[.)])(?=[ \t]|$))*/;
const HAS_MARKER = /(?:[-*+]|\d[.)])$/;
/** What would begin a block of code, were it at the head of its line: the words after it would be its language. */
const FENCES = /^\s*(?:`{3,}[^`]*|~{3}.*)$/;
const ARRANGING_TAG =
	/<\/?(?:details|div|p|center|picture|source)(?![\w-])[^<>]*>/gi;

/** Tags whose words are a paragraph of their own. */
const APART = new Set(["p", "div", "center"]);

/**
 * The lines that hold nothing but tags that arrange are emptied. Where such a tag and the one that closes it stand around all that
 * a line says, or several lines say, as in `<p align="center">…</p>`, the lines are what they say.
 */
function bared(
	text: string,
	inside: boolean,
	/** Whether the line before the first is empty or an item's. */
	isFree: boolean,
) {
	const { lines, starts, lineOf } = byLines(text);
	const tags: Arranging[] = [];
	const open = new Map<string, Arranging[]>();
	/** What of it is no word: those tags, a summary with what is in it, and anchors that hold nothing. */
	const over: [number, number][] = [];
	const summaries: number[] = [];
	walk(text, (tag) => {
		const anchor = anchorAt(text, tag);
		if (anchor) over.push([tag.from, anchor.to]);
		else if (ARRANGES.has(tag.name)) {
			const first = lineOf(tag.from);
			const one: Arranging = {
				...tag,
				line: first,
				lastLine: lineOf(tag.to - 1),
			};
			tags.push(one);
			over.push([tag.from, tag.to]);
			const its = open.get(tag.name) ?? [];
			open.set(tag.name, its);
			if (!tag.closing) its.push(one);
			else {
				const from = its.pop();
				if (from) from.end = one;
			}
		} else if (tag.name === "summary") {
			if (!tag.closing) summaries.push(tag.from);
			over.push([
				(tag.closing ? summaries.pop() : undefined) ?? tag.from,
				tag.to,
			]);
		}
	});
	if (tags.length === 0) return text;
	const signs = text.split("");
	let blank = 0;
	for (const [from, to] of over.sort((a, b) => a[0] - b[0])) {
		for (let at = Math.max(from, blank); at < to; at++)
			if (signs[at] !== "\n") signs[at] = " ";
		blank = Math.max(blank, to);
	}
	const left = signs.join("").split("\n");
	const prefix = (line: string) =>
		inside ? (ITEM_HEAD.exec(line)?.[0] ?? "") : "";
	/** How far in the words of an item stand: what is moved to there stays in it. */
	const room = inside
		? headOf(lines[0]) - (QUOTED.exec(lines[0])?.[0].length ?? 0)
		: 0;
	/**
	 * A marker with nothing after it makes a heading of words over it, and an item of which it is all lets go of what stands under
	 * an empty line: its tags stay then.
	 */
	const isHeld = (line: string, i: number) =>
		HAS_MARKER.test(prefix(line)) &&
		!(
			(i > 0 || isFree) &&
			/^[ \t]+\S/.test(
				(lines[i + 1] ?? "").replace(QUOTED, "").replace(ARRANGING_TAG, ""),
			)
		);
	const hasWords = lines.map(
		(line, i) =>
			left[i].slice(prefix(line).length).trim() !== "" || isHeld(line, i),
	);
	const changed = new Set<number>();
	/** The lines that a paragraph of HTML begins, and those that one ends. */
	const [begins, ends] = [new Set<number>(), new Set<number>()];
	const taken: Edit[] = [];
	/** A tag of which any line has words stays as it is. */
	for (const tag of tags) {
		const its = hasWords.slice(tag.line, tag.lastLine + 1);
		if (its.some(Boolean)) continue;
		for (let i = tag.line; i <= tag.lastLine; i++) changed.add(i);
		taken.push([tag.from, tag.to, linesOf(text.slice(tag.from, tag.to))]);
	}
	/** Of each line what stands within the tags around it that are taken, and whether no more can be. */
	const within = lines.map((line) => [prefix(line).length, line.length]);
	const done = new Set<number>();
	for (const { from, to, line: i, lastLine, end } of tags) {
		if (!hasWords[i] || done.has(i)) continue;
		if (!end || lastLine !== i || end.lastLine !== end.line) continue;
		const j = end.line;
		/** Where the closing one stands on a line of no words, it is taken already. */
		const alone = !hasWords[j];
		if (
			lines[i].slice(within[i][0], from - starts[i]).trim() ||
			(!alone && lines[j].slice(end.to - starts[j], within[j][1]).trim()) ||
			FENCES.test(lines[i].slice(to - starts[i]))
		) {
			done.add(i);
			continue;
		}
		const isApart = APART.has(end.name);
		within[i][0] = to - starts[i];
		changed.add(i);
		taken.push([from, to, ""]);
		if (isApart) begins.add(i);
		if (alone) continue;
		within[j][1] = end.from - starts[j];
		changed.add(j);
		taken.push([end.from, end.to, ""]);
		if (isApart) ends.add(j);
	}
	if (changed.size === 0) return text;
	return edited(text, taken)
		.split("\n")
		.map((one, i) => {
			const before = prefix(one);
			const rest = one.slice(before.length);
			if (changed.has(i) && !rest.trim()) return before.trimEnd();
			// Two paragraphs that stand line under line stay two, by a break. A heading has to end its line.
			const parted =
				ends.has(i) && begins.has(i + 1) && !/<\/h[1-6]\s*>\s*$/i.test(one)
					? "<br>"
					: "";
			// HTML is indented as it likes: without the tag over it, four spaces would make code of it.
			return /^[ \t]{4}/.test(rest) && !BEGINS.test(rest.trimStart())
				? `${before}${" ".repeat(Math.max(room, before ? 1 : 0))}${rest.trimStart()}${parted}`
				: `${one}${parted}`;
		})
		.join("\n");
}

/** `<code><a href="…">…</a></code>`: a link stands around code, and not in it. */
const LINK_IN_CODE = /<(code|kbd)>(<a\s[^<>]*>)([^<\n]*)<\/a\s*><\/\1>/gi;

/** `<a href="…">…</a>` is "[…](…)", with the brackets at its first and its last word, also where these are lines apart. */
function anchored(written: string) {
	const text = written.replace(LINK_IN_CODE, "$2<$1>$3</$1></a>");
	const open: (Tag & { address: string; title?: string })[] = [];
	const edits: Edit[] = [];
	/** A link has no link in it: of two in one another only the inner one is looked at. */
	let seen = 0;
	/** Where an anchor ends that holds no words: its "</a>" closes no link. */
	let shut = 0;
	walk(text, (tag) => {
		if (tag.name !== "a" || tag.from < shut) return;
		const anchor = anchorAt(text, tag);
		if (anchor) {
			shut = anchor.to;
			return;
		}
		if (!tag.closing) {
			const address = attributeOf(tag.attributes, "href");
			const title = attributeOf(tag.attributes, "title");
			if (address) open.push({ ...tag, address, title });
			return;
		}
		const from = open.pop();
		if (!from || from.from < seen) return;
		seen = tag.to;
		const space = /\s*/y;
		space.lastIndex = from.to;
		const first = from.to + (space.exec(text)?.[0].length ?? 0);
		let last = tag.from;
		while (last > first && /\s/.test(text[last - 1])) last--;
		const words = text.slice(first, Math.max(first, last));
		// An empty line would end the paragraph in the middle of the link, and a "]" alone would end its words.
		if (/\n[ \t>]*\n/.test(words) || !isPaired(words)) return;
		edits.push(
			[from.from, from.to, linesOf(text.slice(from.from, from.to))],
			[tag.from, tag.to, linesOf(text.slice(tag.from, tag.to))],
		);
		const address = `${linked(from.address)}${quoted(from.title)}`;
		if (words) edits.push([first, first, "["], [last, last, `](${address})`]);
		else edits.push([from.to, from.to, `[](${address})`]);
	});
	return edited(text, edits);
}
/** Whether its square brackets are in pairs. */
function isPaired(text: string) {
	let open = 0;
	for (const { 0: sign } of text.matchAll(/\\[\s\S]|[[\]]/g)) {
		if (sign === "[") open++;
		else if (sign === "]" && --open < 0) return false;
	}
	return open === 0;
}

/** Of a table each cell by itself: no code and no formula goes from one into the next. */
const perCell = (line: string, change: (cell: string) => string) =>
	line
		.split(/(?<!\\)\|/)
		.map(change)
		.join("|");

const HEADLINE = /^h([1-6])$/;
/** The words of a heading: "C #" ends with its own sign, which would be taken for one of the heading's. */
const asTitle = (words: string) => words.replace(/(^|[ \t])(#*)#$/, "$1$2\\#");

/**
 * `<h2 …>words</h2>` that stands alone on its line, or its lines, is a heading of that level: on the first of them, for a heading
 * takes one line. Anchors before it on its line are not seen, and go into the heading.
 */
function titled(text: string, inside: boolean, name: Name) {
	const { lines, starts, lineOf } = byLines(text);
	const quoteOf = (line: string) =>
		inside ? (QUOTED.exec(line)?.[0] ?? "") : "";
	/** What each line holds beside the signs of a quote and the room around its words: looked at once. */
	const held = new Map<
		number,
		{ from: number; words: number; to: number; anchors: string }
	>();
	const holds = (at: number) => {
		let found = held.get(at);
		if (!found) {
			const line = lines[at];
			const from =
				line.length - line.slice(quoteOf(line).length).trimStart().length;
			let past = from;
			ANCHOR.lastIndex = from;
			while (ANCHOR.test(line)) past = ANCHOR.lastIndex;
			const words = line.length - line.slice(past).trimStart().length;
			found = {
				from: starts[at] + from,
				words: starts[at] + words,
				to: starts[at] + line.trimEnd().length,
				anchors: line.slice(from, past),
			};
			held.set(at, found);
		}
		return found;
	};
	const open: (Tag & { line: number })[] = [];
	const edits: Edit[] = [];
	/** A heading has no heading in it. */
	let seen = 0;
	walk(text, (tag) => {
		const level = HEADLINE.exec(tag.name)?.[1];
		if (!level) return;
		if (!tag.closing) {
			open.push({ ...tag, line: lineOf(tag.from) });
			return;
		}
		const from = open.pop();
		const last = lineOf(tag.to - 1);
		if (!from || from.name !== tag.name || from.from < seen) return;
		seen = tag.to;
		const first = holds(from.line);
		if (first.words !== from.from || holds(last).to !== tag.to) return;
		const inner = text.slice(from.to, tag.from);
		// Code that goes over the end of a line is kept as it was written: it cannot be drawn together.
		if (holdsKept(inner, (a, b) => inner.slice(a, b).includes("\n"))) return;
		const words = inner
			.split("\n")
			.map((line) => line.slice(quoteOf(line).length).trim())
			.filter(Boolean)
			.join(" ");
		const all = `${first.anchors}${asTitle(words)}`;
		const heading = all && `${"#".repeat(Number(level))} ${all}`;
		const rest = lines
			.slice(from.line + 1, last + 1)
			.map((line) => `\n${quoteOf(line).trimEnd()}`)
			.join("");
		edits.push([
			inside ? first.from : starts[from.line],
			tag.to,
			heading + rest,
		]);
		const id = attributeOf(from.attributes, "id");
		if (id) name(id, from.line);
	});
	return edited(text, edits);
}

/** A line that begins a block, with what stood over it taken away, would be code where four spaces indent it. */
function dedented(lines: readonly string[]) {
	let isFresh = true;
	return lines.map((line) => {
		if (!line.trim()) {
			isFresh = true;
			return line;
		}
		const isCode =
			isFresh &&
			/^(?: {4}| {0,3}\t)/.test(line) &&
			!BEGINS.test(line.trimStart());
		isFresh = HEADED.test(line);
		return isCode ? line.trimStart() : line;
	});
}

/** The head of a line that is an item of a list. */
const ITEM = /^(?:[ \t]*>)*[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]/;

/** What changes the shape of the blocks: pictures and tags that arrange, links over several lines, and headings. */
function shaped(lines: string[], name: Name) {
	const leaves = leavesOf(lines.join("\n"));
	const rules = new Set(
		leaves.filter((leaf) => leaf.kind === "rule").map(({ from }) => from),
	);
	const reached = (text: string) => anchored(unpictured(text));
	for (const { kind, from, to, inside } of leaves) {
		const put = (own: readonly string[]) => {
			for (let i = 0; i < own.length; i++) lines[from + i] = own[i];
		};
		if (kind === "heading") put([reached(lines[from])]);
		else if (kind === "table")
			put(lines.slice(from, to).map((line) => perCell(line, reached)));
		else if (kind === "paragraph") {
			const pictured = unwrapped(unpictured(lines.slice(from, to).join("\n")));
			const before = lines[from - 1] ?? "";
			const isFree = !before.replace(QUOTED, "").trim() || ITEM.test(before);
			const linked = anchored(bared(pictured, inside, isFree));
			const own = titled(linked, inside, (id, line) =>
				name(id, from + line),
			).split("\n");
			put(inside ? own : dedented(own));
			if (!inside) underlined(lines, from, to, rules.has(to));
		}
	}
}

/** "Title" with "===" or "---" under it is "# Title" or "## Title", and the line of signs is empty. One line of words is taken. */
function underlined(
	lines: string[],
	from: number,
	to: number,
	/** A rule follows these lines. */
	ruled: boolean,
) {
	/** No word of a title: an empty line, a heading, and anchors with nothing in them. */
	const isApart = (line: string) =>
		line.trim() === "" || HEADED.test(line) || ANCHORS.test(line);
	const isTitle = (line: string) =>
		!/^ {4}/.test(line) && !DEFINITION.test(line.trimStart());
	const heading = (at: number, level: number, under: number) => {
		lines[at] = `${"#".repeat(level)} ${asTitle(lines[at].trim())}`;
		lines[under] = "";
	};
	// The lines of words that stand together, where tags have left some empty between.
	let first = from;
	while (first < to) {
		let end = first;
		while (end < to && !isApart(lines[end])) end++;
		const under = lines[first + 1] ?? "";
		if (end - first > 1 && isTitle(lines[first]) && UNDERLINE.test(under))
			heading(first, under.trim()[0] === "=" ? 1 : 2, first + 1);
		else if (
			end - first === 1 &&
			end === to &&
			ruled &&
			isTitle(lines[first]) &&
			/^ {0,3}-+[ \t]*$/.test(lines[to])
		)
			heading(first, 2, to);
		first = end + 1;
	}
}

// ---- Words: addresses that are named further down, comments, braces, breaks and the HTML within a line ----

/** "[//]: # (words)" is how a comment is written where no HTML is wanted. */
const UNSAID = /^\[(?:\/\/|comment)\]:[ \t]*(?:#|<>)[ \t]*$/i;
const SAID =
	/^\[(?:\/\/|comment)\]:[ \t]*(?:#|<>)[ \t]+(?:\((.*)\)|"(.*)"|'(.*)')[ \t]*$/i;

type Definition = {
	to: string;
	title?: string;
	lines: number[];
	used: boolean;
};
type Definitions = Map<string, Definition>;
/** Names are compared without capitals, and any room in them as one space. */
const nameOf = (label: string) =>
	label
		.replace(/\n(?:[ \t]*>)+/g, "\n")
		.trim()
		.replace(/\s+/g, " ")
		.toLowerCase();

/** The words of a title that stood between its signs. */
const titleOf = (inside: string) =>
	inside
		.replace(/\\([!-/:-@[-`{-~])/g, "$1")
		.replace(
			new RegExp(ENTITY.source, "g"),
			(whole, named) => signOf(named) ?? whole,
		);

/**
 * The definitions at the head of a paragraph, which is the only place that has them; those that say something are made comments.
 * Gives the line after them.
 */
function defined(
	lines: string[],
	{ from, to, inside }: Leaf,
	names: Definitions,
) {
	const bare = (line: string) =>
		inside
			? line.slice(QUOTED.exec(line)?.[0].length ?? 0).trimStart()
			: line.replace(/^ {0,3}/, "");
	let at = from;
	while (at < to) {
		const own = [at];
		let line = bare(lines[at]);
		// The address can stand on the next line, and so can a title, and the words of a comment.
		const isUnsaid = UNSAID.test(line);
		if ((isUnsaid || /\]:[ \t]*$/.test(line)) && at + 1 < to) {
			const joined = `${line.trimEnd()} ${bare(lines[at + 1]).trimStart()}`;
			if (!isUnsaid || SAID.test(joined)) {
				own.push(at + 1);
				line = joined;
			}
		}
		const said = SAID.exec(line);
		if (said) {
			const words = (said[1] ?? said[2] ?? said[3])
				.replaceAll("-->", "-- >")
				.trim();
			const before = lines[at].slice(0, lines[at].indexOf("["));
			lines[at] = `${before}<!-- ${words} -->`;
			for (const other of own.slice(1)) lines[other] = emptied(lines[other]);
			at += own.length;
			continue;
		}
		const found = DEFINITION.exec(line);
		if (!found) break;
		at += own.length;
		let title: string | undefined = found[3];
		const next = at < to ? bare(lines[at]).trim() : "";
		if (title === undefined && /^(?:"[^"]*"|'[^']*'|\([^()]*\))$/.test(next)) {
			own.push(at++);
			title = next;
		}
		const name = nameOf(found[1]);
		const address = found[2].replace(/^<(.*)>$/, "$1");
		if (address && !names.has(name))
			names.set(name, {
				to: address,
				title: title && titleOf(title.slice(1, -1)),
				lines: own,
				used: false,
			});
	}
	return at;
}

/** Pairs of tags that Markdown has signs for, each within a line, but for a summary. */
const SIGNS: Record<string, string> = {
	b: "**",
	strong: "**",
	i: "*",
	em: "*",
	summary: "**",
};
/**
 * The stars at an end of some words that have no other half in them would run into the signs of bold or italics around them, as
 * the marks of significance in `<b>0.05*</b>` do: they stand there by number. Gives the edits, from where the words begin.
 */
function starred(words: string, from: number): Edit[] {
	const lead = /^\**/.exec(words)?.[0].length ?? 0;
	let trail = 0;
	while (words[words.length - 1 - trail] === "*") trail++;
	if (trail > 0 && isEscaped(words, words.length - trail)) trail--;
	// Nobody writes as many words between such a pair, and of pairs within pairs none is to be gone through again and again.
	if ((lead === 0 && trail === 0) || words.length > 1000) return [];
	const byNumber = (at: number, n: number): Edit => [
		from + at,
		from + at + n,
		"&#42;".repeat(n),
	];
	if (lead === words.length) return [byNumber(0, lead)];
	const inner = words.slice(lead, words.length - trail);
	// "*x*" is emphasis of its own.
	if (lead === trail && !inner.includes("*")) return [];
	const edits: Edit[] = [];
	// One that can close stands further on, or one that can open stood before.
	if (lead > 0 && !/[^\s*\\]\*/.test(inner)) edits.push(byNumber(0, lead));
	if (trail > 0 && !/(?<![*\\])\*+(?=[^\s*])/.test(inner))
		edits.push(byNumber(words.length - trail, trail));
	return edits;
}

/** No more words of the paragraph: room, the signs of a quote and tags that arrange, up to its end. */
const NOTHING_MORE =
	/(?:[ \t]|\n(?:[ \t]*>)*|<\/?(?:details|div|p|br)(?![\w-])[^<>]*>)*(?![\s\S])/y;
/** `<code>` and `<kbd>` with nothing but words in them, in one line. */
const CODE = /<(code|kbd)(?![\w-])[^<>\n]*>([^<\n]*)<\/\1[ \t]*>/iy;
/** A label in brackets, as it stands after the words of a link. */
const LABEL = /\[((?:[^[\]\\]|\\.){0,999})\]/y;
const MARK = /[\p{P}\p{S}]/u;
/** What ends a sentence or a label. */
const STOP = /[.,:!?。，：！？、]/;
const WORD = /[\p{L}\p{N}]/u;

/**
 * Its words as code, with more "`" around them than any run in them has. In a cell a "|" would end it. Where Markdown is read
 * between the tags, a "\" before a sign was there to make it a sign.
 */
function asCode(words: string, inCell: boolean, isRaw: boolean) {
	const plain =
		isRaw || isWindowsPath(words)
			? words
			: words.replace(/\\([!-/:-@[-`{-~])/g, "$1");
	const read = plain.replace(
		new RegExp(ENTITY.source, "g"),
		(whole, named) => signOf(named) ?? whole,
	);
	const text = inCell ? read.replace(/(?<!\\)\|/g, "\\|") : read;
	const longest = (text.match(/`+/g) ?? []).reduce(
		(most, run) => Math.max(most, run.length),
		0,
	);
	const fence = "`".repeat(longest + 1);
	const room = /^`|`$|^ .*[^ ].* $/.test(text) ? " " : "";
	return `${fence}${room}${text}${room}${fence}`;
}
/** A title as it stands after an address: what would end it, or be read as Markdown in it, by its number. */
function quoted(title: string | undefined) {
	const words = title?.replace(/\s+/g, " ").trim();
	return words
		? ` "${words.replace(/["\\<>`$[\]|&{}]/g, (sign) => `&#${sign.charCodeAt(0)};`)}"`
		: "";
}
/** A picture as Markdown has it. What could be read as Markdown in the words for it stands there by its number. */
function pictured(attributes: string) {
	const to = attributeOf(attributes, "src");
	if (!to) return undefined;
	const alt = (attributeOf(attributes, "alt") ?? "")
		.replace(/\s+/g, " ")
		.replace(/[\\`*_~[\]<>$&|]/g, (sign) => `&#${sign.charCodeAt(0)};`);
	return `![${alt}](${linked(to)}${quoted(attributeOf(attributes, "title"))})`;
}

/** What stands before the words of a paragraph or a heading: the signs of a quote, an item and the heading. */
const BEFORE =
	/(?:[ \t]*>)*[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)*(?:#{1,6})?/y;
const headOf = (line: string) => {
	BEFORE.lastIndex = 0;
	return BEFORE.exec(line)?.[0].length ?? 0;
};

/**
 * `</br>` and `<br clear="all">` are `<br>`. Those at the head and at the end of a paragraph or a heading are nothing, and so is
 * all of one that holds no more. A cell of a table has no `head`, and keeps them.
 */
function breaking(
	text: string,
	breaks: readonly Tag[],
	head: number | undefined,
	/** What is not seen: anchors. */
	unseen: readonly (readonly [number, number])[],
): Edit[] {
	const seen = edited(
		text,
		unseen.map(([from, to]) => [
			from,
			to,
			text.slice(from, to).replace(/[^\n]/g, " "),
		]),
	);
	/** Whether nothing but room and the signs of a quote stands between. */
	const isBlank = (from: number, to: number) =>
		/^(?:[ \t]|\n(?:[ \t]*>)*)*$/.test(seen.slice(from, to));
	const gone = new Set<Tag>();
	if (head !== undefined) {
		let at = head;
		for (const one of breaks) {
			if (!isBlank(at, one.from)) break;
			gone.add(one);
			at = one.to;
		}
		at = text.length;
		for (let i = breaks.length - 1; i >= 0; i--) {
			const one = breaks[i];
			if (gone.has(one) || !isBlank(one.to, at)) break;
			gone.add(one);
			at = one.from;
		}
	}
	const room = /[ \t]*/y;
	return breaks.map((one) => {
		const ends = linesOf(text.slice(one.from, one.to));
		if (!gone.has(one)) return [one.from, one.to, `<br>${ends}`];
		// The room behind it goes too: it would indent the words that follow.
		room.lastIndex = one.to;
		room.test(text);
		return [one.from, room.lastIndex, ends];
	});
}

/** A paragraph, a heading or a cell with its HTML, its named addresses and its braces as Markdown. */
function converted(
	text: string,
	names: Definitions,
	head: number | undefined,
	name: Name,
	/** Whether it stands in a block that HTML writes. */
	isRaw: boolean,
) {
	const edits: Edit[] = [];
	const breaks: Tag[] = [];
	const spans: Tag[] = [];
	const anchors: [number, number][] = [];
	/** What each closing tag may close. */
	const open = new Map<string, (Tag & { line: number })[]>();
	const { lineOf } = byLines(text);
	/** "[x]" at the head of an item is its box. */
	const boxes = new Set(
		[
			...text.matchAll(
				/^(?:[ \t]*>)*[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+(?=\[[ xX]\])/gm,
			),
		].map((found) => found.index + found[0].length),
	);
	const brackets: { at: number; image: boolean; nested: boolean }[] = [];
	/** The openers below this one are of links no more: no link stands in another. */
	let linked = 0;
	/** Where the last `<code>` ends. */
	let inCode = 0;
	/** Braces directly after a picture or a link go. Gives the place after them. */
	const unbrace = (at: number) => {
		const found = bracesAt(text, at);
		if (!found) return at;
		edits.push([at, found.to, ""]);
		for (const id of found.ids) name(id, lineOf(at));
		return found.to;
	};

	/** The openers that go with the closing tag before them. */
	const joined = new Set<number>();
	/** `<b>a</b><b>b</b>` is one bold: the signs of two would run together. */
	const joins = (tag: Tag) => {
		TAG.lastIndex = tag.to;
		const next = TAG.exec(text);
		if (!next || next[1] || next[2].toLowerCase() !== tag.name) return false;
		// The second has to be closed on this line too, or it would stay as it is.
		const closed = new RegExp(`[^\\n]*?</${tag.name}\\s*>`, "iy");
		closed.lastIndex = TAG.lastIndex;
		if (!closed.test(text)) return false;
		edits.push([tag.from, TAG.lastIndex, ""]);
		joined.add(tag.to);
		return true;
	};

	const paired = (tag: Tag) => {
		if (joined.has(tag.from)) return;
		const its = open.get(tag.name) ?? [];
		open.set(tag.name, its);
		if (!tag.closing) {
			its.push({ ...tag, line: lineOf(tag.from) });
			return;
		}
		if (its.length > 0 && tag.name !== "summary" && joins(tag)) return;
		const from = its.pop();
		if (!from || (tag.name !== "summary" && from.line !== lineOf(tag.from)))
			return;
		const space = /\s*/y;
		space.lastIndex = from.to;
		const first = from.to + (space.exec(text)?.[0].length ?? 0);
		if (first >= tag.from) return;
		let last = tag.from;
		while (/\s/.test(text[last - 1])) last--;
		const lead = text.slice(from.to, first);
		const trail = text.slice(last, tag.from);
		// A summary that is bold by itself needs no signs.
		if (
			tag.name === "summary" &&
			/^(?:<b>|<strong>|\*\*)/i.test(text.slice(first, first + 8)) &&
			/(?:<\/b>|<\/strong>|\*\*)$/i.test(
				text.slice(Math.max(first, last - 9), last),
			)
		) {
			edits.push([from.from, from.to, ""], [tag.from, tag.to, ""]);
			parted(tag);
			return;
		}
		// "**note:**text" would be no emphasis: a sign with a mark inside it and a letter outside it begins and ends none.
		const before = lead ? " " : charBefore(text, from.from);
		// A span that opens here is not seen.
		const span = /(?:<span(?![\w-])[^<>]*>)*/iy;
		span.lastIndex = tag.to;
		span.test(text);
		const after = trail ? " " : (text[span.lastIndex] ?? " ");
		// So the marks that end a sentence or a label go after the signs: "**Note**:text" is bold.
		let end = last;
		if (WORD.test(after)) while (end > first && STOP.test(text[end - 1])) end--;
		if (
			end === first ||
			// A "\" would make a sign of the one that closes.
			(end < last && isEscaped(text, end)) ||
			(MARK.test(text[first]) && text[first] !== "<" && WORD.test(before)) ||
			(MARK.test(text[end - 1]) &&
				text[end - 1] !== ">" &&
				WORD.test(end < last ? text[end] : after))
		)
			return;
		const sign = SIGNS[tag.name];
		const closing: Edit[] =
			end < last
				? [
						[end, end, sign],
						[last, tag.to, trail],
					]
				: [[last, tag.to, `${sign}${trail}`]];
		edits.push(
			[from.from, first, `${lead}${sign}`],
			...starred(text.slice(first, end), first),
			...closing,
		);
		if (tag.name === "summary") parted(tag);
	};
	/** A summary is a line of its own: what follows it in its paragraph begins another. */
	const parted = (tag: Tag) => {
		NOTHING_MORE.lastIndex = tag.to;
		if (!NOTHING_MORE.test(text)) edits.push([tag.to, tag.to, "<br>"]);
	};
	/** `<span>` only says how its words look. With a title it says more, and stays. */
	const unspanned = (tag: Tag) => {
		if (!tag.closing) {
			spans.push(tag);
			return;
		}
		const from = spans.pop();
		if (!from || attributeOf(from.attributes, "title")) return;
		// What would begin a list or a heading, at the head of a line, did not.
		let head = from.from;
		while (text[head - 1] === " ") head--;
		const begins = text.slice(from.to, from.to + 12).trimStart();
		if ((head === 0 || text[head - 1] === "\n") && BEGINS.test(begins)) return;
		for (const one of [from, tag])
			edits.push([one.from, one.to, linesOf(text.slice(one.from, one.to))]);
		const id = attributeOf(from.attributes, "id");
		if (id) name(id, lineOf(from.from));
	};

	walk(
		text,
		(tag) => {
			const anchor = anchorAt(text, tag);
			if (anchor) {
				const ends = linesOf(text.slice(tag.from, anchor.to));
				edits.push([tag.from, anchor.to, ends]);
				anchors.push([tag.from, anchor.to]);
				if (anchor.id) name(anchor.id, lineOf(tag.from));
			} else if (tag.name === "br") breaks.push(tag);
			else if (tag.name === "img" && !tag.closing) {
				const picture = pictured(tag.attributes);
				if (!picture) return;
				const ends = linesOf(text.slice(tag.from, tag.to));
				// The lines that it took must not be left empty between words: an empty line ends what these stand in. So where
				// words stand before it on its line and none after it on its last, it stands there, and they keep the first.
				const stands = () => {
					const before = text.slice(
						text.lastIndexOf("\n", tag.from) + 1,
						tag.from,
					);
					const after = /[^\n]*/y;
					after.lastIndex = tag.to;
					return (
						before.replace(QUOTED, "").trim() !== "" &&
						!after.exec(text)?.[0].trim()
					);
				};
				// Asked only of a tag over several lines: one line can hold thousands.
				const isLast = ends !== "" && stands();
				edits.push([
					tag.from,
					tag.to,
					isLast ? ends + picture : picture + ends,
				]);
				unbrace(tag.to);
			} else if ((tag.name === "code" || tag.name === "kbd") && !tag.closing) {
				CODE.lastIndex = tag.from;
				const whole = CODE.exec(text);
				// The walk goes on with the words in it, which have no tag and nothing else to change.
				if (whole?.[2].trim()) {
					inCode = CODE.lastIndex;
					const inCell = head === undefined;
					// Directly beside other code the signs of the two would run together.
					const beside = /^(?:`|<(?:code|kbd)(?![\w-]))/i.test(
						text.slice(inCode, inCode + 6),
					);
					edits.push([
						tag.from,
						inCode,
						`${text[tag.from - 1] === "`" ? " " : ""}${asCode(whole[2], inCell, isRaw)}${beside ? " " : ""}`,
					]);
				}
			} else if (tag.name === "span") unspanned(tag);
			else if (Object.hasOwn(SIGNS, tag.name)) paired(tag);
		},
		(at) => {
			// A name in code leads nowhere, and its address has to stay in sight.
			if (at < inCode) return undefined;
			const sign = text[at];
			if (sign === "!" && text[at + 1] === "[") {
				brackets.push({ at: at + 1, image: true, nested: false });
				return at + 2;
			}
			if (sign === "[") {
				const above = brackets.at(-1);
				if (above) above.nested = true;
				brackets.push({ at, image: false, nested: false });
				return at + 1;
			}
			if (sign !== "]") return undefined;
			const from = brackets.pop();
			if (!from) return at + 1;
			const isLink = from.image || brackets.length >= linked;
			linked = Math.min(linked, brackets.length);
			const links = () => {
				if (!from.image) linked = brackets.length;
			};
			TARGET.lastIndex = at + 1;
			const target = TARGET.exec(text);
			if (isLink && target) {
				// "[x]()" leads nowhere: it is no link, and stays as it is.
				if (!(target[1] || target[2])) return at + 1;
				links();
				return unbrace(at + 1 + target[0].length);
			}
			LABEL.lastIndex = at + 1;
			const label = LABEL.exec(text);
			const own =
				from.nested || at - from.at > 1000
					? undefined
					: text.slice(from.at + 1, at);
			const name = label?.[1] || own;
			const found = name === undefined ? undefined : names.get(nameOf(name));
			// "[^1]" is the sign of a note.
			const isNote = text[from.at + 1] === "^";
			if (!isLink || isNote || !found || (!label && boxes.has(from.at)))
				return at + 1;
			found.used = true;
			links();
			const address = `(${addressed(found.to)}${quoted(found.title)})`;
			if (!label) {
				edits.push([at + 1, at + 1, address]);
				return unbrace(at + 1);
			}
			const end = at + 1 + label[0].length;
			edits.push([at + 1, end, address + linesOf(label[0])]);
			return unbrace(end);
		},
	);
	// What the walk found in the words of `<code>` is left to the code: it stands within that edit.
	return edited(text, [...edits, ...breaking(text, breaks, head, anchors)]);
}

/** "## Methods {#sec-methods .unnumbered}": the braces at the end of a heading go, and the names in them are the heading's. */
function unbraced(line: string, name: (id: string) => void) {
	const end = line.trimEnd();
	const from = end.lastIndexOf("{");
	if (!end.endsWith("}") || from < 0 || isEscaped(end, from)) return line;
	const found = bracesAt(end, from);
	if (found?.to !== end.length) return line;
	if (holdsKept(end, (a, b) => a <= from && from < b)) return line;
	for (const id of found.ids) name(id);
	return end.slice(0, from).trimEnd();
}

/** The words of the file, with its named addresses, its comments and its HTML as Markdown. */
function referred(lines: string[], name: Name, raw: ReadonlySet<number>) {
	const leaves = leavesOf(lines.join("\n"));
	const names: Definitions = new Map();
	const rests = leaves.map((leaf) =>
		leaf.kind === "paragraph" ? defined(lines, leaf, names) : leaf.from,
	);
	leaves.forEach(({ kind, to }, i) => {
		const from = rests[i];
		if (from >= to) return;
		const here: Name = (id, line) => name(id, from + line);
		if (kind === "heading") {
			const line = unbraced(lines[from], (id) => here(id, 0));
			lines[from] = converted(line, names, headOf(line), here, raw.has(from));
		} else if (kind === "table")
			for (let at = from; at < to; at++)
				lines[at] = perCell(lines[at], (cell) =>
					converted(cell, names, undefined, (id) => name(id, at), raw.has(at)),
				);
		else if (kind === "paragraph") {
			const text = lines.slice(from, to).join("\n");
			const own = converted(
				text,
				names,
				headOf(lines[from]),
				here,
				raw.has(from),
			).split("\n");
			for (let at = from; at < to; at++) lines[at] = own[at - from];
		}
	});
	// A definition that was used is not read a second time.
	const hidden = new Set<number>();
	for (const { used, lines: own } of names.values())
		if (used)
			for (const at of own) {
				lines[at] = emptied(lines[at]);
				hidden.add(at);
			}
	kept(lines, hidden);
}

/** The number of an item of a list at the head of a line. */
const NUMBERED = /^ {0,3}(\d{1,9})[.)](?:[ \t]|$)/;

/**
 * A list that counts anew after a definition that is hidden would be one with the list before it, and count on: a break that stands
 * where the definition stood parts them.
 */
function kept(lines: string[], hidden: ReadonlySet<number>) {
	let number: number | undefined;
	let gone: number | undefined;
	lines.forEach((line, at) => {
		if (hidden.has(at)) {
			gone ??= at;
			return;
		}
		const bare = line.replace(QUOTED, "").replace(/^ /, "");
		if (!bare.trim()) return;
		const found = NUMBERED.exec(bare);
		if (found) {
			const next = Number(found[1]);
			if (gone !== undefined && number !== undefined && next <= number)
				lines[gone] = `${lines[gone]}${lines[gone] ? " " : ""}<br>`;
			number = next;
			gone = undefined;
		} else if (!/^[ \t]/.test(bare)) {
			number = undefined;
			gone = undefined;
		}
	});
}
