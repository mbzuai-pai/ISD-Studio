// The agent's words, to take along (docs/design/workspace-interaction.md, section 3, "Prose"). A letter takes them formatted, as
// they are read here; an editor and a table of numbers take them plain. What is pasted is made of the words that `markdown.ts` has
// read, and of nothing else: HTML that an agent writes is text there too, and a picture is a link that names it.
import type { Align, Block, Inline } from "./markdown";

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

/** The words alone, as they are read. */
export const wordsOf = (all: readonly Inline[]): string =>
	all
		.map((one) =>
			"text" in one ? one.text : one.kind === "break" ? " " : wordsOf(one.of),
		)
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

const SIGNS: Record<string, string> = {
	"&": "&amp;",
	"<": "&lt;",
	">": "&gt;",
	'"': "&quot;",
};
const plain = (text: string) =>
	seen(text).replace(/[&<>"]/g, (sign) => SIGNS[sign]);

const inline = (all: readonly Inline[]): string => all.map(part).join("");
function part(one: Inline): string {
	switch (one.kind) {
		case "text":
			return plain(one.text);
		case "code":
			return `<code>${plain(one.text)}</code>`;
		case "break":
			return "<br>";
		case "strong":
		case "em":
		case "del":
			return `<${one.kind}>${inline(one.of)}</${one.kind}>`;
		case "link": {
			const words = `${one.picture ? "Picture: " : ""}${inline(one.of)}`;
			const { says } = leadsTo(one.to, wordsOf(one.of));
			// Where it is pasted nothing warns of words that name another place, and a path leads nowhere: the words say it there.
			return /^(?:https?|mailto):/i.test(one.to) && !says
				? `<a href="${plain(one.to)}">${words}</a>`
				: wordsOf(one.of) === one.to || isOurs(one.to)
					? words
					: `${words} (${plain(one.to)})`;
		}
	}
}

/** Each line of a cell can be a cell of its own where it is pasted: none of them is to be worked out there. */
const safe = (words: readonly Inline[]): readonly Inline[] => {
	const lines = (all: readonly Inline[]): string =>
		all
			.map((one) =>
				"text" in one
					? one.text.replace(/\n/g, " ")
					: one.kind === "break"
						? "\n"
						: lines(one.of),
			)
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
const cell = (tag: "th" | "td", align: Align, words: readonly Inline[]) =>
	`<${tag} style="padding:4px 12px 4px 0;text-align:${align ?? "left"};vertical-align:top">${inline(safe(words))}</${tag}>`;

export type TableBlock = Extract<Block, { kind: "table" }>;
type Cells = Pick<TableBlock, "align" | "head" | "rows">;
export const tableAsHtml = ({ align, head, rows }: Cells) => {
	const row = (tag: "th" | "td", all: readonly Inline[][]) => {
		const missing = head.length - all.length;
		const rest = missing > 0 ? `<td colspan="${missing}"></td>` : "";
		return `<tr>${all.map((words, at) => cell(tag, align[at], words)).join("")}${rest}</tr>`;
	};
	return `<table style="border-collapse:collapse"><thead>${row("th", head)}</thead><tbody>${rows.map((one) => row("td", one)).join("")}</tbody></table>`;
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
/** With a tab between two cells, as a spreadsheet takes it. */
export const tableAsCells = ({
	head,
	rows,
}: Pick<TableBlock, "head" | "rows">) =>
	[head, ...rows]
		.map((row) =>
			row
				.map((words) => noFormula(wordsOf(words).replace(/\s+/g, " ").trim()))
				.join("\t"),
		)
		.join("\n");

export const asHtml = (blocks: readonly Block[], tight = false): string =>
	blocks.map((block) => whole(block, tight)).join("");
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
		case "quote":
			return `<blockquote>${asHtml(block.of)}</blockquote>`;
		case "code":
			return `<pre><code>${plain(block.text)}</code></pre>`;
		case "table":
			return tableAsHtml(block);
		case "list": {
			const items = block.items
				.map(({ done, of }) => {
					if (done === undefined) return `<li>${asHtml(of, !block.loose)}</li>`;
					const box: Inline = { kind: "text", text: done ? "☑ " : "☐ " };
					const [first, ...rest] = of;
					// In the line of its words, also where these are a paragraph.
					const all: Block[] =
						first?.kind === "paragraph"
							? [{ kind: "paragraph", of: [box, ...first.of] }, ...rest]
							: [{ kind: "paragraph", of: [box] }, ...of];
					return `<li>${asHtml(all, !block.loose)}</li>`;
				})
				.join("");
			return block.start === undefined
				? `<ul>${items}</ul>`
				: `<ol start="${block.start}">${items}</ol>`;
		}
	}
}
