// A service with one session and a pretended runtime, for the panel's tests and the development page. It answers as the real one
// does, and tells the same events in the same order: `tests/fixtures/agent-events` has them as the real one recorded them.
//
// What the runtime does is in the message. "Run touch one.txt" asks for that command, and "Both a and b" for
// two at once. "Ask which colour" asks the person.
// "Work" runs until `finish()` or a stop. "Fail" fails. Anything else is answered with a few words.
import type { AgentFailure, AgentStreamEvent } from "@/agent-bridge/client";
import type {
	ApprovalRequest,
	BridgeEvent,
	BridgeEventData,
	Capabilities,
	ConfigureSession,
	MessageRequest,
	ReplyRequest,
	SessionApproval,
	UserTurn,
} from "@/agent-bridge/types";
import type { AgentRoutes } from "../agent/live";

export const SESSION = "session-1";
export const PROJECT_FOLDER = "/project";

const STRICTEST = ["read-only", "ask", "project", "full"];
const OPTIONS = [
	{ id: "allow-once", label: "Allow once" },
	{ id: "allow-session", label: "Allow for this session" },
	{ id: "deny", label: "Deny" },
	{ id: "deny-and-stop", label: "Deny and stop the turn" },
];
const TO_A_QUESTION = OPTIONS.filter(({ id }) =>
	["allow-once", "deny-and-stop"].includes(id),
);
const isOwn = ({ kind }: ApprovalRequest) => kind === "workspace";
const refused = (
	status: number | null,
	code: AgentFailure["code"],
	detail: string,
): AgentFailure => ({ status, code, detail, record: null });
/** No answer came: the service may have done it. */
export const NO_ANSWER = refused(null, null, "The service did not answer.");

/** What the service says of a session that it does not have at hand: it has started again since. */
const UNKNOWN = refused(404, "unknown_session", "There is no such session.");

type Said = Pick<UserTurn, "message_id" | "text"> & { added?: string[] };
type Fault = { route: keyof AgentRoutes; as: AgentFailure; done: boolean };

export class ServiceStandIn {
	readonly events: BridgeEvent[] = [];
	/** What has been asked of it, in order, each with what came along. */
	readonly asked: { route: keyof AgentRoutes; with: unknown[] }[] = [];
	/** Milliseconds before an answer. The events come when they happen. */
	delay = 0;
	/** Milliseconds before the first event of a stream, whose opening is answered before: the shell has not reached the service yet. */
	late = 0;
	/** How long an allowed command runs, in ms. */
	runsFor = 0;
	/** What has reached the runtime, in order. A service that starts again does not know of all of it. */
	readonly got: string[] = [];
	readonly #capabilities: Pick<
		Capabilities,
		"mid_turn_input" | "project_preset" | "full_preset"
	>;
	#hearing = new Set<(event: AgentStreamEvent) => void>();
	#faults: Fault[] = [];
	#seq = 0;
	#count = { turn: 0, item: 0, approval: 0, given: 0 };
	#turn?: string;
	#item?: string;
	#waits: ApprovalRequest[] = [];
	#held?: Said;
	#said = new Map<string, string | null>();
	#approvals: (SessionApproval & { command: string })[] = [];
	#preset: NonNullable<ConfigureSession["preset"]> = "ask";
	#model = "small";
	#next: ConfigureSession = {};
	#over = false;
	#takesNoAnswer?: number;
	#losesMessage = false;
	#diesSending = false;
	/** Nobody is there. The shell says so of what is asked, and tries on with the streams, without a word. */
	#away = false;
	#connects = new Set<() => void>();
	/** It has started again, and has the session only in its list. */
	#unknown = false;
	/** What the shell has heard and does not pass on yet. */
	#kept?: (() => void)[];
	/** What has been asked and waits to be let go. */
	#queue?: (() => void)[];

