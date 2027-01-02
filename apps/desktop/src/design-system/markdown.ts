// Markdown as agents and scientists write it, read into a tree (`Markdown.tsx` draws it): headings, lists, tables, code, quotes,
// emphasis, links, formulas, notes and GitHub's alerts. It follows CommonMark and the tables of GitHub's dialect, with these
// differences, all on purpose:
//
// - There is no HTML. A tag is text like any other, but for `<br>`, which is how a line is broken in a table, `<sub>`, `<sup>`,
//   `<u>` and `<mark>` with nothing else in them and closed in their paragraph, and comments. (Of the HTML in a file
//   `written.ts` of the document viewer makes more, before this reads it.)
// - A comment, "<!-- … -->", stays in sight, quietly: an agent reads it, and a person has to see what it was told.
// - A formula, "$$…$$", "\[…\]", "\(…\)" or "$…$", keeps every character of it: nothing in it is read, and nothing is typeset. Code
//   wins over it. "$" is money or a shell's variable more often than a formula, and is one only where its two stand close to what
//   is between them and no letter or digit stands against them, and where its brackets close what they open.
// - Numbers for a sign ("&#8722;") and the names that scientists and programs write ("&mu;") are read (`entities.ts`). One that
//   would come out as a sign that is not seen stays as it was written.
// - A note at the foot, "[^1]: …", is drawn where it stands, and goes on with the lines that are indented under it.
// - A picture is a link to it: nothing is fetched because an agent wrote an address.
// - A list inside a list may be indented by two spaces, whatever the marker above it: agents write "1. " with "  - " under it.
// - A line of dashes under a paragraph is a rule, and a line of "=" is text: neither makes a heading of what stands above it.
// - "*.csv", "data/*" and "*_R1*" are patterns of files, and begin and end no emphasis.
// - "_" in a name or a path is a part of it: "__init__.py", "self.__dict__", "x/_old_/y". And in the path of a Windows file, which
//   begins with a drive or a server or has a "\" before a letter, "\" is read as it is written: "C:\data\_old".
// - "<lab@example.org>" is a mail address, and "[x]()" leads nowhere: it stays as it is, but a badge with such a link is its
//   picture.
// - In Chinese, Japanese and Korean a word follows another, or a particle its word, without a space: "**重点：**内容" is emphasis.
// - A picture that is a link itself, as a badge is, leads where the link does.
// - There are no reference definitions ("[1]: https://…"): they stay in sight.
//
// - A row can have more cells than its table has columns: they stand in columns without a name, and GitHub leaves them out. "|" ends a
//   cell in code too, unless it is written "\|", and nobody would know what is missing.
// - A list goes on from a number that is higher than the next one: "3." and "5." stay that.
// - "5*10^3 and 2*10^4" are products, and "10**6" is a power: between two digits these begin and end no emphasis.
//
// What is no Markdown stays text. The title of a link (`[x](y "title")`) and of a block of code (`title="run.py"`) are carried in
// the tree; lost is only what else stands after the language of such a block. What it takes, and what there is to draw, grows with
// the length of the text and with nothing else, whatever is written (`tests/markdown.spec.ts`).
//
// While a text is being written one thing cannot be known: whether "[optional]" is a link until the letter after it is there. Its
// brackets wait for that. So does a word that begins with "_", until no name can come of it.

import { ENTITY, signOf } from "./entities";
import {
	CLOSERS,
	charBefore,
	hasMathSign,
	isEscaped,
	keptAs,
	openEnd,
	signsIn,
	type Waiting,
	withoutHalf,
} from "./markdownKept";

/** The tags of HTML that are read, where they stand in pairs and have nothing else in them. */
type Tagged = "sub" | "sup" | "u" | "mark";
/** What a formula was written with. */
export type MathSign = "$" | "$$" | "\\(" | "\\[";
/** The kinds of GitHub's alerts, and what each is called. */
export const ALERTS = {
	note: "Note",
	tip: "Tip",
	important: "Important",
	warning: "Warning",
	caution: "Caution",
};
export type Alert = keyof typeof ALERTS;

export type Inline =
	| { kind: "text" | "code"; text: string }
	/** `text` is what stands between its signs. */
	| { kind: "math"; sign: MathSign; text: string }
	| { kind: "comment"; text: string }
	/** The sign of a note at the foot. */
	| { kind: "note"; name: string }
	| { kind: "strong" | "em" | "del" | Tagged; of: Inline[] }
	/** `to` is what was written: an address, or a path. `title`: the words in quotes after it. */
	| {
			kind: "link";
			to: string;
			of: Inline[];
			picture?: boolean;
			title?: string;
	  }
	| { kind: "break" };
export type Align = "left" | "center" | "right" | undefined;
export type Block =
	| { kind: "paragraph"; of: Inline[] }
	| { kind: "heading"; level: number; of: Inline[] }
	/** `open`: its end has not come yet. So it is with a table. */
	/** `title`: the title or the file name that stands after the language. */
	| {
			kind: "code";
			text: string;
			language?: string;
			title?: string;
			open?: true;
	  }
	/** A formula and a comment on lines of their own. */
	| { kind: "math"; sign: "$$" | "\\["; text: string; open?: true }
	| { kind: "comment"; text: string }
	| { kind: "note"; name: string; of: Block[] }
	| { kind: "quote"; alert?: Alert; of: Block[] }
	| {
			kind: "list";
			/** The number of the first item, where they are numbered. */
			start?: number;
			/** There is an empty line between them, or in one of them. */
			loose: boolean;
			items: {
				/** Of an item with a box: whether it is ticked. */
				done?: boolean;
				/** Its number, where that is not the one after the last. */
				number?: number;
				of: Block[];
			}[];
	  }
	| {
			kind: "table";
			align: Align[];
			head: Inline[][];
			/** Each with the cells that were written: it may have fewer than there are columns. */
			rows: Inline[][][];
			open?: true;
	  }
	| { kind: "rule" };

/** Lists, quotes and notes in one another, and tags in pairs, no deeper than this: what is further in stays text. */
const DEEP = 16;
/** Signs of emphasis in one paragraph. Nobody writes that many, and more are only text. */
const MANY = 2000;

/**
 * `live`: more of it is on its way. What is open at the end of it is taken as closed there, so that "**" and "`" do not stand in
 * sight until their other half has come. A row of a table waits until all of it is there: its columns would change with each word.
 */
export function markdown(text: string, live = false): Block[] {
	return pieces(text, live).map(({ block }) => block);
}

/**
 * The same, each block with the text that it was read from. A block goes by that text alone, and the last one by `live` too: of a
 * long text that grows, only what has another text is to be drawn again.
 */
export function pieces(text: string, live = false) {
	const lines = withoutTabs(text.replace(/\r\n?/g, "\n").split("\n"));
	const last = lines[lines.length - 1].trim();
	if (live && last.length < 60 && BEGUN.test(last)) lines.pop();
	// An empty line at the end closes nothing yet.
	while (live && lines.length > 1 && isEmpty(lines[lines.length - 1]))
		lines.pop();
	const { blocks, ends } = blocksOf(lines, live, 0);
	return blocks.map((block, i) => ({
		block,
		text: lines.slice(ends[i - 1] ?? 0, ends[i]).join("\n"),
	}));
}

