// Markdown as agents write it, read into a tree (`Markdown.tsx` draws it): headings, lists, tables, code, quotes, emphasis and
// links. It follows CommonMark and the tables of GitHub's dialect, with these differences, all on purpose:
//
// - There is no HTML. A tag is text like any other, but for `<br>`, which is how a line is broken in a table.
// - A picture is a link to it: nothing is fetched because an agent wrote an address.
// - A list inside a list may be indented by two spaces, whatever the marker above it: agents write "1. " with "  - " under it.
// - A line of dashes under a paragraph is a rule, and a line of "=" is text: neither makes a heading of what stands above it.
// - "*.csv" and "data/*" are patterns of files, and begin and end no emphasis.
// - In Chinese, Japanese and Korean a word follows another, or a particle its word, without a space: "**重点：**内容" is emphasis.
// - A picture that is a link itself, as a badge is, leads where the link does.
// - There are no reference definitions ("[1]: https://…"): they stay in sight.
//
// What is no Markdown stays text. Lost are only the title of a link (`[x](y "title")`), what stands after the language of a block of
// code, and the cells that a row has more than its table has columns, as on GitHub: "|" ends a cell in code too, unless it is written
// "\|". What it takes, and what there is to draw, grows with the length of the text and with nothing else, whatever is written
// (`tests/markdown.spec.ts`).
//
// While a text is being written one thing cannot be known: whether "[optional]" is a link until the letter after it is there. Its
// brackets wait for that.

export type Inline =
	| { kind: "text" | "code"; text: string }
	| { kind: "strong" | "em" | "del"; of: Inline[] }
	/** `to` is what was written: an address, or a path. */
	| { kind: "link"; to: string; of: Inline[]; picture?: boolean }
	| { kind: "break" };
export type Align = "left" | "center" | "right" | undefined;
export type Block =
	| { kind: "paragraph"; of: Inline[] }
	| { kind: "heading"; level: number; of: Inline[] }
	/** `open`: its end has not come yet. So it is with a table. */
	| { kind: "code"; text: string; language?: string; open?: true }
	| { kind: "quote"; of: Block[] }
	| {
			kind: "list";
			/** The number of the first item, where they are numbered. */
			start?: number;
			/** There is an empty line between them, or in one of them. */
			loose: boolean;
			items: {
				/** Of an item with a box: whether it is ticked. */
				done?: boolean;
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

/** Lists and quotes in one another, no deeper than this: what is further in stays text. */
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
 * The last line of a text that is being written, where all there is of it are signs that say what it will be: "-", "2.", "- [x]",
 * "```python". Nobody has to see them: it waits for its first letter, also where it turns out to be a line of code.
 */
const BEGUN =
	/^(?:> ?)*(?:(?:[-*+]|\d{1,9}[.)])\s+)*(?:[-*+]+|\d{1,9}[.)]?|>|#{1,6}|`{1,2}|`{3,}[^`]*|~{1,2}|~{3,}[^~]*|__?|\[[ xX]?\]?)?$/;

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
const isEmpty = (line: string) => line.trim() === "";
const indentOf = (line: string) => line.length - line.trimStart().length;

const fenceOf = (line: string) => {
	const found = FENCE.exec(line);
	// "```x```" on one line is code within a line.
	return found && !(found[2][0] === "`" && found[3].includes("`"))
		? {
				indent: found[1].length,
				sign: found[2],
				language: found[3].trim().split(/\s/)[0] || undefined,
			}
		: undefined;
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
		(mark !== null &&
			mark[0].length < line.length &&
			(mark[3] === undefined || mark[3] === "1"))
	);
}

