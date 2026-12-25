// A request that waits for the person's decision (docs/design/workspace-interaction.md, section 4). The card floats on the panel
// between the turns and the composer and says who asks, the exact command or change, what it needs beyond the session's limits,
// where it runs, and the agent's reason as the agent's words. Its four answers are ordinary buttons of one size: none is the
// primary one, none has focus when the card comes, and Escape answers nothing.
//
// It shows what the host gives it. It keeps five rules of its own, because each closes a way to answer by accident or unseen: the
// heading takes focus and does nothing on Enter; an answer counts only from a second after the answers came into view, and by
// when its press began (`answerGuard.ts`); nothing is allowed while a line of the command has never been shown (`LongText.tsx`);
// a reason for a denial is asked for in the place of the answers; and characters that hide or turn round what is written are
// drawn and not obeyed (`AgentText.tsx`). What gives way in a low panel is decided by the panel (`Conversation.tsx`): the answers
// never do.
import { ChevronLeft, ChevronRight } from "lucide-react";
import {
	type RefObject,
	useContext,
	useId,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { flushSync } from "react-dom";
import { growingButton } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { AgentText, inOneParagraph } from "./AgentText";
import { useAnswerGuard } from "./answerGuard";
import { type CommandHandle, CommandText, ReasonText } from "./LongText";
import { closeOpenPeek } from "./PeekCard";
import { PanelFit } from "./panelFit";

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
		does: "The agent goes on without it.",
	},
	{
		answer: "stop",
		label: "Deny and stop",
		does: "Stops the agent. What it did so far stays.",
	},
];

export type RequestCardProps = {
	/** The request's own id: with a new one the card starts anew. */
	id: string;
	/** Who asks for what: "Agent (Codex) asks to run a command". */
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
	/** The exact command, path or address, in monospace. */
	subject?: string;
	/** What the subject is, for assistive technology and in "Not allowed yet": "Command". */
	subjectName?: string;
	/** A change to a file, in place of a command: its path, and the difference with a sign before each line that goes or comes. */
	change?: { path: string; difference: string };
	/** "Needs", then "Runs in": what the runtime reported, and nothing that Studio guessed. `full` is the whole of a short form. */
	facts: readonly { name: string; value: string; full?: string }[];
	/** The agent's reason, in its own words, where the runtime gives one. */
	reason?: string;
	/** What the person said to the same command before: "You denied this at 22:58: no network today". */
	earlier?: string;
	/** What "Allow for this session" covers, and until when. */
	scope?: string;
	/** An answer that this request does not take, with the line that stands in its place. */
	without?: Partial<Record<RequestAnswer, string>>;
	/** `why` is the reason for a denial, if the person gave one. */
	onAnswer: (answer: RequestAnswer, why?: string) => void;
	className?: string;
};

export function RequestCard(props: RequestCardProps) {
	/** The way to another request that was just pressed: the card that comes gives focus back to it. */
	const way = useRef<Way | null>(null);
	return <Card key={props.id} way={way} {...props} />;
}

type Way = "previous" | "next";

