// The agent panel and the strip that stands for it at the canvas's foot. Both draw a session (`AgentSession`) and keep nothing of
// it: what runs, asks and answers is behind that.
import {
	Fragment,
	memo,
	useCallback,
	useContext,
	useEffect,
	useEffectEvent,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { growingButton } from "@/components/ui/button";
import { toast } from "@/components/ui/sonner";
import {
	ActivityGroup,
	AgentTurn,
	AnswerRecord,
	ArtifactCard,
	agentWords,
	allSaid,
	Composer,
	type ComposerLine,
	ComposerStrip,
	ContextTray,
	Conversation,
	EmptyConversation,
	FirstMessageNotice,
	inOneParagraph,
	LiveLine,
	type LooksUp,
	LooksUpContext,
	labelOf,
	lastWrong,
	limitsInForce,
	type MenuEntry,
	MessageField,
	MessageFromRecord,
	MissingNotice,
	mentionsIn,
	PersonMessage,
	Prose,
	RefChip,
	Referred,
	RequestCard,
	SETTLES,
	sourceSaid,
	type ToldBefore,
	TurnNote,
	TurnSummary,
	WITH_AFTER,
	WITH_BEFORE,
	WithdrawnMessage,
} from "@/design-system/components";
import { agentName } from "@/design-system/components/actors";
import { useDelayedFlag } from "@/design-system/components/useDelayedFlag";
import { markdown } from "@/design-system/markdown";
import { asHtml, copyWords } from "@/design-system/markdownCopy";
import { detectPlatform, matchesShortcut } from "@/design-system/shortcuts";
import { cn } from "@/lib/utils";
import { useShell } from "../context";
import { boundByEditor, focusKindOf, reachesStudio } from "../keys";
import { MODAL } from "../Shell";
import {
	approvedAs,
	cardOf,
	exceptionsOf,
	grantedIn,
	openedIn,
	wordsOf,
} from "./card";
import { isSame } from "./same";
import type { AgentSession, FromRecord, Part, Turn, Words } from "./session";
import type { Closed } from "./sessions";
import { clock, howOf } from "./shown";
import { summaryOf, toldBefore } from "./summary";
import {
	becauseOf,
	clockOf,
	LIMITS,
	limitsOf,
	NOT_ARRIVED,
	nameOf,
	OWN_SETTINGS,
} from "./words";

/** A clock that goes on while a turn that the person started runs or waits. */
function Live({
	turn,
	shutsDownAfter,
	untold,
	inTurn,
}: {
	turn: Turn;
	shutsDownAfter: number;
	/** Nothing is told of it at the moment: no clock goes on for what may be over. */
	untold?: boolean;
	inTurn?: boolean;
}) {
	const since = turn.stopping ?? turn.since;
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		if (since === undefined || untold) return;
		setNow(Date.now());
		const timer = window.setInterval(() => setNow(Date.now()), 1000);
		return () => window.clearInterval(timer);
	}, [since, untold]);
	if (turn.stopping !== undefined) {
		if (untold) return <LiveLine state="stopping" untold inTurn={inTurn} />;
		const passed = Math.max(0, now - turn.stopping);
		const by = clockOf(shutsDownAfter * 1000);
		return (
			<LiveLine
				state="stopping"
				// Most stops are over before anyone could read a time.
				time={passed < 3000 ? undefined : clockOf(passed)}
				note={
					inTurn === false
						? // One line, and no more room than that.
							`Studio shuts it down at ${by} if it goes on.`
						: `If it has not stopped by ${by}, Studio shuts the agent down. You need not do anything.`
				}
				inTurn={inTurn}
			/>
		);
	}
	return (
		<LiveLine
			state="running"
			starts={turn.starts}
			action={turn.action}
			doing={turn.now?.doing}
			agentSigns={turn.now?.agentSigns}
			untold={untold}
			inTurn={inTurn}
			time={
				untold
					? undefined
					: turn.since === undefined
						? turn.clock
						: clockOf(Math.max(0, now - turn.since))
			}
		/>
	);
}

/** A message as it was sent: what was attached stands over the words, for only what the person wrote is part of a sentence. */
function Sent({
	words,
	peekOf,
}: {
	words: Words;
	peekOf: AgentSession["peekOf"];
}) {
	return (
		<>
			{words.chips.length > 0 && (
				<div className="mt-0.5 mb-1 flex flex-wrap gap-1">
					{words.chips.map((chip) => (
						<RefChip key={chip.id} {...chip} inline peek={peekOf(chip)} />
					))}
				</div>
			)}
			<Referring {...words} peekOf={peekOf} />
		</>
	);
}

/** An answer is words alone. */
const refersOf = (session: AgentSession) =>
	takesWords(session) ? undefined : session.refers;

/** The words of a message, with a chip for each thing that they refer to. */
function Referring({
	text,
	mentions,
	peekOf,
}: Words & { peekOf: AgentSession["peekOf"] }) {
	let done = 0;
	const all = mentionsIn(text, mentions);
	const parts = all.map(({ from, to, mention }, n) => {
		const before = text.slice(done, from);
		const opens = WITH_AFTER.exec(before)?.[0] ?? "";
		const closes =
			WITH_BEFORE.exec(text.slice(to, all[n + 1]?.from))?.[0] ?? "";
		done = to + closes.length;
		const { id, kind, range } = mention;
		const chip = { id, kind, range, label: labelOf(mention) };
		return (
			<Fragment key={from}>
				{before.slice(0, before.length - opens.length)}
				<span className="whitespace-nowrap">
					{opens}
					<Referred mention={mention} peek={peekOf(chip)} />
					{closes}
				</span>
			</Fragment>
		);
	});
	return (
		<>
			{parts}
			{text.slice(done)}
		</>
	);
}

