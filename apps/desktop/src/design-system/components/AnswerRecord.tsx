// What became of a request (docs/design/workspace-interaction.md, section 4): "You denied this · 21:39", and what had been asked
// for. The card has gone by then, and what was denied, cancelled or withdrawn stands nowhere else: the line names it, and opens
// to all that the card had said of it.
import { ChevronRight } from "lucide-react";
import { type ReactNode, useRef } from "react";
import { growingButton } from "@/components/ui/button";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";
import {
	AgentCommand,
	AgentLine,
	AgentText,
	firstLine,
	inOneParagraph,
} from "./AgentText";
import { AGENT_SAYS, CommandAgain } from "./LongText";
import { Difference, type RequestCardProps } from "./RequestCard";

export type AnswerRecordProps = {
	/** What became of it, and when: "You allowed this once · 07:11", "Cancelled: you stopped the turn · 07:12". */
	said: string;
	/** Where the words go on after what was asked for: "You took back your approval of pip install … · 21:52". */
	saidAfter?: string;
	/** What had been asked for, as the card had it. */
	asked: Pick<
		RequestCardProps,
		"subject" | "subjectName" | "change" | "facts" | "reason"
	>;
	/** What the person gave as the reason for a denial. */
	why?: string;
	/** A reason that they had written and that went to nobody: the turn ended first, or they allowed it after all. */
	whyNotSent?: string;
	/** Takes back an approval for the session, for as long as it is one. */
	onRevoke?: () => void;
	/** The newest one is where focus goes. */
	last?: boolean;
};

/**
 * The words and the first line of the command, cut to one line; where the words leave too little of it in sight the command has
 * the next line to itself. Focus goes to the record and not to what opens it: an Enter that comes late does nothing.
 */
export function AnswerRecord({
	said,
	saidAfter,
	asked: { subject, subjectName, change, facts, reason },
	why,
	whyNotSent,
	onRevoke,
	last = false,
}: AnswerRecordProps) {
	const opener = useRef<HTMLButtonElement>(null);
	const what = subject ?? change?.path ?? "";
	const name = subjectName ?? (subject === undefined ? "Change" : "Command");
	return (
		// biome-ignore lint/a11y/useSemanticElements: a fieldset would head the group with a legend that nobody should see
		<div
			role="group"
			aria-label={
				saidAfter
					? `${said} ${firstLine(what)} ${saidAfter}`
					: `${said}: ${firstLine(what)}`
			}
			data-slot="answer-record"
			data-agent-spot={last ? "answer" : undefined}
			tabIndex={-1}
			className="my-1 -ml-2 rounded-md text-sm text-quiet"
		>
			<Collapsible>
				<CollapsibleTrigger
					ref={opener}
					className="group flex min-h-(--target-min) w-full flex-wrap items-baseline gap-x-2 rounded-md px-2 py-0.5 text-left hover:bg-fill hover:text-chalk"
				>
					<span>{said}</span>
					<span className="flex min-w-[min(100%,144px)] flex-1 items-center gap-1.5">
						<span className="min-w-0 truncate font-mono text-xs">
							<AgentLine>{what}</AgentLine>
						</span>
						{saidAfter && <span className="shrink-0">{saidAfter}</span>}
						<ChevronRight
							aria-hidden
							className="size-3 shrink-0 transition-transform group-data-[state=open]:rotate-90"
						/>
					</span>
				</CollapsibleTrigger>
				<CollapsibleContent>
					<div className="mt-0.5 mb-2 ml-2.5 grid gap-1.5 border-line-2 border-l pl-3.5">
						<CommandAgain name={name} lines={12}>
							{change ? (
								<Difference {...change} />
							) : (
								<AgentCommand>{what}</AgentCommand>
							)}
						</CommandAgain>
						<dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2.5 gap-y-0.5">
							{facts.map(({ name, value, full }) => (
								<About key={name} name={name}>
									<AgentText>{value}</AgentText>
									{full && (
										<span className="block break-all font-mono text-xs/[18px]">
											<AgentText>{full}</AgentText>
										</span>
									)}
								</About>
							))}
							{why && <About name="Your reason">{why}</About>}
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
		</div>
	);
}

function About({ name, children }: { name: string; children: ReactNode }) {
	return (
		<>
			<dt>{name}</dt>
			<dd className="min-w-0 whitespace-pre-wrap break-words text-chalk">
				{children}
			</dd>
		</>
	);
}
