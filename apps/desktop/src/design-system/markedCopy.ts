// What a person marks by hand, as it is pasted. A browser takes the look of the page along, and a letter then has white words on a
// black bar. Here a letter gets what the words are, a list, a table, code, and nothing of how Studio looks. What stands apart on the
// page stands apart there too: "umap-learn==0.5.7" and the "3 s" beside it are two lines. What takes letters alone gets the same in
// letters: "10⁶" is not 106 there.
import { AS_WORDS, inLine, isWord, noFormula, typed } from "./markdownCopy";

const KEPT =
	/^(?:P|UL|OL|LI|STRONG|EM|DEL|SUB|SUP|CODE|PRE|BLOCKQUOTE|TABLE|THEAD|TBODY|TR|TH|TD|BR|HR)$/;
/** They have their place whatever is in them. */
const EVEN_EMPTY = /^(?:T[DH]|[BH]R)$/;
/** They are what they are only as a whole: a row outside a table is no row. */
const WHOLE = "table, ul, ol, pre";
/** What a field holds is not marked with what is around it, and a draft is nobody's to see before it is sent. */
const FIELD = /^(?:TEXTAREA|INPUT|SELECT)$/;
const BLOCK = /^(?:DIV|P|UL|OL|PRE|BLOCKQUOTE|TABLE|HR|H\d)$/;

/** Nobody can mark it, or it is not seen. WebKit knows only the name with a prefix. */
const isLeftOut = ({
	userSelect,
	webkitUserSelect,
	visibility,
}: CSSStyleDeclaration) =>
	(userSelect || webkitUserSelect) === "none" || visibility !== "visible";

/** What is in `from`, and which of it is marked. A browser that is asked of each goes through all that stand before it each time. */
function partsOf(range: Range, from: Node): [Node, boolean][] {
	const all: Node[] = [...from.childNodes];
	const at = (place: Node, offset: number, none: number, more: number) => {
		if (place === from) return offset;
		if (!from.contains(place)) return none;
		let one = place;
		while (one.parentNode && one.parentNode !== from) one = one.parentNode;
		return all.indexOf(one) + more;
	};
	const first = at(range.startContainer, range.startOffset, 0, 0);
	const behind = at(range.endContainer, range.endOffset, all.length, 1);
	return all.map((one, i) => [one, i >= first && i < behind]);
}

