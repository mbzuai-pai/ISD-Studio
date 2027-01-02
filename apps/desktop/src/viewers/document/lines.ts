// The lines of a block that is drawn, for who reads in the middle of one that is longer than the view.
import { type Change, changesIn, nowAt } from "./changed";
import { passagesOf } from "./finding";

/** So many of them from the head of the view on tell where somebody was. */
const TELL = 50;
const WITHIN = "li, tr, blockquote p";

type Line = { text: string; top: () => number };
/** The items of a list, the rows of a table, or the lines of code; none of a block that is short. */
function linesOf(block: Element): Line[] {
	const all = [...block.querySelectorAll(WITHIN)];
	if (all.length > 0)
		return all.map((one) => ({
			text: one.textContent ?? "",
			top: () => one.getBoundingClientRect().top,
		}));
	const code = block.querySelector("pre");
	return (code ? passagesOf(code) : []).flatMap(({ text, between }) => {
		let at = 0;
		return text.split("\n").flatMap((line) => {
			const from = at;
			at += line.length + 1;
			// An empty one has no place of its own.
			const top = () => between(from, from + 1).getBoundingClientRect().top;
			return line ? [{ text: line, top }] : [];
		});
	});
}

/** What stood at a height of the window and under it, block for block, before the document is another one. */
export type Held = {
	from: number;
	had: {
		down: number;
		/** Of one that is another one now: all its lines, from which one on they stood there, and how far down. */
		lines?: { texts: string[]; from: number; downs: number[] };
	}[];
};
export const heldAt = (
	blocks: readonly Element[],
	from: number,
	top: number,
	changes: readonly Change[],
): Held => ({
	from,
	had: blocks.slice(from, from + TELL).map((one, i) => {
		const down = one.getBoundingClientRect().top - top;
		if (nowAt(changes, from + i) !== undefined) return { down };
		const lines = linesOf(one);
		const first = lines.findIndex((line) => line.top() >= top - 1);
		const downs =
			first < 0
				? []
				: lines.slice(first, first + TELL).map((line) => line.top() - top);
		return {
			down,
			lines: { texts: lines.map(({ text }) => text), from: first, downs },
		};
	}),
});

/** Where that height is now: in the window, by the first of them that is there as it was. Undefined where none is. */
export function topOf(
	{ from, had }: Held,
	blocks: readonly Element[],
	changes: readonly Change[],
) {
	/** The lines that stand now in the place of some: the same for all that one change took. */
	const there = new Map<Change, Line[]>();
	for (const [nth, { down, lines }] of had.entries()) {
		const at = nowAt(changes, from + nth);
		if (at !== undefined && blocks[at])
			return blocks[at].getBoundingClientRect().top - down;
		const change = changes.find(
			({ was: [a, b] }) => a <= from + nth && from + nth < b,
		);
		if (!lines || lines.downs.length === 0 || !change) continue;
		// The words over a list can be other ones too: it is any of those that stand there now.
		const now =
			there.get(change) ?? blocks.slice(...change.now).flatMap(linesOf);
		there.set(change, now);
		const others = changesIn(
			lines.texts,
			now.map(({ text }) => text),
		);
		for (const [i, down] of lines.downs.entries()) {
			const at = nowAt(others, lines.from + i);
			if (at !== undefined && now[at]) return now[at].top() - down;
		}
	}
	return undefined;
}
