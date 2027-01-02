// The agent's words, to take along (docs/design/workspace-interaction.md, section 3, "Prose"). A letter takes them formatted, as
// they are read here; an editor and a table of numbers take them plain. What is pasted is made of the words that `markdown.ts` has
// read, and of nothing else: HTML that an agent writes is text there too, and a picture is a link that names it.
import { ALERTS, type Align, type Block, type Inline } from "./markdown";
import { CLOSERS } from "./markdownKept";

/** To the clipboard: whatever takes the words chooses the form that it can show. */
export async function copyWords(text: string, html?: string) {
	if (html && typeof ClipboardItem !== "undefined")
		try {
			const as = (type: string, what: string) => new Blob([what], { type });
			await navigator.clipboard.write([
				new ClipboardItem({
					"text/plain": as("text/plain", text),
					"text/html": as("text/html", html),
				}),
			]);
			return;
		} catch {
			// The words alone, then.
		}
	await navigator.clipboard.writeText(text);
}

/** A formula, a comment or the sign of a note as it was written: of a formula nothing is typeset, and these are its words. */
function sourceOf(
	one:
		| Extract<Inline, { kind: "math" | "comment" | "note" }>
		| Extract<Block, { kind: "math" }>,
	apart = "",
) {
	if (one.kind === "comment") return `<!--${one.text}-->`;
	return one.kind === "note"
		? `[^${one.name}]`
		: `${one.sign}${apart}${one.text}${apart}${CLOSERS[one.sign]}`;
}

/** Only such a name is surely that of a note: "[^ACGU]" is a pattern. */
export const isNumber = (name: string) => /^\d+$/.test(name);

/** The words alone, as they are read. */
export const wordsOf = (all: readonly Inline[]): string =>
	all
		.map((one) => {
			switch (one.kind) {
				case "text":
				case "code":
					return one.text;
				case "math":
				case "comment":
				case "note":
					return sourceOf(one);
				case "break":
					return " ";
				default:
					return wordsOf(one.of);
			}
		})
		.join("");

/**
 * An address in the words of a link: with "https://" or another scheme, with "www.", or a name with an ending that hardly anything
 * else has. "umap.py" and "README.md" are files, though there are places with these names.
 */