/**
 * The blocks that hold words or code, each with the lines that it stands on and whether it is in a list, a quote or a note: for
 * whoever changes a text before it is read, and may not move a line of it.
 */
export function leavesOf(text: string) {
	const lines = withoutTabs(text.replace(/\r\n?/g, "\n").split("\n"));
	const leaves: {
		kind: Block["kind"];
		from: number;
		to: number;
		inside: boolean;
	}[] = [];
	blocksOf(lines, false, 0, (kind, from, to, inside) =>
		leaves.push({ kind, from, to, inside }),
	);
	return leaves.sort((a, b) => a.from - b.from);
}

/**
 * The last line of a text that is being written, where all there is of it are signs that say what it will be: "-", "2.", "- [x]",
 * "```python", "$$", "> [!NOTE]", "[^1]:". Nobody has to see them: it waits for its first letter, also where it turns out to be a line of code.
 */
const BEGUN =
	/^(?:> ?)*(?:(?:[-*+]|\d{1,9}[.)])\s+)*(?:[-*+]+|\d{1,9}[.)]?|>|#{1,6}|`{1,2}|`{3,}[^`]*|~{1,2}|~{3,}[^~]*|__?|\[[ xX]?\]?|\$\$?|\\[[(]?|<(?:!-{0,2})?|\[\^[^\]\s]{0,40}(?:\]:?)?|\[![A-Za-z]{0,9}\]?)?$/;