function Card({
	title,
	after,
	place,
	subject,
	subjectName = subject === undefined ? "Change" : "Command",
	change,
	facts,
	reason,
	earlier,
	scope,
	without = {},
	onAnswer,
	way,
	className,
}: RequestCardProps & { way: RefObject<Way | null> }) {
	const id = useId();
	const [denying, setDenying] = useState(false);
	const [why, setWhy] = useState("");
	const [reasonOpen, setReasonOpen] = useState(false);
	/** An Allow that came before every line of the command had been shown: how many there were, and how many still are not. */
	const [notYet, setNotYet] = useState<{ lines: number; left: number } | null>(
		null,
	);
	const field = useRef<HTMLTextAreaElement>(null);
	const denyButton = useRef<HTMLButtonElement>(null);
	const ways = {
		previous: useRef<HTMLButtonElement>(null),
		next: useRef<HTMLButtonElement>(null),
	};
	const returning = useRef(false);
	const group = useRef<HTMLDivElement>(null);
	const body = useRef<HTMLDivElement>(null);
	const goesOn = useGoesOn(body);
	const command = useRef<CommandHandle>(null);
	const { live, counts, again, held } = useAnswerGuard(group, () => {
		command.current?.view();
		// The person has scrolled to the end of it since.
		if (notYet?.left && command.current?.unseen() === 0) setNotYet(null);
	});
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
	useLayoutEffect(refit, [denying, notYet, why, refit]);

	/** One press gives one answer: until the host has taken the card away, the others wait again. */
	const give = (what: RequestAnswer, reason?: string) => {
		again();
		onAnswer(what, reason);
	};
	const answer = (what: RequestAnswer) => {
		if (what === "deny") return setDenying(true);
		const lines = what === "stop" ? 0 : (command.current?.unseen() ?? 0);
		if (lines === 0) return give(what);
		// What was never shown is shown now, and nothing is allowed by this press. The line that says so takes its room first, so
		// that it does not push out what it speaks of.
		flushSync(() => {
			setReasonOpen(false);
			setNotYet({ lines, left: lines });
		});
		setNotYet({ lines, left: command.current?.showRest() ?? 0 });
		again();
	};
	const deny = () => give("deny", why.trim() || undefined);
	const lead = after === "again" ? "Asked again: " : "Next request: ";
	const button = cn(
		growingButton(),
		"min-h-[34px] whitespace-normal px-2 py-[3px] text-center",
		// Their edge tells them from the command's block and from each other: at rest it is all they have.
		"bg-transparent shadow-[inset_0_0_0_1px_var(--outline)] hover:bg-fill",
		"aria-disabled:bg-transparent aria-disabled:shadow-[inset_0_0_0_1px_var(--line-2)]",
	);
	const waits = !live || undefined;
	/** A press on an answer leaves focus where it is, and with it the form of the composer that the answers stand on. */
	const press = {
		"aria-disabled": waits,
		onMouseDown: (event: React.MouseEvent) => event.preventDefault(),
		className: button,
	};
	const under = denying
		? "Deny tells the agent no. What you write here goes with it."
		: notYet
			? notYetWords(notYet, subjectName)
			: scope;

	return (
		<section
			aria-labelledby={`${id}-title`}
			data-slot="request-card"
			data-card
			data-settling={waits}
			className={cn(
				"group/card floating flex min-h-0 flex-col rounded-2xl shadow-card",
				className,
			)}
		>
			{/* All but the answers. In a panel with no room left at all it scrolls, and the answers stay. */}
			<div
				ref={body}
				className="focus-inside flex min-h-0 flex-col overflow-y-auto overscroll-contain rounded-t-2xl"
			>
				<div className="shrink-0 px-4 pt-3.5 pb-0.5 low:pt-2.5">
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
						className="text-base/[19px] font-semibold"
					>
						{after && lead}
						{title}
					</h3>
				</div>
				{subject !== undefined && (
					<CommandText name={subjectName} ref={command}>
						<AgentText>{subject}</AgentText>
					</CommandText>
				)}
				{change && (
					<CommandText name={subjectName} ref={command}>
						<Difference {...change} />
					</CommandText>
				)}
				{facts.length > 0 && (
					<dl className="mx-4 mt-1 grid shrink-0 grid-cols-[56px_minmax(0,1fr)] gap-x-2.5 gap-y-0.5 text-sm">
						{facts.map(({ name, value, full }) => (
							<Fact key={name} name={name} value={value} full={full} />
						))}
					</dl>
				)}
				{reason && (
					<ReasonText open={reasonOpen} onOpenChange={setReasonOpen}>
						<AgentText>{inOneParagraph(reason)}</AgentText>
					</ReasonText>
				)}
			</div>
			<div
				// A line says that what stands above it goes on underneath.
				data-goes-on={goesOn || undefined}
				className="shrink-0 px-4 pt-3.5 pb-3.5 data-goes-on:shadow-[0_-1px_0_var(--outline)] forced-colors:data-goes-on:border-t low:pt-2 low:pb-2.5"
			>
				{earlier && !denying && (
					<p className="mb-2 text-sm font-medium">
						<AgentText>{earlier}</AgentText>
					</p>
				)}
				{denying ? (
					// biome-ignore lint/a11y/useSemanticElements: a fieldset would head the group with a legend that nobody should see
					<div
						ref={group}
						role="group"
						aria-label="Deny"
						className="grid grid-cols-2 gap-2"
					>
						<div className="col-span-2 flex flex-wrap items-start gap-x-2">
							<label
								htmlFor={`${id}-why`}
								className="text-sm/[34px] text-quiet"
							>
								Why (optional)
							</label>
							<Why
								id={`${id}-why`}
								ref={field}
								value={why}
								onChange={setWhy}
								onEnter={() => {
									// The key that opened the field, still down; and a second press at once with nothing written yet.
									if (held()) return;
									if (!why.trim() && !live) again();
									else deny();
								}}
								onEscape={() => setDenying(false)}
							/>
						</div>
						<button
							type="button"
							onClick={() => {
								if (counts()) deny();
							}}
							{...press}
						>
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
				) : (
					// biome-ignore lint/a11y/useSemanticElements: a fieldset would head the group with a legend that nobody should see
					<div
						ref={group}
						role="group"
						aria-label="Answers"
						// More room between allowing and denying than between two that allow.
						className="grid grid-cols-2 gap-x-2 gap-y-3.5 low:gap-y-2.5"
					>
						{ANSWERS.map(({ answer: what, label, does = scope }) => {
							if (without[what])
								return (
									<p
										key={what}
										className="flex items-center px-1 text-xs text-quiet"
									>
										{without[what]}
									</p>
								);
							return (
								<Tooltip
									key={what}
									content={does}
									disabled={!does}
									// Neither of them ever lies on an answer.
									side={
										what === "once" || what === "session" ? "top" : "bottom"
									}
								>
									<button
										ref={what === "deny" ? denyButton : undefined}
										type="button"
										data-answer={what}
										aria-describedby={does ? `${id}-${what}` : undefined}
										onClick={() => {
											if (counts()) answer(what);
										}}
										{...press}
									>
										{label}
									</button>
								</Tooltip>
							);
						})}
						{ANSWERS.map(({ answer: what, does = scope }) => (
							<span key={what} id={`${id}-${what}`} hidden>
								{does}
							</span>
						))}
					</div>
				)}
				{under && (
					<p
						data-slot="under-the-answers"
						className={cn(
							"mt-1.5 text-xs/4 text-quiet",
							// Two lines have their room from the start: what it says next moves no answer.
							!denying && "min-h-[2lh]",
							notYet && !denying ? "font-medium text-chalk" : "terse:hidden",
						)}
					>
						{under}
					</p>
				)}
				<p role="status" className="sr-only">
					{notYet && !denying && notYetWords(notYet, subjectName)}
				</p>
			</div>
		</section>
	);
}

