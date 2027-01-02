// The tags of the HTML that a Markdown file has in it, and the lines that they stand on: for `written.ts` and `htmlBlocks.ts`,
// which turn them into Markdown. Pure.
import { ENTITY, signOf } from "@/design-system/entities";
import { keptIn } from "@/design-system/markdownKept";

/** What a quote has before each of its lines. */
export const QUOTED = /^(?:[ \t]*>)*/;
/** One attribute of a tag. */
const ATTRIBUTE = String.raw`\s+[^\s"'<>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>\x60]+))?`;
export const TAG = new RegExp(
	String.raw`<(/?)([a-zA-Z][a-zA-Z\d-]*)((?:${ATTRIBUTE})*)\s*(/?)>`,
	"y",
);
/** An address in angles: a link of its own, and not a tag. */
const ANGLED = /<(?:https?:\/\/|mailto:)[^\s<>]*>/y;
export type Tag = {
	from: number;
	to: number;
	name: string;
	closing: boolean;
	attributes: string;
};

/**
 * Walks a text by its tags, and by what else is asked for: past code, formulas and comments, and past a sign that a "\" makes a
 * sign like any other.
 */
export function walk(
	text: string,
	tag: (tag: Tag) => void,
	sign?: (at: number) => number | undefined,
	skipped?: (from: number, to: number) => void,
) {
	const kept = keptIn(text);
	/** The place after code, a formula or a comment that begins here. */
	const past = (at: number) => {
		const to = kept(at);
		if (to !== undefined) skipped?.(at, to);
		return to;
	};
	for (let at = 0; at < text.length; ) {
		const one = text[at];
		if (one === "`") {
			const after = past(at);
			if (after === undefined) while (text[at] === "`") at++;
			else at = after;
		} else if (one === "$") {
			const after = past(at);
			if (after === undefined) while (text[at] === "$") at++;
			else at = after;
		} else if (one === "\\") at = past(at) ?? at + 2;
		else if (one === "<") {
			const after = past(at);
			if (after !== undefined) {
				at = after;
				continue;
			}
			ANGLED.lastIndex = at;
			if (ANGLED.test(text)) {
				at = ANGLED.lastIndex;
				continue;
			}
			TAG.lastIndex = at;
			const found = TAG.exec(text);
			if (!found) {
				at++;
				continue;
			}
			tag({
				from: at,
				to: at + found[0].length,
				name: found[2].toLowerCase(),
				closing: found[1] === "/",
				attributes: found[3],
			});
			at += found[0].length;
		} else at = sign?.(at) ?? at + 1;
	}
}

/** The value of an attribute, with the signs that names and numbers in it stand for. */
export function attributeOf(attributes: string, name: string) {
	const each =
		/([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
	for (const [, its, double, single, bare] of attributes.matchAll(each))
		if (its.toLowerCase() === name)
			return (double ?? single ?? bare ?? "").replace(
				new RegExp(ENTITY.source, "g"),
				(whole, named) => signOf(named) ?? whole,
			);
	return undefined;
}

/** The lines of a text, where each begins, and the line that a place is in: places are asked for from the front to the back. */
export function byLines(text: string) {
	const lines = text.split("\n");
	const starts = [0];
	for (const line of lines)
		starts.push(starts[starts.length - 1] + line.length + 1);
	let line = 0;
	const lineOf = (at: number) => {
		while (at >= starts[line + 1]) line++;
		return line;
	};
	return { lines, starts, lineOf };
}