/** The marked part of `from`, drawn anew in `to`; `style` is that of what `from` is in. Whether anything of it was marked. */
function take(
	range: Range,
	[from, isMarked]: readonly [Node, boolean],
	to: Element,
	style: CSSStyleDeclaration,
	/** With what is only said of it, as who said what: no part of a letter, and nowhere else to be seen in letters alone. */
	withSaid = false,
): boolean {
	if (!isMarked) {
		// Of more than one row, whoever begins in the second column has the others in theirs.
		if (
			from instanceof HTMLTableCellElement &&
			!range.commonAncestorContainer.parentElement?.closest("thead, tbody") &&
			range.comparePoint(from, 0) < 0
		)
			to.append(to.ownerDocument.createElement(from.tagName));
		return false;
	}
	if (from instanceof Text) {
		const end = from === range.endContainer ? range.endOffset : from.length;
		const start = from === range.startContainer ? range.startOffset : 0;
		const text = from.data.slice(start, end);
		if (!text || isLeftOut(style)) return false;
		if (!/^(?:pre|break)/.test(style.whiteSpace) || to.closest("pre"))
			to.append(text);
		else write(text, to);
		return true;
	}
	if (!(from instanceof HTMLElement) || FIELD.test(from.tagName)) return false;
	const its = getComputedStyle(from);
	if (
		its.display === "none" ||
		from.matches(
			"[aria-hidden=true], .prose-note-name, [role=status], [data-own]",
		) ||
		(from.matches(".sr-only") &&
			!(withSaid && !from.closest("[data-slot=prose]")))
	)
		return false;
	// Its address is one of this window's, and its words may stand under it.
	const picture = from.matches("button:has(> img)") && from.ariaLabel;
	if (picture) {
		if (from.nextElementSibling) return false;
		to.append(picture);
		return true;
	}
	let into = drawnAs(from, its, to) ?? to;
	// In the line of its words, and not over them.
	const box = from.previousElementSibling;
	if (
		box?.getAttribute("data-slot") === "task-box" &&
		range.intersectsNode(box)
	)
		into.append(box.querySelector("svg") ? "☑ " : "☐ ");
	// So does the name of a note, as the sign that leads to it.
	const name = from.closest(".prose-note")?.firstElementChild;
	if (
		name &&
		into.tagName === "P" &&
		from === name.nextElementSibling?.querySelector("p") &&
		range.intersectsNode(name)
	) {
		const sign = into.ownerDocument.createElement("sup");
		sign.dataset.note = "";
		sign.append(name.textContent ?? "");
		into.append(sign, " ");
	}
	const marked = partsOf(range, from).map((one) =>
		take(range, one, into, its, withSaid),
	);
	const first = marked.indexOf(true);
	if (into === to) return first >= 0;
	// Between two others a row with nothing in it is one too.
	const isBetween =
		from instanceof HTMLTableRowElement &&
		!from.contains(range.startContainer) &&
		!from.contains(range.endContainer);
	if (first < 0 && !isBetween && !EVEN_EMPTY.test(into.tagName)) {
		into.remove();
		return false;
	}
	// Marked from its third item on, it begins with "3."
	if (from instanceof HTMLOListElement) {
		const begins = from.children[first];
		const number = begins instanceof HTMLLIElement && begins.value;
		into.setAttribute("start", String(number || from.start + first));
	}
	if (from instanceof HTMLLIElement && from.value) {
		const before = from.previousElementSibling;
		if (
			before instanceof HTMLLIElement &&
			into.previousElementSibling &&
			before.value + 1 !== from.value
		)
			into.setAttribute("value", String(from.value));
	}
	// A paragraph holds no box: read again, it would be an empty one before it and another behind.
	if (into.tagName === "P" && into.querySelector("div")) {
		const box = into.ownerDocument.createElement("div");
		box.append(...into.childNodes);
		into.replaceWith(box);
		into = box;
	}
	// A box that only holds others together is none in a letter.
	if (
		into.tagName === "DIV" &&
		[...into.childNodes].every((one) => BLOCK.test(one.nodeName))
	)
		into.replaceWith(...into.childNodes);
	// A cell keeps its place in a row, and a row of which nothing is marked has none.
	return first >= 0 || !/^T[DH]$/.test(into.tagName);
}

/** Where the page keeps lines and spaces, a letter does. In `pre` it does so by itself. */
function write(text: string, to: Element) {
	for (const [n, line] of text.split("\n").entries()) {
		if (n > 0) to.append(to.ownerDocument.createElement("br"));
		// The first space of a line counts too, and behind another word there is no need.
		const begins = n > 0 || !to.hasChildNodes();
		to.append(line.replace(begins ? /^ | (?= )/g : / (?= )/g, "\u00a0"));
	}
}

/** What it is, without its look; undefined where it is nothing to a letter: a button in a line, a chip. */
function drawnAs(one: HTMLElement, style: CSSStyleDeclaration, to: Element) {
	const level = Number(one.dataset.level);
	const tag = level
		? // As in an answer that is copied whole: the letter has its own heading over it. A document is one itself.
			`h${Math.min(6, one.closest("[data-document]") ? level : level + 1)}`
		: KEPT.test(one.tagName) && !one.closest('[data-slot="ref-chip"]')
			? one.tagName
			: // A line of code ends by itself.
				/^(?:inline|contents)/.test(style.display) || to.closest("pre")
				? undefined
				: "div";
	if (!tag) return undefined;
	const drawn = to.ownerDocument.createElement(tag);
	if (one instanceof HTMLTableCellElement) {
		if (one.colSpan > 1) drawn.setAttribute("colspan", String(one.colSpan));
		drawn.setAttribute(
			"style",
			`padding:4px 12px 4px 0;text-align:${one.style.textAlign.replace("start", "") || "left"};vertical-align:top`,
		);
	}
	if (one.dataset.note !== undefined) drawn.dataset.note = "";
	to.append(drawn);
	return drawn;
}

