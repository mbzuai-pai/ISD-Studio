// A session of the service's as the panel takes it: what `live.ts` follows, with what the person does to it, and their message.
// The service decides: an answer, a message or a stop counts here once its event has come, and until then it is on its way.
import {
	useCallback,
	useEffect,
	useEffectEvent,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import type { AgentFailure } from "@/agent-bridge/client";
import type {
	Capabilities,
	RunSettings,
	SessionView,
	UserTurn,
} from "@/agent-bridge/types";
import {
	approvalsEnded,
	type ComposerLine,
	type Mention,
	type Refers,
	type RequestAnswer,
	spokenOf,
	WRITE_FIRST,
} from "@/design-system/components";
import {
	asSame,
	type Draft,
	draftOf,
	edited,
	gone,
	learned,
	putBefore,
	type SaidOfWords,
	sameAgain,
	saying,
	type Told,
	taken,
	wholly,
	withoutMessages,
	withoutWords,
} from "../returnedWords";
import {
	closed,
	type Followed,
	type FollowedTurn,
	idOfAnswer,
	stateOf,
	told,
} from "./follow";
import {
	type AgentRoutes,
	getsNext,
	isShut,
	isUnknown,
	type LiveSession,
	TOLD_WITHIN,
} from "./live";
import { sentenceOf } from "./offers";
import { attachmentsOf, refersTo, tooManyIn, wordsOf } from "./references";
import type {
	AgentSession,
	Choice,
	FromRecord,
	Request,
	Turn,
	Words,
} from "./session";
import { ANSWERS, approvedIn, clock, turnsOf, waitingOf } from "./shown";
import { toldBefore } from "./summary";
import {
	ALREADY_SENT,
	askedIn,
	cannotHave,
	endedAs,
	endingWith,
	foundAs,
	fromNextTurn,
	HELD_ALREADY,
	inDoubt,
	linesFor,
	maybeSent,
	mayHave,
	UNCHECKED,
	type Doubt as WhyNot,
} from "./telling";
import {
	ANSWER_ABOVE,
	ANSWER_FIRST,
	ENDED,
	limitsOf,
	SERVICE_STOPPED,
	START,
	strictness,
} from "./words";

/** The bridge's names of the answers, by the panel's. */
const OPTIONS = Object.fromEntries(
	Object.entries(ANSWERS).map(([option, answer]) => [answer, option]),
) as Record<RequestAnswer, string>;

/**
 * What went wrong, and whether it may have been done all the same: by this try, or by one before it whose answer was lost. `asks`: what
 * the person can do with a message now. It is not said of one that may be there: to send that again can do the work twice.
 */
type Failed = AgentFailure & { unsure: boolean; asks?: string };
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

/** The last value that said something else: what is drawn from it is not drawn again for each piece of the agent's words. */
function useSame<Value>(value: Value): Value {
	const kept = useRef({ value, as: "" });
	const as = JSON.stringify(value);
	if (kept.current.as !== as) kept.current = { value, as };
	return kept.current.value;
}

/** What was chosen is on its way to the service. `waits`: so is a message, which goes after it. `tried`: all that was asked for. */
type Setting = {
	done: Promise<void>;
	waits: boolean;
	tried: Seen["next"][];
};
/** What the person saw that a message is worked on with: in the turn that it was to join, and in the next one. */
type Seen = Record<"now" | "next", Pick<RunSettings, "preset" | "model">>;
type Going = {
	id: string;
	words: Words;
	/** What they choose while it has not gone yet counts for it too. */
	seen: Partial<Seen> & Pick<Seen, "next">;
	after?: string;
	answers?: string;
	/** It was sent before, and nobody knows whether it arrived: when it was sent again, and what the person was told that it counts for. */
	again?: { at: number; memory?: number };
	/**
	 * It waits for its session, which has first to begin or to be opened again. `sent`: it is there, and has the message. `stopping`:
	 * since when the turn that it begins is to stop.
	 */
	starts?: { at: number; sent?: boolean; stopping?: number };
};
type Part = keyof Seen["next"];
const PARTS = ["preset", "model"] as const satisfies readonly Part[];
const pick = (from: Seen["next"], parts: readonly Part[]): Seen["next"] =>
	Object.fromEntries(parts.map((name) => [name, from[name]]));
/** These limits let the agent do less than those. */
const isTighter = (
	these: Seen["next"]["preset"],
	those: Seen["next"]["preset"],
) =>
	!!these &&
	!!those &&
	strictness(limitsOf(these).id) < strictness(limitsOf(those).id);
const settingsOf = ({ limits, model }: Choice): Seen["next"] => ({
	preset: limits,
	model: model || undefined,
});
/** The person gave the start up: the words of its message are back already. */
const GIVEN_UP = Symbol("given up");
/** The service may have forgotten the message since the person was told that it counts once. */
const FORGOTTEN = Symbol("forgotten");
/** What did not work, until the next thing that the person does or, where it was not known, until this has been told. */
type Trouble = {
	text: string;
	until?: (now: Followed) => boolean;
	/** The request that it is about, where the person looks at another one. */
	at?: string;
	/** It is in doubt since this reading of the session. `still`: what is so if it has not come about by the next one. */
	doubt?: Doubt;
};
type Doubt = { since?: SessionView; still: string };
/** Nothing has been told for so long, in ms, while the agent works: the service is asked whether it is there. */
const STILL_THERE = 10_000;
const OTHER_SETTINGS = {
	detail:
		"the agent could not go on with the limits and the model that you saw.",
	asks: "Look at them, and send it again.",
};
const IF_RIGHT = "Send it again if that is right.";
const NOT_ANSWERED =
	"Your answer has not reached the agent. It still waits for one.";
/** It takes along what is written. */
const GO_ON = "Go on in a new session";
const ONLY_READ = (runtime: string) =>
	`${runtime} does not have this conversation any more`;
const NONE: AgentSession["chips"] = [];
const nothing = () => {};
/** No session of this kind has a card for what is attached yet. */
const noPeek: AgentSession["peekOf"] = () => undefined;

export type LiveSessionProps = {
	live: LiveSession;
	routes: AgentRoutes;
	name: string;
	/** The project's folder. */
	folder: string;
	runtime: AgentSession["runtime"];
	/** What the runtime can do, for as long as no session of it says so. */
	can?: Capabilities | null;
	/** The project lets its sessions have No limits. */
	fullAllowed: boolean;
	/** The limits that it begins with, where none are chosen for it. */
	start?: Choice["limits"];
	/** There is no session yet: begins one, and answers with its ID. The same request begins only one, however often it is made. */
	begin?: (request: string, what: Partial<Choice>) => Promise<string>;
	/** The person gave this start up: whatever came of it is taken back, also where nobody knows what that was. */
	giveUp?: (request: string) => void;
	/**
	 * The session is closed: opens it again to go on with it, and answers with the ID to send to. `isRead`: it could only be opened to
	 * be read, for the runtime does not have the conversation any more.
	 */
	reopen: (request: string) => Promise<{ id: string; isRead?: boolean }>;
	/** Goes on in a new session with what is written here, and with what it refers to. */
	startNew?: (words: string, mentions: readonly Mention[]) => void;
	/** What "@" finds in the project. Left out, "@" is a letter like any other. */
	look?: Refers["look"];
	/** Tells assistive technology. */
	say: (words: string) => void;
};

/** Of an answer in words that came back, while another request is the one that is shown: a question or not. */
const ANSWERED_BEFORE = "This was your answer to another request";
/** How often Studio has told what it found in the folder after this turn. */
const looksAt = (turn?: FollowedTurn) =>
	turn?.items.filter(
		(item) => item.kind === "notice" && item.data.code === "turn-files",
	).length ?? 0;

/** The draft without what is said of an answer to this question: its card says that. */
const withoutSaid = (draft: Draft, question?: Request): Draft => ({
	...draft,
	parts: draft.parts.filter(
		({ said: { answers } }) => !question || answers !== question.id,
	),
});

export function useLiveSession({
	live,
	routes,
	name,
	folder,
	runtime,
	can,
	fullAllowed,
	start = START,
	begin,
	giveUp,
	reopen,
	startNew,
	look,
	say,
}: LiveSessionProps): AgentSession {
	const {
		session: heard,
		approvals,
		listed,
		view,
		isKnown,
		link,
		failure,
		isGone,
		restarts,
		memory,
	} = useSyncExternalStore(live.subscribe, live.get);
	const isLost = link === "lost";
	const session = useMemo(
		() => (isGone ? closed(heard, new Date().toISOString()) : heard),
		[heard, isGone],
	);
	const { id = "" } = live;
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
	/** What stands in it by now, for what is told later. */
	const box = useRef(writing);
	useLayoutEffect(() => {
		box.current = writing;
	}, [writing]);
	/** What was picked for what stands in it, the last one at the end: of the same words that one counts. */
	const [picked, setPicked] = useState<readonly Mention[]>([]);
	/** The box as it was drawn when words last came back into it: more of them can come before it is drawn again. */
	const broughtTo = useRef<typeof writing>(undefined);
	/** Words that come back bring what they refer to. What was written since is newer, and refers to what it did while it stands there. */
	const bringBack = useCallback((mentions: readonly Mention[] = []) => {
		const now = box.current;
		const isFirst = broughtTo.current !== now;
		broughtTo.current = now;
		setPicked((since) => [
			...mentions,
			...(isFirst ? spokenOf(now.text, since) : since),
		]);
	}, []);
	/** Nothing of it stands there any more: pasted later, its names are words alone. */
	const empties = () => {
		setWriting(gone);
		setPicked([]);
	};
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
		new Map<
			string,
			{ text: string; refers?: string; said: SaidOfWords; isHeld?: true }
		>(),
	);
	const [withdrawn, setWithdrawn] = useState<Words | null>(null);
	/** Messages that were on their way when the person stopped the turn. They are not tried again: they would begin another one. */
	const letGoOf = useRef(new Set<string>());
	/** Those that were on their way when they closed the session. */
	const closedUnder = useRef(new Set<string>());
	const [sent, setSent] = useState(0);
	const [trouble, setTrouble] = useState<Trouble>();
	/** What the next turn gets, as the person has chosen it or was shown it: what differs from it was changed elsewhere. */
	const knownNext = useRef<Seen["next"]>(undefined);
	/**
	 * Of each part that is kept here and not set yet, what the session had of it as far as the person knew: that counts again where it
	 * cannot be set, and what differs from it was changed elsewhere. `tried`: what was asked for since.
	 */
	const before = useRef<{ next: Seen["next"]; tried: Seen["next"][] }>(
		undefined,
	);
	/**
	 * Chosen here, and the answer to setting it was lost: each of these can have been set all the same, and later than the service was
	 * asked. `turns`: so many there were by then.
	 */
	const maybeSet = useRef<{
		tried: Seen["next"][];
		/** What was chosen last of it. */
		last: Seen["next"];
		turns: number;
		isAsked?: true;
	}>(undefined);
	/** The service had started again so often when this window looked last at what the next turn gets. */
	const restartsSeen = useRef(0);
	/** How often something was being set. What comes meanwhile is looked at after that. */
	const [settled, setSettled] = useState(0);
	/** `was`: what the person knew before another window changed it. Changed back to that, there is nothing to say any more. */
	const [elsewhere, setElsewhere] = useState<{
		was?: Seen["next"];
		line: string;
	}>();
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
	/** Once its turn is told there is nothing more of its start to show, and it stands there once. */
	const starting =
		going && !isToldOf(session, going) ? going.starts : undefined;
	const busy = lastTurn !== undefined && !lastTurn.end;
	const stopping = busy && stopAt?.turn === lastTurn.id;

	const sending = going?.id;
	const drawn = useMemo(
		() => turnsOf(session, place, sending),
		[session, place, sending],
	);
	const turns = useMemo(() => {
		const all = drawn.map((turn, i): Turn => {
			const parts = turn.parts.map((part) =>
				part.kind === "record" && notSent[part.id]
					? { ...part, whyNotSent: notSent[part.id] }
					: part,
			);
			return stopping && i === drawn.length - 1
				? { ...turn, parts, state: "running", stopping: stopAt?.at }
				: { ...turn, parts };
		});
		// The message stands where it will stand. What it begins has no more to show than that yet.
		if (going && starting)
			all.push({
				n: all.length + 1,
				at: clock(new Date(starting.at).toISOString()),
				words: going.words,
				parts: [],
				state: "running",
				starts: `Starting ${runtime.name}…`,
				since: starting.at,
				stopping: starting.stopping,
			});
		return all;
	}, [drawn, notSent, stopping, stopAt, going, starting, runtime.name]);
	const last = turns.at(-1);

	// ---- What it runs with ----
	const does = view?.capabilities ?? can ?? undefined;
	const takes = does?.mid_turn_input;
	const steers = takes === "steer";
	/** The service has said that nothing joins this turn any more. That it has ended is told later. */
	const [tooLateFor, setTooLateFor] = useState<string>();
	const cannot = cannotHave(does, runtime.name, fullAllowed);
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
			// The service cannot say what a session goes on with: that is not taken for more than it may be.
			(live.id ? "read-only" : cannot[start] ? "ask" : start),
		model:
			(busy ? lastTurn.runs.model : later.model) ??
			session.applied.model ??
			runtime.model ??
			"",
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
	const mark = ending?.mark;
	// The same list while it says the same: the turns are drawn again with a new one.
	const shownApprovals = useMemo(
		() =>
			approved.map(({ since, ...one }) => ({
				...one,
				mark: since ? approvalsEnded(limitsOf(since).label).mark : mark,
				ended: since !== undefined,
			})),
		[approved, mark],
	);
	const tighter =
		chosen.limits !== undefined &&
		strictness(chosen.limits) < strictness(runs.limits);

	/** What the next turn is worked on with, as the panel shows it. */
	const next: Choice = { ...runs, ...chosen };

	const named = ({ limits, model }: Partial<Choice>) => ({
		limits,
		model: runtime.models.find(({ id }) => id === model)?.label ?? model,
	});
	const failed =
		(
			not: string,
			unknown: string,
			still: string,
			until?: Trouble["until"],
			/** Nobody needs to know any more then that it was refused. */
			past?: Trouble["until"],
		) =>
		(error: Failed) => {
			// It can have been told while nobody knew it yet.
			if (error.unsure && until?.(live.get().session)) return;
			if (error.unsure) live.check();
			const text = wentWrong(error, not, unknown);
			setTrouble({
				text,
				until: past,
				...(error.unsure && {
					until,
					doubt: { since: live.get().view, still },
				}),
			});
			say(text);
		};
	const setting = useRef<Setting>(undefined);
	/** What of that the person has chosen. */
	const mine = useRef<Partial<Choice>>(undefined);
	/**
	 * Sets what was chosen: nothing goes to the session before that. What cannot be set is let go, and whoever waits for it is told
	 * what that was.
	 */
	const setKept = (waits = false): Setting => {
		if (setting.current) {
			setting.current.waits ||= waits;
			return setting.current;
		}
		const over = () => {
			setting.current = undefined;
			setSettled((n) => n + 1);
		};
		/** What of several choices was set counts, also where the next of them cannot be. */
		const isSet = ({ preset, model }: Seen["next"]) => {
			if (before.current)
				before.current.next = {
					...before.current.next,
					...told({ preset, model }),
				};
		};
		const tried: Seen["next"][] = [];
		const it = {
			waits,
			tried,
			done: surely(() =>
				live.setKept(isSet, (what) => {
					tried.push(told(what));
					before.current?.tried.push(told(what));
				}),
			).then(
				() => {
					mine.current = undefined;
					before.current = undefined;
				},
				(error: Failed) => {
					// It is still kept then, for the session that is opened again.
					if (isShut(error)) throw error;
					// What it falls back to was not changed elsewhere, and what differs from that was.
					knownNext.current = {
						...knownNext.current,
						...before.current?.next,
					};
					before.current = undefined;
					const kept = live.dropKept();
					if (error.unsure) {
						const { turns } = live.get().session;
						const last = told(kept);
						maybeSet.current = { tried, last, turns: turns.length };
						live.doubt();
					}
					// What the person has chosen, and else what the session had when they saw it last. What was set by then is not in it.
					const { limits, model } = mine.current ?? {};
					const isAll = !mine.current;
					mine.current = undefined;
					const not = named({
						limits: isAll || limits ? presetOf(kept) : undefined,
						model: isAll || model ? (kept.model ?? undefined) : undefined,
					});
					const what = [not.limits && limitsOf(not.limits).label, not.model];
					throw { ...error, what: what.filter(Boolean).join(" and ") };
				},
			),
		};
		setting.current = it;
		it.done.then(over, over);
		return it;
	};
	/** Keeps this for the next message. `there`: what the session has of it, as far as the person knows. What was kept before stays known. */
	const keeps = (what: Seen["next"], there: Seen["next"] = {}) => {
		const parts = PARTS.filter((name) => what[name]);
		if (!parts.length) return;
		live.choose(what);
		const { next = {}, tried = [] } = before.current ?? {};
		const knew = Object.fromEntries(parts.map((name) => [name, there[name]]));
		before.current = { next: { ...told(knew), ...next }, tried };
		// The buttons show it, so it is no news.
		knownNext.current = { ...knownNext.current, ...told(what) };
	};
	/** So many ask right now what the session has: what is chosen meanwhile is compared with that as well. */
	const looking = useRef(0);
	/** How often the person has chosen: what became of an earlier choice is no news after that. */
	const choices = useRef(0);
	const choose = (what: Partial<Choice>) => {
		setTrouble(undefined);
		choices.current++;
		const asked = { preset: what.limits, model: what.model };
		// This window may not know by now what the session has, or something waits already that could not be compared with it.
		const isUnsure =
			looking.current > 0 ||
			!live.get().isKnown ||
			(live.hasKept() && !setting.current);
		keeps(asked, knownNext.current);
		if (out.current) {
			const { seen } = out.current;
			const { preset = seen.next.preset, model = seen.next.model } = asked;
			seen.next = { preset, model };
		}
		mine.current = { ...mine.current, ...what };
		maybeSet.current = undefined;
		setElsewhere(undefined);
		// Nothing runs that it could be told: the next message looks first what the session has by now, and sets it before it goes.
		if (!live.id || live.isClosed()) return;
		if (isUnsure) return void setsOnceRead();
		sets(what);
	};
	/** Sets it in the open session, and says so. */
	const sets = (what: Partial<Choice>) => {
		const nth = choices.current;
		const isLast = () => nth === choices.current;
		const it = setKept();
		it.done
			.then(() => {
				if (!isLast()) return;
				const ends =
					what.limits && endingWith(what.limits, last?.limits, anyInForce);
				const words = [busy && fromNextTurn(named(what)), ends?.line];
				say(words.filter(Boolean).join(". "));
			})
			.catch((error: Failed) => {
				// The message that waits for it comes back, and says it.
				if (!isLast() || isShut(error) || it.waits) return;
				failed(
					"Not changed",
					"this was changed",
					"This has not been changed.",
					(now) => it.tried.some((one) => getsNext(now, one)),
				)(error);
			});
	};
	/**
	 * The same where this window may not know what the session has by now: that is asked first, at once and not only with the next
	 * message, for others can work in the session as well. What somebody else has chosen since stays, and the panel says it.
	 */
	const setsOnceRead = async (): Promise<void> => {
		// The message that is on its way looks itself, and who looks already sees this as well.
		if (out.current || looking.current > 0) return;
		looking.current++;
		try {
			let nth: number;
			do {
				const found = await compares(
					live.kept,
					undefined,
					() => !!out.current || !live.hasKept() || live.isClosed(),
				);
				nth = choices.current;
				// The panel says it, as whatever changes elsewhere (`looksAtNext`).
				if (found) await isShown();
			} while (nth !== choices.current);
			if (!out.current && live.hasKept() && !live.isClosed())
				sets(mine.current ?? {});
		} catch (error) {
			// It stays at the buttons, and is not set yet.
			if (out.current) return;
			const { detail } = error as Failed;
			// Why stands there already where a message has just come back for the same.
			const isSaid = box.current.parts.some(({ said }) =>
				said?.line.includes(detail),
			);
			// Of another session the button shows no limits yet, and the panel says that it is read. It is asked again without a message.
			const { isKnown } = live.get();
			if (!isKnown && !mine.current && isSaid) return;
			const why = isSaid ? "" : `${detail} `;
			const what = !mine.current
				? `${why}${isKnown ? "This session may have other limits than the button shows." : ""}`
				: isSaid
					? "What you chose is not set yet."
					: `Not set yet: ${detail}`;
			const text = `${what.trim()} Studio tries again ${isKnown ? "before your next message" : "by itself"}.`;
			setTrouble({ text, until: () => !live.hasKept() });
			say(text);
		} finally {
			looking.current--;
		}
	};
	/** What still waits is set as soon as the session is open and no message is on its way: the button shows it, and it holds then. */
	const setsWhatWaits = () => {
		if (!live.id || live.isClosed() || !live.hasKept() || setting.current)
			return;
		void setsOnceRead();
	};
	const isOpenNow = isKnown && link === "following" && !live.isClosed();
	const opened = useEffectEvent(() => {
		if (isOpenNow) setsWhatWaits();
	});
	// biome-ignore lint/correctness/useExhaustiveDependencies: somebody else can have opened it, or it could not be read before
	useEffect(() => opened(), [isOpenNow, view]);

	// ---- What another window changes ----
	/** What the next turn gets, as the service told it. */
	const nextOf = ({ applied, chosen }: Followed): Seen["next"] => ({
		...applied,
		...chosen,
	});
	/** "from Read only to Work in this project"; nothing where one is not known or both are the same. */
	const differs = (
		was: Seen["next"],
		has: Seen["next"],
		as = (was: string, has: string) => `from ${was} to ${has}`,
	) => {
		const nameOf = (id: string) => named({ model: id }).model;
		return [
			was.preset &&
				has.preset &&
				was.preset !== has.preset &&
				as(limitsOf(was.preset).label, limitsOf(has.preset).label),
			was.model &&
				has.model &&
				was.model !== has.model &&
				as(nameOf(was.model) ?? "", nameOf(has.model) ?? ""),
		]
			.filter(Boolean)
			.join(" and ");
	};
	const insteadOf = (saw: Seen["next"], gets: Seen["next"]) =>
		differs(saw, gets, (was, has) => `${has} instead of ${was}`);
	/** The session that this one goes on as, by its ID, until it is known what that one has. */
	const goesOnAs = useRef<string>(undefined);
	/** Why it has something else than the person saw, where nobody has changed it: it is another session, or it had not been read yet. */
	const unlike = useRef<"another" | "unseen">(undefined);
	/**
	 * What of this change was chosen here and lost its answer. Once a turn has begun without it, nobody can tell whose choice it is, and
	 * it is not said to be the person's.
	 */
	const ownOf = (was: Seen["next"], has: Seen["next"]): Seen["next"] => {
		const { tried = [], turns: n = 0 } = maybeSet.current ?? {};
		const since = live.get().session.turns.slice(n);
		const own = PARTS.filter(
			(name) =>
				has[name] !== was[name] &&
				tried.some((one) => one[name] && one[name] === has[name]) &&
				since.every(({ runs }) => !runs[name] || runs[name] === has[name]),
		);
		return Object.fromEntries(own.map((name) => [name, has[name]]));
	};
	const comesNext = nextOf(session);
	const looksAtNext = useEffectEvent(() => {
		if (!live.id || !isKnown) return;
		if (link !== "following" && link !== "over") return;
		if (going || setting.current) return;
		const was = knownNext.current;
		knownNext.current = comesNext;
		const hasRestarted = restarts !== restartsSeen.current;
		restartsSeen.current = restarts;
		// From here on it is a session as any other, unless something still waits to be compared with it.
		if (!live.hasKept()) goesOnAs.current = undefined;
		if (!was || !differs(was, comesNext)) {
			unlike.current = undefined;
			if (maybeSet.current) maybeSet.current.isAsked = true;
			return;
		}
		const own = ownOf(was, comesNext);
		const chose = { ...was, ...own };
		const isOwn = differs(was, chose) !== "";
		const changed = differs(chose, comesNext);
		// The project keeps the limits, and not a model that was chosen while a turn ran: then it is the one of that turn again.
		const isLost =
			hasRestarted &&
			chose.preset === comesNext.preset &&
			lastTurn?.runs.model === comesNext.model;
		// What the person has just chosen they see at the button. It is news where it comes late, or was not their last choice.
		const { last: lastChosen, isAsked } = maybeSet.current ?? {};
		const isLast = differs({ ...chose, ...lastChosen }, chose) === "";
		const isNews = isOwn && (isAsked || !isLast);
		if (isOwn) {
			maybeSet.current = undefined;
			// That it was not changed is over with that.
			setTrouble((now) => (now?.until?.(session) ? undefined : now));
			if (!changed && !isNews) return;
		}
		const since = (!isOwn && !isLost && elsewhere?.was) || chose;
		const what = differs(since, comesNext);
		const why = unlike.current;
		unlike.current = undefined;
		const line = [
			isNews &&
				`${isLast ? "What you chose has been set after all" : "An earlier choice of yours was set instead of the last one"}, ${differs(was, chose)}`,
			what &&
				(isLost
					? `${SERVICE_STOPPED} and has started again. The next turn changes ${what}`
					: why === "another"
						? `This session goes on as another one, which has ${insteadOf(since, comesNext)}`
						: why === "unseen"
							? `This session has ${insteadOf(since, comesNext)}. Choose again if that is not right`
							: `This session was changed elsewhere, ${what}`),
		]
			.filter(Boolean)
			.join(". ");
		setElsewhere(
			line ? { was: what && !isLost ? since : undefined, line } : undefined,
		);
		if (line) say(line);
	});
	// biome-ignore lint/correctness/useExhaustiveDependencies: these are what it looks at
	useEffect(
		() => looksAtNext(),
		[comesNext.preset, comesNext.model, isKnown, link, going, settled],
	);

	// ---- The message ----
	const back = useCallback(
		(words: Words, said?: SaidOfWords) => {
			bringBack(words.mentions);
			setWriting((before) =>
				putBefore(before, {
					text: words.text,
					parts: [
						...(words.parts ?? []),
						...(said ? wholly(words.text, said) : []),
					],
				}),
			);
		},
		[bringBack],
	);
	/**
	 * The start that was asked for last, until something has been said in its session: asked for again as the same it is one session,
	 * whatever was chosen since. What was chosen is set after it.
	 */
	const request = useRef<{ id: string; what: Partial<Choice> }>(undefined);
	const begins = async (isGivenUp: () => boolean, seen: Going["seen"]) => {
		// It can have begun with something else than that by an earlier try.
		live.choose(seen.next);
		request.current ??= {
			id: crypto.randomUUID(),
			what: { limits: next.limits, model: next.model || undefined },
		};
		const asked = request.current;
		const { limits, model } = asked.what;
		try {
			const to = await surely(
				async () => (begin ? begin(asked.id, asked.what) : ""),
				() => !isGivenUp(),
			);
			if (!isGivenUp()) live.goOn(to, { preset: limits, model });
		} catch (error) {
			const { unsure, status, detail } = error as Failed;
			if (!unsure && request.current === asked) request.current = undefined;
			const { name: agent } = runtime;
			if (unsure)
				throw {
					detail: `Studio could not find out whether ${agent} started. Send it again: that does not start ${agent} twice.`,
				};
			// The runtime's own words can say that already.
			const says = /\bstart/i.test(detail)
				? detail
				: `${agent} did not start. ${detail}`;
			const isIts = status !== null && status >= 500;
			throw {
				detail: isIts
					? `${sentenceOf(says)} Send it again. If that does not help, start ${agent} in a terminal: it says more there.`
					: says,
			};
		}
	};
	/** The buttons show what the session has by the time that it is said, or a moment has gone by. */
	const isShown = () => live.until(() => live.get().isKnown, TOLD_WITHIN);
	/**
	 * Before anything that was kept here is set: what the session has by now, and what of it somebody else has chosen since. That is let
	 * go here, and the rest that the session lacks is kept, to be set. `saw`: what is to hold here. `had`: what the session had as far as
	 * this window knew when a message went out; none for a choice.
	 */
	const compares = async (
		saw: () => Seen["next"],
		had?: Seen["next"],
		isOver = () => false,
		still = () => true,
	) => {
		const to = live.id ?? "";
		const { settings } = await surely(
			() => routes.readSession(to),
			still,
		).catch(({ code, detail }: Failed) => {
			// It stays at the buttons, and is asked again.
			if (!isOver()) keeps(saw(), had);
			throw {
				code,
				detail: `Studio could not read what this session goes on with. ${detail}`,
			};
		});
		if (isOver()) return undefined;
		const isAnother = goesOnAs.current === to;
		goesOnAs.current = undefined;
		if (!settings) return undefined;
		const sees = saw();
		const chose = told(settings.next ?? {});
		const has: Seen["next"] = { ...told(settings.now), ...chose };
		const { next = {}, tried = [] } = before.current ?? {};
		const knew: Seen["next"] = { ...had, ...next };
		const isUnseen = (name: Part) => !had && !knew[name];
		const ran = live.get().session.turns.at(-1);
		// A service that has started again has lost a model that was chosen while a turn ran, and names that of the turn. This window may
		// not have heard of it yet.
		const isLost =
			has.model === ran?.runs.model &&
			(!ran?.end || live.get().restarts !== restartsSeen.current);
		const others = PARTS.filter((name) => {
			const its = has[name];
			if (!its || !sees[name] || its === sees[name]) return false;
			const isTight = name === "preset" && isTighter(has.preset, sees.preset);
			// It has settings of its own, and another window can have it open: what was chosen there is not undone without a word, and
			// neither are its limits made wider.
			if (isAnother) return name === "model" ? !!chose.model : isTight;
			if (name === "model" && isLost) return false;
			// Who has just chosen tighter limits gets them, whatever was chosen elsewhere.
			if (
				name === "preset" &&
				mine.current?.limits === sees.preset &&
				isTighter(sees.preset, has.preset)
			)
				return false;
			// Chosen while nothing was known of it yet: that undoes nothing that the person was shown, and still makes no limits wider.
			if (isUnseen(name)) return isTight;
			// An earlier choice from here that was set after all is no news.
			return its !== knew[name] && !tried.some((one) => one[name] === its);
		});
		// The buttons are read again where they do not show that yet: nothing is known in between.
		const there = live.nextThere();
		if (others.some((name) => there[name] !== has[name])) live.doubt();
		letGo(others, has);
		// What the person saw is what they get.
		const lacks = PARTS.filter(
			(name) => !others.includes(name) && sees[name] !== has[name],
		);
		keeps(pick(sees, lacks), has);
		knownNext.current = { ...knownNext.current, ...pick(sees, others) };
		unlike.current = isAnother
			? "another"
			: others.some(isUnseen)
				? "unseen"
				: undefined;
		// It is looked at (`looksAtNext`), also where the buttons have shown it before.
		if (others.length > 0) setSettled((n) => n + 1);
		return { others, saw: sees, has };
	};
	/** For a message: it comes back where somebody else has chosen something since, and says it. */
	const goesOnWith = async (
		isGivenUp: () => boolean,
		seen: Going["seen"],
		had: Seen["next"],
	) => {
		looking.current++;
		// Taken back it holds nothing any more: what was chosen by then counts, and the panel compares that (`setsWhatWaits`).
		const found = await compares(
			() => seen.next,
			had,
			isGivenUp,
			() => !isGivenUp(),
		).finally(() => {
			looking.current--;
		});
		if (!found?.others.length) return;
		await isShown();
		// Then the panel says it (`looksAtNext`).
		if (isGivenUp()) return;
		const { others, saw, has } = found;
		const gets = { ...saw, ...pick(has, others) };
		const isAnother = unlike.current === "another";
		// It is said with the message.
		knownNext.current = undefined;
		unlike.current = undefined;
		if (!isAnother) throw changedElsewhere(saw, gets);
		throw {
			detail: `the session goes on as another one, which has ${insteadOf(saw, gets)}.`,
			asks: IF_RIGHT,
		};
	};
	/** Somebody else has chosen this: what is kept here of the same is let go, and nothing else. Of the rest it is known now what it has. */
	const letGo = (others: readonly Part[], has: Seen["next"]) => {
		live.dropKept(others);
		const { next, tried = [] } = before.current ?? {};
		if (!next || !live.hasKept()) {
			mine.current = undefined;
			before.current = undefined;
			return;
		}
		const left = PARTS.filter((name) => name in next && !others.includes(name));
		before.current = {
			next: Object.fromEntries(
				left.map((name) => [name, has[name] ?? next[name]]),
			),
			tried,
		};
		const { limits, model } = mine.current ?? {};
		const rest = told({
			limits: others.includes("preset") ? undefined : limits,
			model: others.includes("model") ? undefined : model,
		});
		mine.current = Object.keys(rest).length > 0 ? rest : undefined;
	};
	const opensAgain = async (
		isGivenUp: () => boolean,
		seen: Going["seen"],
		had: Seen["next"],
	) => {
		const asked = crypto.randomUUID();
		const { id: to, isRead } = await surely(
			() => reopen(asked),
			() => !isGivenUp(),
		).catch(({ detail }: Failed) => {
			throw {
				detail: live.get().isGone
					? `“${GO_ON}” takes your words along`
					: `the session was not opened again. ${detail}`,
			};
		});
		// Another one in the place of this one: nothing in it is news.
		if (live.id !== to) {
			followed.current = undefined;
			// What it has was not changed elsewhere, and nothing that was tried before counts for it.
			knownNext.current = { ...live.nextThere(), ...told(live.kept()) };
			unlike.current = "another";
			maybeSet.current = undefined;
			goesOnAs.current = to;
		}
		// Also where the person has given the message up: it is open, and what happens in it is told here.
		live.goOn(to);
		// Why is said where it can be read from now on.
		if (isRead) throw { detail: "this session can only be read now" };
		await goesOnWith(isGivenUp, seen, had);
	};
	/** Why the service did not take a message with what the person saw: what the session runs with now, where that is known. */
	const changedElsewhere = (saw: Seen["next"], has?: Seen["next"]) => {
		const { session: now, isKnown } = live.get();
		const gets = has ?? (isKnown ? nextOf(now) : {});
		const chose = { ...saw, ...ownOf(saw, gets) };
		const own = differs(saw, chose);
		const what = differs(chose, gets);
		if (!own && !what) return OTHER_SETTINGS;
		// It is said with the message.
		knownNext.current = undefined;
		if (own) maybeSet.current = undefined;
		const both = [
			own && `what you chose has been set after all, ${own}`,
			what && `this session was changed elsewhere, ${what}`,
		];
		return {
			detail: `${both.filter(Boolean).join(", and ")}.`,
			asks: IF_RIGHT,
		};
	};
	/**
	 * A message that was to join the turn that ran begins the next one where it comes too late. The person saw the limits of the first:
	 * under wider ones it goes only once they have seen those.
	 */
	const staysWithin = ({ now, next }: Going["seen"]) => {
		const [had, has] = [now, next].map((one) => one?.preset);
		if (!had || !has) return;
		const [was, is] = [limitsOf(had), limitsOf(has)];
		if (strictness(is.id) <= strictness(was.id)) return;
		// Sent again it begins the next turn, though nothing here has told yet that this one is over.
		setTooLateFor(lastTurn?.id);
		throw {
			detail: `it came too late for the turn with ${was.label}, and the next one has ${is.label}.`,
			asks: IF_RIGHT,
		};
	};
	/** What was known of words before this: that they may have gone is said once, and of this message only what is known now. */
	const besides = (words: Told, ids: readonly string[], said?: SaidOfWords) =>
		(words.parts ?? []).filter(
			({ said: one }) =>
				!ids.includes(one.again?.id ?? "") && !(said?.maybe && one.maybe),
		);
	/** What is still to be said of the box to whoever listens: what holds there depends on what else it has. */
	const [unsaid, setUnsaid] = useState<SaidOfWords>();
	/** It did not go, or nobody knows: its words are back in the box, once, with what is known of it now. */
	const comesHome = (id: string, words: Words, said: SaidOfWords) => {
		// Retry sends what stands in the box as well.
		const was = gaveBack.current.get(id)?.said;
		gaveBack.current.set(id, {
			text: words.text,
			refers: refersTo(words),
			said,
		});
		bringBack(words.mentions);
		setWriting((before) => {
			return was && before.parts.some((part) => part.said === was)
				? learned(before, was, said)
				: putBefore(before, {
						text: words.text,
						parts: [...besides(words, [id], said), ...wholly(words.text, said)],
					});
		});
		setUnsaid(said);
	};
	/** When each message was sent again last: what was told of it before that says nothing of what becomes of it now. */
	const sentAgain = useRef(new Map<string, { at: number }>());
	const goesOut = async (message: Going) => {
		const { id: messageId, words, seen, again } = message;
		if (again) sentAgain.current.set(messageId, again);
		letGoOf.current.delete(messageId);
		// Once it is told that this one is held or back, nobody doubts any more whether it had gone before.
		known.current.set(messageId, {
			text: words.text,
			parts: besides(words, [messageId]),
		});
		const attachments = attachmentsOf(words.text, words.mentions);
		const body = {
			message_id: messageId,
			text: words.text,
			...(attachments.length > 0 && { attachments }),
		};
		const isTold = (now: Followed) => isToldOf(now, message);
		/** Why nobody knows whether it is there: one of the tries may have brought it, whatever a later one says. */
		let doubt: WhyNot | undefined;
		/** It may have been there before this. */
		let wasThere = again !== undefined;
		/** Asked for once more under its ID, the service would answer the same. */
		let isRefusedAlways = false;
		let remembered = live.get().memory;
		const remembers = () => remembered === live.get().memory;
		/** The person was told that it counts once. */
		const promised = again?.memory !== undefined;
		const keepsPromise = () => {
			if (promised && again.memory !== live.get().memory) throw FORGOTTEN;
		};
		const isLetGo = () => letGoOf.current.has(messageId);
		const goTo = async (to: string) => {
			request.current = undefined;
			remembered = live.get().memory;
			keepsPromise();
			// The service refuses it where it would be worked on with something else. It is not tried again once the service may have
			// forgotten the try before, nor once it is told what that try has done: given back, its ID is free, and the agent would get it.
			const goesWith = async (runs_with: Seen["next"]) => {
				// It waited for something until now, and would begin another turn after the one that was stopped.
				if (isLetGo()) throw { detail: "you pressed Stop before it had gone." };
				return surely(
					() => routes.sendMessage(to, { ...body, runs_with }),
					() => remembers() && !isLetGo() && !isTold(live.get().session),
				);
			};
			await goesWith(seen.now ?? seen.next)
				.catch((error: Failed) => {
					// The turn that it was to join has ended, so it begins the next one, and the person saw what that gets.
					if (!seen.now || error.code !== "settings_changed") throw error;
					staysWithin(seen);
					return goesWith(seen.next);
				})
				.catch(async (error: Failed) => {
					const { code, unsure } = error;
					if (unsure) doubt ??= "unknown";
					// It says that of this ID whenever it is asked.
					if (code === "delivery_unknown" || code === "message_id_reused") {
						doubt = "runtime";
						isRefusedAlways = true;
					}
					// The bridge looks first whether it has it: what it refuses has never been there, as far as it remembers.
					else if (code && !isShut(error) && (!again || promised)) {
						wasThere = false;
						// It looks for the message and then at the settings, so the tries before have not brought it either.
						if (code === "settings_changed" && remembers()) doubt = undefined;
					}
					if (code !== "settings_changed") throw error;
					live.doubt();
					await isShown();
					// What was chosen meanwhile is held against what somebody else has chosen, as any other.
					await looksFirst();
					throw changedElsewhere(seen.next);
				});
			if (await live.until(isTold, TOLD_WITHIN)) return;
			// The session had ended for this window, and somebody else has opened it again: it is there, and nothing here tells of it.
			if (live.get().link === "over") live.open();
		};
		const setsKept = () =>
			setKept(true).done.catch((error: Failed & { what?: string }) => {
				if (isShut(error)) throw error;
				const { what, detail, unsure } = error;
				throw unsure
					? {
							detail: `Studio does not know whether ${what} was set.`,
							asks: "Look at the buttons, and send it again.",
						}
					: { detail: `${what} could not be set. ${detail}` };
			});
		const isGivenUp = () => out.current?.id !== messageId;
		/** What this window knew that the session goes on with, without what was chosen here and is not set yet. */
		const had = live.nextThere();
		/** Something is kept that could not be set: the session can have been changed since. */
		const looksFirst = async () => {
			if (!live.hasKept() || setting.current) return;
			await goesOnWith(isGivenUp, seen, had);
			if (isGivenUp()) throw GIVEN_UP;
		};
		/** Has first a session for it, and shows that in the turns. */
		const goFirst = async (has: typeof begins | typeof opensAgain) => {
			const starts = { at: Date.now() };
			say(`Starting ${runtime.name}`);
			goes({ ...message, starts });
			const isOver = () => {
				if (isGivenUp()) throw GIVEN_UP;
			};
			await has(isGivenUp, seen, had).finally(isOver);
			await setsKept().finally(isOver);
			goes({ ...message, starts: { ...starts, sent: true } });
			await goTo(live.id ?? "");
		};
		try {
			keepsPromise();
			if (!live.id) await goFirst(begins);
			else if (live.isClosed()) await goFirst(opensAgain);
			else
				await looksFirst()
					.then(setsKept)
					.then(() => goTo(id))
					.catch((error: Failed) => {
						// It has been closed just now, or the service has started again, and this window did not know it yet. Where the runtime can
						// have it, by a try before or though the person was told that it counts once, that is said first.
						if (!isShut(error)) throw error;
						if (closedUnder.current.delete(messageId)) {
							wasThere = false;
							throw { detail: "you closed the session before it had gone." };
						}
						if (!doubt && !promised) return goFirst(opensAgain);
						if (isUnknown(error)) doubt = "service";
						throw error;
					});
		} catch (error) {
			if (error === GIVEN_UP) return;
			doubt ??= wasThere ? "unknown" : undefined;
			// The session tells itself what became of a message that it took, a moment later at times.
			if (
				doubt
					? await live.until(isTold, TOLD_WITHIN)
					: isTold(live.get().session)
			)
				return;
			if (out.current?.id === messageId) goes(null);
			known.current.delete(messageId);
			const { detail = "", asks, code, status } = error as Partial<Failed>;
			/** What was said of words in it that went before, as another message. */
			const before = new Set(
				besides(words, [messageId]).flatMap(({ said }) => said.maybe ?? []),
			);
			if (!doubt)
				return comesHome(
					messageId,
					words,
					before.size > 0
						? mayHave([...before].join(" "), detail)
						: {
								line: `Not sent: ${asks ? `${detail} ${asks}` : detail}`,
								wrong: true,
							},
				);
			live.check();
			/** The service does not know it, or may not know it any more. */
			const isForgotten =
				error === FORGOTTEN || isShut({ code } as AgentFailure);
			// Without an answer, or where the doubt says it all, there is no reason of its own.
			const saysNothing = status === null || isRefusedAlways || isForgotten;
			// Another message with these words may have gone as well: then once is not all that the agent can get.
			const isCertain =
				before.size === 0 && (!again || promised) && !isForgotten;
			comesHome(
				messageId,
				words,
				inDoubt(
					doubt,
					saysNothing ? undefined : detail,
					isRefusedAlways
						? undefined
						: {
								id: messageId,
								text: words.text,
								refers: refersTo(words),
								memory: isCertain ? remembered : undefined,
							},
				),
			);
		}
	};
	/** The message that stands in the box, where it was sent before. Known to be there, whoever sends its words wants them done again. */
	const wasSent = sameAgain(writing);
	const same =
		wasSent &&
		wasSent.refers === refersTo({ text: wasSent.text, mentions: picked }) &&
		!goesOn(session, wasSent.id)
			? wasSent
			: undefined;
	/** It is certain that it counts once, and that is said. */
	const isOnce = same !== undefined && same.memory === memory;
	/** The ID of a message with these words: a service that knows it already does not give it to the agent twice, whatever is certain here. */
	const asBefore = (
		words: Words,
		answers?: string,
	): Pick<Going, "id" | "again"> =>
		same?.text === words.text && same.refers === refersTo(words)
			? {
					id: same.id,
					again: { at: Date.now(), memory: isOnce ? memory : undefined },
				}
			: { id: answers ? idOfAnswer(answers) : crypto.randomUUID() };
	/** The turn that the person ended with an answer to its question. */
	const answered = useRef<{ turn: string; question: string }>(undefined);
	/** Sends it, unless another one is on its way: whoever pressed twice meant it once. */
	const goOut = (words: Words) => {
		if (out.current || !isKnown) return false;
		// That answer came back, and nothing has come after its turn: this is the answer now.
		const answers =
			answered.current?.turn === lastTurn?.id
				? answered.current?.question
				: undefined;
		const message = {
			...asBefore(words, answers),
			words,
			seen: asSeen(goesInto),
		};
		setTrouble(undefined);
		setElsewhere(undefined);
		setWithdrawn(null);
		goes(message);
		void goesOut(message).finally(setsWhatWaits);
		return true;
	};
	const question =
		requests[at]?.about?.kind === "question" && !stopping
			? requests[at]
			: undefined;
	/** It takes what is written as its answer, and its turn goes on. Any other question is answered by a message, after its turn. */
	const takesWords =
		question?.about?.kind === "question" && question.about.takes !== undefined;
	const tooMany = takesWords
		? undefined
		: tooManyIn({ text: draft, mentions: picked });
	/** A message joins the turn that runs. */
	const goesInto = steers && !question && tooLateFor !== lastTurn?.id;
	/** What the person sees that the message is worked on with. */
	const asSeen = (joins: boolean): Going["seen"] => ({
		now: busy && joins ? settingsOf(runs) : undefined,
		next: settingsOf(next),
	});
	const send = () => {
		const words: Words = {
			...taken(writing),
			chips: [],
			mentions: spokenOf(draft, picked),
		};
		if (!words.text || out.current || !isKnown) return;
		// One answer is on its way: what is written now stays.
		if (question && answering.current.has(question.id)) return;
		if (question && takesWords) {
			empties();
			if (same) gaveBack.current.delete(same.id);
			setSent((n) => n + 1);
			return void answer(question, "once", undefined, words.text, words);
		}
		empties();
		// From here on it is on its way again.
		if (same) gaveBack.current.delete(same.id);
		if (!busy || steers || question) setSent((n) => n + 1);
		if (!question || !lastTurn) return void goOut(words);
		// The turn that asked cannot take it: it goes when that has ended.
		setWithdrawn(null);
		const message = {
			...asBefore(words, question.id),
			words,
			after: lastTurn.id,
		};
		goes({ ...message, answers: question.id, seen: asSeen(false) });
		void answer(question, "stop");
	};
	/** What was said of a message whose answer may have ended the turn: once it has, this is not so any more. */
	const maybeEnds = useRef<{
		turn: string;
		/** Left out once the person has ended the turn without it. */
		question?: string;
		said: SaidOfWords;
		ended: SaidOfWords;
	}>(undefined);
	/** This answer was to stop the turn, and did not count: the request waits on, or something else came of it. */
	const endsNothing = (request: string, unsure = false) => {
		setStopAt((was) => (was?.by === request ? undefined : was));
		const message = out.current;
		if (message?.answers !== request) return;
		goes(null);
		const why = unsure
			? "Studio does not know whether your answer ended the turn"
			: "your answer did not end the turn";
		const { id, words, after, again } = message;
		const doubts = (not?: string) =>
			inDoubt("unknown", not, {
				id,
				text: words.text,
				refers: refersTo(words),
				memory: again?.memory,
			});
		const said = again ? doubts(why) : { line: `Not sent: ${why}` };
		if (unsure && after)
			maybeEnds.current = {
				turn: after,
				question: request,
				said,
				ended: again
					? doubts()
					: { line: "Not sent yet. The turn has ended: you can send it now" },
			};
		if (again) return comesHome(id, words, said);
		back(words, said);
		say(said.line);
	};
	const endsAfterAll = (now: Followed) => {
		const { turn, question, said, ended } = maybeEnds.current ?? {};
		if (!turn || !said || !ended) return;
		if (!now.turns.some(({ id, end }) => id === turn && end)) return;
		if (question) answered.current = { turn, question };
		maybeEnds.current = undefined;
		if (writing.parts.some((part) => part.said === said)) setUnsaid(ended);
		for (const one of gaveBack.current.values())
			if (one.said === said) one.said = ended;
		setWriting((before) => learned(before, said, ended));
	};
	// A turn that the answer ended: now it can go.
	const waitsFor = going?.after;
	const hasEnded = session.turns.some(
		(turn) => turn.id === waitsFor && turn.end,
	);
	const release = useEffectEvent(() => {
		if (!going) return;
		const { after, answers, ...message } = going;
		if (after && answers) answered.current = { turn: after, question: answers };
		// The try before has brought it meanwhile.
		if (isToldOf(session, message)) return goes(null);
		goes(message);
		void goesOut(message).finally(setsWhatWaits);
	});
	useEffect(() => {
		if (waitsFor && hasEnded) release();
	}, [waitsFor, hasEnded]);

	const heldMessage = session.held[0];
	const held = useMemo(
		(): Words | null =>
			heldMessage
				? {
						...wordsOf(heldMessage),
						parts: partsOf(heldMessage, known.current),
					}
				: null,
		[heldMessage],
	);
	/** What is left of messages that went as one without these of them; undefined where one of these is not found in there. */
	const leftOf = (
		text: string,
		message: Message,
		isOut: (id: string) => boolean,
	) =>
		withoutMessages(
			text,
			idsOf(message).map((id) => ({
				words: (known.current.get(id) ?? gaveBack.current.get(id))?.text,
				isOut: isOut(id),
			})),
		);
	/** The message that is being taken back, by its ID: a second press would bring its words again. */
	const comes = useRef<string>(undefined);
	/** What the person wants done with the words of messages that they took back, where the service has not told yet that it did it. */
	const wanted = useRef(new Map<string, (was: UserTurn) => void>());
	/** Takes the held message back, and does this with its words. */
	const takeBack = async (
		then: (words: Words, inBox: ReadonlySet<string>) => void,
	) => {
		if (!heldMessage || !held) return;
		const { message_id } = heldMessage;
		if (comes.current === message_id) return;
		comes.current = message_id;
		setTrouble(undefined);
		const isIt = (one: Message) => idsOf(one).includes(message_id);
		// With what it referred to then: another window can have added to it, and nothing has told so yet.
		const comesTo = (was: UserTurn) => {
			wanted.current.delete(message_id);
			// They can stand in the box as well, since they were in doubt.
			const inBox = idsOf(heldMessage).filter((id) => {
				const had = gaveBack.current.get(id);
				return had && withoutWords(box.current, had) !== box.current;
			});
			then({ ...held, ...wordsOf(was) }, new Set(inBox));
		};
		wanted.current.set(message_id, comesTo);
		try {
			const was = await surely(() => routes.withdrawMessage(id, message_id));
			// The event can have been quicker, and has brought it then.
			if (wanted.current.has(message_id)) comesTo(was);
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
					"The message is still held.",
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
	/** The last answer to each that the service has not replied to: if one of them waits again, the reply says it. */
	const underWay = useRef(new Map<string, object>());
	const isOnItsWay = (request: string, is: boolean) => {
		const all = new Set(answering.current);
		if (is) all.add(request);
		else all.delete(request);
		answering.current = all;
		setOnTheirWay(all);
	};
	/** The answers of which nobody knows whether they arrived. */
	const doubted = useRef(new Map<string, Doubt>());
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
	/** Answers in words that came back into the message box, until it is known what became of their questions. */
	const wroteBack = useRef(
		new Map<string, { text: string; said: SaidOfWords }>(),
	);
	/**
	 * One that had arrived after all is no draft any more, and what was written after it stays. Of any other nothing is said there
	 * while the card says it; with the card gone, the box does.
	 */
	const settleWritten = (now: Followed) => {
		for (const [request, had] of wroteBack.current) {
			const { answered, over } = requestIn(now, request) ?? {};
			if (!over) continue;
			wroteBack.current.delete(request);
			const isIt =
				over.source !== "void" &&
				Object.values(answered?.answers ?? {}).includes(had.text);
			const line = "Not sent: the question was over already";
			setWriting((before) =>
				isIt
					? withoutWords(before, had)
					: learned(before, had.said, { line, answers: request }),
			);
		}
	};
	// biome-ignore lint/correctness/useExhaustiveDependencies: what the session tells is what this waits for
	useEffect(() => settleWritten(session), [session]);
	const answer = async (
		request: Request,
		what: RequestAnswer,
		why?: string,
		/** What they chose, or wrote. */
		said?: string,
		/** It stood in the message box, and nowhere else: where it was not the answer, it is there again, and refers to what it did. */
		written?: Words,
	) => {
		isOnItsWay(request.id, true);
		const it = {};
		const isLast = () => underWay.current.get(request.id) === it;
		underWay.current.set(request.id, it);
		setNotArrived(({ [request.id]: _, ...others }) => others);
		doubted.current.delete(request.id);
		setTrouble(undefined);
		if (why) reasons.current.set(request.id, why);
		const message = what === "deny" ? why?.trim() || undefined : undefined;
		if (what === "stop" && out.current) letGoOf.current.add(out.current.id);
		// "Stop the turn", without a message that goes with it.
		if (what === "stop" && out.current?.answers !== request.id)
			delete maybeEnds.current?.question;
		if (what === "stop" && lastTurn)
			setStopAt({ turn: lastTurn.id, at: Date.now(), by: request.id });
		const option = OPTIONS[what];
		const { about } = request;
		const answers =
			said !== undefined &&
			about?.kind === "question" &&
			about.takes !== undefined
				? Object.fromEntries(about.takes.map((id) => [id, said]))
				: undefined;
		const isWaiting = (now: Followed) =>
			waitingOf(now, place).some(({ id }) => id === request.id);
		try {
			await surely(() =>
				routes.replyToRequest(id, request.id, { option, message, answers }),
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
			const { session: now } = live.get();
			const isOver = !isWaiting(now) && (failure.unsure || !isSending(now));
			if (written) {
				const said = { line: ANSWERED_BEFORE, answers: request.id };
				const { text, mentions } = written;
				back({ text, chips: [], mentions }, said);
				wroteBack.current.set(request.id, { text, said });
				settleWritten(now);
			}
			// The person has answered it again since: what became of this one is no news.
			if (!isLast()) return;
			isOnItsWay(request.id, false);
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
				const doubt = failure.unsure
					? { since: live.get().view, still: NOT_ANSWERED }
					: undefined;
				if (doubt) doubted.current.set(request.id, doubt);
				// Its card shows it. Whoever has turned to another request is told where they are.
				if (lookedAt.current === request.id) return say(line);
				const text = `An answer that you gave before counts for nothing yet. ${line}`;
				setTrouble({
					text,
					at: request.id,
					until: (now) => !isWaiting(now),
					doubt,
				});
				say(text);
			}
		} finally {
			if (isLast()) underWay.current.delete(request.id);
		}
	};
	/** Before there is a turn. What nobody has sent yet is not sent, and the turn that comes of the rest stops as soon as it is there. */
	const stopStarting = (one: Going) => {
		if (!one.starts || one.starts.stopping) return;
		if (one.starts.sent) {
			goes({ ...one, starts: { ...one.starts, stopping: Date.now() } });
			return say("Stopping");
		}
		goes(null);
		if (request.current) {
			giveUp?.(request.current.id);
			request.current = undefined;
			// It had begun already, and what was chosen was being set.
			if (live.id) live.leave();
		}
		known.current.delete(one.id);
		const why = `you stopped it before ${runtime.name} had started`;
		// It may have gone before that all the same, and the record can still tell so.
		if (one.again) {
			const { id, words } = one;
			const again = {
				id,
				text: words.text,
				refers: refersTo(words),
				memory: undefined,
			};
			return comesHome(id, words, inDoubt("unknown", why, again));
		}
		const line = `Not sent: ${why}`;
		back(one.words, { line });
		say(line);
	};
	const stop = () => {
		if (out.current?.starts) return stopStarting(out.current);
		if (!busy || stopping) return;
		if (out.current) letGoOf.current.add(out.current.id);
		setTrouble(undefined);
		// "Stop the turn and apply now": it is tried once more where it could not be set.
		setsWhatWaits();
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
					"The turn still runs. Studio does not know whether your Stop arrived.",
					hasEnded,
					hasEnded,
				)(error);
			});
	};
	const letsGo = () => {
		if (out.current) closedUnder.current.add(out.current.id);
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
			.catch(
				failed(
					"Not revoked",
					"this was revoked",
					"Your approval is still in force. Studio does not know whether your Revoke arrived.",
					isRevoked,
				),
			);
	};

	// ---- What happens, as it is told ----
	const changes = useEffectEvent((was: Followed | undefined, now: Followed) => {
		endsAfterAll(now);
		// A message that has gone has its own place now.
		if (going && !going.after && isToldOf(now, going)) {
			goes(null);
			if (going.starts?.stopping) stop();
		}
		const returned = now.returned.slice(was?.returned.length ?? 0);
		for (const one of returned) comesBack(one, now, was === undefined);
		/** Others stand in the box as well by now. */
		const hasMore = returned.length > 0 && broughtTo.current === box.current;
		for (const [id, { text, refers, said }] of gaveBack.current) {
			// Of a session that is gone nothing is told: that it is closed is what this window makes of it.
			const it = { id, again: sentAgain.current.get(id) };
			if (isGone || !isToldOf(now, it)) continue;
			const isHeld = now.held.some((one) => idsOf(one).includes(id));
			const cameBack = now.returned.filter((one) => isBack(one, it)).at(-1);
			// It came back as one that may have arrived, and now it is known that it has: nobody is to send it twice.
			const learns: SaidOfWords = isHeld
				? { line: HELD_ALREADY, caution: true, maybe: HELD_ALREADY }
				: !cameBack
					? { line: ALREADY_SENT, caution: true, maybe: ALREADY_SENT }
					: cameBack.may_have_arrived
						? // The service says from now on that it does not know, whenever it is asked for this one.
							{ ...said, again: undefined }
						: { line: notSentAs(cameBack.reason) };
			// The words in the box have what they were told the first time, whatever happens after that.
			const knows = learns.line === said.line && !said.again ? said : learns;
			/** The box has this message, and nothing else. The same words that refer to something else are another one. */
			const isAll =
				writing.text === text &&
				refersTo({ text, mentions: picked }) === refers;
			// What is held can still come back. Where the box has nothing else, it is cleared, and then its words come again.
			if (isHeld && !isAll)
				gaveBack.current.set(id, { text, refers, said: knows, isHeld });
			else gaveBack.current.delete(id);
			if (knows === said) continue;
			// It stood in the box when Retry sent it, and has left it: that is no news.
			const hasLeft = !cameBack && isAll && going?.id === id;
			// What was promised of it does not hold any more: that is said with this, and not once more after it (`forgets`).
			const isPromised =
				said.again?.memory !== undefined &&
				said.again.memory === remembered.current;
			if (
				!hasLeft &&
				(knows.line !== said.line || isPromised) &&
				writing.parts.some((part) => part.said === said)
			) {
				say(knows.line);
				remembered.current = memory;
			}
			if (isAll && !cameBack && !hasMore) empties();
			else setWriting((before) => learned(before, said, knows));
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
		const asks = comes.filter(({ id }) => !underWay.current.has(id));
		if (asks[0]) {
			const first = askedIn(
				asks[0],
				{ name, runtime, folder },
				over.length > 0,
			);
			say(
				asks.length > 1
					? `${asks.length} requests wait for you. The first: ${first}`
					: first,
			);
		}
		if (!was) return;
		const before = was.turns.at(-1);
		const after = now.turns.at(-1);
		if (after?.end && !(before?.id === after.id && before.end)) {
			const all = turnsOf(now, place, out.current?.id);
			const how = all.at(-1);
			const ended = how && endedAs(how, toldBefore(all).at(-1));
			if (ended) say(ended);
		} else if (after?.end && looksAt(after) > looksAt(before)) {
			const all = turnsOf(now, place, out.current?.id);
			const how = all.at(-1);
			const found = how && foundAs(how, toldBefore(all).at(-1));
			if (found) say(found);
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
				.find((then) => then)?.(one);
		if (one.record) return;
		// Sent again since they went on, or what becomes of them is still to come: their words are no longer these.
		const isOn = (id: string) =>
			goesOn(now, id) || !isBack(one, { id, again: sentAgain.current.get(id) });
		const ids = idsOf(one).filter((id) => !isOn(id));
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
		if (ids.every(isThere)) return;
		const left = leftOf(one.text, one, isOn);
		const hasMore = left === undefined;
		const text = left ?? one.text;
		const parts = partsOf({ ...one, text }, known.current);
		if (out.current && ids.includes(out.current.id)) goes(null);
		for (const id of ids) known.current.delete(id);
		const may = one.may_have_arrived
			? maybeSent(one.reason === "service-restarted" ? "service" : "runtime")
			: hasMore
				? ALREADY_SENT
				: undefined;
		const line = may ?? notSentAs(one.reason);
		const said = {
			line,
			caution: may !== undefined || undefined,
			maybe: may,
			wrong: one.reason !== "turn-interrupted",
		};
		// Of those that were sent last the words can stand in the box already: they come with the others now.
		for (const id of ids) {
			const had = gaveBack.current.get(id);
			if (!had || withoutWords(writing, had) === writing) continue;
			gaveBack.current.delete(id);
			setWriting((before) =>
				withoutWords(learned(before, had.said, said), { text: had.text, said }),
			);
		}
		// The project can have the session again, and then it holds the message still.
		if (isGone) for (const id of ids) gaveBack.current.set(id, { text, said });
		back(
			{ ...wordsOf(one), text, parts: besides({ text, parts }, [], said) },
			said,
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
		// Words that came back for another reason were never in that turn.
		setWriting((before) =>
			before.text.trim() && before.parts.length === 0
				? saying(before, { line: ENDED.stopped.message })
				: before,
		);
	});
	// biome-ignore lint/correctness/useExhaustiveDependencies: it is what this waits for
	useEffect(() => stopped(), [stopping]);

	/** The service may have forgotten what it was sent: that it counts once is not certain any more. */
	const remembered = useRef(memory);
	const forgets = useEffectEvent(() => {
		const before = remembered.current;
		remembered.current = memory;
		if (!same || same.memory !== before || isOnce) return;
		for (const { said } of writing.parts)
			if (said.again === same) return say(said.line);
	});
	// biome-ignore lint/correctness/useExhaustiveDependencies: it is what this waits for
	useEffect(() => forgets(), [memory]);

	const tellUnsaid = useEffectEvent(() => {
		if (!unsaid) return;
		setUnsaid(undefined);
		say(isOnce && unsaid.again === same ? same.line : unsaid.line);
	});
	// biome-ignore lint/correctness/useExhaustiveDependencies: it is what this waits for
	useEffect(() => tellUnsaid(), [unsaid]);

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
			maybe: mayHaveArrived ? maybeSent("service") : undefined,
			unchecked: true,
		});
	};

	/** Why nothing goes on here: the runtime has thrown the conversation away, or somebody has removed the session. */
	const only = isGone
		? "This session is not in this project any more"
		: link === "over" && view?.info.resumable === false
			? ONLY_READ(runtime.name)
			: undefined;
	/** The service has not said anything of it yet, and does not answer. */
	const unread = turns.length === 0 && isLost && !view;
	const outOfDate =
		failure &&
		!only &&
		`${unread ? "This session could not be read" : "What you see may be out of date"}: ${failure.detail || "Studio is not told what the agent does."}`;
	useEffect(() => {
		if (only) say(`${only}. You can still read it here`);
	}, [only, say]);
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
	// Nobody tells that nothing is told any more.
	// biome-ignore lint/correctness/useExhaustiveDependencies: it counts from what was told last
	useEffect(() => {
		if (!busy || link !== "following") return;
		const asks = setInterval(live.check, STILL_THERE);
		return () => clearInterval(asks);
	}, [live, busy, link, session]);
	/** The session has been read since something was in doubt: it says what became of that, and else that is as it was before. */
	const readAgain = useEffectEvent(() => {
		// The service can be further than what has been told here.
		if (link !== "following" || !view || session.seq < view.last_seq) return;
		const isRead = (doubt?: Doubt) => doubt && doubt.since !== view;
		for (const [id, doubt] of doubted.current) {
			if (!isRead(doubt)) continue;
			doubted.current.delete(id);
			if (!requests.some((one) => one.id === id)) continue;
			setNotArrived((all) => ({ ...all, [id]: doubt.still }));
			if (lookedAt.current === id) say(doubt.still);
		}
		if (!trouble?.doubt || !isRead(trouble.doubt)) return;
		const { until, at, doubt } = trouble;
		if (until?.(session)) return setTrouble(undefined);
		setTrouble({ text: doubt.still, until, at });
		say(doubt.still);
	});
	// biome-ignore lint/correctness/useExhaustiveDependencies: it is what this waits for
	useEffect(() => readAgain(), [view, link, session]);
	const lines: ComposerLine[] = [
		// It stays while it is tried again, with the button that was pressed.
		...(outOfDate
			? [
					{
						id: "lost",
						text: outOfDate,
						wrong: true,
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
		...(only
			? [
					{
						id: "only-read",
						text: `${only}. You can still read it here.`,
						action: startNew && {
							label: GO_ON,
							onSelect: () => {
								empties();
								startNew(draft, spokenOf(draft, picked));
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
						wrong: true,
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
		...(elsewhere && !only
			? [
					{
						id: "elsewhere",
						text: `${elsewhere.line}.`,
						wrong: true,
					},
				]
			: []),
		...linesFor({
			// The card says it of the question that it shows.
			writing: withoutSaid(isOnce ? asSame(writing, same) : writing, question),
			chosen: named(chosen),
			joins:
				chosen.limits && goesInto && !stopping
					? limitsOf(runs.limits).label
					: undefined,
			ending: ending?.line,
			applyNow: tighter && !stopping ? stop : undefined,
		}),
	];
	const goesWhere = goesInto
		? "Goes to the agent while it works"
		: takes || question
			? "Sent when the agent is done"
			: "Goes to the agent while it works, or is sent when it is done";
	return {
		name,
		runtime,
		folder,
		turns,
		last,
		busy: busy || starting !== undefined,
		stopping: stopping || starting?.stopping !== undefined,
		untold: isLost || (link === "opening" && failure !== undefined),
		shutsDownAfter: 10,
		stop,
		letsGo,
		retry: (words) => {
			if (goOut(words)) return setSent((n) => n + 1);
			const first = out.current;
			const text = first
				? "Not sent again: your last message is still on its way."
				: "Not sent again: Studio is still reading this session. Try it in a moment.";
			setTrouble({ text, until: (now) => !!first && isToldOf(now, first) });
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

		reads: !isKnown,
		isRead: only !== undefined,
		limits: runs.limits,
		noLimits: isKnown && runs.limits === "full",
		cannot,
		model: runs.model,
		chosen,
		tighter: tighter && chosen.limits ? limitsOf(chosen.limits).label : "",
		choose,
		approvals: shownApprovals,
		revoke,

		draft,
		setDraft: (text, edit) =>
			setWriting((before) => edited(before, text, edit)),
		lines,
		placeholder:
			!busy || stopping
				? "Ask about your data…"
				: last?.state === "waiting"
					? goesInto
						? ANSWER_ABOVE
						: ANSWER_FIRST
					: goesInto
						? "Write to the agent…"
						: "Write the next message…",
		meaning: question
			? takesWords
				? "Send your answer"
				: "Send your answer. It ends this turn."
			: busy
				? goesWhere
				: undefined,
		unavailable:
			draft.trim() === ""
				? WRITE_FIRST
				: only
					? `Nobody takes it here any more. “${GO_ON}” takes your words along.`
					: !isKnown
						? unread
							? "Nothing can be sent before this session has been read."
							: "Studio is reading this session. You can send this in a moment."
						: question && onTheirWay.has(question.id)
							? "Your answer is on its way to the agent."
							: stopping
								? "The agent is stopping. You can send this in a moment."
								: (tooMany ??
									(starting
										? `${runtime.name} is starting. You can send this in a moment.`
										: going
											? "Your last message is on its way. You can send this in a moment."
											: undefined)),
		send,
		strays:
			question &&
			writing.parts.some(
				({ said: { answers } }) =>
					answers !== undefined && answers !== question.id,
			),
		sent,
		toTheEnd: () => setSent((n) => n + 1),
		say,
		first: turns.length === 0 && link !== "opening" && !unread,
		unread,
		opening: turns.length === 0 && link === "opening",

		refers: look && {
			look,
			picked,
			onPick: (mention) => setPicked((before) => [...before, mention]),
		},
		attaches: false,
		view: false,
		setView: nothing,
		tabs: [],
		chips: NONE,
		pin: nothing,
		remove: nothing,
		offered: [],
		added: false,
		peekOf: noPeek,

		onItsWay: starting ? null : (going?.words ?? null),
		held,
		editHeld: () =>
			void takeBack((words, inBox) => {
				for (const id of inBox) {
					const had = gaveBack.current.get(id);
					if (had) setWriting((before) => withoutWords(before, had));
				}
				back(words);
			}),
		withdraw: () =>
			void takeBack((words, inBox) => {
				say("Message withdrawn");
				// What stands in the box is theirs there, and is not put back a second time.
				const text = leftOf(words.text, heldMessage, (id) => inBox.has(id));
				if (text === undefined) return setWithdrawn(words);
				if (text)
					setWithdrawn(
						inBox.size > 0
							? { text, chips: [], mentions: words.mentions }
							: words,
					);
			}),
		withdrawn,
		putBack: () => {
			if (!withdrawn) return;
			// What cannot go as one message is for the box, which says so.
			const goes = busy && !stopping && !tooManyIn(withdrawn);
			if (!(goes && goOut(withdrawn))) back(withdrawn);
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
/** The service holds this message, or the runtime has it. Its ID can have come back before that: then it was free, and was used again. */
const goesOn = ({ turns, held }: Followed, id: string) => {
	const has = (one: Message) => idsOf(one).includes(id);
	return (
		held.some(has) ||
		turns.some(
			({ sent, items }) =>
				(sent && has(sent)) ||
				items.some((item) => item.kind === "sent" && has(item.data)),
		)
	);
};
/** It came back, since it was sent again if it was. */
const isBack = (
	one: Followed["returned"][number],
	{ id, again }: { id: string; again?: { at: number } },
) => idsOf(one).includes(id) && !(again && Date.parse(one.at) < again.at);
/** What became of it is told. That it came back before it was sent again is no news of that. */
const isToldOf = (now: Followed, it: { id: string; again?: { at: number } }) =>
	goesOn(now, it.id) || now.returned.some((one) => isBack(one, it));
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
		// Nobody can say what its names referred to: they are words, and whoever sends them picks again.
		words: { text: one.text, chips: [] },
		after: n + 1,
		sentSince: sentAfter(session, one),
		mayHaveArrived: one.may_have_arrived ?? false,
		record: one.record,
	};
}