/** An entry that leads out of the panel, where there is something that it leads to. */
const leadsTo = (id: string, label: string, onSelect?: () => void) =>
	onSelect ? [{ id, label, onSelect }] : [];

const FROM_NEXT = "From the next turn";
/** In the place of what a session has, for as long as it takes to read that. */
const READING = "Reading…";
/** The limits of the session, and what stands with them. The tick stands at what is in force now. */
const limitsMenu = (session: AgentSession): MenuEntry[] => [
	...LIMITS.map(
		({ id, label, line }): MenuEntry => ({
			type: "radio",
			id,
			label,
			description: line,
			mark: session.chosen.limits === id ? FROM_NEXT : undefined,
			checked: !session.reads && session.limits === id,
			// What it has, it has: only what it does not have is out of reach.
			unavailable: session.limits === id ? undefined : session.cannot[id],
			onSelect: () => session.choose({ limits: id }),
		}),
	),
	// The project's network setting comes with F03: until then this only tells.
	{
		type: "note",
		id: "network",
		label: session.reads
			? "Studio is reading what this session has."
			: inForceIn(session).network,
	},
];

/** What every command of the turn that runs may do beyond the session's limits. */
const grantedNow = (session: AgentSession) =>
	session.busy && session.last ? grantedIn(session.last, session) : [];

/** What the limits and all that is allowed beyond them say together, wherever it is told. */
const inForceIn = (session: AgentSession) =>
	limitsInForce(
		session.limits,
		exceptionsOf(
			// Those with a mark end with the next turn. While none runs, that is the one that is spoken of.
			session.approvals.filter(
				({ ended, mark }) => !ended && (!mark || session.chosen.limits),
			),
			grantedNow(session),
			openedIn(session.turns, session),
		),
	);

/** Whether some of it is to be seen where the turns stand. */
function inSight(row: HTMLElement) {
	const turns = row.closest("[role=log]")?.getBoundingClientRect();
	const { top, bottom } = row.getBoundingClientRect();
	return !turns || (bottom > turns.top + 1 && top < turns.bottom - 1);
}

