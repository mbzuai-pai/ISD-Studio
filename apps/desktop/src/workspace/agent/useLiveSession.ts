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
	putBefore,
	type SaidOfWords,
	saying,
	type Told,
	taken,
	wholly,
} from "../returnedWords";
import type { Followed } from "./follow";
import type { AgentRoutes, LiveSession } from "./live";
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
	askedIn,
	cannotHave,
	endedAs,
	endingWith,
	fromNextTurn,
	linesFor,
	maybeSent,
	UNCHECKED,
} from "./telling";
import { ENDED, limitsOf, START, strictness } from "./words";

/** The bridge's names of the answers, by the panel's. */
const OPTIONS = Object.fromEntries(
	Object.entries(ANSWERS).map(([option, answer]) => [answer, option]),
) as Record<RequestAnswer, string>;

/**
 * Where no answer came the service may have done it: the same is asked again, while it is still what the person wants. Only for what
 * it does once however often it is asked. That is not so for Stop: a second one would end the turn that has begun since.
 */
const TRIES = 3;
const BETWEEN = 700;
async function surely<Answer>(
	ask: () => Promise<Answer>,
	still = () => true,
): Promise<Answer> {
	for (let tries = 1; ; tries++)
		try {
			return await ask();
		} catch (error) {
			if (!unanswered(error) || tries === TRIES) throw error;
			await new Promise((go) => setTimeout(go, BETWEEN));
			if (!still()) throw error;
		}
}
/** Nobody knows whether it was done. */
const unanswered = (error: unknown) => (error as AgentFailure).status === null;
const reasonOf = (error: unknown) =>
	(error as AgentFailure).detail || String(error);
/** `not`: what is so where the service refused it. `unknown`: what is not known where no answer came. */
const wentWrong = (error: unknown, not: string, unknown: string) =>
	`${unanswered(error) ? `Studio does not know whether ${unknown}` : not}: ${reasonOf(error)}`;

