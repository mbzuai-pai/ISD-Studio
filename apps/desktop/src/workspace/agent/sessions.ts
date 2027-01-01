// The sessions of one project as this window has them: those that the service lists, those that are open here, which of them the panel
// shows, and the one that has not begun yet. What happens in each comes through `live.ts`; `AgentSessions.tsx` keeps them alive while
// another one is shown. Nothing here draws.
import type * as client from "@/agent-bridge/client";
import type { AgentFailure } from "@/agent-bridge/client";
import type { ListedSession, ProviderOffer } from "@/agent-bridge/types";
import type { Mention } from "@/design-system/components";
import { agentName } from "@/design-system/components/actors";
import type { NotKept } from "../NameField";
import { openedIn } from "./card";
import {
	type AgentRoutes,
	isShut,
	isUnknown,
	LiveSession,
	TOLD_WITHIN,
} from "./live";
import { type Offer, offersOf, sentenceOf } from "./offers";
import type { AgentSession, Choice, Turn } from "./session";
import { START, tighterOf } from "./words";

/** What the window asks of the service about a project's sessions. */
export type SessionsRoutes = AgentRoutes &
	Pick<
		typeof client,
		| "listSessions"
		| "startSession"
		| "withdrawStart"
		| "resumeSession"
		| "openSession"
		| "renameSession"
		| "closeSession"
	> & { listProviders: (fresh?: boolean) => Promise<ProviderOffer[]> };

/** One that this window follows, or that is to begin with its first message. `key` stays when it gets its ID. */
export type Opened = {
	key: string;
	live: LiveSession;
	provider?: string;
	/** The limits that it begins with, where none are chosen for it. */
	start?: Choice["limits"];
};

export type Offers = {
	/** Left out until they have come once. */
	all?: readonly Offer[];
	/** They are being asked for. */
	looking: boolean;
	/** Why they did not come. */
	failure?: string;
	/** When that was, in either case. */
	at?: number;
};

/** What a session came to while the person was in another one. */
export type Unseen = "new answer" | "failed" | "interrupted";
const UNSEEN: Partial<Record<Turn["state"], Unseen>> = {
	done: "new answer",
	failed: "failed",
	interrupted: "interrupted",
};

/** A name that a session did not get. */
export type Unsaved = NotKept & {
	id: string;
	/** What the session is called instead. */
	about: string;
	/** Empty where the person took the name back. */
	name: string;
	/** The project does not have the session any more. */
	isGone: boolean;
};

export type SessionsNow = {
	/** The oldest first. Left out until they have come once. */
	listed?: readonly ListedSession[];
	/** Why they did not come the last time. */
	failure?: string;
	opened: readonly Opened[];
	/** The key of the one that the panel shows. */
	shown: string;
	/** The person is giving the one that is shown another name, in the panel's header. Each time has a number of its own. */
	naming?: number;
	/** Names that were not kept, of which the person has gone on. */
	unsaved: readonly Unsaved[];
	/** What came of closing them here, by ID. They can have gone on since (`closedAs`). */
	closed: Readonly<Record<string, Closed>>;
	/** The IDs of those that are being closed. */
	closing: Readonly<Record<string, "now" | "for long">>;
	offers: Offers;
};
/** What came of closing a session: it is closed, or why it is `not`. `turns`: so many it had then, once this window has read it. */
export type Closed = {
	at: number;
	hadAllowed: boolean;
	turns?: number;
	not?: NotKept;
};
/** Nothing is said of closing that is over within this time. */
const CLOSES_WITHIN = 500;

const reasonOf = (failure: AgentFailure) =>
	sentenceOf(failure.detail || "The service did not say why");

/** Its runtime holds it. */
export const isHeld = ({ state }: ListedSession) =>
	!["closed", "failed"].includes(state);

/** A name as the service keeps it: in one line, without the signs that show nothing. */
const kept = (name: string) =>
	name
		.replace(/\p{Cf}/gu, "")
		.trim()
		.replace(/\s+/g, " ");
/** Whether it is called so by now; with an empty name, whether it has none of the person's own. */
const isCalled = ({ named, title }: ListedSession, name: string) =>
	name ? !!named && kept(title ?? "") === kept(name) : !named;

/** So long until something is asked again whose answer nobody waits for, in ms, and twice as long each time after that. */
const PAUSE = 1000;
const LONGEST_PAUSE = 30_000;