/** So soon after focus has moved a key was meant for what had it before, in ms. */
const LATE = 600;
/** Focus on what the last act led to, once it is drawn: the next request's heading, or the line that records the answer. */
function useGoOn(
	session: AgentSession,
	panel: React.RefObject<HTMLElement | null>,
	field: React.RefObject<HTMLElement | null>,
) {
	const { requests, at: shown, last, toTheEnd } = session;
	/** The person was in the card of a request last, with a key or the pointer: it can have gone by the time that this is asked. */
	const inCard = useRef(false);
	const request = requests[shown]?.id;
	const had = useRef(request);
	/** The record that Studio gave focus to. Whoever presses something on it is reading it, and it is theirs. */
	const gave = useRef<Element | null>(null);
	/** Whether the last thing the person did here was with a key. `:focus-visible` does not tell: what was pressed has gone. */
	const byKey = useRef(false);
	/** When Enter or Space on something else put focus in the message box, until the person does something there. */
	const gaveField = useRef<number>(undefined);
	/** The request whose card the person left by answering it: where the answer did not arrive, it is there again. */
	const left = useRef<string>(undefined);
	/** Whether the last turn is stopped, or being stopped; and whether it was when the person did something here last. */
	const stopped = useRef(false);
	const before = useRef(false);
	/** To the message box, from a button that leads there. */
	const write = useCallback(() => field.current?.focus(), [field]);
	useEffect(() => {
		const on = panel.current;
		const press = () => {
			before.current = stopped.current;
			gave.current = null;
			byKey.current = false;
		};
		/** The last thing that the person did anywhere was to press something with a key: whatever it was can lead to the message box. */
		let entered = false;
		const presses = (event: Event) => {
			entered =
				event instanceof KeyboardEvent && ["Enter", " "].includes(event.key);
		};
		// Not every engine gives focus to a button that is pressed with the pointer.
		const went = ({ target, type }: Event) => {
			inCard.current =
				(target as Element | null)?.closest("[data-slot=request-card]") != null;
			if (type === "focusin" && target === field.current && entered)
				gaveField.current = performance.now();
		};
		document.addEventListener("keydown", presses, true);
		document.addEventListener("pointerdown", presses, true);
		document.addEventListener("focusin", went, true);
		document.addEventListener("pointerdown", went, true);
		const key = (event: KeyboardEvent) => {
			before.current = stopped.current;
			byKey.current = true;
			const since = event.timeStamp - (gaveField.current ?? -LATE);
			// An Enter for what stood there before, pressed twice or held: it does not send what waits to be written on.
			if (
				event.key === "Enter" &&
				event.target === field.current &&
				(since < LATE || (event.repeat && gaveField.current !== undefined))
			) {
				gaveField.current = event.timeStamp;
				event.preventDefault();
			} else gaveField.current = undefined;
		};
		on?.addEventListener("pointerdown", press, true);
		on?.addEventListener("keydown", key, true);
		// What is dictated, or pasted from a menu, is written without a key.
		const written = () => {
			gaveField.current = undefined;
		};
		on?.addEventListener("input", written, true);
		return () => {
			document.removeEventListener("keydown", presses, true);
			document.removeEventListener("pointerdown", presses, true);
			document.removeEventListener("focusin", went, true);
			document.removeEventListener("pointerdown", went, true);
			on?.removeEventListener("input", written, true);
			on?.removeEventListener("pointerdown", press, true);
			on?.removeEventListener("keydown", key, true);
		};
	}, [panel, field]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: a new request and an end of a turn are what it waits for
	useLayoutEffect(() => {
		const go = (spot: string) => {
			const all = panel.current?.querySelectorAll<HTMLElement>(
				`[data-agent-spot~="${spot}"]`,
			);
			const to = all?.[all.length - 1];
			to?.focus({ preventScroll: true });
			gave.current = to ?? null;
			return to;
		};
		const at = document.activeElement;
		const log = panel.current?.querySelector("[role=log]");
		stopped.current = last !== undefined && isStoppedBy(last);
		const was = had.current;
		const isOver = was !== undefined && !requests.some(({ id }) => id === was);
		const isBack = request !== undefined && request === left.current;
		had.current = request;
		// Whoever was in the card goes on with what became of it. Its end can be told long after the press: somebody who has gone to
		// write or to look at something meanwhile is left there.
		const isFree =
			!at ||
			at.contains(panel.current) ||
			at.closest("[data-slot=request-card]") !== null;
		const goesOn = isOver && inCard.current && isFree;
		if (goesOn) left.current = was;
		if (goesOn) {
			// Whoever stops a turn has something to say next, and a reason that they wrote stands there already. Studio's own requests
			// wait on after a stop: that turn was not stopped by this answer.
			if (stopped.current && !before.current) {
				write();
				// What became of the turn stands at its end.
				if (byKey.current) toTheEnd();
				return;
			}
			const to = go(requests.length > 0 ? "request" : "answer");
			// Whoever goes by the keyboard has to see where they are. With the pointer, what they read further up keeps its place.
			if (to && byKey.current && !inSight(to)) toTheEnd();
		} else if (
			// The person has stayed on the record: they go on with what comes.
			(at === gave.current && at?.matches("[data-slot=answer-record]")) ||
			// Their answer did not arrive, and its request is there again.
			(isBack && isFree) ||
			// Or the request leaves the turns no room, and what they were at is not to be seen.
			(requests.length > 0 && log?.contains(at) && !log.checkVisibility())
		)
			go(requests.length > 0 ? "request" : "answer");
	}, [requests, last?.state]);
	// The card of another request is no end of the one before it, and whoever sees the one again that they had left is back there.
	useLayoutEffect(() => {
		had.current = request;
		if (request === left.current) left.current = undefined;
	}, [request]);
	return write;
}

/**
 * A question can come while the person writes a message about something else. Send would then answer it with that. So the first Send of
 * such a message only tells them, as does any within a second of the question, and the next one sends it. So does the first Send of an
 * answer that came back from another question. Whoever has written something else in its place since has seen the question.
 */
function useSend(session: AgentSession) {
	const { requests, at, last, draft, send, say } = session;
	const request = requests[at];
	const question =
		request?.about?.kind === "question" && !last?.stopping
			? request.id
			: undefined;
	const writes = draft.trim() !== "";
	const [it, setIt] = useState<{
		question?: string;
		/** The message that had been begun before the question came. */
		begun?: string;
		told?: number;
		/** The question that they have answered in the message box: they know what they write. */
		knows?: string;
	}>({ question, begun: writes ? draft : undefined });
	if (it.question !== question)
		setIt({ question, begun: writes ? draft : undefined, knows: it.knows });
	else if (
		(it.begun !== undefined || it.told !== undefined) &&
		!(writes && isStillIn(draft, it.begun))
	)
		setIt({ question, knows: it.knows });
	// Changed bit by bit it is the one that they had begun, whatever is left of its first words.
	else if (it.begun !== undefined && it.begun !== draft)
		setIt({ ...it, begun: draft });
	const came = useRef(0);
	// biome-ignore lint/correctness/useExhaustiveDependencies: it is the coming of a question that counts
	useEffect(() => {
		came.current = performance.now();
	}, [question]);
	const lines: ComposerLine[] =
		it.told === undefined ? [] : [{ id: "question", text: ASKED_MEANWHILE }];
	return {
		lines: [...lines, ...session.lines],
		send: () => {
			const now = performance.now();
			const early =
				now - came.current < SETTLES ||
				(it.told !== undefined && now - it.told < AGAIN);
			const unasked =
				early ||
				((it.begun !== undefined || session.strays) && it.told === undefined);
			// Whoever has answered it before knows what they write, but not what has come back to stand there.
			const knows = it.knows === question && !session.strays;
			if (question && !knows && unasked) {
				// Said once, it stands there: a press more does not begin the wait anew.
				if (it.told !== undefined) return;
				setIt({ ...it, told: now });
				say(ASKED_MEANWHILE);
			} else {
				if (question) setIt({ ...it, knows: question });
				send();
			}
		},
	};
}
/** Whether one change left anything of it: its beginning or its end. Where nothing was begun, all that is written stays as it is. */
const isStillIn = (draft: string, begun?: string) =>
	begun === undefined || begun[0] === draft[0] || begun.at(-1) === draft.at(-1);
/** So long, in ms, a press can be the second of a double one, and not the answer to what was just said. */
const AGAIN = 500;
const ASKED_MEANWHILE =
	"Not sent: the agent asks a question. Send again to answer it with this.";

const isStoppedBy = ({ state, stopping }: Turn) =>
	state === "stopped" || stopping !== undefined;
/** A question waits: what they write next is the answer. */
const toAnswer = ({ requests, at, last, onItsWay }: AgentSession) =>
	!onItsWay &&
	!last?.past &&
	!last?.stopping &&
	requests[at]?.about?.kind === "question";
/** For a moment after something is over. */
function useJustEnded(is: boolean) {
	const [was, setWas] = useState(is);
	useEffect(() => {
		const timer = window.setTimeout(() => setWas(is), is ? 0 : AGAIN);
		return () => window.clearTimeout(timer);
	}, [is]);
	return was && !is;
}
/**
 * The question itself, where the box takes the answer and the card is out of sight. What the card says of a secret has no room there: of
 * that one only that it is asked. They are the agent's words in a place that has Studio's: whose they are comes first, and a quotation
 * mark of its own does not end them.
 */
const askedIn = (session: AgentSession) => {
	const { requests, at, runtime } = session;
	const { subject } =
		(takesWords(session) && cardOf(requests[at], session)) || {};
	// Any width of a space is one here, as on the card.
	const words =
		subject &&
		agentWords(inOneParagraph(subject).replace(/\p{Zs}+/gu, " ")).replace(
			/[“”„"]/g,
			"'",
		);
	// Send answers this one. That others wait is said before its words, which can be cut.
	const which = requests.length > 1 ? `${at + 1} of ${requests.length} · ` : "";
	return words && `${which}${runtime.name} asks: “${words}”`;
};
/** What is written now goes to the agent as the answer to its question, and its turn goes on. */
const takesWords = (session: AgentSession) => {
	const about = session.requests[session.at]?.about;
	return (
		toAnswer(session) && about?.kind === "question" && about.takes !== undefined
	);
};
/** `alone`: the panel with the session's name is out of sight. Whose box it is says the box where there are several. */
const placeholderOf = (session: AgentSession, alone = false) => {
	const about = session.requests[session.at]?.about;
	return toAnswer(session) && about?.kind === "question"
		? // The choices are over the box.
			about.choice && !alone
			? "Or write another answer…"
			: (about.takes?.length ?? 1) > 1
				? "Write your answers to the questions…"
				: "Write your answer to the question…"
		: alone && !session.busy && session.name !== agentName(ONLY)
			? `Ask ${session.name} about your data…`
			: session.placeholder;
};
const ONLY = { number: 1, started: 1 };
/** What was asked last, in one line. */
const askedLast = ({ onItsWay, last }: AgentSession) =>
	(onItsWay ?? last?.words)?.text.trim().split("\n")[0].slice(0, 200);

/** All that goes with the message, by name. */
const attachedTo = (session: AgentSession) => [
	...(session.view ? ["Your view"] : []),
	...session.chips.map(nameOf),
];

/** All that the agent said in a turn, as it wrote it. */
const answerOf = (turn: Turn) =>
	turn.parts
		.flatMap((part) => (part.kind === "prose" ? [part.text.trim()] : []))
		.join("\n\n");
/** The same as it is taken along: outside Studio an address of the project's leads nowhere, and what Studio knows of it is lost. */
const answerSaid = (turn: Turn, looksUp?: LooksUp) => {
	const known = (uri: string) => looksUp?.known(uri);
	const text = answerOf(turn);
	return {
		text: () => sourceSaid(text, known),
		html: () => asHtml(allSaid(markdown(text), known)),
	};
};
async function copyAnswer(turn: Turn, looksUp?: LooksUp) {
	const { text, html } = answerSaid(turn, looksUp);
	try {
		await copyWords(text(), html());
		toast("Answer copied");
	} catch {
		toast("The answer could not be copied");
	}
}
async function copySummary(turn: Turn) {
	const text = document.querySelector<HTMLElement>(
		`[data-turn="${turn.n}"] [data-slot=turn-summary]`,
	);
	const because = becauseOf(turn);
	const lines = [
		turn.ended,
		...(because ? [because] : []),
		...[...(text?.querySelectorAll<HTMLElement>("[data-said]") ?? [])].map(
			(line) => `${line.dataset.said}${line.textContent}`,
		),
	];
	try {
		await copyWords(lines.join("\n"));
		toast("Summary copied");
	} catch {
		toast("The summary could not be copied");
	}
}

/** What is missing. When it is there the notice goes, and whoever was on it goes on in the message box. */
function Missing({
	missing: { waits: _, lookAgain, ...rest },
	goesOnTo,
}: {
	missing: NonNullable<AgentSession["missing"]>;
	goesOnTo: React.RefObject<HTMLElement | null>;
}) {
	const all = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		const notice = all.current;
		return () => {
			if (notice?.contains(document.activeElement)) goesOnTo.current?.focus();
		};
	}, [goesOnTo]);
	return (
		<div ref={all}>
			<MissingNotice {...rest} onLookAgain={lookAgain} />
		</div>
	);
}

