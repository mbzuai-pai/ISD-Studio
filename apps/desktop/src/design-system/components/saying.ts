// The agent's words with what they name in the project, as they are pasted: what the page says, with whole names and without an
// address that only Studio knows.
import {
	type Block,
	type Inline,
	inlineOf,
	markdown,
	TARGET,
} from "../markdown";
import { isOurs, seen, type TableBlock, wordsOf } from "../markdownCopy";
import { type Cited, citing, type Known, leadsElsewhere } from "./citing";
import { refStateText } from "./RefChip";

export function saying(words: string, to: string, cited?: Cited) {
	if (!cited) return words;
	const { before, after, label, whole, isOther } = citing(words, to, cited);
	const is = [isOther && leadsElsewhere(whole), refStateText(cited.state)]
		.filter(Boolean)
		.join(", ");
	return seen(`${before}${isOther ? label : whole}${is && ` (${is})`}${after}`);
}

const said = (all: readonly Inline[], known: Known): Inline[] =>
	all.map((one) =>
		one.kind === "link" && isOurs(one.to)
			? {
					kind: "text",
					text: saying(wordsOf(one.of), one.to, known(one.to)),
				}
			: "of" in one
				? { ...one, of: said(one.of, known) }
				: one,
	);
/** A table with its links into the project as words. */
export const tableSaid = (table: TableBlock, known: Known): TableBlock => ({
	...table,
	head: table.head.map((cell) => said(cell, known)),
	rows: table.rows.map((row) => row.map((cell) => said(cell, known))),
});
export const allSaid = (blocks: readonly Block[], known: Known): Block[] =>
	blocks.map((block): Block => {
		switch (block.kind) {
			case "paragraph":
			case "heading":
				return { ...block, of: said(block.of, known) };
			case "quote":
			case "note":
				return { ...block, of: allSaid(block.of, known) };
			case "list":
				return {
					...block,
					items: block.items.map((item) => ({
						...item,
						of: allSaid(item.of, known),
					})),
				};
			case "table":
				return tableSaid(block, known);
			default:
				return block;
		}
	});

type Ours = Extract<Inline, { kind: "link" }>;
type Found = { link: Ours; isInTable: boolean };
const oursIn = (all: readonly Inline[]): Ours[] =>
	all.flatMap((one) =>
		one.kind === "link"
			? isOurs(one.to)
				? [one]
				: []
			: "of" in one
				? oursIn(one.of)
				: [],
	);
const foundIn = (blocks: readonly Block[]): Found[] =>
	blocks.flatMap((block): Found[] => {
		const has = (words: readonly Inline[], isInTable = false) =>
			oursIn(words).map((link) => ({ link, isInTable }));
		switch (block.kind) {
			case "paragraph":
			case "heading":
				return has(block.of);
			case "quote":
			case "note":
				return foundIn(block.of);
			case "list":
				return block.items.flatMap(({ of }) => foundIn(of));
			case "table":
				return [block.head, ...block.rows]
					.flat()
					.flatMap((cell) => has(cell, true));
			default:
				return [];
		}
	});

/** No words of a link are longer, nor have as many brackets. */
const FAR = 2000;
const MANY = 40;
/** Between "(" and the address. */
const NEAR = 200;
const oneLine = (words: string) => words.replace(/\s+/g, " ");
/** From where to where a link is written whose address begins at `at`. */
function linkAt(
	text: string,
	at: number,
	{ link: { to, of }, isInTable }: Found,
) {
	const paren =
		at -
		(/\([\s<>]*$/.exec(text.slice(Math.max(0, at - NEAR), at))?.[0].length ??
			0);
	TARGET.lastIndex = paren;
	const target = TARGET.exec(text);
	if (!target) return undefined;
	const end = paren + target[0].length;
	const words = oneLine(wordsOf(of));
	let tried = 0;
	for (let from = paren - 1; from >= paren - FAR && tried < MANY; from--) {
		if (from < 0) return undefined;
		if (text[from] !== "[") continue;
		tried++;
		// A quote has its sign at the beginning of each line, and a cell one before its "|".
		let its = text.slice(from, end).replace(/\n[ \t]*(?:>[ \t]?)*/g, "\n");
		if (isInTable) its = its.replaceAll("\\|", "|");
		const [link, ...more] = inlineOf(its);
		if (
			more.length === 0 &&
			link.kind === "link" &&
			link.to === to &&
			oneLine(wordsOf(link.of)) === words
		) {
			const isPicture = /(?:^|[^\\])!$/.test(
				text.slice(Math.max(0, from - 2), from),
			);
			return { from: isPicture ? from - 1 : from, end };
		}
	}
	return undefined;
}

/**
 * The same in the Markdown that the agent wrote, for whoever takes that. Which addresses are those of links, and not a part of some
 * code, is told by whoever reads Markdown: each gets a number for that.
 */
export function sourceSaid(text: string, known: Known) {
	let n = 0;
	while (text.includes(`q${n}z`)) n++;
	const sign = `q${n}z`;
	const at: number[] = [];
	const numbered = text.replace(
		/isd:/gi,
		(scheme, index: number) => `${scheme}${sign}${at.push(index) - 1}${sign}`,
	);
	const NUMBER = new RegExp(`${sign}(\\d+)${sign}`, "g");
	const without = (all: readonly Inline[]): Inline[] =>
		all.map((one) =>
			"text" in one
				? { ...one, text: one.text.replace(NUMBER, "") }
				: "of" in one
					? { ...one, of: without(one.of) }
					: one,
		);
	let done = 0;
	let out = "";
	for (const { link, isInTable } of foundIn(markdown(numbered))) {
		const n = new RegExp(NUMBER.source).exec(link.to)?.[1];
		if (n === undefined) continue;
		const to = link.to.replace(NUMBER, "");
		const of = without(link.of);
		const its = linkAt(text, at[Number(n)], {
			link: { ...link, to, of },
			isInTable,
		});
		if (!its || its.from < done) continue;
		// A star or a tag of a name is none of Markdown's, and "|" would end the cell.
		const words = saying(wordsOf(of), to, known(to)).replace(
			/[*`]|<(?=[/!\w])|&(?=#?\w+;)/g,
			"\\$&",
		);
		out += text.slice(done, its.from);
		out += isInTable ? words.replace(/\\?\|/g, "\\|") : words;
		done = its.end;
	}
	return out + text.slice(done);
}