/** What was marked, drawn anew. */
function drawnFrom(range: Range, withSaid = false) {
	const { commonAncestorContainer: around } = range;
	const root = around instanceof Element ? around : around.parentElement;
	const whole = root?.closest(WHOLE);
	// A word in a list, a table or code is a word. More than one item, cell or line needs what they are in.
	const isMany =
		whole instanceof HTMLPreElement
			? range.toString().includes("\n")
			: root?.matches("table, thead, tbody, tr, ul, ol");
	const to = document.implementation.createHTMLDocument("").body;
	const from = whole && isMany ? whole.parentElement : root;
	if (from)
		for (const one of partsOf(range, from))
			take(range, one, to, getComputedStyle(from), withSaid);
	return to;
}
function asHtml(drawn: Element) {
	for (const one of drawn.querySelectorAll<HTMLElement>("td, th")) {
		// What is raised is told from the rest there: "−0.52" with the sign of a note is not −0.521, and 10⁶ is not 106.
		const lines = lettersOf(one).split("\n");
		const words = lines.join(" ").replace(/\s+/g, " ").trim();
		const number = typed(words);
		if (isWord(number))
			one.setAttribute("style", `${one.getAttribute("style")};${AS_WORDS}`);
		if (number !== words && !number.startsWith("'")) {
			one.textContent = number;
			continue;
		}
		// Nothing that somebody else wrote is worked out where it is pasted, and each line can be a cell of its own there.
		const breaks = one.querySelectorAll("br");
		for (const [n, line] of lines.entries())
			if (noFormula(line) !== line)
				if (n === 0) one.prepend("'");
				else breaks[n - 1]?.after("'");
	}
	for (const one of drawn.querySelectorAll<HTMLElement>("[data-note]"))
		delete one.dataset.note;
	return drawn.innerHTML;
}

/** So many ends of lines stand between two of them, at the least. */
const APART = /^(?:P|H\d|PRE|TABLE|UL|OL|BLOCKQUOTE|HR)$/;
/** It in letters alone: a list with its signs, a table with a tab between two cells, and what is raised or lowered as it is seen. */
const asLetters = (drawn: Element) =>
	lettersOf(drawn).replace(/^\n+|\n+$/g, "");
function lettersOf(drawn: Element) {
	let text = "";
	/** So many ends of lines stand at its end: who looks there has the whole text put together each time. */
	let over = 0;
	/** And its last letter. */
	let last = "";
	const adds = (words: string) => {
		let at = words.length;
		while (words[at - 1] === "\n") at--;
		over = words.length - at + (at === 0 ? over : 0);
		last = words.at(-1) ?? last;
		text += words;
	};
	/** The number of the next item of each list. */
	const due = new Map<Element, number>();
	const ends = (lines: number) => {
		if (text) adds("\n".repeat(Math.max(lines - over, 0)));
	};
	const wordsOf = (cell: Element) => {
		const before = text;
		[text, last] = ["", ""];
		reads(cell, "");
		const words = typed(text.replace(/\s+/g, " ").trim());
		text = before;
		return words;
	};
	const reads = (at: Element, indent: string) => {
		const isKept = at.closest("pre");
		for (const one of at.childNodes) {
			// The end of a line in the file is a space on the page.
			if (one instanceof Text)
				adds(
					isKept
						? one.data
						: one.data.replace(/[^\S\u00a0]+/g, " ").replace(/\u00a0/g, " "),
				);
			else if (one instanceof HTMLElement) part(one, indent);
		}
	};
	const part = (one: HTMLElement, indent: string) => {
		const list = one.parentElement?.closest("ul, ol");
		switch (one.tagName) {
			case "BR":
				adds("\n");
				return;
			case "SUB":
			case "SUP": {
				if (one.dataset.note !== undefined)
					return adds(`[${one.textContent ?? ""}]`);
				const kind = one.tagName === "SUP" ? "sup" : "sub";
				// A 6 with the sign of a note beside it, both of them raised, is not 61.
				const isNoted = one.querySelector("[data-note]") !== null;
				for (const its of isNoted ? one.childNodes : [one])
					if (its !== one && its instanceof HTMLElement) part(its, indent);
					else adds(inLine(kind, its.textContent ?? "", last));
				return;
			}
			case "TR":
				ends(1);
				text += [...one.children].map(wordsOf).join("\t");
				// Also with nothing in it: in a column of values an empty one keeps its place.
				over = 0;
				return;
			case "LI": {
				ends(1);
				const isTask = /^\s*[☑☐]/.test(one.textContent ?? "");
				adds(indent);
				if (list?.tagName === "OL") {
					const number = Number(
						one.getAttribute("value") ??
							due.get(list) ??
							list.getAttribute("start") ??
							1,
					);
					due.set(list, number + 1);
					adds(`${number}. `);
				} else if (!isTask) adds("- ");
				reads(one, `${indent}  `);
				ends(1);
				return;
			}
			default: {
				const lines = APART.test(one.tagName)
					? list
						? 1
						: 2
					: one.tagName === "DIV"
						? 1
						: 0;
				// The first words of an item stand beside its sign.
				if (one.previousSibling || one.parentElement?.tagName !== "LI")
					ends(lines);
				reads(one, indent);
				ends(lines);
			}
		}
	};
	reads(drawn, "");
	return text;
}

