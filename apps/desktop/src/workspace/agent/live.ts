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
	/** Why it is lost. */
	failure?: AgentFailure;
};

/** What came within so short a time is drawn at once, in ms. A frame would never come while the window is hidden. */
const TOGETHER = 40;
/** So long after the last event of the past, all of it has been told, in ms: nothing in the stream says so. */
const QUIET = 250;

const isRunning = ({ turns }: Followed) => {
	const last = turns.at(-1);
	return last !== undefined && !last.end;
};

export class LiveSession {
	readonly id: string;
	readonly #routes: AgentRoutes;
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

	constructor(routes: AgentRoutes, id: string) {
		this.#routes = routes;
		this.id = id;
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
		this.#routes.readSession(this.id).then(
			(view) => this.#set({ view }),
			// The stream says what is wrong with the session, if anything is.
			() => {},
		);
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

	#set(change: Partial<Live>) {
		this.#now = { ...this.#now, ...change };
		for (const hear of this.#heard) hear();
	}

	#follow() {
		this.close();
		const stream = this.#stream;
		const lost = (failure: AgentFailure) => {
			if (stream === this.#stream) this.#set({ link: "lost", failure });
		};
		if (this.#now.link !== "opening")
			this.#set({ link: "opening", failure: undefined });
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

	/** The past is told when nothing more of it has come for a while. */
	#awaitQuiet() {
		clearTimeout(this.#quiet);
		if (this.#now.link !== "opening") return;
		this.#quiet = setTimeout(() => {
			if (this.#now.link === "opening") this.#set({ link: "following" });
		}, QUIET);
	}

	#take = () => {
		this.#timer = undefined;
		const events = this.#waiting;
		this.#waiting = [];
		const was = this.#now;
		let { session, link } = was;
		let failure: AgentFailure | undefined;
		for (const { event, data } of events) {
			if (event === "agent") {
				session = follow(session, data);
				if (link === "opening" && Date.parse(data.at) >= this.#openedAt)
					link = "following";
			} else if (event === "end") {
				link = "over";
				// They end with it.
				this.#set({ listed: new Set() });
			} else if (event === "closed") {
				link = "lost";
				failure = data;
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
