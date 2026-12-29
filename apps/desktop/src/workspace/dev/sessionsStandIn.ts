// The service with a project's sessions and a pretended runtime to start more of them, for the tests and the development page: each
// session is one of `serviceStandIn.ts`.
import type { AgentFailure } from "@/agent-bridge/client";
import type {
	ListedSession,
	ProviderOffer,
	SessionInfo,
	StartSession,
} from "@/agent-bridge/types";
import type { SessionsRoutes } from "../agent/sessions";
import { NO_ANSWER, ServiceStandIn } from "./serviceStandIn";

type OfProject =
	| "listProviders"
	| "listSessions"
	| "startSession"
	| "resumeSession"
	| "openSession"
	| "renameSession"
	| "closeSession"
	| "withdrawStart";
type Fault = { route: OfProject; as: AgentFailure; done: boolean };

const UNKNOWN: AgentFailure = {
	status: 404,
	code: "unknown_session",
	detail: "There is no such session.",
	record: null,
};

const refused = (code: AgentFailure["code"], detail: string): AgentFailure => ({
	status: 409,
	code,
	detail,
	record: null,
});

/** A runtime that is there, signed in and of a version that Studio knows. */
export const READY = {
	provider: "codex",
	status: {
		provider: "codex",
		installed: true,
		executable: "/usr/local/bin/codex",
		version: "0.160.1",
		supported: true,
		problems: [],
	},
	auth: {
		state: "signed-in",
		method: "chatgpt",
		subscription: true,
		plan: "plus",
		sign_in_pending: null,
		error: null,
		how_to_sign_in: null,
	},
	capabilities: {
		mid_turn_input: "steer",
		project_preset: true,
		full_preset: false,
	},
	models: [
		{ id: "small", label: "Small", default: true, reasoning_efforts: [] },
		{ id: "large", label: "Large", default: false, reasoning_efforts: [] },
	],
	problems: {},
	tested_version: "0.160.1",
} as unknown as ProviderOffer;

/** The same runtime where something is missing. */
export const OFFERS = {
	ready: READY,
	"not-installed": {
		...READY,
		status: {
			...READY.status,
			installed: false,
			executable: null,
			version: null,
			supported: false,
			problems: ["Codex was not found"],
		},
		auth: null,
		capabilities: null,
		models: null,
	},
	"other-version": {
		...READY,
		status: {
			...READY.status,
			version: "0.163.0",
			supported: false,
			problems: [
				"Codex 0.163.0 is outside the tested range >=0.160.1,<0.161.0",
			],
		},
		auth: null,
		capabilities: null,
		models: null,
	},
	"signed-out": {
		...READY,
		auth: { ...READY.auth, state: "signed-out", method: null, plan: null },
		models: null,
		problems: { models: "It could not be read." },
	},
	"api-key": {
		...READY,
		auth: { ...READY.auth, method: "apiKey", subscription: false, plan: null },
	},
	// Its limits cannot be kept to the project's folder on this computer.
	"asks-first": {
		...READY,
		capabilities: { ...READY.capabilities, project_preset: false },
	},
} as unknown as Record<string, ProviderOffer>;

export class SessionsStandIn {
	readonly services = new Map<string, ServiceStandIn>();
	readonly asked: { route: OfProject; with: unknown[] }[] = [];
	/** What it says of its runtime. */
	offers: ProviderOffer[] = [READY];
	/** It does not say, for this reason. */
	unreachable?: AgentFailure;
	/** Milliseconds before an answer about the project; before it has looked at its runtime; and before that has started. */
	delay = 0;
	looks = 0;
	starts = 0;
	/** Is given each session that begins, before anything is said in it. */
	begins?: (service: ServiceStandIn) => void;
	/** A session that is opened again goes on as another one. */
	goesOnAsAnother = false;
	#rows: ListedSession[] = [];
	/** The names that the person gave. */
	readonly #names = new Map<string, string>();
	readonly #begun = new Map<
		string,
		{ as: string; info: Promise<SessionInfo> }
	>();
	readonly #withdrawn = new Set<string>();
	#faults: Fault[] = [];

	/** The next time that this is asked for, it goes wrong. `done`: it was done all the same, and only the answer is lost. */
	breaks(route: OfProject, as = NO_ANSWER, done = false) {
		this.#faults.push({ route, as, done });
	}
	/** There is one already, from this long ago, in which these messages were sent. */
	async has(title: string | null, ago: number, messages: readonly string[]) {
		const { session_id } = this.#add({}, title, ago);
		const service = this.of(session_id);
		for (const [i, text] of messages.entries())
			await service.routes.sendMessage(session_id, {
				message_id: `${session_id}-${i}`,
				text,
			});
		return service;
	}
	/** Somebody has removed it from the project. */
	remove(id: string) {
		this.#rows = this.#rows.filter(({ session_id }) => session_id !== id);
		this.of(id).restart();
	}
	of(id: string) {
		const service = this.services.get(id);
		if (!service) throw UNKNOWN;
		return service;
	}