/** A third press on the last paragraph of an answer goes on to what stands behind the answer, with nothing of that. */
function hasNothingBeside(range: Range, prose: Element) {
	const [before, after] = [range.cloneRange(), range.cloneRange()];
	if (!prose.contains(range.startContainer)) before.setEndBefore(prose);
	else before.collapse(true);
	if (!prose.contains(range.endContainer)) after.setStartAfter(prose);
	else after.collapse();
	return !`${before}${after}`.trim();
}

/** A cell that a spreadsheet would compute. */
const hasFormula = (drawn: Element) =>
	[...drawn.querySelectorAll("td, th")].some(
		({ textContent }) =>
			textContent !== null && noFormula(textContent) !== textContent,
	);
function copyMarked(event: ClipboardEvent) {
	const marked = getSelection();
	const { target, clipboardData } = event;
	if (
		// What a view copies of its own, and a field, which has no look to take along.
		event.defaultPrevented ||
		target instanceof HTMLTextAreaElement ||
		target instanceof HTMLInputElement ||
		(target instanceof HTMLElement && target.isContentEditable) ||
		!clipboardData ||
		!marked ||
		marked.isCollapsed
	)
		return;
	const range = marked.getRangeAt(0);
	const drawn = drawnFrom(range);
	const { commonAncestorContainer: on } = range;
	const root = on instanceof Element ? on : on.parentElement;
	const all = [...(root?.querySelectorAll("[data-slot=prose]") ?? [])].filter(
		(one) => range.intersectsNode(one),
	);
	const isAnswer =
		root?.closest("[data-slot=prose]") ||
		(all.length === 1 && hasNothingBeside(range, all[0]));
	// Of more than one answer it is as a browser writes it, with who says what, unless a number would be another one in it, or a cell a
	// formula. A space that breaks no line is a space there.
	const text = isAnswer
		? asLetters(drawn)
		: all.length > 0 && (drawn.querySelector("sub, sup") || hasFormula(drawn))
			? asLetters(drawnFrom(range, true))
			: marked.toString().replaceAll("\u00a0", " ");
	clipboardData.setData("text/plain", text);
	const html = asHtml(drawn);
	// The letters of a drawing are words, and nothing more.
	if (html) clipboardData.setData("text/html", html);
	event.preventDefault();
}

/** What is marked, in letters, as a copy of it has it. */
export function lettersMarked() {
	const marked = getSelection();
	return marked && !marked.isCollapsed
		? asLetters(drawnFrom(marked.getRangeAt(0)))
		: "";
}

/** From now on, wherever the marked words stand. Give it to an effect. */
export function copiesClean() {
	document.addEventListener("copy", copyMarked);
	return () => document.removeEventListener("copy", copyMarked);
}
