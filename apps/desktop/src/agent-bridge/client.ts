import { invoke } from "@tauri-apps/api/core";
import { openStream } from "../stream";
import type {
	AgentError,
	BridgeEvent,
	ConfigureSession,
	ForkSession,
	ListedSession,
	MessageRequest,
	ProviderOffer,
	ReplyRequest,
	RequestRecord,
	ResumeSession,
	Sent,
	SessionApproval,
	SessionInfo,
	SessionView,
	StartSession,
	StreamEnd,
	StreamReset,
	UserTurn,
	Withdrawn,
} from "./types";

// The agent's routes and stream, as the shell passes them on (src-tauri/src/agent.rs and
// stream.rs): one function for each operation. Nothing here keeps state or asks a second time.
// An answer is as the service gave it, so a state or a kind that is newer than this window can
// be in it; events.ts says which kinds the window knows.

/**
 * Why an operation was not done, or a stream given up: the status, and the `code`, `detail` and
 * `record` of the service's `AgentError`. A refusal of another kind has no `code`.
 *
 * `status` is null where the service said nothing. Either the shell sent nothing, because it
 * refused the request itself or had no service to send it to, or no answer came, and then what
 * was asked may have been done. A message or an answer sent again with the same IDs is taken
 * once; a refusal of the shell's own comes back the same, so a caller stops after a few tries.
 */
export type AgentFailure = {
	status: number | null;
	code: AgentError["code"] | null;
	detail: string;
	record: RequestRecord | null;
};

/** What every function here rejects with. */
export class AgentRefusal extends Error implements AgentFailure {
	readonly status: number | null;
	readonly code: AgentError["code"] | null;
	readonly detail: string;
	readonly record: RequestRecord | null;

	constructor(failure: AgentFailure) {
		super(failure.detail);
		this.name = "AgentRefusal";
		this.status = failure.status;
		this.code = failure.code;
		this.detail = failure.detail;
		this.record = failure.record;
	}
}

/** The shell rejects with an `AgentFailure`; Tauri itself, with words alone. */
function refusal(error: unknown): AgentRefusal {
	return new AgentRefusal(
		typeof error === "object" && error !== null && "detail" in error
			? (error as AgentFailure)
			: { status: null, code: null, detail: String(error), record: null },
	);
}

type Named = {
	projectId?: number;
	sessionId?: string;
	/** The message, the request for approval or the approval for the session. */
	itemId?: string;
	body?: object;
	/** Ask past what the service keeps of the runtimes. */
	fresh?: boolean;
};

async function ask<Answer>(action: string, named: Named): Promise<Answer> {
	try {
		return await invoke<Answer>("agent_request", { action, ...named });
	} catch (error) {
		throw refusal(error);
	}
}

/**
 * What can be started, one offer for each runtime. Asking starts no session, and may take
 * as long as a runtime needs to say who is signed in; `fresh` asks again for what the
 * service keeps for a minute.
 */
export const listProviders = (fresh?: boolean) =>
	ask<ProviderOffer[]>("providers", { fresh });

export const listSessions = (projectId: number) =>
	ask<ListedSession[]>("list", { projectId });

export const startSession = (projectId: number, body: StartSession) =>
	ask<SessionInfo>("start", { projectId, body });

/** Take back a start by its `request_id`, for a Stop while the runtime starts. A
 * session in which something was said stays: the answer says `kept`. */
export const withdrawStart = (projectId: number, requestId: string) =>
	ask<Withdrawn>("withdraw_start", {
		projectId,
		body: { request_id: requestId },
	});

/** The answer's `session_id` is the one to go on with: it may be another. */
export const resumeSession = (
	projectId: number,
	sessionId: string,
	body: ResumeSession,
) => ask<SessionInfo>("resume", { projectId, sessionId, body });

/** A stored session, to read: no runtime is started. */
export const openSession = (projectId: number, sessionId: string) =>
	ask<SessionInfo>("open", { projectId, sessionId });

/** Give a session the person's name, or with an empty one take it back. It may be
 * closed; the answer is its line in the list. */
export const renameSession = (
	projectId: number,
	sessionId: string,
	name: string,
) => ask<ListedSession>("rename", { projectId, sessionId, body: { name } });

export const readSession = (sessionId: string) =>
	ask<SessionView>("session", { sessionId });

export const sessionApprovals = (sessionId: string) =>
	ask<SessionApproval[]>("session_approvals", { sessionId });

export const sendMessage = (sessionId: string, body: MessageRequest) =>
	ask<Sent>("send", { sessionId, body });

export const withdrawMessage = (sessionId: string, messageId: string) =>
	ask<UserTurn>("withdraw", { sessionId, itemId: messageId });

export const interruptSession = async (sessionId: string): Promise<void> => {
	await ask("interrupt", { sessionId });
};

export const replyToRequest = (
	sessionId: string,
	approvalId: string,
	body: ReplyRequest,
) => ask<RequestRecord>("reply", { sessionId, itemId: approvalId, body });

export const revokeApproval = (sessionId: string, sessionApprovalId: string) =>
	ask<SessionApproval>("revoke", { sessionId, itemId: sessionApprovalId });

export const configureSession = async (
	sessionId: string,
	body: ConfigureSession,
): Promise<void> => {
	await ask("configure", { sessionId, body });
};

export const forkSession = (sessionId: string, body: ForkSession) =>
	ask<SessionInfo>("fork", { sessionId, body });

export const closeSession = async (sessionId: string): Promise<void> => {
	await ask("close", { sessionId });
};

/**
 * One event of a session's stream. The `data` of `agent` is as the service sent it: ask
 * `isKnownEvent` before reading it by its kind. The other three end the stream. `reset` is
 * answered by following again from 0; `end` says that nothing more comes of the session; and
 * `closed`, which the shell sends itself, says why it gave up.
 */
export type AgentStreamEvent =
	| { event: "agent"; id: string; data: BridgeEvent }
	| { event: "reset"; id: null; data: StreamReset }
	| { event: "end"; id: string | null; data: StreamEnd }
	| { event: "closed"; id: null; data: AgentFailure };

/**
 * Hear a session's events from the one after `after`. A lost connection is made again by the
 * shell. Returns what closes the stream.
 */
export async function followSession(
	sessionId: string,
	after: number,
	hear: (event: AgentStreamEvent) => void,
): Promise<() => Promise<void>> {
	try {
		return await openStream(
			"agent",
			{ sessionId, query: { after } },
			({ event, id, data }) => hear({ event, id, data } as AgentStreamEvent),
		);
	} catch (error) {
		throw refusal(error);
	}
}
