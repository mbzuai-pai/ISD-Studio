// The words of a document that is drawn: where they stand, and how some of them are marked there without a change to what is drawn.
import { lastBefore } from "../table/table";

/** What stands apart from the words round it: nothing is found over its edge. */
const BLOCKS = "p, li, blockquote, th, td, pre, h1, h2, h3, h4, h5, h6";
/** Studio's own words and signs, and no part of the document. */
const OWN = ".prose-bar, .sr-only, [data-own], [aria-hidden=true]";

/** What stands together, as one text: also where a part of it is bold, or a link. */
export type Passage = {
	text: string;
	/** As it is looked for: of the same length, or nothing could be found in it. */
	plain: string;
	/** How many letters stand before this; undefined where it is no part of it. */
	before: (node: Node, offset: number) => number | undefined;
	/** What is drawn of it from one letter to another. */
	between: (from: number, to: number) => Range;
};
/** All of them under this element, in the order of the document. */
export function passagesOf(root: Element): Passage[] {
	const walks = document.createTreeWalker(
		root,
		NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
	);
	const passages: Passage[] = [];
	let block: Element | null | undefined;
	let nodes: Text[] = [];
	/** Where each of them begins in the text of its block. */
	let begins: number[] = [];
	let text = "";
	let read = "";
	/** Its last two letters: who looks there has the whole text put together each time. */
	let tail = "";
	/** What is raised or lowered here, and whether it stands behind a number: it is no part of that. */
	let small: Element | null | undefined;
	let isApart = false;
	const ends = () => {
		if (nodes.length > 0) passages.push(passage(text, read, nodes, begins));
		nodes = [];
		begins = [];
		text = "";
		read = "";
		tail = "";
	};
	while (walks.nextNode()) {
		const node = walks.currentNode;
		if (!(node instanceof Text)) {
			// The end of a line stands between two words, and between two numbers.
			if (node.nodeName === "BR" && nodes.length > 0) {
				text += "\n";
				read += "\n";
				tail = "\n";
			}
			continue;
		}
		const on = node.parentElement;
		if (on?.closest(OWN)) continue;
		const its = on?.closest(BLOCKS);
		if (its !== block) ends();
		block = its;
		nodes.push(node);
		begins.push(text.length);
		text += node.data;
		const lies = on?.closest("sup, sub");
		if (lies !== small)
			// "It is 0.71." with the sign of a note is not 0.711 either.
			isApart = lies?.matches("[data-note]")
				? /\d[.,]?$/.test(tail)
				: /\d$/.test(tail);
		small = lies;
		const words = plain(node.data, Boolean(small) && isApart);
		read += words;
		tail = (tail + words).slice(-2);
	}
	ends();
	return passages;
}
function passage(
	text: string,
	plain: string,
	nodes: readonly Text[],
	begins: number[],
): Passage {
	// What ends with one piece of the text does not reach into the next.
	const placeAt = (at: number, isEnd: boolean) => {
		const on = Math.max(lastBefore(begins, isEnd ? at - 1 : at), 0);
		// The end of a line is in none of them.
		return [nodes[on], Math.min(at - begins[on], nodes[on].length)] as const;
	};
	return {
		text,
		plain,
		before: (node, offset) => {
			const on = nodes.indexOf(node as Text);
			return on < 0 ? undefined : begins[on] + offset;
		},
		between: (from: number, to: number) => {
			const range = document.createRange();
			range.setStart(...placeAt(from, false));
			range.setEnd(...placeAt(to, true));
			return range;
		},
	};
}

const SMALL = "⁰¹²³⁴⁵⁶⁷⁸⁹₀₁₂₃₄₅₆₇₈₉";
/** As people type it: "0.52-0.80" for "0.52–0.80", "MgCl2" for "MgCl₂", and "µ" is one of two signs that look the same. */
export const plain = (text: string, isRaised = false) =>
	// A letter that is two when it is small stays as it is.
	text
		.replace(/[^\0-\x7f]|[A-Z]+/g, (sign) => {
			const small = sign.toLowerCase();
			return small.length === sign.length ? small : sign;
		})
		.replace(
			isRaised ? /\d/g : /(?<=\d[⁺⁻₊₋]?[⁰¹²³⁴-⁹₀-₉]*)[⁰¹²³⁴-⁹₀-₉]/g,
			(sign) =>
				String.fromCharCode(
					RAISED +
						(SMALL.indexOf(sign) < 0 ? Number(sign) : SMALL.indexOf(sign) % 10),
				),
		)
		.replaceAll("µ", "μ")
		.replace(/[‐‑‒–—−⁻₋]/g, "-")
		.replace(/[⁰¹²³⁴-⁹₀-₉]/g, (sign) => String(SMALL.indexOf(sign) % 10));
/**
 * Where a raised or lowered digit stands behind another number it is one of these: 10⁶ is not 106, "1,402" with the sign of a note is
 * 1,402, and 71 with an error of 1.3 under it is not 711.3.
 */
