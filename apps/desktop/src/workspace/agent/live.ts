// A session of the service's, as this window follows it: what its events come to (`follow.ts`), the approvals for the session, which
// only the service lists, and whether anything new can still come. Nothing here draws, and nothing here acts on the session.

import type * as client from "@/agent-bridge/client";
import type { AgentFailure, AgentStreamEvent } from "@/agent-bridge/client";
import type {
	ConfigureSession,
	SessionApproval,
	SessionView,
} from "@/agent-bridge/types";
import { type Followed, follow, NOTHING } from "./follow";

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
	/**
	 * `opening`: what had happened before is still being told. `following`: what happens is told as it does. `over`: the session is
	 * closed, and nothing more comes of it. `lost`: something may be happening that this window is not told.
	 */
	link: "opening" | "following" | "over" | "lost";
	/** Why it is lost, or was until it is being tried again. */
	failure?: AgentFailure;
};

/** What came within so short a time is drawn at once, in ms. A frame would never come while the window is hidden. */
const TOGETHER = 40;
/** So long after the last event of the past, all of it has been told, in ms: nothing in the stream says so. */
const QUIET = 250;
/** The service has started again since, and has the session only in its list. */
export const isUnknown = (failure: AgentFailure | undefined) =>
	failure?.code === "unknown_session";

const isRunning = ({ turns }: Followed) => {
	const last = turns.at(-1);
	return last !== undefined && !last.end;
};

export class LiveSession {
	readonly id: string;
	readonly #routes: AgentRoutes;
	/** Has the service read the session from its record, for one that it does not have at hand. */
	readonly #load?: () => Promise<unknown>;
	readonly #heard = new Set<() => void>();
	#now: Live = {
		session: NOTHING,
		approvals: [],
		listed: new Set(),
		link: "opening",
	};
	/** What has come and is not drawn yet. */
	#waiting: AgentStreamEvent[] = [];
	#timer?: ReturnType<typeof setTimeout>;
	#quiet?: ReturnType<typeof setTimeout>;
	/** Each stream has a number: what an earlier one still says counts no more. */
	#stream = 0;
	#stop?: () => Promise<void>;
	#openedAt = 0;
	/** The approvals are being asked for; `again` where they can have changed meanwhile. */
	#asking?: { again: boolean };

	constructor(routes: AgentRoutes, id: string, load?: () => Promise<unknown>) {
		this.#routes = routes;
		this.id = id;
		this.#load = load;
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
		this.#openedAt = Date.now();
		this.#follow();
		void this.#read();
		void this.list();
	};
	close = () => {
		this.#stream++;
		clearTimeout(this.#timer);
		// The next stream sets its own, which it does only where none is set.
		this.#timer = undefined;
		clearTimeout(this.#quiet);
		this.#waiting = [];
		void this.#stop?.().catch(() => {});
		this.#stop = undefined;
	};

	/** Chosen for the next turn. While none runs the service tells of it only when that has begun, and it is known here before. */
	choose = async (what: ConfigureSession) => {
		await this.#routes.configureSession(this.id, what);
		const { session } = this.#now;
		if (isRunning(session)) return;
		const chosen = Object.fromEntries(
			Object.entries(what).filter(([, value]) => value != null),
		);
		this.#set({
			session: { ...session, chosen: { ...session.chosen, ...chosen } },
		});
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

	async #read() {
		try {
			this.#set({ view: await this.#routes.readSession(this.id) });
		} catch {
			// The stream says what is wrong with the session, if anything is. If nothing is, it is asked for again.
		}
	}
	#set(change: Partial<Live>) {
		const follows =
			change.link === "following" && this.#now.link !== "following";
		this.#now = { ...this.#now, ...change };
		if (follows && !this.#now.view) void this.#read();
		for (const hear of this.#heard) hear();
	}

	#follow() {
		this.close();
		const stream = this.#stream;
		const lost = (failure: AgentFailure) => {
			if (stream === this.#stream) this.#gone(failure);
		};
		if (this.#now.link !== "opening") this.#set({ link: "opening" });
		this.#routes
			.followSession(this.id, this.#now.session.seq, (event) => {
				if (stream !== this.#stream) return;
				this.#waiting.push(event);
				this.#timer ??= setTimeout(this.#take, TOGETHER);
			})
			.then((stop) => {
				if (stream !== this.#stream) return stop();
				this.#stop = stop;
				this.#awaitQuiet();
			})
			.catch(lost);
	}

	/** Nothing more comes of this stream. */
	#gone(failure: AgentFailure) {
		const lost = (failure: AgentFailure) => {
			this.#loaded = false;
			this.#set({ link: "lost", failure });
		};
		if (!isUnknown(failure) || !this.#load || this.#loaded)
			return lost(failure);
		// What it did until then is in its record, and so is how that ended.
		this.#loaded = true;
		this.#set({ link: "opening" });
		this.#load().then(this.open, lost);
	}
	/** It was read from its record, and nothing has been heard of it since: once is enough. */
	#loaded = false;

	/**
	 * The past is told when nothing more of it has come for a while. Every session has some: until its first event is here, the shell
	 * may not have reached the service yet.
	 */
	#awaitQuiet() {
		clearTimeout(this.#quiet);
		if (this.#now.link !== "opening" || this.#now.session.seq === 0) return;
		this.#quiet = setTimeout(() => {
			if (this.#now.link === "opening")
				this.#set({ link: "following", failure: undefined });
		}, QUIET);
	}

	#take = () => {
		this.#timer = undefined;
		this.#loaded = false;
		const events = this.#waiting;
		this.#waiting = [];
		const was = this.#now;
		let { session, link } = was;
		let failure = link === "opening" ? was.failure : undefined;
		for (const { event, data } of events) {
			if (event === "agent") {
				session = follow(session, data);
				if (link === "opening" && Date.parse(data.at) >= this.#openedAt) {
					link = "following";
					failure = undefined;
				}
			} else if (event === "end") {
				link = "over";
				failure = undefined;
				// They end with it.
				this.#set({ listed: new Set() });
			} else if (event === "closed") {
				this.#set({ session });
				return this.#gone(data);
			} else {
				// The service has less of it than this window: what it says counts, from the beginning.
				this.#set({ session: NOTHING, approvals: [], listed: new Set() });
				this.#follow();
				void this.list();
				return;
			}
		}
		this.#set({ session, link, failure });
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
				const listed = await this.#routes.sessionApprovals(this.id);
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