const NAMES_A_PLACE =
	/(?:\b[a-z][a-z\d+.-]{0,15}:\/\/(?:[^\s/?#@]*@)?|\bwww\.)([\p{L}\p{N}.-]*[\p{L}\p{N}])|(?<![\p{L}\p{N}./_-])((?:[\p{L}\p{N}-]+\.)+(?:com|org|net|edu|gov|int|info|biz|eu|uk|de|fr|ch|cn|jp|co|us|ca|au|nl|kr|io|ai|app|dev|at|be|br|cz|dk|es|fi|gr|hk|ie|il|ly|no|nz|pt|ru|se|sg|tv|tw|ua|za|xyz|bio|science|cloud|site|online|(?:ac|co|com|edu|gob|go|gov|gv|ne|net|or|org)\.[a-z]{2}))(?![\p{L}\p{N}_]|\.[\p{L}\p{N}])/giu;
/** As an address has it: "münchen.de" is written "xn--mnchen-3ya.de" there. */
const plainHost = (host: string) => {
	const url = `http://${host.replace(/^.*@/, "")}`;
	const { hostname } = URL.canParse(url) ? new URL(url) : { hostname: host };
	return hostname.toLowerCase().replace(/^www\./, "");
};
/** One is the other, or a part of it: "rcsb.org" for a link that leads to files.rcsb.org is no other place. */
const isPartOf = (one: string, other: string) =>
	`.${one}`.endsWith(`.${other}`) || `.${other}`.endsWith(`.${one}`);
/** Everyone who would get such a mail: also those after a comma, and those who get a copy. */
const whoGets = (mail: string) => {
	const [to, more = ""] = mail.slice("mailto:".length).split("?");
	const copies = [...new URLSearchParams(more)].flatMap(([name, value]) =>
		/^(?:to|cc|bcc)$/i.test(name) ? [value] : [],
	);
	return [to, ...copies]
		.join(",")
		.replace(/%2c/gi, ",")
		.replace(/%40/g, "@")
		.split(/[,;]/)
		.filter((one) => one.trim());
};

/** A thing of the workspace: outside Studio its address leads nowhere, and says nothing to anyone. */
export const isOurs = (to: string) => /^isd:/i.test(to);
/** The file of the project that such an address names, as a person writes it: "data/stems.csv". */
export function fileOf(to: string) {
	const path = /^isd:(?:\/\/[^/]*\/)?file\/([^?#]+)/i.exec(to)?.[1];
	try {
		return path && decodeURIComponent(path);
	} catch {
		// "GC_50%.csv", as an agent may write it.
		return path;
	}
}

/** Where an address leads, and the place that its words name instead, if they do. */
export function leadsTo(to: string, words: string) {
	const url =
		/^(?:https?|ftp):\/\//i.test(to) && URL.canParse(to) ? new URL(to) : null;
	/** Pages, or who gets a mail; or an address without its "https://", which reads as a file. */
	const places = url
		? [url.host]
		: /^mailto:/i.test(to)
			? whoGets(to)
			: (/^[^\s/:]+\.[^\s/:]+(?=\/|$)/.exec(to) ?? []);
	const named = [...seen(words).matchAll(NAMES_A_PLACE)].map(
		([, first, second]) => first ?? second,
	);
	/** "notes.org" and "run.de" can be files, and are where the path ends in them. */
	const file =
		url || /^[a-z][a-z\d+.-]*:/i.test(to) || namesAPlace(places[0])
			? undefined
			: to.replace(/[?#].*$/, "").replace(/^.*\//, "");
	return {
		host: url?.host || undefined,
		says: named.find(
			(name) =>
				name !== file &&
				!(
					places.length > 0 &&
					places.every((place) => isPartOf(plainHost(place), plainHost(name)))
				),
		),
	};
}
const namesAPlace = (name = "") => name.search(NAMES_A_PLACE) === 0;

/**
 * Without the characters that nobody sees, some of which turn the letters after them round. The window marks each of them
 * (`AgentText`); a letter would not, and "rcsb.org" with one in it is no name of a place to a program.
 */
export const seen = (text: string) =>
	text.replace(/[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, (sign) =>
		JOINS.test(sign) ? sign : "",
	);
/** The ends of lines and tabs are seen. The others make one picture of two, or one letter of a Persian or an Indian word. */
const JOINS = /\n|\t|\u200c|\u200d|\ufe0f/;

const RAISED = "⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁻⁼⁽⁾ⁿⁱ";
const LOWERED = "₀₁₂₃₄₅₆₇₈₉₊₋₋₌₍₎";
/**
 * What is raised or lowered, for a place that has letters alone: "10⁶" would be 106 there, and "x^k" two names. `before` is the letter
 * behind which it stands: an error of 1.3, lowered behind a 71, would be 711.3 there.
 */
export function inLine(kind: "sub" | "sup", words: string, before = "") {
	const signs = kind === "sup" ? RAISED : LOWERED;
	const at = [...words].map((sign) => "0123456789+-−=()ni".indexOf(sign));
	if (at.every((i) => i >= 0 && i < signs.length))
		return at.map((i) => signs[i]).join("");
	// "MgCl2" and "Kd" are read without it, and so are "4th" and "**".
	const isSaid = /^(?:st|nd|rd|th|e|er|TM|®|[*†‡§]+)$/i.test(words);
	if (kind === "sub" && /\d/.test(before) && /^[\d.,]/.test(words))
		return `_(${words})`;
	if (kind === "sub" || isSaid || !words) return words;
	return words.length > 1 ? `^(${words})` : `^${words}`;
}
/** The words as `wordsOf` gives them, where none of them can be raised or lowered. */
const linesOf = (all: readonly Inline[]): string => {
	let last = "";
	return all
		.map((one) => {
			const words =
				"of" in one
					? one.kind === "sub" || one.kind === "sup"
						? inLine(one.kind, linesOf(one.of), last)
						: linesOf(one.of)
					: wordsOf([one]);
			last = words.at(-1) ?? last;
			return words;
		})
		.join("");
};

const SIGNS: Record<string, string> = {
	"&": "&amp;",
	"<": "&lt;",
	">": "&gt;",
	'"': "&quot;",
};
const plain = (text: string) =>
	seen(text).replace(/[&<>"]/g, (sign) => SIGNS[sign]);

/** What is pasted has no comment in it. */
const withoutComments = (all: readonly Inline[]): Inline[] =>
	all.flatMap((one): Inline[] =>
		one.kind === "comment"
			? []
			: "of" in one
				? [{ ...one, of: withoutComments(one.of) }]
				: [one],
	);
const inline = (all: readonly Inline[]): string => all.map(part).join("");
function part(one: Inline): string {
	switch (one.kind) {
		case "text":
			return plain(one.text);
		case "code":
			return `<code>${plain(one.text)}</code>`;
		case "math":
			return `<code>${plain(sourceOf(one))}</code>`;
		// Where it is pasted nobody has asked what the agent was told.
		case "comment":
			return "";
		case "note":
			return isNumber(one.name)
				? `<sup>${one.name}</sup>`
				: plain(sourceOf(one));
		case "break":
			return "<br>";
		case "strong":
		case "em":
		case "del":
		case "sub":
		case "sup":
		case "u":
		case "mark":
			return `<${one.kind}>${inline(one.of)}</${one.kind}>`;
		case "link": {
			const words = `${one.picture ? "Picture: " : ""}${inline(one.of)}`;
			const said = wordsOf(withoutComments(one.of));
			const { says } = leadsTo(one.to, said);
			// Where it is pasted nothing warns of words that name another place, and a path leads nowhere: the words say it there.
			return /^(?:https?|mailto):/i.test(one.to) && !says
				? `<a href="${plain(one.to)}">${words}</a>`
				: // A heading of the same document is there, and its name leads nowhere else.
					said === one.to || isOurs(one.to) || one.to.startsWith("#")
					? words
					: `${words} (${plain(one.to)})`;
		}
	}
}

/** Each line of a cell can be a cell of its own where it is pasted: none of them is to be worked out there. */
const safe = (words: readonly Inline[]): readonly Inline[] => {
	/** Of what is pasted: a comment is not, and a note is its name there. */
	const lines = (all: readonly Inline[]): string =>
		all
			.map((one) => {
				switch (one.kind) {
					case "text":
					case "code":
						return one.text.replace(/\n/g, " ");
					case "math":
						return sourceOf(one).replace(/\n/g, " ");
					case "comment":
						return "";
					case "note":
						return one.name;
					case "break":
						return "\n";
					default:
						return lines(one.of);
				}
			})
			.join("");
	const guards = lines(words)
		.split("\n")
		.map((line): Inline[] =>
			isFormula(line) ? [{ kind: "text", text: "'" }] : [],
		);
	let at = 0;
	const guarded = (all: readonly Inline[]): Inline[] =>
		all.flatMap((one): Inline[] =>
			one.kind === "break"
				? [one, ...guards[++at]]
				: "of" in one
					? [{ ...one, of: guarded(one.of) }]
					: [one],
		);
	return [...guards[0], ...guarded(words)];
};
const cell = (tag: "th" | "td", align: Align, words: readonly Inline[]) => {
	const said = seen(linesOf(words)).trim();
	const number = typed(said);
	const isNumber = number !== said && number[0] === "-";
	const style = `padding:4px 12px 4px 0;text-align:${align ?? "left"};vertical-align:top${isWord(number) ? `;${AS_WORDS}` : ""}`;
	return `<${tag} style="${style}">${isNumber ? number : inline(safe(words))}</${tag}>`;
};

export type TableBlock = Extract<Block, { kind: "table" }>;
type Cells = Pick<TableBlock, "align" | "head" | "rows">;
/** Whether any column has a name: a table of HTML can be without a row of them, and none is drawn or copied then. */
export const isHeaded = (head: TableBlock["head"]) =>
	head.some((words) => words.length > 0);
export const tableAsHtml = ({ align, head, rows }: Cells) => {
	const row = (tag: "th" | "td", all: readonly Inline[][]) => {
		const missing = head.length - all.length;
		const rest = missing > 0 ? `<td colspan="${missing}"></td>` : "";
		return `<tr>${all.map((words, at) => cell(tag, align[at], words)).join("")}${rest}</tr>`;
	};
	const names = isHeaded(head) ? `<thead>${row("th", head)}</thead>` : "";
	return `<table style="border-collapse:collapse">${names}<tbody>${rows.map((one) => row("td", one)).join("")}</tbody></table>`;
};
/**
 * "=WEBSERVICE(…)" would be worked out where it is pasted, and the agent may have it from anywhere. So can be what begins with "+",
 * "-" or "@", unless it is one of the things that a table of results has there and that no spreadsheet can work out: a number, with
 * its unit, its error or its interval; words; or signs alone, as of a strand or a genotype.
 */
const isFormula = (words: string) => {
	const said = seen(words).trim();
	return (
		/^[=＝]\s*\S/.test(said) ||
		(/^[-+@－＋＠]/.test(said) && !NO_FORMULA.some((one) => one.test(said)))
	);
};
const NO_FORMULA = [
	// "-", "+/-", "-/- (n = 3)"
	/^[-+/ ]+$/,
	/^[-+]\/[-+]\s*[^\s"!|(]?[^"!|(]*$/,
	/^[-+]\/[-+]\s+\([^"!|()]*\)$/,
	// "-1.5", "-1,200 %", "-1.5 (0.2)", "+2.1 [1.8, 2.4]**"
	/^[-+] ?\d[\d.,]*(?:e[-+]?\d+)?\s*%?(?:\s*[([][^()[\]"!|&]*[)\]])?\*{0,4}$/i,
	// "-1.5 ± 0.2", "+3 nt", "-7.2 kcal/mol (37 °C)"
	/^[-+] ?\d[\d.,]*%?\s*[^\s\d.,%;:'"!|&()[\]{}<>=^*/\\+#$@-](?!.*(?:["!|]|[\p{L}\p{N}_.]\())/u,
	// "- strand", "-ve", "@smith", "+Mg2+"; and not "-A1", which is a cell
	/^[-+@]+\s*(?!\$?[a-z]{1,3}\$?\d+$)[\p{L}_][\p{L}\p{N}_.]*[-+]?(?:,?\s+[\p{L}\p{N}][^"!|&(=:]*)?$/iu,
];
export const noFormula = (words: string) =>
	isFormula(words) ? `'${words}` : words;
/** A cell as somebody would type it into a spreadsheet, which takes "−0.52" with the sign of a minus for a word. */
export const typed = (words: string) =>
	/^−\d[\d.,]*(?:e[-+]?\d+)?\s*%?$/i.test(words)
		? words.replace("−", "-")
		: noFormula(words);
/**
 * "SEPT2", "3-5", "1/2" and "01" would be a day, a half and a one there, and "2310009E13" a large number. Each cell with a digit that
 * is not a number as it stands is said to be words.
 */
export const isWord = (words: string) =>
	/\d/.test(words) &&
	!/^[-+]?(?:0|[1-9]\d*|[1-9]\d{0,2}(?:,\d{3})+)?(?:\.\d+)?\s*%?$/.test(
		words,
	) &&
	!/^[-+]?\d(?:\.\d+)?e[-+]?\d+$/i.test(words);
/** As a spreadsheet takes that from a page. */
export const AS_WORDS = "mso-number-format:'\\@'";
/** With a tab between two cells, as a spreadsheet takes it. */
export const tableAsCells = ({
	head,
	rows,
}: Pick<TableBlock, "head" | "rows">) =>
	[...(isHeaded(head) ? [head] : []), ...rows]
		.map((row) =>
			row
				.map((words) => typed(linesOf(words).replace(/\s+/g, " ").trim()))
				.join("\t"),
		)
		.join("\n");

export const asHtml = (blocks: readonly Block[], tight = false): string =>
	blocks.map((block) => whole(block, tight)).join("");
/** Blocks with signs before the words of the first: in their line, also where these are a paragraph. */
const headed = (
	signs: Inline[],
	[first, ...rest]: readonly Block[],
): Block[] =>
	first?.kind === "paragraph"
		? [{ kind: "paragraph", of: [...signs, ...first.of] }, ...rest]
		: [{ kind: "paragraph", of: signs }, ...(first ? [first, ...rest] : [])];
/** `tight`: in a list without empty lines, whose words are no paragraphs. */
function whole(block: Block, tight: boolean): string {
	switch (block.kind) {
		case "paragraph":
			return tight ? inline(block.of) : `<p>${inline(block.of)}</p>`;
		case "heading": {
			// The letter has its own heading over it.
			const tag = `h${Math.min(6, block.level + 1)}`;
			return `<${tag}>${inline(block.of)}</${tag}>`;
		}
		case "rule":
			return "<hr>";
		case "quote": {
			const called = block.alert
				? `<p><strong>${ALERTS[block.alert]}</strong></p>`
				: "";
			return `<blockquote>${called}${asHtml(block.of)}</blockquote>`;
		}
		case "math":
			return `<pre><code>${plain(sourceOf(block, "\n"))}</code></pre>`;
		case "comment":
			return "";
		case "note": {
			const signs: Inline[] = [
				{ kind: "note", name: block.name },
				{ kind: "text", text: " " },
			];
			return asHtml(headed(signs, block.of));
		}
		case "code":
			return `<pre><code>${plain(block.text)}</code></pre>`;
		case "table":
			return tableAsHtml(block);
		case "list": {
			const items = block.items
				.map(({ done, number, of }) => {
					const li = number === undefined ? "<li>" : `<li value="${number}">`;
					if (done === undefined)
						return `${li}${asHtml(of, !block.loose)}</li>`;
					const box: Inline = { kind: "text", text: done ? "☑ " : "☐ " };
					return `${li}${asHtml(headed([box], of), !block.loose)}</li>`;
				})
				.join("");
			return block.start === undefined
				? `<ul>${items}</ul>`
				: `<ol start="${block.start}">${items}</ol>`;
		}
	}
}
