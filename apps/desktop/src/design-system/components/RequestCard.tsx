// A request that waits for the person's decision (docs/design/workspace-interaction.md, section 4). The card floats on the panel
// between the turns and the composer and says who asks, the exact command or target, where it runs, what it needs beyond the
// session's limits, and the agent's reason as the agent's words. Its four answers are ordinary buttons of one size: none is the
// primary one, none has focus when the card comes, and Escape answers nothing.
//
// It shows what the host gives it. It keeps four rules of its own, because each closes a way to answer by accident or to miss
// something: the heading takes focus and does nothing on Enter; the answers of a request that takes the place of another are
// unavailable for one second, all alike; a reason for a denial is asked for in the place of the answers; and a part that is cut
// off says that there is more of it, and opens. An open part takes the room that the panel gives the card (`Conversation`), and
// the card grows upward, so that the answers stay under the hand.
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight } from "lucide-react";
import {
	type ReactNode,
	useEffect,
	useId,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { growingButton } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export type RequestAnswer = "once" | "session" | "deny" | "stop";

/** The answers in their one order, and the words for them. */
const ANSWERS: readonly { answer: RequestAnswer; label: string }[] = [
	{ answer: "once", label: "Allow once" },
	{ answer: "session", label: "Allow for this session" },
	{ answer: "deny", label: "Deny…" },
	{ answer: "stop", label: "Deny and stop" },
];

/** How long the answers of a request wait that came where one was just answered: a second click on the spot answers nothing. */
export const SETTLES = 1000;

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
	/** What the subject is, for assistive technology: "Command". */
	subjectName?: string;
	/** In place of a command: the path and the difference of a change to a file. */
	children?: ReactNode;
	/** "Runs in", "Needs": what the runtime reported, and nothing that Studio guessed. */
	facts: readonly { name: string; value: ReactNode }[];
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
	return <Card key={props.id} {...props} />;
}