/** The last value that said something else: what is drawn from it is not drawn again for each piece of the agent's words. */
function useSame<Value>(value: Value): Value {
	const kept = useRef({ value, as: "" });
	const as = JSON.stringify(value);
	if (kept.current.as !== as) kept.current = { value, as };
	return kept.current.value;
}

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
	const [at, setAt] = useState(0);
	const goTo = useRef(false);

	const [writing, setWriting] = useState(() => draftOf());
	const draft = writing.text;
	/** A message that has gone out, until the service tells what became of it. `after`: it answers a question, and goes when its turn ends. */
	const [going, setGoing] = useState<{
		id: string;
		words: Words;
		after?: string;
	} | null>(null);
	const [withdrawn, setWithdrawn] = useState<Words | null>(null);
	const [sent, setSent] = useState(0);
	/** What did not work, until the next thing that the person does. */
	const [trouble, setTrouble] = useState<string>();
	/** The messages that went from here, by their IDs: what was known of their words goes with them if they come back. */
	const known = useRef(new Map<string, Told>());
	/** What is written as the reason for a denial, by request, until it is sent. */
	const reasons = useRef(new Map<string, string>());
	/** Reasons that went to nobody, by request. */
	const [notSent, setNotSent] = useState<Readonly<Record<string, string>>>({});
	const [stopAt, setStopAt] = useState<{ turn: string; at: number }>();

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
	const steers = view?.capabilities.mid_turn_input === "steer";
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

	const failed = (not: string, unknown: string) => (error: unknown) => {
		const line = wentWrong(error, not, unknown);
		setTrouble(line);
		say(line);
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
				if (isLast()) failed("Not changed", "this was changed")(error);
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
		const goTo = (to: string) => surely(() => routes.sendMessage(to, body));
		const { session: now, link } = live.get();
		const isClosed =
			link === "over" || now.state === "closed" || now.state === "failed";
		try {
			if (isClosed) await goTo(await reopen());
			else
				await goTo(id).catch(async (error) => {
					// It has been closed just now, and this window did not know it yet.
					if ((error as AgentFailure).code !== "session_closed") throw error;
					await goTo(await reopen());
				});
		} catch (error) {
			const { status, code } = error as AgentFailure;
			// The session tells itself what became of a message that it took.
			if (known.current.has(messageId) === false) return;
			if (code === "delivery_unknown" && toldOf(live.get().session, messageId))
				return;
			setGoing((now) => (now?.id === messageId ? null : now));
			known.current.delete(messageId);
			const line =
				status === null || code === "delivery_unknown"
					? maybeSent("unknown")
					: `Not sent: ${reasonOf(error)}`;
			back(words, {
				line,
				caution: status === null || code === "delivery_unknown",
			});
			say(line);
		}
	};
	const goOut = (words: Words) => {
		const messageId = crypto.randomUUID();
		setTrouble(undefined);
		setWithdrawn(null);
		setGoing({ id: messageId, words });
		void goesOut(messageId, words);
	};
	const question =
		requests[at]?.about?.kind === "question" && !stopping
			? requests[at]
			: undefined;
	const send = () => {
		const words: Words = { ...taken(writing), chips: [] };
		if (!words.text) return;
		setWriting(gone);
		if (!busy || steers || question) setSent((n) => n + 1);
		if (!question || !lastTurn) return goOut(words);
		// The turn that asked cannot take it: it goes when that has ended.
		setWithdrawn(null);
		setGoing({
			id: crypto.randomUUID(),
			words,
			after: lastTurn.id,
		});
		answer(question, "stop");
	};
	// A turn that the answer ended: now it can go.
	const waitsFor = going?.after;
	const hasEnded = session.turns.some(
		(turn) => turn.id === waitsFor && turn.end,
	);
	const release = useEffectEvent(() => {
		if (!going) return;
		setGoing({ id: going.id, words: going.words });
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
	/** Takes the held message back, and does this with its words. */
	const takeBack = (then: (words: Words) => void) => {
		if (!heldMessage || !held) return;
		setTrouble(undefined);
		surely(() => routes.withdrawMessage(id, heldMessage.message_id))
			.catch((error) => {
				// It was given back, and only the answer that said so was lost.
				const given = live
					.get()
					.session.returned.find(
						(one) =>
							one.reason === "person" &&
							idsOf(one).includes(heldMessage.message_id),
					);
				if (!given) throw error;
				return given;
			})
			.then(({ text }) => then({ ...held, text }))
			.catch(failed("Still held", "the message is still held"));
	};

	// ---- Requests ----
	/** The request that the person has answered, until the service has told it. */
	const answering = useRef<string>(undefined);
	const [onItsWay, setOnItsWay] = useState<string>();
	const [notArrived, setNotArrived] = useState<AgentSession["notArrived"]>();
	const reasonComesBack = draft.trim() === "" && !held;
	/** A reason that nobody got: in the message box if nothing else is there, and else at the record of its request. */
	const keep = (request: string, comesBack: boolean) => {
		const why = reasons.current.get(request)?.trim();
		reasons.current.delete(request);
		if (!why) return undefined;
		if (!comesBack)
			setNotSent((all) => ({ ...all, [`record-${request}`]: why }));
		return why;
	};
	/** The request is over. Its reason went along with a denial, or else it is the person's again. */
	const settle = (request: string, now: Followed) => {
		const one = now.requests.find(({ asked }) => asked.approval_id === request);
		if (one?.answered?.message) return void reasons.current.delete(request);
		const words = keep(request, reasonComesBack);
		if (words && reasonComesBack) back({ text: words, chips: [] });
	};
	const answer = (request: Request, what: RequestAnswer, why?: string) => {
		// The first answer counts, and it is on its way.
		if (answering.current === request.id) return;
		answering.current = request.id;
		setOnItsWay(request.id);
		setNotArrived(undefined);
		setTrouble(undefined);
		if (why) reasons.current.set(request.id, why);
		const reason = what === "deny" ? why?.trim() || undefined : undefined;
		if (what === "stop" && lastTurn)
			setStopAt({ turn: lastTurn.id, at: Date.now() });
		surely(() =>
			routes.replyToRequest(id, request.id, {
				option: OPTIONS[what],
				message: reason,
			}),
		)
			.then(() => {
				if (what === "deny") reasons.current.delete(request.id);
				else {
					const comes = what === "stop" && reasonComesBack;
					const words = keep(request.id, comes);
					if (comes && words) back({ text: words, chips: [] });
				}
			})
			.catch((error) => {
				answering.current = undefined;
				setOnItsWay(undefined);
				if (what === "stop") setStopAt(undefined);
				const { session: now } = live.get();
				// It has been answered all the same, by this answer or by another: the turn says how.
				if (!waitingOf(now, place).some(({ id }) => id === request.id))
					return settle(request.id, now);
				setNotArrived({
					id: request.id,
					words: wentWrong(
						error,
						"Your answer did not reach the agent",
						"your answer reached the agent",
					),
				});
			});
	};
	const stop = () => {
		if (!busy || stopping) return;
		setTrouble(undefined);
		setStopAt({ turn: lastTurn.id, at: Date.now() });
		say("Stopping");
		routes.interruptSession(id).catch((error) => {
			setStopAt(undefined);
			failed("Studio could not stop the turn", "the turn is stopped")(error);
		});
	};
	const revoke = (approval: string) => {
		const one = approved.find((one) => one.id === approval);
		surely(() => routes.revokeApproval(id, approval))
			.catch(async (error) => {
				await live.list();
				if (live.get().listed.has(approval)) throw error;
			})
			.then(() => {
				live.list();
				say(
					one?.since
						? "Removed from the list"
						: `You revoked your approval of ${one?.command ?? "it"}`,
				);
			})
			.catch(failed("Not revoked", "this was revoked"));
	};

	// ---- What happens, as it is told ----
	const changes = useEffectEvent((was: Followed | undefined, now: Followed) => {
		// A message that has gone has its own place now.
		if (going && !going.after && toldOf(now, going.id)) setGoing(null);
		for (const one of now.returned.slice(was?.returned.length ?? 0))
			comesBack(one, now, was === undefined);

		const waited = new Set(
			was ? waitingOf(was, place).map(({ id }) => id) : [],
		);
		const waits = waitingOf(now, place);
		const over = [...waited].filter(
			(id) => !waits.some((one) => one.id === id),
		);
		if (over.length > 0) {
			// Whoever was in the card goes on with what became of it.
			const inCard = document.activeElement?.closest(
				"[data-slot=request-card]",
			);
			if (inCard || over.includes(answering.current ?? "")) goTo.current = true;
			for (const id of over) if (id !== answering.current) settle(id, now);
			if (over.includes(answering.current ?? "")) {
				answering.current = undefined;
				setOnItsWay(undefined);
			}
			setAt(0);
		}
		const asks = waits.filter(({ id }) => !waited.has(id));
		if (asks[0])
			say(askedIn(asks[0], { name, runtime, folder }, over.length > 0));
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
		if (one.reason === "person" || one.record) return;
		// Read again later, it is only of use while nothing has come after it.
		if (
			past &&
			(one.turn !== (now.turns.at(-1)?.id ?? null) || sentAfter(now, one))
		)
			return;
		const parts = partsOf(one, known.current);
		setGoing((now) => (now && idsOf(one).includes(now.id) ? null : now));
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
	const wasStopping = useRef(false);
	useEffect(() => {
		if (wasStopping.current && !stopping)
			setWriting((before) =>
				before.text.trim()
					? saying(before, { line: ENDED.stopped.message })
					: before,
			);
		wasStopping.current = stopping;
	}, [stopping]);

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

	const lines: ComposerLine[] = [
		...(link === "lost"
			? [
					{
						id: "lost",
						text: `What you see may be out of date: ${failure?.detail ?? "Studio is not told what the agent does."}`,
						action: { label: "Try again", onSelect: live.open },
					},
				]
			: []),
		...(trouble ? [{ id: "trouble", text: trouble }] : []),
		...linesFor({
			writing,
			chosen,
			ending: ending?.line,
			applyNow: tighter && !stopping ? stop : undefined,
		}),
	];
	const goesInto = steers && !question;
	return {
		name,
		runtime: { ...runtime, models: runs.model ? [runs.model] : [] },
		folder,
		turns,
		last,
		busy,
		stopping,
		shutsDownAfter: 10,
		stop,
		retry: (words) => {
			setSent((n) => n + 1);
			goOut(words);
		},

		requests,
		at: Math.min(at, Math.max(0, requests.length - 1)),
		setAt,
		answering: onItsWay,
		notArrived,
		answer,
		writeReason: (request, why) => reasons.current.set(request.id, why),
		reasonComesBack,
		goTo,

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
		placeholder:
			!busy || stopping
				? "Ask about your data…"
				: goesInto
					? "Goes to the running turn"
					: "Sent when the agent is done",
		meaning: question
			? "Send your answer. It ends this turn."
			: busy
				? goesInto
					? "Goes to the running turn"
					: "Sent when the agent is done"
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
		editHeld: () => takeBack(back),
		withdraw: () =>
			takeBack((words) => {
				setWithdrawn(words);
				say("Message withdrawn");
			}),
		withdrawn,
		putBack: () => {
			if (!withdrawn) return;
			if (busy && !stopping) goOut(withdrawn);
			else back(withdrawn);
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
