// What became of a request (docs/design/workspace-interaction.md, section 4): "You denied this · 21:39", and what had been asked
// for. The card has gone by then, and what was denied, cancelled or withdrawn stands nowhere else: the line names it, and opens
// to all that the card had said of it.
import { ChevronRight } from "lucide-react";
import { type ReactNode, useId, useRef } from "react";
import { growingButton } from "@/components/ui/button";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";
import {
	AgentLine,
	AgentText,
	firstLine,
	inOneParagraph,
	signsOfRequest,
	signsSay,
	WhoseSigns,
} from "./AgentText";
import { AGENT_SAYS, CommandAgain } from "./LongText";
import {
	CODE_FACT,
	Differences,
	Lead,
	type RequestCardProps,
	Subject,
} from "./RequestCard";
import { showWhole } from "./showWhole";

/** An Enter that was meant for the answer comes within this time of it, in ms. */
const LATE = 1000;

export type AnswerRecordProps = {
	/** What became of it, and when: "You allowed this once · 07:11", "Cancelled: you stopped the turn · 07:12". */
	said: string;
	/** Where the words go on after what was asked for: "You revoked your approval of pip install … · 21:52". */
	saidAfter?: string;
	/** What had been asked for, as the card had it. */
	asked: Pick<
		RequestCardProps,
		| "says"
		| "subject"
		| "subjectName"
		| "headed"
		| "prose"
		| "changes"
		| "facts"
		| "agentSigns"
		| "reason"
	> & {
		/** All of it in one line, where its first line would leave out what matters: "use the network; write in /data/shared". */
		inLine?: string;
	};
	/** What they answered to a question, in their own words, where that is more than `said` has. */
	answer?: string;
	/** What the person gave as the reason for a denial. Its first line is in sight, for it tells two denials of one command apart. */
	why?: string;
	/** What the agent was told of it in the person's name, where that is more than the reason. Nothing is said for them unseen. */
	whyAs?: string;
	/**
	 * What Studio cannot vouch for: "It is not known whether the agent got this answer: …". It is in sight always, for whoever does
	 * not open the record would take the answer as given.
	 */
	doubt?: string;
	/** What else came of the answer, and asks for nothing: "This also revoked your approval for the session." */
	note?: string;
	/** A reason that they had written and that went to nobody: the turn ended first, or they allowed it after all. */
	whyNotSent?: string;
	/** Takes back an approval for the session, for as long as it is one. */
	onRevoke?: () => void;
	/** The newest one is where focus goes. */
	last?: boolean;
};

/**
 * The words and the first line of the command, cut to one line; where the words leave too little of it in sight the command has
 * the next line to itself. Focus goes to the record and not to what opens it: an Enter that comes late does nothing, and one that
 * comes a second after that opens it.
 */
