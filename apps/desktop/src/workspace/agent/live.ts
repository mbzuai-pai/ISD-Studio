// A session of the service's, as this window follows it: what its events come to (`follow.ts`), the approvals for the session, which
// only the service lists, and whether anything new can still come. Nothing here draws, and nothing here acts on the session.

import type * as client from "@/agent-bridge/client";
import type { AgentFailure, AgentStreamEvent } from "@/agent-bridge/client";
import type {
	ConfigureSession,
	SessionApproval,
	SessionView,
} from "@/agent-bridge/types";
import { type Followed, follow, NOTHING, told } from "./follow";
import { SERVICE_STOPPED } from "./words";

/** What the window asks of the service about one session. The panel's tests have another that answers. */
export type AgentRoutes = Pick<
	typeof client,
	| "followSession"
	| "readSession"
	| "sessionApprovals"
	| "sendMessage"
	| "withdrawMessage"
	| "interruptSession"
	| "replyToRequest"
	| "revokeApproval"
	| "configureSession"
>;

export type Live = {
	session: Followed;
	/** Those that the service has listed since the window is open, with those that ended since. */
	approvals: readonly SessionApproval[];
	/** The IDs of those that it lists now. */
	listed: ReadonlySet<string>;
	/** What the runtime can do. */
	view?: SessionView;
	/** What the session runs with has been told once. Until then nobody can say under which limits a message would be worked on. */
	isKnown: boolean;
	/**
	 * `new`: there is no session yet; it begins with its first message. `opening`: what had happened before is still being told.
	 * `following`: what happens is told as it does. `over`: the session is closed, and nothing more comes of it. `lost`: something
	 * may be happening that this window is not told.
	 */
	link: "new" | "opening" | "following" | "over" | "lost";
	/** Why it is lost, or was until it is being tried again. */
	failure?: AgentFailure;
	/** Its project does not have it any more, as the list says. */
	isGone?: boolean;
	/** How often this window has found that the service had started again since: what it had only in mind is lost then. */
	restarts: number;
	/**
	 * Another number, which no session had before, whenever the service may have forgotten which messages it was sent here: the session
	 * was closed, goes on as another one or is gone, or the service has started again.
	 */
	memory: number;
};

/** What came within so short a time is drawn at once, in ms. A frame would never come while the window is hidden. */
const TOGETHER = 40;
/** So long after an event the past counts as told, in ms, where the service would not say where it ends. */
const QUIET = 250;
/** So long until the service is asked again whether it is there, in ms: soon where one answer was lost, and then now and again. */
const ASK_SOON = 700;
const ASK_AGAIN = 5000;
/** So long an event may take that belongs to an answer which is here, in ms. */
export const TOLD_WITHIN = 1500;
let memories = 0;
const another = () => ++memories;
/** The service has started again since, and has the session only in its list. */
export const isUnknown = (failure: AgentFailure) =>
	failure.code === "unknown_session";

/** The service does not have the session at hand: it is to be opened again. */
export const isShut = ({ code }: AgentFailure) =>
	code === "session_closed" || code === "unknown_session";

/** Whether the next turn gets this, as far as the session has told it. */
export const getsNext = (
	{ chosen, applied }: Followed,
	what: ConfigureSession,
) =>
	(Object.keys(what) as (keyof ConfigureSession)[]).every(
		(name) =>
			what[name] == null || (chosen[name] ?? applied[name]) === what[name],
	);

/** What of the one the other does not say the same of. */
const without = <Some extends object>(some: Some, other: object) =>
	Object.fromEntries(
		Object.entries(some).filter(
			([name, value]) => (other as Record<string, unknown>)[name] !== value,
		),
	) as Partial<Some>;

