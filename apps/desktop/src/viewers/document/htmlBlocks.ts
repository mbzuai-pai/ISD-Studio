// HTML's tables and lists in a Markdown file, as a notebook's export and many a README have them, written as Markdown's own: "|"
// rows, and "- " and "1. ". No line moves: a table's rows stand on the first of its lines, and the lines that are left are empty. A
// table that cannot be one of "|" rows, for what stands in it or for the room that it has, stays as it was written, and so does a
// list. What it takes grows with the length of the text and with nothing else, whatever is written
// (`tests/document-written.spec.ts`). Pure.
import { addressOf, leavesOf } from "@/design-system/markdown";
import { attributeOf, byLines, QUOTED, TAG, type Tag, walk } from "./htmlTags";

/** Told of a name, and of the line that it leads to. */
type Name = (id: string, line: number) => void;

/** A tag, a comment or words, as they stand in HTML. */
type Token =
	| { kind: "tag"; raw: string; tag: Tag }
	| { kind: "comment"; raw: string }
	| { kind: "text"; raw: string };

function tokensOf(source: string): Token[] {
	const tokens: Token[] = [];
	/** No comment that begins up to here has an end: nothing is looked through twice. */
	let unclosed = -1;
	for (let at = 0; at < source.length; ) {
		// One that nothing closes is words: it would take the tags after it along.
		const end =
			source.startsWith("<!--", at) && at > unclosed
				? source.indexOf("-->", at + 4)
				: -1;
		if (end >= 0) {
			tokens.push({ kind: "comment", raw: source.slice(at, end + 3) });
			at = end + 3;
			continue;
		}
		if (source.startsWith("<!--", at)) unclosed = source.length;
		TAG.lastIndex = at;
		const found = source[at] === "<" ? TAG.exec(source) : null;
		if (found) {
			const [raw, slash, name, attributes] = found;
			const tag = {
				from: at,
				to: at + raw.length,
				name: name.toLowerCase(),
				closing: slash === "/",
				attributes,
			};
			tokens.push({ kind: "tag", raw, tag });
			at = tag.to;
			continue;
		}
		const next = source.indexOf("<", at + 1);
		const to = next < 0 ? source.length : next;
		tokens.push({ kind: "text", raw: source.slice(at, to) });
		at = to;
	}
	return tokens;
}

// ---- Words ----

/** What would be read as Markdown in words of HTML, which are read as they stand: each by its number. */
const AS_ITSELF = /[\\`*_~[\]$<|{]/g;
/**
 * An address is a link in words of HTML too, and keeps its signs. A sign by its name or number ends it, but for "&amp;", and so
 * does an "&amp;" that would make such a sign of what follows: "&amp;lt;" is not "&lt;".
 */
const ADDRESSES =
	/(https?:\/\/(?:&(?:amp;)?(?!(?:#\d+|#[xX][\da-fA-F]+|[A-Za-z][A-Za-z\d]+);)|[^\s<>[\]`|\\&])+)/;