/** What the panel showed last, by project. */
const LAST = "isd.agent.v2:";
type Kept = Pick<Storage, "getItem" | "setItem" | "removeItem">;
function webStorage(): Kept | undefined {
	try {
		return localStorage;
	} catch {
		// Storage can be blocked.
		return undefined;
	}
}

export class Sessions {
	readonly routes: SessionsRoutes;
	readonly #project: number;
	readonly #storage?: Kept;
	readonly #heard = new Set<() => void>();
	/** What the panel would draw of each, by its key. It changes with every word, and so it has listeners of its own. */
	readonly #drawn = new Map<string, AgentSession>();
	/** The number of each that was ever listed here. It stays, also when others are gone. */
	readonly #numbers = new Map<string, number>();
	/** How often each was given a name here: only what became of the last one counts. */
	readonly #namings = new Map<string, number>();
	/** The names that are being kept now, by ID. */
	readonly #saving = new Map<string, string>();
	#nth = 0;
	#now: SessionsNow;
	#asked = { list: 0, offers: 0 };

	constructor(
		routes: SessionsRoutes,
		project: number,
		storage: Kept | undefined = webStorage(),
	) {
		this.routes = routes;
		this.#project = project;
		this.#storage = storage;
		const last = this.#last();
		const first = last ? this.#open(last) : this.#blank();
		this.#now = {
			opened: [first],
			shown: first.key,
			offers: { looking: false },
			unsaved: [],
			closed: {},
			closing: {},
		};
	}

	get = () => this.#now;
	subscribe = (hear: () => void) => {
		this.#heard.add(hear);
		return () => {
			this.#heard.delete(hear);
		};
	};
	#tell() {
		for (const hear of this.#heard) hear();
	}
	#set(change: Partial<SessionsNow>) {
		this.#now = { ...this.#now, ...change };
		this.#tell();
	}

	// ---- What the service has ----
	/** The list as it is now. Comes back with it, or with nothing where it could not be read; where it was asked for again, with the later one. */
	load = (): Promise<ListedSession[] | undefined> => {
		this.#loading = this.#loads();
		return this.#loading;
	};
	#loading?: Promise<ListedSession[] | undefined>;
	#loads = async (): Promise<ListedSession[] | undefined> => {
		const nth = ++this.#asked.list;
		const isLast = () => nth === this.#asked.list;
		try {
			const listed = await this.routes.listSessions(this.#project);
			if (!isLast()) return this.#loading;
			const has = listed
				// One in which nothing was ever said is nothing to come back to.
				.filter(({ unused, named }) => !unused || named)
				.sort(
					(a, b) =>
						Date.parse(a.created_at) - Date.parse(b.created_at) ||
						a.session_id.localeCompare(b.session_id),
				);
			for (const { session_id: id } of has)
				if (!this.#numbers.has(id))
					this.#numbers.set(id, this.#numbers.size + 1);
			this.#set({
				listed: has,
				failure: undefined,
				unsaved: this.#now.unsaved.flatMap((one) => {
					const row = has.find(({ session_id }) => session_id === one.id);
					// Another window has given it that name.
					if (row && isCalled(row, one.name)) return [];
					return !row === one.isGone ? [one] : [{ ...one, isGone: !row }];
				}),
			});
			this.#followOpen();
			this.#leaveGone();
			this.#findsRemoved(new Set(listed.map((one) => one.session_id)));
			return listed;
		} catch (error) {
			if (!isLast()) return this.#loading;
			this.#set({ failure: reasonOf(error as AgentFailure) });
		}
	};
	/** What there is to start a session with. `fresh`: not what the service remembers, for the person has done something about it. */
	look = async (fresh = false) => {
		const nth = ++this.#asked.offers;
		const isLast = () => nth === this.#asked.offers;
		this.#set({ offers: { ...this.#now.offers, looking: true } });
		try {
			const offers = await this.routes.listProviders(fresh);
			if (isLast())
				this.#set({
					offers: { all: offersOf(offers), looking: false, at: Date.now() },
				});
		} catch (error) {
			if (isLast())
				this.#set({
					offers: {
						...this.#now.offers,
						looking: false,
						failure: reasonOf(error as AgentFailure),
						at: Date.now(),
					},
				});
		}
	};

	// ---- Which one is shown ----
	/** The one with this ID, in the panel. */
	show = (id: string) => {
		const { opened } = this.#now;
		const has = opened.find(({ live }) => live.id === id);
		const one = has ?? this.#open(id);
		this.#show(one, has ? opened : [...opened, one]);
	};
	/** One that is open here, by its key: it may have no ID yet. */
	showOpened = (key: string) => {
		const one = this.#now.opened.find((one) => one.key === key);
		if (one) this.#show(one);
	};
	/** An empty one, or the one that was being written: it begins with its first message. */
	startNew = () => {
		const { opened, shown } = this.#now;
		const draft = opened.filter(this.isDraft).at(-1);
		const now = this.#startsWith();
		// One that was begun after a session with tighter limits keeps them, wherever the person has been meanwhile.
		const start =
			draft?.start && draft.key !== shown ? tighterOf(draft.start, now) : now;
		const chosen = draft?.live.kept().preset;
		// With nothing written in it, it is a new one to the person: what they once chose for it gives it no wider limits.
		if (
			chosen &&
			draft.key !== shown &&
			!this.#hasWords(draft) &&
			tighterOf(chosen, now) !== chosen
		)
			draft.live.choose({ preset: now });
		const one = { ...(draft ?? this.#blank()), start };
		this.#show(one, [...opened.filter((other) => other !== draft), one]);
	};
	/** Whoever has just worked under tighter limits than the usual ones does not mean the next session to have wider ones. */
	#startsWith() {
		const from = this.#now.opened.find(({ key }) => key === this.#now.shown);
		const { chosen, applied } = from?.live.get().session ?? {};
		// While it is still being read, only the list tells which it has.
		const listed = this.#now.listed?.find(
			({ session_id }) => session_id === from?.live.id,
		);
		const has = (chosen?.preset ??
			applied?.preset ??
			listed?.policy.preset ??
			from?.start) as Choice["limits"] | undefined;
		return tighterOf(has ?? START, START);
	}
	#show(one: Opened, opened = this.#now.opened) {
		this.#unseen.delete(one.key);
		this.#set({
			shown: one.key,
			naming: one.key === this.#now.shown ? this.#now.naming : undefined,
			// An empty one that nobody looks at is nothing to come back to.
			opened: opened.filter(
				(other) =>
					other === one ||
					!this.isDraft(other) ||
					other.live.hasKept() ||
					this.#hasWords(other),
			),
		});
		this.#keepLast();
	}
	#hasWords = ({ key }: Opened) => !!this.#drawn.get(key)?.draft.trim();
	/** It has not begun, and nothing of it is on its way. */
	isDraft = ({ key, live }: Opened) =>
		live.get().link === "new" && !this.#drawn.get(key)?.busy;

	// ---- What each one does ----
	/** What it is called: "Agent" while its project has had no other. One that has not begun gets the next number. */
	nameOf = (key: string) => {
		const { opened } = this.#now;
		const numbered = this.#numbers.size;
		const numberOf = (id = "") => this.#numbers.get(id);
		const one = opened.find((one) => one.key === key);
		const unlisted = opened.filter(({ live }) => !numberOf(live.id));
		const number =
			numberOf(one?.live.id ?? key) ??
			numbered + unlisted.findIndex((one) => one.key === key) + 1;
		return agentName({ number, started: Math.max(number, numbered) });
	};
	begin = async (
		{ key }: Opened,
		provider: string,
		request: string,
		{ limits, model }: Partial<Choice>,
	) => {
		const { session_id } = await this.routes.startSession(this.#project, {
			request_id: request,
			provider,
			preset: limits,
			model,
		});
		this.#set({
			opened: this.#now.opened.map((one) =>
				one.key === key ? { ...one, provider } : one,
			),
		});
		return session_id;
	};
	/** `isRead`: the runtime does not have the conversation any more, so it was opened only to be read. */
	resume = async (id: string, request: string) => {
		const { session_id, state, resumable } = await this.routes
			.resumeSession(this.#project, id, { request_id: request })
			.catch(this.#looksFor(id));
		return { id: session_id, isRead: state === "closed" && !resumable };
	};
	/** Gives it the person's own name, or with an empty one takes that back. Comes back with the reason where it was not kept. */
	rename = async (id: string, name: string): Promise<NotKept | undefined> => {
		const nth = (this.#namings.get(id) ?? 0) + 1;
		this.#namings.set(id, nth);
		/** The person has given it another one meanwhile, and that is what they are told of. */
		const isOver = () => this.#namings.get(id) !== nth;
		this.#saving.set(id, name);
		try {
			const row = await this.routes
				.renameSession(this.#project, id, name)
				.catch(async (failure: AgentFailure): Promise<never> => {
					// Only its row is missing, for all that this says: it can run without one.
					if (isUnknown(failure)) await this.load();
					throw failure;
				});
			if (!isOver())
				this.#set({
					listed: this.#now.listed?.map((one) =>
						one.session_id === id ? row : one,
					),
					unsaved: this.#now.unsaved.filter((one) => one.id !== id),
				});
			// A list that was asked for before this has the name of before.
			void this.load();
		} catch (error) {
			const { status } = error as AgentFailure;
			const isLost = status === null || status >= 500;
			// It may have been done, and only the answer did not arrive: the list says it.
			const listed = isLost ? await this.load() : undefined;
			const row = listed?.find(({ session_id }) => session_id === id);
			if (isOver() || (row && isCalled(row, name))) return;
			return {
				why: reasonOf(error as AgentFailure),
				isUnsure: isLost && !listed,
			};
		} finally {
			if (!isOver()) this.#saving.delete(id);
		}
	};
	/**
	 * Ends its runtime, and with that what was allowed until then. What it works on is stopped first, as Stop does it: closed under it,
	 * nobody would hear what became of its commands. Comes back with the reason where it goes on.
	 */
	close = async (id: string): Promise<NotKept | undefined> => {
		const { [id]: before, ...closed } = this.#now.closed;
		if (this.#now.closing[id]) return;
		const key = this.#now.opened.find(({ live }) => live.id === id)?.key ?? "";
		/** What this window has read of it. */
		const read = () => {
			const drawn = this.#drawn.get(key);
			return drawn?.opening ? undefined : drawn;
		};
		const is = (closing: "now" | "for long") =>
			this.#set({ closing: { ...this.#now.closing, [id]: closing } });
		this.#set({ closed });
		this.#ends.delete(id);
		is("now");
		const late = setTimeout(() => is("for long"), CLOSES_WITHIN);
		try {
			await this.#stops(key);
			const given = read();
			const hadAllowed = given
				? given.approvals.some(({ ended }) => !ended) ||
					openedIn(given.turns, given).length > 0
				: !!this.#now.listed?.some(
						(one) =>
							one.session_id === id &&
							one.session_approvals?.some((one) => !one.suspended_by),
					);
			this.#drawn.get(key)?.letsGo?.();
			const not = await this.#closes(id);
			const was: Closed = { at: Date.now(), hadAllowed, not };
			this.#set({ closed: { ...this.#now.closed, [id]: was } });
			const one = this.#now.opened.find(({ live }) => live.id === id);
			if (one) this.#hears(one.live);
			if (!not) void this.load();
			return not;
		} finally {
			clearTimeout(late);
			const { [id]: over, ...closing } = this.#now.closing;
			this.#set({ closing });
		}
	};
	/** What came of closing it here, as long as it has not gone on since. */
	closedAs = (id = ""): Closed | undefined => {
		const was = this.#now.closed[id];
		const one = this.#now.opened.find(({ live }) => live.id === id);
		if (!was || !one) return was;
		const { isGone, session } = one.live.get();
		const end = this.#ends.get(id);
		if (isGone || end === "goes on") return;
		const turns = session.turns.length;
		if (was.not)
			return end === undefined && turns <= (was.turns ?? turns)
				? was
				: undefined;
		// The end and what came after it were heard together.
		if (end === undefined && turns > (was.turns ?? turns)) return;
		// A message opens it again, which the panel shows as a turn already.
		const shown = this.#drawn.get(one.key)?.turns.length ?? 0;
		return end !== undefined && shown > turns ? undefined : was;
	};
	/** Those whose end the window has heard of since they were to be closed here: with so many turns, or that they go on since. */
	readonly #ends = new Map<string, number | "goes on">();
	#hears = (live: LiveSession) => {
		const { id } = live;
		const { link, session } = live.get();
		// What it reads of the past is no news.
		if (!id || link === "opening") return;
		const turns = session.turns.length;
		const { [id]: was } = this.#now.closed;
		const end = this.#ends.get(id);
		if (end === undefined) {
			if (live.isClosed()) this.#ends.set(id, turns);
		} else if (end !== "goes on" && (!live.isClosed() || turns > end))
			this.#ends.set(id, "goes on");
		if (!was || was.turns !== undefined) return;
		// Somebody else went on with it before this window read it.
		if (Date.parse(session.turns.at(-1)?.at ?? "") > was.at)
			this.#ends.set(id, "goes on");
		this.#set({ closed: { ...this.#now.closed, [id]: { ...was, turns } } });
	};
	/** Stop shuts an agent down that does not stop by itself, and closing does not wait longer than that takes. */
	stopsWithin = 15_000;
	#stops(key: string) {
		const now = () => this.#drawn.get(key);
		if (!now()?.busy) return;
		now()?.stop();
		return new Promise<void>((goes) => {
			let isStopping = false;
			let failed: ReturnType<typeof setTimeout> | undefined;
			const looks = () => {
				const { busy, stopping } = now() ?? {};
				if (!busy) return done();
				if (stopping) {
					isStopping = true;
					clearTimeout(failed);
					failed = undefined;
				}
				// Where it could not be stopped it is closed all the same. A turn that only began then is stopped a moment later.
				else if (isStopping) failed ??= setTimeout(() => done(), 1000);
			};
			const forgets = this.subscribe(looks);
			const limit = setTimeout(() => done(), this.stopsWithin);
			const done = () => {
				clearTimeout(limit);
				clearTimeout(failed);
				forgets();
				goes();
			};
		});
	}
	#closes = async (id: string): Promise<NotKept | undefined> => {
		try {
			await this.routes.closeSession(id);
		} catch (failure) {
			const error = failure as AgentFailure;
			// It is over already: the service has started again, or somebody else has closed it.
			if (!isShut(error)) {
				// It may have been done, and only the answer did not arrive.
				const listed = await this.load();
				const row = listed?.find(({ session_id }) => session_id === id);
				if (!row || isHeld(row)) {
					const one = this.#now.opened.find(({ live }) => live.id === id);
					// The window hears of the end a moment after the answer would have come.
					const within = row ? 0 : TOLD_WITHIN;
					if (await one?.live.until(one.live.isClosed, within)) return;
					return { why: reasonOf(error), isUnsure: !listed };
				}
			}
		}
	};
	/** The name that it gets now, if it is being given one: whoever gives it another begins with that. */
	getsNamed = (id: string) => this.#saving.get(id);
	/** The person has gone on, and this name was not kept. */
	unnamed = (one: Omit<Unsaved, "isGone">) => {
		const { unsaved, listed } = this.#now;
		const isGone = !listed?.some(({ session_id }) => session_id === one.id);
		this.#set({
			unsaved: [
				...unsaved.filter(({ id }) => id !== one.id),
				{ ...one, isGone },
			],
		});
	};
	/** They have read that, or give it another name. */
	leavesUnnamed = (id: string) =>
		this.#set({ unsaved: this.#now.unsaved.filter((one) => one.id !== id) });
	/** The name of the one that is shown is a field in the panel's header, or not any more. */
	names = (isNaming: boolean) =>
		this.#set({ naming: isNaming ? ++this.#nth : undefined });
	/** More words for the message of the one that is shown, before what stands there already, with what they refer to. */
	write = (words: string, mentions: readonly Mention[] = []) => {
		const shown = this.#drawn.get(this.#now.shown);
		if (!shown || !words.trim()) return;
		for (const mention of mentions) shown.refers?.onPick(mention);
		shown.setDraft([words, shown.draft].filter(Boolean).join("\n"));
	};
	/** One that is open here has begun, or goes on as another one. */
	changed = () => {
		this.#keepLast();
		void this.load();
	};
	/**
	 * The person gave a start up: whatever came of it is taken back. Its answer may have been lost, so this is asked until the service
	 * has answered, and what runs there does not stay behind.
	 */
	giveUp = async (request: string) => {
		for (let pause = PAUSE; ; pause = Math.min(2 * pause, LONGEST_PAUSE))
			try {
				await this.routes.withdrawStart(this.#project, request);
				return await this.load();
			} catch (error) {
				const { status } = error as AgentFailure;
				if (status !== null && status < 500) return;
				await new Promise((go) => setTimeout(go, pause));
			}
	};

	// ---- What the panel draws ----
	drawn = (key: string) => this.#drawn.get(key);
	draws = (key: string, session: AgentSession) => {
		this.#drawn.set(key, {
			...session,
			// The box has what was written in the same draw. Were it drawn once more with the text before, the caret would go to its end.
			setDraft: (draft, edit) => {
				const now = this.#drawn.get(key);
				if (now) this.#drawn.set(key, { ...now, draft });
				session.setDraft(draft, edit);
				this.#tell();
			},
		});
		this.#sees(key, session);
		if (session.requests.length === 0) this.#waits.delete(key);
		else this.#waits.add(key);
		this.#tell();
	};
	gone = (key: string) => {
		this.#drawn.delete(key);
		this.#waits.delete(key);
		this.#works.delete(key);
		this.#unseen.delete(key);
	};
	/** Those that work, as far as this window has followed them: what it reads of the past is no news. */
	readonly #works = new Set<string>();
	readonly #unseen = new Map<string, Unseen>();
	unseenIn = (key: string) => this.#unseen.get(key);
	#sees(key: string, { busy, last }: AgentSession) {
		const one = this.#now.opened.find((one) => one.key === key);
		if (busy) {
			this.#unseen.delete(key);
			if (one?.live.get().link !== "opening") this.#works.add(key);
		} else if (this.#works.delete(key) && key !== this.#now.shown) {
			const what = last && UNSEEN[last.state];
			// That it broke off is no news to whoever closes it.
			const id = one?.live.id ?? "";
			const { closing, closed } = this.#now;
			const isClosing = closing[id] || (closed[id] && !closed[id].not);
			if (what && !isClosing) this.#unseen.set(key, what);
		}
	}
	/** The keys of those with a request that waits for the person, in the order in which they began to wait. */
	readonly #waits = new Set<string>();
	/** The one that has waited longest, unless the panel shows it or another that waits. */
	waitsElsewhere = (): string | undefined =>
		this.#waits.has(this.#now.shown) ? undefined : [...this.#waits][0];

	#blank = (): Opened => this.#open();
	#open = (id?: string): Opened => {
		const live = new LiveSession(this.routes, id, this.#reads);
		live.subscribe(() => this.#hears(live));
		return { key: id ?? crypto.randomUUID(), live };
	};
	/** Has the service read a session from its record, once it has started again since. */
	#reads = (id: string) =>
		this.routes.openSession(this.#project, id).catch(this.#looksFor(id));
	/**
	 * Where the service does not know a session, the list says whether the project still has it. If not, it was removed, also where
	 * this window has not heard yet that it is over.
	 */
	#looksFor =
		(id: string) =>
		async (failure: AgentFailure): Promise<never> => {
			const listed = isUnknown(failure) ? await this.load() : undefined;
			if (listed && !listed.some(({ session_id }) => session_id === id))
				this.#now.opened.find(({ live }) => live.id === id)?.live.removed();
			throw failure;
		};
	/**
	 * What works or waits is followed, also where it was begun before this window was opened: it can need the person. So is one that
	 * was closed and that somebody else has opened again.
	 */
	#followOpen() {
		const { listed = [], opened } = this.#now;
		const isOpen = new Set(
			listed.filter(isHeld).map(({ session_id }) => session_id),
		);
		for (const { live } of opened)
			if (live.get().link === "over" && isOpen.has(live.id ?? "")) live.open();
		const more = listed.filter(
			({ session_id, state }) =>
				["starting", "running", "awaiting-approval"].includes(state) &&
				!opened.some(({ live }) => live.id === session_id),
		);
		if (more.length > 0)
			this.#set({
				opened: [
					...opened,
					...more.map(({ session_id }) => this.#open(session_id)),
				],
			});
	}
	/** The one that was shown the last time is not in this project any more. What the person has seen or written of one stays. */
	#leaveGone() {
		const { opened, shown, listed } = this.#now;
		const one = opened.find(({ key }) => key === shown);
		if (
			!one?.live.id ||
			one.live.get().link !== "lost" ||
			listed?.some(({ session_id }) => session_id === one.live.id)
		)
			return;
		const drawn = this.#drawn.get(one.key);
		if (drawn && (drawn.turns.length > 0 || drawn.draft.trim())) return;
		const next = this.#blank();
		this.#show(
			next,
			opened.map((other) => (other === one ? next : other)),
		);
	}
	/** Those that the project had, or that the panel opened on, and that its list does not have now. What works or can go on is there. */
	#findsRemoved(has: ReadonlySet<string>) {
		for (const { live } of this.#now.opened) {
			if (!live.id) continue;
			const { link, isGone } = live.get();
			if (has.has(live.id)) {
				if (isGone) live.open();
			} else if (
				link === "lost" ||
				(link === "over" && this.#numbers.has(live.id))
			)
				live.removed();
		}
	}
	#last() {
		try {
			return this.#storage?.getItem(LAST + this.#project) ?? undefined;
		} catch {
			return undefined;
		}
	}
	#keepLast() {
		const { opened, shown } = this.#now;
		const id = opened.find(({ key }) => key === shown)?.live.id;
		try {
			if (id) this.#storage?.setItem(LAST + this.#project, id);
			else this.#storage?.removeItem(LAST + this.#project);
		} catch {
			// Not kept.
		}
	}
}
