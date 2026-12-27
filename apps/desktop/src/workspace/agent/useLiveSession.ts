// A session of the service's as the panel takes it: what `live.ts` follows, with what the person does to it, and their message.
// The service decides: an answer, a message or a stop counts here once its event has come, and until then it is on its way.
import {
	useCallback,
	useEffect,
	useEffectEvent,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import type { AgentFailure } from "@/agent-bridge/client";
import {
	approvalsEnded,
	type ComposerLine,
	type RequestAnswer,
} from "@/design-system/components";
import {
	draftOf,
	edited,
	gone,
	learned,
	putBefore,
	type SaidOfWords,
	saying,
	type Told,
	taken,
	wholly,
} from "../returnedWords";
import { type Followed, stateOf } from "./follow";
import {
	type AgentRoutes,
	getsNext,
	type LiveSession,
	TOLD_WITHIN,
} from "./live";
import type {
	AgentSession,
	Choice,
	FromRecord,
	Request,
	Turn,
	Words,
} from "./session";
import { ANSWERS, approvedIn, turnsOf, waitingOf } from "./shown";
import {
	ALREADY_SENT,
	askedIn,
	cannotHave,
	endedAs,
	endingWith,
	fromNextTurn,
	HELD_ALREADY,
	linesFor,
	maybeSent,
	UNCHECKED,
} from "./telling";
import { ENDED, limitsOf, START, strictness } from "./words";

/** The bridge's names of the answers, by the panel's. */
const OPTIONS = Object.fromEntries(
	Object.entries(ANSWERS).map(([option, answer]) => [answer, option]),
) as Record<RequestAnswer, string>;

/** What went wrong, and whether it may have been done all the same: by this try, or by one before it whose answer was lost. */
type Failed = AgentFailure & { unsure: boolean };
/**
 * Where no answer came the service may have done it: the same is asked again, while it is still what the person wants. Only for what
 * it does once however often it is asked. That is not so for Stop: a second one would end the turn that has begun since. Rejects
 * with a `Failed`.
 */
const TRIES = 3;
const BETWEEN = 700;
async function surely<Answer>(
	ask: () => Promise<Answer>,
	still = () => true,
): Promise<Answer> {
	let unsure = false;
	for (let tries = 1; ; tries++)
		try {
			return await ask();
		} catch (error) {
			const failure = error as AgentFailure;
			unsure ||= failure.status === null;
			const failed = () => ({ ...reasoned(failure), unsure });
			if (failure.status !== null || tries === TRIES) throw failed();
			await new Promise((go) => setTimeout(go, BETWEEN));
			if (!still()) throw failed();
		}
}
const reasoned = (failure: AgentFailure): AgentFailure => ({
	status: failure.status ?? null,
	code: failure.code ?? null,
	detail: failure.detail || String(failure),
	record: failure.record ?? null,
});
/** The same for what is asked once. */
const once = (error: AgentFailure): never => {
	throw { ...reasoned(error), unsure: error.status === null };
};
/** `not`: what is so where the service refused it. `unknown`: what is not known where it may have done it. */
const wentWrong = (error: Failed, not: string, unknown: string) =>
	`${error.unsure ? `Studio does not know whether ${unknown}` : not}: ${error.detail}`;
/** The service does not have the session at hand: it is to be opened again. */
const isShut = ({ code }: AgentFailure) =>
	code === "session_closed" || code === "unknown_session";

/** The last value that said something else: what is drawn from it is not drawn again for each piece of the agent's words. */
function useSame<Value>(value: Value): Value {
	const kept = useRef({ value, as: "" });
	const as = JSON.stringify(value);
	if (kept.current.as !== as) kept.current = { value, as };
	return kept.current.value;
}

type Going = { id: string; words: Words; after?: string; answers?: string };
/** What did not work, until the next thing that the person does or, where it was not known, until this has been told. */
type Trouble = {
	text: string;
	until?: (now: Followed) => boolean;
	/** The request that it is about, where the person looks at another one. */
	at?: string;
};
const NONE: AgentSession["chips"] = [];
const nothing = () => {};

export type LiveSessionProps = {
	live: LiveSession;
	routes: AgentRoutes;
	name: string;
	/** The project's folder. */
	folder: string;
	runtime: Omit<AgentSession["runtime"], "models">;
	/** The project lets its sessions have No limits. */
	fullAllowed: boolean;
	/** The session is closed: opens it again to go on with it, and answers with the ID to send to. */
	reopen: () => Promise<string>;
	/** Tells assistive technology. */
	say: (words: string) => void;
};

export function useLiveSession({
	live,
	routes,
	name,
	folder,
	runtime,
	fullAllowed,
	reopen,
	say,
}: LiveSessionProps): AgentSession {
	const { session, approvals, listed, view, link, failure } =
		useSyncExternalStore(live.subscribe, live.get);
	const { id } = live;
	const place = useMemo(() => ({ folder, approvals }), [folder, approvals]);
	const requests = useSame(
		useMemo(() => waitingOf(session, place), [session, place]),
	);
	/**
	 * The request that the person sees, or has turned to. One that is over leaves the place to the first, and one that comes takes it
	 * from none: an answer that did not arrive brings back a request that was before this one.
	 */
	const [turnedTo, setTurnedTo] = useState<string>();
	const at = Math.max(
		0,
		requests.findIndex(({ id }) => id === turnedTo),
	);
	const sees = requests[at]?.id;
	if (sees !== turnedTo) setTurnedTo(sees);
	const lookedAt = useRef<string>(undefined);
	useEffect(() => {
		lookedAt.current = requests[at]?.id;
	});

	const [writing, setWriting] = useState(() => draftOf());
	const draft = writing.text;
	/** A message that has gone out, until the service tells what became of it. `after`: it answers a question, and goes when its turn ends. */
	const [going, setGoing] = useState<Going | null>(null);
	/** The same as it is at this moment: a second press can come before that is drawn. */
	const out = useRef<Going | null>(null);
	const goes = useCallback((next: Going | null) => {
		out.current = next;
		setGoing(next);
	}, []);
	/** Messages whose words went back into the box before the service told what became of them, by their IDs. */
	const gaveBack = useRef(
		new Map<string, { text: string; said: SaidOfWords; isHeld?: true }>(),
	);
	const [withdrawn, setWithdrawn] = useState<Words | null>(null);
	const [sent, setSent] = useState(0);
	const [trouble, setTrouble] = useState<Trouble>();
	/** The messages that went from here, by their IDs: what was known of their words goes with them if they come back. */
	const known = useRef(new Map<string, Told>());
	/** What is written as the reason for a denial, by request, until it is sent. */
	const reasons = useRef(new Map<string, string>());
	/** Reasons that went to nobody, by request. */
	const [notSent, setNotSent] = useState<Readonly<Record<string, string>>>({});
	/** `by`: the request that was answered with it. */
	const [stopAt, setStopAt] = useState<{
		turn: string;
		at: number;
		by?: string;
	}>();

	const lastTurn = session.turns.at(-1);
	const busy = lastTurn !== undefined && !lastTurn.end;
	const stopping = busy && stopAt?.turn === lastTurn.id;

	const drawn = useMemo(() => turnsOf(session, place), [session, place]);
	const turns = useMemo(
		() =>
			drawn.map((turn, i): Turn => {
				const parts = turn.parts.map((part) =>
					part.kind === "record" && notSent[part.id]
						? { ...part, whyNotSent: notSent[part.id] }
						: part,
				);
				return stopping && i === drawn.length - 1
					? { ...turn, parts, state: "running", stopping: stopAt?.at }
					: { ...turn, parts };
			}),
		[drawn, notSent, stopping, stopAt],
	);
	const last = turns.at(-1);

	// ---- What it runs with ----
	const takes = view?.capabilities.mid_turn_input;
	const steers = takes === "steer";
	const cannot = cannotHave(view?.capabilities, runtime.name, fullAllowed);
	const presetOf = (from: { preset?: string | null }) =>
		from.preset ? (from.preset as Choice["limits"]) : undefined;
	const later: Partial<Choice> = {
		limits: presetOf(session.chosen),
		model: session.chosen.model ?? undefined,
	};
	const runs: Choice = {
		limits:
			(busy ? last?.limits : (later.limits ?? undefined)) ??
			presetOf(session.applied) ??
			START,
		model:
			(busy ? lastTurn.runs.model : later.model) ?? session.applied.model ?? "",
	};
	const chosen: Partial<Choice> = {};
	if (busy && later.limits && later.limits !== runs.limits)
		chosen.limits = later.limits;
	if (busy && later.model && later.model !== runs.model)
		chosen.model = later.model;
	const approved = useMemo(
		() => approvedIn(session, place, listed),
		[session, place, listed],
	);
	const anyInForce = approved.some(({ since }) => !since);
	const ending = endingWith(
		chosen.limits ?? runs.limits,
		last?.limits,
		anyInForce,
	);
	const tighter =
		chosen.limits !== undefined &&
		strictness(chosen.limits) < strictness(runs.limits);

	const failed =
		(not: string, unknown: string, until?: Trouble["until"]) =>
		(error: Failed) => {
			// It can have been told while nobody knew it yet.
			if (error.unsure && until?.(live.get().session)) return;
			if (error.unsure) live.check();
			const text = wentWrong(error, not, unknown);
			setTrouble({ text, until: error.unsure ? until : undefined });
			say(text);
		};
	/** How often the person has chosen: what they chose before is not asked for again after that. */
	const choices = useRef(0);
	const choose = (what: Partial<Choice>) => {
		setTrouble(undefined);
		const nth = ++choices.current;
		const isLast = () => nth === choices.current;
		surely(
			() => live.choose({ preset: what.limits, model: what.model }),
			isLast,
		)
			.then(() => {
				const ends =
					what.limits && endingWith(what.limits, last?.limits, anyInForce);
				const words = [busy && fromNextTurn(what), ends?.line];
				say(words.filter(Boolean).join(". "));
			})
			.catch((error) => {
				if (!isLast()) return;
				failed("Not changed", "this was changed", (now) =>
					getsNext(now, { preset: what.limits, model: what.model }),
				)(error);
			});
	};

	// ---- The message ----
	const back = useCallback(
		(words: Words, said?: SaidOfWords) =>
			setWriting((before) =>
				putBefore(before, {
					text: words.text,
					parts: [
						...(words.parts ?? []),
						...(said ? wholly(words.text, said) : []),
					],
				}),
			),
		[],
	);
	const goesOut = async (messageId: string, words: Words) => {
		known.current.set(messageId, words);
		const body = { message_id: messageId, text: words.text };
		/** One of the tries may have brought it there, whatever a later one says. */
		let unsure = false;
		const goTo = (to: string) =>
			surely(() => routes.sendMessage(to, body)).catch((error: Failed) => {
				unsure ||= error.unsure || error.code === "delivery_unknown";
				throw error;
			});
		const again = async () => {
			const to = await reopen().catch((error: AgentFailure) => {
				const { detail } = reasoned(error);
				throw { detail: `the session was not opened again. ${detail}` };
			});
			await goTo(to);
		};
		const { session: now, link } = live.get();
		const isClosed =
			link === "over" || now.state === "closed" || now.state === "failed";
		try {
			if (isClosed) await again();
			else
				await goTo(id).catch((error: Failed) => {
					// It has been closed just now, or the service has started again, and this window did not know it yet. Where a try
					// before may have brought it there, the runtime can have it, and the service that has started since does not know that.
					if (!isShut(error) || unsure) throw error;
					return again();
				});
		} catch (error) {
			// The session tells itself what became of a message that it took, a moment later at times.
			const isTold = (now: Followed) => toldOf(now, messageId);
			if (
				unsure
					? await live.until(isTold, TOLD_WITHIN)
					: isTold(live.get().session)
			)
				return;
			if (out.current?.id === messageId) goes(null);
			known.current.delete(messageId);
			const { detail } = error as Failed;
			const line = unsure ? maybeSent("unknown") : `Not sent: ${detail}`;
			if (unsure) live.check();
			const said = { line, caution: unsure };
			gaveBack.current.set(messageId, { text: words.text, said });
			back(words, said);
			say(line);
		}
	};
	/** Sends it, unless another one is on its way: whoever pressed twice meant it once. */
	const goOut = (words: Words) => {
		if (out.current) return false;
		const id = crypto.randomUUID();
		setTrouble(undefined);
		setWithdrawn(null);
		goes({ id, words });
		void goesOut(id, words);
		return true;
	};
	const question =
		requests[at]?.about?.kind === "question" && !stopping
			? requests[at]
			: undefined;
	const send = () => {
		const words: Words = { ...taken(writing), chips: [] };
		if (!words.text || out.current) return;
		setWriting(gone);
		if (!busy || steers || question) setSent((n) => n + 1);
		if (!question || !lastTurn) return void goOut(words);
		// The turn that asked cannot take it: it goes when that has ended.
		setWithdrawn(null);
		const message = { id: crypto.randomUUID(), words, after: lastTurn.id };
		goes({ ...message, answers: question.id });
		void answer(question, "stop");
	};
	/** What was said of a message whose answer may have ended the turn: once it has, this is not so any more. */
	const inDoubt = useRef<{ turn: string; said: SaidOfWords }>(undefined);
	/** This answer was to stop the turn, and did not count: the request waits on, or something else came of it. */
	const endsNothing = (request: string, unsure = false) => {
		setStopAt((was) => (was?.by === request ? undefined : was));
		const message = out.current;
		if (message?.answers !== request) return;
		goes(null);
		const said = {
			line: unsure
				? "Not sent: Studio does not know whether your answer ended the turn"
				: "Not sent: your answer did not end the turn",
		};
		if (unsure && message.after)
			inDoubt.current = { turn: message.after, said };
		back(message.words, said);
		say(said.line);
	};
	const endsAfterAll = (now: Followed) => {
		const { turn, said } = inDoubt.current ?? {};
		if (!said || !now.turns.some(({ id, end }) => id === turn && end)) return;
		inDoubt.current = undefined;
		const line = "Not sent yet. The turn has ended: you can send it now";
		if (writing.parts.some((part) => part.said === said)) say(line);
		setWriting((before) => learned(before, said, { line }));
	};
	// A turn that the answer ended: now it can go.
	const waitsFor = going?.after;
	const hasEnded = session.turns.some(
		(turn) => turn.id === waitsFor && turn.end,
	);
	const release = useEffectEvent(() => {
		if (!going) return;
		goes({ id: going.id, words: going.words });
		void goesOut(going.id, going.words);
	});
	useEffect(() => {
		if (waitsFor && hasEnded) release();
	}, [waitsFor, hasEnded]);

	const heldMessage = session.held[0];
	const held = useMemo(
		(): Words | null =>
			heldMessage
				? {
						text: heldMessage.text,
						chips: [],
						parts: partsOf(heldMessage, known.current),
					}
				: null,
		[heldMessage],
	);
	/** The message that is being taken back, by its ID: a second press would bring its words again. */
	const comes = useRef<string>(undefined);
	/** What the person wants done with the words of messages that they took back, where the service has not told yet that it did it. */
	const wanted = useRef(new Map<string, (text: string) => void>());
	/** Takes the held message back, and does this with its words. */
	const takeBack = async (then: (words: Words) => void) => {
		if (!heldMessage || !held) return;
		const { message_id } = heldMessage;
		if (comes.current === message_id) return;
		comes.current = message_id;
		setTrouble(undefined);
		const isIt = (one: Message) => idsOf(one).includes(message_id);
		const comesTo = (text: string) => {
			wanted.current.delete(message_id);
			then({ ...held, text });
		};
		wanted.current.set(message_id, comesTo);
		try {
			const { text } = await surely(() =>
				routes.withdrawMessage(id, message_id),
			);
			// The event can have been quicker, and has brought it then.
			if (wanted.current.has(message_id)) comesTo(text);
		} catch (error) {
			const failure = error as Failed;
			// It is not held any more, or that is not known. The session tells what became of it, however late.
			const unsure =
				failure.unsure || failure.code === "not_held" || isShut(failure);
			const over = (now: Followed) => !now.held.some(isIt);
			if (!unsure) wanted.current.delete(message_id);
			if (!unsure || !(await live.until(over, TOLD_WITHIN)))
				return failed(
					"Still held",
					"the message is still held",
					over,
				)({ ...failure, unsure });
			// Whatever brought it back has brought the words along.
			if (live.get().session.returned.some(isIt)) return;
			wanted.current.delete(message_id);
			const text = "The message was sent before you took it back";
			setTrouble({ text });
			say(text);
		} finally {
			comes.current = undefined;
		}
	};

	// ---- Requests ----
	/** The requests that the person has answered, until the service has told it. */
	const answering = useRef<ReadonlySet<string>>(new Set());
	const [onTheirWay, setOnTheirWay] = useState(answering.current);
	/** Those that the service has not replied to: if one of them waits again, the reply says it. */
	const underWay = useRef(new Set<string>());
	const isOnItsWay = (request: string, is: boolean) => {
		const all = new Set(answering.current);
		if (is) all.add(request);
		else all.delete(request);
		answering.current = all;
		setOnTheirWay(all);
	};
	const [notArrived, setNotArrived] = useState<
		NonNullable<AgentSession["notArrived"]>
	>({});
	const reasonComesBack = draft.trim() === "" && !held;
	/** A reason that nobody got: in the message box if nothing else is there, and else at the record of its request. */
	const keep = (request: string, comesBack: boolean) => {
		const why = reasons.current.get(request)?.trim();
		reasons.current.delete(request);
		if (!why) return;
		if (comesBack) back({ text: why, chips: [] });
		else setNotSent((all) => ({ ...all, [`record-${request}`]: why }));
	};
	const requestIn = (now: Followed, request: string) =>
		now.requests.find(({ asked }) => asked.approval_id === request);
	const answeredIn = (now: Followed, request: string) =>
		requestIn(now, request)?.answered;
	/** The request is over. Its reason went along with a denial, or else it is the person's again. */
	const settle = (request: string, now: Followed) => {
		if (answeredIn(now, request)?.message)
			return void reasons.current.delete(request);
		keep(request, reasonComesBack);
	};
	const answer = async (
		request: Request,
		what: RequestAnswer,
		why?: string,
	) => {
		isOnItsWay(request.id, true);
		underWay.current.add(request.id);
		setNotArrived(({ [request.id]: _, ...others }) => others);
		setTrouble(undefined);
		if (why) reasons.current.set(request.id, why);
		const message = what === "deny" ? why?.trim() || undefined : undefined;
		if (what === "stop" && lastTurn)
			setStopAt({ turn: lastTurn.id, at: Date.now(), by: request.id });
		const option = OPTIONS[what];
		const isWaiting = (now: Followed) =>
			waitingOf(now, place).some(({ id }) => id === request.id);
		try {
			await surely(() =>
				routes.replyToRequest(id, request.id, { option, message }),
			);
			if (what === "deny") reasons.current.delete(request.id);
			else keep(request.id, what === "stop" && reasonComesBack);
		} catch (error) {
			const failure = error as Failed;
			// It has been answered all the same, by this answer or by another: the turn says how, a moment later at times. One that the
			// runtime did not take was told as an answer, and is told as one that did not arrive after that.
			const isSending = (now: Followed) => {
				const one = requestIn(now, request.id);
				return one !== undefined && stateOf(one) === "sending";
			};
			await live.until(
				(now) => (failure.unsure ? !isWaiting(now) : !isSending(now)),
				TOLD_WITHIN,
			);
			isOnItsWay(request.id, false);
			const { session: now } = live.get();
			const isOver = !isWaiting(now) && (failure.unsure || !isSending(now));
			const counted = isOver && answeredIn(now, request.id)?.option === option;
			if (what === "stop" && !counted)
				endsNothing(request.id, failure.unsure && !isOver);
			if (isOver) settle(request.id, now);
			else {
				if (failure.unsure) live.check();
				const line = wentWrong(
					failure,
					"Your answer did not reach the agent",
					"your answer reached the agent",
				);
				setNotArrived((all) => ({ ...all, [request.id]: line }));
				// Its card shows it. Whoever has turned to another request is told where they are.
				if (lookedAt.current === request.id) return say(line);
				const text = `An answer that you gave before counts for nothing yet. ${line}`;
				setTrouble({ text, at: request.id, until: (now) => !isWaiting(now) });
				say(text);
			}
		} finally {
			underWay.current.delete(request.id);
		}
	};
	const stop = () => {
		if (!busy || stopping) return;
		setTrouble(undefined);
		setStopAt({ turn: lastTurn.id, at: Date.now() });
		say("Stopping");
		routes
			.interruptSession(id)
			.catch(once)
			.catch(async (error: Failed) => {
				const hasEnded = (now: Followed) =>
					now.turns.some((turn) => turn.id === lastTurn.id && turn.end);
				if (error.unsure && (await live.until(hasEnded, TOLD_WITHIN))) return;
				setStopAt(undefined);
				failed(
					"Studio could not stop the turn",
					"the turn is stopped",
					hasEnded,
				)(error);
			});
	};
	const revoke = (approval: string) => {
		const one = approved.find((one) => one.id === approval);
		const isRevoked = ({ ended }: Followed) =>
			ended[approval]?.code === "approval-revoked";
		surely(() => routes.revokeApproval(id, approval))
			.catch(async (error: Failed) => {
				await live.list();
				if (!live.get().listed.has(approval)) return;
				const within = error.unsure ? TOLD_WITHIN : 0;
				if (!(await live.until(isRevoked, within))) throw error;
			})
			.then(() => {
				live.list();
				say(
					one?.since
						? "Removed from the list"
						: `You revoked your approval of ${one?.command ?? "it"}`,
				);
			})
			.catch(failed("Not revoked", "this was revoked", isRevoked));
	};

	// ---- What happens, as it is told ----
	const changes = useEffectEvent((was: Followed | undefined, now: Followed) => {
		endsAfterAll(now);
		// A message that has gone has its own place now.
		if (going && !going.after && toldOf(now, going.id)) goes(null);
		for (const one of now.returned.slice(was?.returned.length ?? 0))
			comesBack(one, now, was === undefined);
		for (const [id, { text, said }] of gaveBack.current) {
			if (!toldOf(now, id)) continue;
			const isIt = (one: Message) => idsOf(one).includes(id);
			const isHeld = now.held.some(isIt);
			const cameBack = now.returned.find(isIt);
			// It came back as one that may have arrived, and now it is known that it has: nobody is to send it twice.
			const knows: SaidOfWords = isHeld
				? { line: HELD_ALREADY, caution: true }
				: !cameBack
					? { line: ALREADY_SENT, caution: true }
					: cameBack.may_have_arrived
						? said
						: { line: notSentAs(cameBack.reason) };
			// What is held can still come back. Where the box has nothing else, it is cleared, and then its words come again.
			if (isHeld && writing.text !== text)
				gaveBack.current.set(id, { text, said: knows, isHeld });
			else gaveBack.current.delete(id);
			if (knows.line === said.line) continue;
			if (writing.parts.some((part) => part.said === said)) say(knows.line);
			setWriting((before) =>
				before.text === text && !cameBack
					? gone(before)
					: learned(before, said, knows),
			);
		}

		const waited = new Set(
			was ? waitingOf(was, place).map(({ id }) => id) : [],
		);
		const waits = waitingOf(now, place);
		const over = [...waited].filter(
			(id) => !waits.some((one) => one.id === id),
		);
		if (over.length > 0) {
			for (const id of over)
				if (answering.current.has(id)) isOnItsWay(id, false);
				else settle(id, now);
		}
		const comes = waits.filter(({ id }) => !waited.has(id));
		// One that is there again had an answer, and that did not arrive.
		for (const { id } of comes) endsNothing(id);
		const asks = comes.find(({ id }) => !underWay.current.has(id));
		if (asks) say(askedIn(asks, { name, runtime, folder }, over.length > 0));
		if (!was) return;
		const before = was.turns.at(-1);
		const after = now.turns.at(-1);
		if (after?.end && !(before?.id === after.id && before.end)) {
			const how = turnsOf(now, place).at(-1);
			const ended = how && endedAs(how);
			if (ended) say(ended);
		}
		if (now.held.length > was.held.length) say("Message held");
	});
	/** A message came back by itself: into the message box, unless only the record says what its words were. */
	const comesBack = (
		one: Followed["returned"][number],
		now: Followed,
		past: boolean,
	) => {
		if (one.reason === "person")
			return idsOf(one)
				.map((id) => wanted.current.get(id))
				.find((then) => then)?.(one.text);
		if (one.record) return;
		// Read again later, it is only of use while nothing has come after it.
		if (
			past &&
			(one.turn !== (now.turns.at(-1)?.id ?? null) || sentAfter(now, one))
		)
			return;
		// Its words came back already: the answer to sending it was here before this event. What the person has done with them since, such
		// as sending them again, stands. Only of one that Studio held they were told that it was there, and that is over now.
		const isThere = (id: string) => {
			const { said, isHeld } = gaveBack.current.get(id) ?? {};
			return isHeld
				? writing.parts.some((part) => part.said === said)
				: said !== undefined;
		};
		if (idsOf(one).every(isThere)) return;
		const parts = partsOf(one, known.current);
		if (out.current && idsOf(one).includes(out.current.id)) goes(null);
		for (const id of idsOf(one)) known.current.delete(id);
		const line = one.may_have_arrived
			? maybeSent(one.reason === "service-restarted" ? "service" : "runtime")
			: notSentAs(one.reason);
		back(
			{ text: one.text, chips: [], parts },
			{ line, caution: one.may_have_arrived || undefined },
		);
		say(line);
	};
	const followed = useRef<Followed>(undefined);
	useEffect(() => {
		// What was before the window was opened is not news.
		if (link === "opening" || followed.current === session) return;
		const was = followed.current;
		followed.current = session;
		changes(was, session);
	}, [session, link]);
	// What was written while the turn stopped stands there as a draft.
	const wasStopping = useRef<string>(undefined);
	const stopped = useEffectEvent(() => {
		const turn = wasStopping.current;
		wasStopping.current = stopping ? lastTurn?.id : undefined;
		// A stop that did not work ends nothing either, and neither did one that the end of the turn was quicker than.
		if (
			stopping ||
			!session.turns.some(
				({ id, end }) => id === turn && end?.status === "interrupted",
			)
		)
			return;
		setWriting((before) =>
			before.text.trim()
				? saying(before, { line: ENDED.stopped.message })
				: before,
		);
	});
	// biome-ignore lint/correctness/useExhaustiveDependencies: it is what this waits for
	useEffect(() => stopped(), [stopping]);

	const readBack = useMemo(() => fromRecord(session), [session]);
	const putReadBack = () => {
		// A second press, with the words there already, only leads there.
		if (!readBack || draft.includes(readBack.words.text)) return;
		const { words, mayHaveArrived } = readBack;
		back(words, {
			line: [mayHaveArrived && maybeSent("service"), UNCHECKED]
				.filter(Boolean)
				.join(" "),
			caution: true,
			unchecked: true,
		});
	};

	const isLost = link === "lost";
	const outOfDate =
		failure &&
		`What you see may be out of date: ${failure.detail || "Studio is not told what the agent does."}`;
	/** What has been said of it: it is tried again by itself, and only another reason is news. */
	const toldLost = useRef<string>(undefined);
	const tellLost = useEffectEvent(() => {
		if (!isLost && link !== "opening") toldLost.current = undefined;
		if (!isLost || !outOfDate || toldLost.current === outOfDate) return;
		toldLost.current = outOfDate;
		say(outOfDate);
	});
	// biome-ignore lint/correctness/useExhaustiveDependencies: it is what this waits for
	useEffect(() => tellLost(), [link]);
	const lines: ComposerLine[] = [
		// It stays while it is tried again, with the button that was pressed.
		...(outOfDate
			? [
					{
						id: "lost",
						text: outOfDate,
						action: {
							label: "Try again",
							onSelect: () => {
								// Whoever asks is told, also where it is the same.
								toldLost.current = undefined;
								live.open();
							},
						},
					},
				]
			: []),
		...(trouble &&
		!trouble.until?.(session) &&
		(trouble.at === undefined || trouble.at !== requests[at]?.id)
			? [
					{
						id: "trouble",
						text: trouble.text,
						action:
							trouble.at === undefined
								? undefined
								: {
										label: "Show",
										leadsTo: "request",
										onSelect: () => {
											setTurnedTo(trouble.at);
											setTrouble(undefined);
										},
									},
					},
				]
			: []),
		...linesFor({
			writing,
			chosen,
			ending: ending?.line,
			applyNow: tighter && !stopping ? stop : undefined,
		}),
	];
	const goesInto = steers && !question;
	const goesWhere = goesInto
		? "Goes to the running turn"
		: takes || question
			? "Sent when the agent is done"
			: "Goes to the running turn, or is sent when that is done";
	return {
		name,
		runtime: { ...runtime, models: runs.model ? [runs.model] : [] },
		folder,
		turns,
		last,
		busy,
		stopping,
		untold: isLost || (link === "opening" && failure !== undefined),
		shutsDownAfter: 10,
		stop,
		retry: (words) => {
			if (goOut(words)) return setSent((n) => n + 1);
			const first = out.current?.id ?? "";
			const text = "Not sent again: your last message is still on its way.";
			setTrouble({ text, until: (now) => toldOf(now, first) });
			say(text);
		},

		requests,
		at,
		setAt: (at) => setTurnedTo(requests[at]?.id),
		answering: onTheirWay,
		notArrived,
		answer,
		writeReason: (request, why) => reasons.current.set(request.id, why),
		reasonComesBack,

		limits: runs.limits,
		noLimits: runs.limits === "full",
		cannot,
		model: runs.model,
		chosen,
		tighter: tighter && chosen.limits ? limitsOf(chosen.limits).label : "",
		choose,
		approvals: approved.map(({ since, ...one }) => ({
			...one,
			mark: since ? approvalsEnded(limitsOf(since).label).mark : ending?.mark,
			ended: since !== undefined,
		})),
		revoke,

		draft,
		setDraft: (text, edit) =>
			setWriting((before) => edited(before, text, edit)),
		lines,
		placeholder: !busy || stopping ? "Ask about your data…" : goesWhere,
		meaning: question
			? "Send your answer. It ends this turn."
			: busy
				? goesWhere
				: undefined,
		unavailable:
			draft.trim() === ""
				? "Write a message first"
				: stopping
					? "The agent is stopping. You can send this in a moment."
					: going
						? "Your last message is on its way. You can send this in a moment."
						: undefined,
		send,
		sent,
		toTheEnd: () => setSent((n) => n + 1),
		say,
		first: turns.length === 0,

		attaches: false,
		view: false,
		setView: nothing,
		tabs: [],
		chips: NONE,
		pin: nothing,
		remove: nothing,
		offered: [],
		added: false,
		peekOf: () => undefined,

		onItsWay: going?.words ?? null,
		held,
		editHeld: () => void takeBack(back),
		withdraw: () =>
			void takeBack((words) => {
				setWithdrawn(words);
				say("Message withdrawn");
			}),
		withdrawn,
		putBack: () => {
			if (!withdrawn) return;
			if (!(busy && !stopping && goOut(withdrawn))) back(withdrawn);
			setWithdrawn(null);
		},
		readBack,
		putReadBack,
		opens: {},
	};
}

type Message = { message_id: string; added?: string[]; text: string };
/** A message that is sent while another one is held is added to that one, and goes under its ID. */
const idsOf = ({ message_id, added = [] }: Message) => [message_id, ...added];
/** What was known of the words of each message that is in this one, where they stand in it. */
function partsOf(message: Message, known: ReadonlyMap<string, Told>) {
	let after = 0;
	return idsOf(message).flatMap((id) => {
		const one = known.get(id);
		const at = one ? message.text.indexOf(one.text, after) : -1;
		if (!one || at < 0) return [];
		after = at + one.text.length;
		return (one.parts ?? []).map((part) => ({
			...part,
			from: part.from + at,
			to: part.to + at,
		}));
	});
}
/** The service has told of this message: it is sent, held or back. */
const toldOf = ({ turns, held, returned }: Followed, id: string) => {
	const has = (one: Message) => idsOf(one).includes(id);
	return (
		held.some(has) ||
		returned.some(has) ||
		turns.some(
			({ sent, items }) =>
				(sent && has(sent)) ||
				items.some((item) => item.kind === "sent" && has(item.data)),
		)
	);
};
const sentAfter = (
	{ turns, held }: Followed,
	{ text, at }: Followed["returned"][number],
) => {
	const has = (one: { text: string }) => one.text.includes(text.trim());
	return (
		held.some(has) ||
		turns.some(
			(turn) =>
				(turn.at >= at && turn.sent && has(turn.sent)) ||
				turn.items.some(
					(item) => item.kind === "sent" && item.at >= at && has(item.data),
				),
		)
	);
};
const notSentAs = (reason: Followed["returned"][number]["reason"]) => {
	switch (reason) {
		case "person":
			return "Not sent: you took it back";
		case "turn-interrupted":
			return ENDED.stopped.message;
		case "turn-failed":
			return ENDED.failed.message;
		case "send-failed":
			return "Not sent: the runtime did not take it";
		case "session-closed":
			return "Not sent: the session was closed";
		default:
			return "Not sent: Studio's service stopped";
	}
};
/** The last message whose words are known from the record alone, which something else changed or nobody could check. */
function fromRecord(session: Followed): FromRecord | null {
	const one = session.returned.filter(({ record }) => record).at(-1);
	if (!one?.record) return null;
	const n = session.turns.findIndex(({ id }) => id === one.turn);
	return {
		words: { text: one.text, chips: [] },
		after: n + 1,
		sentSince: sentAfter(session, one),
		mayHaveArrived: one.may_have_arrived ?? false,
		record: one.record,
	};
}
