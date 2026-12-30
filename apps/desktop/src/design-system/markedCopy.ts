// What a person marks by hand, as it is pasted. A browser takes the look of the page along, and a letter then has white words on a
// black bar. Here a letter gets what the words are, a list, a table, code, and nothing of how Studio looks. What stands apart on the
// page stands apart there too: "umap-learn==0.5.7" and the "3 s" beside it are two lines.

const KEPT =
	/^(?:P|UL|OL|LI|STRONG|EM|DEL|CODE|PRE|BLOCKQUOTE|TABLE|THEAD|TBODY|TR|TH|TD|BR|HR)$/;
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

/** The marked part of `from`, drawn anew in `to`; `style` is that of what `from` is in. Whether anything of it was marked. */
function take(
	range: Range,
	from: Node,
	to: Element,
	style: CSSStyleDeclaration,
): boolean {
	if (!range.intersectsNode(from)) return false;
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
	if (its.display === "none" || from.classList.contains("sr-only"))
		return false;
	let into = drawnAs(from, its, to) ?? to;
	// In the line of its words, and not over them.
	const box = from.previousElementSibling;
	if (
		box?.getAttribute("data-slot") === "task-box" &&
		range.intersectsNode(box)
	)
		into.append(box.querySelector("svg") ? "☑ " : "☐ ");
	const marked = [...from.childNodes].map((one) => take(range, one, into, its));
	const first = marked.indexOf(true);
	if (into === to) return first >= 0;
	if (first < 0 && !EVEN_EMPTY.test(into.tagName)) {
		into.remove();
		return false;
	}
	// Marked from its third item on, it begins with "3."
	if (from instanceof HTMLOListElement)
		into.setAttribute("start", String(from.start + first));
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
		? // As in an answer that is copied whole: the letter has its own heading over it.
			`h${Math.min(6, level + 1)}`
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
			`padding:4px 12px 4px 0;text-align:${one.style.textAlign || "left"};vertical-align:top`,
		);
	}
	to.append(drawn);
	return drawn;
}

function markedAsHtml(range: Range) {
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
		for (const one of from.childNodes)
			take(range, one, to, getComputedStyle(from));
	return to.innerHTML;
}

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
	// As a browser writes it: a space that breaks no line is a space.
	const text = marked.toString().replaceAll("\u00a0", " ");
	clipboardData.setData("text/plain", text);
	const html = markedAsHtml(marked.getRangeAt(0));
	// The letters of a drawing are words, and nothing more.
	if (html) clipboardData.setData("text/html", html);
	event.preventDefault();
}

/** From now on, wherever the marked words stand. Give it to an effect. */
export function copiesClean() {
	document.addEventListener("copy", copyMarked);
	return () => document.removeEventListener("copy", copyMarked);
}