/** Whether there is more below than what is in sight of a part that scrolls. */
function useGoesOn(part: RefObject<HTMLElement | null>) {
	const [is, setIs] = useState(false);
	useLayoutEffect(() => {
		const el = part.current;
		if (!el) return;
		const look = () =>
			setIs(el.scrollHeight - el.clientHeight - el.scrollTop > 2);
		look();
		el.addEventListener("scroll", look, { passive: true });
		const observer = new ResizeObserver(look);
		for (const one of [el, ...el.children]) observer.observe(one);
		return () => {
			el.removeEventListener("scroll", look);
			observer.disconnect();
		};
	});
	return is;
}

/** "Not allowed yet: 14 more lines of the command. They are shown now." Where they do not all fit it says how many are. */
function notYetWords(
	{ lines, left }: { lines: number; left: number },
	name: string,
) {
	const what = `Not allowed yet: ${lines} more ${lines === 1 ? "line" : "lines"} of the ${name.toLowerCase()}.`;
	if (left === 0)
		return `${what} ${lines === 1 ? "It is" : "They are"} shown now.`;
	const now = lines - left;
	return `${what} The next ${now === 1 ? "one is" : `${now} are`} shown now.`;
}

/** What is asked beyond the limits, and where. A short form has the whole of it in its tooltip. */
function Fact({
	name,
	value,
	full,
}: {
	name: string;
	value: string;
	full?: string;
}) {
	return (
		<>
			<dt className="text-quiet">{name}</dt>
			<dd className="min-w-0 break-words">
				{full ? (
					<Tooltip
						content={
							<span className="break-all font-mono">
								<AgentText>{full}</AgentText>
							</span>
						}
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
					<AgentText>{value}</AgentText>
				)}
			</dd>
		</>
	);
}

/** A change to a file: its path, and then line by line what goes and what comes. The sign says it, never the tone alone. */
function Difference({
	path,
	difference,
}: {
	path: string;
	difference: string;
}) {
	return (
		<>
			<span className="block font-medium">
				<AgentText>{path}</AgentText>
			</span>
			{difference.split("\n").map((line, at) => (
				<span
					// biome-ignore lint/suspicious/noArrayIndexKey: the lines of a difference never change
					key={at}
					data-sign={/^[+-]/.exec(line)?.[0]}
					className="block min-h-[1lh] pl-[2ch] -indent-[2ch] data-[sign=-]:text-quiet"
				>
					<AgentText>{line}</AgentText>
				</span>
			))}
		</>
	);
}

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