export class LiveSession {
	#id?: string;
	readonly #routes: AgentRoutes;
	/** Has the service read the session from its record, for one that it does not have at hand. */
	readonly #load?: (id: string) => Promise<unknown>;
	readonly #heard = new Set<() => void>();
	#now: Live = {
		session: NOTHING,
		approvals: [],
		listed: new Set(),
		isKnown: false,
		link: "opening",
		restarts: 0,
		memory: another(),
	};
	/** The session as the service tells it, without what was chosen here and is not set yet. */
	#session = NOTHING;
	/** What has come and is not drawn yet. */
	#waiting: AgentStreamEvent[] = [];
	#timer?: ReturnType<typeof setTimeout>;
	#quiet?: ReturnType<typeof setTimeout>;
	/** Each stream has a number: what an earlier one still says counts no more. */
	#stream = 0;
	#stop?: () => Promise<void>;
	/**
	 * Where the past of this stream ends, and what the session ran with then until that has been taken over: the service says both when
	 * it is asked, and the stream says neither. `null`: it would not say.
	 */
	#past?: { last_seq: number; settings?: SessionView["settings"] } | null;
	/** Chosen here and not set yet. It counts for the person at once, and so no message goes there before it is set: `setKept`. */
	#kept: Partial<ConfigureSession> = {};
	/** It is being set. */
	#setting?: Promise<void>;
	/** The window wants to know what happens: from `open` to `close`. */
	#isOpen = false;
	/** This stream has told something. */
	#tells = false;
	/** Something was told since the service was asked last, so it is there. */
	#isThere = false;
	/** Each question whether it is there has a number: only the last one counts, and only that one is asked again. */
	#asks = 0;
	#askAgain?: ReturnType<typeof setTimeout>;
	/** Where a closed session ended when it was asked last: it is opened once to hear that. */
	#toldTo?: number;
	/** The approvals are being asked for; `again` where they can have changed meanwhile. */
	#asking?: { again: boolean };

	/** Without an `id` it is new. */
	constructor(
		routes: AgentRoutes,
		id?: string,
		load?: (id: string) => Promise<unknown>,
	) {
		this.#routes = routes;
		this.#id = id;
		this.#load = load;
		if (!id) this.#now = { ...this.#now, link: "new", isKnown: true };
	}
	get id() {
		return this.#id;
	}
	/**
	 * From here on it is this session: a new one has begun, with `applied`, or a closed one was opened again, which can give it
	 * another ID. What was chosen is still to be set: `setKept`.
	 */
	goOn = (id: string, applied: Followed["applied"] = {}) => {
		const has = told(applied);
		this.#kept = without(this.#kept, has);
		if (id !== this.#id) this.#become(id, has);
		// It was closed, or the service had started again without a word of it here: what went before can be forgotten.
		else this.#set({ memory: another() });
		this.open();
	};
	/** The session that began was taken back, and there is none again. What was chosen stays chosen. */
	leave = () => {
		const { applied, chosen } = this.#now.session;
		const { preset, model } = { ...applied, ...chosen };
		this.choose({ preset, model } as ConfigureSession);
		this.#become(undefined);
	};
	#become(id: string | undefined, applied: Followed["applied"] = {}) {
		this.close();
		this.#id = id;
		this.#setting = undefined;
		this.#loaded = false;
		this.#set({
			session: { ...NOTHING, applied },
			approvals: [],
			listed: new Set(),
			view: undefined,
			failure: undefined,
			// Of another one that this one goes on as nothing is known until it has been read.
			isKnown: !id || Object.keys(applied).length > 0,
			link: id ? "opening" : "new",
			memory: another(),
		});
	}

	get = () => this.#now;
	subscribe = (hear: () => void) => {
		this.#heard.add(hear);
		return () => {
			this.#heard.delete(hear);
		};
	};

	/** Hears the session from the beginning, or goes on after what it has heard. */
	open = () => {
		if (!this.#id) return;
		this.#isOpen = true;
		this.#follow();
		void this.#read();
		void this.list();
	};
	close = () => {
		this.#isOpen = false;
		this.#shut();
	};
	#shut() {
		this.#stream++;
		this.#asks++;
		clearTimeout(this.#timer);
		// The next stream sets its own, which it does only where none is set.
		this.#timer = undefined;
		clearTimeout(this.#quiet);
		clearTimeout(this.#askAgain);
		this.#waiting = [];
		void this.#stop?.().catch(() => {});
		this.#stop = undefined;
	}

	/** The project's list does not have it any more, and nobody has it to ask. */
	removed = () => {
		if (this.#now.isGone) return;
		this.close();
		this.#set({
			link: "lost",
			failure: undefined,
			isGone: true,
			memory: another(),
		});
	};

	/** It is closed, or was when the service told of it last: only a message opens it again. */
	isClosed = () => {
		const { link, session } = this.#now;
		return (
			link === "over" ||
			session.state === "closed" ||
			session.state === "failed"
		);
	};

	/** What the next turn gets as far as the service has told it here, without what was chosen and is not set yet. */
	nextThere = () => ({ ...this.#session.applied, ...this.#session.chosen });
	/** Something was chosen here that no session has yet. */
	hasKept = () => Object.keys(this.#kept).length > 0;
	kept = (): Partial<ConfigureSession> => this.#kept;
	/** Chosen for the next turn: it counts at once, and is still to be set. */
	choose = (what: ConfigureSession) => {
		this.#kept = { ...this.#kept, ...told(what) };
		this.#set({});
	};
	/**
	 * Sets what was chosen. One at a time, so that the service has the last choice last: whoever asks meanwhile waits for the same. What
	 * could not be set stays kept, until it is asked for again or let go with `dropKept`. `tries` hears of each part that is asked for,
	 * and `isSet` of each that is set.
	 */
	setKept = (
		isSet?: (what: Partial<ConfigureSession>) => void,
		tries?: (what: Partial<ConfigureSession>) => unknown,
	): Promise<void> => {
		if (this.#setting) return this.#setting;
		const setting = this.#setAll(isSet, tries).finally(() => {
			if (this.#setting === setting) this.#setting = undefined;
		});
		this.#setting = setting;
		return setting;
	};
	async #setAll(
		isSet?: (what: Partial<ConfigureSession>) => void,
		tries?: (what: Partial<ConfigureSession>) => unknown,
	) {
		while (this.#id && this.hasKept()) {
			const kept = this.#kept;
			tries?.(kept);
			await this.#routes.configureSession(this.#id, kept);
			const session = this.#session;
			// Something else can have been chosen meanwhile, and is set next.
			this.#kept = without(this.#kept, kept);
			isSet?.(kept);
			// What the service said before that, and waits here for the events up to it, knows nothing of it.
			if (this.#past) this.#past = { last_seq: this.#past.last_seq };
			this.#set({
				session: { ...session, chosen: { ...session.chosen, ...kept } },
			});
			// While no turn runs nothing tells of it, and what is told late of the time before can say something else. An answer that is on
			// its way knows nothing of it either, and does not count beside this one.
			void this.#read();
		}
	}
	/** It could not be set, so the session goes on with what it has: all of it, or only these parts. Answers with what was kept. */
	dropKept = (parts?: readonly (keyof ConfigureSession)[]) => {
		const kept = this.#kept;
		this.#kept = {};
		for (const [name, value] of Object.entries(kept))
			if (parts && !parts.includes(name as keyof ConfigureSession))
				this.#kept = { ...this.#kept, [name]: value };
		this.#set({});
		return kept;
	};
	/** What it runs with may not be what this window has: that is not known until the service has said it. */
	doubt = () => {
		this.#past = undefined;
		this.#set({ isKnown: false });
		void this.#read();
	};

	/** Whether this is so, or becomes so in this time, in ms: an answer can be here before the event that belongs to it. */
	until = (is: (session: Followed) => boolean, within: number) =>
		new Promise<boolean>((resolve) => {
			const done = (so: boolean) => {
				clearTimeout(timer);
				stop();
				resolve(so);
			};
			const timer = setTimeout(() => done(false), within);
			const look = () => {
				if (is(this.#now.session)) done(true);
			};
			const stop = this.subscribe(look);
			look();
		});

	/**
	 * Asks whether the service is there. The stream says what is wrong with the session, and not that nobody answers: the shell tries
	 * on without a word. So whoever got no answer to something has this asked. Of a closed session this tells what it goes on with:
	 * another window can have changed that.
	 */
	check = () => {
		if (this.#now.link !== "lost") void this.#read();
	};
	/** `missed`: so many times in a row nobody has answered. */
	async #read(missed = 0) {
		const id = this.#id;
		if (!id || !this.#isOpen) return;
		clearTimeout(this.#askAgain);
		const nth = ++this.#asks;
		const again = (after: number, missed?: number) => {
			this.#askAgain = setTimeout(() => void this.#read(missed), after);
		};
		this.#isThere = false;
		let view: SessionView | undefined;
		try {
			view = await this.#routes.readSession(id);
		} catch (error) {
			const failure = error as AgentFailure;
			if (nth !== this.#asks) return;
			const { link, isKnown } = this.#now;
			// The service has started again before it had told anything. The stream of a closed session would never say so.
			if (isUnknown(failure) && !isKnown) return this.#gone(failure);
			// Nothing happens in a closed one that this window would miss.
			if (link === "over" && isKnown) return;
			if (failure.status === null) {
				const times = this.#isThere ? 1 : missed + 1;
				// One answer that is lost is no news.
				if (times === 1) return again(ASK_SOON, times);
				this.#set({ link: "lost", failure });
				return again(ASK_AGAIN, times);
			}
		}
		if (nth !== this.#asks) return;
		// It is there again. The shell pauses longer each time before it tries its stream again, and a new one is there at once.
		if (this.#now.link === "lost") this.#follow();
		const { link, failure } = this.#now;
		this.#past = view
			? { last_seq: view.last_seq, settings: view.settings }
			: null;
		this.#set({
			view: view ?? this.#now.view,
			failure,
			...this.#linked(link, this.#session),
		});
		// The stream ended before all of that: somebody else has opened the session again, and can have closed it since.
		const { isKnown, session } = this.#now;
		if (view && link === "over") {
			const hasMore =
				view.last_seq > session.seq && view.last_seq !== this.#toldTo;
			this.#toldTo = view.last_seq;
			if (!isKnown || hasMore) return this.open();
		}
		this.#awaitQuiet();
		if (!view && (this.#now.link === "opening" || !this.#now.isKnown))
			again(ASK_AGAIN);
	}
	#set(change: Partial<Live>) {
		this.#session = change.session ?? this.#session;
		const { chosen } = this.#session;
		this.#now = {
			...this.#now,
			...change,
			// It counts for the person, whatever the service says before it has been set there.
			session: getsNext(this.#session, this.#kept)
				? this.#session
				: { ...this.#session, chosen: { ...chosen, ...this.#kept } },
		};
		if (change.link === "following") this.#loaded = false;
		for (const hear of this.#heard) hear();
	}

	/** Where it stands with the session as it is told now: with all of the past, whatever was wrong is over. */
	#linked(link: Live["link"], session: Followed): Partial<Live> {
		const isTold = this.#past && session.seq >= this.#past.last_seq;
		return {
			session: this.#settled(session),
			isKnown: this.#now.isKnown || !!isTold,
			link,
			...(link === "opening" &&
				isTold && { link: "following" as const, failure: undefined }),
		};
	}
	/**
	 * The session with what the service says that it runs with, once everything up to there has been told. What was chosen while no turn
	 * ran is in no event: another window can have done it, or this one before it was closed.
	 */
	#settled(session: Followed): Followed {
		const past = this.#past;
		if (!past?.settings || session.seq < past.last_seq) return session;
		const { now, next } = past.settings;
		this.#past = { last_seq: past.last_seq };
		// What the events have said since is more recent.
		if (session.configuredAt > past.last_seq)
			return { ...session, applied: { ...told(now), ...session.applied } };
		// What it leaves out it does not know: a session that was opened again has lost its model.
		return { ...session, applied: told(now), chosen: told(next ?? {}) };
	}

	#follow() {
		const id = this.#id;
		if (!id) return;
		this.#shut();
		this.#tells = false;
		this.#past = undefined;
		const stream = this.#stream;
		const lost = (failure: AgentFailure) => {
			if (stream === this.#stream) this.#gone(failure);
		};
		if (this.#now.link !== "opening")
			this.#set({ link: "opening", isGone: undefined });
		this.#routes
			.followSession(id, this.#now.session.seq, (event) => {
				if (stream !== this.#stream) return;
				this.#waiting.push(event);
				this.#timer ??= setTimeout(this.#take, TOGETHER);
			})
			.then((stop) => {
				if (stream !== this.#stream) return stop();
				this.#stop = stop;
			})
			.catch(lost);
	}

	/** Nothing more comes of this stream. */
	#gone(failure: AgentFailure) {
		this.#shut();
		const stream = this.#stream;
		const lost = (failure: AgentFailure, isBack = false) => {
			if (stream !== this.#stream) return;
			this.#loaded = false;
			this.#set({ link: "lost", failure });
			// Where nobody answered, somebody may a moment later. What was refused is refused again.
			if (failure.status === null || isBack)
				this.#askAgain = setTimeout(this.open, ASK_AGAIN);
		};
		const id = this.#id;
		if (!isUnknown(failure) || !this.#load || !id) return lost(failure);
		// It was read from its record a moment ago, so the service has started again since.
		if (this.#loaded)
			return lost(
				{ ...failure, detail: `${SERVICE_STOPPED} and has started again.` },
				true,
			);
		// What it did until then is in its record, and so is how that ended.
		this.#loaded = true;
		this.#set({
			link: "opening",
			restarts: this.#now.restarts + 1,
			memory: another(),
		});
		this.#load(id).then(
			() => {
				// Nobody may want it any more by now.
				if (stream === this.#stream) this.open();
			},
			(failure: AgentFailure) => lost(failure),
		);
	}
	/** It was read from its record, and is not followed again yet. */
	#loaded = false;

	/**
	 * Where the service will not say where the past ends, it has ended when nothing more of it has come for a while. Until something
	 * has, the shell may not have reached the service yet.
	 */
	#awaitQuiet() {
		clearTimeout(this.#quiet);
		if (this.#now.link !== "opening" || this.#past !== null || !this.#tells)
			return;
		this.#quiet = setTimeout(
			() => this.#set({ link: "following", failure: undefined }),
			QUIET,
		);
	}

	#take = () => {
		this.#timer = undefined;
		const events = this.#waiting;
		this.#waiting = [];
		const was = this.#now;
		let { link } = was;
		let session = this.#session;
		let { memory } = was;
		for (const { event, data } of events) {
			if (event === "agent") {
				// It is told so also where another window has opened it again since.
				if (
					data.kind === "session.state" &&
					["closed", "failed"].includes(data.data.state)
				)
					memory = another();
				this.#tells = true;
				this.#isThere = true;
				if (link === "lost") link = "opening";
				session = follow(session, data);
			} else if (event === "end") {
				link = "over";
				this.#loaded = false;
				// They end with it.
				this.#set({ listed: new Set() });
			} else if (event === "closed") {
				this.#set({ session });
				return this.#gone(data);
			} else {
				// The service has less of it than this window: what it says counts, from the beginning.
				this.#set({
					session: NOTHING,
					approvals: [],
					listed: new Set(),
					memory: another(),
				});
				this.#follow();
				void this.#read();
				void this.list();
				return;
			}
		}
		// Whatever was wrong, it is told again.
		this.#set({ ...this.#linked(link, session), failure: undefined, memory });
		if (was.link === "lost" && this.#past === undefined) void this.#read();
		// What was chosen for it in another window while no turn ran is in no event, and it goes on with that.
		if (was.link === "following" && link === "over") void this.#read();
		if (session.approvalsAt !== was.session.approvalsAt) void this.list();
		this.#awaitQuiet();
	};

	/** The approvals as they are now. One that is not among them any more is kept, for the records of the turns name it. */
	async list() {
		if (this.#asking) {
			this.#asking.again = true;
			return;
		}
		const asking = { again: false };
		this.#asking = asking;
		try {
			do {
				asking.again = false;
				const id = this.#id;
				if (!id) return;
				const listed = await this.#routes.sessionApprovals(id);
				asking.again ||= id !== this.#id;
				if (id !== this.#id) continue;
				const ids = new Set(
					listed.map(({ session_approval_id }) => session_approval_id),
				);
				this.#set({
					listed: ids,
					approvals: [
						...this.#now.approvals.filter(
							({ session_approval_id }) => !ids.has(session_approval_id),
						),
						...listed,
					].sort((a, b) => a.given_at.localeCompare(b.given_at)),
				});
			} while (asking.again);
		} catch {
			// They are asked for again after the next event that can have changed them. Until then what is listed can be too much, and
			// never too little: an answer that gives one is an event.
		} finally {
			this.#asking = undefined;
		}
	}
}