export function AnswerRecord({
	said,
	saidAfter,
	asked: {
		says,
		subject,
		subjectName,
		prose,
		headed,
		changes,
		facts,
		agentSigns,
		reason,
		inLine,
	},
	answer,
	why,
	whyAs,
	doubt,
	note,
	whyNotSent,
	onRevoke,
	last = false,
}: AnswerRecordProps) {
	const root = useRef<HTMLDivElement>(null);
	const opener = useRef<HTMLButtonElement>(null);
	const came = useRef(0);
	const noteId = useId();
	const more = doubt || note;
	const what = subject ?? changes?.map(({ path }) => path).join(", ") ?? "";
	const line = inLine ?? says ?? what;
	const name = subjectName ?? (subject === undefined ? "Change" : "Command");
	/** What the card said of hidden parts stays on record, by the texts as they stand here. */
	const signs = signsOfRequest({
		says,
		subject,
		subjectName: name,
		changes,
		facts,
		agentSigns,
	});
	return (
		// biome-ignore lint/a11y/useSemanticElements: a fieldset would head the group with a legend that nobody should see
		<div
			ref={root}
			role="group"
			aria-describedby={more && noteId}
			aria-label={
				saidAfter
					? `${said} ${firstLine(line)} ${saidAfter}`
					: `${said}: ${firstLine(line)}`
			}
			data-slot="answer-record"
			data-agent-spot={last ? "answer" : undefined}
			tabIndex={-1}
			onFocus={(event) => {
				if (event.target === root.current) came.current = Date.now();
			}}
			onKeyDown={(event) => {
				if (event.target !== root.current || event.repeat) return;
				if (event.key !== "Enter" && event.key !== " ") return;
				event.preventDefault();
				if (Date.now() - came.current < LATE) return;
				opener.current?.focus({ preventScroll: true });
				opener.current?.click();
			}}
			className="my-1 -ml-2 rounded-md text-sm text-quiet"
		>
			<WhoseSigns value={signs.by}>
				<Collapsible onOpenChange={(open) => open && showWhole(root.current)}>
					<CollapsibleTrigger
						ref={opener}
						aria-describedby={more && noteId}
						className="group flex min-h-(--target-min) w-full flex-wrap items-baseline gap-x-2 rounded-md px-2 py-0.5 text-left hover:bg-fill hover:text-chalk"
					>
						<span className="text-base/5">{said}</span>
						{/* As high with the words after the command as without: what is said later of an approval moves nothing under it. */}
						<span className="flex min-h-[1lh] min-w-[min(100%,144px)] flex-1 items-center gap-1.5">
							<span
								className={cn(
									"min-w-0",
									inLine ? "line-clamp-3 break-words" : "truncate",
									!prose && !says && "font-mono text-xs",
								)}
							>
								<AgentLine>{line}</AgentLine>
							</span>
							{saidAfter && <span className="shrink-0">{saidAfter}</span>}
							<ChevronRight
								aria-hidden
								className="size-3 shrink-0 transition-transform group-data-[state=open]:rotate-90"
							/>
						</span>
						{(answer || why) && (
							<span
								data-slot="answer-why"
								className="w-full truncate group-data-[state=open]:hidden"
							>
								{answer
									? `“${firstLine(answer)}”`
									: `Your reason: ${firstLine(why ?? "")}`}
							</span>
						)}
					</CollapsibleTrigger>
					{more && (
						<div id={noteId} className="mt-0.5 mb-1 px-2">
							{doubt && (
								<p data-slot="answer-note" className="text-chalk">
									{doubt}
								</p>
							)}
							{note && <p data-slot="answer-note">{note}</p>}
						</div>
					)}
					<CollapsibleContent>
						<div className="mt-0.5 mb-2 ml-2.5 grid gap-1.5 border-line-2 border-l pl-3.5">
							{says && (
								<p className="text-chalk">
									<AgentText prose>{says}</AgentText>
								</p>
							)}
							{(what || !says) && (
								<CommandAgain name={name} lines={12}>
									{changes ? (
										<Differences changes={changes} />
									) : (
										<Subject headed={headed} prose={prose}>
											{what}
										</Subject>
									)}
								</CommandAgain>
							)}
							{signs.any && (
								<p data-slot="hidden-parts">{signsSay(signs, true)}</p>
							)}
							<dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2.5 gap-y-0.5">
								{facts.map(({ name, lead, value, full, mono, printed }) => (
									<About key={name} name={name} mono={mono}>
										<Lead>{lead}</Lead>
										<AgentText prose={printed}>{value}</AgentText>
										{full && (
											<span className="block break-all font-mono text-xs/[18px]">
												<AgentText>{full}</AgentText>
											</span>
										)}
									</About>
								))}
								{answer && <About name="Your answer">{answer}</About>}
								{why && <About name="Your reason">{why}</About>}
								{whyAs && <About name="In your name">{whyAs}</About>}
								{whyNotSent && (
									<About name="Your reason, not sent">{whyNotSent}</About>
								)}
							</dl>
							{reason && (
								<div>
									<p className="text-chalk">{AGENT_SAYS}</p>
									<p className="mt-0.5 break-words border-line-2 border-l-2 pl-2.5">
										<AgentText prose>{inOneParagraph(reason)}</AgentText>
									</p>
								</div>
							)}
							{onRevoke && (
								<button
									type="button"
									aria-label={`Revoke: ${firstLine(what)}`}
									onClick={() => {
										// The button goes with the approval: focus stays with the record.
										opener.current?.focus({ preventScroll: true });
										onRevoke();
									}}
									className={cn(
										growingButton({ size: "sm" }),
										"mt-0.5 justify-self-start",
									)}
								>
									Revoke
								</button>
							)}
						</div>
					</CollapsibleContent>
				</Collapsible>
			</WhoseSigns>
		</div>
	);
}

function About({
	name,
	mono,
	children,
}: {
	name: string;
	mono?: boolean;
	children: ReactNode;
}) {
	return (
		<>
			<dt>{name}</dt>
			<dd
				className={cn(
					"min-w-0 whitespace-pre-wrap break-words text-chalk",
					mono && CODE_FACT,
				)}
			>
				{children}
			</dd>
		</>
	);
}