	#add(
		{ preset, model, provider = "codex" }: Partial<StartSession>,
		title: string | null,
		ago = 0,
	): ListedSession {
		const id = `session-${this.services.size + 1}`;
		const at = new Date(Date.now() - ago).toISOString();
		this.services.set(
			id,
			new ServiceStandIn({
				takes: "steer",
				id,
				preset: preset ?? "project",
				model: model ?? "small",
			}),
		);
		const row = {
			session_id: id,
			native_id: `native-${id}`,
			run_id: `run-${id}`,
			provider,
			title,
			created_at: at,
			updated_at: at,
			state: "idle",
			model: model ?? "small",
			policy: { preset: preset ?? "project" },
		};
		this.#rows.push(row);
		return row;
	}
	#info = ({ session_id, title, ...row }: ListedSession) =>
		({
			...row,
			session_id,
			title: title ?? null,
			project: { type: "project", id: "1" },
			resumable: true,
		}) as unknown as SessionInfo;

	readonly routes: SessionsRoutes = {
		followSession: async (id, ...with_) =>
			this.of(id).routes.followSession(id, ...with_),
		readSession: async (id) => this.of(id).routes.readSession(id),
		sessionApprovals: async (id) => this.of(id).routes.sessionApprovals(id),
		sendMessage: async (id, body) => {
			const row = this.#rows.find(({ session_id }) => session_id === id);
			if (row) row.updated_at = new Date().toISOString();
			const sent = await this.of(id).routes.sendMessage(id, body);
			// It is called by the first words that were said in it.
			if (row) row.title ??= body.text.trim().split("\n")[0].slice(0, 80);
			return sent;
		},
		withdrawMessage: async (id, message) =>
			this.of(id).routes.withdrawMessage(id, message),
		interruptSession: async (id) => this.of(id).routes.interruptSession(id),
		replyToRequest: async (id, request, body) =>
			this.of(id).routes.replyToRequest(id, request, body),
		revokeApproval: async (id, approval) =>
			this.of(id).routes.revokeApproval(id, approval),
		configureSession: async (id, body) =>
			this.of(id).routes.configureSession(id, body),
		listProviders: (...asked) =>
			this.#answers("listProviders", asked, async () => {
				await new Promise((go) => setTimeout(go, this.looks));
				if (this.unreachable) throw this.unreachable;
				return this.offers;
			}),
		listSessions: (...asked) =>
			this.#answers("listSessions", asked, () =>
				this.#rows.map((row) => this.#listed(row)),
			),
		startSession: (...asked) =>
			this.#answers("startSession", asked, () => {
				const [, body] = asked;
				const { request_id } = body;
				const as = JSON.stringify(body);
				const takenBack = () => {
					if (this.#withdrawn.has(request_id))
						throw refused("refused", "This start was withdrawn.");
				};
				takenBack();
				const before = this.#begun.get(request_id);
				if (before && before.as !== as)
					throw refused("request_id_reused", "This start was another one.");
				const info =
					before?.info ??
					new Promise<void>((go) => setTimeout(go, this.starts)).then(() => {
						takenBack();
						const row = this.#add(body, null);
						this.begins?.(this.of(row.session_id));
						return this.#info(row);
					});
				this.#begun.set(request_id, { as, info });
				return info;
			}),
		withdrawStart: (...asked) =>
			this.#answers("withdrawStart", asked, async () => {
				const [, request] = asked;
				this.#withdrawn.add(request);
				const info = await this.#begun.get(request)?.info.catch(() => {});
				const session_id = info?.session_id ?? null;
				if (!session_id) return { session_id, kept: false };
				const service = this.of(session_id);
				if (!service.isUnused) return { session_id, kept: true };
				service.end();
				this.#rows = this.#rows.filter((row) => row.session_id !== session_id);
				return { session_id, kept: false };
			}),
		resumeSession: (...asked) =>
			this.#answers("resumeSession", asked, () => {
				const service = this.of(asked[1]);
				const row = this.#row(asked[1]);
				if (this.goesOnAsAnother) {
					const another = this.#add({}, row.title ?? null);
					this.begins?.(this.of(another.session_id));
					return this.#info(another);
				}
				service.resume();
				return {
					...this.#info(row),
					state: service.state,
					resumable: !service.isGone,
				};
			}),
		openSession: (...asked) =>
			this.#answers("openSession", asked, async () => {
				await this.of(asked[1]).load();
				return this.#info(this.#row(asked[1]));
			}),
		closeSession: (...asked) =>
			this.#answers("closeSession", asked, () => this.of(asked[0]).end()),
		renameSession: (...asked) =>
			this.#answers("renameSession", asked, () => {
				const [, id, words] = asked;
				const row = this.#row(id);
				if (words.length > 80)
					throw {
						...refused(null, "A name has at most 80 characters."),
						status: 422,
					};
				const seen = words.replace(/\p{Cf}/gu, "");
				this.#names.set(id, seen.split(/\s+/).filter(Boolean).join(" "));
				return this.#listed(row);
			}),
	};
	#listed(row: ListedSession): ListedSession {
		const { state, isUnused } = this.of(row.session_id);
		const name = this.#names.get(row.session_id);
		return {
			...row,
			state,
			unused: isUnused,
			...(name && {
				title: name,
				named: true,
				title_without_name: row.title,
			}),
		};
	}
	#row(id: string) {
		const row = this.#rows.find(({ session_id }) => session_id === id);
		if (!row) throw UNKNOWN;
		return row;
	}

	async #answers<Answer>(
		route: OfProject,
		asked: unknown[],
		does: () => Answer | Promise<Answer>,
	): Promise<Answer> {
		this.asked.push({ route, with: asked });
		const at = this.#faults.findIndex((fault) => fault.route === route);
		const [fault] = at < 0 ? [] : this.#faults.splice(at, 1);
		await new Promise((go) => setTimeout(go, this.delay));
		if (fault && !fault.done) throw fault.as;
		const answer = await does();
		if (fault) throw fault.as;
		return answer;
	}
}
