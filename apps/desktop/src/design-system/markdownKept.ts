// What in a paragraph is kept as it was written, and never read as Markdown: code, formulas and comments. `markdown.ts` reads them
// here, and whoever changes a text before it is read asks here what to leave alone. A text is asked about from its front to its back,
// and each place in it is looked at once.
import type { Inline, MathSign } from "./markdown";

/** More signs apart than this, two "$" are not the two ends of a formula. */
const FAR = 1000;
/** A formula has had a sign that only formulas have before so many of its letters. */
const SOON = 24;
const TICKS = /`+/g;
/** What ends a formula, by what begins it. */
export const CLOSERS: Record<MathSign, string> = {
	$: "$",
	$$: "$$",
	"\\(": "\\)",
	"\\[": "\\]",
};

/**
 * A sign that only formulas have. A "\" that a tool put before "_", "*" or "#", so that it is read as itself, is none. Looked for
 * from the front and no further than the first: a bracket's "\" is one, so that of many openers none looks to the end.
 */
const SIGNED = /^(?:\\[_*#.\-!]|[^\\^_={])*(?:[\^_={]|\\(?![_*#.\-!]))/;
export const hasMathSign = (words: string) => SIGNED.test(words);

/** Whether its brackets close what they opened: "[0,1)" does, "100 (US" and ") and (" do not. One with a "\" before it is none. */
const inPairs = (inside: string, andOpen = false) => {
	let open = 0;
	for (const [sign] of inside.matchAll(/\\[\s\S]|[()[\]]/g)) {
		if (sign === "(" || sign === "[") open++;
		else if ((sign === ")" || sign === "]") && --open < 0) return false;
	}
	return andOpen || open === 0;
};

/** A formula or a comment: what begins it, where its inside is, and the place after it. Without `end` nothing ends it yet. */
export type Kept = {
	sign: MathSign | "<!--";
	from: number;
	to?: number;
	end?: number;
};
export const keptAs = (
	sign: MathSign | "<!--",
	text: string,
): Extract<Inline, { kind: "math" | "comment" }> =>
	sign === "<!--" ? { kind: "comment", text } : { kind: "math", sign, text };

/** The first of these places that is at `from` or after it. They are asked for from the front to the back. */
const onward = (places: readonly number[]) => {
	let i = 0;
	return (from: number): number | undefined => {
		while (i < places.length && places[i] < from) i++;
		return places[i];
	};
};

/** Whether the "\" before `at` make the sign there a sign like any other: an odd number of them does. */
export const isEscaped = (text: string, at: number) => {
	let n = 0;
	while (text[at - 1 - n] === "\\") n++;
	return n % 2 === 1;
};

export const charBefore = (text: string, at: number) => {
	const before = text[at - 1] ?? " ";
	// The second half of a sign that takes two.
	return /[\udc00-\udfff]/.test(before) && at > 1
		? text.slice(at - 2, at)
		: before;
};
const charAt = (text: string, at: number) =>
	String.fromCodePoint(text.codePointAt(at) ?? 32);

export function signsIn(text: string) {
	const runs = [...text.matchAll(TICKS)];
	/** Where a run of so many "`" stands, from the last to the first. */
	const ticks = new Map<number, number[]>();
	for (const { 0: run, index } of runs) {
		const same = ticks.get(run.length);
		if (same) same.push(index);
		else ticks.set(run.length, [index]);
	}
	/** Where code begins: a run that has another of its length after it. */
	const codes = onward(
		runs
			.filter(
				({ 0: run, index }) =>
					index < (ticks.get(run.length)?.at(-1) ?? 0) &&
					!isEscaped(text, index),
			)
			.map(({ index }) => index),
	);
	for (const same of ticks.values()) same.reverse();

	const found = {
		$: [] as number[],
		$$: [] as number[],
		"\\)": [] as number[],
		"\\]": [] as number[],
	};
	for (const { 0: sign, index } of text.matchAll(/\\[\s\S]|\$+/g))
		if (sign === "\\)" || sign === "\\]") found[sign].push(index);
		else if (sign[0] === "$") {
			found.$.push(index);
			if (sign.length === 2) found.$$.push(index);
		}
	const ends = {
		$: onward(found.$),
		$$: onward(found.$$),
		"\\(": onward(found["\\)"]),
		"\\[": onward(found["\\]"]),
	};

	let comment = -1;
	const commentEnd = (from: number) => {
		if (comment < from) {
			const at = text.indexOf("-->", from);
			comment = at < 0 ? Number.POSITIVE_INFINITY : at;
		}
		return Number.isFinite(comment) ? comment : undefined;
	};

	/** Code wins over a formula. */
	const hasCode = (from: number, to: number) => {
		const code = codes(from);
		return code !== undefined && code < to;
	};

	/** The code that a run of `n` "`" at `at` begins. */
	function codeAt(at: number, n: number) {
		const same = ticks.get(n) ?? [];
		while (same.length > 0 && same[same.length - 1] <= at) same.pop();
		const to = same[same.length - 1];
		return to === undefined ? undefined : { from: at + n, to, end: to + n };
	}

	function formula(sign: "$$" | "\\(" | "\\[", at: number): Kept | undefined {
		const from = at + 2;
		const to = ends[sign](from);
		if (to === undefined) return { sign, from };
		return hasCode(from, to) || !/\S/.test(text.slice(from, to))
			? undefined
			: { sign, from, to, end: to + 2 };
	}

	/** "$x$", and not "$5 and $6", "$5–$6" or "$HOME and $PATH". */
	function dollar(at: number): Kept | undefined {
		if (
			/[\p{L}\p{N}$\\]/u.test(charBefore(text, at)) ||
			// No formula begins with room, nor with a quote: "$" or "$HOME".
			/[\s"']/.test(text[at + 1] ?? " ")
		)
			return undefined;
		const to = ends.$(at + 1);
		if (to === undefined) return { sign: "$", from: at + 1 };
		const closes =
			to - at <= FAR &&
			text[to + 1] !== "$" &&
			!/\s/.test(text[to - 1]) &&
			!/[\p{L}\p{N}]/u.test(charAt(text, to + 1)) &&
			!hasCode(at + 1, to) &&
			// Money in brackets: "$100 (US$)".
			inPairs(text.slice(at + 1, to));
		return closes ? { sign: "$", from: at + 1, to, end: to + 1 } : undefined;
	}

	/** Its last "\" can be the half of a "\]" that is being written. Looked at once: of many openers each would count a long run. */
	const whole = text.length - (isEscaped(text, text.length) ? 1 : 0);

	/** The formula or the comment that begins at `at`. */
	function keptAt(at: number): Kept | undefined {
		if (text[at] === "$") {
			if (text[at + 1] !== "$") return dollar(at);
			return text[at + 2] === "$" ? undefined : formula("$$", at);
		}
		if (text[at] === "\\") {
			if (text[at + 1] === "(") return formula("\\(", at);
			if (text[at + 1] !== "[") return undefined;
			const one = formula("\\[", at);
			// "\[1\]" and "\[see below\]" are words in brackets.
			return one && hasMathSign(text.slice(one.from, one.to ?? whole))
				? one
				: undefined;
		}
		if (!text.startsWith("<!--", at)) return undefined;
		const to = commentEnd(at + 4);
		return to === undefined
			? { sign: "<!--", from: at + 4 }
			: { sign: "<!--", from: at + 4, to, end: to + 3 };
	}

	return { codeAt, keptAt };
}