/** Room at the start of each line in spaces, to the next stop of four as a tab goes. In code a tab stays one: `make` asks for it. */
function withoutTabs(lines: readonly string[]) {
	let code: { sign: string; indent: number } | undefined;
	return lines.map((line) => {
		const { length } = /^[ \t]*/.exec(line)?.[0] ?? "";
		let room = "";
		let at = 0;
		for (; at < length && (!code || room.length < code.indent); at++)
			room += line[at] === "\t" ? " ".repeat(4 - (room.length % 4)) : " ";
		const spaced = room + line.slice(at);
		if (code) {
			const end = line.trim();
			if (
				end.length >= code.sign.length &&
				end === code.sign[0].repeat(end.length)
			)
				code = undefined;
			return spaced;
		}
		const [, before, sign, rest] = OPENS.exec(spaced) ?? [];
		if (sign && !(sign[0] === "`" && rest.includes("`")))
			code = { sign, indent: before.length };
		return spaced;
	});
}
/** A fence, also as the first thing in the item of a list. */
const OPENS = /^( *(?:(?:[-*+]|\d{1,9}[.)]) +)*)(`{3,}|~{3,})([^\n]*)$/;

const FENCE = /^( {0,3})(`{3,}|~{3,})([^\n]*)$/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/;
const RULE = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const QUOTE = /^ {0,3}> ?/;
const MARK = /^( *)([-*+]|(\d{1,9})[.)])( +|$)/;
const BOX = /^\[([ xX])\] +/;
const NOTE = /^ {0,3}\[\^([^\][\s]{1,100})\]:[ \t]*/;
const ALERT = /^ *\[!(note|tip|important|warning|caution)\] *$/i;
const OPENER = /^ {0,3}(\$\$(?!\$)|\\\[|<!--)/;
const isEmpty = (line: string) => line.trim() === "";
const indentOf = (line: string) => line.length - line.trimStart().length;

/** `title="run.py"` and `filename=run.py` after the language. */
const NAMED =
	/(?:^|[\s{,])(?:title|filename)=(?:"([^"]{0,500})"|'([^']{0,500})'|([^\s"'{},]{1,500}))/;

const fenceOf = (line: string) => {
	const found = FENCE.exec(line);
	// "```x```" on one line is code within a line.
	if (!found || (found[2][0] === "`" && found[3].includes("`")))
		return undefined;
	const after = found[3].trim();
	const first = after.split(/\s/)[0];
	const named = NAMED.exec(after);
	return {
		indent: found[1].length,
		sign: found[2],
		language: first && !/^(?:title|filename)=/.test(first) ? first : undefined,
		title: named?.[1] ?? named?.[2] ?? named?.[3],
	};
};
const closes = (line: string, sign: string) => {
	const end = line.trim();
	return (
		indentOf(line) < 4 &&
		end.length >= sign.length &&
		end === sign[0].repeat(end.length)
	);
};

/** "Title ##" is "Title": the signs at its end are for whoever reads the source. */
function withoutEnd(heading: string) {
	const words = heading.trim();
	let end = words.length;
	while (words[end - 1] === "#") end--;
	return end === 0 || /[ \t]/.test(words[end - 1])
		? words.slice(0, end).trimEnd()
		: words;
}

/** Whether a line begins something else in the middle of a paragraph. Only "1." begins a list there: "2026. " can end a sentence. */
function interrupts(line: string) {
	const mark = MARK.exec(line);
	return (
		fenceOf(line) !== undefined ||
		HEADING.test(line) ||
		RULE.test(line) ||
		QUOTE.test(line) ||
		NOTE.test(line) ||
		(mark !== null &&
			mark[0].length < line.length &&
			(mark[3] === undefined || mark[3] === "1"))
	);
}

/** A formula or a comment on lines of its own. */
type KeptLines = {
	sign: "$$" | "\\[" | "<!--";
	/** Where its inside begins, in its first line. */
	from: number;
	/** Its last line, and where its closing sign is in that. One without it goes to the end. */
	end: number;
	to?: number;
};

/** Where the first sign that ends a formula or a comment stands in a line, from `from` on. */
function endOf(line: string, closer: string, from: number) {
	if (closer === "-->") return line.indexOf(closer, from);
	for (const { 0: sign, index } of line.slice(from).matchAll(/\\[\s\S]|\$+/g))
		if (sign === closer) return from + index;
	return -1;
}

/**
 * The formula or the comment that begins at a line of these. Its closing sign stands at the end of a line. Each line is looked
 * at once, however many might begin one.
 */
function keptLines(lines: readonly string[], live: boolean) {
	const tables = new Map<string, number[]>();
	/** The first line from `from` on that has what is asked for, and `lines.length` where none has. */
	const next = (what: string, has: (line: string) => boolean, from: number) => {
		let table = tables.get(what);
		if (!table) {
			table = Array<number>(lines.length + 1).fill(lines.length);
			for (let i = lines.length - 1; i >= 0; i--)
				table[i] = has(lines[i]) ? i : table[i + 1];
			tables.set(what, table);
		}
		return table[Math.min(from, lines.length)];
	};
	/** Where the sign stands that ends a line, and undefined where the first of its kind has more after it. */
	const ends = new Map<number, number | undefined>();
	const closesAt = (at: number, closer: string, from: number) => {
		const to = endOf(lines[at], closer, from);
		return to >= 0 && !/\S/.test(lines[at].slice(to + closer.length))
			? to
			: undefined;
	};
	return (at: number): KeptLines | undefined => {
		const [begun, sign] = OPENER.exec(lines[at]) ?? [];
		if (!begun || !sign) return undefined;
		// "\[1\] Smith" and "\[see below\]" are words in brackets, as they are within a line.
		if (
			/^\s*\\\[\S/.test(lines[at]) &&
			!hasMathSign(lines[at].slice(begun.length).replace(/\\\]?\s*$/, ""))
		)
			return undefined;
		const isComment = sign === "<!--";
		const closer = isComment ? "-->" : CLOSERS[sign as "$$" | "\\["];
		const found = { sign: sign as KeptLines["sign"], from: begun.length };
		const first = lines[at].slice(begun.length);
		let end = at;
		let to: number | undefined;
		if (endOf(lines[at], closer, begun.length) >= 0)
			to = closesAt(at, closer, begun.length);
		else {
			/** A formula has no code in it, and no empty line where its words begin on the line of its sign. */
			const bound = isComment
				? lines.length
				: Math.min(
						next("fence", (line) => fenceOf(line) !== undefined, at + 1),
						/\S/.test(first) ? next("empty", isEmpty, at + 1) : lines.length,
					);
			end = next(closer, (line) => endOf(line, closer, 0) >= 0, at + 1);
			if (end >= bound)
				return live && end === lines.length && bound === lines.length
					? { ...found, end: lines.length - 1 }
					: undefined;
			if (!ends.has(end)) ends.set(end, closesAt(end, closer, 0));
			to = ends.get(end);
		}
		if (to === undefined) return undefined;
		// "$$ $$" is no formula.
		const isBlank =
			!isComment &&
			!/\S/.test(end === at ? lines[at].slice(begun.length, to) : first) &&
			(end === at ||
				(next("words", (line) => !isEmpty(line), at + 1) >= end &&
					!/\S/.test(lines[end].slice(0, to))));
		return isBlank ? undefined : { ...found, end, to };
	};
}

/** What stands in it, without the indent of its first line. None for one that has nothing to show yet. */
function keptBlock(
	lines: readonly string[],
	at: number,
	{ sign, from, end, to }: KeptLines,
): Block | undefined {
	const indent = indentOf(lines[at]);
	const cut = (line: string) => line.slice(Math.min(indent, indentOf(line)));
	const inside =
		end === at
			? lines[at].slice(from, to)
			: [
					lines[at].slice(from),
					...lines.slice(at + 1, end).map(cut),
					cut(lines[end].slice(0, to)),
				].join("\n");
	const open = to === undefined;
	const words = open ? withoutHalf(sign, inside) : inside;
	if (open && !words.trim()) return undefined;
	return sign === "<!--"
		? { kind: "comment", text: words }
		: { kind: "math", sign, text: words.trim(), ...(open && { open }) };
}

/** Told of each block that holds words or code: the lines it stands on, and whether it is in a list, a quote or a note. */
type Seen = (
	kind: Block["kind"],
	from: number,
	to: number,
	inside: boolean,
) => void;
const further = (saw: Seen | undefined, by: number): Seen | undefined =>
	saw && ((kind, from, to, inside) => saw(kind, from + by, to + by, inside));

function blocksOf(
	lines: readonly string[],
	live: boolean,
	depth: number,
	saw?: Seen,
): {
	blocks: Block[];
	/** The line after each of them. */
	ends: number[];
	/** There is an empty line between two of them. */
	apart: boolean;
} {
	const ends: number[] = [];
	const blocks: Block[] = [];
	const keptAt = keptLines(lines, live);
	let apart = false;
	let at = 0;
	while (at < lines.length) {
		if (ends.length < blocks.length) ends.push(at);
		const line = lines[at];
		if (isEmpty(line)) {
			at++;
			apart ||= blocks.length > 0 && at < lines.length && !isEmpty(lines[at]);
			continue;
		}
		const fence = fenceOf(line);
		if (fence) {
			let end = at + 1;
			while (end < lines.length && !closes(lines[end], fence.sign)) end++;
			blocks.push({
				kind: "code",
				language: fence.language,
				...(fence.title && { title: fence.title }),
				text: lines
					.slice(at + 1, end)
					.map((one) => one.slice(Math.min(fence.indent, indentOf(one))))
					.join("\n"),
				...(live && end >= lines.length && { open: true }),
			});
			at = end + 1;
			continue;
		}
		const kept = keptAt(at);
		if (kept) {
			const block = keptBlock(lines, at, kept);
			if (block) blocks.push(block);
			at = kept.end + 1;
			continue;
		}
		const heading = HEADING.exec(line);
		if (heading) {
			at++;
			blocks.push({
				kind: "heading",
				level: heading[1].length,
				of: inlineOf(withoutEnd(heading[2] ?? ""), live && at === lines.length),
			});
			continue;
		}
		if (RULE.test(line)) {
			at++;
			blocks.push({ kind: "rule" });
			continue;
		}
		const note = depth < DEEP && NOTE.exec(line);
		if (note) {
			const from = at++;
			const own = [line.slice(note[0].length)];
			while (at < lines.length) {
				let next = at;
				while (next < lines.length && isEmpty(lines[next])) next++;
				if (next === lines.length || indentOf(lines[next]) < 2) break;
				for (; at < next; at++) own.push("");
				own.push(lines[at].slice(Math.min(4, indentOf(lines[at]))));
				at++;
			}
			blocks.push({
				kind: "note",
				name: note[1],
				of: blocksOf(
					own,
					live && at === lines.length,
					depth + 1,
					further(saw, from),
				).blocks,
			});
			continue;
		}
		if (depth < DEEP && QUOTE.test(line)) {
			const from = at;
			while (at < lines.length && QUOTE.test(lines[at])) at++;
			const own = lines.slice(from, at).map((one) => one.replace(QUOTE, ""));
			const alert = ALERT.exec(own[0])?.[1].toLowerCase() as Alert | undefined;
			if (alert) own.shift();
			blocks.push({
				kind: "quote",
				...(alert && { alert }),
				of: blocksOf(
					own,
					live && at === lines.length,
					depth + 1,
					further(saw, alert ? from + 1 : from),
				).blocks,
			});
			continue;
		}
		if (depth < DEEP && MARK.test(line)) {
			const [list, end] = listAt(lines, at, live, depth, keptAt, saw);
			blocks.push(list);
			at = end;
			continue;
		}
		if (indentOf(line) >= 4) {
			let end = at;
			while (
				end < lines.length &&
				(isEmpty(lines[end]) || indentOf(lines[end]) >= 4)
			)
				end++;
			blocks.push({
				kind: "code",
				text: lines
					.slice(at, end)
					.map((one) => one.slice(4))
					.join("\n")
					.trimEnd(),
				...(live && end >= lines.length && { open: true as const }),
			});
			at = end;
			continue;
		}
		const columns = tableAt(lines, at, live);
		// The names of its columns wait for the line under them.
		if (columns && at === lines.length - 1) break;
		if (columns) {
			let end = at + 2;
			while (
				end < lines.length &&
				!isEmpty(lines[end]) &&
				!interrupts(lines[end]) &&
				!keptAt(end)
			)
				end++;
			const open = live && end >= lines.length;
			const rows = lines.slice(at + 2, end);
			if (open && rows.length > 0) {
				// Of more cells than there are columns those stand there whose end has come.
				const last = upToEnd(rows.pop() ?? "");
				if (cellsOf(last).length >= columns.length) rows.push(last);
			}
			const all = rows.map((one) => {
				const cells = cellsOf(one);
				while (cells.length > columns.length && !cells.at(-1)) cells.pop();
				return cells.map((cell) => inlineOf(cell));
			});
			const more = all.reduce(
				(most, row) => Math.max(most, row.length - columns.length),
				0,
			);
			blocks.push({
				kind: "table",
				align: [...columns, ...Array<Align>(more).fill(undefined)],
				head: [
					...cellsOf(line).map((cell) => inlineOf(cell)),
					...Array.from({ length: more }, () => []),
				],
				rows: all,
				...(open && { open }),
			});
			at = end;
			continue;
		}
		const from = at++;
		while (
			at < lines.length &&
			!isEmpty(lines[at]) &&
			!interrupts(lines[at]) &&
			!keptAt(at) &&
			!tableAt(lines, at, live)
		)
			at++;
		blocks.push({
			kind: "paragraph",
			of: inlineOf(
				lines
					.slice(from, at)
					.map((one) => one.trimStart())
					.join("\n")
					.trimEnd(),
				live && at === lines.length,
			),
		});
	}
	if (ends.length < blocks.length) ends.push(at);
	if (saw)
		blocks.forEach(({ kind }, i) => {
			if (kind === "quote" || kind === "list" || kind === "note") return;
			let from = ends[i - 1] ?? 0;
			while (isEmpty(lines[from])) from++;
			saw(kind, from, Math.min(ends[i], lines.length), depth > 0);
		});
	return { blocks, ends, apart };
}

function listAt(
	lines: readonly string[],
	from: number,
	live: boolean,
	depth: number,
	keptAt: (at: number) => KeptLines | undefined,
	saw: Seen | undefined,
): [Block, number] {
	const typeOf = (mark: RegExpExecArray) => mark[2].slice(-1);
	const first = MARK.exec(lines[from]) as RegExpExecArray;
	const items: {
		done?: boolean;
		number?: number;
		lines: string[];
		at: number;
	}[] = [];
	let loose = false;
	/** The number of the item that comes, where they have any. */
	let due = Number(first[3]);
	let at = from;
	while (at < lines.length) {
		const mark = MARK.exec(lines[at]);
		if (!mark || typeOf(mark) !== typeOf(first) || RULE.test(lines[at])) break;
		const base = mark[1].length;
		const past = base + mark[2].length;
		// More than four spaces after the marker are the beginning of code in it.
		const inside =
			mark[4].length === 0 || mark[4].length > 4 ? past + 1 : mark[0].length;
		const head = lines[at].slice(inside);
		const box = BOX.exec(head);
		const number = Number(mark[3]) > due ? Number(mark[3]) : undefined;
		due = (number ?? due) + 1;
		const own = [box ? head.slice(box[0].length) : head];
		let fence = fenceOf(own[0])?.sign;
		const begins = at++;
		while (at < lines.length) {
			const line = lines[at];
			if (isEmpty(line)) {
				// It belongs to the item if what follows it does.
				let next = at;
				while (next < lines.length && isEmpty(lines[next])) next++;
				if (next === lines.length || !isWithin(lines[next], base, inside)) {
					if (next < lines.length && isNext(lines[next], first, base, inside))
						loose = true;
					break;
				}
				while (at < next) {
					own.push("");
					at++;
				}
				continue;
			}
			if (isWithin(line, base, inside)) {
				const one = line.slice(Math.min(inside, indentOf(line)));
				if (fence) {
					if (closes(one, fence)) fence = undefined;
				} else fence = fenceOf(one)?.sign;
				own.push(one);
			} else if (
				!fence &&
				!isEmpty(own[own.length - 1]) &&
				!MARK.test(line) &&
				!interrupts(line) &&
				!keptAt(at)
			)
				// The rest of a paragraph, that was broken without indenting it.
				own.push(line.trimStart());
			else break;
			at++;
		}
		items.push({
			done: box ? box[1] !== " " : undefined,
			number,
			lines: own,
			at: begins,
		});
		let after = at;
		while (after < lines.length && isEmpty(lines[after])) after++;
		if (after === lines.length || !isNext(lines[after], first, base, inside))
			break;
		at = after;
	}
	const read = items.map(({ done, number, lines: own, at: begins }, i) => ({
		done,
		number,
		...blocksOf(
			own,
			live && at >= lines.length && i === items.length - 1,
			depth + 1,
			further(saw, begins),
		),
	}));
	return [
		{
			kind: "list",
			start: first[3] === undefined ? undefined : Number(first[3]),
			loose: loose || read.some(({ apart }) => apart),
			items: read.map(({ done, number, blocks }) => ({
				...(done !== undefined && { done }),
				...(number !== undefined && { number }),
				of: blocks,
			})),
		},
		at,
	];

	/** In the item: as far in as its text, or at least two spaces, for another kind of list or for what is no list. */
	function isWithin(line: string, base: number, inside: number) {
		const indent = indentOf(line);
		if (indent >= inside) return true;
		if (indent < base + 2) return false;
		const mark = MARK.exec(line);
		return !mark || typeOf(mark) !== typeOf(first);
	}
	function isNext(
		line: string,
		first: RegExpExecArray,
		base: number,
		inside: number,
	) {
		const mark = MARK.exec(line);
		return (
			mark !== null &&
			typeOf(mark) === typeOf(first) &&
			!isWithin(line, base, inside) &&
			!RULE.test(line)
		);
	}
}

/** How the columns stand, where a table begins at this line: a row of names, and under it a row of dashes with as many cells. */
function tableAt(
	lines: readonly string[],
	at: number,
	live: boolean,
): Align[] | undefined {
	const under = lines[at + 1];
	if (live && begunTable(lines, at)) {
		const signs = under ? cellsOf(under) : [];
		return cellsOf(lines[at]).map((_, i) => alignOf(signs[i] ?? ""));
	}
	if (
		under === undefined ||
		!lines[at].includes("|") ||
		!/^ {0,3}[|:-][|: \t-]*$/.test(under) ||
		!under.includes("-")
	)
		return undefined;
	const cells = cellsOf(under);
	if (
		!cells.every((cell) => /^:?-+:?$/.test(cell)) ||
		cells.length !== cellsOf(lines[at]).length
	)
		return undefined;
	return cells.map(alignOf);
}
const alignOf = (cell: string): Align =>
	cell.endsWith(":") && cell !== ":"
		? cell.startsWith(":")
			? "center"
			: "right"
		: cell.startsWith(":")
			? "left"
			: undefined;
/** The head of one that is being written, before the line under it is whole. "|r| > 0.8" begins a sentence, and none. */
function begunTable(lines: readonly string[], at: number) {
	const head = lines[at];
	const under = lines[at + 1] ?? "";
	return (
		lines.length <= at + 2 &&
		(/^ {0,3}\|(?: |$)/.test(head) ||
			(head.includes("|") && /^ {0,3}[|:-]/.test(under))) &&
		/^ {0,3}[|: \t-]*$/.test(under) &&
		cellsOf(under).length <= cellsOf(head).length &&
		cellsOf(under).every((cell) => /^:?-*:?$/.test(cell))
	);
}

/** A row that is being written, up to the end of the last cell that has one. */
function upToEnd(line: string) {
	let end = line.length;
	while (end > 0 && (line[end - 1] !== "|" || line[end - 2] === "\\")) end--;
	return line.slice(0, end);
}

/** The cells of a row. A "|" in a cell is written "\|", also in code. */
function cellsOf(line: string): string[] {
	const cells = [""];
	const row = line.trim();
	for (let i = row.startsWith("|") ? 1 : 0; i < row.length; i++) {
		if (row[i] === "\\" && row[i + 1] === "|") {
			cells[cells.length - 1] += "|";
			i++;
		} else if (row[i] !== "|") cells[cells.length - 1] += row[i];
		else if (i < row.length - 1) cells.push("");
	}
	return cells.map((cell) => cell.trim());
}

/** A run of "*", "_" or "~" that may begin or end an emphasis. */
type Run = {
	kind: "run";
	sign: string;
	n: number;
	/** How many it had at first. */
	was: number;
	opens: boolean;
	closes: boolean;
	/** It stands beside a letter of `UNSPACED`, where "opens" and "closes" say little. */
	unspaced: boolean;
};
type Open = { at: number; picture: boolean };
/** An opening tag of a pair. */
type Tag = { at: number; name: Tagged };

const PLAIN = /[^\\`<!&[\]*_~\nh$]+/y;
const TICKS = /`+/g;
const PUNCTUATION = /[\p{P}\p{S}]/u;
/** The signs of Chinese and Japanese that end a sentence or a part of it stand right after an address. */
const ADDRESS = /https?:\/\/[^\s<>[\]`、。〈-】〔-〛，！（），：；？｡､]+/y;
/** An address in angles, of a page or of mail: "<lab@example.org>" is "<mailto:lab@example.org>". */
const IN_ANGLES =
	/<((?:https?:\/\/|mailto:)[^\s<>]+|[\w.!#$%&'*+/=?^`{|}~-]{1,64}@[A-Za-z\d-]{1,63}(?:\.[A-Za-z\d-]{1,63}){1,8})>/y;
const BREAK = /<br\s*\/?>/iy;
const HALF = /<(\/?)(su[bp]|u|mark)>/iy;
/** The sign of a note. A longer name is none. */
const NOTE_SIGN = /\[\^([^\][\s]{1,100})\]/y;
/** No space tells where a word ends in these. */
const UNSPACED =
	/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
/**
 * "(address "title")" after a "]": an address in angles can have spaces, and any other has its brackets in pairs. Nobody writes
 * more than a few spaces there, and room for any number of them in three places would be tried in every way.
 */
export const TARGET =
	/\([ \t\n]{0,8}(?:<([^<>\n]*)>|((?:[^\s()\\]|\\.|\((?:[^\s()\\]|\\.)*\))*))(?:[ \t\n]{1,8}(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'))?[ \t\n]{0,8}\)/y;

/**
 * The path of a file of Windows, going by the run of signs without room in it: a drive, a server or a place from here on, or a "\"
 * before a letter, which is no sign that it could make a sign of. There a "\" divides, and is read as written.
 */
const WINDOWS =
	/^[("'[{<*_]{0,8}(?:[A-Za-z]:\\|\\\\(?:\w|[?.]\\)|(?:\.{1,2}|~)\\)|\\[A-Za-z\d]/;
/** Whether a path is read with its "\" as written. */
export const isWindowsPath = (path: string) => WINDOWS.test(path);
/** An address or a title as it is meant: its "\" before signs, and its names and numbers for signs, are read. */
const meant = (words: string) =>
	words.replace(
		new RegExp(`\\\\([!-/:-@[-\`{-~])|${ENTITY.source}`, "g"),
		(whole, sign?: string, name?: string) =>
			sign ?? signOf(name as string) ?? whole,
	);
/** In the path of a Windows file only the names of signs are read. */
const named = (path: string) =>
	path.replace(
		new RegExp(ENTITY.source, "g"),
		(whole, name) => signOf(name) ?? whole,
	);
/**
 * A "_" whose other half, in the same word, turns out to be a part of a name: "__init__.py". Then both are, and the first does not
 * stand open.
 */
const OPENS_NAME =
	/(_{1,3})(?!_)[^\s]{0,80}?(?<![\s_])\1(?!_)(?:\.[\p{L}\p{N}]|(?<=__)[/(])/uy;
/**
 * "*_two words_*" and "_*a word*_" are emphasis within emphasis: such a pair stands alone, where a pattern of files has digits in it
 * or more of a name around it. It is drawn once it is closed: of one that is open nobody can say which it will be.
 */
const NESTED =
	/(?<![\p{L}\p{N}_*/\\.])(\*_|_\*)(?![\s_*])([^_*\d\n]{0,300})(?<!\s)(\*_|_\*)(?![\p{L}\p{N}_*/\\]|\.[\p{L}\p{N}])/gu;
/** "*_trimmed_*" is a pattern of files, and so are both of "*_fwd.fastq and rev_*" and of "*_fwd and rev_*". */
const IS_PATTERN = /^\S*$|\.\p{L}|^\S+\s(?:and|or|to)\s\S+$/u;
/** The places of the signs of such pairs. */
function nestedIn(text: string) {
	const places = new Set<number>();
	if (!text.includes("*_") && !text.includes("_*")) return places;
	for (const found of text.matchAll(NESTED)) {
		const { 0: all, 1: opens, 2: words, 3: closes, index } = found;
		// "*_" is closed by "_*", and not by itself.
		if (closes === opens || (opens === "*_" && IS_PATTERN.test(words)))
			continue;
		for (const at of [index, index + all.length - 2])
			places.add(at).add(at + 1);
	}
	return places;
}
/** What still may be a name, as it is written after a "_": "__init__" can yet be "__init__.py". */
const NAMING = /_{1,3}[\w.\\/*-]{0,80}$/y;

export function inlineOf(source: string, live = false): Inline[] {
	const waits = live ? openEnd(source) : undefined;
	let text = source;
	/** Where what stands open begins in `text`. */
	let opens = -1;
	if (waits?.node) {
		const before = withoutLink(source.slice(0, waits.at), waits.kept);
		text = before + source.slice(waits.at);
		opens = before.length;
	} else if (waits) text = endedNow(source.slice(0, waits.at), waits.kept);
	const signs = signsIn(text);
	const out: (Inline | Run)[] = [];
	const open: Open[] = [];
	/** The openers below this one are of links no more: no link stands in another. A picture still is one. */
	let linked = 0;
	/** How many of them are of pictures: the words of each are gone through again in the one around it. */
	let pictures = 0;
	const shut = () => {
		const one = open.pop();
		if (one?.picture) pictures--;
		return one;
	};
	const tags: Tag[] = [];
	let runs = 0;
	const say = (words: string) => {
		const last = out[out.length - 1];
		if (last?.kind === "text") last.text += words;
		else if (words) out.push({ kind: "text", text: words });
	};
	const match = (pattern: RegExp, at: number) => {
		pattern.lastIndex = at;
		return pattern.exec(text);
	};
	/** A formula or a comment that is whole, and the place after it. */
	const keeps = (at: number) => {
		const one = signs.keptAt(at);
		if (one?.end === undefined) return undefined;
		out.push(keptAs(one.sign, text.slice(one.from, one.to)));
		return one.end;
	};
	/** The words from an opening tag on, in its element. What was opened after it can be closed no more. */
	const element = ({ at, name }: Tag, closed: boolean) => {
		const of = emphasised(out.splice(at).slice(1), live);
		while ((open.at(-1)?.at ?? -1) > at) shut();
		linked = Math.min(linked, open.length);
		// One that nothing has come into yet waits.
		if (closed || of.length > 0) out.push({ kind: name, of });
	};
	/** The run of signs without room in it that was asked about last: where it ends, and whether it is a path. */
	const run = { to: 0, path: false };
	const inPath = (at: number) => {
		if (at >= run.to) {
			let from = at;
			while (from > run.to && !/\s/.test(text[from - 1])) from--;
			let to = at;
			while (to < text.length && !/\s/.test(text[to])) to++;
			run.to = to;
			run.path = WINDOWS.test(text.slice(from, to));
		}
		return run.path;
	};
	const word = (one = " ") => /[\p{L}\p{N}]/u.test(one);
	const nested = nestedIn(text);
	/** A "*" that stands for any name, as in "*.csv", "data/*", "**\/*.ts" and "*_R1*". */
	const isGlob = (at: number, n: number) => {
		const before = text[at - 1] ?? " ";
		const after = text[at + n] ?? " ";
		// "**" can be a step of any depth.
		// "**a**/**b**" is two words that are bold: it stands after a letter or a mark there.
		if (n === 2)
			return (
				after === "/" &&
				(before === "/" ||
					(text[at + 3] === "*" && /[\s\p{Ps}\p{Pi}"'`,;=]/u.test(before)))
			);
		if (n !== 1) return false;
		const alone = (at: number) =>
			text[at] === "_" && text[at - 1] !== "_" && text[at + 1] !== "_";
		return (
			// "*.csv", and not the end of "*so*." or of "*K<sub>d</sub>*."
			(after === "." &&
				word(text[at + 2] ?? "x") &&
				/[\s\p{Ps}\p{Pi}"',;:|/=]/u.test(before)) ||
			(before === "/" && !word(after)) ||
			(!nested.has(at) && (alone(at - 1) || alone(at + 1)))
		);
	};
	/** The second "_" of each "x/_old_/y": where one step of a path keeps its signs, the next one does. */
	const steps = new Set<number>();
	/** Whether a path goes on with the "/" here: after words that are marked, "_in vitro_/_in vivo_", none does. */
	const isStep = (at: number) =>
		text[at] === "/" &&
		(!/[_*`]/.test(text[at - 1] ?? " ") || steps.has(at - 1));
	/** Whether it is the second "_" of "x/_old_/y": the first stands after the "/" of a path, with no room up to here. */
	const closesStep = (at: number, n: number) => {
		const first = text.lastIndexOf("_", at - 1);
		const closes =
			n > 1 || (isStep(first - 1) && !/\s/.test(text.slice(first, at)));
		if (closes) steps.add(at + n - 1);
		return closes;
	};
	/** "_" that is a part of a name or of a path: "__init__.py", "self.__dict__", "x/_y_", "*_R1_*". */
	const inName = (at: number, n: number) => {
		const before = text[at - 1] ?? " ";
		const after = text[at + n] ?? " ";
		const star = (at: number) =>
			text[at] === "*" &&
			text[at - 1] !== "*" &&
			text[at + 1] !== "*" &&
			!nested.has(at) &&
			(n === 1 || isGlob(at, 1));
		return (
			// "_in vitro_/_in vivo_" are two words, and "x/_y_" and "__x__/" are paths.
			isStep(at - 1) ||
			(after === "/" && closesStep(at, n)) ||
			// "_\*", as a note at the foot of a table has it, is no path.
			(after === "\\" && inPath(at + n)) ||
			(after === "." && word(text[at + n + 1])) ||
			(n === 2 && after === "(" && word(before)) ||
			(n === 2 && before === "." && word(charBefore(text, at - 1))) ||
			star(at - 1) ||
			star(at + n)
		);
	};
	let at = 0;
	/** The line has ended with two spaces, which break it; without them it goes on. */
	let broken = false;
	while (at < text.length) {
		if (at === opens && waits?.node) {
			out.push(waits.node);
			break;
		}
		const plain = match(PLAIN, at)?.[0];
		if (plain) {
			at += plain.length;
			// What stands before it is not looked at again: a long text has many lines.
			const words = text[at] === "\n" ? plain.trimEnd() : plain;
			broken = plain.length - words.length > 1;
			say(words);
			continue;
		}
		const sign = text[at];
		switch (sign) {
			case "$": {
				let n = 1;
				while (text[at + n] === "$") n++;
				const after = keeps(at);
				if (after === undefined) say("$".repeat(n));
				at = after ?? at + n;
				continue;
			}
			case "\\": {
				// "\(" and "\[" begin a formula where their other half follows.
				const after = keeps(at);
				if (after !== undefined) {
					at = after;
					continue;
				}
				const next = text[at + 1];
				// In a path it stays, with what stands after it: "C:\data\_old". A "`" can still begin code.
				if (next !== undefined && next !== "`" && inPath(at)) {
					say(sign);
					at++;
					if (/[!-/:-@[-`{-~]/.test(next))
						for (; text[at] === next; at++) say(next);
					continue;
				}
				if (next === "\n") out.push({ kind: "break" });
				else if (next !== undefined && /[!-/:-@[-`{-~]/.test(next)) say(next);
				else {
					say(sign);
					at++;
					continue;
				}
				at += 2;
				continue;
			}
			case "\n": {
				if (broken) out.push({ kind: "break" });
				else say(" ");
				broken = false;
				at++;
				continue;
			}
			case "`": {
				let n = 1;
				while (text[at + n] === "`") n++;
				const found = signs.codeAt(at, n);
				if (!found) {
					say("`".repeat(n));
					at += n;
					continue;
				}
				const code = text.slice(found.from, found.to).replaceAll("\n", " ");
				out.push({
					kind: "code",
					// One space at each end is there to keep a "`" from the signs.
					text:
						/^ .* $/.test(code) && code.trim() !== ""
							? code.slice(1, -1)
							: code,
				});
				at = found.end;
				continue;
			}
			case "<": {
				const after = keeps(at);
				if (after !== undefined) {
					at = after;
					continue;
				}
				const half = match(HALF, at);
				if (half) {
					const name = half[2].toLowerCase() as Tag["name"];
					if (!half[1] && tags.length < DEEP) {
						tags.push({ at: out.length, name });
						// By itself, as the beginning of a link is.
						out.push({ kind: "text", text: half[0] });
						out.push({ kind: "text", text: "" });
					} else {
						let i = half[1] ? tags.length - 1 : -1;
						while (i >= 0 && tags[i].name !== name) i--;
						if (i < 0) say(half[0]);
						else element(tags.splice(i)[0], true);
					}
					at += half[0].length;
					continue;
				}
				const tag = match(BREAK, at);
				const link = !tag && match(IN_ANGLES, at);
				if (tag) out.push({ kind: "break" });
				else if (link)
					out.push({
						kind: "link",
						to: /^(?:https?|mailto):/i.test(link[1])
							? link[1]
							: `mailto:${link[1]}`,
						of: [{ kind: "text", text: link[1].replace(/^mailto:/, "") }],
					});
				else say(sign);
				at += (tag || link || sign)[0].length;
				continue;
			}
			case "&": {
				const entity = match(ENTITY, at);
				const stands = entity ? signOf(entity[1]) : undefined;
				say(stands ?? sign);
				at += stands ? (entity?.[0].length ?? 1) : 1;
				continue;
			}
			case "h": {
				const found =
					!/[\p{L}\p{N}]/u.test(text[at - 1] ?? " ") && match(ADDRESS, at);
				const address = found && addressOf(found[0]);
				if (address)
					out.push({
						kind: "link",
						to: address,
						of: [{ kind: "text", text: address }],
					});
				else say(sign);
				at += address ? address.length : 1;
				continue;
			}
			case "!":
			case "[": {
				const picture = sign === "!";
				/** "[^1]" is the sign of a note, unless an address follows it. */
				const note = match(NOTE_SIGN, picture ? at + 1 : at);
				const isNote =
					note !== null && !match(TARGET, note.index + note[0].length);
				if (picture && (text[at + 1] !== "[" || isNote || pictures >= DEEP)) {
					say(sign);
					at++;
					continue;
				}
				if (isNote) {
					out.push({ kind: "note", name: note[1] });
					at += note[0].length;
					continue;
				}
				open.push({ at: out.length, picture });
				if (picture) pictures++;
				// By itself, so that it can become the beginning of a link.
				out.push({ kind: "text", text: picture ? "![" : "[" });
				out.push({ kind: "text", text: "" });
				at += picture ? 2 : 1;
				continue;
			}
			case "]": {
				const from = shut();
				const isLink = from && (from.picture || open.length >= linked);
				linked = Math.min(linked, open.length);
				const target = isLink ? match(TARGET, at + 1) : null;
				// "[x]()" leads nowhere, and stays as it is.
				const written = target && (target[1] ?? target[2] ?? "").trim();
				if (!from || !target || !written) {
					// A badge with such a link is its picture.
					const only = from && out[from.at + 2];
					if (
						written === "" &&
						!from?.picture &&
						from?.at === out.length - 3 &&
						only?.kind === "link" &&
						only.picture
					) {
						out.splice(from.at, 3, only);
						at += 1 + (target as RegExpExecArray)[0].length;
						continue;
					}
					say(sign);
					at++;
					continue;
				}
				while ((tags.at(-1)?.at ?? -1) > from.at) tags.pop();
				const of = withoutLinks(emphasised(out.splice(from.at).slice(1)));
				const to = isWindowsPath(written) ? named(written) : meant(written);
				const title = meant(target[3] ?? target[4] ?? "")
					.replace(/\s+/g, " ")
					.trim();
				out.push({
					kind: "link",
					to,
					of: of.length > 0 ? of : [{ kind: "text", text: to }],
					...(from.picture && { picture: true }),
					...(title && { title }),
				});
				// No link stands in another.
				if (!from.picture) linked = open.length;
				at += 1 + target[0].length;
				continue;
			}
			default: {
				let n = 1;
				while (text[at + n] === sign) n++;
				const before = charBefore(text, at);
				const after = text[at + n] ?? " ";
				const [space, mark] = [/\s/, PUNCTUATION];
				/** A word can end or begin there. */
				const apart = (at: string) =>
					space.test(at) || mark.test(at) || UNSPACED.test(at);
				const left = !space.test(after) && (!mark.test(after) || apart(before));
				const right =
					!space.test(before) && (!mark.test(before) || apart(after));
				// While it is written, what may yet be a part of a name waits: "x._" before "x._.", "*_" before "*__", "**/" before
				// "**/*.ts".
				const isEnd = at + n === text.length;
				if (
					live &&
					((sign === "_" && isEnd && mark.test(before)) ||
						// After a space alone: elsewhere its two "*" are seen already.
						(sign === "*" &&
							n === 2 &&
							after === "/" &&
							/[\s([]/.test(before) &&
							at + 3 === text.length))
				) {
					at = text.length;
					continue;
				}
				const isProduct = sign === "*" && /\d/.test(before) && /\d/.test(after);
				OPENS_NAME.lastIndex = at;
				const isKept =
					(sign === "~" && n !== 2) ||
					(sign === "*" && (isProduct || isGlob(at, n))) ||
					(sign === "_" && (inName(at, n) || (left && OPENS_NAME.test(text))));
				if (isKept || ++runs > MANY) say(sign.repeat(n));
				else {
					// "snake_case_name" has no emphasis in it.
					const opens = left && (sign !== "_" || !right || mark.test(before));
					// While it is written, it waits until no name can come of it any more: nothing drawn would be a sign again.
					NAMING.lastIndex = at;
					if (
						live &&
						sign === "_" &&
						opens &&
						!nested.has(at) &&
						NAMING.test(text)
					) {
						at = text.length;
						continue;
					}
					out.push({
						kind: "run",
						sign,
						n,
						was: n,
						opens,
						closes: right && (sign !== "_" || !left || mark.test(after)),
						unspaced: UNSPACED.test(before) || UNSPACED.test(after),
					});
				}
				at += n;
			}
		}
	}
	if (live) while (tags.length > 0) element(tags.pop() as Tag, false);
	return emphasised(out, live);
}

/** An address or a picture in the words of a link is a part of these words: the link leads where it says that it does. */
const withoutLinks = (all: readonly Inline[]): Inline[] =>
	all.flatMap((one) =>
		one.kind === "link"
			? withoutLinks(one.of)
			: "of" in one
				? [{ ...one, of: withoutLinks(one.of) }]
				: [one],
	);

/** Without what ends the sentence that an address stands in, and without a ")" that was opened before it. */
export function addressOf(found: string) {
	let end = found.length;
	let closed = 0;
	for (const sign of found) closed += sign === ")" ? 1 : sign === "(" ? -1 : 0;
	for (; end > 0; end--) {
		const last = found[end - 1];
		if (last === ")" && closed > 0) closed--;
		else if (last === ";") {
			// "&gt;" after it is a sign of the sentence: "&lt;https://example.org&gt;". No name of a sign is longer than this.
			const near = found.slice(Math.max(0, end - 34), end - 1);
			const name = near.slice(near.lastIndexOf("&") + 1);
			if (name !== near && signOf(name)) end -= name.length + 1;
		} else if (!/[?!.,:*_~'"\]”’»]/.test(last)) break;
	}
	return end > "https://".length ? found.slice(0, end) : "";
}

/** So many can stand open at the end of a text that is being written. More are signs, and wait for their other half. */
const OPEN = 6;
/**
 * The runs of "*", "_" and "~" in pairs, by the rules of CommonMark, and what is left of them as text. `live`: what stands open at
 * the end is closed there.
 */
function emphasised(all: readonly (Inline | Run)[], live = false): Inline[] {
	const out: (Inline | Run)[] = [];
	/** The runs in `out` that can still open one. */
	const openers: { at: number; run: Run }[] = [];
	/** Below this many of them there is none for a run of this kind: nothing is looked through twice. */
	const none = new Map<string, number>();
	for (const one of all) {
		if (one.kind !== "run") {
			out.push(one);
			continue;
		}
		const run = { ...one };
		const kind = `${run.sign}${run.opens}${run.was % 3}`;
		while (run.closes && run.n > 0) {
			let i = openers.length - 1;
			const bottom = none.get(kind) ?? 0;
			while (i >= bottom && !pairs(openers[i].run, run)) i--;
			if (i < bottom) {
				none.set(kind, openers.length);
				break;
			}
			const { at, run: from } = openers[i];
			const n = run.sign === "~" ? 2 : Math.min(2, from.n, run.n);
			const of = asText(out.splice(at + 1));
			openers.length = i + 1;
			for (const [key, value] of none)
				if (value > i) none.set(key, Math.min(value, i));
			from.n -= n;
			run.n -= n;
			if (from.n === 0) {
				openers.pop();
				out.pop();
			}
			out.push({
				kind: run.sign === "~" ? "del" : n === 2 ? "strong" : "em",
				of,
			});
		}
		if (run.n === 0) continue;
		if (run.opens) openers.push({ at: out.length, run });
		out.push(run);
	}
	// "2*x" can open one and can close one: nobody knows yet, and it is a sign until then.
	const open = live
		? openers.filter(({ run }) => !run.closes || run.unspaced)
		: [];
	if (open.length <= OPEN)
		for (const { at, run } of open.reverse()) {
			let of = asText(out.splice(at + 1));
			if (of.length === 0) continue;
			out.pop();
			if (run.sign === "~") of = [{ kind: "del", of }];
			else {
				if (run.n % 2 === 1) of = [{ kind: "em", of }];
				if (run.n > 1) of = [{ kind: "strong", of }];
			}
			out.push(...of);
		}
	return asText(out);
}

const pairs = (from: Run, to: Run) =>
	from.sign === to.sign &&
	!(
		(from.closes || to.opens) &&
		(from.was + to.was) % 3 === 0 &&
		(from.was % 3 !== 0 || to.was % 3 !== 0)
	);

/** Without the runs, which are only signs now, and with texts that stand beside each other as one. */
function asText(all: readonly (Inline | Run)[]): Inline[] {
	const out: Inline[] = [];
	for (const one of all) {
		const text =
			one.kind === "run"
				? one.sign.repeat(one.n)
				: one.kind === "text"
					? one.text
					: undefined;
		const last = out[out.length - 1];
		if (text === undefined) out.push(one as Inline);
		else if (last?.kind === "text")
			out[out.length - 1] = { kind: "text", text: last.text + text };
		else if (text) out.push({ kind: "text", text });
	}
	return out;
}

/** "[the paper](https://exam" and "[the pap": the words, until the rest of the link is there. "[12" and "[^1]" are most likely none. */
function withoutLink(text: string, kept: Waiting["kept"]) {
	const from = text.lastIndexOf("[");
	if (isEscaped(text, from)) return text;
	// A "[" in code or in a formula is the beginning of no link.
	if (kept.some(([begins, ends]) => from >= begins && from < ends)) return text;
	const words = from < 0 ? undefined : /^[^\]\n]*/.exec(text.slice(from + 1));
	if (!words || /^[\d\s,;–-]+$/.test(words[0])) return text;
	const rest = text.slice(from + 1 + words[0].length);
	if (rest === "]" && /^\^\S+$/.test(words[0])) return text;
	// A "(" that is not closed, with an address in it that has no space, and perhaps the title after it.
	const target = /^\](?:\((\S*)(?:[ \t]+(?:["'][^"'\n]*["']?)?)?)?$/.exec(rest);
	if (rest !== "" && !target) return text;
	let open = 1;
	for (const sign of target?.[1] ?? "")
		if (sign === "(") open++;
		else if (sign === ")" && --open === 0) return text;
	const before = text.slice(0, from);
	return (before.endsWith("!") ? before.slice(0, -1) : before) + words[0];
}

/** The first "`" that nothing closes yet, or its "``": what stands after it is code that is being written. */
function openTicks(text: string) {
	const runs = [...text.matchAll(TICKS)];
	const last = new Map(runs.map(({ 0: run }, at) => [run.length, at]));
	for (let at = 0; at < runs.length; at++) {
		const { length } = runs[at][0];
		if (last.get(length) === at) {
			if (length < 3) return { at: runs[at].index, length };
			continue;
		}
		// What is between the two is code, with whatever signs are in it.
		do at++;
		while (runs[at][0].length !== length);
	}
	return undefined;
}

/** "[^1" at the end: it waits for its "]", and is the sign of a note then. */
const NOTE_BEGUN = /!?\[\^[^\][\s]{0,100}$/;

/** The end of a text that is still being written: what stands open there is closed, and a sign with nothing after it waits. */
function endedNow(text: string, kept: Waiting["kept"]) {
	const note = NOTE_BEGUN.exec(text);
	const isNote =
		note !== null &&
		!kept.some(([begins, ends]) => note.index >= begins && note.index < ends);
	let now = withoutLink(isNote ? text.slice(0, note.index) : text, kept)
		// "<br", "<https://exam" and "&Rightarro" wait for their end, and a "\" for what it is to stand before.
		.replace(/(?:<[^<>\s]*|&(?:#[\da-fx]{0,7}|[a-z][a-z\d]{0,13})?|\\)$/i, "")
		.trimEnd()
		.replace(/(?:^|(?<=[\s([]))[*_~`]+$/, "");
	const open = openTicks(now);
	if (open) {
		const code = now.slice(open.at + open.length).replace(/(?<!`)`+$/, "");
		// Nothing is in it yet: its sign waits as well.
		if (code === "") return now.slice(0, open.at);
		return now.slice(0, open.at + open.length) + code + "`".repeat(open.length);
	}
	// The first half of a "**" that closes one, or of a "~~".
	const outside = now.replace(/`[^`\n]*`/g, "");
	for (const [half, whole] of [
		[/(?<!\*)\*$/, /\*\*/g],
		[/(?<!_)_$/, /__/g],
		[/(?<!~)~$/, /~~/g],
	] as const)
		if ((outside.match(whole) ?? []).length % 2 === 1)
			now = now.replace(half, "");
	// After a letter of Chinese or Japanese it may begin something, and no space tells: it waits too. What it closes is closed anyway.
	const last = /(?:\*\*?|~~?)$/.exec(now);
	if (last && UNSPACED.test(now[last.index - 1] ?? ""))
		now = now.slice(0, last.index);
	return now;
}