function Card({
	title,
	after,
	place,
	subject,
	subjectName = "Command",
	children,
	facts,
	reason,
	earlier,
	scope,
	without = {},
	onAnswer,
	className,
}: RequestCardProps) {
	const headingId = useId();
	const [settling, setSettling] = useState(after !== undefined);
	const [denying, setDenying] = useState(false);
	const [why, setWhy] = useState("");
	const field = useRef<HTMLInputElement>(null);
	const denyButton = useRef<HTMLButtonElement>(null);
	const returning = useRef(false);
	useEffect(() => {
		if (!settling) return;
		const timer = window.setTimeout(() => setSettling(false), SETTLES);
		return () => window.clearTimeout(timer);
	}, [settling]);
	useLayoutEffect(() => {
		if (denying) field.current?.focus();
		else if (returning.current) denyButton.current?.focus();
		returning.current = denying;
	}, [denying]);

	const answer = (what: RequestAnswer, reason?: string) => {
		if (!settling) onAnswer(what, reason);
	};
	const deny = () => answer("deny", why.trim() || undefined);
	const lead = after === "again" ? "Asked again: " : "Next request: ";
	const button = cn(
		growingButton(),
		"min-h-[34px] whitespace-normal px-2 py-[3px] text-center",
	);
	const waits = settling || undefined;

	return (
		<section
			aria-labelledby={headingId}
			data-slot="request-card"
			data-settling={waits}
			className={cn(
				"floating flex min-h-0 flex-col rounded-2xl shadow-pop",
				className,
			)}
		>
			<div className="shrink-0 px-4 pt-3.5 pb-0.5 low:pt-2.5">
				{place && place.of > 1 && (
					<div className="flex min-h-7 items-center justify-between text-sm text-quiet">
						Request {place.at} of {place.of}
						<span className="-mr-1.5 flex">
							<Tooltip content="Previous request">
								<button
									type="button"
									aria-label="Previous request"
									onClick={place.onPrevious}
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
									aria-label="Next request"
									onClick={place.onNext}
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
					id={headingId}
					tabIndex={-1}
					// Every way to the card leads to its heading, and never to an answer.
					data-agent-spot="request"
					className="rounded-xs text-base/[19px] font-semibold"
				>
					{after && lead}
					{title}
				</h3>
			</div>
			{subject !== undefined && (
				<Cut
					name={subjectName}
					folded="max-h-[6lh]"
					whenOpen="folded:max-h-[6lh]"
					box="rounded-[10px] px-3 py-[9px] low:px-2 low:py-[3px]"
					// Open it gives way down to what it is folded: six lines, what is around them, and the row with its button.
					className="mx-4 mt-1 rounded-[10px] bg-fill font-mono text-xs/[18px] data-open:min-h-[calc(6lh+20px+var(--target-min))] forced-colors:border"
				>
					{subject}
				</Cut>
			)}
			<div className="shrink-0 px-4">
				{children}
				<Facts className="mt-1">
					{facts.map((fact) => (
						<Fact key={fact.name} name={fact.name}>
							{fact.value}
						</Fact>
					))}
				</Facts>
			</div>
			{reason && (
				<Facts className="mx-4 mt-1 shrink-0 grid-rows-[minmax(0,1fr)] has-data-open:min-h-[3lh] has-data-open:shrink low:has-data-open:min-h-[2lh]">
					<Fact name="Agent's reason">
						<Cut
							name="The agent's reason"
							beside
							folded="max-h-[3lh] low:max-h-[2lh]"
							whenOpen="folded:max-h-[3lh] folded:low:max-h-[2lh]"
							box="-mx-1.5 -my-0.5 rounded-xs px-1.5 py-0.5"
						>
							“{reason}” <span className="text-quiet">(the agent's words)</span>
						</Cut>
					</Fact>
				</Facts>
			)}
			<div className="shrink-0 px-4 pt-3.5 pb-3.5 low:pt-2 low:pb-2.5">
				{earlier && !denying && (
					<p className="mb-2 text-sm font-medium">{earlier}</p>
				)}
				{denying ? (
					// biome-ignore lint/a11y/useSemanticElements: a fieldset would head the group with a legend that nobody should see
					<div
						role="group"
						aria-label="Deny"
						className="grid grid-cols-2 gap-2"
					>
						<label className="col-span-2 flex flex-wrap items-center gap-x-2 text-sm text-quiet">
							Why (optional)
							<input
								ref={field}
								value={why}
								onChange={(event) => setWhy(event.target.value)}
								onKeyDown={(event) => {
									if (event.nativeEvent.isComposing || event.keyCode === 229)
										return;
									if (event.key === "Enter") {
										event.preventDefault();
										deny();
									} else if (event.key === "Escape") {
										// Escape answers nothing; it goes back to the answers.
										event.preventDefault();
										event.stopPropagation();
										setDenying(false);
									}
								}}
								autoComplete="off"
								className="h-8 min-w-30 flex-1 rounded-md border border-outline bg-transparent px-2 text-base text-chalk"
							/>
						</label>
						<button
							type="button"
							aria-disabled={waits}
							onClick={deny}
							className={button}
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
						role="group"
						aria-label="Answers"
						className="grid grid-cols-2 gap-2"
					>
						{ANSWERS.map(({ answer: what, label }) =>
							without[what] ? (
								<p
									key={what}
									className="flex items-center px-1 text-xs text-quiet"
								>
									{without[what]}
								</p>
							) : (
								<button
									key={what}
									ref={what === "deny" ? denyButton : undefined}
									type="button"
									data-answer={what}
									aria-disabled={waits}
									onClick={() => {
										if (settling) return;
										if (what === "deny") setDenying(true);
										else answer(what);
									}}
									className={button}
								>
									{label}
								</button>
							),
						)}
					</div>
				)}
				{(denying || scope) && (
					<p className="mt-1 text-xs/5 text-quiet low:text-xs/4">
						{denying
							? "Deny tells the agent no. What you write here goes with it."
							: scope}
					</p>
				)}
			</div>
		</section>
	);
}

/** Names and what they say, in two columns; one under the other where the card is narrow. */
function Facts({
	className,
	children,
}: {
	className?: string;
	children: ReactNode;
}) {
	return (
		<dl
			className={cn(
				"grid grid-cols-[100px_minmax(0,1fr)] gap-x-2.5 gap-y-0.5 text-sm",
				className,
			)}
		>
			{children}
		</dl>
	);
}
function Fact({ name, children }: { name: string; children: ReactNode }) {
	return (
		<>
			<dt className="text-quiet">{name}</dt>
			<dd className="flex min-h-0 min-w-0 flex-col break-words">
				{/* One item, whatever it is made of. */}
				<div className="flex min-h-0 flex-col">{children}</div>
			</dd>
		</>
	);
}

/** Less than a line more is no opening, in px. */
const A_LINE = 16;

/**
 * Text that is part of the decision and can be long. Folded, so many lines of it stand and "More" says that there is more. That
 * opens it: all of it stands, or as much as there is room for, and the button reads "Less". What is out of sight then scrolls,
 * and while some of it is below, "More" goes on to it. Where the panel has no room to give, "More" scrolls and opens nothing.
 * Nothing of a command is ever left out without a word.
 */
function Cut({
	name,
	folded,
	whenOpen,
	box: around,
	beside = false,
	className,
	children,
}: {
	name: string;
	/** The classes that say how many lines stand while it is folded, and the same under `folded:` for while it is open. */
	folded: string;
	whenOpen: string;
	/** What is around the lines: the ring stands inside the edge, clear of the words. */
	box: string;
	/** The buttons stand in the column of the names, and not under the text. */
	beside?: boolean;
	className?: string;
	children: ReactNode;
}) {
	const id = useId();
	const box = useRef<HTMLDivElement>(null);
	const button = useRef<HTMLButtonElement>(null);
	/** How high it was before it was opened. */
	const height = useRef(0);
	/** It was opened, and there was no room for it. */
	const noRoom = useRef(false);
	const [open, setOpen] = useState(false);
	const [cut, setCut] = useState({ any: false, below: false });
	useLayoutEffect(() => {
		const el = box.current;
		if (!el) return;
		const look = () => {
			const any = el.scrollHeight > el.clientHeight + 1;
			const below = any && el.scrollTop + el.clientHeight < el.scrollHeight - 2;
			// The button goes with the last line: focus stays with the text.
			if (!below && !open && document.activeElement === button.current)
				el.focus({ preventScroll: true });
			setCut((was) =>
				was.any === any && was.below === below ? was : { any, below },
			);
			// The panel has taken the room back.
			if (open && el.clientHeight < height.current + A_LINE) setOpen(false);
		};
		look();
		el.addEventListener("scroll", look, { passive: true });
		const observer = new ResizeObserver(look);
		observer.observe(el);
		return () => {
			el.removeEventListener("scroll", look);
			observer.disconnect();
		};
	});
	useLayoutEffect(() => {
		const el = box.current;
		if (!el) return;
		if (open && el.clientHeight < height.current + A_LINE) {
			noRoom.current = true;
			setOpen(false);
		} else if (!open && noRoom.current) {
			// It scrolls instead, once it is folded again: by the lines that stand, and to the last of them.
			noRoom.current = false;
			el.scrollBy({ top: el.clientHeight });
		}
	}, [open]);
	// "The agent's reason", "Command": in the middle of a name.
	const what = name.replace(/^The /, "").replace(/^./, (c) => c.toLowerCase());
	const word =
		"inline-flex min-h-(--target-min) items-center gap-0.5 rounded-sm font-sans text-xs text-chalk underline decoration-outline underline-offset-[3px] hover:decoration-chalk";
	return (
		<div
			data-open={open || undefined}
			className={cn(
				"relative flex shrink-0 flex-col data-open:min-h-0 data-open:shrink",
				className,
			)}
		>
			{/* biome-ignore lint/a11y/useSemanticElements: it is a few words that scroll, not a set of fields */}
			<div
				ref={box}
				id={id}
				role="group"
				aria-label={name}
				// What scrolls can be reached with the keyboard; what does not is no stop.
				tabIndex={cut.any ? 0 : undefined}
				className={cn(
					"focus-inside box-content min-h-0 overflow-y-auto overscroll-contain whitespace-pre-wrap break-words",
					around,
					open ? whenOpen : folded,
				)}
			>
				{children}
			</div>
			{(cut.any || open) && (
				// They never lie on the words: under the command, and beside the reason, under its name. "Less" comes where "More" was.
				<div
					className={cn(
						"flex shrink-0 gap-2",
						beside
							? "absolute right-full bottom-0 mr-2.5 w-25"
							: "flex-row-reverse px-2 pb-0.5",
						!cut.below && !open && "invisible",
					)}
				>
					<button
						ref={button}
						type="button"
						aria-expanded={open}
						aria-controls={id}
						aria-label={`${open ? "Less" : "More"} of the ${what}`}
						onClick={() => {
							height.current = box.current?.clientHeight ?? 0;
							if (open) box.current?.scrollTo({ top: 0 });
							setOpen(!open);
						}}
						className={word}
					>
						{open ? "Less" : "More"}
						{open ? (
							<ArrowUp aria-hidden className="size-3" />
						) : (
							<ArrowDown aria-hidden className="size-3" />
						)}
					</button>
					{open && cut.below && (
						// The text itself scrolls with the keyboard.
						<button
							type="button"
							tabIndex={-1}
							aria-hidden
							onClick={() =>
								box.current?.scrollBy({ top: box.current.clientHeight })
							}
							className={word}
						>
							More
							<ArrowDown aria-hidden className="size-3" />
						</button>
					)}
				</div>
			)}
		</div>
	);
}