/** Where code, a formula or a comment that begins at `at` ends: nothing in it is to be read or changed. */
export function keptIn(text: string) {
	const signs = signsIn(text);
	return (at: number): number | undefined => {
		if (text[at] !== "`") return signs.keptAt(at)?.end;
		let n = 1;
		while (text[at + n] === "`") n++;
		return signs.codeAt(at, n)?.end;
	};
}

/** What a sign that ends a formula or a comment has of it while it is being written: "\" of "\)", "$" of "$$", "--" of "-->". */
export const withoutHalf = (sign: MathSign | "<!--", inside: string) => {
	if (sign === "<!--") return inside.replace(/-{1,2}$/, "");
	const rest =
		sign === "$$" &&
		inside.endsWith("$") &&
		!isEscaped(inside, inside.length - 1)
			? inside.slice(0, -1)
			: inside;
	return isEscaped(rest, rest.length) ? rest.slice(0, -1) : rest;
};
/** A price and a shell's variable begin so: "$5", "$HOME", "${x}". */
const NO_FORMULA = /^(?:\d|\{|[A-Z_]{2})/;
/**
 * What no formula begins with, and so what follows a "$" in prose, in quotes or in a pattern: the end of what holds it ("$")",
 * "($)", "$/"), and a word with a mark after it ("$name: x").
 */
const NOT_BEGUN = /^(?:["'`)\]},.;:?!/]|\((?:\(|\$)|[A-Za-z]{2,}[:,;."')\]])/;
/** What an open "$" is, going by what follows it: it stays a sign, waits for more to tell, or begins a formula. */
function begunWith(inside: string) {
	if (
		NO_FORMULA.test(inside) ||
		NOT_BEGUN.test(inside) ||
		!inPairs(inside, true)
	)
		return "stays";
	// A word that is being written.
	if (/^[A-Za-z]*$/.test(inside)) return "waits";
	const isProse =
		!/[\\^_={]/.test(inside) && /[A-Za-z]{2,}\s+[A-Za-z]{2,}/.test(inside);
	return isProse || inside.length > FAR ? "stays" : "formula";
}

export type Waiting = {
	/** From where on the text is not read as it stands. */
	at?: number;
	/** The formula or the comment that stands open from there, and is taken as closed. Without it, what stands there waits. */
	node?: Inline;
	/** Code, formulas and comments that are whole: nothing in them waits. */
	kept: [from: number, to: number][];
};
/** The end of a text that is still being written, where formulas and comments are concerned. */
export function openEnd(text: string): Waiting {
	const signs = signsIn(text);
	const walk = /\\[\s\S]|`+|\$+|<!--/g;
	const kept: Waiting["kept"] = [];
	const lastTick = text.lastIndexOf("`");
	for (let found = walk.exec(text); found; found = walk.exec(text)) {
		const { 0: sign, index: at } = found;
		if (sign[0] === "`") {
			const code = signs.codeAt(at, sign.length);
			if (code) {
				kept.push([at, code.end]);
				walk.lastIndex = code.end;
			}
			// Code that is being written takes all that follows it.
			else if (sign.length < 3) break;
			continue;
		}
		const one = signs.keptAt(at);
		if (!one) {
			// "\[1": whether it is a formula, its first sign of one tells, or its end.
			const inside = sign === "\\[" && text.slice(at + 2);
			if (inside !== false && inside.length < SOON && !inside.includes("\\]"))
				return { at, kept };
			// "$" where a formula can begin, with nothing after it yet.
			if (
				sign[0] === "$" &&
				at + sign.length === text.length &&
				!/[\p{L}\p{N}$\\]/u.test(charBefore(text, at))
			)
				return { at, kept };
			continue;
		}
		if (one.end !== undefined) {
			// "$5–$": the second may yet be the price that follows it.
			if (one.sign === "$" && one.end === text.length) {
				const inside = text.slice(one.from, one.to);
				if (
					(NO_FORMULA.test(inside) && !/[\\^_{]/.test(inside)) ||
					// `"$env:SDK" … "$`: the second may yet begin a word of its own.
					NOT_BEGUN.test(inside)
				)
					return { at: one.to, kept };
			}
			kept.push([at, one.end]);
			walk.lastIndex = one.end;
			continue;
		}
		// Code wins: a formula has none in it, also while it is written.
		if (one.sign !== "<!--" && lastTick >= one.from) continue;
		const inside = withoutHalf(one.sign, text.slice(one.from));
		if (one.sign === "$") {
			const begun = begunWith(inside);
			if (begun === "stays") continue;
			if (begun === "waits") return { at, kept };
		}
		return inside.trim()
			? { at, node: keptAs(one.sign, inside), kept }
			: { at, kept };
	}
	return { kept };
}