const byNumber = (sign: string) => `&#${sign.charCodeAt(0)};`;
/** What, written by its number or its name directly after an address, would be read as more of it. */
const MORE_OF_IT = /^[\\`[\]<|&]/;
function linked(found: string, next: string) {
	// HTML writes the "&" of an address so, and no link is to have it that way.
	const to = found.replaceAll("&amp;", "&");
	// In angles it ends where it did. What ends a sentence is no part of it.
	const own = MORE_OF_IT.test(next) ? addressOf(to) : "";
	return own
		? `<${own}>${to.slice(own.length).replace(AS_ITSELF, byNumber)}`
		: to;
}
const literal = (words: string) =>
	words
		.split(ADDRESSES)
		.map((part, i, all) =>
			i % 2 ? linked(part, all[i + 1]) : part.replace(AS_ITSELF, byNumber),
		)
		.join("");
/** In the attributes of a tag a "|" would end a cell. */
const noPipes = (tag: string) => tag.replaceAll("|", "&#124;");

/** What begins a block, where words were none of one: "1." and "-" at the head of an item, "#", ">" and a line of "-" or "=". */
const BEGINS =
	/^(?:\d{1,9}(?=[.)](?:\s|$))|(?=(?:[-+]|#{1,6})(?:\s|$)|>|--|=))/;
const noBlock = (words: string) => {
	const found = BEGINS.exec(words);
	if (!found) return words;
	const at = found[0].length;
	return words.slice(0, at) + byNumber(words[at]) + words.slice(at + 1);
};

/** Tags that make blocks of their own, which no cell of a "|" row and no item can hold. */
const BLOCKS = new Set([
	"table",
	"pre",
	"blockquote",
	"hr",
	"details",
	"summary",
	"dl",
	"dt",
	"dd",
	"figure",
	"script",
	"style",
	"textarea",
]);
const HEADLINE = /^h[1-6]$/;
/** A number that HTML gives a list or an item: Markdown has none below 0, and none that is longer. */
function numberOf(attributes: string, name: string) {
	const value = attributeOf(attributes, name);
	if (value === undefined) return undefined;
	return /^\s*\d{1,9}\s*$/.test(value) ? Number(value) : Number.NaN;
}
/** Numbers that are letters, or that go down, are not what "1." says. */
const isCounted = (attributes: string) =>
	(attributeOf(attributes, "type") ?? "1") === "1" &&
	attributeOf(attributes, "reversed") === undefined &&
	!Number.isNaN(numberOf(attributes, "start"));

/** Tags that only part what stands in them from what stands around them. */
const PARTS = new Set(["p", "div", "center"]);

/**
 * The words of a cell or an item that is HTML, in one line, with "<br>" where one block of it ends and the next begins; undefined
 * where that is more than one line can hold. What is a tag stays one, for `written.ts` to read.
 */
function fromHtml(tokens: readonly Token[]) {
	const out: string[] = [];
	let words = false;
	/** A block has ended: "<br>" comes before what follows. */
	let broken = false;
	const put = (one: string) => {
		// A break needs no room before it.
		while ((broken || one === "<br>") && out.at(-1) === " ") out.pop();
		if (broken && words) out.push("<br>");
		broken = false;
		out.push(one);
		words = true;
	};
	/** The number of the next item in each list that is open, where they have numbers. */
	const lists: { next?: number }[] = [];
	/** The words of `<code>` with nothing else in it are kept: they are read as code. */
	let code = false;
	for (const [i, token] of tokens.entries()) {
		if (token.kind === "comment")
			put(token.raw.replace(/\s+/g, " ").replaceAll("|", "\\|"));
		else if (token.kind === "text") {
			const text = token.raw.replace(/[^\S\u00a0]+/g, " ");
			if (!text.trim()) out.push(" ");
			else put(code ? text.replace(/[\\|]/g, byNumber) : literal(text));
		} else {
			const { name, closing, attributes } = token.tag;
			if (BLOCKS.has(name)) return undefined;
			if (name === "br") put("<br>");
			else if (PARTS.has(name)) broken = true;
			else if (HEADLINE.test(name)) {
				if (closing) out.push("</b>");
				else {
					broken = true;
					put("<b>");
				}
				broken ||= closing;
			} else if (name === "ul" || name === "ol") {
				// A list in a list has no line of its own here.
				if (!closing && lists.length > 0) return undefined;
				if (closing) lists.pop();
				else if (name === "ul") lists.push({});
				else if (!isCounted(attributes)) return undefined;
				else lists.push({ next: numberOf(attributes, "start") ?? 1 });
				broken = true;
			} else if (name === "li") {
				broken = true;
				const list = lists.at(-1);
				if (closing) continue;
				if (list?.next === undefined) put("• ");
				else {
					const number = numberOf(attributes, "value") ?? list.next;
					if (Number.isNaN(number)) return undefined;
					list.next = number + 1;
					put(`${number}. `);
				}
			} else {
				if (name === "code" || name === "kbd") {
					const [inner, end] = [tokens[i + 1], tokens[i + 2]];
					code =
						!closing &&
						inner?.kind === "text" &&
						end?.kind === "tag" &&
						end.tag.name === name;
				}
				// A break comes before a tag that opens, and after one that closes.
				if (closing) out.push(noPipes(token.raw));
				else put(noPipes(token.raw));
			}
		}
	}
	return out.join("").replace(/ {2,}/g, " ").trim();
}

/**
 * Markdown that is more than words, which no line of a "|" row can hold: a fence, a heading, a quote, a table or a block of HTML.
 * A "|" has its "\" by now.
 */
const MORE =
	/^(?:```|~~~|#{1,6}(?:\s|$)|>|\\\||<\/?(?:p|div|center|ul|ol|li|h[1-6]|pre|table|blockquote|details|hr)\b)/i;
/** A named address, which is read for the whole file: "[name]: address", and perhaps a title. */
const NAMED = /^\[[^\]]{1,999}\]:[ \t]*(?:<[^<>]*>|\S+)(?:[ \t]+["'(].*)?$/;
const ITEM = /^( *)([-*+]|\d{1,9}[.)])[ \t]+(.*)$/;

/** Whether a "`" in a text begins no code, and is not made a sign by a "\". */
function holdsHalf(text: string) {
	let rest = "";
	let done = 0;
	walk(
		text,
		() => undefined,
		undefined,
		(from, to) => {
			rest += text.slice(done, from);
			done = to;
		},
	);
	return /(?<!\\)`/.test((rest + text.slice(done)).replaceAll("\\\\", ""));
}

/**
 * So it is with a cell that holds Markdown, which an empty line over it makes of it. The addresses that it names are put in
 * `named`: they are no words of the cell.
 */
function fromMarkdown(tokens: readonly Token[], named: string[]) {
	// A "|" ends no cell here, in a tag neither.
	const source = tokens
		.map(({ kind, raw }) =>
			kind === "tag" ? noPipes(raw) : raw.replaceAll("|", "\\|"),
		)
		.join("");
	// Where a "`" has no other half in the cell, the tag that seemed to end it stands in code, and is a word.
	if (holdsHalf(source)) return undefined;
	let out = "";
	let parted = false;
	let hard = false;
	/** How far in the first item of a list stands. */
	let level: number | undefined;
	for (const line of source.split("\n")) {
		const words = line.trim();
		if (!words) {
			parted = true;
			continue;
		}
		if (
			MORE.test(words) ||
			// In an item it can be more words of it, and elsewhere it is code.
			(parted && /^(?: {4}|\t)/.test(line) && level === undefined)
		)
			return undefined;
		// Directly under words it is words, as Markdown has it. After one, what follows is still parted from those.
		if (parted && NAMED.test(words)) {
			named.push(words);
			continue;
		}
		const item = ITEM.exec(line);
		if (item) {
			level ??= item[1].length;
			if (item[1].length >= level + 2) return undefined;
		} else if (parted && !/^[ \t]/.test(line)) level = undefined;
		const between = !out
			? ""
			: item || hard
				? "<br>"
				: parted
					? "<br><br>"
					: " ";
		const mark = item && (/\d/.test(item[2]) ? `${item[2]} ` : "• ");
		const text = item ? `${mark}${item[3].trim()}` : words;
		hard = /(?: {2}|\\)$/.test(line);
		out += between + text.replace(/\\$/, "");
		parted = false;
	}
	return out;
}

/** A fence under an empty line. */
const CODE_UNDER = /\n[ \t]*\n {0,3}(?:```|~~~)/;

/** The words of what stands between two tags: Markdown, where an empty line stands over it, and HTML otherwise. */
function wordsIn(tokens: readonly Token[], named: string[]) {
	const first = tokens[0];
	if (first?.kind === "text" && /^[ \t]*\n[ \t]*\n/.test(first.raw))
		return fromMarkdown(tokens, named);
	// Further down an empty line makes Markdown of it too, and the lines of code would run together.
	if (tokens.some(({ kind, raw }) => kind === "text" && CODE_UNDER.test(raw)))
		return undefined;
	return fromHtml(tokens);
}

// ---- Where they stand ----

/** A pair of tags around lines, and the columns in the first and the last of these where its two tags begin and end. */
type Pair = {
	name: string;
	first: number;
	from: number;
	last: number;
	to: number;
	/** It is in a list or a note. */
	inside: boolean;
	/** Another table stands in it. */
	holds: boolean;
};

const FENCE = /^(?:[ \t]*>)*[ \t]*(?:```|~~~)/;

/** The outermost pairs of these tags, from the first to the last: code, formulas and comments have none. */
function pairsOf(lines: readonly string[], names: ReadonlySet<string>) {
	const pairs: Pair[] = [];
	/** Those that are open, of each name: nothing is looked through twice. */
	const open = new Map<string, Pair[]>();
	for (const leaf of leavesOf(lines.join("\n"))) {
		// Indented lines can be HTML's, as a style sheet is after an empty line.
		if (leaf.kind === "comment" || leaf.kind === "math") continue;
		if (leaf.kind === "code" && FENCE.test(lines[leaf.from])) continue;
		const text = lines.slice(leaf.from, leaf.to).join("\n");
		const { starts, lineOf } = byLines(text);
		walk(text, ({ name, closing, from, to }) => {
			if (!names.has(name)) return;
			const line = lineOf(from);
			const column = from - starts[line];
			const its = open.get(name) ?? [];
			open.set(name, its);
			if (!closing) {
				its.push({
					name,
					first: leaf.from + line,
					from: column,
					last: -1,
					to: -1,
					inside: leaf.inside,
					holds: false,
				});
				return;
			}
			// One that was never closed is a word, as "<table>" in a sentence is.
			const pair = its.pop();
			if (!pair) return;
			const end = lineOf(to - 1);
			pair.last = leaf.from + end;
			pair.to = to - starts[end];
			pairs.push(pair);
		});
	}
	pairs.sort((a, b) => a.first - b.first || a.from - b.from);
	let around: Pair | undefined;
	return pairs.filter((pair) => {
		const isWithin =
			around &&
			(pair.first < around.last ||
				(pair.first === around.last && pair.from < around.to));
		if (around && isWithin) {
			around.holds ||= pair.name === around.name;
			return false;
		}
		around = pair;
		return true;
	});
}

/** Tags that only arrange, which may stand around a table or a list on its lines. */
const OPENERS = /^\s*(?:<(?:div|p|center|details)(?![\w-])[^<>]*>\s*)*/i;
const CLOSER = /<\/(?:div|p|center|details)\s*>\s*/iy;
const CLOSERS = /^\s*(?:<\/(?:div|p|center|details)\s*>\s*)*$/i;

/** Whether only such tags stand before a pair on its line, and after it on its last, and it is in no quote. */
function alone(lines: readonly string[]) {
	/** Of each line, looked at once: how far such tags go from its front, and from where on they go to its end. */
	const heads = new Map<number, number>();
	const tails = new Map<number, number>();
	const headOf = (at: number) => {
		let head = heads.get(at);
		if (head === undefined) {
			const line = lines[at];
			head = QUOTED.exec(line)?.[0]
				? -1
				: (OPENERS.exec(line)?.[0].length ?? 0);
			heads.set(at, head);
		}
		return head;
	};
	const tailOf = (at: number) => {
		let tail = tails.get(at);
		if (tail === undefined) {
			const line = lines[at].trimEnd();
			tail = line.length;
			for (;;) {
				const from = line.lastIndexOf("<", tail - 1);
				CLOSER.lastIndex = from;
				if (from < 0 || !CLOSER.test(line) || CLOSER.lastIndex !== tail) break;
				tail = from;
			}
			tails.set(at, tail);
		}
		return tail;
	};
	return ({ first, from, last, to }: Pair) =>
		from <= headOf(first) &&
		(to >= tailOf(last) || !lines[last].slice(to, tailOf(last)).trim());
}

/** How far in what takes its place is to stand: in a list as far as it did, and elsewhere not so far that it would be code. */
function roomOf(line: string, inside: boolean) {
	const { length } = line.slice(0, line.length - line.trimStart().length);
	return " ".repeat(inside ? length : Math.min(length, 3));
}

/** The source from its opening tag to its closing one. */
const sourceOf = (lines: readonly string[], { first, from, last, to }: Pair) =>
	first === last
		? lines[first].slice(from, to)
		: [
				lines[first].slice(from),
				...lines.slice(first + 1, last),
				lines[last].slice(0, to),
			].join("\n");

// ---- Tables ----

/** No table of a file is as wide or as tall as these: more is not drawn. */
const ACROSS = 1000;
const DOWN = 10_000;

type Side = "left" | "center" | "right" | undefined;
type Cell = {
	header: boolean;
	across: number;
	down: number;
	side: Side;
	tokens: Token[];
};
/** `section` counts the `<thead>` and `<tbody>` that it stands in: no cell goes on from one into the next. */
type Row = { header: boolean; foot: boolean; section: number; cells: Cell[] };
type Read = {
	rows: Row[];
	caption: Token[];
	/** Comments that stand between its rows. */
	asides: string[];
	ids: string[];
};

/** The tags that a table is made of, and undefined for one that has more in it than they can hold. */
function readTable(source: string): Read | undefined {
	const read: Read = { rows: [], caption: [], asides: [], ids: [] };
	let section = "";
	let sections = 0;
	let row: Row | undefined;
	let cell: Cell | undefined;
	let inCaption = false;
	const newRow = () => {
		row = {
			header: section === "thead",
			foot: section === "tfoot",
			section: sections,
			cells: [],
		};
		read.rows.push(row);
		return row;
	};
	const tokens = tokensOf(source);
	const [own] = tokens;
	const its = own.kind === "tag" && attributeOf(own.tag.attributes, "id");
	if (its) read.ids.push(its);
	// Without the first and the last, which are the table's own.
	for (const token of tokens.slice(1, -1)) {
		const into = cell?.tokens ?? (inCaption ? read.caption : undefined);
		if (token.kind !== "tag") {
			if (into) into.push(token);
			else if (token.kind === "comment") read.asides.push(token.raw);
			else if (token.raw.trim()) return undefined;
			continue;
		}
		const { name, closing, attributes } = token.tag;
		const id = attributeOf(attributes, "id");
		if (id) read.ids.push(id);
		if (name === "thead" || name === "tbody" || name === "tfoot") {
			section = closing ? "" : name;
			sections++;
			row = cell = undefined;
		} else if (name === "caption") {
			inCaption = !closing;
			cell = undefined;
		} else if (name === "tr") {
			row = cell = undefined;
			if (!closing) newRow();
		} else if (name === "td" || name === "th") {
			cell = undefined;
			if (closing) continue;
			// What only a pointer over it shows would be lost.
			if (attributeOf(attributes, "title")) return undefined;
			const down = Number(attributeOf(attributes, "rowspan") ?? 1);
			const across = Number(attributeOf(attributes, "colspan") ?? 1);
			const side = attributeOf(attributes, "align")?.toLowerCase();
			if (!(down >= 1 && down <= DOWN && across >= 1 && across <= ACROSS))
				return undefined;
			cell = {
				header: name === "th",
				across: Math.floor(across),
				down: Math.floor(down),
				side:
					side === "left" || side === "center" || side === "right"
						? side
						: undefined,
				tokens: [],
			};
			(row ?? newRow()).cells.push(cell);
		} else if (name === "colgroup" || name === "col") continue;
		else if (into) into.push(token);
		else return undefined;
	}
	// A foot can be written over the body, and stands under it.
	read.rows.sort((a, b) => Number(a.foot) - Number(b.foot));
	return read.rows.length > 0 ? read : undefined;
}

type Place = { words: string; side: Side; header: boolean; filled: boolean };
const EMPTY: Place = {
	words: "",
	side: undefined,
	header: false,
	filled: false,
};

/**
 * The cells of each row, each in its column. What goes over several columns or rows stands in the first of them, and the others are
 * empty: nothing is said twice. Undefined where that would be many times more cells than were written.
 */
function gridOf(rows: readonly Row[], named: string[]) {
	const grid: Place[][] = [];
	/** In each column, over how many rows to come a cell from above still goes. */
	const held: number[] = [];
	let left = rows.reduce((all, { cells }) => all + cells.length, 0) * 8 + 200;
	let section = rows[0]?.section;
	for (const { cells, section: its } of rows) {
		if (its !== section) held.length = 0;
		section = its;
		const out: Place[] = [];
		const passHeld = () => {
			while ((held[out.length] ?? 0) > 0) {
				held[out.length]--;
				out.push(EMPTY);
			}
		};
		for (const cell of cells) {
			passHeld();
			const words = wordsIn(cell.tokens, named);
			if (words === undefined) return undefined;
			left -= cell.across;
			if (left < 0) return undefined;
			for (let i = 0; i < cell.across; i++) {
				// Over a column that is held already, both go on, as HTML has it.
				const at = out.length;
				held[at] = Math.max((held[at] ?? 0) - 1, cell.down - 1);
				out.push(
					i === 0
						? { words, side: cell.side, header: cell.header, filled: true }
						: EMPTY,
				);
			}
		}
		while (held.length > 0 && !held[held.length - 1]) held.pop();
		left -= Math.max(held.length, out.length);
		if (left < 0) return undefined;
		while (out.length < held.length) {
			passHeld();
			if (out.length < held.length) out.push(EMPTY);
		}
		grid.push(out);
	}
	return grid;
}

/** A row of dashes would be taken for the line under the names of the columns. */
const noDashes = (words: string) =>
	/^:?-+:?$/.test(words) ? words.replaceAll("-", "&#45;") : words;
const rowOf = (cells: readonly string[]) =>
	`| ${cells.map(noDashes).join(" | ")} |`;
const SIDES = { left: ":--", center: ":-:", right: "--:" };

/**
 * What a table is in Markdown: its caption, the "|" rows, the comments between its rows, and the addresses that its cells name.
 */
function markdownOf({ rows, caption, asides }: Read) {
	const named: string[] = [];
	const grid = gridOf(rows, named);
	const title = fromHtml(caption);
	if (!grid || title === undefined) return undefined;
	const width = grid.reduce((most, row) => Math.max(most, row.length), 0);
	if (width === 0 || width > ACROSS) return undefined;
	const [top] = grid;
	/** Without a row of names the names of the columns are empty, and are not drawn. */
	const headed =
		rows[0].header ||
		rows[0].cells.every(({ header }) => header && rows[0].cells.length > 0);
	const head = headed && top.length > 0 ? top : Array<Place>(width).fill(EMPTY);
	const body = head === top ? grid.slice(1) : grid;
	/** A column stands to the side that every one of its cells asks for. */
	const sides = head.map(() => new Set<Side>());
	for (const row of grid)
		row.forEach(({ side, filled }, i) => {
			if (filled) sides[i]?.add(side);
		});
	const dashes = sides.map((its) => {
		const [side] = its;
		return its.size === 1 && side ? SIDES[side] : "---";
	});
	const words = (row: readonly Place[]) => rowOf(row.map((one) => one.words));
	const table = [words(head), `|${dashes.join("|")}|`, ...body.map(words)];
	return {
		title: title ? [noBlock(title)] : [],
		table,
		comments: asides.map((one) => one.replace(/\s+/g, " ")),
		named,
	};
}

/** Where the `<style>` begins that ends on the line before this one, and what stays of its first line. */
function styleOver(
	lines: readonly string[],
	at: number,
	floor: number,
	isCode: (line: number) => boolean,
) {
	let end = at - 1;
	while (end >= floor && !lines[end].trim()) end--;
	if (end < floor || !/<\/style\s*>\s*$/i.test(lines[end])) return undefined;
	for (let line = end; line >= floor; line--) {
		if (isCode(line)) break;
		// Words after another sheet that ends here, or before it, are none of this one.
		if (
			/<\/style\s*>/i.test(
				line < end ? lines[line] : lines[line].replace(/<\/style\s*>\s*$/i, ""),
			)
		)
			break;
		const from = lines[line].search(/<style(?![\w-])/i);
		if (from >= 0)
			return (OPENERS.exec(lines[line])?.[0].length ?? 0) >= from
				? { from: line, to: end, kept: lines[line].slice(0, from).trimEnd() }
				: undefined;
	}
	return undefined;
}

const TABLE = new Set(["table"]);

/**
 * The tables of a file as "|" rows, on the lines that they stood on. Those are no lines of HTML any more, so they go from `raw`: what
 * stood in HTML is written so that it is read as it stood.
 */
export function tabled(lines: string[], name: Name, raw: Set<number>) {
	if (!lines.some((line) => /<table(?![\w-])/i.test(line))) return;
	const codeLines = new Set<number>();
	/** Those of a fence: an indented one can be a line of a style sheet. */
	const fenced = new Set<number>();
	for (const { kind, from, to } of leavesOf(lines.join("\n"))) {
		if (kind !== "code") continue;
		codeLines.add(from);
		if (FENCE.test(lines[from]))
			for (let at = from; at < to; at++) fenced.add(at);
	}
	const pairs = pairsOf(lines, TABLE);
	const standsAlone = alone(lines);
	/** The line after the table before. */
	let floor = 0;
	for (const pair of pairs) {
		const { first, last, inside, holds } = pair;
		const since = floor;
		floor = last + 1;
		// After an empty line, four spaces make code of a table.
		if (holds || codeLines.has(first) || !standsAlone(pair)) continue;
		const read = readTable(sourceOf(lines, pair));
		const made = read && markdownOf(read);
		if (!read || !made) continue;
		const { title, table, comments, named } = made;
		// An address that is used is shown nowhere: over the table its line is one of the empty ones there.
		const over = named.length ? [...named, ""] : [];
		const under = comments.length ? ["", ...comments] : [];
		// Without an empty line under it, what follows would be its next row.
		const after = lines[last + 1]?.trim() ? [""] : [];
		const need =
			over.length + title.length + table.length + under.length + after.length;
		const room = last - first + 1;
		const above = lines[first - 1]?.trim() ?? "";
		// An empty line over it keeps it from a list or another table that stands there.
		const lead = above && need < room ? 1 : 0;
		if (need > room) continue;
		// Directly under words a named address is a word, and directly under rows a row is one more of them.
		if (above && !lead && (over.length || above.startsWith("|"))) continue;
		const space = roomOf(lines[first], inside);
		// The rows stand on the last of the lines: an empty line leads to what is under it, and so each line of the source leads
		// to its table and not to what follows.
		const own = [
			...Array<string>(lead).fill(""),
			...over,
			...title,
			...Array<string>(room - need - lead).fill(""),
			...table,
			...under,
			...after,
		];
		for (let i = 0; i < room; i++) {
			lines[first + i] = own[i] && space + own[i];
			raw.delete(first + i);
		}
		for (const id of read.ids) name(id, first + lead);
		// A style sheet directly over the table of a notebook's export says nothing to a reader of it.
		const style = styleOver(lines, first, since, (at) => fenced.has(at));
		if (!style || codeLines.has(style.from)) continue;
		for (let i = style.from; i <= style.to; i++) lines[i] = "";
		lines[style.from] = style.kept;
	}
}

// ---- Lists ----

const LIST_TAG = /(<\/?(?:ul|ol|li)(?![\w-])[^<>]*>)/i;
const LISTS = new Set(["ul", "ol", "table"]);
/** In an item, these would end it or make more of it than words. */
const IN_NO_ITEM =
	/<(?:pre|table|blockquote|h[1-6]|details|hr|figure|script|style|dl)(?![\w-])/i;

type Level = {
	name: string;
	/** The number of the next item, where they are numbered. */
	next: number;
	/** How far in its items stand, and how far their words are in from there. */
	indent: number;
	width: number;
	/** An item of it has been, and one is open. */
	began: boolean;
	open: boolean;
};

/** The signs of a fence at the head of a line: after "```" no other "`" stands on it. */
const FENCED = /^[ \t]*(`{3,}(?=[^`]*$)|~{3,})/;