function Notice({
	session,
	goesOnTo,
}: {
	session: AgentSession;
	goesOnTo: React.RefObject<HTMLElement | null>;
}) {
	const { limits, noLimits, runtime, missing } = session;
	const { first, says } = limitsOf(limits);
	const { says: network } = limitsInForce(limits);
	if (missing) return <Missing missing={missing} goesOnTo={goesOnTo} />;
	return (
		<FirstMessageNotice
			// Without limits all of it stands open, also where they were taken away here.
			key={noLimits ? "none" : "some"}
			where={runtime.where}
			terms={runtime.terms}
			may={first}
			all={[[says, network].filter(Boolean).join(" "), OWN_SETTINGS]}
			startsOpen={noLimits}
		/>
	);
}

/**
 * `Mod+.` is Stop's key, from wherever focus is, while a Stop is in sight: its tooltip names the key and no place. In the lower panel
 * and in a terminal it is theirs, and a dialog holds the window out of reach.
 */
function useStopKey({ busy, stopping, stop }: AgentSession) {
	const onKey = useEffectEvent((event: KeyboardEvent) => {
		const platform = detectPlatform();
		if (event.defaultPrevented || !matchesShortcut(event, "Mod+.", platform))
			return;
		const at = event.target;
		const kind = focusKindOf(at);
		const bound = boundByEditor(event, platform);
		// Also on macOS, where a terminal lets the other Command keys through: whoever presses it there means what runs there.
		if (kind === "terminal") return;
		if (!reachesStudio("studio", kind, platform, bound)) return;
		if (at instanceof Element && at.closest('[data-region="dock"]')) return;
		if (document.querySelector(MODAL)) return;
		const inSight = [...document.querySelectorAll("[data-slot=stop]")].some(
			(button) => button.getClientRects().length > 0,
		);
		if (!inSight) return;
		event.preventDefault();
		if (busy && !stopping) stop();
	});
	useEffect(() => {
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, []);
}

/** What was said is being read: that is said only where it takes a while. */
function Opening() {
	const late = useDelayedFlag(true, 400);
	return (
		<div className="flex flex-1 items-center justify-center text-base text-quiet">
			<p role="status">{late && "Reading what was said…"}</p>
		</div>
	);
}

/** Nobody is to take a session that cannot be read for an empty one. Why it could not be read stands at the message box. */
function Unread() {
	return (
		<div className="flex flex-1 flex-col items-center justify-center gap-1.5 px-6 text-center">
			<h3 className="text-lg font-semibold">Not read yet</h3>
			<p className="max-w-[34ch] text-balance text-base text-quiet">
				What was said in this session is kept. It comes here once Studio can
				read it.
			</p>
		</div>
	);
}

/** The limits of a turn, where the one before it had others. */
const changedLimits = (before: Turn | undefined, { limits }: Turn) =>
	limits && before?.limits && limits !== before.limits
		? limitsOf(limits).label
		: undefined;

/** The label of a model, or its ID where the runtime has not listed it. */
const modelOf = ({ runtime }: Pick<AgentSession, "runtime">, id: string) =>
	runtime.models.find((model) => model.id === id)?.label ?? id;

/** The agent panel under its header. */
const closedAs = ({ at, hadAllowed, not }: Closed) =>
	not
		? `${not.isUnsure ? "May not have been closed" : "Not closed"}. ${not.why}`
		: `Closed${hadAllowed ? " · what you allowed has ended" : ""} · ${clock(new Date(at).toISOString())}`;

/** What a press in a turn does. */
type Acts = {
	retry: (words: Words) => void;
	revoke: (approval: string) => void;
	review: () => void;
	history: () => void;
	undo: () => void;
	openArtifact: (name: string) => void;
	putReadBack: () => void;
};

/**
 * The same for as long as the panel is there, and each goes to the newest session: a turn that was drawn some letters ago still does
 * what the session does now.
 */
function useActs(session: AgentSession, write: () => void): Acts {
	const newest = useRef(session);
	useLayoutEffect(() => {
		newest.current = session;
	});
	return useMemo(
		() => ({
			retry: (words) => newest.current.retry(words),
			revoke: (approval) => newest.current.revoke(approval),
			review: () => newest.current.opens.review?.(),
			history: () => newest.current.opens.history?.(),
			undo: () => newest.current.opens.undo?.(),
			openArtifact: (name) => newest.current.opens.artifact?.(name),
			putReadBack: () => {
				newest.current.putReadBack();
				write();
			},
		}),
		[write],
	);
}

/**
 * One turn with all that stands with it. It is drawn again only where what it is given says something else. Much of that is made
 * anew with each event of the session, so it is compared by what is in it, and a function by which one it is. It is never given the
 * session, which is another one with each letter.
 */
const OneTurn = memo(function OneTurn({
	turn,
	changedTo,
	told,
	isLast,
	lastRecord,
	name,
	folder,
	runtime,
	to,
	limits,
	approvals,
	shutsDownAfter,
	untold,
	peekOf,
	readBack,
	canPutBack,
	canReview,
	canHistory,
	canUndo,
	act,
}: {
	turn: Turn;
	/** The name of its limits, where the turn before it had others. */
	changedTo?: string;
	/** What the turns before it have told in full. */
	told: ToldBefore;
	isLast: boolean;
	/** The record of it that focus goes to. */
	lastRecord?: string;
	name: string;
	folder: string;
	/** The runtime's name, and whose servers answer. */
	runtime: string;
	to: string;
	/** The name of the limits that the session has now. */
	limits: string;
	approvals: AgentSession["approvals"];
	shutsDownAfter: number;
	untold?: boolean;
	peekOf: AgentSession["peekOf"];
	/** Words that are read from the record and stand under it. */
	readBack: FromRecord | null;
	canPutBack: boolean;
	canReview: boolean;
	canHistory: boolean;
	canUndo: boolean;
	act: Acts;
}) {
	const looksUp = useContext(LooksUpContext);
	const by = { name, folder, runtime: { name: runtime } };
	const made = turn.parts.some(({ kind }) => kind === "artifact");
	const draw = (part: Part) => {
		switch (part.kind) {
			case "prose":
				return (
					<Prose key={part.id} live={part.live}>
						{part.text}
					</Prose>
				);
			case "sent":
				return (
					<PersonMessage key={part.id} time={part.at}>
						<Sent words={part.words} peekOf={peekOf} />
					</PersonMessage>
				);
			case "group":
				return (
					<ActivityGroup
						key={part.id}
						label={part.label}
						time={part.time}
						rows={part.rows.map(({ preset, ran, read: _, ...row }) => ({
							...row,
							isCommand: ran !== undefined,
							how: howOf(row, preset, limits),
						}))}
						endedTheTurn={
							turn.state === "failed" &&
							part === lastWrong(turn.parts.filter((p) => p.kind === "group"))
						}
					/>
				);
			case "record": {
				const { choices, ...words } = wordsOf(part.of, by);
				const { about } = part.of;
				// What there was to choose from, with what the agent said of it: the answer alone does not tell why.
				if (choices && about?.kind === "question")
					words.subject = about.asks.join("\n\n");
				const approval = approvals.find(({ id }) => id === part.approval);
				const inForce = approval !== undefined && !approval.ended;
				return (
					<AnswerRecord
						key={part.id}
						said={part.said}
						saidAfter={
							part.approval && !inForce ? "no longer in force" : part.saidAfter
						}
						asked={{
							...words,
							facts: part.approval
								? [
										...words.facts,
										{
											name: inForce ? "Allowed" : "Was allowed",
											value: approvedAs(
												{
													...part.of,
													ended: !inForce,
													mark: approval?.mark,
												},
												by,
											).covers,
										},
									]
								: words.facts.filter(({ isNow }) => !isNow),
							reason: part.of.reason,
						}}
						answer={part.answer}
						why={part.why}
						whyAs={part.whyAs}
						doubt={part.doubt}
						note={part.note}
						whyNotSent={part.whyNotSent}
						onRevoke={
							inForce ? () => act.revoke(part.approval as string) : undefined
						}
						last={part.id === lastRecord}
					/>
				);
			}
			case "note":
				return <TurnNote key={part.id}>{part.text}</TurnNote>;
			case "artifact":
				return (
					<ArtifactCard
						key={part.id}
						name={part.name}
						version={
							part.from ? `${part.from} → ${part.version}` : part.version
						}
						made={`Changed by ${name}`}
						isOwn
						thumbnail={part.thumbnail}
						onOpen={() => act.openArtifact(part.name)}
					/>
				);
		}
	};
	return (
		// Closer to its own summary than the next question is.
		<div data-turn={turn.n} className="not-first:mt-4">
			{changedTo && (
				<p
					data-slot="turn-limits"
					className="mb-2 text-center text-sm text-quiet"
				>
					From here on: {changedTo}
				</p>
			)}
			<PersonMessage time={turn.at}>
				<Sent words={turn.words} peekOf={peekOf} />
			</PersonMessage>
			<AgentTurn name={name} turn={turn.n}>
				{turn.parts.map(draw)}
				{/* What waits for the person is the card right below: no line says so again. */}
				{turn.state === "running" && (
					<Live turn={turn} shutsDownAfter={shutsDownAfter} untold={untold} />
				)}
				{turn.ended && (
					<TurnSummary
						ended={turn.ended}
						because={becauseOf(turn)}
						lines={summaryOf(turn, to, by, told)}
						last={isLast}
						failed={turn.state === "failed"}
						onReview={canReview ? act.review : undefined}
						onRetry={
							turn.state === "failed" && isLast
								? () => act.retry(turn.words)
								: undefined
						}
						onUndo={canUndo && made ? act.undo : undefined}
						answer={answerOf(turn) ? answerSaid(turn, looksUp) : undefined}
						menu={[
							...leadsTo(
								"review",
								"Review",
								!canReview ||
									summaryOf(turn, to, by).some(({ isNothing }) => isNothing)
									? undefined
									: act.review,
							),
							...leadsTo(
								"history",
								"Show in History",
								canHistory ? act.history : undefined,
							),
							...leadsTo(
								"undo",
								"Undo…",
								canUndo && made ? act.undo : undefined,
							),
							...(answerOf(turn)
								? [
										{
											id: "copy-answer",
											label: "Copy the answer",
											onSelect: () => copyAnswer(turn, looksUp),
										},
									]
								: []),
							{
								id: "copy",
								label: "Copy the summary",
								onSelect: () => copySummary(turn),
							},
						]}
					/>
				)}
				{turn.after?.map(draw)}
			</AgentTurn>
			{readBack && (
				<MessageFromRecord
					mayHaveArrived={readBack.mayHaveArrived}
					record={readBack.record}
					sentSince={readBack.sentSince}
					onPutBack={canPutBack ? act.putReadBack : undefined}
					words={readBack.words.text}
					attached={readBack.words.chips.map(nameOf)}
				/>
			)}
		</div>
	);
}, isSame);

export function AgentPanel({
	session,
	closing = false,
	closed,
	onClose,
}: {
	session: AgentSession;
	/** It takes a while to close it. */
	closing?: boolean;
	/** What came of closing it here, as long as it has not gone on since. */
	closed?: Closed;
	onClose?: () => void;
}) {
	const { shown } = useShell();
	const panel = useRef<HTMLDivElement>(null);
	const field = useRef<HTMLTextAreaElement>(null);
	const write = useGoOn(session, panel, field);
	const sending = useSend(session);
	const act = useActs(session, write);
	const { turns, requests, at, last, held, onItsWay, opens } = session;
	const before = useMemo(() => toldBefore(turns), [turns]);
	const attaches = session.attaches !== false;
	/** Words are all that an answer takes. What is attached stays, and goes with the next message. */
	const tellsMore = attaches && !takesWords(session);
	/** With the last request the message box grows again, under a pointer that has just pressed: its second press is for nothing there. */
	const isFresh = useJustEnded(requests.length > 0);
	const request = requests[at];
	const card = request && cardOf(request, session);
	const count =
		turns.reduce(
			(n, turn) => n + 1 + turn.parts.length + (turn.ended ? 1 : 0),
			0,
		) +
		(held ? 1 : 0) +
		(closed ? 1 : 0) +
		(onItsWay ? 1 : 0);
	const records = last?.parts.filter((part) => part.kind === "record") ?? [];
	const lastRecord =
		last?.state === "running" || last?.state === "waiting"
			? records.at(-1)?.id
			: undefined;
	/** The limits that the session has now. */
	const now = limitsOf(session.limits);
	const inForce = inForceIn(session);
	const viewNote = session.view
		? `The agent can read what is open in your ${session.tabs.length === 1 ? "tab" : `${session.tabs.length} tabs`}, and what you have selected.`
		: `The agent cannot see your tabs or what you have selected.${session.chips.length > 0 ? " What is attached goes with this message all the same." : ""}`;
	const modelMenu = useMemo(
		(): MenuEntry[] => [
			...session.runtime.models.map(
				({ id, label }): MenuEntry => ({
					type: "radio",
					id,
					label,
					mark: session.chosen.model === id ? FROM_NEXT : undefined,
					checked: session.model === id,
					onSelect: () => session.choose({ model: id }),
				}),
			),
			...(session.runtime.noModels
				? ([
						{
							type: "note",
							id: "no-models",
							label: `Studio could not read which models there are. ${session.runtime.noModels}`,
						},
					] as const)
				: []),
		],
		[
			session.runtime.models,
			session.runtime.noModels,
			session.model,
			session.chosen.model,
			session.choose,
		],
	);
	useStopKey(session);
	return (
		<div ref={panel} data-slot="agent-panel" className="h-full">
			<Conversation
				count={count}
				sent={session.sent}
				short={shown.agent.short}
				request={
					request &&
					card && (
						<RequestCard
							{...card}
							id={request.id}
							after={request.after}
							place={{
								at: at + 1,
								of: requests.length,
								onPrevious: () =>
									session.setAt((at + requests.length - 1) % requests.length),
								onNext: () => session.setAt((at + 1) % requests.length),
							}}
							reason={request.reason}
							// One and the same answer: what it says of it stands where the hand is.
							earlier={
								session.notArrived?.[request.id] &&
								request.earlier === NOT_ARRIVED
									? undefined
									: request.earlier
							}
							onAnswer={(what, why, choice) =>
								session.answer(request, what, why, choice)
							}
							going={session.answering?.has(request.id)}
							failed={session.notArrived?.[request.id]}
							onReason={(why) => session.writeReason(request, why)}
							reasonGoes={session.reasonComesBack ? "box" : "record"}
						/>
					)
				}
				notice={
					(session.first || session.missing) && (
						<Notice session={session} goesOnTo={field} />
					)
				}
				composer={
					<Composer
						label={`Write to ${session.name}`}
						tray={
							tellsMore && (
								<div className={isFresh ? "pointer-events-none" : undefined}>
									<ContextTray
										view={{
											on: session.view,
											onChange: session.setView,
											tabs: session.tabs,
											note: viewNote,
										}}
										chips={session.chips.map((chip) => ({
											...chip,
											peek: session.peekOf(chip),
											onPinnedChange: chip.following
												? (pinned: boolean) => session.pin(chip.id, pinned)
												: undefined,
										}))}
										onRemove={session.remove}
										offered={session.offered}
										rows={requests.length > 0 ? 1 : 2}
									/>
								</div>
							)
						}
						attachOff={takesWords(session)}
						attach={[
							...(session.refers
								? [
										{
											id: "project",
											label: "From the project…",
											shortcut: "@",
											refers: true as const,
										},
									]
								: []),
							...(attaches
								? [
										...(session.refers
											? []
											: leadsTo(
													"project",
													"From the project…",
													opens.projectFiles,
												)),
										...leadsTo(
											"computer",
											"From this computer…",
											opens.computerFiles,
										),
										...(session.view
											? []
											: leadsTo(
													"view",
													"Your view, with this message only",
													opens.viewOnce,
												)),
									]
								: []),
						]}
						attached={tellsMore ? attachedTo(session) : []}
						over={session.isRead || session.unread}
						lines={sending.lines}
						preset={{
							label: session.reads ? READING : now.label,
							beyond: session.reads ? undefined : inForce.beyond,
							noLimits: session.noLimits,
							entries: limitsMenu(session),
							permissions: session.reads
								? undefined
								: {
										limits: {
											label: now.label,
											says: [
												now.says,
												inForce.says ?? [],
												`What the agent reads goes to ${session.runtime.to}.`,
												OWN_SETTINGS,
											].flat(),
											next:
												session.chosen.limits &&
												limitsOf(session.chosen.limits).label,
										},
										untilTurnEnds: grantedNow(session),
										untilClosed: openedIn(session.turns, session),
										approved: session.approvals.map((one) => ({
											...one,
											...approvedAs(one, session),
											onRevoke: () => session.revoke(one.id),
										})),
										workspace: attaches
											? [
													{
														id: "view",
														label: "Agent sees your view",
														note: viewNote,
														on: session.view,
														onChange: session.setView,
													},
												]
											: [],
									},
						}}
						model={{
							label: session.reads
								? READING
								: modelOf(session, session.model) || session.runtime.name,
							runtime: session.runtime.head ?? session.runtime.name,
							entries: modelMenu,
						}}
						onStop={session.busy ? session.stop : undefined}
						stopping={session.stopping}
						onSend={sending.send}
						unavailable={session.unavailable}
						meaning={session.meaning}
					>
						<MessageField
							ref={field}
							value={session.draft}
							onChange={session.setDraft}
							label={`Message to ${session.name}`}
							placeholder={placeholderOf(session)}
							refers={refersOf(session)}
						/>
					</Composer>
				}
			>
				{session.opening ? (
					<Opening />
				) : session.unread ? (
					<Unread />
				) : turns.length === 0 ? (
					<EmptyConversation
						example={opens.example}
						onExample={() => {
							session.setDraft(opens.example ?? "");
							write();
						}}
					/>
				) : (
					turns.map((turn, i) => {
						const readBack =
							session.readBack?.after === turn.n ? session.readBack : null;
						return (
							<OneTurn
								key={turn.n}
								turn={turn}
								changedTo={changedLimits(turns[i - 1], turn)}
								told={before[i]}
								isLast={turn === last}
								lastRecord={turn === last ? lastRecord : undefined}
								name={session.name}
								folder={session.folder}
								runtime={session.runtime.name}
								to={session.runtime.to}
								limits={now.label}
								approvals={session.approvals}
								shutsDownAfter={session.shutsDownAfter}
								untold={session.untold}
								peekOf={session.peekOf}
								readBack={readBack}
								// Else they wait to be sent already.
								canPutBack={
									readBack !== null && !held?.text.includes(readBack.words.text)
								}
								canReview={opens.review !== undefined}
								canHistory={opens.history !== undefined}
								canUndo={opens.undo !== undefined}
								act={act}
							/>
						);
					})
				)}
				{/* It is there before it has something to say, so that a screen reader says what comes into it. */}
				<div
					role="status"
					data-slot="session-closed"
					className="mt-4 text-center text-sm text-quiet empty:sr-only"
				>
					{closed ? closedAs(closed) : closing && !session.busy && "Closing…"}
					{closed?.not && (
						<button
							type="button"
							onClick={() => {
								onClose?.();
								// The button goes away.
								write();
							}}
							className={cn(growingButton({ size: "sm" }), "ml-2")}
						>
							Try again
						</button>
					)}
				</div>
				{onItsWay && (
					<PersonMessage time="now" state="sending">
						<Sent words={onItsWay} peekOf={session.peekOf} />
					</PersonMessage>
				)}
				{held && (
					<PersonMessage
						time=""
						state="held"
						onEdit={() => {
							session.editHeld();
							write();
						}}
						onWithdraw={() => {
							session.withdraw();
							write();
						}}
					>
						<Sent words={held} peekOf={session.peekOf} />
					</PersonMessage>
				)}
				{session.withdrawn && (
					<WithdrawnMessage
						onPutBack={() => {
							session.putBack();
							write();
						}}
					/>
				)}
			</Conversation>
		</div>
	);
}

/** The same message at the canvas's foot, where one main region shows at a time. */
export function AgentStrip({ session }: { session: AgentSession }) {
	const { shown, setMain, openAgentAt } = useShell();
	const { last, requests, busy, onItsWay } = session;
	/** The turn that ran here: how it ended is said here too, until the next one or until the person is in the agent's half. */
	const [ran, setRan] = useState<number>();
	const here = shown.main === "canvas";
	useEffect(() => {
		if (!here) setRan(undefined);
		else if (busy) setRan(last?.n);
	}, [here, busy, last?.n]);
	const ended =
		last && !busy && last.n === ran && last.ended
			? `${last.ended}${last.forced ? " · your next message restarts the agent" : ""}`
			: undefined;
	useStopKey(session);
	const sending = useSend(session);
	/** The card would say it, and is out of sight. */
	const failed =
		requests[session.at] && session.notArrived?.[requests[session.at].id];
	const field = useRef<HTMLTextAreaElement>(null);
	// What has to be read before the first message comes with the person who goes to write one, and stays: until then the canvas has
	// its room, and from then on nothing on it moves under the pointer.
	const [writes, setWrites] = useState(false);
	useEffect(() => {
		if (!here) setWrites(false);
	}, [here]);
	return (
		<div>
			<ComposerStrip
				onFocus={() => setWrites(true)}
				label={`Write to ${session.name}`}
				attached={
					session.attaches === false || takesWords(session)
						? undefined
						: attachedTo(session)
				}
				lines={
					failed
						? [{ id: "failed", text: failed, wrong: true }, ...sending.lines]
						: sending.lines
				}
				added={session.added}
				onAttached={() => setMain("agent")}
				notice={
					(session.first || session.missing) &&
					(writes || session.draft.trim()) && (
						<Notice session={session} goesOnTo={field} />
					)
				}
				live={
					last && session.busy ? (
						<Live
							turn={last}
							shutsDownAfter={session.shutsDownAfter}
							untold={session.untold}
							inTurn={false}
						/>
					) : (
						onItsWay && <p className="text-quiet">Sending…</p>
					)
				}
				asked={requests.length > 0 ? undefined : askedLast(session)}
				onShowTurn={
					// Of one that stops the line has more to say, and there is nothing yet to go to.
					session.stopping
						? undefined
						: () => openAgentAt(busy ? "live" : ended ? "answer" : "composer")
				}
				onStop={session.busy ? session.stop : undefined}
				stopping={session.stopping}
				ended={ended}
				waiting={
					askedIn(session) ??
					(requests.length > 1
						? `${requests.length} requests waiting`
						: requests[0] && wordsOf(requests[0], session).title)
				}
				// The request is what "Show" is about: its heading has focus, and not the message.
				onShow={() => openAgentAt("request")}
				onSend={sending.send}
				unavailable={session.unavailable}
				meaning={session.meaning}
			>
				<MessageField
					ref={field}
					value={session.draft}
					onChange={session.setDraft}
					label={`Message to ${session.name}`}
					placeholder={placeholderOf(session, true)}
					refers={refersOf(session)}
				/>
			</ComposerStrip>
		</div>
	);
}
