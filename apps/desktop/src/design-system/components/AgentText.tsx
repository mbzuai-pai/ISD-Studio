// Words that come from an agent or its runtime: a command, a path, a reason (docs/design/workspace-interaction.md, section 4,
// "The agent's words"). Some characters are not seen and change what is: they turn the order of the letters round, end a line where
// none ends, or are not there for the eye at all. In what a person decides on such a character is drawn as a mark with its number,
// and the browser never gets to obey it. In a command that goes for a space too that is not the ordinary one: a shell does not part
// words at it. In prose it is a space, and stays one.
//
// Studio hides what looks like a key or a password before it shows a command, and leaves a sign in its place, which has the same
// frame: whoever decides on the command has to see that there may be more to it than they can read. An agent can write the sign
// itself, and to a shell it means something ("<secret>" reads a file and writes one). So it is shown as it is written, and whose
// it is is said only where the bridge knows it (`agent_signs`).
import {
	type CSSProperties,
	createContext,
	Fragment,
	useContext,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { cn } from "@/lib/utils";

/**
 * Control characters, and everything Unicode says has no look of its own: the marks that set the direction, spaces of no width,
 * the soft hyphen, tags, fillers, selectors. Line and paragraph separators end a line in some places and not in others. The blank
 * of braille and the place of an object that is not there have a look, and it is nothing.
 */
const HIDDEN =
	/[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2028\u2029\u2800\ufffc]/u;
/** Looks like the space between two words, and is none: of no break, of another width. */
const LIKE_A_SPACE = /(?! )\p{Zs}/u;
const PICTURE = /\p{Extended_Pictographic}$/u;
/** What a tab and the end of a line do is seen. */
const SEEN = new Set(["\n", "\t"]);

/** The sign that the bridge leaves in the place of a part that it hid (`REMOVED` in `isd_agent_bridge/redact.py`). */
const SIGN = "<secret>";

const nameOf = (character: string) =>
	`U+${(character.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}`;

type Piece = { at: number; text: string; hidden: boolean };

function pieces(text: string, prose = false): Piece[] {
	const all: Piece[] = [];
	let at = 0;
	for (const character of text.replace(/\r\n/g, "\n")) {
		const last = all.at(-1);
		const hidden =
			(HIDDEN.test(character) || (!prose && LIKE_A_SPACE.test(character))) &&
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

/** Without the ordinary room before and after it. Any other is a part of the command, and is marked. */
const trimmed = (command: string) =>
	command.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, "");
/** A line that another follows, without the sign that says so. */
const begun = (line: string) => line.replace(/[ \t]*\\?$/, "");

/** The first line of a command, for a place that has one line: "python analysis/embed.py …" where more follows. */
export function firstLine(command: string) {
	const [first, ...rest] = agentWords(trimmed(command)).split("\n");
	return rest.length > 0 ? `${begun(first)} …` : first;
}

/** How many characters of it are not seen, each of which `AgentText` draws in a frame: `prose` as there. */
export const hiddenIn = (text: string, prose = false) =>
	pieces(text, prose).filter((piece) => piece.hidden).length;

/** Whether the sign of a hidden part is in it, which `AgentText` draws in a frame. */
export const mayHideAPart = (text: string) => text.includes(SIGN);

/** Who wrote the signs in what is shown: Studio, in place of what it hid, or the agent itself. */
export type SignsBy = "studio" | "agent";

/**
 * Whose the signs are in all of these texts together: `own` is how many the bridge counted in that text before it hid anything.
 * Undefined where that is not known of one of them, or where they are not all by the same: then a part may be hidden. A count that
 * is not the number of signs in sight is no proof of anything either.
 */
export function signsBy(
	texts: readonly { shown: string; own?: number | null }[],
): SignsBy | undefined {
	const by = texts.flatMap(({ shown, own }): (SignsBy | undefined)[] => {
		const signs = shown.split(SIGN).length - 1;
		if (signs === 0) return [];
		return [own === 0 ? "studio" : own === signs ? "agent" : undefined];
	});
	return by.every((one) => one === by[0]) ? by[0] : undefined;
}

/** What would be allowed, and how many of the `<secret>`s in each text the agent wrote itself (`RequestCard`). */
type Allowed = {
	says?: string;
	subject?: string;
	subjectName?: string;
	changes?: readonly { path: string; difference?: string }[];
	facts: readonly {
		lead?: string;
		value: string;
		full?: string;
		agentSigns?: number | null;
	}[];
	agentSigns?: { subject?: number | null; changes?: number | null };
};

/**
 * The signs in what a request would allow, as it is shown: whether there is one, whose they are, and what they stand in: a command,
 * where a shell acts on them, or anything else. Of the other words on a card (its title, a reason, what the person said before) this
 * knows nothing, and what is said of the signs (`signsSay`) names what it is about.
 */
export function signsOfRequest({
	says = "",
	subject: given = "",
	subjectName = "Command",
	changes = [],
	facts,
	agentSigns = {},
}: Allowed) {
	const subject = says ? `${says}\n${given}` : given;
	const rest = [
		{
			shown: changes
				.map(({ path, difference = "" }) => `${path}\n${difference}`)
				.join("\n"),
			own: agentSigns.changes,
		},
		// An empty `full` is none: the card shows `value` then.
		...facts.map(({ lead = "", value, full, agentSigns: own }) => ({
			shown: `${lead} ${full || value}`,
			own,
		})),
	];
	const has = ({ shown }: { shown: string }) => mayHideAPart(shown);
	const inCommand = subjectName === "Command" && mayHideAPart(subject);
	return {
		any: mayHideAPart(subject) || rest.some(has),
		by: signsBy([{ shown: subject, own: agentSigns.subject }, ...rest]),
		inCommand,
		/** They stand in the command and nowhere else. */
		only: inCommand && !rest.some(has),
	};
}

/** What the signs in a request mean for whoever decides on it, and `past` for whoever reads what they decided. */
export const signsSay = (
	{ by, inCommand, only }: Omit<ReturnType<typeof signsOfRequest>, "any">,
	past = false,
) => {
	const like = "what looks like a key or password";
	if (by === "agent")
		return `${
			only
				? `The agent wrote the word <secret> in this command itself: Studio hid no part of the command.`
				: `The agent wrote the word <secret> itself in what ${past ? "was asked for" : "you would allow"}: Studio hid no part of that.`
		}${inCommand ? " A shell can read the file “secret” here and overwrite the file whose name follows." : ""}`;
	const where = "Where it says <secret>, Studio";
	if (by === "studio")
		return past
			? `${where} hid ${like}.`
			: `${where} hides ${like}. You do not see all of what you allow.`;
	return `${where} may ${past ? "have hidden" : "be hiding"} ${like}, or the agent wrote that word itself.${past ? "" : " You may not see all of what you allow."}`;
};

/** For the texts below it: worked out from the very texts that are shown (`signsBy`), and never handed on from another place. */
export const WhoseSigns = createContext<SignsBy | undefined>(undefined);

/** In one paragraph: whoever writes the text does not decide where a line of the card begins. */
export const inOneParagraph = (text: string) =>
	text.replace(/\s*[\r\n\v\f\u0085\u2028\u2029]\s*/g, " ").trim();

/** `firstLine` where it can be drawn: the same words, with the marks. */
export function AgentLine({ children }: { children: string }) {
	const [first, ...rest] = trimmed(children).replace(/\r\n/g, "\n").split("\n");
	return rest.length > 0 ? (
		<>
			<AgentText>{begun(first)}</AgentText> …
		</>
	) : (
		<AgentText>{first}</AgentText>
	);
}

/** How far in a line of code goes on where it has to break, in characters: two more than it begins with, and never most of a line. */
export const hang = (line: string) => {
	const [spaces] = /^[ \t]*/.exec(line) ?? [""];
	return { "--in": `${Math.min(12, spaces.length) + 2}ch` } as CSSProperties;
};
/** The look of such a line. */
export const HANGS = "block pl-(--in) -indent-(--in)";

/** A command, line by line. The rest of a line that breaks stands further in: it cannot pass for the next one. */
export function AgentCommand({
	headed = false,
	children,
}: {
	/** Its first line names what the others belong to. */
	headed?: boolean;
	children: string;
}) {
	const all = children.replace(/\r\n/g, "\n").split("\n");
	return all.map((line, at) => (
		<span
			// biome-ignore lint/suspicious/noArrayIndexKey: the lines of a command never change
			key={at}
			className={cn(HANGS, headed && at === 0 && "font-medium")}
			style={hang(line)}
		>
			{/* The end of a line stays in the text: without it a line with nothing on it would have no height. */}
			<AgentText>{at < all.length - 1 ? `${line}\n` : line}</AgentText>
		</span>
	));
}

/** What stands in the text and is no part of it. Its smaller letters do not make its line any higher: the lines of a command are counted. */
const FRAME =
	"mx-px rounded-xs px-0.5 font-mono text-[0.9em] leading-none shadow-[inset_0_0_0_1px_var(--outline)] forced-colors:border";

/**
 * Words that more are written to while they are read. React would set the whole text again with each of them, and whatever a person
 * has marked in it would be marked no more: here only what is new is put in.
 */
function Growing({ children }: { children: string }) {
	const at = useRef<HTMLSpanElement>(null);
	const [first] = useState(children);
	useLayoutEffect(() => {
		const el = at.current;
		if (!el) return;
		const text = el.firstChild as Text | null;
		if (!text) {
			el.textContent = children;
			return;
		}
		const was = text.data;
		if (was === children) return;
		let same = 0;
		while (same < was.length && was[same] === children[same]) same++;
		text.replaceData(same, was.length - same, children.slice(same));
	}, [children]);
	return <span ref={at}>{first}</span>;
}

/** The text with a mark for every character that is not seen, or that passes for a space, and round the sign of a hidden part. */
export function AgentText({
	prose = false,
	grows = false,
	children,
}: {
	/** Sentences, or what a command printed: nothing in it is run, and every space is one. */
	prose?: boolean;
	/** It is shown while it is written. */
	grows?: boolean;
	children: string;
}) {
	const by = useContext(WhoseSigns);
	// What the agent wrote itself is a part of the text like any other.
	const [first, ...rest] =
		prose || by === "agent" ? [children] : children.split(SIGN);
	const marked = (words: string) =>
		pieces(words, prose).map(({ at, text, hidden }) =>
			hidden ? (
				<span
					key={at}
					data-slot="hidden-character"
					title={`A character that is not seen, ${nameOf(text)}`}
					className={FRAME}
				>
					{nameOf(text)}
				</span>
			) : grows ? (
				<Growing key={at}>{text}</Growing>
			) : (
				<Fragment key={at}>{text}</Fragment>
			),
		);
	return (
		<>
			{marked(first)}
			{rest.map((words, at) => (
				// biome-ignore lint/suspicious/noArrayIndexKey: the parts of a text never change
				<Fragment key={at}>
					<span
						data-slot="hidden-part"
						title={
							by === "studio"
								? "Studio wrote this in place of what looks like a key or password."
								: "Studio writes this in place of what looks like a key or password. The agent can write it too."
						}
						className={cn(FRAME, "whitespace-nowrap")}
					>
						{SIGN}
					</span>
					{marked(words)}
				</Fragment>
			))}
		</>
	);
}