/** The lines of a list as Markdown, one for each; undefined where it cannot be that. */
function listOf(
	region: readonly string[],
	/** Whether a line stands in HTML: after an empty line, one that begins with no such tag is Markdown. */
	isRaw: (line: number) => boolean,
	/** How far in the list itself stands. */
	room: number,
) {
	const out: string[] = [];
	const levels: Level[] = [];
	/** The signs of the fence that is open in an item: what stands in it is code, tags and all. */
	let fence = "";
	for (const [at, line] of region.entries()) {
		const signs = FENCED.exec(line)?.[1] ?? "";
		const isCode = fence !== "" || (signs !== "" && !isRaw(at));
		// Code is Markdown, whatever is in it.
		const isMarkdown = isCode || !isRaw(at);
		if (!fence) fence = isCode ? signs : "";
		else if (signs.startsWith(fence) && line.trim() === signs) fence = "";
		/** The marker of an item that begins on this line, with the room before it. */
		let mark: string | undefined;
		let words = "";
		let indent = 0;
		let shut = false;
		for (const [i, part] of (isCode
			? [line]
			: line.split(LIST_TAG)
		).entries()) {
			if (i % 2 === 0) {
				if (!part.trim()) continue;
				const level = levels.at(-1);
				// A comment between two items goes with the one before it.
				const isAside = /^\s*<!--(?:(?!-->)[\s\S])*-->\s*$/.test(part);
				if (!level || (!level.open && !isAside) || shut) return undefined;
				if (mark === undefined) indent = level.indent + level.width;
				words += part;
				continue;
			}
			TAG.lastIndex = 0;
			const found = TAG.exec(part);
			if (!found) return undefined;
			const [, slash, name, attributes] = found;
			const tag = name.toLowerCase();
			const level = levels.at(-1);
			if (attributeOf(attributes, "title") || attributeOf(attributes, "type"))
				return undefined;
			if (tag === "ol" && !slash && !isCounted(attributes)) return undefined;
			if (tag === "li") {
				if (!level) return undefined;
				if (slash) {
					if (!level.open) return undefined;
					level.open = false;
					shut = true;
					continue;
				}
				// One item on a line, and nothing of another before it.
				if (mark !== undefined || words.trim()) return undefined;
				const number =
					(level.name === "ol" ? numberOf(attributes, "value") : undefined) ??
					level.next;
				// A list of Markdown goes on from a number that is higher than the next one, and from none that is lower.
				if (Number.isNaN(number) || (level.began && number < level.next))
					return undefined;
				level.began = true;
				level.next = number + 1;
				const sign = level.name === "ol" ? `${number}. ` : "- ";
				level.width = sign.length;
				level.open = true;
				shut = false;
				mark = " ".repeat(level.indent) + sign;
			} else if (slash) {
				if (level?.name !== tag) return undefined;
				levels.pop();
			} else {
				if (levels.length > 5) return undefined;
				levels.push({
					name: tag,
					next: numberOf(attributes, "start") ?? 1,
					indent: level ? level.indent + level.width : 0,
					width: 2,
					began: false,
					open: false,
				});
				shut = false;
			}
		}
		if (!isCode && IN_NO_ITEM.test(words)) return undefined;
		// Markdown keeps how far in it stands, from where the list does: code and lists say something by it.
		const read = isMarkdown
			? words.slice(Math.min(room, words.search(/\S|$/))).trimEnd()
			: fromHtml(tokensOf(words));
		if (read === undefined) return undefined;
		const own = isMarkdown
			? read
			: noBlock(read.replace(/^(?:<br>\s*)+/, "").replace(/&#124;|\\\|/g, "|"));
		out.push(mark !== undefined ? mark + own : own && " ".repeat(indent) + own);
	}
	return levels.length === 0 ? out : undefined;
}

/** The marker of an item, with the room before it. */
const MARKED = /^([ \t]*)([-*+]|\d{1,9}[.)])[ \t]/;
/**
 * Whether a list would run into what stands over it or under it: words that stand as far in as those of its last item would be that
 * one's, and a list with numbers would be counted on from one over it, or one under it from this one. Where "<br>" can part it from
 * the one over it, the answer is the line for that.
 */
function runsOn(
	lines: string[],
	{ first, last }: Pair,
	space: string,
	own: string[],
) {
	const marks = own.flatMap((line) => MARKED.exec(line)?.slice(1) ?? []);
	const [, mark = ""] = marks;
	const isCounted = /\d/.test(mark);
	const near = (at: number, by: 1 | -1) => {
		let line = at;
		while (lines[line] !== undefined && !lines[line].trim()) line += by;
		return lines[line] ?? "";
	};
	const roomIn = (line: string) => line.length - line.trimStart().length;
	const isList = (line: string) =>
		isCounted &&
		roomIn(line) === space.length &&
		/\d/.test(MARKED.exec(line)?.[2] ?? "");
	const under = near(last + 1, 1);
	if (isList(under) || roomIn(under) > space.length + mark.length) return true;
	const over = near(first - 1, -1);
	// A list over it, or more words of the last item of one.
	if (!isCounted || !(isList(over) || roomIn(over) > space.length))
		return false;
	// "<br>" is a line of its own under an empty one, and only a list that begins with 1 may follow it at once.
	const isEmpty = (at: number) => !lines[at]?.trim();
	const startsAt = own[0] ? 0 : 1;
	if (!/^\s*1[.)]/.test(own[startsAt] ?? "") || !isEmpty(first - 1))
		return true;
	if (startsAt === 1) return first;
	return isEmpty(first - 2) ? first - 1 : true;
}

