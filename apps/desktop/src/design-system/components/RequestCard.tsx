// A request that waits for the person's decision (docs/design/workspace-interaction.md, section 4). The card floats on the panel
// between the turns and the composer and says who asks, the exact command or change, what it needs beyond the session's limits,
// where it runs, and the agent's reason as the agent's words. Its four answers are ordinary buttons of one size: none is the
// primary one, none has focus when the card comes, and Escape answers nothing.
//
// It shows what the host gives it. It keeps five rules of its own, because each closes a way to answer by accident or unseen: the
// heading takes focus and does nothing on Enter; an answer counts only from a second after the answers came into view, by when
// its press began, and not where the press was for the request before (`answerGuard.ts`); nothing is allowed while a line of the command has never been shown (`LongText.tsx`);
// a reason for a denial is asked for in the place of the answers; and characters that hide or turn round what is written are
// drawn and not obeyed (`AgentText.tsx`), and a line of Studio's says so, as it does where Studio hid a part. What gives way in a low panel is decided by the panel
// (`Conversation.tsx`): the answers never do.
//
// Between what is asked and the answers there is one place for words, two rows high in every window, and empty until there is
// something to say. What the answer under the pointer does, and why a press did not count, stand there and nowhere else, so that
// none of them moves an answer.
import {
	ArrowDown,
	ChevronLeft,
	ChevronRight,
	Info,
	TriangleAlert,
} from "lucide-react";
import {
	Fragment,
	type RefObject,
	useCallback,
	useContext,
	useEffect,
	useId,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { flushSync } from "react-dom";
import { growingButton } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { byPointer } from "../navigation-key";
import {
	AgentCommand,
	AgentText,
	HANGS,
	hang,
	hiddenIn,
	inOneParagraph,
	signsOfRequest,
	signsSay,
	WhoseSigns,
} from "./AgentText";
import {
	comesAfterAnAnswer,
	lastAnswerTo,
	type NoAnswer,
	useAnswerGuard,
} from "./answerGuard";
import {
	AskedText,
	type CommandHandle,
	CommandText,
	ReasonText,
	small,
} from "./LongText";
import { closeOpenPeek } from "./PeekCard";
import {
	AIR,
	FOOT_ROW,
	footOf,
	goesOnBelow,
	inCommandsRow,
	PanelFit,
} from "./panelFit";

export type RequestAnswer = "once" | "session" | "deny" | "stop";

/** The answers in their one order, the words for them, and what each does to the turn. */
const ANSWERS: readonly {
	answer: RequestAnswer;
	label: string;
	does?: string;
}[] = [
	{
		answer: "once",
		label: "Allow once",
		does: "The agent does this once and goes on.",
	},
	// What it does is what it covers: the host says it (`scope`).
	{ answer: "session", label: "Allow for this session" },
	{
		answer: "deny",
		label: "Deny…",
		does: "The agent goes on without it. You can say why.",
	},
	{
		answer: "stop",
		label: "Deny and stop",
		does: "Stops the agent. What it did so far stays.",
	},
];
/** Where the reason goes when the turn is stopped and cannot take it. */
const REASON_GOES = {
	box: "Your reason comes back to the message box.",
	record: "Your reason stays on the record.",
} as const;

/** What is to become of a file: its path, and the difference with a sign before each line that goes or comes. */
export type FileChange = {
	path: string;
	/** What it does to the file, where that is no change of what stands in it: "new file". */
	did?: string;
	/** The file is new, or goes: `difference` is all that stands in it, and no sign in it is one of a difference. */
	whole?: "added" | "removed";
	/** Left out where the runtime did not tell it: the card says so. */
	difference?: string;
};

export type RequestCardProps = {
	/** The request's own id. With a new one the card starts anew, and with the same one too where something else is asked. */
	id: string;
	/** Who asks for what: "Codex asks to run a command". */
	title: string;
	/** It takes the place of one that was just answered: another one, or the same command once more. */
	after?: "next" | "again";
	/** Where several wait: this one's place among them, and the way to the others. */
	place?: {
		at: number;
		of: number;
		onPrevious: () => void;
		onNext: () => void;
	};
	/** What is asked for in a sentence of Studio's own, right under the title. The subject is what the agent gives with it then. */
	says?: string;
	/** The exact command, path or address, in monospace. */
	subject?: string;
	/** What the subject is, for assistive technology and in "Not allowed yet": "Command". */
	subjectName?: string;
	/** The subject is words to be read, as a question is, and no code. */
	prose?: boolean;
	/** The first line of the subject is the name of what the lines under it are for, as a tool's is over its input. */
	headed?: boolean;
	/** What it would change in files, in place of a command. */
	changes?: readonly FileChange[];
	/** "Needs", then "Runs in": what the runtime reported, and nothing that Studio guessed. `full` is the whole of a short form. */
	facts: readonly {
		name: string;
		/** What matters most of it, in Studio's words. It comes first and stands out: "to run without this session's limits." */
		lead?: string;
		value: string;
		full?: string;
		/** It is code or a command, as the subject is. */
		mono?: boolean;
		/** What a command printed: a space is a space in it, whichever it is. */
		printed?: boolean;
		/** As below, for `full`, or else for `value`. */
		agentSigns?: number | null;
		/** It is so while the request waits: the record of an answer leaves it out. */
		isNow?: boolean;
	}[];
	/**
	 * How many of the `<secret>`s in each text the agent wrote itself, as the bridge counted them before it hid anything
	 * (`agent_signs`): 0 where it wrote none, and left out where that is not known. The card compares them with what it shows.
	 */
	agentSigns?: { subject?: number | null; changes?: number | null };
	/** The agent's reason, in its own words, where the runtime gives one. */
	reason?: string;
	/** What the person said to the same command before: "You denied this at 22:58: no network today". */
	earlier?: string;
	/**
	 * What an answer is called where its usual name would say something else: "Allow for this turn" for what holds longer than once.
	 */
	labels?: Partial<Record<RequestAnswer, string>>;
	/**
	 * What an answer does here, where there is more to say than of any request, or nothing (""): "Runs this once without limits: it can change any file
	 * and use the network." It can have shorter forms. It stands over the answers while that one has the pointer or focus, and what the request needs may have
	 * scrolled out of sight.
	 */
	does?: Partial<Record<RequestAnswer, string | readonly string[]>>;
	/** What allowing it does, however long that lasts: said while nobody has come to an answer, of each that allows it. */
	allows?: readonly string[];
	/**
	 * What an answer covers that lasts longer than this once, in three or four words on the button itself: "this command, every time",
	 * "from any command". Whoever is in a hurry reads the title, the block and the buttons. `scope` says the same whole, for assistive
	 * technology too. What "Allow once" lets happen the card says.
	 */
	holds?: Partial<Record<RequestAnswer, string>>;
	/** What "Allow for this session" covers, and until when; and shorter forms of the same, for a panel in which it has over two rows. */
	scope?: readonly [string, ...string[]];
	/**
	 * An answer that this request does not take, with the line that stands in its place. Without words its place stays empty, and each
	 * of the others where it always is; with `null` it has no place either.
	 */
	without?: Partial<Record<RequestAnswer, string | null>>;
	/** The answers to a question, of which one is chosen: its name, and what the agent says of it. A press on one is the answer. */
	choices?: readonly { label: string; says?: string }[];
	/**
	 * Nobody allows or denies it: it is answered, by one of its `choices` or in the message box under the card. What stands for a denial
	 * leaves it unanswered, at once and without a reason.
	 */
	question?: boolean;
	/** `why` is the reason for a denial, if the person gave one; `choice` is the name of what they chose. */
	onAnswer: (answer: RequestAnswer, why?: string, choice?: string) => void;
	/** An answer was given, and what it was given to has not said yet that it has it. */
	going?: boolean;
	/** What became of the last answer where it did not arrive. It stands where the hand is, for the card would move if it stood below. */
	failed?: string;
	/**
	 * The reason as it is written. Only a denial takes it along. Whoever stops the turn has most likely written what they want to say
	 * next, and a turn can also end by itself meanwhile: the host keeps it, so that it is never lost.
	 */
	onReason?: (written: string) => void;
	/** Where the reason is after "Deny and stop": in the message box, if nothing stands there now, or else on the request's record. */
	reasonGoes?: keyof typeof REASON_GOES;
	className?: string;
};

export function RequestCard(props: RequestCardProps) {
	/** The way to another request that was just pressed: the card that comes gives focus back to it. */
	const way = useRef<Way | null>(null);
	/** What was written as the reason for a denial, by request: Back and the way to another request leave it there. */
	const written = useRef(new Map<string, string>());
	const { id, says, subject, changes, facts, choices } = props;
	// What has been in view, and since when the answers count, is known of this and of nothing else.
	const asked = JSON.stringify([
		id,
		says,
		subject,
		changes,
		facts.map(({ lead, value, full }) => [lead, value, full]),
		choices,
		// What it says of hidden parts is a part of what is decided on.
		signsOfRequest(props).by,
	]);
	/** The request that stood here last. */
	const before = useRef<{ id: string; asked: string } | null>(null);
	/** Focus is in the card. React does not tell when what has it is taken away. */
	const within = useRef(false);
	const whole = useRef<HTMLElement>(null);
	useLayoutEffect(() => {
		// Another request is something that the host knows of, and it leads focus on. This one only the card can tell.
		if (before.current?.id === id && before.current.asked !== asked) {
			if (within.current)
				whole.current
					?.querySelector<HTMLElement>("[data-card-heading]")
					?.focus({ preventScroll: true });
		}
		before.current = { id, asked };
	}, [id, asked]);
	return (
		<Card
			key={asked}
			way={way}
			written={written}
			within={within}
			whole={whole}
			// Not where the person has brought it themselves.
			replaces={
				before.current !== null &&
				before.current.asked !== asked &&
				way.current === null
			}
			{...props}
		/>
	);
}

type Way = "previous" | "next";

/** Why a press on an answer gave none. `n` tells one from the next with the same words. */
type Refused = { n: number } & (
	| { why: NoAnswer }
	/** Of so many lines that had never been shown so many still are not. */
	| {
			why: "unseen";
			/** Of Studio's sentence, and not of what stands under it. */
			isSaid: boolean;
			lines: number;
			left: number;
			/** Something lies over some of them, and no more can be said of those that are left. */
			covered: boolean;
			/** The next press allows it. */
			again: boolean;
	  }
);

function Card({
	id: request,
	title,
	after,
	place,
	says,
	subject,
	prose,
	headed,
	subjectName = subject === undefined ? "Change" : "Command",
	changes,
	facts,
	agentSigns,
	reason,
	earlier,
	labels = {},
	does: doesHere = {},
	allows,
	holds = {},
	scope,
	without = {},
	choices,
	question = false,
	onAnswer,
	going = false,
	failed,
	onReason,
	reasonGoes,
	way,
	written,
	within,
	whole,
	replaces,
	className,
}: RequestCardProps & {
	way: RefObject<Way | null>;
	written: RefObject<Map<string, string>>;
	within: RefObject<boolean>;
	whole: RefObject<HTMLElement | null>;
	/** It took the place of another request. */
	replaces: boolean;
}) {
	const id = useId();
	const [denying, setDenying] = useState(false);
	const [why, setWhy] = useState(() => written.current.get(request) ?? "");
	const [reasonOpen, setReasonOpen] = useState(false);
	/** The last press on an answer gave none. */
	const [refused, setRefused] = useState<Refused | null>(null);
	/** The answer that the pointer or focus went to last. When one of them goes, the other may still be on one. */
	const [on, setOn] = useState<RequestAnswer | null>(null);
	const by = useRef<{
		pointer: RequestAnswer | null;
		focus: RequestAnswer | null;
	}>({ pointer: null, focus: null });
	/** An answer was given: until the host takes the card away there is nothing to say of another press. */
	const given = useRef(false);
	/** What was said of an answer that did not arrive, once the person has gone to an answer again. */
	const [read, setRead] = useState<string>();
	const slow = useSlow(going);
	useEffect(() => {
		// It did not arrive: the next press is an answer again, or is told why it is none.
		if (!going) given.current = false;
	}, [going]);
	const field = useRef<HTMLTextAreaElement>(null);
	const denyButton = useRef<HTMLButtonElement>(null);
	const ways = {
		previous: useRef<HTMLButtonElement>(null),
		next: useRef<HTMLButtonElement>(null),
	};
	const returning = useRef(false);
	const group = useRef<HTMLDivElement>(null);
	const body = useRef<HTMLDivElement>(null);
	const { goesOn, below, unseen, inRow, toBelow } = useBelow(body);
	const command = useRef<CommandHandle>(null);
	const sentence = useRef<CommandHandle>(null);
	/** The hand can still be on the request before: as it was when this one came. */
	const [another] = useState(() => replaces || comesAfterAnAnswer(request));
	const { live, ready, refuses, again, gave, held } = useAnswerGuard(group, {
		another,
		scrolls: choices !== undefined,
		onView: () => {
			sentence.current?.view();
			command.current?.view();
			if (refused?.why !== "unseen" || !refused.left) return;
			// The person has scrolled to the end of it since.
			const { current } = refused.isSaid ? sentence : command;
			if (current?.unseen() === 0) setRefused(null);
		},
	});
	/** From its beginning again, where the person has not just been. What has been shown of the command stays shown. */
	const toStart = useCallback(() => {
		command.current?.toStart();
		if (body.current) body.current.scrollTop = 0;
	}, []);
	useComesBack(body, toStart);
	const refit = useContext(PanelFit);
	const { previous, next } = ways;
	useLayoutEffect(() => {
		if (way.current) ({ previous, next })[way.current].current?.focus();
		else closeOpenPeek();
		way.current = null;
	}, [way, previous, next]);
	useLayoutEffect(() => {
		if (denying) field.current?.focus();
		else if (returning.current) denyButton.current?.focus();
		// The form and the answers stand in each other's place: a second press there is a press on what came.
		if (denying || returning.current) again();
		returning.current = denying;
	}, [denying, again]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: each of these changes how much room the card needs
	useLayoutEffect(refit, [denying, why, refit]);

	/** One press gives one answer: until the host has taken the card away, the others wait again. */
	const give = (what: RequestAnswer, reason?: string, choice?: string) => {
		given.current = true;
		setRefused(null);
		setRead(undefined);
		gave(request, what);
		onAnswer(what, reason, choice);
	};
	const answer = (what: RequestAnswer, choice?: string) => {
		setRefused(null);
		if (what === "deny" && !question) {
			// The answers go, and with them what was on one.
			by.current = { pointer: null, focus: null };
			setOn(null);
			return setDenying(true);
		}
		// Only what lets something happen has to have been shown whole.
		const allows = choice === undefined && what !== "stop" && what !== "deny";
		const unseenIn = ({ current }: typeof command) =>
			allows ? (current?.unseen() ?? 0) : 0;
		const isSaid = unseenIn(sentence) > 0;
		const part = isSaid ? sentence : command;
		const lines = unseenIn(part);
		// Each line of a command can do harm. A difference can be thousands of lines long, and of that it is enough to be told once.
		if (lines === 0 || (changes && !isSaid && refused?.why === "unseen"))
			return give(what, undefined, choice);
		// What was never shown is shown now, and nothing is allowed by this press. An open reason gives its room back first.
		flushSync(() => setReasonOpen(false));
		bringIn(
			body.current,
			body.current?.querySelector(
				`[data-slot=${isSaid ? "request-says" : "request-command"}]`,
			),
		);
		const { left, covered } = part.current?.showRest() ?? {
			left: 0,
			covered: false,
		};
		setRefused({
			n: numbered(refused),
			why: "unseen",
			isSaid,
			lines,
			left,
			covered,
			again: changes !== undefined,
		});
		again();
	};
	const none = (why: NoAnswer) => {
		if (!given.current) setRefused((was) => ({ n: numbered(was), why }));
	};
	/** A press on an answer: it is given, or the person is told why not. While one is on its way that is said, and no other counts. */
	const pressed = (what: () => void) => () => {
		if (going) return;
		const why = refuses();
		if (why) none(why);
		else what();
	};
	const deny = () => give("deny", why.trim() || undefined);
	const button = cn(
		growingButton(),
		"min-h-[34px] flex-col gap-0 whitespace-normal px-2 py-[3px] text-center",
		// Where height is short what an answer holds stands beside its name, or only under the answers: it takes nothing from the command.
		"low:@min-[40rem]/answers:flex-row low:@min-[40rem]/answers:gap-2",
		// Their edge tells them from the command's block and from each other: at rest it is all they have.
		"bg-transparent shadow-[inset_0_0_0_1px_var(--outline)] hover:bg-fill",
		"aria-disabled:bg-transparent aria-disabled:shadow-[inset_0_0_0_1px_var(--line-2)]",
	);
	const canGoOn = question && !("deny" in without);
	/** A question that is answered in words alone has nothing to press. */
	const waits =
		(!live && (!question || !!choices || canGoOn)) || slow || undefined;
	/** A press on an answer leaves focus where it is, and with it the form of the composer that the answers stand on. */
	const press = {
		"aria-disabled": waits,
		onMouseDown: (event: React.MouseEvent) => event.preventDefault(),
		className: button,
	};
	const goes = (which: "pointer" | "focus", to: RequestAnswer | null) => {
		by.current[which] = to;
		setOn(to ?? by.current.pointer ?? by.current.focus);
		if (!to) return;
		setRefused(null);
		if (which === "focus") setRead(failed);
	};
	/** What an answer does, and shorter forms of it. */
	const doing = (what: RequestAnswer): readonly string[] => {
		const all =
			doesHere[what] ?? ANSWERS.find(({ answer }) => answer === what)?.does;
		if (!all) return scope ?? [];
		if (typeof all !== "string") return all;
		if (what !== "stop" || !reasonGoes || !why.trim()) return [all];
		const goes = REASON_GOES[reasonGoes];
		return [`${all} ${goes}`, goes];
	};
	const does = (what: RequestAnswer) => doing(what)[0];
	/** What stands in the one place for words now, and shorter forms of it. */
	const said = denying
		? ["The agent goes on without it."]
		: on
			? doing(on)
			: undefined;
	/** Before anybody comes to an answer. Where what matters most of it is out of sight, it is first what allowing it does. */
	const once = "once" in without ? [] : doing("once");
	/** The same of both answers that allow it: said of "once" alone, the other one would pass for what has the limits. */
	const allowing = "session" in without ? once : (allows ?? once);
	const atRest =
		!unseen || once.length === 0
			? scope
			: "session" in without
				? once
				: [
						...(scope ?? []).map((one) => `${allowing[0]} ${one}`),
						// Both in few words: a bare "for this session" would not say how much that is.
						...allowing.map((one) =>
							holds.session
								? `${one} “For this session”: ${holds.session}.`
								: one,
						),
					];
	/** Each answer says it itself, to whoever is about to give it. A finger comes to none before it presses. */
	const isTouched = window.matchMedia("(hover: none)").matches;
	/** What became of a press here. That an answer did not arrive is the host's to announce: the card can have been gone meanwhile. */
	const pressSays = slow
		? "Your answer is on its way."
		: refused && refusedWords(refused, subjectName);
	// What an answer does is said again to whoever points at one.
	const refusal = pressSays ?? (on && read === failed ? undefined : failed);
	const asked =
		subject ??
		changes
			?.map(({ path, difference = "", whole }) =>
				[path, ...linesIn(difference, whole)].join("\n"),
			)
			.join("\n") ??
		"";
	const untold =
		changes?.filter(({ difference }) => difference === undefined).length ?? 0;
	// Of a fact too: what a command is typed into can be another one than it seems.
	const hidden = facts.reduce(
		(n, { lead = "", value, printed }) =>
			n + hiddenIn(lead) + hiddenIn(value, printed),
		hiddenIn(asked, prose) + hiddenIn(says ?? "", true),
	);
	const signs = signsOfRequest({
		says,
		subject,
		subjectName,
		changes,
		facts,
		agentSigns,
	});

	/**
	 * What is heard with an answer. Whoever goes from the heading to the answers by Tab passes by all that is only text: what
	 * allows the request says first what they may not see of it, and Allow once also why it is the only one.
	 */
	const describedBy = (what: RequestAnswer) =>
		[
			...(what === "once" || what === "session"
				? [
						signs.any && `${id}-parts`,
						hidden > 0 && `${id}-characters`,
						untold > 0 && `${id}-untold`,
						// Of what has no words of its own on the answer they are what allowing it does.
						facts.length > 0 && !does(what) && `${id}-facts`,
					]
				: []),
			does(what) && `${id}-${what}`,
			what === "once" && without.session && `${id}-no-session`,
		]
			.filter(Boolean)
			.join(" ") || undefined;

	const further = below && (
		<button
			type="button"
			data-parts-below
			aria-label={`Further down: ${below}`}
			onClick={() => {
				toBelow();
				// An answer can stand under the pointer now, and a second click is no answer.
				if (choices) again();
			}}
			className={cn(small, "min-w-0 shrink")}
		>
			<span className="truncate">{below}</span>
			<ArrowDown aria-hidden className="size-3 shrink-0" />
		</button>
	);
	const answers = (
		<>
			{ANSWERS.map(({ answer: what, label }) => {
				const no = without[what];
				if (no === null) return null;
				if (no === "") return <span key={what} aria-hidden />;
				if (no)
					return (
						<p
							key={what}
							id={`${id}-no-${what}`}
							className="flex items-center px-1 text-xs text-quiet"
						>
							{no}
						</p>
					);
				return (
					<button
						key={what}
						ref={what === "deny" ? denyButton : undefined}
						type="button"
						data-answer={what}
						aria-describedby={describedBy(what)}
						onClick={pressed(() => answer(what))}
						// Not "enter": React does not tell that of an answer that comes under a pointer that rests.
						onPointerOver={() => goes("pointer", what)}
						onPointerOut={() => goes("pointer", null)}
						// The words of an answer that did not arrive give way to whoever points at another one. Under a pointer that
						// rests, or that is still on the one it pressed, nobody has read them yet.
						onPointerMove={({ movementX, movementY }) => {
							if (what === lastAnswerTo(request)) return;
							if (movementX || movementY) setRead(failed);
						}}
						onFocus={() => goes("focus", what)}
						onBlur={() => goes("focus", null)}
						{...press}
						className={cn(
							button,
							// Under a list of answers it is none of them.
							question &&
								"px-3 text-quiet shadow-none aria-disabled:shadow-none",
						)}
					>
						{labels[what] ?? label}
						{holds[what] && (
							<span
								aria-hidden
								data-slot="answer-holds"
								className="text-xs/4 font-normal text-quiet low:hidden low:@min-[40rem]/answers:inline"
							>
								{holds[what]}
							</span>
						)}
					</button>
				);
			})}
			{ANSWERS.map(({ answer: what }) => (
				<span key={what} id={`${id}-${what}`} hidden>
					{does(what)}
				</span>
			))}
		</>
	);
	const likeAnother = says
		? "one name look like another"
		: "a command look like another one";
	const characters = hidden > 0 && (
		<Warning
			id={`${id}-characters`}
			slot="hidden-characters"
			part="Hidden characters"
		>
			{hidden === 1
				? `Contains 1 hidden character, shown in a frame. It can make ${likeAnother}.`
				: `Contains ${hidden} hidden characters, shown in frames. They can make ${likeAnother}.`}
		</Warning>
	);
	return (
		<section
			ref={whole}
			onFocus={() => {
				within.current = true;
			}}
			onBlur={({ currentTarget, relatedTarget }) => {
				within.current = currentTarget.contains(relatedTarget);
			}}
			aria-labelledby={`${id}-title`}
			data-slot="request-card"
			data-card
			data-question={question || undefined}
			data-settling={waits}
			className={cn(
				"group/card floating relative flex min-h-0 flex-col rounded-2xl shadow-card",
				className,
			)}
		>
			{/* All but the answers. In a panel with no room left at all it scrolls, and the answers stay. */}
			<div
				ref={body}
				data-card-body
				className={cn(
					"focus-inside flex min-h-0 flex-col overflow-y-auto overscroll-contain rounded-t-2xl",
					// What focus goes to stands clear of the row over its foot.
					further && !inRow && "scroll-pb-7",
				)}
			>
				<div
					className={cn(
						"shrink-0 px-4 pt-3.5 pb-3 low:pt-2 low:pb-2",
						prose && "pb-1.5 low:pb-1",
					)}
				>
					{place && place.of > 1 && (
						<div className="flex min-h-7 items-center justify-between text-sm text-quiet">
							Request {place.at} of {place.of}
							<span className="-mr-1.5 flex">
								<Tooltip content="Previous request">
									<button
										type="button"
										ref={ways.previous}
										aria-label="Previous request"
										onClick={() => {
											way.current = "previous";
											place.onPrevious();
										}}
										className={growingButton({
											variant: "ghost",
											size: "icon-sm",
										})}
									>
										<ChevronLeft aria-hidden />
									</button>
								</Tooltip>
								<Tooltip content="Next request">
									<button
										type="button"
										ref={ways.next}
										aria-label="Next request"
										onClick={() => {
											way.current = "next";
											place.onNext();
										}}
										className={growingButton({
											variant: "ghost",
											size: "icon-sm",
										})}
									>
										<ChevronRight aria-hidden />
									</button>
								</Tooltip>
							</span>
						</div>
					)}
					<h3
						id={`${id}-title`}
						tabIndex={-1}
						// Every way to the card leads to its heading, and never to an answer.
						data-agent-spot="request"
						data-card-heading
						// Whoever comes to it hears what is asked with it.
						aria-describedby={
							says
								? `${id}-says`
								: subject !== undefined
									? `${id}-asked`
									: undefined
						}
						onFocus={(event) => {
							// A key has led here from elsewhere. A press on the heading is no way to it.
							if (
								!byPointer() &&
								!event.currentTarget
									.closest("[data-card]")
									?.contains(event.relatedTarget)
							)
								toStart();
						}}
						className={cn(
							"text-base/[19px] font-semibold",
							// What it asks is what counts, and stands right under it.
							prose && "text-sm/[18px] font-normal text-quiet",
							// Where every line counts it is only heard.
							prose && (place?.of ?? 1) < 2 && "in-data-tiny:sr-only",
						)}
					>
						{after && !(question && after === "next") && (
							// Its own quiet line: beside the title it would push that onto a second one. The name keeps both.
							<span className="block text-xs/4 font-normal text-quiet">
								{after === "again" ? "Asked again" : "Next request"}
								<span className="sr-only">: </span>
							</span>
						)}
						{title}
					</h3>
					{says && (
						<AskedText id={`${id}-says`} ref={sentence}>
							<AgentText prose>{says}</AgentText>
						</AskedText>
					)}
				</div>
				{/* Under the sentence that has them, and not below all that the agent gives with it, where it can be out of sight. */}
				{says && characters && <div className="-mt-2 mb-2.5">{characters}</div>}
				<WhoseSigns value={signs.by}>
					{subject !== undefined && (
						<CommandText
							id={`${id}-asked`}
							name={subjectName}
							plain={prose}
							ref={command}
							beside={inRow && further}
						>
							<Subject headed={headed} prose={prose}>
								{subject}
							</Subject>
						</CommandText>
					)}
					{changes && (
						<CommandText
							name={subjectName}
							ref={command}
							beside={inRow && further}
						>
							<Differences changes={changes} />
						</CommandText>
					)}
					{signs.any && (
						<Warning
							id={`${id}-parts`}
							slot="hidden-parts"
							part={signs.by === "agent" ? "About <secret>" : "Hidden parts"}
							harmless={signs.by === "agent"}
						>
							{signsSay(signs)}
						</Warning>
					)}
					{!says && characters}
					{untold > 0 && (
						<Warning id={`${id}-untold`} slot="untold-changes" part="Not told">
							{changes?.length === 1
								? "The runtime did not say what changes in this file."
								: untold === changes?.length
									? "The runtime did not say what changes in these files."
									: `The runtime did not say what changes in ${untold} of these ${changes?.length} files.`}
						</Warning>
					)}
					{facts.length > 0 && (
						<dl
							id={`${id}-facts`}
							className="mx-4 mt-2.5 low:mt-2 grid shrink-0 grid-cols-[fit-content(96px)_minmax(0,1fr)] gap-x-2.5 gap-y-0.5 text-sm"
						>
							{facts.map(({ name, lead, value, full, mono, printed }) => (
								<Fact
									key={name}
									name={name}
									lead={lead}
									value={value}
									full={full}
									mono={mono}
									printed={printed}
									// Never on what stands above it; without a reason under it, not on an answer either.
									side={reason ? "bottom" : "left"}
								/>
							))}
						</dl>
					)}
				</WhoseSigns>
				{choices && (
					// biome-ignore lint/a11y/useSemanticElements: a fieldset would head the group with a legend that nobody should see
					<div
						ref={group}
						role="group"
						aria-label="Answers"
						// Under what is asked, and it scrolls with that: a list to read, of which none lets anything happen. Each has the height
						// of its own words.
						className="mt-1.5 flex shrink-0 flex-col gap-2 px-4 pb-1 low:mt-0.5 low:gap-1.5"
					>
						{choices.map(({ label, says }) => (
							<button
								key={label}
								type="button"
								data-answer="choice"
								data-part={label}
								onClick={pressed(() => answer("once", label))}
								{...press}
								className={cn(
									button,
									"items-start px-3 py-1.5 text-left low:flex-col low:gap-0 low:py-[3px]",
								)}
							>
								<AgentText prose>{label}</AgentText>{" "}
								{says && (
									<span className="text-xs/4 font-normal text-quiet">
										<AgentText prose>{says}</AgentText>
									</span>
								)}
							</button>
						))}
					</div>
				)}
				{reason && (
					<ReasonText open={reasonOpen} onOpenChange={setReasonOpen}>
						<AgentText prose>{inOneParagraph(reason)}</AgentText>
					</ReasonText>
				)}
			</div>
			{further && !inRow && (
				<div className="relative z-1 h-0 shrink-0">
					<div
						data-slot="parts-below"
						className="absolute inset-x-0 bottom-0 flex items-center justify-end bg-comp px-4"
						style={{ height: FOOT_ROW }}
						// It lies over the list, and is no part of it.
						onWheel={({ deltaY }) => body.current?.scrollBy({ top: deltaY })}
					>
						{further}
					</div>
				</div>
			)}
			<div
				data-slot="request-answers"
				data-goes-on={goesOn || undefined}
				// A line that says that what stands above it goes on underneath.
				className={cn(
					"@container/answers shrink-0 px-4 pt-3.5 pb-3 data-goes-on:shadow-[0_-1px_0_var(--line)] low:pt-2 low:pb-2 forced-colors:data-goes-on:border-t in-data-tiny:py-1.5",
					// One row under what is asked and its answers: what is no answer, and the words for a press.
					question &&
						"flex flex-wrap items-center gap-x-2 pt-1 pb-1.5 low:pt-0.5 low:pb-1 in-data-tiny:py-0",
				)}
			>
				{question && canGoOn && (
					// biome-ignore lint/a11y/useSemanticElements: a fieldset would head the group with a legend that nobody should see
					<div
						ref={choices ? undefined : group}
						role="group"
						aria-label="Without an answer"
					>
						{answers}
					</div>
				)}
				{earlier && !denying && (
					<p className="mb-2 text-sm font-medium">
						<AgentText prose>{earlier}</AgentText>
					</p>
				)}
				<div
					data-slot="answers-say"
					className={cn(
						// Nothing moves for what is said here: another answer would come under the pointer.
						"mb-1.5 flex h-8 items-end text-xs/4 in-data-tiny:mb-1",
						refusal ? "font-medium" : "text-quiet",
						// Of the height of one line. An answer that failed can need two: the list moves then, and waits again.
						question && "mb-0 h-auto flex-1 items-center in-data-tiny:mb-0",
						choices && "min-h-4",
						// With large letters it goes under the button: there is no room beside it.
						question && refusal && "min-w-[140px]",
					)}
				>
					{refusal ? (
						<Refusal
							key={refusal}
							most={question ? "h-auto max-h-8" : undefined}
						>
							{refusal}
						</Refusal>
					) : (
						<>
							{(said ?? atRest) && (
								<div
									className={cn(
										SAYS,
										// Where the answers have no room to say what they hold, it is said here before anybody comes to one.
										!said &&
											!isTouched &&
											"hidden low:block low:@min-[40rem]/answers:hidden",
									)}
								>
									<InTwoRows forms={said ?? atRest ?? []} />
								</div>
							)}
							{/* Where they say it themselves, only what the request needs, while that is out of sight. */}
							{!said && !isTouched && unseen && once.length > 0 && (
								<div
									className={cn(
										SAYS,
										"low:hidden low:@min-[40rem]/answers:block",
									)}
								>
									<InTwoRows forms={allowing} />
								</div>
							)}
						</>
					)}
				</div>
				{denying ? (
					// biome-ignore lint/a11y/useSemanticElements: a fieldset would head the group with a legend that nobody should see
					<div
						ref={group}
						role="group"
						aria-label="Deny"
						// As high as the answers while the field has one line: what is said over them stays where it is.
						className="grid grid-cols-2 gap-x-2 gap-y-2.5 in-data-tiny:gap-y-2"
					>
						<div className="col-span-2 flex flex-wrap items-start gap-x-2">
							<label
								htmlFor={`${id}-why`}
								className="text-sm/[34px] text-quiet"
							>
								Why
							</label>
							<Why
								id={`${id}-why`}
								ref={field}
								value={why}
								onChange={(why) => {
									setWhy(why);
									written.current.set(request, why);
									onReason?.(why);
								}}
								onEnter={() => {
									// The key that opened the field, still down.
									if (held() || going) return;
									// A second press at once, with nothing written yet or with the denial on its way.
									if ((given.current || !why.trim()) && !ready()) none("early");
									else deny();
								}}
								onEscape={() => setDenying(false)}
							/>
						</div>
						<button type="button" onClick={pressed(deny)} {...press}>
							Deny
						</button>
						<button
							type="button"
							onClick={() => setDenying(false)}
							className={button}
						>
							Back
						</button>
					</div>
				) : question ? null : (
					// biome-ignore lint/a11y/useSemanticElements: a fieldset would head the group with a legend that nobody should see
					<div
						ref={group}
						role="group"
						aria-label="Answers"
						onFocus={({ currentTarget, relatedTarget: from }) => {
							// A key leads here from the end of a card that has scrolled: what is asked is in sight again for the answer.
							if (
								from &&
								!byPointer() &&
								!currentTarget.contains(from) &&
								whole.current?.contains(from)
							)
								toStart();
						}}
						// More room between allowing and denying than between two that allow; and all of one height, so that none is more than another.
						className="grid auto-rows-fr grid-cols-2 gap-x-2 gap-y-3.5 low:gap-y-2.5 in-data-tiny:auto-rows-auto in-data-tiny:gap-y-2"
					>
						{answers}
					</div>
				)}
				<p role="status" className="sr-only">
					{pressSays && (
						<span key={slow ? "slow" : refused?.n}>{pressSays}</span>
					)}
				</p>
			</div>
		</section>
	);
}

/** So long an answer may take before there is anything to say of it, in ms. */
const SLOW = 400;
function useSlow(going: boolean) {
	const [slow, setSlow] = useState(false);
	useEffect(() => {
		if (!going) return setSlow(false);
		const timer = window.setTimeout(() => setSlow(true), SLOW);
		return () => window.clearTimeout(timer);
	}, [going]);
	return slow;
}

/** Runs when a part is drawn again that was not: the panel has come back. */
function useComesBack(part: RefObject<HTMLElement | null>, then: () => void) {
	useEffect(() => {
		const el = part.current;
		if (!el) return;
		let away = false;
		const observer = new ResizeObserver(() => {
			const is = el.getClientRects().length === 0;
			if (away && !is) then();
			away = is;
		});
		observer.observe(el);
		return () => observer.disconnect();
	}, [part, then]);
}

/** The parts of the card that do not stand whole above the row over its foot. */
const partsBelow = (body: HTMLElement, which = "[data-part]") => {
	const fold = body.getBoundingClientRect().bottom - footOf(body);
	return goesOnBelow(body)
		? [...body.querySelectorAll<HTMLElement>(which)].filter(
				(part) => part.getBoundingClientRect().bottom > fold + AIR + 1,
			)
		: [];
};

/** Whether the card goes on below what is in sight of it, with what, and the way there. */
function useBelow(part: RefObject<HTMLElement | null>) {
	const [goesOn, setGoesOn] = useState(false);
	const [below, setBelow] = useState("");
	const [unseen, setUnseen] = useState(false);
	const [inRow, setInRow] = useState(false);
	/** The button had focus. It keeps that in its other place, and where it goes the text of the card has it. */
	const had = useRef(false);
	useLayoutEffect(() => {
		const now = document.activeElement;
		if (!had.current || (now && now !== document.body)) return;
		had.current = false;
		const button = part.current
			?.closest("[data-card]")
			?.querySelector<HTMLElement>("[data-parts-below]");
		if (button) button.focus({ preventScroll: true });
		else if (part.current) focusOnce(part.current);
	});
	useLayoutEffect(() => {
		const el = part.current;
		if (!el) return;
		const look = () => {
			had.current =
				document.activeElement?.hasAttribute("data-parts-below") ?? false;
			setGoesOn(goesOnBelow(el));
			setInRow(inCommandsRow(el));
			setUnseen(partsBelow(el, "[data-lead]").length > 0);
			const parts = partsBelow(el);
			const others = parts.filter((part) => !part.dataset.answer);
			const answers = parts.length - others.length;
			// By their number: with the name of an answer on it the way there would read as that answer.
			const all = el.querySelectorAll("[data-answer]").length;
			setBelow(
				[
					...others.map(({ dataset }) => dataset.part),
					...(answers > 0
						? [
								answers === all
									? "Answers"
									: `${answers} more ${answers === 1 ? "answer" : "answers"}`,
							]
						: []),
				].join(", "),
			);
		};
		look();
		el.addEventListener("scroll", look, { passive: true });
		const observer = new ResizeObserver(look);
		for (const one of [el, ...el.children]) observer.observe(one);
		return () => {
			el.removeEventListener("scroll", look);
			observer.disconnect();
		};
	});
	return {
		goesOn,
		/** Their names, or nothing. */
		below,
		/** The words of a fact that matter most are among them. */
		unseen,
		/** They are named in the row of the command's own button. */
		inRow,
		/** The first of them comes to the upper edge, with the line that begins it. */
		toBelow: () => {
			const body = part.current;
			const [first] = body ? partsBelow(body) : [];
			if (!body || !first) return;
			const before = first.previousElementSibling;
			const begins = before?.hasAttribute("data-part-begins") ? before : first;
			const way =
				begins.getBoundingClientRect().top - body.getBoundingClientRect().top;
			// One that begins there already goes on by what is in sight of it.
			body.scrollBy({
				top: way > 8 ? way - 4 : Math.max(18, body.clientHeight - 2 * FOOT_ROW),
			});
		},
	};
}

/** Focus on something that is no stop of its own, until it goes on from there. */
function focusOnce(el: HTMLElement) {
	el.tabIndex = -1;
	el.focus({ preventScroll: true });
	el.addEventListener("blur", () => el.removeAttribute("tabindex"), {
		once: true,
	});
}

/** Two rows of why an answer did not count. The reason can be as long as the service has it: then it scrolls, by the keyboard too. */
function Refusal({ most, children }: { most?: string; children: string }) {
	const box = useRef<HTMLDivElement>(null);
	const [long, setLong] = useState(false);
	const [end, setEnd] = useState(false);
	useLayoutEffect(() => {
		const el = box.current;
		if (!el) return;
		const look = () => setLong(el.scrollHeight > el.clientHeight + 1);
		look();
		const observer = new ResizeObserver(look);
		observer.observe(el);
		return () => observer.disconnect();
	}, []);
	return (
		<div
			ref={box}
			{...(long && {
				role: "group",
				"aria-label": "Why your answer did not count",
				tabIndex: 0,
			})}
			onScroll={({ currentTarget: el }) =>
				setEnd(el.scrollTop + el.clientHeight >= el.scrollHeight - 1)
			}
			className={cn(
				"h-full overflow-y-auto rounded-xs",
				most,
				// With focus its ring shows that there is more, and would fade too.
				long && !end && "not-focus-visible:mask-b-from-50%",
			)}
		>
			{children}
		</div>
	);
}

const SAYS = "h-full min-w-0 flex-1 content-end";
/** The first of the forms that two rows are enough for. */
function InTwoRows({ forms }: { forms: readonly string[] }) {
	const el = useRef<HTMLSpanElement>(null);
	const [at, setAt] = useState(0);
	useLayoutEffect(() => {
		const all = el.current;
		if (!all || forms.length < 2) return;
		const look = () => {
			const row = Number.parseFloat(getComputedStyle(all).lineHeight);
			const fits = [
				...all.querySelectorAll<HTMLElement>("[data-form]"),
			].findIndex((form) => form.offsetHeight <= 2 * row + 1);
			setAt(fits === -1 ? forms.length - 1 : fits);
		};
		look();
		const observer = new ResizeObserver(look);
		// Each form too: with the letters of another font, once that has come, it can have a row more in the same width.
		for (const one of [all, ...all.querySelectorAll("[data-form]")])
			observer.observe(one);
		return () => observer.disconnect();
	}, [forms]);
	return (
		<span ref={el} className="relative block h-full overflow-clip">
			{forms[Math.min(at, forms.length - 1)]}
			{forms.length > 1 &&
				forms.map((form) => (
					<span
						key={form}
						aria-hidden
						// To be measured, and drawn by the style alone: there is one form in the text.
						data-form={form}
						className="invisible absolute inset-x-0 top-0 before:content-[attr(data-form)]"
					/>
				))}
		</span>
	);
}

const numbered = (was: Refused | null) => (was?.n ?? 0) + 1;

/** Scrolls so far that a part is in sight, from its beginning where there is not room for all of it. */
function bringIn(scroller: HTMLElement | null, part?: Element | null) {
	if (!scroller || !part) return;
	const [all, one] = [scroller, part].map((el) => el.getBoundingClientRect());
	const above = one.top - all.top;
	// Clear of the row over its foot, which is there until its end.
	const below = one.bottom - all.bottom + FOOT_ROW;
	if (above < 0) scroller.scrollTop += above;
	else if (below > 0) scroller.scrollTop += Math.min(above, below);
}

/** "Not allowed yet: 14 more lines of the command. They are shown now." Where they do not all fit it says how many are. */
function refusedWords(refused: Refused, name: string) {
	if (refused.why !== "unseen")
		return refused.why === "early"
			? "Too early: nothing was answered. Press again."
			: "This is another request. Press again to answer it.";
	const { lines, left, covered, again } = refused;
	const of = refused.isSaid ? "request" : name.toLowerCase();
	if (left === lines && !covered)
		return `Not allowed yet: there is no room to show the ${of} here. Make the window larger.`;
	const what = `Not allowed yet: ${lines} more ${lines === 1 ? "line" : "lines"} of the ${of}.`;
	if (covered) return what;
	if (left === 0)
		return `${what} ${lines === 1 ? "It is" : "They are"} shown now.`;
	const now = lines - left;
	const next = `The next ${now === 1 ? "one is" : `${now} are`} shown now`;
	return again
		? `${what} ${next}. Press again to allow it with ${left} unseen.`
		: `${what} ${next}.`;
}

/** Studio's own words, right under what they are about. */
function Warning({
	id,
	slot,
	part,
	harmless = false,
	children,
}: {
	/** What allows it is described by it. */
	id: string;
	slot: string;
	part: string;
	/** It says that there is nothing to look out for. */
	harmless?: boolean;
	children: string;
}) {
	const Sign = harmless ? Info : TriangleAlert;
	return (
		<p
			id={id}
			data-slot={slot}
			data-part={part}
			className="mx-4 mt-2 flex shrink-0 gap-1.5 text-sm"
		>
			<Sign
				aria-hidden
				className={cn(
					"mt-0.5 size-4 shrink-0 forced-colors:text-[color:CanvasText]",
					harmless ? "text-quiet" : "text-warning",
				)}
			/>
			{children}
		</p>
	);
}

function Fact({
	name,
	lead,
	value,
	full,
	mono,
	printed,
	side,
}: {
	name: string;
	lead?: string;
	value: string;
	full?: string;
	mono?: boolean;
	printed?: boolean;
	side: "bottom" | "left";
}) {
	return (
		<>
			<dt className="min-w-14 text-quiet">{name}</dt>
			<dd
				data-part={name}
				className={cn("min-w-0 break-words", mono && CODE_FACT)}
			>
				<Lead>{lead}</Lead>
				{full ? (
					<Tooltip
						content={
							<span className="break-all font-mono">
								<AgentText>{full}</AgentText>
							</span>
						}
						side={side}
						align="start"
					>
						{/* biome-ignore lint/a11y/noNoninteractiveTabindex: its tooltip has to be reached with the keyboard */}
						<span tabIndex={0} className="rounded-xs">
							<AgentText>{value}</AgentText>
							<span className="sr-only">
								: <AgentText>{full}</AgentText>
							</span>
						</span>
					</Tooltip>
				) : (
					<AgentText prose={printed}>{value}</AgentText>
				)}
			</dd>
		</>
	);
}

/** The words of a fact that come first. */
export const Lead = ({ children }: { children?: string }) =>
	children && (
		<strong data-lead className="font-semibold">
			<AgentText>{children}</AgentText>{" "}
		</strong>
	);

/** A command among the facts, in rows of their height. */
export const CODE_FACT = "whitespace-pre-wrap font-mono text-xs/5";

/** What is asked for, as code or as words to be read. */
export function Subject({
	prose,
	headed,
	children,
}: Pick<RequestCardProps, "prose" | "headed"> & { children: string }) {
	return prose ? (
		// In rows of the same height as code: the lines of the block are counted.
		<span className="block font-sans">
			<AgentText prose>{children}</AgentText>
		</span>
	) : (
		<AgentCommand headed={headed}>{children}</AgentCommand>
	);
}

/**
 * The lines of a file or of a difference. Where each of them ends as Windows has it, that is how lines end there, and nothing to see at
 * every one of them. Where only some do, it can be the change.
 */
export function linesIn(text: string, whole?: unknown) {
	const ends = text.endsWith("\n");
	const lines = (ends ? text.slice(0, -1) : text).split("\n");
	/** What git says between the lines has no part in it. */
	const windows = (ends ? lines : lines.slice(0, -1))
		.filter((line) => whole || !/^(?:@@|\\)/.test(line))
		.every((line) => line.endsWith("\r"));
	return lines.map((line, at) =>
		windows && (ends || at < lines.length - 1) ? line.replace(/\r$/, "") : line,
	);
}

/** The width of the block, past its own padding: the ground of a line goes from edge to edge. */
const FULL_WIDTH = "-mx-3 pr-3 pl-[calc(var(--in)+12px)]";

/**
 * Changes to files: the path of each with how many lines come and go, and then those line by line. What comes and what goes has a
 * ground of its own, and the sign before it says the same: the ground is never all there is.
 */
export function Differences({ changes }: { changes: readonly FileChange[] }) {
	return changes.map(({ path, did, whole, difference }, nth) => {
		const all = difference === undefined ? [] : linesIn(difference, whole);
		/** Each with its sign: the file's own words are never read as one, nor as Studio's line on where they stand. */
		const lines = whole
			? difference === ""
				? []
				: all.map((line) => {
						const sign = whole === "added" ? "+" : "-";
						return { sign, text: `${sign}${line}` };
					})
			: all.map((line) => ({
					sign: /^(?:[+-]|@@)/.exec(line)?.[0],
					text: whereOf(line),
				}));
		const count = (of: string) =>
			lines.filter(({ sign }) => sign === of).length;
		const [comes, goes] = [count("+"), count("-")];
		const kind =
			did && whole && difference === "" ? `${did}, nothing in it` : did;
		return (
			<Fragment
				// biome-ignore lint/suspicious/noArrayIndexKey: what a request would change never changes
				key={nth}
			>
				{/* A whole line, for the lines of the block are counted. */}
				{changes[nth - 1]?.difference !== undefined && (
					<span className="block h-[1lh]" />
				)}
				<span className="block font-medium">
					<span className="me-1.5">
						<AgentText>{path}</AgentText>
					</span>
					{(kind || comes + goes > 0) && (
						<>
							{" "}
							{/* It comes under the path whole, and with no sign of its own left at the end of that. */}
							<span className="inline-block font-normal font-sans text-quiet text-xs">
								{[kind, comes + goes > 0 && inLines(comes, goes)]
									.filter(Boolean)
									.join(" · ")}
							</span>
						</>
					)}
				</span>
				{lines.map(({ sign, text }, at) => (
					<span
						// biome-ignore lint/suspicious/noArrayIndexKey: the lines of a difference never change
						key={at}
						data-sign={sign}
						style={hang(text.replace(/^[+-]/, " "))}
						className={cn(
							HANGS,
							FULL_WIDTH,
							"min-h-[1lh] data-[sign=@@]:text-quiet data-[sign=+]:bg-added data-[sign=-]:bg-removed",
						)}
					>
						<AgentText>{text}</AgentText>
					</span>
				))}
			</Fragment>
		);
	});
}

/** "2 lines added, 1 removed": in words, for "+2 −1" is known to those who read differences every day. */
const inLines = (comes: number, goes: number) => {
	const lines = (n: number) => `${n} ${n === 1 ? "line" : "lines"}`;
	return comes > 0
		? `${lines(comes)} added${goes > 0 ? `, ${goes} removed` : ""}`
		: `${lines(goes)} removed`;
};
/** "@@ -118,7 +120,9 @@ def fold" says where the lines under it stand: "Line 120 · def fold". */
const whereOf = (line: string) =>
	line.replace(
		/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$/,
		(_, at: string, near: string) => `Line ${at}${near && ` · ${near}`}`,
	);

/** Why the person denies it: one line, and up to three as they write. Enter denies, Shift+Enter breaks the line. */
function Why({
	id,
	ref,
	value,
	onChange,
	onEnter,
	onEscape,
}: {
	id: string;
	ref: React.Ref<HTMLTextAreaElement>;
	value: string;
	onChange: (value: string) => void;
	onEnter: () => void;
	onEscape: () => void;
}) {
	const text =
		"col-start-1 row-start-1 min-w-0 max-h-[calc(3*20px+14px)] whitespace-pre-wrap break-words px-2 py-[7px] text-base/5";
	return (
		<span className="grid min-w-30 flex-1 rounded-md shadow-[inset_0_0_0_1px_var(--outline)] forced-colors:border">
			<span aria-hidden className={cn(text, "invisible overflow-hidden")}>
				{/* The last line has its height before anything is written on it. */}
				{`${value}\u200b`}
			</span>
			<textarea
				id={id}
				ref={ref}
				rows={1}
				value={value}
				onChange={(event) => onChange(event.target.value)}
				onKeyDown={(event) => {
					if (event.nativeEvent.isComposing || event.keyCode === 229) return;
					if (event.key === "Enter" && !event.shiftKey) {
						event.preventDefault();
						onEnter();
					} else if (event.key === "Escape") {
						// Escape answers nothing; it goes back to the answers.
						event.preventDefault();
						event.stopPropagation();
						onEscape();
					}
				}}
				autoComplete="off"
				className={cn(
					text,
					"h-full w-full resize-none overflow-y-auto rounded-md bg-transparent text-chalk",
				)}
			/>
		</span>
	);
}
