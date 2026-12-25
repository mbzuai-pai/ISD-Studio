// Words that come from an agent or its runtime: a command, a path, a reason (docs/design/workspace-interaction.md, section 4,
// "The agent's words"). Some characters are not seen and change what is: they turn the order of the letters round, end a line where
// none ends, or are not there for the eye at all. In what a person decides on such a character is drawn as a mark with its number,
// and the browser never gets to obey it.
import { type CSSProperties, Fragment } from "react";

/**
 * Control characters, and everything Unicode says has no look of its own: the marks that set the direction, spaces of no width,
 * the soft hyphen, tags, fillers, selectors. Line and paragraph separators end a line in some places and not in others.
 */
const HIDDEN = /[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2028\u2029]/u;
const PICTURE = /\p{Extended_Pictographic}$/u;
/** What a tab and the end of a line do is seen. */
const SEEN = new Set(["\n", "\t"]);

const nameOf = (character: string) =>
	`U+${(character.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}`;

type Piece = { at: number; text: string; hidden: boolean };

function pieces(text: string): Piece[] {
	const all: Piece[] = [];
	let at = 0;
	for (const character of text.replace(/\r\n/g, "\n")) {
		const last = all.at(-1);
		const hidden =
			HIDDEN.test(character) &&
			!SEEN.has(character) &&
			// The selector that makes a sign a picture belongs to the sign before it.
			!(character === "\ufe0f" && last && PICTURE.test(last.text));
		if (last && !hidden && !last.hidden) last.text += character;
		else all.push({ at, text: character, hidden });
		at += character.length;
	}
	return all;
}

/** The same for a name, a tooltip or an announcement: "U+202E" stands where the character was. */
export const agentWords = (text: string) =>
	pieces(text)
		.map((piece) => (piece.hidden ? nameOf(piece.text) : piece.text))
		.join("");

/** The first line of a command, for a place that has one line: "python analysis/embed.py …" where more follows. */
export function firstLine(command: string) {
	const [first, ...rest] = agentWords(command.trim()).split("\n");
	return rest.length > 0 ? `${first.replace(/\s*\\?$/, "")} …` : first;
}

/** How many characters of it are not seen, each of which `AgentText` draws in a frame. */
export const hiddenIn = (text: string) =>
	pieces(text).filter((piece) => piece.hidden).length;

/** In one paragraph: whoever writes the text does not decide where a line of the card begins. */
export const inOneParagraph = (text: string) =>
	text.replace(/\s*[\r\n\v\f\u0085\u2028\u2029]\s*/g, " ").trim();

/** `firstLine` where it can be drawn: the same words, with the marks. */
export function AgentLine({ children }: { children: string }) {
	const [first, ...rest] = children.trim().replace(/\r\n/g, "\n").split("\n");
	return rest.length > 0 ? (
		<>
			<AgentText>{first.replace(/\s*\\?$/, "")}</AgentText> …
		</>
	) : (
		<AgentText>{first}</AgentText>
	);
}

/** How far in a line of code goes on where it has to break, in characters: two more than it begins with, and never most of a line. */
export const hang = (line: string) => {
	const [spaces] = /^\s*/.exec(line) ?? [""];
	return { "--in": `${Math.min(12, spaces.length) + 2}ch` } as CSSProperties;
};
/** The look of such a line. */
export const HANGS = "block pl-(--in) -indent-(--in)";

/** A command, line by line. The rest of a line that breaks stands further in: it cannot pass for the next one. */
export function AgentCommand({ children }: { children: string }) {
	const all = children.replace(/\r\n/g, "\n").split("\n");
	return all.map((line, at) => (
		// biome-ignore lint/suspicious/noArrayIndexKey: the lines of a command never change
		<span key={at} className={HANGS} style={hang(line)}>
			{/* The end of a line stays in the text: without it a line with nothing on it would have no height. */}
			<AgentText>{at < all.length - 1 ? `${line}\n` : line}</AgentText>
		</span>
	));
}

/** The text with a mark for every character that is not seen. */
export function AgentText({ children }: { children: string }) {
	return (
		<>
			{pieces(children).map(({ at, text, hidden }) =>
				hidden ? (
					<span
						key={at}
						data-slot="hidden-character"
						title={`A character that is not seen, ${nameOf(text)}`}
						// Its smaller letters do not make the line that it stands in any higher: the lines of a command are counted.
						className="mx-px rounded-xs px-0.5 font-mono text-[0.9em] leading-none shadow-[inset_0_0_0_1px_var(--outline)] forced-colors:border"
					>
						{nameOf(text)}
					</span>
				) : (
					<Fragment key={at}>{text}</Fragment>
				),
			)}
		</>
	);
}