	constructor({ takes = "queue" as Capabilities["mid_turn_input"] } = {}) {
		this.#capabilities = {
			mid_turn_input: takes,
			project_preset: true,
			full_preset: false,
		};
		this.#tell("session.configured", {
			status: "applied",
			preset: this.#preset,
			model: this.#model,
		});
		this.#tell("session.state", { state: "idle" });
	}

	// ---- What a test does to it ----
	/** The next time that this is asked for, it goes wrong. `done`: the service did it all the same, and only its answer is lost. */
	breaks(route: keyof AgentRoutes, as = NO_ANSWER, done = false) {
		this.#faults.push({ route, as, done });
	}
	/** The runtime does not take the next answer: all have heard of it by then, and hear `after` ms that it did not arrive. */
	takesNoAnswer(after = 200) {
		this.#takesNoAnswer = after;
	}
	/** The runtime has the next message, and the service stops before it has recorded that. */
	diesSending() {
		this.#diesSending = true;
	}
	/** Whether anybody is there. */
	isThere(is: boolean) {
		this.#away = !is;
		if (!is) return this.#hearing.clear();
		const connects = [...this.#connects];
		this.#connects.clear();
		for (const connect of connects) connect();
	}
	/** The command that "Work" runs ends, and with it the turn. */
	finish() {
		this.#ended("completed");
		this.#says("Done.");
		this.#endTurn("completed");
	}
	/** The shell gives the connection up. Things go on, and nobody is told. */
	disconnect() {
		const hearing = this.#hearing;
		this.#hearing = new Set();
		for (const hear of hearing)
			hear({
				event: "closed",
				id: null,
				data: refused(null, null, "The service cannot be reached."),
			});
	}
	/** It stops in the middle of what it does, and starts again: the session is in its list, and not at hand. */
	restart() {
		this.#unknown = true;
		this.#approvals = [];
		const hearing = this.#hearing;
		this.#hearing = new Set();
		for (const hear of hearing)
			hear({ event: "closed", id: null, data: UNKNOWN });
	}
	/** It has the session from its record, and says there how what ran has ended. */
	#reads() {
		if (!this.#unknown) return;
		this.#unknown = false;
		this.#void("service-restarted");
		if (this.#turn)
			this.#tell("turn.ended", { status: "interrupted" }, { turn: this.#turn });
		this.#turn = undefined;
		this.#back("service-restarted");
	}
	/** A stored session is opened to be read. */
	readonly load = async () => {
		await new Promise((go) => setTimeout(go, this.delay));
		this.#reads();
		this.#over = true;
		this.#tell("session.state", { state: "closed" });
	};
	/** What is asked of it from now on waits until it is let go, however long whoever looks takes. */
	waits(is: boolean) {
		const queue = this.#queue;
		this.#queue = is ? (queue ?? []) : undefined;
		if (!is) for (const go of queue ?? []) go();
	}
	/** It cannot give the next message to the runtime, and does not know how far it got. */
	losesMessage() {
		this.#losesMessage = true;
	}
	/** The shell holds back what the service tells, and passes it on later: the answers are here before the events. */
	tells(on: boolean) {
		const kept = this.#kept ?? [];
		this.#kept = on ? undefined : kept;
		if (on) for (const pass of kept) pass();
	}
	/** The session is closed, by whom ever. */
	end() {
		this.#back("session-closed");
		this.#over = true;
		this.#approvals = [];
		this.#tell("session.state", { state: "closed" });
		for (const hear of this.#hearing)
			hear({ event: "end", id: null, data: { state: "closed" } });
		this.#hearing.clear();
	}
	resume() {
		this.#reads();
		this.#over = false;
		this.#tell("session.state", { state: "idle" });
	}
	/** It has another record under this ID, and a shorter one. */
	forget() {
		this.events.length = 0;
		this.#seq = 0;
		this.#tell("session.state", { state: "idle" });
		const hearing = this.#hearing;
		this.#hearing = new Set();
		for (const hear of hearing)
			hear({ event: "reset", id: null, data: { after: 99, last: 1 } });
	}

	// ---- What the window asks of it ----
	readonly routes: AgentRoutes = {
		followSession: (...asked) =>
			this.#answers("followSession", asked, () => {
				const [, after, hear] = asked;
				const has = { on: true };
				const told = (event: AgentStreamEvent) => {
					const pass = () => has.on && hear(event);
					if (this.#kept) this.#kept.push(pass);
					else pass();
				};
				if (after > this.#seq) {
					hear({ event: "reset", id: null, data: { after, last: this.#seq } });
					return async () => {};
				}
				const connect = () => {
					if (!has.on) return;
					if (this.#away) return void this.#connects.add(connect);
					if (this.#unknown)
						return told({ event: "closed", id: null, data: UNKNOWN });
					for (const event of this.events)
						if (event.seq > after)
							told({ event: "agent", id: String(event.seq), data: event });
					if (this.#over)
						told({ event: "end", id: null, data: { state: "closed" } });
					else this.#hearing.add(told);
				};
				setTimeout(connect, this.late);
				return async () => {
					has.on = false;
					this.#hearing.delete(told);
				};
			}),
		readSession: (...asked) =>
			this.#answers("readSession", asked, () => ({
				capabilities: this.#capabilities as Capabilities,
				info: {
					created_at: this.events[0]?.at ?? "",
					native_id: "native-1",
					project: { type: "project", id: "1" } as never,
					provider: "codex",
					resumable: true,
					run_id: "run-1",
					session_id: SESSION,
					state: this.#over ? "closed" : this.#turn ? "running" : "idle",
					title: null,
					updated_at: this.events.at(-1)?.at ?? "",
				},
				last_seq: this.#seq,
				settings: this.#settings(),
			})),
		sessionApprovals: (...asked) =>
			this.#answers("sessionApprovals", asked, () =>
				this.#approvals.map(({ command: _, ...one }) => one),
			),
		sendMessage: (...asked) =>
			this.#answers("sendMessage", asked, () => this.#send(asked[1])),
		withdrawMessage: (...asked) =>
			this.#answers("withdrawMessage", asked, () => {
				if (this.#over)
					throw refused(409, "session_closed", "The session is closed.");
				const held = this.#held;
				if (held?.message_id !== asked[1])
					throw refused(409, "not_held", "The message is not held any more.");
				this.#back("person");
				return { message_id: held.message_id, text: held.text };
			}),
		interruptSession: (...asked) =>
			this.#answers("interruptSession", asked, () => this.#stop()),
		replyToRequest: (...asked) =>
			this.#answers("replyToRequest", asked, () =>
				this.#reply(asked[1], asked[2]),
			),
		revokeApproval: (...asked) =>
			this.#answers("revokeApproval", asked, () => {
				const one = this.#approvals.find(
					(one) => one.session_approval_id === asked[1],
				);
				if (!one)
					throw refused(404, "unknown_approval", "There is no such approval.");
				this.#approvals = this.#approvals.filter((other) => other !== one);
				this.#endedApproval("approval-revoked", one);
				return one;
			}),
		configureSession: (...asked) =>
			this.#answers("configureSession", asked, () => {
				const what = Object.fromEntries(
					Object.entries(asked[1]).filter(([, value]) => value),
				) as ConfigureSession;
				this.#next = { ...this.#next, ...what };
				// While no turn runs nothing tells of it: it comes with the next one.
				if (this.#turn)
					this.#tell("session.configured", { status: "pending", ...what });
			}),
	};

	async #answers<Answer>(
		route: keyof AgentRoutes,
		asked: unknown[],
		does: () => Answer | Promise<Answer>,
	): Promise<Answer> {
		this.asked.push({ route, with: asked });
		const at = this.#faults.findIndex((fault) => fault.route === route);
		const [fault] = at < 0 ? [] : this.#faults.splice(at, 1);
		await new Promise((go) => setTimeout(go, this.delay));
		if (this.#queue) await new Promise<void>((go) => this.#queue?.push(go));
		if (fault && !fault.done) throw fault.as;
		if (this.#away && route !== "followSession") throw NO_ANSWER;
		// The shell opens a stream before it asks, and tells on it what the service says.
		if (this.#unknown && route !== "followSession") throw UNKNOWN;
		const answer = await does();
		if (fault) throw fault.as;
		return answer;
	}

	/** What it runs with, and what of it the next turn changes. */
	#settings() {
		const now = { preset: this.#preset, model: this.#model };
		const next = Object.fromEntries(
			Object.entries(this.#next).filter(
				([name, value]) => value !== now[name as keyof typeof now],
			),
		);
		return { now, next: Object.keys(next).length > 0 ? next : null };
	}

	#tell<Kind extends keyof BridgeEventData>(
		kind: Kind,
		data: BridgeEventData[Kind],
		{ turn, item }: { turn?: string; item?: string } = {},
	) {
		const event = {
			seq: ++this.#seq,
			session_id: SESSION,
			turn_id: turn ?? null,
			item_id: item ?? null,
			at: new Date().toISOString(),
			kind,
			data,
			provider: "codex",
			raw: [],
		} as unknown as BridgeEvent;
		this.events.push(event);
		for (const hear of this.#hearing)
			hear({ event: "agent", id: String(event.seq), data: event });
	}

	#send({ message_id, text, after_turn }: MessageRequest) {
		const before = this.#said.get(message_id);
		if (before !== undefined) return { turn_id: before };
		if (this.#over)
			throw refused(409, "session_closed", "The session is closed.");
		if (this.#diesSending) {
			this.#diesSending = false;
			this.got.push(text);
			this.restart();
			throw NO_ANSWER;
		}
		if (this.#losesMessage) {
			this.#losesMessage = false;
			this.#said.set(message_id, null);
			this.#tell("input.withdrawn", {
				message_id,
				text,
				reason: "send-failed",
				may_have_arrived: true,
			});
			throw refused(
				504,
				"delivery_unknown",
				"The runtime did not say that it has the message.",
			);
		}
		const takes = this.#capabilities.mid_turn_input;
		if (this.#held || (this.#turn && (after_turn || takes === "none"))) {
			this.#said.set(message_id, null);
			// Another one is added to the one that is held, and goes under its ID.
			this.#held = this.#held
				? {
						message_id: this.#held.message_id,
						text: `${this.#held.text}\n\n${text}`,
						added: [...(this.#held.added ?? []), message_id],
					}
				: { message_id, text };
			this.#tell("input.held", this.#held);
			return { turn_id: null };
		}
		this.got.push(text);
		if (this.#turn) {
			this.#said.set(message_id, this.#turn);
			this.#tell(
				"input.sent",
				{ message_id, text, how: takes as "steer" | "queue" },
				{ turn: this.#turn },
			);
			return { turn_id: this.#turn };
		}
		return { turn_id: this.#begin({ message_id, text }) };
	}

	#begin(message: Said) {
		const turn = `turn-${++this.#count.turn}`;
		this.#turn = turn;
		this.#said.set(message.message_id, turn);
		this.#tell("input.sent", { ...message, how: "new-turn" }, { turn });
		const { preset, model } = this.#next;
		this.#tell(
			"turn.started",
			{ model: model ?? this.#model, preset: preset ?? this.#preset },
			{ turn },
		);
		this.#apply();
		this.#tell("session.state", { state: "running" }, { turn });
		const [first = "", rest = ""] =
			/^(\w+)\s*(.*)$/s.exec(message.text)?.slice(1) ?? [];
		if (first === "Run") this.#runs(rest);
		else if (first === "Both")
			for (const one of rest.split(" and ")) this.#runs(one);
		else if (first === "Ask") this.#asks(rest);
		else if (first === "Work") this.#starts("sleep 60");
		else if (first === "Own") {
			for (const one of rest.split(" and ")) this.#asksForItself(one);
			this.#starts("sleep 60");
		} else if (first === "Fail")
			this.#endTurn("failed", { error: "The model is overloaded." });
		else {
			this.#says(`You wrote: ${message.text}`);
			this.#endTurn("completed");
		}
		return turn;
	}

	#starts(command: string) {
		this.#item = `item-${++this.#count.item}`;
		this.#tell(
			"command.started",
			{ command, cwd: PROJECT_FOLDER, source: "agent" },
			{ turn: this.#turn, item: this.#item },
		);
	}
	#ended(status: string, item = this.#item) {
		this.#tell(
			"command.ended",
			{ status, exit_code: status === "completed" ? 0 : null } as never,
			{ turn: this.#turn, item: item ?? undefined },
		);
	}
	#endedApproval(
		code: "approval-revoked" | "approval-suspended",
		{ session_approval_id }: SessionApproval,
	) {
		const message = "It is not in force any more.";
		this.#tell("notice", { code, session_approval_id, message });
	}
	#runs(command: string) {
		this.#starts(command);
		const item = { about: "start", command, cwd: PROJECT_FOLDER };
		this.#requests({
			kind: "command",
			title: `Run: ${command}`,
			detail: { ...item, agent_signs: [] },
			session_scope: { kind: "command", items: [item] },
		});
		const given = this.#approvals.find(
			(one) => one.command === command && !one.suspended_by,
		);
		const asks = this.#waits.at(-1);
		if (given && asks) {
			const with_ = {
				option: "allow-session",
				source: "session-approval",
				session_approval_id: given.session_approval_id,
			} as const;
			this.#answered(asks, with_);
			this.#allowed(asks, with_);
		}
	}
	#asks(question: string) {
		this.#item = `item-${++this.#count.item}`;
		this.#requests({
			kind: "user-input",
			title: "Codex asks a question",
			detail: {
				questions: [
					{
						id: "it",
						header: "It",
						question: `${question[0]?.toUpperCase() ?? ""}${question.slice(1)}?`,
						options: [
							{ label: "Blue", description: "As in the last figure" },
							{ label: "Grey", description: "For print" },
						],
					},
				],
				blocking: true,
				agent_signs: [],
			},
			options: TO_A_QUESTION,
		});
	}
	/** Studio's own request, which holds nobody up. */
	#asksForItself(target: string) {
		this.#requests({
			kind: "workspace",
			title: `Delete ${target}`,
			item_id: null,
			detail: { command: { name: "delete" }, targets: [target] },
		});
	}
	#requests(what: object) {
		const request = {
			approval_id: `approval-${++this.#count.approval}`,
			session_id: SESSION,
			turn_id: this.#turn,
			item_id: this.#item,
			options: OPTIONS,
			raw: {},
			...what,
		} as unknown as ApprovalRequest;
		this.#waits.push(request);
		this.#tell("approval.requested", request, {
			turn: this.#turn,
			item: this.#item,
		});
		this.#tell(
			"session.state",
			{ state: "awaiting-approval" },
			{ turn: this.#turn },
		);
	}
	#answered({ approval_id, item_id }: ApprovalRequest, how: object) {
		this.#tell(
			"approval.answered",
			{ approval_id, ...how } as BridgeEventData["approval.answered"],
			{ turn: this.#turn, item: item_id ?? undefined },
		);
	}
	/** Studio's own wait on. None of the others does any more, and nobody has answered. */
	#void(reason: "stopped" | "service-restarted") {
		const all = this.#waits;
		this.#waits = all.filter(isOwn);
		for (const request of all)
			if (!isOwn(request)) this.#resolved(request, { source: "void", reason });
	}
	#resolved({ approval_id, item_id }: ApprovalRequest, how: object) {
		this.#tell(
			"approval.resolved",
			{ approval_id, ...how } as BridgeEventData["approval.resolved"],
			{ turn: this.#turn, item: item_id ?? undefined },
		);
	}

	async #reply(id: string, { option, message }: ReplyRequest) {
		const request = this.#waits.find(({ approval_id }) => approval_id === id);
		if (!request)
			throw refused(
				409,
				"approval_refused",
				"The request does not wait for an answer any more.",
			);
		const how = { option, source: "person" };
		this.#answered(request, message ? { ...how, message } : how);
		if (this.#takesNoAnswer !== undefined) {
			const after = this.#takesNoAnswer;
			this.#takesNoAnswer = undefined;
			await new Promise((go) => setTimeout(go, after));
			this.#tell(
				"notice",
				{
					code: "approval-not-given",
					approval_id: id,
					message: "The answer did not reach the runtime.",
				},
				{ turn: this.#turn },
			);
			throw refused(409, "refused", "The runtime did not take it.");
		}
		if (option === "allow-session" && request.kind === "command")
			this.#approvals.push({
				session_approval_id: `session-approval-${++this.#count.given}`,
				from_approval: id,
				given_at: new Date().toISOString(),
				kind: "command",
				rule: { ...request.session_scope },
				command: request.detail.command ?? "",
			});
		if (isOwn(request)) {
			this.#waits = this.#waits.filter((one) => one !== request);
			this.#resolved(request, { ...how, reason: "answered" });
		} else if (option.startsWith("allow")) this.#allowed(request, how);
		else {
			this.#isOver(request, how, "declined");
			if (option === "deny-and-stop") this.#stop();
			else this.#goesOn("Then I leave it.");
		}
		return {
			request,
			option,
			state: "ended" as const,
			reason: "answered" as const,
		};
	}
	#allowed(request: ApprovalRequest, how: object) {
		if (!this.runsFor) {
			this.#isOver(request, how, "completed");
			return this.#goesOn("Done.");
		}
		this.#waits = this.#waits.filter((one) => one !== request);
		this.#resolved(request, { ...how, reason: "answered" });
		const turn = this.#turn;
		if (this.#waits.length === 0)
			this.#tell("session.state", { state: "running" }, { turn });
		setTimeout(() => {
			if (this.#turn !== turn) return;
			this.#ended("completed", request.item_id ?? undefined);
			this.#goesOn("Done.");
		}, this.runsFor);
	}
	#isOver(request: ApprovalRequest, how: object, status: string) {
		this.#waits = this.#waits.filter((one) => one !== request);
		this.#resolved(request, { ...how, reason: "answered" });
		if (request.kind === "command")
			this.#ended(status, request.item_id ?? undefined);
	}
	/** With nothing left to wait for, it says so and is done. */
	#goesOn(says: string) {
		if (this.#waits.length > 0) return;
		this.#tell("session.state", { state: "running" }, { turn: this.#turn });
		this.#says(says);
		this.#endTurn("completed");
	}

	#says(text: string) {
		const where = { turn: this.#turn, item: `item-${++this.#count.item}` };
		for (const word of text.split(/(?<= )/))
			this.#tell("message.delta", { text: word }, where);
		this.#tell("message.completed", { text, phase: "final_answer" }, where);
	}

	#stop() {
		if (!this.#turn) return;
		this.#void("stopped");
		this.#endTurn("interrupted", { stopped_by: "person" });
	}
	#endTurn(
		status: BridgeEventData["turn.ended"]["status"],
		more: Partial<BridgeEventData["turn.ended"]> = {},
	) {
		this.#tell(
			"turn.ended",
			{ status, error: null, forced_shutdown: false, ...more },
			{ turn: this.#turn },
		);
		this.#turn = undefined;
		if (status !== "completed")
			this.#back(status === "failed" ? "turn-failed" : "turn-interrupted");
		this.#tell("session.state", { state: "idle" });
		const held = this.#held;
		this.#held = undefined;
		if (!held) return;
		this.got.push(held.text);
		this.#begin(held);
	}
	/** The held message goes back to the person. */
	#back(reason: BridgeEventData["input.withdrawn"]["reason"]) {
		if (this.#held) this.#tell("input.withdrawn", { ...this.#held, reason });
		this.#held = undefined;
	}
	/** What was chosen comes into force with a turn, and ends the approvals given under looser limits. */
	#apply() {
		const { preset, model } = this.#next;
		if (!preset && !model) return;
		const isTighter =
			preset && STRICTEST.indexOf(preset) < STRICTEST.indexOf(this.#preset);
		this.#preset = preset ?? this.#preset;
		this.#model = model ?? this.#model;
		this.#tell("session.configured", { status: "applied", ...this.#next });
		if (isTighter)
			for (const one of this.#approvals) {
				if (one.suspended_by) continue;
				one.suspended_by = preset;
				this.#endedApproval("approval-suspended", one);
			}
		this.#next = {};
	}
}