function blocksOf(
	lines: readonly string[],
	live: boolean,
	depth: number,
): {
	blocks: Block[];
	/** The line after each of them. */
	ends: number[];
	/** There is an empty line between two of them. */
	apart: boolean;
} {
	const ends: number[] = [];
	const blocks: Block[] = [];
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
				text: lines
					.slice(at + 1, end)
					.map((one) => one.slice(Math.min(fence.indent, indentOf(one))))
					.join("\n"),
				...(live && end >= lines.length && { open: true }),
			});
			at = end + 1;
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
		if (depth < DEEP && QUOTE.test(line)) {
			const from = at;
			while (at < lines.length && QUOTE.test(lines[at])) at++;
			blocks.push({
				kind: "quote",
				of: blocksOf(
					lines.slice(from, at).map((one) => one.replace(QUOTE, "")),
					live && at === lines.length,
					depth + 1,
				).blocks,
			});
			continue;
		}
		if (depth < DEEP && MARK.test(line)) {
			const [list, end] = listAt(lines, at, live, depth);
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
				!interrupts(lines[end])
			)
				end++;
			const row = (one: string) =>
				cellsOf(one)
					.slice(0, columns.length)
					.map((cell) => inlineOf(cell));
			const open = live && end >= lines.length;
			const rows = lines.slice(at + 2, end);
			if (open && rows.length > 0 && !isRow(rows.at(-1) ?? "", columns.length))
				rows.pop();
			blocks.push({
				kind: "table",
				align: columns,
				head: row(line),
				rows: rows.map(row),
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
	return { blocks, ends, apart };
}

function listAt(
	lines: readonly string[],
	from: number,
	live: boolean,
	depth: number,
): [Block, number] {
	const typeOf = (mark: RegExpExecArray) => mark[2].slice(-1);
	const first = MARK.exec(lines[from]) as RegExpExecArray;
	const items: { done?: boolean; lines: string[] }[] = [];
	let loose = false;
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
		const own = [box ? head.slice(box[0].length) : head];
		let fence = fenceOf(own[0])?.sign;
		at++;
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
				!interrupts(line)
			)
				// The rest of a paragraph, that was broken without indenting it.
				own.push(line.trimStart());
			else break;
			at++;
		}
		items.push({
			done: box ? box[1] !== " " : undefined,
			lines: own,
		});
		let next = at;
		while (next < lines.length && isEmpty(lines[next])) next++;
		if (next === lines.length || !isNext(lines[next], first, base, inside))
			break;
		at = next;
	}
	const read = items.map(({ done, lines: own }, i) => ({
		done,
		...blocksOf(
			own,
			live && at >= lines.length && i === items.length - 1,
			depth + 1,
		),
	}));
	return [
		{
			kind: "list",
			start: first[3] === undefined ? undefined : Number(first[3]),
			loose: loose || read.some(({ apart }) => apart),
			items: read.map(({ done, blocks }) => ({
				...(done !== undefined && { done }),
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

/** Whether so many cells of a row are there, the last with its end. */
const isRow = (line: string, columns: number) =>
	/(?:^|[^\\])\|\s*$/.test(line) && cellsOf(line).length >= columns;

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
type Open = { at: number; picture: boolean; live: boolean };

const ENTITIES: Record<string, string> = {
	amp: "&",
	lt: "<",
	gt: ">",
	quot: '"',
	apos: "'",
	"#39": "'",
	nbsp: "\u00a0",
};
const PLAIN = /[^\\`<!&[\]*_~\nh]+/y;
const TICKS = /`+/g;
const PUNCTUATION = /[\p{P}\p{S}]/u;
/** The signs of Chinese and Japanese that end a sentence or a part of it stand right after an address. */
const ADDRESS = /https?:\/\/[^\s<>[\]`、。〈-】〔-〛，！（），：；？｡､]+/y;
const IN_ANGLES = /<((?:https?:\/\/|mailto:)[^\s<>]+)>/y;
const BREAK = /<br\s*\/?>/iy;
const ENTITY = /&(amp|lt|gt|quot|apos|#39|nbsp);/y;
/** No space tells where a word ends in these. */
const UNSPACED =
	/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
/**
 * "(address "title")" after a "]": an address in angles can have spaces, and any other has its brackets in pairs. Nobody writes
 * more than a few spaces there, and room for any number of them in three places would be tried in every way.
 */
export const TARGET =
	/\([ \t\n]{0,8}(?:<([^<>\n]*)>|((?:[^\s()\\]|\\.|\((?:[^\s()\\]|\\.)*\))*))(?:[ \t\n]{1,8}(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'))?[ \t\n]{0,8}\)/y;

export function inlineOf(source: string, live = false): Inline[] {
	const text = live ? endedNow(source) : source;
	const out: (Inline | Run)[] = [];
	const open: Open[] = [];
	/** Where a run of so many "`" stands, from the last to the first: each is looked at once. */
	const ticks = new Map<number, number[]>();
	for (const { 0: run, index } of text.matchAll(TICKS)) {
		const same = ticks.get(run.length);
		if (same) same.push(index);
		else ticks.set(run.length, [index]);
	}
	for (const same of ticks.values()) same.reverse();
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
	let at = 0;
	/** The line has ended with two spaces, which break it; without them it goes on. */
	let broken = false;
	while (at < text.length) {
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
			case "\\": {
				const next = text[at + 1];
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
				const same = ticks.get(n) ?? [];
				while (same.length > 0 && same[same.length - 1] <= at) same.pop();
				const end = same[same.length - 1];
				if (end === undefined) {
					say("`".repeat(n));
					at += n;
					continue;
				}
				const code = text.slice(at + n, end).replaceAll("\n", " ");
				out.push({
					kind: "code",
					// One space at each end is there to keep a "`" from the signs.
					text:
						/^ .* $/.test(code) && code.trim() !== ""
							? code.slice(1, -1)
							: code,
				});
				at = end + n;
				continue;
			}
			case "<": {
				const tag = match(BREAK, at);
				const link = !tag && match(IN_ANGLES, at);
				if (tag) out.push({ kind: "break" });
				else if (link)
					out.push({
						kind: "link",
						to: link[1],
						of: [{ kind: "text", text: link[1].replace(/^mailto:/, "") }],
					});
				else say(sign);
				at += (tag || link || sign)[0].length;
				continue;
			}
			case "&": {
				const entity = match(ENTITY, at);
				say(entity ? ENTITIES[entity[1]] : sign);
				at += entity?.[0].length ?? 1;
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
				if (picture && text[at + 1] !== "[") {
					say(sign);
					at++;
					continue;
				}
				open.push({ at: out.length, picture, live: true });
				// By itself, so that it can become the beginning of a link.
				out.push({ kind: "text", text: picture ? "![" : "[" });
				out.push({ kind: "text", text: "" });
				at += picture ? 2 : 1;
				continue;
			}
			case "]": {
				const from = open.pop();
				const target = from?.live && match(TARGET, at + 1);
				if (!from || !target) {
					say(sign);
					at++;
					continue;
				}
				const of = withoutLinks(emphasised(out.splice(from.at).slice(1)));
				const to = (target[1] ?? target[2] ?? "")
					.trim()
					.replace(/\\([!-/:-@[-`{-~])/g, "$1");
				out.push({
					kind: "link",
					to,
					of: of.length > 0 ? of : [{ kind: "text", text: to }],
					...(from.picture && { picture: true }),
				});
				// No link stands in another.
				if (!from.picture)
					for (const one of open) if (!one.picture) one.live = false;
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
				/** "*.csv" and "data/*", and not the end of "*so*." */
				const word = (at = " ") => /[\p{L}\p{N}]/u.test(at);
				const files =
					sign === "*" &&
					n === 1 &&
					((after === "." && word(text[at + 2] ?? "x") && !word(before)) ||
						(before === "/" && !word(after)));
				if ((sign === "~" && n !== 2) || files || ++runs > MANY)
					say(sign.repeat(n));
				else
					out.push({
						kind: "run",
						sign,
						n,
						was: n,
						// "snake_case_name" has no emphasis in it.
						opens: left && (sign !== "_" || !right || mark.test(before)),
						closes: right && (sign !== "_" || !left || mark.test(after)),
						unspaced: UNSPACED.test(before) || UNSPACED.test(after),
					});
				at += n;
			}
		}
	}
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

const charBefore = (text: string, at: number) => {
	const before = text[at - 1] ?? " ";
	// The second half of a sign that takes two.
	return /[\udc00-\udfff]/.test(before) && at > 1
		? text.slice(at - 2, at)
		: before;
};

/** Without what ends the sentence that an address stands in, and without a ")" that was opened before it. */
function addressOf(found: string) {
	let end = found.length;
	let closed = 0;
	for (const sign of found) closed += sign === ")" ? 1 : sign === "(" ? -1 : 0;
	for (; end > 0; end--) {
		const last = found[end - 1];
		if (last === ")" && closed > 0) closed--;
		else if (!/[?!.,:;*_~'"\]”’»]/.test(last)) break;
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

/** "[the paper](https://exam" and "[the pap": the words, until the rest of the link is there. "[12" is most likely none. */
function withoutLink(text: string) {
	const from = text.lastIndexOf("[");
	const words = from < 0 ? undefined : /^[^\]\n]*/.exec(text.slice(from + 1));
	if (!words || /^[\d\s,;–-]+$/.test(words[0])) return text;
	const rest = text.slice(from + 1 + words[0].length);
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

/** The end of a text that is still being written: what stands open there is closed, and a sign with nothing after it waits. */
function endedNow(text: string) {
	let now = withoutLink(text)
		// "<br", "<https://exam" and "&am" wait for their end, and a "\" for what it is to stand before.
		.replace(/(?:<[^<>\s]*|&#?[a-z\d]{0,5}|\\)$/i, "")
		.trimEnd()
		.replace(/(?:^|(?<=[\s([]))[*_~`]+$/, "");
	const open = openTicks(now);
	if (open) {
		const code = now.slice(open.at + open.length).replace(/`+$/, "");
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