const RAISED = 0xe000;
/** What can stand between a name and its number, and between a number and its unit, or not: "RNA-077" and "37 °C". */
const GAP = { name: "[\\s_-]?", unit: "\\s?" };
const THOUSANDS = "(?:,(?=\\d{3}(?!\\d)))?";
const LETTER = /\p{L}/u;
/**
 * The words as a pattern: a space is any, also the end of a line. What begins a word is found in each way in which it is written:
 * "1402" as "1,402", "rna077" as "RNA-077" and "37°C" as "37 °C". An "e" in a number is no name: "1e3" is not "1e-3".
 */
export function patternOf(find: string) {
	const words = plain(find).replace(/(?<=\d),(?=\d{3}(?!\d))/g, "");
	const signs = [...words.matchAll(/\s+|[^\s]/gu)].map(([sign]) => sign);
	const exact = signs.map((sign) =>
		sign.trim()
			? // "10^6" is what people type for a raised 6.
				sign.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&").replace("^", "^?")
			: "\\s+",
	);
	for (const { index, 0: power } of words.matchAll(/(?<=\^-?)\d+/g))
		for (let i = index; i < index + power.length; i++) {
			const at = signs.findIndex((_, at) => offs(at) === i);
			exact[at] =
				`[${words[i]}${String.fromCharCode(RAISED + Number(words[i]))}]`;
		}
	const isPower = (at: number) =>
		/(^|[^\p{L}\d])[\d.]*\de$/u.test(signs.slice(0, at + 1).join(""));
	const between = (at: number, next: number) => {
		const [one, other] = [signs[at] ?? "", signs[next] ?? ""];
		if (LETTER.test(one) && /\d/.test(other))
			return isPower(at) ? undefined : GAP.name;
		return /\d/.test(one) && /[\p{L}%°‰]/u.test(other) ? GAP.unit : undefined;
	};
	const loose = signs.map((sign, at) => {
		// "RNA 077" and "4 %": what stands there can be missing, or another sign.
		const gap =
			at > 0 && /^(?:\s+|[_-])$/.test(sign) && between(at - 1, at + 1);
		if (gap && (gap === GAP.name || !sign.trim())) return gap;
		const isThousand =
			/\d/.test(sign) &&
			/^\d{3}(?:\d{3})*(?![\d])/.test(words.slice(offs(at + 1)));
		return `${exact[at]}${isThousand ? THOUSANDS : (between(at, at + 1) ?? "")}`;
	});
	// A number that is itself raised or lowered: the 1.3.
	const small = /^[-+]?[\d.,]*\d$/.test(words)
		? `|${exact
				.map((sign) =>
					/^\d$/.test(sign) ? String.fromCharCode(RAISED + Number(sign)) : sign,
				)
				.join("")}`
		: "";
	return new RegExp(
		`${exact.join("")}|(?<![\\p{L}\\d.,])${loose.join("")}${small}`,
		"gu",
	);
	function offs(at: number) {
		return signs.slice(0, at).join("").length;
	}
}
/** Each place that has the words, in the order of the document. */
export function placesOf(root: Element, find: string): Range[] {
	const pattern = patternOf(find);
	return passagesOf(root).flatMap(({ plain, between }) =>
		[...plain.matchAll(pattern)].map(({ 0: found, index }) =>
			between(index, index + found.length),
		),
	);
}

/** So much of what stands around a place is told of it. */
const BEFORE = 30;
const TOLD = 120;
/** The words around a place, whole ones, for who listens. */
export function around(root: Element, place: Range) {
	for (const { text, before } of passagesOf(
		place.startContainer.parentElement?.closest(BLOCKS) ?? root,
	)) {
		const at = before(place.startContainer, place.startOffset);
		if (at === undefined) continue;
		const line = text.lastIndexOf("\n", at - 1) + 1;
		const begins =
			at - line > BEFORE
				? Math.min(text.indexOf(" ", at - BEFORE) + 1 || at, at)
				: line;
		const end = text.indexOf("\n", at);
		const rest = text.slice(begins, end < 0 ? undefined : end);
		if (rest.length <= TOLD) return rest.trim();
		return rest.slice(0, rest.lastIndexOf(" ", TOLD) || TOLD).trim();
	}
	return "";
}

const MARKS = {
	/** What is new in it, until it has been seen, and where something was. */
	new: "document-new",
	gone: "document-gone",
	found: "document-found",
	/** The one of those that somebody is on. */
	on: "document-on",
};
/** The marks of the whole window: several documents can be open beside each other. Undefined where the system cannot draw them. */
const marked = (name: string) => {
	if (!("highlights" in CSS)) return undefined;
	const marks = CSS.highlights.get(name) ?? new Highlight();
	marks.priority = Object.values(MARKS).indexOf(name);
	CSS.highlights.set(name, marks);
	return marks;
};
/** Marks these, and gives back what takes the marks away. */
export function marks(of: keyof typeof MARKS, places: readonly Range[]) {
	const all = marked(MARKS[of]);
	for (const place of places) all?.add(place);
	return () => {
		for (const place of places) all?.delete(place);
	};
}