/**
 * The lists of a file as "- " and "1. ", line for line. Those in a table that has stayed as it was stay too. The answer is where
 * "<br>" is to part two lists: a lone one of HTML says nothing, so it is to be written when all else is read.
 */
export function listed(lines: string[], raw: ReadonlySet<number>) {
	const parted: [at: number, words: string][] = [];
	if (!lines.some((line) => /<[ou]l(?![\w-])/i.test(line))) return parted;
	const pairs = pairsOf(lines, LISTS);
	const standsAlone = alone(lines);
	for (const pair of pairs) {
		const { first, last, inside, name } = pair;
		if (name === "table" || !standsAlone(pair)) continue;
		const space = roomOf(lines[first], inside);
		const own = listOf(
			sourceOf(lines, pair).split("\n"),
			(at) => raw.has(first + at),
			space.length,
		);
		if (!own) continue;
		const above = lines[first - 1]?.trim();
		const under = lines[last + 1] ?? "";
		// Only a list that begins with 1 parts itself from words over it, and words under its last item would be the item's.
		const starts = own[0].trimStart();
		if (above && /^(?:[2-9]|1\d)\d*\./.test(starts)) continue;
		if (own.at(-1)?.trim() && !CLOSERS.test(under)) continue;
		const apart = runsOn(lines, pair, space, own);
		if (apart === true) continue;
		own.forEach((line, i) => {
			lines[first + i] = line && space + line;
		});
		if (apart !== false) parted.push([apart, `${space}<br>`]);
	}
	return parted;
}
