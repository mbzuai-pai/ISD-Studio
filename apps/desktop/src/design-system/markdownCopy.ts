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
 * An address in the words of a link. A name with a dot alone is one where it can hardly be anything else: "umap.py" and "README.md"
 * are files, though there are places with these names.
 */
const NAMES_A_PLACE =
	/(?:\bhttps?:\/\/(?:[^\s/?#@]*@)?|\bwww\.)([\p{L}\p{N}.-]*[\p{L}\p{N}])|(?<![\p{L}\p{N}./_-])((?:[\p{L}\p{N}-]+\.)+(?:com|org|net|edu|gov|int|info|eu|uk|de|fr|ch|cn|jp|co|us|ca|au|nl|kr|io|ai|app|dev))(?![\p{L}\p{N}_]|\.[\p{L}\p{N}])/iu;
/** As an address has it: "münchen.de" is written "xn--mnchen-3ya.de" there. */
const plainHost = (host: string) => {
	const url = `http://${host.replace(/^.*@/, "")}`;
	const { hostname } = URL.canParse(url) ? new URL(url) : { hostname: host };
	return hostname.toLowerCase().replace(/^www\./, "");
};
/** "scipy.io" is a module and "figure1.ai" a drawing, unless nothing in the address has that name. */
const isName = (says: string, to: string) =>
	/\.(?:io|ai|app|dev)$/i.test(says) &&
	new RegExp(`(?<![a-z\\d-])${says.split(".").at(-2)}(?![a-z\\d-])`, "i").test(
		to,
	);
/** One is the other, or a part of it: "rcsb.org" for a link that leads to files.rcsb.org is no other place. */
const isPartOf = (one: string, other: string) =>
	`.${one}`.endsWith(`.${other}`) || `.${other}`.endsWith(`.${one}`);

/** Where an address leads, and the place that its words name instead, if they do. */
export function leadsTo(to: string, words: string) {
	const url =
		/^(?:https?|ftp):\/\//i.test(to) && URL.canParse(to) ? new URL(to) : null;
	/** Of a page, or of who gets a mail; and of an address without its "https://", which reads as a file. */
	const place =
		url?.host ||
		/^mailto:[^@?]*@([^?]+)/i.exec(to)?.[1] ||
		/^[^\s/:]+\.[^\s/:]+(?=\/|$)/.exec(to)?.[0];
	const [, first, second] = NAMES_A_PLACE.exec(words) ?? [];
	const says = first ?? second;
	return {
		host: url?.host || undefined,
		says:
			says &&
			!(place && isPartOf(plainHost(place), plainHost(says))) &&
			!isName(says, to)
				? says
				: undefined,
	};
}

const SIGNS: Record<string, string> = {
	"&": "&amp;",
	"<": "&lt;",
	">": "&gt;",
	'"': "&quot;",
};
const plain = (text: string) => text.replace(/[&<>"]/g, (sign) => SIGNS[sign]);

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
				: wordsOf(one.of) === one.to
					? words
					: `${words} (${plain(one.to)})`;
		}
	}
}

const safe = (words: readonly Inline[]): readonly Inline[] => {
	const said = wordsOf(words).trim();
	return noFormula(said) === said
		? words
		: [{ kind: "text", text: "'" }, ...words];
};
const cell = (tag: "th" | "td", align: Align, words: readonly Inline[]) =>
	`<${tag} style="padding:4px 12px 4px 0;text-align:${align ?? "left"};vertical-align:top">${inline(safe(words))}</${tag}>`;

export type TableBlock = Extract<Block, { kind: "table" }>;
type Cells = Pick<TableBlock, "align" | "head" | "rows">;
export const tableAsHtml = ({ align, head, rows }: Cells) => {
	const row = (tag: "th" | "td", all: readonly Inline[][]) =>
		`<tr>${all.map((words, at) => cell(tag, align[at], words)).join("")}</tr>`;
	return `<table style="border-collapse:collapse"><thead>${row("th", head)}</thead><tbody>${rows.map((one) => row("td", one)).join("")}</tbody></table>`;
};
/** "=WEBSERVICE(…)" would be worked out where it is pasted, and the agent may have it from anywhere. "-1.5" and "@smith" are none. */
const noFormula = (words: string) =>
	/^(?:=\s*\S|[@+-]+\s*[\p{L}_][^\s(]*\()/u.test(words) ? `'${words}` : words;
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
					const box = done === undefined ? "" : done ? "☑ " : "☐ ";
					return `<li>${box}${asHtml(of, !block.loose)}</li>`;
				})
				.join("");
			return block.start === undefined
				? `<ul>${items}</ul>`
				: `<ol start="${block.start}">${items}</ol>`;
		}
	}
}
